// 세션 허브 본체와 모듈(src/modules)이 함께 쓰는 형과 작은 도구.

import { FolderVote } from './mainFolder.js';
import * as fs from 'fs';
import { IHelperTask, unreadSettings, IUsageRouting, IFolderSettings } from '../common/sessionDispatch.js';
import { StopListening } from '../common/signal.js';
import { IChoice, IContextOptimization, IEconomySettings, ISessionDefaults, IProviderOptions, ISessionAttachment, ISessionReport, ISessionReviewer, ISessionUsage, SessionEntry, SessionKind, SessionSetting, SessionState } from '../common/sessionHub.js';
import { isReadOnlyCommand } from '../common/shellCommand.js';
import { isProgressDots, ISessionWork } from '../common/sessionWork.js';
import { IReviewRequest } from '../common/taskReview.js';
import { toolCommandText } from '../common/taskFlow.js';
import { AgentProcessFactory, IAgentProcess, QuickAnswerRunner } from './sessionHubAgentProcess.js';
import { IClaudeCatalog } from './claudeModels.js';
import { ICodexCatalog } from './codexModels.js';
import { IResourceSample } from '../common/resourceBudget.js';
import { IResourceMeter } from './resourceMeter.js';

import type { IModuleDefinition } from './moduleHost.js';

export const isWindows = process.platform === 'win32';

// 세션 허브 본체. 소유 세션 목록(sessionHub/owned.json), 대화 이력(SessionHubHistory),
// 에이전트 프로세스, 세션 버스, 작업 기록을 한곳에서 관리한다.

export interface IStoredSession {
	mainFolder?: string;
	id: string;
	kind: SessionKind;
	name: string;
	cwd: string;
	order: number;
	model: string | undefined;
	effort: string | undefined;
	permissionMode: string;
	/** 자동 압축 창(토큰). 0 이면 끔, 없으면 에이전트 기본. */
	autoCompact?: number;
	issueKey: string | undefined;
	providerSessionId: string | undefined;
	carryClaudeHistory?: boolean;
	keepAwake: boolean;
	hidden: boolean;
	createdAt: number;
	lastActivityAt: number;
	lastActivity: string | undefined;
	usage: ISessionUsage | undefined;
	work?: ISessionWork;
	/** 답을 기다리는 글 질문의 항목 ID. 다시 켜도 질문함에 남게 한다. */
	openQuestions?: string[];
	/** 답했지만 아직 넘기지 않은 글 질문의 항목 ID. 같은 세션의 질문에 모두 답하면 한 번에 넘긴다. */
	answered?: string[];
	/** 맡은 일감에 맞춰 이름이 바뀌기 전의 이름. */
	baseName?: string;
	/** 사용자가 직접 이름을 바꾸면 맡은 일감에 맞춰 바꾸지 않는다. */
	nameLocked?: boolean;
	/** 에이전트가 이름을 정하기 전에 알린 작업으로 지어 둔 일감 이름. 이름을 정해 주면 그것으로 바꾼다. */
	looseTitle?: string;
	/** 지금 공급자 대화(providerSessionId)로 하는 일감. 일감 없이 나눈 대화면 없음. */
	conversationKey?: string;
	/** 떠난 일감의 대화 (일감 키 → 대화, 오래된 것부터). 지시에 그 일감의 키를 적으면 돌아간다. */
	conversations?: Record<string, IStoredConversation>;
	/** 도우미 세션이면 일을 맡긴 세션의 ID와 맡은 일. */
	helperOf?: string;
	helperTask?: string;
	/** 도우미 결과를 부모에게 넘겼는지 표시한다. */
	helperDone?: boolean;
	helperResult?: string;
	/** 줄 선 글이 남아 아직 넘기지 않은 도우미의 보고. 줄이 비면 마지막 글과 함께 결과로 넘긴다. */
	helperReport?: string;
	sendingHelperId?: string;
	/** Codex 재개 시 바뀐 대화 지침만 한 번 전달한다. */
	appliedContext?: IStoredConversation['appliedContext'];
	/** PC 자원이 모자라 아직 도우미에게 맡기지 못한 일. 자원이 나는 대로 차례로 도우미를 띄워 맡긴다. 다시 켜도 남는다. */
	helperQueue?: IQueuedHelperTask[];
	origin?: 'dispatch' | 'helper';
	/** 다음에 생길 일감의 born 사건에 남길 내력 (예: AI-1 의 도우미였던 세션). 남기면 지운다. */
	taskNote?: string;
	/**
	 * 진행 중인 차례. 차례가 끝나면 지운다. 앱이 꺼지거나 전기가 나가 남아 있으면 다시 켤 때 이어서 하게 한다.
	 * resumes: 그렇게 이어 간 횟수. 같은 일로 거듭 꺼지면 더 이어 가지 않는다.
	 * held: PC 리소스가 나기를 기다리느라 아직 시작하지 않았다 (handOver).
	 */
	openTurn?: { startedAt: number; resumes: number; held?: boolean };
	/** 사용 한도에 걸려 멈춘 차례. resetsAt(모르면 at + 1시간)이 지나면 하던 일을 알아서 이어서 한다. */
	limitStop?: { at: number; resetsAt?: number };
	/** 한도가 풀려 알아서 이어 간 횟수. 사용자가 메시지를 보내거나 차례가 잘 끝나면 지운다. */
	limitResumes?: number;
	/** 지난 차례가 사용자가 멈춘 것이 아닌데 끝나지 못했다 (사용 한도·오류). "멈춘 일 깨우기" 가 본다. */
	turnFailed?: boolean;
	/** 공급자 대화가 생기기 전에 넘겼거나 순서를 기다리느라 아직 넘기지 않은 글과 그 첨부. 그 전에 꺼지거나 멈추면 에이전트가 모르므로, 이어 할 때 다시 넘긴다. */
	unheard?: string;
	unheardFiles?: readonly ISessionAttachment[];
	/** 다른 세션에 session_send 로 보낸 때. 그 뒤 다른 세션의 글을 받으면 지운다 (답을 기다리는 일감은 쉬어도 끝내지 않는다). */
	awaitingPeerAt?: number;
	/** 기다리는 것이 리뷰어의 답이다. 알린 단계를 모두 끝냈어도 답을 받기 전에는 일감을 끝내지 않는다. */
	awaitingReview?: boolean;
	/** session_send 로 말을 건 세션과 그때 하던 일감 (오래된 것부터). 답은 그 일감의 대화로 받는다. */
	asked?: { readonly to: string; readonly issueKey: string }[];
	/** 이번 지시를 보낸 세션 (사용자가 지시했으면 없음). 그 세션에 보내는 것은 답장이라 기다림으로 치지 않는다. issueKey: 보낼 때 그 세션이 하던 일감. */
	instructedBy?: { id: string; name: string; issueKey?: string };
	/** 이번 차례는 사용자가 이 대화에 직접 시킨 말로 시작했다. 도우미·리뷰어도 이 차례의 답은 사용자에게 알린다. */
	askedByUser?: boolean;
	/** 사용자가 마지막으로 시킨 때 (검토 피드백도). 그 앞에 찍은 화면은 이번 일의 결과가 아니다 (withResultFiles). */
	askedAt?: number;
	/** 일감을 맡지 않는 세션(리뷰어)의 도우미면, 맡길 때 돕고 있던 일감. reviewId: 리뷰어가 받은 그 요청 (reviews). */
	forTask?: string;
	reviewId?: number;
	/** 리뷰어가 받은 리뷰 요청들 (오래된 것부터). 규칙은 common/taskReview.ts. */
	reviews?: readonly IReviewRequest[];
	/** 담당의 일은 다 끝나 보고했지만, 요청한 리뷰나 함께 하는 세션이 남아 아직 검토로 옮기지 않은 일감. */
	finishWaits?: string;
	/** 에이전트가 검토로 넘겼지만 남은 일이 있어 진행으로 되돌린 일감 (reopen). 새 단계를 알리지 않고 차례를 마치면 다시 검토로 옮긴다. */
	handedOver?: string;
	/** 사용자가 멈췄다. 도우미 결과나 다른 세션의 글로 짧은 차례를 더 해도, 사용자가 다시 말할 때까지 이어서 하라고 부르지 않는다. */
	pausedByUser?: boolean;
	/** 완료 보고에 결과 화면을 더 달라고 이미 요청한 일감. */
	evidenceAsked?: string;
	/**
	 * 단계가 남은 채 쉬어 이어서 하라고 부른 기록. 지시 하나 동안 이어서 적는다.
	 * best: 지금까지 가장 많이 끝낸 단계 수. 이보다 더 끝내야 나아간 것으로 보고 count 를 새로 센다 (단계를 다시 짠 것은 나아간 것이 아니다).
	 */
	nudge?: { key: string; best: number; count: number; total: number; waits: number; at: number; waiting?: string; told?: boolean };
	/** 테스트 데이터 정리를 맡아 연 일감. 그 일감을 하는 동안만 정리 담당이다. */
	cleanupKey?: string;
	/** 에이전트가 알려 준 실제 모델 ID (예: claude-opus-5-5). 모델을 고르지 않은(기본 모델) 세션이 무엇으로 도는지 보이고, 도우미 모델의 상한을 정할 때 쓴다. 모델을 바꾸면 다음 시작 때 다시 받는다. */
	liveModel?: string;
	/** 에이전트에게 아직 넘기지 못하고 줄 서 있던 메시지. 다시 켜도 차례대로 넘긴다. */
	queued?: IQueuedMessage[];
	/** 말한 일감이 검토 중이라 따로 둔 지시. */
	held?: IQueuedMessage[];
	/**
	 * 사용자가 리뷰어로 지정한 세션이면 그 역할 (ISessionReviewer). 버스 공지 reviewer:<id> 로 다른 세션에 알린다.
	 * prevKeepAwake·prevNameLocked: 지정하기 전 설정 — 풀 때 되돌린다.
	 */
	reviewer?: ISessionReviewer & { prevKeepAwake?: boolean; prevNameLocked?: boolean };
}

/** 다시 이을 수 있는 공급자 대화. */
export interface IStoredConversation {
	readonly id: string;
	/** 그 대화에 넘긴 대화 지침 (Codex). */
	readonly appliedContext?: IContextOptimization & { conciseVersion?: number; rulesVersion?: number; tools?: string };
}

/** 사용자 지시로 여는 차례. 맡은 일감과 대화를 이것으로 고른다. */
export interface IUserTurn {
	/** 지시가 온 곳. 일감이 생기면 그 출처로 남는다. */
	readonly origin: 'chat' | 'dispatch';
	/** 글에 적힌 다른 일감으로 옮겨 간다. */
	readonly adopt?: boolean;
	/** 옮겨 갈 일감을 이미 정했다. 글에 여러 일감이 적혀 있어도 이 일감이다. */
	readonly adoptKey?: string;
	/** 질문에 대한 답이라 새 지시로 보지 않는다. */
	readonly answering?: boolean;
	/** 하던 일을 재촉하는 말이라 받은 지시와 단계를 바꾸지 않는다. */
	readonly nudge?: boolean;
}

/** 지시를 받을 일감과 대화. conversation 이 없으면 지금 대화를 이어 가고, id 없는 대화는 빈 대화다. */
export interface ITurnTarget {
	readonly issueKey: string | undefined;
	readonly conversation?: Partial<IStoredConversation>;
}

/** 에이전트에게 넘기려고 줄 세운 메시지. */
export interface IQueuedMessage {
	readonly feedbackKey?: string;
	/** «빨리 진행» 을 시킨 일감. 넘길 때 그 일감이 검토·완료면 버린다. */
	readonly hurryKey?: string;
	readonly helperId?: string;
	readonly text: string;
	readonly noticeKey?: string;
	/** 도우미·리뷰어의 답이나 공지. 넘길 때 맡은 일감이 끝났어도 새 일감으로 떠나지 않는다. */
	readonly keepTask?: boolean;
	/** 하던 차례와 다른 일이라 줄 세운 사용자 지시. 넘길 때 일감과 대화를 바꾼다. */
	readonly turn?: IUserTurn;
	/** 사용자 지시면 그 대화 항목. 넘긴 때를 적는다. */
	readonly entryId?: string;
	/** 다른 세션의 답이면 보낸 세션. */
	readonly from?: { readonly id: string; readonly name: string };
	/** 답을 받을 일감: 물어보거나 도우미에게 맡길 때 하던 일감, 하는 중에 온 글이면 그때의 일감. 떠났으면 돌아가서 받는다. */
	readonly homeKey?: string;
	/** 이 일감의 검토가 끝나면 넘긴다. */
	readonly heldKey?: string;
	/** 질문의 답을 기다리느라 줄 선 글이거나 그 답. 하던 차례에 하는 말이 아니라, 그 차례를 중단해도 남긴다. */
	afterAnswers?: boolean;
	readonly attachments: readonly ISessionAttachment[];
}

export interface IDeliverOptions extends Pick<IQueuedMessage, 'noticeKey' | 'feedbackKey' | 'hurryKey' | 'keepTask' | 'entryId' | 'homeKey' | 'afterAnswers'> {
	/** 도우미의 첫 지시면 맡긴 세션. */
	readonly helperParent?: IRuntime;
}

export interface IStoredState {
	version: 1;
	sessions: IStoredSession[];
	recentFolders: string[];
	idleCleanupMs?: number;
	sessionDefaults?: ISessionDefaults;
	contextOptimization?: IContextOptimization;
	economy?: IEconomySettings;
	/** 리소스 제한 적용 (resources 모듈). */
	throttle?: boolean;
	usageRouting?: Partial<IUsageRouting>;
	folderSettings?: Partial<IFolderSettings>;
	/** 이 앙상블이 세션 버스에 건 리뷰어 공지의 세션 ID (내렸다고 확인할 때까지). 버스가 끊긴 동안 지운 리뷰어의 공지를 다시 붙을 때 내린다. */
	reviewerNotices?: string[];
	/** Claude·Codex CLI 자동 업데이트 조건과 지난 결과 (CliUpdater). */
	cliUpdates?: unknown;
	/** 담당 세션의 완료 책임(남은 단계 이어 하기)을 처음 쓴 때. */
	dutySince?: number;
	/** 사용자가 켜거나 끈 기능 모듈. 여기 없는 모듈은 기본값을 따른다. */
	modules?: Record<string, boolean>;
}

export interface IPendingPermission {
	readonly processPermissionId: string;
	/** 허락을 구한 도구. 권한 설정을 바꾸면 새 설정으로 대신 답할 수 있는지 본다. */
	readonly toolName?: string;
	/** AskUserQuestion 도구의 원래 입력. 답을 채워 돌려준다. */
	readonly askInput?: Record<string, unknown>;
}

/** 질문 형식과 보고 규칙의 판. 그 글을 고치면 올린다. 이어 가는 Codex 대화에 새 규칙을 한 번 알리는 데 쓴다. */
export const RULES_VERSION = 2;

/** 자원이 나기를 기다리는 도우미 일. at: 줄 선 때. */
export interface IQueuedHelperTask extends IHelperTask {
	readonly at: number;
	/** 맡길 때 하던 일감. */
	readonly issueKey?: string;
	/** 리뷰어가 맡긴 것이면 어느 일감의 어느 요청인지. */
	readonly forTask?: string;
	readonly reviewId?: number;
}

/** 띄운 도우미와 그에게 보낼 첫 지시. */
export interface IStartedHelper {
	readonly runtime: IRuntime;
	readonly title: string;
	readonly text: string;
	readonly detail: string;
}

export interface IRuntime {
	record: IStoredSession;
	process: IAgentProcess | undefined;
	listener: StopListening | undefined;
	state: SessionState;
	errorMessage: string | undefined;
	turnStartedAt: number | undefined;
	entries: SessionEntry[] | undefined;
	loading: Promise<SessionEntry[]> | undefined;
	readonly blockEntries: Map<string, string>;
	readonly toolEntries: Map<string, string>;
	readonly pendingPermissions: Map<string, IPendingPermission>;
	readonly pendingQuestions: Set<string>;
	readonly queued: IQueuedMessage[];
	/** 말한 일감이 검토 중이라 따로 둔 지시. 완료로 옮기면 다시 줄에 선다. */
	held: IQueuedMessage[];
	/** 검토가 끝나면 넘긴다고 대화에 알린 마지막 메시지. */
	heldNotice?: IQueuedMessage;
	/** 작업 중에 받아 에이전트가 아직 답하지 않은 사용자 메시지 (항목 ID → 받은 때). */
	readonly waiting: Map<string, number>;
	idleTimer: ReturnType<typeof setTimeout> | undefined;
	lastAssistantText: string;
	/** 글을 쓰기 시작하기 전의 활동 표시. 진행 표시(점)만 쓰고 끝나면 이것으로 되돌린다. */
	activityBeforeText?: string;
	/** 이번 차례에 에이전트가 Write 도구로 만든 파일. 보고서·이미지·영상이면 보고에 붙인다. */
	folderVotes?: FolderVote[];
	readonly pendingFolders: Map<string, FolderVote>;
	readonly turnFiles: Set<string>;
	restartWhenIdle: boolean;
	turnContext?: IContextOptimization & { tools?: string };
	/** 지금 프로세스를 띄울 때 지시문에 넣은 도구 안내. 새 Codex 대화는 이것을 받는다. */
	startTools?: string;
	/** 차례 끝을 처리하는 중인 수 (onTurnEnd, 안에서 다음 차례가 끝나 겹칠 수 있다). 이때는 state 가 아직 busy 라도 차례 끝을 놓친 것이 아니다. */
	endingTurn?: number;
	/** 멈춘 일을 이어서 하라는 글을 넘기는 중이다 (아직 busy 가 아니다). 다시 멈춘 것으로 보지 않는다. */
	resuming?: boolean;
	/**
	 * 지금 차례를 연 사용자 지시. carried: 일감 없이 나눈 앞 대화에 이어서 받았다. 이 차례에 일감이 생기면 빈 대화로 다시 시작한다.
	 * changed: 이미 파일을 고치거나 도우미를 불러 되풀이할 수 없다.
	 */
	turnInput?: { text: string; attachments: ISessionAttachment[]; readonly at: number; carried: boolean; changed: boolean };
	/**
	 * 하는 중에 사용자가 새로 시켰다. this: 지금 차례, next: 앞 차례. 앞 차례를 멈췄으면 Claude 는 받아 둔 말을 스스로 이어 읽어 다음 차례를 연다.
	 * 그 차례는 사용자가 시킨 것이라 멈춘 표시(pausedByUser)를 푼다.
	 */
	askedMidTurn?: { this?: boolean; next?: boolean };
	/** 줄 세웠다고 알린 때 기다리던 질문들. 같은 질문을 기다리는 동안 다시 알리지 않는다. */
	noticedWait?: string;
	/** 지금 차례는 완료 보고에 결과 화면을 더 달라고 한 것이다. */
	evidenceTurn?: boolean;
	/** 앙상블이 자동 압축(/compact)을 보낸 때. 압축 차례가 끝나면 지운다 (30분이 지나도 남아 있으면 다시 보낼 수 있다). */
	compactSentAt?: number;
	/** 지금 차례가 앙상블이 보낸 압축이다. 보고·일감·도우미 결과로 남기지 않는다. */
	compacting?: boolean;
	/** 일하는 중에 기준을 한참 넘겼다. 차례가 끝나면 압축한다 (일하는 중에 보내면 상태가 어긋난다). */
	compactPending?: boolean;
	/** 요약이 끝났다. 다음에 잰 컨텍스트 토큰이 요약 뒤 크기다. */
	compactAwaitPost?: boolean;
	/** 이번 압축 차례에서 CLI 가 요약 뒤 크기(post_tokens)를 알려 주었다. */
	compactReported?: boolean;
	/** 요약 뒤 처음 잰 컨텍스트 토큰. 요약이 커서 금방 다시 넘는 것을 되풀이해 압축하지 않게 본다. */
	compactPostTokens?: number;
	/** 마지막으로 보낸 «완료까지 하기» (일감·때). 그 세션이 하는 중이거나 막 보냈으면 같은 요청을 거듭 보내지 않는다. */
	finishRequest?: { readonly key: string; readonly at: number };
	/** PC 리소스가 나기를 기다리느라 아직 에이전트에 넘기지 않은 글. 순서가 오면 차례로 넘긴다 (startHeld). left: 이 차례와 함께 가지 않는, 앞서 못 전한 글. */
	holding?: { readonly since: number; readonly left: Pick<IStoredSession, 'unheard' | 'unheardFiles'>; readonly items: readonly { readonly text: string; readonly attachments: readonly ISessionAttachment[]; readonly noticeKey?: string }[] };
	/** 도우미로 띄운 때. 막 뜬 에이전트는 자원을 아직 덜 써서, 잠깐은 자원을 쓰는 셈으로 친다. */
	helperStartedAt?: number;
	/** 줄에서 기다리다 띄운 도우미면 줄 선 때. 첫 차례를 열 때 지운다 (resources 모듈). */
	helperQueuedAt?: number;
	helperGrants?: Promise<void>;
	helperReplies?: { at: number; id: string }[];
	joiningHelper?: boolean;
	/** 하던 일 중에 바꿨지만 프로세스가 받지 않아, 이 차례가 끝나고 다시 띄울 때 적용될 설정. */
	readonly pendingSettings: Set<SessionSetting>;
	interrupted: boolean;
	/** 일감 사건을 남기는 차례. 일감을 만드는 중에 온 사건도 순서대로 남는다. */
	taskQueue: Promise<void>;
	/** 실행 중인 git·p4 명령 (도구 ID → 명령). 끝나면 출력에서 올린 변경을 찾는다. */
	readonly toolCommands: Map<string, string>;
	/** 마지막 지시가 온 곳. 일감이 생기면 그 출처로 남는다 (chat: 세션 채팅, dispatch: 관리창). */
	instructionOrigin?: 'chat' | 'dispatch';
	/** Codex 프로세스를 만들 때 넘긴 모델·생각 깊이. 목록이 바뀌어 달라지면 다음 차례에 새로 만든다. */
	spawnedChoice?: string;
	/** 이번 차례에 공급자가 사용 한도로 막았다고 알렸다. 알려 준 창이 풀리는 때(ms)도 둔다. */
	limitBlocked?: { resetsAt?: number };
}

export interface ISessionHubCoreOptions {
	readonly dataDir: string;
	readonly historyDir: string;
	readonly taskDir: string;
	/** session-chat-mcp, build-env 폴더가 있는 곳. 없으면 버스를 직접 띄우지 못한다. */
	readonly hubRoot: string | undefined;
	/** 에이전트가 작업 사건을 직접 남길 때 쓰는 스크립트(scripts/task-event.mjs)의 경로. */
	readonly taskEventScript?: string;
	/** 세션 자료를 앙상블 폴더 아래로 옮기지 못해 AppData 의 것을 그대로 쓴다. 설정 화면에 알린다. */
	readonly dataUnmoved?: boolean;
	readonly busStateDir: string;
	readonly agentFactory: AgentProcessFactory;
	/** 작업 중인 세션에서 즉시 답을 받는 방법. 없으면 세션과 같은 공급자에 요청한다. */
	readonly quickAnswer?: QuickAnswerRunner;
	readonly idleTimeoutMs: number;
	/** 붙일 기능 모듈 (src/modules/engine.ts). 없으면 본체만 돈다. */
	readonly modules?: readonly IModuleDefinition[];
	/** 오래 쉰 세션을 찾아 정리하는 주기. 0 이면 스스로 돌지 않는다 (시험은 cleanupIdleSessions 를 직접 부른다). */
	readonly cleanupCheckMs?: number;
	/** Claude·Codex CLI 자동 업데이트 조건을 보는 주기. 없거나 0 이면 스스로 보지 않는다 (시험·시험 앙상블은 CLI 를 바꾸지 않게 끈다). */
	readonly cliUpdateCheckMs?: number;
	/** 사용 한도로 멈춘 세션의 한도가 풀렸는지 보는 주기. 기본 1분. 0 이면 스스로 돌지 않는다. */
	readonly limitCheckMs?: number;
	/** 한도가 풀리는 때에서 이만큼 더 기다린 뒤 이어서 한다. 기본 1분. */
	readonly limitGraceMs?: number;
	/**
	 * 단계를 알리지 않았거나 다 끝낸 세션이 보고를 마치고 이만큼 쉬면 그 일감을 검토로 옮긴다. 기본 30분, 0 이면 끄기.
	 * 한도 확인 시계(limitCheckMs)에 맞춰 본다. 다음 지시는 새 일감이 된다.
	 */
	readonly taskIdleFinishMs?: number;
	/** 알린 단계가 남은 채 이만큼 쉬는 담당 세션을 이어서 하라고 부른다. 기본 10분, 0 이면 끄기. 한도 확인 시계에 맞춰 본다. */
	readonly taskNudgeMs?: number;
	/** 완료 보고에 결과 화면(스크린샷·영상·3D)이 없으면 한 번 더 달라고 할지. 기본 켬. 시험에서는 끈다. */
	readonly askEvidence?: boolean;
	/** 실행 중인 버스가 있으면 스스로 붙을지 여부. 시험에서는 끈다. */
	readonly autoAttachBus: boolean;
	/** AI 로그인·사용량을 스스로 확인할지 여부. 시험에서는 끈다 (CLI 를 띄우지 않게). */
	readonly checkProviders?: boolean;
	/** Codex 모델 목록을 받는 방법. 없으면 checkProviders 일 때만 실제 Codex 에서 받는다. */
	readonly codexModels?: () => Promise<ICodexCatalog | undefined>;
	/** Claude 모델 목록을 받는 방법. 없으면 checkProviders 일 때만 실제 Claude CLI 에서 받는다. */
	readonly claudeModels?: () => Promise<IClaudeCatalog | undefined>;
	/**
	 * PC 자원(CPU·메모리) 사용을 재는 방법. agentPids 는 떠 있는 모든 에이전트의 프로세스 번호다(그 자손까지 에이전트 몫으로 잰다).
	 * 없으면 이 PC 를 직접 잰다. 도우미를 몇 개 띄울지 정할 때 쓴다.
	 */
	readonly resources?: (agentPids: readonly number[]) => Promise<IResourceSample>;
	/** PC 리소스 사용량을 계속 재는 것. 없으면 이 PC 를 직접 잰다. */
	readonly resourceMeter?: IResourceMeter;
	/** 자원이 모자라 줄 선 도우미 일을 다시 볼 주기. 기본 15초. 0 이면 스스로 돌지 않는다 (시험은 pumpHelperQueue 를 직접 부른다). */
	readonly helperQueueCheckMs?: number;
	log(message: string): void;
}

/** 줄 선 메시지를 저장할 모양으로. */
export function storedMessages(messages: readonly IQueuedMessage[]): IQueuedMessage[] | undefined {
	return messages.length ? messages.map(item => ({ ...item, attachments: storedFiles(item.attachments) })) : undefined;
}

/** 파일로 저장한 첨부는 내용을 뺀다. */
export function storedFiles(attachments: readonly ISessionAttachment[]): ISessionAttachment[] {
	return attachments.map(attachment => attachment.path ? { ...attachment, data: undefined } : attachment);
}

/** 지시에 설정처럼 적었는데 읽지 못한 말을 알리는 한 줄 ("오퍼그 높음 으로" 등). 없으면 undefined. */
export function unreadSettingsNote(text: string, options: IProviderOptions, kind: SessionKind): string | undefined {
	const unread = unreadSettings(text, options);
	return unread ? `설정을 못 읽었습니다: "${unread}" (예: ${kind === SessionKind.Codex ? '"생각 high로"' : '"오퍼스로 생각 높음으로"'})` : undefined;
}

/** 설정을 사람이 읽을 글로: "모델 Opus · 생각 high · 권한 확인 생략". 없으면 빈 글. */
export function describeSettings(options: IProviderOptions, settings: { readonly model?: string; readonly effort?: string; readonly permissionMode?: string }): string {
	const label = (choices: readonly IChoice[], id: string) => choices.find(choice => choice.id === id)?.label ?? id;
	return [
		settings.model && `모델 ${label(options.models, settings.model)}`,
		settings.effort && `생각 ${settings.effort}`,
		settings.permissionMode && `권한 ${label(options.permissionModes, settings.permissionMode).replace(/^권한 /, '')}`,
	].filter(Boolean).join(' · ');
}

export const CLAUDE_PERMISSIONS: IChoice[] = [
	{ id: 'manual', label: '실행 전 확인', description: '도구를 쓰기 전에 허용 여부를 묻습니다' },
	{ id: 'acceptEdits', label: '편집 자동 허용', description: '파일 편집은 묻지 않고 진행합니다' },
	{ id: 'plan', label: '계획', description: '변경 없이 계획만 세웁니다' },
	{ id: 'auto', label: '자동', description: '위험한 동작만 확인합니다' },
	{ id: 'bypassPermissions', label: '권한 확인 생략', description: '모든 확인을 건너뜁니다' },
];

export const CODEX_EFFORTS: IChoice[] = ['low', 'medium', 'high', 'xhigh'].map(id => ({ id, label: id }));

export const CODEX_PERMISSIONS: IChoice[] = [
	{ id: 'ask', label: '실행 전 확인', description: '작업 폴더 안에서만 쓰고, 그 밖의 동작은 승인이 필요합니다' },
	{ id: 'read-only', label: '읽기 전용', description: '파일을 바꾸지 않습니다' },
	{ id: 'workspace-write', label: '작업 폴더 편집', description: '작업 폴더 안에서 묻지 않고 편집합니다' },
	{ id: 'full-access', label: '전체 접근', description: '샌드박스 없이 실행합니다' },
	{ id: 'auto-review', label: '자동 검토', description: '승인 요청을 자동 검토에 맡깁니다' },
];

/** 파일을 고치는 도구 (편집 자동 허용에서 묻지 않는다). */
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * 이 권한 설정이 묻지 않고 허용하는 요청인지.
 * 하던 일 중에 권한을 바꾸면 프로세스는 옛 설정으로 계속 물어 오므로, 엔진이 새 설정에 맞게 대신 답한다.
 */
export function permissionAllows(kind: string, mode: string, toolName: string | undefined): boolean {
	if (!toolName || toolName === 'AskUserQuestion') {
		return false;
	}
	if (kind === SessionKind.Codex) {
		return mode === 'full-access';
	}
	return mode === 'bypassPermissions' || (mode === 'acceptEdits' && EDIT_TOOLS.has(toolName));
}

/** Claude 모델 목록을 처음 받을 때 기다리는 시간. 늦으면 계열 이름 넷으로 먼저 보이고, 받는 대로 화면이 바뀐다. */
export const CLAUDE_MODELS_WAIT_MS = 3000;

export const KIND_LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

/** 보고 흐름에 남겨 두는 항목 수. */
export const MAX_REPORTS = 500;

/** 넘칠 때도 남겨 두는 알리지 않는 기록 수 (일감 상세의 보고서와 결과 화면 찾기에 쓴다). */
export const KEPT_QUIET_REPORTS = 200;

/** 관리창이 다른 앱의 세션에 보낼 때 저장한 그림(attachments/manage)을 남겨 두는 날 수. */
export const MANAGE_ATTACHMENT_DAYS = 14;

/** 보고 흐름에 보이는 앞부분 글자 수. */
export const REPORT_CHARS = 1200;

/** 보고 전문으로 남기는 글자 수. */
export const REPORT_BODY_CHARS = 50_000;

/** 대화 내용 검색에서 한 번에 돌려주는 글 수. */
export const MAX_SEARCH_HITS = 200;

/** 다시 이을 수 있게 세션마다 남겨 두는 떠난 일감의 대화 수. */
export const MAX_KEPT_CONVERSATIONS = 20;

/** 앱이 꺼지며 멈춘 차례를 이만큼 이어 했는데도 끝나지 않으면 더 이어 가지 않는다 (같은 일로 거듭 꺼지는 경우). */
export const MAX_TURN_RESUMES = 2;

/** 한도가 풀려 알아서 이어 가는 최대 횟수. 이어 가자마자 또 걸리기를 거듭하면 그만둔다. */
export const MAX_LIMIT_RESUMES = 3;

/** 한도가 풀리는 때를 모르면 멈춘 때에서 이만큼 뒤에 이어서 해 본다. */
export const LIMIT_UNKNOWN_WAIT_MS = 60 * 60 * 1000;

/** «완료까지 하기» 를 보낸 뒤 이 시간 안에는 같은 세션에 같은 일감의 요청을 다시 보내지 않는다 (차례가 시작되기 전에 거듭 누름). */
export const FINISH_REQUEST_REPEAT_MS = 60 * 1000;

/** 진행 보고를 함께 만드는 수. 보고마다 에이전트 프로세스가 하나씩 뜬다. */
export const REPORTS_AT_ONCE = 2;

/** 저장하는 보고. 전문(body)은 앞부분보다 길 때만 둔다. */
export interface IStoredReport extends ISessionReport {
	readonly body?: string;
	/** 도우미가 남긴 것. 결과를 넘긴 뒤 보고가 맡긴 세션의 것으로 바뀌어도, 담당의 완료 보고로 고르지 않는다. */
	readonly byHelper?: boolean;
}

export function publicReport(report: IStoredReport): ISessionReport {
	const { body: _body, byHelper: _byHelper, ...rest } = report;
	return rest;
}

/** 되풀이해도 달라질 것이 없는 도구. 셸 명령은 읽기만 하는지 따로 본다 (common/shellCommand). */
export const READ_TOOLS = /^(?:Read|Grep|Glob|LS|NotebookRead|WebSearch|WebFetch|TodoRead|TodoWrite|ToolSearch|Skill|웹 검색)$|(?:^|__|\.)(?:work_status|session_find|session_notices|session_whoami)$/;

/** 되풀이하면 안 되는 일을 했을 수 있는 도구인가 (파일 고치기, 저장소에 올리기, 도우미 부르기, 다른 세션에 보내기 등). 읽기만 하는 것이 확실할 때만 아니라고 본다. */
export function changesThings(name: string, input: unknown): boolean {
	return !READ_TOOLS.test(name) && !isReadOnlyCommand(toolCommandText(input) ?? '');
}

/**
 * 새 대화로 다시 시작할 때 넘기는 앞 대화의 끝부분. 사용자와 에이전트의 글, 질문에 고른 답을 오래된 것부터 적는다.
 * 에이전트의 마지막 글은 "그렇게 해 주세요" 의 '그것' 이므로 길게 넘긴다. current: 지금 받은 지시. 지난 말에 함께 넣지 않는다.
 */
export function earlierTalk(entries: readonly SessionEntry[], current: string, maxItems = 60, maxChars = 24_000): string {
	const lines: string[] = [];
	const said = `\n\n${current.trim()}\n\n`;
	let size = 0, answered = false;
	for (const entry of [...entries].reverse()) {
		let line: string;
		if (entry.type === 'question' && entry.answer && entry.questionKind === 'question') {
			line = `에이전트의 질문: ${excerpt(entry.title, 500)}\n사용자의 답: ${excerpt(entry.answer, 1500)}`;
		} else if ((entry.type === 'user' || entry.type === 'assistant') && entry.text.trim() && !isProgressDots(entry.text)) {
			if (entry.type === 'user' && said.includes(`\n\n${entry.text.trim()}\n\n`)) { continue; }
			const last: boolean = entry.type === 'assistant' && !answered;
			answered ||= last;
			line = `${entry.type === 'user' ? entry.from ? `${entry.from.name} 세션` : '사용자' : '에이전트'}: ${excerpt(entry.text, last ? 12_000 : 1500)}`;
		} else {
			continue;
		}
		if (lines.length >= maxItems || size + line.length > maxChars) { break; }
		size += line.length;
		lines.unshift(line);
	}
	return lines.join('\n\n');
}

/** 관리창의 지시를 버스로 받는 다른 앱의 세션에게 보이는 보낸 쪽. */
export const COMMAND_CENTER_SENDER = { id: 'ensemble-command-center', name: '앙상블 관리창' };

export function excerpt(text: string, max = REPORT_CHARS): string {
	const value = text.replace(/\r\n/g, '\n').trim();
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function oneLine(text: string, max = 120): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export async function exists(path: string): Promise<boolean> {
	try {
		await fs.promises.access(path);
		return true;
	} catch {
		return false;
	}
}
