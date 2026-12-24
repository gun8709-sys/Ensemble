// 일감의 끝과 리뷰: 리뷰어가 여러 일감의 리뷰를 함께 볼 때 카드에는 그 일감이 요청한 리뷰만 나오고,
// 요청한 리뷰가 끝나고 일하는 세션이 없어야 일감이 검토로 간다.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { givesVerdict, openReview, reviewFor } = await import(compiled('sessionHub/common/taskReview.js'));
const { taskBoard } = await import(compiled('sessionHub/common/taskBoard.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';

test('판정과 접수·먼저 알림·중간 소식을 가른다', () => {
	for (const text of ['[리뷰 결과 · 도도 캐릭터·아이콘] 판정: 통과 (필수 0)', '[재검토 결과 · AI-233 병원놀이] **통과.**', '[리뷰 전체 판정 · AI-233] **수정 필요: 필수 2건.**', '판정: 통과', '[리뷰 결과 · AI-233 <누름과 단계 진행>] 판정: 한 곳만 고치면 통과', '아이콘 재검\n## 판정\n통과']) {
		assert.equal(givesVerdict(text), true, text);
	}
	for (const text of ['정렬 리뷰 접수함. 도우미에 맡겼고 결과는 그 세션이 직접 보냄. 커밋·배포는 판정 뒤에 할 것.', '[리뷰 진행 · 질문 처리 개편] 접수함. 커밋은 전체 판정 뒤에 할 것.',
		'[리뷰 접수 · 일감 완료 판정] 도우미 셋이 나눠 봄', '[리뷰 먼저 알림 · 질문 처리] 필수 2건', '[리뷰 결과 · 병원놀이 · 먼저 보내는 필수 1건]', '확인. 계속 봄']) {
		assert.equal(givesVerdict(text), false, text);
	}
});

test('소식은 요청을 열지 않고, 도우미는 글에 적힌 요청이나 아직 맡기지 않은 요청에 붙는다', () => {
	const a = { id: 'aaaa-1111', name: '질문 처리 개편' };
	const b = { id: 'bbbb-2222', name: '로딩 씬 만들기' };
	let reviews = openReview([], 'AI-1', a, '[리뷰 요청] 질문 처리', 10);
	reviews = openReview(reviews, 'AI-2', b, '코드 리뷰 요청: 로딩 씬', 10);
	assert.equal(openReview(reviews, 'AI-1', a, '통과 판정한 판 그대로 배포함', 20), reviews);
	assert.deepEqual(reviews.map(item => [item.id, item.issueKey]), [[10, 'AI-1'], [11, 'AI-2']]);
	assert.equal(reviewFor(reviews, '요청 세션 bbbb-2222 에 답할 것').issueKey, 'AI-2');
	assert.equal(reviewFor(reviews, 'AI-2 리뷰').issueKey, 'AI-2');
	assert.equal(reviewFor(reviews, '흐름 보기', 'AI-2 리뷰를 나눔').issueKey, 'AI-2');
	assert.equal(reviewFor(reviews, '요청 세션 bbbb-2222 에 답할 것. AI-1 에서 쓴 틀을 본보기로').issueKey, 'AI-2');
	assert.equal(reviewFor(reviews.map(item => item.issueKey === 'AI-1' ? { ...item, closed: true } : item), '요청 세션 aaaa-1111 에 답할 것').issueKey, 'AI-1');
	assert.equal(reviewFor(reviews, 'AI-20 은 다른 일').issueKey, 'AI-1');
	assert.equal(reviewFor(reviews.map(item => item.issueKey === 'AI-1' ? { ...item, helpers: 1 } : item), '흐름 보기').issueKey, 'AI-2');
	assert.equal(reviewFor(reviews.map(item => ({ ...item, closed: true })), '흐름 보기'), undefined);
});

describe('리뷰와 일감의 끝', () => {

	let hub;
	let reviewer;

	before(async () => {
		hub = await openHub(undefined, { taskIdleFinishMs: 1, taskNudgeMs: 0 });
		reviewer = await hub.core.createSession({ kind: 'claude', name: '코드리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: '코드 리뷰', scope: '커밋 전' } });
		await hub.agentFor(reviewer.id).reply('기다림');
		await untilSettled(hub.core, reviewer.id);
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessions = async () => (await hub.core.getSnapshot()).sessions;
	const taskOf = async key => (await hub.core.getTasks()).find(task => task.issueKey === key);
	const cardOf = async key => taskBoard(await hub.core.getTasks(), await sessions()).find(card => card.id === key);
	const names = async key => (await cardOf(key)).sessions.map(item => item.name);
	/** 담당이 기록 스크립트로 검토를 남긴 것과 같다. */
	const handOver = task => hub.core.recordTaskEvent({ issueKey: task.key, kind: 'status', summary: '다 함', status: 'review', progress: 100, actor: 'agent', sessionId: task.id });
	const steps = (agent, id, status) => agent.emit({ type: 'tool-start', id, name: WORK_STATUS, title: '작업 알림', rawInput: { task: '일', steps: [{ text: '리뷰와 배포', status }] } });

	async function owner(name) {
		const session = await hub.core.createSession({ kind: 'claude', name });
		await hub.core.sendMessage(session.id, `${name} 만들기`, []);
		const agent = hub.agentFor(session.id);
		steps(agent, `${name}-1`, 'active');
		const key = await until(async () => (await sessions()).find(item => item.id === session.id)?.issueKey, '일감 생김');
		await agent.reply('리뷰를 기다림');
		await untilSettled(hub.core, session.id);
		return { id: session.id, name, key, agent: () => hub.agentFor(session.id) };
	}

	async function helpers(list) {
		const before = new Set((await sessions()).map(session => session.id));
		hub.agentFor(reviewer.id).emit({ type: 'tool-start', id: `h${Math.random()}`, name: REQUEST_HELPERS, title: '도우미', rawInput: { tasks: list } });
		return until(async () => {
			const made = (await sessions()).filter(session => !before.has(session.id));
			return made.length === list.length && made.every(session => hub.agentFor(session.id)?.sent.length) ? made : undefined;
		}, '도우미가 뜸');
	}

	test('다른 일감의 리뷰 도우미가 소식을 보낸 일감의 카드에 붙지 않는다', async () => {
		const done = await owner('질문 처리 개편');
		const loading = await owner('로딩 화면 만들기');
		await hub.core.sendBetweenSessions(done.id, reviewer.id, '[리뷰 요청] 질문 처리');
		assert.match(hub.agentFor(reviewer.id).sent.at(-1).text, new RegExp(`일감 ${done.key}\\)`));
		await hub.core.sendBetweenSessions(loading.id, reviewer.id, '[리뷰 요청] 로딩 화면');
		assert.deepEqual([await names(done.key), await names(loading.key)], [[done.name, '코드리뷰어'], [loading.name, '코드리뷰어']]);

		// 접수했다는 답은 리뷰를 끝내지 않는다. 담당이 단계를 다 끝냈다고 해도 진행으로 남는다.
		await hub.core.sendBetweenSessions(reviewer.id, done.id, '리뷰 접수함. 결과는 따로 보냄');
		steps(done.agent(), 'done-early', 'done');
		await done.agent().reply('다 함');
		await untilSettled(hub.core, done.id);
		await hub.core.finishIdleTasks(Date.now() + 1e9);
		assert.equal((await taskOf(done.key)).status, 'doing');

		// 판정이 가고 담당이 쉬면 검토로 간다. 리뷰어는 다른 일감을 보느라 아직 바쁘다.
		await hub.core.sendBetweenSessions(reviewer.id, done.id, '[재검토 결과 · 질문 처리] 판정: 통과');
		steps(done.agent(), 'done-last', 'done');
		await done.agent().reply('배포 완료');
		await until(async () => (await taskOf(done.key)).status === 'review', '검토로 감');
		await hub.core.runtimes.get(done.id).taskQueue;

		// 화면에서 본 문제: 배포 소식 바로 뒤에 맡긴 다른 일감의 도우미가 이 카드에 붙었다.
		await hub.core.receiveFromSession(hub.core.runtimes.get(reviewer.id), { id: done.id, name: done.name }, '통과 판정한 판 그대로 커밋·배포함');
		const made = await helpers([{ title: '[리뷰]로딩: 흐름', instruction: '흐름을 본다' }, { title: '[리뷰]로딩: 순서', instruction: '순서를 본다' }]);
		assert.deepEqual(await names(done.key), [done.name]);
		assert.equal((await taskOf(done.key)).status, 'review');
		assert.deepEqual(await names(loading.key), [loading.name, '코드리뷰어', '[리뷰]로딩: 흐름', '[리뷰]로딩: 순서']);
		assert.equal((await cardOf(loading.key)).sessions[1].doing, '이 일감의 리뷰를 도우미 2명이 보는 중');

		// 리뷰어가 쉬어도 도우미가 보는 동안은 끝나지 않는다. 담당이 먼저 다 끝냈으면 마지막 도우미와 리뷰어가 끝날 때 검토로 간다.
		await hub.agentFor(reviewer.id).reply('도우미를 기다림');
		await untilSettled(hub.core, reviewer.id);
		steps(loading.agent(), 'loading-last', 'done');
		await hub.core.sendMessage(loading.id, '상태는?', []);
		steps(loading.agent(), 'loading-last2', 'done');
		await loading.agent().reply('다 함');
		await untilSettled(hub.core, loading.id);
		assert.equal((await taskOf(loading.key)).status, 'doing');
		for (const helper of made) {
			await hub.agentFor(helper.id).reply('판정: 통과');
			await until(async () => !(await sessions()).some(session => session.id === helper.id), '도우미가 끝남');
			assert.equal((await taskOf(loading.key)).status, 'doing');
			await until(async () => (await sessions()).find(session => session.id === reviewer.id).state === 'busy', '리뷰어가 결과를 받음');
			await hub.agentFor(reviewer.id).reply('결과 확인');
			await untilSettled(hub.core, reviewer.id);
		}
		await until(async () => (await taskOf(loading.key)).status === 'review', '리뷰가 끝나 검토로 감');
		assert.deepEqual(await names(loading.key), [loading.name]);
	});

	test('혼자 맡은 도우미의 판정은 그 리뷰만 끝낸다', async () => {
		const one = await owner('아이콘 바꾸기');
		const two = await owner('정렬 바꾸기');
		await hub.core.sendBetweenSessions(one.id, reviewer.id, '리뷰 요청: 아이콘');
		await hub.core.sendBetweenSessions(two.id, reviewer.id, '리뷰 요청: 정렬');
		const [helper] = await helpers([{ title: '[리뷰]정렬', instruction: `요청 세션 ${two.id} 에 답할 것` }]);
		assert.deepEqual([await names(one.key), await names(two.key)], [[one.name, '코드리뷰어'], [two.name, '코드리뷰어', '[리뷰]정렬']]);
		await hub.core.sendBetweenSessions(helper.id, two.id, '[리뷰 결과 · 정렬] 판정: 통과');
		assert.deepEqual((await sessions()).find(session => session.id === reviewer.id).reviews, [one.key]);
	});

	test('판정을 받고 고친 뒤 재검수를 요청하면 그 판정까지 진행으로 남는다', async () => {
		const art = await owner('캐릭터 다듬기');
		await hub.core.sendBetweenSessions(art.id, reviewer.id, '[아트 검수 요청] 캐릭터');
		await hub.core.sendBetweenSessions(reviewer.id, art.id, '판정: 수정 필요');
		await hub.core.sendBetweenSessions(art.id, reviewer.id, '[재검수 요청] 두 곳 고침');
		steps(art.agent(), 'art-last', 'done');
		await art.agent().reply('고치고 재검수를 요청함');
		await untilSettled(hub.core, art.id);
		await hub.core.finishIdleTasks(Date.now() + 1e9);
		assert.equal((await taskOf(art.key)).status, 'doing');
		await hub.core.sendBetweenSessions(reviewer.id, art.id, '[재검수 결과] 판정: 통과');
		assert.match(art.agent().sent.at(-1).text, /재검수 결과/);
	});

	test('끝난 요청에 다시 맡긴 도우미는 그 카드에 붙고, 제 몫만 판정하면 리뷰는 남는다', async () => {
		const again = await owner('소리 바꾸기');
		const other = await owner('색 바꾸기');
		await hub.core.sendBetweenSessions(again.id, reviewer.id, '리뷰 요청: 소리');
		await hub.core.sendBetweenSessions(reviewer.id, again.id, '[리뷰 결과 · 소리] 판정: 수정 필요');
		await hub.core.sendBetweenSessions(other.id, reviewer.id, '리뷰 요청: 색');
		const [helper] = await helpers([{ title: '[리뷰]소리 다시', instruction: `요청 세션 ${again.id} 에 답할 것` }]);
		assert.deepEqual([await names(again.key), await names(other.key)], [[again.name, '코드리뷰어', '[리뷰]소리 다시'], [other.name, '코드리뷰어']]);
		const open = async () => (await sessions()).find(session => session.id === reviewer.id).reviews.includes(again.key);
		await hub.core.sendBetweenSessions(helper.id, again.id, '[리뷰 결과 · 소리 1/2] 판정: 통과');
		assert.equal(await open(), true);
		await hub.core.sendBetweenSessions(helper.id, again.id, '[리뷰 결과 · 소리] 판정: 통과');
		assert.equal(await open(), false);
	});

	/** 접수 답을 받고 단계를 다 끝낸 채 도우미의 리뷰만 기다리는 일감. */
	async function waiting(name) {
		const task = await owner(name);
		await hub.core.sendBetweenSessions(task.id, reviewer.id, `리뷰 요청: ${name}`);
		const [helper] = await helpers([{ title: `[리뷰]${name}`, instruction: `${task.key} 를 본다` }]);
		await hub.agentFor(reviewer.id).reply('도우미를 기다림');
		await untilSettled(hub.core, reviewer.id);
		steps(task.agent(), `${name}-end`, 'active');
		await hub.core.sendMessage(task.id, '마저', []);
		steps(task.agent(), `${name}-end2`, 'done');
		await task.agent().reply('다 함');
		await untilSettled(hub.core, task.id);
		assert.equal((await taskOf(task.key)).status, 'doing');
		const finishReview = async () => {
			await hub.agentFor(helper.id).reply('끝');
			await until(async () => (await sessions()).find(session => session.id === reviewer.id).state === 'busy', '리뷰어가 결과를 받음');
			await hub.agentFor(reviewer.id).reply('확인');
			await untilSettled(hub.core, reviewer.id);
			await new Promise(resolve => setTimeout(resolve, 120));
		};
		return { ...task, helper, finishReview };
	}

	test('기다리던 담당이 질문으로 마치거나 사용자가 멈췄으면 리뷰가 끝나도 검토로 가지 않는다', async () => {
		const asked = await waiting('질문을 남긴 일');
		await hub.core.sendBetweenSessions(asked.helper.id, asked.id, '[리뷰 결과] 판정: 통과');
		steps(asked.agent(), 'asked-done', 'done');
		await asked.agent().reply('질문: 지금 배포할까요?\n1. 예\n2. 아니오');
		await untilSettled(hub.core, asked.id);
		await asked.finishReview();
		assert.equal((await taskOf(asked.key)).status, 'doing');

		const stopped = await waiting('멈춘 일');
		await hub.core.sendBetweenSessions(stopped.helper.id, stopped.id, '[리뷰 결과] 판정: 통과');
		steps(stopped.agent(), 'stopped-done', 'done');
		await hub.core.interrupt(stopped.id);
		await untilSettled(hub.core, stopped.id);
		await stopped.finishReview();
		assert.equal((await taskOf(stopped.key)).status, 'doing');
	});

	test('인계받은 담당에게 단계가 남았으면 앞 담당이 기다리던 리뷰가 끝나도 검토로 가지 않는다', async () => {
		const first = await waiting('넘긴 일');
		const next = await hub.core.createSession({ kind: 'claude', name: '새 담당', issueKey: first.key, handoffFrom: first.id });
		await until(() => hub.agentFor(next.id)?.sent.length, '인계받음');
		steps(hub.agentFor(next.id), 'next-1', 'active');
		await hub.agentFor(next.id).reply('다른 세션의 답을 기다림');
		await untilSettled(hub.core, next.id);
		await first.finishReview();
		assert.equal((await taskOf(first.key)).status, 'doing');
	});

	test('담당이 검토로 기록했어도 리뷰가 남았으면 진행으로 보이고, 끝나면 검토로 보인다', async () => {
		const early = await owner('일찍 넘긴 일');
		await hub.core.sendBetweenSessions(early.id, reviewer.id, '리뷰 요청: 일찍 넘긴 일');
		await handOver(early);
		assert.deepEqual([(await taskOf(early.key)).status, (await cardOf(early.key)).progress], ['doing', 95]);
		let signals = 0;
		hub.core.onTasks(() => signals++);
		await until(() => hub.core.shownDoing.includes(early.key), '진행으로 알림');
		signals = 0;
		await hub.core.sendBetweenSessions(reviewer.id, early.id, '[리뷰 결과] 판정: 통과');
		await early.agent().reply('확인');
		await until(async () => signals > 0 && (await taskOf(early.key)).status === 'review', '검토로 보임');
	});

	test('검토로 기록했지만 진행으로 보이는 일감은 진행 중인 일감처럼 말·판정을 받고, 다 끝난 뒤에 완료 보고가 간다', async () => {
		const task = await owner('말 받는 일');
		const told = [];
		hub.core.onReport(report => { if (!report.quiet && report.sessionId === task.id) { told.push(report.text); } });
		await hub.core.sendBetweenSessions(task.id, reviewer.id, '리뷰 요청: 말 받는 일');
		await hub.core.sendMessage(task.id, '이어서', []);
		const at = hub.core.runtimes.get(task.id);
		at.record.askedByUser = undefined; // 사용자가 물은 말의 답이 아니다
		await handOver(task);
		await task.agent().reply('다 했고 리뷰를 맡김');
		await untilSettled(hub.core, task.id);
		assert.deepEqual([(await taskOf(task.key)).status, told], ['doing', []]);
		await hub.core.requestReport(task.key);
		await hub.core.sendBetweenSessions(reviewer.id, task.id, '[리뷰 결과] 판정: 수정 필요');
		assert.match(task.agent().sent.at(-1).text, /수정 필요/);
		await task.agent().reply('고침');
		await until(async () => (await taskOf(task.key)).status === 'review', '검토로 보임');
		assert.deepEqual(told.filter(text => !text.startsWith('담당 세션의 말')), ['고침']);
	});

	test('검토로 기록한 직후에 리뷰가 끝나도 완료 보고가 간다', async () => {
		const task = await owner('바로 끝난 일');
		const told = [];
		hub.core.onReport(report => { if (!report.quiet && report.sessionId === task.id) { told.push(report.text); } });
		await hub.core.sendBetweenSessions(task.id, reviewer.id, '리뷰 요청: 바로 끝난 일');
		await hub.core.sendMessage(task.id, '이어서', []);
		hub.core.runtimes.get(task.id).record.askedByUser = undefined;
		await handOver(task);
		await task.agent().reply('다 했음');
		await hub.agentFor(reviewer.id).reply('볼 것 없음');
		await until(() => told.length > 0, '완료 보고');
		assert.deepEqual([(await taskOf(task.key)).status, told], ['review', ['다 했음']]);
	});

	test('하는 중에 온 판정이 줄 서 있으면(Codex) 단계를 다 끝냈어도 그 판정까지 받고 끝낸다', async () => {
		const session = await hub.core.createSession({ kind: 'codex', name: '줄 서는 담당' });
		await hub.core.sendMessage(session.id, '만들기', []);
		steps(hub.agentFor(session.id), 'codex-1', 'active');
		const key = await until(async () => (await sessions()).find(item => item.id === session.id)?.issueKey, '일감 생김');
		await hub.core.sendBetweenSessions(session.id, reviewer.id, '리뷰 요청: 줄');
		await hub.core.sendBetweenSessions(reviewer.id, session.id, '[리뷰 결과] 판정: 수정 필요');
		steps(hub.agentFor(session.id), 'codex-2', 'done');
		await hub.agentFor(session.id).reply('구현 끝');
		await until(() => /수정 필요/.test(hub.agentFor(session.id)?.sent.at(-1)?.text ?? ''), '판정을 받음');
		assert.equal((await taskOf(key)).status, 'doing');
		await hub.agentFor(session.id).reply('고침');
		await until(async () => (await taskOf(key)).status === 'review', '검토로 감');
	});

	test('사용자가 직접 검토로 옮기면 리뷰가 남았어도 검토로 보여 완료로 보낼 수 있다', async () => {
		const task = await owner('내가 끝낼 일');
		await hub.core.sendBetweenSessions(task.id, reviewer.id, '리뷰 요청: 내가 끝낼 일');
		await handOver(task);
		assert.equal((await taskOf(task.key)).status, 'doing');
		await hub.core.setTaskStatus(task.key, 'review');
		assert.equal((await taskOf(task.key)).status, 'review');
		await hub.core.setTaskStatus(task.key, 'done');
		assert.equal((await taskOf(task.key)).status, 'done');
	});

	test('피드백을 고치고 다시 맡긴 리뷰의 판정도 담당이 받는다', async () => {
		const task = await owner('피드백 받은 일');
		await hub.core.setTaskStatus(task.key, 'review');
		await hub.core.sendBetweenSessions(undefined, task.id, '색을 바꿔 줘', task.key);
		await hub.core.sendBetweenSessions(task.id, reviewer.id, '[재검토 요청] 색');
		await task.agent().reply('고침');
		await untilSettled(hub.core, task.id);
		await hub.core.sendBetweenSessions(reviewer.id, task.id, '[재검토 결과] 판정: 수정 필요');
		assert.match(task.agent().sent.at(-1).text, /수정 필요/);
		await task.agent().reply('또 고침');
		await until(async () => (await taskOf(task.key)).status === 'review', '검토로 감');
	});

	test('다른 세션의 리뷰라고 적은 도우미는 남의 카드에 붙지 않고, 리뷰어의 질문은 한 카드에만 센다', async () => {
		const [one, two] = [await owner('카드 하나'), await owner('카드 둘')];
		await hub.core.sendBetweenSessions(one.id, reviewer.id, '리뷰 요청: 카드 하나');
		await hub.core.sendBetweenSessions(two.id, reviewer.id, '리뷰 요청: 카드 둘');
		const loose = await hub.core.createSession({ kind: 'claude', name: '일감 없는 세션' });
		await hub.core.sendBetweenSessions(loose.id, reviewer.id, '리뷰 요청: 스크립트');
		await helpers([{ title: '[리뷰]스크립트', instruction: `요청 세션 ${loose.id} 에 답할 것` }]);
		assert.deepEqual([await names(one.key), await names(two.key)], [[one.name, '코드리뷰어'], [two.name, '코드리뷰어']]);
		await hub.agentFor(reviewer.id).reply('질문: 어느 쪽인가요?\n1. 가\n2. 나');
		await until(async () => (await hub.core.getPendingQuestions()).length === 1, '질문');
		assert.deepEqual([(await cardOf(one.key)).questions, (await cardOf(two.key)).questions], [0, 1]);
	});
});
