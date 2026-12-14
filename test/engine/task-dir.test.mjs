// 일감 기록 폴더: ENSEMBLE_TASK_DIR, 기본 폴더, 예전 이름(CodeOssTaskHistory) 폴더를 새 이름으로 옮기기.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsModule, { existsSync, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, mock, test } from 'node:test';
import { compiled, removeDir, repoRoot } from './helpers.mjs';

const journal = await import(compiled('sessionHub/node/taskJournal.js'));
const windows = process.platform === 'win32';
const CURRENT = windows ? 'EnsembleTasks' : 'ensemble-tasks';
const LEGACY = windows ? 'CodeOssTaskHistory' : 'code-oss-task-history';
const baseEnv = base => (windows ? { LOCALAPPDATA: base } : { XDG_STATE_HOME: base });

describe('일감 기록 폴더', () => {

	test('ENSEMBLE_TASK_DIR 를 주면 그 폴더, 아니면 새 이름 기본 폴더', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			assert.equal(journal.resolveTaskDir({ ENSEMBLE_TASK_DIR: ' C:\\x ' }), 'C:\\x');
			assert.equal(journal.resolveTaskDir(baseEnv(base)), join(base, CURRENT), '예전 폴더가 없으면 새 이름');
			assert.equal(existsSync(join(base, CURRENT)), false, '폴더는 쓸 때 만든다');
		} finally {
			await removeDir(base);
		}
	});

	test('예전 이름 폴더가 있으면 새 이름으로 옮기고, 예전 자리로 쓰는 기록도 새 폴더에 모인다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			const legacy = join(base, LEGACY);
			await mkdir(legacy);
			await writeFile(join(legacy, 'events.jsonl'), '{"id":"a"}\n');
			const logs = [];
			const dir = journal.resolveTaskDir(baseEnv(base), message => logs.push(message));
			assert.equal(dir, join(base, CURRENT));
			assert.equal(await readFile(join(dir, 'events.jsonl'), 'utf8'), '{"id":"a"}\n', '기록이 함께 옮겨진다');
			assert.equal(lstatSync(legacy).isSymbolicLink(), true, '예전 자리에는 새 폴더로 가는 연결');
			await writeFile(join(legacy, 'late.txt'), '늦은 기록');
			assert.equal(await readFile(join(dir, 'late.txt'), 'utf8'), '늦은 기록', '예전 경로로 써도 새 폴더에 들어간다');
			assert.ok(logs.some(line => line.includes('옮겼습니다')));
			// 다시 켜도 새 폴더를 그대로 쓴다.
			assert.equal(journal.resolveTaskDir(baseEnv(base)), dir);

			// task-event.mjs 도 같은 폴더에 남긴다 (ENSEMBLE_TASK_DIR 없이 기본 폴더).
			await promisify(execFile)(process.execPath, [join(repoRoot, 'scripts', 'task-event.mjs'), '--issue', 'AI-1', '--kind', 'note', '--summary', '폴더 시험'], {
				env: { ...process.env, ...baseEnv(base), ENSEMBLE_TASK_DIR: '', ENSEMBLE_SESSION_ID: '', ENSEMBLE_ISSUE_KEY: '' },
			});
			assert.match(await readFile(join(dir, 'events.jsonl'), 'utf8'), /폴더 시험/);
		} finally {
			await removeDir(base);
		}
	});

	test('옮긴 뒤 예전 자리 연결을 못 만들면 옮기기를 되돌려 기록이 갈라지지 않는다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		const symlink = mock.method(fsModule, 'symlinkSync', () => { throw new Error('연결 불가 시험'); });
		syncBuiltinESMExports();
		try {
			const legacy = join(base, LEGACY);
			await mkdir(legacy);
			await writeFile(join(legacy, 'events.jsonl'), '{"id":"b"}\n');
			const logs = [];
			const dir = journal.resolveTaskDir(baseEnv(base), message => logs.push(message));
			assert.equal(symlink.mock.callCount(), 1);
			assert.equal(dir, legacy, '되돌리고 예전 폴더를 쓴다');
			assert.equal(lstatSync(legacy).isSymbolicLink(), false);
			assert.equal(await readFile(join(legacy, 'events.jsonl'), 'utf8'), '{"id":"b"}\n');
			assert.equal(existsSync(join(legacy, '.moving-to-new-name')), false, '되돌린 뒤 표시는 지운다');
			assert.equal(existsSync(join(base, CURRENT)), false, '새 폴더는 남지 않아 다음에 다시 옮긴다');
			assert.ok(logs.some(line => line.includes('되돌리고')));
		} finally {
			symlink.mock.restore();
			syncBuiltinESMExports();
			await removeDir(base);
		}
	});

	test('옮긴 뒤 연결을 남기기 전에 꺼졌으면 다음에 켤 때 연결을 마저 남긴다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			const legacy = join(base, LEGACY);
			const current = join(base, CURRENT);
			// 옮기기(rename)까지 하고 꺼진 상태: 새 폴더에 표시 파일, 예전 자리는 비어 있음.
			await mkdir(current);
			await writeFile(join(current, 'events.jsonl'), '{"id":"c"}\n');
			await writeFile(join(current, '.moving-to-new-name'), '');
			const logs = [];
			assert.equal(journal.resolveTaskDir(baseEnv(base), message => logs.push(message)), current);
			assert.equal(lstatSync(legacy).isSymbolicLink(), true, '예전 자리에 연결을 마저 남긴다');
			assert.equal(existsSync(join(current, '.moving-to-new-name')), false, '표시는 지운다');
			await writeFile(join(legacy, 'late.txt'), '늦은 기록');
			assert.equal(await readFile(join(current, 'late.txt'), 'utf8'), '늦은 기록');

			// 연결까지 남기고 표시를 지우기 전에 꺼진 상태: 표시만 지우고 갈라졌다고 하지 않는다.
			await writeFile(join(current, '.moving-to-new-name'), '');
			const again = [];
			assert.equal(journal.resolveTaskDir(baseEnv(base), message => again.push(message)), current);
			assert.equal(existsSync(join(current, '.moving-to-new-name')), false);
			assert.equal(again.some(line => line.includes('따로 남아 있습니다')), false);
		} finally {
			await removeDir(base);
		}
	});

	test('예전 폴더를 옮기면 표시 파일은 남지 않는다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			await mkdir(join(base, LEGACY));
			const dir = journal.resolveTaskDir(baseEnv(base));
			assert.equal(dir, join(base, CURRENT));
			assert.equal(existsSync(join(dir, '.moving-to-new-name')), false);
		} finally {
			await removeDir(base);
		}
	});

	test('새 폴더와 예전 진짜 폴더가 함께 있으면 새 폴더를 쓰고 갈라진 것을 알린다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			await mkdir(join(base, LEGACY));
			await mkdir(join(base, CURRENT));
			const logs = [];
			assert.equal(journal.resolveTaskDir(baseEnv(base), message => logs.push(message)), join(base, CURRENT));
			assert.ok(logs.some(line => line.includes('따로 남아 있습니다')));
		} finally {
			await removeDir(base);
		}
	});

	test('task-event.mjs 는 앙상블이 아직 옮기지 않았으면 예전 폴더에 남긴다', async () => {
		const base = await mkdtemp(join(tmpdir(), 'ensemble-taskdir-'));
		try {
			const legacy = join(base, LEGACY);
			await mkdir(legacy);
			await promisify(execFile)(process.execPath, [join(repoRoot, 'scripts', 'task-event.mjs'), '--issue', 'AI-2', '--kind', 'note', '--summary', '예전 폴더'], {
				env: { ...process.env, ...baseEnv(base), ENSEMBLE_TASK_DIR: '', ENSEMBLE_SESSION_ID: '', ENSEMBLE_ISSUE_KEY: '' },
			});
			assert.match(await readFile(join(legacy, 'events.jsonl'), 'utf8'), /예전 폴더/);
			assert.equal(existsSync(join(base, CURRENT)), false);
		} finally {
			await removeDir(base);
		}
	});
});
