import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHub, removeDir } from './helpers.mjs';

test('도우미 정리 확인 뒤 합본이 바뀌거나 새 도우미가 끝나면 원본을 보존한다', async () => {
	const hub = await openHub();
	try {
		const parent = randomUUID();
		const file = id => join(hub.dir, 'SessionHubHistory', id + '.jsonl');
		const row = entry => JSON.stringify({ op: 'add', entry }) + '\n';
		const source = { type: 'user', id: 'first', from: { id: parent }, text: '[도우미 작업] 검증' };
		const block = id => row({ id: 'helper:' + id + ':begin' })
			+ row({ ...source, id: 'helper:' + id + ':entry:first' }) + row({ id: 'helper:' + id + ':end' });
		const first = randomUUID(), second = randomUUID();
		await hub.core.getSnapshot();
		await writeFile(file(first), row(source));
		await writeFile(file(parent), block(first));
		assert.equal((await hub.core.helperHistoryCleanup(false)).count, 1);
		await writeFile(file(second), row(source));
		await writeFile(file(parent), block(first).replace('검증', '변경') + block(second));
		assert.equal((await hub.core.helperHistoryCleanup(true)).removed, 0);
		assert.equal(await readFile(file(first), 'utf8'), row(source));
		assert.equal(await readFile(file(second), 'utf8'), row(source));
		assert.equal((await hub.core.helperHistoryCleanup(false)).count, 1);
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
});
