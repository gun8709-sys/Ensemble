// AI일감: 보드(보류·예정·진행·검토·완료)와 일감 하나의 작업 흐름.

import { AnimatePresence, motion } from 'motion/react';
import {
	Archive, ArrowRightLeft, ArrowUpRight, Bot, CheckCheck, CheckCircle2, ChevronDown, CircleDot, ClipboardList, Clock, FileText, GitBranch, GitCommitHorizontal, GitMerge, KanbanSquare,
	MessageSquareReply, Search, Send, Trash2, Undo2, User, Users, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import type { ISessionReport, ITask, ITaskEvent, TaskStatus } from '@core/sessionHub';
import { ITaskWorkUnit, layoutTaskFlow, measureTaskWork, taskEventActor, taskWorkSession } from '@core/taskFlow';
import { taskReports } from '@core/taskReport';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { ApproveButton } from '../components/ApproveTask';
import { Tip } from '../components/Floating';
import { confirmAction } from '../components/Prompt';
import { useMediaDraft, clearMediaDraft } from '../components/MediaFeedback';
import { Markdown } from '../components/Markdown';
import { ScrollEnds } from '../components/ScrollEnds';
import { HurryButton, isOpenTask, ReportButton, TASK_STATUS } from '../components/TaskActions';
import { Bar, Chip, EASE, Empty, IconButton, STATE_LABEL } from '../components/ui';
import { useDraft } from '../lib/drafts';
import { hub } from '../lib/engine';
import { cx, formatAgo, formatClock, formatDuration, oneLine } from '../lib/format';
import { useModule } from '../lib/modules';
import { FIND_KEY, useFindKey } from '../lib/hooks';
import { navigate, openChat } from '../lib/nav';
import { dropAttachments } from '../lib/attachments';
import { pickedFiles, withPicks } from '../lib/openPicks';
import { attempt, toast, useStore } from '../lib/store';
import { useDetailZoom } from '../components/useDetailZoom';
import { usePanelWidth } from '../components/usePanelWidth';
import { openNewSession } from './NewSession';
import { ReportItem } from './Reports';
import { searchLeft, TaskSearch } from './TaskSearch';

const COLUMNS = (['unknown', 'todo', 'doing', 'review', 'done'] as const).map(status => ({ status, ...TASK_STATUS[status] }));

function canMoveTask(from: TaskStatus, to: TaskStatus): boolean {
	return from !== to && (from === 'review' ? to === 'done' : to !== 'done');
}

function moveTask(task: ITask, to: TaskStatus) {
	if (canMoveTask(task.status, to)) {
		void attempt(hub.setTaskStatus(task.issueKey, to), '상태를 바꾸지 못했습니다');
	}
}

/** 일감의 지금 작업 세션과 그 세션 (PC·휴대폰이 같은 기준: taskWorkSession). */
function useWorkSession(task: ITask) {
	const sessions = useStore(state => state.snapshot?.sessions);
	return useMemo(() => {
		const byId = new Map((sessions ?? []).map(session => [session.id, session]));
		const work = taskWorkSession(task.sessionIds, task.issueKey, byId);
		const session = work && byId.get(work.id);
		return work && session ? { working: work.working, session } : undefined;
	}, [sessions, task.sessionIds, task.issueKey]);
}

/** 자세히 칸이 닫혀 있을 때 첫 누름 뒤 두 번째 누름을 기다리는 시간 (휴대폰과 같다). */
const DOUBLE_CLICK_MS = 250;

function TaskCard({ task, active, detailOpen }: { task: ITask; active: boolean; detailOpen: boolean }) {
	const work = useWorkSession(task);
	// 자세히 칸이 닫혀 있으면 첫 누름에 칸이 열리며 보드 폭이 바뀌어 카드가 커서 밑에서 비켜난다. 그러면 두 번째 누름이
	// 카드에 닿지 않아 두 번 누르기가 안 된다. 그래서 칸이 닫혀 있을 때만 잠깐 기다렸다가 두 번째 누름이 없으면 연다.
	const pendingOpen = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(pendingOpen.current), []);
	const openDetail = () => navigate({ name: 'tasks', issueKey: task.issueKey });
	const onClick = () => {
		if (detailOpen) {
			openDetail();
		} else if (!pendingOpen.current) {
			pendingOpen.current = setTimeout(() => { pendingOpen.current = undefined; openDetail(); }, DOUBLE_CLICK_MS);
		}
	};
	const openWork = () => {
		clearTimeout(pendingOpen.current);
		pendingOpen.current = undefined;
		if (work) {
			openChat(work.session.id);
		} else {
			toast(`${task.issueKey} 을(를) 지금 작업하는 세션이 없습니다`);
		}
	};
	return (
		<motion.div
			layout="position"
			layoutId={`task-${task.issueKey}`}
			role="button"
			tabIndex={0}
			draggable
			onDragStartCapture={event => {
				event.dataTransfer.setData('text/task', task.issueKey);
			}}
			onClick={onClick}
			onDoubleClick={openWork}
			onKeyDown={event => {
				if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
					event.preventDefault();
					openDetail();
				}
			}}
			title={work ? `두 번 누르면 ${work.session.name} 대화로 갑니다` : undefined}
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0, scale: 0.96 }}
			transition={{ duration: 0.22, ease: EASE }}
			className={cx('w-full cursor-pointer rounded-xl border bg-panel p-2.5 @max-[800px]/board:p-1 text-left [overflow-wrap:anywhere] transition-[border-color,box-shadow] hover:border-line-strong', active ? 'border-accent shadow-[0_0_0_3px_var(--c-accent-soft)]' : 'border-line', task.removedFromBoard && 'opacity-50')}
		>
			<div className="flex items-center gap-1.5 text-[11px] text-faint">
				<span className="font-mono font-medium text-muted">{task.issueKey}</span>
				<span className="flex-1" />
				<span className="@max-[600px]/board:hidden">{formatAgo(task.updatedAt)}</span>
				{isOpenTask(task.status) && <HurryButton issueKey={task.issueKey} label={task.issueKey} size="xs" />}
				{task.status === 'review' && <ApproveButton task={task} size="xs" />}
			</div>
			<div className="mt-1 line-clamp-2 text-[12.5px] font-medium leading-snug">{task.title}</div>
			{task.progress !== undefined && (
				<div className="mt-2 flex items-center gap-2 text-[10.5px] text-faint">
					<Bar percent={task.progress} className="h-1 flex-1" color={task.progress >= 100 ? 'var(--c-ok)' : undefined} />
					<span className="tabular-nums">{task.progress}%</span>
				</div>
			)}
			<div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] @max-[600px]/board:hidden text-faint">
				{work && (
					<span className={cx('inline-flex min-w-0 items-center gap-1', work.working && task.status !== 'done' ? 'text-accent' : 'text-muted')}>
						<span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', work.working && task.status !== 'done' ? 'bg-accent' : 'bg-faint')} />
						<span className="max-w-[9rem] truncate">{work.session.name}</span>
					</span>
				)}
				<Tip label="참여한 에이전트"><span className="inline-flex items-center gap-0.5"><Users size={11} />{task.agentCount}</span></Tip>
				<Tip label={task.status === 'done' ? '총 작업 시간' : '지금까지 작업 시간'}><span className="inline-flex items-center gap-0.5"><Clock size={11} />{formatDuration(task.workMs)}</span></Tip>
				{task.changes.length > 0 && <Tip label="올린 변경"><span className="inline-flex items-center gap-0.5"><GitCommitHorizontal size={11} />{task.changes.length}</span></Tip>}
			</div>
		</motion.div>
	);
}

function Board({ activeKey }: { activeKey: string | undefined }) {
	const tasks = useStore(state => state.tasks);
	const [showRemoved, setShowRemoved] = useState(false);
	const draggedKey = useRef<string | undefined>(undefined);
	const [dropTarget, setDropTarget] = useState<TaskStatus | undefined>();
	const shown = tasks.filter(task => showRemoved || !task.removedFromBoard);
	return (
		<div className="@container/board flex min-w-0 flex-1 flex-col">
			<div className="drag flex h-12 shrink-0 items-center gap-2 border-b border-line pl-5 pr-4">
				<div className="flex items-center gap-2 text-[15px] font-semibold"><KanbanSquare size={17} className="text-accent" />AI일감</div>
				<span className="text-[12px] text-faint">{shown.length}</span>
				<div className="flex-1" />
				<IconButton icon={Trash2} label={showRemoved ? '보드에서 뺀 일감 감추기' : '보드에서 뺀 일감도 보기'} active={showRemoved} onClick={() => setShowRemoved(!showRemoved)} />
			</div>
			{/* 흐름도를 열면 남은 보드 너비를 다섯 칸이 나눠 쓴다. */}
			<div
				className="grid min-h-0 flex-1 grid-cols-[repeat(5,minmax(0,26rem))] gap-3 p-4 @max-[800px]/board:gap-1 @max-[800px]/board:p-1"
				onDragStart={event => { draggedKey.current = event.dataTransfer.getData('text/task'); }}
				onDragEnd={() => { draggedKey.current = undefined; setDropTarget(undefined); }}
			>
				{COLUMNS.map(column => {
					const items = shown.filter(task => task.status === column.status).toSorted((a, b) => b.updatedAt - a.updatedAt);
					return (
						<div
							key={column.status}
							onDragOver={event => {
								const task = tasks.find(item => item.issueKey === draggedKey.current);
								if (task && canMoveTask(task.status, column.status)) {
									event.preventDefault();
									setDropTarget(column.status);
								} else {
									setDropTarget(undefined);
								}
							}}
							onDragLeave={() => setDropTarget(current => current === column.status ? undefined : current)}
							onDrop={event => {
								setDropTarget(undefined);
								const key = event.dataTransfer.getData('text/task');
								if (!key) { return; } // 카드가 아닌 파일은 창이 받는다 (3D 모델 열기).
								event.preventDefault();
								const task = tasks.find(item => item.issueKey === key);
								if (task) {
									moveTask(task, column.status);
								}
							}}
							className={cx('flex min-h-0 min-w-0 flex-col rounded-2xl bg-sunken/60 p-2 @max-[800px]/board:p-1 transition-colors', dropTarget === column.status && 'bg-accent-soft ring-1 ring-accent/40')}
						>
							<div className={cx('flex items-center gap-1.5 px-1.5 pb-2 pt-1 text-[12px] @max-[600px]/board:flex-wrap @max-[600px]/board:gap-1 @max-[600px]/board:px-0 font-semibold', column.tone)}>
								<column.icon className="@max-[600px]/board:hidden" size={14} />{column.label}<span className="font-normal text-faint">{items.length}</span>
							</div>
							<div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
								<AnimatePresence initial={false}>
									{items.map(task => <TaskCard key={task.issueKey} task={task} active={task.issueKey === activeKey} detailOpen={!!activeKey && tasks.some(item => item.issueKey === activeKey)} />)}
								</AnimatePresence>
							</div>
						</div>
					);
				})}
			</div>
			{!tasks.length && <div className="absolute inset-x-0 top-40"><Empty icon={KanbanSquare} title="아직 일감이 없습니다">세션에 일을 시키면 일감이 저절로 생기고, 지시·단계·보고가 흐름으로 남습니다.</Empty></div>}
		</div>
	);
}

// ---- 작업 흐름 ----

const EVENT_LABEL: Record<string, string> = {
	born: '시작', assign: '배정', work: '작업', step: '단계', message: '메시지', feedback: '피드백', question: '질문', answer: '답', fork: '나눔', join: '합침',
	handoff: '인계', report: '보고', commit: '커밋', push: '올림', status: '상태', note: '메모',
};

function eventIcon(event: ITaskEvent) {
	switch (event.kind) {
		case 'fork': return GitBranch;
		case 'join': return GitMerge;
		case 'handoff': return ArrowRightLeft;
		case 'commit': case 'push': return GitCommitHorizontal;
		case 'feedback': case 'answer': return MessageSquareReply;
		case 'report': return CheckCircle2;
		default: {
			const actor = taskEventActor(event);
			return actor === 'user' ? User : actor === 'agent' ? Bot : CircleDot;
		}
	}
}

const NODE_W = 210;
const NODE_H = 64;
const GAP_X = 36;
const GAP_Y = 22;

/**
 * 작업 흐름 카드를 눌러 갈 세션: 그 카드를 남긴 세션(줄)이 살아 있고 숨기지 않았으면 그 세션,
 * 아니면 일감의 지금 작업 세션 (휴대폰 flowTarget 과 같은 기준).
 */
function flowTarget(lane: string, sessions: readonly { id: string; name: string; hidden: boolean }[] | undefined, fallback: { id: string; name: string } | undefined) {
	const own = sessions?.find(session => session.id === lane && !session.hidden);
	return own ? { id: own.id, name: own.name } : fallback;
}

function FlowGraph({ task, events, units, zoom, wrapRef, graphRef }: { task: ITask; events: readonly ITaskEvent[]; units: ReadonlyMap<string, ITaskWorkUnit>; zoom: number; wrapRef: RefObject<HTMLDivElement | null>; graphRef: RefObject<HTMLDivElement | null> }) {
	const layout = useMemo(() => layoutTaskFlow(events), [events]);
	const sessions = useStore(state => state.snapshot?.sessions);
	const work = useWorkSession(task);
	const fallback = work ? { id: work.session.id, name: work.session.name } : undefined;
	const position = useMemo(() => new Map(layout.nodes.map(node => [node.event.id, { x: node.column * (NODE_W + GAP_X), y: node.row * (NODE_H + GAP_Y) }])), [layout]);
	const width = Math.max(1, layout.columns) * (NODE_W + GAP_X) - GAP_X;
	const height = Math.max(1, layout.rows) * (NODE_H + GAP_Y) - GAP_Y;
	if (!layout.nodes.length) {
		return <div className="py-6 text-center text-[12px] text-faint">흐름이 없습니다</div>;
	}
	return (
		<div ref={wrapRef} className="overflow-auto pb-2">
			<div ref={graphRef} className="relative" style={{ width, height: height + 24, zoom }}>
				<div className="absolute left-0 right-0 top-0 flex">
					{layout.lanes.map(lane => (
						<div key={lane.id} className="absolute truncate text-[10.5px] font-semibold text-faint" style={{ left: lane.column * (NODE_W + GAP_X), width: NODE_W, top: 0 }}>{lane.name ?? '일감'}</div>
					))}
				</div>
				<svg className="absolute left-0 top-6 overflow-visible" width={width} height={height}>
					{layout.edges.map(edge => {
						const from = position.get(edge.from);
						const to = position.get(edge.to);
						if (!from || !to) {
							return null;
						}
						const x1 = from.x + NODE_W / 2;
						const y1 = from.y + NODE_H;
						const x2 = to.x + NODE_W / 2;
						const y2 = to.y;
						const mid = (y1 + y2) / 2;
						const color = edge.kind === 'fork' || edge.kind === 'join' ? 'var(--c-accent)' : edge.kind === 'handoff' ? 'var(--c-warn)' : edge.kind === 'message' ? 'var(--c-faint)' : 'var(--c-line-strong)';
						return (
							<motion.path
								key={`${edge.from}-${edge.to}`}
								d={`M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`}
								fill="none" stroke={color} strokeWidth={1.6} strokeDasharray={edge.kind === 'message' ? '4 4' : undefined}
								initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.5, ease: EASE }}
							/>
						);
					})}
				</svg>
				{layout.nodes.map((node, index) => {
					const point = position.get(node.event.id)!;
					const Icon = eventIcon(node.event);
					const unit = units.get(node.event.id);
					const target = flowTarget(node.lane, sessions, fallback);
					return (
						<Tip key={node.event.id} label={<span className="whitespace-pre-line">{`${formatClock(node.event.ts)}\n${node.event.summary}${target ? `\n눌러서 ${target.name} 대화로` : ''}`}</span>}>
							<motion.div
								initial={{ opacity: 0, scale: 0.94 }}
								animate={{ opacity: 1, scale: 1 }}
								transition={{ duration: 0.22, delay: Math.min(index * 0.015, 0.4), ease: EASE }}
								role="button"
								tabIndex={0}
								onClick={() => target ? openChat(target.id) : toast('이 작업을 한 세션이 닫혀 갈 대화가 없습니다')}
								onKeyDown={event => {
									if (event.key === 'Enter' || event.key === ' ') {
										event.preventDefault();
										if (target) { openChat(target.id); } else { toast('이 작업을 한 세션이 닫혀 갈 대화가 없습니다'); }
									}
								}}
								className={cx('absolute flex cursor-pointer flex-col justify-center rounded-xl border bg-panel px-2.5 py-1.5 transition-colors hover:border-accent hover:bg-accent-soft/40', node.actor === 'user' ? 'border-accent/50' : 'border-line')}
								style={{ left: point.x, top: point.y + 24, width: NODE_W, height: NODE_H }}
							>
								<div className="flex items-center gap-1 text-[10.5px] text-faint">
									<Icon size={11} className={node.actor === 'user' ? 'text-accent' : node.actor === 'agent' ? 'text-ok' : ''} />
									<span className="font-medium">{EVENT_LABEL[node.event.kind] ?? node.event.kind}</span>
									<span className="flex-1" />
									{unit ? (
										<span className={cx('inline-flex items-center gap-1 rounded px-1', unit.open ? 'bg-accent-soft text-accent' : 'bg-sunken')}>
											<Clock size={10} />{formatDuration(unit.endedAt - unit.startedAt)}<Users size={10} />{unit.agents.length}
										</span>
									) : node.event.durationMs ? <span>{formatDuration(node.event.durationMs)}</span> : null}
								</div>
								<div className="line-clamp-2 text-[11.5px] leading-snug">{node.event.summary}</div>
							</motion.div>
						</Tip>
					);
				})}
			</div>
		</div>
	);
}

function Feedback({ task, team }: { task: ITask; team: ReturnType<typeof useTaskTeam> }) {
	const place = `feedback:${task.issueKey}:${team.owner?.id}`;
	const [text, setText, clear] = useDraft(place);
	const { attachments, remove, open, pick, onPaste, dropProps, dragging } = useAttachments(place);
	const [sending, setSending] = useState(false);
	const work = useWorkSession(task);
	const review = task.status === 'review';
	const session = review ? (work?.working ? work.session : undefined) : team.owner?.session;
	const draftKey = task.issueKey + ':' + session?.id;
	const draft = useMediaDraft(draftKey);
	if (!session || session.hidden) {
		return null;
	}
	const send = async () => {
		const value = [review && draft?.message, text.trim()].filter(Boolean).join('\n');
		if (sending) {
			return;
		}
		if (!value) {
			if (attachments.length) {
				toast('첨부와 함께 피드백을 적으세요', 'error');
			}
			return;
		}
		setSending(true);
		const message = review ? value : `[${task.issueKey}] 피드백: ${value}`;
		const files = [...attachments, ...pickedFiles(session.id, message)];
		const ok = await attempt(hub.sendBetweenSessions(undefined, session.id, withPicks(session.id, message), review ? task.issueKey : undefined, [...(review && draft ? [draft.file] : []), ...files]).then(() => true), '보내지 못했습니다');
		setSending(false);
		if (ok) {
			clear();
			dropAttachments(files);
			if (review && draft) clearMediaDraft(draftKey);
			toast(`${session.name}에게 피드백을 보냈습니다`, 'ok');
		}
	};
	return (
		<div {...(sending ? {} : dropProps)} className={cx('rounded-xl border bg-sunken p-1 focus-within:border-accent', dragging ? 'border-accent' : 'border-line')}>
			<AttachmentStrip attachments={attachments} onOpen={open} onRemove={attachment => { if (!sending) { remove(attachment); } }} className="px-2 pb-1 pt-2" />
			<div className="flex items-end gap-1">
			<AttachButton onPick={() => { if (!sending) { pick(); } }} />
			{review && draft && <button type="button" className="max-w-[35%] text-left" title="화면 피드백 첨부 제거" onClick={() => clearMediaDraft(draftKey)}>
				<img className="h-14 rounded" alt="화면 피드백" src={'data:' + draft.file.mimeType + ';base64,' + draft.file.data} />
				<span className="block max-h-24 overflow-auto whitespace-pre-wrap break-all text-xs">{draft.message}</span>× 제거
			</button>}
			<span className="max-w-[35%] truncate px-1.5 py-1.5 text-[11px] font-medium text-accent" title={session.name}>받는 세션 · {session.name}</span>
			<textarea rows={1} value={text} readOnly={sending} onPaste={sending ? undefined : onPaste} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} placeholder={review ? '검토 피드백 입력' : '피드백 입력'} className="max-h-28 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-[12.5px] outline-none placeholder:text-faint" />
			<IconButton icon={Send} label="피드백 보내기" tone="accent" disabled={sending || (!text.trim() && !(review && draft))} onClick={() => void send()} />
			</div>
		</div>
	);
}

/** 관리창이 받아 두는 보고는 최근 것뿐이라, 거기서 못 찾은 옛 보고는 앙상블이 남긴 보고(최대 300개)에서 한 번 더 찾는다. */
const REPORT_LOOKUP_LIMIT = 500;

/**
 * 끝난 일감의 보고서: 에이전트가 마지막에 남긴 보고(눌러서 전문, 딸린 보고서·이미지·영상 파일)를 보이고,
 * 앞선 보고는 접어 둔다. 보고가 오래되어 보고 흐름에서 밀려났으면 한 줄 요약과 대화 열기만 남는다.
 */
function TaskReports({ events }: { events: readonly ITaskEvent[] }) {
	const stored = useStore(state => state.reports);
	const [older, setOlder] = useState<readonly ISessionReport[] | undefined>();
	const [showOlder, setShowOlder] = useState(false);
	const items = useMemo(() => taskReports(events, older ? [...stored, ...older] : stored), [events, stored, older]);
	// 찾지 못한 보고가 새로 생길 때마다 한 번씩 받는다. 중간 말·도우미의 결과는 알리지 않는 기록(quiet)이라 관리창이 받아 둔 보고에 없다.
	const missing = items.filter(item => !item.report).map(item => item.event.id).join();
	useEffect(() => {
		if (missing) {
			let active = true;
			void hub.getReports(REPORT_LOOKUP_LIMIT, true).then(value => { if (active) { setOlder(value); } }, () => undefined);
			return () => { active = false; };
		}
		return undefined;
	}, [missing]);
	if (!items.length) {
		return null;
	}
	const [latest, ...rest] = items;
	return (
		<div>
			<div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold"><FileText size={13} className="text-ok" />보고서</div>
			<TaskReportEntry {...latest} />
			{rest.length > 0 && (
				<div className="mt-1.5">
					<button type="button" onClick={() => setShowOlder(!showOlder)} className="inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] text-faint hover:bg-sunken hover:text-fg">
						<ChevronDown size={12} className={cx('transition-transform', showOlder && 'rotate-180')} />{showOlder ? '앞선 보고 접기' : `앞선 보고 ${rest.length}개`}
					</button>
					{showOlder && <div className="mt-1.5 space-y-2">{rest.map(item => <TaskReportEntry key={item.event.id} {...item} />)}</div>}
				</div>
			)}
		</div>
	);
}

/** 진행 중인 일감: 요청해서 받은 마지막 진행 보고. */
function ProgressReport({ issueKey }: { issueKey: string }) {
	const report = useStore(state => state.reports.find(item => item.kind === 'progress' && item.issueKey === issueKey));
	if (!report) {
		return null;
	}
	return (
		<div>
			<div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold"><ClipboardList size={13} className="text-accent" />요청한 진행 보고</div>
			<ReportItem report={report} />
		</div>
	);
}

function TaskReportEntry({ event, report }: { event: ITaskEvent; report: ISessionReport | undefined }) {
	const sessions = useStore(state => state.snapshot?.sessions);
	if (report) {
		return <ReportItem report={report} />;
	}
	const live = !!event.sessionId && !!sessions?.some(session => session.id === event.sessionId);
	return (
		<div className="rounded-xl border border-line bg-panel/50 px-3 py-2.5 text-[12.5px]">
			<div className="flex items-center gap-1.5 text-[11.5px]">
				<CheckCircle2 size={13} className="shrink-0 text-ok" />
				<span className="truncate font-semibold">{event.sessionName ?? '보고'}</span>
				<span className="flex-1" />
				<Tip label={formatClock(event.ts)}><span className="shrink-0 text-faint">{formatAgo(event.ts)}</span></Tip>
				{live && (
					<Tip label="대화 열기">
						<button type="button" onClick={() => openChat(event.sessionId!)} className="text-faint hover:text-fg" aria-label="대화 열기"><ArrowUpRight size={13} /></button>
					</Tip>
				)}
			</div>
			<div className="mt-1">{event.summary}</div>
			<div className="mt-1 text-[11px] text-faint">오래된 보고라 전문이 보고 흐름에 남아 있지 않습니다.{live ? ' 대화에서 볼 수 있습니다.' : ''}</div>
		</div>
	);
}

/** 멈춘 일감을 검토 단계까지 진행하라고 그 일감을 하던 세션에 시킨다 (맡길 세션은 엔진이 고른다). */
async function finishTask(task: ITask, toClaude = false): Promise<void> {
	const progress = task.progress !== undefined ? ` (지금 ${task.progress}%)` : '';
	const action = toClaude ? '클로드에게 남은 작업 요청' : '남은 작업 요청';
	const recipient = toClaude ? '클로드 세션' : '이 일감을 하던 세션';
	if (!await confirmAction(action, `${task.issueKey} ${task.title || ''} 일감${progress}의 남은 작업을 마치도록 ${recipient}에 보낼까요?\n리뷰·커밋·패치를 마치면 검토로 옮깁니다. 검토 후 직접 완료로 옮겨 주세요.`, '보내기')) {
		return;
	}
	const result = await attempt(hub.finishTask(task.issueKey, toClaude), '보내지 못했습니다');
	if (result) {
		toast(`${result.sessionName}에게 ${task.issueKey} 남은 작업을 요청했습니다`, 'ok');
	}
}

/** 잘못 만들어진 일감을 지운다. 그 일감을 든 세션은 일감에서 풀린다. */
async function deleteTask(task: ITask): Promise<void> {
	const holders = task.sessionIds.length ? `\n이 일감을 든 세션 ${task.sessionIds.length}개는 일감에서 풀립니다 (세션은 남습니다).` : '';
	if (!await confirmAction('일감 지우기', `${task.issueKey} ${task.title || ''} 일감을 지울까요?\n보드와 목록에서 사라지고 되돌릴 수 없습니다.${holders}`, '지우기', true)) {
		return;
	}
	if (await attempt(hub.deleteTask(task.issueKey).then(() => true), '일감을 지우지 못했습니다')) {
		navigate({ name: 'tasks' }, { replace: true });
		toast(`${task.issueKey} 일감을 지웠습니다`, 'ok');
	}
}

/** 현재 일반 세션 중 마지막 배정·인계 대상자를 우선해 담당으로 표시하고 피드백도 같은 곳으로 보낸다. */
function useTaskTeam(task: ITask, events?: readonly ITaskEvent[]) {
	const sessions = useStore(state => state.snapshot?.sessions);
	return useMemo(() => {
		const byId = new Map(sessions?.map(s => [s.id, s]));
		const helpers = new Map<string, string>();
		const names = new Map<string, string>();
		const assigned = new Map<string, number>();
		for (const event of events ?? []) {
			if (event.kind === 'assign' || event.kind === 'handoff') {
				const target = event.toSessionId ?? event.sessionId;
				if (target) assigned.set(target, event.ts);
			}
			if (event.sessionId && event.sessionName) names.set(event.sessionId, event.sessionName);
			if (event.kind === 'fork' && event.toSessionId) helpers.set(event.toSessionId, event.summary);
			if (event.kind === 'join' && event.fromSessionId && !helpers.has(event.fromSessionId)) helpers.set(event.fromSessionId, '');
		}
		const ids = new Set([...task.sessionIds, ...helpers.keys()]);
		for (const s of sessions ?? []) {
			if (s.issueKey === task.issueKey) ids.add(s.id);
		}
		const rows = [...ids].map(id => {
			const session = byId.get(id);
			const helper = helpers.has(id) || !!session?.helperOf || session?.origin === 'helper';
			const current = session?.issueKey === task.issueKey;
			const name = (current && session?.name) || names.get(id) || session?.name || helpers.get(id) || id.slice(0, 8);
			return { id, session, helper, current, name };
		});
		const candidates = rows.filter(row => !row.helper && row.current);
		const owner = candidates.sort((a, b) => Number(a.session!.hidden) - Number(b.session!.hidden)
			|| (assigned.get(b.id) ?? 0) - (assigned.get(a.id) ?? 0)
			|| b.session!.lastActivityAt - a.session!.lastActivityAt)[0];
		const rank = (row: typeof rows[number]) => row === owner ? 0 : row.current ? (row.helper ? 2 : 1) : 3;
		return { rows: rows.sort((a, b) => rank(a) - rank(b)), owner };
	}, [sessions, events, task]);
}

function TaskTeam({ team }: { team: ReturnType<typeof useTaskTeam> }) {
	return (
		<section aria-label="일감 참여 세션" className="overflow-hidden rounded-xl border border-line text-[12px]">
			{!team.owner && <div className="bg-sunken px-3 py-2 text-muted">현재 담당 세션 없음</div>}
			{team.rows.map(row => {
				const { session, id, name, current, helper } = row;
				const owner = row === team.owner;
				const role = owner ? '담당 세션' : helper ? '도우미' : current ? '참여 세션' : '이전 참여';
				const canOpen = session && !session.hidden;
				const status = !session ? '기록만 남음' : session.hidden ? '숨김' : !current ? '참여 종료' : session.pendingQuestions ? '답변 대기' : STATE_LABEL[session.state];
				return (
					<button key={id} type="button" disabled={!canOpen} onClick={() => openChat(id)}
						title={canOpen ? session.name + ' 대화 열기' : status}
						className={cx('flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left last:border-0 enabled:hover:bg-sunken', owner && 'bg-accent-soft')}>
						<span className={cx('w-14 shrink-0 text-[11px] font-semibold', owner ? 'text-accent' : 'text-muted')}>{role}</span>
						<span className="min-w-0 flex-1">
							<span className="block break-all font-medium">{name}</span>
							{session && <span className="block break-all text-[11px] text-muted">{!current && '현재 위치 · '}{session.name !== name && session.name + ' · '}{session.cwd}</span>}
						</span>
						<span className="shrink-0 text-[11px] text-muted">{status}</span>
						{canOpen && <ArrowUpRight size={14} className="shrink-0 text-accent" />}
					</button>
				);
			})}
		</section>
	);
}
function TaskDetail({ task }: { task: ITask }) {
	const [events, setEvents] = useState<ITaskEvent[] | undefined>();
	const showReports = task.status === 'review' || task.status === 'done';
	const tasksVersion = useStore(state => state.tasks);
	useEffect(() => {
		void hub.getTaskEvents(task.issueKey).then(setEvents, () => setEvents([]));
	}, [task.issueKey, tasksVersion]);
	const work = useMemo(() => events ? measureTaskWork(events, task.status) : undefined, [events, task.status]);
	const units = useMemo(() => new Map((work?.units ?? []).map(unit => [unit.headId, unit])), [work]);
	const team = useTaskTeam(task, events);
	const previous = team.rows.find(row => !row.helper && row.session)?.session;
	const { zoom, setZoom, stepZoom, releaseHeight, pageRef, wrapRef, graphRef } = useDetailZoom();
	// 흐름 그래프와 작업마다 걸린 시간은 접어 두고, 눌렀을 때만 펼친다.
	const [showFlow, setShowFlow] = useState(false);
	const canSearch = useModule('search');
	const canPush = useModule('task-push');
	const [wantSearch, setSearching] = useState(() => searchLeft(task.issueKey));
	const searching = canSearch && wantSearch;
	useFindKey(() => setSearching(true));
	return (
		<>
			<div className="drag flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
				<span className="font-mono text-[12px] text-muted">{task.issueKey}</span>
				<div className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{task.title}</div>
				{canSearch && <IconButton icon={Search} label={`대화 내용 검색 (${FIND_KEY})`} active={searching} onClick={() => setSearching(!searching)} />}
				<IconButton icon={X} label="닫기" onClick={() => navigate({ name: 'tasks' })} />
			</div>
			<div className="relative flex min-h-0 flex-1 flex-col">
			<div ref={pageRef} className={cx('min-h-0 flex-1 touch-pan-x touch-pan-y overflow-y-auto p-4 pb-20', searching && 'invisible')}>
			<div className="space-y-4">
				{task.purpose && <div className="rounded-xl bg-sunken px-3 py-2 text-[12.5px]"><div className="mb-0.5 text-[11px] font-medium text-faint">목적</div><Markdown text={task.purpose} /></div>}
				<div className="flex flex-wrap items-center gap-2">
					<select aria-label="일감 상태" value={task.status} onChange={event => moveTask(task, event.target.value as TaskStatus)} className="h-7 rounded-lg border border-line bg-sunken px-2 text-[12px] outline-none">
						{COLUMNS.map(column => <option disabled={column.status !== task.status && !canMoveTask(task.status, column.status)} key={column.status} value={column.status}>{column.label}</option>)}
					</select>
					{task.progress !== undefined && <Chip tone="accent">{task.progress}%</Chip>}
					<Chip><Clock size={11} />{task.status === 'done' ? '총' : '지금까지'} {formatDuration(task.workMs)}</Chip>
					<Chip><Users size={11} />에이전트 {task.agentCount}</Chip>
					<Tip label="에이전트마다 일한 시간을 더한 값"><span><Chip><Bot size={11} />합계 {formatDuration(task.agentMs)}</Chip></span></Tip>
					<span className="flex-1" />
					{isOpenTask(task.status) && <ReportButton id={task.issueKey} label={task.issueKey} />}
					{isOpenTask(task.status) && <HurryButton issueKey={task.issueKey} label={task.issueKey} />}
					{task.status === 'review' && <ApproveButton task={task} />}
					{canPush && !showReports && <IconButton icon={CheckCheck} tone="accent" label="이 일감을 하던 세션에 남은 작업 요청 · 마치면 검토로 이동" onClick={() => void finishTask(task)} />}
					{canPush && !showReports && <IconButton icon={ArrowRightLeft} label="클로드에게 남은 작업 요청 · 마치면 검토로 이동" onClick={() => void finishTask(task, true)} />}
					{(task.status !== 'review' || task.removedFromBoard) && <IconButton
						icon={task.removedFromBoard ? Undo2 : Archive}
						label={task.removedFromBoard ? '보드에 되돌리기' : '보드에서 빼기 (일감은 남김)'}
						onClick={() => void attempt(hub.removeTaskFromBoard(task.issueKey, !task.removedFromBoard))}
					/>}
					{task.status !== 'review' && <IconButton icon={Trash2} label="일감 지우기 (잘못 만들어진 일감)" tone="danger" onClick={() => void deleteTask(task)} />}
				</div>
				{showReports ? events && <TaskReports events={events} /> : <ProgressReport issueKey={task.issueKey} />}
				<TaskTeam team={team} />
				{task.status === 'review' ? <p className="text-[12px] text-muted">검토 피드백은 아래에서 보내세요. 새 일은 완료 후 맡길 수 있습니다.</p> : null}
				{task.status === 'done' ? (
					<div className="flex items-center gap-2 rounded-xl bg-sunken p-2">
						<IconButton icon={MessageSquareReply} label="새 세션에서 피드백 시작" tone="accent"
							onClick={() => openNewSession({ task, cwd: previous?.cwd })} />
						<span className="text-xs text-muted">새 세션에서 피드백 시작 · 원래 일감은 완료 상태로 유지</span>
					</div>
				) : <Feedback key={team.owner?.id} task={task} team={team} />}
				<div>
					<div className="flex min-h-7 items-center gap-2">
						<button type="button" aria-expanded={showFlow} onClick={() => { releaseHeight(); setShowFlow(!showFlow); }} className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[12px] font-semibold hover:bg-sunken">
							<ChevronDown size={13} className={cx('transition-transform', showFlow && 'rotate-180')} />{showFlow ? '흐름 그래프 접기' : '흐름 그래프 표시'}
						</button>
						<span className="flex-1" />
						{showFlow && (
							<div className="flex shrink-0 items-center">
								<IconButton icon={ZoomOut} label="그래프 축소 · Ctrl+휠 또는 두 손가락" onClick={() => stepZoom(-1)} />
								<button type="button" title="원래 크기" className="w-10 text-center text-[11px] tabular-nums text-muted hover:text-fg" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
								<IconButton icon={ZoomIn} label="그래프 확대 · Ctrl+휠 또는 두 손가락" onClick={() => stepZoom(1)} />
							</div>
						)}
					</div>
					{showFlow && <div className="mt-2">{events ? <FlowGraph task={task} events={events} units={units} zoom={zoom} wrapRef={wrapRef} graphRef={graphRef} /> : <div className="py-6 text-center text-[12px] text-faint">불러오는 중</div>}</div>}
				</div>
				{showFlow && work && work.units.length > 0 && (
					<div>
						<div className="mb-1.5 text-[12px] font-semibold">작업마다 걸린 시간</div>
						<div className="space-y-1">
							{work.units.map((unit, index) => (
								<div key={index} className="flex items-center gap-2 text-[12px]">
									<span className={cx('min-w-0 flex-1 truncate', unit.open && 'text-accent')}>{oneLine(events?.find(event => event.id === unit.headId)?.summary ?? unit.lane, 80)}</span>
									<Tip label="참여한 에이전트"><span className="inline-flex items-center gap-0.5 text-faint"><Users size={11} />{unit.agents.length}</span></Tip>
									<span className="w-20 text-right tabular-nums text-muted">{formatDuration(unit.endedAt - unit.startedAt)}</span>
								</div>
							))}
						</div>
					</div>
				)}
				{task.changes.length > 0 && (
					<div>
						<div className="mb-1.5 text-[12px] font-semibold">올린 변경</div>
						<div className="flex flex-wrap gap-1">{task.changes.map(change => <Chip key={change}><GitCommitHorizontal size={11} />{change}</Chip>)}</div>
					</div>
				)}
			</div>
			</div>
			{searching ? <TaskSearch issueKey={task.issueKey} onClose={() => setSearching(false)} /> : <ScrollEnds scroller={pageRef} />}
			</div>
		</>
	);
}

export function TasksView({ issueKey }: { issueKey: string | undefined }) {
	const panel = usePanelWidth('task');
	const tasks = useStore(state => state.tasks);
	const task = tasks.find(item => item.issueKey === issueKey);
	return (
		<div className="relative flex h-full min-w-0">
			<Board activeKey={issueKey} />
			{/*
			  자세히 칸은 하나만 둔다. 일감마다 칸을 새로 열고 닫으면(키가 바뀔 때) 닫히는 칸이 사라지는 동안 자리를 차지해
			  보드가 밀렸다가 돌아왔다. 다른 일감을 고르면 칸은 그대로 두고 안의 내용만 바꾼다.
			*/}
			<AnimatePresence>
				{task && (
					<motion.aside key="detail" initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }} transition={{ duration: 0.22, ease: EASE }} style={{ width: panel.width }} className="relative flex shrink-0 flex-col border-l border-line bg-panel">
						{panel.handle}
						<TaskDetail key={task.issueKey} task={task} />
					</motion.aside>
				)}
			</AnimatePresence>
		</div>
	);
}
