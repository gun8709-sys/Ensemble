// 인수 시나리오: 일감을 맡은 세션의 책임. 보고는 완료·문제·요청한 것만, 완료 보고에는 결과 화면, 남은 일은 끝까지.

import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { openHub, removeDir, until, untilSettled } from './helpers.mjs';

const STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';
const MINUTE = 60_000;

/** 임시 허브 하나로 시험하고 치운다. */
async function withHub(overrides, run) {
	const hub = await openHub(undefined, overrides);
	try {
		await run(hub, hub.core);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
}

const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
let tools = 0;
/** 에이전트가 단계를 알린다. steps: [글, 끝냄] 목록. */
function announce(agent, task, steps, alias) {
	agent.emit({
		type: 'tool-start', id: `status-${++tools}`, name: STATUS, title: task,
		rawInput: { task, alias, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) },
	});
}
/** 일감을 하나 맡기고 단계를 알린 세션. */
async function owner(hub, name, steps, alias = name) {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind: 'claude', name, cwd });
	await hub.core.sendMessage(session.id, `${name} 해 주세요`, []);
	const agent = hub.agentFor(session.id);
	announce(agent, name, steps, alias);
	await until(async () => (await sessionOf(hub.core, session.id)).issueKey, '일감 생김');
	return { id: session.id, cwd, agent, key: (await sessionOf(hub.core, session.id)).issueKey };
}
async function helper(hub, main, title) {
	main.agent.emit({ type: 'tool-start', id: `help-${++tools}`, name: REQUEST_HELPERS, title: '도우미 요청', rawInput: { tasks: [{ title, instruction: `${title} 하세요.` }] } });
	const session = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === main.id && item.name === title), `도우미 ${title}`);
	return { id: session.id, agent: hub.agentFor(session.id) };
}

describe('보고: 완료·문제·요청한 것만', () => {

	test('도우미의 결과와 기다리는 말은 알리지 않고, 일감을 끝낸 글만 완료 보고로 알린다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '결제 화면 수정', [['고치기', false], ['시험', false]]);
		const mate = await helper(hub, main, '시험 작성');
		await main.agent.reply('시험 작성 도우미를 기다리는 중.');
		await untilSettled(core, main.id);
		await mate.agent.reply('시험 12개를 작성했습니다.');
		await until(() => main.agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '결과 전달');
		assert.deepEqual(await core.getReports(), [], '중간에는 아무것도 알리지 않는다');
		assert.deepEqual((await core.getReports(undefined, true)).filter(report => report.kind === 'done').map(report => [report.text, report.issueKey]).sort(), [
			['시험 12개를 작성했습니다.', main.key], ['시험 작성 도우미를 기다리는 중.', main.key],
		].sort(), '기록에는 남는다');

		announce(main.agent, '마무리', [['고치기', true], ['시험', true]]);
		await main.agent.reply('결제 화면을 고쳤고 시험이 통과했습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual((await core.getReports()).map(report => [report.kind, report.text, report.issueKey]), [['done', '결제 화면을 고쳤고 시험이 통과했습니다.', main.key]]);
		assert.equal((await core.getTasks()).find(task => task.issueKey === main.key).status, 'review');
	}));

	test('단계가 남은 채 마친 글은 검토로 넘어갈 때 완료 보고가 된다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '문서 정리', [['쓰기', true], ['훑어보기', false]]);
		await main.agent.reply('문서를 다 썼습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.getReports(), []);
		const [quiet] = await core.getReports(1, true);
		await core.setTaskStatus(main.key, 'review');
		const reports = await until(async () => (await core.getReports()).length ? core.getReports() : undefined, '완료 보고');
		assert.deepEqual(reports.map(report => [report.id, report.text, !!report.quiet]), [[quiet.id, '문서를 다 썼습니다.', false]]);
		assert.equal((await sessionOf(core, main.id)).work.reportQuiet, undefined);
	}));

	test('사용자가 도우미 대화에 직접 시킨 말의 답은 알린다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '느린 조회 고치기', [['고치기', false]]);
		const mate = await helper(hub, main, '원인 조사');
		await core.sendMessage(mate.id, '지금까지 찾은 것만 알려 주세요', []);
		await mate.agent.reply('색인이 빠져 있습니다.');
		const [report] = await until(async () => (await core.getReports()).length ? core.getReports() : undefined, '답 보고');
		assert.deepEqual([report.kind, report.text], ['done', '색인이 빠져 있습니다.']);
		await main.agent.reply('기다리는 중.');
	}));
});

describe('완료 보고의 결과 화면', () => {

	test('완료 보고에 결과 화면이 없으면 한 번 더 달라고 하고, 받은 글 하나만 알린다', () => withHub({ askEvidence: true }, async (hub, core) => {
		const main = await owner(hub, '시작 화면 만들기', [['만들기', false]]);
		await writeFile(join(main.cwd, 'start.png'), 'x');
		announce(main.agent, '마무리', [['만들기', true]]);
		await main.agent.reply('시작 화면을 만들었습니다.');
		await until(() => /완료 보고에 결과 화면이 없습니다/.test(main.agent.sent.at(-1).text), '결과 화면 요청');
		assert.deepEqual(await core.getReports(), [], '화면을 받기 전에는 알리지 않는다');
		assert.equal((await core.getTasks()).find(task => task.issueKey === main.key).status, 'doing');

		await main.agent.reply(`시작 화면을 만들었습니다.\n![시작 화면](<${join(main.cwd, 'start.png')}>)`);
		await untilSettled(core, main.id);
		const reports = await core.getReports();
		assert.deepEqual(reports.map(report => [report.kind, report.files.map(file => [file.name, file.kind])]), [['done', [['start.png', 'image']]]]);
		await until(async () => (await core.getTasks()).find(task => task.issueKey === main.key).status === 'review', '검토로 넘어감');
		assert.equal(main.agent.sent.filter(item => /완료 보고 보완/.test(item.text)).length, 1);
	}));

	test('두 번째에도 화면이 없으면 다시 묻지 않고 그대로 알린다', () => withHub({ askEvidence: true }, async (hub, core) => {
		const main = await owner(hub, '설정 화면 고치기', [['고치기', true]]);
		await main.agent.reply('고쳤습니다.');
		await until(() => /완료 보고 보완/.test(main.agent.sent.at(-1).text), '결과 화면 요청');
		await main.agent.reply('고쳤습니다. 화면을 찍지 못했습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual((await core.getReports()).map(report => report.text), ['고쳤습니다. 화면을 찍지 못했습니다.']);
		assert.equal(main.agent.sent.filter(item => /완료 보고 보완/.test(item.text)).length, 1);
	}));

	test('보일 화면이 없는 일이라고 적으면 묻지 않고, 도우미가 남긴 화면·3D 모델은 찾아 붙인다', () => withHub({ askEvidence: true }, async (hub, core) => {
		const plain = await owner(hub, '문서 고치기', [['고치기', true]]);
		await plain.agent.reply('안내 문서를 고쳤습니다.\n화면 없음: 문서만 고침');
		await untilSettled(core, plain.id);
		assert.equal((await core.getReports(1))[0].sessionName, '문서 고치기');

		const main = await owner(hub, '나무 모델 만들기', [['만들기', false]]);
		const files = ['tree.glb', 'tree.png'].map(name => join(main.cwd, name));
		await Promise.all(files.map(file => writeFile(file, 'x')));
		const mate = await helper(hub, main, '모델링');
		await main.agent.reply('모델링을 기다리는 중.');
		await untilSettled(core, main.id);
		await mate.agent.reply(`나무를 만들었습니다.\n[모델](<${files[0]}>)\n![나무](<${files[1]}>)`);
		await until(() => main.agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '결과 전달');
		announce(main.agent, '마무리', [['만들기', true]]);
		await main.agent.reply('나무 모델을 만들었습니다.');
		await untilSettled(core, main.id);
		const [report] = await core.getReports(1);
		assert.deepEqual([report.text, report.files.map(file => file.name).sort()], ['나무 모델을 만들었습니다.', ['tree.glb', 'tree.png']]);
		assert.equal(main.agent.sent.some(item => /완료 보고 보완/.test(item.text)), false);
	}));
});

describe('일감을 끝까지 책임지기', () => {

	test('단계가 남은 채 쉬면 이어서 하라고 부르고, 거듭 불러도 그대로면 문제로 알린다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const main = await owner(hub, '배포하기', [['빌드', true], ['올리기', false]]);
		await main.agent.reply('빌드했습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 5 * MINUTE), [], '잠깐 쉬는 것은 두고 본다');
		for (const step of [1, 2]) {
			assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + step * 20 * MINUTE), [main.key]);
			assert.match(main.agent.sent.at(-1).text, /이어 하기\][\s\S]*- 올리기/);
			await main.agent.reply('아직입니다.');
			await untilSettled(core, main.id);
		}
		assert.deepEqual(await core.getReports(), []);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 80 * MINUTE), []);
		const [report] = await core.getReports();
		assert.equal(report.kind, 'failed');
		assert.match(report.text, /단계 1\/2[\s\S]*- 올리기[\s\S]*마지막 말: 아직입니다\./);
		assert.equal((await sessionOf(core, main.id)).stalled, true, '관리창의 확인할 것에 나온다');
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 200 * MINUTE), [], '알린 뒤에는 다시 부르지 않는다');
	}));

	test('이 책임을 모르던 예전 버전에서 세워 둔 일감은 다시 켜도 깨우지 않는다', async () => {
		let hub = await openHub(undefined, { taskNudgeMs: 10 * MINUTE });
		try {
			const main = await owner(hub, '예전 일감', [['하기', false]]);
			await main.agent.reply('여기까지 했습니다.');
			await untilSettled(hub.core, main.id);
			await hub.close();
			// 예전 버전의 저장본에는 이 때가 없다.
			const path = join(hub.dir, 'sessionHub', 'owned.json');
			const { dutySince, ...old } = JSON.parse(await readFile(path, 'utf8'));
			assert.equal(typeof dutySince, 'number');
			await writeFile(path, JSON.stringify(old));
			hub = await openHub(hub.dir, { taskNudgeMs: 10 * MINUTE });
			assert.deepEqual(await hub.core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), []);
			await hub.core.sendMessage(main.id, '이어서 해 주세요', []);
			const agent = hub.agentFor(main.id);
			announce(agent, '예전 일감', [['하기', false]]);
			await agent.reply('하는 중.');
			await untilSettled(hub.core, main.id);
			assert.deepEqual(await hub.core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), [main.key], '새로 받은 지시부터는 끝까지 챙긴다');
			await agent.reply('기다림: 시험');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('단계를 거듭 다시 짜도 나아간 것으로 보지 않는다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const main = await owner(hub, '문서 옮기기', [['읽기', true], ['옮기기', false]]);
		await main.agent.reply('읽었습니다.');
		await untilSettled(core, main.id);
		let called = 0;
		for (let step = 1; step <= 10; step++) {
			if (!(await core.pushUnfinishedTasks(Date.now() + step * 20 * MINUTE)).length) { break; }
			called++;
			announce(main.agent, '다시 짜기', step % 2 ? [['읽기', true], ['옮기기', false], ['확인', false]] : [['읽기', true], ['옮기기', false]]);
			await main.agent.reply('단계를 다시 짰습니다.');
			await untilSettled(core, main.id);
		}
		assert.equal(called, 2);
		assert.deepEqual((await core.getReports()).map(report => report.kind), ['failed']);
	}));

	test('막혔다고 적으면 단계가 남아도 문제로 바로 알리고, 사용자가 답할 때까지 부르지 않는다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		for (const [name, text] of [['서버 올리기', '올리려 했습니다.\n**막힘:** 배포 비밀번호가 바뀌었습니다. 새 비밀번호가 필요합니다.'], ['문서 올리기', '기다림: 사용자가 비밀번호를 알려 주기']]) {
			const main = await owner(hub, name, [['빌드', true], ['올리기', false]]);
			await main.agent.reply(text);
			await untilSettled(core, main.id);
			const report = (await core.getReports()).find(item => item.issueKey === main.key);
			assert.equal(report.kind, 'failed');
			assert.match(report.text, /^(?:\*\*막힘:\*\* 배포 비밀번호가|기다림: 사용자)/, '확인할 것에서 까닭이 먼저 보인다');
			assert.equal((await sessionOf(core, main.id)).stalled, true);
			assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), []);
			await core.sendMessage(main.id, '새 비밀번호를 넣어 두었습니다', []);
			assert.notEqual((await sessionOf(core, main.id)).stalled, true, '답하면 문제에서 빠진다');
			await main.agent.reply('다시 올리는 중입니다.');
			await untilSettled(core, main.id);
		}
	}));

	test('한 단계라도 더 끝내면 새로 세어 이어서 부른다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const names = ['가', '나', '다', '라', '마'];
		const main = await owner(hub, '다섯 단계', names.map(name => [name, false]));
		await main.agent.reply('시작했습니다.');
		await untilSettled(core, main.id);
		for (let step = 1; step <= 4; step++) {
			assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + step * 20 * MINUTE), [main.key]);
			announce(main.agent, '이어 하기', names.map((name, index) => [name, index < step]));
			await main.agent.reply(`${step}단계까지 했습니다.`);
			await untilSettled(core, main.id);
		}
		assert.deepEqual(await core.getReports(), []);
	}));

	test('사용자가 멈춘 일감은 도우미 결과가 온 뒤에도 부르지 않고, 다시 말하면 책임을 잇는다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const main = await owner(hub, '서버 배포', [['빌드', true], ['배포', false]]);
		const mate = await helper(hub, main, '배포 확인');
		await core.interrupt(main.id);
		await mate.agent.reply('확인했습니다.');
		await until(() => hub.agentFor(main.id).sent.some(item => item.text.startsWith('[도우미 결과]')), '결과 전달');
		await hub.agentFor(main.id).reply('멈추라고 하셔서 두었습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), []);
		await core.sendMessage(main.id, '이제 배포해 주세요', []);
		announce(hub.agentFor(main.id), '배포', [['빌드', true], ['배포', false]]);
		await hub.agentFor(main.id).reply('준비했습니다.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), [main.key]);
		await hub.agentFor(main.id).reply('배포 중.');
		await untilSettled(core, main.id);
	}));

	test('다른 세션이 «아직» 이라고만 되풀이해 답해도 부르기는 스무 번에서 멈추고 문제로 알린다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const main = await owner(hub, '모델 받기', [['맡기기', true], ['받기', false]]);
		const peer = await core.createSession({ kind: 'claude', name: '모델 담당', cwd: join(hub.dir, 'work') });
		await main.agent.reply('맡겼습니다.');
		await untilSettled(core, main.id);
		let called = 0;
		for (let step = 1; step <= 30; step++) {
			if (!(await core.pushUnfinishedTasks(Date.now() + step * 20 * MINUTE)).length) { break; }
			called++;
			await main.agent.reply('언제 끝나는지 물었습니다.');
			await untilSettled(core, main.id);
			await core.sendBetweenSessions(peer.id, main.id, '아직 하는 중입니다');
			announce(main.agent, '받기', [['맡기기', true], ['받기', false]]);
			await main.agent.reply('아직이라고 합니다.');
			await untilSettled(core, main.id);
		}
		assert.equal(called, 20);
		assert.deepEqual((await core.getReports()).map(report => report.kind), ['failed']);
	}));

	test('하는 중에 새로 시키고 멈추면, 스스로 이어 읽은 새 말의 책임은 잇고 그 전의 멈춤은 지킨다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		for (const [name, said] of [['글씨 바꾸기', false], ['색 바꾸기', true]]) {
			const main = await owner(hub, name, [['고치기', true], ['확인', false]]);
			if (said) { await core.sendMessage(main.id, '이것부터 해 주세요', []); }
			await core.interrupt(main.id);
			await untilSettled(core, main.id);
			main.agent.emit({ type: 'turn-start' });
			announce(main.agent, name, [['고치기', true], ['확인', false]]);
			await main.agent.reply('고쳤습니다.');
			await untilSettled(core, main.id);
			assert.equal((await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE)).includes(main.key), said, name);
			if (said) {
				await main.agent.reply('확인 중.');
				await untilSettled(core, main.id);
			}
		}
	}));

	test('일감 없이 다른 세션에 글을 보낸 뒤 마친 답은 바로 알린다', () => withHub({}, async (hub, core) => {
		const cwd = join(hub.dir, 'work');
		await mkdir(cwd, { recursive: true });
		const session = await core.createSession({ kind: 'claude', name: '전달', cwd });
		const other = await core.createSession({ kind: 'claude', name: '받는 쪽', cwd });
		await core.sendMessage(session.id, '이 글을 전해 주세요', []);
		await core.sendBetweenSessions(session.id, other.id, '안녕하세요');
		await hub.agentFor(session.id).reply('전했습니다.');
		await untilSettled(core, session.id);
		assert.deepEqual((await core.getReports()).map(report => report.text), ['전했습니다.']);
		await hub.agentFor(other.id).reply('네.');
		await untilSettled(core, other.id);
	}));

	test('기다린다고 답하면 한동안 부르지 않고, 도우미가 일하는 동안에는 부르지 않는다', () => withHub({ taskNudgeMs: 10 * MINUTE }, async (hub, core) => {
		const main = await owner(hub, '긴 빌드', [['빌드', false]]);
		const mate = await helper(hub, main, '빌드 확인');
		await main.agent.reply('도우미를 기다리는 중.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), []);
		await mate.agent.reply('빌드가 돌고 있습니다.');
		await until(() => main.agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '결과 전달');
		await main.agent.reply('배경 빌드를 기다립니다.');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 20 * MINUTE), [main.key]);
		await main.agent.reply('기다림: 배경 빌드');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60 * MINUTE), [], '기다린다고 했으니 한 시간은 두고 본다');
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 100 * MINUTE), [main.key]);
		assert.deepEqual(await core.getReports(), []);
		await main.agent.reply('기다림: 배경 빌드');
		await untilSettled(core, main.id);
	}));
});

describe('일감마다 새 대화', () => {

	test('이야기를 나누던 세션에 일감이 생기면 빈 대화에서 받은 지시로 다시 시작한다', () => withHub({}, async (hub, core) => {
		const session = await core.createSession({ kind: 'claude', cwd: hub.dir });
		await core.sendMessage(session.id, '로그인은 어떻게 돌아가나요?', []);
		const before = hub.agentFor(session.id);
		await before.reply('토큰을 씁니다.');
		await untilSettled(core, session.id);
		await core.sendMessage(session.id, '그럼 만료 처리를 고쳐 주세요', []);
		announce(before, '만료 처리 고치기', [['고치기', false]], '로그인 만료 처리');
		const agent = await until(() => hub.agentFor(session.id) !== before && hub.agentFor(session.id), '새 프로세스');
		assert.equal(before.alive, false);
		assert.equal(agent.options.providerSessionId, undefined, '빈 대화에서 시작한다');
		await until(() => agent.sent.length === 1, '지시 전달');
		assert.match(agent.sent[0].text, /새 대화\][\s\S]*그럼 만료 처리를 고쳐 주세요[\s\S]*고치기[\s\S]*토큰을 씁니다/);
		const now = await sessionOf(core, session.id);
		assert.deepEqual([now.name, now.state, !!now.issueKey], ['로그인 만료 처리', 'busy', true], '이름은 일감과 같다');
		await agent.reply('이어서 고칩니다.');
		await untilSettled(core, session.id);
	}));

	test('일감 카드에 보낸 지시는 글머리에 붙은 [일감]으로 돌아가고, 참고로 적은 일감은 따라가지 않는다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '첫 화면 고치기', [['고치기', true]]);
		await main.agent.reply('첫 화면을 고쳤습니다.');
		await untilSettled(core, main.id);
		await core.setTaskStatus(main.key, 'done');
		await core.sendMessage(main.id, '둘째 화면도 고쳐 주세요', []);
		announce(hub.agentFor(main.id), '둘째 화면', [['고치기', false]], '둘째 화면 고치기');
		const second = await until(async () => { const { issueKey } = await sessionOf(core, main.id); return issueKey !== main.key && issueKey; }, '둘째 일감');
		await hub.agentFor(main.id).reply('고치는 중입니다.');
		await untilSettled(core, main.id);

		for (const text of [`이번에도 ${main.key} 처럼 색을 맞춰 주세요`, `${main.key} 과 같은 색으로 맞춰 주세요`]) {
			await core.broadcast([main.id], text);
			assert.equal((await sessionOf(core, main.id)).issueKey, second, `참고로 적은 일감은 따라가지 않는다: ${text}`);
			await hub.agentFor(main.id).reply('색을 맞췄습니다.');
			await untilSettled(core, main.id);
		}
		assert.equal((await core.getTasks()).find(task => task.issueKey === main.key).status, 'done', '끝난 일감을 다시 열지 않는다');

		await core.broadcast([main.id], `[${main.key}] 단추 색을 바꿔 주세요`);
		assert.equal((await sessionOf(core, main.id)).issueKey, main.key);
		assert.equal((await core.getTasks()).length, 2, '새 일감을 만들지 않는다');
		assert.notEqual((await core.getTasks()).find(task => task.issueKey === main.key).status, 'done', '끝난 일감을 다시 연다');
	}));

	test('이미 파일을 고친 차례는 되풀이하지 않고 그 대화에서 이어 간다', () => withHub({}, async (hub, core) => {
		const session = await core.createSession({ kind: 'claude', name: '이야기 둘', cwd: hub.dir });
		await core.sendMessage(session.id, '안녕하세요', []);
		const agent = hub.agentFor(session.id);
		await agent.reply('안녕하세요.');
		await untilSettled(core, session.id);
		await core.sendMessage(session.id, '제목을 고쳐 주세요', []);
		agent.emit({ type: 'tool-start', id: 'edit-1', name: 'Edit', title: 'Edit: a.txt', rawInput: { file_path: join(hub.dir, 'a.txt') } });
		announce(agent, '제목 고치기', [['고치기', true]], '제목 고치기');
		await until(async () => (await sessionOf(core, session.id)).issueKey, '일감 생김');
		await agent.reply('고쳤습니다.');
		await untilSettled(core, session.id);
		assert.equal(hub.agentFor(session.id), agent);
	}));
});

describe('도우미는 넘기고 지운다', () => {

	test('고친 파일과 돌린 시험까지 넘기고, 대화 원본과 임시 자료를 지운다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '목록 빠르게', [['고치기', false]]);
		const mate = await helper(hub, main, '색인 넣기');
		const scratch = join(hub.dir, 'sessionHub', 'scratch', mate.id);
		await mkdir(scratch, { recursive: true });
		await writeFile(join(scratch, 'temp.txt'), 'x');
		const file = join(main.cwd, 'index.sql');
		mate.agent.emit({ type: 'tool-start', id: 'w1', name: 'Write', title: 'Write', input: JSON.stringify({ file_path: file }), rawInput: { file_path: file } });
		mate.agent.emit({ type: 'tool-end', id: 'w1', ok: true });
		mate.agent.emit({ type: 'tool-start', id: 'b1', name: 'Bash', title: 'Bash: npm test', input: JSON.stringify({ command: 'npm test' }), rawInput: { command: 'npm test' } });
		mate.agent.emit({ type: 'tool-end', id: 'b1', ok: true });
		await main.agent.reply('도우미를 기다리는 중.');
		await untilSettled(core, main.id);
		await mate.agent.reply('색인을 넣었습니다.');
		const result = (await until(() => main.agent.sent.find(item => item.text.startsWith('[도우미 결과]')), '결과 전달')).text;
		assert.match(result, /색인을 넣었습니다\.[\s\S]*고치거나 만든 파일 1개 \(명령으로 쓴 파일은 빠질 수 있음\):\n- .*index\.sql[\s\S]*돌린 시험·검사[\s\S]*npm test/);
		assert.equal((await core.getSnapshot()).sessions.some(session => session.id === mate.id), false);
		const history = join(hub.dir, 'SessionHubHistory');
		await until(async () => !(await readdir(history)).includes(`${mate.id}.jsonl`), '대화 원본 정리');
		await until(async () => !(await readdir(join(hub.dir, 'sessionHub', 'scratch')).catch(() => [])).includes(mate.id), '임시 자료 정리');
		assert.match(await readFile(join(history, `${main.id}.jsonl`), 'utf8'), /색인 넣기 하세요/, '도우미의 대화는 담당 대화에 남는다');
		await main.agent.reply('합쳤습니다.');
		await untilSettled(core, main.id);
	}));
});

describe('보고 요청과 테스트 데이터 정리', () => {

	test('보고를 요청하면 하던 일을 멈추지 않고 지금까지의 진행을 알린다', () => {
		const asked = [];
		return withHub({ quickAnswer: async request => { asked.push(request); return '빌드를 끝냈고 올리는 중입니다.'; } }, async (hub, core) => {
			const main = await owner(hub, '배포 준비', [['빌드', true], ['올리기', false]]);
			assert.deepEqual(await core.requestReport(main.key), { sessionId: main.id, sessionName: '배포 준비', ahead: 0 });
			const [report] = await until(async () => (await core.getReports()).length ? core.getReports() : undefined, '진행 보고');
			assert.deepEqual([report.kind, report.issueKey, !!report.quiet], ['progress', main.key, false]);
			assert.match(report.text, /빌드를 끝냈고 올리는 중입니다\./);
			assert.match(`${report.text}\n${(await core.getReport(report.id)).body}`, /진행률 50%[\s\S]*담당 배포 준비/);
			assert.match(asked[0].question, /보고 요청\][\s\S]*배포 준비/);
			assert.equal(main.agent.sent.length, 1, '하던 대화에는 아무것도 보내지 않는다');
			assert.equal((await sessionOf(core, main.id)).state, 'busy');
			await assert.rejects(core.requestReport('AI-999'), /찾지 못했습니다/);
			await main.agent.reply('기다림: 올리기');
			await untilSettled(core, main.id);
		});
	});

	test('담당이 답하지 못해도 앙상블이 아는 상태는 알린다', () => withHub({ quickAnswer: async () => { throw new Error('연결 끊김'); } }, async (hub, core) => {
		const main = await owner(hub, '그림 고치기', [['고치기', false]]);
		await core.requestReport(main.key);
		const [report] = await until(async () => (await core.getReports()).length ? core.getReports() : undefined, '진행 보고');
		assert.match((await core.getReport(report.id)).body, /담당 세션의 말을 받지 못해[\s\S]*연결 끊김[\s\S]*담당 그림 고치기/);
		await main.agent.reply('고치는 중.');
		await untilSettled(core, main.id);
	}));

	test('질문 글에 다른 일감의 번호가 있어도 답은 물어본 일감에 남는다', async () => {
		const hub = await openHub();
		try {
			const ask = async (name, text) => {
				const session = await hub.core.createSession({ kind: 'claude', name, cwd: hub.dir });
				await hub.core.sendMessage(session.id, `${name} 해 주세요`, []);
				hub.agentFor(session.id).emit({ type: 'tool-start', id: `s-${name}`, name: 'mcp__session-chat__work_status', title: name, rawInput: { task: name, alias: name, steps: [{ text: '하기', status: 'pending' }] } });
				const key = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey, '일감');
				await hub.agentFor(session.id).reply(text(key));
				await untilSettled(hub.core, session.id);
				return { id: session.id, key };
			};
			const other = await ask('단추 색 바꾸기', () => '하는 중입니다.');
			const main = await ask('배포 준비하기', () => `질문: ${other.key} 도 함께 올릴까요?\n1. 예\n2. 아니요\n\n질문: 언제 올릴까요?\n1. 지금\n2. 내일`);
			const [card] = await hub.core.getPendingQuestions();
			await hub.core.answerQuestion(main.id, card.entry.id, card.entry.items.map(item => ({ id: item.id, values: [item.options[0].value] })));
			assert.match(hub.agentFor(main.id).sent.at(-1).text, new RegExp(`${other.key} 도 함께 올릴까요\\? → 1\\. 예`));
			assert.equal((await hub.core.getSnapshot()).sessions.find(item => item.id === main.id).issueKey, main.key);
			await hub.agentFor(main.id).reply('하는 중입니다.');
			await untilSettled(hub.core, main.id);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('정리를 끝낸 담당이 다른 일감을 맡으면 정리 중으로 보지 않고, 새 담당을 만든다', () => withHub({}, async (hub, core) => {
		const first = await core.startCleanup();
		const agent = hub.agentFor(first.sessionId);
		announce(agent, '정리', [['조사', true]]);
		await agent.reply('지울 것이 없습니다.\n화면 없음: 파일 정리');
		await untilSettled(core, first.sessionId);
		await core.setTaskStatus((await sessionOf(core, first.sessionId)).issueKey, 'done');
		await core.sendMessage(first.sessionId, '로그인 오류를 고쳐 주세요', []);
		announce(hub.agentFor(first.sessionId), '로그인 오류', [['고치기', false]], '로그인 오류 수정');
		await until(async () => !(await sessionOf(core, first.sessionId)).cleanup, '정리 담당이 아님');
		const second = await core.startCleanup();
		assert.deepEqual([second.existing, second.sessionId === first.sessionId], [false, false]);
	}));

	test('정리 단추는 담당 세션을 하나만 만들고, 지우지 않고 목록과 규칙만 넘긴다', () => withHub({}, async (hub, core) => {
		const gone = '11111111-2222-4333-8444-555555555555';
		const leftover = join(hub.dir, 'sessionHub', 'scratch', gone);
		await mkdir(leftover, { recursive: true });
		// 닫힌 앞 세션의 전용 폴더를 넘겨받아 쓰는 세션
		const handed = join(hub.dir, 'sessionHub', 'workspaces', gone);
		const forgotten = join(hub.dir, 'sessionHub', 'workspaces', gone.replace(/^1/, '2'));
		await Promise.all([mkdir(join(handed, 'sub'), { recursive: true }), mkdir(forgotten, { recursive: true })]);
		await core.createSession({ kind: 'claude', name: '넘겨받은 세션', cwd: join(handed, 'sub') });
		const other = await owner(hub, '다른 일', [['하기', false]]);
		const [first, second] = await Promise.all([core.startCleanup(), core.startCleanup()]);
		assert.equal(first.sessionId, second.sessionId, '단추를 거듭 눌러도 담당은 하나다');
		const cleaner = await sessionOf(core, first.sessionId);
		assert.deepEqual([cleaner.name, cleaner.cleanup, cleaner.state, !!cleaner.issueKey], ['테스트 데이터 정리', true, 'busy', true]);
		const agent = hub.agentFor(first.sessionId);
		const order = agent.sent[0].text;
		assert.match(order, /승인받은 것만 지웁니다/);
		const inventory = JSON.parse(await readFile(/정리 목록: (.+)/.exec(order)[1].trim(), 'utf8'));
		assert.ok(inventory.지워진세션이남긴것.임시폴더.some(item => item.path === leftover));
		assert.deepEqual(inventory.지워진세션이남긴것.작업폴더.map(item => item.path), [forgotten], '살아 있는 세션이 쓰는 폴더는 지울 것에 넣지 않는다');
		assert.deepEqual(inventory.지우면안되는폴더.map(item => [item.path, item.쓰는세션]), [[handed, ['넘겨받은 세션']]]);
		assert.ok(inventory.살아있는세션.some(item => item.id === other.id && item.일하는중));
		assert.ok((await readdir(join(hub.dir, 'sessionHub', 'scratch'))).includes(gone), '엔진은 스스로 지우지 않는다');
		assert.equal((await core.startCleanup()).existing, true);
		await agent.reply('질문: 지울까요?\n1. 지움\n2. 남김');
		await other.agent.reply('하는 중.');
		await untilSettled(core, first.sessionId);
		assert.equal((await core.getPendingQuestions())[0].sessionId, first.sessionId, '남길지 지울지는 질문 카드로 묻는다');
	}));
});
