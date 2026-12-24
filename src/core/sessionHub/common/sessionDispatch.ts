import { ISessionWork } from './sessionWork.js';

// 관리창의 "알아서 맡기기"와 세션 운영 규칙.
//
// 지시를 누가 받을지는 아래 순서로 정한다.
//   1. 그 일을 하던 세션: 지시에 일감 키나 세션 이름이 나오거나, 그 세션의 작업과 낱말이 많이 겹친다.
//   2. 남는 세션: 작업 중이 아니고 답을 기다리지 않는 세션. 깨어 있는 것, 대화가 가벼운 것 먼저.
//   3. 둘 다 없으면 새 세션을 만든다.
// 지시에 "코덱스로", "GPT 로", "클로드에게" 처럼 맡길 AI 를 말하면 그 AI 의 세션만 고르고, 새 세션도 그 AI 로 만든다.
// 말하지 않았으면 남은 사용량이 많은 AI 쪽에 더 준다 (아래 "남은 사용량에 따라 AI 고르기").
//
// 일감을 받은 세션은 대화를 비우고 시작하고, 이름은 그 일감이 끝날 때까지 일감 이름과 같다 (사용자가 지은 이름은 그대로 둔다).
// 일감 이름은 에이전트가 work_status 의 alias 로 정하고, 알려 주지 않으면 알린 작업에서 짓는다.
// 일감이 생기기 전까지는 지시에서 짧게 줄인 임시 이름을 쓴다.
// 일을 나눠야 하면 에이전트가 request_helpers 로 도우미 세션을 받는다.
// 오래 쉰 세션은 정리하되, 항상 깨어 있게 한 세션은 남긴다.

export type DispatchRoute = 'continue' | 'idle' | 'new';
/** 지시를 받을 AI. 세션 허브의 SessionKind 값과 같다. */
type DispatchKind = 'claude' | 'codex';

/** 지시를 받을 후보. 세션 허브의 세션에서 필요한 것만 추린다. */
export interface IDispatchCandidate {
	readonly id: string;
	readonly name: string;
	readonly kind?: string;
	readonly baseName?: string;
	readonly issueKey?: string;
	/** 작업 폴더. */
	readonly cwd?: string;
	/** 맡은 일감이 끝났다. 끝난 일감의 세션은 남는 세션으로 쓸 수 있다. */
	readonly taskDone?: boolean;
	readonly state: 'busy' | 'awake' | 'idle' | 'error';
	readonly pendingQuestions: number;
	readonly keepAwake: boolean;
	readonly hidden: boolean;
	readonly contextTokens?: number;
	readonly lastActivityAt: number;
	/** 마지막으로 일한 시각(밀리초). 단순한 세션 활동은 제외한다. */
	readonly lastWorkAt?: number;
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
	/** 받을 세션의 AI. new 는 새로 만들 세션의 AI (지시에서 말한 AI, 없으면 사용량 우선순위 또는 기본 AI). */
	readonly kind?: DispatchKind;
}

export interface IHelperTask {
	readonly kind?: DispatchKind;
	/** 도우미 이름이자 맡은 일 (짧게). */
	readonly title: string;
	/** 도우미에게 줄 지시. */
	readonly instruction: string;
	/** 맡긴 세션이 일에 맞게 고른 모델·생각 깊이. 없으면 맡긴 세션과 같다. 맡긴 세션보다 높게는 쓰지 않는다. */
	readonly model?: string;
	readonly effort?: string;
}

/** 도우미로 쓸 수 있는지 볼 세션. */
interface IHelperCandidate {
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

interface IHelperRequest {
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

/** 일감·세션 이름의 최대 글자 수. */
const MAX_ALIAS = 60;
/** 지시에서 지은 임시 이름의 최대 글자 수. */
const MAX_DRAFT_ALIAS = 24;
const ISSUE_KEY = /\b([A-Z][A-Z0-9_]+-\d+)\b/g;

// 맡길 AI 를 말하는 말: "코덱스로", "GPT-5 로", "지피티한테 맡겨", "codex 세션으로", "use codex", "클로드에게".
// "GPT가 만든 코드" 처럼 그 AI 를 일의 내용으로 말한 것은 맡길 AI 로 보지 않는다.
const CODEX_NAMES = String.raw`codex|코덱스|chat\s?gpt|챗\s?지피티|지피티|gpt(?:-?\d+(?:\.\d+)?[a-z]*)?|openai|오픈\s?ai|오픈에이아이`;
const CLAUDE_NAMES = String.raw`claude(?:\s?code)?|클로드(?:\s?코드)?`;
const KIND_TAIL = String.raw`(?:\s*(?:새\s*)?세션)?\s*(?:(?:으로|로|에게|한테|더러)(?:\s*(?:맡겨서|맡겨|시켜서|시켜|만들어서|만들어|열어서|열어))?(?![\p{L}\p{N}])|(?:을|를)?\s*(?:써서|써|사용해서|사용해|이용해서|이용해)|(?:에|에게|한테)?\s*(?:맡겨|시켜))`;
const KIND_REQUEST = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:use|using|with|via)\s+(?:(?<codexEn>${CODEX_NAMES})|(?<claudeEn>${CLAUDE_NAMES}))(?![\p{L}\p{N}])|(?:(?<codex>${CODEX_NAMES})|(?<claude>${CLAUDE_NAMES}))${KIND_TAIL})`, 'iu');
const KIND_LABEL: Record<DispatchKind, string> = { claude: 'Claude', codex: 'Codex' };

/** 지시에서 맡길 AI 를 읽는다. 말하지 않았으면 undefined. 설정을 말하는 모양으로 Claude 모델을 골랐으면("opus로 …") Claude 다. */
export function requestedKind(text: string): DispatchKind | undefined {
	const groups = KIND_REQUEST.exec(text)?.groups;
	if (!groups) {
		return requestsClaudeModel(text) ? 'claude' : undefined;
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
function dispatchTerms(text: string): string[] {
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

/** 에이전트가 정한 이름을 다듬는다. 따옴표와 줄바꿈을 없애고 너무 길면 자른다. */
export function normalizeAlias(alias: unknown, max = MAX_ALIAS): string {
	return flat(typeof alias === 'string' ? alias.replace(/\s+/g, ' ').trim().replace(/^["'“‘「]+|["'”’」]+$/g, '') : '', max);
}

/** 이름 없이 알린 작업 한 줄로 일감 이름을 짓는다. "로그인 오류 원인 찾는 중" → "로그인 오류 원인 찾기", "문서 정리 중" → "문서 정리". */
export function titleFromTask(task: string): string {
	return normalizeAlias(task.replace(/\s+/g, ' ').trim().replace(/[.!?~。…]+$/, '')
		.replace(/\s*하는 ?중$/, '').replace(/드는 ?중$/, '들기').replace(/는 ?중$/, '기').replace(/ 중$/, '')) || normalizeAlias(task);
}

/** 지시 한 줄에서 세션의 임시 이름을 만든다. 명령형 어미와 "~하는 중"을 떼고 앞 낱말 몇 개만 쓴다. */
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
	return normalizeAlias(value.replace(/[\s:：;,·\-–—]+$/, ''), MAX_DRAFT_ALIAS);
}

/** 하던 일을 견줄 때 보는 단계 수. 단계가 많은 세션은 어떤 지시와도 낱말이 겹쳐 엉뚱한 일을 떠안는다. */
const MATCH_STEPS = 20;

function contextOf(candidate: IDispatchCandidate): { name: string; rest: string } {
	const work = candidate.work;
	return {
		name: [candidate.name, candidate.baseName].filter(Boolean).join('\n').toLowerCase(),
		rest: [candidate.issueKey, work?.instruction, work?.task, work?.steps?.slice(0, MATCH_STEPS).map(step => step.text).join('\n'), work?.report?.slice(0, 400)]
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

// ---- 남은 사용량에 따라 AI 고르기 ----
//
// 지시에서 AI 를 말하지 않았으면, 남은 사용량이 많이 남은 AI 쪽에 일을 더 준다 (설정에서 끄고 켜고 기준을 고른다).
//   - 남은 양: 5시간·1주 창 가운데 가장 적게 남은 것 (모델별 1주 창은 보지 않는다). 다시 채워질 때가 지난 창은 다 남은 것으로 본다.
//   - 아낌 기준(reserve) 아래로 남은 AI 는 다른 AI 가 쓸 수 있으면 피한다 (하던 일을 이어 받는 것도).
//   - 둘 다 넉넉하면 차이가 margin(%p) 이상일 때만 많이 남은 쪽을 먼저 고른다. 하던 일·이름·일감 키로 콕 집은 세션은 그대로다.
//   - 설정에서 뺀 AI(excluded)는 사용량과 상관없이(사용량 따라 고르기를 꺼도) 알아서 맡기지 않는다. 하던 일도 다른 AI 에 맡긴다.
//     지시에서 그 AI 를 말하거나 세션을 콕 집으면 그대로 따른다. 남은 AI 가 로그인되지 않아도 제외한 AI 로 돌아가지 않는다.

/** 사용량에 따라 나누기 설정. */
export interface IUsageRouting {
	readonly enabled: boolean;
	/** 많이 남은 쪽을 먼저 고를 남은 양 차이 (%p). */
	readonly margin: number;
	/** 이만큼(%) 아래로 남은 AI 는 피한다. */
	readonly reserve: number;
	/** 사용량과 상관없이 알아서 맡기지 않을 AI (둘 다 뺄 수는 없다). */
	readonly excluded: readonly DispatchKind[];
}

export const DEFAULT_USAGE_ROUTING: IUsageRouting = { enabled: true, margin: 15, reserve: 10, excluded: [] };
const DISPATCH_KINDS: readonly DispatchKind[] = ['claude', 'codex'];

/** 설정 값을 쓸 수 있는 범위로 맞춘다. */
export function normalizeUsageRouting(value: Partial<IUsageRouting> | undefined): IUsageRouting {
	const clamp = (number: unknown, fallback: number, max: number) => Number.isFinite(Number(number)) ? Math.min(max, Math.max(0, Math.round(Number(number)))) : fallback;
	return {
		enabled: typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_USAGE_ROUTING.enabled,
		margin: clamp(value?.margin, DEFAULT_USAGE_ROUTING.margin, 100),
		reserve: clamp(value?.reserve, DEFAULT_USAGE_ROUTING.reserve, 90),
		excluded: normalizeExcluded(value?.excluded),
	};
}

/** 뺄 AI 목록을 다듬는다: 아는 AI 만, 겹치지 않게. 모두 빼면 맡길 데가 없으므로 아무것도 빼지 않는다. */
function normalizeExcluded(value: unknown): DispatchKind[] {
	const kinds = DISPATCH_KINDS.filter(kind => Array.isArray(value) && value.includes(kind));
	return kinds.length < DISPATCH_KINDS.length ? kinds : [];
}

/** AI 하나의 쓸 수 있는지와 남은 양. */
export interface IKindUsage {
	readonly kind: DispatchKind;
	readonly label: string;
	/** 설치되어 있고 로그인이 풀리지 않았다. */
	readonly available: boolean;
	/** 남은 양 (%). 모르면 undefined. */
	readonly remaining?: number;
}

/** planDispatch 에 넘기는 사용량 판단. */
export interface IUsagePreference {
	/** 먼저 고를 AI. */
	readonly prefer?: DispatchKind;
	/** 피할 AI (남은 양이 아낌 기준 아래). */
	readonly avoid: readonly DispatchKind[];
	readonly excluded?: readonly DispatchKind[];
	/** 사람에게 보일 까닭. */
	readonly note?: string;
}

/**
 * 남은 양을 볼 창: Claude 의 5시간·1주, Codex 의 primary(5시간)·secondary(1주).
 * 추가 사용량(overage)·모델별 1주(seven_day_opus 등) 창은 보지 않는다. 모델별 창은 그 모델을 쓰는 세션에만 걸리고
 * (다른 모델로 바꿔 계속할 수 있다), 추가 사용량 창은 앞 값을 이어 들고 가 한 번 막히면 늘 0 으로 보일 수 있어서다.
 */
const MAIN_WINDOWS = new Set(['five_hour', 'seven_day', 'primary', 'secondary']);

/** 사용량 창 목록에서 남은 양(%): 5시간·1주 창 가운데 가장 적게 남은 것. 막힌(rejected) 창은 0, 다시 채워질 때가 지난 창은 100. */
export function remainingPercent(windows: readonly { readonly id: string; readonly usedPercent: number; readonly resetsAt?: number; readonly status?: string }[] | undefined, now = Date.now()): number | undefined {
	const main = (windows ?? []).filter(window => MAIN_WINDOWS.has(window.id));
	if (!main.length) {
		return undefined;
	}
	return Math.min(...main.map(window => window.resetsAt && window.resetsAt <= now ? 100 : window.status === 'rejected' ? 0 : Math.max(0, 100 - window.usedPercent)));
}

/** AI 별 남은 양과 설정에서 뺀 AI 로 먼저 고를 AI 와 피할 AI 를 정한다. */
export function usagePreference(usages: readonly IKindUsage[], routing: IUsageRouting): IUsagePreference {
	const excluded = normalizeExcluded(routing.excluded);
	if (excluded.length) {
		const prefer = excluded[0] === 'claude' ? 'codex' : 'claude';
		const ready = usages.some(usage => usage.kind === prefer && usage.available);
		const note = `설정에서 ${KIND_LABEL[excluded[0]]} 빼 둠`;
		return { prefer, avoid: excluded, excluded, note: ready ? note : `${note} · ${KIND_LABEL[prefer]} 설치와 로그인을 확인하세요` };
	}
	return byRemaining(usages, routing);
}

/** 남은 양만으로 먼저 고를 AI 와 피할 AI 를 정한다. */
function byRemaining(usages: readonly IKindUsage[], routing: IUsageRouting): IUsagePreference {
	const usable = usages.filter(usage => usage.available);
	const missing = usages.filter(usage => !usage.available);
	if (usable.length === 1 && missing.length) {
		// 로그인이 풀렸거나 설치하지 않은 AI 에 맡기면 그 자리에서 실패한다.
		return { prefer: usable[0].kind, avoid: missing.map(usage => usage.kind), note: `${missing.map(usage => usage.label).join('·')} 로그인이 필요해 ${usable[0].label}에 맡김` };
	}
	if (!routing.enabled || usable.length < 2) {
		return { avoid: [] };
	}
	const percent = (value: number) => `${Math.round(value)}%`;
	const summary = usable.filter(usage => usage.remaining !== undefined).map(usage => `${usage.label} ${percent(usage.remaining!)}`).join(' · ');
	const low = usable.filter(usage => usage.remaining !== undefined && usage.remaining < routing.reserve);
	const ok = usable.filter(usage => !low.includes(usage));
	if (low.length && ok.length) {
		const best = [...ok].sort((a, b) => (b.remaining ?? -1) - (a.remaining ?? -1))[0];
		return { prefer: best.kind, avoid: low.map(usage => usage.kind), note: `${low.map(usage => usage.label).join('·')} 사용량이 ${routing.reserve}% 아래라 ${best.label}에 맡김 (남은 양 ${summary})` };
	}
	const known = ok.filter(usage => usage.remaining !== undefined).sort((a, b) => b.remaining! - a.remaining!);
	if (known.length === ok.length && known.length >= 2 && known[0].remaining! - known[1].remaining! >= routing.margin) {
		return { prefer: known[0].kind, avoid: [], note: `${known[0].label} 사용량이 더 많이 남음 (${summary})` };
	}
	return { avoid: [] };
}

// ---- 작업 폴더 ----
//
// 설정에서 앙상블이 만드는 에이전트의 기본 폴더와, 주제(낱말)별 작업 폴더를 정한다.
// 관리창 지시에 주제 낱말이 나오면 그 폴더에서 일하게 한다: 새 세션은 그 폴더로 만들고, 남는 세션은 그 폴더의 세션을 먼저 고르며,
// 다른 폴더의 세션이 받으면 그 세션의 작업 폴더를 옮긴다. 주제가 없으면 새 세션은 기본 폴더(없으면 최근 폴더·세션 전용 폴더)로 만든다.

/** 주제별 작업 폴더 하나. topic 은 쉼표로 나눈 낱말 (하나라도 지시에 나오면 맞음). */
export interface IFolderRule {
	readonly topic: string;
	readonly folder: string;
}

export interface IFolderSettings {
	/** 앙상블이 만드는 에이전트의 기본 작업 폴더. 없으면 최근 폴더, 그것도 없으면 세션 전용 폴더. */
	readonly defaultFolder?: string;
	readonly rules: readonly IFolderRule[];
}

const MAX_FOLDER_RULES = 50;

/** 주제 낱말 목록 (쉼표·줄바꿈으로 나눔, 앞뒤 빈칸 없이, 빈 것 빼고). */
export function topicWords(topic: string): string[] {
	return [...new Set(topic.split(/[,，\n]/).map(word => word.trim()).filter(Boolean))];
}

/** 설정 값을 다듬는다: 빈 주제·빈 폴더 규칙은 버리고, 낱말은 쉼표로 다시 잇는다. */
export function normalizeFolderSettings(value: Partial<IFolderSettings> | undefined): IFolderSettings {
	const text = (input: unknown, max: number) => typeof input === 'string' ? input.trim().slice(0, max) : '';
	const defaultFolder = text(value?.defaultFolder, 1000);
	const rules = (Array.isArray(value?.rules) ? value.rules : [])
		.map(rule => ({ topic: topicWords(text(rule?.topic, 500)).join(', '), folder: text(rule?.folder, 1000) }))
		.filter(rule => rule.topic && rule.folder)
		.slice(0, MAX_FOLDER_RULES);
	return defaultFolder ? { defaultFolder, rules } : { rules };
}

/** 지시에 맞는 주제 폴더. 여럿이 맞으면 더 긴 낱말이 맞은 것, 같으면 앞의 규칙. */
export function topicFolder(text: string, rules: readonly IFolderRule[]): { readonly rule: IFolderRule; readonly word: string } | undefined {
	const lower = text.toLowerCase();
	let best: { rule: IFolderRule; word: string } | undefined;
	for (const rule of rules) {
		for (const word of topicWords(rule.topic)) {
			if (topicWordIn(lower, word.toLowerCase()) && (!best || word.length > best.word.length)) {
				best = { rule, word };
			}
		}
	}
	return best;
}

/** 영어·숫자 낱말은 다른 낱말 속에 든 것은 치지 않는다 ("ui" 가 "build" 에 맞지 않게). 한글은 조사가 붙으니 포함이면 맞다. */
function topicWordIn(lower: string, word: string): boolean {
	if (!/^[a-z0-9]+$/.test(word)) {
		return lower.includes(word);
	}
	for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) {
		const before = lower[at - 1] ?? '';
		const after = lower[at + word.length] ?? '';
		if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) {
			return true;
		}
	}
	return false;
}

/** 폴더 경로를 견줄 꼴 (대소문자·구분자·끝 구분자 무시). */
export function sameFolder(a: string | undefined, b: string | undefined): boolean {
	const key = (path: string) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
	return !!a && !!b && key(a) === key(b);
}

/** 지시를 받을 세션을 정한다. usage 를 주면 AI 를 말하지 않은 지시를 남은 사용량에 따라 나눈다. folder 를 주면 그 폴더의 남는 세션을 먼저 고른다. */
export function planDispatch(text: string, candidates: readonly IDispatchCandidate[], usage?: IUsagePreference, folder?: string, defaultKind: DispatchKind = 'claude'): IDispatchPlan {
	const visible = candidates.filter(candidate => !candidate.hidden);
	const lower = text.toLowerCase();
	// 맡길 AI 를 말했으면, 콕 집은 세션이 아닌 한 그 AI 의 세션만 고른다.
	const asked = requestedKind(text);
	const kindOf = (candidate: IDispatchCandidate): DispatchKind => candidate.kind === 'codex' ? 'codex' : 'claude';
	// AI 를 말하지 않았을 때만 사용량을 따른다. 피할 AI 의 세션은 고르지 않고, 먼저 고를 AI 의 세션을 앞에 둔다.
	const avoid = !asked ? usage?.avoid ?? [] : [];
	const prefer = !asked ? usage?.prefer : undefined;
	const fits = (candidate: IDispatchCandidate) => (!asked || kindOf(candidate) === asked) && !avoid.includes(kindOf(candidate));
	const preferred = (candidate: IDispatchCandidate) => prefer && kindOf(candidate) === prefer ? 0 : 1;
	const inFolder = (candidate: IDispatchCandidate) => folder && !sameFolder(candidate.cwd, folder) ? 1 : 0;
	const because = (reason: string, kind: DispatchKind) => usage?.note && kind === prefer ? `${reason} · ${usage.note}` : reason;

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
		.find(({ candidate, name }) => {
			const key = name.toLowerCase();
			if (!usage?.excluded?.includes(kindOf(candidate)) || asked === kindOf(candidate)) {
				return lower.includes(key);
			}
			// 제외한 AI는 이름이 일반 문장에 우연히 나온 것만으로 선택하지 않는다.
			for (let i = lower.indexOf(key); i >= 0; i = lower.indexOf(key, i + 1)) {
				const before = lower.slice(0, i);
				const after = lower.slice(i + key.length);
				const quoted = /(?:^|[\s,])["'“‘]$/.test(before) && /^["'”’]\s*세션/.test(after);
				const recipient = !asked && /(?:^|[\s,])$/.test(before) && /^\s*세션(?:에|에게|한테|으로)\s*(?:전달|맡|보내|넘겨|요청|시켜)/.test(after);
				if (quoted || recipient) {
					return true;
				}
			}
			return false;
		});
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
	// 하던 일과 직접 지정은 위에서 처리했다. 새 일은 마지막 작업 후 6시간이 지나야 맡긴다.
	const cutoff = Date.now() - 6 * 60 * 60 * 1000;
	const free = visible.filter(candidate => (candidate.lastWorkAt === undefined || candidate.lastWorkAt <= cutoff)
		&& fits(candidate) && candidate.state !== 'busy' && candidate.pendingQuestions === 0 && (!candidate.issueKey || candidate.taskDone))
		.sort((a, b) => preferred(a) - preferred(b) || inFolder(a) - inFolder(b) || order[a.state] - order[b.state] || (a.contextTokens ?? 0) - (b.contextTokens ?? 0) || a.lastActivityAt - b.lastActivityAt);
	// 먼저 고를 AI 의 남는 세션이 없으면, 다른 AI 의 남는 세션보다 먼저 고를 AI 로 새 세션을 만든다.
	if (free.length && (!prefer || kindOf(free[0]) === prefer)) {
		const chosen = free[0];
		return { route: 'idle', sessionId: chosen.id, sessionName: chosen.name, reason: because(chosen.state === 'awake' ? '지시를 기다리던 세션' : '쉬고 있던 세션 (깨워서 맡김)', kindOf(chosen)), kind: kindOf(chosen) };
	}
	const kind = asked ?? prefer ?? defaultKind;
	return {
		route: 'new', sessionName: aliasFromText(asked ? withoutKindRequest(text) : text) || '새 세션',
		reason: asked ? `남는 ${KIND_LABEL[asked]} 세션이 없어 ${KIND_LABEL[asked]}로 새로 만듦`
			: prefer ? because(`남는 ${KIND_LABEL[prefer]} 세션이 없어 ${KIND_LABEL[prefer]}로 새로 만듦`, prefer) : '남는 세션이 없어 새로 만듦',
		kind,
	};
}

/** 도우미 세션을 요청하는 도구인지 본다. Claude 는 mcp__session-chat__request_helpers, Codex 는 session-chat.request_helpers 로 부른다. */
export function isHelperRequestTool(name: string): boolean {
	return /(?:^|__|\.)request_helpers$/.test(name);
}

/** 도우미 이름을 다듬는다. session-chat MCP 서버도 같은 규칙으로 다듬어, 요청과 응답을 이름으로 맞춘다. */
function helperTitle(title: unknown): string {
	return typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
}

/** request_helpers 입력을 읽는다. 맡길 일이 하나도 없으면 undefined. */
export function parseHelperRequest(input: unknown): IHelperRequest | undefined {
	const record = input && typeof input === 'object' ? input as Record<string, unknown> : undefined;
	const tasks = (Array.isArray(record?.['tasks']) ? record['tasks'] : [])
		.map(task => task && typeof task === 'object' ? task as Record<string, unknown> : {})
		.map(task => {
			const kind = flat(task['kind'], 10).toLowerCase();
			const model = flat(task['model'], 80);
			const effort = flat(task['effort'], 20).toLowerCase();
			return {
				title: helperTitle(task['title']),
				...(kind === 'claude' || kind === 'codex' ? { kind: kind as DispatchKind } : {}),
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

/** 아는 Claude 모델 계열 (높은 것부터). */
export const CLAUDE_FAMILIES: readonly string[] = ['fable', 'opus', 'sonnet', 'haiku'];

/** Claude 모델 이름(별칭이나 claude-opus-5-5 같은 ID)을 별칭으로. 새 계열은 claude-<계열>-<판> 꼴에서 읽는다. 모르는 이름은 undefined. */
export function claudeModelFamily(model: string | undefined): string | undefined {
	const lower = model?.toLowerCase() ?? '';
	return CLAUDE_FAMILIES.find(family => lower.includes(family)) ?? /^claude-(?<family>[a-z]+)-\d/.exec(lower)?.groups?.['family'];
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

/**
 * 에이전트가 알려 준 모델 ID 를 화면에 보일 이름으로 줄인다. 예: claude-opus-5-5 → Opus 5.5, claude-sonnet-4-5-20250929 → Sonnet 4.5,
 * claude-opus-5-5[1m] → Opus 5.5 · 1M. 모르는 모양이면 그대로 둔다.
 */
export function modelDisplayName(model: string | undefined): string | undefined {
	const value = model?.trim();
	if (!value) {
		return undefined;
	}
	const wide = /\[1m\]$/i.test(value);
	const base = value.replace(/\[[^\]]*\]$/, '');
	const match = /^claude-(?<family>[a-z]+)-(?<major>\d+)(?:-(?<minor>\d{1,2}))?(?:-\d{8})?$/i.exec(base);
	if (!match?.groups) {
		return value;
	}
	const { family, major, minor } = match.groups;
	const name = `${family[0].toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor !== undefined ? `.${minor}` : ''}`;
	return wide ? `${name} · 1M` : name;
}

// ---- 지시에 적은 세션 설정 ----
//
// 관리창 지시에 "모델 opus, 생각 high, 권한 전체로" 처럼 모델·생각 깊이(노력)·권한을 적으면 그 설정으로 맡긴다.
// 앙상블을 고치는 지시에는 "권한·모델·opus" 같은 말이 일의 내용으로 자주 나온다. 그래서 설정을 말하는 모양일 때만 읽는다.
//   - 설정 이름 뒤 값: 값 뒤가 (으)로 · 쉼표 · ; · / · 글 끝일 때 ("권한 전체로", "생각 high,"). "권한 전체를 갖게" 는 아니다.
//   - 값 뒤 설정 이름: 이름 뒤에 (으)로 가 붙을 때 ("편집 권한으로", "opus 모델로"). "모든 권한 검사" 는 아니다.
//   - 이름표 없는 모델 이름("opus로"): 지시 맨 앞에 설정을 늘어놓은 부분이거나, 판 번호·맡기는 말이 붙을 때 ("오퍼스 4.5 로", "opus로 맡겨").
//   - 모델 이름 바로 뒤의 깊이 말: "오퍼스 높음으로", "opus high,". 어디서든 읽는다 (모델과 깊이 말이 붙어 (으)로 로 끝나는 꼴은 일의 내용이 거의 아니다).
//   - 맡길 AI 를 말한 바로 뒤("클로드로 …")도 설정을 늘어놓는 자리로 본다: "클로드로 오퍼스, 생각 높음으로", "클로드로 높음으로".
//     이 자리에서는 쉼표로 끝낸 모델 이름("오퍼스,")과 이름표 없는 깊이 말도 읽는다. 앞에 모델 없이 홀로 쓴 깊이 말은
//     수준 이름꼴(높음·낮음·high 등)만 읽는다 ("클로드로 최대로 빨리 끝내줘", "클로드로 중간으로 옮겨줘" 는 아니다).
//   - 늘어놓은 자리에서 쉼표·빈칸으로 끝낸 모델 이름은 뒤에 다른 설정이 이어질 때만 읽는다 ("opus, sonnet 비교해줘" 는 아니다).
//   - 모델 이름(또는 모델+깊이 말) 뒤에 또 모델 이름이 이어지면 늘어놓은 목록이라 읽지 않는다 ("opus high, sonnet medium 고르게").
// 그 AI 가 받지 않는 값(Codex 에 opus 등)은 버린다. 설정처럼 보이는데 못 읽은 말은 unreadSettings 로 알린다.

/** 설정을 고를 목록 (공급자 선택지에서 필요한 것만). */
interface ISettingChoices {
	readonly models: readonly { readonly id: string; readonly label: string; readonly disabled?: boolean }[];
	readonly efforts: readonly { readonly id: string }[];
	readonly permissionModes: readonly { readonly id: string; readonly label: string }[];
}

interface IRequestedSettings {
	readonly model?: string;
	readonly effort?: string;
	readonly permissionMode?: string;
}

const CLAUDE_MODEL_ALIASES: Record<string, string> = {
	fable: 'fable', 페이블: 'fable', opus: 'opus', 오퍼스: 'opus', 오푸스: 'opus', sonnet: 'sonnet', 소네트: 'sonnet', 소넷: 'sonnet', haiku: 'haiku', 하이쿠: 'haiku',
};
const EFFORT_ALIASES: Record<string, string> = {
	low: 'low', minimal: 'low', 낮게: 'low', 낮음: 'low', 낮은: 'low', 조금: 'low', 적게: 'low',
	medium: 'medium', mid: 'medium', 중간: 'medium', 보통: 'medium',
	high: 'high', 높게: 'high', 높음: 'high', 높은: 'high', 깊게: 'high', 많이: 'high',
	xhigh: 'xhigh', 'x-high': 'xhigh', 'extra high': 'xhigh', '아주 높게': 'xhigh', '매우 높게': 'xhigh', '아주 높음': 'xhigh', '매우 높음': 'xhigh', '아주 깊게': 'xhigh', '매우 깊게': 'xhigh',
	max: 'max', maximum: 'max', 최대: 'max', 최대로: 'max', 최고: 'max', 최고로: 'max', '가장 높게': 'max', '가장 깊게': 'max',
};
/**
 * 수준을 뜻하는 이름꼴의 깊이 말. 앞에 모델 이름 없이 맡길 AI 뒤에 홀로 올 때는 이것만 깊이로 읽는다
 * ("클로드로 높음으로"). "최대로 빨리", "중간으로 옮겨", "보통으로 정리", "minimal로 디자인" 의 부사·보통 낱말은 일의 내용이다.
 */
const LEVEL_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'x-high', 'extra high', 'max', '낮음', '높음', '아주 높음', '매우 높음']);

/** 홀로 써도 깊이로 읽는 말: 수준 이름꼴이거나, 별칭이 아닌 공급자의 깊이 ID. */
function levelEffort(word: string): boolean {
	const lower = word.toLowerCase();
	return LEVEL_EFFORTS.has(lower) || !Object.prototype.hasOwnProperty.call(EFFORT_ALIASES, lower);
}
/** 권한 뜻 → 공급자마다의 권한 ID 후보 (앞의 것부터 그 공급자에 있는 것을 쓴다). */
const PERMISSION_ALIASES: Record<string, readonly string[]> = {
	전체: ['bypassPermissions', 'full-access'], 전부: ['bypassPermissions', 'full-access'], 모두: ['bypassPermissions', 'full-access'], 모든: ['bypassPermissions', 'full-access'],
	풀: ['bypassPermissions', 'full-access'], full: ['bypassPermissions', 'full-access'], 'full access': ['full-access', 'bypassPermissions'], 최대: ['bypassPermissions', 'full-access'],
	생략: ['bypassPermissions', 'full-access'], '확인 생략': ['bypassPermissions', 'full-access'], '확인 없이': ['bypassPermissions', 'full-access'], 무시: ['bypassPermissions', 'full-access'],
	bypass: ['bypassPermissions', 'full-access'], yolo: ['bypassPermissions', 'full-access'], '전체 접근': ['full-access', 'bypassPermissions'],
	편집: ['acceptEdits', 'workspace-write'], '편집 허용': ['acceptEdits', 'workspace-write'], '편집 자동': ['acceptEdits', 'workspace-write'], '작업 폴더': ['workspace-write', 'acceptEdits'],
	계획: ['plan'], plan: ['plan'],
	자동: ['auto', 'auto-review'], auto: ['auto', 'auto-review'], '자동 검토': ['auto-review', 'auto'], '자동 확인': ['auto', 'auto-review'],
	읽기: ['read-only', 'plan'], '읽기 전용': ['read-only', 'plan'], 'read only': ['read-only', 'plan'],
	확인: ['manual', 'ask'], 묻기: ['manual', 'ask'], 물어보기: ['manual', 'ask'], 승인: ['manual', 'ask'], '실행 전 확인': ['manual', 'ask'], 수동: ['manual', 'ask'],
};

const MODEL_KEY = String.raw`모델|model`;
const EFFORT_KEY = String.raw`노력(?:\s?정도)?|생각(?:\s?(?:깊이|정도|수준))?|추론(?:\s?(?:강도|정도|수준))?|사고(?:\s?(?:깊이|수준))?|effort|reasoning|thinking`;
const PERMISSION_KEY = String.raw`권한(?:\s?(?:모드|설정))?|permissions?|approval`;
/** 설정 이름과 값 사이에 올 수 있는 것: 조사·쌍점. */
const GLUE = String.raw`\s*(?:은|는|을|를|이|가|:|=)?\s*`;
/**
 * 바뀜을 설명하는 꼴: "권한을 전체로 바꾸는 단추가", "opus로 바꿔도", "자동으로 바꾸면", "high로 되면". 설정 요청이 아니라 일의 내용이다.
 * "전체로 해서/해줘", "opus로 바꿔서/바꿔 줘", "맡겨" 같은 요청은 그대로 읽는다.
 */
const DESCRIBES_CHANGE = String.raw`\s*(?:바꾸|바꿔도|바꿨|바뀌|바뀐|변경하|변경해도|변경했|변경되|변경된|되|돼도|됐|된|하면|해도|하는|한(?![\p{L}\p{N}])|했|설정하면|설정해도|설정되|설정된|가면|가는|간(?![\p{L}\p{N}])|넘어가|올리면|올려도|내리면|내려도|둔(?![\p{L}\p{N}])|두는|두던|돌리는|돌린|돌리던|쓰는|쓴(?![\p{L}\p{N}])|쓰던|맞춘|맞추는|놓은|놓는|있는|인(?![\p{L}\p{N}]))`;
/** 조사 (으)로. "로직" 처럼 다른 낱말의 앞부분이 아니고, 바뀜을 설명하는 꼴이 뒤따르지 않는다. */
const TO = String.raw`(?:으로|로)(?![\p{L}\p{N}])(?!${DESCRIBES_CHANGE})`;
/** 값이 설정을 말하는 모양으로 끝난다: (으)로 · 쉼표 · ; · / · 글 끝. "권한 전체를 갖게", "모델 sonnet 이름이" 는 아니다. */
const VALUE_END = String.raw`(?=\s*(?:${TO}|[,;/·]|$))`;
/** 이름표 없이 쓴 모델 이름을 일을 맡기는 말로 볼 때: "opus로 맡겨". ("만들어"는 "하이쿠로 만들어줘" 처럼 글 짓기와 겹쳐 뺀다.) */
const DELEGATE = String.raw`\s*(?:맡겨|시켜|열어|돌려)`;
/** 보통 낱말이기도 한 모델 이름(시 형식 하이쿠·소네트 등). 이름표("모델")나 판 번호가 있을 때만 모델로 읽는다. */
const COMMON_WORD_MODELS = new Set(['하이쿠', '소네트', '소넷', '페이블']);
/** 설정 하나를 다 읽은 뒤 따라오는 (으)로. */
const TRAIL = String.raw`\s*(?:${TO})?`;

function escapeAlternation(names: readonly string[]): string {
	return [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length)
		.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s_-]+/g, String.raw`[\s_-]*`)).join('|');
}

function normalized(value: string): string {
	return value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

interface ISettingPatterns {
	/** 설정 이름 뒤에 값: "권한 전체로", "생각 high,", "모델: sonnet /". */
	readonly after: RegExp;
	/** 값 뒤에 설정 이름과 (으)로: "편집 권한으로", "opus 모델로". */
	readonly before: RegExp;
}

function settingPatterns(key: string, values: readonly string[], flags: string): ISettingPatterns | undefined {
	const alternation = escapeAlternation(values);
	if (!alternation) {
		return undefined;
	}
	return {
		after: new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${key})${GLUE}(?<value>${alternation})${VALUE_END}${TRAIL}`, flags),
		before: new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${alternation})\s*(?:${key})\s*${TO}`, flags),
	};
}

/** 이름표 없이 쓴 모델 이름: "opus로", "오퍼스 4.5 로". version·delegate 가 붙었는지도 돌려준다. */
function bareModelPattern(names: readonly string[], flags: string): RegExp | undefined {
	const alternation = escapeAlternation(names);
	return alternation ? new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${alternation})(?<version>\s?\d+(?:\.\d+)?)?\s*${TO}(?<delegate>${DELEGATE})?`, flags) : undefined;
}

interface ISettingHit {
	readonly kind: 'model' | 'effort' | 'permission';
	readonly value: string;
	readonly start: number;
	readonly end: number;
}

interface ISettingVocabulary {
	readonly models: readonly string[];
	readonly efforts: readonly string[];
	readonly permissions: readonly string[];
}

/** 설정을 늘어놓는 자리의 시작: 지시 맨 앞, 그리고 맡길 AI 를 말한 바로 뒤 ("클로드로 …"). afterKind 는 뒤의 것. */
function listStarts(text: string): { readonly at: number; readonly afterKind: boolean }[] {
	const starts = [{ at: 0, afterKind: false }];
	for (const match of text.matchAll(new RegExp(KIND_REQUEST.source, 'giu'))) {
		starts.push({ at: match.index! + match[0].length, afterKind: true });
	}
	return starts;
}

/** 설정 말을 찾는 틀 (한 번 만들어 여러 번 쓴다). */
interface ISettingMatchers {
	readonly groups: readonly (readonly [ISettingHit['kind'], ISettingPatterns | undefined])[];
	/** 이름표 없는 모델 + (으)로: "opus로", "오퍼스 4.5 로 맡겨". */
	readonly bare?: RegExp;
	/** 모델 바로 뒤 깊이 말 (늘어놓은 자리에서): "오퍼스 높음으로", "opus, high,", "오퍼스 높음." */
	readonly pair?: RegExp;
	/** 모델 바로 뒤 깊이 말 (문장 가운데에서): 마침표 끝은 읽지 않는다 ("기본값은 opus high. 도우미는 …" 은 일의 내용). */
	readonly pairAnywhere?: RegExp;
	/** 쉼표·빈칸으로 끝낸 모델 이름 (늘어놓은 자리에서만): "오퍼스,", "오퍼스 생각 높음으로" 의 "오퍼스". */
	readonly loose?: RegExp;
	/** 이름표 없는 깊이 말 + (으)로·쉼표 (모델 뒤에서): "오퍼스, 중간으로". */
	readonly effort?: RegExp;
	/** 수준 이름꼴 깊이 말만 (앞에 모델 없이 맡길 AI 뒤에서): "클로드로 높음으로". */
	readonly level?: RegExp;
}

function settingMatchers(vocabulary: ISettingVocabulary, flags: string): ISettingMatchers {
	const models = escapeAlternation(vocabulary.models);
	const efforts = escapeAlternation(vocabulary.efforts);
	const levels = escapeAlternation(vocabulary.efforts.filter(levelEffort));
	// 뒤에 또 모델 이름이 이어지면 고른 것이 아니라 늘어놓은 목록이다 ("opus, sonnet 비교", "opus high, sonnet medium 고르게").
	const notList = models ? String.raw`(?!\s*[,;/·]?\s*(?:${models})(?![\p{L}\p{N}]))` : '';
	/** 설정 하나의 끝: (으)로 · 쉼표(뒤가 모델 목록이 아닐 때) · 마침표(period 일 때) · 글 끝. */
	const ends = (list: string, period: boolean) => String.raw`(?:${TO}|(?=\s*(?:[,;/·]${list}${period ? String.raw`|\.(?=\s|$)` : ''}|$)))`;
	// 판 번호는 중간에서 끊겨 맞지 않는다 ("opus 4.5" 를 "opus 4" 로 읽지 않는다).
	const version = String.raw`(?<version>\s?\d+(?:\.\d+)?(?!\.?\d))?`;
	const pair = (period: boolean) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${models})${version}\s*,?\s*(?<effort>${efforts})\s*${ends(notList, period)}`, flags);
	return {
		groups: [
			['model', settingPatterns(MODEL_KEY, vocabulary.models, flags)],
			['effort', settingPatterns(EFFORT_KEY, vocabulary.efforts, flags)],
			['permission', settingPatterns(PERMISSION_KEY, vocabulary.permissions, flags)],
		],
		bare: bareModelPattern(vocabulary.models, flags),
		pair: models && efforts ? pair(true) : undefined,
		pairAnywhere: models && efforts ? pair(false) : undefined,
		loose: models ? new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${models})${version}(?![\p{L}\p{N}])(?<comma>\s*[,;/·])?${notList}`, flags) : undefined,
		// 모델 뒤 깊이 말도 뒤에 모델 목록이 이어지면 목록이다 ("opus high, sonnet medium" 의 "high,").
		effort: efforts ? new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${efforts})\s*${ends(notList, true)}`, flags) : undefined,
		// 홀로 쓴 깊이 말은 뒤에 모델이 이어져도 된다 ("클로드로 높음, 오퍼스로").
		level: levels ? new RegExp(String.raw`(?<![\p{L}\p{N}])(?<value>${levels})\s*${ends('', true)}`, flags) : undefined,
	};
}

/** 이름표 없이 쓴 보통 낱말 모델 이름(하이쿠 등)은 판 번호가 있어야 모델이다. */
function plainWordModel(match: RegExpExecArray): boolean {
	return COMMON_WORD_MODELS.has(match.groups!['value']) && !match.groups!['version'];
}

/**
 * 설정을 늘어놓은 자리 하나를 앞에서부터 읽는다. 읽은 설정과 읽기를 멈춘 자리를 돌려준다.
 * 쉼표·빈칸으로 끝낸 모델 이름은 맡길 AI 를 말한 뒤 쉼표로 끝냈거나, 뒤에 다른 설정이 이어질 때만 쓴다.
 */
function readList(text: string, start: number, afterKind: boolean, matchers: ISettingMatchers): { hits: ISettingHit[]; end: number } {
	const hits: ISettingHit[] = [];
	let pending: ISettingHit[] = [];
	let position = start;
	let end = start;
	let lastWasModel = false;
	const hit = (kind: ISettingHit['kind'], value: string, from: number, length: number): ISettingHit => ({ kind, value, start: from, end: from + length });
	for (;;) {
		const skipped = /^[\s,;/·]*/u.exec(text.slice(position))![0].length;
		const at = position + skipped;
		const rest = text.slice(at);
		const sticky = (pattern: RegExp | undefined) => {
			const match = pattern ? new RegExp(pattern.source, pattern.flags).exec(rest) : null;
			return match && match.index === 0 ? match : null;
		};
		const confirm = (found: ISettingHit[], length: number, model: boolean) => {
			hits.push(...pending, ...found);
			pending = [];
			position = at + length;
			end = position;
			lastWasModel = model;
		};
		let match: RegExpExecArray | null = null;
		let read = false;
		for (const [kind, patterns] of matchers.groups) {
			match = sticky(patterns?.after) ?? sticky(patterns?.before);
			if (match) {
				confirm([hit(kind, match.groups!['value'], at, match[0].length)], match[0].length, kind === 'model');
				read = true;
				break;
			}
		}
		if (read) {
			continue;
		}
		if ((match = sticky(matchers.pair)) && !plainWordModel(match)) {
			const effortAt = at + match[0].indexOf(match.groups!['effort'], match.groups!['value'].length);
			confirm([hit('model', match.groups!['value'], at, match[0].length), hit('effort', match.groups!['effort'], effortAt, match[0].length - (effortAt - at))], match[0].length, false);
			continue;
		}
		if ((match = sticky(matchers.bare)) && !plainWordModel(match)) {
			confirm([hit('model', match.groups!['value'], at, match[0].length)], match[0].length, true);
			continue;
		}
		// 이름표 없는 깊이 말: 모델 뒤에서는 별칭 모두, 맡길 AI 뒤에 홀로 오면 수준 이름꼴만 ("클로드로 최대로 빨리" 는 아니다).
		const effortPattern = lastWasModel ? matchers.effort : afterKind ? matchers.level : undefined;
		if (effortPattern && (match = sticky(effortPattern))) {
			confirm([hit('effort', match.groups!['value'], at, match[0].length)], match[0].length, false);
			continue;
		}
		if ((match = sticky(matchers.loose)) && !plainWordModel(match)) {
			const found = hit('model', match.groups!['value'], at, match[0].length);
			const restAfter = rest.slice(match[0].length);
			if (afterKind && match.groups!['comma'] !== undefined || afterKind && /^\s*$/u.test(restAfter)) {
				confirm([found], match[0].length, true);
			} else {
				// 뒤에 다른 설정이 이어져야 쓴다 ("opus, sonnet 비교해줘" 는 모델을 고른 것이 아니다).
				pending.push(found);
				position = at + match[0].length;
				lastWasModel = true;
			}
			continue;
		}
		break;
	}
	return { hits, end };
}

/**
 * 설정을 말한 곳을 찾는다. 설정 이름과 붙은 값은 설정을 말하는 모양일 때만, 이름표 없는 모델 이름은 지시 맨 앞·맡길 AI 를 말한 뒤에
 * 설정을 늘어놓은 부분에 있거나 판 번호·맡기는 말·깊이 말이 붙었을 때만 본다 ("이 문장을 하이쿠로 바꿔줘" 는 아니다).
 */
function findSettings(text: string, vocabulary: ISettingVocabulary): ISettingHit[] {
	const matchers = settingMatchers(vocabulary, 'iu');
	const hits: ISettingHit[] = [];
	for (const { at, afterKind } of listStarts(text)) {
		hits.push(...readList(text, at, afterKind, matchers).hits);
	}

	// 그 밖의 곳: 설정 이름과 붙은 값, 깊이 말이 붙은 모델 이름, 판 번호·맡기는 말이 붙은 모델 이름
	const add = (kind: ISettingHit['kind'], value: string, start: number, end: number) => hits.push({ kind, value, start, end });
	for (const [kind, patterns] of matchers.groups) {
		for (const pattern of [patterns?.after, patterns?.before]) {
			for (const match of pattern ? text.matchAll(new RegExp(pattern.source, 'giu')) : []) {
				add(kind, match.groups!['value'], match.index!, match.index! + match[0].length);
			}
		}
	}
	for (const match of matchers.pairAnywhere ? text.matchAll(new RegExp(matchers.pairAnywhere.source, 'giu')) : []) {
		if (!plainWordModel(match as RegExpExecArray)) {
			add('model', match.groups!['value'], match.index!, match.index! + match[0].length);
			add('effort', match.groups!['effort'], match.index!, match.index! + match[0].length);
		}
	}
	for (const match of matchers.bare ? text.matchAll(new RegExp(matchers.bare.source, 'giu')) : []) {
		if (match.groups!['version'] || (match.groups!['delegate'] && !COMMON_WORD_MODELS.has(match.groups!['value']))) {
			add('model', match.groups!['value'], match.index!, match.index! + match[0].length);
		}
	}
	return hits.sort((a, b) => a.start - b.start);
}

/** 모델 이름의 별칭: 공급자 목록의 ID·이름과 Claude 계열 이름. */
function modelAliases(choices: ISettingChoices): Map<string, string> {
	const aliases = new Map<string, string>();
	for (const choice of choices.models) {
		if (!choice.disabled) {
			aliases.set(normalized(choice.id), choice.id);
			aliases.set(normalized(choice.label), choice.id);
		}
	}
	for (const [alias, family] of Object.entries(CLAUDE_MODEL_ALIASES)) {
		if (choices.models.some(choice => choice.id === family && !choice.disabled)) {
			aliases.set(alias, family);
		}
	}
	return aliases;
}

/**
 * 지시 글에 적은 모델·생각 깊이(노력)·권한. 그 AI 의 선택지에 있는 값만 돌려준다.
 * 예: "opus 로 생각 high, 권한 전체로 로그인 고쳐줘" → { model: 'opus', effort: 'high', permissionMode: 'bypassPermissions' }
 * "모든 권한 검사 로직 고쳐줘", "haiku 모델 지원 추가해줘" 처럼 그 말이 일의 내용이면 읽지 않는다.
 */
export function requestedSettings(text: string, choices: ISettingChoices): IRequestedSettings {
	const models = modelAliases(choices);
	const permissionNames = [...Object.keys(PERMISSION_ALIASES), ...choices.permissionModes.flatMap(choice => [choice.id, choice.label])];
	const hits = findSettings(text, {
		models: [...models.keys()],
		efforts: [...Object.keys(EFFORT_ALIASES), ...choices.efforts.map(choice => choice.id)],
		permissions: permissionNames,
	});
	const result: { model?: string; effort?: string; permissionMode?: string } = {};
	const first = (kind: ISettingHit['kind']) => hits.find(hit => hit.kind === kind)?.value;
	const model = first('model');
	if (model) {
		result.model = models.get(normalized(model));
	}
	const effort = first('effort');
	if (effort) {
		const id = EFFORT_ALIASES[normalized(effort)] ?? normalized(effort);
		const ids = choices.efforts.map(choice => choice.id);
		// 그 AI 에 없는 가장 높은 깊이(Codex 의 max 등)는 그 AI 의 가장 높은 깊이로 맞춘다.
		result.effort = ids.includes(id) ? id : id === 'max' && ids.length ? ids[ids.length - 1] : undefined;
	}
	const permission = first('permission');
	if (permission) {
		const key = normalized(permission);
		const direct = choices.permissionModes.find(choice => normalized(choice.id) === key || normalized(choice.label) === key);
		const meant = PERMISSION_ALIASES[key] ?? Object.entries(PERMISSION_ALIASES).find(([alias]) => normalized(alias) === key)?.[1] ?? [];
		result.permissionMode = direct?.id ?? meant.find(id => choices.permissionModes.some(choice => choice.id === id));
	}
	return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined)) as IRequestedSettings;
}

/** 두 낱말의 편집 거리 (넣기·빼기·바꾸기·이웃 바꿈 한 번씩 1). 짧은 낱말만 견준다. */
function editDistance(a: string, b: string): number {
	const x = [...a], y = [...b];
	const d = Array.from({ length: x.length + 1 }, (_, i) => Array.from({ length: y.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
	for (let i = 1; i <= x.length; i++) {
		for (let j = 1; j <= y.length; j++) {
			d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) {
				d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
			}
		}
	}
	return d[x.length][y.length];
}

/**
 * 모델 이름을 잘못 쓴 것 같은 낱말 ("오퍼그", "opsu"): 아는 이름과 한 글자만 다르다.
 * 아는 이름 그대로이거나 아는 이름에 조사가 붙은 낱말("오퍼스가", "opus와")은 아니다.
 */
function nearModelName(word: string): boolean {
	const lower = word.toLowerCase();
	const names = Object.keys(CLAUDE_MODEL_ALIASES);
	return [...lower].length >= 3 && !names.some(name => lower.startsWith(name)) && names.some(name => [...name].length >= 3 && editDistance(lower, name) === 1);
}

/**
 * 설정을 늘어놓는 자리(지시 맨 앞, 맡길 AI 를 말한 뒤)에 설정처럼 보이는데 읽지 못한 말이 있으면 그 말 ("오퍼그 높음 으로").
 * 맡긴 뒤 "설정을 못 읽었습니다" 로 알려, 모델·생각 깊이가 바뀌지 않은 것을 바로 알게 한다. 없으면 undefined.
 */
export function unreadSettings(text: string, choices: ISettingChoices): string | undefined {
	const read = requestedSettings(text, choices);
	const vocabulary: ISettingVocabulary = { ...ANY_SETTINGS, models: [...ANY_SETTINGS.models, ...choices.models.map(choice => choice.id)] };
	const matchers = settingMatchers(vocabulary, 'iu');
	const effortWords = new Set(Object.keys(EFFORT_ALIASES));
	const levelWords = new Set(Object.keys(EFFORT_ALIASES).filter(levelEffort));
	for (const { at, afterKind } of listStarts(text)) {
		const { end } = readList(text, at, afterKind, matchers);
		// 멈춘 자리부터 문장 끝까지의 앞 낱말 셋
		const rest = /^[\s,;/·]*([^.?!。\n]*)/u.exec(text.slice(end))![1];
		const words = rest.split(/\s+/).filter(Boolean).slice(0, 3);
		let flagged = -1;
		let missing = false;
		for (let i = 0; i < words.length; i++) {
			const word = words[i].replace(/[,;/·]+$/u, '');
			const stem = word.replace(/(?:으로|로)$/u, '');
			const toFollows = stem !== word || /^(?:으로|로)$/u.test(words[i + 1] ?? '') || /[,;/·]$/u.test(words[i]);
			const effortNext = effortWords.has((words[i + 1] ?? '').replace(/(?:으로|로)?[,;/·]*$/u, '').toLowerCase());
			// 지시 맨 앞의 낱말("오피스 문서 정리")은 (으)로·쉼표·깊이 말이 붙었을 때만 잘못 쓴 모델 이름으로 본다.
			if (nearModelName(stem) && !read.model && (afterKind || toFollows || effortNext)) {
				flagged = i;
				missing = true;
			} else if ((flagged >= 0 ? effortWords : afterKind ? levelWords : new Set<string>()).has(stem.toLowerCase()) && toFollows && !read.effort) {
				// 잘못 쓴 모델 이름 뒤에서는 깊이 별칭 모두, 맡길 AI 뒤에 홀로 오면 읽기와 같이 수준 이름꼴만 본다.
				flagged = i;
				missing = true;
			} else if (flagged < 0) {
				// 설정처럼 보이는 말이 앞에 없으면 더 보지 않는다 (지시의 본문).
				break;
			}
		}
		if (missing) {
			const last = /^(?:으로|로)$/u.test(words[flagged + 1] ?? '') ? flagged + 1 : flagged;
			return words.slice(0, last + 1).join(' ');
		}
	}
	return undefined;
}

/** AI 를 가리지 않고 설정을 찾을 때 쓰는 말 (별칭을 지을 때, Claude 모델 이름으로 AI 를 고를 때). */
const ANY_SETTINGS: ISettingVocabulary = {
	models: Object.keys(CLAUDE_MODEL_ALIASES),
	efforts: Object.keys(EFFORT_ALIASES),
	permissions: Object.keys(PERMISSION_ALIASES),
};

/** 지시가 설정을 말하는 모양으로 Claude 모델을 골랐다 ("opus로 …", "모델 sonnet 으로"). */
function requestsClaudeModel(text: string): boolean {
	return findSettings(text, ANY_SETTINGS).some(hit => hit.kind === 'model');
}

/** 설정을 말한 부분("모델 opus,", "생각 high,", "권한 전체로")을 뺀 지시. 세션 별칭을 지을 때 쓴다. */
export function withoutSettingRequests(text: string): string {
	const hits = findSettings(text, ANY_SETTINGS);
	if (!hits.length) {
		return text;
	}
	let result = '';
	let at = 0;
	for (const hit of hits) {
		if (hit.start >= at) {
			result += text.slice(at, hit.start) + ' ';
			at = hit.end;
		}
	}
	// 설정을 지운 자리에 남은 구두점("정리해줘. ,")도 지운다.
	return (result + text.slice(at)).replace(/(?:^|\s)[\s,;/·.]+(?=\s|$)/gu, ' ').replace(/^[\s,;/·]+|[\s,;/·]+$/gu, '').replace(/[ \t]{2,}/g, ' ').trim();
}
