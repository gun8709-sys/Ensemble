import { IModuleState } from './modules.js';
import { Listen } from './signal.js';
import { ICliUpdatePolicy } from './cliUpdate.js';
import { IReportFile } from './reportFiles.js';
import { IResourceState } from './resourceUsage.js';
import { DispatchRoute, IDispatchPlan, IFolderSettings, IUsageRouting } from './sessionDispatch.js';
import { ISessionWork, IWorkStep } from './sessionWork.js';

// 세션 허브: 여러 Claude·Codex 세션을 만들고, 대화하고, 일감에 연결하는 서비스의 공용 계약.
// 구현은 공유 프로세스(node)에 있어 창을 새로 고쳐도 에이전트 프로세스가 유지된다.


/** 앙상블이 동시에 소유할 수 있는 에이전트 프로세스 수. 대기 중인 프로세스도 센다. */
export const MAX_LIVE_PROCESSES = 256;
/** 재시작 뒤 복원하는 소유 세션 목록의 상한. */
export const MAX_ENTRIES = 256;

export enum SessionKind {
	Claude = 'claude',
	Codex = 'codex',
}

/**
 * busy: 에이전트가 작업 중. awake: 프로세스가 살아서 입력을 기다림.
 * idle: 저장된 대화만 있고 프로세스는 없음. error: 마지막 실행이 실패함.
 */
export type SessionState = 'busy' | 'awake' | 'idle' | 'error';

export interface ISessionUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
	/** 현재 컨텍스트에 들어 있는 토큰 수. */
	readonly contextTokens?: number;
	readonly contextWindow?: number;
	readonly costUsd?: number;
}

// ---- AI 계정 상태 (로그인·남은 사용량) ----

/** 사용량 한도 창 하나 (예: 5시간, 1주). */
export interface IUsageWindow {
	readonly id: string;
	/** 화면에 보일 이름 (예: "5시간", "1주 · Opus"). */
	readonly label: string;
	/** 쓴 비율 0~100. */
	readonly usedPercent: number;
	/** 다시 채워지는 때 (ms). */
	readonly resetsAt?: number;
	readonly status?: 'allowed' | 'warning' | 'rejected';
}

/** AI 하나의 남은 사용량. 공급자가 알려 준 때의 값이다. */
export interface IProviderLimits {
	readonly windows: readonly IUsageWindow[];
	/** 이 값을 받은 때 (ms). */
	readonly at: number;
	/** 한도를 넘겨 추가 사용량으로 쓰는 중. */
	readonly overage?: boolean;
	/** 남은 크레딧 (Codex). */
	readonly credits?: string;
}

/** AI 하나(Claude, Codex)의 설치·로그인·사용량 상태. */
export interface IProviderStatus {
	readonly kind: SessionKind;
	readonly label: string;
	readonly installed: boolean;
	/** 모르면 undefined. */
	readonly loggedIn?: boolean;
	/** 요금제·로그인 방식 (예: "Max 5x", "ChatGPT"). */
	readonly plan?: string;
	/** 로그인할 때 터미널에 칠 명령. */
	readonly loginCommand: string;
	/** 로그인 안내 (한 줄씩). */
	readonly loginSteps: readonly string[];
	readonly limits?: IProviderLimits;
	/** 남은 사용량을 마지막에 직접 묻지 못한 까닭 (예: 로그인 토큰 만료, HTTP 429). 새 값을 받으면 지운다. */
	readonly usageError?: string;
	/** 로그인 상태를 마지막으로 확인한 때 (ms). */
	readonly checkedAt: number;
}

export interface ISessionHubSession {
	readonly mainFolder?: string;
	readonly id: string;
	readonly kind: SessionKind;
	readonly name: string;
	readonly cwd: string;
	readonly order: number;
	readonly model: string | undefined;
	/** 지금 실제로 쓰는 모델의 보일 이름 (에이전트가 알려 준 것, 예: Opus 5.5). 모델을 고르지 않은 세션도 무엇으로 도는지 보인다. 아직 모르면 없다. */
	readonly modelInUse?: string;
	readonly effort: string | undefined;
	readonly permissionMode: string;
	/** 자동 압축: 대화가 이 토큰 수(창)에 가까워지면 앞 대화를 요약한다. 0 이면 끔, 없으면 에이전트 기본. Claude 만. */
	readonly autoCompact?: number;
	/** 연결된 Jira 일감 키. */
	readonly issueKey: string | undefined;
	/** 공급자 쪽 대화 ID (Claude 세션 ID, Codex 스레드 ID). 재개할 때 쓴다. */
	readonly providerSessionId: string | undefined;
	readonly state: SessionState;
	readonly keepAwake: boolean;
	readonly hidden: boolean;
	readonly createdAt: number;
	readonly lastActivityAt: number;
	readonly lastActivity: string | undefined;
	readonly usage: ISessionUsage | undefined;
	/** 사용자 답을 기다리는 질문·권한 요청 수. */
	readonly pendingQuestions: number;
	/** 하던 일 중에 바꿔서 지금 차례가 끝나면 적용될 설정. 없으면 모두 적용된 상태다. */
	readonly pendingSettings?: readonly SessionSetting[];
	readonly errorMessage: string | undefined;
	readonly turnStartedAt: number | undefined;
	/** 받은 지시, 에이전트가 알린 지금 하는 일, 마지막 보고. 관리창이 쓴다. */
	readonly work: ISessionWork | undefined;
	/** 하는 일에 맞춰 이름(별칭)이 바뀌었으면 처음 이름. */
	readonly baseName?: string;
	/** 다른 세션이 일을 나눠 맡기려고 받은 도우미 세션이면 그 세션의 ID. */
	readonly helperOf?: string;
	/** 도우미가 맡은 일. */
	readonly helperTask?: string;
	/** 관리창이 알아서 만든 세션(dispatch)이거나 도우미(helper). 사용자가 만든 세션은 없음. */
	readonly origin?: 'dispatch' | 'helper';
	/** 끝나지 않은 일감을 든 채 멈춘 세션 (지난 차례가 사용 한도·오류로 끝나지 못함). "멈춘 일 깨우기" 가 깨운다. */
	readonly stalled?: boolean;
	/** PC 리소스가 나기를 기다리는 중이다. 상태는 busy 지만 아직 시작하지 않았다. */
	readonly throttled?: boolean;
	/** 이번 차례는 사용자가 이 대화에 직접 시킨 말로 시작했다. 도우미·리뷰어도 이 차례의 답은 사용자에게 알린다. */
	readonly askedByUser?: boolean;
	/** 사용 한도에 걸려 멈췄다. 이때(ms) 한도가 풀리면 하던 일을 알아서 이어서 한다. */
	readonly limitResumeAt?: number;
	/** 사용자가 리뷰어로 지정한 세션이면 그 역할. 늘 깨어 있고, 오래 쉬어도 정리되지 않으며, 지시 배정(직접 골라 맡기기·일괄 지시 포함)·도우미 대상이 아니다. */
	readonly reviewer?: ISessionReviewer;
	/** 지금 돕고 있는 일감 (일감을 맡지 않는 리뷰어와 그 도우미): 요청한 세션이 맡은 일감의 키. */
	readonly workingFor?: string;
	/** 리뷰어가 지금 보고 있는 요청의 일감들. */
	readonly reviews?: readonly string[];
	/** PC 자원이 나기를 기다리는 도우미 일. issueKey: 그 일이 딸린 일감. */
	readonly queuedHelpers?: readonly { readonly title: string; readonly issueKey?: string }[];
	/** 테스트 데이터 정리 담당 세션 (관리창의 정리 단추로 만든 것). */
	readonly cleanup?: boolean;
}

/**
 * 리뷰어 지정. 앙상블이 세션 버스에 공지로 걸어 버스의 모든 세션이 알게 한다 (지정·바뀜·해제 때 메시지, 새로 시작하는 세션은 시작 안내문).
 * 리뷰어 세션은 role 을 자기 일로 삼는다 (시스템 지시에 고정).
 */
export interface ISessionReviewer {
	/** 리뷰어가 할 일 (사용자가 쓴 역할. 예: "코드 리뷰어: 정확성·회귀·시험 누락을 본다"). */
	readonly role: string;
	/** 리뷰를 받아야 하는 작업 (예: "코드를 고친 뒤 끝났다고 보고하거나 커밋하기 전"). 다른 세션들이 받는 공지에 들어간다. */
	readonly scope: string;
	/** 지정한 때 (ms). */
	readonly since: number;
}

/** 리뷰어 지정·고치기 (updateSession). null 이면 해제. */
export interface IReviewerOptions {
	readonly role: string;
	readonly scope: string;
}

/** 보고 요청을 받은 결과. */
export interface IReportRequestResult {
	readonly sessionId: string;
	readonly sessionName: string;
	/** 먼저 만들고 있거나 줄 선 다른 보고의 수. 바로 만들기 시작했으면 0. */
	readonly ahead: number;
}

/** 멈춘 일을 깨운 결과. */
export interface IResumeStalledResult {
	/** 깨워서 하던 일을 이어서 하게 한 세션 이름. */
	readonly resumed: readonly string[];
	readonly failed: readonly { readonly id: string; readonly name: string; readonly error: string }[];
}

export interface IBusSession {
	readonly id: string;
	readonly name: string;
	readonly kind: string;
	readonly cwd: string;
	readonly state: string;
	readonly online: boolean;
	readonly owned: boolean;
	/** 그 세션이 work_status 로 알린 지금 하는 일. */
	readonly work?: { readonly task: string; readonly steps: readonly IWorkStep[]; readonly at: number };
}

export interface ISessionHubBusStatus {
	readonly running: boolean;
	readonly stateDir: string;
	readonly error: string | undefined;
	/** 버스에 등록된 세션 가운데 앙상블이 소유하지 않은 것. */
	readonly externalSessions: readonly IBusSession[];
}

export interface IWorkFolders {
	readonly data: string;
	readonly tests: string;
	readonly reviews: string;
}

export interface ISessionHubSnapshot {
	readonly sessions: readonly ISessionHubSession[];
	readonly liveProcesses: number;
	readonly maxLiveProcesses: number;
	readonly bus: ISessionHubBusStatus;
	/** 이만큼 쉰 세션은 정리한다 (항상 깨어 있게 한 세션은 빼고). 0 이면 정리하지 않는다. */
	readonly idleCleanupMs: number;
	/** 지시를 AI 별 남은 사용량에 따라 나누는 설정. */
	readonly contextOptimization: IContextOptimization;
	readonly economy: IEconomySettings;
	/** PC 리소스가 한도에 가까우면 새 일을 순서대로 시작한다 (리소스 제한 적용). */
	readonly throttle: boolean;
	readonly sessionDefaults: ISessionDefaults;
	readonly usageRouting: IUsageRouting;
	/** 앙상블이 만드는 에이전트의 기본 폴더와 주제별 작업 폴더. */
	readonly folderSettings: IFolderSettings;
	/** Claude·Codex CLI 자동 업데이트 조건과 상태 (common/cliUpdate). */
	readonly cliUpdates: readonly ICliUpdateState[];
	/** AI 마다 모델 목록이 바뀌면 달라지는 값. 화면이 들고 있던 선택지를 새로 받을 때를 안다. */
	readonly modelKeys?: Readonly<Partial<Record<SessionKind, string>>>;
	/** 기능 모듈이 켜져 있는지 (설명은 src/modules/manifests.ts). */
	readonly modules?: readonly IModuleState[];
	/** 세션 자료가 있는 폴더와, 지우기 쉽게 따로 모으는 시험·리뷰 폴더. */
	readonly workFolders?: IWorkFolders;
	/** 세션 자료를 앙상블 폴더 아래로 옮기지 못했다 (다음에 켤 때 다시 한다). */
	readonly dataUnmoved?: boolean;
}

/** CLI 하나(Claude 또는 Codex)의 자동 업데이트 조건과 지금 상태. */
export interface ICliUpdateState {
	readonly kind: SessionKind;
	readonly label: string;
	readonly policy: ICliUpdatePolicy;
	/** 설치된 버전 (모르면 없음). */
	readonly version?: string;
	/** 마지막으로 확인한 최신 버전 (Codex 는 npm, Claude 는 업데이트 결과로 안다). */
	readonly latest?: string;
	/** 마지막으로 확인(또는 업데이트)한 때. */
	readonly checkedAt?: number;
	/** 마지막으로 실제로 올린 때. */
	readonly updatedAt?: number;
	/** 지금 확인·업데이트하는 중. */
	readonly running: boolean;
	/** 마지막 결과 한 줄 (예: "2.1.330 → 2.1.346 로 올림", "최신입니다"). */
	readonly message?: string;
	/** 마지막 결과가 실패였다. */
	readonly failed?: boolean;
	/** 아직 올리지 않고 기다리는 까닭 (예: 일하는 세션이 끝나면 올림). */
	readonly waiting?: string;
}

// ---- 대화 기록 ----

export interface ISessionAttachment {
	readonly name: string;
	readonly mimeType: string;
	/** 이미지 본문 (base64). 파일 첨부는 path 만 쓴다. */
	readonly data?: string;
	readonly path?: string;
}

/** 질문 카드에 함께 보이는 그림. */
export interface IQuestionImage {
	/** PC 의 절대 경로 또는 웹 주소. */
	readonly src: string;
	readonly name?: string;
	/** 영상의 바이트 수. 휴대폰이 큰 영상을 저절로 받지 않게 한다. */
	readonly size?: number;
}

export interface IQuestionOption {
	readonly label: string;
	readonly value: string;
	readonly description?: string;
	/** 선택지에 딸린 첫 이미지 (Markdown 이미지 참조의 경로 또는 URL). */
	readonly image?: string;
	/** 선택지에 딸린 이미지 모두 (첫 이미지 포함). 읽을 때는 common/sessionQuestion 의 optionImages 를 쓴다. */
	readonly images?: readonly IQuestionImage[];
	/** 글로 그린 미리 보기 (배치 그림·코드). 줄과 칸을 그대로 보인다. */
	readonly preview?: string;
}

/** 질문 카드 안의 질문 하나. */
export interface IQuestionItem {
	/** 카드 안에서의 번호 ('1', '2', …). 답(IQuestionPick)이 이 번호로 가리킨다. */
	readonly id: string;
	readonly title: string;
	readonly detail?: string;
	readonly options: readonly IQuestionOption[];
	/** 여러 개를 고를 수 있다. */
	readonly multiple?: boolean;
	/** 에이전트가 다시 물어 닫힌 앞 카드의 같은 질문: [카드 ID, 질문 번호]. 화면이 고르다 만 답을 옮긴다. */
	readonly before?: readonly [string, string];
	/** 선택지에 짝짓지 못한 이 질문의 그림. */
	readonly images?: readonly IQuestionImage[];
}

/** 질문 하나의 답. 고른 선택지의 값과 직접 쓴 글. */
export interface IQuestionPick {
	readonly id: string;
	readonly values: readonly string[];
	readonly text?: string;
	/** 직접 쓴 답에 붙인 첨부. 보낼 때만 쓰고, 엔진이 저장한 경로를 text 끝에 적어 넘긴다. */
	readonly attachments?: readonly ISessionAttachment[];
}

interface IEntryBase {
	readonly id: string;
	readonly ts: number;
}

export interface IUserEntry extends IEntryBase {
	readonly type: 'user';
	readonly text: string;
	readonly attachments?: readonly ISessionAttachment[];
	/** 다른 세션이 버스로 보낸 메시지일 때 보낸 쪽. */
	readonly from?: { readonly id: string; readonly name: string };
	/** 관리창에서 여러 세션에 한꺼번에 보낸 지시. */
	readonly broadcast?: boolean;
	/** 작업 중인 세션에 즉시 답을 받으려고 보낸 메시지. 하던 일과 따로 바로 답한다. */
	readonly quick?: boolean;
	/** 작업 중에 보내 에이전트가 아직 읽고 답하지 않은 메시지. 에이전트가 답하거나 차례가 끝나면 지운다. */
	readonly waiting?: boolean;
	/** 하던 차례와 다른 일이라 줄 세웠던 지시를 에이전트에게 넘긴 때 (ts 는 보낸 때). */
	readonly readAt?: number;
}

export interface IAssistantEntry extends IEntryBase {
	readonly type: 'assistant';
	readonly text: string;
	readonly streaming?: boolean;
	/** 즉시 답: 하던 일을 멈추지 않고 이 대화의 사본으로 바로 답한 글. */
	readonly quick?: boolean;
	/** 즉시 답에 지시가 들어 있어 하던 일에도 전했는지. */
	readonly forwarded?: boolean;
}

export interface IThinkingEntry extends IEntryBase {
	readonly type: 'thinking';
	readonly text: string;
	readonly streaming?: boolean;
}

export interface IToolEntry extends IEntryBase {
	readonly type: 'tool';
	readonly name: string;
	/** 한 줄 요약 (명령, 파일 경로 등). */
	readonly title: string;
	readonly input?: string;
	readonly output?: string;
	readonly status: 'running' | 'done' | 'error';
}

export interface INoticeEntry extends IEntryBase {
	readonly type: 'notice';
	readonly level: 'info' | 'warning' | 'error';
	readonly text: string;
}

export interface IQuestionEntry extends IEntryBase {
	readonly type: 'question';
	/** permission: 도구 실행 허용 요청. question: 에이전트가 사용자에게 묻는 질문. */
	readonly questionKind: 'permission' | 'question';
	/** 질문이 하나면 그 질문, 여럿이면 «질문 N개: …» 로 줄인 이름. */
	readonly title: string;
	readonly detail?: string;
	/** 질문이 하나일 때의 선택지. 여럿이면 비어 있고 items 에 있다. */
	readonly options: readonly IQuestionOption[];
	/** 카드에 담긴 질문들. 옛 기록과 권한 요청에는 없다. 읽을 때는 common/sessionQuestion 의 questionItems 를 쓴다. */
	readonly items?: readonly IQuestionItem[];
	/** 질문을 꺼내기 전에 한 말. 카드만 보고 정하기 어려울 때 펼쳐 본다. */
	readonly context?: string;
	/** 앞말에 있던 그림. */
	readonly images?: readonly IQuestionImage[];
	readonly allowFreeText: boolean;
	/** 질문 도구로 물었다. 차례가 끊긴 뒤의 답은 물은 글과 함께 넘긴다. */
	readonly byTool?: boolean;
	/** 질문마다 고른 답. */
	readonly picks?: readonly IQuestionPick[];
	readonly answer?: string;
	readonly answeredAt?: number;
}

export interface IResultEntry extends IEntryBase {
	readonly type: 'result';
	readonly ok: boolean;
	readonly durationMs: number;
	readonly text?: string;
}

export interface IHandoffEntry extends IEntryBase {
	readonly type: 'handoff';
	readonly fromSessionId: string;
	readonly fromName: string;
	readonly toSessionId: string;
	readonly toName: string;
	readonly text: string;
}

export type SessionEntry = IUserEntry | IAssistantEntry | IThinkingEntry | IToolEntry | INoticeEntry | IQuestionEntry | IResultEntry | IHandoffEntry;

export interface ISessionEntryEvent {
	readonly sessionId: string;
	/** add: 새 항목. update: 같은 ID의 항목을 통째로 바꿈. delta: 스트리밍 글자를 뒤에 붙임. */
	readonly kind: 'add' | 'update' | 'delta';
	readonly entry?: SessionEntry;
	readonly entryId?: string;
	readonly delta?: string;
}

// ---- 공급자 옵션 ----

export interface IChoice {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	/** 보이지만 지금은 고를 수 없는 항목 (예: CLI 를 올려야 쓰는 모델). */
	readonly disabled?: boolean;
}

export interface IProviderOptions {
	readonly kind: SessionKind;
	readonly label: string;
	readonly available: boolean;
	/** 사용할 수 없을 때의 이유와 해결 방법. */
	readonly unavailableReason?: string;
	readonly models: readonly IChoice[];
	readonly defaultModel: string | undefined;
	/** 모델을 고르지 않으면 실제로 쓰이는 모델 (알 때만). */
	readonly fallbackModel?: IChoice;
	/** 모델 설정에 대해 알릴 것 (예: Codex 설정의 모델을 이 계정에서 쓸 수 없음). */
	readonly modelNotice?: string;
	/** 모델마다 받는 생각 깊이. 없는 모델은 efforts 를 모두 받는다고 본다. */
	readonly modelEfforts?: Readonly<Record<string, readonly string[]>>;
	readonly efforts: readonly IChoice[];
	readonly defaultEffort: string | undefined;
	readonly permissionModes: readonly IChoice[];
	readonly defaultPermissionMode: string;
	readonly slashCommands: readonly string[];
}

export interface ICreateSessionOptions {
	readonly kind: SessionKind;
	readonly name?: string;
	/** 비우면 전용 폴더를 만들어 쓴다. */
	readonly cwd?: string;
	readonly model?: string;
	readonly effort?: string;
	readonly permissionMode?: string;
	readonly issueKey?: string;
	/** 인계받는 세션. 지정하면 최근 대화와 일감 키를 넘겨받는다. */
	readonly handoffFrom?: string;
}

/** 하던 일 중에도 바꿀 수 있는 세션 설정. */
export type SessionSetting = 'model' | 'effort' | 'permissionMode' | 'autoCompact';

export interface IUpdateSessionResult {
	/** 바꾼 설정 가운데 지금 차례가 끝나야 적용되는 것. */
	readonly pending: readonly SessionSetting[];
}

export interface IUpdateSessionOptions {
	readonly name?: string;
	readonly model?: string | null;
	readonly effort?: string | null;
	readonly permissionMode?: string;
	/** 자동 압축 창(토큰). 0 이면 끔, null 이면 에이전트 기본. */
	readonly autoCompact?: number | null;
	readonly keepAwake?: boolean;
	readonly hidden?: boolean;
	readonly issueKey?: string | null;
	/** 리뷰어로 지정하거나 역할·대상 작업을 고친다. null 이면 리뷰어 지정을 푼다. */
	readonly reviewer?: IReviewerOptions | null;
}

export interface ISessionPlacement {
	readonly id: string;
	readonly order: number;
}

// ---- AI일감 ----

/** 예정, 진행 중, 완료, 보류. 보류는 기록과 맞추려고 값을 'unknown' 으로 둔다 (상태를 정하지 않은 일감도 보류다). */
export type TaskStatus = 'unknown' | 'todo' | 'doing' | 'review' | 'done';

/**
 * 일감의 사건 하나. 사건의 종류와 일감이 생기고 끝나는 규칙은 common/taskFlow.ts 첫머리에 있다.
 * 갈래(도우미)와 합침은 sessionId·fromSessionId·toSessionId 로 잇는다.
 */
export interface ITaskEvent {
	readonly id: string;
	readonly ts: number;
	readonly issueKey: string;
	/** born, assign, work, step, message, feedback, question, answer, fork, join, handoff, report, commit, push, status, note 등. */
	readonly kind: string;
	readonly summary: string;
	readonly sessionId?: string;
	readonly sessionName?: string;
	/** 발신·수신 세션 (세션 사이 메시지·인계). */
	readonly fromSessionId?: string;
	readonly toSessionId?: string;
	readonly repo?: string;
	readonly worktree?: string;
	readonly cl?: string;
	/** 근거: 원문, 출처, 사건 ID 등. */
	readonly evidence?: string;
	readonly status?: TaskStatus;
	/** 인과관계가 확인된 앞선 사건의 ID. */
	readonly causeId?: string;
	/** 누가 일으켰나. 없으면 종류로 짐작한다 (taskEventActor). */
	readonly actor?: TaskActor;
	/** 이 사건 때의 완성도 (0~100). */
	readonly progress?: number;
	/** born: 일감의 목적 (일을 시킨 지시). */
	readonly purpose?: string;
	/** born: 어디서 생겼나 (chat, dispatch, helper, manual). */
	readonly origin?: string;
	/** commit·push: 버전 관리 도구와 가지. */
	readonly vcs?: 'git' | 'p4';
	readonly branch?: string;
	/** report·question: 이 보고로 끝난 차례에 에이전트가 일한 시간. */
	readonly durationMs?: number;
	/** status(완료): 끝날 때까지의 총 작업 시간 (겹친 시간은 한 번만), 에이전트마다 일한 시간의 합, 참여한 에이전트 수. */
	readonly workMs?: number;
	readonly agentMs?: number;
	readonly agentCount?: number;
}

export type TaskActor = 'user' | 'agent' | 'system';

/** 새로 남길 사건. ID 와 시각은 기록할 때 붙는다. title 은 일감 제목이 없을 때 제목으로 쓴다. */
export type TaskEventInit = Omit<ITaskEvent, 'id' | 'ts'> & { readonly title?: string };

export interface ITask {
	readonly issueKey: string;
	readonly title: string;
	readonly status: TaskStatus;
	readonly sessionIds: readonly string[];
	readonly eventCount: number;
	readonly lastEvent: ITaskEvent | undefined;
	readonly updatedAt: number;
	readonly removedFromBoard: boolean;
	/** 일감의 목적. */
	readonly purpose?: string;
	/** 완성도 (0~100). 단계를 알린 적이 없으면 없다. */
	readonly progress?: number;
	/** 첫 사건의 시각. */
	readonly createdAt: number;
	/** 끝난 시각 (완료일 때). */
	readonly closedAt?: number;
	/** 올린 변경 (커밋 해시·변경 목록 번호), 오래된 것부터. */
	readonly changes: readonly string[];
	/** 일감이 생긴 곳: chat(세션 채팅), dispatch(관리창 지시), manual(직접 배정). */
	readonly origin?: string;
	/** 누군가 이 일감을 하고 있던 시간 (작업이 겹친 시간은 한 번만). 끝나기 전이면 지금까지. */
	readonly workMs: number;
	/** 에이전트마다 일한 시간을 더한 값. */
	readonly agentMs: number;
	/** 이 일감에서 일한 에이전트 세션 수 (도우미 포함). */
	readonly agentCount: number;
}

// ---- 대화 내용 검색 ----

/** 검색할 대화. issueKey: 그 일감을 하던 동안의 모든 세션 대화 (정리된 세션의 남은 기록도 본다). sessionId: 그 세션의 대화 전부. */
export interface IConversationScope {
	readonly issueKey?: string;
	readonly sessionId?: string;
}

/** 대화에서 찾은 글 하나. */
export interface IConversationHit {
	/** 이 글이 있는 대화의 세션. 본 세션에 합쳐진 도우미의 글이면 본 세션이다. */
	readonly sessionId: string;
	readonly entryId: string;
	readonly ts: number;
	/** 글쓴이: 사용자, 에이전트의 답, 에이전트의 질문, 다른 세션이 보낸 글. */
	readonly by: 'user' | 'agent' | 'question' | 'session';
	/** 글이 오간 세션의 이름. 도우미의 글이면 도우미. */
	readonly name: string;
	/** session: 보낸 세션의 이름. */
	readonly from?: string;
	/** 찾은 곳 둘레의 글. */
	readonly excerpt: string;
	/** 글 전체. 세션이 닫혀(정리됨·숨김) 대화를 열 수 없을 때만 싣는다. */
	readonly text?: string;
}

export interface IConversationSearch {
	/** 새것부터. 많으면 앞의 것만 싣는다. */
	readonly hits: readonly IConversationHit[];
	/** 찾은 글의 전체 수. */
	readonly total: number;
}

// ---- 관리창 ----

/**
 * 관리창의 보고 흐름에 쌓이는 항목.
 * done: 일을 마치고 보고함. failed: 실패하거나 중단됨, 일감을 끝내지 못하고 멈춤. question: 답이 필요함. instruction: 관리창에서 지시함.
 * progress: 사용자가 보고를 요청해 받은 진행 상황. system: 앙상블이 알아서 한 일 (오래 쉰 세션 정리 등).
 */
export interface ISessionReport {
	readonly id: string;
	readonly ts: number;
	readonly kind: 'done' | 'failed' | 'question' | 'instruction' | 'system' | 'answer' | 'progress';
	/** instruction 이 아니면 보고한 세션. */
	readonly sessionId?: string;
	readonly sessionName?: string;
	readonly text: string;
	readonly durationMs?: number;
	/** instruction: 지시를 받은 세션 이름들. */
	readonly targets?: readonly string[];
	/** 보고에 딸린 원본 파일(보고서·이미지·영상). 복사하지 않고 경로만 둔다. */
	readonly files?: readonly IReportFile[];
	/** text 는 앞부분이고, 전문은 getReport 로 받는다. */
	readonly long?: boolean;
	/** instruction: 알아서 맡긴 지시면 받은 세션을 고른 방식과 까닭. chosen 은 사용자가 직접 바꾼 것. */
	readonly route?: DispatchRoute | 'chosen';
	readonly reason?: string;
	/** 보고할 때 맡고 있던 일감. */
	readonly issueKey?: string;
	/**
	 * 보고 흐름과 알림에 내지 않는 기록: 일감을 끝내기 전의 중간 말, 도우미·리뷰어의 결과. 일감 상세의 보고서에서만 보인다.
	 * 일감이 검토로 넘어가면 담당 세션의 마지막 것이 완료 보고가 되어 이 표시가 지워지고 다시 알린다 (같은 id).
	 */
	readonly quiet?: boolean;
}

export interface IContextOptimization {
	readonly dots: boolean;
	readonly concise: boolean;
}

/** 알아서 맡길 때 새 세션을 만들게 되면 쓸 모델·생각 깊이·권한. 이미 있는 세션이 받으면 쓰지 않는다. 비우면 기본값. */
export interface IEconomySettings {
	readonly enabled: boolean;
	readonly claude?: Pick<IDispatchSettings, 'model' | 'effort'>;
	readonly codex?: Pick<IDispatchSettings, 'model' | 'effort'>;
}

export interface ISessionDefaults {
	readonly kind: SessionKind;
	readonly claude?: IDispatchSettings;
	readonly codex?: IDispatchSettings;
}

export interface IDispatchSettings {
	readonly model?: string;
	readonly effort?: string;
	readonly permissionMode?: string;
}

/** 알아서 맡긴 결과. */
export interface IDispatchResult extends IDispatchPlan {
	readonly sessionId: string;
	/** 지시 글에 적은 설정으로 만들거나 바꾼 것 (예: "모델 Opus · 권한 확인 생략(으)로 바꿈"). 맡긴 뒤 알림에 보인다. */
	readonly settingsNote?: string;
}

/** 보고 하나의 전문. */
export interface ISessionReportDetail extends ISessionReport {
	readonly body: string;
}

/** 답을 기다리는 질문·권한 요청 하나. */
export interface IPendingQuestion {
	readonly sessionId: string;
	readonly sessionName: string;
	readonly kind: SessionKind;
	readonly entry: IQuestionEntry;
	/** 이 세션에 열린 글 질문 카드 수 (이 카드 포함). 모두 답해야 넘어간다. 답하면 바로 넘어가는 권한 요청과 질문 도구의 카드에는 없다. */
	readonly cards?: number;
	/** 이 세션에서 먼저 답해 둔 다른 카드 수. 남은 카드까지 답하면 함께 넘어간다. */
	readonly answered?: number;
}

export interface IBroadcastResult {
	/** 지시를 전한 세션 수. */
	readonly sent: number;
	/** 전하지 못한 세션과 까닭. */
	readonly failed: readonly { readonly id: string; readonly name: string; readonly error: string }[];
}

export interface ISessionHubService {
	readonly onSnapshot: Listen<ISessionHubSnapshot>;
	readonly onEntry: Listen<ISessionEntryEvent>;
	readonly onTasks: Listen<void>;
	readonly onReport: Listen<ISessionReport>;

	getSnapshot(): Promise<ISessionHubSnapshot>;
	getHistory(sessionId: string): Promise<SessionEntry[]>;
	/** 대화 내용에서 찾는다. 띄어쓰기로 나눈 낱말이 모두 든 글을 고른다 (대소문자 무시). */
	searchConversations(query: string, scope: IConversationScope): Promise<IConversationSearch>;
	readModelFile(path: string): Promise<ArrayBuffer>;
	/** FBX 가 가리키는 바깥 텍스처를 모델 옆에서 찾아 읽는다. 없으면 undefined. */
	readModelTexture(model: string, reference: string): Promise<ArrayBuffer | undefined>;
	getProviderOptions(kind: SessionKind): Promise<IProviderOptions>;
	getRecentFolders(): Promise<string[]>;

	createSession(options: ICreateSessionOptions): Promise<ISessionHubSession>;
	updateSession(sessionId: string, options: IUpdateSessionOptions): Promise<IUpdateSessionResult>;
	/** 세션을 지운다. 대화 기록은 남겨 둘 수 있다. Jira 이슈는 건드리지 않는다. */
	deleteSession(sessionId: string, deleteHistory: boolean): Promise<void>;
	placeSessions(placements: readonly ISessionPlacement[]): Promise<void>;

	/** command: 관리 화면에서 고른 세션에 보내는 지시. 대화창에 쓴 말과 달리 열린 질문의 답으로 보지 않고, 글머리에 적힌 일감만 따른다. */
	sendMessage(sessionId: string, text: string, attachments: readonly ISessionAttachment[], command?: boolean): Promise<void>;
	/** 하던 일을 멈춘다. thenRead 면 작업 중에 보낸(아직 읽지 않은) 메시지를 버리지 않고 멈춘 뒤 바로 읽게 한다. */
	interrupt(sessionId: string, thenRead?: boolean, waitingEntryId?: string): Promise<void>;
	wake(sessionId: string): Promise<void>;
	sleep(sessionId: string): Promise<void>;
	/** 질문에 답한다. 글이나 선택지 값 하나, 또는 질문마다 고른 답(한 카드의 질문을 모두 채워 한 번에 보낸다). */
	answerQuestion(sessionId: string, questionId: string, answer: string | readonly IQuestionPick[]): Promise<void>;
	/** 다른 세션에 메시지를 보낸다 (피드백, 세션 사이 대화). */
	sendBetweenSessions(fromSessionId: string | undefined, toSessionId: string, text: string, reviewIssueKey?: string, feedbackFiles?: readonly ISessionAttachment[]): Promise<void>;

	/**
	 * 기능 모듈을 켜거나 끈다. 다른 모듈도 함께 바꿔야 하는데 together 가 아니면 까닭과 함께 거절한다.
	 * 그 기능으로 하는 중인 일이 있으면 끄지 않고 까닭을 알린다.
	 */
	setModule(id: string, on: boolean, together?: boolean): Promise<void>;
	/** 지금 PC 리소스 사용량. 부르는 동안만 재고, 부르지 않으면 멈춘다 (리소스 제한을 켜면 늘 잰다). */
	getResources(): Promise<IResourceState>;
	setThrottle(enabled: boolean): Promise<IResourceState>;

	startBus(): Promise<ISessionHubBusStatus>;
	stopBus(): Promise<ISessionHubBusStatus>;

	getTasks(): Promise<ITask[]>;
	getTaskEvents(issueKey: string): Promise<ITaskEvent[]>;
	recordTaskEvent(event: TaskEventInit): Promise<ITaskEvent>;
	setTaskStatus(issueKey: string, status: TaskStatus): Promise<void>;
	removeTaskFromBoard(issueKey: string, removed: boolean): Promise<void>;
	/** 잘못 만들어진 일감을 지운다. 보드·목록에서 사라지고, 그 일감을 든 세션은 일감에서 풀린다. 지운 번호는 다시 쓰지 않는다. */
	deleteTask(issueKey: string): Promise<void>;
	/** 멈춘 일감을 완료까지 하라고 그 일감을 하던 세션에 시킨다. 받은 세션을 돌려준다. 맡길 세션이 없거나 다른 일을 하는 중이면 까닭과 함께 거절한다. */
	finishTask(issueKey: string, toClaude?: boolean): Promise<{ sessionId: string; sessionName: string }>;
	/** 일감을 맡은 세션에 더 빨리 하라고 시킨다. 받은 세션을 돌려준다. 검토·완료 일감이거나 맡길 세션이 없으면 거절한다. */
	hurryTask(issueKey: string): Promise<{ sessionId: string; sessionName: string }>;
	/**
	 * 지금까지의 진행 상황을 보고받는다 (관리창 일감 카드의 보고 요청). id 는 일감 키, 준비 중 카드면 세션 ID.
	 * 담당 세션의 대화 사본이 답하므로 하던 일은 멈추지 않는다.
	 * 요청만 하고 바로 돌아온다. 보고는 보고 흐름에 kind 'progress' 로 온다. 검토·완료 일감은 거절한다.
	 */
	requestReport(id: string): Promise<IReportRequestResult>;
	/**
	 * 앙상블 세션들이 남긴 테스트 데이터와 부산물을 정리할 담당 세션을 만든다. 담당은 정리할 것을 조사하고,
	 * 남길 것과 지울 것을 사용자에게 물어본 뒤 지운다. 이미 정리 중인 담당이 있으면 새로 만들지 않고 그 세션을 돌려준다 (existing).
	 */
	startCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }>;
	/**
	 * 끝나지 않은 일감을 든 채 멈춘 세션(사용 한도·오류로 차례가 끝나지 못함)을 깨워 하던 일을 이어서 하게 한다.
	 * sessionIds 를 주면 그 세션들만, 주지 않으면 모두 깨운다.
	 */
	resumeStalled(sessionIds?: readonly string[]): Promise<IResumeStalledResult>;

	/** 보고 흐름. 새것부터 limit 개. */
	/** AI 별 설치·로그인·남은 사용량. */
	getProviders(): Promise<IProviderStatus[]>;
	refreshProviders(): Promise<IProviderStatus[]>;
	readonly onProviders: Listen<readonly IProviderStatus[]>;

	/** 보고 흐름. 새것부터 limit 개. withQuiet 면 알리지 않은 기록(quiet)도 함께 준다 (일감 상세의 보고서). */
	getReports(limit?: number, withQuiet?: boolean): Promise<ISessionReport[]>;
	/** 보고 하나의 전문과 딸린 파일. 없으면 undefined. */
	getReport(reportId: string): Promise<ISessionReportDetail | undefined>;
	/** 모든 세션의 답을 기다리는 질문. 오래 기다린 것부터. */
	getPendingQuestions(): Promise<IPendingQuestion[]>;
	/**
	 * 여러 세션에 같은 지시를 보낸다. 쉬는 세션은 깨어나고, 작업 중인 세션은 지금 차례가 끝난 뒤 이어서 받는다.
	 * 다른 앱의 세션(버스에만 있는 세션)은 받은 편지함으로 전한다.
	 * attachments 는 sendMessage 와 같은 첨부(이미지 data·파일 path). 다른 앱의 세션에는 저장한 경로를 글 끝에 적어 전한다.
	 */
	broadcast(sessionIds: readonly string[], text: string, attachments?: readonly ISessionAttachment[]): Promise<IBroadcastResult>;
	/** 지시를 누가 받을지 미리 본다 (일감 키나 이름으로 콕 집은 세션, 없으면 새 세션). */
	planDispatch(text: string): Promise<IDispatchPlan>;
	/** 지시를 알아서 맡긴다. sessionId 를 주면 그 세션에 맡긴다. 새 세션을 만들게 되면 settings 의 모델·생각 깊이·권한으로 만든다. attachments 는 맡긴 세션이 sendMessage 처럼 받는다. */
	dispatch(text: string, sessionId?: string, settings?: IDispatchSettings, attachments?: readonly ISessionAttachment[]): Promise<IDispatchResult>;
	/** 쉰 지 이만큼 지난 세션을 정리한다. 0 이면 끈다. */
	setIdleCleanup(ms: number): Promise<void>;
	/** 본 세션에 합쳐진 완료 도우미의 대화 원본을 조회하거나 삭제한다. */
	helperHistoryCleanup(remove: boolean): Promise<{ count: number; removed: number }>;
	/** CLI 자동 업데이트 조건을 바꾼다. */
	setCliUpdatePolicy(kind: SessionKind, policy: ICliUpdatePolicy): Promise<void>;
	/** 조건과 상관없이 지금 확인하고, 새 버전이 있으면 올린다 (그 AI 로 일하는 세션이 있으면 거절). */
	updateCliNow(kind: SessionKind): Promise<void>;
	/** 지시를 AI 별 남은 사용량에 따라 나누는 설정을 바꾼다 (준 것만). */
	setSessionDefaults(kind: SessionKind, settings?: IDispatchSettings): Promise<void>;
	setContextOptimization(value: Partial<IContextOptimization>): Promise<void>;
	setEconomy(value: IEconomySettings): Promise<void>;
	applyBulkSettings(kind: SessionKind, settings: IDispatchSettings): Promise<number>;
	setUsageRouting(value: Partial<IUsageRouting>): Promise<IUsageRouting>;
	/** 기본 폴더와 주제별 작업 폴더를 바꾼다 (통째로). 없는 폴더면 오류. */
	setFolderSettings(value: IFolderSettings): Promise<IFolderSettings>;
	/** 작업 중인 세션에 서두르라고 알린다. 나눌 수 있는 일은 도우미 세션을 받아 나누게 한다. */
	hurry(sessionId: string): Promise<void>;
	/**
	 * 작업 중인 세션에서 바로 답을 받는다. 하던 일은 멈추지 않고, 이 대화의 사본이 지금까지 아는 것으로 답한다.
	 * 답에 하던 일을 바꾸는 지시가 들어 있으면 하던 일에도 전한다. 쉬는 세션이면 보통 메시지로 보낸다.
	 * entryId 를 주면 작업 중에 이미 보낸(아직 읽지 않은) 그 메시지에 바로 답한다. 이때 text 는 쓰지 않는다.
	 */
	askNow(sessionId: string, text: string, entryId?: string): Promise<void>;
}
