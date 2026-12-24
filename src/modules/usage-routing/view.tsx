// 설정 › AI 계정: 남은 사용량에 따라 맡길 AI 를 고르는 설정.

import { DEFAULT_USAGE_ROUTING, type IKindUsage, type IUsageRouting, remainingPercent, usagePreference } from '@core/sessionDispatch';
import { attempt, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import { Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

const MARGIN_OPTIONS = [5, 10, 15, 20, 30, 50];

const RESERVE_OPTIONS = [0, 5, 10, 20, 30];

/** 관리창 지시를 AI 별 남은 사용량에 따라 나누는 설정과, 지금 설정으로 본 판단. */
function UsageRoutingSetting() {
	const routing = useStore(state => state.snapshot?.usageRouting) ?? DEFAULT_USAGE_ROUTING;
	const providers = useStore(state => state.providers);
	const change = (value: Partial<IUsageRouting>) => void attempt(hub.setUsageRouting(value), '설정을 바꾸지 못했습니다');
	const usages: IKindUsage[] = providers.map(provider => ({
		kind: provider.kind === 'codex' ? 'codex' : 'claude', label: provider.label,
		available: provider.installed && provider.loggedIn !== false, remaining: remainingPercent(provider.limits?.windows),
	}));
	const now = usagePreference(usages, routing);
	const select = 'h-8 rounded-lg border border-line bg-sunken px-2 outline-none disabled:opacity-50';
	return (
		<div className="mt-4 space-y-2.5 border-t border-line pt-3 text-[12.5px]">
			<div className="flex items-center gap-3">
				<span className="flex-1">남은 사용량 따라 AI 고르기 <span className="text-faint">(관리창에서 AI 를 말하지 않고 맡긴 일을 많이 남은 AI 쪽에 더 줌)</span></span>
				<Toggle on={routing.enabled} onChange={enabled => change({ enabled })} label={routing.enabled ? '사용량 비교 끄기' : '켜기'} />
			</div>
			<div className="flex items-center gap-3">
				<span className="flex-1">많이 남은 쪽 먼저 <span className="text-faint">(5시간·1주 중 적게 남은 양의 차이가 이만큼 나면)</span></span>
				<select disabled={!routing.enabled} value={routing.margin} onChange={event => change({ margin: Number(event.target.value) })} className={select}>
					{MARGIN_OPTIONS.map(value => <option key={value} value={value}>{value}%p 이상 차이</option>)}
				</select>
			</div>
			<div className="flex items-center gap-3">
				<span className="flex-1">거의 다 쓴 AI 피하기 <span className="text-faint">(이만큼 아래로 남으면 하던 일도 다른 AI 에 맡김)</span></span>
				<select disabled={!routing.enabled} value={routing.reserve} onChange={event => change({ reserve: Number(event.target.value) })} className={select}>
					{RESERVE_OPTIONS.map(value => <option key={value} value={value}>{value ? `${value}% 아래면 피함` : '피하지 않음'}</option>)}
				</select>
			</div>
			{(['claude', 'codex'] as const).map(kind => {
				const label = usages.find(usage => usage.kind === kind)?.label ?? (kind === 'codex' ? 'Codex' : 'Claude');
				const excluded = routing.excluded.includes(kind);
				// 둘 다 빼면 맡길 데가 없으므로, 다른 AI 를 이미 뺐으면 이 AI 는 뺄 수 없다.
				const locked = !excluded && routing.excluded.length > 0;
				return (
					<div key={kind} className="flex items-center gap-3">
						<span className="flex-1">{label} 에 알아서 맡기기 <span className="text-faint">(끄면 자동 배정에서 제외합니다. AI나 세션, 일감 번호를 직접 지정하면 해당 지시를 따릅니다)</span></span>
						<Toggle disabled={locked} on={!excluded} onChange={use => { if (use || !locked) { change({ excluded: use ? routing.excluded.filter(item => item !== kind) : [...routing.excluded, kind] }); } }}
							label={excluded ? `${label} 다시 쓰기` : locked ? '둘 다 뺄 수는 없습니다' : `${label} 빼기`} />
					</div>
				);
			})}
			<div className="rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">
				{!routing.enabled && !now.note ? '꺼져 있습니다. AI 를 말하지 않은 일은 남는 세션 순서대로, 새 세션은 기본 도구에 맡깁니다.'
					: !routing.enabled ? `사용량 따라 고르기는 꺼져 있습니다. 지금: ${now.note}`
					: now.note ? `지금: ${now.note}` : `지금: 남은 양 차이가 크지 않아 남는 세션 순서대로 맡깁니다${usages.some(usage => usage.remaining !== undefined) ? ` (${usages.filter(usage => usage.remaining !== undefined).map(usage => `${usage.label} ${Math.round(usage.remaining!)}%`).join(' · ')})` : ''}.`}
				<span className="text-faint"> 지시에 "코덱스로"·"클로드에게" 처럼 AI 를 말하거나 세션을 콕 집으면 그대로 따릅니다.</span>
			</div>
		</div>
	);
}

export default { account: UsageRoutingSetting } satisfies IModuleView as IModuleView;
