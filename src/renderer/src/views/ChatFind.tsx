// 대화 안 검색 줄: 가장 최근 글부터 이전 글로 거슬러 가며 찾는다.

import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { entryText, hasWords, searchWords } from '@core/conversationSearch';
import type { SessionEntry } from '@core/sessionHub';
import { IconButton } from '../components/ui';
import { paintWords } from '../lib/foundWords';
import { useFindKey } from '../lib/hooks';
import type { IFoundEntry } from '../lib/nav';

/** 글을 치는 동안 기다리는 시간. */
const TYPING_MS = 200;

export function ChatFind({ first, at, history, shown, scroller, onGo, onClose }: {
	/** 열 때의 검색어와 먼저 보일 글. */
	first: IFoundEntry;
	/** 지금 보고 있는 찾은 글. */
	at: string | undefined;
	history: readonly SessionEntry[] | undefined;
	/** 화면에 그린 글. 바뀌면 낱말을 다시 칠한다. */
	shown: readonly SessionEntry[];
	scroller: RefObject<HTMLElement | null>;
	/** 찾은 글을 보인다. 맞는 글이 없으면 undefined. */
	onGo: (entryId: string | undefined, words: readonly string[]) => void;
	onClose: () => void;
}) {
	const [text, setText] = useState(first.query);
	const [query, setQuery] = useState(first.query);
	const input = useRef<HTMLInputElement>(null);
	const words = useMemo(() => searchWords(query), [query]);
	// 답이 써지는 동안 대화는 쉼 없이 바뀐다. 한 번 살펴본 글은 다시 살펴보지 않는다.
	const checked = useMemo(() => new WeakMap<SessionEntry, boolean>(), [words]);
	/** 맞는 글의 ID, 새것부터. */
	const matches = useMemo(() => {
		const ids: string[] = [];
		for (const entry of words.length ? history ?? [] : []) {
			let match = checked.get(entry);
			if (match === undefined) {
				match = hasWords(entryText(entry) ?? '', words);
				checked.set(entry, match);
			}
			if (match) {
				ids.push(entry.id);
			}
		}
		return ids.reverse();
	}, [history, words, checked]);
	const index = at === undefined ? -1 : matches.indexOf(at);

	useFindKey(() => input.current?.select());

	useEffect(() => {
		const timer = setTimeout(() => setQuery(text), TYPING_MS);
		return () => clearTimeout(timer);
	}, [text]);

	// 새 검색어면 가장 최근 글로 간다. 일감 상세에서 찾아 온 글은 그 글부터 보인다.
	const ready = history !== undefined;
	useLayoutEffect(() => {
		if (ready) {
			onGo(query === first.query && first.entryId && matches.includes(first.entryId) ? first.entryId : matches[0], words);
		}
	}, [words, ready]);

	useEffect(() => {
		const found = new Set(matches);
		const rows = [...scroller.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? []];
		return paintWords(rows.filter(row => found.has(row.dataset.entry!)), words);
	}, [shown, matches, words, scroller]);

	const step = (delta: number) => {
		if (matches.length) {
			onGo(matches[(index + delta + matches.length) % matches.length], words);
		}
	};

	return (
		<div
			className="flex shrink-0 items-center gap-1 border-b border-line py-1.5 pl-5 pr-4 @max-[36rem]/panel:px-3"
			onKeyDown={event => {
				if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
					onClose();
				}
			}}
		>
			<div className="mr-1 flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-sunken px-2 text-muted focus-within:ring-1 focus-within:ring-accent">
				<Search size={13} className="shrink-0" />
				<input
					ref={input}
					autoFocus
					value={text}
					onChange={event => setText(event.target.value)}
					onKeyDown={event => {
						if (event.key !== 'Enter' || event.nativeEvent.isComposing) {
							return;
						}
						if (text === query) {
							step(event.shiftKey ? -1 : 1);
						} else {
							setQuery(text);
						}
					}}
					placeholder="대화 내용 검색"
					aria-label="대화 내용 검색 · Enter로 이전 글, Shift+Enter로 다음 글"
					className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none! placeholder:text-faint"
				/>
				{ready && words.length > 0 && <span className="shrink-0 text-[11px] tabular-nums text-faint">{matches.length ? `${index + 1}/${matches.length}` : '없음'}</span>}
			</div>
			<IconButton icon={ChevronUp} label="이전 글 (Enter)" disabled={!matches.length} onClick={() => step(1)} />
			<IconButton icon={ChevronDown} label="다음 글 (Shift+Enter)" disabled={!matches.length} onClick={() => step(-1)} />
			<IconButton icon={X} label="검색 닫기 (Esc)" onClick={onClose} />
		</div>
	);
}
