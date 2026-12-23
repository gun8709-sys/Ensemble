// 일감 상세의 대화 내용 검색: 그 일감을 한 모든 세션의 대화에서 찾아 새것부터 보인다.
// 누르면 그 세션의 대화에서 찾은 글로 간다. 닫힌 세션의 글은 그 자리에서 펼쳐 읽는다.

import { ArrowRightLeft, ArrowUpRight, Bot, ChevronDown, Loader2, MessageCircleQuestion, Search, SearchX, User, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { searchWords } from '@core/conversationSearch';
import type { IConversationHit, IConversationSearch } from '@core/sessionHub';
import { Tip } from '../components/Floating';
import { Markdown } from '../components/Markdown';
import { Empty, IconButton } from '../components/ui';
import { hub } from '../lib/engine';
import { cx, formatClock } from '../lib/format';
import { paintWords } from '../lib/foundWords';
import { useFindKey } from '../lib/hooks';
import { openChat } from '../lib/nav';
import { attempt } from '../lib/store';

/** 글을 치는 동안 기다리는 시간. */
const TYPING_MS = 250;

interface IFound {
	readonly query: string;
	readonly result: IConversationSearch;
}

/** 찾은 글을 보러 대화로 간 검색. 그 일감으로 돌아오면 보던 자리부터 잇는다. */
let left: { readonly issueKey: string; readonly found: IFound; readonly opened: ReadonlySet<string>; readonly scroll: number } | undefined;

export function searchLeft(issueKey: string): boolean {
	return left?.issueKey === issueKey;
}

const BY = {
	user: { icon: User, color: 'text-accent' },
	agent: { icon: Bot, color: 'text-ok' },
	question: { icon: MessageCircleQuestion, color: 'text-warn' },
	session: { icon: ArrowRightLeft, color: 'text-muted' },
} as const;

function Hit({ hit, opened, onSelect }: { hit: IConversationHit; opened: boolean; onSelect: () => void }) {
	const { icon: Icon, color } = BY[hit.by];
	const closed = hit.text !== undefined;
	const sender = hit.by === 'user' ? '나' : hit.by === 'session' ? hit.from : undefined;
	return (
		<div className={cx('rounded-xl border bg-raised/60 transition-colors', opened ? 'border-accent/40' : 'border-line hover:border-line-strong')}>
			<Tip label={closed ? (opened ? '접기' : '닫힌 세션의 남은 기록 · 글 전체 보기') : '대화에서 이 글 보기'}>
				<button type="button" onClick={onSelect} aria-expanded={closed ? opened : undefined} className="block w-full px-3 py-2 text-left">
					<span className="flex items-center gap-1.5 text-[11.5px]">
						<Icon size={13} className={cx('shrink-0', color)} />
						<span className="min-w-0 truncate font-semibold">{sender ? `${sender} → ${hit.name}` : hit.name}</span>
						<span className="flex-1" />
						<span className="shrink-0 text-faint">{formatClock(hit.ts)}</span>
						{closed ? <ChevronDown size={13} className={cx('shrink-0 text-faint transition-transform', opened && 'rotate-180')} /> : <ArrowUpRight size={13} className="shrink-0 text-faint" />}
					</span>
					{!opened && <span data-found className="mt-1 line-clamp-4 text-[12.5px] leading-relaxed [overflow-wrap:anywhere]">{hit.excerpt}</span>}
				</button>
			</Tip>
			{opened && <div data-found className="px-3 pb-2.5 text-[12.5px] [overflow-wrap:anywhere]"><Markdown text={hit.text ?? ''} /></div>}
		</div>
	);
}

export function TaskSearch({ issueKey, onClose }: { issueKey: string; onClose: () => void }) {
	const [back] = useState(() => searchLeft(issueKey) ? left : undefined);
	const [query, setQuery] = useState(back?.found.query ?? '');
	const [found, setFound] = useState(back?.found);
	const [opened, setOpened] = useState(back?.opened ?? new Set<string>());
	const [finding, setFinding] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const result = found?.result;

	useFindKey(() => { input.current?.focus(); input.current?.select(); });

	useLayoutEffect(() => {
		left = undefined;
		list.current?.scrollTo({ top: back?.scroll ?? 0 });
	}, [back]);

	useEffect(() => {
		if (query === found?.query) {
			return;
		}
		if (!searchWords(query).length) {
			setFound(undefined);
			return;
		}
		let current = true;
		setFinding(true);
		const timer = setTimeout(async () => {
			const next = await attempt(hub.searchConversations(query, { issueKey }), '대화를 찾지 못했습니다');
			if (!current) {
				return;
			}
			setFinding(false);
			if (next) {
				setFound({ query, result: next });
				setOpened(new Set());
				list.current?.scrollTo({ top: 0 });
			}
		}, TYPING_MS);
		return () => {
			current = false;
			clearTimeout(timer);
			setFinding(false);
		};
	}, [issueKey, query]);

	useEffect(() => found && list.current ? paintWords(list.current.querySelectorAll('[data-found]'), searchWords(found.query)) : undefined, [found, opened]);

	const select = (hit: IConversationHit, id: string) => {
		if (hit.text === undefined) {
			left = found && { issueKey, found, opened, scroll: list.current?.scrollTop ?? 0 };
			openChat(hit.sessionId, { query: found?.query ?? '', entryId: hit.entryId });
			return;
		}
		const next = new Set(opened);
		if (!next.delete(id)) {
			next.add(id);
		}
		setOpened(next);
	};

	return (
		<div className="absolute inset-0 flex flex-col" onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { onClose(); } }}>
			<div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
				<div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-sunken px-2 text-muted focus-within:ring-1 focus-within:ring-accent">
					{finding ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" /> : <Search size={13} className="shrink-0" />}
					<input ref={input} autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="이 일감의 대화 내용 검색" aria-label="이 일감의 대화 내용 검색" className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none! placeholder:text-faint" />
					{result && <span className="shrink-0 text-[11px] tabular-nums text-faint">{result.total}개</span>}
				</div>
				<IconButton icon={X} label="검색 닫기 (Esc)" onClick={onClose} />
			</div>
			<div ref={list} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-4">
				{result?.hits.map(hit => {
					const id = `${hit.sessionId} ${hit.entryId}`;
					return <Hit key={id} hit={hit} opened={opened.has(id)} onSelect={() => select(hit, id)} />;
				})}
				{result && result.total > result.hits.length && <div className="py-2 text-center text-[11.5px] text-faint">{result.total}개 가운데 최근 {result.hits.length}개만 보입니다. 낱말을 더 적으면 좁혀집니다.</div>}
				{result && !result.hits.length && <Empty icon={SearchX} title="맞는 글이 없습니다">적은 낱말이 모두 든 글만 찾습니다. 도구 기록과 생각은 찾지 않습니다.</Empty>}
				{!result && !finding && <Empty icon={Search} title="이 일감의 대화에서 찾습니다">이 일감을 한 모든 세션과 도우미의 대화를 봅니다. 닫힌 세션에 남은 기록도 찾습니다.</Empty>}
			</div>
		</div>
	);
}
