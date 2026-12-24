// 남은 사용량을 보고 일을 맡길 AI 를 고른다.

import { DEFAULT_USAGE_ROUTING, IKindUsage, IUsagePreference, IUsageRouting, normalizeUsageRouting, remainingPercent, usagePreference } from '../../core/sessionHub/common/sessionDispatch.js';
import { SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { IStoredState } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type UsageRoutingService = IHubServices['usage-routing'];

export class UsageRoutingModule extends HubModule implements UsageRoutingService {
	usageRouting: IUsageRouting = DEFAULT_USAGE_ROUTING;

	override restore({ usageRouting }: Partial<IStoredState>): void { this.usageRouting = normalizeUsageRouting(usageRouting); }
	override store(): Partial<IStoredState> { return { usageRouting: this.usageRouting }; }
	override snapshot() { return { usageRouting: this.usageRouting }; }

	/** 지금 AI 별 남은 사용량으로 본, 먼저 고를 AI 와 피할 AI (설정에서 끄면 없음). */
	usagePreference(): IUsagePreference {
		const usages: IKindUsage[] = this.hub.providers.getAll()
			.filter(provider => provider.kind === SessionKind.Claude || provider.kind === SessionKind.Codex)
			.map(provider => ({
				kind: provider.kind === SessionKind.Codex ? 'codex' : 'claude',
				label: provider.label,
				available: provider.installed && provider.loggedIn !== false,
				remaining: remainingPercent(provider.limits?.windows),
			}));
		return usagePreference(usages, this.usageRouting);
	}

	async setUsageRouting(value: Partial<IUsageRouting>): Promise<IUsageRouting> {
		await this.hub.ready;
		this.usageRouting = normalizeUsageRouting({ ...this.usageRouting, ...value });
		this.hub.changed(true, true);
		return this.usageRouting;
	}
}
