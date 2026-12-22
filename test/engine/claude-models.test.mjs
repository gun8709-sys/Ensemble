// Claude 모델 목록: CLI 의 initialize 응답을 읽어, 새 모델이 앙상블 수정 없이 선택지에 나타나는지.
// 실제 Claude CLI 는 띄우지 않는다 (목록은 claudeModels 로 넣는다).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compiled, openHub, removeDir, until } from './helpers.mjs';

const claude = await import(compiled('sessionHub/node/claudeModels.js'));
const { ModelCatalog } = await import(compiled('sessionHub/node/codexModels.js'));
const { CliUpdater } = await import(compiled('sessionHub/node/cliUpdater.js'));

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const item = (value, resolvedModel, displayName, supportedEffortLevels = EFFORTS) => ({ value, resolvedModel, displayName, supportedEffortLevels });
const RAW = [
	item('default', 'claude-opus-5-6', 'Default (recommended)'),
	item('opus', 'claude-opus-5-6', 'Opus'),
	item('fable', 'claude-fable-5-2', 'Fable'),
	item('haiku', 'claude-haiku-5-5', 'Haiku'),
	item('sonnet', 'claude-sonnet-5-6', 'Sonnet'),
	item('claude-opus-5-6', 'claude-opus-5-6', 'Opus 5.6'),
	item('claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8', ['low', 'high']),
	{ value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
];
const NEW = [...RAW, item('mythos', 'claude-mythos-6', 'Mythos', [...EFFORTS, 'ultra'])];
const catalogOf = raw => ({ ...claude.parseClaudeModels(raw), at: Date.now() });

async function setup(t, claudeModels, options = {}) {
	const hub = await openHub(undefined, { claudeModels, ...options });
	t.after(async () => { await hub.close(); await removeDir(hub.dir); });
	return hub;
}

test('계열 이름을 높은 것부터 판과 함께 보이고, 같은 판은 거듭 보이지 않는다', () => {
	const catalog = claude.parseClaudeModels(RAW);
	assert.deepEqual(catalog.models.map(model => [model.id, model.label]), [
		['fable', 'Fable 5.2'], ['opus', 'Opus 5.6'], ['sonnet', 'Sonnet 5.6'], ['haiku', 'Haiku 5.5'],
		['claude-opus-4-8', 'Opus 4.8'], ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
	]);
	assert.equal(catalog.defaultModel, 'claude-opus-5-6');
	assert.deepEqual(claude.claudeModelEfforts(catalog)['claude-haiku-4-5-20251001'], [], '생각 깊이를 받지 않는 모델');
	assert.equal(claude.claudeModelEfforts(claude.parseClaudeModels([{ value: 'opus' }])), undefined, '알려 주지 않는 CLI 는 막지 않는다');
	for (const broken of [undefined, {}, [], [null, { value: 3 }]]) {
		assert.equal(claude.parseClaudeModels(broken), undefined);
	}
});

test('목록을 못 받으면 계열 이름 넷과 기본 생각 깊이를 쓴다', async t => {
	const { core } = await setup(t, async () => { throw new Error('응답 없음'); });
	const options = await core.getProviderOptions('claude');
	assert.deepEqual(options.models.map(model => model.id), ['fable', 'opus', 'sonnet', 'haiku']);
	assert.deepEqual(options.efforts.map(effort => effort.id), EFFORTS);
	assert.equal(options.modelEfforts, undefined);
});

test('못 받은 뒤에는 잠시 다시 묻지 않고, 강제로는 다시 받는다', async () => {
	let calls = 0;
	const holder = new ModelCatalog(async () => ++calls === 1 ? undefined : catalogOf(RAW));
	assert.equal(await holder.ensure(), undefined);
	assert.equal(await holder.ensure(), undefined);
	assert.equal(calls, 1);
	assert.ok(await holder.ensure(true));
	assert.equal(calls, 2);
});

test('CLI 를 올리면 새 모델이 선택지에 나타나고, 화면이 새로 받도록 키가 바뀐다', async t => {
	let raw = RAW;
	const { core, dir, agentFor } = await setup(t, async () => catalogOf(raw));
	assert.equal((await core.getProviderOptions('claude')).models.some(model => model.id === 'mythos'), false);
	const before = (await core.getSnapshot()).modelKeys.claude;
	await core.claudeModels.ensure(true);
	assert.equal((await core.getSnapshot()).modelKeys.claude, before, '내용이 같으면 키도 같다');
	raw = NEW;
	core.cliUpdater.options.updated('claude');
	await until(async () => (await core.getSnapshot()).modelKeys.claude !== before, '새 목록');
	const options = await core.getProviderOptions('claude');
	assert.equal(options.models[0].id, 'mythos');
	assert.ok(options.efforts.some(effort => effort.id === 'ultra'), '새 생각 깊이도 보인다');
	assert.deepEqual(options.fallbackModel, { id: 'opus', label: 'Opus 5.6' });
	const session = await core.createSession({ kind: 'claude', cwd: dir, model: 'mythos', effort: 'ultra' });
	await core.sendMessage(session.id, '시작', []);
	assert.deepEqual([agentFor(session.id).options.model, agentFor(session.id).options.effort], ['mythos', 'ultra']);
});

test('도우미: 판을 정한 이름은 지키고, 새 계열은 가장 높게 보아 낮은 세션에서 막는다', async t => {
	const { core, dir } = await setup(t, async () => catalogOf(NEW));
	await core.getProviderOptions('claude');
	const pick = async (model, wanted) => {
		const parent = await core.createSession({ kind: 'claude', cwd: dir, model });
		return core.helperChoice(core.runtimes.get(parent.id), { title: '일', instruction: '일', model: wanted }, []).model;
	};
	assert.equal(await pick('opus', 'claude-opus-4-8'), 'claude-opus-4-8');
	assert.equal(await pick('claude-opus-4-8', 'sonnet'), 'sonnet');
	assert.equal(await pick('claude-opus-4-8', 'fable'), 'claude-opus-4-8', '높은 모델은 맡긴 세션과 같게');
	assert.equal(await pick('opus', 'mythos'), 'opus');
	assert.equal(await pick('mythos', 'mythos'), 'mythos');
	assert.equal(await pick('mythos', 'fable'), 'fable');
});

test('Codex 세션의 도우미에게 등급을 모르는 새 계열을 알아서 맡기지 않는다', async t => {
	const codexModels = async () => ({ at: Date.now(), models: ['large', 'small'].map(id => ({ id, label: id, listed: true, priority: 1, efforts: EFFORTS })) });
	const { core, dir } = await setup(t, async () => catalogOf(NEW), { codexModels });
	await Promise.all([core.getProviderOptions('claude'), core.getProviderOptions('codex')]);
	const parent = await core.createSession({ kind: 'codex', cwd: dir, model: 'large', effort: 'high' });
	const pick = model => core.crossHelperChoice(core.runtimes.get(parent.id), 'claude', { title: '일', instruction: '일', model }, []).model;
	assert.equal(pick(), 'fable');
	assert.equal(pick('mythos'), 'fable');
	assert.equal(pick('claude-opus-4-8'), 'claude-opus-4-8');
});

test('앙상블 밖에서 올린 CLI 도 다음 확인 때 새 목록을 받게 알린다', async () => {
	let version = '2.1.300';
	const updated = [];
	const updater = new CliUpdater({
		log: () => { }, busy: () => false, changed: () => { }, auto: false, updated: kind => updated.push(kind),
		resolve: async name => name, run: async (_command, args) => ({ code: 0, stdout: args[0] === '--version' ? version : '', stderr: '' }),
	});
	await updater.updateNow('claude');
	assert.deepEqual(updated, [], '처음 안 버전은 바뀐 것이 아니다');
	version = '2.1.354';
	await updater.updateNow('claude');
	await updater.updateNow('claude');
	assert.deepEqual(updated, ['claude']);
});

test('도우미 상한은 판까지 본다: 옛 판 세션이 최신 판을 부르지 못하고, 목록에 없는 판은 바꿔치지 않는다', () => {
	const catalog = catalogOf([...NEW, item('zephyr', 'claude-zephyr-1', 'Zephyr')]);
	const within = (wanted, ceiling) => claude.claudeWithin(catalog, wanted, ceiling);
	assert.deepEqual([
		within('opus', 'claude-opus-4-8'), within('haiku', 'claude-haiku-4-5-20251001'), within('claude-opus-4-8', 'opus'),
		within('opus', 'opus'), within('opus', 'claude-opus-5-6'), within('sonnet', 'claude-opus-4-8'), within('mythos', 'fable'),
		within('zephyr', 'mythos'), within('mythos', 'zephyr'), within('mythos', 'mythos'), within('gpt-5', 'opus'), within('opus', undefined),
	], [false, false, true, true, true, true, false, false, false, true, false, false]);
	assert.equal(claude.claudeModelId(catalog, 'Opus 4.8'), 'claude-opus-4-8', '이름표로도 찾는다');
	assert.equal(claude.claudeModelId(catalog, 'CLAUDE-OPUS-4-8'), 'claude-opus-4-8');
	assert.equal(claude.claudeModelId(catalog, 'claude-opus-5-6'), 'opus');
	assert.equal(claude.claudeModelId(catalog, 'claude-opus-4-1'), undefined);
	assert.equal(claude.claudeWithin(undefined, 'opus', 'opus'), true, '목록이 없으면 계열로 본다');
});

test('도우미 생각 깊이: 모르는 깊이는 막고, 모델이 받지 않는 깊이는 상한 아래로 낮춰 알린다', async t => {
	const raw = [
		item('opus', 'claude-opus-5-6', 'Opus', [...EFFORTS, 'extreme']), item('sonnet', 'claude-sonnet-5-6', 'Sonnet', ['high', 'max']),
		item('claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8', ['low', 'high']), { value: 'claude-haiku-4-5', resolvedModel: 'claude-haiku-4-5' },
	];
	const { core, dir } = await setup(t, async () => catalogOf(raw));
	await core.getProviderOptions('claude');
	const parent = await core.createSession({ kind: 'claude', cwd: dir, model: 'opus', effort: 'medium' });
	const pick = task => {
		const notes = [];
		return [core.helperChoice(core.runtimes.get(parent.id), { title: '일', instruction: '일', ...task }, notes), notes.length];
	};
	assert.deepEqual(pick({ effort: 'extreme' }), [{ model: 'opus', effort: 'medium' }, 1]);
	assert.deepEqual(pick({ model: 'claude-opus-4-8' }), [{ model: 'claude-opus-4-8', effort: 'low' }, 1]);
	assert.deepEqual(pick({ model: 'sonnet' }), [{ model: 'opus', effort: 'medium' }, 1], '더 높은 깊이만 받는 모델은 쓰지 않는다');
	assert.deepEqual(pick({ model: 'claude-haiku-4-5' }), [{ model: 'claude-haiku-4-5', effort: undefined }, 1]);
	assert.deepEqual(pick({ model: 'claude-opus-4-8', effort: 'low' }), [{ model: 'claude-opus-4-8', effort: 'low' }, 0]);
});

test('오래된 목록을 다시 받다 실패하면 60초 안에는 다시 띄우지 않고, 강제 받기는 하던 받기 뒤에 다시 받는다', async () => {
	let calls = 0;
	const stale = new ModelCatalog(async () => {
		if (++calls > 1) { throw new Error('응답 없음'); }
		return { ...catalogOf(RAW), at: 0 };
	});
	for (let i = 0; i < 6; i++) {
		assert.ok(await stale.ensure());
		await new Promise(resolve => setImmediate(resolve));
	}
	assert.equal(calls, 2);

	const answers = [RAW, NEW];
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const holder = new ModelCatalog(async () => { const raw = answers.shift(); await gate; return catalogOf(raw); });
	assert.equal(await holder.ensure(false, 20), undefined, '늦으면 기다리지 않는다');
	const forced = holder.ensure(true);
	release();
	assert.equal((await forced).models[0].id, 'mythos');
});

test('모델을 따로 고르지 않은 도우미도 실제로 쓸 모델이 받는 깊이로 맞추고, 만든 뒤에도 그대로다', async t => {
	const { core, dir } = await setup(t, async () => catalogOf(RAW));
	await core.getProviderOptions('claude');
	const run = async (model, liveModel) => {
		const parent = await core.createSession({ kind: 'claude', cwd: dir, model });
		const runtime = core.runtimes.get(parent.id);
		Object.assign(runtime.record, { effort: 'medium', liveModel });
		const notes = [];
		const started = await core.startHelper(runtime, { title: '일', instruction: '일' }, notes);
		const { model: given, effort } = started.runtime.record;
		return [given, effort, notes.length];
	};
	core.helperKind = kind => kind;
	assert.deepEqual(await run('claude-opus-4-8'), ['claude-opus-4-8', 'low', 1]);
	assert.deepEqual(await run(undefined, 'claude-opus-4-8'), [undefined, 'low', 1]);
	assert.deepEqual(await run('opus'), ['opus', 'medium', 0]);
});

test('목록이 없으면 판을 정한 상한 위로 최신 판을 주지 않는다', () => {
	assert.equal(claude.claudeWithin(undefined, 'opus', 'claude-opus-4-8'), false);
	assert.equal(claude.claudeWithin(undefined, 'sonnet', 'claude-opus-4-8'), true);
	assert.equal(claude.claudeModelId(undefined, 'claude-opus-4-8'), undefined);
});

test('모델을 고르지 않은 도우미의 깊이는 다른 폴더의 최근 세션이 아니라 맡긴 세션의 실제 모델로 맞춘다', async t => {
	for (const [mine, other, expected] of [
		['claude-opus-4-8', 'claude-opus-5-6', ['low', 1]],
		['claude-opus-5-6', 'claude-opus-4-8', ['medium', 0]],
		['claude-opus-5-6[1m]', 'claude-opus-4-8', ['medium', 0]],
	]) {
		const { core, dir } = await setup(t, async () => catalogOf(RAW));
		await core.getProviderOptions('claude');
		core.helperKind = kind => kind;
		const add = async (cwd, liveModel, lastActivityAt) => {
			const { id } = await core.createSession({ kind: 'claude', cwd });
			const runtime = core.runtimes.get(id);
			Object.assign(runtime.record, { effort: 'medium', liveModel, lastActivityAt });
			return runtime;
		};
		const parent = await add(dir, mine, 1000);
		await add(undefined, other, 2000);
		assert.equal((await core.getProviderOptions('claude')).fallbackModel.id, other === 'claude-opus-5-6' ? 'opus' : other, '기본 모델 짐작은 최근 세션을 따른다');
		const notes = [];
		const started = await core.startHelper(parent, { title: '일', instruction: '일' }, notes);
		assert.deepEqual([started.runtime.record.effort, notes.length], expected, mine);
	}
});

test('목록이 없어도 고르지 않은 세션의 실제 판보다 새 판을 도우미에게 주지 않는다', async t => {
	const { core, dir } = await setup(t, async () => undefined);
	const parent = await core.createSession({ kind: 'claude', cwd: dir });
	const runtime = core.runtimes.get(parent.id);
	runtime.record.liveModel = 'claude-opus-4-8';
	const pick = model => core.helperChoice(runtime, { title: '일', instruction: '일', model }, []).model;
	assert.equal(pick('opus'), undefined);
	assert.equal(pick('sonnet'), 'sonnet');
});

test('Codex 세션의 Claude 도우미도 깊이를 받지 않는 모델에는 깊이를 넘기지 않는다', async t => {
	const codexModels = async () => ({ at: Date.now(), models: ['large', 'small'].map(id => ({ id, label: id, listed: true, priority: 1, efforts: EFFORTS })) });
	const { core, dir, agentFor } = await setup(t, async () => catalogOf(RAW), { codexModels });
	core.helperKind = () => 'claude';
	const parent = await core.createSession({ kind: 'codex', cwd: dir, model: 'large', effort: 'high' });
	const run = async task => {
		const notes = [];
		const { runtime } = await core.startHelper(core.runtimes.get(parent.id), { title: '일', instruction: '일', ...task }, notes);
		await core.sendMessage(runtime.record.id, '시작', []);
		const { model, effort } = agentFor(runtime.record.id).options;
		return [model, effort, notes.length];
	};
	assert.deepEqual(await run({ model: 'claude-haiku-4-5-20251001' }), ['claude-haiku-4-5-20251001', undefined, 0]);
	assert.deepEqual(await run({ model: 'claude-haiku-4-5-20251001', effort: 'low' }), ['claude-haiku-4-5-20251001', undefined, 1], '요청한 깊이를 못 쓰면 알린다');
	assert.deepEqual(await run({ model: 'claude-opus-4-8' }), ['claude-opus-4-8', 'high', 0]);
});
