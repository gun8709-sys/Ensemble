// 화면과 엔진 사이의 약속. PC 창(Electron)과 휴대폰이 같은 약속을 쓴다.
//
// 요청: { id, method, args } → 응답: { id, ok: true, value } | { id, ok: false, error }
// 사건: { event, data }

/** 화면이 부를 수 있는 세션 허브 메서드. */
export const HUB_METHODS = [
	'getSnapshot', 'getHistory', 'searchConversations', 'readModelFile', 'getProviderOptions', 'getRecentFolders',
	'createSession', 'updateSession', 'deleteSession', 'placeSessions',
	'createGroup', 'renameGroup', 'deleteGroup', 'reorderGroups',
	'sendMessage', 'interrupt', 'wake', 'sleep', 'answerQuestion', 'sendBetweenSessions',
	'setModule', 'startBus', 'stopBus',
	'getTasks', 'getTaskEvents', 'recordTaskEvent', 'setTaskStatus', 'removeTaskFromBoard', 'deleteTask', 'finishTask', 'hurryTask', 'requestReport', 'startCleanup', 'resumeStalled',
	'getProviders', 'refreshProviders',
	'getReports', 'getReport', 'getPendingQuestions',
	'helperHistoryCleanup',
	'broadcast', 'planDispatch', 'dispatch', 'setIdleCleanup', 'setCliUpdatePolicy', 'updateCliNow', 'setUsageRouting', 'setSessionDefaults', 'setContextOptimization', 'setEconomy', 'applyBulkSettings', 'setFolderSettings', 'hurry', 'askNow',
] as const;

/** 휴대폰 연결 관리. PC 창에서만 부를 수 있다. */
export const MOBILE_METHODS = [
	'getStatus', 'setEnabled', 'setPort', 'beginPairing', 'cancelPairing', 'decidePairing', 'revokeDevice', 'configureRelay', 'configureAdb',
] as const;

/** PC 앱 업데이트 (NAS 패치). */
export const UPDATE_METHODS = ['getStatus', 'check', 'apply'] as const;

export type HubMethod = typeof HUB_METHODS[number];
export type MobileMethod = typeof MOBILE_METHODS[number];
export type UpdateMethod = typeof UPDATE_METHODS[number];

/** 엔진이 화면에 알리는 사건. */
/** restart: 휴대폰이 앙상블을 다시 시작해 달라고 했다 (창이 메인 프로세스에 부탁한다). */
export const ENGINE_EVENTS = ['snapshot', 'entry', 'tasks', 'report', 'providers', 'mobile', 'update', 'restart'] as const;
export type EngineEventName = typeof ENGINE_EVENTS[number];

export interface IRpcRequest {
	readonly id: number;
	/** hub.<메서드>, mobile.<메서드>, update.<메서드> */
	readonly method: string;
	readonly args: readonly unknown[];
}

export type RpcResponse =
	| { readonly id: number; readonly ok: true; readonly value: unknown }
	| { readonly id: number; readonly ok: false; readonly error: string };

export interface IEngineEvent {
	readonly event: EngineEventName;
	readonly data: unknown;
}

export function isRpcResponse(message: unknown): message is RpcResponse {
	return !!message && typeof message === 'object' && typeof (message as RpcResponse).id === 'number' && typeof (message as RpcResponse).ok === 'boolean';
}

export function isEngineEvent(message: unknown): message is IEngineEvent {
	return !!message && typeof message === 'object' && typeof (message as IEngineEvent).event === 'string';
}

/** 메인 프로세스가 엔진 프로세스에 보내는 지시. */
export type EngineControl =
	| { readonly type: 'connect' }
	| { readonly type: 'shutdown' };

/**
 * 엔진이 메인 프로세스에 부탁하는 일.
 * apply-patch: 받아 둔 패치(seq)를 끄지 않고 적용해 달라 (엔진을 새 코드로 다시 띄우고 창을 새로 읽는다).
 * restart: 앙상블을 저장하고 끈 뒤 새로 띄워 달라 (휴대폰에서 다시 시작을 눌렀다). 환경 변수 ENSEMBLE_MAIN_RESTART=1 인 메인만 안다.
 */
export type EngineRequest =
	| { readonly type: 'apply-patch'; readonly seq: number }
	| { readonly type: 'restart' };

/** 창이 운영체제에 부탁하는 일 (preload 를 거쳐 메인 프로세스가 한다). */
/** Windows 시작 때 자동 실행·트레이 모드. */
export interface IStartupSettings {
	/** 이 운영체제에서 자동 실행을 설정할 수 있는지. */
	readonly supported: boolean;
	/** Windows 에 로그인하면 앙상블을 켠다. */
	readonly autoStart: boolean;
	/** 등록은 돼 있지만 작업 관리자의 시작 앱에서 꺼져 있다. */
	readonly blocked: boolean;
	/** 창을 닫으면 끝내지 않고 트레이로 숨긴다. 자동 실행 때는 창 없이 트레이에서 시작한다. */
	readonly trayMode: boolean;
}

export interface INativeApi {
	pickFolder(defaultPath?: string): Promise<string | undefined>;
	pickFiles(): Promise<string[]>;
	openPath(path: string): Promise<string>;
	showItemInFolder(path: string): void;
	openExternal(url: string): Promise<void>;
	notify(title: string, body: string, tag?: string): void;
	/** 로그인 명령을 새 터미널 창에서 연다. */
	openTerminal(command: string): Promise<void>;
	copyText(text: string): void;
	/** 로컬 파일을 화면에 보일 수 있는 주소. */
	fileUrl(path: string): string;
	/** 끌어다 놓거나 붙여넣은 파일의 PC 경로 (경로가 없는 파일이면 빈 글). 옛 다리에는 없을 수 있다. */
	pathForFile?(file: File): string;
	/** 창 단추(최소화·닫기) 색을 화면 테마에 맞춘다. */
	setTheme(theme: 'system' | 'light' | 'dark', background: string, symbol: string): void;
	/** 앱을 다시 시작한다 (받아 둔 패치를 쓰려고). */
	restart(): void;
	/** 창 단추(최소화·최대화·닫기)를 켜거나 막는다. 그림·영상을 크게 보는 동안 막는다. 옛 다리에는 없을 수 있다. */
	setWindowControls?(enabled: boolean): void;
	getStartup(): Promise<IStartupSettings>;
	setStartup(change: { readonly autoStart?: boolean; readonly trayMode?: boolean }): Promise<IStartupSettings>;
}

/** preload 가 화면에 건네는 것. */
export interface IEnsembleBridge {
	readonly platform: string;
	readonly version: string;
	call(method: string, args: readonly unknown[]): Promise<unknown>;
	onEvent(listener: (event: IEngineEvent) => void): () => void;
	/** 엔진이 다시 붙었을 때 (엔진이 죽었다 살아난 경우). */
	onReconnect(listener: () => void): () => void;
	readonly native: INativeApi;
}
