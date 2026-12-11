/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 마크다운 글 속 링크·이미지가 가리키는 PC 파일 경로.
// 에이전트는 `![화면](C:\Users\me\My Projects\a.png)` 처럼 공백이 든 절대 경로를 꺾쇠 없이 자주 쓴다.
// CommonMark 는 이런 대상을 링크로 읽지 못하므로(공백에서 끝난다) 관리창·보고·질문 카드가 같은 규칙으로 읽는다.
//
//   1. `(<경로>)`              꺾쇠로 감싼 대상. 공백이 있어도 된다 (CommonMark 표준)
//   2. `(C:\a b\c.png)`         꺾쇠 없는 로컬 절대 경로(드라이브·UNC·file:)는 줄 안에서 괄호 짝이 맞는 첫 `)` 까지 통째로 경로다.
//                              `Program Files (x86)` 처럼 짝 맞는 괄호도 된다. 끝의 ` "제목"`·` '제목'` 은 제목으로 뗀다
//   3. 그 밖(웹 주소·상대 경로)  CommonMark 대로 공백 앞까지
// 로컬 경로의 %XX 는 풀어 읽는다 (C:/a%20b.png → C:/a b.png, file:///C:/a%20b.png → C:/a b.png).

/** 글 속 마크다운 링크·이미지 하나. */
export interface IMarkdownLink {
	/** `!`(이미지) 또는 `[` 의 위치 */
	readonly start: number;
	/** 닫는 `)` 바로 뒤 */
	readonly end: number;
	readonly image: boolean;
	/** `[` 와 `]` 사이 글 */
	readonly label: string;
	/** 대상 원문 (꺾쇠는 벗김) */
	readonly target: string;
	/** 대상이 로컬 파일이면 그 경로 (%XX·file: 를 푼 것), 아니면 undefined */
	readonly localPath: string | undefined;
	/** `"제목"` 원문 (따옴표 포함), 없으면 undefined */
	readonly title: string | undefined;
	/** `(` 의 위치 */
	readonly targetStart: number;
}

const LOCAL_START = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|file:)/i;

/** 드라이브(C:\, C:/)·UNC(\\server)·file: 로 시작하는지. */
export function looksLocalPath(value: string): boolean {
	return LOCAL_START.test(value.trim());
}

function decodePercent(value: string): string {
	if (!/%[0-9A-Fa-f]{2}/.test(value)) {
		return value;
	}
	try {
		return decodeURIComponent(value);
	} catch {
		return value; // 낱개 % 가 든 진짜 파일 이름
	}
}

/**
 * 링크·이미지 대상을 PC 경로로 바꾼다. 로컬 파일이 아니면 undefined.
 * 마크다운 처리기가 %XX 로 바꿔 둔 대상(C:%5Ca%20b.png)도 받는다.
 */
export function toLocalPath(href: string | undefined): string | undefined {
	if (!href) {
		return undefined;
	}
	let value = href.trim();
	if (value.startsWith('<') && value.endsWith('>')) {
		value = value.slice(1, -1).trim();
	}
	if (/^file:/i.test(value)) {
		const rest = value.replace(/^file:/i, '');
		if (/^\/\/[^/]/.test(rest) || /^\/{4,}[^/]/.test(rest)) {
			// file://server/share/a.png, file:////server/share/a.png(옛 꼴) → \\server\share\a.png
			const unc = decodePercent(rest.replace(/^\/+/, ''));
			return `\\\\${unc.replace(/\//g, '\\')}`;
		}
		const path = decodePercent(rest.replace(/^\/+/, '/'));
		// file:///C:/a.png → C:/a.png, file:///home/a.png → /home/a.png
		return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
	}
	const decoded = decodePercent(value);
	return /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s])/.test(decoded) ? decoded : undefined;
}

/**
 * 화면이 저절로 읽거나(이미지 미리 보기) 엔진이 저절로 stat 해도 되는 경로인지.
 * Windows 에서는 드라이브 문자 절대 경로만 된다. UNC(\\서버), //서버, file://서버 와 /로 시작하는 꼴은
 * 읽는 순간 SMB 연결이 열려 로그인 정보(NTLM)가 새어 나갈 수 있어 막는다 (사용자가 누르지 않아도 그림은 저절로 읽힌다).
 */
export function isAutoReadablePath(path: string | undefined, windows = true): path is string {
	if (!path || /^[\\/]{2}/.test(path) || /[\r\n\0]/.test(path)) {
		return false;
	}
	return windows ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith('/');
}

/** 링크를 눌렀을 때 기본 앱으로 바로 열어도 되는 파일 (문서·그림·소리·영상). 나머지(실행 파일·스크립트·바로 가기 등)는 폴더에서 보여 준다. */
const OPENABLE = new Set([
	'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tif', 'tiff',
	'mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'wmv',
	'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac',
	'pdf', 'md', 'markdown', 'txt', 'log', 'json', 'csv', 'tsv', 'xml', 'yaml', 'yml',
	'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'hwp', 'hwpx',
]);

/** 눌러서 기본 앱으로 열어도 되는 파일인지 (확장자 허용 목록). */
export function isOpenableFile(path: string): boolean {
	const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot > 0 && OPENABLE.has(name.slice(dot + 1).toLowerCase());
}

const TITLE_AT_END =/^([\s\S]*?)\s+("[^"\n]*"|'[^'\n]*')\s*$/;

/** `(` 뒤부터 대상·제목·`)` 를 읽는다. 링크 꼴이 아니면 undefined. */
function readDestination(text: string, open: number): { target: string; title: string | undefined; end: number } | undefined {
	let i = open + 1;
	while (text[i] === ' ' || text[i] === '\t') {
		i++;
	}
	const readTitleAndClose = (from: number, target: string) => {
		const rest = /^[ \t]*(?:("[^"\n]*"|'[^'\n]*')[ \t]*)?\)/.exec(text.slice(from));
		return rest ? { target, title: rest[1], end: from + rest[0].length } : undefined;
	};
	if (text[i] === '<') {
		const close = text.indexOf('>', i + 1);
		if (close < 0 || text.slice(i + 1, close).includes('\n')) {
			return undefined;
		}
		return readTitleAndClose(close + 1, text.slice(i + 1, close));
	}
	if (looksLocalPath(text.slice(i, i + 8))) {
		// 로컬 절대 경로: 줄 안에서 괄호 짝이 맞는 첫 ) 까지가 대상(과 제목)이다.
		let depth = 0;
		for (let j = i; j < text.length; j++) {
			const c = text[j];
			if (c === '\n' || c === '\r') {
				return undefined;
			}
			if (c === '(') {
				depth++;
			} else if (c === ')') {
				if (depth === 0) {
					const inner = text.slice(i, j);
					const titled = TITLE_AT_END.exec(inner);
					const target = (titled ? titled[1] : inner).trimEnd();
					return target ? { target, title: titled?.[2], end: j + 1 } : undefined;
				}
				depth--;
			}
		}
		return undefined;
	}
	// 그 밖: CommonMark 대로 공백 앞까지 (짝 맞는 괄호는 대상에 든다).
	let depth = 0;
	let j = i;
	for (; j < text.length; j++) {
		const c = text[j];
		if (/\s/.test(c)) {
			break;
		}
		if (c === '(') {
			depth++;
		} else if (c === ')') {
			if (depth === 0) {
				break;
			}
			depth--;
		}
	}
	return readTitleAndClose(j, text.slice(i, j));
}

/** 글 속 마크다운 링크·이미지를 나온 순서대로 찾는다 (코드 블록을 가리지 않는다). */
export function findMarkdownLinks(text: string): IMarkdownLink[] {
	const links: IMarkdownLink[] = [];
	let from = 0;
	let lastEnd = 0; // 앞 링크 안의 [ 를 다시 쓰지 않는다
	for (; ;) {
		const close = text.indexOf('](', from);
		if (close < 0) {
			break;
		}
		const open = text.lastIndexOf('[', close);
		const label = open >= 0 ? text.slice(open + 1, close) : '';
		if (open < 0 || open < lastEnd || /[\]\n]/.test(label)) {
			from = close + 2;
			continue;
		}
		const destination = readDestination(text, close + 1);
		if (!destination) {
			from = close + 2;
			continue;
		}
		const image = open > 0 && text[open - 1] === '!';
		links.push({
			start: image ? open - 1 : open,
			end: destination.end,
			image,
			label,
			target: destination.target,
			localPath: toLocalPath(destination.target),
			title: destination.title,
			targetStart: close + 1,
		});
		lastEnd = destination.end;
		from = destination.end;
	}
	return links;
}

/** 꺾쇠 대상 안에 쓸 수 있게 \ < > 를 감춘다 (CommonMark 역슬래시 이스케이프). */
function escapeAngleTarget(value: string): string {
	return value.replace(/[\\<>]/g, ch => `\\${ch}`);
}

function rewriteSegment(segment: string): string {
	const links = findMarkdownLinks(segment).filter(link => link.localPath);
	if (!links.length) {
		return segment;
	}
	let out = '';
	let at = 0;
	for (const link of links) {
		out += segment.slice(at, link.targetStart);
		out += `(<${escapeAngleTarget(link.target)}>${link.title ? ` ${link.title}` : ''})`;
		at = link.end;
	}
	return out + segment.slice(at);
}

/** 한 줄에서 인라인 코드(`…`)가 아닌 부분만 바꾼다. */
function rewriteLine(line: string): string {
	let out = '';
	let at = 0;
	for (; ;) {
		const tick = line.indexOf('`', at);
		if (tick < 0) {
			return out + rewriteSegment(line.slice(at));
		}
		let run = tick;
		while (line[run] === '`') {
			run++;
		}
		const fence = line.slice(tick, run);
		const closing = line.indexOf(fence, run);
		if (closing < 0) {
			return out + rewriteSegment(line.slice(at));
		}
		out += rewriteSegment(line.slice(at, tick)) + line.slice(tick, closing + fence.length);
		at = closing + fence.length;
	}
}

/**
 * 마크다운 글에서 로컬 파일을 가리키는 링크·이미지 대상을 CommonMark 가 읽는 꺾쇠 꼴로 바꾼다.
 * `![a](C:\x y\b.png)` → `![a](<C:\\x y\\b.png>)`. 코드 블록·인라인 코드 안은 그대로 둔다.
 */
export function normalizeLocalLinks(markdown: string): string {
	if (!markdown.includes('](')) {
		return markdown;
	}
	const lines = markdown.split('\n');
	let fence: string | undefined;
	for (let i = 0; i < lines.length; i++) {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !lines[i].trim().slice(marker[1].length).trim()) {
				fence = undefined;
			}
			continue;
		}
		if (marker) {
			fence = marker[1];
			continue;
		}
		if (/^(?: {4}|\t)/.test(lines[i])) {
			continue; // 들여쓴 코드 블록
		}
		lines[i] = rewriteLine(lines[i]);
	}
	return lines.join('\n');
}
