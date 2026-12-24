// 세션을 리뷰어로 지정하고 버스 공지로 알린다.

import { IStoredSession, IStoredState, IRuntime } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type ReviewerService = IHubServices['reviewer'];

export class ReviewerModule extends HubModule implements ReviewerService {
	/** 이 앙상블이 버스에 건 리뷰어 공지 (세션 ID). 내렸다고 확인하면 뺀다. */
	private reviewerNotices = new Set<string>();

	override restore(stored: Partial<IStoredState>): void {
		this.reviewerNotices = new Set((Array.isArray(stored.reviewerNotices) ? stored.reviewerNotices : []).filter(id => typeof id === 'string'));
	}
	override store(): Partial<IStoredState> {
		return { reviewerNotices: this.reviewerNotices.size ? [...this.reviewerNotices] : undefined };
	}
	override busy(): string | undefined {
		const names = [...this.hub.runtimes.values()].filter(runtime => runtime.record.reviewer).map(runtime => `"${runtime.record.name}"`);
		return names.length ? `리뷰어로 지정한 세션이 있어 끌 수 없습니다. 먼저 지정을 푸세요: ${names.join(', ')}` : undefined;
	}
	/** 버스가 이미 붙어 있는 채로 켜면 붙을 때를 놓친다. 내리지 못한 공지를 지금 맞춘다. */
	override start(): void { if (this.hub.use('bus')?.connected) { this.syncReviewerNotices(); } }
	override busAttached(): void { this.syncReviewerNotices(); }
	override sessionDeleted({ record }: IRuntime): void {
		if (record.reviewer) {
			this.clearReviewerNotice(record.id, `리뷰어 "${record.name}" 세션(ID ${record.id})이 지워졌습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
		}
	}
	override instructions({ record: { reviewer } }: IRuntime): string[] {
		return reviewer ? [
			'', '이 세션은 사용자가 지정한 리뷰어입니다. 아래 역할을 이 세션의 일로 삼습니다.',
			`역할: ${reviewer.role}`,
			`리뷰를 받아야 하는 작업: ${reviewer.scope}`,
			'다른 세션들은 세션 버스 공지로 이 사실을 알고, 그 작업을 하면 session_send 로 이 세션에 리뷰를 요청합니다.',
			'요청이 오면 역할대로 검토하고 요청한 세션에 session_send 로 결과를 답하세요 (리뷰 결과는 짧게 쓰기의 예외). 지적을 고친 뒤 다시 요청이 오면 재검토합니다.',
			'리뷰를 도우미에게 나눠 맡길 때는 맡기는 글마다 요청한 세션의 ID 나 일감 번호를 적으세요. 그 일감 카드에 도우미가 나옵니다. 끝난 리뷰는 `판정: <통과·수정 필요 등>` 을 첫머리에 적어 요청한 세션에 답하세요. 그래야 그 일감이 끝날 수 있습니다.',
			'리뷰 말고 다른 일은 맡지 않습니다. 다른 세션이 리뷰 요청이 아닌 일(코드 고치기·조사·빌드·파일 정리 등)을 맡기거나 나눠 하자고 하면 그 일은 하지 말고, 리뷰어라 리뷰만 한다고 짧게 답하세요. 사용자가 이 대화에 직접 쓴 지시는 따릅니다.',
			'요청이 없을 때는 기다립니다. 이 세션은 늘 깨어 있고, 오래 쉬어도 정리되지 않습니다.',
		] : [];
	}

	// ---- 리뷰어 ----

	/**
	 * 리뷰어로 지정하거나(역할·대상 작업을 고치거나) 푼다.
	 * 지정한 세션은 늘 깨어 있고(keepAwake), 하는 일에 맞춰 이름이 바뀌지 않으며, 오래 쉬어도 정리되지 않고, 지시 배정(직접 골라 맡기기·일괄 지시 포함)·도우미 대상에서 빠진다.
	 * 역할은 그 세션의 시스템 지시에 고정되고(instructions), 지정·바뀜·해제는 그 세션에 메시지로 알린다.
	 * 다른 세션들은 세션 버스 공지 reviewer:<id> 로 안다 (지정·바뀜·해제 때 메시지, 새로 시작하는 세션은 session-chat MCP 의 시작 안내문).
	 */
	async setReviewer(runtime: IRuntime, options: { readonly role: string; readonly scope: string } | null): Promise<void> {
		const record = runtime.record;
		if (!options) {
			if (!record.reviewer) {
				return;
			}
			// 지정하기 전 설정으로 되돌린다 (늘 깨어 있기·하는 일에 맞춘 이름 바꾸기)
			const previous = record.reviewer;
			record.reviewer = undefined;
			record.keepAwake = previous.prevKeepAwake ?? false;
			record.nameLocked = previous.prevNameLocked;
			if (!record.keepAwake) {
				this.hub.scheduleIdle(runtime);
			}
			this.clearReviewerNotice(record.id, `"${record.name}" 세션(ID ${record.id})의 리뷰어 지정이 풀렸습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
			await this.hub.tellSession(runtime, '[리뷰어 해제] 사용자가 이 세션의 리뷰어 지정을 풀었습니다. 이제 보통 세션입니다. 이 안내에는 한 줄로만 답하세요.');
			return;
		}
		const role = options.role.trim().slice(0, 4000);
		const scope = options.scope.trim().slice(0, 2000);
		if (!role) {
			throw new Error('리뷰어가 할 일(역할)을 적어 주세요.');
		}
		if (!scope) {
			throw new Error('리뷰를 받아야 하는 작업을 적어 주세요.');
		}
		if (record.helperOf) {
			throw new Error('도우미 세션은 리뷰어로 지정할 수 없습니다. 보통 세션을 고르거나 새 세션을 만들어 지정하세요.');
		}
		const first = !record.reviewer;
		if (!first && record.reviewer!.role === role && record.reviewer!.scope === scope) {
			return;
		}
		record.reviewer = {
			role, scope, since: record.reviewer?.since ?? Date.now(),
			prevKeepAwake: first ? record.keepAwake : record.reviewer!.prevKeepAwake,
			prevNameLocked: first ? record.nameLocked : record.reviewer!.prevNameLocked,
		};
		// 하는 일에 맞춰 이름이 바뀌면 공지가 자꾸 바뀐다. 리뷰어 이름은 사용자가 바꿀 때만 바뀐다
		record.issueKey = undefined;
		record.nameLocked = true;
		if (!record.keepAwake) {
			record.keepAwake = true;
			this.hub.clearIdleTimer(runtime);
		}
		this.publishReviewerNotice(runtime);
		await this.hub.tellSession(runtime, [
			`[리뷰어 ${first ? '지정' : '역할 바뀜'}] 사용자가 이 세션을 리뷰어로 정했습니다.`,
			`역할: ${role}`,
			`리뷰를 받아야 하는 작업: ${scope}`,
			'세션 버스에 공지로 걸려 다른 세션들이 압니다. 그 작업을 한 세션은 끝났다고 보고하거나 커밋하기 전에 session_send 로 이 세션에 리뷰를 요청합니다.',
			'요청이 오면 역할대로 검토하고, 요청한 세션에 session_send 로 결과를 답하세요. 지적을 고친 뒤 다시 요청이 오면 재검토합니다.',
			'이 세션은 늘 깨어 있고 오래 쉬어도 정리되지 않으며, 관리창의 지시 배정·도우미 대상에서 빠집니다.',
			'리뷰 말고 다른 일은 맡지 않습니다. 다른 세션이 리뷰가 아닌 일을 맡기려 하면 하지 말고 리뷰어라 리뷰만 한다고 답하세요. 이 안내에는 한 줄로만 답하고 요청을 기다리세요.',
		].join('\n'));
	}

	/** 다른 세션들이 받는 리뷰어 공지. 같은 내용으로 다시 걸면 버스가 다시 보내지 않는다. */
	private reviewerNotice(record: IStoredSession): { title: string; text: string } | undefined {
		const reviewer = record.reviewer;
		if (!reviewer) {
			return undefined;
		}
		return {
			title: `리뷰어 — ${record.name}`,
			text: [
				`사용자가 "${record.name}" 세션(ID ${record.id})을 리뷰어로 정했습니다.`,
				`리뷰를 받아야 하는 작업: ${reviewer.scope}`,
				`이 작업을 했으면 끝났다고 보고하거나 커밋하기 전에 session_send 로 이 리뷰어(to="${record.id}")에게 리뷰를 요청하세요.`,
				'요청에는 ① 작업 폴더 절대 경로(git 이면 브랜치·기준 커밋, 아니면 고친 파일 목록) ② 바꾼 내용과 의도 한두 줄 ③ 특히 봐 줬으면 하는 부분을 적습니다.',
				'리뷰 결과는 같은 버스로 답장이 옵니다. 지적을 고친 뒤 다시 요청하면 재검토합니다.',
				'리뷰어에게는 리뷰 요청만 보냅니다. 코드 고치기·조사·빌드 같은 다른 일을 맡기거나 도우미로 쓰지 마세요.',
				`리뷰어의 역할: ${reviewer.role}`,
			].join('\n'),
		};
	}

	publishReviewerNotice(runtime: IRuntime): void {
		const record = runtime.record;
		const notice = this.reviewerNotice(record);
		if (!notice || record.hidden) {
			return;
		}
		// 건 공지는 내렸다고 확인할 때까지 기억한다 (버스가 끊긴 동안 리뷰어를 지워도 다시 붙을 때 내린다)
		if (!this.reviewerNotices.has(record.id)) {
			this.reviewerNotices.add(record.id);
			this.hub.changed(true);
		}
		const bus = this.hub.use('bus');
		if (!bus?.connected) {
			return; // 버스가 없으면 붙을 때 syncReviewerNotices 가 다시 건다
		}
		bus.request('notice', { noticeId: `reviewer:${record.id}`, title: notice.title, text: notice.text, from: record.id, exclude: [record.id] })
			.catch(error => this.hub.options.log(`리뷰어 공지 실패 (세션 버스가 옛 판이면 버스를 다시 시작하세요): ${error}`));
	}

	private clearReviewerNotice(sessionId: string, text?: string): void {
		const bus = this.hub.use('bus');
		if (!bus?.connected) {
			return; // reviewerNotices 에 남아 있어 다시 붙을 때 내린다
		}
		bus.request('noticeClear', { noticeId: `reviewer:${sessionId}`, text })
			.then(() => {
				if (this.reviewerNotices.delete(sessionId)) {
					this.hub.changed(true);
				}
			}, () => { /* 옛 데몬: 공지 기능 없음 */ });
	}

	/**
	 * 버스에 붙을 때: 이 앙상블의 리뷰어 공지를 다시 걸고(같은 내용이면 아무에게도 다시 가지 않는다),
	 * 이 앙상블이 걸었는데 지금은 리뷰어가 아닌(풀렸거나 지워졌거나 숨긴) 공지를 내린다. 다른 앱이 건 공지는 건드리지 않는다.
	 */
	private syncReviewerNotices(): void {
		for (const runtime of this.hub.runtimes.values()) {
			if (runtime.record.reviewer && !runtime.record.hidden) {
				this.publishReviewerNotice(runtime);
			}
		}
		for (const sessionId of [...this.reviewerNotices]) {
			const runtime = this.hub.runtimes.get(sessionId);
			if (!runtime?.record.reviewer || runtime.record.hidden) {
				const name = runtime?.record.name;
				this.clearReviewerNotice(sessionId, name ? `"${name}" 세션의 리뷰어 지정이 풀렸습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.` : `리뷰어 세션(ID ${sessionId})이 지워졌습니다. 이 리뷰어에게 리뷰를 요청하던 규칙은 더 따르지 않아도 됩니다.`);
			}
		}
	}
}
