// 휴대폰 화면의 뒤로 단추: 언제나 바로 앞 화면으로 돌아간다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const code = src.slice(src.indexOf("const TRAIL_KEY"), src.indexOf('	function route() {'));

function open(store = {}) {
	const entries = [{ hash: '#/', state: null }];
	let at = 0;
	const location = {
		get hash() { return entries[at].hash; },
		set hash(hash) { if (hash !== entries[at].hash) { entries.splice(++at, Infinity, { hash, state: null }); app.followTrail(hash); } },
	};
	const history = {
		get state() { return entries[at].state; },
		replaceState(state) { entries[at].state = state; },
		back() { app.followTrail(entries[--at].hash); },
	};
	const sessionStorage = { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } };
	const app = new Function('location', 'history', 'sessionStorage', code + '\nreturn { followTrail, goBack, backTarget, leaveNew };')(location, history, sessionStorage);
	return { store, app, replace(hash) { app.leaveNew(); entries[at] = { hash, state: null }; app.followTrail(hash); return this; }, depth: () => at, go(...hashes) { for (const hash of hashes) location.hash = hash; return this; }, find(hash) { entries.splice(++at, Infinity, { hash, state: null }); app.followTrail(hash, true); return this; }, back(fallback = '#/') { app.goBack(fallback); return location.hash; }, system() { history.back(); return location.hash; } };
}

test('일감 상세에서 연 대화는 그 일감 상세로, 다음은 보드로 돌아간다', () => {
	const t = open().go('#/tasks', '#/t/AI-1', '#/s/a');
	assert.equal(t.back(), '#/t/AI-1');
	assert.equal(t.back('#/tasks'), '#/tasks');
	assert.equal(t.depth(), 1); // 기록을 되감아 휴대폰의 뒤로 가기가 다시 대화로 가지 않는다
});

test('일감 → 대화 → 보고 → 다른 대화를 거슬러 차례로 돌아가고 맴돌지 않는다', () => {
	const t = open().go('#/tasks', '#/t/AI-1', '#/s/a', '#/r/r1', '#/s/b');
	assert.deepEqual([t.back(), t.back(), t.back(), t.back()], ['#/r/r1', '#/s/a', '#/t/AI-1', '#/tasks']);
	const loop = open().go('#/tasks', '#/t/AI-1', '#/s/a', '#/r/r1', '#/s/a');
	assert.equal(loop.back(), '#/t/AI-1');
});

test('일감에서 찾은 글을 보러 이미 지나온 대화로 가도, 뒤로 가면 그 일감이다', () => {
	const t = open().go('#/sessions', '#/s/a', '#/t/AI-1').find('#/s/a');
	assert.deepEqual([t.back(), t.back(), t.back()], ['#/t/AI-1', '#/s/a', '#/sessions']);
	const again = open().go('#/sessions', '#/s/a', '#/t/AI-1').find('#/s/a').go('#/t/AI-1');
	assert.deepEqual([again.back(), again.back(), again.back(), again.back()], ['#/s/a', '#/t/AI-1', '#/s/a', '#/sessions'], '온 길을 거슬러 처음까지 간다');
});

test('휴대폰의 뒤로 가기와 단추를 섞어 써도 바로 앞 화면이다', () => {
	const t = open().go('#/tasks', '#/t/AI-1', '#/s/a', '#/r/r1');
	assert.equal(t.system(), '#/s/a');
	assert.equal(t.back(), '#/t/AI-1');
});

test('새 세션 화면은 건너뛰고, 화면을 새로 읽어도 온 곳을 기억한다', () => {
	assert.equal(open().go('#/t/AI-1', '#/new', '#/s/a').back('#/sessions'), '#/t/AI-1');
	const { store } = open().go('#/tasks', '#/t/AI-1', '#/s/a');
	const again = open(store);
	again.app.followTrail('#/s/a');
	assert.equal(again.app.backTarget('#/'), '#/t/AI-1');
});

test('지나온 화면이 없으면 그 화면의 목록으로 간다', () => {
	assert.equal(open().app.backTarget('#/tasks'), '#/tasks');
});

test('탭으로 옮겼다가 휴대폰의 뒤로 가기로 돌아와도 온 길이 남는다', () => {
	const t = open().go('#/tasks', '#/t/AI-1', '#/s/a', '#/sessions');
	assert.equal(t.system(), '#/s/a');
	assert.equal(t.back(), '#/t/AI-1');
	assert.equal(t.back(), '#/tasks');
});

test('새로 만든 대화에서 돌아온 뒤 휴대폰의 뒤로 가기가 그 대화로 되튀지 않는다', () => {
	const t = open().go('#/tasks', '#/t/AI-1', '#/new').replace('#/s/new1');
	assert.equal(t.back(), '#/t/AI-1');
	assert.equal(t.system(), '#/tasks');
});
