// 보고 흐름: 일감을 마치고 남긴 완료 보고, 사용자가 요청해 받은 진행 보고와 답, 끝내지 못하고 멈춘 일.

import { AnimatePresence, motion } from 'motion/react';
import { AlertOctagon, ArrowUpRight, CheckCircle2, ChevronDown, ClipboardList, Inbox, MessageSquareReply, Reply, Search, X } from 'lucide-react';
import { memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { findMarkdownLinks } from '@core/markdownPaths';
import type { ISessionReport } from '@core/sessionHub';
import { Tip } from '../components/Floating';
import { Markdown } from '../components/Markdown';
import { checkReportTarget, reportTarget } from '../lib/reportFeedback';
import { useDraft } from '../lib/drafts';
import { pickedFiles, withPicks } from '../lib/openPicks';
import { dropAttachments } from '../lib/attachments';
import { Chip, Dialog, EASE, Empty, Segmented } from '../components/ui';
import { ReportMedia } from '../components/ReportMedia';
import { hub } from '../lib/engine';
import { cx, formatAgo, formatClock, formatDuration } from '../lib/format';
import { openNewSession } from './NewSession';
import { useNow } from '../lib/hooks';
import { navigate, openChat } from '../lib/nav';
import { attempt, getState, toast, useStore } from '../lib/store';

type FeedKind = 'done' | 'failed' | 'progress' | 'answer';

const KIND: Record<FeedKind, { readonly icon: typeof CheckCircle2; readonly color: string; readonly label: string }> = {
	done: { icon: CheckCircle2, color: 'text-ok', label: '완료 보고' },
	progress: { icon: ClipboardList, color: 'text-accent', label: '진행 보고' },
	failed: { icon: AlertOctagon, color: 'text-bad', label: '멈춤' },
	answer: { icon: Reply, color: 'text-accent', label: '답' },
};

/** 관리창과 보고 화면에 보이는 보고: 완료 보고, 멈춤, 사용자가 요청해 받은 보고와 답. 질문은 관리창의 ‘확인할 것’에 있고, 지시·앙상블이 한 일은 보이지 않는다. */
export function isFeedReport(report: ISessionReport): boolean {
	return !report.quiet && Object.hasOwn(KIND, report.kind);
}

const comparable = (path: string) => path.replace(/\\/g, '/').toLowerCase();

/** 코드 블록과 인라인 코드를 같은 길이의 빈칸으로 가린 글. 그 안에 적힌 그림은 그림이 아니라 글이라 본문에서 빼면 안 된다. */
function hideCode(text: string): string {
	return text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n(?! {0,3}\1)[^\n]*)*(?:\n {0,3}\1[^\n]*)?|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm, code => code.replace(/[^\n]/g, ' '));
}

/** 본문에 그림으로 넣은 보고 파일의 경로와 설명. 접혀 있을 때는 본문에서 빼고(rest) 아래 미리보기로만 보인다. */
function inlinedImages(text: string, files: ISessionReport['files']): { readonly labels: ReadonlyMap<string, string>; readonly rest: string } {
	const images = new Map((files ?? []).filter(file => file.kind === 'image').map(file => [comparable(file.path), file.path]));
	const labels = new Map<string, string>();
	let rest = '';
	let at = 0;
	for (const link of images.size ? findMarkdownLinks(hideCode(text)) : []) {
		const path = link.image && link.localPath ? images.get(comparable(link.localPath)) : undefined;
		if (path) {
			labels.set(path, labels.get(path) || link.label.trim());
			rest += text.slice(at, link.start);
			at = link.end;
		}
	}
	return { labels, rest: rest + text.slice(at) };
}

/** 접힌 글이 줄 수 제한에 잘렸는지. 글자 수로는 칸 너비와 글 모양에 따라 틀리므로 그려진 높이를 잰다. 펼친 동안은 접었을 때 잰 값을 둔다. */
function useClamped(ref: React.RefObject<HTMLElement | null>, open: boolean, guess: boolean): boolean {
	const [clamped, setClamped] = useState(guess);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element || open) {
			return;
		}
		const measure = () => setClamped(element.scrollHeight > element.clientHeight + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, open]);
	return clamped;
}

/** 보고한 일감의 키. 누르면 일감 상세를 연다. 지운 일감이면 글로만 보인다. */
function IssueChip({ issueKey }: { issueKey: string }) {
	const task = useStore(state => state.tasks.find(item => item.issueKey === issueKey));
	if (!task) {
		return <Chip className="shrink-0 font-mono">{issueKey}</Chip>;
	}
	return (
		<Tip label={`${task.title} · 일감 상세 열기`}>
			<button type="button" onClick={event => { event.stopPropagation(); navigate({ name: 'tasks', issueKey }); }} className="shrink-0 rounded-md hover:brightness-110"><Chip tone="accent" className="font-mono">{issueKey}</Chip></button>
		</Tip>
	);
}

/** 새 세션 창과 초안을 함께 쓴다. 닫았다 다시 열거나, 쓰는 사이 일감이 완료되어 새 세션으로 바뀌어도 쓴 글이 남는다. */
const draftId = (report: ISessionReport, index?: number) => index === undefined ? report.id : report.id + ':' + index;

function ReportReply({ report, owner, index, close, reopen }: { report: ISessionReport; owner: { id: string; name: string }; index?: number; close: () => void; reopen: () => void }) {
	const [text, setText, clearText] = useDraft('follow-up:report:' + draftId(report, index));
	const [sending, setSending] = useState(false);
	const file = index === undefined ? undefined : report.files?.[index];
	const send = async () => {
		if (sending || !text.trim()) return;
		setSending(true);
		try {
			const { session, review } = await checkReportTarget(report);
			if (session?.id !== owner.id) {
				toast('받는 곳이 바뀌었습니다. 확인하고 다시 보내세요.', 'info');
				reopen();
				return;
			}
			const message = ['[보고 피드백] ' + (report.issueKey || report.sessionName) + ' · ' + formatClock(report.ts), file?.path, text.trim()].filter(Boolean).join('\n');
			// 먼저 골라 둔 질문의 답도 함께 보낸다 (일감 상세의 피드백과 같다).
			const files = pickedFiles(owner.id, message);
			await hub.sendBetweenSessions(undefined, owner.id, withPicks(owner.id, message), review ? report.issueKey : undefined, files);
			dropAttachments(files);
			clearText();
			toast(owner.name + '에 피드백을 보냈습니다', 'ok');
			close();
		} catch (error) {
			toast(error instanceof Error ? error.message : '피드백을 보내지 못했습니다', 'error');
			setSending(false);
		}
	};
	return <Dialog open title="담당 세션에 피드백" onClose={() => { if (!sending) close(); }}>
		<div className="space-y-3">
			<div className="break-all text-sm">{owner.name} · {file?.name || report.issueKey || report.sessionName}</div>
			<textarea autoFocus rows={4} value={text} readOnly={sending} onChange={event => setText(event.target.value)} placeholder="피드백 입력" className="w-full rounded-lg border border-line bg-sunken p-3 text-sm" />
			<div className="flex justify-end"><button disabled={sending || !text.trim()} onClick={() => void send()} className="rounded-lg bg-accent px-3 py-2 text-sm text-white disabled:opacity-50">피드백 보내기</button></div>
		</div>
	</Dialog>;
}

export function ReportItem({ report, dense }: { report: ISessionReport; dense?: boolean }) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState<string | undefined>();
	// 일감 상세에서는 쓰는 사이 새 보고가 오면 이 칸의 보고가 바뀐다. 누른 보고를 붙들어 둔다.
	const [reply, setReply] = useState<{ report: ISessionReport; owner: { id: string; name: string }; index?: number }>();
	const fresh = useStore(state => reportTarget(report, state.tasks, state.snapshot?.sessions ?? []) === 'new');
	const feedbackLabel = fresh ? '새 세션으로 피드백' : '담당 세션에 피드백';
	const feedback = async (index?: number, about = report) => {
		const target = await attempt(checkReportTarget(about), '피드백 대상을 확인하지 못했습니다');
		if (!target) return;
		if (target.session) {
			setReply({ report: about, owner: target.session, index });
			return;
		}
		// 누를 때만 읽는다. 여기서 세션을 지켜보면 세션 상태가 바뀔 때마다(1초에도 여러 번) 보고 카드를 모두 다시 그린다.
		const source = getState().snapshot?.sessions.find(session => session.id === about.sessionId);
		const file = index === undefined ? undefined : about.files?.[index];
		const read = about === report ? body : undefined;
		const full = about.long && read === undefined
			? await attempt(hub.getReport(about.id), '보고 전문을 받지 못했습니다') : undefined;
		const content = full?.body ?? read ?? about.text;
		openNewSession({
			cwd: source?.cwd, reportId: draftId(about, file && index),
			label: file?.name || (about.sessionName || '보고서') + ' · ' + formatClock(about.ts),
			body: file ? '피드백 대상 원본\n' + file.path + '\n\n' + content : [content, ...new Set(about.files?.map(file => file.path).filter(path => !content.includes(path)))].join('\n'),
		});
	};
	const kind = KIND[report.kind as FeedKind] ?? KIND.done;
	const brief = useMemo(() => inlinedImages(report.text, report.files), [report.text, report.files]);
	const text = useRef<HTMLDivElement>(null);
	// 펼친 본문에 실제로 그려진 그림. 코드·HTML 안에 적혀 글자로만 보이는 그림은 들지 않아 아래 미리보기에 남는다.
	const [drawn, setDrawn] = useState<ReadonlySet<string>>();
	useLayoutEffect(() => {
		setDrawn(open ? new Set([...text.current!.querySelectorAll('img')].map(image => image.getAttribute('src')!.toLowerCase())) : undefined);
	}, [open, body]);
	const Icon = kind.icon;
	const toggle = async () => {
		const next = !open;
		setOpen(next);
		if (next && report.long && body === undefined) {
			const detail = await attempt(hub.getReport(report.id), '보고 전문을 받지 못했습니다');
			// 받지 못했으면 두지 않는다. 다시 펼칠 때 한 번 더 받는다.
			setBody(detail?.body);
		}
	};
	// 잘린 보고와, 어느 그림이 무엇인지 글의 자리로 알 수 있는 보고(그림 둘 이상)만 펼치기·접기를 한다. 좁은 칸(dense)은 세 줄, 넓은 칸은 여섯 줄까지 보인다.
	const clamped = useClamped(text, open, brief.rest.trim().length > (dense ? 90 : 260));
	const foldable = Boolean(report.long || clamped || brief.labels.size > 1);
	// 누른 채 끌어서(글 고르기) 뗀 것은 펼치기·접기로 보지 않는다. 다른 카드에 남은 선택과는 상관없이 이 누름의 움직임만 본다.
	const pressAt = useRef<{ x: number; y: number } | undefined>(undefined);
	const onPress = (event: React.PointerEvent) => { pressAt.current = { x: event.clientX, y: event.clientY }; };
	const dragged = (event: React.MouseEvent) => {
		const start = pressAt.current;
		pressAt.current = undefined;
		return Boolean(start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4);
	};
	const onFoldClick = (event: React.MouseEvent) => { if (!dragged(event)) { void toggle(); } };
	return (
		<motion.div layout="position" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.24, ease: EASE }} className={cx('group rounded-xl border px-3 py-2.5 transition-colors', open ? 'border-accent/40 bg-panel' : 'border-line bg-panel/50 hover:bg-panel')}>
			{/* 제목 줄: 길게 접히는 보고는 눌러 펼치고 접는다. 세션 이름과 오른쪽 화살표는 대화를 연다. */}
			<div
				className={cx('flex items-center gap-1.5 text-[11.5px]', foldable && 'cursor-pointer')}
				onPointerDown={foldable ? onPress : undefined}
				onClick={foldable ? onFoldClick : undefined}
			>
				<Tip label={kind.label}><span className={cx('inline-flex shrink-0', kind.color)}><Icon size={13} /></span></Tip>
				{report.issueKey && <IssueChip issueKey={report.issueKey} />}
				{report.sessionName ? (
					<button type="button" onClick={event => { event.stopPropagation(); if (report.sessionId) { openChat(report.sessionId); } }} className="min-w-0 truncate font-semibold text-fg hover:text-accent">{report.sessionName}</button>
				) : (
					<span className="font-semibold">{kind.label}</span>
				)}
				{report.kind !== 'done' && report.sessionName && <span className={cx('shrink-0 font-medium', kind.color)}>{kind.label}</span>}
				<span className="flex-1" />
				{report.durationMs ? <span className={cx('shrink-0 text-faint tabular-nums', dense && 'hidden')}>{formatDuration(report.durationMs)}</span> : null}
				<Tip label={formatClock(report.ts)}><span className="shrink-0 text-faint">{formatAgo(report.ts)}</span></Tip>
				{foldable && !dense && (
					<Tip label={open ? '접기' : '전체 보기'}>
						<button type="button" onClick={event => { event.stopPropagation(); void toggle(); }} className="text-faint hover:text-fg" aria-label={open ? '접기' : '전체 보기'}>
							<ChevronDown size={13} className={cx('transition-transform', open && 'rotate-180')} />
						</button>
					</Tip>
				)}
				<Tip label={feedbackLabel}>
					<button type="button" aria-label={feedbackLabel} className="shrink-0 rounded p-1 text-accent hover:bg-sunken"
						onClick={event => { event.stopPropagation(); void feedback(); }}><MessageSquareReply size={15} /></button>
				</Tip>
				{report.sessionId && (
					<Tip label="대화 열기">
						<button type="button" onClick={event => { event.stopPropagation(); openChat(report.sessionId!); }} className="shrink-0 text-faint opacity-70 transition-opacity hover:text-fg group-hover:opacity-100" aria-label="대화 열기"><ArrowUpRight size={13} /></button>
					</Tip>
				)}
			</div>
			{/* 본문: 접혀 있을 때만 눌러 펼친다. 펼친 뒤에는 눌러도 접히지 않아 글을 골라 복사할 수 있다. */}
			<div
				ref={text}
				className={cx('mt-1 text-[12.5px]', open ? 'selectable cursor-text' : foldable && 'cursor-pointer', !open && (dense ? 'line-clamp-3' : 'line-clamp-6'))}
				onPointerDown={foldable && !open ? onPress : undefined}
				onClick={foldable && !open ? onFoldClick : undefined}
			>
				<Markdown feedbackReport={body ? { ...report, text: body } : report} sessionId={report.sessionId} text={open ? body ?? report.text : brief.rest} />
			</div>
			{foldable && (
				<button type="button" onClick={() => void toggle()} className="mt-1 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] text-faint hover:bg-sunken hover:text-fg">
					<ChevronDown size={12} className={cx('transition-transform', open && 'rotate-180')} />{open ? '접기' : '전체 보기'}
				</button>
			)}
			{reply && <ReportReply {...reply} close={() => setReply(undefined)} reopen={() => { setReply(undefined); void feedback(reply.index, reply.report); }} />}
			<ReportMedia feedbackLabel={feedbackLabel} report={report} inlined={open ? drawn : undefined} labels={brief.labels} onFeedback={index => void feedback(index)} />
		</motion.div>
	);
}

/** 넓은 화면의 카드 격자에서 한 줄의 높이와 카드 사이 간격(px). */
const TILE_ROW = 4;
const TILE_GAP = 12;

/** 제 높이만큼 줄을 차지하는 칸. 격자가 다음 카드를 가장 먼저 빈 칸에 놓으므로 짧은 카드 밑이 비지 않는다. */
function Tile({ children }: { children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const [rows, setRows] = useState(40);
	useLayoutEffect(() => {
		const element = ref.current!;
		const measure = () => setRows(Math.ceil((element.offsetHeight + TILE_GAP) / TILE_ROW));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return <div className="min-w-0" style={{ gridRow: `span ${rows}` }}><div ref={ref}>{children}</div></div>;
}

type Filter = 'all' | 'done' | 'asked' | 'failed';

/** 검색할 때는 관리창이 받아 둔 최근 보고 말고도 앙상블이 남긴 보고(최대 이만큼)까지 찾는다. */
const SEARCH_LIMIT = 300;

function passes(report: ISessionReport, filter: Filter): boolean {
	return isFeedReport(report) && (filter === 'all' || (filter === 'asked' ? report.kind === 'progress' || report.kind === 'answer' : report.kind === filter));
}

/** 검색어(띄어 쓴 낱말 모두)가 보고 글·일감 키·세션 이름·파일 이름 어딘가에 다 들어 있는지. 대소문자는 가리지 않는다. */
function reportMatches(report: ISessionReport, words: readonly string[]): boolean {
	if (!words.length) {
		return true;
	}
	const haystack = [report.text, report.issueKey, report.sessionName, KIND[report.kind as FeedKind]?.label, ...(report.files ?? []).map(file => file.name)]
		.filter(Boolean).join('\n').toLowerCase();
	return words.every(word => haystack.includes(word));
}

function searchWords(query: string): string[] {
	return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function SearchBox({ value, onChange, className }: { value: string; onChange: (value: string) => void; className?: string }) {
	return (
		<div className={cx('flex h-8 items-center gap-1.5 rounded-lg bg-sunken px-2 text-muted focus-within:ring-1 focus-within:ring-accent', className)}>
			<Search size={13} className="shrink-0" />
			<input
				value={value}
				onChange={event => onChange(event.target.value)}
				onKeyDown={event => { if (event.key === 'Escape') { onChange(''); } }}
				placeholder="보고 찾기 (일감·글·파일)"
				className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
			/>
			{value && <button type="button" onClick={() => onChange('')} className="shrink-0 text-faint hover:text-fg" aria-label="검색 지우기"><X size={13} /></button>}
		</div>
	);
}

/**
 * 보고 흐름. 검색어가 있으면 오래된 보고까지 한 번 더 받아 함께 찾는다.
 * wide: 보고 화면처럼 넓은 곳에서는 카드를 여러 줄로 깔아 가로 자리를 쓴다 (관리 화면 옆칸은 한 줄).
 * memo: 관리창은 세션 상태가 올 때마다 다시 그려진다. 보고가 그대로면 카드를 다시 그리지 않는다.
 */
export const ReportFeed = memo(function ReportFeed({ dense, wide }: { dense?: boolean; wide?: boolean }) {
	const reports = useStore(state => state.reports);
	useNow(30_000); // ‘몇 분 전’ 이 멈춰 있지 않게
	const [filter, setFilter] = useState<Filter>('all');
	const [query, setQuery] = useState('');
	const [older, setOlder] = useState<readonly ISessionReport[] | undefined>();
	const words = useMemo(() => searchWords(query), [query]);
	useEffect(() => {
		if (words.length && !older) {
			void hub.getReports(SEARCH_LIMIT).then(setOlder, () => setOlder([]));
		} else if (!words.length && older) {
			// 검색을 그치면 버린다. 다음 검색 때 새로 받아, 그사이 지워진 보고가 남지 않게.
			setOlder(undefined);
		}
	}, [words.length, older]);
	const shown = useMemo(() => {
		// 검색할 때는 받아 둔 보고와 옛 보고를 합친다 (같은 보고는 한 번, 새것부터).
		const pool = words.length && older ? [...new Map([...older, ...reports].map(report => [report.id, report])).values()].sort((a, b) => b.ts - a.ts) : reports;
		return pool.filter(report => passes(report, filter) && reportMatches(report, words)).slice(0, dense && !words.length ? 80 : SEARCH_LIMIT);
	}, [reports, older, words, filter, dense]);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className={cx('flex items-center gap-2 pb-2', wide ? 'px-0' : 'px-2')}>
				<Segmented<Filter> value={filter} onChange={setFilter} options={[
					{ value: 'all', label: '전체' },
					{ value: 'done', label: <CheckCircle2 size={13} />, tip: '완료 보고' },
					{ value: 'asked', label: <ClipboardList size={13} />, tip: '요청한 보고와 답' },
					{ value: 'failed', label: <AlertOctagon size={13} />, tip: '끝내지 못하고 멈춘 일' },
				]} />
				<SearchBox value={query} onChange={setQuery} className={wide ? 'w-80' : 'min-w-0 flex-1'} />
				{words.length > 0 && <span className="shrink-0 text-[11.5px] text-faint">{older ? `${shown.length}개` : '찾는 중…'}</span>}
			</div>
			<div className={cx('min-h-0 flex-1 overflow-y-auto', wide ? 'pb-4 pr-1 [scrollbar-gutter:stable]' : 'space-y-2 px-2 pb-3')}>
				{wide ? (
					// 가로로 넓으면 여러 칸에 새것부터 왼쪽→오른쪽으로 깐다.
					<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))]" style={{ gridAutoRows: TILE_ROW, columnGap: TILE_GAP }}>
						<AnimatePresence initial={false}>
							{shown.map(report => <Tile key={report.id}><ReportItem report={report} dense={dense} /></Tile>)}
						</AnimatePresence>
					</div>
				) : (
					<AnimatePresence initial={false}>
						{shown.map(report => <ReportItem key={report.id} report={report} dense={dense} />)}
					</AnimatePresence>
				)}
				{!shown.length && (words.length
					? <Empty icon={Search} title="찾은 보고가 없습니다">{older ? '다른 낱말로 찾아 보세요. 오래된 보고는 최근 300개까지 찾습니다.' : '불러오는 중입니다.'}</Empty>
					: <Empty icon={Inbox} title="보고가 없습니다">일감이 다 되면 완료 보고가, 일감 카드에서 보고를 요청하면 진행 보고가 여기에 쌓입니다.</Empty>)}
			</div>
		</div>
	);
});

export function ReportsView() {
	return (
		<div className="flex h-full min-w-0 flex-col px-6">
			<div className="drag mb-1 flex h-12 shrink-0 items-center gap-2 text-[15px] font-semibold"><Inbox size={17} className="text-accent" /> 보고</div>
			<ReportFeed wide />
		</div>
	);
}
