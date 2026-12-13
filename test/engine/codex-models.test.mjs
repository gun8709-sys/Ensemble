// Codex 모델 고르기: 계정에서 쓸 수 있는 모델 목록을 읽고, Codex 설정의 모델을 못 쓰면 쓸 수 있는 모델로 보내는지 본다.
// 실제 Codex CLI 는 띄우지 않는다 (목록은 codexModels 로 넣는다).

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const codex = await import(compiled('vs/platform/sessionHub/node/codexModels.js'));
const { codexSandboxArgs } = await import(compiled('vs/platform/sessionHub/node/sessionHubAgentProcess.js'));

/** `codex debug models` 와 같은 모양의 목록. */
const RAW = {
	models: [
		{ slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', priority: 6, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }], context_window: 272000 },
		{ slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', description: 'frontier', visibility: 'list', priority: 1, default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'ultra' }], context_window: 500000 },
		{ slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 2, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium' }] },
		{ display_name: '이름 없는 모델', visibility: 'list', priority: 3 },
	],
};

function catalog(configuredModel, configuredEffort) {
	return { models: codex.parseCodexModels(RAW), configuredModel, configuredEffort, at: Date.now() };
}

describe('Codex 모델 목록 읽기', () => {

	test('우선순위 순으로 읽고, 숨은 모델·생각 깊이·기본값을 함께 읽는다', () => {
		const models = codex.parseCodexModels(RAW);
		assert.deepEqual(models.map(model => [model.id, model.label, model.listed]), [
			['gpt-6.1-terra', 'GPT-6.1 Terra', true],
			['gpt-reserve', 'GPT-Reserve', false],
			['gpt-6-luna', 'GPT-6-Luna', true],
		], 'slug 가 없는 항목은 버린다');
		assert.deepEqual(models[0].efforts, ['low', 'medium', 'high', 'ultra']);
		assert.equal(models[0].defaultEffort, 'low');
		assert.equal(models[0].contextWindow, 500000);
		assert.deepEqual(codex.parseCodexModels({}), []);
		assert.deepEqual(codex.parseCodexModels(undefined), []);
	});

	test('config.toml 은 맨 위의 model·model_reasoning_effort 만 읽는다', () => {
		const config = codex.parseCodexConfig([
			'# 주석',
			'model = "gpt-6.2-sol"',
			"model_reasoning_effort = 'high'",
			'',
			'[profiles.fast]',
			'model = "gpt-6-luna"',
		].join('\r\n'));
		assert.deepEqual(config, { model: 'gpt-6.2-sol', effort: 'high' });
		assert.deepEqual(codex.parseCodexConfig('[x]\nmodel = "a"'), {});
	});

	test('고르기 목록에는 보이는 모델과, 숨었지만 설정에 적힌 모델만 나온다', () => {
		assert.deepEqual(codex.codexModelChoices(catalog()).map(choice => choice.id), ['gpt-6.1-terra', 'gpt-6-luna']);
		assert.deepEqual(codex.codexModelChoices(catalog('gpt-reserve')).map(choice => choice.id), ['gpt-6.1-terra', 'gpt-reserve', 'gpt-6-luna']);
		assert.deepEqual(codex.codexEffortChoices(catalog()).map(choice => choice.id), ['low', 'medium', 'high', 'ultra'], '생각 깊이는 정해진 순서로 모은다');
	});

	test('설정의 모델을 쓸 수 있으면 넘기지 않고, 못 쓰면 목록의 첫 모델을 넘긴다', () => {
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6-luna'), undefined, undefined), { model: undefined, effort: undefined });
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-reserve'), undefined, undefined), { model: undefined, effort: undefined }, '숨은 모델도 이 계정에서 쓸 수 있다');
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6.2-sol'), undefined, undefined), { model: 'gpt-6.1-terra', effort: undefined });
		assert.deepEqual(codex.resolveCodexChoice(catalog(undefined), undefined, undefined), { model: 'gpt-6.1-terra', effort: undefined });
		assert.equal(codex.unusableConfiguredModel(catalog('gpt-6.2-sol')), 'gpt-6.2-sol');
		assert.equal(codex.unusableConfiguredModel(catalog('gpt-6-luna')), undefined);
		assert.equal(codex.defaultCodexModel(catalog('gpt-6-luna')).id, 'gpt-6-luna');
	});

	test('세션이 고른 모델은 그대로, 없어진 모델은 기본 모델로 바꾼다', () => {
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6.2-sol'), 'gpt-6-luna', 'high'), { model: 'gpt-6-luna', effort: 'high' });
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6-luna'), 'gpt-6.2-sol', undefined), { model: undefined, effort: undefined }, '쓸 수 있는 설정 모델로 돌아간다');
		assert.deepEqual(codex.resolveCodexChoice(undefined, 'gpt-6.2-sol', 'max'), { model: 'gpt-6.2-sol', effort: 'max' }, '목록을 모르면 손대지 않는다');
	});

	test('모델이 받지 않는 생각 깊이는 그 모델의 기본값으로 바꾼다', () => {
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6.2-sol'), 'gpt-6-luna', 'ultra'), { model: 'gpt-6-luna', effort: 'medium' });
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6.2-sol', 'ultra'), 'gpt-6-luna', undefined), { model: 'gpt-6-luna', effort: 'medium' }, '설정의 생각 깊이도 맞춘다');
		assert.deepEqual(codex.resolveCodexChoice(catalog('gpt-6.2-sol', 'high'), 'gpt-6-luna', undefined), { model: 'gpt-6-luna', effort: undefined });
	});

	test('모델을 받지 않아 끝난 차례를 알아본다', () => {
		assert.ok(codex.looksUnsupportedModel("The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account."));
		assert.ok(codex.looksUnsupportedModel('model "x" does not exist'));
		assert.ok(!codex.looksUnsupportedModel('interrupted'));
		assert.ok(!codex.looksUnsupportedModel('stream disconnected before completion'));
		assert.ok(!codex.looksUnsupportedModel(undefined));
	});

	test('CLI 가 오래되어 못 쓰는 모델을 더 새 Codex 의 목록 사본에서 찾아, 고를 수 없게 보이고 올리라고 알린다', () => {
		assert.equal(codex.parseCodexVersion('codex-cli 0.174.0-alpha.17\n'), '0.174.0-alpha.17');
		assert.equal(codex.parseCodexVersion('알 수 없음'), undefined);
		assert.ok(codex.compareVersions('0.174.0-alpha.17', '0.164.0') > 0);
		assert.ok(codex.compareVersions('0.164.0', '0.164.0-alpha.3') === 0, '미리 보기 꼬리는 견주지 않는다');
		assert.ok(codex.compareVersions('1.2.0', '1.10.0') < 0, '숫자로 견준다');

		const newerList = codex.parseCodexModels({ models: [...RAW.models, { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list', priority: 0 }, { slug: 'gpt-secret', visibility: 'hide', priority: 9 }] });
		const base = { ...catalog('gpt-6.2-sol'), cliVersion: '0.164.0' };
		const older = codex.withNewerModels(base, [{ version: '0.160.0', models: newerList }]);
		assert.equal(older.newer, undefined, '더 오래된 사본은 견주지 않는다');
		const result = codex.withNewerModels(base, [{ version: '0.173.0', models: newerList }, { version: '0.174.0', models: newerList }]);
		assert.equal(result.newer.version, '0.174.0', '가장 새 사본과 견준다');
		assert.deepEqual(result.newer.models.map(model => model.id), ['gpt-6.2-sol'], '숨은 모델은 빼고 새 모델만');
		assert.ok(codex.needsNewerCli(result, 'gpt-6.2-sol'));
		assert.ok(!codex.needsNewerCli(result, 'gpt-6-luna'));
		assert.deepEqual(codex.codexModelChoices(result)[0], { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol · CLI 업데이트 필요', disabled: true });
		const notice = codex.codexModelNotice(result);
		assert.match(notice, /GPT-6\.2 Sol/);
		assert.match(notice, /Codex CLI 0\.164\.0/);
		assert.match(notice, /npm install -g @openai\/codex@latest/);
		assert.match(notice, /GPT-6\.1 Terra 을\(를\) 기본으로/);
		assert.deepEqual(codex.resolveCodexChoice(result, undefined, undefined), { model: 'gpt-6.1-terra', effort: undefined }, '올리기 전까지는 쓸 수 있는 모델로 보낸다');
		assert.match(codex.codexModelNotice({ ...result, configuredModel: 'gpt-6-luna' }), /오래되어 GPT-6\.2 Sol 은\(는\) 아직 고를 수 없습니다/);
		assert.equal(codex.codexModelNotice(catalog('gpt-6-luna')), undefined);
	});

	test('목록은 처음 한 번만 기다리고, 오래되면 들고 있는 값을 주며 뒤에서 새로 받는다', async () => {
		let calls = 0;
		const holder = new codex.CodexModelCatalog(async () => ({ ...catalog(), at: Date.now() - (calls++ === 0 ? 10_000 : 0) }), 5_000);
		const [first, second] = await Promise.all([holder.ensure(), holder.ensure()]);
		assert.equal(calls, 1, '동시에 불러도 한 번만 받는다');
		assert.equal(first, second);
		const stale = await holder.ensure();
		assert.equal(stale, first, '오래된 값을 먼저 준다');
		await until(() => calls === 2, '뒤에서 새로 받음');
		assert.equal(await new codex.CodexModelCatalog(undefined).ensure(), undefined, '받는 방법이 없으면 모른다');
	});
});

describe('Codex 답', () => {

	test('글·도구의 시작과 끝을 한꺼번에 받아도, 다시 켠 뒤 처음 받은 답이 비지 않고 도구도 끝난다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-codex-reply-'));
		try {
			let hub = await openHub(dir);
			const session = await hub.core.createSession({ kind: 'codex', name: '답', cwd: dir });
			await hub.close();
			// 다시 켜면 대화 기록은 아직 읽지 않은 상태다.
			hub = await openHub(dir);
			await hub.core.sendMessage(session.id, '확인', []);
			const agent = hub.agentFor(session.id);
			// Codex 처럼 생각과 답을 시작·끝 한 번에 보낸다.
			agent.emit({ type: 'text-start', id: 'item_0', thinking: true });
			agent.emit({ type: 'text-end', id: 'item_0', text: '생각', thinking: true });
			agent.emit({ type: 'tool-start', id: 'item_2', name: '명령', title: '명령: echo 1', input: 'echo 1' });
			agent.emit({ type: 'tool-end', id: 'item_2', output: '1', error: false });
			agent.emit({ type: 'text-start', id: 'item_1', thinking: false });
			agent.emit({ type: 'text-end', id: 'item_1', text: '확인', thinking: false });
			agent.emit({ type: 'turn-end', ok: true, durationMs: 5 });
			await untilSettled(hub.core, session.id);
			const history = await hub.core.getHistory(session.id);
			const reply = history.find(entry => entry.type === 'assistant');
			assert.equal(reply?.text, '확인');
			assert.equal(reply?.streaming, false);
			assert.equal(history.find(entry => entry.type === 'thinking')?.text, '생각');
			assert.equal(history.find(entry => entry.type === 'tool')?.status, 'done');
			await hub.close();
		} finally {
			await removeDir(dir);
		}
	});

	test('모델이 바뀌어 이어 간다는 Codex 알림을 우리말로 바꾼다', async () => {
		const { codexWarningText } = await import(compiled('vs/platform/sessionHub/node/sessionHubAgentProcess.js'));
		assert.equal(
			codexWarningText('This session was recorded with model `gpt-6.2-sol` but is resuming with `gpt-6.1-terra`. Consider switching back to `gpt-6.2-sol` as it may affect Codex performance.'),
			'이 대화는 gpt-6.2-sol 모델로 시작했는데 지금은 gpt-6.1-terra 모델로 이어 갑니다.',
		);
		assert.equal(
			codexWarningText('Model metadata for `gpt-6.2-sol` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.'),
			'Codex 가 gpt-6.2-sol 모델 정보를 찾지 못했습니다. 이 계정에서 쓸 수 없는 모델일 수 있습니다.',
		);
		assert.equal(codexWarningText('다른 알림'), '다른 알림');
	});
});

describe('Codex 세션의 모델', () => {

	test('설정의 모델을 못 쓰면 쓸 수 있는 모델로 보내고, 세션에서 고른 모델·생각 깊이를 맞춰 넘긴다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-codex-models-'));
		const hub = await openHub(dir, { codexModels: async () => catalog('gpt-6.2-sol', 'medium') });
		try {
			const options = await hub.core.getProviderOptions('codex');
			assert.deepEqual(options.models.map(model => model.id), ['gpt-6.1-terra', 'gpt-6-luna']);
			assert.deepEqual(options.fallbackModel, { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' });
			assert.match(options.modelNotice, /gpt-6\.2-sol/);
			assert.deepEqual(options.modelEfforts['gpt-6-luna'], ['low', 'medium', 'high']);

			const session = await hub.core.createSession({ kind: 'codex', name: '코덱스', cwd: dir });
			await hub.core.sendMessage(session.id, '첫 일', []);
			const first = hub.agentFor(session.id);
			assert.equal(first.options.model, 'gpt-6.1-terra', '설정의 모델 대신 쓸 수 있는 모델을 넘긴다');
			first.emit({ type: 'turn-end', ok: true, durationMs: 5 });
			first.alive = false; // Codex 는 차례가 끝나면 CLI 가 끝난다.
			await untilSettled(hub.core, session.id);

			await hub.core.updateSession(session.id, { model: 'gpt-6-luna', effort: 'ultra' });
			await hub.core.sendMessage(session.id, '둘째 일', []);
			const second = hub.agentFor(session.id);
			assert.notEqual(second, first, '모델을 바꾸면 새 프로세스로 보낸다');
			assert.equal(second.options.model, 'gpt-6-luna');
			assert.equal(second.options.effort, 'medium', 'Luna 가 받지 않는 ultra 는 기본값으로 바꾼다');
			assert.equal((await hub.core.getSnapshot()).sessions.find(item => item.id === session.id).model, 'gpt-6-luna', '세션에는 고른 모델이 남는다');
		} finally {
			await hub.close();
			await removeDir(dir);
		}
	});

	test('Codex 가 모델을 받지 않으면 목록을 새로 받아, 다음 메시지부터 쓸 수 있는 모델로 보내고 알린다', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ensemble-codex-models-'));
		// 처음 받은 목록에는 설정의 모델이 있었는데, 실제로는 계정에서 쓸 수 없었다.
		let known = true;
		const loader = async () => {
			const value = catalog('gpt-6.2-sol');
			return known ? { ...value, models: [...value.models, { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', listed: true, priority: 0, efforts: [] }] } : value;
		};
		const hub = await openHub(dir, { codexModels: loader });
		try {
			const session = await hub.core.createSession({ kind: 'codex', name: '거절', cwd: dir });
			await hub.core.sendMessage(session.id, '일', []);
			const first = hub.agentFor(session.id);
			assert.equal(first.options.model, undefined, '설정의 모델을 쓸 수 있다고 알았으니 넘기지 않는다');
			known = false;
			first.emit({ type: 'turn-end', ok: false, durationMs: 5, error: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account." });
			first.alive = false;
			await untilSettled(hub.core, session.id);
			await until(async () => (await hub.core.getHistory(session.id)).some(entry => entry.type === 'notice' && entry.text.includes('GPT-6.1 Terra')), '다음 모델 안내');

			await hub.core.sendMessage(session.id, '다시', []);
			const second = hub.agentFor(session.id);
			assert.notEqual(second, first, '바뀐 목록에 맞춰 새로 만든다');
			assert.equal(second.options.model, 'gpt-6.1-terra');
		} finally {
			await hub.close();
			await removeDir(dir);
		}
	});
});

describe('Codex 샌드박스 인자', () => {
	test('작업 폴더에 쓰는 샌드박스는 일감 기록 폴더도 쓸 수 있게 열고, 읽기 전용·전체 권한은 그대로 둔다', () => {
		const dir = String.raw`C:\Users\me\AppData\Local\CodeOssTaskHistory`;
		const roots = `sandbox_workspace_write.writable_roots=['${dir}']`;
		assert.deepStrictEqual({
			autoFirst: codexSandboxArgs('auto-review', false, dir),
			autoResumed: codexSandboxArgs('auto-review', true, dir),
			ask: codexSandboxArgs('ask', true, dir),
			write: codexSandboxArgs('workspace-write', false, dir),
			readOnly: codexSandboxArgs('read-only', false, dir),
			full: codexSandboxArgs('full-access', false, dir),
			noDir: codexSandboxArgs('auto-review', true, undefined),
		}, {
			autoFirst: ['--approve-for-me', '-c', roots],
			autoResumed: ['-c', `sandbox_mode='workspace-write'`, '-c', `approval_policy='on-request'`, '-c', `approvals_reviewer='auto_review'`, '-c', roots],
			ask: ['-c', `sandbox_mode='workspace-write'`, '-c', `approval_policy='on-request'`, '-c', roots],
			write: ['-c', `sandbox_mode='workspace-write'`, '-c', `approval_policy='never'`, '-c', roots],
			readOnly: ['-c', `sandbox_mode='read-only'`, '-c', `approval_policy='never'`],
			full: ['-c', `sandbox_mode='danger-full-access'`, '-c', `approval_policy='never'`],
			noDir: ['-c', `sandbox_mode='workspace-write'`, '-c', `approval_policy='on-request'`, '-c', `approvals_reviewer='auto_review'`],
		});
	});
});
