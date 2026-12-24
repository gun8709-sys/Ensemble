// 이어 가는 Codex 대화에 바뀐 질문·보고 규칙을 한 번만 알린다 (RULES_VERSION).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const RULES = /이전의 질문 형식과 보고 규칙을 다음으로 교체합니다/;
const count = (agents, id) => agents.filter(agent => agent.options.sessionId === id).flatMap(agent => agent.sent).map(item => RULES.test(item.text));
let tools = 0;
const announce = (agent, task, steps) => agent.emit({ type: 'tool-start', id: `status-${++tools}`, name: 'session-chat.work_status', title: task, rawInput: { task, alias: task, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) } });

/** 예전 판이 남긴 owned.json 모양: appliedContext 에 rulesVersion 이 없다. */
async function oldHub(kind, change = () => {}) {
	const first = await openHub();
	const session = await first.core.createSession({ kind, name: '옛 대화', cwd: first.dir });
	await first.core.sendMessage(session.id, '안녕하세요', []);
	await first.agentFor(session.id).reply('안녕하세요.');
	await untilSettled(first.core, session.id);
	await first.close();
	const path = join(first.dir, 'sessionHub', 'owned.json');
	const state = JSON.parse(await readFile(path, 'utf8'));
	delete state.dutySince;
	for (const record of state.sessions) {
		if (record.appliedContext) { delete record.appliedContext.rulesVersion; }
		change(record);
	}
	for (const name of [path, `${path}.bak`]) { await writeFile(name, JSON.stringify(state)); }
	return { dir: first.dir, id: session.id };
}
async function run(kind, change, body) {
	const { dir, id } = await oldHub(kind, change);
	const hub = await openHub(dir);
	try { await hub.core.getSnapshot(); await body(hub, id); } finally { await hub.close(); await removeDir(dir); }
}
const say = async (hub, id, text) => { await hub.core.sendMessage(id, text, []); await until(() => hub.agentFor(id)?.sent.at(-1)?.text.includes(text), text); return hub.agentFor(id); };

describe('Codex 에 새 규칙 알리기', () => {
	test('예전 모양의 저장을 읽으면 첫 메시지에 한 번만 알리고, 껐다 켜도 다시 알리지 않는다', async () => {
		const { dir, id } = await oldHub('codex');
		let hub = await openHub(dir);
		try {
			for (const text of ['하나', '둘']) { await (await say(hub, id, text)).reply('답'); await untilSettled(hub.core, id); }
			assert.deepEqual(count(hub.agents, id), [true, false]);
			await hub.close();
			hub = await openHub(dir);
			await (await say(hub, id, '셋')).reply('답'); await untilSettled(hub.core, id);
			assert.deepEqual(count(hub.agents, id), [false]);
		} finally { await hub.close(); await removeDir(dir); }
	});
	test('appliedContext 가 아예 없던 저장도 읽는다', () => run('codex', record => { delete record.appliedContext; }, async (hub, id) => {
		await (await say(hub, id, '하나')).reply('답'); await untilSettled(hub.core, id);
		await (await say(hub, id, '둘')).reply('답'); await untilSettled(hub.core, id);
		assert.deepEqual(count(hub.agents, id), [true, false]);
	}));
	test('중단·실패한 차례 뒤에는 다시 알린다 (한 번이 아님, 관찰)', () => run('codex', undefined, async (hub, id) => {
		await say(hub, id, '하나'); await hub.core.interrupt(id); await untilSettled(hub.core, id);
		const agent = await say(hub, id, '둘'); agent.emit({ type: 'turn-end', ok: false, durationMs: 1, error: '오류' }); await untilSettled(hub.core, id);
		await (await say(hub, id, '셋')).reply('답'); await untilSettled(hub.core, id);
		await (await say(hub, id, '넷')).reply('답'); await untilSettled(hub.core, id);
		assert.deepEqual(count(hub.agents, id), [true, true, true, false]);
	}));
	test('Claude 에는 메시지에 붙이지 않는다', () => run('claude', undefined, async (hub, id) => {
		await (await say(hub, id, '하나')).reply('답'); await untilSettled(hub.core, id);
		assert.deepEqual(count(hub.agents, id), [false]);
	}));
	test('일감마다 다른 대화로 오가도 대화마다 한 번씩만 알린다', async () => {
		const { dir, id } = await oldHub('codex', record => {
			record.issueKey = 'OLD-1'; record.conversationKey = 'OLD-1';
			record.conversations = { 'OLD-2': { id: 'provider-old-2', appliedContext: { dots: true, concise: false, conciseVersion: 2 } } };
		});
		await mkdir(join(dir, 'tasks'), { recursive: true });
		const hub = await openHub(dir);
		try {
			await hub.core.getSnapshot();
			for (const key of ['OLD-1', 'OLD-2']) { await hub.core.recordTaskEvent({ issueKey: key, kind: 'born', title: key, status: 'doing', summary: key }); }
			for (const text of ['하나', 'OLD-2 이어서', 'OLD-1 이어서', 'OLD-2 다시']) { await (await say(hub, id, text)).reply('답'); await untilSettled(hub.core, id); }
			const seen = hub.agents.filter(agent => agent.options.sessionId === id).flatMap(agent => agent.sent.map(item => [agent.options.providerSessionId, RULES.test(item.text)]));
			assert.deepEqual(seen.map(([, rules]) => rules), [true, true, false, false], JSON.stringify(seen));
		} finally { await hub.close(); await removeDir(dir); }
	});
	test('멈춘 일 이어 하기·질문 답에 붙어도 원래 글이 끝에 온전히 있다', () => run('codex', undefined, async (hub, id) => {
		await (await say(hub, id, '무슨 색이 좋을까요')).reply('질문: 색은?\n1. 빨강\n2. 초록'); await untilSettled(hub.core, id);
		assert.deepEqual(count(hub.agents, id), [true]);
		const card = (await hub.core.getPendingQuestions())[0];
		await hub.core.answerQuestion(id, card.entry.id, '2');
		const sent = await until(() => hub.agentFor(id).sent.at(-1).text.includes('초록') && hub.agentFor(id).sent.at(-1).text, '답 전달');
		assert.equal(sent, '2. 초록');
		await hub.agentFor(id).reply('알겠습니다.'); await untilSettled(hub.core, id);
	}));
});
