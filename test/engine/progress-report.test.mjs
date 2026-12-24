// 인수 시나리오: 보고 요청이 지금 상태와 맞고, 앙상블이 쓴 지시의 PC 경로가 카드·일감 기록으로 나가지 않기.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { quickPrompt } = await import(compiled('sessionHub/node/sessionHubAgentProcess.js'));
const { taskBoard } = await import(compiled('sessionHub/common/taskBoard.js'));

async function withHub(overrides, run) {
	const hub = await openHub(undefined, overrides);
	try {
		await run(hub, hub.core);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
}

function announce(agent, id, steps) {
	agent.emit({ type: 'tool-start', id, name: 'mcp__session-chat__work_status', title: '결제', rawInput: { task: '결제 고치기', alias: '결제 화면', steps } });
}

/** 단계 하나를 남긴 채 일하는 담당. */
async function owner(hub) {
	const session = await hub.core.createSession({ kind: 'claude', name: '결제', cwd: hub.dir });
	await hub.core.sendMessage(session.id, '결제 화면을 고쳐 주세요', []);
	const agent = hub.agentFor(session.id);
	announce(agent, 's1', [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }]);
	const key = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey, '일감');
	return { id: session.id, agent, key };
}

const progress = core => until(async () => (await core.getReports()).find(report => report.kind === 'progress'), '진행 보고');

test('답을 받는 사이에 일을 마쳤으면 «하는 중» 이라는 옛 말을 완료 보고 위에 얹지 않는다', () => {
	let answer;
	return withHub({ quickAnswer: () => new Promise(resolve => { answer = resolve; }) }, async (hub, core) => {
		const main = await owner(hub);
		await core.requestReport(main.key);
		await until(async () => answer, '사본에 물음');
		announce(main.agent, 's2', [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'done' }]);
		await main.agent.reply('결제 화면을 고쳤습니다.\n화면 없음: 시험');
		await untilSettled(core, main.id);
		await until(async () => (await core.getTasks()).find(task => task.issueKey === main.key).status === 'review', '검토');
		answer('지금 고치는 중입니다.');
		const text = (await core.getReport((await progress(core)).id)).body ?? (await progress(core)).text;
		assert.doesNotMatch(text, /고치는 중/);
		assert.match(text, /그?사이에 일을 마쳤습니다[\s\S]*진행률 100%/);
	});
});

test('스무 단계를 끝내도 뒤에 남은 단계가 있으면 일감을 검토로 넘기지 않는다', () => withHub({}, async (hub, core) => {
	const main = await owner(hub);
	const steps = done => Array.from({ length: 25 }, (_, index) => ({ text: `단계 ${index + 1}`, status: index < done ? 'done' : 'pending' }));
	announce(main.agent, 'long', steps(20));
	await main.agent.reply('스무 단계를 마쳤습니다.\n화면 없음: 시험');
	await until(async () => (await core.getTasks()).find(task => task.issueKey === main.key).progress === 80, '진행률 80%');
	assert.equal((await core.getTasks()).find(task => task.issueKey === main.key).status, 'doing');
}));

test('여러 일감에 한꺼번에 요청해도 보고는 둘씩만 만들고, 나머지는 요청한 차례로 모두 온다', () => {
	const running = [];
	let most = 0;
	let broken = false;
	return withHub({ quickAnswer: request => new Promise((resolve, reject) => {
		const name = /「(.+?)」/.exec(request.question)[1];
		if (broken && name.startsWith('하나')) { // 대화 사본으로 받지 못하면 요약만 주고 한 번 더 묻는다
			reject(new Error('시험 오류'));
			return;
		}
		running.push({ name, resolve, reject });
		most = Math.max(most, running.length);
	}) }, async (hub, core) => {
		const names = ['하나', '둘', '셋', '넷', '다섯'];
		const keys = [];
		const agents = [];
		for (const name of names) {
			const session = await core.createSession({ kind: 'claude', name, cwd: hub.dir });
			await core.sendMessage(session.id, `${name} 화면을 고쳐 주세요`, []);
			const agent = hub.agentFor(session.id);
			agent.emit({ type: 'tool-start', id: name, name: 'mcp__session-chat__work_status', title: name, rawInput: { task: `${name} 고치기`, alias: `${name} 화면 고치기`, steps: [{ text: '고치기', status: 'active' }] } });
			keys.push(await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey, '일감'));
			agents.push(agent);
		}
		const asked = [];
		for (const key of keys) {
			asked.push((await core.requestReport(key)).ahead);
		}
		assert.deepEqual(asked, [0, 0, 2, 3, 4]);
		await assert.rejects(core.requestReport(keys[4]), /이미 만들고/, '줄 선 보고도 거듭 요청하지 않는다');
		await until(async () => running.length === 2, '둘을 먼저 물음');

		// 줄을 선 사이에 일을 마친 일감은 에이전트를 띄우지 않고 알린다. 하나가 실패해도 다음 것을 만든다.
		await core.setTaskStatus(keys[2], 'review');
		broken = true;
		running.shift().reject(new Error('시험 오류'));
		await until(async () => running.length === 2, '넷째를 물음');
		assert.match(running[1].name, /넷/);
		while (running.length) {
			running.shift().resolve('하는 중입니다.');
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		const reports = await until(async () => {
			const list = (await core.getReports()).filter(report => report.kind === 'progress');
			return list.length === names.length && list;
		}, '보고 다섯 개');
		assert.equal(most, 2);
		assert.deepEqual(new Set(reports.map(report => report.issueKey)), new Set(keys));
		assert.match(reports.find(report => report.issueKey === keys[2]).text, /일을 마쳤습니다/);
	});
});

/** 보고 자리 둘을 채우고 하나를 줄 세운다. 풀어 주면 줄 선 보고를 만들기 시작한다. */
function queueing(run) {
	const asked = [];
	return withHub({ quickAnswer: request => new Promise(resolve => asked.push({ request, resolve })) }, async (hub, core) => {
		await core.requestReport((await owner(hub)).key);
		await core.requestReport((await owner(hub)).key);
		await until(async () => asked.length === 2, '두 자리가 참');
		const release = async () => {
			for (const item of asked.slice(0, 2)) {
				item.resolve('하는 중입니다.');
			}
			await until(async () => (await core.getReports()).filter(report => report.kind === 'progress').length >= 2, '앞의 보고 둘');
		};
		const reported = key => until(async () => (await core.getReports()).find(report => report.kind === 'progress' && report.issueKey === key), `${key} 보고`);
		await run({ hub, core, asked, release, reported });
	});
}

test('줄을 서는 사이에 담당이 다른 일감으로 옮겨 가면 그 일감을 대신 묻지 않고, 요청한 일감의 상태를 알린다', () => queueing(async ({ core, hub, asked, release, reported }) => {
	const main = await owner(hub);
	await main.agent.reply('원인을 찾았습니다.');
	await untilSettled(core, main.id);
	await core.requestReport(main.key);
	await core.updateSession(main.id, { issueKey: 'ZZ-77' });
	await core.sendMessage(main.id, '새 일을 해 주세요', []);
	announce(hub.agentFor(main.id), 'next', [{ text: '새 일', status: 'active' }]);
	await release();
	assert.match((await reported(main.key)).text, /맡은 세션이 없습니다[\s\S]*진행률 50%/);
	assert.equal(asked.length, 2, '에이전트를 띄우지 않는다');
}));

test('줄을 서는 사이에 인계하면 새 담당에게 묻는다', () => queueing(async ({ core, hub, asked, release, reported }) => {
	const main = await owner(hub);
	await main.agent.reply('원인을 찾았습니다.');
	await untilSettled(core, main.id);
	await core.requestReport(main.key);
	const heir = await core.createSession({ kind: 'claude', name: '새 담당', handoffFrom: main.id });
	await until(async () => hub.agentFor(heir.id)?.sent.length, '새 담당이 지시를 받음');
	await release();
	await until(async () => asked.length === 3, '물음');
	assert.equal(asked[2].request.providerSessionId, `provider-${heir.id}`);
	asked[2].resolve('이어받아 고치는 중입니다.');
	assert.equal((await reported(main.key)).sessionId, heir.id);
}));

test('줄을 서는 사이에 끝나거나 지운 일감은 담당이 새 일을 하고 있어도 묻지 않는다', () => queueing(async ({ core, hub, asked, release, reported }) => {
	const [done, gone] = [await owner(hub), await owner(hub)];
	await core.requestReport(done.key);
	await core.requestReport(gone.key);
	announce(done.agent, 'all', [{ text: '고치기', status: 'done' }]);
	await done.agent.reply('고쳤습니다.\n화면 없음: 시험');
	await until(async () => (await core.getTasks()).find(task => task.issueKey === done.key).status === 'review', '검토');
	await core.setTaskStatus(done.key, 'done');
	await core.sendMessage(done.id, '로그인 화면도 고쳐 주세요', []);
	announce(hub.agentFor(done.id), 'more', [{ text: '로그인', status: 'active' }]);
	await core.deleteTask(gone.key);
	await release();
	assert.match((await reported(done.key)).text, /일을 마쳤습니다/);
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.deepEqual([asked.length, (await core.getReports()).some(report => report.kind === 'progress' && report.issueKey === gone.key)], [2, false]);
}));

test('한 세션이 두 일감의 담당이면 요청한 일감을 묻고 그 일감의 보고로 남긴다', () => {
	const asked = [];
	return withHub({ quickAnswer: async request => { asked.push(request.question); return '여기까지 했습니다.'; } }, async (hub, core) => {
		const main = await owner(hub);
		await main.agent.reply('원인을 찾았습니다.');
		await untilSettled(core, main.id);
		await core.updateSession(main.id, { issueKey: 'ZZ-77' });
		await core.sendMessage(main.id, '둘째 일을 해 주세요', []);
		announce(hub.agentFor(main.id), 'second', [{ text: '둘째', status: 'active' }]);
		await hub.agentFor(main.id).reply('둘째도 여기까지 했습니다.');
		await untilSettled(core, main.id);
		await core.updateSession(main.id, { issueKey: '' });
		await core.requestReport(main.key);
		assert.equal((await progress(core)).issueKey, main.key);
		assert.match(asked[0], new RegExp(`${main.key} 「`));
	});
});

test('쉬는 담당의 사본에는 작업 중이라고 말하지 않는다', () => {
	const asked = [];
	return withHub({ quickAnswer: async request => { asked.push(request); return '원인만 찾았습니다.'; } }, async (hub, core) => {
		const main = await owner(hub);
		await core.requestReport(main.key);
		await progress(core);
		assert.match(quickPrompt(asked[0], true), /지금도 작업 중/);
		await main.agent.reply('원인만 찾았습니다.');
		await untilSettled(core, main.id);
		await core.requestReport(main.key);
		await until(async () => asked.length === 2, '두 번째 물음');
		for (const forked of [true, false]) {
			assert.doesNotMatch(quickPrompt(asked[1], forked).split('사용자 메시지:')[0], /작업 중(?!에)/);
		}
	});
});

test('테스트 데이터 정리 지시의 PC 경로는 카드와 일감 기록에 나가지 않는다', () => withHub({}, async (hub, core) => {
	const { sessionId } = await core.startCleanup();
	const session = await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === sessionId && item.issueKey), '일감');
	assert.match(hub.agentFor(sessionId).sent[0].text, /정리 목록: .*cleanup/, '담당은 목록의 자리를 받는다');
	const tasks = await core.getTasks();
	const shown = JSON.stringify([taskBoard(tasks, (await core.getSnapshot()).sessions).map(card => card.sessions), session.work, tasks, await core.getTaskEvents(session.issueKey)].map(value => value));
	assert.equal(shown.includes('정리 목록: '), false);
}));
