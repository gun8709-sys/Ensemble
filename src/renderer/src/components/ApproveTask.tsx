// 검토 중인 일감을 완료로 보내는 단추. 관리창의 일감 카드, 일감 보드·상세, 담당 세션의 대화가 함께 쓴다.

import { CheckCircle2 } from 'lucide-react';
import type { ISessionHubSession, ITask } from '@core/sessionHub';
import { taskWorkSession } from '@core/taskFlow';
import { hub } from '../lib/engine';
import { attempt, toast, useStore } from '../lib/store';
import { confirmAction } from './Prompt';
import { IconButton } from './ui';

/** 세션이 든 검토 중인 일감. locked: 그 일감의 담당 세션이 아니다 (리뷰어·도우미·다른 참여 세션). */
export function useSessionReview(session: ISessionHubSession): { readonly review: ITask | undefined; readonly locked: boolean } {
	const review = useStore(state => session.issueKey ? state.tasks.find(task => task.issueKey === session.issueKey && task.status === 'review') : undefined);
	const locked = useStore(state => !!review && (!!session.reviewer || !!session.helperOf || session.origin === 'helper' ||
		taskWorkSession(review.sessionIds, review.issueKey, new Map((state.snapshot?.sessions ?? []).map(s => [s.id, s])))?.id !== session.id));
	return { review, locked };
}

type ReviewTask = Pick<ITask, 'issueKey' | 'title'>;

export async function approveTask(task: ReviewTask): Promise<void> {
	if (!await confirmAction('검토 완료', `${task.issueKey} ${task.title || ''} 일감을 완료로 보낼까요?`, '완료로 보내기')) {
		return;
	}
	if (await attempt(hub.setTaskStatus(task.issueKey, 'done').then(() => true), '완료로 보내지 못했습니다')) {
		toast(`${task.issueKey} 일감을 완료로 보냈습니다`, 'ok');
	}
}

export function ApproveButton({ task, size }: { task: ReviewTask; size?: 'xs' }) {
	// 카드 안에서도 쓰므로 누름이 카드로 번지지 않게 한다. 빈 title 은 카드의 풍선을 가린다.
	return <IconButton icon={CheckCircle2} size={size} tone="accent" title="" aria-label={`${task.issueKey} 완료로 보내기`} label="검토 완료 · 완료로 보내기"
		onClick={event => { event.stopPropagation(); void approveTask(task); }}
		onDoubleClick={event => event.stopPropagation()}
		onKeyDown={event => event.stopPropagation()} />;
}
