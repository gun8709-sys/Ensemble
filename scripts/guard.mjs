// 앙상블이 자기 코드 폴더에서 돌고 있을 때, 그 앙상블을 망가뜨릴 명령을 막는다.
// (앙상블 세션 안에서 앙상블을 고칠 때 에이전트가 실수로 실제 앱을 깨지 않게.)
//
//   node scripts/guard.mjs install   pnpm install 전에: 이 폴더의 Electron 이 돌고 있으면 막는다(잠긴 파일 때문에 반쯤 깨진다).
//   node scripts/guard.mjs run       pnpm dev·start 전에: 앙상블 세션 안이면 막고 pnpm try 를 알려 준다(실제 앱과 같은 자료 폴더를 쓴다).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const command = process.argv[2];

/** 이 폴더의 Electron 실행 파일이 지금 쓰이는 중인지. Windows 는 돌고 있는 실행 파일을 쓰기로 열 수 없다. */
export function electronInUse(root = repoRoot) {
	const exe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
	if (process.platform !== 'win32' || !fs.existsSync(exe)) {
		return false;
	}
	try {
		fs.closeSync(fs.openSync(exe, 'r+'));
		return false;
	} catch (error) {
		return error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES';
	}
}

function refuse(lines) {
	console.error(lines.join('\n'));
	process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (command === 'install' && process.env.ENSEMBLE_GUARD_OFF !== '1' && electronInUse()) {
		refuse([
			'[막음] 이 폴더의 Electron 으로 앙상블이 돌고 있어 지금 설치하면 잠긴 파일 때문에 node_modules 가 반쯤 깨집니다.',
			'       앙상블을 끈 뒤 설치하세요. 앙상블 세션 안에서 일하는 중이면 설치하지 말고 사용자에게 알리세요.',
		]);
	}
	if (command === 'run' && process.env.ENSEMBLE_SESSION_ID && !process.env.ENSEMBLE_PROFILE) {
		refuse([
			'[막음] 앙상블 세션 안에서 pnpm dev·start 는 실제 앙상블과 같은 자료 폴더를 써서 쓸 수 없습니다.',
			'       시험으로 띄우려면 pnpm try (따로 된 자료 폴더, 끄기는 pnpm try --stop) 를 쓰세요.',
		]);
	}
}
