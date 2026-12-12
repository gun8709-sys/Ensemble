/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// AI일감의 일생: 에이전트가 일을 시작하면 생기고, 단계·지시·도우미 갈래·커밋을 사건으로 남기며,
// 단계를 다 끝내고 보고하면 끝난다. 흐름 그래프는 도우미에서 갈라졌다가 결과에서 합쳐진다.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const flow = await import(compiled('vs/platform/sessionHub/common/taskFlow.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';

function event(id, ts, kind, sessionId, extra = {}) {
	return { id, ts, issueKey: 'AI-1', kind, summary: id, sessionId, ...extra };
}

describe('일감 규칙', () => {

	test('키·완성도·올린 변경 찾기', () => {
		const steps = [{ text: '가', status: 'done' }, { text: '나', status: 'active' }, { text: '다', status: 'pending' }];
		assert.deepStrictEqual({
			next: [flow.nextLocalTaskKey([]), flow.nextLocalTaskKey(['AI-3', 'ENS-12', 'AI-10', 'AI-x'])],
			local: [flow.isLocalTaskKey('AI-4'), flow.isLocalTaskKey('ENS-4'), flow.isLocalTaskKey(undefined)],
			mentioned: flow.mentionedTaskKeys('ai-2 이어서, ENS-7 은 빼고 x-AI-9 와 UTF-8 는 아님'),
			progress: [flow.stepProgress(steps), flow.stepProgress([]), flow.stepProgress(undefined)],
			newlyDone: flow.newlyDoneSteps([{ text: '가', status: 'done' }], [...steps, { text: '라', status: 'done' }]).map(step => step.text),
			// 세션마다 마지막 완성도의 평균, 끝나기 전에는 95 까지. 끝나면 100.
			task: [
				flow.taskProgress([event('a', 1, 'step', 's1', { progress: 40 }), event('b', 2, 'step', 's1', { progress: 100 }), event('c', 3, 'step', 's2', { progress: 100 })], 'doing'),
				flow.taskProgress([event('a', 1, 'step', 's1', { progress: 50 }), event('b', 2, 'step', 's2', { progress: 0 })], 'doing'),
				flow.taskProgress([event('a', 1, 'message', 's1')], 'doing'),
				flow.taskProgress([], 'done'),
			],
			command: [flow.toolCommandText({ command: 'git push' }), flow.toolCommandText({ command: ['p4', 'submit', '-c', '12'] }), flow.toolCommandText({ path: 'a' })],
		}, {
			next: ['AI-1', 'AI-11'],
			local: [true, false, false],
			mentioned: ['AI-2', 'ENS-7', 'UTF-8'],
			progress: [33, undefined, undefined],
			newlyDone: ['라'],
			task: [95, 25, undefined, 100],
			command: ['git push', 'p4 submit -c 12', undefined],
		});
	});

	test('git commit·push 와 p4 submit 의 출력에서 올린 변경을 찾는다', () => {
		const commit = '[ensemble/dev 4f2a1c9] 로그인 토큰 만료 수정\n 2 files changed, 10 insertions(+)';
		const root = '[main (root-commit) 0a1b2c3d4e] 첫 커밋\n';
		const push = [
			'To github.com:me/app.git',
			'   4f2a1c9..9e8d7c6  ensemble/dev -> ensemble/dev',
			' * [new branch]      fix/login -> fix/login',
		].join('\n');
		const submit = 'Submitting change 1201.\nLocking 2 files ...\nChange 1201 renamed change 1205 and submitted.';
		assert.deepStrictEqual({
			commit: flow.findDeliveries('git commit -am "x"', commit),
			root: flow.findDeliveries('git commit -m 첫', root),
			push: flow.findDeliveries('git push origin HEAD', push),
			submit: flow.findDeliveries('p4 submit -d "x"', submit),
			plain: flow.findDeliveries('p4 submit -c 77', 'Change 77 submitted.'),
			// 커밋이 아닌 명령의 비슷한 출력은 무시한다.
			notGit: flow.findDeliveries('cat log.txt', commit),
			notSubmit: flow.findDeliveries('p4 describe 77', 'Change 77 submitted.'),
		}, {
			commit: [{ kind: 'commit', vcs: 'git', cl: '4f2a1c9', summary: '로그인 토큰 만료 수정', branch: 'ensemble/dev' }],
			root: [{ kind: 'commit', vcs: 'git', cl: '0a1b2c3d4e', summary: '첫 커밋', branch: 'main' }],
			push: [
				{ kind: 'push', vcs: 'git', cl: '9e8d7c6', summary: 'github.com:me/app.git ensemble/dev 에 올림', branch: 'ensemble/dev' },
				{ kind: 'push', vcs: 'git', cl: 'fix/login', summary: 'github.com:me/app.git fix/login 에 올림', branch: 'fix/login' },
			],
			submit: [{ kind: 'commit', vcs: 'p4', cl: '1205', summary: '변경 목록 제출' }],
			plain: [{ kind: 'commit', vcs: 'p4', cl: '77', summary: '변경 목록 제출' }],
			notGit: [],
			notSubmit: [],
		});
	});

	test('작업마다 걸린 시간과 참여한 에이전트, 끝날 때의 총합', () => {
		const minute = 60_000;
		const at = (id, m, kind, sessionId, extra = {}) => event(id, m * minute, kind, sessionId, extra);
		const events = [
			at('born', 2, 'born', 'main'),
			at('work', 3, 'work', 'main'),
			at('step-1', 5, 'step', 'main'),
			at('fork-a', 6, 'fork', 'main', { toSessionId: 'a' }),
			at('fork-b', 7, 'fork', 'main', { toSessionId: 'b' }),
			// 이 차례는 일감이 생기기 전(1분)에 지시를 받고 시작했다.
			at('report', 8, 'report', 'main', { durationMs: 7 * minute }),
			at('a-work', 9, 'work', 'a'),
			at('a-report', 20, 'report', 'a', { durationMs: 13 * minute }),
			at('join-a', 21, 'join', 'main', { fromSessionId: 'a' }),
			at('b-report', 25, 'report', 'b', { durationMs: 17 * minute }),
			at('join-b', 26, 'join', 'main', { fromSessionId: 'b' }),
			at('step-2', 29, 'step', 'main'),
			at('report-2', 30, 'report', 'main', { durationMs: 5 * minute }),
			// 보고한 뒤 받은 피드백은 다음 작업이다.
			at('feedback', 40, 'feedback', 'main', { actor: 'user' }),
			at('report-3', 45, 'report', 'main', { durationMs: 5 * minute }),
			at('done', 46, 'status', undefined, { status: 'done' }),
		];
		const units = work => work.units.map(unit => `${unit.lane} ${unit.headId} ${unit.startedAt / minute}~${unit.endedAt / minute}분 에이전트${unit.agents.length} 합${unit.agentMs / minute}분${unit.open ? ' 진행 중' : ''}`);
		const done = flow.measureTaskWork(events, 'done');
		// 안드로이드(a) 결과만 합쳐졌을 때: 줄기는 보고 전이고 b 도우미는 아직 아무것도 남기지 않았다.
		const halfway = flow.measureTaskWork(events.slice(0, 9), 'doing');
		const summary = flow.summarizeTaskEvents(events, 'done');
		assert.deepStrictEqual({
			units: units(done),
			steps: [...done.stepMs].map(([id, ms]) => `${id} ${ms / minute}분`),
			effort: [done.effort.workMs / minute, done.effort.agentMs / minute, done.effort.agentCount],
			halfway: units(halfway),
			summary: [summary.workMs / minute, summary.agentMs / minute, summary.agentCount],
		}, {
			units: [
				// 도우미가 끝나고 합쳐질 때까지 한 작업이다. 에이전트마다 일한 시간을 더하면 (7+5) + 13 + 17 분.
				'main work 1~30분 에이전트3 합42분',
				'a a-work 6~20분 에이전트1 합13분',
				'b b-report 7~25분 에이전트1 합17분',
				'main feedback 40~45분 에이전트1 합5분',
			],
			steps: ['step-1 2분', 'step-2 3분'],
			// 겹친 시간은 한 번만: 1~30분과 40~45분.
			effort: [34, 47, 3],
			halfway: ['main work 1~21분 에이전트3 합20분 진행 중', 'a a-work 6~20분 에이전트1 합13분'],
			summary: [34, 47, 3],
		});
	});

	test('흐름 그래프: 도우미에서 두 갈래로 나뉘었다가 결과에서 하나로 합쳐진다', () => {
		const events = [
			event('born', 1, 'born', 'main'),
			event('work', 2, 'work', 'main'),
			event('fork-a', 3, 'fork', 'main', { toSessionId: 'a' }),
			event('fork-b', 4, 'fork', 'main', { toSessionId: 'b' }),
			event('report', 5, 'report', 'main'),
			event('a-work', 6, 'work', 'a'),
			event('b-work', 7, 'work', 'b'),
			event('a-report', 8, 'report', 'a'),
			event('join-a', 9, 'join', 'main', { fromSessionId: 'a' }),
			event('b-report', 10, 'report', 'b'),
			event('join-b', 11, 'join', 'main', { fromSessionId: 'b' }),
			event('feedback', 12, 'feedback', 'main', { actor: 'user' }),
			event('commit', 13, 'commit', 'main', { cl: '4f2a1c9' }),
		];
		const layout = flow.layoutTaskFlow(events);
		assert.deepStrictEqual({
			cards: layout.nodes.map(node => `${node.row}:${node.column} ${node.event.id} (${node.actor})`),
			edges: layout.edges.filter(edge => edge.kind !== 'next').map(edge => `${edge.from} -${edge.kind}-> ${edge.to}`),
			lanes: layout.lanes.map(lane => `${lane.id} 칸${lane.column} ${lane.firstRow}~${lane.lastRow}`),
			size: [layout.rows, layout.columns],
		}, {
			cards: [
				'0:0 born (system)',
				'1:0 work (agent)',
				'2:0 fork-a (agent)',
				'3:0 fork-b (agent)',
				'4:0 report (agent)',
				// 도우미 줄은 갈라진 다음 줄부터 칸을 차지하지만, 카드는 일어난 때에 놓인다.
				'4:1 a-work (agent)',
				'4:2 b-work (agent)',
				'5:1 a-report (agent)',
				'6:0 join-a (agent)',
				'6:2 b-report (agent)',
				'7:0 join-b (agent)',
				'8:0 feedback (user)',
				'9:0 commit (agent)',
			],
			edges: ['fork-a -fork-> a-work', 'fork-b -fork-> b-work', 'a-report -join-> join-a', 'b-report -join-> join-b'],
			lanes: ['main 칸0 0~9', 'a 칸1 3~6', 'b 칸2 4~7'],
			size: [10, 3],
		});
	});
});

describe('일감의 일생 (세션 허브)', () => {

	test('일을 알리면 일감이 생기고, 단계·커밋·보고를 남긴 뒤 단계를 다 끝내면 완료된다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const folder = join(hub.dir, 'app');
			await mkdir(folder, { recursive: true });

			// 짧은 대화는 일감이 되지 않는다.
			const chat = await core.createSession({ kind: 'claude', name: '잡담', cwd: folder });
			await core.sendMessage(chat.id, '지금 몇 시야?', []);
			await hub.agentFor(chat.id).reply('오후 세 시입니다.');
			await untilSettled(core, chat.id);

			const session = await core.createSession({ kind: 'claude', name: '로그인', cwd: folder });
			await core.sendMessage(session.id, '로그인 토큰이 만료되면 튕기는 버그 고쳐줘', []);
			const agent = hub.agentFor(session.id);
			const status = steps => agent.emit({ type: 'tool-start', id: `w${Math.random()}`, name: WORK_STATUS, title: '작업 알림', rawInput: { task: '토큰 만료 처리 고치기', steps } });
			status([{ text: '원인 찾기', status: 'active' }, { text: '고치기', status: 'pending' }]);
			await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === session.id)?.issueKey === 'AI-1', '일감 AI-1 생김');
			status([{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'active' }]);
			agent.emit({ type: 'tool-start', id: 'b1', name: 'Bash', title: 'git commit', rawInput: { command: 'git add -A && git commit -m "토큰 만료 시 갱신"' } });
			agent.emit({ type: 'tool-end', id: 'b1', output: '[main 4f2a1c9] 토큰 만료 시 갱신\n 1 file changed, 3 insertions(+)', error: false });
			// 실패한 명령의 출력은 남기지 않는다.
			agent.emit({ type: 'tool-start', id: 'b2', name: 'Bash', title: 'git commit', rawInput: { command: 'git commit --amend' } });
			agent.emit({ type: 'tool-end', id: 'b2', output: '[main 1111111] 실패', error: true });
			status([{ text: '원인 찾기', status: 'done' }, { text: '고치기', status: 'done' }]);
			await agent.reply('토큰이 만료되면 갱신하도록 고쳤습니다.');
			await untilSettled(core, session.id);

			const task = await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1' && item.status === 'done'), '일감 완료');
			const events = await core.getTaskEvents('AI-1');
			const snapshot = (await core.getSnapshot()).sessions;
			assert.deepStrictEqual({
				events: events.map(item => [item.kind, item.summary, item.progress, item.actor, item.cl, item.status]),
				task: [task.title, task.purpose, task.progress, task.changes, task.sessionIds, task.closedAt >= task.createdAt],
				born: [events[0].origin, events[0].sessionName],
				commit: [events[3].vcs, events[3].branch, events[3].repo],
				// 앙상블이 지은 키는 세션 이름 앞에 붙이지 않는다. 짧은 대화 세션에는 일감이 없다.
				sessions: snapshot.map(item => [item.name, item.issueKey]).sort(),
				keys: (await core.getTasks()).map(item => item.issueKey),
				// 보고에는 그 차례에 일한 시간이, 완료 사건에는 끝날 때의 총합이 실린다.
				effort: [events[5].durationMs, events[6].agentMs, events[6].agentCount, events[6].workMs === task.workMs, task.agentMs, task.agentCount],
			}, {
				events: [
					['born', '토큰 만료 처리 고치기', undefined, 'system', undefined, 'doing'],
					['work', '토큰 만료 처리 고치기', 0, 'agent', undefined, undefined],
					['step', '원인 찾기', 50, 'agent', undefined, undefined],
					['commit', '토큰 만료 시 갱신', undefined, 'agent', '4f2a1c9', undefined],
					['step', '고치기', 100, 'agent', undefined, undefined],
					['report', '토큰이 만료되면 갱신하도록 고쳤습니다.', 100, 'agent', undefined, undefined],
					['status', '알린 단계를 모두 끝내고 보고함', 100, 'system', undefined, 'done'],
				],
				task: ['토큰 만료 처리 고치기', '로그인 토큰이 만료되면 튕기는 버그 고쳐줘', 100, ['4f2a1c9'], [session.id], true],
				born: ['chat', '로그인'],
				commit: ['git', 'main', 'app'],
				sessions: [['로그인', 'AI-1'], ['잡담', undefined]],
				keys: ['AI-1'],
				effort: [12, 12, 1, true, 12, 1],
			});

			// 끝난 일감의 세션에 일감 키 없이 다시 지시하면, 끝난 일감을 다시 열지 않고 새 일감으로 남긴다.
			await core.sendMessage(session.id, '만료 직전에도 미리 갱신해줘', []);
			const next = hub.agentFor(session.id);
			next.emit({ type: 'tool-start', id: 'w-next', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '만료 직전 미리 갱신', steps: [{ text: '갱신 시점 정하기', status: 'active' }] } });
			await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === session.id)?.issueKey === 'AI-2', '새 일감 AI-2');
			await next.reply('알겠습니다.');
			await untilSettled(core, session.id);
			const born = (await core.getTaskEvents('AI-2'))[0];
			assert.deepStrictEqual({
				// 옛 일감 키를 든 프로세스는 내리고 같은 대화를 이어 간다.
				restarted: [next !== agent, next.options.env.ENSEMBLE_ISSUE_KEY],
				first: [(await core.getTasks()).find(item => item.issueKey === 'AI-1').status, (await core.getTaskEvents('AI-1')).at(-1).kind],
				born: [born.purpose, born.evidence],
			}, {
				restarted: [true, undefined],
				first: ['done', 'status'],
				born: ['만료 직전에도 미리 갱신해줘', 'AI-1 다음 일'],
			});

			// 보드에서 옮기면 사용자의 상태 사건이 남는다.
			await core.setTaskStatus('AI-2', 'done');
			const moved = (await core.getTaskEvents('AI-2')).at(-1);
			assert.deepStrictEqual([moved.kind, moved.status, moved.actor, moved.summary, moved.agentCount], ['status', 'done', 'user', '사용자가 완료(으)로 옮김', 1]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('도우미는 같은 일감의 갈래다: 나눔에서 갈라지고 결과에서 합쳐진다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const folder = join(hub.dir, 'app');
			await mkdir(folder, { recursive: true });
			const session = await core.createSession({ kind: 'claude', name: '결제', cwd: folder });
			await core.sendMessage(session.id, '결제 오류를 두 플랫폼에서 확인해줘', []);
			const agent = hub.agentFor(session.id);
			// 일을 알리기 전에 도우미부터 받아도 일감이 생긴다.
			agent.emit({
				type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청',
				rawInput: { tasks: [{ title: '안드로이드 확인', instruction: '안드로이드에서 결제 오류를 재현하세요.' }, { title: 'iOS 확인', instruction: 'iOS 에서 재현하세요.' }], reason: '두 플랫폼 동시 확인' },
			});
			const helpers = await until(async () => {
				const list = (await core.getSnapshot()).sessions.filter(item => item.helperOf === session.id);
				return list.length === 2 ? list : undefined;
			}, '도우미 2개');
			const android = helpers.find(item => item.name === '안드로이드 확인');
			const ios = helpers.find(item => item.name === 'iOS 확인');
			await agent.reply('도우미에게 나눠 맡겼습니다.');
			await untilSettled(core, session.id);

			const deliver = async (helper, text) => {
				const before = agent.sent.length;
				await hub.agentFor(helper.id).reply(text);
				await until(() => agent.sent.length > before, '도우미 결과 전달');
				await agent.reply(`${helper.name} 결과를 받았습니다.`);
				await untilSettled(core, session.id);
			};
			await deliver(android, '안드로이드 12 에서 재현됨.');
			await deliver(ios, 'iOS 는 문제없음.');

			const events = await until(async () => {
				const list = await core.getTaskEvents('AI-1');
				return list.filter(item => item.kind === 'report').length === 5 ? list : undefined;
			}, '보고 다섯 개');
			const name = id => id === session.id ? '결제' : id === android.id ? '안드로이드' : id === ios.id ? 'iOS' : id;
			const layout = flow.layoutTaskFlow(events);
			assert.deepStrictEqual({
				helpers: helpers.map(item => item.issueKey),
				events: events.map(item => `${item.kind} ${name(item.sessionId)}${item.toSessionId ? ` → ${name(item.toSessionId)}` : ''}${item.fromSessionId ? ` ← ${name(item.fromSessionId)}` : ''}`),
				edges: layout.edges.filter(edge => edge.kind !== 'next').map(edge => edge.kind),
				columns: layout.columns,
				keys: (await core.getTasks()).map(item => item.issueKey),
				// 결제 세션의 작업에 도우미 둘이 참여했다.
				units: flow.measureTaskWork(events, 'doing').units.map(unit => `${name(unit.lane)} ${unit.agents.length}${unit.open ? ' 진행 중' : ''}`),
				agents: (await core.getTasks())[0].agentCount,
			}, {
				helpers: ['AI-1', 'AI-1'],
				events: [
					'born 결제',
					'fork 결제 → 안드로이드',
					'fork 결제 → iOS',
					'report 결제',
					'report 안드로이드',
					'join 결제 ← 안드로이드',
					'report 결제',
					'report iOS',
					'join 결제 ← iOS',
					'report 결제',
				],
				edges: ['fork', 'join', 'fork', 'join'],
				// iOS 도우미는 안드로이드 결과가 합쳐진 뒤에야 보고했지만, 갈라진 때부터 따로 칸을 차지한다.
				columns: 3,
				keys: ['AI-1'],
				units: ['결제 3', '안드로이드 1', 'iOS 1'],
				agents: 3,
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('도우미 일을 마친 세션에 새 일을 주면 도우미에서 풀려 새 일감으로 한다. 일하는 중인 도우미에게 한 말은 도우미 일로 본다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const folder = join(hub.dir, 'app');
			await mkdir(folder, { recursive: true });
			const session = await core.createSession({ kind: 'claude', name: '결제', cwd: folder });
			await core.sendMessage(session.id, '결제 오류를 안드로이드에서 확인해줘', []);
			const agent = hub.agentFor(session.id);
			agent.emit({ type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청', rawInput: { tasks: [{ title: '안드로이드 확인', instruction: '안드로이드에서 결제 오류를 재현하세요.' }] } });
			const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === session.id), '도우미 생김');
			await agent.reply('도우미에게 맡겼습니다.');
			await untilSettled(core, session.id);
			const snapshotOf = async () => (await core.getSnapshot()).sessions.find(item => item.id === helper.id);

			// 맡은 일을 하는 중에 사용자가 한 말은 그 일에 대한 말이다. 도우미 그대로다.
			const helperAgent = hub.agentFor(helper.id);
			await core.sendMessage(helper.id, '로그도 같이 봐줘', []);
			assert.deepStrictEqual([(await snapshotOf()).helperOf, (await snapshotOf()).issueKey, hub.agentFor(helper.id) === helperAgent], [session.id, 'AI-1', true]);
			await helperAgent.reply('안드로이드 12 에서 재현됨. 로그에 토큰 오류.');
			await until(() => agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '도우미 결과 전달');
			await agent.reply('결과를 받았습니다.');
			await untilSettled(core, session.id);
			await untilSettled(core, helper.id);

			// 결과를 넘긴 뒤에 새 일을 주면 도우미에서 풀어 준다.
			await core.sendMessage(helper.id, '설정 화면 다크 모드 만들어줘', []);
			const freed = await snapshotOf();
			const fresh = hub.agentFor(helper.id);
			fresh.emit({ type: 'tool-start', id: 'w1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '다크 모드', steps: [{ text: '색 정하기', status: 'active' }] } });
			await until(async () => (await snapshotOf()).issueKey === 'AI-2', '새 일감 AI-2');
			await fresh.reply('다크 모드를 만들었습니다.');
			await untilSettled(core, helper.id);
			const born = (await core.getTaskEvents('AI-2'))[0];
			const first = await core.getTaskEvents('AI-1');
			const notice = (await core.getHistory(helper.id)).filter(entry => entry.type === 'notice').at(-1);
			assert.deepStrictEqual({
				freed: [freed.helperOf, freed.helperTask, freed.origin, freed.issueKey, freed.name],
				restarted: [fresh !== helperAgent, fresh.options.instructions.includes('도우미입니다'), fresh.options.env.ENSEMBLE_ISSUE_KEY],
				born: [born.origin, born.purpose, born.evidence],
				left: first.filter(item => item.kind === 'note').map(item => item.summary),
				// 새 일의 결과는 옛 주인에게 가지 않는다.
				results: agent.sent.filter(item => item.text.startsWith('[도우미 결과]')).length,
				notice: notice?.text,
			}, {
				freed: [undefined, undefined, undefined, undefined, '설정 화면 다크 모드 제작'],
				restarted: [true, false, undefined],
				born: ['chat', '설정 화면 다크 모드 만들어줘', 'AI-1 에서 "결제" 의 도우미였던 세션'],
				left: ['안드로이드 확인 세션이 도우미 일을 마치고 다른 일을 맡음'],
				results: 1,
				notice: '도우미 일을 마친 세션이라 "결제" 의 도우미에서 풀었습니다. 이 일은 새 일감으로 따로 남깁니다.',
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('끝난 일감의 세션은 새 일을 받고 새 일감을 만든다. 지시에 일감 키를 적으면 그 일감으로 돌아간다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const folder = join(hub.dir, 'app');
			await mkdir(folder, { recursive: true });
			const session = await core.createSession({ kind: 'claude', cwd: folder });
			await core.sendMessage(session.id, '로그인 버그 고쳐줘', []);
			const agent = hub.agentFor(session.id);
			agent.emit({ type: 'tool-start', id: 't1', name: 'TodoWrite', title: '할 일', rawInput: { todos: [{ content: '원인 찾기', status: 'completed', activeForm: '원인 찾는 중' }, { content: '고치기', status: 'completed', activeForm: '고치는 중' }] } });
			await agent.reply('고쳤습니다.');
			await untilSettled(core, session.id);
			await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1')?.status === 'done', 'AI-1 완료');

			// 끝난 일감에 묶인 세션도 남는 세션이다. 새 일을 맡으면 옛 일감에서 풀린다.
			const plan = await core.planDispatch('결제 문서 정리해줘');
			const dispatched = await core.dispatch('결제 문서 정리해줘');
			const unbound = (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey;
			// 옛 일감 키와 지시문을 든 프로세스는 내리고, 같은 대화를 새 프로세스로 이어 간다.
			const fresh = hub.agentFor(session.id);
			fresh.emit({ type: 'tool-start', id: 'w1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '결제 문서 정리', steps: [{ text: '목차 잡기', status: 'active' }] } });
			await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey === 'AI-2', '새 일감 AI-2');
			await fresh.reply('목차를 잡았습니다.');
			await untilSettled(core, session.id);

			// 지시에 다른 일감의 키를 적으면 그 일감으로 옮겨 가 이어받는다.
			await core.sendMessage(session.id, 'AI-1 로그인 화면 문구도 바꿔줘', []);
			await hub.agentFor(session.id).reply('바꿨습니다.');
			await untilSettled(core, session.id);
			const tasks = await core.getTasks();
			const first = await core.getTaskEvents('AI-1');
			const second = await core.getTaskEvents('AI-2');
			assert.deepStrictEqual({
				plan: [plan.route, plan.sessionId === session.id, dispatched.route, unbound],
				restarted: [fresh !== agent, fresh.options.instructions.includes('AI-1'), fresh.options.env.ENSEMBLE_ISSUE_KEY],
				bound: (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey,
				first: first.map(item => item.kind),
				second: [second[0].kind, second[0].origin, second[0].purpose, second.map(item => item.kind)],
				status: tasks.map(item => [item.issueKey, item.status]).sort(),
			}, {
				plan: ['idle', true, 'idle', undefined],
				restarted: [true, false, undefined],
				bound: 'AI-1',
				first: ['born', 'work', 'step', 'step', 'report', 'status', 'assign', 'message', 'report'],
				second: ['born', 'dispatch', '결제 문서 정리해줘', ['born', 'work', 'report']],
				status: [['AI-1', 'doing'], ['AI-2', 'doing']],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('보고를 마친 세션이 끝나지 않은 일감에서 새 일을 받아 새 이름을 알리면 새 일감으로 나뉜다. 이어지는 지시·단계가 남은 보고는 나누지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const session = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const work = (id, task, alias) => hub.agentFor(session.id).emit({ type: 'tool-start', id, name: WORK_STATUS, title: '작업 알림', rawInput: { task, alias } });
			const keyOf = async id => (await core.getSnapshot()).sessions.find(item => item.id === id)?.issueKey;
			// 단계를 알리지 않고 보고했다: 보고 때는 끝나지 않는다
			await core.sendMessage(session.id, '앱 충돌 고쳐줘', []);
			work('w1', '앱 충돌 원인 찾는 중', '충돌 수정');
			await until(async () => (await core.getTaskEvents('AI-1')).length > 0, '일감 AI-1 생김');
			await hub.agentFor(session.id).reply('충돌을 고쳤습니다.');
			await untilSettled(core, session.id);
			// 이어지는 지시: 이름을 그대로 두면 같은 일감에 남는다
			await core.sendMessage(session.id, '고친 내용 설명도 붙여줘', []);
			work('w2', '고친 내용 설명 쓰는 중', '충돌 수정');
			await hub.agentFor(session.id).reply('설명을 붙였습니다.');
			await untilSettled(core, session.id);
			const kept = [await keyOf(session.id), (await core.getTasks()).find(item => item.issueKey === 'AI-1')?.status];
			// 상관없는 새 일: 새 이름을 알리면 앞 일감은 끝나고 새 일감이 생긴다
			await core.sendMessage(session.id, '휴대폰 입력창이 너무 커요', []);
			work('w3', '입력창 높이 오류 찾는 중', '입력창 높이 수정');
			await until(async () => await keyOf(session.id) === 'AI-2', '새 일감 AI-2');
			await hub.agentFor(session.id).reply('입력창 높이를 고쳤습니다.');
			await untilSettled(core, session.id);
			const first = await core.getTaskEvents('AI-1');
			const second = await core.getTaskEvents('AI-2');
			const closed = first.at(-1);

			// 알린 단계가 남은 채 보고한 세션(리뷰를 기다리는 중 등)은 새 이름을 알려도 나누지 않는다
			const waiting = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.sendMessage(waiting.id, '저장소 나눠줘', []);
			hub.agentFor(waiting.id).emit({ type: 'tool-start', id: 'v1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '저장소 나누기', alias: '저장소 나누기', steps: [{ text: '나누기', status: 'done' }, { text: '리뷰 받기', status: 'active' }] } });
			const waitingKey = await until(() => keyOf(waiting.id), '저장소 일감 생김');
			await hub.agentFor(waiting.id).reply('리뷰를 기다립니다.');
			await untilSettled(core, waiting.id);
			await core.sendMessage(waiting.id, '리뷰 지적 고쳐줘', []);
			hub.agentFor(waiting.id).emit({ type: 'tool-start', id: 'v2', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '리뷰 지적 고치는 중', alias: '리뷰 지적 반영' } });
			await hub.agentFor(waiting.id).reply('고쳤습니다.');
			await untilSettled(core, waiting.id);

			assert.deepStrictEqual({
				kept,
				closed: [closed.kind, closed.status, closed.actor, closed.progress, closed.summary, closed.agentCount],
				first: first.map(item => item.kind),
				second: [second[0].kind, second[0].evidence, second[0].purpose, second.map(item => item.kind)],
				status: (await core.getTasks()).filter(item => item.issueKey !== waitingKey).map(item => [item.issueKey, item.status]).sort(),
				waiting: [await keyOf(waiting.id), (await core.getTasks()).find(item => item.issueKey === waitingKey)?.status],
			}, {
				kept: ['AI-1', 'doing'],
				closed: ['status', 'done', 'system', 100, '보고를 마친 뒤 새 일("입력창 높이 수정")을 받아 끝난 것으로 봄', 1],
				// 새 일의 지시는 받은 때 아직 앞 일감에 묶여 있어 앞 일감에 남고, 새 일감의 목적이 된다.
				first: ['born', 'work', 'report', 'message', 'work', 'report', 'message', 'status'],
				second: ['born', 'AI-1 다음 일', '휴대폰 입력창이 너무 커요', ['born', 'work', 'report']],
				status: [['AI-1', 'done'], ['AI-2', 'doing']],
				waiting: [waitingKey, 'doing'],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('이름을 고정한 세션은 앞서 알린 작업 이름과 견주고, 새 일 지시 뒤 일하는 중에 덧붙인 말은 나누기를 막지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const keyOf = async id => (await core.getSnapshot()).sessions.find(item => item.id === id)?.issueKey;
			const statusOf = async key => (await core.getTasks()).find(item => item.issueKey === key)?.status;
			// 사용자가 이름을 고정한 세션: 같은 alias 로 이어지면 남고, 다른 alias 로 새 일을 하면 나뉜다
			const locked = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.updateSession(locked.id, { name: '내가 지은 이름' });
			const work = (id, task, alias) => hub.agentFor(locked.id).emit({ type: 'tool-start', id, name: WORK_STATUS, title: '작업 알림', rawInput: { task, alias } });
			await core.sendMessage(locked.id, '앱 충돌 고쳐줘', []);
			work('w1', '앱 충돌 원인 찾는 중', '충돌 수정');
			const lockedKey = await until(() => keyOf(locked.id), '일감 생김');
			await hub.agentFor(locked.id).reply('충돌을 고쳤습니다.');
			await untilSettled(core, locked.id);
			await core.sendMessage(locked.id, '고친 내용 설명도 붙여줘', []);
			work('w2', '고친 내용 설명 쓰는 중', '충돌 수정');
			await hub.agentFor(locked.id).reply('설명을 붙였습니다.');
			await untilSettled(core, locked.id);
			const kept = [await keyOf(locked.id) === lockedKey, await statusOf(lockedKey)];
			await core.sendMessage(locked.id, '결제 문서 정리해줘', []);
			work('w3', '결제 문서 정리 중', '결제 문서');
			await until(async () => (await keyOf(locked.id)) !== lockedKey && !!(await keyOf(locked.id)), '고정 이름 세션의 새 일감');
			await hub.agentFor(locked.id).reply('정리했습니다.');
			await untilSettled(core, locked.id);
			const lockedSplit = [await statusOf(lockedKey), (await core.getTaskEvents(lockedKey)).at(-1).sessionName, (await core.getSnapshot()).sessions.find(item => item.id === locked.id).name];

			// 새 일을 지시한 뒤 일하는 중에 한마디 덧붙여도, 새 이름을 알리면 나뉜다
			const plain = await core.createSession({ kind: 'claude', cwd: hub.dir });
			const emit = (id, task, alias) => hub.agentFor(plain.id).emit({ type: 'tool-start', id, name: WORK_STATUS, title: '작업 알림', rawInput: { task, alias } });
			await core.sendMessage(plain.id, '로그인 오류 고쳐줘', []);
			emit('p1', '로그인 오류 찾는 중', '로그인 수정');
			const plainKey = await until(() => keyOf(plain.id), '로그인 일감 생김');
			await hub.agentFor(plain.id).reply('로그인을 고쳤습니다.');
			await untilSettled(core, plain.id);
			await core.sendMessage(plain.id, '휴대폰 입력창이 너무 커요', []);
			const busy = (await core.getSnapshot()).sessions.find(item => item.id === plain.id).state;
			await core.sendMessage(plain.id, '참고로 관리창 입력창도요', []);
			emit('p2', '입력창 높이 오류 찾는 중', '입력창 높이 수정');
			await until(async () => (await keyOf(plain.id)) !== plainKey && !!(await keyOf(plain.id)), '입력창 새 일감');
			await hub.agentFor(plain.id).reply('입력창 높이를 고쳤습니다.');
			await untilSettled(core, plain.id);

			assert.deepStrictEqual({
				kept,
				lockedSplit,
				plain: [busy, await statusOf(plainKey), (await core.getTaskEvents(plainKey)).at(-1).summary],
			}, {
				kept: [true, 'doing'],
				// 옛 일감의 끝 사건에는 옛 이름이 남고, 고정한 세션 이름은 바뀌지 않는다
				lockedSplit: ['done', '내가 지은 이름', '내가 지은 이름'],
				plain: ['busy', 'done', '보고를 마친 뒤 새 일("입력창 높이 수정")을 받아 끝난 것으로 봄'],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('질문에 한 답은 일감에 답으로 한 번만 남고, 새 지시로 또 남지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const session = await core.createSession({ kind: 'claude', cwd: hub.dir, issueKey: 'ENS-3' });
			await core.sendMessage(session.id, '설정 화면의 저장 단추를 고쳐 줘', []);
			await hub.agentFor(session.id).reply('질문: 어느 쪽으로 고칠까요?\n1. 바로 저장\n2. 확인 후 저장');
			await untilSettled(core, session.id);
			const card = (await core.getHistory(session.id)).find(entry => entry.type === 'question');
			await core.answerQuestion(session.id, card.id, '1');
			await hub.agentFor(session.id).reply('바로 저장하도록 고쳤습니다.');
			await untilSettled(core, session.id);
			const events = await core.getTaskEvents('ENS-3');
			assert.deepStrictEqual(events.filter(item => item.kind === 'message' || item.kind === 'answer').map(item => [item.kind, item.summary]), [
				['message', '설정 화면의 저장 단추를 고쳐 줘'],
				['answer', '1. 바로 저장'],
			]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('작업 기록 스크립트는 일하는 중에 생긴 일감을 세션 ID 로 찾는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const session = await core.createSession({ kind: 'claude', cwd: hub.dir });
			await core.sendMessage(session.id, '문서 고쳐줘', []);
			hub.agentFor(session.id).emit({ type: 'tool-start', id: 'w1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '문서 고치기' } });
			await until(async () => (await core.getTaskEvents('AI-1')).length > 0, '일감 생김');
			const { stdout } = await promisify(execFile)(process.execPath, [
				join(repoRoot, 'scripts', 'task-event.mjs'), '--kind', 'status', '--summary', '검토 끝', '--status', 'done', '--progress', '100',
			], { env: { ...process.env, CODE_OSS_TASK_DIR: join(hub.dir, 'tasks'), ENSEMBLE_SESSION_ID: session.id, ENSEMBLE_ISSUE_KEY: '' } });
			const done = await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1' && item.status === 'done'), '스크립트로 완료');
			assert.deepStrictEqual([stdout.startsWith('기록했습니다: AI-1 status'), done.progress], [true, 100]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('단계를 알리지 않고 보고한 뒤 오래 쉬면 일감이 끝나고, 남은 단계가 있으면 끝나지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const later = () => Date.now() + 31 * 60_000;
			// 단계 없이 일을 알리고 보고한 세션
			const plain = await core.createSession({ kind: 'claude', name: '단계 없음', cwd: hub.dir });
			await core.sendMessage(plain.id, '태블릿 화면 확인해줘', []);
			const agent = hub.agentFor(plain.id);
			agent.emit({ type: 'tool-start', id: 'w1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '태블릿 화면 확인' } });
			await until(async () => (await core.getTaskEvents('AI-1')).length > 0, '일감 AI-1 생김');
			await agent.reply('확인했습니다. 다시 열면 보입니다.');
			await untilSettled(core, plain.id);
			// 알린 단계가 남은 세션 (도우미·리뷰를 기다리는 중)
			const waiting = await core.createSession({ kind: 'claude', name: '단계 남음', cwd: hub.dir });
			await core.sendMessage(waiting.id, '저장소 나눠줘', []);
			const other = hub.agentFor(waiting.id);
			other.emit({ type: 'tool-start', id: 'w2', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '저장소 나누기', steps: [{ text: '나누기', status: 'done' }, { text: '리뷰 받기', status: 'active' }] } });
			await until(async () => (await core.getTaskEvents('AI-2')).length > 0, '일감 AI-2 생김');
			await other.reply('리뷰를 기다립니다.');
			await untilSettled(core, waiting.id);

			// 아직 오래 쉬지 않았으면 끝내지 않는다
			assert.deepStrictEqual(await core.finishIdleTasks(Date.now()), []);
			assert.deepStrictEqual(await core.finishIdleTasks(later()), ['AI-1']);
			const tasks = await core.getTasks();
			const last = (await core.getTaskEvents('AI-1')).at(-1);
			assert.deepStrictEqual({
				status: ['AI-1', 'AI-2'].map(key => tasks.find(item => item.issueKey === key)?.status),
				last: [last.kind, last.status, last.actor, last.progress, last.summary],
				again: await core.finishIdleTasks(later()),
			}, {
				status: ['done', 'doing'],
				last: ['status', 'done', 'system', 100, '보고를 마치고 30분 동안 다음 지시가 없어 끝난 것으로 봄'],
				again: [],
			});

			// 지시 없이 일이 이어지면(스스로 깨어남 등) 끝남을 거두고 다시 연다
			await agent.reply('이어서 마무리했습니다.');
			await untilSettled(core, plain.id);
			await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1')?.status === 'doing', 'AI-1 다시 열림');
			assert.equal((await core.getTaskEvents('AI-1')).at(-2).summary, '끝난 것으로 본 뒤 일이 이어져 다시 엶');

			// 다른 세션에 보내고 답을 기다리는 세션은 오래 쉬어도 끝내지 않는다
			const asking = await core.createSession({ kind: 'claude', name: '리뷰 기다림', cwd: hub.dir });
			await core.sendMessage(asking.id, '리뷰 받고 마무리해줘', []);
			const third = hub.agentFor(asking.id);
			third.emit({ type: 'tool-start', id: 'w3', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '리뷰 받기' } });
			const key = await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === asking.id)?.issueKey, '리뷰 일감 생김');
			third.emit({ type: 'tool-start', id: 's1', name: 'mcp__session-chat__session_send', title: '세션에 보내기', rawInput: { to: 'reviewer', message: '봐 주세요' } });
			third.emit({ type: 'tool-end', id: 's1', output: '보냈습니다', error: false });
			await third.reply('리뷰를 요청했습니다.');
			await untilSettled(core, asking.id);
			assert.equal((await core.finishIdleTasks(later())).includes(key), false, '답을 기다리는 일감은 끝내지 않는다');
			// 기다림이 너무 길면(문턱의 4배) 접고 끝낸다
			assert.equal((await core.finishIdleTasks(Date.now() + 121 * 60_000)).includes(key), true);

			// 받은 글에 대한 답장(reply_to)은 기다림이 아니다
			const replier = await core.createSession({ kind: 'claude', name: '답장', cwd: hub.dir });
			await core.sendMessage(replier.id, '검토하고 결과 알려줘', []);
			const fourth = hub.agentFor(replier.id);
			fourth.emit({ type: 'tool-start', id: 'w4', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '검토하기' } });
			const replyKey = await until(async () => (await core.getSnapshot()).sessions.find(item => item.id === replier.id)?.issueKey, '검토 일감 생김');
			fourth.emit({ type: 'tool-start', id: 's2', name: 'mcp__session-chat__session_send', title: '세션에 보내기', rawInput: { to: 'asker', message: '검토 끝', reply_to: 'm-1' } });
			fourth.emit({ type: 'tool-end', id: 's2', output: '보냈습니다', error: false });
			await fourth.reply('검토 결과를 보냈습니다.');
			await untilSettled(core, replier.id);
			assert.equal((await core.finishIdleTasks(later())).includes(replyKey), true, '답장만 보낸 일감은 끝난다');
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});
