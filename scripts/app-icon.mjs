// 앱 아이콘(카툰): 안경 쓴 샴 고양이가 밤에 모니터 앞에서 코딩하는 뒷모습(뒤 45도).
// 한 벌의 모양 정의로 PC·휴대폰 아이콘 파일을 모두 만든다.
//
//   node scripts/app-icon.mjs          SVG·안드로이드 벡터를 만든다
//   node scripts/app-icon.mjs --png    PC 아이콘 PNG·ICO 도 만든다 (Chrome 으로 그린다)
//
// 만드는 것
//   resources/icons/ensemble.svg                                  원본 (둥근 사각 바탕 포함)
//   src/renderer/public/icons/app.svg, app-<크기>.png, app.ico     PC 창·작업 표시줄·트레이·왼쪽 위 로고
//   mobile/android/app/src/main/res/drawable/ic_launcher_*.xml     휴대폰 홈 화면 아이콘 (적응형: 바탕 + 그림)
//   mobile/android/app/src/main/res/drawable/ic_launcher_monochrome.xml  안드로이드 13+ 테마 아이콘 (한 색)
//   mobile/android/app/src/main/res/drawable/ic_app.xml           휴대폰 앱 안 로딩 화면의 아이콘
//   resources/ensemble-mobile/icon.svg                            휴대폰 화면(웹) 탭 아이콘 (작은 크기용 얼굴)
//
// 32px 이하(트레이·작업 표시줄·탭)는 장면이 뭉개지므로 정면 얼굴만 크게 그린 그림을 쓴다.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 색 ----
const BG = '#2E3A66';
const INK = '#3A2A22';
const CREAM = '#FFF1DE';
const SHADE = '#EFD7BC';
const POINT = '#5E4032';
const MASK = '#8E6652';
const EAR_IN = '#F4A9A2';
const IRIS = '#79C8FF';
const PUPIL = '#243049';
const NOSE = '#FF8FA0';
const BLUSH = '#FF9DB0';
const WHITE = '#FFFFFF';
const GLOW = '#BFF3FF';
const GOLD = '#F2B84B';
const LINE = 10;

// ---- 모양 도우미 (모두 512 칸 기준) ----
const n = value => Number(value.toFixed(2));
const ellipse = (cx, cy, rx, ry = rx) => `M${n(cx - rx)} ${n(cy)} A${n(rx)} ${n(ry)} 0 1 0 ${n(cx + rx)} ${n(cy)} A${n(rx)} ${n(ry)} 0 1 0 ${n(cx - rx)} ${n(cy)} Z`;
const roundRect = (x, y, w, h, r) => `M${x + r} ${y} L${x + w - r} ${y} A${r} ${r} 0 0 1 ${x + w} ${y + r} L${x + w} ${y + h - r} A${r} ${r} 0 0 1 ${x + w - r} ${y + h} L${x + r} ${y + h} A${r} ${r} 0 0 1 ${x} ${y + h - r} L${x} ${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`;
const poly = points => 'M' + points.map(([x, y]) => `${n(x)} ${n(y)}`).join(' L') + ' Z';
/** 네 갈래 반짝이. */
function sparkle(cx, cy, s) {
	const k = s * 0.22;
	return `M${cx} ${cy - s} Q${n(cx + k)} ${n(cy - k)} ${cx + s} ${cy} Q${n(cx + k)} ${n(cy + k)} ${cx} ${cy + s} Q${n(cx - k)} ${n(cy + k)} ${cx - s} ${cy} Q${n(cx - k)} ${n(cy - k)} ${cx} ${cy - s} Z`;
}

// 그림 조각: { d, fill, fillAlpha, stroke, width, strokeAlpha, evenOdd } 또는 묶음 { t: { x, y, s, sx, sy, r }, items }
const fill = (d, color, alpha) => ({ d, fill: color, fillAlpha: alpha });
const line = (d, color, width, alpha) => ({ d, stroke: color, width, strokeAlpha: alpha });
const outlined = (d, color, width = LINE) => ({ d, fill: color, stroke: INK, width });
const group = (t, items) => ({ t, items: items.flat(Infinity) });
const at = (x, y, s, items) => group({ x, y, s }, items);
const mirror = items => group({ sx: -1 }, items);

// ---- 고양이 (머리 가운데가 0,0) ----
const HEAD = 'M-160 20 C-160 -78 -90 -128 0 -128 C90 -128 160 -78 160 20 C160 92 92 124 0 124 C-92 124 -160 92 -160 20 Z';
const EAR = 'M-152 -26 C-168 -88 -158 -140 -134 -158 Q-122 -166 -110 -156 C-90 -140 -72 -126 -54 -112 Z';
const EAR_INNER = 'M-138 -56 C-146 -96 -140 -126 -128 -138 Q-121 -142 -114 -136 C-102 -124 -90 -114 -80 -106 Z';
const MASK_OUT = 'M0 -46 C62 -46 116 -6 118 44 C120 94 62 118 0 120 C-62 118 -120 94 -118 44 C-116 -6 -62 -46 0 -46 Z';
const MASK_MID = 'M0 -20 C48 -20 92 10 94 48 C96 88 48 108 0 110 C-48 108 -96 88 -94 48 C-92 10 -48 -20 0 -20 Z';
const MASK_IN = 'M0 20 C30 20 58 38 60 64 C62 92 32 106 0 108 C-32 106 -62 92 -60 64 C-58 38 -30 20 0 20 Z';
const NOSE_PATH = 'M-11 -4 Q0 -9 11 -4 Q7 6 0 7 Q-7 6 -11 -4 Z';
const EYES = [-62, 62];
const EYE_Y = 22;

function eye(x, y, rx, ry) {
	return [
		{ d: ellipse(x, y, rx, ry), fill: IRIS, stroke: INK, width: 4 },
		fill(ellipse(x + rx * 0.04, y + 3, rx * 0.76, ry * 0.8), PUPIL),
		fill(ellipse(x - rx * 0.32, y - ry * 0.32, rx * 0.36), WHITE),
		fill(ellipse(x + rx * 0.36, y + ry * 0.4, rx * 0.16), WHITE),
	];
}

/** 정면 얼굴(작은 크기용). 렌즈에 모니터 빛과 코드 줄이 비친다. */
function face() {
	const ear = [outlined(EAR, POINT), fill(EAR_INNER, EAR_IN)];
	const items = [ear, mirror(ear), outlined(HEAD, CREAM)];
	items.push(fill(MASK_OUT, MASK, 0.26), fill(MASK_MID, MASK, 0.42), fill(MASK_IN, MASK));
	for (const x of [-112, 112]) {
		items.push(fill(ellipse(x, 80, 22, 13), BLUSH, 0.62));
	}
	for (const d of ['M-136 70 L-180 60', 'M-136 84 L-178 92', 'M136 70 L180 60', 'M136 84 L178 92']) {
		items.push(line(d, INK, 4, 0.5));
	}
	for (const x of EYES) {
		items.push(fill(ellipse(x, EYE_Y, 52), '#9BE7FF', 0.45));
		items.push(line(`M${x + 4} ${EYE_Y - 30} L${n(x + 52 * 0.55)} ${EYE_Y - 30}`, '#7CF29A', 5, 0.95));
		items.push(line(`M${x + 10} ${EYE_Y - 18} L${n(x + 52 * 0.7)} ${EYE_Y - 18}`, '#FF9BD2', 5, 0.95));
	}
	for (const x of EYES) {
		items.push(eye(x, EYE_Y, 31, 35));
	}
	for (const x of EYES) {
		items.push(line(ellipse(x, EYE_Y, 52), INK, 9));
		items.push(line(`M${n(x - 52 * 0.62)} ${EYE_Y - 10} Q${n(x - 52 * 0.55)} ${n(EYE_Y - 52 * 0.55)} ${n(x - 52 * 0.2)} ${n(EYE_Y - 52 * 0.68)}`, WHITE, 6, 0.85));
	}
	items.push(line('M-10 16 Q0 4 10 16', INK, 8), line('M-114 14 L-160 0', INK, 8), line('M114 14 L160 0', INK, 8));
	items.push(at(0, 74, 1, [{ d: NOSE_PATH, fill: NOSE, stroke: INK, width: 3.5 }]));
	items.push(at(0, 88, 1, [line('M-16 0 Q-8 10 0 0 Q8 10 16 0', INK, 5)]));
	return items;
}

/** 뒤에서 본 머리(오른쪽 위 모니터를 본다). 오른쪽 가장자리로 안경 렌즈·수염이 살짝 보이고, 모니터 빛이 테두리에 비친다. */
function backHead() {
	return [
		line(ellipse(150, 8, 20, 46), GOLD, 9),
		line('M150 -34 Q166 -10 164 20', GLOW, 6, 0.9),
		line('M148 64 L196 52', INK, 4, 0.5),
		line('M148 78 L194 84', INK, 4, 0.5),
		outlined(EAR, POINT),
		mirror([outlined(EAR, POINT)]),
		outlined(HEAD, CREAM),
		fill('M-120 60 C-80 112 80 112 120 60 C100 104 60 124 0 124 C-60 124 -100 104 -120 60 Z', SHADE, 0.9),
		line('M112 -84 C146 -54 156 -14 152 30', GLOW, 8, 0.85),
		line('M150 -10 L104 -96', GOLD, 8),
	];
}

/** 뒤에서 본 몸: 앉은 몸, 짙은 꼬리, 뒷발. 오른쪽 테두리에 모니터 빛. */
function backBody() {
	const tail = 'M110 262 C200 270 230 200 196 150';
	return [
		line(tail, INK, 30 + 2 * LINE),
		line(tail, POINT, 30),
		outlined('M-96 40 C-70 6 70 6 96 40 C150 96 172 212 142 266 C120 304 -120 304 -142 266 C-172 212 -150 96 -96 40 Z', CREAM),
		line('M-60 70 C-90 130 -96 200 -80 250', SHADE, 26, 0.8),
		outlined(ellipse(-70, 290, 34, 16), POINT),
		outlined(ellipse(70, 290, 34, 16), POINT),
		line('M108 70 C146 120 160 190 146 246', GLOW, 9, 0.85),
	];
}

/** 비스듬한 모니터 화면. corners: [왼위, 오위, 오아래, 왼아래]. 코드 줄은 화면 기울기를 따른다. */
function slantScreen(corners, bezel, screen) {
	const [tl, tr, br, bl] = corners;
	const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	const inner = (u, v) => lerp(lerp(tl, tr, u), lerp(bl, br, u), v);
	const pad = 0.07;
	const items = [
		outlined(poly(corners), bezel),
		fill(poly([inner(pad, pad), inner(1 - pad, pad), inner(1 - pad, 1 - pad), inner(pad, 1 - pad)]), screen),
	];
	const code = [
		[0.2, 0.14, 0.42, '#7CF29A'], [0.2, 0.48, 0.7, '#FFE07A'],
		[0.36, 0.22, 0.56, '#FF9BD2'], [0.36, 0.62, 0.82, '#8FD3FF'],
		[0.52, 0.22, 0.48, '#7CF29A'], [0.52, 0.54, 0.66, WHITE],
		[0.68, 0.14, 0.36, '#FFE07A'], [0.68, 0.42, 0.74, '#FF9BD2'],
		[0.84, 0.22, 0.3, WHITE],
	];
	for (const [v, u0, u1, color] of code) {
		const a = inner(u0, v);
		const b = inner(u1, v);
		items.push(line(`M${n(a[0])} ${n(a[1])} L${n(b[0])} ${n(b[1])}`, color, 8));
	}
	return items;
}

/** 바탕 (안드로이드에서는 바탕 층): 모니터 불빛, 달, 별. */
const BACKGROUND = [
	fill(ellipse(352, 190, 170), '#5A75C8', 0.45),
	fill(ellipse(80, 96, 26), '#FFE7A3'),
	fill(ellipse(94, 88, 24), BG),
	fill(sparkle(70, 190, 9), WHITE, 0.7),
	fill(sparkle(150, 60, 7), WHITE, 0.6),
];

/** 그림 (안드로이드에서는 앞 층): 모니터 + 고양이 뒷모습. */
const FOREGROUND = [
	...slantScreen([[246, 58], [474, 100], [474, 270], [246, 300]], '#56627A', '#1A2440'),
	outlined(poly([[348, 286], [374, 282], [374, 318], [348, 322]]), '#7D889C', 8),
	outlined(ellipse(362, 326, 56, 11), '#7D889C', 8),
	at(198, 252, 0.78, backBody()),
	at(192, 222, 0.78, [group({ r: 8 }, backHead())]),
];

/** 아주 작은 크기(16~32px)용: 정면 얼굴만 크게. */
const SMALL = [at(256, 288, 1.32, face())];

// ---- SVG ----

function transformText(t) {
	const parts = [];
	if (t.x || t.y) {
		parts.push(`translate(${t.x ?? 0} ${t.y ?? 0})`);
	}
	if (t.r) {
		parts.push(`rotate(${t.r})`);
	}
	const sx = t.sx ?? t.s ?? 1;
	const sy = t.sy ?? t.s ?? 1;
	if (sx !== 1 || sy !== 1) {
		parts.push(`scale(${sx} ${sy})`);
	}
	return parts.join(' ');
}

function svgItem(item) {
	if (item.items) {
		return `<g transform="${transformText(item.t)}">${item.items.map(svgItem).join('')}</g>`;
	}
	const attrs = [`d="${item.d}"`, `fill="${item.fill ?? 'none'}"`];
	if (item.fillAlpha !== undefined) {
		attrs.push(`fill-opacity="${item.fillAlpha}"`);
	}
	if (item.evenOdd) {
		attrs.push('fill-rule="evenodd"');
	}
	if (item.stroke) {
		attrs.push(`stroke="${item.stroke}" stroke-width="${item.width}" stroke-linecap="round" stroke-linejoin="round"`);
		if (item.strokeAlpha !== undefined) {
			attrs.push(`stroke-opacity="${item.strokeAlpha}"`);
		}
	}
	return `<path ${attrs.join(' ')}/>`;
}

/** 둥근 사각 바탕까지 든 아이콘. small: 작은 크기용 얼굴 그림. */
export function iconSvg({ inset = 16, radius = 116, small = false } = {}) {
	const size = 512 - inset * 2;
	const frame = roundRect(inset, inset, size, size, radius);
	const body = small ? SMALL : [...BACKGROUND, ...FOREGROUND];
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">`
		+ `<defs><clipPath id="ens-clip"><path d="${frame}"/></clipPath></defs>`
		+ `<g clip-path="url(#ens-clip)"><path d="${frame}" fill="${BG}"/>${body.map(svgItem).join('')}</g>`
		+ `</svg>`;
}

/** 휴대폰 홈 화면에서 보이는 모양 미리 보기: 108 칸 적응형 아이콘을 가운데 72 칸만 남기고 mask 모양으로 깎는다. */
export function adaptivePreviewSvg(mask = 'circle') {
	const shape = mask === 'circle' ? ellipse(54, 54, 36) : roundRect(18, 18, 72, 72, mask === 'squircle' ? 26 : 14);
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72"><defs><clipPath id="m-${mask}"><path d="${shape}"/></clipPath></defs>`
		+ `<g clip-path="url(#m-${mask})"><rect x="0" y="0" width="108" height="108" fill="${BG}"/>`
		+ `<g transform="translate(${ADAPTIVE_X} ${ADAPTIVE_Y}) scale(${ADAPTIVE_SCALE})">${[...BACKGROUND, ...FOREGROUND].map(svgItem).join('')}</g></g></svg>`;
}

// ---- 안드로이드 벡터 ----

function xmlItem(item, indent) {
	if (item.items) {
		const t = item.t;
		const attrs = [];
		if (t.x) {
			attrs.push(`android:translateX="${t.x}"`);
		}
		if (t.y) {
			attrs.push(`android:translateY="${t.y}"`);
		}
		if (t.r) {
			attrs.push(`android:rotation="${t.r}"`);
		}
		const sx = t.sx ?? t.s ?? 1;
		const sy = t.sy ?? t.s ?? 1;
		if (sx !== 1) {
			attrs.push(`android:scaleX="${sx}"`);
		}
		if (sy !== 1) {
			attrs.push(`android:scaleY="${sy}"`);
		}
		// 안드로이드 묶음은 크기 → 회전 → 이동 순서로 바꾼다(SVG 의 translate rotate scale 와 같다).
		return `${indent}<group ${attrs.join(' ')}>\n${item.items.map(child => xmlItem(child, indent + '    ')).join('')}${indent}</group>\n`;
	}
	const attrs = [`android:pathData="${item.d}"`];
	if (item.fill) {
		attrs.push(`android:fillColor="${item.fill}"`);
		if (item.fillAlpha !== undefined) {
			attrs.push(`android:fillAlpha="${item.fillAlpha}"`);
		}
		if (item.evenOdd) {
			attrs.push('android:fillType="evenOdd"');
		}
	}
	if (item.stroke) {
		attrs.push(`android:strokeColor="${item.stroke}"`, `android:strokeWidth="${item.width}"`, 'android:strokeLineCap="round"', 'android:strokeLineJoin="round"');
		if (item.strokeAlpha !== undefined) {
			attrs.push(`android:strokeAlpha="${item.strokeAlpha}"`);
		}
	}
	return `${indent}<path ${attrs.join(' ')} />\n`;
}

/** 512 칸 그림을 108dp 적응형 아이콘에 맞춘다 (보이는 가운데 72dp 에 그림 전체가 든다). */
const ADAPTIVE_SCALE = 0.14;
const ADAPTIVE_X = n(54 - 256 * ADAPTIVE_SCALE);
const ADAPTIVE_Y = n(54 - 256 * ADAPTIVE_SCALE);

function vector(size, viewport, body) {
	return `<?xml version="1.0" encoding="utf-8"?>\n<!-- scripts/app-icon.mjs 가 만든다. 고칠 때는 그 파일을 고친다. -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${size}dp" android:height="${size}dp" android:viewportWidth="${viewport}" android:viewportHeight="${viewport}">\n${body}</vector>\n`;
}

function adaptiveLayer(items, extra = '') {
	return vector(108, 108, `${extra}    <group android:scaleX="${ADAPTIVE_SCALE}" android:scaleY="${ADAPTIVE_SCALE}" android:translateX="${ADAPTIVE_X}" android:translateY="${ADAPTIVE_Y}">\n${items.map(item => xmlItem(item, '        ')).join('')}    </group>\n`);
}

/**
 * 테마 아이콘(안드로이드 13+ 홈 화면이 한 색으로 칠하는 아이콘): 안경 쓴 얼굴 한 덩어리.
 * 얼굴에 안경테 자리와 눈동자·코를 구멍으로 뚫고(evenOdd), 렌즈 안과 눈 반짝임은 다시 채운다.
 */
function monochromeVector() {
	const parts = [HEAD];
	for (const x of EYES) {
		parts.push(ellipse(x, EYE_Y, 56.5), ellipse(x, EYE_Y, 47.5), ellipse(x, EYE_Y, 27, 31), ellipse(x - 10, EYE_Y - 11, 10));
	}
	parts.push('M-11 70 Q0 65 11 70 Q7 80 0 81 Q-7 80 -11 70 Z');
	const ear = { d: `${EAR} ${EAR_INNER}`, fill: WHITE, evenOdd: true };
	const scale = 0.16;
	const items = [group({ x: 54, y: n(54 + 20 * scale), s: scale }, [ear, mirror([ear]), { d: parts.join(' '), fill: WHITE, evenOdd: true }])];
	return vector(108, 108, items.map(item => xmlItem(item, '    ')).join(''));
}

/** 앱 안에서 쓰는 완성된 아이콘(둥근 사각 바탕 포함). */
function fullVector() {
	const frame = roundRect(16, 16, 480, 480, 116);
	return vector(96, 512, `    <path android:pathData="${frame}" android:fillColor="${BG}" />\n    <clip-path android:pathData="${frame}" />\n${[...BACKGROUND, ...FOREGROUND].map(item => xmlItem(item, '    ')).join('')}`);
}

// ---- PNG (Chrome 으로 그린다) ----
// 숨긴 Edge 는 띄울 때마다 Windows 탐색기에 탭 껍데기를 남겨 Alt+Tab 에 쌓이므로 쓰지 않는다.

/** sizes: [[크기, svg]] */
async function renderPngs(sizes, outDir) {
	const chrome = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
		.filter(Boolean).map(dir => path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')).find(file => fs.existsSync(file));
	if (!chrome) {
		throw new Error('PNG 를 그릴 Chrome 을 찾지 못했습니다.');
	}
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-icon-chrome-'));
	const port = 9500 + Math.floor(Math.random() * 300);
	const child = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', 'about:blank'], { stdio: 'ignore' });
	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
	try {
		let socketUrl;
		for (let i = 0; i < 40 && !socketUrl; i++) {
			await sleep(300);
			const list = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()).catch(() => []);
			socketUrl = list.find(item => item.type === 'page')?.webSocketDebuggerUrl;
		}
		const socket = new WebSocket(socketUrl);
		await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
		let id = 0;
		const pending = new Map();
		socket.onmessage = event => {
			const message = JSON.parse(event.data);
			pending.get(message.id)?.(message);
			pending.delete(message.id);
		};
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const requestId = ++id;
			pending.set(requestId, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
			socket.send(JSON.stringify({ id: requestId, method, params }));
		});
		await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
		for (const [size, svg] of sizes) {
			await send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
			const html = `<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `)}</body></html>`;
			await send('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') });
			await sleep(250);
			const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
			fs.writeFileSync(path.join(outDir, `app-${size}.png`), Buffer.from(data, 'base64'));
		}
		socket.close();
	} finally {
		const exited = new Promise(resolve => child.once('exit', resolve));
		child.kill();
		await Promise.race([exited, sleep(3000)]);
		try {
			fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		} catch {
			// Chrome 이 아직 놓지 않았다. 임시 폴더라 남아도 된다.
		}
	}
}

/** PNG 들을 담은 ICO (Windows Vista 부터 PNG 를 그대로 담을 수 있다). */
function ico(images) {
	const header = Buffer.alloc(6 + images.length * 16);
	header.writeUInt16LE(0, 0);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	let offset = header.length;
	images.forEach(([size, png], index) => {
		const at = 6 + index * 16;
		header.writeUInt8(size >= 256 ? 0 : size, at);
		header.writeUInt8(size >= 256 ? 0 : size, at + 1);
		header.writeUInt8(0, at + 2);
		header.writeUInt8(0, at + 3);
		header.writeUInt16LE(1, at + 4);
		header.writeUInt16LE(32, at + 6);
		header.writeUInt32LE(png.length, at + 8);
		header.writeUInt32LE(offset, at + 12);
		offset += png.length;
	});
	return Buffer.concat([header, ...images.map(([, png]) => png)]);
}

// ---- 쓰기 ----

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const write = (relative, text) => {
		const target = path.join(repoRoot, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, text);
		console.log('만듦: ' + relative);
	};
	const svg = iconSvg();
	const small = iconSvg({ small: true });
	write('resources/icons/ensemble.svg', svg + '\n');
	write('src/renderer/public/icons/app.svg', svg + '\n');
	write('resources/ensemble-mobile/icon.svg', small + '\n');
	const res = 'mobile/android/app/src/main/res/drawable';
	write(`${res}/ic_launcher_background.xml`, adaptiveLayer(BACKGROUND, `    <path android:pathData="M0 0 L108 0 L108 108 L0 108 Z" android:fillColor="${BG}" />\n`));
	write(`${res}/ic_launcher_foreground.xml`, adaptiveLayer(FOREGROUND));
	write(`${res}/ic_app.xml`, fullVector());
	write(`${res}/ic_launcher_monochrome.xml`, monochromeVector());
	if (process.argv.includes('--png')) {
		const outDir = path.join(repoRoot, 'src', 'renderer', 'public', 'icons');
		// 32px 까지는 얼굴만 크게 그린 것을 쓴다(트레이·작업 표시줄에서 또렷하게).
		const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
		await renderPngs(sizes.map(size => [size, size <= 32 ? small : svg]), outDir);
		console.log('만듦: src/renderer/public/icons/app-<크기>.png');
		// Windows 창·작업 표시줄·트레이는 ICO 에서 크기마다 맞는 그림을 고른다.
		fs.writeFileSync(path.join(outDir, 'app.ico'), ico(sizes.map(size => [size, fs.readFileSync(path.join(outDir, `app-${size}.png`))])));
		console.log('만듦: src/renderer/public/icons/app.ico');
	}
}
