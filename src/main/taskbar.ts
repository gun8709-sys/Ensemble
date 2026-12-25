// Windows 작업 표시줄 아이콘이 일렉트론 아이콘으로 바뀌지 않게 한다. 소스에서 돌릴 때(electron.exe .)만 필요하다.
//
// Electron 은 알림을 처음 쓸 때 시작 메뉴에 Electron.lnk 를 만들고, Windows 는 창을 다시 보일 때(트레이에서 열기 등)
// 창에 넣은 아이콘 대신 앱 ID 가 같은 그 바로 가기의 아이콘(electron.exe 의 것)을 쓴다.
// 대상·시작 위치·앱 ID·알림 식별자(CLSID)가 모두 맞는 바로 가기가 이미 있으면 Electron 은 고쳐 쓰지 않으므로
// (Electron 소스 windows_toast_activator.cc 의 ExistingShortcutValid), 그 네 가지를 맞추고 아이콘만 앙상블 것으로 한 바로 가기를 먼저 둔다.
// 설치본(Ensemble.exe)은 실행 파일에 앙상블 아이콘이 들어 있어 손대지 않는다.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, shell, type ShortcutDetails } from 'electron';

const needed = process.platform === 'win32' && !app.isPackaged;

/** 이름 없는 Electron 앱이 함께 쓰는 'electron.app.Electron' 과 겹치지 않는 앱 ID. 시험 실행은 실제 앙상블과 묶이지 않게 따로 쓴다. */
const APP_ID = process.env['ENSEMBLE_PROFILE'] ? 'Ensemble.Source.Test' : 'Ensemble.Source';
const TOAST_CLSID = process.env['ENSEMBLE_PROFILE'] ? '{5B0C8E0B-7C39-4E0D-9C55-3C1B7D0E5A72}' : '{5B0C8E0B-7C39-4E0D-9C55-3C1B7D0E5A71}';

/** 앱 ID 를 정한다. 창과 알림을 만들기 전에 한 번 부른다. */
export function setTaskbarIdentity(): void {
	if (needed) {
		app.setAppUserModelId(APP_ID);
		app.setToastActivatorCLSID(TOAST_CLSID);
	}
}

/**
 * 바로 가기가 가리킬 아이콘 파일. 패치 폴더는 나중에 지워지므로 자료 폴더에 베껴 둔다.
 * Windows 가 아이콘을 경로로 기억하므로, 그림이 바뀌면 새로 읽도록 파일 이름에 지문을 넣는다.
 */
function stableIcon(root: string): string {
	const bytes = readFileSync(join(root, 'out', 'renderer', 'icons', 'app.ico'));
	const dir = join(app.getPath('userData'), 'icons');
	const file = join(dir, `app-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.ico`);
	if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, bytes);
	}
	return file;
}

/**
 * 시작 메뉴 바로 가기를 앙상블 아이콘으로 맞춘다 (이미 맞으면 그대로 둔다).
 * 같은 이름의 바로 가기를 다른 Electron 앱이 덮어쓸 수 있으므로, 시작할 때와 알림을 띄우거나 창을 다시 보이기 직전에 부른다.
 */
export function keepTaskbarIcon(root: string): void {
	if (!needed) {
		return;
	}
	// 이름은 Electron 이 정한다 (electron.exe 의 제품 이름).
	const file = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk');
	const wanted: ShortcutDetails = {
		target: process.execPath,
		cwd: dirname(process.execPath),
		// 시험 실행은 인수를 비운다. 시험 폴더를 적어 두면 바로 가기로 켤 때 시험 코드가 실제 자료를 연다 (Electron 은 인수를 견주지 않는다).
		args: process.env['ENSEMBLE_PROFILE'] ? '' : `"${app.getAppPath()}"`,
		description: '앙상블',
		icon: stableIcon(root),
		iconIndex: 0,
		appUserModelId: APP_ID,
		toastActivatorClsid: TOAST_CLSID,
	};
	if (!matches(file, wanted) && !shell.writeShortcutLink(file, 'create', wanted)) {
		throw new Error(`바로 가기를 쓰지 못했습니다: ${file}`);
	}
}

function matches(file: string, wanted: ShortcutDetails): boolean {
	let now: ShortcutDetails;
	try {
		now = shell.readShortcutLink(file);
	} catch {
		return false; // 없거나 읽지 못하면 새로 쓴다.
	}
	return (Object.keys(wanted) as (keyof ShortcutDetails)[])
		.every(key => String(now[key] ?? '').toLowerCase() === String(wanted[key]).toLowerCase());
}
