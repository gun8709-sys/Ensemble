// 인수 시나리오: 담당을 부르는 일이 끝없이 되풀이되지 않고, 막힘을 잘못 읽어 일감이 멈추지 않으며, 멈춘 뒤 새로 시킨 일은 다시 챙긴다.

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { blockedBy } = await import(compiled('sessionHub/common/taskDuty.js'));
const MINUTE = 60_000;
async function withHub(run) {
	const hub = await openHub(undefined, { taskNudgeMs: 10 * MINUTE, limitCheckMs: 0 });
	try {
		await run(hub, hub.core);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
}
const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
let tools = 0;
const tool = (agent, name, rawInput) => agent.emit({ type: 'tool-start', id: `t-${++tools}`, name: `mcp__session-chat__${name}`, title: name, rawInput });
const announce = (agent, task, steps, alias) => tool(agent, 'work_status', { task, alias, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) });
const STEPS = [['고치기', true], ['시험', false]];
async function owner(hub, name) {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind: 'claude', name, cwd });
	await hub.core.sendMessage(session.id, `${name} 해 주세요`, []);
	announce(hub.agentFor(session.id), name, STEPS, name);
	await until(async () => (await sessionOf(hub.core, session.id)).issueKey, '일감 생김');
	return { id: session.id, agent: hub.agentFor(session.id), key: (await sessionOf(hub.core, session.id)).issueKey };
}
/** 11분씩 뒤로 가며 부른다. 부를 때마다 react 가 차례를 마친다. */
async function push(hub, main, react, rounds) {
	let count = 0, now = Date.now();
	for (let round = 0; round < rounds; round++) {
		now += 11 * MINUTE;
		if (!(await hub.core.pushUnfinishedTasks(now)).includes(main.key)) { continue; }
		count++;
		await react(hub.agentFor(main.id));
		await untilSettled(hub.core, main.id);
	}
	return count;
}

describe('부르기와 멈춤', () => {
	test('막힌 것이 없다고 채운 칸은 막힘이 아니고, 규칙의 모양 그대로 감싼 줄은 막힘이다', () => {
		for (const text of ['막힘: 없음', '- 막힘: 없습니다', '**막힘**: 해당 없음', '막힘: 현재 없음.', '막힘: 해당 사항 없음', '막힘: 없음 — 시험을 이어서 합니다', '남은 일: 시험\n막힘:\n- 없음', '막힘：없음', '막힘: -', '`막힘: <무엇이>` 줄을 읽도록 고쳤습니다.', '기다림: 사용자 화면 시험을 돌리는 배경 작업']) { assert.equal(blockedBy(text), undefined, text); }
		assert.equal(blockedBy('가 를 끝냈습니다.\n`막힘: 배포 비밀번호가 바뀜`'), '배포 비밀번호가 바뀜');
		assert.equal(blockedBy('**막힘:** 없는 파일을 요구함'), '없는 파일을 요구함');
		assert.equal(blockedBy('막힘: 없음\n막힘: 배포 권한이 없음'), '배포 권한이 없음');
		assert.equal(blockedBy('막힘：배포 권한 없음'), '배포 권한 없음');
		assert.equal(blockedBy('기다림: 사용자의 비밀번호'), '사용자의 비밀번호');
		assert.equal(blockedBy('기다림: 사용자 확인'), '사용자 확인');
	});

	test('경과에 «막힘: 없음» 을 적은 일감은 문제로 알리지 않고 이어서 부른다', () => withHub(async (hub, core) => {
		const main = await owner(hub, '단추 색');
		await main.agent.reply('고치기를 끝냈습니다.\n막힘: 없음');
		await untilSettled(core, main.id);
		assert.deepEqual(await core.getReports(), []);
		assert.equal(await push(hub, main, agent => agent.reply('아직입니다.'), 1), 1);
	}));

	test('부를 때마다 다른 세션에 묻고 «아직» 답을 받아도 끝없이 부르지 않는다', () => withHub(async (hub, core) => {
		const peer = await core.createSession({ kind: 'claude', name: '상대', cwd: hub.dir });
		const main = await owner(hub, '단추 색');
		await main.agent.reply('답을 기다립니다.');
		await untilSettled(core, main.id);
		const count = await push(hub, main, async agent => {
			announce(agent, '답 기다림', STEPS);
			tool(agent, 'session_send', { to: peer.id, message: '언제 끝나나요?' });
			await agent.reply('다시 물었습니다.');
			await untilSettled(core, main.id);
			const before = agent.sent.length;
			await core.sendBetweenSessions(peer.id, main.id, '아직 하는 중입니다.');
			await until(() => hub.agentFor(main.id).sent.length > before, '답을 읽는 차례');
			announce(hub.agentFor(main.id), '답 기다림', STEPS);
			await hub.agentFor(main.id).reply('답을 기다립니다.');
		}, 40);
		assert.equal(count, 20);
		assert.match((await core.getReports()).at(-1).text, /20번 불렀지만/);
	}));

	test('하는 중에 새로 시키고 멈추면, 이어서 읽은 그 일은 다시 챙긴다', () => withHub(async (hub, core) => {
		const main = await owner(hub, '단추 색');
		await core.sendMessage(main.id, '이것부터 해 주세요. 글꼴을 바꿔 주세요', []);
		await core.interrupt(main.id);
		await untilSettled(core, main.id);
		assert.equal(await push(hub, main, () => undefined, 1), 0); // 멈춘 채로는 부르지 않는다
		main.agent.emit({ type: 'turn-start' }); // Claude 가 받아 둔 말을 이어서 읽는다
		await until(async () => (await sessionOf(core, main.id)).state === 'busy', '이어서 읽음');
		announce(main.agent, '글꼴', [['글꼴', true], ['시험', false]]);
		await main.agent.reply('글꼴을 바꿨습니다.');
		await untilSettled(core, main.id);
		assert.equal(await push(hub, main, agent => agent.reply('아직입니다.'), 1), 1);
	}));
});
