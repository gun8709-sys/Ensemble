import type { ISessionHubSession, ITask } from '@core/sessionHub';

export const sortLabels = { recent: '최근 작업순', name: '이름순', created: '세션 생성일자순', closed: '일감 종료순' };
export const groupLabels = { kind: '종류별', custom: '기존 그룹별', all: '전체 보기' };

export function isHelperSession(session: ISessionHubSession): boolean {
	return !!session.helperOf || session.origin === 'helper';
}

const STATE_RANK: Record<string, number> = { busy: 1, awake: 2, error: 3, idle: 4 };

function rank(session: ISessionHubSession): number {
	return session.pendingQuestions > 0 ? 0 : STATE_RANK[session.state] ?? 5;
}

export const boardSortLabels = { priority: '상태 우선순', ...sortLabels };

const names = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

export function sessionSections(
	sessions: readonly ISessionHubSession[],
	groups: readonly { id: string; name: string; order: number }[],
	tasks: readonly ITask[],
	sort: keyof typeof boardSortLabels,
	grouping: keyof typeof groupLabels,
	query: string,
) {
	const search = query.trim().toLowerCase();
	const filtered = sessions.filter(s => !search || `${s.name} ${s.cwd} ${s.issueKey ?? ''}`.toLowerCase().includes(search));
	// 일감이 바뀐 뒤에도 해당 세션이 참여한 마지막 완료 시각을 유지한다.
	const closed = new Map<string, number>();
	if (sort === 'closed') {
		for (const task of tasks) {
			if (task.closedAt === undefined) continue;
			for (const id of task.sessionIds) {
				closed.set(id, Math.max(closed.get(id) ?? 0, task.closedAt));
			}
		}
	}
	filtered.sort((a, b) => {
		if (sort === 'priority') return rank(a) - rank(b) || a.order - b.order;
		const primary = sort === 'name' ? names.compare(a.name, b.name)
			: sort === 'created' ? b.createdAt - a.createdAt
			: sort === 'closed' ? (closed.get(b.id) ?? 0) - (closed.get(a.id) ?? 0)
			: 0;
		return primary || b.lastActivityAt - a.lastActivityAt || names.compare(a.name, b.name) || a.id.localeCompare(b.id);
	});

	const sections = new Map<string, { id: string; name: string; items: ISessionHubSession[] }>();
	function add(id: string, name: string) {
		sections.set(id, { id, name, items: [] });
	}
	if (grouping === 'kind') {
		add('claude', 'Claude');
		add('codex', '코덱스');
		add('helper', '도우미');
	} else if (grouping === 'custom') {
		for (const group of groups.toSorted((a, b) => a.order - b.order)) add(group.id, group.name);
	}
	add('', grouping === 'custom' && groups.length ? '그룹 없음' : '');
	for (const session of filtered) {
		const key = grouping === 'kind' ? (isHelperSession(session) ? 'helper' : session.kind)
			: grouping === 'custom' ? session.groupId ?? '' : '';
		(sections.get(key) ?? sections.get('')!).items.push(session);
	}
	return [...sections.values()].filter(section => section.items.length);
}
