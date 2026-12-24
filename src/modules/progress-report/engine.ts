// 일감의 지금까지 진행 상황을 보고받는다.

import { IReportRequestResult } from '../../core/sessionHub/common/sessionHub.js';
import { findFileMentions } from '../../core/sessionHub/common/reportFiles.js';
import { describeTaskCard, ITaskBoardCard, taskBoard } from '../../core/sessionHub/common/taskBoard.js';
import { progressQuestion } from '../../core/sessionHub/common/taskDuty.js';
import { QUICK_FORWARD_MARK } from '../../core/sessionHub/node/sessionHubAgentProcess.js';
import { IRuntime, REPORTS_AT_ONCE, oneLine } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class ProgressReportModule extends HubModule {
	/** 보고를 만드는 중이거나 줄 세운 일감 카드. 거듭 누른 요청을 막는다. */
	private readonly reportRequests = new Set<string>();
	/** 자리가 나기를 기다리는 보고. 먼저 요청한 것부터 만든다. */
	private readonly reportQueue: (() => Promise<void>)[] = [];
	private reportsRunning = 0;

	override busy(): string | undefined {
		return this.reportRequests.size ? '진행 보고를 만드는 중이라 끌 수 없습니다. 보고가 나온 뒤 다시 끄세요.' : undefined;
	}

	/**
	 * 일감의 지금까지 진행 상황을 보고받는다. 담당 세션의 대화 사본이 답하므로 하던 일은 멈추지 않는다.
	 * 여러 일감에 한꺼번에 요청해도 REPORTS_AT_ONCE 개씩만 만들고 나머지는 줄을 세운다.
	 */
	async requestReport(id: string): Promise<IReportRequestResult> {
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		this.hub.journal.syncFromDisk();
		const key = id.trim();
		const status = this.hub.journal.statusOf(key);
		if (status === 'review' || status === 'done') {
			throw new Error(`${key} 일감은 ${status === 'review' ? '일을 마치고 검토 중입니다' : '이미 완료되었습니다'}. 완료 보고를 확인하세요.`);
		}
		const card = key ? taskBoard(await this.hub.getTasks(), this.hub.snapshot().sessions).find(item => item.id === key || item.mainId === key) : undefined;
		if (!card && status === undefined) {
			throw new Error('보고받을 일감을 찾지 못했습니다.');
		}
		const runtime = card?.mainId ? this.hub.runtimes.get(card.mainId) : undefined;
		if (!card || !runtime) {
			throw new Error(`${key} 일감을 맡은 세션이 없습니다. 새 세션에 이 일감을 이어 하라고 맡기세요.`);
		}
		if (this.reportRequests.has(card.id)) {
			throw new Error('보고를 이미 만들고 있습니다. 잠시 뒤 보고에 나옵니다.');
		}
		const ahead = this.reportsRunning < REPORTS_AT_ONCE ? 0 : this.reportRequests.size;
		this.reportRequests.add(card.id);
		this.reportQueue.push(() => this.reportProgress(runtime, card)
			.catch(error => {
				this.hub.options.log(`진행 보고 실패: ${error}`);
				// 요청하면 보고가 꼭 하나 온다. 만들지 못했으면 그렇게 알려, 화면이 «요청함» 으로 남지 않게 한다.
				this.hub.addReport({ kind: 'progress', sessionId: runtime.record.id, sessionName: runtime.record.name, issueKey: card.issueKey, text: `보고를 만들지 못했습니다: ${(error as Error).message}` });
			})
			.finally(() => this.reportRequests.delete(card.id)));
		this.runReports();
		return { sessionId: runtime.record.id, sessionName: runtime.record.name, ahead };
	}

	/** 빈자리만큼 줄 선 보고를 만들기 시작한다. */
	private runReports(): void {
		while (this.reportsRunning < REPORTS_AT_ONCE && this.reportQueue.length) {
			this.reportsRunning++;
			void this.reportQueue.shift()!().finally(() => {
				this.reportsRunning--;
				this.runReports();
			});
		}
	}

	private async reportProgress(asked: IRuntime, card: ITaskBoardCard): Promise<void> {
		// 줄을 서고 답을 받는 데 길게는 몇 분이 걸린다. 지금 상태는 묻기 전과 받은 뒤에 다시 본다.
		// 일감이 있던 카드는 그 일감만 본다. 담당으로 찾으면 담당이 그사이 옮겨 간 다른 일감이 걸린다. 준비 중이던 카드만 담당으로 찾는다 (일감이 생겼을 수 있다).
		const look = async () => {
			const cards = taskBoard(await this.hub.getTasks(), this.hub.snapshot().sessions);
			const latest = cards.find(item => item.id === card.id) ?? (card.issueKey ? undefined : cards.find(item => item.mainId === asked.record.id));
			const issueKey = latest?.issueKey ?? card.issueKey;
			const status = issueKey && this.hub.journal.statusOf(issueKey);
			return { latest, issueKey, finished: status === 'review' || status === 'done', deleted: !!issueKey && this.hub.journal.isDeleted(issueKey) };
		};
		let runtime = asked;
		let answer = '';
		let failure = '';
		try {
			const { latest = card, issueKey, finished, deleted } = await look();
			if (deleted) {
				return;
			}
			// 줄을 서는 사이에 인계했으면 지금 담당에게 묻는다.
			const owner = latest.mainId ? this.hub.runtimes.get(latest.mainId) : undefined;
			runtime = owner ?? asked;
			if (!finished) {
				if (!owner) {
					throw new Error('지금 이 일감을 맡은 세션이 없습니다');
				}
				await this.hub.loadEntries(runtime);
				answer = (await this.hub.use('quick-answer')!.askCopy(runtime, progressQuestion(issueKey ? this.hub.taskLabel(issueKey) : `「${oneLine(latest.title, 80)}」`, describeTaskCard(latest)))).split(QUICK_FORWARD_MARK).join('').trim();
			}
		} catch (error) {
			failure = (error as Error).message;
		}
		// 그사이 일을 마쳤으면 옛 말을 완료 보고 위에 얹지 않는다.
		const { latest, issueKey, finished, deleted } = await look();
		if (deleted) {
			return;
		}
		const files = finished ? [] : await this.hub.withResultFiles(runtime, await this.hub.existingFiles(runtime, findFileMentions(answer)), 4, issueKey);
		const said = finished ? '답을 받는 사이에 일을 마쳤습니다. 완료 보고를 확인하세요.' : answer || `담당 세션의 말을 받지 못해 앙상블이 아는 상태만 보고합니다: ${failure || '빈 답'}`;
		const text = [said, ...(latest ? ['', '지금 상태', describeTaskCard(latest)] : [])].join('\n');
		this.hub.addReport({ kind: 'progress', sessionId: runtime.record.id, sessionName: runtime.record.name, issueKey, ...this.hub.textReport(text, files) });
	}
}
