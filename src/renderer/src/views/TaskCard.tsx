// 관리창의 일감 카드: 일이 잘 되고 있는지(진행률·지금 하는 일·마지막 활동)를 먼저 보이고, 그 일감을 하는 세션들을 담당부터 늘어놓는다.
// 카드와 세션 순서의 규칙은 @core/taskBoard 에 있다.

import {
	AlarmClock, ArrowUpRight, Check, CheckCircle2, ChevronDown, Circle, ClipboardList, Clock, CornerDownRight, FolderOpen, GitCommitHorizontal, Hourglass, KanbanSquare, Loader2, MessageCircle, MessageCircleQuestion,
	MessagesSquare, MoreHorizontal, OctagonAlert, Send, Zap,
} from 'lucide-react';
import { memo, useRef, useState } from 'react';
import { describeWork, type IWorkStep } from '@core/sessionWork';
import { canInstruct, type ITaskBoardCard, type ITaskBoardSession, type TaskBoardRole } from '@core/taskBoard';
import { ApproveButton, approveTask } from '../components/ApproveTask';
import { closedFloating, ContextMenu, Menu, Tip } from '../components/Floating';
import { HurryButton, hurryTask, isOpenTask, ReportButton, TASK_STATUS } from '../components/TaskActions';
import { Bar, Chip, IconButton, KindGlyph, Ring, StateDot } from '../components/ui';
import { native } from '../lib/engine';
import { cx, folderLabel, formatAgo, formatClock, formatDuration } from '../lib/format';
import { useNow, useSession } from '../lib/hooks';
import { navigate, openChat } from '../lib/nav';
import { moduleOn } from '../lib/modules';
import { requestReport } from '../lib/reportRequests';
import { getState } from '../lib/store';
import { foldSessions } from '../lib/taskCardRows';
import { sessionMenu } from './SessionMenu';

const ROLE_LABEL: Record<TaskBoardRole, string> = { main: '담당', helper: '도우미', member: '함께', reviewer: '리뷰어' };

/** 이 카드에 글을 보낼 수 없는 까닭 (canInstruct 가 아닌 카드). */
export function cannotInstruct(card: ITaskBoardCard): string {
	return card.mainId ? '담당 세션이 이 일감을 들고 있지 않아 피드백을 받을 수 없습니다' : '지시를 받을 담당 세션이 없습니다';
}

/** 카드를 부르는 짧은 이름: 일감 키, 준비 중 카드는 이름. */
export function cardLabel(card: ITaskBoardCard): string {
	return card.issueKey ?? card.title;
}

/**
 * 누른 자리에 다른 화면이 온다. 두 번 누르면 둘째 누름이 그 화면의 다른 세션이나 질문의 선택지에 닿으므로 버린다.
 * 새로 시작한 누름이 오면 그만둔다.
 */
function dropSecondClick(): void {
	const onClick = (event: MouseEvent) => {
		if (event.detail > 1) {
			event.preventDefault();
			event.stopPropagation();
		} else {
			window.removeEventListener('click', onClick, true);
			window.removeEventListener('dblclick', onClick, true);
		}
	};
	window.addEventListener('click', onClick, true);
	window.addEventListener('dblclick', onClick, true);
}

function openDetail(card: ITaskBoardCard): void {
	if (card.issueKey) {
		dropSecondClick();
		navigate({ name: 'tasks', issueKey: card.issueKey });
	}
}

function openCard(card: ITaskBoardCard): void {
	if (card.mainId) {
		dropSecondClick();
		openChat(card.mainId);
	} else {
		openDetail(card);
	}
}

/** 카드의 자리(높이)를 재는 값(px): 세션 줄 하나, 단계 줄 하나, 접힌 세션을 여는 단추, 세션 목록을 뺀 나머지. */
const LINE_HEIGHT = 44;
const STEP_HEIGHT = 20;
const FOLD_HEIGHT = 24;
const FRAME_HEIGHT = 150;
/** 제목과 담당이 하는 일이 두 줄이 되면 더 차지하는 높이(px). */
const TITLE_WRAP = 20;
const DOING_WRAP = 18;
/** 자리가 좁아도 보이는 세션 줄 수. */
const MIN_LINES = 4;
/** 한 세션에 보이는 단계 수. */
const MAX_STEPS = 8;

const ruler = document.createElement('canvas').getContext('2d')!;
const textWidths = new Map<string, number>();

/** 글이 width(px) 한 줄에 다 들어가지 않는지. font 는 굵기와 크기다. */
function wraps(text: string, font: string, width: number): boolean {
	const key = `${font} ${text}`;
	let needed = textWidths.get(key);
	if (needed === undefined) {
		if (textWidths.size > 1000) {
			textWidths.clear();
		}
		ruler.font = `${font} ${getComputedStyle(document.body).fontFamily}`;
		needed = ruler.measureText(text).width;
		textWidths.set(key, needed);
	}
	return needed > width;
}

/** 세션 줄에 보일 하는 일. 받은 지시가 곧 카드의 이름이면(준비 중) 되풀이하지 않는다. */
function doingText(item: ITaskBoardSession, title: string): string {
	return item.doing && item.doing !== title ? item.doing : item.state === 'busy' ? '일하는 중' : '';
}

/** 세션 줄을 뺀 카드의 높이(px). 제목과 담당이 하는 일은 카드 너비에 따라 두 줄이 된다. */
function frameHeight(card: ITaskBoardCard, width: number): number {
	const main = card.sessions.find(item => item.role === 'main');
	return FRAME_HEIGHT + (card.queuedHelpers.length ? LINE_HEIGHT : 0)
		+ (wraps(card.title, '600 14px', width - 26) ? TITLE_WRAP : 0)
		+ (main && wraps(doingText(main, card.title), '13px', width - 60) ? DOING_WRAP : 0);
}

/** 너비가 width 인 카드가 적어도 차지하는 높이(px). 격자가 이 값으로 줄 높이를 정한다. 하나만 접는 일은 없으므로 한 줄 많은 것까지는 다 보인다. */
export function taskCardHeight(card: ITaskBoardCard, width: number): number {
	const count = card.sessions.length;
	return frameHeight(card, width) + (count > MIN_LINES + 1 ? MIN_LINES * LINE_HEIGHT + FOLD_HEIGHT : count * LINE_HEIGHT);
}

function StepIcon({ status }: { status: IWorkStep['status'] }) {
	if (status === 'done') {
		return <CheckCircle2 size={12} className="shrink-0 text-ok" />;
	}
	if (status === 'active') {
		return <Loader2 size={12} className="shrink-0 animate-spin text-accent" />;
	}
	return <Circle size={12} className="shrink-0 text-faint" />;
}

/** 자리가 남는 카드에서 보이는 단계 목록과, 일하며 마지막으로 한 말. */
function SessionSteps({ sessionId, count, busy }: { sessionId: string; count: number; busy: boolean }) {
	const session = useSession(sessionId);
	const work = describeWork(session?.work);
	// 하는 중인 단계가 보이게 앞의 끝난 단계부터 감춘다.
	const current = work.steps.findIndex(step => step.status !== 'done');
	const from = Math.max(0, Math.min(current < 0 ? work.steps.length : Math.max(0, current - 1), work.steps.length - count));
	return (
		<div className="mt-1 space-y-0.5">
			{work.steps.slice(from, from + count).map((step, index) => (
				<div key={`${from + index}-${step.text}`} className={cx('flex items-center gap-1.5 text-[11.5px]', step.status === 'done' ? 'text-faint' : step.status === 'active' ? 'text-fg' : 'text-muted')}>
					<StepIcon status={step.status} /><span className="truncate">{step.text}</span>
				</div>
			))}
			{busy && work.note && <div className="flex items-center gap-1.5 text-[11.5px] text-faint"><MessageCircle size={12} className="shrink-0" /><span className="truncate">{work.note}</span></div>}
		</div>
	);
}

/** 세션이 지금 어떤지 한마디: 답 기다림, 한도로 멈춤(다시 하는 때), 멈춤, 오류, 이번 차례에 일한 시간, 쉬는 중. */
function SessionStatus({ item, now }: { item: ITaskBoardSession; now: number }) {
	const error = useSession(item.state === 'error' ? item.id : undefined)?.errorMessage;
	const base = 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px]';
	if (item.questions > 0) {
		return <span className={cx(base, 'font-semibold text-warn')}><MessageCircleQuestion size={12} />답 기다림{item.questions > 1 && ` ${item.questions}`}</span>;
	}
	// 다시 일하는 중이거나 검토·질문을 기다리면 한도로 멈춘 것이 아니다 (limitResumeAt 은 남아 있다).
	if (item.limitResumeAt && item.stalled) {
		return (
			<Tip label={`사용 한도에 걸려 멈춤 · ${formatClock(item.limitResumeAt)}쯤 한도가 풀리면 하던 일을 알아서 이어서 합니다`}>
				<span className={cx(base, 'font-medium text-warn')}><Hourglass size={11} />{formatClock(item.limitResumeAt)} 이어 함</span>
			</Tip>
		);
	}
	if (item.stalled) {
		return <Tip label="끝나지 않은 일을 든 채 멈춤 · 위의 ‘확인할 것’에서 이어서 하게 합니다"><span className={cx(base, 'font-medium text-warn')}><AlarmClock size={11} />멈춤</span></Tip>;
	}
	if (item.state === 'error') {
		return <Tip label={error || '오류로 멈춤'}><span className={cx(base, 'font-medium text-bad')}><OctagonAlert size={11} />오류</span></Tip>;
	}
	if (item.throttled) {
		return <Tip label="PC 리소스가 한도에 가까워 순서를 기다림 · 앞선 일이 끝나거나 리소스가 내려가면 시작합니다"><span className={cx(base, 'font-medium text-warn')}><Hourglass size={11} />리소스 대기</span></Tip>;
	}
	if (item.state === 'busy') {
		return <Tip label="이번 차례에 일한 시간"><span className={cx(base, 'tabular-nums text-accent')}>{item.turnStartedAt ? formatDuration(Math.max(0, now - item.turnStartedAt)) : '일하는 중'}</span></Tip>;
	}
	return <Tip label={`마지막 활동 ${formatAgo(item.lastActivityAt, now)}`}><span className={cx(base, 'text-faint')}>쉬는 중</span></Tip>;
}

function SessionLine({ item, title, now, steps }: { item: ITaskBoardSession; title: string; now: number; steps: number }) {
	const main = item.role === 'main';
	const busy = item.state === 'busy';
	// 담당의 이름은 일감과 같다. 사용자가 따로 지은 이름일 때만 보인다.
	const name = main && item.name === title ? undefined : item.name;
	const doing = doingText(item, title);
	return (
		<ContextMenu items={() => { const session = getState().snapshot?.sessions.find(value => value.id === item.id); return session ? sessionMenu(session) : []; }}>
			<button
				type="button"
				// ‘더 보기’를 두 번 누르면 둘째 누름이 그 자리에 온 세션 줄에 닿는다.
				onClick={event => { if (event.detail < 2) { dropSecondClick(); openChat(item.id); } }}
				aria-label={`${ROLE_LABEL[item.role]} ${item.name} 대화 열기`}
				style={{ paddingLeft: 6 + Math.min(item.depth, 3) * 14 }}
				className={cx('flex w-full min-w-0 items-start gap-1.5 rounded-lg py-1 pr-1.5 text-left transition-colors hover:bg-sunken', item.questions > 0 && 'bg-warn-soft')}
			>
				{item.depth > 0 && <CornerDownRight size={12} className="-ml-1 mt-[3px] shrink-0 text-faint" />}
				<span className="mt-[3px] flex shrink-0 items-center gap-1.5"><StateDot state={item.state} questions={item.questions} /><KindGlyph kind={item.kind} size={12} /></span>
				<span className="min-w-0 flex-1">
					<span className="flex items-center gap-1.5">
						<span className={cx('shrink-0 text-[11px] font-semibold', main || item.role === 'reviewer' ? 'text-accent' : 'text-muted')}>{ROLE_LABEL[item.role]}</span>
						<span className="min-w-0 flex-1 truncate text-[12px] font-medium">{name}</span>
						{item.steps > 0 && (
							<Tip label={`단계 ${item.steps}개 중 ${item.stepsDone}개 끝냄`}>
								<span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted"><Ring size={11} stroke={2} percent={item.stepsDone / item.steps * 100} color={item.stepsDone === item.steps ? 'var(--c-ok)' : 'var(--c-accent)'} />{item.stepsDone}/{item.steps}</span>
							</Tip>
						)}
						<SessionStatus item={item} now={now} />
					</span>
					{doing && <span className={cx(main ? 'line-clamp-2 text-[13px] leading-snug' : 'block truncate text-[12px]', busy ? 'text-fg' : 'text-muted')}>{doing}</span>}
					{steps > 0 && <SessionSteps sessionId={item.id} count={steps} busy={busy} />}
				</span>
			</button>
		</ContextMenu>
	);
}

/** 카드 머리의 상태 꼬리표. 진행 중인 일감은 지금 움직이는지까지 보인다. */
function StatusChip({ card }: { card: ITaskBoardCard }) {
	const status = TASK_STATUS[card.status];
	if (card.questions > 0) {
		return <Chip tone="warn"><MessageCircleQuestion size={11} />답 기다림 {card.questions}</Chip>;
	}
	if (card.stalled) {
		return <Chip tone="warn"><AlarmClock size={11} />멈춤</Chip>;
	}
	if (card.working > 0) {
		return <Chip tone="accent"><Loader2 size={11} className="animate-spin" />{status.label}{card.working > 1 && <span className="font-normal">· {card.working}명</span>}</Chip>;
	}
	return <Chip tone={card.status === 'review' ? 'accent' : 'plain'}><status.icon size={11} />{status.label}{card.status === 'doing' && <span className="font-normal">· 쉬는 중</span>}</Chip>;
}

interface ITaskCardProps {
	readonly card: ITaskBoardCard;
	/** 카드의 너비와, 이 카드가 놓인 줄의 높이. 남는 자리만큼 세션과 단계를 더 보인다. */
	readonly width: number;
	readonly height: number;
	readonly selected: boolean;
	/** 여러 카드를 고르는 중. 카드의 빈 곳을 눌러도 골라진다. */
	readonly selecting: boolean;
	/** 지시를 보내는 기능(알아서 맡기기·여러 세션에 지시)이 하나라도 켜져 있다. */
	readonly instructing: boolean;
	readonly onToggle: (card: ITaskBoardCard) => void;
	/** 이 일감에 지시하거나 피드백을 쓰려고 고르고 입력 칸으로 간다. */
	readonly onInstruct: (card: ITaskBoardCard) => void;
}

const INTERACTIVE = 'button, a, textarea, input, [role="button"], [role="menuitem"]';

/** 카드의 빈 곳에 난 것인지. 카드가 띄운 메뉴에 난 것은 뺀다(포털이어도 React 사건은 카드를 지난다). */
function onBlank(event: React.SyntheticEvent): boolean {
	return event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest(INTERACTIVE);
}

// 카드는 상태가 바뀔 때마다 새로 만들어지므로, 내용이 같으면 다시 그리지 않는다.
const same = (a: ITaskCardProps, b: ITaskCardProps) => a.height === b.height && frameHeight(a.card, a.width) === frameHeight(b.card, b.width) && a.selected === b.selected && a.selecting === b.selecting && a.instructing === b.instructing && a.onToggle === b.onToggle && a.onInstruct === b.onInstruct
	&& (a.card === b.card || JSON.stringify(a.card) === JSON.stringify(b.card));

export const TaskCard = memo(function TaskCard({ card, width, height, selected, selecting, instructing, onToggle, onInstruct }: ITaskCardProps) {
	const [open, setOpen] = useState(false);
	/** 지금 누름이 빈 곳에서 시작했다. 단추를 누른 채 벗어나거나 메뉴를 닫으려고 누른 것으로는 카드를 열거나 고르지 않는다. */
	const pressed = useRef(false);
	const now = useNow(card.working ? 1000 : 30_000);
	const label = cardLabel(card);
	const active = isOpenTask(card.status);
	const instructable = instructing && canInstruct(card);
	const review = card.status === 'review';
	/** 보고 요청에 쓰는 ID: 일감 키, 준비 중이면 담당 세션. */
	const reportId = card.issueKey ?? card.mainId;

	const room = Math.max(0, height - frameHeight(card, width));
	const count = card.sessions.length;
	// 다 들어가지 않으면 여는 단추의 자리를 빼고 들어가는 만큼. 접을 것이 하나뿐이면 다 보이므로(foldSessions) 그때는 한 줄 더 접는다.
	const fit = Math.floor((room - FOLD_HEIGHT) / LINE_HEIGHT);
	const { shown, hidden } = foldSessions(card.sessions, open || count * LINE_HEIGHT <= room ? Infinity : Math.max(MIN_LINES, count === fit + 1 ? fit - 1 : fit));
	let spare = Math.floor((room - shown.length * LINE_HEIGHT - (hidden.length ? FOLD_HEIGHT : 0)) / STEP_HEIGHT);
	const stepLines = new Map<string, number>();
	for (const item of shown) {
		// 일하는 세션은 단계 아래에 마지막 말이 한 줄 더 붙는다.
		const note = item.state === 'busy' ? 1 : 0;
		const lines = Math.min(item.steps, MAX_STEPS, spare - note);
		if (lines >= 2 && (item.state === 'busy' || item.role === 'main')) {
			stepLines.set(item.id, lines);
			spare -= lines + note;
		}
	}
	const hiddenBusy = hidden.filter(item => item.state === 'busy').length;

	const menu = () => [
		...(card.issueKey ? [{ icon: KanbanSquare, label: '일감 상세 열기', onSelect: () => openDetail(card) }] : []),
		{ icon: MessagesSquare, label: '담당 대화 열기', onSelect: () => openChat(card.mainId!), disabled: !card.mainId },
		...(instructable ? [{ icon: Send, label: review ? '검토 피드백 보내기' : '이 일감에 지시하기', onSelect: () => onInstruct(card) }] : []),
		'divider' as const,
		...(active && reportId ? [
			...(moduleOn('progress-report') ? [{ icon: ClipboardList, label: '진행 상황 보고 요청', onSelect: () => void requestReport(reportId, label) }] : []),
			...(moduleOn('task-push') ? [{ icon: Zap, label: '빨리 진행 (도우미에게 나눠 맡김)', onSelect: () => void hurryTask({ issueKey: card.issueKey, sessionId: card.mainId }, label) }] : []),
		] : []),
		...(card.status === 'review' && card.issueKey ? [{ icon: CheckCircle2, label: '검토 완료 · 완료로 보내기', onSelect: () => void approveTask({ issueKey: card.issueKey!, title: card.title }) }] : []),
		{ icon: FolderOpen, label: '작업 폴더 열기', onSelect: () => void native?.openPath(card.folder!), disabled: !card.folder },
	];

	return (
		<ContextMenu items={menu}>
			<div
				data-task-card={card.id}
				// 제목과 세션 줄이 카드의 절반이라, 그 위에서도 Ctrl+클릭은 고르기다. 카드가 띄운 메뉴에 난 것은 뺀다(포털이어도 React 사건은 카드를 지난다).
				onClickCapture={event => {
					if (instructing && (event.ctrlKey || event.metaKey) && event.currentTarget.contains(event.target as Node)) {
						event.preventDefault();
						event.stopPropagation();
						onToggle(card);
					}
				}}
				onPointerDownCapture={event => { pressed.current = onBlank(event) && !closedFloating(event.nativeEvent); }}
				onClick={event => {
					if (!pressed.current || !onBlank(event)) {
						return;
					}
					if (selecting) {
						onToggle(card);
					} else if (event.detail < 2) {
						openCard(card);
					}
				}}
				className={cx(
					'lift group relative flex w-full min-w-0 flex-col rounded-2xl border bg-panel p-3',
					card.working > 0 && !card.questions && 'busy-ring',
					selected ? 'border-accent shadow-[0_0_0_3px_var(--c-accent-soft)]' : card.questions > 0 ? 'border-warn shadow-[0_0_0_3px_var(--c-warn-soft)]' : card.stalled ? 'border-warn/60' : 'border-line hover:border-line-strong',
				)}
			>
				<div className="flex items-center gap-1.5">
					{instructing && <Tip label={selected ? '고르기 풀기' : !instructable ? cannotInstruct(card) : review ? '체크하고 아래 칸에 검토 피드백 쓰기 (Ctrl+클릭)' : '여러 일감의 담당에게 한꺼번에 지시하려면 고르기 (Ctrl+클릭)'}>
						<button
							type="button"
							aria-label={`${label} 고르기`}
							aria-pressed={selected}
							disabled={!instructable && !selected}
							onClick={() => onToggle(card)}
							// 네모가 작아 살짝 빗맞으면 카드가 열린다. 보이는 크기는 두고 눌리는 자리만 넓힌다.
							className={cx('relative flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-all before:absolute before:-inset-1.5', selected ? 'border-accent bg-accent text-white' : 'border-line-strong hover:border-accent disabled:opacity-30')}
						>
							{selected && <Check size={11} strokeWidth={3} />}
						</button>
					</Tip>}
					<StatusChip card={card} />
					<span className="flex-1" />
					<Tip label={`마지막 활동 ${formatClock(card.updatedAt)}`}><span className="shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-muted">{formatAgo(card.updatedAt, now)}</span></Tip>
					<Menu items={menu}>
						<button type="button" className="flex h-6 w-6 items-center justify-center rounded-md text-muted opacity-70 transition-opacity hover:bg-sunken hover:text-fg focus-visible:opacity-100 group-hover:opacity-100" aria-label={`${label} 더 보기`}>
							<MoreHorizontal size={15} />
						</button>
					</Menu>
				</div>

				<button type="button" title={card.title} onClick={() => openCard(card)} className="mt-1.5 line-clamp-2 self-start text-left text-[14px] font-semibold leading-snug [overflow-wrap:anywhere] hover:text-accent">{card.title}</button>

				{card.progress !== undefined && (
					<div className="mt-1.5 flex items-center gap-2 text-[12px] font-medium">
						<Bar percent={card.progress} className="h-1.5 flex-1" color={card.progress >= 100 ? 'var(--c-ok)' : undefined} />
						<span className="tabular-nums">{card.progress}%</span>
					</div>
				)}

				{(card.sessions.length > 0 || card.queuedHelpers.length > 0) ? (
					<div className={cx('-mx-1.5 mt-2 border-t border-line pt-1.5', open && 'overflow-y-auto')} style={open ? { maxHeight: Math.max(384, room) } : undefined}>
						{shown.map(item => <SessionLine key={item.id} item={item} title={card.title} now={now} steps={stepLines.get(item.id) ?? 0} />)}
						{(hidden.length > 0 || open) && (
							<button type="button" onClick={() => setOpen(!open)} className="ml-1 mt-0.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted hover:bg-sunken hover:text-fg">
								<ChevronDown size={12} className={cx('transition-transform', open && 'rotate-180')} />{open ? '세션 접기' : `세션 ${hidden.length}개 더 보기${hiddenBusy ? ` · ${hiddenBusy}개 일하는 중` : ''}`}
							</button>
						)}
						{card.queuedHelpers.length > 0 && (
							<Tip label={<span className="whitespace-pre-line">{`PC 자원이 나는 대로 시작합니다\n${card.queuedHelpers.map(name => `· ${name}`).join('\n')}`}</span>}>
								<div className="mx-1.5 mt-1 flex items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-2 py-1 text-[11.5px] text-muted">
									<Hourglass size={12} className="shrink-0" />
									<span className="shrink-0">자리 나기를 기다리는 도우미 {card.queuedHelpers.length}</span>
									<span className="min-w-0 truncate text-faint">{card.queuedHelpers.join(', ')}</span>
								</div>
							</Tip>
						)}
					</div>
				) : <div className="mt-2 border-t border-line pt-2 text-[12px] text-faint">지금 이 일감을 맡은 세션이 없습니다</div>}

				<div className="mt-auto flex items-center gap-2 pt-2 text-[11px] text-faint">
					<div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
						{card.issueKey && <span className="shrink-0 font-mono font-medium">{card.issueKey}</span>}
						{!!card.workMs && <Tip label="지금까지 일한 시간"><span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums"><Clock size={11} />{formatDuration(card.workMs)}</span></Tip>}
						{card.changes > 0 && <Tip label="올린 변경"><span className="inline-flex shrink-0 items-center gap-1 tabular-nums"><GitCommitHorizontal size={12} />{card.changes}</span></Tip>}
						{card.folder && <Tip label={card.folder}><span className="inline-flex min-w-0 items-center gap-1"><FolderOpen size={11} className="shrink-0" /><span className="truncate">{folderLabel(card.folder, card.mainId)}</span></span></Tip>}
					</div>
					<div className="flex shrink-0 items-center gap-0.5">
						{active && reportId && <ReportButton id={reportId} label={label} size="xs" />}
						{active && reportId && <HurryButton issueKey={card.issueKey} sessionId={card.mainId} label={label} size="xs" />}
						{card.status === 'review' && card.issueKey && <ApproveButton task={{ issueKey: card.issueKey, title: card.title }} size="xs" />}
						{card.issueKey && <IconButton icon={ArrowUpRight} size="xs" label="일감 상세 열기" onClick={() => openDetail(card)} />}
					</div>
				</div>
			</div>
		</ContextMenu>
	);
}, same);
