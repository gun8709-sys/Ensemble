// 태블릿·PC 모드 일감 흐름 그래프의 확대·축소: 배율 한계, 기준점 유지, 그래프 밖·좁은 화면 제외.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8');
const code = src.slice(src.indexOf("const TASK_ZOOM_KEY"), src.indexOf('/** 잘못 만들어진 일감을 지운다.'));

function setup({ wide = true, saved = null, above = 0 } = {}) {
	const events = {}, store = {}, label = { setAttribute(name, value) { this[name] = value; } }, drawn = [];
	const page = {
		scrollTop: 100,
		getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 600, width: 800, height: 600 }),
		querySelector: () => wrap,
		addEventListener: (type, fn) => { events[type] = fn; },
	};
	// 그래프 밖(outside)의 요소만 그래프에 들지 않는다.
	const wrap = {
		scrollLeft: 0,
		contains: target => target !== 'outside',
		getBoundingClientRect: () => ({ ...body.getBoundingClientRect(), left: 0, width: 800 }),
	};
	const body = wrap.firstElementChild = {
		style: { zoom: '1' },
		contains: () => false,
		getBoundingClientRect() { const top = above - page.scrollTop, height = 2000 * Number(body.style.zoom); return { left: -wrap.scrollLeft, top, bottom: top + height, width: 800 * Number(body.style.zoom), height }; },
	};
	const view = { page, bar: { querySelector: () => label } };
	const api = new Function('taskPage', 'isWide', 'localStorage', 'document', 'scheduleTaskEdges', 'setTimeout', 'clearTimeout', 'drawTask',
		code + '\nreturn { setTaskZoom, bindTaskZoom, zoom: () => taskZoom };')(
		view, () => wide, { getItem: () => saved, setItem: (key, value) => { store[key] = value; } }, { elementFromPoint: () => null }, () => {}, fn => fn(), () => {}, item => drawn.push(item));
	api.bindTaskZoom(view);
	const touch = (type, ...points) => send(type, true, points);
	const send = (type, cancelable, points, ...targets) => {
		const event = { touches: points.map(([clientX, clientY], i) => ({ clientX, clientY, target: targets[i] ?? targets[0] })), cancelable, prevented: false, preventDefault() { this.prevented = true; } };
		events[type](event);
		return event;
	};
	return { ...api, view, drawn, send, page, wrap, body, store, label, events, touch };
}

test('두 손가락으로 벌리면 그 자리를 지키며 확대하고 배율을 기억한다', () => {
	const t = setup();
	assert.ok(t.touch('touchstart', [300, 200], [400, 200]).prevented);
	assert.ok(t.touch('touchmove', [250, 200], [450, 200]).prevented);
	assert.equal(t.zoom(), 2);
	assert.equal(t.page.scrollTop, 400); // 손가락 아래 내용 (100+200)*2 가 화면 y 200 에 그대로
	assert.equal(t.wrap.scrollLeft, 350); // 가로도 350*2 가 화면 x 350 에 그대로. 스크롤 칸은 배율 밖이라 배율로 나누지 않는다
	assert.equal(t.label.textContent, '200%');
	assert.equal(t.store['ens-task-zoom'], '2');
	t.touch('touchend', [250, 200]);
	assert.ok(!t.touch('touchmove', [250, 100]).prevented); // 한 손가락 스크롤은 막지 않는다
	assert.equal(t.zoom(), 2);
});

test('배율은 50~250% 안에 머물고 잘못 저장된 값은 100% 로 연다', () => {
	const t = setup({ saved: 'x' });
	assert.equal(t.zoom(), 1);
	t.setTaskZoom(9);
	assert.equal(t.zoom(), 2.5);
	t.setTaskZoom(0);
	assert.equal(t.zoom(), 0.5);
});

test('Ctrl+휠만 확대하고, 좁은 휴대폰 화면에서는 바꾸지 않는다', () => {
	const wheel = (t, ctrlKey, target) => {
		let prevented = false;
		t.events.wheel({ ctrlKey, target, deltaY: -100, clientX: 0, clientY: 0, preventDefault() { prevented = true; } });
		return prevented;
	};
	const wide = setup();
	assert.ok(!wheel(wide, false));
	assert.equal(wide.zoom(), 1);
	assert.ok(wheel(wide, true));
	assert.ok(wide.zoom() > 1);
	const outside = setup();
	assert.ok(wheel(outside, true, 'outside')); // 브라우저가 화면 전체를 키우지 않게 막기만 한다
	assert.equal(outside.zoom(), 1);
	const phone = setup({ wide: false });
	assert.deepEqual(phone.events, {});
	phone.setTaskZoom(2);
	assert.equal(phone.zoom(), 1);
});

test('그래프 밖에서 벌리면 배율을 바꾸지 않는다', () => {
	const t = setup();
	assert.ok(!t.send('touchstart', true, [[300, 200], [400, 200]], 'outside').prevented);
	assert.ok(!t.send('touchmove', true, [[250, 200], [450, 200]], 'outside').prevented);
	assert.equal(t.zoom(), 1);
	assert.equal(t.page.scrollTop, 100);
});

test('두 손가락이 모두 그래프 안이어야 벌린다', () => {
	for (const targets of [['outside', 'card'], ['card', 'outside']]) {
		const t = setup();
		assert.ok(!t.send('touchstart', true, [[300, 200], [400, 200]], ...targets).prevented);
		t.send('touchmove', true, [[250, 200], [450, 200]], ...targets);
		assert.equal(t.zoom(), 1);
	}
});

test('한 손가락을 댄 사이 다시 그려 그 요소가 떨어져 나가도 둘째 손가락을 대면 벌어진다', () => {
	const t = setup(), gone = { isConnected: false };
	t.wrap.contains = target => target === 'card';
	assert.ok(t.send('touchstart', true, [[300, 200], [400, 200]], gone, 'card').prevented);
	t.send('touchmove', true, [[250, 200], [450, 200]], gone, 'card');
	assert.equal(t.zoom(), 2);
});

test('머리줄 단추는 화면에 보이는 그래프의 가운데를 지킨다', () => {
	const t = setup({ above: 200 }); // 요약이 위 200px 을 차지해 그래프는 200~600 이 보인다
	t.page.scrollTop = 0;
	t.setTaskZoom(2);
	assert.equal(t.page.scrollTop, 200); // y 400 에 있던 내용 200*2 가 그대로
	assert.equal(t.wrap.scrollLeft, 400);
});

test('스크롤 중에 시작한 벌리기는 브라우저가 옮긴 만큼을 또 옮기지 않는다', () => {
	const t = setup();
	t.send('touchstart', false, [[300, 200], [400, 200]]);
	const move = t.send('touchmove', false, [[300, 260], [400, 260]]);
	assert.ok(!move.prevented);
	assert.equal(t.page.scrollTop, 100);
	t.touch('touchmove', [300, 200], [400, 200]);
	assert.equal(t.page.scrollTop, 160); // 막을 수 있을 때는 손가락을 직접 따라간다
});

test('벌리는 동안 다시 그리기를 미루고 손을 떼면 한 번 그린다', () => {
	assert.match(src, /function drawTask\(view\) \{[^}]*if \(view\.pinching\) \{\s*view\.redraw = true;\s*return;/);
	const t = setup();
	t.touch('touchstart', [300, 200], [400, 200]);
	assert.equal(t.view.pinching, true);
	t.view.redraw = true;
	t.touch('touchmove', [250, 200], [450, 200]);
	assert.equal(t.drawn.length, 0);
	t.touch('touchend', [250, 200]);
	t.touch('touchend');
	assert.equal(t.view.pinching, false);
	assert.deepEqual(t.drawn, [t.view]);
});
