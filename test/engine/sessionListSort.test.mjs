import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { sessionSections } from '../../src/renderer/src/lib/sessionListSort.ts';

const sessions = [
	{ id: 'a', name: '세션 10', kind: 'claude', groupId: 'old', createdAt: 3, lastActivityAt: 1, issueKey: 'AI-147' },
	{ id: 'b', name: '세션 2', kind: 'codex', groupId: 'team', createdAt: 1, lastActivityAt: 2, cwd: 'Project' },
	{ id: 'c', name: '가', kind: 'codex', helperOf: 'b', createdAt: 2, lastActivityAt: 3 },
	{ id: 'd', name: '나', kind: 'claude', origin: 'helper', createdAt: 4, lastActivityAt: 4 },
];
const tasks = [
	{ sessionIds: ['b'], closedAt: 9 },
	{ sessionIds: ['a', 'b'], closedAt: 5 },
	{ sessionIds: ['c'], updatedAt: 12 },
];
test('모바일 관리창의 정렬과 묶기 15개 조합은 PC와 같다', () => {
	const code = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8');
	const logic = code.slice(code.indexOf('const boardNames ='), code.indexOf('function renderManage()'));
	const mobile = runInNewContext(logic + '\nboardSections', { isHelperSession: s => !!s.helperOf || s.origin === 'helper' });
	const cards = sessions.map((s, order) => ({ ...s, order, state: ['idle', 'error', 'awake', 'busy'][order],
		pendingQuestions: order === 0 ? 1 : 0, lastClosedAt: [5, 9, 0, 0][order] }));
	const groups = [{ id: 'team', name: '개발', order: 1 }];
	for (const sort of ['priority', 'recent', 'name', 'created', 'closed']) {
		for (const grouping of ['kind', 'custom', 'all']) {
			assert.equal(JSON.stringify(mobile(cards, groups, sort, grouping)),
				JSON.stringify(sessionSections(cards, groups, tasks, sort, grouping, '')), sort + '/' + grouping);
		}
	}
});

const list = (sort, grouping = 'all', query = '') => sessionSections(sessions, [{ id: 'team', name: '팀', order: 1 }], tasks, sort, grouping, query)
	.map(section => [section.name, section.items.map(s => s.id).join('')]);

test('이름은 자연순, 작업과 생성은 최신순, 종료는 세션별 마지막 완료순', () => {
	assert.deepEqual(list('name'), [['', 'cdba']]);
	assert.deepEqual(list('recent'), [['', 'dcba']]);
	assert.deepEqual(list('created'), [['', 'dacb']]);
	assert.deepEqual(list('closed'), [['', 'badc']]);
});

test('도우미는 종류보다 우선하고 검색 후 빈 그룹은 생략한다', () => {
	assert.deepEqual(list('recent', 'kind'), [['Claude', 'a'], ['코덱스', 'b'], ['도우미', 'dc']]);
	assert.deepEqual(list('name', 'kind', 'ai-147'), [['Claude', 'a']]);
	assert.deepEqual(list('name', 'kind', 'project'), [['코덱스', 'b']]);
	assert.deepEqual(list('name', 'kind', '없음'), []);
});

test('기존 그룹과 삭제된 그룹의 세션도 보존한다', () => {
	assert.deepEqual(list('recent', 'custom'), [['팀', 'b'], ['그룹 없음', 'dca']]);
});

test('관리창 상태 우선순은 질문, 상태, 기존 순서를 따르고 다른 정렬 기준과 독립적이다', () => {
	const cards = sessions.map((s, i) => ({ ...s, state: i === 0 ? 'idle' : 'busy', pendingQuestions: i === 1 ? 1 : 0, order: -i }));
	const ids = sort => sessionSections(cards, [], tasks, sort, 'all', '')[0].items.map(s => s.id).join('');
	assert.equal(ids('priority'), 'bdca');
	assert.equal(ids('name'), 'cdba');
	assert.equal(ids('closed'), 'badc');
});
