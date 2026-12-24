// 엔진 프로세스. Electron 의 utilityProcess 로 돈다.
// 세션 허브와 휴대폰 연결을 띄우고, 창마다 받은 MessagePort 로 요청을 받고 사건을 보낸다.
// 꺼질 때는 메인 프로세스의 shutdown 지시를 받아 저장을 마치고 끝낸다.

import type { MessagePortMain } from 'electron';
import { ENGINE_EVENTS, EngineControl, EngineEventName, EngineRequest, HUB_METHODS, IEngineEvent, IRpcRequest, MOBILE_METHODS, RpcResponse, UPDATE_METHODS } from '../shared/protocol.js';
import { existsSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { runEach } from './sessionHub/common/signal.js';
import { carryClaudeMemory } from './sessionHub/node/agentFolders.js';
import { createAgentProcess } from './sessionHub/node/sessionHubAgentProcess.js';
import { resolveBusStateDir } from './sessionHub/node/sessionHubBusClient.js';
import { SessionHubCore } from './sessionHub/node/sessionHubService.js';
import { agentPlace, installFolder, keepFolder, sessionStorageRoot } from './sessionHub/node/sessionStorage.js';
import type { IAppContext } from '../modules/app.js';
import { moduleDefinitions } from '../modules/engines.js';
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
const hubData = join(sessionRoot, 'sessionHub');
// 세션 자료를 앙상블 폴더 아래에 두었으면 일감 기록과 세션 버스 기록도 거기에 모은다. AppData 에는 접합점만 남는다.
const home = installFolder(process.execPath, process.env);
const gathered = !!home && sessionRoot === join(home, 'data');
const taskDir = gathered && !process.env['ENSEMBLE_TASK_DIR']?.trim() ? keepFolder(join(sessionRoot, 'tasks'), resolveTaskDir(process.env, log), log) : resolveTaskDir(process.env, log);
if (gathered && !process.env['SESSION_CHAT_STATE_DIR']?.trim()) {
	// 버스를 함께 쓰는 다른 앱과 만나는 이름이 이 경로로 정해지므로, 경로는 그대로 쓰고 내용만 옮긴다.
	// 둘이 따로 있으면 버스는 예전 경로의 것을 계속 쓴다.
	keepFolder(join(sessionRoot, 'session-bus'), resolveBusStateDir(), log);
}
if (gathered) {
	// 옮기지 못한 동안 예전 자리에 모아 둔 시험·리뷰 폴더도 함께 옮긴다.
	for (const name of ['tests', 'reviews']) {
		if (existsSync(join(userData, name))) { keepFolder(join(sessionRoot, name), join(userData, name), log); }
	}
	carryClaudeMemory(join(userData, 'sessionHub', 'workspaces'), join(hubData, 'workspaces'), log);
}
const place = gathered ? agentPlace(home, sessionRoot, log) : undefined;
const app: IAppContext = {
	appRoot, userData, hubData, version,
	env: process.env,
	emit: (event, data) => broadcast(event, data),
	restart: () => requestRestart(),
	applyPatch: seq => {
		const request: EngineRequest = { type: 'apply-patch', seq };
		process.parentPort.postMessage(request);
	},
};
const ports = new Set<MessagePortMain>();

const hub = new SessionHubCore({
	dataDir: hubData,
	historyDir: join(sessionRoot, 'SessionHubHistory'),
	taskDir,
	hubRoot: process.env['ENSEMBLE_HUB_ROOT'] || dirname(appRoot),
	taskEventScript: join(appRoot, 'scripts', 'task-event.mjs'),
	busStateDir: resolveBusStateDir(),
	agentFactory: place ? options => createAgentProcess(place(options)) : createAgentProcess,
	idleTimeoutMs: 20 * 60 * 1000,
	cleanupCheckMs: 10 * 60 * 1000,
	// 시험 실행에서는 다른 앱과 같이 쓰는 세션 버스에 붙지 않을 수 있다.
	autoAttachBus: process.env['ENSEMBLE_NO_BUS'] !== '1',
	checkProviders: true,
	// Claude·Codex CLI 자동 업데이트는 5분마다 조건을 본다. 시험 앙상블(ENSEMBLE_TRY)은 이 PC 의 CLI 를 바꾸지 않게 끈다.
	cliUpdateCheckMs: process.env['ENSEMBLE_TRY'] === '1' ? 0 : 5 * 60 * 1000,
	// 세션·대화·일감 말고는 모두 모듈이다 (src/modules). 켜고 끄기는 설정 › 기능.
	modules: moduleDefinitions(app),
	// 다른 드라이브면 일감 기록은 늘 예전 자리에 둔다 (keepFolder). 다시 켜도 옮겨지지 않으니 알리지 않는다.
	dataUnmoved: !!home && (!gathered || !process.env['ENSEMBLE_TASK_DIR']?.trim() && taskDir !== join(sessionRoot, 'tasks')
		&& statSync(dirname(taskDir), { throwIfNoEntry: false })?.dev === statSync(sessionRoot).dev),
	log,
});

function broadcast(event: EngineEventName, data: unknown): void {
	const message: IEngineEvent = { event, data };
	for (const port of ports) {
		port.postMessage(message);
	}
}

hub.onSnapshot(snapshot => broadcast('snapshot', snapshot));
hub.onEntry(entry => broadcast('entry', entry));
hub.onTasks(() => broadcast('tasks', undefined));
hub.onReport(report => broadcast('report', report));
hub.onProviders(providers => broadcast('providers', providers));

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

const METHODS: Readonly<Record<string, ReadonlySet<string>>> = {
	hub: new Set<string>(HUB_METHODS),
	mobile: new Set<string>(MOBILE_METHODS),
	update: new Set<string>(UPDATE_METHODS),
};

async function invoke(method: string, args: readonly unknown[]): Promise<unknown> {
	const dot = method.indexOf('.');
	const scope = method.slice(0, dot);
	const name = method.slice(dot + 1);
	const known = Object.hasOwn(METHODS, scope) && METHODS[scope].has(name);
	const call = !known ? undefined
		// 켜고 끈 설정을 읽기 전에는 꺼 둔 기능도 붙어 있다. 읽은 뒤에 찾는다. 읽지 못해도 휴대폰 연결·업데이트는 켜져 있다.
		: await hub.ready.catch(() => undefined).then(() => scope === 'hub' ? (hub.service as unknown as Record<string, (...a: unknown[]) => unknown>)[name] : hub.modules.method(scope, name));
	if (!call) {
		throw new Error(`없는 기능입니다: ${method}`);
	}
	return call(...args);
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
	runEach([() => hub.dispose()], error => log(`끄는 중 오류: ${error instanceof Error ? error.stack ?? error.message : error}`));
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
