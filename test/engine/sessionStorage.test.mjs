import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionStorageRoot } from '../../.test-out/core/sessionHub/node/sessionStorage.js';

import nativeFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

// 임시 폴더만 사용하면서 다른 볼륨에서 실행하는 경우도 시험한다.
function otherVolume(t, profile) {
	const stat = nativeFs.statSync;
	const mock = t.mock.method(nativeFs, 'statSync', (path, options) => {
		const info = stat(path, options);
		if (path === profile && info) { info.dev = -1; }
		return info;
	});
	syncBuiltinESMExports();
	t.after(() => {
		mock.mock.restore();
		syncBuiltinESMExports();
	});
}

function fixture(t) {
	const dir = fs.mkdtempSync(join(tmpdir(), 'ensemble-storage-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const profile = join(dir, 'Roaming', 'Ensemble');
	const root = join(dir, 'data');
	const start = (env = {}, exe = 'Ensemble.exe') => sessionStorageRoot(profile, join(dir, exe), env, () => {});
	return { profile, root, start };
}

test('패치 부팅은 세션·이력·모바일을 이전하고 관리 경로와 백업을 갱신한다', t => {
	const { profile, root, start } = fixture(t);
	const old = join(profile, 'sessionHub');
	const next = join(root, 'sessionHub');
	otherVolume(t, profile);
	const cwd = join(old, 'workspaces', 'a');
	const path = join(old, 'attachments', 'a.png');
	const external = join(old + '-other', 'a.png');
	for (const folder of [cwd, join(old, 'attachments'), join(old, 'mobile'), join(profile, 'SessionHubHistory'), join(profile, 'patches')]) {
		fs.mkdirSync(folder, { recursive: true });
	}
	fs.writeFileSync(path, 'image');
	fs.writeFileSync(join(old, 'mobile', 'remote.json'), '{}');
	const raw = JSON.stringify({ sessions: [{ cwd, queued: [{ attachments: [{ path }] }] }], recentFolders: [cwd, external] });
	fs.writeFileSync(join(old, 'owned.json'), 'broken');
	fs.writeFileSync(join(old, 'owned.json.bak'), raw);
	const entry = JSON.stringify({ entry: { text: path, attachments: [{ path }, { path: external }] } });
	fs.writeFileSync(join(profile, 'SessionHubHistory', 'a.jsonl'), entry + '\npartial');
	assert.equal(start({ ENSEMBLE_APP_ROOT: join(profile, 'patches', '1') }), root);
	assert.equal(fs.existsSync(join(root, 'patches')), false);
	assert.equal(fs.readFileSync(join(next, 'mobile', 'remote.json'), 'utf8'), '{}');
	assert.equal(fs.readFileSync(join(old, 'owned.json.bak'), 'utf8'), raw);
	const state = JSON.parse(fs.readFileSync(join(next, 'owned.json.bak'), 'utf8'));
	assert.deepEqual(state.recentFolders, [join(next, 'workspaces', 'a'), external]);
	assert.equal(state.sessions[0].cwd, state.recentFolders[0]);
	const moved = state.sessions[0].queued[0].attachments[0].path;
	assert.equal(moved, join(next, 'attachments', 'a.png'));
	assert.equal(fs.readFileSync(moved, 'utf8'), 'image');
	const [line, partial] = fs.readFileSync(join(root, 'SessionHubHistory', 'a.jsonl'), 'utf8').split('\n');
	assert.deepEqual(JSON.parse(line).entry, { text: path, attachments: [{ path: moved }, { path: external }] });
	assert.equal(partial, 'partial');
	fs.unlinkSync(moved);
	assert.equal(start(), root);
	assert.equal(fs.existsSync(moved), false);
});

test('개발판·시험판·별도 프로필은 설치 폴더를 건드리지 않는다', t => {
	const { profile, root, start } = fixture(t);
	assert.equal(start({}, 'electron.exe'), profile);
	assert.equal(start({ ENSEMBLE_TRY: '1' }), profile);
	assert.equal(start({ ENSEMBLE_PROFILE: profile }), profile);
	assert.equal(fs.existsSync(root), false);
});

test('충돌과 복사 실패는 기존 자료를 보존하고 다음 부팅에서 재시도한다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(root);
	const conflict = join(root, 'other');
	fs.writeFileSync(conflict, 'keep');
	assert.equal(start(), profile);
	assert.equal(fs.readFileSync(conflict, 'utf8'), 'keep');
	fs.unlinkSync(conflict);
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	const bad = join(profile, 'SessionHubHistory');
	fs.writeFileSync(bad, 'blocked');
	assert.equal(start(), profile);
	assert.equal(fs.existsSync(root), false);
	fs.unlinkSync(bad);
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), '{}');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), '{}');
});

test('Claude 인계 세션 b가 a의 작업 폴더를 쓰더라도 이전 후 대화를 이어 간다', async t => {
	const { openHub } = await import('./helpers.mjs');
	const { claudeProjectName } = await import('../../.test-out/core/sessionHub/node/agentFolders.js');
	const { profile, root, start } = fixture(t);
	otherVolume(t, profile);
	const config = join(profile, 'mock-claude');
	const previous = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = config;
	try {
		const cwd = join(profile, 'sessionHub', 'workspaces', 'a');
		fs.mkdirSync(cwd, { recursive: true });
		const source = join(config, 'projects', claudeProjectName(cwd));
		fs.mkdirSync(source, { recursive: true });
		fs.writeFileSync(join(source, 'abc.jsonl'), 'conversation');
		const sessions = [{ id: 'b', name: 'b', kind: 'claude', providerSessionId: 'abc', cwd }];
		fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), JSON.stringify({ sessions }));
		assert.equal(start(), root);
		const hub = await openHub(root);
		try {
			await hub.core.getSnapshot();
			const next = join(root, 'sessionHub', 'workspaces', 'a');
			assert.equal(fs.readFileSync(join(config, 'projects', claudeProjectName(next), 'abc.jsonl'), 'utf8'), 'conversation');
		} finally {
			await hub.close();
		}
	} finally {
		if (previous === undefined) { delete process.env.CLAUDE_CONFIG_DIR; }
		else { process.env.CLAUDE_CONFIG_DIR = previous; }
	}
});

test('같은 볼륨은 복사 없이 이동하고 구버전 절대 경로로 쓴 내용도 보인다', t => {
	const { profile, root, start } = fixture(t);
	const old = join(profile, 'sessionHub');
	const next = join(root, 'sessionHub');
	fs.mkdirSync(old, { recursive: true });
	fs.writeFileSync(join(old, 'owned.json'), '{}');
	const id = fs.statSync(old, { bigint: true }).ino;
	assert.equal(start(), root);
	assert.equal(fs.statSync(next, { bigint: true }).ino, id);
	assert.equal(fs.lstatSync(old).isSymbolicLink(), true);
	fs.writeFileSync(join(old, 'owned.json'), 'new');
	assert.equal(fs.readFileSync(join(next, 'owned.json'), 'utf8'), 'new');
	assert.equal(start(), root);
});

test('완료 후 사라진 접합점은 개별 복구하고 실패해도 설치 폴더에 계속 저장한다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(profile, { recursive: true });
	assert.equal(start(), root);
	const old = join(profile, 'sessionHub');
	const history = join(profile, 'SessionHubHistory');
	fs.unlinkSync(old);
	fs.unlinkSync(history);
	const link = nativeFs.symlinkSync;
	const mock = t.mock.method(nativeFs, 'symlinkSync', (target, source, type) => {
		if (source === old) { throw new Error('잠김'); }
		return link(target, source, type);
	});
	syncBuiltinESMExports();
	try {
		assert.equal(start(), root);
		assert.equal(fs.existsSync(old), false);
		assert.equal(fs.lstatSync(history).isSymbolicLink(), true);
		fs.writeFileSync(join(root, 'sessionHub', 'owned.json'), 'latest');
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(start(), root);
	assert.equal(fs.lstatSync(old).isSymbolicLink(), true);
	assert.equal(fs.readFileSync(join(old, 'owned.json'), 'utf8'), 'latest');
});

test('완료 후 실제 원본 폴더와 링크로 바뀐 대상은 건드리지 않는다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(profile, { recursive: true });
	assert.equal(start(), root);
	const old = join(profile, 'sessionHub');
	const history = join(profile, 'SessionHubHistory');
	const target = join(root, 'SessionHubHistory');
	fs.unlinkSync(old);
	fs.mkdirSync(old);
	fs.unlinkSync(history);
	fs.rmdirSync(target);
	fs.symlinkSync(old, target, 'junction');
	assert.equal(start(), root);
	assert.equal(fs.lstatSync(old).isDirectory(), true);
	assert.equal(fs.existsSync(history), false);
	assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
});

test('복사 방식으로 완료한 경우 같은 볼륨에서 다시 열어도 접합점을 만들지 않는다', t => {
	const { profile, root, start } = fixture(t);
	assert.equal(start(), root);
	fs.mkdirSync(profile, { recursive: true });
	assert.equal(start(), root);
	assert.equal(fs.existsSync(join(profile, 'sessionHub')), false);
});

test('폴더 이동 직후 중단되면 접합점을 복구하고 이력 이동을 마친다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(join(profile, 'SessionHubHistory'), { recursive: true });
	fs.writeFileSync(join(profile, 'SessionHubHistory', 'a.jsonl'), 'history');
	fs.mkdirSync(join(root, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(root, '.ensemble-sessions-moving'), profile);
	fs.writeFileSync(join(root, 'sessionHub', 'owned.json'), 'latest');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(profile, 'sessionHub', 'owned.json'), 'utf8'), 'latest');
	assert.equal(fs.readFileSync(join(root, 'SessionHubHistory', 'a.jsonl'), 'utf8'), 'history');
	assert.equal(fs.existsSync(join(root, '.ensemble-sessions-moving')), false);
});

test('두 번째 접합점 생성 실패 시 기존 경로로 계속 쓰고 재시도한다', t => {
	const { profile, root, start } = fixture(t);
	const history = join(profile, 'SessionHubHistory');
	fs.mkdirSync(history, { recursive: true });
	fs.writeFileSync(join(history, 'a.jsonl'), 'old');
	const link = nativeFs.symlinkSync;
	const mock = t.mock.method(nativeFs, 'symlinkSync', (target, source, type) => {
		if (source === history) { throw new Error('잠김'); }
		return link(target, source, type);
	});
	syncBuiltinESMExports();
	try {
		assert.equal(start(), profile);
		assert.equal(fs.existsSync(join(root, '.ensemble-sessions-v1')), false);
		assert.equal(fs.readFileSync(join(history, 'a.jsonl'), 'utf8'), 'old');
		fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'new');
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'new');
	assert.equal(fs.readFileSync(join(root, 'SessionHubHistory', 'a.jsonl'), 'utf8'), 'old');
});

test('완료 표시가 사라져도 기존 접합점이 두 대상과 일치하면 다시 인식한다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(profile, { recursive: true });
	assert.equal(start(), root);
	fs.unlinkSync(join(root, '.ensemble-sessions-v1'));
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'keep');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'keep');
	assert.equal(fs.existsSync(join(root, '.ensemble-sessions-v1')), true);
});

test('다른 볼륨 복사본의 세션 목록이 같은 크기로 손상되어도 원본으로 재시도한다', t => {
	const { profile, root, start } = fixture(t);
	otherVolume(t, profile);
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	const source = join(profile, 'sessionHub', 'owned.json');
	fs.writeFileSync(source, 'good');
	const copy = nativeFs.cpSync;
	const mock = t.mock.method(nativeFs, 'cpSync', (from, to, options) => {
		copy(from, to, options);
		fs.writeFileSync(join(to, 'owned.json'), 'oops');
	});
	syncBuiltinESMExports();
	try {
		assert.equal(start(), profile);
		assert.equal(fs.existsSync(root), false);
		assert.equal(fs.readFileSync(source, 'utf8'), 'good');
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'good');
});

for (const crossVolume of [false, true]) {
	test((crossVolume ? '다른 볼륨' : '같은 볼륨') + '에서 같은 설치판을 다른 프로필로 열면 기존 자료를 분리한다', t => {
		const { profile, root, start } = fixture(t);
		if (crossVolume) { otherVolume(t, profile); }
		fs.mkdirSync(profile, { recursive: true });
		assert.equal(start(), root);
		const second = join(profile, '..', 'another');
		fs.mkdirSync(second, { recursive: true });
		assert.equal(sessionStorageRoot(second, join(root, '..', 'Ensemble.exe'), {}, () => {}), second);
		assert.equal(fs.existsSync(join(second, 'sessionHub')), false);
		assert.equal(fs.readFileSync(join(root, '.ensemble-sessions-v1'), 'utf8'), profile);
		assert.equal(start(), root);
	});
}
