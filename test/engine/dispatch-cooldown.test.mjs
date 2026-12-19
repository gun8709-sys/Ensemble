import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDispatch } from '../../.test-out/core/sessionHub/common/sessionDispatch.js';

const now = 1_800_000_000_000;
const cutoff = now - 6 * 60 * 60 * 1000;
const session = {
	id: 'recent', name: '결제 오류 수정', state: 'awake', pendingQuestions: 0,
	keepAwake: false, hidden: false, lastActivityAt: now, lastWorkAt: now,
};
const request = '날씨 지도 만들기';

test('마지막 작업에서 정확히 6시간이 지나면 새 일을 자동 배정한다', t => {
	t.mock.method(Date, 'now', () => now);
	for (const [lastWorkAt, expected] of [[cutoff + 1, 'new'], [cutoff, 'idle'], [cutoff - 1, 'idle'], [undefined, 'idle']]) {
		assert.equal(planDispatch(request, [{ ...session, lastWorkAt }]).route, expected, String(lastWorkAt));
	}
});

test('방금 일감이 끝난 세션보다 오래 쉰 세션에 새 일을 맡긴다', t => {
	t.mock.method(Date, 'now', () => now);
	const recent = { ...session, issueKey: 'AI-83', taskDone: true };
	const other = { ...session, id: 'other', name: '문서 번역', state: 'idle', lastWorkAt: cutoff };
	assert.equal(planDispatch(request, [recent, other]).sessionId, other.id);
});

test('6시간 안에도 하던 일을 이어가거나 일감 키와 이름으로 직접 지정할 수 있다', t => {
	t.mock.method(Date, 'now', () => now);
	const recent = { ...session, issueKey: 'AI-83', taskDone: true };
	for (const text of ['결제 화면 다시 확인', 'AI-83 이어서 해줘', '결제 오류 수정 세션에 날씨 지도 만들기 맡겨줘']) {
		const plan = planDispatch(text, [recent]);
		assert.equal(plan.route, 'continue', text);
		assert.equal(plan.sessionId, recent.id, text);
	}
});
