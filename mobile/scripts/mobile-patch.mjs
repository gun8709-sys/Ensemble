// 휴대폰 화면 패치를 만들어 NAS 에 올린다. 휴대폰 앱은 다시 설치하지 않고 이 패치를 받아 화면을 바꾼다.
//
//   node mobile/scripts/mobile-patch.mjs keygen                 패치 서명 키를 만든다(없을 때만). 공개키는 앱을 빌드할 때 넣는다.
//   node mobile/scripts/mobile-patch.mjs build                  .build/mobile/patch 에 만들어만 본다.
//   node mobile/scripts/mobile-patch.mjs publish [--shell <apk>] [--min-shell <versionCode>]
//                                                               NAS updates/mobile 에 올린다. --shell 은 앱 자체가 바뀌었을 때만.
//
// 화면을 바꿨으면 resources/ensemble-mobile/version.json 의 ui 를 올린다. PC 와 맞지 않게 PC 쪽 약속이 바뀌었으면 api 를 올린다.
// 서명 키: ~/.ensemble/keys/mobile-patch.pem (P-256). 잃어버리면 이미 설치된 앱은 새 키로 서명한 패치를 받지 않는다.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { home, nasConfig, quote, ssh, upload } from './nas.mjs';
import { buildPatch, publicKeyText, verifyManifest, webInfo } from './patch-bundle.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const webRoot = path.join(repoRoot, 'resources', 'ensemble-mobile');
const keyFile = process.env.ENSEMBLE_PATCH_KEY || path.join(home, 'keys', 'mobile-patch.pem');

/** 패치 서명 키(PEM). 없으면 create 일 때만 만든다. */
export function patchKey(create = false) {
	if (!fs.existsSync(keyFile)) {
		if (!create) {
			throw new Error(`화면 패치 서명 키가 없습니다: ${keyFile} (node mobile/scripts/mobile-patch.mjs keygen)`);
		}
		fs.mkdirSync(path.dirname(keyFile), { recursive: true });
		const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
		fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
		console.log(`화면 패치 서명 키를 만들었습니다: ${keyFile}`);
	}
	return fs.readFileSync(keyFile, 'utf8');
}

/** 앱 버전 (mobile/android/version.json) 과 versionCode. */
export function shellVersion() {
	const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'mobile', 'android', 'version.json'), 'utf8'));
	const [major, minor, patch] = version.split('.').map(Number);
	return { version, versionCode: major * 10000 + minor * 100 + patch };
}

function option(name) {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
}

export function readShell(file, expected = shellVersion()) {
	const meta = JSON.parse(fs.readFileSync(`${file}.json`, 'utf8'));
	const bytes = fs.readFileSync(file);
	if (!bytes.length || meta.version !== expected.version || meta.versionCode !== expected.versionCode || meta.size !== bytes.length) {
		throw new Error('APK와 빌드 버전 정보가 다릅니다. pnpm mobile:apk로 다시 빌드하세요.');
	}
	return { ...expected, bytes };
}

export function checkShell(previous, replacing, expected = shellVersion()) {
	if (previous && (!Number.isSafeInteger(previous.versionCode) || previous.versionCode > expected.versionCode)) {
		throw new Error('NAS 앱 버전을 확인하세요. 이전 버전으로 덮어쓸 수 없습니다.');
	}
	if (!replacing && (previous?.version !== expected.version || previous.versionCode !== expected.versionCode
		|| previous.name !== 'Ensemble.apk' || !Number.isSafeInteger(previous.size) || previous.size <= 0 || !/^[a-f0-9]{64}$/.test(previous.sha256))) {
		throw new Error('NAS의 APK 배포 정보가 없거나 현재 버전과 다릅니다. --shell .build/mobile/Ensemble.apk를 지정하세요.');
	}
}

function build(privateKeyPem, existingShell) {
	const shellFile = option('--shell');
	if (process.argv.includes('--shell') && !shellFile) throw new Error('--shell 뒤에 APK 경로를 지정하세요.');
	const shell = shellFile ? readShell(shellFile) : undefined;
	const minShell = Number(option('--min-shell') ?? 20000);
	return buildPatch({ webRoot, privateKeyPem, minShell, shell, existingShell });
}

function publish() {
	const privateKeyPem = patchKey();
	const publicKey = publicKeyText(privateKeyPem);
	const config = nasConfig();
	const dir = `${config.updates}/mobile`;
	const local = webInfo(webRoot);
	const info = quote(`${dir}/mobile.json`);
	const current = ssh(config, `if [ -f ${info} ]; then cat ${info}; fi`);
	const remote = current ? verifyManifest(current, publicKey) : undefined;
	const previous = remote?.files?.shell;
	checkShell(previous, !!option('--shell'));
	const apk = quote(`${dir}/Ensemble.apk`);
	function verifyApk(shell) {
		const [size, hash] = ssh(config, `wc -c < ${apk} && sha256sum ${apk}`).trim().split(/\s+/);
		if (Number(size) !== shell.size || hash !== shell.sha256) throw new Error('NAS APK 크기 또는 해시가 배포 정보와 다릅니다.');
	}
	if (!option('--shell')) verifyApk(previous);
	if (remote && remote.hash === local.hash && !option('--shell')) {
		console.log(`NAS 화면 패치가 이미 최신입니다 (화면 ${remote.ui}).`);
		return;
	}
	if (remote && remote.ui >= local.ui && remote.hash !== local.hash) {
		throw new Error(`화면이 바뀌었는데 화면 번호가 그대로입니다. resources/ensemble-mobile/version.json 의 ui 를 ${remote.ui + 1} 이상으로 올리세요.`);
	}
	const { manifest, mobileJson, files } = build(privateKeyPem, previous);
	ssh(config, `mkdir -p ${quote(dir)} && [ ! -L ${quote(dir)} ] && chmod 700 ${quote(dir)}`);
	const prefix = `${dir}/.upload-${crypto.randomUUID()}-`;
	for (const file of files) {
		upload(config, prefix + file.name, file.bytes);
		console.log(`올림: ${file.name} (${(file.bytes.length / 1024).toFixed(0)} KB)`);
	}
	upload(config, prefix + 'mobile.json', Buffer.from(mobileJson));
	// 파일을 먼저 제자리에 두고, 정보 파일은 마지막에 바꾼다. 바로 전 패치 파일은 받던 휴대폰을 위해 남긴다.
	const keep = new Set([...files.map(file => file.name), 'mobile.json', remote?.files?.patch?.name, remote?.files?.shell?.name].filter(Boolean));
	const moves = [...files.map(file => file.name), 'mobile.json'].map(name => `mv -f ${quote(prefix + name + '.part')} ${quote(`${dir}/${name}`)}`);
	const prune = `for f in ${quote(dir)}/patch-*.zip ${quote(dir)}/Ensemble.apk ${quote(dir)}/Ensemble-Android-*.apk; do [ -e "$f" ] || continue; case "$(basename "$f")" in ${[...keep].map(quote).join('|')}) ;; *) rm -f "$f";; esac; done`;
	const unchanged = current ? `test "$(sha256sum ${info} | cut -d ' ' -f1)" = ${crypto.createHash('sha256').update(current).digest('hex')}` : `test ! -e ${info}`;
	const lock = quote(`${dir}/.publish-lock`);
	ssh(config, `mkdir ${lock} || exit 1; trap ${quote(`rmdir ${lock}`)} EXIT; ${unchanged} && ${moves.join(' && ')} && ${prune}`);
	const published = verifyManifest(ssh(config, `cat ${info}`), publicKey);
	if (published.seq !== manifest.seq || published.files.shell?.sha256 !== manifest.files.shell.sha256) throw new Error('게시된 APK 정보가 예상과 다릅니다.');
	checkShell(published.files.shell, false);
	verifyApk(published.files.shell);
	console.log(`NAS 에 화면 패치를 올렸습니다: 화면 ${manifest.ui} · 약속 ${manifest.api}${manifest.files.shell ? ` · 앱 ${manifest.files.shell.version}` : ''}. 휴대폰 앱이 다음 연결 때 받습니다.`);
}

const command = process.argv[2];
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (command === 'keygen') {
		console.log(`앱에 넣을 공개키: ${publicKeyText(patchKey(true))}`);
	} else if (command === 'build') {
		const { manifest, mobileJson, files } = build(patchKey());
		const out = path.join(repoRoot, '.build', 'mobile', 'patch');
		fs.mkdirSync(out, { recursive: true });
		for (const file of files) {
			fs.writeFileSync(path.join(out, file.name), file.bytes);
		}
		fs.writeFileSync(path.join(out, 'mobile.json'), mobileJson);
		console.log(`만들었습니다: ${out} (화면 ${manifest.ui} · 약속 ${manifest.api} · ${files.map(file => file.name).join(', ')})`);
	} else if (command === 'publish') {
		publish();
	} else {
		console.log('사용: node mobile/scripts/mobile-patch.mjs keygen | build | publish [--shell <apk>] [--min-shell <versionCode>]');
		process.exitCode = 1;
	}
}
