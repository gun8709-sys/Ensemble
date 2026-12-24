// 끝난 도우미의 자료를 지울 때 지우면 안 되는 것이 남는지: 저장 전에 꺼짐, 망가진 ID, 남긴 원본의 그림, 이어받은 첨부, 목록을 만드는 사이 생긴 세션.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { access, cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { compiled, delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { sessionStorageRoot } = await import(compiled('sessionHub/node/sessionStorage.js'));

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const picture = [{ name: '화면.png', mimeType: 'image/png', data: PNG }];
const exists = path => access(path).then(() => true, () => false);
const gone = (hub, id) => until(() => !hub.core.runtimes.has(id), '도우미 닫힘');

/** 쉬는 본 세션 하나와, 그 세션이 맡긴 일을 하는 도우미 하나. */
async function withHelper(run) {
	const hub = await openHub();
	try {
		// 자료 폴더와 겹치지 않는 폴더에서 일한다. 겹치면 정리 목록이 모두 쓰는 중으로 본다.
		const cwd = join(hub.dir, 'work');
		await mkdir(cwd, { recursive: true });
		const { id } = await hub.core.createSession({ kind: 'claude', cwd });
		await hub.core.sendMessage(id, '나눠서 해 주세요', []);
		hub.agentFor(id).emit({ type: 'tool-start', id: 'h', name: 'mcp__session-chat__request_helpers', title: '도우미 요청', rawInput: { tasks: [{ title: '검사', instruction: '확인하세요' }] } });
		const child = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === id), '도우미');
		await until(() => hub.agentFor(child.id)?.sent.length, '도우미 시작');
		await hub.agentFor(id).reply('기다림: 도우미');
		await untilSettled(hub.core, id);
		await run(hub, id, child.id, join(hub.dir, 'sessionHub'));
	} finally {
		await hub.close();
		await removeDir(hub.dir);
	}
}

describe('끝난 도우미의 자료 지우기', () => {
	test('대화 원본을 지운 직후 꺼져도 결과는 한 번만 가고, 본 대화의 그림이 남는다', () => withHelper(async (hub, main, child) => {
		await hub.core.sendMessage(child, '이 그림도 봐 주세요', picture);
		const copy = await mkdtemp(join(tmpdir(), 'ensemble-crash-'));
		const { unlink } = fs.promises;
		let taken = false;
		fs.promises.unlink = async path => {
			await unlink(path);
			if (String(path).endsWith(`${child}.jsonl`)) { await cp(hub.dir, copy, { recursive: true }); taken = true; }
		};
		let again;
		try {
			await hub.agentFor(child).reply('다 봤습니다.');
			await until(() => taken, '원본 지움');
			assert.equal(JSON.parse(await readFile(join(copy, 'sessionHub', 'owned.json'), 'utf8')).sessions.some(session => session.id === child), false, '닫은 것을 먼저 저장한다');
			again = await openHub(copy);
			await until(() => again.agentFor(main)?.sent.some(item => item.text.startsWith('[도우미 결과]')), '다시 켠 뒤 결과 전달');
			await delay(300);
			const history = await again.core.getHistory(main);
			assert.equal(history.filter(entry => entry.text?.startsWith('[도우미 결과]')).length, 1);
			assert.equal(await exists(history.find(entry => entry.attachments?.length).attachments[0].path.replace(hub.dir, copy)), true);
		} finally {
			fs.promises.unlink = unlink;
			await again?.close();
			await gone(hub, child);
			await removeDir(copy);
		}
	}));

	test('자료 폴더를 옮기기 전에 도우미가 받은 그림은, 옮긴 뒤 도우미가 끝나도 남는다', () => withHelper(async (hub, main, child) => {
		await hub.core.sendMessage(child, '이 그림도 봐 주세요', picture);
		await delay(100);
		await hub.close();
		const home = await mkdtemp(join(tmpdir(), 'ensemble-moved-'));
		const root = sessionStorageRoot(hub.dir, join(home, 'Ensemble.exe'), {}, () => { });
		assert.equal(root, join(home, 'data'));
		const again = await openHub(root);
		try {
			await until(() => again.agentFor(child)?.sent.length, '도우미가 이어서 함');
			await again.agentFor(child).reply('다 봤습니다.');
			await gone(again, child);
			await delay(300);
			assert.equal(await exists((await again.core.getHistory(main)).find(entry => entry.attachments?.length).attachments[0].path), true);
		} finally {
			await again.close();
			for (const name of ['sessionHub', 'SessionHubHistory']) { fs.rmdirSync(join(hub.dir, name)); }
			await removeDir(home);
		}
	}));

	test('저장 파일이 망가져 도우미의 ID 가 경로여도 다른 세션의 자료를 지우지 않는다', async () => {
		for (const broken of ['', '..']) {
			await withHelper(async (hub, main, child, data) => {
				await hub.close();
				for (const name of ['owned.json', 'owned.json.bak']) {
					const state = JSON.parse(await readFile(join(data, name), 'utf8'));
					Object.assign(state.sessions.find(session => session.id === child), { id: broken, helperResult: '결과', openTurn: undefined });
					await writeFile(join(data, name), JSON.stringify(state));
				}
				const kept = ['attachments', 'scratch', 'workspaces'].map(kind => join(data, kind, main, '남길 것.txt'));
				for (const path of kept) { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, ''); }
				const again = await openHub(hub.dir);
				await delay(600);
				await again.close();
				assert.deepEqual(await Promise.all(kept.map(exists)), [true, true, true], JSON.stringify(broken));
			});
		}
	});

	test('넘기는 사이 새 글이 들어와 원본을 남기면 그 글의 그림도 남긴다', () => withHelper(async (hub, main, child, data) => {
		const prepare = hub.core.prepareAttachments.bind(hub.core);
		hub.core.prepareAttachments = async (runtime, attachments) => {
			const done = await prepare(runtime, attachments);
			if (runtime.record.id === child) { await hub.agentFor(child).reply('다 봤습니다.'); await gone(hub, child); }
			return done;
		};
		await hub.core.sendMessage(child, '이 그림도 봐 주세요', picture).catch(() => { /* 이미 닫힘 */ });
		await delay(300);
		assert.match(await readFile(join(hub.dir, 'SessionHubHistory', `${child}.jsonl`), 'utf8'), /이 그림도/);
		assert.equal((await readdir(join(data, 'attachments', child)).catch(() => [])).length, 1);
	}));

	test('정리 목록은 본 대화가 보여 주는 도우미의 첨부와, 목록을 만드는 사이 생긴 세션의 폴더를 남은 것으로 적지 않는다', () => withHelper(async (hub, main, child) => {
		await hub.core.sendMessage(child, '이 그림도 봐 주세요', picture);
		await hub.agentFor(child).reply('다 봤습니다.');
		await until(async () => !(await exists(join(hub.dir, 'SessionHubHistory', `${child}.jsonl`))), '대화 원본 지움');
		const { realpath } = fs.promises;
		let made;
		fs.promises.realpath = async (path, ...rest) => {
			await (made ??= hub.core.createSession({ kind: 'claude', name: '사이에 생긴 세션', cwd: '' }));
			return realpath(path, ...rest);
		};
		let cleaner;
		try { cleaner = await hub.core.startCleanup(); } finally { fs.promises.realpath = realpath; }
		const { cwd } = (await hub.core.getSnapshot()).sessions.find(item => item.id === cleaner.sessionId);
		const inventory = JSON.parse(await readFile(join(cwd, '정리목록.json'), 'utf8'));
		const left = JSON.stringify(inventory.지워진세션이남긴것);
		assert.equal(left.includes(child), false, '본 대화가 보여 주는 첨부');
		assert.equal(left.includes((await made).id), false, '사이에 생긴 세션');
		assert.match(JSON.stringify(inventory.지우면안되는폴더), new RegExp(child));
	}));
});
