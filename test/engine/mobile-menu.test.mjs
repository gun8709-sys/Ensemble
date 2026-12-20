// 휴대폰 메뉴: 사용량 따라 AI 고르기 설정과 PC 전원(끄기·절전·다시 켜기).
// 휴대폰은 띄우지 않는다. 앱이 보내는 것과 같은 /remote/api 요청을 Node 로 보낸다. PC 전원은 가짜 제어로 대신한다 (진짜로 끄지 않는다).

import assert from 'node:assert/strict';
import https from 'node:https';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, freePort, openHub, removeDir, repoRoot, until } from './helpers.mjs';

const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));

async function openMobile(hub, power) {
	const core = new MobileConnectCore({
		dataDir: join(hub.dir, 'mobile'),
		webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
		attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
		hub: hub.core,
		computerName: 'TEST-PC',
		version: '9.9.9',
		treatLoopbackAsRelayed: false,
		power,
		log: () => { },
	});
	await core.setPort(await freePort());
	await core.setEnabled(true);
	await until(async () => (await core.getStatus()).running, '모바일 서버가 열림', 8000);
	return { core, port: (await core.getStatus()).port };
}

function post(port, path, body, token) {
	return new Promise((resolve, reject) => {
		const payload = Buffer.from(JSON.stringify(body));
		const headers = { 'Content-Type': 'application/json', 'Content-Length': String(payload.length), 'X-Ensemble': '1' };
		if (token) {
			headers['Authorization'] = `Bearer ${token}`;
		}
		const request = https.request({ host: '127.0.0.1', port, path, method: 'POST', rejectUnauthorized: false, agent: false, headers }, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
		});
		request.on('error', reject);
		request.end(payload);
	});
}

async function pair(mobile) {
	const status = await mobile.core.beginPairing();
	const response = await post(mobile.port, '/remote/pair', { code: status.pairing.code, device: '시험 휴대폰' });
	assert.equal(response.status, 200);
	return response.json.token;
}

/** PC 전원 대신: 부른 동작을 모으고, 끄기·다시 켜기는 1분 뒤로 걸어 둔 것처럼 보인다. */
function fakePower() {
	const calls = [];
	let pending;
	return {
		calls,
		get scheduled() {
			return pending;
		},
		async run(action) {
			calls.push(action);
			pending = action === 'shutdown' || action === 'reboot' ? { action, at: Date.now() + 60_000 } : action === 'cancel' ? undefined : pending;
		},
	};
}

describe('휴대폰 메뉴: 사용량 따라 AI 고르기', () => {

	let hub;
	let mobile;
	let token;

	before(async () => {
		hub = await openHub();
		mobile = await openMobile(hub);
		token = await pair(mobile);
	});

	after(async () => {
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const api = (url, data = {}) => post(mobile.port, '/remote/api', { url, data }, token);

	test('컨텍스트 최적화는 PC와 휴대폰이 공유하며 변경한 항목만 저장한다', async () => {
		const path = '/api/context-optimization';
		assert.deepEqual((await api(path)).json, { dots: true, concise: false });
		await hub.core.setContextOptimization({ dots: false });
		assert.deepEqual((await api(path + '/set', { concise: true })).json, { dots: false, concise: true });
		for (const data of [{}, { dots: 'false' }, { concise: true, extra: false }]) {
			assert.equal((await api(path + '/set', data)).status, 400);
		}
		assert.deepEqual((await hub.core.getSnapshot()).contextOptimization, { dots: false, concise: true });
		await hub.core.setContextOptimization({ dots: true, concise: false });
	});

	test('휴대폰 긴축 설정과 열린 세션 변경은 PC에 반영되고 잘못된 권한은 거부한다', async () => {
		const a = await hub.core.createSession({ kind: 'claude', cwd: hub.dir, model: 'opus' });
		const b = await hub.core.createSession({ kind: 'claude', cwd: hub.dir });
		await hub.core.updateSession(b.id, { reviewer: { role: '검토', scope: '검토 전용' } });
		assert.equal((await api('/api/economy')).json.enabled, false);
		assert.equal((await api('/api/economy/set', { kind: 'claude', model: 'haiku' })).status, 200);
		await api('/api/economy/set', { kind: 'claude', effort: 'low' });
		assert.equal((await api('/api/economy/set', { enabled: true })).json.enabled, true);
		assert.deepEqual((await hub.core.getSnapshot()).economy.claude, { model: 'haiku', effort: 'low' });
		assert.equal((await api('/api/economy/set', { kind: 'claude', permissionMode: 'plan' })).status, 400);
		assert.equal((await api('/api/settings/bulk', { kind: 'claude', permissionMode: 'wrong' })).status, 400);
		assert.equal((await api('/api/settings/bulk', { kind: 'claude', permissionMode: 'plan' })).json.count, 1);
		const sessions = (await hub.core.getSnapshot()).sessions;
		assert.equal(sessions.find(s => s.id === a.id).permissionMode, 'plan');
		assert.equal(sessions.find(s => s.id === b.id).permissionMode, 'manual');
		assert.equal((await api('/api/economy/set', { enabled: false })).json.enabled, false);
	});

	test('지금 설정과 판단을 받는다', async () => {
		const response = await api('/api/usage-routing');
		assert.equal(response.status, 200);
		assert.deepEqual(response.json.routing, { enabled: true, margin: 15, reserve: 10, excluded: [] });
		assert.equal(response.json.editable, true);
		assert.ok(Array.isArray(response.json.usages));
	});

	test('휴대폰에서 켜고 끄고 기준을 바꾸면 PC 설정에도 남는다', async () => {
		let response = await api('/api/usage-routing/set', { margin: 30, reserve: 0 });
		assert.equal(response.status, 200);
		assert.deepEqual(response.json.routing, { enabled: true, margin: 30, reserve: 0, excluded: [] });
		response = await api('/api/usage-routing/set', { enabled: false });
		assert.deepEqual(response.json.routing, { enabled: false, margin: 30, reserve: 0, excluded: [] });
		assert.deepEqual((await hub.core.getSnapshot()).usageRouting, { enabled: false, margin: 30, reserve: 0, excluded: [] });
		response = await api('/api/usage-routing/set', { excluded: ['codex'] });
		assert.deepEqual(response.json.routing.excluded, ['codex'], '휴대폰에서 뺀 AI 도 PC 설정에 남는다');
		assert.match(response.json.note, /설정에서 .* 빼 둠/);
		assert.equal((await api('/api/usage-routing/set', { excluded: ['claude', 'codex'] })).status, 400, '둘 다 뺄 수는 없다');
		assert.equal((await api('/api/usage-routing/set', { excluded: ['gemini'] })).status, 400);
		response = await api('/api/usage-routing/set', { excluded: [] });
		assert.deepEqual(response.json.routing.excluded, []);
		response = await api('/api/usage-routing/set', { enabled: true, margin: 15, reserve: 10 });
		assert.deepEqual(response.json.routing, { enabled: true, margin: 15, reserve: 10, excluded: [] });
	});

	test('숫자가 아닌 기준은 거절한다', async () => {
		const response = await api('/api/usage-routing/set', { margin: 'abc' });
		assert.equal(response.status, 400);
	});

	test('전원 제어가 없는 PC 면 전원 카드를 숨기게 알리고, 부르면 거절한다', async () => {
		const status = await api('/api/pc-power/status');
		assert.equal(status.json.available, false);
		const response = await api('/api/pc-power', { action: 'shutdown' });
		assert.equal(response.status, 404);
	});
});

describe('휴대폰 메뉴: PC 전원', () => {

	let hub;
	let mobile;
	let token;
	let power;

	before(async () => {
		hub = await openHub();
		power = fakePower();
		mobile = await openMobile(hub, power);
		token = await pair(mobile);
	});

	after(async () => {
		mobile.core.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const api = (url, data = {}) => post(mobile.port, '/remote/api', { url, data }, token);

	test('상태: 걸어 둔 것 없음, 일하는 세션 수, 다시 켜기 안내', async () => {
		const response = await api('/api/pc-power/status');
		assert.equal(response.status, 200);
		assert.equal(response.json.available, true);
		assert.equal(response.json.scheduled, undefined);
		assert.equal(response.json.busy, 0);
		assert.match(response.json.wake.note, /NAS 중계/);
		assert.equal(response.json.wake.ready, false);
	});

	test('페어링한 기기에서만 세션 그룹과 폴더를 지정하고 설정과 일감을 관리한다', async () => {
		const group = await api('/api/session-admin/group-create', { name: '시험 그룹' });
		assert.equal(group.status, 200);
		const groupId = group.json.id;
		assert.ok((await api('/api/session-locations')).json.groups.some(g => g.id === groupId));
		assert.equal((await api('/api/create', { kind: 'claude', cwd: '../' })).status, 400);
		const created = await api('/api/create', { kind: 'claude', cwd: hub.dir, groupId });
		assert.equal(created.status, 200);
		const sessionId = created.json.id;
		assert.equal((await api('/api/session-admin/rename', { sessionId, name: '작업 확인' })).status, 200);
		const item = (await api('/api/session-admin/list')).json.sessions.find(s => s.id === sessionId);
		assert.equal(item.name, '작업 확인');
		assert.equal(item.groupId, groupId);
		assert.equal((await api('/api/pc-settings/state')).status, 200);
		assert.equal((await api('/api/pc-settings/policy', { kind: 'claude', mode: 'daily', hour: 25 })).status, 400);
		const issueKey = 'MOB-77';
		await hub.core.recordTaskEvent({ issueKey, kind: 'born', summary: '시험', status: 'doing' });
		assert.equal((await api('/api/board/status', { issueKey, previous: 'doing', status: 'todo' })).status, 200);
		assert.equal((await api('/api/board/visibility', { issueKey, previous: 'doing', removed: true })).status, 409);
		assert.equal((await api('/api/board/visibility', { issueKey, previous: 'todo', removed: true })).status, 200);
		for (const url of ['/api/session-admin/list', '/api/session-locations', '/api/pc-settings/state', '/api/board/search']) {
			assert.equal((await post(mobile.port, '/remote/api', { url, data: {} })).status, 401);
		}
	});

	test('끄기를 걸고 취소한다', async () => {
		let response = await api('/api/pc-power', { action: 'shutdown' });
		assert.equal(response.status, 200);
		assert.equal(response.json.scheduled.action, 'shutdown');
		assert.ok(response.json.scheduled.left > 50_000 && response.json.scheduled.left <= 60_000, '남은 시간(ms)으로 보낸다');
		response = await api('/api/pc-power', { action: 'cancel' });
		assert.equal(response.json.scheduled, undefined);
		await api('/api/pc-power', { action: 'sleep' });
		await api('/api/pc-power', { action: 'reboot' });
		assert.deepEqual(power.calls, ['shutdown', 'cancel', 'sleep', 'reboot']);
	});

	test('없는 동작은 거절한다', async () => {
		const response = await api('/api/pc-power', { action: 'format' });
		assert.equal(response.status, 400);
		assert.equal(power.calls.includes('format'), false);
	});

	test('페어링하지 않은 기기는 쓸 수 없다', async () => {
		const response = await post(mobile.port, '/remote/api', { url: '/api/pc-power', data: { action: 'shutdown' } });
		assert.equal(response.status, 401);
	});
});
