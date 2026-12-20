import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compiled, openHub, removeDir, untilSettled } from './helpers.mjs';

const { quickPrompt } = await import(compiled('sessionHub/node/sessionHubAgentProcess.js'));

test('즉시 답변에도 대화 최적화가 켜진 경우에만 명사형 지침을 적용한다', () => {
	for (const forked of [true, false]) {
		assert.match(quickPrompt({ concise: true, question: '상태' }, forked), /누락된 변경만 배포[.]/);
		assert.doesNotMatch(quickPrompt({ concise: false, question: '상태' }, forked), /명사형/);
	}
});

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
		assert.match(instructions, /명사형/);
		assert.match(instructions, /누락된 변경만 배포[.]/);
		assert.doesNotMatch(instructions, /일반 대화/);
		await hub.agentFor(id).reply('재개 완료');
		await untilSettled(hub.core, id);
		// 이미 최적화를 사용하던 구버전 대화도 한 번만 새 지침을 받는다.
		hub.core.runtimes.get(id).record.appliedContext = { dots: false, concise: true };
		await hub.core.sendMessage(id, '이전', []);
		assert.match(hub.agentFor(id).sent.at(-1).text, /명사형/);
		await hub.agentFor(id).reply('적용 완료');
		await untilSettled(hub.core, id);
		await hub.core.sendMessage(id, '유지', []);
		assert.equal(hub.agentFor(id).sent.at(-1).text, '유지');
		assert.doesNotMatch(instructions, /점\(\.\)/);
	} finally {
		await hub.close();
		await removeDir(dir);
	}
});
