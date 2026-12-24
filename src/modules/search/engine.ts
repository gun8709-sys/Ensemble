// 대화 내용에서 찾는다.

import { IConversationHit, IConversationScope, IConversationSearch } from '../../core/sessionHub/common/sessionHub.js';
import { entryOrigin, entryText, excerptAround, searchWords } from '../../core/sessionHub/common/conversationSearch.js';
import { searchHistory } from '../../core/sessionHub/node/conversationHistory.js';
import { REPORT_BODY_CHARS, MAX_SEARCH_HITS } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class SearchModule extends HubModule {
	async searchConversations(query: string, scope: IConversationScope): Promise<IConversationSearch> {
		await this.hub.ready;
		const words = searchWords(query);
		if (!words.length) {
			return { hits: [], total: 0 };
		}
		const { issueKey } = scope;
		const spans = issueKey ? await this.hub.journal.getTalkSpans(issueKey) : new Map([[this.hub.runtime(scope.sessionId ?? '').record.id, [{ from: -Infinity, to: Infinity }]]]);
		const open = (id: string) => { const runtime = this.hub.runtimes.get(id); return !!runtime && !runtime.record.hidden; };
		const nameOf = (id: string) => {
			const record = this.hub.runtimes.get(id)?.record;
			return (record && (!issueKey || record.issueKey === issueKey) ? record.name : this.hub.journal.sessionNameOf(id, issueKey) ?? record?.name) ?? '닫힌 세션';
		};
		const found = new Map<string, IConversationHit>();
		// 합쳐진 도우미 대화는 본 세션과 도우미의 기록에 똑같이 남아 있다. 열 수 있는 세션부터 보고, 같은 글은 한 번만 싣는다.
		const ids = [...spans.keys()].filter(id => /^[\w-]+$/.test(id)).sort((a, b) => Number(open(b)) - Number(open(a)));
		for (const sessionId of ids) {
			const path = this.hub.historyPath(sessionId);
			this.hub.appender.flush(path);
			const entries = await searchHistory(path, words).catch(error => {
				this.hub.options.log(`대화 기록 검색 실패 (${sessionId}): ${error}`);
				return [];
			});
			for (const entry of entries) {
				const origin = entryOrigin(sessionId, entry.id);
				const key = `${origin.sessionId} ${origin.entryId}`;
				// 줄 세웠던 지시는 넘긴 때로 가른다. 보낸 때는 앞 일감을 하던 중이다.
				const at = entry.type === 'user' ? entry.readAt ?? entry.ts : entry.ts;
				// 합쳐진 글은 본 세션이 그새 다른 일감으로 옮겼어도 도우미가 맡은 일감의 것이다.
				const within = issueKey && origin.sessionId !== sessionId ? spans.has(origin.sessionId)
					: spans.get(sessionId)!.some(span => at > span.from && at <= span.to);
				if (!within || found.has(key)) {
					continue;
				}
				const text = entryText(entry) ?? '';
				const from = entry.type === 'user' ? entry.from?.name : undefined;
				found.set(key, {
					sessionId, entryId: entry.id, ts: entry.ts, name: nameOf(origin.sessionId), from,
					by: entry.type === 'assistant' ? 'agent' : entry.type === 'question' ? 'question' : from ? 'session' : 'user',
					excerpt: excerptAround(text, words), text: open(sessionId) ? undefined : text.slice(0, REPORT_BODY_CHARS),
				});
			}
		}
		const hits = [...found.values()].sort((a, b) => b.ts - a.ts);
		return { hits: hits.slice(0, MAX_SEARCH_HITS), total: hits.length };
	}
}
