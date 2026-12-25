// 답을 기다리는 질문·권한 요청 카드. 관리창과 대화 화면이 함께 쓴다.
// 질문 하나에서 하나를 고르는 카드는 누르는 즉시 보낸다. 질문이 여럿이거나 여러 개를 고르는 카드는 다 고른 뒤 한 번에 보낸다.

import { motion } from 'motion/react';
import { Check, CheckCircle2, ListChecks, MessageCircleQuestion, MessageSquareQuote, MessagesSquare, Send, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { IPendingQuestion, IQuestionEntry, IQuestionItem, IQuestionOption, IQuestionPick } from '@core/sessionHub';
import { optionImages, pickText, questionItems } from '@core/sessionQuestion';
import { AttachButton, AttachmentStrip, useAttachments } from '../components/Attachments';
import { Markdown } from '../components/Markdown';
import { CONTEXT_PLACE, type IQuestionPictures, optionPlace, Pictures, useQuestionPictures } from '../components/QuestionPictures';
import { Chip, EASE, IconButton } from '../components/ui';
import { clearSentAttachments, useAllAttachments } from '../lib/attachments';
import { useDraft } from '../lib/drafts';
import { hub } from '../lib/engine';
import { cx } from '../lib/format';
import { openChat } from '../lib/nav';
import { carryDraft } from '../lib/openPicks';
import { hasAnswer, type IDraftAnswer, type IDraftPick, questionDraftKey, questionFilesKey, readDraft } from '../lib/questionDraft';
import { attempt, toast, useStore } from '../lib/store';

/** 카드를 넓게 보여야 하는 질문: 질문이 여럿이거나 그림·미리 보기를 견주어 고른다. */
export function isWideQuestion(entry: IQuestionEntry): boolean {
	const items = questionItems(entry);
	return items.length > 1 || !!entry.images?.length || items.some(item => item.images?.length || item.options.some(option => option.preview || optionImages(option).length));
}

/** 고르는 자리의 표시: 여러 개면 네모, 하나면 동그라미. */
function Mark({ on, multiple }: { on: boolean; multiple: boolean }) {
	return (
		<span aria-hidden className={cx('mt-px flex h-4 w-4 shrink-0 items-center justify-center border', multiple ? 'rounded' : 'rounded-full', on ? 'border-accent bg-accent text-white' : 'border-line-strong bg-panel')}>
			{on && <Check size={11} strokeWidth={3} />}
		</span>
	);
}

interface IOptionProps {
	readonly item: IQuestionItem;
	readonly option: IQuestionOption;
	readonly pictures: IQuestionPictures;
	readonly on: boolean;
	/** 누르면 고르기만 한다. 아니면 누르는 즉시 보낸다. */
	readonly picking: boolean;
	readonly multiple: boolean;
	readonly wide: boolean;
	readonly disabled: boolean;
	readonly onPick: () => void;
}

/** 선택지 하나. 그림은 눌러 크게 보고, 아래 글을 눌러 고른다 (그림을 보려다 답이 나가지 않게). */
function Option({ item, option, pictures, on, picking, multiple, wide, disabled, onPick }: IOptionProps) {
	const place = optionPlace(item.id, option.value);
	const count = pictures.at(place).length;
	return (
		<div className={cx(
			'flex min-w-0 flex-col overflow-hidden rounded-xl border bg-panel transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none',
			wide ? 'max-w-80 flex-[1_1_10rem]' : 'max-w-full', on ? 'border-accent shadow-[0_0_0_2px_var(--c-accent-soft)]' : 'border-line hover:border-accent',
		)}>
			{count > 0 && <div className="p-1.5 pb-0"><Pictures pictures={pictures} place={place} captions={count > 1} /></div>}
			{option.preview && <pre tabIndex={0} aria-label={`${option.label} 미리 보기`} className="selectable mx-1.5 mt-1.5 max-h-64 overflow-auto rounded-lg bg-sunken px-2 py-1.5 font-mono text-[11.5px] leading-snug">{option.preview}</pre>}
			<button
				type="button"
				disabled={disabled}
				aria-pressed={picking ? on : undefined}
				onClick={onPick}
				className={cx('flex w-full flex-1 items-start gap-2 px-3 py-1.5 text-left text-[12.5px] hover:bg-accent-soft disabled:opacity-50', on && 'bg-accent-soft')}
			>
				{picking && <Mark on={on} multiple={multiple} />}
				<span className="min-w-0 [overflow-wrap:anywhere]">
					<span className="block font-medium">{/^\d{1,2}$/.test(option.value) && option.value !== option.label && <span className="mr-1 font-normal tabular-nums text-muted">{option.value}.</span>}{option.label}</span>
					{option.description && <span className="block whitespace-pre-line text-[11.5px] text-muted">{option.description}</span>}
				</span>
			</button>
		</div>
	);
}

/** 답한 카드: 질문마다 고른 답. */
function Answers({ entry, items }: { entry: IQuestionEntry; items: readonly IQuestionItem[] }) {
	const picks = entry.picks;
	if (!picks) {
		return <div className="selectable mt-2 whitespace-pre-line rounded-lg bg-sunken px-2 py-1 text-[12px] text-muted">→ {entry.options.find(option => option.value === entry.answer)?.label ?? entry.answer}</div>;
	}
	return (
		<div className="mt-2 space-y-1.5">
			{items.map(item => {
				const pick = picks.find(value => value.id === item.id);
				return (
					<div key={item.id} className="selectable rounded-lg bg-sunken px-2 py-1 text-[12px]">
						{items.length > 1 && <div className="font-medium">{item.title}</div>}
						<div className="whitespace-pre-line text-muted">→ {pick ? pickText(item, pick) : '답하지 않음'}</div>
					</div>
				);
			})}
		</div>
	);
}

/** 같은 세션의 질문 카드가 더 있으면, 모두 답해야 넘어간다고 알린다. 답하면 바로 넘어가는 카드(권한 요청·질문 도구)에는 cards 가 없다. */
function waitNote(question: IPendingQuestion | undefined): string | undefined {
	return !question?.cards ? undefined : question.cards > 1 ? `이 세션의 질문 카드 ${question.cards}장에 모두 답하면 이어서 진행합니다` : question.answered ? `먼저 답한 카드 ${question.answered}장과 함께 넘깁니다` : undefined;
}

/** 질문 하나에 직접 답하는 칸. 그림·파일도 붙인다. */
function FreeAnswer({ place, label, text, disabled, joined, onText, onEnter, onSend }: { place: string; label: string; text: string; disabled: boolean; joined: boolean; onText: (text: string) => void; onEnter: () => void; onSend?: () => void }) {
	const { attachments, remove, open, pick, onPaste, dropProps, dragging } = useAttachments(place);
	return (
		<div {...(disabled ? {} : dropProps)} className={cx('mt-2 rounded-xl border bg-panel p-1 focus-within:border-accent', dragging ? 'border-accent' : 'border-line')}>
			<AttachmentStrip attachments={attachments} onOpen={open} onRemove={attachment => { if (!disabled) { remove(attachment); } }} className="px-2 pb-1 pt-2" />
			<div className="flex items-end gap-1">
				<AttachButton onPick={() => { if (!disabled) { pick(); } }} />
				<textarea
					rows={1}
					value={text}
					aria-label={label}
					onPaste={disabled ? undefined : onPaste}
					onChange={event => onText(event.target.value)}
					onKeyDown={event => {
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							onEnter();
						}
					}}
					placeholder={joined ? '직접 답하기 · 고른 것에 덧붙이기' : '직접 답하기'}
					className="max-h-32 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-[12.5px] outline-none [field-sizing:content] placeholder:text-faint"
				/>
				{onSend && <IconButton icon={Send} label="답 보내기" tone="accent" disabled={(!text.trim() && !attachments.length) || disabled} onClick={onSend} />}
			</div>
		</div>
	);
}

/** compact: 관리창처럼 대화 밖에서 보일 때. 대화의 이 질문 자리로 가는 단추를 둔다. */
export function QuestionCard({ sessionId, sessionName, entry, compact }: { sessionId: string; sessionName?: string; entry: IQuestionEntry; compact?: boolean }) {
	useState(() => carryDraft(sessionId, entry));
	const note = waitNote(useStore(state => state.questions.find(question => question.entry.id === entry.id)));
	const [draft, setDraft, clear] = useDraft(questionDraftKey(sessionId, entry.id));
	const [sending, setSending] = useState(false);
	const [showContext, setShowContext] = useState(false);
	const items = useMemo(() => questionItems(entry), [entry]);
	const pictures = useQuestionPictures(entry, sessionId);
	const permission = entry.questionKind === 'permission';
	const answered = entry.answer !== undefined;
	const single = items.length === 1;
	const saved = useMemo(() => readDraft(draft, items), [draft, items]);
	const pickOf = (item: IQuestionItem): IDraftPick => saved.picks[item.id];
	const canPickMany = single && !permission && !items[0].multiple && items[0].options.length > 1;
	const many = canPickMany && !!saved.many;
	/** 고르기만 하고 나중에 보낸다. 아니면 선택지를 누르는 즉시 보낸다. */
	const picking = !permission && (!single || !!items[0].multiple || many);
	const attached = useAllAttachments();
	const placeOf = (item: IQuestionItem) => questionFilesKey(sessionId, entry.id, item.id);
	const filesOf = (item: IQuestionItem) => attached.get(placeOf(item)) ?? [];
	const filled = (item: IQuestionItem) => hasAnswer(pickOf(item)) || filesOf(item).length > 0;
	const done = items.filter(filled).length;
	const complete = done === items.length;

	const save = (next: IDraftAnswer) => setDraft(next.many || Object.values(next.picks).some(pick => pick.values.length || pick.text) ? JSON.stringify(next) : '');
	const change = (item: IQuestionItem, pick: Partial<IDraftPick>) => save({ ...saved, picks: { ...saved.picks, [item.id]: { ...pickOf(item), ...pick } } });

	const answer = async (value: string | readonly IQuestionPick[]) => {
		if (sending) {
			return;
		}
		setSending(true);
		const ok = await attempt(hub.answerQuestion(sessionId, entry.id, value).then(() => true), '답하지 못했습니다');
		setSending(false);
		if (ok) {
			clear();
			items.forEach(item => clearSentAttachments(placeOf(item), filesOf(item)));
		}
	};
	const toPick = (item: IQuestionItem, pick: IDraftPick): IQuestionPick => ({ id: item.id, values: pick.values, ...(pick.text.trim() && { text: pick.text.trim() }), ...(filesOf(item).length && { attachments: filesOf(item) }) });
	const send = () => {
		if (complete) {
			void answer(items.map(item => toPick(item, pickOf(item))));
		} else {
			toast(single ? '고르거나 적은 답이 없습니다' : `질문 ${items.length}개 가운데 ${items.length - done}개에 아직 답하지 않았습니다`, 'error');
		}
	};
	const choose = (item: IQuestionItem, value: string) => {
		const pick = pickOf(item);
		if (!picking) {
			// 쓰던 글이 있으면 고른 것과 함께 보낸다.
			void answer(permission || (!pick.text.trim() && !filesOf(item).length) ? value : [toPick(item, { ...pick, values: [value] })]);
		} else if (pick.values.includes(value)) {
			change(item, { values: pick.values.filter(other => other !== value) });
		} else {
			change(item, { values: item.multiple || many ? [...pick.values, value] : [value] });
		}
	};

	return (
		<motion.div
			layout="position"
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0, height: 0, marginTop: 0, transition: { duration: 0.2 } }}
			transition={{ duration: 0.24, ease: EASE }}
			className={cx('min-w-0 rounded-2xl border p-3', answered ? 'border-line bg-panel' : permission ? 'border-warn/50 bg-warn-soft' : 'border-accent/40 bg-accent-soft')}
		>
			<div className="flex items-center gap-1.5 text-[12px]">
				{permission ? <ShieldAlert size={14} className="shrink-0 text-warn" /> : <MessageCircleQuestion size={14} className="shrink-0 text-accent" />}
				{sessionName && <span className="min-w-0 truncate font-semibold" title={sessionName}>{sessionName}</span>}
				<span className="shrink-0 text-muted">{permission ? '권한 요청' : single ? '질문' : `질문 ${items.length}개`}</span>
				<span className="flex-1" />
				{answered && <span className="inline-flex shrink-0 items-center gap-1 text-ok"><CheckCircle2 size={12} /> 답함</span>}
				{!answered && canPickMany && <IconButton icon={ListChecks} size="xs" active={many} aria-pressed={many} label={many ? '하나만 고르기로 되돌리기' : '여러 개 고르기'} className="-my-1"
					onClick={() => save({ many: !many, picks: { [items[0].id]: { ...pickOf(items[0]), values: [] } } })} />}
				{entry.context && <IconButton icon={MessageSquareQuote} size="xs" active={showContext} aria-expanded={showContext} label={showContext ? '앞말 접기' : '앞말 보기 · 질문하기 전에 한 말'} className="-my-1" onClick={() => setShowContext(!showContext)} />}
				{compact && <IconButton icon={MessagesSquare} label="대화 열기 · 이 질문 자리로 갑니다" className="-my-1.5 border border-line bg-panel text-accent" onClick={() => openChat(sessionId, { query: '', entryId: entry.id })} />}
			</div>

			{entry.context && showContext && <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-line bg-panel/70 px-2.5 py-2 text-[12.5px]"><Markdown sessionId={sessionId} text={entry.context} /></div>}
			{!answered && pictures.at(CONTEXT_PLACE).length > 0 && (
				<div className="mt-2">
					<div className="mb-1 text-[11.5px] text-muted">앞말에 있던 그림</div>
					<Pictures pictures={pictures} place={CONTEXT_PLACE} captions />
				</div>
			)}

			<div className={cx(!single && !answered && 'grid items-start gap-x-2.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr))]')}>
				{(answered && !single ? [] : items).map((item, index) => {
					const pick = pickOf(item);
					const multiple = !!item.multiple || many;
					const wide = item.options.some(option => option.preview || optionImages(option).length > 0);
					return (
						<div key={item.id} role="group" aria-label={item.title} className={cx('min-w-0', !single && 'mt-2 rounded-xl border border-line bg-panel/50 p-2.5')}>
							<div className={cx('flex items-start gap-1.5 text-[13px] font-medium', single && 'mt-1.5')}>
								{!single && <span className={cx('mt-px flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums', filled(item) ? 'bg-accent text-white' : 'bg-sunken text-muted')}>{filled(item) ? <Check size={11} strokeWidth={3} aria-label="답함" /> : index + 1}</span>}
								{/* 권한 요청의 제목에는 실행할 명령이 들어 있다. 마크다운으로 그리면 *·_ 가 사라져 다른 명령으로 보이고, 명령 속 그림 주소를 저절로 읽는다. */}
								<div className="min-w-0 flex-1">{permission ? <span className="selectable [overflow-wrap:anywhere]">{item.title}</span> : <Markdown sessionId={sessionId} text={item.title} />}</div>
								{!answered && multiple && <Chip tone="accent" className="shrink-0"><ListChecks size={11} />여러 개</Chip>}
							</div>
							{item.detail && (permission
								? <div className={cx('selectable mt-1 overflow-y-auto whitespace-pre-wrap rounded-lg bg-panel/60 px-2 py-1.5 font-mono text-[11.5px] text-muted [overflow-wrap:anywhere]', compact ? 'max-h-24' : 'max-h-40')}>{item.detail}</div>
								: <div className="mt-1 max-h-60 overflow-y-auto text-[12.5px] text-muted"><Markdown sessionId={sessionId} text={item.detail} /></div>)}
							{!answered && (
								<>
									{pictures.at(item.id).length > 0 && <div className="mt-2"><Pictures pictures={pictures} place={item.id} captions /></div>}
									{item.options.length > 0 && (
										<div className="mt-2 flex flex-wrap items-stretch gap-1.5">
											{item.options.map(option => (
												<Option key={option.value} item={item} option={option} pictures={pictures} on={picking && pick.values.includes(option.value)} picking={picking} multiple={multiple} wide={wide} disabled={sending} onPick={() => choose(item, option.value)} />
											))}
										</div>
									)}
									{entry.allowFreeText && (
										<FreeAnswer place={placeOf(item)} label={`${item.title} 직접 답하기`} text={pick.text} disabled={sending} joined={picking && item.options.length > 0}
											onText={text => change(item, { text })}
											onEnter={() => {
												if (picking) {
													send();
												} else if (filled(item)) {
													void answer(filesOf(item).length ? [toPick(item, pick)] : pick.text.trim());
												}
											}}
											onSend={picking ? undefined : () => void answer(filesOf(item).length ? [toPick(item, pick)] : pick.text.trim())} />
									)}
								</>
							)}
						</div>
					);
				})}
			</div>

			{!answered && note && <div className="mt-2 text-[11.5px] text-muted">{note}</div>}
			{answered ? <Answers entry={entry} items={items} /> : picking && (
				<div className="mt-2.5 flex items-center justify-end gap-2 text-[12px]">
					<span aria-live="polite" className={complete ? 'font-medium text-accent' : 'text-muted'}>
						{single ? pickOf(items[0]).values.length ? `${pickOf(items[0]).values.length}개 고름` : complete ? '직접 쓴 답을 보냅니다' : '고르거나 적은 뒤 보내세요' : complete ? `질문 ${items.length}개에 모두 답함` : `질문 ${items.length}개 중 ${done}개 답함`}
					</span>
					<IconButton icon={Send} label="답 보내기" tone="accent" size="md" disabled={!complete || sending} onClick={send} />
				</div>
			)}
		</motion.div>
	);
}
