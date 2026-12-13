// 일감의 지금 작업 세션: 일감을 두 번 누르거나 작업 흐름의 세션을 눌러 옮겨 갈 세션 (PC·휴대폰 같은 기준).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled } from './helpers.mjs';

const { taskWorkSession } = await import(compiled('vs/platform/sessionHub/common/taskFlow.js'));

const sessions = entries => new Map(entries.map(([id, issueKey, extra], index) => [id, { id, issueKey, lastActivityAt: index, ...extra }]));

describe('일감의 지금 작업 세션', () => {
	test('이 일감을 든 세션이 있으면 그 가운데 마지막에 붙은 세션 (작업 중)', () => {
		assert.deepEqual(taskWorkSession(['a', 'b', 'c'], 'AI-1', sessions([['a', 'AI-1'], ['b', 'AI-1'], ['c', 'AI-2']])), { id: 'b', working: true });
	});
	test('든 세션이 없고 마지막으로 일한 세션이 쉬고 있으면 그 세션 (쉬는 중)', () => {
		assert.deepEqual(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', undefined], ['b', undefined]])), { id: 'b', working: false });
	});
	test('마지막으로 일한 세션이 다른 일감을 하고 있으면 없다', () => {
		assert.equal(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', undefined], ['b', 'AI-2']])), undefined);
	});
	test('도우미가 뒤에 붙어 같은 일감을 들어도 본 세션으로 간다', () => {
		assert.deepEqual(taskWorkSession(['main', 'helper'], 'AI-1', sessions([['main', 'AI-1'], ['helper', 'AI-1', { helperOf: 'main' }]])), { id: 'main', working: true });
	});
	test('일감을 든 세션이 여럿이면 마지막으로 움직인 세션', () => {
		assert.deepEqual(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', 'AI-1', { lastActivityAt: 50 }], ['b', 'AI-1', { lastActivityAt: 10 }]])), { id: 'a', working: true });
	});
	test('숨긴 세션은 건너뛴다', () => {
		assert.deepEqual(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', 'AI-1'], ['b', 'AI-1', { hidden: true }]])), { id: 'a', working: true });
		assert.deepEqual(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', undefined], ['b', undefined, { hidden: true }]])), { id: 'a', working: false });
		assert.equal(taskWorkSession(['a'], 'AI-1', sessions([['a', 'AI-1', { hidden: true }]])), undefined);
	});
	test('쉬는 세션은 마지막으로 움직인 세션이 일감 없이 쉴 때만', () => {
		assert.equal(taskWorkSession(['a', 'b'], 'AI-1', sessions([['a', 'AI-2', { lastActivityAt: 90 }], ['b', undefined, { lastActivityAt: 10 }]])), undefined);
	});
	test('닫힌 세션은 건너뛰고 남은 세션 가운데 마지막을 본다', () => {
		assert.deepEqual(taskWorkSession(['a', 'gone'], 'AI-1', sessions([['a', undefined]])), { id: 'a', working: false });
		assert.equal(taskWorkSession(['gone'], 'AI-1', sessions([])), undefined);
	});
});
