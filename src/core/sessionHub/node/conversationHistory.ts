import { createReadStream } from 'fs';
import type { SessionEntry } from '../common/sessionHub.js';
import { entryText, hasWords } from '../common/conversationSearch.js';

/** 검색하는 항목 종류. 기록의 대부분인 도구 출력은 해석하지 않고 건너뛴다. */
const TALK = new Set<string>(['user', 'assistant', 'question'] satisfies SessionEntry['type'][]);

/**
 * 대화 기록 파일(한 줄에 { op, entry } 하나)에서 낱말이 모두 든 글을 찾는다. 기록이 없으면 빈 목록.
 * 파일이 수십 MB 일 수 있어 조금씩 읽고, 낱말이 든 줄만 해석한다. 여러 번 고쳐 쓴 항목은 마지막 글로 본다.
 */
export async function searchHistory(path: string, words: readonly string[]): Promise<SessionEntry[]> {
	// 기록에는 따옴표와 역슬래시가 JSON 글자로 적혀 있다.
	const marks = words.map(word => JSON.stringify(word).slice(1, -1));
	const found = new Map<string, SessionEntry>();
	const read = (line: string) => {
		const type = /"type":"(\w+)"/.exec(line.slice(0, 400))?.[1];
		if (type && !TALK.has(type)) {
			return;
		}
		const lower = line.toLowerCase();
		// 낱말이 없는 줄도 앞서 찾은 글을 고쳐 쓴 것일 수 있다.
		if (!marks.every(mark => lower.includes(mark)) && !(found.size && line.startsWith('{"op":"update"'))) {
			return;
		}
		let entry: SessionEntry | undefined;
		try {
			entry = (JSON.parse(line) as { entry?: SessionEntry }).entry;
		} catch {
			// 깨진 줄은 건너뛴다.
		}
		if (typeof entry?.id !== 'string') {
			return;
		}
		if (hasWords(entryText(entry) ?? '', words)) {
			found.set(entry.id, entry);
		} else {
			found.delete(entry.id);
		}
	};
	let rest = '';
	try {
		for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
			const lines = (rest + chunk).split('\n');
			rest = lines.pop()!;
			lines.forEach(read);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	}
	read(rest);
	return [...found.values()];
}
