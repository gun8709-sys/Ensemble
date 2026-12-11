/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ISessionWork } from './sessionWork.js';

// 관리창의 "알아서 맡기기"와 세션 운영 규칙.
//
// 지시를 누가 받을지는 아래 순서로 정한다.
//   1. 그 일을 하던 세션: 지시에 일감 키나 세션 이름이 나오거나, 그 세션의 작업과 낱말이 많이 겹친다.
//   2. 남는 세션: 작업 중이 아니고 답을 기다리지 않는 세션. 깨어 있는 것, 대화가 가벼운 것 먼저.
//   3. 둘 다 없으면 새 세션을 만든다.
// 지시에 "코덱스로", "GPT 로", "클로드에게" 처럼 맡길 AI 를 말하면 그 AI 의 세션만 고르고, 새 세션도 그 AI 로 만든다.
//
// 세션 이름(별칭)은 하는 일에 맞춰 바뀐다. 에이전트가 work_status 의 alias 로 정하고,
// 알려 주지 않으면 작업 내용이나 지시에서 짧게 줄여 붙인다.
// 일을 나눠야 하면 에이전트가 request_helpers 로 도우미 세션을 받는다.
// 오래 쉰 세션은 정리하되, 항상 깨어 있게 한 세션은 남긴다.

export type DispatchRoute = 'continue' | 'idle' | 'new';
/** 지시를 받을 AI. 세션 허브의 SessionKind 값과 같다. */
export type DispatchKind = 'claude' | 'codex';

/** 지시를 받을 후보. 세션 허브의 세션에서 필요한 것만 추린다. */
export interface IDispatchCandidate {
	readonly id: string;
	readonly name: string;
	readonly kind?: string;
	readonly baseName?: string;
	readonly issueKey?: string;
	/** 맡은 일감이 끝났다. 끝난 일감의 세션은 남는 세션으로 쓸 수 있다. */
	readonly taskDone?: boolean;
	readonly state: 'busy' | 'awake' | 'idle' | 'error';
	readonly pendingQuestions: number;
	readonly keepAwake: boolean;
	readonly hidden: boolean;
	readonly contextTokens?: number;
	readonly lastActivityAt: number;
	readonly work?: ISessionWork;
}

export interface IDispatchPlan {
	readonly route: DispatchRoute;
	/** continue·idle: 받을 세션. new: 없음. */
	readonly sessionId?: string;
	/** 받을 세션의 이름. new 는 새 세션에 붙일 이름. */
	readonly sessionName: string;
	/** 사람에게 보일 까닭 (한 줄). */
	readonly reason: string;
	/** 받을 세션의 AI. new 는 새로 만들 세션의 AI (지시에서 말한 AI, 없으면 Claude). */
	readonly kind?: DispatchKind;
}

export interface IHelperTask {
	/** 도우미 이름이자 맡은 일 (짧게). */
	readonly title: string;
	/** 도우미에게 줄 지시. */
	readonly instruction: string;
	/** 맡긴 세션이 일에 맞게 고른 모델·생각 깊이. 없으면 맡긴 세션과 같다. 맡긴 세션보다 높게는 쓰지 않는다. */
	readonly model?: string;
	readonly effort?: string;
}

/** 도우미로 쓸 수 있는지 볼 세션. */
export interface IHelperCandidate {
	readonly id: string;
	readonly kind: string;
	readonly cwd: string;
	readonly state: 'awake' | 'idle' | 'busy' | 'error';
	/** 답을 기다리는 권한·질문과 줄 선 메시지 수. */
	readonly pendingQuestions: number;
	readonly hidden: boolean;
	readonly issueKey?: string;
	/** 묶인 일감이 끝났는지. */
	readonly taskDone: boolean;
	readonly helperOf?: string;
	readonly helperDone?: boolean;
	/** 사용 한도에 걸려 멈춘 세션. */
	readonly limited?: boolean;
	readonly contextTokens?: number;
	readonly lastActivityAt: number;
}

export interface IHelperRequest {
	readonly tasks: readonly IHelperTask[];
	readonly reason?: string;
}

/** 오래 쉰 세션을 정리하기까지의 기본 시간. */
export const DEFAULT_IDLE_CLEANUP_MS = 6 * 60 * 60 * 1000;
/**
 * 한 번에 요청할 수 있는 도우미 수. 실제로 몇 개를 바로 띄울지는 PC 자원이 정하고(resourceBudget), 나머지는 줄 선다.
 * session-chat-mcp 의 같은 이름 상수와 같아야 한다 (요청과 응답을 맞추는 열쇠가 같은 일 목록으로 만들어진다).
 */
export const MAX_HELPERS_PER_REQUEST = 16;
/** 한 세션이 함께 부릴 수 있는 도우미 수 (일하는 것과 자원을 기다리는 것을 합쳐). 잘못된 요청이 끝없이 늘지 않게 막는 안전장치다. */
export const MAX_ACTIVE_HELPERS = 32;

const MAX_ALIAS = 24;
const ISSUE_KEY = /\b([A-Z][A-Z0-9_]+-\d+)\b/g;

// 맡길 AI 를 말하는 말: "코덱스로", "GPT-5 로", "지피티한테 맡겨", "codex 세션으로", "use codex", "클로드에게".
// "GPT가 만든 코드" 처럼 그 AI 를 일의 내용으로 말한 것은 맡길 AI 로 보지 않는다.
const CODEX_NAMES = String.raw`codex|코덱스|chat\s?gpt|챗\s?지피티|지피티|gpt(?:-?\d+(?:\.\d+)?[a-z]*)?|openai|오픈\s?ai|오픈에이아이`;
const CLAUDE_NAMES = String.raw`claude(?:\s?code)?|클로드(?:\s?코드)?`;
const KIND_TAIL = String.raw`(?:\s*(?:새\s*)?세션)?\s*(?:(?:으로|로|에게|한테|더러)(?:\s*(?:맡겨서|맡겨|시켜서|시켜|만들어서|만들어|열어서|열어))?(?![\p{L}\p{N}])|(?:을|를)?\s*(?:써서|써|사용해서|사용해|이용해서|이용해)|(?:에|에게|한테)?\s*(?:맡겨|시켜))`;
const KIND_REQUEST = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:use|using|with|via)\s+(?:(?<codexEn>${CODEX_NAMES})|(?<claudeEn>${CLAUDE_NAMES}))(?![\p{L}\p{N}])|(?:(?<codex>${CODEX_NAMES})|(?<claude>${CLAUDE_NAMES}))${KIND_TAIL})`, 'iu');
const KIND_LABEL: Record<DispatchKind, string> = { claude: 'Claude', codex: 'Codex' };

/** 지시에서 맡길 AI 를 읽는다. 말하지 않았으면 undefined. */
export function requestedKind(text: string): DispatchKind | undefined {
	const groups = KIND_REQUEST.exec(text)?.groups;
	if (!groups) {
		return undefined;
	}
	return groups['codex'] || groups['codexEn'] ? 'codex' : 'claude';
}

/** 맡길 AI 를 말한 부분을 뺀 지시. 세션 별칭을 지을 때 쓴다. */
export function withoutKindRequest(text: string): string {
	return text.replace(KIND_REQUEST, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}
const PARTICLES = ['에서는', '으로는', '에서', '으로', '에게', '한테', '까지', '부터', '처럼', '보다', '이랑', '하고', '이나', '이고', '은', '는', '이', '가', '을', '를', '에', '의', '도', '만', '로', '와', '과', '랑', '나'];
const ENDINGS = ['해주세요', '해줄래', '해주라', '해줘', '하세요', '해봐', '해라', '주세요', '줄래', '줘', '해요', '합니다', '해'];
const STOPWORDS = new Set(['다시', '지금', '이번', '그리고', '그거', '이거', '저거', '그것', '이것', '좀', '더', '빨리', '부탁', '세션', '에이전트', '관리창', '작업', '일', '것', '거', '수', '등', '및', '해서', '하고', '하는', '하기', '해주세요', '주세요', '줘', '있는', '없는', '같이', '계속', '먼저', '그냥', '정말', '모두', '전부', '한번', 'the', 'and', 'for', 'to', 'of',
	// 어느 일에나 붙는 동작과 흔한 낱말: 이것만 겹쳐서는 같은 일이라 보지 않는다.
	'수정', '고쳐', '고치기', '제작', '만들어', '만들기', '정리', '확인', '검토', '변경', '바꿔', '추가', '작성', '조사', '분석', '구현', '개선', '실행', '점검', '삭제', '지워',
	'찾기', '찾아', '찾아서', '설계', '번역', '요약', '살펴봐', '알려', '보고', '진행', '처리', '해결', '준비', '마무리', '시작', '어떻게', '됐어', '됐나',
	'화면', '파일', '코드', '기능', '문서', '버그', '오류', '에러', '결과', '내용', '부분', '문제', '테스트', '페이지', '폴더', '경로', '그림', '이미지', '사진', '선택지',
	'고치지', '보여', '주고', '하지', '말고', '물어봐', '물어', '골라', '고르기', '알려줘', '써줘', '만들고', '보고서', '나에게', '나한테', '우리']);
/** 별칭에서 뺄 군말. */
const FILLERS = new Set(['좀', '다시', '빨리', '한번', '어서', '얼른', '제발', '더']);
/** 별칭 낱말 끝에서 뗄 조사. 두 글자 낱말은 건드리지 않는다. */
const ALIAS_PARTICLES = ['을', '를', '은', '는', '이', '가', '의'];
/** 별칭 끝의 동사를 이름꼴로 바꾼다 (고쳐 → 수정). */
const ALIAS_VERBS: readonly (readonly [RegExp, string])[] = [
	[/^(?:고쳐|고치|고치기|고쳐서)$/, '수정'],
	[/^(?:만들어|만들|만들기|만들어서)$/, '제작'],
	[/^(?:찾아|찾아서|찾기)$/, '찾기'],
	[/^(?:바꿔|바꾸기|바꿔서)$/, '변경'],
	[/^(?:봐|살펴봐|봐서|보기)$/, '검토'],
	[/^(?:지워|지우기)$/, '삭제'],
	[/^(?:써|쓰기)$/, '작성'],
	[/^(?:그려|그리기)$/, '그리기'],
	[/^(?:돌려|돌리기)$/, '실행'],
	[/^(?:알려|알려줘)$/, '안내'],
	[/^(?<noun>.{2,}?)(?:해|해서|하기)$/, '$<noun>'],
];

function flat(text: unknown, max: number): string {
	if (typeof text !== 'string') {
		return '';
	}
	const value = text.replace(/\s+/g, ' ').trim();
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function stripEnd(word: string, suffixes: readonly string[]): string {
	for (const suffix of suffixes) {
		if (word.length > suffix.length + 1 && word.endsWith(suffix)) {
			return word.slice(0, -suffix.length);
		}
	}
	return word;
}

/** 지시를 비교할 낱말로 나눈다. 조사·명령형 어미·흔한 말은 뺀다. */
export function dispatchTerms(text: string): string[] {
	const terms = new Set<string>();
	// 경로와 웹 주소의 폴더 이름(users, appdata 등)은 일의 내용이 아니다.
	const plain = text.replace(/https?:\/\/\S+|(?:[A-Za-z]:)?(?:[\\/][^\s\\/]+){2,}[\\/]?/g, ' ');
	for (const raw of plain.toLowerCase().split(/[^\p{L}\p{N}_.-]+/u)) {
		const word = stripEnd(stripEnd(raw.replace(/^[.-]+|[.-]+$/g, ''), ENDINGS), PARTICLES);
		if (word.length >= 2 && !STOPWORDS.has(word) && !/^\d+$/.test(word)) {
			terms.add(word);
		}
	}
	return [...terms];
}

/** 에이전트가 정한 별칭을 다듬는다. 따옴표와 줄바꿈을 없애고 짧게 자른다. */
export function normalizeAlias(alias: unknown): string {
	return flat(typeof alias === 'string' ? alias.replace(/\s+/g, ' ').trim().replace(/^["'“‘「]+|["'”’」]+$/g, '') : '', MAX_ALIAS);
}

/** 지시나 작업 한 줄에서 세션 별칭을 만든다. 명령형 어미와 "~하는 중"을 떼고 앞 낱말 몇 개만 쓴다. */
export function aliasFromText(text: string): string {
	const line = text.replace(/\r\n/g, '\n').split('\n').map(part => part.trim()).find(part => part && !part.startsWith('/')) ?? '';
	let value = line.replace(/[*_`#>]+/g, ' ').replace(/\s+/g, ' ').trim()
		.replace(/[.!?~。]+$/, '')
		.replace(/\s*(?:해\s*주세요|해\s*줄래\??|해\s*주라|해\s*줘|해\s*봐|하세요|해라|부탁(?:해|합니다|드려요|드립니다)?|주세요|줘)$/, '')
		.replace(/\s*(?:하는|중인)?\s*중$/, '')
		.trim();
	// "화면 시안 고르기: 자세한 설명" 처럼 앞에 제목을 달았으면 제목만 쓴다.
	const head = /^(?<head>[^:：]{2,20})[:：]\s/.exec(value)?.groups?.head;
	if (head) {
		value = head.trim();
	}
	if (!value) {
		return '';
	}
	const words = value.split(' ')
		.filter(word => !FILLERS.has(word))
		.map(word => /^[\p{Script=Hangul}]{3,}$/u.test(word) ? stripEnd(word, ALIAS_PARTICLES) : word);
	if (words.length > 1 || ALIAS_VERBS.some(([pattern]) => pattern.test(words[0] ?? ''))) {
		const last = words.length - 1;
		const verb = ALIAS_VERBS.find(([pattern]) => pattern.test(words[last]));
		if (verb) {
			words[last] = words[last].replace(verb[0], verb[1]);
		}
	}
	value = '';
	for (const word of words) {
		const next = value ? `${value} ${word}` : word;
		if (next.length > 16 && value) {
			break;
		}
		value = next;
	}
	return normalizeAlias(value.replace(/[\s:：;,·\-–—]+$/, ''));
}

function contextOf(candidate: IDispatchCandidate): { name: string; rest: string } {
	const work = candidate.work;
	return {
		name: [candidate.name, candidate.baseName].filter(Boolean).join('\n').toLowerCase(),
		rest: [candidate.issueKey, work?.instruction, work?.task, work?.steps?.map(step => step.text).join('\n'), work?.report?.slice(0, 400)]
			.filter(Boolean).join('\n').toLowerCase(),
	};
}

function relevance(terms: readonly string[], candidate: IDispatchCandidate): { score: number; matched: string[] } {
	const { name, rest } = contextOf(candidate);
	let score = 0;
	const matched: string[] = [];
	for (const term of terms) {
		const stem = term.length >= 3 ? term.slice(0, -1) : term;
		if (name.includes(term) || name.includes(stem)) {
			score += 2;
			matched.push(term);
		} else if (rest.includes(term) || rest.includes(stem)) {
			score += 1;
			matched.push(term);
		}
	}
	// 이름에 나온 낱말이 하나도 없으면, 지난 일과 낱말이 셋은 겹쳐야 같은 일로 본다.
	return { score: score >= 2 && score === matched.length && matched.length < 3 ? 0 : score, matched };
}

/** 지시를 받을 세션을 정한다. */
export function planDispatch(text: string, candidates: readonly IDispatchCandidate[]): IDispatchPlan {
	const visible = candidates.filter(candidate => !candidate.hidden);
	const lower = text.toLowerCase();
	// 맡길 AI 를 말했으면, 콕 집은 세션이 아닌 한 그 AI 의 세션만 고른다.
	const asked = requestedKind(text);
	const kindOf = (candidate: IDispatchCandidate): DispatchKind => candidate.kind === 'codex' ? 'codex' : 'claude';
	const fits = (candidate: IDispatchCandidate) => !asked || kindOf(candidate) === asked;

	// 지시에 일감 키가 나오면 그 일감을 맡은 세션.
	for (const match of text.matchAll(ISSUE_KEY)) {
		const owner = visible.filter(candidate => candidate.issueKey === match[1]).sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
		if (owner) {
			return { route: 'continue', sessionId: owner.id, sessionName: owner.name, reason: `${match[1]} 을(를) 맡은 세션`, kind: kindOf(owner) };
		}
	}
	// 지시에 세션 이름이 나오면 그 세션. 긴 이름부터 맞춰 본다.
	const named = visible.flatMap(candidate => [candidate.name, candidate.baseName].filter((name): name is string => !!name && name.length >= 2).map(name => ({ candidate, name })))
		.sort((a, b) => b.name.length - a.name.length)
		.find(({ name }) => lower.includes(name.toLowerCase()));
	if (named) {
		return { route: 'continue', sessionId: named.candidate.id, sessionName: named.candidate.name, reason: `지시에 이름이 나온 세션`, kind: kindOf(named.candidate) };
	}
	// 하던 일과 낱말이 겹치는 세션. 바쁜 세션은 낱말만 겹쳐서는 고르지 않는다 (상관없는 일이 줄 서 기다리지 않게).
	// 이름이나 일감 키를 콕 집은 지시만 바쁜 세션 뒤에 줄 선다.
	const terms = dispatchTerms(asked ? withoutKindRequest(text) : text);
	const scored = visible.filter(candidate => fits(candidate) && candidate.state !== 'busy' && candidate.pendingQuestions === 0).map(candidate => ({ candidate, ...relevance(terms, candidate) }))
		.filter(item => item.score >= 2)
		.sort((a, b) => b.score - a.score || b.candidate.lastActivityAt - a.candidate.lastActivityAt);
	if (scored.length) {
		const best = scored[0];
		return { route: 'continue', sessionId: best.candidate.id, sessionName: best.candidate.name, reason: `"${best.matched.slice(0, 3).join(', ')}" 일을 하던 세션`, kind: kindOf(best.candidate) };
	}
	// 남는 세션. 아직 끝나지 않은 일감에 묶인 세션은 그 일감 몫이라 쓰지 않는다.
	const order = { awake: 0, idle: 1, error: 2, busy: 3 };
	const free = visible.filter(candidate => fits(candidate) && candidate.state !== 'busy' && candidate.pendingQuestions === 0 && (!candidate.issueKey || candidate.taskDone))
		.sort((a, b) => order[a.state] - order[b.state] || (a.contextTokens ?? 0) - (b.contextTokens ?? 0) || a.lastActivityAt - b.lastActivityAt);
	if (free.length) {
		const chosen = free[0];
		return { route: 'idle', sessionId: chosen.id, sessionName: chosen.name, reason: chosen.state === 'awake' ? '지시를 기다리던 세션' : '쉬고 있던 세션 (깨워서 맡김)', kind: kindOf(chosen) };
	}
	return {
		route: 'new', sessionName: aliasFromText(asked ? withoutKindRequest(text) : text) || '새 세션',
		reason: asked ? `남는 ${KIND_LABEL[asked]} 세션이 없어 ${KIND_LABEL[asked]}로 새로 만듦` : '남는 세션이 없어 새로 만듦',
		kind: asked ?? 'claude',
	};
}

/** 도우미 세션을 요청하는 도구인지 본다. Claude 는 mcp__session-chat__request_helpers, Codex 는 session-chat.request_helpers 로 부른다. */
export function isHelperRequestTool(name: string): boolean {
	return /(?:^|__|\.)request_helpers$/.test(name);
}

/** 도우미 이름을 다듬는다. session-chat MCP 서버도 같은 규칙으로 다듬어, 요청과 응답을 이름으로 맞춘다. */
export function helperTitle(title: unknown): string {
	return typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
}

/** request_helpers 입력을 읽는다. 맡길 일이 하나도 없으면 undefined. */
export function parseHelperRequest(input: unknown): IHelperRequest | undefined {
	const record = input && typeof input === 'object' ? input as Record<string, unknown> : undefined;
	const tasks = (Array.isArray(record?.['tasks']) ? record['tasks'] : [])
		.map(task => task && typeof task === 'object' ? task as Record<string, unknown> : {})
		.map(task => {
			const model = flat(task['model'], 80);
			const effort = flat(task['effort'], 20).toLowerCase();
			return {
				title: helperTitle(task['title']),
				instruction: typeof task['instruction'] === 'string' ? task['instruction'].trim().slice(0, 20000) : '',
				...(model ? { model } : {}),
				...(effort ? { effort } : {}),
			};
		})
		.filter(task => task.title && task.instruction)
		.slice(0, MAX_HELPERS_PER_REQUEST);
	if (!tasks.length) {
		return undefined;
	}
	const reason = flat(record?.['reason'], 200);
	return { tasks, reason: reason || undefined };
}

/**
 * 도우미로 먼저 쓸 쉬는 세션들 (좋은 것부터, 많아야 count 개).
 * 맡긴 세션과 같은 AI·같은 작업 폴더에서 쉬고 있고, 답을 기다리는 것이 없고, 끝나지 않은 일감이나 아직 하는 도우미 일에 묶이지 않은 세션.
 * 같은 세션의 도우미였던 세션(맥락을 안다)을 먼저, 그다음 깨어 있는 세션, 맥락이 짧은 세션, 오래 쉰 세션 순으로 고른다.
 */
export function pickIdleHelpers(candidates: readonly IHelperCandidate[], requester: { readonly id: string; readonly kind: string; readonly cwd: string }, count: number): string[] {
	const folder = (path: string) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
	const home = folder(requester.cwd);
	const order = { awake: 0, idle: 1, error: 2, busy: 3 };
	return candidates
		.filter(candidate => candidate.id !== requester.id && !candidate.hidden && candidate.kind === requester.kind && folder(candidate.cwd) === home
			&& (candidate.state === 'awake' || candidate.state === 'idle') && candidate.pendingQuestions === 0 && !candidate.limited
			&& (!candidate.issueKey || candidate.taskDone) && (!candidate.helperOf || candidate.helperDone))
		.sort((a, b) => Number(b.helperOf === requester.id) - Number(a.helperOf === requester.id)
			|| order[a.state] - order[b.state] || (a.contextTokens ?? 0) - (b.contextTokens ?? 0) || a.lastActivityAt - b.lastActivityAt)
		.slice(0, Math.max(0, count))
		.map(candidate => candidate.id);
}

/**
 * 도우미가 고른 모델·생각 깊이를 쓸 수 있는지. order 는 높은 것부터.
 * 맡긴 세션(ceiling)과 같거나 낮으면 requested, 높거나 모르는 값이면 undefined (맡긴 세션과 같게 둔다).
 * 맡긴 세션의 값을 모르면(기본값) assumed 를 맡긴 세션의 값으로 본다. 그것도 없으면 쓰지 않는다.
 */
export function allowedHelperChoice(requested: string | undefined, ceiling: string | undefined, order: readonly string[], assumed?: string): string | undefined {
	const want = requested ? order.indexOf(requested) : -1;
	if (want < 0) {
		return undefined;
	}
	const known = ceiling ? order.indexOf(ceiling) : -1;
	const limit = known >= 0 ? known : assumed ? order.indexOf(assumed) : -1;
	return limit >= 0 && want >= limit ? requested : undefined;
}

/** Claude 모델 이름(별칭이나 claude-opus-5-5 같은 ID)을 별칭으로. 모르는 이름은 undefined. */
export function claudeModelFamily(model: string | undefined): string | undefined {
	const lower = model?.toLowerCase() ?? '';
	return ['fable', 'opus', 'sonnet', 'haiku'].find(family => lower.includes(family));
}

/** 요청과 응답을 맞추는 열쇠. */
export function helperRequestKey(tasks: readonly IHelperTask[]): string {
	return tasks.map(task => task.title).join('|');
}

/** 오래 쉰 세션인지 본다. 항상 깨어 있게 한 세션, 숨긴 세션, 작업 중이거나 답을 기다리는 세션은 정리하지 않는다. */
export function isStale(candidate: IDispatchCandidate, now: number, afterMs: number): boolean {
	return afterMs > 0 && !candidate.keepAwake && !candidate.hidden && candidate.state !== 'busy' && candidate.pendingQuestions === 0
		&& now - candidate.lastActivityAt >= afterMs;
}
