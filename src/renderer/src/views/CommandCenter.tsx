// 관리창: 모든 에이전트를 한눈에 보고, 지시하고, 답하고, 보고를 받는다.

import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { Activity, ChevronDown, Cpu, Eye, EyeOff, LayoutGrid, MessageCircleQuestion, Plus, Search, Send, Sparkles, Trash2, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeWork } from '@core/sessionWork';
import type { IDispatchPlan } from '@core/sessionDispatch';
import { type IProviderOptions, type ISessionHubSession, SessionKind } from '@core/sessionHub';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { Menu } from '../components/Floating';
import { confirmWithOption } from '../components/Prompt';
import { Chip, EASE, Empty, IconButton, KindGlyph, Segmented } from '../components/ui';
import { defaultNewSettings, fitNewSettings, type INewSessionSettings, NewSessionSettings } from '../components/SettingSelect';
import { useDraft } from '../lib/drafts';
import { CARD_MIN_WIDTH, useFillGrid } from '../lib/fillGrid';
import { hub } from '../lib/engine';
import { cx, oneLine } from '../lib/format';
import { useSessions } from '../lib/hooks';
import { attempt, toast, useStore } from '../lib/store';
import { useListChoice } from '../components/useListChoice';
import { boardSortLabels, groupLabels, sessionSections } from '../lib/sessionListSort';
import { AgentCard, DELETE_HISTORY_OPTION, isHelperSession } from './AgentCard';
import { openNewSession } from './NewSession';
import { QuestionCard } from './Question';
import { usePanelWidth } from '../components/usePanelWidth';
import { ReportFeed } from './Reports';

function canAssign(session: ISessionHubSession): boolean {
	return !session.reviewer && !isHelperSession(session);
}

type Filter = 'all' | 'busy' | 'resting';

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

// 일하는 세션·질문·프로세스·세션 버스·멈춘 일·AI 사용량은 모든 화면 위에 고정된 상태 띠(components/StatusBar)에 있다.
function Header({ children, counts, query, setQuery, filter, setFilter, showHidden, setShowHidden }: { children: React.ReactNode; counts: Record<Filter, number>; query: string; setQuery: (value: string) => void; filter: Filter; setFilter: (filter: Filter) => void; showHidden: boolean; setShowHidden: (value: boolean) => void }) {
	return (
		<div className="drag @container flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
			<div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[15px] font-semibold"><LayoutGrid size={17} className="text-accent" />관리창</div>
			<div className="no-drag flex h-8 min-w-36 flex-1 items-center gap-2 rounded-lg border border-line bg-sunken px-2 text-muted focus-within:border-accent focus-within:bg-panel">
				<Search size={14} className="shrink-0" />
				<input aria-label="세션 이름, 작업, 폴더 검색" placeholder="세션 · 작업 · 폴더 검색" value={query}
					onChange={event => setQuery(event.target.value)}
					onKeyDown={event => {
						if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
							event.stopPropagation();
							setQuery('');
						}
					}}
					className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-muted" />
				{query && <IconButton icon={X} size="xs" label="검색어 지우기" onClick={() => setQuery('')} />}
			</div>
			<div className="no-drag flex items-center gap-2">{children}</div>
			<Segmented<Filter> value={filter} onChange={setFilter} options={[
				{ value: 'all', label: <><Users size={13} /><span className="hidden @min-[620px]:inline">전체</span>{counts.all}</>, tip: '모든 세션' },
				{ value: 'busy', label: <><Activity size={13} /><span className="hidden @min-[620px]:inline">진행·대기</span>{counts.busy}</>, tip: '일하거나 답을 기다리는 세션' },
				{ value: 'resting', label: <><Cpu size={13} /><span className="hidden @min-[620px]:inline">휴식</span>{counts.resting}</>, tip: '쉬는 세션' },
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
			<div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))]">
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
	const defaultsKey = useStore(state => JSON.stringify(state.snapshot?.sessionDefaults));
	const routingKey = useStore(state => JSON.stringify(state.snapshot?.usageRouting));
	const [preview, setPlan] = useState<IDispatchPlan | undefined>();
	const plan = preview?.sessionId && !sessions.some(session => session.id === preview.sessionId && canAssign(session)) ? undefined : preview;
	const [chosen, setChosen] = useState<string | undefined>();
	const [sending, setSending] = useState(false);
	const { attachments, remove: removeAttachment, clear: clearAttachments, pick: pickAttachments, onPaste, dropProps, dragging } = useAttachments();
	const input = useRef<HTMLTextAreaElement>(null);
	const targets = sessions.filter(session => selected.includes(session.id) && canAssign(session));
	const chosenSession = sessions.find(session => session.id === chosen && canAssign(session));
	useEffect(() => {
		if (chosen && !chosenSession) {
			setChosen(undefined);
		}
	}, [chosen, chosenSession]);
	// 새 세션이 받을 지시면 그 세션의 모델·생각 깊이·권한을 미리 고른다. 고른 값은 지시를 보내기 전까지 AI 마다 남는다.
	// 지시에 "코덱스로" 처럼 AI 를 말하면 새 세션은 그 AI 로 만들어지므로, 그 AI 의 목록을 보인다.
	const [newOptions, setNewOptions] = useState<Partial<Record<SessionKind, { readonly options: IProviderOptions; readonly modelKey?: string }>>>({});
	const [newSettings, setNewSettings] = useState<Partial<Record<SessionKind, INewSessionSettings>>>({});
	const makesNew = !targets.length && !chosen && plan?.route === 'new';
	const newKind = plan?.kind === SessionKind.Codex ? SessionKind.Codex : SessionKind.Claude;
	const modelKey = useStore(state => state.snapshot?.modelKeys?.[newKind]);
	const loaded = newOptions[newKind];
	const kindOptions = loaded?.options;
	const kindSettings = newSettings[newKind];

	useEffect(() => {
		if (selected.length || !text.trim()) {
			setPlan(undefined);
			return;
		}
		let active = true;
		setPlan(undefined);
		const timer = setTimeout(() => {
			void hub.planDispatch(text).then(value => { if (active) { setPlan(value); } }, () => undefined);
		}, 350);
		return () => { active = false; clearTimeout(timer); };
	}, [text, selected.length, routingKey, defaultsKey]);

	useEffect(() => { setNewOptions({}); setNewSettings({}); }, [defaultsKey]);

	useEffect(() => {
		// 모델 목록이 바뀌면 쓰던 선택지를 보인 채 새로 받고, 고른 값은 새 목록에 있으면 남긴다.
		if (!makesNew || (loaded && loaded.modelKey === modelKey)) {
			return;
		}
		let active = true;
		void hub.getProviderOptions(newKind).then(options => {
			if (!active) { return; }
			setNewOptions(current => ({ ...current, [newKind]: { options, modelKey } }));
			setNewSettings(current => {
				const picked = current[newKind];
				return { ...current, [newKind]: picked ? fitNewSettings(options, picked) : defaultNewSettings(options) };
			});
		}, () => undefined);
		return () => { active = false; };
	}, [makesNew, newKind, loaded, defaultsKey, modelKey]);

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
		if (selected.length !== targets.length || (!targets.length && chosen && !chosenSession)) {
			toast('지시할 수 있는 세션이 바뀌었습니다. 대상을 다시 골라 주세요', 'error');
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
				toast(result.failed.length ? `${result.sent}곳에 전함, ${result.failed.length}곳 실패 — ${result.failed.map(item => `${item.name}: ${item.error}`).join(' / ')}` : `${result.sent}개 세션에 지시했습니다`, result.failed.length ? 'error' : 'ok');
			}
		} else {
			const latest = chosen ? undefined : plan ?? await hub.planDispatch(value).catch(() => undefined);
			const settings = latest?.route === 'new' ? newSettings[latest.kind === SessionKind.Codex ? SessionKind.Codex : SessionKind.Claude] : undefined;
			const result = await attempt(hub.dispatch(value, chosen, settings, attachments), '맡기지 못했습니다');
			if (result) {
				clear();
				clearAttachments();
				setNewSettings({});
				setNewOptions({});
				setChosen(undefined);
				toast(`${result.sessionName}에게 맡겼습니다${result.settingsNote ? ` · ${result.settingsNote}` : ''}`, 'ok');
			}
		}
		setSending(false);
	};

	const pickItems = [
		{ icon: Sparkles, label: '알아서 고르기', onSelect: () => setChosen(undefined) },
		'divider' as const,
		...sessions.filter(session => !session.hidden && canAssign(session)).slice(0, 30).map(session => ({ label: session.name, onSelect: () => setChosen(session.id) })),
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
	const panel = usePanelWidth('reports');
	const sessions = useSessions();
	const tasks = useStore(state => state.tasks);
	const [sort, sortSelect] = useListChoice('board.sessionSort', boardSortLabels, 'recent', '관리창 세션 정렬');
	const [grouping, groupSelect] = useListChoice('board.sessionGrouping', groupLabels, 'custom', '관리창 세션 묶기');
	const groups = useStore(state => state.snapshot?.groups);
	const ready = useStore(state => state.ready);
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState<Filter>('all');
	const [showHidden, setShowHidden] = useState(false);
	const [selected, setSelected] = useState<string[]>([]);
	useEffect(() => {
		setSelected(current => {
			const next = current.filter(id => sessions.some(session => session.id === id && canAssign(session)));
			return next.length === current.length ? current : next;
		});
	}, [sessions]);

	const { shown, counts } = useMemo(() => {
		const term = query.trim().toLowerCase();
		const counts = { all: 0, busy: 0, resting: 0 };
		const shown = sessions.filter(session => {
			if (!showHidden && session.hidden) {
				return false;
			}
			if (term && ![session.name, session.cwd, session.issueKey, describeWork(session.work).title]
				.some(value => value?.toLowerCase().includes(term))) {
				return false;
			}
			const category = session.state === 'busy' || session.pendingQuestions > 0 ? 'busy' : 'resting';
			counts.all++;
			counts[category]++;
			return filter === 'all' || category === filter;
		});
		return { shown, counts };
	}, [sessions, filter, showHidden, query]);

	const sections = useMemo(() => sessionSections(shown, groups ?? [], tasks, sort, grouping, ''),
		[shown, groups, tasks, sort, grouping]);

	const scroller = useRef<HTMLDivElement>(null);
	// 묶음마다 아래 여백(mb-5 = 20px)이 있다. 카드 사이 간격 gap-3 = 12px.
	const grid = useFillGrid(scroller, sections.map(section => section.items.length), 12, sections.length * 20);

	const toggle = (id: string) => {
		const session = sessions.find(item => item.id === id);
		if (!selected.includes(id) && session && !canAssign(session)) {
			toast(isHelperSession(session) ? '도우미는 일괄 지시에 고를 수 없습니다' : '리뷰어는 리뷰 말고 다른 일을 맡지 않아 일괄 지시에 고를 수 없습니다', 'error');
			return;
		}
		setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
	};

	return (
		<div className="flex h-full min-w-0">
			<div className="flex min-w-0 flex-1 flex-col">
				<Header counts={counts} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} showHidden={showHidden} setShowHidden={setShowHidden}>
					{sortSelect}{groupSelect}
				</Header>
				<div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 [scrollbar-gutter:stable]">
					{/* 질문함 높이만큼 카드 자리에서 뺀다. flow-root 로 안쪽 여백까지 잰다. */}
					<div data-fill-extra className="flow-root"><QuestionInbox /></div>
					<LayoutGroup>
						{sections.map(section => (
							<section key={section.id || 'loose'} className="mb-5">
								{section.name && <div data-fill-extra className="mb-2 text-[11.5px] font-semibold uppercase tracking-wide text-faint">{section.name} <span className="font-normal">{section.items.length}</span></div>}
								<motion.div
									layout
									className="grid gap-3"
									style={{
										// 카드가 적으면 빈 자리를 가득 채우고, 많으면 최소 크기에서 멈추고 아래로 넘긴다.
										gridTemplateColumns: grid.columns ? `repeat(${grid.columns}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(100%, ${CARD_MIN_WIDTH}px), 1fr))`,
										gridAutoRows: `minmax(${grid.rowHeight}px, auto)`,
									}}
								>
									<AnimatePresence initial={false} mode="popLayout">
										{section.items.map(session => (
											<AgentCard key={session.id} session={session} selected={selected.includes(session.id)} selecting={selected.length > 0} onToggleSelect={() => toggle(session.id)} />
										))}
									</AnimatePresence>
								</motion.div>
							</section>
						))}
					</LayoutGroup>
					{ready && !shown.length && (
						<Empty icon={Users} title={sessions.length ? '조건에 맞는 세션이 없습니다' : '아직 세션이 없습니다'}>
							{sessions.length ? <button type="button" className="text-accent underline" onClick={() => { setQuery(''); setFilter('all'); setShowHidden(sessions.every(session => session.hidden)); }}>검색과 필터 초기화</button> : <>아래에 할 일을 적으면 알아서 세션을 만들어 맡기고, <button type="button" className="text-accent underline" onClick={() => openNewSession()}>직접 만들 수도</button> 있습니다.</>}
						</Empty>
					)}
				</div>
				<CommandBar selected={selected} clearSelection={() => setSelected([])} sessions={sessions} />
			</div>
			<motion.aside initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, ease: EASE }} style={{ width: panel.width }} className="relative hidden shrink-0 flex-col border-l border-line bg-bg pt-3 xl:flex">
			{panel.handle}
				<div className="drag -mt-3 mb-1 flex h-12 items-center px-4 text-[13px] font-semibold">보고</div>
				<ReportFeed dense />
			</motion.aside>
		</div>
	);
}
