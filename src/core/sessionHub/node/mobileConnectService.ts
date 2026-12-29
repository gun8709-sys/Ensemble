import * as crypto from 'crypto';
import * as dgram from 'dgram';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import { type Duplex, pipeline } from 'stream';
import * as zlib from 'zlib';
import { basename, extname, isAbsolute, join } from 'path';
import {
	IMobileAdbOptions, IMobileAddress, IMobileConnectService, IMobileConnectStatus, IMobileDevice, IMobileRelayOptions, MOBILE_ADB_DEFAULT_PORT, MOBILE_DEFAULT_PORT, RELAY_DEFAULT_PORT,
} from '../common/mobileConnect.js';
import { Listen, runEach, Signal, Teardown } from '../common/signal.js';
import { isAutoReadablePath } from '../common/markdownPaths.js';
import { attachedFileKind, findFileMentions, looksSecret, MAX_REPORT_FILES, reportFileKind, withoutImageMarkdown } from '../common/reportFiles.js';
import { IDispatchPlan, IKindUsage, IUsageRouting, remainingPercent, usagePreference } from '../common/sessionDispatch.js';
import { busiestResource, IResourceState, RESOURCE_KEYS, RESOURCE_LABELS, RESOURCE_LIMIT, resourceDetail } from '../common/resourceUsage.js';
import {
	IBroadcastResult, IChoice, IConversationScope, IConversationSearch, ICreateSessionOptions, IDispatchResult, IContextOptimization, IEconomySettings, IDispatchSettings, IReportRequestResult, IResumeStalledResult, IPendingQuestion, IProviderOptions, IProviderStatus, IQuestionEntry, IQuestionImage, IQuestionPick, ISessionAttachment, ISessionEntryEvent,
	ISessionHubSession, ISessionHubSnapshot, ISessionReport, ISessionReportDetail, ITask, ITaskEvent, IUpdateSessionOptions, IUpdateSessionResult, SessionEntry, SessionKind,
} from '../common/sessionHub.js';
import { optionImages, questionImages, questionItems, withoutAnswerPaths } from '../common/sessionQuestion.js';
import { layoutTaskFlow, measureTaskWork, taskWorkSession } from '../common/taskFlow.js';
import { taskBoard } from '../common/taskBoard.js';
import { taskReportEvents, taskReportId, taskReports } from '../common/taskReport.js';
import { describeWork } from '../common/sessionWork.js';
import type { IPcUpdateStatus } from '../common/pcUpdate.js';
import { writeFileDurable } from './durableFiles.js';
import { IAdbTunnelTimings, MobileAdbTunnel } from './mobileAdbTunnel.js';
import { IMobileCertificate, loadOrCreateCertificate } from './mobileCertificate.js';
import { IPcPowerControl, PC_POWER_ACTIONS, PcPowerAction } from './pcPower.js';
import { deviceKey, IRelaySettings, MobileRelayClient, relayId, relayUsable } from './mobileRelayClient.js';

// 휴대폰 앱이 이 PC 의 앙상블에 접속하는 원격 서버.
// HTTPS(자체 서명 인증서)로 열고, 휴대폰은 QR 에 담긴 인증서 지문으로 서버를 확인한다.
// 기기는 PC 화면에 뜬 일회용 코드로 한 번 페어링하고, 이후에는 기기 토큰(쿠키)으로 접속한다.
// 토큰은 해시만 저장하고, PC 에서 언제든 기기 연결을 끊을 수 있다.

/** 모바일 서버가 세션 허브에서 쓰는 부분. */
interface IMobileHub extends Pick<import('../common/sessionHub.js').ISessionHubService,
	'placeSessions' | 'wake' | 'sleep' | 'sendBetweenSessions' |
	'startBus' | 'stopBus' | 'setFolderSettings' | 'setCliUpdatePolicy' | 'updateCliNow' | 'setSessionDefaults' |
	'getRecentFolders' | 'setTaskStatus' | 'removeTaskFromBoard'> {
	readonly onSnapshot: Listen<ISessionHubSnapshot>;
	readonly onEntry: Listen<ISessionEntryEvent>;
	readonly onReport: Listen<ISessionReport>;
	readonly onTasks: Listen<void>;
	getSnapshot(): Promise<ISessionHubSnapshot>;
	getTasks(): Promise<ITask[]>;
	getTaskEvents(issueKey: string): Promise<ITaskEvent[]>;
	getHistory(sessionId: string): Promise<SessionEntry[]>;
	searchConversations(query: string, scope: IConversationScope): Promise<IConversationSearch>;
	getProviderOptions(kind: SessionKind): Promise<IProviderOptions>;
	createSession(options: ICreateSessionOptions): Promise<ISessionHubSession>;
	sendMessage(sessionId: string, text: string, attachments: readonly ISessionAttachment[], command?: boolean): Promise<void>;
	answerQuestion(sessionId: string, questionId: string, answer: string | readonly IQuestionPick[]): Promise<void>;
	interrupt(sessionId: string, thenRead?: boolean, waitingEntryId?: string): Promise<void>;
	getReports(limit?: number, withQuiet?: boolean): Promise<ISessionReport[]>;
	getReport(reportId: string): Promise<ISessionReportDetail | undefined>;
	getPendingQuestions(): Promise<IPendingQuestion[]>;
	broadcast(sessionIds: readonly string[], text: string, attachments?: readonly ISessionAttachment[]): Promise<IBroadcastResult>;
	planDispatch(text: string): Promise<IDispatchPlan>;
	dispatch(text: string, sessionId?: string, settings?: IDispatchSettings, attachments?: readonly ISessionAttachment[]): Promise<IDispatchResult>;
	hurry(sessionId: string): Promise<void>;
	askNow(sessionId: string, text: string, entryId?: string): Promise<void>;
	updateSession(sessionId: string, options: IUpdateSessionOptions): Promise<IUpdateSessionResult>;
	setIdleCleanup(ms: number): Promise<void>;
	deleteSession(sessionId: string, deleteHistory: boolean): Promise<void>;
	deleteTask(issueKey: string): Promise<void>;
	finishTask(issueKey: string, toClaude?: boolean): Promise<{ sessionId: string; sessionName: string }>;
	hurryTask(issueKey: string): Promise<{ sessionId: string; sessionName: string }>;
	requestReport(id: string): Promise<IReportRequestResult>;
	startCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }>;
	resumeStalled(sessionIds?: readonly string[]): Promise<IResumeStalledResult>;
	/** AI 별 로그인·남은 사용량 (PC 관리창 머리의 사용량 띠와 같은 값). 없으면 휴대폰에 사용량을 보이지 않는다. */
	getProviders?(): Promise<IProviderStatus[]>;
	/** 남은 사용량을 지금 공급자에 다시 묻는다 (휴대폰의 사용량 새로고침 단추). */
	refreshProviders?(): Promise<IProviderStatus[]>;
	readonly onProviders?: Listen<readonly IProviderStatus[]>;
	/** 관리창 지시를 AI 별 남은 사용량에 따라 나누는 설정 (휴대폰 설정에서 고친다). */
	setContextOptimization?(value: Partial<IContextOptimization>): Promise<void>;
	setEconomy?(value: IEconomySettings): Promise<void>;
	/** PC 리소스 사용량과 리소스 제한 (맨 위 띠의 리소스 칸). */
	getResources?(): Promise<IResourceState>;
	setThrottle?(enabled: boolean): Promise<IResourceState>;
	applyBulkSettings?(kind: SessionKind, settings: IDispatchSettings): Promise<number>;
	setUsageRouting?(value: Partial<IUsageRouting>): Promise<IUsageRouting>;
}

/** 휴대폰에 보내는 AI 사용량 (로그인 안내 문구·명령은 빼고 표시에 쓰는 값만). */
interface IMobileProvider {
	readonly kind: string;
	readonly label: string;
	readonly installed: boolean;
	readonly loggedIn?: boolean;
	readonly plan?: string;
	readonly windows: readonly { id: string; label: string; usedPercent: number; resetsAt?: number; status?: string }[];
	readonly at?: number;
	readonly overage?: boolean;
	readonly credits?: string;
	/** 남은 사용량을 마지막에 직접 묻지 못한 까닭 (있으면 휴대폰이 알린다). */
	readonly usageError?: string;
}

function mobileProvider(provider: IProviderStatus): IMobileProvider {
	const limits = provider.limits;
	return {
		kind: provider.kind,
		label: provider.label,
		installed: provider.installed,
		loggedIn: provider.loggedIn,
		plan: provider.plan,
		windows: (limits?.windows ?? []).map(window => ({ id: window.id, label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt, status: window.status })),
		at: limits?.at,
		overage: limits?.overage,
		credits: limits?.credits,
		usageError: provider.usageError,
	};
}

interface IMobileConnectCoreOptions {
	/** 설정(remote.json)과 인증서를 두는 폴더. */
	readonly dataDir: string;
	/** 휴대폰에 내려줄 화면 파일(index.html 등)이 있는 폴더. */
	readonly webRoot: string;
	/** 세션 첨부 파일이 있는 폴더 (<attachmentsDir>/<세션 ID>/<파일>). */
	readonly attachmentsDir: string;
	/**
	 * 휴대폰에 내려줄 새 앱(APK). 그 옆의 정보 파일(<APK>.json: version·versionCode·size)이 있어야 알린다.
	 * 개발 PC 에서는 pnpm mobile:apk 가 만든 .build/mobile/Ensemble.apk. 없으면 휴대폰은 NAS 에서만 새 앱을 찾는다.
	 */
	readonly mobileApk?: string;
	readonly hub: IMobileHub;
	readonly computerName: string;
	readonly version: string;
	/** NAS 중계로 들어온 연결은 PC 안(127.0.0.1)에서 온 것으로 보인다. 시험에서는 끌 수 있다. */
	readonly treatLoopbackAsRelayed: boolean;
	/** 휴대폰에서 PC 앙상블을 업데이트·다시 시작한다. 없으면 휴대폰 메뉴에 보이지 않는다. */
	readonly pc?: IMobilePcControl;
	/** 휴대폰에서 이 PC 를 끄기·절전·다시 켜기. 없으면 휴대폰 메뉴에 보이지 않는다. */
	readonly power?: IPcPowerControl;
	log(message: string): void;
	/** 휴대폰 원격 디버깅 터널의 PING·조용함·OPEN 답 시간. 시험에서 줄인다. */
	readonly adbTimings?: Partial<IAdbTunnelTimings>;
}

/** 휴대폰이 부탁하는 PC 앙상블 업데이트·다시 시작 (엔진의 PC 패치 서비스와 창). */
interface IMobilePcControl {
	getStatus(): Promise<IPcUpdateStatus>;
	/** NAS 에서 새 버전을 찾아 받아 둔다. */
	check(): Promise<IPcUpdateStatus>;
	/** 받아 둔 새 버전을 끄지 않고 지금 적용한다. */
	apply(): Promise<IPcUpdateStatus>;
	/** 앙상블을 다시 시작한다(받아 둔 새 버전도 이때 적용된다). 할 수 없으면 까닭을 던진다. */
	restart(): void;
}

/** PC 에 있는 휴대폰 앱(APK) 정보. 휴대폰은 versionCode 가 자기보다 크면 새 앱이 있다고 알리고, 받은 뒤 크기·SHA-256 을 맞춰 본다. */
interface IMobileAppInfo {
	readonly version: string;
	readonly versionCode: number;
	readonly size: number;
	readonly sha256: string;
}

interface IStoredDevice extends IMobileDevice {
	readonly tokenHash: string;
}

interface IStoredConfig {
	enabled: boolean;
	port: number;
	devices: IStoredDevice[];
	relay: { host: string; lanHost: string; port: number; secret: string; previousSecret?: string; enabled: boolean };
	/** 휴대폰 원격 디버깅(ADB 터널). */
	adb: { enabled: boolean; port: number };
}

interface IWaiter {
	readonly gen: number;
	readonly sessionId: string | undefined;
	readonly rev: number;
	readonly resolve: () => void;
}

interface IPendingApproval {
	readonly id: string;
	readonly device: string;
	readonly confirm: string;
	readonly until: number;
	readonly decide: (approve: boolean | undefined) => void;
}

const PAIRING_MS = 10 * 60 * 1000;
const APPROVAL_MS = 2 * 60 * 1000;
const WAIT_MS = 25 * 1000;
const HISTORY_LIMIT = 150;
/** 한 번에 내려주는 대화 항목의 최대 수. */
const HISTORY_MAX = 1000;
/** 찾은 글을 열 때 그 앞에 함께 내려주는 항목 수. */
const HISTORY_LEAD = 40;
/** 관리 화면에 함께 내려주는 최근 보고 수. */
const OVERVIEW_REPORTS = 30;
/** 일감의 보고 사건을 보고 흐름의 보고와 이을 때 찾아보는 보고 수 (앙상블이 남기는 최대). */
const TASK_REPORT_LOOKUP = 500;
const CLIP = 4000;

const MIME: Record<string, string> = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
	'.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.pdf': 'application/pdf',
	'.bmp': 'image/bmp', '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
	'.log': 'text/plain; charset=utf-8', '.htm': 'text/html; charset=utf-8',
	'.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
	'.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
};

/**
 * 휴대폰에 내려줄 대화의 범위 (start 부터 end 앞까지). 요청이 없으면 최근 것만.
 * around: 이 항목이 보이는 범위. start·end: 앞서 받은 범위를 넓힐 때. end 가 없으면 새 글을 따라 끝까지 준다.
 */
function historyRange(entries: readonly SessionEntry[], data: Record<string, unknown>): { start: number; end: number } {
	const total = entries.length;
	const limit = Math.min(Math.max(Number(data['limit']) || HISTORY_LIMIT, 20), HISTORY_MAX);
	const at = typeof data['around'] === 'string' ? entries.findIndex(entry => entry.id === data['around']) : -1;
	if (at >= 0) {
		const start = Math.max(0, at - HISTORY_LEAD);
		return { start, end: Math.min(total, start + limit) };
	}
	const index = (value: unknown, fallback: number) => typeof value === 'number' && Number.isInteger(value) ? Math.min(Math.max(value, 0), total) : fallback;
	const end = index(data['end'], total);
	const start = Math.min(index(data['start'], end - limit), end);
	return { start: Math.max(0, start, end - HISTORY_MAX), end };
}

/** 휴대폰에 보내는 보고. 원본 경로 대신 이 서버에서 받을 주소를 준다. */
function mobileReport(report: ISessionReport): object {
	const { files, ...rest } = report;
	return {
		...rest,
		files: files?.map((file, index) => ({
			name: file.name, kind: file.kind, size: file.size, mtime: file.mtime,
			url: `/remote/report-file?report=${encodeURIComponent(report.id)}&i=${index}&v=${file.size.toString(36)}-${file.mtime.toString(36)}`,
		})),
	};
}

/**
 * 휴대폰에 보내는 일감 사건. 작업 폴더(PC 경로)는 보내지 않고, 긴 근거는 줄인다.
 * 보고 사건의 근거는 보고 ID 라 근거로 보이지 않고, 보고 흐름에 남아 있는 보고면 reportId 로 그 보고 화면을 열게 한다.
 */
function mobileTaskEvent(event: ITaskEvent, reportId: string | undefined): object {
	const { worktree: _worktree, evidence, ...rest } = event;
	const shownEvidence = evidence && !taskReportId(event) ? clip(evidence) : undefined;
	return { ...rest, evidence: shownEvidence, reportId };
}

/**
 * 스냅숏(관리 화면)에 실을 PC 업데이트 상태: 패치 노트는 뺀다. 노트는 수십 줄이라 스냅숏이 바뀔 때마다 다시 받으면 쌓인다.
 * notesOmitted 를 붙여, 휴대폰이 앞서 메뉴(/api/pc-update)에서 받은 노트를 그대로 쓰게 한다.
 */
function withoutPatchNotes(status: IPcUpdateStatus | undefined): object | undefined {
	if (!status) {
		return undefined;
	}
	const { currentNotes: _current, ready, ...rest } = status;
	if (!ready) {
		return { ...rest, notesOmitted: true };
	}
	const { notes: _ready, ...readyRest } = ready;
	return { ...rest, ready: readyRest, notesOmitted: true };
}

/**
 * 휴대폰 일감 보드의 카드 하나. 담당 세션은 이름과 상태를 붙여 준다.
 * 이 일감에서 떠난 세션(지금 다른 일감을 하거나 일감이 없음)은 상태를 'left' 로 보낸다. 다른 일을 하느라 바빠도 이 일감의 "작업 중"으로 보이지 않게.
 */
function mobileTask(task: ITask, sessions: ReadonlyMap<string, ISessionHubSession>): object {
	const { sessionIds, lastEvent, ...rest } = task;
	return {
		...rest,
		lastEvent: lastEvent ? { kind: lastEvent.kind, summary: clip(lastEvent.summary), ts: lastEvent.ts, fromSessionId: lastEvent.fromSessionId, vcs: lastEvent.vcs } : undefined,
		// 일감을 두 번 눌러 옮겨 갈 세션 (PC 와 같은 기준).
		workSession: taskWorkSession(sessionIds, task.issueKey, sessions),
		sessions: sessionIds.map(id => sessions.get(id)).filter(session => !!session).map(session => ({
			id: session.id, name: session.name, state: session.issueKey === task.issueKey ? session.state : 'left',
			pendingQuestions: session.issueKey === task.issueKey ? session.pendingQuestions : 0,
		})),
	};
}

/**
 * 에이전트 답에 나온 PC 파일(영상·이미지·소리·문서, 링크로 집은 그 밖의 파일)의 절대 경로. 나온 순서대로 번호가 붙고,
 * 휴대폰은 경로 대신 그 번호로 받는다 (/remote/entry-file). 그 답에 적힌 파일만 내준다.
 */
function chatFilePaths(text: string): string[] {
	// UNC(\\서버) 를 stat 하면 SMB 로 로그인 정보가 새므로 드라이브 경로만 (위쪽 필터와 겹으로 막는다)
	return findFileMentions(text).filter(path => isAbsolute(path) && isAutoReadablePath(path, process.platform === 'win32') && !looksSecret(path)).slice(0, MAX_REPORT_FILES);
}

/** 선택지의 그림·영상이 휴대폰에서 열 수 있는 PC 파일이면 그 종류. 웹 주소나 없는 경로는 휴대폰에 보내지 않는다. */
function localMediaKind(reference: string | undefined): 'image' | 'video' | undefined {
	const kind = reference && isAbsolute(reference) && isAutoReadablePath(reference, process.platform === 'win32') ? reportFileKind(reference) : undefined;
	return kind === 'image' || kind === 'video' ? kind : undefined;
}

/**
 * 휴대폰에 보내는 질문. 선택지의 그림(imageUrl)과 영상(videoUrl)은 PC 경로 대신 이 서버에서 받을 주소를 준다.
 * 질문 항목은 바뀌지 않으므로 주소에 질문 ID 를 넣어 오래 캐시해도 된다.
 */
function mobileQuestion(sessionId: string, entry: IQuestionEntry): object {
	let next = 0; // questionImages 와 같은 차례로 센다. 앞 판은 선택지 차례였으므로 주소에 v=2 를 붙여, 휴대폰이 받아 둔 앞 판의 그림을 쓰지 않게 한다.
	const pictures = (images: readonly IQuestionImage[] | undefined) => images?.length ? images.map(image => {
		const index = next++;
		const kind = localMediaKind(image.src);
		const url = `/remote/question-image?session=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(entry.id)}&v=2&i=${index}`;
		return {
			name: image.name ?? (kind ? basename(image.src) : undefined),
			// 이름에는 확장자가 없을 수 있어(선택지의 설명 글) 움직이는 그림인지 주소로 알린다.
			imageUrl: kind === 'image' ? url + (/\.gif$/i.test(image.src) ? '&type=.gif' : '') : undefined,
			videoUrl: kind === 'video' ? url : undefined,
			size: image.size,
			link: /^https?:\/\//i.test(image.src) ? image.src : undefined,
		};
	}) : undefined;
	const items = questionItems(entry).map(item => ({
		id: item.id, title: withoutImageMarkdown(item.title), detail: clip(item.detail), multiple: item.multiple, before: item.before, images: pictures(item.images),
		options: item.options.map(option => {
			const images = pictures(optionImages(option));
			return { label: option.label, value: option.value, description: option.description, preview: clip(option.preview), imageUrl: images?.[0].imageUrl, images };
		}),
	}));
	return {
		id: entry.id, ts: entry.ts, type: entry.type, questionKind: entry.questionKind, title: entry.title, detail: clip(entry.detail), allowFreeText: entry.allowFreeText,
		options: entry.options.length ? items[0].options : [], items: entry.questionKind === 'question' ? items : undefined,
		attachable: true, context: entry.context && clip(withoutImageMarkdown(entry.context)), images: pictures(entry.images), picks: entry.picks?.map(pick => ({ ...pick, text: pick.text && withoutAnswerPaths(pick.text) })), answer: entry.answer && withoutAnswerPaths(entry.answer), answeredAt: entry.answeredAt,
	};
}

/** 휴대폰이 보낸 질문마다의 답. 모양이 틀리면 버린다 (맞는 선택지인지는 엔진이 본다). */
function phonePicks(value: unknown): IQuestionPick[] | undefined {
	return Array.isArray(value) ? value.slice(0, 20)
		.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof item.id === 'string')
		.map(item => ({
			id: String(item.id), values: (Array.isArray(item.values) ? item.values : []).filter((one): one is string => typeof one === 'string').slice(0, 100),
			text: typeof item.text === 'string' && item.text.trim() ? item.text : undefined,
			attachments: phoneAttachments(item.attachments),
		})) : undefined;
}

class RequestError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

/** 휴대폰 화면 파일로 내주는 이름. */
const WEB_FILE = /^[\w][\w.-]*$/;

/** 줄여 보내면 크게 작아지는 글 파일. */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt', '.md']);
/** 이보다 작은 JSON 은 그대로 보낸다. 줄이는 품이 아끼는 것보다 크다. */
const COMPRESS_MIN = 1024;

type ContentEncoding = 'br' | 'gzip';

/** 받는 쪽이 풀 수 있는 압축. br 을 먼저 쓴다(같은 글이 gzip 보다 15~20% 더 작다). */
export function acceptedEncoding(header: string | string[] | undefined): ContentEncoding | undefined {
	const accepted = new Set<string>();
	for (const part of String(header ?? '').split(',')) {
		const [name, ...params] = part.trim().toLowerCase().split(';');
		const quality = params.map(param => /^\s*q=([\d.]+)\s*$/.exec(param)).find(Boolean);
		if (name && !(quality && Number(quality[1]) === 0)) {
			accepted.add(name);
		}
	}
	return accepted.has('br') ? 'br' : accepted.has('gzip') ? 'gzip' : undefined;
}

/** 압축. 화면 파일은 한 번 줄여 두고 계속 쓰므로 세게, 그때그때 보내는 JSON 은 빠르게 줄인다. */
function compress(bytes: Buffer, encoding: ContentEncoding, strong: boolean): Buffer {
	return encoding === 'br'
		? zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: strong ? 10 : 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
		: zlib.gzipSync(bytes, { level: strong ? 9 : 5 });
}

/** 한 번 읽어 둔 화면 파일. 고쳐지면(크기·시각이 바뀌면) 다시 읽는다. */
interface IWebFile {
	readonly size: number;
	readonly mtimeMs: number;
	readonly raw: Buffer;
	readonly etag: string;
	readonly packed: Map<ContentEncoding, Buffer>;
}

/**
 * 휴대폰 화면의 약속 번호(api)·화면 번호(ui)·지문(hash). 앱은 이것을 NAS 화면 패치와 견주어 어느 화면을 쓸지 고른다.
 * 지문은 이름순으로 "이름\0파일해시\n" 을 이은 SHA-256 (mobile/scripts/patch-bundle.mjs 의 webHash, 앱의 Patch.java 와 같은 식).
 */
export function mobileWebInfo(webRoot: string): { api: number; ui: number; hash: string } {
	const names = fs.readdirSync(webRoot, { withFileTypes: true }).filter(entry => entry.isFile() && WEB_FILE.test(entry.name)).map(entry => entry.name).sort();
	let lines = '';
	let version: { api?: unknown; ui?: unknown } = {};
	for (const name of names) {
		const bytes = fs.readFileSync(join(webRoot, name));
		lines += `${name}\0${crypto.createHash('sha256').update(bytes).digest('hex')}\n`;
		if (name === 'version.json') {
			version = JSON.parse(bytes.toString('utf8'));
		}
	}
	return {
		api: typeof version.api === 'number' ? version.api : 0,
		ui: typeof version.ui === 'number' ? version.ui : 0,
		hash: crypto.createHash('sha256').update(lines, 'utf8').digest('hex'),
	};
}

function randomHex(bytes = 32): string {
	return crypto.randomBytes(bytes).toString('hex');
}

function hashToken(token: string): string {
	return crypto.createHash('sha256').update(token).digest('hex');
}

function isLoopback(address: string | undefined): boolean {
	return !!address && (address === '::1' || address.replace(/^::ffff:/, '').startsWith('127.'));
}

function clip(text: string | undefined): string | undefined {
	return text && text.length > CLIP ? `${text.slice(0, CLIP)}\n… (${text.length - CLIP}자 생략)` : text;
}

/**
 * 휴대폰이 보낸 첨부 (세션 대화·관리 화면 지시). 본문은 base64 이고, PC 경로는 받지 않는다.
 * 이름은 파일 이름만 남긴다 (저장할 때 엔진이 한 번 더 다듬는다).
 */
function phoneAttachments(value: unknown): ISessionAttachment[] {
	return (Array.isArray(value) ? value : []).slice(0, 8)
		.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof item.data === 'string' && !!item.data)
		.map(item => ({ name: basename(String(item.name ?? 'file')) || 'file', mimeType: String(item.mimeType ?? 'application/octet-stream'), data: String(item.data) }));
}

/** 기본 경로로 나가는 랜카드의 주소. 실제로 패킷을 보내지는 않는다. */
function localAddress(probeHost: string, probePort: number): Promise<string | undefined> {
	return new Promise(resolve => {
		const socket = dgram.createSocket('udp4');
		const done = (value: string | undefined) => {
			try {
				socket.close();
			} catch {
				// 이미 닫혔다.
			}
			resolve(value);
		};
		socket.once('error', () => done(undefined));
		socket.connect(probePort, probeHost, () => {
			const address = socket.address().address;
			done(address && address !== '0.0.0.0' && !address.startsWith('127.') ? address : undefined);
		});
	});
}

export class MobileConnectCore implements IMobileConnectService {

	private readonly teardown = new Teardown();

	private readonly statusSignal = this.teardown.hold(new Signal<IMobileConnectStatus>());
	readonly onStatus = this.statusSignal.listen;

	private readonly configPath: string;
	private config: IStoredConfig;
	private certificate: IMobileCertificate | undefined;
	private server: https.Server | undefined;
	private listening = false;
	private serverError: string | undefined;
	/** 포트를 열지 못했을 때 다시 열어 보는 타이머와 그 간격(초). 다른 프로그램이 포트를 놓으면 저절로 열린다. */
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private retryWait = 0;
	private addresses: IMobileAddress[] = [];

	private pairing: { code: string; until: number; misses: number; uri: string; viaRelay: boolean } | undefined;
	private approval: IPendingApproval | undefined;
	/** QR 페어링용 일회용 출입권. 집 밖의 휴대폰이 QR 을 스캔해 중계를 거쳐 페어링할 수 있게 한다. */
	private ticket: { id: string; until: number } | undefined;

	/** 이 엔진이 뜬 시각. 휴대폰은 이것이 바뀌면 PC 앙상블이 다시 떴다(다시 시작·새 버전 적용)고 안다. */
	private readonly started = Date.now();
	/**
	 * 관리 화면 번호. 엔진이 뜰 때마다 다른 수(뜬 시각)에서 시작한다.
	 * 1 부터 세면 다시 뜬 엔진이 휴대폰이 들고 있던 번호와 우연히 같아져, 휴대폰이 바뀐 것을 모르고 기다리기만 한다.
	 */
	private gen = this.started;
	private closedTimes?: { assignments: string; values: Promise<{ times: Map<string, number>; reviews: Map<string, readonly string[]> }> };
	/** APK 정보는 파일이 바뀔 때만 다시 읽는다(SHA-256 계산). */
	private appCache: { readonly key: string; readonly info: IMobileAppInfo | undefined } | undefined;
	private readonly revisions = new Map<string, number>();
	/** 요청마다 받는 쪽이 풀 수 있는 압축. */
	private readonly encodings = new WeakMap<http.ServerResponse, ContentEncoding>();
	/** 읽어 둔 휴대폰 화면 파일. */
	private readonly webFiles = new Map<string, IWebFile>();
	private readonly waiters = new Set<IWaiter>();
	private readonly relay: MobileRelayClient;
	private readonly adb: MobileAdbTunnel;

	constructor(private readonly options: IMobileConnectCoreOptions) {
		this.configPath = join(options.dataDir, 'remote.json');
		this.config = this.load();
		this.adb = new MobileAdbTunnel({ log: options.log, onChanged: () => this.changed(), timings: options.adbTimings });
		if (this.config.adb.enabled) {
			void this.adb.configure(true, this.config.adb.port);
		}
		this.relay = new MobileRelayClient({
			getSettings: () => this.relaySettings(),
			getLocalPort: () => this.listening ? this.config.port : undefined,
			getAllowed: () => {
				const ids = this.config.devices.map(device => device.id);
				const ticket = this.activeTicket();
				return ticket ? [...ids, ticket] : ids;
			},
			onRegistered: () => {
				delete this.config.relay.previousSecret;
				this.save();
			},
			onStateChanged: () => this.changed(),
			log: options.log,
		});
		this.teardown.add(options.hub.onSnapshot(() => {
			this.gen++;
			this.wake();
		}));
		this.teardown.add(options.hub.onReport(() => {
			this.gen++;
			this.wake();
		}));
		// AI일감 기록이 바뀌면 휴대폰의 일감 보드·흐름도 다시 받는다.
		this.teardown.add(options.hub.onTasks(() => {
			this.closedTimes = undefined;
			this.gen++;
			this.wake();
		}));
		// AI 별 남은 사용량·로그인이 바뀌면 휴대폰의 사용량 띠도 다시 받는다.
		// 이 알림은 세션 응답마다·10분 확인마다 값이 같아도 오므로, 휴대폰에 보이는 값(받은 때는 분 단위)이 바뀐 때만 올린다 (NAS 중계 데이터량)
		if (options.hub.onProviders) {
			let last = '';
			this.teardown.add(options.hub.onProviders(providers => {
				const signature = JSON.stringify(providers.map(provider => ({ ...mobileProvider(provider), at: provider.limits?.at ? Math.floor(provider.limits.at / 60000) : undefined })));
				if (signature === last) {
					return;
				}
				last = signature;
				this.gen++;
				this.wake();
			}));
		}
		this.teardown.add(options.hub.onEntry(event => {
			this.revisions.set(event.sessionId, (this.revisions.get(event.sessionId) ?? 0) + 1);
			this.wake();
		}));
		if (this.config.enabled) {
			this.start();
		}
	}

	// ---- 설정 ----

	private load(): IStoredConfig {
		let raw: Partial<IStoredConfig> = {};
		for (const path of [this.configPath, `${this.configPath}.bak`]) {
			try {
				const parsed = JSON.parse(fs.readFileSync(path, 'utf8'));
				if (parsed && typeof parsed === 'object') {
					raw = parsed;
					break;
				}
			} catch {
				// 없거나 깨졌다. 사본을 보거나 빈 설정으로 시작한다.
			}
		}
		const relay: Partial<IStoredConfig['relay']> = raw.relay && typeof raw.relay === 'object' ? raw.relay : {};
		const adb: Partial<IStoredConfig['adb']> = raw.adb && typeof raw.adb === 'object' ? raw.adb : {};
		return {
			enabled: raw.enabled === true,
			port: Number.isInteger(raw.port) && raw.port! > 0 && raw.port! < 65536 ? raw.port! : MOBILE_DEFAULT_PORT,
			devices: (Array.isArray(raw.devices) ? raw.devices : []).filter(device => device && typeof device.id === 'string' && typeof device.tokenHash === 'string'),
			relay: {
				host: typeof relay.host === 'string' ? relay.host : '',
				lanHost: typeof relay.lanHost === 'string' ? relay.lanHost : '',
				port: Number.isInteger(relay.port) && relay.port! > 0 && relay.port! < 65536 ? relay.port! : RELAY_DEFAULT_PORT,
				secret: typeof relay.secret === 'string' ? relay.secret : '',
				previousSecret: typeof relay.previousSecret === 'string' ? relay.previousSecret : undefined,
				enabled: relay.enabled === true,
			},
			adb: {
				enabled: adb.enabled === true,
				port: Number.isInteger(adb.port) && adb.port! >= 1024 && adb.port! < 65536 ? adb.port! : MOBILE_ADB_DEFAULT_PORT,
			},
		};
	}

	/** 설정을 저장한다. 디스크에 닿은 뒤 돌아오고, 온전한 사본(.bak)을 하나 더 둔다. 쓰는 도중 꺼져도 둘 중 하나는 온전하다. */
	private save(): void {
		try {
			fs.mkdirSync(this.options.dataDir, { recursive: true });
			const body = JSON.stringify(this.config, undefined, '\t');
			writeFileDurable(this.configPath, body, 0o600);
			writeFileDurable(`${this.configPath}.bak`, body, 0o600);
		} catch (error) {
			this.options.log(`모바일 연결 설정 저장 실패: ${error}`);
		}
	}

	/** NAS 중계 설정 (PC 패치 받기도 이 설정과 비밀키로 중계에 붙는다). */
	getRelaySettings(): IRelaySettings {
		return this.relaySettings();
	}

	/** NAS 중계 연결 상태. 연결됨이면 중계가 이 PC 를 안다(등록됨). PC 패치 받기는 그때만 중계에 붙는다. */
	getRelayState(): { readonly connected: boolean; readonly state: string; readonly error: string | undefined } {
		return { connected: this.relay.connected, state: this.relay.state, error: this.relay.error };
	}

	private relaySettings(): IRelaySettings {
		const relay = this.config.relay;
		return { host: relay.host, lanHost: relay.lanHost, port: relay.port, secret: relay.secret, previousSecret: relay.previousSecret, enabled: relay.enabled };
	}

	private changed(): void {
		this.statusSignal.send(this.status());
	}

	private activeTicket(): string | undefined {
		return this.ticket && Date.now() < this.ticket.until ? this.ticket.id : undefined;
	}

	private status(): IMobileConnectStatus {
		const now = Date.now();
		const relay = this.config.relay;
		return {
			enabled: this.config.enabled,
			running: this.listening,
			error: this.serverError,
			port: this.config.port,
			addresses: this.addresses,
			fingerprint: this.certificate?.fingerprint ?? '',
			computer: this.options.computerName,
			pairing: this.pairing && this.pairing.until > now
				? { code: this.pairing.code, seconds: Math.ceil((this.pairing.until - now) / 1000), uri: this.pairing.uri, viaRelay: this.pairing.viaRelay }
				: undefined,
			approval: this.approval && this.approval.until > now
				? { id: this.approval.id, device: this.approval.device, confirm: this.approval.confirm, seconds: Math.ceil((this.approval.until - now) / 1000) }
				: undefined,
			devices: this.config.devices.map(({ id, name, via, created, lastSeen }) => ({ id, name, via, created, lastSeen })),
			relay: {
				host: relay.host, lanHost: relay.lanHost, port: relay.port, enabled: relay.enabled, secret: relay.secret,
				state: this.relay.state, error: this.relay.error, wake: this.relay.wake,
			},
			adb: this.adb.status(this.config.adb.port),
		};
	}

	private async refreshAddresses(): Promise<void> {
		const result: IMobileAddress[] = [];
		const lan = await localAddress('8.8.8.8', 80);
		if (lan) {
			result.push({ kind: 'lan', host: lan });
		}
		// Tailscale 이 켜져 있으면 그 주소(100.x)도 알려 준다.
		const tailscale = await localAddress('100.100.100.100', 53);
		if (tailscale?.startsWith('100.') && tailscale !== lan) {
			result.push({ kind: 'tailscale', host: tailscale });
		}
		if (!result.length) {
			for (const list of Object.values(os.networkInterfaces())) {
				for (const item of list ?? []) {
					if (item.family === 'IPv4' && !item.internal) {
						result.push({ kind: 'lan', host: item.address });
					}
				}
			}
		}
		this.addresses = result;
	}

	// ---- PC 화면에서 부르는 기능 ----

	async getStatus(): Promise<IMobileConnectStatus> {
		await this.refreshAddresses();
		return this.status();
	}

	async setEnabled(enabled: boolean): Promise<IMobileConnectStatus> {
		this.config.enabled = enabled;
		this.save();
		this.retryWait = 0;
		if (enabled) {
			this.start();
		} else {
			this.stop();
		}
		return this.getStatus();
	}

	async setPort(port: number): Promise<IMobileConnectStatus> {
		if (!Number.isInteger(port) || port < 1024 || port > 65535) {
			throw new Error('포트는 1024~65535 사이의 숫자여야 합니다.');
		}
		if (port !== this.config.port && this.config.adb.enabled && port === this.config.adb.port) {
			throw new Error('휴대폰 원격 디버깅(ADB)과 같은 포트는 쓸 수 없습니다.');
		}
		if (port !== this.config.port) {
			this.config.port = port;
			this.save();
			this.retryWait = 0;
			if (this.config.enabled) {
				this.stop();
				this.start();
			}
		}
		return this.getStatus();
	}

	async beginPairing(): Promise<IMobileConnectStatus> {
		if (!this.config.enabled) {
			throw new Error('먼저 모바일 연결을 켜 주세요.');
		}
		if (!this.listening || !this.certificate) {
			throw new Error(this.serverError ?? '모바일 서버가 아직 열리지 않았습니다. 잠시 뒤 다시 시도하세요.');
		}
		await this.refreshAddresses();
		this.ticket = undefined; // 새 QR 을 만들면 옛 출입권은 버린다.
		const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
		const hosts = this.addresses.map(address => address.host).join(',');
		const name = this.options.computerName.replace(/[^A-Za-z0-9_-]/g, '');
		let uri = `ensemble://pair?v=1&a=${hosts}&p=${this.config.port}&c=${code}&f=${this.certificate.fingerprint}&n=${name}`;
		// NAS 중계에 연결돼 있으면 이 QR 전용 출입권(10분)을 넣어, 집 밖의 휴대폰도 중계를 거쳐 페어링하게 한다.
		const relay = this.relaySettings();
		let viaRelay = false;
		if (relayUsable(relay) && this.relay.connected) {
			const pc = relayId(relay.secret);
			const id = `pair-${randomHex(8)}`;
			this.ticket = { id, until: Date.now() + PAIRING_MS };
			uri += `&rh=${relay.host}&rp=${relay.port}&rc=${pc}&rt=${id}&rk=${deviceKey(relay.secret, pc, id)}`;
			viaRelay = true;
		}
		this.pairing = { code, until: Date.now() + PAIRING_MS, misses: 0, uri, viaRelay };
		this.changed();
		return this.status();
	}

	async cancelPairing(): Promise<IMobileConnectStatus> {
		this.pairing = undefined;
		this.ticket = undefined;
		this.approval?.decide(undefined);
		await this.settled();
		this.changed();
		return this.status();
	}

	async decidePairing(id: string, approve: boolean): Promise<IMobileConnectStatus> {
		if (!this.approval || this.approval.id !== id) {
			throw new Error('이미 끝났거나 없는 요청입니다.');
		}
		this.approval.decide(approve);
		await this.settled();
		return this.status();
	}

	/** 승인을 기다리던 페어링이 결정을 받아 마무리할 때까지 한 박자 기다린다. 그래야 돌려주는 상태에 결과가 담긴다. */
	private settled(): Promise<void> {
		return new Promise(resolve => setImmediate(resolve));
	}

	async revokeDevice(id: string): Promise<IMobileConnectStatus> {
		this.config.devices = this.config.devices.filter(device => device.id !== id);
		this.save();
		// 연결을 끊은 기기가 열어 둔 원격 디버깅 터널도 닫는다.
		this.adb.closeStreams(id);
		this.changed();
		return this.status();
	}

	async configureRelay(options: IMobileRelayOptions): Promise<IMobileConnectStatus> {
		const relay = this.config.relay;
		const hostOf = (value: string, label: string) => {
			const host = value.trim();
			if (host.length > 253 || /[/\s:]/.test(host)) {
				throw new Error(`${label}는 도메인이나 IP만 쓰세요.`);
			}
			return host;
		};
		if (options.host !== undefined) {
			relay.host = hostOf(options.host, 'NAS 외부 주소');
		}
		if (options.lanHost !== undefined) {
			relay.lanHost = hostOf(options.lanHost, 'NAS 내부 주소');
		}
		if (options.port !== undefined) {
			if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
				throw new Error('포트는 1~65535입니다.');
			}
			relay.port = options.port;
		}
		if (options.newSecret || relay.secret.length < 32) {
			// 바꾸기 전 비밀키를 잠시 남겨, 새로 등록할 때 옛 등록을 지우는 서명에 쓴다.
			if (!relay.previousSecret && relay.secret.length >= 32) {
				relay.previousSecret = relay.secret;
			}
			relay.secret = randomHex(32);
		}
		if (options.enabled !== undefined) {
			relay.enabled = options.enabled;
		}
		this.save();
		if (options.enabled || options.newSecret) {
			this.relay.arm();
		}
		this.relay.restart();
		this.changed();
		return this.getStatus();
	}

	async configureAdb(options: IMobileAdbOptions): Promise<IMobileConnectStatus> {
		if (typeof options?.enabled !== 'boolean') {
			throw new Error('켜기·끄기 값이 없습니다.');
		}
		const port = options.port ?? this.config.adb.port;
		if (!Number.isInteger(port) || port < 1024 || port > 65535) {
			throw new Error('포트는 1024~65535 사이의 숫자여야 합니다.');
		}
		if (options.enabled && port === this.config.port) {
			throw new Error('휴대폰 연결과 같은 포트는 쓸 수 없습니다.');
		}
		this.config.adb = { enabled: options.enabled, port };
		this.save();
		await this.adb.configure(options.enabled, port);
		return this.getStatus();
	}

	/** 휴대폰이 원격 디버깅 터널을 연다 (GET /remote/adb, Upgrade: ensemble-adb). 규약은 mobileAdbTunnel.ts 에 있다. */
	private upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void {
		const refuse = (status: string, body = '') => {
			// 응답이 휴대폰에 다 간 뒤 닫는다 (TLS·중계에서 바로 끊으면 401·403 off 대신 끊김만 보인다). 늦어지면 끊는다.
			socket.once('finish', () => socket.destroy());
			setTimeout(() => socket.destroy(), 5000).unref?.();
			socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n${body ? `Content-Length: ${Buffer.byteLength(body)}\r\n` : ''}\r\n${body}`);
		};
		socket.on('error', () => socket.destroy());
		let path = '';
		try {
			path = new URL(request.url ?? '/', 'https://ensemble.local').pathname;
		} catch {
			// 주소가 깨졌다. 아래에서 400 으로 돌려보낸다.
		}
		if (request.method !== 'GET' || path !== '/remote/adb' || String(request.headers.upgrade ?? '').toLowerCase() !== 'ensemble-adb') {
			return refuse('400 Bad Request');
		}
		// 다른 사이트가 휴대폰 브라우저를 통해 몰래 열지 못하게 전용 헤더를 요구한다.
		if (request.headers['x-ensemble'] !== '1') {
			return refuse('400 Bad Request');
		}
		const device = this.deviceFor(this.tokenOf(request));
		if (!device) {
			return refuse('401 Unauthorized');
		}
		if (!this.adb.isEnabled) {
			return refuse('403 Forbidden', 'off');
		}
		socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: ensemble-adb\r\nConnection: Upgrade\r\n\r\n');
		this.adb.attach(socket, device.id, device.name, head);
	}

	// ---- 서버 ----

	private start(): void {
		this.stop();
		try {
			this.certificate = loadOrCreateCertificate(this.options.dataDir);
		} catch (error) {
			this.serverError = `인증서를 만들지 못했습니다: ${(error as Error).message}`;
			this.changed();
			return;
		}
		const port = this.config.port;
		const server = https.createServer({ cert: this.certificate.cert, key: this.certificate.key }, (request, response) => {
			const encoding = acceptedEncoding(request.headers['accept-encoding']);
			if (encoding) {
				this.encodings.set(response, encoding);
			}
			this.respond(request, response).catch(error => {
				const status = error instanceof RequestError ? error.status : 400;
				this.sendJson(response, status, { error: (error as Error).message || '요청 실패' });
			});
		});
		server.keepAliveTimeout = 60_000;
		server.on('error', error => {
			if (this.server === server) {
				this.listening = false;
				// 다른 프로그램(옛 앙상블 등)이 포트를 놓으면 열리도록, 간격을 늘려 가며(5초→1분) 다시 열어 본다.
				this.retryWait = Math.min(this.retryWait ? this.retryWait * 2 : 5, 60);
				const reason = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? '이미 다른 프로그램이 쓰고 있습니다' : error.message;
				this.serverError = `${port}번 포트를 열지 못했습니다: ${reason}. ${this.retryWait}초 뒤 다시 엽니다.`;
				clearTimeout(this.retryTimer);
				this.retryTimer = setTimeout(() => {
					this.retryTimer = undefined;
					if (this.config.enabled && this.server === server) {
						this.start();
					}
				}, this.retryWait * 1000);
				this.retryTimer.unref?.();
				// 중계도 꺼짐이 아니라 서버가 열리기를 기다리는 상태로 둔다.
				this.relay.restart();
				this.changed();
			}
		});
		server.on('tlsClientError', () => { /* 지문이 다른 접속 시도 등. 무시한다. */ });
		server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => this.upgrade(request, socket, head));
		server.listen(port, '0.0.0.0', () => {
			if (this.server === server) {
				this.listening = true;
				this.serverError = undefined;
				this.retryWait = 0;
				void this.refreshAddresses().then(() => this.changed());
				this.relay.restart();
			}
		});
		this.server = server;
		this.serverError = undefined;
	}

	private stop(): void {
		clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		this.relay.stop();
		const server = this.server;
		this.server = undefined;
		this.listening = false;
		this.serverError = undefined;
		this.pairing = undefined;
		this.ticket = undefined;
		this.approval?.decide(undefined);
		// 업그레이드한 터널은 서버가 세는 연결에서 빠지므로 따로 닫는다. adb 가 붙을 로컬 포트는 원격 디버깅 설정을 따른다.
		this.adb.closeStreams();
		if (server) {
			server.close();
			server.closeAllConnections();
		}
		this.wake(true);
	}

	private sendJson(response: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
		if (response.headersSent) {
			response.end();
			return;
		}
		const text = Buffer.from(JSON.stringify(body ?? null), 'utf8');
		// 대화 기록·관리 화면 자료처럼 큰 것은 줄여 보낸다. NAS 중계를 거치는 휴대폰에서 받는 시간이 크게 준다.
		const encoding = text.length >= COMPRESS_MIN ? this.encodings.get(response) : undefined;
		const payload = encoding ? compress(text, encoding, false) : text;
		response.writeHead(status, {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
			'Content-Length': String(payload.length),
			...(encoding ? { 'Content-Encoding': encoding, 'Vary': 'Accept-Encoding' } : {}),
			...headers,
		});
		response.end(payload);
	}

	private readBody(request: http.IncomingMessage, limit: number): Promise<Record<string, unknown>> {
		return new Promise((resolve, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			request.on('data', (chunk: Buffer) => {
				size += chunk.length;
				if (size > limit) {
					reject(new RequestError(413, '요청이 너무 큽니다.'));
					request.destroy();
					return;
				}
				chunks.push(chunk);
			});
			request.on('error', () => reject(new RequestError(400, '요청을 읽지 못했습니다.')));
			request.on('end', () => {
				if (!size) {
					return resolve({});
				}
				try {
					const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
					resolve(value && typeof value === 'object' ? value : {});
				} catch {
					reject(new RequestError(400, '요청 형식이 올바르지 않습니다.'));
				}
			});
		});
	}

	private tokenOf(request: http.IncomingMessage): string {
		const authorization = request.headers.authorization;
		if (authorization?.startsWith('Bearer ')) {
			return authorization.slice(7).trim();
		}
		for (const part of (request.headers.cookie ?? '').split(';')) {
			const trimmed = part.trim();
			if (trimmed.startsWith('ens=')) {
				return trimmed.slice(4);
			}
		}
		return '';
	}

	private deviceFor(token: string): IStoredDevice | undefined {
		if (token.length < 32) {
			return undefined;
		}
		const wanted = Buffer.from(hashToken(token), 'hex');
		const index = this.config.devices.findIndex(device => {
			const have = Buffer.from(device.tokenHash, 'hex');
			return have.length === wanted.length && crypto.timingSafeEqual(have, wanted);
		});
		if (index < 0) {
			return undefined;
		}
		const device = this.config.devices[index];
		if (Date.now() - device.lastSeen >= 5 * 60 * 1000) {
			this.config.devices[index] = { ...device, lastSeen: Date.now() };
			this.save();
		}
		return device;
	}

	private async respond(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		const url = new URL(request.url ?? '/', 'https://ensemble.local');
		const path = url.pathname;
		const get = request.method === 'GET';
		if (get && (path === '/' || path === '/m' || path.startsWith('/m/') || path.startsWith('/assets/'))) {
			return this.staticFile(request, response, path);
		}
		if (path === '/remote/hello') {
			// 휴대폰 앱은 이 값으로 NAS 에서 받은 화면 패치를 쓸지 PC 화면을 쓸지 고른다.
			let web: { api: number; ui: number; hash: string } | undefined;
			try {
				web = mobileWebInfo(this.options.webRoot);
			} catch {
				// 화면 정보를 못 읽으면 앱은 PC 화면을 쓴다.
			}
			// 페어링한 휴대폰에는 PC 에 있는 새 휴대폰 앱(APK)도 알린다.
			const mobileApp = this.deviceFor(this.tokenOf(request)) ? this.mobileApp() : undefined;
			return this.sendJson(response, 200, { app: 'ensemble', version: this.options.version, mobileApi: web?.api, mobileUi: web?.ui, mobileHash: web?.hash, mobileApp });
		}
		// 다른 사이트가 휴대폰 브라우저를 통해 몰래 요청하지 못하게 POST 에는 전용 헤더를 요구한다.
		if (!get && request.headers['x-ensemble'] !== '1') {
			throw new RequestError(403, 'Forbidden');
		}
		// NAS 중계로 들어온 연결은 PC 안(127.0.0.1)에서 온 것으로 보인다. 페어링은 같은 Wi-Fi·Tailscale 에서만 받는다.
		// 단, QR 출입권이 살아 있는 동안(QR 을 본 휴대폰만 중계를 통과할 수 있음)은 중계로도 페어링을 받는다.
		const relayed = this.options.treatLoopbackAsRelayed && isLoopback(request.socket.remoteAddress);
		if (path === '/remote/pair' && !get) {
			if (relayed && !this.activeTicket()) {
				throw new RequestError(403, '페어링은 같은 Wi-Fi에서 하거나, PC에서 새 QR을 만들어 스캔하세요.');
			}
			const result = await this.pair(await this.readBody(request, 10_000), relayed);
			return this.sendJson(response, 200, result, { 'Set-Cookie': `ens=${result.token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000` });
		}
		const device = this.deviceFor(this.tokenOf(request));
		if (!device) {
			throw new RequestError(401, '이 기기는 연결이 해제됐거나 페어링되지 않았습니다. 앱에서 다시 페어링하세요.');
		}
		if (get && path === '/remote/file') {
			return this.attachmentFile(request, response, url);
		}
		if (get && path === '/remote/report-file') {
			return this.reportFile(request, response, url);
		}
		if (get && path === '/remote/question-image') {
			return this.questionImage(request, response, url);
		}
		if (get && path === '/remote/entry-file') {
			return this.entryFile(request, response, url);
		}
		if (get && path === '/remote/app.apk') {
			const info = this.mobileApp();
			if (!info || !this.options.mobileApk) {
				throw new RequestError(404, '이 PC 에는 휴대폰 앱 파일이 없습니다.');
			}
			return this.sendFile(response, this.options.mobileApk, { 'Content-Type': 'application/vnd.android.package-archive', 'Cache-Control': 'no-store' });
		}
		if (get) {
			throw new RequestError(404, 'Not found');
		}
		const body = await this.readBody(request, path === '/remote/api' ? 13_000_000 : 100_000);
		switch (path) {
			case '/remote/ping':
				return this.sendJson(response, 200, { ok: true, gen: this.gen });
			case '/remote/sessions':
				return this.sendJson(response, 200, { sessions: await this.notifySessions(), mobileApp: this.mobileApp() });
			// 휴대폰 앱 새 버전 배포는 이 PC 가 맡지 않는다. 앱은 NAS 중계에서 직접 받는다.
			case '/remote/app-update':
				return this.sendJson(response, 200, { pcVersion: '' });
			// NAS 중계 접속 정보(이 기기 전용 키). 같은 Wi-Fi 로 붙었을 때 휴대폰이 받아 저장해 두고 밖에서 쓴다.
			case '/remote/relay':
				return this.sendJson(response, 200, this.phoneInfo(device.id) ?? {});
			case '/remote/state':
				return this.sendJson(response, 200, { gen: this.gen });
			case '/remote/wait':
				await this.wait(Number(body['gen']) || 0, typeof body['session'] === 'string' ? body['session'] : undefined, Number(body['rev']) || 0, response);
				return this.sendJson(response, 200, { gen: this.gen, rev: typeof body['session'] === 'string' ? this.revisions.get(body['session']) ?? 0 : undefined });
			case '/remote/api':
				return this.sendJson(response, 200, await this.api(String(body['url'] ?? ''), (body['data'] ?? {}) as Record<string, unknown>));
		}
		throw new RequestError(404, 'Not found');
	}

	/** 휴대폰에 알려 줄 중계 접속 정보. 그 기기 전용 키만 준다 (중계 비밀키는 주지 않음). */
	private phoneInfo(deviceId: string): object | undefined {
		const relay = this.relaySettings();
		if (!relayUsable(relay) || !deviceId) {
			return undefined;
		}
		const pc = relayId(relay.secret);
		return { host: relay.host, lanHost: relay.lanHost, port: relay.port, pc, device: deviceId, key: deviceKey(relay.secret, pc, deviceId) };
	}

	private async pair(body: Record<string, unknown>, relayed: boolean): Promise<{ token: string; deviceId: string; computer: string; relay: object | null }> {
		const pairing = this.pairing && this.pairing.until > Date.now() ? this.pairing : undefined;
		if (!pairing) {
			throw new Error('페어링 코드가 없거나 만료됐습니다. PC의 모바일 연결 화면에서 새 코드를 만드세요.');
		}
		const given = Buffer.from(String(body['code'] ?? '').trim().padEnd(6).slice(0, 6));
		if (!crypto.timingSafeEqual(given, Buffer.from(pairing.code))) {
			pairing.misses++;
			if (pairing.misses >= 5) {
				this.pairing = undefined;
				this.ticket = undefined;
				this.changed();
				throw new Error('코드가 여러 번 틀려 페어링을 취소했습니다. PC에서 새 코드를 만드세요.');
			}
			throw new Error('페어링 코드가 맞지 않습니다.');
		}
		this.pairing = undefined;
		this.ticket = undefined;
		const name = String(body['device'] ?? '휴대폰').slice(0, 60) || '휴대폰';
		// 중계로 들어온 페어링: 코드가 맞아도 PC 화면에서 허용해야 토큰을 준다 (2분 기다림).
		if (relayed) {
			// 휴대폰 화면에 뜬 4자리 확인 번호. PC 승인 창에도 보여, 이름을 흉내 낸 다른 기기를 구분하게 한다.
			const confirm = String(body['confirm'] ?? '').replace(/\D/g, '').slice(0, 4);
			if (confirm.length !== 4) {
				this.changed();
				throw new Error('앱을 최신 버전으로 업데이트한 뒤 다시 스캔하세요.');
			}
			this.approval?.decide(undefined);
			const decision = await new Promise<boolean | undefined | 'timeout'>(resolve => {
				const timer = setTimeout(() => resolve('timeout'), APPROVAL_MS);
				this.approval = {
					id: randomHex(8), device: name, confirm, until: Date.now() + APPROVAL_MS,
					decide: value => {
						clearTimeout(timer);
						resolve(value);
					},
				};
				this.options.log(`NAS 중계로 새 기기 페어링 요청: ${name}`);
				this.changed();
			});
			this.approval = undefined;
			this.changed();
			if (decision === 'timeout') {
				throw new Error('PC에서 2분 안에 허용하지 않아 취소했습니다. PC에서 새 QR을 만들어 다시 하세요.');
			}
			if (decision === undefined) {
				throw new Error('페어링이 취소됐습니다.');
			}
			if (!decision) {
				throw new Error('PC에서 연결을 거부했습니다.');
			}
		}
		const token = randomHex(32);
		const id = crypto.randomUUID();
		this.config.devices.push({ id, name, via: relayed ? 'relay' : 'lan', tokenHash: hashToken(token), created: Date.now(), lastSeen: Date.now() });
		this.save();
		this.changed();
		return { token, deviceId: id, computer: this.options.computerName, relay: this.phoneInfo(id) ?? null };
	}

	// ---- 변화 기다리기 ----

	private wake(all = false): void {
		for (const waiter of [...this.waiters]) {
			if (all || waiter.gen !== this.gen || (waiter.sessionId !== undefined && (this.revisions.get(waiter.sessionId) ?? 0) !== waiter.rev)) {
				waiter.resolve();
			}
		}
	}

	/** 세션 목록(gen)이나 보고 있는 세션의 대화(rev)가 바뀔 때까지, 길어도 25초까지 기다린다. */
	private wait(gen: number, sessionId: string | undefined, rev: number, response: http.ServerResponse): Promise<void> {
		if (gen !== this.gen || (sessionId !== undefined && (this.revisions.get(sessionId) ?? 0) !== rev)) {
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const done = () => {
				clearTimeout(timer);
				this.waiters.delete(waiter);
				resolve();
			};
			const waiter: IWaiter = { gen, sessionId, rev, resolve: done };
			const timer = setTimeout(done, WAIT_MS);
			this.waiters.add(waiter);
			response.on('close', done);
		});
	}

	// ---- 휴대폰용 자료 ----

	/** PC 에 있는 휴대폰 앱 정보. 파일이나 정보 파일이 없거나, 정보 파일의 크기가 APK 와 다르면(만드는 중) 없다고 본다. */
	mobileApp(): IMobileAppInfo | undefined {
		const apk = this.options.mobileApk;
		if (!apk) {
			return undefined;
		}
		let stat: fs.Stats;
		let side: fs.Stats;
		try {
			stat = fs.statSync(apk);
			side = fs.statSync(`${apk}.json`);
		} catch {
			return undefined;
		}
		const key = `${stat.size}:${stat.mtimeMs}:${side.size}:${side.mtimeMs}`;
		if (this.appCache?.key === key) {
			return this.appCache.info;
		}
		let info: IMobileAppInfo | undefined;
		try {
			const meta = JSON.parse(fs.readFileSync(`${apk}.json`, 'utf8')) as { version?: unknown; versionCode?: unknown; size?: unknown };
			const version = String(meta.version ?? '');
			const versionCode = Number(meta.versionCode);
			if (stat.isFile() && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(version) && Number.isInteger(versionCode) && versionCode > 0 && meta.size === stat.size) {
				info = { version, versionCode, size: stat.size, sha256: crypto.createHash('sha256').update(fs.readFileSync(apk)).digest('hex') };
			}
		} catch {
			info = undefined;
		}
		this.appCache = { key, info };
		return info;
	}

	/**
	 * 휴대폰 앱의 작업 알림이 비교하는 목록. 작업 중 → 대기는 "작업 완료", 대기 0 → 1 이상은 "답 필요", 오류가 되면 "오류"로 알린다.
	 * 관리창과 같은 규칙이다: 도우미·리뷰어가 마친 차례와 담당 세션의 중간 차례는 완료가 아니므로 "작업 완료"로 울리지 않게 한다.
	 */
	private async notifySessions(): Promise<object[]> {
		const snapshot = await this.options.hub.getSnapshot();
		return snapshot.sessions.filter(session => !session.hidden).map(session => ({
			id: session.id,
			name: session.name,
			// 도우미·리뷰어는 사용자가 그 대화에 직접 시킨 차례만 알린다.
			status: (session.helperOf || session.reviewer) && !session.askedByUser ? 'idle' : session.state === 'busy' || session.work?.reportQuiet ? 'working' : 'idle',
			pending: session.pendingQuestions,
			// 옛 휴대폰 앱은 이 값을 모른다(무시한다). status 는 옛 앱과 같게 둔다.
			// 거듭 불러도 일감을 끝내지 못하고 멈춘 것도 문제로 알린다. 한도로 멈춘 것은 알아서 이어 하므로 뺀다.
			error: session.state === 'error' || (!!session.stalled && !session.limitResumeAt),
			last: session.state !== 'busy' && (session.work?.report || session.lastActivity) ? { role: 'assistant', text: session.work?.report || session.lastActivity } : undefined,
		}));
	}

	private async mobileEntry(sessionId: string, entry: SessionEntry): Promise<object> {
		if (entry.type === 'tool') {
			return { ...entry, input: clip(entry.input), output: clip(entry.output) };
		}
		if (entry.type === 'question') {
			return mobileQuestion(sessionId, entry);
		}
		if (entry.type === 'assistant' && entry.text.includes('![')) {
			// 그림 선택지 같은 이미지 표기에는 PC 경로가 들어 있다. 그림은 질문 카드에서 보이므로 글에서는 이름만 남긴다.
			return { ...entry, text: withoutImageMarkdown(entry.text) };
		}
		if (entry.type === 'user') {
			// 질문에 한 답은 사용자 글로도 남는다. 거기에 적힌 첨부 경로도 이름만 보낸다.
			entry = { ...entry, text: withoutAnswerPaths(entry.text) };
		}
		if (entry.type === 'user' && entry.attachments?.length) {
			// 휴대폰에는 PC 의 파일 경로를 보내지 않는다. 이 세션의 첨부 폴더에 있는 파일만 받을 주소를 준다.
			const dir = await this.attachmentDirectory(sessionId);
			return {
				...entry,
				attachments: await Promise.all(entry.attachments.map(async attachment => {
					const file = attachment.path && await this.checkedAttachment(dir, attachment.path);
					// 앞 판은 보호 머리글 없이 한 시간 저장하게 했다. 브라우저가 받아 둔 그 응답을 쓰지 않게 주소에 v=2 를 붙인다.
					return { name: attachment.name, mimeType: attachment.mimeType, url: file ? `/remote/file?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(basename(file))}&v=2` : undefined };
				})),
			};
		}
		return entry;
	}

	/** 에이전트 답에 나온 PC 파일을 휴대폰에서 보고 틀 수 있게 받을 주소를 붙인다. 없는 파일은 뺀다. */
	private async mobileEntryWithFiles(sessionId: string, entry: SessionEntry): Promise<object> {
		const base = await this.mobileEntry(sessionId, entry);
		if (entry.type !== 'assistant' || entry.streaming || !entry.text) {
			return base;
		}
		const paths = chatFilePaths(entry.text);
		if (!paths.length) {
			return base;
		}
		const files = (await Promise.all(paths.map(async (path, index) => {
			const stat = await fs.promises.stat(path).catch(() => undefined);
			if (!stat?.isFile()) {
				return undefined;
			}
			const mtime = Math.round(stat.mtimeMs);
			return {
				name: basename(path), kind: attachedFileKind(path), size: stat.size, mtime,
				url: `/remote/entry-file?session=${encodeURIComponent(sessionId)}&entry=${encodeURIComponent(entry.id)}&i=${index}&v=${mtime.toString(36)}`,
			};
		}))).filter(file => !!file);
		return files.length ? { ...base, files } : base;
	}

	/** 휴대폰에 보낼 세션 요약. 작업 폴더 같은 PC 경로는 보내지 않는다. */
	private mobileSession(session: ISessionHubSession, names: ReadonlyMap<string, string>, lastClosedAt?: number, reviewing?: boolean, reviewLocked?: boolean): object {
		return {
			lastClosedAt, reviewing, reviewLocked,
			id: session.id, kind: session.kind, name: session.name, order: session.order, state: session.state, createdAt: session.createdAt,
			pendingQuestions: session.pendingQuestions, lastActivity: session.lastActivity, lastActivityAt: session.lastActivityAt,
			issueKey: session.issueKey, errorMessage: session.errorMessage, turnStartedAt: session.turnStartedAt,
			model: session.model, modelInUse: session.modelInUse, effort: session.effort, permissionMode: session.permissionMode, autoCompact: session.autoCompact,
			pendingSettings: session.pendingSettings, contextWindow: session.usage?.contextWindow,
			contextPercent: session.usage?.contextTokens && session.usage.contextWindow ? Math.round(session.usage.contextTokens / session.usage.contextWindow * 100) : undefined,
			work: describeWork(session.work),
			keepAwake: session.keepAwake, baseName: session.baseName, origin: session.origin,
			helperOf: session.helperOf, helperOfName: session.helperOf ? names?.get(session.helperOf) : undefined, helperTask: session.helperTask,
			stalled: session.stalled, throttled: session.throttled, limitResumeAt: session.limitResumeAt,
			// 리뷰어로 지정한 세션: 카드의 리뷰어 표시와 늘 깨어 있기 토글(바꿀 수 없음)에 쓴다.
			reviewer: session.reviewer ? { role: session.reviewer.role, scope: session.reviewer.scope } : undefined,
		};
	}

	/** AI 별 남은 사용량 (휴대폰에 보이는 값만). 못 읽으면 undefined. */
	private async mobileProviders(): Promise<IMobileProvider[] | undefined> {
		const hub = this.options.hub;
		return hub.getProviders ? hub.getProviders().then(list => list.map(mobileProvider)).catch(() => undefined) : undefined;
	}

	/** 일감이나 배정이 바뀌었을 때만 참여한 모든 일감의 종료 시각을 다시 모은다. */
	private boardClosedTimes(sessions: readonly ISessionHubSession[]) {
		const assignments = JSON.stringify(sessions.map(s => [s.id, s.issueKey]));
		if (this.closedTimes?.assignments === assignments) return this.closedTimes.values;
		const values = this.options.hub.getTasks().then(tasks => {
			const times = new Map<string, number>();
			const reviews = new Map<string, readonly string[]>();
			for (const task of tasks) {
				if (task.status === 'review') reviews.set(task.issueKey, task.sessionIds);
				if (task.closedAt === undefined) continue;
				for (const id of task.sessionIds) times.set(id, Math.max(times.get(id) ?? 0, task.closedAt));
			}
			return { times, reviews };
		}).catch(() => {
			if (this.closedTimes?.values === values) this.closedTimes = undefined;
			return { times: new Map<string, number>(), reviews: new Map<string, readonly string[]>() };
		});
		this.closedTimes = { assignments, values };
		return values;
	}

	/** 피드백할 보고의 파일을 글머리에 적는다. 휴대폰에는 경로를 노출하지 않고 보고에 기록된 원본만 지정한다. */
	private async reportFileLead(value: unknown): Promise<string> {
		if (value === undefined) { return ''; }
		const ref = value as { id?: string; index?: number; name?: string } | null;
		const index = ref?.index;
		const report = typeof ref?.id === 'string' && /^[\w-]{1,80}$/.test(ref.id) ? await this.options.hub.getReport(ref.id) : undefined;
		const file = report && (report.kind === 'done' || report.kind === 'progress' || report.kind === 'answer' || report.kind === 'failed') && typeof index === 'number' && Number.isInteger(index) && index >= 0 ? report.files?.[index] : undefined;
		if (!file || file.name !== ref?.name) { throw new RequestError(400, '보고서의 첨부 파일을 다시 선택하세요.'); }
		return '피드백 대상 원본\n' + file.path + '\n\n';
	}

	/** 관리 화면 한 장에 필요한 것: 일감 카드(안에 일하는 세션들), 답을 기다리는 질문, 최근 보고, AI 별 사용량. */
	private async overview(): Promise<object> {
		const hub = this.options.hub;
		// 번호는 자료를 모으기 전에 읽는다. 모으는 사이에 바뀌면 휴대폰이 옛 번호를 들고 바로 다시 받는다.
		const gen = this.gen;
		const [snapshot, questions, reports, tasks] = await Promise.all([hub.getSnapshot(), hub.getPendingQuestions(), hub.getReports(OVERVIEW_REPORTS), hub.getTasks()]);
		const sessions = snapshot.sessions.filter(session => !session.hidden);
		const closed = await this.boardClosedTimes(sessions);
		const byId = new Map(sessions.map(s => [s.id, s]));
		const owners = new Map([...closed.reviews].map(([key, ids]) => [key, taskWorkSession(ids, key, byId)?.id]));
		const names = new Map(snapshot.sessions.map(session => [session.id, session.name]));
		const reported = new Set<string | undefined>(tasks.filter(({ lastEvent }) => lastEvent?.kind === 'report' && lastEvent.actor !== 'system').map(task => task.issueKey));
		return {
			computer: this.options.computerName,
			version: this.options.version,
			// 받아 둔 PC 새 버전 (휴대폰이 알림 막대로 알리고 메뉴에서 적용·다시 시작한다). 패치 노트는 메뉴(/api/pc-update)에서만 싣는다.
			pc: withoutPatchNotes(await this.pcStatus()),
			// AI 별 남은 사용량 (관리 화면 머리의 사용량 띠·메뉴). 휴대폰 화면은 이 overview 로 관리 화면을 그린다. 못 읽으면 빼고 보낸다
			providers: await this.mobileProviders(),
			started: this.started,
			gen,
			// 세션 그룹은 없앴다. 새 화면을 받기 전의 휴대폰 화면(94 이하)이 이 목록을 읽으므로 빈 채로 보낸다.
			groups: [],
			idleCleanupMs: snapshot.idleCleanupMs,
			// 꺼진 기능. 휴대폰이 그 단추와 구역을 숨긴다.
			modulesOff: snapshot.modules?.filter(item => !item.on).map(item => item.id),
			// 모델 목록이 바뀌면 휴대폰이 받아 둔 선택지를 새로 받는다.
			modelKeys: snapshot.modelKeys,
			// 위 상태 줄(PC 의 맨 위 상태 띠와 같다): 띄워 둔 에이전트 프로세스 수, 세션 버스. 버스 오류 글에는 PC 경로가 들 수 있어 있고 없음만 보낸다.
			live: snapshot.liveProcesses,
			maxLive: snapshot.maxLiveProcesses,
			bus: { running: snapshot.bus.running, error: !!snapshot.bus.error },
			// 이 PC 가 리소스 사용량을 알려 줄 수 있는지. 값은 보이는 동안만 /api/resources 로 묻는다.
			resources: !!hub.getResources && !!snapshot.modules?.some(item => item.id === 'resources' && item.on),
			// 관리 화면의 일감 카드 (PC 관리창과 같은 규칙). 폴더는 이름만 싣는다.
			// reported: 그 일감의 마지막 소식이 세션의 보고다 (지난 실패를 다시 보이지 않게 가른다).
			board: taskBoard(tasks, sessions).map(card => ({ ...card, folder: card.folder ? basename(card.folder) : undefined, reported: reported.has(card.issueKey) || undefined })),
			sessions: sessions.map(session => {
				const key = session.issueKey;
				const review = !!key && owners.has(key);
				const allowed = review && owners.get(key) === session.id && !session.reviewer && !session.helperOf && session.origin !== 'helper';
				return this.mobileSession(session, names, closed.times.get(session.id), allowed, review && !allowed);
			}),
			external: snapshot.bus.externalSessions.map(session => ({
				id: session.id, name: session.name, kind: session.kind, state: session.state, work: session.work ? { task: session.work.task, steps: session.work.steps, at: session.work.at } : undefined,
			})),
			questions: questions.map(question => ({
				sessionId: question.sessionId,
				sessionName: question.sessionName,
				kind: question.kind,
				cards: question.cards,
				answered: question.answered,
				entry: mobileQuestion(question.sessionId, question.entry),
			})),
			// 보고 종류와 별개로, 아직 열린 일감의 현재 담당을 전달한다. 담당이 없는 일감은 싣지 않는다 (피드백은 새 세션이 받는다).
			reportOwners: Object.fromEntries(tasks.filter(task => task.status !== 'done').flatMap(task => {
				const work = taskWorkSession(task.sessionIds, task.issueKey, byId);
				return work?.working ? [[task.issueKey, work.id]] : [];
			})),
			reports: reports.map(mobileReport),
		};
	}

	/**
	 * 일감 하나의 흐름: 사건, PC 흐름 그래프와 같은 배치(줄·칸), 작업마다 걸린 시간과 참여한 에이전트.
	 * 배치와 시간 계산은 PC 와 같은 코드(common/taskFlow)로 해서 휴대폰과 PC 가 같은 그림을 보인다.
	 */
	private async taskFlow(issueKey: string): Promise<object> {
		const hub = this.options.hub;
		const gen = this.gen;
		const [tasks, events, snapshot] = await Promise.all([hub.getTasks(), hub.getTaskEvents(issueKey), hub.getSnapshot()]);
		const task = tasks.find(candidate => candidate.issueKey === issueKey);
		if (!task && !events.length) {
			throw new RequestError(404, '일감을 찾지 못했습니다.');
		}
		const sessions = new Map(snapshot.sessions.map(session => [session.id, session]));
		const layout = layoutTaskFlow(events);
		const work = measureTaskWork(events, task?.status ?? 'unknown');
		// 보고서: 보고 사건마다 이어진 보고, 그리고 검토 중이거나 끝난 일감이면 마지막 보고 (새것부터 고른다).
		const reports = taskReportEvents(events).length ? await hub.getReports(TASK_REPORT_LOOKUP, true) : [];
		const reported = taskReports(events, reports);
		const reportIds = new Map(reported.flatMap(item => item.report ? [[item.event.id, item.report.id] as const] : []));
		const latest = task?.status === 'review' || task?.status === 'done' ? reported.find(item => item.report)?.report : undefined;
		// 세션 이름: 지금 이름이 있으면 그것, 없으면 기록에 남은 이름.
		const names = new Map<string, string>();
		for (const lane of layout.lanes) {
			const name = sessions.get(lane.id)?.name ?? lane.name;
			if (name) {
				names.set(lane.id, name);
			}
		}
		for (const event of events) {
			for (const id of [event.sessionId, event.fromSessionId, event.toSessionId]) {
				const name = id && !names.has(id) ? sessions.get(id)?.name ?? (id === event.sessionId ? event.sessionName : undefined) : undefined;
				if (id && name) {
					names.set(id, name);
				}
			}
		}
		return {
			gen,
			task: task ? mobileTask(task, sessions) : undefined,
			events: events.map(event => mobileTaskEvent(event, reportIds.get(event.id))),
			report: latest ? { id: latest.id, sessionName: latest.sessionName, ts: latest.ts, files: latest.files?.length ?? 0 } : undefined,
			flow: {
				rows: layout.rows,
				columns: layout.columns,
				nodes: layout.nodes.map(node => ({ id: node.event.id, lane: node.lane, row: node.row, column: node.column, actor: node.actor })),
				edges: layout.edges,
				lanes: layout.lanes,
			},
			work: {
				units: work.units,
				stepMs: Object.fromEntries(work.stepMs),
				effort: work.effort,
			},
			names: Object.fromEntries(names),
			// 흐름 카드를 눌러 갈 수 있는 세션 (살아 있고 숨기지 않은 줄). 없으면 휴대폰이 일감의 지금 작업 세션으로 간다.
			live: layout.lanes.map(lane => lane.id).filter(id => { const session = sessions.get(id); return !!session && !session.hidden; }),
		};
	}

	/** 사용량 따라 고르기 설정과, 지금 사용량으로 본 판단 (PC 설정 화면의 "지금:" 줄과 같은 판단). */
	private async usageRouting(): Promise<object> {
		const hub = this.options.hub;
		const [snapshot, providers] = await Promise.all([hub.getSnapshot(), hub.getProviders?.().catch(() => []) ?? Promise.resolve([])]);
		const usages: IKindUsage[] = providers.filter(provider => provider.kind === SessionKind.Claude || provider.kind === SessionKind.Codex).map(provider => ({
			kind: provider.kind === SessionKind.Codex ? 'codex' : 'claude', label: provider.label,
			available: provider.installed && provider.loggedIn !== false, remaining: remainingPercent(provider.limits?.windows),
		}));
		const routing = snapshot.usageRouting;
		const judged = routing ? usagePreference(usages, routing) : { avoid: [] };
		return {
			routing, editable: !!hub.setUsageRouting, note: judged.note,
			usages: usages.map(usage => ({ kind: usage.kind, label: usage.label, available: usage.available, remaining: usage.remaining === undefined ? undefined : Math.round(usage.remaining) })),
		};
	}

	/** 휴대폰 메뉴의 PC 전원 카드: 걸어 둔 끄기, 일하는 세션 수, 끈 뒤 휴대폰에서 다시 켤 수 있는지. */
	private async powerStatus(): Promise<object> {
		const power = this.options.power;
		const snapshot = await this.options.hub.getSnapshot();
		const relay = this.relaySettings();
		const wake = this.relay.wake;
		let wakeNote: string;
		if (!relayUsable(relay) || !relay.enabled) {
			wakeNote = 'NAS 중계를 켜 두어야 끈 PC 를 휴대폰에서 다시 켤 수 있습니다.';
		} else if (!wake) {
			wakeNote = this.relay.connected ? 'PC 가 랜선(집 네트워크)으로 NAS 중계에 붙어야 켜기 신호를 받을 랜카드를 알립니다.' : 'NAS 중계에 연결되면 다시 켤 수 있는지 알려 드립니다.';
		} else if (wake.magic === false) {
			wakeNote = `랜카드(${wake.adapter})의 "매직 패킷 웨이크 온"이 꺼져 있어 다시 켜지 못할 수 있습니다.`;
		} else if (wake.shutdownWake === false) {
			wakeNote = '절전에서는 깨울 수 있지만, 끈 상태에서 깨우기(랜카드 "종료 시 웨이크 온 랜")가 꺼져 있어 끈 PC 는 다시 켜지 못할 수 있습니다.';
		} else {
			wakeNote = '끈 뒤에는 연결이 끊긴 화면의 "PC 켜기"로 다시 켭니다 (BIOS 의 Wake-on-LAN 도 켜져 있어야 합니다).';
		}
		return {
			available: !!power,
			// 휴대폰과 PC 의 시계가 어긋나도 되게, 남은 시간(ms)으로 보낸다.
			scheduled: power?.scheduled ? { action: power.scheduled.action, left: Math.max(0, power.scheduled.at - Date.now()) } : undefined,
			busy: snapshot.sessions.filter(session => session.state === 'busy').length,
			wake: { ready: !!wake && wake.magic !== false && wake.shutdownWake !== false && this.relay.connected && relay.enabled, note: wakeNote },
		};
	}

	/** PC 앙상블 업데이트 상태가 바뀌었다(새 버전을 받음·적용 중 등). 휴대폰이 스냅숏을 다시 받게 한다. */
	pcChanged(): void {
		this.gen++;
		this.wake();
	}

	private pcControl(): IMobilePcControl {
		if (!this.options.pc) {
			throw new RequestError(404, '이 PC 앙상블은 휴대폰에서 업데이트할 수 없습니다.');
		}
		return this.options.pc;
	}

	/** 휴대폰에 보일 PC 앙상블 업데이트 상태. 못 읽으면 스냅숏에서는 빼고, 메뉴(required)에서는 오류로 알린다. */
	private async pcStatus(required = false): Promise<IPcUpdateStatus | undefined> {
		if (!this.options.pc && !required) {
			return undefined;
		}
		try {
			return await this.pcControl().getStatus();
		} catch (error) {
			if (required) {
				throw error;
			}
			return undefined;
		}
	}

	/**
	 * 휴대폰이 고른 새 세션의 모델·생각 깊이·권한. 그 에이전트가 보여 준 목록(또는 기본값)에 있는 값만 받는다. 빈 값은 기본값.
	 */
	private async newSessionSettings(kind: SessionKind, data: Record<string, unknown>): Promise<IDispatchSettings> {
		const pick = (key: string) => typeof data[key] === 'string' ? (data[key] as string).trim() : '';
		const model = pick('model');
		const effort = pick('effort');
		const permissionMode = pick('permissionMode');
		if (!model && !effort && !permissionMode) {
			return {};
		}
		const options = await this.options.hub.getProviderOptions(kind);
		const known = (choices: readonly IChoice[], id: string, fallback: string | undefined) => id === fallback || choices.some(choice => choice.id === id && !choice.disabled);
		if (model && !known(options.models, model, options.defaultModel)) {
			throw new RequestError(400, `고를 수 없는 모델입니다: ${model}`);
		}
		if (effort && !known(options.efforts, effort, options.defaultEffort)) {
			throw new RequestError(400, `고를 수 없는 생각 깊이입니다: ${effort}`);
		}
		if (permissionMode && !known(options.permissionModes, permissionMode, options.defaultPermissionMode)) {
			throw new RequestError(400, `고를 수 없는 권한입니다: ${permissionMode}`);
		}
		return { model: model || undefined, effort: effort || undefined, permissionMode: permissionMode || undefined };
	}

	/** 새 세션에서 명시적으로 고른 빈 값은 저장된 기본값 대신 도구 자체 기본값을 뜻한다. */
	private async creationChoices(kind: SessionKind, data: Record<string, unknown>): Promise<IDispatchSettings> {
		const choice = await this.newSessionSettings(kind, data);
		return {
			...choice,
			model: data['model'] === '' ? '' : choice.model,
			effort: data['effort'] === '' ? '' : choice.effort,
		};
	}

	private async api(target: string, data: Record<string, unknown>): Promise<unknown> {
		const hub = this.options.hub;
		const text = (key: string) => typeof data[key] === 'string' ? data[key] as string : '';
		switch (target) {
			case '/api/session-admin/list':
			case '/api/session-admin/session-order':
			case '/api/session-admin/rename':
			case '/api/session-admin/hidden':
			case '/api/session-admin/wake':
			case '/api/session-admin/sleep':
			case '/api/session-admin/message': {
				const manager = hub;
				const snapshot = await hub.getSnapshot();
				const sessions = snapshot.sessions.slice().sort((a, b) => a.order - b.order);
				const name = () => {
					const value = text('name').trim();
					if (!value || value.length > 200 || /[\r\n\0]/.test(value)) { throw new RequestError(400, '이름은 한 줄로 1~200자까지 입력하세요.'); }
					return value;
				};
				const shift = (ids: string[], id: string) => {
					const delta = data['delta'];
					if (delta !== -1 && delta !== 1) { throw new RequestError(400, '이동 방향이 잘못되었습니다.'); }
					const i = ids.indexOf(id);
					if (i < 0 || !ids[i + delta]) { throw new RequestError(409, '더 이동할 수 없습니다. 목록을 새로고침하세요.'); }
					ids.splice(i, 1);
					ids.splice(i + delta, 0, id);
					return ids;
				};
				const unsupported = () => new RequestError(501, '이 PC에서는 지원하지 않는 기능입니다.');
				if (target === '/api/session-admin/list') {
					return {
						// 휴대폰 화면 94 이하는 이 목록을 펼쳐 쓴다. 없으면 세션 관리 창이 통째로 열리지 않는다.
						groups: [],
						sessions: sessions.map(({ id, name, kind, hidden, state, keepAwake }) => ({ id, name, kind, hidden, state, keepAwake })),
					};
				}
				const session = sessions.find(s => s.id === text('sessionId'));
				if (!session) { throw new RequestError(404, '세션을 찾지 못했습니다.'); }
				const id = session.id;
				switch (target) {
					case '/api/session-admin/rename':
						await hub.updateSession(id, { name: name() });
						break;
					case '/api/session-admin/hidden':
						if (typeof data['hidden'] !== 'boolean') { throw new RequestError(400, '숨김 설정을 확인하세요.'); }
						await hub.updateSession(id, { hidden: data['hidden'] });
						break;
					case '/api/session-admin/session-order':
						if (!manager.placeSessions) { throw unsupported(); }
						await manager.placeSessions(shift(sessions.map(s => s.id), id).map((item, order) => ({ id: item, order })));
						break;
					case '/api/session-admin/wake':
						if (!manager.wake) { throw unsupported(); }
						if (session.hidden || session.kind === SessionKind.Codex) { throw new RequestError(409, '직접 깨울 수 없는 세션입니다.'); }
						await manager.wake(id);
						break;
					case '/api/session-admin/sleep':
						if (!manager.sleep) { throw unsupported(); }
						if (session.state === 'busy' || session.keepAwake) { throw new RequestError(409, '작업 중이거나 늘 깨어 있는 세션입니다.'); }
						await manager.sleep(id);
						break;
					case '/api/session-admin/message': {
						if (!manager.sendBetweenSessions) { throw unsupported(); }
						const to = sessions.find(s => s.id === text('to') && !s.hidden);
						const message = text('message').trim();
						if (!to || session.hidden || to.id === id || !message || message.length > 32000) {
							throw new RequestError(400, '보내는 세션과 받는 세션, 메시지 내용을 확인하세요.');
						}
						await manager.sendBetweenSessions(id, to.id, message);
						break;
					}
				}
				return { ok: true };
			}

			case '/api/pc-settings/state': {
				const { bus, cliUpdates, sessions, folderSettings, sessionDefaults } = await hub.getSnapshot();
				return {
					bus: { running: bus.running, error: bus.error, count: bus.externalSessions.length },
					cli: cliUpdates.map(item => ({ ...item, busy: sessions.some(s => s.kind === item.kind && s.state === 'busy') })),
					folders: folderSettings, kind: sessionDefaults.kind,
				};
			}
			case '/api/pc-settings/bus':
			case '/api/pc-settings/folders':
			case '/api/pc-settings/policy':
			case '/api/pc-settings/update':
			case '/api/pc-settings/tool':
			case '/api/pc-settings/defaults': {
				const pc = hub;
				const keys = (...names: string[]) => Object.keys(data).length === names.length && names.every(name => Object.prototype.hasOwnProperty.call(data, name));
				try {
					if (target === '/api/pc-settings/bus') {
						if (!keys('running') || typeof data['running'] !== 'boolean' || !pc.startBus || !pc.stopBus) { throw new Error('버스 설정을 확인하세요.'); }
						const status = data['running'] ? await pc.startBus() : await pc.stopBus();
						if (status.running !== data['running']) { throw new Error(status.error || '버스 상태를 바꾸지 못했습니다.'); }
					} else if (target === '/api/pc-settings/folders') {
						const raw = data['rules'];
						if (!keys('defaultFolder', 'rules') || !pc.setFolderSettings || !Array.isArray(raw) || raw.length > 50) { throw new Error('작업 폴더 규칙은 최대 50개입니다.'); }
						const path = (value: unknown): string => {
							if (typeof value !== 'string' || value.length > 1000 || /[\x00-\x1f]/.test(value) || !isAbsolute(value.trim()) ||
								(process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value.trim()))) { throw new Error('PC의 로컬 절대 경로를 입력하세요.'); }
							return value.trim();
						};
						const rules = raw.map(rule => {
							if (!rule || typeof rule.topic !== 'string' || rule.topic.length > 500 || !/[^,，\s]/.test(rule.topic)) { throw new Error('주제 낱말을 입력하세요.'); }
							return { topic: rule.topic as string, folder: path(rule.folder) };
						});
						await pc.setFolderSettings({ defaultFolder: data['defaultFolder'] === '' ? undefined : path(data['defaultFolder']), rules });
					} else {
						const kind = [SessionKind.Claude, SessionKind.Codex].find(k => k === text('kind'));
						if (!kind) { throw new Error('AI를 확인하세요.'); }
						if (target === '/api/pc-settings/policy') {
							const mode = text('mode');
							const hour = data['hour'];
							if (!keys('kind', 'mode', 'hour') || !pc.setCliUpdatePolicy || (mode !== 'idle' && mode !== 'daily' && mode !== 'off') ||
								typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) { throw new Error('업데이트 조건과 시각을 확인하세요.'); }
							await pc.setCliUpdatePolicy(kind, { mode, hour });
						} else if (target === '/api/pc-settings/update' && keys('kind') && pc.updateCliNow) {
							const snap = await hub.getSnapshot();
							if (snap.sessions.some(s => s.kind === kind && s.state === 'busy') || snap.cliUpdates.some(c => c.kind === kind && c.running)) { throw new Error('작업이나 업데이트가 끝난 뒤 다시 시도하세요.'); }
							await pc.updateCliNow(kind);
							const result = (await hub.getSnapshot()).cliUpdates.find(c => c.kind === kind);
							if (result?.failed) { throw new Error(result.message || '업데이트에 실패했습니다.'); }
						} else if (target === '/api/pc-settings/tool' && keys('kind') && pc.setSessionDefaults) {
							await pc.setSessionDefaults(kind);
						} else if (target === '/api/pc-settings/defaults' && keys('kind', 'model', 'effort', 'permissionMode', 'confirmed') && pc.setSessionDefaults) {
							if (['model', 'effort', 'permissionMode'].some(k => typeof data[k] !== 'string' || text(k) !== text(k).trim()) ||
								typeof data['confirmed'] !== 'boolean' || (['bypassPermissions', 'full-access'].includes(text('permissionMode')) && !data['confirmed'])) {
								throw new Error('새 세션 권한과 기본값을 확인하세요.');
							}
							await pc.setSessionDefaults(kind, await this.newSessionSettings(kind, data));
						} else { throw new Error('지원하지 않는 설정입니다.'); }
					}
					return { ok: true };
				} catch (error) {
					throw new RequestError(400, error instanceof Error ? error.message : '설정을 바꾸지 못했습니다.');
				}
			}

			case '/api/board/search': {
				const term = text('query').trim().toLowerCase();
				if (!term || term.length > 256) {
					throw new RequestError(400, '검색어를 확인하세요.');
				}
				// PC 폴더 경로는 전송하지 않고 일치하는 공개 세션 ID만 돌려준다.
				return { ids: (await hub.getSnapshot()).sessions.filter(session => !session.hidden &&
					session.cwd?.toLowerCase().includes(term)).map(session => session.id) };
			}
			case '/api/board/status':
			case '/api/board/visibility':
			case '/api/board/feedback':
			case '/api/review-feedback': {
				const issueKey = text('issueKey').trim();
				if (!issueKey) {
					throw new RequestError(400, '일감을 고르세요.');
				}
				const task = (await hub.getTasks()).find(item => item.issueKey === issueKey);
				if (!task) {
					throw new RequestError(404, '일감을 찾지 못했습니다.');
				}
				if (task.status !== text('previous')) {
					throw new RequestError(409, '일감 상태가 바뀌었습니다. 새로고침하세요.');
				}
				// host.ts에서 전달하는 실제 세션 허브의 고정된 세 메서드만 사용한다.
				const tasksHub = hub;
				if (target === '/api/board/status') {
					const status = text('status');
					if (status !== 'unknown' && status !== 'todo' && status !== 'doing' && status !== 'review') {
						throw new RequestError(400, '옮길 상태를 확인하세요.');
					}
					if (task.status === 'review' || task.status === status) {
						throw new RequestError(409, '이 상태로 옮길 수 없습니다.');
					}
					await tasksHub.setTaskStatus(issueKey, status);
				} else if (target === '/api/board/visibility') {
					const removed = data['removed'];
					if (typeof removed !== 'boolean') {
						throw new RequestError(400, '보드 표시 여부를 확인하세요.');
					}
					if (removed && task.status === 'review') {
						throw new RequestError(409, '검토 중인 일감은 보드에서 뺄 수 없습니다.');
					}
					await tasksHub.removeTaskFromBoard(issueKey, removed);
				} else {
					const review = target === '/api/review-feedback';
					const message = review ? text('message') : text('message').trim();
					if (!message.trim() || message.length > 20000 || review !== (task.status === 'review')) {
						throw new RequestError(400, '피드백과 일감 상태를 확인하세요.');
					}
					const sessions = new Map((await hub.getSnapshot()).sessions.map(session => [session.id, session]));
					const owner = sessions.get(text('sessionId'));
					if (!owner || owner.hidden || owner.reviewer || owner.helperOf || owner.origin === 'helper' ||
						owner.issueKey !== issueKey || taskWorkSession(task.sessionIds, issueKey, sessions)?.id !== owner.id) {
						throw new RequestError(409, '담당 세션을 다시 확인하세요.');
					}
					const files = phoneAttachments(data['attachments']);
					// 오래되어 지워진 보고면 이름만 적힌 채 보낸다.
					const lead = await this.reportFileLead(data['reportFile']).catch(() => '');
					const body = lead.length + message.length > 20000 ? message : lead + message;
					if (review) {
						if (files.length) await tasksHub.sendBetweenSessions(undefined, owner.id, body, issueKey, files);
						else await tasksHub.sendBetweenSessions(undefined, owner.id, body, issueKey);
					} else {
						const text = '[' + issueKey + '] 피드백: ' + body;
						if (files.length) await tasksHub.sendBetweenSessions(undefined, owner.id, text, undefined, files);
						else await tasksHub.sendBetweenSessions(undefined, owner.id, text);
					}
				}
				return { ok: true };
			}
			case '/api/session-locations': {
				return { recent: await hub.getRecentFolders() };
			}
			case '/api/pc-update':
				return this.pcStatus(true);
			case '/api/pc-power/status':
				return this.powerStatus();
			case '/api/pc-power': {
				const power = this.options.power;
				if (!power) {
					throw new RequestError(404, '이 PC 는 휴대폰에서 전원을 다루지 못합니다.');
				}
				const action = text('action') as PcPowerAction;
				if (!PC_POWER_ACTIONS.includes(action)) {
					throw new RequestError(400, '없는 전원 동작입니다.');
				}
				await power.run(action);
				return this.powerStatus();
			}
			case '/api/context-optimization':
				return (await hub.getSnapshot()).contextOptimization;
			case '/api/context-optimization/set':
				if (!hub.setContextOptimization) { throw new RequestError(404, '이 PC는 컨텍스트 최적화를 지원하지 않습니다.'); }
				try {
					await hub.setContextOptimization(data);
					return (await hub.getSnapshot()).contextOptimization;
				} catch (error) {
					throw new RequestError(400, (error as Error).message);
				}
			case '/api/resources':
			case '/api/resources/throttle': {
				if (!hub.getResources || !hub.setThrottle) { throw new RequestError(404, '이 PC는 리소스 사용량을 알리지 못합니다.'); }
				const setting = target === '/api/resources/throttle';
				if (setting && typeof data['enabled'] !== 'boolean') { throw new RequestError(400, '켤지 끌지 고르세요.'); }
				try {
					const state = setting ? await hub.setThrottle(data['enabled'] as boolean) : await hub.getResources();
					const { usage } = state;
					// 보일 글은 PC 와 같은 코드로 만든다. 휴대폰은 그대로 적기만 한다.
					return {
						throttle: state.throttle, waiting: state.waiting, limit: RESOURCE_LIMIT,
						busiest: usage && busiestResource(usage),
						parts: usage && RESOURCE_KEYS.map(key => ({ key, label: RESOURCE_LABELS[key], percent: usage[key]?.percent, detail: resourceDetail(usage, key) })),
					};
				} catch (error) {
					throw new RequestError(400, (error as Error).message);
				}
			}
			case '/api/economy':
				return (await hub.getSnapshot()).economy;
			case '/api/economy/set':
			case '/api/settings/bulk': {
				const bulk = target === '/api/settings/bulk';
				const kind = [SessionKind.Claude, SessionKind.Codex].find(item => data['kind'] === item);
				try {
					if (!bulk && typeof data['enabled'] === 'boolean') {
						if (!hub.setEconomy || Object.keys(data).length !== 1) { throw new Error('모드만 켜거나 끌 수 있습니다.'); }
						const current = (await hub.getSnapshot()).economy;
						if (data['enabled'] && !current.claude && !current.codex) { throw new Error('모델이나 생각 깊이를 먼저 고르세요.'); }
						await hub.setEconomy({ ...current, enabled: data['enabled'] });
					} else {
						const keys = bulk ? ['model', 'effort', 'permissionMode'] : ['model', 'effort'];
						if (!kind || Object.keys(data).some(key => key !== 'kind' && (!keys.includes(key) || typeof data[key] !== 'string'))) {
							throw new Error('AI와 변경할 항목을 확인하세요.');
						}
						if (bulk) {
							const change = await this.newSessionSettings(kind, data);
							if (!hub.applyBulkSettings || !Object.keys(change).length) { throw new Error('바꿀 항목을 선택하세요.'); }
							return { count: await hub.applyBulkSettings(kind, change) };
						}
						if (!hub.setEconomy || !keys.some(key => key in data)) { throw new Error('변경할 항목이 없습니다.'); }
						const current = (await hub.getSnapshot()).economy;
						const change = await this.newSessionSettings(kind, { ...current[kind], ...data });
						await hub.setEconomy({ ...current, [kind]: { model: change.model, effort: change.effort } });
					}
					return (await hub.getSnapshot()).economy;
				} catch (error) {
					throw new RequestError(400, (error as Error).message);
				}
			}
			case '/api/usage-routing':
				return this.usageRouting();
			case '/api/usage-routing/set': {
				if (!hub.setUsageRouting) {
					throw new RequestError(404, '이 PC 는 사용량 따라 고르기를 바꾸지 못합니다.');
				}
				const change: { enabled?: boolean; margin?: number; reserve?: number; excluded?: ('claude' | 'codex')[] } = {};
				if (typeof data['enabled'] === 'boolean') {
					change.enabled = data['enabled'];
				}
				// 사용량과 상관없이 알아서 맡기지 않을 AI (PC 에서 둘 다 빼는 것은 막는다).
				if (data['excluded'] !== undefined) {
					const excluded = data['excluded'];
					if (!Array.isArray(excluded) || excluded.some(kind => kind !== 'claude' && kind !== 'codex')) {
						throw new RequestError(400, '뺄 AI 는 claude·codex 목록이어야 합니다.');
					}
					if (excluded.includes('claude') && excluded.includes('codex')) {
						throw new RequestError(400, 'Claude 와 Codex 를 둘 다 뺄 수는 없습니다.');
					}
					change.excluded = excluded;
				}
				for (const key of ['margin', 'reserve'] as const) {
					if (data[key] !== undefined) {
						const value = data[key];
						if (typeof value !== 'number' || !Number.isFinite(value)) {
							throw new RequestError(400, '기준 값이 숫자가 아닙니다.');
						}
						change[key] = value;
					}
				}
				await hub.setUsageRouting(change);
				return this.usageRouting();
			}
			case '/api/pc-update/check':
				return this.pcControl().check();
			case '/api/pc-update/apply':
				return this.pcControl().apply();
			case '/api/pc-restart':
				this.pcControl().restart();
				return { ok: true };
			case '/api/dispatch-plan':
				return hub.planDispatch(text('text').slice(0, 20000));
			case '/api/dispatch':
				if (!text('text').trim()) {
					throw new RequestError(400, '보낼 지시가 비어 있습니다.');
				}
				// 새 세션 설정은 기본 도구와 사용량을 반영한 배정 계획의 목록으로 확인한다.
				return hub.dispatch(text('text').slice(0, 20000), text('sessionId') || undefined, text('sessionId') || !['model', 'effort', 'permissionMode'].some(key => key in data) ? undefined
					: await this.creationChoices((await hub.planDispatch(text('text').slice(0, 20000))).kind === 'codex' ? SessionKind.Codex : SessionKind.Claude, data),
					phoneAttachments(data['attachments']));
			case '/api/hurry':
				await hub.hurry(text('sessionId'));
				return { ok: true };
			case '/api/resume-stalled':
				// 끝나지 않은 일감을 든 채 멈춘 세션(사용 한도·오류)을 모두 깨워 이어서 하게 한다.
				return hub.resumeStalled();
			case '/api/resume-session':
				// 멈춘 일 하나만 깨운다. 모두 깨우기와 주소를 나눠, 하나만 깨우지 못하는 옛 PC 가 모두 깨우는 일이 없게 한다.
				if (!text('sessionId')) {
					throw new RequestError(400, '이어서 할 세션을 고르세요.');
				}
				return hub.resumeStalled([text('sessionId')]);
			case '/api/providers/refresh':
				// AI 별 남은 사용량을 지금 Claude·Codex 에 다시 묻고 새 값을 돌려준다 (사용량 띠의 새로고침 단추).
				if (!hub.refreshProviders) {
					throw new RequestError(404, '이 PC 는 사용량 새로고침을 하지 못합니다.');
				}
				return { providers: (await hub.refreshProviders()).map(mobileProvider) };
			case '/api/delete-session': {
				// 세션을 지운다. deleteHistory 를 보냈을 때만 대화 기록·첨부 파일까지 지우고, 아니면 PC 에 남긴다.
				const sessionId = text('sessionId');
				if (!(await hub.getSnapshot()).sessions.some(session => session.id === sessionId)) {
					throw new RequestError(404, '세션을 찾지 못했습니다. 이미 지웠을 수 있습니다.');
				}
				await hub.deleteSession(sessionId, data['deleteHistory'] === true);
				return { ok: true };
			}
			case '/api/delete-task':
				if (!text('issueKey').trim()) {
					throw new RequestError(400, '지울 일감을 고르세요.');
				}
				await hub.deleteTask(text('issueKey'));
				return { ok: true };
			case '/api/approve-task': {
				const issueKey = text('issueKey').trim();
				if (!issueKey) {
					throw new RequestError(400, '완료할 일감을 고르세요.');
				}
				const task = (await hub.getTasks()).find(item => item.issueKey === issueKey);
				if (task?.status !== 'review') {
					throw new RequestError(409, '검토 중인 일감만 완료로 옮길 수 있습니다.');
				}
				await hub.setTaskStatus(issueKey, 'done');
				return { ok: true };
			}
			case '/api/hurry-task':
				if (!text('issueKey').trim()) {
					throw new RequestError(400, '빨리 진행할 일감을 고르세요.');
				}
				return hub.hurryTask(text('issueKey'));
			case '/api/request-report':
				// 일감 카드의 보고 요청. 보고는 만들어지는 대로 보고 흐름(kind 'progress')으로 온다.
				if (!text('id').trim()) {
					throw new RequestError(400, '보고받을 일감을 고르세요.');
				}
				return hub.requestReport(text('id'));
			case '/api/cleanup/start':
				// 테스트 데이터·부산물 정리 담당 세션을 만든다. 남길 것과 지울 것은 담당이 질문으로 물어본다.
				return hub.startCleanup();
			case '/api/finish-task':
			case '/api/finish-task-with-claude':
				// 클로드 요청은 이름이 다른 경로로 받는다. 옛 PC 에서 기존 담당 세션으로 잘못 보내는 일을 막는다.
				if (!text('issueKey').trim()) {
					throw new RequestError(400, '완료까지 할 일감을 고르세요.');
				}
				return hub.finishTask(text('issueKey'), target === '/api/finish-task-with-claude');
			case '/api/ask-now': {
				if (!text('entryId') && !text('text').trim()) {
					throw new RequestError(400, '보낼 메시지가 비어 있습니다.');
				}
				const { sessions, modules } = await hub.getSnapshot();
				if (!sessions.some(session => session.id === text('sessionId'))) {
					throw new RequestError(404, '세션을 찾지 못했습니다.');
				}
				// 꺼져 있으면 까닭을 알린다. 받았다고 답하면 휴대폰이 쓴 글을 지운다.
				if (modules?.some(item => item.id === 'quick-answer' && !item.on)) {
					throw new RequestError(400, "'바로 답 받기' 기능이 꺼져 있습니다. PC 앙상블의 설정 › 기능에서 켜세요.");
				}
				// 답은 대화에 바로 이어서 오므로 기다리지 않는다.
				// entryId 가 있으면 작업 중에 이미 보낸(아직 읽지 않은) 그 메시지에 바로 답한다.
				hub.askNow(text('sessionId'), text('text').slice(0, 20000), text('entryId') || undefined).catch(() => { /* 대화에 실패가 남는다 */ });
				return { ok: true };
			}
			case '/api/keep-awake':
				await hub.updateSession(text('sessionId'), { keepAwake: data['on'] === true });
				return { ok: true };
			case '/api/reviewer':
				// 리뷰어로 지정·역할 고치기(role·scope) 또는 풀기(clear). 빈 역할·도우미·숨긴 세션은 엔진이 까닭과 함께 거절한다 (PC 의 리뷰어 지정 창과 같다).
				await hub.updateSession(text('sessionId'), { reviewer: data['clear'] === true ? null : { role: text('role'), scope: text('scope') } });
				return { ok: true };
			case '/api/idle-cleanup':
				await hub.setIdleCleanup(Math.max(0, Number(data['ms']) || 0));
				return { ok: true };
			case '/api/overview':
				return this.overview();
			case '/api/reports':
				return { reports: (await hub.getReports(Math.min(Math.max(Number(data['limit']) || 100, 1), 300))).map(mobileReport) };
			case '/api/report': {
				const report = await hub.getReport(text('id'));
				if (!report) {
					throw new RequestError(404, '보고를 찾지 못했습니다. 오래된 보고는 지워집니다.');
				}
				return { ...mobileReport(report), body: report.body };
			}
			case '/api/broadcast': {
				const ids = (Array.isArray(data['sessionIds']) ? data['sessionIds'] : []).filter((id): id is string => typeof id === 'string').slice(0, 256);
				return hub.broadcast(ids, text('text').slice(0, 20000), phoneAttachments(data['attachments']));
			}
			case '/api/history': {
				const sessionId = text('sessionId');
				// 번호는 기록을 읽기 전에 읽는다. 읽는 사이에 바뀌면 휴대폰이 바로 다시 받는다.
				const rev = this.revisions.get(sessionId) ?? 0;
				const entries = await hub.getHistory(sessionId);
				const { start, end } = historyRange(entries, data);
				return {
					rev,
					total: entries.length,
					start,
					end,
					entries: await Promise.all(entries.slice(start, end).map(entry => this.mobileEntryWithFiles(sessionId, entry))),
				};
			}
			case '/api/conversation-search': {
				const query = text('query').trim();
				const issueKey = text('issueKey');
				const sessionId = text('sessionId');
				if (!query || query.length > 256 || !issueKey === !sessionId) {
					throw new RequestError(400, '검색어를 확인하세요.');
				}
				const result = await hub.searchConversations(query, issueKey ? { issueKey } : { sessionId });
				return { total: result.total, hits: result.hits.map(hit => ({ ...hit, text: hit.text && withoutImageMarkdown(hit.text) })) };
			}
			case '/api/send': {
				// command: 여러 세션에 지시를 껐을 때 관리 화면이 하나씩 보내는 지시.
				await hub.sendMessage(text('sessionId'), text('text'), phoneAttachments(data['attachments']), data['command'] === true);
				return { ok: true };
			}
			case '/api/answer':
				await hub.answerQuestion(text('sessionId'), text('questionId'), phonePicks(data['picks']) ?? text('answer'));
				return { ok: true };
			case '/api/interrupt':
				await hub.interrupt(text('sessionId'), data['thenRead'] === true, text('entryId') || undefined);
				return { ok: true };
			case '/api/tasks': {
				const gen = this.gen;
				const [tasks, snapshot] = await Promise.all([hub.getTasks(), hub.getSnapshot()]);
				const sessions = new Map(snapshot.sessions.map(session => [session.id, session]));
				return { gen, attachable: true, tasks: tasks.map(task => mobileTask(task, sessions)) };
			}
			case '/api/task':
				return this.taskFlow(text('issueKey'));
			case '/api/kinds': {
				const preferred = (await hub.getSnapshot()).sessionDefaults?.kind;
				const order = preferred === SessionKind.Codex ? [SessionKind.Codex, SessionKind.Claude] : [SessionKind.Claude, SessionKind.Codex];
				const kinds = await Promise.all(order.map(kind => hub.getProviderOptions(kind)));
				return { kinds: kinds.map(kind => ({ id: kind.kind, label: kind.label, available: kind.available, reason: kind.unavailableReason })) };
			}
			case '/api/options': {
				// 대화 화면의 설정 고르기: 모델·생각 깊이·권한 목록.
				const kind = [SessionKind.Claude, SessionKind.Codex].find(candidate => candidate === data['kind']);
				if (!kind) {
					throw new Error('에이전트 종류가 올바르지 않습니다.');
				}
				const options = await hub.getProviderOptions(kind);
				const choice = (item: IChoice) => ({ id: item.id, label: item.label, description: item.description, disabled: item.disabled });
				return {
					kind, models: options.models.map(choice), efforts: options.efforts.map(choice), permissionModes: options.permissionModes.map(choice),
					modelEfforts: options.modelEfforts, fallbackModel: options.fallbackModel ? choice(options.fallbackModel) : undefined, modelNotice: options.modelNotice,
					// 새 세션 화면이 처음 보이는 값.
					defaultModel: options.defaultModel, defaultEffort: options.defaultEffort, defaultPermissionMode: options.defaultPermissionMode,
				};
			}
			case '/api/settings': {
				// 모델·생각 깊이·권한·자동 압축 바꾸기. 하던 일에 바로 적용되지 못한 것은 pending 으로 알린다.
				const change: { -readonly [K in keyof IUpdateSessionOptions]: IUpdateSessionOptions[K] } = {};
				if ('model' in data) {
					change.model = text('model') || null;
				}
				if ('effort' in data) {
					change.effort = text('effort') || null;
				}
				if (text('permissionMode')) {
					change.permissionMode = text('permissionMode');
				}
				if ('autoCompact' in data) {
					const value = data['autoCompact'];
					if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || (value !== 0 && value < 100_000))) {
						throw new Error('자동 압축 값이 올바르지 않습니다.');
					}
					change.autoCompact = value as number | null;
				}
				return hub.updateSession(text('sessionId'), change);
			}
			case '/api/create': {
				const kind = [SessionKind.Claude, SessionKind.Codex].find(candidate => candidate === data['kind']);
				if (!kind) {
					throw new Error('에이전트 종류가 올바르지 않습니다.');
				}
				const cwd = text('cwd').trim() || undefined;
				if (cwd && (!isAbsolute(cwd) || cwd.length > 1000 || /[\x00-\x1f]/.test(cwd) ||
					(process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(cwd)) || !(await fs.promises.stat(cwd).catch(() => undefined))?.isDirectory())) {
					throw new RequestError(400, 'PC에 있는 로컬 작업 폴더의 절대 경로를 확인하세요.');
				}
				let firstMessage = text('firstMessage');
				firstMessage = await this.reportFileLead(data['reportFile']) + firstMessage;
				const session = await hub.createSession({ kind, cwd, name: text('name').slice(0, 80) || undefined, ...await this.creationChoices(kind, data) });
				const files = phoneAttachments(data['attachments']);
				if (data['reportFeedback'] === true && firstMessage.trim()) {
					// 보고 글에 적힌 옛 일감 번호로 그 일감을 다시 열지 않고 새 일감으로 받는다.
					await hub.sendBetweenSessions(undefined, session.id, firstMessage, undefined, files);
				} else if (firstMessage.trim() || files.length) {
					await hub.sendMessage(session.id, firstMessage, files);
				}
				return { id: session.id };
			}
		}
		throw new Error(`휴대폰에서는 쓸 수 없는 기능입니다: ${target}`);
	}

	// ---- 파일 ----

	/**
	 * 휴대폰 화면 파일. 처음 한 번 읽고 줄여 두었다가 그대로 보낸다(앱 화면 약 260KB → 약 60KB).
	 * 바뀌지 않았으면(ETag) 다시 보내지 않는다.
	 */
	private staticFile(request: http.IncomingMessage, response: http.ServerResponse, path: string): void {
		const name = path === '/' || path === '/m' || path === '/m/' ? 'index.html' : path.replace(/^\/(m|assets)\//, '');
		if (!WEB_FILE.test(name)) {
			throw new RequestError(404, 'Not found');
		}
		const file = this.webFile(join(this.options.webRoot, name));
		const headers: Record<string, string> = {
			'Cache-Control': 'no-cache',
			'ETag': file.etag,
			'Content-Security-Policy': `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
			'X-Content-Type-Options': 'nosniff',
			'Referrer-Policy': 'no-referrer',
		};
		const extension = extname(name).toLowerCase();
		if (COMPRESSIBLE.has(extension)) {
			headers['Vary'] = 'Accept-Encoding';
		}
		if (request.headers['if-none-match'] === file.etag) {
			response.writeHead(304, headers);
			response.end();
			return;
		}
		const encoding = COMPRESSIBLE.has(extension) && file.raw.length >= COMPRESS_MIN ? this.encodings.get(response) : undefined;
		let body = file.raw;
		if (encoding) {
			body = file.packed.get(encoding) ?? compress(file.raw, encoding, true);
			file.packed.set(encoding, body);
			headers['Content-Encoding'] = encoding;
		}
		response.writeHead(200, { 'Content-Type': MIME[extension] ?? 'application/octet-stream', 'Content-Length': String(body.length), ...headers });
		response.end(body);
	}

	private webFile(path: string): IWebFile {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(path);
		} catch {
			throw new RequestError(404, 'Not found');
		}
		if (!stat.isFile()) {
			throw new RequestError(404, 'Not found');
		}
		const known = this.webFiles.get(path);
		if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) {
			return known;
		}
		const raw = fs.readFileSync(path);
		const file: IWebFile = { size: stat.size, mtimeMs: stat.mtimeMs, raw, etag: `"${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 20)}"`, packed: new Map() };
		this.webFiles.set(path, file);
		return file;
	}

	// 이전 저장소의 접합점은 따라가되 세션 폴더 자체가 다른 위치를 가리키면 허용하지 않는다.
	private async attachmentDirectory(session: string): Promise<string | undefined> {
		if (!/^[A-Za-z0-9_-]{1,80}$/.test(session)) {
			return undefined;
		}
		const root = await fs.promises.realpath(this.options.attachmentsDir).catch(() => undefined);
		return root && join(root, session);
	}

	private async checkedAttachment(dir: string | undefined, path: string): Promise<string | undefined> {
		if (!dir || !isAbsolute(path)) {
			return undefined;
		}
		const file = await fs.promises.realpath(path).catch(() => undefined);
		if (!file || file !== join(dir, basename(file)) || basename(file).startsWith('.') || basename(file).includes(':')) {
			return undefined;
		}
		return file;
	}

	private async attachmentFile(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void> {
		const session = url.searchParams.get('session') ?? '';
		const name = url.searchParams.get('name') ?? '';
		const dir = await this.attachmentDirectory(session);
		const file = dir && name && name === basename(name) && !name.startsWith('.') && !name.includes(':')
			? await this.checkedAttachment(dir, join(dir, name)) : undefined;
		if (!file) {
			throw new RequestError(404, 'Not found');
		}
		return this.sendOriginal(request, response, file);
	}

	/**
	 * 보고에 딸린 원본 파일을 그대로 보낸다 (복사본을 만들지 않는다). 보고에 적힌 파일만 내주고, 경로를 직접 받지 않는다.
	 * 영상을 넘겨 보기 위해 일부 구간(Range) 요청을 받는다.
	 */
	private async reportFile(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void> {
		const reportId = url.searchParams.get('report') ?? '';
		const index = Number(url.searchParams.get('i'));
		if (!/^[\w-]{1,80}$/.test(reportId) || !Number.isInteger(index) || index < 0) {
			throw new RequestError(404, 'Not found');
		}
		const file = (await this.options.hub.getReport(reportId))?.files?.[index];
		if (!file) {
			throw new RequestError(404, '보고에 그런 파일이 없습니다.');
		}
		return this.sendOriginal(request, response, file.path);
	}

	/** 에이전트 답에 나온 PC 파일(영상 등)을 원본 그대로 보낸다. 그 답에 적힌 파일만 내준다. */
	private async entryFile(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void> {
		const sessionId = url.searchParams.get('session') ?? '';
		const entryId = url.searchParams.get('entry') ?? '';
		const index = Number(url.searchParams.get('i'));
		if (!/^[\w-]{1,80}$/.test(sessionId) || !/^[\w-]{1,80}$/.test(entryId) || !Number.isInteger(index) || index < 0) {
			throw new RequestError(404, 'Not found');
		}
		const history = await this.options.hub.getHistory(sessionId).catch(() => [] as SessionEntry[]);
		const entry = history.find(candidate => candidate.id === entryId);
		const path = entry?.type === 'assistant' ? chatFilePaths(entry.text)[index] : undefined;
		if (!path) {
			throw new RequestError(404, '대화에 그런 파일이 없습니다.');
		}
		return this.sendOriginal(request, response, path);
	}

	/** 질문 선택지에 딸린 그림·영상(화면 시안 등)을 원본 그대로 보낸다. 그 질문에 적힌 것만 내준다. */
	private async questionImage(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void> {
		const sessionId = url.searchParams.get('session') ?? '';
		const questionId = url.searchParams.get('q') ?? '';
		const index = Number(url.searchParams.get('i'));
		if (!/^[\w-]{1,80}$/.test(sessionId) || !/^[\w-]{1,80}$/.test(questionId) || !Number.isInteger(index) || index < 0) {
			throw new RequestError(404, 'Not found');
		}
		const history = await this.options.hub.getHistory(sessionId).catch(() => [] as SessionEntry[]);
		const entry = history.find(candidate => candidate.id === questionId);
		const image = entry?.type === 'question' ? questionImages(entry)[index]?.src : undefined;
		if (!image || !localMediaKind(image)) {
			throw new RequestError(404, '질문에 그런 그림이나 영상이 없습니다.');
		}
		return this.sendOriginal(request, response, image);
	}

	/** PC 의 원본 파일을 보낸다. 넘겨 보기 위해 일부 구간(Range) 요청과 바뀌지 않았는지 묻는 요청(ETag)을 받는다. */
	private async sendOriginal(request: http.IncomingMessage, response: http.ServerResponse, path: string): Promise<void> {
		let stat: fs.Stats;
		try {
			stat = await fs.promises.stat(path);
		} catch {
			throw new RequestError(404, '원본 파일이 없습니다. 옮겨졌거나 지워졌을 수 있습니다.');
		}
		if (!stat.isFile()) {
			throw new RequestError(404, '원본 파일이 없습니다.');
		}
		const etag = `"${stat.size.toString(36)}-${Math.round(stat.mtimeMs).toString(36)}"`;
		const type = MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
		// 영상·소리를 새 탭에서 열면 브라우저가 같은 주소를 다시 받아 튼다. sandbox 면 출처가 달라져 그 요청이 막힌다. 영상·소리에는 스크립트가 없으므로 뺀다.
		const sandbox = /^(video|audio)\//.test(type) ? '' : 'sandbox; ';
		const headers: Record<string, string> = {
			'Content-Type': type,
			'Accept-Ranges': 'bytes',
			'ETag': etag,
			'Cache-Control': 'private, max-age=86400',
			'X-Content-Type-Options': 'nosniff',
			// 첨부·보고서의 HTML·SVG 를 바로 열어도 스크립트가 돌지 않고, 앙상블과 다른 출처로 다뤄 PC 자료를 읽지 못하게 한다.
			'Content-Security-Policy': `${sandbox}default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src 'self'`,
		};
		if (request.headers['if-none-match'] === etag) {
			response.writeHead(304, headers);
			response.end();
			return;
		}
		const range = /^bytes=(?<first>\d*)-(?<last>\d*)$/.exec(String(request.headers.range ?? '').trim())?.groups;
		if (range && (range.first || range.last)) {
			let start: number;
			let end: number;
			if (range.first) {
				start = Number(range.first);
				end = range.last ? Math.min(Number(range.last), stat.size - 1) : stat.size - 1;
			} else {
				start = Math.max(0, stat.size - Number(range.last));
				end = stat.size - 1;
			}
			if (start > end || start >= stat.size) {
				response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
				response.end();
				return;
			}
			response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) });
			pipeline(fs.createReadStream(path, { start, end }), response, () => { /* 받다가 끊기면 읽던 파일도 닫힌다 */ });
			return;
		}
		response.writeHead(200, { ...headers, 'Content-Length': String(stat.size) });
		pipeline(fs.createReadStream(path), response, () => { /* 받다가 끊기면 읽던 파일도 닫힌다 */ });
	}

	private sendFile(response: http.ServerResponse, path: string, headers: Record<string, string>): void {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(path);
		} catch {
			throw new RequestError(404, 'Not found');
		}
		if (!stat.isFile()) {
			throw new RequestError(404, 'Not found');
		}
		response.writeHead(200, { 'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': String(stat.size), ...headers });
		pipeline(fs.createReadStream(path), response, () => { /* 받다가 끊기면 읽던 파일도 닫힌다 */ });
	}

	dispose(): void {
		// 하나가 실패해도 나머지(adb 터널·듣기 정리)는 한다.
		runEach([
			() => this.stop(),
			() => this.adb.dispose(),
			() => this.teardown.run(),
		], error => this.options.log(`휴대폰 연결을 끄는 중 오류: ${error instanceof Error ? error.message : error}`));
	}
}
