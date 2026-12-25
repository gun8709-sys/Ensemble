// 소스에서 돌리는 앙상블(electron.exe .)이 작업 관리자에 "Electron" 으로 보이지 않게 한다.
//
// 작업 관리자는 실행 파일 속성의 파일 설명과 아이콘을 보여 준다. 돌고 있는 실행 파일은 고칠 수 없으므로
// scripts/pc-brand.mjs 가 이름·아이콘을 바꾼 사본을 <앱 폴더>/.build/electron 에 만들어 두고, 앙상블이 켜질 때 한 번 바꿔 끼운다.
// 경로와 파일 이름(electron.exe)은 그대로라 방화벽 허용, 자동 실행, 바로 가기, app.isPackaged 가 달라지지 않는다.
// 설치본(Ensemble.exe)은 pc-exe.mjs 가 이미 이름을 넣으므로 쓰지 않는다.

import { existsSync, linkSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

/** 바꿔 끼울 실행 파일. Electron 버전이 다르면 옆의 DLL 과 맞지 않으므로 이름에 버전을 넣어 가른다. */
export function preparedExe(appRoot: string, electronVersion: string): string {
	return join(appRoot, '.build', 'electron', `electron-${electronVersion}.exe`);
}

function originalExe(appRoot: string, electronVersion: string): string {
	return join(appRoot, '.build', 'electron', `electron-${electronVersion}-original.exe`);
}

function sameFile(a: string, b: string): boolean {
	const left = statSync(a, { bigint: true, throwIfNoEntry: false });
	const right = statSync(b, { bigint: true, throwIfNoEntry: false });
	return !!left && !!right && left.dev === right.dev && left.ino === right.ino;
}

/**
 * 준비된 실행 파일이 있으면 지금 실행 파일 자리에 끼운다. 끼웠으면 true (그때는 앱을 다시 켜야 한다).
 * 준비된 파일은 옮겨져 없어지므로 다시 켰을 때 되풀이하지 않는다.
 * 실행 파일이 앱 폴더 밖의 것이면(다른 작업 트리의 node_modules 를 교차점으로 빌려 쓸 때) 남의 것이므로 바꾸지 않는다.
 * 하던 실행 파일은 `<버전>-original.exe` 로 남긴다. 옮기지 않고 이름을 하나 더 붙인다(하드 링크). 그러면 Windows 가 돌고 있는 실행 파일 위로도
 * 이름 바꾸기를 받아 주어, 실행 파일 자리가 비는 순간이 없다. 끼우지 못하면 하던 것이 그대로 있고 예외를 던진다.
 */
export function swapInPreparedExe(appRoot: string, electronVersion: string, execPath: string, rename: typeof renameSync = renameSync): boolean {
	const prepared = preparedExe(appRoot, electronVersion);
	if (!existsSync(prepared)) {
		return false;
	}
	const inside = relative(realpathSync.native(appRoot), realpathSync.native(execPath));
	if (inside.startsWith('..') || isAbsolute(inside)) {
		return false;
	}
	const original = originalExe(appRoot, electronVersion);
	// 지난번에 이름만 붙이고 끼우지 못했으면 그대로 쓴다. 지금 돌고 있는 파일이라 지울 수 없다.
	if (!sameFile(original, execPath)) {
		rmSync(original, { force: true });
		linkSync(execPath, original);
	}
	rename(prepared, execPath);
	return true;
}

/** 끼운 실행 파일이 켜지지 않을 때 하던 것으로 되돌린다. */
export function restoreOriginalExe(appRoot: string, electronVersion: string, execPath: string): void {
	renameSync(originalExe(appRoot, electronVersion), execPath);
}
