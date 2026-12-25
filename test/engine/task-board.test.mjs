// 관리창의 일감 카드: 어떤 카드가 나오고, 카드 안에 누가 어떤 순서로 나오는지.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compiled } from './helpers.mjs';

const { canInstruct, describeTaskCard, inTaskBoardFilter, matchesTaskBoard, sortTaskBoard, taskBoard } = await import(compiled('sessionHub/common/taskBoard.js'));

const session = (id, more = {}) => ({ id, kind: 'claude', name: id, state: 'awake', createdAt: 1, lastActivityAt: 1, pendingQuestions: 0, cwd: 'C:/work/app', ...more });
const task = (issueKey, status, sessionIds, more = {}) => ({ issueKey, title: `${issueKey} 일`, status, sessionIds, createdAt: 1, updatedAt: 1, changes: [], ...more });
const reported = (title, steps = []) => ({ task: title, taskAt: 5, steps, instruction: '지시', instructionAt: 4 });
const rows = card => card.sessions.map(item => [item.id, item.role, item.depth]);

test('담당이 맨 위, 그 아래 도우미가 맡긴 순서대로 나온다', () => {
	const sessions = [
		session('늦은 도우미', { helperOf: '담당', issueKey: 'AI-1', createdAt: 9 }),
		session('손자 도우미', { helperOf: '이른 도우미', issueKey: 'AI-1', createdAt: 5 }),
		session('이른 도우미', { helperOf: '담당', issueKey: 'AI-1', createdAt: 3, helperTask: '시험 쓰기', state: 'busy' }),
		session('담당', { issueKey: 'AI-1', createdAt: 8, work: reported('결제 고치는 중', [{ text: '가', status: 'done' }, { text: '나', status: 'active' }]) }),
		session('같은 일감', { issueKey: 'AI-1', createdAt: 2 }),
	];
	const [card] = taskBoard([task('AI-1', 'doing', ['담당'])], sessions);
	assert.deepEqual(rows(card), [['담당', 'main', 0], ['이른 도우미', 'helper', 1], ['손자 도우미', 'helper', 2], ['늦은 도우미', 'helper', 1], ['같은 일감', 'member', 0]]);
	assert.deepEqual([card.sessions[0].doing, card.sessions[0].stepsDone, card.sessions[0].steps, card.sessions[1].doing], ['결제 고치는 중', 1, 2, '시험 쓰기']);
	assert.deepEqual([card.working, card.mainId], [1, '담당']);
});

test('끝난 일감과 쉬는 세션은 나오지 않고, 일감이 생기기 전의 지시는 준비 중으로 나온다', () => {
	const sessions = [
		session('쉬는 세션'), session('막 받은 세션', { state: 'busy', work: { instruction: '새 화면 만들기', instructionAt: 3, steps: [] } }),
		session('끝난 세션', { issueKey: 'AI-1' }), session('숨긴 세션', { hidden: true, state: 'busy' }), session('쉬는 리뷰어', { reviewer: { role: '검토', scope: '커밋 전' } }),
	];
	const cards = taskBoard([task('AI-1', 'done', ['끝난 세션']), task('AI-2', 'todo', []), task('AI-3', 'review', []), task('AI-4', 'doing', [], { removedFromBoard: true })], sessions);
	assert.deepEqual(cards.map(card => [card.id, card.status, card.title]).sort(), [['AI-3', 'review', 'AI-3 일'], ['session:막 받은 세션', 'starting', '새 화면 만들기']].sort());
});

test('검토 중인 일감은 그 일감을 든 담당이 있을 때만 골라서 피드백을 보낸다', () => {
	const pick = (status, sessions) => canInstruct(taskBoard([task('AI-1', status, ['담당'])], sessions)[0]);
	assert.equal(pick('review', [session('담당', { issueKey: 'AI-1' })]), true);
	assert.equal(pick('review', [session('담당')]), false, '일감을 놓은 담당은 검토 피드백을 받지 못한다');
	assert.equal(pick('doing', [session('담당')]), true, '진행 중인 일감은 일감 키를 붙여 다시 맡긴다');
	assert.equal(pick('review', []), false);
});

test('리뷰어는 이 일감을 보는 동안에만 카드에 나온다', () => {
	const reviewer = more => session('리뷰어', { reviewer: { role: '검토', scope: '커밋 전' }, ...more });
	const board = more => rows(taskBoard([task('AI-1', 'doing', ['담당'])], [session('담당', { issueKey: 'AI-1' }), reviewer(more), session('[리뷰] 결제', { helperOf: '리뷰어', workingFor: more.workingFor })])[0]);
	assert.deepEqual(board({ workingFor: 'AI-1', reviews: ['AI-1'], state: 'busy' }), [['담당', 'main', 0], ['리뷰어', 'reviewer', 0], ['[리뷰] 결제', 'helper', 1]]);
	assert.deepEqual(board({ workingFor: 'AI-9', reviews: ['AI-9'], state: 'busy' }), [['담당', 'main', 0]]);
});

test('답을 기다리는 카드가 맨 앞이고 만든 순서에서는 자리를 지키며, 거르기와 찾기는 세션의 하는 일까지 본다', () => {
	const cards = taskBoard([task('AI-1', 'doing', ['가'], { updatedAt: 9, progress: 80 }), task('AI-2', 'review', ['나'], { updatedAt: 5, progress: 100 }), task('AI-3', 'doing', ['다'], { updatedAt: 1 })], [
		session('가', { issueKey: 'AI-1', work: reported('색인 넣는 중') }), session('나', { issueKey: 'AI-2' }), session('다', { issueKey: 'AI-3', pendingQuestions: 1 }),
	]);
	assert.deepEqual(cards.map(card => card.id), ['AI-3', 'AI-1', 'AI-2']);
	assert.deepEqual(sortTaskBoard(cards, 'progress').map(card => card.id), ['AI-3', 'AI-2', 'AI-1']);
	assert.deepEqual(sortTaskBoard(cards.map((card, index) => ({ ...card, createdAt: [30, 10, 20][index] })), 'created').map(card => card.id), ['AI-1', 'AI-2', 'AI-3']);
	assert.deepEqual(cards.filter(card => inTaskBoardFilter(card, 'review')).map(card => card.id), ['AI-2']);
	assert.deepEqual(cards.filter(card => matchesTaskBoard(card, '색인 ai-1')).map(card => card.id), ['AI-1']);
	assert.match(describeTaskCard(cards[0]), /답을 기다리는 질문 1개[\s\S]*담당 다/);
});
