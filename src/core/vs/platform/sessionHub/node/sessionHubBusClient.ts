/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import { connect, Socket } from 'net';
import { homedir, userInfo } from 'os';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join, resolve } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';

// 세션 버스(session-chat-mcp/bus-daemon.mjs) 클라이언트.
// 전송 규약은 session-chat-mcp/transport.mjs 와 같다: 로컬 파이프 위에 한 줄당 JSON 하나.

export interface IBusMessage {
	readonly id: string;
	readonly ts: number;
	readonly from: { readonly id: string; readonly name: string; readonly kind: string };
	readonly to: string;
	readonly toName: string;
	readonly text: string;
	readonly replyTo: string | null;
	/** 버스 공지가 보낸 메시지면 { notice: 공지 ID, version }. */
	readonly meta?: Record<string, unknown>;
}

export interface IBusSessionInfo {
	readonly id: string;
	readonly name: string;
	readonly kind: string;
	readonly cwd: string;
	readonly state: string;
	readonly online: boolean;
	readonly owned: boolean;
	/** 세션이 스스로 남긴 정보. work_status 도구는 meta.work 에 지금 하는 일을 남긴다. */
	readonly meta?: Record<string, unknown>;
}

export function resolveBusStateDir(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env['SESSION_CHAT_STATE_DIR']?.trim();
	if (explicit) {
		return resolve(explicit);
	}
	if (isWindows) {
		return join(env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local'), 'SessionChat');
	}
	return join(env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state'), 'session-chat');
}

export function resolveBusEndpoint(stateDir: string): string {
	if (isWindows) {
		const key = createHash('sha1').update(`${userInfo().username}|${resolve(stateDir).toLowerCase()}`).digest('hex').slice(0, 16);
		return `\\\\.\\pipe\\session-chat-${key}`;
	}
	return join(stateDir, 'bus.sock');
}

interface IPendingRequest {
	resolve(value: unknown): void;
	reject(error: Error): void;
	timer: ReturnType<typeof setTimeout>;
}

export class SessionHubBusClient extends Disposable {

	private readonly _onDidReceiveMessage = this._register(new Emitter<IBusMessage>());
	readonly onDidReceiveMessage: Event<IBusMessage> = this._onDidReceiveMessage.event;

	private readonly _onDidChangeSessions = this._register(new Emitter<IBusSessionInfo[]>());
	readonly onDidChangeSessions: Event<IBusSessionInfo[]> = this._onDidChangeSessions.event;

	private readonly _onDidClose = this._register(new Emitter<void>());
	readonly onDidClose: Event<void> = this._onDidClose.event;

	private socket: Socket | undefined;
	private nextId = 1;
	private readonly pending = new Map<number, IPendingRequest>();
	readonly endpoint: string;

	constructor(readonly stateDir: string) {
		super();
		this.endpoint = resolveBusEndpoint(stateDir);
	}

	get connected(): boolean {
		return !!this.socket && !this.socket.destroyed;
	}

	private connectOnce(): Promise<Socket> {
		return new Promise<Socket>((resolveSocket, reject) => {
			const socket = connect(this.endpoint);
			const onError = (error: Error) => {
				socket.destroy();
				reject(error);
			};
			socket.once('error', onError);
			socket.once('connect', () => {
				socket.off('error', onError);
				resolveSocket(socket);
			});
		});
	}

	/**
	 * 버스에 붙는다. 데몬이 없고 daemon 정보가 있으면 데몬을 띄운 뒤 붙는다.
	 */
	async connect(daemon?: { readonly nodePath: string; readonly script: string; readonly asElectronNode: boolean }): Promise<void> {
		if (this.connected) {
			return;
		}
		const deadline = Date.now() + 8000;
		let spawned = false;
		let socket: Socket | undefined;
		while (!socket) {
			try {
				socket = await this.connectOnce();
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (code !== 'ENOENT' && code !== 'ECONNREFUSED' && code !== 'EBUSY') {
					throw error;
				}
				if (!daemon) {
					throw new Error('세션 버스가 실행 중이 아닙니다.');
				}
				if (!spawned) {
					await fs.promises.mkdir(this.stateDir, { recursive: true });
					const env: NodeJS.ProcessEnv = { ...process.env, SESSION_CHAT_STATE_DIR: this.stateDir };
					if (daemon.asElectronNode) {
						env['ELECTRON_RUN_AS_NODE'] = '1';
					}
					const child = spawn(daemon.nodePath, [daemon.script], { detached: true, stdio: 'ignore', windowsHide: true, env });
					child.on('error', () => { /* 연결 재시도에서 드러난다 */ });
					child.unref();
					spawned = true;
				}
				if (Date.now() > deadline) {
					throw new Error(`세션 버스에 연결하지 못했습니다: ${(error as Error).message}`);
				}
				await new Promise(done => setTimeout(done, 150));
			}
		}

		this.socket = socket;
		let buffer = '';
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string) => {
			buffer += chunk;
			let index: number;
			while ((index = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, index).trim();
				buffer = buffer.slice(index + 1);
				if (line) {
					this.onLine(line);
				}
			}
		});
		socket.on('error', () => { /* close 에서 정리한다 */ });
		socket.on('close', () => {
			if (this.socket === socket) {
				this.socket = undefined;
			}
			for (const request of this.pending.values()) {
				clearTimeout(request.timer);
				request.reject(new Error('세션 버스 연결이 끊겼습니다.'));
			}
			this.pending.clear();
			this._onDidClose.fire();
		});

		await this.request('hello', { client: 'ensemble', pid: process.pid });
	}

	private onLine(line: string): void {
		let message: { id?: number; ok?: boolean; result?: unknown; error?: { message?: string }; event?: string; message?: IBusMessage; sessions?: IBusSessionInfo[] };
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (message.event === 'message' && message.message) {
			this._onDidReceiveMessage.fire(message.message);
			return;
		}
		if (message.event === 'sessions' && message.sessions) {
			this._onDidChangeSessions.fire(message.sessions);
			return;
		}
		if (typeof message.id !== 'number') {
			return;
		}
		const request = this.pending.get(message.id);
		if (!request) {
			return;
		}
		this.pending.delete(message.id);
		clearTimeout(request.timer);
		if (message.ok) {
			request.resolve(message.result);
		} else {
			request.reject(new Error(message.error?.message ?? '세션 버스 요청이 실패했습니다.'));
		}
	}

	request<T = unknown>(op: string, params: Record<string, unknown> = {}): Promise<T> {
		const socket = this.socket;
		if (!socket || socket.destroyed) {
			return Promise.reject(new Error('세션 버스에 연결되어 있지 않습니다.'));
		}
		const id = this.nextId++;
		return new Promise<T>((resolveRequest, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`세션 버스 응답이 없습니다 (${op}).`));
			}, 10000);
			this.pending.set(id, { resolve: value => resolveRequest(value as T), reject, timer });
			socket.write(JSON.stringify({ ...params, id, op }) + '\n');
		});
	}

	close(): void {
		this.socket?.destroy();
		this.socket = undefined;
	}

	override dispose(): void {
		this.close();
		super.dispose();
	}
}
