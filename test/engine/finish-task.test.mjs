// 일감 화면의 «완료까지 하기»: 멈춘 일감을 그 일감을 하던 세션에 끝까지 하라고 시킨다.
// 든 세션이 있으면 그 세션에, 모두 떠났으면 마지막으로 일한 세션을 일감으로 되돌려 보낸다. 그 세션이 다른 일을 하는 중이면 거절한다.

import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openHub, removeDir, until, untilSettled } from './helpers.mjs';

const WORK_STATUS = 'mcp__session-chat__work_status';

describe('일감 완료까지 하기', () => {

	let hub;

	before(async () => {
		hub = await openHub();
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessionOf = async id => (await hub.core.getSnapshot()).sessions.find(session => session.id === id);
	const taskOf = async key => (await hub.core.getTasks()).find(task => task.issueKey === key);

	/** 세션에 일을 시키고 단계 하나를 남긴 채 차례를 끝낸다 (일감이 진행 중에 멈춘 모양). */
	async function stalledTask(name, instruction, kind = 'claude') {
		const session = await hub.core.createSession({ kind, name });
		await hub.core.sendMessage(session.id, instruction, []);
		const agent = hub.agentFor(session.id);
		agent.emit({ type: 'tool-start', id: `w${Math.random()}`, name: WORK_STATUS, title: '작업 알림', rawInput: { task: instruction, steps: [{ text: '고치기', status: 'done' }, { text: '커밋', status: 'active' }] } });
		const key = await until(async () => (await sessionOf(session.id))?.issueKey, '일감 생김');
		await agent.reply('고쳤습니다. 커밋은 리뷰 뒤에 하겠습니다.');
		await untilSettled(hub.core, session.id);
		return { session, agent, key };
	}

	test('검토 피드백마다 기존 진행률을 지우고 새 단계와 최종 보고로 검토에 복귀한다', async () => {
		const { core } = hub;
		const { session, agent, key } = await stalledTask('반복 수정', '표시 수정', 'codex');
		await core.setTaskStatus(key, 'review');
		for (const task of ['문구 수정', '색상 수정']) {
			await core.sendBetweenSessions(undefined, session.id, task, key);
			assert.equal((await taskOf(key)).progress, 0);
			for (const status of ['active', 'done']) {
				agent.emit({ type: 'tool-start', id: task + status, name: WORK_STATUS, title: '작업 알림',
					rawInput: { task, steps: [{ text: '수정', status: 'done' }, { text: '검증', status }] } });
				await core.runtimes.get(session.id).taskQueue;
				assert.equal((await taskOf(key)).status, 'doing');
				assert.equal((await taskOf(key)).progress, status === 'active' ? 50 : 95);
			}
			await agent.reply('수정 및 검증 완료');
			await untilSettled(core, session.id);
			assert.equal((await taskOf(key)).status, 'review');
			assert.equal((await taskOf(key)).progress, 100);
		}
	});

	test('검토 피드백 질문은 자유 답변과 선택지를 한 번씩 받고 수정 중 상태를 유지한다', async () => {
		const { core } = hub;
		const { session, agent, key } = await stalledTask('검토 질문', '업데이트 확인', 'codex');
		await core.setTaskStatus(key, 'review');
		await core.sendBetweenSessions(undefined, session.id, '다른 PC 확인', key);
		for (const [question, answer, expected] of [
			['질문: 표시 버전은?', '0.2.20', '0.2.20'],
			['질문: 상태는?\n1. 최신\n2. 대기', '2', '2. 대기'],
		]) {
			await agent.reply(question);
			await untilSettled(core, session.id);
			const card = (await core.getHistory(session.id)).find(item => item.type === 'question' && item.answer === undefined);
			assert.ok(card);
			const count = agent.sent.length;
			await core.answerQuestion(session.id, '없는 질문', answer);
			await Promise.all([1, 2].map(() => core.answerQuestion(session.id, card.id, answer)));
			assert.equal(agent.sent.length, count + 1);
			assert.equal(agent.sent.at(-1).text, expected);
			assert.equal((await taskOf(key)).status, 'doing');
		}
		await agent.reply('확인 완료');
		await untilSettled(core, session.id);
		assert.equal((await taskOf(key)).status, 'review');
		assert.equal((await core.getTaskEvents(key)).filter(event => event.kind === 'answer').length, 2);
	});

	test('검토 중인 일감의 차례가 도는 중에 한 답도 거절하지 않고, 그 차례가 끝나면 넘긴다', async () => {
		const { core } = hub;
		const { session, agent, key } = await stalledTask('일하는 중 답', '질문 두 번', 'claude');
		await core.sendMessage(session.id, '이어서', []);
		await agent.reply('질문: 상태는?\n1. 최신\n2. 대기');
		await untilSettled(core, session.id);
		await core.setTaskStatus(key, 'review');
		const card = (await core.getHistory(session.id)).find(item => item.type === 'question' && item.answer === undefined);
		const runtime = core.runtimes.get(session.id);
		runtime.state = 'busy';
		const count = agent.sent.length;
		await core.answerQuestion(session.id, card.id, '2');
		assert.equal(agent.sent.length, count);
		assert.deepEqual(runtime.record.answered, [card.id]);
		await agent.reply('하던 일 끝');
		await until(() => agent.sent.length === count + 1, '답 전달');
		assert.equal(agent.sent.at(-1).text, '2. 대기');
		assert.equal(runtime.record.answered, undefined);
		await agent.reply('확인 완료');
		await untilSettled(core, session.id);
	});

	test('검토가 아닌 일감의 피드백에 붙인 첨부도 담당에게 전달한다', async () => {
		const { core } = hub;
		const { session, key } = await stalledTask('첨부 피드백', '일감 상태 확인', 'codex');
		await core.sendBetweenSessions(undefined, session.id, '[' + key + '] 피드백: 표시한 곳 수정', undefined, [{ name: 'mark.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }]);
		assert.equal(hub.agentFor(session.id).sent.at(-1).attachments[0].name, 'mark.png');
		await hub.agentFor(session.id).reply('수정 완료');
		await untilSettled(core, session.id);
	});

	test('검토 중에는 자동 배정과 수동 우회를 막고, 승인하면 대기한 지시를 새 일로 넘긴다', async () => {
		const { core } = hub;
		const { session, key } = await stalledTask('검토 게이트', '일감 상태 확인', 'codex');
		await core.sendMessage(session.id, '작업 계속', []);
		await core.sendMessage(session.id, '대기한 지시', []);
		await core.setTaskStatus(key, 'review');
		await hub.agentFor(session.id).reply('검토 요청');
		await untilSettled(core, session.id);
		assert.equal(core.runtimes.get(session.id).queued.length, 1);
		assert.ok(!core.dispatchCandidates().some(item => item.id === session.id));
		await assert.rejects(core.dispatch('다른 일', session.id), /검토/);
		await assert.rejects(core.sendMessage(session.id, '[' + key + '] 검토 피드백: 우회', []), /검토/);
		await assert.rejects(core.sendBetweenSessions(undefined, session.id, '일반 피드백'), /검토/);
		await assert.rejects(core.sendBetweenSessions(session.id, session.id, '우회', key), /검토/);
		await assert.rejects(core.sendBetweenSessions(undefined, session.id, '다른 일감', 'AI-999'), /검토/);
		await core.sendBetweenSessions(undefined, session.id, '여백 수정', key, [{ name: 'mark.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }]);
		assert.equal((await taskOf(key)).status, 'doing');
		assert.equal((await taskOf(key)).progress, 0);
		await assert.rejects(core.setTaskStatus(key, 'done'), /검토/);
		assert.equal(hub.agentFor(session.id).sent.at(-1).attachments[0].name, 'mark.png');
		assert.equal((await core.getHistory(session.id)).filter(entry => entry.type === 'user').at(-1).attachments[0].name, 'mark.png');
		assert.equal(hub.agentFor(session.id).sent.at(-1).text, '[' + key + '] 검토 피드백: 여백 수정');
		await assert.rejects(core.sendBetweenSessions(undefined, session.id, '중복', key), /작업/);
		const parent = hub.agentFor(session.id);
		await core.sendMessage(session.id, '간격도 수정', []);
		await parent.reply('여백 수정');
		await until(() => parent.sent.at(-1).text === '간격도 수정', '피드백 중 채팅 전달');
		assert.equal((await taskOf(key)).status, 'doing');
		assert.equal(parent.sent.some(item => item.text === '대기한 지시'), false);
		parent.emit({ type: 'tool-start', id: 'review-helper', name: 'mcp__session-chat__request_helpers', title: '도우미 요청',
			rawInput: { tasks: [{ title: '여백 확인', instruction: '수정된 여백 확인' }] } });
		const helper = await until(async () => (await core.getSnapshot()).sessions.find(s => s.helperOf === session.id), '검토 도우미 생성');
		assert.equal(helper.issueKey, key);
		await until(() => hub.agentFor(helper.id)?.sent.length, '도우미 지시 전달');
		await assert.rejects(core.sendMessage(helper.id, '일반 지시', []), /검토/);
		await parent.reply('도우미 확인 대기');
		await untilSettled(core, session.id);
		assert.equal((await taskOf(key)).status, 'doing');
		await hub.agentFor(helper.id).reply('여백 확인 완료');
		await until(() => parent.sent.at(-1).text.startsWith('[도우미 결과]'), '검토 중 결과 전달');
		assert.match(parent.sent.at(-1).text, /여백 확인 완료/);
		assert.equal(parent.sent.some(item => item.text === '대기한 지시'), false);
		await parent.reply('여백 수정 완료');
		await untilSettled(core, session.id);
		assert.equal((await taskOf(key)).status, 'review');
		assert.equal(core.runtimes.get(session.id).queued.length, 1);
		assert.equal((await core.getTaskEvents(key)).filter(event => event.kind === 'feedback').length, 1);
		await assert.rejects(core.updateSession(session.id, { issueKey: 'AI-999' }), /검토/);
		await assert.rejects(core.deleteTask(key), /검토/);
		await assert.rejects(core.removeTaskFromBoard(key, true), /검토/);
		await core.recordTaskEvent({ issueKey: key, kind: 'work', summary: '늦은 기록', status: 'doing' });
		assert.equal((await taskOf(key)).status, 'review');
		await core.setTaskStatus(key, 'done');
		assert.equal(hub.agentFor(session.id).sent.at(-1).text, '대기한 지시');
		assert.equal((await sessionOf(session.id)).issueKey, undefined);
		await hub.agentFor(session.id).reply('새 일 처리');
		await untilSettled(core, session.id);
	});

	test('코덱스에서 멈춘 일감을 직접 클로드에 인계하고 같은 요청은 한 번만 보낸다', async () => {
		const { session, agent, key } = await stalledTask('코덱스 작업', '충돌 수정 패치는 준비했습니다', 'codex');
		const before = agent.sent.length;
		const outcomes = await Promise.allSettled([hub.core.finishTask(key, true), hub.core.finishTask(key, true)]);
		const created = outcomes.find(result => result.status === 'fulfilled')?.value;
		assert.ok(created);
		assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
		assert.notEqual(created.sessionId, session.id);
		const successor = await sessionOf(created.sessionId);
		assert.equal(successor.kind, 'claude');
		assert.equal(successor.issueKey, key);
		assert.equal(successor.cwd, session.cwd);
		assert.equal(agent.sent.length, before);
		const prompt = hub.agentFor(created.sessionId).sent[0].text;
		assert.match(prompt, /충돌 수정 패치는 준비했습니다/);
		assert.match(prompt, /검토\(--status review\)로 기록하세요/);
		assert.ok((await hub.core.getTaskEvents(key)).some(event => event.kind === 'handoff' && event.toSessionId === created.sessionId));
		await assert.rejects(hub.core.finishTask(key, true), /완료 요청을 이미 보냈습니다/);
	});

	test('기존 담당자가 리뷰어로 바뀌면 완료 요청과 인계를 차단한다', async () => {
		const { session, key } = await stalledTask('검수', '화면 배치 수정');
		await hub.core.updateSession(session.id, { reviewer: { role: '화면 검수', scope: '화면 변경' } });
		await assert.rejects(hub.core.updateSession(session.id, { issueKey: key }), /리뷰어/);
		for (const transfer of [false, true]) {
			await assert.rejects(hub.core.finishTask(key, transfer), /리뷰어/);
		}
		assert.equal((await sessionOf(session.id)).issueKey, undefined);
	});

	test('든 세션에 남은 일을 끝내고 검토로 기록하라고 보낸다', async () => {
		const { session, agent, key } = await stalledTask('로그인', '로그인 토큰 만료 버그 고쳐줘');
		assert.equal((await taskOf(key)).status, 'doing');
		const before = agent.sent.length;
		const result = await hub.core.finishTask(key);
		assert.deepEqual(result, { sessionId: session.id, sessionName: (await sessionOf(session.id)).name });
		await until(() => agent.sent.length > before, '완료 요청 전달');
		const sent = agent.sent.at(-1).text;
		assert.match(sent, new RegExp(`^\\[${key} 완료 요청\\] 사용자가 일감 ${key}`));
		assert.match(sent, /% 에서 멈춰 있습니다/);
		assert.match(sent, /검토\(--status review\)로 기록하세요/);
		const history = await hub.core.getHistory(session.id);
		assert.equal(history.at(-1).broadcast, true, '열린 질문의 답으로 보지 않게 관리창 지시로 남는다');
		const events = await hub.core.getTaskEvents(key);
		assert.ok(events.some(event => event.kind === 'message' && event.actor === 'user' && event.summary.startsWith(`[${key} 완료 요청]`)), '일감 흐름에 사용자 지시로 남는다');
		// 알림을 못 보고 다시 눌러도 하는 중에는 거듭 보내지 않는다
		const sentCount = agent.sent.length;
		await assert.rejects(hub.core.finishTask(key), /완료 요청을 이미 보냈습니다/);
		assert.equal(agent.sent.length, sentCount);
		await agent.reply('커밋까지 마쳤습니다.');
		await untilSettled(hub.core, session.id);

		await hub.core.setTaskStatus(key, 'review');
		await hub.core.setTaskStatus(key, 'done');
		await assert.rejects(hub.core.finishTask(key), /이미 완료되었습니다/);
		await assert.rejects(hub.core.finishTask('AI-999'), /일감을 찾지 못했습니다/);
	});

	test('에이전트가 기록 스크립트로 방금 검토로 남긴 일감은 감시 알림을 기다리지 않고 거절한다 (다시 열지 않는다)', async () => {
		const { session, key } = await stalledTask('스크립트 완료', '검색 결과 정렬 고쳐줘');
		// 다른 프로세스가 덧붙인 것처럼 파일에 바로 쓴다
		const line = JSON.stringify({ id: `script-${Date.now()}`, ts: Date.now(), issueKey: key, kind: 'status', summary: '구버전 스크립트 완료', sessionId: session.id, status: 'done' });
		appendFileSync(join(hub.dir, 'tasks', 'events.jsonl'), line + '\n');
		await assert.rejects(hub.core.finishTask(key), /검토/);
		assert.equal((await taskOf(key)).status, 'review', '완료 요청이 일감을 다시 열지 않는다');
	});

	test('모두 떠난 일감은 마지막 세션을 되돌려 보내고, 그 세션이 다른 일을 하는 중이면 거절한다', async () => {
		const first = await stalledTask('결제', '결제 오류 고쳐줘');
		const second = await stalledTask('알림', '알림이 두 번 오는 버그 고쳐줘');
		// 결제 세션이 알림 일감으로 옮겨 가 결제 일감은 든 세션이 없다
		await hub.core.sendMessage(first.session.id, `${second.key} 도 같이 봐줘`, []);
		await until(async () => (await sessionOf(first.session.id)).issueKey === second.key, '다른 일감으로 옮김');
		await first.agent.reply('같이 보겠습니다.');
		await untilSettled(hub.core, first.session.id);
		await assert.rejects(hub.core.finishTask(first.key), new RegExp(`다른 일\\(${second.key}\\)을 하고 있어 맡기지 않았습니다`));

		// 옮겨 간 일감이 끝나면 결제 세션을 결제 일감으로 되돌려 보낸다
		await hub.core.setTaskStatus(second.key, 'review');
		await hub.core.setTaskStatus(second.key, 'done');
		const before = first.agent.sent.length;
		const result = await hub.core.finishTask(first.key);
		assert.equal(result.sessionId, first.session.id);
		assert.equal((await sessionOf(first.session.id)).issueKey, first.key, '일감으로 되돌아온다');
		await until(() => first.agent.sent.length > before, '완료 요청 전달');
		assert.match(first.agent.sent.at(-1).text, new RegExp(`^\\[${first.key} 완료 요청\\]`));
		await first.agent.reply('결제 일감을 마저 끝냈습니다.');
		await untilSettled(hub.core, first.session.id);
	});

	test('빨리 진행은 맡은 세션에 단계를 지우지 않고 보내며, 검토·완료 일감은 거절한다', async () => {
		const { session, agent, key } = await stalledTask('서두를 일', '목록 정렬 고쳐줘');
		const before = await taskOf(key);
		const work = (await sessionOf(session.id)).work;
		const outcomes = await Promise.allSettled([hub.core.hurryTask(key), hub.core.hurryTask(key)]);
		assert.deepEqual(outcomes.map(item => item.status).sort(), ['fulfilled', 'rejected'], '거듭 누르면 한 번만 보낸다');
		await until(() => agent.sent.at(-1).text.startsWith(`[${key} 빨리 진행]`), '빨리 진행 전달');
		assert.match(agent.sent.at(-1).text, /request_helpers/);
		assert.equal((await taskOf(key)).progress, before.progress, '진행률을 유지한다');
		assert.deepEqual((await sessionOf(session.id)).work?.steps, work?.steps);
		assert.equal((await hub.core.getHistory(session.id)).filter(entry => entry.type === 'user').at(-1).broadcast, true);
		await agent.reply('나눠서 진행했습니다.');
		await untilSettled(hub.core, session.id);

		await hub.core.setTaskStatus(key, 'review');
		const count = agent.sent.length;
		await assert.rejects(hub.core.hurryTask(key), /검토 중이라/);
		await hub.core.setTaskStatus(key, 'done');
		await assert.rejects(hub.core.hurryTask(key), /이미 완료되어/);
		await assert.rejects(hub.core.hurryTask('AI-999'), /일감을 찾지 못했습니다/);
		assert.equal(agent.sent.length, count);
	});

	test('검토 피드백을 고치는 중인 일감도 빨리 진행을 받고 진행 상태를 지킨다', async () => {
		const { session, agent, key } = await stalledTask('피드백 서두르기', '아이콘 고쳐줘');
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.sendBetweenSessions(undefined, session.id, '색 수정', key);
		assert.equal((await taskOf(key)).status, 'doing');
		await hub.core.hurryTask(key);
		await until(() => agent.sent.at(-1).text.startsWith(`[${key} 빨리 진행]`), '수정 중 전달');
		assert.equal((await taskOf(key)).status, 'doing');
	});

	test('작업 중인 코덱스에 줄 선 빨리 진행은 한 번만 서고, 그사이 끝난 일감이면 버린다', async () => {
		const { session, agent, key } = await stalledTask('줄 서기', '창 크기 고쳐줘', 'codex');
		const { core } = hub;
		const runtime = core.runtimes.get(session.id);
		await core.sendMessage(session.id, '계속', []);
		await core.hurryTask(key);
		assert.equal(runtime.queued.length, 1);
		core.hurryRequests.clear(); // 1분이 지난 것과 같다
		await assert.rejects(core.hurryTask(key), /이미 줄 서 있습니다/);
		await core.setTaskStatus(key, 'review');
		await agent.reply('끝냈습니다.');
		await untilSettled(core, session.id);
		await core.setTaskStatus(key, 'done');
		assert.equal(runtime.queued.length, 0);
		assert.equal(agent.sent.some(item => item.text.includes('빨리 진행')), false, '끝난 일감을 다시 시키지 않는다');
		assert.equal((await taskOf(key)).status, 'done');

		// 일감이 아직 진행 중이면 차례가 끝난 뒤 넘긴다
		const next = await stalledTask('줄 전달', '글꼴 고쳐줘', 'codex');
		await core.sendMessage(next.session.id, '계속', []);
		await core.hurryTask(next.key);
		await next.agent.reply('아직 남았습니다.');
		await until(() => next.agent.sent.at(-1).text.startsWith(`[${next.key} 빨리 진행]`), '차례가 끝난 뒤 전달');
	});

	test('검토 전에 줄 선 빨리 진행이 남아도 피드백 수정 중에 새 요청을 막지 않는다', async () => {
		const { session, agent, key } = await stalledTask('줄에 갇힘', '여백 고쳐줘', 'codex');
		const { core } = hub;
		const runtime = core.runtimes.get(session.id);
		await core.sendMessage(session.id, '계속', []);
		await core.hurryTask(key);
		agent.emit({ type: 'exit', code: 1, error: '비정상 종료' });
		await until(async () => (await sessionOf(session.id)).state === 'error', '오류 종료');
		assert.equal(runtime.queued.length, 1);
		await core.setTaskStatus(key, 'review');
		await core.sendBetweenSessions(undefined, session.id, '여백 다시', key);
		await core.hurryTask(key); // 피드백으로 다시 열렸으니 1분을 기다리지 않는다
		assert.deepEqual(runtime.queued.map(item => [item.hurryKey, item.feedbackKey]), [[key, key]]);
		await hub.agentFor(session.id).reply('여백 반쯤 고침');
		await until(() => hub.agentFor(session.id).sent.at(-1).text.startsWith(`[${key} 빨리 진행]`), '수정 중 전달');
		assert.equal(runtime.queued.length, 0);
	});

	test('오류로 멈춘 세션에 줄 선 빨리 진행은 다시 누르면 바로 한 번만 전달한다', async () => {
		const { session, agent, key } = await stalledTask('오류로 멈춤', '정렬 순서 고쳐줘', 'codex');
		const { core } = hub;
		const runtime = core.runtimes.get(session.id);
		await core.sendMessage(session.id, '계속', []);
		await core.hurryTask(key);
		agent.emit({ type: 'exit', code: 1, error: '비정상 종료' });
		await until(async () => (await sessionOf(session.id)).state === 'error', '오류 종료');
		assert.equal(runtime.queued.length, 1);
		await core.hurryTask(key);
		assert.equal(runtime.queued.length, 0);
		const delivered = () => [...new Set([agent, hub.agentFor(session.id)])].flatMap(item => item.sent).filter(item => item.text.startsWith(`[${key} 빨리 진행]`)).length;
		await until(() => delivered() === 1, '멈춘 대화를 이어 전달');
		await hub.agentFor(session.id).reply('이어서 하는 중입니다.');
		await untilSettled(core, session.id);
		assert.equal(delivered(), 1, '다음 차례에 거듭 넘기지 않는다');
	});

	test('피드백을 고치는 중이면 최근에 움직인 다른 세션이 아니라 피드백을 받은 세션에 보낸다', async () => {
		const { session, key } = await stalledTask('피드백 받을 세션', '간격 고쳐줘');
		const other = await hub.core.createSession({ kind: 'claude', name: '같이 든 세션', issueKey: key });
		await hub.core.setTaskStatus(key, 'review');
		hub.core.runtimes.get(other.id).record.lastActivityAt = 1; // 피드백은 최근에 일한 세션이 받는다
		await hub.core.sendBetweenSessions(undefined, session.id, '간격 다시', key);
		hub.core.runtimes.get(other.id).record.lastActivityAt = Date.now() + 60000;
		assert.equal((await hub.core.hurryTask(key)).sessionId, session.id);
	});

	test('숨긴 세션에는 보내지 않는다', async () => {
		const { session, agent, key } = await stalledTask('숨길 세션', '설정 화면 글자 크기 고쳐줘');
		await hub.core.updateSession(session.id, { hidden: true });
		const before = agent.sent.length;
		await assert.rejects(hub.core.finishTask(key), /일감을 하던 세션이 숨겨져 있습니다/);
		assert.equal(agent.sent.length, before, '숨긴 세션은 깨우지 않는다');
	});
});
