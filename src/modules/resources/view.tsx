// 맨 위 띠의 PC 리소스 사용량과 자세히 보기, 설정 › 리소스 제한.

import { Gauge, Hourglass } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { busiestResource, RESOURCE_KEYS, RESOURCE_LABELS, RESOURCE_LIMIT, resourceDetail, type IResourceState, type ResourceKey } from '@core/resourceUsage';
import { hub } from '@ui/lib/engine';
import { cx } from '@ui/lib/format';
import { attempt, useStore } from '@ui/lib/store';
import { Hovercard } from '@ui/components/Floating';
import { Section, Toggle } from '@ui/components/settingsParts';
import { Bar, levelColor } from '@ui/components/ui';
import type { IModuleView } from '../view';

const POLL_MS = 3000;

// ---- 사용량 받기: 띠와 설정이 함께 보여도 한 번만 묻는다 ----

let current: IResourceState | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function receive(state: IResourceState | undefined): void {
	current = state;
	listeners.forEach(listener => listener());
}

async function poll(): Promise<void> {
	clearTimeout(timer);
	timer = undefined;
	// 창이 가려져 있으면 묻지 않는다. 엔진도 묻는 화면이 없으면 재기를 멈춘다.
	if (!document.hidden) {
		await hub.getResources().then(receive, () => receive(undefined));
	}
	if (listeners.size && !timer) {
		// 처음에는 재는 데 0.5초쯤 걸린다.
		timer = setTimeout(() => void poll(), current && !current.usage ? 700 : POLL_MS);
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	if (listeners.size === 1) {
		document.addEventListener('visibilitychange', poll);
		void poll();
	}
	return () => {
		listeners.delete(listener);
		if (!listeners.size) {
			document.removeEventListener('visibilitychange', poll);
			clearTimeout(timer);
			timer = undefined;
		}
	};
}

const useResources = () => useSyncExternalStore(subscribe, () => current);

function ThrottleToggle() {
	const on = useStore(state => !!state.snapshot?.throttle);
	return <Toggle on={on} label={on ? '리소스 제한 끄기' : '리소스 제한 적용'} onChange={value => void attempt(hub.setThrottle(value), '리소스 제한 설정을 바꾸지 못했습니다').then(state => state && receive(state))} />;
}

// ---- 자세히 ----

function ResourceDetail() {
	const state = useResources();
	const usage = state?.usage;
	if (!usage) {
		return <div className="text-muted">PC 리소스를 재는 중입니다.</div>;
	}
	const busiest = busiestResource(usage);
	const row = (key: ResourceKey) => {
		const part = usage[key];
		return (
			<div key={key}>
				<div className="mb-1 flex items-baseline gap-2">
					<span className={cx('font-medium', key === busiest.key && 'text-accent')}>{RESOURCE_LABELS[key]}</span>
					<span className="min-w-0 flex-1 truncate text-[11px] text-muted">{resourceDetail(usage, key)}</span>
					<span className="tabular-nums">{part ? `${Math.round(part.percent)}%` : '—'}</span>
				</div>
				<Bar percent={part?.percent ?? 0} color={levelColor(part?.percent, 'used')} />
			</div>
		);
	};
	return (
		<div className="space-y-3">
			<div className="flex items-center gap-2">
				<Gauge size={15} className="text-accent" />
				<span className="flex-1 font-semibold">PC 리소스</span>
				<span className="text-[15px] font-semibold tabular-nums" style={{ color: levelColor(busiest.percent, 'used') }}>{Math.round(busiest.percent)}%</span>
			</div>
			<div className="space-y-2.5">{RESOURCE_KEYS.map(row)}</div>
			<div className="border-t border-line pt-2.5">
				<div className="flex items-center gap-2">
					<span className="flex-1 font-medium">리소스 제한 적용</span>
					<ThrottleToggle />
				</div>
				<div className={cx('mt-1 text-[11px] leading-relaxed', state.waiting ? 'text-warn' : 'text-faint')}>
					{state.waiting ? `리소스가 나기를 기다리는 세션 ${state.waiting}개` : `맨 위 %는 가장 많이 찬 리소스입니다. 켜면 ${RESOURCE_LIMIT}%에 가까울 때 일감을 순서대로 시작합니다.`}
				</div>
			</div>
		</div>
	);
}

/** 맨 위 띠: 종합 사용량 %. 마우스를 올리거나 누르면 자세히. */
function ResourceStatus() {
	const state = useResources();
	const busiest = state?.usage && busiestResource(state.usage);
	const percent = busiest && Math.round(busiest.percent);
	return (
		<Hovercard content={() => <ResourceDetail />}>
			<button type="button" aria-label={busiest ? `PC 리소스 ${percent}% (${RESOURCE_LABELS[busiest.key]}). 눌러서 자세히 보기` : 'PC 리소스를 재는 중'} className="no-drag inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] tabular-nums text-muted transition-colors duration-150 hover:bg-sunken">
				<Gauge size={14} style={{ color: percent !== undefined && percent >= 60 ? levelColor(percent, 'used') : undefined }} />
				{percent === undefined ? '—' : `${percent}%`}
				{!!state?.waiting && <span className="inline-flex items-center gap-0.5 text-warn"><Hourglass size={11} />{state.waiting}</span>}
			</button>
		</Hovercard>
	);
}

// ---- 설정 ----

function ThrottleSection() {
	const state = useResources();
	const busiest = state?.usage && busiestResource(state.usage);
	return (
		<Section icon={Gauge} title="리소스 제한 적용" action={<ThrottleToggle />}>
			<p className="text-[12px] text-muted">
				CPU·GPU·메모리·디스크·네트워크 가운데 가장 많이 찬 것이 {RESOURCE_LIMIT}%에 가까워지면 새로 시작할 일을 세워 두고, 앞선 일이 끝나거나 사용량이 내려가면 하나씩 시작합니다. 이미 하고 있는 일은 멈추지 않습니다.
			</p>
			{busiest && (
				<p className="mt-2 text-[12px]">
					지금 {Math.round(busiest.percent)}% <span className="text-faint">({RESOURCE_LABELS[busiest.key]})</span>
					{!!state.waiting && <span className="ml-2 text-warn">기다리는 세션 {state.waiting}개</span>}
				</p>
			)}
		</Section>
	);
}

export default { status: ResourceStatus, settings: { order: 15, Section: ThrottleSection } } satisfies IModuleView as IModuleView;
