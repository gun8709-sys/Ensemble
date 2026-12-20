import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startDaemon } from '../../scripts/session-chat/bus-daemon.mjs';
import { BusClient } from '../../scripts/session-chat/transport.mjs';
import { removeDir } from './helpers.mjs';

test('개별 메시지는 수신자만, 전체 공지는 발신자를 제외한 접속 세션만 받는다', { timeout: 10000 }, async t => {
	const stateDir = await mkdtemp(join(tmpdir(), 'ensemble-broadcast-'));
	const daemon = await startDaemon({ stateDir, idleExitMs: 0 });
	const client = new BusClient({ stateDir, autoStart: false, clientKind: 'oss' });
	const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url))], {
		env: { ...process.env, SESSION_CHAT_STATE_DIR: stateDir, SESSION_CHAT_SESSION_ID: 'sender' },
	});
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	t.after(async () => {
		client.close();
		const closed = child.exitCode === null ? once(child, 'exit') : undefined;
		child.stdin.end();
		await closed;
		await daemon.close();
		await removeDir(stateDir);
	});
	await client.connect();
	for (const sessionId of ['first', 'second', 'offline']) {
		await client.request('register', { role: 'owner', sessionId, name: sessionId, kind: 'codex', state: 'idle' });
	}
	await client.request('unregister', { sessionId: 'offline' });
	async function call(id, name, args) {
		child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
		const { result } = JSON.parse((await lines.next()).value);
		assert.equal(result.isError, false, result.content[0].text);
	}
	const read = async sessionId => (await client.request('inbox', { sessionId })).messages;
	await call(1, 'session_send', { to: 'first', message: '개별' });
	assert.deepEqual((await read('first')).map(m => m.text), ['개별']);
	assert.deepEqual(await read('second'), []);
	await call(2, 'session_broadcast', { message: '전체' });
	for (const id of ['first', 'second']) {
		const messages = await read(id);
		assert.equal(messages.length, 1);
		assert.equal(messages[0].text, '전체');
		assert.equal(messages[0].meta.broadcast, true);
	}
	assert.deepEqual(await read('sender'), []);
	assert.deepEqual(await read('offline'), []);
});

test('기동 메시지와 같은 판만 시작 안내에서 제외하고 다른 공지와 갱신판은 표시한다', async t => {
	const stateDir = await mkdtemp(join(tmpdir(), 'ensemble-notice-'));
	const daemon = await startDaemon({ stateDir, idleExitMs: 0 });
	const client = new BusClient({ stateDir, autoStart: false, clientKind: 'oss' });
	t.after(async () => {
		client.close();
		await daemon.close();
		await removeDir(stateDir);
	});
	await client.connect();
	const { notice } = await client.request('notice', { noticeId: 'wake', text: 'first-version' });
	await client.request('notice', { noticeId: 'other', text: 'other-notice' });
	async function instructions() {
		const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/session-chat/server.mjs', import.meta.url))], {
			env: { ...process.env, SESSION_CHAT_STATE_DIR: stateDir, SESSION_CHAT_SESSION_ID: 'target',
				SESSION_CHAT_NOTICE_KEY: notice.id + '/' + notice.version },
		});
		const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
		child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
		const response = await lines.next();
		child.stdin.end();
		await once(child, 'exit');
		return JSON.parse(response.value).result.instructions;
	}
	const first = await instructions();
	assert.doesNotMatch(first, /first-version/);
	assert.match(first, /other-notice/);
	await client.request('notice', { noticeId: 'wake', text: 'new-version' });
	assert.match(await instructions(), /new-version/);
});
