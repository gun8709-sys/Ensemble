// AI 계정 상태: 남은 사용량을 공급자 형식에서 읽고, 일하며 받은 값을 모아 두고, 다시 켜도 남는지 본다.
// 실제 Claude·Codex CLI 는 띄우지 않는다 (checkProviders 를 켜지 않는다).

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const status = await import(compiled('vs/platform/sessionHub/node/providerStatus.js'));
const agentProcess = await import(compiled('vs/platform/sessionHub/node/sessionHubAgentProcess.js'));

describe('남은 사용량 읽기', () => {

	test('Claude: 창별 사용량(unifiedWindows)을 5시간·1주 순서로 읽고, 0~1 비율을 백분율로 바꾼다', () => {
		const limits = status.claudeLimits({
			status: 'allowed_warning',
			rateLimitType: 'seven_day',
			unifiedWindows: {
				seven_day: { utilization: 0.82, resetsAt: 1_800_000_000, status: 'allowed_warning' },
				five_hour: { utilization: 0.1, resetsAt: 1_800_000_100 },
			},
		});
		assert.deepEqual(limits.windows.map(window => [window.id, window.label, Math.round(window.usedPercent), window.status]), [
			['five_hour', '5시간', 10, undefined],
			['seven_day', '1주', 82, 'warning'],
		]);
		assert.equal(limits.windows[0].resetsAt, 1_800_000_100_000, '초 단위 시각은 밀리초로 바꾼다');
	});

	test('Claude: 창 하나만 알려 오면 앞서 받은 창에 덧붙이고, 막혔는데 비율이 없으면 다 쓴 것으로 본다', () => {
		const first = status.claudeLimits({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1_800_000_000 } } });
		const next = status.claudeLimits({ status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt: 1_800_500_000 }, first);
		assert.deepEqual(next.windows.map(window => [window.id, window.usedPercent, window.status]), [
			['five_hour', 50, undefined],
			['seven_day_opus', 100, 'rejected'],
		]);
		assert.equal(status.claudeLimits({ status: 'allowed' }), undefined, '아무 창도 모르면 값이 없다');
		const over = status.claudeLimits({ unifiedWindows: { five_hour: { utilization: 1.04, resetsAt: 1_800_000_000 }, seven_day: { utilization: 0.01, resetsAt: 1_800_000_000 } } });
		assert.deepEqual(over.windows.map(window => window.usedPercent), [100, 1], '1 을 넘으면 다 쓴 것이고, 0.01 은 1% 다');
	});

	test('Codex: 5시간(primary)·1주(secondary) 사용률과 크레딧을 읽는다', () => {
		const limits = status.codexLimits({
			primary: { used_percent: 0.5, window_minutes: 300, resets_at: 1_800_000_000 },
			secondary: { used_percent: 93, window_minutes: 10080, resets_at: 1_800_100_000 },
			credits: { has_credits: true, unlimited: false, balance: '12.5' },
		}, 1000);
		assert.deepEqual(limits.windows.map(window => [window.label, window.usedPercent, window.status]), [
			['5시간', 0.5, 'allowed'],
			['1주', 93, 'warning'],
		]);
		assert.equal(limits.credits, '12.5');
		assert.equal(limits.at, 1000);
	});

	test('Claude 사용량 조회: 0~100 사용률·ISO 시각을 읽고, 모델별 1주 한도는 limits 목록에서 뒤에 붙인다', () => {
		const limits = status.claudeUsageLimits({
			five_hour: { utilization: 76.0, utilization_precise: 75.9, resets_at: '2026-12-12T06:39:59.544028+00:00' },
			seven_day: { utilization: 100, resets_at: '2026-12-15T05:00:00+00:00' },
			seven_day_opus: null,
			seven_day_sonnet: { utilization: null },
			limits: [
				{ kind: 'session', percent: 76, resets_at: '2026-12-12T06:39:59+00:00' },
				{ kind: 'weekly_scoped', percent: 19, percent_precise: 19.0, resets_at: '2026-12-15T04:59:59+00:00', scope: { model: { id: null, display_name: 'Fable' } } },
				{ kind: 'weekly_scoped', percent: 5, scope: { model: { display_name: 'Opus' } }, resets_at: '2026-12-15T04:59:59+00:00' },
			],
		}, 1234);
		assert.deepEqual(limits.windows.map(window => [window.id, window.label, window.usedPercent, window.status]), [
			['five_hour', '5시간', 75.9, 'allowed'],
			['seven_day', '1주', 100, 'rejected'],
			['seven_day_opus', '1주 · Opus', 5, 'allowed'],
			['seven_day_fable', '1주 · Fable', 19, 'allowed'],
		]);
		assert.equal(limits.windows[0].resetsAt, Date.parse('2026-12-12T06:39:59.544028+00:00'));
		assert.equal(limits.at, 1234);
		assert.equal(status.claudeUsageLimits({ five_hour: null, limits: [] }), undefined, '아무 창도 없으면 값이 없다');
	});

	test('Claude 사용량 조회: 추가 사용량으로 쓰는 중인지는 extra_usage 로 보고, 모르면 일하며 받은 이전 값을 잇는다', () => {
		const full = { five_hour: { utilization: 100, resets_at: '2026-12-12T06:00:00Z' } };
		const half = { five_hour: { utilization: 50, resets_at: '2026-12-12T06:00:00Z' } };
		const previous = { windows: [], at: 1, overage: true };
		assert.equal(status.claudeUsageLimits({ ...full, extra_usage: { is_enabled: true } }).overage, true, '켜져 있고 다 쓴 창이 있으면 추가 사용량으로 쓰는 중');
		assert.equal(status.claudeUsageLimits({ ...half, extra_usage: { is_enabled: true } }, 1, previous).overage, undefined, '다 쓴 창이 없으면 아니다');
		assert.equal(status.claudeUsageLimits({ ...full, extra_usage: { is_enabled: false } }, 1, previous).overage, undefined, '꺼져 있으면 아니다');
		assert.equal(status.claudeUsageLimits(half, 1, previous).overage, true, 'extra_usage 를 모르면 이전 값을 잇는다 (10분마다 표시가 사라지지 않게)');
		assert.equal(status.claudeUsageLimits(half, 1).overage, undefined);
	});

	test('Claude 사용량 조회: 저장된 로그인 토큰으로 묻고, 못 받으면 까닭(토큰 만료·HTTP 상태·연결)을 돌려준다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-claude-config-'));
		try {
			const now = Date.now();
			const calls = [];
			const fakeFetch = async (url, init) => {
				calls.push({ url, auth: init.headers['Authorization'], beta: init.headers['anthropic-beta'] });
				return { ok: true, status: 200, json: async () => ({ five_hour: { utilization: 40, resets_at: '2026-12-12T06:00:00Z' } }) };
			};
			assert.deepEqual(await status.fetchClaudeUsage({ configDir: dir, fetchImpl: fakeFetch }), {}, '로그인 저장 파일이 없는 환경(맥 키체인·API 키)은 조용히 빈 답');
			await writeFile(join(dir, '.credentials.json'), JSON.stringify({ mcpOAuth: {} }));
			assert.deepEqual(await status.fetchClaudeUsage({ configDir: dir, fetchImpl: fakeFetch }), {}, 'claudeAiOauth 가 없어도 조용히 빈 답');
			assert.equal(calls.length, 0, '토큰이 없으면 묻지 않는다');

			await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-expired', expiresAt: now + 30_000 } }));
			assert.equal(status.readClaudeAccessToken(dir, now), undefined, '1분 안에 만료되는 토큰은 쓰지 않는다 (새로 받는 일은 Claude Code 에 맡긴다)');
			const expired = await status.fetchClaudeUsage({ configDir: dir, fetchImpl: fakeFetch });
			assert.equal(expired.limits, undefined);
			assert.match(expired.error, /토큰이 만료/);
			assert.match(expired.error, /Claude 세션이 한 번 일하면 다시 됩니다/, '어떻게 하면 다시 되는지 알려 준다');
			assert.equal(calls.length, 0, '만료된 토큰으로는 묻지 않는다');

			await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-ok', expiresAt: now + 3_600_000 } }));
			const answer = await status.fetchClaudeUsage({ configDir: dir, fetchImpl: fakeFetch });
			assert.equal(answer.error, undefined);
			assert.deepEqual(answer.limits.windows.map(window => [window.id, window.usedPercent]), [['five_hour', 40]]);
			assert.deepEqual(calls, [{ url: 'https://api.anthropic.com/api/oauth/usage', auth: 'Bearer tok-ok', beta: 'oauth-2025-04-20' }]);

			const logs = [];
			const reply = code => async () => ({ ok: false, status: code, json: async () => ({}) });
			const denied = await status.fetchClaudeUsage({ configDir: dir, fetchImpl: reply(401), log: message => logs.push(message) });
			assert.equal(denied.limits, undefined);
			assert.match(denied.error, /HTTP 401.*Claude 세션이 한 번 일하면/);
			assert.match((await status.fetchClaudeUsage({ configDir: dir, fetchImpl: reply(429) })).error, /HTTP 429.*잠시 뒤/);
			assert.match((await status.fetchClaudeUsage({ configDir: dir, fetchImpl: reply(500) })).error, /HTTP 500/);
			assert.match(logs[0], /HTTP 401/);
			const broken = await status.fetchClaudeUsage({ configDir: dir, fetchImpl: async () => { throw new Error('fetch failed'); }, log: message => logs.push(message) });
			assert.match(broken.error, /연결 실패/);
			assert.match(logs[1], /fetch failed/);
			const empty = await status.fetchClaudeUsage({ configDir: dir, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
			assert.match(empty.error, /알려 주지 않았습니다/);
			assert.ok([...logs, denied.error, broken.error].every(line => !line.includes('tok-ok')), '로그·안내에 토큰을 남기지 않는다');
		} finally {
			await removeDir(dir);
		}
	});

	test('Codex app-server 의 account/rateLimits/read 결과(camelCase)를 대화 기록과 같은 창으로 읽는다', () => {
		const limits = status.codexAppLimits({
			rateLimits: {
				primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1_797_057_743 },
				secondary: { usedPercent: 69, windowDurationMins: 10080, resetsAt: 1_797_090_552 },
				credits: { hasCredits: true, unlimited: false, balance: '3' },
			},
		}, 99);
		assert.deepEqual(limits.windows.map(window => [window.id, window.label, window.usedPercent, window.resetsAt]), [
			['primary', '5시간', 0, 1_797_057_743_000],
			['secondary', '1주', 69, 1_797_090_552_000],
		]);
		assert.equal(limits.credits, '3');
		assert.equal(limits.at, 99);
		assert.equal(status.codexAppLimits({}), undefined);
		assert.equal(status.codexAppLimits(undefined), undefined);
	});

	test('로그인 문제로 보이는 오류 글을 알아본다', () => {
		assert.equal(status.looksLoggedOut('Invalid API key · Please run /login'), true);
		assert.equal(status.looksLoggedOut('Error: 401 Unauthorized'), true);
		assert.equal(status.looksLoggedOut('파일을 찾을 수 없습니다'), false);
		assert.equal(status.looksLoggedOut(undefined), false);
	});
});

describe('CLI 서버에 한 번 묻기 (codex app-server 같은 JSON-RPC)', () => {

	let dir;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ensemble-cli-server-'));
		// initialize 에 답하고, initialized 알림 뒤의 요청에 답하는 가짜 서버. 모드에 따라 오류로 답하거나 먼저 끝난다.
		await writeFile(join(dir, 'server.mjs'), `
			import readline from 'node:readline';
			const mode = process.argv[2];
			let initialized = false;
			readline.createInterface({ input: process.stdin }).on('line', line => {
				const message = JSON.parse(line);
				if (message.method === 'initialize') {
					if (mode === 'exit') process.exit(3);
					process.stdout.write('잡음 줄\\n' + JSON.stringify({ id: message.id, result: { userAgent: 'fake' } }) + '\\n');
				} else if (message.method === 'initialized') {
					initialized = true;
				} else if (message.id !== undefined) {
					const reply = mode === 'error'
						? { id: message.id, error: { code: -32600, message: '못 합니다' } }
						: { id: message.id, result: { initialized, method: message.method } };
					process.stdout.write(JSON.stringify(reply) + '\\n');
				}
			});
			setInterval(() => { }, 1000); // 끄기 전까지 떠 있는다 (진짜 서버처럼).
		`);
	});

	after(() => removeDir(dir));

	test('initialize → initialized → 요청 순서로 묻고 결과만 받은 뒤 서버를 끈다', async () => {
		const result = await agentProcess.askCliServer(process.execPath, [join(dir, 'server.mjs'), 'ok'], 'account/rateLimits/read', undefined, 10_000);
		assert.deepEqual(result, { initialized: true, method: 'account/rateLimits/read' });
	});

	test('오류 응답·먼저 끝남은 오류가 된다', async () => {
		await assert.rejects(agentProcess.askCliServer(process.execPath, [join(dir, 'server.mjs'), 'error'], 'account/rateLimits/read', undefined, 10_000), /account\/rateLimits\/read 실패: 못 합니다/);
		await assert.rejects(agentProcess.askCliServer(process.execPath, [join(dir, 'server.mjs'), 'exit'], 'x', undefined, 10_000), /답하기 전에 끝났습니다/);
	});
});

describe('Codex 대화 기록에서 컨텍스트와 사용량 읽기', () => {

	let home;
	const previous = process.env['CODEX_HOME'];

	before(async () => {
		home = await mkdtemp(join(tmpdir(), 'ensemble-codex-home-'));
		process.env['CODEX_HOME'] = home;
	});

	after(async () => {
		if (previous === undefined) {
			delete process.env['CODEX_HOME'];
		} else {
			process.env['CODEX_HOME'] = previous;
		}
		await removeDir(home);
	});

	test('대화 ID 로 기록 파일을 찾고, 마지막 token_count 의 컨텍스트와 한도를 읽는다', async () => {
		const dir = join(home, 'sessions', '2026', '12', '10');
		await mkdir(dir, { recursive: true });
		const thread = '019b0000-aaaa-bbbb-cccc-000000000001';
		const line = (input, percent) => JSON.stringify({
			timestamp: '2026-12-10T01:00:00.000Z',
			type: 'event_msg',
			payload: {
				type: 'token_count',
				info: { last_token_usage: { input_tokens: input, output_tokens: 1000 }, model_context_window: 258400 },
				rate_limits: { primary: { used_percent: percent, window_minutes: 300, resets_at: 1_800_000_000 } },
			},
		});
		await writeFile(join(dir, `rollout-2026-12-10T10-00-00-${thread}.jsonl`), [
			JSON.stringify({ type: 'session_meta', payload: { id: thread } }),
			line(10_000, 3),
			line(50_000, 7),
			'{"type":"event_msg","payload":{"type":"token_co', // 반쯤 쓰인 줄
		].join('\n'));

		const file = status.findCodexRollout(thread);
		assert.ok(file?.endsWith(`${thread}.jsonl`));
		assert.equal(status.findCodexRollout(), file, '대화 ID 없이는 가장 최근 기록');
		assert.equal(status.findCodexRollout('없는-대화'), undefined);

		const token = status.readCodexTokenCount(file);
		assert.deepEqual(status.codexContext(token.info), { contextTokens: 51_000, contextWindow: 258400 });
		assert.equal(status.codexLimits(token.rateLimits, token.at).windows[0].usedPercent, 7);
		assert.equal(token.at, Date.parse('2026-12-10T01:00:00.000Z'));
	});
});

describe('일하며 받은 사용량 모으기 (세션 허브)', () => {

	let dir;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ensemble-providers-'));
	});

	after(() => removeDir(dir));

	test('에이전트가 알려 준 사용량은 그 AI 의 상태에 붙고, 바뀌면 알리며, 다시 켜도 남는다', async () => {
		const hub = await openHub(dir);
		const changes = [];
		hub.core.onDidChangeProviders(providers => changes.push(providers));
		const before = await hub.core.getProviders();
		assert.deepEqual(before.map(provider => [provider.label, provider.loginCommand]), [['Claude', 'claude auth login'], ['Codex', 'codex login']]);
		assert.ok(before.every(provider => provider.loginSteps.length > 0), '로그인 안내가 있다');

		const session = await hub.core.createSession({ kind: 'claude', name: '사용량', cwd: dir });
		await hub.core.sendMessage(session.id, '일해', []);
		const agent = hub.agentFor(session.id);
		agent.emit({ type: 'limits', limits: { windows: [{ id: 'five_hour', label: '5시간', usedPercent: 42, resetsAt: 1_800_000_000_000 }], at: Date.now() } });
		await agent.reply('끝');
		await untilSettled(hub.core, session.id);

		const claude = (await hub.core.getProviders()).find(provider => provider.kind === 'claude');
		assert.equal(claude.limits.windows[0].usedPercent, 42);
		assert.ok(changes.length > 0, '바뀌었다고 알린다');
		await hub.close();

		const again = await openHub(dir);
		await until(async () => (await again.core.getProviders()).find(provider => provider.kind === 'claude').limits?.windows[0].usedPercent === 42, '다시 켜도 사용량이 남음');
		await again.close();
	});

	test('로그인이 풀린 오류로 차례가 끝나면 로그인 명령을 알려 준다', async () => {
		const hub = await openHub(dir);
		const session = await hub.core.createSession({ kind: 'claude', name: '로그인', cwd: dir });
		await hub.core.sendMessage(session.id, '일해', []);
		hub.agentFor(session.id).emit({ type: 'turn-end', ok: false, durationMs: 10, error: 'Invalid API key · Please run /login' });
		await untilSettled(hub.core, session.id);
		await until(async () => (await hub.core.getHistory(session.id)).some(entry => entry.type === 'notice' && entry.text.includes('claude auth login')), '로그인 안내');
		await hub.close();
	});
});
