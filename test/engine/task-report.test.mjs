/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 일감의 보고서: 일감 흐름의 보고 사건이 보고 흐름의 보고(전문·딸린 파일)를 가리켜,
// 끝난 일감 화면(PC·휴대폰)에서 그 보고를 보고서로 연다.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const reports = await import(compiled('vs/platform/sessionHub/common/taskReport.js'));

function event(id, ts, kind, extra = {}) {
	return { id, ts, issueKey: 'AI-1', kind, summary: id, sessionId: 's1', ...extra };
}

function report(id, ts, extra = {}) {
	return { id, ts, kind: 'done', sessionId: 's1', sessionName: '세션', text: id, ...extra };
}

describe('보고서 고르기', () => {

	test('에이전트가 글로 남긴 보고만, 새것부터', () => {
		const events = [
			event('a', 1, 'report', { actor: 'agent' }),
			event('b', 2, 'report', { actor: 'system', summary: '앙상블이 꺼져 작업이 멈춤' }),
			event('c', 3, 'report', { actor: 'agent', summary: '보고 글 없이 차례를 마침' }),
			event('d', 4, 'step', { actor: 'agent' }),
			event('e', 5, 'report', { actor: 'agent' }),
		];
		assert.deepEqual(reports.taskReportEvents(events).map(item => item.id), ['e', 'a']);
	});

	test('보고 ID 가 있으면 그 보고만, 없으면 같은 세션이 사건 바로 전후에 남긴 완료 보고', () => {
		const list = [report('r-a1-1', 1000), report('r-a2-2', 50_000), report('r-a3-3', 50_100, { sessionId: 's2' }), report('r-a4-4', 50_050, { kind: 'failed' })];
		assert.deepEqual({
			byId: reports.matchTaskReport(event('x', 999_999, 'report', { evidence: 'r-a1-1' }), list)?.id,
			// 보고 ID 가 있는데 보고 흐름에서 밀려났으면 엉뚱한 보고와 잇지 않는다.
			goneId: reports.matchTaskReport(event('x', 50_000, 'report', { evidence: 'r-zz-9' }), list)?.id,
			nearest: reports.matchTaskReport(event('x', 50_040, 'report'), list)?.id,
			// 보고가 사건보다 한참 앞(앞 차례)이거나 뒤(다음 차례)면 잇지 않는다.
			tooOld: reports.matchTaskReport(event('x', 50_000 + 30_000, 'report'), list)?.id,
			tooLate: reports.matchTaskReport(event('x', 50_000 - 10_000, 'report'), list)?.id,
			taken: reports.matchTaskReport(event('x', 50_040, 'report'), list, new Set(['r-a2-2']))?.id,
			noSession: reports.matchTaskReport(event('x', 50_000, 'report', { sessionId: undefined }), list)?.id,
			// 다른 근거(사건 ID 등)는 보고 ID 로 보지 않는다.
			otherEvidence: reports.taskReportId(event('x', 1, 'report', { evidence: '원문 근거' })),
		}, { byId: 'r-a1-1', goneId: undefined, nearest: 'r-a2-2', tooOld: undefined, tooLate: undefined, taken: undefined, noSession: undefined, otherEvidence: undefined });
	});

	test('보고 하나는 사건 하나에만: ID 로 이은 보고는 옛 사건이 가져가지 않는다', () => {
		const list = [report('r-b1-1', 10_000)];
		const events = [
			event('old', 10_500, 'report', { actor: 'agent' }),
			event('new', 10_800, 'report', { actor: 'agent', evidence: 'r-b1-1' }),
			event('older', 10_200, 'report', { actor: 'agent' }),
		];
		assert.deepEqual(reports.taskReports(events, list).map(item => [item.event.id, item.report?.id]), [['new', 'r-b1-1'], ['old', undefined], ['older', undefined]]);
	});
});

describe('보고 사건과 보고 흐름', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('차례를 마친 보고의 사건은 그 보고 ID 를 근거로 남겨 보고서로 이어진다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '보고하는 세션', issueKey: 'ENS-310' });
		await core.sendMessage(session.id, '결과를 정리해 주세요', []);
		await hub.agentFor(session.id).reply('정리를 마쳤습니다. 결과는 표로 남겼습니다.');
		await untilSettled(core, session.id);
		const events = await until(async () => {
			const list = await core.getTaskEvents('ENS-310');
			return list.some(item => item.kind === 'report') ? list : undefined;
		}, '보고 사건');
		const done = (await core.getReports()).find(item => item.kind === 'done' && item.sessionId === session.id);
		assert.ok(done, '보고 흐름의 보고');
		assert.equal(events.find(item => item.kind === 'report').evidence, done.id);
		const picked = reports.taskReports(events, await core.getReports());
		assert.equal(picked[0]?.report?.id, done.id);
		assert.equal((await core.getReport(done.id))?.body, '정리를 마쳤습니다. 결과는 표로 남겼습니다.');
	});
});
