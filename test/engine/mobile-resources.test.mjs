// 휴대폰의 PC 리소스 자세히: 리소스 제한 토글이 누른 대로 보이고, 화면을 옮기면 닫힌다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const code = src.slice(src.indexOf('	const resources = {'), src.indexOf('	/** 설정: PC 리소스와 리소스 제한. */'));

/** 화면 요소 흉내. 만든 순서대로 아이를 담고, 이름과 클래스로 찾는다. */
function el(tag, className, text) {
	const node = {
		tag, className: className ?? '', children: [], dataset: {}, style: {}, listeners: {},
		set textContent(value) { this.children = value === '' ? [] : [value]; }, get textContent() { return this.children.map(child => child.textContent ?? child).join(''); },
		append(...items) { this.children.push(...items); }, appendChild(item) { this.children.push(item); return item; },
		addEventListener(name, listener) { this.listeners[name] = listener; },
		all() { return this.children.flatMap(child => child.all ? [child, ...child.all()] : []); },
		querySelectorAll(selector) { return this.all().filter(child => selector.startsWith('.') ? child.className.split(' ').includes(selector.slice(1)) : child.tag === selector); },
		querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
	};
	if (text !== undefined && text !== null) { node.textContent = text; }
	return node;
}

function open() {
	const answers = [], topUsage = el('div'), root = el('div');
	const api = url => new Promise((resolve, reject) => answers.push({ url, resolve, reject }));
	const phone = new Function('state', 'api', 'el', 'topUsage', 'root', 'toast', 'document', 'setTimeout', 'clearTimeout', 'sizeTopUsage', 'topStat', 'ofModule', 'tip', 'drawTopUsage',
		code + '\nreturn { resources, resourceDetail, pollResources };')(
		{ snapshot: { resources: true } }, api, el, topUsage, root, () => {}, { hidden: false, addEventListener() {} }, () => 1, () => {}, () => {}, () => el('span'), (_id, node) => node, node => node, () => {});
	const answer = (throttle, waiting = 0) => ({ throttle, waiting, limit: 90, busiest: { key: 'cpu', percent: 95 }, parts: [{ key: 'cpu', label: 'CPU', percent: 95, detail: '8코어' }] });
	return { ...phone, topUsage, answers, answer, settle: () => new Promise(resolve => setImmediate(resolve)) };
}

test('토글을 누르고 답을 기다리는 사이 온 옛 값이 누른 것을 되돌려 보이지 않는다', async () => {
	const phone = open();
	phone.resources.data = phone.answer(false);
	const box = phone.topUsage.appendChild(phone.resourceDetail('usage-detail'));
	const toggle = box.querySelector('input');
	void phone.pollResources();
	toggle.checked = true;
	void toggle.listeners.change();
	assert.deepEqual(phone.answers.map(item => item.url), ['/api/resources', '/api/resources/throttle']);
	phone.answers[0].resolve(phone.answer(false));
	await phone.settle();
	assert.deepEqual([toggle.checked, toggle.disabled], [true, true], '누른 뒤 도착한 앞선 물음의 답은 쓰지 않는다');
	const again = phone.resourceDetail('usage-detail').querySelector('input');
	assert.deepEqual([again.checked, again.disabled], [true, true], '그사이 띠를 다시 그려도 누른 대로다');
	phone.answers[1].resolve(phone.answer(true));
	await phone.settle();
	assert.deepEqual([toggle.checked, toggle.disabled], [true, false]);
});

test('바꾸지 못하면 원래 값으로 돌아가고 다시 누를 수 있다', async () => {
	const phone = open();
	phone.resources.data = phone.answer(false);
	const toggle = phone.topUsage.appendChild(phone.resourceDetail('usage-detail')).querySelector('input');
	toggle.checked = true;
	void toggle.listeners.change();
	phone.answers[0].reject(new Error('끊김'));
	await phone.settle();
	assert.deepEqual([toggle.checked, toggle.disabled], [false, false]);
});

test('다른 화면으로 옮기면 AI 사용량처럼 리소스 자세히도 닫는다', () => {
	const route = src.slice(src.indexOf('	function route()'), src.indexOf('	function renderForSnapshot()'));
	assert.match(route, /state\.usageOpen\.clear\(\); \}\n\t\tresources\.open = false;\n\t\tdrawTopUsage\(\);/);
});
