import * as fs from 'fs';
import { join } from 'path';
import { claudeConfigDir } from './providerStatus.js';

// 세션의 작업 폴더를 옮길 때 대화를 이어 가게 한다.
// Claude Code 는 대화를 작업 폴더별 폴더(~/.claude/projects/<폴더 이름의 글자·숫자 말고는 '-'>/<대화 ID>.jsonl)에 두고,
// --resume 은 지금 작업 폴더의 것만 찾는다. 그래서 옮길 폴더 쪽에 대화 파일을 복사해 둔다 (원본은 그대로 둔다).
// Codex 는 대화 기록을 날짜별로 한곳에 두어 폴더를 옮겨도 그대로 이어 간다.

/** 작업 폴더의 Claude 대화 폴더 이름 (Claude Code 와 같은 규칙: 200자가 넘으면 잘라 내고 경로의 해시를 붙인다). */
export function claudeProjectName(cwd: string): string {
	const name = cwd.replace(/[^a-zA-Z0-9]/g, '-');
	if (name.length <= 200) {
		return name;
	}
	let hash = 0;
	for (let i = 0; i < cwd.length; i++) {
		hash = (hash << 5) - hash + cwd.charCodeAt(i) | 0;
	}
	return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

/** Claude Code 는 작업 폴더의 접합점을 푼 진짜 경로로 폴더 이름을 정한다 (자료 폴더를 옮긴 뒤의 옛 경로가 접합점이다). */
function realFolder(path: string): string {
	try {
		return fs.realpathSync(path);
	} catch {
		return path;
	}
}

/**
 * 자료 폴더를 옮기면 세션 전용 폴더의 진짜 경로가 달라져 Claude 의 자동 메모리(projects/<이름>/memory)가 비어 보인다.
 * 예전 이름의 메모리를 새 이름 쪽에 한 번 복사한다. 원본은 그대로 두고, 새 이름 쪽에 이미 쓴 메모리는 건드리지 않는다.
 */
export function carryClaudeMemory(from: string, to: string, log: (message: string) => void, configDir = claudeConfigDir()): void {
	const projects = join(configDir, 'projects');
	const old = `${claudeProjectName(from)}-`;
	const next = `${claudeProjectName(realFolder(to))}-`;
	let names: string[] = [];
	try {
		names = old === next ? [] : fs.readdirSync(projects).filter(name => name.startsWith(old));
	} catch { /* Claude 를 쓴 적이 없다 */ }
	for (const name of names) {
		const source = join(projects, name, 'memory');
		const target = join(projects, next + name.slice(old.length), 'memory');
		try {
			// 빈 폴더는 메모리를 쓰기 전에 Claude 가 만들어 둔 것이다.
			if (!fs.existsSync(source) || !fs.readdirSync(source).length || fs.existsSync(target) && fs.readdirSync(target).length) {
				continue;
			}
			// 복사하다 꺼져도 반쪽이 남지 않게 다른 이름으로 다 복사한 뒤 바꾼다.
			const half = `${target}.carry`;
			fs.rmSync(half, { recursive: true, force: true });
			fs.cpSync(source, half, { recursive: true });
			if (fs.existsSync(target)) {
				fs.rmdirSync(target);
			}
			fs.renameSync(half, target);
		} catch (error) {
			log(`Claude 메모리를 옮긴 폴더 쪽에 복사하지 못했습니다. ${name} ${error}`);
		}
	}
}

/**
 * Claude 대화(sessionId)를 새 작업 폴더에서 --resume 할 수 있게 그 폴더 쪽에 복사한다.
 * 이미 있으면 그대로 둔다. 원본을 찾지 못했거나 복사하지 못하면 false (새 대화로 시작해야 한다).
 */
export async function carryClaudeConversation(sessionId: string, toCwd: string, configDir = claudeConfigDir()): Promise<boolean> {
	if (!/^[\w-]+$/.test(sessionId)) {
		return false;
	}
	const projects = join(configDir, 'projects');
	const folder = join(projects, claudeProjectName(realFolder(toCwd)));
	const target = join(folder, `${sessionId}.jsonl`);
	if (fs.existsSync(target)) {
		return true;
	}
	let names: string[];
	try {
		names = await fs.promises.readdir(projects);
	} catch {
		return false;
	}
	// 폴더를 옮기며 복사해 둔 대화가 여럿이면 이어 쓰던 것(가장 나중에 쓴 것)을 옮긴다.
	const found = names.map(name => ({ name, at: fs.statSync(join(projects, name, `${sessionId}.jsonl`), { throwIfNoEntry: false })?.mtimeMs }))
		.filter((item): item is { name: string; at: number } => item.at !== undefined).sort((a, b) => b.at - a.at)[0];
	if (found) {
		try {
			await fs.promises.mkdir(folder, { recursive: true });
			await fs.promises.copyFile(join(projects, found.name, `${sessionId}.jsonl`), target, fs.constants.COPYFILE_EXCL);
			// 대화 옆 폴더(도구 결과·하위 에이전트 기록)도 있으면 함께 둔다. 못 해도 이어 가기에는 지장 없다.
			const extra = join(projects, found.name, sessionId);
			if (fs.existsSync(extra)) {
				await fs.promises.cp(extra, join(folder, sessionId), { recursive: true, force: false }).catch(() => undefined);
			}
			return true;
		} catch {
			return fs.existsSync(target);
		}
	}
	return false;
}
