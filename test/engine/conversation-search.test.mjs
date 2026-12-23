// 대화 내용 검색: 일감에서는 그 일감을 하던 동안의 대화만, 세션에서는 그 세션의 대화 전부에서 찾는다.
// 정리된 세션의 남은 기록과 본 세션에 합쳐진 도우미 대화도 본다.

import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { compiled, openHub, removeDir, until, untilSettled } from './helpers.mjs';

const { entryOrigin, excerptAround, hasWords, searchWords, taskTalkSpans } = await import(compiled('sessionHub/common/conversationSearch.js'));
const { searchHistory } = await import(compiled('sessionHub/node/conversationHistory.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';

describe('검색 규칙', () => {

	test('띄어쓰기로 나눈 낱말이 모두 들어 있어야 하고 대소문자는 가리지 않는다', () => {
		assert.deepEqual(searchWords('  Login  화면 login '), ['login', '화면']);
		assert.deepEqual(searchWords(' \n '), []);
		assert.ok(hasWords('화면에서 LOGIN 단추', ['login', '화면']));
		assert.ok(!hasWords('화면에서 단추', ['login', '화면']));
	});

	test('찾은 곳 둘레를 한 줄로 보이고, 잘린 쪽에 줄임표를 붙인다', () => {
		assert.equal(excerptAround('첫 줄\n\n 둘째   줄', ['둘째']), '첫 줄 둘째 줄');
		const long = excerptAround(`${'앞'.repeat(300)} 찾는말 ${'뒤'.repeat(300)}`, ['찾는말']);
		assert.match(long, /^…앞+ 찾는말 뒤+…$/);
		assert.ok(long.length < 250);
		assert.equal(excerptAround('## 결과\n**환불 단추**의 `onClick` 을 고침\n![화면](<C:/a b/1.png>)\n- src/**/*.ts', ['환불']), '결과 환불 단추의 onClick 을 고침 [이미지: 화면] - src/**/*.ts', '마크다운 표시는 뺀다');
		assert.equal(excerptAround('**환불** 과 `x`', ['**환불**']), '**환불** 과 `x`', '찾은 말에 든 표시는 둔다');
		assert.doesNotMatch(excerptAround(`${'😀'.repeat(200)}끝말${'😀'.repeat(200)}`, ['끝말']), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, '그림 문자를 반으로 자르지 않는다');
	});

	test('합쳐진 도우미 대화는 처음 쓴 세션과 항목을 찾아낸다', () => {
		assert.deepEqual(entryOrigin('me', 'e-1'), { sessionId: 'me', entryId: 'e-1' });
		assert.deepEqual(entryOrigin('me', 'helper:h1:entry:e-1'), { sessionId: 'h1', entryId: 'e-1' });
		assert.deepEqual(entryOrigin('me', 'helper:h1:entry:helper:h2:entry:e-1'), { sessionId: 'h2', entryId: 'e-1' });
	});

	test('한 세션이 여러 일감을 차례로 하면 앞뒤 일감의 사건으로 구간을 가른다', () => {
		const event = (ts, issueKey, kind, extra) => ({ id: `${ts}`, ts, issueKey, kind, summary: '', sessionId: 's', ...extra });
		const events = [event(10, 'A', 'born'), event(20, 'A', 'report'), event(30, 'B', 'born'), event(40, 'B', 'report'), event(50, 'A', 'message'), event(60, 'A', 'report')];
		assert.deepEqual([...taskTalkSpans(events, 'A')], [['s', [{ from: -Infinity, to: 20 }, { from: 40, to: Infinity }]]], '다음 일감을 만든 글은 다음 일감의 것이다');
		assert.deepEqual([...taskTalkSpans(events, 'B')], [['s', [{ from: 20, to: 50 }]]], '일감을 만든 글은 born 보다 먼저 온다');
		assert.deepEqual([...taskTalkSpans([event(10, 'A', 'fork', { toSessionId: 'h' })], 'A').keys()], ['h', 's'], '사건을 남기지 않은 도우미도 본다');
		assert.equal(taskTalkSpans(events, 'C').size, 0);
	});
});

describe('기록 훑기', () => {

	test('고쳐 쓴 글은 마지막 것으로 보고, 도구 기록·깨진 줄은 건너뛴다', async () => {
		const hub = await openHub();
		try {
			const path = join(hub.dir, 'talk.jsonl');
			const row = (op, entry) => JSON.stringify({ op, entry });
			await writeFile(path, [
				row('add', { id: 'a', ts: 1, type: 'assistant', text: '' }),
				row('update', { id: 'a', ts: 1, type: 'assistant', text: '경로는 "C:\\work" 입니다\n끝' }),
				row('add', { id: 'b', ts: 2, type: 'user', text: '경로를 알려 줘' }),
				row('update', { id: 'b', ts: 2, type: 'user', text: '다른 말' }),
				row('add', { id: 'c', ts: 3, type: 'tool', name: 'Bash', title: '경로 보기', output: '경로', status: 'done' }),
				'{"op":"add","entry":{"id":"d","type":"user","text":"경로',
				row('add', { id: 'e', ts: 5, type: 'question', title: '경로 고르기', options: [{ label: 'D 드라이브' }], answer: 'D 드라이브' }),
			].join('\n'));
			const ids = async query => (await searchHistory(path, searchWords(query))).map(entry => entry.id);
			assert.deepEqual(await ids('경로'), ['a', 'e']);
			assert.deepEqual(await ids('"c:\\work"'), ['a'], '따옴표와 역슬래시도 그대로 찾는다');
			assert.deepEqual(await ids('n끝'), [], '줄바꿈 표시는 글자가 아니다');
			assert.deepEqual(await ids('경로 드라이브'), ['e']);
			assert.deepEqual(await searchHistory(join(hub.dir, 'none.jsonl'), ['x']), []);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});

describe('대화 내용 검색', () => {

	async function open() {
		const hub = await openHub();
		const { core } = hub;
		let count = 0;
		const session = async id => (await core.getSnapshot()).sessions.find(item => item.id === id);
		const tool = (id, name, rawInput) => hub.agentFor(id).emit({ type: 'tool-start', id: `t${++count}`, name, title: name, rawInput });
		return {
			...hub, session, tool,
			/** 지시를 보내 새 일감을 만들고 답까지 받는다. */
			work: async (id, text, alias, answer) => {
				const before = (await session(id)).issueKey;
				await core.sendMessage(id, text, []);
				tool(id, WORK_STATUS, { task: `${alias} 하는 중`, alias });
				const key = await until(async () => {
					const now = (await session(id)).issueKey;
					return now && now !== before && (await core.getTaskEvents(now)).length ? now : undefined;
				}, `새 일감: ${alias}`);
				await hub.agentFor(id).reply(answer);
				await untilSettled(core, id);
				await until(async () => (await core.getTaskEvents(key)).some(event => event.kind === 'report'), '보고 사건');
				return key;
			},
			finish: async key => {
				await core.setTaskStatus(key, 'review');
				await core.setTaskStatus(key, 'done');
			},
			texts: async (query, scope) => (await core.searchConversations(query, scope)).hits.map(hit => hit.excerpt),
		};
	}

	test('일감에서 찾으면 그 일감을 하던 동안의 글만, 세션에서 찾으면 모두 새것부터 나온다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ name: '', kind: 'claude', cwd: hub.dir });
			const first = await hub.work(id, '결제 화면을 고쳐 줘', '결제 화면 수정', '결제 단추를 고쳤습니다');
			await hub.finish(first);
			const second = await hub.work(id, '결제 문서를 써 줘', '결제 문서 작성', '결제 설명을 적었습니다');
			assert.deepEqual(await hub.texts('결제', { issueKey: first }), ['결제 단추를 고쳤습니다', '결제 화면을 고쳐 줘']);
			assert.deepEqual(await hub.texts('결제', { issueKey: second }), ['결제 설명을 적었습니다', '결제 문서를 써 줘']);
			assert.equal((await core.searchConversations('결제', { sessionId: id })).total, 4);

			const [answer, order] = (await core.searchConversations('결제 문서', { issueKey: second })).hits.concat((await core.searchConversations('적었습니다', { issueKey: second })).hits).reverse();
			assert.deepEqual({ by: order.by, name: order.name, text: order.text }, { by: 'user', name: '결제 문서 작성', text: undefined }, '열 수 있는 대화는 글 전체를 싣지 않는다');
			assert.equal(answer.by, 'agent');
			assert.ok((await core.getHistory(id)).some(entry => entry.id === order.entryId), '대화에서 그 글을 찾을 수 있다');

			assert.deepEqual(await core.searchConversations('  ', { issueKey: first }), { hits: [], total: 0 });
			assert.deepEqual(await core.searchConversations('결제', { issueKey: 'AI-999' }), { hits: [], total: 0 });
			await assert.rejects(core.searchConversations('결제', { sessionId: '../../x' }));
			await assert.rejects(core.searchConversations('결제', {}));
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('정리되거나 숨긴 세션은 대화를 열 수 없으므로 글 전체와 그때의 이름을 함께 준다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ name: '', kind: 'claude', cwd: hub.dir });
			const long = `앞부분 ${'가나다 '.repeat(200)}찾을 말은 여기`;
			const key = await hub.work(id, '배포해 줘', '배포 준비', long);
			await hub.finish(key);
			await core.updateSession(id, { hidden: true });
			assert.equal((await core.searchConversations('찾을', { issueKey: key })).hits[0].text, long);
			await core.deleteSession(id, false);
			const { hits: [hit] } = await core.searchConversations('찾을', { issueKey: key });
			assert.equal(hit.text, long);
			assert.equal(hit.name, '배포 준비');
			assert.match(hit.excerpt, /^…가나다.* 찾을 말은 여기$/);
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});

	test('본 세션에 합쳐진 도우미의 글은 한 번만, 도우미 이름과 열 수 있는 본 세션으로 나온다', async () => {
		const hub = await open();
		try {
			const { core } = hub;
			const { id } = await core.createSession({ name: '', kind: 'claude', cwd: hub.dir });
			await core.sendMessage(id, '앱을 만들어 줘', []);
			hub.tool(id, WORK_STATUS, { task: '앱 만드는 중', alias: '앱 제작' });
			hub.tool(id, REQUEST_HELPERS, { tasks: [{ title: '시험 작성', instruction: '로그인 시험을 써 줘' }] });
			const helper = await until(async () => (await core.getSnapshot()).sessions.find(item => item.helperOf === id), '도우미 생김');
			await until(() => hub.agentFor(helper.id)?.sent.length, '도우미가 일을 받음');
			await hub.agentFor(helper.id).reply('로그인 시험 세 개를 썼습니다');
			await until(async () => !(await hub.session(helper.id)), '도우미가 합쳐짐', 8000);
			const key = (await hub.session(id)).issueKey;
			for (const scope of [{ issueKey: key }, { sessionId: id }]) {
				const { hits } = await core.searchConversations('시험 썼습니다', scope);
				assert.equal(hits.length, 1);
				assert.deepEqual({ sessionId: hits[0].sessionId, name: hits[0].name, by: hits[0].by, text: hits[0].text }, { sessionId: id, name: '시험 작성', by: 'agent', text: undefined });
				assert.ok((await core.getHistory(id)).some(entry => entry.id === hits[0].entryId));
			}
		} finally {
			await hub.close();
			await removeDir(hub.dir);
		}
	});
});
