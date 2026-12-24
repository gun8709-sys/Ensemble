// 대화가 기준보다 커지면 앞 대화를 요약한다.

import { SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { IRuntime } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type AutoCompactService = IHubServices['auto-compact'];

export class AutoCompactModule extends HubModule implements AutoCompactService {
	/**
	 * 고른 자동 압축 기준(record.autoCompact)을 컨텍스트가 넘었으면 앙상블이 /compact 를 보낸다.
	 * Claude CLI 는 기준을 받아도 상황(직전 요약 크기·실행 방식)에 따라 압축을 미뤄, 세션이 창 끝까지 커지는 일이 잦았다.
	 * 차례가 끝났을 때만 부른다 (일하는 중에 넘긴 것은 compactPending 으로 적어 두었다가 여기서 보낸다). 보냈으면 true.
	 */
	async maybeAutoCompact(runtime: IRuntime): Promise<boolean> {
		const record = runtime.record;
		const limit = record.autoCompact;
		const tokens = record.usage?.contextTokens;
		if (record.kind !== SessionKind.Claude || !limit || tokens === undefined || !runtime.process?.alive || record.hidden) {
			return false;
		}
		const now = Date.now();
		// 보낸 압축이 아직 끝나지 않았다 (30분이 지나도 끝 소식이 없으면 다시 보낼 수 있게 푼다)
		if (runtime.compactSentAt !== undefined && now - runtime.compactSentAt < 30 * 60_000) {
			return false;
		}
		runtime.compactSentAt = undefined;
		// CLI 가 방금 스스로 요약했다. 지금 숫자는 요약 전 크기라 다음 잰 크기를 기다린다
		if (runtime.compactAwaitPost) {
			runtime.compactPending = false;
			return false;
		}
		if (!runtime.compactPending && tokens < limit) {
			return false;
		}
		runtime.compactPending = false;
		// 요약 자체가 커서 금방 다시 넘었으면, 요약 뒤 크기에서 기준의 절반만큼 더 자란 뒤에야 다시 압축한다 (압축만 되풀이하지 않게)
		if (runtime.compactPostTokens !== undefined && tokens < runtime.compactPostTokens + limit / 2) {
			return false;
		}
		if (runtime.pendingPermissions.size > 0 || runtime.pendingQuestions.size > 0) {
			return false;
		}
		runtime.compactSentAt = now;
		runtime.compacting = true;
		try {
			await this.hub.deliver(runtime, '/compact', []);
		} catch (error) {
			// 보내지 못했으면 다음 진짜 차례를 압축 차례로 잘못 보지 않게 되돌린다
			runtime.compacting = false;
			runtime.compactSentAt = undefined;
			throw error;
		}
		await this.hub.notice(runtime, 'info', `대화가 ${Math.round(tokens / 1000)}k 토큰으로 자동 압축 기준(${Math.round(limit / 1000)}k)을 넘어 앞 대화를 요약합니다.`);
		this.hub.changed();
		return true;
	}
}
