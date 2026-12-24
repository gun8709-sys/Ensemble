// 설정 › AI CLI 업데이트.

import { RotateCw } from 'lucide-react';
import { type CliUpdateMode } from '@core/cliUpdate';
import { type ICliUpdateState } from '@core/sessionHub';
import { attempt, useStore } from '@ui/lib/store';
import { formatAgo } from '@ui/lib/format';
import { hub, transport } from '@ui/lib/engine';
import { Chip } from '@ui/components/ui';
import { Section } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

const CLI_UPDATE_MODES: readonly { readonly mode: CliUpdateMode; readonly label: string }[] = [
	{ mode: 'idle', label: '일하는 세션이 없을 때' },
	{ mode: 'daily', label: '매일 정한 시각 뒤에' },
	{ mode: 'off', label: '자동으로 올리지 않음' },
];

/** CLI 하나의 자동 업데이트 줄: 조건(언제 올릴지)·시각, 설치된 버전과 마지막 결과, 지금 업데이트. */
function CliUpdateRow({ state }: { state: ICliUpdateState }) {
	const busy = useStore(store => store.snapshot?.sessions.some(session => session.kind === state.kind && session.state === 'busy'));
	const setPolicy = (patch: Partial<ICliUpdateState['policy']>) => void attempt(hub.setCliUpdatePolicy(state.kind, { ...state.policy, ...patch }), '바꾸지 못했습니다');
	const status = state.running ? '확인하고 올리는 중…'
		: state.waiting ?? (state.message ? `${state.message}${state.checkedAt ? ` · ${formatAgo(state.checkedAt)}` : ''}` : '아직 확인하지 않았습니다');
	return (
		<div className="rounded-xl border border-line p-3">
			<div className="flex items-center gap-2">
				<span className="text-[13px] font-semibold">{state.label}</span>
				{state.version && <Chip>{state.version}</Chip>}
				{state.latest && state.version && state.latest !== state.version && <Chip tone="accent">새 버전 {state.latest}</Chip>}
				<span className="flex-1" />
				<button
					type="button"
					disabled={state.running || busy}
					onClick={() => void attempt(hub.updateCliNow(state.kind), '올리지 못했습니다')}
					title={busy ? `${state.label} 로 일하는 세션이 있어 지금은 올리지 않습니다` : '조건과 상관없이 지금 확인하고, 새 버전이면 올립니다'}
					className="flex h-7 items-center gap-1 rounded-lg border border-line px-2 text-[12px] hover:bg-sunken disabled:opacity-50"
				>
					<RotateCw size={12} className={state.running ? 'animate-spin' : ''} />지금 업데이트
				</button>
			</div>
			<div className="mt-2 flex items-center gap-2 text-[12.5px]">
				<span className="flex-1 whitespace-nowrap text-muted">자동 업데이트</span>
				<select value={state.policy.mode} onChange={event => setPolicy({ mode: event.target.value as CliUpdateMode })} className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
					{CLI_UPDATE_MODES.map(option => <option key={option.mode} value={option.mode}>{option.label}</option>)}
				</select>
				{state.policy.mode === 'daily' && (
					<select value={state.policy.hour} onChange={event => setPolicy({ hour: Number(event.target.value) })} aria-label="올리기 시작할 시각" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
						{Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hour}시</option>)}
					</select>
				)}
			</div>
			<div className={`mt-1.5 text-[11.5px] ${state.failed ? 'text-bad' : 'text-faint'}`}>{status}</div>
		</div>
	);
}

/** Claude·Codex CLI 자동 업데이트 조건 (common/cliUpdate). */
function CliUpdateSection() {
	const states = useStore(store => store.snapshot?.cliUpdates);
	if (!transport.local || !states?.length) {
		return null;
	}
	return (
		<Section icon={RotateCw} title="AI CLI 업데이트">
			<div className="mb-3 text-[12px] leading-relaxed text-muted">
				앙상블이 띄우는 Claude·Codex 는 스스로 올리지 않고, 아래 조건에 맞을 때 앙상블이 올립니다. 일하는 도중에 CLI 가 바뀌면 그 차례가 깨질 수 있어,
				그 AI 로 일하는 세션이 있으면 끝날 때까지 기다립니다. "일하는 세션이 없을 때"는 한 시간마다 새 버전을 확인합니다.
			</div>
			<div className="space-y-3">
				{states.map(state => <CliUpdateRow key={state.kind} state={state} />)}
			</div>
		</Section>
	);
}

export default { settings: { order: 40, Section: CliUpdateSection } } satisfies IModuleView as IModuleView;
