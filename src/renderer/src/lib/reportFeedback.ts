import type { ISessionReport, ISessionHubSession, ITask } from '@core/sessionHub';
import { taskWorkSession } from '@core/taskFlow';
import { hub } from './engine';

/** 보고 피드백을 받을 곳. 열린 일감이면 지금 담당이고, 완료·지운 일감이나 담당이 없는 보고는 새 세션('new')이 받는다. */
export function reportTarget(report: ISessionReport, tasks: readonly ITask[], sessions: readonly ISessionHubSession[]): string {
	if (!report.issueKey) {
		const session = sessions.find(s => s.id === report.sessionId && !s.hidden);
		// 그 세션이 그사이 맡은 다른 일감이 검토 중이면, 이 보고의 피드백으로 그 일감을 되돌리지 않는다.
		return session && !tasks.some(t => t.issueKey === session.issueKey && t.status === 'review') ? session.id : 'new';
	}
	const task = tasks.find(t => t.issueKey === report.issueKey);
	if (!task || task.status === 'done') return 'new';
	const work = taskWorkSession(task.sessionIds, task.issueKey, new Map(sessions.map(s => [s.id, s])));
	const owner = work?.working ? sessions.find(s => s.id === work.id) : undefined;
	// 도우미·리뷰어는 사용자의 피드백을 받지 않는다 (휴대폰의 /api/board/feedback 과 같은 기준).
	return owner && !owner.helperOf && owner.origin !== 'helper' && !owner.reviewer ? owner.id : 'new';
}

export async function checkReportTarget(report: ISessionReport, expected?: string) {
	const [tasks, snapshot] = await Promise.all([hub.getTasks(), hub.getSnapshot()]);
	const id = reportTarget(report, tasks, snapshot.sessions);
	if (expected && id !== expected) throw new Error('받는 곳이 바뀌었습니다. 확인하고 다시 보내세요.');
	return { session: snapshot.sessions.find(s => s.id === id), review: !!report.issueKey && tasks.some(t => t.issueKey === report.issueKey && t.status === 'review') };
}
