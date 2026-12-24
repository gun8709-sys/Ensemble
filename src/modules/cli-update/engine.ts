// Claude·Codex CLI 를 자동으로 올린다.

import { IStoredState } from '../../core/sessionHub/node/hubShared.js';
import type { SessionHubCore } from '../../core/sessionHub/node/sessionHubService.js';
import { SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { CliUpdater } from '../../core/sessionHub/node/cliUpdater.js';
import { ICliUpdatePolicy } from '../../core/sessionHub/common/cliUpdate.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type CliUpdateService = IHubServices['cli-update'];

export class CliUpdateModule extends HubModule implements CliUpdateService {
	private cliUpdateTimer: ReturnType<typeof setInterval> | undefined;
	private cliUpdateFirst: ReturnType<typeof setTimeout> | undefined;
	/** Claude·Codex CLI 자동 업데이트 (조건: common/cliUpdate). */
	private readonly cliUpdater: CliUpdater;

	constructor(hub: SessionHubCore) {
		super(hub);
		this.cliUpdater = new CliUpdater({
			log: hub.options.log,
			// 그 AI 로 일하는 세션(줄 선 메시지가 있는 세션 포함)이 있으면 올리지 않는다. 질문의 답을 기다리느라 선 줄은 언제 풀릴지 모르니 세지 않는다.
			busy: kind => [...hub.runtimes.values()].some(runtime => runtime.record.kind === kind && (runtime.state === 'busy' || (runtime.queued.length > 0 && !runtime.pendingQuestions.size))),
			changed: () => hub.changed(),
			auto: !!hub.options.cliUpdateCheckMs,
			// 새 CLI 의 모델 목록과 버전 안내를 바로 새로 받는다.
			updated: kind => {
				void (kind === SessionKind.Codex ? hub.codexModels : hub.claudeModels).ensure(true).then(() => hub.changed(false), () => undefined);
			},
		});
	}

	override restore(stored: Partial<IStoredState>): void { this.cliUpdater.restore(stored.cliUpdates); }
	override store(): Partial<IStoredState> { return { cliUpdates: this.cliUpdater.toStored() }; }
	override snapshot() { return { cliUpdates: this.cliUpdater.states() }; }

	override start(): void {
		const every = this.hub.options.cliUpdateCheckMs;
		if (every) {
			// 켠 직후에는 세션을 깨우느라 바쁘니 조금 뒤부터 본다. 시계는 프로세스를 붙들지 않는다.
			this.cliUpdateFirst = setTimeout(() => this.cliUpdater.tick(), 2 * 60_000);
			this.cliUpdateFirst.unref?.();
			this.cliUpdateTimer = setInterval(() => this.cliUpdater.tick(), every);
			this.cliUpdateTimer.unref?.();
		}
	}

	override busy(): string | undefined {
		// 확인만 하는 중이어도 이어서 바꾼다. 그사이 떼면 바꾸는 중인 CLI 를 새 세션이 띄우고, 결과도 남지 않는다.
		return this.cliUpdater.states().some(state => state.running) ? 'CLI 새 버전을 확인하거나 바꾸는 중이라 끌 수 없습니다. 끝난 뒤 다시 끄세요.' : undefined;
	}

	override dispose(): void {
		clearTimeout(this.cliUpdateFirst);
		clearInterval(this.cliUpdateTimer);
	}

	isReplacing(kind: SessionKind): boolean { return this.cliUpdater.isReplacing(kind); }
	whenIdle(kind: SessionKind): Promise<void> { return this.cliUpdater.whenIdle(kind); }

	async setCliUpdatePolicy(kind: SessionKind, policy: ICliUpdatePolicy): Promise<void> {
		await this.hub.ready;
		this.cliUpdater.setPolicy(kind, policy);
	}

	async updateCliNow(kind: SessionKind): Promise<void> {
		await this.hub.ready;
		await this.cliUpdater.updateNow(kind);
	}
}
