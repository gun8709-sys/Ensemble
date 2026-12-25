// 소스에서 돌리는 앙상블이 작업 관리자에 앙상블 이름·아이콘으로 보이게, 바꿔 끼울 실행 파일을 만든다.
//
//   node scripts/pc-brand.mjs [--root <앙상블 폴더>]   → <앙상블 폴더>/.build/electron/electron-<버전>.exe
//
// 돌고 있는 electron.exe 는 건드리지 않는다. 앙상블이 다음에 켜질 때 스스로 바꿔 끼운다 (src/core/sessionHub/node/brandedExe.ts).
// pnpm install 로 Electron 을 다시 받으면 이름이 Electron 으로 돌아가므로 이 명령을 다시 한 번 돌린다.
// rcedit.exe 는 pc-exe.mjs 와 같은 자리에서 찾는다 (RCEDIT 환경 변수).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findRcedit } from './rcedit.mjs';

const at = process.argv.indexOf('--root');
const root = path.resolve(at >= 0 ? process.argv[at + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const NAME = 'Ensemble';

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
	if (result.status !== 0) {
		throw new Error(`${path.basename(command)} 가 실패했습니다: ${result.error ?? (result.stderr || result.stdout)}`);
	}
	return result.stdout.trim();
}

if (process.platform !== 'win32') {
	throw new Error('Windows 에서만 씁니다.');
}
const dist = path.join(root, 'node_modules', 'electron', 'dist');
const version = fs.readFileSync(path.join(dist, 'version'), 'utf8').trim().replace(/^v/, '');
const outDir = path.join(root, '.build', 'electron');
const target = path.join(outDir, `electron-${version}.exe`);
// DLL 옆에 두어야 돌려 볼 수 있어, 확인을 마칠 때까지 Electron 폴더에 다른 이름으로 둔다.
const temp = path.join(dist, `electron-brand-${process.pid}.exe`);

// 다른 폴더의 node_modules 를 교차점으로 빌려 쓰는 작업 트리에서는 만들어도 끼우지 않는다 (brandedExe.ts). 실제 폴더에서 돌리게 한다.
const inside = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(dist));
if (inside.startsWith('..') || path.isAbsolute(inside)) {
	throw new Error(`이 폴더는 다른 폴더의 Electron 을 빌려 씁니다(${fs.realpathSync.native(dist)}). 그 앙상블 폴더에서 돌리거나 --root 로 그 폴더를 주세요.`);
}
fs.mkdirSync(outDir, { recursive: true });
// 지난번에 도중에 꺼져 남은 임시 파일을 치운다.
for (const name of fs.readdirSync(dist).filter(item => /^electron-brand-\d+\.exe$/.test(item))) {
	fs.rmSync(path.join(dist, name), { force: true });
}
try {
	const exe = path.join(dist, 'electron.exe');
	const original = path.join(outDir, `electron-${version}-original.exe`);
	if (!fs.existsSync(exe) && fs.existsSync(original)) {
		// 실행 파일이 없어졌으면(백신이 지움 등) 남겨 둔 하던 것을 되돌린다. 도중에 끊겨도 반쪽이 남지 않게 다 베낀 뒤 이름을 바꾼다.
		fs.copyFileSync(original, temp);
		fs.renameSync(temp, exe);
		console.log(`비어 있던 실행 파일을 되돌렸습니다: ${exe}`);
	}
	fs.copyFileSync(exe, temp);
	// 제품 이름(ProductName)은 두어야 한다. Electron 이 알림용 바로 가기 이름(Electron.lnk)으로 쓰고 taskbar.ts 가 그 파일을 맞춘다.
	run(findRcedit(root), [temp, '--set-icon', path.join(root, 'src', 'renderer', 'public', 'icons', 'app.ico'), '--set-version-string', 'FileDescription', NAME]);
	const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
	const got = run(temp, ['-p', 'process.versions.electron'], { env });
	if (got !== version) {
		throw new Error(`만든 실행 파일의 버전이 다릅니다: ${got} (바라는 버전 ${version})`);
	}
	fs.renameSync(temp, target);
} finally {
	fs.rmSync(temp, { force: true });
}
console.log(`만들었습니다: ${target}\n앙상블을 다시 시작하면 작업 관리자에 ${NAME} 으로 보입니다.`);
