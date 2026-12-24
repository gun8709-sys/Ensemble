// 세션이 진행 상황을 알리는 방식과 말투를 정한다.

import { IContextOptimization } from '../../core/sessionHub/common/sessionHub.js';
import { IStoredState } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type StyleService = IHubServices['style'];

export class StyleModule extends HubModule implements StyleService {
	contextOptimization: IContextOptimization = { dots: true, concise: false };

	override restore({ contextOptimization: stored }: Partial<IStoredState>): void {
		this.contextOptimization = { dots: stored?.dots !== false, concise: stored?.concise === true };
	}
	override store(): Partial<IStoredState> { return { contextOptimization: this.contextOptimization }; }
	override snapshot() { return { contextOptimization: this.contextOptimization }; }

	/** 기본 설정은 보존하고 실제 프로세스에 전달하는 값만 바꾼다. */
	async setContextOptimization(value: Partial<IContextOptimization>): Promise<void> {
		await this.hub.ready;
		if (!value || !Object.keys(value).length || Object.entries(value).some(([key, item]) => (key !== 'dots' && key !== 'concise') || typeof item !== 'boolean')) {
			throw new Error('컨텍스트 최적화 설정이 올바르지 않습니다.');
		}
		const next = { ...this.contextOptimization, ...value };
		if (next.dots === this.contextOptimization.dots && next.concise === this.contextOptimization.concise) { return; }
		this.contextOptimization = next;
		this.hub.refreshAgents();
		this.hub.changed(true, true);
	}
}
