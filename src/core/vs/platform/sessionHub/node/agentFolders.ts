/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { join } from '../../../base/common/path.js';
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

/**
 * Claude 대화(sessionId)를 새 작업 폴더에서 --resume 할 수 있게 그 폴더 쪽에 복사한다.
 * 이미 있으면 그대로 둔다. 원본을 찾지 못했거나 복사하지 못하면 false (새 대화로 시작해야 한다).
 */
export async function carryClaudeConversation(sessionId: string, toCwd: string, configDir = claudeConfigDir()): Promise<boolean> {
	if (!/^[\w-]+$/.test(sessionId)) {
		return false;
	}
	const projects = join(configDir, 'projects');
	const target = join(projects, claudeProjectName(toCwd), `${sessionId}.jsonl`);
	if (fs.existsSync(target)) {
		return true;
	}
	let names: string[];
	try {
		names = await fs.promises.readdir(projects);
	} catch {
		return false;
	}
	for (const name of names) {
		const source = join(projects, name, `${sessionId}.jsonl`);
		if (fs.existsSync(source)) {
			try {
				await fs.promises.mkdir(join(projects, claudeProjectName(toCwd)), { recursive: true });
				await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
				// 대화 옆 폴더(도구 결과·하위 에이전트 기록)도 있으면 함께 둔다. 못 해도 이어 가기에는 지장 없다.
				const extra = join(projects, name, sessionId);
				if (fs.existsSync(extra)) {
					await fs.promises.cp(extra, join(projects, claudeProjectName(toCwd), sessionId), { recursive: true, force: false }).catch(() => undefined);
				}
				return true;
			} catch {
				return fs.existsSync(target);
			}
		}
	}
	return false;
}
