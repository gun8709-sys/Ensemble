// 대화: 왼쪽에 세션 목록, 오른쪽에 고른 세션과의 대화.

import { AnimatePresence, motion } from 'motion/react';
import {
	ArrowDown, ArrowRightLeft, Brain, Check, ChevronRight, Cpu, Clock, CopyCheck, Eye, EyeOff, FileText, FolderOpen, Globe, Info, ListChecks, Loader2, Zap, MessagesSquare,
	MoreHorizontal, Paperclip, Pencil, Plus, Search, Send, ShieldAlert, ShieldCheck, Square, SquareTerminal, Trash2, TriangleAlert, Wrench, XCircle,
} from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { IProviderOptions, ISessionHubSession, IToolEntry, ITask, SessionEntry } from '@core/sessionHub';
import { ApproveButton, useSessionReview } from '../components/ApproveTask';
import { ContextMenu, Menu } from '../components/Floating';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { Markdown } from '../components/Markdown';
import { ReviewerMark } from '../components/ReviewerDialog';
import { KeepAwakeToggle } from '../components/SleepIcons';
import { openVideoViewer } from '../components/VideoViewer';
import { isModelPath, isVideoPath } from '../lib/localFiles';
import { openModelViewer } from '../components/ModelViewer';
import { attachmentImage, type IViewerImage, ZoomableImage } from '../components/ImageViewer';
import { OPEN_PERMISSIONS, SettingSelect } from '../components/SettingSelect';
import { Chip, EASE, Empty, IconButton, KindGlyph, STATE_LABEL, StateDot } from '../components/ui';
import { ContextMeter, openLoginGuide, ProviderBadge, useProvider } from '../components/Usage';
import { useModule } from '../lib/modules';
import { queueLabel, quickLabel, useQuickReplyDefault } from '../lib/quickReply';
import { useDraft } from '../lib/drafts';
import { hub, native } from '../lib/engine';
import { cx, folderLabel, formatClock, formatDuration } from '../lib/format';
import { wordRanges } from '../lib/foundWords';
import { FIND_KEY, useFindKey, useNow, useSession, useSessions } from '../lib/hooks';
import { effortsFor, sessionModelChoices } from '../lib/models';
import { clearFound, foundIn, navigate, openChat } from '../lib/nav';
import { dropAttachments } from '../lib/attachments';
import { pickedFiles, withPicks } from '../lib/openPicks';
import { useListChoice } from '../components/useListChoice';
import { isHelperSession, keepReason, kindLabels, sessionSections, sortLabels } from '../lib/sessionListSort';
import { changeSessionSetting, settingPending } from '../lib/sessionSettings';
import { attempt, chatHistoryLifetime, getState, loadHistory, toast, useStore } from '../lib/store';
import { ChatFind } from './ChatFind';
import { openNewSession } from './NewSession';
import { QuestionCard } from './Question';
import { deleteSessions, renameSession, sessionMenu } from './SessionMenu';

// ---- 세션 목록 ----

/** 세션 목록의 한 줄. picked 가 있으면 여러 세션을 고르는 중이라 누르면 골라진다. */
function SessionRow({ session, active, picked, onPick }: { session: ISessionHubSession; active: boolean; picked?: boolean; onPick: (id: string) => void }) {
	return (
		<ContextMenu items={() => sessionMenu(session)}>
		<button
			type="button"
			aria-pressed={picked}
			onClick={event => picked !== undefined || event.ctrlKey || event.metaKey ? onPick(session.id) : openChat(session.id)}
			className={cx('group relative flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors', active ? 'text-fg' : 'text-muted hover:bg-sunken hover:text-fg', session.hidden && 'opacity-60')}
		>
			{picked !== undefined && <span className={cx('relative z-[1] flex h-4 w-4 shrink-0 items-center justify-center rounded border', picked ? 'border-accent bg-accent text-white' : 'border-line-strong')}>{picked && <Check size={11} strokeWidth={3} />}</span>}
			{active && <motion.span layoutId="chat-active" className="grad-pill absolute inset-0 rounded-lg" transition={{ duration: 0.22, ease: EASE }} />}
			<span className="relative flex items-center gap-2"><StateDot state={session.state} questions={session.pendingQuestions} /><KindGlyph kind={session.kind} size={12} /></span>
			<span className="relative min-w-0 flex-1">
				<span className="flex min-w-0 items-center gap-1">
					<span className="truncate text-[12.5px] font-medium">{session.name}</span>
					{isHelperSession(session) && <Chip tone="accent">도우미</Chip>}
					<ReviewerMark session={session} size={12} />
					{session.hidden && <EyeOff size={11} className="shrink-0" aria-label="숨긴 세션" />}
				</span>
				<span className="block truncate text-[11px] text-faint">{session.work?.task ?? session.lastActivity ?? folderLabel((session.mainFolder ?? session.cwd), session.id)}</span>
			</span>
			{session.pendingQuestions > 0 && <span className="relative rounded-full bg-warn px-1.5 text-[10px] font-semibold text-white">{session.pendingQuestions}</span>}
		</button>
		</ContextMenu>
	);
}

function SessionList({ activeId }: { activeId: string | undefined }) {
	const sessions = useSessions();
	const [query, setQuery] = useState('');
	const tasks = useStore(state => state.tasks);
	const [sort, sortSelect] = useListChoice('chat.sessionOrder', sortLabels, 'created', '세션 정렬');
	const [grouping, kindSelect] = useListChoice('chat.sessionKinds', kindLabels, 'kind', '종류별 보기');
	const [showHidden, setShowHidden] = useState(false);
	/** 한꺼번에 지우려고 고른 세션. 고르는 중이 아니면 없다. */
	const [picking, setPicking] = useState<readonly string[]>();
	const hidden = useMemo(() => sessions.filter(session => session.hidden).length, [sessions]);
	// 보고 있는 세션은 숨겼어도 목록에 둔다.
	const listed = useMemo(() => showHidden ? sessions : sessions.filter(session => !session.hidden || session.id === activeId), [sessions, showHidden, activeId]);
	const sections = useMemo(() => sessionSections(listed, tasks, sort, grouping, query),
		[listed, tasks, sort, grouping, query]);
	/** 한꺼번에 지울 수 있는 것은 지금 목록에 보이는 세션뿐이다. 고른 뒤 검색하거나 숨긴 세션을 감춰 안 보이게 된 것은 세지도 지우지도 않는다. */
	const pickable = useMemo(() => sections.flatMap(section => section.items).filter(session => !keepReason(session, sessions)), [sections, sessions]);
	const picked = useMemo(() => pickable.filter(session => picking?.includes(session.id)), [pickable, picking]);
	const unseen = useMemo(() => sessions.filter(session => picking?.includes(session.id)).length - picked.length, [sessions, picking, picked]);
	const allPicked = pickable.length > 0 && picked.length === pickable.length;
	const list = useRef<HTMLDivElement>(null);
	const choosing = !!picking;
	// 고르기를 시작하면 목록 아래에 띠가 생긴다. 맨 아래 줄을 골랐으면 띠에 가리지 않게 보이는 데까지만 올린다.
	useEffect(() => {
		if (choosing) {
			list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
		}
	}, [choosing]);
	const pick = useCallback((id: string) => {
		const all = getState().snapshot?.sessions ?? [];
		const session = all.find(item => item.id === id);
		const reason = session && keepReason(session, all);
		if (reason) {
			toast(reason, 'error');
			return;
		}
		setPicking(current => current?.includes(id) ? current.filter(item => item !== id) : [...(current ?? []), id]);
	}, []);

	return (
		<div className="flex w-64 @max-[54rem]/chat:w-52 shrink-0 flex-col border-r border-line bg-bg">
			<div className="drag flex h-12 items-center gap-1 px-3">
				<div className="flex-1 text-[13px] font-semibold">대화</div>
				{(hidden > 0 || showHidden) && <IconButton icon={showHidden ? Eye : EyeOff} label={showHidden ? '숨긴 세션 감추기' : `숨긴 세션 ${hidden}개도 보기`} active={showHidden} onClick={() => setShowHidden(!showHidden)} />}
				<IconButton icon={ListChecks} label={picking ? '그만 고르기' : '여러 세션 골라 지우기 (Ctrl+클릭)'} active={!!picking} onClick={() => setPicking(picking ? undefined : [])} />
				<IconButton icon={Plus} label="새 세션" onClick={() => openNewSession()} />
			</div>
			<div className="px-2 pb-2">
				<div className="flex h-8 items-center gap-1.5 rounded-lg bg-sunken px-2 text-muted focus-within:ring-1 focus-within:ring-accent">
					<Search size={13} />
					<input value={query} onChange={event => setQuery(event.target.value)} placeholder="세션 찾기" className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint" />
				</div>
			</div>
			<div className="grid grid-cols-[1.2fr_1fr] gap-1.5 px-2 pb-1">
				{sortSelect}
				{kindSelect}
			</div>
			<div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
				{sections.map(section => (
					<div key={section.id || 'loose'} className="mb-2">
						{section.name && <div className="px-2 pb-1 pt-2 text-[10.5px] font-semibold tracking-wide text-faint">{section.name} · {section.items.length}</div>}
						{section.items.map(session => <SessionRow key={session.id} session={session} active={session.id === activeId} picked={picking?.includes(session.id)} onPick={pick} />)}
					</div>
				))}
				{!sections.length && <div className="px-2 py-6 text-center text-[12px] text-faint">{query ? '맞는 세션이 없습니다' : '세션이 없습니다'}</div>}
			</div>
			{/* 목록 위에 두면 나타날 때 줄이 밀려, 누르려던 세션이 다른 세션으로 바뀐다. */}
			{picking && (
				<div className="m-2 mt-1 flex items-center gap-1 rounded-lg bg-accent-soft py-1 pl-2 pr-1 text-[12px]">
					<span className="min-w-0 flex-1 truncate font-medium text-accent">{picked.length}개 고름{unseen > 0 && ` · 안 보이는 ${unseen}개는 빼고`}</span>
					<IconButton icon={CopyCheck} size="xs" label={allPicked ? '모두 풀기' : '보이는 세션 모두 고르기'} disabled={!pickable.length} onClick={() => setPicking(allPicked ? [] : pickable.map(session => session.id))} />
					<IconButton icon={Trash2} size="xs" tone="danger" label="고른 세션 지우기" disabled={!picked.length} onClick={() => void deleteSessions(picked, left => setPicking(left.length ? left : undefined))} />
				</div>
			)}
		</div>
	);
}

// ---- 대화 항목 ----

function toolIcon(name: string) {
	if (/bash|shell|exec|command|powershell/i.test(name)) {
		return SquareTerminal;
	}
	if (/read|view|cat/i.test(name)) {
		return FileText;
	}
	if (/edit|write|patch|apply/i.test(name)) {
		return Pencil;
	}
	if (/grep|glob|search|find/i.test(name)) {
		return Search;
	}
	if (/web|fetch|browser|http/i.test(name)) {
		return Globe;
	}
	return Wrench;
}

const ToolRow = memo(function ToolRow({ entry }: { entry: IToolEntry }) {
	const [open, setOpen] = useState(false);
	const Icon = toolIcon(entry.name);
	return (
		<div className="group">
			<button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12px] text-muted transition-colors hover:bg-sunken hover:text-fg">
				<ChevronRight size={12} className={cx('shrink-0 text-faint transition-transform duration-150', open && 'rotate-90')} />
				<Icon size={13} className="shrink-0" />
				<span title={entry.name} className="max-w-[45%] truncate font-medium text-fg/80">{entry.name}</span>
				<span title={entry.title} className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{entry.title}</span>
				{entry.status === 'running' ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" /> : entry.status === 'error' ? <XCircle size={13} className="shrink-0 text-bad" /> : <Check size={13} className="shrink-0 text-ok opacity-60" />}
			</button>
			<AnimatePresence initial={false}>
				{open && (
					<motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18, ease: EASE }} className="overflow-hidden">
						<div className="selectable ml-7 mt-1 space-y-1.5">
							{entry.input && <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-2 font-mono text-[11.5px] text-muted">{entry.input}</pre>}
							{entry.output && <pre className={cx('max-h-80 overflow-auto whitespace-pre-wrap rounded-lg p-2 font-mono text-[11.5px]', entry.status === 'error' ? 'bg-bad-soft text-bad' : 'bg-sunken text-muted')}>{entry.output}</pre>}
						</div>
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
});

function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
	const [open, setOpen] = useState(false);
	return (
		<div>
			<button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-faint hover:bg-sunken hover:text-muted">
				<Brain size={13} className={streaming ? 'animate-pulse text-accent' : ''} />
				{streaming ? '생각하는 중' : '생각'}
				<ChevronRight size={12} className={cx('transition-transform', open && 'rotate-90')} />
			</button>
			{open && <div className="ml-2 border-l-2 border-line pl-3 text-[12.5px] italic text-muted"><Markdown text={text} /></div>}
		</div>
	);
}

function WaitingActions({ sessionId, entryId, canAskNow }: { sessionId: string; entryId: string; canAskNow: boolean }) {
	const session = useSession(sessionId);
	const quickAnswer = useModule('quick-answer');
	const [pending, setPending] = useState(false);
	if (session?.state !== 'busy') {
		return null;
	}
	async function read(stop: boolean) {
		if (pending) {
			return;
		}
		setPending(true);
		try {
			await attempt(stop ? hub.interrupt(sessionId, true, entryId) : hub.askNow(sessionId, '', entryId), '메시지를 바로 읽지 못했습니다');
		} finally {
			setPending(false);
		}
	}
	return (
		<span className="inline-flex items-center gap-0.5">
			<Clock size={11} />안 읽음
			{canAskNow && quickAnswer && <IconButton size="xs" icon={Zap} label="이 글에 바로 답 받기 (하던 일은 계속)" className="text-accent" disabled={pending} onClick={() => void read(false)} />}
			<IconButton size="xs" icon={Square} tone="danger" label="하던 일을 멈추고 대기 중인 메시지 순서대로 읽기" disabled={pending} onClick={() => void read(true)} />
		</span>
	);
}

const Entry = memo(function Entry({ entry, sessionId }: { entry: SessionEntry; sessionId: string }) {
	switch (entry.type) {
		case 'user':
			return (
				<div className="flex flex-col items-end">
					<div className="mb-0.5 flex max-w-full flex-wrap items-center justify-end gap-1.5 text-[11px] text-faint">
						{entry.from && <span className="inline-flex min-w-0 items-center gap-1 text-accent"><ArrowRightLeft size={11} className="shrink-0" />{entry.from.name}</span>}
						{entry.broadcast && <Chip tone="accent">관리창 지시</Chip>}
						{entry.quick && <Chip tone="accent">바로 묻기</Chip>}
						{entry.waiting && <WaitingActions key={entry.id} sessionId={sessionId} entryId={entry.id} canAskNow={!!entry.text.trim() && !entry.attachments?.length} />}
						<span>{formatClock(entry.ts)}</span>
					</div>
					<div className={cx('selectable max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-md px-3.5 py-2 text-[13px]', entry.from ? 'bg-accent-soft' : 'grad-soft ring-1 ring-[color-mix(in_srgb,var(--g2)_22%,transparent)]')}>
						{entry.text}
						{entry.attachments?.length ? (
							<div className="mt-1.5 flex flex-wrap gap-1">
								{entry.attachments.map((attachment, index) => {
									if (attachment.path && isVideoPath(attachment.path)) {
										return <button key={index} type="button" className="truncate text-accent underline" onClick={() => openVideoViewer(attachment.path!, sessionId)}>{attachment.name}</button>;
									}
									if (attachment.path && isModelPath(attachment.path)) {
										return <button key={index} type="button" className="truncate text-accent underline" onClick={() => openModelViewer(attachment.path!, sessionId)}>{attachment.name}</button>;
									}
									const image = attachmentImage(attachment);
									return image
										? <ZoomableImage sessionId={sessionId} key={index} image={image} gallery={entry.attachments!.map(attachmentImage).filter((item): item is IViewerImage => !!item)} className="max-h-40 rounded-lg" />
										: <Chip key={index} className="max-w-full"><Paperclip size={11} className="shrink-0" /><span title={attachment.name} className="truncate">{attachment.name}</span></Chip>;
								})}
							</div>
						) : null}
					</div>
				</div>
			);
		case 'assistant':
			return (
				<div>
					{(entry.quick || entry.forwarded) && (
						<div className="mb-1 flex gap-1">
							{entry.quick && <Chip tone="accent">즉시 답</Chip>}
							{entry.forwarded && <Chip>하던 일에도 전함</Chip>}
						</div>
					)}
					<div className={cx('text-[13.5px]', entry.streaming && 'caret')}><Markdown sessionId={sessionId} text={entry.text} /></div>
				</div>
			);
		case 'thinking':
			return <Thinking text={entry.text} streaming={entry.streaming} />;
		case 'tool':
			return <ToolRow entry={entry} />;
		case 'notice': {
			const Icon = entry.level === 'error' ? XCircle : entry.level === 'warning' ? TriangleAlert : Info;
			return (
				<div className={cx('flex items-start gap-2 rounded-xl px-3 py-2 text-[12px]', entry.level === 'error' ? 'bg-bad-soft text-bad' : entry.level === 'warning' ? 'bg-warn-soft text-warn' : 'bg-sunken text-muted')}>
					<Icon size={14} className="mt-0.5 shrink-0" />
					<div className="selectable min-w-0"><Markdown sessionId={sessionId} text={entry.text} /></div>
				</div>
			);
		}
		case 'question':
			return <QuestionCard sessionId={sessionId} entry={entry} />;
		case 'result':
			return (
				<div className="flex items-center gap-2 py-1 text-[11px] text-faint">
					<span className="h-px flex-1 bg-line" />
					{entry.ok ? <Check size={12} className="text-ok" /> : <XCircle size={12} className="text-bad" />}
					<span>{entry.ok ? '끝' : '멈춤'} · {formatDuration(entry.durationMs)}</span>
					<span className="h-px flex-1 bg-line" />
				</div>
			);
		case 'handoff':
			return (
				<div className="rounded-xl border border-dashed border-line-strong px-3 py-2 text-[12px]">
					<div className="mb-1 flex items-center gap-1.5 font-medium"><ArrowRightLeft size={13} className="text-accent" />인계 · {entry.fromName} → {entry.toName}</div>
					<div className="line-clamp-6 text-muted"><Markdown sessionId={sessionId} text={entry.text} /></div>
				</div>
			);
	}
});

// ---- 입력 ----

function Composer({ session, options, review, locked, autoFocus }: { review: ITask | undefined; locked: boolean; session: ISessionHubSession; options: IProviderOptions | undefined; autoFocus: boolean }) {
	const reviewKey = review?.issueKey;
	const [text, setText, clear] = useDraft('chat:' + session.id);
	const [sending, setSending] = useState(false);
	const { attachments, remove: removeAttachment, open: openAttachment, pick: pickAttachments, onPaste, dropProps, dragging } = useAttachments('chat:' + session.id);
	const [slashIndex, setSlashIndex] = useState(0);
	const input = useRef<HTMLTextAreaElement>(null);
	const busy = session.state === 'busy';
	const provider = useProvider(session.kind);
	const blocked = provider && (!provider.installed || provider.loggedIn === false);

	useEffect(() => {
		if (autoFocus) {
			input.current?.focus();
		}
	}, [session.id]);

	const slash = !reviewKey && text.startsWith('/') && !text.includes(' ') && !text.includes('\n')
		? (options?.slashCommands ?? []).filter(command => `/${command}`.startsWith(text)).slice(0, 8)
		: [];

	const preferQuick = useQuickReplyDefault();
	const canAsk = useModule('quick-answer') && !reviewKey && busy && attachments.length === 0;
	const quick = canAsk && preferQuick;
	const send = async (now = quick) => {
		const value = text.trim();
		if (!value && !attachments.length) {
			return;
		}
		if (locked || sending || (reviewKey && (!value || busy))) return;
		if (now && canAsk) {
			// 빠른 답 생성 중에도 다음 글을 쓸 수 있게 하고 새 초안은 덮어쓰지 않는다.
			clear();
			input.current?.focus();
			const ok = await attempt(hub.askNow(session.id, value).then(() => true), '묻지 못했습니다');
			if (!ok && input.current?.value === '') setText(text);
			return;
		}
		setSending(true);
		const body = withPicks(session.id, value);
		const files = [...attachments, ...pickedFiles(session.id, value)];
		const request = reviewKey ? hub.sendBetweenSessions(undefined, session.id, body, reviewKey, files)
			: hub.sendMessage(session.id, body, files);
		const ok = await attempt(request.then(() => true), reviewKey ? '피드백을 보내지 못했습니다' : '보내지 못했습니다');
		if (ok) {
			clear();
			dropAttachments(files);
		}
		setSending(false);
	};

	const empty = !text.trim() && (!!reviewKey || !attachments.length);
	return (
		<div className="shrink-0 px-6 pb-4 @max-[36rem]/panel:px-3">
			<div className="relative mx-auto max-w-3xl">
				<AnimatePresence>
					{slash.length > 0 && (
						<motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }} transition={{ duration: 0.14 }} className="absolute bottom-full left-0 z-10 mb-2 w-72 max-w-full rounded-xl border border-line bg-raised p-1 shadow-xl">
							{slash.map((command, index) => (
								<button key={command} type="button" onMouseDown={event => { event.preventDefault(); setText(`/${command} `); }} className={cx('block w-full rounded-lg px-2 py-1 text-left font-mono text-[12px]', index === slashIndex % slash.length ? 'bg-sunken text-fg' : 'text-muted')}>/{command}</button>
							))}
						</motion.div>
					)}
				</AnimatePresence>
				{blocked && provider && (
					<button type="button" onClick={() => openLoginGuide(session.kind)} className="mb-2 flex w-full items-center gap-2 rounded-xl bg-warn-soft px-3 py-2 text-left text-[12px] text-warn">
						<TriangleAlert size={14} /> {provider.label} {provider.installed ? '로그인이 필요합니다' : '이(가) 설치되어 있지 않습니다'}. 눌러서 안내 보기
					</button>
				)}
				{reviewKey && <div className="mb-2 flex items-center justify-between gap-2 px-2 text-xs text-muted">
					<span className="font-medium text-accent">{reviewKey} · {locked ? '담당 세션에서 피드백을 보낼 수 있습니다' : '검토 피드백'}</span>
					<span className="flex-1" />
					<button onClick={() => navigate({ name: 'tasks', issueKey: reviewKey })}>일감 상세 열기</button>
					{review && !locked && <ApproveButton task={review} size="xs" />}
					{locked && busy && <IconButton icon={Square} label="멈추기" tone="danger" onClick={() => void attempt(hub.interrupt(session.id))} />}
				</div>}
				<fieldset hidden={locked} disabled={locked} {...(sending ? {} : dropProps)} className={cx('min-w-0 grad-focus glass rounded-2xl border bg-panel shadow-lg shadow-black/[0.03]', dragging ? 'border-accent' : 'border-line')}>
					<AttachmentStrip attachments={attachments} onOpen={openAttachment} onRemove={attachment => { if (!sending) removeAttachment(attachment); }} />
					<div className="flex items-end gap-1.5 p-2">
						<AttachButton onPick={() => { if (!sending) pickAttachments(); }} />
						<textarea readOnly={sending}
							ref={input}
							rows={1}
							value={text}
							onChange={event => { setText(event.target.value); setSlashIndex(0); }}
							onPaste={sending ? undefined : onPaste}
							onKeyDown={event => {
								if (slash.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
									event.preventDefault();
									setSlashIndex(index => index + (event.key === 'ArrowDown' ? 1 : slash.length - 1));
									return;
								}
								if (slash.length && event.key === 'Tab') {
									event.preventDefault();
									setText(`/${slash[slashIndex % slash.length]} `);
									return;
								}
								if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
									event.preventDefault();
									void send();
								}
							}}
							placeholder={reviewKey ? (busy ? '현재 작업이 끝나면 피드백 전송 가능' : '수정할 내용 입력 · 보내면 진행으로 전환') : quick ? '바로 답 받기 · 하던 일은 계속합니다' : busy ? '일하는 중 · 보내면 하던 일 뒤에 읽습니다' : `${session.name}에게 메시지`}
							aria-label={(reviewKey ? '검토 피드백' : '메시지') + ' 입력 · Enter로 전송, Shift+Enter로 줄바꿈'}
							className="selectable field-sizing-content max-h-64 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13.5px] outline-none placeholder:text-faint"
						/>
						{canAsk && !empty && <IconButton icon={quick ? Send : Zap} label={quick ? queueLabel : quickLabel} onClick={() => void send(!quick)} />}
						<AnimatePresence mode="wait" initial={false}>
							{empty && busy ? (
								<motion.span key="stop" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.14 }}>
									<IconButton icon={Square} label="멈추기" tone="danger" size="md" className="bg-bad-soft" onClick={() => void attempt(hub.interrupt(session.id))} />
								</motion.span>
							) : (
								<motion.span key="send" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.14 }}>
									<IconButton icon={quick ? Zap : Send} label={reviewKey ? '피드백 보내기' : quick ? quickLabel : busy ? queueLabel : '보내기'} tone="accent" size="md" disabled={empty || sending || (!!reviewKey && busy)} onClick={() => void send()} />
								</motion.span>
							)}
						</AnimatePresence>
					</div>
				</fieldset>
				<ComposerSettings session={session} options={options} />
			</div>
		</div>
	);
}

// ---- 머리 ----

/** 입력창 아래: 모델 · 생각 깊이 · 권한. 일하는 중에 바꿔도 되는 것은 바로 적용되고, 아니면 시계 표시가 붙는다. */
function ComposerSettings({ session, options }: { session: ISessionHubSession; options: IProviderOptions | undefined }) {
	if (!options) {
		return null;
	}
	const labelOf = (choices: readonly { id: string; label: string }[], id: string) => choices.find(choice => choice.id === id)?.label ?? (id || '기본');
	const models = sessionModelChoices(options, session);
	const efforts = options.efforts.length ? [{ id: '', label: '기본 깊이' }, ...effortsFor(options, session.model)] : [];
	const open = OPEN_PERMISSIONS.has(session.permissionMode);
	return (
		<div className="mt-1.5 flex flex-wrap items-center gap-0.5 px-1">
			<SettingSelect icon={Cpu} label={options.modelNotice ? `모델 · ${options.modelNotice}` : '모델'} value={session.model ?? ''} options={models} pending={settingPending(session, 'model')}
				onChange={value => void changeSessionSetting(session, 'model', { model: value || null }, labelOf(models, value))} />
			<SettingSelect icon={Brain} label="생각 깊이" value={session.effort ?? ''} options={efforts} pending={settingPending(session, 'effort')}
				onChange={value => void changeSessionSetting(session, 'effort', { effort: value || null }, labelOf(efforts, value))} />
			<SettingSelect icon={open ? ShieldAlert : ShieldCheck} tone={open ? 'warn' : 'plain'} label="권한" value={session.permissionMode} options={options.permissionModes} pending={settingPending(session, 'permissionMode')}
				onChange={value => void changeSessionSetting(session, 'permissionMode', { permissionMode: value }, labelOf(options.permissionModes, value))} />
		</div>
	);
}

function ChatHeader({ session, finding, onFind }: { session: ISessionHubSession; finding: boolean; onFind: () => void }) {
	const provider = useProvider(session.kind);
	const busy = session.state === 'busy';
	const now = useNow(1000, busy);
	return (
		<div className="drag flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-1 pl-5 pr-4 @max-[36rem]/panel:px-3">
			<StateDot state={session.state} questions={session.pendingQuestions} />
			<KindGlyph kind={session.kind} size={15} />
			<button type="button" title={session.name} onDoubleClick={() => void renameSession(session)} className="min-w-24 max-w-[45%] truncate text-left text-[14px] font-semibold">{session.name}</button>
			{isHelperSession(session) && <Chip tone="accent">도우미</Chip>}
			<ReviewerMark session={session} size={15} />
			<span className="shrink-0 text-[11.5px] text-faint">{session.throttled ? '리소스 대기' : busy && session.turnStartedAt ? `${STATE_LABEL.busy} · ${formatDuration(now - session.turnStartedAt)}` : STATE_LABEL[session.state]}</span>
			<KeepAwakeToggle session={session} size="sm" />
			{session.issueKey && <Chip>{session.issueKey}</Chip>}
			<div className="flex-1" />
			<ContextMeter session={session} size="md" />
			{provider && <ProviderBadge provider={provider} compact />}
			<IconButton icon={Search} label={`대화 내용 검색 (${FIND_KEY})`} active={finding} onClick={onFind} />
			<IconButton icon={FolderOpen} label={`작업 폴더 열기 · ${(session.mainFolder ?? session.cwd)}`} onClick={() => void native?.openPath((session.mainFolder ?? session.cwd))} />
			<Menu items={sessionMenu(session)}>
				<IconButton icon={MoreHorizontal} label="더 보기" />
			</Menu>
		</div>
	);
}

// ---- 대화 화면 ----

/** 한 번에 그리는 대화 수. */
const PAGE = 160;
/** 찾은 글 앞에 함께 그리는 대화 수. */
const LEAD = 40;

function ChatPanel({ session }: { session: ISessionHubSession }) {
	const { review, locked } = useSessionReview(session);
	const history = useStore(state => state.histories[session.id]);
	const [options, setOptions] = useState<IProviderOptions | undefined>();
	/** 그리는 범위. 없으면 최근 PAGE 개이고, end 가 있으면 새 글과 떨어진 앞부분이다. */
	const [range, setRange] = useState<{ readonly start: number; readonly end?: number }>();
	/** 대화 안 검색 줄이 처음 찾을 검색어와 글. 없으면 줄이 닫혀 있다. */
	const [opened] = useState(() => foundIn(session.id));
	const [find, setFind] = useState(opened?.query ? opened : undefined);
	/** 검색해서 보고 있는 글. */
	const [target, setTarget] = useState<{ readonly entryId: string; readonly words: readonly string[] }>();
	const scroller = useRef<HTMLDivElement>(null);
	const stick = useRef(!opened);
	/** 이전 대화를 더 그리기 직전, 보던 자리에서 끝까지의 높이. 그린 뒤 같은 자리로 맞춘다. */
	const below = useRef<number>(undefined);
	const [showLatest, setShowLatest] = useState(false);

	useEffect(clearFound, []);
	useEffect(() => chatHistoryLifetime.retain(session.id), [session.id]);

	const hasHistory = history !== undefined;
	useEffect(() => {
		if (hasHistory) return;
		let active = true;
		let delay = 1000;
		let timer: ReturnType<typeof setTimeout>;
		async function read() {
			if (!await loadHistory(session.id) && active) {
				timer = setTimeout(read, delay);
				delay = Math.min(delay * 2, 15_000);
			}
		}
		void read();
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [session.id, hasHistory]);

	const modelKey = useStore(state => state.snapshot?.modelKeys?.[session.kind]);
	useEffect(() => {
		let active = true;
		void hub.getProviderOptions(session.kind).then(value => { if (active) { setOptions(value); } }, () => undefined);
		return () => { active = false; };
	}, [session.kind, modelKey]);

	const count = history?.length ?? 0;
	const start = range?.start ?? Math.max(0, count - PAGE);
	const end = range?.end;
	const shown = useMemo(() => history?.slice(start, end) ?? [], [history, start, end]);
	const detached = end !== undefined;

	useLayoutEffect(() => {
		const element = scroller.current;
		if (!element) {
			return;
		}
		if (below.current !== undefined) {
			element.scrollTop = element.scrollHeight - below.current;
			below.current = undefined;
		} else if (stick.current) {
			element.scrollTop = element.scrollHeight;
		}
	}, [shown]);

	// 찾은 낱말이 화면 위에서 3분의 1 자리에 오게 한다.
	useLayoutEffect(() => {
		const element = scroller.current;
		const row = target && element?.querySelector(`[data-entry="${CSS.escape(target.entryId)}"]`);
		if (element && row) {
			const spot = wordRanges(row, target.words)[0] ?? row;
			element.scrollTop += spot.getBoundingClientRect().top - element.getBoundingClientRect().top - element.clientHeight / 3;
		}
	}, [target]);

	const onScroll = useCallback(() => {
		const element = scroller.current;
		if (element) {
			stick.current = !detached && element.scrollHeight - element.scrollTop - element.clientHeight < 120;
			setShowLatest(!stick.current);
		}
	}, [detached]);

	// 창 크기나 입력 줄 수가 바뀌어도 최신 대화를 보고 있을 때만 끝을 따라간다.
	useLayoutEffect(() => {
		const element = scroller.current;
		if (!element) return;
		const observer = new ResizeObserver(() => {
			if (stick.current) {
				element.scrollTop = element.scrollHeight;
			} else {
				onScroll();
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [onScroll]);

	const until = (index: number) => index < count ? index : undefined;
	const showOlder = () => {
		const element = scroller.current!;
		below.current = element.scrollHeight - element.scrollTop;
		stick.current = false;
		setRange({ start: Math.max(0, start - PAGE), end });
	};
	const showLast = () => {
		const element = scroller.current!;
		stick.current = true;
		setRange(undefined);
		element.scrollTop = element.scrollHeight;
	};
	/** 찾은 글을 보인다. 그려 둔 범위 밖이면 그 둘레를 그린다. */
	const showFound = (entryId: string | undefined, words: readonly string[]) => {
		if (!entryId) {
			setTarget(undefined);
			return;
		}
		const index = history!.findIndex(entry => entry.id === entryId);
		const from = Math.max(0, index - LEAD);
		stick.current = false;
		setRange(index >= start && index < (end ?? count) ? { start, end } : { start: from, end: until(from + PAGE) });
		setTarget({ entryId, words });
	};
	// 관리창의 질문 카드에서 왔으면 그 질문을 보인다. 대화에 없으면 끝을 보인다.
	useEffect(() => {
		if (hasHistory && opened?.entryId && !opened.query) {
			if (history!.some(entry => entry.id === opened.entryId)) {
				showFound(opened.entryId, []);
			} else {
				showLast();
			}
		}
		// 대화를 처음 받았을 때 한 번만 옮긴다.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [hasHistory]);
	const closeFind = () => {
		setFind(undefined);
		setTarget(undefined);
	};
	useFindKey(() => setFind(current => current ?? { query: '' }));

	return (
		<div className="@container/panel flex min-w-0 flex-1 flex-col">
			<ChatHeader session={session} finding={!!find} onFind={() => find ? closeFind() : setFind({ query: '' })} />
			{find && <ChatFind first={find} at={target?.entryId} history={history} shown={shown} scroller={scroller} onGo={showFound} onClose={closeFind} />}
			<div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto max-w-3xl space-y-3 px-6 py-5 [overflow-wrap:anywhere] @max-[36rem]/panel:px-3">
					{start > 0 && (
						<div className="text-center">
							<button type="button" onClick={showOlder} className="rounded-lg px-3 py-1 text-[12px] text-muted hover:bg-sunken">이전 대화 {start}개 더 보기</button>
						</div>
					)}
					{!history && <div className="flex justify-center py-10 text-faint"><Loader2 className="animate-spin" size={18} /></div>}
					{history && !history.length && <Empty icon={MessagesSquare} title="아직 대화가 없습니다">아래에 첫 메시지를 적어 보세요. 첫 메시지를 보내면 에이전트가 깨어납니다.</Empty>}
					{shown.map(entry => (
						<motion.div key={entry.id} data-entry={entry.id} className={entry.id === target?.entryId && (find || entry.type !== 'question' || entry.answer === undefined) ? 'found-entry' : undefined} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: EASE }}>
							<Entry entry={entry} sessionId={session.id} />
						</motion.div>
					))}
					{end !== undefined && (
						<div className="text-center">
							<button type="button" onClick={() => setRange({ start, end: until(end + PAGE) })} className="rounded-lg px-3 py-1 text-[12px] text-muted hover:bg-sunken">다음 대화 {count - end}개 더 보기</button>
						</div>
					)}
					{session.state === 'busy' && !detached && history && !history.some(entry => (entry.type === 'assistant' || entry.type === 'thinking') && entry.streaming) && (
						<div className="flex items-center gap-2 px-2 text-[12px] text-faint"><Loader2 size={13} className="animate-spin text-accent" />{session.throttled ? 'PC 리소스가 나기를 기다리는 중' : session.work?.note ?? session.lastActivity ?? '일하는 중'}</div>
					)}
				</div>
			</div>
			{showLatest && (
				<div className="relative mx-auto w-full max-w-3xl">
					<IconButton icon={ArrowDown} label="최신 대화로 이동" className="absolute! right-4 bottom-2 border border-line bg-raised shadow-md" onClick={showLast} />
				</div>
			)}
			<Composer key={session.id} review={review} locked={locked} session={session} options={options} autoFocus={!find} />
		</div>
	);
}

export function ChatView({ sessionId }: { sessionId: string | undefined }) {
	const sessions = useSessions();
	const ready = useStore(state => state.ready);
	const fallback = sessionId ?? sessions.filter(item => !item.hidden).toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)[0]?.id;
	const session = useSession(fallback);

	useEffect(() => {
		if (ready && sessionId && !sessions.some(item => item.id === sessionId)) {
			navigate({ name: 'chat' }, { replace: true });
		}
	}, [ready, sessionId, sessions]);

	return (
		<div className="@container/chat flex h-full min-w-0">
			<SessionList activeId={session?.id} />
			{session ? <ChatPanel key={session.id} session={session} /> : (
				<div className="flex flex-1 flex-col">
					<div className="drag h-12 shrink-0" />
					<div className="flex flex-1 items-center justify-center">
						<Empty icon={MessagesSquare} title="세션을 고르세요">
							왼쪽에서 세션을 고르거나 <button type="button" className="text-accent underline" onClick={() => openNewSession()}>새 세션</button>을 만드세요.
						</Empty>
					</div>
				</div>
			)}
		</div>
	);
}

