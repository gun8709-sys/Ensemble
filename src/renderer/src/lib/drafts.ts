// 쓰다 만 글(지시, 대화 입력)을 저장한다. 창을 닫거나 전기가 나가도 남는다.
// 잠깐 모았다 쓰고, 창이 숨거나 닫히기 전에는 바로 쓴다.

import { useCallback, useEffect, useRef, useState } from 'react';

const KEY = 'ensemble.drafts.v2';

let drafts: Record<string, string> = (() => {
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return value && typeof value === 'object' ? value : {};
	} catch {
		return {};
	}
})();

let timer: ReturnType<typeof setTimeout> | undefined;

function flush(): void {
	clearTimeout(timer);
	timer = undefined;
	try {
		localStorage.setItem(KEY, JSON.stringify(drafts));
	} catch {
		// 저장 공간이 없으면 넘어간다.
	}
}

function saveSoon(): void {
	clearTimeout(timer);
	timer = setTimeout(flush, 300);
}

window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
	if (document.visibilityState === 'hidden') {
		flush();
	}
});
window.addEventListener('beforeunload', flush);

export function getDraft(key: string): string {
	return drafts[key] ?? '';
}

export function setDraft(key: string, value: string): void {
	if (value) {
		drafts = { ...drafts, [key]: value };
	} else {
		const { [key]: _removed, ...rest } = drafts;
		drafts = rest;
	}
	saveSoon();
}

/** 보낸 뒤 지운다 (바로 저장). */
export function clearDraft(key: string): void {
	setDraft(key, '');
	flush();
}

/** 저장되는 입력값. */
export function useDraft(key: string): [string, (value: string) => void, () => void] {
	const [value, setValue] = useState(() => getDraft(key));
	const keyRef = useRef(key);
	useEffect(() => {
		keyRef.current = key;
		setValue(getDraft(key));
	}, [key]);
	const update = useCallback((next: string) => {
		setValue(next);
		setDraft(keyRef.current, next);
	}, []);
	const clear = useCallback(() => {
		setValue('');
		clearDraft(keyRef.current);
	}, []);
	return [value, update, clear];
}
