// 보고 흐름: 세션이 끝내고 남긴 보고, 멈춤, 질문, 관리창 지시, 앙상블이 한 일.

import { AnimatePresence, motion } from 'motion/react';
import { AlertOctagon, ArrowUpRight, Bot, CheckCircle2, ChevronDown, FileText, Film, Image as ImageIcon, Inbox, MessageCircleQuestion, Megaphone, MessageSquareReply, Music, Reply, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ISessionReport } from '@core/sessionHub';
import { Tip } from '../components/Floating';
import { Markdown } from '../components/Markdown';
import { Chip, EASE, Empty, Segmented } from '../components/ui';
import { hub, native } from '../lib/engine';
import { cx, formatAgo, formatClock, formatDuration } from '../lib/format';
import { isModelPath, localImageUrl, openLocalFile } from '../lib/localFiles';
import { openModelViewer } from '../components/ModelViewer';
import { type IViewerImage, openImageViewer } from '../components/ImageViewer';
import { openVideoViewer } from '../components/VideoViewer';
import { openNewSession } from './NewSession';
import { useSession } from '../lib/hooks';
import { openChat } from '../lib/nav';
import { attempt, useStore } from '../lib/store';

const KIND = {
	done: { icon: CheckCircle2, color: 'text-ok', label: '보고' },
	failed: { icon: AlertOctagon, color: 'text-bad', label: '멈춤' },
	question: { icon: MessageCircleQuestion, color: 'text-warn', label: '질문' },
	instruction: { icon: Megaphone, color: 'text-accent', label: '지시' },
	system: { icon: Bot, color: 'text-muted', label: '앙상블' },
	answer: { icon: Reply, color: 'text-accent', label: '답' },
} as const;

const ROUTE_LABEL: Record<string, string> = { continue: '하던 세션', idle: '쉬던 세션', new: '새 세션', chosen: '직접 고름' };

/** 보고에 딸린 그림 파일들(그림 보기 창에서 넘겨 보기용). */
function imageFiles(files: ISessionReport['files']): IViewerImage[] {
	return (files ?? []).flatMap(file => {
		const src = file.kind === 'image' ? localImageUrl(file.path) : undefined;
		return src ? [{ src, name: file.name, path: file.path }] : [];
	});
}

function FileStrip({ report, onFeedback }: { report: ISessionReport; onFeedback: (index: number) => void }) {
	if (!report.files?.length) {
		return null;
	}
	return (
		<div className="mt-2 flex flex-wrap gap-1.5">
			{report.files.map((file, index) => {
				const Icon = file.kind === 'image' ? ImageIcon : file.kind === 'video' ? Film : file.kind === 'audio' ? Music : FileText;
				return (
					<div key={file.path} className="flex max-w-full items-center gap-0.5">
						<Tip label={`${file.path} (${file.kind === 'image' ? '눌러서 크게 보기' : isModelPath(file.path) ? '눌러서 3D 로 보기' : '눌러서 열기'}, 우클릭은 폴더에서 보기)`}>
							<button
								type="button"
								onClick={event => {
									event.stopPropagation();
									const images = imageFiles(report.files);
									const at = images.findIndex(image => image.path === file.path);
									if (at >= 0) {
										openImageViewer(images, at, report.sessionId, report.kind === 'done' ? report.text : undefined);
									} else if (file.kind === 'video') {
										openVideoViewer(file.path, report.sessionId, report.kind === 'done' ? report.text : undefined);
									} else if (isModelPath(file.path)) {
										openModelViewer(file.path, report.sessionId, report.kind === 'done' ? report.text : undefined);
									} else {
										openLocalFile(file.path);
									}
								}}
								onContextMenu={event => { event.preventDefault(); native?.showItemInFolder(file.path); }}
								className="group/file relative overflow-hidden rounded-lg border border-line bg-sunken"
							>
								{file.kind === 'image' && localImageUrl(file.path) ? (
									<img src={localImageUrl(file.path)} alt={file.name} loading="lazy" className="h-16 w-24 object-cover transition-transform duration-200 group-hover/file:scale-105" />
								) : (
									<span className="flex h-8 items-center gap-1.5 px-2 text-[11.5px] text-muted"><Icon size={13} />{file.name}</span>
								)}
							</button>
						</Tip>
						{report.kind === 'done' && <Tip label={file.name + ' · 새 세션으로 피드백'}>
							<button type="button" aria-label={file.name + ' · 새 세션으로 피드백'} className="shrink-0 rounded p-1 text-accent hover:bg-sunken"
								onClick={() => onFeedback(index)}><MessageSquareReply size={15} /></button>
						</Tip>}
					</div>
				);
			})}
		</div>
	);
}

export function ReportItem({ report, dense }: { report: ISessionReport; dense?: boolean }) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState<string | undefined>();
	const source = useSession(report.sessionId);
	const feedback = async (index?: number) => {
		const file = index === undefined ? undefined : report.files?.[index];
		const full = report.long && body === undefined
			? await attempt(hub.getReport(report.id), '보고 전문을 받지 못했습니다') : undefined;
		const content = full?.body ?? body ?? report.text;
		openNewSession(source?.groupId, {
			cwd: source?.cwd, reportId: file ? report.id + ':' + index : report.id,
			label: file?.name || (report.sessionName || '완료 보고서') + ' · ' + formatClock(report.ts),
			body: file ? '피드백 대상 원본\n' + file.path + '\n\n' + content : [content, ...new Set(report.files?.map(file => file.path).filter(path => !content.includes(path)))].join('\n'),
		});
	};
	const kind = KIND[report.kind] ?? KIND.system;
	const Icon = kind.icon;
	const toggle = async () => {
		const next = !open;
		setOpen(next);
		if (next && report.long && body === undefined) {
			const detail = await attempt(hub.getReport(report.id), '보고 전문을 받지 못했습니다');
			setBody(detail?.body ?? report.text);
		}
	};
	// 길어서 접히는 보고만 펼치기·접기를 한다.
	const foldable = Boolean(report.long || report.text.length > 260);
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
				<Icon size={13} className={cx('shrink-0', kind.color)} />
				{report.sessionName ? (
					<button type="button" onClick={event => { event.stopPropagation(); if (report.sessionId) { openChat(report.sessionId); } }} className="truncate font-semibold text-fg hover:text-accent">{report.sessionName}</button>
				) : (
					<span className="font-semibold">{kind.label}</span>
				)}
				{report.kind === 'instruction' && report.targets?.length ? <span className="truncate text-muted">→ {report.targets.join(', ')}</span> : null}
				{report.route && <Tip label={report.reason ?? ''}><span><Chip>{ROUTE_LABEL[report.route] ?? report.route}</Chip></span></Tip>}
				<span className="flex-1" />
				{report.durationMs ? <span className="text-faint tabular-nums">{formatDuration(report.durationMs)}</span> : null}
				<Tip label={formatClock(report.ts)}><span className="shrink-0 text-faint">{formatAgo(report.ts)}</span></Tip>
				{foldable && (
					<Tip label={open ? '접기' : '전체 보기'}>
						<button type="button" onClick={event => { event.stopPropagation(); void toggle(); }} className="text-faint hover:text-fg" aria-label={open ? '접기' : '전체 보기'}>
							<ChevronDown size={13} className={cx('transition-transform', open && 'rotate-180')} />
						</button>
					</Tip>
				)}
				{report.kind === 'done' && <Tip label="새 세션에서 보고서 피드백 시작">
					<button type="button" aria-label="새 세션에서 보고서 피드백 시작" className="shrink-0 rounded p-1 text-accent hover:bg-sunken"
						onClick={event => { event.stopPropagation(); void feedback(); }}><MessageSquareReply size={15} /></button>
				</Tip>}
				{report.sessionId && (
					<Tip label="대화 열기">
						<button type="button" onClick={event => { event.stopPropagation(); openChat(report.sessionId!); }} className={cx('text-faint transition-opacity hover:text-fg', foldable ? 'opacity-60 group-hover:opacity-100' : 'opacity-0 group-hover:opacity-100')} aria-label="대화 열기"><ArrowUpRight size={13} /></button>
					</Tip>
				)}
			</div>
			{/* 본문: 접혀 있을 때만 눌러 펼친다. 펼친 뒤에는 눌러도 접히지 않아 글을 골라 복사할 수 있다. */}
			<div
				className={cx('mt-1 text-[12.5px]', open ? 'selectable cursor-text' : foldable && 'cursor-pointer', !open && (dense ? 'line-clamp-3' : 'line-clamp-6'))}
				onPointerDown={foldable && !open ? onPress : undefined}
				onClick={foldable && !open ? onFoldClick : undefined}
			>
				<Markdown reportText={report.kind === 'done' ? body ?? report.text : undefined} sessionId={report.sessionId} text={open && body !== undefined ? body : report.text} />
			</div>
			{foldable && (
				<button type="button" onClick={() => void toggle()} className="mt-1 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] text-faint hover:bg-sunken hover:text-fg">
					<ChevronDown size={12} className={cx('transition-transform', open && 'rotate-180')} />{open ? '접기' : '전체 보기'}
				</button>
			)}
			<FileStrip report={report} onFeedback={index => void feedback(index)} />
		</motion.div>
	);
}

type Filter = 'all' | 'done' | 'question' | 'instruction';

/** 검색할 때는 관리창이 받아 둔 최근 보고 말고도 앙상블이 남긴 보고(최대 이만큼)까지 찾는다. */
const SEARCH_LIMIT = 300;

function passes(report: ISessionReport, filter: Filter): boolean {
	return filter === 'all'
		|| (filter === 'done' && (report.kind === 'done' || report.kind === 'failed'))
		|| (filter === 'question' && (report.kind === 'question' || report.kind === 'answer'))
		|| (filter === 'instruction' && (report.kind === 'instruction' || report.kind === 'system'));
}

/** 검색어(띄어 쓴 낱말 모두)가 보고 글·세션 이름·지시 대상·파일 이름 어딘가에 다 들어 있는지. 대소문자는 가리지 않는다. */
function reportMatches(report: ISessionReport, words: readonly string[]): boolean {
	if (!words.length) {
		return true;
	}
	const haystack = [report.text, report.sessionName, KIND[report.kind]?.label, ...(report.targets ?? []), ...(report.files ?? []).map(file => file.name)]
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
				placeholder="보고 찾기 (세션·글·파일)"
				className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
			/>
			{value && <button type="button" onClick={() => onChange('')} className="shrink-0 text-faint hover:text-fg" aria-label="검색 지우기"><X size={13} /></button>}
		</div>
	);
}

/**
 * 보고 흐름. 검색어가 있으면 오래된 보고까지 한 번 더 받아 함께 찾는다.
 * wide: 보고 화면처럼 넓은 곳에서는 카드를 여러 줄로 깔아 가로 자리를 쓴다 (관리 화면 옆칸은 한 줄).
 */
export function ReportFeed({ dense, wide }: { dense?: boolean; wide?: boolean }) {
	const reports = useStore(state => state.reports);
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
					{ value: 'done', label: <CheckCircle2 size={13} />, tip: '보고·멈춤' },
					{ value: 'question', label: <MessageCircleQuestion size={13} />, tip: '질문·답' },
					{ value: 'instruction', label: <Megaphone size={13} />, tip: '지시·앙상블' },
				]} />
				<SearchBox value={query} onChange={setQuery} className={wide ? 'w-80' : 'min-w-0 flex-1'} />
				{words.length > 0 && <span className="shrink-0 text-[11.5px] text-faint">{older ? `${shown.length}개` : '찾는 중…'}</span>}
			</div>
			<div className={cx('min-h-0 flex-1 overflow-y-auto', wide ? 'pb-4 pr-1' : 'space-y-2 pr-1')}>
				{wide ? (
					// 가로로 넓으면 여러 칸에 새것부터 왼쪽→오른쪽으로 깐다. 카드 높이는 저마다라 줄 위쪽에 맞춘다.
					<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))] items-start gap-3">
						<AnimatePresence initial={false}>
							{shown.map(report => <ReportItem key={report.id} report={report} dense={dense} />)}
						</AnimatePresence>
					</div>
				) : (
					<AnimatePresence initial={false}>
						{shown.map(report => <ReportItem key={report.id} report={report} dense={dense} />)}
					</AnimatePresence>
				)}
				{!shown.length && (words.length
					? <Empty icon={Search} title="찾은 보고가 없습니다">{older ? '다른 낱말로 찾아 보세요. 오래된 보고는 최근 300개까지 찾습니다.' : '불러오는 중입니다.'}</Empty>
					: <Empty icon={Inbox} title="보고가 없습니다">세션이 일을 마치면 여기에 보고가 쌓입니다.</Empty>)}
			</div>
		</div>
	);
}

export function ReportsView() {
	return (
		<div className="flex h-full min-w-0 flex-col px-6">
			<div className="drag mb-1 flex h-12 shrink-0 items-center gap-2 text-[15px] font-semibold"><Inbox size={17} className="text-accent" /> 보고</div>
			<ReportFeed wide />
		</div>
	);
}
