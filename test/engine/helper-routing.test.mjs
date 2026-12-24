import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHub, removeDir } from './helpers.mjs';

const catalog = async () => ({
	at: Date.now(),
	models: ['large', 'regular', 'small', 'tiny'].map(id => ({
		id, label: id, listed: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium',
	})),
});

async function setup(t, options = {}) {
	const hub = await openHub(undefined, { codexModels: catalog, ...options });
	t.after(async () => { await hub.close(); await removeDir(hub.dir); });
	return hub;
}

const task = { title: '검증', instruction: '확인하세요' };

for (const [kind, target, model, permissionMode, expectedModel, permission] of [
	['claude', 'codex', 'sonnet', 'plan', 'small', 'read-only'],
	['codex', 'claude', 'regular', 'read-only', 'opus', 'plan'],
]) {
	test(`${kind} → ${target} 지정 시 모델과 생각 상한, 읽기 권한 유지`, async t => {
		const { core, dir, agentFor } = await setup(t);
		const parent = await core.createSession({ kind, cwd: dir, model, effort: 'medium', permissionMode });
		await core.sendMessage(parent.id, '검토', []);
		await core.grantHelpers(core.runtimes.get(parent.id), { tasks: [{ ...task, kind: target, model: target === 'codex' ? 'large' : 'fable', effort: 'high' }] });
		const helper = (await core.getSnapshot()).sessions.find(item => item.helperOf === parent.id);
		assert.deepEqual([helper.kind, helper.model, helper.effort, helper.permissionMode, helper.cwd],
			[target, expectedModel, 'medium', permission, dir]);
		assert.equal(agentFor(helper.id).options.kind, target);
	});
}

test('사용량 우선순위, 명시한 AI, 자동 배정 제외, 미설치·로그아웃·소진', async t => {
	const { core } = await setup(t);
	await core.getSnapshot();
	const status = (kind, usedPercent) => ({ kind, label: kind, installed: true, loggedIn: true, limits: { windows: [{ id: 'primary', usedPercent }] } });
	const claude = status('claude', 90);
	const codex = status('codex', 10);
	core.providers.getAll = () => [claude, codex];
	const pick = kind => core.helperKind('claude', { ...task, kind }, []);
	assert.equal(pick(), 'codex');
	assert.equal(pick('claude'), 'claude', '보호 기준과 같으면 잔량 차이보다 명시한 AI가 우선');
	claude.limits.windows[0].usedPercent = 91;
	assert.equal(pick('claude'), 'codex', '보호 기준 미만이면 명시해도 다른 AI에 맡긴다');
	const replacing = core.cliUpdater.isReplacing;
	core.cliUpdater.isReplacing = kind => kind === 'codex';
	assert.equal(pick('claude'), 'claude', '다른 AI가 업데이트 중이면 남은 AI를 쓴다');
	core.cliUpdater.isReplacing = replacing;
	claude.limits.windows[0].usedPercent = 10;
	codex.limits.windows[0].usedPercent = 91;
	assert.equal(pick('codex'), 'claude', 'Codex도 같은 보호 기준을 따른다');
	claude.limits.windows[0].usedPercent = 91;
	codex.limits.windows[0].usedPercent = 10;
	await core.setUsageRouting({ enabled: false });
	assert.equal(pick(), 'claude');
	assert.equal(pick('codex'), 'codex');
	await core.setUsageRouting({ excluded: ['codex'] });
	assert.equal(pick('codex'), 'claude');
	await core.setUsageRouting({ excluded: [] });
	codex.installed = false;
	assert.equal(pick('codex'), 'claude');
	codex.installed = true;
	codex.loggedIn = false;
	assert.equal(pick('codex'), 'claude');
	claude.limits.windows[0].usedPercent = 100;
	assert.throws(() => pick(), /배정 가능한 AI/);
});

test('자원 대기 후 kind를 유지하고 변경된 제외 설정도 적용한다', async t => {
	const pc = { cpu: 0.99, memory: 0.2, cores: 12, totalMemory: 32 * 1024 ** 3 };
	const { core, dir } = await setup(t, { resources: async () => pc });
	const parent = await core.createSession({ kind: 'claude', cwd: dir, model: 'opus' });
	await core.sendMessage(parent.id, '검토', []);
	const runtime = core.runtimes.get(parent.id);
	await core.grantHelpers(runtime, { tasks: [{ ...task, kind: 'codex', model: 'opus' }, { ...task, title: '정리', kind: 'claude' }] });
	assert.deepEqual(runtime.record.helperQueue.map(item => item.kind), ['codex', 'claude']);
	await core.setUsageRouting({ excluded: ['claude'] });
	pc.cpu = 0.1;
	assert.equal(await core.pumpHelperQueue(), 2);
	const helpers = (await core.getSnapshot()).sessions.filter(item => item.helperOf === parent.id);
	assert.deepEqual(helpers.map(item => item.kind), ['codex', 'codex']);
	assert.ok(helpers.every(item => item.model === 'regular'));
});

test('한도 해제 전에는 대기열을 보존하고 해제 뒤 한 번만 실행한다', async t => {
	const { core, dir } = await setup(t);
	const parent = await core.createSession({ kind: 'claude', cwd: dir });
	await core.sendMessage(parent.id, '검토', []);
	const window = { id: 'five_hour', usedPercent: 100, resetsAt: Date.now() + 60000 };
	core.providers.getAll = () => [{ kind: 'claude', installed: true, limits: { windows: [window] } }];
	const runtime = core.runtimes.get(parent.id);
	await core.grantHelpers(runtime, { tasks: [task] });
	assert.ok((await core.getReports(undefined, true)).some(report => report.text.includes('사용량 회복 또는 CLI 업데이트를 기다림')));
	assert.equal(await core.pumpHelperQueue(), 0);
	assert.equal(runtime.record.helperQueue.length, 1);
	window.resetsAt = Date.now() - 1;
	assert.equal(await core.pumpHelperQueue(), 1);
	assert.equal(await core.pumpHelperQueue(), 0);
});

for (const [kind, target, model, expected, upper, lower, permission] of [
	['claude', 'codex', 'sonnet', 'small', 'large', 'tiny', 'read-only'],
	['codex', 'claude', 'regular', 'opus', 'fable', 'haiku', 'manual'],
]) {
	test(kind + ' → ' + target + ' 긴축 설정은 실행 모델·생각 상한과 수동 권한을 높이지 않는다', async t => {
		const { core, dir, agentFor } = await setup(t);
		const parent = await core.createSession({ kind, cwd: dir, model, effort: 'medium', permissionMode: kind === 'claude' ? 'manual' : 'ask' });
		await core.setEconomy({ enabled: true, [target]: { model: upper, effort: 'high' } });
		await core.sendMessage(parent.id, '검토', []);
		const grant = async title => {
			await core.grantHelpers(core.runtimes.get(parent.id), { tasks: [{ ...task, title, kind: target }] });
			const child = (await core.getSnapshot()).sessions.find(item => item.helperOf === parent.id && item.helperTask === title);
			const options = agentFor(child.id).options;
			return [options.model, options.effort, options.permissionMode];
		};
		assert.deepEqual(await grant('상한 확인'), [expected, 'medium', permission]);
		await core.setEconomy({ enabled: true, [target]: { model: lower, effort: 'low' } });
		assert.deepEqual(await grant('절약 확인'), [lower, 'low', permission]);
	});
}

test('다른 AI 도우미는 그 AI 의 새 세션 기본값을 쓰고 제한된 부모의 권한은 넓히지 않는다', async t => {
	const { core, dir } = await setup(t);
	await core.setSessionDefaults('claude', { model: 'opus', effort: 'medium', permissionMode: 'bypassPermissions' });
	await core.setSessionDefaults('codex', { model: 'regular', effort: 'medium', permissionMode: 'auto-review' });
	const grant = async (kind, permissionMode, extra = {}) => {
		const parent = await core.createSession({ kind, cwd: dir, model: kind === 'codex' ? 'large' : 'fable', effort: 'high', permissionMode });
		await core.sendMessage(parent.id, '검토', []);
		await core.grantHelpers(core.runtimes.get(parent.id), { tasks: [{ ...task, kind: kind === 'codex' ? 'claude' : 'codex', ...extra }] });
		const child = (await core.getSnapshot()).sessions.find(item => item.helperOf === parent.id);
		return [child.model, child.effort, child.permissionMode];
	};
	assert.deepEqual(await grant('codex', 'auto-review'), ['opus', 'medium', 'bypassPermissions']);
	assert.deepEqual(await grant('codex', 'auto-review', { model: 'fable', effort: 'high' }), ['opus', 'medium', 'bypassPermissions'], '기본값보다 높이지 않는다');
	assert.deepEqual(await grant('codex', 'full-access', { model: 'haiku', effort: 'low' }), ['haiku', 'low', 'bypassPermissions'], '낮추는 요청은 받는다');
	assert.deepEqual(await grant('codex', 'read-only'), ['opus', 'medium', 'plan']);
	assert.deepEqual(await grant('codex', 'ask'), ['opus', 'medium', 'manual']);
	assert.deepEqual(await grant('codex', 'workspace-write'), ['opus', 'medium', 'manual']);
	assert.deepEqual(await grant('claude', 'bypassPermissions'), ['regular', 'medium', 'auto-review']);
	assert.deepEqual(await grant('claude', 'manual'), ['regular', 'medium', 'read-only']);
});

test('다른 AI 도우미의 저장 권한은 자동 부모를 넓히거나 전체 권한 부모를 승인 대기로 좁히지 않는다', async t => {
	const { core, dir } = await setup(t);
	const grant = async (kind, permissionMode, saved) => {
		const target = kind === 'codex' ? 'claude' : 'codex';
		await core.setSessionDefaults(target, { model: target === 'claude' ? 'opus' : 'regular', effort: 'medium', permissionMode: saved });
		const parent = await core.createSession({ kind, cwd: dir, model: kind === 'codex' ? 'large' : 'fable', effort: 'high', permissionMode });
		await core.sendMessage(parent.id, '검토', []);
		await core.grantHelpers(core.runtimes.get(parent.id), { tasks: [{ ...task, kind: target }] });
		return (await core.getSnapshot()).sessions.find(item => item.helperOf === parent.id).permissionMode;
	};
	for (const [kind, mode, saved, expected] of [
		['claude', 'auto', 'full-access', 'ask'],
		['claude', 'auto', 'workspace-write', 'ask'],
		['claude', 'auto', 'auto-review', 'auto-review'],
		['claude', 'bypassPermissions', 'ask', 'full-access'],
		['claude', 'acceptEdits', 'full-access', 'ask'],
		['claude', 'plan', 'full-access', 'read-only'],
		['codex', 'full-access', 'manual', 'bypassPermissions'],
		['codex', 'full-access', 'auto', 'auto'],
		['codex', 'auto-review', 'manual', 'manual'],
	]) {
		assert.equal(await grant(kind, mode, saved), expected, `${kind} ${mode}, 저장값 ${saved}`);
	}
});

test('저장한 Claude 모델이 사라지면 같은 계열을 쓰고, 받지 않는 깊이는 무시한다', async t => {
	const { core, dir } = await setup(t);
	await core.getSnapshot();
	core.sessionDefaults = { ...core.sessionDefaults, claude: { model: 'claude-opus-4-8', effort: 'medium', permissionMode: 'bypassPermissions' } };
	const parent = await core.createSession({ kind: 'codex', cwd: dir, model: 'large', effort: 'high', permissionMode: 'auto-review' });
	const choose = () => core.crossHelperChoice(core.runtimes.get(parent.id), 'claude', task, []);
	assert.match(choose().model, /opus/);
	core.effortOrder = () => ['high'];
	core.claudeModels = { value: undefined };
	assert.equal(choose().effort, 'high');
});
