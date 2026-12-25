// 인수 시나리오: 한 카드에서 여러 질문과 여러 개 고르기, 선택지 그림을 빠뜨리지 않기.

import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, parseAgentQuestion, removeDir, until, untilSettled } from './helpers.mjs';

const { answerText, askedQuestions, looksLikeQuestion, pickText, questionImages, questionItems, readPicks } = await import(compiled('sessionHub/common/sessionQuestion.js'));

const labels = item => item.options.map(option => option.label);
const pictures = item => item.options.map(option => (option.images ?? []).map(image => image.src));
/** 선택지마다 붙은 그림과, 짝을 찾지 못해 질문에 남은 그림의 이름. */
const paired = text => {
	const question = parseAgentQuestion(text);
	return [pictures(question.items[0]), (question.items[0].images ?? []).map(image => image.name)];
};

describe('여러 질문과 여러 개 고르기 읽기', () => {

	test('한 메시지의 질문을 모두 읽고, 여러 개 고르기를 알아본다', () => {
		const question = parseAgentQuestion([
			'집 앞에 둘 것을 정해야 합니다.', '',
			'질문: 상자를 골라 주세요', '색은 모두 같습니다.', '1. 둥근 상자', '2. 네모 상자', '',
			'질문(여러 개): 심을 나무는?', '1. 소나무', '2. 참나무', '3. 벚나무', '',
			'질문: 더 바라는 것이 있나요?',
		].join('\n'));
		assert.deepEqual(question.items.map(item => [item.id, item.title, item.detail, labels(item), !!item.multiple]), [
			['1', '상자를 골라 주세요', '색은 모두 같습니다.', ['둥근 상자', '네모 상자'], false],
			['2', '심을 나무는?', undefined, ['소나무', '참나무', '벚나무'], true],
			['3', '더 바라는 것이 있나요?', undefined, [], false],
		]);
		assert.equal(question.title, '질문 3개: 상자를 골라 주세요 / 심을 나무는? / 더 바라는 것이 있나요?');
		assert.deepEqual(question.options, [], '질문이 여럿이면 옛 자리의 선택지는 비운다');
		assert.equal(question.context, '집 앞에 둘 것을 정해야 합니다.');
	});

	test('괄호 표시가 없어도 여러 개를 고르라는 말을 알아보고, 개수를 묻는 말은 하나 고르기로 둔다', () => {
		const multiple = title => !!parseAgentQuestion(`질문: ${title}\n1. 가\n2. 나`).items[0].multiple;
		assert.deepEqual(['넣을 기능을 모두 골라 주세요', '배포할 곳 (복수 선택 가능)', '여러 개 선택해 주세요'].map(multiple), [true, true, true]);
		assert.deepEqual(['모두 몇 개로 할까요?', '하나만 골라 주세요', '모두 지울까요?'].map(multiple), [false, false, false]);
		assert.deepEqual(['여러 개 중 하나만 골라 주세요', '모두 올릴지 골라 주세요', '중복된 파일을 골라 지울까요?'].map(multiple), [false, false, false]);
	});

	test('선택지 번호가 앞 질문에 이어져도 읽고, 앞에서 끝난 이야기는 앞말로 둔다', () => {
		const question = parseAgentQuestion('질문: 상자?\n1. 가\n2. 나\n질문: 나무?\n3. 다\n4. 라');
		assert.deepEqual(question.items.map(item => item.options.map(option => option.value)), [['1', '2'], ['3', '4']]);
		const later = parseAgentQuestion('질문: 진행할까요?\n1. 예\n\n이미 답을 받았습니다.\n\n질문: 이름은?\n1. 가\n2. 나');
		assert.deepEqual(later.items.map(item => item.title), ['이름은?']);
		assert.match(later.context, /이미 답을 받았습니다/);
	});

	test('선택지 아래에 들여 쓴 줄은 설명이 되고, 글자는 바꾸지 않는다', () => {
		const [item] = parseAgentQuestion('질문: 이름은?\n**1. class** — 짧음\n   - 지금 코드와 같음\n2. **assess** 쓰기\n   새 이름').items;
		assert.deepEqual(item.options.map(option => [option.label, option.description]), [['class — 짧음', '지금 코드와 같음'], ['assess 쓰기', '새 이름']]);
	});

	test('들여 쓴 선택지, 1번이 아닌 번호에서 시작하는 선택지를 읽는다', () => {
		const options = text => parseAgentQuestion(text)?.items[0].options.map(option => [option.value, option.label, option.description]);
		assert.deepEqual(options('질문: 어느 것?\n   1. 가\n      자세히\n   2. 나'), [['1', '가', '자세히'], ['2', '나', undefined]]);
		assert.deepEqual(options('질문: 어느 것?\n\t1. 가\n\t2. 나'), [['1', '가', undefined], ['2', '나', undefined]]);
		assert.deepEqual(options('질문: 어느 것?\n4. 가\n5. 나\n6. 다'), [['4', '가', undefined], ['5', '나', undefined], ['6', '다', undefined]]);
		assert.deepEqual(options('질문: 어느 것?\n1. 가\n   1. 첫째\n   2. 둘째\n2. 나'), [['1', '가', '1. 첫째\n2. 둘째'], ['2', '나', undefined]], '설명 안의 번호 목록은 선택지가 아니다');
		assert.deepEqual(options('질문: 어느 것?\n지금은\n   1. 옛 것\n   2. 새 것\n1. 가\n2. 나'), [['1', '가', undefined], ['2', '나', undefined]], '배경 안의 번호 목록도 선택지가 아니다');
	});

	test('한 줄에서 여닫는 코드와 닫히지 않은 코드 블록이 앞에 있어도 읽고, 코드 블록 안의 질문은 읽지 않는다', () => {
		const ask = '질문: 올릴까요?\n1. 예\n2. 아니요';
		for (const before of ['```pnpm test```', '```\npnpm test', '```sh\npnpm test\n``` 통과했습니다.', '````md\n```\n````', '~~~\n```\n~~~']) {
			assert.deepEqual(parseAgentQuestion(`${before}\n\n${ask}`)?.items.map(labels), [['예', '아니요']], before);
		}
		assert.equal(parseAgentQuestion(`\`\`\`\n${ask}\n\`\`\``), undefined);
		assert.equal(looksLikeQuestion(`형식은 이렇습니다.\n\`\`\`\n${ask}\n\`\`\``), false);
		const sample = parseAgentQuestion('```md\n![예](C:/s/a.png)\n```\n' + ask);
		assert.deepEqual([pictures(sample.items[0]), sample.images], [[[], []], []], '코드 블록 속 그림 표기는 그림이 아니다');
	});

	test('자유 답변 질문 아래의 배경 목록은 길어도 되고, 다른 이야기가 이어지면 질문이 아니다', () => {
		const list = '- 하나\n- 둘\n  이어지는 줄\n- 셋\n- 넷\n- 다섯';
		const question = parseAgentQuestion(`질문: 이름을 무엇으로 할까요?\n지금 쓰는 이름:\n${list}`);
		assert.deepEqual([question.title, question.options, question.detail.split('\n').length], ['이름을 무엇으로 할까요?', [], 7]);
		assert.equal(parseAgentQuestion('질문: 이름은?\n답을 받았습니다.\n파일을 고쳤습니다.\n시험을 돌렸습니다.\n모두 통과했습니다.'), undefined);
		assert.equal(parseAgentQuestion(`질문: 이름은?\n\n## 바꾼 것\n${list}`), undefined);
	});

	test('없다고 적은 줄, 아래에 답을 적어 되짚은 줄, 끝났다고 표시한 줄은 묻는 줄이 아니다', () => {
		for (const text of [
			'고쳤습니다.\n\n질문: 없음', '고쳤습니다.\n\n**질문:** 없습니다.\n**남은 일:** 없음', '고쳤습니다.\n\n질문: 추가 질문 없음',
			'질문 1: 저장은 어디에 되나요?\n답: 문서 폴더입니다.\n\n질문 2: 지울 수 있나요?\n답: 설정에서 지웁니다.',
			'질문(해결됨): 저장 위치는 문서 폴더로 정했습니다.', '질문(리뷰어): 시험은 돌렸나요?\n모두 통과했습니다.',
		]) {
			assert.deepEqual([parseAgentQuestion(text), looksLikeQuestion(text)], [undefined, false], text);
		}
		for (const title of ['더 넣을 것은 없나요?', '이름이 없습니다. 무엇으로 할까요?']) {
			assert.equal(parseAgentQuestion(`질문: ${title}`)?.title, title);
		}
		assert.equal(parseAgentQuestion('질문(완료 조건): 어디까지 할까요?\n답은 하나만 적어 주세요.')?.title, '어디까지 할까요?');
		assert.deepEqual(parseAgentQuestion('질문 1/2: 상자?\n1. 가\n2. 나\n\n[AI-7] **질문:** 나무?\n1. 다\n2. 라')?.items.map(item => item.title), ['상자?', '나무?']);
	});

	test('빈칸이나 줄표가 길게 이어져도 곧바로 읽고, 이름에 붙은 줄표는 남긴다', () => {
		const start = performance.now();
		assert.equal(parseAgentQuestion(`보고\n질문${' '.repeat(3000)}끝`), undefined);
		assert.equal(parseAgentQuestion(`질문: 어느 것?\n1. 가${'—'.repeat(40_000)}나\n2. 다`).options.length, 2);
		assert.ok(performance.now() - start < 1000);
		assert.deepEqual(labels(parseAgentQuestion('질문: 등급은?\n1. A-\n2. B — ![](b.png)').items[0]), ['A-', 'B']);
	});

	test('질문 줄이 있는데 카드로 만들지 못한 글을 알아본다', () => {
		for (const text of [
			'질문: 어떻게 할까요?\n1. 가\n2. 나\n\n위 내용을 전송했습니다.', '[AI-7] 질문: 진행할까요?\n1. 예', '**질문:** 진행할까요?\n1. 예',
			'질문:\n어느 것으로 할까요?\n1. 가\n2. 나', '질문(배포하기 전에 꼭 정해야 하는 것 하나입니다): 진행할까요?',
		]) {
			assert.equal(looksLikeQuestion(text), true, text);
		}
		for (const text of ['질문: 어떻게 할까요?\n1. 가\n2. 나', '다 했습니다.\n1. 고침\n2. 시험', '남은 질문: 없음', '받은 질문에 답했습니다: 예', '']) {
			assert.equal(looksLikeQuestion(text), false, text);
		}
	});
});

describe('선택지 그림 빠뜨리지 않기', () => {

	test('그림만 있는 선택지는 그림 이름을 쓰고, 한 선택지의 그림을 모두 읽는다', () => {
		const [item] = parseAgentQuestion('질문: 어느 시안?\n1. ![밝은 시안](<C:/shots/a 1.png>) ![밝은 시안 휴대폰](<C:/shots/a2.png>)\n2. ![](<C:/shots/b.png>)').items;
		assert.deepEqual(labels(item), ['밝은 시안', '선택지 2']);
		assert.deepEqual(pictures(item), [['C:/shots/a 1.png', 'C:/shots/a2.png'], ['C:/shots/b.png']]);
	});

	test('표나 선택지 아래, 앞말에 둔 그림도 이름·번호·차례로 짝짓는다', () => {
		const expected = [['C:/s/a.png'], ['C:/s/b.png']];
		const cases = {
			'머리에 이름이 있는 표': '질문: 어느 것?\n| 시안 A | 시안 B |\n|---|---|\n| ![](C:/s/a.png) | ![](C:/s/b.png) |\n\n1. 시안 A\n2. 시안 B',
			'번호가 있는 표': '질문: 어느 것?\n| 번호 | 그림 |\n|---|---|\n| 2 | ![둘](C:/s/b.png) |\n| 1 | ![하나](C:/s/a.png) |\n1. 밝게\n2. 어둡게',
			'선택지 뒤에 모아 둔 그림': '질문: 어느 것?\n1. 밝게\n2. 어둡게\n\n![x](C:/s/a.png)\n![y](C:/s/b.png)',
			'질문 앞의 본문': '시안을 만들었습니다.\n![시안 B](C:/s/b.png)\n![시안 A](C:/s/a.png)\n\n질문: 어느 것?\n1. 시안 A: 밝음\n2. 시안 B: 어두움',
		};
		for (const [name, text] of Object.entries(cases)) {
			assert.deepEqual(pictures(parseAgentQuestion(text).items[0]), expected, name);
		}
	});

	test('짝을 찾지 못한 그림은 아무 선택지에 붙이지 않고 카드에 함께 보인다', () => {
		const question = parseAgentQuestion('다 만들었습니다.\n![첫 화면](C:/s/1.png)\n![둘째 화면](C:/s/2.png)\n\n질문: 올릴까요?\n![비교](C:/s/3.png)\n1. 지금 올림\n2. 나중에');
		assert.deepEqual(pictures(question.items[0]), [[], []]);
		assert.deepEqual(question.items[0].images.map(image => image.src), ['C:/s/3.png']);
		assert.deepEqual(question.images.map(image => [image.name, image.src]), [['첫 화면', 'C:/s/1.png'], ['둘째 화면', 'C:/s/2.png']]);
		assert.deepEqual(questionImages(question).map(image => image.src), ['C:/s/3.png', 'C:/s/1.png', 'C:/s/2.png']);
	});

	test('수가 같다는 이유로 이름 있는 그림을 선택지에 차례로 붙이지 않는다', () => {
		const ask = '1. 배포\n2. 되돌리기';
		const cases = {
			'전·후 그림': [`![전](a.png)\n![후](b.png)\n${ask}`, ['전', '후']],
			'선택지 뒤의 전·후 그림': [`${ask}\n![전](a.png)\n![후](b.png)`, ['전', '후']],
			'전·후 표': [`| 전 | 후 |\n|---|---|\n| ![](a.png) | ![](b.png) |\n${ask}`, ['전', '후']],
			'화면별 그림': [`![PC 화면](a.png)\n![휴대폰 화면](b.png)\n${ask}`, ['PC 화면', '휴대폰 화면']],
			'이름을 앞에 적은 그림': [`전: ![](a.png)\n- **후:** ![](b.png)\n${ask}`, ['전', '후']],
			'선택지 이름으로 시작하는 전·후 그림': [`![배포 전](a.png)\n![배포 후](b.png)\n${ask}`, ['배포 전', '배포 후']],
			'점수 표': [`| 점수 | 그림 |\n|---|---|\n| 2 | ![](a.png) |\n| 1 | ![](b.png) |\n${ask}`, ['점수 2', '점수 1']],
			'층수 표': [`| 층수 | 그림 |\n|---|---|\n| 2 | ![둘](a.png) |\n| 1 | ![하나](b.png) |\n${ask}`, ['둘', '하나']],
		};
		for (const [name, [body, left]] of Object.entries(cases)) {
			assert.deepEqual(paired(`질문: 이대로 배포할까요?\n${body}`), [[[], []], left], name);
		}
		assert.deepEqual(paired(`질문: 어느 것?\n![](a.png)\n![](b.png)\n${ask}`), [[['a.png'], ['b.png']], []], '이름 없는 그림은 차례로 붙인다');
	});

	test('그림과 선택지의 이름은 숫자·로마자 중간에서 끊지 않고 견준다', () => {
		const cases = {
			'시안 1 과 시안 10': ['![시안 1](a.png)\n1. 시안 10\n2. 시안 11', [[], []], ['시안 1']],
			'시안 10 과 시안 1': ['![시안 10](b.png)\n![시안 1](a.png)\n1. 시안 1\n2. 시안 10', [['a.png'], ['b.png']], []],
			'v1.2 와 v12': ['![v12](b.png)\n![v1.2](a.png)\n1. v1.2\n2. v12', [['a.png'], ['b.png']], []],
			'v1 과 v1.2': ['![v1](a.png)\n1. v1.2\n2. v1.3', [[], []], ['v1']],
			'1.5배 와 15배': ['![15배](b.png)\n1. 1.5배\n2. 그대로', [[], []], ['15배']],
			'번호가 아닌 수': ['![1.5배](a.png)\n![2개](b.png)\n1. 작게\n2. 크게', [[], []], ['1.5배', '2개']],
			'로마자 낱말 중간': ['![Plan](a.png)\n1. Planet\n2. Moon', [[], []], ['Plan']],
			'띄어 쓴 로마자 이름': ['![Plan B](b.png)\n![Plan A](a.png)\n1. Plan A: Bright\n2. Plan B: Dark', [['a.png'], ['b.png']], []],
			'한 글자 이름': ['![B](b.png)\n![A](a.png)\n1. A\n2. B', [['a.png'], ['b.png']], []],
			'한 글자 이름과 긴 이름': ['![B](b.png)\n![A](a.png)\n1. 시안 A: 밝음\n2. B안', [['a.png'], ['b.png']], []],
			'한글 한 글자 이름': ['![나](b.png)\n![가](a.png)\n1. 가\n2. 나', [['a.png'], ['b.png']], []],
			'차례가 거꾸로인 글자': ['![B](b.png)\n![A](a.png)\n1. 밝게\n2. 어둡게', [[], []], ['B', 'A']],
			'둘을 함께 담은 그림': ['![시안 A와 B 비교](c.png)\n![시안 A, 시안 B](d.png)\n1. 시안 A\n2. 시안 B', [[], []], ['시안 A와 B 비교', '시안 A, 시안 B']],
			'앞이 겹치는 이름': ['![상자 크게](b.png)\n![상자](a.png)\n1. 상자\n2. 상자 크게 — 넓음', [['a.png'], ['b.png']], []],
			'덧붙은 이름': ['![시안 B 휴대폰](b.png)\n![시안 A 휴대폰](a.png)\n1. 시안 A\n2. 시안 B', [['a.png'], ['b.png']], []],
			'번호와 이름이 어긋난 그림': ['![1. 어둡게](b.png)\n![2. 밝게](a.png)\n1. 밝게\n2. 어둡게', [['a.png'], ['b.png']], []],
			'수가 이름인 선택지': ['![2](a.png)\n![3](b.png)\n1. 2\n2. 3', [['a.png'], ['b.png']], []],
			'수가 이름인 선택지와 번호 그림': ['![1](a.png)\n![2](b.png)\n1. 2\n2. 3', [['a.png'], ['b.png']], []],
		};
		for (const [name, [body, options, left]] of Object.entries(cases)) {
			assert.deepEqual(paired(`질문: 어느 것?\n${body}`), [options, left], name);
		}
	});

	test('선택지 앞줄이나 사이에 둔 그림을 밀리지 않게 붙인다', () => {
		const both = [[['a.png'], ['b.png']], []];
		const cases = {
			'앞줄의 그림': ['![시안 A](a.png)\n1. 시안 A\n![시안 B](b.png)\n2. 시안 B', both],
			'앞줄의 그림 위에 놓인 비교표': ['![비교표](c.png)\n![시안 A](a.png)\n1. 시안 A\n![시안 B](b.png)\n2. 시안 B', [both[0], ['비교표']]],
			'앞줄의 이름 없는 그림': ['![](a.png)\n1. 시안 A\n![](b.png)\n2. 시안 B', both],
			'앞줄의 번호 그림': ['![1번](a.png)\n1. 밝게\n![2번](b.png)\n2. 어둡게', both],
			'빈 줄로 묶은 앞줄의 그림': ['![밝은 화면](a.png)\n1. 밝게\n\n![어두운 화면](b.png)\n2. 어둡게', both],
			'아랫줄의 그림': ['1. 밝게\n![밝은 화면](a.png)\n2. 어둡게\n![어두운 화면](b.png)', both],
			'아랫줄의 이름 없는 그림': ['1. 시안 A\n![](a.png)\n2. 시안 B\n![](b.png)', both],
			'이름이 다른 선택지와 맞는 그림': ['1. 시안 A\n![시안 B](b.png)\n2. 시안 B\n![시안 A](a.png)', both],
			'선택지마다 번호를 매긴 그림': ['1. 밝게\n![1번 화면](a.png)\n![2번 화면](c.png)\n2. 어둡게\n![1번 화면](b.png)\n![2번 화면](d.png)', [[['a.png', 'c.png'], ['b.png', 'd.png']], []]],
			'어느 쪽인지 모르는 그림': ['![지금 로고](a.png)\n1. 이걸로 바꿈\n![새 로고](b.png)\n2. 그대로 둠', [[[], []], ['지금 로고', '새 로고']]],
			'들여 쓴 그림': ['1. 시안 A\n   ![누른 모습](a.png)\n2. 시안 B\n   ![누른 모습](b.png)', both],
		};
		for (const [name, [body, expected]] of Object.entries(cases)) {
			assert.deepEqual(paired(`질문: 어느 것?\n${body}`), expected, name);
		}
	});

	test('표의 이름·번호 칸으로 짝짓는다', () => {
		const both = [[['a.png'], ['b.png']], []];
		const cases = {
			'점수가 함께 있는 번호 표': '| 번호 | 점수 | 그림 |\n|---|---|---|\n| 2 | 1 | ![](b.png) |\n| 1 | 2 | ![](a.png) |\n1. 밝게\n2. 어둡게',
			'가로로 놓은 번호 표': '| 번호 | 2 | 1 |\n|---|---|---|\n| 그림 | ![](b.png) | ![](a.png) |\n1. 밝게\n2. 어둡게',
			'그림 아래에 이름이 있는 표': '| ![](b.png) | ![](a.png) |\n|---|---|\n| 시안 B | 시안 A |\n1. 시안 A\n2. 시안 B',
			'이름 칸이 있는 표': '| 시안 | 느낌 | 화면 |\n|---|---|---|\n| B | 시안 A보다 어두움 | ![](b.png) |\n| A | 밝음 | ![](a.png) |\n1. 시안 A\n2. 시안 B',
		};
		for (const [name, body] of Object.entries(cases)) {
			assert.deepEqual(paired(`질문: 어느 것?\n${body}`), both, name);
		}
	});

	test('앞말의 보고 화면은 이름의 앞부분이 우연히 같아도 선택지에 붙이지 않는다', () => {
		const question = parseAgentQuestion('![배포 결과 화면](a.png)\n질문: 다음은?\n1. 배포\n2. 멈춤');
		assert.deepEqual([pictures(question.items[0]), question.images], [[[], []], [{ name: '배포 결과 화면', src: 'a.png' }]]);
	});

	test('네트워크 경로의 그림은 읽지 않는다', () => {
		assert.deepEqual(pictures(parseAgentQuestion('질문: 어느 것?\n1. 가 ![a](//server/share/a.png)\n2. 나 ![b](<\\\\server\\share\\b.png>)').items[0]), [[], []]);
	});
});

describe('고른 답 읽기', () => {

	test('선택지 이름이 수여도 누른 번호의 선택지로 읽는다', () => {
		const items = parseAgentQuestion('질문: 몇 줄로 나눌까요?\n1. 2\n2. 3\n3. 4').items;
		const sent = answer => answerText(items, readPicks(items, answer));
		assert.deepEqual(['1', '2', '3', '4', ' 2 '].map(sent), ['1. 2', '2. 3', '3. 4', '3. 4', '2. 3']);
		assert.deepEqual(readPicks(items, '다섯 줄'), [{ id: '1', values: [], text: '다섯 줄' }]);
		assert.equal(sent([{ id: '1', values: ['2'] }]), '2. 3');
	});

	test('질문 도구의 선택지 이름이 수이면 그 이름만 돌려준다', () => {
		const [item] = askedQuestions({ questions: [{ question: '몇 줄?', options: [{ label: '2' }, { label: '3' }] }] });
		assert.equal(pickText(item, { id: '1', values: ['3'] }), '3');
	});
});

describe('질문 카드에 답하기', () => {
	let hub;
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});
	const cardOf = async session => (await hub.core.getHistory(session.id)).findLast(entry => entry.type === 'question');

	test('질문이 여럿이면 하나만 골라서는 닫히지 않고, 모두 고른 답이 한 번에 간다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '마당 꾸미기' });
		await mkdir(session.cwd, { recursive: true });
		await writeFile(join(session.cwd, 'round.png'), 'x');
		await core.sendMessage(session.id, '마당을 꾸며 주세요', []);
		const agent = hub.agentFor(session.id);
		await agent.reply('질문: 상자는?\n1. 둥근 상자 ![둥근](round.png)\n2. 네모 상자\n질문(여러 개): 나무는?\n1. 소나무\n2. 참나무\n3. 벚나무');
		await untilSettled(core, session.id);
		const card = await cardOf(session);
		assert.equal(card.items[0].options[0].images[0].src, join(session.cwd, 'round.png'), '작업 폴더 기준 그림을 실제 경로로 바꾼다');

		await assert.rejects(core.answerQuestion(session.id, card.id, [{ id: '1', values: ['1'] }]), /1개에 아직 답하지 않았습니다/);
		assert.equal((await core.getPendingQuestions()).length, 1, '하나만 고르면 질문이 열려 있다');
		assert.equal(agent.sent.length, 1);

		const picks = [{ id: '2', values: ['3', '1', '9'], text: ' 키 작은 것으로 ' }, { id: '1', values: ['1'] }];
		await Promise.all([core.answerQuestion(session.id, card.id, picks), core.answerQuestion(session.id, card.id, picks)]);
		assert.equal(agent.sent.length, 2, '답은 한 번만 간다');
		assert.equal(agent.sent[1].text, '[질문 답변]\n- 상자는? → 1. 둥근 상자\n- 나무는? → 1. 소나무, 3. 벚나무 / 덧붙임: 키 작은 것으로');
		const answered = await cardOf(session);
		assert.deepEqual(answered.picks, [{ id: '1', values: ['1'] }, { id: '2', values: ['1', '3'], text: '키 작은 것으로' }]);
		assert.deepEqual(await core.getPendingQuestions(), []);
		await agent.reply('꾸몄습니다.');
		await untilSettled(core, session.id);
	});

	test('답에 붙인 그림은 저장해 그 경로를 답 끝에 적고, 그림만 붙여도 답이 된다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '그림 답' });
		await core.sendMessage(session.id, '화면을 고쳐 주세요', []);
		const agent = hub.agentFor(session.id);
		const attachments = [{ name: '표시한 화면.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
		for (const [pick, expected] of [
			[{ id: '1', values: ['2'], text: '여기 ' }, /^2\. 목록\n덧붙임: 여기\n첨부 파일: (.+\.png)$/],
			[{ id: '1', values: [] }, /^첨부 파일: (.+\.png)$/],
		]) {
			await agent.reply('질문: 어떤 화면으로 할까요?\n1. 카드\n2. 목록');
			await untilSettled(core, session.id);
			await core.answerQuestion(session.id, (await cardOf(session)).id, [{ ...pick, attachments }]);
			const [, file] = agent.sent.at(-1).text.match(expected) ?? assert.fail(agent.sent.at(-1).text);
			assert.equal((await readFile(file)).toString('base64'), attachments[0].data);
			assert.equal(JSON.stringify((await cardOf(session)).picks).includes(attachments[0].data), false, '그림 내용은 기록에 남기지 않는다');
			const kept = await readdir(dirname(file));
			await core.answerQuestion(session.id, (await cardOf(session)).id, [{ ...pick, attachments }]);
			assert.deepEqual(await readdir(dirname(file)), kept, '이미 답한 질문에 다시 보낸 첨부는 저장하지 않는다');
		}
		await agent.reply('고쳤습니다.');
		await untilSettled(core, session.id);
	});

	test('질문 하나에서 여러 개를 고르면 고른 것을 모두 보낸다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'codex', name: '기능 고르기' });
		await core.sendMessage(session.id, '기능을 정해 주세요', []);
		const agent = hub.agentFor(session.id);
		assert.match(agent.options.instructions, /질문\(여러 개\)/, 'Codex 도 질문하는 방법을 안다');
		await agent.reply('질문: 상자와 나무를 골라 주세요\n1. 상자\n2. 나무\n3. 돌');
		await untilSettled(core, session.id);
		await core.answerQuestion(session.id, (await cardOf(session)).id, [{ id: '1', values: ['1', '2'] }]);
		assert.equal(agent.sent.at(-1).text, '1. 상자, 2. 나무');
		await agent.reply('골랐습니다.');
		await untilSettled(core, session.id);
	});

	test('질문 도구로 물은 여러 질문을 모두 보이고, 질문마다 답을 돌려준다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '질문 도구 여럿' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const input = {
			questions: [
				{ question: '상자는?', header: '상자', options: [{ label: '둥근 상자', description: '![둥근](<C:/s/round.png>) 부드러움' }, { label: '네모 상자', preview: '+--+\n|  |\n+--+' }] },
				{ question: '나무는?', header: '나무', multiSelect: true, options: [{ label: '소나무' }, { label: '참나무' }, { label: '벚나무' }] },
			],
		};
		agent.requestPermission('ask-2', 'AskUserQuestion', input);
		const card = await until(() => cardOf(session), '질문 카드');
		assert.deepEqual(questionItems(card).map(item => [item.title, !!item.multiple, item.options.length]), [['상자는?', false, 2], ['나무는?', true, 3]]);
		assert.deepEqual([card.items[0].options[0].image, card.items[0].options[0].description, card.items[0].options[1].preview], ['C:/s/round.png', '부드러움', '+--+\n|  |\n+--+']);
		await core.answerQuestion(session.id, card.id, [{ id: '1', values: ['네모 상자'] }, { id: '2', values: ['소나무', '벚나무'] }]);
		assert.deepEqual(agent.permissionAnswers.map(answer => answer.updatedInput.answers), [{ '상자는?': '네모 상자', '나무는?': '소나무, 벚나무' }]);
		await agent.reply('정했습니다.');
		await untilSettled(core, session.id);
	});

	test('선택지 이름이 숫자면 번호를 겹쳐 쓰지 않고 이름만 돌려준다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '숫자 이름' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.requestPermission('ask-3', 'AskUserQuestion', { questions: [{ question: '도우미 수는?', multiSelect: true, options: [{ label: '2' }, { label: '4' }, { label: '8' }] }] });
		const card = await until(() => cardOf(session), '질문 카드');
		await core.answerQuestion(session.id, card.id, [{ id: '1', values: ['4', '8'] }]);
		assert.deepEqual(agent.permissionAnswers.map(answer => answer.updatedInput.answers), [{ '도우미 수는?': '4, 8' }]);
		await agent.reply('정했습니다.');
		await untilSettled(core, session.id);
	});

	const ask = async (session, agent, text) => {
		await agent.reply(text);
		await untilSettled(hub.core, session.id);
		return cardOf(session);
	};
	/** 앞 카드를 연 채 뒤 카드가 하나 더 생긴 세션. 질문을 연 뒤에도 하던 차례가 있던 옛 상태를 만든다. */
	const twoCards = async (name, kind = 'claude') => {
		const session = await hub.core.createSession({ kind, name });
		await hub.core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const first = await ask(session, agent, '질문: 씬 방식은?\n1. 유지\n2. 옮김');
		hub.core.runtimes.get(session.id).state = 'busy';
		const second = await ask(session, agent, '질문: 서밋할지?\n1. 지금\n2. 나중');
		return { session, agent, first, second };
	};

	test('카드가 여럿이면 모두 답한 뒤 한 번에 넘기고, 그 전에는 일을 시작하지 않는다', async () => {
		const { core } = hub;
		const { session, agent, first, second } = await twoCards('카드 두 장');
		await core.answerQuestion(session.id, first.id, '2');
		assert.equal(agent.sent.length, 1, '남은 질문이 있으면 넘기지 않는다');
		assert.equal(core.runtimes.get(session.id).state, 'awake');
		const [left] = await core.getPendingQuestions();
		assert.deepEqual([left.entry.id, left.answered], [second.id, 1]);
		await core.answerQuestion(session.id, second.id, [{ id: '1', values: [], text: '씬 구조 변경 후' }]);
		assert.deepEqual(agent.sent.slice(1).map(item => item.text), ['[질문 답변]\n- 씬 방식은? → 2. 옮김\n- 서밋할지? → 씬 구조 변경 후']);
		await agent.reply('옮깁니다.');
		await untilSettled(core, session.id);
	});

	test('답을 하나 해 둔 채 대화에 글을 쓰면 그 답과 글이 함께 간다', async () => {
		const { core } = hub;
		const { session, agent, first } = await twoCards('답하고 글 쓰기');
		await core.answerQuestion(session.id, first.id, '1');
		await core.sendMessage(session.id, '서밋은 내일', []);
		assert.equal(agent.sent.at(-1).text, '[질문 답변]\n- 씬 방식은? → 1. 유지\n\n서밋은 내일');
		assert.deepEqual(await core.getPendingQuestions(), []);
		await agent.reply('내일 합니다.');
		await untilSettled(core, session.id);
	});

	test('같은 질문을 다시 물으면 앞 카드는 닫는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '다시 묻기' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const first = await ask(session, agent, '질문: 씬 방식은?\n1. 유지\n2. 옮김');
		core.runtimes.get(session.id).state = 'busy';
		const second = await ask(session, agent, '질문: 서밋할지?\n1. 지금\n2. 나중\n질문: 씬  방식은?\n1. 유지\n2. 옮김');
		assert.deepEqual((await core.getPendingQuestions()).map(item => item.entry.id), [second.id]);
		assert.match((await core.getHistory(session.id)).find(entry => entry.id === first.id).answer, /다시 물었습니다/);
		await core.answerQuestion(session.id, second.id, [{ id: '1', values: ['1'] }, { id: '2', values: ['2'] }]);
		await agent.reply('합니다.');
		await untilSettled(core, session.id);
	});

	for (const kind of ['claude', 'codex']) {
		test(`질문이 열려 있으면 다른 세션의 글은 답 뒤에 넘긴다 (${kind})`, async () => {
			const { core } = hub;
			const session = await core.createSession({ kind, name: '리뷰 기다림 ' + kind });
			const peer = await core.createSession({ kind: 'claude', name: '보낸 세션 ' + kind });
			await core.sendMessage(session.id, '정해 주세요', []);
			const agent = hub.agentFor(session.id);
			const card = await ask(session, agent, '질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽');
			await core.sendBetweenSessions(peer.id, session.id, '리뷰 통과');
			assert.equal(agent.sent.length, 1);
			await core.answerQuestion(session.id, card.id, '1');
			assert.equal(agent.sent.at(-1).text, '1. 왼쪽');
			await agent.reply('왼쪽으로 했습니다.');
			await until(() => /리뷰 통과/.test(agent.sent.at(-1).text), '줄 선 세션 글');
			assert.equal(agent.sent.length, 3);
			await agent.reply('확인했습니다.');
			await untilSettled(core, session.id);
		});
	}

	test('질문 도구의 카드는 바로 넘어가므로 기다릴 카드 수에 넣지 않는다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '섞인 카드' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const text = await ask(session, agent, '질문: 씬 방식은?\n1. 유지\n2. 옮김');
		agent.emit({ type: 'turn-start' });
		agent.requestPermission('ask-mix', 'AskUserQuestion', { questions: [{ question: '상자는?', options: [{ label: '둥근 것' }, { label: '네모난 것' }] }] });
		await until(async () => (await core.getPendingQuestions()).length === 2, '카드 둘');
		assert.deepEqual((await core.getPendingQuestions()).map(item => item.cards), [1, undefined]);
		await core.answerQuestion(session.id, text.id, '1');
		await core.answerQuestion(session.id, (await core.getPendingQuestions())[0].entry.id, '둥근 것');
		await agent.reply('합니다.');
		await untilSettled(core, session.id);
	});

	test('질문을 기다리는 동안 글이 여럿 와도 줄 세웠다고 한 번만 알린다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '알림 한 번' });
		const peer = await core.createSession({ kind: 'claude', name: '여러 번 보낸 세션' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const card = await ask(session, agent, '질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽');
		for (const text of ['소식 하나', '소식 둘', '소식 셋']) { await core.sendBetweenSessions(peer.id, session.id, text); }
		assert.equal((await core.getHistory(session.id)).filter(entry => entry.type === 'notice' && /줄 세웠/.test(entry.text)).length, 1);
		await core.answerQuestion(session.id, card.id, '1');
		for (let turn = 0; turn < 4 && core.runtimes.get(session.id).state === 'busy'; turn++) { await agent.reply('확인'); await new Promise(done => setTimeout(done, 30)); }
		assert.ok(agent.sent.some(item => /소식 셋/.test(item.text)));
		await untilSettled(core, session.id);
	});

	test('다시 물은 카드는 선택지가 같은 질문만 앞 카드를 가리킨다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '이어받기' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		const first = await ask(session, agent, '질문: 씬 방식은?\n1. 유지\n2. 옮김\n질문: 서밋할지?\n1. 지금\n2. 나중');
		agent.emit({ type: 'turn-start' });
		const second = await ask(session, agent, '질문: 서밋할지?\n1. 나중\n2. 지금\n질문: 씬 방식은?\n1. 유지\n2. 옮김');
		assert.deepEqual(second.items.map(item => item.before), [undefined, [first.id, '1']]);
		await core.answerQuestion(session.id, second.id, [{ id: '1', values: ['1'] }, { id: '2', values: ['2'] }]);
		await agent.reply('합니다.');
		await untilSettled(core, session.id);
	});

	for (const kind of ['claude', 'codex']) {
		test(`답을 기다리며 줄 선 글은 답의 차례를 멈춰도 남는다 (${kind})`, async () => {
			const { core } = hub;
			const session = await core.createSession({ kind, name: '멈춰도 남음 ' + kind });
			const peer = await core.createSession({ kind: 'claude', name: '보낸 세션 ' + kind });
			await core.sendMessage(session.id, '정해 주세요', []);
			const agent = hub.agentFor(session.id);
			const card = await ask(session, agent, '질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽');
			await core.sendBetweenSessions(peer.id, session.id, '리뷰 통과');
			await core.broadcast([session.id], '문서도 고쳐 주세요');
			await core.answerQuestion(session.id, card.id, '1');
			await core.interrupt(session.id);
			await until(() => /리뷰 통과/.test(agent.sent.at(-1).text), '줄 선 세션 글');
			await agent.reply('확인했습니다.');
			await until(() => /문서도/.test(agent.sent.at(-1).text), '줄 선 관리창 지시');
			await agent.reply('고쳤습니다.');
			await untilSettled(core, session.id);
		});

		test(`카드 답과 대화창 글이 한꺼번에 처리돼도 답은 한 번만 간다 (${kind})`, async () => {
			const { core } = hub;
			const session = await core.createSession({ kind, name: '한꺼번에 ' + kind });
			await core.sendMessage(session.id, '정해 주세요', []);
			const agent = hub.agentFor(session.id);
			const card = await ask(session, agent, '질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽');
			const runtime = core.runtimes.get(session.id);
			runtime.taskQueue = runtime.taskQueue.then(() => new Promise(resolve => setTimeout(resolve, 20)));
			const answered = core.answerQuestion(session.id, card.id, '왼쪽이요');
			await new Promise(resolve => setTimeout(resolve, 2)); // 둘 다 일감 기록이 끝나기를 기다린다
			await Promise.all([answered, core.sendMessage(session.id, '색은 파랑', [])]);
			for (let i = 0; i < 3 && core.runtimes.get(session.id).state === 'busy'; i++) { await agent.reply('했습니다.'); await new Promise(resolve => setTimeout(resolve, 20)); }
			assert.equal(agent.sent.map(item => item.text).join('\n').split('왼쪽이요').length - 1, 1);
			await untilSettled(core, session.id);
		});
	}

	test('대화창 글을 넘기지 못하면 함께 넘기려던 답은 다음 글과 함께 간다', async () => {
		const { core } = hub;
		const { session, agent, first } = await twoCards('넘기지 못한 답');
		await core.answerQuestion(session.id, first.id, '1');
		agent.stop();
		const target = core.runtimes.get(session.id);
		await until(() => !target.process, '프로세스가 끝남');
		const live = core.liveProcesses;
		core.liveProcesses = () => Infinity;
		await assert.rejects(core.sendMessage(session.id, '서밋은 내일', []));
		core.liveProcesses = live;
		await core.sendMessage(session.id, '서밋은 내일', []);
		assert.equal(hub.agentFor(session.id).sent.at(-1).text, '[질문 답변]\n- 씬 방식은? → 1. 유지\n\n서밋은 내일');
		await hub.agentFor(session.id).reply('내일 합니다.');
		await untilSettled(core, session.id);
	});

	test('질문 도구로 물은 채 차례가 끊겨도 답할 수 있다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '끊긴 질문' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		agent.requestPermission('ask-9', 'AskUserQuestion', { questions: [{ question: '상자는?', options: [{ label: '둥근 것' }, { label: '네모난 것' }] }] });
		const card = await until(() => cardOf(session), '질문 카드');
		await core.interrupt(session.id);
		agent.emit({ type: 'turn-end', ok: false });
		await untilSettled(core, session.id);
		assert.deepEqual((await core.getPendingQuestions()).map(item => item.entry.id), [card.id]);
		await core.answerQuestion(session.id, card.id, [{ id: '1', values: ['둥근 것'] }]);
		assert.deepEqual(agent.permissionAnswers, []);
		assert.match(agent.sent.at(-1).text, /둥근 것/);
		await agent.reply('둥근 것으로 합니다.');
		await untilSettled(core, session.id);
	});

	test('답을 기다리는 동안 압축해도 질문은 열려 있고, 그 뒤에 고른 답이 간다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '압축 뒤 답' });
		await core.sendMessage(session.id, '정해 주세요', []);
		const agent = hub.agentFor(session.id);
		await agent.reply('질문: 어느 쪽?\n1. 왼쪽\n2. 오른쪽');
		await untilSettled(core, session.id);
		await core.sendMessage(session.id, '/compact', []);
		agent.emit({ type: 'compacted', trigger: 'manual', preTokens: 460000 });
		agent.emit({ type: 'turn-end', ok: true });
		await untilSettled(core, session.id);
		await core.answerQuestion(session.id, (await cardOf(session)).id, [{ id: '1', values: ['1'] }]);
		assert.deepEqual(agent.sent.slice(1).map(item => item.text), ['/compact', '1. 왼쪽']);
		await agent.reply('왼쪽으로 합니다.');
		await untilSettled(core, session.id);
	});

	test('도우미와 리뷰어도 질문하는 방법을 안다', async () => {
		const { core } = hub;
		const session = await core.createSession({ kind: 'claude', name: '검토 담당' });
		await core.updateSession(session.id, { reviewer: { role: '코드 리뷰어', scope: '커밋 전' } });
		await core.sendMessage(session.id, '검토해 주세요', []);
		assert.match(hub.agentFor(session.id).options.instructions, /질문\(여러 개\)/);
		await hub.agentFor(session.id).reply('검토했습니다.');
		await untilSettled(core, session.id);
	});
});
