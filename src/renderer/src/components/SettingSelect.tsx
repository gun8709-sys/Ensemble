// 작은 설정 고르기: 그림 + 지금 값. 대화창 입력칸 아래와, 관리창에서 새로 만들 세션의 설정에 쓴다.

import { Brain, ChevronDown, Clock, Cpu, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { IProviderOptions } from '@core/sessionHub';
import { cx } from '../lib/format';
import { defaultModelLabel, effortsFor } from '../lib/models';
import { Tip } from './Floating';

/** 모든 확인을 건너뛰는 권한 (주황으로 표시한다). */
export const OPEN_PERMISSIONS = new Set(['bypassPermissions', 'full-access']);

/** 그림 + 지금 값. 누르면 운영체제 목록이 열린다. 설명은 마우스를 올리면 보인다. */
export function SettingSelect({ icon: Icon, value, options, onChange, label, tone = 'plain', pending = false }: {
	icon: typeof Cpu; value: string; options: readonly { id: string; label: string; disabled?: boolean; description?: string }[]; onChange: (value: string) => void; label: string; tone?: 'plain' | 'warn';
	/** 하던 일 중에 바꿔서 이 차례가 끝나야 적용된다. */
	pending?: boolean;
}) {
	if (!options.length) {
		return null;
	}
	const current = options.find(option => option.id === value);
	return (
		<Tip label={[label, current?.description, pending && '지금 하던 일이 끝나면 적용됩니다'].filter(Boolean).join(' · ')}>
			<label className={cx('no-drag relative inline-flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11.5px] transition-colors hover:bg-sunken', tone === 'warn' ? 'text-warn' : 'text-muted hover:text-fg')}>
				<Icon size={12} className="shrink-0" />
				<span className="max-w-40 truncate">{current?.label ?? (value || '기본')}</span>
				{pending ? <Clock size={11} className="shrink-0 text-warn" /> : <ChevronDown size={11} className="shrink-0 opacity-60" />}
				<select value={value} onChange={event => onChange(event.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
					{!current && <option value={value}>{value || '기본'}</option>}
					{options.map(option => <option key={option.id} value={option.id} disabled={option.disabled}>{option.label}</option>)}
				</select>
			</label>
		</Tip>
	);
}

/** 새로 만들 세션의 모델 · 생각 깊이 · 권한. 빈 값은 기본값. */
export interface INewSessionSettings {
	readonly model: string;
	readonly effort: string;
	readonly permissionMode: string;
}

/** 그 에이전트의 기본값. */
export function defaultNewSettings(options: IProviderOptions): INewSessionSettings {
	return { model: options.defaultModel ?? '', effort: options.defaultEffort ?? '', permissionMode: options.defaultPermissionMode };
}

/** 새로 받은 목록에 없는 값은 기본으로 돌린다 (보낸 뒤 조용히 바뀌지 않게). */
export function fitNewSettings(options: IProviderOptions, value: INewSessionSettings): INewSessionSettings {
	const model = value.model === options.defaultModel || options.models.some(choice => choice.id === value.model && !choice.disabled) ? value.model : '';
	const effort = effortsFor(options, model).some(choice => choice.id === value.effort) ? value.effort : '';
	return { ...value, model, effort };
}

/** 새로 만들 세션의 모델 · 생각 깊이 · 권한 고르기. 모델을 바꾸면 그 모델이 받지 않는 생각 깊이는 기본으로 돌린다. */
export function NewSessionSettings({ options, value, onChange }: { options: IProviderOptions; value: INewSessionSettings; onChange: (value: INewSessionSettings) => void }) {
	const models = options.models.length ? [{ id: '', label: defaultModelLabel(options) }, ...options.models] : [];
	const efforts = options.efforts.length ? [{ id: '', label: '기본 깊이' }, ...effortsFor(options, value.model)] : [];
	const open = OPEN_PERMISSIONS.has(value.permissionMode);
	const set = (key: keyof INewSessionSettings, next: string) => {
		let result = { ...value, [key]: next };
		if (key === 'model' && result.effort && !effortsFor(options, next).some(effort => effort.id === result.effort)) {
			result = { ...result, effort: '' };
		}
		onChange(result);
	};
	return (
		<>
			<SettingSelect icon={Cpu} label={options.modelNotice ? `새 세션 모델 · ${options.modelNotice}` : '새 세션 모델'} value={value.model} options={models} onChange={next => set('model', next)} />
			<SettingSelect icon={Brain} label="새 세션 생각 깊이" value={value.effort} options={efforts} onChange={next => set('effort', next)} />
			<SettingSelect icon={open ? ShieldAlert : ShieldCheck} tone={open ? 'warn' : 'plain'} label="새 세션 권한" value={value.permissionMode} options={options.permissionModes} onChange={next => set('permissionMode', next)} />
		</>
	);
}
