// 일감에 바로 하는 일(보고 요청·빨리 진행)과 일감 상태 표시. 관리창의 일감 카드, 일감 보드, 일감 상세가 함께 쓴다.

import { CheckCircle2, CircleDashed, CircleDot, ClipboardCheck, ClipboardClock, ClipboardList, Hourglass, Loader2, PauseCircle, Zap } from 'lucide-react';
import type { TaskStatus } from '@core/sessionHub';
import { hub } from '../lib/engine';
import { useModule } from '../lib/modules';
import { requestReport, useReportRequest } from '../lib/reportRequests';
import { attempt, toast } from '../lib/store';
import { IconButton } from './ui';

/** 일감 상태의 이름·그림·색. starting 은 지시를 받았지만 아직 일감이 생기지 않은 카드다. */
export const TASK_STATUS: Record<TaskStatus | 'starting', { readonly label: string; readonly icon: typeof CircleDot; readonly tone: string }> = {
	starting: { label: '준비 중', icon: Hourglass, tone: 'text-accent' },
	unknown: { label: '보류', icon: PauseCircle, tone: 'text-warn' },
	todo: { label: '예정', icon: CircleDashed, tone: 'text-muted' },
	doing: { label: '진행', icon: CircleDot, tone: 'text-accent' },
	review: { label: '검토', icon: ClipboardCheck, tone: 'text-accent' },
	done: { label: '완료', icon: CheckCircle2, tone: 'text-ok' },
};

/** 보고 요청·빨리 진행을 할 수 있는 일감 (검토·완료는 뺀다). */
export function isOpenTask(status: TaskStatus | 'starting'): boolean {
	return status !== 'review' && status !== 'done';
}

/** 카드 안의 단추: 누름이 카드(열기·고르기)로 번지지 않게 한다. 빈 title 은 카드의 풍선을 가린다. */
const inCard = {
	title: '',
	onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
	onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
};

/** 진행 상황 보고 요청 단추. 요청하는 중과 보고를 기다리는 중이 그림으로 보인다. */
export function ReportButton({ id, label, size }: { id: string; label: string; size?: 'xs' }) {
	const state = useReportRequest(id);
	if (!useModule('progress-report')) {
		return null;
	}
	const icon = state === 'sending' ? Loader2 : state === 'waiting' ? ClipboardClock : ClipboardList;
	const text = state === 'sending' ? '보고를 요청하는 중' : state === 'waiting' ? '보고를 요청함 · 오는 대로 보고 칸에 나옵니다' : '보고 요청 · 지금까지의 진행 상황을 보고받습니다';
	return <IconButton icon={icon} size={size} {...inCard} label={text} aria-label={`${label} ${text}`} aria-busy={state === 'sending'}
		className={state === 'sending' ? '[&_svg]:animate-spin' : state === 'waiting' ? 'text-accent' : undefined}
		onClick={event => { event.stopPropagation(); void requestReport(id, label); }} />;
}

const hurrying = new Set<string>();

/** 더 빨리 하라고 시킨다. 일감이면 받을 세션을 엔진이 고르고, 준비 중 카드면 그 세션에 바로 시킨다. */
export async function hurryTask(target: { readonly issueKey?: string; readonly sessionId?: string }, label: string): Promise<void> {
	const id = target.issueKey ?? target.sessionId;
	if (!id || hurrying.has(id)) {
		return;
	}
	hurrying.add(id);
	const work = target.issueKey ? hub.hurryTask(target.issueKey).then(() => true) : hub.hurry(id).then(() => true);
	const ok = await attempt(work, '보내지 못했습니다');
	hurrying.delete(id);
	if (ok) {
		toast(`${label} 빨리 진행을 요청했습니다`, 'ok');
	}
}

/** 빨리 진행 단추. 보내는 동안 disabled 로 두면 누름이 단추를 지나 카드에 닿으므로 hurryTask 가 거듭 보내기를 막는다. */
export function HurryButton({ issueKey, sessionId, label, size }: { issueKey?: string; sessionId?: string; label: string; size?: 'xs' }) {
	return useModule('task-push') && <IconButton icon={Zap} size={size} {...inCard} aria-label={`${label} 빨리 진행`} label="빨리 진행 (나눌 수 있는 일은 도우미에게 맡김)"
		onClick={event => { event.stopPropagation(); void hurryTask({ issueKey, sessionId }, label); }} />;
}
