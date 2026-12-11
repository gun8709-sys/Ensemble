/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 휴대폰 화면 패치 묶음을 만들고 서명한다.
//
// 휴대폰 앱(안드로이드 껍데기)은 화면을 웹으로 그린다. 화면 파일(resources/ensemble-mobile)을 zip 하나로 묶어
// NAS 중계의 updates/mobile 에 올리면, 앱은 다시 설치하지 않고 그 묶음을 받아 화면을 바꾼다.
//
// - mobile.json = { manifest: "<JSON 글>", signature: "<16진수 DER>" }. 서명은 ECDSA P-256 + SHA-256
//   (안드로이드 10(API 29)에도 있는 알고리즘). 개인키는 빌드 PC 의 사용자 폴더에만 두고, 공개키는 앱에 넣는다.
// - manifest = { kind: 'mobile-patch', seq, published, api, ui, hash, minShell, files: { patch, shell? } }
//   api: 화면이 기대하는 PC 쪽 약속 번호. PC 가 같은 번호일 때만 패치 화면을 쓴다.
//   ui: 화면 번호(version.json). 앱은 PC 화면보다 새 번호일 때(또는 같은 내용일 때)만 패치 화면을 쓴다.
//   hash: 화면 파일 전체의 지문(webHash). 앱은 풀어 낸 파일로 다시 계산해 맞춰 본다.
//   minShell: 이 패치를 쓸 수 있는 가장 낮은 앱 versionCode.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** 화면 파일로 받는 이름. PC 의 정적 파일 규칙과 같다. */
const NAME = /^[\w][\w.-]*$/;

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** 화면 폴더의 파일 (이름순). */
export function webFiles(webRoot) {
	return fs.readdirSync(webRoot, { withFileTypes: true })
		.filter(entry => entry.isFile() && NAME.test(entry.name))
		.map(entry => entry.name)
		.sort()
		.map(name => ({ name, bytes: fs.readFileSync(path.join(webRoot, name)) }));
}

/** 화면 파일 전체의 지문. 이름순으로 "이름\0파일해시\n" 을 이어 SHA-256. PC(mobileConnectService)·앱(Patch.java)과 같은 식. */
export function webHash(files) {
	return sha256(Buffer.from(files.map(file => `${file.name}\0${sha256(file.bytes)}\n`).join(''), 'utf8'));
}

/** 화면 폴더의 약속 번호·화면 번호·지문. */
export function webInfo(webRoot) {
	const files = webFiles(webRoot);
	const version = JSON.parse(files.find(file => file.name === 'version.json')?.bytes.toString('utf8') ?? '{}');
	if (!Number.isSafeInteger(version.api) || !Number.isSafeInteger(version.ui)) {
		throw new Error(`${webRoot}/version.json 에 api·ui 번호가 없습니다.`);
	}
	return { api: version.api, ui: version.ui, hash: webHash(files), files };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes) {
	let c = 0xffffffff;
	for (const byte of bytes) {
		c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

/** 가장 단순한 zip (deflate, 폴더 없음). java.util.zip.ZipInputStream 으로 읽는다. 시각은 고정해 같은 내용이면 같은 바이트가 된다. */
export function zip(files) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const file of files) {
		const name = Buffer.from(file.name, 'utf8');
		const data = zlib.deflateRawSync(file.bytes, { level: 9 });
		const crc = crc32(file.bytes);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);         // 풀 때 필요한 버전
		local.writeUInt16LE(0x0800, 6);     // 이름은 UTF-8
		local.writeUInt16LE(8, 8);          // deflate
		local.writeUInt16LE(0, 10);         // 시각 (고정)
		local.writeUInt16LE(0x21, 12);      // 날짜 1980-01-01
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(file.bytes.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		locals.push(local, name, data);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(8, 10);
		central.writeUInt16LE(0, 12);
		central.writeUInt16LE(0x21, 14);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(file.bytes.length, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, name);
		offset += local.length + name.length + data.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

/** P-256 공개키를 앱에 넣을 모양(SPKI DER 의 base64)으로. */
export function publicKeyText(privateKeyPem) {
	return crypto.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' }).toString('base64');
}

/** 서명한 mobile.json 글. */
export function signManifest(manifest, privateKeyPem) {
	const text = JSON.stringify(manifest);
	const signature = crypto.sign('sha256', Buffer.from(text, 'utf8'), privateKeyPem).toString('hex');
	return JSON.stringify({ manifest: text, signature });
}

/** mobile.json 을 확인하고 manifest 를 돌려준다. 서명이 틀리면 오류. 앱이 하는 확인과 같다(시험·배포 확인용). */
export function verifyManifest(mobileJson, publicKeyBase64) {
	const { manifest, signature } = JSON.parse(mobileJson);
	const key = crypto.createPublicKey({ key: Buffer.from(publicKeyBase64, 'base64'), format: 'der', type: 'spki' });
	if (!crypto.verify('sha256', Buffer.from(manifest, 'utf8'), key, Buffer.from(signature, 'hex'))) {
		throw new Error('화면 패치 서명이 맞지 않습니다.');
	}
	const value = JSON.parse(manifest);
	if (value.kind !== 'mobile-patch') {
		throw new Error('화면 패치 정보가 아닙니다.');
	}
	return value;
}

/**
 * 화면 패치 묶음을 만든다. 돌려주는 files 는 NAS 의 updates/mobile 에 올릴 파일 (mobile.json 은 마지막에 올린다).
 * shell: 함께 올릴 앱(APK) { bytes, version, versionCode } — 앱 자체를 바꿔야 할 때만.
 */
export function buildPatch({ webRoot, privateKeyPem, seq = Date.now(), minShell = 20000, shell }) {
	const info = webInfo(webRoot);
	const bytes = zip(info.files);
	const patchName = `patch-${info.ui}-${info.hash.slice(0, 12)}.zip`;
	const manifest = {
		kind: 'mobile-patch',
		seq,
		published: new Date(seq).toISOString(),
		api: info.api,
		ui: info.ui,
		hash: info.hash,
		minShell,
		files: { patch: { name: patchName, size: bytes.length, sha256: sha256(bytes) } },
	};
	const files = [{ name: patchName, bytes }];
	if (shell) {
		// 배포 파일 이름에는 버전을 넣지 않는다(버전은 정보 파일과 앱 정보에 있다).
		const shellName = 'Ensemble.apk';
		manifest.files.shell = { name: shellName, size: shell.bytes.length, sha256: sha256(shell.bytes), version: shell.version, versionCode: shell.versionCode };
		files.push({ name: shellName, bytes: shell.bytes });
	}
	const mobileJson = signManifest(manifest, privateKeyPem);
	return { manifest, mobileJson, files };
}
