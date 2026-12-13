/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 휴대폰 원격 디버깅(ADB 터널): 휴대폰 앱이 쓰는 규약 v1 을 확인한다.
// 휴대폰은 띄우지 않는다. 앱처럼 TLS 로 붙어 업그레이드하고 줄 규약(PING/PONG/OPEN/OK/ERR)을 주고받는 가짜 휴대폰과,
// 휴대폰 안의 adbd 를 대신하는 가짜 adbd(TCP 서버)를 쓴다. 이 PC 의 adb 는 127.0.0.1:<adb 포트> 에 붙는 TCP 클라이언트로 대신한다.

import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import tls from 'node:tls';
import { compiled, delay, freePort, openHub, removeDir, repoRoot, until } from './helpers.mjs';

const { MobileConnectCore } = await import(compiled('vs/platform/sessionHub/node/mobileConnectService.js'));

/** 시험에서는 PING 0.2초, 조용함 1.5초, OPEN 답 1초로 줄인다. */
const TIMINGS = { pingMs: 200, idleMs: 1500, openMs: 1000 };

async function openMobile(hub) {
	const logs = [];
	const core = new MobileConnectCore({
		dataDir: join(hub.dir, 'mobile'),
		webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
		attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
		hub: hub.core,
		computerName: 'TEST-PC',
		version: '9.9.9',
		treatLoopbackAsRelayed: false,
		adbTimings: TIMINGS,
		log: message => logs.push(message),
	});
	await core.setPort(await freePort());
	await core.setEnabled(true);
	await until(async () => (await core.getStatus()).running, '모바일 서버가 열림', 8000);
	return { core, logs, port: (await core.getStatus()).port };
}

function post(port, path, body) {
	return new Promise((resolve, reject) => {
		const payload = Buffer.from(JSON.stringify(body));
		const request = https.request({
			host: '127.0.0.1', port, path, method: 'POST', rejectUnauthorized: false, agent: false,
			headers: { 'Content-Type': 'application/json', 'Content-Length': String(payload.length), 'X-Ensemble': '1' },
		}, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
		});
		request.on('error', reject);
		request.end(payload);
	});
}

async function pair(mobile, device) {
	const status = await mobile.core.beginPairing();
	const response = await post(mobile.port, '/remote/pair', { code: status.pairing.code, device });
	assert.equal(response.status, 200);
	return response.json;
}

/**
 * 가짜 휴대폰: 앱처럼 TLS 로 붙어 GET /remote/adb 로 업그레이드를 청한다.
 * 응답 머리(상태 줄)와, 그 뒤로 오는 바이트를 줄로 읽는 lines()·nextLine() 을 돌려준다.
 */
function openTunnel(port, token, { path = '/remote/adb', upgrade = 'ensemble-adb', header = true } = {}) {
	return new Promise((resolve, reject) => {
		const socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false, servername: 'ensemble.local' });
		let buffer = Buffer.alloc(0);
		let head;
		const lines = [];
		const waiters = [];
		let ended = false;
		const closed = new Promise(done => socket.on('close', done));
		const flush = () => {
			for (let end = buffer.indexOf(0x0a); end >= 0 && head; end = buffer.indexOf(0x0a)) {
				lines.push(buffer.subarray(0, end).toString('latin1'));
				buffer = buffer.subarray(end + 1);
			}
			while (waiters.length && lines.length) {
				waiters.shift()(lines.shift());
			}
		};
		const onData = chunk => {
			buffer = Buffer.concat([buffer, chunk]);
			if (!head) {
				const end = buffer.indexOf('\r\n\r\n');
				if (end < 0) {
					return;
				}
				head = buffer.subarray(0, end).toString('latin1');
				buffer = buffer.subarray(end + 4);
				const status = Number(head.split(' ')[1]);
				const tunnel = {
					socket, status, head, closed,
					/** 101 이 아닐 때 응답 본문. 연결이 닫힌 뒤 읽는다. */
					body: async () => {
						await closed;
						return buffer.toString('latin1');
					},
					nextLine: (timeoutMs = 3000) => new Promise((done, fail) => {
						const timer = setTimeout(() => fail(new Error('줄이 오지 않음')), timeoutMs);
						waiters.push(line => {
							clearTimeout(timer);
							done(line);
						});
						flush();
					}),
					/** 줄 규약을 멈추고 그 뒤 바이트를 그대로 받는다 (OK 를 보낸 뒤). */
					raw: () => {
						socket.off('data', onData);
						const rest = buffer;
						buffer = Buffer.alloc(0);
						return rest;
					},
					get ended() {
						return ended;
					},
				};
				resolve(tunnel);
			}
			flush();
		};
		socket.on('data', onData);
		socket.on('close', () => ended = true);
		socket.on('error', error => head ? undefined : reject(error));
		socket.on('secureConnect', () => {
			const headers = [`GET ${path} HTTP/1.1`, 'Host: ensemble.local', 'Connection: Upgrade', `Upgrade: ${upgrade}`];
			if (token) {
				headers.push(`Authorization: Bearer ${token}`);
			}
			if (header) {
				headers.push('X-Ensemble: 1');
			}
			socket.write(`${headers.join('\r\n')}\r\n\r\n`);
		});
	});
}

/** 기다리는 동안 오는 PING 은 건너뛰고 다음 줄을 받는다. */
async function nextCommand(tunnel) {
	for (; ;) {
		const line = await tunnel.nextLine();
		if (line !== 'PING') {
			return line;
		}
	}
}

/** 이 PC 의 adb 대신 127.0.0.1:<adb 포트> 에 붙는다. 받은 바이트와 닫힘을 모은다. */
function connectLocal(port) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: '127.0.0.1', port });
		const client = { socket, received: Buffer.alloc(0), closed: false };
		client.done = new Promise(done => socket.on('close', () => {
			client.closed = true;
			done();
		}));
		socket.on('data', chunk => client.received = Buffer.concat([client.received, chunk]));
		socket.on('error', () => { /* 닫힘으로 본다 */ });
		socket.on('connect', () => resolve(client));
		socket.on('error', reject);
	});
}

/** 휴대폰 안의 adbd 대신: 처음 붙으면 인사를 보내고, 받은 것을 "echo:" 를 붙여 되돌려 준다. */
async function openFakeAdbd() {
	const received = [];
	const sockets = new Set();
	const server = net.createServer(socket => {
		sockets.add(socket);
		socket.write('CNXN-adbd');
		socket.on('data', chunk => {
			received.push(chunk.toString('latin1'));
			socket.write(`echo:${chunk.toString('latin1')}`);
		});
		socket.on('error', () => { /* 무시 */ });
		socket.on('close', () => sockets.delete(socket));
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	return {
		port: server.address().port, received, sockets,
		close: () => new Promise(resolve => {
			for (const socket of sockets) {
				socket.destroy();
			}
			server.close(() => resolve());
		}),
	};
}

describe('휴대폰 원격 디버깅 (ADB 터널)', () => {

	let hub;
	let mobile;
	let phone;
	let other;
	let adbPort;
	let adbd;

	before(async () => {
		hub = await openHub();
		mobile = await openMobile(hub);
		phone = await pair(mobile, '시험 휴대폰');
		other = await pair(mobile, '다른 휴대폰');
		adbPort = await freePort();
		adbd = await openFakeAdbd();
	});

	after(async () => {
		await adbd.close();
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const adbStatus = async () => (await mobile.core.getStatus()).adb;

	test('처음에는 꺼져 있고, 꺼져 있으면 403 off 로 거절한다', async () => {
		const status = await adbStatus();
		assert.deepEqual(status, { enabled: false, port: 47830, listening: false, phone: null, active: false });
		const tunnel = await openTunnel(mobile.port, phone.token);
		assert.equal(tunnel.status, 403);
		assert.equal(await tunnel.body(), 'off');
	});

	test('토큰이 없거나 틀리면 401, 다른 주소·Upgrade 값·전용 헤더 없음은 400', async () => {
		await mobile.core.configureAdb({ enabled: true, port: adbPort });
		for (const [token, options, status] of [
			[undefined, {}, 401],
			['x'.repeat(48), {}, 401],
			[phone.token, { path: '/remote/other' }, 400],
			[phone.token, { upgrade: 'websocket' }, 400],
			[phone.token, { header: false }, 400],
		]) {
			const tunnel = await openTunnel(mobile.port, token, options);
			assert.equal(tunnel.status, status, JSON.stringify(options));
			await tunnel.closed;
		}
	});

	test('켜면 127.0.0.1 에서만 듣고, 설정에 남는다', async () => {
		const status = await mobile.core.configureAdb({ enabled: true, port: adbPort });
		assert.equal(status.adb.enabled, true);
		assert.equal(status.adb.listening, true);
		assert.equal(status.adb.port, adbPort);
		assert.equal(status.adb.phone, null);
		const { readFile } = await import('node:fs/promises');
		const saved = JSON.parse(await readFile(join(hub.dir, 'mobile', 'remote.json'), 'utf8'));
		assert.deepEqual(saved.adb, { enabled: true, port: adbPort });
	});

	test('기다리는 터널이 없으면 adb 연결을 바로 닫는다', async () => {
		const client = await connectLocal(adbPort);
		await client.done;
		assert.equal(client.received.length, 0);
	});

	test('PING/PONG 으로 기다리다가, adb 가 붙으면 OPEN → OK 뒤 바이트를 양쪽으로 넘긴다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		assert.equal(tunnel.status, 101);
		assert.match(tunnel.head, /^HTTP\/1\.1 101 Switching Protocols\r\nUpgrade: ensemble-adb\r\nConnection: Upgrade$/);
		await until(async () => (await adbStatus()).phone?.name === '시험 휴대폰', '휴대폰 대기 중으로 보임');
		assert.equal((await adbStatus()).phone.deviceId, phone.deviceId);
		// PING 에 PONG 으로 답하면 조용함 시간(1.5초)이 지나도 열려 있다.
		const started = Date.now();
		while (Date.now() - started < 2000) {
			assert.equal(await tunnel.nextLine(), 'PING');
			tunnel.socket.write('PONG\n');
		}
		assert.equal(tunnel.ended, false);

		const client = await connectLocal(adbPort);
		client.socket.write('host-hello'); // OK 전에 보낸 것은 쌓였다가 먼저 넘어간다.
		assert.equal(await nextCommand(tunnel), 'OPEN');
		assert.equal((await adbStatus()).phone, null, '쓰는 터널은 대기 목록에서 빠진다');

		// 휴대폰: adbd 에 붙고 OK. 같은 덩어리로 보낸 바이트는 adb 쪽으로 간다.
		const early = tunnel.raw();
		assert.equal(early.length, 0);
		const toAdbd = net.connect({ host: '127.0.0.1', port: adbd.port });
		await new Promise(resolve => toAdbd.on('connect', resolve));
		tunnel.socket.write(Buffer.from('OK\nearly-bytes'));
		tunnel.socket.pipe(toAdbd);
		toAdbd.pipe(tunnel.socket);

		await until(() => adbd.received.join('').includes('host-hello'), 'adbd 가 OK 전에 쌓인 바이트를 받음');
		await until(() => client.received.toString('latin1').includes('early-bytes'), 'adb 가 OK 뒤 바이트를 받음');
		await until(() => client.received.toString('latin1').includes('CNXN-adbd'), 'adb 가 adbd 인사를 받음');
		assert.ok(client.received.toString('latin1').startsWith('early-bytes'));
		assert.equal((await adbStatus()).active, true);

		// 큰 바이트도 그대로 오간다.
		const big = Buffer.alloc(200_000, 'z');
		client.socket.write(big);
		await until(() => client.received.toString('latin1').split('z').length - 1 >= big.length, 'adbd 가 되돌린 큰 바이트를 받음', 8000);

		// 휴대폰 쪽 터널이 끝나면 adb 연결도 닫힌다. 마지막에 보낸 바이트는 adb 에 다 닿은 뒤 닫힌다.
		toAdbd.unpipe(tunnel.socket);
		tunnel.socket.end('last-bytes');
		toAdbd.destroy();
		await client.done;
		assert.ok(client.received.toString('latin1').endsWith('last-bytes'));
		await until(async () => !(await adbStatus()).active, '사용 중이 풀림');
	});

	test('휴대폰이 ERR 로 답하면 adb 연결과 터널을 닫는다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		assert.equal(tunnel.status, 101);
		await until(async () => (await adbStatus()).phone, '대기 중');
		const client = await connectLocal(adbPort);
		assert.equal(await nextCommand(tunnel), 'OPEN');
		tunnel.socket.write('ERR adbd 5555 에 못 붙음\n');
		await client.done;
		await tunnel.closed;
		assert.ok(mobile.logs.some(line => line.includes('adbd 5555 에 못 붙음')));
	});

	test('OK 를 기다리는 동안 adb 가 1MB 넘게 보내면 닫는다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		await until(async () => (await adbStatus()).phone, '대기 중');
		const client = await connectLocal(adbPort);
		assert.equal(await nextCommand(tunnel), 'OPEN');
		client.socket.write(Buffer.alloc(1024 * 1024 + 10, 1));
		await client.done;
		await tunnel.closed;
	});

	test('OPEN 에 10초(시험 1초) 안에 답이 없으면 양쪽을 닫는다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		await until(async () => (await adbStatus()).phone, '대기 중');
		const client = await connectLocal(adbPort);
		assert.equal(await nextCommand(tunnel), 'OPEN');
		await client.done;
		await tunnel.closed;
	});

	test('휴대폰이 75초(시험 1.5초) 동안 조용하면 닫는다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		await until(async () => (await adbStatus()).phone, '대기 중');
		await tunnel.closed;
		assert.equal((await adbStatus()).phone, null);
	});

	test('같은 기기가 새 터널을 열면 옛 터널을 닫고, 여러 기기면 가장 최근 것을 쓴다', async () => {
		const first = await openTunnel(mobile.port, phone.token);
		await until(async () => (await adbStatus()).phone, '대기 중');
		const second = await openTunnel(mobile.port, phone.token);
		assert.equal(second.status, 101);
		await first.closed;
		assert.equal(second.ended, false);

		await delay(20);
		const third = await openTunnel(mobile.port, other.token);
		await until(async () => (await adbStatus()).phone?.name === '다른 휴대폰', '가장 최근 기기로 보임');
		const client = await connectLocal(adbPort);
		assert.equal(await nextCommand(third), 'OPEN');
		// 시험 휴대폰은 계속 기다린다.
		assert.equal((await adbStatus()).phone?.name, '시험 휴대폰');
		client.socket.destroy();
		await third.closed;
		second.socket.destroy();
		await second.closed;
	});

	test('기기 연결을 끊으면 그 기기의 터널도 닫는다', async () => {
		const extra = await pair(mobile, '끊을 휴대폰');
		const tunnel = await openTunnel(mobile.port, extra.token);
		assert.equal(tunnel.status, 101);
		await mobile.core.revokeDevice(extra.deviceId);
		await tunnel.closed;
	});

	test('포트를 다른 프로그램이 쓰면 오류를 알리고 듣지 않는다', async () => {
		const blocker = net.createServer();
		const busyPort = await freePort();
		await new Promise(resolve => blocker.listen(busyPort, '127.0.0.1', resolve));
		try {
			const status = await mobile.core.configureAdb({ enabled: true, port: busyPort });
			assert.equal(status.adb.listening, false);
			assert.match(status.adb.lastError, /이미 다른 프로그램이 쓰고/);
		} finally {
			await new Promise(resolve => blocker.close(resolve));
		}
		const status = await mobile.core.configureAdb({ enabled: true, port: adbPort });
		assert.equal(status.adb.listening, true);
		assert.equal(status.adb.lastError, undefined);
	});

	test('끄면 로컬 포트와 모든 터널을 닫는다', async () => {
		const tunnel = await openTunnel(mobile.port, phone.token);
		await until(async () => (await adbStatus()).phone, '대기 중');
		const status = await mobile.core.configureAdb({ enabled: false });
		assert.equal(status.adb.enabled, false);
		assert.equal(status.adb.listening, false);
		assert.equal(status.adb.phone, null);
		await tunnel.closed;
		await assert.rejects(connectLocal(adbPort));
	});

	test('잘못된 포트는 거절한다', async () => {
		await assert.rejects(mobile.core.configureAdb({ enabled: true, port: 80 }), /1024~65535/);
		await assert.rejects(mobile.core.configureAdb({ enabled: true, port: mobile.port }), /같은 포트/);
		await mobile.core.configureAdb({ enabled: true, port: adbPort });
		await assert.rejects(mobile.core.setPort(adbPort), /같은 포트/);
	});
});
