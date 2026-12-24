// 맨 위 상태 띠의 멈춘 일 깨우기.

import { AlarmClock } from 'lucide-react';
import { type ISessionHubSession } from '@core/sessionHub';
import { useStore } from '@ui/lib/store';
import { IconButton } from '@ui/components/ui';
import type { IModuleView } from '../view';
import { formatClock } from '@ui/lib/format';
import { resumeStalled } from '@ui/lib/stalled';

/** 멈춘 일 깨우기 단추의 설명: 몇 세션이 멈췄고, 한도로 멈춘 세션은 언제 알아서 이어 하는지. */
function stalledLabel(stalled: readonly ISessionHubSession[]): string {
	const waiting = stalled.filter(session => session.limitResumeAt && session.limitResumeAt > Date.now());
	const next = waiting.length ? Math.min(...waiting.map(session => session.limitResumeAt!)) : undefined;
	return [
		`멈춘 일 깨우기 · 끝나지 않은 일감을 든 채 멈춘 세션 ${stalled.length}개가 하던 일을 이어서 합니다`,
		next ? `사용 한도로 멈춘 세션은 ${formatClock(next)}쯤 한도가 풀리면 알아서 이어서 합니다. 그 전에 깨우면 다시 한도에 걸릴 수 있습니다` : '',
	].filter(Boolean).join('\n');
}

function StalledStatus() {
	const sessions = useStore(state => state.snapshot?.sessions);
	const stalled = (sessions ?? []).filter(session => session.stalled);
	return stalled.length > 0 && <IconButton icon={AlarmClock} tone="warn" badge={stalled.length} label={stalledLabel(stalled)} placement="bottom" onClick={() => void resumeStalled()} />;
}

export default { status: StalledStatus } satisfies IModuleView as IModuleView;
