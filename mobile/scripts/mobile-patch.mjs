/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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

function build(privateKeyPem) {
	const shellFile = option('--shell');
	const shell = shellFile ? { ...shellVersion(), bytes: fs.readFileSync(shellFile) } : undefined;
	const minShell = Number(option('--min-shell') ?? 20000);
	return buildPatch({ webRoot, privateKeyPem, minShell, shell });
}

function publish() {
	const privateKeyPem = patchKey();
	const publicKey = publicKeyText(privateKeyPem);
	const config = nasConfig();
	const dir = `${config.updates}/mobile`;
	const local = webInfo(webRoot);
	let remote;
	const current = ssh(config, `cat ${quote(`${dir}/mobile.json`)} 2>/dev/null || true`).trim();
	if (current) {
		try {
			remote = verifyManifest(current, publicKey);
		} catch (error) {
			console.log(`NAS 의 지금 화면 패치를 확인하지 못했습니다(${error.message}). 새로 올립니다.`);
		}
	}
	if (remote && remote.hash === local.hash && !option('--shell')) {
		console.log(`NAS 화면 패치가 이미 최신입니다 (화면 ${remote.ui}).`);
		return;
	}
	if (remote && remote.ui >= local.ui && remote.hash !== local.hash) {
		throw new Error(`화면이 바뀌었는데 화면 번호가 그대로입니다. resources/ensemble-mobile/version.json 의 ui 를 ${remote.ui + 1} 이상으로 올리세요.`);
	}
	const { manifest, mobileJson, files } = build(privateKeyPem);
	ssh(config, `mkdir -p ${quote(dir)} && [ ! -L ${quote(dir)} ] && chmod 700 ${quote(dir)}`);
	for (const file of files) {
		upload(config, `${dir}/${file.name}`, file.bytes);
		console.log(`올림: ${file.name} (${(file.bytes.length / 1024).toFixed(0)} KB)`);
	}
	upload(config, `${dir}/mobile.json`, Buffer.from(mobileJson));
	// 파일을 먼저 제자리에 두고, 정보 파일은 마지막에 바꾼다. 바로 전 패치 파일은 받던 휴대폰을 위해 남긴다.
	const keep = new Set([...files.map(file => file.name), 'mobile.json', remote?.files?.patch?.name, remote?.files?.shell?.name].filter(Boolean));
	const moves = [...files.map(file => file.name), 'mobile.json'].map(name => `mv -f ${quote(`${dir}/${name}.part`)} ${quote(`${dir}/${name}`)}`);
	const prune = `for f in ${quote(dir)}/patch-*.zip ${quote(dir)}/Ensemble.apk ${quote(dir)}/Ensemble-Android-*.apk; do [ -e "$f" ] || continue; case "$(basename "$f")" in ${[...keep].map(quote).join('|')}) ;; *) rm -f "$f";; esac; done`;
	ssh(config, `${moves.join(' && ')} && ${prune}`);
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
