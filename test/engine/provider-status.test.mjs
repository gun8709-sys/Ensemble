// AI 계정 상태: 남은 사용량을 공급자 형식에서 읽고, 일하며 받은 값을 모아 두고, 다시 켜도 남는지 본다.
// 실제 Claude·Codex CLI 는 띄우지 않는다 (checkProviders 를 켜지 않는다).

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const status = await import(compiled('vs/platform/sessionHub/node/providerStatus.js'));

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

	test('로그인 문제로 보이는 오류 글을 알아본다', () => {
		assert.equal(status.looksLoggedOut('Invalid API key · Please run /login'), true);
		assert.equal(status.looksLoggedOut('Error: 401 Unauthorized'), true);
		assert.equal(status.looksLoggedOut('파일을 찾을 수 없습니다'), false);
		assert.equal(status.looksLoggedOut(undefined), false);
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
