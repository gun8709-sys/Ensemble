import { open, stat } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { isAutoReadablePath } from '../common/markdownPaths.js';
import { looksSecret } from '../common/reportFiles.js';
import type { IToolEntry } from '../common/sessionHub.js';

export type FolderVote = { folder: string; weight: number };

// 명령 전체에서 경로를 긁으면 실행 파일, 참고 자료, 출력 경로까지 작업 대상으로 오인한다.
export function folderVote(cwd: string, { name, input }: Pick<IToolEntry, 'name' | 'input'>, raw?: unknown): FolderVote | undefined {
	if (!input && !raw) { return; }
	let command = '', file = '', weight = 1;
	if (name === '명령') { command = input ?? ''; }
	else if (name === '파일 변경') { file = (input ?? '').split('\n')[0].replace(/^\S+\s+/, ''); weight = 4; }
	else if (['Read', 'Write', 'Edit', 'MultiEdit', 'Bash', 'PowerShell'].includes(name)) {
		try {
			const data = raw ?? JSON.parse(input ?? '');
			if (typeof data?.file_path === 'string') { file = data.file_path; weight = name === 'Read' ? 1 : 4; }
			else if (typeof data?.command === 'string') { command = data.command; }
		} catch { return; }
	}
	const match = command.replace(/''/g, "'").match(/(?:^|[-/]command\s+['"]?|[;&|\n]\s*)(?:cd|set-location|push-location|git\s+-C)\s+(?:(?:-literalpath|-path|\/d)\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|'"<>]+))/i);
	const path = file || match?.[1] || match?.[2] || match?.[3] ||
		command.match(/(?:-LiteralPath|-Path|Get-Content|Set-Content|Get-ChildItem|cat|rg)\s+['"]?([A-Za-z]:[\\/][^'";|\s]+)/i)?.[1];
	if (!path || /^(?:[\\/]{2}|[-~])|[$%`*?\r\n\0]/.test(path)) { return; }
	const full = resolve(cwd, path);
	if (!isAutoReadablePath(full, process.platform === 'win32') || looksSecret(full)) { return; }
	const dir = file || (!match && /\.\w+$/.test(full)) ? dirname(full) : full;
	// 시작 폴더 아래의 프로젝트 또는 이웃 프로젝트를 한 표로 모은다.
	for (const base of [cwd, dirname(cwd)]) {
		const part = relative(base, dir).split(sep)[0];
		if (base === cwd && /^(src|source|content|config|scripts|test|tests|resources|public|assets|docs)$/i.test(part)) { return { folder: cwd, weight }; }
		if (!part) { return { folder: dir, weight }; }
		if (part !== '..' && !part.includes(':') && !part.startsWith('.')) {
			return { folder: resolve(base, part), weight };
		}
	}
	return { folder: dir, weight };
}

export async function validFolder(vote: FolderVote): Promise<boolean> {
	return (await stat(vote.folder).catch(() => undefined))?.isDirectory() === true;
}

export function mainFolder(votes: FolderVote[], vote: FolderVote): string {
	votes.unshift(vote);
	if (votes.length > 14) { votes.pop(); }
	const scores = new Map<string, number>();
	for (const { folder, weight } of votes) {
		scores.set(folder, (scores.get(folder) ?? 0) + weight);
	}
	return [...scores].sort((a, b) => b[1] - a[1])[0][0];
}

// 이전 버전의 세션은 대화 전체를 메모리에 올리지 않고 마지막 256KB만 읽는다.
export async function recentFolder(history: string, cwd: string): Promise<string | undefined> {
	const file = await open(history, 'r').catch(() => undefined);
	if (!file) { return; }
	try {
		const { size } = await file.stat();
		const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
		const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
		const votes: FolderVote[] = [];
		for (const line of buffer.toString('utf8', 0, bytesRead).split('\n').reverse()) {
			try {
				const entry = JSON.parse(line).entry;
				if (entry?.type !== 'tool' || entry.status !== 'done') { continue; }
				const vote = folderVote(cwd, entry);
				if (vote) { votes.push(vote); }
				if (votes.length === 14) { break; }
			} catch { /* 잘린 줄은 건너뛴다. */ }
		}
		const latest = votes.shift();
		if (latest) {
			const folder = mainFolder(votes, latest);
			if (await validFolder({ folder, weight: 1 })) { return folder; }
		}
	} finally {
		await file.close();
	}
}
