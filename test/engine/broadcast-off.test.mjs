// 카드에 보낸 지시는 «여러 세션에 지시» 가 꺼져 dispatch 로 가도 그 일감에 남아야 한다.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHub, removeDir, until, untilSettled } from './helpers.mjs';

const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
let serial = 0;

/** 일감을 하나 맡고 쉬는 세션. */
async function owner(hub, name) {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind: 'claude', name, cwd });
	await hub.core.sendMessage(session.id, `${name} 해 주세요`, []);
	const agent = hub.agentFor(session.id);
	agent.emit({ type: 'tool-start', id: `status-${++serial}`, name: 'mcp__session-chat__work_status', title: name, rawInput: { task: name, alias: name, steps: [{ text: '고치기', status: 'pending' }] } });
	const key = await until(async () => (await sessionOf(hub.core, session.id)).issueKey, '일감');
	await agent.reply('하는 중입니다.');
	await untilSettled(hub.core, session.id);
	return { id: session.id, key };
}

for (const off of [false, true]) {
	const how = off ? '여러 세션에 지시 끔 → dispatch' : '여러 세션에 지시 켬 → broadcast';
	for (const [name, text, expected] of [
		['글 가운데에 적은 다른 일감은 참고로 본다', (a, b) => `[${a}] ${b} 처럼 고쳐 줘`, (a, _b) => a],
		['글머리에 적은 일감은 따라간다', (a, b) => `[${b}] ${a} 처럼 고쳐 줘`, (_a, b) => b],
	]) {
		test(`${name} (${how})`, async t => {
			const hub = await openHub(), { core } = hub, service = core.modules.hub.service;
			t.after(async () => { await hub.close(); await removeDir(hub.dir); });
			const a = await owner(hub, '첫 화면 고치기'), b = await owner(hub, '둘째 화면 고치기');
			await service.setModule('broadcast', !off);
			const body = text(a.key, b.key);
			await (off ? service.dispatch(body, a.id) : service.broadcast([a.id], body));
			await until(async () => (await sessionOf(core, a.id)).state === 'busy', '지시를 받음');
			assert.equal((await sessionOf(core, a.id)).issueKey, expected(a.key, b.key));
		});
	}
}
