// 일감 카드에 세션을 몇 줄까지 보일지 고른다. 세션이 많으면 눈여겨볼 것부터 남기고 나머지를 접는다.

import type { ITaskBoardSession } from '@core/taskBoard';

/** 먼저 보일 순서: 담당, 답을 기다림, 멈춤·오류, 일하는 중, 나머지. */
function rank(session: ITaskBoardSession): number {
	return session.role === 'main' ? 0 : session.questions > 0 ? 1 : session.stalled || session.state === 'error' ? 2 : session.state === 'busy' ? 3 : 4;
}

/**
 * limit 줄까지 보일 세션과 접을 세션. 보이는 세션의 순서는 그대로다.
 * 도우미를 보이면 맡긴 세션도 함께 보여 들여쓰기가 맞게 한다. 접을 것이 하나뿐이면 접는 단추가 그 자리를 차지하므로 다 보인다.
 */
export function foldSessions(sessions: readonly ITaskBoardSession[], limit: number): { readonly shown: readonly ITaskBoardSession[]; readonly hidden: readonly ITaskBoardSession[] } {
	if (sessions.length <= limit + 1) {
		return { shown: sessions, hidden: [] };
	}
	const parentOf = (index: number) => sessions.findLastIndex((item, at) => at < index && item.depth < sessions[index].depth);
	const picked = new Set<number>();
	const order = sessions.map((_, index) => index).sort((a, b) => rank(sessions[a]) - rank(sessions[b]) || a - b);
	for (const index of order) {
		const chain: number[] = [];
		for (let at = index; at >= 0 && !picked.has(at); at = parentOf(at)) {
			chain.push(at);
		}
		if (picked.size + chain.length <= limit) {
			chain.forEach(at => picked.add(at));
		}
	}
	return { shown: sessions.filter((_, index) => picked.has(index)), hidden: sessions.filter((_, index) => !picked.has(index)) };
}
