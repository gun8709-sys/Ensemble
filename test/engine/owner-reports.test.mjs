// 인수 시나리오: 담당의 글이 묻히지 않는다. 막힘은 바로, 사용자가 물은 것의 답은 그때, 완료 보고는 한 일과 이번 화면으로.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { compiled, delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { asksReview, blockedBy, waitingFor } = await import(compiled('sessionHub/common/taskDuty.js'));
const MINUTE = 60_000;
async function withHub(overrides, run) {
	const hub = await openHub(undefined, { taskNudgeMs: 10 * MINUTE, limitCheckMs: 0, ...overrides });
	try {
		await run(hub, hub.core);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
}
const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
const statusOf = async (core, key) => (await core.getTasks()).find(task => task.issueKey === key).status;
let tools = 0;
const tool = (agent, name, rawInput) => agent.emit({ type: 'tool-start', id: `t-${++tools}`, name: `mcp__session-chat__${name}`, title: name, rawInput });
const announce = (agent, task, steps, alias) => tool(agent, 'work_status', { task, alias, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) });
async function owner(hub, name, steps) {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind: 'claude', name, cwd });
	await hub.core.sendMessage(session.id, `${name} 해 주세요`, []);
	const agent = hub.agentFor(session.id);
	announce(agent, name, steps, name);
	await until(async () => (await sessionOf(hub.core, session.id)).issueKey, '일감 생김');
	return { id: session.id, cwd, agent, key: (await sessionOf(hub.core, session.id)).issueKey };
}
async function helper(hub, main, title) {
	tool(main.agent, 'request_helpers', { tasks: [{ title, instruction: `${title} 하세요.` }] });
	const session = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === main.id && item.name === title), `도우미 ${title}`);
	return { id: session.id, agent: hub.agentFor(session.id) };
}
async function reviewer(hub) {
	const session = await hub.core.createSession({ kind: 'claude', name: '리뷰어', cwd: hub.dir });
	await hub.core.updateSession(session.id, { reviewer: { role: '코드 리뷰', scope: '코드를 고친 뒤' } });
	const agent = await until(() => hub.agentFor(session.id)?.sent.length && hub.agentFor(session.id), '리뷰어 안내');
	await agent.reply('알겠습니다.');
	await untilSettled(hub.core, session.id);
	return { id: session.id, agent };
}
const reply = async (core, session, text) => { await session.agent.reply(text); await untilSettled(core, session.id); };
const shown = async core => (await core.getReports()).map(report => [report.kind, report.text]);

describe('담당의 글이 묻히지 않는다', () => {

	test('기다림·막힘·재검토 요청을 글에서 알아본다', () => {
		assert.equal(waitingFor('빌드를 돌려 두었습니다.\n기다림: 배경 빌드'), '배경 빌드');
		assert.equal(waitingFor(`${'긴 글 '.repeat(200)}\n기다림: 배경 빌드`), undefined);
		assert.equal(blockedBy('여기까지 했습니다.\n- **막힘**: 비밀번호가 바뀜'), '비밀번호가 바뀜');
		assert.equal(blockedBy('기다림: 사용자가 멈춰 두라고 함'), '사용자가 멈춰 두라고 함');
		assert.deepEqual(['막힘없이 끝냈습니다.', '막힘 없음: 다 됨', '기다림: 배경 빌드'].map(blockedBy), [undefined, undefined, undefined]);
		for (const text of ['고쳤습니다. 재검토 부탁합니다', '[재검수 요청] 두 곳 고침', '재검 요청: 두 곳 고침', '고친 판의 최종 판정 요청', '다시 봐 주세요']) { assert.equal(asksReview(text), true, text); }
		for (const text of ['반영했습니다. 고맙습니다', '재검토 결과 확인, 감사. 추가 검토 요청 없음', '고치는 중. 끝나면 재검토 요청 예정']) { assert.equal(asksReview(text), false, text); }
	});

	test('막혔다고 적으면 단계가 남아도 바로 문제로 알리고 부르지 않는다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '배포하기', [['빌드', true], ['올리기', false]]);
		await reply(core, main, '빌드했습니다.\n막힘: 배포 비밀번호가 바뀌어 올릴 수 없습니다.');
		assert.deepEqual(await shown(core), [['failed', '막힘: 배포 비밀번호가 바뀌어 올릴 수 없습니다.\n\n빌드했습니다.']]);
		const session = await sessionOf(core, main.id);
		assert.deepEqual([session.stalled, session.work.reportQuiet], [true, undefined], '관리창의 확인할 것에 나온다');
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 600 * MINUTE), []);
	}));

	test('도우미가 일하는 동안 사용자가 물은 것의 답은 알린다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '큰 일', [['하기', false]]);
		await helper(hub, main, '조사');
		await reply(core, main, '도우미를 기다리는 중.');
		assert.deepEqual(await shown(core), []);
		await core.sendMessage(main.id, '얼마나 걸리나요?', []);
		await reply(core, main, '두 시간쯤 걸립니다.');
		assert.deepEqual(await shown(core), [['done', '두 시간쯤 걸립니다.']]);
	}));

	test('리뷰어가 사용자에게 답하는 중에 다른 세션의 글이 와도 그 답을 알린다', () => withHub({}, async (hub, core) => {
		const judge = await reviewer(hub);
		const other = await core.createSession({ kind: 'claude', name: '다른 세션', cwd: hub.dir });
		await core.sendMessage(judge.id, '리뷰가 왜 늦나요?', []);
		await core.sendBetweenSessions(other.id, judge.id, '리뷰 부탁합니다');
		await reply(core, judge, '세 건이 밀려 있습니다.');
		assert.deepEqual(await shown(core), [['done', '세 건이 밀려 있습니다.']]);
		// 받아 둔 다른 세션의 글로 스스로 연 차례는 알리지 않는다.
		judge.agent.emit({ type: 'turn-start' });
		await reply(core, judge, '리뷰를 보냈습니다.');
		assert.equal((await shown(core)).length, 1);
	}));

	test('리뷰어가 일하는 중에 사용자가 물은 것은 다음 차례의 답으로 알린다', () => withHub({}, async (hub, core) => {
		const judge = await reviewer(hub);
		const other = await core.createSession({ kind: 'claude', name: '다른 세션', cwd: hub.dir });
		await core.sendBetweenSessions(other.id, judge.id, '리뷰 부탁합니다');
		await core.sendMessage(judge.id, '얼마나 남았나요?', []);
		await reply(core, judge, '리뷰를 보냈습니다.');
		judge.agent.emit({ type: 'turn-start' });
		await reply(core, judge, '5분쯤 남았습니다.');
		assert.deepEqual((await shown(core))[0], ['done', '5분쯤 남았습니다.']);
	}));

	test('기록만 하는 글이 완료 보고와, 아직 알리지 않은 마지막 글을 밀어내지 않는다', () => withHub({}, async (hub, core) => {
		const waiting = await owner(hub, '어제 일', [['쓰기', true], ['확인', false]]);
		await reply(core, waiting, '어제 끝낸 글입니다.');
		const done = await owner(hub, '끝낸 일', [['하기', true]]);
		await reply(core, done, '끝냈습니다.');
		for (let i = 0; i < 700; i++) {
			core.addReport({ kind: 'done', text: `기록 ${i}`, quiet: true });
		}
		assert.deepEqual(await shown(core), [['done', '끝냈습니다.']]);
		assert.equal((await core.getReports(1000, true)).length, 500);
		await core.setTaskStatus(waiting.key, 'review');
		await until(async () => (await shown(core)).length === 2, '완료 보고');
		assert.deepEqual((await shown(core))[0], ['done', '어제 끝낸 글입니다.']);
	}));
});

describe('완료 보고는 한 일과 이번 화면으로', () => {

	test('보완 차례에 «화면 없음» 만 적으면 앞서 적은 한 일과 함께 알린다', () => withHub({ askEvidence: true }, async (hub, core) => {
		const main = await owner(hub, '서버 고치기', [['고치기', true]]);
		await main.agent.reply('끊기던 까닭은 시간 초과 값이었습니다. 300초로 바꿨습니다.');
		await until(() => /완료 보고 보완/.test(main.agent.sent.at(-1).text), '결과 화면 요청');
		await reply(core, main, '화면 없음: 서버 설정만 바꿈');
		assert.deepEqual(await shown(core), [['done', '끊기던 까닭은 시간 초과 값이었습니다. 300초로 바꿨습니다.\n\n화면 없음: 서버 설정만 바꿈']]);
	}));

	test('사용자가 다시 시키기 전에 찍은 화면은 이번 일의 결과로 붙이지 않는다', () => withHub({ askEvidence: true }, async (hub, core) => {
		const main = await owner(hub, '색 고치기', [['고치기', false]]);
		const before = join(main.cwd, 'before.png');
		await writeFile(before, 'x');
		await reply(core, main, `지금 화면입니다.\n![고치기 전](<${before}>)`);
		await delay(5);
		await core.sendMessage(main.id, '빨강으로 고쳐 주세요', []);
		announce(main.agent, '고침', [['고치기', true]]);
		await main.agent.reply('빨강으로 고쳤습니다.');
		await until(() => /완료 보고 보완/.test(main.agent.sent.at(-1).text), '결과 화면 요청');
		await reply(core, main, '화면 없음: 찍지 못함');
		assert.equal((await core.getReports(1))[0].files, undefined);
	}));
});

describe('리뷰와 인계', () => {

	test('리뷰어의 답을 기다리는 동안에는 단계를 모두 끝냈어도 일감을 끝내지 않는다', () => withHub({}, async (hub, core) => {
		const judge = await reviewer(hub);
		const main = await owner(hub, '고치기', [['고치기', true], ['리뷰 요청', true]]);
		tool(main.agent, 'session_send', { to: judge.id, message: '리뷰 부탁합니다' });
		await reply(core, main, '리뷰를 요청했습니다.');
		assert.deepEqual([await statusOf(core, main.key), await shown(core)], ['doing', []]);
		await core.sendBetweenSessions(judge.id, main.id, '지적 하나: 널 검사가 빠졌습니다.');
		await until(() => /널 검사/.test(main.agent.sent.at(-1).text), '리뷰 답');
		announce(main.agent, '반영', [['반영', true]]);
		tool(main.agent, 'session_send', { to: judge.id, message: '고쳤습니다. 재검토 부탁합니다', reply_to: 'm-1' });
		await reply(core, main, '재검토를 요청했습니다.');
		assert.equal(await statusOf(core, main.key), 'doing', '답장 모양의 재검토 요청도 답을 기다린다');
		await core.sendBetweenSessions(judge.id, main.id, '통과입니다.');
		await until(() => /통과입니다/.test(main.agent.sent.at(-1).text), '재검토 답');
		announce(main.agent, '마무리', [['반영', true]]);
		tool(main.agent, 'session_send', { to: judge.id, message: '고맙습니다', reply_to: 'm-2' });
		await reply(core, main, '고치고 리뷰까지 통과했습니다.');
		assert.deepEqual([await statusOf(core, main.key), await shown(core)], ['review', [['done', '고치고 리뷰까지 통과했습니다.']]]);
	}));

	test('인계한 앞 담당은 부르지 않고, 그 마지막 글을 완료 보고로 알리지 않는다', () => withHub({}, async (hub, core) => {
		const main = await owner(hub, '긴 일', [['가', true], ['나', false]]);
		await reply(core, main, '여기까지 했습니다.');
		await delay(5);
		const next = await core.createSession({ kind: 'claude', name: '새 담당', handoffFrom: main.id });
		const heir = { id: next.id, agent: await until(() => hub.agentFor(next.id)?.sent.length && hub.agentFor(next.id), '새 담당') };
		announce(heir.agent, '이어서', [['가', true], ['나', false]]);
		await reply(core, heir, '이어받았습니다.');
		const calls = main.agent.sent.length;
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 20 * MINUTE), [main.key]);
		await reply(core, heir, '아직입니다.');
		assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 40 * MINUTE), [main.key]);
		assert.deepEqual([main.agent.sent.length - calls, heir.agent.sent.length], [0, 3]);
		await reply(core, heir, '나 도 끝냈습니다.');
		await core.setTaskStatus(main.key, 'review');
		await until(async () => (await shown(core)).length, '완료 보고');
		assert.deepEqual(await shown(core), [['done', '나 도 끝냈습니다.']]);
	}));
});
