// Windows 시작 때 자동 실행과 트레이 모드 설정.
// 자동 실행은 운영체제(HKCU\...\Run)에 적힌 것이 곧 설정이고, 트레이 모드는 <자료 폴더>/app-settings.json 에 둔다.

import { app } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IStartupSettings } from '../shared/protocol';

/** 자동 실행으로 켜졌음을 알리는 인수. 트레이 모드면 창을 띄우지 않고 트레이에서 시작한다. */
export const AUTOSTART_ARG = '--autostart';

/**
 * Windows 시작 프로그램 목록(HKCU\...\Run)에 쓰는 이름.
 * 옛 앙상블(C:\AICompany)이 'Ensemble' 을, 이름 없는 Electron 앱이 'electron.app.Electron' 을 쓰므로 겹치지 않는 이름을 쓴다.
 */
const LOGIN_NAME = 'EnsembleElectron';

interface IAppPrefs {
	trayMode: boolean;
	/** 창을 닫으면 트레이로 간다는 안내를 한 번 보였는지. */
	trayHintShown: boolean;
}

function prefsPath(): string {
	return join(app.getPath('userData'), 'app-settings.json');
}

export function readPrefs(): IAppPrefs {
	try {
		const raw = JSON.parse(readFileSync(prefsPath(), 'utf8'));
		return { trayMode: raw?.trayMode === true, trayHintShown: raw?.trayHintShown === true };
	} catch {
		return { trayMode: false, trayHintShown: false };
	}
}

export function writePrefs(prefs: IAppPrefs): void {
	const path = prefsPath();
	const temp = `${path}.tmp`;
	writeFileSync(temp, JSON.stringify(prefs, undefined, '\t'));
	renameSync(temp, path);
}

/**
 * 자동 실행 때 돌릴 명령. 설치본이면 실행 파일만, 소스에서 돌리면(electron.exe .) 앱 폴더도 넘긴다.
 * PC 패치로 시작했어도 설치된 앱 폴더를 넘긴다 (시작할 때 패치를 다시 고른다).
 */
function loginCommand(): { path: string; args: string[] } {
	return { path: process.execPath, args: app.isPackaged ? [AUTOSTART_ARG] : [app.getAppPath(), AUTOSTART_ARG] };
}

const supported = process.platform === 'win32' || process.platform === 'darwin';

export function startupSettings(prefs: IAppPrefs): IStartupSettings {
	if (!supported) {
		return { supported, autoStart: false, blocked: false, trayMode: prefs.trayMode };
	}
	const login = app.getLoginItemSettings(loginCommand());
	if (process.platform !== 'win32') {
		return { supported, autoStart: login.openAtLogin, blocked: false, trayMode: prefs.trayMode };
	}
	// Windows 의 openAtLogin 은 기본 이름(앱 ID) 칸만 보므로, 이 앱 이름의 칸을 직접 찾는다.
	// 작업 관리자의 "시작 앱"에서 꺼 두면 등록은 남아 있어도 켜지지 않는다 (enabled 거짓).
	const item = login.launchItems.find(entry => entry.name === LOGIN_NAME);
	return { supported, autoStart: !!item, blocked: !!item && !item.enabled, trayMode: prefs.trayMode };
}

export function setAutoStart(on: boolean): void {
	if (!supported) {
		throw new Error('이 운영체제에서는 자동 실행을 설정할 수 없습니다.');
	}
	app.setLoginItemSettings({ openAtLogin: on, enabled: on, name: LOGIN_NAME, ...loginCommand() });
}

/** 이번 시작이 자동 실행인지. */
export function launchedAtLogin(): boolean {
	return process.argv.includes(AUTOSTART_ARG) || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
}
