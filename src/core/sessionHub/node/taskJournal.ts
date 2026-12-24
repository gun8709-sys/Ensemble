import * as fs from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { DelayedTask, Listen, Signal, Teardown } from '../common/signal.js';
import { ITask, ITaskEvent, TaskStatus } from '../common/sessionHub.js';
import { ITalkSpan, taskTalkSpans } from '../common/conversationSearch.js';
import { summarizeTaskEvents, taskProgress } from '../common/taskFlow.js';
import { appendFileDurable, writeFileDurable } from './durableFiles.js';

const isWindows = process.platform === 'win32';

// AI일감 작업 기록. 일감이 생기고 끝나는 규칙은 common/taskFlow.ts 에 있다.
// 사건은 events.jsonl 에 한 줄씩 덧붙인다. scripts/task-event.mjs 로 에이전트가 직접 남길 수도 있다.
// 경로는 ENSEMBLE_TASK_DIR 로 바꿀 수 있고, Windows 기본값은 %LOCALAPPDATA%\EnsembleTasks 다.
// 예전 이름 폴더(CodeOssTaskHistory)가 있으면 처음 켤 때 새 이름으로 옮기고, 예전 자리에는 새 폴더로 가는 연결을 남긴다.

export function resolveTaskDir(env: NodeJS.ProcessEnv = process.env, log?: (message: string) => void): string {
	const explicit = env['ENSEMBLE_TASK_DIR']?.trim();
	if (explicit) {
		return explicit;
	}
	const base = isWindows ? env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local') : env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state');
	return isWindows
		? moveLegacyTaskDir(join(base, 'EnsembleTasks'), join(base, 'CodeOssTaskHistory'), log)
		: moveLegacyTaskDir(join(base, 'ensemble-tasks'), join(base, 'code-oss-task-history'), log);
}

/**
 * 예전 이름의 일감 기록 폴더를 새 이름으로 옮기고, 쓸 폴더를 돌려준다.
 * 새 폴더가 이미 있으면 그대로 쓴다. 옮기지 못하면(다른 프로그램이 열고 있음 등) 예전 폴더를 그대로 쓴다.
 * 옮긴 뒤 예전 자리에는 새 폴더로 가는 연결(Windows junction)을 남겨, 예전 경로로 쓰는 늦은 기록도 새 폴더에 모이게 한다.
 * 연결을 못 남기면 옮기기를 되돌려 예전 폴더를 쓴다 (TaskJournal 이 폴더를 열기 전에 불리므로 되돌려도 안전하다).
 * 옮기는 동안 폴더 안에 표시 파일을 둔다. 옮긴 뒤 연결을 남기기 전에 꺼졌으면, 다음에 켤 때 그 표시를 보고 연결을 마저 남긴다.
 */
export function moveLegacyTaskDir(current: string, legacy: string, log?: (message: string) => void): string {
	let stat: fs.Stats | undefined;
	try {
		stat = fs.lstatSync(legacy);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !fs.existsSync(current)) {
			// 예전 폴더가 있는지조차 알 수 없으면, 빈 새 폴더를 만들지 않고 예전 경로를 그대로 쓴다.
			log?.(`예전 일감 기록 폴더를 확인하지 못해 예전 폴더를 씁니다: ${(error as Error).message}`);
			return legacy;
		}
		stat = undefined;
	}
	const legacyIsRealDir = !!stat && stat.isDirectory() && !stat.isSymbolicLink();
	if (fs.existsSync(current)) {
		if (fs.existsSync(join(current, MOVING_MARK))) {
			// 옮긴 뒤 연결을 남기기 전에 꺼졌다. 예전 자리가 비어 있으면 연결을 마저 남긴다.
			return stat ? finishMove(current, legacy, log) : linkLegacy(current, legacy, log);
		}
		if (legacyIsRealDir) {
			log?.(`예전 일감 기록 폴더가 새 폴더와 따로 남아 있습니다 (예전 경로로 쓴 기록은 새 폴더에 보이지 않음): ${legacy}`);
		}
		return current;
	}
	if (!legacyIsRealDir) {
		return current;
	}
	try {
		fs.writeFileSync(join(legacy, MOVING_MARK), '');
	} catch {
		// 표시를 못 남겨도 옮긴다 (옮기기와 연결 사이에 꺼질 때만 연결을 다시 못 남긴다).
	}
	try {
		fs.renameSync(legacy, current);
	} catch (error) {
		removeMark(legacy);
		log?.(`일감 기록 폴더를 새 이름으로 옮기지 못해 예전 폴더를 씁니다: ${(error as Error).message}`);
		return legacy;
	}
	return linkLegacy(current, legacy, log);
}

/** 옮기는 중임을 알리는 표시 파일 (새 폴더에 남아 있으면 연결을 남기기 전에 꺼진 것). */
const MOVING_MARK = '.moving-to-new-name';

function removeMark(dir: string): void {
	try {
		fs.unlinkSync(join(dir, MOVING_MARK));
	} catch {
		// 이미 없다.
	}
}

/** 옮긴 새 폴더를 가리키는 연결을 예전 자리에 남긴다. 못 남기면 옮기기를 되돌려 예전 폴더를 쓴다. */
function linkLegacy(current: string, legacy: string, log?: (message: string) => void): string {
	try {
		fs.symlinkSync(current, legacy, 'junction');
	} catch (error) {
		// 연결 없이 새 폴더만 쓰면 예전 경로로 쓰는 쪽과 기록이 갈라진다. 되돌리고 다음에 다시 옮긴다.
		const linkError = (error as Error).message;
		try {
			fs.renameSync(current, legacy);
			removeMark(legacy);
			log?.(`예전 일감 기록 자리에 새 폴더 연결을 남기지 못해 옮기기를 되돌리고 예전 폴더를 씁니다: ${linkError}`);
			return legacy;
		} catch (undoError) {
			removeMark(current);
			log?.(`예전 일감 기록 자리에 새 폴더 연결을 남기지 못했고 되돌리지도 못해 새 폴더를 씁니다: ${linkError} / ${(undoError as Error).message}`);
			return current;
		}
	}
	removeMark(current);
	log?.(`일감 기록 폴더를 새 이름으로 옮겼습니다: ${current}`);
	return current;
}

/** 표시가 남은 새 폴더인데 예전 자리에 무언가 있다 (연결을 남긴 뒤 표시를 지우기 전에 꺼졌거나, 그사이 예전 경로로 쓴 쪽이 폴더를 만들었다). */
function finishMove(current: string, legacy: string, log?: (message: string) => void): string {
	removeMark(current);
	let isLink = false;
	try {
		isLink = fs.lstatSync(legacy).isSymbolicLink();
	} catch {
		// 그사이 없어졌다.
	}
	if (!isLink) {
		log?.(`예전 일감 기록 폴더가 새 폴더와 따로 남아 있습니다 (예전 경로로 쓴 기록은 새 폴더에 보이지 않음): ${legacy}`);
	}
	return current;
}

interface ITaskOverrides {
	title?: string;
	status?: TaskStatus;
	statusAt?: number;
	removedFromBoard?: boolean;
	/** 잘못 만들어져 지운 일감. 어디에도 보이지 않고, 번호는 다시 쓰지 않는다. */
	deleted?: boolean;
}

const VALID_STATUS = new Set<TaskStatus>(['unknown', 'todo', 'doing', 'review', 'done']);

// 도우미가 기록한 작업은 남기되, 그 작업의 검토 요청을 부모 일감의 검토로 해석하지 않는다.
// 이미 완료한 예전 일감(done)과 사용자가 직접 바꾼 상태는 보존한다.
function helperKey(event: ITaskEvent): string | undefined {
	const id = event.kind === 'fork' ? event.toSessionId : event.kind === 'join' ? event.fromSessionId : undefined;
	return id ? event.issueKey + ':' + id : undefined;
}

function taskEvent(event: ITaskEvent, helpers: Set<string>): ITaskEvent {
	return event.status === 'review' && event.actor !== 'user' && event.actor !== 'system'
		&& event.sessionId && helpers.has(event.issueKey + ':' + event.sessionId)
		? { ...event, status: undefined } : event;
}

/** 검토로 기록했지만 아직 하는 일이 있어 앙상블이 진행으로 되돌린 사건 (SessionHubCore.reopen). */
function reopens(event: ITaskEvent): boolean {
	return event.kind === 'status' && event.status === 'doing' && event.actor === 'system';
}

/** 사건이 마지막으로 남긴 상태와 그 시각. 화면에서 바꾼 상태가 더 새것이면 그것을 쓴다. */
function resolveStatus(events: readonly ITaskEvent[], override: ITaskOverrides | undefined): TaskStatus {
	let status: TaskStatus = 'unknown';
	let statusAt = 0;
	for (const event of events) {
		if (event.status && VALID_STATUS.has(event.status)) {
			// 검토 중에 늦게 도착한 작업 기록이 잠금을 풀지 못하게 한다.
			if (status === 'review' && !(event.kind === 'feedback' && event.actor === 'user' && event.status === 'doing') && !(event.status === 'done' && event.kind === 'status' && event.actor === 'user') && !reopens(event)) { continue; }
			status = event.status;
			statusAt = event.ts;
		}
	}
	if (status !== 'review' && override?.status && (override.statusAt ?? 0) > statusAt) {
		status = override.status;
	}
	return status;
}

/** 마지막으로 검토가 된 것이 사용자가 직접 옮겨서다. */
function movedByUser(events: readonly ITaskEvent[]): boolean {
	const last = events.findLast(event => (event.kind === 'status' && event.status === 'review' && event.actor === 'user') || (event.kind === 'feedback' && event.actor === 'user' && event.status === 'doing') || reopens(event));
	return last?.status === 'review';
}

/** 사건에 실려 온 제목 (scripts/task-event.mjs --title). 여럿이면 마지막 것, 없으면 빈 글. */
function resolveTitle(events: readonly ITaskEvent[]): string {
	let title = '';
	for (const event of events) {
		const candidate = (event as ITaskEvent & { title?: unknown }).title;
		if (typeof candidate === 'string' && candidate) {
			title = candidate;
		}
	}
	return title;
}

export class TaskJournal {

	private readonly teardown = new Teardown();

	private readonly changeSignal = this.teardown.hold(new Signal<void>());
	readonly onChange: Listen<void> = this.changeSignal.listen;

	private readonly eventsPath: string;
	private readonly tasksPath: string;
	private events: ITaskEvent[] | undefined;
	private overrides: Record<string, ITaskOverrides> | undefined;
	private loadedSize = -1;
	private legacyBytes = 0;
	private readonly helpers = new Set<string>();
	private watcher: fs.FSWatcher | undefined;
	private readonly changeScheduler = this.teardown.hold(new DelayedTask(() => this.onFileChanged(), 250));
	/** 일감 키 → 상태와 사건에 실려 온 제목. 기록이 바뀌면 다시 셈한다. */
	private digestCache: Map<string, { readonly status: TaskStatus; readonly title: string; readonly byUser: boolean }> | undefined;
	private loading: Promise<void> | undefined;
	private disposed = false;

	constructor(readonly dir: string) {
		this.eventsPath = join(dir, 'events.jsonl');
		this.tasksPath = join(dir, 'tasks.json');
	}

	/** 처음 한 번만 읽는다. 동시에 여러 곳에서 불러도 읽기는 한 번이라, 그사이 덧붙인 사건이 사라지지 않는다. */
	ensureLoaded(): Promise<void> {
		if (!this.loading) {
			const loading = this.load();
			this.loading = loading;
			// 폴더를 잠깐 열 수 없었으면 다음에 부를 때 다시 읽는다. 실패를 기억해 두면 다시 켤 때까지 기록이 모두 막힌다.
			loading.catch(() => {
				if (this.loading === loading) {
					this.loading = undefined;
				}
			});
		}
		return this.loading;
	}

	private async load(): Promise<void> {
		await fs.promises.mkdir(this.dir, { recursive: true });
		// 처음 적용하기 전 기록만 예전 자동 완료를 인정한다. 구버전 스크립트가 나중에 쓴 done도 검토 대상이다.
		const marker = join(this.dir, 'review-start.offset');
		if (!fs.existsSync(marker)) {
			const size = fs.existsSync(this.eventsPath) ? fs.statSync(this.eventsPath).size : 0;
			try { fs.writeFileSync(marker, String(size), { flag: 'wx' }); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
		}
		this.legacyBytes = Number(fs.readFileSync(marker, 'utf8')) || 0;
		this.reload();
		if (this.disposed) {
			return;
		}
		try {
			this.watcher = fs.watch(this.dir, () => this.changeScheduler.start());
			this.watcher.on('error', () => { /* 감시가 끊겨도 직접 기록한 사건은 계속 반영된다 */ });
		} catch {
			// 감시를 지원하지 않는 위치다.
		}
	}

	/**
	 * 파일에서 다시 읽는다. 동기로 읽어, 읽는 사이에 이 앱이 덧붙인 사건이 메모리에서 빠지는 일이 없다.
	 * 읽은 바이트 수를 그대로 기억해, 같은 파일을 두고 크기가 달라 보여 거듭 다시 읽지 않는다.
	 */
	private reload(): void {
		const events: ITaskEvent[] = [];
		try {
			// eslint-disable-next-line local/code-no-sync-fs -- Appends are synchronous and durable; reading synchronously keeps the events in memory and loadedSize consistent, an async read could interleave with an append and lose or double it.
			const bytes = fs.readFileSync(this.eventsPath);
			this.loadedSize = bytes.length;
			const raw = bytes.toString('utf8').replace(/^﻿/, '');
			let offset = bytes.length - Buffer.byteLength(raw);
			for (const line of raw.split('\n')) {
				offset += Buffer.byteLength(line) + 1;
				if (!line.trim()) {
					continue;
				}
				try {
					const event = JSON.parse(line) as ITaskEvent;
					if (event && typeof event.issueKey === 'string' && typeof event.kind === 'string') {
						const status = offset - 1 > this.legacyBytes && event.status === 'done' && !(event.kind === 'status' && event.actor === 'user') ? 'review' : event.status;
						events.push({ ...event, status, id: event.id ?? randomUUID(), ts: event.ts ?? 0, summary: String(event.summary ?? '') });
					}
				} catch {
					// 깨진 줄은 건너뛴다.
				}
			}
		} catch {
			this.loadedSize = 0;
		}
		events.sort((a, b) => a.ts - b.ts);
		// 스크립트와 엔진의 기록 순서가 뒤바뀌어도 먼저 분담 관계를 모두 확인한다.
		this.helpers.clear();
		for (const event of events) {
			const key = helperKey(event);
			if (key) this.helpers.add(key);
		}
		this.events = events.map(event => taskEvent(event, this.helpers));
		this.digestCache = undefined;
		this.overrides = this.readOverrides();
	}

	/** 화면에서 정한 상태·제목. 파일이 깨졌으면 지난번에 온전히 쓴 사본(tasks.json.bak)으로 되살린다. */
	private readOverrides(): Record<string, ITaskOverrides> {
		for (const path of [this.tasksPath, `${this.tasksPath}.bak`]) {
			try {
				// eslint-disable-next-line local/code-no-sync-fs -- Part of the synchronous reload above; the overrides must match the events read in the same step.
				const value = JSON.parse(fs.readFileSync(path, 'utf8').replace(/^﻿/, ''));
				if (value && typeof value === 'object' && !Array.isArray(value)) {
					return value;
				}
			} catch {
				// 없거나 깨졌다. 사본을 본다.
			}
		}
		return {};
	}

	private onFileChanged(): void {
		if (this.disposed || !this.events) {
			return;
		}
		try {
			// eslint-disable-next-line local/code-no-sync-fs -- Compared with loadedSize, which synchronous appends update; an async stat could see a size from before an append made meanwhile.
			if (fs.statSync(this.eventsPath).size === this.loadedSize) {
				return;
			}
		} catch {
			return;
		}
		this.reload();
		this.changeSignal.send();
	}

	/**
	 * 다른 프로세스(에이전트의 기록 스크립트)가 덧붙인 사건을 지금 읽는다. 감시 알림은 조금 늦게 오므로,
	 * 방금 남긴 완료를 보고 판단해야 할 때 (끝난 일감에 지시를 보내 다시 열지 않게) 먼저 부른다. 바뀐 것이 없으면 아무것도 하지 않는다.
	 */
	syncFromDisk(): void {
		this.onFileChanged();
	}

	/** 사건을 남긴다. 돌아오면 이미 디스크에 닿아 있다. */
	async append(event: Omit<ITaskEvent, 'id' | 'ts'> & { readonly title?: string }): Promise<ITaskEvent> {
		await this.ensureLoaded();
		const { title, ...rest } = event;
		const full = taskEvent({ ...rest, id: randomUUID(), ts: Date.now() }, this.helpers);
		// 디스크에 먼저 쓰고 메모리에 올린다. 쓰지 못했으면 오류를 돌려주어, 남지 않은 사건이 화면에만 보이지 않게 한다.
		this.loadedSize += appendFileDurable(this.eventsPath, JSON.stringify(full) + '\n');
		const key = helperKey(full);
		if (key && !this.helpers.has(key)) {
			this.helpers.add(key);
			for (let i = this.events!.length - 1; i >= 0; i--) {
				const previous = this.events![i];
				if (previous.issueKey === full.issueKey && previous.status === 'review') {
					this.events![i] = taskEvent(previous, this.helpers);
				}
			}
		}
		this.events!.push(full);
		this.digestCache = undefined;
		if (title && !this.overrides![full.issueKey]?.title) {
			this.overrides![full.issueKey] = { ...this.overrides![full.issueKey], title };
			this.saveOverrides();
		}
		this.changeSignal.send();
		return full;
	}

	/**
	 * 화면에서 정한 상태·제목을 저장한다. 임시 파일에 쓰고 디스크에 내린 뒤 바꿔 넣어, 쓰는 도중 꺼져도 옛 내용이 온전히 남는다.
	 * 바꾸기 전의 온전한 내용은 tasks.json.bak 으로 하나 더 둔다.
	 */
	private saveOverrides(): void {
		const body = JSON.stringify(this.overrides, undefined, '\t');
		writeFileDurable(this.tasksPath, body);
		try {
			writeFileDurable(`${this.tasksPath}.bak`, body);
		} catch {
			// 사본은 못 써도 본 파일은 이미 저장되었다.
		}
	}

	async setStatus(issueKey: string, status: TaskStatus): Promise<void> {
		await this.ensureLoaded();
		this.overrides![issueKey] = { ...this.overrides![issueKey], status, statusAt: Date.now() };
		this.digestCache = undefined;
		this.saveOverrides();
		this.changeSignal.send();
	}

	async setTitle(issueKey: string, title: string): Promise<void> {
		await this.ensureLoaded();
		if (this.overrides![issueKey]?.title !== title) {
			this.overrides![issueKey] = { ...this.overrides![issueKey], title };
			this.saveOverrides();
			this.changeSignal.send();
		}
	}

	async setRemoved(issueKey: string, removed: boolean): Promise<void> {
		await this.ensureLoaded();
		this.overrides![issueKey] = { ...this.overrides![issueKey], removedFromBoard: removed };
		this.saveOverrides();
		this.changeSignal.send();
	}

	/** 일감을 지운다. 사건은 그대로 두고(번호를 다시 쓰지 않게) 보이지만 않게 한다. */
	async setDeleted(issueKey: string, deleted: boolean): Promise<void> {
		await this.ensureLoaded();
		this.overrides![issueKey] = { ...this.overrides![issueKey], deleted: deleted || undefined };
		this.digestCache = undefined;
		this.saveOverrides();
		this.changeSignal.send();
	}

	/** 지운 일감인지. 읽기 전이면 false. */
	isDeleted(issueKey: string): boolean {
		return !!this.overrides?.[issueKey]?.deleted;
	}

	/** 수정 중에도 다른 일의 배정은 막고 질문과 도우미 결과만 받는다. */
	fixingFeedback(key: string, sessionId?: string): boolean {
		if (this.statusOf(key) !== 'doing' || !this.events) { return false; }
		for (let i = this.events.length - 1; i >= 0; i--) {
			const e = this.events[i];
			if (e.issueKey !== key) { continue; }
			if (e.kind === 'feedback' && e.actor === 'user' && e.status === 'doing') { return !sessionId || e.toSessionId === sessionId; }
			if (e.status === 'review' || e.status === 'done') { break; }
		}
		return false;
	}

	/** 지금의 검토가 사용자가 직접 옮긴 것이다. */
	reviewedByUser(key: string): boolean {
		return !!this.digest(key)?.byUser;
	}

	/**
	 * 읽어 둔 기록으로 본 일감 상태. 기록에 없는 일감이거나 아직 읽기 전이면 undefined.
	 * 세션 고르기처럼 기다릴 수 없는 곳에서 쓴다.
	 */
	statusOf(issueKey: string): TaskStatus | undefined {
		return this.digest(issueKey)?.status;
	}

	/** 읽어 둔 기록으로 본 일감 이름 (화면·에이전트가 정한 제목이 먼저). 이름이 없거나 지운 일감이면 빈 글. */
	titleOf(issueKey: string): string {
		return this.isDeleted(issueKey) ? '' : this.overrides?.[issueKey]?.title ?? this.digest(issueKey)?.title ?? '';
	}

	private digest(issueKey: string): { readonly status: TaskStatus; readonly title: string; readonly byUser: boolean } | undefined {
		if (!this.events || this.isDeleted(issueKey)) {
			return undefined;
		}
		if (!this.digestCache) {
			const byKey = new Map<string, ITaskEvent[]>();
			for (const event of this.events) {
				const list = byKey.get(event.issueKey);
				if (list) {
					list.push(event);
				} else {
					byKey.set(event.issueKey, [event]);
				}
			}
			this.digestCache = new Map([...byKey].map(([key, events]) => [key, { status: resolveStatus(events, this.overrides?.[key]), title: resolveTitle(events), byUser: movedByUser(events) }]));
		}
		return this.digestCache.get(issueKey);
	}

	/** 지금까지 기록된 일감 키. */
	async keys(): Promise<string[]> {
		await this.ensureLoaded();
		return [...new Set([...this.events!.map(event => event.issueKey), ...Object.keys(this.overrides!)])];
	}

	async getEvents(issueKey: string): Promise<ITaskEvent[]> {
		await this.ensureLoaded();
		return this.events!.filter(event => event.issueKey === issueKey);
	}

	/** 세션마다 그 일감의 대화가 오간 때. */
	async getTalkSpans(issueKey: string): Promise<Map<string, ITalkSpan[]>> {
		await this.ensureLoaded();
		return taskTalkSpans(this.events!, issueKey);
	}

	/** 사건에 마지막으로 적힌 세션 이름 (issueKey 를 주면 그 일감의 사건에서만). 닫힌 세션의 이름을 알아낼 때 쓴다. */
	sessionNameOf(sessionId: string, issueKey?: string): string | undefined {
		return this.events?.findLast(event => event.sessionId === sessionId && event.sessionName && (!issueKey || event.issueKey === issueKey))?.sessionName;
	}

	/**
	 * 사건을 일감별로 접어 보드에 올릴 목록을 만든다.
	 * @param assigned 현재 세션에 배정된 일감 키 → 세션 ID 목록
	 */
	async getTasks(assigned: Map<string, string[]>): Promise<ITask[]> {
		await this.ensureLoaded();
		const byKey = new Map<string, { events: ITaskEvent[]; sessions: Set<string> }>();
		const entry = (key: string) => {
			let value = byKey.get(key);
			if (!value) {
				value = { events: [], sessions: new Set() };
				byKey.set(key, value);
			}
			return value;
		};
		for (const event of this.events!) {
			const value = entry(event.issueKey);
			value.events.push(event);
			if (event.sessionId) {
				value.sessions.add(event.sessionId);
			}
		}
		for (const [key, sessionIds] of assigned) {
			const value = entry(key);
			for (const id of sessionIds) {
				value.sessions.add(id);
			}
		}
		const tasks: ITask[] = [];
		for (const [issueKey, value] of byKey) {
			const override = this.overrides![issueKey] ?? {};
			if (override.deleted) {
				continue;
			}
			const lastEvent = value.events[value.events.length - 1];
			const status = resolveStatus(value.events, override);
			const summary = summarizeTaskEvents(value.events, status);
			tasks.push({
				issueKey,
				// 제목은 화면에서 정한 값이 먼저고, 없으면 사건에 실려 온 제목을 쓴다.
				title: override.title ?? resolveTitle(value.events),
				status,
				sessionIds: [...value.sessions],
				eventCount: value.events.length,
				lastEvent,
				updatedAt: Math.max(lastEvent?.ts ?? 0, override.statusAt ?? 0),
				removedFromBoard: !!override.removedFromBoard,
				purpose: summary.purpose,
				progress: taskProgress(value.events, status),
				createdAt: summary.createdAt,
				closedAt: summary.closedAt,
				changes: summary.changes,
				origin: summary.origin,
				workMs: summary.workMs,
				agentMs: summary.agentMs,
				agentCount: summary.agentCount,
			});
		}
		tasks.sort((a, b) => b.updatedAt - a.updatedAt || a.issueKey.localeCompare(b.issueKey));
		return tasks;
	}

	dispose(): void {
		this.disposed = true;
		this.watcher?.close();
		this.teardown.run();
	}
}
