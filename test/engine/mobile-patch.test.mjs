// 휴대폰 화면 패치: 앱을 다시 설치하지 않고 NAS 중계에서 화면 묶음을 받아 바꾼다.
// 묶음 만들기·서명(mobile/scripts/patch-bundle.mjs), 중계의 PPAT 통로(mobile/relay/ensemble-relay.mjs),
// PC 가 알려 주는 화면 정보(/remote/hello), 앱 쪽 서명 확인·풀기(PatchFormat.java, JDK 가 있을 때)를 본다.

import assert from 'node:assert/strict';
import { checkShell, readShell } from '../../mobile/scripts/mobile-patch.mjs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, freePort, openHub, post, removeDir, repoRoot, until } from './helpers.mjs';

const bundle = await import(new URL('../../mobile/scripts/patch-bundle.mjs', import.meta.url).href);
const { createRelay, deviceKey, hmac, relayId } = await import(new URL('../../mobile/relay/ensemble-relay.mjs', import.meta.url).href);
const { verifyCode } = await import(new URL('../../mobile/relay/loader.mjs', import.meta.url).href);
const { signRelay } = await import(new URL('../../mobile/scripts/publish-relay.mjs', import.meta.url).href);
const { MobileConnectCore, mobileWebInfo } = await import(compiled('sessionHub/node/mobileConnectService.js'));

const webRoot = join(repoRoot, 'resources', 'ensemble-mobile');
const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKey = bundle.publicKeyText(privateKeyPem);

/** 시험용 화면 폴더. */
async function sampleWeb(ui = 3) {
	const dir = await mkdtemp(join(tmpdir(), 'ensemble-web-'));
	await writeFile(join(dir, 'index.html'), '<!DOCTYPE html><title>앙상블</title><script src="/m/app.js"></script>');
	await writeFile(join(dir, 'app.js'), `console.log('화면 ${ui}');\n`.repeat(200));
	await writeFile(join(dir, 'app.css'), 'body { color: red; }\n');
	await writeFile(join(dir, 'version.json'), JSON.stringify({ api: 1, ui }));
	await writeFile(join(dir, '.숨김'), '묶지 않는다');
	await mkdir(join(dir, 'sub'));
	return dir;
}

describe('화면 패치 묶음', () => {
	test('화면을 연속으로 올려도 서명된 앱 정보를 유지하고 새 APK로 교체할 수 있다', async t => {
		const web = await sampleWeb();
		t.after(() => removeDir(web));
		const expected = { version: '2.1.16', versionCode: 20116 };
		const shell = { ...expected, bytes: Buffer.from('apk') };
		const make = options => bundle.buildPatch({ webRoot: web, privateKeyPem, ...options });
		const original = make({ shell }).manifest.files.shell;
		let previous = original;
		for (const ui of [4, 5]) {
			await writeFile(join(web, 'version.json'), JSON.stringify({ api: 1, ui }));
			checkShell(previous, false, expected);
			const release = make({ existingShell: previous });
			assert.equal(release.files.length, 1);
			previous = bundle.verifyManifest(release.mobileJson, publicKey).files.shell;
			assert.deepEqual(previous, original);
		}
		const updated = make({ existingShell: previous, shell: { ...shell, version: '2.1.17', versionCode: 20117 } });
		assert.equal(bundle.verifyManifest(updated.mobileJson, publicKey).files.shell.versionCode, 20117);
		assert.throws(() => checkShell(undefined, false, expected), /--shell/);
		assert.throws(() => checkShell({ ...previous, sha256: '' }, false, expected), /--shell/);
		assert.throws(() => checkShell(updated.manifest.files.shell, true, expected), /이전 버전/);
	});

	test('APK 옆의 빌드 정보가 파일 크기 및 배포 버전과 일치해야 한다', async t => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-apk-'));
		t.after(() => removeDir(dir));
		const file = join(dir, 'Ensemble.apk');
		const expected = { version: '2.1.16', versionCode: 20116 };
		await writeFile(file, 'apk');
		assert.throws(() => readShell(file, expected), /ENOENT/);
		await writeFile(file + '.json', JSON.stringify({ ...expected, size: 3 }));
		assert.equal(readShell(file, expected).versionCode, 20116);
		assert.throws(() => readShell(file, { ...expected, versionCode: 20117 }), /빌드 버전/);
		await writeFile(file, 'different');
		assert.throws(() => readShell(file, expected), /빌드 버전/);
	});

	test('화면 파일을 묶고 서명한다. 서명·내용이 바뀌면 받지 않는다', async () => {
		const dir = await sampleWeb();
		try {
			const { manifest, mobileJson, files } = bundle.buildPatch({ webRoot: dir, privateKeyPem, seq: 1_700_000_000_000, minShell: 20000 });
			const info = bundle.webInfo(dir);
			assert.deepEqual({ ...manifest, files: Object.keys(manifest.files) }, {
				kind: 'mobile-patch', seq: 1_700_000_000_000, published: '2023-11-14T22:13:20.000Z', api: 1, ui: 3, hash: info.hash, minShell: 20000, files: ['patch'],
			});
			assert.deepEqual(info.files.map(file => file.name), ['app.css', 'app.js', 'index.html', 'version.json']);
			assert.equal(files[0].name, `patch-3-${info.hash.slice(0, 12)}.zip`);
			assert.deepEqual(bundle.verifyManifest(mobileJson, publicKey), manifest);
			const forged = JSON.parse(mobileJson);
			forged.manifest = forged.manifest.replace('"ui":3', '"ui":9');
			assert.throws(() => bundle.verifyManifest(JSON.stringify(forged), publicKey), /서명이 맞지 않습니다/);
			const other = bundle.publicKeyText(crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
			assert.throws(() => bundle.verifyManifest(mobileJson, other), /서명이 맞지 않습니다/);
			// 같은 내용이면 같은 바이트 (시각을 고정한 zip).
			assert.ok(bundle.zip(info.files).equals(files[0].bytes));
		} finally {
			await removeDir(dir);
		}
	});

	test('PC 가 알려 주는 화면 지문은 패치 묶음의 지문과 같은 식이다', () => {
		const pc = mobileWebInfo(webRoot);
		const patch = bundle.webInfo(webRoot);
		assert.deepEqual(pc, { api: patch.api, ui: patch.ui, hash: patch.hash });
		assert.ok(pc.api >= 1 && pc.ui >= 1);
	});

	test('중계 코드 서명은 NAS 의 시작 프로그램이 받는 모양이다', () => {
		const { privateKey: relayKey, publicKey: relayPublic } = crypto.generateKeyPairSync('ed25519');
		const code = fs.readFileSync(join(repoRoot, 'mobile', 'relay', 'ensemble-relay.mjs'));
		const publicHex = relayPublic.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
		const checked = verifyCode(code, signRelay(code, relayKey, 42), publicHex);
		assert.deepEqual([checked.error, checked.seq], [undefined, 42]);
		assert.match(verifyCode(Buffer.concat([code, Buffer.from('\n')]), signRelay(code, relayKey, 42), publicHex).error, /다릅니다/);
	});
});

/** 앱의 PatchFormat.java 를 PC 의 JDK 로 돌린다. JAVA_HOME 이 없으면 건너뛴다. */
const javac = process.env.JAVA_HOME && join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac');

describe('휴대폰 앱의 패치 확인 (PatchFormat.java)', { skip: !javac || !fs.existsSync(javac) ? 'JAVA_HOME 의 JDK 가 없음' : false }, () => {
	let work;
	let classes;

	before(async () => {
		work = await mkdtemp(join(tmpdir(), 'ensemble-java-'));
		classes = join(work, 'classes');
		const source = join(repoRoot, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'aicompany', 'mobile', 'PatchFormat.java');
		const check = join(work, 'Check.java');
		await writeFile(check, [
			'package com.aicompany.mobile;',
			'import java.io.File;',
			'import java.nio.file.Files;',
			'public class Check {',
			'    public static void main(String[] a) throws Exception {',
			'        String manifest = new String(Files.readAllBytes(new File(a[1]).toPath()), "UTF-8");',
			'        if (a[0].equals("verify")) { System.out.println(PatchFormat.verify(manifest, a[2], a[3])); return; }',
			'        try { PatchFormat.unzip(new File(a[1]), new File(a[2])); System.out.println(PatchFormat.webHash(new File(a[2])) + " " + String.join(",", PatchFormat.names(new File(a[2])))); }',
			'        catch (Exception e) { System.out.println("거부: " + e.getMessage()); }',
			'    }',
			'}',
		].join('\n'));
		const result = spawnSync(javac, ['-encoding', 'UTF-8', '-d', classes, source, check], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stderr);
	});

	after(async () => {
		await removeDir(work);
	});

	const java = (...args) => spawnSync(join(process.env.JAVA_HOME, 'bin', 'java'), ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', classes, 'com.aicompany.mobile.Check', ...args], { encoding: 'utf8' }).stdout.trim();

	test('Node 가 만든 서명을 앱이 확인하고, 묶음을 풀어 같은 지문을 얻는다', async () => {
		const dir = await sampleWeb(5);
		try {
			const { manifest, mobileJson, files } = bundle.buildPatch({ webRoot: dir, privateKeyPem });
			const { manifest: text, signature } = JSON.parse(mobileJson);
			await writeFile(join(work, 'manifest.txt'), text);
			assert.equal(java('verify', join(work, 'manifest.txt'), signature, publicKey), 'true');
			await writeFile(join(work, 'forged.txt'), text.replace('"ui":5', '"ui":6'));
			assert.equal(java('verify', join(work, 'forged.txt'), signature, publicKey), 'false');
			await writeFile(join(work, 'patch.zip'), files[0].bytes);
			assert.equal(java('unzip', join(work, 'patch.zip'), join(work, 'out')), `${manifest.hash} app.css,app.js,index.html,version.json`);
		} finally {
			await removeDir(dir);
		}
	});

	test('폴더나 이상한 이름이 든 묶음은 풀지 않는다', async () => {
		for (const [name, bad] of [['dir.zip', 'sub/app.js'], ['up.zip', '..'], ['meta.zip', 'meta.json']]) {
			await writeFile(join(work, name), bundle.zip([{ name: 'index.html', bytes: Buffer.from('ok') }, { name: bad, bytes: Buffer.from('x') }]));
			assert.match(java('unzip', join(work, name), join(work, `out-${name}`)), /^거부: 패치 묶음에 받을 수 없는 파일이 있습니다/, bad);
		}
	});
});

// ---- 중계의 화면 패치 통로 ----

const secret = 's'.repeat(64);
const pcId = relayId(secret);
const device = 'phone-1';
const nonce = () => crypto.randomBytes(12).toString('hex');
/** 중계의 시계. 받기 간격을 기다리지 않으려고 시험이 앞으로 돌린다(휴대폰이 보내는 시각도 이 시계를 따른다). */
let clock = Date.now();
const now = () => String(Math.floor(clock / 1000));

/** 중계에 붙어 첫 줄을 보내고, 받은 줄·파일을 차례로 읽게 한다. */
async function dial(port, line) {
	const socket = net.connect(port, '127.0.0.1');
	await new Promise((resolve, reject) => {
		socket.once('connect', resolve);
		socket.once('error', reject);
	});
	let buffer = Buffer.alloc(0);
	const waiters = [];
	let ended = false;
	const pump = () => {
		while (waiters.length) {
			const waiter = waiters[0];
			if (waiter.bytes !== undefined) {
				if (buffer.length < waiter.bytes && !ended) {
					return;
				}
				waiters.shift().resolve(buffer.subarray(0, waiter.bytes));
				buffer = buffer.subarray(waiter.bytes);
				continue;
			}
			const at = buffer.indexOf(10);
			if (at < 0) {
				if (ended) {
					waiters.shift().resolve(null);
					continue;
				}
				return;
			}
			waiters.shift().resolve(buffer.subarray(0, at).toString('utf8'));
			buffer = buffer.subarray(at + 1);
		}
	};
	socket.on('data', chunk => {
		buffer = Buffer.concat([buffer, chunk]);
		pump();
	});
	socket.on('close', () => {
		ended = true;
		pump();
	});
	socket.on('error', () => { });
	socket.write(line);
	return {
		socket,
		line: () => new Promise(resolve => { waiters.push({ resolve }); pump(); }),
		bytes: count => new Promise(resolve => { waiters.push({ bytes: count, resolve }); pump(); }),
		send: text => socket.write(text),
		close: () => socket.destroy(),
	};
}

function hello(kind, { mac, pc = pcId, phone = device } = {}) {
	const ts = now();
	const once = nonce();
	return `ENS1 ${kind} ${pc} ${phone} ${ts} ${once} ${mac ?? hmac(deviceKey(secret, pc, phone), `${kind.toLowerCase()}|${pc}|${phone}|${ts}|${once}`)}\n`;
}

describe('중계의 화면 패치 통로 (PPAT)', () => {
	let dir;
	let server;
	let port;
	let published;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ensemble-relay-'));
		const updates = join(dir, 'updates');
		await mkdir(join(updates, 'mobile'), { recursive: true });
		// 옛 앱 받기(PAPK)가 쓰는 release.json 도 그대로 둔다.
		await writeFile(join(updates, 'Ensemble-Android.apk'), 'old-apk');
		await writeFile(join(updates, 'release.json'), JSON.stringify({ manifest: JSON.stringify({ version: '0.8.41', files: { android: { name: 'Ensemble-Android.apk', size: 7, sha256: 'x' } } }), signature: '00' }));
		const web = await sampleWeb(4);
		published = bundle.buildPatch({ webRoot: web, privateKeyPem, shell: { bytes: Buffer.from('new-shell-apk'), version: '2.0.1', versionCode: 20001 } });
		await removeDir(web);
		for (const file of published.files) {
			await writeFile(join(updates, 'mobile', file.name), file.bytes);
		}
		await writeFile(join(updates, 'mobile', 'mobile.json'), published.mobileJson);
		// PC 가 꺼져 있어도 허용 목록은 저장된 켜기 정보로 안다.
		const wakeFile = join(dir, 'wake.json');
		await writeFile(wakeFile, JSON.stringify({ [pcId]: { macs: [], net: '', allow: [device], seen: Date.now() } }));
		({ server } = createRelay({ secret, updates, wakeFile, now: () => clock }));
		port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
	});

	after(async () => {
		server.close();
		await removeDir(dir);
	});

	test('중계: 허용된 기기에 서명된 패치 정보와 묶음·새 앱을 준다', async () => {
		clock += 60_000;
		const phone = await dial(port, hello('PPAT'));
		const first = await phone.line();
		assert.ok(first.startsWith('RELEASE '));
		const manifest = bundle.verifyManifest(Buffer.from(first.slice(8), 'base64').toString('utf8'), publicKey);
		assert.deepEqual(manifest, published.manifest);
		phone.send('GET patch\n');
		const patch = published.files[0].bytes;
		assert.equal(await phone.line(), `FILE ${patch.length}`);
		assert.ok((await phone.bytes(patch.length)).equals(patch));
		phone.close();

		clock += 60_000;
		const again = await dial(port, hello('PPAT'));
		await again.line();
		again.send('GET shell\n');
		assert.equal(await again.line(), 'FILE 13');
		assert.equal((await again.bytes(13)).toString(), 'new-shell-apk');
		again.close();
	});

	test('중계: 패치 통로로는 옛 앱 파일(android)을, 옛 앱 통로(PAPK)로는 패치를 받을 수 없다', async () => {
		clock += 60_000;
		const phone = await dial(port, hello('PPAT'));
		await phone.line();
		phone.send('GET android\n');
		assert.equal(await phone.line(), 'ERR');
		phone.close();
		clock += 60_000;
		const old = await dial(port, hello('PAPK'));
		const first = await old.line();
		assert.equal(JSON.parse(JSON.parse(Buffer.from(first.slice(8), 'base64').toString('utf8')).manifest).version, '0.8.41');
		old.send('GET patch\n');
		assert.equal(await old.line(), 'ERR');
		old.close();
	});

	test('중계: 서명이 틀리거나 허용되지 않은 기기는 끊고, 너무 잦은 확인은 기다리게 한다', async () => {
		clock += 60_000;
		const forged = await dial(port, hello('PPAT', { mac: 'f'.repeat(64) }));
		assert.equal(await forged.line(), null);
		const stranger = await dial(port, hello('PPAT', { phone: 'phone-9' }));
		assert.equal(await stranger.line(), null);
		const first = await dial(port, hello('PPAT'));
		assert.ok((await first.line()).startsWith('RELEASE '));
		first.close();
		const quick = await dial(port, hello('PPAT'));
		assert.equal(await quick.line(), 'WAIT');
	});

	test('중계: NAS 에 화면 패치가 아직 없으면 NONE', async () => {
		fs.renameSync(join(dir, 'updates', 'mobile', 'mobile.json'), join(dir, 'updates', 'mobile', 'mobile.json.off'));
		try {
			clock += 60_000;
			const phone = await dial(port, hello('PPAT'));
			assert.equal(await phone.line(), 'NONE');
		} finally {
			fs.renameSync(join(dir, 'updates', 'mobile', 'mobile.json.off'), join(dir, 'updates', 'mobile', 'mobile.json'));
		}
	});
});

describe('PC 가 알려 주는 화면 정보', () => {
	let hub;
	let mobile;

	before(async () => {
		hub = await openHub();
		mobile = new MobileConnectCore({
			dataDir: join(hub.dir, 'mobile'),
			webRoot,
			attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
			hub: hub.core,
			computerName: 'TEST-PC',
			version: '9.9.9',
			treatLoopbackAsRelayed: false,
			log: () => { },
		});
		await mobile.setPort(await freePort());
		await mobile.setEnabled(true);
		await until(async () => (await mobile.getStatus()).running, '모바일 서버가 열림', 8000);
	});

	after(async () => {
		mobile.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	test('/remote/hello 에 약속 번호·화면 번호·지문이 있어 앱이 패치 화면을 쓸지 고른다', async () => {
		const reply = await post((await mobile.getStatus()).port, '/remote/hello', {});
		const info = bundle.webInfo(webRoot);
		assert.deepEqual(reply.json, { app: 'ensemble', version: '9.9.9', mobileApi: info.api, mobileUi: info.ui, mobileHash: info.hash });
	});
});
