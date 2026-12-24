import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// 빌드 번호: PC 패치를 만들 때는 scripts/pc-patch.mjs 가 정해 준다. 앱은 이 번호로 설치된 코드와 받아 둔 패치 중 새 것을 고른다.
const buildSeq = Number(process.env['ENSEMBLE_BUILD_SEQ']) || Date.now();

// 세 갈래로 묶는다.
// - main: 창을 띄우는 Electron 주 프로세스와, 세션 엔진을 돌리는 별도 프로세스(engine)
// - preload: 화면에 엔진 API 를 건네는 다리
// - renderer: React 화면. 휴대폰도 같은 화면을 받는다.
export default defineConfig({
	main: {
		define: {
			__ENSEMBLE_BUILD__: JSON.stringify(buildSeq),
		},
		build: {
			rollupOptions: {
				input: {
					index: resolve('src/main/index.ts'),
					engine: resolve('src/core/host.ts'),
				},
			},
		},
	},
	preload: {},
	renderer: {
		plugins: [react(), tailwindcss()],
		resolve: {
			alias: {
				'@shared': resolve('src/shared'),
				'@core': resolve('src/core/sessionHub/common'),
				'@ui': resolve('src/renderer/src'),
				'@modules': resolve('src/modules'),
			},
		},
	},
});
