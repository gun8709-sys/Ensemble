// 세션에 보내는 글에, 열린 질문 카드에 고르다 만 답을 붙인다.
// 대화 입력칸·그림 피드백·일감 피드백으로 보낸 글은 그 세션의 열린 질문의 답이 되어 카드를 닫는다. 고른 것이 말없이 사라지지 않게 함께 보낸다.

import type { IQuestionEntry } from '@core/sessionHub';
import { pickText, questionItems } from '@core/sessionQuestion';
import { getDraft, setDraft } from './drafts';
import { hasAnswer, questionDraftKey, readDraft } from './questionDraft';
import { getState } from './store';

export function withPicks(sessionId: string, text: string): string {
	if (text.startsWith('/')) {
		return text; // 대화 명령(/compact 등)
	}
	const lines = getState().questions.flatMap(question => {
		const items = questionItems(question.entry);
		// 권한 요청과 질문 도구로 물은 카드는 다른 글로 닫히지 않는다 (cards 가 없다). 도구로 물은 채 끊긴 카드는 글 질문이 되어 닫힌다.
		if (question.sessionId !== sessionId || question.entry.answer !== undefined || !question.cards) {
			return [];
		}
		const { picks } = readDraft(getDraft(questionDraftKey(sessionId, question.entry.id)), items);
		return items.some(item => hasAnswer(picks[item.id]))
			? items.map(item => `- ${item.title} → ${hasAnswer(picks[item.id]) ? pickText(item, { id: item.id, ...picks[item.id] }, ' / ') : '아직 답하지 않음'}`)
			: [];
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
		setDraft(questionDraftKey(sessionId, item.before![0]), '');
	}
}
