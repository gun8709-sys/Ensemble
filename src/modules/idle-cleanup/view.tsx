// 설정 › 세션: 오래 쉰 세션 정리.

import { attempt, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import type { IModuleView } from '../view';

const CLEANUP_OPTIONS = [
	{ ms: 0, label: '정리 안 함' },
	{ ms: 60 * 60 * 1000, label: '1시간' },
	{ ms: 3 * 60 * 60 * 1000, label: '3시간' },
	{ ms: 6 * 60 * 60 * 1000, label: '6시간' },
	{ ms: 12 * 60 * 60 * 1000, label: '12시간' },
	{ ms: 24 * 60 * 60 * 1000, label: '하루' },
];

function IdleCleanupRow() {
	const idleCleanupMs = useStore(state => state.snapshot?.idleCleanupMs);
	return (
		<div className="flex items-center gap-3">
			<span className="flex-1">오래 쉰 세션 정리 <span className="text-faint">(프로세스만 끄고 대화는 남김, 늘 깨어 있는 세션은 빼고)</span></span>
			<select value={idleCleanupMs ?? 0} onChange={event => void attempt(hub.setIdleCleanup(Number(event.target.value)))} className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
				{CLEANUP_OPTIONS.map(option => <option key={option.ms} value={option.ms}>{option.label}</option>)}
			</select>
		</div>
	);
}

export default { session: { order: 20, Row: IdleCleanupRow } } satisfies IModuleView as IModuleView;
