// 세션 허브에 붙는 모듈의 틀. 모듈은 이 클래스를 이어받아 필요한 자리만 채운다.
// 본체는 모듈을 직접 불러오지 않는다. 모듈이 하나도 없어도 세션·대화·일감은 돌아야 한다.

import { IUsagePreference, IUsageRouting } from '../common/sessionDispatch.js';
import { IBusSession, IContextOptimization, IEconomySettings, ISessionHubSnapshot, SessionKind } from '../common/sessionHub.js';
import { IReportFile } from '../common/reportFiles.js';
import { IPcUpdateService } from '../common/pcUpdate.js';
import { IRelaySettings } from './mobileRelayClient.js';
import { IPcPowerControl } from './pcPower.js';
import type { IRuntime, IStoredState } from './hubShared.js';
import type { SessionHubCore } from './sessionHubService.js';

export class HubModule {

	constructor(protected readonly hub: SessionHubCore) { }

	/** 화면이 부르는 메서드가 있는 곳. 기본은 모듈 자신. */
	get api(): object { return this; }

	// ---- 켜고 끄기 ----

	/** 저장된 설정을 읽는다. 시작하기 전에 부른다. */
	restore(_stored: Partial<IStoredState>): void { }
	/** 저장할 설정. 모듈을 꺼도 마지막 값이 남아, 다시 켜면 restore 로 돌아온다. */
	store(): Partial<IStoredState> { return {}; }
	/** 돌기 시작한다 (시계·연결 등). 저장된 세션을 모두 읽은 뒤 부른다. */
	start(): void { }
	/** 지금 끌 수 없으면 그 까닭. */
	busy(): string | undefined { return undefined; }
	/** 사용자가 껐을 때만 할 일. 뒤이어 dispose 를 부른다. */
	stop(): void | Promise<void> { }
	/** 시계와 연결을 거둔다. 끌 때와 앱이 끝날 때 부른다. */
	dispose(): void { }

	// ---- 본체가 알려 주는 때 ----

	/** 화면에 보낼 상태에 더할 것. */
	snapshot(): Partial<ISessionHubSnapshot> { return {}; }
	/** 에이전트 지시문에 더할 줄. */
	instructions(_runtime: IRuntime): string[] { return []; }
	/** 지시문에 더하고, 이미 시작한 Codex 대화에도 한 번 알릴 도구 안내. 첫 줄은 도구 이름이다 (안내가 없어지면 그 이름으로 쓰지 말라고 알린다). */
	toolInstructions(_runtime: IRuntime): string[] { return []; }
	/** 에이전트가 작업 폴더 밖에서 쓸 수 있는 폴더. */
	agentFolders(): string[] { return []; }
	/** 1분마다. */
	tick(): void { }
	/** 세션의 이름·상태·폴더가 바뀌었다. */
	sessionChanged(_runtime: IRuntime): void { }
	/** 세션을 목록에서 지웠다. */
	sessionDeleted(_runtime: IRuntime): void { }
	/** 켠 직후 멈춘 차례를 모두 이어 주었다. */
	settled(): void { }
	/** 세션 버스에 붙었다. */
	busAttached(): void { }
}

/**
 * 본체나 다른 모듈이 부를 수 있는 모듈의 기능. hub.use('<id>') 로 얻고, 꺼져 있으면 undefined 다.
 * 모듈끼리는 서로의 파일을 불러오지 않고 이 약속만 쓴다. 그래서 모듈 폴더를 지워도 나머지는 그대로 돈다.
 */
export interface IHubServices {
	bus: {
		readonly connected: boolean;
		readonly externalSessions: readonly IBusSession[];
		request<T>(type: string, params: Record<string, unknown>): Promise<T>;
	};
	helpers: {
		grantHelpers(requester: IRuntime, input: unknown): Promise<void>;
		completeHelper(runtime: IRuntime, result: string): Promise<void>;
	};
	reviewer: {
		setReviewer(runtime: IRuntime, options: { readonly role: string; readonly scope: string } | null): Promise<void>;
		publishReviewerNotice(runtime: IRuntime): void;
	};
	'usage-routing': {
		readonly usageRouting: IUsageRouting;
		usagePreference(): IUsagePreference;
	};
	style: { readonly contextOptimization: IContextOptimization };
	economy: { readonly economy: IEconomySettings };
	resources: {
		/** 이 세션의 차례를 지금 시작하지 않고 순서를 기다리게 할지. 기다리게 하면 순서가 왔을 때 hub.startHeld 를 부른다. */
		holds(runtime: IRuntime): boolean;
		/** 지금 더 띄워도 되는 도우미 수. 리소스 제한을 켜지 않았으면 undefined. queuedAt: 줄 선 도우미 가운데 가장 먼저 선 것의 때. */
		helperRoom(queuedAt?: number): number | undefined;
		/** 가장 많이 찬 리소스 ("GPU 92%"). */
		reason(): string;
	};
	'cli-update': {
		isReplacing(kind: SessionKind): boolean;
		whenIdle(kind: SessionKind): Promise<void>;
	};
	resume: object;
	duty: {
		/** 이때 뒤에 받은 지시부터 남은 단계를 이어서 하라고 부른다. */
		readonly dutySince: number;
		noteWaiting(runtime: IRuntime, text: string): void;
	};
	evidence: {
		lacksEvidence(runtime: IRuntime, text: string, files: readonly IReportFile[]): boolean;
		askEvidence(runtime: IRuntime): Promise<boolean>;
		withEarlierReport(runtime: IRuntime, text: string): string;
	};
	'auto-compact': { maybeAutoCompact(runtime: IRuntime): Promise<boolean> };
	'quick-answer': {
		askCopy(runtime: IRuntime, question: string): Promise<string>;
	};
	'task-push': { forgetHurry(issueKey: string): void };
	mobile: {
		relaySettings(): IRelaySettings;
		relayState(): { readonly connected: boolean; readonly state: string; readonly error: string | undefined };
		/** 업데이트 상태가 바뀌었다. 휴대폰이 다시 받게 한다. */
		pcChanged(): void;
	};
	'pc-power': IPcPowerControl;
	update: IPcUpdateService & { relayConnected(): void };
}

/** 본체가 아니라 모듈이 맡는 메서드. */
export type ModuleHubMethod =
	| 'searchConversations' | 'readModelFile' | 'readModelTexture' | 'startBus' | 'stopBus' | 'finishTask' | 'hurryTask' | 'hurry' | 'requestReport' | 'startCleanup' | 'resumeStalled'
	| 'broadcast' | 'planDispatch' | 'dispatch' | 'setIdleCleanup' | 'helperHistoryCleanup' | 'setCliUpdatePolicy' | 'updateCliNow'
	| 'setContextOptimization' | 'setEconomy' | 'applyBulkSettings' | 'setUsageRouting' | 'setFolderSettings' | 'askNow' | 'getResources' | 'setThrottle';
