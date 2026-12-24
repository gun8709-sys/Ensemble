// 멈춘 일: 사용 한도에 걸려 멈춘 세션은 한도가 풀리면 알아서 이어서 하고, 끝나지 않은 일감을 든 채 멈춘 세션은
// 관리창의 "멈춘 일 깨우기" 로 한꺼번에 깨운다. 잘못 만들어진 일감은 지우고, 그 일감을 든 세션은 일감에서 풀린다.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const providers = await import(compiled('sessionHub/node/providerStatus.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';
const LIMIT_ERROR = "You've hit your 5-hour limit · resets 3:40am (Asia/Seoul)";

/** 시험용 허브: 한도 확인 주기는 끄고(직접 부른다), 풀리는 때에서 더 기다리지 않는다. */
const open = () => openHub(undefined, { limitCheckMs: 0, limitGraceMs: 0 });

async function sessionOf(hub, id) {
	return (await hub.core.getSnapshot()).sessions.find(session => session.id === id);
}

/** 세션에 일을 시키고, 에이전트가 일을 알려 일감이 생길 때까지 기다린다. */
async function startWork(hub, name, task) {
	const session = await hub.core.createSession({ kind: 'claude', name });
	await hub.core.sendMessage(session.id, `${task} 해 줘`, []);
	const agent = hub.agentFor(session.id);
	agent.emit({ type: 'tool-start', id: `w-${name}`, name: WORK_STATUS, title: '작업 알림', rawInput: { task, steps: [{ text: task, status: 'active' }] } });
	await until(async () => !!(await sessionOf(hub, session.id))?.issueKey, `${name} 의 일감이 생김`);
	return { session, agent };
}

function limitHit(agent, resetsAt) {
	agent.emit({ type: 'limits', limits: { at: Date.now(), windows: [{ id: 'five_hour', label: '5시간', usedPercent: 100, resetsAt, status: 'rejected' }] } });
	agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: LIMIT_ERROR });
}

describe('한도 오류 글 읽기', () => {

	test('한도 오류인지와 풀리는 때를 읽는다', () => {
		assert.equal(providers.looksLimited(LIMIT_ERROR), true);
		assert.equal(providers.looksLimited('종료 코드 1'), false);
		const now = new Date(2026, 11, 11, 2, 52).getTime();
		assert.equal(providers.limitResetFromText(LIMIT_ERROR, now), new Date(2026, 11, 11, 3, 40).getTime());
		assert.equal(providers.limitResetFromText('resets 1am', now), new Date(2026, 11, 12, 1, 0).getTime(), '이미 지난 시각이면 다음 날');
		assert.equal(providers.limitResetFromText('resets 12pm', now), new Date(2026, 11, 11, 12, 0).getTime());
		assert.equal(providers.limitResetFromText('시각 없음', now), undefined);
	});
});

describe('멈춘 일 이어 하기', () => {

	test('사용 한도에 걸리면 풀리는 때를 적어 두고, 풀린 뒤 같은 대화로 알아서 이어서 한다', async () => {
		const hub = await open();
		try {
			const { session, agent } = await startWork(hub, '물고기', '물고기 헤엄 구현');
			const resetsAt = Date.now() + 3_600_000;
			limitHit(agent, resetsAt);
			await untilSettled(hub.core, session.id);
			const stopped = await sessionOf(hub, session.id);
			assert.deepEqual([stopped.limitResumeAt, stopped.stalled], [resetsAt, true]);
			const history = await hub.core.getHistory(session.id);
			assert.ok(history.some(entry => entry.type === 'notice' && /한도가 풀리면\(.+쯤\) 하던 일을 알아서 이어서/.test(entry.text)), '언제 이어 하는지 알린다');
			const events = await hub.core.getTaskEvents(stopped.issueKey);
			assert.ok(events.some(event => event.summary === '사용 한도에 걸려 작업이 멈춤'), '일감에 한도로 멈춘 것을 남긴다');

			// 아직 풀리지 않았으면 기다린다.
			await hub.core.resumeAfterLimits();
			assert.equal(agent.sent.length, 1);

			// 풀린 뒤에는 이어서 한다.
			hub.core.runtimes.get(session.id).record.limitStop.resetsAt = Date.now() - 1000;
			await hub.core.resumeAfterLimits();
			assert.equal(agent.sent.length, 2);
			assert.match(agent.sent[1].text, /^\[사용 한도 풀림\]/);
			const resumed = await sessionOf(hub, session.id);
			assert.deepEqual([resumed.state, resumed.limitResumeAt, resumed.stalled], ['busy', undefined, undefined]);
			assert.equal((await hub.core.getReports(1, true))[0].text, '사용 한도가 풀려 멈춘 일 1개를 이어서 합니다: 물고기');

			await agent.reply('헤엄을 끝냈습니다.');
			await untilSettled(hub.core, session.id);
			assert.equal(hub.core.runtimes.get(session.id).record.limitResumes, undefined, '잘 끝나면 이어 간 횟수를 지운다');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('사용자가 직접 말을 보내면 알아서 이어 하기를 그만두고, 이어 가자마자 거듭 걸리면 세 번 뒤에 그만둔다', async () => {
		const hub = await open();
		try {
			const { session, agent } = await startWork(hub, '젤리', '젤리 리뷰');
			limitHit(agent, Date.now() - 1000);
			await untilSettled(hub.core, session.id);
			await hub.core.sendMessage(session.id, '이건 내가 직접 볼게', []);
			assert.equal((await sessionOf(hub, session.id)).limitResumeAt, undefined);
			await agent.reply('알겠습니다.');
			await untilSettled(hub.core, session.id);

			await hub.core.sendMessage(session.id, '다시 해 줘', []);
			for (let round = 0; round < 3; round++) {
				limitHit(agent, Date.now() - 1000);
				await untilSettled(hub.core, session.id);
				await hub.core.resumeAfterLimits();
			}
			limitHit(agent, Date.now() - 1000);
			await untilSettled(hub.core, session.id);
			const before = agent.sent.length;
			await hub.core.resumeAfterLimits();
			assert.equal(agent.sent.length, before, '네 번째는 이어 가지 않는다');
			const history = await hub.core.getHistory(session.id);
			assert.ok(history.some(entry => entry.type === 'notice' && /3번 이어서 했지만/.test(entry.text)));
			assert.equal((await sessionOf(hub, session.id)).limitResumeAt, undefined);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('이어서 하기: 고른 일만 깨우고 다른 멈춘 일은 그대로 둔다', async () => {
		const hub = await open();
		try {
			const works = [];
			for (const name of ['첫째', '둘째']) {
				const work = await startWork(hub, name, `${name} 고치기`);
				work.agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: '오류' });
				await untilSettled(hub.core, work.session.id);
				works.push(work.session.id);
			}
			assert.deepEqual(await hub.core.resumeStalled(['없는 세션']), { resumed: [], failed: [] });
			assert.deepEqual(await hub.core.resumeStalled([]), { resumed: [], failed: [] });
			assert.deepEqual(await hub.core.resumeStalled([works[1]]), { resumed: ['둘째'], failed: [] });
			assert.deepEqual([(await sessionOf(hub, works[0])).stalled, (await sessionOf(hub, works[1])).state], [true, 'busy']);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('이어서 하기를 거듭 누르거나 모두 깨우기·한도 풀림과 겹쳐도 이어 하라는 글은 한 번만 간다', async () => {
		const hub = await open();
		try {
			const asked = agent => agent.sent.filter(item => /^\[(?:멈춘 일 이어 하기|사용 한도 풀림)\]/.test(item.text)).length;
			const works = [];
			for (const name of ['첫째', '둘째']) {
				const work = await startWork(hub, name, `${name} 고치기`);
				limitHit(work.agent, Date.now() - 1000);
				await untilSettled(hub.core, work.session.id);
				works.push(work);
			}
			const id = works[1].session.id;
			await Promise.all([hub.core.resumeStalled(), hub.core.resumeStalled([id]), hub.core.resumeStalled([id]), hub.core.resumeAfterLimits()]);
			assert.deepEqual(works.map(work => asked(work.agent)), [1, 1]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('멈춘 일 깨우기: 끝나지 않은 일감을 든 채 실패로 멈춘 세션만 깨운다', async () => {
		const hub = await open();
		try {
			const failed = await startWork(hub, '실패', '빌드 고치기');
			failed.agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: '에이전트 프로세스가 작업 도중 종료되었습니다.' });
			await untilSettled(hub.core, failed.session.id);

			const finished = await startWork(hub, '끝냄', '문서 정리');
			await finished.agent.reply('정리했습니다.');
			await untilSettled(hub.core, finished.session.id);

			const stopped = await startWork(hub, '멈춤', '실험');
			await hub.core.interrupt(stopped.session.id);
			await untilSettled(hub.core, stopped.session.id);

			const loose = await hub.core.createSession({ kind: 'claude', name: '일감 없음' });
			await hub.core.sendMessage(loose.id, '안녕', []);
			hub.agentFor(loose.id).emit({ type: 'turn-end', ok: false, durationMs: 5, error: '오류' });
			await untilSettled(hub.core, loose.id);

			const flags = (await hub.core.getSnapshot()).sessions.map(session => [session.name, !!session.stalled]);
			assert.deepEqual(flags, [['실패', true], ['끝냄', false], ['멈춤', false], ['일감 없음', false]]);

			const result = await hub.core.resumeStalled();
			assert.deepEqual(result, { resumed: ['실패'], failed: [] });
			assert.match(failed.agent.sent.at(-1).text, /^\[멈춘 일 이어 하기\]/);
			assert.equal((await sessionOf(hub, failed.session.id)).state, 'busy');
			const events = await hub.core.getTaskEvents((await sessionOf(hub, failed.session.id)).issueKey);
			assert.ok(events.some(event => event.summary === '멈춘 작업을 이어서 하라고 깨움' && event.actor === 'user'));
			assert.deepEqual(await hub.core.resumeStalled(), { resumed: [], failed: [] }, '일하는 세션은 다시 깨우지 않는다');

			// 일감을 완료로 바꾸면 세션 목록도 다시 알려 "멈춤" 표시가 바로 사라진다.
			await failed.agent.reply('또 실패', { end: false });
			failed.agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: '오류' });
			await untilSettled(hub.core, failed.session.id);
			assert.equal((await sessionOf(hub, failed.session.id)).stalled, true);
			const pushed = [];
			const listener = hub.core.onSnapshot(snapshot => pushed.push(snapshot.sessions.find(session => session.id === failed.session.id)?.stalled));
			const key = (await sessionOf(hub, failed.session.id)).issueKey;
			await hub.core.setTaskStatus(key, 'review');
			await until(() => pushed.length && pushed.at(-1) === undefined, '검토 중인 일감의 세션은 멈춤이 아님을 알림');
			await hub.core.setTaskStatus(key, 'done');
			assert.equal((await sessionOf(hub, failed.session.id)).stalled, undefined);
			listener();
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('검토 피드백을 고치다 한도나 오류로 멈춰도 이어서 하고, 완료로 옮긴 일감은 한도가 풀려도 이어 하지 않는다', async () => {
		const hub = await open();
		try {
			const { session, agent } = await startWork(hub, '도감', '도감 화면 만들기');
			const { issueKey } = await sessionOf(hub, session.id);
			const statusOf = async () => (await hub.core.getTasks()).find(task => task.issueKey === issueKey).status;
			await agent.reply('만들었습니다.');
			await untilSettled(hub.core, session.id);
			await hub.core.setTaskStatus(issueKey, 'review');

			// 피드백을 고치는 중에는 다른 지시를 받지 않는다. 스스로 이어 하지 않으면 피드백이 묻힌다.
			await hub.core.sendBetweenSessions(undefined, session.id, '글씨를 더 크게 해 주세요', issueKey);
			limitHit(agent, Date.now() - 1000);
			await untilSettled(hub.core, session.id);
			assert.equal((await sessionOf(hub, session.id)).stalled, true);
			await hub.core.resumeAfterLimits();
			assert.match(agent.sent.at(-1).text, /사용 한도 풀림/);
			agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: 'API Error: 529' });
			await untilSettled(hub.core, session.id);
			assert.deepEqual(await hub.core.resumeStalled(), { resumed: ['도감'], failed: [] });
			await agent.reply('글씨를 키웠습니다.');
			await untilSettled(hub.core, session.id);
			await until(async () => await statusOf() === 'review', '고친 뒤 다시 검토로');

			// 한도로 멈춘 사이 사용자가 완료로 옮겼으면 끝난 일이다.
			await hub.core.sendBetweenSessions(undefined, session.id, '색도 바꿔 주세요', issueKey);
			limitHit(agent, Date.now() - 1000);
			await untilSettled(hub.core, session.id);
			await hub.core.setTaskStatus(issueKey, 'review');
			await hub.core.setTaskStatus(issueKey, 'done');
			assert.equal((await sessionOf(hub, session.id)).stalled, undefined);
			const { length } = agent.sent;
			await hub.core.resumeAfterLimits();
			assert.equal(agent.sent.length, length);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('도우미가 한도에 걸리면 실패를 넘기지 않고, 풀려서 끝낸 뒤에 결과를 넘긴다', async () => {
		const hub = await open();
		try {
			const { session: requester, agent } = await startWork(hub, '맡긴 세션', '피싱 패키지');
			agent.emit({
				type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청',
				rawInput: { tasks: [{ title: '기록 요약', instruction: '세션 기록을 요약하세요.' }], reason: '나눠서' },
			});
			await until(async () => (await hub.core.getSnapshot()).sessions.some(session => session.helperOf === requester.id), '도우미 생김');
			const helper = (await hub.core.getSnapshot()).sessions.find(session => session.helperOf === requester.id);
			const helperAgent = hub.agentFor(helper.id);
			await until(() => helperAgent?.sent.length > 0, '도우미가 일을 받음');
			await agent.reply('도우미를 기다립니다.');
			await untilSettled(hub.core, requester.id);
			const sentBefore = agent.sent.length;

			limitHit(helperAgent, Date.now() - 1000);
			await untilSettled(hub.core, helper.id);
			assert.equal(agent.sent.length, sentBefore, '한도로 멈춘 도우미는 실패를 넘기지 않는다');
			assert.equal(hub.core.runtimes.get(helper.id).record.helperDone, undefined);
			assert.ok((await hub.core.getHistory(helper.id)).some(entry => entry.type === 'notice' && /끝나면 결과를 맡긴 세션에 전합니다/.test(entry.text)));

			await hub.core.resumeAfterLimits();
			await helperAgent.reply('요약을 마쳤습니다.');
			await untilSettled(hub.core, helper.id);
			await until(() => agent.sent.length > sentBefore, '맡긴 세션이 결과를 받음');
			assert.match(agent.sent.at(-1).text, /^\[도우미 결과\][\s\S]*요약을 마쳤습니다/);
			assert.equal(hub.core.runtimes.has(helper.id), false, '결과를 인계한 도우미는 정리된다');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});

describe('일감 지우기', () => {

	test('지운 일감은 목록에서 사라지고, 든 세션은 풀리며, 번호는 다시 쓰지 않는다', async () => {
		const hub = await open();
		try {
			const { session, agent } = await startWork(hub, '잘못 만든 일', '엉뚱한 일');
			await agent.reply('했습니다.');
			await untilSettled(hub.core, session.id);
			const key = (await sessionOf(hub, session.id)).issueKey;
			assert.equal(key, 'AI-1');

			await hub.core.deleteTask(key);
			assert.deepEqual((await hub.core.getTasks()).map(task => task.issueKey), []);
			assert.equal((await sessionOf(hub, session.id)).issueKey, undefined, '그 일감을 든 세션은 풀린다');
			assert.equal((await hub.core.getReports(1, true))[0].text, '일감 AI-1 을(를) 지웠습니다. 그 일감을 든 세션은 일감에서 풀었습니다.');

			// 같은 세션이 새 일을 하면 새 번호의 일감이 생긴다. 지운 번호는 다시 쓰지 않는다.
			await hub.core.sendMessage(session.id, '이번엔 제대로 된 일', []);
			// 일감 키는 환경 변수로 받으므로, 일감에서 풀린 세션은 새 프로세스로 뜬다.
			const fresh = hub.agentFor(session.id);
			assert.notEqual(fresh, agent);
			fresh.emit({ type: 'tool-start', id: 'w2', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '제대로 된 일', steps: [{ text: '하기', status: 'active' }] } });
			await until(async () => !!(await sessionOf(hub, session.id)).issueKey, '새 일감');
			assert.equal((await sessionOf(hub, session.id)).issueKey, 'AI-2');
			assert.deepEqual((await hub.core.getTasks()).map(task => task.issueKey), ['AI-2']);
			await fresh.reply('끝.');
			await untilSettled(hub.core, session.id);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});
