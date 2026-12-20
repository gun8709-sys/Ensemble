import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHub, removeDir, untilSettled } from './helpers.mjs';

test('진행 표시와 말투를 따로 저장하고 작업 중 변경은 다음 차례부터 적용한다', async () => {
	let hub = await openHub();
	const { dir } = hub;
	try {
		const { core } = hub;
		const { id } = await core.createSession({ kind: 'codex', cwd: dir });
		await core.sendMessage(id, '시작', []);
		const agent = hub.agentFor(id);
		assert.match(agent.options.instructions, /점\(\.\)/);
		await core.setContextOptimization({ dots: false });
		assert.equal(hub.agentFor(id), agent);
		await agent.reply('첫 결과');
		await untilSettled(core, id);
		await core.sendMessage(id, '다음', []);
		assert.match(hub.agentFor(id).sent.at(-1).text, /일반 대화/);
		await hub.agentFor(id).reply('둘째 결과');
		await untilSettled(core, id);
		await core.sendMessage(id, '유지', []);
		assert.equal(hub.agentFor(id).sent.at(-1).text, '유지');
		await hub.agentFor(id).reply('셋째 결과');
		await untilSettled(core, id);
		await core.setContextOptimization({ concise: true });
		await hub.close();
		hub = await openHub(dir);
		assert.deepEqual((await hub.core.getSnapshot()).contextOptimization, { dots: false, concise: true });
		await hub.core.sendMessage(id, '재개', []);
		assert.match(hub.agentFor(id).sent.at(-1).text, /존댓말/);
		const claude = await hub.core.createSession({ kind: 'claude', cwd: dir });
		await hub.core.sendMessage(claude.id, '시작', []);
		const instructions = hub.agentFor(claude.id).options.instructions;
		assert.match(instructions, /존댓말/);
		assert.doesNotMatch(instructions, /점\(\.\)/);
	} finally {
		await hub.close();
		await removeDir(dir);
	}
});
