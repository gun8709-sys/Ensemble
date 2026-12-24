// 앱 맨 위 상태 띠. 어느 화면(관리창·대화·AI일감·보고·설정)에서도 위에 고정되어 보인다.
// 일하는 세션·답을 기다리는 질문·띄워 둔 에이전트 프로세스·세션 버스·멈춘 일, AI 별 남은 사용량.
// 창 끌기 영역(drag) 안의 요소는 마우스가 닿지 않아 설명 풍선이 뜨지 않으므로, 설명이 필요한 것은 모두 no-drag 로 둔다.
// 오른쪽 150px 은 창 단추(최소화·최대화·닫기) 자리다 (titleBarOverlay 높이 36px = 이 띠 높이).

import { Activity, AlarmClock, Cpu, MessageCircleQuestion, Radio } from 'lucide-react';
import type { ISessionHubSession } from '@core/sessionHub';
import { hub } from '../lib/engine';
import { cx, formatClock } from '../lib/format';
import { navigate } from '../lib/nav';
import { attempt, toast, useStore } from '../lib/store';
import { Tip } from './Floating';
import { IconButton } from './ui';
import { ProviderStrip } from './Usage';

/** 숫자 하나와 그림. 마우스를 올리면 무엇인지 보인다. 누르는 동작이 있으면 단추가 된다. */
function Stat({ icon: Icon, value, label, tone, onClick }: { icon: typeof Activity; value: React.ReactNode; label: string; tone?: string; onClick?: () => void }) {
	const className = cx('no-drag inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] tabular-nums', tone ?? 'text-muted', onClick && 'transition-colors duration-150 hover:bg-sunken');
	return (
		<Tip label={label} placement="bottom">
			{onClick
				? <button type="button" className={className} onClick={onClick}><Icon size={14} />{value}</button>
				: <span className={className}><Icon size={14} />{value}</span>}
		</Tip>
	);
}

/** 멈춘 일 깨우기 단추의 설명: 몇 세션이 멈췄고, 한도로 멈춘 세션은 언제 알아서 이어 하는지. */
function stalledLabel(stalled: readonly ISessionHubSession[]): string {
	const waiting = stalled.filter(session => session.limitResumeAt && session.limitResumeAt > Date.now());
	const next = waiting.length ? Math.min(...waiting.map(session => session.limitResumeAt!)) : undefined;
	return [
		`멈춘 일 깨우기 · 끝나지 않은 일감을 든 채 멈춘 세션 ${stalled.length}개가 하던 일을 이어서 합니다`,
		next ? `사용 한도로 멈춘 세션은 ${formatClock(next)}쯤 한도가 풀리면 알아서 이어서 합니다. 그 전에 깨우면 다시 한도에 걸릴 수 있습니다` : '',
	].filter(Boolean).join('\n');
}

/** 멈춘 세션을 깨워 하던 일을 이어서 하게 한다. sessionIds 를 주지 않으면 모두 깨운다. */
export async function resumeStalled(sessionIds?: readonly string[]): Promise<void> {
	const result = await attempt(hub.resumeStalled(sessionIds), '멈춘 일을 깨우지 못했습니다');
	if (!result) {
		return;
	}
	if (!result.resumed.length && !result.failed.length) {
		toast('깨울 멈춘 일이 없습니다');
		return;
	}
	toast(result.failed.length
		? `${result.resumed.length}개 세션을 깨움, ${result.failed.length}개 실패: ${result.failed.map(item => `${item.name}(${item.error})`).join(', ')}`
		: `멈춘 일 ${result.resumed.length}개를 이어서 합니다: ${result.resumed.join(', ')}`, result.failed.length ? 'error' : 'ok');
}

/** 모든 화면 위에 고정되는 상태 띠. */
export function StatusBar() {
	const snapshot = useStore(state => state.snapshot);
	const questions = useStore(state => state.questions.filter(question => question.entry.answer === undefined).length);
	const sessions = snapshot?.sessions ?? [];
	const busy = sessions.filter(session => session.state === 'busy').length;
	const stalled = sessions.filter(session => session.stalled);
	const bus = snapshot?.bus;
	const live = snapshot?.liveProcesses ?? 0;
	const maxLive = snapshot?.maxLiveProcesses ?? 256;
	const toCenter = () => navigate({ name: 'center' });
	return (
		<div className="drag flex h-[var(--status-bar-height)] shrink-0 items-center gap-1 border-b border-line pl-3 pr-[150px]">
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
			<Stat
				icon={Radio}
				value=""
				label={bus?.running ? `세션 버스 연결됨 · 다른 앱의 세션 ${bus.externalSessions.length}개와 메시지를 주고받을 수 있습니다` : `세션 버스 꺼짐${bus?.error ? `: ${bus.error}` : ''}`}
				tone={bus?.running ? 'text-ok' : 'text-faint'}
			/>
			{stalled.length > 0 && (
				<IconButton icon={AlarmClock} tone="warn" badge={stalled.length} label={stalledLabel(stalled)} placement="bottom" onClick={() => void resumeStalled()} />
			)}
			<div aria-hidden className="theme-panorama min-w-0 flex-1 self-stretch" />
			<ProviderStrip />
		</div>
	);
}
