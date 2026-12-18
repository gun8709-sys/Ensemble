// 세션 대화는 짧게: 시작할 때 한 줄, 진행 중에는 점, 끝나면 한두 줄. 보고서는 달라고 할 때만.
// 작업 중인 세션에는 즉시 보내기로 바로 답을 받는다. 하던 일은 멈추지 않고, 지시가 들어 있으면 하던 일에도 전한다.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, delay, freePort, openHub, post, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const { isProgressDots } = await import(compiled('sessionHub/common/sessionWork.js'));
const { quickPrompt, QUICK_FORWARD_MARK } = await import(compiled('sessionHub/node/sessionHubAgentProcess.js'));
const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));

/** 즉시 답을 흉내 낸다. answers 를 차례로 돌려주고(Error 면 던짐), 받은 요청을 calls 에 남긴다. */
function fakeQuick(answers) {
	const calls = [];
	const run = async (request, onDelta) => {
		calls.push(request);
		const next = answers.shift();
		if (next instanceof Error) {
			onDelta('반쯤 ');
			throw next;
		}
		const half = Math.ceil(next.length / 2);
		onDelta(next.slice(0, half));
		await delay(5);
		onDelta(next.slice(half));
		return next;
	};
	return { run, calls };
}

/** 세션 하나를 만들어 작업 중으로 둔다. */
async function busySession(hub, name = '로그인 수정') {
	const session = await hub.core.createSession({ kind: 'claude', name, cwd: hub.dir });
	await hub.core.sendMessage(session.id, '로그인 화면 버그 고쳐줘', []);
	const agent = hub.agentFor(session.id);
	agent.emit({ type: 'tool-start', id: 't1', name: 'Bash', title: 'Bash: npm test', input: '{"command":"npm test"}', rawInput: { command: 'npm test' } });
	await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id)?.state === 'busy', '작업 중');
	return { session, agent };
}

describe('세션 대화 짧게 쓰기', () => {

	test('에이전트에게 짧게 쓰라고 알리고, 도우미는 결과를 빠짐없이 쓰게 한다', async () => {
		const hub = await openHub();
		try {
			const session = await hub.core.createSession({ kind: 'claude', name: '짧게', cwd: hub.dir });
			await hub.core.sendMessage(session.id, '안녕', []);
			const instructions = hub.agentFor(session.id).options.instructions;
			for (const rule of ['설명을 쓰지 않습니다', '한 줄로만 알립니다', '점(.) 하나만', '보고서는 사용자가 달라고 할 때만', '먼저 한두 줄로 답한 뒤 이어서']) {
				assert.ok(instructions.includes(rule), rule);
			}
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('진행 중에 찍은 점은 지금 하는 일·보고로 삼지 않는다', async () => {
		assert.deepEqual(['.', ' . ', '…', '·', '..', '', '끝.', '1. 단계'].map(isProgressDots), [true, true, true, true, true, false, false, false]);
		const hub = await openHub();
		try {
			const session = await hub.core.createSession({ kind: 'claude', name: '점', cwd: hub.dir });
			await hub.core.sendMessage(session.id, '설정 화면 정리해줘', []);
			const agent = hub.agentFor(session.id);
			await agent.reply('설정 화면 정리 시작', { end: false });
			await agent.reply('.', { end: false });
			const busy = (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id);
			assert.equal(busy.work.note, '설정 화면 정리 시작');
			assert.equal(busy.lastActivity, '설정 화면 정리 시작');
			await agent.reply('.', { end: false });
			await agent.reply('설정 화면 3곳을 정리했습니다.');
			await untilSettled(hub.core, session.id);
			const reports = await hub.core.getReports();
			assert.equal(reports.at(-1).text, '설정 화면 3곳을 정리했습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});

describe('작업 중 즉시 보내기', () => {

	test('하던 일을 멈추지 않고 대화 사본으로 바로 답한다', async () => {
		const quick = fakeQuick(['지금 테스트를 돌리는 중이고, 2단계 가운데 1단계입니다.']);
		const hub = await openHub(undefined, { quickAnswer: quick.run });
		try {
			const { session, agent } = await busySession(hub);
			const sentBefore = agent.sent.length;
			await hub.core.askNow(session.id, '지금 어디까지 했어?');
			const history = await hub.core.getHistory(session.id);
			const [asked, answered] = history.slice(-2);
			assert.deepEqual([asked.type, asked.quick, asked.text], ['user', true, '지금 어디까지 했어?']);
			assert.deepEqual([answered.type, answered.quick, answered.streaming, answered.forwarded, answered.text], ['assistant', true, false, undefined, '지금 테스트를 돌리는 중이고, 2단계 가운데 1단계입니다.']);
			// 요청: Claude 세션은 그 대화의 사본(공급자 세션 ID)으로 묻고, 요약도 함께 준다.
			assert.equal(quick.calls[0].providerSessionId, `provider-${session.id}`);
			assert.equal(quick.calls[0].question, '지금 어디까지 했어?');
			assert.match(quick.calls[0].context, /받은 지시: 로그인 화면 버그 고쳐줘[\s\S]*도구\(실행 중\): Bash: npm test/);
			assert.match(quick.calls[0].live, /실행 중인 도구: Bash: npm test/);
			// 하던 일에는 아무것도 보내지 않았고, 여전히 작업 중이다.
			assert.equal(agent.sent.length, sentBefore);
			assert.equal((await hub.core.getSnapshot()).sessions.find(item => item.id === session.id).state, 'busy');
			const report = (await hub.core.getReports()).at(-1);
			assert.deepEqual([report.kind, report.sessionName, report.text], ['answer', '로그인 수정', '지금 어디까지 했어?\n→ 지금 테스트를 돌리는 중이고, 2단계 가운데 1단계입니다.']);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('지시가 들어 있으면 하던 일에도 전한다', async () => {
		const quick = fakeQuick([`네, 비밀번호 찾기 화면도 함께 고치겠습니다.\n${QUICK_FORWARD_MARK}`]);
		const hub = await openHub(undefined, { quickAnswer: quick.run });
		try {
			const { session, agent } = await busySession(hub);
			await hub.core.askNow(session.id, '비밀번호 찾기 화면도 같이 고쳐');
			const answered = (await hub.core.getHistory(session.id)).at(-1);
			assert.deepEqual([answered.text, answered.forwarded], ['네, 비밀번호 찾기 화면도 함께 고치겠습니다.', true]);
			// 작업 중인 Claude 에는 다음 단계 사이에 끼어 들어가도록 바로 보낸다.
			assert.equal(agent.sent.at(-1).text, [
				'[작업 중 받은 메시지] 사용자가 작업 중에 보냈고, 앙상블이 이 대화의 사본으로 바로 답했습니다.',
				'사용자: 비밀번호 찾기 화면도 같이 고쳐',
				'즉시 답: 네, 비밀번호 찾기 화면도 함께 고치겠습니다.',
				'같은 답을 다시 하지 말고, 하던 일에 반영하세요.',
			].join('\n'));
			// 하던 일에 전한 글은 사용자 메시지로 기록하지 않는다.
			assert.equal((await hub.core.getHistory(session.id)).filter(entry => entry.type === 'user').length, 2);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('대화 사본으로 답하지 못하면 상황 요약으로 다시 묻고, 그래도 안 되면 실패를 남긴다', async () => {
		const quick = fakeQuick([new Error('prompt is too long'), '요약으로 답합니다.', new Error('첫 실패'), new Error('둘째 실패')]);
		const hub = await openHub(undefined, { quickAnswer: quick.run });
		try {
			const { session } = await busySession(hub);
			await hub.core.askNow(session.id, '왜 오래 걸려?');
			assert.deepEqual(quick.calls.map(call => !!call.providerSessionId), [true, false]);
			assert.equal((await hub.core.getHistory(session.id)).at(-1).text, '요약으로 답합니다.');
			await hub.core.askNow(session.id, '다시 물어볼게');
			const failed = (await hub.core.getHistory(session.id)).at(-1);
			assert.deepEqual([failed.streaming, failed.text], [false, '즉시 답을 받지 못했습니다: 둘째 실패']);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('쉬고 있는 세션에는 보통 메시지로 보낸다', async () => {
		const quick = fakeQuick([]);
		const hub = await openHub(undefined, { quickAnswer: quick.run });
		try {
			const session = await hub.core.createSession({ kind: 'claude', name: '쉬는 세션', cwd: hub.dir });
			await hub.core.askNow(session.id, '지금 뭐 해?');
			assert.equal(quick.calls.length, 0);
			assert.equal(hub.agentFor(session.id).sent.at(-1).text, '지금 뭐 해?');
			const asked = (await hub.core.getHistory(session.id)).find(entry => entry.type === 'user');
			assert.equal(asked.quick, undefined);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('작업 중에 보낸 메시지는 읽기 전으로 두고, 에이전트가 그 뒤에 글을 쓰거나 차례가 끝나면 지운다', async () => {
		const hub = await openHub();
		try {
			const { session, agent } = await busySession(hub);
			const waiting = async () => (await hub.core.getHistory(session.id)).filter(entry => entry.type === 'user').map(entry => [entry.text, !!entry.waiting]);
			await hub.core.sendMessage(session.id, '비밀번호 화면도 봐줘', []);
			await agent.reply('.', { end: false });
			const afterDots = await waiting();
			await agent.reply('비밀번호 화면도 같이 보겠습니다.', { end: false });
			const afterText = await waiting();
			await hub.core.sendMessage(session.id, '끝나면 알려줘', []);
			const second = await waiting();
			await agent.reply('둘 다 고쳤습니다.');
			await untilSettled(hub.core, session.id);
			// 쉬는 세션에 보낸 메시지는 바로 읽으므로 읽기 전으로 두지 않는다.
			await hub.core.sendMessage(session.id, '고마워', []);
			assert.deepEqual({ afterDots, afterText, second, end: await waiting() }, {
				afterDots: [['로그인 화면 버그 고쳐줘', false], ['비밀번호 화면도 봐줘', true]],
				afterText: [['로그인 화면 버그 고쳐줘', false], ['비밀번호 화면도 봐줘', false]],
				second: [['로그인 화면 버그 고쳐줘', false], ['비밀번호 화면도 봐줘', false], ['끝나면 알려줘', true]],
				end: [['로그인 화면 버그 고쳐줘', false], ['비밀번호 화면도 봐줘', false], ['끝나면 알려줘', false], ['고마워', false]],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('읽기 전 메시지에 바로 답하면 다시 보내지 않고 읽기 전 표시만 지운다', async () => {
		const quick = fakeQuick(['지금 로그인 테스트를 돌리는 중입니다.']);
		const hub = await openHub(undefined, { quickAnswer: quick.run });
		try {
			const { session, agent } = await busySession(hub);
			await hub.core.sendMessage(session.id, '지금 어디까지 했어?', []);
			const sent = (await hub.core.getHistory(session.id)).at(-1);
			const sentBefore = agent.sent.length;
			await hub.core.askNow(session.id, '', sent.id);
			await hub.core.askNow(session.id, '', sent.id); // 이미 답했으면 다시 묻지 않는다.
			const history = await hub.core.getHistory(session.id);
			assert.deepEqual({
				users: history.filter(entry => entry.type === 'user').map(entry => [entry.text, !!entry.quick, !!entry.waiting]),
				last: [history.at(-1).type, history.at(-1).quick, history.at(-1).text, history.at(-1).forwarded],
				calls: quick.calls.map(call => [call.question, call.alreadySent]),
				resent: agent.sent.length - sentBefore,
			}, {
				users: [['로그인 화면 버그 고쳐줘', false, false], ['지금 어디까지 했어?', false, false]],
				last: ['assistant', true, '지금 로그인 테스트를 돌리는 중입니다.', undefined],
				calls: [['지금 어디까지 했어?', true]],
				resent: 0,
			});
			assert.ok(quickPrompt(quick.calls[0], true).includes('이미 보냈고'));
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('차례를 닫는 중에 받은 메시지로 끝나는 차례나 다음 차례를 멈출 수 없다', async () => {
		const hub = await openHub();
		let release;
		const gate = new Promise(resolve => { release = resolve; });
		try {
			const session = await hub.core.createSession({ kind: 'codex', name: '마감', cwd: hub.dir });
			await hub.core.sendMessage(session.id, '첫 작업', []);
			const agent = hub.agentFor(session.id);
			let closing = false;
			hub.core.collectReportFiles = async () => { closing = true; await gate; return []; };
			agent.emit({ type: 'turn-end', ok: true, durationMs: 1 });
			await until(() => closing, '차례 마감 중');
			await hub.core.sendMessage(session.id, '다음 작업', []);
			const sent = (await hub.core.getHistory(session.id)).at(-1);
			assert.equal(sent.text, '다음 작업');
			assert.ok(!sent.waiting);
			await hub.core.interrupt(session.id, true, sent.id);
			release();
			await until(() => agent.sent.length === 2, '다음 차례 시작');
			await hub.core.interrupt(session.id, true, sent.id);
			assert.equal(agent.interrupts, 0);
			assert.equal((await hub.core.getSnapshot()).sessions.find(s => s.id === session.id).state, 'busy');
		} finally {
			release();
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('멈추고 읽기: Codex 는 줄에 남긴 메시지를 멈춘 뒤 넘기고, 그냥 멈추면 버린다', async () => {
		const hub = await openHub();
		try {
			const run = async thenRead => {
				const session = await hub.core.createSession({ kind: 'codex', name: `Codex ${thenRead}`, cwd: hub.dir });
				await hub.core.sendMessage(session.id, '테스트 돌려줘', []);
				const agent = hub.agentFor(session.id);
				await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id)?.state === 'busy', '작업 중');
				await hub.core.sendMessage(session.id, '그만하고 이것부터', []);
				const queued = agent.sent.length;
				const entryId = (await hub.core.getHistory(session.id)).at(-1).id;
				await hub.core.interrupt(session.id, true, '이미-읽은-메시지');
				await delay(30);
				assert.equal(agent.sent.length, queued);
				await hub.core.interrupt(session.id, thenRead, thenRead ? entryId : undefined);
				if (thenRead) {
					await hub.core.interrupt(session.id, true, entryId);
					assert.equal(agent.interrupts, 1);
				}
				await delay(30);
				return [queued, agent.sent.map(item => item.text)];
			};
			assert.deepEqual([await run(true), await run(false)], [
				[1, ['테스트 돌려줘', '그만하고 이것부터']],
				[1, ['테스트 돌려줘']],
			]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('즉시 답 요청 글: 대화 사본에는 지금 상태와 질문만, 요약으로 물을 때는 상황을 함께 준다', () => {
		const request = { kind: 'claude', cwd: 'C:/w', model: undefined, providerSessionId: 'p', context: '받은 지시: 로그인 수정', live: '- 실행 중인 도구: Bash: npm test', question: '어디까지 했어?' };
		const forked = quickPrompt(request, true);
		const summarized = quickPrompt(request, false);
		assert.ok(forked.startsWith('[즉시 답 요청] 사용자가 작업 중에 바로 답을 원합니다.'));
		assert.ok(!forked.includes('받은 지시: 로그인 수정'));
		assert.ok(summarized.includes('받은 지시: 로그인 수정'));
		assert.deepEqual([forked, summarized].map(prompt => prompt.includes('끊겼다')), [true, false]);
		for (const prompt of [forked, summarized]) {
			assert.ok(prompt.includes('도구를 쓰지 말고'));
			assert.ok(prompt.includes(QUICK_FORWARD_MARK));
			assert.ok(prompt.includes('지금 상태:\n- 실행 중인 도구: Bash: npm test'));
			assert.ok(prompt.endsWith('사용자 메시지:\n어디까지 했어?'));
		}
	});
});

describe('휴대폰의 즉시 보내기', () => {
	let hub;
	let mobile;
	let port;
	let token;
	const quick = fakeQuick(['휴대폰에서 물은 것에 바로 답합니다.', '읽기 전 메시지에 바로 답합니다.']);

	before(async () => {
		hub = await openHub(undefined, { quickAnswer: quick.run });
		mobile = new MobileConnectCore({
			dataDir: join(hub.dir, 'mobile'),
			webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
			attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
			hub: hub.core,
			computerName: 'TEST-PC',
			version: '9.9.9',
			treatLoopbackAsRelayed: false,
			log: () => { },
		});
		await mobile.setPort(await freePort());
		await mobile.setEnabled(true);
		await until(async () => (await mobile.getStatus()).running, '모바일 서버가 열림', 8000);
		port = (await mobile.getStatus()).port;
		const pairing = await mobile.beginPairing();
		token = (await post(port, '/remote/pair', { code: pairing.pairing.code, device: '시험 휴대폰' })).json.token;
	});

	after(async () => {
		mobile.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const api = (url, data) => post(port, '/remote/api', { url, data }, token);

	test('작업 중인 세션에 즉시 보내면 대화에 즉시 답이 오고, 보고에도 남는다', async () => {
		const { session } = await busySession(hub, '휴대폰 시험');
		assert.equal((await api('/api/ask-now', { sessionId: session.id, text: '  ' })).status, 400);
		assert.equal((await api('/api/ask-now', { sessionId: 'no-such', text: '뭐 해?' })).status, 404);
		assert.equal((await api('/api/ask-now', { sessionId: session.id, text: '지금 뭐 해?' })).status, 200);
		await until(async () => (await hub.core.getHistory(session.id)).some(entry => entry.quick && entry.type === 'assistant' && !entry.streaming), '즉시 답이 옴');
		const history = (await api('/api/history', { sessionId: session.id })).json;
		const answered = history.entries.filter(entry => entry.quick).map(entry => [entry.type, entry.text]);
		assert.deepEqual(answered, [['user', '지금 뭐 해?'], ['assistant', '휴대폰에서 물은 것에 바로 답합니다.']]);
		const reports = (await api('/api/reports', {})).json.reports;
		assert.equal(reports.find(report => report.kind === 'answer')?.sessionName, '휴대폰 시험');
	});

	test('읽기 전 메시지는 글 없이 항목 ID 로 바로 답을 받고, 멈추고 읽기도 보낼 수 있다', async () => {
		const { session, agent } = await busySession(hub, '휴대폰 읽기 전');
		await api('/api/send', { sessionId: session.id, text: '이것도 해 줘', attachments: [] });
		const sent = (await api('/api/history', { sessionId: session.id })).json.entries.at(-1);
		assert.deepEqual([sent.text, sent.waiting], ['이것도 해 줘', true]);
		assert.equal((await api('/api/ask-now', { sessionId: session.id, entryId: sent.id })).status, 200);
		await until(async () => (await hub.core.getHistory(session.id)).some(entry => entry.quick && entry.type === 'assistant' && !entry.streaming), '바로 답이 옴');
		assert.equal((await hub.core.getHistory(session.id)).find(entry => entry.id === sent.id).waiting, undefined);
		assert.equal((await api('/api/interrupt', { sessionId: session.id, thenRead: true })).status, 200);
		assert.equal(agent.interrupts, 1);
	});
});
