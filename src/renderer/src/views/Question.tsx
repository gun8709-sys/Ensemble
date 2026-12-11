// 답을 기다리는 질문·권한 요청 카드. 관리창과 대화 화면이 함께 쓴다.

import { motion } from 'motion/react';
import { CheckCircle2, MessageCircleQuestion, Send, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { IQuestionEntry } from '@core/sessionHub';
import { Markdown } from '../components/Markdown';
import { EASE, IconButton } from '../components/ui';
import { useDraft } from '../lib/drafts';
import { hub } from '../lib/engine';
import { cx } from '../lib/format';
import { localImageUrl } from '../lib/localFiles';
import { attempt } from '../lib/store';

/** 선택지 그림 주소: 웹 주소(https)와 드라이브 경로만 (네트워크 경로는 SMB 로 읽혀 로그인 정보가 샌다). */
function optionImageUrl(image: string | undefined): string | undefined {
	return image && /^https?:\/\//i.test(image) ? image : localImageUrl(image);
}

export function QuestionCard({ sessionId, sessionName, entry, compact }: { sessionId: string; sessionName?: string; entry: IQuestionEntry; compact?: boolean }) {
	const [text, setText, clear] = useDraft(`q:${sessionId}:${entry.id}`);
	const [sending, setSending] = useState<string | undefined>();
	const permission = entry.questionKind === 'permission';
	const answered = entry.answer !== undefined;

	const answer = async (value: string) => {
		setSending(value);
		const ok = await attempt(hub.answerQuestion(sessionId, entry.id, value).then(() => true), '답하지 못했습니다');
		setSending(undefined);
		if (ok) {
			clear();
		}
	};

	return (
		<motion.div
			layout="position"
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0, height: 0, marginTop: 0, transition: { duration: 0.2 } }}
			transition={{ duration: 0.24, ease: EASE }}
			className={cx('rounded-2xl border p-3', answered ? 'border-line bg-panel' : permission ? 'border-warn/50 bg-warn-soft' : 'border-accent/40 bg-accent-soft')}
		>
			<div className="flex items-center gap-1.5 text-[12px]">
				{permission ? <ShieldAlert size={14} className="text-warn" /> : <MessageCircleQuestion size={14} className="text-accent" />}
				{sessionName && <span className="font-semibold">{sessionName}</span>}
				<span className="text-muted">{permission ? '권한 요청' : '질문'}</span>
				{answered && <span className="ml-auto inline-flex items-center gap-1 text-ok"><CheckCircle2 size={12} /> 답함</span>}
			</div>
			<div className="mt-1.5 text-[13px] font-medium"><Markdown text={entry.title} /></div>
			{entry.detail && !compact && <div className="mt-1 max-h-40 overflow-y-auto rounded-lg bg-panel/60 px-2 py-1.5 font-mono text-[11.5px] text-muted selectable whitespace-pre-wrap">{entry.detail}</div>}
			{answered ? (
				<div className="mt-2 rounded-lg bg-sunken px-2 py-1 text-[12px] text-muted">→ {entry.options.find(option => option.value === entry.answer)?.label ?? entry.answer}</div>
			) : (
				<>
					{entry.options.length > 0 && (
						<div className={cx('mt-2 flex flex-wrap gap-1.5', entry.options.some(option => option.image) && 'grid grid-cols-2')}>
							{entry.options.map(option => (
								<button
									key={option.value}
									type="button"
									disabled={!!sending}
									onClick={() => void answer(option.value)}
									className={cx(
										'rounded-xl border border-line bg-panel px-3 py-1.5 text-left text-[12.5px] transition-all duration-150 hover:-translate-y-px hover:border-accent hover:shadow-sm active:translate-y-0 disabled:opacity-50',
										sending === option.value && 'border-accent',
									)}
								>
									{optionImageUrl(option.image) && <img src={optionImageUrl(option.image)} alt="" className="mb-1.5 max-h-32 w-full rounded-lg object-cover" />}
									<div className="font-medium">{option.label}</div>
									{option.description && <div className="text-[11.5px] text-muted">{option.description}</div>}
								</button>
							))}
						</div>
					)}
					{entry.allowFreeText && (
						<div className="mt-2 flex items-end gap-1 rounded-xl border border-line bg-panel p-1 focus-within:border-accent">
							<textarea
								rows={1}
								value={text}
								onChange={event => setText(event.target.value)}
								onKeyDown={event => {
									if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && text.trim()) {
										event.preventDefault();
										void answer(text.trim());
									}
								}}
								placeholder="직접 답하기"
								className="max-h-32 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-[12.5px] outline-none placeholder:text-faint"
							/>
							<IconButton icon={Send} label="답 보내기" tone="accent" disabled={!text.trim() || !!sending} onClick={() => void answer(text.trim())} />
						</div>
					)}
				</>
			)}
		</motion.div>
	);
}
