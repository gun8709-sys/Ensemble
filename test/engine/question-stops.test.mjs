// 질문을 연 채 차례가 끊기거나, 도우미가 물은 채 끝나거나, 답을 넘기지 못했을 때.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const pick = value => [{ id: '1', values: [value] }];
const cardsOf = async (hub, id) => (await hub.core.getPendingQuestions()).filter(item => item.sessionId === id).map(item => item.entry);
const textsOf = (hub, id) => hub.agents.filter(agent => agent.options.sessionId === id).flatMap(agent => agent.sent.map(item => item.text));
const TEXT = '질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽';

/** 허브 하나를 열어 돌리고 치운다. box.hub 를 바꾸면 (다시 켜기) 그것을 치운다. */
const withHub = run => async () => {
	const box = { hub: await openHub() };
	try { await run(box.hub, box); } finally { await box.hub.close(); await removeDir(box.hub.dir); }
};
async function start(hub, name, kind = 'claude') {
	const session = await hub.core.createSession({ kind, name, cwd: hub.dir });
	await hub.core.sendMessage(session.id, '정해 주세요', []);
	return { id: session.id, agent: hub.agentFor(session.id) };
}
/** 질문 도구로 묻는다. 차례는 답을 기다리며 돌고 있다. */
async function askTool(hub, id, agent) {
	agent.requestPermission('ask-1', 'AskUserQuestion', { questions: [{ question: '상자는?', options: [{ label: '둥근 것' }, { label: '네모난 것' }] }] });
	return until(async () => (await cardsOf(hub, id))[0], '질문 카드');
}
/** Claude 가 백그라운드 작업의 끝남 알림 따위로 스스로 연 차례. */
async function again(hub, id, agent, text) {
	agent.emit({ type: 'turn-start' });
	await delay(10);
	await agent.reply(text);
	await untilSettled(hub.core, id);
}
/** 일감을 맡고 일하는 중인 세션. */
async function working(hub, name, kind) {
	const { id, agent } = await start(hub, name, kind);
	agent.emit({ type: 'tool-start', id: 'w', name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: name, alias: name, steps: [{ text: '고치기', status: 'active' }] } });
	const key = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === id)?.issueKey, '일감');
	return { id, agent, key };
}
async function family(hub, kind) {
	const parent = await start(hub, '맡긴 세션');
	parent.agent.emit({
		type: 'tool-start', id: 'help', name: 'mcp__session-chat__request_helpers', title: '도우미 요청',
		rawInput: { tasks: [{ title: '검사', instruction: '확인하세요', kind }] },
	});
	const child = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === parent.id), '도우미');
	await until(() => hub.agentFor(child.id)?.sent.length, '도우미 실행');
	await parent.agent.reply('결과 대기');
	await untilSettled(hub.core, parent.id);
	return { parent, id: child.id, agent: hub.agentFor(child.id), result: () => until(() => textsOf(hub, parent.id).find(text => text.startsWith('[도우미 결과]')), '도우미 결과') };
}

describe('질문 도구로 물은 채 끊긴 질문', () => {
	test('물은 뒤 대화에 쓴 말을 멈추고 읽게 하면 그 말이 답이다. 카드가 남아 다른 글을 막지 않는다', withHub(async hub => {
		const { id, agent } = await start(hub, '쓴 말이 답');
		const card = await askTool(hub, id, agent);
		await hub.core.sendMessage(id, '둥근 것으로 해 주세요', []);
		const said = (await hub.core.getHistory(id)).find(entry => entry.type === 'user' && entry.waiting);
		await hub.core.interrupt(id, true, said.id);
		await again(hub, id, agent, '둥근 것으로 했습니다.');
		assert.deepEqual(await cardsOf(hub, id), []);
		assert.equal((await hub.core.getHistory(id)).find(entry => entry.id === card.id).answer, '둥근 것으로 해 주세요');
		const peer = await hub.core.createSession({ kind: 'claude', name: '리뷰어', cwd: hub.dir });
		await hub.core.sendBetweenSessions(peer.id, id, '리뷰 통과');
		assert.match(textsOf(hub, id).at(-1), /리뷰 통과/);
	}));

	test('묻기 전에 쓴 말은 답이 아니다. 카드를 남긴다', withHub(async hub => {
		const { id, agent } = await start(hub, '앞서 쓴 말');
		await hub.core.sendMessage(id, '색도 봐 주세요', []);
		const card = await askTool(hub, id, agent);
		await hub.core.interrupt(id);
		await untilSettled(hub.core, id);
		assert.deepEqual((await cardsOf(hub, id)).map(entry => entry.id), [card.id]);
	}));

	test('프로세스가 끝나도 답할 수 있고, 답은 물은 글과 함께 간다', withHub(async hub => {
		const { id, agent } = await start(hub, '프로세스 끝남');
		const card = await askTool(hub, id, agent);
		agent.alive = false;
		agent.emit({ type: 'exit', error: '에이전트가 죽음' });
		await untilSettled(hub.core, id);
		await hub.core.answerQuestion(id, card.id, pick('둥근 것'));
		assert.deepEqual(textsOf(hub, id).slice(1), ['[질문 답변]\n- 상자는? → 둥근 것']);
	}));

	test('앱을 다시 켜면 이어 하지 않고 답을 기다리며, 읽지 못한 말은 답의 차례 뒤에 넘긴다', withHub(async (hub, box) => {
		const { id, agent } = await start(hub, '다시 켜기');
		const card = await askTool(hub, id, agent);
		await hub.core.sendMessage(id, '색도 봐 주세요', []);
		await hub.close();
		hub = box.hub = await openHub(hub.dir);
		await until(async () => (await hub.core.getHistory(id)).some(entry => /질문에 답하면/.test(entry.text ?? '')), '알림');
		assert.deepEqual(textsOf(hub, id), []);
		await hub.core.answerQuestion(id, card.id, pick('둥근 것'));
		assert.deepEqual(textsOf(hub, id), ['[질문 답변]\n- 상자는? → 둥근 것']);
		await hub.agentFor(id).reply('했습니다.');
		await until(() => /읽지 못했을 수 있는 메시지:\n- 색도 봐 주세요/.test(textsOf(hub, id).at(-1)), '못 읽은 말');
	}));

	test('차례가 오류로 끝나며 남은 도구 질문의 답도 글로 간다', withHub(async hub => {
		const { id, agent } = await start(hub, '오류로 끝남');
		const card = await askTool(hub, id, agent);
		agent.emit({ type: 'turn-end', ok: false, durationMs: 1, error: '네트워크 오류' });
		await untilSettled(hub.core, id);
		await hub.core.answerQuestion(id, card.id, pick('둥근 것'));
		assert.deepEqual(agent.permissionAnswers, []);
		assert.match(textsOf(hub, id).at(-1), /상자는\? → 둥근 것/);
	}));
});

describe('도우미가 물은 채 끝남', () => {
	for (const kind of ['claude', 'codex']) {
		test(`그사이 줄 선 글이 있어도 본 결과가 맡긴 세션에 간다 (${kind})`, withHub(async hub => {
			const helper = await family(hub, kind);
			await helper.agent.reply(TEXT);
			await untilSettled(hub.core, helper.id);
			await hub.core.sendBetweenSessions(helper.parent.id, helper.id, '진행 상황 알려줘');
			await hub.core.answerQuestion(helper.id, (await cardsOf(hub, helper.id))[0].id, '1');
			await hub.agentFor(helper.id).reply('최종 결과: 시험 12개 통과');
			await until(() => /진행 상황 알려줘/.test(textsOf(hub, helper.id).at(-1)), '줄 선 글');
			await hub.agentFor(helper.id).reply('네, 끝냈습니다.');
			assert.match(await helper.result(), /최종 결과: 시험 12개 통과\n\n네, 끝냈습니다\./);
			assert.equal(textsOf(hub, helper.parent.id).filter(text => text.startsWith('[도우미 결과]')).length, 1);
		}));
	}

	test('도구 질문 중 프로세스가 끝나면 답을 기다렸다가, 답한 뒤 결과가 한 번 간다', withHub(async hub => {
		const helper = await family(hub, 'claude');
		const card = await askTool(hub, helper.id, helper.agent);
		helper.agent.alive = false;
		helper.agent.emit({ type: 'exit', error: '에이전트가 죽음' });
		await untilSettled(hub.core, helper.id);
		await delay(50);
		assert.equal(textsOf(hub, helper.parent.id).length, 1, '답하기 전에는 실패로 넘기지 않는다');
		await hub.core.answerQuestion(helper.id, card.id, pick('둥근 것'));
		await hub.agentFor(helper.id).reply('최종 결과: 둥글게');
		assert.match(await helper.result(), /최종 결과: 둥글게/);
	}));

	test('물은 뒤 쓴 말을 멈추고 읽게 해도 도우미가 닫히지 않고, 그 결과가 간다', withHub(async hub => {
		const helper = await family(hub, 'claude');
		await askTool(hub, helper.id, helper.agent);
		await hub.core.sendMessage(helper.id, '둥근 것으로', []);
		const said = (await hub.core.getHistory(helper.id)).find(entry => entry.type === 'user' && entry.waiting);
		await hub.core.interrupt(helper.id, true, said.id);
		await delay(50);
		helper.agent.emit({ type: 'turn-start' });
		await delay(10);
		await helper.agent.reply('최종 결과: 둥글게');
		assert.match(await helper.result(), /최종 결과: 둥글게/);
	}));
});

describe('답을 모아 두는 동안', () => {
	test('제목만 같고 고를 것이 다르면 딴 질문이다. 앞 카드를 닫지 않는다', withHub(async hub => {
		const { id, agent } = await start(hub, '제목만 같음');
		await agent.reply('질문: 진행할까요?\n1. DB 옮기기\n2. 그만두기');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 진행할까요?\n1. 지금 배포\n2. 내일 배포');
		const cards = await cardsOf(hub, id);
		assert.equal(cards.length, 2);
		for (const card of cards) { await hub.core.answerQuestion(id, card.id, '1'); }
		assert.equal(textsOf(hub, id).at(-1), '[질문 답변]\n- 진행할까요? → 1. DB 옮기기\n- 진행할까요? → 1. 지금 배포');
	}));

	test('글을 넘기지 못하면 해 둔 답과 카드를 되돌려, 다시 보낼 때 함께 간다', withHub(async hub => {
		const { id, agent } = await start(hub, '넘기지 못함');
		await agent.reply('질문: 씬 방식은?\n1. 유지\n2. 옮김');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		const [first, second] = await cardsOf(hub, id);
		await hub.core.answerQuestion(id, first.id, '2');
		const send = agent.send;
		agent.send = () => { throw new Error('프로세스 한도'); };
		await assert.rejects(hub.core.sendMessage(id, '서밋은 내일', []), /프로세스 한도/);
		agent.send = send;
		assert.deepEqual((await cardsOf(hub, id)).map(entry => entry.id), [second.id]);
		await hub.core.sendMessage(id, '서밋은 내일', []);
		assert.equal(textsOf(hub, id).at(-1), '[질문 답변]\n- 씬 방식은? → 2. 옮김\n\n서밋은 내일');
	}));

	test('답을 넘기지 못하면 마지막 카드만 다시 열고, 앞서 한 답은 그대로 둔다', withHub(async hub => {
		const { id, agent } = await start(hub, '마지막 카드');
		await agent.reply('질문: 씬 방식은?\n1. 유지\n2. 옮김');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		const [first, second] = await cardsOf(hub, id);
		await hub.core.answerQuestion(id, first.id, '2');
		const send = agent.send;
		agent.send = () => { throw new Error('프로세스 한도'); };
		await assert.rejects(hub.core.answerQuestion(id, second.id, '1'), /프로세스 한도/);
		agent.send = send;
		assert.deepEqual((await cardsOf(hub, id)).map(entry => entry.id), [second.id]);
		await hub.core.answerQuestion(id, second.id, '1');
		assert.equal(textsOf(hub, id).at(-1), '[질문 답변]\n- 씬 방식은? → 2. 옮김\n- 서밋할지? → 1. 지금');
	}));

	test('답을 하나 해 둔 채 앱을 다시 켜도 그 답이 남아, 마저 답하면 함께 간다', withHub(async (hub, box) => {
		const { id, agent } = await start(hub, '답 남기기');
		await agent.reply('질문: 씬 방식은?\n1. 유지\n2. 옮김');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		const [first, second] = await cardsOf(hub, id);
		await hub.core.answerQuestion(id, first.id, '2');
		const stored = JSON.parse(await readFile(join(hub.dir, 'sessionHub', 'owned.json'), 'utf8')).sessions.find(item => item.id === id);
		assert.deepEqual([stored.answered, stored.openQuestions], [[first.id], [second.id]], '갑자기 꺼져도 남게 바로 저장한다');
		await hub.close();
		hub = box.hub = await openHub(hub.dir);
		await hub.core.getSnapshot();
		await hub.core.answerQuestion(id, second.id, '1');
		assert.equal(textsOf(hub, id).at(-1), '[질문 답변]\n- 씬 방식은? → 2. 옮김\n- 서밋할지? → 1. 지금');
	}));

	test('물은 일감이 끝났으면 질문이 열려 있어도 관리창의 새 지시를 막지 않고, 모아 둔 답은 새 대화로 넘어가지 않는다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '끝난 일감');
		await agent.reply('질문: 씬 방식은?\n1. 유지\n2. 옮김');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '2');
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.setTaskStatus(key, 'done');
		await hub.core.broadcast([id], '문서를 정리해 주세요');
		await until(() => /문서를 정리해 주세요/.test(textsOf(hub, id).at(-1)), '새 지시');
		assert.doesNotMatch(textsOf(hub, id).at(-1), /씬 방식은/);
		assert.deepEqual(await cardsOf(hub, id), []);
		await hub.agentFor(id).reply('정리했습니다.');
		await untilSettled(hub.core, id);
		assert.equal(textsOf(hub, id).some(text => /옮김/.test(text)), false, '끝난 일의 답을 새 대화에 넘기지 않는다');
	}));

	test('끝난 일감의 질문이 열린 채 다른 세션 글이 먼저 와도 관리창의 새 지시를 막지 않는다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '끝난 일감에 온 글');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.setTaskStatus(key, 'done');
		const peer = await hub.core.createSession({ kind: 'claude', name: '동료', cwd: hub.dir });
		await hub.core.sendBetweenSessions(peer.id, id, '참고하세요');
		await hub.core.broadcast([id], '문서를 정리해 주세요');
		await until(() => /문서를 정리해 주세요/.test(textsOf(hub, id).at(-1)), '새 지시');
		await hub.agentFor(id).reply('정리했습니다.');
		await until(() => /참고하세요/.test(textsOf(hub, id).at(-1)), '줄 선 세션 글');
	}));

	test('검토 중 도는 차례를 기다리던 답은 앱이 꺼져도 남아, 다시 켜면 한 번 간다', withHub(async (hub, box) => {
		const { id, agent, key } = await working(hub, '검토 중 꺼짐');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.setTaskStatus(key, 'review');
		agent.emit({ type: 'turn-start' });
		await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === id)?.state === 'busy', '스스로 연 차례');
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '2');
		assert.equal(textsOf(hub, id).length, 1, '도는 차례가 끝나기 전에는 넘기지 않는다');
		await hub.close();
		hub = box.hub = await openHub(hub.dir);
		await until(() => textsOf(hub, id).length, '남은 답');
		await delay(100);
		assert.deepEqual(textsOf(hub, id), ['2. 오른쪽']);
	}));

	test('줄 세운 지시는 답의 차례가 끝난 뒤에야 받은 일로 남는다. 그사이 스스로 연 차례가 끝나도 넘기지 않는다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '묻는 일감');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.broadcast([id], '문서도 정리해 주세요');
		await again(hub, id, agent, '맡겨 둔 명령이 끝났습니다.');
		await delay(50);
		assert.equal((await cardsOf(hub, id)).length, 1);
		assert.equal(textsOf(hub, id).length, 1);
		assert.equal((await hub.core.getSnapshot()).sessions.find(item => item.id === id).issueKey, key);
		assert.equal((await hub.core.getTaskEvents(key)).some(event => /문서도 정리/.test(event.summary)), false, '아직 받은 일이 아니다');
		assert.ok((await hub.core.getHistory(id)).some(entry => /받은 글을 줄 세웠습니다/.test(entry.text ?? '')));
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '1');
		assert.equal(textsOf(hub, id).at(-1), '1. 왼쪽');
		await agent.reply('왼쪽으로 했습니다.');
		await until(() => textsOf(hub, id).at(-1) === '문서도 정리해 주세요', '줄 선 지시');
		await until(async () => (await hub.core.getTaskEvents(key)).some(event => /문서도 정리/.test(event.summary)), '받은 일');
	}));

	test('질문이 열려 줄 선 새 지시는 그 일감을 완료로 옮기면 넘어간다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '완료로 옮김');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.broadcast([id], '문서를 정리해 주세요');
		assert.equal(textsOf(hub, id).length, 1);
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.setTaskStatus(key, 'done');
		await until(() => /문서를 정리해 주세요/.test(textsOf(hub, id).at(-1)), '새 지시');
	}));

	test('CLI 를 바꾸는 중이면 검토 중인 일감의 답도 끝난 뒤 한 번 넘긴다', withHub(async hub => {
		const { id, agent, key } = await working(hub, 'CLI 바꾸는 중');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.setTaskStatus(key, 'review');
		let ready;
		const cliReady = hub.core.cliReady;
		hub.core.cliReady = () => new Promise(resolve => { ready = resolve; });
		const answered = hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '2');
		await until(() => ready || textsOf(hub, id).length > 1, 'CLI 기다림');
		assert.equal(textsOf(hub, id).length, 1);
		hub.core.cliReady = cliReady;
		ready();
		await answered;
		assert.deepEqual(textsOf(hub, id).slice(1), ['2. 오른쪽']);
	}));

	test('1판 규칙을 받은 Codex 대화에는 새 규칙이 답과 함께 한 번만 간다', withHub(async (hub, box) => {
		const { id, agent } = await start(hub, '옛 규칙', 'codex');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.close();
		const path = join(hub.dir, 'sessionHub', 'owned.json');
		const state = JSON.parse(await readFile(path, 'utf8'));
		for (const record of state.sessions) { record.appliedContext.rulesVersion = 1; }
		for (const name of [path, path + '.bak']) { await writeFile(name, JSON.stringify(state)); }
		hub = box.hub = await openHub(hub.dir);
		await hub.core.getSnapshot();
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '1');
		await hub.agentFor(id).reply('했습니다.');
		await untilSettled(hub.core, id);
		await hub.core.sendMessage(id, '다음', []);
		const rule = /모든 질문의 답을 받을 때까지 다른 세션의 글이나 새 지시도 전하지 않습니다/;
		assert.deepEqual(textsOf(hub, id).map(text => rule.test(text)), [true, false]);
		assert.match(textsOf(hub, id)[0], /\n1\. 왼쪽$/);
	}));

	test('일괄 지시로 보낸 /compact 는 질문이 열려 있어도 바로 간다', withHub(async hub => {
		const { id, agent } = await start(hub, '압축');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.broadcast([id], '/compact');
		assert.equal(textsOf(hub, id).at(-1), '/compact');
		assert.equal((await cardsOf(hub, id)).length, 1);
	}));
});

describe('줄 선 글과 받아 둔 답이 사라지지 않는다', () => {
	const stateOf = (hub, id) => hub.core.runtimes.get(id).state;
	/** 질문이 열린 채 검토로 간 일감. CLI 가 스스로 연 차례가 도는 중에 답한다. */
	async function answeredInReview(hub, name) {
		const { id, agent, key } = await working(hub, name);
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.setTaskStatus(key, 'review');
		agent.emit({ type: 'turn-start' });
		await until(() => stateOf(hub, id) === 'busy', '스스로 연 차례');
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '2');
		assert.equal(textsOf(hub, id).length, 1, '도는 차례가 끝나기 전에는 넘기지 않는다');
		assert.ok((await hub.core.getHistory(id)).some(entry => /답을 받아 두었습니다/.test(entry.text ?? '')));
		return { id, agent, key };
	}

	for (const kind of ['claude', 'codex']) {
		test(`질문 때문에 줄 선 글은 답한 차례를 중단해도 넘어간다 (${kind})`, withHub(async hub => {
			const { id, agent } = await start(hub, '중단해도 남음', kind);
			const peer = await hub.core.createSession({ kind: 'claude', name: '동료', cwd: hub.dir });
			await hub.core.sendBetweenSessions(peer.id, id, '하는 중에 온 글');
			await agent.reply(TEXT);
			await untilSettled(hub.core, id);
			await hub.core.sendBetweenSessions(peer.id, id, '리뷰 통과');
			await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '1');
			await hub.core.interrupt(id);
			for (let turn = 0; turn < 2; turn++) {
				const now = hub.agentFor(id);
				now.emit({ type: 'turn-end', ok: turn > 0, error: turn ? undefined : '중단' });
				await delay(60);
			}
			const got = textsOf(hub, id).join('\n');
			assert.match(got, /하는 중에 온 글/);
			assert.match(got, /리뷰 통과/);
		}));
	}

	for (const error of ['에이전트가 죽음', undefined]) {
		test(`검토 중 받아 둔 답은 그 차례의 프로세스가 끝나도 넘어간다 (${error ? '오류' : '조용히'})`, withHub(async hub => {
			const { id, agent } = await answeredInReview(hub, '검토 중 프로세스 끝남');
			agent.alive = false;
			agent.emit({ type: 'exit', error });
			await until(() => textsOf(hub, id).length === 2, '답');
			assert.equal(textsOf(hub, id).at(-1), '2. 오른쪽');
			assert.equal(hub.core.runtimes.get(id).record.answered, undefined);
		}));
	}

	test('한도로 끝난 차례 뒤에 남은 답은 한도가 풀린 뒤 한 번 넘긴다', withHub(async hub => {
		const { id, agent } = await answeredInReview(hub, '검토 중 한도');
		agent.emit({ type: 'turn-end', ok: false, durationMs: 1, error: "You've hit your limit" });
		await untilSettled(hub.core, id);
		await delay(50);
		assert.equal(textsOf(hub, id).length, 1);
		const { record } = hub.core.runtimes.get(id);
		record.limitStop = { at: 0, resetsAt: 1 };
		await hub.core.resumeAfterLimits();
		assert.deepEqual(textsOf(hub, id).slice(1), ['2. 오른쪽']);
	}));

	test('Codex 의 도는 차례에 한 답은 받아 두고, 한도로 끝난 뒤 «멈춘 일 깨우기» 로 넘긴다', withHub(async hub => {
		const { id, agent } = await working(hub, 'Codex 한도', 'codex');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		agent.emit({ type: 'turn-start' });
		await until(() => stateOf(hub, id) === 'busy', '도는 차례');
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '1');
		agent.emit({ type: 'turn-end', ok: false, durationMs: 1, error: "You've hit your limit" });
		await untilSettled(hub.core, id);
		await delay(50);
		assert.equal(textsOf(hub, id).length, 1);
		assert.equal((await hub.core.resumeStalled([id])).resumed.length, 1);
		assert.deepEqual(textsOf(hub, id).slice(1), ['1. 왼쪽']);
	}));

	test('검토 피드백은 먼저 한 답과 함께 간다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '피드백과 답');
		await agent.reply('질문: 씬 방식은?\n1. 유지\n2. 옮김');
		await untilSettled(hub.core, id);
		await again(hub, id, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		await hub.core.answerQuestion(id, (await cardsOf(hub, id))[0].id, '2');
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.sendBetweenSessions(undefined, id, '색이 틀림', key);
		assert.match(textsOf(hub, id).at(-1), /- 씬 방식은\? → 2\. 옮김\n\n\[.+\] 검토 피드백: 색이 틀림$/);
		await agent.reply('고쳤습니다.');
		await untilSettled(hub.core, id);
		assert.equal(textsOf(hub, id).length, 2, '답이 뒤늦게 따로 가지 않는다');
	}));

	test('도우미가 도는 중에 한 답은 도우미와 함께 지워지지 않는다', withHub(async hub => {
		const parent = await working(hub, '맡긴 세션');
		parent.agent.emit({ type: 'tool-start', id: 'help', name: 'mcp__session-chat__request_helpers', title: '도우미 요청', rawInput: { tasks: [{ title: '검사', instruction: '확인하세요', kind: 'claude' }] } });
		const child = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === parent.id), '도우미');
		await until(() => hub.agentFor(child.id)?.sent.length, '도우미 실행');
		await parent.agent.reply('결과 대기');
		await untilSettled(hub.core, parent.id);
		const agent = hub.agentFor(child.id);
		await agent.reply(TEXT);
		await untilSettled(hub.core, child.id);
		await hub.core.setTaskStatus(parent.key, 'review');
		agent.emit({ type: 'turn-start' });
		await until(() => stateOf(hub, child.id) === 'busy', '도는 차례');
		await hub.core.answerQuestion(child.id, (await cardsOf(hub, child.id))[0].id, '2');
		await agent.reply('아직 답을 기다립니다.');
		await until(() => textsOf(hub, child.id).at(-1) === '2. 오른쪽', '답');
		assert.ok(hub.core.runtimes.has(child.id));
	}));

	test('답을 적기 전에 꺼져 카드가 다시 열려도 답은 한 번만 간다', withHub(async (hub, box) => {
		const { id, agent } = await start(hub, '저장 어긋남');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		const [card] = await cardsOf(hub, id);
		await hub.close();
		const path = join(hub.dir, 'sessionHub', 'owned.json');
		const state = JSON.parse(await readFile(path, 'utf8'));
		Object.assign(state.sessions.find(item => item.id === id), { answered: [card.id], openQuestions: undefined });
		for (const name of [path, path + '.bak']) { await writeFile(name, JSON.stringify(state)); }
		hub = box.hub = await openHub(hub.dir);
		await until(async () => (await cardsOf(hub, id)).length, '다시 열린 카드');
		await hub.core.answerQuestion(id, card.id, '1');
		assert.deepEqual(textsOf(hub, id), ['1. 왼쪽']);
	}));

	test('질문이 열린 세션에 완료 요청을 거듭해도 줄에는 하나만 서고, 줄 선 글이 CLI 업데이트를 막지 않는다', withHub(async hub => {
		const { id, agent, key } = await working(hub, '완료 요청');
		await agent.reply(TEXT);
		await untilSettled(hub.core, id);
		await hub.core.finishTask(key);
		const runtime = hub.core.runtimes.get(id);
		runtime.finishRequest.at = 0;
		await assert.rejects(hub.core.finishTask(key), /이미 줄 서 있습니다/);
		assert.equal(runtime.queued.length, 1);
		assert.equal(hub.core.cliUpdater.options.busy('claude'), false);
	}));
});
