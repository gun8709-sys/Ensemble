// 관리창의 에이전트 카드: 지금 하는 일, 단계, 마지막 말과 보고, 컨텍스트, 바로 할 일.

import { motion } from 'motion/react';
import {
	AlarmClock, ArrowUpRight, Check, CheckCircle2, Circle, Clock, Eye, EyeOff, FolderOpen, Hourglass, Loader2, MessageCircle, MessageCircleQuestion, MessageSquarePlus,
	MoreHorizontal, Pencil, Power, PowerOff, Send, ShieldCheck, ShieldOff, Square, Trash2, XCircle, Zap,
} from 'lucide-react';
import { memo, useState } from 'react';
import type { ISessionHubSession } from '@core/sessionHub';
import { describeWork } from '@core/sessionWork';
import { ApproveButton, useSessionReview } from '../components/ApproveTask';
import { Menu, Tip } from '../components/Floating';
import { confirmWithOption, type IConfirmOption, promptText } from '../components/Prompt';
import { clearReviewer, openReviewerDialog } from '../components/ReviewerDialog';
import { Markdown } from '../components/Markdown';
import { AwakeSun, KeepAwakeToggle, MoonZzz } from '../components/SleepIcons';
import { Bar, Chip, EASE, IconButton, KindGlyph, StateDot } from '../components/ui';
import { ContextMeter } from '../components/Usage';
import { queueLabel, quickLabel, useQuickReplyDefault } from '../lib/quickReply';
import { useDraft } from '../lib/drafts';
import { hub, native } from '../lib/engine';
import { cx, folderLabel, formatAgo, formatClock, formatDuration, oneLine } from '../lib/format';
import { useNow } from '../lib/hooks';
import { isHelperSession } from '../lib/sessionListSort';
import { openChat } from '../lib/nav';
import { attempt, toast } from '../lib/store';

export { isHelperSession };

function StepIcon({ status }: { status: 'pending' | 'active' | 'done' }) {
	if (status === 'done') {
		return <CheckCircle2 size={13} className="shrink-0 text-ok" />;
	}
	if (status === 'active') {
		return <Loader2 size={13} className="shrink-0 animate-spin text-accent" />;
	}
	return <Circle size={13} className="shrink-0 text-faint" />;
}

export async function renameSession(session: ISessionHubSession): Promise<void> {
	const name = (await promptText('세션 이름 바꾸기', session.name))?.trim();
	if (name && name !== session.name) {
		await attempt(hub.updateSession(session.id, { name }), '이름을 바꾸지 못했습니다');
	}
}

/** 세션을 지울 때 대화 기록까지 지울지 고르는 칸. */
export const DELETE_HISTORY_OPTION: IConfirmOption = {
	label: '대화 기록도 지우기',
	warning: '대화 기록과 보낸 첨부 파일을 PC에서 지웁니다. 되살릴 수 없습니다. 보고함의 보고는 남습니다.',
	action: '기록까지 지우기',
};

async function removeSession(session: ISessionHubSession): Promise<void> {
	const busy = session.state === 'busy' ? '\n일하는 중이라 하던 일을 멈추고 지웁니다.' : '';
	const answer = await confirmWithOption('세션 지우기', `'${session.name}' 세션을 지울까요?\n고르지 않으면 대화 기록은 PC에 남겨 둡니다.${busy}`, '지우기', true, DELETE_HISTORY_OPTION);
	if (!answer) {
		return;
	}
	try {
		await hub.deleteSession(session.id, answer.checked);
		toast(`'${session.name}' 세션을 ${answer.checked ? '대화 기록까지 ' : ''}지웠습니다`, 'ok');
	} catch (error) {
		toast(`지우지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
	}
}

export function sessionMenu(session: ISessionHubSession) {
	const live = session.state === 'busy' || session.state === 'awake';
	return [
		{ icon: ArrowUpRight, label: '대화 열기', onSelect: () => openChat(session.id) },
		{ icon: Pencil, label: '이름 바꾸기', onSelect: () => void renameSession(session) },
		live
			// 지금 프로세스를 끄고 켜는 동작은 전원 그림. 해·달은 아래 '늘 깨어 있기' 옵션에만 쓴다.
			? { icon: PowerOff, label: '재우기 (프로세스 끄기)', onSelect: () => void attempt(hub.sleep(session.id)), disabled: session.state === 'busy' }
			: { icon: Power, label: '깨우기 (프로세스 켜기)', onSelect: () => void attempt(hub.wake(session.id)) },
		// 늘 깨어 있기: 켜면 유휴로 넘어가지 않는다(해), 끄면 오래 쉴 때 유휴로 넘어간다(달과 zzz).
		session.keepAwake
			? { icon: MoonZzz, label: session.reviewer ? '늘 깨어 있기 끄기 (리뷰어는 늘 깨어 있음)' : '늘 깨어 있기 끄기 (오래 쉬면 유휴로)', onSelect: () => void attempt(hub.updateSession(session.id, { keepAwake: false })), disabled: !!session.reviewer }
			: { icon: AwakeSun, label: '늘 깨어 있기 (유휴로 넘어가지 않음)', onSelect: () => void attempt(hub.updateSession(session.id, { keepAwake: true })) },
		// 리뷰어: 사용자가 정한 역할만 하고 늘 깨어 있으며 정리되지 않는다. 세션 버스 공지로 모든 세션에 알린다
		session.reviewer
			? { icon: ShieldCheck, label: '리뷰어 역할 고치기', onSelect: () => openReviewerDialog(session) }
			: { icon: ShieldCheck, label: '리뷰어로 지정…', onSelect: () => openReviewerDialog(session), disabled: isHelperSession(session) || session.hidden },
		...(session.reviewer ? [{ icon: ShieldOff, label: '리뷰어 지정 풀기', onSelect: () => void clearReviewer(session) }] : []),
		session.hidden
			? { icon: Eye, label: '관리창에 보이기', onSelect: () => void attempt(hub.updateSession(session.id, { hidden: false })) }
			: { icon: EyeOff, label: '관리창에서 숨기기', onSelect: () => void attempt(hub.updateSession(session.id, { hidden: true })) },
		{ icon: FolderOpen, label: '작업 폴더 열기', onSelect: () => void native?.openPath((session.mainFolder ?? session.cwd)) },
		'divider' as const,
		{ icon: Trash2, label: '세션 지우기', danger: true, onSelect: () => void removeSession(session) },
	];
}

/** 카드 안에서 바로 말 걸기. 일하는 중이면 하던 일 뒤에 읽거나, 지금 바로 답을 받을 수 있다. */
function CardCompose({ session, onDone }: { session: ISessionHubSession; onDone: () => void }) {
	const [text, setText, clear] = useDraft(`card:${session.id}`);
	const busy = session.state === 'busy';
	const quick = useQuickReplyDefault() && busy;
	const send = async (now = quick) => {
		const value = text.trim();
		if (!value) {
			return;
		}
		clear();
		onDone();
		if (now) {
			await attempt(hub.askNow(session.id, value), '묻지 못했습니다');
		} else {
			await attempt(hub.sendMessage(session.id, value, []), '보내지 못했습니다');
		}
	};
	return (
		<motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: EASE }} className="overflow-hidden">
			<div className="mt-2 flex items-end gap-1 rounded-xl border border-line bg-sunken p-1.5 focus-within:border-accent">
				<textarea
					autoFocus
					rows={2}
					value={text}
					onChange={event => setText(event.target.value)}
					onKeyDown={event => {
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							void send();
						} else if (event.key === 'Escape') {
							onDone();
						}
					}}
					placeholder={quick ? '바로 답 받기 · 하던 일은 계속합니다' : busy ? '하던 일 뒤에 읽습니다' : `${session.name}에게`}
					className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-[12.5px] outline-none placeholder:text-faint"
				/>
				{busy && <IconButton icon={quick ? Send : Zap} label={quick ? queueLabel : quickLabel} onClick={() => void send(!quick)} disabled={!text.trim()} />}
				<IconButton icon={quick ? Zap : Send} label={quick ? quickLabel : busy ? queueLabel : '보내기'} tone="accent" onClick={() => void send()} disabled={!text.trim()} />
			</div>
		</motion.div>
	);
}

export const AgentCard = memo(function AgentCard({ session, selected, onToggleSelect, selecting }: { session: ISessionHubSession; selected: boolean; selecting: boolean; onToggleSelect: () => void }) {
	const { review, locked } = useSessionReview(session);
	const [composing, setComposing] = useState(false);
	const work = describeWork(session.work);
	const busy = session.state === 'busy';
	const now = useNow(1000, busy);
	const elapsed = busy && session.turnStartedAt ? now - session.turnStartedAt : undefined;
	const progress = work.steps.length ? (work.done / work.steps.length) * 100 : undefined;
	const visibleSteps = work.steps.length > 5
		? work.steps.slice(Math.max(0, Math.min(work.steps.findIndex(step => step.status !== 'done'), work.steps.length - 5)), undefined).slice(0, 5)
		: work.steps;

	return (
		<motion.div
			layout="position"
			initial={{ opacity: 0, y: 10, scale: 0.98 }}
			animate={{ opacity: 1, y: 0, scale: 1 }}
			exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
			transition={{ duration: 0.26, ease: EASE }}
			onClick={event => {
				if ((event.target as Element).closest('button, a, textarea, input, [role="button"], [role="menuitem"]')) {
					return;
				}
				if (selecting || event.ctrlKey || event.metaKey) {
					event.preventDefault();
					onToggleSelect();
				}
			}}
			onDoubleClick={event => {
				if (!selecting && !(event.target as Element).closest('button, a, textarea, input, [role="button"], [role="menuitem"]')) {
					openChat(session.id);
				}
			}}
			className={cx(
				'lift group relative flex flex-col rounded-2xl border bg-panel p-3',
				busy && 'busy-ring',
				selected ? 'border-accent shadow-[0_0_0_3px_var(--c-accent-soft)]' : 'border-line hover:border-line-strong',
				session.pendingQuestions > 0 && !selected && 'border-warn/60',
			)}
		>
			<div className="flex items-center gap-1.5">
				<Tip label={selected ? '선택 풀기' : isHelperSession(session) ? '도우미는 일괄 지시에 고를 수 없음' : session.reviewer ? '리뷰어는 리뷰 말고 다른 일을 맡지 않아 일괄 지시에 고를 수 없음' : '여러 세션에 한꺼번에 지시하려면 고르기 (Ctrl+클릭)'}>
					<button
						type="button"
						aria-label={session.name + ' 선택'}
						aria-pressed={selected}
						disabled={(isHelperSession(session) || !!session.reviewer) && !selected}
						onClick={event => {
							event.stopPropagation();
							onToggleSelect();
						}}
						className={cx('flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-all', selected ? 'border-accent bg-accent text-white' : 'border-line-strong hover:border-accent disabled:opacity-30', selecting && 'opacity-100')}
					>
						{selected && <Check size={11} strokeWidth={3} />}
					</button>
				</Tip>
				<StateDot state={session.state} questions={session.pendingQuestions} />
				<KindGlyph kind={session.kind} size={13} />
				<button type="button" onClick={() => openChat(session.id)} className="min-w-0 truncate text-left text-[13px] font-semibold hover:text-accent">
					{session.name}
				</button>
				{session.reviewer
					? <Tip label={<span className="whitespace-pre-line">{`리뷰어 · ${session.reviewer.role}\n리뷰 받을 작업: ${session.reviewer.scope}`}</span>}><span className="inline-flex shrink-0"><Chip tone="accent"><ShieldCheck size={11} />리뷰어</Chip></span></Tip>
					: null}
				{isHelperSession(session) && <Chip tone="accent">도우미</Chip>}
				{session.issueKey && <Chip>{session.issueKey}</Chip>}
				<span className="flex-1" />
				<KeepAwakeToggle session={session} />
				<ContextMeter session={session} />
				<Menu items={sessionMenu(session)}>
					<button type="button" className="flex h-6 w-6 items-center justify-center rounded-md text-muted opacity-70 focus-visible:opacity-100 transition-opacity hover:bg-sunken hover:text-fg group-hover:opacity-100" aria-label="더 보기">
						<MoreHorizontal size={15} />
					</button>
				</Menu>
			</div>

			<div className="mt-2 min-h-10">
				{work.title ? (
					<div className={cx('line-clamp-2 text-[13.5px] leading-snug', work.source === 'instruction' && !busy && 'text-muted')}>{work.title}</div>
				) : (
					<div className="text-[12.5px] text-faint">맡은 일 없음</div>
				)}
				{work.source === 'reported' && work.instruction && work.instruction !== work.title && (
					<div className="mt-0.5 truncate text-[11.5px] text-faint">지시 · {oneLine(work.instruction, 90)}</div>
				)}
			</div>

			{work.steps.length > 0 && (
				<div className="mt-2 space-y-1">
					<div className="flex items-center gap-2 text-[11px] text-muted">
						<Bar percent={progress} className="h-1 flex-1" color={progress === 100 ? 'var(--c-ok)' : undefined} />
						<span className="tabular-nums">{work.done}/{work.steps.length}</span>
					</div>
					<ul className="space-y-0.5">
						{visibleSteps.map((step, index) => (
							<li key={`${index}-${step.text}`} className={cx('flex items-center gap-1.5 text-[12px]', step.status === 'done' ? 'text-faint line-through decoration-faint/40' : step.status === 'active' ? 'text-fg' : 'text-muted')}>
								<StepIcon status={step.status} />
								<span className="truncate">{step.text}</span>
							</li>
						))}
					</ul>
				</div>
			)}

			{work.note && busy && (
				<div className="mt-2 flex gap-1.5 text-[12px] text-muted">
					<MessageCircle size={12} className="mt-[3px] shrink-0 text-faint" />
					<span className="line-clamp-2">{work.note}</span>
				</div>
			)}

			{work.report && !busy && (
				<div className={cx('mt-2 rounded-xl px-2.5 py-2 text-[12px]', work.reportOk === false ? 'bg-bad-soft' : 'bg-sunken')}>
					<div className="mb-0.5 flex items-center gap-1 text-[11px] font-medium">
						{work.reportOk === false ? <XCircle size={12} className="text-bad" /> : <CheckCircle2 size={12} className="text-ok" />}
						<span className={work.reportOk === false ? 'text-bad' : 'text-ok'}>{work.reportOk === false ? '멈춤' : '보고'}</span>
						<span className="text-faint">· {formatAgo(work.reportAt)}</span>
					</div>
					<div className="line-clamp-4"><Markdown sessionId={session.id} text={work.report} /></div>
				</div>
			)}

			{session.state === 'error' && session.errorMessage && (
				<div className="mt-2 line-clamp-3 rounded-lg bg-bad-soft px-2 py-1.5 text-[11.5px] text-bad">{session.errorMessage}</div>
			)}

			{composing && <CardCompose session={session} onDone={() => setComposing(false)} />}

			<div className="mt-auto flex items-center gap-1 pt-2.5 text-[11px] text-faint">
				{session.limitResumeAt ? (
					<Tip label={`사용 한도에 걸려 멈춤 · ${formatClock(session.limitResumeAt)}쯤 한도가 풀리면 하던 일을 알아서 이어서 합니다`}>
						<span className="mr-1.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-warn"><Hourglass size={11} />{formatClock(session.limitResumeAt)} 이어 함</span>
					</Tip>
				) : session.stalled && (
					<Tip label="끝나지 않은 일감을 든 채 멈춤 · 관리창 위의 깨우기 단추로 하던 일을 이어서 하게 합니다">
						<span className="mr-1.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-warn"><AlarmClock size={11} />멈춤</span>
					</Tip>
				)}
				{session.pendingQuestions > 0 ? (
					<button type="button" onClick={() => openChat(session.id)} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-warn hover:underline">
						<MessageCircleQuestion size={12} /> 답 기다림 {session.pendingQuestions}
					</button>
				) : (
					<Tip label={busy ? '이번 차례에 일한 시간' : '마지막 활동'}>
						<span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums"><Clock size={11} />{busy ? formatDuration(elapsed) : formatAgo(session.lastActivityAt)}</span>
					</Tip>
				)}
				<Tip label={(session.mainFolder ?? session.cwd)}>
					<span className="ml-1.5 inline-flex min-w-0 items-center gap-1 truncate"><FolderOpen size={11} className="shrink-0" /><span className="truncate">{folderLabel((session.mainFolder ?? session.cwd), session.id)}</span></span>
				</Tip>
				<span className="flex-1" />
				<div className="flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
					{busy && <IconButton icon={Zap} size="xs" label="서두르기 (나눌 수 있는 일은 도우미에게 맡김)" onClick={() => void attempt(hub.hurry(session.id)).then(() => toast(`${session.name}에게 서두르라고 했습니다`))} />}
					{busy && <IconButton icon={Square} size="xs" tone="danger" label="멈추기" onClick={() => void attempt(hub.interrupt(session.id))} />}
					{review && !locked && <ApproveButton task={review} size="xs" />}
					<IconButton icon={MessageSquarePlus} size="xs" label="여기서 바로 말 걸기" active={composing} onClick={() => setComposing(value => !value)} />
					<IconButton icon={ArrowUpRight} size="xs" label="대화 열기" onClick={() => openChat(session.id)} />
				</div>
			</div>
		</motion.div>
	);
});
