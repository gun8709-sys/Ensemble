/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 인수 시나리오: 에이전트 질문 규약, 질문 카드, 권한 요청, 답은 한 번만 전달.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { openHub, parseAgentQuestion, removeDir, until, untilSettled } from './helpers.mjs';

describe('질문 규약 해석', () => {

	test('선택지가 있는 질문을 읽는다', () => {
		const question = parseAgentQuestion('확인했습니다.\n\n질문: 어떤 화면 배치로 진행할까요?\n1. 목록과 상세를 좌우로 배치\n2. 상세를 별도 탭으로 열기');
		assert.equal(question.title, '어떤 화면 배치로 진행할까요?');
		assert.deepEqual(question.options.map(option => [option.value, option.label]), [['1', '목록과 상세를 좌우로 배치'], ['2', '상세를 별도 탭으로 열기']]);
		assert.equal(question.issueKey, undefined);
	});

	test('Jira 배정 세션의 질문은 일감 키를 함께 읽는다', () => {
		const question = parseAgentQuestion('[ENS-112] 질문: 화살표를 곡선으로 그릴까요?\n1. 곡선\n2. 직선\n3. 꺾은선');
		assert.equal(question.issueKey, 'ENS-112');
		assert.equal(question.options.length, 3);
	});

	test('선택지 없이 자유 답변만 받는 질문', () => {
		const question = parseAgentQuestion('질문: 배포할 브랜치 이름을 알려 주세요.');
		assert.equal(question.title, '배포할 브랜치 이름을 알려 주세요.');
		assert.deepEqual(question.options, []);
	});

	test('선택지에 붙은 이미지 참조를 읽는다', () => {
		const question = parseAgentQuestion('질문: 어느 시안이 좋을까요?\n1. 시안 A ![a](C:/tmp/a.png)\n2. 시안 B\n![b](C:/tmp/b.png)');
		assert.deepEqual(question.options.map(option => [option.label, option.image]), [['시안 A', 'C:/tmp/a.png'], ['시안 B', 'C:/tmp/b.png']]);
	});

	test('마지막 선택지 뒤에 글이 이어지면 질문이 아니다', () => {
		assert.equal(parseAgentQuestion('질문: 어떻게 할까요?\n1. 가\n2. 나\n\n위 내용을 전송했습니다.'), undefined);
	});

	test('진행 보고의 숫자 목록은 질문으로 보지 않는다', () => {
		assert.equal(parseAgentQuestion('다음 순서로 진행했습니다.\n1. 파일을 읽었습니다\n2. 시험을 돌렸습니다'), undefined);
	});

	test('선택지가 하나뿐이면 질문이 아니다', () => {
		assert.equal(parseAgentQuestion('질문: 진행할까요?\n1. 예'), undefined);
	});
});

describe('질문 카드와 답변', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('글로 온 질문은 카드가 되고, 고른 답은 세션에 한 번만 간다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '질문 시험' });
		await core.sendMessage(session.id, '화면을 만들어 주세요', []);
		const agent = hub.agentFor(session.id);
		assert.equal(agent.sent.length, 1);
		await agent.reply('질문: 어떤 배치로 할까요?\n1. 좌우 배치\n2. 별도 탭');
		await untilSettled(core, session.id);

		const history = await core.getHistory(session.id);
		const card = history.find(entry => entry.type === 'question');
		assert.ok(card, '질문 카드가 기록에 있어야 한다');
		assert.equal(card.questionKind, 'question');
		assert.equal(card.title, '어떤 배치로 할까요?');
		assert.equal(card.allowFreeText, true);
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingQuestions, 1);

		// 같은 버튼을 연달아 눌러도 답은 한 번만 전달된다.
		await Promise.all([core.answerQuestion(session.id, card.id, '2'), core.answerQuestion(session.id, card.id, '2')]);
		await core.answerQuestion(session.id, card.id, '1');
		assert.equal(agent.sent.length, 2);
		assert.equal(agent.sent[1].text, '2. 별도 탭');

		const answered = (await core.getHistory(session.id)).find(entry => entry.id === card.id);
		assert.equal(answered.answer, '2. 별도 탭');
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingQuestions, 0);
		await agent.reply('별도 탭으로 진행하겠습니다.');
		await untilSettled(core, session.id);
	});

	test('입력창에 직접 쓴 글도 기다리던 질문의 답이 된다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '자유 답변' });
		await core.sendMessage(session.id, '배포해 주세요', []);
		const agent = hub.agentFor(session.id);
		await agent.reply('질문: 배포할 브랜치 이름을 알려 주세요.');
		await untilSettled(core, session.id);
		const card = (await core.getHistory(session.id)).find(entry => entry.type === 'question');
		assert.deepEqual(card.options, []);

		await core.sendMessage(session.id, 'release/1.2', []);
		const answered = (await core.getHistory(session.id)).find(entry => entry.id === card.id);
		assert.equal(answered.answer, 'release/1.2');
		assert.equal(agent.sent.at(-1).text, 'release/1.2');
		// 이미 답한 카드를 다시 눌러도 더 보내지 않는다.
		await core.answerQuestion(session.id, card.id, '다른 답');
		assert.equal(agent.sent.length, 2);
		await agent.reply('배포했습니다.');
		await untilSettled(core, session.id);
	});

	test('권한 요청은 허용·거부 카드가 되고 결과가 에이전트에 한 번 전달된다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '권한 시험' });
		await core.sendMessage(session.id, '파일을 써 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.requestPermission('perm-1', 'Write', { file_path: 'C:/work/a.txt', content: '안녕' }, 'Write: C:/work/a.txt');
		const card = await until(async () => (await core.getHistory(session.id)).find(entry => entry.type === 'question'), '권한 카드');
		assert.equal(card.questionKind, 'permission');
		assert.deepEqual(card.options.map(option => option.value), ['allow', 'deny']);
		assert.equal(card.allowFreeText, false);

		await core.answerQuestion(session.id, card.id, 'allow');
		await core.answerQuestion(session.id, card.id, 'deny');
		assert.deepEqual(agent.permissionAnswers.map(answer => [answer.id, answer.allow]), [['perm-1', true]]);
		assert.equal((await core.getHistory(session.id)).find(entry => entry.id === card.id).answer, '허용');
		await agent.reply('파일을 썼습니다.');
		await untilSettled(core, session.id);
	});

	test('하던 일 중에 권한을 바꾸면 기다리던 요청과 다음 요청에 바로 적용된다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '권한 바꾸기' });
		await core.sendMessage(session.id, '고치고 시험해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.requestPermission('edit-1', 'Edit', { file_path: 'C:/work/a.ts' }, 'Edit: C:/work/a.ts');
		agent.requestPermission('bash-1', 'Bash', { command: 'pnpm test' }, 'Bash: pnpm test');
		await until(async () => (await core.getHistory(session.id)).filter(entry => entry.type === 'question').length === 2, '권한 카드 둘');

		// 편집 자동 허용: 편집 요청만 엔진이 대신 허용하고, 명령 실행은 그대로 묻는다.
		assert.deepEqual(await core.updateSession(session.id, { permissionMode: 'acceptEdits' }), { pending: [] });
		assert.deepEqual(agent.controls, [['permissionMode', 'acceptEdits']], '돌고 있는 프로세스의 권한도 바로 바꾼다');
		assert.deepEqual(agent.permissionAnswers.map(answer => [answer.id, answer.allow]), [['edit-1', true]]);
		let cards = (await core.getHistory(session.id)).filter(entry => entry.type === 'question');
		assert.deepEqual(cards.map(card => card.answer), ['허용', undefined]);
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingQuestions, 1);

		// 권한 확인 생략: CLI 가 받지 않아도 남은 요청과 이 뒤에 옛 설정으로 물어 오는 요청을 묻지 않고 허용한다.
		agent.acceptsControl = false;
		assert.deepEqual(await core.updateSession(session.id, { permissionMode: 'bypassPermissions' }), { pending: [] });
		agent.requestPermission('bash-2', 'Bash', { command: 'git status' }, 'Bash: git status');
		await until(() => agent.permissionAnswers.length === 3, '다음 요청도 허용');
		assert.deepEqual(agent.permissionAnswers.map(answer => [answer.id, answer.allow]), [['edit-1', true], ['bash-1', true], ['bash-2', true]]);
		cards = (await core.getHistory(session.id)).filter(entry => entry.type === 'question');
		assert.equal(cards.length, 2, '대신 허용한 다음 요청은 카드로 남기지 않는다');
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingQuestions, 0);

		// 질문 도구는 권한과 상관없이 사용자에게 묻는다.
		agent.requestPermission('ask-9', 'AskUserQuestion', { questions: [{ question: '어느 쪽?', options: [{ label: '가' }, { label: '나' }] }] });
		await until(async () => (await core.getHistory(session.id)).some(entry => entry.type === 'question' && entry.questionKind === 'question'), '질문 카드');
		assert.equal(agent.permissionAnswers.length, 3);
		await agent.reply('끝났습니다.');
		await untilSettled(core, session.id);
	});

	test('Codex 는 전체 접근으로 바꿀 때만 기다리던 요청을 대신 허용한다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'codex', name: 'Codex 권한' });
		await core.sendMessage(session.id, '설치해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.requestPermission('exec-1', 'exec_command', { command: 'npm install' }, 'npm install');
		await until(async () => (await core.getHistory(session.id)).some(entry => entry.type === 'question'), '권한 카드');
		assert.deepEqual(await core.updateSession(session.id, { permissionMode: 'workspace-write' }), { pending: ['permissionMode'] });
		assert.equal(agent.permissionAnswers.length, 0, '작업 폴더 편집은 하던 일이 끝난 뒤 적용된다');
		assert.deepEqual((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingSettings, ['permissionMode']);
		assert.deepEqual(await core.updateSession(session.id, { permissionMode: 'full-access' }), { pending: [] });
		assert.deepEqual(agent.permissionAnswers.map(answer => [answer.id, answer.allow]), [['exec-1', true]]);
		await agent.reply('설치했습니다.');
		await untilSettled(core, session.id);
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingSettings, undefined, '차례가 끝나면 남은 설정이 없다');
	});

	test('일하는 중 모델·생각 깊이·자동 압축을 바꾸면 Claude 에 바로 보내고, 프로세스를 다시 띄우지 않는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '바로 적용' });
		await core.sendMessage(session.id, '긴 일을 해 주세요', []);
		const agent = hub.agentFor(session.id);
		assert.deepEqual(await core.updateSession(session.id, { model: 'sonnet', effort: 'high', autoCompact: 200000 }), { pending: [] });
		assert.deepEqual(agent.controls, [['model', 'sonnet'], ['effort', 'high'], ['autoCompact', 200000]]);
		const snapshot = (await core.getSnapshot()).sessions.find(item => item.id === session.id);
		assert.equal(snapshot.pendingSettings, undefined);
		assert.equal(snapshot.autoCompact, 200000);
		await agent.reply('했습니다.');
		await untilSettled(core, session.id);
		await core.sendMessage(session.id, '이어서', []);
		assert.equal(hub.agentFor(session.id), agent, '바로 적용했으니 같은 프로세스로 이어 간다');
		await agent.reply('이어서 했습니다.');
		await untilSettled(core, session.id);
	});

	test('컨텍스트가 자동 압축 기준을 넘었는데 CLI 가 압축하지 않으면 차례가 끝날 때 앙상블이 /compact 를 보낸다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '압축 보강' });
		await core.updateSession(session.id, { autoCompact: 400000 });
		await core.sendMessage(session.id, '긴 일을 해 주세요', []);
		const agent = hub.agentFor(session.id);
		const sentTexts = () => agent.sent.map(item => item.text);
		// 기준 아래: 보내지 않는다
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 300000 } });
		await agent.reply('반쯤 했습니다.');
		await untilSettled(core, session.id);
		assert.equal(sentTexts().includes('/compact'), false);
		// 기준을 넘긴 채 차례가 끝나면 압축을 보낸다 (한 번만)
		await core.sendMessage(session.id, '이어서', []);
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 450000 } });
		await agent.reply('더 했습니다.');
		await until(() => sentTexts().filter(text => text === '/compact').length === 1, '/compact 를 보냄');
		const notice = (await core.getHistory(session.id)).findLast(entry => entry.type === 'notice');
		assert.match(notice.text, /450k 토큰으로 자동 압축 기준\(400k\)을 넘어 앞 대화를 요약합니다/);
		const reportsBefore = (await core.getReports(100)).length;
		const lastReport = (await core.getSnapshot()).sessions.find(item => item.id === session.id).work?.report;
		// 압축 차례: 요약 중 잰 큰 숫자·끝난 차례로 다시 보내지 않고, 보고·카드의 마지막 보고로 남기지 않는다
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 460000 } });
		agent.emit({ type: 'compacted', trigger: 'manual', preTokens: 460000 });
		await agent.reply('');
		await untilSettled(core, session.id);
		assert.equal(sentTexts().filter(text => text === '/compact').length, 1);
		assert.equal((await core.getReports(100)).length, reportsBefore, '압축 차례는 보고로 남지 않는다');
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).work?.report, lastReport);
		assert.equal((await core.getHistory(session.id)).findLast(entry => entry.type === 'notice').text, '앞 대화 요약을 마쳤습니다.');
		// 요약 뒤 크기가 기준에 가까우면(350k) 기준의 절반만큼 더 자랄 때까지 다시 압축하지 않는다
		await core.sendMessage(session.id, '다음', []);
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 350000 } });
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 520000 } });
		await agent.reply('했습니다.');
		await untilSettled(core, session.id);
		assert.equal(sentTexts().filter(text => text === '/compact').length, 1, '요약 직후 크기 350k + 200k 전에는 되풀이하지 않는다');
		// 일하는 중에 넘긴 것은 바로 보내지 않고(상태가 어긋나지 않게) 차례가 끝날 때 보낸다
		await core.sendMessage(session.id, '또', []);
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 700000 } });
		assert.equal(sentTexts().filter(text => text === '/compact').length, 1, '일하는 중에는 보내지 않는다');
		await agent.reply('했습니다.');
		await until(() => sentTexts().filter(text => text === '/compact').length === 2, '차례 끝에 두 번째 /compact');
		agent.emit({ type: 'compacted', trigger: 'manual' });
		await agent.reply('');
		await untilSettled(core, session.id);
		// CLI 가 요약 뒤 크기(post_tokens)를 알려 주면 그 숫자로 컨텍스트를 바로 고친다
		await core.sendMessage(session.id, '하나 더', []);
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 100000 } });
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 800000 } });
		await agent.reply('했습니다.');
		await until(() => sentTexts().filter(text => text === '/compact').length === 3, '세 번째 /compact');
		agent.emit({ type: 'compacted', trigger: 'manual', preTokens: 800000, postTokens: 90000 });
		await agent.reply('');
		await untilSettled(core, session.id);
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).usage.contextTokens, 90000);
		// CLI 가 스스로 요약했으면(compact_boundary) 요약 전 숫자로 다시 압축하지 않는다
		await core.sendMessage(session.id, '마지막', []);
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 120000 } });
		agent.emit({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, contextTokens: 900000 } });
		agent.emit({ type: 'compacted', trigger: 'auto', preTokens: 900000 });
		await agent.reply('끝냈습니다.');
		await untilSettled(core, session.id);
		assert.equal(sentTexts().filter(text => text === '/compact').length, 3, 'CLI 가 요약한 직후에는 보내지 않는다');
	});

	test('CLI 가 받지 않은 설정은 남은 설정으로 보이고, 차례가 끝나면 새 설정으로 다시 띄운다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '나중 적용' });
		await core.sendMessage(session.id, '일해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.acceptsControl = false;
		assert.deepEqual(await core.updateSession(session.id, { model: 'haiku', autoCompact: 0 }), { pending: ['model', 'autoCompact'] });
		assert.deepEqual((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingSettings, ['model', 'autoCompact']);
		await agent.reply('했습니다.');
		await untilSettled(core, session.id);
		assert.equal((await core.getSnapshot()).sessions.find(item => item.id === session.id).pendingSettings, undefined);
		await core.sendMessage(session.id, '다음 일', []);
		const next = hub.agentFor(session.id);
		assert.notEqual(next, agent, '새 설정으로 프로세스를 다시 띄운다');
		assert.equal(next.options.model, 'haiku');
		assert.equal(next.options.autoCompact, 0, '자동 압축 끔은 새 프로세스를 띄울 때 넘긴다');
		await next.reply('끝.');
		await untilSettled(core, session.id);
	});

	test('에이전트의 질문 도구는 질문 카드로 보이고, 답을 도구 입력에 채워 돌려준다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '질문 도구' });
		await core.sendMessage(session.id, '색을 정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const input = { questions: [{ question: '어떤 색으로 할까요?', options: [{ label: '웜 페이퍼', description: '따뜻한 종이색' }, { label: '쿨 민트' }] }] };
		agent.requestPermission('ask-1', 'AskUserQuestion', input);
		const card = await until(async () => (await core.getHistory(session.id)).find(entry => entry.type === 'question'), '질문 카드');
		assert.equal(card.questionKind, 'question');
		assert.equal(card.title, '어떤 색으로 할까요?');
		assert.deepEqual(card.options.map(option => option.label), ['웜 페이퍼', '쿨 민트']);

		await core.answerQuestion(session.id, card.id, '쿨 민트');
		assert.equal(agent.permissionAnswers.length, 1);
		assert.equal(agent.permissionAnswers[0].allow, true);
		assert.deepEqual(agent.permissionAnswers[0].updatedInput.answers, { '어떤 색으로 할까요?': '쿨 민트' });
		assert.deepEqual(agent.permissionAnswers[0].updatedInput.questions, input.questions);
		await agent.reply('쿨 민트로 정했습니다.');
		await untilSettled(core, session.id);
	});

	test('일감에 연결된 세션의 질문과 답은 작업 흐름에 남는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', issueKey: 'ens-200' });
		assert.equal(session.issueKey, 'ENS-200');
		await core.sendMessage(session.id, '시작해 주세요', []);
		const agent = hub.agentFor(session.id);
		await agent.reply('[ENS-200] 질문: 먼저 무엇을 할까요?\n1. 조사\n2. 구현');
		await untilSettled(core, session.id);
		const card = (await core.getHistory(session.id)).find(entry => entry.type === 'question');
		await core.answerQuestion(session.id, card.id, '1');
		const kinds = await until(async () => {
			const list = (await core.getTaskEvents('ENS-200')).map(event => event.kind);
			return list.includes('answer') ? list : undefined;
		}, '답변 사건');
		assert.deepEqual(kinds.filter(kind => ['assign', 'question', 'answer'].includes(kind)), ['assign', 'question', 'answer']);
		await agent.reply('조사부터 하겠습니다.');
		await untilSettled(core, session.id);
	});
});
