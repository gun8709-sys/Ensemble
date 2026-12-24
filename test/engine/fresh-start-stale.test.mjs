// 넘기지 못한 지시가 다음 차례를 덮지 않고, 멈춘 지시가 다른 일감의 대화로 새지 않는다. 코드 리뷰에서 재현한 경우를 옮겼다.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { delay, MockAgent, openHub, removeDir, until, untilSettled } from './helpers.mjs';
const STATUS = 'mcp__session-chat__work_status'; let n = 0;
const announce = (agent, task, name = STATUS) => agent.emit({ type: 'tool-start', id: `s-${++n}`, name, title: task, rawInput: { task, alias: task, steps: [{ text: '고치기', status: 'pending' }] } });
const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
async function chatted(hub, kind = 'claude') {
	const cwd = join(hub.dir, 'work'); await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind, cwd });
	await hub.core.sendMessage(session.id, '이 함수는 무엇을 하나요?', []);
	const agent = await until(() => hub.agentFor(session.id), '첫 프로세스');
	await agent.reply('토큰을 확인합니다.'); await untilSettled(hub.core, session.id);
	return { id: session.id, agent };
}
test('넘기지 못한 지시(프로세스 한도 등)가 남아, 그 뒤 다른 세션이 맡긴 일을 덮지 않는다', async () => {
	const hub = await openHub(undefined, {});
	try {
		const { core } = hub; const main = await chatted(hub), peer = await chatted(hub);
		const ensure = core.ensureProcess; let broken = true;
		core.ensureProcess = function (...args) { if (broken) { throw new Error('프로세스 한도(시험)'); } return ensure.apply(this, args); };
		await assert.rejects(core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []));
		broken = false;
		await core.sendBetweenSessions(peer.id, main.id, '결제 화면의 단추 색을 파랗게 고쳐 주세요');
		await until(() => main.agent.sent.length === 2, '요청 전달');
		announce(main.agent, '결제 단추 색');
		await until(async () => (await sessionOf(core, main.id)).issueKey, '일감 생김'); await delay(150);
		const text = hub.agentFor(main.id).sent.at(-1).text;
		assert.match(text, /단추 색을 파랗게/, `지금 에이전트가 하는 일: ${/받은 지시:\n(.*)/.exec(text)?.[1]}`);
	} finally { await hub.close(); await removeDir(hub.dir); }
});
class Slow extends MockAgent {
	send(text, attachments) { this.alive = true; this.pid = 1; this.sent.push({ text, attachments }); }
	interrupt() { this.interrupts++; this.alive = false; this.emit({ type: 'turn-end', ok: false, durationMs: 1, error: '중단' }); }
}
for (const kind of ['claude', 'codex']) {
	test(`${kind}: 새 세션의 첫 지시를 에이전트가 듣기 전에 멈추고 같은 말을 다시 보내면 한 번만 넘어간다`, async () => {
		const hub = await openHub(undefined, {});
		try {
			hub.core.options.agentFactory = options => { const agent = new Slow(options); hub.agents.push(agent); return agent; };
			const cwd = join(hub.dir, 'work'); await mkdir(cwd, { recursive: true });
			const session = await hub.core.createSession({ kind, cwd });
			await hub.core.sendMessage(session.id, '로그인 화면을 고쳐 주세요', []);
			await until(() => hub.agentFor(session.id)?.sent.length, '첫 지시');
			await hub.core.interrupt(session.id); await untilSettled(hub.core, session.id);
			await hub.core.sendMessage(session.id, '로그인 화면을 고쳐 주세요', []);
			await delay(60);
			const last = hub.agents.filter(agent => agent.options.sessionId === session.id).flatMap(agent => agent.sent).at(-1).text;
			assert.equal(last.split('로그인 화면을 고쳐 주세요').length - 1, 1, last);
		} finally { await hub.close(); await removeDir(hub.dir); }
	});
}
