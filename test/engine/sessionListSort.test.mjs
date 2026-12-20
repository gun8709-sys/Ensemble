import assert from 'node:assert/strict';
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

test('관리창 기본 정렬은 질문, 상태, 기존 순서 순이며 직접 고른 기준이 우선한다', () => {
	const cards = sessions.map((s, i) => ({ ...s, state: i === 0 ? 'idle' : 'busy', pendingQuestions: i === 1 ? 1 : 0, order: -i }));
	const ids = sort => sessionSections(cards, [], tasks, sort, 'all', '')[0].items.map(s => s.id).join('');
	assert.equal(ids('priority'), 'bdca');
	assert.equal(ids('name'), 'cdba');
	assert.equal(ids('closed'), 'badc');
});
