// 긴축 모드와 세션 설정 한꺼번에 바꾸기.

import { IEconomySettings, IDispatchSettings, SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { resolveCodexChoice } from '../../core/sessionHub/node/codexModels.js';
import { IStoredSession, IStoredState } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type EconomyService = IHubServices['economy'];

export class EconomyModule extends HubModule implements EconomyService {
	economy: IEconomySettings = { enabled: false };

	override restore({ economy }: Partial<IStoredState>): void { this.economy = economy ?? { enabled: false }; }
	override store(): Partial<IStoredState> { return { economy: this.economy }; }
	override snapshot() { return { economy: this.economy }; }
	/** 기능째 꺼도 긴축 단추로 끌 때처럼, 긴축 모델로 돌던 표시를 지운다. 남기면 고르지 않은 세션의 기본 모델로 잘못 짐작한다. */
	override stop(): void {
		for (const { record } of this.hub.runtimes.values()) {
			const model = this.economy.enabled ? this.economy[record.kind]?.model : undefined;
			if (model && model !== record.model) { record.liveModel = undefined; }
		}
	}

	/** 모델을 유지할 경우에도 모든 대상이 요청한 깊이를 지원해야 한다. */
	private checkDepth(settings: IDispatchSettings, records: IStoredSession[]): void {
		if (!settings.model && !settings.effort) { return; }
		const catalog = this.hub.codexModels.value;
		for (const record of records) {
			const effort = settings.effort ?? record.effort;
			if (!effort) { continue; }
			const model = settings.model ?? record.model;
			if (resolveCodexChoice(catalog, model, effort).effort !== effort) {
				throw new Error(record.name + ' 세션의 모델이 생각 깊이 ' + effort + '을 지원하지 않습니다. 모델과 깊이를 함께 확인하세요.');
			}
		}
	}

	async setEconomy(value: IEconomySettings): Promise<void> {
		await this.hub.ready;
		const next: { enabled: boolean; claude?: IDispatchSettings; codex?: IDispatchSettings } = { enabled: value.enabled === true };
		for (const kind of [SessionKind.Claude, SessionKind.Codex]) {
			const input = value[kind];
			if (input?.model || input?.effort) {
				const choice = { model: input.model, effort: input.effort };
				if (next.enabled) {
					await this.hub.checkedSettings(kind, choice);
				}
				next[kind] = choice;
			}
		}
		if (next.enabled && next.codex) {
			this.checkDepth(next.codex, [...this.hub.runtimes.values()].map(rt => rt.record).filter(record => record.kind === SessionKind.Codex));
		}
		const before = new Map([...this.hub.runtimes.values()].map(rt => [rt, this.hub.agentChoice(rt.record)]));
		this.economy = next;
		for (const [rt, previous] of before) {
			const choice = this.hub.agentChoice(rt.record);
			const changes = (['model', 'effort'] as const).filter(key => previous[key] !== choice[key]);
			if (!changes.length) { continue; }
			rt.record.liveModel = undefined;
			if (!rt.process) { continue; }
			if (rt.state === 'busy') {
				rt.restartWhenIdle = true;
				for (const key of changes) { rt.pendingSettings.add(key); }
			} else {
				this.hub.replaceProcess(rt);
			}
		}
		this.hub.changed(true, true);
	}

	async applyBulkSettings(kind: SessionKind, settings: IDispatchSettings): Promise<number> {
		await this.hub.ready;
		const valid = await this.hub.checkedSettings(kind, settings);
		if (!valid.model && !valid.effort && !valid.permissionMode) { return 0; }
		const targets = [...this.hub.runtimes.values()].map(rt => rt.record).filter(record => record.kind === kind && !record.hidden && !record.reviewer);
		if (kind === SessionKind.Codex) {
			this.checkDepth(valid, targets);
			if (this.economy.enabled && this.economy.codex) {
				this.checkDepth(this.economy.codex, targets.map(record => ({ ...record, model: valid.model ?? record.model, effort: valid.effort ?? record.effort })));
			}
		}
		let count = 0;
		for (const record of targets) {
			if (record.hidden || record.reviewer || !this.hub.runtimes.has(record.id)) { continue; }
			if ((!valid.model || valid.model === record.model) && (!valid.effort || valid.effort === record.effort)
				&& (!valid.permissionMode || valid.permissionMode === record.permissionMode)) { continue; }
			await this.hub.updateSession(record.id, valid);
			count++;
		}
		this.hub.changed(true, true);
		return count;
	}
}
