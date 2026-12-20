import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { compiled } from './helpers.mjs';
const { folderVote, mainFolder, validFolder } = await import(compiled('sessionHub/node/mainFolder.js'));
const cwd = resolve('workspace');
const vote = (name, input, raw) => folderVote(cwd, { name, input }, raw);
test('프로젝트별로 모으고 수정 작업을 우선하며 최근 활동으로 전환', () => {
	const votes = [];
	const edit = vote('파일 변경', 'update Game/Source/main.cpp');
	assert.equal(mainFolder(votes, edit), resolve(cwd, 'Game'));
	const read = vote('Read', JSON.stringify({file_path:'Other/a.txt'}));
	assert.equal(mainFolder(votes, read), edit.folder);
	for (let i = 0; i < 14; i++) { mainFolder(votes, read); }
	assert.equal(votes.length, 14);
	assert.equal(mainFolder(votes, read), resolve(cwd,'Other'));
});
test('명령 래퍼, 공백, 긴 편집 입력과 시작 프로젝트 처리', async () => {
	assert.equal(vote('명령', `"powershell.exe" -Command 'Set-Location -LiteralPath "My Game"; git status'`).folder, resolve(cwd,'My Game'));
	assert.equal(vote('Edit', '{...', {file_path:'src/a.ts'}).folder, cwd);
	assert.equal(vote('Bash', '{"command":"git -C ../other status"}').folder, resolve('other'));
	assert.equal(vote('명령', 'pwd'), undefined);
	assert.equal(vote('Read', '{"file_path":"//server/share/doc"}'), undefined);
	assert.equal(await validFolder({folder:resolve('package.json'),weight:1}), false);
});

test('이전 세션 기록에서 성공한 작업만 복원', async () => {
	const { recentFolder } = await import(compiled('sessionHub/node/mainFolder.js'));
	const { mkdtemp, writeFile, unlink, rmdir } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const dir = await mkdtemp(resolve(tmpdir(), 'folder-test-'));
	const file = resolve(dir, 'history.jsonl');
	try {
		const line = (status, path) => JSON.stringify({entry:{type:'tool', name:'Edit', status, input:JSON.stringify({file_path:path})}});
		await writeFile(file, ['x'.repeat(300000), line('done',resolve(dir,'a.js')), line('error','other/a.js')].join('\n'));
		assert.equal(await recentFolder(file, resolve(dir,'..')), dir);
	} finally {
		await unlink(file);
		await rmdir(dir);
	}
});

