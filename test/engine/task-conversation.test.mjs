// 일감을 받은 세션: 대화를 비우고 시작하고, 앞 일감의 번호를 적으면 그때의 대화로 돌아간다.
// 세션 이름은 일감 이름과 같고 일감이 끝날 때까지 바뀌지 않는다. 사용자가 지은 이름은 그대로 둔다.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { claudeProjectName } = await import(compiled('sessionHub/node/agentFolders.js'));
const { titleFromTask } = await import(compiled('sessionHub/common/sessionDispatch.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';

/** 허브 하나와, 시험에서 자주 쓰는 동작. */
async function open(dir, overrides) {
	const hub = await openHub(dir, overrides);
	const { core } = hub;
	let count = 0;
	const session = async id => (await core.getSnapshot()).sessions.find(item => item.id === id);
	const agent = id => hub.agentFor(id);
	const work = (id, task, alias, steps) => agent(id).emit({ type: 'tool-start', id: `w${++count}`, name: WORK_STATUS, title: '작업 알림', rawInput: { task, alias, steps } });
	return {
		...hub, session, agent, work,
		record: id => core.runtimes.get(id).record,
		statusOf: async key => (await core.getTasks()).find(item => item.issueKey === key)?.status,
		titleOf: async key => (await core.getTasks()).find(item => item.issueKey === key)?.title,
		notices: async id => (await core.getHistory(id)).filter(entry => entry.type === 'notice').map(entry => entry.text),
		reply: async (id, text) => {
			await agent(id).reply(text);
			await untilSettled(core, id);
		},
		/** 지시를 보내고 그 일로 새 일감이 생길 때까지 기다린다. conversation: 에이전트가 알려 주는 공급자 대화 ID. */
		start: async (id, text, alias, conversation) => {
			const before = (await session(id)).issueKey;
			await core.sendMessage(id, text, []);
			if (conversation) { agent(id).emit({ type: 'init', providerSessionId: conversation }); }
			work(id, `${text} 하는 중`, alias);
			return until(async () => {
				const key = (await session(id)).issueKey;
				return key && key !== before && await core.getTaskEvents(key).then(events => events.length > 0) ? key : undefined;
			}, `새 일감: ${text}`);
		},
		finish: async key => {
			await core.setTaskStatus(key, 'review');
			await core.setTaskStatus(key, 'done');
		},
	};
}

describe('일감마다 새 대화', () => {
	let config;
	let previous;
	let home;

	before(async () => {
		const hub = await openHub();
		home = hub.dir;
		await hub.close();
		config = join(home, 'claude-config');
		previous = process.env.CLAUDE_CONFIG_DIR;
		process.env.CLAUDE_CONFIG_DIR = config;
	});

	after(async () => {
		if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; }
		await removeDir(home);
	});

	/** Claude CLI 가 남기는 대화 파일. 이것이 있어야 그 대화를 이을 수 있다. */
	const keepConversation = async (cwd, id) => {
		const folder = join(config, 'projects', claudeProjectName(cwd));
		await mkdir(folder, { recursive: true });
		await writeFile(join(folder, `${id}.jsonl`), '{}\n');
	};

	for (const kind of ['claude', 'codex']) {
		test(`${kind}: 끝난 일감 뒤의 새 지시는 빈 대화로 시작하고, 일감 번호를 적으면 그때의 대화로 돌아간다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id } = await core.createSession({ kind, cwd: hub.dir });
				const first = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'talk-1');
				await keepConversation(hub.dir, 'talk-1');
				await hub.reply(id, '고쳤습니다.');
				// 끝나지 않은 일감에 이어지는 지시는 같은 대화다
				await core.sendMessage(id, '문구도 바꿔줘', []);
				assert.equal((await hub.session(id)).providerSessionId, 'talk-1');
				await hub.reply(id, '바꿨습니다.');
				await hub.finish(first);

				const old = hub.agent(id);
				old.emit({ type: 'usage', usage: { contextTokens: 90000 } });
				const second = await hub.start(id, '결제 문서 정리', '결제 문서 정리', 'talk-2');
				const fresh = hub.agent(id);
				assert.deepEqual([fresh === old, fresh.options.providerSessionId, (await hub.session(id)).usage?.contextTokens], [false, undefined, undefined], '빈 대화로 새로 띄운다');
				assert.match(fresh.options.instructions, new RegExp(`앞서 한 일감은 이 대화에 없습니다: ${first} 로그인 오류 수정\n`));
				assert.deepEqual(await hub.notices(id), [`새 일이라 대화를 비우고 시작합니다. 앞 일감을 이어서 하려면 메시지에 일감 번호(${first})를 적으세요.`]);
				assert.ok((await core.getHistory(id)).some(entry => entry.type === 'assistant' && entry.text === '고쳤습니다.'), '화면의 대화 기록은 남는다');
				await keepConversation(hub.dir, 'talk-2');
				await hub.reply(id, '정리했습니다.');
				await hub.finish(second);

				await core.sendMessage(id, `${first} 단추 색도 바꿔줘`, []);
				assert.equal(hub.agent(id).options.providerSessionId, 'talk-1');
				assert.equal((await hub.session(id)).issueKey, first);
				assert.equal(await hub.statusOf(first), 'doing', '끝난 일감이 다시 열린다');
				assert.equal((await hub.notices(id)).at(-1), `${first} 일감을 하던 대화로 돌아왔습니다.`);
				await hub.reply(id, '바꿨습니다.');
				// 다시 켜도 앞 일감의 대화를 잊지 않는다
				await hub.finish(first);
				await hub.close();
				const again = await open(hub.dir);
				try {
					await again.core.sendMessage(id, `${second} 목차를 줄여줘`, []);
					assert.equal(again.agent(id).options.providerSessionId, 'talk-2');
					await again.reply(id, '줄였습니다.');
				} finally {
					await again.close();
				}
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});

		test(`${kind}: 하던 차례에 새 일을 시키면 끼워 넣지 않고, 차례가 끝난 뒤 빈 대화로 넘긴다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id } = await core.createSession({ kind, cwd: hub.dir });
				const first = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'talk-1');
				// 보고하기 전에 사용자가 완료로 옮겼다
				await hub.finish(first);
				const old = hub.agent(id);
				await core.sendMessage(id, '결제 문서 정리해줘', []);
				assert.equal(old.sent.length, 1, '하던 대화에 넣지 않는다');
				old.emit({ type: 'text-start', id: 'mid', thinking: false });
				old.emit({ type: 'text-end', id: 'mid', text: '마지막 확인 중입니다.', thinking: false });
				const waiting = (await core.getHistory(id)).find(entry => entry.type === 'user' && entry.text === '결제 문서 정리해줘');
				assert.equal(waiting.waiting, true, '아직 읽지 않았다');
				assert.deepEqual([(await hub.session(id)).issueKey, (await hub.session(id)).work.instruction, await hub.statusOf(first)], [first, '로그인 고치기', 'done'], '하던 차례는 앞 일감에 남고, 끝난 일감은 다시 열리지 않는다');
				await old.reply('고쳤습니다.');
				await until(() => hub.agent(id) !== old && hub.agent(id).sent.length === 1, '차례가 끝난 뒤 전달');
				assert.deepEqual([hub.agent(id).options.providerSessionId, hub.agent(id).sent[0].text], [undefined, '결제 문서 정리해줘']);
				assert.equal((await core.getTaskEvents(first)).at(-1).summary, '고쳤습니다.');
				hub.work(id, '결제 문서 정리 중', '결제 문서 정리');
				const second = await until(async () => (await hub.session(id)).issueKey, '새 일감');
				await until(async () => (await core.getTaskEvents(second)).length, '새 일감 기록');
				const [born] = await core.getTaskEvents(second);
				assert.deepEqual([born.kind, born.purpose, born.origin, born.evidence], ['born', '결제 문서 정리해줘', 'chat', `${first} 다음 일`]);
				await hub.reply(id, '정리했습니다.');
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});
	}

	test('끝나지 않은 일감을 하는 중에는 다른 일감을 말만 해도 대화를 버리지 않고, 그 번호로 시작하면 바꾼다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const first = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'talk-1');
			await keepConversation(hub.dir, 'talk-1');
			await hub.reply(id, '고쳤습니다.');
			await hub.finish(first);
			const second = await hub.start(id, '결제 문서 정리', '결제 문서 정리', 'talk-2');
			await keepConversation(hub.dir, 'talk-2');
			await hub.reply(id, '반쯤 정리했습니다.');
			// 앞 일감의 화면에서 보낸 피드백은 일감 번호로 시작한다. 하는 중이면 그 차례가 끝난 뒤에 옮겨 간다.
			await core.sendMessage(id, '표도 넣어줘', []);
			await core.sendBetweenSessions(undefined, id, `[${first}] 피드백: 단추 색 바꿔줘`);
			assert.deepEqual([(await hub.session(id)).issueKey, hub.agent(id).sent.at(-1).text], [second, '표도 넣어줘']);
			await hub.agent(id).reply('표를 넣었습니다.');
			await until(() => hub.agent(id).options.providerSessionId === 'talk-1', '앞 일감의 대화로 전달');
			assert.equal((await hub.session(id)).issueKey, first);
			assert.equal((await core.getTaskEvents(second)).at(-1).summary, '표를 넣었습니다.', '하던 차례의 보고는 하던 일감에 남는다');
			await hub.reply(id, '색을 바꿨습니다.');
			const count = hub.agents.length;
			await core.sendMessage(id, `단추 색은 ${second} 문서에도 적어줘`, []);
			assert.deepEqual([hub.agents.length, hub.agent(id).options.providerSessionId], [count, 'talk-1'], '말만 했으면 지금 대화에서 한다');
			await hub.reply(id, '적었습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('이을 대화가 지워졌으면 빈 대화로 시작하고, 다른 세션의 메시지·답변·멈춘 일은 지금 대화를 이어 간다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const peer = await core.createSession({ kind: 'claude', name: '동료', cwd: hub.dir });
			const first = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'gone-1');
			await hub.reply(id, '고쳤습니다.');
			await hub.finish(first);
			// 끝난 일을 물어보는 다른 세션에는 그 일을 한 대화로 답한다
			await core.sendBetweenSessions(peer.id, id, '로그인은 어떻게 고쳤나요?');
			assert.deepEqual([hub.agent(id).options.providerSessionId, (await hub.session(id)).issueKey], ['gone-1', undefined]);
			await hub.reply(id, '토큰을 갱신했습니다.');
			const second = await hub.start(id, '결제 문서 정리', '결제 문서 정리', 'talk-2');
			assert.equal(hub.agent(id).options.providerSessionId, undefined, '사용자의 새 지시는 비우고 시작한다');
			await hub.reply(id, '질문: 어떤 순서로 정리할까요?\n1. 날짜순\n2. 이름순');
			const card = (await core.getHistory(id)).find(entry => entry.type === 'question');
			await core.answerQuestion(id, card.id, '1');
			assert.equal((await hub.session(id)).providerSessionId, 'talk-2');
			hub.agent(id).emit({ type: 'turn-end', ok: false, durationMs: 1, error: '연결 끊김' });
			await untilSettled(core, id);
			await core.resumeStalled();
			assert.equal((await hub.session(id)).providerSessionId, 'talk-2');
			await hub.reply(id, '정리했습니다.');
			await hub.finish(second);
			await core.sendMessage(id, `${first} 단추 색도 바꿔줘`, []);
			assert.equal(hub.agent(id).options.providerSessionId, undefined, '지워진 대화를 이으려다 실패하지 않는다');
			await hub.reply(id, '바꿨습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('관리창의 새 일은 새 세션이 받고, 직접 고른 세션이면 나누던 대화를 이어 가며, 일감 번호를 적으면 그 일감을 하던 대화로 돌아간다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.sendMessage(id, '안녕', []);
			hub.agent(id).emit({ type: 'init', providerSessionId: 'chat-1' });
			await hub.reply(id, '안녕하세요.');
			await core.dispatch('이번 주 일정 알려줘', id);
			assert.equal((await hub.session(id)).providerSessionId, 'chat-1', '직접 고른 세션은 나누던 대화를 이어 간다');
			await hub.reply(id, '일정입니다.');
			const fresh = await core.dispatch('이번 주 일정 다시 알려줘');
			assert.deepEqual([fresh.route, fresh.sessionId === id], ['new', false], '비슷한 일을 하던 쉬는 세션이 있어도 새 세션');
			await hub.reply(fresh.sessionId, '일정입니다.');

			const { id: worker } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const first = await hub.start(worker, '로그인 고치기', '로그인 오류 수정', 'talk-1');
			await keepConversation(hub.dir, 'talk-1');
			await hub.reply(worker, '고쳤습니다.');
			await hub.finish(first);
			const second = await hub.start(worker, '결제 문서 정리해줘', '결제 문서 정리', 'talk-2');
			await keepConversation(hub.dir, 'talk-2');
			await hub.reply(worker, '정리했습니다.');
			assert.equal((await core.planDispatch(`${first} 이어서 해줘`)).route, 'new', '끝나지 않은 다른 일감을 맡은 세션은 데려오지 않는다');
			await hub.finish(second);
			const back = await core.dispatch(`${first} 이어서 해줘`);
			assert.deepEqual([back.route, back.sessionId, (await hub.session(worker)).issueKey, hub.agent(worker).options.providerSessionId], ['continue', worker, first, 'talk-1']);
			await hub.reply(worker, '이어서 했습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('일감 번호로 고른 세션은 글에 다른 일감이 함께 적혀 있어도 그 일감의 대화를 잇는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const work = async (text, alias, talk) => {
				const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
				const key = await hub.start(id, text, alias, talk);
				await keepConversation(hub.dir, talk);
				await hub.reply(id, '했습니다.');
				await hub.finish(key);
				return { id, key };
			};
			const login = await work('로그인 고치기', '로그인 오류 수정', 'talk-1');
			const colors = await work('색 정하기', '색 규칙', 'talk-2');
			const agent = hub.agent(login.id);
			const held = await core.dispatch(`${login.key} 이어서 해줘. ${colors.key} 결과를 참고해`);
			assert.deepEqual([held.sessionId, (await hub.session(login.id)).issueKey, hub.agent(login.id) === agent, await hub.statusOf(colors.key)], [login.id, login.key, true, 'done'], '맡은 일감에 남아 하던 대화를 잇고, 참고한 일감은 다시 열지 않는다');
			await hub.reply(login.id, '했습니다.');
			await hub.finish(login.key);

			const next = await hub.start(login.id, '결제 문서 정리해줘', '결제 문서 정리', 'talk-3');
			await keepConversation(hub.dir, 'talk-3');
			await hub.reply(login.id, '정리했습니다.');
			await hub.finish(next);
			const back = await core.dispatch(`${colors.key} 결과를 참고해서 ${login.key} 이어서 해줘`);
			assert.deepEqual([back.sessionId, (await hub.session(login.id)).issueKey, hub.agent(login.id).options.providerSessionId], [login.id, login.key, 'talk-1'], '떠난 일감이면 그때의 대화로 돌아간다');
			await hub.reply(login.id, '했습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('검토 중인 일감 번호를 적은 지시는 세션을 만들기 전에 거절하고, 미리 보기에도 알린다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const key = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'talk-1');
			await hub.reply(id, '고쳤습니다.');
			await core.setTaskStatus(key, 'review');
			assert.match((await core.planDispatch(`${key} 이어서 해줘`)).reason, /검토 중이라 맡길 수 없음/);
			for (let i = 0; i < 2; i++) { await assert.rejects(core.dispatch(`${key} 이어서 해줘`), /검토 중입니다/); }
			assert.equal((await core.getSnapshot()).sessions.length, 1, '빈 세션이 남지 않는다');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('멈추면 하던 차례만 멈추고 줄 선 새 일은 이어서 하며, 비운 대화의 질문은 닫는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const first = await hub.start(id, '로그인 고치기', '로그인 오류 수정', 'talk-1');
			await hub.finish(first);
			await core.sendMessage(id, '결제 문서 정리해줘', []);
			const old = hub.agent(id);
			await core.interrupt(id);
			await until(() => hub.agent(id) !== old && hub.agent(id).sent[0]?.text === '결제 문서 정리해줘', '멈춘 뒤 새 일 전달');
			hub.work(id, '결제 문서 정리 중', '결제 문서 정리');
			const second = await until(async () => (await hub.session(id)).issueKey, '새 일감');
			await hub.reply(id, '질문: 표로 만들까요?\n1. 예\n2. 아니요');
			await hub.finish(second);
			await core.broadcast([id], '설정 화면 정리해줘');
			const card = (await core.getHistory(id)).find(entry => entry.type === 'question');
			assert.equal(card.answer, '(다른 일을 시작해 답하지 않았습니다)');
			assert.equal((await hub.session(id)).pendingQuestions, 0);
			await hub.reply(id, '정리했습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});

describe('세션 이름은 일감 이름', () => {

	test('이름 없이 알린 작업은 이름꼴로 다듬는다', () => {
		assert.deepEqual([
			'결제 화면 오류 원인 찾는 중', '앱 충돌 고치는 중.', '설정 화면 만드는 중…', '로그인 흐름 확인하는 중', '문서 정리 중', '토큰 만료 처리 고치기', '인력 집중', '하는 중',
		].map(titleFromTask), [
			'결제 화면 오류 원인 찾기', '앱 충돌 고치기', '설정 화면 만들기', '로그인 흐름 확인', '문서 정리', '토큰 만료 처리 고치기', '인력 집중', '하는 중',
		]);
	});

	test('일감이 생기면 그 이름이 되고, 완료될 때까지 바뀌지 않으며, 다음 일감에서 새 이름이 된다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const names = async key => [(await hub.session(id)).name, await hub.titleOf(key)];
			const first = await hub.start(id, '일감 상세 고치기', '일감 상세 검색');
			assert.deepEqual(await names(first), ['일감 상세 검색', '일감 상세 검색']);
			assert.equal((await core.getTaskEvents(first))[0].sessionName, '일감 상세 검색');
			hub.work(id, '리뷰 지적 고치는 중', '리뷰 지적 반영');
			await core.runtimes.get(id).taskQueue;
			await hub.reply(id, '고쳤습니다.');
			await core.sendMessage(id, '시험도 더해줘', []);
			hub.work(id, '시험 쓰는 중', '시험 추가');
			await hub.reply(id, '더했습니다.');
			await core.setTaskStatus(first, 'review');
			assert.deepEqual(await names(first), ['일감 상세 검색', '일감 상세 검색']);
			// 일감 이름을 바꾸면 세션 이름도 따라간다
			await core.recordTaskEvent({ issueKey: first, kind: 'note', summary: '이름 바꿈', title: '일감 상세 대화 검색' });
			await until(async () => (await hub.session(id)).name === '일감 상세 대화 검색', '바뀐 일감 이름을 따라감');
			await core.setTaskStatus(first, 'done');
			const second = await hub.start(id, '배포 문서 쓰기', '배포 문서 작성');
			assert.deepEqual([await names(second), await hub.titleOf(first)], [['배포 문서 작성', '배포 문서 작성'], '일감 상세 대화 검색']);
			await hub.reply(id, '썼습니다.');
			// 앞 일감으로 돌아가면 이름도 돌아간다
			await hub.finish(second);
			await core.sendMessage(id, `${first} 단추 자리도 봐줘`, []);
			assert.equal((await hub.session(id)).name, '일감 상세 대화 검색');
			await hub.reply(id, '봤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('이름을 정해 주기 전에는 알린 작업으로 지어 두고, 이름 없이 배정된 일감에도 이름을 붙인다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const key = await hub.start(id, '결제 오류 원인 찾기');
			assert.deepEqual([(await hub.session(id)).name, await hub.titleOf(key)], ['결제 오류 원인 찾기', '결제 오류 원인 찾기']);
			// 하는 일은 그대로인데 이름만 정해 주었다
			hub.work(id, '결제 오류 원인 찾기 하는 중', '결제 오류 수정');
			await until(async () => (await hub.session(id)).name === '결제 오류 수정', '정해 준 이름');
			assert.equal(await hub.titleOf(key), '결제 오류 수정');
			hub.work(id, '고치는 중', '다른 이름');
			await core.runtimes.get(id).taskQueue;
			assert.equal(await hub.titleOf(key), '결제 오류 수정', '한 번 정한 이름은 바꾸지 않는다');
			await hub.reply(id, '고쳤습니다.');

			const linked = await core.createSession({ kind: 'claude', cwd: hub.dir, issueKey: 'ens-7' });
			assert.equal((await hub.session(linked.id)).name, 'ENS-7 Claude');
			await core.sendMessage(linked.id, '차트 범례 고쳐줘', []);
			hub.work(linked.id, '범례 위치 확인 중', '차트 범례 수정');
			await until(async () => (await hub.session(linked.id)).name === 'ENS-7 차트 범례 수정', '일감 키를 앞에 붙인 이름');
			assert.equal(await hub.titleOf('ENS-7'), '차트 범례 수정');
			await hub.reply(linked.id, '고쳤습니다.');
			const other = await core.createSession({ kind: 'claude', cwd: hub.dir, issueKey: 'ENS-7' });
			assert.equal((await hub.session(other.id)).name, 'ENS-7 차트 범례 수정', '이름이 있는 일감을 받으면 바로 그 이름이다');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('사용자가 지은 이름은 일감 이름이 달라도 그대로 두고, 다시 켜면 일감 이름에 맞춘다', async () => {
		const hub = await open();
		let again;
		try {
			const { core } = hub;
			const mine = await core.createSession({ kind: 'claude', name: '내 실험', cwd: hub.dir });
			const key = await hub.start(mine.id, '캐시 실험', '캐시 실험');
			assert.deepEqual([(await hub.session(mine.id)).name, await hub.titleOf(key)], ['내 실험', '캐시 실험']);
			await hub.reply(mine.id, '했습니다.');
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await hub.start(id, '로그인 고치기', '로그인 오류 수정');
			await hub.reply(id, '고쳤습니다.');
			hub.record(id).name = '하위 단계 이름'; // 이름이 따로 바뀌던 예전 판에서 저장됐다
			await hub.close();
			again = await open(hub.dir);
			await until(async () => (await again.session(id)).name === '로그인 오류 수정', '일감 이름에 맞춤');
			assert.equal((await again.session(mine.id)).name, '내 실험');
		} finally {
			await (again ?? hub).close();
			await removeDir(hub.dir);
		}
	});
});
