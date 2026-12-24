// AI일감의 일생: 에이전트가 일을 시작하면 생기고, 단계·지시·도우미 갈래·커밋을 사건으로 남기며,
// 단계를 다 끝내고 보고하면 검토로 넘어간다. 흐름 그래프는 도우미에서 갈라졌다가 결과에서 합쳐진다.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const flow = await import(compiled('sessionHub/common/taskFlow.js'));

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

	test('일을 알리면 일감이 생기고, 단계·커밋·보고를 남긴 뒤 단계를 다 끝내면 검토로 넘어간다', async () => {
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

			const task = await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1' && item.status === 'review'), '일감 검토');
			const events = await core.getTaskEvents('AI-1');
			const snapshot = (await core.getSnapshot()).sessions;
			assert.deepStrictEqual({
				events: events.map(item => [item.kind, item.summary, item.progress, item.actor, item.cl, item.status]),
				task: [task.title, task.purpose, task.progress, task.changes, task.sessionIds, task.closedAt === undefined],
				born: [events[0].origin, events[0].sessionName],
				commit: [events[3].vcs, events[3].branch, events[3].repo],
				// 앙상블이 지은 키는 세션 이름 앞에 붙이지 않는다. 짧은 대화 세션에는 일감이 없다.
				sessions: snapshot.map(item => [item.name, item.issueKey]).sort(),
				keys: (await core.getTasks()).map(item => item.issueKey),
				// 보고에는 그 차례에 일한 시간이, 검토 사건에는 끝날 때의 총합이 실린다.
				effort: [events[5].durationMs, events[6].agentMs, events[6].agentCount, events[6].workMs === task.workMs, task.agentMs, task.agentCount],
			}, {
				events: [
					['born', '토큰 만료 처리 고치기', undefined, 'system', undefined, 'doing'],
					['work', '토큰 만료 처리 고치기', 0, 'agent', undefined, undefined],
					['step', '원인 찾기', 50, 'agent', undefined, undefined],
					['commit', '토큰 만료 시 갱신', undefined, 'agent', '4f2a1c9', undefined],
					['step', '고치기', 100, 'agent', undefined, undefined],
					['report', '토큰이 만료되면 갱신하도록 고쳤습니다.', 100, 'agent', undefined, undefined],
					['status', '알린 단계를 모두 끝내고 보고함', 100, 'system', undefined, 'review'],
				],
				task: ['토큰 만료 처리 고치기', '로그인 토큰이 만료되면 튕기는 버그 고쳐줘', 100, ['4f2a1c9'], [session.id], true],
				born: ['chat', '로그인'],
				commit: ['git', 'main', 'app'],
				sessions: [['로그인', 'AI-1'], ['잡담', undefined]],
				keys: ['AI-1'],
				effort: [12, 12, 1, true, 12, 1],
			});

			await assert.rejects(core.sendMessage(session.id, '검토 중 추가 지시', []), /검토/);
			assert.deepStrictEqual(await core.getTaskEvents('AI-1'), events);
			await core.setTaskStatus('AI-1', 'done');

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
			await assert.rejects(core.setTaskStatus('AI-2', 'done'), /검토/);
			assert.equal((await core.getTasks()).find(item => item.issueKey === 'AI-2').status, 'doing');
			await core.setTaskStatus('AI-2', 'review');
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

	test('도우미 결과와 대화를 부모에 합치고 전용 세션을 정리한다', async () => {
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
			assert.equal(await snapshotOf(), undefined);
			const history = await core.getHistory(session.id);
			assert.ok(history.some(entry => entry.text === '로그도 같이 봐줘'));
			assert.equal(history.filter(entry => entry.text?.startsWith('[도우미 결과]')).length, 1);
			assert.equal((await core.getTaskEvents('AI-1')).filter(item => item.kind === 'join' && item.fromSessionId === helper.id).length, 1);
			await assert.rejects(core.sendMessage(helper.id, '새 작업', []));
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('늘 깨어 있는 도우미도 결과 전달 후 닫고, 재배정한 새 도우미와 부모의 대화는 정리에서 제외한다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const folder = join(hub.dir, 'app');
			await mkdir(folder, { recursive: true });
			const parent = await core.createSession({ kind: 'claude', name: '결제', cwd: folder });
			await core.sendMessage(parent.id, '결제 오류를 두 번 확인해줘', []);
			const agent = hub.agentFor(parent.id);
			const historyFile = id => join(hub.dir, 'SessionHubHistory', `${id}.jsonl`);
			const helpers = async () => (await core.getSnapshot()).sessions.filter(item => item.helperOf === parent.id);
			const assign = async (id, instruction) => {
				agent.emit({
					type: 'tool-start', id, name: REQUEST_HELPERS, title: '도우미 요청',
					rawInput: { tasks: [{ title: '결제 확인', instruction }] },
				});
				return until(async () => (await helpers()).find(item =>
					hub.agentFor(item.id)?.sent.some(message => message.text.includes(instruction))), instruction);
			};

			const first = await assign('h1', '첫 결제 확인');
			const firstAgent = hub.agentFor(first.id);
			await core.updateSession(first.id, { keepAwake: true });
			assert.equal((await helpers()).find(item => item.id === first.id).keepAwake, true);
			await agent.reply('첫 확인을 맡겼습니다.');
			await untilSettled(core, parent.id);
			await firstAgent.reply('첫 결제 오류 코드 PAY-417');
			await until(() => agent.sent.some(item => item.text.startsWith('[도우미 결과]') && item.text.includes('PAY-417')), '첫 결과 전달');
			assert.equal(firstAgent.alive, false);
			assert.deepEqual(await helpers(), []);

			const second = await assign('h2', '두 번째 결제 확인');
			const secondAgent = hub.agentFor(second.id);
			assert.notEqual(second.id, first.id);
			assert.notEqual(secondAgent, firstAgent);
			assert.equal(secondAgent.options.providerSessionId, undefined);
			assert.ok(secondAgent.sent.every(item => !item.text.includes('PAY-417')));
			assert.ok((await core.getHistory(second.id)).every(entry => !entry.text?.includes('PAY-417')));
			await agent.reply('두 번째 확인을 맡겼습니다.');
			await untilSettled(core, parent.id);

			// 부모 대화에 다 옮겨졌는지 확인한 도우미의 원본은 끝나는 대로 지운다. 일하는 도우미의 것은 남는다.
			await until(() => readFile(historyFile(first.id)).then(() => false, error => error.code === 'ENOENT'), '첫 도우미 원본 정리');
			assert.deepEqual(await core.helperHistoryCleanup(true), { count: 0, removed: 0 });
			assert.match(await readFile(historyFile(parent.id), 'utf8'), /첫 결제 확인/);
			const merged = await core.getHistory(parent.id);
			assert.ok(merged.some(entry => entry.text === '첫 결제 오류 코드 PAY-417'));
			assert.equal(merged.filter(entry => entry.text?.startsWith('[도우미 결과]') && entry.text.includes('PAY-417')).length, 1);
			assert.deepEqual((await helpers()).map(item => item.id), [second.id]);
			assert.equal(secondAgent.alive, true);
			await secondAgent.reply('두 번째 결제 성공');
			await until(() => agent.sent.some(item => item.text.startsWith('[도우미 결과]') && item.text.includes('두 번째 결제 성공')), '두 번째 결과 전달');
			await until(() => readFile(historyFile(second.id)).then(() => false, error => error.code === 'ENOENT'), '두 번째 도우미 원본 정리');
			assert.match(await readFile(historyFile(parent.id), 'utf8'), /두 번째 결제 확인/);
			await agent.reply('두 번의 확인을 마쳤습니다.');
			await untilSettled(core, parent.id);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	for (const kind of ['claude', 'codex']) {
		test(`도우미·리뷰어의 답은 끝난 일감에 늦게 와도 새 일감을 만들지 않는다 (${kind})`, async () => {
			const hub = await openHub();
			try {
				const { core } = hub;
				const session = await core.createSession({ kind, name: '본 세션' });
				const reviewer = await core.createSession({ kind: 'claude', name: '검토자' });
				await core.updateSession(reviewer.id, { reviewer: { role: '코드 리뷰어', scope: '코드 작업' } });
				const other = await core.createSession({ kind: 'claude', name: '다른 세션' });
				await core.sendMessage(session.id, '로그인 버그 고쳐줘', []);
				const issueKey = async () => (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey;
				let step = 0;
				const work = task => hub.agentFor(session.id).emit({ type: 'tool-start', id: `w${++step}`, name: WORK_STATUS, title: '작업 알림', rawInput: { task, steps: [{ text: task, status: 'active' }] } });
				hub.agentFor(session.id).emit({ type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청', rawInput: { tasks: [{ title: '화면 확인', instruction: '화면을 확인하세요.' }] } });
				const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === session.id), '도우미');
				await until(() => hub.agentFor(helper.id)?.sent.length, '도우미 지시 전달');

				// 도우미가 일을 알려도 본 세션의 일감에 이름만 올린다.
				hub.agentFor(helper.id).emit({ type: 'tool-start', id: 'hw', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '화면 확인 중' } });
				await core.runtimes.get(helper.id).taskQueue;

				// 일하는 중에 온 답이 줄을 섰다가 일감이 끝난 뒤 넘어가도 같다.
				await core.sendBetweenSessions(reviewer.id, session.id, '중간 의견');
				await core.setTaskStatus('AI-1', 'review');
				await core.setTaskStatus('AI-1', 'done');
				await hub.agentFor(session.id).reply('고쳤습니다.');
				if (kind === 'codex') {
					await until(() => hub.agentFor(session.id).sent.at(-1).text.includes('중간 의견'), '줄 선 답 전달');
					await hub.agentFor(session.id).reply('의견을 봤습니다.');
				}
				await untilSettled(core, session.id);
				for (const from of [helper, reviewer]) {
					await core.sendBetweenSessions(from.id, session.id, '늦은 답');
					work(`${from.name} 답 반영`);
					await core.runtimes.get(session.id).taskQueue;
					assert.equal(await issueKey(), 'AI-1');
					await hub.agentFor(session.id).reply('확인했습니다.');
					await untilSettled(core, session.id);
				}
				assert.deepStrictEqual((await core.getTasks()).map(item => [item.issueKey, item.status]), [['AI-1', 'done']]);

				// 보통 세션이 맡긴 일은 지금처럼 새 일감이 된다.
				await core.sendBetweenSessions(other.id, session.id, '결제 문서도 정리해줘');
				work('결제 문서 정리');
				await until(async () => await issueKey() === 'AI-2', '새 일감 AI-2');
			} finally {
				await hub.close();
				await removeDir(hub.dir);
			}
		});
	}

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
			await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1')?.status === 'review', 'AI-1 검토');
			await core.setTaskStatus('AI-1', 'done');

			// 6시간 보호 뒤에는 끝난 일감의 세션에 새 일을 맡겨도 된다.
			assert.equal((await core.planDispatch('결제 문서 정리해줘')).route, 'new');
			const old = Date.now() - 7 * 3600_000;
			const record = core.runtimes.get(session.id).record;
			record.lastActivityAt = old;
			record.work = { ...record.work, taskAt: old, reportAt: old, instructionAt: old };
			const plan = await core.planDispatch('결제 문서 정리해줘');
			const dispatched = await core.dispatch('결제 문서 정리해줘');
			const unbound = (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey;
			// 옛 일감 키와 지시문을 든 프로세스는 내리고, 빈 대화로 새 프로세스를 띄운다.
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
				restarted: [fresh !== agent, fresh.options.providerSessionId, fresh.options.instructions.includes('이 세션은 일감 AI-1'), fresh.options.env.ENSEMBLE_ISSUE_KEY],
				bound: (await core.getSnapshot()).sessions.find(item => item.id === session.id).issueKey,
				first: first.map(item => item.kind),
				second: [second[0].kind, second[0].origin, second[0].purpose, second.map(item => item.kind)],
				status: tasks.map(item => [item.issueKey, item.status]).sort(),
			}, {
				plan: ['idle', true, 'idle', undefined],
				restarted: [true, undefined, false, undefined],
				bound: 'AI-1',
				first: ['born', 'work', 'step', 'step', 'report', 'status', 'status', 'assign', 'message', 'report'],
				second: ['born', 'dispatch', '결제 문서 정리해줘', ['born', 'work', 'report']],
				status: [['AI-1', 'doing'], ['AI-2', 'doing']],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('보고 뒤 새 이름을 알려도 단계 유무와 관계없이 같은 일감에 남는다', async () => {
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
			await core.sendMessage(session.id, '휴대폰 입력창이 너무 커요', []);
			work('w3', '입력창 높이 오류 찾는 중', '입력창 높이 수정');
			await hub.agentFor(session.id).reply('입력창 높이를 고쳤습니다.');
			await untilSettled(core, session.id);
			const first = await core.getTaskEvents('AI-1');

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
				key: await keyOf(session.id),
				first: first.map(item => item.kind),
				status: (await core.getTasks()).filter(item => item.issueKey !== waitingKey).map(item => [item.issueKey, item.status]).sort(),
				waiting: [await keyOf(waiting.id), (await core.getTasks()).find(item => item.issueKey === waitingKey)?.status],
			}, {
				kept: ['AI-1', 'doing'],
				key: 'AI-1',
				first: ['born', 'work', 'report', 'message', 'work', 'report', 'message', 'work', 'report'],
				status: [['AI-1', 'doing']],
				waiting: [waitingKey, 'doing'],
			});
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('세션 이름을 고정하거나 작업 중 지시를 덧붙여도 이름 변경으로 일감이 나뉘지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const keyOf = async id => (await core.getSnapshot()).sessions.find(item => item.id === id)?.issueKey;
			const statusOf = async key => (await core.getTasks()).find(item => item.issueKey === key)?.status;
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
			await hub.agentFor(locked.id).reply('정리했습니다.');
			await untilSettled(core, locked.id);
			const lockedState = [await keyOf(locked.id), await statusOf(lockedKey), (await core.getTaskEvents(lockedKey)).at(-1).sessionName, (await core.getSnapshot()).sessions.find(item => item.id === locked.id).name];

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
			await hub.agentFor(plain.id).reply('입력창 높이를 고쳤습니다.');
			await untilSettled(core, plain.id);

			assert.deepStrictEqual({
				kept,
				lockedState,
				plain: [busy, await keyOf(plain.id), await statusOf(plainKey), (await core.getTaskEvents(plainKey)).at(-1).summary],
			}, {
				kept: [true, 'doing'],
				lockedState: [lockedKey, 'doing', '내가 지은 이름', '내가 지은 이름'],
				plain: ['busy', plainKey, 'doing', '입력창 높이를 고쳤습니다.'],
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

	test('도우미의 커밋과 늦게 온 검토 기록은 부모 일감을 잠그지 않는다', async () => {
		const hub = await openHub();
		try {
			const { core } = hub;
			const key = 'AI-215';
			const append = (kind, sessionId, extra) => core.recordTaskEvent({ issueKey: key, kind, sessionId, summary: kind, ...extra });
			await append('born', 'parent', { status: 'doing' });
			await append('fork', 'parent', { toSessionId: 'helper' });
			const commit = await append('commit', 'helper', { status: 'review', cl: 'abc' });
			assert.equal(commit.status, undefined);
			for (const [helperOf, status] of [['parent', 'review'], ['', 'done']]) {
				await promisify(execFile)(process.execPath, [
					join(repoRoot, 'scripts', 'task-event.mjs'), '--issue', key, '--kind', 'commit', '--summary', '부분 수정', '--status', status,
				], { env: { ...process.env, ENSEMBLE_TASK_DIR: join(hub.dir, 'tasks'), ENSEMBLE_SESSION_ID: 'helper', ENSEMBLE_HELPER_OF: helperOf } });
				core.journal.syncFromDisk();
				assert.equal(core.journal.statusOf(key), 'doing');
			}
			await append('join', 'parent', { fromSessionId: 'helper' });
			await append('status', 'helper', { status: 'done' });
			await append('commit', 'late', { status: 'review' });
			await append('fork', 'parent', { toSessionId: 'late' });
			assert.equal((await core.getTasks()).find(t => t.issueKey === key).status, 'doing');
			const commits = (await core.getTaskEvents(key)).filter(e => e.kind === 'commit');
			assert.equal(commits.length, 4);
			assert.ok(commits.every(e => !e.status));
			assert.equal(commits[0].cl, 'abc');
			await append('status', 'parent', { status: 'review' });
			assert.equal(core.journal.statusOf(key), 'review');
			await append('feedback', 'parent', { actor: 'user', status: 'doing', toSessionId: 'parent' });
			await append('commit', 'helper', { status: 'review' });
			assert.equal(core.journal.fixingFeedback(key, 'parent'), true);
			// 분담받은 세션이 이후 담당자가 되면 엔진이 확정한 검토를 유지한다.
			await append('status', 'helper', { status: 'review', actor: 'system' });
			assert.equal(core.journal.statusOf(key), 'review');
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
			], { env: { ...process.env, ENSEMBLE_TASK_DIR: join(hub.dir, 'tasks'), ENSEMBLE_SESSION_ID: session.id, ENSEMBLE_ISSUE_KEY: '', ENSEMBLE_HELPER_OF: '' } });
			// 기록은 바로 검토지만, 담당이 아직 일하는 동안은 진행으로 보이고 차례를 마치면 검토로 보인다.
			await until(() => core.journal.statusOf('AI-1') === 'review', '스크립트로 검토 기록');
			assert.equal((await core.getTasks()).find(item => item.issueKey === 'AI-1').status, 'doing');
			await hub.agentFor(session.id).reply('다 고침');
			const done = await until(async () => (await core.getTasks()).find(item => item.issueKey === 'AI-1' && item.status === 'review'), '스크립트로 검토');
			assert.deepStrictEqual([stdout.startsWith('기록했습니다: AI-1 status'), done.progress], [true, 100]);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('단계 없이 보고한 뒤 30분이 지나면 검토로 넘어가고 남은 단계가 있으면 진행 중으로 유지한다', async () => {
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
			assert.deepStrictEqual(await core.finishIdleTasks(Date.now() + 29 * 60_000), []);
			assert.deepStrictEqual(await core.finishIdleTasks(later()), ['AI-1']);
			const tasks = await core.getTasks();
			const last = (await core.getTaskEvents('AI-1')).at(-1);
			assert.deepStrictEqual({
				status: ['AI-1', 'AI-2'].map(key => tasks.find(item => item.issueKey === key)?.status),
				last: [last.kind, last.status, last.actor, last.progress, last.summary],
				again: await core.finishIdleTasks(later()),
			}, {
				status: ['review', 'doing'],
				last: ['status', 'review', 'system', 100, '보고를 마치고 30분 동안 다음 지시가 없어 검토로 옮김'],
				again: [],
			});

			await assert.rejects(core.sendMessage(plain.id, '이어서 마무리해줘', []), /검토/);
			await assert.rejects(core.setTaskStatus('AI-1', 'doing'), /검토/);
			assert.equal((await core.getTasks()).find(item => item.issueKey === 'AI-1').status, 'review');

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
