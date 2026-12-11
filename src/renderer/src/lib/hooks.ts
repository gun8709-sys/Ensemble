import { useEffect, useState } from 'react';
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

const EMPTY: readonly ISessionHubSession[] = [];

export function useSessions(): readonly ISessionHubSession[] {
	return useStore(state => state.snapshot?.sessions ?? EMPTY);
}

export function useSession(sessionId: string | undefined): ISessionHubSession | undefined {
	return useStore(state => sessionId ? state.snapshot?.sessions.find(session => session.id === sessionId) : undefined);
}
