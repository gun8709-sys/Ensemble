// 리뷰어가 받은 리뷰 요청이 어느 일감의 것인지.
//
// 리뷰어는 일감을 맡지 않고 여러 일감의 요청을 한 대화에서 함께 본다. 마지막으로 말을 건 세션을 돕는 일감으로 보면,
// 한 일감의 «배포했습니다» 소식 하나에 다른 일감의 리뷰와 그 도우미가 그 카드로 옮겨 붙는다. 그래서 요청마다 따로 적는다.
//   - 요청이 오면 연다. 소식·인사는 열지 않는다.
//   - 리뷰어가 판정을 보내거나, 그 요청을 혼자 맡은 도우미가 판정을 보내면 닫는다. 판정 없이 끝나면 리뷰어가 쉴 때 닫는다.
//   - 도우미는 맡길 때 그 요청에 붙는다.

import { asksReview } from './taskDuty.js';
import { mentionedTaskKeys } from './taskFlow.js';

export interface IReviewRequest {
	/** 요청의 번호 (받은 때, 겹치면 하나 올린다). */
	readonly id: number;
	/** 리뷰를 요청한 일감. */
	readonly issueKey: string;
	/** 요청한 세션. */
	readonly from: string;
	readonly fromName: string;
	/** 이 요청으로 맡긴 도우미 수. */
	readonly helpers: number;
	/** 하던 차례에 온 요청이라 그 차례가 끝날 때 닫지 않고 넘겼다. */
	readonly carried?: boolean;
	readonly closed?: boolean;
}

/** 기억할 요청 수. 닫힌 것은 그 일감이 처음 말을 거는지 가리는 데만 쓴다. */
const MAX_REQUESTS = 40;

/** 리뷰어가 보낸 글이 판정인지. 접수했다는 답, 먼저 알리는 지적, 중간 소식은 아니다. */
export function givesVerdict(text: string): boolean {
	const head = text.trimStart().slice(0, 300);
	if (/접수|먼저\s*(?:알|보내)|중간\s*(?:결과|알림|보고|·)/.test(head.slice(0, 120))) {
		return false;
	}
	return /(?:리뷰|검토|검수|전체|최종)[^\n]{0,60}?(?:결과|판정)\s*(?:[·:：\])*]|$)/m.test(head) || /판정[*\s]*[:：]|^#+\s*판정/m.test(head);
}

/** 다른 세션의 글을 받았다. 리뷰 요청이면 연다. 처음 말을 거는 일감이면 요청으로 본다. */
export function openReview(reviews: readonly IReviewRequest[], issueKey: string, from: { readonly id: string; readonly name: string }, text: string, now = Date.now()): readonly IReviewRequest[] {
	if (!asksReview(text) && reviews.some(item => item.issueKey === issueKey)) {
		return reviews;
	}
	const id = Math.max(now, (reviews.at(-1)?.id ?? 0) + 1);
	const next = [...reviews, { id, issueKey, from: from.id, fromName: from.name, helpers: 0 }];
	// 넘치면 닫힌 것부터 잊는다. 열린 것은 잊지 않는다.
	const extra = new Set(next.filter(item => item.closed).slice(0, Math.max(0, next.length - MAX_REQUESTS)).map(item => item.id));
	return next.filter(item => !extra.has(item.id));
}

const pick = (items: readonly IReviewRequest[]) => items.find(item => !item.helpers) ?? items.at(-1);

/**
 * 도우미에게 맡기는 글(앞의 것부터)에 적힌 요청. 요청한 세션이 먼저고, 일감 번호는 본보기로 다른 일감을 적기도 해서 그다음이다.
 * 적힌 세션의 요청이 이미 닫혔으면 다른 열린 요청에 붙이지 않고 그 요청을 다시 쓴다. 적지 않았으면 undefined.
 */
export function namedReview(reviews: readonly IReviewRequest[], ...texts: readonly string[]): IReviewRequest | undefined {
	const open = reviews.filter(item => !item.closed);
	for (const text of texts) {
		const keys = mentionedTaskKeys(text);
		const named = pick(open.filter(item => text.includes(item.from)))
			?? pick(open.filter(item => keys.includes(item.issueKey)))
			?? reviews.filter(item => item.closed && text.includes(item.from)).at(-1)
			?? pick(open.filter(item => item.fromName.length > 3 && text.includes(item.fromName)));
		if (named) { return named; }
	}
	return undefined;
}

/** 도우미에게 맡기는 글이 어느 요청의 것인지. 어디에도 적지 않았으면 아직 아무에게도 맡기지 않은 가장 오래된 요청이다. */
export function reviewFor(reviews: readonly IReviewRequest[], ...texts: readonly string[]): IReviewRequest | undefined {
	return namedReview(reviews, ...texts) ?? pick(reviews.filter(item => !item.closed));
}
