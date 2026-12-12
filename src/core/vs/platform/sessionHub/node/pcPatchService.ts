// PC 앱 패치 받기 (엔진 프로세스). NAS 중계에 이 PC 의 비밀키로 붙어 새 패치가 있으면 받아 풀어 둔다.
// 개발 폴더에서 도는 앙상블은 그 폴더의 .build/pc (scripts/pc-patch.mjs build 의 결과)도 지켜보다 새 패치를 받는다.
// 받은 패치는 앱 바깥 틀이 같으면 일하는 세션이 없을 때 끄지 않고 적용하고 (requestApply → 메인 프로세스),
// 다르면 다음 시작 때 메인 프로세스가 고른다 (pcPatch.ts 의 choosePatch).
//
//   PC 패치: ENS1 CPAT <pcId> <ts> <nonce> <mac>   mac = HMAC(secret, "cpat|pcId|ts|nonce")
//            중계 → "RELEASE <pc.json 의 base64>" | "NONE" | "WAIT"
//            PC   → "GET patch",  중계 → "FILE <크기>" 다음 줄부터 파일 바이트
// 중계는 등록된 PC 인지만 거르고, 패치가 진짜인지는 이 PC 가 앱에 든 공개키로 확인한다.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import { dirname, join } from 'path';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { RELAY_DEFAULT_PORT } from '../common/mobileConnect.js';
import { IPcPatchNotes, IPcUpdateService, IPcUpdateStatus, PcUpdateState } from '../common/pcUpdate.js';
import { IRelaySettings, relayHmac, relayId, relayUsable } from './mobileRelayClient.js';
import { IPcApplyStatus } from '../common/pcUpdate.js';
import { compareVersions, IPcPatchManifest, PATCH_MANIFEST, patchSeqs, PC_PATCH_PUBLIC_KEY, patchNotes, readPatchDir, readPatchState, sha256, shellHash, unzipFiles, verifyPcManifest } from './pcPatch.js';

const FIRST_CHECK_MS = 60 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** 사용자가 단추를 거듭 눌러도 중계에 너무 자주 붙지 않게 (잦은 실패는 중계가 주소를 막는다). */
const MANUAL_GAP_MS = 20 * 1000;
const RELAY_RECHECK_MS = 5 * 60 * 1000;
const MAX_PATCH_BYTES = 300 * 1024 * 1024;
/** 일하는 세션이 없는 채로 이만큼 지나면 받아 둔 패치를 적용한다 (막 일을 시키려던 참일 수 있다). */
const QUIET_MS = 15 * 1000;
const QUIET_CHECK_MS = 3 * 1000;
const LOCAL_CHECK_MS = 3 * 1000;

export interface IPcPatchServiceOptions {
	/** <자료 폴더>/patches */
	readonly patchesDir: string;
	/** 지금 돌고 있는 코드. */
	readonly current: { readonly version: string; readonly build: number; readonly patched: boolean };
	/** 설치 버전 (package.json). 패치의 minBase 와 견준다. */
	readonly baseVersion: string;
	readonly getRelay: () => IRelaySettings;
	/**
	 * 중계에 붙으면 안 되는 까닭 (없으면 붙어도 된다). 휴대폰 연결의 중계가 연결됨이어야 중계가 이 PC 를 안다.
	 * 등록되지 않은 PC 로 붙으면 중계가 인증 실패로 세고, 잦으면 이 주소를 막는다.
	 */
	readonly relayBlocked?: () => string | undefined;
	readonly publicKey?: string;
	/** 저절로 확인할지 (시험·개발 실행에서는 끈다). 끄면 로컬 패치 폴더도 지켜보지 않는다. */
	readonly autoCheck?: boolean;
	/** 개발 폴더의 패치 폴더 (pc.json + patch-<seq>.zip). 새 것이 놓이면 받는다. */
	readonly localDir?: string;
	/** 지금 도는 앱 바깥 틀의 지문 (pcPatch.ts 의 shellHash). 받은 패치의 것과 같아야 끄지 않고 적용한다. */
	readonly shell?: string;
	/**
	 * 지금 엔진 코드 말고도 쓰고 있는 패치 (메인 프로세스가 켤 때 쓴 패치, 창의 다리(preload)가 든 패치 등).
	 * 새 패치를 받아 옛 폴더를 지울 때 이것들은 남긴다. 지우면 끄지 않고 적용한 뒤 창이 다리를 잃는다.
	 */
	readonly keep?: readonly number[];
	/** 지금 일하는 세션 수. */
	readonly busyCount?: () => number;
	/** 받아 둔 패치를 끄지 않고 적용해 달라고 메인 프로세스에 부탁한다. 없으면 무중단 적용을 하지 않는다. */
	readonly requestApply?: (seq: number) => void;
	/** 일하는 세션이 없을 때 저절로 적용할지. */
	readonly autoApply?: boolean;
	readonly quietMs?: number;
	/** 로컬 패치 폴더·일하는 세션을 살피는 간격 (시험에서 짧게). */
	readonly pollMs?: number;
	readonly log: (message: string) => void;
}

/** 소켓에서 줄과 바이트를 차례로 읽는다. */
class SocketReader {
	private buffer = Buffer.alloc(0);
	private ended = false;
	private wake: (() => void) | undefined;

	constructor(socket: net.Socket) {
		socket.on('data', chunk => {
			this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
			this.wake?.();
		});
		const end = () => {
			this.ended = true;
			this.wake?.();
		};
		socket.on('close', end);
		socket.on('error', end);
	}

	private async waitFor(ready: () => boolean, timeoutMs: number, what: string): Promise<void> {
		const until = Date.now() + timeoutMs;
		while (!ready()) {
			if (this.ended) {
				throw new Error(`NAS 중계가 연결을 끊었습니다 (${what}).`);
			}
			const left = until - Date.now();
			if (left <= 0) {
				throw new Error(`NAS 중계가 응답하지 않습니다 (${what}).`);
			}
			await new Promise<void>(resolve => {
				const timer = setTimeout(resolve, left);
				this.wake = () => {
					clearTimeout(timer);
					this.wake = undefined;
					resolve();
				};
			});
		}
	}

	/** 다음 줄. 연결이 그냥 끝났으면 undefined. */
	async line(timeoutMs: number): Promise<string | undefined> {
		try {
			await this.waitFor(() => this.buffer.indexOf(10) >= 0 || this.buffer.length > 8 * 1024 * 1024, timeoutMs, '첫 줄');
		} catch (error) {
			if (this.ended && this.buffer.indexOf(10) < 0) {
				return undefined;
			}
			throw error;
		}
		const at = this.buffer.indexOf(10);
		if (at < 0) {
			throw new Error('NAS 중계가 보낸 줄이 너무 깁니다.');
		}
		const line = this.buffer.subarray(0, at).toString('utf8').trim();
		this.buffer = this.buffer.subarray(at + 1);
		return line;
	}

	async bytes(count: number, timeoutMs: number): Promise<Buffer> {
		await this.waitFor(() => this.buffer.length >= count, timeoutMs, '패치 파일');
		const out = Buffer.from(this.buffer.subarray(0, count));
		this.buffer = this.buffer.subarray(count);
		return out;
	}
}

function connect(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host, port });
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`NAS 중계에 연결하지 못했습니다(${host}:${port}): 시간 초과`));
		}, timeoutMs);
		socket.once('connect', () => {
			clearTimeout(timer);
			socket.removeAllListeners('error');
			resolve(socket);
		});
		socket.once('error', error => {
			clearTimeout(timer);
			socket.destroy();
			reject(new Error(`NAS 중계에 연결하지 못했습니다(${host}:${port}): ${error.message}`));
		});
	});
}

/** 집 NAS 내부 주소를 먼저(짧게) 시도하고, 안 되면 외부 주소로 붙는다. */
async function dial(settings: IRelaySettings): Promise<net.Socket> {
	let last = new Error('NAS 주소가 없습니다.');
	for (const [host, timeout] of [[settings.lanHost, 2000], [settings.host, 10000]] as const) {
		if (!host) {
			continue;
		}
		try {
			return await connect(host, settings.port || RELAY_DEFAULT_PORT, timeout);
		} catch (error) {
			last = error as Error;
		}
	}
	throw last;
}

export class PcPatchService extends Disposable implements IPcUpdateService {

	private readonly _onDidChangeStatus = this._register(new Emitter<IPcUpdateStatus>());
	readonly onDidChangeStatus = this._onDidChangeStatus.event;

	private state: PcUpdateState = 'idle';
	private message: string | undefined;
	private checkedAt: number | undefined;
	private ready: IPcPatchManifest | undefined;
	private running: Promise<IPcUpdateStatus> | undefined;
	private lastManual = 0;
	private lastRelayCheck = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	/** 받아 둔 패치를 끄지 않고 적용할 수 있는지 (바깥 틀이 같은지). ready 가 바뀔 때 정한다. */
	private hot = false;
	private requested: number | undefined;
	private quietSince: number | undefined;
	private lastBusy = 0;
	private quietTimer: ReturnType<typeof setInterval> | undefined;
	private localTimer: ReturnType<typeof setInterval> | undefined;
	/** 지금 쓰는 패치의 노트 (처음 물을 때 한 번 읽는다). null: 패치가 아니거나 노트가 없다. */
	private currentNotes: IPcPatchNotes | null | undefined;
	/** 로컬 패치 폴더에서 마지막으로 본 pc.json (바뀌었을 때만 다시 읽는다). */
	private localSeen: string | undefined;

	constructor(private readonly options: IPcPatchServiceOptions) {
		super();
		this.setReady(this.findReady());
		if (this.ready) {
			this.state = 'ready';
		}
		if (options.autoCheck) {
			this.schedule(FIRST_CHECK_MS);
			if (options.localDir) {
				this.localTimer = setInterval(() => this.checkLocal(), options.pollMs ?? LOCAL_CHECK_MS);
				this.localTimer.unref?.();
				this.checkLocal();
			}
		}
		if (options.requestApply && options.busyCount) {
			this.quietTimer = setInterval(() => this.watchQuiet(), options.pollMs ?? QUIET_CHECK_MS);
			this.quietTimer.unref?.();
		}
	}

	private setReady(manifest: IPcPatchManifest | undefined): void {
		this.ready = manifest;
		this.quietSince = undefined;
		this.hot = !!manifest && !!this.options.shell && !!this.options.requestApply
			&& shellHash(join(this.options.patchesDir, String(manifest.seq)), manifest.seq) === this.options.shell;
	}

	private applyStatus(): IPcApplyStatus | undefined {
		if (!this.ready) {
			return undefined;
		}
		return {
			mode: this.hot ? 'hot' : 'restart',
			busy: this.options.busyCount?.() ?? 0,
			requested: this.requested === this.ready.seq,
			auto: !!this.options.autoApply,
		};
	}

	/** 받아 둔 패치가 끄지 않고 적용할 수 있는 것이면, 일하는 세션이 없는 채로 조금 지난 뒤 적용한다. */
	private watchQuiet(): void {
		if (!this.ready || !this.hot || this.disposed) {
			return;
		}
		const busy = this.options.busyCount?.() ?? 0;
		if (busy !== this.lastBusy) {
			this.lastBusy = busy;
			this._onDidChangeStatus.fire(this.status());
		}
		if (!this.options.autoApply || this.requested === this.ready.seq) {
			return;
		}
		if (busy > 0) {
			this.quietSince = undefined;
			return;
		}
		this.quietSince ??= Date.now();
		if (Date.now() - this.quietSince >= (this.options.quietMs ?? QUIET_MS)) {
			this.requestApply('일하는 세션이 없어');
		}
	}

	private requestApply(reason: string): void {
		const ready = this.ready;
		if (!ready || !this.options.requestApply) {
			return;
		}
		this.requested = ready.seq;
		this.options.log(`${reason} 새 코드(빌드 ${ready.seq})를 끄지 않고 적용합니다.`);
		this._onDidChangeStatus.fire(this.status());
		this.options.requestApply(ready.seq);
	}

	async apply(): Promise<IPcUpdateStatus> {
		if (!this.ready) {
			throw new Error('적용할 새 버전이 없습니다.');
		}
		if (!this.hot) {
			throw new Error('앱 바깥 틀이 바뀐 버전이라 다시 시작해야 적용됩니다.');
		}
		this.requestApply('사용자가 바로 적용해');
		return this.status();
	}

	/**
	 * 로컬 패치 폴더에 새 패치가 놓였으면 받는다. 서명·해시는 NAS 에서 받을 때와 똑같이 맞춰 본다.
	 * 파일을 쓰는 중이라 해시가 안 맞으면 다음에 다시 본다.
	 */
	private checkLocal(): void {
		const dir = this.options.localDir;
		if (!dir || this.disposed || this.running) {
			return;
		}
		let json: string;
		try {
			json = fs.readFileSync(join(dir, PATCH_MANIFEST), 'utf8');
		} catch {
			return;
		}
		if (json === this.localSeen) {
			return;
		}
		try {
			const manifest = verifyPcManifest(json, this.publicKey);
			const have = Math.max(this.options.current.build, this.ready?.seq ?? 0);
			if (manifest.seq <= have || readPatchState(this.options.patchesDir).bad.includes(manifest.seq) || compareVersions(this.options.baseVersion, manifest.minBase) < 0) {
				this.localSeen = json;
				return;
			}
			const file = join(dir, manifest.files.patch.name);
			const bytes = fs.readFileSync(file);
			if (bytes.length !== manifest.files.patch.size || sha256(bytes) !== manifest.files.patch.sha256) {
				return; // 아직 쓰는 중이다.
			}
			this.install(manifest, json, bytes);
			this.localSeen = json;
			this.setReady(manifest);
			this.options.log(`개발 폴더의 새 패치를 받았습니다: ${manifest.version} · 빌드 ${manifest.seq}`);
			this.set('ready');
		} catch (error) {
			this.localSeen = json;
			this.options.log(`개발 폴더의 패치를 받지 못했습니다: ${(error as Error).message}`);
		}
	}

	private get publicKey(): string {
		return this.options.publicKey ?? PC_PATCH_PUBLIC_KEY;
	}

	/** 이미 받아 두어 다음 시작 때 쓸 패치. */
	private findReady(): IPcPatchManifest | undefined {
		const bad = readPatchState(this.options.patchesDir).bad;
		for (const seq of patchSeqs(this.options.patchesDir)) {
			if (seq <= this.options.current.build || bad.includes(seq)) {
				continue;
			}
			const manifest = readPatchDir(join(this.options.patchesDir, String(seq)), this.options.baseVersion, this.publicKey);
			if (manifest) {
				return manifest;
			}
		}
		return undefined;
	}

	private schedule(delay: number): void {
		if (this.disposed) {
			return;
		}
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			void this.run().finally(() => this.schedule(CHECK_EVERY_MS));
		}, delay);
		this.timer.unref?.();
	}

	async getStatus(): Promise<IPcUpdateStatus> {
		return this.status();
	}

	/** 지금 쓰는 패치의 노트. 패치 폴더의 pc.json 에서 읽는다 (시작할 때 서명과 지문을 이미 맞춰 본 패치다). */
	private readCurrentNotes(): IPcPatchNotes | undefined {
		if (this.currentNotes === undefined) {
			let notes: IPcPatchNotes | undefined;
			if (this.options.current.patched) {
				try {
					const json = fs.readFileSync(join(this.options.patchesDir, String(this.options.current.build), PATCH_MANIFEST), 'utf8');
					notes = patchNotes(verifyPcManifest(json, this.publicKey));
				} catch {
					notes = undefined;
				}
			}
			this.currentNotes = notes ?? null;
		}
		return this.currentNotes ?? undefined;
	}

	/**
	 * 받아 둔 패치의 노트. 지금 패치에 이미 든 커밋은 빼고 새로 든 것만 보인다.
	 * 지금 코드에 노트가 없으면(노트를 모르는 옛 패치·설치본 그대로) 지금 코드의 빌드 시각 뒤에 커밋한 것만 보인다.
	 */
	private readyNotes(): IPcPatchNotes | undefined {
		const notes = patchNotes(this.ready);
		if (!notes) {
			return undefined;
		}
		const have = new Set(this.readCurrentNotes()?.notes.map(note => note.hash) ?? []);
		const build = this.options.current.build;
		const fresh = have.size ? notes.notes.filter(note => !have.has(note.hash)) : build > 0 ? notes.notes.filter(note => note.at > build) : notes.notes;
		return { ...notes, notes: fresh };
	}

	private readyStatus(ready: IPcPatchManifest): NonNullable<IPcUpdateStatus['ready']> {
		const notes = this.readyNotes();
		return notes ? { version: ready.version, build: ready.seq, notes } : { version: ready.version, build: ready.seq };
	}

	private status(): IPcUpdateStatus {
		return {
			current: this.options.current,
			...(this.readCurrentNotes() ? { currentNotes: this.readCurrentNotes() } : {}),
			state: this.state,
			ready: this.ready ? this.readyStatus(this.ready) : undefined,
			checkedAt: this.checkedAt,
			message: this.message,
			apply: this.applyStatus(),
		};
	}

	private set(state: PcUpdateState, message?: string): void {
		this.state = state;
		this.message = message;
		this._onDidChangeStatus.fire(this.status());
	}

	/**
	 * 휴대폰 연결의 NAS 중계가 (다시) 연결됐다. 아직 확인하지 못했거나 중계 때문에 못 했으면 지금 확인한다.
	 * 중계가 자꾸 끊겼다 붙어도 5분에 한 번만.
	 */
	relayConnected(): void {
		if (!this.options.autoCheck || this.disposed || this.running || Date.now() - this.lastRelayCheck < RELAY_RECHECK_MS) {
			return;
		}
		if (this.checkedAt !== undefined && this.state !== 'off' && this.state !== 'error') {
			return;
		}
		this.lastRelayCheck = Date.now();
		clearTimeout(this.timer);
		void this.run().finally(() => this.schedule(CHECK_EVERY_MS));
	}

	async check(): Promise<IPcUpdateStatus> {
		if (this.running) {
			return this.running;
		}
		const wait = this.lastManual + MANUAL_GAP_MS - Date.now();
		if (wait > 0) {
			return { ...this.status(), message: `방금 확인했습니다. ${Math.ceil(wait / 1000)}초 뒤 다시 확인할 수 있습니다.` };
		}
		this.lastManual = Date.now();
		return this.run();
	}

	private run(): Promise<IPcUpdateStatus> {
		if (!this.running) {
			this.running = this.fetch().finally(() => {
				this.running = undefined;
			});
		}
		return this.running;
	}

	private async fetch(): Promise<IPcUpdateStatus> {
		const settings = this.options.getRelay();
		if (!relayUsable(settings)) {
			this.set(this.ready ? 'ready' : 'off', 'NAS 중계를 켜면 PC 업데이트를 받습니다 (설정 → 휴대폰 연결 → NAS 중계).');
			return this.status();
		}
		const blocked = this.options.relayBlocked?.();
		if (blocked) {
			this.set(this.ready ? 'ready' : 'off', blocked);
			return this.status();
		}
		this.set('checking');
		let socket: net.Socket | undefined;
		try {
			socket = await dial(settings);
			socket.on('error', () => { /* 읽기에서 알게 된다 */ });
			const reader = new SocketReader(socket);
			const pc = relayId(settings.secret);
			const [ts, nonce] = [Math.floor(Date.now() / 1000), crypto.randomBytes(16).toString('hex')];
			socket.write(`ENS1 CPAT ${pc} ${ts} ${nonce} ${relayHmac(settings.secret, `cpat|${pc}|${ts}|${nonce}`)}\n`);
			const first = await reader.line(15_000);
			this.checkedAt = Date.now();
			if (first === undefined) {
				throw new Error('NAS 중계가 받지 않았습니다. 중계가 PC 패치를 모르는 옛 버전이거나, 이 PC 의 비밀키가 중계에 등록되지 않았습니다.');
			}
			if (first === 'WAIT') {
				throw new Error('NAS 중계가 잠시 뒤 다시 확인하라고 합니다.');
			}
			if (first === 'NONE') {
				this.set(this.ready ? 'ready' : 'idle');
				return this.status();
			}
			if (!first.startsWith('RELEASE ')) {
				throw new Error('NAS 중계의 답을 알아듣지 못했습니다.');
			}
			const json = Buffer.from(first.slice(8), 'base64').toString('utf8');
			const manifest = verifyPcManifest(json, this.publicKey);
			const have = Math.max(this.options.current.build, this.ready?.seq ?? 0);
			const bad = readPatchState(this.options.patchesDir).bad;
			if (manifest.seq <= have || bad.includes(manifest.seq) || compareVersions(this.options.baseVersion, manifest.minBase) < 0) {
				socket.end();
				this.set(this.ready ? 'ready' : 'idle', compareVersions(this.options.baseVersion, manifest.minBase) < 0
					? `새 버전(${manifest.version})은 앱을 다시 설치해야 쓸 수 있습니다 (설치 ${manifest.minBase} 이상).`
					: undefined);
				return this.status();
			}
			this.set('downloading');
			socket.write('GET patch\n');
			const header = await reader.line(15_000);
			const size = Number(header?.startsWith('FILE ') ? header.slice(5) : NaN);
			if (!Number.isSafeInteger(size) || size !== manifest.files.patch.size || size > MAX_PATCH_BYTES) {
				throw new Error('NAS 중계가 패치 파일을 주지 않았습니다.');
			}
			const bytes = await reader.bytes(size, 10 * 60_000);
			socket.end();
			if (sha256(bytes) !== manifest.files.patch.sha256) {
				throw new Error('받은 패치가 깨졌습니다 (해시 불일치).');
			}
			this.install(manifest, json, bytes);
			this.setReady(manifest);
			this.options.log(`PC 패치를 받았습니다: ${manifest.version} · 빌드 ${manifest.seq}`);
			this.set('ready');
		} catch (error) {
			this.options.log(`PC 패치 확인 실패: ${(error as Error).message}`);
			this.set(this.ready ? 'ready' : 'error', (error as Error).message);
		} finally {
			socket?.destroy();
		}
		return this.status();
	}

	/** 패치를 <seq>.part 에 풀고 확인한 뒤 <seq> 로 옮긴다. 지금 쓰는 것(엔진·메인·창)과 새 것 말고는 지운다. */
	private install(manifest: IPcPatchManifest, json: string, bytes: Buffer): void {
		const dir = this.options.patchesDir;
		const target = join(dir, String(manifest.seq));
		const part = `${target}.part`;
		fs.rmSync(part, { recursive: true, force: true });
		fs.mkdirSync(part, { recursive: true });
		for (const file of unzipFiles(bytes)) {
			const path = join(part, ...file.name.split('/'));
			fs.mkdirSync(dirname(path), { recursive: true });
			fs.writeFileSync(path, file.bytes);
		}
		fs.writeFileSync(join(part, PATCH_MANIFEST), json);
		if (!readPatchDir(part, this.options.baseVersion, this.publicKey, manifest.seq)) {
			fs.rmSync(part, { recursive: true, force: true });
			throw new Error('받은 패치를 풀어 맞춰 보니 지문이 다릅니다.');
		}
		fs.rmSync(target, { recursive: true, force: true });
		fs.renameSync(part, target);
		const keep = new Set([String(manifest.seq), this.options.current.patched ? String(this.options.current.build) : '', ...(this.options.keep ?? []).map(String)]);
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory() && /^\d+(\.part)?$/.test(entry.name) && !keep.has(entry.name)) {
				fs.rmSync(join(dir, entry.name), { recursive: true, force: true });
			}
		}
	}

	override dispose(): void {
		this.disposed = true;
		clearTimeout(this.timer);
		clearInterval(this.quietTimer);
		clearInterval(this.localTimer);
		super.dispose();
	}
}
