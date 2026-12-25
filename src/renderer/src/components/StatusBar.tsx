// 앱 맨 위 상태 띠. 어느 화면(관리창·대화·AI일감·보고·설정)에서도 위에 고정되어 보인다.
// 일하는 세션·답을 기다리는 질문·띄워 둔 에이전트 프로세스, 기능 모듈의 표시(세션 버스·멈춘 일), AI 별 남은 사용량.
// 창 끌기 영역(drag) 안의 요소는 마우스가 닿지 않아 설명 풍선이 뜨지 않으므로, 설명이 필요한 것은 모두 no-drag 로 둔다.
// 오른쪽 150px 은 창 단추(최소화·최대화·닫기) 자리다 (titleBarOverlay 높이 36px = 이 띠 높이).

import { Activity, Cpu, MessageCircleQuestion } from 'lucide-react';
import { navigate } from '../lib/nav';
import { useStore } from '../lib/store';
import { ModuleSlot } from './ModuleSlot';
import { Stat } from './Stat';
import { ProviderStrip } from './Usage';

/** 모든 화면 위에 고정되는 상태 띠. */
export function StatusBar() {
	const snapshot = useStore(state => state.snapshot);
	const questions = useStore(state => state.questions.filter(question => question.entry.answer === undefined).length);
	const sessions = snapshot?.sessions ?? [];
	const busy = sessions.filter(session => session.state === 'busy').length;
	const live = snapshot?.liveProcesses ?? 0;
	const maxLive = snapshot?.maxLiveProcesses ?? 256;
	const toCenter = () => navigate({ name: 'center' });
	return (
		<div className="@container/status drag flex h-[var(--status-bar-height)] shrink-0 items-center gap-1 whitespace-nowrap border-b border-line pl-3 pr-[150px]">
			<Stat
				icon={Activity}
				value={busy}
				label={busy ? `일하는 중인 세션 ${busy}개 · 눌러서 관리창 보기` : '일하는 중인 세션 없음 · 눌러서 관리창 보기'}
				tone={busy ? 'text-accent' : undefined}
				onClick={toCenter}
			/>
			<Stat
				icon={MessageCircleQuestion}
				value={questions}
				label={questions ? `답을 기다리는 질문 ${questions}개 · 눌러서 관리창의 ‘확인할 것’에서 답하기` : '답을 기다리는 질문 없음'}
				tone={questions ? 'text-warn' : undefined}
				onClick={toCenter}
			/>
			<Stat icon={Cpu} value={live} label={`띄워 둔 에이전트 프로세스 ${live}개 (최대 ${maxLive}개)`} />
			<ModuleSlot name="status" />
			<div aria-hidden className="theme-panorama min-w-0 flex-1 self-stretch" />
			<ProviderStrip />
		</div>
	);
}
