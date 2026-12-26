// 보고의 피드백을 받을 곳: PC(reportTarget)와 휴대폰(reportDestination)이 같은 답을 내고, 어떤 상태에서도 받을 곳이 있어야 한다.
// 화면은 띄우지 않는다. 두 화면의 판정 코드를 떼어 진짜 엔진의 자료로 돌린다.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, freePort, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));
const { taskWorkSession } = await import(compiled('sessionHub/common/taskFlow.js'));
const read = (...path) => readFileSync(join(repoRoot, ...path), 'utf8').replaceAll('\r\n', '\n');
const app = read('resources', 'ensemble-mobile', 'app.js');
const pcCode = stripTypeScriptTypes(read('src', 'renderer', 'src', 'lib', 'reportFeedback.ts')).replace(/^import .*$/gm, '').replace(/^export /gm, '');

describe('보고 피드백을 받을 곳', () => {
	let hub, mobile, port, token, pc, phone;
	const state = {};
	const post = (path, body) => new Promise((resolve, reject) => {
		const payload = Buffer.from(JSON.stringify(body));
		const request = https.request({ host: '127.0.0.1', port, path, method: 'POST', rejectUnauthorized: false, agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': String(payload.length), 'X-Ensemble': '1', ...(token && { Authorization: `Bearer ${token}` }) } }, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
		});
		request.on('error', reject);
		request.end(payload);
	});
	const api = async (url, data = {}) => { const { status, json } = await post('/remote/api', { url, data }); if (status !== 200) { throw new Error(json.error); } return json; };

	before(async () => {
		hub = await openHub();
		mobile = new MobileConnectCore({ dataDir: join(hub.dir, 'mobile'), webRoot: join(repoRoot, 'resources', 'ensemble-mobile'), attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'), hub: hub.core, computerName: 'TEST-PC', version: '9.9.9', treatLoopbackAsRelayed: false, log: () => { } });
		await mobile.setPort(await freePort());
		await mobile.setEnabled(true);
		await until(async () => (await mobile.getStatus()).running, '모바일 서버가 열림', 8000);
		({ port } = await mobile.getStatus());
		token = (await post('/remote/pair', { code: (await mobile.beginPairing()).pairing.code, device: '시험' })).json.token;
		pc = new Function('taskWorkSession', 'hub', pcCode + '\nreturn { reportTarget, checkReportTarget };')(taskWorkSession, hub.core);
		const from = app.indexOf('	function feedbackOwner('), to = app.indexOf('	const reportReplies', from);
		assert.ok(from > 0 && to > from, '휴대폰 판정 코드를 찾음');
		const sessionOf = id => state.snapshot.sessions.find(session => session.id === id);
		phone = new Function('state', 'api', 'sessionOf', 'isHelperSession', 'boardCards', app.slice(from, to) + '\nreturn { reportDestination, checkReportDestination };')(
			state, api, sessionOf, session => !!session.helperOf || session.origin === 'helper', () => state.snapshot.board);
	});
	after(async () => { mobile.dispose(); await hub.close(); await removeDir(hub.dir); });

	let count = 0;
	const session = name => hub.core.createSession({ kind: 'claude', cwd: hub.dir, name });
	/** 그 일감을 든 세션과 보고 하나. issueKey 를 '' 로 주면 번호 없는 보고다. */
	const start = async ({ issueKey, kind = 'progress', files } = {}) => {
		const owner = await session('담당 ' + ++count), key = 'FB-' + count;
		if (issueKey !== '') { await hub.core.updateSession(owner.id, { issueKey: key }); }
		return { owner, key, report: hub.core.addReport({ kind, sessionId: owner.id, sessionName: owner.name, issueKey: issueKey ?? key, text: '보고', files }) };
	};
	/** 두 화면이 고른 곳. 다르거나, 보내기 직전 확인이 막으면 실패한다. */
	const target = async report => {
		state.snapshot = await api('/api/overview');
		const id = pc.reportTarget(report, await hub.core.getTasks(), (await hub.core.getSnapshot()).sessions);
		const route = phone.reportDestination(report);
		assert.equal(route.fresh ? 'new' : route.id, id, 'PC 와 휴대폰이 같은 곳');
		await pc.checkReportTarget(report, id);
		await phone.checkReportDestination(report, route);
		return id;
	};

	test('보고 종류와 상관없이 열린 일감은 지금 담당이, 완료한 일감은 새 세션이 받는다', async () => {
		for (const kind of ['done', 'progress', 'answer', 'failed']) {
			const { owner, key, report } = await start({ kind });
			assert.equal(await target(report), owner.id);
			await hub.core.setTaskStatus(key, 'review');
			assert.equal(await target(report), owner.id);
			await hub.core.setTaskStatus(key, 'done');
			assert.equal(await target(report), 'new');
		}
		const { owner, key, report } = await start();
		const next = await session('이어받은 담당');
		await hub.core.updateSession(owner.id, { issueKey: '' });
		await hub.core.updateSession(next.id, { issueKey: key });
		assert.equal(await target(report), next.id);
	});

	test('담당이 없거나 일감·세션이 지워진 보고도 새 세션으로 보낼 수 있다', async () => {
		const cases = {
			'담당이 일감을 놓음': ({ owner }) => hub.core.updateSession(owner.id, { issueKey: '' }),
			'담당이 다른 일감으로 옮김': ({ owner }) => hub.core.updateSession(owner.id, { issueKey: 'ETC-1' }),
			'담당을 지움': ({ owner }) => hub.core.deleteSession(owner.id, false),
			'담당을 숨김': ({ owner }) => hub.core.updateSession(owner.id, { hidden: true }),
			'검토 중인 일감의 담당을 지움': async ({ owner, key }) => { await hub.core.setTaskStatus(key, 'review'); await hub.core.deleteSession(owner.id, false); },
			'일감을 지움': ({ key }) => hub.core.deleteTask(key),
		};
		for (const [name, change] of Object.entries(cases)) {
			const made = await start();
			await change(made);
			assert.equal(await target(made.report), 'new', name);
		}
	});

	test('번호 없는 보고는 그 세션이 받고, 세션이 지워졌거나 다른 일감을 검토받는 중이면 새 세션이 받는다', async () => {
		const live = await start({ issueKey: '' }), gone = await start({ issueKey: '' }), other = await start({ issueKey: '' });
		await hub.core.deleteSession(gone.owner.id, false);
		await hub.core.updateSession(other.owner.id, { issueKey: 'ETC-2' });
		assert.equal(await target(live.report), live.owner.id);
		assert.equal(await target(gone.report), 'new');
		assert.equal(await target(other.report), other.owner.id);
		await hub.core.setTaskStatus('ETC-2', 'review');
		assert.equal(await target(other.report), 'new');
	});

	test('연 뒤에 받는 곳이 바뀌면 보내지 않고, 새로 정한 곳으로는 보낼 수 있다', async () => {
		const { owner, key, report } = await start();
		assert.equal(await target(report), owner.id);
		const route = phone.reportDestination(report);
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.setTaskStatus(key, 'done');
		await assert.rejects(pc.checkReportTarget(report, owner.id), /받는 곳이 바뀌었습니다/);
		await assert.rejects(phone.checkReportDestination(report, route), error => error.moved === true);
		assert.equal(await target(report), 'new');
	});

	test('파일 피드백은 담당에게 PC 경로를 적어 주고, 경로에 다른 일감 번호가 있어도 그 일감으로 옮기지 않는다', async () => {
		const old = await start();
		await hub.core.setTaskStatus(old.key, 'review');
		await hub.core.setTaskStatus(old.key, 'done');
		const folder = join(hub.dir, old.key), path = join(folder, '결과.txt');
		mkdirSync(folder);
		writeFileSync(path, '결과');
		const { owner, key, report } = await start({ files: [{ name: '결과.txt', path, kind: 'document', size: 6, mtime: 1 }] });
		const lead = '피드백 대상 원본\n' + path + '\n\n';
		const send = (url, previous, message) => api(url, { issueKey: key, previous, sessionId: owner.id, message, attachments: [], reportFile: { id: report.id, index: 0, name: '결과.txt' } });
		const statusOf = async id => (await hub.core.getTasks()).find(task => task.issueKey === id).status;
		await send('/api/board/feedback', await statusOf(key), '진행 중 피드백');
		assert.equal(hub.agentFor(owner.id).sent.at(-1).text, '[' + key + '] 피드백: ' + lead + '진행 중 피드백');
		assert.deepEqual([(await hub.core.getSnapshot()).sessions.find(item => item.id === owner.id).issueKey, await statusOf(old.key)], [key, 'done']);
		await hub.agentFor(owner.id).reply('고쳤습니다.');
		await untilSettled(hub.core, owner.id);
		await hub.core.setTaskStatus(key, 'review');
		await send('/api/review-feedback', 'review', '검토 피드백');
		assert.ok(hub.agentFor(owner.id).sent.at(-1).text.endsWith(lead + '검토 피드백'));
	});

	test('새 세션이 받은 보고 피드백은 새 일감이고, 글에 적힌 원래 일감은 그대로 둔다', async () => {
		for (const end of ['완료', '담당 없는 검토', '담당 없는 진행']) {
			const { owner, key, report } = await start();
			if (end !== '담당 없는 진행') { await hub.core.setTaskStatus(key, 'review'); }
			if (end === '완료') { await hub.core.setTaskStatus(key, 'done'); } else { await hub.core.deleteSession(owner.id, false); }
			assert.equal(await target(report), 'new', end);
			const find = async () => (await hub.core.getTasks()).find(task => task.issueKey === key).status, before = await find();
			const { id } = await api('/api/create', { kind: 'claude', cwd: hub.dir, name: '', firstMessage: '[보고서 피드백] ' + key + '\n글자를 크게', attachments: [], reportFeedback: true });
			assert.ok(hub.agentFor(id).sent.at(-1).text.endsWith('글자를 크게'), end);
			assert.deepEqual([await find(), (await hub.core.getSnapshot()).sessions.find(item => item.id === id).issueKey === key], [before, false], end);
		}
	});

	test('앞 피드백을 고치는 중에도 같은 보고에서 보낸 피드백을 담당이 받는다', async () => {
		const { owner, key } = await start();
		await hub.core.setTaskStatus(key, 'review');
		await hub.core.sendBetweenSessions(undefined, owner.id, '첫 피드백', key);
		await hub.core.sendBetweenSessions(undefined, owner.id, '둘째 피드백');
		await api('/api/board/feedback', { issueKey: key, previous: 'doing', sessionId: owner.id, message: '셋째 피드백', attachments: [] });
		const heard = hub.agentFor(owner.id).sent.map(item => item.text).join('\n');
		for (const text of ['첫 피드백', '둘째 피드백', '셋째 피드백']) { assert.equal(heard.split(text).length - 1, 1, text); }
	});
});
