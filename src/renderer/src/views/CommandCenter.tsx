// 관리창: 모든 에이전트를 한눈에 보고, 지시하고, 답하고, 보고를 받는다.

import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { Activity, AlarmClock, ChevronDown, Cpu, Eye, EyeOff, LayoutGrid, MessageCircleQuestion, Plus, Radio, Send, Sparkles, Trash2, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { IDispatchPlan } from '@core/sessionDispatch';
import { type IProviderOptions, type ISessionHubSession, SessionKind } from '@core/sessionHub';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { Menu, Tip } from '../components/Floating';
import { confirmWithOption } from '../components/Prompt';
import { Chip, EASE, Empty, IconButton, KindGlyph, Segmented } from '../components/ui';
import { defaultNewSettings, type INewSessionSettings, NewSessionSettings } from '../components/SettingSelect';
import { ProviderStrip } from '../components/Usage';
import { useDraft } from '../lib/drafts';
import { hub } from '../lib/engine';
import { cx, formatClock, oneLine } from '../lib/format';
import { useSessions } from '../lib/hooks';
import { attempt, toast, useStore } from '../lib/store';
import { AgentCard, DELETE_HISTORY_OPTION } from './AgentCard';
import { openNewSession } from './NewSession';
import { QuestionCard } from './Question';
import { ReportFeed } from './Reports';

const STATE_RANK: Record<string, number> = { busy: 1, awake: 2, error: 3, idle: 4 };

function rank(session: ISessionHubSession): number {
	return session.pendingQuestions > 0 ? 0 : STATE_RANK[session.state] ?? 5;
}

type Filter = 'all' | 'busy' | 'resting';

function Stat({ icon: Icon, value, label, tone }: { icon: typeof Activity; value: React.ReactNode; label: string; tone?: string }) {
	return (
		<Tip label={label}>
			<span className={cx('inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] tabular-nums', tone ?? 'text-muted')}>
				<Icon size={14} />{value}
			</span>
		</Tip>
	);
}

/** 멈춘 일 깨우기 단추의 설명: 몇 세션이 멈췄고, 한도로 멈춘 세션은 언제 알아서 이어 하는지. */
function stalledLabel(stalled: readonly ISessionHubSession[]): string {
	const waiting = stalled.filter(session => session.limitResumeAt && session.limitResumeAt > Date.now());
	const next = waiting.length ? Math.min(...waiting.map(session => session.limitResumeAt!)) : undefined;
	return [
		`멈춘 일 깨우기 · 끝나지 않은 일감을 든 채 멈춘 세션 ${stalled.length}개가 하던 일을 이어서 합니다`,
		next ? `사용 한도로 멈춘 세션은 ${formatClock(next)}쯤 한도가 풀리면 알아서 이어서 합니다. 그 전에 깨우면 다시 한도에 걸릴 수 있습니다` : '',
	].filter(Boolean).join('\n');
}

async function resumeStalled(): Promise<void> {
	const result = await attempt(hub.resumeStalled(), '멈춘 일을 깨우지 못했습니다');
	if (!result) {
		return;
	}
	if (!result.resumed.length && !result.failed.length) {
		toast('깨울 멈춘 일이 없습니다');
		return;
	}
	toast(result.failed.length
		? `${result.resumed.length}개 세션을 깨움, ${result.failed.length}개 실패: ${result.failed.map(item => `${item.name}(${item.error})`).join(', ')}`
		: `멈춘 일 ${result.resumed.length}개를 이어서 합니다: ${result.resumed.join(', ')}`, result.failed.length ? 'error' : 'ok');
}

/** 고른 세션을 한꺼번에 지운다. 고르면 대화 기록까지 지운다. */
async function deleteSessions(targets: readonly ISessionHubSession[], done: () => void): Promise<void> {
	const busy = targets.filter(session => session.state === 'busy').length;
	const names = targets.slice(0, 6).map(session => `· ${session.name}`).join('\n') + (targets.length > 6 ? `\n외 ${targets.length - 6}개` : '');
	const answer = await confirmWithOption('세션 지우기', `고른 세션 ${targets.length}개를 지울까요?\n${names}\n고르지 않으면 대화 기록은 PC에 남겨 둡니다.${busy ? `\n일하는 중인 세션 ${busy}개는 하던 일을 멈추고 지웁니다.` : ''}`, '지우기', true, DELETE_HISTORY_OPTION);
	if (!answer) {
		return;
	}
	const results = await Promise.allSettled(targets.map(session => hub.deleteSession(session.id, answer.checked)));
	const failed = results.filter(result => result.status === 'rejected').length;
	done();
	toast(failed ? `${targets.length - failed}개 지움, ${failed}개 실패` : `세션 ${targets.length}개를 ${answer.checked ? '대화 기록까지 ' : ''}지웠습니다`, failed ? 'error' : 'ok');
}

function Header({ filter, setFilter, showHidden, setShowHidden }: { filter: Filter; setFilter: (filter: Filter) => void; showHidden: boolean; setShowHidden: (value: boolean) => void }) {
	const snapshot = useStore(state => state.snapshot);
	const questions = useStore(state => state.questions.filter(question => question.entry.answer === undefined).length);
	const sessions = snapshot?.sessions ?? [];
	const busy = sessions.filter(session => session.state === 'busy').length;
	const stalled = sessions.filter(session => session.stalled);
	const bus = snapshot?.bus;
	return (
		<div className="drag flex h-12 shrink-0 items-center gap-2 border-b border-line pl-5 pr-[150px] xl:pr-4">
			<div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[15px] font-semibold"><LayoutGrid size={17} className="text-accent" />관리창</div>
			<div className="ml-2 flex items-center">
				<Stat icon={Activity} value={busy} label="일하는 중인 세션" tone={busy ? 'text-accent' : undefined} />
				<Stat icon={MessageCircleQuestion} value={questions} label="답을 기다리는 질문" tone={questions ? 'text-warn' : undefined} />
				<Stat icon={Cpu} value={`${snapshot?.liveProcesses ?? 0}`} label={`띄워 둔 에이전트 프로세스 (최대 ${snapshot?.maxLiveProcesses ?? 256})`} />
				<Stat icon={Radio} value="" label={bus?.running ? `세션 버스 연결됨 (다른 앱 세션 ${bus.externalSessions.length}개)` : `세션 버스 꺼짐${bus?.error ? `: ${bus.error}` : ''}`} tone={bus?.running ? 'text-ok' : 'text-faint'} />
			</div>
			<div className="flex-1" />
			{stalled.length > 0 && (
				<IconButton icon={AlarmClock} tone="warn" badge={stalled.length} label={stalledLabel(stalled)} onClick={() => void resumeStalled()} />
			)}
			<ProviderStrip />
			<div className="mx-1 h-5 w-px bg-line" />
			<Segmented<Filter> value={filter} onChange={setFilter} options={[
				{ value: 'all', label: <Users size={13} />, tip: '모든 세션' },
				{ value: 'busy', label: <Activity size={13} />, tip: '일하거나 답을 기다리는 세션' },
				{ value: 'resting', label: <Cpu size={13} />, tip: '쉬는 세션' },
			]} />
			<IconButton icon={showHidden ? Eye : EyeOff} label={showHidden ? '숨긴 세션 감추기' : '숨긴 세션도 보기'} active={showHidden} onClick={() => setShowHidden(!showHidden)} />
			<IconButton icon={Plus} label="새 세션" tone="accent" onClick={() => openNewSession()} />
		</div>
	);
}

function QuestionInbox() {
	const questions = useStore(state => state.questions);
	const open = questions.filter(question => question.entry.answer === undefined);
	if (!open.length) {
		return null;
	}
	return (
		<section className="mb-5">
			<div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-warn"><MessageCircleQuestion size={14} />답을 기다림 {open.length}</div>
			<div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
				<AnimatePresence initial={false}>
					{open.map(question => <QuestionCard key={`${question.sessionId}:${question.entry.id}`} sessionId={question.sessionId} sessionName={question.sessionName} entry={question.entry} compact />)}
				</AnimatePresence>
			</div>
		</section>
	);
}

/** 지시 입력. 고른 세션이 있으면 그 세션들에, 없으면 알아서 맞는 세션을 찾아 맡긴다. */
function CommandBar({ selected, clearSelection, sessions }: { selected: readonly string[]; clearSelection: () => void; sessions: readonly ISessionHubSession[] }) {
	const [text, setText, clear] = useDraft('command');
	const [plan, setPlan] = useState<IDispatchPlan | undefined>();
	const [chosen, setChosen] = useState<string | undefined>();
	const [sending, setSending] = useState(false);
	const { attachments, remove: removeAttachment, clear: clearAttachments, pick: pickAttachments, onPaste, dropProps, dragging } = useAttachments();
	const input = useRef<HTMLTextAreaElement>(null);
	const targets = sessions.filter(session => selected.includes(session.id));
	const chosenSession = sessions.find(session => session.id === chosen);
	// 새 세션이 받을 지시면 그 세션의 모델·생각 깊이·권한을 미리 고른다. 고른 값은 이 창을 닫기 전까지 AI 마다 남는다.
	// 지시에 "코덱스로" 처럼 AI 를 말하면 새 세션은 그 AI 로 만들어지므로, 그 AI 의 목록을 보인다.
	const [newOptions, setNewOptions] = useState<Partial<Record<SessionKind, IProviderOptions>>>({});
	const [newSettings, setNewSettings] = useState<Partial<Record<SessionKind, INewSessionSettings>>>({});
	const makesNew = !targets.length && !chosen && plan?.route === 'new';
	const newKind = plan?.kind === SessionKind.Codex ? SessionKind.Codex : SessionKind.Claude;
	const kindOptions = newOptions[newKind];
	const kindSettings = newSettings[newKind];

	useEffect(() => {
		if (selected.length || !text.trim()) {
			setPlan(undefined);
			return;
		}
		const timer = setTimeout(() => {
			void hub.planDispatch(text).then(setPlan, () => setPlan(undefined));
		}, 350);
		return () => clearTimeout(timer);
	}, [text, selected.length]);

	useEffect(() => {
		if (!makesNew || kindOptions) {
			return;
		}
		void hub.getProviderOptions(newKind).then(options => {
			setNewOptions(current => ({ ...current, [newKind]: options }));
			setNewSettings(current => current[newKind] ? current : { ...current, [newKind]: defaultNewSettings(options) });
		}, () => undefined);
	}, [makesNew, newKind, kindOptions]);

	useEffect(() => {
		const element = input.current;
		if (element) {
			element.style.height = 'auto';
			element.style.height = `${Math.min(element.scrollHeight, 220)}px`;
		}
	}, [text]);

	const send = async () => {
		const value = text.trim();
		if ((!value && !attachments.length) || sending) {
			return;
		}
		if (!value && !targets.length) {
			// 누구에게 맡길지는 지시 글로 정한다. 첨부만으로는 맡기지 않는다.
			toast('첨부와 함께 할 일을 적으세요', 'error');
			input.current?.focus();
			return;
		}
		setSending(true);
		if (targets.length) {
			const result = await attempt(hub.broadcast(targets.map(session => session.id), value, attachments), '지시하지 못했습니다');
			if (result) {
				clear();
				clearAttachments();
				clearSelection();
				toast(result.failed.length ? `${result.sent}곳에 전함, ${result.failed.length}곳 실패: ${result.failed.map(item => item.name).join(', ')}` : `${result.sent}개 세션에 지시했습니다`, result.failed.length ? 'error' : 'ok');
			}
		} else {
			const result = await attempt(hub.dispatch(value, chosen, chosen ? undefined : kindSettings, attachments), '맡기지 못했습니다');
			if (result) {
				clear();
				clearAttachments();
				setChosen(undefined);
				toast(`${result.sessionName}에게 맡겼습니다`, 'ok');
			}
		}
		setSending(false);
	};

	const pickItems = [
		{ icon: Sparkles, label: '알아서 고르기', onSelect: () => setChosen(undefined) },
		'divider' as const,
		...sessions.filter(session => !session.hidden).slice(0, 30).map(session => ({ label: session.name, onSelect: () => setChosen(session.id) })),
	];

	return (
		<div className="shrink-0 px-5 pb-4 pt-2">
			<div {...dropProps} className={cx('grad-focus glass rounded-2xl border bg-panel shadow-lg shadow-black/[0.03]', dragging ? 'border-accent' : 'border-line')}>
				<div className="flex min-h-8 flex-wrap items-center gap-1.5 px-3 pt-2 text-[11.5px]">
					{targets.length ? (
						<>
							<span className="text-muted">받는 세션</span>
							{targets.map(session => <Chip key={session.id} tone="accent"><KindGlyph kind={session.kind} size={11} />{session.name}</Chip>)}
							<IconButton icon={X} size="xs" label="고른 세션 풀기" onClick={clearSelection} />
							<IconButton icon={Trash2} size="xs" tone="danger" label="고른 세션 지우기" onClick={() => void deleteSessions(targets, clearSelection)} />
						</>
					) : (
						<Menu items={pickItems} placement="top">
							<button type="button" className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted transition-colors hover:bg-sunken hover:text-fg">
								<Sparkles size={13} className="text-accent" />
								{chosenSession ? <span className="font-medium text-fg">{chosenSession.name}</span> : plan ? <span className="inline-flex items-center gap-1">→ {plan.kind && <KindGlyph kind={plan.kind} size={11} />}<span className="font-medium text-fg">{plan.sessionName}</span> <span className="text-faint">· {oneLine(plan.reason, 60)}</span></span> : <span>알아서 맞는 세션에 맡김</span>}
								<ChevronDown size={12} />
							</button>
						</Menu>
					)}
					{makesNew && kindOptions && kindSettings && (
						<span className="ml-auto inline-flex items-center gap-0.5">
							<NewSessionSettings options={kindOptions} value={kindSettings} onChange={value => setNewSettings(current => ({ ...current, [newKind]: value }))} />
						</span>
					)}
				</div>
				<AttachmentStrip attachments={attachments} onRemove={removeAttachment} />
				<div className="flex items-end gap-2 px-2 pb-2">
					<span className="mb-1"><AttachButton onPick={pickAttachments} /></span>
					<textarea
						ref={input}
						rows={1}
						value={text}
						onChange={event => setText(event.target.value)}
						onPaste={onPaste}
						onKeyDown={event => {
							if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
								event.preventDefault();
								void send();
							}
						}}
						placeholder={targets.length ? `${targets.length}개 세션에 한꺼번에 지시` : '무엇을 맡길까요?  (Enter 보내기 · Shift+Enter 줄바꿈)'}
						className="selectable max-h-56 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[13.5px] outline-none placeholder:text-faint"
					/>
					<IconButton icon={Send} label={targets.length ? '고른 세션에 지시' : '맡기기'} tone="accent" size="md" disabled={(!text.trim() && !attachments.length) || sending} onClick={() => void send()} />
				</div>
			</div>
		</div>
	);
}

export function CommandCenter() {
	const sessions = useSessions();
	const groups = useStore(state => state.snapshot?.groups);
	const ready = useStore(state => state.ready);
	const [filter, setFilter] = useState<Filter>('all');
	const [showHidden, setShowHidden] = useState(false);
	const [selected, setSelected] = useState<string[]>([]);

	const shown = useMemo(() => sessions
		.filter(session => showHidden || !session.hidden)
		.filter(session => filter === 'all' || (filter === 'busy' ? session.state === 'busy' || session.pendingQuestions > 0 : session.state !== 'busy' && session.pendingQuestions === 0))
		.toSorted((a, b) => rank(a) - rank(b) || a.order - b.order), [sessions, filter, showHidden]);

	const sections = useMemo(() => {
		const known = new Set((groups ?? []).map(group => group.id));
		const list = (groups ?? []).toSorted((a, b) => a.order - b.order).map(group => ({ id: group.id, name: group.name, sessions: shown.filter(session => session.groupId === group.id) }));
		const loose = shown.filter(session => !session.groupId || !known.has(session.groupId));
		return [...list.filter(section => section.sessions.length), ...(loose.length ? [{ id: '', name: list.some(section => section.sessions.length) ? '그룹 없음' : '', sessions: loose }] : [])];
	}, [groups, shown]);

	const toggle = (id: string) => setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

	return (
		<div className="flex h-full min-w-0">
			<div className="flex min-w-0 flex-1 flex-col">
				<Header filter={filter} setFilter={setFilter} showHidden={showHidden} setShowHidden={setShowHidden} />
				<div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
					<QuestionInbox />
					<LayoutGroup>
						{sections.map(section => (
							<section key={section.id || 'loose'} className="mb-5">
								{section.name && <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-wide text-faint">{section.name} <span className="font-normal">{section.sessions.length}</span></div>}
								<motion.div layout className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
									<AnimatePresence initial={false} mode="popLayout">
										{section.sessions.map(session => (
											<AgentCard key={session.id} session={session} selected={selected.includes(session.id)} selecting={selected.length > 0} onToggleSelect={() => toggle(session.id)} />
										))}
									</AnimatePresence>
								</motion.div>
							</section>
						))}
					</LayoutGroup>
					{ready && !shown.length && (
						<Empty icon={Users} title={sessions.length ? '조건에 맞는 세션이 없습니다' : '아직 세션이 없습니다'}>
							{sessions.length ? '위의 거르기를 바꿔 보세요.' : <>아래에 할 일을 적으면 알아서 세션을 만들어 맡기고, <button type="button" className="text-accent underline" onClick={() => openNewSession()}>직접 만들 수도</button> 있습니다.</>}
						</Empty>
					)}
				</div>
				<CommandBar selected={selected} clearSelection={() => setSelected([])} sessions={sessions} />
			</div>
			<motion.aside initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, ease: EASE }} className="hidden w-[360px] shrink-0 flex-col border-l border-line bg-bg pt-3 xl:flex">
				<div className="drag -mt-3 mb-1 flex h-12 items-center px-4 text-[13px] font-semibold">보고</div>
				<ReportFeed dense />
			</motion.aside>
		</div>
	);
}
