import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockAgent, openHub, until, delay, removeDir } from './helpers.mjs';

test('진행·검토 세션은 정리와 절전에서 제외되고 완료 후 원래 설정으로 돌아간다', async () => {
	// 실제 Claude는 첫 메시지를 받기 전부터 프로세스가 살아 있다.
	const agents = new Map();
	const options = { idleTimeoutMs: 80, cleanupCheckMs: 0, agentFactory(config) {
		const agent = new MockAgent(config);
		agent.alive = true;
		agents.set(config.sessionId, agent);
		return agent;
	} };
	let hub = await openHub(undefined, options);
	try {
		const session = await hub.core.createSession({ kind: 'claude', name: '유지', issueKey: 'AI-175' });
		const codex = await hub.core.createSession({ kind: 'codex', name: '코덱스', issueKey: 'AI-175' });
		const state = async id => (await hub.core.getSnapshot()).sessions.find(s => s.id === id);
		const cleanup = () => hub.core.cleanupIdleSessions(Date.now() + 86400000);
		await hub.core.setIdleCleanup(60000);
		await hub.core.setTaskStatus('AI-175', 'doing');
		await until(() => agents.get(session.id)?.alive, '진행 상태로 바뀌면 깨움');
		await hub.core.updateSession(session.id, { keepAwake: true });
		await hub.core.updateSession(session.id, { keepAwake: false });
		await delay(160);
		assert.equal((await state(session.id)).state, 'awake');
		assert.equal((await state(codex.id)).state, 'awake');
		assert.equal(agents.get(codex.id), undefined);
		assert.deepEqual(await cleanup(), []);
		await assert.rejects(hub.core.sleep(session.id), /진행 중/);
		await hub.core.setTaskStatus('AI-175', 'review');
		await hub.close();
		agents.clear();
		hub = await openHub(hub.dir, options);
		await hub.core.getSnapshot();
		await until(() => agents.get(session.id)?.alive, '검토 중 재시작 후 깨움');
		await delay(160);
		assert.equal((await state(session.id)).keepAwake, false);
		assert.deepEqual(await cleanup(), []);
		await hub.core.setTaskStatus('AI-175', 'done');
		await until(async () => (await state(session.id)).state === 'idle', '완료 후 절전');
		assert.equal((await state(codex.id)).state, 'idle');
		assert.deepEqual((await cleanup()).sort(), ['유지', '코덱스'].sort());
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
});
