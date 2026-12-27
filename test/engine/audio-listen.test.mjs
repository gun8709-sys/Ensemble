import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openHub, removeDir, repoRoot, untilSettled } from './helpers.mjs';

const { AudioListenModule } = await import(pathToFileURL(join(repoRoot, '.test-out', 'modules', 'audio-listen', 'engine.js')).href);
const GUIDE = ['[청취 도구]', '사용법 시험'];

/** 안내를 바꿔 끼운 허브. say 는 한 차례를 보내고 끝까지 마친 뒤 넘어간 글을 돌려준다. */
async function listening(t, guide = GUIDE) {
	const hub = await openHub();
	t.after(async () => { await hub.close(); await removeDir(hub.dir); });
	await hub.core.ready;
	const x = { hub, core: hub.core, guide };
	x.mount = () => { hub.core.modules.active.get('audio-listen').toolInstructions = () => x.guide; };
	x.mount();
	x.open = async kind => (await hub.core.createSession({ kind, name: '청취', cwd: hub.dir })).id;
	x.finish = async id => { await hub.agentFor(id).reply('확인'); await untilSettled(hub.core, id); };
	x.say = async (id, text) => {
		await hub.core.sendMessage(id, text, []);
		const sent = hub.agentFor(id).sent.at(-1).text;
		await x.finish(id);
		return sent;
	};
	return x;
}

for (const kind of ['codex', 'claude']) {
	test(kind + ' 새 세션의 지시문에 청취 도구가 실리고, 끄면 빠진다', async t => {
		const x = await listening(t);
		const id = await x.open(kind);
		assert.equal(await x.say(id, '첫 요청'), '첫 요청');
		assert.match(x.hub.agentFor(id).options.instructions, /청취 도구/);
		assert.equal(await x.say(id, '둘째'), '둘째');
		await x.core.setModule('audio-listen', false);
		await x.say(id, '셋째');
		assert.doesNotMatch(x.hub.agentFor(id).options.instructions, /청취 도구/);
	});
}

test('기존 Codex 대화는 도구가 생기면 한 번 안내받고, 끄면 한 번 쓰지 말라고 듣고, 다시 켜면 다시 안내받는다', async t => {
	const x = await listening(t, []);
	const id = await x.open('codex');
	assert.equal(await x.say(id, '요청0'), '요청0');
	x.guide = GUIDE;
	assert.match(await x.say(id, '요청1'), /사용법 시험[^]*---\n요청1$/);
	assert.equal(await x.say(id, '요청2'), '요청2');
	await x.core.setModule('audio-listen', false);
	const off = await x.say(id, '요청3');
	assert.match(off, /^\[청취 도구\] 이 도구는 꺼졌습니다/);
	assert.doesNotMatch(off, /사용법 시험/);
	assert.equal(await x.say(id, '요청4'), '요청4');
	await x.core.setModule('audio-listen', true);
	x.mount();
	assert.match(await x.say(id, '요청5'), /사용법 시험/);
	x.guide = ['[청취 도구]', '새 사용법'];
	assert.match(await x.say(id, '요청6'), /^이전의 도구 안내를 다음으로 교체합니다[^]*새 사용법/);
	assert.equal(await x.say(id, '요청7'), '요청7');
});

test('새 Codex 대화는 첫 차례를 멈춰도 안내를 다시 받지 않는다', async t => {
	const x = await listening(t);
	const id = await x.open('codex');
	await x.core.sendMessage(id, '첫 요청', []);
	await x.core.interrupt(id);
	await untilSettled(x.core, id);
	assert.equal(await x.say(id, '둘째'), '둘째');
});

test('순서를 기다리는 새 Codex 대화는 기다리는 사이 켜거나 꺼도 실제로 받은 안내로 적는다', async t => {
	const x = await listening(t);
	x.core.modules.active.get('resources').holds = () => true;
	const id = await x.open('codex');
	await x.core.sendMessage(id, '첫 요청', []);
	await x.core.setModule('audio-listen', false);
	x.core.modules.active.get('resources').holds = () => false;
	x.core.startHeld(x.core.runtimes.get(id));
	assert.doesNotMatch(x.hub.agentFor(id).options.instructions, /청취 도구/);
	await x.finish(id);
	await x.core.setModule('audio-listen', true);
	x.mount();
	assert.match(await x.say(id, '둘째'), /사용법 시험/);
});

test('도구가 다 있을 때만 안내하고, 세션 종류에 맞는 방법만 알린다', { skip: process.platform !== 'win32' }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'ensemble-listen-'));
	t.after(() => removeDir(dir));
	const lines = kind => new AudioListenModule({}, dir).toolInstructions({ record: { kind } }).join('\n');
	for (const name of ['system.mjs', 'listen.mjs', 'export.mjs', 'levels.mjs', 'README.md']) { await writeFile(join(dir, name), ''); }
	assert.equal(lines('codex'), '');
	await writeFile(join(dir, 'listen.exe'), '');
	assert.match(lines('codex'), /node_repl[^]*대화 기록 파일에도[^]*levels\.mjs/);
	assert.match(lines('claude'), /들을 수 없으니[^]*levels\.mjs/);
	assert.doesNotMatch(lines('claude'), /node_repl/);
	const kinds = ['codex', 'claude'];
	const plain = kinds.map(lines);
	for (const text of plain) { assert.doesNotMatch(text, /auto\.mjs/); }
	await writeFile(join(dir, 'auto.mjs'), '');
	kinds.forEach((kind, index) => {
		assert.ok(lines(kind).startsWith(plain[index] + '\n')); // 듣기 안내는 그대로 두고 뒤에 붙인다.
		const added = lines(kind).slice(plain[index].length);
		assert.match(added, /도우미에 맡기지[^]*README\.md[^]*먼저 읽고[^]*auto\.mjs[^]*길이는 묻지/);
		assert.match(added, /READY[^]*바로 재생해도[^]*RECORDING[^]*SAVED·NO_FILE·오류가 나올 때까지 같은 차례/);
	});
	await removeDir(join(dir, 'listen.exe'));
	for (const kind of kinds) { assert.equal(lines(kind), ''); }
});
