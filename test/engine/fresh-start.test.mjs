// 일감이 생겨 빈 대화로 다시 시작하는 순간: 받은 지시와 답이 사라지지 않고, 이미 한 일을 두 번 하지 않는다. 코드 리뷰에서 재현한 경우를 그대로 옮겼다.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const STATUS = 'mcp__session-chat__work_status';
let tools = 0;
async function withHub(overrides, run) {
	const hub = await openHub(undefined, overrides);
	try { await run(hub, hub.core); } finally { await hub.close(); await removeDir(hub.dir); }
}
const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);
function announce(agent, task, alias = task, steps = [['고치기', false]], name = STATUS) {
	agent.emit({ type: 'tool-start', id: `status-${++tools}`, name, title: task, rawInput: { task, alias, steps: steps.map(([text, done]) => ({ text, status: done ? 'done' : 'pending' })) } });
}
function tool(agent, name, rawInput, title = name) {
	const id = `tool-${++tools}`;
	agent.emit({ type: 'tool-start', id, name, title, rawInput });
	return id;
}
/** 일감 없이 이야기를 한 번 나눈 세션. */
async function chatted(hub, kind = 'claude', first = '이 함수는 무엇을 하나요?', answer = '토큰을 확인합니다.') {
	const cwd = join(hub.dir, 'work');
	await mkdir(cwd, { recursive: true });
	const session = await hub.core.createSession({ kind, name: `이야기 ${++tools}`, cwd });
	await hub.core.sendMessage(session.id, first, []);
	const agent = await until(() => hub.agentFor(session.id), '첫 프로세스');
	await agent.reply(answer);
	await untilSettled(hub.core, session.id);
	return { id: session.id, agent };
}
/** 일감이 생기고 새 대화로 갈 시간이 지난 뒤의 상태. */
async function afterBorn(hub, id, before) {
	await until(async () => (await sessionOf(hub.core, id)).issueKey, '일감 생김');
	await delay(150);
	const agent = hub.agentFor(id);
	return { agent, fresh: agent !== before, text: agent.sent.map(item => item.text).join('\n=====\n') };
}

describe('지시가 사라지지 않는다', () => {
	test('앞 질문의 답을 마친 뒤 다른 세션이 맡긴 일에 일감이 생기면, 그 세션의 요청을 한다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		// 한 번 더 묻고 답해 «이어서 받은 지시» 가 남은 상태
		await core.sendMessage(main.id, '그럼 만료는 몇 분인가요?', []);
		await main.agent.reply('30분입니다.');
		await untilSettled(core, main.id);
		const peer = await chatted(hub);
		await core.sendBetweenSessions(peer.id, main.id, '결제 화면의 단추 색을 파랗게 고쳐 주세요');
		await until(() => main.agent.sent.length === 3, '요청 전달');
		announce(main.agent, '결제 단추 색 고치기');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.match(after.text, /단추 색을 파랗게/, `지금 에이전트가 받은 글에 요청이 없음:\n${after.text}`);
	}));

	test('Codex 가 답하는 중에 보낸 다음 지시(줄에 섬)에 일감이 생기면, 그 지시를 한다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub, 'codex');
		await core.sendMessage(main.id, '그럼 만료는 몇 분인가요?', []);
		await until(() => main.agent.sent.length === 2, '둘째 질문');
		await core.sendMessage(main.id, '결제 화면의 단추 색을 파랗게 고쳐 주세요', []);
		await main.agent.reply('30분입니다.');
		await until(() => hub.agentFor(main.id).sent.length === 3, '줄 선 지시 전달');
		announce(main.agent, '결제 단추 색 고치기', undefined, undefined, 'session-chat.work_status');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.match(after.text.split('=====').at(-1), /단추 색을 파랗게/, `지금 에이전트가 받은 글에 지시가 없음:\n${after.text}`);
	}));

	test('지시를 읽는 중에 다른 세션의 답이 오고 나서 일감이 생기면, 그 답도 함께 넘긴다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		const peer = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		await core.sendBetweenSessions(peer.id, main.id, '물어본 API 주소는 /v2/login 입니다');
		announce(main.agent, '로그인 화면 고치기');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.match(after.text, /\/v2\/login/, `지금 에이전트가 받은 글에 그 답이 없음:\n${after.text}`);
	}));

	test('질문 도구로 물어 사용자가 고른 답이, 이어서 일감이 생겨도 남는다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면 색을 바꿔 주세요', []);
		tool(main.agent, 'AskUserQuestion', { questions: [{ question: '어떤 색으로 할까요?', options: [{ label: '빨강' }, { label: '초록' }] }] });
		main.agent.requestPermission('perm-1', 'AskUserQuestion', { questions: [{ question: '어떤 색으로 할까요?', options: [{ label: '빨강' }, { label: '초록' }] }] });
		const card = await until(async () => (await core.getPendingQuestions())[0], '질문 카드');
		await core.answerQuestion(main.id, card.entry.id, '초록');
		assert.equal(main.agent.permissionAnswers.length, 1);
		announce(main.agent, '로그인 화면 색 바꾸기');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.ok(!after.fresh || /초록/.test(after.text), `새 대화가 사용자가 고른 답을 모름:\n${after.text}`);
	}));

	test('«빨리 진행» 을 누른 뒤 일감이 생겨도 그 말이 남는다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '로그인 화면을 고쳐 주세요', []);
		await core.hurry(main.id);
		announce(main.agent, '로그인 화면 고치기');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.ok(!after.fresh || /더 빨리/.test(after.text), '새 대화가 재촉을 모름');
	}));
});

describe('두 번 하지 않는다', () => {
	for (const [name, rawInput, output] of [
		['git -C 로 커밋', { command: 'git -C C:/repo commit -m "단추 색"' }, '[main 1a2b3c4] 단추 색\n 1 file changed'],
		['git -c 로 커밋', { command: 'git -c core.autocrlf=false commit -m "단추 색"' }, '[main 1a2b3c4] 단추 색\n 1 file changed'],
		['체리픽', { command: 'git cherry-pick 1a2b3c4' }, '[main 9a2b3c4] 단추 색\n 1 file changed'],
	]) {
		test(`일감 없이 이야기하던 세션이 ${name}하면, 커밋을 마친 지시를 다시 시작하지 않는다`, () => withHub({}, async (hub, core) => {
			const main = await chatted(hub);
			await core.sendMessage(main.id, '지금까지 고친 것을 커밋해 주세요', []);
			const id = tool(main.agent, 'Bash', rawInput, `Bash: ${rawInput.command}`);
			main.agent.emit({ type: 'tool-end', id, output, error: false });
			const after = await afterBorn(hub, main.id, main.agent);
			assert.equal(after.fresh, false, `커밋을 마쳤는데 새 대화에서 «${(await sessionOf(core, main.id)).work?.instruction}» 를 다시 시작함`);
		}));
	}
	test('git commit 은 알아본다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '지금까지 고친 것을 커밋해 주세요', []);
		const id = tool(main.agent, 'Bash', { command: 'git commit -m "단추 색"' });
		main.agent.emit({ type: 'tool-end', id, output: '[main 1a2b3c4] 단추 색', error: false });
		assert.equal((await afterBorn(hub, main.id, main.agent)).fresh, false);
	}));
	test('사용자가 허락해 실행한 명령이 있으면 다시 시작해 또 묻고 또 실행하지 않는다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '풀 리퀘스트를 열고 설명을 다듬어 주세요', []);
		const id = tool(main.agent, 'Bash', { command: 'gh pr create --fill' }, 'Bash: gh pr create --fill');
		main.agent.requestPermission('perm-2', 'Bash', { command: 'gh pr create --fill' });
		const card = await until(async () => (await core.getPendingQuestions())[0], '권한 요청');
		await core.answerQuestion(main.id, card.entry.id, 'allow');
		main.agent.emit({ type: 'tool-end', id, output: 'https://example.invalid/pull/7', error: false });
		announce(main.agent, '설명 다듬기');
		assert.equal((await afterBorn(hub, main.id, main.agent)).fresh, false, '이미 연 풀 리퀘스트를 새 대화가 또 연다');
	}));
	test('단계를 모두 끝냈다고 알리며 생긴 일감은 다시 시작하지 않는다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '빌드해서 결과만 알려 주세요', []);
		const id = tool(main.agent, 'Bash', { command: 'pnpm build' });
		main.agent.emit({ type: 'tool-end', id, output: 'ok', error: false });
		announce(main.agent, '빌드 확인', '빌드 확인', [['빌드', true], ['확인', true]]);
		assert.equal((await afterBorn(hub, main.id, main.agent)).fresh, false, '다 끝낸 일을 처음부터 다시 함');
	}));
});

describe('넘기는 글', () => {
	test('지금 받은 지시를 «다시 하지 말 옛 지시» 에 함께 넣지 않는다', () => withHub({}, async (hub, core) => {
		let doubled = 0;
		for (let i = 0; i < 30; i++) {
			const main = await chatted(hub);
			await core.sendMessage(main.id, `로그인 화면 ${i}번을 고쳐 주세요`, []);
			announce(main.agent, `화면 ${i}번 고치기`);
			const after = await afterBorn(hub, main.id, main.agent);
			if (after.text.split('옛 지시를 다시 하지 마세요').at(-1).includes(`화면 ${i}번을 고쳐 주세요`)) { doubled++; }
			await after.agent.reply('이어서 합니다.');
			await untilSettled(core, main.id);
		}
		assert.equal(doubled, 0, `30번 가운데 ${doubled}번 겹침`);
	}));
	test('긴 계획 끝에 «그렇게 해 주세요» 라고 하면, 새 대화가 그 계획을 끝까지 안다', () => withHub({}, async (hub, core) => {
		const plan = Array.from({ length: 40 }, (_, i) => `${i + 1}. 화면 ${i + 1}번의 단추를 옮기고 색은 ${i % 2 ? '파랑' : '초록'}으로 합니다. 문구는 그대로 둡니다.`).join('\n') + '\n주의: 41번 화면은 절대 건드리지 않습니다.';
		const main = await chatted(hub, 'claude', '화면 정리 계획을 세워 주세요', plan);
		await core.sendMessage(main.id, '좋아요, 그렇게 해 주세요', []);
		announce(main.agent, '화면 정리');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.equal(after.fresh, true);
		assert.match(after.text, /41번 화면은 절대/, `계획 ${plan.length}자 가운데 ${plan.split('\n').filter(line => after.text.includes(line)).length}/${plan.split('\n').length}줄만 넘어감`);
	}));
	test('앞 대화에서 질문 도구로 고른 답도 넘긴다', () => withHub({}, async (hub, core) => {
		const main = await chatted(hub);
		await core.sendMessage(main.id, '색을 정합시다', []);
		main.agent.requestPermission('perm-3', 'AskUserQuestion', { questions: [{ question: '단추 색은?', options: [{ label: '보라' }, { label: '초록' }] }] });
		const card = await until(async () => (await core.getPendingQuestions())[0], '질문 카드');
		await core.answerQuestion(main.id, card.entry.id, '보라');
		await main.agent.reply('정해졌습니다. 진행할까요?');
		await untilSettled(core, main.id);
		await core.sendMessage(main.id, '네, 진행해 주세요', []);
		announce(main.agent, '단추 색 바꾸기');
		const after = await afterBorn(hub, main.id, main.agent);
		assert.ok(!after.fresh || /보라/.test(after.text), `새 대화가 고른 색을 모름:\n${after.text}`);
	}));
});
