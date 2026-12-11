/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// NAS 중계 코드(mobile/relay/ensemble-relay.mjs)를 서명해 올린다.
//   node mobile/scripts/publish-relay.mjs
//
// NAS 의 중계 시작 프로그램(loader.mjs, 이미지에 고정)은 이미지 안의 공개키로 서명을 확인한 코드만 쓰고,
// 새 코드가 오면 1분 안에 스스로 다시 시작한다. 서명 키는 옛 앙상블(AICompany)의 업데이트 서명 키
// (~/.aicompany/release/ensemble-release-ed25519.pem) 그대로다. 이미지에 든 공개키가 그 키이기 때문이다.
// 올리기 전에 엔진 시험 빌드를 만들고 중계 시험(test/engine/mobile-patch.test.mjs)을 돌려 통과할 때만 올린다.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nasConfig, quote, sha256, ssh, upload } from './nas.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const keyFile = process.env.ENSEMBLE_RELAY_KEY || path.join(os.homedir(), '.aicompany', 'release', 'ensemble-release-ed25519.pem');

/** 중계 코드 서명(relay.sig). loader.mjs 의 verifyCode 가 확인하는 모양. */
export function signRelay(bytes, privateKey, seq = Date.now()) {
	const manifest = JSON.stringify({ kind: 'relay', sha256: sha256(bytes), seq });
	return JSON.stringify({ manifest, signature: crypto.sign(null, Buffer.from(manifest), privateKey).toString('hex') });
}

function main() {
	const config = nasConfig();
	const bytes = fs.readFileSync(path.join(repoRoot, 'mobile', 'relay', 'ensemble-relay.mjs'));
	const code = `${config.relay}/code`;
	const target = `${code}/ensemble-relay.mjs`;
	const current = ssh(config, `mkdir -p ${quote(code)} && [ ! -L ${quote(code)} ] && chmod 755 ${quote(code)} && (sha256sum ${quote(target)} 2>/dev/null || true)`).split(' ')[0].trim();
	if (current === sha256(bytes)) {
		console.log('NAS 중계 코드는 이미 최신입니다.');
		return;
	}
	// 시험 파일이 엔진(.test-out)을 불러오므로 먼저 만든다.
	for (const args of [[path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.test.json'], [path.join(repoRoot, 'scripts', 'build-engine-test.mjs')]]) {
		const build = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8' });
		if (build.status !== 0) {
			throw new Error(`엔진 시험 빌드가 실패해 올리지 않았습니다.\n${String(build.stdout).slice(0, 2000)}`);
		}
	}
	const test = spawnSync(process.execPath, ['--test', '--test-name-pattern=중계', path.join(repoRoot, 'test', 'engine', 'mobile-patch.test.mjs')], { cwd: repoRoot, encoding: 'utf8' });
	if (test.status !== 0) {
		throw new Error(`중계 시험이 실패해 올리지 않았습니다.\n${String(test.stdout).split('\n').filter(line => /✖|fail|Error/.test(line)).slice(0, 10).join('\n')}`);
	}
	const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
	upload(config, target, bytes);
	const sigFile = `${code}/relay.sig`;
	upload(config, sigFile, Buffer.from(signRelay(bytes, privateKey)));
	ssh(config, `chmod 644 ${quote(`${target}.part`)} ${quote(`${sigFile}.part`)} && mv -f ${quote(`${target}.part`)} ${quote(target)} && mv -f ${quote(`${sigFile}.part`)} ${quote(sigFile)}`);
	console.log('NAS 중계 코드를 서명해 올렸습니다. 중계가 1분 안에 새 코드로 다시 시작합니다.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
