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
