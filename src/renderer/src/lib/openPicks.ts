// 세션에 보내는 글에, 열린 질문 카드에 고르다 만 답을 붙인다.
// 대화 입력칸·그림 피드백·일감 피드백으로 보낸 글은 그 세션의 열린 질문의 답이 되어 카드를 닫는다. 고른 것이 말없이 사라지지 않게 함께 보낸다.

import { pickText, questionItems } from '@core/sessionQuestion';
import { getDraft } from './drafts';
import { hasAnswer, questionDraftKey, readDraft } from './questionDraft';
import { getState } from './store';

export function withPicks(sessionId: string, text: string): string {
	if (text.startsWith('/')) {
		return text; // 대화 명령(/compact 등)
	}
	const lines = getState().questions.flatMap(question => {
		const items = questionItems(question.entry);
		// 권한 요청과 질문 도구로 물은 카드는 다른 글로 닫히지 않는다. 글로 물은 질문의 선택지 값은 번호이고, 도구의 값은 이름과 같다 (이름이 숫자일 수도 있다).
		const options = items.flatMap(item => item.options);
		if (question.sessionId !== sessionId || question.entry.answer !== undefined || question.entry.questionKind !== 'question'
			|| options.some(option => !/^\d{1,2}$/.test(option.value)) || (options.length > 0 && options.every(option => option.value === option.label))) {
			return [];
		}
		const { picks } = readDraft(getDraft(questionDraftKey(sessionId, question.entry.id)), items);
		return items.some(item => hasAnswer(picks[item.id]))
			? items.map(item => `- ${item.title} → ${hasAnswer(picks[item.id]) ? pickText(item, { id: item.id, ...picks[item.id] }, ' / ') : '아직 답하지 않음'}`)
			: [];
	});
	return lines.length ? [text, ['[질문 답변 · 고르던 것까지]', ...lines].join('\n')].filter(Boolean).join('\n\n') : text;
}
