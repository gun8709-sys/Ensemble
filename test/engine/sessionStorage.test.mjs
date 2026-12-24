import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPlace, installFolder, keepFolder, sessionStorageRoot } from '../../.test-out/core/sessionHub/node/sessionStorage.js';

import { execFileSync } from 'node:child_process';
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
	const patches = join(profile, '..', '..', '.build', 'pc');
	assert.equal(start({ ENSEMBLE_TRY: '1', ENSEMBLE_LOCAL_PATCH_DIR: patches }, 'electron.exe'), profile);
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

test('개발 폴더에서 돌면 node_modules 가 아니라 그 폴더 아래로 옮긴다', t => {
	const { profile, root } = fixture(t);
	const home = join(root, '..');
	const env = { ENSEMBLE_LOCAL_PATCH_DIR: join(home, '.build', 'pc') };
	const exe = join(home, 'node_modules', 'electron', 'dist', 'electron.exe');
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), '{}');
	assert.equal(installFolder(exe, env), home);
	assert.equal(installFolder(exe, { ENSEMBLE_LOCAL_PATCH_DIR: join(home, 'elsewhere') }), undefined);
	assert.equal(sessionStorageRoot(profile, exe, env, () => {}), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), '{}');
	assert.equal(fs.lstatSync(join(profile, 'sessionHub')).isSymbolicLink(), true);
});

test('일감·버스 기록은 옮기고 접합점을 남기며, 두 번째부터는 그대로 쓴다', t => {
	const { profile, root } = fixture(t);
	const legacy = join(profile, 'EnsembleTasks');
	const target = join(root, 'tasks');
	fs.mkdirSync(legacy, { recursive: true });
	fs.mkdirSync(root);
	fs.writeFileSync(join(legacy, 'events.jsonl'), 'a');
	const logs = [];
	assert.equal(keepFolder(target, legacy, line => logs.push(line)), target);
	fs.appendFileSync(join(legacy, 'events.jsonl'), 'b');
	assert.equal(fs.readFileSync(join(target, 'events.jsonl'), 'utf8'), 'ab');
	assert.equal(keepFolder(target, legacy, line => logs.push(line)), target);
	// 이름을 바꾼 직후 꺼졌으면 접합점만 마저 남긴다.
	fs.unlinkSync(legacy);
	assert.equal(keepFolder(target, legacy, line => logs.push(line)), target);
	assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true);
	assert.deepEqual(logs, []);
	// 처음 켠 PC 에서는 새로 만든다.
	assert.equal(keepFolder(join(root, 'session-bus'), join(profile, 'SessionChat'), () => {}), join(root, 'session-bus'));
	assert.equal(fs.lstatSync(join(profile, 'SessionChat')).isSymbolicLink(), true);
	// 어느 쪽이 새것인지 모르는 폴더(버스)는 지우지도 덮어쓰지도 않는다.
	const bus = join(profile, 'SessionChat');
	fs.unlinkSync(bus);
	fs.mkdirSync(bus);
	fs.writeFileSync(join(bus, 'state.json'), '따로');
	assert.equal(keepFolder(join(root, 'session-bus'), bus, line => logs.push(line)), join(root, 'session-bus'));
	assert.equal(fs.readFileSync(join(bus, 'state.json'), 'utf8'), '따로');
	assert.equal(logs.length, 1);
});

test('예전 자리에 따로 생긴 일감 기록은 빠진 줄만 합치고, 치워 둔 뒤 잇는다', t => {
	const { profile, root } = fixture(t);
	const legacy = join(profile, 'EnsembleTasks');
	const target = join(root, 'tasks');
	fs.mkdirSync(legacy, { recursive: true });
	fs.mkdirSync(target, { recursive: true });
	fs.writeFileSync(join(target, 'events.jsonl'), '{"a":1}\n{"b":2}');
	fs.writeFileSync(join(target, 'tasks.json'), '새것');
	fs.writeFileSync(join(legacy, 'events.jsonl'), '{"a":1}\r\n{"c":3}\n');
	fs.writeFileSync(join(legacy, 'tasks.json'), '옛것');
	// 폴더가 쓰이는 중이라 치우지 못하면 합치기만 하고, 다음에 켤 때 겹쳐 쓰지 않는다.
	const mock = t.mock.method(nativeFs, 'renameSync', () => { throw new Error('잠김'); });
	syncBuiltinESMExports();
	try {
		assert.equal(keepFolder(target, legacy, () => {}), target);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(fs.lstatSync(legacy).isSymbolicLink(), false);
	assert.equal(keepFolder(target, legacy, () => {}), target);
	assert.equal(fs.readFileSync(join(legacy, 'events.jsonl'), 'utf8'), '{"a":1}\n{"b":2}\n{"c":3}\n');
	assert.equal(fs.readFileSync(join(target, 'tasks.json'), 'utf8'), '새것');
	assert.equal(fs.lstatSync(legacy).isSymbolicLink(), true);
	const aside = fs.readdirSync(root).filter(name => name.startsWith('tasks-'));
	assert.equal(aside.length, 1);
	assert.equal(fs.readFileSync(join(root, aside[0], 'tasks.json'), 'utf8'), '옛것', '치운 것은 지우지 않는다');
});

test('일감 기록을 옮기지 못하면 예전 폴더를 그대로 쓰고 다음에 다시 한다', t => {
	const { profile, root } = fixture(t);
	const legacy = join(profile, 'EnsembleTasks');
	const target = join(root, 'tasks');
	fs.mkdirSync(legacy, { recursive: true });
	fs.mkdirSync(root);
	fs.writeFileSync(join(legacy, 'events.jsonl'), 'a');
	const mock = t.mock.method(nativeFs, 'symlinkSync', () => { throw new Error('잠김'); });
	syncBuiltinESMExports();
	try {
		assert.equal(keepFolder(target, legacy, () => {}), legacy);
		assert.equal(fs.readFileSync(join(legacy, 'events.jsonl'), 'utf8'), 'a');
		assert.equal(fs.existsSync(target), false);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(keepFolder(target, legacy, () => {}), target);
});

test('자료 폴더가 저장소 안에 있으면 세션을 그 저장소와 나눈다', t => {
	const { root } = fixture(t);
	const home = join(root, '..');
	const cwd = join(root, 'sessionHub', 'workspaces', 'a', 'sub');
	fs.mkdirSync(cwd, { recursive: true });
	assert.equal(agentPlace(home, root, () => {}), undefined, '저장소가 아니면 손대지 않는다');
	const git = (dir, args, env = {}) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } }).trim();
	git(home, ['init', '-q']);
	fs.writeFileSync(join(root, 'sessionHub', 'owned.json'), '{}');
	const place = agentPlace(home, root, () => {});
	const placed = place({ cwd, env: { A: '1' } });
	assert.equal(placed.env.A, '1');
	assert.equal(fs.existsSync(join(root, 'sessionHub', 'workspaces', 'a', '.git')), true);
	assert.ok(placed.ignoredGuides.every(path => path.startsWith(home.replaceAll('\\', '/'))));
	assert.throws(() => git(cwd, ['rev-parse', '--show-toplevel'], placed.env), '바깥 저장소를 제 것으로 여기지 않는다');
	git(home, ['clean', '-fdxq']);
	assert.equal(fs.existsSync(join(root, 'sessionHub', 'owned.json')), true, '바깥 저장소를 비워도 자료는 남는다');
	assert.throws(() => git(root, ['clean', '-fdxq']), '자료 폴더 안에서 부른 git 은 자료를 지우지 않고 거절된다');
	// 만들다 꺼졌거나 빈 폴더가 지워진 울타리는 다시 켤 때 채운다.
	for (const lost of ['HEAD', 'objects', 'refs']) {
		fs.rmSync(join(root, '.git', lost), { recursive: true });
		agentPlace(home, root, () => {});
		git(home, ['clean', '-fdxq']);
		assert.equal(fs.existsSync(join(root, 'sessionHub', 'owned.json')), true, lost);
	}
	// 자료 폴더 밖에서 일하는 세션이 시험 폴더에서 git add 를 해도 자료 전체를 울타리 저장소에 담지 않는다.
	const shared = join(root, 'tests', 'x');
	fs.mkdirSync(shared, { recursive: true });
	assert.throws(() => git(shared, ['add', '-A']));
	assert.deepEqual(fs.readdirSync(join(root, '.git', 'objects')), []);
	assert.ok(agentPlace(home.toUpperCase(), root, () => {})({ cwd, env: {} }).ignoredGuides.includes(fs.realpathSync.native(home).replaceAll('\\', '/') + '/*.md'), '폴더 이름의 대소문자가 달라도 진짜 경로로 알려 준다');
	const outside = { cwd: home, env: {} };
	assert.equal(place(outside), outside, '다른 폴더에서 일하는 세션은 그대로 둔다');
});

/** 이름을 바꾼 바로 뒤, 다른 프로세스가 옛 경로에 폴더를 새로 만든다. */
function strayWriter(t, path, times = 1) {
	const rename = nativeFs.renameSync;
	const mock = t.mock.method(nativeFs, 'renameSync', (from, to) => {
		rename(from, to);
		if (from === path && times-- > 0) {
			fs.mkdirSync(join(path, 'late'), { recursive: true });
		}
	});
	syncBuiltinESMExports();
	return () => { mock.mock.restore(); syncBuiltinESMExports(); };
}

for (const [name, times] of [['한 번', 1], ['자꾸', 99]]) {
	test('옮긴 뒤 잇기 전에 옛 경로에 폴더가 ' + name + ' 새로 생겨도 옮긴 자료로 켠다', t => {
		const { profile, root, start } = fixture(t);
		const old = join(profile, 'sessionHub');
		fs.mkdirSync(old, { recursive: true });
		fs.mkdirSync(join(profile, 'SessionHubHistory'));
		fs.writeFileSync(join(old, 'owned.json'), 'mine');
		fs.writeFileSync(join(profile, 'SessionHubHistory', 'a.jsonl'), 'history');
		const stop = strayWriter(t, old, times);
		try {
			assert.equal(start(), root);
			assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'mine');
			assert.equal(fs.readFileSync(join(root, 'SessionHubHistory', 'a.jsonl'), 'utf8'), 'history');
		} finally {
			stop();
		}
		assert.equal(start(), root);
		assert.equal(fs.readFileSync(join(old, 'owned.json'), 'utf8'), 'mine', '다음에는 옛 경로도 이어진다');
		const aside = fs.readdirSync(root).filter(entry => entry.startsWith('sessionHub-'));
		assert.ok(aside.length && aside.every(entry => fs.existsSync(join(root, entry, 'late'))), '새로 생긴 것은 지우지 않고 치워 둔다');
	});
}

test('옮기다 꺼진 사이 옛 판이 옛 경로에 새 목록을 만들었어도 옮긴 자료로 켠다', t => {
	const { profile, root, start } = fixture(t);
	const old = join(profile, 'sessionHub');
	fs.mkdirSync(join(root, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(root, '.ensemble-sessions-moving'), profile);
	fs.writeFileSync(join(root, 'sessionHub', 'owned.json'), 'mine');
	fs.mkdirSync(old, { recursive: true });
	fs.writeFileSync(join(old, 'owned.json'), 'empty');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(old, 'owned.json'), 'utf8'), 'mine');
	const aside = fs.readdirSync(root).find(entry => entry.startsWith('sessionHub-'));
	assert.equal(fs.readFileSync(join(root, aside, 'owned.json'), 'utf8'), 'empty');
});

test('대상에 빈 폴더만 만들다 꺼졌으면 옛 자리의 자료를 옮긴다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(join(root, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(root, '.ensemble-sessions-moving'), profile);
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'mine');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'mine');
});

test('앙상블 폴더를 옮기면 끊긴 접합점을 새 자리로 다시 잇는다', t => {
	const { profile, root } = fixture(t);
	const before = join(root, '..', 'before');
	const after = join(root, '..', 'after');
	const tasks = join(profile, 'EnsembleTasks');
	const start = home => sessionStorageRoot(profile, join(home, 'Ensemble.exe'), {}, () => {});
	fs.mkdirSync(before);
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'mine');
	fs.mkdirSync(tasks);
	fs.writeFileSync(join(tasks, 'events.jsonl'), 'a');
	assert.equal(keepFolder(join(start(before), 'tasks'), tasks, () => {}), join(before, 'data', 'tasks'));
	fs.renameSync(before, after);
	assert.equal(fs.existsSync(join(profile, 'sessionHub')), false);
	assert.equal(keepFolder(join(start(after), 'tasks'), tasks, () => {}), join(after, 'data', 'tasks'));
	assert.equal(fs.readFileSync(join(profile, 'sessionHub', 'owned.json'), 'utf8'), 'mine');
	assert.equal(fs.readFileSync(join(tasks, 'events.jsonl'), 'utf8'), 'a');
	// 다른 곳을 가리키는 끊긴 링크는 그 드라이브가 잠깐 없는 것일 수 있다.
	const other = join(profile, 'Other');
	fs.symlinkSync(join(root, '..', 'gone'), other, 'junction');
	assert.equal(keepFolder(join(after, 'data', 'other'), other, () => {}), other);
	assert.equal(fs.lstatSync(other).isSymbolicLink(), true);
});

test('시험·리뷰 폴더가 먼저 생겨 있어도 옮긴다', t => {
	const { profile, root, start } = fixture(t);
	fs.mkdirSync(join(root, 'tests', 'AI-1'), { recursive: true });
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'mine');
	assert.equal(start(), root);
	assert.equal(fs.readFileSync(join(root, 'sessionHub', 'owned.json'), 'utf8'), 'mine');
	assert.equal(fs.existsSync(join(root, 'tests', 'AI-1')), true);
});

test('일부만 옮긴 채 켜져도 바깥 저장소를 비울 때 옮긴 자료가 남는다', t => {
	const { profile, root, start } = fixture(t);
	const home = join(root, '..');
	execFileSync('git', ['init', '-q'], { cwd: home });
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(profile, 'sessionHub', 'owned.json'), 'mine');
	fs.writeFileSync(join(profile, 'SessionHubHistory'), '옮기지 못하게 막는 파일');
	fs.mkdirSync(root);
	fs.writeFileSync(join(root, '.ensemble-sessions-moving'), profile);
	assert.equal(start(), profile);
	execFileSync('git', ['clean', '-fdxq', '-e', 'Roaming'], { cwd: home });
	assert.equal(fs.readFileSync(join(profile, 'sessionHub', 'owned.json'), 'utf8'), 'mine');
});

test('곁가지 작업 트리에서 돌면 자료를 옮기지 않는다', t => {
	const { profile, root } = fixture(t);
	const home = join(root, '..');
	const env = { ENSEMBLE_LOCAL_PATCH_DIR: join(home, '.build', 'pc') };
	const exe = join(home, 'node_modules', 'electron', 'dist', 'electron.exe');
	fs.mkdirSync(join(profile, 'sessionHub'), { recursive: true });
	fs.writeFileSync(join(home, '.git'), 'gitdir: C:/x/.git/worktrees/a');
	assert.equal(installFolder(exe, env), undefined);
	assert.equal(sessionStorageRoot(profile, exe, env, () => {}), profile);
	assert.equal(fs.existsSync(root), false);
});

test('자료 폴더를 옮긴 뒤 Claude 의 메모리와 대화는 진짜 경로 이름의 폴더에서 찾는다', async t => {
	const { carryClaudeConversation, carryClaudeMemory, claudeProjectName } = await import('../../.test-out/core/sessionHub/node/agentFolders.js');
	const { profile, root } = fixture(t);
	const from = join(profile, 'sessionHub', 'workspaces');
	const to = join(root, 'sessionHub', 'workspaces');
	const projects = join(profile, 'claude', 'projects');
	const folder = path => join(projects, claudeProjectName(path));
	const put = (path, text) => { fs.mkdirSync(join(path, '..'), { recursive: true }); fs.writeFileSync(path, text); };
	fs.mkdirSync(join(to, 'a'), { recursive: true });
	fs.mkdirSync(profile, { recursive: true });
	fs.symlinkSync(join(root, 'sessionHub'), join(profile, 'sessionHub'), 'junction');
	// CLI 는 접합점을 풀어 새 이름으로 찾는다. 예전 이름의 메모리를 복사해 둔다.
	put(join(folder(join(from, 'a')), 'memory', 'MEMORY.md'), '기억');
	put(join(folder(join(from, 'b')), 'memory', 'MEMORY.md'), '예전');
	put(join(folder(join(to, 'b')), 'memory', 'MEMORY.md'), '새로 쓴 것');
	fs.mkdirSync(join(folder(join(to, 'a')), 'memory'), { recursive: true });
	const logs = [];
	for (let i = 0; i < 2; i++) { carryClaudeMemory(from, to, line => logs.push(line), join(profile, 'claude')); }
	assert.equal(fs.readFileSync(join(folder(join(to, 'a')), 'memory', 'MEMORY.md'), 'utf8'), '기억');
	assert.equal(fs.readFileSync(join(folder(join(to, 'b')), 'memory', 'MEMORY.md'), 'utf8'), '새로 쓴 것');
	assert.equal(fs.readFileSync(join(folder(join(from, 'a')), 'memory', 'MEMORY.md'), 'utf8'), '기억', '원본은 그대로');
	assert.deepEqual(logs, []);
	// 옛 경로로 물어도 사본을 따로 만들지 않고, 폴더를 옮길 때는 이어 쓰던 대화를 가져간다.
	const live = join(folder(join(to, 'a')), 'abc.jsonl');
	put(live, '1');
	assert.equal(await carryClaudeConversation('abc', join(from, 'a'), join(profile, 'claude')), true);
	assert.equal(fs.existsSync(join(folder(join(from, 'a')), 'abc.jsonl')), false);
	put(join(folder(join(from, 'a')), 'abc.jsonl'), '옛 사본');
	fs.utimesSync(join(folder(join(from, 'a')), 'abc.jsonl'), 1, 1);
	const topic = join(profile, 'topic');
	assert.equal(await carryClaudeConversation('abc', topic, join(profile, 'claude')), true);
	assert.equal(fs.readFileSync(join(folder(topic), 'abc.jsonl'), 'utf8'), '1');
});
