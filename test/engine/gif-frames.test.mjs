import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 휴대폰 화면(app.js)의 GIF 재생기를 소스에서 떼어, 크로미움처럼 장면을 쌓는 흉내 디코더로 돌린다.
const src = readFileSync(new URL('../../resources/ensemble-mobile/app.js', import.meta.url), 'utf8');
const cut = (from, to) => {
	const start = src.indexOf(from);
	assert.ok(start >= 0, from);
	return src.slice(start, src.indexOf(to, start));
};
const settle = async () => {
	for (let i = 0; i < 60; i++) {
		await Promise.resolve();
	}
};

function player({ width = 1920, height = 1080, count = 200, duration = 50000, item = { src: '/remote/file?name=a.gif' }, decodeGate } = {}) {
	const timers = [];
	const state = { peak: 0, open: 0, timers, decoders: [] };
	class ImageDecoder {
		constructor() {
			Object.assign(this, { tracks: { ready: Promise.resolve(), selectedTrack: { frameCount: count } }, kept: new Set(), last: 0, inOrder: true, closed: false });
			state.decoders.push(this);
		}
		async decode({ frameIndex }) {
			await decodeGate?.();
			assert.equal(this.closed, false, '닫은 디코더로 풀지 않는다');
			this.inOrder &&= frameIndex === this.last || frameIndex === (this.last + 1) % count;
			if (this.inOrder) {
				this.kept.clear();
			}
			this.last = frameIndex;
			this.kept.add(frameIndex);
			state.peak = Math.max(state.peak, state.decoders.reduce((sum, decoder) => sum + (decoder.closed ? 0 : decoder.kept.size), 0) * width * height * 4);
			state.open++;
			return { image: { displayWidth: width, displayHeight: height, duration, close: () => state.open-- } };
		}
		close() {
			this.closed = true;
		}
	}
	const node = tag => {
		const on = {};
		return {
			tag, on, width: 0, height: 0, setAttribute() {}, append() {}, after() {}, remove() {}, replaceChildren() {}, replaceWith() {},
			getContext: () => ({ clearRect() {}, drawImage() {} }), addEventListener: (type, fn) => { on[type] = fn; }, click() {
				if (!this.disabled) {
					on.click();
				}
			},
		};
	};
	const made = [];
	const el = (tag, className) => made[made.push(Object.assign(node(tag), { className })) - 1];
	const button = (className, text, click) => {
		const made = Object.assign(el('button', className), { text });
		made.on.click = click;
		return made;
	};
	const feedback = node('button');
	const image = Object.assign(node('img'), { alt: '', naturalWidth: width });
	const run = new Function('ImageDecoder', 'el', 'button', 'iconButton', 'svgIcon', 'tip', 'feedback', 'image', 'item', 'moduleOn', 'setTimeout', 'clearTimeout', 'fetch', 'saved',
		`let gif = null, target = image, editor = null; const controls = el('div'), apply = () => {}, togglePlay = () => gif.toggle();
		${cut('async function mediaBytes(', '\n\t/** 크게 볼 때 두 번 톡')}
		${cut('const openGif = ', '\n\t\tconst show = i =>')}
		openGif(item, image); return { gif: () => gif, mediaBytes };`);
	const blocked = src => {
		if (/^(data|blob):/.test(src)) {
			throw new TypeError('화면 정책(connect-src)이 막음');
		}
		return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
	};
	const view = run(ImageDecoder, el, button, (icon, label, click) => button('', label, click), () => '', () => {}, feedback, image, item, () => true,
		(fn, ms) => timers.push({ fn, ms }) - 1, id => { delete timers[id]; }, async src => blocked(src),
		{ files: new Map([['k', { url: 'blob:x', blob: new Blob([new Uint8Array([71, 73, 70])]) }]]) });
	return {
		state, feedback, view,
		slider: made.find(each => each.className === 'viewer-seek'), number: made.find(each => each.className === 'viewer-time'),
		back: made.find(each => each.text === '‹'), forward: made.find(each => each.text === '›'), play: made.find(each => each.text === '일시정지'),
		seek(to) { this.slider.value = String(to); this.slider.on.input(); },
		/** 예약된 다음 장면을 n 번 넘긴다. */
		async tick(n = 1) {
			for (let i = 0; i < n; i++) {
				const id = timers.findLastIndex(Boolean);
				const { fn } = timers[id];
				delete timers[id];
				fn();
				await settle();
			}
		},
	};
}

test('화면 정책이 fetch 를 막는 첨부(data:)와 받아 둔 보고 파일(blob:)의 GIF 도 프레임으로 나눈다', async () => {
	for (const item of [{ src: 'data:image/gif;base64,R0lG' }, { src: 'blob:x' }]) {
		const p = player({ item });
		await settle();
		await new Promise(done => setImmediate(done));
		await settle();
		assert.equal(p.number.textContent, '1 / 200 프레임', item.src);
		assert.deepEqual([...new Uint8Array(await p.view.mediaBytes(item.src))], [71, 73, 70]);
	}
});

test('뒤로 간 뒤 이어 틀거나 오래 끌어도 풀어 둔 장면이 쌓이지 않는다', async () => {
	const p = player();
	await settle();
	await p.tick(30);
	p.back.click();
	await settle();
	p.play.click();
	await settle();
	await p.tick(420);
	for (let i = 0; i < 120; i++) {
		p.seek(1 + i * 53 % 200);
		await settle();
	}
	assert.ok(p.state.peak < 160 * 1024 * 1024, `가장 많을 때 ${Math.round(p.state.peak / 1048576)}MB`);
	assert.equal(p.state.open, 0, '푼 장면을 모두 닫는다');
	assert.equal(p.state.decoders.filter(decoder => !decoder.closed).length, 1);
});

test('10ms 이하로 적힌 GIF 는 브라우저의 그림처럼 100ms 로 튼다', async () => {
	for (const [duration, ms] of [[0, 100], [10000, 100], [20000, 20], [500000, 500]]) {
		const p = player({ duration });
		await settle();
		assert.equal(p.state.timers.findLast(Boolean).ms, ms, String(duration));
	}
});

test('장면을 찾는 중에 재생 단추를 두 번 눌러도 피드백 단추가 막힌 채 남지 않는다', async () => {
	let hold;
	const p = player({ decodeGate: () => hold });
	await settle();
	await p.tick(9);
	let open;
	hold = new Promise(done => { open = done; });
	p.seek(3);
	assert.equal(p.feedback.disabled, true);
	p.play.click();
	p.play.click();
	hold = undefined;
	open();
	await settle();
	assert.deepEqual([p.number.textContent, p.slider.value, p.feedback.disabled], ['10 / 200 프레임', '10', false]);
});

test('처음·끝 장면의 넘김 단추는 멈춰 있을 때만 막는다', async () => {
	const p = player({ count: 3 });
	await settle();
	assert.equal(p.back.disabled, false);
	p.seek(3);
	await settle();
	assert.deepEqual([p.back.disabled, p.forward.disabled], [false, true]);
	p.play.click();
	assert.equal(p.forward.disabled, false);
});
