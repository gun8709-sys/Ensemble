// 메인 프로세스: 창을 띄우고, 엔진 프로세스를 돌리고, 둘을 MessagePort 로 잇는다.
// 운영체제 일(폴더 고르기, 파일 열기, 알림)은 여기서 한다.
//
// PC 앱 패치: 시작할 때 <자료 폴더>/patches 에 지금 코드보다 새, 서명·지문이 맞는 패치가 있으면
// 그 패치의 out/main/index.js 를 불러 그쪽이 앱을 띄운다 (pcPatch.ts). 이 파일의 start() 는 그때 돌지 않는다.
// 개발 폴더에서 바로 돌 때는 (설치본이 아니면) 그 폴더의 out/ 이 빌드할 때마다 바뀌므로 늘 가장 새 패치로 돈다.
//
// 무중단 적용: 엔진이 받아 둔 패치의 앱 바깥 틀(이 메인 코드)이 지금과 같으면, 일하는 세션이 없을 때 적용을 부탁한다.
// 그러면 엔진만 새 코드로 다시 띄우고 창을 새로 읽는다. 앙상블(트레이·창·휴대폰 연결)은 꺼지지 않는다.
// 새 엔진이 곧바로 죽으면 그 패치는 망가진 것으로 적고 하던 코드로 되돌린다.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, MessageChannelMain, nativeTheme, net, Notification, protocol, shell, Tray, UtilityProcess, utilityProcess } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, promises as fsPromises } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { choosePatch, confirmPatch, markBad, markTrying, preloadHash, readPatchDir, readPatchState, shellHash } from '../core/sessionHub/node/pcPatch';
import { restoreOriginalExe, swapInPreparedExe } from '../core/sessionHub/node/brandedExe';
import type { EngineRequest } from '../shared/protocol';
import { serveVideo, isVideoPath } from './video';
import { appIcon, trayIcon } from './appIcon';
import { AUTOSTART_ARG, launchedAtLogin, readPrefs, setAutoStart, startupSettings, writePrefs } from './startup';
import { keepTaskbarIcon, setTaskbarIdentity } from './taskbar';

const installVersion = app.getVersion();
const installedBase = createRequire(__filename)(join(app.getAppPath(), 'package.json')).versionScheme === 2
	? { version: installVersion, versionScheme: 2 as const } : installVersion;

const isDev = !app.isPackaged && !!process.env['ELECTRON_RENDERER_URL'];

/** 화면에 내주는 파일 (ensemble-file:): 그림·소리·문서(영상은 isVideoPath). 엔진의 보고 파일 종류(reportFiles.ts)에서 HTML 은 뺐다. */
const SERVABLE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|mp3|wav|ogg|m4a|md|markdown|pdf|txt|csv|log)$/i;
/** 눌러서 기본 앱으로 여는 파일 (그 밖은 폴더에서 보여 준다). 화면의 isOpenableFile(markdownPaths.ts)과 같은 목록. */
const OPENABLE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?|mp4|webm|mov|m4v|mkv|avi|wmv|mp3|wav|ogg|m4a|flac|aac|pdf|md|markdown|txt|log|json|csv|tsv|xml|ya?ml|docx?|xlsx?|pptx?|odt|ods|odp|rtf|hwpx?)$/i;

// 시험할 때는 따로 된 자료 폴더를 쓴다 (실제 세션·설정과 섞이지 않게).
if (process.env['ENSEMBLE_PROFILE']) {
	app.setPath('userData', process.env['ENSEMBLE_PROFILE']);
}

/** 지금 돌고 있는 코드. 패치로 시작했으면 처음 불린 (설치된) 메인이 채워 둔다. */
interface IBootInfo {
	readonly root: string;
	readonly build: number;
	readonly version: string;
	readonly patched: boolean;
	readonly patchesDir: string;
}

declare global {
	// eslint-disable-next-line no-var
	var __ensembleBoot: IBootInfo | undefined;
}

/** 받아 둔 패치가 있으면 그 코드로 시작한다. 그랬으면 true. */
function bootFromPatch(): boolean {
	if (isDev || globalThis.__ensembleBoot || process.env['ENSEMBLE_NO_PATCH'] === '1') {
		return false;
	}
	const patchesDir = join(app.getPath('userData'), 'patches');
	let chosen: ReturnType<typeof choosePatch>;
	try {
		chosen = choosePatch({ patchesDir, builtinSeq: __ENSEMBLE_BUILD__, baseVersion: installedBase, preferPatch: !app.isPackaged });
	} catch (error) {
		console.log(`[메인] 패치를 고르지 못했습니다: ${error}`);
		return false;
	}
	if (!chosen) {
		return false;
	}
	const seq = chosen.manifest.seq;
	try {
		markTrying(patchesDir, seq);
		globalThis.__ensembleBoot = { root: chosen.root, build: seq, version: chosen.manifest.version, patched: true, patchesDir };
		console.log(`[메인] 패치 ${chosen.manifest.version} · 빌드 ${seq} 로 시작합니다.`);
		createRequire(__filename)(join(chosen.root, 'out', 'main', 'index.js'));
		return true;
	} catch (error) {
		console.log(`[메인] 패치로 시작하지 못해 설치된 코드로 시작합니다: ${error}`);
		globalThis.__ensembleBoot = undefined;
		try {
			markBad(patchesDir, seq);
		} catch {
			// 상태를 못 적어도 이번 시작은 설치된 코드로 한다.
		}
		return false;
	}
}

if (!bootFromPatch()) {
	start();
}

/** 지금 창·엔진이 쓰는 코드. 무중단 적용으로 바뀐다 (메인 코드는 그대로). */
interface ICode {
	readonly root: string;
	readonly build: number;
	readonly version: string;
	readonly patched: boolean;
}

/** 새 엔진이 이 시간 안에 죽으면 적용한 패치가 망가진 것으로 보고 되돌린다. */
const HOT_APPLY_GRACE_MS = 30_000;
/** 코드를 바꾸려고 끈 엔진이 이만큼 지나도 끝나지 않으면 강제로 끈다. */
const ENGINE_STOP_TIMEOUT_MS = 15_000;
/** 패치한 코드로 창을 읽은 뒤 이만큼 지나도 화면(#root)이 비어 있으면 망가진 화면으로 본다. */
const RENDER_CHECK_MS = 20_000;

/** 이름·아이콘을 앙상블 것으로 바꾼 실행 파일이 준비돼 있으면 끼우고 다시 켠다. 그랬으면 true. 아직 창도 엔진도 없을 때 부른다. */
function renewExe(boot: IBootInfo): boolean {
	if (process.platform !== 'win32' || app.isPackaged || isDev) {
		return false;
	}
	try {
		if (!swapInPreparedExe(app.getAppPath(), process.versions.electron, process.execPath)) {
			return false;
		}
	} catch (error) {
		console.log(`[메인] 실행 파일을 바꿔 끼우지 못해 하던 것으로 시작합니다: ${error}`);
		return false;
	}
	// 새 실행 파일이 뜨지 못하면(백신이 막음 등) false 를 준다. 그대로 끝내면 앙상블이 꺼진 채 남으므로 하던 것으로 되돌리고 이어서 켠다.
	const relaunched: unknown = app.relaunch();
	if (relaunched === false) {
		try {
			restoreOriginalExe(app.getAppPath(), process.versions.electron, process.execPath);
			console.log('[메인] 바꿔 끼운 실행 파일이 켜지지 않아 하던 것으로 되돌렸습니다.');
		} catch (error) {
			console.log(`[메인] 바꿔 끼운 실행 파일이 켜지지 않는데 되돌리지 못했습니다: ${error}`);
		}
		return false;
	}
	console.log('[메인] 실행 파일을 앙상블 이름으로 바꿔 끼우고 다시 켭니다.');
	if (boot.patched) {
		try {
			// 창을 띄우지 않고 다시 켜는 것이라, 이 패치가 망가진 것으로 적히지 않게 한다.
			confirmPatch(boot.patchesDir, boot.build);
		} catch (error) {
			console.log(`[메인] 패치 상태를 적지 못했습니다: ${error}`);
		}
	}
	app.exit(0);
	return true;
}

function start(): void {
	const boot: IBootInfo = globalThis.__ensembleBoot ?? {
		root: app.getAppPath(),
		build: __ENSEMBLE_BUILD__,
		version: app.getVersion(),
		patched: false,
		patchesDir: join(app.getPath('userData'), 'patches'),
	};
	let code: ICode = { root: boot.root, build: boot.build, version: boot.version, patched: boot.patched };
	// 이 메인 코드의 지문. 막 불러 온 파일에서 잰다 (그 뒤에 개발 폴더를 다시 빌드해도 돌고 있는 코드는 그대로다).
	const shellPrint = isDev ? undefined : shellHash(boot.root, boot.build);
	let windowPreload = preloadHash(code.root);
	/** 창의 다리(preload)를 읽어 온 코드. 끄지 않고 적용해도 다리가 같으면 창은 이 폴더의 다리를 계속 쓴다. */
	let windowCode: ICode = code;
	/** 무중단 적용 중: 엔진이 끝나면 이 코드로 다시 띄운다. */
	let pendingCode: ICode | undefined;
	/** 무중단 적용 직전 코드와 적용한 때 (새 엔진이 곧바로 죽으면 되돌린다). */
	let previousCode: ICode | undefined;
	let hotAppliedAt = 0;
	/** 망가진 패치에서 되돌리는 중: 엔진이 끝나면 하던 코드로 띄우고, 되돌린 코드를 다시 "이전 코드"로 두지 않는다. */
	let rollingBack = false;

	if (!app.requestSingleInstanceLock()) {
		app.quit();
		process.exit(0);
	}
	if (renewExe(boot)) {
		return;
	}
	setTaskbarIdentity();

	// 로컬 파일(보고에 붙은 그림 등)을 창에 보이는 주소. ensemble-file:///C:/경로
	protocol.registerSchemesAsPrivileged([
		{ scheme: 'ensemble-file', privileges: { standard: false, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
	]);

	let mainWindow: BrowserWindow | undefined;
	let engine: UtilityProcess | undefined;
	let quitting = false;
	/** 정말 끝내는 중 (트레이 메뉴의 종료, 다시 시작, Windows 끄기). 이때는 창 닫기를 트레이로 돌리지 않는다. */
	let exiting = false;
	/** 다시 시작을 이미 부탁했다. */
	let relaunching = false;
	let tray: Tray | undefined;
	let prefs = readPrefs();
	// 자동 실행으로 켜졌고 트레이 모드면 창을 띄우지 않고 트레이에서 시작한다.
	const startHidden = launchedAtLogin() && prefs.trayMode;
	let engineRestarts = 0;

	function log(message: string): void {
		try {
			console.log(`[메인] ${message}`);
		} catch {
			// 출력이 닫혔다 (끄는 중).
		}
	}

	/** 작업 표시줄 아이콘을 앙상블 것으로 지킨다. 못 해도 앱은 그대로 돈다. */
	function keepIcon(): void {
		try {
			keepTaskbarIcon(code.root);
		} catch (error) {
			log(`작업 표시줄 아이콘을 맞추지 못했습니다: ${error}`);
		}
	}

	/** 알림을 띄운다. Electron 이 알림을 준비하며 바로 가기를 일렉트론 아이콘으로 고쳐 쓰지 않게 먼저 맞춰 둔다. */
	function notify(options: Electron.NotificationConstructorOptions, onClick?: () => void): void {
		keepIcon();
		if (!Notification.isSupported()) {
			return;
		}
		const notification = new Notification(options);
		if (onClick) {
			notification.on('click', onClick);
		}
		notification.show();
	}

	// 메인에서 놓친 예외는 오류 창을 띄워 멈춰 세우지 않고 로그로 남긴다 (엔진과 같게).
	process.on('uncaughtException', error => log(`처리하지 못한 오류: ${error?.stack ?? error}`));
	process.on('unhandledRejection', error => log(`처리하지 못한 거부: ${error instanceof Error ? error.stack : error}`));

	function startEngine(): void {
		const child = utilityProcess.fork(join(code.root, 'out', 'main', 'engine.js'), [], {
			serviceName: 'Ensemble Engine',
			stdio: 'pipe',
			env: {
				...process.env,
				ENSEMBLE_USER_DATA: app.getPath('userData'),
				// 휴대폰 화면·스크립트는 지금 코드(패치면 패치 폴더)에서, 세션 버스 도구는 설치 폴더 옆에서 찾는다.
				ENSEMBLE_APP_ROOT: code.root,
				ENSEMBLE_HUB_ROOT: process.env['ENSEMBLE_HUB_ROOT'] || dirname(app.getAppPath()),
				ENSEMBLE_VERSION: code.version,
				ENSEMBLE_BASE_VERSION: installVersion,
				ENSEMBLE_BASE_SCHEME: typeof installedBase === 'string' ? '' : '2',
				ENSEMBLE_CODE_BUILD: isDev ? '0' : String(code.build),
				ENSEMBLE_CODE_PATCHED: code.patched ? '1' : '0',
				ENSEMBLE_PATCHES_DIR: boot.patchesDir,
				ENSEMBLE_SHELL: shellPrint ?? '',
				// 엔진이 새 패치를 받으며 옛 폴더를 지울 때, 이 메인·창·되돌릴 코드가 쓰는 폴더는 남기게 한다.
				ENSEMBLE_KEEP_BUILDS: [boot, windowCode, previousCode].filter(item => item?.patched).map(item => item!.build).join(','),
				// 휴대폰의 다시 시작을 창을 거치지 않고 메인에 바로 부탁해도 된다.
				ENSEMBLE_MAIN_RESTART: '1',
				// 개발 폴더에서 돌면 그 폴더의 .build/pc 에 놓이는 패치(scripts/pc-patch.mjs build)를 받는다.
				ENSEMBLE_LOCAL_PATCH_DIR: process.env['ENSEMBLE_LOCAL_PATCH_DIR'] ?? (app.isPackaged ? '' : join(app.getAppPath(), '.build', 'pc')),
			},
		});
		child.stdout?.on('data', chunk => process.stdout.write(chunk));
		child.stderr?.on('data', chunk => process.stderr.write(chunk));
		child.on('spawn', () => {
			log('엔진 시작');
			// 이미 떠 있는 창은 새 엔진에 다시 잇는다.
			if (mainWindow && !mainWindow.isDestroyed()) {
				connectWindow(mainWindow);
			}
		});
		child.on('message', (message: EngineRequest) => {
			if (message?.type === 'apply-patch' && Number.isSafeInteger(message.seq)) {
				applyPatch(message.seq);
			} else if (message?.type === 'restart') {
				log('휴대폰에서 다시 시작해 달라고 해 앙상블을 다시 켭니다.');
				relaunch();
			}
		});
		child.on('exit', exitCode => {
			if (engine === child) {
				engine = undefined;
			}
			if (quitting) {
				app.exit(0);
				return;
			}
			if (pendingCode) {
				// 무중단 적용: 저장을 마치고 끝난 엔진 대신 새 코드로 띄우고 창을 새로 읽는다.
				previousCode = rollingBack ? undefined : code;
				code = pendingCode;
				pendingCode = undefined;
				hotAppliedAt = rollingBack ? 0 : Date.now();
				rollingBack = false;
				log(`새 코드(빌드 ${code.build})로 엔진을 다시 띄웁니다.`);
				startEngine();
				refreshWindow();
				return;
			}
			if (previousCode && Date.now() - hotAppliedAt < HOT_APPLY_GRACE_MS) {
				log(`새 코드(빌드 ${code.build})의 엔진이 곧바로 멈춰 하던 코드(빌드 ${previousCode.build})로 되돌립니다.`);
				try {
					markBad(boot.patchesDir, code.build);
				} catch {
					// 적지 못해도 되돌린다.
				}
				code = previousCode;
				previousCode = undefined;
				hotAppliedAt = 0;
				startEngine();
				refreshWindow();
				return;
			}
			log(`엔진이 멈춤 (코드 ${exitCode}). 다시 띄웁니다.`);
			// 계속 죽으면 잠깐 쉬었다가 띄운다.
			const delay = Math.min(30_000, 500 * 2 ** Math.min(engineRestarts++, 6));
			setTimeout(() => {
				if (!quitting && !exiting) {
					startEngine();
				}
			}, delay);
		});
		engine = child;
	}

	/**
	 * 엔진을 다른 코드로 바꾸려고 끈다. 저장하고 끝내라고 하고, 끝나면 exit 에서 pendingCode 로 다시 띄운다.
	 * 엔진이 멈춰 끝나지 않으면 기다리다 강제로 끈다 (새 코드가 영영 뜨지 않고 다음 패치도 막히지 않게).
	 */
	function stopEngineToSwap(child: UtilityProcess): void {
		try {
			child.postMessage({ type: 'shutdown' });
		} catch (error) {
			log(`엔진에 끝내라고 하지 못했습니다: ${error}`);
		}
		setTimeout(() => {
			if (engine === child) {
				log('엔진이 15초 안에 끝나지 않아 강제로 끕니다.');
				killEngineTree(child);
			}
		}, ENGINE_STOP_TIMEOUT_MS);
	}

	/**
	 * 엔진과 그 아래 에이전트 CLI 까지 함께 끈다. Windows 는 부모를 꺼도 자식이 남아,
	 * 엔진만 끄면 옛 에이전트가 하던 차례를 계속하고 새 엔진이 같은 세션에 또 띄운다.
	 */
	function killEngineTree(child: UtilityProcess): void {
		const pid = child.pid;
		if (process.platform !== 'win32' || pid === undefined) {
			child.kill();
			return;
		}
		try {
			const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
			killer.on('error', () => child.kill());
			killer.on('exit', code => {
				if (code !== 0 && engine === child) {
					child.kill();
				}
			});
		} catch {
			child.kill();
		}
	}

	/**
	 * 받아 둔 패치를 끄지 않고 적용한다. 서명·지문을 다시 맞춰 보고, 메인 코드가 지금과 같을 때만.
	 * 엔진에 저장하고 끝내라고 한 뒤, 끝나면 (exit) 새 코드로 다시 띄운다.
	 */
	function applyPatch(seq: number): void {
		if (pendingCode || quitting || exiting || isDev || (code.patched && code.build === seq)) {
			return;
		}
		const root = join(boot.patchesDir, String(seq));
		const manifest = readPatchDir(root, installedBase);
		if (!manifest || readPatchState(boot.patchesDir).bad.includes(seq)) {
			log(`패치 ${seq} 을(를) 적용하지 않습니다: 서명·지문이 맞지 않거나 망가진 패치입니다.`);
			return;
		}
		if (!shellPrint || shellHash(root, seq) !== shellPrint) {
			log(`패치 ${seq} 은(는) 앱 바깥 틀이 달라 다시 시작해야 적용됩니다.`);
			return;
		}
		try {
			markTrying(boot.patchesDir, seq);
		} catch (error) {
			log(`패치 시도 표시를 적지 못했습니다: ${error}`);
		}
		pendingCode = { root, build: seq, version: manifest.version, patched: true };
		log(`패치 ${manifest.version} · 빌드 ${seq} 을(를) 끄지 않고 적용합니다.`);
		if (engine) {
			stopEngineToSwap(engine);
		} else {
			previousCode = code;
			code = pendingCode;
			pendingCode = undefined;
			hotAppliedAt = Date.now();
			startEngine();
			refreshWindow();
		}
	}

	/**
	 * 패치한 코드로 창을 읽은 뒤, 화면이 정말 그려졌는지(#root 가 비지 않았는지) 보고 패치를 확인한다.
	 * 앙상블 세션이 앙상블을 고치다 화면을 깨뜨린 패치를 만들어도, PC 화면이 하얗게 남지 않고 하던 코드로 돌아온다.
	 * - 끄지 않고 적용한 패치: 하던 코드로 끄지 않고 되돌린다.
	 * - 켤 때 고른 패치: 그 패치를 빼고 다시 시작한다(다음 시작은 이전 패치나 설치된 코드로).
	 */
	function watchRenderer(window: BrowserWindow, checked: ICode): void {
		// 아직 확인하지 않은 패치(켤 때 고른 것·끄지 않고 적용한 것)만 본다. 확인한 뒤 창을 다시 읽을 때는 보지 않는다.
		let trying: number | undefined;
		try {
			trying = readPatchState(boot.patchesDir).trying;
		} catch {
			trying = undefined;
		}
		if (trying !== checked.build) {
			return;
		}
		// 시계 대신 본 횟수로 센다(그 사이 PC 가 잠들어도 잘못 판단하지 않게).
		let tries = 0;
		const stale = () => window.isDestroyed() || mainWindow !== window || code.build !== checked.build || !!pendingCode || exiting || quitting;
		// 그려지자마자 확인을 적는다(켠 직후 끄더라도 멀쩡한 패치를 망가진 것으로 적지 않게). 그 전에는 1초마다 본다.
		const poll = () => {
			if (stale()) {
				return;
			}
			window.webContents.executeJavaScript(`(document.getElementById('root')?.childElementCount ?? 0) > 0`, true).then(
				(drawn: unknown) => drawn === true,
				() => false,
			).then(drawn => {
				if (stale()) {
					return;
				}
				if (drawn) {
					try {
						confirmPatch(boot.patchesDir, checked.build);
					} catch (error) {
						log(`패치 확인을 적지 못했습니다: ${error}`);
					}
					return;
				}
				if (++tries < RENDER_CHECK_MS / 1000) {
					setTimeout(poll, 1000);
					return;
				}
				brokenRenderer(checked);
			});
		};
		setTimeout(poll, 500);
	}

	/** 패치한 코드의 화면이 그려지지 않았다. 그 패치를 빼고 하던 코드로 돌아간다. */
	function brokenRenderer(checked: ICode): void {
		log(`새 코드(빌드 ${checked.build})의 화면이 ${RENDER_CHECK_MS / 1000}초 동안 그려지지 않았습니다.`);
		try {
			markBad(boot.patchesDir, checked.build);
		} catch {
			// 적지 못해도 되돌린다.
		}
		const notice = (body: string) => {
			notify({ title: '앙상블 새 코드의 화면이 뜨지 않았습니다', body, icon: appIcon(code.root) });
		};
		if (previousCode) {
			const good = previousCode;
			log(`하던 코드(빌드 ${good.build})로 끄지 않고 되돌립니다.`);
			notice(`빌드 ${checked.build} 을(를) 빼고 하던 코드(빌드 ${good.build})로 되돌렸습니다.`);
			rollingBack = true;
			pendingCode = good;
			if (engine) {
				stopEngineToSwap(engine);
			} else {
				previousCode = undefined;
				code = good;
				pendingCode = undefined;
				rollingBack = false;
				startEngine();
				refreshWindow();
			}
			return;
		}
		log('이 패치를 빼고 다시 시작합니다.');
		notice(`빌드 ${checked.build} 을(를) 빼고 다시 시작합니다.`);
		relaunch();
	}

	/**
	 * 지금 창·엔진을 저장하고 끝낸 뒤 새로 시작한다. 새로 시작할 때 받아 둔 패치를 고른다.
	 * 자동 실행으로 켜졌던 앱이면 그 표시는 빼고 다시 시작한다 (다시 시작한 창은 보여야 한다).
	 */
	function relaunch(): void {
		// 두 번 부르면 앙상블이 두 개 뜬다 (app.relaunch 는 부른 만큼 띄운다).
		if (relaunching) {
			return;
		}
		relaunching = true;
		exiting = true;
		app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== AUTOSTART_ARG) });
		app.quit();
	}

	/** 창이 새 코드의 화면을 읽게 한다. 창의 다리(preload)가 바뀌었으면 창을 새로 만든다 (크기·위치는 그대로). */
	function refreshWindow(): void {
		const window = mainWindow;
		if (!window || window.isDestroyed()) {
			return;
		}
		// 새 코드에 든 아이콘으로 바꾼다 (그림이 그대로면 같은 그림).
		window.setIcon(appIcon(code.root));
		keepIcon();
		tray?.setImage(trayIcon(code.root));
		const nextPreload = preloadHash(code.root);
		// 다리가 같아도 창이 다리를 읽어 온 폴더가 사라졌으면 (옛 패치를 지움) 다시 읽을 때 다리가 없어지므로 창을 새로 만든다.
		if (nextPreload === windowPreload && existsSync(join(windowCode.root, 'out', 'preload', 'index.js'))) {
			void window.loadFile(join(code.root, 'out', 'renderer', 'index.html'));
			return;
		}
		windowPreload = nextPreload;
		const maximized = window.isMaximized();
		const next = createWindow({ bounds: window.getNormalBounds(), show: window.isVisible() });
		if (maximized) {
			next.maximize();
		}
		mainWindow = next;
		window.destroy();
	}

	/** 창과 엔진 사이에 새 통로를 만든다. 창을 다시 읽을 때마다 부른다. */
	function connectWindow(window: BrowserWindow): void {
		if (!engine) {
			return;
		}
		const { port1, port2 } = new MessageChannelMain();
		engine.postMessage({ type: 'connect' }, [port1]);
		window.webContents.postMessage('engine-port', null, [port2]);
		engineRestarts = 0;
	}

	/** 창 단추(최소화·최대화·닫기)를 막은 창. 그림·영상을 크게 볼 때 그 위에 떠 있는 창 단추가 잘못 눌리지 않게 한다. */
	const lockedControls = new WeakSet<BrowserWindow>();

	let themeSymbol = '';
	function titleBarOverlay(window: BrowserWindow): Electron.TitleBarOverlayOptions {
		const dark = nativeTheme.shouldUseDarkColors;
		// 막은 동안은 단추 그림을 투명하게 해 숨긴다. 최소화·최대화 자리는 누르기가 화면으로 가지만,
		// 닫기 자리(오른쪽 끝 46×36)는 막혀도 누르기를 먹으므로 그림 보기 창은 그 자리를 비워 둔다.
		const symbolColor = lockedControls.has(window) ? '#00000000' : themeSymbol || (dark ? '#e9e6ff' : '#291e56');
		return { color: '#00000000', symbolColor, height: 36 };
	}

	/** 창 단추를 켜거나 막는다. 막아도 앱을 끝내거나 다시 시작할 때는 풀린다 (before-quit·화면 다시 읽기). */
	function setWindowControls(window: BrowserWindow, enabled: boolean): void {
		if (window.isDestroyed() || enabled === !lockedControls.has(window)) {
			return;
		}
		if (enabled) {
			lockedControls.delete(window);
		} else {
			lockedControls.add(window);
		}
		window.setMinimizable(enabled);
		window.setMaximizable(enabled);
		window.setClosable(enabled);
		window.setTitleBarOverlay(titleBarOverlay(window));
	}

	function createWindow(place?: { bounds: Electron.Rectangle; show: boolean }): BrowserWindow {
		windowCode = code;
		const window = new BrowserWindow({
			...(place?.bounds ?? { width: 1480, height: 940 }),
			minWidth: 900,
			minHeight: 600,
			show: false,
			title: '앙상블',
			icon: appIcon(code.root),
			backgroundColor: nativeTheme.shouldUseDarkColors ? '#110b23' : '#e5e1fa',
			titleBarStyle: 'hidden',
			titleBarOverlay: { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e9e6ff' : '#291e56', height: 36 },
			autoHideMenuBar: true,
			webPreferences: {
				preload: join(code.root, 'out', 'preload', 'index.js'),
				sandbox: false,
				contextIsolation: true,
				nodeIntegration: false,
				spellcheck: false,
				additionalArguments: [`--ensemble-version=${code.version}`],
			},
		});
		// 화면을 다시 읽거나 화면이 죽으면 그림 보기도 사라지므로 창 단추를 되살린다.
		window.webContents.on('did-start-loading', () => setWindowControls(window, true));
		window.webContents.on('did-navigate', () => setWindowControls(window, true));
		window.webContents.on('render-process-gone', () => setWindowControls(window, true));
		// 화면이 멈추면 그림 보기를 닫을 수 없으니 창 단추를 되살려 창을 끌 수 있게 한다.
		window.on('unresponsive', () => setWindowControls(window, true));
		window.once('ready-to-show', () => {
			if (place ? place.show : !startHidden) {
				window.show();
			}
		});
		window.on('closed', () => {
			if (mainWindow === window) {
				mainWindow = undefined;
			}
		});
		// 트레이 모드: 닫기 단추는 창만 숨기고 앙상블(세션·휴대폰 연결)은 계속 돈다.
		window.on('close', event => {
			if (exiting || quitting || !prefs.trayMode) {
				return;
			}
			event.preventDefault();
			window.hide();
			if (!prefs.trayHintShown) {
				prefs = { ...prefs, trayHintShown: true };
				savePrefs();
				notify({ title: '앙상블은 트레이에서 계속 돌아갑니다', body: '다시 열려면 트레이 아이콘을 누르세요. 끝내려면 트레이 아이콘 메뉴의 종료를 누르세요.', icon: appIcon(code.root) });
			}
		});
		// Windows 를 끄거나 로그아웃할 때는 막지 않는다.
		window.on('query-session-end', () => {
			exiting = true;
		});
		window.on('session-end', () => {
			exiting = true;
		});
		// 시험 실행: 창이 가려져도 움직임을 멈추지 않는다 (화면 찍기).
		if (process.env['ENSEMBLE_NO_THROTTLE'] === '1') {
			window.webContents.setBackgroundThrottling(false);
		}
		window.webContents.on('did-finish-load', () => {
			connectWindow(window);
			// 패치로 처음 시작했거나 끄지 않고 적용했다면, 화면이 정말 그려지는지 본 뒤 잘 된 것으로 적는다.
			if (code.patched && !isDev) {
				watchRenderer(window, code);
			}
		});
		// 창 안의 링크는 기본 브라우저로 연다. 화면이 스스로 그리는 첨부 편집 창(빈 창)만 띄워 준다.
		window.webContents.setWindowOpenHandler(({ url, frameName }) => {
			if (url === 'about:blank' && frameName.startsWith('ensemble-attachment-')) {
				return {
					action: 'allow',
					overrideBrowserWindowOptions: {
						parent: window,
						title: '첨부 편집',
						icon: appIcon(code.root),
						backgroundColor: '#101218',
						autoHideMenuBar: true,
						minWidth: 520,
						minHeight: 420,
						// 본 창에 딸린 창은 작업 표시줄 단추가 없어, 최소화하면 되돌릴 곳이 없다.
						minimizable: false,
						// 새 창은 샌드박스가 기본이라 본 창(샌드박스 없음)과 프로세스가 갈려 내용을 그릴 수 없다.
						webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false, spellcheck: false },
					},
				};
			}
			if (/^https?:/i.test(url)) {
				void shell.openExternal(url);
			}
			return { action: 'deny' };
		});
		window.webContents.on('did-create-window', child => {
			child.removeMenu();
			// 편집 창에서는 다른 곳으로 가거나 창을 더 띄우지 않는다.
			child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
			child.webContents.on('will-navigate', event => event.preventDefault());
			// 화면이 죽으면 편집 창도 내용이 사라진다. 빈 창만 남지 않게 닫는다.
			child.webContents.on('render-process-gone', () => child.destroy());
			// 본 창을 트레이로 숨기면 함께 숨고, 다시 열면 함께 보인다.
			const hide = () => child.hide();
			const show = () => child.showInactive();
			window.on('hide', hide);
			window.on('show', show);
			child.once('closed', () => {
				if (!window.isDestroyed()) {
					window.off('hide', hide);
					window.off('show', show);
				}
			});
		});
		window.webContents.on('will-navigate', (event, url) => {
			const own = isDev ? url.startsWith(process.env['ELECTRON_RENDERER_URL']!) : url.startsWith('file:');
			if (!own) {
				event.preventDefault();
				if (/^https?:/i.test(url)) {
					void shell.openExternal(url);
				}
			}
		});
		if (isDev) {
			void window.loadURL(process.env['ELECTRON_RENDERER_URL']!);
		} else {
			void window.loadFile(join(code.root, 'out', 'renderer', 'index.html'));
		}
		return window;
	}

	function savePrefs(): void {
		try {
			writePrefs(prefs);
		} catch (error) {
			log(`앱 설정을 저장하지 못했습니다: ${error}`);
		}
	}

	/** 창을 앞으로 (트레이에 숨어 있었으면 다시 보인다). */
	function showWindow(): void {
		if (!mainWindow || mainWindow.isDestroyed()) {
			return;
		}
		keepIcon();
		if (mainWindow.isMinimized()) {
			mainWindow.restore();
		}
		mainWindow.show();
		mainWindow.focus();
	}

	/** 트레이 모드일 때만 트레이 아이콘을 둔다. */
	function updateTray(): void {
		if (!prefs.trayMode) {
			tray?.destroy();
			tray = undefined;
			// 트레이에 숨어 있던 창은 다시 보인다 (숨은 채로 끌 길이 없어지지 않게).
			if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
				showWindow();
			}
			return;
		}
		if (tray) {
			return;
		}
		tray = new Tray(trayIcon(code.root));
		tray.setToolTip('앙상블');
		tray.setContextMenu(Menu.buildFromTemplate([
			{ label: '앙상블 열기', click: () => showWindow() },
			{ type: 'separator' },
			{ label: '종료', click: () => { exiting = true; app.quit(); } },
		]));
		tray.on('click', () => showWindow());
		tray.on('double-click', () => showWindow());
	}

	function registerNative(): void {
		ipcMain.handle('native:getStartup', () => startupSettings(prefs));
		ipcMain.handle('native:setStartup', (_event, change: { autoStart?: unknown; trayMode?: unknown }) => {
			if (typeof change?.trayMode === 'boolean' && change.trayMode !== prefs.trayMode) {
				prefs = { ...prefs, trayMode: change.trayMode };
				savePrefs();
				updateTray();
			}
			if (typeof change?.autoStart === 'boolean') {
				setAutoStart(change.autoStart);
			}
			return startupSettings(prefs);
		});
		ipcMain.handle('native:pickFolder', async (event, defaultPath?: string) => {
			const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
			const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : undefined };
			const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
			return result.canceled ? undefined : result.filePaths[0];
		});
		ipcMain.handle('native:pickFiles', async event => {
			const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
			const options: Electron.OpenDialogOptions = { properties: ['openFile', 'multiSelections'] };
			const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
			return result.canceled ? [] : result.filePaths;
		});
		ipcMain.handle('native:openPath', async (_event, path: string) => {
			const target = String(path);
			// 네트워크 경로(UNC)는 열지 않는다 (SMB 로그인 정보 유출). 폴더와 문서·그림·소리·영상만 기본 앱으로 열고,
			// 실행 파일·스크립트·바로 가기 등은 실행하지 않고 폴더에서 보여 준다.
			if (/^[\\/]{2}/.test(target) || /[\r\n\0]/.test(target)) {
				return '네트워크 경로는 열지 않습니다';
			}
			const stat = await fsPromises.stat(target).catch(() => undefined);
			if (stat?.isDirectory() || OPENABLE_FILE.test(target)) {
				return shell.openPath(target);
			}
			if (stat) {
				shell.showItemInFolder(target);
				return '';
			}
			return '파일을 찾지 못했습니다';
		});
		ipcMain.on('native:showItemInFolder', (_event, path: string) => {
			if (!/^[\\/]{2}/.test(String(path))) { // 네트워크 경로(UNC)는 건드리지 않는다
				shell.showItemInFolder(String(path));
			}
		});
		ipcMain.handle('native:openExternal', async (_event, url: string) => {
			if (/^https?:\/\//i.test(String(url))) {
				await shell.openExternal(String(url));
			}
		});
		ipcMain.on('native:copyText', (_event, text: string) => clipboard.writeText(String(text)));
		ipcMain.on('native:setTheme', (event, theme: string, background: unknown, symbol: unknown) => {
			if (theme === 'system' || theme === 'light' || theme === 'dark') {
				nativeTheme.themeSource = theme;
				const window = BrowserWindow.fromWebContents(event.sender);
				const validColor = /^#[a-f0-9]{6}$/i;
				if (window && !window.isDestroyed() && typeof background === 'string' && validColor.test(background)
					&& typeof symbol === 'string' && validColor.test(symbol)) {
					themeSymbol = symbol;
					window.setBackgroundColor(background);
					window.setTitleBarOverlay(titleBarOverlay(window));
				}
			}
		});
		ipcMain.on('native:restart', () => relaunch());
		ipcMain.on('native:setWindowControls', (event, enabled: unknown) => {
			const window = BrowserWindow.fromWebContents(event.sender);
			if (window && !window.isDestroyed()) {
				setWindowControls(window, enabled !== false);
			}
		});
		ipcMain.on('native:notify', (_event, title: string, body: string) => {
			notify({ title: String(title), body: String(body), silent: false }, () => showWindow());
		});
		// 로그인 명령은 사용자가 직접 브라우저에서 로그인해야 하므로 보이는 터미널에서 연다.
		ipcMain.handle('native:openTerminal', async (_event, command: string) => {
			const allowed = ['claude auth login', 'codex login'];
			if (!allowed.includes(String(command))) {
				throw new Error('열 수 없는 명령입니다.');
			}
			if (process.platform === 'win32') {
				spawn('cmd.exe', ['/c', 'start', '"앙상블 로그인"', 'powershell.exe', '-NoExit', '-Command', String(command)], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
			} else if (process.platform === 'darwin') {
				spawn('osascript', ['-e', `tell application "Terminal" to do script "${command}"`], { detached: true, stdio: 'ignore' }).unref();
			} else {
				spawn('x-terminal-emulator', ['-e', String(command)], { detached: true, stdio: 'ignore' }).unref();
			}
		});
	}

	// 이미 떠 있을 때 다시 실행하면 (트레이에 숨어 있었어도) 창을 앞으로 보인다.
	app.on('second-instance', () => showWindow());

	app.on('before-quit', event => {
		exiting = true;
		// 닫기를 막아 둔 창은 끝낼 때 닫히지 않으므로 먼저 푼다.
		for (const window of BrowserWindow.getAllWindows()) {
			setWindowControls(window, true);
		}
		if (!engine) {
			return;
		}
		// 엔진이 저장을 마치고 끝낼 때까지 기다린다. 5초가 넘으면 그냥 끝낸다.
		event.preventDefault();
		if (quitting) {
			return;
		}
		quitting = true;
		engine.postMessage({ type: 'shutdown' });
		setTimeout(() => app.exit(0), 5000);
	});

	app.on('window-all-closed', () => app.quit());

	void app.whenReady().then(() => {
		protocol.handle('ensemble-file', async request => {
			// ensemble-file:///C:/폴더/파일.png → file:///C:/폴더/파일.png
			let raw: string;
			try {
				raw = decodeURIComponent(request.url.slice('ensemble-file://'.length)).replace(/^\/(?=[A-Za-z]:)/, '');
			} catch {
				return new Response('잘못된 주소', { status: 400 });
			}
			// 드라이브 경로의 그림·영상·소리·문서만 내준다. UNC(\\서버, //서버)를 읽으면 SMB 연결로 로그인 정보(NTLM)가 새어 나갈 수 있다.
			if (!/^[A-Za-z]:[\\/]/.test(raw) || /[\r\n\0]/.test(raw) || (!SERVABLE_FILE.test(raw) && !isVideoPath(raw))) {
				return new Response('내줄 수 없는 파일', { status: 403 });
			}
			// 앱 화면에서 그림·영상을 캔버스에 그릴 때만 출처 간 읽기를 허용한다.
			const origin = request.headers.get('origin');
			const video = isVideoPath(raw);
			const media = video || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(raw);
			const appOrigin = isDev ? new URL(process.env['ELECTRON_RENDERER_URL']!).origin : 'file://';
			if (origin && origin !== appOrigin) {
				return new Response(null, { status: 403 });
			}
			const response = video ? await serveVideo(request, raw) : await net.fetch(pathToFileURL(raw).toString());
			if (!media || !origin) {
				return response;
			}
			const headers = new Headers(response.headers);
			headers.set('Access-Control-Allow-Origin', appOrigin);
			headers.append('Vary', 'Origin');
			return new Response(response.body, { status: response.status, headers });
		});
		keepIcon();
		registerNative();
		startEngine();
		mainWindow = createWindow();
		updateTray();
		nativeTheme.on('updated', () => {
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.setTitleBarOverlay(titleBarOverlay(mainWindow));
			}
		});
	});
}
