// 질문 카드에 고르다 만 답의 모양과 읽기. 저장해 둔 값은 믿지 않는다: 카드를 그리다 죽으면 앱을 다시 켜도 화면이 비어 있다.

import type { IQuestionItem } from '@core/sessionHub';

/** 질문 하나에 고르다 만 답. */
export interface IDraftPick {
	readonly values: readonly string[];
	readonly text: string;
}

export interface IDraftAnswer {
	/** 에이전트가 하나만 고르라고 했지만 사용자가 여러 개 고르기로 바꿨다. */
	readonly many?: boolean;
	/** 질문마다 하나씩 모두 있다. */
	readonly picks: Readonly<Record<string, IDraftPick>>;
}

/** 답을 저장하는 자리 (lib/drafts). */
export function questionDraftKey(sessionId: string, entryId: string): string {
	return `q:${sessionId}:${entryId}`;
}

/** 질문 하나의 직접 답하기 칸에 붙인 첨부의 자리 (lib/attachments). */
export function questionFilesKey(sessionId: string, entryId: string, itemId: string): string {
	return `${questionDraftKey(sessionId, entryId)}:${itemId}`;
}

/** 저장해 둔 답. 예전에는 직접 쓰던 글만 저장했으므로, 그 글은 첫 질문의 것으로 읽는다. 모양이 맞지 않는 값과 없는 선택지는 버린다. */
export function readDraft(draft: string, items: readonly IQuestionItem[]): IDraftAnswer {
	let saved: { many?: unknown; picks?: Record<string, { values?: unknown; text?: unknown } | null> } | null | undefined;
	try {
		saved = JSON.parse(draft);
	} catch {
		// 아래에서 글로 읽는다.
	}
	const picks = saved?.picks && typeof saved.picks === 'object' ? saved.picks : undefined;
	return {
		many: !!picks && saved?.many === true,
		picks: Object.fromEntries(items.map((item, index) => {
			const values = picks?.[item.id]?.values;
			const text = picks ? picks[item.id]?.text : index === 0 ? draft : '';
			return [item.id, {
				values: Array.isArray(values) ? item.options.map(option => option.value).filter(value => values.includes(value)) : [],
				text: typeof text === 'string' ? text : '',
			}];
		})),
	};
}

export function hasAnswer(pick: IDraftPick): boolean {
	return pick.values.length > 0 || !!pick.text.trim();
}
