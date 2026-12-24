// 관리창 맨 위의 ‘확인할 것’: 답할 질문·권한 요청과, 멈추거나 끝내지 못한 일감. 여기서 바로 답하고 이어서 하게 한다.
// 확인할 것이 없으면 아무것도 그리지 않는다.

import { AnimatePresence, motion } from 'motion/react';
import { AlarmClock, ArrowUpRight, BellRing, Check, Hourglass, OctagonAlert, Play } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ISessionHubSession, ISessionReport, ITask } from '@core/sessionHub';
import type { ITaskBoardCard, ITaskBoardSession } from '@core/taskBoard';
import { confirmAction } from '../components/Prompt';
import { resumeStalled } from '../components/StatusBar';
import { EASE, IconButton } from '../components/ui';
import { cx, formatAgo, formatClock, oneLine } from '../lib/format';
import { useSessions } from '../lib/hooks';
import { navigate, openChat } from '../lib/nav';
import { useStore } from '../lib/store';
import { isWideQuestion, QuestionCard } from './Question';

/** 문제 하나: 멈춘 일감이나, 마지막 보고가 실패인 일감·세션. */
interface IProblem {
	readonly id: string;
	readonly issueKey?: string;
	readonly title: string;
	readonly text: string;
	readonly icon: typeof AlarmClock;
	readonly bad: boolean;
	/** 문제가 난 세션. 대화를 열어 볼 곳이다. */
	readonly sessionId?: string;
	/** 이어서 하기로 깨울 수 있다. */
	readonly stalled: boolean;
	/** 실패 보고. 확인했다고 표시하면 다시 보이지 않는다. */
	readonly report?: ISessionReport;
}

/** 사용자가 직접 멈춘 차례의 보고 글. 지금은 알리지 않는 기록이지만, 예전에 남은 보고에는 그 표시가 없어 글로 가린다. */
const INTERRUPTED = '중단했습니다.';
/** 일감이 없는 세션의 실패는 이만큼 지나면 보이지 않는다. 일감 카드가 있으면 고칠 때까지 남는다. */
const LOOSE_FAILURE_MS = 24 * 60 * 60 * 1000;

const DISMISSED_KEY = 'ensemble.center.checkedFailures';

function readDismissed(): readonly string[] {
	try {
		const value = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
		return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

/** 보고 글(마크다운)을 한 줄 글로. */
function plain(text: string): string {
	return oneLine(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|>|[-*])\s+/gm, '').replace(/\*\*|`/g, ''), 160);
}

/**
 * 아직 풀리지 않은 실패인지. 그 뒤 같은 세션이 같은 일감에서 다른 차례를 마쳤으면 지난 일이다 (그 차례의 보고는 알리지 않는 기록일 수 있어 보고 목록에는 없다).
 * 그 세션이 지워졌거나 다른 일감으로 옮겼으면 일감의 마지막 사건으로 본다 (끝나지 못한 차례는 앙상블이 남긴 보고 사건으로 닫힌다).
 */
function isOpenFailure(report: ISessionReport, session: ISessionHubSession | undefined, task?: ITask): boolean {
	const work = session?.work;
	const moved = !!report.issueKey && session?.issueKey !== report.issueKey;
	const last = task?.lastEvent;
	return report.kind === 'failed' && report.text !== INTERRUPTED
		&& (moved ? last?.kind !== 'report' || last.actor === 'system' : !work?.reportId || work.reportId === report.id || (work.reportAt ?? 0) <= report.ts);
}

/** 멈춘 세션이 무엇 때문에 멈췄는지 한 줄. 담당이 아니면 누구인지 함께. */
function stopText(session: Pick<ITaskBoardSession, 'role' | 'name' | 'state' | 'limitResumeAt'>, message: string | undefined): string {
	const who = session.role === 'main' ? '' : `${session.name}: `;
	if (session.limitResumeAt) {
		return `${who}사용 한도에 걸려 멈춤 · ${formatClock(session.limitResumeAt)}쯤 한도가 풀리면 알아서 이어 함`;
	}
	return `${who}${session.state === 'error' ? `오류로 멈춤${message ? ` · ${oneLine(message, 160)}` : ''}` : '하던 일을 끝내지 못하고 멈춤'}`;
}

/** 멈춘 세션의 그림과 색. */
function stopLook(session: Pick<ITaskBoardSession, 'state' | 'limitResumeAt'>): Pick<IProblem, 'icon' | 'bad'> {
	return { icon: session.limitResumeAt ? Hourglass : session.state === 'error' ? OctagonAlert : AlarmClock, bad: session.state === 'error' && !session.limitResumeAt };
}

function findProblems(cards: readonly ITaskBoardCard[], sessions: readonly ISessionHubSession[], tasks: readonly ITask[], reports: readonly ISessionReport[], dismissed: readonly string[]): IProblem[] {
	const byId = new Map(sessions.map(session => [session.id, session]));
	const problems: IProblem[] = [];
	const covered = new Set<string>();
	const known = new Map(tasks.map(task => [task.issueKey, task]));
	/** 일감·세션마다 마지막 보고. 새것부터 오므로 처음 만난 것이 마지막이다. */
	const latest = new Map<string, ISessionReport>();
	for (const report of reports) {
		const owner = report.issueKey ?? (report.sessionId && byId.get(report.sessionId)?.issueKey) ?? report.sessionId;
		if (owner && !report.quiet && (report.kind === 'done' || report.kind === 'failed' || report.kind === 'progress') && !latest.has(owner)) {
			latest.set(owner, report);
		}
	}
	for (const card of cards) {
		const owner = card.issueKey ?? card.mainId ?? card.id;
		// 한도에 걸렸던 세션도 다시 일하는 중이거나 검토·질문을 기다리면 멈춘 것이 아니다 (limitResumeAt 은 남아 있다).
		const stopped = card.sessions.filter(session => session.stalled || session.state === 'error');
		const report = latest.get(owner);
		const failure = report && isOpenFailure(report, byId.get(report.sessionId ?? ''), known.get(owner)) ? report : undefined;
		covered.add(owner);
		if (stopped.length) {
			// 한도는 풀리면 알아서 이어 하니, 손봐야 할 세션이 함께 멈췄으면 그 세션을 보인다.
			const first = stopped.find(session => session.stalled && !session.limitResumeAt) ?? stopped.find(session => session.stalled) ?? stopped[0];
			const session = byId.get(first.id);
			const reason = failure?.sessionId === first.id ? failure.text : session?.work?.reportOk === false ? session.work.report : undefined;
			const why = reason && !first.limitResumeAt && first.state !== 'error' ? ` · ${plain(reason)}` : '';
			problems.push({
				id: card.id, issueKey: card.issueKey, title: card.title, sessionId: first.id, stalled: stopped.some(item => item.stalled),
				text: `${stopText(first, session?.errorMessage)}${why}${stopped.length > 1 ? ` (멈춘 세션 ${stopped.length}개)` : ''}`, ...stopLook(first),
			});
		} else if (failure && !card.working && !card.questions && card.status !== 'review' && !dismissed.includes(failure.id)) {
			// 실패한 세션이 지워졌으면 지금 담당의 대화를 연다.
			const sessionId = [failure.sessionId, card.mainId].find(id => id && byId.has(id));
			problems.push({ id: card.id, issueKey: card.issueKey, title: card.title, sessionId, stalled: false, text: plain(failure.text), icon: OctagonAlert, bad: true, report: failure });
		}
	}
	// 어느 카드에도 나오지 않는 멈춘 세션 (한도로 멈춘 리뷰어와 그 도우미). 위 띠의 멈춘 일에 들어가는 것은 여기에도 나온다.
	const shown = new Set(cards.flatMap(card => card.sessions.map(session => session.id)));
	for (const session of sessions) {
		if (session.stalled && !shown.has(session.id)) {
			covered.add(session.id);
			problems.push({ id: session.id, title: session.name, sessionId: session.id, stalled: true, text: stopText({ ...session, role: 'main' }, session.errorMessage), ...stopLook(session) });
		}
	}
	// 카드가 없는 세션의 실패 (일감이 생기기 전에 끝나지 못한 지시 등). 끝난 일감의 옛 실패는 뺀다.
	for (const [owner, report] of latest) {
		const session = report.sessionId ? byId.get(report.sessionId) : undefined;
		if (!covered.has(owner) && !known.has(owner) && session && isOpenFailure(report, session) && session.state !== 'busy' && !session.hidden
			&& report.ts > Date.now() - LOOSE_FAILURE_MS && !dismissed.includes(report.id)) {
			problems.push({ id: report.id, title: session.name, sessionId: session.id, stalled: false, text: plain(report.text), icon: OctagonAlert, bad: true, report });
		}
	}
	return problems;
}

/** 이어서 하기. 엔진은 멈춘 일을 모두 깨우므로, 이 줄 말고 다른 일까지 깨우게 되면 먼저 묻는다. */
async function resume(stalled: readonly ISessionHubSession[]): Promise<void> {
	const limited = stalled.filter(session => session.limitResumeAt).length;
	if (stalled.length > 1 && !await confirmAction('멈춘 일 이어서 하기', [
		`이 일만 따로 깨울 수 없어 멈춘 일 ${stalled.length}개를 모두 깨웁니다: ${stalled.map(session => session.name).join(', ')}`,
		limited ? `그 가운데 ${limited}개는 사용 한도로 멈춰, 한도가 풀리면 알아서 이어 합니다. 지금 깨우면 다시 멈출 수 있습니다.` : '',
	].filter(Boolean).join('\n\n'), '모두 깨우기')) {
		return;
	}
	await resumeStalled();
}

function ProblemRow({ problem, stalled, onDismiss }: { problem: IProblem; stalled: readonly ISessionHubSession[]; onDismiss: (reportId: string) => void }) {
	const limited = stalled.some(session => session.limitResumeAt);
	const open = () => problem.issueKey ? navigate({ name: 'tasks', issueKey: problem.issueKey }) : problem.sessionId && openChat(problem.sessionId);
	return (
		<motion.div layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.15 } }} transition={{ duration: 0.22, ease: EASE }}
			className={cx('flex min-w-0 items-start gap-2 rounded-2xl border p-3', problem.bad ? 'border-bad/40 bg-bad-soft' : 'border-warn/50 bg-warn-soft')}>
			<problem.icon size={15} className={cx('mt-0.5 shrink-0', problem.bad ? 'text-bad' : 'text-warn')} />
			<div className="min-w-0 flex-1">
				<button type="button" onClick={open} title={problem.title} className="flex max-w-full items-baseline gap-1.5 text-left hover:text-accent">
					{problem.issueKey && <span className="shrink-0 font-mono text-[11px] font-medium text-muted">{problem.issueKey}</span>}
					<span className="truncate text-[13px] font-semibold">{problem.title}</span>
					{problem.report && <span className="shrink-0 text-[11px] text-muted">{formatAgo(problem.report.ts)}</span>}
				</button>
				<div className="selectable line-clamp-2 text-[12px] [overflow-wrap:anywhere]" title={problem.text}>{problem.text}</div>
			</div>
			<div className="flex shrink-0 items-center gap-0.5">
				{problem.stalled && <IconButton icon={Play} size="sm" tone="accent" label={`이어서 하기${stalled.length > 1 ? ` · 멈춘 일 ${stalled.length}개를 모두 깨웁니다` : ''}${limited ? ' · 한도로 멈춘 일은 한도가 풀리기 전에 깨우면 다시 멈출 수 있습니다' : ''}`} onClick={() => void resume(stalled)} />}
				{problem.sessionId && <IconButton icon={ArrowUpRight} size="sm" label="대화 열기" onClick={() => openChat(problem.sessionId!)} />}
				{problem.report && <IconButton icon={Check} size="sm" label="확인함 · 목록에서 치우기 (보고에는 남음)" onClick={() => onDismiss(problem.report!.id)} />}
			</div>
		</motion.div>
	);
}

export function Attention({ cards }: { cards: readonly ITaskBoardCard[] }) {
	const questions = useStore(state => state.questions);
	const reports = useStore(state => state.reports);
	const tasks = useStore(state => state.tasks);
	const sessions = useSessions();
	const [dismissed, setDismissed] = useState(readDismissed);
	const problems = useMemo(() => findProblems(cards, sessions, tasks, reports, dismissed), [cards, sessions, tasks, reports, dismissed]);
	const open = questions.filter(question => question.entry.answer === undefined);
	const stalled = sessions.filter(session => session.stalled);
	const dismiss = (reportId: string) => {
		const next = [...dismissed.filter(id => id !== reportId), reportId].slice(-200);
		setDismissed(next);
		localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
	};
	if (!open.length && !problems.length) {
		return null;
	}
	return (
		<section aria-label="확인할 것" className="mb-5">
			<div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-warn"><BellRing size={15} />확인할 것 {open.length + problems.length}</div>
			{open.length > 0 && (
				<div className="grid grid-flow-row-dense items-start gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))]">
					<AnimatePresence initial={false}>
						{open.map(question => {
							const issueKey = sessions.find(session => session.id === question.sessionId)?.issueKey;
							return (
								<div key={`${question.sessionId}:${question.entry.id}`} className={cx('min-w-0', isWideQuestion(question.entry) && 'col-span-full')}>
									<QuestionCard sessionId={question.sessionId} sessionName={[issueKey, question.sessionName].filter(Boolean).join(' · ')} entry={question.entry} compact />
								</div>
							);
						})}
					</AnimatePresence>
				</div>
			)}
			{problems.length > 0 && (
				<div className={cx('grid items-start gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))]', open.length > 0 && 'mt-2.5')}>
					<AnimatePresence initial={false}>
						{problems.map(problem => <ProblemRow key={problem.id} problem={problem} stalled={stalled} onDismiss={dismiss} />)}
					</AnimatePresence>
				</div>
			)}
		</section>
	);
}
