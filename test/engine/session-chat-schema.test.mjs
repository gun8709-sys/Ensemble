import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { startDaemon } from '../../scripts/session-chat/bus-daemon.mjs';
import { BusClient } from '../../scripts/session-chat/transport.mjs';
import { removeDir } from './helpers.mjs';

test('배포용 세션 채팅 서버가 두 도우미 AI를 선택 인자로 제공한다', () => {
	const server = fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url));
	const output = execFileSync(process.execPath, [server], {
		input: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }) + '\n',
		encoding: 'utf8', timeout: 5000,
	});
	const helper = JSON.parse(output).result.tools.find(tool => tool.name === 'request_helpers');
	const task = helper.inputSchema.properties.tasks.items;
	assert.deepEqual(task.properties.kind.enum, ['claude', 'codex']);
	assert.deepEqual(task.required, ['title', 'instruction']);
});

test('꺼 둔 기능의 도구는 세션에 보이지 않고 불러도 거절한다', () => {
	const server = fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url));
	const output = execFileSync(process.execPath, [server], {
		input: [{ method: 'tools/list', id: 1 }, { method: 'tools/call', id: 2, params: { name: 'request_helpers', arguments: { tasks: [] } } }].map(item => JSON.stringify({ jsonrpc: '2.0', ...item }) + '\n').join(''),
		encoding: 'utf8', timeout: 5000, env: { ...process.env, SESSION_CHAT_HIDE_TOOLS: 'request_helpers' },
	});
	const [list, call] = output.trim().split('\n').map(line => JSON.parse(line));
	assert.ok(!list.result.tools.some(tool => tool.name === 'request_helpers'));
	assert.ok(list.result.tools.some(tool => tool.name === 'work_status'));
	assert.match(call.error.message, /알 수 없는 도구/);
});

test('배포용 세션 채팅 서버도 스무 개가 넘는 단계를 버리지 않고 센다', { timeout: 10000 }, async t => {
	const stateDir = await mkdtemp(join(tmpdir(), 'ensemble-chat-'));
	const daemon = await startDaemon({ stateDir, idleExitMs: 0 });
	const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url))], {
		env: { ...process.env, SESSION_CHAT_STATE_DIR: stateDir, SESSION_CHAT_SESSION_ID: 'long' },
	});
	t.after(async () => {
		const closed = once(child, 'exit');
		child.stdin.end();
		await closed;
		await daemon.close();
		await removeDir(stateDir);
	});
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	for (const [count, done, shown] of [[25, 20, '20/25'], [150, 149, '99/100'], [150, 150, '100/100']]) {
		const steps = Array.from({ length: count }, (_, index) => ({ text: `단계 ${index + 1}`, status: index < done ? 'done' : 'pending' }));
		child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: count + done, method: 'tools/call', params: { name: 'work_status', arguments: { task: '긴 일', steps } } }) + '\n');
		const { text } = JSON.parse((await lines.next()).value).result.content[0];
		assert.ok(text.includes(`(${shown} 단계)`), text);
	}
});

test('같은 제목의 다른 AI 응답과 이미 전달한 응답을 건너뛴다', { timeout: 10000 }, async t => {
	const stateDir = await mkdtemp(join(tmpdir(), 'ensemble-chat-'));
	const daemon = await startDaemon({ stateDir, idleExitMs: 0 });
	const owner = new BusClient({ stateDir, autoStart: false, clientKind: 'oss' });
	const server = fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url));
	const launch = () => spawn(process.execPath, [server], {
		env: { ...process.env, SESSION_CHAT_STATE_DIR: stateDir, SESSION_CHAT_SESSION_ID: 'lead' },
	});
	let child = launch();
	let lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	t.after(async () => {
		owner.close();
		const closed = child.exitCode === null ? once(child, 'exit') : undefined;
		child.stdin.end();
		await closed;
		await daemon.close();
		await removeDir(stateDir);
	});
	await owner.connect();
	const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
	send(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test' } });
	await lines.next();
	const replies = [];
	const grant = (id, kind) => {
		const fingerprint = createHash('sha256').update(JSON.stringify([['검토', kind, '확인', null, null]])).digest('hex');
		replies.push({
			id, fingerprint, at: Date.now(), helpers: [{ id, title: '검토', name: '검토' }],
		});
		return owner.request('update', { sessionId: 'lead', meta: { helperReplies: replies } });
	};
	await grant('old', 'claude');
	for (const id of [2, 3, 4]) {
		if (id === 4) {
			const closed = once(child, 'exit');
			child.stdin.end();
			await closed;
			child = launch();
			lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
			send(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test' } });
			await lines.next();
		}
		send(id, 'tools/call', { name: 'request_helpers', arguments: { tasks: [{ title: '검토', kind: 'codex', instruction: '확인' }] } });
		await delay(300);
		await grant('new-' + id, 'codex');
		await grant('other-' + id, 'claude');
		const reply = JSON.parse((await lines.next()).value);
		assert.ok(reply.result.content[0].text.includes('ID new-' + id));
	}
});
