// 세션에 보내는 글에, 열린 질문 카드에 고르다 만 답을 붙인다.
// 대화 입력칸·그림 피드백·일감 피드백으로 보낸 글은 그 세션의 열린 질문의 답이 되어 카드를 닫는다. 고른 것이 말없이 사라지지 않게 함께 보낸다.

import type { IPendingQuestion, IQuestionEntry, IQuestionItem, ISessionAttachment } from '@core/sessionHub';
import { pickText, questionItems } from '@core/sessionQuestion';
import { getAttachments, updateAttachments } from './attachments';
import { getDraft, setDraft } from './drafts';
import { hasAnswer, questionDraftKey, questionFilesKey, readDraft } from './questionDraft';
import { getState } from './store';

/** 그 세션에 글을 보내면 그 글을 답으로 삼아 닫히는 질문 카드. */
function closedBy(sessionId: string, text: string): readonly IPendingQuestion[] {
	// 대화 명령(/compact 등)은 답이 아니다. 권한 요청과 질문 도구로 물은 카드는 다른 글로 닫히지 않는다 (cards 가 없다). 도구로 물은 채 끊긴 카드는 글 질문이 되어 닫힌다.
	return text.startsWith('/') ? [] : getState().questions.filter(question => question.sessionId === sessionId && question.entry.answer === undefined && !!question.cards);
}

const filesOf = (question: IPendingQuestion, item: IQuestionItem) => getAttachments(questionFilesKey(question.sessionId, question.entry.id, item.id));

/** 그 카드들의 답 칸에 붙여 둔 첨부. 글과 함께 보내고, 간 뒤 dropAttachments 로 비운다. */
export function pickedFiles(sessionId: string, text: string): readonly ISessionAttachment[] {
	return closedBy(sessionId, text).flatMap(question => questionItems(question.entry).flatMap(item => filesOf(question, item)));
}

/** 편집 창에서 적용한 그림을 붙일 자리. 답을 기다리던 질문이 그 사이 닫혔으면 그 세션의 대화 입력칸이다. */
export function openPlace(place: string): string {
	const sessionId = /^q:([^:]+):/.exec(place)?.[1];
	return !sessionId || getState().questions.some(question => question.entry.answer === undefined && place.startsWith(questionDraftKey(question.sessionId, question.entry.id) + ':')) ? place : 'chat:' + sessionId;
}

export function withPicks(sessionId: string, text: string): string {
	const lines = closedBy(sessionId, text).flatMap(question => {
		const items = questionItems(question.entry);
		const { picks } = readDraft(getDraft(questionDraftKey(sessionId, question.entry.id)), items);
		const answers = items.map(item => [
			hasAnswer(picks[item.id]) && pickText(item, { id: item.id, ...picks[item.id] }, ' / '),
			filesOf(question, item).length && `첨부: ${filesOf(question, item).map(file => file.name).join(', ')}`,
		].filter(Boolean).join(' / '));
		return answers.some(Boolean) ? items.map((item, index) => `- ${item.title} → ${answers[index] || '아직 답하지 않음'}`) : [];
	});
	return lines.length ? [text, ['[질문 답변 · 고르던 것까지]', ...lines].join('\n')].filter(Boolean).join('\n\n') : text;
}

/** 에이전트가 다시 물어 닫힌 앞 카드에서 고르다 만 답을 새 카드로 옮긴다. */
export function carryDraft(sessionId: string, entry: IQuestionEntry): void {
	const items = entry.answer === undefined ? questionItems(entry).filter(item => item.before) : [];
	const drafts = items.map(item => readDraft(getDraft(questionDraftKey(sessionId, item.before![0])), [{ ...item, id: item.before![1] }]));
	const picks = Object.fromEntries(items.map((item, index) => [item.id, drafts[index].picks[item.before![1]]]));
	if (Object.values(picks).some(hasAnswer) && !getDraft(questionDraftKey(sessionId, entry.id))) {
		setDraft(questionDraftKey(sessionId, entry.id), JSON.stringify({ many: drafts.some(draft => draft.many), picks }));
	}
	for (const item of items) {
		// 카드를 그리는 중에 불리므로 다른 화면에 알리는 일은 그린 뒤로 미룬다.
		queueMicrotask(() => {
			const before = questionFilesKey(sessionId, ...item.before!);
			const files = getAttachments(before);
			if (files.length) {
				updateAttachments(questionFilesKey(sessionId, entry.id, item.id), current => [...current, ...files]);
				updateAttachments(before, () => []);
			}
		});
		setDraft(questionDraftKey(sessionId, item.before![0]), '');
	}
}
