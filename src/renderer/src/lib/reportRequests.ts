// 보고 요청: 요청을 보낸 일감과 보고가 올 때까지의 상태. 일감 카드와 일감 상세가 함께 본다.

import { useSyncExternalStore } from 'react';
import { hub, transport } from './engine';
import { attempt, getState, onReport, toast } from './store';

/** sending: 엔진에 보내는 중. waiting: 전했고 보고를 기다리는 중. */
type ReportRequestState = 'sending' | 'waiting';

interface IReportRequest {
	readonly state: ReportRequestState;
	/** 보고에 부를 이름 (일감 키나 일감 이름). */
	readonly label: string;
}

/** 이만큼 지나도 보고가 없으면 다시 요청할 수 있게 한다. */
const WAIT_MS = 5 * 60_000;
/** 앞에 줄 선 보고 하나마다 더 기다리는 시간. */
const AHEAD_MS = 3 * 60_000;

let requests: ReadonlyMap<string, IReportRequest> = new Map();
const listeners = new Set<() => void>();

function set(id: string, request: IReportRequest | undefined): void {
	const next = new Map(requests);
	if (request) {
		next.set(id, request);
	} else {
		next.delete(id);
	}
	requests = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

/** 준비 중 카드에서 세션 ID 로 요청한 뒤 일감이 생겼으면, 그 요청은 새 일감 카드의 것이기도 하다. */
function find(id: string): IReportRequest | undefined {
	return requests.get(id) ?? [...requests].find(([key]) => getState().snapshot?.sessions.find(session => session.id === key)?.issueKey === id)?.[1];
}

// 요청하면 진행 보고가 꼭 하나 온다 (담당의 말을 받지 못해도). 그사이 온 다른 보고로는 풀지 않는다.
onReport(report => {
	for (const [id, request] of requests) {
		if (report.kind === 'progress' && (id === report.issueKey || id === report.sessionId)) {
			set(id, undefined);
			toast(`${request.label} 진행 보고가 왔습니다`, 'ok');
		}
	}
});

// 엔진이 다시 시작되면 만들던 보고는 사라진다. 보내는 중이던 요청은 실패로 돌아온다.
transport.onReconnect(() => {
	for (const [id, request] of requests) {
		if (request.state === 'waiting') {
			set(id, undefined);
			toast(`${request.label} 보고 요청이 끊겼습니다. 다시 요청하세요`, 'error');
		}
	}
});

/**
 * 진행 상황 보고를 요청한다. id 는 일감 키, 준비 중 카드면 담당 세션 ID.
 * 바로 돌아오고, 보고는 만들어지는 대로 보고 칸에 온다.
 */
export async function requestReport(id: string, label: string): Promise<void> {
	const before = find(id);
	if (before) {
		toast(before.state === 'sending' ? `${label} 보고를 요청하는 중입니다` : `${label} 보고를 이미 요청했습니다. 오는 대로 보고 칸에 나옵니다`);
		return;
	}
	set(id, { state: 'sending', label });
	const result = await attempt(hub.requestReport(id), '보고를 요청하지 못했습니다');
	// 요청이 돌아오기 전에 보고가 먼저 왔으면 이미 지워져 있다.
	const current = requests.get(id);
	if (!result || !current) {
		set(id, undefined);
		return;
	}
	const waiting: IReportRequest = { state: 'waiting', label };
	set(id, waiting);
	toast(`${label} 진행 상황 보고를 요청했습니다. ${result.ahead ? `앞의 보고 ${result.ahead}개에 이어 차례로 만듭니다` : '오는 대로 보고 칸에 나옵니다'}`, 'ok');
	setTimeout(() => {
		if (requests.get(id) === waiting) {
			set(id, undefined);
		}
	}, WAIT_MS + result.ahead * AHEAD_MS);
}

/** 보고 요청 상태. 요청하지 않았으면 undefined. */
export function useReportRequest(id: string): ReportRequestState | undefined {
	return useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => find(id)?.state);
}
