// 꺼짐에 견디는 쓰기: 반쯤 쓴 마지막 줄 뒤에 덧붙여도 새 줄이 함께 버려지지 않는다.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, test } from 'node:test';
import { compiled, removeDir, repoRoot } from './helpers.mjs';

const { appendFileDurable } = await import(compiled('sessionHub/node/durableFiles.js'));

const parsed = text => text.split('\n').flatMap(line => {
	try {
		return line.trim() ? [JSON.parse(line)] : [];
	} catch {
		return [];
	}
});

describe('꺼짐에 견디는 쓰기', () => {

	test('appendFileDurable: 마지막 줄이 반쯤 쓰였으면 줄을 바꾼 뒤 덧붙이고, 붙인 줄바꿈도 바이트 수에 센다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-durable-'));
		try {
			const path = join(dir, 'a.jsonl');
			assert.equal(appendFileDurable(path, '{"n":1}\n'), 8, '빈 파일에는 그대로');
			assert.equal(appendFileDurable(path, '{"n":2}\n'), 8, '줄바꿈으로 끝나면 그대로');
			await writeFile(path, '{"n":1}\n{"n":2}\n{"n":3', { flag: 'w' });
			assert.equal(appendFileDurable(path, '{"n":4}\n'), 9, '반쯤 쓴 줄 뒤에는 줄바꿈 1바이트를 더 쓴다');
			const text = await readFile(path, 'utf8');
			assert.deepEqual(parsed(text).map(item => item.n), [1, 2, 4], '깨진 줄만 버려지고 새 줄은 남는다');
			// 전기가 나가 끝이 NUL 로 채워진 경우도 같다.
			await writeFile(path, '{"n":5}\n\0\0\0', { flag: 'w' });
			appendFileDurable(path, '{"n":6}\n');
			assert.deepEqual(parsed(await readFile(path, 'utf8')).map(item => item.n), [5, 6]);
		} finally {
			await removeDir(dir);
		}
	});

	test('task-event.mjs: 반쯤 쓴 줄 뒤에 남긴 사건도 읽힌다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-durable-'));
		try {
			await writeFile(join(dir, 'events.jsonl'), '{"issueKey":"AI-1","kind":"note","summary":"앞"}\n{"issueKey":"AI-1","ki');
			await promisify(execFile)(process.execPath, [join(repoRoot, 'scripts', 'task-event.mjs'), '--issue', 'AI-1', '--kind', 'note', '--summary', '뒤'], {
				env: { ...process.env, ENSEMBLE_TASK_DIR: dir, ENSEMBLE_SESSION_ID: '', ENSEMBLE_ISSUE_KEY: '' },
			});
			assert.deepEqual(parsed(await readFile(join(dir, 'events.jsonl'), 'utf8')).map(item => item.summary), ['앞', '뒤']);
		} finally {
			await removeDir(dir);
		}
	});
});
