import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHub, removeDir, until, untilSettled } from './helpers.mjs';

test('보고 저장 실패와 부모 전송 실패 뒤 재시작해도 이관 내역은 한 벌이고 결과가 도착한다', async () => {
	let hub = await openHub();
	const { dir, core } = hub;
	try {
		const parent = await core.createSession({ kind: 'claude', cwd: dir });
		await core.sendMessage(parent.id, '확인해줘', []);
		const agent = hub.agentFor(parent.id);
		agent.emit({ type: 'tool-start', id: 'h', name: 'mcp__session-chat__request_helpers', title: '도우미 요청',
			rawInput: { tasks: [{ title: '검사', instruction: '확인하세요' }] } });
		const child = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === parent.id), '도우미 생성');
		await until(() => hub.agentFor(child.id)?.sent.length, '실행');
		await assert.rejects(core.deleteSession(parent.id, false), /도우미/);
		await agent.reply('결과 대기');
		await untilSettled(core, parent.id);
		const write = core.writeStored.bind(core);
		core.writeStored = (path, value) => {
			if (path === core.reportsPath) { throw Error('저장 모의 오류'); }
			return write(path, value);
		};
		await hub.agentFor(child.id).reply('최종 검사');
		await until(async () => (await core.getHistory(parent.id)).some(entry => entry.text?.includes('저장 모의 오류')), '이관 실패 보존');
		assert.ok(core.runtimes.has(child.id));
		await assert.rejects(core.sendMessage(child.id, '다른 일', []), /이관/);
		core.writeStored = write;
		agent.send = () => { throw Error('전송 모의 오류'); };
		core.retryHelperResults();
		await until(async () => (await core.getHistory(parent.id)).some(entry => entry.text?.includes('전송 모의 오류')), '결과 대기열 보존');
		assert.equal(core.runtimes.has(child.id), false);
		agent.send = () => queueMicrotask(() => agent.emit({ type: 'turn-end', ok: false, error: '실행 전 실패', durationMs: 1 }));
		core.retryHelperResults();
		await untilSettled(core, parent.id);
		assert.equal(core.runtimes.get(parent.id).queued[0].helperId, child.id);
		agent.send = () => {};
		core.retryHelperResults();
		assert.equal(core.runtimes.get(parent.id).record.sendingHelperId, child.id);
		await hub.close();
		hub = await openHub(dir);
		await until(() => hub.agentFor(parent.id)?.sent.some(item => item.text.includes('[도우미 결과]')), '재기동 후 전달');
		assert.equal(hub.core.runtimes.get(parent.id).queued.length, 0);
		const history = await hub.core.getHistory(parent.id);
		assert.equal(history.filter(entry => entry.text?.startsWith('[도우미 결과]')).length, 1);
		assert.equal(history.filter(entry => entry.text === '최종 검사').length, 1);
		assert.equal((await hub.core.getTaskEvents('AI-1')).filter(item => item.kind === 'join').length, 1);
	} finally { await hub.close(); await removeDir(dir); }
});

test('시작 알림 없이 성공 종료가 와도 도우미 결과를 다시 전송하지 않는다', async () => {
	const hub = await openHub();
	try {
		const { core } = hub;
		const parent = await core.createSession({ kind: 'claude', cwd: hub.dir });
		await core.sendMessage(parent.id, '시작', []);
		const agent = hub.agentFor(parent.id);
		await agent.reply('준비');
		await untilSettled(core, parent.id);
		const runtime = core.runtimes.get(parent.id);
		let sent = 0;
		agent.send = () => {
			sent++;
			queueMicrotask(() => agent.emit({ type: 'turn-end', ok: true, durationMs: 1 }));
		};
		runtime.queued.push({ helperId: 'finished', text: '결과', attachments: [] });
		core.retryHelperResults();
		await untilSettled(core, parent.id);
		core.retryHelperResults();
		assert.equal(sent, 1);
		assert.equal(runtime.queued.length, 0);
		assert.equal(runtime.record.sendingHelperId, undefined);
	} finally { await hub.close(); await removeDir(hub.dir); }
});
