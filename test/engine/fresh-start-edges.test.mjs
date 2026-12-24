// 새 대화로 다시 시작하는 순간의 가장자리: 멈춤, 첨부, 늦은 사건, 프로세스 실패, 앱 종료, 줄 선 말. 코드 리뷰에서 재현한 경우를 옮겼다.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { delay, MockAgent, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const STATUS = 'mcp__session-chat__work_status';
let tools = 0;
async function withHub(overrides, run) {
	const hub = await openHub(undefined, overrides);
	try { await run(hub, hub.core); } finally { await hub.close(); await removeDir(hub.dir); }
}
const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
const announce = (agent, task, steps = [['고치기', false]], name = STATUS) => agent.emit({ type: 'tool-start', id: `status-${++tools}`, name, title: task, rawInput: { task, alias: task, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) } });
const tool = (agent, name, rawInput, title = name) => { const id = `tool-${++tools}`; agent.emit({ type: 'tool-start', id, name, title, rawInput }); return id; };
async function chatted(hub, kind = 'claude') {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind, cwd });
	await hub.core.sendMessage(session.id, '이 함수는 무엇을 하나요?', []);
	const agent = await until(() => hub.agentFor(session.id), '첫 프로세스');
	await agent.reply('토큰을 확인합니다.');
	await untilSettled(hub.core, session.id);
	return { id: session.id, agent };
}
/** 지금까지 그 세션의 에이전트들이 받은 글 (새 대화의 첫 글 포함). */
const heard = (hub, id) => hub.agents.filter(agent => agent.options.sessionId === id);

describe('겹침', () => {
	for (const [name, act] of [
		['파일 고치기', agent => tool(agent, 'Edit', { file_path: 'a.txt' })],
		['권한 요청', agent => agent.requestPermission(`p-${++tools}`, 'Bash', { command: 'ls' })],
		['질문 도구', agent => agent.requestPermission(`q-${++tools}`, 'AskUserQuestion', { questions: [{ question: '색은?', options: [{ label: '빨강' }] }] })],
		['차례 끝', agent => agent.emit({ type: 'turn-end', ok: true, durationMs: 3, text: '끝' })],
		['프로세스 죽음', agent => agent.emit({ type: 'exit', code: 1, error: '죽음' })],
	]) {
		for (const first of [false, true]) {
			test(`${name}이(가) work_status 바로 ${first ? '앞' : '뒤'}에 오면 하던 대화에 그대로 있고 지시는 한 번만 넘어간다`, () => withHub({}, async (hub, core) => {
				const main = await chatted(hub);
				await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
				if (first) { act(main.agent); }
				announce(main.agent, '로그인 화면');
				if (!first) { act(main.agent); }
				await delay(250);
				const all = heard(hub, main.id);
				assert.equal(all.length, 1, '새 프로세스를 띄우지 않는다');
				assert.equal(all.flatMap(agent => agent.sent).filter(item => item.text.includes('로그인 화면을 고쳐')).length, 1);
			}));
		}
	}

	test('사용자가 일감이 생기는 중에 멈추면 새 대화로 살아나지 않는다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		announce(main.agent, '로그인 화면');
		await core.interrupt(main.id);
		await delay(250);
		assert.equal(heard(hub, main.id).length, 1);
		assert.notEqual((await sessionOf(core, main.id)).state, 'busy');
	}));

	test('첨부가 있는 지시는 새 대화에도 첨부를 함께 넘긴다 (하는 중에 붙인 것까지)', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		const image = name => ({ name, mimeType: 'image/png', data: Buffer.from('x').toString('base64') });
		await core.sendMessage(main.id, '이 화면처럼 고쳐 주세요', [image('a.png')]);
		await core.sendMessage(main.id, '이것도 보세요', [image('b.png')]);
		announce(main.agent, '화면 고치기');
		const agent = await until(() => hub.agentFor(main.id) !== main.agent && hub.agentFor(main.id), '새 대화');
		assert.deepEqual(agent.sent[0].attachments.map(item => item.name), ['a.png', 'b.png']);
		assert.match(agent.sent[0].text, /이 화면처럼[\s\S]*이것도 보세요/);
		await agent.reply('봅니다.'); await untilSettled(core, main.id);
	}));

	test('늦은 사건: 앞 프로세스가 뒤늦게 낸 글·권한 요청·차례 끝은 새 대화에 섞이지 않는다', () => withHub({}, async (hub, core) => {
		// 엔진이 듣기를 끊는지 보려고, 끊은 뒤에도 앞 에이전트의 사건을 억지로 흘린다.
		const main = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		const listeners = [...main.agent.listeners];
		announce(main.agent, '로그인 화면');
		const agent = await until(() => hub.agentFor(main.id) !== main.agent && hub.agentFor(main.id), '새 대화');
		for (const event of [{ type: 'text-start', id: 'old', thinking: false }, { type: 'text-end', id: 'old', text: '늦은 글', thinking: false },
			{ type: 'permission', id: 'oldp', toolName: 'Bash', title: 'x', detail: '', input: {} }, { type: 'turn-end', ok: false, durationMs: 1, error: 'x' }, { type: 'exit', code: 1, error: 'x' }]) {
			for (const listener of listeners) { listener(event); }
		}
		await delay(80);
		assert.equal((await sessionOf(core, main.id)).state, 'busy');
		assert.equal((await core.getHistory(main.id)).some(entry => entry.text === '늦은 글'), false);
		assert.deepEqual(await core.getPendingQuestions(), []);
		await agent.reply('고쳤습니다.'); await untilSettled(core, main.id);
	}));
});

describe('갇히지 않는다', () => {
	test('새 프로세스를 띄우지 못하면 «일하는 중» 에 갇히지 않고, 다시 보내면 지시가 살아 있다', async () => {
		let broken = false;
		const hub = await openHub(undefined, {});
		const { core } = hub;
		try {
			const factory = core.options.agentFactory;
			core.options.agentFactory = options => { if (broken) { throw new Error('띄우지 못함(시험)'); } return factory(options); };
			const main = await chatted(hub);
			await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
			broken = true;
			announce(main.agent, '로그인 화면');
			await until(async () => (await sessionOf(core, main.id)).issueKey, '일감 생김');
			await delay(200);
			const state = (await sessionOf(core, main.id)).state;
			broken = false;
			await core.interrupt(main.id);
			const afterStop = (await sessionOf(core, main.id)).state;
			await core.sendMessage(main.id, '왜 멈췄나요? 이어서 해 주세요', []);
			await delay(80);
			const text = hub.agentFor(main.id).sent.map(item => item.text).join('\n');
			assert.deepEqual({ state, afterStop, knows: /로그인 화면을 고쳐/.test(text) && hub.agentFor(main.id) !== main.agent }, { state: 'error', afterStop: 'error', knows: true });
		} finally { await hub.close(); await removeDir(hub.dir); }
	});

	test('새 대화로 바꾼 직후 앙상블이 꺼지면, 다시 켜서 그 지시를 이어서 한다', async () => {
		class Slow extends MockAgent { send(text, attachments) { this.alive = true; this.pid = 1; this.sent.push({ text, attachments }); } } // 공급자 대화가 아직 안 생김
		const hub = await openHub(undefined, {});
		let again;
		try {
			const main = await chatted(hub);
			await hub.core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
			const factory = hub.core.options.agentFactory;
			hub.core.options.agentFactory = options => { const agent = new Slow(options); hub.agents.push(agent); return agent; };
			void factory;
			announce(main.agent, '로그인 화면');
			await until(() => hub.agentFor(main.id) !== main.agent, '새 대화');
			await hub.close();
			again = await openHub(hub.dir, {});
			const agent = await until(() => again.agentFor(main.id), '다시 켜고 이어 하기');
			await until(() => agent.sent.length, '이어 하기 글');
			assert.match(agent.sent[0].text, /다시 시작\][\s\S]*로그인 화면을 고쳐 주세요/);
			assert.equal(agent.options.providerSessionId, undefined);
		} finally { await again?.close(); await removeDir(hub.dir); }
	});

	for (const kind of ['claude', 'codex']) {
		test(`${kind}: 새 대화가 말을 알아듣기 전에 사용자가 멈추고 다시 말하면, 받은 지시를 함께 넘긴다`, async () => {
			class Slow extends MockAgent {
				send(text, attachments) { this.alive = true; this.pid = 1; this.sent.push({ text, attachments }); }
				interrupt() { this.interrupts++; this.alive = false; this.emit({ type: 'turn-end', ok: false, durationMs: 1, error: '중단' }); }
			}
			const hub = await openHub(undefined, {});
			try {
				const main = await chatted(hub, kind);
				await hub.core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
				hub.core.options.agentFactory = options => { const agent = new Slow(options); hub.agents.push(agent); return agent; };
				announce(main.agent, '로그인 화면', undefined, kind === 'codex' ? 'session-chat.work_status' : STATUS);
				const agent = await until(() => hub.agentFor(main.id) !== main.agent && hub.agentFor(main.id), '새 대화');
				await until(() => agent.sent.length, '지시 전달');
				await hub.core.interrupt(main.id);
				await untilSettled(hub.core, main.id);
				await hub.core.sendMessage(main.id, '파란색으로 해 주세요', []);
				const last = await until(() => hub.agentFor(main.id).sent.find(item => item.text.includes('파란색')), '다시 한 말');
				assert.match(last.text, /로그인 화면을 고쳐/, `새 대화가 받은 글 전부: «${last.text}»`);
			} finally { await hub.close(); await removeDir(hub.dir); }
		});
	}
});

describe('줄과 표시', () => {
	test('Codex: 새 대화로 바꿔도 줄 서 있는 메시지는 «읽기 전» 으로 남고 «멈추고 읽기» 가 된다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub, 'codex');
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		await core.sendMessage(main.id, '글꼴도 키워 주세요', []);
		const waitingBefore = (await core.getHistory(main.id)).find(entry => entry.text === '글꼴도 키워 주세요').waiting;
		announce(main.agent, '로그인 화면', undefined, 'session-chat.work_status');
		const agent = await until(() => hub.agentFor(main.id) !== main.agent && hub.agentFor(main.id), '새 대화');
		await until(() => agent.sent.length, '지시 전달');
		const entry = (await core.getHistory(main.id)).find(item => item.text === '글꼴도 키워 주세요');
		await core.interrupt(main.id, true, entry.id);
		assert.deepEqual([waitingBefore, entry.waiting, agent.interrupts], [true, true, 1]);
	}));

	test('일감·이름은 하나만 생기고 이미 알린 단계가 이어진다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		announce(main.agent, '로그인 화면', [['조사', true], ['고치기', false]]);
		const agent = await until(() => hub.agentFor(main.id) !== main.agent && hub.agentFor(main.id), '새 대화');
		await until(() => agent.sent.length, '지시 전달');
		assert.match(agent.sent[0].text, /\[끝\] 조사[\s\S]*\[할 일\] 고치기/);
		announce(agent, '로그인 화면 다시', [['조사', true], ['고치기', true]]);
		await agent.reply('고쳤습니다.');
		await untilSettled(core, main.id);
		const tasks = await until(async () => { const list = await core.getTasks(); return list.every(task => task.status === 'review') && list; }, '검토');
		assert.deepEqual(tasks.map(task => task.title), ['로그인 화면']);
		assert.equal((await sessionOf(core, main.id)).name, '로그인 화면');
		const events = await core.getTaskEvents(tasks[0].issueKey);
		assert.equal(events.filter(event => event.kind === 'born').length, 1);
		assert.deepEqual(events.filter(event => event.kind === 'step').map(event => event.summary), ['조사', '고치기']);
	}));
});
