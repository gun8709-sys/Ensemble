/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findMarkdownLinks, isAutoReadablePath } from './markdownPaths.js';
import { IQuestionOption } from './sessionHub.js';

// 에이전트 질문 규약.
//
//   질문: 어떤 화면 배치로 진행할까요?
//   1. 목록과 상세를 좌우로 배치
//   2. 상세를 별도 탭으로 열기
//
// Jira 배정 세션은 첫 줄을 "[이슈키] 질문: …" 으로 시작한다. 선택지는 없어도 된다(자유 답변).
// 메시지는 마지막 선택지에서 끝나야 한다. 뒤에 다른 글이 이어지면 질문으로 보지 않는다.
// 그래야 일반 진행 보고의 숫자 목록을 질문으로 오인하지 않는다.

export interface IParsedQuestion {
	readonly issueKey: string | undefined;
	readonly title: string;
	readonly detail: string | undefined;
	readonly options: IQuestionOption[];
}

const QUESTION_LINE = /^(?:\[([A-Za-z][A-Za-z0-9_]*-\d+)\]\s*)?질문\s*[:：]\s*(.+)$/;
const OPTION_LINE = /^(\d{1,2})[.)]\s+(.+)$/;

/** 모든 에이전트에게 주는 공통 지시. 생성·재개·인계되는 세션이 같은 규약을 쓰게 한다. */
export function agentQuestionInstructions(issueKey: string | undefined): string {
	const head = issueKey ? `[${issueKey}] 질문: <질문 내용>` : '질문: <질문 내용>';
	return [
		'사용자의 결정이 필요하면 아래 형식으로 묻고, 그 메시지는 거기서 끝내세요.',
		'',
		head,
		'1. <선택지>',
		'2. <선택지>',
		'',
		'- 선택지는 필요한 수만큼 쓰고, 자유 답변만 필요하면 선택지 없이 질문 줄만 씁니다.',
		'- 화면 시안처럼 이미지를 보고 골라야 하면 선택지 줄 끝에 이미지를 붙입니다 (예: 1. 시안 A ![시안 A](<C:/작업 폴더/시안-a.png>)). 관리창과 휴대폰에 이미지와 고르기 버튼이 짝지어 보입니다. 이미지는 절대 경로로 쓰고 < > 로 감쌉니다.',
		'- 마지막 선택지 뒤에는 아무 글도 덧붙이지 않습니다. 전송 후기나 안내 문구도 쓰지 않습니다.',
		'- 진행 보고에서는 이 형식을 쓰지 않습니다.',
	].join('\n');
}

/** 글에서 첫 마크다운 이미지의 경로와, 그 이미지를 뺀 글. 공백 든 절대 경로·꺾쇠·%20·file: 를 읽는다 (markdownPaths.ts). */
function takeImage(text: string): { image: string | undefined; rest: string } {
	const link = findMarkdownLinks(text).find(candidate => candidate.image);
	if (!link) {
		return { image: undefined, rest: text };
	}
	// 그림은 카드에 저절로 그려진다. 웹 주소(https), 드라이브 경로, 상대 경로(엔진이 작업 폴더 기준으로 푼다)만 쓰고,
	// UNC·//서버·file://서버 처럼 SMB 로 읽히는 경로는 버린다 (로그인 정보 유출).
	const target = link.target.trim();
	const relative = !!target && !/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[\\/]/.test(target);
	const image = link.localPath !== undefined
		? (isAutoReadablePath(link.localPath) ? link.localPath : undefined)
		: (/^https?:\/\//i.test(target) || relative ? target : undefined);
	return { image, rest: text.slice(0, link.start) + text.slice(link.end) };
}

/**
 * 에이전트의 마지막 메시지가 질문 규약을 따르면 질문으로 해석한다.
 * 규약에 맞지 않으면 undefined 를 돌려준다.
 */
export function parseAgentQuestion(text: string): IParsedQuestion | undefined {
	const lines = text.replace(/\r\n/g, '\n').split('\n').map(line => line.trimEnd());
	while (lines.length && !lines[lines.length - 1].trim()) {
		lines.pop();
	}
	let questionIndex = -1;
	let match: RegExpExecArray | null = null;
	for (let i = lines.length - 1; i >= 0; i--) {
		const candidate = QUESTION_LINE.exec(lines[i].trim().replace(/^\*\*|\*\*$/g, '').replace(/^#+\s*/, ''));
		if (candidate) {
			questionIndex = i;
			match = candidate;
			break;
		}
	}
	if (!match) {
		return undefined;
	}

	const detailLines: string[] = [];
	const options: IQuestionOption[] = [];
	let expected = 1;
	for (let i = questionIndex + 1; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line) {
			continue;
		}
		const option = OPTION_LINE.exec(line);
		if (option && Number(option[1]) === expected) {
			const { image, rest } = takeImage(option[2]);
			const label = rest.replace(/s{2,}/g, ' ').trim();
			options.push({ label: label || `선택지 ${expected}`, value: String(expected), image });
			expected++;
			continue;
		}
		if (options.length) {
			// 선택지 줄에 딸린 이미지 참조는 그 선택지에 붙인다.
			const { image, rest } = takeImage(line);
			if (image && !rest.trim()) {
				const last = options[options.length - 1];
				options[options.length - 1] = { ...last, image: last.image ?? image };
				continue;
			}
			// 마지막 선택지 뒤에 다른 글이 있으면 질문이 아니다.
			return undefined;
		}
		detailLines.push(line);
	}

	// 선택지가 없는 자유 답변 질문은 질문 줄이 메시지의 끝 근처여야 한다.
	if (!options.length && detailLines.length > 3) {
		return undefined;
	}
	if (options.length === 1) {
		return undefined;
	}
	return {
		issueKey: match[1],
		title: match[2].trim(),
		detail: detailLines.length ? detailLines.join('\n') : undefined,
		options,
	};
}
