// PC 앱 패치를 만들어 NAS 에 올린다. PC 앱은 다시 설치하지 않고 이 패치를 받아 다음 시작 때 새 코드를 쓴다.
//
//   node scripts/pc-patch.mjs keygen                  패치 서명 키를 만든다(없을 때만). 공개키는 src/core/.../node/pcPatch.ts 에 넣는다.
//   node scripts/pc-patch.mjs build [--bump patch|feature|reinstall] [--min-base X]    앱을 빌드해 .build/pc 에 패치를 만든다.
//       이 개발 폴더에서 돌고 있는 앙상블이 그 패치를 바로 받아, 일하는 세션이 없을 때 끄지 않고 적용한다.
//   node scripts/pc-patch.mjs publish                  로컬에서 만든 패치를 같은 버전으로 NAS updates/pc 에 올린다.
//
// 패치용 빌드는 .build/pc-out 에 한다. 저장소의 out/ 은 건드리지 않는다 (시험 실행이 쓰고, 돌고 있는 앙상블과 섞이지 않게).
//
// 패치에 드는 것: out/ (창·엔진·화면), resources/ensemble-mobile (휴대폰 화면), scripts/task-event.mjs 및 세션 채팅 서버.
// Electron 이나 node_modules 처럼 재설치가 필요한 변경에는 --bump reinstall을 쓴다. 0.x의 최소 설치 버전은 0.0.0으로 고정한다.
// 그보다 낮은 설치에서는 이 패치를 쓰지 않는다.
//
// pc.json = { manifest: "<JSON 글>", signature: "<16진수 DER>" } (ECDSA P-256 + SHA-256, 휴대폰 화면 패치와 같은 모양)
// manifest = { kind: 'pc-patch', seq, published, version, minBase, tree, files: { patch: { name, size, sha256 } }, notes?, uncommitted?, dirty? }
//   notes: 패치 노트 = 만든 때의 최근 커밋 [{ hash, title, at }] (새것부터). uncommitted: 커밋하지 않은 변경도 함께 빌드함. dirty: 그 파일들.
// 서명 키: ~/.ensemble/keys/pc-patch.pem. 잃어버리면 이미 설치된 앱은 새 키로 서명한 패치를 받지 않는다.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { home, nasConfig, quote, ssh, upload } from '../mobile/scripts/nas.mjs';
import { publicKeyText, signManifest, zip } from '../mobile/scripts/patch-bundle.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keyFile = process.env.ENSEMBLE_PC_PATCH_KEY || path.join(home, 'keys', 'pc-patch.pem');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** 패치에 넣을 파일 (저장소 기준 상대 경로, '/' 로 잇는다). */
const PARTS = [
	{ dir: 'out', deep: true },
	{ dir: 'resources/ensemble-mobile', deep: false },
	{ file: 'scripts/task-event.mjs' },
	{ file: 'scripts/session-chat/server.mjs' },
	{ file: 'scripts/session-chat/transport.mjs' },
	{ file: 'scripts/session-chat/bus-daemon.mjs' },
];

function walk(root, relative, deep, out) {
	const full = path.join(root, relative);
	for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
		const name = `${relative}/${entry.name}`;
		if (entry.isDirectory()) {
			if (deep) {
				walk(root, name, deep, out);
			}
		} else if (entry.isFile() && !entry.name.startsWith('.')) {
			out.push(name);
		}
	}
}

/**
 * 패치에 넣을 파일 목록 (이름순). outDir 을 주면 out/ 대신 그 폴더의 빌드 결과를 out/ 으로 넣는다.
 */
export function patchFiles(root, outDir) {
	const names = [];
	for (const part of PARTS) {
		if (part.file) {
			if (fs.existsSync(path.join(root, part.file))) {
				names.push(part.file);
			}
		} else if (part.dir === 'out' && outDir) {
			const built = [];
			if (fs.existsSync(outDir)) {
				walk(outDir, '.', part.deep, built);
			}
			names.push(...built.map(name => `out/${name.slice(2)}`));
		} else if (fs.existsSync(path.join(root, part.dir))) {
			walk(root, part.dir, part.deep, names);
		}
	}
	if (!names.some(name => name === 'out/main/index.js')) {
		throw new Error(`${outDir ?? `${root}/out`}/main/index.js 가 없습니다. 먼저 빌드하세요.`);
	}
	const source = name => outDir && name.startsWith('out/') ? path.join(outDir, ...name.slice(4).split('/')) : path.join(root, ...name.split('/'));
	return names.sort().map(name => ({ name, bytes: fs.readFileSync(source(name)) }));
}

/** 파일 전체의 지문. 이름순으로 "경로\0파일해시\n" 을 이은 SHA-256. 앱(pcPatch.ts 의 treeHash)과 같은 식. */
export function treeHash(files) {
	return sha256(Buffer.from([...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(file => `${file.name}\0${sha256(file.bytes)}\n`).join(''), 'utf8'));
}

/** 패치 묶음을 만들고 서명한다. 돌려주는 files 는 NAS 의 updates/pc 에 올릴 파일 (pc.json 은 마지막에 올린다). */
export function bundlePc({ root, outDir, seq, version, minBase, versionScheme, privateKeyPem, notes, uncommitted, dirty }) {
	if (versionScheme === 2) validateBase(version, minBase);
	const files = patchFiles(root, outDir);
	const bytes = zip(files);
	const name = `patch-${seq}.zip`;
	const manifest = {
		kind: versionScheme === 2 && !version.startsWith('0.') ? 'pc-patch-v2' : 'pc-patch',
		...(versionScheme ? { versionScheme } : {}),
		seq,
		published: new Date(seq).toISOString(),
		version,
		minBase,
		tree: treeHash(files),
		files: { patch: { name, size: bytes.length, sha256: sha256(bytes) } },
		...(notes ? { notes } : {}),
		...(uncommitted ? { uncommitted: true } : {}),
		...(dirty?.length ? { dirty } : {}),
	};
	return { manifest, json: signManifest(manifest, privateKeyPem), files: [{ name, bytes }], count: files.length };
}

/** 패치 서명 키(PEM). 없으면 create 일 때만 만든다. */
function patchKey(create = false) {
	if (!fs.existsSync(keyFile)) {
		if (!create) {
			throw new Error(`PC 패치 서명 키가 없습니다: ${keyFile} (node scripts/pc-patch.mjs keygen)`);
		}
		fs.mkdirSync(path.dirname(keyFile), { recursive: true });
		const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
		fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
		console.log(`PC 패치 서명 키를 만들었습니다: ${keyFile}`);
	}
	return fs.readFileSync(keyFile, 'utf8');
}

function option(name) {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
}

/** 패치용 빌드 폴더. */
const buildDir = path.join(repoRoot, '.build', 'pc-out');

/** 빌드 번호(seq)를 넣어 앱을 .build/pc-out 에 새로 빌드한다. 앱은 이 번호로 지금 코드와 패치 중 새 것을 고른다. */
function buildApp(seq) {
	const cli = path.join(repoRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
	fs.rmSync(buildDir, { recursive: true, force: true });
	const result = spawnSync(process.execPath, [cli, 'build', '--outDir', buildDir], { cwd: repoRoot, env: { ...process.env, ENSEMBLE_BUILD_SEQ: String(seq) }, stdio: 'inherit' });
	if (result.status !== 0) {
		throw new Error('앱 빌드가 실패했습니다.');
	}
}

/** 빌드에 드는 경로 (패치가 커밋하지 않은 변경을 담았는지 볼 곳). */
const BUILD_PATHS = ['src', 'resources', 'scripts', 'package.json', 'electron.vite.config.ts'];

/**
 * 패치 노트: 이 빌드에 든 최근 커밋 (새것부터, 전체 해시) 과, 커밋하지 않은 변경도 함께 빌드했는지·그 파일들.
 * 앱은 지금 쓰는 패치의 노트와 견줘 새 패치에 새로 든 커밋만 보인다. git 을 못 쓰면 노트 없이 만든다.
 * 해시는 전체(%H)로 싣는다. 줄인 해시(%h)는 저장소가 커지면 길이가 바뀌어 같은 커밋을 다르게 본다.
 * 바뀐 파일은 빌드에 드는 경로만, 새로 만든(추적 안 된) 파일까지 본다 (import 되면 빌드에 들어간다).
 */
export function gitNotes(root, limit = 60) {
	const log = spawnSync('git', ['log', `-${limit}`, '--format=%H%x09%ct%x09%s'], { cwd: root, encoding: 'utf8' });
	if (log.status !== 0) {
		return {};
	}
	const notes = log.stdout.split(/\r?\n/).filter(Boolean).map(line => {
		const [hash, at, ...title] = line.split('\t');
		return { hash, at: Number(at) * 1000, title: title.join('\t') };
	});
	const status = spawnSync('git', ['status', '--porcelain', '--', ...BUILD_PATHS], { cwd: root, encoding: 'utf8' });
	const dirty = status.status === 0 ? status.stdout.split(/\r?\n/).filter(Boolean).map(line => line.slice(3).trim()) : [];
	return { notes, uncommitted: dirty.length > 0, dirty: dirty.slice(0, 20) };
}

/** 커밋하지 않은 변경을 담은 패치면 알린다 (올리는 세션이 사용자에게 알리게). */
function warnUncommitted(manifest) {
	if (manifest.uncommitted) {
		console.warn(`주의: 커밋하지 않은 변경도 이 패치에 들었습니다 (${(manifest.dirty ?? []).join(', ')}). 커밋한 상태로 만들려면 깨끗한 작업 트리에서 빌드하세요.`);
	}
}

const packageFile = path.join(repoRoot, 'package.json');
const localPatchDir = path.join(repoRoot, '.build', 'pc');

function versionParts(version) {
	if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error(`세 자리 버전을 확인하세요: ${version}`);
	const parts = version.split('.').map(Number);
	if (!parts.every(Number.isSafeInteger)) throw new Error('버전 숫자가 너무 큽니다.');
	return parts;
}

export function nextPcVersion(current, bump = 'patch') {
	const parts = versionParts(current);
	const index = ['reinstall', 'feature', 'patch'].indexOf(bump);
	if (index === -1) throw new Error('--bump 값은 patch, feature, reinstall 중 하나입니다.');
	parts[index]++;
	parts.fill(0, index + 1);
	const version = parts.join('.');
	versionParts(version);
	return version;
}

function comparePcVersions(left, right) {
	const a = versionParts(left);
	const b = versionParts(right);
	return a.map((value, i) => value - b[i]).find(delta => delta !== 0) ?? 0;
}

function readLocalPatch() {
	const file = path.join(localPatchDir, 'pc.json');
	if (!fs.existsSync(file)) return undefined;
	const json = fs.readFileSync(file, 'utf8');
	const envelope = JSON.parse(json);
	const key = crypto.createPublicKey(patchKey());
	if (!crypto.verify('sha256', Buffer.from(envelope.manifest), key, Buffer.from(envelope.signature, 'hex'))) {
		throw new Error('기존 로컬 패치의 서명을 확인할 수 없습니다.');
	}
	return { json, manifest: JSON.parse(envelope.manifest) };
}

function validateBase(version, minBase) {
	if (comparePcVersions(minBase, version) > 0 || minBase.split('.')[0] !== version.split('.')[0]) {
		throw new Error('최소 설치 버전은 같은 설치 세대이며 패치 버전 이하여야 합니다.');
	}
	if (version.startsWith('0.') && minBase !== '0.0.0') {
		throw new Error('구 설치본과 호환되는 0.x 패치의 최소 설치 버전은 0.0.0입니다. 재설치가 필요하면 --bump reinstall을 사용하세요.');
	}
}

function buildLocal(previous) {
	const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
	const current = previous?.manifest.versionScheme === 2 && comparePcVersions(previous.manifest.version, pkg.version) > 0
		? previous.manifest.version : pkg.version;
	const bump = option('--bump') ?? 'patch';
	const version = nextPcVersion(current, bump);
	const minBase = option('--min-base') ?? `${version.split('.')[0]}.0.0`;
	validateBase(version, minBase);
	const privateKeyPem = patchKey();
	const seq = Math.max(Date.now(), (previous?.manifest.seq ?? 0) + 1);
	buildApp(seq);
	const release = bundlePc({ root: repoRoot, outDir: buildDir, seq, version, minBase, versionScheme: 2, privateKeyPem, ...gitNotes(repoRoot) });
	const { manifest, json, files, count } = release;
	warnUncommitted(manifest);
	const out = localPatchDir;
	fs.mkdirSync(out, { recursive: true });
	// 돌고 있는 앙상블이 이 폴더를 지켜본다. 묶음을 먼저 다 쓰고 정보 파일은 마지막에 한 번에 바꾼다.
	for (const file of files) {
		fs.writeFileSync(path.join(out, `${file.name}.part`), file.bytes);
		fs.renameSync(path.join(out, `${file.name}.part`), path.join(out, file.name));
	}
	fs.writeFileSync(path.join(out, 'pc.json.part'), json);
	fs.renameSync(path.join(out, 'pc.json.part'), path.join(out, 'pc.json'));
	const keep = new Set([...files.map(file => file.name), 'pc.json']);
	for (const name of fs.readdirSync(out)) {
		if (!keep.has(name)) {
			fs.rmSync(path.join(out, name), { recursive: true, force: true });
		}
	}
	console.log(`만들었습니다: ${out} (${manifest.version} · 빌드 ${manifest.seq} · 파일 ${count}개). 이 폴더에서 돌고 있는 앙상블이 받아 일하는 세션이 없을 때 적용합니다.`);
	// 성공한 로컬 패치가 버전의 기준이다. 다른 세션의 패키지 설정 변경도 보존한다.
	const latest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
	latest.version = version;
	fs.writeFileSync(packageFile + '.part', JSON.stringify(latest, null, '\t') + '\n');
	fs.renameSync(packageFile + '.part', packageFile);
	return release;
}

function publish(local) {
	const config = nasConfig();
	const dir = `${config.updates}/pc`;
	let release;
	if (!local || local.manifest.versionScheme !== 2 || option('--bump') || option('--min-base')) {
		release = buildLocal(local);
	} else {
		const { manifest, json } = local;
		validateBase(manifest.version, manifest.minBase);
		const { name, size, sha256: expected } = manifest.files.patch;
		const bytes = fs.readFileSync(path.join(localPatchDir, name));
		if (bytes.length !== size || sha256(bytes) !== expected) throw new Error('배포할 패치 파일이 손상됐습니다.');
		release = { manifest, json, files: [{ name, bytes }] };
	}
	const { manifest, json, files } = release;
	warnUncommitted(manifest);
	const previous = ssh(config, `cat ${quote(`${dir}/pc.json`)} 2>/dev/null || true`).trim();
	const published = previous ? JSON.parse(JSON.parse(previous).manifest) : undefined;
	if (published && (published.seq > manifest.seq || (published.seq === manifest.seq && published.tree !== manifest.tree)
		|| (published.seq !== manifest.seq && published.versionScheme === 2 && comparePcVersions(published.version, manifest.version) >= 0))) {
		throw new Error('배포된 버전이 같거나 더 높습니다. 최신 버전을 기준으로 패치를 다시 만드세요.');
	}
	const previousName = published?.files.patch.name;
	ssh(config, `mkdir -p ${quote(dir)} && [ ! -L ${quote(dir)} ] && chmod 700 ${quote(dir)}`);
	for (const file of files) {
		upload(config, `${dir}/${file.name}`, file.bytes);
		console.log(`올림: ${file.name} (${(file.bytes.length / 1024).toFixed(0)} KB)`);
	}
	upload(config, `${dir}/pc.json`, Buffer.from(json));
	// 파일을 먼저 제자리에 두고, 정보 파일은 마지막에 바꾼다. 바로 전 패치 파일은 받던 PC 를 위해 남긴다.
	const keep = new Set([...files.map(file => file.name), 'pc.json', previousName].filter(Boolean));
	const moves = [...files.map(file => file.name), 'pc.json'].map(name => `mv -f ${quote(`${dir}/${name}.part`)} ${quote(`${dir}/${name}`)}`);
	const prune = `for f in ${quote(dir)}/patch-*.zip; do [ -e "$f" ] || continue; case "$(basename "$f")" in ${[...keep].map(quote).join('|')}) ;; *) rm -f "$f";; esac; done`;
	ssh(config, `${moves.join(' && ')} && ${prune}`);
	console.log(`NAS 에 PC 패치를 올렸습니다: ${manifest.version} · 빌드 ${manifest.seq} (설치 ${manifest.minBase} 이상). PC 앱이 다음 확인 때 받습니다.`);
}

const command = process.argv[2];
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (command === 'keygen') {
		console.log(`앱에 넣을 공개키: ${publicKeyText(patchKey(true))}`);
	} else if (command === 'build' || command === 'publish') {
		if (process.argv.includes('--bump') && !option('--bump')) throw new Error('--bump 값을 지정하세요.');
		fs.mkdirSync(localPatchDir, { recursive: true });
		// Windows 이름 있는 파이프는 빌드 프로세스가 비정상 종료되어도 OS가 해제한다.
		const name = 'ensemble-pc-release-' + sha256(Buffer.from(fs.realpathSync(repoRoot))).slice(0, 20);
		const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name + '.sock');
		const lock = net.createServer(socket => socket.end());
		await new Promise((resolve, reject) => lock.once('error', reject).listen(endpoint, resolve));
		try {
			const local = readLocalPatch();
			if (command === 'publish') publish(local);
			else buildLocal(local);
		} finally {
			lock.close();
		}
	} else {
		console.log('사용: node scripts/pc-patch.mjs keygen | build | publish [--min-base <설치 버전>]');
		process.exitCode = 1;
	}
}
