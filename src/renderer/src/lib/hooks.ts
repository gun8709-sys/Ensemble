import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import type { ISessionHubSession } from '@core/sessionHub';
import { useStore } from './store';

/** 주기적으로 지금 시각을 준다. active 가 거짓이면 멈춘다. */
export function useNow(intervalMs = 1000, active = true): number {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		if (!active) {
			return;
		}
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs, active]);
	return now;
}

/** 창 너비가 min(px) 이상인지. */
export function useWide(min: number): boolean {
	return useSyncExternalStore(listener => {
		const media = window.matchMedia(`(min-width: ${min}px)`);
		media.addEventListener('change', listener);
		return () => media.removeEventListener('change', listener);
	}, () => window.matchMedia(`(min-width: ${min}px)`).matches);
}

/** 대화상자가 떠 있으면 그 뒤 화면을 바꾸지 않는다. */
export function dialogOpen(): boolean {
	return !!document.querySelector('[role="dialog"]');
}

export const FIND_KEY = /Mac/i.test(navigator.platform) ? '⌘F' : 'Ctrl+F';

/** Ctrl+F (맥은 ⌘F): 보고 있는 화면의 검색을 연다. */
export function useFindKey(onFind: () => void): void {
	const find = useEffectEvent(onFind);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyF' && !dialogOpen()) {
				event.preventDefault();
				find();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);
}

const EMPTY: readonly ISessionHubSession[] = [];

export function useSessions(): readonly ISessionHubSession[] {
	return useStore(state => state.snapshot?.sessions ?? EMPTY);
}

export function useSession(sessionId: string | undefined): ISessionHubSession | undefined {
	return useStore(state => sessionId ? state.snapshot?.sessions.find(session => session.id === sessionId) : undefined);
}
