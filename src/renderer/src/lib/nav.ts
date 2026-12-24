// 어느 화면을 보고 있는지. 껐다 켜도 마지막 화면으로 돌아온다.
// 거쳐 온 화면도 기억해서 뒤로·앞으로 갈 수 있다(단추, Alt+←/→, 마우스 뒤로·앞으로 단추).

import { useSyncExternalStore } from 'react';
import { goBackRoute, goForwardRoute, INavHistory, NAV_HISTORY_LIMIT, peekRoute, pushRoute, replaceRoute } from './navHistory';
import { getState } from './store';

export type Route =
	| { readonly name: 'center' }
	| { readonly name: 'chat'; readonly sessionId?: string }
	| { readonly name: 'tasks'; readonly issueKey?: string }
	| { readonly name: 'reports' }
	| { readonly name: 'settings' };

const KEY = 'ensemble.route.v1';
const HISTORY_KEY = 'ensemble.route-history.v1';
const NAMES = ['center', 'chat', 'tasks', 'reports', 'settings'];

function isRoute(value: unknown): value is Route {
	return !!value && typeof value === 'object' && typeof (value as Route).name === 'string' && NAMES.includes((value as Route).name);
}

function routeList(value: unknown): Route[] {
	return Array.isArray(value) ? value.filter(isRoute).slice(-NAV_HISTORY_LIMIT) : [];
}

function restore(): INavHistory<Route> {
	let current: Route = { name: 'center' };
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		if (isRoute(value)) {
			current = value;
		}
	} catch {
		// 처음이다.
	}
	try {
		const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? 'null');
		return { back: routeList(saved?.back), current, forward: routeList(saved?.forward) };
	} catch {
		return { back: [], current, forward: [] };
	}
}

/** 같은 화면인가. 대화는 세션까지, 일감은 일감 키까지 같아야 같다. */
function sameRoute(a: Route, b: Route): boolean {
	return a.name === b.name
		&& (a.name !== 'chat' || a.sessionId === (b as typeof a).sessionId)
		&& (a.name !== 'tasks' || a.issueKey === (b as typeof a).issueKey);
}

/** 아직 갈 수 있는 곳인가. 지운 세션·일감의 기록은 뒤로·앞으로 갈 때 건너뛴다. */
function reachable(route: Route): boolean {
	const state = getState();
	if (!state.ready) {
		return true;
	}
	if (route.name === 'chat' && route.sessionId) {
		return !!state.snapshot?.sessions.some(session => session.id === route.sessionId);
	}
	if (route.name === 'tasks' && route.issueKey && state.tasks.length) {
		return state.tasks.some(task => task.issueKey === route.issueKey);
	}
	return true;
}

let history: INavHistory<Route> = restore();
const listeners = new Set<() => void>();

function commit(next: INavHistory<Route>): void {
	history = next;
	try {
		localStorage.setItem(KEY, JSON.stringify(next.current));
		localStorage.setItem(HISTORY_KEY, JSON.stringify({ back: next.back, forward: next.forward }));
	} catch {
		// 저장하지 못해도 화면은 바뀐다.
	}
	for (const listener of [...listeners]) {
		listener();
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/**
 * 다른 화면으로 간다. 지금 화면은 뒤로 기록에 남는다.
 * replace 를 주면 기록을 남기지 않고 지금 자리만 바꾼다(지운 세션·일감에서 자동으로 옮길 때).
 */
export function navigate(next: Route, options?: { readonly replace?: boolean }): void {
	commit(options?.replace ? replaceRoute(history, next) : pushRoute(history, next, sameRoute));
}

export function goBack(): boolean {
	const next = goBackRoute(history, reachable, sameRoute);
	if (next) {
		commit(next);
	}
	return !!next;
}

export function goForward(): boolean {
	const next = goForwardRoute(history, reachable, sameRoute);
	if (next) {
		commit(next);
	}
	return !!next;
}

export function useRoute(): Route {
	return useSyncExternalStore(subscribe, () => history.current);
}

/** 뒤로·앞으로 가면 나올 화면(없으면 undefined). 세션·일감 목록이 바뀌어도 다시 계산되게 store 와 함께 쓴다. */
export function useNavTargets(): { readonly back: Route | undefined; readonly forward: Route | undefined } {
	const state = useSyncExternalStore(subscribe, () => history);
	return {
		back: peekRoute(state.back, state.current, true, reachable, sameRoute),
		forward: peekRoute(state.forward, state.current, false, reachable, sameRoute),
	};
}

/** 대화에서 찾은 글과 그 검색어. 검색어가 비어 있으면 검색 줄을 열지 않고 그 글로만 간다. */
export interface IFoundEntry {
	readonly query: string;
	readonly entryId?: string;
}

let found: { readonly sessionId: string; readonly entry: IFoundEntry } | undefined;

/** 세션의 대화를 연다. entry 를 주면 그 글을 보인다. */
export function openChat(sessionId: string, entry?: IFoundEntry): void {
	found = entry && { sessionId, entry };
	navigate({ name: 'chat', sessionId });
}

/** 대화를 열 때 보일 글. 대화 화면이 열리면서 한 번 읽고 clearFound 로 지운다. */
export function foundIn(sessionId: string): IFoundEntry | undefined {
	return found?.sessionId === sessionId ? found.entry : undefined;
}

export function clearFound(): void {
	found = undefined;
}

/** 마지막으로 연 대화 세션. 대화 화면을 세션 없이 열면 이것을 보인다. */
export function lastChatSession(): string | undefined {
	return history.current.name === 'chat' ? history.current.sessionId : undefined;
}
