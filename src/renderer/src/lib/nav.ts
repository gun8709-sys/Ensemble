// 어느 화면을 보고 있는지. 껐다 켜도 마지막 화면으로 돌아온다.

import { useSyncExternalStore } from 'react';

export type Route =
	| { readonly name: 'center' }
	| { readonly name: 'chat'; readonly sessionId?: string }
	| { readonly name: 'tasks'; readonly issueKey?: string }
	| { readonly name: 'reports' }
	| { readonly name: 'settings' };

const KEY = 'ensemble.route.v1';

function restore(): Route {
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		if (value && typeof value.name === 'string' && ['center', 'chat', 'tasks', 'reports', 'settings'].includes(value.name)) {
			return value;
		}
	} catch {
		// 처음이다.
	}
	return { name: 'center' };
}

let route: Route = restore();
const listeners = new Set<() => void>();

export function navigate(next: Route): void {
	route = next;
	try {
		localStorage.setItem(KEY, JSON.stringify(next));
	} catch {
		// 저장하지 못해도 화면은 바뀐다.
	}
	for (const listener of [...listeners]) {
		listener();
	}
}

export function useRoute(): Route {
	return useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => route);
}

export function openChat(sessionId: string): void {
	navigate({ name: 'chat', sessionId });
}

/** 마지막으로 연 대화 세션. 대화 화면을 세션 없이 열면 이것을 보인다. */
export function lastChatSession(): string | undefined {
	return route.name === 'chat' ? route.sessionId : undefined;
}
