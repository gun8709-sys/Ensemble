// 일감을 완료까지 하라고 하거나 빨리 진행하라고 시킨다.

import { ITask, SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { IRuntime, FINISH_REQUEST_REPEAT_MS, oneLine } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type TaskPushService = IHubServices['task-push'];

export class TaskPushModule extends HubModule implements TaskPushService {
	private readonly claudeHandoffs = new Set<string>();
	/** 일감마다 마지막으로 «빨리 진행» 을 보낸 때. 거듭 누른 요청을 막는다. */
	private readonly hurryRequests = new Map<string, number>();

	/** 일감이 끝났으니 다시 누를 수 있게 한다. */
	forgetHurry(issueKey: string): void { this.hurryRequests.delete(issueKey); }

	/**
	 * 멈춘 일감을 완료까지 하라고 시킨다 (일감 화면의 «완료까지 하기»).
	 * 받는 세션: 지금 이 일감을 든 세션 (도우미보다 맡은 세션, 그중 최근에 일한 세션). 든 세션이 없으면 이 일감에서 마지막으로 일한 세션을 일감으로 되돌린다.
	 * 그 세션이 다른 일감을 하는 중이거나 리뷰어면 맡기지 않고 까닭을 알린다.
	 */
	async finishTask(issueKey: string, toClaude = false): Promise<{ sessionId: string; sessionName: string }> {
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		// 에이전트가 기록 스크립트로 방금 완료로 남긴 것을 감시 알림보다 먼저 읽는다 (끝난 일감에 요청을 보내 다시 여는 것을 막는다)
		this.hub.journal.syncFromDisk();
		const key = issueKey.trim();
		const status = key ? this.hub.journal.statusOf(key) : undefined;
		if (status === undefined) {
			throw new Error(`${key || '그'} 일감을 찾지 못했습니다.`);
		}
		this.hub.assertAvailable(key);
		if (status === 'done') {
			throw new Error(`${key} 일감은 이미 완료되었습니다.`);
		}
		const task = (await this.hub.getTasks()).find(item => item.issueKey === key);
		if (toClaude && this.claudeHandoffs.has(key)) {
			throw new Error(`${key} 일감을 클로드에 이미 인계 중입니다.`);
		}
		const runtime = this.taskWorker(key, task, toClaude);
		// 같은 세션에 같은 일감의 완료 요청을 거듭 보내지 않는다 (알림을 못 보고 다시 누른 때). 그 세션이 하는 중이면 끝나기를 기다린다
		const sent = runtime.finishRequest;
		if ((!toClaude || runtime.record.kind === SessionKind.Claude) && sent?.key === key && (runtime.state === 'busy' || Date.now() - sent.at < FINISH_REQUEST_REPEAT_MS)) {
			throw new Error(`"${runtime.record.name}" 세션에 ${key} 완료 요청을 이미 보냈습니다. 그 세션이 끝내고 보고하기를 기다리세요.`);
		}
		if (runtime.pendingQuestions.size && runtime.state !== 'busy' && runtime.queued.some(item => item.text.startsWith(`[${key} 완료 요청]`))) {
			throw new Error(`${key} 완료 요청이 이미 줄 서 있습니다. "${runtime.record.name}" 세션의 질문에 답하면 넘깁니다.`);
		}
		const title = task?.title ? ` 「${oneLine(task.title, 80)}」` : '';
		const progress = task?.progress !== undefined ? ` 지금 ${task.progress}% 에서 멈춰 있습니다.` : '';
		const text = [
			`[${key} 완료 요청] 사용자가 일감 ${key}${title} 을(를) 완료까지 끝내 달라고 했습니다.${progress}`,
			'- 남은 일(리뷰 받기·지적 반영·시험·커밋·패치·배포 등)을 마저 하세요. 다른 세션의 답이나 리뷰를 기다리던 중이면 그 세션에 다시 물어 이어 가세요.',
			'- 사용자의 결정이 필요하면 질문으로 묻고, 막혀서 끝낼 수 없으면 무엇이 막혔는지 보고하세요.',
			'- 다 끝나면 한 일을 보고하고, 이 일감을 검토(--status review)로 기록하세요.',
		].join('\n');
		if (toClaude && runtime.record.kind !== SessionKind.Claude) {
			if (runtime.state === 'busy') {
				throw new Error(`"${runtime.record.name}" 세션이 작업 중입니다. 현재 차례를 마친 뒤 인계하세요.`);
			}
			if (runtime.record.issueKey !== key) {
				throw new Error(`"${runtime.record.name}" 세션이 이 일감을 떠났습니다. 일감을 연결한 뒤 인계하세요.`);
			}
			this.claudeHandoffs.add(key);
			try {
				const next = await this.hub.createOwned({ kind: SessionKind.Claude, cwd: runtime.record.cwd, handoffFrom: runtime.record.id }, { rememberFolder: false, handoffInstruction: text });
				next.finishRequest = { key, at: Date.now() };
				this.hub.addReport({ kind: 'instruction', text: `${key} 클로드에게 완료 요청${title}`, targets: [next.record.name] });
				return { sessionId: next.record.id, sessionName: next.record.name };
			} finally {
				this.claudeHandoffs.delete(key);
			}
		}
		// 열린 질문의 답으로 보지 않게 관리창 지시로 보낸다. 일감을 떠난 세션은 이 일감과 그때의 대화로 되돌린다
		await this.hub.submit(runtime, text, [], { broadcast: true, adopt: runtime.record.issueKey !== key });
		runtime.finishRequest = { key, at: Date.now() };
		this.hub.addReport({ kind: 'instruction', text: `${key} 완료까지 하기${title}`, targets: [runtime.record.name] });
		return { sessionId: runtime.record.id, sessionName: runtime.record.name };
	}

	/**
	 * 일감의 남은 일을 맡을 세션을 고른다 («완료까지 하기»·«빨리 진행»).
	 * 든 세션 가운데 최근에 일한 세션, 없으면 이 일감에서 마지막으로 일한 세션. 맡길 수 없으면 까닭을 알린다.
	 */
	private taskWorker(key: string, task: ITask | undefined, preferClaude = false): IRuntime {
		// 숨긴 세션은 사용자가 볼 수 없는 곳에서 일하게 되므로 고르지 않는다 (맡기기·이어 하기와 같다)
		const holders = [...this.hub.runtimes.values()].filter(runtime => runtime.record.issueKey === key);
		let runtime = holders
			.filter(candidate => !candidate.record.hidden && !this.hub.isHelper(candidate) && !candidate.record.reviewer)
			.sort((a, b) =>
				// 피드백을 고치는 중이면 그 피드백을 받은 세션만 지시를 받을 수 있다
				Number(this.hub.journal.fixingFeedback(key, b.record.id)) - Number(this.hub.journal.fixingFeedback(key, a.record.id)) ||
				(preferClaude ? Number(b.record.kind === SessionKind.Claude) - Number(a.record.kind === SessionKind.Claude) : 0) ||
				(b.record.lastActivityAt ?? 0) - (a.record.lastActivityAt ?? 0))[0];
		if (!runtime) {
			const known = (task?.sessionIds ?? []).filter(id => this.hub.runtimes.has(id) && !this.hub.isHelper(this.hub.runtime(id)));
			const visible = [...known].reverse().map(id => this.hub.runtime(id)).filter(item => !item.record.hidden);
			const lastId = visible.find(item => !item.record.reviewer)?.record.id;
			if (!lastId && (visible.length || holders.some(item => !item.record.hidden && item.record.reviewer))) {
				throw new Error('리뷰어에게 남은 작업을 맡길 수 없습니다. 일반 세션에 일감을 연결하세요.');
			}
			if (!lastId) {
				throw new Error(holders.length || known.length
					? `${key} 일감을 하던 세션이 숨겨져 있습니다. 관리창에서 다시 보이게 한 뒤 누르세요.`
					: `${key} 일감을 하던 세션이 남아 있지 않습니다. 새 세션에 이 일감을 이어 하라고 맡기세요.`);
			}
			runtime = this.hub.runtime(lastId);
			const refusal = this.hub.reviewerRefusal(runtime);
			if (refusal) {
				throw new Error(refusal);
			}
			const other = runtime.record.issueKey;
			if (runtime.state === 'busy' || (other && this.hub.journal.statusOf(other) !== 'done')) {
				throw new Error(`이 일감을 하던 "${runtime.record.name}" 세션이 지금 다른 일${other ? `(${other})` : ''}을 하고 있어 맡기지 않았습니다. 그 일이 끝난 뒤 다시 누르세요.`);
			}
		}
		return runtime;
	}

	/** 진행 중인 일감을 더 빨리 하라고 그 일감을 맡은 세션에 시킨다. 검토·완료 일감은 거절한다. */
	async hurryTask(issueKey: string): Promise<{ sessionId: string; sessionName: string }> {
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		this.hub.journal.syncFromDisk();
		const key = issueKey.trim();
		const status = key ? this.hub.journal.statusOf(key) : undefined;
		if (status === undefined) {
			throw new Error(`${key || '그'} 일감을 찾지 못했습니다.`);
		}
		if (status === 'review' || status === 'done') {
			throw new Error(`${key} 일감은 ${status === 'review' ? '검토 중이라' : '이미 완료되어'} 빨리 진행을 요청할 수 없습니다.`);
		}
		const task = (await this.hub.getTasks()).find(item => item.issueKey === key);
		const runtime = this.taskWorker(key, task);
		for (const item of this.hub.runtimes.values()) {
			this.hub.dropStaleHurries(item);
			// 오류·한도로 멈춘 세션의 줄은 저절로 넘어가지 않는다. 남은 요청을 빼고 아래에서 새로 보내 하던 대화를 잇는다 (두 번 넘기지 않게).
			const stuck = item.state === 'busy' ? [] : item.queued.filter(queued => queued.hurryKey === key);
			for (const queued of stuck) {
				item.queued.splice(item.queued.indexOf(queued), 1);
			}
			if (stuck.length) {
				this.hurryRequests.delete(key);
				this.hub.changed(true, true);
			}
		}
		if ([...this.hub.runtimes.values()].some(item => item.queued.some(queued => queued.hurryKey === key))) {
			throw new Error(`${key} 빨리 진행 요청이 이미 줄 서 있습니다. 지금 차례가 끝나면 전달됩니다.`);
		}
		if (Date.now() - (this.hurryRequests.get(key) ?? 0) < FINISH_REQUEST_REPEAT_MS) {
			throw new Error(`${key} 빨리 진행을 방금 요청했습니다.`);
		}
		this.hurryRequests.set(key, Date.now());
		const title = task?.title ? ` 「${oneLine(task.title, 80)}」` : '';
		const text = `[${key} 빨리 진행] 일감 ${key}${title} 의 남은 일을 더 빨리 진행해 주세요.${this.splitHint()}`;
		try {
			// 하던 지시와 단계(진행률)는 그대로 둔다. 일감을 떠난 세션은 이 일감과 그때의 대화로 되돌리고 새 지시로 본다.
			const nudge = runtime.record.issueKey === key;
			await this.hub.submit(runtime, text, [], { chat: true, broadcast: true, adopt: !nudge, nudge, hurryKey: key });
		} catch (error) {
			this.hurryRequests.delete(key);
			throw error;
		}
		this.hub.addReport({ kind: 'instruction', text: `${key} 빨리 진행${title}`, targets: [runtime.record.name] });
		return { sessionId: runtime.record.id, sessionName: runtime.record.name };
	}

	/** 도우미 기능이 꺼져 있으면 도우미를 쓰라고 하지 않는다. */
	private splitHint(): string {
		return this.hub.use('helpers') ? ' 나눠서 할 수 있는 일은 session-chat 의 request_helpers 도구로 도우미 세션을 받아 나눠 맡기고, 결과를 모아 보고하세요.' : '';
	}

	async hurry(sessionId: string): Promise<void> {
		await this.hub.ready;
		const runtime = this.hub.runtime(sessionId);
		const text = `더 빨리 진행해 주세요.${this.splitHint()}`;
		await this.hub.loadEntries(runtime);
		await this.hub.addEntry(runtime, { id: this.hub.newEntryId(), ts: Date.now(), type: 'user', text, broadcast: true });
		await this.hub.deliver(runtime, text, []);
		this.hub.changed();
	}
}
