import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { keepReason, sessionSections } from '../../src/renderer/src/lib/sessionListSort.ts';
import { hasAnswer, readDraft } from '../../src/renderer/src/lib/questionDraft.ts';
import { foldSessions } from '../../src/renderer/src/lib/taskCardRows.ts';

const sessions = [
	{ id: 'a', name: '세션 10', kind: 'claude', createdAt: 3, lastActivityAt: 1, issueKey: 'AI-147' },
	{ id: 'b', name: '세션 2', kind: 'codex', createdAt: 1, lastActivityAt: 2, cwd: 'Project' },
	{ id: 'c', name: '가', kind: 'codex', helperOf: 'b', createdAt: 2, lastActivityAt: 3 },
	{ id: 'd', name: '나', kind: 'claude', origin: 'helper', createdAt: 4, lastActivityAt: 4 },
];
const tasks = [
	{ sessionIds: ['b'], closedAt: 9 },
	{ sessionIds: ['a', 'b'], closedAt: 5 },
	{ sessionIds: ['c'], updatedAt: 12 },
];
test('모바일 관리창의 정렬과 묶기 10개 조합은 PC와 같다', () => {
	const code = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8');
	const logic = code.slice(code.indexOf('const boardNames ='), code.indexOf('function renderManage()'));
	const mobile = runInNewContext(logic + '\nboardSections', { isHelperSession: s => !!s.helperOf || s.origin === 'helper' });
	const cards = sessions.map((s, order) => ({ ...s, order, state: ['idle', 'error', 'awake', 'busy'][order],
		pendingQuestions: order === 0 ? 1 : 0, lastClosedAt: [5, 9, 0, 0][order] }));
	for (const sort of ['priority', 'recent', 'name', 'created', 'closed']) {
		for (const grouping of ['kind', 'all']) {
			assert.equal(JSON.stringify(mobile(cards, sort, grouping)),
				JSON.stringify(sessionSections(cards, tasks, sort, grouping, '')), sort + '/' + grouping);
		}
	}
});

const list = (sort, grouping = 'all', query = '') => sessionSections(sessions, tasks, sort, grouping, query)
	.map(section => [section.name, section.items.map(s => s.id).join('')]);

test('이름은 자연순, 작업은 최신순, 생성은 먼저 만든 순, 종료는 세션별 마지막 완료순', () => {
	assert.deepEqual(list('name'), [['', 'cdba']]);
	assert.deepEqual(list('recent'), [['', 'dcba']]);
	assert.deepEqual(list('created'), [['', 'bcad']]);
	assert.deepEqual(list('closed'), [['', 'badc']]);
});

test('만든 시각이 같은 세션은 활동이 바뀌어도 자리를 지킨다', () => {
	const order = active => sessionSections(['x', 'y', 'z'].map(id => ({ ...sessions[0], id, name: id, lastActivityAt: id === active ? 9 : 1 })), tasks, 'created', 'all', '')[0].items.map(s => s.id).join('');
	assert.deepEqual(['x', 'y', 'z'].map(order), ['xyz', 'xyz', 'xyz']);
});

test('도우미는 종류보다 우선하고 검색 후 빈 종류는 생략한다', () => {
	assert.deepEqual(list('recent', 'kind'), [['Claude', 'a'], ['코덱스', 'b'], ['도우미', 'dc']]);
	assert.deepEqual(list('created', 'kind'), [['Claude', 'a'], ['코덱스', 'b'], ['도우미', 'cd']]);
	assert.deepEqual(list('name', 'kind', 'ai-147'), [['Claude', 'a']]);
	assert.deepEqual(list('name', 'kind', 'project'), [['코덱스', 'b']]);
	assert.deepEqual(list('name', 'kind', '없음'), []);
});

test('검색은 목록에 보이는 하는 일과 지시도 찾는다', () => {
	const working = [{ ...sessions[0], work: { task: '도감 카드 배치', instruction: '물고기 도감을 만들어 줘' } }, sessions[1]];
	const found = query => sessionSections(working, tasks, 'recent', 'all', query).flatMap(section => section.items.map(s => s.id)).join('');
	assert.equal(found('도감 카드'), 'a');
	assert.equal(found('물고기'), 'a');
	assert.equal(found('undefined'), '');
});

test('여러 세션 지우기는 리뷰어와, 맡긴 세션이 결과를 기다리는 도우미를 뺀다', () => {
	const all = [{ id: '보통' }, { id: '일하는 도우미', helperOf: '보통' }, { id: '남은 도우미', helperOf: '지워진 세션', origin: 'helper' }, { id: '리뷰어', reviewer: { role: '검토', scope: '코드', since: 1 } }];
	assert.deepEqual(all.filter(session => !keepReason(session, all)).map(session => session.id), ['보통', '남은 도우미']);
});

test('상태 우선순은 질문, 상태, 기존 순서를 따르고 다른 정렬 기준과 독립적이다', () => {
	const cards = sessions.map((s, i) => ({ ...s, state: i === 0 ? 'idle' : 'busy', pendingQuestions: i === 1 ? 1 : 0, order: -i }));
	const ids = sort => sessionSections(cards, tasks, sort, 'all', '')[0].items.map(s => s.id).join('');
	assert.equal(ids('priority'), 'bdca');
	assert.equal(ids('name'), 'cdba');
	assert.equal(ids('closed'), 'badc');
});

test('일감 카드는 담당과 답을 기다리는·멈춘·일하는 세션부터 남기고, 도우미를 보이면 맡긴 세션도 보인다', () => {
	const row = (id, role, depth, extra) => ({ id, role, depth, state: 'idle', questions: 0, stalled: false, ...extra });
	const rows = [
		row('담당', 'main', 0), row('쉼1', 'helper', 1), row('쉼2', 'helper', 1), row('일', 'helper', 1, { state: 'busy' }),
		row('리뷰어', 'reviewer', 0), row('질문', 'helper', 1, { questions: 1 }), row('멈춤', 'member', 0, { stalled: true }),
	];
	const names = limit => { const { shown, hidden } = foldSessions(rows, limit); return [shown.map(r => r.id).join(' '), hidden.length]; };
	assert.deepEqual(names(4), ['담당 리뷰어 질문 멈춤', 3]);
	assert.deepEqual(names(5), ['담당 일 리뷰어 질문 멈춤', 2]);
	// 접을 것이 하나뿐이면 다 보인다.
	assert.deepEqual(names(6), [rows.map(r => r.id).join(' '), 0]);
	assert.deepEqual(names(Infinity)[1], 0);
});

// 질문 카드에 고르다 만 답 읽기: 옛 글 초안과 깨진 값에도 카드를 그릴 수 있어야 한다.
const questions = [
	{ id: '1', title: '상자는?', options: [{ value: '1', label: '둥근 상자' }, { value: '2', label: '네모 상자' }] },
	{ id: '2', title: '나무는?', multiple: true, options: [{ value: '1', label: '소나무' }, { value: '2', label: '참나무' }] },
];
const noPick = { values: [], text: '' };
const read = draft => readDraft(typeof draft === 'string' ? draft : JSON.stringify(draft), questions);

test('질문 카드에 고르던 답을 그대로 되살린다', () => {
	const saved = { many: true, picks: { 1: { values: ['2'], text: '' }, 2: { values: ['1', '2'], text: '작게' } } };
	assert.deepEqual(read(saved), saved);
	assert.deepEqual(questions.map(item => hasAnswer(read({ picks: { 2: { values: [], text: ' ' } } }).picks[item.id])), [false, false]);
});

test('질문 카드에 예전에 저장한 글은 첫 질문에 쓰던 글로 읽는다', () => {
	for (const text of ['저녁에', '3', '"급함"', '{지금}', '{"a":1}', '[1,2]', 'null', 'true', '{"picks":null}']) {
		assert.deepEqual(read(text).picks, { 1: { values: [], text }, 2: noPick }, text);
	}
	assert.deepEqual(read('').picks, { 1: noPick, 2: noPick });
});

test('질문 카드의 깨진 초안은 고르지 않은 것으로 본다', () => {
	for (const pick of [null, 5, '글', {}, { values: null, text: null }, { values: 5 }, { values: '12' }, { values: { 0: '1' } }, { values: ['9', 1, null], text: 7 }]) {
		assert.deepEqual(read({ many: '예', picks: { 1: pick, 9: null } }), { many: false, picks: { 1: noPick, 2: noPick } }, JSON.stringify(pick));
	}
	assert.deepEqual(read({ picks: [] }).picks, { 1: noPick, 2: noPick });
});
