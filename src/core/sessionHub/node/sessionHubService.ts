import { folderVote, mainFolder, recentFolder, validFolder, type FolderVote } from './mainFolder.js';
import * as fs from 'fs';
import { basename, dirname, isAbsolute, join, normalize } from 'path';
import { fileURLToPath } from 'url';
import { createHash, randomUUID } from 'crypto';
import {
	aliasFromText, allowedHelperChoice, claudeModelFamily, DEFAULT_IDLE_CLEANUP_MS, helperRequestKey, IDispatchCandidate, IDispatchPlan, IHelperTask, isHelperRequestTool, isStale, modelDisplayName, requestedSettings, unreadSettings, withoutSettingRequests,
	MAX_ACTIVE_HELPERS, MAX_HELPERS_PER_REQUEST, normalizeAlias, parseHelperRequest, planDispatch, titleFromTask, withoutKindRequest,
	DEFAULT_USAGE_ROUTING, IKindUsage, IUsagePreference, IUsageRouting, normalizeUsageRouting, remainingPercent, usagePreference,
	DispatchRoute, IFolderSettings, normalizeFolderSettings, sameFolder, topicFolder,
} from '../common/sessionDispatch.js';
import { DelayedTask, Listen, runEach, Signal, StopListening, Teardown } from '../common/signal.js';
import { carryClaudeConversation } from './agentFolders.js';
import { cleanupHelperHistory, isSessionId, removeMergedHelper } from './helperHistory.js';
import {
	IBroadcastResult, IBusSession, IChoice, IConversationHit, IConversationScope, IConversationSearch, ICreateSessionOptions, IDispatchResult, IContextOptimization, IEconomySettings, ISessionDefaults, IDispatchSettings, IPendingQuestion, IReportRequestResult, IResumeStalledResult, IProviderOptions, IProviderStatus, IQuestionEntry, IQuestionImage, IQuestionItem, IQuestionPick, ISessionAttachment,
	ISessionEntryEvent, ISessionHubBusStatus, ISessionHubGroup, ISessionHubService, ISessionHubSession, ISessionHubSnapshot, ISessionPlacement,
	ISessionReport, ISessionReportDetail, ISessionReviewer, ISessionUsage, ITask, ITaskEvent, IToolEntry, IUpdateSessionOptions, IUpdateSessionResult, IUserEntry, MAX_ENTRIES, MAX_LIVE_PROCESSES, SessionEntry, SessionKind,
	SessionSetting, SessionState, TaskEventInit, TaskStatus,
} from '../common/sessionHub.js';
import { trustedMimeType } from '../common/attachmentTypes.js';
import { isAutoReadablePath } from '../common/markdownPaths.js';
import { attachedFileKind, findFileMentions, IReportFile, looksSecret, MAX_REPORT_FILES, reportFileKind } from '../common/reportFiles.js';
import { agentQuestionInstructions, answerText, askedQuestions, looksLikeQuestion, parseAgentQuestion, pickText, questionItems, questionTitle, readPicks } from '../common/sessionQuestion.js';
import { describeTaskCard, ITaskBoardCard, taskBoard } from '../common/taskBoard.js';
import { asksReview, blockedBy, DUTY_RULES, evidenceText, freshStartText, isResultFile, MAX_BORROWED_FILES, MAX_NUDGES, MAX_TOTAL_NUDGES, MAX_WAITS, nudgeText, problemFirst, progressQuestion, reportRules, saysNoScreen, stuckText, waitingFor } from '../common/taskDuty.js';
import { isReadOnlyCommand } from '../common/shellCommand.js';
import { helperDigest } from '../common/helperDigest.js';
import { entryOrigin, entryText, excerptAround, searchWords } from '../common/conversationSearch.js';
import { instructionSummary, isProgressDots, isWorkStatusTool, ISessionWork, IWorkStep, parseTodoWrite, parseWorkStatus } from '../common/sessionWork.js';
import { addressedTaskKey, findDeliveries, isConversationCommand, isLocalTaskKey, measureTaskWork, taskWorkSession, mentionedTaskKeys, newlyDoneSteps, nextLocalTaskKey, stepProgress, toolCommandText } from '../common/taskFlow.js';
import { AgentEvent, AgentProcessFactory, CONCISE_STYLE, IAgentProcess, QUICK_FORWARD_MARK, QuickAnswerRunner, resolveCommand, runQuickAnswer } from './sessionHubAgentProcess.js';
import { IBusMessage, IBusSessionInfo, SessionHubBusClient } from './sessionHubBusClient.js';
import { appendFileDurable, DurableAppender, writeFileDurable } from './durableFiles.js';
import { searchHistory } from './conversationHistory.js';
import { TaskJournal } from './taskJournal.js';
import { claudeEffortChoices, claudeFamilyOf, claudeFamilyOrder, claudeListedFamilies, claudeModelChoices, claudeModelEfforts, claudeModelId, claudeWithin, IClaudeCatalog, loadClaudeCatalog } from './claudeModels.js';
import { CODEX_UPDATE_COMMAND, ModelCatalog, codexEffortChoices, EFFORT_ORDER, codexModelChoices, codexModelLabel, codexModelNotice, defaultCodexModel, ICodexCatalog, loadCodexCatalog, looksUnsupportedModel, needsNewerCli, resolveCodexChoice } from './codexModels.js';
import { CliUpdater } from './cliUpdater.js';
import { ICliUpdatePolicy } from '../common/cliUpdate.js';
import { limitResetFromText, looksLimited, looksLoggedOut, ProviderMonitor } from './providerStatus.js';
import { agentRoom, IResourceSample, RESOURCE_CEILING, resourceLine } from '../common/resourceBudget.js';
import { measureSystemResources } from './systemResources.js';
import { CLEANUP_NAME, cleanupInstruction, writeCleanupInventory } from './testDataCleanup.js';

const isWindows = process.platform === 'win32';

// 세션 허브 본체. 소유 세션 목록(sessionHub/owned.json), 대화 이력(SessionHubHistory),
// 에이전트 프로세스, 세션 버스, 작업 기록을 한곳에서 관리한다.

interface IStoredSession {
	mainFolder?: string;
	id: string;
	kind: SessionKind;
	name: string;
	cwd: string;
	groupId: string | undefined;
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
	 */
	openTurn?: { startedAt: number; resumes: number };
	/** 사용 한도에 걸려 멈춘 차례. resetsAt(모르면 at + 1시간)이 지나면 하던 일을 알아서 이어서 한다. */
	limitStop?: { at: number; resetsAt?: number };
	/** 한도가 풀려 알아서 이어 간 횟수. 사용자가 메시지를 보내거나 차례가 잘 끝나면 지운다. */
	limitResumes?: number;
	/** 지난 차례가 사용자가 멈춘 것이 아닌데 끝나지 못했다 (사용 한도·오류). "멈춘 일 깨우기" 가 본다. */
	turnFailed?: boolean;
	/** 공급자 대화가 생기기 전에 넘긴 글. 그 전에 꺼지거나 멈추면 에이전트가 모르므로, 이어 할 때 다시 넘긴다. */
	unheard?: string;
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
	/** 일감을 맡지 않는 세션(리뷰어)의 도우미면, 맡길 때 돕고 있던 일감. */
	forTask?: string;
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
interface IStoredConversation {
	readonly id: string;
	/** 그 대화에 넘긴 대화 지침 (Codex). */
	readonly appliedContext?: IContextOptimization & { conciseVersion?: number; rulesVersion?: number };
}

/** 사용자 지시로 여는 차례. 맡은 일감과 대화를 이것으로 고른다. */
interface IUserTurn {
	/** 지시가 온 곳. 일감이 생기면 그 출처로 남는다. */
	readonly origin: 'chat' | 'dispatch';
	/** 글에 적힌 다른 일감으로 옮겨 간다. */
	readonly adopt?: boolean;
	/** 쉬던 세션에 맡긴 새 일이라 일감 없이 나눈 대화도 비운다. */
	readonly fresh?: boolean;
	/** 질문에 대한 답이라 새 지시로 보지 않는다. */
	readonly answering?: boolean;
	/** 하던 일을 재촉하는 말이라 받은 지시와 단계를 바꾸지 않는다. */
	readonly nudge?: boolean;
}

/** 지시를 받을 일감과 대화. conversation 이 없으면 지금 대화를 이어 가고, id 없는 대화는 빈 대화다. */
interface ITurnTarget {
	readonly issueKey: string | undefined;
	readonly conversation?: Partial<IStoredConversation>;
}

/** 에이전트에게 넘기려고 줄 세운 메시지. */
interface IQueuedMessage {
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
	readonly attachments: readonly ISessionAttachment[];
}

interface IDeliverOptions extends Pick<IQueuedMessage, 'noticeKey' | 'feedbackKey' | 'hurryKey' | 'keepTask' | 'entryId' | 'homeKey'> {
	/** 도우미의 첫 지시면 맡긴 세션. */
	readonly helperParent?: IRuntime;
}

interface IStoredState {
	version: 1;
	groups: ISessionHubGroup[];
	sessions: IStoredSession[];
	recentFolders: string[];
	idleCleanupMs?: number;
	sessionDefaults?: ISessionDefaults;
	contextOptimization?: IContextOptimization;
	economy?: IEconomySettings;
	usageRouting?: Partial<IUsageRouting>;
	folderSettings?: Partial<IFolderSettings>;
	/** 이 앙상블이 세션 버스에 건 리뷰어 공지의 세션 ID (내렸다고 확인할 때까지). 버스가 끊긴 동안 지운 리뷰어의 공지를 다시 붙을 때 내린다. */
	reviewerNotices?: string[];
	/** Claude·Codex CLI 자동 업데이트 조건과 지난 결과 (CliUpdater). */
	cliUpdates?: unknown;
	/** 담당 세션의 완료 책임(남은 단계 이어 하기)을 처음 쓴 때. */
	dutySince?: number;
}

interface IPendingPermission {
	readonly processPermissionId: string;
	/** 허락을 구한 도구. 권한 설정을 바꾸면 새 설정으로 대신 답할 수 있는지 본다. */
	readonly toolName?: string;
	/** AskUserQuestion 도구의 원래 입력. 답을 채워 돌려준다. */
	readonly askInput?: Record<string, unknown>;
}

/** 질문 형식과 보고 규칙의 판. 그 글을 고치면 올린다. 이어 가는 Codex 대화에 새 규칙을 한 번 알리는 데 쓴다. */
const RULES_VERSION = 1;

/** 자원이 나기를 기다리는 도우미 일. at: 줄 선 때. */
interface IQueuedHelperTask extends IHelperTask {
	readonly at: number;
	/** 맡길 때 하던 일감. */
	readonly issueKey?: string;
}

/** 띄운 도우미와 그에게 보낼 첫 지시. */
interface IStartedHelper {
	readonly runtime: IRuntime;
	readonly title: string;
	readonly text: string;
	readonly detail: string;
}

interface IRuntime {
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
	turnContext?: IContextOptimization;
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
	/** 도우미로 띄운 때. 막 뜬 에이전트는 자원을 아직 덜 써서, 잠깐은 자원을 쓰는 셈으로 친다. */
	helperStartedAt?: number;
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

interface ISessionHubCoreOptions {
	readonly dataDir: string;
	readonly historyDir: string;
	readonly taskDir: string;
	/** session-chat-mcp, build-env 폴더가 있는 곳. 없으면 버스를 직접 띄우지 못한다. */
	readonly hubRoot: string | undefined;
	/** 에이전트가 작업 사건을 직접 남길 때 쓰는 스크립트(scripts/task-event.mjs)의 경로. */
	readonly taskEventScript?: string;
	readonly busStateDir: string;
	readonly agentFactory: AgentProcessFactory;
	/** 작업 중인 세션에서 즉시 답을 받는 방법. 없으면 세션과 같은 공급자에 요청한다. */
	readonly quickAnswer?: QuickAnswerRunner;
	readonly idleTimeoutMs: number;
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
	/** 자원이 모자라 줄 선 도우미 일을 다시 볼 주기. 기본 15초. 0 이면 스스로 돌지 않는다 (시험은 pumpHelperQueue 를 직접 부른다). */
	readonly helperQueueCheckMs?: number;
	log(message: string): void;
}

/** 줄 선 메시지를 저장할 모양으로. 파일로 저장한 첨부는 내용을 뺀다. */
function storedMessages(messages: readonly IQueuedMessage[]): IQueuedMessage[] | undefined {
	return messages.length ? messages.map(item => ({ ...item, attachments: item.attachments.map(attachment => attachment.path ? { ...attachment, data: undefined } : attachment) })) : undefined;
}

/** 지시에 설정처럼 적었는데 읽지 못한 말을 알리는 한 줄 ("오퍼그 높음 으로" 등). 없으면 undefined. */
function unreadSettingsNote(text: string, options: IProviderOptions, kind: SessionKind): string | undefined {
	const unread = unreadSettings(text, options);
	return unread ? `설정을 못 읽었습니다: "${unread}" (예: ${kind === SessionKind.Codex ? '"생각 high로"' : '"오퍼스로 생각 높음으로"'})` : undefined;
}

/** 설정을 사람이 읽을 글로: "모델 Opus · 생각 high · 권한 확인 생략". 없으면 빈 글. */
function describeSettings(options: IProviderOptions, settings: { readonly model?: string; readonly effort?: string; readonly permissionMode?: string }): string {
	const label = (choices: readonly IChoice[], id: string) => choices.find(choice => choice.id === id)?.label ?? id;
	return [
		settings.model && `모델 ${label(options.models, settings.model)}`,
		settings.effort && `생각 ${settings.effort}`,
		settings.permissionMode && `권한 ${label(options.permissionModes, settings.permissionMode).replace(/^권한 /, '')}`,
	].filter(Boolean).join(' · ');
}
const CLAUDE_PERMISSIONS: IChoice[] = [
	{ id: 'manual', label: '실행 전 확인', description: '도구를 쓰기 전에 허용 여부를 묻습니다' },
	{ id: 'acceptEdits', label: '편집 자동 허용', description: '파일 편집은 묻지 않고 진행합니다' },
	{ id: 'plan', label: '계획', description: '변경 없이 계획만 세웁니다' },
	{ id: 'auto', label: '자동', description: '위험한 동작만 확인합니다' },
	{ id: 'bypassPermissions', label: '권한 확인 생략', description: '모든 확인을 건너뜁니다' },
];
const CODEX_EFFORTS: IChoice[] = ['low', 'medium', 'high', 'xhigh'].map(id => ({ id, label: id }));
const CODEX_PERMISSIONS: IChoice[] = [
	{ id: 'ask', label: '실행 전 확인', description: '작업 폴더 안에서만 쓰고, 그 밖의 동작은 승인이 필요합니다' },
	{ id: 'read-only', label: '읽기 전용', description: '파일을 바꾸지 않습니다' },
	{ id: 'workspace-write', label: '작업 폴더 편집', description: '작업 폴더 안에서 묻지 않고 편집합니다' },
	{ id: 'full-access', label: '전체 접근', description: '샌드박스 없이 실행합니다' },
	{ id: 'auto-review', label: '자동 검토', description: '승인 요청을 자동 검토에 맡깁니다' },
];
/** 파일을 고치는 도구 (편집 자동 허용에서 묻지 않는다). */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * 이 권한 설정이 묻지 않고 허용하는 요청인지.
 * 하던 일 중에 권한을 바꾸면 프로세스는 옛 설정으로 계속 물어 오므로, 엔진이 새 설정에 맞게 대신 답한다.
 */
function permissionAllows(kind: string, mode: string, toolName: string | undefined): boolean {
	if (!toolName || toolName === 'AskUserQuestion') {
		return false;
	}
	if (kind === SessionKind.Codex) {
		return mode === 'full-access';
	}
	return mode === 'bypassPermissions' || (mode === 'acceptEdits' && EDIT_TOOLS.has(toolName));
}

/** Claude 모델 목록을 처음 받을 때 기다리는 시간. 늦으면 계열 이름 넷으로 먼저 보이고, 받는 대로 화면이 바뀐다. */
const CLAUDE_MODELS_WAIT_MS = 3000;

const KIND_LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

/** 보고 흐름에 남겨 두는 항목 수. */
const MAX_REPORTS = 500;
/** 넘칠 때도 남겨 두는 알리지 않는 기록 수 (일감 상세의 보고서와 결과 화면 찾기에 쓴다). */
const KEPT_QUIET_REPORTS = 200;
/** 관리창이 다른 앱의 세션에 보낼 때 저장한 그림(attachments/manage)을 남겨 두는 날 수. */
const MANAGE_ATTACHMENT_DAYS = 14;
/** 보고 흐름에 보이는 앞부분 글자 수. */
const REPORT_CHARS = 1200;
/** 보고 전문으로 남기는 글자 수. */
const REPORT_BODY_CHARS = 50_000;

/** 대화 내용 검색에서 한 번에 돌려주는 글 수. */
const MAX_SEARCH_HITS = 200;

/** 다시 이을 수 있게 세션마다 남겨 두는 떠난 일감의 대화 수. */
const MAX_KEPT_CONVERSATIONS = 20;

/** 앱이 꺼지며 멈춘 차례를 이만큼 이어 했는데도 끝나지 않으면 더 이어 가지 않는다 (같은 일로 거듭 꺼지는 경우). */
const MAX_TURN_RESUMES = 2;
/** 한도가 풀려 알아서 이어 가는 최대 횟수. 이어 가자마자 또 걸리기를 거듭하면 그만둔다. */
const MAX_LIMIT_RESUMES = 3;
/** 한도가 풀리는 때를 모르면 멈춘 때에서 이만큼 뒤에 이어서 해 본다. */
const LIMIT_UNKNOWN_WAIT_MS = 60 * 60 * 1000;
/** «완료까지 하기» 를 보낸 뒤 이 시간 안에는 같은 세션에 같은 일감의 요청을 다시 보내지 않는다 (차례가 시작되기 전에 거듭 누름). */
const FINISH_REQUEST_REPEAT_MS = 60 * 1000;
/** 진행 보고를 함께 만드는 수. 보고마다 에이전트 프로세스가 하나씩 뜬다. */
const REPORTS_AT_ONCE = 2;

/** 저장하는 보고. 전문(body)은 앞부분보다 길 때만 둔다. */
interface IStoredReport extends ISessionReport {
	readonly body?: string;
	/** 도우미가 남긴 것. 결과를 넘긴 뒤 보고가 맡긴 세션의 것으로 바뀌어도, 담당의 완료 보고로 고르지 않는다. */
	readonly byHelper?: boolean;
}

function publicReport(report: IStoredReport): ISessionReport {
	const { body: _body, byHelper: _byHelper, ...rest } = report;
	return rest;
}
/** 되풀이해도 달라질 것이 없는 도구. 셸 명령은 읽기만 하는지 따로 본다 (common/shellCommand). */
const READ_TOOLS = /^(?:Read|Grep|Glob|LS|NotebookRead|WebSearch|WebFetch|TodoRead|TodoWrite|ToolSearch|Skill|웹 검색)$|(?:^|__|\.)(?:work_status|session_find|session_notices|session_whoami)$/;

/** 되풀이하면 안 되는 일을 했을 수 있는 도구인가 (파일 고치기, 저장소에 올리기, 도우미 부르기, 다른 세션에 보내기 등). 읽기만 하는 것이 확실할 때만 아니라고 본다. */
function changesThings(name: string, input: unknown): boolean {
	return !READ_TOOLS.test(name) && !isReadOnlyCommand(toolCommandText(input) ?? '');
}

/**
 * 새 대화로 다시 시작할 때 넘기는 앞 대화의 끝부분. 사용자와 에이전트의 글, 질문에 고른 답을 오래된 것부터 적는다.
 * 에이전트의 마지막 글은 "그렇게 해 주세요" 의 '그것' 이므로 길게 넘긴다. current: 지금 받은 지시. 지난 말에 함께 넣지 않는다.
 */
function earlierTalk(entries: readonly SessionEntry[], current: string, maxItems = 60, maxChars = 24_000): string {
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
const COMMAND_CENTER_SENDER = { id: 'ensemble-command-center', name: '앙상블 관리창' };

function excerpt(text: string, max = REPORT_CHARS): string {
	const value = text.replace(/\r\n/g, '\n').trim();
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function oneLine(text: string, max = 120): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function exists(path: string): Promise<boolean> {
	try {
		await fs.promises.access(path);
		return true;
	} catch {
		return false;
	}
}

export class SessionHubCore implements ISessionHubService {

	private readonly teardown = new Teardown();

	private readonly snapshotSignal = this.teardown.hold(new Signal<ISessionHubSnapshot>());
	readonly onSnapshot = this.snapshotSignal.listen;

	private readonly entrySignal = this.teardown.hold(new Signal<ISessionEntryEvent>());
	readonly onEntry = this.entrySignal.listen;

	private readonly tasksSignal = this.teardown.hold(new Signal<void>());
	readonly onTasks = this.tasksSignal.listen;

	private readonly reportSignal = this.teardown.hold(new Signal<ISessionReport>());
	readonly onReport = this.reportSignal.listen;

	/** AI 계정 상태 (로그인·남은 사용량). */
	private readonly providers: ProviderMonitor;
	readonly onProviders: Listen<readonly IProviderStatus[]>;
	/** 이 계정에서 쓸 수 있는 Codex 모델. */
	private readonly codexModels: ModelCatalog<ICodexCatalog>;
	/** 지금 Claude CLI 로 쓸 수 있는 모델. */
	private readonly claudeModels: ModelCatalog<IClaudeCatalog>;

	private readonly runtimes = new Map<string, IRuntime>();
	private groups: ISessionHubGroup[] = [];
	private recentFolders: string[] = [];
	/** 이 앙상블이 버스에 건 리뷰어 공지 (세션 ID). 내렸다고 확인하면 뺀다. */
	private reviewerNotices = new Set<string>();
	/** 이때 뒤에 받은 지시부터 남은 단계를 이어서 하라고 부른다. 업데이트하자마자 예전에 세워 둔 일감들을 한꺼번에 깨우지 않는다. */
	private dutySince = Date.now();
	private readonly slashCommands = new Map<string, readonly string[]>();
	private readonly ready: Promise<void>;
	private readonly ownedPath: string;
	private readonly reportsPath: string;
	/** 세션마다 지금 맡은 일감. scripts/task-event.mjs 가 읽어, 일감이 바뀐 세션도 맞는 일감에 남긴다. */
	private readonly sessionTasksPath: string;
	/** 마지막으로 적은 세션별 일감 (바뀌었을 때만 다시 쓴다). */
	private sessionTasksWritten: Record<string, string | null> = {};
	private reports: IStoredReport[] = [];
	private readonly journal: TaskJournal;
	/** 대화 이력을 덧붙여 쓰고 바로 디스크에 내린다. */
	private readonly appender: DurableAppender;
	/** 새 일감에 쓰려고 고른 키. 기록이 끝나기 전에 다른 세션이 같은 키를 고르지 않게 한다. */
	private readonly reservedTaskKeys = new Set<string>();
	private entryCounter = 0;
	/** 저장하는 첨부 파일 이름이 같은 순간에도 겹치지 않게 붙이는 번호. */
	private attachmentCounter = 0;

	private bus: SessionHubBusClient | undefined;
	private busError: string | undefined;
	private externalSessions: IBusSession[] = [];
	private busServer: { nodePath: string; script: string; daemon: string; asElectronNode: boolean } | undefined;
	private readonly claudeHandoffs = new Set<string>();
	/** 일감마다 마지막으로 «빨리 진행» 을 보낸 때. 거듭 누른 요청을 막는다. */
	private readonly hurryRequests = new Map<string, number>();
	private busRetry: ReturnType<typeof setInterval> | undefined;
	private idleCleanupMs = DEFAULT_IDLE_CLEANUP_MS;
	private sessionDefaults: ISessionDefaults = { kind: SessionKind.Claude };
	private contextOptimization: IContextOptimization = { dots: true, concise: false };
	private economy: IEconomySettings = { enabled: false };
	private usageRouting: IUsageRouting = DEFAULT_USAGE_ROUTING;
	private folderSettings: IFolderSettings = { rules: [] };
	private cleanupTimer: ReturnType<typeof setInterval> | undefined;
	private helperPump: ReturnType<typeof setInterval> | undefined;
	private lastResources: { readonly at: number; readonly sample: IResourceSample } | undefined;
	private pumpingHelpers = false;
	private limitTimer: ReturnType<typeof setInterval> | undefined;
	private cliUpdateTimer: ReturnType<typeof setInterval> | undefined;
	private cliUpdateFirst: ReturnType<typeof setTimeout> | undefined;
	/** Claude·Codex CLI 자동 업데이트 (조건: common/cliUpdate). */
	private readonly cliUpdater: CliUpdater;

	private readonly taskAwake = new WeakSet<IRuntime>();
	private readonly taskWakeScheduler = this.teardown.hold(new DelayedTask(() => this.refreshTaskWake(), 0));
	private readonly snapshotScheduler = this.teardown.hold(new DelayedTask(() => this.snapshotSignal.send(this.snapshot()), 40));
	private readonly saveScheduler = this.teardown.hold(new DelayedTask(() => this.saveNow(), 300));
	private readonly reportsScheduler = this.teardown.hold(new DelayedTask(() => this.saveReportsNow(), 300));

	constructor(protected readonly options: ISessionHubCoreOptions) {
		this.ownedPath = join(options.dataDir, 'owned.json');
		this.reportsPath = join(options.dataDir, 'reports.json');
		this.sessionTasksPath = join(options.taskDir, 'session-tasks.json');
		this.appender = new DurableAppender((path, error) => options.log(`대화 이력 저장 실패 (${basename(path)}): ${error.message}`));
		this.journal = new TaskJournal(options.taskDir);
		this.teardown.add(() => this.journal.dispose());
		// 일감 상태가 바뀌면 세션의 "멈춘 일" 표시도 바뀔 수 있어 세션 목록도 다시 알린다 (저장은 하지 않는다).
		this.teardown.add(this.journal.onChange(() => {
			if (!this.taskWakeScheduler.waiting) this.taskWakeScheduler.start();
			this.tasksSignal.send();
			this.changed(false);
		}));
		this.providers = new ProviderMonitor(options.dataDir, options.log);
		this.teardown.add(() => this.providers.dispose());
		this.onProviders = this.providers.onChange;
		this.codexModels = new ModelCatalog(options.codexModels ?? (options.checkProviders ? loadCodexCatalog : undefined), undefined, () => this.changed(false));
		const loadClaude = options.claudeModels ?? (options.checkProviders ? loadClaudeCatalog : undefined);
		this.claudeModels = new ModelCatalog(loadClaude && (async () => {
			// 업데이트로 바뀌는 중인 실행 파일을 띄우지 않는다.
			await this.cliUpdater.whenIdle(SessionKind.Claude);
			return loadClaude();
		}), undefined, () => this.changed(false));
		this.cliUpdater = new CliUpdater({
			log: options.log,
			// 그 AI 로 일하는 세션(줄 선 메시지가 있는 세션 포함)이 있으면 올리지 않는다.
			busy: kind => [...this.runtimes.values()].some(runtime => runtime.record.kind === kind && (runtime.state === 'busy' || runtime.queued.length > 0)),
			changed: () => this.changed(),
			auto: !!options.cliUpdateCheckMs,
			// 새 CLI 의 모델 목록과 버전 안내를 바로 새로 받는다.
			updated: kind => {
				void (kind === SessionKind.Codex ? this.codexModels : this.claudeModels).ensure(true).then(() => this.changed(false), () => undefined);
			},
		});
		this.ready = this.load();
		if (options.checkProviders) {
			this.providers.start();
		}
	}

	// ---- 저장과 복원 ----

	/** JSON 파일을 읽는다. 깨졌으면 지난번에 온전히 쓴 사본(.bak)을 읽는다. 둘 다 없으면 undefined. */
	private async readStored<T>(path: string): Promise<T | undefined> {
		for (const candidate of [path, `${path}.bak`]) {
			try {
				return JSON.parse((await fs.promises.readFile(candidate, 'utf8')).replace(/^﻿/, '')) as T;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
					this.options.log(`저장 파일을 읽지 못했습니다 (${basename(candidate)}): ${error}`);
				}
			}
		}
		return undefined;
	}

	/** 파일을 통째로 바꾸고, 바꾼 온전한 내용을 .bak 사본으로 하나 더 둔다. 둘 다 디스크에 닿은 뒤 돌아온다. */
	private writeStored(path: string, body: string): void {
		writeFileDurable(path, body);
		try {
			writeFileDurable(`${path}.bak`, body);
		} catch {
			// 사본은 못 써도 본 파일은 이미 저장되었다.
		}
	}

	private async load(): Promise<void> {
		await fs.promises.mkdir(this.options.dataDir, { recursive: true });
		await this.journal.ensureLoaded();
		await fs.promises.mkdir(this.options.historyDir, { recursive: true });
		const stored = await this.readStored<IStoredState>(this.ownedPath);
		if (stored) {
			this.groups = Array.isArray(stored.groups) ? stored.groups : [];
			this.recentFolders = Array.isArray(stored.recentFolders) ? stored.recentFolders : [];
			if (typeof stored.idleCleanupMs === 'number' && stored.idleCleanupMs >= 0) {
				this.idleCleanupMs = stored.idleCleanupMs;
			}
			if (stored.sessionDefaults?.kind === SessionKind.Claude || stored.sessionDefaults?.kind === SessionKind.Codex) {
				this.sessionDefaults = stored.sessionDefaults;
			}
			this.contextOptimization = { dots: stored.contextOptimization?.dots !== false, concise: stored.contextOptimization?.concise === true };
			this.economy = stored.economy ?? { enabled: false };
			this.usageRouting = normalizeUsageRouting(stored.usageRouting);
			this.cliUpdater.restore(stored.cliUpdates);
			this.folderSettings = normalizeFolderSettings(stored.folderSettings);
			this.reviewerNotices = new Set((Array.isArray(stored.reviewerNotices) ? stored.reviewerNotices : []).filter(id => typeof id === 'string'));
			if (typeof stored.dutySince === 'number') { this.dutySince = stored.dutySince; }
			const sessions = (Array.isArray(stored.sessions) ? stored.sessions : [])
				.filter(session => session && typeof session.id === 'string')
				.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
				.slice(0, MAX_ENTRIES);
			for (const record of sessions) {
				// 예전 버전에서 리뷰어에 연결된 일감은 기록을 보존하고 담당 연결만 해제한다.
				if (record.reviewer) { record.issueKey = undefined; }
				// 일감마다 대화를 나누기 전에 저장된 세션: 지금 대화는 지금 맡은 일감의 것이다.
				record.conversationKey ??= record.issueKey;
				// 없앤 종류(예전 Claude PageCmd)로 저장된 세션은 Claude 세션으로 연다.
				if (record.kind !== SessionKind.Codex && record.kind !== SessionKind.Claude) {
					(record as { kind: SessionKind }).kind = SessionKind.Claude;
				}
				// Claude의 --resume은 같은 작업 폴더의 대화만 찾는다. 중단된 일을 깨우기 전에 옮긴다.
				if (record.carryClaudeHistory && record.kind === SessionKind.Claude && record.providerSessionId) {
					if (await carryClaudeConversation(record.providerSessionId, record.cwd)) {
						delete record.carryClaudeHistory;
					} else {
						this.options.log('작업 폴더로 Claude 대화를 옮기지 못했습니다. 다음 시작 때 다시 시도합니다.');
					}
				}
				const runtime = this.createRuntime(record);
				this.runtimes.set(record.id, runtime);
				if (!record.hidden && !record.mainFolder) {
					const cwd = record.cwd;
					void recentFolder(this.historyPath(record.id), cwd).then(folder => {
						if (folder && !runtime.folderVotes && record.cwd === cwd && this.runtimes.get(record.id) === runtime) {
							record.mainFolder = folder;
							this.changed(true);
						}
					}).catch(() => undefined);
				}
			}
		}
		const storedReports = await this.readStored<{ reports?: IStoredReport[] }>(this.reportsPath);
		this.reports = (Array.isArray(storedReports?.reports) ? storedReports.reports : []).filter(report => report && typeof report.id === 'string').slice(-MAX_REPORTS);
		this.saveSessionTasks();

		if (this.options.hubRoot) {
			const bundled = this.options.taskEventScript && join(dirname(this.options.taskEventScript), 'session-chat');
			const busDir = bundled && await exists(join(bundled, 'server.mjs')) ? bundled : join(this.options.hubRoot, 'session-chat-mcp');
			const script = join(busDir, 'server.mjs');
			const daemon = join(busDir, 'bus-daemon.mjs');
			if (await exists(script) && await exists(daemon)) {
				const node = join(this.options.hubRoot, 'build-env', process.platform === 'win32' ? 'node.exe' : 'node');
				const hasNode = await exists(node);
				this.busServer = { nodePath: hasNode ? node : process.execPath, script, daemon, asElectronNode: !hasNode };
			}
		}
		if (this.options.autoAttachBus) {
			void this.attachBus(false);
			this.busRetry = setInterval(() => {
				if (!this.bus?.connected) {
					void this.attachBus(false);
				}
			}, 15000);
		}
		if (this.options.cleanupCheckMs) {
			this.cleanupTimer = setInterval(() => {
				this.cleanupIdleSessions().catch(error => this.options.log(`쉬는 세션 정리 실패: ${error}`));
			}, this.options.cleanupCheckMs);
		}
		if (this.options.cliUpdateCheckMs) {
			// 켠 직후에는 세션을 깨우느라 바쁘니 조금 뒤부터 본다. 시계는 프로세스를 붙들지 않는다.
			this.cliUpdateFirst = setTimeout(() => this.cliUpdater.tick(), 2 * 60_000);
			this.cliUpdateFirst.unref?.();
			this.cliUpdateTimer = setInterval(() => this.cliUpdater.tick(), this.options.cliUpdateCheckMs);
			this.cliUpdateTimer.unref?.();
		}
		const limitCheckMs = this.options.limitCheckMs ?? 60_000;
		if (limitCheckMs) {
			// 이 시계 하나로 프로세스를 붙들지 않는다 (불러오기가 끝나기 전에 닫혀도 남지 않게).
			this.limitTimer = setInterval(() => {
				this.retryHelperResults();
				this.resumeAfterLimits().catch(error => this.options.log(`한도 뒤 이어 하기 실패: ${error}`));
				this.finishIdleTasks().catch(error => this.options.log(`쉬는 세션의 일감 끝내기 실패: ${error}`));
				this.pushUnfinishedTasks().catch(error => this.options.log(`멈춘 일감 이어 하기 실패: ${error}`));
			}, limitCheckMs);
			this.limitTimer.unref?.();
		}
		// 항상 깨어 있게 한 세션은 앱을 켜면 바로 깨운다. 앱이 꺼지며 멈춘 작업은 이어서 하게 한다.
		// 꺼지기 전에 자원을 기다리던 도우미 일도 다시 본다.
		setTimeout(() => {
			this.scheduleHelperPump();
			this.refreshTaskWake();
			for (const runtime of this.runtimes.values()) {
				if (runtime.record.keepAwake && !this.activeTask(runtime) && !runtime.record.hidden && !runtime.record.openTurn) {
					this.wakeQuietly(runtime);
				}
			}
			this.resumeInterruptedTurns().then(() => this.retryHelperResults()).catch(error => this.options.log(`멈춘 작업 이어 하기 실패: ${error}`));
		}, 0);
	}

	/**
	 * 앱이 꺼지거나 전기가 나가 끝나지 못한 차례를 이어서 하게 한다. 대화는 같은 공급자 대화로 재개한다.
	 * 일감에는 멈출 때까지 일한 시간을 보고로 남기고, 이어 가는 작업은 새로 연다. 꺼져 있던 시간은 작업 시간에 넣지 않는다.
	 */
	private async resumeInterruptedTurns(): Promise<void> {
		const interrupted = [...this.runtimes.values()]
			.filter(runtime => runtime.record.openTurn)
			.sort((a, b) => a.record.openTurn!.startedAt - b.record.openTurn!.startedAt);
		const resumed: string[] = [];
		for (const runtime of interrupted) {
			const record = runtime.record;
			const open = record.openTurn;
			if (!open || !this.runtimes.has(record.id) || runtime.state === 'busy') {
				continue;
			}
			record.openTurn = undefined;
			if (record.sendingHelperId && runtime.queued[0]?.helperId === record.sendingHelperId) {
				record.sendingHelperId = undefined;
				this.changed(true, true);
				continue;
			}
			const entries = await this.loadEntries(runtime);
			const workedMs = Math.max(0, (record.lastActivityAt ?? open.startedAt) - open.startedAt);
			// 작업 중에 받았지만 읽었는지 알 수 없는 메시지는 이어 갈 때 함께 넘기고, "읽기 전" 표시는 지운다.
			const waiting = entries.filter((entry): entry is IUserEntry => entry.type === 'user' && !!entry.waiting);
			for (const entry of waiting) {
				this.updateEntry(runtime, entry.id, current => ({ ...current, waiting: undefined } as SessionEntry), 'update');
			}
			// 공급자 대화가 생기기 전에 멈췄으면 에이전트가 지시를 모른다. 넘겼던 글을 함께 넘긴다.
			const lost = this.lostInstruction(runtime, entries);
			// 줄 서 있던 메시지는 이어 간 차례가 끝난 뒤 따로 전하므로 여기서는 뺀다.
			const queued = new Set([...runtime.queued, ...runtime.held].map(item => item.entryId ?? item.text));
			const unread = waiting.filter(entry => !queued.has(entry.id) && !queued.has(entry.text) && !lost?.includes(entry.text));
			const resume = !record.hidden && open.resumes < MAX_TURN_RESUMES;
			void this.recordTask(runtime, '', issueKey => [
				{ ...this.taskEventBase(runtime, issueKey), kind: 'report', summary: '앙상블이 꺼져 작업이 멈춤', actor: 'system' as const, durationMs: workedMs || undefined },
				...(resume ? [{ ...this.taskEventBase(runtime, issueKey), kind: 'message', summary: '앙상블이 다시 켜져 멈춘 작업을 이어서 함', actor: 'system' as const }] : []),
			], false);
			if (!resume) {
				await this.notice(runtime, 'warning', record.hidden
					? '앙상블이 꺼지며 작업이 멈췄습니다. 숨긴 세션이라 이어서 하지 않았습니다. 메시지를 보내면 이어서 합니다.'
					: `앙상블이 꺼지며 멈춘 작업을 ${open.resumes}번 이어서 했지만 끝나지 않아 더는 이어 가지 않습니다. 메시지를 보내면 이어서 합니다.`);
				this.changed(true, true);
				continue;
			}
			const text = [
				'[앙상블 다시 시작] 앙상블이 꺼지면서(앱 종료·업데이트·정전 등) 하던 작업이 중간에 멈췄습니다.',
				'대화 기록을 보고 멈춘 곳부터 이어서 끝내세요. 이미 끝낸 단계는 다시 하지 말고, 마지막에 실행하던 명령이 끝났는지 먼저 확인하세요.',
				...(lost ? ['', '받은 지시:', lost] : []),
				...(unread.length ? ['', '작업 중에 받았지만 아직 읽지 못했을 수 있는 메시지:', ...unread.map(entry => `- ${entry.text}`)] : []),
			].join('\n');
			await this.notice(runtime, 'info', '앙상블이 다시 켜져 멈춘 작업을 이어서 합니다.');
			try {
				// 바빠질 때 이어 간 횟수가 이어지도록 먼저 적어 둔다.
				record.openTurn = { startedAt: Date.now(), resumes: open.resumes + 1 };
				this.touch(runtime, '멈춘 작업 이어 하기');
				await this.deliver(runtime, text, []);
				resumed.push(record.name);
			} catch (error) {
				record.openTurn = undefined;
				await this.notice(runtime, 'error', `멈춘 작업을 이어 가지 못했습니다: ${(error as Error).message}\n메시지를 보내면 이어서 합니다.`);
			}
			this.changed(true, true);
		}
		if (resumed.length) {
			this.addReport({ kind: 'system', text: `앙상블이 꺼지며 멈춘 작업 ${resumed.length}개를 이어서 합니다: ${resumed.join(', ')}` });
		}
	}

	/** 공급자 대화가 생기기 전에 넘겨, 이어 할 때 에이전트가 모르는 지시. 넘긴 글을 적기 전 판에서 멈췄으면 마지막 지시로 본다. */
	private lostInstruction(runtime: IRuntime, entries: readonly SessionEntry[]): string | undefined {
		const record = runtime.record;
		return record.providerSessionId ? undefined
			: record.unheard ?? entries.findLast((entry): entry is IUserEntry => entry.type === 'user' && !entry.quick)?.text;
	}

	/** 항상 깨어 있게 한 세션을 깨운다. 실패는 대화에 알림으로만 남긴다. */
	private wakeQuietly(runtime: IRuntime): void {
		if (!this.runtimes.has(runtime.record.id) || runtime.record.hidden || !this.stayAwake(runtime) || runtime.record.kind === SessionKind.Codex || runtime.process?.alive || runtime.state === 'busy') {
			return;
		}
		if (this.cliUpdater.isReplacing(runtime.record.kind)) {
			// CLI 를 바꾸는 중이다. 끝난 뒤 다시 깨운다.
			void this.cliUpdater.whenIdle(runtime.record.kind).then(() => this.wakeQuietly(runtime));
			return;
		}
		try {
			this.ensureProcess(runtime);
			this.setState(runtime, 'awake');
		} catch (error) {
			void this.notice(runtime, 'error', (error as Error).message);
		}
	}

	private createRuntime(record: IStoredSession): IRuntime {
		return {
			record, process: undefined, listener: undefined, state: 'idle', errorMessage: undefined, turnStartedAt: undefined,
			entries: undefined, loading: undefined, blockEntries: new Map(), toolEntries: new Map(), pendingFolders: new Map(), pendingPermissions: new Map(),
			pendingQuestions: new Set(record.openQuestions ?? []), queued: [...(record.queued ?? [])], held: record.held ?? [], waiting: new Map(), idleTimer: undefined, lastAssistantText: '',
			restartWhenIdle: false, pendingSettings: new Set(), interrupted: false, turnFiles: new Set(), taskQueue: Promise.resolve(), toolCommands: new Map(),
		};
	}

	/**
	 * 바뀐 것을 화면에 알리고 저장한다. 보통은 잠깐 모았다가 저장하고,
	 * now 면 바로 디스크에 쓴다 (차례의 시작·끝, 줄 선 메시지, 맡은 일감처럼 꺼져도 잃으면 안 되는 것).
	 */
	private changed(save = true, now = false): void {
		this.snapshotScheduler.start();
		if (now) {
			this.saveScheduler.close();
			this.saveNow();
		} else if (save) {
			this.saveScheduler.start();
		}
	}

	private saveNow(strict = false): void {
		const state: IStoredState = {
			version: 1,
			groups: this.groups,
			sessions: [...this.runtimes.values()].map(runtime => ({
				...runtime.record,
				openQuestions: runtime.pendingQuestions.size ? [...runtime.pendingQuestions] : undefined,
				// 붙인 그림은 이미 파일로 저장해 두었으니 경로만 남긴다.
				queued: storedMessages(runtime.queued), held: storedMessages(runtime.held),
			})),
			recentFolders: this.recentFolders,
			idleCleanupMs: this.idleCleanupMs,
			sessionDefaults: this.sessionDefaults,
			contextOptimization: this.contextOptimization,
			economy: this.economy,
			usageRouting: this.usageRouting,
			folderSettings: this.folderSettings,
			reviewerNotices: this.reviewerNotices.size ? [...this.reviewerNotices] : undefined,
			cliUpdates: this.cliUpdater.toStored(),
			dutySince: this.dutySince,
		};
		try {
			this.writeStored(this.ownedPath, JSON.stringify(state, undefined, '\t'));
		} catch (error) {
			if (strict) { throw error; }
			this.options.log(`소유 세션 저장 실패: ${error}`);
		}
		this.saveSessionTasks();
	}

	/**
	 * 세션마다 지금 맡은 일감을 적는다. 같은 기록 폴더를 쓰는 다른 앙상블 창의 세션은 그대로 둔다.
	 * 세션이 일감을 놓았으면 null 로 적어, 스크립트가 끝난 옛 일감에 남기지 않게 한다.
	 */
	private saveSessionTasks(): void {
		const mine: Record<string, string | null> = {};
		for (const runtime of this.runtimes.values()) {
			mine[runtime.record.id] = runtime.record.issueKey ?? null;
		}
		const before = this.sessionTasksWritten;
		const keys = new Set([...Object.keys(before), ...Object.keys(mine)]);
		if ([...keys].every(key => before[key] === mine[key])) {
			return;
		}
		try {
			let current: Record<string, string | null> = {};
			try {
				// eslint-disable-next-line local/code-no-sync-fs -- Merging with other Ensemble instances' entries must happen in the same synchronous step as the durable write, which also runs during shutdown.
				const parsed = JSON.parse(fs.readFileSync(this.sessionTasksPath, 'utf8'));
				current = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
			} catch {
				// 아직 없다.
			}
			for (const key of Object.keys(before)) {
				if (!(key in mine)) {
					delete current[key]; // 지운 세션
				}
			}
			// eslint-disable-next-line local/code-no-sync-fs -- The durable write below is synchronous so it survives shutdown; its folder must exist first.
			fs.mkdirSync(this.options.taskDir, { recursive: true });
			writeFileDurable(this.sessionTasksPath, JSON.stringify({ ...current, ...mine }, undefined, '\t'));
			this.sessionTasksWritten = mine;
		} catch (error) {
			this.options.log(`세션별 일감 저장 실패: ${error}`);
		}
	}

	private historyPath(sessionId: string): string {
		return join(this.options.historyDir, `${sessionId}.jsonl`);
	}

	/** 대화 항목을 이력 파일에 덧붙인다. 곧바로(다음 이벤트 루프 차례에) 디스크에 닿는다. */
	private persist(runtime: IRuntime, op: 'add' | 'update', entry: SessionEntry): void {
		this.appender.append(this.historyPath(runtime.record.id), JSON.stringify({ op, entry }) + '\n');
	}

	private loadEntries(runtime: IRuntime): Promise<SessionEntry[]> {
		if (runtime.entries) {
			return Promise.resolve(runtime.entries);
		}
		runtime.loading ??= (async () => {
			const entries: SessionEntry[] = [];
			const index = new Map<string, number>();
			try {
				// 아직 쓰지 않은 줄을 먼저 쓴 뒤 읽는다.
				this.appender.flush(this.historyPath(runtime.record.id));
				const raw = await fs.promises.readFile(this.historyPath(runtime.record.id), 'utf8');
				for (const line of raw.split('\n')) {
					if (!line.trim()) {
						continue;
					}
					try {
						const record = JSON.parse(line) as { op: string; entry: SessionEntry };
						const position = index.get(record.entry.id);
						if (position === undefined) {
							index.set(record.entry.id, entries.length);
							entries.push(record.entry);
						} else {
							entries[position] = record.entry;
						}
					} catch {
						// 깨진 줄은 건너뛴다.
					}
				}
			} catch {
				// 이력이 아직 없다.
			}
			// 지난 실행에서 끝나지 못한 항목은 끝난 것으로 표시한다.
			const open = new Set<string>();
			for (let i = 0; i < entries.length; i++) {
				const entry = entries[i];
				if (entry.type === 'tool' && entry.status === 'running') {
					entries[i] = { ...entry, status: 'error', output: entry.output ?? '실행이 끝나기 전에 세션이 종료되었습니다.' };
				} else if (entry.type === 'question' && entry.questionKind === 'permission' && entry.answer === undefined && !runtime.pendingPermissions.has(entry.id)) {
					entries[i] = { ...entry, answer: '(세션이 종료되어 응답하지 못했습니다)', answeredAt: entry.ts };
				} else if (entry.type === 'question' && entry.answer === undefined && !runtime.pendingPermissions.has(entry.id)) {
					runtime.pendingQuestions.add(entry.id);
					open.add(entry.id);
				}
			}
			// 저장해 둔 질문 ID 가운데 이미 답했거나 없어진 것은 지운다.
			for (const id of runtime.record.openQuestions ?? []) {
				if (!open.has(id)) {
					runtime.pendingQuestions.delete(id);
				}
			}
			runtime.entries = entries;
			runtime.loading = undefined;
			return entries;
		})();
		return runtime.loading;
	}

	// ---- 조회 ----

	private toSession(runtime: IRuntime): ISessionHubSession {
		const record = runtime.record;
		return {
			id: record.id, kind: record.kind, name: record.name, cwd: record.cwd, mainFolder: record.mainFolder, groupId: record.groupId, order: record.order,
			model: record.model, modelInUse: modelDisplayName(record.liveModel), effort: record.effort, permissionMode: record.permissionMode, autoCompact: record.autoCompact, issueKey: record.issueKey,
			providerSessionId: record.providerSessionId, state: this.sessionState(runtime), keepAwake: record.keepAwake, hidden: record.hidden,
			createdAt: record.createdAt, lastActivityAt: record.lastActivityAt, lastActivity: record.lastActivity, usage: record.usage,
			pendingQuestions: runtime.pendingPermissions.size + runtime.pendingQuestions.size,
			pendingSettings: runtime.pendingSettings.size ? [...runtime.pendingSettings] : undefined,
			errorMessage: runtime.errorMessage, turnStartedAt: runtime.turnStartedAt, work: record.work,
			baseName: record.baseName && record.baseName !== record.name ? record.baseName : undefined,
			helperOf: record.helperOf, helperTask: record.helperTask, origin: record.origin,
			stalled: this.isStalled(runtime) || undefined,
			askedByUser: record.askedByUser,
			limitResumeAt: record.limitStop ? this.limitResumeAt(record.limitStop) : undefined,
			reviewer: record.reviewer ? { role: record.reviewer.role, scope: record.reviewer.scope, since: record.reviewer.since } : undefined,
			workingFor: this.workingFor(record), cleanup: this.cleaning(record) || undefined,
			queuedHelpers: record.helperQueue?.length ? record.helperQueue.map(task => task.title) : undefined,
		};
	}

	/** 일감을 맡지 않는 리뷰어와 그 도우미가 지금 돕고 있는 일감. */
	private workingFor(record: IStoredSession): string | undefined {
		return record.issueKey ? undefined : record.forTask ?? record.instructedBy?.issueKey;
	}

	/** 한도로 멈춘 세션을 이어서 할 때. */
	private limitResumeAt(stop: { readonly at: number; readonly resetsAt?: number }): number {
		return (stop.resetsAt ?? stop.at + LIMIT_UNKNOWN_WAIT_MS) + (this.options.limitGraceMs ?? 60_000);
	}

	/**
	 * 끝나지 않은 일감을 든 채 멈춘 세션인지. 한도로 멈췄거나, 지난 차례가 오류로 끝나지 못했는데 그 일감이 아직 끝나지 않았다.
	 * 사용자가 멈춘 세션, 답을 기다리는 세션, 도우미 일을 마친 세션은 깨우지 않는다.
	 */
	private isStalled(runtime: IRuntime): boolean {
		const record = runtime.record;
		// 검토를 기다리는 일감은 멈춘 것이 아니지만, 검토 피드백을 고치다 멈춘 것은 이어서 해야 한다.
		if ((this.inReview(runtime) && !this.fixesFeedback(runtime)) || record.hidden || runtime.resuming || runtime.state === 'busy' || runtime.pendingPermissions.size || runtime.pendingQuestions.size) {
			return false;
		}
		// 차례가 오류로 끝나면 줄 선 메시지도 멈춘다. 그 밖의 줄은 곧 넘어간다.
		return (!!record.limitStop && !this.finishedWork(runtime)) || (runtime.queued.length ? !!record.turnFailed && !runtime.endingTurn : this.failedOpenTask(runtime));
	}

	/** 지난 차례가 오류로 끝나지 못했고 그 일감이 아직 끝나지 않았다. */
	private failedOpenTask(runtime: IRuntime): boolean {
		const record = runtime.record;
		// 이 기록이 생기기 전에 멈춘 세션은 마지막 보고가 실패였는지로 본다.
		const failed = record.turnFailed ?? (record.work?.reportOk === false && record.work.report !== '중단했습니다.');
		if (!failed || record.helperDone || !record.issueKey) {
			return false;
		}
		const status = this.journal.statusOf(record.issueKey);
		return status !== undefined && status !== 'done';
	}

	private liveProcesses(): number {
		let count = 0;
		for (const runtime of this.runtimes.values()) {
			if (runtime.process?.alive) {
				count++;
			}
		}
		return count;
	}

	private busStatus(): ISessionHubBusStatus {
		return { running: !!this.bus?.connected, stateDir: this.options.busStateDir, error: this.busError, externalSessions: this.externalSessions };
	}

	private snapshot(): ISessionHubSnapshot {
		const sessions = [...this.runtimes.values()].map(runtime => this.toSession(runtime))
			.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
		return {
			sessions,
			groups: [...this.groups].sort((a, b) => a.order - b.order),
			liveProcesses: this.liveProcesses(),
			maxLiveProcesses: MAX_LIVE_PROCESSES,
			bus: this.busStatus(),
			idleCleanupMs: this.idleCleanupMs,
			sessionDefaults: this.sessionDefaults,
			contextOptimization: this.contextOptimization,
			economy: this.economy,
			usageRouting: this.usageRouting,
			folderSettings: this.folderSettings,
			cliUpdates: this.cliUpdater.states(),
			modelKeys: { [SessionKind.Claude]: this.claudeModels.key, [SessionKind.Codex]: this.codexModels.key },
		};
	}

	private runtime(sessionId: string): IRuntime {
		const runtime = this.runtimes.get(sessionId);
		if (!runtime) {
			throw new Error('세션을 찾지 못했습니다. 이미 삭제되었을 수 있습니다.');
		}
		return runtime;
	}

	async getSnapshot(): Promise<ISessionHubSnapshot> {
		await this.ready;
		return this.snapshot();
	}

	async readModelFile(path: string): Promise<ArrayBuffer> {
		const allowed = (p: string) => typeof p === 'string' && isAutoReadablePath(p, isWindows)
			&& !p.slice(2).includes(':') && /\.(glb|obj|fbx)$/i.test(p) && !looksSecret(p);
		if (!allowed(path)) throw new Error('열 수 없는 모델 경로입니다.');
		const resolved = await fs.promises.realpath(path);
		if (!allowed(resolved)) throw new Error('열 수 없는 모델 경로입니다.');
		const file = await fs.promises.open(resolved, 'r');
		try {
			const stat = await file.stat();
			if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) {
				throw new Error('비어 있거나 64 MiB를 넘는 모델입니다.');
			}
			const bytes = new Uint8Array(stat.size);
			for (let offset = 0; offset < bytes.length;) {
				const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
				if (!bytesRead) throw new Error('모델이 변경되었습니다. 다시 열어 주세요.');
				offset += bytesRead;
			}
			return bytes.buffer;
		} finally {
			await file.close();
		}
	}

	async getHistory(sessionId: string): Promise<SessionEntry[]> {
		await this.ready;
		return [...await this.loadEntries(this.runtime(sessionId))];
	}

	async searchConversations(query: string, scope: IConversationScope): Promise<IConversationSearch> {
		await this.ready;
		const words = searchWords(query);
		if (!words.length) {
			return { hits: [], total: 0 };
		}
		const { issueKey } = scope;
		const spans = issueKey ? await this.journal.getTalkSpans(issueKey) : new Map([[this.runtime(scope.sessionId ?? '').record.id, [{ from: -Infinity, to: Infinity }]]]);
		const open = (id: string) => { const runtime = this.runtimes.get(id); return !!runtime && !runtime.record.hidden; };
		const nameOf = (id: string) => {
			const record = this.runtimes.get(id)?.record;
			return (record && (!issueKey || record.issueKey === issueKey) ? record.name : this.journal.sessionNameOf(id, issueKey) ?? record?.name) ?? '닫힌 세션';
		};
		const found = new Map<string, IConversationHit>();
		// 합쳐진 도우미 대화는 본 세션과 도우미의 기록에 똑같이 남아 있다. 열 수 있는 세션부터 보고, 같은 글은 한 번만 싣는다.
		const ids = [...spans.keys()].filter(id => /^[\w-]+$/.test(id)).sort((a, b) => Number(open(b)) - Number(open(a)));
		for (const sessionId of ids) {
			const path = this.historyPath(sessionId);
			this.appender.flush(path);
			const entries = await searchHistory(path, words).catch(error => {
				this.options.log(`대화 기록 검색 실패 (${sessionId}): ${error}`);
				return [];
			});
			for (const entry of entries) {
				const origin = entryOrigin(sessionId, entry.id);
				const key = `${origin.sessionId} ${origin.entryId}`;
				// 줄 세웠던 지시는 넘긴 때로 가른다. 보낸 때는 앞 일감을 하던 중이다.
				const at = entry.type === 'user' ? entry.readAt ?? entry.ts : entry.ts;
				// 합쳐진 글은 본 세션이 그새 다른 일감으로 옮겼어도 도우미가 맡은 일감의 것이다.
				const within = issueKey && origin.sessionId !== sessionId ? spans.has(origin.sessionId)
					: spans.get(sessionId)!.some(span => at > span.from && at <= span.to);
				if (!within || found.has(key)) {
					continue;
				}
				const text = entryText(entry) ?? '';
				const from = entry.type === 'user' ? entry.from?.name : undefined;
				found.set(key, {
					sessionId, entryId: entry.id, ts: entry.ts, name: nameOf(origin.sessionId), from,
					by: entry.type === 'assistant' ? 'agent' : entry.type === 'question' ? 'question' : from ? 'session' : 'user',
					excerpt: excerptAround(text, words), text: open(sessionId) ? undefined : text.slice(0, REPORT_BODY_CHARS),
				});
			}
		}
		const hits = [...found.values()].sort((a, b) => b.ts - a.ts);
		return { hits: hits.slice(0, MAX_SEARCH_HITS), total: hits.length };
	}

	async getRecentFolders(): Promise<string[]> {
		await this.ready;
		return this.recentFolders.slice(0, 3);
	}

	async getProviderOptions(kind: SessionKind): Promise<IProviderOptions> {
		const options = await this.providerOptions(kind);
		const saved = this.sessionDefaults[kind];
		if (!saved) { return options; }
		const valid = this.supportedSettings(options, saved);
		const allowed = options.modelEfforts?.[valid.model || options.fallbackModel?.id || ''];
		return {
			...options, defaultModel: valid.model,
			defaultEffort: valid.effort && allowed && !allowed.includes(valid.effort) ? undefined : valid.effort,
			defaultPermissionMode: valid.permissionMode ?? options.defaultPermissionMode,
		};
	}

	private async providerOptions(kind: SessionKind): Promise<IProviderOptions> {
		const label = KIND_LABELS[kind] ?? kind;
		if (kind === SessionKind.Codex) {
			const available = !!await resolveCommand('codex');
			const catalog = await this.codexModels.ensure();
			const fallback = catalog ? defaultCodexModel(catalog) : undefined;
			const efforts = catalog ? codexEffortChoices(catalog) : [];
			return {
				kind, label, available,
				unavailableReason: available ? undefined : 'Codex CLI(codex)를 찾지 못했습니다. 설치하고 본인 계정으로 로그인한 뒤 다시 여세요.',
				models: catalog ? codexModelChoices(catalog) : [], defaultModel: undefined,
				fallbackModel: fallback ? { id: fallback.id, label: fallback.label } : undefined,
				modelNotice: catalog ? codexModelNotice(catalog) : undefined,
				modelEfforts: catalog ? Object.fromEntries(catalog.models.filter(model => model.efforts.length).map(model => [model.id, model.efforts])) : undefined,
				efforts: efforts.length ? efforts : CODEX_EFFORTS, defaultEffort: undefined,
				permissionModes: CODEX_PERMISSIONS, defaultPermissionMode: 'ask', slashCommands: [],
			};
		}
		const available = !!await resolveCommand('claude');
		const catalog = await this.claudeModels.ensure(false, CLAUDE_MODELS_WAIT_MS);
		const unavailableReason = available ? undefined : 'Claude CLI(claude)를 찾지 못했습니다. 설치하고 본인 계정으로 로그인한 뒤 다시 여세요.';
		// Claude 의 기본 모델은 CLI 설정이 정해 미리 알 수 없다. 모델을 고르지 않은 세션이 가장 최근에 알려 준 모델로 보인다 (짐작).
		// 기본 모델은 폴더별 .claude/settings.json 이나 사용자 settings.json 의 model 로 달라질 수 있어, 다른 폴더의 새 세션에는 틀릴 수 있다.
		// 세션마다의 실제 모델은 그 세션의 modelInUse 가 정확하다.
		const { sample, id: fallbackId } = this.claudeFallback();
		return {
			kind, label, available, unavailableReason,
			models: claudeModelChoices(catalog), defaultModel: undefined, efforts: claudeEffortChoices(catalog), defaultEffort: undefined,
			modelEfforts: claudeModelEfforts(catalog),
			fallbackModel: sample && fallbackId ? { id: fallbackId, label: modelDisplayName(sample)! } : undefined,
			permissionModes: CLAUDE_PERMISSIONS, defaultPermissionMode: 'manual',
			slashCommands: this.slashCommands.get(kind) ?? this.slashCommands.get(SessionKind.Claude) ?? [],
		};
	}

	// ---- 대화 기록 조작 ----

	private newEntryId(): string {
		return `e-${Date.now().toString(36)}-${(this.entryCounter++).toString(36)}`;
	}

	private async addEntry(runtime: IRuntime, entry: SessionEntry, persist = true): Promise<void> {
		const entries = await this.loadEntries(runtime);
		entries.push(entry);
		if (persist) {
			this.persist(runtime, 'add', entry);
		}
		this.entrySignal.send({ sessionId: runtime.record.id, kind: 'add', entry });
	}

	/**
	 * 글·도구의 시작 항목을 더한다. 기록을 이미 읽었으면 기다리지 않고 바로 더한다:
	 * Codex 는 시작과 끝을 한꺼번에 보내는데, 시작을 더하기 전에 끝이 먼저 처리되면 빈 답·끝나지 않는 도구가 남는다.
	 */
	private addStreamEntry(runtime: IRuntime, entry: SessionEntry, persist: boolean): Promise<void> {
		if (!runtime.entries) {
			return this.addEntry(runtime, entry, persist);
		}
		runtime.entries.push(entry);
		if (persist) {
			this.persist(runtime, 'add', entry);
		}
		this.entrySignal.send({ sessionId: runtime.record.id, kind: 'add', entry });
		return Promise.resolve();
	}

	private updateEntry(runtime: IRuntime, entryId: string, update: (entry: SessionEntry) => SessionEntry, persist: 'add' | 'update' | false): SessionEntry | undefined {
		const entries = runtime.entries;
		if (!entries) {
			return undefined;
		}
		for (let i = entries.length - 1; i >= 0; i--) {
			if (entries[i].id === entryId) {
				const next = update(entries[i]);
				entries[i] = next;
				if (persist) {
					this.persist(runtime, persist, next);
				}
				this.entrySignal.send({ sessionId: runtime.record.id, kind: 'update', entry: next });
				return next;
			}
		}
		return undefined;
	}

	private notice(runtime: IRuntime, level: 'info' | 'warning' | 'error', text: string): Promise<void> {
		return this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'notice', level, text });
	}

	private touch(runtime: IRuntime, activity?: string): void {
		runtime.record.lastActivityAt = Date.now();
		if (activity !== undefined) {
			runtime.record.lastActivity = activity;
		}
	}

	// ---- 지금 하는 일 ----

	private setWork(runtime: IRuntime, patch: Partial<ISessionWork>): void {
		runtime.record.work = { ...runtime.record.work, ...patch };
		this.changed();
	}

	/**
	 * 새 지시를 받았다. 지난 작업의 단계·말·보고는 지운다. 지난 보고는 보고 모음에 남아 있다.
	 * peer: 다른 세션의 글이다. «아직» 이라는 답만 되풀이해 받아도 부르기가 끝없이 이어지지 않게, 이어서 하라고 부른 총 횟수는 남긴다.
	 */
	private newInstruction(runtime: IRuntime, instruction: string, peer = false): void {
		const { nudge } = runtime.record;
		runtime.record.work = { instruction, instructionAt: Date.now() };
		runtime.record.instructedBy = undefined;
		runtime.record.evidenceAsked = undefined;
		runtime.record.nudge = peer && nudge ? { ...nudge, count: 0, waiting: undefined, told: undefined } : undefined;
		this.changed();
	}

	/** 지금 하는 일을 알리는 도구(work_status, TodoWrite)를 부르면 작업 기록에 옮긴다. */
	private trackWork(runtime: IRuntime, toolName: string, input: unknown): void {
		if (isWorkStatusTool(toolName)) {
			const status = parseWorkStatus(input);
			if (status) {
				this.noteWork(runtime, status.task, status.steps, status.alias);
				this.setWork(runtime, { task: status.task, steps: status.steps, taskAt: Date.now() });
			}
		} else if (/(?:^|__|\.)session_send$/.test(toolName)) {
			// 다른 세션에 요청·질문을 보냈다. 답이 오기 전에 쉬어도 일감을 끝내지 않는다 (finishIdleTasks).
			// 받은 글에 대한 답장(reply_to)이나 이번 지시를 보낸 세션에 보내는 결과는 기다림이 아니다.
			const message = (input ?? {}) as { to?: unknown; message?: unknown; reply_to?: unknown };
			this.noteAsked(runtime, String(message.to ?? ''));
			const by = runtime.record.instructedBy;
			const reply = !!message.reply_to || (!!by && (message.to === by.id || message.to === by.name));
			// 리뷰어에게 보내는 재검토 요청은 답장 모양이어도 답을 기다린다.
			const review = [...this.runtimes.values()].some(other => other.record.reviewer && (other.record.id === message.to || other.record.name === message.to))
				&& (!reply || asksReview(String(message.message ?? '')));
			if (!reply || review) {
				runtime.record.awaitingPeerAt = Date.now();
				runtime.record.awaitingReview = review || undefined;
			}
		} else if (toolName === 'TodoWrite') {
			const todos = parseTodoWrite(input);
			if (todos) {
				// 할 일 목록의 작업 이름은 진행 중인 항목이라 단계마다 바뀐다. 처음 세울 때만 일의 시작으로 본다.
				this.noteWork(runtime, undefined, todos.steps);
				this.setWork(runtime, { task: todos.task, steps: todos.steps, taskAt: Date.now() });
			}
		}
	}

	/** 다른 세션에 말을 걸 때 하던 일감을 적는다. 세션 이름은 바뀌므로 ID 로 바꿔 둔다. */
	private noteAsked(runtime: IRuntime, to: string): void {
		const peer = [...this.runtimes.values()].find(other => other.record.name === to)?.record.id ?? to;
		// 일감을 만드는 중일 수 있어 그 뒤에 적는다.
		void runtime.taskQueue.then(() => {
			const { issueKey, asked = [] } = runtime.record;
			if (issueKey && peer) {
				runtime.record.asked = [...asked.filter(item => item.to !== peer || item.issueKey !== issueKey), { to: peer, issueKey }].slice(-MAX_KEPT_CONVERSATIONS);
				this.changed();
			}
		});
	}

	/**
	 * 다른 세션의 글이 어느 일감에서 물은 것의 답인지. 그 일감을 떠났으면(leftOpen) 돌아가서 받는다.
	 * 그 세션에 말을 걸 때(도우미면 맡길 때) 하던 일감이고, 글에 적힌 것이 있으면 그 일감이다. 그 일감이 검토·완료로 갔으면 지금 대화로 받는다.
	 * 물어본 세션이 도우미에게 시켜 그 도우미가 답하기도 한다 (리뷰어의 [리뷰] 세션).
	 */
	private askedTask(runtime: IRuntime, from: { readonly id: string; readonly name: string }, sender: IStoredSession | undefined, text: string): string | undefined {
		const keys = sender?.helperOf === runtime.record.id ? [sender.issueKey]
			: (runtime.record.asked ?? []).filter(item => [from.id, from.name, sender?.helperOf].includes(item.to)).map(item => item.issueKey);
		const key = mentionedTaskKeys(text).find(candidate => keys.includes(candidate)) ?? keys.at(-1);
		return key;
	}

	/** 다른 일감을 하러 떠났지만 아직 진행 중이고 그때의 대화가 남아 있다. */
	private leftOpen(runtime: IRuntime, key: string | undefined): key is string {
		const { conversationKey, conversations } = runtime.record;
		const status = key && this.journal.statusOf(key);
		return !!key && key !== conversationKey && !!conversations?.[key] && !!status && status !== 'done' && !this.reviewing(key);
	}

	/** 떠난 일감과 그때의 대화로 돌아간다. 대화가 지워졌으면 지금 대화에 그대로 있는다. why: 대화에 알릴 까닭 («…을 받으려고»). */
	private async returnTo(runtime: IRuntime, key: string, why: string): Promise<void> {
		const saved = await this.savedConversation(runtime, key);
		if (saved && runtime.state !== 'busy' && !this.inReview(runtime) && this.leftOpen(runtime, key)) {
			this.adoptTask(runtime, key);
			this.openConversation(runtime, saved, why);
		}
	}

	// ---- AI일감 기록 (규칙: common/taskFlow.ts) ----

	/**
	 * 세션의 일감에 사건을 차례대로 남긴다. 일감이 없으면 먼저 일감을 만든다 (탄생). create 가 false 면 만들지 않고 건너뛴다.
	 * 앞서 맡긴 탄생이 아직 끝나지 않았어도 차례를 지키므로 그 일감에 남는다. 돌려주는 약속은 사건을 다 남겼을 때 풀린다.
	 * alias: 에이전트가 정한 일감 이름. 없으면 title 로 짓는다.
	 */
	private recordTask(runtime: IRuntime, title: string, make: (issueKey: string) => readonly TaskEventInit[] | Promise<readonly TaskEventInit[]>, create = true, alias?: string): Promise<void> {
		runtime.taskQueue = runtime.taskQueue.then(async () => {
			if (runtime.record.reviewer) { return; }
			const before = runtime.record.issueKey;
			const issueKey = create ? await this.ensureTask(runtime, title, alias) : before;
			if (issueKey) {
				for (const event of await make(issueKey)) {
					await this.journal.append(event);
				}
				if (!before) { await this.startFresh(runtime, issueKey); }
			}
		}).catch(error => this.options.log(`일감 기록 실패: ${error}`));
		return runtime.taskQueue;
	}

	/**
	 * 일감 없이 나누던 대화에서 일감이 생겼다. 앞 대화를 비우고 받은 지시로 빈 대화에서 다시 시작한다.
	 * 이미 파일을 고쳤거나 도우미를 부른 차례는 되풀이할 수 없으므로 그대로 이어 간다.
	 */
	private async startFresh(runtime: IRuntime, issueKey: string): Promise<void> {
		const record = runtime.record;
		const input = runtime.turnInput;
		if (!input?.carried || input.changed || runtime.state !== 'busy' || runtime.endingTurn || runtime.interrupted || record.issueKey !== issueKey
			|| runtime.pendingPermissions.size || runtime.pendingQuestions.size || stepProgress(record.work?.steps) === 100) {
			return;
		}
		input.carried = false;
		const entries = await this.loadEntries(runtime);
		const begin = entries.findIndex(entry => entry.ts >= input.at);
		const split = begin < 0 ? entries.length : begin;
		if (!entries.slice(0, split).some(entry => entry.type === 'user')) {
			return; // 앞서 나눈 대화가 없다.
		}
		const tools = entries.slice(split).filter((entry): entry is IToolEntry => entry.type === 'tool' && !isWorkStatusTool(entry.name) && entry.name !== 'TodoWrite');
		const text = freshStartText({
			label: this.taskLabel(issueKey), instruction: input.text, steps: runtime.record.work?.steps ?? [],
			talk: earlierTalk(entries.slice(0, split), input.text), tools: tools.slice(-20).map(tool => oneLine(tool.title, 160)),
		});
		// 앞 대화에서 열어 둔 글과 도구는 여기서 닫는다. 그 프로세스의 뒤늦은 사건은 듣지 않는다.
		for (const entryId of runtime.blockEntries.values()) {
			this.updateEntry(runtime, entryId, entry => ({ ...entry, streaming: false } as SessionEntry), 'add');
		}
		for (const entryId of runtime.toolEntries.values()) {
			this.updateEntry(runtime, entryId, entry => ({ ...(entry as IToolEntry), status: 'done' }), 'update');
		}
		runtime.blockEntries.clear();
		runtime.toolEntries.clear();
		runtime.toolCommands.clear();
		runtime.pendingFolders.clear();
		runtime.lastAssistantText = '';
		if (!runtime.queued.length) { this.clearWaiting(runtime); } // 줄 선 말은 아직 읽지 않았다.
		runtime.listener?.();
		runtime.listener = undefined;
		// 하는 중에 받은 말을 이어서 읽거나 돌던 명령을 마저 하지 않게 바로 끈다 (그 말은 새 대화에 함께 넘긴다).
		runtime.process?.dispose();
		this.openConversation(runtime, {});
		record.unheard = text;
		try {
			this.sendInPlace(runtime, text, input.attachments, '새 대화로 시작');
		} catch (error) {
			// 에이전트를 띄우지 못했다. 일하는 중으로 남기지 않는다. 받은 지시(unheard)는 다음 말이나 «멈춘 일 깨우기» 와 함께 넘어간다.
			record.turnFailed = true;
			this.setState(runtime, 'error', (error as Error).message);
			await this.notice(runtime, 'error', `새 대화를 시작하지 못했습니다: ${(error as Error).message}\n메시지를 보내면 받은 지시부터 이어서 합니다.`);
		}
	}

	/** 줄이나 검토 상태와 상관없이 지금 이 세션에 바로 넘겨 차례를 연다. */
	private sendInPlace(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], activity: string): void {
		const process = this.ensureProcess(runtime);
		this.setState(runtime, 'busy');
		this.touch(runtime, activity);
		process.send(this.turnText(runtime, text), attachments);
		this.changed(true, true);
	}

	/** 일감 사건을 남기되 끝나기를 기다리지 않는다. 디스크에 쓰지 못하면 기록에만 남긴다. */
	private appendTaskEvent(event: TaskEventInit): void {
		this.journal.append(event).catch(error => this.options.log(`일감 기록 실패: ${error}`));
	}

	/**
	 * 차례를 마친 보고를 그 차례에 일한 시간과 함께 일감에 남긴다. 앙상블이 지은 일감(AI-번호)은 에이전트가 알린 단계를
	 * 모두 끝냈으면 검토로 옮기고, 검토 사건에 총 작업 시간과 참여한 에이전트 수가 남는다. 도우미의 보고는 맡긴 세션의 일감을 끝내지 않는다.
	 * 보고 사건의 근거(evidence)에는 보고 흐름의 보고 ID 를 남겨, 일감 화면이 그 보고(전문·딸린 파일)를 보고서로 연다 (common/taskReport).
	 */
	private noteReport(runtime: IRuntime, text: string, durationMs: number | undefined, reportId: string, finishing: boolean): void {
		const progress = stepProgress(this.openSteps(runtime));
		void this.recordTask(runtime, oneLine(text, 60), issueKey => [
			{ ...this.taskEventBase(runtime, issueKey), kind: 'report', summary: oneLine(text), progress, actor: 'agent', durationMs, evidence: reportId },
		], false);
		if (finishing) {
			this.closeTask(runtime);
		}
	}

	/** 이번 지시 뒤에 에이전트가 알린 단계. 알린 적이 없으면 undefined. */
	private openSteps(runtime: IRuntime): readonly IWorkStep[] | undefined {
		const work = runtime.record.work;
		return work && (work.taskAt ?? -1) >= (work.instructionAt ?? 0) ? work.steps : undefined;
	}

	/** 담당 세션이 맡긴 도우미가 아직 일하거나, 그 결과를 아직 받지 못했다. */
	private awaitsHelpers(runtime: IRuntime): boolean {
		const record = runtime.record;
		return this.helpersWorking(record.id, record.issueKey)
			|| runtime.queued.some(item => item.helperId && item.helperId !== record.sendingHelperId && !this.leftOpen(runtime, item.homeKey));
	}

	/** 이번 지시 뒤에 다른 세션에 보내고 아직 답을 받지 못했다. */
	private awaitsPeer(runtime: IRuntime): boolean {
		const record = runtime.record;
		return !!record.awaitingPeerAt && record.awaitingPeerAt >= (record.work?.instructionAt ?? 0);
	}

	/** 이 차례의 보고로 일감이 끝난다: 알린 단계를 모두 끝냈거나 피드백을 고쳤고, 기다리는 도우미가 없다. */
	private finishesTask(runtime: IRuntime): boolean {
		const record = runtime.record;
		const progress = stepProgress(this.openSteps(runtime));
		const fixing = !!record.issueKey && this.journal.fixingFeedback(record.issueKey);
		return !(fixing && runtime.queued.some(item => item.feedbackKey === record.issueKey))
			&& (progress === 100 || (fixing && progress === undefined)) && !record.helperOf && !this.awaitsHelpers(runtime)
			&& !(record.awaitingReview && this.awaitsPeer(runtime));
	}

	/** 담당 세션이 보고를 마친 일감을 검토로 옮긴다. 앞서 남긴 사건 뒤에 세어 이 차례의 시간까지 넣는다. */
	private closeTask(runtime: IRuntime): void {
		const key = runtime.record.issueKey;
		const fixing = !!key && this.journal.fixingFeedback(key);
		void this.recordTask(runtime, '', async issueKey => (fixing || isLocalTaskKey(issueKey)) && this.journal.statusOf(issueKey) === 'doing'
			? [{ ...this.taskEventBase(runtime, issueKey), kind: 'status', summary: fixing ? '피드백 수정 결과를 보고함' : '알린 단계를 모두 끝내고 보고함', status: 'review', progress: 100, actor: 'system', ...await this.taskTotals(issueKey) }]
			: [], false);
	}

	/**
	 * 사용자에게 알리지 않고 기록만 할 차례의 글인가 (규칙: common/taskDuty).
	 * 도우미·리뷰어의 글과, 담당 세션이 일감을 끝내지 않고 (도우미나 다른 세션의 답을 기다리며, 단계가 남은 채) 마친 차례의 글이다.
	 */
	private quietTurn(runtime: IRuntime): boolean {
		const record = runtime.record;
		if (this.isHelper(runtime) || record.reviewer) {
			return !record.askedByUser;
		}
		if (this.finishesTask(runtime) || (record.issueKey && this.journal.statusOf(record.issueKey) === 'review')) {
			return false;
		}
		// 사용자의 말에 단계를 알리지 않고 답한 차례는 시킨 일의 중간 글이 아니라 물은 것의 답이다. 도우미가 일하는 중이어도 알린다.
		if (record.askedByUser && !this.openSteps(runtime)) {
			return false;
		}
		// 이 책임을 모르던 버전에서 받은 지시는 이어 하라고 부르지 않으므로 (dutySince) 단계가 남았어도 알린다.
		const left = (stepProgress(this.openSteps(runtime)) ?? 100) < 100 && (record.work?.instructionAt ?? 0) >= this.dutySince;
		// 다른 세션의 답을 기다리는 글은 나중에 완료 보고로 알릴 길이 있을 때만 남겨 둔다. 일감이 없거나 앙상블이 검토로 옮기지 않는 일감(Jira)이면 지금 알린다.
		return this.awaitsHelpers(runtime) || (this.awaitsPeer(runtime) && !!record.issueKey && isLocalTaskKey(record.issueKey)) || left;
	}

	/** 이 일감을 가장 나중에 지시받은 담당인가. 인계했거나 여럿이 함께 들고 있으면 앞 담당은 부르지 않고, 그 마지막 글도 완료 보고로 알리지 않는다. */
	private isCurrentOwner(runtime: IRuntime): boolean {
		const at = (other: IRuntime) => other.record.work?.instructionAt ?? 0;
		return ![...this.runtimes.values()].some(other => other !== runtime && other.record.issueKey === runtime.record.issueKey
			&& !this.isHelper(other) && !other.record.reviewer && !other.record.hidden && at(other) > at(runtime));
	}

	/** 일감이 검토로 넘어갔다. 담당이 알리지 않고 둔 마지막 글이 있으면 그것이 완료 보고다. */
	private publishFinished(): void {
		for (const runtime of this.runtimes.values()) {
			const { id, issueKey, reviewer } = runtime.record;
			// 하는 중이면 그 차례를 마치는 글이 완료 보고가 된다.
			if (!issueKey || reviewer || runtime.state === 'busy' || this.isHelper(runtime) || this.journal.statusOf(issueKey) !== 'review' || !this.isCurrentOwner(runtime)) { continue; }
			const index = this.reports.findLastIndex(report => report.sessionId === id && report.issueKey === issueKey && report.kind === 'done' && !report.byHelper);
			const last = this.reports[index];
			if (!last?.quiet) { continue; }
			// 같은 보고를 완료 보고로 바꾼다. 그사이 온 기록 뒤로 옮기고 알리는 때를 적는다.
			this.reports.splice(index, 1);
			const { quiet: _quiet, ...report } = last;
			this.reports.push({ ...report, ts: Date.now() });
			if (runtime.record.work?.reportId === last.id) { this.setWork(runtime, { reportQuiet: undefined }); }
			this.reportsScheduler.start();
			this.reportSignal.send(publicReport(this.reports.at(-1)!));
		}
	}

	/**
	 * 보고를 마치고 오래 쉬는 세션의 일감(AI-번호)을 검토로 보낸다. 단계를 알리지 않은 세션은 보고 때 끝낼 근거가 없어서,
	 * 일은 끝났는데 일감이 계속 "진행 중"으로 멈춰 보였다. 알린 단계가 남아 있으면(도우미·리뷰를 기다리는 중 등) 끝내지 않는다.
	 * 사용자가 완료로 옮겨야 다음 지시를 받는다. 검토로 보낸 일감 키를 돌려준다.
	 */
	async finishIdleTasks(now = Date.now()): Promise<string[]> {
		const idleMs = this.options.taskIdleFinishMs ?? 30 * 60_000;
		if (!idleMs) {
			return [];
		}
		await this.ready;
		await this.journal.ensureLoaded();
		const runtimes = [...this.runtimes.values()];
		const finished: string[] = [];
		const ready = (runtime: IRuntime): boolean => {
			const record = runtime.record;
			const issueKey = record.issueKey;
			if (!issueKey || !isLocalTaskKey(issueKey) || record.helperOf || record.hidden || record.openTurn || record.limitStop || record.turnFailed) {
				return false;
			}
			if (this.journal.statusOf(issueKey) !== 'doing' || finished.includes(issueKey) || record.work?.reportOk !== true || this.helpersWorking(record.id)) {
				return false;
			}
			const quietSince = this.teamIdleSince(runtime);
			if (quietSince === undefined || now - quietSince < idleMs) {
				return false;
			}
			// 이번 지시 뒤에 다른 세션에 보내고 아직 답을 받지 못했다 (리뷰 등을 기다리는 중). 오래(문턱의 4배) 답이 없으면 기다림을 접는다
			if (this.awaitsPeer(runtime) && now - record.awaitingPeerAt! < idleMs * 4) {
				return false;
			}
			const progress = stepProgress(this.openSteps(runtime));
			return progress === undefined || progress >= 100;
		};
		for (const runtime of runtimes) {
			if (!ready(runtime)) {
				continue;
			}
			const issueKey = runtime.record.issueKey!;
			const totals = await this.taskTotals(issueKey);
			// 총합을 세는 사이에 새 지시·활동이 왔을 수 있으니 기록 직전에 다시 본다
			if (!ready(runtime) || runtime.record.issueKey !== issueKey) {
				continue;
			}
			finished.push(issueKey);
			const minutes = Math.round(idleMs / 60_000);
			await this.journal.append({ ...this.taskEventBase(runtime, issueKey), kind: 'status', summary: `보고를 마치고 ${minutes}분 동안 다음 지시가 없어 검토로 옮김`, status: 'review', progress: 100, actor: 'system', ...totals });
		}
		if (finished.length) {
			this.changed();
		}
		return finished;
	}

	/**
	 * 이 일감에서 함께 일하는 세션(같은 일감의 세션과 도우미)이 모두 쉬기 시작한 때. 아직 일하거나 답을 기다리는 세션이 있으면 undefined.
	 * 함께 일한 세션이 방금 보고했으면 아직 쉬는 게 아니므로 가장 최근 활동으로 잰다.
	 */
	private teamIdleSince(runtime: IRuntime): number | undefined {
		const { id, issueKey } = runtime.record;
		const members = [...this.runtimes.values()].filter(other => other === runtime || other.record.issueKey === issueKey || other.record.helperOf === id);
		return members.some(member => member.state === 'busy' || member.pendingQuestions.size > 0 || member.pendingPermissions.size > 0 || member.queued.length > 0)
			? undefined : Math.max(...members.map(member => member.record.lastActivityAt ?? Date.now()));
	}

	/**
	 * 알린 단계가 남은 채 쉬는 담당 세션을 이어서 하라고 부른다 (규칙: common/taskDuty). 부른 일감 키를 돌려준다.
	 * 사용자가 멈춘 세션, 한도·오류로 멈춘 세션, 질문의 답이나 도우미·다른 세션을 기다리는 세션은 부르지 않는다.
	 * 거듭 불러도 나아가지 않으면 문제로 알리고, 관리창의 "멈춘 일 깨우기" 대상으로 둔다.
	 */
	async pushUnfinishedTasks(now = Date.now()): Promise<string[]> {
		const nudgeMs = this.options.taskNudgeMs ?? 10 * 60_000;
		if (!nudgeMs) {
			return [];
		}
		await this.ready;
		await this.journal.ensureLoaded();
		const pushed: string[] = [];
		for (const runtime of [...this.runtimes.values()]) {
			const record = runtime.record;
			const key = record.issueKey;
			const steps = this.openSteps(runtime);
			const progress = stepProgress(steps);
			if (!key || !steps || progress === undefined || progress >= 100 || pushed.includes(key) || (record.work?.instructionAt ?? 0) < this.dutySince || record.pausedByUser || this.isHelper(runtime) || record.reviewer || record.hidden
				|| record.openTurn || record.limitStop || record.turnFailed || record.work?.reportOk !== true || this.journal.statusOf(key) !== 'doing' || this.awaitsHelpers(runtime) || !this.isCurrentOwner(runtime)) {
				continue;
			}
			const idleSince = this.teamIdleSince(runtime);
			// 답을 기다리는 다른 세션이 오래(2시간) 말이 없으면 기다림을 접고 다시 물어보게 한다.
			if (idleSince === undefined || (this.awaitsPeer(runtime) && now - record.awaitingPeerAt! < nudgeMs * 12)) {
				continue;
			}
			const last = record.nudge?.key === key ? record.nudge : undefined;
			const done = steps.filter(step => step.status === 'done').length;
			const advanced = !!last && done > last.best;
			// 기다리는 중이라고 답했으면 한 시간 뒤에 다시 본다.
			if ((last?.told && !advanced) || now - Math.max(idleSince, last?.at ?? 0) < (last?.waiting ? nudgeMs * 6 : nudgeMs)) {
				continue;
			}
			if (last && ((!advanced && last.count >= MAX_NUDGES) || last.total >= MAX_TOTAL_NUDGES)) {
				record.nudge = { ...last, told: true };
				record.turnFailed = true;
				const report = this.addReport({ kind: 'failed', sessionId: record.id, sessionName: record.name, ...this.textReport(stuckText(steps, record.work?.report && oneLine(record.work.report, 300), last.total >= MAX_TOTAL_NUDGES ? last.total : last.count), []) });
				// 마지막 보고도 이 문제로 바꾼다. '기록만' 한 중간 글이 남아 있으면 휴대폰은 계속 일하는 중으로 보고 아무것도 알리지 않는다.
				this.setWork(runtime, { report: excerpt(report.text, 600), reportAt: report.ts, reportOk: false, reportId: report.id, reportQuiet: undefined });
				this.changed(true, true);
				continue;
			}
			record.nudge = {
				key, best: Math.max(done, last?.best ?? 0), count: advanced ? 1 : (last?.count ?? 0) + 1, total: (last?.total ?? 0) + 1,
				waits: advanced ? 0 : last?.waits ?? 0, at: now,
			};
			pushed.push(key);
			await this.notice(runtime, 'info', '남은 단계가 있어 이어서 하라고 불렀습니다.');
			await this.recordTask(runtime, '', issueKey => [{ ...this.taskEventBase(runtime, issueKey), kind: 'message', summary: '남은 단계를 이어서 하라고 부름', actor: 'system' }], false);
			await this.deliver(runtime, nudgeText(this.taskLabel(key), steps), [], { feedbackKey: this.journal.fixingFeedback(key, record.id) ? key : undefined })
				.catch(error => this.notice(runtime, 'error', (error as Error).message));
		}
		return pushed;
	}

	/** 부름에 «기다림» 이라고 답했으면 한동안 부르지 않는다. 기다리는 동안 부른 것은 나아가지 않은 횟수로 세지 않는다. */
	private noteWaiting(runtime: IRuntime, text: string): void {
		const nudge = runtime.record.nudge;
		const waiting = nudge && waitingFor(text);
		if (nudge && waiting && nudge.waits < MAX_WAITS) {
			runtime.record.nudge = { ...nudge, count: nudge.count - 1, waits: nudge.waits + 1, waiting };
		}
	}

	/** 글에 쓰는 일감 이름: AI-12 「로그인 화면」. */
	private taskLabel(key: string): string {
		const title = this.journal.titleOf(key);
		return title ? `${key} 「${oneLine(title, 80)}」` : key;
	}

	/** 일감이 지금 끝난다면 남길 총합: 총 작업 시간, 에이전트마다 일한 시간의 합, 참여한 에이전트 수. */
	private async taskTotals(issueKey: string): Promise<Pick<TaskEventInit, 'workMs' | 'agentMs' | 'agentCount'>> {
		const { workMs, agentMs, agentCount } = measureTaskWork(await this.journal.getEvents(issueKey), 'done').effort;
		return { workMs, agentMs, agentCount };
	}

	/** 세션의 일감. 없으면 새로 만든다. 도우미는 맡긴 세션의 일감을 따르므로 새로 만들지 않는다. */
	private async ensureTask(runtime: IRuntime, title: string, alias?: string): Promise<string | undefined> {
		const record = runtime.record;
		if (record.issueKey || record.helperOf) {
			return record.issueKey;
		}
		// 키를 고른 뒤 기록하기 전에 다른 세션이 같은 키를 고르지 않도록 맡아 둔다.
		const issueKey = nextLocalTaskKey([...await this.journal.keys(), ...this.reservedTaskKeys]);
		if (record.reviewer) { return undefined; }
		this.reservedTaskKeys.add(issueKey);
		record.issueKey = issueKey;
		this.holdConversation(runtime); // 지금까지의 대화에서 생긴 일감이다.
		const named = normalizeAlias(alias);
		const name = named || titleFromTask(title);
		record.looseTitle = named ? undefined : name;
		this.followTaskTitle(runtime, name);
		this.changed(true, true); // 맡은 일감은 바로 적어, 에이전트가 곧 부를 기록 스크립트가 새 일감을 보게 한다.
		const work = record.work;
		await this.journal.append({
			issueKey, kind: 'born', title: name, summary: name, purpose: work?.instruction ?? title, origin: runtime.instructionOrigin ?? record.origin ?? 'chat',
			sessionId: record.id, sessionName: record.name, status: 'doing', actor: 'system', evidence: record.taskNote,
		});
		record.taskNote = undefined;
		return issueKey;
	}

	private taskEventBase(runtime: IRuntime, issueKey: string) {
		return { issueKey, sessionId: runtime.record.id, sessionName: runtime.record.name } as const;
	}

	/**
	 * 이미 있는 일감에 이름이 없거나 지어 둔 이름뿐이면 에이전트가 정한 이름(alias)을 붙인다.
	 * 이름 없이 배정된 일감은 alias 가 없어도 알린 작업(task)으로 지어 둔다. 한 번 정한 이름은 일감이 끝날 때까지 바꾸지 않는다.
	 */
	private async nameTask(runtime: IRuntime, issueKey: string, alias: string | undefined, task: string | undefined): Promise<void> {
		const record = runtime.record;
		const current = this.journal.titleOf(issueKey);
		if (this.isHelper(runtime) || (current && current !== record.looseTitle)) {
			return;
		}
		const named = normalizeAlias(alias);
		const name = named || (current ? '' : titleFromTask(task ?? ''));
		if (!name) {
			return;
		}
		record.looseTitle = named ? undefined : name;
		await this.journal.setTitle(issueKey, name);
		this.followTaskTitle(runtime, name);
	}

	/** 에이전트가 알린 작업과 단계가 바뀌었다. 새 작업이면 work, 새로 끝난 단계마다 step 사건을 남긴다. alias: 에이전트가 정한 일감 이름. */
	private noteWork(runtime: IRuntime, task: string | undefined, steps: readonly IWorkStep[], alias?: string): void {
		const before = runtime.record.work;
		const fresh = !!before && (before.taskAt ?? -1) >= (before.instructionAt ?? 0);
		const previousSteps = fresh ? before.steps : undefined;
		const previousTask = fresh ? before.task : undefined;
		const done = newlyDoneSteps(previousSteps, steps);
		// 새 작업을 알렸거나, 작업 이름 없이 단계(할 일 목록)만 처음 세웠으면 일을 시작한 것이다.
		const started = (!!task && task !== previousTask) || (!task && !previousTask && !previousSteps?.length && steps.length > 0);
		const moved = started || done.length > 0;
		if (!moved && !alias) {
			return;
		}
		const progress = stepProgress(steps);
		const title = task ?? steps.find(step => step.status === 'active')?.text ?? steps[0]?.text ?? '작업';
		void this.recordTask(runtime, title, async issueKey => {
			await this.nameTask(runtime, issueKey, alias, task);
			const base = { ...this.taskEventBase(runtime, issueKey), actor: 'agent' as const, progress };
			return [
				...(started ? [{ ...base, kind: 'work', summary: title }] : []),
				...done.map(step => ({ ...base, kind: 'step', summary: step.text })),
			];
		}, moved, alias);
	}

	/** 실행한 git·p4 명령의 출력에서 저장소에 올린 변경을 찾아 남긴다. */
	private noteDeliveries(runtime: IRuntime, command: string, output: string): void {
		const found = findDeliveries(command, output);
		if (!found.length) {
			return;
		}
		const record = runtime.record;
		void this.recordTask(runtime, found[0].summary, issueKey => found.map(delivery => ({
			...this.taskEventBase(runtime, issueKey), actor: 'agent' as const,
			kind: delivery.kind, summary: delivery.summary, cl: delivery.cl, vcs: delivery.vcs, branch: delivery.branch,
			repo: basename(record.cwd), worktree: record.cwd,
		})));
	}

	/** 글에 적힌, 지금 맡은 것이 아닌 일감의 키. 기록에 있는 일감만 본다. */
	private mentionedTask(runtime: IRuntime, text: string): string | undefined {
		return mentionedTaskKeys(text).find(candidate => candidate !== runtime.record.issueKey && this.journal.statusOf(candidate) !== undefined);
	}

	/** 세션을 다른 일감으로 옮긴다. 끝난 일감이면 뒤따라 남는 지시 사건이 다시 연다. */
	private adoptTask(runtime: IRuntime, key: string): void {
		const record = runtime.record;
		this.assertAvailable(record.issueKey);
		this.assertAvailable(key);
		this.appendTaskEvent({ ...this.taskEventBase(runtime, key), kind: 'assign', summary: `${record.name} 세션이 이어받음`, actor: 'system' });
		record.issueKey = key;
		this.followTaskTitle(runtime, this.journal.titleOf(key));
		this.changed(true, true);
	}

	/** 이 세션이 맡긴 도우미 가운데 아직 일하거나 답을 기다리는 것이 있다. issueKey: 그 일감을 하다가 맡긴 것만 본다. */
	private helpersWorking(sessionId: string, issueKey?: string): boolean {
		const counts = (key: string | undefined) => !issueKey || !key || key === issueKey;
		return !!this.runtimes.get(sessionId)?.record.helperQueue?.some(task => counts(task.issueKey)) ||
			[...this.runtimes.values()].some(({ record }) => record.helperOf === sessionId && !record.helperDone && counts(record.issueKey));
	}

	/** 맡은 일감이 끝났고 글이 그 일감을 말하지 않는다. 다시 열지 않고 떠나야 한다. 도우미는 부모의 일감을 따르므로 떠나지 않는다. */
	private finishedWork(runtime: IRuntime, text = ''): boolean {
		const key = runtime.record.issueKey;
		return !!key && !this.isHelper(runtime) && this.journal.statusOf(key) === 'done' && !mentionedTaskKeys(text).includes(key);
	}

	/**
	 * 끝난 일감에서 떠난다. 다음에 생기는 일감에 "AI-n 다음 일" 이라고 남긴다.
	 * 떠 있는 프로세스는 옛 지시문과 옛 일감 키(ENSEMBLE_ISSUE_KEY)를 들고 있어 새로 띄운다. 대화는 그대로다 (사용자 지시로 떠날 때만 enterTurn 이 바꾼다).
	 */
	private leaveFinishedWork(runtime: IRuntime, text?: string): void {
		const record = runtime.record;
		if (!this.finishedWork(runtime, text)) {
			return;
		}
		record.taskNote = `${record.issueKey} 다음 일`;
		record.issueKey = undefined;
		record.looseTitle = undefined;
		if (runtime.process) {
			if (runtime.state === 'busy') {
				runtime.restartWhenIdle = true;
			} else {
				this.replaceProcess(runtime);
			}
		}
		this.syncBusSession(runtime);
		this.changed(true, true);
	}

	/**
	 * 지시를 받을 일감과 대화를 정한다 (바꾸지는 않는다).
	 * - 일감: 글에 적힌 다른 일감, 아니면 지금 일감. 지금 일감이 끝났으면 떠난다.
	 * - 대화: 끝난 일감의 대화는 이어 쓰지 않는다. 앞서 하던 일감으로 돌아왔으면 그때의 대화, 아니면 빈 대화로 시작한다.
	 *   끝나지 않은 일감의 대화는 그대로 쓴다. 다른 일감을 말만 했을 수 있어, 글이 그 일감 키로 시작할 때만 그 대화로 바꾼다.
	 *   압축처럼 대화를 다루는 명령은 끝난 일감의 대화에도 그대로 한다.
	 */
	private turnTarget(runtime: IRuntime, text: string, turn: IUserTurn): ITurnTarget {
		const record = runtime.record;
		if (this.isHelper(runtime) || record.reviewer) {
			return { issueKey: record.issueKey };
		}
		if (isConversationCommand(text)) {
			return { issueKey: this.finishedWork(runtime) ? undefined : record.issueKey };
		}
		const mentioned = turn.adopt ? this.mentionedTask(runtime, text) : undefined;
		if (turn.answering) {
			return { issueKey: mentioned ?? record.issueKey }; // 물어본 대화에 답한다.
		}
		const issueKey = mentioned ?? (this.finishedWork(runtime, text) ? undefined : record.issueKey);
		const current = record.conversationKey;
		const saved = issueKey ? record.conversations?.[issueKey] : undefined;
		const fresh = !!turn.fresh && runtime.state !== 'busy';
		let stays: boolean;
		if (current === issueKey) {
			stays = !!issueKey || !fresh;
		} else if (saved && saved.id === record.providerSessionId) {
			stays = true; // 두 일감을 한 대화에서 했다.
		} else if (current) {
			stays = !fresh && this.journal.statusOf(current) !== 'done' && !(saved && addressedTaskKey(text) === issueKey);
		} else {
			stays = !fresh && !saved;
		}
		return stays ? { issueKey } : { issueKey, conversation: saved ?? {} };
	}

	/**
	 * 돌아갈 대화가 아직 있는지 본다 (Claude 는 오래된 대화를 스스로 지운다). 작업 폴더를 옮겼으면 그 폴더 쪽에 복사해 둔다.
	 * 없으면 잊어서 빈 대화로 시작하게 한다. 기다리는 일은 여기서 끝내고, 일감과 대화는 enterTurn 이 한 번에 바꾼다.
	 */
	private async checkConversation(runtime: IRuntime, text: string, turn: IUserTurn): Promise<void> {
		const { issueKey, conversation } = this.turnTarget(runtime, text, turn);
		if (issueKey && conversation?.id) { await this.savedConversation(runtime, issueKey); }
	}

	private async savedConversation(runtime: IRuntime, issueKey: string): Promise<IStoredConversation | undefined> {
		const record = runtime.record;
		const saved = record.conversations?.[issueKey];
		if (saved && record.kind === SessionKind.Claude && !await carryClaudeConversation(saved.id, record.cwd)) {
			delete record.conversations?.[issueKey];
			return undefined;
		}
		return saved;
	}

	/** 지시를 받을 일감과 대화로 옮기고 받은 지시로 남긴다. 하던 차례가 끝나야 대화를 바꿀 수 있으면 아무것도 바꾸지 않고 false. */
	private enterTurn(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], turn: IUserTurn): boolean {
		const record = runtime.record;
		const { issueKey, conversation } = this.turnTarget(runtime, text, turn);
		if (conversation && runtime.state === 'busy') {
			return false;
		}
		if (issueKey && issueKey !== record.issueKey) {
			this.adoptTask(runtime, issueKey);
		} else if (!issueKey) {
			this.leaveFinishedWork(runtime);
		}
		// 일감 없이 나누던 대화에 이어서 받는 지시인지 본다. 이 차례에 일감이 생기면 빈 대화로 다시 시작한다 (startFresh).
		const carried = !conversation && this.inLooseTalk(runtime) && !isConversationCommand(text);
		if (conversation) {
			this.openConversation(runtime, conversation);
		} else if (!turn.answering && !isConversationCommand(text)) {
			this.holdConversation(runtime);
		}
		if (runtime.state !== 'busy') {
			runtime.turnInput = { text, attachments: [...attachments], at: Date.now(), carried: carried && !turn.answering && !turn.nudge, changed: false };
		}
		if (!turn.answering && !turn.nudge) {
			record.askedByUser = true;
			record.pausedByUser = undefined;
			if (runtime.state === 'busy' && record.kind !== SessionKind.Codex) { runtime.askedMidTurn = { ...runtime.askedMidTurn, this: true }; }
			record.askedAt = Date.now();
			const instruction = instructionSummary(text) ?? (attachments.length ? '첨부한 이미지 확인' : undefined);
			if (instruction) {
				this.newInstruction(runtime, instruction);
			}
		}
		if (!turn.nudge) { runtime.instructionOrigin = turn.origin; }
		// 질문에 한 답은 이미 answer 사건으로 남았다. 새 지시로 또 남기면 흐름에 같은 글이 두 번 보이고, 끝난 일감이 다시 열린다.
		if (!turn.answering) { this.noteInstruction(runtime, text); }
		return true;
	}

	/** 사용자 지시를 맡은 일감에 남긴다. */
	private noteInstruction(runtime: IRuntime, text: string): void {
		const issueKey = runtime.record.issueKey;
		if (issueKey) {
			this.appendTaskEvent({ ...this.taskEventBase(runtime, issueKey), kind: 'message', summary: oneLine(text), status: 'doing', actor: 'user' });
		}
	}

	/** 일감 없이 나누던 대화가 이어지고 있다. */
	private inLooseTalk({ record }: IRuntime): boolean {
		return !record.issueKey && !record.conversationKey && !!record.providerSessionId;
	}

	/** 지금 대화를 하던 일감의 것으로 남기고, 이제부터 맡은 일감의 대화로 삼는다. */
	private holdConversation(runtime: IRuntime): void {
		const record = runtime.record;
		const key = record.conversationKey;
		if (key === record.issueKey) {
			return;
		}
		if (key && record.providerSessionId && this.journal.statusOf(key) !== undefined) {
			const { [key]: _previous, ...others } = record.conversations ?? {};
			record.conversations = Object.fromEntries([
				...Object.entries(others), [key, { id: record.providerSessionId, appliedContext: record.appliedContext }],
			].slice(-MAX_KEPT_CONVERSATIONS));
		}
		record.conversationKey = record.issueKey;
	}

	/**
	 * 맡은 일감의 대화로 바꾼다. id 가 없으면 빈 대화로 시작한다. 화면의 대화 기록은 그대로 두고 바꾼 것을 알린다.
	 * why: 사용자가 시키지 않았는데 저절로 바꾸는 까닭. 하던 일감으로 돌아가는 법도 함께 알린다.
	 */
	private openConversation(runtime: IRuntime, conversation: Partial<IStoredConversation>, why?: string): void {
		const record = runtime.record;
		const left = record.conversationKey;
		this.holdConversation(runtime);
		record.unheard = undefined; // 떠나는 대화에 넘기던 글이다.
		if (conversation.id === record.providerSessionId) {
			return; // 아직 나눈 대화가 없거나 같은 대화다.
		}
		record.providerSessionId = conversation.id;
		record.appliedContext = conversation.appliedContext;
		record.usage = undefined;
		runtime.compacting = false;
		runtime.compactSentAt = undefined;
		runtime.compactPending = false;
		runtime.compactAwaitPost = false;
		runtime.compactReported = false;
		runtime.compactPostTokens = undefined;
		// 앞 대화에서 물은 것은 이제 답을 받을 대화가 없다.
		for (const entryId of runtime.pendingQuestions) {
			this.updateEntry(runtime, entryId, entry => ({ ...(entry as IQuestionEntry), answer: '(다른 일을 시작해 답하지 않았습니다)', answeredAt: Date.now() }), 'update');
		}
		runtime.pendingQuestions.clear();
		if (runtime.process) {
			this.replaceProcess(runtime);
		}
		this.changed(true, true);
		const back = left && record.conversations?.[left] ? ` 앞 일감을 이어서 하려면 메시지에 일감 번호(${left})를 적으세요.` : '';
		const returned = `${record.issueKey} 일감을 하던 대화로 돌아왔습니다.`;
		void this.notice(runtime, 'info', !conversation.id ? `새 일이라 대화를 비우고 시작합니다.${back}`
			: why ? `${why} ${returned}${back}` : returned).catch(error => this.options.log(String(error)));
	}

	/**
	 * 세션 이름을 맡은 일감의 이름에 맞춘다. 끝난 일감이면 그대로 둔다. Jira 일감은 일감 키를 앞에 붙인다.
	 * 도우미의 이름은 맡은 일이다 (startHelper).
	 */
	private followTaskTitle(runtime: IRuntime, title?: string): void {
		const key = runtime.record.issueKey;
		if (!key || this.isHelper(runtime)) {
			return;
		}
		const name = title ?? (this.journal.statusOf(key) === 'done' ? '' : this.journal.titleOf(key));
		if (name) {
			this.setAlias(runtime, isLocalTaskKey(key) || name.toUpperCase().includes(key) ? name : `${key} ${name}`);
		}
	}

	/** 세션 이름을 맡은 일에 맞춰 바꾼다. 처음 이름은 baseName 에 남긴다. 사용자가 직접 지은 이름은 바꾸지 않는다. */
	private setAlias(runtime: IRuntime, alias: string): void {
		const record = runtime.record;
		const name = normalizeAlias(alias);
		if (record.nameLocked || !name || name === record.name) {
			return;
		}
		record.baseName ??= record.name;
		record.name = name;
		this.syncBusSession(runtime);
		this.changed();
	}

	/** 에이전트가 Write 도구로 만든 파일 가운데 보고에 붙일 만한 것(보고서·이미지·영상)을 기억한다. */
	private trackWrittenFile(runtime: IRuntime, toolName: string, input: unknown): void {
		if (toolName !== 'Write' || !input || typeof input !== 'object') {
			return;
		}
		const path = (input as Record<string, unknown>)['file_path'];
		const kind = typeof path === 'string' ? reportFileKind(path) : undefined;
		// 글 파일(txt·csv·log)은 작업 중에 흔히 만드는 것이라, 보고 글에서 가리킬 때만 붙인다.
		if (typeof path === 'string' && kind && (kind !== 'document' || /\.(md|markdown|html?|pdf)$/i.test(path))) {
			runtime.turnFiles.add(path);
		}
	}

	/** 보고 글이 가리키는 파일과 이번 차례에 만든 파일을 모은다. 실제로 있는 파일만, 원본 경로 그대로 둔다. */
	private collectReportFiles(runtime: IRuntime, text: string): Promise<IReportFile[]> {
		const candidates = [...findFileMentions(text), ...runtime.turnFiles];
		runtime.turnFiles.clear();
		return this.existingFiles(runtime, candidates);
	}

	/**
	 * 완료 보고에 결과 화면(스크린샷·영상·3D)이 없으면, 같은 일감에서 앞서 남긴 기록(도우미의 결과, 중간 글)에 딸린 것을 붙인다. 새것부터.
	 * 사용자가 마지막으로 시킨(검토 피드백 포함) 뒤의 것만 본다. 그 앞의 화면은 고치기 전 모습이라 결과로 보이면 안 된다.
	 */
	private async withResultFiles(runtime: IRuntime, files: readonly IReportFile[], max = MAX_BORROWED_FILES, issueKey = runtime.record.issueKey): Promise<readonly IReportFile[]> {
		if (!issueKey || files.some(isResultFile)) {
			return files;
		}
		const earlier = this.reports.filter(report => report.quiet && report.kind === 'done' && report.issueKey === issueKey && report.ts >= (runtime.record.askedAt ?? 0)).reverse().flatMap(report => report.files ?? []).filter(isResultFile);
		const found = await this.existingFiles(runtime, [...new Set(earlier.map(file => file.path))].slice(0, max));
		return [...files, ...found].slice(0, MAX_REPORT_FILES);
	}

	/** 지금 있는 파일만 고른다. 비밀 자리와 다른 컴퓨터의 경로는 뺀다. */
	private async existingFiles(runtime: IRuntime, candidates: readonly string[]): Promise<IReportFile[]> {
		const files: IReportFile[] = [];
		const seen = new Set<string>();
		for (const candidate of candidates) {
			if (files.length >= MAX_REPORT_FILES) {
				break;
			}
			// 후보는 이미 걸러졌다 (글에서 찾은 것, 이번 차례에 쓴 보고서·이미지·영상). 미리 볼 수 없는 형식은 file.
			const kind = attachedFileKind(candidate);
			const path = normalize(isAbsolute(candidate) ? candidate : join(runtime.record.cwd, candidate));
			if (!isAutoReadablePath(path, isWindows)) {
				continue; // UNC·//서버 경로는 stat 만으로도 SMB 연결이 열린다 (로그인 정보 유출). 보고에 붙이지 않는다.
			}
			if (looksSecret(path)) {
				continue; // 작업 폴더와 합치고 '..' 를 푼 실제 자리와 이번 차례에 쓴 파일도 비밀 자리면 붙이지 않는다.
			}
			const key = isWindows ? path.toLowerCase() : path;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			try {
				const stat = await fs.promises.stat(path);
				if (stat.isFile()) {
					files.push({ path, name: basename(path), kind, size: stat.size, mtime: Math.round(stat.mtimeMs) });
				}
			} catch {
				// 없는 파일이거나 경로가 아니다.
			}
		}
		return files;
	}

	/**
	 * 보고를 남긴다. quiet 면 기록만 하고 알리지 않는다. 관리창에서 지시한 기록과 앙상블이 알아서 한 일은 늘 기록만 한다.
	 * 사용자는 완료 보고, 문제, 요청한 보고, 질문만 받는다 (common/taskDuty).
	 */
	private addReport(report: Omit<IStoredReport, 'id' | 'ts'>): ISessionReport {
		const runtime = report.sessionId ? this.runtimes.get(report.sessionId) : undefined;
		const { quiet, issueKey = runtime?.record.issueKey, ...rest } = report;
		const full: IStoredReport = {
			id: `r-${Date.now().toString(36)}-${(this.entryCounter++).toString(36)}`, ts: Date.now(), ...rest,
			...(issueKey && { issueKey }), ...(runtime && this.isHelper(runtime) && { byHelper: true }),
			...((quiet || report.kind === 'instruction' || report.kind === 'system') && { quiet: true }),
		};
		this.reports.push(full);
		this.trimReports();
		this.reportsScheduler.start();
		const visible = publicReport(full);
		if (!full.quiet) { this.reportSignal.send(visible); }
		return visible;
	}

	/**
	 * 넘친 보고를 버린다. 알리지 않는 기록이 사용자에게 보일 보고를 밀어내지 않게 기록의 오래된 것부터 버리되, 최근 기록은 남긴다.
	 * 세션의 마지막 글은 일감이 검토로 넘어갈 때 완료 보고가 되므로 버리지 않는다 (publishFinished).
	 */
	private trimReports(): void {
		if (this.reports.length <= MAX_REPORTS) { return; }
		const last = new Set([...this.runtimes.values()].map(runtime => runtime.record.work?.reportId));
		let over = this.reports.length - MAX_REPORTS;
		let spare = this.reports.filter(report => report.quiet).length - KEPT_QUIET_REPORTS;
		this.reports = this.reports.filter(report => {
			const drop = over > 0 && spare > 0 && !!report.quiet && !last.has(report.id);
			if (drop) { over--; spare--; }
			return !drop;
		});
		if (over > 0) { this.reports.splice(0, over); }
	}

	/** 에이전트가 남긴 글로 보고를 만든다. 앞부분은 보고 흐름에, 전문과 딸린 파일은 자세히 볼 때 쓴다. */
	private textReport(text: string, files: readonly IReportFile[]): Pick<IStoredReport, 'text' | 'body' | 'long' | 'files'> {
		const clean = text.replace(/\r\n/g, '\n').trim();
		const head = excerpt(clean);
		const long = head !== clean;
		return { text: head, body: long ? clean.slice(0, REPORT_BODY_CHARS) : undefined, long: long || undefined, files: files.length ? files : undefined };
	}

	private saveReportsNow(strict = false): void {
		try {
			this.writeStored(this.reportsPath, JSON.stringify({ version: 1, reports: this.reports }));
		} catch (error) {
			if (strict) { throw error; }
			this.options.log(`보고 저장 실패: ${error}`);
		}
	}

	private setState(runtime: IRuntime, state: SessionState, errorMessage?: string): void {
		const previous = runtime.state;
		runtime.state = state;
		runtime.errorMessage = errorMessage;
		const record = runtime.record;
		let turnChanged = false;
		if (state === 'busy') {
			runtime.turnStartedAt ??= Date.now();
			this.clearIdleTimer(runtime);
			if (!record.openTurn) {
				// 차례가 열렸다. 꺼져도 다시 켤 때 이어 가도록 바로 적어 둔다.
				runtime.pendingFolders.clear(); runtime.folderVotes = [];
				record.openTurn = { startedAt: Date.now(), resumes: 0 };
				turnChanged = true;
			}
		} else {
			runtime.turnStartedAt = undefined;
			if (previous === 'busy' && record.openTurn) {
				record.openTurn = undefined;
				turnChanged = true;
			}
		}
		if (previous !== state) {
			this.syncBusSession(runtime);
		}
		this.changed(turnChanged, turnChanged);
	}

	// ---- 세션과 그룹 ----

	async createSession(options: ICreateSessionOptions): Promise<ISessionHubSession> {
		await this.ready;
		const runtime = await this.createOwned(options, { rememberFolder: true });
		return this.toSession(runtime);
	}

	/** 세션을 만든다. 관리창이 알아서 만들거나 도우미로 만드는 세션은 최근 폴더 목록을 건드리지 않는다. */
	private async createOwned(options: ICreateSessionOptions, extra: { readonly rememberFolder: boolean; readonly origin?: 'dispatch' | 'helper'; readonly helperOf?: string; readonly helperTask?: string; readonly handoffInstruction?: string }): Promise<IRuntime> {
		// 도우미와 인계 세션에는 일반 새 세션 기본값을 덮어씌우지 않는다.
		const provider = extra.origin === 'helper' || options.handoffFrom
			? await this.providerOptions(options.kind) : await this.getProviderOptions(options.kind);
		const model = (options.model ?? provider.defaultModel) || undefined;
		const effort = (options.effort ?? provider.defaultEffort) || undefined;
		// 도우미의 깊이는 맡긴 세션의 실제 모델로 이미 맞췄다. 여기의 기본 모델은 다른 폴더의 것일 수 있어 다시 거르지 않는다.
		const allowed = extra.origin === 'helper' ? undefined : provider.modelEfforts?.[model || provider.fallbackModel?.id || ''];
		const id = randomUUID();
		const predecessor = options.handoffFrom ? this.runtimes.get(options.handoffFrom) : undefined;
		let cwd = options.cwd?.trim();
		if (cwd) {
			const stat = await fs.promises.stat(cwd).catch(() => undefined);
			if (!stat?.isDirectory()) {
				throw new Error(`작업 폴더를 찾지 못했습니다: ${cwd}`);
			}
			if (extra.rememberFolder) {
				this.recentFolders = [cwd, ...this.recentFolders.filter(folder => folder.toLowerCase() !== cwd!.toLowerCase())].slice(0, 10);
			}
		} else {
			// 폴더를 지정하지 않으면 이 세션 전용 폴더를 만들어 쓴다.
			cwd = join(this.options.dataDir, 'workspaces', id);
			await fs.promises.mkdir(cwd, { recursive: true });
		}
		const issueKey = options.issueKey?.trim().toUpperCase() || predecessor?.record.issueKey;
		// 전용 도우미는 새 일감 배정 없이 요청 세션의 검토 작업을 이어 간다.
		if (extra.origin !== 'helper' || !extra.helperOf || this.runtimes.get(extra.helperOf)?.record.issueKey !== issueKey) {
			this.assertAvailable(issueKey);
		}
		const sameKind = [...this.runtimes.values()].filter(runtime => runtime.record.kind === options.kind).length;
		const now = Date.now();
		const record: IStoredSession = {
			id, kind: options.kind,
			name: options.name?.trim() || (issueKey ? `${issueKey} ${provider.label}` : `${provider.label} ${sameKind + 1}`),
			cwd,
			groupId: options.groupId ?? predecessor?.record.groupId,
			order: now,
			model,
			effort: effort && allowed && !allowed.includes(effort) ? undefined : effort,
			permissionMode: options.permissionMode || provider.defaultPermissionMode,
			issueKey,
			providerSessionId: undefined,
			keepAwake: false, hidden: false, createdAt: now, lastActivityAt: now, lastActivity: undefined, usage: undefined,
			// 사용자가 직접 지은 이름은 맡은 일감에 맞춰 바꾸지 않는다.
			nameLocked: options.name?.trim() ? true : undefined,
			origin: extra.origin, helperOf: extra.helperOf, helperTask: extra.helperTask,
		};
		const runtime = this.createRuntime(record);
		runtime.entries = [];
		this.runtimes.set(id, runtime);
		this.followTaskTitle(runtime);
		if (issueKey) this.taskWakeScheduler.start();
		this.syncBusSession(runtime);
		this.changed();

		if (issueKey && !predecessor && extra.origin !== 'helper') {
			this.appendTaskEvent({ issueKey, kind: 'assign', summary: `${record.name} 세션에 배정`, sessionId: id, sessionName: record.name, status: 'todo', origin: 'manual' });
		}
		if (predecessor) {
			await this.handoff(predecessor, runtime, extra.handoffInstruction);
		}
		return runtime;
	}

	/** 인계: 최근 대화와 일감 키를 후임 세션에 넘기고, 양쪽 기록과 작업 흐름에 남긴다. */
	private async handoff(from: IRuntime, to: IRuntime, instruction?: string): Promise<void> {
		const history = await this.loadEntries(from);
		const recent = history.filter(entry => entry.type === 'user' || entry.type === 'assistant').slice(-10)
			.map(entry => `${entry.type === 'user' ? '사용자' : from.record.name}: ${oneLine((entry as { text: string }).text, 600)}`);
		const text = [
			`이전 담당 세션 "${from.record.name}" 의 작업을 이어받습니다.`,
			from.record.issueKey ? `일감: ${from.record.issueKey}` : undefined,
			`이전 작업 폴더: ${from.record.cwd}`,
			'',
			'최근 대화:',
			recent.length ? recent.join('\n') : '(대화 없음)',
			'',
			instruction ?? '이어서 작업할 준비가 되면 현재 상황을 한두 줄로 요약해 주세요.',
		].filter(line => line !== undefined).join('\n');
		// 같은 일감을 맡아 이름이 같으면 AI 로 가려 적는다.
		const nameOf = ({ record }: IRuntime) => from.record.name === to.record.name ? `${record.name} (${KIND_LABELS[record.kind] ?? record.kind})` : record.name;
		const base = { ts: Date.now(), type: 'handoff' as const, fromSessionId: from.record.id, fromName: from.record.name, toSessionId: to.record.id, toName: to.record.name };
		await this.addEntry(from, { ...base, id: this.newEntryId(), text: `"${nameOf(to)}" 세션에 인계했습니다.` });
		await this.addEntry(to, { ...base, id: this.newEntryId(), text: `"${nameOf(from)}" 세션에서 인계받았습니다.` });
		if (to.record.issueKey) {
			this.appendTaskEvent({
				issueKey: to.record.issueKey, kind: 'handoff', summary: `${nameOf(from)} → ${nameOf(to)} 인계`,
				sessionId: to.record.id, sessionName: to.record.name, fromSessionId: from.record.id, toSessionId: to.record.id,
			});
		}
		await this.addEntry(to, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, from: { id: from.record.id, name: from.record.name } });
		this.newInstruction(to, `"${from.record.name}" 세션의 작업 인계`);
		try {
			await this.deliver(to, text, []);
		} catch (error) {
			await this.notice(to, 'error', (error as Error).message);
			if (instruction) {
				throw error;
			}
		}
	}

	async updateSession(sessionId: string, options: IUpdateSessionOptions): Promise<IUpdateSessionResult> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		const record = runtime.record;
		if (options.issueKey?.trim() && (options.reviewer === undefined ? record.reviewer : options.reviewer)) {
			throw new Error('리뷰어에게 일감을 배정할 수 없습니다.');
		}
		if (options.keepAwake === false && record.reviewer && options.reviewer === undefined) {
			throw new Error('리뷰어로 지정한 세션은 늘 깨어 있습니다. 끄려면 먼저 리뷰어 지정을 푸세요.');
		}
		if (options.reviewer && record.hidden && options.hidden !== false) {
			throw new Error('숨긴 세션은 리뷰어로 지정할 수 없습니다.');
		}
		const renamed = options.name !== undefined && !!options.name.trim() && options.name.trim() !== record.name;
		let restart = false;
		let saveNow = false;
		if (options.name !== undefined && options.name.trim() && options.name.trim() !== record.name) {
			// 사용자가 직접 바꾼 이름은 맡은 일감에 맞춰 다시 바꾸지 않는다.
			record.name = options.name.trim();
			record.baseName = undefined;
			record.nameLocked = true;
		}
		if (options.groupId !== undefined) {
			record.groupId = options.groupId ?? undefined;
		}
		// 바뀐 모델·생각 깊이·권한. 하던 일 중이면 되는 것은 바로 적용하고, 나머지는 차례가 끝난 뒤 적용한다.
		const changedSettings: SessionSetting[] = [];
		if (options.model !== undefined && (options.model ?? undefined) !== record.model) {
			record.model = options.model ?? undefined;
			record.liveModel = undefined;
			changedSettings.push('model');
		}
		if (options.effort !== undefined && (options.effort ?? undefined) !== record.effort) {
			record.effort = options.effort ?? undefined;
			changedSettings.push('effort');
		}
		if (options.permissionMode !== undefined && options.permissionMode !== record.permissionMode) {
			record.permissionMode = options.permissionMode;
			changedSettings.push('permissionMode');
		}
		if (options.autoCompact !== undefined && (options.autoCompact ?? undefined) !== record.autoCompact && record.kind !== SessionKind.Codex) {
			record.autoCompact = options.autoCompact ?? undefined;
			changedSettings.push('autoCompact');
		}
		if (options.issueKey !== undefined) {
			const issueKey = options.issueKey?.trim().toUpperCase() || undefined;
			if (issueKey !== record.issueKey) {
				this.assertAvailable(record.issueKey);
				this.assertAvailable(issueKey);
				record.issueKey = issueKey;
				restart = true;
				saveNow = true;
				if (issueKey) {
					this.appendTaskEvent({ issueKey, kind: 'assign', summary: `${record.name} 세션에 배정`, sessionId, sessionName: record.name, status: 'todo' });
					this.followTaskTitle(runtime);
				}
				this.tasksSignal.send();
			}
		}
		if (options.hidden !== undefined && options.hidden !== record.hidden) {
			if (options.hidden && record.reviewer) {
				// 숨긴 세션은 버스에서 빠져 리뷰 요청을 받지 못한다. 리뷰어 지정을 먼저 푼다
				await this.setReviewer(runtime, null);
			}
			record.hidden = options.hidden;
			if (record.hidden) {
				runtime.process?.stop();
			}
		}
		if (options.keepAwake !== undefined && options.keepAwake !== record.keepAwake) {
			record.keepAwake = options.keepAwake;
			if (record.keepAwake) {
				this.clearIdleTimer(runtime);
				await this.wake(sessionId);
			} else {
				this.scheduleIdle(runtime);
			}
		}
		if (options.reviewer !== undefined) {
			const hadTask = !!record.issueKey;
			await this.setReviewer(runtime, options.reviewer);
			if (hadTask && record.reviewer) {
				restart = true;
				this.tasksSignal.send();
			}
			saveNow = true;
		} else if (renamed && record.reviewer) {
			// 리뷰어 이름이 바뀌면 공지도 새 이름으로 (다른 세션들이 이름으로 찾을 수 있게)
			this.publishReviewerNotice(runtime);
		}
		if (changedSettings.length && runtime.process) {
			// 쉬는 중이면 프로세스를 새 설정으로 다시 띄운다. 일하는 중이면 되는 것만 바로 바꾸고 나머지는 차례 뒤로 미룬다.
			if (runtime.state !== 'busy' || (await this.applyWhileBusy(runtime, changedSettings)).length) {
				restart = true;
			}
		}
		// 바로 적용하지 못한 설정과 일감 연결은 프로세스를 다시 띄울 때 적용된다. 대화는 그대로 이어진다.
		if (restart && runtime.process) {
			if (runtime.state === 'busy') {
				runtime.restartWhenIdle = true;
			} else {
				this.replaceProcess(runtime);
			}
		}
		this.syncBusSession(runtime);
		this.taskWakeScheduler.start();
		this.changed(true, saveNow);
		return { pending: [...runtime.pendingSettings] };
	}

	/**
	 * 하던 일 중에 바꾼 설정을 돌고 있는 프로세스에 바로 적용한다.
	 * Claude 는 모델·생각 깊이·권한·자동 압축을 제어 요청으로 바로 받는다. Codex 는 차례마다 새로 뜨므로 차례가 끝난 뒤 적용된다.
	 * 권한을 넓혔으면 기다리던 허락 요청 가운데 새 설정이 허용하는 것을 엔진이 대신 허용한다.
	 * @returns 차례가 끝나야 적용되는 설정
	 */
	private async applyWhileBusy(runtime: IRuntime, changed: readonly SessionSetting[]): Promise<SessionSetting[]> {
		const record = runtime.record;
		const process = runtime.process!;
		const pending: SessionSetting[] = [];
		for (const setting of changed) {
			let applied = false;
			if (setting === 'model' && process.setModel) {
				applied = await process.setModel(this.agentChoice(record).model);
			} else if (setting === 'effort' && process.setEffort) {
				applied = await process.setEffort(this.agentChoice(record).effort);
			} else if (setting === 'autoCompact' && process.setAutoCompact) {
				applied = await process.setAutoCompact(record.autoCompact);
			} else if (setting === 'permissionMode') {
				const accepted = process.setPermissionMode ? await process.setPermissionMode(record.permissionMode) : false;
				// 프로세스가 받지 않아도, 넓힌 권한은 엔진이 허락 요청에 대신 답해 지킨다. 프로세스는 차례가 끝나면 새 설정으로 다시 띄운다.
				const enforced = permissionAllows(record.kind, record.permissionMode, 'Bash') || permissionAllows(record.kind, record.permissionMode, 'Edit');
				applied = accepted || enforced;
				if (!accepted) {
					runtime.restartWhenIdle = true;
				}
				for (const [questionId, waiting] of [...runtime.pendingPermissions]) {
					if (!waiting.askInput && permissionAllows(record.kind, record.permissionMode, waiting.toolName)) {
						await this.answerQuestion(record.id, questionId, 'allow');
					}
				}
			}
			if (applied) {
				runtime.pendingSettings.delete(setting);
			} else {
				runtime.pendingSettings.add(setting);
				pending.push(setting);
			}
		}
		return pending;
	}

	private replaceProcess(runtime: IRuntime): void {
		runtime.restartWhenIdle = false;
		runtime.pendingSettings.clear();
		runtime.listener?.();
		runtime.listener = undefined;
		runtime.process?.stop();
		const old = runtime.process;
		runtime.process = undefined;
		setTimeout(() => old?.dispose(), 5000);
		if (runtime.state !== 'busy') {
			this.setState(runtime, 'idle');
			if (this.activeTask(runtime)) this.wakeQuietly(runtime);
		}
	}

	private cleanupCandidates = new Set<string>();

	async helperHistoryCleanup(remove: boolean): Promise<{ count: number; removed: number }> {
		await this.ready;
		// 확인창을 띄운 뒤 새로 끝난 도우미는 다음 정리 때까지 남겨 둔다.
		const allowed = this.cleanupCandidates;
		this.cleanupCandidates = new Set();
		return cleanupHelperHistory(this.options.historyDir, id => this.runtimes.has(id)
			|| (remove === true && !allowed.has(id)), remove, this.cleanupCandidates);
	}

	async deleteSession(sessionId: string, deleteHistory: boolean): Promise<void> {
		await this.ready;
		const runtime = this.runtimes.get(sessionId);
		if (!runtime) {
			return;
		}
		if (this.helpersWorking(sessionId) || runtime.queued.some(item => item.helperId) || ((runtime.joiningHelper || runtime.record.helperResult) && !runtime.record.helperDone)) {
			throw new Error('도우미 결과를 모두 받은 뒤 세션을 정리하세요.');
		}
		this.clearIdleTimer(runtime);
		runtime.listener?.();
		runtime.process?.dispose();
		this.runtimes.delete(sessionId);
		if (runtime.record.reviewer) {
			this.clearReviewerNotice(sessionId, `리뷰어 "${runtime.record.name}" 세션(ID ${sessionId})이 지워졌습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
		}
		if (this.bus?.connected) {
			this.bus.request('unregister', { sessionId, forget: true }).catch(() => { /* 무시 */ });
		}
		if (deleteHistory) {
			this.appender.discard(this.historyPath(sessionId));
			await fs.promises.rm(this.historyPath(sessionId), { force: true }).catch(() => { /* 무시 */ });
			await fs.promises.rm(join(this.options.dataDir, 'scratch', sessionId), { recursive: true, force: true }).catch(() => { /* 무시 */ });
			await fs.promises.rm(join(this.options.dataDir, 'attachments', sessionId), { recursive: true, force: true }).catch(() => { /* 무시 */ });
		}
		this.changed();
		this.tasksSignal.send();
	}

	async placeSessions(placements: readonly ISessionPlacement[]): Promise<void> {
		await this.ready;
		for (const placement of placements) {
			const runtime = this.runtimes.get(placement.id);
			if (runtime) {
				runtime.record.groupId = placement.groupId && this.groups.some(group => group.id === placement.groupId) ? placement.groupId : undefined;
				runtime.record.order = placement.order;
			}
		}
		this.changed();
	}

	async createGroup(name: string): Promise<ISessionHubGroup> {
		await this.ready;
		const group: ISessionHubGroup = { id: randomUUID(), name: name.trim() || '새 그룹', order: Date.now() };
		this.groups.push(group);
		this.changed();
		return group;
	}

	async renameGroup(groupId: string, name: string): Promise<void> {
		await this.ready;
		this.groups = this.groups.map(group => group.id === groupId && name.trim() ? { ...group, name: name.trim() } : group);
		this.changed();
	}

	async deleteGroup(groupId: string): Promise<void> {
		await this.ready;
		this.groups = this.groups.filter(group => group.id !== groupId);
		for (const runtime of this.runtimes.values()) {
			if (runtime.record.groupId === groupId) {
				runtime.record.groupId = undefined;
			}
		}
		this.changed();
	}

	async reorderGroups(groupIds: readonly string[]): Promise<void> {
		await this.ready;
		this.groups = this.groups.map(group => {
			const index = groupIds.indexOf(group.id);
			return index >= 0 ? { ...group, order: index } : group;
		});
		this.changed();
	}

	// ---- 프로세스 ----

	private conversationInstructions(): string[] {
		const { dots, concise } = this.contextOptimization;
		return [
			...(dots ? [
				'세션 대화창에는 설명을 쓰지 않습니다. 작업을 시작할 때 한 줄로만 알립니다. 진행 중에는 도구 사이에 점(.) 하나만 씁니다.',
				'끝나면 한두 줄로 결과를 쓰고 보고서는 사용자가 달라고 할 때만 씁니다.',
			] : [concise ? '진행 상황과 결과를 점 대신 짧은 문장으로 알리세요.' : '작업 진행 상황과 결과를 일반 대화처럼 자연스럽게 설명하세요.']),
			concise ? CONCISE_STYLE : '말투는 기본 방식으로 하세요.',
			'작업 중에 사용자 메시지가 끼어들면 먼저 한두 줄로 답한 뒤 이어서 합니다.',
		];
	}

	private turnText(runtime: IRuntime, text: string): string {
		const record = runtime.record;
		if (record.kind !== SessionKind.Codex) { return text; }
		const current = this.contextOptimization;
		runtime.turnContext = current;
		if (!record.providerSessionId) {
			// 새 대화의 첫 메시지에는 지시문이 통째로 실린다. 그 차례가 끊겨도 규칙은 이미 전했다.
			record.appliedContext = { dots: true, concise: false, ...record.appliedContext, rulesVersion: RULES_VERSION };
			return text;
		}
		const previous = record.appliedContext ?? { dots: true, concise: false };
		const sameStyle = previous.dots === current.dots && previous.concise === current.concise && (!current.concise || previous.conciseVersion === 2);
		const updates = [
			...(sameStyle ? [] : ['이전 진행 표시와 말투 지침을 다음 설정으로 교체합니다.', ...this.conversationInstructions(), '']),
			// 지시문은 대화의 첫 메시지에만 실리므로, 규칙이 바뀌기 전에 시작한 대화에는 새 규칙을 한 번 알린다.
			...(previous.rulesVersion === RULES_VERSION ? [] : ['이전의 질문 형식과 보고 규칙을 다음으로 교체합니다.', agentQuestionInstructions(record.issueKey), ...this.reportInstructions(runtime), '']),
		];
		return updates.length ? [...updates, '---', text].join('\n') : text;
	}

	private reportInstructions(runtime: IRuntime): string[] {
		return reportRules(runtime.record.reviewer ? 'reviewer' : this.isHelper(runtime) ? 'helper' : 'owner');
	}

	private instructions(runtime: IRuntime): string {
		const lines = [
			...this.conversationInstructions(),
			'',
			agentQuestionInstructions(runtime.record.issueKey),
			'', '보고서·스크린샷·영상 같은 결과 파일을 만들었으면 마지막 보고에 그 파일의 경로를 적으세요.',
			'이미지는 ![설명](<경로>), 그 밖의 파일은 [이름](<경로>) 처럼 적으면 사용자가 관리창과 휴대폰에서 원본을 바로 봅니다. 파일을 다른 곳으로 복사하지 마세요.',
			'- 경로는 절대 경로로 쓰고 항상 < > 로 감쌉니다 (예: ![화면](<C:/Users/me/My Projects/shot.png>)). 경로에 띄어쓰기·괄호가 있어도 < > 로 감싸면 PC·휴대폰 어디서나 그림·링크로 보입니다.',
			...this.reportInstructions(runtime),
		];
		if (runtime.record.issueKey) {
			lines.push('', `이 세션은 일감 ${runtime.record.issueKey} 를 맡고 있습니다.`, ...(this.isHelper(runtime) ? [] : DUTY_RULES));
			if (this.options.taskEventScript) {
				const node = this.busServer && !this.busServer.asElectronNode ? this.busServer.nodePath : 'node';
				lines.push(
					runtime.record.helperOf ? 'git commit·push·p4 submit 은 자동으로 기록됩니다. 도우미는 그 밖의 변경만 기록하고 일감 상태는 부모 세션이 정합니다. --status는 생략하세요.'
						: '대화·질문·인계·단계, git commit·push·p4 submit 은 자동으로 기록됩니다. 그 밖의 도구로 올린 변경처럼 드러나지 않는 진행이나, 검토 요청(--status review)은 아래 명령으로 남기세요.',
					`"${node}" "${this.options.taskEventScript}" --kind commit --summary "<한 줄 요약>" [--repo <저장소>] [--cl <커밋 또는 변경 목록>] [--evidence <근거>]${runtime.record.helperOf ? '' : ' [--status todo|doing|review]'}`,
				);
			}
		}
		if (this.busServer) {
			lines.push(
				'', '같은 PC의 다른 세션과 이야기하려면 session-chat MCP 도구(session_find, session_send, session_inbox)를 쓰세요.',
				'', '사용자는 앙상블 관리창에서 모든 세션이 지금 무슨 일을 하는지 한눈에 봅니다.',
				'작업을 시작할 때와 단계가 바뀔 때 session-chat 의 work_status 도구로 지금 하는 일을 한 줄로 알리세요.',
				'도구 이름이 아니라 작업 내용을 씁니다 (예: "결제 화면 오류 원인 찾는 중"). 단계가 여럿이면 steps 로 단계와 상태를 함께 보냅니다.',
				'새 일을 시작하며 처음 알릴 때는 alias 에 일감 이름을 4~20자 명사구로 함께 주세요 (예: "결제 화면 오류 수정"). 일감과 이 세션의 이름이 되어 일감이 완료될 때까지 바뀌지 않으니, 지금 단계가 아니라 맡은 일 전체를 나타내게 지으세요.',
				'같은 일에 이어지는 지시(고쳐 달라, 덧붙여 달라 등)에서는 alias 를 빼세요. 사용자가 검토 중인 일감을 완료로 옮긴 뒤 새 일을 시작합니다.',
				'짧은 질문에 바로 답할 때는 부르지 않아도 됩니다.',
				'', '일이 크거나 사용자가 서두르라고 하면(예: "더 빨리") 나눌 수 있는 일을 session-chat 의 request_helpers 도구로 도우미 세션에 맡기세요.',
				'도우미는 같은 작업 폴더에서 일하므로 서로 같은 파일을 고치지 않게 나누고, 맡긴 일과 끝낼 조건을 분명히 적습니다.',
				'도우미의 결과는 끝나는 대로 이 대화에 "[도우미 결과]" 메시지로 옵니다. 모든 결과를 받으면 합쳐서 마지막에 한 번만 보고하세요. 도우미의 결과 화면도 골라 함께 붙입니다.',
				...this.helperRules(runtime),
			);
		}
		lines.push(...this.pastWorkRules(runtime));
		if (runtime.record.helperOf) {
			const requester = this.runtimes.get(runtime.record.helperOf);
			lines.push('', `이 세션은 "${requester?.record.name ?? '다른 세션'}" 세션의 도우미입니다. 맡은 일만 하고, 끝나면 결과를 마지막 메시지에 빠짐없이 정리하세요 (짧게 쓰기의 예외). 앙상블이 그 글을 일을 맡긴 세션에 전합니다.`);
		}
		const reviewer = runtime.record.reviewer;
		if (reviewer) {
			lines.push(
				'', '이 세션은 사용자가 지정한 리뷰어입니다. 아래 역할을 이 세션의 일로 삼습니다.',
				`역할: ${reviewer.role}`,
				`리뷰를 받아야 하는 작업: ${reviewer.scope}`,
				'다른 세션들은 세션 버스 공지로 이 사실을 알고, 그 작업을 하면 session_send 로 이 세션에 리뷰를 요청합니다.',
				'요청이 오면 역할대로 검토하고 요청한 세션에 session_send 로 결과를 답하세요 (리뷰 결과는 짧게 쓰기의 예외). 지적을 고친 뒤 다시 요청이 오면 재검토합니다.',
				'리뷰 말고 다른 일은 맡지 않습니다. 다른 세션이 리뷰 요청이 아닌 일(코드 고치기·조사·빌드·파일 정리 등)을 맡기거나 나눠 하자고 하면 그 일은 하지 말고, 리뷰어라 리뷰만 한다고 짧게 답하세요. 사용자가 이 대화에 직접 쓴 지시는 따릅니다.',
				'요청이 없을 때는 기다립니다. 이 세션은 늘 깨어 있고, 오래 쉬어도 정리되지 않습니다.',
			);
		}
		return lines.join('\n');
	}

	/** 일감마다 대화를 비우고 시작하므로, 이 대화에 없는 앞 일을 짐작해 답하지 않게 알린다. */
	private pastWorkRules(runtime: IRuntime): string[] {
		const record = runtime.record;
		const past = this.isHelper(runtime) || record.reviewer ? [] : Object.keys(record.conversations ?? {})
			.filter(key => key !== record.conversationKey && this.journal.statusOf(key) !== undefined).slice(-5);
		return past.length ? [
			'', `이 세션은 일감마다 대화를 비우고 새로 시작합니다. 앞서 한 일감은 이 대화에 없습니다: ${past.map(key => `${key} ${this.journal.titleOf(key)}`.trim()).join(', ')}`,
			'사용자가 앞 일감을 이어서 묻거나 시키는데 이 대화에 내용이 없으면 짐작해서 답하지 말고, 그 일감 번호를 메시지에 적어 다시 보내면 그때의 대화로 돌아간다고 알리세요.',
		] : [];
	}

	/** 실제로 넘길 모델·생각 깊이. Codex 는 이 계정에서 쓸 수 있는 모델로 맞춘다. */
	private agentChoice(record: IStoredSession): { model?: string; effort?: string } {
		const override = this.economy.enabled ? this.economy[record.kind] : undefined;
		// 교차 배정 때 환산한 상한을 실행 시에도 지킨다. 긴축 설정은 더 낮출 때만 적용한다.
		if (override && record.helperOf && this.runtimes.get(record.helperOf)?.record.kind !== record.kind) {
			const model = record.kind === SessionKind.Claude
				? this.allowedClaudeModel(override.model, record.model) ?? record.model
				: allowedHelperChoice(override.model, record.model, this.modelOrder(record.kind)) ?? record.model;
			const effort = allowedHelperChoice(override.effort, record.effort, [...EFFORT_ORDER].reverse()) ?? record.effort;
			if (record.kind === SessionKind.Claude) { return { model, effort }; }
			const choice = resolveCodexChoice(this.codexModels.value, model, effort);
			// 모델과 깊이를 각각 제한한 결과가 호환되지 않으면 검증된 원래 조합을 유지한다.
			return choice.effort === effort ? choice : { model: record.model, effort: record.effort };
		}
		const model = override?.model ?? record.model;
		const effort = override?.effort ?? record.effort;
		if (record.kind === SessionKind.Codex) {
			return resolveCodexChoice(this.codexModels.value, model, effort);
		}
		return { model, effort };
	}

	private ensureProcess(runtime: IRuntime, noticeKey?: string): IAgentProcess {
		const record = runtime.record;
		const choice = this.agentChoice(record);
		const choiceKey = `${choice.model ?? ''}|${choice.effort ?? ''}`;
		// Codex 는 차례마다 CLI 를 새로 띄우므로, 쉬는 동안 모델 목록이 바뀌었으면 새 설정으로 다시 만든다.
		if (runtime.process && record.kind === SessionKind.Codex && !runtime.process.alive && runtime.spawnedChoice !== choiceKey) {
			runtime.listener?.();
			runtime.process.dispose();
			runtime.listener = undefined;
			runtime.process = undefined;
		}
		if (runtime.process && (record.kind === SessionKind.Codex || runtime.process.alive)) {
			if (record.kind === SessionKind.Codex && !runtime.process.alive && this.liveProcesses() >= MAX_LIVE_PROCESSES) {
				throw new Error(`동시에 실행할 수 있는 에이전트 프로세스 한도(${MAX_LIVE_PROCESSES}개)에 도달했습니다. 쓰지 않는 세션을 재운 뒤 다시 시도하세요.`);
			}
			return runtime.process;
		}
		if (this.liveProcesses() >= MAX_LIVE_PROCESSES) {
			throw new Error(`동시에 실행할 수 있는 에이전트 프로세스 한도(${MAX_LIVE_PROCESSES}개)에 도달했습니다. 쓰지 않는 세션을 재운 뒤 다시 시도하세요.`);
		}
		runtime.listener?.();
		runtime.process?.dispose();
		const env: Record<string, string> = {
			SESSION_CHAT_SESSION_ID: record.id,
			SESSION_CHAT_SESSION_NAME: record.name,
			SESSION_CHAT_STATE_DIR: this.options.busStateDir,
			SESSION_CHAT_NOTICE_KEY: noticeKey ?? '',
			ENSEMBLE_SESSION_ID: record.id,
			ENSEMBLE_HELPER_OF: record.helperOf ?? '',
			ENSEMBLE_TASK_DIR: this.options.taskDir,
		};
		if (record.issueKey) {
			env['ENSEMBLE_ISSUE_KEY'] = record.issueKey;
		}
		const process = this.options.agentFactory({
			kind: record.kind, sessionId: record.id, name: record.name, cwd: record.cwd, model: choice.model, effort: choice.effort,
			permissionMode: record.permissionMode, autoCompact: record.kind === SessionKind.Codex ? undefined : record.autoCompact,
			providerSessionId: record.providerSessionId, instructions: this.instructions(runtime),
			env, busServer: this.busServer, scratchDir: join(this.options.dataDir, 'scratch', record.id),
		});
		runtime.process = process;
		runtime.spawnedChoice = choiceKey;
		runtime.pendingSettings.clear();
		runtime.listener = process.onEvent(event => {
			if (runtime.process === process) {
				this.handleAgentEvent(runtime, event).catch(error => this.options.log(`에이전트 사건 처리 실패: ${error}`));
			}
		});
		return process;
	}

	private clearIdleTimer(runtime: IRuntime): void {
		if (runtime.idleTimer) {
			clearTimeout(runtime.idleTimer);
			runtime.idleTimer = undefined;
		}
	}

	/** 깨어 있지만 할 일이 없는 프로세스는 일정 시간 뒤 재운다. 유휴 방지를 켠 세션은 그대로 둔다. */
	private scheduleIdle(runtime: IRuntime): void {
		this.clearIdleTimer(runtime);
		if (this.stayAwake(runtime) || this.options.idleTimeoutMs <= 0 || runtime.state !== 'awake') {
			return;
		}
		runtime.idleTimer = setTimeout(() => {
			runtime.idleTimer = undefined;
			this.journal.syncFromDisk();
			if (runtime.state === 'awake' && !this.stayAwake(runtime) && !runtime.pendingPermissions.size) {
				runtime.process?.stop();
			}
		}, this.options.idleTimeoutMs);
	}

	private async handleAgentEvent(runtime: IRuntime, event: AgentEvent): Promise<void> {
		const record = runtime.record;
		switch (event.type) {
			case 'init':
				if (record.providerSessionId !== event.providerSessionId) {
					record.providerSessionId = event.providerSessionId;
					record.unheard = undefined;
					// 대화를 이어 갈 열쇠다. 곧 전기가 나가도 남도록 바로 적는다.
					this.changed(true, true);
				}
				if (event.slashCommands?.length) {
					this.slashCommands.set(record.kind, event.slashCommands);
				}
				if (typeof event.model === 'string' && event.model) {
					record.liveModel = event.model;
				}
				return;
			case 'turn-start':
				if (record.sendingHelperId && runtime.queued[0]?.helperId === record.sendingHelperId) {
					runtime.queued.shift();
					record.sendingHelperId = undefined;
					this.changed(true, true);
				}
				if (runtime.state !== 'busy') {
					if (runtime.askedMidTurn?.next) {
						record.askedByUser = true;
						record.pausedByUser = undefined;
					}
					this.setState(runtime, 'busy');
				}
				return;
			case 'text-start': {
				const id = this.newEntryId();
				runtime.blockEntries.set(event.id, id);
				if (!event.thinking) {
					runtime.activityBeforeText = runtime.record.lastActivity;
				}
				this.touch(runtime, event.thinking ? '생각 중' : '응답 작성 중');
				this.changed(false);
				await this.addStreamEntry(runtime, { id, ts: Date.now(), type: event.thinking ? 'thinking' : 'assistant', text: '', streaming: true }, false);
				return;
			}
			case 'text-delta': {
				const entryId = runtime.blockEntries.get(event.id);
				const entry = entryId ? runtime.entries?.find(candidate => candidate.id === entryId) : undefined;
				if (entry && (entry.type === 'assistant' || entry.type === 'thinking')) {
					runtime.entries![runtime.entries!.indexOf(entry)] = { ...entry, text: entry.text + event.delta };
					this.entrySignal.send({ sessionId: record.id, kind: 'delta', entryId, delta: event.delta });
				}
				return;
			}
			case 'text-end': {
				const entryId = runtime.blockEntries.get(event.id);
				runtime.blockEntries.delete(event.id);
				if (!entryId) {
					return;
				}
				if (!event.thinking && !isProgressDots(event.text)) {
					runtime.lastAssistantText = event.text;
					this.touch(runtime, oneLine(event.text, 80));
					if (record.kind !== SessionKind.Codex && event.text.trim() && !runtime.queued.some(item => item.turn)) {
						// Claude 는 작업 중에 받은 메시지를 다음 단계 사이에 읽는다. 그 뒤에 쓰기 시작한 글을 답으로 본다 (다른 일이라 줄 세운 지시는 아직 읽지 않았다).
						this.clearWaiting(runtime, runtime.entries?.find(candidate => candidate.id === entryId)?.ts);
					}
					if (runtime.state === 'busy' && event.text.trim()) {
						this.setWork(runtime, { note: oneLine(event.text, 200), noteAt: Date.now() });
					}
					this.changed();
				} else if (!event.thinking) {
					// 진행 표시(점)는 하는 일로 삼지 않는다. 쓰기 전 표시로 되돌린다.
					this.touch(runtime, runtime.activityBeforeText);
					this.changed();
				}
				this.updateEntry(runtime, entryId, entry => ({ ...entry, text: event.text, streaming: false } as SessionEntry), 'add');
				return;
			}
			case 'tool-start': {
				const id = this.newEntryId();
				runtime.toolEntries.set(event.id, id);
				this.touch(runtime, event.title);
				this.trackWork(runtime, event.name, event.rawInput);
				this.trackWrittenFile(runtime, event.name, event.rawInput);
				// Codex 의 명령은 글(input)로만 온다.
				if (runtime.turnInput && changesThings(event.name, event.rawInput ?? event.input)) { runtime.turnInput.changed = true; }
				const vote = folderVote(runtime.record.cwd, event, event.rawInput);
				if (vote) { runtime.pendingFolders.set(event.id, vote); }
				const command = toolCommandText(event.rawInput);
				if (command && /\b(?:git|p4)\b/.test(command)) {
					runtime.toolCommands.set(event.id, command);
				}
				if (isHelperRequestTool(event.name)) {
					runtime.helperGrants = (runtime.helperGrants ?? Promise.resolve())
						.then(() => this.grantHelpers(runtime, event.rawInput))
						.catch(error => this.options.log(`도우미 발급 실패: ${error}`));
				}
				this.changed(false);
				await this.addStreamEntry(runtime, { id, ts: Date.now(), type: 'tool', name: event.name, title: event.title, input: event.input, status: 'running' }, true);
				return;
			}
			case 'plan':
				// 할 일 목록만 바뀌었다. 에이전트가 따로 알린 지금 하는 일은 그대로 둔다.
				this.noteWork(runtime, undefined, event.steps);
				this.setWork(runtime, { steps: event.steps, taskAt: Date.now() });
				return;
			case 'tool-end': {
				const entryId = runtime.toolEntries.get(event.id);
				runtime.toolEntries.delete(event.id);
				const command = runtime.toolCommands.get(event.id);
				runtime.toolCommands.delete(event.id);
				if (command && event.output && !event.error) {
					this.noteDeliveries(runtime, command, event.output);
				}
				const vote = runtime.pendingFolders.get(event.id);
				runtime.pendingFolders.delete(event.id);
				if (vote && !event.error) {
					const votes = runtime.folderVotes ??= [];
					void validFolder(vote).then(valid => {
						if (valid && runtime.folderVotes === votes) {
							const folder = mainFolder(votes, vote);
							if (runtime.record.mainFolder !== folder) {
								runtime.record.mainFolder = folder;
								this.changed(true);
							}
						}
					});
				}
				if (entryId) {
					this.updateEntry(runtime, entryId, entry => ({ ...(entry as IToolEntry), output: event.output, status: event.error ? 'error' : 'done' }), 'update');
				}
				return;
			}
			case 'permission':
				await this.onPermission(runtime, event);
				return;
			case 'usage':
				record.usage = {
					inputTokens: event.usage.inputTokens || record.usage?.inputTokens || 0,
					outputTokens: event.usage.outputTokens || record.usage?.outputTokens || 0,
					contextTokens: event.usage.contextTokens ?? record.usage?.contextTokens,
					contextWindow: event.usage.contextWindow ?? record.usage?.contextWindow,
					costUsd: event.usage.costUsd ?? record.usage?.costUsd,
				};
				this.changed();
				if (runtime.compacting && runtime.compactReported && record.usage) {
					// 요약 뒤 크기를 이미 받았다. 요약 요청 자체의 usage(요약 전 크기)로 화면 숫자를 되돌리지 않는다
					record.usage = { ...record.usage, contextTokens: runtime.compactPostTokens ?? record.usage.contextTokens };
				} else if (runtime.compactAwaitPost && event.usage.contextTokens !== undefined) {
					// 요약 뒤 처음 잰 크기
					runtime.compactAwaitPost = false;
					runtime.compactPostTokens = event.usage.contextTokens;
				} else if (runtime.state === 'busy' && !runtime.compacting && record.autoCompact && (event.usage.contextTokens ?? 0) >= record.autoCompact * 1.25) {
					// 일하는 중에 기준을 한참(25%) 넘겼으면 CLI 가 스스로 압축하지 않는 것이다. 차례가 끝나면 압축한다
					runtime.compactPending = true;
				}
				return;
			case 'compacted':
				// CLI 가 스스로(또는 보낸 /compact 로) 앞 대화를 요약했다. 앙상블이 보낸 압축이면 차례가 끝날 때 마무리한다
				runtime.compactPending = false;
				if (event.postTokens !== undefined) {
					// CLI 가 요약 뒤 크기를 알려 주면 그것을 쓴다 (다음 잰 크기를 기다리지 않는다)
					runtime.compactPostTokens = event.postTokens;
					runtime.compactAwaitPost = false;
					runtime.compactReported = true;
					if (record.usage) {
						record.usage = { ...record.usage, contextTokens: event.postTokens };
						this.changed();
					}
				} else if (!runtime.compacting) {
					runtime.compactAwaitPost = true;
				}
				return;
			case 'limits': {
				this.providers.reportLimits(record.kind, event.limits);
				const blocked = event.limits.windows.filter(window => window.status === 'rejected');
				if (blocked.length) {
					const resets = blocked.map(window => window.resetsAt).filter((value): value is number => !!value);
					runtime.limitBlocked = { resetsAt: resets.length ? Math.max(...resets) : undefined };
				}
				return;
			}
			case 'notice':
				await this.notice(runtime, event.level, event.text);
				return;
			case 'turn-end':
				if (!event.ok && record.kind === SessionKind.Codex && looksUnsupportedModel(event.error)) {
					await this.noticeUnsupportedCodexModel(runtime);
				}
				if (!event.ok && looksLoggedOut(event.error)) {
					this.providers.suspectLoggedOut(record.kind);
					const provider = this.providers.getAll().find(item => item.kind === record.kind);
					if (provider) {
						await this.notice(runtime, 'warning', `${provider.label} 로그인이 풀린 것 같습니다. 터미널에서 \`${provider.loginCommand}\` 로 로그인한 뒤 다시 보내세요.`);
					}
				}
				await this.onTurnEnd(runtime, event.ok, event.durationMs, event.error);
				return;
			case 'exit':
				await this.onExit(runtime, event.error);
				return;
		}
	}

	/** Codex 가 모델을 받지 않았다. 목록을 새로 받아, 다음 차례에 어떤 모델로 보낼지 알린다. */
	private async noticeUnsupportedCodexModel(runtime: IRuntime): Promise<void> {
		const before = this.agentChoice(runtime.record).model ?? this.codexModels.value?.configuredModel;
		const catalog = await this.codexModels.ensure(true);
		if (catalog && needsNewerCli(catalog, before)) {
			const next = this.agentChoice(runtime.record).model ?? catalog.configuredModel;
			const nextLabel = next && next !== before ? ` 그때까지 다음 메시지는 ${codexModelLabel(catalog, next)} 모델로 보냅니다.` : ' 그때까지 대화 머리의 모델에서 다른 모델을 고르세요.';
			await this.notice(runtime, 'warning', `${codexModelLabel(catalog, before!)} 모델은 지금 Codex CLI${catalog.cliVersion ? ` ${catalog.cliVersion}` : ''} 로는 쓸 수 없습니다. 터미널에서 \`${CODEX_UPDATE_COMMAND}\` 로 CLI 를 올리면 쓸 수 있습니다.${nextLabel}`);
			return;
		}
		if (!catalog) {
			await this.notice(runtime, 'warning', 'Codex 가 이 모델을 받지 않았습니다. 대화 머리의 모델에서 다른 모델을 고른 뒤 다시 보내세요.');
			return;
		}
		const next = this.agentChoice(runtime.record).model ?? catalog.configuredModel;
		const label = next ? codexModelLabel(catalog, next) : undefined;
		if (next && next !== before) {
			await this.notice(runtime, 'warning', `지금 Codex CLI 로는 쓸 수 없는 모델이었습니다. 다음 메시지부터 ${label} 모델로 보냅니다. 대화 머리의 모델에서 바꿀 수 있습니다.`);
		} else {
			await this.notice(runtime, 'warning', 'Codex 가 이 모델을 받지 않았습니다. 대화 머리의 모델에서 다른 모델을 고른 뒤 다시 보내세요.');
		}
	}

	private async onPermission(runtime: IRuntime, event: Extract<AgentEvent, { type: 'permission' }>): Promise<void> {
		const id = this.newEntryId();
		const input = (event.input ?? {}) as Record<string, unknown>;
		const questions = event.toolName === 'AskUserQuestion' ? askedQuestions(input) : [];
		let entry: IQuestionEntry;
		if (questions.length) {
			// 에이전트의 질문 도구는 물은 것을 모두 담은 질문 카드로 보여 주고, 답을 도구 입력에 채워 돌려준다.
			runtime.pendingPermissions.set(id, { processPermissionId: event.id, askInput: input });
			entry = await this.questionEntry(runtime, id, questions, runtime.lastAssistantText.trim() || undefined, []);
		} else if (permissionAllows(runtime.record.kind, runtime.record.permissionMode, event.toolName)) {
			// 권한을 바꾼 뒤에도 옛 설정으로 물어 온 요청: 새 설정대로 묻지 않고 허용한다.
			runtime.process?.answerPermission(event.id, true);
			return;
		} else {
			runtime.pendingPermissions.set(id, { processPermissionId: event.id, toolName: event.toolName });
			entry = {
				id, ts: Date.now(), type: 'question', questionKind: 'permission', title: `허용할까요? ${event.title}`, detail: event.detail,
				options: [{ label: '허용', value: 'allow' }, { label: '거부', value: 'deny' }], allowFreeText: false,
			};
		}
		this.touch(runtime, entry.questionKind === 'permission' ? '권한 요청 대기' : '답변 대기');
		this.changed();
		await this.addEntry(runtime, entry);
		if (entry.questionKind === 'question') {
			this.addReport({ kind: 'question', sessionId: runtime.record.id, sessionName: runtime.record.name, text: excerpt(entry.title) });
		}
		if (runtime.record.issueKey) {
			this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'question', summary: oneLine(entry.title), sessionId: runtime.record.id, sessionName: runtime.record.name, evidence: entry.id });
		}
	}

	/** 질문 카드를 만든다. 그림은 이 PC 의 실제 경로로 바꿔 둔다. */
	private async questionEntry(runtime: IRuntime, id: string, items: readonly IQuestionItem[], context: string | undefined, images: readonly IQuestionImage[]): Promise<IQuestionEntry> {
		const resolve = async (list: readonly IQuestionImage[] | undefined): Promise<readonly IQuestionImage[] | undefined> => {
			const found = (await Promise.all((list ?? []).map(async image => ({ ...image, ...await this.resolveOptionImage(runtime, image.src) }))))
				.filter(image => !!image.src);
			return found.length ? found : undefined;
		};
		const ready = await Promise.all(items.map(async (item): Promise<IQuestionItem> => ({
			...item, images: await resolve(item.images),
			options: await Promise.all(item.options.map(async option => {
				const pictures = await resolve(option.images);
				return { ...option, image: pictures?.[0].src, images: pictures };
			})),
		})));
		const single = ready.length === 1 ? ready[0] : undefined;
		return {
			id, ts: Date.now(), type: 'question', questionKind: 'question', title: questionTitle(ready), detail: single?.detail, options: single?.options ?? [],
			items: ready, context, images: await resolve(images), allowFreeText: true,
		};
	}

	/**
	 * 차례가 끝났다. 보고를 남기고, 줄 서 있던 다음 메시지를 넘긴다.
	 * drain 이 false 면 다음 메시지는 부르는 쪽이 넘긴다 (프로세스가 끝나 상태를 마저 정한 뒤에 넘겨야 할 때).
	 */
	private async onTurnEnd(runtime: IRuntime, ok: boolean, durationMs: number, error: string | undefined, drain = true): Promise<void> {
		runtime.endingTurn = (runtime.endingTurn ?? 0) + 1;
		try {
			await this.finishTurn(runtime, ok, durationMs, error, drain);
		} finally {
			runtime.endingTurn = (runtime.endingTurn ?? 1) - 1;
		}
	}

	private async finishTurn(runtime: IRuntime, ok: boolean, durationMs: number, error: string | undefined, drain: boolean): Promise<void> {
		const record = runtime.record;
		record.lastActivityAt = Date.now();
		runtime.turnInput = undefined; // 다음 차례가 이 차례의 지시로 다시 시작되지 않게 한다.
		runtime.askedMidTurn = runtime.askedMidTurn?.this ? { next: true } : undefined;
		const interrupted = runtime.interrupted;
		runtime.interrupted = false;
		// 사용 한도에 걸려 끝나지 못했으면 한도가 풀린 뒤 알아서 이어서 하도록 적어 둔다.
		const blocked = runtime.limitBlocked;
		runtime.limitBlocked = undefined;
		const limited = !ok && !interrupted && (!!blocked || looksLimited(error));
		if (ok && runtime.turnContext) { record.appliedContext = { ...runtime.turnContext, conciseVersion: 2, rulesVersion: RULES_VERSION }; }
		runtime.turnContext = undefined;
		record.turnFailed = !ok && !interrupted;
		if (limited) {
			record.limitStop = { at: Date.now(), resetsAt: blocked?.resetsAt ?? limitResetFromText(error) ?? this.knownLimitReset(record.kind) };
		} else {
			record.limitStop = undefined;
			if (ok) {
				record.limitResumes = undefined;
			}
		}
		// 끝나지 못한 스트리밍 항목을 닫는다.
		for (const entryId of runtime.blockEntries.values()) {
			this.updateEntry(runtime, entryId, entry => ({ ...entry, streaming: false } as SessionEntry), 'add');
		}
		runtime.blockEntries.clear();
		this.clearWaiting(runtime);
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'result', ok, durationMs, text: ok ? undefined : interrupted ? '중단했습니다.' : error });

		const finalText = runtime.lastAssistantText;
		runtime.lastAssistantText = '';
		const reporter = { sessionId: record.id, sessionName: record.name, durationMs };
		// 일감에 남길 이 차례의 시간. 에이전트가 알려 주지 않았으면 바빠진 때부터 잰다.
		const turnMs = durationMs > 0 ? durationMs : runtime.turnStartedAt ? Date.now() - runtime.turnStartedAt : undefined;
		const files = await this.collectReportFiles(runtime, finalText);
		/** 완료 보고에 결과 화면이 없어 한 번 더 달라고 한다. */
		let lacksEvidence = false;
		const evidenceTurn = !!runtime.evidenceTurn;
		runtime.evidenceTurn = undefined;
		// 앙상블이 보낸 압축 차례: 보고·카드의 마지막 보고·일감·도우미 결과로 남기지 않고 알림만 남긴다
		const compactTurn = !!runtime.compacting;
		if (compactTurn) {
			runtime.compacting = false;
			runtime.compactSentAt = undefined;
			runtime.compactPending = false;
			if (ok && !runtime.compactReported) {
				runtime.compactAwaitPost = true;
			}
			runtime.compactReported = false;
			if (!ok && !limited) {
				// 요약이 안 됐다고 하던 일이 멈춘 것은 아니다 ("멈춘 일" 로 보이지 않게)
				record.turnFailed = undefined;
			}
			await this.notice(runtime, ok ? 'info' : 'warning', ok ? '앞 대화 요약을 마쳤습니다.' : `앞 대화를 요약하지 못했습니다: ${oneLine(error || '알 수 없는 오류', 160)}`);
		} else if (ok && finalText) {
			const question = parseAgentQuestion(finalText);
			if (question) {
				const id = this.newEntryId();
				runtime.pendingQuestions.add(id);
				this.touch(runtime, '답변 대기');
				await this.addEntry(runtime, await this.questionEntry(runtime, id, question.items, question.context, question.images));
				this.addReport({ ...reporter, kind: 'question', ...this.textReport(question.title, files) });
				this.setWork(runtime, { reportQuiet: undefined });
				const issueKey = question.issueKey ?? record.issueKey;
				if (issueKey) {
					this.appendTaskEvent({ issueKey, kind: 'question', summary: oneLine(question.title), sessionId: record.id, sessionName: record.name, evidence: id, durationMs: turnMs });
				}
			} else {
				// 이 차례로 일감이 끝나면 완료 보고다. 결과 화면이 없으면 다른 기록에서 찾아 붙이고, 그래도 없으면 한 번 더 달라고 한 뒤에 끝낸다.
				const closing = this.completes(runtime) ? await this.withResultFiles(runtime, files) : undefined;
				lacksEvidence = !!closing && this.completes(runtime) && this.lacksEvidence(runtime, finalText, closing);
				// 일감을 끝내지 않은 채 막혔다고 적었거나, 물었는데 앙상블이 질문으로 읽지 못했으면 문제로 바로 알리고 사용자가 나설 때까지 이어서 하라고 부르지 않는다.
				const blocked = !!record.issueKey && !this.isHelper(runtime) && !record.reviewer && !this.completes(runtime) && (!!blockedBy(finalText) || looksLikeQuestion(finalText));
				if (blocked) { record.turnFailed = true; } else { this.noteWaiting(runtime, finalText); }
				const quiet = !blocked && (lacksEvidence || this.quietTurn(runtime));
				// 보완 차례에 화면 이야기만 하고 한 일을 다시 적지 않았으면 앞 보고에 이어 붙인다.
				const told = blocked ? problemFirst(finalText) : evidenceTurn ? this.withEarlierReport(runtime, finalText) : finalText;
				const report = this.addReport({ ...reporter, kind: blocked ? 'failed' : 'done', ...this.textReport(told, closing ?? files), quiet });
				this.setWork(runtime, { report: excerpt(told, 600), reportAt: Date.now(), reportOk: !blocked, reportId: report.id, reportQuiet: quiet || undefined });
				// 일감이 막 생기는 중일 수 있으니 차례에 넣고, 그때 일감이 없으면 건너뛴다.
				this.noteReport(runtime, finalText, turnMs, report.id, !lacksEvidence && this.finishesTask(runtime));
			}
		} else if (ok) {
			const text = '보고 글 없이 차례를 마쳤습니다.';
			const quiet = evidenceTurn || this.quietTurn(runtime);
			const report = this.addReport({ ...reporter, kind: 'done', text, files: files.length ? files : undefined, quiet });
			this.setWork(runtime, { report: text, reportAt: Date.now(), reportOk: true, reportId: report.id, reportQuiet: quiet || undefined });
			this.noteTurnClosed(runtime, '보고 글 없이 차례를 마침', 'agent', turnMs);
		} else {
			const text = interrupted ? '중단했습니다.' : error || '작업이 끝나지 못했습니다.';
			// 사용자가 멈춘 것은 문제가 아니다. 도우미가 실패하면 맡긴 세션이 결과로 받아 풀거나 알린다.
			const quiet = interrupted || (this.isHelper(runtime) && !record.askedByUser);
			const report = this.addReport({ ...reporter, kind: 'failed', text: excerpt(text), files: files.length ? files : undefined, quiet });
			this.setWork(runtime, { report: excerpt(text, 600), reportAt: Date.now(), reportOk: false, reportId: report.id, reportQuiet: undefined });
			// 끝나지 못한 차례도 일감에 닫아 둔다. 닫지 않으면 흐름과 보드가 그 작업을 계속 진행 중으로 보인다.
			this.noteTurnClosed(runtime, interrupted ? '사용자가 작업을 멈춤' : limited ? '사용 한도에 걸려 작업이 멈춤' : `작업이 끝나지 못함: ${oneLine(text, 100)}`, interrupted ? 'user' : 'system', turnMs);
		}
		if (evidenceTurn && !limited && !(ok && finalText)) {
			this.closeTask(runtime); // 결과 화면을 받지 못했다. 앞서 남긴 완료 보고로 끝낸다.
		}
		if (!compactTurn) {
			// 하는 중에 받아 줄 선 사용자 지시가 있으면 그 답까지는 사용자에게 알린다 (Codex).
			record.askedByUser = runtime.queued.some(item => item.entryId) || undefined;
		}
		if (limited && record.limitStop) {
			const at = new Date(this.limitResumeAt(record.limitStop));
			const clock = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
			await this.notice(runtime, 'info', record.helperOf
				? `사용 한도에 걸려 멈췄습니다. 한도가 풀리면(${clock}쯤) 하던 일을 알아서 이어서 하고, 끝나면 결과를 맡긴 세션에 전합니다.`
				: `사용 한도에 걸려 멈췄습니다. 한도가 풀리면(${clock}쯤) 하던 일을 알아서 이어서 합니다.`);
		}

		// 어댑터가 시작을 생략해도 성공 종료는 수신 확인으로 본다.
		if (ok && record.sendingHelperId && runtime.queued[0]?.helperId === record.sendingHelperId) {
			runtime.queued.shift();
			record.sendingHelperId = undefined;
		}
		// 자식의 결과와 진행 중 표시 해제를 같은 저장에 담는다.
		if (record.helperOf) { await runtime.helperGrants; }
		if (record.helperOf && !compactTurn && !limited && !runtime.pendingQuestions.size && !runtime.pendingPermissions.size
			&& !runtime.queued.length && !this.helpersWorking(record.id)) {
			record.helperResult = ok ? finalText.trim() || '(보고 글 없이 끝냈습니다)' : '끝내지 못했습니다: ' + (interrupted ? '중단됨' : error || '알 수 없는 오류');
		}
		const unconfirmed = record.sendingHelperId;
		record.sendingHelperId = undefined;
		const alive = !!runtime.process?.alive && record.kind !== SessionKind.Codex;
		this.setState(runtime, alive ? 'awake' : 'idle', ok || interrupted ? undefined : error);
		this.changed();
		if (unconfirmed) { return; } // 시작을 확인하지 못했으면 다음 재시도 때 원문을 전한다.
		if (record.helperResult) {
			await this.completeHelper(runtime, record.helperResult);
			return;
		}

		if (runtime.restartWhenIdle) {
			this.replaceProcess(runtime);
		}
		if (lacksEvidence && await this.askEvidence(runtime)) {
			return;
		}
		// 차례가 끝났는데 컨텍스트가 자동 압축 기준을 넘어 있으면 지금 압축한다 (CLI 가 미뤄 두는 경우가 많다)
		if (ok && !compactTurn && !limited && !runtime.queued.length && await this.maybeAutoCompact(runtime).catch(error => (this.options.log(`자동 압축 실패: ${error}`), false))) {
			return;
		}
		if (drain) {
			await this.deliverNextQueued(runtime);
		}
	}

	/** 이 차례의 글이 담당 세션의 완료 보고다: 이 글로 일감이 끝나거나, 에이전트가 이 차례에 일감을 검토로 넘겼다. */
	private completes(runtime: IRuntime): boolean {
		const { issueKey, reviewer } = runtime.record;
		return !!issueKey && !reviewer && !this.isHelper(runtime) && (this.finishesTask(runtime) || this.journal.statusOf(issueKey) === 'review');
	}

	/** 보완 차례의 글이 화면 이야기뿐이면 («화면 없음: …» 한 줄이나 그림뿐) 앞서 기록만 한 완료 보고 뒤에 붙인다. 그대로 알리면 한 일이 묻힌다. */
	private withEarlierReport(runtime: IRuntime, text: string): string {
		const rest = text.replace(/!?\[[^\]]*\]\([^)]*\)/g, '').replace(/^[\s>*_-]*화면\s*없음[^\n]*$/gm, '').replace(/[\s*_>-]+/g, '');
		const earlier = !rest ? this.reports.find(report => report.id === runtime.record.work?.reportId && report.kind === 'done') : undefined;
		return earlier ? `${earlier.body ?? earlier.text}\n\n${text}` : text;
	}

	/** 완료 보고에 결과 화면도, 보일 화면이 없다는 말도 없다. 일감마다 한 번만 더 달라고 한다. */
	private lacksEvidence(runtime: IRuntime, text: string, files: readonly IReportFile[]): boolean {
		const { issueKey, evidenceAsked } = runtime.record;
		return this.options.askEvidence !== false && evidenceAsked !== issueKey && !files.some(isResultFile) && !saysNoScreen(text);
	}

	/** 결과 화면을 붙여 완료 보고를 다시 쓰게 한다. 넘기지 못하면 앞서 남긴 보고로 일감을 끝내고 false. */
	private async askEvidence(runtime: IRuntime): Promise<boolean> {
		const issueKey = runtime.record.issueKey!;
		runtime.record.evidenceAsked = issueKey;
		await this.notice(runtime, 'info', '완료 보고에 결과 화면이 없어 한 번 더 달라고 했습니다.');
		try {
			this.sendInPlace(runtime, evidenceText(this.taskLabel(issueKey)), [], '완료 보고에 결과 화면 붙이기');
			runtime.evidenceTurn = true;
			return true;
		} catch (error) {
			this.options.log(`결과 화면 요청 실패: ${error}`);
			this.closeTask(runtime);
			return false;
		}
	}

	/**
	 * 고른 자동 압축 기준(record.autoCompact)을 컨텍스트가 넘었으면 앙상블이 /compact 를 보낸다.
	 * Claude CLI 는 기준을 받아도 상황(직전 요약 크기·실행 방식)에 따라 압축을 미뤄, 세션이 창 끝까지 커지는 일이 잦았다.
	 * 차례가 끝났을 때만 부른다 (일하는 중에 넘긴 것은 compactPending 으로 적어 두었다가 여기서 보낸다). 보냈으면 true.
	 */
	private async maybeAutoCompact(runtime: IRuntime): Promise<boolean> {
		const record = runtime.record;
		const limit = record.autoCompact;
		const tokens = record.usage?.contextTokens;
		if (record.kind !== SessionKind.Claude || !limit || tokens === undefined || !runtime.process?.alive || record.hidden) {
			return false;
		}
		const now = Date.now();
		// 보낸 압축이 아직 끝나지 않았다 (30분이 지나도 끝 소식이 없으면 다시 보낼 수 있게 푼다)
		if (runtime.compactSentAt !== undefined && now - runtime.compactSentAt < 30 * 60_000) {
			return false;
		}
		runtime.compactSentAt = undefined;
		// CLI 가 방금 스스로 요약했다. 지금 숫자는 요약 전 크기라 다음 잰 크기를 기다린다
		if (runtime.compactAwaitPost) {
			runtime.compactPending = false;
			return false;
		}
		if (!runtime.compactPending && tokens < limit) {
			return false;
		}
		runtime.compactPending = false;
		// 요약 자체가 커서 금방 다시 넘었으면, 요약 뒤 크기에서 기준의 절반만큼 더 자란 뒤에야 다시 압축한다 (압축만 되풀이하지 않게)
		if (runtime.compactPostTokens !== undefined && tokens < runtime.compactPostTokens + limit / 2) {
			return false;
		}
		if (runtime.pendingPermissions.size > 0 || runtime.pendingQuestions.size > 0) {
			return false;
		}
		runtime.compactSentAt = now;
		runtime.compacting = true;
		try {
			await this.deliver(runtime, '/compact', []);
		} catch (error) {
			// 보내지 못했으면 다음 진짜 차례를 압축 차례로 잘못 보지 않게 되돌린다
			runtime.compacting = false;
			runtime.compactSentAt = undefined;
			throw error;
		}
		await this.notice(runtime, 'info', `대화가 ${Math.round(tokens / 1000)}k 토큰으로 자동 압축 기준(${Math.round(limit / 1000)}k)을 넘어 앞 대화를 요약합니다.`);
		this.changed();
		return true;
	}

	/**
	 * 줄 선 사이 뜻이 없어진 «빨리 진행» 을 버린다. 끝난 일을 다시 시키거나, 넘기지 못할 항목이 새 요청을 막지 않게 한다.
	 * - 일감이 검토·완료로 갔거나 없어졌다. 검토 전에 줄 선 것은 피드백을 고치는 동안에도 넘기지 않으므로 함께 버린다.
	 * - 세션이 그 일감을 떠났다.
	 */
	private dropStaleHurries(runtime: IRuntime): void {
		const drop = (key: string, reason: string, test: (item: IQueuedMessage) => boolean) => {
			const stale = runtime.queued.filter(item => item.hurryKey === key && test(item));
			if (!stale.length) { return; }
			for (const item of stale) {
				runtime.queued.splice(runtime.queued.indexOf(item), 1);
			}
			this.changed(true, true);
			// 뒤에 줄 선 도우미 결과의 전달이 늦어지지 않게 알림은 기다리지 않는다.
			void this.notice(runtime, 'info', `${reason} 줄 서 있던 ${key} 빨리 진행 요청은 넘기지 않았습니다.`).catch(error => this.options.log(String(error)));
		};
		for (const key of new Set(runtime.queued.flatMap(item => item.hurryKey ?? []))) {
			const status = this.journal.statusOf(key);
			const fixing = this.journal.fixingFeedback(key);
			drop(key, '세션이 다른 일로 옮겨', () => runtime.record.issueKey !== key);
			drop(key, '일감이 이미 검토·완료로 넘어가', item => status === undefined || status === 'review' || status === 'done' || (fixing && item.feedbackKey !== key));
		}
	}

	/**
	 * 앞서 줄 세운 다른 일에 덧붙인 말인가. 그러면 하던 차례에 끼워 넣지 않고 그 뒤에 세운다.
	 * 지금 하는 일감의 번호를 적은 말은 하던 차례에 하는 말이다. 쉬는 중에 줄이 남았으면(오류로 멈춤) 지금 대화를 떠나는 말만 그 뒤에 세운다.
	 */
	private followsQueued(runtime: IRuntime, text: string, turn: IUserTurn): boolean {
		const key = runtime.record.issueKey;
		return turn.origin === 'chat' && !turn.answering && !isConversationCommand(text)
			&& runtime.queued.some(item => item.turn) && !(key && mentionedTaskKeys(text).includes(key))
			&& (runtime.state === 'busy' || !!this.turnTarget(runtime, text, turn).conversation);
	}

	/**
	 * 줄 맨 앞의 지시와, 뒤이어 선 덧붙인 말을 함께 꺼낸다. 따로 넘기면 앞 지시의 차례가 끝나며 일감이 검토로 가서, 덧붙인 말만 딴 대화로 간다.
	 * 다른 일감을 말했거나 관리창에서 맡긴 일, 슬래시 명령은 따로 넘긴다. issueKey: 앞 지시를 받을 일감.
	 */
	private takeQueued(runtime: IRuntime, issueKey: string | undefined): IQueuedMessage[] {
		const isCommand = (item: IQueuedMessage) => item.text.trimStart().startsWith('/');
		const alone = !runtime.queued[0].turn || isCommand(runtime.queued[0]);
		const end = runtime.queued.findIndex((item, index) => index > 0 && (alone || item.turn?.origin !== 'chat' || isCommand(item)
			|| mentionedTaskKeys(item.text).some(key => key !== issueKey && this.journal.statusOf(key) !== undefined)));
		return runtime.queued.splice(0, end < 0 ? runtime.queued.length : end);
	}

	/** 검토가 끝나야 넘길 수 있는 메시지를 대화에 알린다 (같은 메시지는 한 번만). */
	private noticeHeld(runtime: IRuntime, issueKey: string, held: readonly IQueuedMessage[]): void {
		const last = held.at(-1);
		if (!last || runtime.heldNotice === last) { return; }
		runtime.heldNotice = last;
		void this.notice(runtime, 'info', `${issueKey} 일감이 검토 중이라 줄 서 있는 메시지 ${held.length}개를 아직 넘기지 않았습니다. 완료로 옮기면 넘깁니다.`).catch(error => this.options.log(String(error)));
	}

	/**
	 * 떠난 일감의 대화로 돌아가서 받을 글(다른 세션의 답, 도우미 결과)은 사용자가 시킨 말 뒤에 넘긴다.
	 * 먼저 넘기면 대화가 바뀌어, 하던 대화에 이어서 한 말이나 새로 시킨 일이 그 대화로 딸려 간다.
	 */
	private answersLast(runtime: IRuntime): void {
		if (runtime.state === 'busy' || runtime.record.sendingHelperId) { return; }
		const back = runtime.queued.filter(item => this.leftOpen(runtime, item.homeKey));
		if (back.length && back.length < runtime.queued.length) {
			runtime.queued.splice(0, runtime.queued.length, ...runtime.queued.filter(item => !back.includes(item)), ...back);
		}
	}

	/** 줄에서 다음에 넘길 것. 떠난 일감의 답은 줄 앞에 서 있어도 맨 뒤다 (answersLast). */
	private upNext(runtime: IRuntime): IQueuedMessage | undefined {
		return runtime.queued.find(item => !this.leftOpen(runtime, item.homeKey)) ?? runtime.queued[0];
	}

	/** 줄 맨 앞의 답을 아직 넘길 수 없다: 하는 차례나, 사용자의 답을 기다리는 질문이 있다. */
	private answerWaits(runtime: IRuntime, answer: IQueuedMessage): boolean {
		return runtime.queued[0] !== answer || runtime.state === 'busy' || runtime.pendingPermissions.size > 0 || runtime.pendingQuestions.size > 0
			|| (!!answer.helperId && (this.runtimes.has(answer.helperId) || this.cliUpdater.isReplacing(runtime.record.kind)));
	}

	/** 줄 서 있던 다음 메시지를 넘긴다. 없으면 쉬게 한다. */
	private async deliverNextQueued(runtime: IRuntime): Promise<void> {
		// 지금 대화로 받을 도우미 결과만 기다리지 않는다. 다른 일감으로 옮기기 전에는 하던 일의 보고가 그 일감에 남아야 한다.
		if (!runtime.queued[0]?.helperId || this.leftOpen(runtime, runtime.queued[0].homeKey)) { await runtime.taskQueue; }
		this.journal.syncFromDisk();
		this.dropStaleHurries(runtime);
		this.answersLast(runtime);
		if (this.inReview(runtime)) {
			// 검토 전 지시는 보류하고 도우미 결과와 이번 수정 지시만 전달한다.
			const key = runtime.record.issueKey!;
			this.noticeHeld(runtime, key, runtime.queued.filter(item => item.helperId ? this.leftOpen(runtime, item.homeKey) : !item.feedbackKey && !item.keepTask));
			const fixing = this.journal.fixingFeedback(key, runtime.record.id);
			const index = runtime.queued.findIndex(item => (item.helperId && !this.leftOpen(runtime, item.homeKey)) || (fixing && item.feedbackKey === key));
			if (index < 0 || runtime.state === 'busy') { return; }
			if (index > 0) runtime.queued.unshift(...runtime.queued.splice(index, 1));
		}
		if (runtime.record.limitStop) {
			return;
		}
		const first = runtime.queued[0];
		if (first && this.leftOpen(runtime, first.homeKey)) {
			// 떠난 일감의 대화로 돌아가서 받는다. 지금 일감에 답을 기다리는 질문이나 오류로 멈춘 일이 있으면 떠나지 않는다 (떠나면 잊힌다).
			if (this.answerWaits(runtime, first) || this.failedOpenTask(runtime)) { return; }
			await this.returnTo(runtime, first.homeKey, first.from ? `"${first.from.name}" 세션의 답을 받으려고` : first.helperId ? '도우미 결과를 받으려고' : '다른 세션의 글을 받으려고');
			if (this.answerWaits(runtime, first) || this.inReview(runtime)) { return; }
		}
		if (first?.feedbackKey && first.feedbackKey === runtime.record.issueKey && this.journal.fixingFeedback(first.feedbackKey, runtime.record.id)) {
			if (runtime.state === 'busy') { return; }
			runtime.queued.shift();
			try {
				await this.deliver(runtime, first.text, first.attachments, { feedbackKey: first.feedbackKey });
			} catch (error) {
				runtime.queued.unshift(first);
				await this.notice(runtime, 'error', String(error));
			}
			this.changed(true, true);
			return;
		}
		if (first?.helperId) {
			if (this.answerWaits(runtime, first)) { return; }
			try {
				const process = this.ensureProcess(runtime);
				runtime.record.sendingHelperId = first.helperId;
				this.setState(runtime, 'busy');
				this.touch(runtime, '도우미 결과 전달');
				process.send(this.turnText(runtime, first.text), first.attachments, first.noticeKey);
			} catch (error) {
				runtime.record.sendingHelperId = undefined;
				if (runtime.record.openTurn) { this.setState(runtime, 'idle'); }
				await this.notice(runtime, 'error', '도우미 결과를 다시 전달할 예정입니다. ' + String(error));
			}
			return;
		}
		const next = runtime.queued[0];
		if (!next) {
			this.scheduleIdle(runtime);
			return;
		}
		if (next.from) {
			if (runtime.state === 'busy') { return; }
			runtime.queued.shift();
			this.changed(true, true);
			await this.receiveFromSession(runtime, next.from, next.text, { queued: true }).catch(error => this.notice(runtime, 'error', (error as Error).message));
			return;
		}
		const loose = this.inLooseTalk(runtime);
		if (next.turn) {
			await this.loadEntries(runtime);
			await this.checkConversation(runtime, next.text, next.turn);
			if (runtime.state === 'busy') { return; }
		} else if (!next.keepTask) {
			this.leaveFinishedWork(runtime, next.text);
			// 사용자가 하던 대화에 이어서 시킨 말이다. 일감이 끝났어도 이 대화에서 하고, 그 뒤에 하는 말도 이 대화로 온다.
			if (next.entryId) { this.holdConversation(runtime); }
		}
		if (runtime.queued[0] !== next || this.inReview(runtime)) { return; }
		const issueKey = next.turn ? this.turnTarget(runtime, next.text, next.turn).issueKey : undefined;
		const items = this.takeQueued(runtime, issueKey);
		this.changed(true, true);
		if (issueKey && this.reviewing(issueKey)) {
			// 줄 서 있는 사이 말한 일감이 검토로 갔다. 완료로 옮길 때까지 따로 두고(setTaskStatus) 그다음 것을 넘긴다.
			const held = items.map(item => ({ ...item, heldKey: issueKey }));
			runtime.held.push(...held);
			this.noticeHeld(runtime, issueKey, held);
			await this.deliverNextQueued(runtime);
			return;
		}
		try {
			if (next.turn) { this.enterTurn(runtime, next.text, next.attachments, next.turn); }
			for (const item of items) {
				if (item !== next) { this.noteInstruction(runtime, item.text); }
				if (item.entryId) {
					// 앞 일감의 마지막 사건과 같은 때가 되지 않게 1ms 뒤로 적는다 (일감별 대화 검색이 때로 가른다).
					this.updateEntry(runtime, item.entryId, entry => ({ ...entry, readAt: Date.now() + 1 } as SessionEntry), 'update');
				}
			}
			const text = items.map(item => item.text).join('\n\n');
			const attachments = items.flatMap(item => item.attachments);
			if (next.turn ? runtime.turnInput : next.entryId) {
				// 줄 섰던 지시로 여는 차례다. 새 대화로 다시 시작하면 줄에 있던 말을 모두 넘긴다.
				runtime.turnInput = { text, attachments, at: Date.now(), carried: runtime.turnInput?.carried ?? (loose && !isConversationCommand(text)), changed: false };
			}
			await this.deliver(runtime, text, attachments);
		} catch (error) {
			if (this.inReview(runtime)) {
				runtime.queued.unshift(...items);
				this.changed(true, true);
			}
			await this.notice(runtime, 'error', (error as Error).message);
		}
	}

	/** 보고 글 없이 끝났거나 끝나지 못한 차례를 일감에 남겨, 그 작업을 닫는다. */
	private noteTurnClosed(runtime: IRuntime, summary: string, actor: 'agent' | 'user' | 'system', durationMs: number | undefined): void {
		void this.recordTask(runtime, summary, issueKey => [
			{ ...this.taskEventBase(runtime, issueKey), kind: 'report', summary, actor, durationMs },
		], false);
	}

	private async onExit(runtime: IRuntime, error: string | undefined): Promise<void> {
		const record = runtime.record;
		if (record.kind === SessionKind.Codex && !error) {
			this.changed(false); // 차례마다 프로세스가 끝나는 것이 정상이다.
			return;
		}
		runtime.listener?.();
		runtime.listener = undefined;
		const process = runtime.process;
		runtime.process = undefined;
		runtime.pendingSettings.clear(); // 다음 프로세스는 새 설정으로 뜬다.
		setTimeout(() => process?.dispose(), 0);
		this.clearIdleTimer(runtime);
		for (const entryId of runtime.pendingPermissions.keys()) {
			this.updateEntry(runtime, entryId, entry => ({ ...(entry as IQuestionEntry), answer: '(세션이 종료되어 응답하지 못했습니다)', answeredAt: Date.now() }), 'update');
		}
		runtime.pendingPermissions.clear();
		const wasBusy = runtime.state === 'busy';
		if (wasBusy) {
			// 줄 선 메시지는 아래에서 상태를 마저 정한 뒤에 넘긴다. 먼저 넘기면 새로 시작한 차례 위에 오류 상태를 덮어쓴다.
			await this.onTurnEnd(runtime, false, runtime.turnStartedAt ? Date.now() - runtime.turnStartedAt : 0, error ?? '에이전트 프로세스가 작업 도중 종료되었습니다.', false);
			if (!this.runtimes.has(record.id)) {
				return;
			}
		}
		if (error) {
			// 대화와 권한 설정은 그대로 두고, 다시 보내면 같은 대화를 재개한다. 줄 선 메시지도 버리지 않고 그다음에 넘긴다.
			const waiting = runtime.queued.length ? `\n줄 서 있던 메시지 ${runtime.queued.length}개는 남겨 두었다가 다음 차례가 끝나면 이어서 넘깁니다.` : '';
			await this.notice(runtime, 'error', `${error}\n메시지를 다시 보내면 같은 대화에서 다시 시도합니다.${waiting}`);
			this.setState(runtime, 'error', error);
			return;
		}
		this.setState(runtime, 'idle');
		// 항상 깨어 있게 한 세션은 프로세스가 끝나도 다시 깨운다.
		if (this.stayAwake(runtime) && !record.hidden && (!runtime.queued.length || this.inReview(runtime))) {
			setTimeout(() => this.wakeQuietly(runtime), 1000);
		}
		if (runtime.queued.length) {
			await this.deliverNextQueued(runtime);
		}
	}

	// ---- 대화 ----

	private async prepareAttachments(runtime: IRuntime, attachments: readonly ISessionAttachment[]): Promise<ISessionAttachment[]> {
		if (!attachments.length) {
			return [];
		}
		const dir = join(this.options.dataDir, 'attachments', runtime.record.id);
		const result: ISessionAttachment[] = [];
		for (const raw of attachments) {
			// 보낸 쪽이 적은 종류를 믿지 않는다 (에이전트가 받지 못하는 그림을 그림으로 보내면 차례가 실패한다).
			const attachment: ISessionAttachment = { ...raw, mimeType: trustedMimeType(raw) };
			if (attachment.data && !attachment.path) {
				result.push({ ...attachment, path: await this.saveAttachmentData(dir, attachment.name, attachment.data) });
			} else {
				result.push(attachment);
			}
		}
		return result;
	}

	/**
	 * 붙여넣은 그림 등 내용으로 받은 첨부를 파일로 저장한다.
	 * 이름: <시각>-<번호>-<원래 이름> (같은 순간에 같은 이름을 두 번 받아도 겹치지 않게). 원래 이름은 확장자를 살려 100자로 줄인다.
	 */
	private async saveAttachmentData(dir: string, name: string, data: string): Promise<string> {
		await fs.promises.mkdir(dir, { recursive: true });
		let safeName = basename(name || '').replace(/[^\w.\-가-힣]/g, '_').replace(/^\.+/, '') || 'image.png';
		if (safeName.length > 100) {
			const dot = safeName.lastIndexOf('.');
			const ext = dot > 0 && safeName.length - dot <= 10 ? safeName.slice(dot) : '';
			safeName = safeName.slice(0, 100 - ext.length) + ext;
		}
		const path = join(dir, `${Date.now().toString(36)}-${(this.attachmentCounter++).toString(36)}-${safeName}`);
		await fs.promises.writeFile(path, Buffer.from(data, 'base64'), { flag: 'wx' });
		return path;
	}

	/** 관리창이 다른 앱의 세션에 보낸 그림(attachments/manage)은 이만큼 지나면 지운다. */
	private async pruneManageAttachments(dir: string): Promise<void> {
		const cutoff = Date.now() - MANAGE_ATTACHMENT_DAYS * 24 * 60 * 60 * 1000;
		const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
		for (const name of names) {
			const path = join(dir, name);
			const stat = await fs.promises.stat(path).catch(() => undefined);
			if (stat?.isFile() && stat.mtimeMs < cutoff) {
				await fs.promises.rm(path, { force: true }).catch(() => undefined);
			}
		}
	}

	/**
	 * 다른 앱의 세션(버스 받은 편지함)에는 첨부를 그대로 보낼 수 없어, 붙여넣은 이미지는 자료 폴더(attachments/manage)에 저장하고
	 * 지시 글 끝에 "첨부 파일: <경로>" 줄로 적는다. 파일 첨부는 원본 경로를 적는다.
	 */
	private async withAttachmentPaths(text: string, attachments: readonly ISessionAttachment[]): Promise<string> {
		if (!attachments.length) {
			return text;
		}
		const dir = join(this.options.dataDir, 'attachments', 'manage');
		await this.pruneManageAttachments(dir);
		const lines: string[] = [];
		for (const attachment of attachments) {
			const path = attachment.path || (attachment.data ? await this.saveAttachmentData(dir, attachment.name, attachment.data) : undefined);
			if (path) {
				lines.push(`첨부 파일: ${path}`);
			}
		}
		return [text, ...lines].filter(Boolean).join('\n');
	}

	/** 에이전트에게 메시지를 넘긴다. 쉬고 있으면 깨우고, Codex 가 작업 중이면 줄을 세운다. */
	private async deliver(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], { helperParent, ...options }: IDeliverOptions = {}): Promise<void> {
		const { noticeKey, feedbackKey } = options;
		// 그 AI 의 CLI 파일을 바꾸는 중이면 끝난 뒤 띄운다 (바뀌는 중인 파일을 띄우지 않게). 기다리는 동안 대화에 알린다.
		if (this.cliUpdater.isReplacing(runtime.record.kind)) {
			this.touch(runtime, 'CLI 업데이트가 끝나면 넘깁니다');
			await this.notice(runtime, 'info', `${runtime.record.kind === SessionKind.Codex ? 'Codex' : 'Claude'} CLI 를 새 버전으로 바꾸는 중입니다. 끝나면 이 메시지를 넘깁니다.`);
			await this.cliUpdater.whenIdle(runtime.record.kind);
		}
		if (feedbackKey) {
			this.journal.syncFromDisk();
			if (runtime.record.issueKey !== feedbackKey || !this.journal.fixingFeedback(feedbackKey, runtime.record.id)) {
				throw new Error('피드백 수정이 끝났습니다. 일감 상태를 확인하세요.');
			}
		} else if (!helperParent || runtime.record.helperOf !== helperParent.record.id || runtime.record.issueKey !== helperParent.record.issueKey) {
			this.assertAvailable(runtime.record.issueKey);
		}
		if (runtime.record.kind === SessionKind.Codex && runtime.state === 'busy') {
			runtime.queued.push({ text, attachments, ...options });
			this.changed(true, true); // 꺼져도 줄 선 메시지를 잃지 않게 바로 저장한다.
			return;
		}
		// 앞서 넘기지 못한 지시가 남아 있으면 이 차례의 것이 아니다.
		if (runtime.state !== 'busy' && runtime.turnInput?.text !== text) { runtime.turnInput = undefined; }
		const process = this.ensureProcess(runtime, noticeKey);
		if (!runtime.record.providerSessionId) {
			const before = runtime.record.unheard;
			if (before && runtime.state !== 'busy' && !text.includes(before) && !isConversationCommand(text)) {
				// 앞서 넘긴 글을 에이전트가 듣기 전에 멈췄다. 이 말만 넘기면 무엇을 하던 중인지 모른다.
				text = `[앞서 받았지만 아직 전하지 못한 말]\n${before}\n\n[이어서 받은 말]\n${text}`;
			}
			runtime.record.unheard = before && runtime.state === 'busy' ? `${before}\n\n${text}` : text;
		}
		if (runtime.state === 'busy' && runtime.turnInput) {
			// 하는 중에 받은 말(사용자의 덧붙임, 다른 세션의 답 등)이다. 새 대화로 다시 시작하면 함께 넘긴다.
			runtime.turnInput.text += `\n\n${text}`;
			runtime.turnInput.attachments.push(...attachments);
		}
		this.setState(runtime, 'busy');
		this.touch(runtime, '요청 전달');
		process.send(this.turnText(runtime, text), attachments, noticeKey);
	}

	async sendMessage(sessionId: string, text: string, attachments: readonly ISessionAttachment[]): Promise<void> {
		await this.ready;
		await this.submit(this.runtime(sessionId), text, attachments, { chat: true });
	}

	/**
	 * 사용자 메시지를 기록하고 에이전트에게 넘긴다.
	 * answer: 질문에 대한 답이라 새 지시로 보지 않는다. broadcast: 관리창의 일괄 지시라 열린 질문의 답으로 보지 않는다.
	 * adopt: 글에 적힌 다른 일감으로 옮긴다 (대화창에서는 늘 그렇다). fresh: 쉬던 세션에 맡긴 새 일이라 빈 대화로 시작한다.
	 * hurryKey: 그 일감의 «빨리 진행». nudge: 하던 일을 재촉하는 말이라 받은 지시와 단계를 바꾸지 않는다.
	 */
	private async submit(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], options: { readonly chat?: boolean; readonly answer?: boolean; readonly broadcast?: boolean; readonly adopt?: boolean; readonly fresh?: boolean; readonly nudge?: boolean; readonly hurryKey?: string }): Promise<void> {
		const record = runtime.record;
		const sessionId = record.id;
		await runtime.taskQueue;
		this.journal.syncFromDisk();
		const feedbackKey = options.chat && record.issueKey && !this.isHelper(runtime) && !record.reviewer
			&& this.journal.fixingFeedback(record.issueKey, sessionId) ? record.issueKey : undefined;
		const adopt = !feedbackKey && !this.isHelper(runtime) && !record.reviewer && (options.adopt ?? !options.broadcast);
		if (!feedbackKey) {
			this.assertAvailable(record.issueKey);
			if (adopt) { this.assertAvailable(this.mentionedTask(runtime, text)); }
		}
		if (runtime.joiningHelper || record.helperResult) { throw new Error('결과를 이관 중인 도우미입니다.'); }
		if (!text.trim() && !attachments.length) {
			return;
		}
		// 사용자가 직접 보낸 말이 먼저다. 한도 뒤에 알아서 이어 하기와 "멈춘 일" 표시는 그만둔다.
		record.limitStop = undefined;
		record.pausedByUser = undefined;
		record.limitResumes = undefined;
		record.turnFailed = undefined;
		// 압축을 보냈다고 적었는데 차례가 시작도 안 했으면(쉬는 중) 이 메시지의 차례를 압축 차례로 보지 않게 지운다
		if (runtime.compacting && runtime.state !== 'busy') {
			runtime.compacting = false;
			runtime.compactSentAt = undefined;
		}
		if (record.kind === SessionKind.Codex) {
			// 이 계정에서 쓸 수 있는 모델을 알아야 맞는 모델로 보낸다. 처음 한 번만 기다린다.
			await this.codexModels.ensure();
		}
		await this.loadEntries(runtime);
		const prepared = await this.prepareAttachments(runtime, attachments);
		// 답을 기다리던 질문은 이 메시지로 답한 것으로 본다. 답은 세션에 한 번만 전달된다. 압축 같은 대화 명령은 답이 아니다.
		const closesQuestions = !options.broadcast && !isConversationCommand(text);
		const answering = options.answer || (closesQuestions && runtime.pendingQuestions.size > 0);
		// 작업 중에 보낸 메시지는 에이전트가 읽고 답할 때까지 "읽기 전"으로 둔다. 화면은 이것으로 즉시 답·멈추고 읽기를 보여 준다.
		const waiting = runtime.state === 'busy' && !runtime.endingTurn && !answering;
		const entryId = this.newEntryId();
		await this.addEntry(runtime, {
			id: entryId, ts: Date.now(), type: 'user', text,
			attachments: prepared.length ? prepared.map(({ name, mimeType, path }) => ({ name, mimeType, path })) : undefined,
			broadcast: options.broadcast || undefined,
			waiting: waiting || undefined,
		});
		if (waiting) {
			runtime.waiting.set(entryId, Date.now());
		}
		if (closesQuestions) {
			this.resolveTextQuestions(runtime, text);
		}
		const turn: IUserTurn = {
			origin: options.broadcast ? 'dispatch' : 'chat', adopt: adopt || undefined, fresh: options.fresh,
			answering: answering || undefined, nudge: options.nudge,
		};
		await this.checkConversation(runtime, text, turn);
		if ((!feedbackKey && this.followsQueued(runtime, text, turn)) || !this.enterTurn(runtime, text, prepared, turn)) {
			// 하던 차례와 다른 일이다. 그 대화에 끼워 넣지 않고, 차례가 끝나면 일감과 대화를 바꿔 넘긴다.
			runtime.queued.push({ text, attachments: prepared, hurryKey: options.hurryKey, turn, entryId });
			this.changed(true, true);
			if (runtime.state !== 'busy') { await this.deliverNextQueued(runtime); }
			return;
		}
		try {
			await this.deliver(runtime, text, prepared, { feedbackKey, hurryKey: options.hurryKey, entryId });
		} catch (error) {
			await this.notice(runtime, 'error', (error as Error).message);
			throw error;
		}
		this.changed();
	}

	/** 읽기 전 메시지를 읽은 것으로 바꾼다. before 를 주면 그보다 먼저 받은 것만. */
	private clearWaiting(runtime: IRuntime, before?: number): void {
		for (const [entryId, ts] of runtime.waiting) {
			if (before === undefined || ts <= before) {
				runtime.waiting.delete(entryId);
				this.updateEntry(runtime, entryId, entry => ({ ...entry, waiting: undefined } as SessionEntry), 'update');
			}
		}
	}

	private resolveTextQuestions(runtime: IRuntime, answer: string): void {
		if (!runtime.pendingQuestions.size) {
			return;
		}
		for (const entryId of runtime.pendingQuestions) {
			this.updateEntry(runtime, entryId, entry => ({ ...(entry as IQuestionEntry), answer, answeredAt: Date.now() }), 'update');
		}
		runtime.pendingQuestions.clear();
		if (runtime.record.issueKey) {
			this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'answer', summary: oneLine(answer), sessionId: runtime.record.id, sessionName: runtime.record.name });
		}
		this.changed(false);
	}

	async answerQuestion(sessionId: string, questionId: string, answer: string | readonly IQuestionPick[]): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		const entries = await this.loadEntries(runtime);
		const entry = entries.find(candidate => candidate.id === questionId);
		if (!entry || entry.type !== 'question' || entry.answer !== undefined) {
			return; // 이미 답했거나 없는 질문이다. 같은 답을 두 번 보내지 않는다.
		}
		const items = questionItems(entry);
		const picks = readPicks(items, answer);
		// 질문이 여럿인 카드는 모두 답해야 닫힌다. 하나만 골랐는데 나머지를 묻지 못하고 닫히지 않게 한다.
		if (typeof answer !== 'string' && picks.length < items.length) {
			throw new Error(items.length > 1 ? `질문 ${items.length}개 가운데 ${items.length - picks.length}개에 아직 답하지 않았습니다.` : '고르거나 적은 답이 없습니다.');
		}
		// 여러 질문에 글 하나로 답했으면 (옛 화면) 그 글을 그대로 보낸다.
		const whole = typeof answer === 'string' && items.length > 1;
		const permission = runtime.pendingPermissions.get(questionId);
		if (permission) {
			runtime.pendingPermissions.delete(questionId);
			// 이 차례에 준 답은 새 대화로 넘어가지 않는다. 다시 시작하지 않고 이 대화에서 이어 간다.
			if (runtime.turnInput) { runtime.turnInput.changed = true; }
			if (permission.askInput) {
				// 도구는 물은 글을 열쇠로 답을 받는다. 여러 개를 골랐으면 쉼표로 잇는다.
				const asked = permission.askInput['questions'] as readonly Record<string, unknown>[];
				const answers = Object.fromEntries(items.map((item, index) => {
					const pick = picks.find(candidate => candidate.id === item.id);
					return [String(asked[index]?.['question'] ?? item.title), whole ? answer.trim() : pick ? pickText(item, pick) : ''];
				}));
				const label = whole ? answer.trim() : answerText(items, picks);
				runtime.process?.answerPermission(permission.processPermissionId, true, { ...permission.askInput, answers });
				this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: label, picks: whole ? undefined : picks, answeredAt: Date.now() }), 'update');
			} else {
				const allow = answer === 'allow';
				runtime.process?.answerPermission(permission.processPermissionId, allow);
				this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: allow ? '허용' : '거부', answeredAt: Date.now() }), 'update');
			}
			if (runtime.record.issueKey) {
				const summary = permission.askInput ? whole ? answer : answerText(items, picks) : answer === 'allow' ? '허용' : '거부';
				this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'answer', summary: oneLine(summary), sessionId, sessionName: runtime.record.name });
			}
			this.touch(runtime, '작업 재개');
			this.changed();
			return;
		}
		// 글로 온 질문: 답을 일반 메시지로 보낸다. 선택지를 골랐으면 번호와 내용을 함께 보낸다.
		const text = whole ? answer : answerText(items, picks);
		const chosen = whole ? undefined : picks;
		await runtime.taskQueue;
		this.journal.syncFromDisk();
		if (!runtime.pendingQuestions.has(questionId) || !text.trim()) { return; }
		// 검토 중에는 일반 지시 대기열을 열지 않고 해당 세션의 열린 질문에만 답한다.
		if (this.inReview(runtime)) {
			if (runtime.state === 'busy' || runtime.joiningHelper || runtime.record.helperResult || this.cliUpdater.isReplacing(runtime.record.kind)) {
				throw new Error('현재 작업이 끝난 뒤 질문에 답해 주세요.');
			}
			const issueKey = runtime.record.issueKey!;
			// 전송이 실패하면 질문을 열어 두어 다시 답할 수 있게 한다.
			this.ensureProcess(runtime).send(this.turnText(runtime, text), []);
			runtime.pendingQuestions.delete(questionId);
			this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: text, picks: chosen, answeredAt: Date.now() }), 'update');
			this.setState(runtime, 'busy');
			this.touch(runtime, '검토 질문 답변 전달');
			runtime.record.limitStop = undefined;
			runtime.record.pausedByUser = undefined;
			runtime.record.limitResumes = undefined;
			runtime.record.turnFailed = undefined;
			this.appendTaskEvent({ issueKey, kind: 'answer', summary: oneLine(text), sessionId, sessionName: runtime.record.name });
			await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text });
			this.changed();
			return;
		}
		// 보내기 전에 먼저 답한 것으로 표시한다. 버튼을 연달아 눌러도 답은 한 번만 전달된다.
		runtime.pendingQuestions.delete(questionId);
		this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: text, picks: chosen, answeredAt: Date.now() }), 'update');
		if (runtime.record.issueKey) {
			this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'answer', summary: oneLine(text), sessionId, sessionName: runtime.record.name });
		}
		try {
			// 답은 물어본 대화에 간다. 답 글에 든 질문·선택지에 다른 일감의 번호가 있어도 그 일감으로 옮기지 않는다.
			await this.submit(runtime, text, [], { answer: true, adopt: false });
		} catch (error) {
			// 넘기지 못했다. 카드를 다시 열어 답이 사라지지 않게 한다.
			this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: undefined, picks: undefined, answeredAt: undefined }), 'update');
			runtime.pendingQuestions.add(questionId);
			this.changed();
			throw error;
		}
	}

	async interrupt(sessionId: string, thenRead = false, waitingEntryId?: string): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		if (runtime.state !== 'busy' || !runtime.process) {
			return;
		}
		// 화면에 남은 옛 단추로 이미 다음 작업에 들어간 세션을 멈추지 않는다.
		if (waitingEntryId !== undefined && (!thenRead || runtime.endingTurn || !runtime.waiting.has(waitingEntryId) || runtime.interrupted)) {
			return;
		}
		runtime.interrupted = true;
		if (!thenRead) { runtime.record.pausedByUser = true; }
		if (!thenRead && runtime.queued.length) {
			// Claude 는 멈춘 뒤에도 작업 중에 받은 메시지를 이어서 읽는다. 다른 일이라 따로 줄 세운 지시도 똑같이 남긴다. 떠난 일감의 답은 멈춘 일과 상관없다.
			const kept = runtime.queued.filter(item => item.from || this.leftOpen(runtime, item.homeKey) || (item.turn && runtime.record.kind !== SessionKind.Codex));
			runtime.queued.splice(0, runtime.queued.length, ...kept);
			this.changed(true, true);
		}
		// 에이전트는 차례를 이미 끝냈는데 세션만 '작업 중' 에 남았다 (차례 끝을 놓친 경우). 멈추면 여기서 닫는다.
		const stale = runtime.process.inTurn === false && !runtime.endingTurn;
		// Claude 는 멈춘 뒤 작업 중에 받은 메시지를 스스로 이어서 읽는다. Codex 는 줄에 남겨 둔 메시지를 차례 끝에 넘긴다.
		runtime.process.interrupt();
		this.touch(runtime, thenRead ? '멈추고 보낸 메시지부터 읽는 중' : '중단 요청');
		this.changed(false);
		if (stale) {
			await this.onTurnEnd(runtime, false, runtime.turnStartedAt ? Date.now() - runtime.turnStartedAt : 0, '사용자가 중단했습니다.');
		}
	}

	async wake(sessionId: string): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		if (runtime.record.kind === SessionKind.Codex || runtime.process?.alive) {
			return; // Codex 는 메시지를 보낼 때마다 프로세스가 뜬다.
		}
		await this.cliUpdater.whenIdle(runtime.record.kind);
		if (this.runtimes.get(sessionId) !== runtime || runtime.joiningHelper || runtime.record.helperResult) return;
		try {
			this.ensureProcess(runtime);
			this.setState(runtime, 'awake');
			this.scheduleIdle(runtime);
		} catch (error) {
			await this.notice(runtime, 'error', (error as Error).message);
			throw error;
		}
	}

	async sleep(sessionId: string): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		if (runtime.state === 'busy') {
			throw new Error('작업 중인 세션은 재울 수 없습니다. 먼저 중단하세요.');
		}
		if (runtime.record.keepAwake) {
			throw new Error('항상 깨어 있게 한 세션입니다. 재우려면 먼저 "항상 깨어 있기"를 끄세요.');
		}
		this.journal.syncFromDisk();
		if (this.activeTask(runtime)) {
			throw new Error('진행 중이거나 검토 중인 일감의 세션은 재울 수 없습니다.');
		}
		runtime.process?.stop();
	}

	async sendBetweenSessions(fromSessionId: string | undefined, toSessionId: string, text: string, reviewIssueKey?: string, feedbackFiles: readonly ISessionAttachment[] = []): Promise<void> {
		await this.ready;
		const to = this.runtime(toSessionId);
		if (reviewIssueKey !== undefined) {
			if (fromSessionId !== undefined || !text.trim() || text.length > 20000) { throw new Error('검토 피드백을 확인하세요.'); }
			await to.taskQueue;
			const task = (await this.getTasks()).find(item => item.issueKey === reviewIssueKey);
			if (this.journal.fixingFeedback(reviewIssueKey)) { throw new Error('피드백 수정 작업 중입니다.'); }
			if (task?.status !== 'review') { throw new Error('검토 중인 일감이 아닙니다.'); }
			if (to.record.kind === SessionKind.Codex) { await this.codexModels.ensure(); }
			await this.loadEntries(to);
			const prepared = await this.prepareAttachments(to, feedbackFiles);
			// 일반 지시 대기열을 열지 않고, 전달 직전에 현재 담당 세션과 검토 상태를 다시 확인한다.
			this.journal.syncFromDisk();
			const sessions = new Map(this.snapshot().sessions.map(session => [session.id, session]));
			const owner = taskWorkSession(task.sessionIds, reviewIssueKey, sessions);
			if (!owner?.working || owner.id !== toSessionId || this.journal.statusOf(reviewIssueKey) !== 'review' || to.record.reviewer || this.isHelper(to)) {
				throw new Error('검토 중인 일감의 담당 세션을 다시 확인하세요.');
			}
			if (to.state === 'busy' || to.pendingPermissions.size || this.cliUpdater.isReplacing(to.record.kind)) {
				throw new Error('현재 작업이 끝난 뒤 검토 피드백을 보내세요.');
			}
			const message = '[' + reviewIssueKey + '] 검토 피드백: ' + text.trim();
			const agent = this.ensureProcess(to);
			agent.send(this.turnText(to, message), prepared);
			this.setState(to, 'busy');
			this.touch(to, '검토 피드백 전달');
			to.record.limitStop = undefined;
			to.record.pausedByUser = undefined;
			to.record.askedAt = Date.now();
			to.record.turnFailed = undefined;
			this.resolveTextQuestions(to, message);
			this.newInstruction(to, message);
			await this.journal.append({ issueKey: reviewIssueKey, kind: 'feedback', status: 'doing', progress: 0, actor: 'user', summary: oneLine(message), sessionId: toSessionId, sessionName: to.record.name, toSessionId });
			this.hurryRequests.delete(reviewIssueKey);
			await this.addEntry(to, {
				id: this.newEntryId(), ts: Date.now(), type: 'user', text: message,
				attachments: prepared.length ? prepared.map(({ name, mimeType, path }) => ({ name, mimeType, path })) : undefined,
			});
			this.changed();
			return;
		}
		const from = fromSessionId ? this.runtimes.get(fromSessionId) : undefined;
		if (!from) {
			// 사용자가 보드·흐름에서 보낸 피드백이다.
			this.assertAvailable(to.record.issueKey);
			if (to.record.issueKey) {
				this.appendTaskEvent({ issueKey: to.record.issueKey, kind: 'feedback', summary: oneLine(text), sessionId: toSessionId, sessionName: to.record.name, toSessionId });
			}
			await this.sendMessage(toSessionId, text, []);
			return;
		}
		await this.receiveFromSession(to, { id: from.record.id, name: from.record.name }, text);
	}

	/**
	 * 다른 세션이 보낸 글을 받는다. keepWork: 지금 하는 일을 새 지시로 바꾸지 않는다 (도우미 결과).
	 * raw: 글을 그대로 넘긴다 (세션 메시지 머리말을 붙이지 않는다). queued: 줄에 섰다가 넘기는 글이라 지금 대화로 받는다.
	 */
	private async receiveFromSession(to: IRuntime, from: { readonly id: string; readonly name: string }, text: string, options: { readonly keepWork?: boolean; readonly raw?: boolean; readonly queued?: boolean; readonly journal?: boolean; readonly keepAwaiting?: boolean; readonly noticeKey?: string } = {}): Promise<void> {
		// 도우미와 리뷰어의 답은 맡긴 일감에 딸린 글이다. 일감이 끝난 뒤 늦게 와도 새 일감을 만들지 않는다.
		// 기다리는 사이 도우미가 닫힐 수 있어 보낸 세션을 먼저 본다.
		const sender = this.runtimes.get(from.id);
		const keepTask = !!options.keepWork || (!!sender && (this.isHelper(sender) || !!sender.record.reviewer));
		await to.taskQueue;
		this.journal.syncFromDisk();
		const asked = options.keepWork || options.queued ? undefined : this.askedTask(to, from, sender?.record, text);
		if (this.leftOpen(to, asked)) {
			// 떠난 일감의 대화로 돌아가서 받는다. 지금 일감에 하던 일(차례·검토·멈춘 일)이나 사용자가 시킨 말이 남았으면 그 뒤에 받는다.
			const stalled = this.isStalled(to);
			const item: IQueuedMessage = { text, from, homeKey: asked, attachments: [] };
			to.queued.push(item);
			this.changed(true, true);
			if (to.state !== 'busy' && !stalled) { await this.deliverNextQueued(to); }
			if (to.state !== 'busy' && !this.inReview(to) && to.queued.includes(item)) {
				await this.notice(to, 'info', `"${from.name}" 세션의 답이 왔습니다. ${asked} 일감의 답이라, 지금 일감에 남은 질문이나 멈춘 일이 끝난 뒤에 넘깁니다.`);
			}
			return;
		}
		this.assertAvailable(to.record.issueKey);
		if (!keepTask) { this.leaveFinishedWork(to, text); }
		await this.loadEntries(to);
		if (to.joiningHelper || to.record.helperResult) { throw new Error('결과를 이관 중인 도우미입니다.'); }
		await this.addEntry(to, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, from });
		// keepAwaiting: 버스 공지처럼 기다리던 상대의 답이 아닌 글은 «답을 기다림» 을 풀지 않는다
		if (!options.keepAwaiting) {
			to.record.awaitingPeerAt = undefined;
		}
		if (!options.keepWork) {
			this.newInstruction(to, `${from.name}의 요청: ${oneLine(text, 140)}`, true);
			to.record.instructedBy = { id: from.id, name: from.name, issueKey: sender && (sender.record.issueKey ?? this.workingFor(sender.record)) };
			// 하는 중이면 그 차례가 사용자가 물은 것일 수 있다. 차례가 끝날 때 지운다 (finishTurn).
			if (to.state !== 'busy') { to.record.askedByUser = undefined; }
		}
		if (to.record.issueKey && options.journal !== false) {
			this.appendTaskEvent({
				issueKey: to.record.issueKey, kind: 'message', summary: `${from.name} → ${to.record.name}: ${oneLine(text, 90)}`,
				sessionId: to.record.id, sessionName: to.record.name, fromSessionId: from.id, toSessionId: to.record.id,
			});
		}
		const wrapped = options.raw ? text : `[세션 메시지] 보낸 세션: ${from.name} (ID ${from.id})\n\n${text}\n\n(답하려면 session_send 도구로 to="${from.id}" 에 보내세요.)`;
		const at = options.keepWork ? undefined : asked ?? to.record.issueKey; // 물어본 일감이 끝났어도, 줄 선 사이 다시 열리면 그 일감의 대화로 간다
		await this.deliver(to, wrapped, [], { noticeKey: options.noticeKey, keepTask, homeKey: at }).catch(error => this.notice(to, 'error', (error as Error).message));
		this.changed();
	}

	// ---- 세션 버스 ----

	private busState(runtime: IRuntime): string {
		const state = this.sessionState(runtime);
		return state === 'busy' ? 'busy' : state === 'awake' ? 'awake' : 'idle';
	}

	private syncBusSession(runtime: IRuntime): void {
		if (!this.bus?.connected) {
			return;
		}
		const record = runtime.record;
		if (record.hidden) {
			this.bus.request('unregister', { sessionId: record.id }).catch(() => { /* 무시 */ });
			return;
		}
		// noticesInPrompt: 앙상블 세션은 깨어날 때 session-chat MCP 의 시작 안내문으로 버스 공지를 받는다 (등록만으로 메시지를 받아 깨어나지 않게)
		this.bus.request('register', { role: 'owner', sessionId: record.id, name: record.name, kind: record.kind, cwd: record.cwd, state: this.busState(runtime), noticesInPrompt: true })
			.catch(error => this.options.log(`버스 등록 실패: ${error}`));
	}

	// ---- 리뷰어 ----

	/**
	 * 리뷰어로 지정하거나(역할·대상 작업을 고치거나) 푼다.
	 * 지정한 세션은 늘 깨어 있고(keepAwake), 하는 일에 맞춰 이름이 바뀌지 않으며, 오래 쉬어도 정리되지 않고, 지시 배정(직접 골라 맡기기·일괄 지시 포함)·도우미 대상에서 빠진다.
	 * 역할은 그 세션의 시스템 지시에 고정되고(instructions), 지정·바뀜·해제는 그 세션에 메시지로 알린다.
	 * 다른 세션들은 세션 버스 공지 reviewer:<id> 로 안다 (지정·바뀜·해제 때 메시지, 새로 시작하는 세션은 session-chat MCP 의 시작 안내문).
	 */
	private async setReviewer(runtime: IRuntime, options: { readonly role: string; readonly scope: string } | null): Promise<void> {
		const record = runtime.record;
		if (!options) {
			if (!record.reviewer) {
				return;
			}
			// 지정하기 전 설정으로 되돌린다 (늘 깨어 있기·하는 일에 맞춘 이름 바꾸기)
			const previous = record.reviewer;
			record.reviewer = undefined;
			record.keepAwake = previous.prevKeepAwake ?? false;
			record.nameLocked = previous.prevNameLocked;
			if (!record.keepAwake) {
				this.scheduleIdle(runtime);
			}
			this.clearReviewerNotice(record.id, `"${record.name}" 세션(ID ${record.id})의 리뷰어 지정이 풀렸습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
			await this.tellSession(runtime, '[리뷰어 해제] 사용자가 이 세션의 리뷰어 지정을 풀었습니다. 이제 보통 세션입니다. 이 안내에는 한 줄로만 답하세요.');
			return;
		}
		const role = options.role.trim().slice(0, 4000);
		const scope = options.scope.trim().slice(0, 2000);
		if (!role) {
			throw new Error('리뷰어가 할 일(역할)을 적어 주세요.');
		}
		if (!scope) {
			throw new Error('리뷰를 받아야 하는 작업을 적어 주세요.');
		}
		if (record.helperOf) {
			throw new Error('도우미 세션은 리뷰어로 지정할 수 없습니다. 보통 세션을 고르거나 새 세션을 만들어 지정하세요.');
		}
		const first = !record.reviewer;
		if (!first && record.reviewer!.role === role && record.reviewer!.scope === scope) {
			return;
		}
		record.reviewer = {
			role, scope, since: record.reviewer?.since ?? Date.now(),
			prevKeepAwake: first ? record.keepAwake : record.reviewer!.prevKeepAwake,
			prevNameLocked: first ? record.nameLocked : record.reviewer!.prevNameLocked,
		};
		// 하는 일에 맞춰 이름이 바뀌면 공지가 자꾸 바뀐다. 리뷰어 이름은 사용자가 바꿀 때만 바뀐다
		record.issueKey = undefined;
		record.nameLocked = true;
		if (!record.keepAwake) {
			record.keepAwake = true;
			this.clearIdleTimer(runtime);
		}
		this.publishReviewerNotice(runtime);
		await this.tellSession(runtime, [
			`[리뷰어 ${first ? '지정' : '역할 바뀜'}] 사용자가 이 세션을 리뷰어로 정했습니다.`,
			`역할: ${role}`,
			`리뷰를 받아야 하는 작업: ${scope}`,
			'세션 버스에 공지로 걸려 다른 세션들이 압니다. 그 작업을 한 세션은 끝났다고 보고하거나 커밋하기 전에 session_send 로 이 세션에 리뷰를 요청합니다.',
			'요청이 오면 역할대로 검토하고, 요청한 세션에 session_send 로 결과를 답하세요. 지적을 고친 뒤 다시 요청이 오면 재검토합니다.',
			'이 세션은 늘 깨어 있고 오래 쉬어도 정리되지 않으며, 관리창의 지시 배정·도우미 대상에서 빠집니다.',
			'리뷰 말고 다른 일은 맡지 않습니다. 다른 세션이 리뷰가 아닌 일을 맡기려 하면 하지 말고 리뷰어라 리뷰만 한다고 답하세요. 이 안내에는 한 줄로만 답하고 요청을 기다리세요.',
		].join('\n'));
	}

	/** 앙상블이 세션에 직접 보내는 안내 (사용자 지시처럼 대화에 남고, 쉬고 있으면 깨워서 전한다). */
	private async tellSession(runtime: IRuntime, text: string): Promise<void> {
		await this.loadEntries(runtime);
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, broadcast: true });
		await this.deliver(runtime, text, []).catch(error => this.notice(runtime, 'error', (error as Error).message));
	}

	/** 다른 세션들이 받는 리뷰어 공지. 같은 내용으로 다시 걸면 버스가 다시 보내지 않는다. */
	private reviewerNotice(record: IStoredSession): { title: string; text: string } | undefined {
		const reviewer = record.reviewer;
		if (!reviewer) {
			return undefined;
		}
		return {
			title: `리뷰어 — ${record.name}`,
			text: [
				`사용자가 "${record.name}" 세션(ID ${record.id})을 리뷰어로 정했습니다.`,
				`리뷰를 받아야 하는 작업: ${reviewer.scope}`,
				`이 작업을 했으면 끝났다고 보고하거나 커밋하기 전에 session_send 로 이 리뷰어(to="${record.id}")에게 리뷰를 요청하세요.`,
				'요청에는 ① 작업 폴더 절대 경로(git 이면 브랜치·기준 커밋, 아니면 고친 파일 목록) ② 바꾼 내용과 의도 한두 줄 ③ 특히 봐 줬으면 하는 부분을 적습니다.',
				'리뷰 결과는 같은 버스로 답장이 옵니다. 지적을 고친 뒤 다시 요청하면 재검토합니다.',
				'리뷰어에게는 리뷰 요청만 보냅니다. 코드 고치기·조사·빌드 같은 다른 일을 맡기거나 도우미로 쓰지 마세요.',
				`리뷰어의 역할: ${reviewer.role}`,
			].join('\n'),
		};
	}

	private publishReviewerNotice(runtime: IRuntime): void {
		const record = runtime.record;
		const notice = this.reviewerNotice(record);
		if (!notice || record.hidden) {
			return;
		}
		// 건 공지는 내렸다고 확인할 때까지 기억한다 (버스가 끊긴 동안 리뷰어를 지워도 다시 붙을 때 내린다)
		if (!this.reviewerNotices.has(record.id)) {
			this.reviewerNotices.add(record.id);
			this.changed(true);
		}
		if (!this.bus?.connected) {
			return; // 버스가 없으면 붙을 때 syncReviewerNotices 가 다시 건다
		}
		this.bus.request('notice', { noticeId: `reviewer:${record.id}`, title: notice.title, text: notice.text, from: record.id, exclude: [record.id] })
			.catch(error => this.options.log(`리뷰어 공지 실패 (세션 버스가 옛 판이면 버스를 다시 시작하세요): ${error}`));
	}

	private clearReviewerNotice(sessionId: string, text?: string): void {
		if (!this.bus?.connected) {
			return; // reviewerNotices 에 남아 있어 다시 붙을 때 내린다
		}
		this.bus.request('noticeClear', { noticeId: `reviewer:${sessionId}`, text })
			.then(() => {
				if (this.reviewerNotices.delete(sessionId)) {
					this.changed(true);
				}
			}, () => { /* 옛 데몬: 공지 기능 없음 */ });
	}

	/**
	 * 버스에 붙을 때: 이 앙상블의 리뷰어 공지를 다시 걸고(같은 내용이면 아무에게도 다시 가지 않는다),
	 * 이 앙상블이 걸었는데 지금은 리뷰어가 아닌(풀렸거나 지워졌거나 숨긴) 공지를 내린다. 다른 앱이 건 공지는 건드리지 않는다.
	 */
	private syncReviewerNotices(): void {
		for (const runtime of this.runtimes.values()) {
			if (runtime.record.reviewer && !runtime.record.hidden) {
				this.publishReviewerNotice(runtime);
			}
		}
		for (const sessionId of [...this.reviewerNotices]) {
			const runtime = this.runtimes.get(sessionId);
			if (!runtime?.record.reviewer || runtime.record.hidden) {
				const name = runtime?.record.name;
				this.clearReviewerNotice(sessionId, name ? `"${name}" 세션의 리뷰어 지정이 풀렸습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.` : `리뷰어 세션(ID ${sessionId})이 지워졌습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
			}
		}
	}

	private async attachBus(autoStart: boolean): Promise<void> {
		await this.ready.catch(() => { /* load 안에서 호출될 때는 이미 준비되어 있다 */ });
		if (this.bus?.connected) {
			return;
		}
		this.bus?.dispose();
		const bus = new SessionHubBusClient(this.options.busStateDir);
		try {
			await bus.connect(autoStart && this.busServer ? { nodePath: this.busServer.nodePath, script: this.busServer.daemon, asElectronNode: this.busServer.asElectronNode } : undefined);
			bus.onMessage(message => this.onBusMessage(message));
			bus.onSessions(sessions => this.onBusSessions(sessions));
			bus.onClose(() => {
				if (this.bus === bus) {
					this.externalSessions = [];
					this.changed(false);
				}
			});
			this.bus = bus;
			this.busError = undefined;
			const { sessions } = await bus.request<{ sessions: IBusSessionInfo[] }>('subscribe', { watch: true });
			for (const runtime of this.runtimes.values()) {
				this.syncBusSession(runtime);
			}
			this.syncReviewerNotices();
			this.onBusSessions(sessions);
		} catch (error) {
			bus.dispose();
			if (autoStart) {
				this.busError = !this.busServer
					? 'session-chat-mcp 폴더를 찾지 못했습니다. 앙상블 소스 폴더와 같은 위치에 두세요.'
					: (error as Error).message;
			}
		}
		this.changed(false);
	}

	private onBusSessions(sessions: IBusSessionInfo[]): void {
		this.externalSessions = sessions.filter(session => !this.runtimes.has(session.id) && session.online)
			.map(session => {
				const reported = session.meta?.['work'] as { at?: unknown } | undefined;
				const status = parseWorkStatus(reported);
				const work = status ? { ...status, at: typeof reported?.at === 'number' ? reported.at : Date.now() } : undefined;
				return { id: session.id, name: session.name, kind: session.kind, cwd: session.cwd, state: session.state, online: session.online, owned: session.owned, work };
			});
		this.changed(false);
	}

	private onBusMessage(message: IBusMessage): void {
		const runtime = this.runtimes.get(message.to);
		if (!runtime) {
			return;
		}
		// 공지는 대상 세션을 깨우되 진행 중인 일과 개별 답장 대기는 유지한다.
		const notice = typeof message.meta?.['notice'] === 'string';
		if (notice || message.meta?.['broadcast'] === true) {
			const from = notice ? { id: message.from.id, name: '세션 버스 공지' } : message.from;
			const text = notice
				? `[세션 버스 공지 — 답장하지 않아도 됩니다] 사용자가 정한 규칙입니다. 앞으로 따르고, 하던 일이 있으면 그대로 이어서 하세요.\n\n${message.text}`
				: `[전체 공지 — ${from.name}] 답장하지 않아도 됩니다. 하던 일이 있으면 그대로 이어서 하세요.\n\n${message.text}`;
			const noticeKey = notice && typeof message.meta?.['version'] === 'string'
				? message.meta['notice'] + '/' + message.meta['version'] : undefined;
			this.receiveFromSession(runtime, from, text, { keepWork: true, raw: true, journal: false, keepAwaiting: true, noticeKey })
				.catch(error => this.options.log(`버스 공지 처리 실패: ${error}`));
			return;
		}
		// 다른 세션이 버스로 보낸 메시지: 쉬고 있어도 같은 대화에서 깨어나 이어 간다.
		this.receiveFromSession(runtime, { id: message.from.id, name: message.from.name }, message.text)
			.catch(error => this.options.log(`버스 메시지 처리 실패: ${error}`));
	}

	async startBus(): Promise<ISessionHubBusStatus> {
		await this.ready;
		await this.attachBus(true);
		return this.busStatus();
	}

	async stopBus(): Promise<ISessionHubBusStatus> {
		await this.ready;
		if (this.bus?.connected) {
			await this.bus.request('shutdown').catch(() => { /* 무시 */ });
			this.bus.close();
		}
		this.externalSessions = [];
		this.changed(false);
		return this.busStatus();
	}


	private activeTask(runtime: IRuntime): boolean {
		const key = runtime.record.issueKey;
		const status = key && this.journal.statusOf(key);
		return status === 'doing' || status === 'review';
	}

	private stayAwake(runtime: IRuntime): boolean {
		if (runtime.joiningHelper || runtime.record.helperResult || runtime.record.helperDone) return false;
		return runtime.record.keepAwake || this.activeTask(runtime);
	}

	// 개인 설정은 바꾸지 않고 일감 보호가 시작되거나 끝날 때만 절전 타이머를 바꾼다.
	private refreshTaskWake(): void {
		this.publishFinished();
		for (const runtime of this.runtimes.values()) {
			this.followTaskTitle(runtime);
			const protectedNow = !runtime.record.hidden && this.activeTask(runtime);
			if (protectedNow === this.taskAwake.has(runtime)) continue;
			if (protectedNow) {
				this.taskAwake.add(runtime);
				this.clearIdleTimer(runtime);
				if (!runtime.record.openTurn && runtime.state === 'idle') this.wakeQuietly(runtime);
			} else {
				this.taskAwake.delete(runtime);
				this.scheduleIdle(runtime);
			}
			if (runtime.record.kind === SessionKind.Codex) this.syncBusSession(runtime);
		}
	}

	// Codex는 차례마다 실행되므로 대기 상태 표시에만 반영하고 빈 차례를 만들지 않는다.
	private sessionState(runtime: IRuntime): SessionState {
		return runtime.state === 'idle' && runtime.record.kind === SessionKind.Codex && !runtime.record.hidden && this.activeTask(runtime)
			? 'awake' : runtime.state;
	}

	/** 이 세션이 맡은 일감의 검토 피드백을 고치고 있다. */
	private fixesFeedback({ record }: IRuntime): boolean {
		return !!record.issueKey && this.journal.fixingFeedback(record.issueKey, record.id);
	}

	private inReview(runtime: IRuntime): boolean {
		const key = runtime.record.issueKey;
		return !!key && this.reviewing(key);
	}

	/** 검토 중이거나 검토 피드백을 고치는 중이라 새 지시를 받지 않는 일감. */
	private reviewing(key: string): boolean {
		return this.journal.statusOf(key) === 'review' || this.journal.fixingFeedback(key);
	}

	private assertAvailable(key: string | undefined): void {
		if (!key) { return; }
		this.journal.syncFromDisk();
		if (this.reviewing(key)) {
			throw new Error(key + ' 일감은 검토 중입니다. 피드백은 일감 상세나 보고서 이미지·영상에서 보내고, 새 일은 완료 후 맡겨 주세요.');
		}
	}


	async getTasks(): Promise<ITask[]> {
		await this.ready;
		const assigned = new Map<string, string[]>();
		for (const runtime of this.runtimes.values()) {
			const key = runtime.record.issueKey;
			if (key) {
				assigned.set(key, [...(assigned.get(key) ?? []), runtime.record.id]);
			}
		}
		const tasks = await this.journal.getTasks(assigned);
		// 지워진 세션은 담당 목록에서 뺀다. 담당이 없는 과거 기록도 목록에는 남는다.
		return tasks.map(task => ({ ...task, sessionIds: task.sessionIds.filter(id => this.runtimes.has(id)) }));
	}

	getTaskEvents(issueKey: string): Promise<ITaskEvent[]> {
		return this.journal.getEvents(issueKey);
	}

	async recordTaskEvent(event: Omit<ITaskEvent, 'id' | 'ts'> & { readonly title?: string }): Promise<ITaskEvent> {
		if (event.title) {
			await this.journal.setTitle(event.issueKey, event.title);
		}
		return this.journal.append(event.status === 'done' ? { ...event, status: 'review' } : event);
	}

	async setTaskStatus(issueKey: string, status: TaskStatus): Promise<void> {
		await this.ready;
		await this.journal.ensureLoaded();
		this.journal.syncFromDisk();
		const current = this.journal.statusOf(issueKey);
		if (current === status) {
			return; // 같은 칸에 다시 놓았다. 바뀐 것이 없으니 남기지 않는다.
		}
		if (current === 'review' && status !== 'done') { throw new Error('검토 중인 일감은 완료로만 옮길 수 있습니다.'); }
		if (status === 'done' && current !== 'review') { throw new Error('검토 중인 일감만 완료로 옮길 수 있습니다.'); }
		const labels: Record<TaskStatus, string> = { todo: '예정', doing: '진행', review: '검토', done: '완료', unknown: '보류' };
		// 완료로 옮기면 그때까지의 총 작업 시간과 참여한 에이전트 수를 함께 남긴다.
		const totals = status === 'done' ? await this.taskTotals(issueKey) : undefined;
		await this.journal.append({ issueKey, kind: 'status', summary: `사용자가 ${labels[status]}(으)로 옮김`, status, actor: 'user', ...totals });
		await this.journal.setStatus(issueKey, status);
		this.hurryRequests.delete(issueKey);
		if (status === 'done') {
			for (const runtime of this.runtimes.values()) {
				const held = runtime.held.filter(item => item.heldKey === issueKey);
				if (held.length) {
					runtime.held = runtime.held.filter(item => item.heldKey !== issueKey);
					runtime.queued.push(...held.map(item => ({ ...item, heldKey: undefined })));
					this.changed(true, true);
				}
				if ((runtime.record.issueKey !== issueKey && !held.length) || runtime.state === 'busy' || !runtime.queued.length) { continue; }
				await this.deliverNextQueued(runtime);
			}
		}
	}

	/**
	 * 멈춘 일감을 완료까지 하라고 시킨다 (일감 화면의 «완료까지 하기»).
	 * 받는 세션: 지금 이 일감을 든 세션 (도우미보다 맡은 세션, 그중 최근에 일한 세션). 든 세션이 없으면 이 일감에서 마지막으로 일한 세션을 일감으로 되돌린다.
	 * 그 세션이 다른 일감을 하는 중이거나 리뷰어면 맡기지 않고 까닭을 알린다.
	 */
	async finishTask(issueKey: string, toClaude = false): Promise<{ sessionId: string; sessionName: string }> {
		await this.ready;
		await this.journal.ensureLoaded();
		// 에이전트가 기록 스크립트로 방금 완료로 남긴 것을 감시 알림보다 먼저 읽는다 (끝난 일감에 요청을 보내 다시 여는 것을 막는다)
		this.journal.syncFromDisk();
		const key = issueKey.trim();
		const status = key ? this.journal.statusOf(key) : undefined;
		if (status === undefined) {
			throw new Error(`${key || '그'} 일감을 찾지 못했습니다.`);
		}
		this.assertAvailable(key);
		if (status === 'done') {
			throw new Error(`${key} 일감은 이미 완료되었습니다.`);
		}
		const task = (await this.getTasks()).find(item => item.issueKey === key);
		if (toClaude && this.claudeHandoffs.has(key)) {
			throw new Error(`${key} 일감을 클로드에 이미 인계 중입니다.`);
		}
		const runtime = this.taskWorker(key, task, toClaude);
		// 같은 세션에 같은 일감의 완료 요청을 거듭 보내지 않는다 (알림을 못 보고 다시 누른 때). 그 세션이 하는 중이면 끝나기를 기다린다
		const sent = runtime.finishRequest;
		if ((!toClaude || runtime.record.kind === SessionKind.Claude) && sent?.key === key && (runtime.state === 'busy' || Date.now() - sent.at < FINISH_REQUEST_REPEAT_MS)) {
			throw new Error(`"${runtime.record.name}" 세션에 ${key} 완료 요청을 이미 보냈습니다. 그 세션이 끝내고 보고하기를 기다리세요.`);
		}
		const title = task?.title ? ` 「${oneLine(task.title, 80)}」` : '';
		const progress = task?.progress !== undefined ? ` 지금 ${task.progress}% 에서 멈춰 있습니다.` : '';
		const text = [
			`[${key} 완료 요청] 사용자가 일감 ${key}${title} 을(를) 완료까지 끝내 달라고 했습니다.${progress}`,
			'- 남은 일(리뷰 받기·지적 반영·시험·커밋·패치·배포 등)을 마저 하세요. 다른 세션의 답이나 리뷰를 기다리던 중이면 그 세션에 다시 물어 이어 가세요.',
			'- 사용자의 결정이 필요하면 질문으로 묻고, 막혀서 끝낼 수 없으면 무엇이 막혔는지 보고하세요.',
			'- 다 끝나면 한 일을 보고하고, 이 일감을 검토(--status review)로 기록하세요.',
		].join('\n');
		if (toClaude && runtime.record.kind !== SessionKind.Claude) {
			if (runtime.state === 'busy') {
				throw new Error(`"${runtime.record.name}" 세션이 작업 중입니다. 현재 차례를 마친 뒤 인계하세요.`);
			}
			if (runtime.record.issueKey !== key) {
				throw new Error(`"${runtime.record.name}" 세션이 이 일감을 떠났습니다. 일감을 연결한 뒤 인계하세요.`);
			}
			this.claudeHandoffs.add(key);
			try {
				const next = await this.createOwned({ kind: SessionKind.Claude, cwd: runtime.record.cwd, handoffFrom: runtime.record.id }, { rememberFolder: false, handoffInstruction: text });
				next.finishRequest = { key, at: Date.now() };
				this.addReport({ kind: 'instruction', text: `${key} 클로드에게 완료 요청${title}`, targets: [next.record.name] });
				return { sessionId: next.record.id, sessionName: next.record.name };
			} finally {
				this.claudeHandoffs.delete(key);
			}
		}
		// 열린 질문의 답으로 보지 않게 관리창 지시로 보낸다. 일감을 떠난 세션은 이 일감과 그때의 대화로 되돌린다
		await this.submit(runtime, text, [], { broadcast: true, adopt: runtime.record.issueKey !== key });
		runtime.finishRequest = { key, at: Date.now() };
		this.addReport({ kind: 'instruction', text: `${key} 완료까지 하기${title}`, targets: [runtime.record.name] });
		return { sessionId: runtime.record.id, sessionName: runtime.record.name };
	}

	/**
	 * 일감의 남은 일을 맡을 세션을 고른다 («완료까지 하기»·«빨리 진행»).
	 * 든 세션 가운데 최근에 일한 세션, 없으면 이 일감에서 마지막으로 일한 세션. 맡길 수 없으면 까닭을 알린다.
	 */
	private taskWorker(key: string, task: ITask | undefined, preferClaude = false): IRuntime {
		// 숨긴 세션은 사용자가 볼 수 없는 곳에서 일하게 되므로 고르지 않는다 (맡기기·이어 하기와 같다)
		const holders = [...this.runtimes.values()].filter(runtime => runtime.record.issueKey === key);
		let runtime = holders
			.filter(candidate => !candidate.record.hidden && !this.isHelper(candidate) && !candidate.record.reviewer)
			.sort((a, b) =>
				// 피드백을 고치는 중이면 그 피드백을 받은 세션만 지시를 받을 수 있다
				Number(this.journal.fixingFeedback(key, b.record.id)) - Number(this.journal.fixingFeedback(key, a.record.id)) ||
				(preferClaude ? Number(b.record.kind === SessionKind.Claude) - Number(a.record.kind === SessionKind.Claude) : 0) ||
				(b.record.lastActivityAt ?? 0) - (a.record.lastActivityAt ?? 0))[0];
		if (!runtime) {
			const known = (task?.sessionIds ?? []).filter(id => this.runtimes.has(id) && !this.isHelper(this.runtime(id)));
			const visible = [...known].reverse().map(id => this.runtime(id)).filter(item => !item.record.hidden);
			const lastId = visible.find(item => !item.record.reviewer)?.record.id;
			if (!lastId && (visible.length || holders.some(item => !item.record.hidden && item.record.reviewer))) {
				throw new Error('리뷰어에게 남은 작업을 맡길 수 없습니다. 일반 세션에 일감을 연결하세요.');
			}
			if (!lastId) {
				throw new Error(holders.length || known.length
					? `${key} 일감을 하던 세션이 숨겨져 있습니다. 관리창에서 다시 보이게 한 뒤 누르세요.`
					: `${key} 일감을 하던 세션이 남아 있지 않습니다. 새 세션에 이 일감을 이어 하라고 맡기세요.`);
			}
			runtime = this.runtime(lastId);
			const refusal = this.reviewerRefusal(runtime);
			if (refusal) {
				throw new Error(refusal);
			}
			const other = runtime.record.issueKey;
			if (runtime.state === 'busy' || (other && this.journal.statusOf(other) !== 'done')) {
				throw new Error(`이 일감을 하던 "${runtime.record.name}" 세션이 지금 다른 일${other ? `(${other})` : ''}을 하고 있어 맡기지 않았습니다. 그 일이 끝난 뒤 다시 누르세요.`);
			}
		}
		return runtime;
	}

	/** 진행 중인 일감을 더 빨리 하라고 그 일감을 맡은 세션에 시킨다. 검토·완료 일감은 거절한다. */
	async hurryTask(issueKey: string): Promise<{ sessionId: string; sessionName: string }> {
		await this.ready;
		await this.journal.ensureLoaded();
		this.journal.syncFromDisk();
		const key = issueKey.trim();
		const status = key ? this.journal.statusOf(key) : undefined;
		if (status === undefined) {
			throw new Error(`${key || '그'} 일감을 찾지 못했습니다.`);
		}
		if (status === 'review' || status === 'done') {
			throw new Error(`${key} 일감은 ${status === 'review' ? '검토 중이라' : '이미 완료되어'} 빨리 진행을 요청할 수 없습니다.`);
		}
		const task = (await this.getTasks()).find(item => item.issueKey === key);
		const runtime = this.taskWorker(key, task);
		for (const item of this.runtimes.values()) {
			this.dropStaleHurries(item);
			// 오류·한도로 멈춘 세션의 줄은 저절로 넘어가지 않는다. 남은 요청을 빼고 아래에서 새로 보내 하던 대화를 잇는다 (두 번 넘기지 않게).
			const stuck = item.state === 'busy' ? [] : item.queued.filter(queued => queued.hurryKey === key);
			for (const queued of stuck) {
				item.queued.splice(item.queued.indexOf(queued), 1);
			}
			if (stuck.length) {
				this.hurryRequests.delete(key);
				this.changed(true, true);
			}
		}
		if ([...this.runtimes.values()].some(item => item.queued.some(queued => queued.hurryKey === key))) {
			throw new Error(`${key} 빨리 진행 요청이 이미 줄 서 있습니다. 지금 차례가 끝나면 전달됩니다.`);
		}
		if (Date.now() - (this.hurryRequests.get(key) ?? 0) < FINISH_REQUEST_REPEAT_MS) {
			throw new Error(`${key} 빨리 진행을 방금 요청했습니다.`);
		}
		this.hurryRequests.set(key, Date.now());
		const title = task?.title ? ` 「${oneLine(task.title, 80)}」` : '';
		const text = `[${key} 빨리 진행] 일감 ${key}${title} 의 남은 일을 더 빨리 진행해 주세요. 나눠서 할 수 있는 일은 session-chat 의 request_helpers 도구로 도우미 세션을 받아 나눠 맡기고, 결과를 모아 보고하세요.`;
		try {
			// 하던 지시와 단계(진행률)는 그대로 둔다. 일감을 떠난 세션은 이 일감과 그때의 대화로 되돌리고 새 지시로 본다.
			const nudge = runtime.record.issueKey === key;
			await this.submit(runtime, text, [], { chat: true, broadcast: true, adopt: !nudge, nudge, hurryKey: key });
		} catch (error) {
			this.hurryRequests.delete(key);
			throw error;
		}
		this.addReport({ kind: 'instruction', text: `${key} 빨리 진행${title}`, targets: [runtime.record.name] });
		return { sessionId: runtime.record.id, sessionName: runtime.record.name };
	}

	/** 보고를 만드는 중이거나 줄 세운 일감 카드. 거듭 누른 요청을 막는다. */
	private readonly reportRequests = new Set<string>();
	/** 자리가 나기를 기다리는 보고. 먼저 요청한 것부터 만든다. */
	private readonly reportQueue: (() => Promise<void>)[] = [];
	private reportsRunning = 0;

	/**
	 * 일감의 지금까지 진행 상황을 보고받는다. 담당 세션의 대화 사본이 답하므로 하던 일은 멈추지 않는다.
	 * 여러 일감에 한꺼번에 요청해도 REPORTS_AT_ONCE 개씩만 만들고 나머지는 줄을 세운다.
	 */
	async requestReport(id: string): Promise<IReportRequestResult> {
		await this.ready;
		await this.journal.ensureLoaded();
		this.journal.syncFromDisk();
		const key = id.trim();
		const status = this.journal.statusOf(key);
		if (status === 'review' || status === 'done') {
			throw new Error(`${key} 일감은 ${status === 'review' ? '일을 마치고 검토 중입니다' : '이미 완료되었습니다'}. 완료 보고를 확인하세요.`);
		}
		const card = key ? taskBoard(await this.getTasks(), this.snapshot().sessions).find(item => item.id === key || item.mainId === key) : undefined;
		if (!card && status === undefined) {
			throw new Error('보고받을 일감을 찾지 못했습니다.');
		}
		const runtime = card?.mainId ? this.runtimes.get(card.mainId) : undefined;
		if (!card || !runtime) {
			throw new Error(`${key} 일감을 맡은 세션이 없습니다. 새 세션에 이 일감을 이어 하라고 맡기세요.`);
		}
		if (this.reportRequests.has(card.id)) {
			throw new Error('보고를 이미 만들고 있습니다. 잠시 뒤 보고에 나옵니다.');
		}
		const ahead = this.reportsRunning < REPORTS_AT_ONCE ? 0 : this.reportRequests.size;
		this.reportRequests.add(card.id);
		this.reportQueue.push(() => this.reportProgress(runtime, card)
			.catch(error => {
				this.options.log(`진행 보고 실패: ${error}`);
				// 요청하면 보고가 꼭 하나 온다. 만들지 못했으면 그렇게 알려, 화면이 «요청함» 으로 남지 않게 한다.
				this.addReport({ kind: 'progress', sessionId: runtime.record.id, sessionName: runtime.record.name, issueKey: card.issueKey, text: `보고를 만들지 못했습니다: ${(error as Error).message}` });
			})
			.finally(() => this.reportRequests.delete(card.id)));
		this.runReports();
		return { sessionId: runtime.record.id, sessionName: runtime.record.name, ahead };
	}

	/** 빈자리만큼 줄 선 보고를 만들기 시작한다. */
	private runReports(): void {
		while (this.reportsRunning < REPORTS_AT_ONCE && this.reportQueue.length) {
			this.reportsRunning++;
			void this.reportQueue.shift()!().finally(() => {
				this.reportsRunning--;
				this.runReports();
			});
		}
	}

	private async reportProgress(asked: IRuntime, card: ITaskBoardCard): Promise<void> {
		// 줄을 서고 답을 받는 데 길게는 몇 분이 걸린다. 지금 상태는 묻기 전과 받은 뒤에 다시 본다.
		// 일감이 있던 카드는 그 일감만 본다. 담당으로 찾으면 담당이 그사이 옮겨 간 다른 일감이 걸린다. 준비 중이던 카드만 담당으로 찾는다 (일감이 생겼을 수 있다).
		const look = async () => {
			const cards = taskBoard(await this.getTasks(), this.snapshot().sessions);
			const latest = cards.find(item => item.id === card.id) ?? (card.issueKey ? undefined : cards.find(item => item.mainId === asked.record.id));
			const issueKey = latest?.issueKey ?? card.issueKey;
			const status = issueKey && this.journal.statusOf(issueKey);
			return { latest, issueKey, finished: status === 'review' || status === 'done', deleted: !!issueKey && this.journal.isDeleted(issueKey) };
		};
		let runtime = asked;
		let answer = '';
		let failure = '';
		try {
			const { latest = card, issueKey, finished, deleted } = await look();
			if (deleted) {
				return;
			}
			// 줄을 서는 사이에 인계했으면 지금 담당에게 묻는다.
			const owner = latest.mainId ? this.runtimes.get(latest.mainId) : undefined;
			runtime = owner ?? asked;
			if (!finished) {
				if (!owner) {
					throw new Error('지금 이 일감을 맡은 세션이 없습니다');
				}
				await this.loadEntries(runtime);
				answer = (await this.askCopy(runtime, progressQuestion(issueKey ? this.taskLabel(issueKey) : `「${oneLine(latest.title, 80)}」`, describeTaskCard(latest)))).split(QUICK_FORWARD_MARK).join('').trim();
			}
		} catch (error) {
			failure = (error as Error).message;
		}
		// 그사이 일을 마쳤으면 옛 말을 완료 보고 위에 얹지 않는다.
		const { latest, issueKey, finished, deleted } = await look();
		if (deleted) {
			return;
		}
		const files = finished ? [] : await this.withResultFiles(runtime, await this.existingFiles(runtime, findFileMentions(answer)), 4, issueKey);
		const said = finished ? '답을 받는 사이에 일을 마쳤습니다. 완료 보고를 확인하세요.' : answer || `담당 세션의 말을 받지 못해 앙상블이 아는 상태만 보고합니다: ${failure || '빈 답'}`;
		const text = [said, ...(latest ? ['', '지금 상태', describeTaskCard(latest)] : [])].join('\n');
		this.addReport({ kind: 'progress', sessionId: runtime.record.id, sessionName: runtime.record.name, issueKey, ...this.textReport(text, files) });
	}

	private startingCleanup: Promise<{ sessionId: string; sessionName: string; existing: boolean }> | undefined;

	/** 테스트 데이터·부산물 정리 담당을 만든다. 거듭 눌러도 하나만 만든다. */
	startCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }> {
		const starting = this.startingCleanup;
		if (starting) {
			return starting.then(result => ({ ...result, existing: true }));
		}
		const started = this.createCleanup().finally(() => { this.startingCleanup = undefined; });
		this.startingCleanup = started;
		return started;
	}

	private cleaning(record: IStoredSession): boolean {
		return !!record.cleanupKey && record.cleanupKey === record.issueKey;
	}

	private async createCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }> {
		await this.ready;
		await this.journal.ensureLoaded();
		this.journal.syncFromDisk();
		const current = [...this.runtimes.values()].find(runtime => this.cleaning(runtime.record) && !runtime.record.hidden
			&& (runtime.state === 'busy' || runtime.pendingQuestions.size > 0 || this.activeTask(runtime)));
		if (current) {
			return { sessionId: current.record.id, sessionName: current.record.name, existing: true };
		}
		const tasks = await this.getTasks();
		const events = (await Promise.all(tasks.map(task => this.journal.getEvents(task.issueKey)))).flat();
		const inventory = await writeCleanupInventory({
			dataDir: this.options.dataDir, historyDir: this.options.historyDir, taskDir: this.options.taskDir,
			sessions: [...this.runtimes.values()].map(({ record, state }) => ({
				id: record.id, name: record.name, issueKey: record.issueKey, busy: state === 'busy',
				folders: [record.cwd, record.mainFolder].filter((folder): folder is string => !!folder),
			})),
			otherFolders: this.externalSessions.flatMap(session => session.cwd ? [{ name: session.name, folder: session.cwd }] : []),
			workFolders: events.map(event => event.worktree).filter((folder): folder is string => !!folder),
			linkedFiles: this.reports.flatMap(report => report.files?.map(file => file.path) ?? []),
		});
		// 어떤 AI 가 맡을지는 관리창에서 맡기는 새 일과 같은 기준으로 정한다.
		const kind = planDispatch(CLEANUP_NAME, [], this.usagePreference(), undefined, this.sessionDefaults.kind).kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
		const runtime = await this.createOwned({ kind, cwd: dirname(inventory) }, { rememberFolder: false, origin: 'dispatch' });
		try {
			await this.recordTask(runtime, CLEANUP_NAME, () => [], true, CLEANUP_NAME);
			runtime.record.cleanupKey = runtime.record.issueKey;
			await this.submit(runtime, cleanupInstruction(inventory), [], { broadcast: true });
		} catch (error) {
			// 지시를 받지 못한 담당을 남기면 다시 눌러도 그 세션만 돌아온다.
			const key = runtime.record.issueKey;
			await this.deleteSession(runtime.record.id, true);
			if (key) { await this.journal.setDeleted(key, true); }
			throw error;
		}
		return { sessionId: runtime.record.id, sessionName: runtime.record.name, existing: false };
	}

	async removeTaskFromBoard(issueKey: string, removed: boolean): Promise<void> {
		await this.ready;
		if (removed) { this.assertAvailable(issueKey); }
		return this.journal.setRemoved(issueKey, removed);
	}

	async deleteTask(issueKey: string): Promise<void> {
		await this.ready;
		const key = issueKey.trim();
		if (!key) {
			throw new Error('지울 일감을 고르세요.');
		}
		this.assertAvailable(key);
		await this.journal.setDeleted(key, true);
		// 일감만 지우고 작업 중인 도우미와 부모의 연결은 유지한다.
		for (const runtime of this.runtimes.values()) {
			const record = runtime.record;
			if (record.issueKey !== key) {
				continue;
			}
			record.issueKey = undefined;
			record.taskNote = undefined;
			record.turnFailed = undefined;
			// 에이전트는 일감 키를 환경 변수로 받는다. 다음 차례부터 일감 없이 뜨게 한다.
			if (runtime.process) {
				if (runtime.state === 'busy') {
					runtime.restartWhenIdle = true;
				} else {
					this.replaceProcess(runtime);
				}
			}
			this.syncBusSession(runtime);
		}
		this.addReport({ kind: 'system', text: `일감 ${key} 을(를) 지웠습니다. 그 일감을 든 세션은 일감에서 풀었습니다.` });
		this.changed(true, true);
		this.tasksSignal.send();
	}

	async resumeStalled(sessionIds?: readonly string[]): Promise<IResumeStalledResult> {
		await this.ready;
		await this.journal.ensureLoaded();
		const resumed: string[] = [];
		const failed: { id: string; name: string; error: string }[] = [];
		for (const runtime of [...this.runtimes.values()].filter(item => (!sessionIds || sessionIds.includes(item.record.id)) && this.isStalled(item))) {
			if (!this.stillStalled(runtime)) { continue; }
			try {
				if (runtime.record.limitStop || this.failedOpenTask(runtime)) {
					await this.continueStopped(runtime, 'manual');
				} else {
					await this.deliverNextQueued(runtime); // 하던 일은 끝났고 줄 선 일만 남았다.
				}
				resumed.push(runtime.record.name);
			} catch (error) {
				failed.push({ id: runtime.record.id, name: runtime.record.name, error: (error as Error).message });
				await this.notice(runtime, 'error', `멈춘 일을 이어 가지 못했습니다: ${(error as Error).message}`);
			}
		}
		if (resumed.length) {
			this.addReport({ kind: 'system', text: `멈춘 일 ${resumed.length}개를 이어서 하라고 깨웠습니다: ${resumed.join(', ')}` });
		}
		this.changed(true, true);
		return { resumed, failed };
	}

	/** 앞 세션을 깨우는 사이에 다른 누름이나 한도 풀림이 먼저 깨웠거나 지웠으면 건너뛴다. */
	private stillStalled(runtime: IRuntime): boolean {
		return this.runtimes.get(runtime.record.id) === runtime && this.isStalled(runtime);
	}

	/** 공급자가 알려 준 사용량 창 가운데 막힌 창이 풀리는 가장 늦은 때. 모르면 undefined. */
	private knownLimitReset(kind: SessionKind): number | undefined {
		const windows = this.providers.getAll().find(provider => provider.kind === kind)?.limits?.windows ?? [];
		const resets = windows.filter(window => window.status === 'rejected' && window.resetsAt && window.resetsAt > Date.now()).map(window => window.resetsAt!);
		return resets.length ? Math.max(...resets) : undefined;
	}

	/** 한도가 풀린 세션의 멈춘 일을 이어서 하게 한다. 1분마다 본다. */
	private async resumeAfterLimits(): Promise<void> {
		const now = Date.now();
		const due = [...this.runtimes.values()].filter(runtime => runtime.record.limitStop && this.isStalled(runtime) && now >= this.limitResumeAt(runtime.record.limitStop));
		const resumed: string[] = [];
		for (const runtime of due) {
			if (!this.stillStalled(runtime)) { continue; }
			const record = runtime.record;
			if ((record.limitResumes ?? 0) >= MAX_LIMIT_RESUMES) {
				record.limitStop = undefined;
				if (record.helperOf && !this.helpersWorking(record.id)) {
					await this.completeHelper(runtime, '끝내지 못했습니다: 사용 한도 자동 재개 횟수를 모두 사용했습니다.');
					continue;
				}
				await this.notice(runtime, 'warning', `한도가 풀린 뒤 ${MAX_LIMIT_RESUMES}번 이어서 했지만 또 한도에 걸려 더는 알아서 이어 가지 않습니다. 메시지를 보내거나 관리창의 "멈춘 일 깨우기" 로 이어서 하세요.`);
				this.changed(true, true);
				continue;
			}
			try {
				await this.continueStopped(runtime, 'limit');
				resumed.push(record.name);
			} catch (error) {
				await this.notice(runtime, 'error', `한도가 풀렸지만 멈춘 일을 이어 가지 못했습니다: ${(error as Error).message}`);
			}
		}
		if (resumed.length) {
			this.addReport({ kind: 'system', text: `사용 한도가 풀려 멈춘 일 ${resumed.length}개를 이어서 합니다: ${resumed.join(', ')}` });
		}
	}

	/**
	 * 사용 한도·오류로 끝나지 못한 차례를 이어서 하게 한다. 대화는 같은 공급자 대화로 재개한다.
	 * limit: 한도가 풀려 앙상블이 알아서. manual: 사용자가 "멈춘 일 깨우기" 로.
	 */
	private async continueStopped(runtime: IRuntime, reason: 'limit' | 'manual'): Promise<void> {
		// 긴 기록을 읽거나 CLI 업데이트를 기다리는 사이에 또 눌러도 같은 글을 두 번 넘기지 않는다.
		runtime.resuming = true;
		try {
			await this.sendContinue(runtime, reason);
		} finally {
			runtime.resuming = undefined;
			this.changed(true, true);
		}
	}

	private async sendContinue(runtime: IRuntime, reason: 'limit' | 'manual'): Promise<void> {
		const record = runtime.record;
		record.limitStop = undefined;
		if (reason === 'manual') { record.pausedByUser = undefined; }
		record.turnFailed = undefined;
		record.limitResumes = reason === 'limit' ? (record.limitResumes ?? 0) + 1 : undefined;
		record.nudge = undefined;
		const entries = await this.loadEntries(runtime);
		// 공급자 대화가 생기기 전에 멈췄으면 에이전트가 지시를 모른다. 넘겼던 글을 함께 넘긴다.
		const lost = this.lostInstruction(runtime, entries);
		const text = [
			reason === 'limit'
				? '[사용 한도 풀림] 사용 한도에 걸려 하던 작업이 중간에 멈췄는데, 이제 한도가 풀렸습니다.'
				: '[멈춘 일 이어 하기] 지난 차례가 사용 한도나 오류로 끝나지 못하고 멈췄습니다. 사용자가 이어서 하라고 깨웠습니다.',
			'대화 기록을 보고 멈춘 곳부터 이어서 끝내세요. 이미 끝낸 단계는 다시 하지 말고, 마지막에 실행하던 명령이 끝났는지 먼저 확인하세요.',
			...(lost ? ['', '받은 지시:', lost] : []),
		].join('\n');
		await this.notice(runtime, 'info', reason === 'limit' ? '사용 한도가 풀려 멈춘 일을 이어서 합니다.' : '멈춘 일을 이어서 하라고 깨웠습니다.');
		void this.recordTask(runtime, '', issueKey => [
			{ ...this.taskEventBase(runtime, issueKey), kind: 'message', summary: reason === 'limit' ? '사용 한도가 풀려 멈춘 작업을 이어서 함' : '멈춘 작업을 이어서 하라고 깨움', actor: reason === 'limit' ? 'system' as const : 'user' as const },
		], false);
		this.touch(runtime, '멈춘 일 이어 하기');
		await this.deliver(runtime, text, [], { feedbackKey: this.fixesFeedback(runtime) ? record.issueKey : undefined });
	}

	// ---- 관리창 ----

	/** AI 별 설치·로그인·남은 사용량. */
	async getProviders(): Promise<IProviderStatus[]> {
		return this.providers.getAll();
	}

	/** AI 로그인과 사용량을 지금 다시 확인한다. */
	async refreshProviders(): Promise<IProviderStatus[]> {
		await Promise.all([this.providers.refresh(), this.codexModels.ensure(true), this.claudeModels.ensure(true, CLAUDE_MODELS_WAIT_MS)]);
		return this.providers.getAll();
	}

	async getReports(limit = 100, withQuiet = false): Promise<ISessionReport[]> {
		await this.ready;
		// 알리지 않게 바꾸기 전에 쌓인 지시·알림 기록도 흐름에서 뺀다.
		const shown = withQuiet ? this.reports : this.reports.filter(report => !report.quiet && report.kind !== 'instruction' && report.kind !== 'system');
		return shown.slice(-Math.max(1, Math.min(limit, MAX_REPORTS))).reverse().map(publicReport);
	}

	async getReport(reportId: string): Promise<ISessionReportDetail | undefined> {
		await this.ready;
		const report = this.reports.find(candidate => candidate.id === reportId);
		return report ? { ...publicReport(report), body: report.body ?? report.text } : undefined;
	}

	async getPendingQuestions(): Promise<IPendingQuestion[]> {
		await this.ready;
		const result: IPendingQuestion[] = [];
		for (const runtime of this.runtimes.values()) {
			if (runtime.record.hidden || (!runtime.pendingPermissions.size && !runtime.pendingQuestions.size)) {
				continue;
			}
			const entries = await this.loadEntries(runtime);
			for (const entry of entries) {
				if (entry.type === 'question' && entry.answer === undefined && (runtime.pendingPermissions.has(entry.id) || runtime.pendingQuestions.has(entry.id))) {
					result.push({ sessionId: runtime.record.id, sessionName: runtime.record.name, kind: runtime.record.kind, entry });
				}
			}
		}
		return result.sort((a, b) => a.entry.ts - b.entry.ts);
	}

	async broadcast(sessionIds: readonly string[], text: string, attachments: readonly ISessionAttachment[] = []): Promise<IBroadcastResult> {
		await this.ready;
		const body = text.trim();
		if (!body && !attachments.length) {
			throw new Error('보낼 지시가 비어 있습니다.');
		}
		const ids = [...new Set(sessionIds)];
		if (!ids.length) {
			throw new Error('지시를 받을 세션을 고르세요.');
		}
		const failed: { id: string; name: string; error: string }[] = [];
		const targets: string[] = [];
		let externalText: string | undefined; // 다른 앱의 세션에 보낼 글 (첨부는 저장한 경로를 글 끝에 적는다)
		// 일감 카드에 보낸 지시는 글머리에 [AI-1] 이 붙는다. 대괄호 없이 'AI-1 처럼' 으로 시작한 말은 참고일 뿐이다.
		const addressed = /^\s*\[[^\]]+\]/.test(body) ? addressedTaskKey(body) : undefined;
		for (const id of ids) {
			const runtime = this.runtimes.get(id);
			if (runtime) {
				const refusal = this.reviewerRefusal(runtime);
				if (refusal) {
					failed.push({ id, name: runtime.record.name, error: refusal });
					continue;
				}
				try {
					// 글 가운데에 적힌 일감은 따라가지 않고, 글머리에 적힌 일감만 그 일감의 지시로 본다
					const adopt = !!addressed && this.mentionedTask(runtime, body) === addressed;
					await this.submit(runtime, body, attachments, { broadcast: true, adopt });
					targets.push(runtime.record.name);
				} catch (error) {
					failed.push({ id, name: runtime.record.name, error: (error as Error).message });
				}
				continue;
			}
			// 다른 앱의 세션: 버스의 받은 편지함으로 전한다. 그 세션이 session_inbox 로 확인하면 읽는다.
			const external = this.externalSessions.find(session => session.id === id);
			if (external && this.bus?.connected) {
				try {
					externalText ??= await this.withAttachmentPaths(body, attachments);
					await this.bus.request('send', { from: COMMAND_CENTER_SENDER.id, fromName: COMMAND_CENTER_SENDER.name, fromKind: 'user', to: id, text: externalText });
					targets.push(external.name);
				} catch (error) {
					failed.push({ id, name: external.name, error: (error as Error).message });
				}
				continue;
			}
			failed.push({ id, name: external?.name ?? id, error: '세션을 찾지 못했습니다. 지워졌거나 연결이 끊겼을 수 있습니다.' });
		}
		if (targets.length) {
			this.addReport({ kind: 'instruction', text: excerpt(body || `첨부 ${attachments.length}개`), targets });
		}
		return { sent: targets.length, failed };
	}

	// ---- 알아서 맡기기 ----

	/**
	 * 리뷰어에게는 리뷰 말고 다른 일을 맡기지 않는다 (관리창·휴대폰에서 직접 골라 맡기기·일괄 지시도). 맡길 수 없으면 그 까닭.
	 * 사용자가 리뷰어의 대화에 직접 쓰는 말과 다른 세션의 리뷰 요청은 막지 않는다.
	 */
	private reviewerRefusal(runtime: IRuntime): string | undefined {
		if (this.isHelper(runtime)) {
			return '도우미 전용 세션에는 관리창에서 일을 맡길 수 없습니다.';
		}
		return runtime.record.reviewer
			? `"${runtime.record.name}" 세션은 리뷰어라 리뷰 말고 다른 일은 맡길 수 없습니다. 다른 세션을 고르거나, 리뷰어 지정을 푼 뒤 맡기세요.`
			: undefined;
	}

	private dispatchCandidates(): IDispatchCandidate[] {
		this.journal.syncFromDisk();
		// 리뷰어는 지시 배정·오래 쉰 세션 정리 대상이 아니다 (사용자가 정한 역할만 한다)
		return [...this.runtimes.values()].filter(runtime => !this.inReview(runtime) && !runtime.record.reviewer && !this.isHelper(runtime)).map(runtime => {
			const record = runtime.record;
			return {
				id: record.id, name: record.name, kind: record.kind, baseName: record.baseName, issueKey: record.issueKey, cwd: record.cwd, state: runtime.state,
				taskDone: !!record.issueKey && this.journal.statusOf(record.issueKey) === 'done',
				pendingQuestions: runtime.pendingPermissions.size + runtime.pendingQuestions.size + runtime.queued.length + runtime.held.length,
				keepAwake: record.keepAwake, hidden: record.hidden, contextTokens: record.usage?.contextTokens, lastActivityAt: record.lastActivityAt, work: record.work,
				lastWorkAt: Math.max(record.work?.instructionAt ?? 0, record.work?.taskAt ?? 0, record.work?.reportAt ?? 0,
					record.lastActivity || record.work?.instructionAt ? record.lastActivityAt : 0) || undefined,
			};
		});
	}

	/** 지금 AI 별 남은 사용량으로 본, 먼저 고를 AI 와 피할 AI (설정에서 끄면 없음). */
	private usagePreference(): IUsagePreference {
		const usages: IKindUsage[] = this.providers.getAll()
			.filter(provider => provider.kind === SessionKind.Claude || provider.kind === SessionKind.Codex)
			.map(provider => ({
				kind: provider.kind === SessionKind.Codex ? 'codex' : 'claude',
				label: provider.label,
				available: provider.installed && provider.loggedIn !== false,
				remaining: remainingPercent(provider.limits?.windows),
			}));
		return usagePreference(usages, this.usageRouting);
	}

	/** 설정 없이 호출하면 새 세션의 기본 도구만 바꾼다. */
	async setSessionDefaults(kind: SessionKind, settings?: IDispatchSettings): Promise<void> {
		await this.ready;
		if (kind !== SessionKind.Claude && kind !== SessionKind.Codex) { throw new Error('지원하지 않는 AI입니다.'); }
		if (settings) {
			const valid = await this.checkedSettings(kind, settings);
			if (kind === SessionKind.Codex && valid.effort && resolveCodexChoice(this.codexModels.value, valid.model, valid.effort).effort !== valid.effort) {
				throw new Error('이 모델에서 지원하지 않는 생각 깊이입니다.');
			}
			this.sessionDefaults = { ...this.sessionDefaults, [kind]: valid };
		} else {
			this.sessionDefaults = { ...this.sessionDefaults, kind };
		}
		this.changed();
	}

	private async checkedSettings(kind: SessionKind, value: IDispatchSettings): Promise<IDispatchSettings> {
		if (kind !== SessionKind.Claude && kind !== SessionKind.Codex) {
			throw new Error('지원하지 않는 AI입니다.');
		}
		const valid = await this.settingsFor(kind, value);
		for (const key of ['model', 'effort', 'permissionMode'] as const) {
			if (value[key] !== undefined && value[key] !== valid[key]) {
				throw new Error('현재 지원하지 않는 설정입니다. 모델과 생각 깊이, 권한을 확인하세요.');
			}
		}
		return valid;
	}

	/** 모델을 유지할 경우에도 모든 대상이 요청한 깊이를 지원해야 한다. */
	private checkDepth(settings: IDispatchSettings, records: IStoredSession[]): void {
		if (!settings.model && !settings.effort) { return; }
		const catalog = this.codexModels.value;
		for (const record of records) {
			const effort = settings.effort ?? record.effort;
			if (!effort) { continue; }
			const model = settings.model ?? record.model;
			if (resolveCodexChoice(catalog, model, effort).effort !== effort) {
				throw new Error(record.name + ' 세션의 모델이 생각 깊이 ' + effort + '을 지원하지 않습니다. 모델과 깊이를 함께 확인하세요.');
			}
		}
	}

	/** 기본 설정은 보존하고 실제 프로세스에 전달하는 값만 바꾼다. */
	async setContextOptimization(value: Partial<IContextOptimization>): Promise<void> {
		await this.ready;
		if (!value || !Object.keys(value).length || Object.entries(value).some(([key, item]) => (key !== 'dots' && key !== 'concise') || typeof item !== 'boolean')) {
			throw new Error('컨텍스트 최적화 설정이 올바르지 않습니다.');
		}
		const next = { ...this.contextOptimization, ...value };
		if (next.dots === this.contextOptimization.dots && next.concise === this.contextOptimization.concise) { return; }
		this.contextOptimization = next;
		for (const rt of this.runtimes.values()) {
			if (!rt.process) { continue; }
			if (rt.state === 'busy') { rt.restartWhenIdle = true; }
			else { this.replaceProcess(rt); }
		}
		this.changed(true, true);
	}

	async setEconomy(value: IEconomySettings): Promise<void> {
		await this.ready;
		const next: { enabled: boolean; claude?: IDispatchSettings; codex?: IDispatchSettings } = { enabled: value.enabled === true };
		for (const kind of [SessionKind.Claude, SessionKind.Codex]) {
			const input = value[kind];
			if (input?.model || input?.effort) {
				const choice = { model: input.model, effort: input.effort };
				if (next.enabled) {
					await this.checkedSettings(kind, choice);
				}
				next[kind] = choice;
			}
		}
		if (next.enabled && next.codex) {
			this.checkDepth(next.codex, [...this.runtimes.values()].map(rt => rt.record).filter(record => record.kind === SessionKind.Codex));
		}
		const before = new Map([...this.runtimes.values()].map(rt => [rt, this.agentChoice(rt.record)]));
		this.economy = next;
		for (const [rt, previous] of before) {
			const choice = this.agentChoice(rt.record);
			const changes = (['model', 'effort'] as const).filter(key => previous[key] !== choice[key]);
			if (!changes.length) { continue; }
			rt.record.liveModel = undefined;
			if (!rt.process) { continue; }
			if (rt.state === 'busy') {
				rt.restartWhenIdle = true;
				for (const key of changes) { rt.pendingSettings.add(key); }
			} else {
				this.replaceProcess(rt);
			}
		}
		this.changed(true, true);
	}

	async applyBulkSettings(kind: SessionKind, settings: IDispatchSettings): Promise<number> {
		await this.ready;
		const valid = await this.checkedSettings(kind, settings);
		if (!valid.model && !valid.effort && !valid.permissionMode) { return 0; }
		const targets = [...this.runtimes.values()].map(rt => rt.record).filter(record => record.kind === kind && !record.hidden && !record.reviewer);
		if (kind === SessionKind.Codex) {
			this.checkDepth(valid, targets);
			if (this.economy.enabled && this.economy.codex) {
				this.checkDepth(this.economy.codex, targets.map(record => ({ ...record, model: valid.model ?? record.model, effort: valid.effort ?? record.effort })));
			}
		}
		let count = 0;
		for (const record of targets) {
			if (record.hidden || record.reviewer || !this.runtimes.has(record.id)) { continue; }
			if ((!valid.model || valid.model === record.model) && (!valid.effort || valid.effort === record.effort)
				&& (!valid.permissionMode || valid.permissionMode === record.permissionMode)) { continue; }
			await this.updateSession(record.id, valid);
			count++;
		}
		this.changed(true, true);
		return count;
	}

	async setUsageRouting(value: Partial<IUsageRouting>): Promise<IUsageRouting> {
		await this.ready;
		this.usageRouting = normalizeUsageRouting({ ...this.usageRouting, ...value });
		this.changed(true, true);
		return this.usageRouting;
	}

	async setFolderSettings(value: IFolderSettings): Promise<IFolderSettings> {
		await this.ready;
		const next = normalizeFolderSettings(value);
		// 새로 적거나 바꾼 폴더만 본다. 예전에 둔 폴더가 지워졌다고 다른 규칙을 고치지 못하면 안 된다 (없는 폴더 규칙은 맡길 때 건너뛴다).
		const before = [this.folderSettings.defaultFolder, ...this.folderSettings.rules.map(rule => rule.folder)];
		for (const folder of [next.defaultFolder, ...next.rules.map(rule => rule.folder)]) {
			if (folder && !before.some(old => sameFolder(old, folder)) && !(await fs.promises.stat(folder).catch(() => undefined))?.isDirectory()) {
				throw new Error(`작업 폴더를 찾지 못했습니다: ${folder}`);
			}
		}
		this.folderSettings = next;
		this.changed(true, true);
		return this.folderSettings;
	}

	/** 지시에 나온 주제의 작업 폴더 (설정의 주제별 폴더). 폴더가 없어졌으면 없음. */
	private async topicFolderFor(text: string): Promise<{ readonly folder: string; readonly word: string } | undefined> {
		const match = topicFolder(text, this.folderSettings.rules);
		const exists = match ? (await fs.promises.stat(match.rule.folder).catch(() => undefined))?.isDirectory() : false;
		return match && exists ? { folder: match.rule.folder, word: match.word } : undefined;
	}

	/**
	 * 세션의 작업 폴더를 옮긴다 (관리창에서 다른 주제의 일을 받을 때). 쉬는 세션만: 떠 있는 프로세스는 끄고 다음 차례에 새 폴더로 띄운다.
	 * Claude 대화는 새 폴더 쪽에 복사해 이어 가고, 못 하면 새 대화로 시작한다 (leaves: 다른 대화로 할 일이라 지금 대화는 복사하지 않는다).
	 * 돌려주는 것은 알림에 붙일 한 줄.
	 */
	private async moveSessionFolder(runtime: IRuntime, folder: string, word: string, leaves: boolean): Promise<string> {
		const record = runtime.record;
		const from = record.cwd;
		let fresh = false;
		if (!leaves && record.kind === SessionKind.Claude && record.providerSessionId && !await carryClaudeConversation(record.providerSessionId, folder)) {
			record.providerSessionId = undefined;
			fresh = true;
		}
		record.cwd = folder;
		record.mainFolder = undefined;
		runtime.pendingFolders.clear(); runtime.folderVotes = [];
		if (runtime.process) {
			this.replaceProcess(runtime);
		}
		this.syncBusSession(runtime);
		this.changed(true, true);
		await this.notice(runtime, 'info', `작업 폴더를 옮겼습니다: ${from} → ${folder} (주제 "${word}")${fresh ? '. 이전 대화를 이어 가지 못해 새 대화로 시작합니다.' : ''}`);
		return `작업 폴더를 ${basename(folder)} 로 옮김 (주제 "${word}")${fresh ? ', 새 대화로 시작' : ''}`;
	}

	/**
	 * 주제 폴더로 옮겨도 되는 세션인지. 하던 일·답 기다림이 있거나, 하던 일로 골라졌으면(일감 한가운데서 다른 저장소로 가면 안 된다) 옮기지 않는다.
	 * 남는 세션을 데려온 경우(idle)는 옮기고, 직접 고른 세션은 끝나지 않은 일감에 묶여 있지 않을 때만 옮긴다.
	 */
	private canMoveFolder(runtime: IRuntime, route: DispatchRoute | 'chosen'): boolean {
		if (runtime.state === 'busy' || runtime.pendingPermissions.size || runtime.pendingQuestions.size) {
			return false;
		}
		if (route === 'idle') {
			return true;
		}
		if (route !== 'chosen') {
			return false;
		}
		const key = runtime.record.issueKey;
		const status = key ? this.journal.statusOf(key) : undefined;
		return status !== 'todo' && status !== 'doing' && status !== 'review';
	}

	/** 알아서 만드는 새 세션의 작업 폴더: 설정의 기본 폴더, 없으면 가장 최근에 고른 폴더. 둘 다 없으면 세션 전용 폴더. */
	private async defaultFolder(): Promise<string | undefined> {
		const preset = this.folderSettings.defaultFolder;
		if (preset && (await fs.promises.stat(preset).catch(() => undefined))?.isDirectory()) {
			return preset;
		}
		for (const folder of this.recentFolders) {
			const stat = await fs.promises.stat(folder).catch(() => undefined);
			if (stat?.isDirectory()) {
				return folder;
			}
		}
		return undefined;
	}

	async planDispatch(text: string): Promise<IDispatchPlan> {
		await this.ready;
		const topic = await this.topicFolderFor(text);
		const plan = planDispatch(text.trim(), this.dispatchCandidates(), this.usagePreference(), topic?.folder, this.sessionDefaults.kind);
		// 지시 글에 적은 설정을 미리 보인다 (받을 세션의 AI 가 받는 값만).
		const kind = plan.sessionId ? this.runtimes.get(plan.sessionId)?.record.kind : plan.kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
		const options = kind ? await this.getProviderOptions(kind) : undefined;
		const settings = options ? describeSettings(options, requestedSettings(text, options)) : '';
		const unread = options && kind ? unreadSettingsNote(text, options, kind) : undefined;
		const reason = [plan.reason, settings, unread].filter(Boolean).join(' · ');
		if (plan.route === 'new') {
			const folder = topic?.folder ?? await this.defaultFolder();
			return { ...plan, reason: `${reason} · 폴더 ${folder ? basename(folder) : '세션 전용 폴더'}${topic ? ` (주제 "${topic.word}")` : ''}` };
		}
		const target = plan.sessionId ? this.runtimes.get(plan.sessionId) : undefined;
		if (topic && target && !sameFolder(target.record.cwd, topic.folder)) {
			await this.journal.ensureLoaded();
			return { ...plan, reason: this.canMoveFolder(target, plan.route) ? `${reason} · 폴더를 ${basename(topic.folder)} 로 옮김 (주제 "${topic.word}")` : `${reason} · 하던 일이 있어 폴더는 그대로` };
		}
		return { ...plan, reason };
	}

	async dispatch(text: string, sessionId?: string, settings?: IDispatchSettings, attachments: readonly ISessionAttachment[] = []): Promise<IDispatchResult> {
		await this.ready;
		const body = text.trim();
		if (!body) {
			// 누구에게 맡길지·새 세션 이름을 지시 글로 정하므로, 첨부만으로는 맡기지 않는다.
			throw new Error(attachments.length ? '첨부와 함께 할 일을 적으세요.' : '보낼 지시가 비어 있습니다.');
		}
		let plan: IDispatchPlan;
		let runtime: IRuntime;
		let created = false;
		/** 지시 글에 적은 설정으로 만들거나 바꾼 것. 맡긴 뒤 알림에 보여, 잘못 읽었으면 바로 알아채게 한다. */
		let settingsNote: string | undefined;
		/** 지시에 나온 주제의 작업 폴더 (설정의 주제별 폴더). */
		const topic = await this.topicFolderFor(body);
		let folderNote: string | undefined;
		if (sessionId) {
			runtime = this.runtime(sessionId);
			await runtime.taskQueue;
			this.assertAvailable(runtime.record.issueKey);
			const refusal = this.reviewerRefusal(runtime);
			if (refusal) {
				throw new Error(refusal);
			}
			plan = { route: 'continue', sessionId, sessionName: runtime.record.name, reason: '직접 고른 세션' };
		} else {
			plan = planDispatch(body, this.dispatchCandidates(), this.usagePreference(), topic?.folder, this.sessionDefaults.kind);
			if (plan.sessionId && this.runtimes.has(plan.sessionId)) {
				runtime = this.runtime(plan.sessionId);
			} else {
				// 지시에서 말한 AI 로 만든다 (코덱스로 → Codex). 고른 설정은 그 AI 가 받는 값만 쓴다.
				const kind = plan.kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
				// 지시 글에 적은 모델·생각 깊이·권한이 관리창에서 고른 설정보다 앞선다.
				const kindOptions = await this.getProviderOptions(kind);
				const written = requestedSettings(body, kindOptions);
				const requested = { ...settings, ...written };
				const fitted = this.supportedSettings(kindOptions, requested);
				settingsNote = describeSettings(kindOptions, written) || undefined;
				if (topic) {
					folderNote = `작업 폴더 ${basename(topic.folder)} (주제 "${topic.word}")`;
				}
				runtime = await this.createOwned({
					kind, cwd: topic?.folder ?? await this.defaultFolder(),
					model: requested.model === '' ? '' : fitted.model,
					effort: requested.effort === '' ? '' : fitted.effort, permissionMode: fitted.permissionMode,
				}, { rememberFolder: false, origin: 'dispatch' });
				plan = { ...plan, route: 'new' };
				created = true;
			}
			// 새로 맡은 일에 맞춰 임시 이름을 짓는다. 일감이 생기면 일감 이름으로 바뀐다.
			// 설정을 먼저 지운다: "클로드로 높음으로" 처럼 맡길 AI 뒤에서만 설정으로 읽는 말은 "클로드로" 가 있어야 찾는다.
			if (plan.route !== 'continue') {
				this.setAlias(runtime, aliasFromText(withoutKindRequest(withoutSettingRequests(body))) || aliasFromText(body));
			}
		}
		if (!created) {
			// 이미 있던 세션에 맡겨도 지시 글에 적은 설정은 그 세션에 적용한다 (하던 일 중이면 되는 것은 바로, 나머지는 차례가 끝난 뒤).
			settingsNote = await this.applyRequestedSettings(runtime, body);
			// 남는 세션을 데려왔으면 주제 폴더로 옮긴다. 하던 일이 있는 세션은 그대로 두고 알리기만 한다.
			if (topic && !sameFolder(runtime.record.cwd, topic.folder)) {
				await this.journal.ensureLoaded();
				const leaves = !!this.turnTarget(runtime, body, { origin: 'dispatch', adopt: true, fresh: plan.route === 'idle' }).conversation;
				folderNote = this.canMoveFolder(runtime, sessionId ? 'chosen' : plan.route)
					? await this.moveSessionFolder(runtime, topic.folder, topic.word, leaves)
					: `하던 일이 있어 작업 폴더는 그대로 (주제 "${topic.word}" 폴더: ${basename(topic.folder)})`;
			}
		}
		// 설정처럼 적었는데 읽지 못한 말이 있으면 알린다 (모델·생각 깊이가 바뀌지 않은 것을 바로 알게).
		const unreadNote = unreadSettingsNote(body, await this.getProviderOptions(runtime.record.kind), runtime.record.kind);
		settingsNote = [settingsNote, folderNote, unreadNote].filter(Boolean).join(' · ') || undefined;
		await this.journal.ensureLoaded();
		// 일감 키를 말했으면 그 일감을 따르고, 끝난 일감에 묶인 세션은 새 일감으로 한다. 남는 세션을 데려왔으면 대화를 비운다.
		await this.submit(runtime, body, attachments, { broadcast: true, adopt: true, fresh: plan.route === 'idle' });
		const result: IDispatchResult = { ...plan, sessionId: runtime.record.id, sessionName: runtime.record.name, settingsNote };
		this.addReport({ kind: 'instruction', text: excerpt(body), targets: [runtime.record.name], route: sessionId ? 'chosen' : plan.route, reason: settingsNote ? `${plan.reason} · ${settingsNote}` : plan.reason });
		return result;
	}

	/** 지시 글에 적은 모델·생각 깊이·권한 가운데 그 세션과 다른 것을 세션에 적용한다. */
	private async applyRequestedSettings(runtime: IRuntime, text: string): Promise<string | undefined> {
		const record = runtime.record;
		const options = await this.getProviderOptions(record.kind);
		const wanted = requestedSettings(text, options);
		const change: { model?: string; effort?: string; permissionMode?: string } = {};
		if (wanted.model && wanted.model !== record.model) {
			change.model = wanted.model;
		}
		if (wanted.effort && wanted.effort !== record.effort) {
			change.effort = wanted.effort;
		}
		if (wanted.permissionMode && wanted.permissionMode !== record.permissionMode) {
			change.permissionMode = wanted.permissionMode;
		}
		if (!Object.keys(change).length) {
			return undefined;
		}
		await this.updateSession(record.id, change);
		return `${describeSettings(options, change)}(으)로 바꿈`;
	}

	/** 새 세션에 쓸 설정 가운데 그 AI 가 받는 값만 남긴다 (다른 AI 의 모델 이름 등은 버린다). */
	private async settingsFor(kind: SessionKind, settings: IDispatchSettings | undefined): Promise<IDispatchSettings> {
		if (!settings?.model && !settings?.effort && !settings?.permissionMode) {
			return {};
		}
		return this.supportedSettings(await this.providerOptions(kind), settings);
	}

	private supportedSettings(options: IProviderOptions, settings: IDispatchSettings): IDispatchSettings {
		const keep = (value: string | undefined, choices: readonly { id: string; disabled?: boolean }[], fallback: string | undefined) =>
			value && (value === fallback || choices.some(choice => choice.id === value && !choice.disabled)) ? value : undefined;
		return {
			model: keep(settings.model, options.models, options.defaultModel),
			effort: keep(settings.effort, options.efforts, options.defaultEffort),
			permissionMode: keep(settings.permissionMode, options.permissionModes, options.defaultPermissionMode),
		};
	}

	async setCliUpdatePolicy(kind: SessionKind, policy: ICliUpdatePolicy): Promise<void> {
		await this.ready;
		this.cliUpdater.setPolicy(kind, policy);
	}

	async updateCliNow(kind: SessionKind): Promise<void> {
		await this.ready;
		await this.cliUpdater.updateNow(kind);
	}

	async setIdleCleanup(ms: number): Promise<void> {
		await this.ready;
		this.idleCleanupMs = Number.isFinite(ms) && ms > 0 ? Math.max(60_000, Math.round(ms)) : 0;
		this.changed();
		// 바꾼 기준은 바로 적용한다. 다음 주기까지 기다리지 않는다.
		if (this.idleCleanupMs) {
			this.cleanupIdleSessions().catch(error => this.options.log(`쉬는 세션 정리 실패: ${error}`));
		}
	}

	async askNow(sessionId: string, text: string, entryId?: string): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		this.assertAvailable(runtime.record.issueKey);
		const record = runtime.record;
		const entries = await this.loadEntries(runtime);
		const sent = entryId ? entries.find(candidate => candidate.id === entryId) : undefined;
		if (entryId) {
			if (sent?.type !== 'user' || !runtime.waiting.has(entryId)) {
				return; // 없는 메시지이거나 에이전트가 이미 읽고 답했다.
			}
			text = sent.text;
		}
		if (!text.trim()) {
			return;
		}
		if (runtime.state !== 'busy') {
			if (!sent) {
				// 쉬고 있으면 바로 답하므로 보통 메시지로 보낸다.
				await this.submit(runtime, text, [], {});
			}
			return;
		}
		if (sent) {
			// 이미 보낸 메시지다. 하던 일이 읽으므로 다시 전하지 않고, 대화에서 "읽기 전" 표시만 지운다.
			runtime.waiting.delete(sent.id);
			this.updateEntry(runtime, sent.id, entry => ({ ...entry, waiting: undefined } as SessionEntry), 'update');
		} else {
			await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, quick: true });
		}
		const answerId = this.newEntryId();
		await this.addEntry(runtime, { id: answerId, ts: Date.now(), type: 'assistant', text: '', streaming: true, quick: true }, false);
		const onDelta = (delta: string) => {
			const entry = runtime.entries?.find(candidate => candidate.id === answerId);
			if (entry?.type === 'assistant') {
				runtime.entries![runtime.entries!.indexOf(entry)] = { ...entry, text: entry.text + delta };
				this.entrySignal.send({ sessionId: record.id, kind: 'delta', entryId: answerId, delta });
			}
		};
		let answer: string | undefined;
		let failure = '';
		try {
			answer = await this.askCopy(runtime, text, { alreadySent: !!sent, onDelta, onRetry: () => this.updateEntry(runtime, answerId, entry => ({ ...entry, text: '' } as SessionEntry), false) });
		} catch (error) {
			failure = (error as Error).message;
		}
		const forwarded = !sent && answer !== undefined && answer.includes(QUICK_FORWARD_MARK);
		const shown = answer !== undefined ? answer.split(QUICK_FORWARD_MARK).join('').trim() : `즉시 답을 받지 못했습니다: ${failure}`;
		this.updateEntry(runtime, answerId, entry => ({ ...entry, text: shown, streaming: false, forwarded: forwarded || undefined } as SessionEntry), 'add');
		this.addReport({ kind: 'answer', sessionId: record.id, sessionName: record.name, text: excerpt(`${oneLine(text, 200)}\n→ ${shown}`) });
		if (forwarded) {
			// 지시가 들어 있으면 하던 일에도 전한다. 작업 중이면 다음 단계 사이에 끼어 들어가고, 이미 끝났으면 새 메시지로 받는다.
			const note = ['[작업 중 받은 메시지] 사용자가 작업 중에 보냈고, 앙상블이 이 대화의 사본으로 바로 답했습니다.', `사용자: ${text}`, `즉시 답: ${shown}`, '같은 답을 다시 하지 말고, 하던 일에 반영하세요.'].join('\n');
			if (runtime.state === 'busy' && record.kind !== SessionKind.Codex && runtime.process?.alive) {
				runtime.process.send(note, []);
			} else if (runtime.state === 'busy') {
				runtime.queued.push({ text: note, attachments: [] });
				this.changed(true, true);
			} else {
				await this.deliver(runtime, note, []);
			}
		}
		this.changed();
	}

	/**
	 * 하던 일을 멈추지 않고 이 대화의 사본에 묻는다. 사본으로 답하지 못하면(대화가 너무 길거나 사본을 못 만듦) 상황 요약으로 다시 묻는다.
	 */
	private async askCopy(runtime: IRuntime, question: string, options: { readonly alreadySent?: boolean; readonly onDelta?: (delta: string) => void; readonly onRetry?: () => void } = {}): Promise<string> {
		const record = runtime.record;
		const run = this.options.quickAnswer ?? runQuickAnswer;
		const request = {
			kind: record.kind, cwd: record.cwd, model: this.agentChoice(record).model, providerSessionId: record.providerSessionId, concise: this.contextOptimization.concise,
			context: this.quickContext(runtime), live: this.quickLive(runtime), question, alreadySent: options.alreadySent || undefined, idle: runtime.state !== 'busy' || undefined,
		};
		const onDelta = options.onDelta ?? (() => { /* 다 받은 글만 쓴다 */ });
		try {
			return await run(request, onDelta);
		} catch (error) {
			if (request.kind !== SessionKind.Claude || !request.providerSessionId) { throw error; }
			options.onRetry?.();
			return run({ ...request, providerSessionId: undefined }, onDelta);
		}
	}

	/** 즉시 답에 넘기는 지금 상태: 실행 중인 도구와 답을 기다리는 질문. */
	private quickLive(runtime: IRuntime): string {
		const lines: string[] = [];
		if (runtime.record.lastActivity) {
			lines.push(`- ${oneLine(runtime.record.lastActivity, 120)}`);
		}
		for (const entry of runtime.entries ?? []) {
			if (entry.type === 'tool' && entry.status === 'running') {
				lines.push(`- 실행 중인 도구: ${oneLine(entry.title, 200)}`);
			} else if (entry.type === 'question' && entry.answer === undefined) {
				lines.push(`- 사용자의 답을 기다리는 질문: ${oneLine(entry.title, 200)}`);
			}
		}
		return lines.join('\n');
	}

	/** 대화 사본을 쓸 수 없을 때 즉시 답에 넘기는 상황 요약: 받은 지시, 지금 하는 일, 최근 대화와 도구. */
	private quickContext(runtime: IRuntime): string {
		const record = runtime.record;
		const work = record.work;
		const lines = [`세션 이름: ${record.name}`, `작업 폴더: ${record.cwd}`];
		if (work?.instruction) {
			lines.push(`받은 지시: ${work.instruction}`);
		}
		if (work?.task) {
			lines.push(`지금 하는 일: ${work.task}`);
		}
		for (const step of work?.steps ?? []) {
			lines.push(`- [${step.status === 'done' ? '끝' : step.status === 'active' ? '하는 중' : '할 일'}] ${step.text}`);
		}
		lines.push('', '최근 대화와 작업 (오래된 것부터):');
		for (const entry of (runtime.entries ?? []).slice(-40)) {
			if (entry.type === 'user' && !entry.quick) {
				lines.push(`사용자: ${oneLine(entry.text, 300)}`);
			} else if (entry.type === 'assistant' && !entry.quick && entry.text.trim() && !isProgressDots(entry.text)) {
				lines.push(`에이전트: ${oneLine(entry.text, 400)}`);
			} else if (entry.type === 'tool') {
				lines.push(`도구${entry.status === 'running' ? '(실행 중)' : ''}: ${oneLine(entry.title, 200)}`);
			} else if (entry.type === 'question') {
				lines.push(`질문: ${oneLine(entry.title, 200)}${entry.answer !== undefined ? ` → 답: ${oneLine(entry.answer, 100)}` : ' (답 기다림)'}`);
			}
		}
		return lines.join('\n');
	}

	async hurry(sessionId: string): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		const text = '더 빨리 진행해 주세요. 나눠서 할 수 있는 일은 session-chat 의 request_helpers 도구로 도우미 세션을 받아 나눠 맡기고, 결과를 모아 보고하세요.';
		await this.loadEntries(runtime);
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, broadcast: true });
		await this.deliver(runtime, text, []);
		this.changed();
	}

	/** 오래 쉰 세션을 정리한다. 대화 기록은 지우지 않는다. 정리한 세션 이름을 돌려준다. */
	async cleanupIdleSessions(now = Date.now()): Promise<string[]> {
		await this.ready;
		const candidates = new Map(this.dispatchCandidates().map(candidate => [candidate.id, candidate]));
		const stale = [...this.runtimes.values()].filter(runtime => {
			const candidate = candidates.get(runtime.record.id);
			// 도우미가 아직 일하거나 사용자의 답을 기다리는 세션은 남긴다. 그 결과를 받을 세션이다.
			const helping = this.helpersWorking(runtime.record.id);
			return candidate && !this.activeTask(runtime) && !helping && !runtime.record.helperQueue?.length && isStale(candidate, now, this.idleCleanupMs);
		});
		const names: string[] = [];
		for (const runtime of stale) {
			if (this.stayAwake(runtime) || runtime.state === 'busy') continue;
			names.push(runtime.record.name);
			await this.deleteSession(runtime.record.id, false);
		}
		if (names.length) {
			this.addReport({ kind: 'system', text: `오래 쉰 세션 ${names.length}개를 정리했습니다: ${names.join(', ')}. 대화 기록은 남겨 두었습니다.` });
		}
		return names;
	}

	private isHelper(runtime: IRuntime): boolean {
		return !!runtime.record.helperOf || runtime.record.origin === 'helper';
	}

	/** 맡긴 세션의 모델(계열과 판)보다 높지 않으면 CLI 에 넘길 모델 이름. 판을 정한 이름은 그대로 지킨다. */
	private allowedClaudeModel(requested: string | undefined, ceiling: string | undefined): string | undefined {
		const catalog = this.claudeModels.value;
		return claudeWithin(catalog, requested, ceiling) ? claudeModelId(catalog, requested) : undefined;
	}

	/** 모델을 고르지 않은 Claude 세션이 쓸 것으로 보는 모델 (짐작). sample 은 전체 ID, id 는 선택지의 ID. */
	private claudeFallback(): { readonly sample?: string; readonly id?: string } {
		const catalog = this.claudeModels.value;
		const sample = [...this.runtimes.values()].map(runtime => runtime.record)
			.filter(record => record.kind === SessionKind.Claude && !record.model && record.liveModel)
			.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0]?.liveModel ?? catalog?.defaultModel;
		return { sample, id: claudeModelId(catalog, sample) ?? claudeModelId(catalog, claudeFamilyOf(catalog, sample)) };
	}

	/** 그 모델이 받는 생각 깊이. 모르면 undefined, 빈 목록은 받지 않는 모델. */
	private modelEfforts(kind: SessionKind, model: string | undefined): readonly string[] | undefined {
		if (kind === SessionKind.Claude) {
			const catalog = this.claudeModels.value;
			// 세션이 알려 준 실제 모델에는 [1m] 같은 꼬리표가 붙을 수 있다.
			return claudeModelEfforts(catalog)?.[claudeModelId(catalog, model) ?? claudeModelId(catalog, model?.replace(/\[[^\]]*\]$/, '')) ?? ''];
		}
		const efforts = this.codexModels.value?.models.find(item => item.id === model)?.efforts;
		return efforts?.length ? efforts : undefined;
	}

	/** 그 AI 의 모델들 (높은 것부터). Claude 는 계열 이름, Codex 는 이 계정의 목록 순서(앞이 권하는 모델)를 따른다. */
	private modelOrder(kind: SessionKind): string[] {
		if (kind === SessionKind.Codex) {
			return (this.codexModels.value?.models ?? []).map(model => model.id);
		}
		return claudeFamilyOrder(this.claudeModels.value);
	}

	/** 그 AI 가 받는 생각 깊이 (높은 것부터). */
	private effortOrder(kind: SessionKind): string[] {
		const catalog = kind === SessionKind.Codex ? this.codexModels.value : undefined;
		const ids = (kind === SessionKind.Codex ? (catalog ? codexEffortChoices(catalog) : CODEX_EFFORTS) : claudeEffortChoices(this.claudeModels.value)).map(choice => choice.id);
		// 모르는 새 깊이는 가장 높다고 보아, 낮은 세션의 도우미가 쓰지 않게 한다.
		const rank = (id: string) => EFFORT_ORDER.includes(id) ? EFFORT_ORDER.indexOf(id) : EFFORT_ORDER.length;
		return ids.sort((a, b) => rank(b) - rank(a));
	}

	/** 세션이 실제로 쓰는 모델·생각 깊이 (고르지 않았으면 알려진 기본값). 모르면 undefined. */
	private effectiveChoice(runtime: IRuntime): { model?: string; effort?: string } {
		const record = { ...runtime.record, ...this.agentChoice(runtime.record) };
		if (record.kind === SessionKind.Codex) {
			const catalog = this.codexModels.value;
			if (!catalog) {
				return { model: record.model, effort: record.effort };
			}
			const model = catalog.models.find(item => item.id === record.model)
				?? catalog.models.find(item => item.id === catalog.configuredModel) ?? defaultCodexModel(catalog);
			return { model: model?.id ?? record.model, effort: record.effort ?? catalog.configuredEffort ?? model?.defaultEffort };
		}
		const known = this.claudeModels.value;
		return { model: claudeFamilyOf(known, record.model) ?? claudeFamilyOf(known, record.liveModel), effort: record.effort };
	}

	/**
	 * 도우미의 모델·생각 깊이. 맡긴 세션이 고른 값이 맡긴 세션과 같거나 낮으면 쓰고, 높거나 모르는 값이면 맡긴 세션과 같게 둔다(notes 에 남김).
	 * 맡긴 세션의 모델을 모르면 가장 낮은 모델만, Claude 생각 깊이를 모르면(기본값) medium 까지만 낮춰 쓸 수 있다.
	 */
	private helperChoice(requester: IRuntime, task: IHelperTask, notes: string[]): { model?: string; effort?: string } {
		const record = requester.record;
		const mine = this.effectiveChoice(requester);
		const models = this.modelOrder(record.kind);
		const model = record.kind === SessionKind.Codex
			? allowedHelperChoice(models.find(id => id.toLowerCase() === task.model?.toLowerCase()), mine.model, models, models.at(-1))
			: this.allowedClaudeModel(task.model, this.claudeCeiling(record) ?? models.at(-1));
		const order = this.effortOrder(record.kind);
		const effort = allowedHelperChoice(task.effort, mine.effort, order, record.kind === SessionKind.Codex ? undefined : 'medium');
		if (task.model && !model) {
			notes.push(`"${task.title}" 의 모델 ${task.model} 은(는) 이 세션(${mine.model ?? '기본 모델'})보다 높거나 모르는 모델이라 이 세션과 같게 둡니다.`);
		}
		if (task.effort && !effort) {
			notes.push(`"${task.title}" 의 생각 깊이 ${task.effort} 은(는) 이 세션(${mine.effort ?? '기본'})보다 높거나 모르는 값이라 이 세션과 같게 둡니다.`);
		}
		const depth = effort ?? record.effort;
		// 도우미가 실제로 쓸 모델로 본다. 고르지 않은 도우미는 같은 폴더에서 떠 맡긴 세션과 같은 기본 모델을 쓴다.
		const levels = this.modelEfforts(record.kind, model ?? record.model
			?? (record.kind === SessionKind.Claude ? this.claudeCeiling(record) ?? this.claudeFallback().id : mine.model));
		if (!depth || !levels || levels.includes(depth)) {
			return { model: model ?? record.model, effort: depth };
		}
		// 고른 모델이 그 깊이를 받지 않으면, 받는 것 가운데 그보다 낮은 가장 높은 깊이로 맞춘다.
		const lower = order.slice(order.indexOf(depth) + 1).find(level => order.includes(depth) && levels.includes(level));
		if (lower || !levels.length) {
			notes.push(`"${task.title}" 의 모델은 생각 깊이 ${depth} 을(를) 받지 않아 ${lower ? `${lower} (으)로 낮춥니다` : '깊이 없이 맡깁니다'}.`);
			return { model: model ?? record.model, effort: lower };
		}
		// 더 높은 깊이만 받는 모델이면 상한을 넘으므로 그 모델을 쓰지 않는다.
		notes.push(`"${task.title}" 의 모델은 생각 깊이 ${depth} 이하를 받지 않아 이 세션과 같게 둡니다.`);
		return { model: record.model, effort: record.effort };
	}

	/** Claude 도우미 모델의 상한. 고르지 않은 세션은 CLI 가 알려 준 실제 모델로 본다. */
	private claudeCeiling(record: IStoredSession): string | undefined {
		return this.agentChoice(record).model ?? record.liveModel;
	}

	/** 대기열에서도 실행 직전에 설치·로그인·잔량과 자동 배정 설정을 다시 본다. */
	private helperKind(parent: SessionKind, task: IHelperTask, notes: string[]): SessionKind | undefined {
		const preference = this.usagePreference();
		const eligible = this.providers.getAll().filter(provider =>
			provider.installed && provider.loggedIn !== false && !this.usageRouting.excluded.includes(provider.kind));
		const available = eligible.filter(provider =>
			!this.cliUpdater.isReplacing(provider.kind) && remainingPercent(provider.limits?.windows) !== 0);
		// 보호 기준 아래인 AI는 다른 선택지가 없을 때만 쓴다. 단순 잔량 차이보다 명시한 AI가 우선이다.
		const preferred = available.filter(provider => !preference.avoid.includes(provider.kind));
		const pool = preferred.length ? preferred : available;
		const other = parent === SessionKind.Claude ? SessionKind.Codex : SessionKind.Claude;
		for (const candidate of [task.kind, preference.prefer, parent, other]) {
			const match = pool.find(provider => provider.kind === candidate);
			if (match) {
				if (task.kind && task.kind !== match.kind) {
					notes.push(`"${task.title}"은 설정 또는 사용 가능 여부에 따라 ${match.label}에 맡깁니다.`);
				}
				return match.kind;
			}
		}
		// CLI 교체 또는 해제 시각을 아는 한도만 자동으로 다시 시도한다.
		if (eligible.some(provider => this.cliUpdater.isReplacing(provider.kind)
			|| remainingPercent(provider.limits?.windows?.filter(window => !window.resetsAt)) !== 0)) {
			return undefined;
		}
		throw new Error('배정 가능한 AI가 없습니다. 자동 배정 설정과 설치·로그인·남은 사용량을 확인하세요.');
	}

	/**
	 * 다른 AI 도우미의 설정. 그 AI 의 새 세션 기본값을 쓰고, 일마다 고른 값은 기본값보다 낮출 때만 받는다.
	 * 저장한 기본값이 없는 항목만 맡긴 세션에서 환산한다.
	 */
	private crossHelperChoice(requester: IRuntime, kind: SessionKind, task: IHelperTask, notes: string[]) {
		const saved = this.sessionDefaults[kind];
		const mine = this.effectiveChoice(requester);
		const source = this.modelOrder(requester.record.kind);
		const catalog = this.codexModels.value;
		const target = kind === SessionKind.Codex && catalog
			? codexModelChoices(catalog).filter(choice => !choice.disabled).map(choice => choice.id)
			// 등급을 모르는 새 계열과 지금 CLI 에 없는 계열은 다른 AI 의 도우미에게 알아서 맡기지 않는다.
			: kind === SessionKind.Claude ? claudeListedFamilies(this.claudeModels.value) : this.modelOrder(kind);
		// 서로 다른 계정 목록의 상대 순위로 상한을 환산한다. 모르는 모델은 가장 낮은 등급으로 본다.
		const index = mine.model ? source.indexOf(mine.model) : -1;
		const rank = index < 0 || source.length < 2 ? 1 : index / (source.length - 1);
		// 저장한 Claude 모델이 목록에서 사라졌으면 같은 계열을 쓴다. 환산값이 저장값보다 높아지지 않게 한다.
		const preset = kind === SessionKind.Claude
			? claudeModelId(this.claudeModels.value, saved?.model) ?? claudeModelId(this.claudeModels.value, claudeModelFamily(saved?.model))
			: target.find(id => id === saved?.model);
		const ceiling = preset ?? target[Math.ceil(rank * (target.length - 1))];
		const wanted = kind === SessionKind.Claude ? claudeModelId(this.claudeModels.value, task.model)
			: target.find(id => id.toLowerCase() === task.model?.toLowerCase());
		const model = kind === SessionKind.Claude
			? this.allowedClaudeModel(task.model, ceiling) ?? claudeModelId(this.claudeModels.value, ceiling) ?? ceiling
			: allowedHelperChoice(wanted, ceiling, target) ?? ceiling;
		const supported = kind === SessionKind.Codex ? this.codexModels.value?.models.find(item => item.id === model)?.efforts
			: claudeModelEfforts(this.claudeModels.value)?.[model];
		const levels = supported?.length ? supported : this.effortOrder(kind);
		const order = [...EFFORT_ORDER].reverse();
		// 모델이 받는 깊이가 하나도 남지 않는 저장값은 무시한다.
		const usable = (level: string | undefined) => !!level && levels.some(item => allowedHelperChoice(item, level, order));
		const cap = usable(saved?.effort) ? saved!.effort! : mine.effort && order.includes(mine.effort) ? mine.effort : 'medium';
		const requested = allowedHelperChoice(task.effort, cap, order) ?? cap;
		// Claude 의 빈 목록은 모름이 아니라 깊이를 받지 않는 모델이다. 깊이 없이 맡긴다.
		const noEffort = kind === SessionKind.Claude && supported?.length === 0;
		const effort = noEffort ? undefined : order.find(level => levels.includes(level) && allowedHelperChoice(level, requested, order));
		if (!effort && !noEffort) { throw new Error('새 세션 기본값이나 부모 세션의 생각 깊이 이하로 실행할 수 있는 모델 설정이 없습니다.'); }
		if ((task.model && (!wanted || model !== wanted)) || (task.effort && effort !== task.effort)) {
			notes.push(`"${task.title}"의 요청 설정을 ${KIND_LABELS[kind]} 지원 범위와 새 세션 기본값(없으면 부모 세션) 상한에 맞췄습니다.`);
		}
		const mode = requester.record.permissionMode;
		const converted = kind === SessionKind.Claude
			? mode === 'read-only' ? 'plan' : mode === 'full-access' ? 'bypassPermissions' : 'manual'
			: mode === 'plan' || mode === 'manual' ? 'read-only' : mode === 'bypassPermissions' ? 'full-access' : 'ask';
		const permissions = kind === SessionKind.Claude ? CLAUDE_PERMISSIONS : CODEX_PERMISSIONS;
		const preferred = permissions.find(choice => choice.id === saved?.permissionMode)?.id;
		// 설정 화면은 모델만 바꿔도 실행 전 확인을 함께 저장한다. 전체 권한 세션의 도우미가 그 값 때문에 승인 대기로 멈추지 않게 한다.
		// Claude '자동' 은 같은 등급인 '자동 검토' 까지만 받고, 나머지 제한된 세션은 환산값을 지켜 권한을 넓히지 않는다.
		const accepts = mode === 'full-access' || mode === 'bypassPermissions' ? preferred !== 'manual' && preferred !== 'ask'
			: mode === 'auto-review' || (mode === 'auto' && preferred === 'auto-review');
		const permissionMode = accepts && preferred ? preferred : converted;
		return { model, effort, permissionMode };
	}

	/** 도우미 권한은 같게, 모델·생각 깊이는 이 세션 이하로 제한한다. */
	private helperRules(runtime: IRuntime): string[] {
		const mine = this.effectiveChoice(runtime);
		// Claude 는 지금 CLI 목록에 있는 계열만 알린다.
		const models = this.modelOrder(runtime.record.kind)
			.filter(id => runtime.record.kind !== SessionKind.Claude || claudeModelId(this.claudeModels.value, id)).slice(0, 8);
		const efforts = this.effortOrder(runtime.record.kind);
		return [
			`도우미 수는 정해져 있지 않습니다. 서로 기다리지 않고 따로 끝낼 수 있는 조각으로, 전체가 가장 빨리 끝나는 수만큼 나눠 요청하세요 (한 번에 ${MAX_HELPERS_PER_REQUEST}개까지). 너무 잘게 나누면 맡기고 합치는 품이 더 듭니다.`,
			`앙상블은 떠 있는 모든 에이전트가 함께 지금 PC 에서 쓸 수 있는 CPU·메모리(다른 프로그램이 쓰고 남은 것)의 ${Math.round(RESOURCE_CEILING * 100)}% 까지 쓰도록, 지금 잰 자원 상태로 그 안에서 바로 띄우고 나머지는 자원이 나는 대로 차례로 띄웁니다.`,
			'도우미는 배정마다 같은 폴더에서 빈 대화로 시작합니다. 다른 AI의 도우미는 그 AI의 새 세션 기본값(모델·생각 깊이·권한)을 쓰고, 저장한 기본값이 없는 항목은 이 세션 설정에서 환산합니다. 이 세션의 권한이 제한돼 있으면(읽기 전용·계획·실행 전 확인·편집만 허용 등) 도우미 권한도 제한합니다. 결과와 기록을 본 세션에 넘기면 늘 깨어 있음 설정과 관계없이 닫힙니다.',
			'일마다 kind로 claude 또는 codex를 지정할 수 있습니다. 자동 배정에서 제외되거나 사용할 수 없는 AI는 피합니다. 생략하면 사용량 설정을 따르고 우선순위가 같으면 이 세션의 AI를 씁니다.',
			`같은 AI에서는 일마다 model·effort 로 도우미의 모델·생각 깊이를 일에 맞게 고를 수 있습니다 (생략하면 이 세션과 같음). 이 세션(${mine.model ?? '기본 모델'} · 생각 ${mine.effort ?? '기본'})보다 높게 고르면 이 세션과 같게 맞춥니다.`,
			models.length ? `이 AI의 모델은 높은 것부터 ${models.join(', ')}, 생각 깊이는 높은 것부터 ${efforts.join(', ')} 입니다.` : `생각 깊이는 높은 것부터 ${efforts.join(', ')} 입니다.`,
		];
	}

	/**
	 * 에이전트가 요청한 일마다 전용 도우미를 만들고,
	 * 요청한 쪽 MCP 서버가 기다리는 응답을 버스의 세션 정보(helperGrant)에 남긴다.
	 */
	private async grantHelpers(requester: IRuntime, input: unknown): Promise<void> {
		const request = parseHelperRequest(input);
		if (!request) {
			return;
		}
		const record = requester.record;
		// 도우미 수는 PC 자원이 정한다. 이 상한은 잘못된 요청이 끝없이 늘지 않게 막는 안전장치다.
		const active = [...this.runtimes.values()].filter(runtime => runtime.record.helperOf === record.id && !runtime.record.helperDone).length
			+ (record.helperQueue?.length ?? 0);
		const room = Math.max(0, MAX_ACTIVE_HELPERS - active);
		const tasks = request.tasks.slice(0, room);
		const failures: string[] = [];
		if (tasks.length < request.tasks.length) {
			failures.push(`도우미는 한 세션에 ${MAX_ACTIVE_HELPERS}개까지(일하는 것과 기다리는 것을 합쳐)라 ${request.tasks.length - tasks.length}개는 맡지 않았습니다.`);
		}
		if (tasks.length) {
			await this.recordTask(requester, request.reason ?? tasks.map(task => task.title).join(', '), () => []);
		}
		await this.journal.ensureLoaded();
		// 전용 도우미 하나마다 새 프로세스 한 자리씩 쓴다.
		const sample = tasks.length ? await this.measureResources() : undefined;
		let budget = sample ? this.helperBudget(sample) : 0;
		const started: IStartedHelper[] = [];
		const queued: IHelperTask[] = [];
		let waitingForProvider = false;
		for (const task of tasks) {
			if (budget < 1 || queued.length) {
				queued.push(task);
				continue;
			}
			budget--;
			try {
				const helper = await this.startHelper(requester, task, failures);
				if (helper) {
					started.push(helper);
				} else {
					waitingForProvider = true;
					queued.push(task);
				}
			} catch (error) {
				failures.push(`${task.title}: ${(error as Error).message}`);
			}
		}
		if (queued.length) {
			const at = Date.now();
			record.helperQueue = [...(record.helperQueue ?? []), ...queued.map(task => ({ ...task, at, issueKey: record.issueKey }))];
			this.scheduleHelperPump();
		}
		// 요청한 세션의 MCP 서버가 이 응답을 기다린다.
		const helpers = started.map(helper => ({ id: helper.runtime.record.id, name: helper.runtime.record.name, title: helper.title, detail: helper.detail }));
		const usage = sample ? resourceLine(sample) : undefined;
		if (this.bus?.connected) {
			// 기존 서버용 key는 유지하고 새 서버는 요청 내용과 응답 ID를 함께 확인한다.
			const fingerprint = createHash('sha256').update(JSON.stringify(request.tasks.map(t =>
				[t.title, t.kind, t.instruction, t.model, t.effort]))).digest('hex');
			const grant = { key: helperRequestKey(request.tasks), id: randomUUID(), fingerprint, waitingForProvider, at: Date.now(), helpers, queued: queued.map(task => task.title), usage, note: failures.join(' ') || undefined };
			// 연속 요청의 응답이 덮이지 않도록 MCP 대기 시간 동안 함께 게시한다.
			requester.helperReplies = [...(requester.helperReplies ?? []).filter(item => item.at >= grant.at - 60000), grant].slice(-64);
			this.bus.request('update', { sessionId: record.id, meta: { helperGrant: grant, helperReplies: requester.helperReplies } }).catch(error => this.options.log(`도우미 응답 실패: ${error}`));
		}
		if (started.length) {
			await this.notice(requester, 'info', `도우미 세션 ${started.length}개를 받았습니다: ${started.map(helper => `${helper.runtime.record.name} (${helper.detail})`).join(', ')}`);
		}
		if (queued.length) {
			await this.notice(requester, 'info', waitingForProvider
				? `사용량이 회복되거나 CLI 업데이트가 끝나면 도우미 ${queued.length}개를 다시 배정합니다.`
				: `지금 PC 자원(${usage})으로는 앙상블의 에이전트들이 쓸 수 있는 자원의 ${Math.round(RESOURCE_CEILING * 100)}% 를 넘게 되어 ${queued.length}개는 줄 세웠습니다. 자원이 나는 대로 차례로 도우미를 띄워 맡깁니다: ${queued.map(task => task.title).join(', ')}`);
		}
		if (started.length || queued.length) {
			const parts = [
				started.length ? `도우미 ${started.length}개 발급: ${started.map(helper => helper.runtime.record.name).join(', ')}` : undefined,
				queued.length ? `${queued.length}개는 ${waitingForProvider ? '사용량 회복 또는 CLI 업데이트를 기다림' : '자원을 기다림'}: ${queued.map(task => task.title).join(', ')}` : undefined,
			].filter(Boolean).join(' · ');
			this.addReport({
				kind: 'system', sessionId: record.id, sessionName: record.name,
				text: `${parts}${request.reason ? ` · ${request.reason}` : ''}`,
				targets: started.map(helper => helper.runtime.record.name),
			});
		}
		if (failures.length) {
			const short = started.length + queued.length < request.tasks.length;
			await this.notice(requester, 'warning', short ? `도우미를 다 만들지 못했습니다. ${failures.join(' ')}` : `도우미 설정을 맞췄습니다. ${failures.join(' ')}`);
		}
		for (const helper of started) {
			await this.deliverHelper(requester, helper);
		}
		this.changed();
	}

	/** 전용 세션을 만들고 첫 지시는 deliverHelper에서 보낸다. */
	private async startHelper(requester: IRuntime, task: IHelperTask & Pick<IQueuedHelperTask, 'issueKey'>, notes: string[]): Promise<IStartedHelper | undefined> {
		const record = requester.record;
		const kind = this.helperKind(record.kind, task, notes);
		if (!kind) { return undefined; }
		await Promise.all([
			kind !== record.kind ? this.codexModels.ensure() : undefined,
			kind === SessionKind.Claude || record.kind === SessionKind.Claude ? this.claudeModels.ensure(false, CLAUDE_MODELS_WAIT_MS) : undefined,
		]);
		const choice = kind === record.kind
			? { ...this.helperChoice(requester, task, notes), permissionMode: record.permissionMode }
			: this.crossHelperChoice(requester, kind, task, notes);
		// 자원을 기다리는 사이 떠난 일감의 도우미면 그 일감의 것으로 띄운다.
		const home = this.leftOpen(requester, task.issueKey) ? task.issueKey : undefined;
		const helper = await this.createOwned(
			{ kind, cwd: record.cwd, groupId: record.groupId, ...choice, issueKey: home ?? record.issueKey },
			{ rememberFolder: false, origin: 'helper', helperOf: record.id, helperTask: task.title },
		);
		helper.record.forTask = this.workingFor(record);
		helper.helperStartedAt = Date.now();
		this.setAlias(helper, task.title);
		if (record.issueKey) {
			void this.recordTask(requester, task.title, issueKey => [{
				...this.taskEventBase(requester, home ?? issueKey), kind: 'fork', summary: task.title, toSessionId: helper.record.id,
				evidence: oneLine(task.instruction, 200), actor: 'agent',
			}]);
		}
		return {
			runtime: helper,
			title: task.title,
			detail: ['새 세션', KIND_LABELS[kind], choice.model ?? '기본 모델', `생각 ${choice.effort ?? '기본'}`].join(' · '),
			text: [
				`[도우미 작업] "${record.name}" 세션이 일을 나눠 맡겼습니다.`,
				`맡은 일: ${task.title}`,
				'',
				task.instruction,
				'',
				`끝나면 결과를 마지막 메시지에 정리하세요. 앙상블이 그 글을 "${record.name}" 세션에 전합니다.`,
			].join('\n'),
		};
	}

	private async deliverHelper(requester: IRuntime, helper: IStartedHelper): Promise<void> {
		const runtime = helper.runtime;
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text: helper.text, from: { id: requester.record.id, name: requester.record.name } });
		this.newInstruction(runtime, oneLine(`${runtime.record.helperTask}`, 160));
		try {
			await this.deliver(runtime, helper.text, [], { helperParent: requester });
		} catch (error) {
			await this.onTurnEnd(runtime, false, 0, (error as Error).message);
		}
	}

	/** 원본 이력과 첨부는 그대로 두고 부모 대화에 복사한다. 일감 사건은 작성자를 유지하고 합침으로 연결한다. */
	private retryHelperResults(): void {
		for (const runtime of this.runtimes.values()) {
			if (runtime.state === 'busy' || runtime.record.openTurn || runtime.record.limitStop || runtime.joiningHelper) { continue; }
			if (runtime.record.helperResult) {
				void this.completeHelper(runtime, runtime.record.helperResult).catch(error => this.options.log(String(error)));
				continue;
			}
			// 떠난 일감의 답도 다시 본다. 막던 일이 차례 없이 사라지면(멈춘 일감을 지움) 넘길 때를 알려 주는 것이 없다. 아직 막혀 있으면 그대로 남는다.
			const next = this.upNext(runtime);
			if (next?.helperId || this.leftOpen(runtime, next?.homeKey) || (this.inReview(runtime) && runtime.queued.some(item => item.helperId))) {
				void this.deliverNextQueued(runtime).catch(error => this.options.log(String(error)));
			}
		}
	}

	private async completeHelper(runtime: IRuntime, result: string): Promise<void> {
		const record = runtime.record;
		const parent = record.helperOf && this.runtimes.get(record.helperOf);
		if (!parent || runtime.joiningHelper || this.runtimes.get(record.id) !== runtime) {
			return;
		}
		if (runtime.state === 'busy' || runtime.queued.length || runtime.pendingPermissions.size || runtime.pendingQuestions.size || this.helpersWorking(record.id)) { return; }
		runtime.joiningHelper = true;
		record.keepAwake = false;
		record.helperResult = result;
		try {
			this.saveNow(true);
			await Promise.all([runtime.taskQueue, parent.taskQueue, this.loadEntries(parent)]);
			const history = await this.loadEntries(runtime);
			this.appender.flush(this.historyPath(record.id));
			await this.journal.ensureLoaded();
			this.journal.syncFromDisk();
			const tasks = await this.journal.getTasks(new Map());
			const keys = new Set(tasks.filter(task => task.sessionIds.includes(record.id)).map(task => task.issueKey));
			if (record.issueKey) {
				keys.add(record.issueKey);
			}
			for (const key of keys) {
				if ((await this.journal.getEvents(key)).some(event => event.kind === 'join' && event.fromSessionId === record.id && event.sessionId === parent.record.id)) { continue; }
				await this.journal.append({
					...this.taskEventBase(parent, key), kind: 'join', summary: oneLine(result, 160),
					fromSessionId: record.id, actor: 'agent',
				});
			}
			if (this.runtimes.get(parent.record.id) !== parent || this.runtimes.get(record.id) !== runtime) {
				return;
			}
			const from = { id: record.id, name: record.name };
			// 도우미는 곧 지워진다. 마지막 글에 빠졌을 수 있는 고친 파일·돌린 시험·올린 변경도 함께 넘긴다.
			const digest = helperDigest(record.id, history, (await Promise.all([...keys].map(key => this.journal.getEvents(key)))).flat());
			const cut = result.length - REPORT_BODY_CHARS;
			const text = [`[도우미 결과] "${record.name}" (ID ${record.id})`, `맡은 일: ${record.helperTask ?? record.name}`, '', result.slice(0, REPORT_BODY_CHARS),
				...(cut > 0 ? ['', `(결과가 길어 뒤 ${cut.toLocaleString('ko-KR')}자를 줄임. 전문은 이 대화의 기록 파일에 있음: ${this.historyPath(parent.record.id)})`] : []), ...(digest ? ['', digest] : [])].join('\n');
			// 같은 시각에 여러 도우미가 끝나도 한 도우미의 기록이 도중에 섞이지 않게 한 번에 붙인다.
			const ids = new Set(parent.entries!.map(entry => entry.id));
			const prefix = 'helper:' + record.id + ':';
			const merged: SessionEntry[] = [
				{ id: prefix + 'begin', ts: Date.now(), type: 'notice', level: 'info', text: `[도우미 대화] ${record.name} (${record.id})` },
				...history.map(entry => ({ ...entry, id: prefix + 'entry:' + entry.id })),
				{ id: prefix + 'end', ts: Date.now(), type: 'user', text, from },
			];
			const missing = merged.filter(entry => !ids.has(entry.id));
			const path = this.historyPath(parent.record.id);
			this.appender.flush(path);
			appendFileDurable(path, missing.map(entry => JSON.stringify({ op: 'add', entry }) + '\n').join(''));
			for (const entry of missing) {
				void this.addStreamEntry(parent, entry, false);
			}
			this.reports = this.reports.map(report => report.sessionId === record.id
				? { ...report, sessionId: parent.record.id, sessionName: parent.record.name } : report);
			this.saveReportsNow(true);
			parent.record.awaitingPeerAt = undefined;
			if (!parent.queued.some(item => item.helperId === record.id)) {
				parent.queued.push({ helperId: record.id, homeKey: record.issueKey, text, attachments: [] });
			}
			try { this.saveNow(true); } catch (error) {
				parent.queued.splice(parent.queued.findIndex(item => item.helperId === record.id), 1);
				throw error;
			}
			record.helperDone = true;
			await this.deleteSession(record.id, false);
			this.changed(true, true); // 지운 것을 먼저 저장한다. 원본을 지운 뒤 저장 전에 꺼지면 다시 켤 때 빈 도우미가 살아난다.
			await this.clearHelperRemains(record.id, parent.record.id, merged);
			if (this.upNext(parent)?.helperId || this.inReview(parent)) { await this.deliverNextQueued(parent); }
		} catch (error) {
			await this.notice(parent, 'error', `도우미 "${record.name}"의 기록을 합치지 못했습니다. 원본을 보존합니다. ${error}`);
		} finally {
			runtime.joiningHelper = false;
		}
		if (this.queuedHelperCount()) {
			void this.pumpHelperQueue().catch(error => this.options.log(`기다리던 도우미 시작 실패: ${error}`));
		}
	}

	/**
	 * 결과를 넘긴 도우미가 남긴 것을 지운다: 맡긴 세션의 대화에 합친 것과 똑같은지 확인한 대화 원본, 임시 폴더, 합친 기록에서 쓰지 않는 첨부.
	 * 하나라도 다르면 대화 원본과 그 첨부는 남긴다 (설정의 도우미 대화 정리에서 다시 본다).
	 */
	private async clearHelperRemains(id: string, parentId: string, merged: readonly SessionEntry[]): Promise<void> {
		if (!isSessionId(id)) {
			return;
		}
		this.appender.flush(this.historyPath(parentId));
		const removed = await removeMergedHelper(this.options.historyDir, parentId, id);
		if (!removed) {
			this.options.log(`도우미 대화 원본을 남겼습니다 (합친 기록과 다르거나 지우지 못함): ${id}`);
		}
		const attachments = join(this.options.dataDir, 'attachments', id);
		const used = !removed || JSON.stringify(merged).includes(JSON.stringify(attachments).slice(1, -1));
		for (const path of [join(this.options.dataDir, 'scratch', id), ...(used ? [] : [attachments])]) {
			await fs.promises.rm(path, { recursive: true, force: true }).catch(error => this.options.log(`도우미 임시 자료 지우기 실패: ${error}`));
		}
	}

	/** 지금 자원 상태. 떠 있는 모든 에이전트(어느 세션이든)의 프로세스를 함께 잰다. 직접 잴 때는 잇따라 불러도 3초 안의 것을 다시 쓴다. */
	private async measureResources(): Promise<IResourceSample> {
		if (!this.options.resources && this.lastResources && Date.now() - this.lastResources.at < 3000) {
			return this.lastResources.sample;
		}
		const pids = [...this.runtimes.values()].map(runtime => runtime.process?.alive ? runtime.process.pid : undefined).filter((pid): pid is number => typeof pid === 'number');
		const sample = await (this.options.resources ? this.options.resources(pids) : measureSystemResources(pids));
		this.lastResources = { at: Date.now(), sample };
		return sample;
	}

	/**
	 * 지금 더 띄울 수 있는 도우미 수. 에이전트들이 PC 자원을 RESOURCE_CEILING 까지 쓰는 만큼이다.
	 * 막 띄운 도우미(1분 반 안)는 아직 자원을 덜 쓰므로 그만큼 뺀다.
	 */
	private helperBudget(sample: IResourceSample): number {
		const now = Date.now();
		const warming = [...this.runtimes.values()].filter(runtime => runtime.helperStartedAt && now - runtime.helperStartedAt < 90_000).length;
		return Math.max(0, agentRoom(sample) - warming);
	}

	private queuedHelperCount(): number {
		return [...this.runtimes.values()].reduce((sum, runtime) => sum + (runtime.record.helperQueue?.length ?? 0), 0);
	}

	private scheduleHelperPump(): void {
		const every = this.options.helperQueueCheckMs ?? 15_000;
		if (this.helperPump || !every || !this.queuedHelperCount()) {
			return;
		}
		this.helperPump = setInterval(() => {
			this.pumpHelperQueue().catch(error => this.options.log(`기다리던 도우미 시작 실패: ${error}`));
		}, every);
		this.helperPump.unref?.();
	}

	/** 자원이 났으면 줄 선 도우미 일을 먼저 줄 선 것부터 맡긴다. 맡긴 수를 돌려준다. */
	async pumpHelperQueue(): Promise<number> {
		await this.ready;
		if (this.pumpingHelpers) {
			return 0;
		}
		this.pumpingHelpers = true;
		let count = 0;
		try {
			const waiting = [...this.runtimes.values()].filter(runtime => runtime.record.helperQueue?.length)
				.sort((a, b) => a.record.helperQueue![0].at - b.record.helperQueue![0].at);
			if (!waiting.length) {
				return 0;
			}
			const sample = await this.measureResources();
			let budget = this.helperBudget(sample);
			await this.journal.ensureLoaded();
			for (const requester of waiting) {
				const queue = requester.record.helperQueue ?? [];
				while (queue.length && this.runtimes.get(requester.record.id) === requester) {
					if (budget < 1) {
						break;
					}
					const task = queue[0]!;
					budget--;
					const notes: string[] = [];
					try {
						const helper = await this.startHelper(requester, task, notes);
						if (!helper) {
							budget++;
							break;
						}
						queue.shift();
						count++;
						await this.notice(requester, 'info', `기다리던 도우미를 띄웠습니다: ${helper.runtime.record.name} (${helper.detail})${notes.length ? ` ${notes.join(' ')}` : ''}`);
						await this.deliverHelper(requester, helper);
					} catch (error) {
						if (queue[0] === task) {
							queue.shift();
						}
						await this.notice(requester, 'warning', `기다리던 도우미 "${task.title}" 을(를) 띄우지 못했습니다: ${(error as Error).message}`);
						await this.receiveFromSession(requester, { id: requester.record.id, name: requester.record.name }, `[도우미 결과] ${task.title}\n끝내지 못했습니다: ${(error as Error).message}`, { keepWork: true, raw: true });
					}
				}
				if (!queue.length) {
					requester.record.helperQueue = undefined;
				}
			}
			if (count) {
				this.changed(true);
			}
		} finally {
			this.pumpingHelpers = false;
			if (!this.queuedHelperCount() && this.helperPump) {
				clearInterval(this.helperPump);
				this.helperPump = undefined;
			}
		}
		return count;
	}

	/** 질문 선택지의 이미지 참조를 실제 파일 경로로 바꾼다. 상대 경로는 세션 폴더 기준이다. 웹 주소는 그대로 둔다. */
	private async resolveOptionImage(runtime: IRuntime, reference: string): Promise<{ src: string; size?: number }> {
		if (/^(?:https?:|data:)/i.test(reference)) {
			return { src: reference };
		}
		let path = reference;
		if (/^file:\/\//i.test(reference)) {
			path = fileURLToPath(reference);
		}
		path = normalize(isAbsolute(path) ? path : join(runtime.record.cwd, path));
		if (!isAutoReadablePath(path, isWindows)) {
			// UNC(\\서버)·//서버 는 stat 만으로도 SMB 연결이 열린다 (로그인 정보 유출). 화면·휴대폰이 읽지 않게 그림을 뺀다.
			return { src: '' };
		}
		const stat = await fs.promises.stat(path).catch(() => undefined);
		return !stat?.isFile() ? { src: reference } : reportFileKind(path) === 'video' ? { src: path, size: stat.size } : { src: path };
	}

	dispose(): void {
		if (this.busRetry) {
			clearInterval(this.busRetry);
		}
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer);
		}
		if (this.limitTimer) {
			clearInterval(this.limitTimer);
		}
		if (this.cliUpdateTimer) {
			clearInterval(this.cliUpdateTimer);
		}
		if (this.cliUpdateFirst) {
			clearTimeout(this.cliUpdateFirst);
		}
		if (this.helperPump) {
			clearInterval(this.helperPump);
		}
		// 끝낼 때는 모아 둔 저장을 모두 지금 디스크에 쓴다. 진행 중인 차례는 그대로 적혀 있어, 다시 켜면 이어서 한다.
		// 저장 하나가 실패해도 나머지 저장과 에이전트 끄기는 한다 (에이전트가 남아 돌지 않게).
		const failed = (error: unknown) => this.options.log(`끄는 중 오류: ${error instanceof Error ? error.message : error}`);
		runEach([
			() => this.appender.dispose(),
			() => this.saveScheduler.runNow(),
			() => this.reportsScheduler.runNow(),
			...[...this.runtimes.values()].map(runtime => () => {
				runEach([
					() => this.clearIdleTimer(runtime),
					() => runtime.listener?.(),
					() => runtime.process?.dispose(),
				], failed);
			}),
			() => this.bus?.dispose(),
			() => this.teardown.run(),
		], failed);
	}
}
