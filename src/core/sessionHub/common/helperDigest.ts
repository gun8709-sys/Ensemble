import type { ITaskEvent, SessionEntry } from './sessionHub.js';
import { commandParts, isCheckCommand } from './shellCommand.js';

// 도우미가 끝나며 맡긴 세션에 함께 넘기는 기록. 도우미는 결과를 넘기면 지워지므로, 마지막 글에 빠뜨렸을 수 있는
// 고친 파일·돌린 시험·올린 변경을 대화 기록에서 뽑아 붙인다. 그 도우미가 받은 다른 도우미의 기록도 함께 본다.

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_FILES = 40;
const MAX_CHECKS = 15;

/** 도구 하나가 바꾼 파일 (Claude 의 편집 도구, Codex 의 파일 변경). */
function changedFiles(entry: Extract<SessionEntry, { type: 'tool' }>): { path: string; deleted: boolean }[] {
	if (entry.name === '파일 변경') {
		return (entry.input ?? '').split('\n').map(line => ({ path: line.replace(/^\S+\s+/, '').trim(), deleted: /^(?:delete|remove)/i.test(line) })).filter(({ path }) => path);
	}
	if (!EDIT_TOOLS.has(entry.name)) {
		return [];
	}
	// 입력은 잘려 있을 수 있어 JSON 으로 읽지 않고 앞쪽의 경로만 찾는다.
	const raw = /"(?:file_path|notebook_path)"\s*:\s*(?<path>"(?:\\.|[^"\\])*")/.exec(entry.input ?? '')?.groups?.path;
	try {
		return raw ? [{ path: JSON.parse(raw) as string, deleted: false }] : [];
	} catch {
		return [];
	}
}

function command(entry: Extract<SessionEntry, { type: 'tool' }>): string | undefined {
	if (entry.name === '명령') {
		return entry.input;
	}
	const raw = /"command"\s*:\s*(?<command>"(?:\\.|[^"\\])*")/.exec(entry.input ?? '')?.groups?.command;
	try {
		return raw ? JSON.parse(raw) as string : undefined;
	} catch {
		return undefined;
	}
}

const SECRET_NAME = '[\\w-]*(?:token|secret|passw(?:or)?d|pwd|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\\w-]*';
const SECRET_VALUE = `(?:"[^"]*"|'[^']*'|[^\\s'"&;|]+)`;
const SECRET_SET = new RegExp(`(?<head>${SECRET_NAME}["']?\\s*[=:]\\s*)${SECRET_VALUE}`, 'gi');
const SECRET_FLAG = new RegExp(`(?<head>(?:^|\\s)--?${SECRET_NAME}\\s+)(?!-)${SECRET_VALUE}`, 'gi');

/** 명령과 제목에 섞인 비밀값을 가린다. 결과는 다른 회사의 AI 로도 갈 수 있다. */
export function maskSecrets(text: string): string {
	return text
		.replace(/(?<head>[a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, '$<head>***@')
		.replace(/(?<head>\b(?:Bearer|Basic)\s+)[^\s'"]+/gi, '$<head>***')
		.replace(SECRET_SET, '$<head>***')
		.replace(SECRET_FLAG, '$<head>***')
		.replace(/(?<head>\s(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']+/g, '$<head>***')
		.replace(/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-|sk-|AKIA|AIza)[\w-]{8,}/g, '***');
}

function oneLine(text: string, max: number): string {
	// 아주 긴 명령을 통째로 가리면 오래 멈춘다. 싣는 앞부분보다 넉넉히만 본다.
	const flat = maskSecrets(text.slice(0, 4000).replace(/\s+/g, ' ').trim());
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 도우미의 대화 기록과 일감 사건에서 뽑은 기록. 뽑을 것이 없으면 빈 글. */
export function helperDigest(sessionId: string, history: readonly SessionEntry[], events: readonly ITaskEvent[]): string {
	const files = new Map<string, { path: string; deleted: boolean }>();
	/** 같은 명령은 마지막 결과만 남긴다. */
	const checks = new Map<string, boolean>();
	const members = new Set([sessionId]);
	for (const entry of history) {
		const member = /^helper:(?<id>[^:]+):/.exec(entry.id)?.groups!.id;
		if (member) {
			members.add(member);
		}
		if (entry.type !== 'tool') {
			continue;
		}
		if (entry.status !== 'error') {
			for (const file of changedFiles(entry)) {
				files.set(file.path.toLowerCase(), file);
			}
		}
		for (const part of commandParts(command(entry) ?? '')) {
			if (isCheckCommand(part)) {
				const key = oneLine(part.text, 160);
				checks.delete(key);
				checks.set(key, entry.status !== 'error');
			}
		}
	}
	const changes = events.filter(event => members.has(event.sessionId ?? '') && (event.kind === 'commit' || event.kind === 'push'));
	const paths = [...files.values()];
	const lines = [
		...(paths.length ? [`편집 도구로 고치거나 만든 파일 ${paths.length}개 (명령으로 쓴 파일은 빠질 수 있음):`, ...paths.slice(0, MAX_FILES).map(({ path, deleted }) => `- ${path}${deleted ? ' (지움)' : ''}`), ...(paths.length > MAX_FILES ? [`- 그 밖에 ${paths.length - MAX_FILES}개`] : [])] : []),
		...(checks.size ? ['돌린 시험·검사 (명령의 끝난 상태일 뿐이니 결과는 위 글로 확인):', ...[...checks].slice(-MAX_CHECKS).map(([text, ok]) => `- ${ok ? '오류 없이 끝남' : '오류로 끝남'}: ${text}`), ...(checks.size > MAX_CHECKS ? [`- 그 앞에 돌린 ${checks.size - MAX_CHECKS}가지는 줄임`] : [])] : []),
		...(changes.length ? ['올린 변경:', ...changes.map(event => `- ${[event.cl, oneLine(event.summary, 120)].filter(Boolean).join(' ')}`)] : []),
	];
	return lines.length ? ['[앙상블이 모은 도우미의 기록]', ...lines].join('\n') : '';
}
