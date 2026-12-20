import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHub, removeDir } from './helpers.mjs';

test('새 세션 기본 도구와 도구별 설정을 복원하고 직접 선택한 값과 도구 기본값을 우선한다', async () => {
	let hub = await openHub();
	const { dir } = hub;
	try {
		await hub.core.setSessionDefaults('codex');
		await hub.core.setSessionDefaults('claude', { model: 'sonnet', effort: 'high', permissionMode: 'plan' });
		await hub.core.setSessionDefaults('codex', { effort: 'medium' });
		await hub.close();
		hub = await openHub(dir);
		const { core } = hub;
		assert.equal((await core.getSnapshot()).sessionDefaults.kind, 'codex');
		assert.equal((await core.planDispatch('주간 내역 정리')).kind, 'codex');
		assert.equal((await core.planDispatch('클로드로 주간 내역 정리')).kind, 'claude');
		const result = await core.dispatch('주간 내역 정리');
		assert.equal(hub.agentFor(result.sessionId).options.effort, 'medium');
		const options = await core.getProviderOptions('claude');
		assert.deepEqual([options.defaultModel, options.defaultEffort, options.defaultPermissionMode], ['sonnet', 'high', 'plan']);
		const create = async settings => {
			const { model, effort, permissionMode } = await core.createSession({ kind: 'claude', cwd: dir, ...settings });
			return [model, effort, permissionMode];
		};
		assert.deepEqual(await create({ model: '', effort: '', permissionMode: 'manual' }), [undefined, undefined, 'manual']);
		assert.deepEqual(await create({ model: 'opus' }), ['opus', 'high', 'plan']);
		assert.deepEqual(await create({}), ['sonnet', 'high', 'plan']);
		await assert.rejects(core.setSessionDefaults('claude', { permissionMode: 'invalid' }));
		await core.setSessionDefaults('claude', {});
		assert.deepEqual(await create({}), [undefined, undefined, 'manual']);
	} finally {
		await hub.close();
		await removeDir(dir);
	}
});

test('선택한 모델에 맞지 않는 기본 생각 깊이는 저장을 거절하고 모델 변경 때 제외한다', async () => {
	const models = [['first', ['low', 'high']], ['second', ['low']]].map(([id, efforts]) =>
		({ id, label: id, efforts, listed: true, priority: 1, defaultEffort: 'low' }));
	const hub = await openHub(undefined, { codexModels: async () => ({ at: Date.now(), models }) });
	try {
		await assert.rejects(hub.core.setSessionDefaults('codex', { model: 'second', effort: 'high' }));
		await hub.core.setSessionDefaults('codex', { model: 'first', effort: 'high' });
		const session = await hub.core.createSession({ kind: 'codex', cwd: hub.dir, model: 'second' });
		assert.equal(session.effort, undefined);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
});
