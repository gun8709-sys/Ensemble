// 엔진 프로세스. Electron 의 utilityProcess 로 돈다.
// 세션 허브와 휴대폰 연결을 띄우고, 창마다 받은 MessagePort 로 요청을 받고 사건을 보낸다.
// 꺼질 때는 메인 프로세스의 shutdown 지시를 받아 저장을 마치고 끝낸다.

import * as os from 'node:os';
import type { MessagePortMain } from 'electron';
import { ENGINE_EVENTS, EngineControl, EngineEventName, EngineRequest, HUB_METHODS, IEngineEvent, IRpcRequest, MOBILE_METHODS, RpcResponse, UPDATE_METHODS } from '../shared/protocol.js';
import { dirname, join } from 'path';
import { runEach } from './sessionHub/common/signal.js';
import { MobileConnectCore } from './sessionHub/node/mobileConnectService.js';
import { WindowsPcPower } from './sessionHub/node/pcPower.js';
import { PcPatchService } from './sessionHub/node/pcPatchService.js';
import { createAgentProcess } from './sessionHub/node/sessionHubAgentProcess.js';
import { resolveBusStateDir } from './sessionHub/node/sessionHubBusClient.js';
import { SessionHubCore } from './sessionHub/node/sessionHubService.js';
import { sessionStorageRoot } from './sessionHub/node/sessionStorage.js';
import { resolveTaskDir } from './sessionHub/node/taskJournal.js';

const userData = process.env['ENSEMBLE_USER_DATA'];
const appRoot = process.env['ENSEMBLE_APP_ROOT'];
const version = process.env['ENSEMBLE_VERSION'] || '0.0.0';
if (!userData || !appRoot) {
	throw new Error('ENSEMBLE_USER_DATA, ENSEMBLE_APP_ROOT 가 필요합니다.');
}

function log(message: string): void {
	console.log(`[엔진] ${message}`);
}

const sessionRoot = sessionStorageRoot(userData, process.execPath, process.env, log);
const hub = new SessionHubCore({
	dataDir: join(sessionRoot, 'sessionHub'),
	historyDir: join(sessionRoot, 'SessionHubHistory'),
	taskDir: resolveTaskDir(process.env, log),
	hubRoot: process.env['ENSEMBLE_HUB_ROOT'] || dirname(appRoot),
	taskEventScript: join(appRoot, 'scripts', 'task-event.mjs'),
	busStateDir: resolveBusStateDir(),
	agentFactory: createAgentProcess,
	idleTimeoutMs: 20 * 60 * 1000,
	cleanupCheckMs: 10 * 60 * 1000,
	// 시험 실행에서는 다른 앱과 같이 쓰는 세션 버스에 붙지 않을 수 있다.
	autoAttachBus: process.env['ENSEMBLE_NO_BUS'] !== '1',
	checkProviders: true,
	// Claude·Codex CLI 자동 업데이트는 5분마다 조건을 본다. 시험 앙상블(ENSEMBLE_TRY)은 이 PC 의 CLI 를 바꾸지 않게 끈다.
	cliUpdateCheckMs: process.env['ENSEMBLE_TRY'] === '1' ? 0 : 5 * 60 * 1000,
	log,
});

const mobile: MobileConnectCore = new MobileConnectCore({
	dataDir: join(sessionRoot, 'sessionHub', 'mobile'),
	webRoot: join(appRoot, 'resources', 'ensemble-mobile'),
	attachmentsDir: join(sessionRoot, 'sessionHub', 'attachments'),
	// 개발 PC 에서는 pnpm mobile:apk 가 만든 APK 를 휴대폰에 알린다(.build/pc 옆의 .build/mobile).
	mobileApk: process.env['ENSEMBLE_MOBILE_APK'] || (process.env['ENSEMBLE_LOCAL_PATCH_DIR'] ? join(dirname(process.env['ENSEMBLE_LOCAL_PATCH_DIR']), 'mobile', 'Ensemble.apk') : undefined),
	hub,
	computerName: process.env['COMPUTERNAME'] || os.hostname() || 'PC',
	version,
	treatLoopbackAsRelayed: true,
	// 휴대폰 메뉴에서 PC 앙상블 새 버전을 확인·적용하고 다시 시작한다 (updater 는 아래에서 만든다. 부를 때는 이미 있다).
	pc: {
		getStatus: () => updater.getStatus(),
		check: () => updater.check(),
		apply: () => updater.apply(),
		restart: () => requestRestart(),
	},
	// 휴대폰 메뉴에서 이 PC 를 끄기·절전·다시 켜기.
	power: new WindowsPcPower(log),
	log,
});

/** 지금 일하는 세션 수. 받아 둔 패치는 이것이 0 일 때 끄지 않고 적용한다. */
let busySessions = 0;

// PC 앱 패치: NAS 중계(와 개발 폴더의 .build/pc)에서 새 코드를 받아 둔다.
// 앱 바깥 틀이 같으면 일하는 세션이 없을 때 메인 프로세스에 부탁해 끄지 않고 적용하고, 다르면 다음 시작 때 고른다.
const updater: PcPatchService = new PcPatchService({
	patchesDir: process.env['ENSEMBLE_PATCHES_DIR'] || join(userData, 'patches'),
	current: {
		version,
		build: Number(process.env['ENSEMBLE_CODE_BUILD']) || 0,
		patched: process.env['ENSEMBLE_CODE_PATCHED'] === '1',
	},
	baseVersion: process.env['ENSEMBLE_BASE_SCHEME'] === '2'
		? { version: process.env['ENSEMBLE_BASE_VERSION'] || version, versionScheme: 2 }
		: process.env['ENSEMBLE_BASE_VERSION'] || version,
	getRelay: () => mobile.getRelaySettings(),
	relayBlocked: () => {
		const relay = mobile.getRelayState();
		return relay.connected ? undefined : `NAS 중계에 연결되면 확인합니다. 지금 중계: ${relay.state}${relay.error ? ` — ${relay.error}` : ''}`;
	},
	// 개발 실행·시험 실행(빌드 번호 없음)과 ENSEMBLE_NO_UPDATE=1 에서는 저절로 확인하지 않는다.
	autoCheck: process.env['ENSEMBLE_NO_UPDATE'] !== '1' && !!Number(process.env['ENSEMBLE_CODE_BUILD']),
	localDir: process.env['ENSEMBLE_LOCAL_PATCH_DIR'] || undefined,
	shell: process.env['ENSEMBLE_SHELL'] || undefined,
	// 메인 프로세스·창이 쓰는 패치 폴더는 새 패치를 받아도 지우지 않는다.
	keep: (process.env['ENSEMBLE_KEEP_BUILDS'] ?? '').split(',').map(Number).filter(seq => Number.isSafeInteger(seq) && seq > 0),
	busyCount: () => busySessions,
	requestApply: seq => {
		const request: EngineRequest = { type: 'apply-patch', seq };
		process.parentPort.postMessage(request);
	},
	autoApply: true,
	log,
});

const ports = new Set<MessagePortMain>();

function broadcast(event: EngineEventName, data: unknown): void {
	const message: IEngineEvent = { event, data };
	for (const port of ports) {
		port.postMessage(message);
	}
}

hub.onSnapshot(snapshot => {
	busySessions = snapshot.sessions.filter(session => session.state === 'busy').length;
	broadcast('snapshot', snapshot);
});
hub.onEntry(entry => broadcast('entry', entry));
hub.onTasks(() => broadcast('tasks', undefined));
hub.onReport(report => broadcast('report', report));
hub.onProviders(providers => broadcast('providers', providers));
let relayWasConnected = false;
mobile.onStatus(status => {
	broadcast('mobile', status);
	// 중계가 새로 연결되면(= 이 PC 가 등록돼 있음) 못 했던 업데이트 확인을 바로 한다.
	const connected = status.relay.state === '연결됨';
	if (connected && !relayWasConnected) {
		updater.relayConnected();
	}
	relayWasConnected = connected;
});
updater.onStatus(status => {
	broadcast('update', status);
	mobile.pcChanged();
});

/**
 * 휴대폰이 다시 시작을 눌렀다. 휴대폰이 답을 받은 뒤 메인 프로세스가 저장하고 끈 뒤 새로 띄우게 한다.
 * 메인에 바로 부탁할 수 있으면 그렇게 하고 (창이 없거나 끊겨도 된다), 옛 메인이면 창을 거쳐 부탁한다.
 */
let restartAsked = 0;
function requestRestart(): void {
	const direct = process.env['ENSEMBLE_MAIN_RESTART'] === '1';
	if (!direct && !ports.size) {
		throw new Error('PC 앙상블 창과 연결이 끊겨 휴대폰에서 다시 시작할 수 없습니다. PC 에서 앙상블을 껐다 켜 주세요.');
	}
	if (Date.now() - restartAsked < 60_000) {
		return;
	}
	restartAsked = Date.now();
	log('휴대폰에서 앙상블을 다시 시작해 달라고 했습니다.');
	setTimeout(() => {
		if (direct) {
			const request: EngineRequest = { type: 'restart' };
			process.parentPort.postMessage(request);
		} else {
			broadcast('restart', { from: 'mobile' });
		}
	}, 800);
}
void ENGINE_EVENTS;

const hubMethods = new Set<string>(HUB_METHODS);
const mobileMethods = new Set<string>(MOBILE_METHODS);
const updateMethods = new Set<string>(UPDATE_METHODS);

async function invoke(method: string, args: readonly unknown[]): Promise<unknown> {
	const dot = method.indexOf('.');
	const scope = method.slice(0, dot);
	const name = method.slice(dot + 1);
	if (scope === 'hub' && hubMethods.has(name)) {
		return (hub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args);
	}
	if (scope === 'mobile' && mobileMethods.has(name)) {
		return (mobile as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args);
	}
	if (scope === 'update' && updateMethods.has(name)) {
		return (updater as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name](...args);
	}
	throw new Error(`없는 기능입니다: ${method}`);
}

function attach(port: MessagePortMain): void {
	ports.add(port);
	port.on('message', async event => {
		const request = event.data as IRpcRequest;
		if (!request || typeof request.id !== 'number' || typeof request.method !== 'string') {
			return;
		}
		let response: RpcResponse;
		try {
			const value = await invoke(request.method, Array.isArray(request.args) ? request.args : []);
			response = { id: request.id, ok: true, value };
		} catch (error) {
			response = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		try {
			port.postMessage(response);
		} catch {
			// 창이 닫혔다.
		}
	});
	port.on('close', () => ports.delete(port));
	port.start();
}

let shuttingDown = false;
function shutdown(): void {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	// 저장은 동기로 디스크에 내린다. 에이전트 프로세스도 여기서 정리된다.
	// 하나가 실패해도 나머지는 끈다 (세션 저장·에이전트 끄기를 건너뛰지 않게).
	runEach([
		() => updater.dispose(),
		() => mobile.dispose(),
		() => hub.dispose(),
	], error => log(`끄는 중 오류: ${error instanceof Error ? error.stack ?? error.message : error}`));
	process.exit(0);
}

process.parentPort.on('message', event => {
	const control = event.data as EngineControl;
	if (control?.type === 'connect' && event.ports[0]) {
		attach(event.ports[0]);
	} else if (control?.type === 'shutdown') {
		shutdown();
	}
});

process.on('uncaughtException', error => log(`처리하지 못한 오류: ${error?.stack ?? error}`));
process.on('unhandledRejection', error => log(`처리하지 못한 거부: ${error instanceof Error ? error.stack : error}`));

log(`시작 (자료 ${sessionRoot})`);
