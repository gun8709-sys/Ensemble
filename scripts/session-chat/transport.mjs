// 세션 버스 공용 전송 계층.
// 데몬(bus-daemon.mjs), MCP 서버(server.mjs), 제어 도구(busctl.mjs)가 함께 쓴다.
//
// 전송 방식: 로컬 파이프(Windows 명명된 파이프 / 그 외 유닉스 소켓) 위에서
// 한 줄에 JSON 하나씩 주고받는다.
//   요청   {"id": 1, "op": "find", ...매개변수}
//   응답   {"id": 1, "ok": true, "result": {...}}  또는  {"id": 1, "ok": false, "error": {"code", "message"}}
//   푸시   {"event": "message" | "sessions" | "traffic", ...}

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

export const PROTOCOL_VERSION = 1;

const MAX_LINE_BYTES = 8 * 1024 * 1024;

/**
 * 버스 상태 디렉터리. 같은 사용자가 같은 디렉터리를 쓰면 같은 버스에 붙는다.
 * SESSION_CHAT_STATE_DIR 로 바꿀 수 있다.
 */
export function resolveStateDir(env = process.env) {
	const explicit = env.SESSION_CHAT_STATE_DIR;
	if (explicit && explicit.trim()) {
		return path.resolve(explicit.trim());
	}
	if (process.platform === 'win32') {
		const base = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
		return path.join(base, 'SessionChat');
	}
	const base = env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
	return path.join(base, 'session-chat');
}

/** 상태 디렉터리에서 파이프 이름을 만든다. (사용자 이름 + 디렉터리 경로의 해시) */
export function resolveEndpoint(stateDir) {
	if (process.platform === 'win32') {
		const user = os.userInfo().username;
		const key = crypto.createHash('sha1')
			.update(`${user}|${path.resolve(stateDir).toLowerCase()}`)
			.digest('hex')
			.slice(0, 16);
		return `\\\\.\\pipe\\session-chat-${key}`;
	}
	return path.join(stateDir, 'bus.sock');
}

export function encode(message) {
	return JSON.stringify(message) + '\n';
}

/** 소켓에서 줄 단위 JSON을 읽어 콜백으로 넘긴다. */
export function attachLineReader(socket, onMessage, onBadLine) {
	let buffer = '';
	socket.setEncoding('utf8');
	socket.on('data', chunk => {
		buffer += chunk;
		if (buffer.length > MAX_LINE_BYTES && buffer.indexOf('\n') < 0) {
			buffer = '';
			onBadLine?.('', new Error('한 줄이 너무 깁니다'));
			socket.destroy();
			return;
		}
		let index;
		while ((index = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			if (!line) {
				continue;
			}
			let message;
			try {
				message = JSON.parse(line);
			} catch (error) {
				onBadLine?.(line, error);
				continue;
			}
			onMessage(message);
		}
	});
}

export class BusRequestError extends Error {
	constructor(code, message, data) {
		super(message);
		this.name = 'BusRequestError';
		this.code = code;
		this.data = data;
	}
}

function delay(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function connectOnce(endpoint) {
	return new Promise((resolve, reject) => {
		const socket = net.connect(endpoint);
		const onError = error => {
			socket.destroy();
			reject(error);
		};
		socket.once('error', onError);
		socket.once('connect', () => {
			socket.off('error', onError);
			resolve(socket);
		});
	});
}

/** 데몬을 분리된 백그라운드 프로세스로 띄운다. */
export function spawnDaemon({ stateDir, nodePath = process.execPath, daemonScript, env = process.env } = {}) {
	const script = daemonScript ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'bus-daemon.mjs');
	const child = spawn(nodePath, [script], {
		detached: true,
		stdio: 'ignore',
		windowsHide: true,
		env: { ...env, SESSION_CHAT_STATE_DIR: stateDir },
	});
	child.unref();
	return child.pid;
}

/**
 * 버스 클라이언트.
 * - connect(): 데몬에 붙는다. 데몬이 없고 autoStart 이면 데몬을 띄운 뒤 붙는다.
 * - request(op, params): 요청 하나를 보내고 결과를 받는다.
 * - 'event' 이벤트: 데몬이 푸시한 메시지. 'close' 이벤트: 연결이 끊김.
 */
export class BusClient extends EventEmitter {
	constructor(options = {}) {
		super();
		this.stateDir = path.resolve(options.stateDir ?? resolveStateDir());
		this.endpoint = options.endpoint ?? resolveEndpoint(this.stateDir);
		this.autoStart = options.autoStart ?? true;
		this.clientKind = options.clientKind ?? 'cli';
		this.nodePath = options.nodePath ?? process.execPath;
		this.daemonScript = options.daemonScript;
		this.connectTimeoutMs = options.connectTimeoutMs ?? 8000;
		this.socket = undefined;
		this.nextId = 1;
		this.pendingRequests = new Map();
		this.daemonInfo = undefined;
	}

	get connected() {
		return !!this.socket && !this.socket.destroyed;
	}

	async connect() {
		if (this.connected) {
			return this.daemonInfo;
		}
		const deadline = Date.now() + this.connectTimeoutMs;
		let spawned = false;
		let lastError;
		for (; ;) {
			try {
				this.socket = await connectOnce(this.endpoint);
				break;
			} catch (error) {
				lastError = error;
				const missing = error.code === 'ENOENT' || error.code === 'ECONNREFUSED';
				if (!missing && error.code !== 'EPIPE' && error.code !== 'EBUSY') {
					throw error;
				}
				if (!this.autoStart && !spawned) {
					throw new BusRequestError('not_running', '세션 버스가 실행 중이 아닙니다.');
				}
				if (!spawned) {
					fs.mkdirSync(this.stateDir, { recursive: true });
					spawnDaemon({ stateDir: this.stateDir, nodePath: this.nodePath, daemonScript: this.daemonScript });
					spawned = true;
				}
				if (Date.now() > deadline) {
					throw new BusRequestError('timeout', `세션 버스에 연결하지 못했습니다: ${lastError?.message ?? '시간 초과'}`);
				}
				await delay(150);
			}
		}

		const socket = this.socket;
		attachLineReader(socket, message => this.onMessage(message), () => { /* 깨진 줄은 무시 */ });
		socket.on('error', () => { /* close 에서 정리 */ });
		socket.on('close', () => {
			if (this.socket === socket) {
				this.socket = undefined;
			}
			for (const { reject, timer } of this.pendingRequests.values()) {
				clearTimeout(timer);
				reject(new BusRequestError('closed', '세션 버스 연결이 끊겼습니다.'));
			}
			this.pendingRequests.clear();
			this.emit('close');
		});

		this.daemonInfo = await this.request('hello', { client: this.clientKind, pid: process.pid, protocol: PROTOCOL_VERSION });
		return this.daemonInfo;
	}

	onMessage(message) {
		if (message && typeof message.event === 'string') {
			this.emit('event', message);
			return;
		}
		const entry = this.pendingRequests.get(message?.id);
		if (!entry) {
			return;
		}
		this.pendingRequests.delete(message.id);
		clearTimeout(entry.timer);
		if (message.ok) {
			entry.resolve(message.result);
		} else {
			entry.reject(new BusRequestError(message.error?.code ?? 'error', message.error?.message ?? '알 수 없는 오류', message.error?.data));
		}
	}

	request(op, params = {}, timeoutMs = 10000) {
		if (!this.connected) {
			return Promise.reject(new BusRequestError('closed', '세션 버스에 연결되어 있지 않습니다.'));
		}
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingRequests.delete(id);
				reject(new BusRequestError('timeout', `세션 버스 응답이 없습니다 (${op}).`));
			}, timeoutMs);
			this.pendingRequests.set(id, { resolve, reject, timer });
			this.socket.write(encode({ ...params, id, op }));
		});
	}

	close() {
		this.socket?.end();
		this.socket?.destroy();
		this.socket = undefined;
	}
}
