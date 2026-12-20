import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatHistoryLifetime } from '../../.test-out/shared/chatHistoryLifetime.js';

const delayMs = 100;

function setup(t) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const evicted = [];
	const lifetime = createChatHistoryLifetime((id) => evicted.push(id), delayMs);
	return { lifetime, evicted };
}

test('StrictMode에서 패널을 바로 다시 열면 열린 세션을 보존한다', (t) => {
	const { lifetime, evicted } = setup(t);
	const release = lifetime.retain('A');
	release();
	lifetime.retain('A');
	t.mock.timers.tick(delayMs * 2);
	assert.deepEqual(evicted, []);
});

test('A에서 B로 이동한 뒤 A로 돌아오면 B만 만료된다', (t) => {
	const { lifetime, evicted } = setup(t);
	const leaveA = lifetime.retain('A');
	leaveA();
	const leaveB = lifetime.retain('B');
	t.mock.timers.tick(delayMs - 1);
	leaveB();
	lifetime.retain('A');
	t.mock.timers.tick(1);
	assert.deepEqual(evicted, []);
	t.mock.timers.tick(delayMs - 1);
	assert.deepEqual(evicted, ['B']);
});

test('떠난 대화는 유예 시간이 지난 뒤 한 번만 만료된다', (t) => {
	const { lifetime, evicted } = setup(t);
	const release = lifetime.retain('A');
	t.mock.timers.tick(delayMs * 2);
	release();
	t.mock.timers.tick(delayMs - 1);
	assert.deepEqual(evicted, []);
	t.mock.timers.tick(1);
	assert.deepEqual(evicted, ['A']);
	t.mock.timers.tick(delayMs * 2);
	assert.deepEqual(evicted, ['A']);
});
