// 모바일 연결: 휴대폰 앱이 쓰는 규약(인증서 지문, 페어링, 기기 토큰, 휴대폰용 API, NAS 중계)을 확인한다.
// 휴대폰 앱은 띄우지 않는다. 앱이 보내는 것과 같은 요청을 Node 로 보낸다.
// NAS 중계 시험은 기존 앙상블의 중계 스크립트(ENSEMBLE_RELAY_SCRIPT 또는 C:\AICompany\relay\ensemble-relay.mjs)가
// 있을 때만 돌고, 없으면 건너뛴다.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs, { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { compiled, delay, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const { MobileConnectCore, mobileWebInfo, acceptedEncoding } = await import(compiled('sessionHub/node/mobileConnectService.js'));
const { createSelfSignedCertificate, certificateFingerprint, loadOrCreateCertificate } = await import(compiled('sessionHub/node/mobileCertificate.js'));
const relayClient = await import(compiled('sessionHub/node/mobileRelayClient.js'));
const { encodeQr } = await import(compiled('sessionHub/common/qrCode.js'));

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

/** 모바일 서버를 연다. relayed 가 참이면 실제 앱처럼 PC 안(127.0.0.1)에서 온 연결을 중계 경유로 본다. */
async function openMobile(hub, { relayed = false, dir = hub.dir, port, mobileApk } = {}) {
	const logs = [];
	const core = new MobileConnectCore({
		dataDir: join(dir, 'mobile'),
		webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
		attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
		mobileApk,
		hub: hub.core,
		computerName: 'TEST-PC',
		version: '9.9.9',
		treatLoopbackAsRelayed: relayed,
		log: message => logs.push(message),
	});
	if (port) {
		await core.setPort(port);
	}
	await core.setEnabled(true);
	await until(async () => (await core.getStatus()).running, '모바일 서버가 열림', 8000);
	const status = await core.getStatus();
	return { core, logs, port: status.port, fingerprint: status.fingerprint };
}

/**
 * 휴대폰 앱처럼 요청한다. 인증서는 공인된 것이 아니므로 받은 인증서의 지문을 돌려주고, 부르는 쪽이 확인한다.
 * tunnel 을 주면 그 소켓(중계를 거친 연결) 위에서 TLS 를 맺는다.
 */
function call(port, path, { method = 'POST', body, token, cookie, header = true, tunnel, timeout = 40000, headers: extra = {} } = {}) {
	return new Promise((resolve, reject) => {
		const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
		const headers = { ...extra };
		if (payload) {
			headers['Content-Type'] = 'application/json';
			headers['Content-Length'] = String(payload.length);
		}
		if (header && method !== 'GET') {
			headers['X-Ensemble'] = '1';
		}
		if (token) {
			headers['Authorization'] = `Bearer ${token}`;
		}
		if (cookie) {
			headers['Cookie'] = cookie;
		}
		const request = https.request({
			host: '127.0.0.1', port, path, method, headers, rejectUnauthorized: false, timeout,
			// agent 를 주면 createConnection 을 쓰지 않으므로, 중계를 거칠 때는 agent 를 비워 둔다.
			...(tunnel ? { createConnection: () => tls.connect({ socket: tunnel, rejectUnauthorized: false, servername: 'ensemble.local' }) } : { agent: false }),
		}, response => {
			const fingerprint = sha256(response.socket.getPeerCertificate(true).raw);
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => {
				const raw = Buffer.concat(chunks);
				let json;
				try {
					json = JSON.parse(raw.toString('utf8'));
				} catch {
					json = undefined;
				}
				resolve({ status: response.statusCode, headers: response.headers, raw, text: raw.toString('utf8'), json, fingerprint });
			});
		});
		request.on('timeout', () => request.destroy(new Error('응답 시간 초과')));
		request.on('error', reject);
		request.end(payload);
	});
}

async function pair(mobile, device = '시험 휴대폰') {
	const status = await mobile.core.beginPairing();
	const response = await call(mobile.port, '/remote/pair', { body: { code: status.pairing.code, device } });
	assert.equal(response.status, 200, response.text);
	return { ...response.json, cookie: String(response.headers['set-cookie']?.[0] ?? '').split(';')[0], uri: status.pairing.uri };
}

const api = (mobile, token, url, data = {}) => call(mobile.port, '/remote/api', { token, body: { url, data } });

describe('중계 규약 값 (기존 앙상블과 같은 값이어야 같은 NAS 중계·휴대폰 앱을 쓸 수 있다)', () => {

	const secret = 's'.repeat(64);

	test('HMAC, 기기 키, 중계 ID', () => {
		assert.equal(relayClient.relayHmac('Jefe', 'what do ya want for nothing?'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
		assert.equal(relayClient.deviceKey(secret, 'pc1', 'phone-1'), '45cadd342af14a9c254d22522eaa868aa4951df804da821bd7567775107d7603');
		assert.equal(relayClient.relayId(secret), '1fad7904a6a0519721caa94be20ce541');
	});

	test('자동 등록 봉인', () => {
		const seal = relayClient.registrationSeal(Buffer.alloc(32, 7), Buffer.alloc(32, 1), Buffer.alloc(32, 2), 'a'.repeat(64));
		assert.equal(seal.ct, 'c87414dbb71722f1ee975373de6267cde171f8766918fed696c98e02b7b41c5e47feea63d8d05fe388df0c7f14eb5e9c69a9f664944cfb689ef68f2b1aa09886');
		assert.equal(seal.tag, '99ea3564bc4c38e1256d3623d16a04d47ad5f2711e37bf1f756cc30d7a76b90d');
	});

	test('켜기 신호를 보낼 방송 주소', () => {
		assert.equal(relayClient.broadcastAddress('192.168.0.12', 24), '192.168.0.255');
		assert.equal(relayClient.broadcastAddress('10.1.2.3', 20), '10.1.15.255');
	});

	test('주소와 비밀키가 다 있어야 중계를 쓴다', () => {
		const settings = { host: 'nas.example.net', lanHost: '', port: 47821, secret, previousSecret: undefined, enabled: true };
		assert.equal(relayClient.relayUsable(settings), true);
		assert.equal(relayClient.relayUsable({ ...settings, enabled: false }), false);
		assert.equal(relayClient.relayUsable({ ...settings, host: '' }), false);
		assert.equal(relayClient.relayUsable({ ...settings, secret: 'short' }), false);
	});
});

describe('QR 코드', () => {

	const uri = `ensemble://pair?v=1&a=192.168.0.12,100.64.1.2&p=47820&c=123456&f=${'ab'.repeat(32)}&n=MY-PC`;
	const bits = matrix => matrix.map(row => row.map(dark => dark ? '1' : '0').join('')).join('');

	test('크기와 위치 찾기 무늬', () => {
		const matrix = encodeQr(uri, 'M');
		const size = matrix.length;
		assert.equal((size - 17) % 4, 0);
		assert.ok(matrix.every(row => row.length === size));
		const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
		for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
			for (let y = 0; y < 7; y++) {
				assert.equal(matrix[top + y].slice(left, left + 7).map(dark => dark ? '1' : '0').join(''), finder[y]);
			}
		}
		// 타이밍 무늬: 6번째 줄은 검은 칸과 흰 칸이 번갈아 나온다.
		for (let x = 8; x < size - 8; x++) {
			assert.equal(matrix[6][x], x % 2 === 0);
		}
	});

	test('기준 구현(Rust qrcode 크레이트)과 대조해 둔 결과와 같다', () => {
		// 아래 값은 기존 앙상블이 쓰는 qrcode 0.14 의 바이트 모드 결과와 모듈 단위로 같음을 확인한 뒤 적어 둔 것이다.
		assert.equal(encodeQr(uri, 'M').length, 49);
		assert.equal(sha256(bits(encodeQr(uri, 'M'))), QR_GOLDEN.pairing);
		assert.equal(sha256(bits(encodeQr('hello', 'L'))), QR_GOLDEN.hello);
	});

	test('너무 긴 내용은 오류', () => {
		assert.throws(() => encodeQr('x'.repeat(3000), 'M'));
	});
});

// 기준 구현과 대조를 마친 결과의 SHA-256 (칸을 행 순서대로 0/1 로 이어 붙인 글).
const QR_GOLDEN = {
	pairing: '8767a2c1fa5fb9345c8dad3edeae22bd88b85157fe0973d8fd4790d32cfc8d5c',
	hello: 'd591b9a8e941c643b54e2fa15b632976d6484ba5875f37ef715544b1e96a7baf',
};

describe('인증서', () => {

	test('자체 서명 인증서를 만들고 지문을 계산한다', () => {
		const made = createSelfSignedCertificate();
		const x509 = new crypto.X509Certificate(made.cert);
		assert.equal(x509.verify(x509.publicKey), true);
		assert.equal(x509.checkPrivateKey(crypto.createPrivateKey(made.key)), true);
		assert.match(x509.subjectAltName, /DNS:ensemble\.local/);
		assert.equal(x509.fingerprint256.replace(/:/g, '').toLowerCase(), made.fingerprint);
		assert.equal(certificateFingerprint(made.cert), made.fingerprint);
		assert.ok(new Date(x509.validTo).getFullYear() - new Date().getFullYear() >= 19);
	});

	test('한 번 만든 인증서를 계속 쓴다 (바뀌면 휴대폰을 다시 페어링해야 한다)', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-cert-test-'));
		try {
			const first = loadOrCreateCertificate(dir);
			const second = loadOrCreateCertificate(dir);
			assert.equal(second.fingerprint, first.fingerprint);
			assert.equal(second.key, first.key);
		} finally {
			await removeDir(dir);
		}
	});
});

describe('휴대폰 연결 포트를 다른 프로그램이 쓰고 있을 때', () => {

	let hub;

	before(async () => {
		hub = await openHub();
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('못 열었다고 알리고, 포트가 비면 저절로 다시 연다', async () => {
		const port = await freePort();
		const blocker = net.createServer();
		await new Promise(resolve => blocker.listen(port, '0.0.0.0', resolve));
		const core = new MobileConnectCore({
			dataDir: join(hub.dir, 'mobile-busy'),
			webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
			attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
			hub: hub.core,
			computerName: 'TEST-PC',
			version: '9.9.9',
			log: () => { },
		});
		try {
			await core.setPort(port);
			await core.setEnabled(true);
			await until(async () => /이미 다른 프로그램이 쓰고 있습니다\. \d+초 뒤 다시 엽니다/.test((await core.getStatus()).error ?? ''), '포트 실패 알림', 5000);
			assert.equal((await core.getStatus()).running, false);
			await new Promise(resolve => blocker.close(resolve));
			await until(async () => (await core.getStatus()).running, '포트가 비면 다시 열림', 15000);
			assert.equal((await core.getStatus()).error, undefined);
		} finally {
			core.dispose();
			blocker.close();
		}
	});

	test('꺼 두면 다시 열어 보지 않는다', async () => {
		const port = await freePort();
		const blocker = net.createServer();
		await new Promise(resolve => blocker.listen(port, '0.0.0.0', resolve));
		const core = new MobileConnectCore({
			dataDir: join(hub.dir, 'mobile-off'),
			webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
			attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
			hub: hub.core,
			computerName: 'TEST-PC',
			version: '9.9.9',
			log: () => { },
		});
		try {
			await core.setPort(port);
			await core.setEnabled(true);
			await until(async () => !!(await core.getStatus()).error, '포트 실패 알림', 5000);
			await core.setEnabled(false);
			await new Promise(resolve => blocker.close(resolve));
			await delay(6000);
			const status = await core.getStatus();
			assert.equal(status.running, false);
			assert.equal(status.error, undefined);
		} finally {
			core.dispose();
			blocker.close();
		}
	});
});

describe('페어링과 인증', () => {

	let hub;
	let mobile;

	before(async () => {
		hub = await openHub();
		mobile = await openMobile(hub, { port: await freePort() });
	});

	after(async () => {
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	test('인증 없이 볼 수 있는 것은 인사말과 화면 파일뿐이다', async () => {
		const hello = await call(mobile.port, '/remote/hello', { method: 'GET' });
		// 휴대폰 앱은 PC 화면 판(api·ui·hash)을 보고 받아 둔 화면 패치를 쓸지 고른다.
		const web = mobileWebInfo(join(repoRoot, 'resources', 'ensemble-mobile'));
		assert.deepEqual(hello.json, { app: 'ensemble', version: '9.9.9', mobileApi: web.api, mobileUi: web.ui, mobileHash: web.hash });
		assert.equal(hello.fingerprint, mobile.fingerprint, '휴대폰이 고정해 두는 지문');

		const page = await call(mobile.port, '/m/', { method: 'GET' });
		assert.equal(page.status, 200);
		assert.match(page.text, /<div id="app">/);
		assert.match(page.text, /id="splash"/, "화면 파일을 받기 전에 바로 그리는 로딩 화면");
		assert.match(String(page.headers['content-security-policy']), /default-src 'self'/);
		const script = await call(mobile.port, '/m/app.js', { method: 'GET' });
		assert.equal(script.status, 200);
		assert.match(String(script.headers['content-type']), /javascript/);
		assert.equal((await call(mobile.port, '/m/..%2F..%2Fremote.json', { method: 'GET' })).status, 404);
		assert.equal((await call(mobile.port, '/m/remote-key.pem', { method: 'GET' })).status, 404);

		assert.equal((await call(mobile.port, '/remote/ping', {})).status, 401);
		assert.equal((await call(mobile.port, '/remote/api', { body: { url: '/api/overview' } })).status, 401);
		assert.equal((await call(mobile.port, '/remote/file?session=a&name=b.png', { method: 'GET' })).status, 401);
	});

	test('전용 헤더가 없는 POST 는 거절한다 (다른 사이트가 몰래 보내는 요청 방지)', async () => {
		const response = await call(mobile.port, '/remote/pair', { header: false, body: { code: '000000' } });
		assert.equal(response.status, 403);
	});

	test('QR 주소는 기존 휴대폰 앱이 읽는 형식이다', async () => {
		const status = await mobile.core.beginPairing();
		const uri = new URL(status.pairing.uri);
		assert.equal(uri.protocol, 'ensemble:');
		assert.equal(uri.host, 'pair');
		assert.equal(uri.searchParams.get('v'), '1');
		assert.equal(uri.searchParams.get('p'), String(mobile.port));
		assert.match(uri.searchParams.get('c'), /^\d{6}$/);
		assert.equal(uri.searchParams.get('c'), status.pairing.code);
		assert.equal(uri.searchParams.get('f'), mobile.fingerprint);
		assert.equal(uri.searchParams.get('n'), 'TEST-PC');
		assert.equal(status.pairing.viaRelay, false);
		assert.ok(status.pairing.seconds > 590 && status.pairing.seconds <= 600);
		encodeQr(status.pairing.uri, 'M'); // QR 로 그릴 수 있어야 한다.
		await mobile.core.cancelPairing();
	});

	test('코드가 맞으면 기기 토큰을 주고, 코드는 한 번만 쓸 수 있다', async () => {
		const status = await mobile.core.beginPairing();
		const wrong = await call(mobile.port, '/remote/pair', { body: { code: status.pairing.code === '111111' ? '222222' : '111111', device: '남의 휴대폰' } });
		assert.equal(wrong.status, 400);
		assert.match(wrong.json.error, /맞지 않습니다/);

		const response = await call(mobile.port, '/remote/pair', { body: { code: status.pairing.code, device: '시험 휴대폰' } });
		assert.equal(response.status, 200);
		assert.match(response.json.token, /^[0-9a-f]{64}$/);
		assert.equal(response.json.computer, 'TEST-PC');
		assert.equal(response.json.relay, null, '중계를 쓰지 않으면 중계 정보가 없다');
		const cookie = String(response.headers['set-cookie'][0]);
		assert.match(cookie, new RegExp(`^ens=${response.json.token}; Path=/; Secure; HttpOnly; SameSite=Strict`));

		const again = await call(mobile.port, '/remote/pair', { body: { code: status.pairing.code, device: '두 번째' } });
		assert.equal(again.status, 400);

		const devices = (await mobile.core.getStatus()).devices;
		assert.equal(devices.length, 1);
		assert.equal(devices[0].name, '시험 휴대폰');
		assert.equal(devices[0].via, 'lan');
		assert.equal(devices[0].id, response.json.deviceId);

		// 토큰은 해시만 저장한다.
		const stored = await readFile(join(hub.dir, 'mobile', 'remote.json'), 'utf8');
		assert.equal(stored.includes(response.json.token), false);
		assert.equal(stored.includes(sha256(response.json.token)), true);

		// 토큰은 헤더로도 쿠키로도 통한다 (앱의 알림 확인은 헤더, 웹 화면은 쿠키).
		const byHeader = await call(mobile.port, '/remote/ping', { token: response.json.token, body: {} });
		assert.equal(byHeader.status, 200);
		assert.equal(byHeader.json.ok, true);
		const byCookie = await call(mobile.port, '/remote/ping', { cookie: cookie.split(';')[0], body: {} });
		assert.equal(byCookie.json.ok, true);
		assert.equal((await call(mobile.port, '/remote/ping', { token: 'f'.repeat(64), body: {} })).status, 401);

		// 앱 새 버전 안내는 하지 않는다 (PC 버전을 주면 기존 앱이 업데이트 알림을 띄운다).
		assert.deepEqual((await call(mobile.port, '/remote/app-update', { token: response.json.token, body: { version: '0.8.22' } })).json, { pcVersion: '' });
		assert.deepEqual((await call(mobile.port, '/remote/relay', { token: response.json.token, body: {} })).json, {});
	});

	test('코드를 다섯 번 틀리면 페어링을 취소한다', async () => {
		const status = await mobile.core.beginPairing();
		const wrong = status.pairing.code === '999999' ? '000000' : '999999';
		for (let i = 0; i < 5; i++) {
			assert.equal((await call(mobile.port, '/remote/pair', { body: { code: wrong } })).status, 400);
		}
		assert.equal((await mobile.core.getStatus()).pairing, undefined);
		assert.equal((await call(mobile.port, '/remote/pair', { body: { code: status.pairing.code } })).status, 400, '맞는 코드도 더는 통하지 않는다');
	});

	test('PC 에서 연결을 끊은 기기는 바로 접속할 수 없다', async () => {
		const phone = await pair(mobile, '끊을 휴대폰');
		assert.equal((await call(mobile.port, '/remote/ping', { token: phone.token, body: {} })).status, 200);
		await mobile.core.revokeDevice(phone.deviceId);
		const response = await call(mobile.port, '/remote/ping', { token: phone.token, body: {} });
		assert.equal(response.status, 401, '휴대폰 앱은 401 을 받으면 "연결 해제됨"으로 처리한다');
	});

	test('앱을 다시 켜도 인증서와 기기가 그대로다', async () => {
		const phone = await pair(mobile, '오래 쓸 휴대폰');
		const port = mobile.port;
		const fingerprint = mobile.fingerprint;
		mobile.core.dispose();
		mobile = await openMobile(hub);
		assert.equal(mobile.port, port, '포트 설정이 남아 있다');
		assert.equal(mobile.fingerprint, fingerprint, '인증서가 바뀌면 휴대폰을 다시 페어링해야 한다');
		const response = await call(mobile.port, '/remote/ping', { token: phone.token, body: {} });
		assert.equal(response.status, 200);
		assert.equal(response.fingerprint, fingerprint);
	});

	test('끄면 포트를 닫는다', async () => {
		await mobile.core.setEnabled(false);
		assert.equal((await mobile.core.getStatus()).running, false);
		await assert.rejects(call(mobile.port, '/remote/hello', { method: 'GET', timeout: 3000 }));
		await assert.rejects(mobile.core.beginPairing(), /먼저 모바일 연결을 켜/);
		await mobile.core.setEnabled(true);
		await until(async () => (await mobile.core.getStatus()).running, '다시 열림', 8000);
	});
});

describe('휴대폰에서 세션 다루기', () => {

	let hub;
	let mobile;
	let phone;

	before(async () => {
		hub = await openHub();
		mobile = await openMobile(hub, { port: await freePort() });
		phone = await pair(mobile);
	});

	after(async () => {
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	test('세션을 만들고 첫 메시지를 보낸다', async () => {
		const kinds = (await api(mobile, phone.token, '/api/kinds')).json.kinds;
		assert.deepEqual(kinds.map(kind => kind.id), ['claude', 'codex']);

		const created = await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '휴대폰에서 만든 세션', firstMessage: '빌드 상태를 알려 줘' });
		assert.equal(created.status, 200, created.text);
		const sessionId = created.json.id;
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '첫 메시지가 에이전트에 전달됨');
		assert.equal(hub.agentFor(sessionId).sent[0].text.includes('빌드 상태를 알려 줘'), true);

		// 작업 중: 알림 확인용 목록은 'working', 화면용 목록은 busy.
		const working = (await call(mobile.port, '/remote/sessions', { token: phone.token, body: {} })).json.sessions.find(session => session.id === sessionId);
		assert.equal(working.status, 'working');
		const snapshot = (await api(mobile, phone.token, '/api/overview')).json;
		assert.equal(snapshot.computer, 'TEST-PC');
		const listed = snapshot.sessions.find(session => session.id === sessionId);
		assert.equal(listed.name, '휴대폰에서 만든 세션');
		assert.equal(listed.state, 'busy');
		assert.equal('cwd' in listed, false, 'PC 의 폴더 경로는 휴대폰에 보내지 않는다');
		// AI 별 남은 사용량: PC 관리창 머리의 띠와 같은 값. 표시에 쓰는 값만 보내고 로그인 안내 문구·명령은 보내지 않는다
		const pcProviders = await hub.core.getProviders();
		assert.ok(Array.isArray(snapshot.providers), '스냅숏에 AI 사용량(providers)이 들어 있다');
		assert.deepEqual(snapshot.providers.map(provider => provider.kind), pcProviders.map(provider => provider.kind));
		for (const provider of snapshot.providers) {
			assert.ok(Array.isArray(provider.windows));
			assert.equal('loginSteps' in provider, false);
			assert.equal('loginCommand' in provider, false);
		}
		// 휴대폰 관리 화면은 overview 로 그리므로 거기에도 같은 사용량이 들어 있어야 한다
		const overviewProviders = (await api(mobile, phone.token, '/api/overview')).json.providers;
		assert.ok(Array.isArray(overviewProviders), '관리 화면 자료(overview)에 AI 사용량(providers)이 들어 있다');
		assert.deepEqual(overviewProviders.map(provider => provider.kind), pcProviders.map(provider => provider.kind));
		// 사용량 새로고침 단추: PC 가 공급자에 다시 묻고 새 값을 돌려준다 (실제 Claude·Codex 에는 묻지 않게 바꿔 둔다)
		const realRefresh = hub.core.refreshProviders;
		let refreshed = 0;
		hub.core.refreshProviders = async () => {
			refreshed++;
			return pcProviders.map(provider => ({ ...provider, usageError: provider.kind === 'codex' ? '직접 묻지 못했습니다.' : undefined, limits: { windows: [{ id: 'five_hour', label: '5시간', usedPercent: 12, resetsAt: 1_800_000_000_000 }], at: 1_790_000_000_000 } }));
		};
		try {
			const fresh = (await api(mobile, phone.token, '/api/providers/refresh', {})).json;
			assert.equal(refreshed, 1, 'PC 가 공급자에 다시 물었다');
			assert.deepEqual(fresh.providers.map(provider => provider.kind), pcProviders.map(provider => provider.kind));
			assert.deepEqual(fresh.providers.map(provider => provider.windows[0].usedPercent), pcProviders.map(() => 12), '새로 받은 사용량을 돌려준다');
			assert.ok(fresh.providers.every(provider => !('loginCommand' in provider)), '휴대폰에 보이는 값만 보낸다');
			assert.deepEqual(fresh.providers.map(provider => [provider.kind, provider.usageError]), [['claude', undefined], ['codex', '직접 묻지 못했습니다.']], '직접 묻지 못한 까닭도 보내 휴대폰이 알린다');
		} finally {
			hub.core.refreshProviders = realRefresh;
		}

		await hub.agentFor(sessionId).reply('빌드는 통과했습니다.');
		await untilSettled(hub.core, sessionId);
		const idle = (await call(mobile.port, '/remote/sessions', { token: phone.token, body: {} })).json.sessions.find(session => session.id === sessionId);
		assert.equal(idle.status, 'idle');
		assert.equal(idle.pending, 0);
		assert.equal(idle.last.role, 'assistant');
		assert.match(idle.last.text, /빌드는 통과했습니다/);

		const history = (await api(mobile, phone.token, '/api/history', { sessionId })).json;
		assert.deepEqual(history.entries.filter(entry => entry.type === 'user').map(entry => entry.text), ['빌드 상태를 알려 줘']);
		assert.equal(history.entries.find(entry => entry.type === 'assistant').text, '빌드는 통과했습니다.');
		assert.ok(history.rev > 0);
	});

	test('기다리는 요청은 대화가 바뀌면 바로 돌아온다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '기다림 시험' })).json.id;
		const snapshot = (await api(mobile, phone.token, '/api/overview')).json;
		const history = (await api(mobile, phone.token, '/api/history', { sessionId })).json;
		const started = Date.now();
		const waiting = call(mobile.port, '/remote/wait', { token: phone.token, body: { gen: snapshot.gen, session: sessionId, rev: history.rev } });
		await delay(300);
		// PC 에서 메시지를 보낸다.
		await hub.core.sendMessage(sessionId, 'PC에서 보낸 메시지', []);
		const result = (await waiting).json;
		assert.ok(Date.now() - started < 5000, '25초를 다 기다리지 않는다');
		assert.ok(result.rev !== history.rev || result.gen !== snapshot.gen);
		const next = (await api(mobile, phone.token, '/api/history', { sessionId })).json;
		assert.equal(next.entries.some(entry => entry.type === 'user' && entry.text === 'PC에서 보낸 메시지'), true);

		// 이미 바뀐 번호로 물으면 기다리지 않고 바로 답한다.
		const immediate = Date.now();
		await call(mobile.port, '/remote/wait', { token: phone.token, body: { gen: 0, session: sessionId, rev: 0 } });
		assert.ok(Date.now() - immediate < 1500);
		await hub.agentFor(sessionId).reply('확인했습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('대화 내용을 찾고, 찾은 글이 보이는 범위의 대화를 받는다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '검색 시험' })).json.id;
		await hub.core.sendMessage(sessionId, '바늘을 찾아 줘', []);
		const agent = hub.agentFor(sessionId);
		for (let i = 0; i < 230; i++) {
			agent.emit({ type: 'text-start', id: 'n' + i, thinking: false });
			agent.emit({ type: 'text-end', id: 'n' + i, text: '답 ' + i, thinking: false });
		}
		await agent.reply('![바늘 그림](<C:/pc/needle.png>) 바늘을 찾았습니다');
		await untilSettled(hub.core, sessionId);

		const found = (await api(mobile, phone.token, '/api/conversation-search', { query: ' 바늘 ', sessionId })).json;
		assert.equal(found.total, 2);
		assert.deepEqual(found.hits.map(hit => hit.by), ['agent', 'user'], '새것부터');
		for (const data of [{ query: '', sessionId }, { query: '바늘' }, { query: '바늘', sessionId, issueKey: 'AI-1' }, { query: '가'.repeat(300), sessionId }]) {
			assert.equal((await api(mobile, phone.token, '/api/conversation-search', data)).status, 400);
		}

		const history = async data => (await api(mobile, phone.token, '/api/history', { sessionId, ...data })).json;
		const latest = await history();
		assert.equal(latest.end, latest.total);
		assert.equal(latest.entries.length, latest.end - latest.start);
		const order = found.hits[1].entryId;
		assert.ok(!latest.entries.some(entry => entry.id === order), '처음에는 최근 것만 받는다');

		const around = await history({ around: order });
		assert.ok(around.entries.some(entry => entry.id === order));
		assert.ok(around.end < around.total, '멀리 떨어진 글이면 끝까지 받지 않는다');
		const more = await history({ start: around.start, end: around.end + 20 });
		assert.deepEqual([more.start, more.end], [around.start, around.end + 20], '범위를 넓혀 받는다');
		const rest = await history({ start: 10 });
		assert.deepEqual([rest.start, rest.end], [10, rest.total], '끝을 정하지 않으면 새 글까지 받는다');
		const last = await history({ around: found.hits[0].entryId });
		assert.equal(last.end, last.total);
		assert.ok(last.start > 0 && last.entries.findIndex(entry => entry.id === found.hits[0].entryId) === 40, '찾은 글 앞의 대화도 함께 받는다');
		assert.deepEqual([(await history({ around: 'none' })).start, (await history({ start: 'x', end: -5 })).entries.length], [latest.start, 0]);

		await hub.core.updateSession(sessionId, { hidden: true });
		const closed = (await api(mobile, phone.token, '/api/conversation-search', { query: '찾았습니다', sessionId })).json.hits[0];
		assert.equal(closed.text, '[이미지: 바늘 그림] 바늘을 찾았습니다', 'PC 의 그림 경로는 보내지 않는다');
	});

	test('권한 요청에 휴대폰에서 답한다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '권한 시험', firstMessage: '파일을 지워 줘' })).json.id;
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '메시지 전달');
		hub.agentFor(sessionId).requestPermission('perm-1', 'Bash', { command: 'rm build.log' });
		await until(async () => (await call(mobile.port, '/remote/sessions', { token: phone.token, body: {} })).json.sessions.find(session => session.id === sessionId).pending === 1, '답을 기다리는 요청 1건');

		const question = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(entry => entry.type === 'question');
		assert.equal(question.questionKind, 'permission');
		assert.ok(question.options.length >= 2);
		const allow = question.options[0];
		const answered = await api(mobile, phone.token, '/api/answer', { sessionId, questionId: question.id, answer: allow.value });
		assert.equal(answered.status, 200, answered.text);
		await until(() => hub.agentFor(sessionId).permissionAnswers.length === 1, '에이전트가 답을 받음');
		assert.equal(hub.agentFor(sessionId).permissionAnswers[0].id, 'perm-1');
		const after = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(entry => entry.id === question.id);
		assert.ok([allow.value, allow.label].includes(after.answer), '답이 기록됨');

		// 이미 읽은 대기 메시지의 옛 단추로 지금 작업을 중단하지 않는다.
		assert.equal((await api(mobile, phone.token, '/api/interrupt', { sessionId, thenRead: true, entryId: 'expired' })).status, 200);
		assert.equal(hub.agentFor(sessionId).interrupts, 0);
		assert.equal((await api(mobile, phone.token, '/api/interrupt', { sessionId })).status, 200);
		await until(() => hub.agentFor(sessionId).interrupts === 1, '중단이 전달됨');
		await untilSettled(hub.core, sessionId);
	});

	test('완료 보고서의 화면 피드백을 새 세션 첫 메시지에 첨부한다', async () => {
		const attachments = [{ name: 'feedback.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
		const created = await api(mobile, phone.token, '/api/create', { kind: 'claude', firstMessage: '보고서 화면 수정', attachments });
		assert.equal(created.status, 200, created.text);
		const sessionId = created.json.id;
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '새 세션에 전달');
		const entry = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(item => item.type === 'user');
		assert.equal(entry.attachments.length, 1);
		assert.equal(entry.attachments[0].name, 'feedback.png');
		assert.match(entry.attachments[0].url, /^\/remote\/file\?session=/);
	});

	test('이미지를 붙여 보내고, 그 세션의 첨부만 내려받을 수 있다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '첨부 시험' })).json.id;
		const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
		const sent = await api(mobile, phone.token, '/api/send', { sessionId, text: '이 화면을 봐 줘', attachments: [{ name: '../../화면.png', mimeType: 'image/png', data: image.toString('base64') }] });
		assert.equal(sent.status, 200, sent.text);
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '메시지 전달');

		const entry = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(item => item.type === 'user');
		assert.equal(entry.attachments.length, 1);
		assert.equal('path' in entry.attachments[0], false, 'PC 의 파일 경로는 보내지 않는다');
		assert.match(entry.attachments[0].url, /^\/remote\/file\?session=/);

		const file = await call(mobile.port, entry.attachments[0].url, { method: 'GET', token: phone.token });
		assert.equal(file.status, 200);
		assert.equal(file.raw.equals(image), true);
		assert.equal(file.headers['content-type'], 'image/png');

		assert.equal((await call(mobile.port, entry.attachments[0].url, { method: 'GET' })).status, 401, '토큰 없이는 받을 수 없다');
		for (const query of [`session=${sessionId}&name=..%2F..%2Fmobile%2Fremote.json`, `session=..&name=remote.json`, `session=${sessionId}&name=.hidden`, `session=${sessionId}&name=${encodeURIComponent('없는파일.png')}`]) {
			assert.equal((await call(mobile.port, `/remote/file?${query}`, { method: 'GET', token: phone.token })).status, 404, query);
		}
		await hub.agentFor(sessionId).reply('봤습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('첨부한 HTML·SVG 를 브라우저에서 바로 열어도 스크립트가 돌거나 PC 자료를 읽지 못한다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '위험한 첨부' })).json.id;
		const attachments = [['쪽.html', 'text/html'], ['그림.svg', 'image/svg+xml']].map(([name, mimeType]) => ({ name, mimeType, data: Buffer.from('<script>fetch("/remote/api")</script>').toString('base64') }));
		assert.equal((await api(mobile, phone.token, '/api/send', { sessionId, text: '이 파일을 봐 줘', attachments })).status, 200);
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '메시지 전달');
		const entry = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(item => item.type === 'user');
		assert.equal(entry.attachments.length, 2);
		for (const { url, name } of entry.attachments) {
			const file = await call(mobile.port, url, { method: 'GET', token: phone.token });
			assert.equal(file.status, 200);
			const policy = file.headers['content-security-policy'] ?? '';
			assert.match(policy, /(^|;)\s*sandbox\s*(;|$)/, name);
			assert.match(policy, /default-src 'none'/, name);
			assert.doesNotMatch(policy, /script-src|allow-/, name);
			assert.equal(file.headers['x-content-type-options'], 'nosniff');
		}
		await hub.agentFor(sessionId).reply('봤습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('첨부한 영상·소리는 새 탭에서도 틀 수 있고, 받다가 끊긴 요청은 읽던 파일을 닫는다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '영상 첨부' })).json.id;
		const attachments = ['동작.mp4', '소리.wav'].map(name => ({ name, mimeType: 'application/octet-stream', data: Buffer.alloc(4_000_000, 7).toString('base64') }));
		assert.equal((await api(mobile, phone.token, '/api/send', { sessionId, text: '이 영상을 봐 줘', attachments })).status, 200);
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '메시지 전달');
		const entry = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries.find(item => item.type === 'user');
		const reading = new Set();
		const createReadStream = fs.createReadStream;
		fs.createReadStream = (...args) => {
			const stream = createReadStream(...args);
			reading.add(stream);
			return stream.once('close', () => reading.delete(stream));
		};
		syncBuiltinESMExports();
		try {
			for (const { url, name } of entry.attachments) {
				// 첫 장면만 읽는 브라우저처럼 앞부분만 받고 끊는다.
				const headers = await new Promise((resolve, reject) => {
					const request = https.get({ host: '127.0.0.1', port: mobile.port, path: url, rejectUnauthorized: false, agent: false, headers: { Authorization: `Bearer ${phone.token}`, Range: 'bytes=0-' } }, response => {
						response.on('error', () => { /* 일부러 끊었다 */ });
						response.once('data', () => {
							resolve(response.headers);
							request.destroy();
						});
					});
					request.on('error', reject);
				});
				// sandbox 면 새 탭의 재생기가 다른 출처가 되어 영상을 다시 받지 못한다.
				assert.doesNotMatch(headers['content-security-policy'] ?? '', /sandbox/, name);
				assert.match(headers['content-security-policy'] ?? '', /default-src 'none'/, name);
				assert.equal(headers['x-content-type-options'], 'nosniff');
			}
			await until(() => !reading.size, '끊긴 요청이 읽던 파일을 닫음');
		} finally {
			fs.createReadStream = createReadStream;
			syncBuiltinESMExports();
		}
		await hub.agentFor(sessionId).reply('봤습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('이전 저장소 접합점의 첨부는 열고 세션 밖으로 연결된 첨부는 거부한다', async t => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '이전 첨부' })).json.id;
		const root = join(hub.dir, 'sessionHub', 'attachments');
		const old = join(hub.dir, 'old-sessionHub');
		const other = sessionId + '-other';
		const linked = sessionId + '-linked';
		mkdirSync(join(root, sessionId), { recursive: true });
		mkdirSync(join(root, other));
		writeFileSync(join(root, sessionId, 'memo.txt'), '이전 첨부');
		writeFileSync(join(root, other, 'memo.txt'), '다른 세션');
		symlinkSync(join(hub.dir, 'sessionHub'), old, 'junction');
		symlinkSync(join(root, other), join(root, linked), 'junction');
		symlinkSync(join(root, other), join(root, sessionId, 'outside'), 'junction');
		const paths = [join(old, 'attachments', sessionId, 'memo.txt'), join(root, other, 'memo.txt'), join(root, sessionId, 'outside', 'memo.txt')];
		t.mock.method(hub.core, 'getHistory', async () => [{ type: 'user', text: '첨부', attachments: paths.map(path => ({ name: 'memo.txt', mimeType: 'text/plain', path })) }]);
		const [legacy, sibling, outside] = (await api(mobile, phone.token, '/api/history', { sessionId })).json.entries[0].attachments;
		assert.equal(sibling.url, undefined);
		assert.equal(outside.url, undefined);
		assert.equal('path' in legacy, false);
		const get = url => call(mobile.port, url, { method: 'GET', token: phone.token });
		assert.equal((await get(legacy.url)).text, '이전 첨부');
		assert.equal((await get(`/remote/file?session=${linked}&name=memo.txt`)).status, 404);
	});

	test('화면 파일과 큰 자료는 줄여 보내고, 바뀌지 않은 화면 파일은 다시 보내지 않는다 (NAS 중계로 여는 휴대폰이 빨리 뜬다)', async () => {
		assert.equal(acceptedEncoding('gzip, deflate, br'), 'br');
		assert.equal(acceptedEncoding('gzip'), 'gzip');
		assert.equal(acceptedEncoding('br;q=0, gzip;q=0.8'), 'gzip');
		assert.equal(acceptedEncoding('identity'), undefined);
		assert.equal(acceptedEncoding(undefined), undefined);

		const original = await readFile(join(repoRoot, 'resources', 'ensemble-mobile', 'app.js'));
		const plain = await call(mobile.port, '/m/app.js', { method: 'GET' });
		assert.equal(plain.headers['content-encoding'], undefined, '압축을 모르는 쪽에는 그대로');
		assert.deepEqual(plain.raw, original);
		assert.ok(plain.headers.etag);
		const br = await call(mobile.port, '/m/app.js', { method: 'GET', headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
		assert.equal(br.headers['content-encoding'], 'br');
		assert.equal(br.headers.vary, 'Accept-Encoding');
		assert.ok(br.raw.length < original.length / 3, `br 로 3분의 1 아래 (${br.raw.length} / ${original.length})`);
		assert.deepEqual(zlib.brotliDecompressSync(br.raw), original);
		const gzip = await call(mobile.port, '/m/app.css', { method: 'GET', headers: { 'Accept-Encoding': 'gzip' } });
		assert.equal(gzip.headers['content-encoding'], 'gzip');
		assert.deepEqual(zlib.gunzipSync(gzip.raw), await readFile(join(repoRoot, 'resources', 'ensemble-mobile', 'app.css')));
		const again = await call(mobile.port, '/m/app.js', { method: 'GET', headers: { 'Accept-Encoding': 'br', 'If-None-Match': plain.headers.etag } });
		assert.equal(again.status, 304, '바뀌지 않았으면 다시 보내지 않는다');
		assert.equal(again.raw.length, 0);

		// 큰 JSON(대화 기록)은 줄여 보낸다. 휴대폰 앱의 HttpURLConnection 은 gzip 을 알아서 푼다.
		const long = '긴 지시 '.repeat(600);
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '압축 시험', firstMessage: long })).json.id;
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '첫 지시 전달');
		const packed = await call(mobile.port, '/remote/api', { token: phone.token, body: { url: '/api/history', data: { sessionId } }, headers: { 'Accept-Encoding': 'gzip' } });
		assert.equal(packed.status, 200);
		assert.equal(packed.headers['content-encoding'], 'gzip');
		const history = JSON.parse(zlib.gunzipSync(packed.raw).toString('utf8'));
		assert.ok(history.entries.some(entry => String(entry.text).includes(long.trim())));
		assert.ok(packed.raw.length < Number(Buffer.byteLength(JSON.stringify(history))) / 3);
		// 작은 것(기다림 응답 등)은 그대로 보낸다.
		const small = await call(mobile.port, '/remote/ping', { token: phone.token, body: {}, headers: { 'Accept-Encoding': 'gzip' } });
		assert.equal(small.headers['content-encoding'], undefined);
		await hub.agentFor(sessionId).reply('알겠습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('대화 화면에서 글 질문에 답하면 관리 화면도 새로 받으라고 알리고, 질문함에서 빠진다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '질문 답 시험', firstMessage: '배치를 정해 줘' })).json.id;
		await until(() => hub.agentFor(sessionId)?.sent.length === 1, '첫 지시 전달');
		await hub.agentFor(sessionId).reply('두 가지가 있습니다.\n\n질문: 어떤 배치로 할까요?\n1. 좌우 배치\n2. 별도 탭');
		await untilSettled(hub.core, sessionId);
		const overview = await until(async () => {
			const value = (await api(mobile, phone.token, '/api/overview')).json;
			return value.questions.some(question => question.sessionId === sessionId) ? value : undefined;
		}, '글 질문이 관리 화면에 보임');
		const question = overview.questions.find(item => item.sessionId === sessionId);
		// 대화 화면을 보던 휴대폰: 세션 기록(rev)과 관리 화면(gen)을 함께 기다린다.
		const rev = (await api(mobile, phone.token, '/api/history', { sessionId })).json.rev;
		assert.equal((await api(mobile, phone.token, '/api/answer', { sessionId, questionId: question.entry.id, answer: '1' })).status, 200);
		// 기록이 먼저 바뀌어 돌아오더라도, 관리 화면(gen)도 곧 바뀌어야 휴대폰이 질문함을 새로 받는다.
		await until(async () => (await call(mobile.port, '/remote/wait', { token: phone.token, body: { gen: overview.gen, session: sessionId, rev } })).json.gen !== overview.gen, '관리 화면 번호(gen)가 바뀜', 5000);
		assert.equal((await api(mobile, phone.token, '/api/overview')).json.questions.some(item => item.sessionId === sessionId), false);
		await hub.agentFor(sessionId).reply('좌우 배치로 하겠습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('관리 화면: 지금 하는 일·질문·보고를 한 번에 받고, 여러 세션에 한꺼번에 지시한다', async () => {
		const first = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '관리 시험 1', firstMessage: '빌드를 고쳐 줘' })).json.id;
		const second = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '관리 시험 2' })).json.id;
		await until(() => hub.agentFor(first)?.sent.length === 1, '첫 지시 전달');
		hub.agentFor(first).emit({ type: 'tool-start', id: 'w1', name: 'mcp__session-chat__work_status', title: '지금 하는 일', rawInput: { task: '링커 오류 고치기', steps: [{ text: '원인 찾기', status: 'active' }, { text: '고치기', status: 'pending' }] } });
		hub.agentFor(first).requestPermission('perm-cc', 'Bash', { command: 'make clean' }, 'Bash: make clean');

		const overview = await until(async () => {
			const value = (await api(mobile, phone.token, '/api/overview')).json;
			return value.questions.some(question => question.sessionId === first) ? value : undefined;
		}, '질문이 관리 화면에 보임');
		assert.equal(overview.computer, 'TEST-PC');
		const card = overview.sessions.find(session => session.id === first);
		assert.equal('cwd' in card, false, 'PC 의 폴더 경로는 휴대폰에 보내지 않는다');
		assert.deepEqual([card.work.title, card.work.source, card.work.steps.length, card.work.instruction], ['링커 오류 고치기', 'reported', 2, '빌드를 고쳐 줘']);
		assert.equal(overview.sessions.find(session => session.id === second).work.source, 'none');
		const question = overview.questions.find(item => item.sessionId === first);
		assert.deepEqual([question.sessionName, question.entry.questionKind, question.entry.options.map(option => option.value)], ['관리 시험 1', 'permission', ['allow', 'deny']]);

		// 기다리던 요청은 일괄 지시가 보고에 쌓이면 바로 돌아온다.
		const waiting = call(mobile.port, '/remote/wait', { token: phone.token, body: { gen: overview.gen } });
		const sent = await api(mobile, phone.token, '/api/broadcast', { sessionIds: [first, second, 42], text: '진행 상황을 보고해 주세요' });
		assert.equal(sent.status, 200, sent.text);
		assert.deepEqual([sent.json.sent, sent.json.failed], [2, []]);
		assert.notEqual((await waiting).json.gen, overview.gen);
		await until(() => hub.agentFor(second)?.sent.at(-1)?.text === '진행 상황을 보고해 주세요', '둘째 세션이 지시를 받음');
		assert.equal(hub.agentFor(first).sent.at(-1).text, '진행 상황을 보고해 주세요');

		const reports = (await api(mobile, phone.token, '/api/reports', { limit: 5 })).json.reports;
		assert.ok(!reports.some(report => report.kind === 'instruction'), '보낸 지시는 보고로 올리지 않는다');
		const [instruction] = await hub.core.getReports(1, true);
		assert.deepEqual([instruction.kind, instruction.targets], ['instruction', ['관리 시험 1', '관리 시험 2']]);
		assert.equal((await api(mobile, phone.token, '/api/broadcast', { sessionIds: [first], text: '  ' })).status, 400);

		// 질문함에서 답한다.
		assert.equal((await api(mobile, phone.token, '/api/answer', { sessionId: first, questionId: question.entry.id, answer: 'deny' })).status, 200);
		assert.deepEqual(hub.agentFor(first).permissionAnswers.map(answer => [answer.id, answer.allow]), [['perm-cc', false]]);
		assert.equal((await api(mobile, phone.token, '/api/overview')).json.questions.some(item => item.sessionId === first), false);
		for (const sessionId of [first, second]) {
			await hub.agentFor(sessionId).reply('보고합니다.');
			await untilSettled(hub.core, sessionId);
		}

		// 관리 화면 지시에도 사진·파일을 붙인다. 파일은 PC 에 저장되고 받은 세션에는 그 경로로 간다 (휴대폰이 보낸 경로·이름의 폴더는 버린다).
		const memo = Buffer.from('회의 메모\n');
		const withFile = await api(mobile, phone.token, '/api/broadcast', { sessionIds: [first], text: '첨부를 읽어 주세요', attachments: [{ name: '../메모.txt', mimeType: 'text/plain', data: memo.toString('base64') }, { name: 'x', mimeType: 'text/plain', data: '' }] });
		assert.equal(withFile.status, 200, withFile.text);
		const received = await until(() => hub.agentFor(first).sent.find(item => item.text === '첨부를 읽어 주세요'), '첨부 지시를 받음');
		assert.equal(received.attachments.length, 1, '빈 첨부는 버린다');
		assert.equal(received.attachments[0].name, '메모.txt');
		assert.ok(received.attachments[0].path && received.attachments[0].path.startsWith(join(hub.dir, 'sessionHub', 'attachments', first)), received.attachments[0].path);
		assert.deepEqual(await readFile(received.attachments[0].path), memo);
		await hub.agentFor(first).reply('읽었습니다.');
		await untilSettled(hub.core, first);
	});

	test('AI일감: 보드와 흐름(배치·작업 시간)을 받고, 기록이 바뀌면 기다리던 요청이 돌아온다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '일감 시험' })).json.id;
		const record = event => hub.core.recordTaskEvent({ issueKey: 'MOB-1', sessionId, sessionName: '일감 시험', ...event });
		await record({ kind: 'born', summary: '로그인 고치기', title: '로그인 고치기', purpose: '로그인 버그 고쳐줘', status: 'doing', actor: 'system' });
		await record({ kind: 'work', summary: '로그인 고치기', worktree: 'C:\\PC\\비밀\\폴더' });
		await record({ kind: 'step', summary: '원인 찾기', progress: 50 });
		await record({ kind: 'commit', summary: '토큰 갱신', cl: '4f2a1c9d00', repo: 'app', vcs: 'git', worktree: 'C:\\PC\\비밀\\폴더' });

		// 기록이 바뀌면 기다리던 요청이 바로 돌아온다.
		const { gen } = (await api(mobile, phone.token, '/api/tasks')).json;
		const waiting = call(mobile.port, '/remote/wait', { token: phone.token, body: { gen } });
		await delay(200);
		await record({ kind: 'report', summary: '고쳤습니다', durationMs: 5000, progress: 100 });
		assert.notEqual((await waiting).json.gen, gen);

		const board = (await api(mobile, phone.token, '/api/tasks')).json.tasks.find(task => task.issueKey === 'MOB-1');
		const flow = (await api(mobile, phone.token, '/api/task', { issueKey: 'MOB-1' })).json;
		assert.deepStrictEqual({
			board: [board.title, board.status, board.purpose, board.sessions.map(session => session.name), 'sessionIds' in board, board.lastEvent.kind, board.agentCount, typeof board.workMs, board.changes],
			events: flow.events.map(event => [event.kind, 'worktree' in event]),
			nodes: flow.flow.nodes.map(node => [node.lane === sessionId, node.row, node.column]),
			lanes: flow.flow.lanes.map(lane => flow.names[lane.id]),
			units: flow.work.units.map(unit => [unit.agents.length, unit.open]),
			effort: [flow.work.effort.agentCount, flow.task.agentCount],
			// PC 경로는 휴대폰에 보내지 않는다.
			leaked: JSON.stringify(flow).includes('비밀'),
		}, {
			board: ['로그인 고치기', 'doing', '로그인 버그 고쳐줘', ['일감 시험'], false, 'report', 1, 'number', ['4f2a1c9d00']],
			events: [['born', false], ['work', false], ['step', false], ['commit', false], ['report', false]],
			nodes: [[true, 0, 0], [true, 1, 0], [true, 2, 0], [true, 3, 0], [true, 4, 0]],
			lanes: ['일감 시험'],
			units: [[1, false]],
			effort: [1, 1],
			leaked: false,
		});
		assert.equal((await api(mobile, phone.token, '/api/task', { issueKey: 'NONE-9' })).status, 404);

		// 이 일감에서 떠난 세션(지금 이 일감을 들고 있지 않음)은 다른 일로 바빠도 '떠남'으로 보이고, 든 세션은 제 상태로 보인다.
		const holder = await hub.core.createSession({ kind: 'claude', name: '일감 든 세션', issueKey: 'MOB-1' });
		const chips = (await api(mobile, phone.token, '/api/tasks')).json.tasks.find(task => task.issueKey === 'MOB-1').sessions;
		assert.deepStrictEqual(chips.map(session => [session.name, session.state === 'left', session.pendingQuestions]), [['일감 시험', true, 0], ['일감 든 세션', false, 0]]);
		await hub.core.deleteSession(holder.id, true);
	});

	test('대화 화면에서 모델·생각 깊이·권한·자동 압축을 바꾸고, 하던 일에 적용됐는지 받는다', async () => {
		const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '휴대폰 설정', firstMessage: '일해 주세요' })).json.id;
		const options = (await api(mobile, phone.token, '/api/options', { kind: 'claude' })).json;
		assert.ok(options.permissionModes.some(mode => mode.id === 'bypassPermissions'), '권한 목록을 받는다');
		assert.ok(Array.isArray(options.models) && Array.isArray(options.efforts));

		// 일하는 중: CLI 가 받으면 바로 적용, 받지 않으면 남은 설정으로 알린다.
		const agent = hub.agentFor(sessionId);
		const changed = await api(mobile, phone.token, '/api/settings', { sessionId, permissionMode: 'acceptEdits', autoCompact: 200000 });
		assert.deepEqual(changed.json, { pending: [] });
		assert.deepEqual(agent.controls, [['permissionMode', 'acceptEdits'], ['autoCompact', 200000]]);
		agent.acceptsControl = false;
		assert.deepEqual((await api(mobile, phone.token, '/api/settings', { sessionId, model: 'haiku' })).json, { pending: ['model'] });
		const session = (await api(mobile, phone.token, '/api/overview')).json.sessions.find(item => item.id === sessionId);
		assert.deepEqual([session.permissionMode, session.autoCompact, session.model, session.pendingSettings], ['acceptEdits', 200000, 'haiku', ['model']]);

		// 기본으로 되돌리기와 잘못된 값.
		assert.equal((await api(mobile, phone.token, '/api/settings', { sessionId, autoCompact: null, model: '' })).status, 200);
		assert.equal((await api(mobile, phone.token, '/api/settings', { sessionId, autoCompact: 5000 })).status, 400);
		const reset = (await api(mobile, phone.token, '/api/overview')).json.sessions.find(item => item.id === sessionId);
		assert.deepEqual([reset.autoCompact, reset.model], [undefined, undefined]);
		await agent.reply('했습니다.');
		await untilSettled(hub.core, sessionId);
	});

	test('PC의 기본 도구를 먼저 보여 주고 휴대폰에서 직접 고른 빈 모델과 깊이를 유지한다', async () => {
		await hub.core.setSessionDefaults('codex');
		await hub.core.setSessionDefaults('claude', { model: 'sonnet', effort: 'high', permissionMode: 'plan' });
		try {
			assert.equal((await api(mobile, phone.token, '/api/kinds')).json.kinds[0].id, 'codex');
			const options = (await api(mobile, phone.token, '/api/options', { kind: 'claude' })).json;
			assert.deepEqual([options.defaultModel, options.defaultEffort, options.defaultPermissionMode], ['sonnet', 'high', 'plan']);
			const created = await api(mobile, phone.token, '/api/create', { kind: 'claude', model: '', effort: '', permissionMode: 'manual' });
			const session = (await hub.core.getSnapshot()).sessions.find(item => item.id === created.json.id);
			assert.deepEqual([session.model, session.effort, session.permissionMode], [undefined, undefined, 'manual']);
		} finally {
			await hub.core.setSessionDefaults('claude');
			await hub.core.setSessionDefaults('claude', {});
		}
	});

	test('새 세션을 고른 모델·생각 깊이·권한으로 만들고, 목록에 없는 값은 거절한다', async () => {
		const options = (await api(mobile, phone.token, '/api/options', { kind: 'claude' })).json;
		assert.ok(options.permissionModes.some(mode => mode.id === options.defaultPermissionMode), '새 세션 화면이 처음 보일 권한을 받는다');
		const model = options.models[0]?.id ?? '';
		const effort = options.efforts.at(-1)?.id ?? '';
		const created = await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '설정 고른 세션', model, effort, permissionMode: 'acceptEdits' });
		assert.equal(created.status, 200, created.text);
		const session = (await api(mobile, phone.token, '/api/overview')).json.sessions.find(item => item.id === created.json.id);
		assert.deepEqual([session.model ?? '', session.effort ?? '', session.permissionMode], [model, effort, 'acceptEdits']);

		const before = (await api(mobile, phone.token, '/api/overview')).json.sessions.length;
		const wrong = await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '잘못된 권한', permissionMode: 'yolo' });
		assert.equal(wrong.status, 400);
		assert.match(wrong.json.error, /고를 수 없는 권한/);
		assert.equal((await api(mobile, phone.token, '/api/dispatch', { text: '아무 일', permissionMode: 'yolo' })).status, 400);
		assert.equal((await api(mobile, phone.token, '/api/overview')).json.sessions.length, before, '거절하면 세션을 만들지 않는다');
	});

	test('휴대폰 관리창에 세션 생성 시각과 마지막 참여 일감 종료 시각을 보낸다', async () => {
		const owner = await hub.core.createSession({ kind: 'codex', name: '정렬 시험' });
		const read = async () => (await api(mobile, phone.token, '/api/overview')).json.sessions.find(s => s.id === owner.id);
		const first = await read();
		assert.ok(first.createdAt > 0);
		assert.equal(first.lastClosedAt, undefined);
		for (const issueKey of ['MOB-800', 'MOB-801']) {
			await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '종료 시각 시험', status: 'doing', sessionId: owner.id });
			await hub.core.setTaskStatus(issueKey, 'review');
			await hub.core.setTaskStatus(issueKey, 'done');
			const task = (await hub.core.getTasks()).find(t => t.issueKey === issueKey);
			assert.ok(task.closedAt > 0);
			assert.equal((await read()).lastClosedAt, task.closedAt);
		}
	});

	test('검토 피드백은 담당 세션에만 원문과 일감 번호, 표시한 화면을 전달한다', async t => {
		const issueKey = 'MOB-171';
		const other = await hub.core.createSession({ kind: 'codex', issueKey });
		const owner = await hub.core.createSession({ kind: 'codex', issueKey });
		await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '피드백 시험', status: 'doing', sessionId: owner.id, sessionName: owner.name });
		const send = t.mock.method(hub.core, 'sendBetweenSessions', async () => {});
		const message = '  첫 줄\n둘째 줄  ';
		const feedback = (patch = {}, path = '/api/review-feedback') =>
			api(mobile, phone.token, path, { issueKey, previous: 'review', sessionId: owner.id, message, ...patch });
		assert.equal((await feedback({ previous: 'doing' })).status, 400);
		assert.equal((await api(mobile, phone.token, '/api/tasks')).json.attachable, true);
		const mark = [{ name: '표시.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
		assert.equal((await feedback({ previous: 'doing', message: '표시한 곳 수정', attachments: mark }, '/api/board/feedback')).status, 200);
		assert.deepEqual(send.mock.calls.at(-1).arguments, [undefined, owner.id, '[' + issueKey + '] 피드백: 표시한 곳 수정', undefined, mark], '진행 중 일감 피드백의 첨부도 전달한다');
		send.mock.resetCalls();
		const reviewing = async () => {
			const overview = (await api(mobile, phone.token, '/api/overview')).json;
			assert.equal(overview.reportOwners[issueKey], owner.id, '진행·검토 보고 모두 현재 담당에게 연결');
			return overview.sessions.find(s => s.id === owner.id).reviewing;
		};
		assert.equal(await reviewing(), false);
		await hub.core.setTaskStatus(issueKey, 'review');
		assert.equal(await reviewing(), true);
		const locked = (await api(mobile, phone.token, '/api/overview')).json.sessions.find(s => s.id === other.id);
		assert.equal(locked.reviewing, false);
		assert.equal(locked.reviewLocked, true);
		assert.equal((await feedback({}, '/api/board/feedback')).status, 400);
		assert.equal((await feedback({ sessionId: 'missing' })).status, 409);
		assert.equal((await feedback({ previous: 'doing' })).status, 409);
		assert.equal((await feedback({ message: '  ' })).status, 400);
		assert.equal(send.mock.callCount(), 0);
		assert.equal((await feedback()).status, 200);
		assert.deepEqual(send.mock.calls.map(call => call.arguments), [[undefined, owner.id, message, issueKey]]);
		const attachments = [{ name: 'feedback.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
		for (const media of ['그림.png', '동작.mp4 · 1.250초']) {
			const note = '[화면 피드백] ' + media + '\n표시한 곳 수정';
			assert.equal((await feedback({ message: note, attachments })).status, 200);
			assert.deepEqual(send.mock.calls.at(-1).arguments, [undefined, owner.id, note, issueKey, attachments]);
		}
	});

	test('휴대폰 사용자는 검토 중인 일감만 완료로 옮긴다', async () => {
		const issueKey = 'MOB-141';
		const approve = () => api(mobile, phone.token, '/api/approve-task', { issueKey });
		await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '검토 시험', status: 'doing' });
		assert.equal((await approve()).status, 409);
		await hub.core.setTaskStatus(issueKey, 'review');
		const tasks = (await api(mobile, phone.token, '/api/tasks')).json.tasks;
		assert.equal(tasks.find(task => task.issueKey === issueKey).status, 'review');
		assert.equal((await approve()).status, 200);
		assert.equal((await hub.core.getTasks()).find(task => task.issueKey === issueKey).status, 'done');
		assert.equal((await approve()).status, 409);
	});

	test('휴대폰에서 코덱스 일감을 클로드에 넘겨 완료를 요청한다', async () => {
		const issueKey = 'MOB-2';
		const source = await hub.core.createSession({ kind: 'codex', issueKey });
		await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '인계 시험', status: 'doing', sessionId: source.id, sessionName: source.name });
		const result = await api(mobile, phone.token, '/api/finish-task-with-claude', { issueKey });
		assert.equal(result.status, 200, result.text);
		const next = (await hub.core.getSnapshot()).sessions.find(session => session.id === result.json.sessionId);
		assert.equal(next.kind, 'claude');
		assert.equal(next.issueKey, issueKey);
		assert.equal(next.cwd, source.cwd);
	});

	test('휴대폰에서 일감을 빨리 진행하라고 시키고, 검토 중이면 거절한다', async () => {
		const issueKey = 'MOB-3';
		const session = await hub.core.createSession({ kind: 'claude', issueKey });
		await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '빨리 진행 시험', status: 'doing', sessionId: session.id, sessionName: session.name });
		const hurry = key => api(mobile, phone.token, '/api/hurry-task', { issueKey: key });
		assert.equal((await hurry(' ')).status, 400);
		const result = await hurry(issueKey);
		assert.equal(result.status, 200, result.text);
		assert.equal(result.json.sessionId, session.id);
		await hub.core.setTaskStatus(issueKey, 'review');
		assert.equal((await hurry(issueKey)).status, 400);
	});

	test('이어서 하기는 고른 세션만 깨운다', async () => {
		const sessionOf = async id => (await api(mobile, phone.token, '/api/overview')).json.sessions.find(session => session.id === id);
		const stop = async name => {
			const id = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name })).json.id;
			assert.equal((await api(mobile, phone.token, '/api/send', { sessionId: id, text: `${name} 고쳐 줘` })).status, 200);
			const agent = await until(() => hub.agentFor(id), '에이전트');
			agent.emit({ type: 'tool-start', id: `w-${id}`, name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: `${name} 고치기`, steps: [{ text: '고치기', status: 'active' }] } });
			await until(async () => (await sessionOf(id)).issueKey, '일감');
			agent.emit({ type: 'turn-end', ok: false, durationMs: 5, error: '오류' });
			await until(async () => (await sessionOf(id)).stalled, '멈춤');
			return id;
		};
		const [left, picked] = [await stop('남길 일'), await stop('고른 일')];
		const resume = sessionId => api(mobile, phone.token, '/api/resume-session', { sessionId });
		assert.deepEqual((await resume('없는-세션')).json, { resumed: [], failed: [] });
		assert.deepEqual((await resume(picked)).json, { resumed: ['고른 일'], failed: [] });
		assert.deepEqual([(await sessionOf(left)).stalled, (await sessionOf(picked)).state], [true, 'busy'], '고르지 않은 일은 그대로 둔다');
		for (const id of [left, picked]) {
			assert.equal((await api(mobile, phone.token, '/api/delete-session', { sessionId: id })).status, 200);
		}
	});

	test('멈춘 일 깨우기, 세션 지우기, 일감 지우기', async () => {
		const woke = await api(mobile, phone.token, '/api/resume-stalled', {});
		assert.equal(woke.status, 200, woke.text);
		assert.ok(Array.isArray(woke.json.resumed) && Array.isArray(woke.json.failed));
		assert.equal((await api(mobile, phone.token, '/api/resume-session', {})).status, 400, '고르지 않으면 모두 깨우지 않는다');
		assert.deepEqual((await api(mobile, phone.token, '/api/resume-session', { sessionId: '없는-세션' })).json, { resumed: [], failed: [] });

		const id = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name: '지울 세션' })).json.id;
		assert.equal((await api(mobile, phone.token, '/api/delete-session', { sessionId: id })).status, 200);
		assert.ok(!(await api(mobile, phone.token, '/api/overview')).json.sessions.some(session => session.id === id), '지운 세션은 목록에서 빠진다');
		assert.equal((await api(mobile, phone.token, '/api/delete-session', { sessionId: id })).status, 404);

		// 고르지 않으면 대화 기록은 남고, 고르면 대화 기록과 보낸 첨부 파일까지 지운다.
		const historyOf = sessionId => join(hub.dir, 'SessionHubHistory', `${sessionId}.jsonl`);
		const attachmentsOf = sessionId => join(hub.dir, 'sessionHub', 'attachments', sessionId);
		const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
		const sendWithImage = async name => {
			const sessionId = (await api(mobile, phone.token, '/api/create', { kind: 'claude', name })).json.id;
			assert.equal((await api(mobile, phone.token, '/api/send', { sessionId, text: '이 그림을 봐 줘', attachments: [{ name: '그림.png', mimeType: 'image/png', data: image.toString('base64') }] })).status, 200);
			await until(() => existsSync(historyOf(sessionId)) && existsSync(attachmentsOf(sessionId)), '대화 기록과 첨부가 저장됨');
			return sessionId;
		};
		const kept = await sendWithImage('기록 남길 세션');
		assert.equal((await api(mobile, phone.token, '/api/delete-session', { sessionId: kept, deleteHistory: false })).status, 200);
		assert.deepEqual([existsSync(historyOf(kept)), existsSync(attachmentsOf(kept))], [true, true], '고르지 않으면 대화 기록은 PC 에 남는다');
		const gone = await sendWithImage('기록까지 지울 세션');
		assert.equal((await api(mobile, phone.token, '/api/delete-session', { sessionId: gone, deleteHistory: true })).status, 200);
		assert.ok(!(await api(mobile, phone.token, '/api/overview')).json.sessions.some(session => session.id === gone));
		await until(() => !existsSync(historyOf(gone)), '대화 기록 파일이 지워짐');
		assert.equal(existsSync(attachmentsOf(gone)), false, '보낸 첨부 파일도 지운다');

		assert.equal((await api(mobile, phone.token, '/api/delete-task', {})).status, 400);
		assert.equal((await api(mobile, phone.token, '/api/delete-task', { issueKey: 'AI-99' })).status, 200);
	});

	test('휴대폰에 열어 두지 않은 기능은 쓸 수 없다', async () => {
		const response = await api(mobile, phone.token, '/api/delete', { sessionId: 'x' });
		assert.equal(response.status, 400);
		assert.match(response.json.error, /쓸 수 없는 기능/);
		assert.equal((await api(mobile, phone.token, '/api/create', { kind: 'gpt' })).status, 400);
		assert.equal((await call(mobile.port, '/remote/nothing', { token: phone.token, body: {} })).status, 404);
	});
});

// ---- NAS 중계 ----

const relayScript = process.env['ENSEMBLE_RELAY_SCRIPT'] || 'C:\\AICompany\\relay\\ensemble-relay.mjs';

describe('NAS 중계를 거친 접속 (기존 앙상블의 중계 스크립트 사용)', { skip: existsSync(relayScript) ? false : `중계 스크립트가 없음: ${relayScript}` }, () => {

	let hub;
	let mobile;
	let relay;
	let relayPort;
	const sockets = new Set();
	const stored = [];

	const nonce = () => crypto.randomBytes(12).toString('hex');
	/** 휴대폰 앱처럼 중계에 자기소개를 하고, PC 와 이어진 소켓을 돌려준다. */
	function phoneTunnel(pcId, deviceId, key) {
		return new Promise((resolve, reject) => {
			const socket = net.connect(relayPort, '127.0.0.1', () => {
				const ts = String(Math.floor(Date.now() / 1000));
				const n = nonce();
				socket.write(`ENS1 PHONE ${pcId} ${deviceId} ${ts} ${n} ${relayClient.relayHmac(key, `phone|${pcId}|${deviceId}|${ts}|${n}`)}\n`);
				resolve(socket);
			});
			socket.on('error', reject);
		});
	}

	before(async () => {
		const { createRelay } = await import(pathToFileURL(relayScript).href);
		// 비밀키 없이 시작한다. PC 가 처음 연결할 때 스스로 등록해야 한다.
		relay = createRelay({ secret: [], store: secret => stored.push(secret), gateways: () => [], wake: () => { }, log: () => { } });
		relay.server.on('connection', socket => {
			sockets.add(socket);
			socket.on('close', () => sockets.delete(socket));
		});
		relayPort = await new Promise(resolve => relay.server.listen(0, '127.0.0.1', () => resolve(relay.server.address().port)));
		hub = await openHub();
		mobile = await openMobile(hub, { relayed: true, port: await freePort() });
	});

	after(async () => {
		mobile.core.dispose();
		relay.server.close();
		for (const socket of sockets) {
			socket.destroy();
		}
		await hub.close();
		await removeDir(hub.dir);
	});

	test('PC 가 중계에 스스로 등록하고 연결을 유지한다', async () => {
		const status = await mobile.core.configureRelay({ host: '127.0.0.1', lanHost: '127.0.0.1', port: relayPort, enabled: true });
		assert.match(status.relay.secret, /^[0-9a-f]{64}$/);
		await until(async () => (await mobile.core.getStatus()).relay.state === '연결됨', 'PC 가 중계에 연결됨', 30000);
		assert.deepEqual(stored, [status.relay.secret], '중계가 받은 비밀키가 PC 의 것과 같다');
		assert.equal(relay.pcs.has(relayClient.relayId(status.relay.secret)), true);
	});

	test('중계로는 출입권이 든 QR 없이 페어링할 수 없다', async () => {
		// 실제 앱에서는 PC 안(127.0.0.1)에서 온 연결이 곧 중계를 거친 연결이다.
		const response = await call(mobile.port, '/remote/pair', { body: { code: '123456', device: '모르는 휴대폰', confirm: '1234' } });
		assert.equal(response.status, 403);
	});

	test('집 밖의 휴대폰이 QR 을 스캔해 페어링하고, PC 에서 허용해야 끝난다', async () => {
		const secret = (await mobile.core.getStatus()).relay.secret;
		const pcId = relayClient.relayId(secret);
		const status = await mobile.core.beginPairing();
		assert.equal(status.pairing.viaRelay, true);
		const uri = new URL(status.pairing.uri);
		assert.equal(uri.searchParams.get('rh'), '127.0.0.1');
		assert.equal(uri.searchParams.get('rp'), String(relayPort));
		assert.equal(uri.searchParams.get('rc'), pcId);
		const ticket = uri.searchParams.get('rt');
		const ticketKey = uri.searchParams.get('rk');
		assert.equal(ticketKey, relayClient.deviceKey(secret, pcId, ticket));
		assert.equal(status.pairing.uri.includes(secret), false, 'QR 에 중계 비밀키는 넣지 않는다');
		encodeQr(status.pairing.uri, 'M');
		await until(() => relay.pcs.get(pcId)?.allow.has(ticket), '중계가 출입권을 알게 됨', 5000);

		// 확인 번호가 없으면 받지 않는다. (옛 앱)
		const old = await call(mobile.port, '/remote/pair', { tunnel: await phoneTunnel(pcId, ticket, ticketKey), body: { code: status.pairing.code, device: '옛 앱' } });
		assert.equal(old.status, 400);

		// 코드를 한 번 쓰면 사라지므로 새로 만든다.
		const again = await mobile.core.beginPairing();
		const uri2 = new URL(again.pairing.uri);
		const ticket2 = uri2.searchParams.get('rt');
		await until(() => relay.pcs.get(pcId)?.allow.has(ticket2), '새 출입권', 5000);
		const pairing = call(mobile.port, '/remote/pair', { tunnel: await phoneTunnel(pcId, ticket2, uri2.searchParams.get('rk')), body: { code: again.pairing.code, device: '밖에 있는 휴대폰', confirm: '4821' } });

		// PC 화면에 승인 요청이 뜬다.
		await until(async () => !!(await mobile.core.getStatus()).approval, 'PC 에 승인 요청이 뜸', 8000);
		const approval = (await mobile.core.getStatus()).approval;
		assert.equal(approval.device, '밖에 있는 휴대폰');
		assert.equal(approval.confirm, '4821');
		assert.equal((await mobile.core.getStatus()).devices.length, 0, '허용 전에는 기기가 등록되지 않는다');
		const decided = await mobile.core.decidePairing(approval.id, true);
		assert.equal(decided.approval, undefined, '허용한 뒤 돌려주는 상태에는 요청이 남아 있지 않다');
		assert.equal(decided.devices.length, 1);

		const paired = await pairing;
		assert.equal(paired.status, 200, paired.text);
		assert.equal(paired.fingerprint, mobile.fingerprint, '중계를 거쳐도 PC 의 인증서 그대로다 (중계는 내용을 읽지 못한다)');
		const info = paired.json.relay;
		assert.deepEqual(info, { host: '127.0.0.1', lanHost: '127.0.0.1', port: relayPort, pc: pcId, device: paired.json.deviceId, key: relayClient.deviceKey(secret, pcId, paired.json.deviceId) });
		const device = (await mobile.core.getStatus()).devices[0];
		assert.equal(device.via, 'relay');

		// 이후에는 기기 전용 키로 중계를 지나 접속한다.
		await until(() => relay.pcs.get(pcId)?.allow.has(info.device), '중계가 새 기기를 알게 됨', 5000);
		const ping = await call(mobile.port, '/remote/ping', { tunnel: await phoneTunnel(pcId, info.device, info.key), token: paired.json.token, body: {} });
		assert.equal(ping.status, 200);
		assert.equal(ping.json.ok, true);
		const refreshed = await call(mobile.port, '/remote/relay', { token: paired.json.token, body: {} });
		assert.equal(refreshed.status, 200);
		assert.deepEqual(refreshed.json, info);
		const snapshot = await call(mobile.port, '/remote/api', { tunnel: await phoneTunnel(pcId, info.device, info.key), token: paired.json.token, body: { url: '/api/overview' } });
		assert.equal(snapshot.json.computer, 'TEST-PC');

		// 연결을 끊은 기기는 중계도 지나지 못한다.
		await mobile.core.revokeDevice(info.device);
		await until(() => !relay.pcs.get(pcId)?.allow.has(info.device), '중계가 기기를 잊음', 5000);
		const blocked = await call(mobile.port, '/remote/ping', { tunnel: await phoneTunnel(pcId, info.device, info.key), token: paired.json.token, body: {}, timeout: 5000 }).then(response => `응답 ${response.status}`, () => '중계가 끊음');
		assert.equal(blocked, '중계가 끊음');
	});

	test('PC 에서 거부하면 페어링되지 않는다', async () => {
		const secret = (await mobile.core.getStatus()).relay.secret;
		const pcId = relayClient.relayId(secret);
		const status = await mobile.core.beginPairing();
		const uri = new URL(status.pairing.uri);
		const ticket = uri.searchParams.get('rt');
		await until(() => relay.pcs.get(pcId)?.allow.has(ticket), '출입권', 5000);
		const pairing = call(mobile.port, '/remote/pair', { tunnel: await phoneTunnel(pcId, ticket, uri.searchParams.get('rk')), body: { code: status.pairing.code, device: '거부할 휴대폰', confirm: '0007' } });
		await until(async () => !!(await mobile.core.getStatus()).approval, '승인 요청', 8000);
		await mobile.core.decidePairing((await mobile.core.getStatus()).approval.id, false);
		const response = await pairing;
		assert.equal(response.status, 400);
		assert.match(response.json.error, /거부/);
		assert.equal((await mobile.core.getStatus()).devices.length, 0);
	});
});

describe('휴대폰 앱 새 버전 (PC 에 있는 APK)', () => {

	let hub;
	let mobile;
	let apk;

	before(async () => {
		hub = await openHub();
		const dir = join(hub.dir, 'apk');
		mkdirSync(dir, { recursive: true });
		apk = join(dir, 'Ensemble.apk');
		mobile = await openMobile(hub, { port: await freePort(), mobileApk: apk });
	});

	after(async () => {
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	test('정보 파일까지 다 만든 APK 만 페어링한 휴대폰에 알리고 내려준다', async () => {
		const { token } = await pair(mobile);
		const hello = async (withToken = true) => (await call(mobile.port, '/remote/hello', { method: 'GET', token: withToken ? token : undefined })).json.mobileApp;
		assert.equal(await hello(), undefined, '아직 APK 가 없다');
		assert.equal((await call(mobile.port, '/remote/app.apk', { method: 'GET', token })).status, 404);

		const bytes = crypto.randomBytes(70_000);
		writeFileSync(apk, bytes);
		assert.equal(await hello(), undefined, '정보 파일이 없으면(만드는 중) 알리지 않는다');
		writeFileSync(`${apk}.json`, JSON.stringify({ version: '2.1.5', versionCode: 20105, size: bytes.length + 10 }));
		assert.equal(await hello(), undefined, '정보 파일의 크기가 APK 와 다르면 알리지 않는다');
		writeFileSync(`${apk}.json`, JSON.stringify({ version: '2.1.5', versionCode: 20105, size: bytes.length }));
		const want = { version: '2.1.5', versionCode: 20105, size: bytes.length, sha256: sha256(bytes) };
		assert.deepEqual(await hello(), want);

		// 페어링하지 않은 쪽에는 알리지 않고 내려주지도 않는다.
		assert.equal(await hello(false), undefined);
		assert.equal((await call(mobile.port, '/remote/app.apk', { method: 'GET' })).status, 401);

		// 앱을 닫아도 하는 작업 알림 확인에서도 새 앱을 안다.
		const sessions = await call(mobile.port, '/remote/sessions', { token, body: {} });
		assert.equal(sessions.status, 200, sessions.text);
		assert.deepEqual(sessions.json.mobileApp, want);

		const got = await call(mobile.port, '/remote/app.apk', { method: 'GET', token });
		assert.equal(got.status, 200);
		assert.equal(got.headers['content-type'], 'application/vnd.android.package-archive');
		assert.equal(sha256(got.raw), want.sha256);
	});
});
