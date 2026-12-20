// PC 앱 패치: 다시 설치하지 않고 NAS 중계에서 새 코드를 받아 두었다가 다음 시작 때 쓴다.
// 만들기·서명(scripts/pc-patch.mjs), 풀기·확인·고르기(pcPatch.ts), 중계의 CPAT 통로로 받기(pcPatchService.ts)를 본다.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, removeDir, until } from './helpers.mjs';

const script = await import(new URL('../../scripts/pc-patch.mjs', import.meta.url).href);
const { zip, publicKeyText } = await import(new URL('../../mobile/scripts/patch-bundle.mjs', import.meta.url).href);
const { createRelay } = await import(new URL('../../mobile/relay/ensemble-relay.mjs', import.meta.url).href);
const patch = await import(compiled('sessionHub/node/pcPatch.js'));
const { PcPatchService } = await import(compiled('sessionHub/node/pcPatchService.js'));

const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKey = publicKeyText(privateKeyPem);
const secret = crypto.randomBytes(32).toString('hex');

/** 시험용 앱 폴더 (빌드 결과처럼 생긴 것). */
async function sampleApp(mark = '1', mainMark = mark) {
	const root = await mkdtemp(join(tmpdir(), 'ensemble-app-'));
	await mkdir(join(root, 'out', 'main'), { recursive: true });
	await mkdir(join(root, 'out', 'renderer', 'assets'), { recursive: true });
	await mkdir(join(root, 'resources', 'ensemble-mobile'), { recursive: true });
	await mkdir(join(root, 'scripts'), { recursive: true });
	await writeFile(join(root, 'out', 'main', 'index.js'), `console.log('메인 ${mainMark}');\n`.repeat(50));
	await writeFile(join(root, 'out', 'main', 'engine.js'), `console.log('엔진 ${mark}');\n`);
	await writeFile(join(root, 'out', 'renderer', 'index.html'), '<!DOCTYPE html><title>앙상블</title>');
	await writeFile(join(root, 'out', 'renderer', 'assets', '화면.js'), `export const 표시 = '${mark}';\n`);
	await writeFile(join(root, 'resources', 'ensemble-mobile', 'version.json'), '{"api":2,"ui":3}');
	await writeFile(join(root, 'scripts', 'task-event.mjs'), '// 일감 알림\n');
	await writeFile(join(root, 'scripts', 'pc-patch.mjs'), '// 패치에 넣지 않는 파일\n');
	return root;
}

/** 묶음을 패치 폴더(<patches>/<seq>)에 풀어 둔다. */
function unpack(patchesDir, made) {
	const dir = join(patchesDir, String(made.manifest.seq));
	for (const file of patch.unzipFiles(made.files[0].bytes)) {
		const path = join(dir, ...file.name.split('/'));
		fs.mkdirSync(join(path, '..'), { recursive: true });
		fs.writeFileSync(path, file.bytes);
	}
	fs.writeFileSync(join(dir, 'pc.json'), made.json);
	return dir;
}

test('이전 설치 3.0.0은 새 0세대만, 재설치본은 같은 세대만 받는다', () => {
	const current = version => ({ version, versionScheme: 2 });
	const release = version => ({ version, minBase: version, versionScheme: 2 });
	assert.equal(patch.supportsPatch('3.0.0', release('0.0.0')), true);
	assert.equal(patch.supportsPatch('3.0.0', release('1.0.0')), false);
	assert.equal(patch.supportsPatch('3.0.0', release('3.0.0')), false);
	assert.equal(patch.supportsPatch(current('1.0.0'), release('1.0.0')), true);
	assert.equal(patch.supportsPatch(current('1.0.0'), release('0.0.0')), false);
	assert.equal(patch.supportsPatch(current('3.0.0'), release('3.0.0')), true);
});

describe('PC 패치 묶음', () => {
	let root;

	before(async () => {
		root = await sampleApp();
	});

	after(async () => {
		await removeDir(root);
	});

	test('서명된 새 패치는 설치 세대로 고르고 1세대부터 구 수신기가 거부하는 kind를 쓴다', async () => {
		const patchesDir = await mkdtemp(join(tmpdir(), 'ensemble-generation-'));
		try {
			for (const [seq, version, minBase, kind] of [[100, '0.2.3', '0.0.0', 'pc-patch'], [200, '1.2.3', '1.0.0', 'pc-patch-v2']]) {
				const made = script.bundlePc({ root, seq, version, minBase, versionScheme: 2, privateKeyPem });
				assert.equal(patch.verifyPcManifest(made.json, publicKey).kind, kind);
				unpack(patchesDir, made);
			}
			const select = baseVersion => patch.choosePatch({ patchesDir, builtinSeq: 0, baseVersion, publicKey })?.manifest.version;
			assert.equal(select('3.0.0'), '0.2.3');
			assert.equal(select({ version: '1.0.0', versionScheme: 2 }), '1.2.3');
		} finally {
			await removeDir(patchesDir);
		}
	});

	test('out·휴대폰 화면·일감 스크립트만 묶고, 서명은 앱의 확인과 맞으며 풀면 같은 지문이 된다', async () => {
		const made = script.bundlePc({ root, seq: 1_700_000_000_000, version: '3.0.0', minBase: '3.0.0', privateKeyPem });
		const manifest = patch.verifyPcManifest(made.json, publicKey);
		assert.deepEqual(manifest, made.manifest);
		assert.equal(manifest.kind, 'pc-patch');
		const names = patch.unzipFiles(made.files[0].bytes).map(file => file.name);
		assert.deepEqual(names, ['out/main/engine.js', 'out/main/index.js', 'out/renderer/assets/화면.js', 'out/renderer/index.html', 'resources/ensemble-mobile/version.json', 'scripts/task-event.mjs']);
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		try {
			const dir = unpack(patches, made);
			assert.equal(patch.treeHash(dir), manifest.tree);
			assert.deepEqual(patch.readPatchDir(dir, '3.0.0', publicKey), manifest);
			assert.equal(patch.readPatchDir(dir, '2.9.0', publicKey), undefined, '설치 버전이 낮으면 쓰지 않는다');
		} finally {
			await removeDir(patches);
		}
	});

	test('구 설치본이 잘못 허용할 수 있는 최소 설치 버전의 0세대 패치는 거부한다', () => {
		assert.throws(() => script.bundlePc({ root, seq: 300, version: '0.2.3', minBase: '0.1.0', versionScheme: 2, privateKeyPem }), /최소 설치 버전은 0.0.0/);
		const made = script.bundlePc({ root, seq: 300, version: '0.2.3', minBase: '0.0.0', versionScheme: 2, privateKeyPem });
		const manifest = JSON.stringify({ ...made.manifest, minBase: '0.1.0' });
		const signature = crypto.sign('sha256', Buffer.from(manifest), privateKeyPem).toString('hex');
		assert.throws(() => patch.verifyPcManifest(JSON.stringify({ manifest, signature }), publicKey), /PC 패치 정보가 아닙니다/);
	});

	test('다른 키로 서명했거나 휴대폰 화면 패치 정보면 받지 않는다', () => {
		const made = script.bundlePc({ root, seq: 1_700_000_000_001, version: '3.0.0', minBase: '3.0.0', privateKeyPem });
		const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
		assert.throws(() => patch.verifyPcManifest(made.json, publicKeyText(other)), /서명이 맞지 않습니다/);
		const { manifest } = JSON.parse(made.json);
		const mobile = JSON.stringify({ ...JSON.parse(manifest), kind: 'mobile-patch' });
		const signed = JSON.stringify({ manifest: mobile, signature: crypto.sign('sha256', Buffer.from(mobile), privateKeyPem).toString('hex') });
		assert.throws(() => patch.verifyPcManifest(signed, publicKey), /PC 패치 정보가 아닙니다/);
	});

	test('묶음 안에 폴더 밖으로 나가는 이름이 있으면 풀지 않는다', () => {
		for (const name of ['../밖.js', 'out/../../밖.js', '/절대.js', 'C:/드라이브.js', 'out\\뒤.js']) {
			assert.throws(() => patch.unzipFiles(zip([{ name, bytes: Buffer.from('x') }])), /쓸 수 없는 이름/, name);
		}
		assert.throws(() => patch.unzipFiles(Buffer.from('zip 아님')), /zip 이 아닙니다/);
	});

	test('버전은 앞의 세 숫자로 견준다', () => {
		assert.ok(patch.compareVersions('3.0.0', '3.0.0') === 0);
		assert.ok(patch.compareVersions('3.10.0', '3.9.9') > 0);
		assert.ok(patch.compareVersions('2.9.9', '3.0.0') < 0);
	});
});

describe('시작할 때 패치 고르기', () => {
	let root;
	let patches;
	const made = {};

	before(async () => {
		root = await sampleApp();
		patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		for (const seq of [100, 200, 300]) {
			made[seq] = script.bundlePc({ root, seq, version: '3.0.0', minBase: '3.0.0', privateKeyPem });
			unpack(patches, made[seq]);
		}
		made[400] = script.bundlePc({ root, seq: 400, version: '3.1.0', minBase: '3.1.0', privateKeyPem });
		unpack(patches, made[400]);
		// 300 은 풀린 파일이 바뀌었다.
		fs.appendFileSync(join(patches, '300', 'out', 'main', 'index.js'), '// 바뀜\n');
	});

	after(async () => {
		await removeDir(root);
		await removeDir(patches);
	});

	test('설치된 코드보다 새 것 가운데 서명·지문·설치 버전이 맞는 가장 새 것을 고른다', () => {
		const chosen = patch.choosePatch({ patchesDir: patches, builtinSeq: 50, baseVersion: '3.0.0', publicKey });
		assert.equal(chosen.manifest.seq, 200, '400 은 설치 버전이 낮아서, 300 은 지문이 달라서 건너뛴다');
		assert.equal(chosen.root, join(patches, '200'));
		assert.equal(patch.choosePatch({ patchesDir: patches, builtinSeq: 50, baseVersion: '3.1.0', publicKey }).manifest.seq, 400);
		assert.equal(patch.choosePatch({ patchesDir: patches, builtinSeq: 500, baseVersion: '3.1.0', publicKey }), undefined, '설치된 코드가 더 새면 쓰지 않는다');
	});

	test('개발 폴더에서 바로 도는 앙상블은 설치된 코드와 견주지 않고 가장 새 패치로 돈다', () => {
		assert.equal(patch.choosePatch({ patchesDir: patches, builtinSeq: 500, baseVersion: '3.0.0', publicKey, preferPatch: true }).manifest.seq, 200);
	});

	test('창이 뜨면 시도 표시를 지우고, 뜨지 못한 채 다시 시작하면 그 패치는 다시 쓰지 않는다', () => {
		patch.markTrying(patches, 200);
		patch.confirmPatch(patches, 200);
		assert.equal(patch.readPatchState(patches).trying, undefined);
		assert.equal(patch.choosePatch({ patchesDir: patches, builtinSeq: 50, baseVersion: '3.0.0', publicKey }).manifest.seq, 200);

		patch.markTrying(patches, 200);
		const next = patch.choosePatch({ patchesDir: patches, builtinSeq: 50, baseVersion: '3.0.0', publicKey });
		assert.equal(next.manifest.seq, 100, '망가진 200 대신 그 전 패치를 쓴다');
		assert.deepEqual(patch.readPatchState(patches).bad, [200]);
		assert.equal(patch.readPatchState(patches).trying, undefined);
	});
});

describe('앱 바깥 틀 지문', () => {
	test('빌드 번호만 다르면 같고, 메인 코드나 메인이 부르는 chunk 가 바뀌면 다르다', async () => {
		const make = async (seq, chunk = '공용 1', main = '창 띄우기') => {
			const root = await mkdtemp(join(tmpdir(), 'ensemble-shell-'));
			await mkdir(join(root, 'out', 'main', 'chunks'), { recursive: true });
			await mkdir(join(root, 'out', 'preload'), { recursive: true });
			await writeFile(join(root, 'out', 'main', 'index.js'), `const build = ${seq % 2 ? seq : '0x' + seq.toString(16)};\nrequire("./chunks/pcPatch-a.js");\nconsole.log('${main}');\n`);
			await writeFile(join(root, 'out', 'main', 'chunks', 'pcPatch-a.js'), `require("./util-b.js");\nmodule.exports = '${chunk}';\n`);
			await writeFile(join(root, 'out', 'main', 'chunks', 'util-b.js'), `module.exports = 1;\n`);
			await writeFile(join(root, 'out', 'main', 'engine.js'), `console.log('엔진 ${seq}');\n`);
			await writeFile(join(root, 'out', 'preload', 'index.js'), `// 다리 ${chunk}\n`);
			return root;
		};
		const roots = [await make(1_700_000_000_001), await make(1_700_000_000_002), await make(1_700_000_000_003, '공용 2'), await make(1_700_000_000_004, '공용 1', '트레이')];
		try {
			const [same, other, chunk, main] = [patch.shellHash(roots[0], 1_700_000_000_001), patch.shellHash(roots[1], 1_700_000_000_002), patch.shellHash(roots[2], 1_700_000_000_003), patch.shellHash(roots[3], 1_700_000_000_004)];
			assert.equal(same, other, '빌드 번호와 엔진만 다르면 같은 바깥 틀');
			assert.notEqual(same, chunk, '메인이 부르는 chunk 가 바뀌면 다르다');
			assert.notEqual(same, main);
			fs.writeFileSync(join(roots[1], 'out', 'main', 'chunks', 'util-b.js'), 'module.exports = 2;\n');
			assert.notEqual(patch.shellHash(roots[1], 1_700_000_000_002), same, 'chunk 가 부르는 chunk 도 본다');
			assert.equal(patch.shellHash(join(roots[0], '없음'), 1), undefined);
			assert.equal(patch.preloadHash(roots[0]), patch.preloadHash(roots[1]));
			assert.notEqual(patch.preloadHash(roots[0]), patch.preloadHash(roots[2]));
		} finally {
			for (const root of roots) {
				await removeDir(root);
			}
		}
	});
});

describe('개발 폴더의 패치를 받아 끄지 않고 적용하기', () => {
	let base;
	let newer;
	let other;

	before(async () => {
		base = await sampleApp('1');
		// 엔진·화면만 바뀐 새 코드와, 메인(바깥 틀)까지 바뀐 새 코드.
		newer = await sampleApp('새 화면', '1');
		other = await sampleApp('새 틀', '새 틀');
	});

	after(async () => {
		await removeDir(base);
		await removeDir(newer);
		await removeDir(other);
	});

	/** scripts/pc-patch.mjs build 처럼 로컬 패치 폴더에 놓는다. */
	function place(localDir, made) {
		fs.mkdirSync(localDir, { recursive: true });
		for (const file of made.files) {
			fs.writeFileSync(join(localDir, file.name), file.bytes);
		}
		fs.writeFileSync(join(localDir, 'pc.json'), made.json);
	}

	const open = (patches, localDir, extra = {}) => new PcPatchService({
		patchesDir: patches,
		current: { version: '3.0.0', build: 1000, patched: false },
		baseVersion: '3.0.0',
		getRelay: () => ({ host: '', lanHost: '', port: 0, secret: '', previousSecret: undefined, enabled: false }),
		publicKey,
		autoCheck: true,
		localDir,
		shell: patch.shellHash(base, 1000),
		autoApply: true,
		quietMs: 60,
		pollMs: 20,
		log: () => { },
		...extra,
	});

	test('개발 폴더에 놓인 새 패치를 받고, 바깥 틀이 같으면 일하는 세션이 없어진 뒤 적용을 부탁한다', async () => {
		const temp = await mkdtemp(join(tmpdir(), 'ensemble-local-'));
		const patches = join(temp, 'patches');
		const localDir = join(temp, '.build', 'pc');
		let busy = 1;
		const requested = [];
		const updater = open(patches, localDir, { busyCount: () => busy, requestApply: seq => requested.push(seq) });
		try {
			await new Promise(resolve => setTimeout(resolve, 60));
			assert.equal((await updater.getStatus()).state, 'idle', '아직 패치가 없다');
			// 서명이 틀린 것은 받지 않는다.
			const wrongKey = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
			place(localDir, script.bundlePc({ root: newer, seq: 1500, version: '3.0.0', minBase: '3.0.0', privateKeyPem: wrongKey }));
			await new Promise(resolve => setTimeout(resolve, 80));
			assert.equal((await updater.getStatus()).ready, undefined);

			place(localDir, script.bundlePc({ root: newer, seq: 2000, version: '3.0.1', minBase: '3.0.0', privateKeyPem }));
			const ready = await until(async () => (await updater.getStatus()).ready ? updater.getStatus() : undefined, '로컬 패치 받음');
			assert.deepEqual([ready.state, ready.ready, ready.apply], ['ready', { version: '3.0.1', build: 2000 }, { mode: 'hot', busy: 1, requested: false, auto: true }]);
			assert.equal(fs.readFileSync(join(patches, '2000', 'out', 'renderer', 'assets', '화면.js'), 'utf8'), "export const 표시 = '새 화면';\n");
			// 일하는 세션이 있으면 기다린다.
			await new Promise(resolve => setTimeout(resolve, 150));
			assert.deepEqual(requested, []);
			busy = 0;
			await until(() => requested.length === 1, '적용 부탁');
			assert.deepEqual([requested, (await updater.getStatus()).apply.requested], [[2000], true]);
		} finally {
			updater.dispose();
			await removeDir(temp);
		}
	});

	test('바깥 틀이 바뀐 패치는 저절로 적용하지 않고 다시 시작하라고 한다. 바로 적용은 일하는 중에도 부탁한다', async () => {
		const temp = await mkdtemp(join(tmpdir(), 'ensemble-local-'));
		const patches = join(temp, 'patches');
		const localDir = join(temp, '.build', 'pc');
		const requested = [];
		const updater = open(patches, localDir, { busyCount: () => 0, requestApply: seq => requested.push(seq) });
		try {
			place(localDir, script.bundlePc({ root: other, seq: 3000, version: '3.0.2', minBase: '3.0.0', privateKeyPem }));
			const ready = await until(async () => (await updater.getStatus()).ready ? updater.getStatus() : undefined, '로컬 패치 받음');
			assert.equal(ready.apply.mode, 'restart');
			await new Promise(resolve => setTimeout(resolve, 150));
			assert.deepEqual(requested, []);
			await assert.rejects(updater.apply(), /다시 시작해야 적용됩니다/);
		} finally {
			updater.dispose();
			await removeDir(temp);
		}

		const again = await mkdtemp(join(tmpdir(), 'ensemble-local-'));
		const busyRequests = [];
		const busyUpdater = open(join(again, 'patches'), join(again, '.build', 'pc'), { busyCount: () => 2, requestApply: seq => busyRequests.push(seq) });
		try {
			place(join(again, '.build', 'pc'), script.bundlePc({ root: newer, seq: 4000, version: '3.0.3', minBase: '3.0.0', privateKeyPem }));
			await until(async () => (await busyUpdater.getStatus()).ready, '로컬 패치 받음');
			assert.deepEqual((await busyUpdater.getStatus()).apply, { mode: 'hot', busy: 2, requested: false, auto: true });
			const status = await busyUpdater.apply();
			assert.deepEqual([busyRequests, status.apply.requested], [[4000], true]);
		} finally {
			busyUpdater.dispose();
			await removeDir(again);
		}
	});

	test('새 패치를 받으며 옛 폴더를 지울 때, 지금 엔진·메인·창이 쓰는 패치 폴더는 남긴다', async () => {
		const temp = await mkdtemp(join(tmpdir(), 'ensemble-local-'));
		const patches = join(temp, 'patches');
		const localDir = join(temp, '.build', 'pc');
		// 900: 메인이 켤 때 쓴 패치 (창의 다리도 여기서 읽었다), 1000: 끄지 않고 적용한 지금 엔진 코드, 1200: 아무도 안 쓰는 옛 패치.
		for (const seq of [900, 1000, 1200]) {
			fs.mkdirSync(join(patches, String(seq), 'out', 'preload'), { recursive: true });
			fs.writeFileSync(join(patches, String(seq), 'out', 'preload', 'index.js'), '// 다리\n');
		}
		const updater = open(patches, localDir, { current: { version: '3.0.0', build: 1000, patched: true }, keep: [900], busyCount: () => 1 });
		try {
			place(localDir, script.bundlePc({ root: newer, seq: 2000, version: '3.0.1', minBase: '3.0.0', privateKeyPem }));
			await until(async () => (await updater.getStatus()).ready, '로컬 패치 받음');
			const left = fs.readdirSync(patches, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
			assert.deepEqual(left, ['1000', '2000', '900']);
		} finally {
			updater.dispose();
			await removeDir(temp);
		}
	});
});

describe('NAS 중계에서 PC 패치 받기 (CPAT)', () => {
	let dir;
	let root;
	let server;
	let port;
	let clock = Date.now();
	let published;

	const relaySettings = (override = {}) => ({ host: '127.0.0.1', lanHost: '', port, secret, previousSecret: undefined, enabled: true, ...override });
	const service = (patchesDir, build, override = {}, extra = {}) => new PcPatchService({
		patchesDir,
		current: { version: '3.0.0', build, patched: false },
		baseVersion: '3.0.0',
		getRelay: () => relaySettings(override),
		publicKey,
		log: () => { },
		...extra,
	});

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ensemble-relay-pc-'));
		root = await sampleApp('새 코드');
		const updates = join(dir, 'updates');
		await mkdir(join(updates, 'pc'), { recursive: true });
		await mkdir(join(updates, 'mobile'), { recursive: true });
		published = script.bundlePc({ root, seq: 2000, version: '3.0.0', minBase: '3.0.0', privateKeyPem });
		for (const file of published.files) {
			await writeFile(join(updates, 'pc', file.name), file.bytes);
		}
		await writeFile(join(updates, 'pc', 'pc.json'), published.json);
		({ server } = createRelay({ secret: [secret], updates, now: () => clock }));
		port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
	});

	after(async () => {
		server.close();
		await removeDir(dir);
		await removeDir(root);
	});

	test('실행 중 NAS에 올라온 패치를 다음 1분 주기에 받는다', { timeout: 10000 }, async t => {
		clock += 10_000;
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		const manifest = join(dir, 'updates', 'pc', 'pc.json');
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const updater = service(patches, 1000, {}, { autoCheck: true });
		try {
			fs.unlinkSync(manifest);
			const idle = new Promise(resolve => updater.onStatus(status => status.state === 'idle' && resolve()));
			updater.relayConnected();
			await idle;
			await new Promise(resolve => setImmediate(resolve));
			await writeFile(manifest, published.json);
			clock += 60_000;
			const ready = new Promise(resolve => updater.onStatus(status => status.state === 'ready' && resolve(status.ready)));
			t.mock.timers.tick(60_000);
			assert.equal((await ready).build, 2000);
		} finally {
			updater.dispose();
			t.mock.timers.reset();
			await writeFile(manifest, published.json);
			await removeDir(patches);
		}
	});

	test('새 패치를 받아 풀어 두고, 다음 시작 때 고를 수 있다', async () => {
		clock += 10_000;
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		const updater = service(patches, 1000);
		try {
			assert.equal((await updater.getStatus()).state, 'idle');
			const status = await updater.check();
			assert.equal(status.state, 'ready', status.message);
			assert.deepEqual(status.ready, { version: '3.0.0', build: 2000 });
			assert.equal(fs.readFileSync(join(patches, '2000', 'out', 'renderer', 'assets', '화면.js'), 'utf8'), "export const 표시 = '새 코드';\n");
			assert.ok(!fs.existsSync(join(patches, '2000.part')));
			assert.equal(patch.choosePatch({ patchesDir: patches, builtinSeq: 1000, baseVersion: '3.0.0', publicKey }).manifest.seq, 2000);
			// 다시 띄워도 받아 둔 것을 안다.
			const again = service(patches, 1000);
			assert.deepEqual((await again.getStatus()).ready, { version: '3.0.0', build: 2000 });
			again.dispose();
		} finally {
			updater.dispose();
			await removeDir(patches);
		}
	});

	test('지금 코드가 같거나 더 새면 받지 않는다', async () => {
		clock += 10_000;
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		const updater = service(patches, 2000);
		try {
			const status = await updater.check();
			assert.equal(status.state, 'idle');
			assert.equal(status.ready, undefined);
			assert.deepEqual(fs.readdirSync(patches), []);
		} finally {
			updater.dispose();
			await removeDir(patches);
		}
	});

	test('비밀키가 틀리면 중계가 끊고, 중계를 꺼 두었으면 확인하지 않는다', async () => {
		clock += 10_000;
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		try {
			const wrong = service(patches, 1000, { secret: crypto.randomBytes(32).toString('hex') });
			const failed = await wrong.check();
			assert.equal(failed.state, 'error');
			assert.match(failed.message, /받지 않았습니다/);
			wrong.dispose();
			const off = service(patches, 1000, { enabled: false });
			const status = await off.check();
			assert.equal(status.state, 'off');
			assert.match(status.message, /NAS 중계를 켜면/);
			off.dispose();
		} finally {
			await removeDir(patches);
		}
	});

	test('휴대폰 연결의 중계가 연결되지 않았으면 붙지 않고, 연결되면 그때 확인한다', async () => {
		clock += 10_000;
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		let blocked = 'NAS 중계에 연결되면 확인합니다. 지금 중계: 대기';
		const updater = service(patches, 1000, {}, { relayBlocked: () => blocked, autoCheck: true });
		try {
			const waiting = await updater.check();
			assert.equal(waiting.state, 'off');
			assert.equal(waiting.message, blocked);
			assert.deepEqual(fs.readdirSync(patches), []);
			// 중계가 연결되면(= 이 PC 가 등록돼 있음) 저절로 확인해 받는다.
			blocked = undefined;
			const changed = new Promise(resolve => updater.onStatus(status => status.state === 'ready' && resolve(status)));
			updater.relayConnected();
			assert.deepEqual((await changed).ready, { version: '3.0.0', build: 2000 });
			// 이미 확인했으면 중계가 다시 붙어도 또 확인하지 않는다.
			let more = 0;
			updater.onStatus(() => more++);
			updater.relayConnected();
			await new Promise(resolve => setTimeout(resolve, 200));
			assert.equal(more, 0);
		} finally {
			updater.dispose();
			await removeDir(patches);
		}
	});

	test('받은 묶음이 정보와 다르면 쓰지 않는다', async () => {
		clock += 10_000;
		const file = join(dir, 'updates', 'pc', published.files[0].name);
		const original = fs.readFileSync(file);
		const broken = Buffer.from(original);
		broken[broken.length - 30] ^= 0xff;
		fs.writeFileSync(file, broken);
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-patches-'));
		const updater = service(patches, 1000);
		try {
			const status = await updater.check();
			assert.equal(status.state, 'error');
			assert.match(status.message, /깨졌습니다/);
			assert.deepEqual(fs.readdirSync(patches), []);
		} finally {
			fs.writeFileSync(file, original);
			updater.dispose();
			await removeDir(patches);
		}
	});
});

describe('패치 노트', () => {
	test('패치에 최근 커밋을 노트로 싣고, 지금 패치의 노트와 받아 둔 새 패치에 새로 든 것만 보인다', async () => {
		const root = await sampleApp();
		const patches = await mkdtemp(join(tmpdir(), 'ensemble-notes-'));
		try {
			const older = [{ hash: 'aaa1111', title: '이전 변경', at: 1_000 }];
			const newer = [{ hash: 'bbb2222', title: '패치 노트 보기', at: 2_000 }, ...older];
			unpack(patches, script.bundlePc({ root, seq: 1000, version: '3.0.0', minBase: '3.0.0', privateKeyPem, notes: older }));
			const made = script.bundlePc({ root, seq: 2000, version: '3.0.1', minBase: '3.0.0', privateKeyPem, notes: [...newer, { hash: '나쁜 해시', title: 'x', at: 3 }], uncommitted: true, dirty: ['src/a.ts', 3] });
			unpack(patches, made);
			const manifest = patch.verifyPcManifest(made.json, publicKey);
			const status = await new PcPatchService({
				patchesDir: patches, current: { version: '3.0.0', build: 1000, patched: true }, baseVersion: '3.0.0',
				getRelay: () => ({ host: '', lanHost: '', port: 0, secret: '', previousSecret: undefined, enabled: false }), publicKey, log: () => { },
			}).getStatus();
			const plain = await new PcPatchService({
				patchesDir: patches, current: { version: '3.0.0', build: 1500, patched: false }, baseVersion: '3.0.0',
				getRelay: () => ({ host: '', lanHost: '', port: 0, secret: '', previousSecret: undefined, enabled: false }), publicKey, log: () => { },
			}).getStatus();
			// 이 저장소에서 git 으로 노트를 뽑는다 (새것부터, 전체 해시·제목·때). 저장소는 SHA-256 이라 해시가 64자일 수 있다.
			const fromGit = script.gitNotes(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 3);
			assert.deepStrictEqual({
				manifest: [manifest.notes.length, manifest.uncommitted],
				current: status.currentNotes,
				ready: [status.ready.build, status.ready.notes],
				// 지금 코드에 노트가 없으면(설치본 그대로) 지금 빌드 시각(1500) 뒤에 커밋한 것만 보인다
				plain: [plain.currentNotes, plain.ready.notes.notes.map(note => note.hash)],
				git: [fromGit.notes.length, fromGit.notes.every(note => /^[0-9a-f]{4,64}$/.test(note.hash) && note.title && note.at > 0)],
			}, {
				manifest: [3, true],
				current: { notes: older, uncommitted: undefined, dirty: undefined },
				// 모양이 틀린 줄은 버리고, 지금 패치에 이미 든 커밋은 뺀다
				ready: [2000, { notes: [newer[0]], uncommitted: true, dirty: ['src/a.ts'] }],
				plain: [undefined, ['bbb2222']],
				git: [3, true],
			});
		} finally {
			await removeDir(root);
			await removeDir(patches);
		}
	});
});
