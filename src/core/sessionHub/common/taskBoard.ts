import type { ISessionHubSession, ITask, SessionKind, SessionState, TaskStatus } from './sessionHub.js';
import { describeWork } from './sessionWork.js';
import { taskWorkSession } from './taskFlow.js';

// 관리창의 일감 카드. 관리창에는 세션이 아니라 일감이 나오고, 카드 안에 지금 그 일감을 하는 세션들이 나온다.
// PC 관리창과 휴대폰 관리창(mobileConnectService 의 overview)이 같은 규칙으로 만든다.
//
// 카드
//   - 진행·검토 일감은 모두, 예정·보류 일감은 맡은 세션이 있을 때만 나온다. 완료했거나 보드에서 뺀 일감은 나오지 않는다.
//   - 지시를 받아 일을 시작했지만 아직 일감이 생기지 않은 세션은 «준비 중» 카드로 나온다. 일감이 생기면 그 일감 카드가 된다.
//     일감 없이 쉬는 세션과 리뷰를 기다리는 리뷰어는 나오지 않는다 (대화 화면에서 본다).
// 카드 안의 세션 순서
//   담당 세션 → 담당의 도우미(맡긴 순서, 도우미의 도우미는 그 바로 아래) → 같은 일감의 다른 세션 → 이 일감을 보는 리뷰어와 그 도우미.
// 리뷰어는 여러 일감의 리뷰를 함께 본다. 카드에는 그 일감이 요청한 리뷰와 그 리뷰를 맡은 도우미만 나온다.

/** 담당(main), 도우미(helper), 같은 일감을 든 다른 세션(member), 이 일감을 검토하는 리뷰어(reviewer). */
export type TaskBoardRole = 'main' | 'helper' | 'member' | 'reviewer';

export interface ITaskBoardSession {
	readonly id: string;
	readonly role: TaskBoardRole;
	/** 들여쓰기 단계. 담당은 0, 담당의 도우미는 1, 그 도우미의 도우미는 2. */
	readonly depth: number;
	readonly kind: SessionKind;
	readonly name: string;
	readonly state: SessionState;
	/** 지금 하는 일 한 줄. 모르면 빈 글. */
	readonly doing: string;
	/** 알린 단계 수와 끝낸 수. 단계를 알리지 않았으면 0. */
	readonly steps: number;
	readonly stepsDone: number;
	/** 이번 차례를 시작한 때 (일하는 중일 때). */
	readonly turnStartedAt?: number;
	readonly lastActivityAt: number;
	/** 사용자 답을 기다리는 질문·권한 요청 수. */
	readonly questions: number;
	/** 한도·오류로 멈췄다. */
	readonly stalled: boolean;
	/** PC 리소스가 나기를 기다리는 중 (아직 시작하지 않음). */
	readonly throttled?: boolean;
	/** 사용 한도로 멈췄으면 이어서 할 때 (ms). */
	readonly limitResumeAt?: number;
}

export interface ITaskBoardCard {
	/** 일감 키. 준비 중 카드는 'session:<세션 ID>'. */
	readonly id: string;
	readonly issueKey?: string;
	readonly title: string;
	/** starting: 지시를 받았지만 아직 일감이 생기지 않았다. */
	readonly status: TaskStatus | 'starting';
	/** 완성도 (0~100). 단계를 알린 적이 없으면 없다. */
	readonly progress?: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly workMs?: number;
	/** 올린 변경(커밋·변경 목록) 수. */
	readonly changes: number;
	/** 담당 세션 ID. 담당이 지워졌으면 없다. */
	readonly mainId?: string;
	/** 담당 세션이 지금 이 일감을 들고 있다. 검토 피드백은 이때만 받는다. */
	readonly mainHolds?: boolean;
	/** 담당 세션의 작업 폴더. */
	readonly folder?: string;
	readonly sessions: readonly ITaskBoardSession[];
	/** PC 자원을 기다리는 도우미 일의 이름. */
	readonly queuedHelpers: readonly string[];
	/** 지금 일하는 세션 수. */
	readonly working: number;
	/** 사용자 답을 기다리는 질문 수 (모든 세션 합). */
	readonly questions: number;
	/** 멈춘 세션이 있다. */
	readonly stalled: boolean;
}

/** 관리창 거르기: 모두, 진행(준비 중·예정·보류 포함), 검토. */
export type TaskBoardFilter = 'all' | 'doing' | 'review';

export const taskBoardSorts = {
	created: '만든 순서',
	recent: '최근 활동순',
	name: '이름순',
	progress: '진행률순',
} as const;
export type TaskBoardSort = keyof typeof taskBoardSorts;

type BoardSession = Pick<ISessionHubSession, 'id' | 'kind' | 'name' | 'state' | 'hidden' | 'issueKey' | 'helperOf' | 'helperTask' | 'origin' | 'reviewer' | 'reviews' | 'workingFor' | 'queuedHelpers' | 'createdAt' | 'lastActivityAt'
	| 'turnStartedAt' | 'pendingQuestions' | 'stalled' | 'throttled' | 'limitResumeAt' | 'work' | 'cwd' | 'mainFolder'>;

function isHelper(session: BoardSession): boolean {
	return !!session.helperOf || session.origin === 'helper';
}

function boardSession(session: BoardSession, role: TaskBoardRole, depth: number): ITaskBoardSession {
	const work = describeWork(session.work);
	// 도우미가 아직 하는 일을 알리지 않았으면 맡은 일을 보인다.
	const doing = work.source === 'reported' ? work.title : session.helperTask ?? work.title;
	return {
		id: session.id, role, depth, kind: session.kind, name: session.name, state: session.state, doing,
		steps: work.steps.length, stepsDone: work.done, turnStartedAt: session.turnStartedAt, lastActivityAt: session.lastActivityAt,
		questions: session.pendingQuestions, stalled: !!session.stalled, throttled: session.throttled, limitResumeAt: session.limitResumeAt,
	};
}

/** 일감과 세션으로 관리창의 카드를 만든다. 순서는 최근 활동순이다. */
export function taskBoard(tasks: readonly ITask[], sessions: readonly BoardSession[]): ITaskBoardCard[] {
	const byId = new Map(sessions.map(session => [session.id, session]));
	const helpersOf = new Map<string, BoardSession[]>();
	for (const session of [...sessions].sort((a, b) => a.createdAt - b.createdAt)) {
		if (session.helperOf) {
			helpersOf.set(session.helperOf, [...(helpersOf.get(session.helperOf) ?? []), session]);
		}
	}
	/** 세션 하나와 그 도우미들을 위에서 아래로. 이미 넣은 세션은 건너뛴다. key: 그 일감 몫으로 맡긴 도우미만. */
	const withHelpers = (root: BoardSession, role: TaskBoardRole, depth: number, key: string | undefined, seen: Set<string>): ITaskBoardSession[] => {
		if (seen.has(root.id)) {
			return [];
		}
		seen.add(root.id);
		return [
			boardSession(root, role, depth),
			...(helpersOf.get(root.id) ?? [])
				// 리뷰어의 도우미는 어느 일감의 리뷰인지 분명한 것만 넣는다.
				.filter(helper => !key || (helper.issueKey ?? helper.workingFor ?? (root.reviewer ? undefined : key)) === key)
				.flatMap(helper => withHelpers(helper, 'helper', depth + 1, key, seen)),
		];
	};
	const summary = (items: readonly ITaskBoardSession[], key?: string) => ({
		sessions: items,
		queuedHelpers: items.flatMap(item => (byId.get(item.id)?.queuedHelpers ?? [])
			.filter(helper => !key || (helper.issueKey ?? (item.role === 'reviewer' ? undefined : key)) === key).map(helper => helper.title)),
		working: items.filter(item => item.state === 'busy').length,
		questions: items.reduce((sum, item) => sum + item.questions, 0),
		stalled: items.some(item => item.stalled),
	});

	const cards: ITaskBoardCard[] = [];
	for (const task of tasks) {
		const key = task.issueKey;
		const holders = sessions.filter(session => session.issueKey === key && !session.hidden && !session.reviewer);
		if (task.removedFromBoard || task.status === 'done' || (task.status !== 'doing' && task.status !== 'review' && !holders.length)) {
			continue;
		}
		const work = taskWorkSession(task.sessionIds, key, byId);
		const candidate = work && byId.get(work.id);
		const main = candidate && !isHelper(candidate) && !candidate.reviewer ? candidate : undefined;
		const seen = new Set<string>();
		const items = main ? withHelpers(main, 'main', 0, key, seen) : [];
		for (const holder of holders.filter(session => !isHelper(session)).sort((a, b) => b.lastActivityAt - a.lastActivityAt)) {
			items.push(...withHelpers(holder, 'member', 0, key, seen));
		}
		for (const helper of holders.filter(isHelper).sort((a, b) => a.createdAt - b.createdAt)) {
			items.push(...withHelpers(helper, 'helper', main ? 1 : 0, key, seen)); // 맡긴 세션이 사라졌거나 다른 일감으로 옮긴 도우미
		}
		for (const reviewer of sessions.filter(session => session.reviewer && !session.hidden)) {
			const [line, ...helpers] = withHelpers(reviewer, 'reviewer', 0, key, new Set(seen));
			if (helpers.length || reviewer.reviews?.includes(key) || reviewer.queuedHelpers?.some(helper => helper.issueKey === key)) {
				// 리뷰어가 알린 작업과 단계에는 다른 일감의 리뷰가 섞여 있다. 이 일감의 것만 적는다.
				const count = helpers.filter(helper => helper.depth === 1).length;
				items.push({ ...line, doing: count ? `이 일감의 리뷰를 도우미 ${count}명이 보는 중` : '이 일감의 리뷰를 보는 중', steps: 0, stepsDone: 0,
					// 리뷰어의 질문 하나를 보고 있는 일감마다 세지 않는다. 마지막으로 받은 요청의 카드에만 보인다.
					questions: reviewer.workingFor === key ? line.questions : 0 }, ...helpers);
			}
		}
		cards.push({
			id: key, issueKey: key, title: task.title || key, status: task.status, progress: task.progress,
			createdAt: task.createdAt, updatedAt: Math.max(task.updatedAt, ...items.map(item => item.lastActivityAt)),
			workMs: task.workMs, changes: task.changes.length,
			mainId: main?.id, mainHolds: !!main && !!work?.working, folder: main ? main.mainFolder ?? main.cwd : undefined, ...summary(items, key),
		});
	}

	// 지시를 받았지만 아직 일감이 생기지 않은 세션
	const open = new Set(cards.map(card => card.issueKey));
	const shown = new Set(cards.flatMap(card => card.sessions.map(session => session.id)));
	for (const session of sessions) {
		const active = session.state === 'busy' || session.pendingQuestions > 0 || session.stalled || helpersOf.has(session.id);
		if (!active || session.hidden || session.reviewer || isHelper(session) || shown.has(session.id) || (session.issueKey && open.has(session.issueKey))) {
			continue;
		}
		const items = withHelpers(session, 'main', 0, undefined, new Set());
		const work = describeWork(session.work);
		cards.push({
			id: `session:${session.id}`, title: work.instruction ?? (work.title || session.name), status: 'starting',
			progress: work.steps.length ? Math.round(work.done / work.steps.length * 100) : undefined,
			createdAt: session.work?.instructionAt ?? session.lastActivityAt, updatedAt: session.lastActivityAt, changes: 0,
			mainId: session.id, folder: session.mainFolder ?? session.cwd, ...summary(items),
		});
	}
	return sortTaskBoard(cards, 'recent');
}

/** 만든 순서에서는 카드가 자리를 지킨다. 다른 순서에서는 답을 기다리는 카드를 맨 앞에 두고, 나머지는 고른 순서로. */
export function sortTaskBoard(cards: readonly ITaskBoardCard[], sort: TaskBoardSort): ITaskBoardCard[] {
	const by: Record<TaskBoardSort, (a: ITaskBoardCard, b: ITaskBoardCard) => number> = {
		recent: (a, b) => b.updatedAt - a.updatedAt,
		created: (a, b) => a.createdAt - b.createdAt,
		name: (a, b) => a.title.localeCompare(b.title, 'ko'),
		progress: (a, b) => (b.progress ?? -1) - (a.progress ?? -1) || b.updatedAt - a.updatedAt,
	};
	const waiting = (card: ITaskBoardCard) => Number(sort !== 'created' && card.questions > 0);
	return [...cards].sort((a, b) => waiting(b) - waiting(a) || by[sort](a, b) || a.id.localeCompare(b.id));
}

/** 관리창에서 골라 글을 보낼 수 있는 카드. 검토 중인 일감은 그 글을 피드백으로 받으므로, 일감을 든 담당이 있어야 한다. */
export function canInstruct(card: Pick<ITaskBoardCard, 'mainId' | 'mainHolds' | 'status'>): boolean {
	return !!card.mainId && card.status !== 'done' && (card.status !== 'review' || !!card.mainHolds);
}

/** 카드가 거르기에 드는지. 예정·보류·준비 중은 진행으로 본다. */
export function inTaskBoardFilter(card: ITaskBoardCard, filter: TaskBoardFilter): boolean {
	return filter === 'all' || (filter === 'review') === (card.status === 'review');
}

/** 카드가 검색어에 맞는지: 일감 키·이름·폴더·세션 이름·하는 일. 낱말이 모두 들어 있어야 한다. */
export function matchesTaskBoard(card: ITaskBoardCard, query: string): boolean {
	const text = [card.issueKey, card.title, card.folder, ...card.queuedHelpers, ...card.sessions.flatMap(session => [session.name, session.doing])].join('\n').toLowerCase();
	return query.toLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word));
}

const ROLE_LABELS: Record<TaskBoardRole, string> = { main: '담당', helper: '도우미', member: '함께', reviewer: '리뷰어' };

function duration(ms: number): string {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ''}`;
}

/** 카드의 지금 상태를 글로 (진행 보고에 붙인다). */
export function describeTaskCard(card: ITaskBoardCard, now = Date.now()): string {
	const head = [
		card.progress === undefined ? undefined : `진행률 ${card.progress}%`,
		card.workMs ? `일한 시간 ${duration(card.workMs)}` : undefined,
		card.changes ? `올린 변경 ${card.changes}개` : undefined,
		card.questions ? `답을 기다리는 질문 ${card.questions}개` : undefined,
		card.stalled ? '멈춘 세션 있음' : undefined,
	].filter(Boolean).join(' · ');
	return [
		...(head ? [`- ${head}`] : []),
		...card.sessions.map(session => {
			const state = session.limitResumeAt ? '사용 한도로 멈춤' : session.stalled ? '멈춤' : session.questions ? '답을 기다림'
				: session.throttled ? 'PC 리소스가 나기를 기다림' : session.state === 'busy' ? `일하는 중${session.turnStartedAt ? ` ${duration(now - session.turnStartedAt)}째` : ''}` : `쉬는 중 (${duration(now - session.lastActivityAt)} 전)`;
			const steps = session.steps ? ` (단계 ${session.stepsDone}/${session.steps})` : '';
			return `- ${ROLE_LABELS[session.role]} ${session.name}: ${session.doing || '알린 작업 없음'}${steps} — ${state}`;
		}),
		...(card.queuedHelpers.length ? [`- 자리 나기를 기다리는 도우미: ${card.queuedHelpers.join(', ')}`] : []),
	].join('\n');
}
