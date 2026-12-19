import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHub, removeDir, untilSettled } from './helpers.mjs';

test('긴축은 원래 설정을 보존하고, 일괄 변경은 같은 AI의 열린 일반 세션에만 반영한다', async () => {
	let hub = await openHub();
	const { dir } = hub;
	try {
		const core = hub.core;
		const create = kind => core.createSession({ kind, cwd: dir, model: kind === 'claude' ? 'opus' : undefined, effort: 'high' });
		const a = await create('claude');
		const hidden = await create('claude');
		await core.updateSession(hidden.id, { hidden: true });
		const review = await create('claude');
		await core.updateSession(review.id, { reviewer: { role: '코드 리뷰어', scope: '코드 검토' } });
		const b = await create('codex');
		const economy = { enabled: true, claude: { model: 'haiku', effort: 'low' }, codex: { effort: 'medium' } };
		await core.setEconomy(economy);
		await core.sendMessage(a.id, '첫 요청', []);
		const actual = id => {
			const { model, effort, permissionMode } = hub.agentFor(id).options;
			return [model, effort, permissionMode];
		};
		assert.deepEqual(actual(a.id), ['haiku', 'low', 'manual']);
		await hub.agentFor(a.id).reply('완료');
		await untilSettled(core, a.id);
		await core.sendMessage(b.id, '둘째 요청', []);
		assert.equal(actual(b.id)[1], 'medium');
		await hub.agentFor(b.id).reply('완료');
		await untilSettled(core, b.id);
		await assert.rejects(core.applyBulkSettings('claude', { permissionMode: 'invalid' }));
		assert.equal(await core.applyBulkSettings('claude', { model: 'sonnet', permissionMode: 'plan' }), 1);
		const sessions = (await core.getSnapshot()).sessions;
		for (const id of [review.id, hidden.id]) {
			const original = sessions.find(item => item.id === id);
			assert.deepEqual([original.model, original.permissionMode], ['opus', 'manual']);
		}
		assert.equal(sessions.find(item => item.id === b.id).permissionMode, 'ask');
		await hub.close();
		hub = await openHub(dir);
		assert.equal((await hub.core.getSnapshot()).economy.enabled, true);
		await hub.core.sendMessage(a.id, '다시 요청', []);
		assert.deepEqual(actual(a.id), ['haiku', 'low', 'plan']);
		await hub.core.setEconomy({ ...economy, enabled: false });
		assert.equal((await hub.core.getSnapshot()).sessions.find(item => item.id === a.id).state, 'busy');
		await hub.agentFor(a.id).reply('완료');
		await untilSettled(hub.core, a.id);
		await hub.core.sendMessage(a.id, '해제 확인', []);
		assert.deepEqual(actual(a.id), ['sonnet', 'high', 'plan']);
	} finally {
		await hub.close();
		await removeDir(dir);
	}
});

test('다른 모델의 생각 깊이만 일괄 변경하거나 긴축으로 지정하면 적용 전에 거부한다', async () => {
	const models = [['first', ['low', 'high']], ['second', ['low']]].map(([id, efforts]) =>
		({ id, label: id, efforts, listed: true, priority: 1, defaultEffort: 'low' }));
	const hub = await openHub(undefined, { codexModels: async () => ({ at: Date.now(), models }) });
	try {
		for (const { id } of models) {
			await hub.core.createSession({ kind: 'codex', cwd: hub.dir, model: id, effort: 'low' });
		}
		await assert.rejects(hub.core.applyBulkSettings('codex', { effort: 'high' }), /지원하지/);
		await assert.rejects(hub.core.setEconomy({ enabled: true, codex: { effort: 'high' } }), /지원하지/);
		const snapshot = await hub.core.getSnapshot();
		assert.equal(snapshot.economy.enabled, false);
		assert.deepEqual(snapshot.sessions.map(s => s.effort), ['low', 'low']);
		assert.equal(await hub.core.applyBulkSettings('codex', { model: 'first', effort: 'high' }), 2);
	} finally { await hub.close(); await removeDir(hub.dir); }
});

test('오랜 작업 직후에는 새 일을 막고 단순히 깨운 빈 세션은 바로 쓴다', async () => {
	const hub = await openHub();
	try {
		const core = hub.core;
		const a = await core.createSession({ kind: 'claude', cwd: hub.dir });
		const record = core.runtimes.get(a.id).record;
		const old = Date.now() - 7 * 3600_000;
		Object.assign(record, { lastActivityAt: old, work: { instruction: '도면', instructionAt: old, reportAt: Date.now() } });
		assert.equal((await core.planDispatch('날씨 지도 만들기')).route, 'new');
		const b = await core.createSession({ kind: 'claude', cwd: hub.dir });
		await core.wake(b.id);
		assert.equal((await core.planDispatch('날씨 지도 만들기')).sessionId, b.id);
	} finally { await hub.close(); await removeDir(hub.dir); }
});
