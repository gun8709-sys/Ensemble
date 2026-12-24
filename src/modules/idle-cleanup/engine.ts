// 오래 쉰 세션을 정리한다.

import { DEFAULT_IDLE_CLEANUP_MS, isStale } from '../../core/sessionHub/common/sessionDispatch.js';
import { IStoredState } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class IdleCleanupModule extends HubModule {
	private idleCleanupMs = DEFAULT_IDLE_CLEANUP_MS;
	private cleanupTimer: ReturnType<typeof setInterval> | undefined;

	override restore({ idleCleanupMs }: Partial<IStoredState>): void {
		if (typeof idleCleanupMs === 'number' && idleCleanupMs >= 0) {
			this.idleCleanupMs = idleCleanupMs;
		}
	}
	override store(): Partial<IStoredState> { return { idleCleanupMs: this.idleCleanupMs }; }
	override snapshot() { return { idleCleanupMs: this.idleCleanupMs }; }

	override start(): void {
		if (this.hub.options.cleanupCheckMs) {
			this.cleanupTimer = setInterval(() => {
				this.cleanupIdleSessions().catch(error => this.hub.options.log(`쉬는 세션 정리 실패: ${error}`));
			}, this.hub.options.cleanupCheckMs);
		}
	}
	override dispose(): void { clearInterval(this.cleanupTimer); }

	async setIdleCleanup(ms: number): Promise<void> {
		await this.hub.ready;
		this.idleCleanupMs = Number.isFinite(ms) && ms > 0 ? Math.max(60_000, Math.round(ms)) : 0;
		this.hub.changed();
		// 바꾼 기준은 바로 적용한다. 다음 주기까지 기다리지 않는다.
		if (this.idleCleanupMs) {
			this.cleanupIdleSessions().catch(error => this.hub.options.log(`쉬는 세션 정리 실패: ${error}`));
		}
	}

	/** 오래 쉰 세션을 정리한다. 대화 기록은 지우지 않는다. 정리한 세션 이름을 돌려준다. */
	async cleanupIdleSessions(now = Date.now()): Promise<string[]> {
		await this.hub.ready;
		const candidates = new Map(this.hub.dispatchCandidates().map(candidate => [candidate.id, candidate]));
		const stale = [...this.hub.runtimes.values()].filter(runtime => {
			const candidate = candidates.get(runtime.record.id);
			// 도우미가 아직 일하거나 사용자의 답을 기다리는 세션은 남긴다. 그 결과를 받을 세션이다.
			const helping = this.hub.helpersWorking(runtime.record.id);
			return candidate && !this.hub.activeTask(runtime) && !helping && !runtime.record.helperQueue?.length && isStale(candidate, now, this.idleCleanupMs);
		});
		const names: string[] = [];
		for (const runtime of stale) {
			if (this.hub.stayAwake(runtime) || runtime.state === 'busy') continue;
			names.push(runtime.record.name);
			await this.hub.deleteSession(runtime.record.id, false);
		}
		if (names.length) {
			this.hub.addReport({ kind: 'system', text: `오래 쉰 세션 ${names.length}개를 정리했습니다: ${names.join(', ')}. 대화 기록은 남겨 두었습니다.` });
		}
		return names;
	}
}
