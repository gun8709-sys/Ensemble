// 세션 버스: 맨 위 상태 띠의 표시와 설정 › 세션의 켜기·끄기.

import { Radio } from 'lucide-react';
import { attempt, toast, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import { Chip } from '@ui/components/ui';
import { Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';
import { Stat } from '@ui/components/Stat';

function BusStatus() {
	const bus = useStore(state => state.snapshot?.bus);
	return (
		<Stat
			icon={Radio}
			value=""
			label={bus?.running ? `세션 버스 연결됨 · 다른 앱의 세션 ${bus.externalSessions.length}개와 메시지를 주고받을 수 있습니다` : `세션 버스 꺼짐${bus?.error ? `: ${bus.error}` : ''}`}
			tone={bus?.running ? 'text-ok' : 'text-faint'}
		/>
	);
}

function BusRow() {
	const bus = useStore(state => state.snapshot?.bus);
	return (
		<div className="flex items-center gap-3">
			<span className="flex-1">세션 버스 <span className="text-faint">(다른 앱의 세션과 메시지를 주고받음)</span>{bus?.error && <span className="ml-1 text-bad">{bus.error}</span>}</span>
			<Chip tone={bus?.running ? 'ok' : 'plain'}>{bus?.running ? `연결됨 · 다른 세션 ${bus.externalSessions.length}` : '꺼짐'}</Chip>
			<Toggle on={!!bus?.running} onChange={value => void attempt(value ? hub.startBus() : hub.stopBus()).then(result => result && toast(result.running ? '버스에 연결했습니다' : '버스를 껐습니다'))} label={bus?.running ? '버스 끄기' : '버스 켜기'} />
		</div>
	);
}

export default { status: BusStatus, session: { order: 40, Row: BusRow } } satisfies IModuleView as IModuleView;
