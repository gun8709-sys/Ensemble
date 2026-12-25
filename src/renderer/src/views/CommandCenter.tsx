// 관리창: 하고 있는 일감을 한눈에 보고, 지시하고, 답하고, 보고를 받는다. 세션은 일감 카드 안에만 나온다.

import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { ChevronDown, CircleDot, ClipboardCheck, Inbox, KanbanSquare, LayoutGrid, Layers, Plus, Search, Send, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDispatchPlan } from '@core/sessionDispatch';
import { type IProviderOptions, type ISessionAttachment, type ISessionHubSession, SessionKind } from '@core/sessionHub';
import { canInstruct, inTaskBoardFilter, type ITaskBoardCard, matchesTaskBoard, sortTaskBoard, taskBoard, type TaskBoardFilter, taskBoardSorts } from '@core/taskBoard';
import { mentionedTaskKeys } from '@core/taskFlow';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { Menu, Tip } from '../components/Floating';
import { ModuleSlot } from '../components/ModuleSlot';
import { TASK_STATUS } from '../components/TaskActions';
import { Chip, EASE, Empty, IconButton, KindGlyph, Segmented } from '../components/ui';
import { defaultNewSettings, fitNewSettings, type INewSessionSettings, NewSessionSettings } from '../components/SettingSelect';
import { dropAttachments } from '../lib/attachments';
import { useDraft } from '../lib/drafts';
import { useFillGrid } from '../lib/fillGrid';
import { hub } from '../lib/engine';
import { cx, oneLine } from '../lib/format';
import { useSessions, useWide } from '../lib/hooks';
import { navigate } from '../lib/nav';
import { moduleOn, useModule } from '../lib/modules';
import { pickedFiles, withPicks } from '../lib/openPicks';
import { attempt, getState, toast, useStore } from '../lib/store';
import { useListChoice } from '../components/useListChoice';
import { isHelperSession } from '../lib/sessionListSort';
import { Attention } from './Attention';
import { openNewSession } from './NewSession';
import { usePanelWidth } from '../components/usePanelWidth';
import { isFeedReport, ReportFeed } from './Reports';
import { cannotInstruct, cardLabel, TaskCard, taskCardHeight } from './TaskCard';

function canAssign(session: ISessionHubSession): boolean {
	return !session.reviewer && !isHelperSession(session);
}

/** 고른 일감의 지금 모습. */
interface IPick {
	readonly card: ITaskBoardCard;
	/** 지금 지시를 받을 수 없는 까닭. */
	readonly blocked?: string;
}

/**
 * 골라 둔 카드의 지금 모습. 준비 중이던 카드가 그사이 일감이 되었으면 그 일감 카드로 잇고, 일감 없이 답만 하고 쉬면 그 세션이 그대로 받는다.
 * 지시할 수 없게 되어도 빼지 않고 까닭을 단다. 빼면 쓰던 지시가 알아서 고른 다른 세션으로 간다.
 */
function currentPick(cards: readonly ITaskBoardCard[], sessions: readonly ISessionHubSession[], picked: ITaskBoardCard): IPick {
	const card = cards.find(item => item.id === picked.id) ?? (picked.issueKey ? undefined : cards.find(item => item.mainId === picked.mainId));
	if (card) {
		return { card, blocked: canInstruct(card) ? undefined : card.mainId ? '담당이 일감을 놓음' : '맡은 세션이 없음' };
	}
	if (picked.issueKey) {
		return { card: picked, blocked: '끝났거나 뺀 일감' };
	}
	return { card: picked, blocked: sessions.some(session => session.id === picked.mainId) ? undefined : '지운 세션' };
}

/** 골라 둔 카드들의 지금 모습. 준비 중이던 카드가 일감이 되면 ID 가 바뀌므로 새 카드로 바꿔 둔다. 바꾸지 않으면 다시 눌러도 풀리지 않고 두 번 골라진다. */
function usePicks(cards: readonly ITaskBoardCard[], sessions: readonly ISessionHubSession[], picked: readonly ITaskBoardCard[], setPicked: (cards: readonly ITaskBoardCard[]) => void): readonly IPick[] {
	const picks = useMemo(() => picked.map(card => currentPick(cards, sessions, card)), [cards, sessions, picked]);
	useEffect(() => {
		if (picks.some(({ card }, index) => card.id !== picked[index].id)) {
			setPicked([...new Map(picks.map(({ card }) => [card.id, card])).values()]);
		}
	}, [picks, picked, setPicked]);
	return picks;
}

/** 쓰던 지시를 받을 곳. 쓰던 글은 다른 화면에 다녀와도 남으므로(useDraft) 함께 남긴다. 남기지 않으면 그 글이 알아서 고른 다른 세션으로 간다. */
let kept: { readonly selected: readonly ITaskBoardCard[]; readonly chosen: readonly ITaskBoardCard[] } = { selected: [], chosen: [] };

interface IHeaderProps {
	readonly counts: Record<TaskBoardFilter, number>;
	readonly query: string;
	readonly setQuery: (value: string) => void;
	readonly filter: TaskBoardFilter;
	readonly setFilter: (filter: TaskBoardFilter) => void;
	readonly sortSelect: React.ReactNode;
	/** 창이 좁아 보고 칸을 여닫아야 할 때만 준다. */
	readonly reports?: { readonly open: boolean; readonly unread: number; readonly toggle: () => void };
}

// 일하는 세션·질문·프로세스·세션 버스·멈춘 일·AI 사용량은 모든 화면 위에 고정된 상태 띠(components/StatusBar)에 있다.
function Header({ counts, query, setQuery, filter, setFilter, sortSelect, reports }: IHeaderProps) {
	return (
		<div className="drag @container flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
			<div className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[15px] font-semibold"><LayoutGrid size={17} className="text-accent" />관리창</div>
			<div className="no-drag flex h-8 min-w-36 flex-1 items-center gap-2 rounded-lg border border-line bg-sunken px-2 text-muted focus-within:border-accent focus-within:bg-panel">
				<Search size={14} className="shrink-0" />
				<input aria-label="일감, 세션, 작업, 폴더 검색" placeholder="일감 · 세션 · 작업 · 폴더 검색" value={query}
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
			<div className="no-drag flex items-center gap-2">{sortSelect}</div>
			<Segmented<TaskBoardFilter> value={filter} onChange={setFilter} options={[
				{ value: 'all', label: <><Layers size={13} /><span className="hidden @min-[620px]:inline">전체</span>{counts.all}</>, tip: '모든 일감' },
				{ value: 'doing', label: <><CircleDot size={13} /><span className="hidden @min-[620px]:inline">진행</span>{counts.doing}</>, tip: '하고 있는 일감 (준비 중·예정·보류 포함)' },
				{ value: 'review', label: <><ClipboardCheck size={13} /><span className="hidden @min-[620px]:inline">검토</span>{counts.review}</>, tip: '다 되어 검토를 기다리는 일감' },
			]} />
			<div className="no-drag flex items-center gap-1">
				{reports && <IconButton icon={Inbox} label={reports.open ? '보고 닫기' : `보고 보기${reports.unread ? ` · 새 보고 ${reports.unread}개` : ''}`} active={reports.open} badge={reports.unread} aria-expanded={reports.open} onClick={reports.toggle} />}
				<ModuleSlot name="centerAction" />
				<IconButton icon={Plus} label="새 세션" tone="accent" onClick={() => openNewSession()} />
			</div>
		</div>
	);
}

/** 글에 이 일감이 아닌 다른 일감의 키가 적혀 있다. */
function mentionsOther(card: ITaskBoardCard, text: string): boolean {
	const { tasks } = getState();
	return mentionedTaskKeys(text).some(key => key !== card.issueKey && tasks.some(task => task.issueKey === key));
}

/** 담당 세션이 지금 그 일감을 들고 있다. 완료했다가 되돌린 일감의 담당은 마지막으로 일한 세션일 뿐 들고 있지 않다. */
function holdsTask(card: ITaskBoardCard, sessions: readonly ISessionHubSession[]): boolean {
	return !card.issueKey || sessions.find(session => session.id === card.mainId)?.issueKey === card.issueKey;
}

/** 담당 세션이 지금 그 일감을 들고 있지 않거나 글에 다른 일감이 적혀 있으면 글머리에 일감 키를 붙인다. 붙이지 않으면 새 일감이 되거나, 담당이 글에 적힌 일감으로 옮겨 간다. */
function addressed(card: ITaskBoardCard, sessions: readonly ISessionHubSession[], text: string): string {
	return !card.issueKey || (holdsTask(card, sessions) && !mentionsOther(card, text)) ? text : `[${card.issueKey}] ${text}`.trim();
}

/** 글을 받지 못한 일감과 까닭. */
interface IUnsent {
	readonly card: ITaskBoardCard;
	readonly error: string;
}

/** 검토 중인 일감의 담당에게 피드백을 보낸다. 일감은 진행으로 돌아간다. 일감 상세의 피드백 칸과 같은 길이다. */
async function sendReviewFeedback(card: ITaskBoardCard, text: string, attachments: readonly ISessionAttachment[]): Promise<void> {
	const id = card.mainId!;
	const answers = pickedFiles(id, text);
	await hub.sendBetweenSessions(undefined, id, withPicks(id, text), card.issueKey, [...attachments, ...answers]);
	dropAttachments(answers);
}

/**
 * 고른 일감들의 담당 세션에 같은 글을 보내고, 받지 못한 일감을 돌려준다. 검토 중인 일감에는 피드백으로 간다.
 * 지시는 글이 같은 것끼리 한 번에 보낸다. 한 세션이 여러 일감을 맡고 있으면 일감 키가 붙어 글이 다르므로 일감마다 따로 간다.
 */
async function instruct(cards: readonly ITaskBoardCard[], sessions: readonly ISessionHubSession[], text: string, attachments: readonly ISessionAttachment[]): Promise<readonly IUnsent[]> {
	const unsent: IUnsent[] = [];
	/** 하나를 보낸다. 실패해도 나머지 일감에는 보낸다. */
	const one = (card: ITaskBoardCard, work: Promise<unknown>) => work.then(() => undefined, (error: Error) => { unsent.push({ card, error: error.message }); });
	const byText = new Map<string, ITaskBoardCard[]>();
	// 같은 세션에 두 글이 한꺼번에 들어가지 않게 차례로 보낸다.
	for (const card of cards) {
		if (card.status === 'review') {
			await one(card, sendReviewFeedback(card, text, attachments));
			continue;
		}
		const body = addressed(card, sessions, text);
		byText.set(body, [...(byText.get(body) ?? []), card]);
	}
	for (const [body, group] of byText) {
		if (moduleOn('broadcast')) {
			await hub.broadcast(group.map(card => card.mainId!), body, attachments).then(({ failed }) => {
				for (const card of group) {
					const miss = failed.find(item => item.id === card.mainId);
					if (miss) { unsent.push({ card, error: miss.error }); }
				}
			}, (error: Error) => { unsent.push(...group.map(card => ({ card, error: error.message }))); });
			continue;
		}
		// 한꺼번에 보내는 기능이 꺼져 있으면 담당마다 맡긴다.
		for (const card of group) {
			await one(card, hub.dispatch(body, card.mainId, undefined, attachments));
		}
	}
	return unsent;
}

/** 보낸 뒤의 알림. 검토 중이던 일감에는 지시가 아니라 피드백이 갔다. */
function sentNote(cards: readonly ITaskBoardCard[]): string {
	const reviews = cards.filter(card => card.status === 'review');
	const others = cards.length - reviews.length;
	return [
		reviews.length && `${reviews.length === 1 ? cardLabel(reviews[0]) : `일감 ${reviews.length}개`} 담당에게 검토 피드백을 보냈습니다`,
		others && `일감 ${others}개의 담당에게 지시했습니다`,
	].filter(Boolean).join(' · ');
}

/** 지시 입력. 고른 일감이 있으면 그 담당들에게 (검토 중인 일감에는 피드백으로), 없으면 새 세션에 맡긴다 (글에서 일감이나 세션을 콕 집었으면 그 세션). */
function CommandBar({ selected, setSelected, cards, input }: { selected: readonly IPick[]; setSelected: (cards: readonly ITaskBoardCard[]) => void; cards: readonly ITaskBoardCard[]; input: React.RefObject<HTMLTextAreaElement | null> }) {
	const sessions = useSessions();
	/** 받을 세션을 알아서 고르는 기능. 꺼져 있으면 일감을 골라야 보낼 수 있다. */
	const auto = useModule('dispatch');
	const [text, setText, clear] = useDraft('command');
	const defaultsKey = useStore(state => JSON.stringify(state.snapshot?.sessionDefaults));
	const routingKey = useStore(state => JSON.stringify(state.snapshot?.usageRouting));
	const [preview, setPlan] = useState<IDispatchPlan | undefined>();
	const plan = preview?.sessionId && !sessions.some(session => session.id === preview.sessionId && canAssign(session)) ? undefined : preview;
	/** 메뉴에서 고른 일감 하나. 카드를 고르면(selected) 그쪽이 앞선다. */
	const [chosen, setChosen] = useState(kept.chosen);
	const [sending, setSending] = useState(false);
	const { attachments, remove: removeAttachment, open: openAttachment, clear: clearAttachments, pick: pickAttachments, onPaste, dropProps, dragging } = useAttachments('command');
	const [chosenPick] = usePicks(cards, sessions, chosen, setChosen);
	const chosenCard = chosenPick?.card;
	/** 보낼 글이 검토 피드백이 되는 일감 수. */
	const receivers = selected.length ? selected.map(pick => pick.card) : chosenCard ? [chosenCard] : [];
	const reviews = receivers.filter(card => card.status === 'review').length;
	const feedbackOnly = reviews > 0 && reviews === receivers.length;
	useEffect(() => {
		kept = text.trim() ? { selected: selected.map(pick => pick.card), chosen } : { selected: [], chosen: [] };
	}, [text, selected, chosen]);
	// 새 세션이 받을 지시면 그 세션의 모델·생각 깊이·권한을 미리 고른다. 고른 값은 지시를 보내기 전까지 AI 마다 남는다.
	// 지시에 "코덱스로" 처럼 AI 를 말하면 새 세션은 그 AI 로 만들어지므로, 그 AI 의 목록을 보인다.
	const [newOptions, setNewOptions] = useState<Partial<Record<SessionKind, { readonly options: IProviderOptions; readonly modelKey?: string }>>>({});
	const [newSettings, setNewSettings] = useState<Partial<Record<SessionKind, INewSessionSettings>>>({});
	const makesNew = !selected.length && !chosenCard && plan?.route === 'new';
	const newKind = plan?.kind === SessionKind.Codex ? SessionKind.Codex : SessionKind.Claude;
	const modelKey = useStore(state => state.snapshot?.modelKeys?.[newKind]);
	const loaded = newOptions[newKind];
	const kindOptions = loaded?.options;
	const kindSettings = newSettings[newKind];

	useEffect(() => {
		if (!auto || selected.length || !text.trim()) {
			setPlan(undefined);
			return;
		}
		let active = true;
		setPlan(undefined);
		const timer = setTimeout(() => {
			void hub.planDispatch(text).then(value => { if (active) { setPlan(value); } }, () => undefined);
		}, 350);
		return () => { active = false; clearTimeout(timer); };
	}, [auto, text, selected.length, routingKey, defaultsKey]);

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
		if (!value && (!selected.length || reviews)) {
			// 누구에게 맡길지는 지시 글로 정한다. 첨부만으로는 맡기지 않는다. 검토 피드백도 글이 있어야 한다.
			toast(reviews ? '첨부와 함께 피드백을 적으세요' : '첨부와 함께 할 일을 적으세요', 'error');
			input.current?.focus();
			return;
		}
		if (!auto && !selected.length && !chosenCard) {
			toast('지시를 받을 일감을 고르세요. 알아서 맡기기 기능이 꺼져 있습니다', 'error');
			return;
		}
		const targets = selected.length ? selected : chosenPick ? [chosenPick] : [];
		const blocked = targets.filter(pick => pick.blocked);
		if (blocked.length) {
			toast(`보내지 않았습니다. ${blocked.map(pick => `${cardLabel(pick.card)} ${pick.blocked}`).join(', ')} — 빼거나 다른 일감을 고르세요`, 'error');
			return;
		}
		setSending(true);
		// 글에 다른 일감이 적혀 있으면 hub.dispatch 는 담당을 그 일감으로 옮긴다. 일감을 골라 시킨 말은 고른 일감에 남아야 한다.
		if (selected.length || (chosenCard && (!auto || reviews || mentionsOther(chosenCard, value)))) {
			const cards = targets.map(pick => pick.card);
			const unsent = await attempt(instruct(cards, sessions, value, attachments), reviews ? '피드백을 보내지 못했습니다' : '지시하지 못했습니다');
			if (unsent) {
				// 전하지 못한 곳이 있으면 쓴 글을 지우지 않고 그 일감만 고른 채로 둔다. 고쳐서 다시 보낼 수 있다.
				const rest = unsent.map(item => item.card);
				const sent = cards.filter(card => !rest.includes(card));
				if (!rest.length) {
					clear();
					clearAttachments(attachments);
				}
				(selected.length ? setSelected : setChosen)(rest);
				// 보내는 사이 다른 화면으로 갔으면 위에서 바꾼 상태는 버려진다. 돌아왔을 때 이미 받은 일감이 다시 골라지지 않게 남겨 둔 것도 바꾼다.
				kept = !rest.length ? { selected: [], chosen: [] } : selected.length ? { selected: rest, chosen } : { selected: [], chosen: rest };
				toast(rest.length ? `${sent.length}곳에 전함, ${rest.length}곳 실패 — ${unsent.map(item => `${cardLabel(item.card)}: ${item.error}`).join(' / ')}` : sentNote(sent), rest.length ? 'error' : 'ok');
			}
		} else {
			const latest = chosenCard ? undefined : plan ?? await hub.planDispatch(value).catch(() => undefined);
			const settings = latest?.route === 'new' ? newSettings[latest.kind === SessionKind.Codex ? SessionKind.Codex : SessionKind.Claude] : undefined;
			const result = await attempt(hub.dispatch(chosenCard ? addressed(chosenCard, sessions, value) : value, chosenCard?.mainId, settings, attachments), '맡기지 못했습니다');
			if (result) {
				clear();
				clearAttachments(attachments);
				setNewSettings({});
				setNewOptions({});
				setChosen([]);
				kept = { selected: [], chosen: [] };
				toast(`${chosenCard ? `${cardLabel(chosenCard)} 담당` : result.sessionName}에게 맡겼습니다${result.settingsNote ? ` · ${result.settingsNote}` : ''}`, 'ok');
			}
		}
		setSending(false);
	};

	const pickItems = [
		...(auto ? [{ icon: Sparkles, label: '알아서 맡기기', onSelect: () => setChosen([]) }, 'divider' as const] : []),
		...cards.filter(canInstruct).slice(0, 30).map(card => ({ icon: TASK_STATUS[card.status].icon, label: [card.issueKey, card.title].filter(Boolean).join(' · '), onSelect: () => { setChosen([card]); input.current?.focus(); } })),
	];
	/** 알아서 고른 세션이 하는 일감. 세션 이름 대신 일감으로 보인다. 들고 있지 않은 일감이면 보낸 지시가 새 일감이 되므로 세션 이름을 보인다. */
	const planCard = plan?.sessionId ? cards.find(card => card.mainId === plan.sessionId && holdsTask(card, sessions)) : undefined;

	return (
		<div className="@container/bar shrink-0 px-5 pb-4 pt-2">
			<div {...dropProps} className={cx('grad-focus glass rounded-2xl border bg-panel shadow-lg shadow-black/[0.03]', dragging ? 'border-accent' : 'border-line')}>
				<div className="flex min-h-8 flex-wrap items-center gap-1.5 px-3 pt-2 text-[11.5px]">
					{selected.length ? (
						<>
							<span className="shrink-0 text-muted">{feedbackOnly ? '검토 피드백' : '받는 일감'}</span>
							{selected.map(({ card, blocked }) => (
								<Chip key={card.id} tone={blocked ? 'warn' : 'accent'} className={blocked ? 'max-w-80' : 'max-w-56'}>
									{card.issueKey && <span className="font-mono">{card.issueKey}</span>}<span className="truncate" title={card.title}>{card.title}</span>
									{blocked ? <span className="shrink-0">· {blocked}</span> : !feedbackOnly && card.status === 'review' && <span className="shrink-0">· 피드백</span>}
									{blocked && <Tip label="이 일감 빼기"><button type="button" aria-label={`${cardLabel(card)} 빼기`} onClick={() => { setSelected(selected.flatMap(pick => pick.card.id === card.id ? [] : [pick.card])); input.current?.focus(); }} className="shrink-0 hover:text-fg"><X size={12} /></button></Tip>}
								</Chip>
							))}
							<IconButton icon={X} size="xs" label="고른 일감 풀기" onClick={() => setSelected([])} />
						</>
					) : (
						<Menu items={pickItems} placement="top">
							<button type="button" aria-label="지시를 받을 일감 고르기" className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 text-muted transition-colors hover:bg-sunken hover:text-fg">
								<Sparkles size={13} className="shrink-0 text-accent" />
								{chosenCard ? <><span className="truncate font-medium text-fg">{[chosenCard.issueKey, chosenCard.title].filter(Boolean).join(' · ')}</span>{chosenPick.blocked ? <span className="shrink-0 font-medium text-warn">· {chosenPick.blocked}</span> : reviews > 0 && <span className="shrink-0 font-medium text-accent">· 피드백</span>}</>
									: plan ? <span className="inline-flex min-w-0 items-center gap-1">→ {plan.kind && <KindGlyph kind={plan.kind} size={11} />}<span className="truncate font-medium text-fg">{planCard ? [planCard.issueKey, planCard.title].filter(Boolean).join(' · ') : makesNew ? `새 세션 "${plan.sessionName}"` : plan.sessionName}</span> <span className="shrink-0 text-faint @max-[36rem]/bar:hidden">· {oneLine(plan.reason, 60)}</span></span>
										: <span className="truncate">{auto ? '새 세션에 맡김' : '지시를 받을 일감 고르기'}</span>}
								<ChevronDown size={12} className="shrink-0" />
							</button>
						</Menu>
					)}
					{makesNew && kindOptions && kindSettings && (
						<span className="ml-auto inline-flex items-center gap-0.5">
							<NewSessionSettings options={kindOptions} value={kindSettings} onChange={value => setNewSettings(current => ({ ...current, [newKind]: value }))} />
						</span>
					)}
				</div>
				<AttachmentStrip attachments={attachments} onOpen={openAttachment} onRemove={removeAttachment} />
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
						placeholder={feedbackOnly ? `수정할 내용 입력 · 보내면 ${reviews > 1 ? `일감 ${reviews}개가 ` : ''}진행으로 전환` : selected.length ? `일감 ${selected.length}개의 담당에게 한꺼번에 ${reviews ? '전달 · 검토 중인 일감에는 피드백' : '지시'}` : chosenCard ? '이 일감의 담당에게 지시' : '무엇을 맡길까요?  (Enter 보내기 · Shift+Enter 줄바꿈)'}
						className="selectable max-h-56 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-[13.5px] outline-none placeholder:text-faint"
					/>
					<IconButton icon={Send} label={feedbackOnly ? '피드백 보내기' : selected.length ? '고른 일감에 지시' : '맡기기'} tone="accent" size="md" disabled={(!text.trim() && !attachments.length) || sending} onClick={() => void send()} />
				</div>
			</div>
		</div>
	);
}

const REPORTS_OPEN_KEY = 'ensemble.center.reportsOpen';
const REPORTS_SEEN_KEY = 'ensemble.center.reportsSeen';

/** 보고 칸. 넓은 창에서는 늘 보이고, 좁은 창에서는 머리의 단추로 여닫는다. 닫혀 있는 동안 온 보고 수를 센다. */
function useReportPanel() {
	const wide = useWide(1280);
	const [open, setOpen] = useState(() => localStorage.getItem(REPORTS_OPEN_KEY) === '1');
	const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem(REPORTS_SEEN_KEY)) || Date.now());
	const visible = wide || open;
	const latest = useStore(state => state.reports.find(isFeedReport)?.ts ?? 0);
	const unread = useStore(state => visible ? 0 : state.reports.filter(report => report.ts > seenAt && isFeedReport(report)).length);
	useEffect(() => {
		const seen = Math.max(seenAt, latest);
		if (visible && seen !== seenAt) {
			setSeenAt(seen);
		}
		localStorage.setItem(REPORTS_SEEN_KEY, String(visible ? seen : seenAt));
	}, [visible, latest, seenAt]);
	const toggle = () => {
		localStorage.setItem(REPORTS_OPEN_KEY, open ? '0' : '1');
		setOpen(!open);
	};
	return { wide, visible, unread, toggle };
}

export function CommandCenter() {
	const panel = usePanelWidth('reports');
	const reports = useReportPanel();
	const auto = useModule('dispatch');
	const many = useModule('broadcast');
	const instructing = auto || many;
	const sessions = useSessions();
	const tasks = useStore(state => state.tasks);
	const ready = useStore(state => state.ready);
	const [sort, sortSelect] = useListChoice('board.taskOrder', taskBoardSorts, 'created', '일감 정렬');
	const [query, setQuery] = useState('');
	const [filter, setFilter] = useState<TaskBoardFilter>('all');
	const [selected, setSelected] = useState(kept.selected);
	const input = useRef<HTMLTextAreaElement>(null);

	const cards = useMemo(() => taskBoard(tasks, sessions), [tasks, sessions]);
	const { shown, counts } = useMemo(() => {
		const found = query.trim() ? cards.filter(card => matchesTaskBoard(card, query)) : cards;
		return {
			shown: sortTaskBoard(found.filter(card => inTaskBoardFilter(card, filter)), sort),
			counts: { all: found.length, doing: found.filter(card => inTaskBoardFilter(card, 'doing')).length, review: found.filter(card => inTaskBoardFilter(card, 'review')).length },
		};
	}, [cards, filter, query, sort]);

	/** 빈 화면에 알릴 세션 수. 숨긴 세션은 대화 목록에도 나오지 않으므로 세지 않는다. */
	const resting = sessions.filter(session => !session.hidden).length;
	const picks = usePicks(cards, sessions, selected, setSelected);
	/** 고르기 함수가 바뀌면 카드가 모두 다시 그려지므로(TaskCard 의 memo) 지금 고른 것을 ref 로 본다. */
	const latest = useRef(picks);
	useEffect(() => { latest.current = picks; }, [picks]);

	const toggle = useCallback((card: ITaskBoardCard) => {
		if (latest.current.some(pick => pick.card.id === card.id)) {
			setSelected(latest.current.flatMap(pick => pick.card.id === card.id ? [] : [pick.card]));
		} else if (canInstruct(card)) {
			// 받을 수 없게 된 일감은 다른 일감을 고르면 뺀다.
			setSelected([...latest.current.flatMap(pick => pick.blocked ? [] : [pick.card]), card]);
			if (card.status === 'review') {
				// 검토 중인 일감을 체크하는 것은 피드백을 쓰려는 것이다.
				input.current?.focus();
			}
		} else {
			toast(cannotInstruct(card), 'error');
		}
	}, []);
	const instructCard = useCallback((card: ITaskBoardCard) => {
		if (!latest.current.some(pick => pick.card.id === card.id)) {
			toggle(card);
		}
		input.current?.focus();
	}, [toggle]);

	const scroller = useRef<HTMLDivElement>(null);
	// 카드 사이 간격 gap-3 = 12px, 격자 아래 여백 mb-5 = 20px.
	const grid = useFillGrid(scroller, width => shown.map(card => taskCardHeight(card, width)), 12, 20);

	return (
		<div className="flex h-full min-w-0">
			<div className="flex min-w-0 flex-1 flex-col">
				<Header counts={counts} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} sortSelect={sortSelect}
					reports={reports.wide ? undefined : { open: reports.visible, unread: reports.unread, toggle: reports.toggle }} />
				<div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 [scrollbar-gutter:stable]">
					{/* ‘확인할 것’ 높이만큼 카드 자리에서 뺀다. flow-root 로 안쪽 여백까지 잰다. */}
					<div data-fill-extra className="flow-root"><Attention cards={cards} /></div>
					<LayoutGroup>
						<motion.div
							layout
							// relative: 사라지는 카드(popLayout)가 넘긴 만큼 미끄러지지 않고 제자리에서 흐려지게 한다.
							className="relative mb-5 grid gap-3"
							style={{
								// 카드가 적으면 빈 자리를 채우고, 많으면 최소 크기에서 멈추고 아래로 넘긴다.
								gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`,
								gridTemplateRows: grid.rows.map(height => `minmax(${height}px, auto)`).join(' '),
							}}
						>
							<AnimatePresence initial={false} mode="popLayout">
								{shown.map((card, index) => (
									<motion.div
										key={card.id}
										layout="position"
										className="flex min-w-0"
										initial={{ opacity: 0, y: 10, scale: 0.98 }}
										animate={{ opacity: 1, y: 0, scale: 1 }}
										exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
										transition={{ duration: 0.26, ease: EASE }}
									>
										<TaskCard card={card} width={grid.cardWidth} height={grid.rows[Math.floor(index / grid.columns)]} selected={instructing && picks.some(pick => pick.card.id === card.id)} selecting={instructing && picks.length > 0} instructing={instructing} onToggle={toggle} onInstruct={instructCard} />
									</motion.div>
								))}
							</AnimatePresence>
						</motion.div>
					</LayoutGroup>
					{ready && !shown.length && (cards.length ? (
						<Empty icon={Search} title="조건에 맞는 일감이 없습니다">
							<button type="button" className="text-accent underline" onClick={() => { setQuery(''); setFilter('all'); }}>검색과 거르기 초기화</button>
						</Empty>
					) : (
						<Empty icon={KanbanSquare} title="하고 있는 일감이 없습니다">
							{auto ? '아래에 할 일을 적으면 새 세션이 맡고, 여기에 일감 카드가 생깁니다.' : '새 세션을 만들어 일을 시키면 여기에 일감 카드가 생깁니다.'}
							{resting > 0 && <><br />쉬는 세션 {resting}개는 <button type="button" className="text-accent underline" onClick={() => navigate({ name: 'chat' })}>대화</button>에서, 끝난 일감은 <button type="button" className="text-accent underline" onClick={() => navigate({ name: 'tasks' })}>AI일감</button>에서 봅니다.</>}
						</Empty>
					))}
				</div>
				{instructing && <CommandBar selected={picks} setSelected={setSelected} cards={cards} input={input} />}
			</div>
			{reports.visible && (
				<motion.aside initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, ease: EASE }} style={{ width: panel.width }} className="relative flex shrink-0 flex-col border-l border-line bg-bg">
					{panel.handle}
					<div className="drag flex h-12 shrink-0 items-center gap-2 px-4 text-[13px] font-semibold"><Inbox size={15} className="text-accent" /><span className="flex-1">보고</span>{!reports.wide && <IconButton icon={X} label="보고 닫기" onClick={reports.toggle} />}</div>
					<ReportFeed dense />
				</motion.aside>
			)}
		</div>
	);
}
