import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { preparedExe, restoreOriginalExe, swapInPreparedExe } from '../../.test-out/core/sessionHub/node/brandedExe.js';

function setup(t, prepared = '45.0.0') {
	const root = mkdtempSync(join(tmpdir(), 'ensemble-exe-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const exe = join(root, 'electron.exe');
	writeFileSync(exe, '하던 것');
	const file = preparedExe(root, prepared);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, '새 것');
	return { root, exe, file, original: join(dirname(file), 'electron-45.0.0-original.exe') };
}

test('준비된 실행 파일을 한 번만 끼우고 하던 것을 남긴다', t => {
	const { root, exe, file, original } = setup(t);
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), true);
	assert.equal(readFileSync(exe, 'utf8'), '새 것');
	assert.equal(readFileSync(original, 'utf8'), '하던 것');
	assert.equal(existsSync(file), false);
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), false);
	assert.equal(readFileSync(exe, 'utf8'), '새 것');
});

test('Electron 버전이 다르면 끼우지 않는다', t => {
	const { root, exe } = setup(t, '46.0.0');
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), false);
	assert.equal(readFileSync(exe, 'utf8'), '하던 것');
});

test('교차점으로 빌려 쓰는 다른 폴더의 실행 파일은 바꾸지 않는다', t => {
	const { root } = setup(t);
	const other = mkdtempSync(join(tmpdir(), 'ensemble-exe-'));
	t.after(() => rmSync(other, { recursive: true, force: true }));
	writeFileSync(join(other, 'electron.exe'), '남의 것');
	symlinkSync(other, join(root, 'node_modules'), 'junction');
	assert.equal(swapInPreparedExe(root, '45.0.0', join(root, 'node_modules', 'electron.exe')), false);
	assert.equal(readFileSync(join(other, 'electron.exe'), 'utf8'), '남의 것');
});

test('끼우다 실패해도 하던 실행 파일이 그대로 있고, 다음에 다시 끼운다', t => {
	const { root, exe, file, original } = setup(t);
	let seen;
	assert.throws(() => swapInPreparedExe(root, '45.0.0', exe, () => {
		seen = readFileSync(exe, 'utf8'); // 이름을 바꾸는 순간에도 실행 파일 자리가 비어 있지 않다.
		throw new Error('잠김');
	}), /잠김/);
	assert.equal(seen, '하던 것');
	assert.equal(readFileSync(exe, 'utf8'), '하던 것');
	assert.equal(existsSync(file), true);
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), true);
	assert.equal(readFileSync(exe, 'utf8'), '새 것');
	assert.equal(readFileSync(original, 'utf8'), '하던 것');
});

test('끼운 것이 켜지지 않으면 하던 것으로 되돌린다', t => {
	const { root, exe } = setup(t);
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), true);
	restoreOriginalExe(root, '45.0.0', exe);
	assert.equal(readFileSync(exe, 'utf8'), '하던 것');
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), false);
});

test('돌고 있는 실행 파일도 끼운다 (한 번 실패한 뒤에도)', { skip: process.platform !== 'win32' }, async t => {
	const root = mkdtempSync(join(tmpdir(), 'ensemble-exe-'));
	const exe = join(root, 'electron.exe');
	const file = preparedExe(root, '45.0.0');
	copyFileSync(process.execPath, exe);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, '새 것');
	const child = spawn(exe, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
	t.after(async () => {
		const ended = new Promise(resolve => child.once('exit', resolve));
		child.kill();
		await ended;
		rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	});
	await new Promise(resolve => child.stdout.once('data', resolve));
	assert.throws(() => swapInPreparedExe(root, '45.0.0', exe, () => { throw new Error('잠김'); }), /잠김/);
	assert.equal(swapInPreparedExe(root, '45.0.0', exe), true);
	assert.equal(readFileSync(exe, 'utf8'), '새 것');
});
