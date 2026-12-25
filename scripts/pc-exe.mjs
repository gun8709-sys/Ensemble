// PC 앱(exe)을 만든다. 설치 없이 폴더째 옮겨 쓰는 형태다.
//
//   node scripts/pc-exe.mjs        → .build/pc-app/Ensemble/Ensemble.exe
//
// 배포 파일 이름에는 버전을 넣지 않는다. 버전(package.json)은 exe 속성의 [자세히] 탭과 앱 안 설정 → 앙상블 업데이트에 보인다.
// exe 의 아이콘·버전 정보는 rcedit 으로 넣는다. rcedit.exe 는 RCEDIT 환경 변수, node_modules/rcedit,
// 또는 옆 폴더 _tools/rcedit 에서 찾는다 (rcedit.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findRcedit } from './rcedit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const NAME = 'Ensemble';
const appDir = path.join(repoRoot, '.build', 'pc-app', NAME);
const resourcesDir = path.join(appDir, 'resources');
const codeDir = path.join(resourcesDir, 'app');

/** Windows 파일 버전은 숫자 네 칸이다 (3.0.0 → 3.0.0.0). */
function fileVersion(version) {
	const parts = version.split(/[.+-]/).map(Number).filter(Number.isFinite).slice(0, 3);
	while (parts.length < 4) {
		parts.push(0);
	}
	return parts.join('.');
}

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', ...options });
	if (result.status !== 0) {
		throw new Error(`${path.basename(command)} 가 실패했습니다.`);
	}
}

const existing = fs.lstatSync(appDir, { throwIfNoEntry: false });
if (existing && (!existing.isDirectory() || fs.readdirSync(appDir).some(name => /^(data$|\.sessions-)/i.test(name)))) {
	throw new Error(`세션 자료가 있거나 실제 폴더가 아니어서 빌드를 중단했습니다. 설치본과 빌드 폴더를 분리하세요. ${appDir}`);
}

const tool = findRcedit(repoRoot);
const seq = Date.now();

// 1. Electron 실행 폴더를 통째로 옮기고 실행 파일 이름을 Ensemble.exe 로 바꾼다.
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(appDir), { recursive: true });
fs.cpSync(path.join(repoRoot, 'node_modules', 'electron', 'dist'), appDir, {
	recursive: true,
	// pc-brand.mjs 가 도중에 꺼져 남긴 임시 실행 파일은 싣지 않는다.
	filter: source => !/^electron-brand-\d+\.exe$/.test(path.basename(source)),
});
fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
fs.renameSync(path.join(appDir, 'electron.exe'), path.join(appDir, `${NAME}.exe`));

// 2. 앱 코드: 빌드 번호를 넣어 빌드한다(패치와 견줄 때 쓰는 번호).
const cli = path.join(repoRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
run(process.execPath, [cli, 'build', '--outDir', path.join(codeDir, 'out')], { env: { ...process.env, ENSEMBLE_BUILD_SEQ: String(seq) } });
fs.writeFileSync(path.join(codeDir, 'package.json'), JSON.stringify({
	name: pkg.name,
	productName: pkg.productName,
	version: pkg.version, versionScheme: pkg.versionScheme,
	description: pkg.description,
	main: './out/main/index.js',
}, null, '\t') + '\n');
fs.cpSync(path.join(repoRoot, 'resources', 'ensemble-mobile'), path.join(codeDir, 'resources', 'ensemble-mobile'), { recursive: true });
fs.cpSync(path.join(repoRoot, 'resources', 'icons'), path.join(codeDir, 'resources', 'icons'), { recursive: true });
fs.mkdirSync(path.join(codeDir, 'scripts'), { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'scripts', 'task-event.mjs'), path.join(codeDir, 'scripts', 'task-event.mjs'));
fs.cpSync(path.join(repoRoot, 'scripts', 'session-chat'), path.join(codeDir, 'scripts', 'session-chat'), { recursive: true });

// 3. exe 에 아이콘과 버전 정보를 넣는다 (exe 속성 → 자세히).
const version = pkg.version;
run(tool, [
	path.join(appDir, `${NAME}.exe`),
	'--set-icon', path.join(codeDir, 'out', 'renderer', 'icons', 'app.ico'),
	'--set-file-version', fileVersion(version),
	'--set-product-version', version,
	'--set-version-string', 'ProductName', NAME,
	'--set-version-string', 'FileDescription', NAME,
	'--set-version-string', 'InternalName', NAME,
	'--set-version-string', 'OriginalFilename', `${NAME}.exe`,
	'--set-version-string', 'CompanyName', NAME,
	'--set-version-string', 'LegalCopyright', '',
	'--set-version-string', 'Comments', `${NAME} ${version} · 빌드 ${seq}`,
]);

console.log(`만들었습니다: ${path.join(appDir, `${NAME}.exe`)} (버전 ${version} · 빌드 ${seq})`);
