// 휴대폰 메뉴: 사용량 따라 AI 고르기 설정과 PC 전원(끄기·절전·다시 켜기).
// 휴대폰은 띄우지 않는다. 앱이 보내는 것과 같은 /remote/api 요청을 Node 로 보낸다. PC 전원은 가짜 제어로 대신한다 (진짜로 끄지 않는다).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, freePort, MODULE_MANIFESTS, openHub, removeDir, repoRoot, until } from './helpers.mjs';

const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));
const taskBoard = await import(compiled('sessionHub/common/taskBoard.js'));
const question = await import(compiled('sessionHub/common/sessionQuestion.js'));
const app = readFileSync(join(repoRoot, 'resources', 'ensemble-mobile', 'app.js'), 'utf8').replaceAll('\r\n', '\n');

/** 휴대폰 화면 코드의 한 부분(from 부터 to 앞까지)을 실행해 names 를 꺼낸다. scope: 그 부분이 쓰는 바깥 것. */
function phoneCode(from, to, names, scope = {}) {
	const start = app.indexOf(from);
	const end = app.indexOf(to, start);
	assert.ok(start >= 0 && end > start, from + ' 부분을 찾음');
	return new Function(...Object.keys(scope), app.slice(start, end) + '\nreturn { ' + names.join(', ') + ' };')(...Object.values(scope));
}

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
		assert.equal((await api('/api/overview')).json.resources, true);
		assert.equal((await api('/api/resources')).json.throttle, false);
		assert.equal((await api('/api/resources/throttle', { enabled: 'yes' })).status, 400);
		assert.equal((await api('/api/resources/throttle', { enabled: true })).json.throttle, true);
		assert.equal((await hub.core.getSnapshot()).throttle, true);
		assert.equal((await api('/api/resources/throttle', { enabled: false })).json.throttle, false);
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

	test('PC 에서 끈 기능을 휴대폰에 알린다', async () => {
		assert.deepEqual((await api('/api/overview')).json.modulesOff, []);
		await hub.core.setModule('economy', false);
		assert.deepEqual((await api('/api/overview')).json.modulesOff, ['economy']);
		const refused = await api('/api/economy/set', { kind: 'claude', model: 'haiku' });
		assert.notEqual(refused.status, 200);
		assert.match(refused.json.error, /기능이 꺼져 있습니다/);
		// 바로 답 받기는 답을 기다리지 않지만, 꺼져 있으면 받았다고 하지 않는다.
		await hub.core.setModule('quick-answer', false, true);
		const { id } = await hub.core.createSession({ kind: 'claude', name: '바로 답' });
		const ask = await api('/api/ask-now', { sessionId: id, text: '어디까지 했어?' });
		assert.deepEqual([ask.status, /기능이 꺼져 있습니다/.test(ask.json.error)], [400, true]);
		await hub.core.setModule('progress-report', true, true);
		await hub.core.setModule('economy', true);
		// 화면의 이름표가 있는 기능인지 (이름이 바뀌면 숨기지 못한다)
		const known = new Set(MODULE_MANIFESTS.map(item => item.id));
		const used = [...app.matchAll(/(?:ofModule\(|moduleOn\(|module: )'([a-z-]+)'/g)].map(match => match[1]);
		assert.ok(used.length > 15);
		assert.deepEqual(used.filter(id => !known.has(id)), []);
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

	test('페어링한 기기에서만 세션 폴더와 순서를 지정하고 설정과 일감을 관리한다', async () => {
		assert.ok(Array.isArray((await api('/api/session-locations')).json.recent));
		assert.equal((await api('/api/create', { kind: 'claude', cwd: '../' })).status, 400);
		const created = await api('/api/create', { kind: 'claude', cwd: hub.dir });
		assert.equal(created.status, 200);
		const sessionId = created.json.id;
		assert.equal((await api('/api/session-admin/rename', { sessionId, name: '작업 확인' })).status, 200);
		const item = (await api('/api/session-admin/list')).json.sessions.find(s => s.id === sessionId);
		assert.equal(item.name, '작업 확인');
		const second = (await api('/api/create', { kind: 'claude', cwd: hub.dir })).json.id;
		const order = async () => (await api('/api/session-admin/list')).json.sessions.map(s => s.id).filter(id => id === sessionId || id === second);
		assert.deepEqual(await order(), [sessionId, second]);
		assert.equal((await api('/api/session-admin/session-order', { sessionId: second, delta: -1 })).status, 200);
		assert.deepEqual(await order(), [second, sessionId]);
		// 휴대폰 화면 94 이하는 목록의 groups 를 펼쳐 쓰고, 순서를 바꿀 때 groupId 를 함께 보낸다.
		assert.deepEqual((await api('/api/session-admin/list')).json.groups, []);
		assert.equal((await api('/api/session-admin/session-order', { sessionId, groupId: '', delta: -1 })).status, 200);
		assert.deepEqual(await order(), [sessionId, second]);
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

describe('휴대폰 화면의 규칙은 PC 와 같다', () => {

	test('일감 카드의 정렬·거르기·검색', () => {
		const phone = phoneCode('	function sortTaskBoard(', '	function renderManage()', ['sortTaskBoard', 'inTaskBoardFilter', 'matchesTaskBoard']);
		const card = (id, title, status, updatedAt, more) => ({
			id, issueKey: id.startsWith('session:') ? undefined : id, title, status, createdAt: 100 - updatedAt, updatedAt,
			changes: 0, sessions: [], queuedHelpers: [], working: 0, questions: 0, stalled: false, ...more,
		});
		const cards = [
			card('AI-1', '나무 심기', 'doing', 10, { progress: 40, folder: 'C:\\Game\\Forest' }),
			card('AI-2', '가구 배치', 'review', 30, { progress: 100, sessions: [{ name: '가구 담당', doing: '의자 다듬는 중' }] }),
			card('AI-3', '다리 놓기', 'hold', 20, { questions: 2 }),
			card('AI-4', '나무 심기', 'todo', 10, { queuedHelpers: ['잎 색 고르기'] }),
			card('session:a', '새 지시', 'starting', 40, { questions: 1 }),
		];
		for (const sort of Object.keys(taskBoard.taskBoardSorts)) {
			assert.deepEqual(phone.sortTaskBoard(cards, sort).map(each => each.id), taskBoard.sortTaskBoard(cards, sort).map(each => each.id), sort);
		}
		for (const filter of ['all', 'doing', 'review']) {
			assert.deepEqual(cards.filter(each => phone.inTaskBoardFilter(each, filter)), cards.filter(each => taskBoard.inTaskBoardFilter(each, filter)), filter);
		}
		for (const query of ['', 'ai-2', '나무', 'forest', '가구 의자', '잎 색', '나무 의자', '  ']) {
			assert.deepEqual(cards.filter(each => phone.matchesTaskBoard(each, query)), cards.filter(each => taskBoard.matchesTaskBoard(each, query)), query);
		}
	});

	test('골라서 글을 보낼 수 있는 일감', () => {
		const { canInstruct } = phoneCode('	function canInstruct(', '	/** 글이 지시가 아니라', ['canInstruct']);
		for (const status of ['starting', 'unknown', 'todo', 'doing', 'review', 'done']) {
			for (const more of [{}, { mainId: 'a' }, { mainId: 'a', mainHolds: true }]) {
				assert.equal(canInstruct({ status, ...more }), taskBoard.canInstruct({ status, ...more }), status + JSON.stringify(more));
			}
		}
	});

	test("'모두 고르기'는 검토만 볼 때가 아니면 검토 중인 일감을 빼고, 풀 때는 함께 푼다", () => {
		const card = (id, status) => ({ id, issueKey: id, title: id, mainId: id, mainHolds: true, status });
		const cards = [card('AI-1', 'doing'), card('AI-2', 'review'), card('AI-3', 'doing')];
		const state = { picked: new Map() }, boardView = { filter: 'all' };
		const { toggleAll } = phoneCode("	/** '모두 고르기'로", '	// ---- 지시 줄 ----', ['toggleAll'], {
			state, boardView, shownCards: () => cards.filter(item => taskBoard.inTaskBoardFilter(item, boardView.filter)), canInstruct: taskBoard.canInstruct, isReview: item => item.status === 'review',
			cardName: item => item.id, targetPicked: () => { }, settleTarget: () => { }, updateManage: () => { },
		});
		const press = () => { toggleAll(); return [...state.picked.keys()]; };
		assert.deepEqual(press(), ['AI-1', 'AI-3']);
		state.picked.set('AI-2', 'AI-2');
		assert.deepEqual(press(), []);
		boardView.filter = 'review';
		assert.deepEqual(press(), ['AI-2']);
	});

	test('묻는 사이 검토로 넘어간 일감은 다시 묻고, 보내는 사이 더 쓴 글은 남긴다', async () => {
		const cards = [{ id: 'AI-1', issueKey: 'AI-1', mainId: 'a', status: 'doing' }, { id: 'AI-2', issueKey: 'AI-2', mainId: 'b', status: 'doing' }];
		const asked = [], told = [], sent = [];
		let onAsk = () => true, onSend = () => { };
		const input = { value: '표도 넣어 줘' };
		const state = { target: 'selected', selected: new Set(), picked: new Map([['AI-1', 'AI-1'], ['AI-2', 'AI-2']]), commandDraft: input.value, commandAttachments: [], sending: false };
		const pickedCards = () => cards.filter(card => state.picked.has(card.id));
		const scope = {
			state, manage: { command: { input, grow: () => { }, showPreviews: () => { } } }, pickedCards, isReview: card => card.status === 'review', cardName: card => card.issueKey,
			targetsOf: () => pickedCards().map(card => ({ id: card.mainId, name: card.issueKey })), restTarget: () => 'auto', moduleOn: () => true, sessionOf: id => ({ id, issueKey: cards.find(card => card.mainId === id).issueKey }),
			ask: async title => { asked.push(title); return onAsk(); }, toast: text => told.push(text), api: async (path, body) => { sent.push([path.slice(5), body.issueKey || body.sessionIds]); onSend(); return { failed: [] }; },
			attachmentPayload: files => files, withPickFiles: (id, text, files) => files, withPicks: (id, text) => text, closeQuestions: () => { }, uploadTimeout: () => 1, NetworkError: class extends Error { },
			saveDrafts: () => { }, releaseAttachments: () => { }, updateTarget: () => { }, updateManage: () => { }, loadSnapshot: async () => { },
		};
		const { settleTarget } = phoneCode('	function settleTarget(', '	/** 화면 아래에서 올라오는 판', ['settleTarget'], scope);
		const { sendInstruction } = phoneCode('	function clearCommand(', '	/** 멈출 대상:', ['sendInstruction'], { ...scope, settleTarget });
		onAsk = () => { cards[1].status = 'review'; return true; };
		await sendInstruction(input.value, true);
		assert.deepEqual(asked, ['일감 2개의 담당에게 지시를 보낼까요?', '일감 2개의 담당에게 이 글을 보낼까요?'], '피드백이 된 일감을 알리고 다시 묻는다');
		assert.deepEqual(sent, [['review-feedback', 'AI-2'], ['broadcast', ['a']]]);
		assert.match(told.at(-1), /검토 피드백 1개/);
		assert.equal(input.value, '');
		// 검토 일감 하나에 보내는 사이 글을 더 썼다. 글은 남고, 고르지 않은 새 세션으로 대상이 넘어가지 않는다.
		state.picked = new Map([['AI-2', 'AI-2']]);
		input.value = state.commandDraft = '색을 바꿔 줘';
		onSend = () => { input.value = state.commandDraft = '색을 바꿔 줘. 제목도'; };
		await sendInstruction('색을 바꿔 줘', true);
		assert.equal(input.value, '색을 바꿔 줘. 제목도');
		assert.equal(state.target, 'selected');
		assert.equal(state.picked.size, 0, '받은 일감은 고른 것에서 빠진다');
	});

	test('고른 일감에 보내는 지시는 담당이 다른 일감을 들고 있으면 일감 키로 시작하고, 일감마다 따로 간다', async () => {
		const sessions = { a: { id: 'a', name: '가', issueKey: 'AI-1' }, b: { id: 'b', name: '나', issueKey: 'AI-2' }, c: { id: 'c', name: '다' } };
		const sent = [];
		let many = true;
		let cut;
		const refused = new Map();
		class NetworkError extends Error { }
		const api = async (path, body) => {
			if (path === '/api/review-feedback') {
				if (body.sessionId === 'd') throw new Error('현재 작업이 끝난 뒤 검토 피드백을 보내세요.');
				return void sent.push([body.issueKey, body.sessionId, body.message, body.attachments.length]);
			}
			if (path === '/api/send') {
				if (body.sessionId === 'd') throw new Error('리뷰어입니다');
				if (body.sessionId === cut) throw new NetworkError();
				return void sent.push([body.text, body.sessionId]);
			}
			assert.equal(path, '/api/broadcast');
			if (refused.has(body.text)) throw refused.get(body.text);
			sent.push([body.text, body.sessionIds]);
			return { sent: 1, failed: body.sessionIds.filter(id => id === 'd').map(id => ({ id, name: '라', error: '리뷰어입니다' })) };
		};
		const phone = phoneCode('	function addressed(', '	async function sendInstruction(', ['instructionsOf', 'broadcastAll'], {
			moduleOn: () => many, sessionOf: id => sessions[id], api, uploadTimeout: () => 1, NetworkError, isReview: card => card.status === 'review',
			attachmentPayload: files => files, withPickFiles: (id, text, files) => files, withPicks: (id, text) => text, closeQuestions: () => {},
		});
		const to = (issueKey, id) => ({ id, name: issueKey || id, card: { id: issueKey || 'session:' + id, issueKey, mainId: id } });
		// 가: 들고 있는 AI-1 과 예전에 하던 AI-5, 나: 들고 있는 AI-2, 다: 아직 일감이 없는 준비 중 카드. 가는 세션으로도 골랐다.
		const picked = [to('AI-1', 'a'), to('AI-5', 'a'), to('AI-2', 'b'), to(undefined, 'c'), { id: 'a', name: '가' }];
		const instructions = phone.instructionsOf(picked, '마무리해 줘');
		assert.deepEqual(await phone.broadcastAll(instructions, []), { received: [picked[0], picked[2], picked[3], picked[4], picked[1]], failed: [] });
		assert.deepEqual(sent.splice(0), [['마무리해 줘', ['a', 'b', 'c']], ['[AI-5] 마무리해 줘', ['a']]], '같은 글은 한 세션에 한 번만 간다');
		// 못 받은 곳만 까닭과 함께 남는다. 연결이 끊기면 남은 묶음은 보내지 않는다.
		const names = result => [result.received.map(item => item.name), result.failed.map(item => item.name + ': ' + item.error)];
		const some = [to('AI-1', 'a'), { id: 'd', name: '라' }, to('AI-8', 'b'), to('AI-9', 'b')];
		refused.set('[AI-8] 확인', new Error('검토 중입니다'));
		assert.deepEqual(names(await phone.broadcastAll(phone.instructionsOf(some, '확인'), [])), [['AI-1', 'AI-9'], ['라: 리뷰어입니다', 'AI-8: 검토 중입니다']]);
		refused.set('[AI-8] 확인', new NetworkError());
		sent.length = 0;
		assert.deepEqual(names(await phone.broadcastAll(phone.instructionsOf(some, '확인'), [])), [['AI-1'], ['라: 리뷰어입니다', 'AI-8: PC에 닿지 않음', 'AI-9: PC에 닿지 않음']]);
		assert.deepEqual((await phone.broadcastAll(phone.instructionsOf(some, '확인'), [])).failed.map(item => item.lost), [false, true, true], '거절한 곳과 가지 못한 곳을 가른다');
		assert.equal(sent.length, 2, '한 번에 첫 묶음 하나씩만 갔다');
		// 검토 중인 일감에는 지시가 아니라 피드백으로 하나씩 가고, 받지 못한 일감은 글과 함께 남는다.
		const review = (issueKey, id) => ({ ...to(issueKey, id), card: { ...to(issueKey, id).card, status: 'review' } });
		sent.length = 0;
		const mixed = await phone.broadcastAll(phone.instructionsOf([to('AI-1', 'a'), review('AI-2', 'b'), review('AI-3', 'd')], '글씨를 키워 줘'), [{ data: 'AAAA' }]);
		assert.deepEqual(names(mixed), [['AI-2', 'AI-1'], ['AI-3: 현재 작업이 끝난 뒤 검토 피드백을 보내세요.']]);
		assert.deepEqual(sent, [['AI-2', 'b', '글씨를 키워 줘', 1], ['글씨를 키워 줘', ['a']]]);
		assert.equal(mixed.failed[0].lost, true);
		// 여러 세션에 지시를 껐으면 세션마다 따로 보낸다.
		many = false;
		refused.clear();
		sent.length = 0;
		assert.deepEqual(names(await phone.broadcastAll(phone.instructionsOf(some, '확인'), [])), [['AI-1', 'AI-8', 'AI-9'], ['라: 리뷰어입니다']]);
		assert.deepEqual(sent, [['확인', 'a'], ['[AI-8] 확인', 'b'], ['[AI-9] 확인', 'b']]);
		// 하나씩 보내다 끊기면 받은 곳만 받은 것으로 보고, 나머지는 쓴 글을 남겨 다시 보내게 한다.
		sent.length = 0;
		cut = 'b';
		const half = await phone.broadcastAll(phone.instructionsOf([{ id: 'a', name: '가' }, { id: 'b', name: '나' }, { id: 'c', name: '다' }], '확인'), []);
		assert.deepEqual([names(half), half.failed.map(item => item.lost), sent], [[['가'], ['나: PC에 닿지 않음', '다: PC에 닿지 않음']], [true, true], [['확인', 'a']]]);
	});

	test('확인할 것의 실패는 일감마다 마지막 것만, 다시 일하거나 그 뒤에 끝냈으면 뺀다', () => {
		const now = Date.now();
		const state = { snapshot: { reports: [], sessions: [] } };
		const seenFailures = new Set();
		let cards = [];
		const phone = phoneCode('	/** 사용자가 멈춘 차례의 보고 글.', '	/** 다시 이어 하는 때.', ['problemsNow'], {
			state, seenFailures, boardCards: () => cards, sessionsInOrder: () => state.snapshot.sessions, sessionOf: id => state.snapshot.sessions.find(session => session.id === id), resumeClock: () => '17:00',
		});
		const failed = { id: 'r1', kind: 'failed', sessionId: 'a', issueKey: 'AI-1', ts: now - 1000, text: '파일이 없습니다' };
		const show = (reports, session, card) => {
			state.snapshot.reports = reports;
			state.snapshot.sessions = [{ id: 'a', name: '가', state: 'idle', issueKey: 'AI-1', ...session }];
			cards = card === null ? [] : [{ id: 'AI-1', issueKey: 'AI-1', title: '첫 일감', status: 'doing', mainId: 'a', sessions: [{ id: 'a' }], working: 0, questions: 0, stalled: false, ...card }];
			return phone.problemsNow().map(item => item.kind + ' ' + (item.issueKey || item.title));
		};
		assert.deepEqual(show([failed]), ['failed AI-1']);
		assert.deepEqual(show([failed], { work: { reportId: 'r1', reportAt: now - 1000 } }), ['failed AI-1'], '그 실패가 마지막 보고');
		assert.deepEqual(show([failed], { work: { reportId: 'quiet', reportAt: now } }), [], '그 뒤에 알리지 않는 기록으로 끝냄');
		assert.deepEqual(show([{ ...failed, id: 'r2', kind: 'done', ts: now }, failed]), []);
		assert.deepEqual(show([{ ...failed, text: '중단했습니다.' }]), [], '사용자가 멈춤');
		assert.deepEqual([show([failed], {}, { working: 1 }), show([failed], {}, { status: 'review' }), show([failed], {}, null)], [[], [], []], '다시 일함·검토 중·끝난 일감');
		assert.deepEqual(show([failed], { stalled: true }), ['stalled AI-1'], '멈춘 세션과 겹쳐 나오지 않는다');
		assert.deepEqual([show([failed], { state: 'busy', limitResumeAt: now + 1000 }, { working: 1 }), show([], { limitResumeAt: now + 1000 })], [[], []], '한도 뒤 다시 일하거나 검토로 간 세션은 멈춘 것이 아니다');
		assert.deepEqual([show([], { stalled: true, limitResumeAt: now + 1000 }), show([], { state: 'error' })], [['limit AI-1'], ['error AI-1']]);
		assert.deepEqual([show([failed], { issueKey: 'AI-2' }, { reported: true }), show([failed], { issueKey: 'AI-2' })], [[], ['failed AI-1']], '다른 일감으로 옮겨 갔으면 그 일감의 마지막 소식으로 가른다');
		const loose = { ...failed, issueKey: undefined };
		assert.deepEqual([show([loose], { issueKey: undefined }, null), show([{ ...loose, ts: now - 25 * 3600000 }], { issueKey: undefined }, null)], [['failed 가'], []], '일감이 없으면 하루 안의 것만');
		seenFailures.add('r1');
		assert.deepEqual(show([failed]), [], '확인함');
		const { isShownReport } = phoneCode('	function isShownReport(', '	/** 거르기 칩과 검색어를', ['isShownReport']);
		assert.deepEqual(['done', 'failed', 'progress', 'answer', 'question', 'instruction', 'system'].filter(kind => isShownReport({ kind })), ['done', 'failed', 'progress', 'answer'], '확인한 실패도 보고 탭에는 남는다');
	});

	test('받지 못한 미리보기는 목록을 다시 그릴 때 한 번 더 받고, 큰 영상은 저절로 받지 않는다', async () => {
		class Node {
			listeners = {};
			classes = new Set();
			classList = { add: name => this.classes.add(name), remove: name => this.classes.delete(name) };
			appendChild(child) { return child; }
			setAttribute() { }
			addEventListener(type, run) { this.listeners[type] = run; }
		}
		const made = [];
		const asked = [];
		let online = false;
		const { previewTile } = phoneCode('	function previewTile(', '	/** 미리보기로 보이지 않는 파일', ['previewTile'], {
			button: () => new Node(), el: tag => { const node = new Node(); made.push([tag, node]); return node; }, svgIcon: () => new Node(), FILE_KIND_LABEL: {}, fileSize: String,
			savedFile: () => undefined, forgotten: new Set(), AUTO_IMAGE_BYTES: 10, AUTO_VIDEO_BYTES: 10, whenVisible: (node, run) => run(),
			downloadFile: async file => { asked.push(file.name); if (!online) throw new Error('끊김'); return { url: 'blob:' + file.name }; },
		});
		const tile = previewTile({ kind: 'image', name: '그림', size: 5, url: '/그림' });
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(typeof tile.again, 'function', '받지 못함');
		online = true;
		tile.again();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual([asked, tile.again, made.find(([tag]) => tag === 'img')[1].src], [['그림', '그림'], null, 'blob:그림']);
		const video = size => { made.length = 0; previewTile({ kind: 'video', name: '영상', size, url: '/영상' }); return made.find(([tag]) => tag === 'video')[1].src; };
		assert.deepEqual([video(10), video(11)], ['/영상#t=0.1', undefined]);
	});

	test('질문 카드의 답 글', () => {
		const phone = phoneCode('	function questionItems(', '	/** 고르다 만 답을', ['questionItems', 'pickText', 'answeredPicks']);
		const options = [{ value: '1', label: '둥근 상자' }, { value: '2', label: '네모 상자' }, { value: 'deny', label: '거부' }];
		const item = { id: '1', title: '상자', options };
		for (const pick of [{ id: '1', values: ['1'] }, { id: '1', values: ['2', '1'], text: '뚜껑은 빼고' }, { id: '1', values: [], text: '둘 다 싫음' }, { id: '1', values: ['deny'] }]) {
			assert.equal(phone.pickText(item, pick), question.pickText(item, pick, ' · '));
		}
		const old = { title: '상자', options };
		assert.deepEqual(phone.questionItems(old), question.questionItems(old));
		assert.deepEqual(phone.questionItems({ ...old, items: [item, item] }), question.questionItems({ ...old, items: [item, item] }));
		// 옛 기록의 답: 값, 보낸 글, 직접 쓴 글
		for (const [answer, text] of [['2', '2. 네모 상자'], ['2. 네모 상자', '2. 네모 상자'], ['아무거나', '아무거나']]) {
			const items = phone.questionItems(old);
			assert.equal(phone.pickText(items[0], phone.answeredPicks({ ...old, answer }, items)[0]), text);
		}
	});

	test('질문을 닫는 글에는 고르다 만 답이 함께 간다', () => {
		const options = [{ value: '1', label: '둥근 것' }, { value: '2', label: '네모난 것' }];
		const ask = (id, more) => ({ sessionId: 'a', entry: { id, questionKind: 'question', title: '질문', options: [], items: [{ id: '1', title: '상자는?', options }, { id: '2', title: '나무는?', options: [] }, { id: '3', title: '울타리는?', options }], ...more } });
		const state = { snapshot: { questions: [
			ask('q1'), ask('q2', { questionKind: 'permission', items: undefined }), ask('q3', { items: [{ id: '1', title: '도구의 질문', options: [{ value: '빨강', label: '빨강' }] }] }),
			ask('q4'), { ...ask('q5'), sessionId: 'b' }, ask('q6', { items: [{ id: '1', title: '도구로 물은 개수는?', options: [{ value: '1', label: '1' }, { value: '2', label: '2' }] }] }),
			ask('q7', { items: [{ id: '1', title: '이름은?', options: [] }] }),
		] }, answers: new Map([['q6', { picks: { 1: { values: ['2'], text: '' } } }], ['q1', { picks: { 1: { values: ['2'], text: ' 둥글게 ' }, 2: { values: [], text: '소나무' } } }], ['q3', { picks: { 1: { values: ['빨강'], text: '' } } }], ['q5', { picks: { 1: { values: ['1'], text: '' } } }]]) };
		const closed = [];
		const phone = phoneCode('	function questionItems(', '	/** 그 세션의 대화를 열고', ['withPicks', 'closeQuestions'], { state, saveDrafts: () => { }, forgetQuestion: id => closed.push(id) });
		assert.equal(phone.withPicks('a', '색은 나중에'), '색은 나중에\n\n[질문 답변 · 고르던 것까지]\n- 상자는? → 2. 네모난 것 / 덧붙임: 둥글게\n- 나무는? → 소나무\n- 울타리는? → 아직 답하지 않음');
		assert.equal(phone.withPicks('a', '/compact'), '/compact');
		assert.equal(phone.withPicks('c', '안녕'), '안녕');
		phone.closeQuestions('a', '색은 나중에');
		assert.deepEqual([closed, [...state.answers.keys()]], [['q1', 'q4', 'q7'], ['q6', 'q3', 'q5']]);
	});

	test('질문에 붙인 첨부는 질문을 닫는 글과 다시 물은 카드를 따라간다', () => {
		const ask = (id, items, more) => ({ sessionId: 'a', cards: 1, entry: { id, questionKind: 'question', title: '질문', options: [], items, ...more } });
		const state = { snapshot: { questions: [ask('q1', [{ id: '1', title: '상자는?', options: [] }]), ask('q2', [{ id: '1', title: '나무는?', options: [] }], { questionKind: 'question' })] }, answers: new Map() }, released = [];
		const phone = phoneCode('	function questionItems(', '	/** 그 세션의 대화를 열고', ['withPicks', 'withPickFiles', 'closeQuestions', 'carryAnswer', 'filesOf', 'openFiles'],
			{ state, saveDrafts: () => { }, forgetQuestion: () => { }, releaseAttachments: list => released.push(...list.map(file => file.name)), ATTACH_MAX: 3, ATTACH_BYTES: 100 });
		const files = phone.filesOf('q1', '1');
		files.push({ name: '표시.jpg', size: 10 });
		const typed = [{ name: '글.png', size: 10 }];
		assert.equal(phone.withPicks('a', '이대로'), '이대로\n\n[질문 답변 · 고르던 것까지]\n- 상자는? → 첨부: 표시.jpg');
		assert.deepEqual(phone.withPickFiles('a', '이대로', typed).map(file => file.name), ['글.png', '표시.jpg']);
		assert.deepEqual([phone.withPickFiles('a', '/compact', typed), phone.withPickFiles('b', '안녕', typed)], [typed, typed]);
		assert.throws(() => phone.withPickFiles('a', '이대로', [...typed, ...typed, ...typed]), /질문에 붙인 첨부/);
		// 다시 물은 카드: 같은 목록이 그대로 옮겨 가야 열어 둔 그리기 창의 «적용» 이 새 카드에 붙는다.
		phone.carryAnswer({ id: 'q3' }, [{ id: '2', before: ['q1', '1'] }]);
		assert.equal(phone.filesOf('q3', '2'), files);
		assert.deepEqual(phone.filesOf('q1', '1'), []);
		phone.filesOf('q2', '1').push({ name: '나무.png', size: 1 });
		phone.closeQuestions('a', '이대로');
		assert.deepEqual([released, phone.filesOf('q2', '1')], [['나무.png'], []]);
		// 그리는 사이 다른 기기에서 답해 닫힌 질문: 보고 있는 대화의 입력칸에 붙이고, 대화가 없으면 알린다.
		Object.assign(state, { attachments: [], entries: [{ id: 'q3' }] });
		assert.equal(phone.openFiles(files), files);
		state.entries = [{ id: 'q3', answer: '2' }];
		assert.equal(phone.openFiles(files), state.attachments);
		assert.equal(phone.openFiles(typed), typed);
		state.entries = null;
		assert.throws(() => phone.openFiles(files), /질문이 이미 닫혀/);
		state.snapshot.questions = [ask('q3', [{ id: '2', title: '상자는?', options: [] }])];
		assert.equal(phone.openFiles(files), files);
	});
});
