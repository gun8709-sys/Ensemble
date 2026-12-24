// 설정 › 긴축재정 모드와 열린 세션 일괄 변경.

import { ListChecks, PiggyBank, Check } from 'lucide-react';
import { useState } from 'react';
import { type IDispatchSettings, type IEconomySettings, type IProviderOptions } from '@core/sessionHub';
import { attempt, toast, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import { OPEN_PERMISSIONS } from '@ui/components/SettingSelect';
import { IconButton } from '@ui/components/ui';
import { confirmAction } from '@ui/components/Prompt';
import { AiChoices, AiRow, AI_KINDS, useAiOptions } from '@ui/components/AiRows';
import { Section, Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

function BulkChoices({ options }: { options: IProviderOptions }) {
	const [value, setValue] = useState<IDispatchSettings>({});
	const [busy, setBusy] = useState(false);
	const changes = [
		value.model && `모델 ${options.models.find(item => item.id === value.model)?.label ?? value.model}`,
		value.effort && `생각 깊이 ${options.efforts.find(item => item.id === value.effort)?.label ?? value.effort}`,
		value.permissionMode && `권한 ${options.permissionModes.find(item => item.id === value.permissionMode)?.label ?? value.permissionMode}`,
	].filter(Boolean);
	const apply = async () => {
		if (busy || !changes.length) { return; }
		setBusy(true);
		try {
			const open = OPEN_PERMISSIONS.has(value.permissionMode ?? '');
			const message = `리뷰어를 제외하고 열려 있는 ${options.label} 세션에 다음 설정을 적용할까요?\n\n${changes.join(' · ')}${open ? '\n작업을 실행할 때 권한 확인을 건너뜁니다.' : ''}`;
			if (!await confirmAction('세션 설정 일괄 변경', message, '적용', open)) { return; }
			const count = await attempt(hub.applyBulkSettings(options.kind, value), '세션 설정을 바꾸지 못했습니다');
			if (count !== undefined) {
				toast(count ? `${options.label} 세션 ${count}개의 설정을 바꿨습니다` : '변경된 세션이 없습니다');
				setValue({});
			}
		} finally {
			setBusy(false);
		}
	};
	return (
		<fieldset disabled={busy} className="flex min-w-0 flex-1 items-center gap-2 disabled:opacity-60">
			<AiChoices options={options} value={value} onChange={setValue} bulk />
			<IconButton icon={Check} label={`${options.label} 세션에 일괄 적용`} disabled={busy || !changes.length} onClick={() => void apply()} />
		</fieldset>
	);
}

function EconomySections() {
	const economy = useStore(state => state.snapshot?.economy);
	const ai = useAiOptions();
	const [saving, setSaving] = useState(false);
	if (!economy) {
		return null;
	}
	const save = async (next: IEconomySettings) => {
		setSaving(true);
		try {
			await attempt(hub.setEconomy(next), '긴축재정 설정을 저장하지 못했습니다');
		} finally {
			setSaving(false);
		}
	};
	const configured = AI_KINDS.some(kind => economy[kind]?.model || economy[kind]?.effort);
	return (
		<>
			<Section icon={PiggyBank} title="긴축재정 모드" action={
				<Toggle on={economy.enabled} disabled={saving || (!configured && !economy.enabled)} onChange={enabled => void save({ ...economy, enabled })} label={economy.enabled ? '긴축재정 모드 끄기' : configured ? '긴축재정 모드 켜기' : '모델이나 생각 깊이를 먼저 고르세요'} />
			}>
				<p className="mb-2 text-[12px] text-muted">모델이나 생각 깊이를 고르고 켜면 모든 세션에 임시로 적용됩니다. 끄면 각 세션의 설정으로 돌아갑니다.</p>
				{AI_KINDS.map(kind => (
					<AiRow key={kind} kind={kind} ai={ai}>{options => (
						<fieldset disabled={saving} className="min-w-0 flex-1 disabled:opacity-60">
							<AiChoices options={options} value={economy[kind] ?? {}} onChange={({ model, effort }) => void save({ ...economy, [kind]: { model, effort } })} />
						</fieldset>
					)}</AiRow>
				))}
			</Section>
			<Section icon={ListChecks} title="열린 세션 일괄 변경">
				<p className="mb-2 text-[12px] text-muted">리뷰어를 제외하고 열려 있는 세션의 설정을 바꿉니다. 바꿀 항목만 고른 뒤 해당 AI의 체크 표시를 누르세요.</p>
				{economy.enabled && <p className="mb-2 text-[12px] text-warn">긴축재정 모드에서 지정한 항목은 모드를 끈 뒤 변경한 값으로 적용됩니다.</p>}
				{AI_KINDS.map(kind => <AiRow key={kind} kind={kind} ai={ai}>{options => <BulkChoices options={options} />}</AiRow>)}
			</Section>
		</>
	);
}

export default { settings: { order: 20, Section: EconomySections } } satisfies IModuleView as IModuleView;
