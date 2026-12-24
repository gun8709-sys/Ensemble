// 셸 명령 읽기: 도우미가 넘기는 기록(helperDigest)과 새 대화로 다시 시작해도 되는지(startFresh)를 이것으로 가린다.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled } from './helpers.mjs';

const { commandParts, isCheckCommand, isReadOnlyCommand } = await import(compiled('sessionHub/common/shellCommand.js'));
const { helperDigest, maskSecrets } = await import(compiled('sessionHub/common/helperDigest.js'));
const checks = command => commandParts(command).filter(isCheckCommand).map(part => part.text);

describe('셸 명령 읽기', () => {
	test('시험·검사·빌드는 실행하는 프로그램으로 가린다', () => {
		for (const [command, expected] of [
			['npm test', ['npm test']],
			['cd x && pnpm typecheck 2>&1 | tail -3', ['pnpm typecheck 2>&1']],
			['node --test test/a.test.mjs', ['node --test test/a.test.mjs']],
			['bash -lc "python -m pytest -q"', ['python -m pytest -q']],
			['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command \'dotnet build x.sln; ls\'', ['dotnet build x.sln']],
			['& "C:\\Program Files\\UE\\Build.bat" Editor Win64', ['"C:\\Program Files\\UE\\Build.bat" Editor Win64']],
			["cat > a.mjs <<'EOF'\nnpm test\nEOF\nnpx tsc -p .", ['npx tsc -p .']],
			['cat test/a.mjs | grep build', []],
			['git commit -m "test build; npm test"', []],
			['sed -n 1,5p test.js', []],
			['rg "build|test" src', []],
			['npm run dev', []],
			['echo test', []],
		]) {
			assert.deepEqual(checks(command), expected, command);
		}
	});

	test('읽기만 하는 것이 확실한 명령만 읽기로 본다', () => {
		for (const command of ['git status', 'git -C C:/repo log --oneline -3', 'cat a.txt | head -5', 'rg "rm -rf" src', 'ls -la 2>/dev/null', 'cd x && git diff | wc -l', 'Get-Content a.txt | Select-Object -First 3', 'git branch --show-current', 'p4 -c ws opened', 'grep -c a b 2>&1']) {
			assert.equal(isReadOnlyCommand(command), true, command);
		}
		for (const command of ['git commit -m a', 'git -C C:/repo commit -m a', 'git -c core.autocrlf=false commit -m a', 'git cherry-pick abc', 'git branch -D old', 'gh pr create --fill', 'rm -rf a', 'cat a > b', 'echo a >> b', 'sed -i s/a/b/ c', 'find . -name "*.tmp" -delete', 'pnpm build', 'node a.mjs', 'echo $(rm a)', 'p4 submit -d a', "bash -lc 'git push'", 'curl -X POST https://example.invalid', '']) {
			assert.equal(isReadOnlyCommand(command), false, command);
		}
	});

	test('비밀값은 가리고 보통 글은 그대로 둔다', () => {
		for (const [text, expected] of [
			['GITHUB_TOKEN=abc npm test --password=hunter2 --token zzz', 'GITHUB_TOKEN=*** npm test --password=*** --token ***'],
			['curl -H "Authorization: Bearer abcdef" https://a:b@c.com/x', 'curl -H "Authorization: Bearer ***" https://***@c.com/x'],
			['psql postgres://me:pw@h/db', 'psql postgres://***@h/db'],
			['curl -u me:pw x', 'curl -u me:*** x'],
			['key ghp_abcdefghijk', 'key ***'],
			['fix token handling', 'fix token handling'],
			['로그인 화면의 password 칸을 고침', '로그인 화면의 password 칸을 고침'],
		]) {
			assert.equal(maskSecrets(text), expected);
		}
	});

	test('도우미의 기록에 그 도우미가 받은 도우미의 파일과 올린 변경도 싣고, 지운 파일을 밝힌다', () => {
		const tool = (id, name, input) => ({ id, ts: 1, type: 'tool', name, title: name, input, status: 'done' });
		const text = helperDigest('child', [
			tool('a', 'Write', JSON.stringify({ file_path: 'C:/w/a.ts' })),
			tool('helper:grand:entry:b', 'Edit', JSON.stringify({ file_path: 'C:/w/b.ts' })),
			tool('c', '파일 변경', 'delete C:/w/c.ts\nupdate C:/w/d.ts'),
			tool('d', '명령', 'cat test/a.mjs'),
		], [
			{ kind: 'commit', sessionId: 'grand', cl: '1a2b3c4', summary: '단추 색' },
			{ kind: 'commit', sessionId: 'someone', cl: '9999999', summary: '남의 것' },
		]);
		assert.match(text, /파일 4개/);
		assert.match(text, /- C:\/w\/b\.ts\n- C:\/w\/c\.ts \(지움\)\n- C:\/w\/d\.ts/);
		assert.match(text, /1a2b3c4 단추 색/);
		assert.doesNotMatch(text, /9999999|돌린 시험/);
	});
});
