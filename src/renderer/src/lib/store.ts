// 화면 전체가 함께 보는 상태. 엔진 사건을 받아 고치고, 한 화면 그림(프레임)에 한 번만 알린다.

import { createChatHistoryLifetime } from '@shared/chatHistoryLifetime';
import { useSyncExternalStore } from 'react';
import type { IMobileConnectStatus } from '@core/mobileConnect';
import type { IPcUpdateStatus } from '@core/pcUpdate';
import type {
	IPendingQuestion, IProviderStatus, ISessionEntryEvent, ISessionHubSnapshot, ISessionReport, ITask, SessionEntry,
} from '@core/sessionHub';
import { hub, mobile, native, transport, updater } from './engine';

interface IToast {
	readonly id: number;
	readonly kind: 'info' | 'ok' | 'error';
	readonly text: string;
}

interface IAppState {
	readonly ready: boolean;
	readonly snapshot: ISessionHubSnapshot | undefined;
	readonly providers: readonly IProviderStatus[];
	readonly tasks: readonly ITask[];
	readonly reports: readonly ISessionReport[];
	readonly questions: readonly IPendingQuestion[];
	readonly mobile: IMobileConnectStatus | undefined;
	/** PC 앱 업데이트 (PC 창에서만). */
	readonly update: IPcUpdateStatus | undefined;
	/** 열어 본 세션의 대화. 열지 않은 세션은 없다. */
	readonly histories: Readonly<Record<string, readonly SessionEntry[]>>;
	readonly toasts: readonly IToast[];
	/** 열려 있는 로그인 안내 (AI 종류). */
	readonly loginGuide: string | undefined;
}

let state: IAppState = {
	ready: false,
	snapshot: undefined,
	providers: [],
	tasks: [],
	reports: [],
	questions: [],
	mobile: undefined,
	update: undefined,
	histories: {},
	toasts: [],
	loginGuide: undefined,
};

const listeners = new Set<() => void>();
let scheduled = false;

function flushListeners(): void {
	scheduled = false;
	for (const listener of [...listeners]) {
		listener();
	}
}

/** 한 화면 그림에 한 번만 알린다. 창이 가려져 그림을 그리지 않을 때도 늦지 않게 타이머로 알린다. */
function notify(): void {
	if (scheduled) {
		return;
	}
	scheduled = true;
	if (document.visibilityState === 'visible') {
		requestAnimationFrame(flushListeners);
		setTimeout(() => scheduled && flushListeners(), 100);
	} else {
		setTimeout(flushListeners, 50);
	}
}

export function setState(change: Partial<IAppState> | ((current: IAppState) => Partial<IAppState>)): void {
	const patch = typeof change === 'function' ? change(state) : change;
	state = { ...state, ...patch };
	notify();
}

export function getState(): IAppState {
	return state;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** 상태 일부를 본다. selector 는 같은 값이면 같은 참조를 돌려줘야 한다. */
export function useStore<T>(selector: (state: IAppState) => T): T {
	return useSyncExternalStore(subscribe, () => selector(state));
}

// ---- 알림 띠 ----

let toastId = 0;
export function toast(text: string, kind: IToast['kind'] = 'info'): void {
	const id = ++toastId;
	setState(current => ({ toasts: [...current.toasts, { id, kind, text }].slice(-4) }));
	setTimeout(() => setState(current => ({ toasts: current.toasts.filter(item => item.id !== id) })), kind === 'error' ? 6000 : 3200);
}

/** 엔진 호출이 실패하면 알림 띠로 알린다. */
export async function attempt<T>(work: Promise<T>, failure = '하지 못했습니다'): Promise<T | undefined> {
	try {
		return await work;
	} catch (error) {
		toast(`${failure}: ${error instanceof Error ? error.message : String(error)}`, 'error');
		return undefined;
	}
}

// ---- 엔진에서 받아 오기 ----

let questionKey = '';
async function refreshQuestions(): Promise<void> {
	const questions = await hub.getPendingQuestions().catch(() => undefined);
	if (questions) {
		setState({ questions });
	}
}

let tasksTimer: ReturnType<typeof setTimeout> | undefined;
function refreshTasksSoon(): void {
	clearTimeout(tasksTimer);
	tasksTimer = setTimeout(async () => {
		const tasks = await hub.getTasks().catch(() => undefined);
		if (tasks) {
			setState({ tasks });
		}
	}, 150);
}

function onSnapshot(snapshot: ISessionHubSnapshot): void {
	setState({ snapshot });
	const key = snapshot.sessions.map(session => `${session.id}:${session.pendingQuestions}`).join('|');
	if (key !== questionKey) {
		questionKey = key;
		void refreshQuestions();
	}
}

function applyEntry(event: ISessionEntryEvent): void {
	const history = state.histories[event.sessionId];
	if (!history) {
		return;
	}
	let next: SessionEntry[] | undefined;
	if (event.kind === 'add' && event.entry) {
		next = [...history, event.entry];
	} else if (event.kind === 'update' && event.entry) {
		const index = history.findIndex(entry => entry.id === event.entry!.id);
		next = [...history];
		if (index >= 0) {
			next[index] = event.entry;
		} else {
			next.push(event.entry);
		}
	} else if (event.kind === 'delta' && event.entryId && event.delta) {
		const index = history.findLastIndex(entry => entry.id === event.entryId);
		if (index >= 0) {
			const entry = history[index];
			if (entry.type === 'assistant' || entry.type === 'thinking') {
				next = [...history];
				next[index] = { ...entry, text: entry.text + event.delta };
			}
		}
	}
	if (next) {
		setState(current => ({ histories: { ...current.histories, [event.sessionId]: next } }));
	}
}

/** 세션 대화를 받아 두고 이후 사건을 반영한다. */
const historyRequests = new Map<string, Promise<boolean>>();
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelHistoryRefresh(sessionId: string): void {
	clearTimeout(refreshTimers.get(sessionId));
	refreshTimers.delete(sessionId);
}

export const chatHistoryLifetime = createChatHistoryLifetime(forgetHistory, 120_000);

export function loadHistory(sessionId: string, force = false): Promise<boolean> {
	if (!force) {
		if (state.histories[sessionId]) return Promise.resolve(true);
		const pending = historyRequests.get(sessionId);
		if (pending) return pending;
	}
	cancelHistoryRefresh(sessionId);
	const request = hub.getHistory(sessionId).then(history => {
		if (historyRequests.get(sessionId) !== request) return false;
		setState(current => ({ histories: { ...current.histories, [sessionId]: history } }));
		return true;
	}, () => {
		if (force && historyRequests.get(sessionId) === request && state.histories[sessionId]) {
			refreshTimers.set(sessionId, setTimeout(() => void loadHistory(sessionId, true), 5000));
		}
		return false;
	}).finally(() => {
		if (historyRequests.get(sessionId) === request) historyRequests.delete(sessionId);
	});
	historyRequests.set(sessionId, request);
	return request;
}

function forgetHistory(sessionId: string): void {
	cancelHistoryRefresh(sessionId);
	historyRequests.delete(sessionId);
	if (!state.histories[sessionId]) {
		return;
	}
	setState(current => {
		const histories = { ...current.histories };
		delete histories[sessionId];
		return { histories };
	});
}

const reportListeners = new Set<(report: ISessionReport) => void>();
/** 새 보고를 들을 때 (데스크톱 알림 등). 알리지 않는 기록(quiet)은 오지 않는다. */
export function onReport(listener: (report: ISessionReport) => void): () => void {
	reportListeners.add(listener);
	return () => reportListeners.delete(listener);
}

const BUILD_KEY = 'ensemble.lastBuild';

/** 지난번에 본 코드와 빌드가 다르면 (패치를 끄지 않고 적용해 창이 새로 읽혔거나 다시 시작) 알린다. */
function noteCodeChange(status: IPcUpdateStatus | undefined): void {
	const build = status?.current.build;
	if (!build) {
		return;
	}
	const before = Number(localStorage.getItem(BUILD_KEY)) || 0;
	if (before !== build) {
		localStorage.setItem(BUILD_KEY, String(build));
		if (before) {
			const when = new Date(build).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
			toast(`새 버전으로 바꿨습니다 (${when} 빌드). 세션과 대화는 그대로입니다.`, 'ok');
		}
	}
}

async function loadAll(): Promise<void> {
	const [snapshot, providers, tasks, reports, mobileStatus, updateStatus] = await Promise.all([
		hub.getSnapshot(),
		hub.getProviders().catch(() => []),
		hub.getTasks().catch(() => []),
		hub.getReports(200).catch(() => []),
		transport.local ? mobile.getStatus().catch(() => undefined) : Promise.resolve(undefined),
		transport.local ? updater.getStatus().catch(() => undefined) : Promise.resolve(undefined),
	]);
	onSnapshot(snapshot);
	setState({ ready: true, providers, tasks, reports, mobile: mobileStatus, update: updateStatus });
	noteCodeChange(updateStatus);
	// 열어 둔 대화는 엔진이 다시 붙었을 수 있으니 새로 받는다.
	for (const sessionId of Object.keys(state.histories)) {
		void loadHistory(sessionId, true);
	}
}

export function startStore(): void {
	transport.onEvent(({ event, data }) => {
		switch (event) {
			case 'snapshot':
				onSnapshot(data as ISessionHubSnapshot);
				return;
			case 'entry':
				applyEntry(data as ISessionEntryEvent);
				if ((data as ISessionEntryEvent).entry?.type === 'question') {
					void refreshQuestions();
				}
				return;
			case 'tasks':
				refreshTasksSoon();
				return;
			case 'report': {
				const report = data as ISessionReport;
				if (report.quiet) {
					// 알리지 않는 기록. 일감 상세가 그 일감의 보고서를 볼 때 따로 받는다.
					return;
				}
				setState(current => ({ reports: [report, ...current.reports.filter(item => item.id !== report.id)].slice(0, 300) }));
				for (const listener of reportListeners) {
					listener(report);
				}
				return;
			}
			case 'providers':
				setState({ providers: data as IProviderStatus[] });
				return;
			case 'mobile':
				setState({ mobile: data as IMobileConnectStatus });
				return;
			case 'update': {
				// 업데이트 기능을 끄면 빈 상태가 온다.
				const next = data as IPcUpdateStatus | undefined;
				const before = state.update?.ready?.build;
				setState({ update: next });
				if (next?.ready && next.ready.build !== before) {
					toast(next.apply?.mode === 'hot'
						? '새 버전을 받았습니다. 일하는 세션이 없을 때 앙상블을 끄지 않고 적용합니다.'
						: '새 버전을 받아 두었습니다. 앱 바깥 틀이 바뀌어 설정에서 다시 시작하면 적용됩니다.', 'ok');
				}
				return;
			}
			case 'restart':
				// 휴대폰에서 다시 시작을 눌렀다. 창이 메인 프로세스에 부탁한다(메인이 저장을 마치고 끈 뒤 새로 띄운다).
				native?.restart();
				return;
		}
	});
	transport.onReconnect(() => void loadAll().catch(() => undefined));
	void loadAll().catch(error => {
		console.error(error);
		setTimeout(() => startStoreRetry(), 1000);
	});
}

function startStoreRetry(): void {
	void loadAll().catch(() => setTimeout(() => startStoreRetry(), 2000));
}
