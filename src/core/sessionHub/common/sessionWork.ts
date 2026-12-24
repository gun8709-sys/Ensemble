// 관리창이 보여 주는 "지금 하는 일".
// 도구 호출(파일 읽기, 명령 실행)이 아니라 작업 단위로 보이게, 아래 순서로 정한다.
//   1. 에이전트가 work_status 도구로 알린 작업과 단계 (받은 지시보다 새것일 때)
//   2. 에이전트가 세운 할 일 목록 (Codex 의 계획, Claude 의 TodoWrite)
//   3. 사용자가 마지막으로 내린 지시

/** 작업 단계. active 는 진행 중인 단계다. */
export interface IWorkStep {
	readonly text: string;
	readonly status: 'pending' | 'active' | 'done';
}

/** 세션의 작업 기록. 세션 목록과 함께 저장된다. */
export interface ISessionWork {
	/** 마지막으로 받은 지시 (한 줄). */
	readonly instruction?: string;
	readonly instructionAt?: number;
	/** 에이전트가 알린 지금 하는 일. */
	readonly task?: string;
	/** 에이전트가 알린 작업 단계. */
	readonly steps?: readonly IWorkStep[];
	readonly taskAt?: number;
	/** 단계를 work_status 로 알렸다 (할 일 목록이 아니다). 버스를 끄면 그 도구가 없어 끝낸 단계를 바꾸지 못한다. */
	readonly byStatus?: boolean;
	/** 작업 중 에이전트가 마지막으로 한 말 (한 줄). */
	readonly note?: string;
	readonly noteAt?: number;
	/** 차례를 마치며 남긴 보고 (앞부분). */
	readonly report?: string;
	readonly reportAt?: number;
	readonly reportOk?: boolean;
	/** 마지막 보고의 ID. 관리창이 딸린 파일을 찾을 때 쓴다. */
	readonly reportId?: string;
	/** 마지막 보고를 사용자에게 알리지 않았다 (일감이 아직 끝나지 않음, 도우미·리뷰어). */
	readonly reportQuiet?: boolean;
}

/** 화면에 보일 모양으로 정리한 작업. */
interface IWorkView {
	/** 카드에 크게 보일 지금 하는 일. 비어 있으면 아직 맡은 일이 없다. */
	readonly title: string;
	/** reported: 에이전트가 알림. instruction: 받은 지시. none: 맡은 일 없음. */
	readonly source: 'reported' | 'instruction' | 'none';
	readonly steps: readonly IWorkStep[];
	readonly done: number;
	/** 받은 지시. title 이 지시가 아닐 때 함께 보여 준다. */
	readonly instruction?: string;
	/** 작업 중 마지막으로 한 말. 받은 지시 뒤의 것만 준다. */
	readonly note?: string;
	/** 마지막 보고. 받은 지시 뒤의 것만 준다. */
	readonly report?: string;
	readonly reportAt?: number;
	readonly reportOk?: boolean;
	readonly reportId?: string;
}

/** 남기는 단계 수. 넘는 뒤쪽은 버리지 않고 마지막 한 단계로 묶는다. */
const MAX_STEPS = 100;
const STEP_STATUSES = new Set(['pending', 'active', 'done']);

function flat(text: unknown, max: number): string {
	if (typeof text !== 'string') {
		return '';
	}
	const value = text.replace(/\s+/g, ' ').trim();
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** 진행 중이라는 표시로만 쓴 글(점 하나 등)인지 본다. 이런 글은 보고나 지금 하는 일로 삼지 않는다. */
export function isProgressDots(text: string): boolean {
	return /^[\s.·…。]+$/.test(text) && /[.·…。]/.test(text);
}

/** 지금 하는 일을 알리는 도구인지 본다. Claude 는 mcp__session-chat__work_status, Codex 는 session-chat.work_status 로 부른다. */
export function isWorkStatusTool(name: string): boolean {
	return /(?:^|__|\.)work_status$/.test(name);
}

/**
 * 단계가 너무 많으면 뒤쪽을 한 단계로 묶는다. 잘라 버리면 남은 단계를 모른 채 100% 로 읽혀 일감이 일찍 끝난다.
 * 묶은 단계는 그 안의 것이 모두 끝나야 끝난 것이다.
 */
function foldSteps(steps: IWorkStep[]): IWorkStep[] {
	if (steps.length <= MAX_STEPS) {
		return steps;
	}
	const rest = steps.slice(MAX_STEPS - 1);
	const status = rest.every(step => step.status === 'done') ? 'done' : rest.some(step => step.status === 'active') ? 'active' : 'pending';
	return [...steps.slice(0, MAX_STEPS - 1), { text: `그 밖의 단계 ${rest.length}개`, status }];
}

/** work_status 도구 입력을 읽는다. 형식이 틀리면 undefined. alias 는 에이전트가 정한 세션 별칭(작업 이름)이다. */
export function parseWorkStatus(input: unknown): { task: string; steps: IWorkStep[]; alias?: string } | undefined {
	if (!input || typeof input !== 'object') {
		return undefined;
	}
	const record = input as Record<string, unknown>;
	const task = flat(record['task'], 200);
	if (!task) {
		return undefined;
	}
	const steps: IWorkStep[] = [];
	if (Array.isArray(record['steps'])) {
		for (const step of record['steps']) {
			const text = flat((step as Record<string, unknown>)?.['text'], 160);
			const status = (step as Record<string, unknown>)?.['status'];
			if (text) {
				steps.push({ text, status: typeof status === 'string' && STEP_STATUSES.has(status) ? status as IWorkStep['status'] : 'pending' });
			}
		}
	}
	const alias = flat(record['alias'], 40);
	return { task, steps: foldSteps(steps), ...(alias ? { alias } : {}) };
}

/** Claude 의 TodoWrite 입력({ todos: [{ content, status, activeForm }] })을 단계로 바꾼다. */
export function parseTodoWrite(input: unknown): { task: string | undefined; steps: IWorkStep[] } | undefined {
	const todos = (input as Record<string, unknown> | undefined)?.['todos'];
	if (!Array.isArray(todos)) {
		return undefined;
	}
	let task: string | undefined;
	const steps: IWorkStep[] = [];
	for (const todo of todos) {
		const item = todo as Record<string, unknown>;
		const text = flat(item?.['content'], 160);
		if (!text) {
			continue;
		}
		const status = item['status'] === 'completed' ? 'done' : item['status'] === 'in_progress' ? 'active' : 'pending';
		if (status === 'active' && !task) {
			task = flat(item['activeForm'], 200) || text;
		}
		steps.push({ text, status });
	}
	return { task, steps: foldSteps(steps) };
}

/** Codex 의 할 일 목록({ text, completed }[])을 단계로 바꾼다. 끝나지 않은 첫 단계를 진행 중으로 본다. */
export function parseCodexTodos(items: unknown): IWorkStep[] {
	if (!Array.isArray(items)) {
		return [];
	}
	let activeGiven = false;
	const steps: IWorkStep[] = [];
	for (const item of items) {
		const text = flat((item as Record<string, unknown>)?.['text'], 160);
		if (!text) {
			continue;
		}
		const done = (item as Record<string, unknown>)['completed'] === true;
		const status = done ? 'done' : activeGiven ? 'pending' : 'active';
		if (status === 'active') {
			activeGiven = true;
		}
		steps.push({ text, status });
	}
	return foldSteps(steps);
}

/** 지시를 한 줄로 줄인다. 슬래시 명령은 지시로 보지 않는다. */
export function instructionSummary(text: string): string | undefined {
	const value = flat(text, 160);
	return value && !value.startsWith('/') ? value : undefined;
}

/**
 * 저장된 작업 기록을 화면에 보일 모양으로 정리한다.
 * 받은 지시보다 오래된 보고·단계는 지난 작업의 것이라 보이지 않는다.
 */
export function describeWork(work: ISessionWork | undefined): IWorkView {
	const since = work?.instructionAt ?? 0;
	const fresh = (at: number | undefined) => at !== undefined && at >= since;
	const steps = work?.steps && fresh(work.taskAt) ? work.steps : [];
	const done = steps.filter(step => step.status === 'done').length;
	const report = work?.report && fresh(work.reportAt) ? work.report : undefined;
	const note = work?.note && fresh(work.noteAt) && work.note !== report ? work.note : undefined;
	const base = {
		steps, done, note, report,
		reportAt: report ? work?.reportAt : undefined,
		reportOk: report ? work?.reportOk : undefined,
		reportId: report ? work?.reportId : undefined,
	};
	if (work?.task && fresh(work.taskAt)) {
		return { ...base, title: work.task, source: 'reported', instruction: work.instruction };
	}
	const active = steps.find(step => step.status === 'active') ?? steps.find(step => step.status === 'pending');
	if (active) {
		return { ...base, title: active.text, source: 'reported', instruction: work?.instruction };
	}
	if (work?.instruction) {
		return { ...base, title: work.instruction, source: 'instruction' };
	}
	return { ...base, title: '', source: 'none' };
}
