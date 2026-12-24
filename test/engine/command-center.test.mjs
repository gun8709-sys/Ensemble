// 관리창: 세션별 "지금 하는 일"(도구 호출이 아니라 작업 단위), 보고 모음, 모든 세션의 질문함, 여러 세션에 한꺼번에 지시.
// 휴대폰 관리 화면이 쓰는 /api/overview, /api/reports, /api/broadcast 도 함께 확인한다.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

/** 1×1 PNG */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const work = await import(compiled('sessionHub/common/sessionWork.js'));

const sessionOf = async (core, id) => (await core.getSnapshot()).sessions.find(session => session.id === id);

describe('지금 하는 일 정리', () => {

	test('work_status 도구 이름은 Claude·Codex 어느 쪽 형식이든 알아본다', () => {
		assert.deepEqual(
			['mcp__session-chat__work_status', 'session-chat.work_status', 'work_status', 'mcp__x__work_status_old', 'Bash'].map(work.isWorkStatusTool),
			[true, true, true, false, false],
		);
	});

	test('work_status 입력: 한 줄로 줄이고 모르는 상태는 대기로 본다', () => {
		assert.deepEqual(work.parseWorkStatus({ task: '  로그인 화면\n오류 고치기 ', steps: [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }, { text: '시험', status: '이상함' }, { text: '' }] }), {
			task: '로그인 화면 오류 고치기',
			steps: [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }, { text: '시험', status: 'pending' }],
		});
		assert.equal(work.parseWorkStatus({ task: '   ' }), undefined);
		assert.equal(work.parseWorkStatus('작업'), undefined);
	});

	test('TodoWrite 와 Codex 할 일 목록을 단계로 바꾼다', () => {
		assert.deepEqual(work.parseTodoWrite({
			todos: [
				{ content: '구조 파악', status: 'completed', activeForm: '구조 파악하는 중' },
				{ content: '화면 만들기', status: 'in_progress', activeForm: '화면 만드는 중' },
				{ content: '시험', status: 'pending', activeForm: '시험하는 중' },
			],
		}), {
			task: '화면 만드는 중',
			steps: [{ text: '구조 파악', status: 'done' }, { text: '화면 만들기', status: 'active' }, { text: '시험', status: 'pending' }],
		});
		assert.deepEqual(work.parseCodexTodos([{ text: '읽기', completed: true }, { text: '쓰기', completed: false }, { text: '확인', completed: false }]), [
			{ text: '읽기', status: 'done' }, { text: '쓰기', status: 'active' }, { text: '확인', status: 'pending' },
		]);
	});

	test('단계가 아주 많아도 남은 단계를 버리지 않는다: 넘는 뒤쪽은 한 단계로 묶는다', () => {
		const steps = (count, done) => Array.from({ length: count }, (_, index) => ({ text: `단계 ${index + 1}`, status: index < done ? 'done' : 'pending' }));
		const read = list => work.parseWorkStatus({ task: '긴 일', steps: list }).steps;
		assert.deepEqual(read(steps(30, 20)), steps(30, 20), '스무 단계를 넘어도 그대로 둔다');
		assert.equal(read(steps(100, 0)).length, 100);
		for (const [done, last] of [[99, 'pending'], [149, 'pending'], [150, 'done']]) {
			const folded = read(steps(150, done));
			assert.deepEqual([folded.length, folded.at(-1)], [100, { text: '그 밖의 단계 51개', status: last }]);
		}
		assert.equal(read([...steps(120, 110), { text: '하는 중', status: 'active' }]).at(-1).status, 'active');
		for (const [done, last] of [[129, 'pending'], [130, 'done']]) {
			const todos = work.parseTodoWrite({ todos: steps(130, done).map(step => ({ content: step.text, status: step.status === 'done' ? 'completed' : 'pending' })) }).steps;
			assert.deepEqual([todos.length, todos.at(-1)], [100, { text: '그 밖의 단계 31개', status: last }]);
		}
		const codex = work.parseCodexTodos(steps(130, 0).map((step, index) => ({ text: step.text, completed: index < 110 })));
		assert.deepEqual([codex.length, codex.at(-1).status], [100, 'active']);
	});

	test('지시는 한 줄로 줄이고 슬래시 명령은 지시로 보지 않는다', () => {
		assert.equal(work.instructionSummary('빌드를\n\n고쳐 주세요'), '빌드를 고쳐 주세요');
		assert.equal(work.instructionSummary('/compact'), undefined);
		assert.equal(work.instructionSummary('가'.repeat(300)).length, 160);
	});

	test('보이는 순서: 알린 작업 → 할 일 목록 → 받은 지시. 지시보다 오래된 것은 지난 작업이라 숨긴다', () => {
		assert.deepEqual(work.describeWork(undefined), { title: '', source: 'none', steps: [], done: 0, note: undefined, report: undefined, reportAt: undefined, reportOk: undefined, reportId: undefined });

		const reported = work.describeWork({
			instruction: '로그인 고쳐 줘', instructionAt: 100,
			task: '세션 만료 처리 고치기', taskAt: 110, steps: [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }],
			note: '토큰 갱신 순서가 틀렸습니다', noteAt: 120,
			report: '지난 작업 보고', reportAt: 50, reportOk: true,
		});
		assert.deepEqual(reported, {
			title: '세션 만료 처리 고치기', source: 'reported', instruction: '로그인 고쳐 줘',
			steps: [{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }], done: 1,
			note: '토큰 갱신 순서가 틀렸습니다', report: undefined, reportAt: undefined, reportOk: undefined, reportId: undefined,
		});

		// 할 일 목록만 있으면 진행 중인 단계가 지금 하는 일이다.
		assert.equal(work.describeWork({ instruction: '지시', instructionAt: 100, steps: [{ text: '읽기', status: 'done' }, { text: '쓰기', status: 'active' }], taskAt: 101 }).title, '쓰기');

		// 새 지시를 받으면 그 전에 알린 작업·단계는 보이지 않는다.
		const stale = work.describeWork({ instruction: '새 지시', instructionAt: 200, task: '지난 일', taskAt: 150, steps: [{ text: '지난 단계', status: 'active' }] });
		assert.deepEqual([stale.title, stale.source, stale.steps.length], ['새 지시', 'instruction', 0]);

		// 지시 뒤의 보고는 보인다.
		const finished = work.describeWork({ instruction: '지시', instructionAt: 100, report: '다 했습니다', reportAt: 130, reportOk: true });
		assert.deepEqual([finished.title, finished.report, finished.reportOk], ['지시', '다 했습니다', true]);
	});
});

describe('관리창: 작업 기록과 보고', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('지시 → 에이전트가 알린 작업과 단계 → 차례를 마치면 보고', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '로그인 담당' });
		await core.sendMessage(session.id, '로그인 화면의\n세션 만료 오류를 고쳐 주세요', []);
		assert.deepEqual(work.describeWork((await sessionOf(core, session.id)).work).title, '로그인 화면의 세션 만료 오류를 고쳐 주세요');

		const agent = hub.agentFor(session.id);
		agent.emit({
			type: 'tool-start', id: 't1', name: 'mcp__session-chat__work_status', title: '지금 하는 일: 세션 만료 처리 고치기',
			rawInput: { task: '세션 만료 처리 고치기', steps: [{ text: '원인 찾기', status: 'done' }, { text: '토큰 갱신 고치기', status: 'active' }, { text: '시험', status: 'pending' }] },
		});
		// 그 뒤의 도구 호출은 지금 하는 일을 바꾸지 않는다.
		agent.emit({ type: 'tool-start', id: 't2', name: 'Bash', title: 'npm test', rawInput: { command: 'npm test' } });
		const busy = await until(async () => {
			const view = work.describeWork((await sessionOf(core, session.id)).work);
			return view.source === 'reported' ? view : undefined;
		}, '알린 작업이 보임');
		assert.deepEqual([busy.title, busy.done, busy.steps.length, busy.instruction], ['세션 만료 처리 고치기', 1, 3, '로그인 화면의 세션 만료 오류를 고쳐 주세요']);

		// 남은 단계가 있는 채로 차례를 끝내면 중간 말이라 관리창에 올리지 않는다.
		await agent.reply('원인을 찾아 고치는 중입니다.');
		await untilSettled(core, session.id);
		assert.deepEqual(await core.getReports(), []);
		assert.deepEqual([(await sessionOf(core, session.id)).work.reportQuiet, (await core.getReports(1, true))[0].text], [true, '원인을 찾아 고치는 중입니다.']);

		await core.sendMessage(session.id, '이어서 끝내 주세요', []);
		agent.emit({
			type: 'tool-start', id: 't3', name: 'mcp__session-chat__work_status', title: '마무리',
			rawInput: { task: '세션 만료 처리 고치기', steps: [{ text: '원인 찾기', status: 'done' }, { text: '토큰 갱신 고치기', status: 'done' }, { text: '시험', status: 'done' }] },
		});
		await agent.reply('토큰 갱신 순서를 고쳤고 시험이 통과했습니다.');
		await untilSettled(core, session.id);
		const done = work.describeWork((await sessionOf(core, session.id)).work);
		assert.deepEqual([done.report, done.reportOk], ['토큰 갱신 순서를 고쳤고 시험이 통과했습니다.', true]);
		const [latest] = await core.getReports(1);
		assert.deepEqual([latest.kind, latest.sessionId, latest.sessionName, latest.text], ['done', session.id, '로그인 담당', '토큰 갱신 순서를 고쳤고 시험이 통과했습니다.']);

		// 단계를 다 끝냈으므로 일감은 검토로 넘어간다. 완료로 옮긴 뒤 다음 지시를 받으면 지난 작업과 보고는 지난 것이 된다.
		await core.setTaskStatus(latest.issueKey, 'done');
		await core.sendMessage(session.id, '이번엔 회원가입 화면', []);
		const next = work.describeWork((await sessionOf(core, session.id)).work);
		assert.deepEqual([next.title, next.source, next.steps.length, next.report], ['이번엔 회원가입 화면', 'instruction', 0, undefined]);
		// 새 일감은 빈 대화에서 시작하므로 프로세스도 새로 뜬다.
		assert.notEqual(hub.agentFor(session.id), agent);
		await hub.agentFor(session.id).reply('확인했습니다.');
		await untilSettled(core, session.id);
	});

	test('TodoWrite 도 단계로 보이고, 중단하면 실패 보고가 남는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '할 일 목록' });
		await core.sendMessage(session.id, '문서를 정리해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.emit({
			type: 'tool-start', id: 't1', name: 'TodoWrite', title: '할 일 3개',
			rawInput: { todos: [{ content: '목차 정하기', status: 'completed', activeForm: '목차 정하는 중' }, { content: '본문 쓰기', status: 'in_progress', activeForm: '본문 쓰는 중' }, { content: '검토', status: 'pending', activeForm: '검토하는 중' }] },
		});
		const view = await until(async () => {
			const value = work.describeWork((await sessionOf(core, session.id)).work);
			return value.steps.length ? value : undefined;
		}, '할 일 목록이 보임');
		assert.deepEqual([view.title, view.done], ['본문 쓰는 중', 1]);

		await core.interrupt(session.id);
		await untilSettled(core, session.id);
		assert.ok(!(await core.getReports()).some(report => report.text === '중단했습니다.'), '사용자가 멈춘 것은 관리창 보고에 올리지 않는다');
		const [stopped] = await core.getReports(1, true);
		assert.deepEqual([stopped.kind, stopped.sessionName, stopped.text], ['failed', '할 일 목록', '중단했습니다.']);
		assert.equal(work.describeWork((await sessionOf(core, session.id)).work).reportOk, false);
	});

	test('보고는 앱을 다시 켜도 남는다', async () => {
		const before = await hub.core.getReports(undefined, true);
		assert.ok(before.length >= 2);
		await hub.close();
		hub = await openHub(hub.dir);
		const reopened = await hub.core.getReports(undefined, true);
		assert.deepEqual(reopened.map(report => report.id), before.map(report => report.id));
	});
});

describe('관리창: 질문함과 일괄 지시', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('여러 세션의 질문을 한곳에 모으고, 일괄 지시는 질문의 답으로 보지 않는다', async () => {
		const { core } = hub;
		const asking = await core.createSession({ kind: 'claude', name: '질문하는 세션' });
		const permission = await core.createSession({ kind: 'claude', name: '권한 묻는 세션' });
		const quiet = await core.createSession({ kind: 'claude', name: '조용한 세션' });

		await core.sendMessage(asking.id, '배치를 정해 주세요', []);
		await hub.agentFor(asking.id).reply('질문: 어떤 배치로 할까요?\n1. 좌우 배치\n2. 별도 탭');
		await untilSettled(core, asking.id);
		await core.sendMessage(permission.id, '로그를 지워 주세요', []);
		hub.agentFor(permission.id).requestPermission('perm-1', 'Bash', { command: 'rm build.log' }, 'Bash: rm build.log');

		const questions = await until(async () => {
			const list = await core.getPendingQuestions();
			return list.length === 2 ? list : undefined;
		}, '질문 2건');
		assert.deepEqual(questions.map(question => [question.sessionName, question.entry.questionKind, question.entry.title]), [
			['질문하는 세션', 'question', '어떤 배치로 할까요?'],
			['권한 묻는 세션', 'permission', '허용할까요? Bash: rm build.log'],
		]);
		assert.equal((await core.getReports(5)).some(report => report.kind === 'question' && report.sessionId === asking.id), true, '질문도 보고에 남는다');

		// 세 세션 모두에 지시를 보낸다. 지운 세션은 실패로 돌아온다.
		const result = await core.broadcast([asking.id, permission.id, quiet.id, quiet.id, 'missing-session'], '  하던 일을 3줄로 보고해 주세요 ');
		assert.equal(result.sent, 3);
		assert.deepEqual(result.failed.map(failure => failure.id), ['missing-session']);
		assert.equal(hub.agentFor(quiet.id).sent.at(-1).text, '하던 일을 3줄로 보고해 주세요');
		assert.equal(hub.agentFor(asking.id).sent.length, 1, '질문에 답하기 전에는 다른 지시로 새 차례를 열지 않는다');
		const userEntry = (await core.getHistory(quiet.id)).findLast(entry => entry.type === 'user');
		assert.deepEqual([userEntry.text, userEntry.broadcast], ['하던 일을 3줄로 보고해 주세요', true]);
		assert.equal(work.describeWork((await sessionOf(core, quiet.id)).work).title, '하던 일을 3줄로 보고해 주세요');

		// 일괄 지시를 받았어도 질문은 그대로 답을 기다린다.
		assert.equal((await core.getPendingQuestions()).length, 2);
		assert.ok(!(await core.getReports()).some(report => report.kind === 'instruction'), '사용자가 보낸 지시는 보고로 올리지 않는다');
		const [instruction] = await core.getReports(1, true);
		assert.deepEqual([instruction.kind, instruction.targets], ['instruction', ['질문하는 세션', '권한 묻는 세션', '조용한 세션']]);

		// 질문함에서 답하면 목록에서 빠진다.
		const textQuestion = questions.find(question => question.sessionId === asking.id);
		await core.answerQuestion(asking.id, textQuestion.entry.id, '1');
		assert.equal(hub.agentFor(asking.id).sent.at(-1).text, '1. 좌우 배치');
		const permissionQuestion = questions.find(question => question.sessionId === permission.id);
		await core.answerQuestion(permission.id, permissionQuestion.entry.id, 'allow');
		assert.deepEqual(hub.agentFor(permission.id).permissionAnswers.map(answer => [answer.id, answer.allow]), [['perm-1', true]]);
		assert.deepEqual(await core.getPendingQuestions(), []);

		for (const session of [permission, quiet]) {
			await hub.agentFor(session.id).reply('보고합니다.');
			await untilSettled(core, session.id);
		}
		// 줄 세운 지시는 답의 차례가 끝난 뒤 넘어간다.
		await hub.agentFor(asking.id).reply('좌우 배치로 했습니다.');
		await until(() => hub.agentFor(asking.id).sent.at(-1).text === '하던 일을 3줄로 보고해 주세요', '줄 선 지시');
		await hub.agentFor(asking.id).reply('보고합니다.');
		await untilSettled(core, asking.id);
	});

	test('빈 지시나 대상 없는 지시는 보내지 않는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '빈 지시' });
		await assert.rejects(core.broadcast([session.id], '   '), /비어 있습니다/);
		await assert.rejects(core.broadcast([], '지시'), /세션을 고르세요/);
		assert.equal(hub.agentFor(session.id), undefined, '에이전트를 깨우지 않는다');
	});

	test('관리창 지시에 붙인 이미지·파일은 세션 채팅의 첨부와 같은 길로 간다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '첨부 받는 세션' });
		const image = { name: '화면.png', mimeType: 'image/png', data: PNG };
		const file = { name: '보고서.md', mimeType: 'application/octet-stream', path: 'C:/작업 폴더/보고서.md' };

		// 일괄 지시: 첨부만 보내도 된다.
		const result = await core.broadcast([session.id], '', [image, file]);
		assert.equal(result.sent, 1);
		const sent = hub.agentFor(session.id).sent.at(-1);
		assert.deepEqual(sent.attachments.map(attachment => attachment.name), ['화면.png', '보고서.md']);
		assert.ok(sent.attachments[0].path, '붙여넣은 이미지는 저장한 경로가 생긴다');
		const userEntry = (await core.getHistory(session.id)).findLast(entry => entry.type === 'user');
		assert.deepEqual(userEntry.attachments.map(attachment => attachment.name), ['화면.png', '보고서.md']);
		await hub.agentFor(session.id).reply('봤습니다.');
		await untilSettled(core, session.id);

		// 알아서 맡기기: 고른 세션이 첨부를 받는다. 첨부만으로는 맡기지 않는다 (누구에게 맡길지 글로 정한다).
		await assert.rejects(core.dispatch('  ', session.id, undefined, [image]), /할 일을 적으세요/);
		const dispatched = await core.dispatch('이 화면을 고쳐 주세요', session.id, undefined, [image]);
		assert.equal(dispatched.sessionId, session.id);
		const last = hub.agentFor(session.id).sent.at(-1);
		assert.deepEqual([last.text, last.attachments.map(attachment => attachment.name)], ['이 화면을 고쳐 주세요', ['화면.png']]);
		await hub.agentFor(session.id).reply('고쳤습니다.');
		await untilSettled(core, session.id);
	});

	test('같은 이름의 그림을 한꺼번에 붙여도 겹치지 않고, 에이전트가 못 받는 그림은 파일로 보낸다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '첨부 이름 시험' });
		const long = `${'긴이름'.repeat(60)}.png`;
		const bmp = Buffer.from([0x42, 0x4d, 0, 0, 0, 0, 0, 0]).toString('base64');
		await core.sendMessage(session.id, '세 장 봐 주세요', [
			{ name: 'image.png', mimeType: 'image/png', data: PNG },
			{ name: 'image.png', mimeType: 'image/png', data: PNG },
			{ name: long, mimeType: 'image/png', data: PNG },
			{ name: '그림.bmp', mimeType: 'image/bmp', data: bmp },
		]);
		const sent = hub.agentFor(session.id).sent.at(-1).attachments;
		const paths = sent.map(attachment => attachment.path);
		assert.equal(new Set(paths).size, 4, '저장한 경로가 모두 다르다');
		for (const path of paths) {
			assert.ok(existsSync(path), path);
		}
		assert.ok(basename(paths[2]).length <= 120 && paths[2].endsWith('.png'), `긴 이름은 확장자를 살려 줄인다: ${basename(paths[2])}`);
		assert.deepEqual(sent.map(attachment => attachment.mimeType), ['image/png', 'image/png', 'image/png', 'application/octet-stream'], '보낸 쪽이 적은 image/bmp 를 믿지 않는다');
		await hub.agentFor(session.id).reply('봤습니다.');
		await untilSettled(core, session.id);
	});

	test('앱을 다시 켜도 답을 기다리던 질문은 질문함에 남는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '다시 켜기' });
		await core.sendMessage(session.id, '정해 주세요', []);
		await hub.agentFor(session.id).reply('질문: 무엇부터 할까요?\n1. 조사\n2. 구현');
		await untilSettled(core, session.id);
		await hub.close();
		hub = await openHub(hub.dir);
		const questions = await hub.core.getPendingQuestions();
		assert.deepEqual(questions.map(question => [question.sessionName, question.entry.title]), [['다시 켜기', '무엇부터 할까요?']]);
		assert.equal((await sessionOf(hub.core, session.id)).pendingQuestions, 1);
	});
});
