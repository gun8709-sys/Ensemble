/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 인수 시나리오: 세션 인계, 세션 사이 메시지, 보드에서 보낸 피드백.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { openHub, removeDir, until, untilSettled } from './helpers.mjs';

describe('세션 인계와 세션 사이 대화', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('인계하면 후임이 일감·그룹·최근 대화를 이어받고 양쪽 기록과 작업 흐름에 남는다', async () => {
		const { core } = hub;
		const group = await core.createGroup('인계 시험');
		const from = await core.createSession({ kind: 'claude', name: '전임', groupId: group.id, issueKey: 'ENS-300' });
		await core.sendMessage(from.id, '결제 화면의 오류를 찾아 주세요', []);
		await hub.agentFor(from.id).reply('원인은 통화 단위 변환입니다. 수정은 아직입니다.');
		await untilSettled(core, from.id);

		const to = await core.createSession({ kind: 'codex', name: '후임', handoffFrom: from.id });
		assert.equal(to.issueKey, 'ENS-300');
		assert.equal(to.groupId, group.id);

		// 후임은 인계 글을 첫 메시지로 받아 바로 일을 시작한다.
		const successor = hub.agentFor(to.id);
		assert.equal(successor.sent.length, 1);
		const text = successor.sent[0].text;
		assert.match(text, /"전임" 의 작업을 이어받습니다/);
		assert.match(text, /일감: ENS-300/);
		assert.match(text, /사용자: 결제 화면의 오류를 찾아 주세요/);
		assert.match(text, /전임: 원인은 통화 단위 변환입니다/);
		assert.equal(successor.options.env.ENSEMBLE_ISSUE_KEY, 'ENS-300');

		const fromHistory = await core.getHistory(from.id);
		const toHistory = await core.getHistory(to.id);
		assert.equal(fromHistory.at(-1).type, 'handoff');
		assert.match(fromHistory.at(-1).text, /"후임" 세션에 인계했습니다/);
		assert.deepEqual(toHistory.slice(0, 2).map(entry => entry.type), ['handoff', 'user']);
		assert.deepEqual(toHistory[1].from, { id: from.id, name: '전임' });

		const events = await until(async () => {
			const list = await core.getTaskEvents('ENS-300');
			return list.some(event => event.kind === 'handoff') ? list : undefined;
		}, '인계 사건');
		const handoff = events.find(event => event.kind === 'handoff');
		assert.deepEqual([handoff.fromSessionId, handoff.toSessionId], [from.id, to.id]);
		// 인계받은 세션은 새 배정으로 다시 세지 않는다.
		assert.equal(events.filter(event => event.kind === 'assign').length, 1);

		const task = (await core.getTasks()).find(item => item.issueKey === 'ENS-300');
		assert.deepEqual([...task.sessionIds].sort(), [from.id, to.id].sort());

		await successor.reply('이어받았습니다. 통화 단위 변환을 수정하겠습니다.');
		await untilSettled(core, to.id);
	});

	test('세션이 다른 세션에 보낸 메시지는 보낸 쪽 이름과 함께 전달되고, 쉬던 세션을 깨운다', async () => {
		const { core } = hub;
		const sender = await core.createSession({ kind: 'claude', name: '질문하는 세션' });
		const receiver = await core.createSession({ kind: 'claude', name: '답하는 세션' });
		assert.equal((await core.getSnapshot()).sessions.find(session => session.id === receiver.id).state, 'idle');

		await core.sendBetweenSessions(sender.id, receiver.id, '빌드 번호가 몇 번인가요?');
		const agent = hub.agentFor(receiver.id);
		assert.ok(agent.alive, '쉬던 세션이 깨어나야 한다');
		assert.match(agent.sent[0].text, /^\[세션 메시지\] 보낸 세션: 질문하는 세션/);
		assert.match(agent.sent[0].text, /빌드 번호가 몇 번인가요\?/);
		assert.ok(agent.sent[0].text.includes(`to="${sender.id}"`), '답장할 곳을 알려 줘야 한다');

		const entry = (await core.getHistory(receiver.id)).find(item => item.type === 'user');
		assert.equal(entry.text, '빌드 번호가 몇 번인가요?');
		assert.deepEqual(entry.from, { id: sender.id, name: '질문하는 세션' });
		await agent.reply('412번입니다.');
		await untilSettled(core, receiver.id);
	});

	test('보드에서 보낸 피드백은 담당 세션에 전달되고 작업 흐름에 남는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '피드백 받는 세션', issueKey: 'ENS-301' });
		await core.sendBetweenSessions(undefined, session.id, '[ENS-301] 피드백: 버튼 색을 더 진하게 해 주세요');
		const agent = hub.agentFor(session.id);
		assert.equal(agent.sent[0].text, '[ENS-301] 피드백: 버튼 색을 더 진하게 해 주세요');
		const events = await until(async () => {
			const list = await core.getTaskEvents('ENS-301');
			return list.some(event => event.kind === 'feedback') ? list : undefined;
		}, '피드백 사건');
		assert.equal(events.find(event => event.kind === 'feedback').toSessionId, session.id);
		await agent.reply('버튼 색을 바꿨습니다.');
		await untilSettled(core, session.id);
		const report = await until(async () => (await core.getTaskEvents('ENS-301')).find(event => event.kind === 'report'), '보고 사건');
		assert.equal(report.summary, '버튼 색을 바꿨습니다.');
	});
});
