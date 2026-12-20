// 리뷰어 지정: 지정한 세션은 늘 깨어 있고 정리·배정에서 빠지며 역할이 시스템 지시에 고정되고,
// 세션 버스 공지로 버스의 세션들이 안다 (지정·바뀜·해제 때 메시지, 쉬는 앙상블 세션도 깨워 전달).
// 버스 시험은 패치에 포함된 세션 버스를 사용한다 (데몬을 시험 프로세스 안에서 띄운다).

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { delay, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const ROLE = '코드 리뷰어 — 고친 코드의 정확성·회귀·시험 누락을 보고, 막을 결함과 권장 사항을 나눠 답한다';
const SCOPE = '코드를 고친 뒤 끝났다고 보고하거나 커밋하기 전';

describe('리뷰어 지정', () => {

	let hub;

	before(async () => {
		hub = await openHub();
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessionOf = async id => (await hub.core.getSnapshot()).sessions.find(session => session.id === id);

	test('지정하면 늘 깨어 있고, 역할이 시스템 지시에 들어가며, 그 세션에 안내가 간다', async () => {
		const reviewer = await hub.core.createSession({ kind: 'claude', name: '코드 리뷰어' });
		await assert.rejects(hub.core.updateSession(reviewer.id, { reviewer: { role: ' ', scope: SCOPE } }), /역할/);
		await assert.rejects(hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: '' } }), /리뷰를 받아야 하는 작업/);

		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		const listed = await sessionOf(reviewer.id);
		assert.equal(listed.reviewer.role, ROLE);
		assert.equal(listed.reviewer.scope, SCOPE);
		assert.ok(listed.reviewer.since > 0);
		assert.equal(listed.keepAwake, true, '리뷰어는 늘 깨어 있다');
		const agent = await until(() => hub.agentFor(reviewer.id), '리뷰어 프로세스');
		await until(() => agent.sent.length > 0, '지정 안내 전달');
		assert.match(agent.sent[0].text, /^\[리뷰어 지정\] 사용자가 이 세션을 리뷰어로 정했습니다\./);
		assert.match(agent.sent[0].text, /역할: 코드 리뷰어/);
		assert.match(agent.options.instructions, /이 세션은 사용자가 지정한 리뷰어입니다/);
		assert.match(agent.options.instructions, /역할: 코드 리뷰어 — 고친 코드의 정확성/);
		assert.match(agent.options.instructions, /리뷰를 받아야 하는 작업: 코드를 고친 뒤/);
		await agent.reply('리뷰어 역할을 맡았습니다.');
		await untilSettled(hub.core, reviewer.id);

		// 늘 깨어 있기는 리뷰어 지정을 풀기 전에는 끌 수 없다
		await assert.rejects(hub.core.updateSession(reviewer.id, { keepAwake: false }), /리뷰어로 지정한 세션은 늘 깨어 있습니다/);
		await assert.rejects(hub.core.sleep(reviewer.id), /항상 깨어 있게 한 세션입니다/);

		// 같은 역할로 다시 지정하면 아무것도 보내지 않는다
		const before = agent.sent.length;
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		await delay(50);
		assert.equal(agent.sent.length, before);
	});

	test('리뷰어는 오래 쉬어도 정리되지 않고, 지시 배정·도우미 대상이 아니다', async () => {
		const reviewer = (await hub.core.getSnapshot()).sessions.find(session => session.reviewer);
		const plain = await hub.core.createSession({ kind: 'claude', name: '보통 세션' });
		// 지시를 리뷰어 이름으로 써도 알아서 배정하지 않는다
		const plan = await hub.core.planDispatch('코드 리뷰어 세션에 로그인 화면 고쳐 줘');
		assert.notEqual(plan.sessionId, reviewer.id, '알아서 고르는 지시는 리뷰어에게 가지 않는다');

		// 직접 골라 맡기거나 일괄 지시에 넣어도 리뷰 말고 다른 일은 맡기지 않는다
		const agent = hub.agentFor(reviewer.id);
		const sentBefore = agent?.sent.length ?? 0;
		const entriesBefore = (await hub.core.getHistory(reviewer.id)).length;
		await assert.rejects(hub.core.dispatch('로그인 화면 고쳐 줘', reviewer.id), /리뷰어라 리뷰 말고 다른 일은 맡길 수 없습니다/);
		const result = await hub.core.broadcast([reviewer.id, plain.id], '모두 하던 일 정리해 줘');
		assert.equal(result.sent, 1, '보통 세션에는 간다');
		assert.deepEqual(result.failed.map(item => item.id), [reviewer.id]);
		assert.match(result.failed[0].error, /리뷰어라 리뷰 말고 다른 일은 맡길 수 없습니다/);
		await delay(50);
		assert.equal(agent?.sent.length ?? 0, sentBefore, '리뷰어에게는 아무것도 가지 않는다');
		assert.equal((await hub.core.getHistory(reviewer.id)).length, entriesBefore, '리뷰어 대화에 지시가 남지 않는다');
		const plainAgent = await until(() => hub.agentFor(plain.id), '보통 세션 프로세스');
		await until(() => plainAgent.sent.length > 0, '보통 세션이 일괄 지시를 받음');
		await plainAgent.reply('정리했습니다.');
		await untilSettled(hub.core, plain.id);

		// 리뷰어 자신은 리뷰 말고 다른 일을 받지 말라는 지시를, 다른 세션들은 리뷰어에게 다른 일을 맡기지 말라는 공지를 받는다
		assert.match(agent.options.instructions, /리뷰 말고 다른 일은 맡지 않습니다/);
		assert.match(hub.core['reviewerNotice'](hub.core['runtimes'].get(reviewer.id).record).text, /리뷰어에게는 리뷰 요청만 보냅니다/);

		await hub.core.setIdleCleanup(60 * 60 * 1000);
		const removed = await hub.core.cleanupIdleSessions(Date.now() + 365 * 24 * 60 * 60 * 1000);
		assert.ok(removed.includes('보통 세션'), '보통 세션은 정리된다');
		assert.ok(!removed.includes(reviewer.name), '리뷰어는 정리되지 않는다');
		assert.ok(await sessionOf(reviewer.id));
		assert.equal(await sessionOf(plain.id), undefined);
		await hub.core.setIdleCleanup(0);
	});

	test('역할을 고치면 알리고, 풀면 보통 세션으로 돌아간다', async () => {
		const reviewer = (await hub.core.getSnapshot()).sessions.find(session => session.reviewer);
		const agent = hub.agentFor(reviewer.id);
		const before = agent.sent.length;
		await hub.core.updateSession(reviewer.id, { reviewer: { role: `${ROLE}. 그림 작업도 본다`, scope: SCOPE } });
		await until(() => agent.sent.length > before, '역할 바뀜 안내');
		assert.match(agent.sent.at(-1).text, /^\[리뷰어 역할 바뀜\]/);
		await agent.reply('알겠습니다.');
		await untilSettled(hub.core, reviewer.id);
		assert.equal((await sessionOf(reviewer.id)).reviewer.since, reviewer.reviewer.since, '처음 지정한 때는 그대로');

		const count = agent.sent.length;
		await hub.core.updateSession(reviewer.id, { reviewer: null });
		const cleared = await sessionOf(reviewer.id);
		assert.equal(cleared.reviewer, undefined);
		assert.equal(cleared.keepAwake, false, '풀면 지정하기 전 설정(늘 깨어 있기 꺼짐)으로 돌아간다');
		await until(() => agent.sent.length > count, '해제 안내');
		assert.match(agent.sent.at(-1).text, /^\[리뷰어 해제\]/);
		await agent.reply('보통 세션으로 돌아갑니다.');
		await untilSettled(hub.core, reviewer.id);
	});

	test('지정하기 전부터 늘 깨어 있던 세션은 풀어도 늘 깨어 있다', async () => {
		const pinned = await hub.core.createSession({ kind: 'claude', name: '원래 깨어 있던 세션' });
		await hub.core.updateSession(pinned.id, { keepAwake: true });
		await hub.core.updateSession(pinned.id, { reviewer: { role: ROLE, scope: SCOPE } });
		const agent = await until(() => hub.agentFor(pinned.id), '프로세스');
		await until(() => agent.sent.some(item => item.text.startsWith('[리뷰어 지정]')), '지정 안내');
		await agent.reply('맡았습니다.');
		await untilSettled(hub.core, pinned.id);
		await hub.core.updateSession(pinned.id, { reviewer: null });
		assert.equal((await sessionOf(pinned.id)).keepAwake, true);
		await until(() => agent.sent.some(item => item.text.startsWith('[리뷰어 해제]')), '해제 안내');
		await agent.reply('네.');
		await untilSettled(hub.core, pinned.id);
	});

	test('숨긴 세션·도우미는 리뷰어로 지정할 수 없고, 숨기면 지정이 풀린다', async () => {
		const hidden = await hub.core.createSession({ kind: 'claude', name: '숨긴 세션' });
		await hub.core.updateSession(hidden.id, { hidden: true });
		await assert.rejects(hub.core.updateSession(hidden.id, { reviewer: { role: ROLE, scope: SCOPE } }), /숨긴 세션은 리뷰어로 지정할 수 없습니다/);

		const reviewer = await hub.core.createSession({ kind: 'claude', name: '숨길 리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		const agent = await until(() => hub.agentFor(reviewer.id), '프로세스');
		await until(() => agent.sent.length > 0, '지정 안내');
		await agent.reply('맡았습니다.');
		await untilSettled(hub.core, reviewer.id);
		await hub.core.updateSession(reviewer.id, { hidden: true });
		assert.equal((await sessionOf(reviewer.id)).reviewer, undefined, '숨기면 버스에서 빠지므로 리뷰어 지정도 푼다');
	});

	test('다시 켜도 리뷰어 지정이 남는다', async () => {
		const reviewer = await hub.core.createSession({ kind: 'claude', name: '남는 리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		const agent = await until(() => hub.agentFor(reviewer.id), '프로세스');
		await until(() => agent.sent.length > 0, '지정 안내');
		await agent.reply('맡았습니다.');
		await untilSettled(hub.core, reviewer.id);
		await hub.close();
		hub = await openHub(hub.dir);
		const restored = await sessionOf(reviewer.id);
		assert.equal(restored.reviewer.role, ROLE);
		assert.equal(restored.keepAwake, true);
	});
});

// ---- 세션 버스 공지 ----

const busDir = join(repoRoot, 'scripts', 'session-chat');
const hasBus = existsSync(join(busDir, 'bus-daemon.mjs')) && existsSync(join(busDir, 'transport.mjs'));

describe('리뷰어 공지 (세션 버스)', { skip: hasBus ? false : 'session-chat-mcp 가 앙상블 옆에 없음' }, () => {

	let hub;
	let daemon;
	let external;
	let BusClient;

	beforeEach(async () => {
		hub = await openHub();
		const { startDaemon } = await import(pathToFileURL(join(busDir, 'bus-daemon.mjs')).href);
		({ BusClient } = await import(pathToFileURL(join(busDir, 'transport.mjs')).href));
		daemon = await startDaemon({ stateDir: join(hub.dir, 'bus'), idleExitMs: 0 });
		const status = await hub.core.startBus();
		assert.equal(status.running, true, status.error);
		// 다른 앱의 세션 (예: 터미널의 Codex). 버스에 붙어 있다
		external = new BusClient({ stateDir: join(hub.dir, 'bus'), autoStart: false, clientKind: 'cli' });
		await external.connect();
		await external.request('register', { role: 'agent', sessionId: 'ext-1', name: '터미널 코덱스', kind: 'codex' });
	});

	afterEach(async () => {
		external?.close();
		await hub.core.stopBus().catch(() => { /* 무시 */ });
		await hub.close();
		await daemon?.close();
		await removeDir(hub.dir);
	});

	const waitForRegistration = async (...ids) => {
		await until(async () => {
			const { sessions } = await external.request('find', {});
			return ids.every(id => sessions.some(session => session.id === id));
		}, '대상 세션이 버스에 등록됨');
	};

	test('개별 메시지는 지정한 세션만 깨운다', async () => {
		const target = await hub.core.createSession({ kind: 'claude', name: '개별 수신자' });
		const other = await hub.core.createSession({ kind: 'claude', name: '다른 세션' });
		await waitForRegistration(target.id, other.id);
		assert.equal(hub.agentFor(target.id), undefined);
		assert.equal(hub.agentFor(other.id), undefined);
		await external.request('send', { from: 'ext-1', to: target.id, text: '개별 전달 확인' });
		await until(() => hub.agentFor(target.id)?.sent.some(item => item.text.includes('개별 전달 확인')), '개별 메시지 수신');
		await delay(100);
		assert.equal(hub.agentFor(other.id), undefined, '수신자가 아닌 세션은 계속 쉰다');
	});

	test('전체 전송으로 보낸 메시지는 쉬는 대상들도 깨운다', async () => {
		const first = await hub.core.createSession({ kind: 'claude', name: '첫 수신자' });
		const second = await hub.core.createSession({ kind: 'claude', name: '둘째 수신자' });
		const ids = [first.id, second.id];
		await waitForRegistration(...ids);
		for (const id of ids) {
			assert.equal(hub.agentFor(id), undefined);
		}
		for (const to of ids) {
			await external.request('send', { from: 'ext-1', to, text: '전체 전달 확인', meta: { broadcast: true } });
		}
		await until(() => ids.every(id => hub.agentFor(id)?.sent.some(item => item.text.includes('전체 전달 확인'))), '두 세션 모두 전체 메시지 수신');
		for (const id of ids) {
			assert.equal(hub.agentFor(id).sent.filter(item => item.text.includes('전체 전달 확인')).length, 1);
		}
	});

	test('전체 공지를 받아도 진행 중인 일과 답장 대기를 유지한다', async () => {
		const worker = await hub.core.createSession({ kind: 'claude', name: '회신 대기' });
		await hub.core.sendMessage(worker.id, '검토를 받고 알려 줘', []);
		const agent = hub.agentFor(worker.id);
		agent.emit({ type: 'tool-start', id: 'q', name: 'mcp__session-chat__session_send', title: '요청', rawInput: { to: 'peer', message: '검토 요청' } });
		agent.emit({ type: 'tool-end', id: 'q', output: '전달', error: false });
		await agent.reply('회신 대기 중');
		await untilSettled(hub.core, worker.id);
		const record = hub.core.runtimes.get(worker.id).record;
		const waiting = record.awaitingPeerAt;
		const instruction = record.work?.instruction;
		assert.ok(waiting);
		await waitForRegistration(worker.id);
		await external.request('send', { from: 'ext-1', to: worker.id, text: '전체 안내', meta: { broadcast: true } });
		await until(() => agent.sent.some(item => item.text.includes('전체 안내')), '전체 공지 수신');
		assert.equal(record.awaitingPeerAt, waiting);
		assert.equal(record.work?.instruction, instruction);
	});
	test('지정하면 쉬는 앙상블 세션도 깨어나 공지를 받고, 풀면 내림 공지를 받는다', async () => {
		const sleeper = await hub.core.createSession({ kind: 'claude', name: '쉬는 세션' });
		const reviewer = await hub.core.createSession({ kind: 'claude', name: '버스 리뷰어' });
		await waitForRegistration(sleeper.id, reviewer.id);
		assert.equal(hub.agentFor(sleeper.id), undefined);
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });

		const inbox = await until(async () => {
			const { messages } = await external.request('inbox', { sessionId: 'ext-1', peek: true });
			return messages.length ? messages : undefined;
		}, '다른 앱 세션이 공지를 받음');
		assert.match(inbox[0].text, /^\[공지\] 리뷰어 — 버스 리뷰어\n/);
		assert.ok(inbox[0].text.includes(`to="${reviewer.id}"`), '공지에 리뷰를 요청할 대상(ID)이 들어 있다');
		assert.match(inbox[0].text, /리뷰를 받아야 하는 작업: 코드를 고친 뒤/);
		assert.match(inbox[0].text, /리뷰어의 역할: 코드 리뷰어/);
		const { notices } = await external.request('notices');
		assert.deepEqual(notices.map(notice => notice.id), [`reviewer:${reviewer.id}`]);
		assert.deepEqual(notices[0].exclude, [reviewer.id], '리뷰어 자신은 공지를 받지 않는다');

		const agent = await until(() => hub.agentFor(sleeper.id), '공지로 쉬는 세션 기동');
		await until(() => agent.sent.some(item => item.text.includes(inbox[0].text)), '쉬던 세션이 지정 공지 전문을 받음');
		assert.equal(agent.options.env.SESSION_CHAT_NOTICE_KEY, notices[0].id + '/' + notices[0].version);
		assert.equal(agent.sent.filter(item => item.text.includes(inbox[0].text)).length, 1);

		// 이름을 바꾸면 새 이름으로 공지가 바뀐다
		await external.request('inbox', { sessionId: 'ext-1' });
		await hub.core.updateSession(reviewer.id, { name: '수석 리뷰어' });
		const renamed = await until(async () => (await external.request('inbox', { sessionId: 'ext-1', peek: true })).messages[0], '이름 바뀜 공지');
		assert.match(renamed.text, /^\[공지 바뀜\] 리뷰어 — 수석 리뷰어/);
		await external.request('inbox', { sessionId: 'ext-1' });

		await hub.core.updateSession(reviewer.id, { reviewer: null });
		const cleared = await until(async () => (await external.request('inbox', { sessionId: 'ext-1', peek: true })).messages[0], '내림 공지');
		assert.match(cleared.text, /^\[공지 내림\] 리뷰어 — 수석 리뷰어\n.*리뷰어 지정이 풀렸습니다/);
		assert.equal((await external.request('notices')).notices.length, 0);
	});

	test('깨어 있는 앙상블 세션은 공지를 «답장하지 않아도 되는 공지» 로 받고, 하던 일은 그대로다', async () => {
		const worker = await hub.core.createSession({ kind: 'claude', name: '일하는 세션' });
		await hub.core.sendMessage(worker.id, '결제 화면 오류를 고쳐 줘', []);
		const agent = await until(() => hub.agentFor(worker.id), '일하는 세션 프로세스');
		await agent.reply('원인을 찾았습니다. 고치는 중입니다.');
		await untilSettled(hub.core, worker.id);
		const workBefore = (await hub.core.getSnapshot()).sessions.find(session => session.id === worker.id).work;
		const sentBefore = agent.sent.length;

		const reviewer = await hub.core.createSession({ kind: 'claude', name: '공지 리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		await until(() => agent.sent.length > sentBefore, '깨어 있는 세션이 공지를 받음');
		const got = agent.sent.at(-1).text;
		assert.match(got, /^\[세션 버스 공지 — 답장하지 않아도 됩니다\]/);
		assert.match(got, /\[공지\] 리뷰어 — 공지 리뷰어/);
		assert.doesNotMatch(got, /답하려면 session_send/, '리뷰어에게 답장하라는 꼬리를 붙이지 않는다');
		await agent.reply('알겠습니다.');
		await untilSettled(hub.core, worker.id);
		const workAfter = (await hub.core.getSnapshot()).sessions.find(session => session.id === worker.id).work;
		assert.equal(workAfter?.instruction, workBefore?.instruction, '공지는 새 지시가 아니다 (하던 일 그대로)');

		await hub.core.updateSession(reviewer.id, { reviewer: null });
		await until(async () => (await external.request('notices')).notices.length === 0, '공지 내림');
		await until(() => agent.sent.some(item => item.text.includes('[공지 내림]')), '내림 공지');
		await agent.reply('네.');
		await untilSettled(hub.core, worker.id);
	});

	test('리뷰어를 지우면 공지를 내리고, 버스가 끊긴 동안 지워도 다시 붙을 때 내린다', async () => {
		const reviewer = await hub.core.createSession({ kind: 'claude', name: '지울 리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: ROLE, scope: SCOPE } });
		await until(async () => (await external.request('notices')).notices.length === 1, '공지 걸림');
		await hub.core.deleteSession(reviewer.id, false);
		await until(async () => (await external.request('notices')).notices.length === 0, '공지 내림');

		const offline = await hub.core.createSession({ kind: 'claude', name: '끊긴 동안 지울 리뷰어' });
		await hub.core.updateSession(offline.id, { reviewer: { role: ROLE, scope: SCOPE } });
		await until(async () => (await external.request('notices')).notices.length === 1, '공지 걸림');
		// 앙상블만 버스에서 떨어진다 (데몬은 그대로 — 공지는 데몬에 남아 있다)
		hub.core['bus'].close();
		await until(() => !hub.core['bus']?.connected, '앙상블이 버스에서 떨어짐');
		await hub.core.deleteSession(offline.id, false);
		assert.equal((await external.request('notices')).notices.length, 1, '끊긴 동안은 내리지 못한다');
		await hub.core.startBus();
		await until(async () => (await external.request('notices')).notices.length === 0, '다시 붙으면 지워진 리뷰어의 공지를 내린다');
	});
});
