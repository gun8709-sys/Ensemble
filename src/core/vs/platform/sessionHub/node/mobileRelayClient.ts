/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as net from 'net';
import { IMobileWakeInfo, RELAY_DEFAULT_PORT } from '../common/mobileConnect.js';

// NAS 중계 연결 (PC 쪽). PC 는 중계로 나가는 연결만 연다. 중계가 "OPEN <id>" 를 보내면 데이터 연결을 하나 더 열어
// 이 PC 의 모바일 서버(127.0.0.1:포트, 인증서 지문이 고정된 HTTPS)와 이어 준다. 중계는 TLS 암호문만 넘긴다.
//
//   PC 제어:   ENS1 CTRL <pcId> <ts> <nonce> <mac>           mac = HMAC(secret, "ctrl|pcId|ts|nonce")
//              중계 응답 "OK <HMAC(secret, "ok|pcId|nonce")>" 으로 진짜 중계인지 확인한다.
//   PC 데이터: ENS1 DATA <pcId> <connId> <ts> <nonce> <mac>  mac = HMAC(secret, "data|pcId|connId|ts|nonce")
//   제어 연결 위에서 PC→중계 "ALLOW id,id", "PING", "WAKE <mac> <브로드캐스트>", 중계→PC "OPEN <connId>", "PONG".

export interface IRelaySettings {
	readonly host: string;
	readonly lanHost: string;
	readonly port: number;
	readonly secret: string;
	readonly previousSecret: string | undefined;
	readonly enabled: boolean;
}

export interface IMobileRelayHost {
	getSettings(): IRelaySettings;
	/** 모바일 서버가 열려 있으면 그 포트. */
	getLocalPort(): number | undefined;
	/** 중계를 통과해도 되는 기기 ID 들 (페어링 출입권 포함). */
	getAllowed(): string[];
	/** 새 비밀키로 등록을 마쳤다. 옛 비밀키는 지워도 된다. */
	onRegistered(): void;
	onStateChanged(): void;
	log(message: string): void;
}

const MAX_OPEN = 32;
const IDLE_MS = 10 * 60 * 1000;
const ARM_WINDOW_MS = 10 * 60 * 1000;
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

export function relayHmac(key: string | Buffer, message: string | Buffer): string {
	return crypto.createHmac('sha256', key).update(message).digest('hex');
}

/** 휴대폰 한 대 전용 키. 중계 비밀키는 휴대폰에 주지 않는다. */
export function deviceKey(secret: string, pc: string, device: string): string {
	return relayHmac(secret, `device|${pc}|${device}`);
}

/** 중계에서 쓰는 이 PC 의 ID. 비밀키에서 만들어, 같은 중계를 쓰는 다른 PC 가 이 ID 를 차지할 수 없다. */
export function relayId(secret: string): string {
	return relayHmac(secret, 'relay-id').slice(0, 32);
}

export function relayUsable(settings: IRelaySettings): boolean {
	return settings.enabled && !!settings.host.trim() && settings.secret.length >= 32;
}

function sha(...parts: (Buffer | string)[]): Buffer {
	const hash = crypto.createHash('sha256');
	for (const part of parts) {
		hash.update(part);
	}
	return hash.digest();
}

/** 등록용 봉인: 일회용 공유키에서 감출 키·확인 키를 만들고, 비밀키(16진수 64자)를 감춘 뒤 두 공개키와 함께 서명한다. */
export function registrationSeal(shared: Buffer, pcPublic: Buffer, relayPublic: Buffer, secret: string): { ct: string; tag: string } {
	const plain = Buffer.from(secret, 'utf8');
	if (plain.length !== 64) {
		throw new Error('비밀키 길이 오류');
	}
	const enc = sha(shared, 'ens-reg-enc');
	const macKey = sha(shared, 'ens-reg-mac');
	const pad = Buffer.concat([sha(enc, Buffer.from([0])), sha(enc, Buffer.from([1]))]);
	const ct = Buffer.from(plain.map((byte, index) => byte ^ pad[index]));
	const tag = relayHmac(macKey, Buffer.concat([pcPublic, relayPublic, ct]));
	return { ct: ct.toString('hex'), tag };
}

/** IPv4 주소와 접두 길이로 브로드캐스트 주소를 구한다. */
export function broadcastAddress(ip: string, prefix: number): string {
	const value = ip.split('.').reduce((sum, part) => ((sum << 8) | Number(part)) >>> 0, 0);
	const mask = prefix <= 0 ? 0 : (0xffffffff << (32 - Math.min(prefix, 32))) >>> 0;
	const broadcast = (value | (~mask >>> 0)) >>> 0;
	return [24, 16, 8, 0].map(shift => (broadcast >>> shift) & 0xff).join('.');
}

function nonce(): string {
	return crypto.randomBytes(16).toString('hex');
}

function seconds(): number {
	return Math.floor(Date.now() / 1000);
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function connect(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host, port });
		const fail = (message: string) => {
			socket.destroy();
			reject(new Error(`NAS 중계에 연결하지 못했습니다(${host}:${port}): ${message}`));
		};
		const timer = setTimeout(() => fail('시간 초과'), timeoutMs);
		socket.once('connect', () => {
			clearTimeout(timer);
			socket.removeAllListeners('error');
			socket.setNoDelay(true);
			resolve(socket);
		});
		socket.once('error', error => {
			clearTimeout(timer);
			fail(error.message);
		});
	});
}

/** 소켓에서 한 줄씩 꺼내 읽는다. */
class LineReader {
	private buffer = Buffer.alloc(0);
	private readonly lines: string[] = [];
	private waiter: ((line: string | undefined) => void) | undefined;
	private ended = false;

	constructor(socket: net.Socket) {
		socket.on('data', chunk => {
			this.buffer = Buffer.concat([this.buffer, chunk]);
			for (let at = this.buffer.indexOf(10); at >= 0; at = this.buffer.indexOf(10)) {
				this.lines.push(this.buffer.subarray(0, at).toString('utf8').trim());
				this.buffer = this.buffer.subarray(at + 1);
			}
			if (this.buffer.length > 4096) {
				socket.destroy(); // 줄바꿈 없이 길게 보내는 상대는 중계가 아니다.
			}
			this.flush();
		});
		const end = () => {
			this.ended = true;
			this.flush();
		};
		socket.on('close', end);
		socket.on('error', end);
	}

	private flush(): void {
		if (this.waiter && (this.lines.length || this.ended)) {
			const waiter = this.waiter;
			this.waiter = undefined;
			waiter(this.lines.shift());
		}
	}

	/** 다음 줄. 시간 안에 오지 않으면 '' 를, 연결이 끝났으면 undefined 를 돌려준다. */
	next(timeoutMs: number): Promise<string | undefined> {
		if (this.lines.length) {
			return Promise.resolve(this.lines.shift());
		}
		if (this.ended) {
			return Promise.resolve(undefined);
		}
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				this.waiter = undefined;
				resolve('');
			}, timeoutMs);
			this.waiter = line => {
				clearTimeout(timer);
				resolve(line);
			};
		});
	}
}

/**
 * 이 IP 를 쓰는 랜카드의 주소·브로드캐스트 주소와, 켜기에 필요한 Windows 설정을 읽는다 (읽기만 하고 바꾸지 않는다).
 * 휴대폰이 "PC 켜기"를 누르면 중계가 이 주소로 매직 패킷을 보낸다.
 */
function readWakeInfo(ip: string): Promise<IMobileWakeInfo | undefined> {
	if (process.platform !== 'win32' || !net.isIPv4(ip)) {
		return Promise.resolve(undefined);
	}
	// ip 는 소켓이 알려 준 IPv4 주소라 따옴표를 깰 수 없다.
	const script = `$ErrorActionPreference='SilentlyContinue'; $a=Get-NetIPAddress -IPAddress '${ip}' | Select-Object -First 1; if(!$a){exit 1}; $n=Get-NetAdapter -InterfaceIndex $a.InterfaceIndex; $m=(Get-NetAdapterAdvancedProperty -Name $n.Name -RegistryKeyword '*WakeOnMagicPacket').RegistryValue -join ''; $s=(Get-NetAdapterAdvancedProperty -Name $n.Name -RegistryKeyword 'S5WakeOnLan').RegistryValue -join ''; $f=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power').HiberbootEnabled; [Console]::Out.Write(($n.MacAddress,$a.PrefixLength,$m,$f,$n.InterfaceDescription,$s) -join '|')`;
	return new Promise(resolve => {
		cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (error, stdout) => {
			if (error) {
				return resolve(undefined);
			}
			const parts = String(stdout).trim().split('|');
			const mac = (parts[0] ?? '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
			if (mac.length !== 12) {
				return resolve(undefined);
			}
			const prefix = Number(parts[1]);
			const flag = (index: number) => parts[index]?.trim() ? parts[index].trim() === '1' : undefined;
			resolve({
				mac,
				broadcast: broadcastAddress(ip, Number.isInteger(prefix) && prefix >= 0 && prefix <= 32 ? prefix : 24),
				magic: flag(2),
				fastStartup: flag(3) ?? false,
				adapter: parts[4]?.trim() ?? '',
				shutdownWake: flag(5),
			});
		});
	});
}

export class MobileRelayClient {

	private generation = 0;
	private armedUntil = 0;
	private open = 0;
	private control: net.Socket | undefined;
	private readonly dataSockets = new Set<net.Socket>();

	state = '꺼짐';
	error: string | undefined;
	wake: IMobileWakeInfo | undefined;

	constructor(private readonly host: IMobileRelayHost) { }

	get connected(): boolean {
		return this.state === '연결됨';
	}

	/** 자동 등록을 허락한다. "NAS 중계 사용"을 켜거나 비밀키를 새로 만든 뒤 10분 동안만 등록한다. */
	arm(): void {
		this.armedUntil = Date.now() + ARM_WINDOW_MS;
	}

	private setState(state: string, error?: string): void {
		if (this.state !== state || this.error !== error) {
			this.state = state;
			this.error = error;
			this.host.onStateChanged();
		}
	}

	/** 중계 연결을 (다시) 시작한다. 설정이 꺼져 있으면 끊기만 한다. */
	restart(): void {
		const generation = ++this.generation;
		this.control?.destroy();
		this.control = undefined;
		if (!relayUsable(this.host.getSettings())) {
			this.setState('꺼짐');
			return;
		}
		void this.loop(generation);
	}

	stop(): void {
		this.generation++;
		this.control?.destroy();
		this.control = undefined;
		for (const socket of this.dataSockets) {
			socket.destroy();
		}
		this.dataSockets.clear();
		this.setState('꺼짐');
	}

	private async loop(generation: number): Promise<void> {
		let wait = 5;
		while (this.generation === generation) {
			const settings = this.host.getSettings();
			if (!relayUsable(settings)) {
				this.setState('꺼짐');
				return;
			}
			if (this.host.getLocalPort() === undefined) {
				this.setState('대기', '휴대폰 연결 서버가 꺼져 있거나 아직 열리지 않았습니다.');
				await delay(5000);
				continue;
			}
			try {
				await this.runControl(settings, generation);
				wait = 5;
			} catch (error) {
				if (this.generation !== generation) {
					return;
				}
				this.setState('재시도 중', (error as Error).message);
			}
			for (let i = 0; i < wait && this.generation === generation; i++) {
				await delay(1000);
			}
			wait = Math.min(wait * 2, 60);
		}
	}

	/** 집 NAS 내부 주소를 먼저(짧게) 시도하고, 안 되면 외부 주소로 붙는다. */
	private async dial(settings: IRelaySettings): Promise<{ socket: net.Socket; lan: boolean }> {
		let last = new Error('NAS 주소를 찾지 못했습니다.');
		for (const [host, lan, timeout] of [[settings.lanHost, true, 2000], [settings.host, false, 10000]] as const) {
			if (!host) {
				continue;
			}
			try {
				return { socket: await connect(host, settings.port || RELAY_DEFAULT_PORT, timeout), lan };
			} catch (error) {
				last = error as Error;
			}
		}
		throw last;
	}

	private async runControl(settings: IRelaySettings, generation: number): Promise<void> {
		const secret = settings.secret;
		const pc = relayId(secret);
		const { socket, lan } = await this.dial(settings);
		if (this.generation !== generation) {
			socket.destroy();
			return;
		}
		this.control = socket;
		socket.on('error', () => { /* 아래 읽기에서 끊김을 알게 된다 */ });
		try {
			const reader = new LineReader(socket);
			const [t, n] = [seconds(), nonce()];
			socket.write(`ENS1 CTRL ${pc} ${t} ${n} ${relayHmac(secret, `ctrl|${pc}|${t}|${n}`)}\n`);
			const reply = await reader.next(10000);
			if (!reply) {
				throw new Error('NAS 중계가 응답하지 않습니다. 비밀키와 포트를 확인하세요.');
			}
			if (reply.startsWith('ERR TIME ')) {
				const skew = Math.abs(Number(reply.slice(9)) - seconds()) || 0;
				throw new Error(`PC 시계가 NAS와 ${skew}초 다릅니다. Windows 시간 동기화를 확인하세요.`);
			}
			if (reply === 'ERR ID') {
				throw new Error('NAS 중계가 옛 형식의 PC ID를 받았습니다. 앙상블을 다시 시작하세요.');
			}
			// 중계가 아직 모르는 PC 면 자동으로 등록하고 곧바로 다시 붙는다.
			// 가짜 중계가 이 답을 흉내 낼 수 있으므로, 사용자가 방금 켠 경우(10분 안)이고 집 NAS 내부 주소로 붙었을 때만 등록한다.
			if (reply === 'ERR UNKNOWN') {
				if (!lan) {
					throw new Error('이 PC가 NAS 중계에 아직 등록되지 않았습니다. 집 네트워크(NAS와 같은 네트워크)에서 "NAS 중계 사용"을 껐다 켜면 등록됩니다.');
				}
				if (Date.now() >= this.armedUntil) {
					throw new Error('NAS 중계가 이 PC를 모릅니다. "NAS 중계 사용"을 껐다 켜면 다시 등록합니다.');
				}
				this.setState('등록 중');
				await this.register(socket.remoteAddress!, socket.remotePort!, secret, settings.previousSecret);
				this.armedUntil = 0;
				this.host.onRegistered();
				throw new Error('NAS 중계에 이 PC를 등록했습니다. 곧 다시 연결합니다.');
			}
			// 진짜 중계만 비밀키로 이 값을 만들 수 있다. 가짜 중계(DNS 가로채기 등)에는 데이터 연결을 열지 않는다.
			if (reply !== `OK ${relayHmac(secret, `ok|${pc}|${n}`)}`) {
				throw new Error('NAS 중계가 이 PC를 거부했거나 진짜 중계가 아닙니다. NAS의 비밀키가 PC 화면의 값과 같은지 확인하세요.');
			}
			this.setState('연결됨');
			const via = { host: socket.remoteAddress!, port: socket.remotePort! };

			// PC 켜기: 집 NAS 내부 주소로 붙었으면 이 연결을 쓰는 랜카드 주소를 중계에 알려 둔다.
			if (lan && socket.localAddress) {
				void readWakeInfo(socket.localAddress.replace(/^::ffff:/, '')).then(info => {
					if (info && this.control === socket && !socket.destroyed) {
						socket.write(`WAKE ${info.mac} ${info.broadcast}\n`);
						this.wake = info;
						this.host.onStateChanged();
					}
				});
			}

			// 1초마다 기기 목록을 확인해, 새로 페어링한 기기가 곧바로 중계를 통과하게 한다.
			let sent: string | undefined;
			let lastPing = 0;
			let lastHeard = Date.now();
			for (; ;) {
				if (this.generation !== generation) {
					return;
				}
				const list = this.host.getAllowed().filter(id => /^[A-Za-z0-9_-]+$/.test(id)).join(',');
				if (list !== sent || Date.now() - lastPing >= 25000) {
					socket.write(`ALLOW ${list}\nPING\n`);
					sent = list;
					lastPing = Date.now();
				}
				if (Date.now() - lastHeard >= 70000) {
					throw new Error('NAS 중계에서 응답이 없어 다시 연결합니다.');
				}
				const line = await reader.next(1000);
				if (line === undefined) {
					throw new Error('NAS 중계가 연결을 닫았습니다.');
				}
				if (!line) {
					continue;
				}
				lastHeard = Date.now();
				if (line.startsWith('OPEN ')) {
					const id = line.slice(5);
					const local = this.host.getLocalPort();
					if (/^[0-9a-fA-F]{32}$/.test(id) && local !== undefined && this.open < MAX_OPEN) {
						this.open++;
						void this.data(via, secret, pc, id, local).catch(() => { /* 휴대폰이 다시 연결한다 */ }).finally(() => this.open--);
					}
				}
			}
		} finally {
			socket.destroy();
			if (this.control === socket) {
				this.control = undefined;
			}
		}
	}

	/** 휴대폰 한 연결: 중계 데이터 연결 ↔ 이 PC 의 모바일 서버. 바이트를 그대로 넘긴다. */
	private async data(via: { host: string; port: number }, secret: string, pc: string, id: string, local: number): Promise<void> {
		const outside = await connect(via.host, via.port, 10000);
		this.dataSockets.add(outside);
		const [t, n] = [seconds(), nonce()];
		outside.write(`ENS1 DATA ${pc} ${id} ${t} ${n} ${relayHmac(secret, `data|${pc}|${id}|${t}|${n}`)}\n`);
		const inside = net.connect({ host: '127.0.0.1', port: local });
		inside.setNoDelay(true);
		this.dataSockets.add(inside);
		await new Promise<void>(resolve => {
			let last = Date.now();
			const touch = () => last = Date.now();
			// 휴대폰이 신호 없이 사라져도 연결이 남지 않게, 양쪽 모두 조용한 시간이 길면 닫는다.
			const timer = setInterval(() => {
				if (Date.now() - last >= IDLE_MS) {
					close();
				}
			}, 30000);
			const close = () => {
				clearInterval(timer);
				outside.destroy();
				inside.destroy();
				this.dataSockets.delete(outside);
				this.dataSockets.delete(inside);
				resolve();
			};
			outside.on('data', touch);
			inside.on('data', touch);
			outside.on('error', close);
			inside.on('error', close);
			outside.on('close', close);
			inside.on('close', close);
			outside.pipe(inside);
			inside.pipe(outside);
		});
	}

	/**
	 * 중계에 이 PC 의 비밀키를 등록한다. 집 네트워크에서만 되고, 비밀키는 일회용 키 교환(X25519)으로 감춰 보낸다.
	 * previous: 비밀키를 바꾼 경우 옛 비밀키 (옛 등록을 지우는 서명에 쓴다).
	 */
	async register(host: string, port: number, secret: string, previous: string | undefined): Promise<void> {
		const mine = crypto.generateKeyPairSync('x25519');
		const pcPublic = mine.publicKey.export({ type: 'spki', format: 'der' }).subarray(SPKI_X25519.length);
		const socket = await connect(host, port, 10000);
		try {
			const reader = new LineReader(socket);
			socket.write(`ENS1 REG ${pcPublic.toString('hex')}\n`);
			const line = await reader.next(10000);
			switch (line) {
				case undefined:
				case '': throw new Error('NAS 중계가 등록에 응답하지 않습니다.');
				case 'ERR LAN': throw new Error('NAS 중계 등록은 집 네트워크(NAS와 같은 네트워크)에서만 됩니다. 집에서 한 번 켜 주세요.');
				case 'ERR OFF': throw new Error('NAS 중계의 자동 등록이 꺼져 있습니다. NAS 중계를 업데이트하세요.');
				case 'ERR FULL': throw new Error('NAS 중계에 등록할 수 있는 PC 수가 가득 찼습니다.');
				case 'ERR BUSY': throw new Error('최근 등록이 너무 많습니다. 잠시 뒤 다시 시도합니다.');
			}
			const relayPublic = /^KEY [0-9a-fA-F]{64}$/.test(line) ? Buffer.from(line.slice(4), 'hex') : undefined;
			if (!relayPublic) {
				throw new Error('NAS 중계의 등록 응답이 올바르지 않습니다.');
			}
			const shared = crypto.diffieHellman({
				privateKey: mine.privateKey,
				publicKey: crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, relayPublic]), format: 'der', type: 'spki' }),
			});
			const { ct, tag } = registrationSeal(shared, pcPublic, relayPublic, secret);
			const id = relayId(secret);
			let retire = '';
			if (previous && previous !== secret && previous.length >= 32) {
				const oldId = relayId(previous);
				retire = ` ${oldId} ${relayHmac(previous, `retire|${oldId}|${id}`)}`;
			}
			socket.write(`REG ${ct} ${tag}${retire}\n`);
			const answer = await reader.next(10000);
			if (answer === 'ERR STORE') {
				throw new Error('NAS 중계가 등록을 저장하지 못했습니다. NAS의 ensemble-relay/data 폴더 권한을 확인하세요.');
			}
			// 중계가 비밀키를 제대로 받았다는 증명(그 비밀키로만 만들 수 있는 값)을 확인한다.
			if (answer !== `OK ${relayHmac(secret, `reg-ok|${id}`)}`) {
				throw new Error('NAS 중계 등록을 확인하지 못했습니다.');
			}
		} finally {
			socket.destroy();
		}
	}
}
