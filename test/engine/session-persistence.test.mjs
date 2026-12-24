// 인수 시나리오: 앱을 다시 켜도 세션·대화 이력이 그대로이고, 같은 대화를 재개한다.
// 작업 중에 앱이 꺼지거나 전기가 나가도, 다시 켜면 멈춘 작업을 같은 대화로 이어서 한다.
// 그리고 동시에 띄울 수 있는 에이전트 프로세스는 256개까지다.

import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

describe('세션 저장과 복원', () => {
	const dirs = [];
	after(async () => {
		for (const dir of dirs) {
			await removeDir(dir);
		}
	});

	test('다시 켜면 세션·설정·대화가 복원되고 같은 대화를 재개한다', async () => {
		let hub = await openHub();
		dirs.push(hub.dir);
		const first = await hub.core.createSession({ kind: 'claude', name: '로그인 화면', model: 'opus', effort: 'high', permissionMode: 'acceptEdits', issueKey: 'ENS-7' });
		const second = await hub.core.createSession({ kind: 'codex', name: '시험 작성' });
		await hub.core.updateSession(second.id, { keepAwake: true });

		await hub.core.sendMessage(first.id, '로그인 화면을 고쳐 주세요', []);
		const agent = hub.agentFor(first.id);
		await agent.reply('고쳤습니다. 입력창 **포커스**를 바로잡았습니다.');
		await untilSettled(hub.core, first.id);
		await hub.core.sendMessage(first.id, '시험도 돌려 주세요', []);
		await agent.reply('질문: 어떤 시험을 돌릴까요?\n1. 단위 시험\n2. 전체 시험');
		await untilSettled(hub.core, first.id);
		const providerSessionId = (await hub.core.getSnapshot()).sessions.find(session => session.id === first.id).providerSessionId;
		assert.ok(providerSessionId, '공급자 대화 ID 를 기억해야 한다');
		const before = await hub.core.getHistory(first.id);
		await hub.close();

		// ---- 앱을 다시 켠다 ----
		hub = await openHub(hub.dir);
		const snapshot = await hub.core.getSnapshot();
		assert.deepEqual(snapshot.sessions.map(session => session.name), ['로그인 화면', '시험 작성']);
		const restored = snapshot.sessions.find(session => session.id === first.id);
		assert.deepEqual(
			[restored.model, restored.effort, restored.permissionMode, restored.issueKey, restored.providerSessionId, restored.state],
			['opus', 'high', 'acceptEdits', 'ENS-7', providerSessionId, 'idle']);
		assert.equal(snapshot.sessions.find(session => session.id === second.id).keepAwake, true);
		assert.equal(snapshot.liveProcesses, 0, '다시 켠 직후에는 프로세스를 띄우지 않는다');

		const history = await hub.core.getHistory(first.id);
		assert.deepEqual(history.map(entry => entry.type), before.map(entry => entry.type));
		assert.deepEqual(history.filter(entry => entry.type === 'user').map(entry => entry.text), ['로그인 화면을 고쳐 주세요', '시험도 돌려 주세요']);
		const answers = history.filter(entry => entry.type === 'assistant');
		assert.equal(answers[0].text, '고쳤습니다. 입력창 **포커스**를 바로잡았습니다.');
		assert.ok(answers.every(entry => !entry.streaming), '스트리밍 중이던 항목이 남아 있으면 안 된다');

		// 답하지 않은 질문은 다시 켠 뒤에도 답을 기다린다.
		const card = history.find(entry => entry.type === 'question');
		assert.equal(card.answer, undefined);
		assert.equal((await hub.core.getSnapshot()).sessions.find(session => session.id === first.id).pendingQuestions, 1);

		// 답하면 같은 공급자 대화를 이어서 재개한다.
		await hub.core.answerQuestion(first.id, card.id, '1');
		const resumed = hub.agentFor(first.id);
		assert.equal(resumed.options.providerSessionId, providerSessionId);
		assert.deepEqual([resumed.options.model, resumed.options.effort, resumed.options.permissionMode], ['opus', 'high', 'acceptEdits']);
		assert.equal(resumed.sent[0].text, '1. 단위 시험');
		await resumed.reply('단위 시험을 돌렸습니다.');
		await untilSettled(hub.core, first.id);
		await hub.close();
	});

	test('세션 그룹을 쓰던 때의 자료를 열면 세션은 그대로 두고 그룹만 버린다', async () => {
		let hub = await openHub();
		dirs.push(hub.dir);
		const session = await hub.core.createSession({ kind: 'claude', name: '그룹에 있던 세션' });
		await hub.close();
		const path = join(hub.dir, 'sessionHub', 'owned.json');
		const old = JSON.parse(readFileSync(path, 'utf8'));
		old.groups = [{ id: 'g', name: '1차 작업', order: 1 }];
		old.sessions[0].groupId = 'g';
		writeFileSync(path, JSON.stringify(old));

		hub = await openHub(hub.dir);
		assert.deepEqual((await hub.core.getSnapshot()).sessions.map(item => [item.id, item.name, 'groupId' in item]), [[session.id, '그룹에 있던 세션', false]]);
		await hub.core.updateSession(session.id, { keepAwake: true });
		await hub.close();
		const saved = JSON.parse(readFileSync(path, 'utf8'));
		assert.equal('groups' in saved, false);
		assert.equal('groupId' in saved.sessions[0], false);
	});

	test('세션을 지울 때 대화 기록은 남기거나 함께 지울 수 있다', async () => {
		const hub = await openHub();
		dirs.push(hub.dir);
		const keep = await hub.core.createSession({ kind: 'claude', name: '기록 남김' });
		const drop = await hub.core.createSession({ kind: 'claude', name: '기록 삭제' });
		for (const session of [keep, drop]) {
			await hub.core.sendMessage(session.id, '안녕하세요', []);
			await hub.agentFor(session.id).reply('안녕하세요.');
			await untilSettled(hub.core, session.id);
		}
		const file = id => join(hub.dir, 'SessionHubHistory', `${id}.jsonl`);
		await until(() => existsSync(file(keep.id)) && existsSync(file(drop.id)), '대화 기록 파일');
		await hub.core.deleteSession(keep.id, false);
		await hub.core.deleteSession(drop.id, true);
		assert.deepEqual((await hub.core.getSnapshot()).sessions, []);
		await until(() => !existsSync(file(drop.id)), '기록 파일 삭제');
		assert.equal(existsSync(file(keep.id)), true);
		await hub.close();
	});

	test('에이전트 프로세스가 죽어도 세션과 설정은 남고, 다시 보내면 같은 대화로 재시도한다', async () => {
		const hub = await openHub();
		dirs.push(hub.dir);
		const session = await hub.core.createSession({ kind: 'claude', name: '오류 복구', permissionMode: 'plan' });
		await hub.core.sendMessage(session.id, '계획을 세워 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.alive = false;
		agent.emit({ type: 'exit', code: 1, error: '연결이 끊겼습니다.' });
		const failed = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id && item.state === 'error'), '오류 상태');
		assert.equal(failed.permissionMode, 'plan');
		assert.match((await hub.core.getHistory(session.id)).filter(entry => entry.type === 'notice').at(-1).text, /연결이 끊겼습니다/);

		await hub.core.sendMessage(session.id, '다시 해 주세요', []);
		const retried = hub.agentFor(session.id);
		assert.notEqual(retried, agent);
		assert.equal(retried.options.providerSessionId, failed.providerSessionId);
		assert.equal(retried.options.permissionMode, 'plan');
		await retried.reply('계획입니다.');
		await untilSettled(hub.core, session.id);
		await hub.close();
	});
});

describe('꺼지거나 전기가 나가도 하던 작업 이어 하기', () => {
	const dirs = [];
	after(async () => {
		for (const dir of dirs) {
			await removeDir(dir);
		}
	});

	/** 지금 디스크에 있는 그대로를 떼어 낸다. 전기가 나간 순간의 디스크와 같다. 모아 두었다 쓰는 저장(0.3초)보다 짧게 기다린다. */
	async function powerCut(hub) {
		await delay(30);
		const copy = `${hub.dir}-power`;
		cpSync(hub.dir, copy, { recursive: true });
		dirs.push(copy);
		return copy;
	}

	const lastNotice = async (hub, sessionId) => (await hub.core.getHistory(sessionId)).filter(entry => entry.type === 'notice').at(-1)?.text;

	test('작업 중에 전기가 나가도 다시 켜면 같은 대화로 멈춘 곳부터 이어서 하고, 작업 중에 보낸 메시지도 넘긴다', async () => {
		const hub = await openHub();
		dirs.push(hub.dir);
		const session = await hub.core.createSession({ kind: 'claude', name: '긴 작업', cwd: hub.dir });
		await hub.core.sendMessage(session.id, '전체 시험을 돌리고 실패를 고쳐 줘', []);
		await hub.agentFor(session.id).reply('시험을 돌리는 중입니다.', { end: false });
		await hub.core.sendMessage(session.id, '끝나면 보고서도 써 줘', []);
		const disk = await powerCut(hub);
		await hub.close();

		const reopened = await openHub(disk);
		const agent = await until(() => reopened.agentFor(session.id), '멈춘 작업 이어 하기');
		const busy = await until(async () => (await reopened.core.getSnapshot()).sessions.find(item => item.id === session.id && item.state === 'busy'), '다시 작업 중');
		const history = await reopened.core.getHistory(session.id);
		const text = agent.sent[0].text;
		assert.deepStrictEqual({
			provider: [agent.options.providerSessionId, busy.providerSessionId],
			sent: agent.sent.length,
			header: text.split('\n')[0],
			// 공급자 대화가 있으니 지시를 다시 넘기지 않는다. 읽었는지 모르는 메시지는 넘긴다.
			instruction: text.includes('받은 지시'),
			unread: text.includes('- 끝나면 보고서도 써 줘'),
			waiting: history.filter(entry => entry.type === 'user' && entry.waiting).length,
			notice: await lastNotice(reopened, session.id),
		}, {
			provider: [`provider-${session.id}`, `provider-${session.id}`],
			sent: 1,
			header: '[앙상블 다시 시작] 앙상블이 꺼지면서(앱 종료·업데이트·정전 등) 하던 작업이 중간에 멈췄습니다.',
			instruction: false,
			unread: true,
			waiting: 0,
			notice: '앙상블이 다시 켜져 멈춘 작업을 이어서 합니다.',
		});
		await agent.reply('시험을 다 고쳤고 보고서를 썼습니다.');
		await untilSettled(reopened.core, session.id);
		await reopened.close();

		// 끝낸 차례는 다시 켜도 또 이어 하지 않는다.
		const again = await openHub(disk);
		await delay(80);
		assert.deepStrictEqual([(await again.core.getSnapshot()).liveProcesses, again.agents.length], [0, 0]);
		await again.close();
	});

	test('끄고 켤 때마다 이어 하되, 두 번 이어도 끝나지 않으면 더 이어 가지 않고 알린다', async () => {
		let hub = await openHub();
		const dir = hub.dir;
		dirs.push(dir);
		const session = await hub.core.createSession({ kind: 'claude', name: '안 끝나는 작업', cwd: dir });
		await hub.core.sendMessage(session.id, '오래 걸리는 일 해 줘', []);
		await hub.close();
		const outcomes = [];
		for (let i = 0; i < 3; i++) {
			hub = await openHub(dir);
			outcomes.push(await until(async () => {
				if (hub.agentFor(session.id)?.sent.length) {
					return '이어 함';
				}
				return /더는 이어 가지 않습니다/.test(await lastNotice(hub, session.id) ?? '') ? '멈춤' : undefined;
			}, '이어 하거나 멈춤'));
			await hub.close();
		}
		hub = await openHub(dir);
		await delay(80);
		assert.deepStrictEqual({
			outcomes,
			state: (await hub.core.getSnapshot()).sessions[0].state,
			agents: hub.agents.length,
		}, {
			outcomes: ['이어 함', '이어 함', '멈춤'],
			state: 'idle',
			agents: 0,
		});
		await hub.close();
	});

	test('Codex 세션에 줄 서 있던 지시는 전기가 나가도 남아, 이어 한 작업이 끝나면 차례로 전한다', async () => {
		const hub = await openHub();
		dirs.push(hub.dir);
		const session = await hub.core.createSession({ kind: 'codex', name: '코덱스', cwd: hub.dir });
		await hub.core.sendMessage(session.id, '첫 번째 일 해 줘', []);
		await hub.core.sendMessage(session.id, '두 번째 일 해 줘', []);
		const disk = await powerCut(hub);
		await hub.close();

		const reopened = await openHub(disk);
		const agent = await until(() => reopened.agentFor(session.id)?.sent.length ? reopened.agentFor(session.id) : undefined, '멈춘 작업 이어 하기');
		const resumeText = agent.sent[0].text;
		await agent.reply('첫 번째 일을 끝냈습니다.');
		await until(() => agent.sent.length === 2, '줄 선 지시 전달');
		assert.deepStrictEqual({
			resume: resumeText.startsWith('[앙상블 다시 시작]'),
			// 줄 선 지시는 이어 하기 글에 넣지 않고, 따로 한 번만 전한다.
			queuedInResume: resumeText.includes('두 번째 일'),
			next: agent.sent[1].text,
		}, {
			resume: true,
			queuedInResume: false,
			next: '두 번째 일 해 줘',
		});
		await agent.reply('두 번째 일도 끝냈습니다.');
		await untilSettled(reopened.core, session.id);
		await reopened.close();
	});
});

describe('에이전트 프로세스 한도', () => {
	test('256개까지 동시에 띄우고, 257번째는 이유를 알리며 거절한다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const sessions = [];
			for (let i = 0; i < 257; i++) {
				sessions.push(await core.createSession({ kind: 'claude', name: `세션 ${i + 1}`, cwd: hub.dir }));
			}
			for (const session of sessions.slice(0, 256)) {
				await core.sendMessage(session.id, '시작', []);
			}
			const full = await core.getSnapshot();
			assert.equal(full.liveProcesses, 256);
			assert.equal(full.maxLiveProcesses, 256);

			const last = sessions[256];
			await assert.rejects(core.sendMessage(last.id, '시작', []), /한도\(256개\)/);
			assert.equal(hub.agents.length, 256, '한도를 넘겨 프로세스를 만들지 않는다');
			assert.match((await core.getHistory(last.id)).at(-1).text, /한도\(256개\)/);

			// 하나를 재우면 자리가 나서 다시 보낼 수 있다.
			const first = sessions[0];
			await hub.agentFor(first.id).reply('끝났습니다.');
			await untilSettled(core, first.id);
			await core.sleep(first.id);
			await until(async () => (await core.getSnapshot()).liveProcesses === 255, '프로세스 하나가 내려감');
			await core.sendMessage(last.id, '다시 시작', []);
			assert.equal((await core.getSnapshot()).liveProcesses, 256);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});
