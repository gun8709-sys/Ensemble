// 휴대폰 화면이 긴 대화를 나누어 받아 잇는 일: 최근 글, 찾은 글 둘레, 이전·다음 대화 더 보기.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const code = src.slice(src.indexOf('	const TALK_MORE'), src.indexOf('	let waitAbort = null;'));

/** 대화가 count 개 있는 PC 와, 그 대화를 연 휴대폰. */
function open(count, { oldPc = false } = {}) {
	const talk = [];
	const come = more => { for (let i = 0; i < more; i++) talk.push({ id: 'e' + talk.length, type: 'assistant', text: '글' }); };
	come(count);
	const state = { sessionId: 's', lastHash: '#/s/s', talk: null, chatFind: null, rev: 0 };
	const positions = new Map();
	const view = { atEnd: true, slow: false };
	const late = [];
	const api = async (path, { around, start, end = talk.length }) => {
		assert.equal(path, '/api/history');
		const total = talk.length;
		if (view.slow) await new Promise(resolve => late.push(resolve));
		if (oldPc) return { rev: total, total, entries: talk.slice(-150) };
		const at = talk.findIndex(entry => entry.id === around);
		const from = Math.max(0, at >= 0 ? at - 40 : start ?? end - 150);
		const to = Math.min(total, at >= 0 ? from + 150 : end);
		const cut = Math.max(from, to - 1000);
		return { rev: total, total, start: cut, end: to, entries: talk.slice(cut, to) };
	};
	const phone = new Function('state', 'positions', 'api', 'renderEntries', 'showFound', 'chatAtEnd', 'toast', 'NetworkError', 'chatBox', code + '\nreturn { loadHistory, moreTalk, showLatest, talkApart, leave() { state.talk = talkMove = null; } };')(
		state, positions, api, () => {}, () => {}, () => view.atEnd && !phone.talkApart(), message => assert.fail(message), class extends Error { }, null);
	/** 보이는 글의 처음과 끝 번호. 사이에 빠지거나 겹친 글이 없는지도 본다. */
	const seen = () => {
		const ids = state.entries.map(entry => Number(entry.id.slice(1)));
		assert.deepEqual(ids, ids.map((_, i) => ids[0] + i), '글이 빠짐없이 차례로 이어진다');
		assert.deepEqual([state.talk.start, state.talk.end, state.talk.total], [ids[0], ids.at(-1) + 1, talk.length]);
		return [ids[0], ids.at(-1)];
	};
	/** 느린 연결에서 보낸 요청들의 응답이 온다. 받은 요청의 수를 돌려준다. */
	const arrive = async () => {
		const count = late.length;
		late.splice(0).forEach(resolve => resolve());
		await new Promise(resolve => setImmediate(resolve));
		return count;
	};
	return { ...phone, talk, state, positions, view, come, seen, arrive };
}

test('맨 끝을 보고 있으면 최근 글만 두고 새 글을 따라간다', async () => {
	const phone = open(400);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [250, 399]);
	phone.come(5);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [255, 404]);
});

test('앞부분을 읽는 중이면 보던 대화가 남고 그 뒤에 새 글이 이어진다', async () => {
	const phone = open(400);
	await phone.loadHistory();
	phone.view.atEnd = false;
	phone.come(5);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [250, 404]);
	await phone.moreTalk(true);
	phone.come(5);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [150, 409]);
	phone.view.atEnd = true;
	phone.come(5);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [265, 414], '끝까지 내려오면 다시 최근 글만 둔다');
});

test('찾은 글 둘레를 읽는 동안에는 새 글이 와도 그대로이고, 다음 대화를 이어 받거나 최신으로 간다', async () => {
	const phone = open(600);
	phone.state.chatFind = { at: 'e100' };
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [60, 209], '일감에서 찾아 온 글부터 연다');
	assert.ok(phone.talkApart());
	phone.come(3);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [60, 209]);
	await phone.moreTalk(false);
	await phone.moreTalk(true);
	assert.deepEqual(phone.seen(), [0, 309]);
	await phone.showLatest();
	assert.deepEqual(phone.seen(), [453, 602]);
	assert.ok(!phone.talkApart());
});

test('새 글이 한꺼번에 많이 와 사이가 비면 보던 대화만 다시 받고 새 글과 떨어진 채로 둔다', async () => {
	const phone = open(400);
	await phone.loadHistory();
	phone.view.atEnd = false;
	phone.talk[399] = { ...phone.talk[399], text: '마저 쓴 글' };
	phone.come(200);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [250, 399]);
	assert.ok(phone.talkApart());
	assert.equal(phone.state.entries.at(-1).text, '마저 쓴 글', '쓰다 만 답이 남지 않는다');
});

test('읽다가 나간 대화를 다시 열면 그때 보이던 범위를 받는다', async () => {
	const phone = open(1200);
	const reopen = async talk => {
		phone.state.talk = null;
		phone.positions.set('#/s/s', { top: 1, talk });
		await phone.loadHistory();
		return phone.seen();
	};
	assert.deepEqual(await reopen({ start: 700, end: undefined }), [700, 1199], '그 뒤에 온 새 글까지 잇는다');
	assert.deepEqual(await reopen({ start: 60, end: 210 }), [60, 209], '새 글과 떨어져 있었으면 떨어진 채로 연다');
	assert.ok(phone.positions.has('#/s/s'));
	assert.deepEqual(await reopen({ start: 100, end: undefined }), [200, 1199]);
	assert.ok(!phone.positions.has('#/s/s'), '보던 자리까지 받지 못했으면 최근 글을 보인다');
});

test('질문 카드의 대화 열기는 그 질문이 있는 자리부터 받고, 다른 세션의 자리는 쓰지 않는다', async () => {
	const phone = open(600);
	phone.state.seek = { sessionId: 's', entryId: 'e100' };
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [60, 209]);
	const other = open(600);
	other.state.seek = { sessionId: '다른 세션', entryId: 'e100' };
	await other.loadHistory();
	assert.deepEqual(other.seen(), [450, 599]);
});

test('아주 많이 이어 받으면 보던 곳의 반대쪽부터 버린다', async () => {
	const phone = open(3000);
	await phone.loadHistory();
	for (let i = 0; i < 10; i++) await phone.moreTalk(true);
	assert.deepEqual(phone.seen(), [1850, 2849]);
	await phone.moreTalk(false);
	assert.deepEqual(phone.seen(), [1950, 2949]);
	await phone.moreTalk(false);
	phone.view.atEnd = false;
	phone.come(60);
	await phone.loadHistory();
	assert.deepEqual(phone.seen(), [2000, 2999], '읽는 동안 쌓이는 새 글도 끝없이 잇지 않는다');
});

test('새 글이 오가는 사이에 눌러도 이전 대화가 붙고, 그동안 온 새 글도 빠지지 않는다', async () => {
	const phone = open(400);
	await phone.loadHistory();
	phone.view.atEnd = false;
	phone.view.slow = true;
	phone.come(2);
	const waits = [phone.loadHistory(), phone.moreTalk(true)];
	phone.come(3);
	waits.push(phone.loadHistory());
	assert.equal(await phone.arrive(), 2, '누른 것을 받는 동안에는 새 글을 묻지 않는다');
	const { talk, rev } = phone.state;
	assert.deepEqual([talk.start, talk.end, phone.talkApart(), rev], [150, 400, false, 400], '새 글과 이어진 채이고, 새 글은 아직 받지 않은 것으로 남는다');
	assert.equal(await phone.arrive(), 1);
	await Promise.all(waits);
	assert.deepEqual([phone.seen(), phone.state.rev], [[150, 404], 405]);
});

test('다른 대화를 열면 앞 대화에서 누른 것을 기다리지 않고, 늦게 온 응답도 붙이지 않는다', async () => {
	const phone = open(400);
	await phone.loadHistory();
	phone.view.slow = true;
	const more = phone.moreTalk(true);
	phone.leave();
	const opened = phone.loadHistory();
	assert.equal(await phone.arrive(), 2);
	await Promise.all([more, opened]);
	assert.deepEqual(phone.seen(), [250, 399]);
});

test('범위를 모르는 옛 PC 에서는 최근 글만 보이고 더 보기 단추가 없다', async () => {
	const phone = open(400, { oldPc: true });
	for (const more of [0, 5]) {
		phone.come(more);
		await phone.loadHistory();
		const { start, end, total, entries } = phone.state.talk;
		assert.deepEqual([start, end, total, entries.at(-1).id], [0, 150, 150, 'e' + (399 + more)]);
	}
});
