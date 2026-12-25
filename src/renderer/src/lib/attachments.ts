// 입력창마다 붙여 둔 첨부. 쓰다 만 글(drafts)처럼 다른 화면에 다녀와도 남지만, 그림 내용이 커서 저장하지는 않는다 (앱을 끄면 사라진다).
// 첨부 편집 창은 입력창과 따로 떠 있어, 입력창이 화면에 없어도 여기에 바로 넣는다.

import { useSyncExternalStore } from 'react';
import type { ISessionAttachment } from '@core/sessionHub';

type Attachments = readonly ISessionAttachment[];

const NONE: Attachments = [];
let lists: ReadonlyMap<string, Attachments> = new Map();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** key 는 입력창의 자리 (쓰다 만 글의 자리와 같다). */
export function getAttachments(key: string): Attachments {
	return lists.get(key) ?? NONE;
}

export function updateAttachments(key: string, change: (current: Attachments) => Attachments): void {
	const next = new Map(lists);
	const list = change(getAttachments(key));
	if (list.length) {
		next.set(key, list);
	} else {
		next.delete(key);
	}
	lists = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

/** 보낸 첨부를 비운다. 보내는 사이 새로 붙이거나 고쳐 그린 것은 남긴다. */
export function clearSentAttachments(key: string, sent: Attachments): void {
	updateAttachments(key, current => current.filter(item => !sent.includes(item)));
}

/** 어느 자리에 있든 보낸 첨부를 비운다. */
export function dropAttachments(sent: Attachments): void {
	for (const [key, list] of lists) {
		if (list.some(item => sent.includes(item))) {
			clearSentAttachments(key, sent);
		}
	}
}

/** 첨부가 지금 붙어 있는 자리. 다시 물은 질문처럼 첨부가 다른 자리로 옮겨 갈 수 있다. 어디에도 없으면 undefined. */
export function attachedPlace(attachment: ISessionAttachment): string | undefined {
	return [...lists].find(([, list]) => list.includes(attachment))?.[0];
}

/** 자리마다의 첨부 (모든 자리). 여러 자리를 한꺼번에 보는 화면이 쓴다. */
export function useAllAttachments(): ReadonlyMap<string, Attachments> {
	return useSyncExternalStore(subscribe, () => lists);
}

export function useAttachmentList(key: string): Attachments {
	return useSyncExternalStore(subscribe, () => getAttachments(key));
}
