// 리소스 제한: PC 리소스가 한도에 가까우면 새 차례를 붙들어 두고 순서대로 시작한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { compiled, delay, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const usage = await import(compiled('sessionHub/common/resourceUsage.js'));
const { ResourceMeter } = await import(compiled('sessionHub/node/resourceMeter.js'));

const sample = (cpu, more = {}) => ({ at: Date.now(), cpu: { percent: cpu, cores: 8 }, memory: { percent: 30, used: 3, total: 10 }, ...more });

/** 시험이 사용량을 정하는 계측기. */
function meter() {
	return {
		running: false,
		start(listener) { this.listener ??= listener; this.running = true; },
		stop() { this.running = false; this.listener = undefined; },
		emit(cpu, more) { this.listener?.(sample(cpu, more)); },
	};
}

async function open(t, dir, extra = {}) {
	const gauge = meter();
	const hub = await openHub(dir, { resourceMeter: gauge, ...extra });
	t.after(async () => { await hub.close(); if (!dir) { await removeDir(hub.dir); } });
	const create = (kind = 'claude') => hub.core.createSession({ kind, cwd: hub.dir });
	const session = async id => (await hub.core.getSnapshot()).sessions.find(item => item.id === id);
	const sent = id => hub.agentFor(id)?.sent.map(item => item.text) ?? [];
	return { ...hub, gauge, create, session, sent };
}

test('종합 사용량은 가장 많이 찬 리소스이고, 튀는 값은 섞어 고르게 한다', () => {
	const now = sample(20, { gpu: { percent: 91 }, disk: { percent: 40, read: 0, write: 0 } });
	assert.deepEqual(usage.busiestResource(now), { key: 'gpu', percent: 91 });
	assert.equal(usage.resourceReason(now), 'GPU 91%');
	const spike = usage.smoothUsage(sample(20), sample(100));
	assert.equal(spike.cpu.percent, 60);
	assert.equal(spike.gpu, undefined);
	assert.equal(usage.resourceDetail({ ...now, network: undefined }, 'network'), '잴 수 없음');
	assert.equal(usage.resourceDetail(sample(1, { disk: { percent: 1, read: 1536 * 1024, write: 512 } }), 'disk'), '읽기 1.5 MB/초 · 쓰기 512 B/초');
});

test('리소스 제한을 끄면 리소스가 차 있어도 바로 시작하고, 켜면 앞선 일이 끝난 뒤 시작한다', async t => {
	const { core, gauge, create, session, sent, agentFor } = await open(t);
	const [a, b, c, d] = [await create(), await create(), await create(), await create()];
	await core.getResources();
	gauge.emit(97);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(d.id, '일 D', []);
	assert.equal(sent(d.id).length, 1, '꺼져 있으면 막지 않는다');
	await agentFor(d.id).reply('끝');
	await untilSettled(core, d.id);

	assert.equal((await core.setThrottle(true)).throttle, true);
	gauge.emit(97);
	await core.sendMessage(b.id, '일 B', []);
	await core.sendMessage(c.id, '일 C', []);
	await core.sendMessage(b.id, '덧붙임', []);
	await delay(30);
	assert.deepEqual([sent(b.id), sent(c.id)], [[], []]);
	assert.deepEqual([(await session(b.id)).state, (await session(b.id)).throttled], ['busy', true]);
	assert.equal((await core.getResources()).waiting, 2);
	const notices = (await core.getHistory(b.id)).filter(entry => entry.type === 'notice' && entry.text.includes('순서를 기다립니다 (CPU 97%)'));
	assert.equal(notices.length, 1);

	await agentFor(a.id).reply('끝');
	await until(() => sent(b.id).length === 2, 'A 가 끝나면 B 를 시작');
	assert.deepEqual(sent(b.id), ['일 B', '덧붙임']);
	assert.equal((await session(b.id)).throttled, undefined);
	await delay(30);
	assert.equal(sent(c.id).length, 0, 'C 는 B 뒤에 선다');

	gauge.emit(82);
	assert.equal(sent(c.id).length, 0, '80% 아래로 내려가야 푼다');
	gauge.emit(60);
	assert.equal(sent(c.id).length, 1, '리소스가 내려가면 함께 시작한다');
});

test('막 시작한 일의 몫을 미리 쳐서 한꺼번에 몰리지 않게 한다', async t => {
	const { core, gauge, create, sent } = await open(t);
	await core.setThrottle(true);
	gauge.emit(70);
	const sessions = [];
	for (let i = 0; i < 6; i++) { sessions.push(await create()); }
	for (const item of sessions) { await core.sendMessage(item.id, '일', []); }
	assert.equal(sessions.filter(item => sent(item.id).length).length, 3, '70% 에 5% 씩 세 개까지');
	await core.setThrottle(false);
	assert.equal(sessions.filter(item => sent(item.id).length).length, 6, '끄면 기다리던 것을 모두 시작한다');
});

test('기다리는 일을 멈추면 에이전트에 넘기지 않고, 다음 말에 함께 넘긴다', async t => {
	const { core, gauge, create, session, sent, agentFor } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.sendMessage(b.id, '먼저 한 일', []);
	await agentFor(b.id).reply('끝');
	await untilSettled(core, b.id);
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '취소할 일', []);
	await core.interrupt(b.id);
	assert.notEqual((await session(b.id)).state, 'busy');
	assert.equal((await session(b.id)).lastActivity, '중단 요청', '멈춘 세션을 기다리는 중이라 적지 않는다');
	assert.deepEqual(sent(b.id), ['먼저 한 일']);
	assert.equal(agentFor(b.id).interrupts, 0);
	gauge.emit(10);
	await core.sendMessage(b.id, '이어서', []);
	assert.match(sent(b.id)[1], /취소할 일[\s\S]*이어서/);
	await agentFor(b.id).reply('끝');
	await untilSettled(core, b.id);
	await core.sendMessage(b.id, '또', []);
	assert.equal(sent(b.id)[2], '또', '한 번 넘긴 글은 되풀이하지 않는다');
});

test('기다리는 세션에서 «멈추고 읽기» 를 누르면 바로 시작한다', async t => {
	const { core, gauge, create, sent, agentFor } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '일 B', []);
	await core.interrupt(b.id, true);
	assert.deepEqual(sent(b.id), ['일 B']);
	assert.equal(agentFor(b.id).interrupts, 0);
});

test('Codex 도 기다리고, 그사이 받은 말은 줄에 서서 다음 차례에 간다', async t => {
	const { core, gauge, create, sent, agentFor } = await open(t);
	const [a, b] = [await create(), await create('codex')];
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '일 B', []);
	await core.sendMessage(b.id, '다음 말', []);
	assert.deepEqual(sent(b.id), []);
	await agentFor(a.id).reply('끝');
	await until(() => sent(b.id).length === 1, 'B 시작');
	assert.match(sent(b.id)[0], /일 B$/);
	await agentFor(b.id).reply('끝');
	await until(() => sent(b.id).length === 2, '다음 말');
	assert.match(sent(b.id)[1], /다음 말$/);
});

test('사용자의 답을 기다리는 세션은 일하는 것으로 세지 않아, 다음 일이 막히지 않는다', async t => {
	const { core, gauge, create, sent, agentFor } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '일 B', []);
	assert.equal(sent(b.id).length, 0);
	agentFor(a.id).requestPermission('p1', 'Bash', { command: 'ls' });
	await delay(20);
	gauge.emit(95);
	assert.equal(sent(b.id).length, 1);
});

test('기다리다 앙상블이 꺼지면 다시 켤 때 받은 지시부터 이어서 하고, 리소스 제한 설정도 남는다', async t => {
	const first = await open(t);
	const { core, gauge, create, dir } = first;
	const [a, b] = [await create(), await create()];
	await core.sendMessage(b.id, '먼저 한 일', []);
	await first.agentFor(b.id).reply('끝');
	await untilSettled(core, b.id);
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '아직 못 전한 일', []);
	assert.equal(first.sent(b.id).length, 1);
	await first.close();

	const again = await open(t, dir);
	assert.equal((await again.core.getSnapshot()).throttle, true);
	assert.equal(again.gauge.running, true);
	await until(() => again.sent(a.id).length + again.sent(b.id).length === 1, '하나만 먼저 이어서 함');
	again.gauge.emit(20);
	await until(() => again.sent(a.id).length && again.sent(b.id).length, '모두 이어서 함');
	assert.match(again.sent(b.id)[0], /받은 지시:[\s\S]*아직 못 전한 일/);
	assert.doesNotMatch(again.sent(a.id)[0], /받은 지시:/);
});

test('리소스가 차 있으면 도우미도 더 띄우지 않는다', async t => {
	const { core, gauge, create } = await open(t);
	const a = await create();
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	assert.equal(core.helperRoom(), 0);
	gauge.emit(50);
	assert.equal(core.helperRoom(), 6, '막 시작한 하나의 몫을 뺀다');
	await core.setThrottle(false);
	assert.equal(core.helperRoom(), undefined);
});

test('기능을 끄면 기다리던 일을 시작하고 재기를 멈춘다', async t => {
	const { core, gauge, create, sent } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	await core.sendMessage(b.id, '일 B', []);
	await core.setModule('resources', false);
	assert.equal(sent(b.id).length, 1);
	assert.equal(gauge.running, false);
	await assert.rejects(core.getResources(), /꺼져 있습니다/);
	assert.equal((await core.getSnapshot()).throttle, false);
	await core.setModule('resources', true);
	assert.equal((await core.getSnapshot()).throttle, true, '켠 설정은 남는다');
});

test('다른 일이 계속 돌아 자리가 나지 않아도, 줄 선 도우미도 10분에 하나씩 시작한다', async t => {
	const { core, gauge, create, sent, agentFor } = await open(t);
	const [a, parent] = [await create(), await create()];
	await core.setThrottle(true);
	gauge.emit(20);
	await core.sendMessage(a.id, '끝나지 않는 일', []);
	await core.sendMessage(parent.id, '나눠서 해', []);
	gauge.emit(97);
	gauge.emit(97);
	await core.grantHelpers(core.runtimes.get(parent.id), { tasks: [{ title: '조각 1', instruction: '하나' }, { title: '조각 2', instruction: '둘' }] });
	const notices = (await core.getHistory(parent.id)).filter(entry => entry.type === 'notice').map(entry => entry.text);
	assert.ok(notices.some(text => /한도\(90%\)에 가까워\(CPU 97%\) 도우미 2개는 줄 세웠습니다/.test(text)), '찬 리소스를 까닭으로 적는다');
	await agentFor(parent.id).reply('도우미를 기다립니다');
	const started = () => [...core.runtimes.values()].filter(runtime => runtime.record.helperOf === parent.id && sent(runtime.record.id).length).length;
	assert.equal(await core.pumpHelperQueue(), 0);

	const clock = Date.now;
	let ahead = 0;
	t.mock.method(Date, 'now', () => clock() + ahead);
	ahead = 9 * 60_000;
	assert.equal(await core.pumpHelperQueue(), 0);
	ahead = 11 * 60_000;
	gauge.emit(97);
	assert.equal(await core.pumpHelperQueue(), 1);
	assert.equal(started(), 1, '띄운 도우미를 다시 붙들지 않는다');
	gauge.emit(97);
	assert.equal(await core.pumpHelperQueue(), 0, '한 번에 하나씩');
	ahead = 22 * 60_000;
	gauge.emit(97);
	assert.equal(await core.pumpHelperQueue(), 1);
	assert.equal(started(), 2);
});

test('기능을 떼는 사이에 연 차례도 붙들린 채 남지 않는다', async t => {
	const { core, gauge, create, sent } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.setThrottle(true);
	gauge.emit(95);
	await core.sendMessage(a.id, '일 A', []);
	const module = core.modules.active.get('resources');
	const stop = module.stop.bind(module);
	module.stop = () => {
		stop();
		queueMicrotask(() => core.sendInPlace(core.runtimes.get(b.id), '그사이 온 일', [], '요청 전달'));
	};
	await core.setModule('resources', false);
	assert.deepEqual(sent(b.id), ['그사이 온 일']);
	assert.equal(core.runtimes.get(b.id).holding, undefined);
});

test('재기를 멈췄다 다시 시작하면 카운터도 바로 다시 잰다. 막힌 PC 와 한 번 빈 값에도 견딘다', { skip: process.platform !== 'win32' }, async t => {
	const children = [];
	let blocked = false;
	t.mock.method(childProcess, 'spawn', () => {
		if (blocked) { throw new Error('spawn UNKNOWN'); }
		const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill() { this.killed = true; } });
		children.push(child);
		return child;
	});
	syncBuiltinESMExports();
	const logs = [];
	const gauge = new ResourceMeter(message => logs.push(message));
	t.after(() => { gauge.stop(); t.mock.restoreAll(); syncBuiltinESMExports(); });
	const first = () => new Promise(resolve => gauge.start(resolve));

	const one = first();
	children[0].stdout.write('{"gpu":{"percent":91},"disk":{"percent":5,"read":0,"write":0}}\n{"disk":{"percent":7,"read":0,"write":0}}\n');
	const now = await one;
	assert.deepEqual([now.gpu?.percent, now.disk?.percent], [91, 7], '한 번 빈 값은 바로 앞 값으로 본다');
	gauge.stop();
	assert.equal(children[0].killed, true);

	const two = first();
	assert.equal(children.length, 2);
	children[1].stdout.write('{"disk":{"percent":3,"read":0,"write":0}}\n{"disk":{"percent":4,"read":0,"write":0}}\n');
	assert.equal((await two).gpu, undefined, '계속 비면 잴 수 없는 것이다');
	gauge.stop();

	blocked = true;
	assert.equal((await first()).cpu.percent >= 0, true, '카운터를 띄우지 못해도 CPU·메모리는 잰다');
	assert.match(logs.join(), /spawn UNKNOWN/);
});

// ---- 기다리는 동안 멈추거나 꺼져도 시킨 것이 사라지지 않는다 ----

const image = { name: 'mark.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' };

/** 먼저 한 일이 있는 세션 b 와, 그 b 를 기다리게 하는 바쁜 세션 a. 사용량은 95%. */
async function waiting(t, kind = 'claude', extra = {}) {
	const hub = await open(t, undefined, extra);
	const b = await hub.create(kind);
	await hub.core.sendMessage(b.id, '먼저 한 일', []);
	await hub.agentFor(b.id).reply('끝');
	await untilSettled(hub.core, b.id);
	const a = await hub.create();
	await hub.core.setThrottle(true);
	hub.gauge.emit(20);
	const block = async () => { hub.gauge.emit(20); await hub.core.sendMessage(a.id, '일 A', []); hub.gauge.emit(95); };
	return { ...hub, a, b, block, files: id => hub.agentFor(id)?.sent.flatMap(item => item.attachments.map(file => file.name)) ?? [] };
}

/** 껐다 켠다. 켜자마자의 사용량은 usage. */
async function restarted(t, hub, usage) {
	await hub.close();
	const again = await open(t, hub.dir);
	await again.core.getSnapshot();
	again.gauge.emit(usage);
	return again;
}

/** b 가 맡긴 도우미가 일을 마쳐, 그 결과가 리소스가 나기를 기다리게 한다. */
async function waitingForHelper(t) {
	const hub = await waiting(t);
	const { core, b } = hub;
	await core.sendMessage(b.id, '도우미에게 맡겨', []);
	await core.grantHelpers(core.runtimes.get(b.id), { tasks: [{ title: '답 찾기', instruction: '답을 찾아 주세요' }] });
	const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === b.id), '도우미');
	await until(() => hub.sent(helper.id).length, '도우미 시작');
	await hub.agentFor(b.id).reply('맡겼습니다.');
	await untilSettled(core, b.id);
	await hub.block();
	await hub.agentFor(helper.id).reply('도우미가 찾은 답: 42');
	await until(async () => (await hub.session(b.id)).throttled, '도우미 결과가 기다림');
	return hub;
}

for (const kind of ['claude', 'codex']) {
	test(`기다리던 글의 첨부도 멈춘 뒤 다음 말과 함께 간다 (${kind})`, async t => {
		const { core, gauge, b, block, sent, files } = await waiting(t, kind);
		await block();
		await core.sendMessage(b.id, '이 그림대로 고쳐', [image]);
		assert.equal(sent(b.id).length, 1);
		await core.interrupt(b.id);
		gauge.emit(10);
		await core.sendMessage(b.id, '이어서', []);
		assert.match(sent(b.id).at(-1), /이 그림대로 고쳐[\s\S]*이어서/);
		assert.deepEqual(files(b.id), ['mark.png']);
	});
}

test('글 없이 그림만 보내고 기다리다 앙상블이 꺼져도 그림이 간다', async t => {
	const hub = await waiting(t);
	const { core, b, block } = hub;
	await block();
	await core.sendMessage(b.id, '', [image]);
	const again = await restarted(t, hub, 10);
	await until(() => again.sent(b.id).length, '이어서 함');
	assert.match(again.sent(b.id)[0], /글 없이 첨부만 보냄/);
	const [file] = again.agentFor(b.id).sent[0].attachments;
	assert.equal(file.name, 'mark.png');
	assert.ok(file.path, '저장해 둔 파일로 간다');
});

test('기다리던 도우미 결과와 그사이 덧붙인 말도 멈춘 뒤 다음 말과 함께 한 번 간다', async t => {
	const { core, gauge, b, sent, agentFor } = await waitingForHelper(t);
	const before = sent(b.id).length;
	await core.sendMessage(b.id, '표는 한글로', []);
	await core.interrupt(b.id);
	gauge.emit(10);
	await core.sendMessage(b.id, '계속해', []);
	await agentFor(b.id).reply('끝');
	await untilSettled(core, b.id);
	core.retryHelperResults();
	await delay(30);
	const after = sent(b.id).slice(before).join('\n');
	for (const part of ['도우미가 찾은 답: 42', '표는 한글로', '계속해']) { assert.equal(after.split(part).length - 1, 1, part); }
});

test('기다리던 도우미 결과와 그사이 덧붙인 말은 껐다 켜도 한 번 간다', async t => {
	const hub = await waitingForHelper(t);
	const { core, b } = hub;
	await core.sendMessage(b.id, '표는 한글로', []);
	const again = await restarted(t, hub, 10);
	await until(() => again.sent(b.id).length, '이어서 함');
	await again.agentFor(b.id).reply('끝');
	await untilSettled(again.core, b.id);
	await delay(30);
	const after = again.sent(b.id).join('\n');
	for (const part of ['도우미가 찾은 답: 42', '표는 한글로']) { assert.equal(after.split(part).length - 1, 1, part); }
});

test('기다리는 사이 줄 선 도우미 결과도 멈춘 뒤 다음 말과 함께 간다', async t => {
	const { core, gauge, b, block, sent, agentFor, session } = await waiting(t);
	await core.sendMessage(b.id, '도우미에게 맡겨', []);
	await core.grantHelpers(core.runtimes.get(b.id), { tasks: [{ title: '답 찾기', instruction: '답을 찾아 주세요' }] });
	const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === b.id), '도우미');
	await until(() => sent(helper.id).length, '도우미 시작');
	await agentFor(b.id).reply('맡겼습니다.');
	await untilSettled(core, b.id);
	await block();
	await core.sendMessage(b.id, '다른 것도 해', []);
	await agentFor(helper.id).reply('도우미가 찾은 답: 42');
	await until(async () => !(await session(helper.id)), '도우미 합침');
	await delay(30);
	await core.interrupt(b.id);
	gauge.emit(10);
	await core.sendMessage(b.id, '계속해', []);
	assert.match(sent(b.id).at(-1), /다른 것도 해[\s\S]*도우미가 찾은 답: 42[\s\S]*계속해/);
});

test('못 전한 검토 피드백은 다음 피드백과 함께 간다', async t => {
	const { core, gauge, create, sent, agentFor } = await open(t);
	const [a, b] = [await create(), await create()];
	await core.sendMessage(b.id, '첫 일', []);
	agentFor(b.id).emit({ type: 'tool-start', id: 't1', name: 'mcp__session-chat__work_status', title: '작업', rawInput: { task: '첫 일', alias: '첫 일감 이름', steps: [{ text: '가', status: 'done' }] } });
	agentFor(b.id).emit({ type: 'tool-end', id: 't1' });
	const key = await until(() => core.runtimes.get(b.id).record.issueKey, '일감');
	await agentFor(b.id).reply('첫 일을 끝냈습니다. 화면 없음: 시험');
	await until(() => core.journal.statusOf(key) === 'review', '검토');
	await core.setThrottle(true);
	await core.sendMessage(a.id, '일 A', []);
	gauge.emit(95);
	await core.sendBetweenSessions(undefined, b.id, '제목을 크게', key, [image]);
	agentFor(b.id).stop();
	await untilSettled(core, b.id);
	await core.setTaskStatus(key, 'review');
	await core.sendBetweenSessions(undefined, b.id, '색을 파랗게', key);
	assert.deepEqual(sent(b.id).filter(text => /제목|파랗게/.test(text)), []);
	gauge.emit(10);
	assert.match(sent(b.id).at(-1), /제목을 크게[\s\S]*색을 파랗게/);
	assert.deepEqual(agentFor(b.id).sent.at(-1).attachments.map(file => file.name), ['mark.png']);
	assert.equal(core.runtimes.get(b.id).record.unheard, undefined);
});

test('기다리는 채 여러 번 껐다 켜도 시작한 적이 없으면 그만두지 않고, 받은 지시를 겹쳐 싸지 않는다', async t => {
	let hub = await waiting(t);
	const { a, b } = hub;
	await hub.block();
	await hub.core.sendMessage(b.id, '보고서를 써', []);
	for (let i = 0; i < 4; i++) {
		hub.core.runtimes.get(a.id).record.openTurn.resumes = 0; // 앞선 일은 늘 도는 것으로 둔다.
		hub.core.changed(true, true);
		hub = await restarted(t, hub, 95);
		await until(async () => (await hub.session(b.id)).throttled, `${i + 1}번째 켠 뒤에도 기다림`);
	}
	hub.gauge.emit(10);
	await until(() => hub.sent(b.id).length, '시작');
	assert.equal(hub.sent(b.id)[0].split('받은 지시:').length - 1, 1);
	assert.equal(hub.sent(b.id)[0].split('보고서를 써').length - 1, 1);
});

test('기다리던 일을 멈추면 다음 말에 사용자가 중단한 것이라고 적는다', async t => {
	const { core, gauge, a, b, block, sent } = await waiting(t);
	await block();
	await core.sendMessage(b.id, '자료를 모두 지워', []);
	await core.interrupt(b.id);
	gauge.emit(10);
	await core.sendBetweenSessions(a.id, b.id, '빌드가 끝났습니다');
	assert.match(sent(b.id).at(-1), /사용자가 중단한 말입니다[\s\S]*자료를 모두 지워[\s\S]*빌드가 끝났습니다/);
});

test('기다리는 Codex 를 숨기면 리소스가 나도 시작하지 않는다', async t => {
	const { core, gauge, b, block, sent, session } = await waiting(t, 'codex');
	await block();
	await core.sendMessage(b.id, '다음 일', []);
	await core.updateSession(b.id, { hidden: true });
	await untilSettled(core, b.id);
	gauge.emit(10);
	assert.equal(sent(b.id).length, 1);
	assert.equal((await session(b.id)).throttled, undefined);
});

test('기다리는 사이 바꾼 권한으로 시작한다 (Codex)', async t => {
	const { core, gauge, a, sent, agentFor } = await waiting(t);
	const c = await core.createSession({ kind: 'codex', cwd: core.runtimes.get(a.id).record.cwd, permissionMode: 'full-access' });
	await core.sendMessage(a.id, '일 A', []);
	gauge.emit(95);
	await core.sendMessage(c.id, '정리해', []);
	assert.equal(sent(c.id).length, 0);
	await core.updateSession(c.id, { permissionMode: 'read-only' });
	gauge.emit(10);
	assert.equal(sent(c.id).length, 1);
	assert.equal(agentFor(c.id).options.permissionMode, 'read-only');
});

test('새 세션이 기다리는 사이 즉시 답이 넘긴 지시도 멈춘 뒤 다음 말과 함께 간다', async t => {
	const { core, gauge, create, block, sent, agentFor } = await waiting(t, 'claude', { quickAnswer: async () => '알겠습니다. [[하던 일에 전달]]' });
	await block();
	const c = await create();
	await core.sendMessage(c.id, '로그인 화면을 만들어', []);
	agentFor(c.id).alive = true; // 진짜 Claude 는 첫 글을 받기 전에도 떠 있다.
	await core.askNow(c.id, '버튼은 파란색으로');
	await until(() => core.runtimes.get(c.id).holding?.items.length === 2, '하던 일에 전달');
	await core.interrupt(c.id);
	gauge.emit(10);
	await core.sendMessage(c.id, '이어서', []);
	assert.match(sent(c.id).at(-1), /로그인 화면을 만들어[\s\S]*버튼은 파란색으로[\s\S]*이어서/);
});
