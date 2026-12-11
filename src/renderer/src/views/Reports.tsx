// 보고 흐름: 세션이 끝내고 남긴 보고, 멈춤, 질문, 관리창 지시, 앙상블이 한 일.

import { AnimatePresence, motion } from 'motion/react';
import { AlertOctagon, ArrowUpRight, Bot, CheckCircle2, ChevronDown, FileText, Film, Image as ImageIcon, Inbox, MessageCircleQuestion, Megaphone, Music, Reply } from 'lucide-react';
import { useState } from 'react';
import type { ISessionReport } from '@core/sessionHub';
import { Tip } from '../components/Floating';
import { Markdown } from '../components/Markdown';
import { Chip, EASE, Empty, Segmented } from '../components/ui';
import { hub, native } from '../lib/engine';
import { cx, formatAgo, formatClock, formatDuration } from '../lib/format';
import { localImageUrl, openLocalFile } from '../lib/localFiles';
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

function FileStrip({ report }: { report: ISessionReport }) {
	if (!report.files?.length) {
		return null;
	}
	return (
		<div className="mt-2 flex flex-wrap gap-1.5">
			{report.files.map(file => {
				const Icon = file.kind === 'image' ? ImageIcon : file.kind === 'video' ? Film : file.kind === 'audio' ? Music : FileText;
				return (
					<Tip key={file.path} label={`${file.path} (눌러서 열기, 우클릭은 폴더에서 보기)`}>
						<button
							type="button"
							onClick={event => { event.stopPropagation(); openLocalFile(file.path); }}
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
				);
			})}
		</div>
	);
}

export function ReportItem({ report, dense }: { report: ISessionReport; dense?: boolean }) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState<string | undefined>();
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
	return (
		<motion.div layout="position" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.24, ease: EASE }} className="group rounded-xl border border-transparent px-2.5 py-2 transition-colors hover:border-line hover:bg-panel">
			<div className="flex items-center gap-1.5 text-[11.5px]">
				<Icon size={13} className={cx('shrink-0', kind.color)} />
				{report.sessionName ? (
					<button type="button" onClick={() => report.sessionId && openChat(report.sessionId)} className="truncate font-semibold text-fg hover:text-accent">{report.sessionName}</button>
				) : (
					<span className="font-semibold">{kind.label}</span>
				)}
				{report.kind === 'instruction' && report.targets?.length ? <span className="truncate text-muted">→ {report.targets.join(', ')}</span> : null}
				{report.route && <Tip label={report.reason ?? ''}><span><Chip>{ROUTE_LABEL[report.route] ?? report.route}</Chip></span></Tip>}
				<span className="flex-1" />
				{report.durationMs ? <span className="text-faint tabular-nums">{formatDuration(report.durationMs)}</span> : null}
				<Tip label={formatClock(report.ts)}><span className="shrink-0 text-faint">{formatAgo(report.ts)}</span></Tip>
				{report.sessionId && (
					<button type="button" onClick={() => openChat(report.sessionId!)} className="text-faint opacity-0 transition-opacity hover:text-fg group-hover:opacity-100" aria-label="대화 열기"><ArrowUpRight size={13} /></button>
				)}
			</div>
			<div className={cx('mt-1 cursor-pointer text-[12.5px]', !open && (dense ? 'line-clamp-3' : 'line-clamp-6'))} onClick={() => void toggle()}>
				<Markdown text={open && body !== undefined ? body : report.text} />
			</div>
			{(report.long || (report.text.length > 260)) && (
				<button type="button" onClick={() => void toggle()} className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-faint hover:text-fg">
					<ChevronDown size={12} className={cx('transition-transform', open && 'rotate-180')} />{open ? '접기' : '전체 보기'}
				</button>
			)}
			<FileStrip report={report} />
		</motion.div>
	);
}

type Filter = 'all' | 'done' | 'question' | 'instruction';

export function ReportFeed({ dense }: { dense?: boolean }) {
	const reports = useStore(state => state.reports);
	const [filter, setFilter] = useState<Filter>('all');
	const shown = reports.filter(report => filter === 'all'
		|| (filter === 'done' && (report.kind === 'done' || report.kind === 'failed'))
		|| (filter === 'question' && (report.kind === 'question' || report.kind === 'answer'))
		|| (filter === 'instruction' && (report.kind === 'instruction' || report.kind === 'system'))).slice(0, dense ? 80 : 300);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex items-center gap-2 px-2 pb-2">
				<Segmented<Filter> value={filter} onChange={setFilter} options={[
					{ value: 'all', label: '전체' },
					{ value: 'done', label: <CheckCircle2 size={13} />, tip: '보고·멈춤' },
					{ value: 'question', label: <MessageCircleQuestion size={13} />, tip: '질문·답' },
					{ value: 'instruction', label: <Megaphone size={13} />, tip: '지시·앙상블' },
				]} />
			</div>
			<div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
				<AnimatePresence initial={false}>
					{shown.map(report => <ReportItem key={report.id} report={report} dense={dense} />)}
				</AnimatePresence>
				{!shown.length && <Empty icon={Inbox} title="보고가 없습니다">세션이 일을 마치면 여기에 보고가 쌓입니다.</Empty>}
			</div>
		</div>
	);
}

export function ReportsView() {
	return (
		<div className="mx-auto flex h-full max-w-3xl flex-col px-6">
			<div className="drag mb-1 flex h-12 shrink-0 items-center gap-2 text-[15px] font-semibold"><Inbox size={17} className="text-accent" /> 보고</div>
			<ReportFeed />
		</div>
	);
}
