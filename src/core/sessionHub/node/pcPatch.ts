// PC 앱 패치: 다시 설치하지 않고 NAS 에서 새 코드(out·휴대폰 화면·스크립트)를 받아 다음 시작 때 쓴다.
// 만드는 쪽은 scripts/pc-patch.mjs, 받는 쪽은 pcPatchService.ts, 고르는 쪽은 메인 프로세스(src/main/index.ts)다.
//
// pc.json = { manifest: "<JSON 글>", signature: "<16진수 DER>" } — ECDSA P-256 + SHA-256.
// manifest = { kind: 'pc-patch', seq, published, version, minBase, tree, files: { patch: { name, size, sha256 } }, notes?, uncommitted?, dirty? }
//   notes: 패치 노트 = 만든 때의 최근 커밋 [{ hash, title, at }] (새것부터). uncommitted: 커밋하지 않은 변경도 함께 빌드함. dirty: 그 파일들.
//   seq: 빌드 번호(빌드 시각). 지금 코드보다 클 때만 받고 쓴다.
//   minBase: 이 패치를 쓸 수 있는 가장 낮은 설치 버전 (Electron·node_modules 는 패치로 바뀌지 않는다).
//   tree: 풀어 낸 파일 전체의 지문. 이름순 "경로\0파일해시\n" 의 SHA-256.
//
// 받은 패치는 <자료 폴더>/patches/<seq>/ 에 풀고 그 안에 pc.json 을 둔다. 시작할 때마다 서명과 지문을 다시 맞춰 본다.
// 새 패치로 처음 시작할 때는 state.json 에 trying 을 적고, 창이 뜨면 지운다. 지워지지 않은 채 다시 시작하면
// 그 패치는 망가진 것으로 보고(bad) 다시 쓰지 않는다.
//
// 무중단 적용: 앱 바깥 틀(메인 프로세스 코드, shellHash)이 같은 패치는 앙상블을 끄지 않고 적용한다.
// 일하는 세션이 없을 때 엔진만 새 코드로 다시 띄우고 창을 새로 읽는다 (src/main/index.ts). 바깥 틀이 다르면 다시 시작해야 한다.

import * as crypto from 'crypto';
import * as fs from 'fs';
import { join, posix } from 'path';
import * as zlib from 'zlib';
import { IPcPatchNote, IPcPatchNotes } from '../common/pcUpdate.js';

/** 패치 서명 공개키 (SPKI DER base64). 개인키는 빌드 PC 의 ~/.ensemble/keys/pc-patch.pem 에만 있다. */
export const PC_PATCH_PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEXSOTgMJkPqDShs9fHIEslPAEx008kGhLKxrm+7L2nbQE4yelSdWBulGFF/U3pDm7fSoe7jeqS0x1LGJEFrzQAA==';

export const PATCH_MANIFEST = 'pc.json';
const STATE_FILE = 'state.json';
const MAX_FILES = 5000;
const MAX_UNPACKED = 512 * 1024 * 1024;

export interface IPcPatchManifest {
	readonly kind: 'pc-patch' | 'pc-patch-v2';
	readonly versionScheme?: 2;
	readonly seq: number;
	readonly published: string;
	readonly version: string;
	readonly minBase: string;
	readonly tree: string;
	readonly files: { readonly patch: { readonly name: string; readonly size: number; readonly sha256: string } };
	/** 패치 노트: 만든 때의 최근 커밋들 (새것부터). 옛 패치에는 없다. */
	readonly notes?: readonly IPcPatchNote[];
	/** 커밋하지 않은 변경도 함께 빌드했다. */
	readonly uncommitted?: boolean;
	/** 커밋하지 않고 함께 빌드한 파일 (저장소 기준 경로, 20개까지). */
	readonly dirty?: readonly string[];
}

/** 패치 노트를 화면에 넘길 모양으로 고른다. 모양이 틀린 줄은 버린다. 노트가 없으면 undefined. */
export function patchNotes(manifest: IPcPatchManifest | undefined): IPcPatchNotes | undefined {
	if (!manifest || !Array.isArray(manifest.notes)) {
		return undefined;
	}
	const notes = manifest.notes
		.filter(note => note && typeof note.hash === 'string' && /^[0-9a-f]{4,64}$/.test(note.hash) && typeof note.title === 'string' && Number.isFinite(note.at))
		.slice(0, 100)
		.map(note => ({ hash: note.hash, title: note.title.slice(0, 300), at: note.at }));
	const dirty = Array.isArray(manifest.dirty) ? manifest.dirty.filter(path => typeof path === 'string').slice(0, 20).map(path => path.slice(0, 200)) : [];
	return { notes, uncommitted: manifest.uncommitted === true || undefined, dirty: dirty.length ? dirty : undefined };
}

export function sha256(bytes: Buffer | string): string {
	return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** pc.json 을 확인하고 manifest 를 돌려준다. 서명이나 모양이 틀리면 오류. */
export function verifyPcManifest(json: string, publicKey = PC_PATCH_PUBLIC_KEY): IPcPatchManifest {
	const { manifest, signature } = JSON.parse(json) as { manifest?: unknown; signature?: unknown };
	if (typeof manifest !== 'string' || typeof signature !== 'string') {
		throw new Error('PC 패치 정보 모양이 틀립니다.');
	}
	const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
	if (!crypto.verify('sha256', Buffer.from(manifest, 'utf8'), key, Buffer.from(signature, 'hex'))) {
		throw new Error('PC 패치 서명이 맞지 않습니다.');
	}
	const value = JSON.parse(manifest) as IPcPatchManifest;
	const patch = value?.files?.patch;
	const v2 = value?.versionScheme === 2;
	const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
	const validScheme = v2
		? versionPattern.test(value.version) && versionPattern.test(value.minBase)
			&& value.version.split('.')[0] === value.minBase.split('.')[0]
			// 구 3.0.0은 모든 0.x 최소 버전을 만족한다고 판단하므로 0세대는 최소 버전을 고정한다.
			&& (!value.version.startsWith('0.') || value.minBase === '0.0.0')
			&& value.kind === (value.version.startsWith('0.') ? 'pc-patch' : 'pc-patch-v2')
		: value?.versionScheme === undefined && value?.kind === 'pc-patch';
	if (!validScheme || !Number.isSafeInteger(value.seq) || value.seq <= 0 || typeof value.version !== 'string'
		|| typeof value.minBase !== 'string' || !/^[0-9a-f]{64}$/.test(value.tree ?? '')
		|| !patch || !/^[A-Za-z0-9._-]{1,80}$/.test(patch.name ?? '') || !Number.isSafeInteger(patch.size) || !/^[0-9a-f]{64}$/.test(patch.sha256 ?? '')) {
		throw new Error('PC 패치 정보가 아닙니다.');
	}
	return value;
}

/** 버전 비교. 앞의 세 숫자만 본다. */
export function compareVersions(a: string, b: string): number {
	const parts = (value: string) => value.split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
	const left = parts(a);
	const right = parts(b);
	for (let i = 0; i < 3; i++) {
		if (left[i] !== right[i]) {
			return left[i] - right[i];
		}
	}
	return 0;
}

export type InstalledBase = string | { readonly version: string; readonly versionScheme: 2 };

export function supportsPatch(base: InstalledBase, manifest: IPcPatchManifest): boolean {
	if (manifest.versionScheme !== 2) {
		return typeof base === 'string' && compareVersions(base, manifest.minBase) >= 0;
	}
	const version = typeof base === 'string' ? (base === '3.0.0' ? '0.0.0' : undefined) : base.version;
	return version !== undefined && version.split('.')[0] === manifest.version.split('.')[0]
		&& compareVersions(version, manifest.minBase) >= 0;
}

/** 폴더 안의 파일 (상대 경로, '/' 로 잇는다). 맨 위의 pc.json 은 뺀다. */
function treeFiles(root: string): string[] {
	const names: string[] = [];
	const walk = (relative: string) => {
		for (const entry of fs.readdirSync(relative ? join(root, relative) : root, { withFileTypes: true })) {
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				walk(name);
			} else if (entry.isFile() && name !== PATCH_MANIFEST) {
				names.push(name);
			}
		}
	};
	walk('');
	return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 폴더 전체의 지문 (scripts/pc-patch.mjs 의 treeHash 와 같은 식). */
export function treeHash(root: string): string {
	const lines = treeFiles(root).map(name => `${name}\0${sha256(fs.readFileSync(join(root, ...name.split('/'))))}\n`).join('');
	return sha256(Buffer.from(lines, 'utf8'));
}

/**
 * 앱 바깥 틀(메인 프로세스)의 지문: out/main/index.js 와 그것이 부르는 chunks.
 * 메인 코드는 도는 동안 바꿀 수 없어, 이것이 다른 패치는 다시 시작해야 적용된다.
 * 빌드마다 달라지는 빌드 번호(seq)는 빼고 견준다. 읽지 못하면 undefined.
 */
export function shellHash(root: string, seq: number): string | undefined {
	try {
		const seen = new Set<string>();
		const parts: string[] = [];
		const visit = (relative: string) => {
			if (seen.has(relative) || seen.size > 50) {
				return;
			}
			seen.add(relative);
			const text = fs.readFileSync(join(root, 'out', 'main', ...relative.split('/')), 'utf8');
			// 빌드 번호는 줄여 쓴 꼴(0x1a2b…, 1765e9)로 들어갈 수 있어, 그 값인 숫자는 모두 지운다.
			const normalized = text.replace(/\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g, token => Number(token) === seq ? '#' : token);
			parts.push(`${relative}\0${sha256(normalized)}`);
			for (const match of text.matchAll(/require\("(\.\.?\/[^"]+\.js)"\)/g)) {
				const next = posix.normalize(posix.join(posix.dirname(relative), match[1]));
				if (!next.startsWith('..')) {
					visit(next);
				}
			}
		};
		visit('index.js');
		return sha256(parts.join('\n'));
	} catch {
		return undefined;
	}
}

/** 창의 다리(preload) 지문. 다르면 창을 새로 만들어야 새 다리를 쓴다. */
export function preloadHash(root: string): string | undefined {
	try {
		return sha256(fs.readFileSync(join(root, 'out', 'preload', 'index.js')));
	} catch {
		return undefined;
	}
}

/** 묶음 안의 이름으로 받을 수 있는지. 폴더 밖으로 나가거나 이상한 이름은 거른다. */
function safeName(name: string): boolean {
	return !!name && name.length < 400 && !name.startsWith('/') && !name.includes('\\') && !name.includes('\0') && !/^[A-Za-z]:/.test(name)
		&& name.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** zip 을 푼다 (저장·deflate 만). 중앙 목록을 읽어 이름·크기를 확인한다. */
export function unzipFiles(bytes: Buffer): { name: string; bytes: Buffer }[] {
	let end = -1;
	for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
		if (bytes.readUInt32LE(at) === 0x06054b50) {
			end = at;
			break;
		}
	}
	if (end < 0) {
		throw new Error('패치 묶음이 zip 이 아닙니다.');
	}
	const count = bytes.readUInt16LE(end + 10);
	let offset = bytes.readUInt32LE(end + 16);
	if (count > MAX_FILES) {
		throw new Error('패치 묶음에 파일이 너무 많습니다.');
	}
	const files: { name: string; bytes: Buffer }[] = [];
	let total = 0;
	for (let i = 0; i < count; i++) {
		if (bytes.readUInt32LE(offset) !== 0x02014b50) {
			throw new Error('패치 묶음 목록이 깨졌습니다.');
		}
		const method = bytes.readUInt16LE(offset + 10);
		const packed = bytes.readUInt32LE(offset + 20);
		const size = bytes.readUInt32LE(offset + 24);
		const nameLength = bytes.readUInt16LE(offset + 28);
		const extraLength = bytes.readUInt16LE(offset + 30);
		const commentLength = bytes.readUInt16LE(offset + 32);
		const local = bytes.readUInt32LE(offset + 42);
		const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
		offset += 46 + nameLength + extraLength + commentLength;
		if (name.endsWith('/')) {
			continue;
		}
		if (!safeName(name)) {
			throw new Error(`패치 묶음에 쓸 수 없는 이름이 있습니다: ${name}`);
		}
		total += size;
		if (total > MAX_UNPACKED) {
			throw new Error('패치 묶음이 너무 큽니다.');
		}
		if (bytes.readUInt32LE(local) !== 0x04034b50) {
			throw new Error('패치 묶음 파일 머리가 깨졌습니다.');
		}
		const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
		const data = bytes.subarray(start, start + packed);
		const content = method === 0 ? Buffer.from(data) : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: Math.max(size, 1) }) : undefined;
		if (!content || content.length !== size) {
			throw new Error(`패치 묶음의 ${name} 을(를) 풀지 못했습니다.`);
		}
		files.push({ name, bytes: content });
	}
	return files;
}

interface IPatchState {
	trying?: number;
	bad: number[];
}

export function readPatchState(patchesDir: string): IPatchState {
	try {
		const raw = JSON.parse(fs.readFileSync(join(patchesDir, STATE_FILE), 'utf8')) as Partial<IPatchState>;
		return {
			trying: Number.isSafeInteger(raw.trying) ? raw.trying : undefined,
			bad: Array.isArray(raw.bad) ? raw.bad.filter(Number.isSafeInteger) : [],
		};
	} catch {
		return { bad: [] };
	}
}

function writePatchState(patchesDir: string, state: IPatchState): void {
	fs.mkdirSync(patchesDir, { recursive: true });
	const file = join(patchesDir, STATE_FILE);
	fs.writeFileSync(`${file}.tmp`, JSON.stringify({ trying: state.trying, bad: state.bad.slice(-20) }));
	fs.renameSync(`${file}.tmp`, file);
}

/** 이 패치로 시작해 본다고 적는다. 창이 뜨면 confirmPatch 로 지운다. */
export function markTrying(patchesDir: string, seq: number): void {
	const state = readPatchState(patchesDir);
	writePatchState(patchesDir, { ...state, trying: seq });
}

/** 패치로 잘 시작했다. */
export function confirmPatch(patchesDir: string, seq: number): void {
	const state = readPatchState(patchesDir);
	if (state.trying === seq) {
		writePatchState(patchesDir, { ...state, trying: undefined });
	}
}

/** 이 패치는 다시 쓰지 않는다. */
export function markBad(patchesDir: string, seq: number): void {
	const state = readPatchState(patchesDir);
	writePatchState(patchesDir, { trying: state.trying === seq ? undefined : state.trying, bad: [...state.bad.filter(item => item !== seq), seq] });
}

/** 풀어 둔 패치 폴더가 쓸 수 있는지 (서명·지문·설치 버전). 쓸 수 있으면 manifest. seq 를 안 주면 폴더 이름이 seq 여야 한다. */
export function readPatchDir(dir: string, baseVersion: InstalledBase, publicKey = PC_PATCH_PUBLIC_KEY, seq?: number): IPcPatchManifest | undefined {
	try {
		const manifest = verifyPcManifest(fs.readFileSync(join(dir, PATCH_MANIFEST), 'utf8'), publicKey);
		if (seq !== undefined ? manifest.seq !== seq : String(manifest.seq) !== dir.split(/[\\/]/).pop()) {
			return undefined;
		}
		if (!supportsPatch(baseVersion, manifest)) {
			return undefined;
		}
		if (!fs.existsSync(join(dir, 'out', 'main', 'index.js')) || treeHash(dir) !== manifest.tree) {
			return undefined;
		}
		return manifest;
	} catch {
		return undefined;
	}
}

/** 받아 둔 패치 번호들 (큰 것부터). */
export function patchSeqs(patchesDir: string): number[] {
	try {
		return fs.readdirSync(patchesDir, { withFileTypes: true })
			.filter(entry => entry.isDirectory() && /^\d{1,16}$/.test(entry.name))
			.map(entry => Number(entry.name))
			.sort((a, b) => b - a);
	} catch {
		return [];
	}
}

/**
 * 시작할 때 쓸 패치를 고른다. 지금 코드(builtinSeq)보다 새 것 가운데 가장 새, 망가지지 않은 것.
 * preferPatch: 설치된 코드와 견주지 않고 가장 새 패치를 쓴다. 개발 폴더에서 바로 도는 앙상블은 그 폴더의 out/ 이
 * 빌드할 때마다 바뀌므로, 패치 폴더의 바뀌지 않는 사본으로 돈다 (새 코드는 패치로만 들어온다).
 * 지난번에 시도하다 창이 뜨지 못한 패치(trying)는 여기서 망가진 것으로 적는다.
 */
export function choosePatch(options: { patchesDir: string; builtinSeq: number; baseVersion: InstalledBase; publicKey?: string; preferPatch?: boolean }): { root: string; manifest: IPcPatchManifest } | undefined {
	const { patchesDir, builtinSeq, baseVersion } = options;
	let state = readPatchState(patchesDir);
	if (state.trying !== undefined) {
		markBad(patchesDir, state.trying);
		state = readPatchState(patchesDir);
	}
	for (const seq of patchSeqs(patchesDir)) {
		if ((!options.preferPatch && seq <= builtinSeq) || state.bad.includes(seq)) {
			continue;
		}
		const root = join(patchesDir, String(seq));
		const manifest = readPatchDir(root, baseVersion, options.publicKey);
		if (manifest) {
			return { root, manifest };
		}
	}
	return undefined;
}
