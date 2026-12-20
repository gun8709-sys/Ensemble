// Codex 세션이 '작업 중' 에 멈추던 문제와, 이어 가는 차례에서 승인 요청이 취소되던 문제.
//   - codex exec 는 turn.completed 를 낸 뒤에도 잠깐 살아 있다. 그 사이 다음 차례를 띄우면 앞 프로세스의 종료가 새 차례를 끝난 것으로 만들고,
//     새 차례의 진짜 끝은 버려져 세션이 '작업 중' 에 멈췄다.
//   - 이어 가는 차례(resume)에 자동 검토 설정을 주지 않아, 버스 도구와 작업 폴더 밖 쓰기 승인이 "interactive approval is unavailable" 로 취소됐다.
// 실제 Codex 대신 가짜 codex 명령(PATH 앞에 둔 스크립트)을 띄운다.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, delay, MockAgent, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { CodexAgentProcess, runQuickAnswer } = await import(compiled('sessionHub/node/sessionHubAgentProcess.js'));

// 가짜 codex: 받은 지시를 적고, 지시에 따라 끝난 뒤에도 잠깐 살아 있거나(linger) 앞 프로세스가 아직 쓰는 중이면 실패한다.
const FIXTURE = `
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8').trim();
const emit = (type, fields) => console.log(JSON.stringify({ type, ...fields }));
fs.appendFileSync('calls.log', JSON.stringify({ prompt, args: process.argv.slice(2) }) + '\\n');
if (fs.existsSync('writer')) {
	console.error('thread test-thread already has an active writer');
	process.exit(1);
}
emit('thread.started', { thread_id: 'test-thread' });
emit('turn.started');
emit('item.completed', { item: { id: 'm-' + prompt, type: 'agent_message', text: '답: ' + prompt } });
emit('turn.completed', { usage: {} });
if (prompt.startsWith('orphan')) {
	// 에이전트가 띄워 둔 백그라운드 프로세스가 출력을 물려받은 채 오래 산다 (프로세스는 바로 끝나도 출력은 닫히지 않는다).
	require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'inherit', detached: true }).unref();
	setTimeout(() => process.exit(0), 300); // 끝을 알린 뒤 잠깐 살아 있다가 끝난다.
}
if (prompt.startsWith('linger')) {
	// 끝을 알린 뒤에도 대화 기록을 쓰는 중이다.
	fs.writeFileSync('writer', '1');
	setTimeout(() => { fs.unlinkSync('writer'); }, 700);
}
`;

let folder;
let originalPath;

before(async () => {
	folder = await mkdtemp(join(tmpdir(), 'ensemble-codex-turns-'));
	originalPath = process.env.PATH;
	await writeFile(join(folder, 'fixture.cjs'), FIXTURE);
	if (process.platform === 'win32') {
		await writeFile(join(folder, 'codex.cmd'), '@node "%~dp0fixture.cjs" %*\r\n');
	} else {
		await writeFile(join(folder, 'codex'), '#!/bin/sh\nexec node "$(dirname "$0")/fixture.cjs" "$@"\n', { mode: 0o755 });
	}
	process.env.PATH = `${folder}${delimiter}${originalPath}`;
});

after(async () => {
	process.env.PATH = originalPath;
	await removeDir(folder);
});

function agentIn(cwd, providerSessionId) {
	const agent = new CodexAgentProcess({
		kind: 'codex', sessionId: 's1', name: '시험', cwd, model: undefined, effort: undefined, permissionMode: 'auto-review',
		providerSessionId, instructions: '', env: {},
		busServer: { nodePath: 'node', script: 'bus.js', asElectronNode: false },
	});
	const events = [];
	agent.onEvent(event => events.push(event));
	return { agent, events };
}

async function calls(cwd) {
	const text = await readFile(join(cwd, 'calls.log'), 'utf8').catch(() => '');
	return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

describe('Codex 차례', () => {
	test('앞 차례 프로세스가 끝난 뒤에 다음 차례를 띄우고, 차례마다 끝을 한 번씩 알린다', { timeout: 20000 }, async t => {
		const cwd = await mkdtemp(join(folder, 'a-'));
		const { agent, events } = agentIn(cwd, 'test-thread');
		t.after(() => agent.dispose());
		// 첫 차례가 끝났다고 알리자마자(프로세스는 아직 쓰는 중) 다음 지시를 보낸다. 앙상블이 줄 선 메시지를 넘기는 것과 같다.
		agent.onEvent(event => {
			if (event.type === 'turn-end' && events.filter(item => item.type === 'turn-end').length === 1) {
				agent.send('second', []);
			}
		});
		agent.send('linger-first', []);
		await until(() => events.filter(event => event.type === 'turn-end').length >= 2, '두 차례가 끝남', 10000);
		await delay(800); // 늦게 오는 사건이 더 없는지 본다.

		const ends = events.filter(event => event.type === 'turn-end');
		assert.deepEqual(ends.map(event => event.ok), [true, true]);
		// 둘째 차례의 끝은 둘째 차례의 답 뒤에 온다 (앞 프로세스의 종료로 먼저 끝나지 않는다).
		const secondAnswer = events.findIndex(event => event.type === 'text-end' && event.text === '답: second');
		assert.ok(secondAnswer >= 0 && secondAnswer < events.lastIndexOf(ends[1]));
		assert.equal(existsSync(join(cwd, 'writer')), false);
		assert.equal(agent.inTurn, false);
		assert.deepEqual((await calls(cwd)).map(call => call.prompt), ['linger-first', 'second']);
	});

	test('앞 프로세스를 기다리는 동안 멈추면 다음 차례를 띄우지 않고 끝낸다', { timeout: 20000 }, async t => {
		const cwd = await mkdtemp(join(folder, 'b-'));
		const { agent, events } = agentIn(cwd, 'test-thread');
		t.after(() => agent.dispose());
		agent.send('linger-first', []);
		await until(() => events.some(event => event.type === 'turn-end'), '첫 차례가 끝남', 10000);
		agent.send('second', []);
		assert.equal(agent.inTurn, true);
		agent.interrupt();
		const ends = events.filter(event => event.type === 'turn-end');
		assert.deepEqual(ends.map(event => [event.ok, event.error]), [[true, undefined], [false, '사용자가 중단했습니다.']]);
		assert.equal(agent.inTurn, false);
		await delay(1500);
		assert.deepEqual((await calls(cwd)).map(call => call.prompt), ['linger-first']);
		assert.equal(events.filter(event => event.type === 'turn-end').length, 2);
	});

	test('앞 프로세스가 백그라운드 프로세스에 출력을 물려줘도, 끝나기만 하면 다음 차례를 바로 띄운다', { timeout: 20000 }, async t => {
		const cwd = await mkdtemp(join(folder, 'd-'));
		const { agent, events } = agentIn(cwd, 'test-thread');
		t.after(() => agent.dispose());
		agent.send('orphan-first', []);
		await until(() => events.some(event => event.type === 'turn-end'), '첫 차례가 끝남', 10000);
		const started = Date.now();
		agent.send('second', []);
		await until(() => events.filter(event => event.type === 'turn-end').length >= 2, '둘째 차례가 끝남', 10000);
		assert.ok(Date.now() - started < 4000, `둘째 차례가 ${Date.now() - started}ms 뒤에 끝남`);
		assert.deepEqual(events.filter(event => event.type === 'turn-end').map(event => event.ok), [true, true]);
	});

	test('앞 프로세스를 기다리는 동안 프로세스를 내리면(stop) 다음 차례를 띄우지 않는다', { timeout: 20000 }, async t => {
		const cwd = await mkdtemp(join(folder, 'e-'));
		const { agent, events } = agentIn(cwd, 'test-thread');
		t.after(() => agent.dispose());
		agent.send('linger-first', []);
		await until(() => events.some(event => event.type === 'turn-end'), '첫 차례가 끝남', 10000);
		agent.send('second', []);
		agent.stop();
		assert.equal(agent.inTurn, false);
		await delay(1500);
		assert.deepEqual((await calls(cwd)).map(call => call.prompt), ['linger-first']);
		assert.equal(events.filter(event => event.type === 'turn-end').length, 2);
	});

	test('이어 가는 차례도 자동 검토로 승인하고, 앙상블 버스 도구는 승인을 묻지 않는다', { timeout: 20000 }, async t => {
		const cwd = await mkdtemp(join(folder, 'c-'));
		const { agent, events } = agentIn(cwd, 'test-thread');
		t.after(() => agent.dispose());
		agent.send('resume', []);
		await until(() => events.some(event => event.type === 'turn-end'), '차례가 끝남', 10000);
		const [call] = await calls(cwd);
		const args = call.args.join(' ');
		assert.ok(call.args.includes('resume'));
		assert.match(args, /approvals_reviewer='auto_review'/);
		assert.match(args, /approval_policy='on-request'/);
		assert.match(args, /sandbox_mode='workspace-write'/);
		assert.match(args, /mcp_servers\.session-chat\.default_tools_approval_mode='approve'/);
	});
});

describe('차례 끝을 놓친 세션', () => {
	let hub;
	before(async () => {
		hub = await openHub();
	});
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('에이전트는 차례를 끝냈는데 세션만 작업 중이면, 멈추기로 풀린다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'codex', name: '멈춘 Codex' });
		await core.sendMessage(session.id, '일해 주세요', []);
		const agent = hub.agentFor(session.id);
		assert.ok(agent instanceof MockAgent);
		// 차례 끝을 놓친 상태: 에이전트는 쉬는데 세션은 '작업 중'.
		agent.inTurn = false;
		agent.interrupt = () => { agent.interrupts++; };
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).state, 'busy');
		await core.interrupt(session.id);
		await untilSettled(core, session.id);
		assert.equal(agent.interrupts, 1);
	});

	test('차례 끝을 처리하는 중에 멈추기를 눌러도 차례는 한 번만 닫힌다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'codex', name: '끝나는 중 멈춤' });
		await core.sendMessage(session.id, '일해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.inTurn = false;
		agent.interrupt = () => { agent.interrupts++; };
		const before = (await core.getReports()).length;
		agent.emit({ type: 'turn-end', ok: true, durationMs: 5, text: '끝' });
		await core.interrupt(session.id);
		await untilSettled(core, session.id);
		await delay(100);
		const reports = (await core.getReports()).slice(0, (await core.getReports()).length - before);
		assert.equal(reports.filter(report => report.sessionName === '끝나는 중 멈춤').length, 1);
	});
});

test('Codex 즉시 답은 실행 중인 스레드를 건드리지 않고 같은 모델로 요약을 읽는다', async () => {
	const cwd = await mkdtemp(join(folder, 'quick-'));
	const answer = await runQuickAnswer({ kind: 'codex', cwd, model: 'test-model', providerSessionId: 'busy-thread', context: '작업 요약', question: '진행 상황?' }, () => {});
	assert.match(answer, /작업 요약/);
	const { args } = JSON.parse(await readFile(join(cwd, 'calls.log'), 'utf8'));
	assert.ok(args.includes('--ephemeral') && args.includes('test-model'));
	assert.ok(args.some(arg => arg.includes('read-only')));
	assert.ok(!args.includes('resume') && !args.includes('busy-thread'));
});
