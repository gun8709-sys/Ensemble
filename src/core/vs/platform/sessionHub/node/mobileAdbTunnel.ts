/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as net from 'net';
import type { Duplex } from 'stream';
import type { IMobileAdbStatus } from '../common/mobileConnect.js';

// 휴대폰 원격 디버깅(ADB 터널).
// 휴대폰은 앙상블 연결(같은 Wi-Fi·Tailscale·NAS 중계)로 PC 에 터널을 하나 열어 두고 기다린다 (GET /remote/adb, Upgrade: ensemble-adb).
// 이 PC 의 adb 가 127.0.0.1:<port> 에 붙으면 기다리던 터널에 OPEN 을 보내고, 휴대폰이 자기 adbd(adb tcpip)에 붙어 OK 로 답하면
// 그때부터 터널은 adb 와 휴대폰 adbd 사이의 바이트를 그대로 넘긴다. 휴대폰은 다음 adb 연결을 위해 새 터널을 스스로 연다.
//
// 기다리는 동안의 규약 (줄 단위 ASCII, 줄 끝 \n):
//   PC → 휴대폰: PING (30초마다), OPEN (adb 가 붙음)
//   휴대폰 → PC: PONG, OK, ERR <까닭>
// 휴대폰에서 75초 동안 아무 줄도 오지 않으면 닫는다. OPEN 뒤 10초 안에 OK·ERR 이 없어도 닫는다.

export interface IAdbTunnelTimings {
	readonly pingMs: number;
	readonly idleMs: number;
	readonly openMs: number;
}

export const ADB_TUNNEL_TIMINGS: IAdbTunnelTimings = { pingMs: 30_000, idleMs: 75_000, openMs: 10_000 };

/** OK 를 기다리는 동안 adb 가 보낸 바이트를 쌓아 두는 한도. 넘으면 닫는다. */
const PENDING_LIMIT = 1024 * 1024;
/** 한쪽이 끝난 뒤 남은 바이트를 마저 보내도록 기다리는 시간. */
const FLUSH_MS = 5_000;
/** 휴대폰이 보내는 한 줄의 한도. 넘으면 규약을 어긴 것으로 보고 닫는다. */
const LINE_LIMIT = 1024;

export interface IAdbTunnelOptions {
	readonly log: (message: string) => void;
	readonly onChanged: () => void;
	readonly timings?: Partial<IAdbTunnelTimings>;
}

type StreamState = 'waiting' | 'opening' | 'active';

interface IAdbStream {
	readonly socket: Duplex;
	readonly deviceId: string;
	readonly name: string;
	readonly since: number;
	state: StreamState;
	closed: boolean;
	/** 아직 줄로 끊지 못한 휴대폰 바이트. */
	line: Buffer;
	pingTimer?: ReturnType<typeof setInterval>;
	idleTimer?: ReturnType<typeof setTimeout>;
	openTimer?: ReturnType<typeof setTimeout>;
	local?: net.Socket;
	pending: Buffer[];
	pendingSize: number;
}

export class MobileAdbTunnel {

	private readonly timings: IAdbTunnelTimings;
	private enabled = false;
	private port = 0;
	private server: net.Server | undefined;
	private listening = false;
	private lastError: string | undefined;
	/** 기기마다 기다리는 터널 하나. */
	private readonly waiting = new Map<string, IAdbStream>();
	/** OPEN 을 보냈거나 adb 바이트를 넘기는 중인 터널. */
	private readonly busy = new Set<IAdbStream>();

	constructor(private readonly options: IAdbTunnelOptions) {
		this.timings = { ...ADB_TUNNEL_TIMINGS, ...options.timings };
	}

	get isEnabled(): boolean {
		return this.enabled;
	}

	status(port: number): IMobileAdbStatus {
		let phone: IMobileAdbStatus['phone'] = null;
		for (const stream of this.waiting.values()) {
			if (!phone || stream.since > phone.since) {
				phone = { deviceId: stream.deviceId, name: stream.name, since: stream.since };
			}
		}
		const active = [...this.busy].some(stream => stream.state === 'active');
		return { enabled: this.enabled, port, listening: this.listening, phone, active, ...(this.lastError ? { lastError: this.lastError } : {}) };
	}

	/** 켜고 끄거나 포트를 바꾼다. 켰으면 로컬 포트가 열리거나 실패할 때까지 기다린다. */
	async configure(enabled: boolean, port: number): Promise<void> {
		if (enabled === this.enabled && port === this.port && (!enabled || this.server)) {
			return;
		}
		const portChanged = port !== this.port;
		this.enabled = enabled;
		this.port = port;
		if (!enabled) {
			this.lastError = undefined;
			this.stop();
			this.options.onChanged();
			return;
		}
		if (portChanged || !this.server) {
			this.closeServer();
			await this.listen();
		}
		this.options.onChanged();
	}

	private listen(): Promise<void> {
		const port = this.port;
		const server = net.createServer(socket => this.accept(socket));
		this.server = server;
		this.lastError = undefined;
		return new Promise(resolve => {
			server.once('listening', () => {
				if (this.server === server) {
					this.listening = true;
					this.lastError = undefined;
				}
				resolve();
			});
			server.on('error', error => {
				if (this.server === server) {
					this.listening = false;
					const code = (error as NodeJS.ErrnoException).code;
					this.lastError = code === 'EADDRINUSE'
						? `${port}번 포트를 이미 다른 프로그램이 쓰고 있습니다. 포트를 바꾸거나 그 프로그램을 끄고 다시 켜세요.`
						: `${port}번 포트를 열지 못했습니다: ${error.message}`;
					this.options.log(`휴대폰 원격 디버깅: ${this.lastError}`);
					this.server = undefined;
					server.close();
					this.options.onChanged();
				}
				resolve();
			});
			server.listen(port, '127.0.0.1');
		});
	}

	private closeServer(): void {
		const server = this.server;
		this.server = undefined;
		this.listening = false;
		server?.close();
	}

	/** 로컬 포트를 닫고 모든 터널을 닫는다. */
	stop(): void {
		this.closeServer();
		this.closeStreams();
	}

	/** 모든 터널을 닫는다 (휴대폰 연결 서버를 닫을 때). */
	closeStreams(deviceId?: string): void {
		for (const stream of [...this.waiting.values(), ...this.busy]) {
			if (!deviceId || stream.deviceId === deviceId) {
				this.close(stream);
			}
		}
	}

	dispose(): void {
		this.enabled = false;
		this.stop();
	}

	// ---- 휴대폰 쪽 터널 ----

	/** 인증을 마친 휴대폰의 업그레이드 연결을 기다리는 터널로 받는다. 101 응답은 이미 보냈다. */
	attach(socket: Duplex, deviceId: string, name: string, head: Buffer): void {
		const stream: IAdbStream = { socket, deviceId, name, since: Date.now(), state: 'waiting', closed: false, line: Buffer.alloc(0), pending: [], pendingSize: 0 };
		(socket as net.Socket).setNoDelay?.(true);
		(socket as net.Socket).setTimeout?.(0);
		// 사용 중에는 PING 이 없으므로, 휴대폰 망이 조용히 끊긴 것을 TCP keepalive 로 알아챈다 (직접 연결일 때).
		(socket as net.Socket).setKeepAlive?.(true, 30_000);
		// 같은 기기가 새 터널을 열면 옛 터널은 닫는다 (휴대폰이 다시 붙은 것).
		const old = this.waiting.get(deviceId);
		if (old) {
			this.close(old);
		}
		this.waiting.set(deviceId, stream);
		const onData = (chunk: Buffer) => this.phoneData(stream, chunk);
		socket.on('data', onData);
		socket.on('error', () => this.close(stream));
		socket.on('close', () => this.close(stream, true));
		socket.on('end', () => this.close(stream, true));
		stream.pingTimer = setInterval(() => {
			if (stream.state === 'waiting') {
				socket.write('PING\n');
			}
		}, this.timings.pingMs);
		this.touch(stream);
		this.options.onChanged();
		if (head.length) {
			onData(head);
		}
	}

	/** 휴대폰에서 줄이 오면 75초 시계를 다시 잰다. */
	private touch(stream: IAdbStream): void {
		clearTimeout(stream.idleTimer);
		stream.idleTimer = setTimeout(() => {
			this.options.log(`휴대폰 원격 디버깅: ${stream.name} 의 터널이 ${Math.round(this.timings.idleMs / 1000)}초 동안 조용해 닫습니다.`);
			this.close(stream);
		}, this.timings.idleMs);
	}

	private phoneData(stream: IAdbStream, chunk: Buffer): void {
		if (stream.closed || stream.state === 'active') {
			return;
		}
		let data = stream.line.length ? Buffer.concat([stream.line, chunk]) : chunk;
		for (let end = data.indexOf(0x0a); end >= 0; end = data.indexOf(0x0a)) {
			const line = data.subarray(0, end).toString('utf8').replace(/\r$/, '');
			data = data.subarray(end + 1);
			// OK 면 그 뒤에 같은 덩어리로 온 바이트는 phoneLine 이 adb 쪽으로 넘긴다. 닫혔거나 넘기기 시작했으면 더 읽지 않는다.
			if (!this.phoneLine(stream, line, data)) {
				return;
			}
		}
		if (data.length > LINE_LIMIT) {
			this.options.log(`휴대폰 원격 디버깅: ${stream.name} 이(가) 규약에 없는 긴 자료를 보내 닫습니다.`);
			this.close(stream);
			return;
		}
		stream.line = Buffer.from(data);
	}

	/**
	 * 휴대폰이 보낸 한 줄. rest: 이 줄 뒤에 같은 덩어리로 온 바이트 (OK 뒤라면 adb 쪽 자료).
	 * 줄을 계속 읽어도 되면 참, 터널이 닫혔거나 바이트를 넘기기 시작했으면 거짓.
	 */
	private phoneLine(stream: IAdbStream, line: string, rest: Buffer): boolean {
		if (stream.state === 'waiting') {
			// PONG 이든 무엇이든 휴대폰이 살아 있다는 뜻이다.
			this.touch(stream);
			return true;
		}
		// opening: OPEN 에 대한 답
		if (line === 'OK') {
			this.activate(stream, rest);
			return false;
		}
		if (line === 'PONG') {
			return true;
		}
		const reason = line.startsWith('ERR') ? line.slice(3).trim() : `알 수 없는 답 ${line.slice(0, 40)}`;
		this.options.log(`휴대폰 원격 디버깅: 휴대폰이 adbd 에 붙지 못했습니다${reason ? ` (${reason})` : ''}.`);
		this.close(stream);
		return false;
	}

	private activate(stream: IAdbStream, rest: Buffer): void {
		const local = stream.local;
		if (!local) {
			this.close(stream);
			return;
		}
		clearTimeout(stream.openTimer);
		stream.state = 'active';
		stream.line = Buffer.alloc(0);
		const { socket } = stream;
		socket.removeAllListeners('data');
		local.removeAllListeners('data');
		if (stream.pending.length) {
			socket.write(Buffer.concat(stream.pending));
		}
		stream.pending = [];
		stream.pendingSize = 0;
		if (rest.length) {
			local.write(rest);
		}
		socket.pipe(local);
		local.pipe(socket);
		this.options.onChanged();
	}

	// ---- 이 PC 의 adb 쪽 ----

	private accept(local: net.Socket): void {
		let stream: IAdbStream | undefined;
		for (const candidate of this.waiting.values()) {
			if (!stream || candidate.since > stream.since) {
				stream = candidate;
			}
		}
		if (!stream || !this.enabled) {
			local.destroy();
			return;
		}
		local.setNoDelay(true);
		this.waiting.delete(stream.deviceId);
		this.busy.add(stream);
		stream.state = 'opening';
		stream.local = local;
		clearInterval(stream.pingTimer);
		clearTimeout(stream.idleTimer);
		const opened = stream;
		local.on('data', (chunk: Buffer) => {
			if (opened.state !== 'opening') {
				return;
			}
			opened.pendingSize += chunk.length;
			if (opened.pendingSize > PENDING_LIMIT) {
				this.close(opened);
				return;
			}
			opened.pending.push(chunk);
		});
		local.on('error', () => this.close(opened));
		local.on('close', () => this.close(opened, true));
		local.on('end', () => this.close(opened, true));
		stream.openTimer = setTimeout(() => {
			this.options.log(`휴대폰 원격 디버깅: ${opened.name} 이(가) ${Math.round(this.timings.openMs / 1000)}초 안에 답하지 않아 닫습니다.`);
			this.close(opened);
		}, this.timings.openMs);
		stream.socket.write('OPEN\n');
		this.options.onChanged();
	}

	/**
	 * 한쪽이 닫히면 다른 쪽도 닫는다.
	 * graceful: 바이트를 넘기던 중 한쪽이 정상으로 끝났다. 이미 넘긴 바이트가 마저 가도록 양쪽에 끝을 알리고, 늦어지면 끊는다.
	 */
	private close(stream: IAdbStream, graceful = false): void {
		if (stream.closed) {
			return;
		}
		stream.closed = true;
		clearInterval(stream.pingTimer);
		clearTimeout(stream.idleTimer);
		clearTimeout(stream.openTimer);
		stream.pending = [];
		if (graceful && stream.state === 'active') {
			for (const side of [stream.socket, stream.local]) {
				side?.end();
				setTimeout(() => side?.destroy(), FLUSH_MS).unref?.();
			}
		} else {
			stream.socket.destroy();
			stream.local?.destroy();
		}
		if (this.waiting.get(stream.deviceId) === stream) {
			this.waiting.delete(stream.deviceId);
		}
		this.busy.delete(stream);
		this.options.onChanged();
	}
}
