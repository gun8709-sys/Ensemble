// 사용 한도·오류로 멈춘 일을 이어서 하게 한다.

import { IResumeStalledResult } from '../../core/sessionHub/common/sessionHub.js';
import { IRuntime, MAX_LIMIT_RESUMES } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class ResumeModule extends HubModule {
	override tick(): void {
		this.resumeAfterLimits().catch(error => this.hub.options.log(`한도 뒤 이어 하기 실패: ${error}`));
	}

	async resumeStalled(sessionIds?: readonly string[]): Promise<IResumeStalledResult> {
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		const resumed: string[] = [];
		const failed: { id: string; name: string; error: string }[] = [];
		for (const runtime of [...this.hub.runtimes.values()].filter(item => (!sessionIds || sessionIds.includes(item.record.id)) && this.hub.isStalled(item))) {
			if (!this.stillStalled(runtime)) { continue; }
			try {
				if (runtime.record.answered?.length && !runtime.pendingQuestions.size) {
					runtime.record.limitStop = undefined; // 받아 둔 답이 있다. 그 답으로 이어서 한다.
					await this.hub.deliverNextQueued(runtime);
				} else if (runtime.record.limitStop || this.hub.failedOpenTask(runtime)) {
					await this.continueStopped(runtime, 'manual');
				} else {
					await this.hub.deliverNextQueued(runtime); // 하던 일은 끝났고 줄 선 일만 남았다.
				}
				resumed.push(runtime.record.name);
			} catch (error) {
				failed.push({ id: runtime.record.id, name: runtime.record.name, error: (error as Error).message });
				await this.hub.notice(runtime, 'error', `멈춘 일을 이어 가지 못했습니다: ${(error as Error).message}`);
			}
		}
		if (resumed.length) {
			this.hub.addReport({ kind: 'system', text: `멈춘 일 ${resumed.length}개를 이어서 하라고 깨웠습니다: ${resumed.join(', ')}` });
		}
		this.hub.changed(true, true);
		return { resumed, failed };
	}

	/** 앞 세션을 깨우는 사이에 다른 누름이나 한도 풀림이 먼저 깨웠거나 지웠으면 건너뛴다. */
	private stillStalled(runtime: IRuntime): boolean {
		return this.hub.runtimes.get(runtime.record.id) === runtime && this.hub.isStalled(runtime);
	}

	/** 한도가 풀린 세션의 멈춘 일을 이어서 하게 한다. 1분마다 본다. */
	private async resumeAfterLimits(): Promise<void> {
		const now = Date.now();
		const due = [...this.hub.runtimes.values()].filter(runtime => runtime.record.limitStop && this.hub.isStalled(runtime) && now >= this.hub.limitResumeAt(runtime.record.limitStop));
		// 한도에 걸려 두었던 답을 넘긴다. 답이 그 일을 이어 가므로 따로 이어서 하라고 하지 않는다.
		for (const runtime of this.hub.runtimes.values()) {
			const { answered, limitStop } = runtime.record;
			if (answered?.length && limitStop && runtime.state !== 'busy' && now >= this.hub.limitResumeAt(limitStop)) { await this.hub.deliverNextQueued(runtime); }
		}
		const resumed: string[] = [];
		for (const runtime of due) {
			if (!this.stillStalled(runtime)) { continue; }
			const record = runtime.record;
			if ((record.limitResumes ?? 0) >= MAX_LIMIT_RESUMES) {
				record.limitStop = undefined;
				const helpers = this.hub.use('helpers');
				if (helpers && record.helperOf && !this.hub.helpersWorking(record.id)) {
					await helpers.completeHelper(runtime, '끝내지 못했습니다: 사용 한도 자동 재개 횟수를 모두 사용했습니다.');
					continue;
				}
				await this.hub.notice(runtime, 'warning', `한도가 풀린 뒤 ${MAX_LIMIT_RESUMES}번 이어서 했지만 또 한도에 걸려 더는 알아서 이어 가지 않습니다. 메시지를 보내거나 관리창의 "멈춘 일 깨우기" 로 이어서 하세요.`);
				this.hub.changed(true, true);
				continue;
			}
			try {
				await this.continueStopped(runtime, 'limit');
				resumed.push(record.name);
			} catch (error) {
				await this.hub.notice(runtime, 'error', `한도가 풀렸지만 멈춘 일을 이어 가지 못했습니다: ${(error as Error).message}`);
			}
		}
		if (resumed.length) {
			this.hub.addReport({ kind: 'system', text: `사용 한도가 풀려 멈춘 일 ${resumed.length}개를 이어서 합니다: ${resumed.join(', ')}` });
		}
	}

	/**
	 * 사용 한도·오류로 끝나지 못한 차례를 이어서 하게 한다. 대화는 같은 공급자 대화로 재개한다.
	 * limit: 한도가 풀려 앙상블이 알아서. manual: 사용자가 "멈춘 일 깨우기" 로.
	 */
	private async continueStopped(runtime: IRuntime, reason: 'limit' | 'manual'): Promise<void> {
		// 긴 기록을 읽거나 CLI 업데이트를 기다리는 사이에 또 눌러도 같은 글을 두 번 넘기지 않는다.
		runtime.resuming = true;
		try {
			await this.sendContinue(runtime, reason);
		} finally {
			runtime.resuming = undefined;
			this.hub.changed(true, true);
		}
	}

	private async sendContinue(runtime: IRuntime, reason: 'limit' | 'manual'): Promise<void> {
		const record = runtime.record;
		record.limitStop = undefined;
		if (reason === 'manual') { record.pausedByUser = undefined; }
		record.turnFailed = undefined;
		record.limitResumes = reason === 'limit' ? (record.limitResumes ?? 0) + 1 : undefined;
		record.nudge = undefined;
		const entries = await this.hub.loadEntries(runtime);
		// 공급자 대화가 생기기 전에 멈췄으면 에이전트가 지시를 모른다. 넘겼던 글을 함께 넘긴다.
		const lost = this.hub.lostInstruction(runtime, entries);
		const text = [
			reason === 'limit'
				? '[사용 한도 풀림] 사용 한도에 걸려 하던 작업이 중간에 멈췄는데, 이제 한도가 풀렸습니다.'
				: '[멈춘 일 이어 하기] 지난 차례가 사용 한도나 오류로 끝나지 못하고 멈췄습니다. 사용자가 이어서 하라고 깨웠습니다.',
			'대화 기록을 보고 멈춘 곳부터 이어서 끝내세요. 이미 끝낸 단계는 다시 하지 말고, 마지막에 실행하던 명령이 끝났는지 먼저 확인하세요.',
			...(lost ? ['', '받은 지시:', lost] : []),
		].join('\n');
		await this.hub.notice(runtime, 'info', reason === 'limit' ? '사용 한도가 풀려 멈춘 일을 이어서 합니다.' : '멈춘 일을 이어서 하라고 깨웠습니다.');
		void this.hub.recordTask(runtime, '', issueKey => [
			{ ...this.hub.taskEventBase(runtime, issueKey), kind: 'message', summary: reason === 'limit' ? '사용 한도가 풀려 멈춘 작업을 이어서 함' : '멈춘 작업을 이어서 하라고 깨움', actor: reason === 'limit' ? 'system' as const : 'user' as const },
		], false);
		this.hub.touch(runtime, '멈춘 일 이어 하기');
		await this.hub.deliver(runtime, text, [], { feedbackKey: this.hub.fixesFeedback(runtime) ? record.issueKey : undefined });
	}
}
