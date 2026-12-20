import { useSyncExternalStore } from 'react';

const key = 'ensemble.quickReplyDefault';
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function setQuickReplyDefault(enabled: boolean): void {
	localStorage.setItem(key, String(enabled));
	for (const listener of listeners) listener();
}

export function useQuickReplyDefault(): boolean {
	return useSyncExternalStore(subscribe, () => localStorage.getItem(key) === 'true');
}

export const quickLabel = '바로 답 받기 (하던 일은 계속)';
export const queueLabel = '하던 일 뒤에 읽게 보내기';
