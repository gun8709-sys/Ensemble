import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8');
const handlers = src.slice(src.indexOf('const strokes = [];', src.indexOf('function feedbackPanel(')), src.indexOf("const row = el('div', 'feedback-input')"));

test('피드백 핀치로 확대하고 옮겨도 기존 획과 전체 프레임 좌표를 유지한다', () => {
	const events = {}, buttons = {};
	const area = {
		clientWidth: 300, clientHeight: 200,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 200 }),
		setPointerCapture() {},
		addEventListener(type, fn) { events[type] = fn; },
	};
	const canvas = {
		width: 600, height: 400, offsetWidth: 300, offsetHeight: 200, style: {},
		getBoundingClientRect: () => area.getBoundingClientRect(),
	};
	const ctx = new Proxy({}, { get: () => () => {} });
	const button = (_, label, fn) => (buttons[label] = { click: fn });
	const run = new Function('area', 'canvas', 'ctx', 'button', 'ResizeObserver',
		"const tools={append(){},appendChild(){}}, base={}, size={value:4}, color='red', MAX_ZOOM=8;\n" + handlers + '\nreturn strokes;');
	const strokes = run(area, canvas, ctx, button, class { observe() {} });
	const point = (type, id, x, y = 100) => events['pointer' + type]({ pointerId: id, button: 0, target: canvas, clientX: x, clientY: y });
	point('down', 1, 20);
	point('up', 1);
	point('down', 2, 100);
	point('move', 2, 90);
	point('down', 3, 190);
	point('move', 3, 290);
	assert.equal(canvas.style.transform, 'translate(60px,0px) scale(2)');
	point('move', 2, 50);
	point('move', 3, 250);
	assert.equal(canvas.style.transform, 'translate(20px,0px) scale(2)');
	point('cancel', 3);
	point('move', 2, 40);
	point('up', 2);
	assert.equal(strokes.length, 1);
	canvas.getBoundingClientRect = () => ({ left: -130, top: -100, width: 600, height: 400 });
	point('down', 4, 170);
	point('up', 4);
	assert.deepEqual(strokes[1].points, [{ x: 300, y: 200 }]);
	assert.equal(strokes[1].width, 4);
	buttons['되돌리기'].click();
	assert.equal(strokes.length, 1);
	buttons['원래 크기'].click();
	assert.equal(canvas.style.transform, 'translate(0px,0px) scale(1)');
});
