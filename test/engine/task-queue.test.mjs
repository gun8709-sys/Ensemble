// 하던 차례 중에 시킨 다른 일은 보낸 순서대로, 덧붙인 말과 함께, 잃지 않고 넘긴다.
// 다른 세션과 도우미의 답은 물어볼 때 하던 일감의 대화로 돌아가서 받는다.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, delay, MockAgent, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { claudeProjectName } = await import(compiled('sessionHub/node/agentFolders.js'));
const { isConversationCommand } = await import(compiled('sessionHub/common/taskFlow.js'));

const projectFile = (cwd, conversation) => join(process.env.CLAUDE_CONFIG_DIR, 'projects', claudeProjectName(cwd), `${conversation}.jsonl`);

/** 다른 세션의 답과 도우미 결과는 머리말을 뗀 첫 줄만 본다. */
const brief = ([conversation, text]) => [conversation, text.replace(/^\[(세션 메시지|도우미 결과)\][^]*?\n\n/, '').split('\n')[0]];

// 시험마다 허브와 폴더가 따로라 함께 돌린다.
describe('줄 세운 지시', { concurrency: 4 }, () => {
	let home;
	let previous;

	before(async () => {
		const hub = await openHub();
		home = hub.dir;
		await hub.close();
		previous = process.env.CLAUDE_CONFIG_DIR;
		process.env.CLAUDE_CONFIG_DIR = join(home, 'claude-config');
	});

	after(async () => {
		if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; } else { process.env.CLAUDE_CONFIG_DIR = previous; }
		await removeDir(home);
	});

	async function open(dir) {
		const agents = [];
		/** 켜면 공급자 대화 번호를 아직 알려 주지 않는다. */
		const silent = { on: false };
		const pc = { cpu: 0.1, memory: 0.3, cores: 8, totalMemory: 16 * 1024 ** 3 };
		const hub = await openHub(dir, { limitCheckMs: 0, resources: async () => pc, agentFactory: options => {
			const agent = new MockAgent(options);
			const emit = agent.emit.bind(agent);
			agent.emit = event => { if (event.type !== 'init' || !silent.on) { emit(event); } };
			agents.push(agent);
			return agent;
		} });
		const { core } = hub;
		let count = 0;
		let peer;
		const agent = id => agents.findLast(item => item.options.sessionId === id);
		const issueOf = async id => (await core.getSnapshot()).sessions.find(item => item.id === id).issueKey;
		return {
			...hub, pc, silent, agent, issueOf,
			/** 받은 글과 그 대화 (처음 지시는 뺀다). */
			sent: id => agents.filter(item => item.options.sessionId === id).flatMap(item => item.sent.map(({ text }) => [item.options.providerSessionId, text])).slice(1),
			notices: async id => (await core.getHistory(id)).filter(entry => entry.type === 'notice').map(entry => entry.text),
			/** 하고 있는 차례에서 일감을 만든다. */
			born: async (id, name, conversation) => {
				agent(id).emit({ type: 'init', providerSessionId: conversation });
				await mkdir(dirname(projectFile(hub.dir, conversation)), { recursive: true });
				await writeFile(projectFile(hub.dir, conversation), '{}\n');
				agent(id).emit({ type: 'tool-start', id: `w${++count}`, name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: `${name} 하는 중`, alias: name } });
				const key = await until(() => issueOf(id), '일감');
				await until(async () => (await core.getTaskEvents(key)).length, '일감 기록');
				return key;
			},
			finish: async key => { await core.setTaskStatus(key, 'review'); await core.setTaskStatus(key, 'done'); },
			/** 차례를 끝내고 세션이 쉴 때까지 기다린다. */
			reply: async (id, text) => { await agent(id).reply(text); await untilSettled(core, id); },
			/** 하던 차례에서 다른 세션에 묻는다. 그 세션이 답하게 하는 함수를 준다. */
			ask: async id => {
				peer ??= await core.createSession({ kind: 'claude', name: '리뷰어', cwd: hub.dir });
				agent(id).emit({ type: 'tool-start', id: `ask${++count}`, name: 'mcp__session-chat__session_send', title: '보내기', rawInput: { to: '리뷰어', message: '봐 주세요' } });
				return text => core.sendBetweenSessions(peer.id, id, text);
			},
			/** 하던 차례에서 도우미에게 맡긴다. 도우미가 끝내게 하는 함수를 준다. */
			help: async id => {
				agent(id).emit({ type: 'tool-start', id: `help${++count}`, name: 'mcp__session-chat__request_helpers', title: '도우미 요청', rawInput: { tasks: [{ title: '표 만들기', instruction: '표를 만드세요.' }] } });
				const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === id), '도우미 생김');
				return async text => {
					await agent(helper.id).reply(text);
					await until(async () => !(await core.getSnapshot()).sessions.some(item => item.id === helper.id), '도우미 정리');
				};
			},
			/** 차례를 끝내고 줄 선 다음 것을 받을 때까지 기다린다. */
			next: async (id, text) => {
				const count = agents.filter(item => item.options.sessionId === id).flatMap(item => item.sent).length;
				await agent(id).reply(text);
				await until(() => agents.filter(item => item.options.sessionId === id).flatMap(item => item.sent).length > count, '다음 전달');
			},
			/** 에이전트 프로세스가 오류로 죽는다. */
			crash: async id => {
				agent(id).alive = false;
				agent(id).emit({ type: 'exit', error: 'CLI 오류' });
				await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === id).state === 'error', '오류 상태');
			},
		};
	}

	/** 끝난 일감(first)과 하고 있는 일감(second)이 있는 세션. */
	async function twoTasks(hub, kind) {
		const { core } = hub;
		const { id } = await core.createSession({ kind, cwd: hub.dir });
		await core.sendMessage(id, '로그인 고치기', []);
		const first = await hub.born(id, '로그인 수정', 'talk-1');
		await hub.reply(id, '고쳤습니다.');
		await hub.finish(first);
		await core.sendMessage(id, '결제 문서 정리해줘', []);
		const second = await hub.born(id, '결제 문서', 'talk-2');
		return { id, first, second };
	}

	for (const kind of ['claude', 'codex']) {
		test(`${kind}: 잇달아 시킨 말은 한 차례에 함께 넘겨, 앞 지시가 검토로 끝나도 덧붙인 말이 빈 대화로 가지 않는다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id } = await core.createSession({ kind, cwd: hub.dir });
				await core.sendMessage(id, '로그인 고치기', []);
				const first = await hub.born(id, '로그인 수정', 'talk-1');
				await hub.finish(first);
				await core.sendMessage(id, '결제 문서 정리해줘', []);
				await core.sendMessage(id, '표도 넣어줘', []);
				await hub.agent(id).reply('고쳤습니다.');
				await until(() => hub.sent(id).length, '새 일 전달');
				assert.deepEqual(hub.sent(id), [[undefined, '결제 문서 정리해줘\n\n표도 넣어줘']]);
				const second = await hub.born(id, '결제 문서', 'talk-2');
				await hub.agent(id).reply('정리했습니다.');
				await untilSettled(core, id);
				const total = async (word, issueKey) => (await core.searchConversations(word, { issueKey })).total;
				assert.deepEqual([await total('결제 문서 정리해줘', second), await total('표도', second), await total('표도', first)], [1, 1, 0], '시킨 글은 그 일감의 대화다');

				// 앞 일감을 줄 세운 뒤에 덧붙인 말은 하던 대화에 끼어들지 않는다
				await core.sendMessage(id, '제목도 바꿔줘', []);
				await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
				await core.sendMessage(id, '글자도 키워줘', []);
				await core.sendMessage(id, `${second} 쪽수도 넣어줘`, []);
				await hub.agent(id).reply('바꿨습니다.');
				await until(async () => await hub.issueOf(id) === first || hub.sent(id).length > 3, '다음 전달');
				if (kind === 'codex') { await until(() => hub.sent(id).length > 2, '앞 일감 전달'); }
				const at = hub.sent(id).findIndex(([, text]) => text.includes('단추 색'));
				assert.deepEqual(hub.sent(id)[at], ['talk-1', `${first} 단추 색 바꿔줘\n\n글자도 키워줘`]);
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});

		test(`${kind}: 줄 선 사이 그 일감이 검토로 가면 알린 뒤 하던 일감은 그대로 하고, 완료되면 넘긴다`, async () => {
			const hub = await open();
			let again;
			try {
				const { core } = hub;
				const { id, first, second } = await twoTasks(hub, kind);
				await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
				await core.sendMessage(id, '글자도 키워줘', []);
				await core.recordTaskEvent({ issueKey: first, kind: 'note', summary: '다시 열림', status: 'doing' });
				await core.setTaskStatus(first, 'review');
				await hub.reply(id, '정리했습니다.');
				const held = `${first} 일감이 검토 중이라 줄 서 있는 메시지 2개를 아직 넘기지 않았습니다. 완료로 옮기면 넘깁니다.`;
				await until(async () => (await hub.notices(id)).at(-1) === held, '아직 넘기지 않았다고 알림');
				assert.equal(await hub.issueOf(id), second);
				await core.sendMessage(id, '표도 넣어줘', []);
				await core.sendMessage(id, '제목도 바꿔줘', []);
				await hub.agent(id).reply('넣었습니다.');
				await until(() => hub.sent(id).at(-1)[1] === '제목도 바꿔줘', '하던 일감에 덧붙인 말은 기다리지 않는다');
				if (kind === 'codex') { await hub.agent(id).reply('바꿨습니다.'); }
				await untilSettled(core, id);
				assert.equal(hub.sent(id).length, 3);
				await hub.close();
				again = await open(hub.dir);
				await again.core.setTaskStatus(first, 'done');
				assert.deepEqual([again.agent(id).options.providerSessionId, again.agent(id).sent.map(item => item.text)], ['talk-1', [`${first} 단추 색 바꿔줘\n\n글자도 키워줘`]], '다시 켠 뒤에도 남아 있다');
				await again.reply(id, '바꿨습니다.');
			} finally {
				await (again ?? hub).close();
				await removeDir(hub.dir);
			}
		});

		test(`${kind}: 다른 세션의 답은 물어볼 때 하던 일감의 대화로 돌아가서 받는다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id, first, second } = await twoTasks(hub, kind);
				const answer = await hub.ask(id);
				await hub.reply(id, '리뷰를 부탁했습니다.');
				const received = () => hub.sent(id).filter(([, text]) => text.startsWith('[세션 메시지]')).map(brief);
				// 답을 기다리는 사이 앞 일감을 시켰다. 하던 차례가 끝난 뒤에 돌아간다.
				await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
				await answer('지적 2건');
				assert.deepEqual([await hub.issueOf(id), received()], [first, []]);
				await hub.next(id, '바꿨습니다.');
				assert.deepEqual([await hub.issueOf(id), received()], [second, [['talk-2', '지적 2건']]]);
				assert.ok(!(await hub.notices(id)).some(text => text.includes('답이 왔습니다')), '곧 넘길 답은 왔다고 따로 알리지 않는다');
				assert.equal((await hub.notices(id)).at(-1), `"리뷰어" 세션의 답을 받으려고 ${second} 일감을 하던 대화로 돌아왔습니다. 앞 일감을 이어서 하려면 메시지에 일감 번호(${first})를 적으세요.`);
				await hub.reply(id, '고쳤습니다.');
				// 앞 일감이 검토로 갔으면 그 검토가 끝난 뒤에 돌아간다
				await core.sendMessage(id, `${first} 글자도 키워줘`, []);
				await hub.reply(id, '키웠습니다.');
				await core.setTaskStatus(first, 'review');
				await answer('지적 1건 더');
				await until(async () => (await hub.notices(id)).at(-1) === `${first} 일감이 검토 중이라 줄 서 있는 메시지 1개를 아직 넘기지 않았습니다. 완료로 옮기면 넘깁니다.`, '알림');
				await core.setTaskStatus(first, 'done');
				assert.deepEqual([await hub.issueOf(id), received().at(-1)], [second, ['talk-2', '지적 1건 더']]);
				await hub.reply(id, '마저 고쳤습니다.');
				// 물어본 일감이 끝났으면 지금 대화로 받는다
				await hub.finish(second);
				await core.sendMessage(id, `${first} 여백도 줄여줘`, []);
				await hub.reply(id, '줄였습니다.');
				await answer('늦은 답');
				assert.deepEqual([await hub.issueOf(id), received().at(-1)], [first, ['talk-1', '늦은 답']]);
				await hub.reply(id, '확인했습니다.');
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});

		for (const [way, name] of [['ask', '리뷰'], ['help', '도우미 결과']]) {
			test(`${kind}: ${name}가 먼저 줄을 서도 사용자가 시킨 말을 먼저 넘긴다`, async () => {
				const hub = await open();
				try {
					const { core } = hub;
					const { id, first, second } = await twoTasks(hub, kind);
					const answer = await hub[way](id);
					await hub.reply(id, '맡기고 기다립니다.');
					await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
					await answer('답입니다.');
					// 하던 일감에 이어서 한 말 (Claude 는 하던 차례에 바로 넣는다)
					await core.sendMessage(id, '글자도 키워줘', []);
					if (kind === 'codex') { await hub.next(id, '바꿨습니다.'); }
					// 끝난 일감을 마무리하는 중에 새로 시킨 일
					await hub.finish(first);
					await core.sendMessage(id, '설정 화면 정리해줘', []);
					await hub.next(id, '키웠습니다.');
					const third = await hub.born(id, '설정 화면', 'talk-3');
					await hub.next(id, '정리했습니다.');
					assert.deepEqual(hub.sent(id).slice(1).map(brief), [
						['talk-1', `${first} 단추 색 바꿔줘`], ['talk-1', '글자도 키워줘'], [undefined, '설정 화면 정리해줘'], ['talk-2', '답입니다.'],
					]);
					assert.equal(await hub.issueOf(id), second);
					assert.ok((await hub.notices(id)).at(-1).endsWith(`메시지에 일감 번호(${third})를 적으세요.`));
					await hub.reply(id, '고쳤습니다.');
				} finally {
					await hub.close();
					await removeDir(hub.dir);
				}
			});

			test(`${kind}: 지금 일감에 남은 일이 있으면 떠나지 않고, 그 뒤에 돌아가서 ${name}를 받는다`, async () => {
				const hub = await open();
				try {
					const { core } = hub;
					const { id, first, second } = await twoTasks(hub, kind);
					const last = async () => [await hub.issueOf(id), ...brief(hub.sent(id).at(-1))];
					const leave = async () => {
						const answer = await hub[way](id);
						await hub.reply(id, '맡기고 기다립니다.');
						await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
						return answer;
					};
					const fail = error => () => hub.agent(id).emit({ type: 'turn-end', ok: false, durationMs: 5, error });
					const wake = async () => { assert.equal((await core.resumeStalled()).resumed.length, 1); };
					for (const [stop, goOn] of [
						[fail("You've hit your 5-hour limit · resets 3:40am (Asia/Seoul)"), wake],
						[fail('API 오류'), wake],
						[() => hub.agent(id).reply('질문: 어떤 색으로 할까요?\n1. 파랑\n2. 초록'), async () => { await core.answerQuestion(id, (await core.getPendingQuestions())[0].entry.id, '1'); }],
					]) {
						const answer = await leave();
						await stop();
						await untilSettled(core, id);
						const before = await last();
						await answer('답입니다.');
						assert.deepEqual([before, await last()], [[first, 'talk-1', `${first} 단추 색 바꿔줘`], before]);
						if (way === 'ask') { assert.equal((await hub.notices(id)).at(-1), `"리뷰어" 세션의 답이 왔습니다. ${second} 일감의 답이라, 지금 일감에 남은 질문이나 멈춘 일이 끝난 뒤에 넘깁니다.`); }
						await goOn();
						const again = await last();
						assert.deepEqual(again.slice(0, 2), [first, 'talk-1']);
						// 답이 줄을 선 채로 또 멈춰도 마찬가지다
						await stop();
						await untilSettled(core, id);
						assert.deepEqual(await last(), again);
						await goOn();
						await hub.next(id, '바꿨습니다.');
						assert.deepEqual(await last(), [second, 'talk-2', '답입니다.']);
					}
					// 오류로 죽은 사이 답이 와도, 줄 선 지시까지 깨울 때까지 그대로 둔다
					let answer = await leave();
					await core.sendMessage(id, `${second} 쪽수도 넣어줘`, []);
					await hub.crash(id);
					await answer('답입니다.');
					assert.deepEqual(await last(), [first, 'talk-1', `${first} 단추 색 바꿔줘`]);
					await wake();
					await hub.next(id, '바꿨습니다.');
					assert.deepEqual(await last(), [second, 'talk-2', `${second} 쪽수도 넣어줘`]);
					await hub.next(id, '넣었습니다.');
					assert.deepEqual(await last(), [second, 'talk-2', '답입니다.']);
					// 사용자가 멈추면 남은 일이 없으므로 바로 받는다
					answer = await leave();
					await answer('답입니다.');
					await core.interrupt(id);
					await until(() => brief(hub.sent(id).at(-1))[1] === '답입니다.', '답 전달');
					assert.deepEqual(await last(), [second, 'talk-2', '답입니다.']);
					await hub.reply(id, '고쳤습니다.');
				} finally {
					await hub.close();
					await removeDir(hub.dir);
				}
			});
		}

		test(`${kind}: 줄 선 답은 그 뒤에 같은 세션에 또 물어도 처음 물어본 일감의 것이다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id, first, second } = await twoTasks(hub, kind);
				const answer = await hub.ask(id);
				await hub.reply(id, '리뷰를 부탁했습니다.');
				await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
				await answer('결제 문서 답');
				await hub.ask(id);
				await hub.next(id, '이것도 부탁했습니다.');
				assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '결제 문서 답']]);
				await hub.reply(id, '고쳤습니다.');
				await answer('단추 답');
				assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [first, ['talk-1', '단추 답']]);
				await hub.reply(id, '고쳤습니다.');
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});

		test(`${kind}: 떠난 일감의 답이 먼저 줄을 서도 멈춘 일감의 도우미 결과는 바로 넘기고, 그 일감을 지우면 남은 답을 스스로 넘긴다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id, first, second } = await twoTasks(hub, kind);
				const answer = await hub.ask(id);
				await hub.reply(id, '리뷰를 부탁했습니다.');
				await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
				const helped = await hub.help(id);
				const fail = async () => {
					hub.agent(id).emit({ type: 'turn-end', ok: false, durationMs: 5, error: 'API 오류' });
					await untilSettled(core, id);
				};
				await fail();
				await answer('답입니다.');
				await helped('표를 만들었습니다.');
				await until(() => brief(hub.sent(id).at(-1))[1] !== `${first} 단추 색 바꿔줘`, '도우미 결과 전달');
				assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [first, ['talk-1', '표를 만들었습니다.']]);
				await fail();
				await core.deleteTask(first);
				core.retryHelperResults(); // 1분마다 스스로 한다
				await until(() => brief(hub.sent(id).at(-1))[1] !== '표를 만들었습니다.', '답 전달');
				assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '답입니다.']]);
				await hub.reply(id, '고쳤습니다.');
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});

		test(`${kind}: 끝난 일감에서 압축해도 대화를 비우지 않고, 그다음 새 일은 빈 대화로 시작한다`, async () => {
			const hub = await open();
			try {
				const { core } = hub;
				const { id } = await core.createSession({ kind, cwd: hub.dir });
				await core.sendMessage(id, '로그인 고치기', []);
				const first = await hub.born(id, '로그인 수정', 'talk-1');
				await hub.agent(id).reply('고쳤습니다.');
				await untilSettled(core, id);
				await hub.finish(first);
				await core.sendMessage(id, '/compact', []);
				assert.deepEqual(hub.sent(id), [['talk-1', '/compact']]);
				await hub.agent(id).reply('요약했습니다.');
				await untilSettled(core, id);
				assert.equal((await core.getTasks()).find(item => item.issueKey === first).status, 'done', '끝난 일감이 다시 열리지 않는다');
				await core.sendMessage(id, '결제 문서 정리해줘', []);
				assert.deepEqual(hub.sent(id)[1], [undefined, '결제 문서 정리해줘']);
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});
	}

	test('새 대화의 번호가 오기 전에 꺼지면, 다시 켰을 때 넘긴 지시를 그대로 다시 넘긴다', async () => {
		const hub = await open();
		let again;
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.sendMessage(id, '로그인 고치기', []);
			const first = await hub.born(id, '로그인 수정', 'talk-1');
			await hub.finish(first);
			await core.sendMessage(id, '결제 문서 정리해줘', []);
			await core.sendMessage(id, '표도 넣어줘', []);
			hub.silent.on = true;
			await hub.agent(id).reply('고쳤습니다.');
			await until(() => hub.sent(id).length === 1, '새 일 전달');
			await hub.close();
			again = await open(hub.dir);
			await until(() => again.agent(id)?.sent.length, '이어 하기');
			const [{ text }] = again.agent(id).sent;
			assert.ok(text.endsWith('받은 지시:\n결제 문서 정리해줘\n\n표도 넣어줘'), text);
			await again.agent(id).reply('정리했습니다.');
			await untilSettled(again.core, id);
			assert.equal(again.agent(id).sent.length, 1, '같은 지시를 두 번 넘기지 않는다');
		} finally {
			await (again ?? hub).close();
			await removeDir(hub.dir);
		}
	});

	test('도우미의 결과는 맡길 때 하던 일감의 대화로 돌아가서 받는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id, first, second } = await twoTasks(hub, 'claude');
			const answer = await hub.help(id);
			await hub.reply(id, '도우미에게 맡겼습니다.');
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			await answer('표를 만들었습니다.');
			assert.deepEqual([await hub.issueOf(id), hub.sent(id).at(-1)], [first, ['talk-1', `${first} 단추 색 바꿔줘`]]);
			// 일감 기록이 늦어도 하던 일의 보고는 그 일감에 남는다
			const append = core.journal.append.bind(core.journal);
			core.journal.append = async event => { await delay(100); return append(event); };
			hub.agent(id).emit({ type: 'tool-start', id: 'step', name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: '단추 색 바꾸는 중' } });
			await hub.next(id, '단추 색을 바꿨습니다.');
			core.journal.append = append;
			assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '표를 만들었습니다.']]);
			assert.equal((await hub.notices(id)).at(-1), `도우미 결과를 받으려고 ${second} 일감을 하던 대화로 돌아왔습니다. 앞 일감을 이어서 하려면 메시지에 일감 번호(${first})를 적으세요.`);
			await hub.reply(id, '표를 넣었습니다.');
			await core.runtimes.get(id).taskQueue;
			const reports = async key => (await core.getTaskEvents(key)).filter(event => event.kind === 'report').map(event => event.summary);
			assert.deepEqual([await reports(first), (await reports(second)).at(-1)], [['고쳤습니다.', '단추 색을 바꿨습니다.'], '표를 넣었습니다.']);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('떠난 일감의 도우미를 기다려도 끝낸 일감은 검토로 넘어가고, 자원을 기다리다 뜬 도우미의 결과도 떠난 일감의 대화로 받는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id, first, second } = await twoTasks(hub, 'claude');
			hub.pc.cpu = 1;
			const queued = hub.help(id);
			await until(async () => (await hub.notices(id)).at(-1)?.includes('1개는 줄 세웠습니다'), '도우미가 자원을 기다림');
			await hub.reply(id, '도우미를 기다립니다.');
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			hub.pc.cpu = 0.1;
			assert.equal(await core.pumpHelperQueue(), 1);
			const answer = await queued;
			hub.agent(id).emit({ type: 'tool-start', id: 'done', name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: '단추 색 바꾸기', steps: [{ text: '색 바꾸기', status: 'done' }] } });
			await hub.reply(id, '단추 색을 바꿨습니다.');
			const status = async key => (await core.getTasks()).find(item => item.issueKey === key).status;
			await until(async () => await status(first) === 'review', '검토로 넘어감');
			await answer('표를 만들었습니다.');
			assert.deepEqual([await hub.issueOf(id), hub.sent(id).at(-1)[0], await status(second)], [first, 'talk-1', 'doing']);
			await core.setTaskStatus(first, 'done');
			assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '표를 만들었습니다.']]);
			await hub.reply(id, '표를 넣었습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('하던 차례가 오류로 죽어 줄이 멈추면, 깨우거나 말을 걸 때 보낸 차례대로 넘긴다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id, first, second } = await twoTasks(hub, 'claude');
			const stalled = async () => (await core.getSnapshot()).sessions.find(item => item.id === id).stalled;
			// 하던 일감이 끝나지 않았으면 그 일부터 이어서 하고, 줄 선 일은 그다음이다
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			await hub.crash(id);
			await core.sendMessage(id, '다시 해봐', []);
			assert.deepEqual(hub.sent(id).at(-1), ['talk-2', '다시 해봐']);
			await hub.agent(id).reply('정리했습니다.');
			await until(() => hub.sent(id).at(-1)[0] === 'talk-1', '줄 선 일 전달');
			await hub.reply(id, '바꿨습니다.');
			// 하던 일감이 끝났으면 새로 하는 말은 줄 선 일에 덧붙인 말이다
			await core.sendMessage(id, `${second} 표도 넣어줘`, []);
			await hub.finish(second);
			await core.sendMessage(id, '배포 문서 써줘', []);
			await hub.crash(id);
			await core.sendMessage(id, '짧게 써줘', []);
			assert.deepEqual(hub.sent(id).at(-1), [undefined, '배포 문서 써줘\n\n짧게 써줘']);
			const third = await hub.born(id, '배포 문서', 'talk-3');
			await hub.finish(third);
			await core.sendMessage(id, '설정 화면 고쳐줘', []);
			await hub.crash(id);
			assert.equal(await stalled(), true);
			assert.equal((await core.resumeStalled()).resumed.length, 1);
			assert.deepEqual(hub.sent(id).at(-1), [undefined, '설정 화면 고쳐줘']);
			await hub.reply(id, '고쳤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('물어본 세션이 도우미에게 시켜 그 도우미가 답해도, 물어본 일감의 대화로 돌아가서 받는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id, first, second } = await twoTasks(hub, 'claude');
			await hub.ask(id);
			await hub.reply(id, '리뷰를 부탁했습니다.');
			const reviewer = (await core.getSnapshot()).sessions.find(item => item.name === '리뷰어').id;
			await core.sendMessage(reviewer, '리뷰 요청이 왔습니다.', []);
			await hub.help(reviewer);
			const helper = (await core.getSnapshot()).sessions.find(item => item.helperOf === reviewer);
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			await hub.reply(id, '바꿨습니다.');
			await core.sendBetweenSessions(helper.id, id, '지적 2건');
			assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '지적 2건']]);
			assert.ok((await hub.notices(id)).at(-1).startsWith(`"${helper.name}" 세션의 답을 받으려고 ${second} 일감을 하던 대화로 돌아왔습니다.`));
			await hub.reply(id, '고쳤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('codex: 하는 중에 온 답은 다른 일감 지시가 먼저 줄 서 있어도, 온 때의 일감으로 돌아가서 받는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id, first, second } = await twoTasks(hub, 'codex');
			const answer = await hub.ask(id);
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			await answer('답입니다.');
			await hub.next(id, '리뷰를 부탁했습니다.');
			assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [first, ['talk-1', `${first} 단추 색 바꿔줘`]]);
			await hub.next(id, '바꿨습니다.');
			assert.deepEqual([await hub.issueOf(id), brief(hub.sent(id).at(-1))], [second, ['talk-2', '답입니다.']]);
			assert.ok((await hub.notices(id)).at(-1).startsWith(`다른 세션의 글을 받으려고 ${second} 일감을 하던 대화로 돌아왔습니다.`));
			await hub.reply(id, '고쳤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('codex: 하는 중에 온 글이 끝난 일감의 답이면, 줄 선 사이 그 일감이 다시 열렸을 때 그 일감의 대화로 받는다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'codex', cwd: hub.dir });
			await core.sendMessage(id, '로그인 고치기', []);
			const first = await hub.born(id, '로그인 수정', 'talk-1');
			const answer = await hub.ask(id);
			await hub.reply(id, '고쳤습니다.');
			await hub.finish(first);
			await core.sendMessage(id, '결제 문서 정리해줘', []);
			await hub.born(id, '결제 문서', 'talk-2');
			await core.sendMessage(id, `${first} 단추 색 바꿔줘`, []);
			await answer('답입니다.');
			await hub.next(id, '정리했습니다.');
			await hub.next(id, '바꿨습니다.');
			assert.deepEqual(hub.sent(id).map(brief).slice(-2), [['talk-1', `${first} 단추 색 바꿔줘`], ['talk-1', '답입니다.']]);
			assert.equal(await hub.issueOf(id), first);
			await hub.reply(id, '고쳤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('codex: 완료로 옮긴 뒤 남은 줄을 하는 동안 보낸 말도 같은 대화로 간다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'codex', cwd: hub.dir });
			await core.sendMessage(id, '로그인 고치기', []);
			const first = await hub.born(id, '로그인 수정', 'talk-1');
			await core.sendMessage(id, '문구도 바꿔줘', []);
			await hub.finish(first);
			await hub.agent(id).reply('고쳤습니다.');
			await until(() => hub.sent(id).length === 1, '남은 줄 전달');
			await core.sendMessage(id, '글자도 키워줘', []);
			await hub.agent(id).reply('바꿨습니다.');
			await until(() => hub.sent(id).length === 2, '다음 전달');
			assert.deepEqual(hub.sent(id), [['talk-1', '문구도 바꿔줘'], ['talk-1', '글자도 키워줘']]);
			await hub.reply(id, '키웠습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('슬래시 명령은 덧붙인 말과 묶지 않고, 대화를 다루는 명령은 줄 뒤에 세우지 않는다', async () => {
		assert.deepEqual(['/compact', ' /compact 결제만 남겨', '/context', '/cost', '/usage', '/compact-all', '/code-review', '압축은 /compact'].map(isConversationCommand), [true, true, true, true, true, false, false, false]);
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.sendMessage(id, '로그인 고치기', []);
			await hub.finish(await hub.born(id, '로그인 수정', 'talk-1'));
			for (const text of ['결제 문서 정리해줘', '/code-review', '표도 넣어줘', '/compact']) { await core.sendMessage(id, text, []); }
			assert.deepEqual(hub.sent(id), [[undefined, '/compact']], '하던 대화를 압축한다');
			for (const count of [2, 3, 4]) {
				await hub.agent(id).reply('했습니다.');
				await until(() => hub.sent(id).length === count, '다음 전달');
			}
			assert.deepEqual(hub.sent(id).slice(1).map(([, text]) => text), ['결제 문서 정리해줘', '/code-review', '표도 넣어줘']);
			await hub.reply(id, '넣었습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('쉬던 세션을 주제 폴더로 옮겨 맡겨도, 적힌 일감을 하던 대화를 이어 간다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const mobile = join(hub.dir, 'mobile');
			await mkdir(mobile);
			const { id } = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const peer = await core.createSession({ kind: 'claude', name: '동료', cwd: hub.dir });
			await core.sendMessage(id, '로그인 고치기', []);
			const first = await hub.born(id, '로그인 수정', 'talk-1');
			await hub.reply(id, '고쳤습니다.');
			await hub.finish(first);
			await core.sendBetweenSessions(peer.id, id, '어떻게 고쳤나요?'); // 끝난 일감에서는 떠나지만 대화는 그대로다
			await hub.reply(id, '토큰을 갱신했습니다.');
			await core.setFolderSettings({ rules: [{ topic: '휴대폰', folder: mobile }] });
			const old = Date.now() - 7 * 3600_000;
			Object.assign(core.runtimes.get(id).record, { lastActivityAt: old, work: { instructionAt: old } });
			const result = await core.dispatch(`휴대폰에서도 ${first} 처럼 고쳐줘`);
			assert.deepEqual([result.route, result.sessionId, hub.agent(id).options.cwd, hub.agent(id).options.providerSessionId], ['idle', id, mobile, 'talk-1']);
			assert.ok(existsSync(projectFile(mobile, 'talk-1')), '새 폴더에서 이을 수 있게 대화를 복사한다');
			await hub.reply(id, '고쳤습니다.');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});
