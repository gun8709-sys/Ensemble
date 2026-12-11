/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import { join } from '../../../base/common/path.js';
import { writeFileDurable } from './durableFiles.js';

// 모바일 서버가 쓰는 자체 서명 인증서 (ECDSA P-256, SHA-256).
// 공인 인증기관을 쓰지 않는다. 휴대폰은 페어링 때 받은 인증서 지문과 같은 인증서일 때만 접속한다.
// 인증서는 한 번 만들어 계속 쓴다. 바뀌면 휴대폰을 다시 페어링해야 한다.

export interface IMobileCertificate {
	readonly cert: string;
	readonly key: string;
	/** 인증서(DER)의 SHA-256, 16진수 64자. */
	readonly fingerprint: string;
}

// ---- DER 인코딩 ----

function der(tag: number, ...parts: Buffer[]): Buffer {
	const body = Buffer.concat(parts);
	let header: Buffer;
	if (body.length < 0x80) {
		header = Buffer.from([tag, body.length]);
	} else {
		const length: number[] = [];
		for (let rest = body.length; rest > 0; rest >>>= 8) {
			length.unshift(rest & 0xff);
		}
		header = Buffer.from([tag, 0x80 | length.length, ...length]);
	}
	return Buffer.concat([header, body]);
}

const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const OID_ECDSA_SHA256 = der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
const OID_COMMON_NAME = der(0x06, Buffer.from([0x55, 0x04, 0x03]));
const OID_SUBJECT_ALT_NAME = der(0x06, Buffer.from([0x55, 0x1d, 0x11]));

function time(date: Date): Buffer {
	const text = date.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
	// 2050년부터는 네 자리 연도(GeneralizedTime)를 쓴다.
	return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(text.slice(2), 'ascii')) : der(0x18, Buffer.from(text, 'ascii'));
}

/** 자체 서명 인증서를 만든다. */
export function createSelfSignedCertificate(names: readonly string[] = ['ensemble.local', 'localhost'], now = new Date()): IMobileCertificate {
	const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const serial = crypto.randomBytes(16);
	serial[0] = (serial[0] & 0x7f) | 0x01; // 양수이고 앞자리가 0이 아니게
	const name = sequence(der(0x31, sequence(OID_COMMON_NAME, der(0x0c, Buffer.from(names[0], 'utf8')))));
	const notBefore = new Date(now.getTime() - 24 * 3600 * 1000);
	const notAfter = new Date(now.getTime() + 20 * 365 * 24 * 3600 * 1000);
	const altNames = sequence(...names.map(value => der(0x82, Buffer.from(value, 'ascii'))));
	const tbs = sequence(
		der(0xa0, der(0x02, Buffer.from([2]))), // v3
		der(0x02, serial),
		sequence(OID_ECDSA_SHA256),
		name,
		sequence(time(notBefore), time(notAfter)),
		name,
		publicKey.export({ type: 'spki', format: 'der' }),
		der(0xa3, sequence(sequence(OID_SUBJECT_ALT_NAME, der(0x04, altNames)))),
	);
	const signature = crypto.sign('sha256', tbs, privateKey);
	const certificate = sequence(tbs, sequence(OID_ECDSA_SHA256), der(0x03, Buffer.from([0]), signature));
	const pem = `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END CERTIFICATE-----\n`;
	return {
		cert: pem,
		key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
		fingerprint: crypto.createHash('sha256').update(certificate).digest('hex'),
	};
}

export function certificateFingerprint(pem: string): string {
	const body = pem.split('\n').filter(line => line && !line.startsWith('-----')).join('');
	return crypto.createHash('sha256').update(Buffer.from(body, 'base64')).digest('hex');
}

/** 저장된 인증서를 읽고, 없거나 깨졌으면 새로 만들어 저장한다. */
export function loadOrCreateCertificate(dir: string): IMobileCertificate {
	const certPath = join(dir, 'remote-cert.pem');
	const keyPath = join(dir, 'remote-key.pem');
	try {
		const cert = fs.readFileSync(certPath, 'utf8');
		const key = fs.readFileSync(keyPath, 'utf8');
		if (cert.startsWith('-----BEGIN') && key.startsWith('-----BEGIN')) {
			new crypto.X509Certificate(cert); // 읽을 수 없으면 새로 만든다.
			return { cert, key, fingerprint: certificateFingerprint(cert) };
		}
	} catch {
		// 아래에서 새로 만든다.
	}
	const made = createSelfSignedCertificate();
	fs.mkdirSync(dir, { recursive: true });
	// 반쯤 쓴 인증서가 남으면 다음에 새 인증서를 만들어, 연결해 둔 휴대폰이 모두 다시 연결해야 한다. 온전히 쓴 뒤 바꿔 넣는다.
	writeFileDurable(keyPath, made.key, 0o600);
	writeFileDurable(certPath, made.cert);
	return made;
}
