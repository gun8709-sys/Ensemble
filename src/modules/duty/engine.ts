// 끝나지 않은 일감을 챙긴다: 남은 단계를 이어서 하라고 부르고, 다 한 일감은 검토로 옮긴다.

import { MAX_NUDGES, MAX_TOTAL_NUDGES, MAX_WAITS, nudgeText, stuckText, waitingFor } from '../../core/sessionHub/common/taskDuty.js';
import { isLocalTaskKey, stepProgress } from '../../core/sessionHub/common/taskFlow.js';
import { IRuntime, IStoredState, excerpt, oneLine } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type DutyService = IHubServices['duty'];

export class DutyModule extends HubModule implements DutyService {
	/** 이때 뒤에 받은 지시부터 남은 단계를 이어서 하라고 부른다. 업데이트하자마자 예전에 세워 둔 일감들을 한꺼번에 깨우지 않는다. */
	dutySince = Date.now();

	override restore({ dutySince }: Partial<IStoredState>): void {
		if (typeof dutySince === 'number') { this.dutySince = dutySince; }
	}
	override store(): Partial<IStoredState> { return { dutySince: this.off ? undefined : this.dutySince }; }
	/** 껐다 켜면 켠 뒤에 받은 지시부터 챙긴다 (때를 지워 다시 켤 때 새로 잡는다). 꺼 둔 동안 세워 둔 일감들을 한꺼번에 깨우지 않는다. */
	override stop(): void { this.off = true; }
	private off = false;

	override tick(): void {
		this.finishIdleTasks().catch(error => this.hub.options.log(`쉬는 세션의 일감 끝내기 실패: ${error}`));
		this.pushUnfinishedTasks().catch(error => this.hub.options.log(`멈춘 일감 이어 하기 실패: ${error}`));
	}

	/**
	 * 보고를 마치고 오래 쉬는 세션의 일감(AI-번호)을 검토로 보낸다. 단계를 알리지 않은 세션은 보고 때 끝낼 근거가 없어서,
	 * 일은 끝났는데 일감이 계속 "진행 중"으로 멈춰 보였다. 알린 단계가 남아 있으면(도우미·리뷰를 기다리는 중 등) 끝내지 않는다.
	 * 사용자가 완료로 옮겨야 다음 지시를 받는다. 검토로 보낸 일감 키를 돌려준다.
	 */
	async finishIdleTasks(now = Date.now()): Promise<string[]> {
		const idleMs = this.hub.options.taskIdleFinishMs ?? 30 * 60_000;
		if (!idleMs) {
			return [];
		}
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		const runtimes = [...this.hub.runtimes.values()];
		const finished: string[] = [];
		const ready = (runtime: IRuntime): boolean => {
			const record = runtime.record;
			const issueKey = record.issueKey;
			if (!issueKey || !isLocalTaskKey(issueKey) || record.helperOf || record.hidden || record.openTurn || record.limitStop || record.turnFailed) {
				return false;
			}
			if (this.hub.journal.statusOf(issueKey) !== 'doing' || finished.includes(issueKey) || record.work?.reportOk !== true || this.hub.helpersWorking(record.id)) {
				return false;
			}
			const quietSince = this.teamIdleSince(runtime);
			if (quietSince === undefined || now - quietSince < idleMs) {
				return false;
			}
			// 이번 지시 뒤에 다른 세션에 보내고 아직 답을 받지 못했다 (리뷰 등을 기다리는 중). 오래(문턱의 4배) 답이 없으면 기다림을 접는다
			if (this.hub.awaitsPeer(runtime) && now - record.awaitingPeerAt! < idleMs * 4) {
				return false;
			}
			const progress = stepProgress(this.hub.openSteps(runtime));
			return progress === undefined || progress >= 100;
		};
		for (const runtime of runtimes) {
			if (!ready(runtime)) {
				continue;
			}
			const issueKey = runtime.record.issueKey!;
			const totals = await this.hub.taskTotals(issueKey);
			// 총합을 세는 사이에 새 지시·활동이 왔을 수 있으니 기록 직전에 다시 본다
			if (!ready(runtime) || runtime.record.issueKey !== issueKey) {
				continue;
			}
			finished.push(issueKey);
			const minutes = Math.round(idleMs / 60_000);
			await this.hub.journal.append({ ...this.hub.taskEventBase(runtime, issueKey), kind: 'status', summary: `보고를 마치고 ${minutes}분 동안 다음 지시가 없어 검토로 옮김`, status: 'review', progress: 100, actor: 'system', ...totals });
		}
		if (finished.length) {
			this.hub.changed();
		}
		return finished;
	}

	/**
	 * 이 일감에서 함께 일하는 세션(같은 일감의 세션과 도우미)이 모두 쉬기 시작한 때. 아직 일하거나 답을 기다리는 세션이 있으면 undefined.
	 * 이 일감이 요청한 리뷰를 아직 보고 있어도 쉬는 것이 아니다.
	 * 함께 일한 세션이 방금 보고했으면 아직 쉬는 게 아니므로 가장 최근 활동으로 잰다.
	 */
	private teamIdleSince(runtime: IRuntime): number | undefined {
		const { id, issueKey } = runtime.record;
		const members = [...this.hub.runtimes.values()].filter(other => other === runtime || other.record.issueKey === issueKey || other.record.helperOf === id);
		return (issueKey && this.hub.reviewPending(issueKey)) || members.some(member => member.state === 'busy' || member.pendingQuestions.size > 0 || member.pendingPermissions.size > 0 || member.queued.length > 0)
			? undefined : Math.max(...members.map(member => member.record.lastActivityAt ?? Date.now()));
	}

	/**
	 * 알린 단계가 남은 채 쉬는 담당 세션을 이어서 하라고 부른다 (규칙: common/taskDuty). 부른 일감 키를 돌려준다.
	 * 사용자가 멈춘 세션, 한도·오류로 멈춘 세션, 질문의 답이나 도우미·다른 세션을 기다리는 세션은 부르지 않는다.
	 * 거듭 불러도 나아가지 않으면 문제로 알리고, 관리창의 "멈춘 일 깨우기" 대상으로 둔다.
	 */
	async pushUnfinishedTasks(now = Date.now()): Promise<string[]> {
		const nudgeMs = this.hub.options.taskNudgeMs ?? 10 * 60_000;
		if (!nudgeMs) {
			return [];
		}
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		const pushed: string[] = [];
		for (const runtime of [...this.hub.runtimes.values()]) {
			const record = runtime.record;
			const key = record.issueKey;
			const steps = this.hub.openSteps(runtime);
			const progress = stepProgress(steps);
			if (!key || !steps || progress === undefined || progress >= 100 || pushed.includes(key) || (record.work?.instructionAt ?? 0) < this.dutySince || record.pausedByUser || this.hub.isHelper(runtime) || record.reviewer || record.hidden
				|| record.openTurn || record.limitStop || record.turnFailed || record.work?.reportOk !== true || this.hub.journal.statusOf(key) !== 'doing' || this.hub.awaitsHelpers(runtime) || !this.hub.isCurrentOwner(runtime)) {
				continue;
			}
			const idleSince = this.teamIdleSince(runtime);
			// 답을 기다리는 다른 세션이 오래(2시간) 말이 없으면 기다림을 접고 다시 물어보게 한다.
			if (idleSince === undefined || (this.hub.awaitsPeer(runtime) && now - record.awaitingPeerAt! < nudgeMs * 12)) {
				continue;
			}
			const last = record.nudge?.key === key ? record.nudge : undefined;
			const done = steps.filter(step => step.status === 'done').length;
			const advanced = !!last && done > last.best;
			// 기다리는 중이라고 답했으면 한 시간 뒤에 다시 본다.
			if ((last?.told && !advanced) || now - Math.max(idleSince, last?.at ?? 0) < (last?.waiting ? nudgeMs * 6 : nudgeMs)) {
				continue;
			}
			if (last && ((!advanced && last.count >= MAX_NUDGES) || last.total >= MAX_TOTAL_NUDGES)) {
				record.nudge = { ...last, told: true };
				record.turnFailed = true;
				const report = this.hub.addReport({ kind: 'failed', sessionId: record.id, sessionName: record.name, ...this.hub.textReport(stuckText(steps, record.work?.report && oneLine(record.work.report, 300), last.total >= MAX_TOTAL_NUDGES ? last.total : last.count), []) });
				// 마지막 보고도 이 문제로 바꾼다. '기록만' 한 중간 글이 남아 있으면 휴대폰은 계속 일하는 중으로 보고 아무것도 알리지 않는다.
				this.hub.setWork(runtime, { report: excerpt(report.text, 600), reportAt: report.ts, reportOk: false, reportId: report.id, reportQuiet: undefined });
				this.hub.changed(true, true);
				continue;
			}
			record.nudge = {
				key, best: Math.max(done, last?.best ?? 0), count: advanced ? 1 : (last?.count ?? 0) + 1, total: (last?.total ?? 0) + 1,
				waits: advanced ? 0 : last?.waits ?? 0, at: now,
			};
			pushed.push(key);
			await this.hub.notice(runtime, 'info', '남은 단계가 있어 이어서 하라고 불렀습니다.');
			await this.hub.recordTask(runtime, '', issueKey => [{ ...this.hub.taskEventBase(runtime, issueKey), kind: 'message', summary: '남은 단계를 이어서 하라고 부름', actor: 'system' }], false);
			await this.hub.deliver(runtime, nudgeText(this.hub.taskLabel(key), steps), [], { feedbackKey: this.hub.journal.fixingFeedback(key, record.id) ? key : undefined })
				.catch(error => this.hub.notice(runtime, 'error', (error as Error).message));
		}
		return pushed;
	}

	/** 부름에 «기다림» 이라고 답했으면 한동안 부르지 않는다. 기다리는 동안 부른 것은 나아가지 않은 횟수로 세지 않는다. */
	noteWaiting(runtime: IRuntime, text: string): void {
		const nudge = runtime.record.nudge;
		const waiting = nudge && waitingFor(text);
		if (nudge && waiting && nudge.waits < MAX_WAITS) {
			runtime.record.nudge = { ...nudge, count: nudge.count - 1, waits: nudge.waits + 1, waiting };
		}
	}
}
