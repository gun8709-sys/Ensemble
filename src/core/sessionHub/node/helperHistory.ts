import { createReadStream, promises as fs } from 'fs';
import { createInterface } from 'readline';
import { join } from 'path';
import { createHash } from 'crypto';
import type { SessionEntry } from '../common/sessionHub.js';

const sessionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/** 앙상블이 지은 세션 ID 인가. 이 이름으로 폴더를 지우기 전에 본다 (저장 파일이 망가져 '' 나 '..' 이면 상위 폴더가 지워진다). */
export function isSessionId(id: string): boolean {
	return sessionId.test(id);
}

async function* entries(path: string, mergedOnly = false) {
	const stream = createReadStream(path, { encoding: 'utf8' });
	try {
		for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
			if (!line.trim() || (mergedOnly && !line.includes('"id":"helper:'))) continue;
			const { entry } = JSON.parse(line) as { entry: SessionEntry };
			if (typeof entry?.id !== 'string') throw new Error('대화 형식 오류');
			yield entry;
		}
	} finally {
		stream.destroy();
	}
}

// 갱신 행이 여러 번 기록되므로 본 세션에 합친 최종 내용과 비교한다.
function digest(entry: SessionEntry, id: string) {
	return createHash('sha256').update(JSON.stringify({ ...entry, id })).digest('hex');
}

/** ids 가운데 부모의 대화에 원본과 똑같이 합쳐진 도우미. */
async function mergedIn(dir: string, parent: string, ids: ReadonlySet<string>): Promise<string[]> {
	const verified: string[] = [];
	const merged = new Map<string, string>();
	try {
		for await (const entry of entries(join(dir, parent + '.jsonl'), true)) {
			const [, id] = entry.id.split(':');
			if (ids.has(id)) merged.set(entry.id, digest(entry, entry.id));
		}
	} catch { return verified; }
	for (const id of ids) {
		const prefix = 'helper:' + id + ':';
		if (!merged.has(prefix + 'begin') || !merged.has(prefix + 'end')) continue;
		const original = new Map<string, string>();
		try {
			for await (const entry of entries(join(dir, id + '.jsonl'))) {
				const key = prefix + 'entry:' + entry.id;
				original.set(key, digest(entry, key));
			}
		} catch { continue; }
		if (original.size && [...original].every(([key, hash]) => merged.get(key) === hash)) verified.push(id);
	}
	return verified;
}

/** 결과를 넘긴 도우미 하나의 대화 원본을 지운다. 부모의 대화에 똑같이 합쳐진 것을 확인했을 때만 지우고 true. */
export async function removeMergedHelper(dir: string, parent: string, id: string): Promise<boolean> {
	if (!sessionId.test(id) || !sessionId.test(parent) || !(await mergedIn(dir, parent, new Set([id]))).length) return false;
	return fs.unlink(join(dir, id + '.jsonl')).then(() => true, () => false);
}

/** 별도 목록 없이 이전 버전의 도우미도 찾는다. 원본과 합본이 일치하는 대화 파일만 정리한다. */
export async function cleanupHelperHistory(dir: string, active: (id: string) => boolean, remove: boolean, preview: Set<string>) {
	const groups = new Map<string, Set<string>>();
	const path = (id: string) => join(dir, id + '.jsonl');
	const files = await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	for (const file of files) {
		const id = file.name.slice(0, -6);
		if (!file.isFile() || !file.name.endsWith('.jsonl') || !sessionId.test(id) || active(id)) continue;
		try {
			for await (const entry of entries(path(id))) {
				if (entry.type !== 'user') continue;
				const parent = entry.from?.id;
				if (parent && parent !== id && sessionId.test(parent) && entry.text.startsWith('[도우미 작업]')) {
					const group = groups.get(parent) ?? new Set<string>();
					group.add(id);
					groups.set(parent, group);
				}
				break;
			}
		} catch { /* 읽지 못한 원본은 남긴다. */ }
	}

	const verified: string[] = [];
	for (const [parent, ids] of groups) verified.push(...await mergedIn(dir, parent, ids));
	let removed = 0;
	if (remove === false) {
		for (const id of verified) preview.add(id);
	}
	if (remove === true) {
		for (const id of verified) {
			if (active(id)) continue;
			try {
				await fs.unlink(path(id));
				removed++;
			} catch { /* 삭제하지 못한 수는 결과에 남긴다. */ }
		}
	}
	return { count: verified.length, removed };
}
