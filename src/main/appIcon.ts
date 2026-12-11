// 앱 아이콘: 노래하는 세 친구(카툰). 그림은 scripts/app-icon.mjs 가 만든 out/renderer/icons/app.ico 를 읽는다.
// 코드가 든 폴더(패치 폴더 포함)에서 읽으므로, 그림만 바뀐 패치는 끄지 않고 적용할 때 창·트레이 아이콘도 바뀐다.
// 파일을 읽지 못하면 예전처럼 그라데이션 둥근 사각형을 코드로 그린다.

import { join } from 'path';
import { nativeImage, type NativeImage } from 'electron';

/** 코드 폴더의 아이콘 파일(16~256px 가 든 ICO). 없거나 망가졌으면 undefined. */
function iconFile(root: string | undefined): NativeImage | undefined {
	if (!root) {
		return undefined;
	}
	const image = nativeImage.createFromPath(join(root, 'out', 'renderer', 'icons', 'app.ico'));
	return image.isEmpty() ? undefined : image;
}

/** 오로라 색 (화면 기본 색과 같다): 135도로 g1 → g2(55%) → g3. */
const STOPS: readonly (readonly [number, number, number, number])[] = [
	[0, 0x7c, 0x5c, 0xff],
	[0.55, 0x4f, 0x8c, 0xff],
	[1, 0x22, 0xc3, 0xb5],
];

function gradient(t: number): [number, number, number] {
	for (let i = 1; i < STOPS.length; i++) {
		const [end, ...to] = STOPS[i];
		const [start, ...from] = STOPS[i - 1];
		if (t <= end || i === STOPS.length - 1) {
			const k = Math.min(1, Math.max(0, (t - start) / (end - start)));
			return [0, 1, 2].map(c => from[c] + (to[c] - from[c]) * k) as [number, number, number];
		}
	}
	return [STOPS[0][1], STOPS[0][2], STOPS[0][3]];
}

/** size×size 픽셀 BGRA (알파 곱한 값). 가장자리는 둥근 사각형까지의 거리로 부드럽게 깎는다. */
function draw(size: number, inset: number): Buffer {
	const pixels = Buffer.alloc(size * size * 4);
	const box = size - inset * 2;
	const radius = box * 0.32;
	const half = box / 2;
	const center = size / 2;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			// 둥근 사각형까지의 부호 있는 거리 (안쪽이 음수).
			const qx = Math.abs(x + 0.5 - center) - (half - radius);
			const qy = Math.abs(y + 0.5 - center) - (half - radius);
			const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
			const distance = outside + Math.min(Math.max(qx, qy), 0) - radius;
			const alpha = Math.min(1, Math.max(0, 0.5 - distance));
			if (!alpha) {
				continue;
			}
			const t = ((x + 0.5 - inset) + (y + 0.5 - inset)) / (box * 2);
			let [r, g, b] = gradient(t);
			// 위쪽을 살짝 밝게 해 납작해 보이지 않게 한다.
			const shine = Math.max(0, 1 - (y + 0.5 - inset) / (box * 0.6)) * 0.14;
			r += (255 - r) * shine;
			g += (255 - g) * shine;
			b += (255 - b) * shine;
			const at = (y * size + x) * 4;
			pixels[at] = Math.round(b * alpha);
			pixels[at + 1] = Math.round(g * alpha);
			pixels[at + 2] = Math.round(r * alpha);
			pixels[at + 3] = Math.round(255 * alpha);
		}
	}
	return pixels;
}

/** 창·작업 표시줄 아이콘. */
export function appIcon(root?: string): NativeImage {
	return iconFile(root) ?? nativeImage.createFromBitmap(draw(256, 8), { width: 256, height: 256 });
}

/** 트레이 아이콘: 16px 를 기준으로 화면 배율(125·150·200%)마다 따로 그린다. */
export function trayIcon(root?: string): NativeImage {
	const file = iconFile(root);
	if (file) {
		return file;
	}
	const image = nativeImage.createFromBitmap(draw(16, 1), { width: 16, height: 16, scaleFactor: 1 });
	for (const scale of [1.25, 1.5, 2]) {
		const size = Math.round(16 * scale);
		image.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: draw(size, Math.round(scale)) });
	}
	return image;
}
