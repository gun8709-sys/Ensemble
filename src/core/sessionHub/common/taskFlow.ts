import { ITaskEvent, TaskActor, TaskStatus } from './sessionHub.js';
import { IWorkStep } from './sessionWork.js';

// AI일감의 일생: 생기는 규칙, 기록 형식, 흐름 그래프 배치.
//
// 탄생
//   1. 일감이 없는 세션에서 에이전트가 일을 시작했다고 알리면(work_status, 할 일 목록, 도우미 요청, 커밋) 새 일감이 생긴다.
//      키는 AI-<번호>, 목적은 그 일을 시킨 지시, 이름은 에이전트가 정한 작업 이름(없으면 알린 작업)이다.
//      짧은 질문·답처럼 일을 알리지 않은 대화는 일감이 되지 않는다. 앞에서 나눈 이야기가 있으면 일감이 생길 때 대화를 비우고
//      받은 지시로 다시 시작한다 (이미 파일을 고쳤거나 도우미를 부른 차례는 그대로 이어 간다).
//   2. 사용자가 직접 만들 수도 있다: 보드의 "+ 일감 배정"이나 새 세션의 일감 키, scripts/task-event.mjs.
// 사는 동안
//   3. 일감이 있는 세션이 받는 지시·질문·답·보고·커밋은 모두 그 일감의 사건이다.
//      지시에 다른 일감의 키를 적으면 그 일감으로 옮겨 간다. 끝난 일감의 키를 적으면 그 일감이 다시 열린다.
//   4. 끝난 일감의 세션이 새 지시를 받으면 옛 일감에서 풀리고, 일을 시작할 때 새 일감이 생긴다.
//      이때 에이전트의 대화를 비우고 빈 대화로 시작한다 (화면의 대화 기록은 남는다). 옛 일감의 대화는 따로 두어,
//      지시에 그 일감의 키를 적으면 그 대화로 돌아간다. 하던 차례가 있으면 끝난 뒤에 바꾼다.
//      다른 세션과 도우미의 답은 그 세션에 말을 걸 때(도우미면 맡길 때) 하던 일감의 대화로 돌아가서 받는다.
//      지금 일감에 남은 일(하는 차례, 검토, 답을 기다리는 질문, 한도·오류로 멈춘 일)과 사용자가 시킨 말이 먼저다.
//      세션 이름은 맡은 일감의 이름과 같고 일감이 끝날 때까지 바뀌지 않는다. 사용자가 지은 이름은 그대로 둔다.
//   5. 도우미(request_helpers)는 같은 일감의 갈래다. 나눔(fork)에서 갈라지고, 도우미 결과(join)에서 합쳐진다.
//      인계(handoff)는 줄기가 다른 세션으로 이어지는 것이다. 도우미는 늘 새로 만들고, 끝나면 결과와 대화·고친 파일·돌린 시험을
//      맡긴 세션에 모두 넘긴 뒤 세션과 임시 자료를 지운다.
//   6. 완성도는 에이전트가 알린 단계 가운데 끝낸 단계의 비율이다 (세션이 여럿이면 평균). 끝나기 전에는 95% 를 넘지 않는다.
//      담당 세션이 일감을 끝까지 책임진다. 단계가 남은 채 쉬면 이어서 하라고 부르고, 거듭 불러도 그대로면 문제로 알린다.
//      사용자에게 알리는 보고는 완료·문제·요청한 것뿐이다 (common/taskDuty).
// 끝
//   7. 작업 보고와 자동 종료는 검토로 보낸다. 사용자가 완료로 옮기면 새 일을 받는다.
//   8. 저장소에 올린 변경(CL)은 에이전트가 실행한 git commit·git push·p4 submit 의 출력에서 찾아 기록한다.
//   9. 끝날 때 총 작업 시간, 에이전트마다 일한 시간의 합, 참여한 에이전트 수를 완료 사건에 남긴다 (measureTaskWork).
//
// 작업 시간
//   작업 하나는 한 세션이 지시를 받거나 새 작업을 알린 때부터 그 작업의 마지막 기록까지다.
//   보고한 뒤 새 지시를 받거나 새 작업을 알리면 다음 작업이 된다. 도우미 결과(합침)는 같은 작업을 잇는다.
//   작업 중에 갈라져 나간 도우미는 그 작업에 참여한 에이전트다. 보고마다 그 차례에 일한 시간이 실린다.
//
// 기록 형식: 사건 하나가 events.jsonl 의 한 줄(ITaskEvent)이다. 사건은 고치지 않고 덧붙이기만 한다.

// ---- 일감 키 ----

const LOCAL_KEY = /^AI-(?<number>\d+)$/;

/** 앙상블이 스스로 지은 일감 키인지 본다 (AI-<번호>). */
export function isLocalTaskKey(key: string | undefined): boolean {
	return !!key && LOCAL_KEY.test(key);
}

/** 다음 일감 키. 지금까지 쓴 가장 큰 번호 다음이다. */
export function nextLocalTaskKey(keys: Iterable<string>): string {
	let max = 0;
	for (const key of keys) {
		const number = LOCAL_KEY.exec(key)?.groups?.number;
		if (number) {
			max = Math.max(max, Number(number));
		}
	}
	return `AI-${max + 1}`;
}

/** 글에 나온 일감 키 후보 (대문자로). 실제로 있는 일감인지는 부르는 쪽이 본다. */
export function mentionedTaskKeys(text: string): string[] {
	const keys = new Set<string>();
	for (const match of text.matchAll(/(?<![A-Za-z0-9_-])(?<key>[A-Za-z][A-Za-z0-9_]*-\d+)(?![A-Za-z0-9_-])/g)) {
		keys.add(match.groups!.key.toUpperCase());
	}
	return [...keys];
}

/** 지금 대화를 다루는 명령 (압축, 컨텍스트·사용량 보기). 새 일을 시킨 것이 아니다. */
export function isConversationCommand(text: string): boolean {
	return /^\s*\/(?:compact|context|cost|usage)(?![\w-])/.test(text);
}

/** 글이 일감 키로 시작하면 그 키 ("AI-12 이어서 해줘", "[AI-12] 피드백: …"). 말만 한 것이 아니라 그 일감을 시킨 것으로 본다. */
export function addressedTaskKey(text: string): string | undefined {
	return /^\s*\[?(?<key>[A-Za-z][A-Za-z0-9_]*-\d+)(?![A-Za-z0-9_-])/.exec(text)?.groups!.key.toUpperCase();
}

// ---- 완성도 ----

/** 단계 가운데 끝낸 단계의 비율 (0~100). 단계가 없으면 undefined. */
export function stepProgress(steps: readonly IWorkStep[] | undefined): number | undefined {
	if (!steps?.length) {
		return undefined;
	}
	return Math.round(steps.filter(step => step.status === 'done').length / steps.length * 100);
}

/** 앞선 단계 목록에는 없던, 새로 끝난 단계. */
export function newlyDoneSteps(before: readonly IWorkStep[] | undefined, after: readonly IWorkStep[]): IWorkStep[] {
	const done = new Set((before ?? []).filter(step => step.status === 'done').map(step => step.text));
	return after.filter(step => step.status === 'done' && !done.has(step.text));
}

/** 일감의 완성도. 끝났으면 100, 단계를 알린 적이 없으면 undefined. */
export function taskProgress(events: readonly ITaskEvent[], status: TaskStatus): number | undefined {
	if (status === 'done' || status === 'review') {
		return 100;
	}
	const latest = new Map<string, number>();
	for (const event of events) {
		if (event.kind === 'feedback' && event.status === 'doing' && event.actor === 'user') { latest.clear(); }
		if (typeof event.progress === 'number' && Number.isFinite(event.progress)) {
			latest.set(event.sessionId ?? '', Math.max(0, Math.min(100, event.progress)));
		}
	}
	if (!latest.size) {
		return undefined;
	}
	const values = [...latest.values()];
	return Math.min(95, Math.round(values.reduce((sum, value) => sum + value, 0) / values.length));
}

// ---- 지금 작업 세션 ----

/** 일감을 눌러 옮겨 갈 세션. working 은 그 세션이 지금 이 일감을 들고 있는지 (아니면 마지막으로 일하고 쉬는 중). */
interface ITaskWorkSession {
	readonly id: string;
	readonly working: boolean;
}

/** taskWorkSession 이 보는 세션 값 (ISessionHubSession 의 일부). */
interface ITaskWorkCandidate {
	readonly issueKey?: string | undefined;
	readonly hidden?: boolean;
	readonly helperOf?: string;
	readonly lastActivityAt?: number;
}

/**
 * 일감의 지금 작업 세션 (PC·휴대폰 일감 보드와 작업 흐름이 함께 쓴다). 엔진의 '완료까지 하기'와 같은 기준이다.
 * - 후보: 이 일감에 남은 세션 가운데 살아 있고 숨기지 않은 세션 (숨긴 세션은 사용자가 볼 수 없는 곳이라 고르지 않는다).
 * - 이 일감을 든 후보가 있으면 도우미 아닌 세션 먼저, 그다음 마지막으로 움직인 세션 (working).
 * - 없으면 마지막으로 움직인 후보가 다른 일감 없이 쉬고 있을 때만 그 세션. 다른 일감을 하고 있거나 후보가 없으면 없다.
 */
export function taskWorkSession(sessionIds: readonly string[], issueKey: string, sessions: ReadonlyMap<string, ITaskWorkCandidate>): ITaskWorkSession | undefined {
	const candidates = sessionIds.flatMap((id, order) => {
		const session = sessions.get(id);
		return session && !session.hidden ? [{ id, session, order }] : [];
	});
	type Candidate = typeof candidates[number];
	const recent = (a: Candidate, b: Candidate) => (b.session.lastActivityAt ?? 0) - (a.session.lastActivityAt ?? 0) || b.order - a.order;
	const holder = candidates.filter(candidate => candidate.session.issueKey === issueKey)
		.sort((a, b) => Number(!!a.session.helperOf) - Number(!!b.session.helperOf) || recent(a, b))[0];
	if (holder) {
		return { id: holder.id, working: true };
	}
	const last = [...candidates].sort(recent)[0];
	return last && !last.session.issueKey ? { id: last.id, working: false } : undefined;
}

// ---- 누가 ----

/** 사건을 일으킨 쪽. 기록에 없으면 종류로 짐작한다. */
export function taskEventActor(event: ITaskEvent): TaskActor {
	if (event.actor) {
		return event.actor;
	}
	switch (event.kind) {
		case 'feedback':
		case 'answer':
			return 'user';
		case 'message':
			return event.fromSessionId ? 'agent' : 'user';
		case 'born':
		case 'assign':
		case 'status':
		case 'note':
			return 'system';
		default:
			return 'agent';
	}
}

// ---- 저장소에 올린 변경 ----

interface ITaskDelivery {
	readonly kind: 'commit' | 'push';
	readonly vcs: 'git' | 'p4';
	/** 커밋 해시 또는 변경 목록 번호. git push 로 새 가지만 올렸으면 가지 이름. */
	readonly cl: string;
	readonly summary: string;
	readonly branch?: string;
}

/** 도구 입력에서 실행한 명령을 꺼낸다 (Claude Bash 의 command, Codex 의 command 배열). */
export function toolCommandText(rawInput: unknown): string | undefined {
	if (typeof rawInput === 'string') {
		return rawInput;
	}
	const command = rawInput && typeof rawInput === 'object' ? (rawInput as { command?: unknown }).command : undefined;
	if (typeof command === 'string') {
		return command;
	}
	if (Array.isArray(command)) {
		return command.filter(part => typeof part === 'string').join(' ');
	}
	return undefined;
}

/**
 * 명령의 출력에서 저장소에 남긴 변경을 찾는다.
 * git commit·cherry-pick·rebase 의 "[가지 해시] 제목", git push 의 "해시..해시 가지 -> 가지", p4 submit 의 "Change N submitted."
 */
export function findDeliveries(command: string, output: string): ITaskDelivery[] {
	const found: ITaskDelivery[] = [];
	if (/\bgit\b/.test(command)) {
		for (const match of output.matchAll(/^\[(?<branch>.+?)(?: \(root-commit\))? (?<hash>[0-9a-f]{7,40})\] (?<title>.+)$/gm)) {
			const groups = match.groups!;
			found.push({ kind: 'commit', vcs: 'git', cl: groups.hash, summary: groups.title.trim(), branch: groups.branch });
		}
		if (/\bpush\b/.test(command)) {
			const remote = /^To (?<remote>\S+)/m.exec(output)?.groups?.remote;
			for (const match of output.matchAll(/^\s*[+*!= -]?\s*(?:(?<from>[0-9a-f]{7,40})\.\.\.?(?<to>[0-9a-f]{7,40})|\[new branch\]|\[new tag\])\s+(?<source>\S+) -> (?<target>\S+)/gm)) {
				const groups = match.groups!;
				found.push({
					kind: 'push', vcs: 'git', cl: groups.to ?? groups.target,
					summary: `${remote ? `${remote} ` : ''}${groups.target} 에 올림`, branch: groups.target,
				});
			}
		}
	}
	if (/\bp4\b/.test(command) && /\bsubmit\b/.test(command)) {
		for (const match of output.matchAll(/Change (?<cl>\d+)(?: renamed change (?<renamed>\d+) and)? submitted\./g)) {
			const groups = match.groups!;
			found.push({ kind: 'commit', vcs: 'p4', cl: groups.renamed ?? groups.cl, summary: '변경 목록 제출' });
		}
	}
	return found;
}

// ---- 일감 요약 ----

interface ITaskSummary extends ITaskEffort {
	readonly purpose?: string;
	readonly createdAt: number;
	readonly closedAt?: number;
	readonly changes: readonly string[];
	readonly origin?: string;
}

/** 사건들에서 목적·생긴 때·끝난 때·올린 변경·작업 시간을 뽑는다. 사건은 시간순이어야 한다. */
export function summarizeTaskEvents(events: readonly ITaskEvent[], status: TaskStatus): ITaskSummary {
	let purpose: string | undefined;
	let origin: string | undefined;
	let closedAt: number | undefined;
	const changes: string[] = [];
	for (const event of events) {
		if (event.kind === 'born') {
			purpose ??= event.purpose || undefined;
			origin ??= event.origin;
		}
		if ((event.kind === 'commit' || event.kind === 'push') && event.cl && !changes.includes(event.cl)) {
			changes.push(event.cl);
		}
		if (event.status) {
			closedAt = event.status === 'done' ? event.ts : undefined;
		}
	}
	// 목적을 따로 남기지 않은 일감(직접 배정 등)은 처음 받은 지시를 목적으로 본다.
	purpose ??= events.find(event => event.kind === 'message' && !event.fromSessionId)?.summary;
	return {
		purpose, origin, createdAt: events[0]?.ts ?? 0, closedAt: status === 'done' ? closedAt ?? events[events.length - 1]?.ts : undefined, changes,
		...measureTaskWork(events, status).effort,
	};
}

// ---- 작업 시간과 참여한 에이전트 ----

/** 일을 하지 않은 사건: 상태 바꿈, 메모, 배정. 작업을 열지 않는다. */
const QUIET_KINDS = new Set(['status', 'note', 'assign']);

/** 작업 하나. 무엇이 작업인지는 위 규칙의 "작업 시간" 에 있다. */
export interface ITaskWorkUnit {
	/** 작업을 한 세션 (흐름 그래프의 줄). */
	readonly lane: string;
	/** 작업 시간을 보일 카드: 작업 시작(work)이 있으면 그 사건, 없으면 작업의 첫 사건. */
	readonly headId: string;
	readonly startedAt: number;
	/** 마지막 기록. 도우미가 더 늦게 끝났으면 그때. */
	readonly endedAt: number;
	/** 참여한 에이전트 세션: 이 세션, 이 작업에서 갈라진 도우미와 그 도우미의 도우미. */
	readonly agents: readonly string[];
	/** 참여한 에이전트마다 일한 시간을 더한 값. */
	readonly agentMs: number;
	/** 아직 끝나지 않았다: 보고하기 전이거나 도우미가 아직 일한다. */
	readonly open: boolean;
}

interface ITaskEffort {
	/** 누군가 이 일감을 하고 있던 시간. 작업이 겹친 시간은 한 번만 센다. */
	readonly workMs: number;
	/** 에이전트마다 일한 시간을 더한 값. */
	readonly agentMs: number;
	/** 일한 에이전트 세션 수. */
	readonly agentCount: number;
}

interface ITaskWork {
	readonly units: readonly ITaskWorkUnit[];
	/** 단계 끝(step) 사건 → 그 단계에 걸린 시간 (같은 작업의 앞 사건부터). */
	readonly stepMs: ReadonlyMap<string, number>;
	readonly effort: ITaskEffort;
}

interface IWorkDraft {
	readonly lane: string;
	headId: string;
	hasWork: boolean;
	startedAt: number;
	lastAt: number;
	lastKind: string;
	/** 보고에 실린 차례 시간의 합. */
	turnMs: number;
	timed: boolean;
	/** 맡긴 작업이 있는 도우미 작업. */
	adopted: boolean;
	/** 합쳐지거나 인계해서 끝났다. */
	closed: boolean;
	readonly agents: Set<string>;
	readonly children: IWorkDraft[];
}

/** 사건들을 작업으로 나누고, 작업마다 걸린 시간과 참여한 에이전트를 센다. */
export function measureTaskWork(events: readonly ITaskEvent[], status: TaskStatus): ITaskWork {
	const sorted = [...events].sort((a, b) => a.ts - b.ts);
	const drafts: IWorkDraft[] = [];
	/** 세션 줄 → 지금 이어지는 작업. */
	const current = new Map<string, IWorkDraft>();
	/** 도우미 줄 → 그 도우미를 낳은 작업과 갈라진 때. 도우미의 다음 작업이 가져간다. */
	const forks = new Map<string, { parent: IWorkDraft; ts: number }>();
	const stepMs = new Map<string, number>();

	for (const event of sorted) {
		const lane = laneOfEvent(event);
		if (!lane || QUIET_KINDS.has(event.kind)) {
			continue;
		}
		let draft = current.get(lane);
		const instruction = event.kind === 'message' || event.kind === 'feedback';
		// 보고한 뒤 받은 지시, 또는 이미 작업을 알린 뒤 알린 새 작업은 다음 작업이다.
		if (draft && ((instruction && draft.lastKind === 'report') || (event.kind === 'work' && draft.hasWork))) {
			draft = undefined;
		}
		if (draft) {
			if (event.kind === 'step') {
				stepMs.set(event.id, Math.max(0, event.ts - draft.lastAt));
			}
		} else {
			const fork = forks.get(lane);
			forks.delete(lane);
			draft = {
				lane, headId: event.id, hasWork: false, startedAt: Math.min(fork?.ts ?? event.ts, event.ts), lastAt: event.ts, lastKind: event.kind,
				turnMs: 0, timed: false, adopted: !!fork, closed: false, agents: new Set([lane]), children: [],
			};
			fork?.parent.children.push(draft);
			drafts.push(draft);
			current.set(lane, draft);
		}
		if (event.kind === 'work' && !draft.hasWork) {
			draft.hasWork = true;
			draft.headId = event.id;
		}
		if ((event.kind === 'report' || event.kind === 'question') && typeof event.durationMs === 'number' && event.durationMs > 0) {
			// 차례는 일감이 생기기 전(지시를 받은 때)부터 셌을 수 있다. 작업의 시작을 그때로 당긴다.
			draft.turnMs += event.durationMs;
			draft.timed = true;
			draft.startedAt = Math.min(draft.startedAt, event.ts - event.durationMs);
		}
		if (event.kind === 'fork' && event.toSessionId && event.toSessionId !== lane) {
			// 맡긴 도우미는 아직 아무것도 남기지 않았어도 이 작업에 참여한 것이다.
			draft.agents.add(event.toSessionId);
			const helper = current.get(event.toSessionId);
			if (helper && !helper.adopted && helper.startedAt >= draft.startedAt && !containsWork(helper, draft)) {
				// 도우미의 첫 기록이 나눔보다 먼저 남았다. 그 작업을 이 작업의 갈래로 삼는다.
				helper.adopted = true;
				helper.startedAt = Math.min(helper.startedAt, event.ts);
				draft.children.push(helper);
			} else {
				forks.set(event.toSessionId, { parent: draft, ts: event.ts });
			}
		}
		if ((event.kind === 'join' || event.kind === 'handoff') && event.fromSessionId && event.fromSessionId !== lane) {
			const finished = current.get(event.fromSessionId);
			if (finished) {
				finished.closed = true;
			}
			if (event.kind === 'join') {
				draft.agents.add(event.fromSessionId);
			}
		}
		draft.lastAt = Math.max(draft.lastAt, event.ts);
		draft.lastKind = event.kind;
	}

	const done = status === 'done' || status === 'review';
	const resolved = new Map<IWorkDraft, ITaskWorkUnit>();
	const own = (draft: IWorkDraft) => draft.timed ? draft.turnMs : draft.lastAt - draft.startedAt;
	const resolve = (draft: IWorkDraft): ITaskWorkUnit => {
		let unit = resolved.get(draft);
		if (!unit) {
			const children = draft.children.map(resolve);
			const agents = new Set(draft.agents);
			for (const child of children) {
				child.agents.forEach(agent => agents.add(agent));
			}
			const open = !done && !draft.closed && current.get(draft.lane) === draft && (draft.lastKind !== 'report' || children.some(child => child.open));
			unit = {
				lane: draft.lane, headId: draft.headId, startedAt: draft.startedAt,
				endedAt: Math.max(draft.lastAt, ...children.map(child => child.endedAt)),
				agents: [...agents], agentMs: own(draft) + children.reduce((sum, child) => sum + child.agentMs, 0), open,
			};
			resolved.set(draft, unit);
		}
		return unit;
	};
	const units = drafts.map(resolve);

	// 작업이 겹친 시간은 한 번만 센다.
	let workMs = 0;
	let coveredUntil = -Infinity;
	for (const unit of [...units].sort((a, b) => a.startedAt - b.startedAt)) {
		const from = Math.max(unit.startedAt, coveredUntil);
		if (unit.endedAt > from) {
			workMs += unit.endedAt - from;
		}
		coveredUntil = Math.max(coveredUntil, unit.endedAt);
	}
	const agents = new Set(drafts.flatMap(draft => [...draft.agents]));
	return { units, stepMs, effort: { workMs, agentMs: drafts.reduce((sum, draft) => sum + own(draft), 0), agentCount: agents.size } };
}

/** 작업 안에 (그 갈래까지 따라가) 다른 작업이 들어 있나. 서로를 갈래로 삼는 고리를 막는다. */
function containsWork(draft: IWorkDraft, target: IWorkDraft): boolean {
	return draft === target || draft.children.some(child => containsWork(child, target));
}

// ---- 흐름 그래프 ----

/** 세션 없이 남은 사건만 있을 때의 줄기. */
const TASK_TRUNK_LANE = '__task__';

interface ITaskFlowNode {
	readonly event: ITaskEvent;
	readonly lane: string;
	readonly row: number;
	readonly column: number;
	readonly actor: TaskActor;
}

/** next: 같은 세션의 다음 사건, fork: 도우미로 갈라짐, join: 도우미 결과가 합쳐짐, handoff: 인계, message: 세션 사이 메시지. */
type TaskFlowEdgeKind = 'next' | 'fork' | 'join' | 'handoff' | 'message';

interface ITaskFlowEdge {
	readonly from: string;
	readonly to: string;
	readonly kind: TaskFlowEdgeKind;
}

interface ITaskFlowLane {
	readonly id: string;
	readonly name: string | undefined;
	readonly column: number;
	readonly firstRow: number;
	/** 이 줄이 끝나는 줄 (합쳐지거나 인계한 곳). 아직 열려 있으면 마지막 줄이다. */
	readonly lastRow: number;
}

interface ITaskFlowLayout {
	readonly nodes: readonly ITaskFlowNode[];
	readonly edges: readonly ITaskFlowEdge[];
	readonly lanes: readonly ITaskFlowLane[];
	readonly rows: number;
	readonly columns: number;
}

interface ILaneState {
	readonly id: string;
	name: string | undefined;
	firstRow: number;
	lastNodeRow: number;
	lastNode: string | undefined;
	/** 합쳐지거나 인계해서 끝난 줄. */
	closedAt: number | undefined;
	/** 인계받은 줄이면 앞선 줄. 같은 칸을 이어 쓴다. */
	predecessor: string | undefined;
	/** 도우미 줄이면 갈라져 나온 줄. 그 옆 칸에 둔다. */
	parent: string | undefined;
}

/**
 * 사건들을 그래프로 놓는다. 세션 하나가 줄 하나(세로 칸)이고, 사건 하나가 카드 하나다.
 * 시간순으로 내려가며, 서로 기다리지 않는 다른 세션의 사건은 같은 줄에 나란히 놓아 동시에 한 일이 보이게 한다.
 * 줄은 갈라진 곳(fork)에서 생겨 합쳐진 곳(join)에서 끝나고, 끝난 칸은 뒤에 오는 줄이 다시 쓴다.
 */
export function layoutTaskFlow(events: readonly ITaskEvent[]): ITaskFlowLayout {
	const sorted = [...events].sort((a, b) => a.ts - b.ts);
	const lanes = new Map<string, ILaneState>();
	const nodes: { event: ITaskEvent; lane: string; row: number; actor: TaskActor }[] = [];
	const edges: ITaskFlowEdge[] = [];
	const rowLanes: Set<string>[] = [];
	const rowOf = new Map<string, number>();
	/** 도우미 줄 → 그 줄을 낳은 나눔 사건. */
	const pendingFork = new Map<string, { node: string; lane: string }>();
	let trunk: string | undefined;

	const laneState = (id: string, row: number): ILaneState => {
		let lane = lanes.get(id);
		if (!lane) {
			lane = { id, name: undefined, firstRow: row, lastNodeRow: row, lastNode: undefined, closedAt: undefined, predecessor: undefined, parent: undefined };
			lanes.set(id, lane);
		}
		return lane;
	};

	for (const event of sorted) {
		const session = laneOfEvent(event);
		const laneId = session ?? trunk ?? TASK_TRUNK_LANE;
		trunk ??= laneId;
		const parents: { node: string; kind: TaskFlowEdgeKind }[] = [];
		const existing = lanes.get(laneId);
		if (existing?.lastNode) {
			parents.push({ node: existing.lastNode, kind: 'next' });
		}
		// 다시 맡긴 도우미(이미 사건이 있는 줄)도 갈라진 곳에서 이어진다.
		const fork = pendingFork.get(laneId);
		if (fork) {
			pendingFork.delete(laneId);
			parents.push({ node: fork.node, kind: 'fork' });
		}
		let closes: string | undefined;
		if (event.kind === 'join' && event.fromSessionId && event.fromSessionId !== laneId) {
			const helper = lanes.get(event.fromSessionId);
			if (helper?.lastNode) {
				parents.push({ node: helper.lastNode, kind: 'join' });
			}
			closes = event.fromSessionId;
		} else if (event.kind === 'handoff' && event.fromSessionId && event.fromSessionId !== laneId) {
			const before = lanes.get(event.fromSessionId);
			if (before?.lastNode) {
				parents.push({ node: before.lastNode, kind: 'handoff' });
			}
			closes = event.fromSessionId;
		} else if (event.kind === 'message' && event.fromSessionId && event.fromSessionId !== laneId) {
			const sender = lanes.get(event.fromSessionId);
			if (sender?.lastNode) {
				parents.push({ node: sender.lastNode, kind: 'message' });
			}
		}

		// 같은 줄의 칸이 비어 있고, 기다리는 앞 사건이 그 줄에 없으면 나란히 놓는다.
		const last = rowLanes.length - 1;
		const share = last >= 0 && !rowLanes[last].has(laneId) && parents.every(parent => (rowOf.get(parent.node) ?? -1) < last)
			&& !(closes && rowLanes[last].has(closes));
		const row = share ? last : last + 1;
		if (!share) {
			rowLanes.push(new Set());
		}
		rowLanes[row].add(laneId);
		rowOf.set(event.id, row);

		const lane = laneState(laneId, row);
		if (!lane.lastNode && lane.parent === undefined) {
			// 도우미 줄은 첫 사건이 늦게 와도 갈라진 바로 다음 줄부터 칸을 차지한다. 그 사이 다른 줄이 끼어들지 않는다.
			lane.firstRow = row;
		}
		if (lane.closedAt !== undefined && row > lane.closedAt) {
			// 합쳐졌거나 인계한 줄에 사건이 또 왔다 (도우미를 다시 쓰거나 인계한 세션이 다시 일함). 줄은 다시 열린다.
			// 끝난 줄로 두면 그 칸을 뒤에 오는 줄이 가져가 카드가 겹친다.
			lane.closedAt = undefined;
		}
		if (event.sessionName && (event.sessionId === laneId || event.toSessionId === laneId)) {
			lane.name = event.sessionName;
		}
		lane.lastNode = event.id;
		lane.lastNodeRow = row;
		for (const parent of parents) {
			edges.push({ from: parent.node, to: event.id, kind: parent.kind });
		}
		if (closes) {
			const closed = laneState(closes, row);
			if (event.kind === 'handoff') {
				// 인계받은 줄은 앞선 줄의 칸을 이어 쓴다. 줄기를 넘겨받았으면 줄기도 바뀐다.
				closed.closedAt = row - 1;
				lane.predecessor ??= closes;
				if (trunk === closes) {
					trunk = laneId;
				}
			} else {
				closed.closedAt = row;
			}
		}
		if (event.kind === 'fork' && event.toSessionId && event.toSessionId !== laneId) {
			pendingFork.set(event.toSessionId, { node: event.id, lane: laneId });
			if (!lanes.get(event.toSessionId)?.lastNode) {
				const helper = laneState(event.toSessionId, row + 1);
				helper.parent = laneId;
			}
		}
		nodes.push({ event, lane: laneId, row, actor: taskEventActor(event) });
	}

	// 칸 배정: 먼저 생긴 줄부터, 비어 있는 가장 왼쪽 칸. 인계받은 줄은 앞선 줄의 칸, 도우미는 갈라진 줄 오른쪽부터 찾는다.
	const rows = rowLanes.length;
	const ordered = [...lanes.values()].filter(lane => lane.lastNode).sort((a, b) => a.firstRow - b.firstRow);
	const columnEnds: number[] = [];
	const columnOf = new Map<string, number>();
	const result: ITaskFlowLane[] = [];
	for (const lane of ordered) {
		const end = lane.closedAt ?? rows - 1;
		const free = (column: number) => (columnEnds[column] ?? -1) < lane.firstRow;
		let column: number | undefined;
		const inherited = lane.predecessor !== undefined ? columnOf.get(lane.predecessor) : undefined;
		if (inherited !== undefined && free(inherited)) {
			column = inherited;
		} else {
			const start = lane.parent !== undefined ? (columnOf.get(lane.parent) ?? -1) + 1 : 0;
			for (let candidate = start; column === undefined; candidate++) {
				if (free(candidate)) {
					column = candidate;
				}
			}
		}
		columnEnds[column] = Math.max(columnEnds[column] ?? -1, end);
		columnOf.set(lane.id, column);
		result.push({ id: lane.id, name: lane.name, column, firstRow: lane.firstRow, lastRow: end });
	}

	return {
		nodes: nodes.map(node => ({ ...node, column: columnOf.get(node.lane) ?? 0 })).sort((a, b) => a.row - b.row || a.column - b.column),
		edges,
		lanes: result,
		rows,
		columns: Math.max(1, columnEnds.length),
	};
}

/** 사건이 놓일 세션 줄. 받은 메시지·피드백·인계는 받는 세션의 줄에 놓는다. */
function laneOfEvent(event: ITaskEvent): string | undefined {
	switch (event.kind) {
		case 'handoff':
		case 'message':
		case 'feedback':
			return event.toSessionId ?? event.sessionId;
		default:
			return event.sessionId ?? event.toSessionId;
	}
}
