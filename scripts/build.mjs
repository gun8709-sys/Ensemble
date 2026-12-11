// pnpm build: 앱을 out/ 에 빌드한다.
//
// out/ 은 이 폴더에서 앙상블을 켤 때 가장 먼저 읽는 코드다(받아 둔 패치를 고르는 일도 여기서 한다).
// 그래서 out/ 을 지운 채 빌드하지 않고, .build/out-next 에 다 빌드한 뒤 한 번에 바꿔 끼운다.
// 빌드가 실패하면 out/ 은 그대로이고, 바로 전 out/ 은 .build/out-prev 에 남긴다.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(repoRoot, 'out');
const next = path.join(repoRoot, '.build', 'out-next');
const prev = path.join(repoRoot, '.build', 'out-prev');

fs.rmSync(next, { recursive: true, force: true });
const cli = path.join(repoRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
const result = spawnSync(process.execPath, [cli, 'build', '--outDir', next, ...process.argv.slice(2)], { cwd: repoRoot, stdio: 'inherit' });
if (result.status !== 0) {
	console.error('빌드가 실패했습니다. out/ 은 그대로 둡니다.');
	process.exit(result.status ?? 1);
}
for (const file of ['main/index.js', 'main/engine.js', 'preload/index.js', 'renderer/index.html']) {
	if (!fs.existsSync(path.join(next, file))) {
		console.error(`빌드 결과에 ${file} 이(가) 없습니다. out/ 은 그대로 둡니다.`);
		process.exit(1);
	}
}
fs.rmSync(prev, { recursive: true, force: true });
if (fs.existsSync(out)) {
	fs.renameSync(out, prev);
}
fs.renameSync(next, out);
console.log('빌드했습니다: out/ (바로 전 것은 .build/out-prev)');
