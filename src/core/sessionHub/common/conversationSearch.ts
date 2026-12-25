// 대화 내용 검색. 띄어쓰기로 나눈 낱말이 모두 든 글을 대소문자를 가리지 않고 찾는다.
// 찾는 글은 사용자 메시지, 에이전트의 답, 질문과 그 답이다. 도구 기록과 생각은 보지 않는다.
// 기록 파일을 읽는 일은 node/conversationHistory.ts 에 있다.

import { withoutImageMarkdown } from './reportFiles.js';
import type { ITaskEvent, SessionEntry } from './sessionHub.js';
import { withoutAnswerPaths } from './sessionQuestion.js';

/** 검색어를 낱말로 나눈다. */
export function searchWords(query: string): string[] {
	return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

export function hasWords(text: string, words: readonly string[]): boolean {
	const lower = text.toLowerCase();
	return words.every(word => lower.includes(word));
}

/** 대화 항목에서 검색하는 글. 검색하지 않는 항목이면 undefined. */
export function entryText(entry: SessionEntry): string | undefined {
	switch (entry.type) {
		case 'assistant': return entry.text;
		// 합쳐진 도우미 대화의 끝에는 도우미의 마지막 답이 한 번 더 적혀 있다.
		case 'user': return /^helper:[^:]+:end$/.test(entry.id) ? undefined : withoutAnswerPaths(entry.text);
		case 'question': return [entry.title, entry.detail, ...entry.options.map(option => option.label), entry.answer && withoutAnswerPaths(entry.answer)].filter(Boolean).join('\n');
		default: return undefined;
	}
}

/**
 * 항목을 처음 쓴 세션과 그때의 항목 ID. 본 세션에 합쳐진 도우미 대화는 ID 가 helper:<도우미>:entry:<항목> 이고,
 * 도우미의 도우미면 이것이 겹쳐 있다.
 */
export function entryOrigin(sessionId: string, entryId: string): { readonly sessionId: string; readonly entryId: string } {
	const merged = /^(?:.*:)?helper:([^:]+):entry:(.+)$/.exec(entryId);
	return merged ? { sessionId: merged[1], entryId: merged[2] } : { sessionId, entryId };
}

const EXCERPT_CHARS = 240;
/** 찾은 곳 앞에 보이는 글자 수. */
const EXCERPT_LEAD = 50;

/** 그림, 제목, 굵은 글씨, 코드를 나타내는 마크다운 표시를 뺀다. 경로의 ** 는 둔다. */
function withoutMarks(text: string): string {
	return withoutImageMarkdown(text).replace(/^#{1,6} |```\w*|`|(?<![\w/\\])\*\*(?=\S)|(?<=[^\s/\\])\*\*(?![\w/\\])/gm, '');
}

/** 처음 찾은 곳 둘레의 글. 줄바꿈과 이어진 빈칸은 한 칸으로 줄이고, 찾은 말이 아니면 마크다운 표시를 뺀다. */
export function excerptAround(text: string, words: readonly string[]): string {
	const plain = withoutMarks(text);
	const flat = (hasWords(plain, words) ? plain : text).replace(/\s+/g, ' ').trim();
	const lower = flat.toLowerCase();
	const found = words.map(word => lower.indexOf(word)).filter(index => index >= 0);
	let start = found.length ? Math.max(0, Math.min(...found) - EXCERPT_LEAD) : 0;
	if (start > 0) {
		// 가까운 낱말 경계에서 시작한다.
		const gap = flat.slice(start, start + EXCERPT_LEAD / 2).indexOf(' ');
		start += gap + 1;
	}
	const end = start + EXCERPT_CHARS;
	// 그림 문자는 두 글자로 되어 있어, 가운데서 잘린 반쪽은 뺀다.
	const part = flat.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
	return `${start > 0 ? '…' : ''}${part}${end < flat.length ? '…' : ''}`;
}

/** 대화가 오간 때: from 뒤부터 to 까지. */
export interface ITalkSpan {
	readonly from: number;
	readonly to: number;
}

/**
 * 세션마다 그 일감의 대화가 오간 때. 한 세션이 여러 일감을 차례로 하므로 앞뒤 일감의 사건으로 가른다 (events 는 시간순).
 * 사건은 그 일을 시킨 글보다 늦게 남으므로, 앞 일감의 마지막 사건 뒤부터 이 일감의 대화로 본다.
 * 다음 일감이 그 대화에서 새로 생겼으면(born) 사이의 글은 다음 일감을 시킨 글이고, 이미 있던 일감으로 옮겨 갔으면 어느 쪽인지 몰라 넣는다.
 */
export function taskTalkSpans(events: readonly ITaskEvent[], issueKey: string): Map<string, ITalkSpan[]> {
	const runs = new Map<string, { readonly own: boolean; readonly born: boolean; readonly first: number; last: number }[]>();
	const spans = new Map<string, ITalkSpan[]>();
	for (const event of events) {
		const own = event.issueKey === issueKey;
		if (own && event.kind === 'fork' && event.toSessionId) {
			spans.set(event.toSessionId, [{ from: -Infinity, to: Infinity }]); // 도우미는 맡은 일 하나만 한다.
		}
		if (!event.sessionId) {
			continue;
		}
		const list = runs.get(event.sessionId);
		const run = list?.at(-1);
		if (run?.own === own) {
			run.last = event.ts;
		} else {
			const next = { own, born: event.kind === 'born', first: event.ts, last: event.ts };
			if (list) { list.push(next); } else { runs.set(event.sessionId, [next]); }
		}
	}
	for (const [sessionId, list] of runs) {
		const own = list.flatMap((run, index) => {
			const next = list[index + 1];
			return run.own ? [{ from: list[index - 1]?.last ?? -Infinity, to: !next ? Infinity : next.born ? run.last : next.first }] : [];
		});
		if (own.length && !spans.has(sessionId)) {
			spans.set(sessionId, own);
		}
	}
	return spans;
}
