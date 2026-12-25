// 하던 일을 멈추지 않고 대화의 사본에서 바로 답을 받는다.

import { SessionEntry, SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { isProgressDots } from '../../core/sessionHub/common/sessionWork.js';
import { QUICK_FORWARD_MARK, runQuickAnswer } from '../../core/sessionHub/node/sessionHubAgentProcess.js';
import { IRuntime, excerpt, oneLine } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type QuickAnswerService = IHubServices['quick-answer'];

export class QuickAnswerModule extends HubModule implements QuickAnswerService {
	async askNow(sessionId: string, text: string, entryId?: string): Promise<void> {
		await this.hub.ready;
		const runtime = this.hub.runtime(sessionId);
		this.hub.assertAvailable(runtime.record.issueKey);
		const record = runtime.record;
		const entries = await this.hub.loadEntries(runtime);
		const sent = entryId ? entries.find(candidate => candidate.id === entryId) : undefined;
		if (entryId) {
			if (sent?.type !== 'user' || !runtime.waiting.has(entryId)) {
				return; // 없는 메시지이거나 에이전트가 이미 읽고 답했다.
			}
			text = sent.text;
		}
		if (!text.trim()) {
			return;
		}
		if (runtime.state !== 'busy') {
			if (!sent) {
				// 쉬고 있으면 바로 답하므로 보통 메시지로 보낸다.
				await this.hub.submit(runtime, text, [], {});
			}
			return;
		}
		if (sent) {
			// 이미 보낸 메시지다. 하던 일이 읽으므로 다시 전하지 않고, 대화에서 "읽기 전" 표시만 지운다.
			runtime.waiting.delete(sent.id);
			this.hub.updateEntry(runtime, sent.id, entry => ({ ...entry, waiting: undefined } as SessionEntry), 'update');
		} else {
			await this.hub.addEntry(runtime, { id: this.hub.newEntryId(), ts: Date.now(), type: 'user', text, quick: true });
		}
		const answerId = this.hub.newEntryId();
		await this.hub.addEntry(runtime, { id: answerId, ts: Date.now(), type: 'assistant', text: '', streaming: true, quick: true }, false);
		const onDelta = (delta: string) => {
			const entry = runtime.entries?.find(candidate => candidate.id === answerId);
			if (entry?.type === 'assistant') {
				runtime.entries![runtime.entries!.indexOf(entry)] = { ...entry, text: entry.text + delta };
				this.hub.entrySignal.send({ sessionId: record.id, kind: 'delta', entryId: answerId, delta });
			}
		};
		let answer: string | undefined;
		let failure = '';
		try {
			answer = await this.askCopy(runtime, text, { alreadySent: !!sent, onDelta, onRetry: () => this.hub.updateEntry(runtime, answerId, entry => ({ ...entry, text: '' } as SessionEntry), false) });
		} catch (error) {
			failure = (error as Error).message;
		}
		const forwarded = !sent && answer !== undefined && answer.includes(QUICK_FORWARD_MARK);
		const shown = answer !== undefined ? answer.split(QUICK_FORWARD_MARK).join('').trim() : `즉시 답을 받지 못했습니다: ${failure}`;
		this.hub.updateEntry(runtime, answerId, entry => ({ ...entry, text: shown, streaming: false, forwarded: forwarded || undefined } as SessionEntry), 'add');
		this.hub.addReport({ kind: 'answer', sessionId: record.id, sessionName: record.name, text: excerpt(`${oneLine(text, 200)}\n→ ${shown}`) });
		if (forwarded) {
			// 지시가 들어 있으면 하던 일에도 전한다. 작업 중이면 다음 단계 사이에 끼어 들어가고, 이미 끝났으면 새 메시지로 받는다.
			const note = ['[작업 중 받은 메시지] 사용자가 작업 중에 보냈고, 앙상블이 이 대화의 사본으로 바로 답했습니다.', `사용자: ${text}`, `즉시 답: ${shown}`, '같은 답을 다시 하지 말고, 하던 일에 반영하세요.'].join('\n');
			if (runtime.state === 'busy' && record.kind !== SessionKind.Codex && runtime.process?.alive) {
				this.hub.handOver(runtime, runtime.process, note, []);
			} else if (runtime.state === 'busy') {
				runtime.queued.push({ text: note, attachments: [] });
				this.hub.changed(true, true);
			} else {
				await this.hub.deliver(runtime, note, []);
			}
		}
		this.hub.changed();
	}

	/**
	 * 하던 일을 멈추지 않고 이 대화의 사본에 묻는다. 사본으로 답하지 못하면(대화가 너무 길거나 사본을 못 만듦) 상황 요약으로 다시 묻는다.
	 */
	async askCopy(runtime: IRuntime, question: string, options: { readonly alreadySent?: boolean; readonly onDelta?: (delta: string) => void; readonly onRetry?: () => void } = {}): Promise<string> {
		const record = runtime.record;
		const run = this.hub.options.quickAnswer ?? runQuickAnswer;
		const request = {
			kind: record.kind, cwd: record.cwd, model: this.hub.agentChoice(record).model, providerSessionId: record.providerSessionId, concise: this.hub.use('style')?.contextOptimization.concise ?? false,
			context: this.quickContext(runtime), live: this.quickLive(runtime), question, alreadySent: options.alreadySent || undefined, idle: runtime.state !== 'busy' || undefined,
		};
		const onDelta = options.onDelta ?? (() => { /* 다 받은 글만 쓴다 */ });
		try {
			return await run(request, onDelta);
		} catch (error) {
			if (request.kind !== SessionKind.Claude || !request.providerSessionId) { throw error; }
			options.onRetry?.();
			return run({ ...request, providerSessionId: undefined }, onDelta);
		}
	}

	/** 즉시 답에 넘기는 지금 상태: 실행 중인 도구와 답을 기다리는 질문. */
	private quickLive(runtime: IRuntime): string {
		const lines: string[] = [];
		if (runtime.record.lastActivity) {
			lines.push(`- ${oneLine(runtime.record.lastActivity, 120)}`);
		}
		for (const entry of runtime.entries ?? []) {
			if (entry.type === 'tool' && entry.status === 'running') {
				lines.push(`- 실행 중인 도구: ${oneLine(entry.title, 200)}`);
			} else if (entry.type === 'question' && entry.answer === undefined) {
				lines.push(`- 사용자의 답을 기다리는 질문: ${oneLine(entry.title, 200)}`);
			}
		}
		return lines.join('\n');
	}

	/** 대화 사본을 쓸 수 없을 때 즉시 답에 넘기는 상황 요약: 받은 지시, 지금 하는 일, 최근 대화와 도구. */
	private quickContext(runtime: IRuntime): string {
		const record = runtime.record;
		const work = record.work;
		const lines = [`세션 이름: ${record.name}`, `작업 폴더: ${record.cwd}`];
		if (work?.instruction) {
			lines.push(`받은 지시: ${work.instruction}`);
		}
		if (work?.task) {
			lines.push(`지금 하는 일: ${work.task}`);
		}
		for (const step of work?.steps ?? []) {
			lines.push(`- [${step.status === 'done' ? '끝' : step.status === 'active' ? '하는 중' : '할 일'}] ${step.text}`);
		}
		lines.push('', '최근 대화와 작업 (오래된 것부터):');
		for (const entry of (runtime.entries ?? []).slice(-40)) {
			if (entry.type === 'user' && !entry.quick) {
				lines.push(`사용자: ${oneLine(entry.text, 300)}`);
			} else if (entry.type === 'assistant' && !entry.quick && entry.text.trim() && !isProgressDots(entry.text)) {
				lines.push(`에이전트: ${oneLine(entry.text, 400)}`);
			} else if (entry.type === 'tool') {
				lines.push(`도구${entry.status === 'running' ? '(실행 중)' : ''}: ${oneLine(entry.title, 200)}`);
			} else if (entry.type === 'question') {
				lines.push(`질문: ${oneLine(entry.title, 200)}${entry.answer !== undefined ? ` → 답: ${oneLine(entry.answer, 100)}` : ' (답 기다림)'}`);
			}
		}
		return lines.join('\n');
	}
}
