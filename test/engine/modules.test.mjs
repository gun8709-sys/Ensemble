// 기능 모듈: 붙이고 떼기, 켜고 끄기, 모듈이 없어도 도는 본체.

import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { compiled, delay, MODULE_MANIFESTS, moduleDefinitions, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const { HubModule } = await import(compiled('sessionHub/node/hubModule.js'));
const { HUB_METHODS, MOBILE_METHODS, UPDATE_METHODS } = await import(pathToFileURL(join(repoRoot, '.test-out', 'shared', 'protocol.js')).href);

async function withHub(t, overrides, dir) {
	const hub = await openHub(dir, overrides);
	t.after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});
	await hub.core.ready;
	return hub;
}

const stored = async dir => JSON.parse(await readFile(join(dir, 'sessionHub', 'owned.json'), 'utf8'));
const stateOf = (core, id) => core.snapshot().modules.find(item => item.id === id);

/** 시험용 모듈. 불린 순서를 calls 에 남긴다. */
function fake(id, calls, { requires, fail, busy } = {}) {
	return {
		manifest: { id, title: id, description: '', group: 'work', requires, methods: [`${id}Hello`] },
		create: hub => Object.assign(new class extends HubModule {
			value = '처음';
			restore(saved) { this.value = saved[id] ?? this.value; }
			store() { return { [id]: this.value }; }
			start() { calls.push(`${id} 시작`); if (fail) { throw new Error('일부러 실패'); } }
			busy() { return busy?.(); }
			dispose() { calls.push(`${id} 정리`); }
		}(hub), { [`${id}Hello`]: async () => `${id} 답` }),
	};
}

test('기능 폴더와 목록이 맞고, 화면이 부르는 메서드마다 맡은 곳이 하나씩 있다', async t => {
	const { core } = await withHub(t);
	const folders = (await readdir(join(repoRoot, 'src', 'modules'), { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name);
	assert.deepEqual(MODULE_MANIFESTS.map(item => item.id).sort(), folders.sort());
	const engines = await readFile(join(repoRoot, 'src', 'modules', 'engines.ts'), 'utf8');
	const views = await readFile(join(repoRoot, 'src', 'modules', 'views.ts'), 'utf8');
	for (const id of folders) {
		assert.equal(engines.includes(`'./${id}/engine.js'`), existsSync(join(repoRoot, 'src', 'modules', id, 'engine.ts')), `${id} 의 엔진 등록`);
		assert.equal(views.includes(`'./${id}/view'`), existsSync(join(repoRoot, 'src', 'modules', id, 'view.tsx')), `${id} 의 화면 등록`);
	}
	const bare = core.modules.hub;
	for (const [scope, methods] of [['hub', HUB_METHODS], ['mobile', MOBILE_METHODS], ['update', UPDATE_METHODS]]) {
		const owned = MODULE_MANIFESTS.filter(item => (item.scope ?? 'hub') === scope).flatMap(item => item.methods ?? []);
		assert.equal(new Set(owned).size, owned.length, '한 메서드를 두 기능이 맡지 않는다');
		for (const name of owned) {
			assert.ok(methods.includes(name), `${scope}.${name} 은(는) 화면이 부를 수 있어야 한다`);
		}
		for (const name of scope === 'hub' ? methods : []) {
			assert.notEqual(name in bare, owned.includes(name), `hub.${name} 을(를) 맡은 곳이 하나여야 한다`);
		}
	}
	for (const { manifest, create } of moduleDefinitions()) {
		const api = create(bare).api;
		for (const name of (manifest.scope ?? 'hub') === 'hub' ? manifest.methods ?? [] : []) {
			assert.equal(typeof api[name], 'function', `${manifest.id}.${name}`);
		}
	}
});

test('기능이 하나도 없어도 세션을 만들고 대화하고 일감을 남긴다', async t => {
	const { core, agentFor, logs } = await withHub(t, { modules: [] });
	const session = await core.createSession({ kind: 'claude', issueKey: 'AI-1' });
	await core.sendMessage(session.id, '로그인 화면을 고쳐 주세요', []);
	const agent = await until(() => agentFor(session.id), '에이전트를 띄움');
	await until(() => agent.sent.length, '지시를 받음');
	assert.ok(!/session-chat|도우미 세션/.test(agent.options.instructions));
	assert.equal(agent.options.busServer, undefined);
	await agent.reply('고쳤습니다.\n\n화면 없음: 시험');
	await untilSettled(core, session.id);
	assert.ok((await core.getHistory(session.id)).some(entry => entry.type === 'assistant' && entry.text.includes('고쳤습니다')));
	assert.equal((await core.getTasks()).length, 1);
	assert.deepEqual(core.snapshot().modules, []);
	assert.deepEqual(logs.filter(line => /오류|실패/.test(line)), []);
});

test('기능을 모두 끄고 켜도 세션이 그대로 돌고, 끈 기능은 까닭을 알리며 거절한다', async t => {
	const { core, agentFor, dir } = await withHub(t);
	const session = await core.createSession({ kind: 'claude' });
	for (const { id } of MODULE_MANIFESTS) {
		await core.setModule(id, false, true);
	}
	assert.ok(core.snapshot().modules.every(item => !item.on));
	await assert.rejects(async () => core.service.dispatch('일'), /'알아서 맡기기' 기능이 꺼져 있습니다/);
	await core.sendMessage(session.id, '확인해 주세요', []);
	const agent = await until(() => agentFor(session.id), '에이전트를 띄움');
	await until(() => agent.sent.length, '지시를 받음');
	assert.equal(agent.options.env.SESSION_CHAT_HIDE_TOOLS, 'request_helpers');
	await agent.reply('확인했습니다.');
	await untilSettled(core, session.id);
	await until(async () => Object.values((await stored(dir)).modules ?? {}).filter(on => on === false).length === MODULE_MANIFESTS.length, '설정을 저장함');
	for (const { id } of MODULE_MANIFESTS) {
		await core.setModule(id, true, true);
	}
	assert.ok(core.snapshot().modules.every(item => item.on && !item.error));
	assert.equal((await core.service.dispatch('새 일을 시작해 주세요')).route !== undefined, true);
});

test('끈 기능과 그 설정은 앙상블을 다시 켜도 남고, 다시 켜면 돌아온다', async t => {
	const first = await openHub();
	await first.core.setUsageRouting({ margin: 30 });
	await first.core.setModule('usage-routing', false);
	assert.equal(first.core.snapshot().usageRouting.enabled, false);
	await first.close();
	const { core, dir } = await withHub(t, {}, first.dir);
	assert.equal(stateOf(core, 'usage-routing').on, false);
	assert.equal((await stored(dir)).usageRouting.margin, 30);
	await core.setModule('usage-routing', true);
	assert.equal(core.snapshot().usageRouting.margin, 30);
});

test('다른 기능이 쓰는 기능은 함께 끄기로 했을 때만 끄고, 켤 때도 필요한 것을 함께 켠다', async t => {
	const { core } = await withHub(t);
	await assert.rejects(core.setModule('bus', false), /'도우미 세션'|'리뷰어 지정'/);
	assert.ok(stateOf(core, 'bus').on);
	await core.setModule('bus', false, true);
	assert.deepEqual(['bus', 'helpers', 'reviewer'].map(id => stateOf(core, id).on), [false, false, false]);
	await assert.rejects(core.setModule('helpers', true), /'세션 버스' 기능을 먼저 켜야/);
	await core.setModule('helpers', true, true);
	assert.deepEqual(['bus', 'helpers', 'reviewer'].map(id => stateOf(core, id).on), [true, true, false]);
	await assert.rejects(core.setModule('없는-기능', true), /없는 기능/);
});

test('쓰는 중인 기능은 끄지 않는다', async t => {
	const { core } = await withHub(t);
	const session = await core.createSession({ kind: 'claude', name: '검토 담당' });
	await core.updateSession(session.id, { reviewer: { role: '코드 리뷰', scope: '코드 작업' } });
	await assert.rejects(core.setModule('bus', false, true), /리뷰어로 지정한 세션이 있어 끌 수 없습니다.*검토 담당/);
	assert.ok(['bus', 'helpers', 'reviewer'].every(id => stateOf(core, id).on), '하나도 끄지 않는다');
	await core.updateSession(session.id, { reviewer: null });
	await core.setModule('reviewer', false);
	await assert.rejects(core.updateSession(session.id, { reviewer: { role: '코드 리뷰', scope: '코드 작업' } }), /꺼져 있습니다/);
});

test('버스를 끄면 work_status 로 알린 단계가 남아 있어도 일감을 마치고, 할 일 목록의 단계는 그대로 본다', async t => {
	const { core, agentFor } = await withHub(t, { limitCheckMs: 30, taskNudgeMs: 60, taskIdleFinishMs: 60 });
	const steps = [['하나', 'completed', 'done'], ['둘', 'in_progress', 'active']];
	const start = async (name, rawInput) => {
		const session = await core.createSession({ kind: 'claude' });
		await core.sendMessage(session.id, '일해 주세요', []);
		agentFor(session.id).emit({ type: 'tool-start', id: 'w', name, title: '알림', rawInput });
		return session.id;
	};
	const told = await start('mcp__session-chat__work_status', { task: '일', alias: '알린 일감', steps: steps.map(([text, , status]) => ({ text, status })) });
	const listed = await start('TodoWrite', { todos: steps.map(([content, status]) => ({ content, status, activeForm: content })) });
	await core.setModule('bus', false, true);
	for (const id of [told, listed]) {
		await agentFor(id).reply('여기까지 했습니다.\n\n화면 없음: 시험');
	}
	await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === listed).state === 'busy', '할 일 목록이 남은 세션은 이어서 하라고 부름');
	await until(async () => (await core.getTasks()).some(task => task.title === '알린 일감' && task.status === 'review'), '검토로 옮김');
	assert.ok(!(await core.getReports(20, true)).some(report => report.kind === 'failed'));
	assert.doesNotMatch(agentFor(listed).options.instructions, /work_status/);
});

test('지시문이 달라지는 기능을 바꾸면 쉬는 세션은 바로, 일하는 세션은 차례가 끝난 뒤 다시 띄운다', async t => {
	const { core, agentFor } = await withHub(t);
	const session = await core.createSession({ kind: 'claude' });
	await core.sendMessage(session.id, '첫 일', []);
	const first = await until(() => agentFor(session.id), '에이전트를 띄움');
	await until(() => first.sent.length, '지시를 받음');
	await core.setModule('style', false);
	assert.ok(first.alive, '일하는 세션은 바로 끄지 않는다');
	await first.reply('끝냈습니다.\n\n화면 없음: 시험');
	await untilSettled(core, session.id);
	await core.sendMessage(session.id, '이어서', []);
	const second = await until(() => agentFor(session.id) !== first && agentFor(session.id), '새로 띄움');
	assert.match(second.options.instructions, /일반 대화처럼 자연스럽게/);
});

test('한 기능이 시작에 실패하면 그것과 그것이 필요한 기능만 떼고 나머지는 돈다', async t => {
	const calls = [];
	const { core, logs } = await withHub(t, { modules: [fake('top', calls, { requires: ['broken'] }), fake('broken', calls, { fail: true }), fake('fine', calls)] });
	assert.deepEqual(core.snapshot().modules, [
		{ id: 'broken', on: false, error: '일부러 실패' }, { id: 'top', on: false, error: undefined }, { id: 'fine', on: true, error: undefined },
	]);
	assert.equal(await core.service.fineHello(), 'fine 답');
	await assert.rejects(async () => core.service.brokenHello(), /꺼져 있습니다/);
	assert.ok(logs.some(line => line.includes('broken')));
});

test('켜지 못했으면 켜 달라고 한 쪽에 까닭을 알린다', async t => {
	const calls = [];
	const { core } = await withHub(t, { modules: [fake('broken', calls, { fail: true }), fake('top', calls, { requires: ['broken'] }), fake('fine', calls)] });
	await assert.rejects(core.setModule('broken', true), /일부러 실패/);
	await assert.rejects(core.setModule('top', true, true), /일부러 실패/);
	assert.deepEqual(['broken', 'top'].map(id => stateOf(core, id).on), [false, false]);
	await core.setModule('broken', false);
	await core.setModule('fine', false);
	await core.setModule('fine', true);
	assert.ok(stateOf(core, 'fine').on, '다른 기능은 앞의 실패와 상관없이 켜진다');
});

test('이름이 겹치거나 서로를 필요로 하는 모듈은 붙이지 않는다', async () => {
	await assert.rejects(openHub(undefined, { modules: [fake('a', []), fake('a', [])] }), /이름이 겹칩니다/);
	await assert.rejects(openHub(undefined, { modules: [fake('a', [], { requires: ['b'] }), fake('b', [], { requires: ['a'] })] }), /서로를 필요로/);
	await assert.rejects(openHub(undefined, { modules: [fake('a', [], { requires: ['b'] })] }), /없는 기능/);
});

test('없앤 기능의 설정과 켜고 끈 값은 저장해도 지워지지 않는다', async t => {
	const calls = [];
	const first = await openHub(undefined, { modules: [fake('one', calls), fake('two', calls)] });
	await first.core.ready;
	await first.core.setModule('two', false);
	await first.close();
	const path = join(first.dir, 'sessionHub', 'owned.json');
	const saved = JSON.parse(await readFile(path, 'utf8'));
	await writeFile(path, JSON.stringify({ ...saved, two: '남길 값' }));
	const second = await openHub(first.dir, { modules: [fake('one', calls)] });
	await second.core.createSession({ kind: 'claude' });
	await second.close();
	const { core } = await withHub(t, { modules: [fake('one', calls), fake('two', calls)] }, first.dir);
	assert.equal(stateOf(core, 'two').on, false);
	await core.setModule('two', true);
	assert.equal((await stored(first.dir).catch(() => ({}))).two ?? core.modules.saved.two, '남길 값');
	await delay(0);
});

test('시험·리뷰 폴더를 만들어 두고 세션에 알린다. 끄면 알리지 않는다', async t => {
	const { core, dir, agentFor } = await withHub(t);
	const start = async (options, name) => {
		const session = await core.createSession({ kind: 'claude', name });
		if (options) { await core.updateSession(session.id, options); }
		await core.sendMessage(session.id, '시작', []);
		return (await until(() => agentFor(session.id), '에이전트를 띄움')).options;
	};
	const plain = await start();
	assert.deepEqual(plain.folders, [join(dir, 'tests'), join(dir, 'reviews')]);
	assert.ok(plain.folders.every(folder => existsSync(folder)));
	assert.ok(plain.instructions.includes(join(dir, 'tests', '<일감 번호나 이름>')));
	const reviewer = await start({ reviewer: { role: '검토', scope: '모두' } }, '코드: 리뷰어');
	assert.ok(reviewer.instructions.includes(join(dir, 'reviews', '코드 리뷰어', '<리뷰 이름>')));
	await core.setModule('work-folders', false);
	const off = await start();
	assert.deepEqual(off.folders, []);
	assert.ok(!off.instructions.includes(join(dir, 'tests')));
	assert.equal(core.snapshot().workFolders, undefined);
});

test('일감 챙기기를 껐다 켜면 꺼 둔 동안 세워 둔 일감은 깨우지 않고, 켠 뒤에 받은 지시부터 챙긴다', async t => {
	const { core, agentFor } = await withHub(t, { limitCheckMs: 0, taskNudgeMs: 100, taskIdleFinishMs: 0 });
	const stopHalfway = async name => {
		const session = await core.createSession({ kind: 'claude', name });
		await core.sendMessage(session.id, `${name} 일을 해 줘`, []);
		const agent = agentFor(session.id);
		agent.emit({ type: 'tool-start', id: `w-${name}`, name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: name, steps: [{ text: '하나', status: 'done' }, { text: '둘', status: 'pending' }] } });
		const key = await until(() => core.runtimes.get(session.id).record.issueKey, '일감이 생김');
		await agent.reply('하나만 했습니다.');
		await untilSettled(core, session.id);
		return key;
	};
	await core.setModule('duty', false);
	await stopHalfway('꺼 둔 동안');
	await delay(5);
	await core.setModule('duty', true);
	await delay(5);
	const later = await stopHalfway('켠 뒤');
	assert.deepEqual(await core.pushUnfinishedTasks(Date.now() + 60_000), [later]);
});

test('세션 자료를 읽지 못해도 휴대폰 연결과 업데이트는 켜고, 꺼 둔 것은 켜지 않는다', async t => {
	const calls = [];
	const apart = id => { const item = fake(id, calls); return { ...item, manifest: { ...item.manifest, scope: id } }; };
	const dir = (await openHub(undefined, { modules: [] }).then(async hub => { await hub.core.ready; await hub.core.createSession({ kind: 'claude' }); await hub.close(); return hub; })).dir;
	const path = join(dir, 'sessionHub', 'owned.json');
	const before = JSON.stringify({ ...await stored(dir), modules: { update: false } });
	await writeFile(path, before);
	const broken = join(dir, '폴더가 아닌 것');
	await writeFile(broken, '');
	const hub = await openHub(dir, { historyDir: broken, modules: [fake('plain', calls), apart('mobile'), apart('update')] });
	t.after(async () => {
		await hub.close();
		await removeDir(dir);
	});
	await assert.rejects(hub.core.ready);
	await delay(0);
	assert.deepEqual(calls.filter(call => call.endsWith('시작')), ['mobile 시작']);
	assert.equal(await hub.core.modules.method('mobile', 'mobileHello')(), 'mobile 답');
	assert.ok(hub.logs.some(line => line.includes('세션 자료를 읽지 못했습니다')));
	await hub.close();
	assert.equal(await readFile(path, 'utf8'), before, '읽지 못한 자료를 덮어쓰지 않는다');
});

test('저장된 설정을 읽지 못한 기능과 그것이 필요한 기능의 설정을 기본값으로 덮지 않는다', async t => {
	const calls = [];
	const broken = fake('base', calls);
	const hurt = { ...broken, create: hub => Object.assign(broken.create(hub), { restore() { throw new Error('일부러 실패'); } }) };
	const first = await openHub(undefined, { modules: [fake('base', calls), fake('top', calls, { requires: ['base'] })] });
	await first.core.createSession({ kind: 'claude' });
	await first.close();
	const path = join(first.dir, 'sessionHub', 'owned.json');
	await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), base: '내 설정 1', top: '내 설정 2' }));
	const { core, dir } = await withHub(t, { modules: [hurt, fake('top', calls, { requires: ['base'] })] }, first.dir);
	core.saveNow();
	assert.deepEqual([(await stored(dir)).base, (await stored(dir)).top], ['내 설정 1', '내 설정 2']);
});

test('시작하지 못한 기능을 다시 켜면 그 때문에 떨어졌던 기능도 돌아온다. 사용자가 끈 것은 그대로 둔다', async t => {
	const calls = [];
	let fail = true;
	const base = fake('base', calls);
	const { core } = await withHub(t, { modules: [
		{ ...base, create: hub => Object.assign(base.create(hub), { start() { if (fail) { throw new Error('일부러 실패'); } } }) },
		fake('top', calls, { requires: ['base'] }), fake('mine', calls, { requires: ['base'] }),
	] });
	assert.deepEqual(core.snapshot().modules.map(item => item.on), [false, false, false]);
	await core.setModule('mine', false);
	fail = false;
	await core.setModule('base', true);
	assert.deepEqual(['base', 'top', 'mine'].map(id => stateOf(core, id).on), [true, true, false]);
});

test('도우미를 띄우는 중에는 도우미 기능을 끄지 않는다', async t => {
	let measured;
	const { core, agentFor, agents } = await withHub(t, { limitCheckMs: 0, resources: () => new Promise(resolve => { measured = () => resolve({ cpu: 0.1, memory: 0.3, cores: 8, totalMemory: 16 * 1024 ** 3 }); }) });
	core.providers.getAll = () => [{ kind: 'claude', label: 'Claude', installed: true, loggedIn: true }];
	const session = await core.createSession({ kind: 'claude' });
	await core.sendMessage(session.id, '큰 일을 해 줘', []);
	const agent = await until(() => agentFor(session.id), '에이전트를 띄움');
	agent.emit({ type: 'tool-start', id: 'h', name: 'mcp__session-chat__request_helpers', title: '도우미', rawInput: { tasks: [{ title: '조각', instruction: '하세요' }] } });
	await until(() => measured, '자원을 재는 중');
	await assert.rejects(core.setModule('helpers', false), /도우미를 띄우는 중/);
	measured();
	const helper = await until(() => agents.find(item => item !== agent && item.sent.length), '도우미가 뜸');
	await agent.reply('기다립니다.');
	await helper.reply('조각을 끝냈습니다.');
	await until(() => agents.some(item => item.options.sessionId === session.id && item.sent.some(({ text }) => text.includes('[도우미 결과]'))), '결과를 받음');
	await until(() => core.setModule('helpers', false).then(() => true, () => false), '이제 꺼짐');
});

test('긴축재정이 켜진 채 기능을 꺼도 긴축 모델을 지금 모델로 보이지 않는다', async t => {
	const { core, agentFor } = await withHub(t);
	core.economy = { enabled: true, claude: { model: 'haiku' } };
	const session = await core.createSession({ kind: 'claude' });
	await core.sendMessage(session.id, '확인해 주세요', []);
	const agent = await until(() => agentFor(session.id), '에이전트를 띄움');
	agent.emit({ type: 'init', providerSessionId: 'p', model: 'claude-haiku-5-5' });
	await agent.reply('확인했습니다.');
	await untilSettled(core, session.id);
	await core.setModule('economy', false);
	assert.equal((await core.getSnapshot()).sessions[0].modelInUse, undefined);
	assert.equal(core.claudeFallback().id, undefined);
});

test('결과 화면을 더 달라고 한 차례가 도는 동안에는 결과 화면 받기를 끄지 않는다', async t => {
	const { core, agentFor } = await withHub(t, { limitCheckMs: 0, askEvidence: undefined });
	const session = await core.createSession({ kind: 'claude' });
	await core.sendMessage(session.id, '단추를 고쳐 줘', []);
	const agent = agentFor(session.id);
	agent.emit({ type: 'tool-start', id: 'w', name: 'mcp__session-chat__work_status', title: '작업 알림', rawInput: { task: '단추 고치기', steps: [{ text: '고침', status: 'done' }] } });
	await until(() => core.runtimes.get(session.id).record.issueKey, '일감이 생김');
	await agent.reply('단추를 고쳤습니다.');
	await until(() => agent.sent.length === 2, '결과 화면을 더 달라고 함');
	await assert.rejects(core.setModule('evidence', false), /결과 화면을 기다리는/);
	await agent.reply('화면 없음: 글자만 고침');
	await until(async () => (await core.getReports(10)).some(report => !report.quiet && /단추를 고쳤습니다/.test(report.body ?? report.text)), '완료 보고에 한 일이 남음');
	await core.setModule('evidence', false);
	assert.equal(stateOf(core, 'evidence').on, false);
});
