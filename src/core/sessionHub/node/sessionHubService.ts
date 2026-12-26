// 세션 허브 본체. 소유 세션 목록(sessionHub/owned.json), 대화 이력(SessionHubHistory),
// 에이전트 프로세스, 작업 기록을 한곳에서 관리한다. 그 밖의 기능은 src/modules 의 모듈이 붙는다.

import { folderVote, mainFolder, recentFolder, validFolder } from './mainFolder.js';
import * as fs from 'fs';
import { basename, dirname, isAbsolute, join, normalize } from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { allowedHelperChoice, IDispatchCandidate, isHelperRequestTool, modelDisplayName, normalizeAlias, titleFromTask, DEFAULT_USAGE_ROUTING } from '../common/sessionDispatch.js';
import { DelayedTask, Listen, runEach, Signal, Teardown } from '../common/signal.js';
import { carryClaudeConversation } from './agentFolders.js';
import { IContextOptimization, ICreateSessionOptions, ISessionDefaults, IDispatchSettings, IPendingQuestion, IProviderOptions, IProviderStatus, IQuestionEntry, IQuestionImage, IQuestionItem, IQuestionPick, ISessionAttachment, ISessionEntryEvent, ISessionHubService, ISessionHubSession, ISessionHubSnapshot, ISessionPlacement, ISessionReport, ISessionReportDetail, ITask, ITaskEvent, IToolEntry, IUpdateSessionOptions, IUpdateSessionResult, IUserEntry, MAX_ENTRIES, MAX_LIVE_PROCESSES, SessionEntry, SessionKind, SessionSetting, SessionState, TaskEventInit, TaskStatus } from '../common/sessionHub.js';
import { trustedMimeType } from '../common/attachmentTypes.js';
import { isAutoReadablePath } from '../common/markdownPaths.js';
import { attachedFileKind, findFileMentions, IReportFile, looksSecret, MAX_REPORT_FILES, reportFileKind } from '../common/reportFiles.js';
import { agentQuestionInstructions, answerText, askedQuestions, joinedAnswers, looksLikeQuestion, parseAgentQuestion, pickText, questionItems, questionTitle, readPicks, withoutAnswerPaths } from '../common/sessionQuestion.js';
import { asksReview, blockedBy, DUTY_RULES, freshStartText, isResultFile, MAX_BORROWED_FILES, problemFirst, reportRules } from '../common/taskDuty.js';
import { givesVerdict, IReviewRequest, openReview } from '../common/taskReview.js';
import { instructionSummary, isProgressDots, isWorkStatusTool, ISessionWork, IWorkStep, parseTodoWrite, parseWorkStatus } from '../common/sessionWork.js';
import { addressedTaskKey, findDeliveries, isConversationCommand, isLocalTaskKey, measureTaskWork, taskWorkSession, mentionedTaskKeys, newlyDoneSteps, nextLocalTaskKey, stepProgress, toolCommandText } from '../common/taskFlow.js';
import { AgentEvent, CONCISE_STYLE, IAgentProcess, resolveCommand } from './sessionHubAgentProcess.js';
import { DurableAppender, writeFileDurable } from './durableFiles.js';
import { TaskJournal } from './taskJournal.js';
import { claudeEffortChoices, claudeFamilyOf, claudeFamilyOrder, claudeModelChoices, claudeModelEfforts, claudeModelId, claudeWithin, IClaudeCatalog, loadClaudeCatalog } from './claudeModels.js';
import { CODEX_UPDATE_COMMAND, ModelCatalog, codexEffortChoices, EFFORT_ORDER, codexModelChoices, codexModelLabel, codexModelNotice, defaultCodexModel, ICodexCatalog, loadCodexCatalog, looksUnsupportedModel, needsNewerCli, resolveCodexChoice } from './codexModels.js';
import { IHubServices, ModuleHubMethod } from './hubModule.js';
import { ModuleHost } from './moduleHost.js';
import { limitResetFromText, looksLimited, looksLoggedOut, ProviderMonitor } from './providerStatus.js';
import { isWindows, IStoredSession, IStoredConversation, IUserTurn, ITurnTarget, IQueuedMessage, IDeliverOptions, IStoredState, RULES_VERSION, IRuntime, ISessionHubCoreOptions, storedFiles, storedMessages, CLAUDE_PERMISSIONS, CODEX_EFFORTS, CODEX_PERMISSIONS, permissionAllows, CLAUDE_MODELS_WAIT_MS, KIND_LABELS, MAX_REPORTS, KEPT_QUIET_REPORTS, REPORT_BODY_CHARS, MAX_KEPT_CONVERSATIONS, MAX_TURN_RESUMES, LIMIT_UNKNOWN_WAIT_MS, IStoredReport, publicReport, changesThings, earlierTalk, excerpt, oneLine, exists } from './hubShared.js';

/** 진행 표시와 말투를 정하는 모듈이 꺼져 있을 때의 방식. */
const PLAIN_STYLE: IContextOptimization = { dots: false, concise: false };

/** 꺼지며 멈춘 작업을 이어서 하라는 글의 첫 줄. */
const RESTARTED = '[앙상블 다시 시작] 앙상블이 꺼지면서(앱 종료·업데이트·정전 등) 하던 작업이 중간에 멈췄습니다.';
/** 순서를 기다리다 사용자가 중단한 글 앞에 붙인다. */
const STOPPED_NOTE = '(시작하기 전에 사용자가 중단한 말입니다. 이어서 하라고 했을 때만 하세요.)';

export class SessionHubCore implements Omit<ISessionHubService, ModuleHubMethod> {

	/** 붙어 있는 기능 모듈 (src/modules). */
	readonly modules: ModuleHost;

	/** 화면과 휴대폰이 부르는 창구. 본체에 없는 메서드는 그 일을 맡은 모듈로 넘기고, 꺼져 있으면 까닭을 알린다. */
	readonly service: ISessionHubService = new Proxy(this, {
		get: (core, name) => {
			const own = (core as unknown as Record<string | symbol, unknown>)[name];
			return typeof own === 'function' ? own.bind(core) : own ?? (typeof name === 'string' ? core.modules.method('hub', name) : undefined);
		},
	}) as unknown as ISessionHubService;

	private readonly teardown = new Teardown();

	private readonly snapshotSignal = this.teardown.hold(new Signal<ISessionHubSnapshot>());
	readonly onSnapshot = this.snapshotSignal.listen;

	readonly entrySignal = this.teardown.hold(new Signal<ISessionEntryEvent>());
	readonly onEntry = this.entrySignal.listen;

	private readonly tasksSignal = this.teardown.hold(new Signal<void>());
	readonly onTasks = this.tasksSignal.listen;

	private readonly reportSignal = this.teardown.hold(new Signal<ISessionReport>());
	readonly onReport = this.reportSignal.listen;

	/** AI 계정 상태 (로그인·남은 사용량). */
	readonly providers: ProviderMonitor;
	readonly onProviders: Listen<readonly IProviderStatus[]>;
	/** 이 계정에서 쓸 수 있는 Codex 모델. */
	readonly codexModels: ModelCatalog<ICodexCatalog>;
	/** 지금 Claude CLI 로 쓸 수 있는 모델. */
	readonly claudeModels: ModelCatalog<IClaudeCatalog>;

	readonly runtimes = new Map<string, IRuntime>();
	recentFolders: string[] = [];
	private readonly slashCommands = new Map<string, readonly string[]>();
	readonly ready: Promise<void>;
	private readonly ownedPath: string;
	private readonly reportsPath: string;
	/** 세션마다 지금 맡은 일감. scripts/task-event.mjs 가 읽어, 일감이 바뀐 세션도 맞는 일감에 남긴다. */
	private readonly sessionTasksPath: string;
	/** 마지막으로 적은 세션별 일감 (바뀌었을 때만 다시 쓴다). */
	private sessionTasksWritten: Record<string, string | null> = {};
	reports: IStoredReport[] = [];
	readonly journal: TaskJournal;
	/** 대화 이력을 덧붙여 쓰고 바로 디스크에 내린다. */
	readonly appender: DurableAppender;
	/** 새 일감에 쓰려고 고른 키. 기록이 끝나기 전에 다른 세션이 같은 키를 고르지 않게 한다. */
	private readonly reservedTaskKeys = new Set<string>();
	private entryCounter = 0;
	/** 저장하는 첨부 파일 이름이 같은 순간에도 겹치지 않게 붙이는 번호. */
	private attachmentCounter = 0;
	busServer: { nodePath: string; script: string; daemon: string; asElectronNode: boolean } | undefined;
	sessionDefaults: ISessionDefaults = { kind: SessionKind.Claude };
	private limitTimer: ReturnType<typeof setInterval> | undefined;

	private readonly taskAwake = new WeakSet<IRuntime>();
	private readonly taskWakeScheduler = this.teardown.hold(new DelayedTask(() => this.refreshTaskWake(), 0));
	private readonly snapshotScheduler = this.teardown.hold(new DelayedTask(() => { this.followTeams(); this.snapshotSignal.send(this.snapshot()); }, 40));
	/** 검토로 기록했지만 아직 누가 일하고 있어 진행으로 보이는 일감들 (followTeams). */
	private shownDoing = '';
	/** 다시 켠 뒤 멈춘 차례를 모두 이어 놓았다. 그 전에는 일하던 세션도 쉬는 것으로 보인다. */
	private turnsResumed = false;
	private readonly saveScheduler = this.teardown.hold(new DelayedTask(() => this.saveNow(), 300));
	private readonly reportsScheduler = this.teardown.hold(new DelayedTask(() => this.saveReportsNow(), 300));

	constructor(readonly options: ISessionHubCoreOptions) {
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
			await this.cliReady(SessionKind.Claude);
			return loadClaude();
		}), undefined, () => this.changed(false));
		this.modules = new ModuleHost(options.modules ?? [], this, options.log);
		this.ready = this.load();
		this.ready.catch(error => {
			options.log(`세션 자료를 읽지 못했습니다: ${error instanceof Error ? error.stack ?? error.message : error}`);
			this.modules.startWithoutData();
		});
		if (options.checkProviders) {
			this.providers.start();
		}
	}

	// ---- 기능 모듈 ----

	/** 켜져 있는 모듈의 기능. 꺼져 있으면 undefined 이니 없을 때 어떻게 할지 부르는 쪽이 정한다. */
	use<K extends keyof IHubServices>(id: K): IHubServices[K] | undefined {
		return this.modules.use(id);
	}

	/** 기능 모듈을 켜거나 끈다. together: 필요한(끌 때는 이것을 쓰는) 모듈도 함께 바꾼다. */
	async setModule(id: string, on: boolean, together = false): Promise<void> {
		await this.ready;
		const changed = await this.modules.setEnabled(id, on === true, together === true);
		if (changed.some(manifest => manifest.affectsAgents)) {
			this.refreshAgents();
		}
		this.changed(true, true);
		const failed = on ? this.modules.states().find(state => state.error && (state.id === id || changed.some(manifest => manifest.id === state.id))) : undefined;
		if (failed) {
			throw new Error(failed.error);
		}
	}

	/** 지시문이나 실행 설정이 달라졌다. 쉬는 세션은 바로, 일하는 세션은 차례가 끝난 뒤 프로세스를 다시 띄운다. */
	refreshAgents(): void {
		for (const runtime of this.runtimes.values()) {
			if (!runtime.process) { continue; }
			if (runtime.state === 'busy') { runtime.restartWhenIdle = true; }
			else { this.replaceProcess(runtime); }
		}
	}

	/** 세션의 이름·상태·폴더가 바뀐 것을 모듈에 알린다. */
	sessionChanged(runtime: IRuntime): void {
		this.modules.each(module => module.sessionChanged(runtime));
	}

	private get style(): IContextOptimization {
		return this.use('style')?.contextOptimization ?? PLAIN_STYLE;
	}

	/** 그 AI 의 CLI 파일을 바꾸는 중인가. */
	private cliReplacing(kind: SessionKind): boolean {
		return this.use('cli-update')?.isReplacing(kind) ?? false;
	}

	/** 그 AI 의 CLI 파일을 바꾸는 중이면 끝날 때까지 기다린다. */
	private async cliReady(kind: SessionKind): Promise<void> {
		await this.use('cli-update')?.whenIdle(kind);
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
		// 꺼 둔 기능부터 안다. 아래에서 자료를 읽지 못해도 꺼 둔 기능은 켜지 않는다.
		const stored = await this.readStored<IStoredState>(this.ownedPath);
		this.modules.restore(stored);
		await this.journal.ensureLoaded();
		await fs.promises.mkdir(this.options.historyDir, { recursive: true });
		if (stored) {
			this.recentFolders = Array.isArray(stored.recentFolders) ? stored.recentFolders : [];
			if (stored.sessionDefaults?.kind === SessionKind.Claude || stored.sessionDefaults?.kind === SessionKind.Codex) {
				this.sessionDefaults = stored.sessionDefaults;
			}
			const sessions = (Array.isArray(stored.sessions) ? stored.sessions : [])
				.filter(session => session && typeof session.id === 'string')
				.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
				.slice(0, MAX_ENTRIES);
			for (const record of sessions) {
				// 예전 버전에서 리뷰어에 연결된 일감은 기록을 보존하고 담당 연결만 해제한다.
				if (record.reviewer) { record.issueKey = undefined; }
				// 세션 그룹은 없앴다. 예전에 저장된 값은 버린다.
				delete (record as { groupId?: string }).groupId;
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
		this.modules.start();
		const limitCheckMs = this.options.limitCheckMs ?? 60_000;
		if (limitCheckMs) {
			// 이 시계 하나로 프로세스를 붙들지 않는다 (불러오기가 끝나기 전에 닫혀도 남지 않게).
			this.limitTimer = setInterval(() => this.modules.each(module => module.tick()), limitCheckMs);
			this.limitTimer.unref?.();
		}
		// 항상 깨어 있게 한 세션은 앱을 켜면 바로 깨운다. 앱이 꺼지며 멈춘 작업은 이어서 하게 한다.
		setTimeout(() => {
			this.refreshTaskWake();
			for (const runtime of this.runtimes.values()) {
				if (runtime.record.keepAwake && !this.activeTask(runtime) && !runtime.record.hidden && !runtime.record.openTurn) {
					this.wakeQuietly(runtime);
				}
			}
			this.resumeInterruptedTurns().finally(() => { this.turnsResumed = true; this.changed(false); this.taskWakeScheduler.start(); }).then(async () => {
				// 이어서 하지 못한 도우미(거듭 꺼짐, 첫 지시를 받기 전에 꺼짐)는 끝내지 못한 결과로 넘긴다. 맡긴 세션과 그 일감이 끝없이 기다리지 않게 한다.
				for (const runtime of this.runtimes.values()) {
					const { record } = runtime;
					if (record.helperOf && !record.helperDone && !record.limitStop && runtime.state !== 'busy' && !runtime.queued.length && !runtime.pendingPermissions.size && !this.awaitsAnswers(runtime) && !this.helpersWorking(record.id)) {
						record.helperResult ??= '끝내지 못했습니다: 앙상블이 꺼지며 멈춘 뒤 이어서 하지 못했습니다.';
					}
				}
				this.modules.each(module => module.settled());
				// 답을 모두 받고 넘기기 전에 꺼졌다.
				for (const runtime of this.runtimes.values()) {
					if (runtime.record.answered?.length && runtime.state !== 'busy') { await this.deliverNextQueued(runtime); }
				}
			}).catch(error => this.options.log(`멈춘 작업 이어 하기 실패: ${error}`));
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
			// 공급자 대화가 생기기 전이나 순서를 기다리다(handOver) 멈췄으면 에이전트가 지시를 모른다. 그 글을 함께 넘긴다.
			const lost = this.lostInstruction(runtime, entries);
			// 줄 서 있던 메시지는 이어 간 차례가 끝난 뒤 따로 전하므로 여기서는 뺀다.
			const queued = new Set([...runtime.queued, ...runtime.held].map(item => item.entryId ?? item.text));
			const unread = waiting.filter(entry => !queued.has(entry.id) && !queued.has(entry.text) && !lost?.includes(entry.text));
			// 답을 기다리던 질문이 있으면 그 답으로 이어서 한다. 에이전트가 모르는 말이 있으면 답 뒤에 넘긴다.
			const asks = this.awaitsAnswers(runtime);
			const askedNow = entries.some(entry => entry.type === 'question' && entry.ts >= open.startedAt && runtime.pendingQuestions.has(entry.id));
			const untold = record.unheard ? undefined : lost; // unheard 는 답을 넘길 때 함께 간다 (deliver)
			if (asks && (!askedNow || untold || unread.length)) {
				runtime.queued.push({ text: [
					'[앙상블 다시 시작] 앙상블이 꺼지면서 질문과 별개로 하던 작업이 중간에 멈췄습니다. 대화 기록을 보고 끝내지 못한 것이 있으면 이어서 끝내세요.',
					...(untold || unread.length ? ['', '꺼지기 전에 받았지만 읽지 못했을 수 있는 메시지:', ...(untold ? [untold] : []), ...unread.map(entry => `- ${entry.text}`)] : []),
				].join('\n'), attachments: [], afterAnswers: true });
			}
			const resume = !record.hidden && !asks && open.resumes < MAX_TURN_RESUMES;
			void this.recordTask(runtime, '', issueKey => [
				{ ...this.taskEventBase(runtime, issueKey), kind: 'report', summary: '앙상블이 꺼져 작업이 멈춤', actor: 'system' as const, durationMs: workedMs || undefined },
				...(resume ? [{ ...this.taskEventBase(runtime, issueKey), kind: 'message', summary: '앙상블이 다시 켜져 멈춘 작업을 이어서 함', actor: 'system' as const }] : []),
			], false);
			if (!resume) {
				await this.notice(runtime, asks ? 'info' : 'warning', asks
					? '앙상블이 다시 켜졌습니다. 질문에 답하면 멈춘 작업을 이어서 합니다.'
					: record.hidden
					? '앙상블이 꺼지며 작업이 멈췄습니다. 숨긴 세션이라 이어서 하지 않았습니다. 메시지를 보내면 이어서 합니다.'
					: `앙상블이 꺼지며 멈춘 작업을 ${open.resumes}번 이어서 했지만 끝나지 않아 더는 이어 가지 않습니다. 메시지를 보내면 이어서 합니다.`);
				this.changed(true, true);
				continue;
			}
			// 이어 하라는 글까지 순서를 기다리다 또 꺼졌으면 그 글을 그대로 다시 넘긴다 (켤 때마다 겹겹이 싸이지 않게).
			const text = open.held && lost?.startsWith(RESTARTED) ? lost : [
				RESTARTED,
				'대화 기록을 보고 멈춘 곳부터 이어서 끝내세요. 이미 끝낸 단계는 다시 하지 말고, 마지막에 실행하던 명령이 끝났는지 먼저 확인하세요.',
				...(lost ? ['', '받은 지시:', lost] : []),
				...(unread.length ? ['', '작업 중에 받았지만 아직 읽지 못했을 수 있는 메시지:', ...unread.map(entry => `- ${entry.text}`)] : []),
			].join('\n');
			await this.notice(runtime, 'info', '앙상블이 다시 켜져 멈춘 작업을 이어서 합니다.');
			try {
				// 바빠질 때 이어 간 횟수가 이어지도록 먼저 적어 둔다.
				// 순서를 기다리느라 시작하지 못한 차례는 이어 간 것이 아니다.
				record.openTurn = { startedAt: Date.now(), resumes: open.held ? open.resumes : open.resumes + 1 };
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

	/** 공급자 대화가 생기기 전에 넘겼거나 순서를 기다리느라 아직 넘기지 않아, 이어 할 때 에이전트가 모르는 지시. 넘긴 글을 적기 전 판에서 멈췄으면 마지막 지시로 본다. */
	lostInstruction(runtime: IRuntime, entries: readonly SessionEntry[]): string | undefined {
		const record = runtime.record;
		return record.providerSessionId ? record.unheard
			: record.unheard ?? entries.findLast((entry): entry is IUserEntry => entry.type === 'user' && !entry.quick)?.text;
	}

	/** 항상 깨어 있게 한 세션을 깨운다. 실패는 대화에 알림으로만 남긴다. */
	private wakeQuietly(runtime: IRuntime): void {
		if (!this.runtimes.has(runtime.record.id) || runtime.record.hidden || !this.stayAwake(runtime) || runtime.record.kind === SessionKind.Codex || runtime.process?.alive || runtime.state === 'busy') {
			return;
		}
		if (this.cliReplacing(runtime.record.kind)) {
			// CLI 를 바꾸는 중이다. 끝난 뒤 다시 깨운다.
			void this.cliReady(runtime.record.kind).then(() => this.wakeQuietly(runtime));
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
	changed(save = true, now = false): void {
		this.snapshotScheduler.start();
		if (now) {
			this.saveScheduler.close();
			this.saveNow();
		} else if (save) {
			this.saveScheduler.start();
		}
	}

	saveNow(strict = false): void {
		const state: IStoredState = {
			...this.modules.store(),
			version: 1,
			sessions: [...this.runtimes.values()].map(runtime => ({
				...runtime.record,
				unheardFiles: runtime.record.unheardFiles && storedFiles(runtime.record.unheardFiles),
				openQuestions: runtime.pendingQuestions.size ? [...runtime.pendingQuestions] : undefined,
				answered: runtime.record.answered?.length ? runtime.record.answered : undefined,
				// 붙인 그림은 이미 파일로 저장해 두었으니 경로만 남긴다.
				queued: storedMessages(runtime.queued), held: storedMessages(runtime.held),
			})),
			recentFolders: this.recentFolders,
			sessionDefaults: this.sessionDefaults,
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

	historyPath(sessionId: string): string {
		return join(this.options.historyDir, `${sessionId}.jsonl`);
	}

	/** 대화 항목을 이력 파일에 덧붙인다. 곧바로(다음 이벤트 루프 차례에) 디스크에 닿는다. */
	private persist(runtime: IRuntime, op: 'add' | 'update', entry: SessionEntry): void {
		this.appender.append(this.historyPath(runtime.record.id), JSON.stringify({ op, entry }) + '\n');
	}

	loadEntries(runtime: IRuntime): Promise<SessionEntry[]> {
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
			// 답이 이력에 적히기 전에 꺼졌으면 다시 물은 것이다. 두 번 넘기지 않는다.
			if (runtime.record.answered) { runtime.record.answered = runtime.record.answered.filter(id => !open.has(id)); }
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
			id: record.id, kind: record.kind, name: record.name, cwd: record.cwd, mainFolder: record.mainFolder, order: record.order,
			model: record.model, modelInUse: modelDisplayName(record.liveModel), effort: record.effort, permissionMode: record.permissionMode, autoCompact: record.autoCompact, issueKey: record.issueKey,
			providerSessionId: record.providerSessionId, state: this.sessionState(runtime), keepAwake: record.keepAwake, hidden: record.hidden,
			createdAt: record.createdAt, lastActivityAt: record.lastActivityAt, lastActivity: record.lastActivity, usage: record.usage,
			pendingQuestions: runtime.pendingPermissions.size + runtime.pendingQuestions.size,
			pendingSettings: runtime.pendingSettings.size ? [...runtime.pendingSettings] : undefined,
			errorMessage: runtime.errorMessage, turnStartedAt: runtime.turnStartedAt, work: record.work,
			baseName: record.baseName && record.baseName !== record.name ? record.baseName : undefined,
			helperOf: record.helperOf, helperTask: record.helperTask, origin: record.origin,
			stalled: this.isStalled(runtime) || undefined,
			throttled: !!runtime.holding || undefined,
			askedByUser: record.askedByUser,
			limitResumeAt: record.limitStop && this.use('resume') ? this.limitResumeAt(record.limitStop) : undefined,
			reviewer: record.reviewer ? { role: record.reviewer.role, scope: record.reviewer.scope, since: record.reviewer.since } : undefined,
			workingFor: this.workingFor(record), reviews: record.reviewer ? [...new Set(this.activeReviews(runtime).map(item => item.issueKey))] : undefined, cleanup: this.cleaning(record) || undefined,
			queuedHelpers: record.helperQueue?.length ? record.helperQueue.map(task => ({ title: task.title, issueKey: task.forTask ?? task.issueKey })) : undefined,
		};
	}

	/** 일감을 맡지 않는 리뷰어와 그 도우미가 지금 돕고 있는 일감. */
	workingFor(record: IStoredSession): string | undefined {
		if (record.reviewer) { return record.reviews?.findLast(item => !item.closed)?.issueKey; }
		return record.issueKey ? undefined : record.forTask ?? record.instructedBy?.issueKey;
	}

	// ---- 리뷰 요청 (규칙: common/taskReview.ts) ----

	/** 이 리뷰어의 도우미 가운데 아직 일하는 것이 있다. match: 그 도우미가 맡은 요청·일감. 한도로 멈춘 도우미는 세지 않는다. */
	private reviewHelping(reviewerId: string, match: (item: { readonly forTask?: string; readonly reviewId?: number }) => boolean): boolean {
		return !!this.runtimes.get(reviewerId)?.record.helperQueue?.some(match)
			|| [...this.runtimes.values()].some(({ record, state }) => record.helperOf === reviewerId && !record.helperDone && match(record) && (!record.limitStop || state === 'busy'));
	}

	/** 리뷰어가 지금 보고 있는 요청. 리뷰어가 쉬면 도우미가 아직 보고 있는 것만이다. 한도로 멈춘 리뷰어는 보고 있지 않다. */
	private activeReviews(runtime: IRuntime): IReviewRequest[] {
		const { record } = runtime;
		if (!record.reviewer || record.hidden) { return []; }
		const working = runtime.state === 'busy' || (!record.limitStop && !record.turnFailed && (runtime.queued.length > 0 || runtime.pendingQuestions.size > 0 || runtime.pendingPermissions.size > 0));
		return (record.reviews ?? []).filter(item => !item.closed && (working || this.reviewHelping(record.id, helper => helper.reviewId === item.id)));
	}

	/** 이 일감이 요청한 리뷰를 리뷰어나 그 도우미가 아직 보고 있다. */
	reviewPending(issueKey: string): boolean {
		return [...this.runtimes.values()].some(runtime => !!runtime.record.reviewer
			&& (this.activeReviews(runtime).some(item => item.issueKey === issueKey) || this.reviewHelping(runtime.record.id, helper => helper.forTask === issueKey)));
	}

	/** 이 일감에서 아직 누가 일한다: 요청한 리뷰를 보는 중이거나, 일감을 든 세션이 일하는 중. except: 이 세션은 빼고 본다. */
	teamWorking(issueKey: string, except?: IRuntime): boolean {
		return this.reviewPending(issueKey) || [...this.runtimes.values()].some(runtime => runtime !== except && runtime.record.issueKey === issueKey
			&& runtime.state === 'busy' && !runtime.compacting && !runtime.record.hidden && !runtime.record.helperDone);
	}

	/**
	 * 화면과 엔진이 함께 쓰는 일감 상태. 에이전트가 검토로 기록했어도 아직 누가 일하면 진행이고, 남은 일이 끝나면 검토가 된다.
	 * 사용자가 직접 검토로 옮긴 일감은 그대로 검토다. except: 이 세션이 하는 일은 빼고 본다.
	 */
	taskStatus(key: string, except?: IRuntime): TaskStatus | undefined {
		const status = this.journal.statusOf(key);
		return status === 'review' && this.teamWorking(key, except) && !this.journal.reviewedByUser(key) ? 'doing' : status;
	}

	/** 검토로 기록했지만 진행으로 보이는 일감에 새 말(지시·판정)이 왔다. 기록도 진행으로 되돌려, 그 말대로 한 뒤에 다시 검토로 간다. */
	private async reopen(key: string, to?: IRuntime): Promise<void> {
		for (const runtime of this.runtimes.values()) {
			if (runtime === to || (runtime.record.issueKey === key && !this.isHelper(runtime))) { runtime.record.handedOver = key; }
		}
		await this.journal.append({ issueKey: key, kind: 'status', summary: '아직 하는 일이 있어 진행으로 되돌림', status: 'doing', actor: 'system' });
	}

	/** 세션 사이의 글로 리뷰 요청을 열고 닫는다. key: 받는 세션이 이 답을 받을 일감. */
	private noteReview(to: IRuntime, from: { readonly id: string; readonly name: string }, text: string, key: string | undefined): void {
		const sender = this.runtimes.get(from.id);
		if (!sender) { return; }
		if (to.record.reviewer) {
			if (sender.record.issueKey) { to.record.reviews = openReview(to.record.reviews ?? [], sender.record.issueKey, from, text); }
			return;
		}
		const reviewer = sender.record.reviewer ? sender : sender.record.helperOf ? this.runtimes.get(sender.record.helperOf) : undefined;
		if (!key || !reviewer?.record.reviewer || !givesVerdict(text)) { return; }
		const open = (reviewer.record.reviews ?? []).filter(item => !item.closed && item.issueKey === key);
		// 여럿이 나눠 본 리뷰는 리뷰어가 모아서 판정한다. 혼자 맡은 도우미의 판정은 그것이 끝이다. «1/2» 처럼 제 몫만 판정했으면 나머지는 리뷰어가 본다.
		const done = sender === reviewer ? open.find(item => !this.reviewHelping(reviewer.record.id, helper => helper.reviewId === item.id))
			: /\d\s*\/\s*\d/.test(text.trimStart().split('\n', 1)[0]!) ? undefined : open.find(item => item.id === sender.record.reviewId && item.helpers === 1);
		if (done) {
			reviewer.record.reviews = reviewer.record.reviews!.map(item => item === done ? { ...item, closed: true } : item);
			this.changed();
		}
	}

	/** 리뷰어가 차례를 마치고 쉰다. 도우미가 보고 있지 않은 요청은 끝난 것이다. 하던 차례에 온 요청은 다음 차례에 읽을 수 있어 한 번 넘긴다. */
	private settleReviews(runtime: IRuntime, turnAt: number): void {
		const { record } = runtime;
		if (!record.reviews?.some(item => !item.closed) || runtime.queued.length || runtime.pendingQuestions.size || runtime.pendingPermissions.size) { return; }
		record.reviews = record.reviews.map(item => item.closed || this.reviewHelping(record.id, helper => helper.reviewId === item.id) ? item
			: item.id > turnAt && !item.carried ? { ...item, carried: true } : { ...item, closed: true });
		this.changed();
	}

	/**
	 * 세션들의 상태가 바뀌었다. 리뷰나 함께 하던 세션이 끝나기를 기다리던 일감을 검토로 옮기고,
	 * 검토로 기록했지만 아직 누가 일하는 일감이 달라졌으면 일감 목록을 다시 알린다 (getTasks).
	 */
	private followTeams(): void {
		if (!this.turnsResumed) { return; }
		const keys = new Set<string>();
		for (const runtime of this.runtimes.values()) {
			const { record } = runtime;
			const key = record.issueKey;
			if (key && this.waitIsOver(runtime)) {
				record.finishWaits = undefined;
				this.finishWaited(runtime, key).catch(error => this.options.log(`기다리던 일감 끝내기 실패: ${error}`));
			}
			for (const item of [key, record.forTask, ...(record.reviews ?? []).filter(review => !review.closed).map(review => review.issueKey)]) {
				if (item) { keys.add(item); }
			}
		}
		const shown = [...keys].filter(key => this.journal.statusOf(key) === 'review' && this.taskStatus(key) === 'doing').sort().join();
		if (shown !== this.shownDoing) {
			this.shownDoing = shown;
			this.taskWakeScheduler.start(); // 이제 검토로 보이는 일감의 완료 보고를 알린다 (publishFinished)
			this.tasksSignal.send();
		}
	}

	/** 담당은 다 끝내고 쉬며 다른 세션만 기다리던 일감에서, 이제 기다릴 것이 없다. */
	private waitIsOver(runtime: IRuntime): boolean {
		const { record } = runtime;
		return record.finishWaits === record.issueKey && runtime.state !== 'busy' && !runtime.endingTurn && !runtime.queued.length && !this.awaitsAnswers(runtime) && !runtime.pendingPermissions.size
			&& !record.turnFailed && !record.limitStop && this.taskDone(runtime) && !this.teamLeft(runtime);
	}

	/** 기다리던 일감을 검토로 옮긴다. 기록만 한 마지막 글이 완료 보고가 되므로, 결과 화면이 없으면 찾아 붙이거나 한 번 더 달라고 한다. */
	private async finishWaited(runtime: IRuntime, key: string): Promise<void> {
		const { record } = runtime;
		const evidence = this.use('evidence');
		const index = this.reports.findIndex(report => report.id === record.work?.reportId && report.kind === 'done');
		const report = this.reports[index];
		if (evidence && report && isLocalTaskKey(key)) {
			const files = await this.withResultFiles(runtime, report.files ?? []);
			record.finishWaits = key;
			if (!this.waitIsOver(runtime)) { return; } // 찾는 사이 새 차례나 다른 세션의 일이 시작됐다. 그것이 끝나면 다시 본다.
			record.finishWaits = undefined;
			if (evidence.lacksEvidence(runtime, report.body ?? report.text, files)) { await evidence.askEvidence(runtime); return; }
			this.reports = this.reports.map(item => item.id === report.id ? { ...item, files: files.length ? files : undefined } : item);
		}
		this.closeTask(runtime);
	}

	/**
	 * 이 담당이 끝냈어도 일감에 남은 일이 있다: 리뷰나 다른 세션이 일하는 중이거나, 함께 든 세션이 사용자의 답을 기다리거나,
	 * 나중에 지시받은 담당에게 남은 단계·기다리는 답이 있다 (먼저 지시받은 담당이 두고 간 단계는 보지 않는다).
	 */
	private teamLeft(runtime: IRuntime): boolean {
		const key = runtime.record.issueKey;
		const at = (other: IRuntime) => other.record.work?.instructionAt ?? 0;
		return !!key && (!this.turnsResumed || this.teamWorking(key, runtime) || [...this.runtimes.values()].some(other => other !== runtime && other.record.issueKey === key && !this.isHelper(other) && !other.record.reviewer && !other.record.hidden
			&& (this.awaitsAnswers(other) || other.pendingPermissions.size > 0
				|| (at(other) > at(runtime) && ((stepProgress(this.openSteps(other)) ?? 100) < 100 || other.queued.length > 0 || !!other.record.limitStop || this.awaitsHelpers(other) || this.awaitsPeer(other))))));
	}

	/** 한도로 멈춘 세션을 이어서 할 때. */
	limitResumeAt(stop: { readonly at: number; readonly resetsAt?: number }): number {
		return (stop.resetsAt ?? stop.at + LIMIT_UNKNOWN_WAIT_MS) + (this.options.limitGraceMs ?? 60_000);
	}

	/**
	 * 끝나지 않은 일감을 든 채 멈춘 세션인지. 한도로 멈췄거나, 지난 차례가 오류로 끝나지 못했는데 그 일감이 아직 끝나지 않았다.
	 * 사용자가 멈춘 세션, 답을 기다리는 세션, 도우미 일을 마친 세션은 깨우지 않는다.
	 */
	isStalled(runtime: IRuntime): boolean {
		const record = runtime.record;
		// 검토를 기다리는 일감은 멈춘 것이 아니지만, 검토 피드백을 고치다 멈춘 것은 이어서 해야 한다.
		if ((this.inReview(runtime) && !this.fixesFeedback(runtime)) || record.hidden || runtime.resuming || runtime.state === 'busy' || runtime.pendingPermissions.size || runtime.pendingQuestions.size) {
			return false;
		}
		// 차례가 오류로 끝나면 줄 선 메시지도 멈춘다. 그 밖의 줄은 곧 넘어간다.
		return (!!record.limitStop && !this.finishedWork(runtime)) || (runtime.queued.length ? !!record.turnFailed && !runtime.endingTurn : this.failedOpenTask(runtime));
	}

	/** 지난 차례가 오류로 끝나지 못했고 그 일감이 아직 끝나지 않았다. */
	failedOpenTask(runtime: IRuntime): boolean {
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

	snapshot(): ISessionHubSnapshot {
		const sessions = [...this.runtimes.values()].map(runtime => this.toSession(runtime))
			.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
		return {
			sessions,
			liveProcesses: this.liveProcesses(),
			maxLiveProcesses: MAX_LIVE_PROCESSES,
			sessionDefaults: this.sessionDefaults,
			// 아래는 모듈의 것이다. 모듈이 꺼져 있으면 이 값으로 보인다.
			bus: { running: false, stateDir: this.options.busStateDir, error: undefined, externalSessions: [] },
			throttle: false, idleCleanupMs: 0, contextOptimization: PLAIN_STYLE, economy: { enabled: false }, usageRouting: { ...DEFAULT_USAGE_ROUTING, enabled: false }, folderSettings: { rules: [] }, cliUpdates: [],
			...this.modules.snapshot(),
			dataUnmoved: this.options.dataUnmoved,
			modelKeys: { [SessionKind.Claude]: this.claudeModels.key, [SessionKind.Codex]: this.codexModels.key },
		};
	}

	runtime(sessionId: string): IRuntime {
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

	async getHistory(sessionId: string): Promise<SessionEntry[]> {
		await this.ready;
		return [...await this.loadEntries(this.runtime(sessionId))];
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

	newEntryId(): string {
		return `e-${Date.now().toString(36)}-${(this.entryCounter++).toString(36)}`;
	}

	async addEntry(runtime: IRuntime, entry: SessionEntry, persist = true): Promise<void> {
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
	addStreamEntry(runtime: IRuntime, entry: SessionEntry, persist: boolean): Promise<void> {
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

	updateEntry(runtime: IRuntime, entryId: string, update: (entry: SessionEntry) => SessionEntry, persist: 'add' | 'update' | false): SessionEntry | undefined {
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

	notice(runtime: IRuntime, level: 'info' | 'warning' | 'error', text: string): Promise<void> {
		return this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'notice', level, text });
	}

	touch(runtime: IRuntime, activity?: string): void {
		runtime.record.lastActivityAt = Date.now();
		if (activity !== undefined) {
			runtime.record.lastActivity = activity;
		}
	}

	// ---- 지금 하는 일 ----

	setWork(runtime: IRuntime, patch: Partial<ISessionWork>): void {
		runtime.record.work = { ...runtime.record.work, ...patch };
		this.changed();
	}

	/**
	 * 새 지시를 받았다. 지난 작업의 단계·말·보고는 지운다. 지난 보고는 보고 모음에 남아 있다.
	 * peer: 다른 세션의 글이다. «아직» 이라는 답만 되풀이해 받아도 부르기가 끝없이 이어지지 않게, 이어서 하라고 부른 총 횟수는 남긴다.
	 */
	newInstruction(runtime: IRuntime, instruction: string, peer = false): void {
		const { nudge } = runtime.record;
		runtime.record.work = { instruction, instructionAt: Date.now() };
		runtime.record.instructedBy = undefined;
		runtime.record.finishWaits = undefined;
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
				this.setWork(runtime, { task: status.task, steps: status.steps, taskAt: Date.now(), byStatus: true });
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
				this.setWork(runtime, { task: todos.task, steps: todos.steps, taskAt: Date.now(), byStatus: undefined });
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
	leftOpen(runtime: IRuntime, key: string | undefined): key is string {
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
	recordTask(runtime: IRuntime, title: string, make: (issueKey: string) => readonly TaskEventInit[] | Promise<readonly TaskEventInit[]>, create = true, alias?: string): Promise<void> {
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
		this.keepUnheard(record, text, input.attachments);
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
	sendInPlace(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], activity: string): void {
		const process = this.ensureProcess(runtime);
		const starts = runtime.state !== 'busy';
		this.setState(runtime, 'busy');
		this.touch(runtime, activity);
		this.handOver(runtime, process, text, attachments, { starts });
		this.changed(true, true);
	}

	/**
	 * 에이전트에 글을 넘긴다. 차례를 여는 글(starts)은 PC 리소스가 빠듯하면 붙들어 두고, 순서가 오면 startHeld 가 넘긴다 (resources 모듈).
	 * 붙든 세션도 '작업 중' 이라 줄 세우기·이어 하기·일감 기록은 그대로다. 그사이 받은 글은 뒤에 붙여 함께 넘긴다.
	 * kept: 부른 쪽이 이미 unheard 에 적었다.
	 */
	handOver(runtime: IRuntime, process: IAgentProcess, text: string, attachments: readonly ISessionAttachment[], { starts = false, noticeKey, kept = false }: { readonly starts?: boolean; readonly noticeKey?: string; readonly kept?: boolean } = {}): void {
		const { record } = runtime;
		const holds = !!runtime.holding || (starts && !isConversationCommand(text) && !!this.use('resources')?.holds(runtime));
		const item = { text: this.turnText(runtime, text), attachments, noticeKey };
		if (!holds) {
			process.send(item.text, attachments, noticeKey);
			return;
		}
		// 기다리다 멈추거나 꺼져도 다음에 넘길 수 있게 적어 둔다.
		const left = runtime.holding?.left ?? (kept ? {} : { unheard: record.unheard, unheardFiles: record.unheardFiles });
		if (!kept) { this.keepUnheard(record, text, attachments); }
		if (record.sendingHelperId && runtime.queued[0]?.helperId === record.sendingHelperId) {
			// 도우미 결과도 받은 것으로 치고 줄에서 뺀다. 줄에 두면 중단할 때 버려지고, 껐다 켜면 그사이 덧붙인 말과 따로 간다.
			runtime.queued.shift();
			record.sendingHelperId = undefined;
		}
		runtime.holding = { since: runtime.holding?.since ?? Date.now(), left, items: [...runtime.holding?.items ?? [], item] };
		if (record.openTurn) { record.openTurn = { ...record.openTurn, held: true }; }
		this.changed(true, true);
	}

	/** 에이전트가 아직 듣지 못한 글과 첨부를 적어 둔다. 듣지 못한 채 멈추거나 꺼지면 다음 말과 함께 간다 (takeUnheard). */
	private keepUnheard(record: IStoredSession, text: string, files: readonly ISessionAttachment[]): void {
		record.unheard = [record.unheard, text.trim() ? text : '(글 없이 첨부만 보냄)'].filter(Boolean).join('\n\n');
		if (files.length) { record.unheardFiles = [...record.unheardFiles ?? [], ...files]; }
	}

	/** 앞서 넘긴 글을 에이전트가 듣기 전에 멈췄으면 그 글과 첨부를 앞에 붙인다. 이 말만 넘기면 무엇을 하던 중인지 모른다. */
	private takeUnheard(record: IStoredSession, text: string, attachments: readonly ISessionAttachment[]): [string, readonly ISessionAttachment[]] {
		const { unheard: before, unheardFiles: files = [] } = record;
		if (!before || isConversationCommand(text)) { return [text, attachments]; }
		record.unheard = undefined;
		record.unheardFiles = undefined;
		return [text.includes(before) ? text : `[앞서 받았지만 아직 전하지 못한 말]\n${before}\n\n[이어서 받은 말]\n${text}`, [...files, ...attachments]];
	}

	/** 붙들어 둔 글을 넘겨 차례를 시작한다. 기다린 시간은 일한 시간으로 세지 않는다. */
	startHeld(runtime: IRuntime): void {
		const { holding, record } = runtime;
		if (!holding) { return; }
		runtime.holding = undefined;
		runtime.turnStartedAt = Date.now();
		if (record.openTurn) { record.openTurn = { ...record.openTurn, startedAt: runtime.turnStartedAt, held: undefined }; }
		try {
			// 기다리는 사이 바꾼 권한·일감으로 시작한다. Claude 는 돌고 있는 프로세스에 바로 바꿔 두었다.
			if (runtime.restartWhenIdle && record.kind === SessionKind.Codex) { this.replaceProcess(runtime); }
			const process = this.ensureProcess(runtime, holding.items[0].noticeKey);
			const known = !!record.providerSessionId;
			if (!known) { this.turnText(runtime, ''); } // 붙들린 사이 기능을 켜거나 껐으면 지시문이 달라졌다. 새로 띄운 것으로 다시 적는다.
			this.touch(runtime, '요청 전달');
			for (const item of holding.items) { process.send(item.text, item.attachments, item.noticeKey); }
			// 앞서 멈춰 아직 못 넘긴 글이 이 차례에 들어 있지 않으면 다음 말과 함께 가게 남긴다. 새 대화면 대화가 생길 때 지운다 (init).
			if (known) { ({ unheard: record.unheard, unheardFiles: record.unheardFiles } = holding.left); }
		} catch (error) {
			void this.onTurnEnd(runtime, false, 0, (error as Error).message).catch(failure => this.options.log(String(failure)));
		}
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
		const key = runtime.record.issueKey;
		// 담당의 일은 끝났지만 리뷰 등이 남았다. 그것이 끝나면 검토로 옮긴다 (followTeams).
		runtime.record.finishWaits = !finishing && key && this.taskDone(runtime) && this.teamLeft(runtime) ? key : undefined;
		if (finishing) {
			this.closeTask(runtime);
		}
	}

	/** 이번 지시 뒤에 에이전트가 알린 단계. 알린 적이 없으면 undefined. */
	openSteps(runtime: IRuntime): readonly IWorkStep[] | undefined {
		const work = runtime.record.work;
		// 버스를 끄면 work_status 로 알린 단계를 끝냄으로 바꿀 길이 없다. 단계를 알리지 않은 세션처럼 본다.
		if (work?.byStatus && !this.use('bus')) { return undefined; }
		return work && (work.taskAt ?? -1) >= (work.instructionAt ?? 0) ? work.steps : undefined;
	}

	/** 담당 세션이 맡긴 도우미가 아직 일하거나, 그 결과를 아직 받지 못했다. */
	awaitsHelpers(runtime: IRuntime): boolean {
		const record = runtime.record;
		return this.helpersWorking(record.id, record.issueKey)
			|| runtime.queued.some(item => item.helperId && item.helperId !== record.sendingHelperId && !this.leftOpen(runtime, item.homeKey));
	}

	/** 이번 지시 뒤에 다른 세션에 보내고 아직 답을 받지 못했다. */
	awaitsPeer(runtime: IRuntime): boolean {
		const record = runtime.record;
		return !!record.awaitingPeerAt && record.awaitingPeerAt >= (record.work?.instructionAt ?? 0);
	}

	/** 이 차례의 보고로 일감이 끝난다: 담당이 할 일을 다 했고, 요청한 리뷰와 함께 하던 세션의 일도 끝났다. */
	private finishesTask(runtime: IRuntime): boolean {
		return this.taskDone(runtime) && !this.teamLeft(runtime);
	}

	/** 하는 중에 온 도우미·리뷰어의 답이 줄 서 있다 (Codex). 다음 차례에 그 답까지 보고 끝낸다. 먼저 검토로 가면 답이 줄에 갇힌다. */
	private answerQueued({ queued, record }: IRuntime): boolean {
		return queued.some(item => item.keepTask && !item.noticeKey && !!item.homeKey && item.homeKey === record.issueKey);
	}

	/** 담당이 할 일은 다 했다: 알린 단계를 모두 끝냈거나 피드백을 고쳤고, 기다리는 도우미나 아직 읽지 않은 답이 없다. */
	private taskDone(runtime: IRuntime): boolean {
		const record = runtime.record;
		const progress = stepProgress(this.openSteps(runtime));
		const fixing = !!record.issueKey && this.journal.fixingFeedback(record.issueKey);
		const handed = !!record.issueKey && record.handedOver === record.issueKey;
		return !(fixing && runtime.queued.some(item => item.feedbackKey === record.issueKey)) && !(handed && runtime.queued.length)
			&& (progress === 100 || ((fixing || handed) && progress === undefined)) && !record.helperOf && !this.awaitsHelpers(runtime) && !this.answerQueued(runtime)
			&& !(record.awaitingReview && this.awaitsPeer(runtime));
	}

	/** 담당 세션이 보고를 마친 일감을 검토로 옮긴다. 앞서 남긴 사건 뒤에 세어 이 차례의 시간까지 넣는다. */
	closeTask(runtime: IRuntime): void {
		const key = runtime.record.issueKey;
		if (this.teamLeft(runtime)) { runtime.record.finishWaits = key; return; }
		const fixing = !!key && this.journal.fixingFeedback(key);
		if (runtime.record.handedOver === key) { runtime.record.handedOver = undefined; }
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
		const handed = !!record.issueKey && this.journal.statusOf(record.issueKey) === 'review';
		if (this.finishesTask(runtime) || (handed && this.taskStatus(record.issueKey!, runtime) === 'review')) {
			return false;
		}
		// 사용자의 말에 단계를 알리지 않고 답한 차례는 시킨 일의 중간 글이 아니라 물은 것의 답이다. 도우미가 일하는 중이어도 알린다.
		if (record.askedByUser && !this.openSteps(runtime)) {
			return false;
		}
		// 이 책임을 모르던 버전에서 받은 지시는 이어 하라고 부르지 않으므로 (dutySince) 단계가 남았어도 알린다.
		const left = (stepProgress(this.openSteps(runtime)) ?? 100) < 100 && (record.work?.instructionAt ?? 0) >= (this.use('duty')?.dutySince ?? Infinity);
		// 다른 세션의 답을 기다리는 글은 나중에 완료 보고로 알릴 길이 있을 때만 남겨 둔다. 일감이 없거나 앙상블이 검토로 옮기지 않는 일감(Jira)이면 지금 알린다.
		const local = !!record.issueKey && isLocalTaskKey(record.issueKey);
		// 검토로 넘겼지만 리뷰 등이 남아 진행으로 보인다. 검토로 보일 때 완료 보고로 알린다 (publishFinished).
		return handed || this.awaitsHelpers(runtime) || (local && this.answerQueued(runtime)) || (this.awaitsPeer(runtime) && local) || (local && this.taskDone(runtime) && this.teamLeft(runtime)) || left;
	}

	/** 이 일감을 가장 나중에 지시받은 담당인가. 인계했거나 여럿이 함께 들고 있으면 앞 담당은 부르지 않고, 그 마지막 글도 완료 보고로 알리지 않는다. */
	isCurrentOwner(runtime: IRuntime): boolean {
		const at = (other: IRuntime) => other.record.work?.instructionAt ?? 0;
		return ![...this.runtimes.values()].some(other => other !== runtime && other.record.issueKey === runtime.record.issueKey
			&& !this.isHelper(other) && !other.record.reviewer && !other.record.hidden && at(other) > at(runtime));
	}

	/** 일감이 검토로 넘어갔다. 담당이 알리지 않고 둔 마지막 글이 있으면 그것이 완료 보고다. */
	private publishFinished(): void {
		if (!this.turnsResumed) { return; }
		for (const runtime of this.runtimes.values()) {
			const { id, issueKey, reviewer } = runtime.record;
			// 하는 중이면 그 차례를 마치는 글이 완료 보고가 된다.
			if (!issueKey || reviewer || runtime.state === 'busy' || this.isHelper(runtime) || this.journal.statusOf(issueKey) !== 'review' || !this.isCurrentOwner(runtime)) { continue; }
			if (this.taskStatus(issueKey) !== 'review') { // 아직 진행으로 보인다. 스냅숏 사이에 끝나도 followTeams 가 달라진 것을 알게 적어 둔다.
				if (!this.shownDoing.split(',').includes(issueKey)) { this.shownDoing += `,${issueKey}`; }
				continue;
			}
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

	/** 글에 쓰는 일감 이름: AI-12 「로그인 화면」. */
	taskLabel(key: string): string {
		const title = this.journal.titleOf(key);
		return title ? `${key} 「${oneLine(title, 80)}」` : key;
	}

	/** 일감이 지금 끝난다면 남길 총합: 총 작업 시간, 에이전트마다 일한 시간의 합, 참여한 에이전트 수. */
	async taskTotals(issueKey: string): Promise<Pick<TaskEventInit, 'workMs' | 'agentMs' | 'agentCount'>> {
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

	taskEventBase(runtime: IRuntime, issueKey: string) {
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
	mentionedTask(runtime: IRuntime | undefined, text: string): string | undefined {
		return mentionedTaskKeys(text).find(candidate => candidate !== runtime?.record.issueKey && this.journal.statusOf(candidate) !== undefined);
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
	helpersWorking(sessionId: string, issueKey?: string): boolean {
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
		this.sessionChanged(runtime);
		this.changed(true, true);
	}

	/**
	 * 지시를 받을 일감과 대화를 정한다 (바꾸지는 않는다).
	 * - 일감: 글에 적힌 다른 일감, 아니면 지금 일감. 지금 일감이 끝났으면 떠난다.
	 * - 대화: 끝난 일감의 대화는 이어 쓰지 않는다. 앞서 하던 일감으로 돌아왔으면 그때의 대화, 아니면 빈 대화로 시작한다.
	 *   끝나지 않은 일감의 대화는 그대로 쓴다. 다른 일감을 말만 했을 수 있어, 글이 그 일감 키로 시작할 때만 그 대화로 바꾼다.
	 *   압축처럼 대화를 다루는 명령은 끝난 일감의 대화에도 그대로 한다.
	 */
	turnTarget(runtime: IRuntime, text: string, turn: IUserTurn): ITurnTarget {
		const record = runtime.record;
		if (this.isHelper(runtime) || record.reviewer) {
			return { issueKey: record.issueKey };
		}
		if (isConversationCommand(text)) {
			return { issueKey: this.finishedWork(runtime) ? undefined : record.issueKey };
		}
		const mentioned = !turn.adopt ? undefined : !turn.adoptKey ? this.mentionedTask(runtime, text) : turn.adoptKey === record.issueKey ? undefined : turn.adoptKey;
		if (turn.answering) {
			return { issueKey: mentioned ?? record.issueKey }; // 물어본 대화에 답한다.
		}
		const issueKey = mentioned ?? (this.finishedWork(runtime, text) ? undefined : record.issueKey);
		const current = record.conversationKey;
		const saved = issueKey ? record.conversations?.[issueKey] : undefined;
		let stays: boolean;
		if (current === issueKey) {
			stays = true;
		} else if (saved && saved.id === record.providerSessionId) {
			stays = true; // 두 일감을 한 대화에서 했다.
		} else if (current) {
			stays = this.journal.statusOf(current) !== 'done' && !(saved && (turn.adoptKey ?? addressedTaskKey(text)) === issueKey);
		} else {
			stays = !saved;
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
		record.unheardFiles = undefined;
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
		record.answered = undefined;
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
	setAlias(runtime: IRuntime, alias: string): void {
		const record = runtime.record;
		const name = normalizeAlias(alias);
		if (record.nameLocked || !name || name === record.name) {
			return;
		}
		record.baseName ??= record.name;
		record.name = name;
		this.sessionChanged(runtime);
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
	async withResultFiles(runtime: IRuntime, files: readonly IReportFile[], max = MAX_BORROWED_FILES, issueKey = runtime.record.issueKey): Promise<readonly IReportFile[]> {
		if (!issueKey || files.some(isResultFile)) {
			return files;
		}
		const earlier = this.reports.filter(report => report.quiet && report.kind === 'done' && report.issueKey === issueKey && report.ts >= (runtime.record.askedAt ?? 0)).reverse().flatMap(report => report.files ?? []).filter(isResultFile);
		const found = await this.existingFiles(runtime, [...new Set(earlier.map(file => file.path))].slice(0, max));
		return [...files, ...found].slice(0, MAX_REPORT_FILES);
	}

	/** 지금 있는 파일만 고른다. 비밀 자리와 다른 컴퓨터의 경로는 뺀다. */
	async existingFiles(runtime: IRuntime, candidates: readonly string[]): Promise<IReportFile[]> {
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
	addReport(report: Omit<IStoredReport, 'id' | 'ts'>): ISessionReport {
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
	textReport(text: string, files: readonly IReportFile[]): Pick<IStoredReport, 'text' | 'body' | 'long' | 'files'> {
		const clean = text.replace(/\r\n/g, '\n').trim();
		const head = excerpt(clean);
		const long = head !== clean;
		return { text: head, body: long ? clean.slice(0, REPORT_BODY_CHARS) : undefined, long: long || undefined, files: files.length ? files : undefined };
	}

	saveReportsNow(strict = false): void {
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
			this.sessionChanged(runtime);
		}
		this.changed(turnChanged, turnChanged);
	}

	// ---- 세션 ----

	async createSession(options: ICreateSessionOptions): Promise<ISessionHubSession> {
		await this.ready;
		const runtime = await this.createOwned(options, { rememberFolder: true });
		return this.toSession(runtime);
	}

	/** 세션을 만든다. 관리창이 알아서 만들거나 도우미로 만드는 세션은 최근 폴더 목록을 건드리지 않는다. */
	async createOwned(options: ICreateSessionOptions, extra: { readonly rememberFolder: boolean; readonly origin?: 'dispatch' | 'helper'; readonly helperOf?: string; readonly helperTask?: string; readonly handoffInstruction?: string }): Promise<IRuntime> {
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
		this.sessionChanged(runtime);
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
				await this.use('reviewer')?.setReviewer(runtime, null);
			}
			record.hidden = options.hidden;
			if (record.hidden) {
				runtime.process?.stop();
				// 순서를 기다리던 차례는 끌 것이 없어 스스로 끝나지 않는다. 숨은 채 나중에 시작하지 않게 여기서 닫는다.
				if (runtime.holding) { await this.onTurnEnd(runtime, false, 0, '숨긴 세션이라 시작하지 않았습니다.', false); }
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
			const reviewer = this.use('reviewer');
			if (!reviewer) { throw new Error('리뷰어 기능이 꺼져 있습니다. 설정 › 기능에서 켜세요.'); }
			await reviewer.setReviewer(runtime, options.reviewer);
			if (hadTask && record.reviewer) {
				restart = true;
				this.tasksSignal.send();
			}
			saveNow = true;
		} else if (renamed && record.reviewer) {
			// 리뷰어 이름이 바뀌면 공지도 새 이름으로 (다른 세션들이 이름으로 찾을 수 있게)
			this.use('reviewer')?.publishReviewerNotice(runtime);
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
		this.sessionChanged(runtime);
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

	replaceProcess(runtime: IRuntime): void {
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
		this.modules.each(module => module.sessionDeleted(runtime));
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
				runtime.record.order = placement.order;
			}
		}
		this.changed();
	}

	// ---- 프로세스 ----

	private conversationInstructions(): string[] {
		const { dots, concise } = this.style;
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
		const current = this.style;
		const tools = record.providerSessionId ? this.modules.toolInstructions(runtime) : runtime.startTools;
		runtime.turnContext = { ...current, tools };
		if (!record.providerSessionId) {
			// 새 대화의 첫 메시지에는 지시문이 통째로 실린다. 그 차례가 끊겨도 규칙은 이미 전했다.
			record.appliedContext = { dots: true, concise: false, ...record.appliedContext, tools, rulesVersion: RULES_VERSION };
			return text;
		}
		const previous = record.appliedContext ?? { dots: true, concise: false };
		const sameStyle = previous.dots === current.dots && previous.concise === current.concise && (!current.concise || previous.conciseVersion === 2);
		const updates = [
			...(previous.tools === tools ? [] : tools ? [...(previous.tools ? ['이전의 도구 안내를 다음으로 교체합니다.'] : []), tools, '']
				: [`${previous.tools!.split('\n')[0]} 이 도구는 꺼졌습니다. 앞서 알린 사용법을 더 쓰지 마세요.`, '']),
			...(sameStyle ? [] : ['이전 진행 표시와 말투 지침을 다음 설정으로 교체합니다.', ...this.conversationInstructions(), '']),
			// 지시문은 대화의 첫 메시지에만 실리므로, 규칙이 바뀌기 전에 시작한 대화에는 새 규칙을 한 번 알린다.
			...(previous.rulesVersion === RULES_VERSION ? [] : ['이전의 질문 형식과 보고 규칙을 다음으로 교체합니다.', agentQuestionInstructions(record.issueKey), ...this.reportInstructions(runtime), '']),
		];
		return updates.length ? [...updates, '---', text].join('\n') : text;
	}

	private reportInstructions(runtime: IRuntime): string[] {
		return reportRules(runtime.record.reviewer ? 'reviewer' : this.isHelper(runtime) ? 'helper' : 'owner', !!this.use('bus'));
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
			lines.push('', `이 세션은 일감 ${runtime.record.issueKey} 를 맡고 있습니다.`, ...(this.isHelper(runtime) ? [] : this.use('duty') && this.use('bus') ? DUTY_RULES : DUTY_RULES.slice(0, 1)));
			if (this.options.taskEventScript) {
				const node = this.busServer && !this.busServer.asElectronNode ? this.busServer.nodePath : 'node';
				lines.push(
					runtime.record.helperOf ? 'git commit·push·p4 submit 은 자동으로 기록됩니다. 도우미는 그 밖의 변경만 기록하고 일감 상태는 부모 세션이 정합니다. --status는 생략하세요.'
						: '대화·질문·인계·단계, git commit·push·p4 submit 은 자동으로 기록됩니다. 그 밖의 도구로 올린 변경처럼 드러나지 않는 진행이나, 검토 요청(--status review)은 아래 명령으로 남기세요.',
					`"${node}" "${this.options.taskEventScript}" --kind commit --summary "<한 줄 요약>" [--repo <저장소>] [--cl <커밋 또는 변경 목록>] [--evidence <근거>]${runtime.record.helperOf ? '' : ' [--status todo|doing|review]'}`,
				);
			}
		}
		lines.push(...this.modules.instructions(runtime), ...(runtime.startTools ? ['', runtime.startTools] : []));
		lines.push(...this.pastWorkRules(runtime));
		if (runtime.record.helperOf) {
			const requester = this.runtimes.get(runtime.record.helperOf);
			lines.push('', `이 세션은 "${requester?.record.name ?? '다른 세션'}" 세션의 도우미입니다. 맡은 일만 하고, 끝나면 결과를 마지막 메시지에 빠짐없이 정리하세요 (짧게 쓰기의 예외). 앙상블이 그 글을 일을 맡긴 세션에 전합니다.`);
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
	agentChoice(record: IStoredSession): { model?: string; effort?: string } {
		const economy = this.use('economy')?.economy;
		const override = economy?.enabled ? economy[record.kind] : undefined;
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
		if (!this.use('helpers')) {
			env['SESSION_CHAT_HIDE_TOOLS'] = 'request_helpers';
		}
		if (record.issueKey) {
			env['ENSEMBLE_ISSUE_KEY'] = record.issueKey;
		}
		runtime.startTools = this.modules.toolInstructions(runtime);
		const process = this.options.agentFactory({
			kind: record.kind, sessionId: record.id, name: record.name, cwd: record.cwd, model: choice.model, effort: choice.effort,
			permissionMode: record.permissionMode, autoCompact: record.kind === SessionKind.Codex || !this.use('auto-compact') ? undefined : record.autoCompact,
			providerSessionId: record.providerSessionId, instructions: this.instructions(runtime),
			env, busServer: this.use('bus') && this.busServer, scratchDir: join(this.options.dataDir, 'scratch', record.id),
			folders: this.modules.agentFolders(),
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

	clearIdleTimer(runtime: IRuntime): void {
		if (runtime.idleTimer) {
			clearTimeout(runtime.idleTimer);
			runtime.idleTimer = undefined;
		}
	}

	/** 깨어 있지만 할 일이 없는 프로세스는 일정 시간 뒤 재운다. 유휴 방지를 켠 세션은 그대로 둔다. */
	scheduleIdle(runtime: IRuntime): void {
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
					record.unheardFiles = undefined;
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
				this.startHeld(runtime); // 에이전트가 스스로 차례를 열었다. 붙들어 둔 글도 이 차례에서 읽는다.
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
						.then(() => this.use('helpers')?.grantHelpers(runtime, event.rawInput))
						.catch(error => this.options.log(`도우미 발급 실패: ${error}`));
				}
				this.changed(false);
				await this.addStreamEntry(runtime, { id, ts: Date.now(), type: 'tool', name: event.name, title: event.title, input: event.input, status: 'running' }, true);
				return;
			}
			case 'plan':
				// 할 일 목록만 바뀌었다. 에이전트가 따로 알린 지금 하는 일은 그대로 둔다.
				this.noteWork(runtime, undefined, event.steps);
				this.setWork(runtime, { steps: event.steps, taskAt: Date.now(), byStatus: undefined });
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
			entry = { ...await this.questionEntry(runtime, id, questions, runtime.lastAssistantText.trim() || undefined, []), byTool: true };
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
	async onTurnEnd(runtime: IRuntime, ok: boolean, durationMs: number, error: string | undefined, drain = true): Promise<void> {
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
		const turnAt = runtime.turnStartedAt ?? record.lastActivityAt;
		runtime.holding = undefined; // 시작하지 못하고 멈췄다. 글은 unheard 에 남아 다음 말과 함께 간다.
		runtime.turnInput = undefined; // 다음 차례가 이 차례의 지시로 다시 시작되지 않게 한다.
		runtime.askedMidTurn = runtime.askedMidTurn?.this ? { next: true } : undefined;
		const interrupted = runtime.interrupted;
		runtime.interrupted = false;
		const readsReply = this.keepAskedQuestions(runtime, interrupted);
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
		if (!compactTurn) { record.finishWaits = undefined; } // 이 차례의 보고로 다시 정한다 (noteReport)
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
				const items = this.dropRepeatedQuestions(runtime, question.items);
				runtime.pendingQuestions.add(id);
				this.touch(runtime, '답변 대기');
				await this.addEntry(runtime, await this.questionEntry(runtime, id, items, question.context, question.images));
				this.addReport({ ...reporter, kind: 'question', ...this.textReport(question.title, files) });
				this.setWork(runtime, { reportQuiet: undefined });
				const issueKey = question.issueKey ?? record.issueKey;
				if (issueKey) {
					this.appendTaskEvent({ issueKey, kind: 'question', summary: oneLine(question.title), sessionId: record.id, sessionName: record.name, evidence: id, durationMs: turnMs });
				}
			} else {
				// 이 차례로 일감이 끝나면 완료 보고다. 결과 화면이 없으면 다른 기록에서 찾아 붙이고, 그래도 없으면 한 번 더 달라고 한 뒤에 끝낸다.
				const closing = this.completes(runtime) ? await this.withResultFiles(runtime, files) : undefined;
				lacksEvidence = !!closing && this.completes(runtime) && !!this.use('evidence')?.lacksEvidence(runtime, finalText, closing);
				// 일감을 끝내지 않은 채 막혔다고 적었거나, 물었는데 앙상블이 질문으로 읽지 못했으면 문제로 바로 알리고 사용자가 나설 때까지 이어서 하라고 부르지 않는다.
				const blocked = !!record.issueKey && !this.isHelper(runtime) && !record.reviewer && !this.completes(runtime) && (!!blockedBy(finalText) || looksLikeQuestion(finalText));
				if (blocked) { record.turnFailed = true; } else { this.use('duty')?.noteWaiting(runtime, finalText); }
				const quiet = !blocked && (lacksEvidence || this.quietTurn(runtime));
				// 보완 차례에 화면 이야기만 하고 한 일을 다시 적지 않았으면 앞 보고에 이어 붙인다.
				const told = blocked ? problemFirst(finalText) : evidenceTurn ? this.use('evidence')?.withEarlierReport(runtime, finalText) ?? finalText : finalText;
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
			await this.notice(runtime, 'info', !this.use('resume')
				? `사용 한도에 걸려 멈췄습니다. 한도가 풀린 뒤(${clock}쯤) 메시지를 보내면 이어서 합니다.`
				: record.helperOf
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
		if (record.helperOf && !compactTurn && !readsReply && !(limited && this.use('resume')) && !this.awaitsAnswers(runtime) && !runtime.pendingPermissions.size && !this.helpersWorking(record.id)) {
			if (!runtime.queued.length) {
				const last = ok ? finalText.trim() || '(보고 글 없이 끝냈습니다)' : '끝내지 못했습니다: ' + (interrupted ? '중단됨' : error || '알 수 없는 오류');
				record.helperResult = record.helperReport ? `${record.helperReport}\n\n${last}` : last;
				record.helperReport = undefined;
			} else if (ok && finalText.trim()) {
				// 줄 선 글(공지·맡긴 세션의 말)을 마저 받는다. 그 답이 이 보고를 덮지 않게 둔다.
				record.helperReport = [record.helperReport, finalText.trim()].filter(Boolean).join('\n\n');
			}
		}
		const unconfirmed = record.sendingHelperId;
		record.sendingHelperId = undefined;
		const alive = !!runtime.process?.alive && record.kind !== SessionKind.Codex;
		this.setState(runtime, alive ? 'awake' : 'idle', ok || interrupted ? undefined : error);
		if (record.reviewer && !compactTurn && !record.limitStop) { this.settleReviews(runtime, turnAt); }
		this.changed();
		if (unconfirmed) { return; } // 시작을 확인하지 못했으면 다음 재시도 때 원문을 전한다.
		const helpers = this.use('helpers');
		if (record.helperResult && helpers) {
			await helpers.completeHelper(runtime, record.helperResult);
			return;
		}

		if (runtime.restartWhenIdle) {
			this.replaceProcess(runtime);
		}
		if (lacksEvidence && await this.use('evidence')?.askEvidence(runtime)) {
			return;
		}
		// 차례가 끝났는데 컨텍스트가 자동 압축 기준을 넘어 있으면 지금 압축한다 (CLI 가 미뤄 두는 경우가 많다)
		if (ok && !compactTurn && !limited && !runtime.queued.length && await this.use('auto-compact')?.maybeAutoCompact(runtime).catch(error => (this.options.log(`자동 압축 실패: ${error}`), false))) {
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

	/**
	 * 줄 선 사이 뜻이 없어진 «빨리 진행» 을 버린다. 끝난 일을 다시 시키거나, 넘기지 못할 항목이 새 요청을 막지 않게 한다.
	 * - 일감이 검토·완료로 갔거나 없어졌다. 검토 전에 줄 선 것은 피드백을 고치는 동안에도 넘기지 않으므로 함께 버린다.
	 * - 세션이 그 일감을 떠났다.
	 */
	dropStaleHurries(runtime: IRuntime): void {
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
			const status = this.taskStatus(key);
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
	upNext(runtime: IRuntime): IQueuedMessage | undefined {
		return runtime.queued.find(item => !this.leftOpen(runtime, item.homeKey)) ?? runtime.queued[0];
	}

	/** 줄 맨 앞의 답을 아직 넘길 수 없다: 하는 차례나, 사용자의 답을 기다리는 질문이 있다. */
	private answerWaits(runtime: IRuntime, answer: IQueuedMessage): boolean {
		return runtime.queued[0] !== answer || runtime.state === 'busy' || runtime.pendingPermissions.size > 0 || runtime.pendingQuestions.size > 0
			|| (!!answer.helperId && (this.runtimes.has(answer.helperId) || this.cliReplacing(runtime.record.kind)));
	}

	/** 사용자의 답을 기다리는 글 질문이 있다. 모두 답할 때까지 새 차례를 열지 않는다. */
	private awaitsAnswers(runtime: IRuntime): boolean {
		return runtime.pendingQuestions.size > 0 || !!runtime.record.answered?.length;
	}

	/** 물은 일감이 끝났고, 이 지시는 그 대화를 떠나 다른 대화에서 한다. 옛 카드가 새 일을 막지 않는다. */
	private leavesQuestions(runtime: IRuntime, text: string, turn: IUserTurn | undefined): boolean {
		const key = runtime.record.issueKey ?? runtime.record.conversationKey; // 다른 세션의 글이 먼저 와서 일감은 이미 떠났을 수 있다
		return !!turn && !!key && this.journal.statusOf(key) === 'done' && !!this.turnTarget(runtime, text, turn).conversation;
	}

	/** 답을 기다리느라 줄 선 글은 이제 여는 차례에 하는 말이 아니다. 그 차례를 멈춰도 버리지 않게 표시한다 (interrupt). */
	private keepWaited(runtime: IRuntime): void {
		if (runtime.state === 'busy') { return; }
		for (const item of runtime.queued) { item.afterAnswers = true; }
	}

	/** 줄 세웠다고 알린다. 같은 질문을 기다리는 동안에는 글이 여럿 와도 한 번만 알린다. */
	private noticeAwaitsAnswers(runtime: IRuntime): void {
		const waits = [...runtime.record.answered ?? [], ...runtime.pendingQuestions].sort().join();
		if (runtime.noticedWait === waits) { return; }
		runtime.noticedWait = waits;
		void this.notice(runtime, 'info', '답을 기다리는 질문이 있어 받은 글을 줄 세웠습니다. 질문에 모두 답하면 이어서 넘깁니다.').catch(error => this.options.log(String(error)));
	}

	/**
	 * 새 카드에서 모두 다시 물은 앞 카드는 닫는다. 같은 질문에 두 번 답하지 않게 한다. «진행할까요?» 처럼 제목만 같고 고를 것이 다르면 딴 질문이다.
	 * 앞 카드에서 고르다 만 답은 새 카드가 이어받는다 (before).
	 */
	private dropRepeatedQuestions(runtime: IRuntime, items: readonly IQuestionItem[]): readonly IQuestionItem[] {
		const before = new Map<IQuestionItem, readonly [string, string]>();
		const choices = (item: IQuestionItem) => JSON.stringify(item.options.map(option => [option.value, option.label]));
		const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
		const same = (item: IQuestionItem) => JSON.stringify([plain(item.title), plain(item.detail ?? ''), ...item.options.map(option => plain(option.label)).sort()]);
		const asked = new Set(items.map(same));
		for (const id of [...runtime.pendingQuestions]) {
			const entry = runtime.entries?.find(candidate => candidate.id === id);
			if (entry?.type === 'question' && questionItems(entry).every(item => asked.has(same(item)))) {
				runtime.pendingQuestions.delete(id);
				for (const old of questionItems(entry)) {
					const item = items.find(candidate => same(candidate) === same(old) && choices(candidate) === choices(old));
					if (item) { before.set(item, [id, old.id]); }
				}
				this.updateEntry(runtime, id, current => ({ ...(current as IQuestionEntry), answer: '(아래에서 다시 물었습니다)', answeredAt: Date.now() }), 'update');
			}
		}
		return items.map(item => before.has(item) ? { ...item, before: before.get(item) } : item);
	}

	/**
	 * 질문 도구로 물은 채 차례가 끊겼다. 도구는 답을 못 받으니 글 질문으로 바꿔, 고른 답이 다음 메시지로 가게 한다.
	 * reads: 에이전트가 하는 중에 받은 말을 이어서 읽는다 (중단). 물은 뒤에 대화에 쓴 말이 있으면 그것이 답이고, 곧 그 말을 읽는 차례가 열린다 (true).
	 */
	private keepAskedQuestions(runtime: IRuntime, reads = false): boolean {
		let replied = false;
		for (const [id, permission] of [...runtime.pendingPermissions]) {
			if (!permission.askInput) { continue; }
			runtime.pendingPermissions.delete(id);
			const entries = runtime.entries ?? [];
			const said = !reads ? '' : entries.slice(entries.findIndex(entry => entry.id === id) + 1)
				.flatMap(entry => entry.type === 'user' && runtime.waiting.has(entry.id) && !entry.broadcast && !isConversationCommand(entry.text) ? entry.text : []).join('\n');
			if (said) {
				replied = true;
				this.updateEntry(runtime, id, current => ({ ...(current as IQuestionEntry), answer: said, answeredAt: Date.now() }), 'update');
			} else {
				runtime.pendingQuestions.add(id);
			}
		}
		return replied;
	}

	/** 답해 두고 아직 넘기지 않은 질문들. 물은 차례대로 돌려준다. 이력을 읽은 뒤 부르고, 부른 쪽은 기다리지 않고 바로 비운다 (답이 두 번 가지 않게). */
	private answeredCards(runtime: IRuntime): IQuestionEntry[] {
		const ids = new Set(runtime.record.answered);
		return (runtime.entries ?? []).filter((entry): entry is IQuestionEntry => ids.has(entry.id) && entry.type === 'question' && entry.answer !== undefined);
	}

	/** 한도로 끝나지 못한 차례 뒤에 남은 답은 한도가 풀린 뒤 넘긴다 (resume). 바로 넘기면 답까지 한도에 걸려 사라진다. */
	private answersWaitLimit({ record }: IRuntime): boolean {
		return !!record.answered?.length && !!record.limitStop && !!this.use('resume') && Date.now() < this.limitResumeAt(record.limitStop);
	}

	/**
	 * 질문에 모두 답했으면 모아 둔 답을 한 글로 넘긴다. Codex 나 검토 중인 일감의 차례가 아직 돌고 있으면 두었다가 그 차례가 끝난 뒤 넘긴다 (deliverNextQueued).
	 * 넘기지 못하면 마지막에 답한 카드를 다시 열어 답이 사라지지 않게 한다.
	 */
	private async sendAnswers(runtime: IRuntime): Promise<boolean> {
		const record = runtime.record;
		if (!record.answered?.length || runtime.pendingQuestions.size) { return false; }
		await this.cliReady(record.kind);
		await this.loadEntries(runtime);
		const review = this.inReview(runtime);
		if (!record.answered?.length || runtime.pendingQuestions.size || this.runtimes.get(record.id) !== runtime
			|| (runtime.state === 'busy' && record.kind === SessionKind.Codex)
			|| (review && (runtime.state === 'busy' || runtime.joiningHelper || record.helperResult))) {
			return false;
		}
		const ids = record.answered;
		const cards = this.answeredCards(runtime);
		record.answered = undefined;
		this.keepWaited(runtime);
		// 도구로 물은 채 끊긴 질문은 이어 받은 대화에 남지 않을 수 있다. 물은 글과 짝지어 넘긴다.
		const text = joinedAnswers(cards, cards.some(card => card.byTool));
		if (!text) { return false; }
		try {
			if (!review) {
				// 답은 물어본 대화에 간다. 답 글에 든 질문·선택지에 다른 일감의 번호가 있어도 그 일감으로 옮기지 않는다.
				await this.submit(runtime, text, [], { answer: true, adopt: false });
				return true;
			}
			// 검토 중에는 일반 지시 대기열을 열지 않고 해당 세션의 열린 질문에만 답한다.
			const process = this.ensureProcess(runtime);
			this.handOver(runtime, process, ...this.takeUnheard(record, text, []), { starts: true });
		} catch (error) {
			const last = ids[ids.length - 1];
			record.answered = ids.slice(0, -1);
			this.updateEntry(runtime, last, current => ({ ...(current as IQuestionEntry), answer: undefined, picks: undefined, answeredAt: undefined }), 'update');
			runtime.pendingQuestions.add(last);
			this.changed(true, true);
			throw error;
		}
		this.setState(runtime, 'busy');
		this.touch(runtime, '검토 질문 답변 전달');
		record.limitStop = undefined;
		record.pausedByUser = undefined;
		record.limitResumes = undefined;
		record.turnFailed = undefined;
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text });
		this.changed();
		return true;
	}

	/** 줄 서 있던 다음 메시지를 넘긴다. 없으면 쉬게 한다. */
	async deliverNextQueued(runtime: IRuntime): Promise<void> {
		// 지금 대화로 받을 도우미 결과만 기다리지 않는다. 다른 일감으로 옮기기 전에는 하던 일의 보고가 그 일감에 남아야 한다.
		if (!runtime.queued[0]?.helperId || this.leftOpen(runtime, runtime.queued[0].homeKey)) { await runtime.taskQueue; }
		this.journal.syncFromDisk();
		// 질문의 답이 먼저다. 모두 답하기 전에는 줄 선 글로 새 차례를 열지 않는다.
		if (this.answersWaitLimit(runtime)) { return; }
		if (runtime.record.answered?.length && await this.sendAnswers(runtime).catch(async error => { await this.notice(runtime, 'error', (error as Error).message); return true; })) { return; }
		if (runtime.pendingQuestions.size && runtime.state !== 'busy') {
			const index = runtime.queued.findIndex(item => this.leavesQuestions(runtime, item.text, item.turn));
			if (index < 0) {
				this.keepWaited(runtime);
				if (!runtime.idleTimer) { this.scheduleIdle(runtime); } // 1분마다 다시 봐도 잠들 때를 미루지 않는다
				return;
			}
			if (index > 0) { runtime.queued.unshift(...runtime.queued.splice(index, 1)); }
		}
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
				this.handOver(runtime, process, first.text, first.attachments, { starts: true, noticeKey: first.noticeKey });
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
		this.keepAskedQuestions(runtime);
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
			// 하는 중에 받아 둔 답은 이미 카드를 닫았다. 여기서 넘기지 않으면 다시 답할 길이 없다 (넘기지 못하면 카드가 다시 열린다).
			if (!this.answersWaitLimit(runtime)) { await this.sendAnswers(runtime).catch(failure => this.notice(runtime, 'error', (failure as Error).message)); }
			return;
		}
		this.setState(runtime, 'idle');
		// 항상 깨어 있게 한 세션은 프로세스가 끝나도 다시 깨운다.
		if (this.stayAwake(runtime) && !record.hidden && (!runtime.queued.length || this.inReview(runtime))) {
			setTimeout(() => this.wakeQuietly(runtime), 1000);
		}
		if (runtime.queued.length || record.answered?.length) {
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
	async saveAttachmentData(dir: string, name: string, data: string): Promise<string> {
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

	/** 에이전트에게 메시지를 넘긴다. 쉬고 있으면 깨우고, Codex 가 작업 중이면 줄을 세운다. */
	async deliver(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], { helperParent, ...options }: IDeliverOptions = {}): Promise<void> {
		const { noticeKey, feedbackKey } = options;
		// 그 AI 의 CLI 파일을 바꾸는 중이면 끝난 뒤 띄운다 (바뀌는 중인 파일을 띄우지 않게). 기다리는 동안 대화에 알린다.
		if (this.cliReplacing(runtime.record.kind)) {
			this.touch(runtime, 'CLI 업데이트가 끝나면 넘깁니다');
			await this.notice(runtime, 'info', `${runtime.record.kind === SessionKind.Codex ? 'Codex' : 'Claude'} CLI 를 새 버전으로 바꾸는 중입니다. 끝나면 이 메시지를 넘깁니다.`);
			await this.cliReady(runtime.record.kind);
		}
		if (feedbackKey) {
			this.journal.syncFromDisk();
			if (runtime.record.issueKey !== feedbackKey || !this.journal.fixingFeedback(feedbackKey, runtime.record.id)) {
				throw new Error('피드백 수정이 끝났습니다. 일감 상태를 확인하세요.');
			}
		} else if (!helperParent || runtime.record.helperOf !== helperParent.record.id || runtime.record.issueKey !== helperParent.record.issueKey) {
			const key = runtime.record.issueKey;
			this.assertAvailable(key);
			if (key && !isConversationCommand(text) && this.journal.statusOf(key) === 'review') { await this.reopen(key); }
		}
		const waitsAnswers = runtime.state !== 'busy' && this.awaitsAnswers(runtime) && !isConversationCommand(text);
		if (waitsAnswers || (runtime.record.kind === SessionKind.Codex && runtime.state === 'busy')) {
			runtime.queued.push({ text, attachments, ...options, afterAnswers: waitsAnswers || options.afterAnswers });
			this.changed(true, true); // 꺼져도 줄 선 메시지를 잃지 않게 바로 저장한다.
			if (waitsAnswers) { this.noticeAwaitsAnswers(runtime); }
			return;
		}
		// 앞서 넘기지 못한 지시가 남아 있으면 이 차례의 것이 아니다.
		if (runtime.state !== 'busy' && runtime.turnInput?.text !== text) { runtime.turnInput = undefined; }
		const process = this.ensureProcess(runtime, noticeKey);
		const starts = runtime.state !== 'busy';
		if (starts) { [text, attachments] = this.takeUnheard(runtime.record, text, attachments); }
		const kept = !runtime.record.providerSessionId;
		if (kept) { this.keepUnheard(runtime.record, text, attachments); } // 대화가 있으면 붙들릴 때만 handOver 가 적는다.
		if (runtime.state === 'busy' && runtime.turnInput) {
			// 하는 중에 받은 말(사용자의 덧붙임, 다른 세션의 답 등)이다. 새 대화로 다시 시작하면 함께 넘긴다.
			runtime.turnInput.text += `\n\n${text}`;
			runtime.turnInput.attachments.push(...attachments);
		}
		this.setState(runtime, 'busy');
		this.touch(runtime, '요청 전달');
		this.handOver(runtime, process, text, attachments, { starts, noticeKey, kept });
	}

	async sendMessage(sessionId: string, text: string, attachments: readonly ISessionAttachment[], command = false): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		if (!command) {
			await this.submit(runtime, text, attachments, { chat: true });
			return;
		}
		// 여러 세션에 지시(broadcast 모듈)를 껐을 때 하나씩 보내는 지시. 받는 규칙과 기록은 그 모듈과 같다.
		const refusal = this.reviewerRefusal(runtime);
		if (refusal) {
			throw new Error(refusal);
		}
		const body = text.trim();
		const addressed = /^\s*\[[^\]]+\]/.test(body) ? addressedTaskKey(body) : undefined;
		await this.submit(runtime, body, attachments, { broadcast: true, adopt: !!addressed && this.mentionedTask(runtime, body) === addressed });
		this.addReport({ kind: 'instruction', text: excerpt(body || `첨부 ${attachments.length}개`), targets: [runtime.record.name] });
	}

	/**
	 * 사용자 메시지를 기록하고 에이전트에게 넘긴다.
	 * answer: 질문에 대한 답이라 새 지시로 보지 않는다. broadcast: 관리창의 일괄 지시라 열린 질문의 답으로 보지 않는다.
	 * adopt: 글에 적힌 다른 일감으로 옮긴다 (대화창에서는 늘 그렇다). adoptKey: 옮겨 갈 일감을 이미 정했다.
	 * hurryKey: 그 일감의 «빨리 진행». nudge: 하던 일을 재촉하는 말이라 받은 지시와 단계를 바꾸지 않는다.
	 */
	async submit(runtime: IRuntime, text: string, attachments: readonly ISessionAttachment[], options: { readonly chat?: boolean; readonly answer?: boolean; readonly broadcast?: boolean; readonly adopt?: boolean; readonly adoptKey?: string; readonly nudge?: boolean; readonly hurryKey?: string }): Promise<void> {
		const record = runtime.record;
		const sessionId = record.id;
		await runtime.taskQueue;
		this.journal.syncFromDisk();
		const feedbackKey = options.chat && record.issueKey && !this.isHelper(runtime) && !record.reviewer
			&& this.journal.fixingFeedback(record.issueKey, sessionId) ? record.issueKey : undefined;
		const adopt = !feedbackKey && !this.isHelper(runtime) && !record.reviewer && (options.adopt ?? !options.broadcast);
		if (!feedbackKey) {
			this.assertAvailable(record.issueKey);
			if (adopt) { this.assertAvailable(options.adoptKey ?? this.mentionedTask(runtime, text)); }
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
		const closesQuestions = !options.broadcast && !options.answer && !isConversationCommand(text);
		const answering = options.answer || (closesQuestions && this.awaitsAnswers(runtime));
		// 먼저 답해 둔 카드가 있으면 그 답도 이 메시지와 함께 넘긴다.
		const answers = closesQuestions && record.answered?.length ? joinedAnswers(this.answeredCards(runtime), true) : '';
		const sent = answers ? `${answers}\n\n${text}` : text;
		const before = { answered: record.answered ?? [], open: closesQuestions ? [...runtime.pendingQuestions] : [] };
		if (closesQuestions) { record.answered = undefined; }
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
			origin: options.broadcast ? 'dispatch' : 'chat', adopt: adopt || undefined, adoptKey: adopt ? options.adoptKey : undefined,
			answering: answering || undefined, nudge: options.nudge,
		};
		await this.checkConversation(runtime, text, turn);
		// 관리창에서 맡긴 지시는 질문의 답이 아니다. 질문에 모두 답할 때까지 줄 세운다. 물은 일감이 이미 끝났으면 새 일을 막지 않는다.
		const waitsAnswers = runtime.state !== 'busy' && this.awaitsAnswers(runtime) && !this.leavesQuestions(runtime, text, turn) && !isConversationCommand(text);
		if (waitsAnswers || (!feedbackKey && this.followsQueued(runtime, text, turn)) || !this.enterTurn(runtime, text, prepared, turn)) {
			// 하던 차례와 다른 일이다. 그 대화에 끼워 넣지 않고, 차례가 끝나면 일감과 대화를 바꿔 넘긴다.
			runtime.queued.push({ text: sent, attachments: prepared, hurryKey: options.hurryKey, turn, entryId, afterAnswers: waitsAnswers || answering || undefined });
			this.changed(true, true);
			if (waitsAnswers) { this.noticeAwaitsAnswers(runtime); }
			else if (runtime.state !== 'busy') { await this.deliverNextQueued(runtime); }
			return;
		}
		if (answers && runtime.turnInput?.text === text) { runtime.turnInput.text = sent; }
		if (answering) { this.keepWaited(runtime); }
		try {
			await this.deliver(runtime, sent, prepared, { feedbackKey, hurryKey: options.hurryKey, entryId, afterAnswers: answering || undefined });
		} catch (error) {
			if (closesQuestions && this.runtimes.get(sessionId) === runtime) {
				// 넘기지 못했다. 먼저 해 둔 답과 이 말로 닫은 카드를 되돌려, 다시 보낼 때 함께 가게 한다.
				record.answered = [...before.answered, ...record.answered ?? []];
				for (const id of before.open) {
					this.updateEntry(runtime, id, current => ({ ...(current as IQuestionEntry), answer: undefined, answeredAt: undefined }), 'update');
					runtime.pendingQuestions.add(id);
				}
				this.changed(true, true);
			}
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

	/** 답에 붙인 첨부를 저장하고 그 경로를 답 글 끝에 적는다. 답은 질문 도구에도 글로 넘어가므로 그림도 경로로 알린다. */
	private async withAnswerFiles(runtime: IRuntime, answer: string | readonly IQuestionPick[]): Promise<string | readonly IQuestionPick[]> {
		return typeof answer === 'string' ? answer : Promise.all(answer.map(async ({ attachments, ...pick }) => {
			const files = await this.prepareAttachments(runtime, attachments ?? []);
			return files.length ? { ...pick, text: [pick.text?.trim(), ...files.map(file => `첨부 파일: ${file.path}`)].filter(Boolean).join('\n') } : pick;
		}));
	}

	async answerQuestion(sessionId: string, questionId: string, reply: string | readonly IQuestionPick[]): Promise<void> {
		await this.ready;
		const runtime = this.runtime(sessionId);
		const open = async () => (await this.loadEntries(runtime)).find((candidate): candidate is IQuestionEntry => candidate.id === questionId && candidate.type === 'question' && candidate.answer === undefined);
		if (!await open()) {
			return; // 이미 답했거나 없는 질문이다. 같은 답을 두 번 보내지 않고, 다시 보낸 첨부를 또 저장하지 않는다.
		}
		const answer = await this.withAnswerFiles(runtime, reply);
		const entry = await open(); // 저장하는 사이 다른 화면에서 답했을 수 있다.
		if (!entry) {
			return;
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
				this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'answer', summary: oneLine(withoutAnswerPaths(summary)), sessionId, sessionName: runtime.record.name });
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
		// 답은 언제나 받아 둔다. 이 세션의 질문에 모두 답하면 한 번에 넘긴다.
		// 보내기 전에 먼저 답한 것으로 표시한다. 버튼을 연달아 눌러도 답은 한 번만 전달된다.
		runtime.pendingQuestions.delete(questionId);
		runtime.record.answered = [...runtime.record.answered ?? [], questionId];
		this.updateEntry(runtime, questionId, current => ({ ...(current as IQuestionEntry), answer: text, picks: chosen, answeredAt: Date.now() }), 'update');
		if (runtime.record.issueKey) {
			this.appendTaskEvent({ issueKey: runtime.record.issueKey, kind: 'answer', summary: oneLine(withoutAnswerPaths(text)), sessionId, sessionName: runtime.record.name });
		}
		if (runtime.pendingQuestions.size) { this.touch(runtime, `답변 대기 · 남은 질문 ${runtime.pendingQuestions.size}개`); }
		this.changed(true, true); // 넘기기 전에 꺼져도 답을 잃지 않는다.
		await this.sendAnswers(runtime);
		if (runtime.record.answered?.length && !runtime.pendingQuestions.size) {
			// 카드는 닫혔는데 답은 아직 안 갔다. 받아 두었다고 대화에 남긴다.
			await this.notice(runtime, 'info', '답을 받아 두었습니다. 하는 일이 끝나면 넘깁니다.');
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
		if (runtime.holding && thenRead) {
			this.startHeld(runtime); // 아직 시작하지 않았다. 멈출 것 없이 바로 읽게 한다.
			return;
		}
		runtime.interrupted = true;
		if (!thenRead) { runtime.record.pausedByUser = true; }
		if (runtime.holding) {
			// 기다리는 사이 줄 선 도우미 결과도 다음 말과 함께 가게 남긴다. 도우미는 이미 지워져 다시 받을 길이 없다.
			for (const item of runtime.queued.filter(queued => queued.helperId && !this.leftOpen(runtime, queued.homeKey))) {
				runtime.queued.splice(runtime.queued.indexOf(item), 1);
				this.keepUnheard(runtime.record, item.text, item.attachments);
			}
		}
		if (!thenRead && runtime.queued.length) {
			// Claude 는 멈춘 뒤에도 작업 중에 받은 메시지를 이어서 읽는다. 다른 일이라 따로 줄 세운 지시도 똑같이 남긴다. 떠난 일감의 답과 질문 때문에 줄 선 글은 멈춘 일과 상관없다.
			const kept = runtime.queued.filter(item => item.from || item.afterAnswers || this.leftOpen(runtime, item.homeKey) || (item.turn && runtime.record.kind !== SessionKind.Codex));
			runtime.queued.splice(0, runtime.queued.length, ...kept);
			this.changed(true, true);
		}
		if (runtime.holding) {
			const { record } = runtime;
			runtime.turnStartedAt = Date.now(); // 기다린 시간은 일한 시간이 아니다.
			this.touch(runtime, '중단 요청'); // 멈춘 세션이 목록에 '기다리는 중' 으로 남지 않게 한다.
			// 다음 말과 함께 갈 때, 사용자가 그만두게 한 일을 시킨 일로 읽지 않게 적는다.
			if (record.unheard && !record.unheard.startsWith(STOPPED_NOTE)) { record.unheard = `${STOPPED_NOTE}\n${record.unheard}`; }
			// 순서를 기다리느라 에이전트에는 아직 넘기지 않았다. 여기서 차례를 닫는다.
			await this.onTurnEnd(runtime, false, 0, '사용자가 중단했습니다.');
			return;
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
		await this.cliReady(runtime.record.kind);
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
			if (!task || this.journal.statusOf(reviewIssueKey) !== 'review') { throw new Error('검토 중인 일감이 아닙니다.'); }
			if (to.record.kind === SessionKind.Codex) { await this.codexModels.ensure(); }
			await this.loadEntries(to);
			const prepared = await this.prepareAttachments(to, feedbackFiles);
			// 먼저 답해 둔 카드가 있으면 그 답도 이 피드백과 함께 넘긴다.
			const answers = joinedAnswers(this.answeredCards(to), true);
			// 일반 지시 대기열을 열지 않고, 전달 직전에 현재 담당 세션과 검토 상태를 다시 확인한다.
			this.journal.syncFromDisk();
			const sessions = new Map(this.snapshot().sessions.map(session => [session.id, session]));
			const owner = taskWorkSession(task.sessionIds, reviewIssueKey, sessions);
			if (!owner?.working || owner.id !== toSessionId || this.journal.statusOf(reviewIssueKey) !== 'review' || to.record.reviewer || this.isHelper(to)) {
				throw new Error('검토 중인 일감의 담당 세션을 다시 확인하세요.');
			}
			if (to.state === 'busy' || to.pendingPermissions.size || this.cliReplacing(to.record.kind)) {
				throw new Error('현재 작업이 끝난 뒤 검토 피드백을 보내세요.');
			}
			const message = '[' + reviewIssueKey + '] 검토 피드백: ' + text.trim();
			const agent = this.ensureProcess(to);
			this.setState(to, 'busy');
			this.touch(to, '검토 피드백 전달');
			this.handOver(to, agent, ...this.takeUnheard(to.record, answers ? `${answers}\n\n${message}` : message, prepared), { starts: true });
			to.record.answered = undefined;
			to.record.limitStop = undefined;
			to.record.pausedByUser = undefined;
			to.record.askedAt = Date.now();
			to.record.turnFailed = undefined;
			this.resolveTextQuestions(to, message);
			this.newInstruction(to, message);
			await this.journal.append({ issueKey: reviewIssueKey, kind: 'feedback', status: 'doing', progress: 0, actor: 'user', summary: oneLine(message), sessionId: toSessionId, sessionName: to.record.name, toSessionId });
			this.use('task-push')?.forgetHurry(reviewIssueKey);
			await this.addEntry(to, {
				id: this.newEntryId(), ts: Date.now(), type: 'user', text: message,
				attachments: prepared.length ? prepared.map(({ name, mimeType, path }) => ({ name, mimeType, path })) : undefined,
			});
			this.changed();
			return;
		}
		const from = fromSessionId ? this.runtimes.get(fromSessionId) : undefined;
		if (!from) {
			// 사용자가 보드·흐름·보고에서 보낸 피드백이다. 앞 피드백을 고치는 중이면 대화에서 덧붙인 말처럼 받는다.
			if (!this.fixesFeedback(to)) { this.assertAvailable(to.record.issueKey); }
			if (to.record.issueKey) {
				this.appendTaskEvent({ issueKey: to.record.issueKey, kind: 'feedback', summary: oneLine(text), sessionId: toSessionId, sessionName: to.record.name, toSessionId });
			}
			// 글머리에 적힌 일감에 대한 말이다. 본문이나 파일 경로에 다른 일감 번호가 있어도 그 일감으로 옮기지 않는다.
			const addressed = addressedTaskKey(text);
			const adoptKey = addressed && this.journal.statusOf(addressed) !== undefined ? addressed : undefined;
			await this.submit(to, text, feedbackFiles, { chat: true, adopt: !!adoptKey, adoptKey });
			return;
		}
		await this.receiveFromSession(to, { id: from.record.id, name: from.record.name }, text);
	}

	/**
	 * 다른 세션이 보낸 글을 받는다. keepWork: 지금 하는 일을 새 지시로 바꾸지 않는다 (도우미 결과).
	 * raw: 글을 그대로 넘긴다 (세션 메시지 머리말을 붙이지 않는다). queued: 줄에 섰다가 넘기는 글이라 지금 대화로 받는다.
	 */
	async receiveFromSession(to: IRuntime, from: { readonly id: string; readonly name: string }, text: string, options: { readonly keepWork?: boolean; readonly raw?: boolean; readonly queued?: boolean; readonly journal?: boolean; readonly keepAwaiting?: boolean; readonly noticeKey?: string } = {}): Promise<void> {
		// 도우미와 리뷰어의 답은 맡긴 일감에 딸린 글이다. 일감이 끝난 뒤 늦게 와도 새 일감을 만들지 않는다.
		// 기다리는 사이 도우미가 닫힐 수 있어 보낸 세션을 먼저 본다.
		const sender = this.runtimes.get(from.id);
		const keepTask = !!options.keepWork || (!!sender && (this.isHelper(sender) || !!sender.record.reviewer));
		await to.taskQueue;
		this.journal.syncFromDisk();
		const asked = options.keepWork || options.queued ? undefined : this.askedTask(to, from, sender?.record, text);
		const about = asked ?? to.record.issueKey;
		const talks = !options.queued && !options.keepWork && !options.keepAwaiting;
		// 검토로 기록했지만 진행으로 보이는 일감에 온 글이다. 판정은 그 요청을 닫고, 닫고 나면 검토로 보여 받지 못하니 먼저 되돌린다.
		if (talks && about && this.journal.statusOf(about) === 'review' && this.taskStatus(about) === 'doing') { await this.reopen(about, to); }
		const note = () => { if (talks) { this.noteReview(to, from, text, about); } };
		if (this.leftOpen(to, asked)) {
			// 떠난 일감의 대화로 돌아가서 받는다. 지금 일감에 하던 일(차례·검토·멈춘 일)이나 사용자가 시킨 말이 남았으면 그 뒤에 받는다.
			const stalled = this.isStalled(to);
			const item: IQueuedMessage = { text, from, homeKey: asked, attachments: [] };
			note();
			to.queued.push(item);
			this.changed(true, true);
			if (to.state !== 'busy' && !stalled) { await this.deliverNextQueued(to); }
			if (to.state !== 'busy' && !this.inReview(to) && to.queued.includes(item)) {
				await this.notice(to, 'info', `"${from.name}" 세션의 답이 왔습니다. ${asked} 일감의 답이라, 지금 일감에 남은 질문이나 멈춘 일이 끝난 뒤에 넘깁니다.`);
			}
			return;
		}
		// 피드백을 고치는 중에는 다른 일을 받지 않지만, 고친 것을 다시 본 리뷰어의 판정은 그 일에 딸린 말이다.
		const reviewer = sender?.record.reviewer ? sender : sender?.record.helperOf ? this.runtimes.get(sender.record.helperOf) : undefined;
		const feedbackKey = !options.keepWork && reviewer?.record.reviewer && this.fixesFeedback(to) ? to.record.issueKey : undefined;
		if (!feedbackKey) { this.assertAvailable(to.record.issueKey); }
		// 이력을 읽는 사이 남은 리뷰가 끝나면 일감이 검토로 넘어가 이 글이 막힌다. 이 글의 차례가 끝날 때 다시 정한다 (noteReport).
		if (!options.keepWork) { to.record.finishWaits = undefined; }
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
		note(); // 새 지시로 적기 전에 요청을 닫으면, 이력을 읽는 사이 일감이 검토로 넘어가 이 글이 막힌다 (followTeams)
		if (to.record.issueKey && options.journal !== false) {
			this.appendTaskEvent({
				issueKey: to.record.issueKey, kind: 'message', summary: `${from.name} → ${to.record.name}: ${oneLine(text, 90)}`,
				sessionId: to.record.id, sessionName: to.record.name, fromSessionId: from.id, toSessionId: to.record.id,
			});
		}
		const wrapped = options.raw ? text : `[세션 메시지] 보낸 세션: ${from.name} (ID ${from.id}${to.record.reviewer && sender?.record.issueKey ? `, 일감 ${sender.record.issueKey}` : ''})\n\n${text}\n\n(답하려면 session_send 도구로 to="${from.id}" 에 보내세요.)`;
		const at = options.keepWork ? undefined : asked ?? to.record.issueKey; // 물어본 일감이 끝났어도, 줄 선 사이 다시 열리면 그 일감의 대화로 간다
		await this.deliver(to, wrapped, [], { noticeKey: options.noticeKey, keepTask, homeKey: at, feedbackKey }).catch(error => this.notice(to, 'error', (error as Error).message));
		this.changed();
	}

	/** 앙상블이 세션에 직접 보내는 안내 (사용자 지시처럼 대화에 남고, 쉬고 있으면 깨워서 전한다). */
	async tellSession(runtime: IRuntime, text: string): Promise<void> {
		await this.loadEntries(runtime);
		await this.addEntry(runtime, { id: this.newEntryId(), ts: Date.now(), type: 'user', text, broadcast: true });
		await this.deliver(runtime, text, []).catch(error => this.notice(runtime, 'error', (error as Error).message));
	}


	activeTask(runtime: IRuntime): boolean {
		const key = runtime.record.issueKey;
		const status = key && this.journal.statusOf(key);
		return status === 'doing' || status === 'review';
	}

	stayAwake(runtime: IRuntime): boolean {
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
			if (runtime.record.kind === SessionKind.Codex) this.sessionChanged(runtime);
		}
	}

	// Codex는 차례마다 실행되므로 대기 상태 표시에만 반영하고 빈 차례를 만들지 않는다.
	sessionState(runtime: IRuntime): SessionState {
		return runtime.state === 'idle' && runtime.record.kind === SessionKind.Codex && !runtime.record.hidden && this.activeTask(runtime)
			? 'awake' : runtime.state;
	}

	/** 이 세션이 맡은 일감의 검토 피드백을 고치고 있다. */
	fixesFeedback({ record }: IRuntime): boolean {
		return !!record.issueKey && this.journal.fixingFeedback(record.issueKey, record.id);
	}

	inReview(runtime: IRuntime): boolean {
		const key = runtime.record.issueKey;
		return !!key && this.reviewing(key);
	}

	/** 검토 중이거나 검토 피드백을 고치는 중이라 새 지시를 받지 않는 일감. */
	reviewing(key: string): boolean {
		return this.taskStatus(key) === 'review' || this.journal.fixingFeedback(key);
	}

	assertAvailable(key: string | undefined): void {
		if (!key) { return; }
		this.journal.syncFromDisk();
		if (this.journal.fixingFeedback(key)) {
			throw new Error(key + ' 일감은 검토 피드백을 고치는 중입니다. 덧붙일 말은 담당 대화에서 보내 주세요.');
		}
		if (this.reviewing(key)) {
			throw new Error(key + ' 일감은 검토 중입니다. 피드백은 관리창에서 그 일감을 체크하거나 일감 상세·보고서 이미지·영상에서 보내고, 새 일은 완료 후 맡겨 주세요.');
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
		// 검토로 기록했어도 요청한 리뷰를 보는 중이거나 일하는 세션이 있으면 아직 끝난 일감이 아니다 (taskStatus).
		return tasks.map(task => ({
			...task, sessionIds: task.sessionIds.filter(id => this.runtimes.has(id)),
			...(task.status === 'review' && this.taskStatus(task.issueKey) === 'doing' ? { status: 'doing' as const, progress: 95 } : {}),
		}));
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
		const recorded = this.journal.statusOf(issueKey);
		const current = status === 'done' ? recorded : this.taskStatus(issueKey);
		if (current === status) {
			return; // 같은 칸에 다시 놓았다. 바뀐 것이 없으니 남기지 않는다.
		}
		if (current === 'review' && status !== 'done') { throw new Error('검토 중인 일감은 완료로만 옮길 수 있습니다.'); }
		if (status === 'done' && current !== 'review') { throw new Error('검토 중인 일감만 완료로 옮길 수 있습니다.'); }
		if (recorded === 'review' && current === 'doing' && status !== 'review') { await this.reopen(issueKey); } // 기록은 검토라 그대로는 옮겨지지 않는다
		const labels: Record<TaskStatus, string> = { todo: '예정', doing: '진행', review: '검토', done: '완료', unknown: '보류' };
		// 완료로 옮기면 그때까지의 총 작업 시간과 참여한 에이전트 수를 함께 남긴다.
		const totals = status === 'done' ? await this.taskTotals(issueKey) : undefined;
		await this.journal.append({ issueKey, kind: 'status', summary: `사용자가 ${labels[status]}(으)로 옮김`, status, actor: 'user', ...totals });
		await this.journal.setStatus(issueKey, status);
		this.use('task-push')?.forgetHurry(issueKey);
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

	cleaning(record: IStoredSession): boolean {
		return !!record.cleanupKey && record.cleanupKey === record.issueKey;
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
			this.sessionChanged(runtime);
		}
		this.addReport({ kind: 'system', text: `일감 ${key} 을(를) 지웠습니다. 그 일감을 든 세션은 일감에서 풀었습니다.` });
		this.changed(true, true);
		this.tasksSignal.send();
	}

	/** 공급자가 알려 준 사용량 창 가운데 막힌 창이 풀리는 가장 늦은 때. 모르면 undefined. */
	private knownLimitReset(kind: SessionKind): number | undefined {
		const windows = this.providers.getAll().find(provider => provider.kind === kind)?.limits?.windows ?? [];
		const resets = windows.filter(window => window.status === 'rejected' && window.resetsAt && window.resetsAt > Date.now()).map(window => window.resetsAt!);
		return resets.length ? Math.max(...resets) : undefined;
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
					result.push({ sessionId: runtime.record.id, sessionName: runtime.record.name, kind: runtime.record.kind, entry, ...(runtime.pendingQuestions.has(entry.id) && { cards: runtime.pendingQuestions.size, answered: runtime.record.answered?.length || undefined }) });
				}
			}
		}
		return result.sort((a, b) => a.entry.ts - b.entry.ts);
	}

	// ---- 알아서 맡기기 ----

	/**
	 * 리뷰어에게는 리뷰 말고 다른 일을 맡기지 않는다 (관리창·휴대폰에서 직접 골라 맡기기·일괄 지시도). 맡길 수 없으면 그 까닭.
	 * 사용자가 리뷰어의 대화에 직접 쓰는 말과 다른 세션의 리뷰 요청은 막지 않는다.
	 */
	reviewerRefusal(runtime: IRuntime): string | undefined {
		if (this.isHelper(runtime)) {
			return '도우미 전용 세션에는 관리창에서 일을 맡길 수 없습니다.';
		}
		return runtime.record.reviewer
			? `"${runtime.record.name}" 세션은 리뷰어라 리뷰 말고 다른 일은 맡길 수 없습니다. 다른 세션을 고르거나, 리뷰어 지정을 푼 뒤 맡기세요.`
			: undefined;
	}

	dispatchCandidates(): IDispatchCandidate[] {
		this.journal.syncFromDisk();
		// 리뷰어는 지시 배정·오래 쉰 세션 정리 대상이 아니다 (사용자가 정한 역할만 한다)
		return [...this.runtimes.values()].filter(runtime => !this.inReview(runtime) && !runtime.record.reviewer && !this.isHelper(runtime)).map(runtime => {
			const record = runtime.record;
			const free = !record.issueKey || this.journal.statusOf(record.issueKey) === 'done';
			return {
				id: record.id, name: record.name, kind: record.kind, baseName: record.baseName, issueKey: record.issueKey, state: runtime.state,
				pastKeys: free ? [...Object.keys(record.conversations ?? {}), ...(record.conversationKey ? [record.conversationKey] : [])] : undefined,
				pendingQuestions: runtime.pendingPermissions.size + runtime.pendingQuestions.size + runtime.queued.length + runtime.held.length,
				keepAwake: record.keepAwake, hidden: record.hidden, lastActivityAt: record.lastActivityAt,
			};
		});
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

	async checkedSettings(kind: SessionKind, value: IDispatchSettings): Promise<IDispatchSettings> {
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

	/** 새 세션에 쓸 설정 가운데 그 AI 가 받는 값만 남긴다 (다른 AI 의 모델 이름 등은 버린다). */
	private async settingsFor(kind: SessionKind, settings: IDispatchSettings | undefined): Promise<IDispatchSettings> {
		if (!settings?.model && !settings?.effort && !settings?.permissionMode) {
			return {};
		}
		return this.supportedSettings(await this.providerOptions(kind), settings);
	}

	supportedSettings(options: IProviderOptions, settings: IDispatchSettings): IDispatchSettings {
		const keep = (value: string | undefined, choices: readonly { id: string; disabled?: boolean }[], fallback: string | undefined) =>
			value && (value === fallback || choices.some(choice => choice.id === value && !choice.disabled)) ? value : undefined;
		return {
			model: keep(settings.model, options.models, options.defaultModel),
			effort: keep(settings.effort, options.efforts, options.defaultEffort),
			permissionMode: keep(settings.permissionMode, options.permissionModes, options.defaultPermissionMode),
		};
	}

	isHelper(runtime: IRuntime): boolean {
		return !!runtime.record.helperOf || runtime.record.origin === 'helper';
	}

	/** 맡긴 세션의 모델(계열과 판)보다 높지 않으면 CLI 에 넘길 모델 이름. 판을 정한 이름은 그대로 지킨다. */
	allowedClaudeModel(requested: string | undefined, ceiling: string | undefined): string | undefined {
		const catalog = this.claudeModels.value;
		return claudeWithin(catalog, requested, ceiling) ? claudeModelId(catalog, requested) : undefined;
	}

	/** 모델을 고르지 않은 Claude 세션이 쓸 것으로 보는 모델 (짐작). sample 은 전체 ID, id 는 선택지의 ID. */
	claudeFallback(): { readonly sample?: string; readonly id?: string } {
		const catalog = this.claudeModels.value;
		const sample = [...this.runtimes.values()].map(runtime => runtime.record)
			.filter(record => record.kind === SessionKind.Claude && !record.model && record.liveModel)
			.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0]?.liveModel ?? catalog?.defaultModel;
		return { sample, id: claudeModelId(catalog, sample) ?? claudeModelId(catalog, claudeFamilyOf(catalog, sample)) };
	}

	/** 그 AI 의 모델들 (높은 것부터). Claude 는 계열 이름, Codex 는 이 계정의 목록 순서(앞이 권하는 모델)를 따른다. */
	modelOrder(kind: SessionKind): string[] {
		if (kind === SessionKind.Codex) {
			return (this.codexModels.value?.models ?? []).map(model => model.id);
		}
		return claudeFamilyOrder(this.claudeModels.value);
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
		if (this.limitTimer) {
			clearInterval(this.limitTimer);
		}
		// 끝낼 때는 모아 둔 저장을 모두 지금 디스크에 쓴다. 진행 중인 차례는 그대로 적혀 있어, 다시 켜면 이어서 한다.
		// 저장 하나가 실패해도 나머지 저장과 에이전트 끄기는 한다 (에이전트가 남아 돌지 않게).
		const failed = (error: unknown) => this.options.log(`끄는 중 오류: ${error instanceof Error ? error.message : error}`);
		runEach([
			// 휴대폰 연결·버스·시계부터 거둔다. 끄는 도중에 새 일이 들어오지 않는다.
			() => this.modules.dispose(),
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
			() => this.teardown.run(),
		], failed);
	}
}
