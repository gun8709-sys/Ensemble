// 설정 › 기능: 앙상블의 기능을 켜고 끈다. 목록은 src/modules/manifests.ts.

import { useState } from 'react';
import { motion } from 'motion/react';
import { Bot, Eye, type LucideIcon, MessagesSquare, Send, Smartphone, TriangleAlert } from 'lucide-react';
import { type IModuleManifest, MODULE_GROUPS, type ModuleGroup, withDependents, withRequired } from '@core/modules';
import { MODULE_MANIFESTS } from '@modules/manifests';
import { confirmAction } from '../components/Prompt';
import { Section, Toggle } from '../components/settingsParts';
import { cx } from '../lib/format';
import { hub } from '../lib/engine';
import { attempt, toast, useStore } from '../lib/store';

const ICONS: Record<ModuleGroup, LucideIcon> = { work: Send, session: MessagesSquare, ai: Bot, view: Eye, device: Smartphone };

const titles = (ids: readonly string[]) => ids.map(id => MODULE_MANIFESTS.find(item => item.id === id)!.title).join(', ');

function ModuleRow({ manifest, on, error, change, busy }: { manifest: IModuleManifest; on: boolean; error?: string; change: () => void; busy: boolean }) {
	return (
		<div className={cx('flex items-start gap-3 rounded-xl border p-3 transition-colors', error ? 'border-warn/40' : 'border-line', !on && 'bg-sunken')}>
			<div className="min-w-0 flex-1">
				<div className={cx('text-[12.5px] font-medium', !on && 'text-muted')}>{manifest.title}</div>
				<div className="mt-0.5 text-[11.5px] leading-relaxed text-faint">{manifest.description}</div>
				{!!manifest.requires?.length && <div className="mt-0.5 text-[11px] text-faint">필요한 기능: {titles(manifest.requires)}</div>}
				{error && <div className="selectable mt-1 flex items-start gap-1 text-[11.5px] text-warn"><TriangleAlert size={12} className="mt-0.5 shrink-0" />켜지 못했습니다: {error}</div>}
			</div>
			<Toggle on={on} disabled={busy} onChange={change} label={`${manifest.title} ${on ? '끄기' : '켜기'}`} />
		</div>
	);
}

export function ModuleSettings() {
	const states = useStore(state => state.snapshot?.modules) ?? [];
	const [changing, setChanging] = useState<string>();
	const stateOf = (id: string) => states.find(item => item.id === id);
	const isOn = (id: string) => !!stateOf(id)?.on;
	const known = MODULE_MANIFESTS.filter(item => stateOf(item.id));

	const change = async (manifest: IModuleManifest) => {
		const { id, title } = manifest;
		const on = !isOn(id);
		const others = (on ? withRequired(MODULE_MANIFESTS, id) : withDependents(MODULE_MANIFESTS, id)).filter(other => other !== id && isOn(other) !== on);
		const notes = [
			others.length ? `함께 ${on ? '켜지는' : '꺼지는'} 기능: ${titles(others)}` : '',
			...(on ? [] : [id, ...others].map(other => MODULE_MANIFESTS.find(item => item.id === other)!.offNote ?? '')),
		].filter(Boolean);
		if (notes.length && !await confirmAction(`${title} ${on ? '켜기' : '끄기'}`, notes.join('\n\n'), on ? '모두 켜기' : '끄기')) {
			return;
		}
		setChanging(id);
		const done = await attempt(hub.setModule(id, on, others.length > 0).then(() => true), `${title} 기능을 ${on ? '켜지' : '끄지'} 못했습니다`);
		setChanging(undefined);
		if (done) {
			toast(`${titles([id, ...others])} 기능을 ${on ? '켰습니다' : '껐습니다'}`, 'ok');
		}
	};

	return (
		<>
			<motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-1 text-[12px] leading-relaxed text-muted">
				쓰지 않는 기능은 꺼 두세요. 끈 기능은 화면에서 사라지고 엔진에서도 멈춥니다. 설정값은 남아서 다시 켜면 그대로 돌아옵니다. 세션·대화·일감 기록은 기능을 모두 꺼도 그대로입니다.
			</motion.p>
			{MODULE_GROUPS.map(group => {
				const items = known.filter(item => item.group === group.id);
				return items.length > 0 && (
					<Section key={group.id} icon={ICONS[group.id]} title={group.label} action={<span className="text-[11.5px] tabular-nums text-faint">{items.filter(item => isOn(item.id)).length}/{items.length} 켜짐</span>}>
						<div className="grid gap-2 md:grid-cols-2">
							{items.map(item => <ModuleRow key={item.id} manifest={item} on={isOn(item.id)} error={stateOf(item.id)?.error} busy={!!changing && changing !== item.id} change={() => void change(item)} />)}
						</div>
					</Section>
				);
			})}
		</>
	);
}
