// 관리창에 할 일을 쓰면 알아서 맡긴다: 그 일을 하던 세션 → 남는 세션 → 새 세션.
// 일하는 동안 세션 이름은 하는 일로 바뀌고, 일을 나눌 때는 도우미 세션을 받는다.
// 오래 쉰 세션은 정리하되 항상 깨어 있게 한 세션은 남긴다. 질문 선택지에는 그림이 붙을 수 있다.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, freePort, get, openHub, parseAgentQuestion, post, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const dispatch = await import(compiled('sessionHub/common/sessionDispatch.js'));
const budget = await import(compiled('sessionHub/common/resourceBudget.js'));
const { parseWorkStatus } = await import(compiled('sessionHub/common/sessionWork.js'));
const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));

const WORK_STATUS = 'mcp__session-chat__work_status';
const REQUEST_HELPERS = 'mcp__session-chat__request_helpers';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function candidate(id, name, extra = {}) {
	return { id, name, state: 'ready', pendingQuestions: 0, keepAwake: false, hidden: false, lastActivityAt: 1_000, ...extra };
}

describe('알아서 맡기기 규칙', () => {

	test('지시에서 세션 별칭을 짓는다: 명령형 어미·군말·조사를 떼고 끝 동사는 이름꼴로', () => {
		assert.deepEqual([
			'로그인 화면 버그 고쳐줘',
			'결제 페이지 문서를 정리해 주세요',
			'빌드가 느린 원인을 좀 찾아서 고쳐줘\n자세한 건 로그 참고',
			'UI 시안 10개 만들어줘',
			'설정 화면 검토 중',
			'화면 시안 고르기: C:/work/mockups 의 시안 10장을 보여 주고 물어봐 줘',
			'C:/very/long/path/to/some/file.txt 열어 봐',
			'/compact',
		].map(dispatch.aliasFromText), ['로그인 화면 버그 수정', '결제 페이지 문서 정리', '빌드 느린 원인 찾아서 수정', 'UI 시안 10개 제작', '설정 화면 검토', '화면 시안 고르기', 'C:/very/long/path/to/so…', '']);
		assert.equal(dispatch.normalizeAlias(parseWorkStatus({ task: '로그인 고치기', alias: '  "로그인 오류 수정"\n' }).alias), '로그인 오류 수정');
	});

	test('남은 사용량: 5시간·1주 중 적게 남은 양, 다시 채워질 때가 지난 창은 다 남은 것으로', () => {
		const now = 1_000_000;
		assert.equal(dispatch.remainingPercent([{ id: 'five_hour', usedPercent: 91 }, { id: 'seven_day', usedPercent: 40 }, { id: 'seven_day_fable', usedPercent: 99 }], now), 9, '모델별 1주 창은 보지 않는다');
		assert.equal(dispatch.remainingPercent([{ id: 'primary', usedPercent: 100, resetsAt: now - 1 }, { id: 'secondary', usedPercent: 30 }], now), 70);
		assert.equal(dispatch.remainingPercent([], now), undefined);
		assert.equal(dispatch.remainingPercent([{ id: 'five_hour', usedPercent: 20 }, { id: 'seven_day', usedPercent: 30 }, { id: 'overage', usedPercent: 100, status: 'rejected' }], now), 70, '추가 사용량 창은 보지 않는다');
		assert.equal(dispatch.remainingPercent([{ id: 'five_hour', usedPercent: 97, status: 'rejected' }, { id: 'seven_day', usedPercent: 30 }], now), 0, '막힌 창은 쓴 비율과 상관없이 0');
		assert.deepEqual(dispatch.normalizeUsageRouting({ margin: 500, reserve: -3 }), { enabled: true, margin: 100, reserve: 0, excluded: [] });
		assert.deepEqual([
			dispatch.normalizeUsageRouting({ excluded: ['codex', 'codex', 'gemini'] }).excluded,
			dispatch.normalizeUsageRouting({ excluded: ['claude', 'codex'] }).excluded,
			dispatch.normalizeUsageRouting({ excluded: 'codex' }).excluded,
		], [['codex'], [], []], '아는 AI 만, 겹치지 않게, 둘 다 빼면 아무것도 빼지 않는다');
		assert.deepEqual(dispatch.normalizeUsageRouting(undefined), dispatch.DEFAULT_USAGE_ROUTING);
	});

	test('남은 사용량 따라 고르기: 차이가 기준 이상이면 많이 남은 AI 먼저, 아낌 기준 아래 AI 는 피한다', () => {
		const routing = { enabled: true, margin: 15, reserve: 10 };
		const usage = (claude, codex, extra = {}) => dispatch.usagePreference([
			{ kind: 'claude', label: 'Claude', available: true, remaining: claude },
			{ kind: 'codex', label: 'Codex', available: extra.codexOff ? false : true, remaining: codex },
		], extra.routing ?? routing);
		assert.equal(usage(30, 100).prefer, 'codex');
		assert.match(usage(30, 100).note, /Codex 사용량이 더 많이 남음 \(Claude 30% · Codex 100%\)/);
		assert.deepEqual(usage(60, 70), { avoid: [] }, '차이가 기준보다 작으면 그대로');
		assert.deepEqual(usage(5, 50), { prefer: 'codex', avoid: ['claude'], note: 'Claude 사용량이 10% 아래라 Codex에 맡김 (남은 양 Claude 5% · Codex 50%)' });
		assert.deepEqual(usage(5, 3), { avoid: [] }, '둘 다 거의 다 썼으면 피할 곳이 없다');
		assert.deepEqual(usage(5, 90, { codexOff: true }), { prefer: 'claude', avoid: ['codex'], note: 'Codex 로그인이 필요해 Claude에 맡김' }, '많이 남았어도 로그인 안 된 AI 로는 돌리지 않는다');
		assert.deepEqual(usage(30, undefined), { avoid: [] }, '한쪽 남은 양을 모르면 고르지 않는다');
		assert.deepEqual(usage(30, 100, { routing: { ...routing, enabled: false } }), { avoid: [] }, '끄면 전처럼');

		const claudeIdle = candidate('a', '세션 1', { kind: 'claude', state: 'awake' });
		const codexIdle = candidate('b', '세션 2', { kind: 'codex', state: 'idle' });
		const claudeLogin = candidate('c', '로그인 화면 버그 수정', { kind: 'claude', state: 'idle' });
		const toCodex = usage(30, 100);
		const plan = dispatch.planDispatch('배포 스크립트 점검', [claudeIdle, codexIdle], toCodex);
		assert.deepEqual([plan.route, plan.sessionId, plan.kind], ['idle', 'b', 'codex'], '깨어 있는 Claude 보다 쉬던 Codex 세션');
		assert.match(plan.reason, /Codex 사용량이 더 많이 남음/);
		const fresh = dispatch.planDispatch('배포 스크립트 점검', [claudeIdle], toCodex);
		assert.deepEqual([fresh.route, fresh.kind], ['new', 'codex'], '남는 Codex 세션이 없으면 Codex 로 새로 만든다');
		assert.deepEqual([dispatch.planDispatch('배포 스크립트 점검', [claudeIdle, codexIdle]).sessionId], ['a'], '사용량을 주지 않으면 전처럼');
		assert.equal(dispatch.planDispatch('클로드로 배포 스크립트 점검', [claudeIdle, codexIdle], toCodex).sessionId, 'a', 'AI 를 말하면 그대로');
		assert.equal(dispatch.planDispatch('로그인 화면 버그 다시 봐줘', [claudeLogin, codexIdle], toCodex).sessionId, 'c', '하던 일은 넉넉하면 그대로 이어 받는다');
		const exhausted = usage(5, 50);
		const moved = dispatch.planDispatch('로그인 화면 버그 다시 봐줘', [claudeLogin, codexIdle], exhausted);
		assert.deepEqual([moved.sessionId, moved.kind], ['b', 'codex'], '거의 다 쓴 AI 의 세션은 하던 일이라도 피한다');
		assert.equal(dispatch.planDispatch('"로그인 화면 버그 수정" 세션은 표도 넣어', [claudeLogin, codexIdle], exhausted).sessionId, 'c', '이름으로 콕 집으면 그대로');
	});

	test('설정에서 뺀 AI 는 사용량과 상관없이 알아서 맡기지 않는다', () => {
		const usages = (claude, codex, codexAvailable = true) => [
			{ kind: 'claude', label: 'Claude', available: true, remaining: claude },
			{ kind: 'codex', label: 'Codex', available: codexAvailable, remaining: codex },
		];
		for (const kind of ['claude', 'codex']) {
			const off = dispatch.usagePreference([], { enabled: false, excluded: [kind] });
			const owner = candidate('old', '로그인', { kind, state: 'idle', issueKey: 'AI-76', baseName: '배포' });
			const pick = text => dispatch.planDispatch(text, [owner], off);
			for (const text of ['로그인 세션 만료 오류 고쳐줘', '로그인 세션이 끊겨', kind === 'claude' ? '코덱스로 로그인 세션 만료 오류 수정' : '클로드로 로그인 세션 만료 오류 수정', '재로그인 오류를 고쳐줘', '로그인 화면을 개선해줘', '배포 오류', '재로그인 세션은 확인해줘', kind === 'claude' ? '코덱스로 로그인 확인' : '클로드로 로그인 확인']) {
				assert.notEqual(pick(text).kind, kind, text);
			}
			for (const text of ['로그인 세션에 전달', '"로그인" 세션은 확인해줘', 'AI-76 이어서 해']) {
				assert.equal(pick(text).sessionId, 'old', text);
			}
		}
		const noCodex = { enabled: true, margin: 15, reserve: 10, excluded: ['codex'] };
		assert.deepEqual(dispatch.usagePreference(usages(5, 100), noCodex), { prefer: 'claude', avoid: ['codex'], excluded: ['codex'], note: '설정에서 Codex 빼 둠' }, 'Codex 가 훨씬 많이 남아도 Claude');
		assert.deepEqual(dispatch.usagePreference(usages(30, 100), { ...noCodex, enabled: false }), { prefer: 'claude', avoid: ['codex'], excluded: ['codex'], note: '설정에서 Codex 빼 둠' }, '사용량 따라 고르기를 꺼도 뺀다');
		const noClaude = { enabled: true, margin: 15, reserve: 10, excluded: ['claude'] };
		assert.deepEqual(dispatch.usagePreference(usages(90, 20), noClaude), { prefer: 'codex', avoid: ['claude'], excluded: ['claude'], note: '설정에서 Claude 빼 둠' });
		for (const list of [usages(90, 20, false), [], usages(90, 20).slice(1)]) {
			const preference = dispatch.usagePreference(list, noClaude);
			assert.equal(dispatch.planDispatch('새 작업', [], preference).kind, 'codex', '로그인이나 사용량 정보가 없어도 제외 유지');
			assert.deepEqual(preference.avoid, ['claude']);
		}

		const claudeLogin = candidate('c', '로그인 화면 버그 수정', { kind: 'claude', state: 'idle' });
		const codexIdle = candidate('b', '세션 2', { kind: 'codex', state: 'idle' });
		const claudeAwake = candidate('a', '세션 1', { kind: 'claude', state: 'awake' });
		const off = dispatch.usagePreference(usages(90, 20), noClaude);
		const moved = dispatch.planDispatch('로그인 화면 버그 다시 봐줘', [claudeLogin, codexIdle], off);
		assert.deepEqual([moved.sessionId, moved.kind], ['b', 'codex'], '뺀 AI 의 세션은 하던 일이라도 맡기지 않는다');
		assert.match(moved.reason, /설정에서 Claude 빼 둠/);
		const fresh = dispatch.planDispatch('배포 스크립트 점검', [claudeAwake], off);
		assert.deepEqual([fresh.route, fresh.kind], ['new', 'codex'], '남는 세션이 뺀 AI 뿐이면 다른 AI 로 새로 만든다');
		assert.equal(dispatch.planDispatch('클로드로 배포 스크립트 점검', [claudeAwake, codexIdle], off).sessionId, 'a', '지시에서 AI 를 말하면 그대로');
		assert.equal(dispatch.planDispatch('"로그인 화면 버그 수정" 세션은 표도 넣어', [claudeLogin, codexIdle], off).sessionId, 'c', '이름으로 콕 집으면 그대로');
	});

	test('하던 세션 → 남는 세션 → 새 세션 순서로 고른다', () => {
		const login = candidate('a', '로그인 화면 버그 수정', { state: 'busy' });
		const docs = candidate('b', '결제 문서 정리', { state: 'idle', lastActivityAt: 500 });
		const fresh = candidate('c', '세션 3', { state: 'awake', contextTokens: 10 });
		const jira = candidate('d', 'ENS-7 차트', { issueKey: 'ENS-7', state: 'ready' });
		const plans = [
			dispatch.planDispatch('로그인 버그 다시 봐줘', [{ ...login, state: 'idle' }, docs, fresh]),
			// 낱말만 겹쳐서는 바쁜 세션 뒤에 줄 세우지 않는다. 이름이나 일감 키를 콕 집으면 줄 선다.
			dispatch.planDispatch('로그인 버그 다시 봐줘', [login, docs, fresh]),
			dispatch.planDispatch('로그인 화면 버그 수정 세션은 모바일도 봐줘', [login, docs]),
			dispatch.planDispatch('ENS-7 범례도 고쳐', [login, jira]),
			dispatch.planDispatch('"결제 문서 정리" 세션은 표도 넣어', [login, docs]),
			// 흔한 낱말(화면·수정)만 겹치면 같은 일로 보지 않는다. 깨어 있는 세션이 쉬는 세션보다 먼저다.
			dispatch.planDispatch('설정 화면 수정해줘', [login, docs, fresh, jira]),
			dispatch.planDispatch('배포 스크립트 점검', [login, docs]),
			// 경로의 폴더 이름만 겹쳐서는 같은 일로 보지 않는다.
			dispatch.planDispatch('C:\\Users\\me\\AppData\\mockups 시안 골라 줘', [candidate('g', '보고 시연', { state: 'awake', work: { instruction: 'C:\\Users\\me\\AppData\\report 확인', instructionAt: 1 } }), docs]),
			dispatch.planDispatch('배포 스크립트 점검', [login, candidate('e', '질문 중', { pendingQuestions: 1 }), candidate('f', '숨김', { hidden: true, state: 'busy' })]),
		];
		assert.deepEqual(plans.map(plan => [plan.route, plan.sessionId, plan.reason]), [
			['continue', 'a', '"로그인" 일을 하던 세션'],
			['idle', 'c', '지시를 기다리던 세션'],
			['continue', 'a', '지시에 이름이 나온 세션'],
			['continue', 'd', 'ENS-7 을(를) 맡은 세션'],
			['continue', 'b', '지시에 이름이 나온 세션'],
			['idle', 'c', '지시를 기다리던 세션'],
			['idle', 'b', '쉬고 있던 세션 (깨워서 맡김)'],
			['idle', 'g', '지시를 기다리던 세션'],
			['new', undefined, '남는 세션이 없어 새로 만듦'],
		]);
		assert.equal(plans[8].sessionName, '배포 스크립트 점검');
	});

	test('지시에서 맡길 AI 를 읽고, 그 AI 의 세션만 고르거나 그 AI 로 새로 만든다', () => {
		const said = ['코덱스로 문서 번역해 줘', 'GPT 로 로그인 버그 고쳐줘', 'gpt-5로 정리해', '지피티한테 맡겨 테스트 짜기', 'codex 세션으로 만들어서 리뷰해줘', 'use codex to refactor', '클로드 코드로 빌드 고쳐',
			'GPT가 만든 코드 리뷰해 줘', '코덱스 로그 봐줘', 'OpenAI API 연동 코드 짜줘', '설명서를 영어로 번역해 줘'];
		assert.deepEqual(said.map(dispatch.requestedKind), ['codex', 'codex', 'codex', 'codex', 'codex', 'codex', 'claude', undefined, undefined, undefined, undefined]);

		const claude = candidate('a', '쉬는 클로드', { state: 'idle', kind: 'claude' });
		const codex = candidate('b', '쉬는 코덱스', { state: 'idle', kind: 'codex', lastActivityAt: 2_000 });
		const pick = (text, list) => (plan => [plan.route, plan.sessionId, plan.kind])(dispatch.planDispatch(text, list));
		assert.deepEqual(pick('문서 번역해 줘', [claude, codex]), ['idle', 'a', 'claude']);
		assert.deepEqual(pick('코덱스로 문서 번역해 줘', [claude, codex]), ['idle', 'b', 'codex']);
		assert.deepEqual(pick('코덱스로 문서 번역해 줘', [claude]), ['new', undefined, 'codex']);
		assert.deepEqual(pick('문서 번역해 줘', []), ['new', undefined, 'claude']);
		// 세션 이름을 콕 집으면 AI 를 말해도 그 세션이 받는다.
		assert.deepEqual(pick('쉬는 클로드 세션은 코덱스로 해 줘', [claude, codex]), ['continue', 'a', 'claude']);
		const made = dispatch.planDispatch('코덱스한테 시켜서 결제 문서 정리해 줘', []);
		assert.deepEqual([made.sessionName, made.reason], ['결제 문서 정리', '남는 Codex 세션이 없어 Codex로 새로 만듦']);
	});

	test('모델 뒤 깊이 말과 맡길 AI 뒤에 늘어놓은 설정을 읽고, 설정처럼 적었는데 못 읽은 말을 알린다', () => {
		const claude = {
			models: ['fable', 'opus', 'sonnet', 'haiku'].map(id => ({ id, label: id[0].toUpperCase() + id.slice(1) })),
			efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id })),
			permissionModes: [{ id: 'manual', label: '실행 전 확인' }, { id: 'bypassPermissions', label: '권한 확인 생략' }],
		};
		const codex = { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }], efforts: ['low', 'medium', 'high', 'xhigh'].map(id => ({ id })), permissionModes: [] };
		const read = (text, choices = claude) => dispatch.requestedSettings(text, choices);
		const opusHigh = { model: 'opus', effort: 'high' };
		assert.deepStrictEqual({
			pair: read('모바일 바탕색이 왜 바뀌는지 오퍼스 높음 으로 알아봐'),
			pairEnglish: read('로그 원인 opus high, 찾아줘'),
			afterKindComma: read('바탕이 왜 바뀌지? 클로드로 오퍼스, 생각 높음으로 알아봐'),
			afterKindSpace: read('클로드로 오퍼스 생각 높음으로 알아봐'),
			afterKindEffort: read('클로드로 높음으로 알아봐'),
			afterKindModelOnly: read('클로드로 오퍼스, 알아봐'),
			listStart: read('오퍼스, 생각 높음으로 문서 정리해'),
			codexEffort: read('코덱스로 높음으로 점검해', codex),
		}, {
			pair: opusHigh, pairEnglish: opusHigh, afterKindComma: opusHigh, afterKindSpace: opusHigh,
			afterKindEffort: { effort: 'high' }, afterKindModelOnly: { model: 'opus' }, listStart: opusHigh, codexEffort: { effort: 'high' },
		});
		assert.deepStrictEqual({
			period: read('클로드로 오퍼스 높음. 바탕색 원인 알아봐'),
			periodListStart: read('오퍼스 높음. 바탕색 원인 알아봐'),
			pairThenWork: read('클로드로 오퍼스 높음, 로그 원인 찾아'),
			levelThenModel: read('클로드로 높음, 오퍼스로 알아봐'),
			afterModelAnyEffort: read('클로드로 오퍼스, 중간으로 정리해'),
			afterKindLevel: read('클로드에게 아주 높음으로 알아봐'),
		}, {
			period: opusHigh, periodListStart: opusHigh, pairThenWork: opusHigh, levelThenModel: opusHigh,
			afterModelAnyEffort: { model: 'opus', effort: 'medium' }, afterKindLevel: { effort: 'xhigh' },
		});
		// 늘어놓은 모델 이름·깊이 말이 일의 내용이면 읽지 않는다
		const content = [
			'opus, sonnet 비교해줘', 'opus, sonnet, haiku 모델 지원 추가해줘', 'opus 높은 품질로 써줘', '클로드로 깊게 알아봐', '중간으로 옮겨줘', '최대로 키워줘', '우선순위를 높음으로 바꿔줘', '오퍼스 높음으로 바꾸면 멈춰',
			// 맡길 AI 뒤라도 모델 이름을 늘어놓은 목록이면 고른 것이 아니다
			'클로드로 opus, sonnet 비교해줘', '클로드로 오퍼스, 소네트, 하이쿠 중에 뭐가 나아?',
			// 맡길 AI 뒤에 홀로 쓴 부사·보통 낱말은 깊이가 아니다
			'클로드에게 최고로 멋진 로고 만들어줘', '클로드로 최대로 빨리 끝내줘', '클로드로 중간으로 옮겨줘', '클로드로 보통으로 정리해',
			// 모델+깊이 말 뒤에 또 모델이 이어지면 일의 내용인 목록이다
			'모바일에서 새 세션 만들 때 opus high, sonnet medium 고를 수 있게 해줘', '영어 haiku 많이, sonnet 조금 섞어서 시를 써줘', '요금표에 opus 최고, haiku 최저 가격 적어줘',
			// 늘어놓는 자리(지시 맨 앞, 맡길 AI 뒤)에서도 모델+깊이 목록은 고른 것이 아니다
			'opus high, sonnet medium 비교해줘', '클로드로 opus high, sonnet medium 비교해줘', '오퍼스 높음, 소네트 낮음 차이 알려줘',
			'클로드로 오퍼스 높음, 소네트 낮음 비교', '클로드로 opus 4.5 high, sonnet 4.5 medium 비교', '클로드로 opus 4.5, sonnet 4.5 비교해줘',
			// 문장 가운데의 마침표 끝 모델+깊이 말은 일의 내용이다
			'모델별 기본값은 opus high. 도우미는 sonnet medium.', '가격표: opus high. 그 다음 줄 정리',
			// 홀로 쓴 보통 영어 낱말은 깊이가 아니다
			'클로드로 minimal로 디자인해줘',
		];
		assert.deepStrictEqual(content.map(text => [text, read(text)]), content.map(text => [text, {}]));
		// 목록 뒤 이름표 붙은 설정만 읽고, 별칭 글에는 목록이 남는다
		const listThenEffort = 'opus, sonnet, 생각 높음으로 비교해';
		assert.deepStrictEqual(read(listThenEffort), { effort: 'high' });
		assert.match(dispatch.withoutSettingRequests(listThenEffort), /^opus, sonnet,? 비교해$/);
		assert.match(dispatch.withoutSettingRequests('모바일에서 새 세션 만들 때 opus high, sonnet medium 고를 수 있게 해줘'), /opus high, sonnet medium/);
		assert.match(dispatch.withoutSettingRequests('opus high, sonnet medium 비교해줘'), /^opus high, sonnet medium 비교해줘$/);
		assert.deepStrictEqual(read('opus 4.5, sonnet 4.5, 생각 높음으로 비교'), { effort: 'high' });
		assert.match(dispatch.withoutSettingRequests('opus 4.5, sonnet 4.5, 생각 높음으로 비교'), /^opus 4\.5, sonnet 4\.5,? 비교$/);
		assert.deepStrictEqual([
			'앙상블 모바일 처음 켜질 때 화면바탕이 하얀색에서 조금 뒤 베이지로 바뀌는데 왜 그러지? 클로드로 오퍼그 높음 으로 알아봐',
			'클로드로 오퍼그로 해줘', 'opsu로 문서 정리해', '클로드로 sonet로 해줘', '클로드로 오퍼스 높음으로 알아봐', '오피스 문서 정리해줘', '클로드로 깊게 알아봐', '높은 산을 그려줘',
			// 맞게 쓴 모델 이름에 조사가 붙은 것은 잘못 쓴 것이 아니다
			'클로드로 오퍼스가 왜 느린지 알아봐', '클로드로 opus와 sonnet 비교해줘', '클로드로 하이쿠를 써줘', '클로드로 opus를 쓰는 곳 찾아줘', '클로드로 오퍼스는 빼고 정리해',
			// 읽지 않는 부사·보통 낱말은 못 읽은 설정으로 알리지도 않는다
			'클로드로 최대로 빨리 끝내줘', '클로드로 중간으로 옮겨줘',
		].map(text => dispatch.unreadSettings(text, claude)), ['오퍼그 높음 으로', '오퍼그로', 'opsu로', 'sonet로', ...Array(11).fill(undefined)]);
		assert.equal(dispatch.requestedKind('왜 바뀌는지 오퍼스 높음으로 알아봐'), 'claude');
		// 별칭: 설정을 먼저 지우고 맡길 AI 말을 지운다 (맡길 AI 뒤에서만 읽는 설정도 빠진다)
		const alias = text => dispatch.aliasFromText(dispatch.withoutKindRequest(dispatch.withoutSettingRequests(text)));
		assert.deepStrictEqual(
			['클로드로 오퍼스, 생각 높음으로 바탕색 원인 알아봐', '클로드로 높음으로 알아봐', '클로드로 오퍼스, 로그 보고 원인 찾아'].map(alias),
			['바탕색 원인 알아봐', '알아봐', '로그 보고 원인 찾기'],
		);
	});

	test('지시에 적은 모델·생각 깊이·권한을 읽고, 그 AI 가 받지 않는 값은 버린다', () => {
		const claude = {
			models: [{ id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }],
			efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id })),
			permissionModes: [{ id: 'manual', label: '실행 전 확인' }, { id: 'acceptEdits', label: '편집 자동 허용' }, { id: 'plan', label: '계획' }, { id: 'auto', label: '자동' }, { id: 'bypassPermissions', label: '권한 확인 생략' }],
		};
		const codex = {
			models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }, { id: 'gpt-6.3', label: 'GPT-6.3 · CLI 업데이트 필요', disabled: true }],
			efforts: ['low', 'medium', 'high', 'xhigh'].map(id => ({ id })),
			permissionModes: [{ id: 'ask', label: '실행 전 확인' }, { id: 'read-only', label: '읽기 전용' }, { id: 'workspace-write', label: '작업 폴더 편집' }, { id: 'full-access', label: '전체 접근' }, { id: 'auto-review', label: '자동 검토' }],
		};
		const read = (text, choices = claude) => dispatch.requestedSettings(text, choices);
		assert.deepStrictEqual({
			keyed: read('모델 opus, 생각 high, 권한 전체로 로그인 버그 고쳐줘'),
			korean: read('오퍼스로 노력은 최대, 편집 권한으로 문서 정리해'),
			colon: read('model: sonnet / effort: xhigh / 권한: 계획 으로 설계만 해줘'),
			effortWord: read('생각 깊이 아주 높게, 권한 확인 생략으로 해'),
			label: read('권한 편집 자동 허용으로 고쳐 줘'),
			plain: read('높은 품질로 권한 문제를 고쳐줘. 모델링 파일은 그대로'),
			codex: read('gpt-6.2-sol 로 생각 max, 권한 자동 검토로 점검해', codex),
			codexWrong: read('모델 opus 로 권한 전체 접근, 노력 높게', codex),
			codexLocked: read('모델 gpt-6.3 으로 해줘', codex),
		}, {
			keyed: { model: 'opus', effort: 'high', permissionMode: 'bypassPermissions' },
			korean: { model: 'opus', effort: 'max', permissionMode: 'acceptEdits' },
			colon: { model: 'sonnet', effort: 'xhigh', permissionMode: 'plan' },
			effortWord: { effort: 'xhigh', permissionMode: 'bypassPermissions' },
			label: { permissionMode: 'acceptEdits' },
			// 설정 이름과 붙지 않은 낱말("높은", "권한 문제", "모델링")은 설정으로 보지 않는다
			plain: {},
			// Codex 에 없는 max 는 Codex 의 가장 높은 깊이로
			codex: { model: 'gpt-6.2-sol', effort: 'xhigh', permissionMode: 'auto-review' },
			codexWrong: { effort: 'high', permissionMode: 'full-access' },
			codexLocked: {},
		});
		assert.deepStrictEqual({
			kind: ['opus로 문서 정리해', '오퍼스 4.5 로 맡겨', '오퍼스 모델 비교 조사해'].map(dispatch.requestedKind),
			alias: dispatch.aliasFromText(dispatch.withoutSettingRequests(dispatch.withoutKindRequest('opus로 생각 high, 권한 전체로 결제 문서 정리해줘'))),
			names: ['claude-opus-5-5', 'claude-sonnet-4-5-20250929', 'claude-fable-5-2[1m]', 'claude-haiku-4', 'gpt-6.2-sol', undefined].map(dispatch.modelDisplayName),
		}, {
			kind: ['claude', 'claude', undefined],
			alias: '결제 문서 정리',
			names: ['Opus 5.5', 'Sonnet 4.5', 'Fable 5.2 · 1M', 'Haiku 4', 'gpt-6.2-sol', undefined],
		});

		// 권한·모델·생각 같은 말이 일의 내용이면 설정으로 읽지 않는다 (잘못 읽으면 있던 세션의 권한이 오르거나 plan·haiku 로 남는다).
		const content = [
			'파일 읽기 권한 오류 고쳐줘', '모든 권한 검사 로직 고쳐줘', '전체 권한 목록 화면 만들어줘', '관리자는 권한 전체를 갖게 해줘',
			'권한 확인 로직 고쳐줘', '권한 자동 부여 기능 만들어줘', 'haiku 모델 지원 추가해줘', 'opus 모델 표시가 안 돼',
			'모델 sonnet 이름이 잘려 보여', '이 문장을 하이쿠로 바꿔줘', '생각 많이 하지 말고 빨리 고쳐', '편집 권한 버그 고쳐줘',
			// 설정이 바뀌는 것을 설명하는 문장 (설정 화면의 버그 제보)
			'세션 권한을 전체로 바꾸는 단추가 안 먹어', '권한 전체로 바꾸는 기능 추가해줘', '관리창에서 권한을 자동으로 바꾸면 오류가 나',
			'모델을 opus로 바꿔도 표시가 그대로야', '생각 깊이를 high로 바꾸면 멈춰', '이 글을 하이쿠로 만들어줘', '하이쿠로 시 한 편 써줘', '권한 전체로 둔 세션만 보여줘', '생각 high로 돌리는 세션 찾아줘',
		];
		assert.deepStrictEqual(content.map(text => [text, read(text), dispatch.requestedKind(text), dispatch.withoutSettingRequests(text) === text]),
			content.map(text => [text, {}, undefined, true]));
		// 요청하는 꼴은 그대로 읽는다
		assert.deepStrictEqual([
			read('권한 전체로 해서 빌드 고쳐줘'), read('모델을 opus로 바꿔서 다시 해줘'), read('하이쿠 4.5 로 맡겨'), read('모델 하이쿠로 요약해줘'),
			dispatch.withoutSettingRequests('결제 문서 정리해줘. 모델 opus, 권한 전체로'),
		], [
			{ permissionMode: 'bypassPermissions' }, { model: 'opus' }, { model: 'haiku' }, { model: 'haiku' },
			'결제 문서 정리해줘.',
		]);
	});

	test('도우미 요청을 읽고, 오래 쉰 세션만 정리 대상으로 본다', () => {
		assert.deepEqual(dispatch.parseHelperRequest({ tasks: [{ title: ' 화면  A ', instruction: 'A 만들기' }, { title: '', instruction: 'x' }, { title: 'B', instruction: '' }], reason: '더 빨리' }),
			{ tasks: [{ title: '화면 A', instruction: 'A 만들기' }], reason: '더 빨리' });
		assert.equal(dispatch.parseHelperRequest({ tasks: [] }), undefined);
		assert.deepEqual(['mcp__session-chat__request_helpers', 'session-chat.request_helpers', 'request_helpers_x'].map(dispatch.isHelperRequestTool), [true, true, false]);
		const old = { lastActivityAt: 0 };
		const hour = 60 * 60 * 1000;
		assert.deepEqual([
			candidate('a', 'x', old), candidate('b', 'x', { ...old, keepAwake: true }), candidate('c', 'x', { ...old, state: 'busy' }),
			candidate('d', 'x', { ...old, pendingQuestions: 1 }), candidate('e', 'x', { ...old, hidden: true }), candidate('f', 'x', { lastActivityAt: 2 * hour }),
		].map(item => dispatch.isStale(item, 2.5 * hour, hour)), [true, false, false, false, false, false]);
		assert.equal(dispatch.isStale(candidate('a', 'x', old), 2.5 * hour, 0), false, '0 이면 정리하지 않는다');
	});

	test('도우미: 고른 모델·생각 깊이는 맡긴 세션 이하로만, 쉬는 세션은 같은 AI·같은 폴더에서 고른다', () => {
		assert.deepEqual(dispatch.parseHelperRequest({ tasks: [{ title: 'A', instruction: 'a', model: ' Haiku ', effort: 'LOW' }] }).tasks,
			[{ title: 'A', instruction: 'a', model: 'Haiku', effort: 'low' }]);
		const models = ['fable', 'opus', 'sonnet', 'haiku'];
		const efforts = ['max', 'xhigh', 'high', 'medium', 'low'];
		assert.deepEqual([
			dispatch.allowedHelperChoice('haiku', 'sonnet', models),
			dispatch.allowedHelperChoice('sonnet', 'sonnet', models),
			dispatch.allowedHelperChoice('opus', 'sonnet', models),
			dispatch.allowedHelperChoice('gpt-9', 'sonnet', models),
			dispatch.allowedHelperChoice(undefined, 'sonnet', models),
			// 맡긴 세션의 값을 모르면 가정한 값까지만 내린다. 가정도 없으면 쓰지 않는다.
			dispatch.allowedHelperChoice('sonnet', undefined, models, 'haiku'),
			dispatch.allowedHelperChoice('haiku', undefined, models, 'haiku'),
			dispatch.allowedHelperChoice('low', undefined, efforts),
			dispatch.allowedHelperChoice('medium', undefined, efforts, 'medium'),
			dispatch.allowedHelperChoice('high', 'medium', efforts),
		], ['haiku', 'sonnet', undefined, undefined, undefined, undefined, 'haiku', undefined, 'medium', undefined]);
		assert.deepEqual(['claude-opus-5-5', 'Sonnet', 'claude-haiku-5-5[1m]', 'gpt-5', undefined].map(dispatch.claudeModelFamily), ['opus', 'sonnet', 'haiku', undefined, undefined]);

		const me = { id: 'me', kind: 'claude', cwd: 'C:\\work\\app' };
		const helper = (id, extra = {}) => ({ id, kind: 'claude', cwd: 'C:/work/app/', state: 'idle', pendingQuestions: 0, hidden: false, taskDone: false, lastActivityAt: 1_000, ...extra });
		const list = [
			helper('me'), helper('busy', { state: 'busy' }), helper('codex', { kind: 'codex' }), helper('other', { cwd: 'C:/work/web' }),
			helper('asking', { pendingQuestions: 1 }), helper('hidden', { hidden: true }), helper('limited', { limited: true }), helper('broken', { state: 'error' }),
			helper('task', { issueKey: 'AI-3' }), helper('helping', { helperOf: 'x' }),
			helper('old', { lastActivityAt: 10 }), helper('awake', { state: 'awake', contextTokens: 9_000 }), helper('done', { issueKey: 'AI-1', taskDone: true, contextTokens: 5 }),
			helper('mine', { helperOf: 'me', helperDone: true, lastActivityAt: 5_000 }), helper('freed', { helperOf: 'x', helperDone: true, contextTokens: 100 }),
		];
		assert.deepEqual(dispatch.pickIdleHelpers(list, me, 10), ['mine', 'awake', 'old', 'done', 'freed']);
		assert.deepEqual(dispatch.pickIdleHelpers(list, me, 2), ['mine', 'awake']);
		assert.deepEqual(dispatch.pickIdleHelpers(list, { ...me, kind: 'codex' }, 4), ['codex']);
	});

	test('도우미 수는 지금 자원 상태가 정한다: 모든 에이전트가 함께 쓸 수 있는 자원의 90% 까지', () => {
		const pc = (cpu, memory, cores = 8, gb = 16, agents = {}) => ({ cpu, memory, cores, totalMemory: gb * 1024 ** 3, ...agents });
		assert.deepEqual([
			// 떠 있는 에이전트가 없으면 하나에 0.5코어·600MB 로 본다. 다른 프로그램이 쓰고 남은 것의 90% 가 에이전트 몫이다.
			pc(0.1, 0.3),            // CPU: 0.9 × 0.9 × 8코어 / 0.5 = 12.96, 메모리: 17.2 → 12
			pc(0.6, 0.3),            // CPU: 0.9 × 0.4 × 8 / 0.5 = 5.76 → 5
			pc(0.1, 0.85),           // 메모리: 0.9 × 0.15 × 16GB / 0.6GB = 3.7 → 3
			pc(0.95, 0.2),           // 다른 프로그램이 거의 다 씀
			pc(0.2, 0.2, 32, 64),    // 넉넉한 PC
			// 떠 있는 에이전트 4개가 PC 의 30% 를 쓴다: 하나에 0.6코어·1.2GB 로 본다.
			pc(0.5, 0.6, 8, 16, { agentCpu: 0.3, agentMemory: 0.3, agents: 4 }),  // CPU: (0.9 × 0.8 − 0.3) × 8 / 0.6 = 5.6, 메모리: (0.9 × 0.7 − 0.3) × 16 / 1.2 = 4.4 → 4
			// 쉬고 있는 에이전트들은 거의 쓰지 않지만 하나에 적어도 0.25코어·300MB 로 본다.
			pc(0.21, 0.35, 8, 16, { agentCpu: 0.01, agentMemory: 0.05, agents: 4 }), // CPU: 0.71 × 8 / 0.25 = 22.7, 메모리: 0.58 × 16GB / 300MB = 31.7 → 22
			// 에이전트들이 이미 몫을 다 씀
			pc(0.95, 0.5, 8, 16, { agentCpu: 0.9, agentMemory: 0.2, agents: 6 }),
		].map(sample => budget.agentRoom(sample)), [12, 5, 3, 0, 46, 4, 22, 0]);
		assert.equal(budget.resourceLine(pc(0.354, 0.62)), 'CPU 35% · 메모리 62%');
		assert.equal(budget.resourceLine(pc(0.5, 0.6, 8, 16, { agentCpu: 0.3, agentMemory: 0.3, agents: 4 })), 'CPU 50% · 메모리 60% (에이전트 4개 CPU 30% · 메모리 30%)');
		assert.equal(dispatch.MAX_HELPERS_PER_REQUEST, 16);
	});

	test('질문 선택지의 그림: 공백이 든 경로는 꺾쇠로 감싼다', () => {
		const question = parseAgentQuestion('질문: 어느 시안으로 갈까요?\n1. 시안 A ![A](<C:/My Work/a.png>)\n2. 시안 B ![B](C:/work/b.png "B 시안")\n3. 둘 다 아님');
		assert.deepEqual(question.options.map(option => [option.label, option.image]), [['시안 A', 'C:/My Work/a.png'], ['시안 B', 'C:/work/b.png'], ['둘 다 아님', undefined]]);
	});
});

describe('세션 허브: 알아서 맡기기와 작업 별칭', () => {
	let hub;
	let folder;

	before(async () => {
		hub = await openHub();
		folder = join(hub.dir, 'work');
		await mkdir(folder, { recursive: true });
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessions = async () => (await hub.core.getSnapshot()).sessions;
	const find = async id => (await sessions()).find(session => session.id === id);

	test('남는 세션이 없으면 새 세션을 만들어 맡기고, 이름은 맡은 일로 짓는다', async () => {
		// 가장 최근에 쓴 폴더가 새 세션의 작업 폴더가 된다.
		let seed = await hub.core.createSession({ kind: 'claude', cwd: folder });
		await hub.core.sendMessage(seed.id, '시작', []);
		assert.equal((await hub.core.planDispatch('로그인 화면 버그 고쳐줘')).route, 'new', '일하는 세션밖에 없으면 새 세션');
		await hub.agentFor(seed.id).reply('준비됐습니다.');
		await untilSettled(hub.core, seed.id);
		assert.equal((await hub.core.planDispatch('로그인 화면 버그 고쳐줘')).route, 'new', '방금 일한 세션은 보호한다');
		seed = await hub.core.createSession({ kind: 'claude', cwd: folder });
		await hub.core.wake(seed.id);
		const plan = await hub.core.planDispatch('로그인 화면 버그 고쳐줘');
		assert.deepEqual([plan.route, plan.sessionId, plan.reason], ['idle', seed.id, '지시를 기다리던 세션']);

		// 새 세션에 쓸 설정은 이미 있는 세션이 받으면 쓰지 않는다.
		const first = await hub.core.dispatch('로그인 화면 버그 고쳐줘', undefined, { model: 'haiku', permissionMode: 'plan' });
		assert.deepEqual([first.route, first.sessionId, first.sessionName], ['idle', seed.id, '로그인 화면 버그 수정']);
		const renamed = await find(seed.id);
		assert.deepEqual([renamed.name, renamed.baseName !== undefined, renamed.state], ['로그인 화면 버그 수정', true, 'busy']);
		assert.deepEqual([renamed.model, renamed.permissionMode], [seed.model, seed.permissionMode]);
		assert.equal(hub.agentFor(seed.id).sent.at(-1).text, '로그인 화면 버그 고쳐줘');

		// 첫 세션이 일하는 동안 다른 일은 새 세션이 받는다.
		const preview = await hub.core.planDispatch('결제 페이지 문서를 정리해 주세요');
		assert.equal(preview.route, 'new');
		assert.match(preview.reason, /폴더 work$/);
		// 관리창에서 고른 모델·생각 깊이·권한으로 새 세션을 만든다.
		const second = await hub.core.dispatch('결제 페이지 문서를 정리해 주세요', undefined, { model: 'haiku', effort: 'high', permissionMode: 'acceptEdits' });
		const created = await find(second.sessionId);
		assert.deepEqual([second.route, created.name, created.origin, created.cwd], ['new', '결제 페이지 문서 정리', 'dispatch', folder]);
		assert.deepEqual([created.model, created.effort, created.permissionMode], ['haiku', 'high', 'acceptEdits']);

		// "코덱스로" 라고 하면 Codex 세션을 만든다. Claude 모델 이름 같은 맞지 않는 설정은 버리고, 맞는 권한은 쓴다.
		const codexPlan = await hub.core.planDispatch('코덱스로 배포 스크립트 점검해 줘');
		assert.deepEqual([codexPlan.route, codexPlan.kind], ['new', 'codex']);
		const byCodex = await hub.core.dispatch('코덱스로 배포 스크립트 점검해 줘', undefined, { model: 'haiku', permissionMode: 'workspace-write' });
		const codexSession = await find(byCodex.sessionId);
		assert.deepEqual([byCodex.route, codexSession.kind, codexSession.name, codexSession.permissionMode], ['new', 'codex', '배포 스크립트 점검', 'workspace-write']);
		assert.notEqual(codexSession.model, 'haiku');
		assert.equal(hub.agentFor(byCodex.sessionId).options.kind, 'codex');

		// 일하는 세션은 낱말만 겹쳐서는 받지 않는다. 이름을 콕 집으면 하던 세션이 차례를 기다려 받는다.
		assert.equal((await hub.core.planDispatch('로그인 버그는 모바일에서도 확인해줘')).route, 'new');
		const third = await hub.core.dispatch('로그인 화면 버그 수정 건은 모바일에서도 확인해줘');
		assert.deepEqual([third.route, third.sessionId], ['continue', seed.id]);

		const reports = (await hub.core.getReports(undefined, true)).filter(report => report.kind === 'instruction').slice(0, 4);
		assert.deepEqual(reports.map(report => [report.route, report.targets]), [
			['continue', ['로그인 화면 버그 수정']],
			['new', ['배포 스크립트 점검']],
			['new', ['결제 페이지 문서 정리']],
			['idle', ['로그인 화면 버그 수정']],
		]);
	});

	test('지시 글에 적은 모델·생각 깊이·권한으로 만들고, 이미 있던 세션이 받으면 그 세션 설정을 바꾼다. Claude 는 실제 모델을 보인다', async () => {
		const own = await openHub();
		try {
			const { core } = own;
			const find = async id => (await core.getSnapshot()).sessions.find(session => session.id === id);
			// 새 세션: 글에 적은 설정이 관리창에서 고른 설정보다 앞선다. 이름에는 설정 말을 넣지 않는다.
			const preview = await core.planDispatch('모델 opus, 생각 high, 권한 전체로 결제 문서 정리해줘');
			const made = await core.dispatch('모델 opus, 생각 high, 권한 전체로 결제 문서 정리해줘', undefined, { model: 'haiku', effort: 'low', permissionMode: 'plan' });
			const created = await find(made.sessionId);
			const fresh = [made.route, created.name, created.model, created.effort, created.permissionMode, made.settingsNote];
			// 에이전트가 알려 준 실제 모델을 보인다. 계열만 고른 세션은 판까지.
			own.agentFor(made.sessionId).emit({ type: 'init', providerSessionId: 'p-1', model: 'claude-opus-5-5' });
			await own.agentFor(made.sessionId).reply('정리했습니다.');
			await untilSettled(core, made.sessionId);
			const inUse = (await find(made.sessionId)).modelInUse;

			// 이미 있던 세션(그 일을 하던 세션)이 받으면 그 세션 설정을 글대로 바꾼다.
			const idle = await core.dispatch('sonnet으로 노력 low, 권한 계획으로 결제 문서 다시 봐줘');
			const changed = await find(idle.sessionId);
			const reused = [idle.route, idle.sessionId === made.sessionId, changed.model, changed.effort, changed.permissionMode, changed.modelInUse, idle.settingsNote];
			await own.agentFor(idle.sessionId).reply('봤습니다.');
			await untilSettled(core, idle.sessionId);

			// 모델을 고르지 않은 Claude 세션: 실제 모델이 그 세션과 새 세션의 "기본" 에 보인다.
			const plain = await core.createSession({ kind: 'claude', cwd: own.dir });
			await core.sendMessage(plain.id, '안녕', []);
			own.agentFor(plain.id).emit({ type: 'init', providerSessionId: 'p-2', model: 'claude-fable-5-2[1m]' });
			await own.agentFor(plain.id).reply('안녕하세요.');
			await untilSettled(core, plain.id);
			const options = await core.getProviderOptions('claude');

			assert.deepStrictEqual({
				preview: preview.reason.includes('모델 Opus · 생각 high · 권한 확인 생략'),
				fresh, inUse, reused,
				plain: [(await find(plain.id)).model, (await find(plain.id)).modelInUse, options.fallbackModel],
			}, {
				preview: true,
				fresh: ['new', '결제 문서 정리', 'opus', 'high', 'bypassPermissions', '모델 Opus · 생각 high · 권한 확인 생략'],
				inUse: 'Opus 5.5',
				// 모델을 바꾸면 알려 준 모델은 다음 시작 때 다시 받는다
				reused: ['continue', true, 'sonnet', 'low', 'plan', undefined, '모델 Sonnet · 생각 low · 권한 계획(으)로 바꿈'],
				plain: [undefined, 'Fable 5.2 · 1M', { id: 'fable', label: 'Fable 5.2 · 1M' }],
			});
		} finally {
			await own.close();
			await removeDir(own.dir);
		}
	});

	test('work_status 의 별칭으로 이름이 바뀌고, 사용자가 지은 이름은 그대로 둔다', async () => {
		const [busy] = (await sessions()).filter(session => session.name === '로그인 화면 버그 수정');
		const agent = hub.agentFor(busy.id);
		agent.emit({ type: 'tool-start', id: 'w1', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '로그인 토큰 만료 처리 고치기', alias: '로그인 토큰 만료 수정' } });
		await until(async () => (await find(busy.id)).name === '로그인 토큰 만료 수정', '별칭으로 이름 바뀜');
		assert.equal((await find(busy.id)).work.task, '로그인 토큰 만료 처리 고치기');

		const named = await hub.core.createSession({ kind: 'claude', name: '내 실험 세션', cwd: folder });
		await hub.core.sendMessage(named.id, '실험 시작', []);
		hub.agentFor(named.id).emit({ type: 'tool-start', id: 'w2', name: WORK_STATUS, title: '작업 알림', rawInput: { task: '캐시 실험', alias: '캐시 실험' } });
		await hub.agentFor(named.id).reply('끝.');
		await untilSettled(hub.core, named.id);
		const kept = await find(named.id);
		assert.deepEqual([kept.name, kept.baseName, kept.work.task], ['내 실험 세션', undefined, '캐시 실험']);
		// 직접 고른 세션에 보내면 이름을 바꾸지 않는다.
		const chosen = await hub.core.dispatch('이번엔 메모리 실험', named.id);
		assert.deepEqual([chosen.route, chosen.sessionName, chosen.reason], ['continue', '내 실험 세션', '직접 고른 세션']);
		assert.equal((await hub.core.getReports(1, true))[0].route, 'chosen');
	});

	test('도우미 세션을 받아 일을 나누고, 도우미의 결과는 맡긴 세션에 돌아간다', async () => {
		const requester = (await sessions()).find(session => session.name === '로그인 토큰 만료 수정');
		const agent = hub.agentFor(requester.id);
		agent.emit({
			type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청',
			rawInput: { tasks: [{ title: '안드로이드 확인', instruction: '안드로이드에서 토큰 만료를 재현하세요.' }, { title: 'iOS 확인', instruction: 'iOS 에서 재현하세요.' }], reason: '더 빨리' },
		});
		await until(async () => (await sessions()).filter(session => session.helperOf === requester.id).length === 2, '도우미 2개 생김');
		const helpers = (await sessions()).filter(session => session.helperOf === requester.id);
		assert.deepEqual(helpers.map(helper => [helper.name, helper.helperTask, helper.origin, helper.cwd, helper.state]).sort(), [
			['iOS 확인', 'iOS 확인', 'helper', requester.cwd, 'busy'],
			['안드로이드 확인', '안드로이드 확인', 'helper', requester.cwd, 'busy'],
		]);
		const android = helpers.find(helper => helper.name === '안드로이드 확인');
		const helperAgent = hub.agentFor(android.id);
		assert.match(helperAgent.sent[0].text, /^\[도우미 작업\] "로그인 토큰 만료 수정" 세션이 일을 나눠 맡겼습니다\.\n맡은 일: 안드로이드 확인\n\n안드로이드에서 토큰 만료를 재현하세요\./);
		assert.match(helperAgent.options.instructions, /도우미/);
		const system = (await hub.core.getReports(undefined, true)).find(report => report.kind === 'system');
		assert.deepEqual([system.sessionId, system.text], [requester.id, '도우미 2개 발급: 안드로이드 확인, iOS 확인 · 더 빨리']);

		// 맡긴 세션의 차례를 끝낸 뒤 도우미가 끝나면, 결과가 맡긴 세션에 새 메시지로 간다.
		await agent.reply('도우미에게 나눠 맡겼습니다.');
		await until(async () => agent.sent.some(item => item.text.startsWith('로그인 화면 버그 수정 건은 모바일에서도')), '기다리던 지시 전달');
		await agent.reply('모바일도 확인했습니다.');
		await untilSettled(hub.core, requester.id);
		await helperAgent.reply('안드로이드 12 에서 재현됨. 원인은 갱신 토큰 저장 누락.');
		await until(() => agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '도우미 결과 전달');
		assert.ok(!(await sessions()).some(session => session.id === android.id));
		const merged = await hub.core.getHistory(requester.id);
		assert.ok(merged.some(entry => entry.type === 'assistant' && entry.text.includes('갱신 토큰 저장 누락')));
		assert.ok(merged.some(entry => entry.type === 'user' && entry.text.includes('안드로이드에서 토큰 만료를 재현하세요.')));
		assert.equal(agent.sent.find(item => item.text.startsWith('[도우미 결과]')).text,
			`[도우미 결과] "안드로이드 확인" (ID ${android.id})\n맡은 일: 안드로이드 확인\n\n안드로이드 12 에서 재현됨. 원인은 갱신 토큰 저장 누락.`);
	});

	test('서두르기는 도우미를 받아 나눠 하라고 알린다', async () => {
		const requester = (await sessions()).find(session => session.name === '로그인 토큰 만료 수정');
		const agent = hub.agentFor(requester.id);
		await agent.reply('결과를 모았습니다.');
		await untilSettled(hub.core, requester.id);
		await hub.core.hurry(requester.id);
		assert.match(agent.sent.at(-1).text, /^더 빨리 진행해 주세요\. .*request_helpers/);
		await agent.reply('나눠서 진행하겠습니다.');
		await untilSettled(hub.core, requester.id);
	});

	test('오래 쉰 세션은 정리하고, 항상 깨어 있게 한 세션은 남긴다', async () => {
		// 도우미가 끝나면 맡긴 세션이 다시 일하므로, 일하는 세션이 없을 때까지 차례를 끝낸다.
		for (let round = 0; round < 6; round++) {
			const busy = (await sessions()).filter(session => session.state === 'busy');
			if (!busy.length) {
				break;
			}
			for (const session of busy) {
				await hub.agentFor(session.id).reply('끝났습니다.');
				await untilSettled(hub.core, session.id);
			}
		}
		const all = await sessions();
		const pinned = all.find(session => session.name === '결제 페이지 문서 정리');
		await hub.core.updateSession(pinned.id, { keepAwake: true });
		await assert.rejects(hub.core.sleep(pinned.id), /항상 깨어 있게 한 세션입니다/);
		assert.equal(hub.agentFor(pinned.id).alive, true, '깨어 두면 프로세스를 띄운다');

		await hub.core.setIdleCleanup(1000);
		assert.equal((await hub.core.getSnapshot()).idleCleanupMs, 60_000, '1분보다 짧게는 정하지 않는다');
		await hub.core.setIdleCleanup(0);
		assert.deepEqual(await hub.core.cleanupIdleSessions(Date.now() + 365 * 24 * 60 * 60 * 1000), [], '끄면 정리하지 않는다');
		await hub.core.setIdleCleanup(60 * 60 * 1000);
		const active = new Set((await hub.core.getTasks()).filter(task => ['doing', 'review'].includes(task.status)).map(task => task.issueKey));
		const keep = session => session.id === pinned.id || active.has(session.issueKey);
		const removed = await hub.core.cleanupIdleSessions(Date.now() + 2 * 60 * 60 * 1000);
		assert.deepEqual(removed.sort(), all.filter(session => !keep(session)).map(session => session.name).sort());
		assert.deepEqual((await sessions()).map(session => session.id).sort(), all.filter(keep).map(session => session.id).sort());
		assert.match((await hub.core.getReports(1, true))[0].text, /^오래 쉰 세션 \d개를 정리했습니다: .*대화 기록은 남겨 두었습니다\.$/);
	});

	test('설정은 다시 켜도 남고, 깨어 두기 세션은 켜자마자 깨운다', async () => {
		await hub.close();
		hub = await openHub(hub.dir);
		const snapshot = await hub.core.getSnapshot();
		assert.equal(snapshot.idleCleanupMs, 60 * 60 * 1000);
		const pinned = snapshot.sessions.find(session => session.keepAwake);
		await until(async () => hub.agentFor(pinned.id) !== undefined && (await hub.core.getSnapshot()).sessions.find(session => session.id === pinned.id).state === 'awake', '깨어 두기 세션을 깨움');
	});
});

describe('세션 허브: 도우미 전용 세션', () => {
	let hub;

	before(async () => {
		hub = await openHub();
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessions = async () => (await hub.core.getSnapshot()).sessions;
	const find = async id => (await sessions()).find(session => session.id === id);

	test('같은 폴더에서 쉬는 세션도 그대로 두고, 권한은 맡긴 세션과 같게, 모델·생각 깊이는 맡긴 세션을 넘지 않게', async () => {
		const app = join(hub.dir, 'app');
		const web = join(hub.dir, 'web');
		await mkdir(app, { recursive: true });
		await mkdir(web, { recursive: true });
		const settle = async (session, text = '끝났습니다.') => {
			await hub.core.sendMessage(session.id, '준비', []);
			await hub.agentFor(session.id).reply(text);
			await untilSettled(hub.core, session.id);
		};
		const resting = await hub.core.createSession({ kind: 'claude', cwd: app, model: 'opus', effort: 'max', permissionMode: 'manual' });
		await settle(resting);
		const elsewhere = await hub.core.createSession({ kind: 'claude', cwd: web });
		await settle(elsewhere);
		const working = await hub.core.createSession({ kind: 'claude', cwd: app });
		await hub.core.sendMessage(working.id, '긴 일', []);
		const requester = await hub.core.createSession({ kind: 'claude', cwd: app, model: 'sonnet', effort: 'high', permissionMode: 'acceptEdits' });
		await hub.core.sendMessage(requester.id, '큰 일', []);
		const agent = hub.agentFor(requester.id);
		const before = hub.agentFor(resting.id);

		agent.emit({
			type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청',
			rawInput: { tasks: [
				{ title: '문서 정리', instruction: '문서를 정리하세요.', model: 'haiku', effort: 'low' },
				{ title: '시험 작성', instruction: '시험을 쓰세요.', model: 'opus', effort: 'max' },
			] },
		});
		await until(async () => (await sessions()).filter(session => session.helperOf === requester.id).length === 2, '도우미 2개');
		assert.equal((await find(resting.id)).helperOf, undefined);
		assert.equal(hub.agentFor(resting.id), before);
		const dedicated = (await sessions()).find(session => session.helperOf === requester.id && session.name === '문서 정리');
		assert.notEqual(dedicated.id, resting.id);
		assert.deepEqual([dedicated.model, dedicated.effort, dedicated.permissionMode], ['haiku', 'low', 'acceptEdits']);
		await until(() => hub.agentFor(dedicated.id)?.sent.length, '전용 도우미 시작');
		assert.match(hub.agentFor(dedicated.id).options.instructions, /세션의 도우미입니다/);
		await assert.rejects(hub.core.dispatch('다른 일', dedicated.id), /도우미/);
		assert.equal((await hub.core.broadcast([dedicated.id], '다른 일')).failed.length, 1);
		assert.ok(!hub.core.dispatchCandidates().some(candidate => candidate.id === dedicated.id));
		const made = (await sessions()).find(session => session.helperOf === requester.id && session.id !== dedicated.id);
		assert.ok(![elsewhere.id, working.id].includes(made.id), '다른 폴더의 세션과 일하는 세션은 쓰지 않는다');
		assert.deepEqual([made.name, made.cwd, made.model, made.effort, made.permissionMode], ['시험 작성', app, 'sonnet', 'high', 'acceptEdits'], '더 높게 고른 것은 맡긴 세션과 같게');
		assert.equal((await find(elsewhere.id)).helperOf, undefined);
		const system = (await hub.core.getReports(undefined, true)).find(report => report.kind === 'system');
		assert.equal(system.text, '도우미 2개 발급: 문서 정리, 시험 작성');
	});
});

describe('세션 허브: PC 자원 안에서 도우미 띄우기', () => {
	let hub;
	let pc = { cpu: 0.95, memory: 0.4, cores: 4, totalMemory: 8 * 1024 ** 3 };
	/** 자원을 잴 때 받은 에이전트 프로세스 번호들. */
	const measured = [];

	before(async () => {
		hub = await openHub(undefined, { resources: async pids => { measured.push([...pids]); return pc; } });
	});

	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	const sessions = async () => (await hub.core.getSnapshot()).sessions;

	test('자원이 모자라면 줄 세우고, 자원이 나는 대로 먼저 줄 선 것부터 띄운다', async () => {
		const app = join(hub.dir, 'app');
		await mkdir(app, { recursive: true });
		// 같은 폴더에 깨어 있는 세션이 있어도 새 도우미 자리를 기다린다.
		const resting = await hub.core.createSession({ kind: 'claude', cwd: app });
		await hub.core.sendMessage(resting.id, '준비', []);
		await hub.agentFor(resting.id).reply('끝.');
		await untilSettled(hub.core, resting.id);
		const requester = await hub.core.createSession({ kind: 'claude', cwd: app, model: 'opus' });
		await hub.core.sendMessage(requester.id, '큰 일', []);
		hub.agentFor(requester.id).emit({
			type: 'tool-start', id: 'h1', name: REQUEST_HELPERS, title: '도우미 요청',
			rawInput: { tasks: ['화면', '엔진', '문서'].map(title => ({ title, instruction: `${title} 쪽을 맡으세요.` })) },
		});
		const helperNames = async () => (await sessions()).filter(session => session.helperOf === requester.id).map(session => session.name).sort();
		await until(async () => (await hub.core.getReports(undefined, true)).some(report => report.kind === 'system'), '대기 보고');
		assert.deepEqual(measured[0].sort(), [hub.agents.find(agent => agent.options.sessionId === resting.id).pid, hub.agentFor(requester.id).pid].sort());
		assert.deepEqual(await helperNames(), []);
		assert.equal((await sessions()).find(session => session.id === resting.id).helperOf, undefined);
		assert.equal((await hub.core.getReports(undefined, true)).find(report => report.kind === 'system').text, '3개는 자원을 기다림: 화면, 엔진, 문서');
		assert.equal(await hub.core.pumpHelperQueue(), 0);
		pc = { ...pc, cpu: 0.8 };
		assert.equal(await hub.core.pumpHelperQueue(), 1);
		assert.deepEqual(await helperNames(), ['화면']);
		pc = { ...pc, cpu: 0.6 };
		assert.equal(await hub.core.pumpHelperQueue(), 1);
		assert.deepEqual(await helperNames(), ['엔진', '화면']);
		pc = { ...pc, cpu: 0.1 };
		assert.equal(await hub.core.pumpHelperQueue(), 1);
		assert.deepEqual(await helperNames(), ['문서', '엔진', '화면']);
		assert.equal(await hub.core.pumpHelperQueue(), 0, '줄이 비었다');
		const docs = (await sessions()).find(session => session.helperOf === requester.id && session.name === '문서');
		assert.deepEqual([docs.model, docs.state], ['opus', 'busy']);
		assert.match(hub.agentFor(docs.id).sent[0].text, /^\[도우미 작업\] .*\n맡은 일: 문서\n\n문서 쪽을 맡으세요\./);
	});
});

describe('그림 질문과 휴대폰의 알아서 맡기기', () => {
	let hub;
	let mobile;
	let port;
	let token;
	let cwd;

	before(async () => {
		hub = await openHub(undefined, { quickAnswer: async () => '길을 그리는 중입니다.' });
		cwd = join(hub.dir, 'work');
		await mkdir(join(cwd, 'shots'), { recursive: true });
		for (const name of ['시안-1.png', '시안-2.png']) {
			await writeFile(join(cwd, 'shots', name), PNG);
		}
		mobile = new MobileConnectCore({
			dataDir: join(hub.dir, 'mobile'),
			webRoot: join(repoRoot, 'resources', 'ensemble-mobile'),
			attachmentsDir: join(hub.dir, 'sessionHub', 'attachments'),
			hub: hub.core,
			computerName: 'TEST-PC',
			version: '9.9.9',
			treatLoopbackAsRelayed: false,
			log: () => { },
		});
		await mobile.setPort(await freePort());
		await mobile.setEnabled(true);
		await until(async () => (await mobile.getStatus()).running, '모바일 서버가 열림', 8000);
		port = (await mobile.getStatus()).port;
		const pairing = await mobile.beginPairing();
		token = (await post(port, '/remote/pair', { code: pairing.pairing.code, device: '시험 휴대폰' })).json.token;
	});

	after(async () => {
		mobile.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const api = (url, data) => post(port, '/remote/api', { url, data }, token);

	test('선택지 그림은 PC 경로로 풀어 두고, 휴대폰에는 받을 주소만 준다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', name: '시안 세션', cwd });
		await hub.core.sendMessage(session.id, '시안 두 개 만들고 골라 달라고 해', []);
		await hub.agentFor(session.id).reply([
			'시안을 만들었습니다.',
			'',
			'질문: 어느 시안으로 갈까요?',
			'1. 카드형 ![카드형](shots/시안-1.png)',
			`2. 목록형 ![목록형](${join(cwd, 'shots', '시안-2.png').replace(/\\/g, '/')})`,
			'3. 없는 그림 ![없음](shots/없음.png)',
			'4. 다시 만들기',
		].join('\n'));
		await untilSettled(hub.core, session.id);
		const question = (await hub.core.getHistory(session.id)).find(entry => entry.type === 'question');
		assert.deepEqual(question.options.map(option => [option.label, option.image]), [
			['카드형', join(cwd, 'shots', '시안-1.png')],
			['목록형', join(cwd, 'shots', '시안-2.png')],
			['없는 그림', 'shots/없음.png'],
			['다시 만들기', undefined],
		]);

		const overview = (await api('/api/overview')).json;
		const shown = overview.questions.find(item => item.entry.id === question.id).entry;
		const base = `/remote/question-image?session=${session.id}&q=${question.id}&v=2&i=`;
		assert.deepEqual(shown.options.map(option => [option.label, option.imageUrl]), [['카드형', `${base}0`], ['목록형', `${base}1`], ['없는 그림', undefined], ['다시 만들기', undefined]]);
		assert.equal(JSON.stringify(shown).includes('shots'), false, 'PC 경로를 보내지 않는다');
		const history = (await api('/api/history', { sessionId: session.id })).json;
		const entry = history.entries.find(item => item.id === question.id);
		assert.deepEqual(entry.options.map(option => option.imageUrl), shown.options.map(option => option.imageUrl));
		assert.equal(JSON.stringify(entry).includes('shots'), false);
		const said = history.entries.filter(item => item.type === 'assistant').at(-1);
		assert.match(said.text, /1\. 카드형 \[이미지: 카드형\]\n2\. 목록형 \[이미지: 목록형\]/);
		assert.equal(said.text.includes('shots'), false, '에이전트 글의 이미지 경로도 보내지 않는다');

		const image = await get(port, `${base}1`, { Authorization: `Bearer ${token}` });
		assert.deepEqual([image.status, image.headers['content-type'], image.raw.equals(PNG)], [200, 'image/png', true]);
		assert.equal((await get(port, `${base}1`)).status, 401, '연결한 기기만 받는다');
		assert.equal((await get(port, `${base}2`, { Authorization: `Bearer ${token}` })).status, 404);
		assert.equal((await get(port, `${base}9`, { Authorization: `Bearer ${token}` })).status, 404);
		assert.equal((await get(port, `/remote/question-image?session=..&q=${question.id}&i=0`, { Authorization: `Bearer ${token}` })).status, 404);

		assert.equal((await api('/api/answer', { sessionId: session.id, questionId: question.id, answer: '2' })).status, 200);
		assert.equal(hub.agentFor(session.id).sent.at(-1).text, '2. 목록형');
		await hub.agentFor(session.id).reply('목록형으로 진행합니다.');
		await untilSettled(hub.core, session.id);
	});

	test('휴대폰도 한 카드의 여러 질문과 그림을 모두 받고, 질문마다 고른 답을 한 번에 보낸다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', name: '마당 세션', cwd });
		await hub.core.sendMessage(session.id, '상자와 나무를 정해 줘', []);
		const agent = hub.agentFor(session.id);
		await agent.reply([
			'마당 그림입니다. ![마당](shots/시안-2.png)', '',
			'질문: 상자는?', '1. ![둥근 상자](shots/시안-1.png) ![둥근 상자 옆](shots/시안-2.png)', '2. 네모 상자',
			'질문(여러 개): 나무는?', '1. 소나무', '2. 참나무',
		].join('\n'));
		await untilSettled(hub.core, session.id);
		const { questions } = (await api('/api/overview')).json;
		const { entry } = questions.find(item => item.sessionId === session.id);
		assert.deepEqual(entry.items.map(item => [item.title, !!item.multiple, item.options.map(option => [option.label, option.images?.length ?? 0])]), [
			['상자는?', false, [['둥근 상자', 2], ['네모 상자', 0]]], ['나무는?', true, [['소나무', 0], ['참나무', 0]]],
		]);
		assert.deepEqual([entry.context, entry.images[0].name], ['마당 그림입니다. [이미지: 마당]', '마당']);
		assert.equal(JSON.stringify(entry).includes('shots'), false, 'PC 경로를 보내지 않는다');
		const urls = [...entry.items[0].options[0].images, ...entry.images].map(image => image.imageUrl);
		for (const url of urls) {
			assert.equal((await get(port, url, { Authorization: `Bearer ${token}` })).status, 200, url);
		}

		const answer = picks => api('/api/answer', { sessionId: session.id, questionId: entry.id, picks });
		const partial = await answer([{ id: '1', values: ['1'] }]);
		assert.equal(partial.status, 400);
		assert.match(partial.json.error, /1개에 아직 답하지 않았습니다/);
		assert.equal((await answer([{ id: '1', values: ['1'] }, { id: '2', values: ['1', '2', 7], attachments: [{ name: '나무.png', mimeType: 'image/png', data: PNG.toString('base64') }] }])).status, 200);
		assert.match(agent.sent.at(-1).text, /^\[질문 답변\]\n- 상자는\? → 1\. 둥근 상자\n- 나무는\? → 1\. 소나무, 2\. 참나무 \/ 덧붙임: 첨부 파일: .+나무\.png$/, '휴대폰에서 붙인 그림의 경로도 답에 적는다');
		const answered = (await api('/api/history', { sessionId: session.id })).json.entries.find(item => item.id === entry.id);
		assert.deepEqual(answered.picks, [{ id: '1', values: ['1'] }, { id: '2', values: ['1', '2'], text: '첨부 파일: 나무.png' }], 'PC 경로 대신 이름만 보낸다');
		assert.equal(answered.answer.includes(hub.dir), false);
		await agent.reply('정했습니다.');
		await untilSettled(hub.core, session.id);
	});

	test('답에 붙인 첨부의 PC 경로는 대화·일감 흐름·검색 어디로도 휴대폰에 보내지 않는다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', name: '경로 세션', cwd });
		await hub.core.sendMessage(session.id, '화면을 고쳐 줘', []);
		const agent = hub.agentFor(session.id);
		agent.emit({ type: 'tool-start', id: 'path-1', name: 'mcp__session-chat__work_status', title: '화면', rawInput: { task: '화면 고치는 중', alias: '경로 숨기기 확인' } });
		const issueKey = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.id === session.id)?.issueKey, '일감');
		const picked = join(cwd, '고른 폴더', 'my-shot-1.png');
		await agent.reply('질문: 어떤 화면으로 할까요?\n1. 카드\n2. 목록');
		await untilSettled(hub.core, session.id);
		const card = (await hub.core.getHistory(session.id)).find(entry => entry.type === 'question');
		await hub.core.answerQuestion(session.id, card.id, [{ id: '1', values: ['2'], attachments: [{ name: '표시.png', mimeType: 'image/png', data: PNG.toString('base64') }, { name: 'my-shot-1.png', mimeType: 'image/png', path: picked }] }]);
		assert.equal(agent.sent.at(-1).text.includes(picked), true, '에이전트는 경로를 그대로 받는다');
		const history = (await api('/api/history', { sessionId: session.id })).json;
		assert.equal(history.entries.at(-1).text, '2. 목록\n덧붙임: 첨부 파일: 표시.png\n첨부 파일: my-shot-1.png');
		const seen = [history, (await api('/api/task', { issueKey })).json, (await api('/api/tasks')).json, (await api('/api/overview')).json,
			(await api('/api/conversation-search', { sessionId: session.id, query: 'my-shot' })).json];
		assert.equal(seen.at(-1).total, 2);
		for (const json of seen) {
			assert.doesNotMatch(JSON.stringify(json), /고른 폴더|sessionHub/);
		}
		await agent.reply('고쳤습니다.');
		await untilSettled(hub.core, session.id);
	});

	test('휴대폰 관리 화면에도 일감 카드가 나오고, 보고 요청과 정리를 누를 수 있다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', cwd });
		await hub.core.sendMessage(session.id, '지도 화면 만들어 줘', []);
		const agent = hub.agentFor(session.id);
		agent.emit({ type: 'tool-start', id: 'map-1', name: 'mcp__session-chat__work_status', title: '지도', rawInput: { task: '길 그리는 중', alias: '지도 화면 만들기', steps: [{ text: '길', status: 'active' }, { text: '건물', status: 'pending' }] } });
		const board = async () => (await api('/api/overview')).json.board;
		const card = await until(async () => (await board()).find(item => item.title === '지도 화면 만들기'), '일감 카드');
		assert.deepEqual([card.status, card.sessions.map(item => [item.name, item.role, item.doing]), card.folder], ['doing', [['지도 화면 만들기', 'main', '길 그리는 중']], basename(cwd)], '폴더는 이름만 보낸다');

		assert.equal((await api('/api/request-report', { id: '없는 일감' })).status, 400);
		const requested = await api('/api/request-report', { id: card.id });
		assert.deepEqual([requested.status, requested.json.sessionId], [200, session.id]);
		const report = await until(async () => (await api('/api/overview')).json.reports.find(item => item.kind === 'progress'), '진행 보고');
		assert.equal(report.issueKey, card.issueKey);

		const cleanup = await api('/api/cleanup/start', {});
		assert.equal(cleanup.status, 200);
		assert.ok((await board()).some(item => item.mainId === cleanup.json.sessionId));
		await hub.agentFor(cleanup.json.sessionId).reply('질문: 지울까요?\n1. 지움\n2. 남김');
		await agent.reply('기다림: 건물 자료');
	});

	test('휴대폰 알림: 도우미와 중간 차례의 끝은 완료로 울리지 않는다', async () => {
		const status = async id => (await post(port, '/remote/sessions', {}, token)).json.sessions.find(item => item.id === id)?.status;
		const session = await hub.core.createSession({ kind: 'claude', cwd });
		await hub.core.sendMessage(session.id, '알림 시험', []);
		const agent = hub.agentFor(session.id);
		const steps = done => agent.emit({ type: 'tool-start', id: `n-${done}`, name: 'mcp__session-chat__work_status', title: '알림', rawInput: { task: '알림 시험', alias: '알림 시험하기', steps: [{ text: '하기', status: done ? 'done' : 'active' }] } });
		steps(false);
		agent.emit({ type: 'tool-start', id: 'n-help', name: REQUEST_HELPERS, title: '도우미 요청', rawInput: { tasks: [{ title: '알림 도우미', instruction: '확인' }] } });
		const helper = await until(async () => (await hub.core.getSnapshot()).sessions.find(item => item.helperOf === session.id), '도우미');
		assert.deepEqual([await status(session.id), await status(helper.id)], ['working', 'idle']);
		await agent.reply('도우미를 기다리는 중.');
		await untilSettled(hub.core, session.id);
		assert.equal(await status(session.id), 'working', '아직 끝난 일이 아니다');
		await hub.agentFor(helper.id).reply('확인함.');
		await until(() => agent.sent.some(item => item.text.startsWith('[도우미 결과]')), '결과 전달');
		steps(true);
		await agent.reply('다 했습니다.');
		await untilSettled(hub.core, session.id);
		assert.equal(await status(session.id), 'idle');
	});

	test('휴대폰 알림: 사용자가 리뷰어에게 직접 물은 답은 울리고, 끝내지 못하고 멈춘 일감은 문제로 울린다', async () => {
		const phone = async id => { const { status, error } = (await post(port, '/remote/sessions', {}, token)).json.sessions.find(item => item.id === id); return [status, error]; };
		const reviewer = await hub.core.createSession({ kind: 'claude', cwd, name: '알림 리뷰어' });
		await hub.core.updateSession(reviewer.id, { reviewer: { role: '코드 검토', scope: '코드를 고친 뒤' } });
		await hub.core.sendMessage(reviewer.id, '지금 몇 개 밀렸나요?', []);
		assert.deepEqual(await phone(reviewer.id), ['working', false]);
		await hub.agentFor(reviewer.id).reply('두 개 밀렸습니다.');
		await untilSettled(hub.core, reviewer.id);
		assert.deepEqual(await phone(reviewer.id), ['idle', false], '일하는 중에서 쉬는 중으로 바뀌어야 휴대폰이 울린다');
		await hub.core.updateSession(reviewer.id, { reviewer: null });

		const session = await hub.core.createSession({ kind: 'claude', cwd });
		await hub.core.sendMessage(session.id, '배포 알림 시험', []);
		const agent = hub.agentFor(session.id);
		agent.emit({ type: 'tool-start', id: 'stuck', name: 'mcp__session-chat__work_status', title: '배포', rawInput: { task: '배포', alias: '배포 알림 시험하기', steps: [{ text: '빌드', status: 'done' }, { text: '올리기', status: 'active' }] } });
		await agent.reply('빌드했습니다.');
		await untilSettled(hub.core, session.id);
		assert.deepEqual(await phone(session.id), ['working', false]);
		for (let step = 1; step <= 3; step++) {
			if (!(await hub.core.pushUnfinishedTasks(Date.now() + step * 30 * 60_000)).length) { break; }
			await agent.reply('아직입니다.');
			await untilSettled(hub.core, session.id);
		}
		assert.deepEqual(await phone(session.id), ['idle', true]);
	});

	test('휴대폰에서 받을 세션을 미리 보고 알아서 맡기며, 깨어 두기·서두르기·정리 시간을 바꾼다', async () => {
		const plan = (await api('/api/dispatch-plan', { text: '시안 세션 목록형으로 화면 만들어줘' })).json;
		const [session] = (await hub.core.getSnapshot()).sessions;
		assert.deepEqual([plan.route, plan.sessionId, plan.reason], ['continue', session.id, '지시에 이름이 나온 세션']);
		const result = (await api('/api/dispatch', { text: '시안 세션 목록형으로 화면 만들어줘' })).json;
		assert.deepEqual([result.route, result.sessionId, result.sessionName], ['continue', session.id, '시안 세션']);
		assert.equal(hub.agentFor(session.id).sent.at(-1).text, '시안 세션 목록형으로 화면 만들어줘');
		assert.equal((await api('/api/dispatch', { text: '  ' })).status, 400);

		assert.equal((await api('/api/hurry', { sessionId: session.id })).status, 200);
		assert.match(hub.agentFor(session.id).sent.at(-1)?.text ?? '', /^(?:시안 세션|더 빨리)/);
		assert.equal((await api('/api/keep-awake', { sessionId: session.id, on: true })).status, 200);
		assert.equal((await api('/api/idle-cleanup', { ms: 3 * 60 * 60 * 1000 })).status, 200);
		const overview = (await api('/api/overview')).json;
		const card = overview.sessions.find(item => item.id === session.id);
		assert.deepEqual([card.keepAwake, overview.idleCleanupMs], [true, 3 * 60 * 60 * 1000]);
		assert.ok(!overview.reports.some(report => report.kind === 'instruction'), '휴대폰 보고에도 보낸 지시는 올리지 않는다');
		const instruction = (await hub.core.getReports(undefined, true)).find(report => report.kind === 'instruction');
		assert.deepEqual([instruction.route, instruction.targets], ['continue', ['시안 세션']]);
		await hub.agentFor(session.id).reply('화면을 만들었습니다.');
		await untilSettled(hub.core, session.id);
	});

	test('선택지 영상은 영상 주소로 주고, 일부 구간만 받을 수 있다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', name: '달리기 고르기', cwd });
		await writeFile(join(cwd, 'shots', '동작.mp4'), Buffer.from('0123456789'));
		await hub.core.sendMessage(session.id, '동작을 골라 달라고 해', []);
		await hub.agentFor(session.id).reply('질문: 어느 동작으로 갈까요?\n1. 뛰기 ![뛰기](shots/동작.mp4)\n2. 걷기 ![걷기](shots/시안-1.png)');
		await untilSettled(hub.core, session.id);
		const shown = (await api('/api/overview')).json.questions.find(item => item.sessionId === session.id).entry;
		const [run, walk] = shown.options.map(option => option.images[0]);
		assert.deepEqual([run.imageUrl, !!run.videoUrl, !!walk.imageUrl, walk.videoUrl], [undefined, true, true, undefined]);
		assert.deepEqual([run.size, walk.size], [10, undefined], '휴대폰이 큰 영상을 저절로 받지 않게 크기를 준다');
		const part = await get(port, run.videoUrl, { Authorization: `Bearer ${token}`, Range: 'bytes=2-4' });
		assert.deepEqual([part.status, part.headers['content-type'], part.raw.toString()], [206, 'video/mp4', '234']);
		await hub.core.answerQuestion(session.id, shown.id, '1');
	});

	test('휴대폰에서 리뷰어로 지정하고 역할을 고치고 풀며, 리뷰어에게는 직접 골라 맡기지 못한다', async () => {
		const session = await hub.core.createSession({ kind: 'claude', name: '휴대폰 리뷰어' });
		const card = async () => (await api('/api/overview')).json.sessions.find(item => item.id === session.id);
		const empty = await api('/api/reviewer', { sessionId: session.id, role: '  ', scope: '커밋 전' });
		assert.equal(empty.status, 400);
		assert.match(empty.json.error, /역할/);

		assert.equal((await api('/api/reviewer', { sessionId: session.id, role: '코드 리뷰어', scope: '커밋 전' })).status, 200);
		assert.deepEqual([(await card()).reviewer, (await card()).keepAwake], [{ role: '코드 리뷰어', scope: '커밋 전' }, true]);
		const agent = await until(() => hub.agentFor(session.id), '리뷰어 프로세스');
		await until(() => agent.sent.some(item => item.text.startsWith('[리뷰어 지정]')), '지정 안내');
		await agent.reply('리뷰어를 맡았습니다.');
		await untilSettled(hub.core, session.id);

		// 일감 완료까지 하기: 고를 일감이 없거나 모르는 일감이면 까닭과 함께 거절한다
		assert.equal((await api('/api/finish-task', { issueKey: ' ' })).status, 400);
		const unknownTask = await api('/api/finish-task', { issueKey: 'AI-999' });
		assert.equal(unknownTask.status, 400);
		assert.match(unknownTask.json.error, /일감을 찾지 못했습니다/);

		const refused = await api('/api/dispatch', { text: '로그인 화면 고쳐 줘', sessionId: session.id });
		assert.equal(refused.status, 400);
		assert.match(refused.json.error, /리뷰어라 리뷰 말고 다른 일은 맡길 수 없습니다/);

		assert.equal((await api('/api/reviewer', { sessionId: session.id, role: '코드 리뷰어. 그림 작업도 본다', scope: '커밋 전' })).status, 200);
		assert.equal((await card()).reviewer.role, '코드 리뷰어. 그림 작업도 본다');
		await until(() => agent.sent.some(item => item.text.startsWith('[리뷰어 역할 바뀜]')), '역할 바뀜 안내');
		await agent.reply('알겠습니다.');
		await untilSettled(hub.core, session.id);

		assert.equal((await api('/api/reviewer', { sessionId: session.id, clear: true })).status, 200);
		assert.deepEqual([(await card()).reviewer, (await card()).keepAwake], [undefined, false]);
		await until(() => agent.sent.some(item => item.text.startsWith('[리뷰어 해제]')), '해제 안내');
		await agent.reply('보통 세션으로 돌아갑니다.');
		await untilSettled(hub.core, session.id);
	});
});

describe('남은 사용량 따라 고르기 설정 (세션 허브)', () => {

	let dir;
	before(async () => {
		dir = await (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'ensemble-usage-routing-'));
	});
	after(() => removeDir(dir));

	test('기본은 켜짐이고, 바꾼 설정은 스냅숏에 보이고 다시 켜도 남는다', async () => {
		const hub = await openHub(dir);
		assert.deepEqual((await hub.core.getSnapshot()).usageRouting, dispatch.DEFAULT_USAGE_ROUTING);
		assert.deepEqual(await hub.core.setUsageRouting({ margin: 30, reserve: 999 }), { enabled: true, margin: 30, reserve: 90, excluded: [] }, '범위 밖 값은 맞춘다');
		await hub.core.setUsageRouting({ excluded: ['codex'] });
		await hub.core.setUsageRouting({ enabled: false });
		assert.deepEqual((await hub.core.getSnapshot()).usageRouting, { enabled: false, margin: 30, reserve: 90, excluded: ['codex'] }, '준 것만 바꾼다');
		await hub.close();
		const again = await openHub(dir);
		await until(async () => (await again.core.getSnapshot()).usageRouting.margin === 30, '다시 켜도 설정이 남음');
		assert.equal((await again.core.getSnapshot()).usageRouting.enabled, false);
		assert.deepEqual((await again.core.getSnapshot()).usageRouting.excluded, ['codex'], '뺀 AI 도 남는다');
		await again.close();
	});
});

describe('작업 폴더: 기본 폴더와 주제별 폴더', () => {

	test('주제 낱말·설정 다듬기·고르기 (긴 낱말 먼저, 대소문자 무시)', () => {
		assert.deepEqual(dispatch.topicWords(' 모바일, 휴대폰 ,,\nAndroid '), ['모바일', '휴대폰', 'Android']);
		assert.deepEqual(dispatch.normalizeFolderSettings({ defaultFolder: '  ', rules: [{ topic: 'a,,b', folder: ' C:\\x ' }, { topic: '', folder: 'C:\\y' }, { topic: 'z', folder: '' }] }), { rules: [{ topic: 'a, b', folder: 'C:\\x' }] });
		const rules = [{ topic: '모바일', folder: 'C:\\m' }, { topic: '모바일 앱, android', folder: 'C:\\app' }, { topic: '보고서', folder: 'C:\\r' }];
		assert.deepEqual(dispatch.topicFolder('모바일 앱 화면 고쳐줘', rules), { rule: rules[1], word: '모바일 앱' });
		assert.equal(dispatch.topicFolder('ANDROID 빌드', rules).rule.folder, 'C:\\app');
		assert.equal(dispatch.topicFolder('모바일 첨부', rules).rule.folder, 'C:\\m');
		assert.equal(dispatch.topicFolder('설정 화면', rules), undefined);
		// 영어·숫자 낱말은 다른 낱말 속에 든 것은 치지 않는다. 한글은 조사가 붙어도 맞는다.
		const short = [{ topic: 'ui, app', folder: 'C:\\ui' }, { topic: '모바일', folder: 'C:\\m' }];
		assert.equal(dispatch.topicFolder('build 오류 고쳐줘', short), undefined);
		assert.equal(dispatch.topicFolder('happy path 시험 추가', short), undefined);
		assert.equal(dispatch.topicFolder('UI 다듬기', short).word, 'ui');
		assert.equal(dispatch.topicFolder('app/설정 화면, build-ui 고쳐', short).word, 'app');
		assert.equal(dispatch.topicFolder('모바일에서 고쳐', short).word, '모바일');
		assert.equal(dispatch.sameFolder('C:\\Work\\A\\', 'c:/work/a'), true);
		assert.equal(dispatch.sameFolder('C:\\Work\\A', 'C:\\Work\\AB'), false);
	});

	test('주제 폴더가 있으면 그 폴더의 남는 세션을 먼저 고른다', () => {
		const here = candidate('a', '세션 1', { state: 'awake', cwd: 'C:\\other' });
		const there = candidate('b', '세션 2', { state: 'idle', cwd: 'C:\\mobile' });
		assert.equal(dispatch.planDispatch('배포 점검', [here, there]).sessionId, 'a');
		assert.equal(dispatch.planDispatch('배포 점검', [here, there], undefined, 'c:/mobile/').sessionId, 'b');
	});

	test('Claude 대화를 새 폴더 쪽에 복사해 --resume 으로 이어 가게 한다', async () => {
		const { mkdtemp, readFile } = await import('node:fs/promises');
		const { tmpdir } = await import('node:os');
		const folders = await import(compiled('sessionHub/node/agentFolders.js'));
		const config = await mkdtemp(join(tmpdir(), 'ensemble-claude-projects-'));
		try {
			assert.equal(folders.claudeProjectName('C:\\WorkHub\\ensemble'), 'C--WorkHub-ensemble');
			// 200자가 넘으면 Claude Code 처럼 잘라 내고 경로의 32비트 해시(36진수)를 붙인다.
			const long = `C:\\${'a'.repeat(250)}`;
			let hash = 0;
			for (const ch of long) {
				hash = (hash << 5) - hash + ch.charCodeAt(0) | 0;
			}
			const name = folders.claudeProjectName(long);
			assert.equal(name, `C--${'a'.repeat(197)}-${Math.abs(hash).toString(36)}`);
			assert.equal(folders.claudeProjectName(`C:\\${'a'.repeat(197)}`).length, 200, '200자까지는 그대로');
			await mkdir(join(config, 'projects', 'C--old'), { recursive: true });
			await writeFile(join(config, 'projects', 'C--old', 'abc-123.jsonl'), '{"x":1}\n');
			assert.equal(await folders.carryClaudeConversation('abc-123', 'C:\\new place', config), true);
			assert.equal(await readFile(join(config, 'projects', 'C--new-place', 'abc-123.jsonl'), 'utf8'), '{"x":1}\n');
			assert.equal(await folders.carryClaudeConversation('abc-123', 'C:\\new place', config), true, '이미 있으면 그대로');
			assert.equal(await folders.carryClaudeConversation('없는-대화', 'C:\\new place', config), false);
			assert.equal(await folders.carryClaudeConversation('../x', 'C:\\new place', config), false, '이상한 ID 는 쓰지 않는다');
		} finally {
			await removeDir(config);
		}
	});

	let dir;
	before(async () => {
		const { mkdtemp } = await import('node:fs/promises');
		dir = await mkdtemp(join((await import('node:os')).tmpdir(), 'ensemble-folders-'));
	});
	after(() => removeDir(dir));

	test('기본 폴더·주제 폴더로 새 세션을 만들고, 다른 폴더의 쉬는 세션이 받으면 작업 폴더를 옮긴다', async () => {
		const base = join(dir, 'base');
		const mobileDir = join(dir, 'mobile');
		const other = join(dir, 'other');
		for (const folder of [base, mobileDir, other]) {
			await mkdir(folder, { recursive: true });
		}
		const hub = await openHub(dir);
		try {
		await assert.rejects(hub.core.setFolderSettings({ defaultFolder: join(dir, '없는 폴더'), rules: [] }), /찾지 못했습니다/);
		await hub.core.setFolderSettings({ defaultFolder: base, rules: [{ topic: '모바일, 휴대폰', folder: mobileDir }] });
		assert.deepEqual((await hub.core.getSnapshot()).folderSettings, { defaultFolder: base, rules: [{ topic: '모바일, 휴대폰', folder: mobileDir }] });
		const find = async id => (await hub.core.getSnapshot()).sessions.find(session => session.id === id);

		// 주제가 없으면 기본 폴더로 새로 만든다.
		const plain = await hub.core.dispatch('배포 스크립트 점검해 줘');
		assert.deepEqual([plain.route, (await find(plain.sessionId)).cwd], ['new', base]);
		await hub.agentFor(plain.sessionId).reply('끝');
		await untilSettled(hub.core, plain.sessionId);

		// 주제 낱말이 나오면: 쉬는 세션이 다른 폴더에 있으면 그 세션의 작업 폴더를 옮겨 맡긴다.
		const spare = await hub.core.createSession({ kind: 'claude', cwd: base });
		const preview = await hub.core.planDispatch('휴대폰 첨부 화면 고쳐줘');
		assert.equal(preview.sessionId, spare.id);
		assert.match(preview.reason, /폴더를 mobile 로 옮김 \(주제 "휴대폰"\)/);
		const moved = await hub.core.dispatch('휴대폰 첨부 화면 고쳐줘');
		assert.equal(moved.sessionId, spare.id);
		assert.match(moved.settingsNote, /작업 폴더를 mobile 로 옮김/);
		assert.equal((await find(moved.sessionId)).cwd, mobileDir);
		assert.equal(hub.agentFor(moved.sessionId).options.cwd, mobileDir, '새 폴더로 띄운다');
		assert.ok((await hub.core.getHistory(moved.sessionId)).some(entry => entry.type === 'notice' && entry.text.includes(`→ ${mobileDir}`)), '대화에 폴더를 옮긴 것을 남긴다');

		// 하던 일 중인 세션은 이름으로 콕 집어도 폴더를 옮기지 않는다.
		const busyName = (await find(moved.sessionId)).name;
		await hub.core.setFolderSettings({ defaultFolder: base, rules: [{ topic: '모바일, 휴대폰', folder: mobileDir }, { topic: '정리 작업', folder: other }] });
		const queued = await hub.core.dispatch(`"${busyName}" 세션은 정리 작업도 해줘`);
		assert.equal(queued.sessionId, moved.sessionId);
		assert.match(queued.settingsNote, /하던 일이 있어 작업 폴더는 그대로/);
		assert.equal((await find(moved.sessionId)).cwd, mobileDir);

		// 쉬고 있어도 이름(하던 일)으로 골라졌으면 일감 한가운데서 다른 폴더로 옮기지 않는다.
		await hub.agentFor(moved.sessionId).reply('끝');
		await untilSettled(hub.core, moved.sessionId);
		await hub.agentFor(moved.sessionId).reply('끝');
		await untilSettled(hub.core, moved.sessionId);
		const named = await hub.core.dispatch(`"${busyName}" 세션은 정리 작업도 마저 해줘`);
		assert.equal(named.sessionId, moved.sessionId);
		assert.equal(named.route, 'continue');
		assert.match(named.settingsNote, /하던 일이 있어 작업 폴더는 그대로/);
		assert.equal((await find(moved.sessionId)).cwd, mobileDir);

		// 예전 규칙의 폴더가 지워져도 다른 규칙은 고칠 수 있다.
		await removeDir(other);
		await hub.core.setFolderSettings({ defaultFolder: base, rules: [{ topic: '모바일, 휴대폰, 폰', folder: mobileDir }, { topic: '정리 작업', folder: other }] });
		} finally {
			await hub.close();
		}

		const again = await openHub(dir);
		assert.equal((await again.core.getSnapshot()).folderSettings.defaultFolder, base, '다시 켜도 남는다');
		await again.close();
	});
});