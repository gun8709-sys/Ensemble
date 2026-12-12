/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { homedir } from 'os';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ITask, ITaskEvent, TaskStatus } from '../common/sessionHub.js';
import { summarizeTaskEvents, taskProgress } from '../common/taskFlow.js';
import { appendFileDurable, writeFileDurable } from './durableFiles.js';

// AI일감 작업 기록. 일감이 생기고 끝나는 규칙은 common/taskFlow.ts 에 있다.
// 사건은 events.jsonl 에 한 줄씩 덧붙인다. scripts/task-event.mjs 로 에이전트가 직접 남길 수도 있다.
// 경로는 CODE_OSS_TASK_DIR 로 바꿀 수 있고, Windows 기본값은 %LOCALAPPDATA%\CodeOssTaskHistory 다.

export function resolveTaskDir(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env['CODE_OSS_TASK_DIR']?.trim();
	if (explicit) {
		return explicit;
	}
	if (isWindows) {
		return join(env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local'), 'CodeOssTaskHistory');
	}
	return join(env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state'), 'code-oss-task-history');
}

interface ITaskOverrides {
	title?: string;
	status?: TaskStatus;
	statusAt?: number;
	removedFromBoard?: boolean;
	/** 잘못 만들어져 지운 일감. 어디에도 보이지 않고, 번호는 다시 쓰지 않는다. */
	deleted?: boolean;
}

const VALID_STATUS = new Set<TaskStatus>(['todo', 'doing', 'done', 'unknown']);

/** 사건이 마지막으로 남긴 상태와 그 시각. 화면에서 바꾼 상태가 더 새것이면 그것을 쓴다. */
function resolveStatus(events: readonly ITaskEvent[], override: ITaskOverrides | undefined): TaskStatus {
	let status: TaskStatus = 'unknown';
	let statusAt = 0;
	for (const event of events) {
		if (event.status && VALID_STATUS.has(event.status)) {
			status = event.status;
			statusAt = event.ts;
		}
	}
	if (override?.status && (override.statusAt ?? 0) >= statusAt) {
		status = override.status;
	}
	return status;
}

export class TaskJournal extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly eventsPath: string;
	private readonly tasksPath: string;
	private events: ITaskEvent[] | undefined;
	private overrides: Record<string, ITaskOverrides> | undefined;
	private loadedSize = -1;
	private watcher: fs.FSWatcher | undefined;
	private readonly changeScheduler = this._register(new RunOnceScheduler(() => this.onFileChanged(), 250));
	/** 일감 키 → 상태. 기록이 바뀌면 다시 셈한다. */
	private statusCache: Map<string, TaskStatus> | undefined;
	private loading: Promise<void> | undefined;
	private disposed = false;

	constructor(readonly dir: string) {
		super();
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
		this.reload();
		if (this.disposed) {
			return;
		}
		try {
			this.watcher = fs.watch(this.dir, () => this.changeScheduler.schedule());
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
			for (const line of raw.split('\n')) {
				if (!line.trim()) {
					continue;
				}
				try {
					const event = JSON.parse(line) as ITaskEvent;
					if (event && typeof event.issueKey === 'string' && typeof event.kind === 'string') {
						events.push({ ...event, id: event.id ?? generateUuid(), ts: event.ts ?? 0, summary: String(event.summary ?? '') });
					}
				} catch {
					// 깨진 줄은 건너뛴다.
				}
			}
		} catch {
			this.loadedSize = 0;
		}
		events.sort((a, b) => a.ts - b.ts);
		this.events = events;
		this.statusCache = undefined;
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
		this._onDidChange.fire();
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
		const full: ITaskEvent = { ...rest, id: generateUuid(), ts: Date.now() };
		// 디스크에 먼저 쓰고 메모리에 올린다. 쓰지 못했으면 오류를 돌려주어, 남지 않은 사건이 화면에만 보이지 않게 한다.
		this.loadedSize += appendFileDurable(this.eventsPath, JSON.stringify(full) + '\n');
		this.events!.push(full);
		this.statusCache = undefined;
		if (title && !this.overrides![full.issueKey]?.title) {
			this.overrides![full.issueKey] = { ...this.overrides![full.issueKey], title };
			this.saveOverrides();
		}
		this._onDidChange.fire();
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
		this.statusCache = undefined;
		this.saveOverrides();
		this._onDidChange.fire();
	}

	async setTitle(issueKey: string, title: string): Promise<void> {
		await this.ensureLoaded();
		if (this.overrides![issueKey]?.title !== title) {
			this.overrides![issueKey] = { ...this.overrides![issueKey], title };
			this.saveOverrides();
			this._onDidChange.fire();
		}
	}

	async setRemoved(issueKey: string, removed: boolean): Promise<void> {
		await this.ensureLoaded();
		this.overrides![issueKey] = { ...this.overrides![issueKey], removedFromBoard: removed };
		this.saveOverrides();
		this._onDidChange.fire();
	}

	/** 일감을 지운다. 사건은 그대로 두고(번호를 다시 쓰지 않게) 보이지만 않게 한다. */
	async setDeleted(issueKey: string, deleted: boolean): Promise<void> {
		await this.ensureLoaded();
		this.overrides![issueKey] = { ...this.overrides![issueKey], deleted: deleted || undefined };
		this.statusCache = undefined;
		this.saveOverrides();
		this._onDidChange.fire();
	}

	/** 지운 일감인지. 읽기 전이면 false. */
	isDeleted(issueKey: string): boolean {
		return !!this.overrides?.[issueKey]?.deleted;
	}

	/**
	 * 읽어 둔 기록으로 본 일감 상태. 기록에 없는 일감이거나 아직 읽기 전이면 undefined.
	 * 세션 고르기처럼 기다릴 수 없는 곳에서 쓴다.
	 */
	statusOf(issueKey: string): TaskStatus | undefined {
		if (!this.events || this.isDeleted(issueKey)) {
			return undefined;
		}
		if (!this.statusCache) {
			const byKey = new Map<string, ITaskEvent[]>();
			for (const event of this.events) {
				const list = byKey.get(event.issueKey);
				if (list) {
					list.push(event);
				} else {
					byKey.set(event.issueKey, [event]);
				}
			}
			this.statusCache = new Map([...byKey].map(([key, events]) => [key, resolveStatus(events, this.overrides?.[key])]));
		}
		return this.statusCache.get(issueKey);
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
			// 제목은 화면에서 정한 값이 먼저고, 없으면 사건에 실려 온 제목(scripts/task-event.mjs --title)을 쓴다.
			let eventTitle = '';
			for (const event of value.events) {
				const candidate = (event as ITaskEvent & { title?: unknown }).title;
				if (typeof candidate === 'string' && candidate) {
					eventTitle = candidate;
				}
			}
			tasks.push({
				issueKey,
				title: override.title ?? eventTitle,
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

	override dispose(): void {
		this.disposed = true;
		this.watcher?.close();
		super.dispose();
	}
}
