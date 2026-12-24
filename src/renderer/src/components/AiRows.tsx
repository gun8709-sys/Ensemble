// AI(Claude·Codex)마다 모델·생각 깊이·권한을 고르는 줄. 새 세션 기본값과 긴축재정·일괄 변경이 함께 쓴다.

import { Brain, Cpu, ShieldAlert, ShieldCheck, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type IDispatchSettings, type IProviderOptions, SessionKind } from '@core/sessionHub';
import { effortsFor } from '../lib/models';
import { useStore } from '../lib/store';
import { hub } from '../lib/engine';
import { OPEN_PERMISSIONS, SettingSelect } from './SettingSelect';
import { IconButton, KindGlyph } from './ui';

export const AI_KINDS = [SessionKind.Claude, SessionKind.Codex] as const;

/** AI 마다 고를 수 있는 값. undefined 는 불러오는 중, null 은 실패. */
export function useAiOptions() {
	const [providers, setProviders] = useState<Partial<Record<SessionKind, IProviderOptions | null>>>({});
	const loads = useRef<Partial<Record<SessionKind, number>>>({});
	const load = (kind: SessionKind, refresh = false) => {
		// 늦게 온 옛 응답이 새 응답을 덮지 않게 한다.
		const turn = loads.current[kind] = (loads.current[kind] ?? 0) + 1;
		const latest = () => loads.current[kind] === turn;
		if (!refresh) { setProviders(prev => ({ ...prev, [kind]: undefined })); }
		return hub.getProviderOptions(kind).then(
			options => { if (latest()) { setProviders(prev => ({ ...prev, [kind]: options })); } },
			() => { if (latest()) { setProviders(prev => prev[kind] ? prev : { ...prev, [kind]: null }); } },
		);
	};
	const modelKeys = useStore(state => state.snapshot?.modelKeys);
	const claudeKey = modelKeys?.[SessionKind.Claude];
	const codexKey = modelKeys?.[SessionKind.Codex];
	// 처음 열 때와 모델 목록이 바뀔 때 받는다.
	useEffect(() => { void load(SessionKind.Claude, !!providers[SessionKind.Claude]); }, [claudeKey]);
	useEffect(() => { void load(SessionKind.Codex, !!providers[SessionKind.Codex]); }, [codexKey]);
	return { providers, load };
}

/** AI 한 줄. 선택 항목을 받은 뒤에 내용을 그린다. */
export function AiRow({ kind, ai, children }: { kind: SessionKind; ai: ReturnType<typeof useAiOptions>; children: (options: IProviderOptions) => ReactNode }) {
	const options = ai.providers[kind];
	return (
		<div className="flex items-center gap-2 py-1.5 text-[12px]">
			<div className="w-20 shrink-0"><KindGlyph kind={kind} withLabel /></div>
			{options === undefined ? <span className="text-faint">선택 항목 불러오는 중…</span> : !options ? (
				<div className="flex items-center gap-2 text-bad">선택 항목을 불러오지 못했습니다<IconButton icon={RefreshCw} label="다시 불러오기" onClick={() => ai.load(kind)} /></div>
			) : children(options)}
		</div>
	);
}

export function AiChoices({ options, value, onChange, bulk = false }: {
	options: IProviderOptions; value: IDispatchSettings; onChange: (next: IDispatchSettings) => void; bulk?: boolean;
}) {
	const efforts = value.model ? effortsFor(options, value.model) : options.efforts;
	const open = OPEN_PERMISSIONS.has(value.permissionMode ?? '');
	const changeModel = (model: string) => {
		const allowed = model ? effortsFor(options, model) : options.efforts;
		const effort = allowed.some(item => item.id === value.effort && !item.disabled) ? value.effort : undefined;
		onChange({ ...value, model: model || undefined, effort });
	};
	return (
		<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
			<SettingSelect icon={Cpu} label={options.modelNotice ? `모델 · ${options.modelNotice}` : '모델'} value={value.model ?? ''}
				options={[{ id: '', label: '모델 유지' }, ...options.models]} onChange={changeModel} />
			{options.efforts.length > 0 && <SettingSelect icon={Brain} label="생각 깊이" value={value.effort ?? ''}
				options={[{ id: '', label: '깊이 유지' }, ...efforts]} onChange={effort => onChange({ ...value, effort: effort || undefined })} />}
			{bulk && <SettingSelect icon={open ? ShieldAlert : ShieldCheck} tone={open ? 'warn' : 'plain'} label="권한" value={value.permissionMode ?? ''}
				options={[{ id: '', label: '권한 유지' }, ...options.permissionModes]} onChange={permissionMode => onChange({ ...value, permissionMode: permissionMode || undefined })} />}
		</div>
	);
}
