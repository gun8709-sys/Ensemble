/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Claude·Codex CLI 자동 업데이트: 언제 올릴지(조건)와, 올릴 때 무엇을 돌리는지.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled } from './helpers.mjs';

const { cliUpdateDue, compareCliVersions, normalizeCliUpdatePolicy, parseCliVersion, CLI_UPDATE_CHECK_MS } = await import(compiled('vs/platform/sessionHub/common/cliUpdate.js'));
const { CliUpdater } = await import(compiled('vs/platform/sessionHub/node/cliUpdater.js'));
const { createAgentEnvironment } = await import(compiled('vs/platform/sessionHub/node/sessionHubAgentProcess.js'));

const at = (hour, minute = 0) => new Date(2026, 11, 13, hour, minute).getTime();

describe('CLI 업데이트 조건', () => {
	test('끄면 올리지 않는다', () => {
		assert.deepEqual(cliUpdateDue({ mode: 'off', hour: 4 }, undefined, at(10), false), { due: false, waiting: '자동 업데이트를 껐습니다' });
	});

	test('idle: 한 시간마다 확인하고, 그 AI 로 일하는 세션이 있으면 기다린다', () => {
		const policy = { mode: 'idle', hour: 4 };
		assert.equal(cliUpdateDue(policy, undefined, at(10), false).due, true);
		assert.equal(cliUpdateDue(policy, at(10), at(10, 30), false).due, false);
		assert.equal(cliUpdateDue(policy, at(10), at(10) + CLI_UPDATE_CHECK_MS, false).due, true);
		const busy = cliUpdateDue(policy, undefined, at(10), true);
		assert.equal(busy.due, false);
		assert.match(busy.waiting, /끝나면/);
	});

	test('daily: 정한 시각이 지나야 하루 한 번, 그때 바쁘면 끝날 때까지 기다린다', () => {
		const policy = { mode: 'daily', hour: 4 };
		assert.equal(cliUpdateDue(policy, undefined, at(3, 59), false).due, false);
		assert.equal(cliUpdateDue(policy, at(1), at(4, 5), false).due, true);
		assert.equal(cliUpdateDue(policy, at(4, 5), at(20), false).due, false, '오늘 이미 봤다');
		assert.equal(cliUpdateDue(policy, at(1), at(9), true).due, false);
		assert.equal(cliUpdateDue(policy, at(1), at(11), false).due, true, '바빠서 미룬 것은 한가해지면 한다');
	});

	test('저장된 값이 이상하면 기본값으로', () => {
		assert.deepEqual(normalizeCliUpdatePolicy({ mode: 'weird', hour: 30 }), { mode: 'idle', hour: 4 });
		assert.deepEqual(normalizeCliUpdatePolicy({ mode: 'daily', hour: 23 }), { mode: 'daily', hour: 23 });
	});

	test('버전 읽기와 비교', () => {
		assert.equal(parseCliVersion('2.1.330 (Claude Code)'), '2.1.330');
		assert.equal(parseCliVersion('codex-cli 0.177.3\n'), '0.177.3');
		assert.ok(compareCliVersions('2.1.346', '2.1.330') > 0);
		assert.ok(compareCliVersions('0.177.3', '0.177.3') === 0);
		assert.ok(compareCliVersions('1.0.0', '1.0.0-beta.1') > 0);
		assert.ok(compareCliVersions('0.99.0', '0.177.3') < 0);
	});

	test('앙상블이 띄우는 CLI 는 스스로 올리지 않는다', () => {
		assert.equal(createAgentEnvironment({}).DISABLE_AUTOUPDATER, '1');
	});
});

/** 가짜 CLI: 부른 명령을 적고, 정해 둔 답을 돌려준다. */
function fakeCli(versions, latest, { installCode = 0, installStderr = 'npm error code EBUSY', installNoop = false, gate } = {}) {
	const calls = [];
	let current = { claude: versions.claude, codex: versions.codex };
	const run = async (command, args, _timeout, env) => {
		calls.push({ command, args: [...args], env });
		const ok = stdout => ({ code: 0, stdout, stderr: '' });
		if (args[0] === '--version') {
			return ok(command === 'claude' ? `${current.claude} (Claude Code)` : `codex-cli ${current.codex}`);
		}
		if (command === 'claude' && args[0] === 'update') {
			current.claude = latest.claude;
			return ok('Successfully updated');
		}
		if (command === 'npm' && args[0] === 'view') {
			await gate?.('view');
			return ok(`${latest.codex}\n`);
		}
		if (command === 'npm' && args[0] === 'install') {
			await gate?.('install');
			if (installCode) {
				return { code: installCode, stdout: '', stderr: installStderr };
			}
			if (!installNoop) {
				current.codex = latest.codex;
			}
			return ok('changed 1 package');
		}
		throw new Error(`모르는 명령 ${command} ${args.join(' ')}`);
	};
	return { calls, run, resolve: async name => name };
}

function updater(cli, busy = () => false, extra = {}) {
	let changes = 0;
	const instance = new CliUpdater({ log: () => undefined, busy, changed: () => changes++, run: cli.run, resolve: cli.resolve, ...extra });
	return { instance, changes: () => changes };
}

/** 가짜 CLI 의 한 단계를 붙들어 두었다가 놓는다. */
function holdAt(step) {
	let release;
	let reached;
	const arrived = new Promise(resolve => { reached = resolve; });
	const held = new Promise(resolve => { release = resolve; });
	return { gate: async name => { if (name === step) { reached(); await held; } }, arrived, release: () => release() };
}

describe('CLI 올리기', () => {
	test('Claude: claude update 를 스스로 올리지 말라는 표시 없이 돌리고 결과를 남긴다', async () => {
		const cli = fakeCli({ claude: '2.1.330' }, { claude: '2.1.346' });
		const { instance } = updater(cli);
		await instance.updateNow('claude');
		const update = cli.calls.find(call => call.args[0] === 'update');
		assert.ok(update);
		assert.ok('DISABLE_AUTOUPDATER' in update.env && update.env.DISABLE_AUTOUPDATER === undefined);
		const state = instance.states().find(item => item.kind === 'claude');
		assert.equal(state.version, '2.1.346');
		assert.match(state.message, /2\.1\.330 → 2\.1\.346/);
		assert.ok(state.updatedAt);
		assert.equal(state.running, false);
	});

	test('Codex: npm 최신이 같으면 설치하지 않는다', async () => {
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.177.3' });
		const { instance } = updater(cli);
		await instance.updateNow('codex');
		assert.equal(cli.calls.some(call => call.args[0] === 'install'), false);
		assert.match(instance.states().find(item => item.kind === 'codex').message, /최신입니다/);
	});

	test('Codex: 새 버전이면 npm install -g 로 올리고, 실패하면 까닭을 남긴다', async () => {
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.180.0' });
		const { instance } = updater(cli);
		await instance.updateNow('codex');
		assert.deepEqual(cli.calls.find(call => call.args[0] === 'install').args, ['install', '-g', '@openai/codex@latest']);
		assert.match(instance.states().find(item => item.kind === 'codex').message, /0\.177\.3 → 0\.180\.0/);

		const locked = fakeCli({ codex: '0.177.3' }, { codex: '0.180.0' }, { installCode: 1, installStderr: 'npm error code EPERM\nnpm error syscall rename' });
		const second = updater(locked).instance;
		await second.updateNow('codex');
		const state = second.states().find(item => item.kind === 'codex');
		assert.equal(state.failed, true);
		assert.match(state.message, /쓰는 중이거나 권한이 없어 바꾸지 못했습니다: npm error code EPERM/);
	});

	test('Codex: 올리면 알리고(모델 목록을 새로 받게), 바꾸는 단계에서만 새 차례를 붙든다', async () => {
		const hold = holdAt('install');
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.180.0' }, { gate: hold.gate });
		const updated = [];
		const { instance } = updater(cli, () => false, { updated: kind => updated.push(kind) });
		const pending = instance.updateNow('codex');
		await hold.arrived;
		assert.equal(instance.isReplacing('codex'), true);
		let passed = false;
		const waiter = instance.whenIdle('codex').then(() => { passed = true; });
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(passed, false, '설치하는 동안은 기다린다');
		hold.release();
		await pending;
		await waiter;
		assert.equal(instance.isReplacing('codex'), false);
		assert.deepEqual(updated, ['codex']);
	});

	test('Codex: 새 버전 확인(npm view)만 하는 동안은 새 차례를 붙들지 않는다', async () => {
		const hold = holdAt('view');
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.177.3' }, { gate: hold.gate });
		const { instance } = updater(cli);
		const pending = instance.updateNow('codex');
		await hold.arrived;
		assert.equal(instance.states().find(item => item.kind === 'codex').running, true);
		assert.equal(instance.isReplacing('codex'), false);
		await instance.whenIdle('codex');
		hold.release();
		await pending;
	});

	test('Codex: 설치해도 앙상블이 쓰는 codex 가 그대로면 실패로 적고, 같은 버전은 자동으로 다시 설치하지 않는다', async () => {
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.180.0' }, { installNoop: true });
		let time = at(10);
		const { instance } = updater(cli, () => false, { auto: true, now: () => time });
		instance.tick();
		await instance.whenDone('codex');
		let state = instance.states().find(item => item.kind === 'codex');
		assert.equal(state.failed, true);
		assert.match(state.message, /그대로입니다/);
		assert.equal(cli.calls.filter(call => call.args[0] === 'install').length, 1);

		time += CLI_UPDATE_CHECK_MS;
		instance.tick();
		await instance.whenDone('codex');
		state = instance.states().find(item => item.kind === 'codex');
		assert.equal(cli.calls.filter(call => call.args[0] === 'install').length, 1, '자동으로는 다시 설치하지 않는다');
		assert.match(state.message, /자동으로는 다시 하지 않습니다/);

		await instance.updateNow('codex');
		assert.equal(cli.calls.filter(call => call.args[0] === 'install').length, 2, '지금 업데이트는 다시 해 본다');
	});

	test('그 AI 로 일하는 세션이 있으면 지금 업데이트도 거절하고, 주기 확인은 기다림으로 남긴다', async () => {
		const cli = fakeCli({ codex: '0.177.3' }, { codex: '0.180.0' });
		const { instance } = updater(cli, kind => kind === 'codex');
		await assert.rejects(instance.updateNow('codex'), /일하는 세션/);
		instance.tick();
		const state = instance.states().find(item => item.kind === 'codex');
		assert.equal(state.running, false);
		assert.match(state.waiting, /끝나면/);
		assert.equal(cli.calls.length, 0);
	});

	test('주기 확인을 끈 앱(시험 앙상블)에서는 조건만 바꿔도 CLI 를 돌리지 않는다', () => {
		const cli = fakeCli({ claude: '2.1.330' }, { claude: '2.1.346' });
		const { instance } = updater(cli);
		instance.setPolicy('claude', { mode: 'idle', hour: 4 });
		assert.equal(cli.calls.length, 0);
		assert.equal(instance.states().find(item => item.kind === 'claude').running, false);
	});

	test('조건과 지난 결과는 저장했다가 되살린다', async () => {
		const cli = fakeCli({ claude: '2.1.330' }, { claude: '2.1.330' });
		const { instance } = updater(cli);
		instance.setPolicy('claude', { mode: 'daily', hour: 6 });
		await instance.whenDone('claude');
		const restored = new CliUpdater({ log: () => undefined, busy: () => false, changed: () => undefined, run: cli.run, resolve: cli.resolve }, JSON.parse(JSON.stringify(instance.toStored())));
		assert.deepEqual(restored.states().find(item => item.kind === 'claude').policy, { mode: 'daily', hour: 6 });
	});
});
