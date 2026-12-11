/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// NAS 에 파일을 올리는 공통 도구 (SSH 키로 접속).
// 접속 정보는 저장소에 두지 않는다: ~/.ensemble/nas.json = { host, port, user, updates, relay? }
//   updates: 중계가 읽는 업데이트 폴더 (NAS 경로). 화면 패치는 그 아래 mobile 폴더에 올린다.
//   relay: 중계 폴더 (없으면 updates 의 두 단계 위). 중계 코드는 그 아래 code 폴더에 올린다.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const home = path.join(os.homedir(), '.ensemble');

export function nasConfig() {
	const file = process.env.ENSEMBLE_NAS_CONFIG || path.join(home, 'nas.json');
	if (!fs.existsSync(file)) {
		throw new Error(`NAS 접속 정보가 없습니다: ${file} ({ host, port, user, updates })`);
	}
	const config = JSON.parse(fs.readFileSync(file, 'utf8'));
	for (const key of ['host', 'port', 'user', 'updates']) {
		if (!config[key]) {
			throw new Error(`${file} 에 ${key} 가 없습니다.`);
		}
	}
	return { ...config, relay: config.relay || path.posix.dirname(path.posix.dirname(config.updates)) };
}

export const quote = text => `'${String(text).replace(/'/g, `'\\''`)}'`;

export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** NAS 에서 명령을 실행한다. input 을 주면 표준 입력으로 보낸다. */
export function ssh(config, command, input) {
	const result = spawnSync('ssh', ['-p', String(config.port), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', `${config.user}@${config.host}`, command], { input, maxBuffer: 1 << 30 });
	if (result.status !== 0) {
		throw new Error(`NAS 명령 실패(${command.slice(0, 60)}…): ${String(result.stderr).split('\n').filter(line => !line.startsWith('**')).join(' ').trim()}`);
	}
	return String(result.stdout);
}

/** 임시 이름(.part)으로 올리고 해시를 맞춰 본다. 제자리로 옮기는 것은 부르는 쪽이 한꺼번에 한다. */
export function upload(config, file, bytes) {
	ssh(config, `rm -f ${quote(`${file}.part`)} && set -C && cat > ${quote(`${file}.part`)}`, bytes);
	const remote = ssh(config, `sha256sum ${quote(`${file}.part`)}`).split(' ')[0];
	if (remote !== sha256(bytes)) {
		throw new Error(`${path.posix.basename(file)} 업로드가 깨졌습니다(해시 불일치).`);
	}
}
