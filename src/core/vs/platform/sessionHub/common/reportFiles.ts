/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 에이전트 보고에 딸린 파일(보고서·이미지·영상).
// 파일은 복사하지 않는다. 보고에는 원본의 경로와 크기·수정 시각만 남기고, 볼 때 원본을 읽는다.

import { findMarkdownLinks, looksLocalPath, toLocalPath } from './markdownPaths.js';

/**
 * 보고 파일의 종류. 관리창은 종류에 따라 이미지·영상 재생기·문서 미리보기로 보여 준다.
 * file 은 미리 볼 수 없는 그 밖의 파일(APK·ZIP 등)이다. 마크다운 링크로 콕 집어 올린 것만 붙이고, 받기만 한다.
 */
export type ReportFileKind = 'image' | 'video' | 'audio' | 'document' | 'file';

/** 보고에 딸린 원본 파일 하나. */
export interface IReportFile {
	/** PC 의 원본 경로. 휴대폰에는 보내지 않는다. */
	readonly path: string;
	readonly name: string;
	readonly kind: ReportFileKind;
	readonly size: number;
	/** 보고할 때의 수정 시각. 휴대폰이 받아 둔 사본이 최신인지 가린다. */
	readonly mtime: number;
}

const KINDS: Record<string, ReportFileKind> = {
	png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image',
	mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
	mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio',
	md: 'document', markdown: 'document', html: 'document', htm: 'document', pdf: 'document', txt: 'document', csv: 'document', log: 'document',
};

/** 문서 가운데 글자로 읽어 미리 보여 줄 수 있는 것. */
const TEXT_DOCUMENTS = new Set(['md', 'markdown', 'txt', 'csv', 'log']);

/** 한 보고에 붙이는 파일 수 상한. */
export const MAX_REPORT_FILES = 40;

const EXTENSIONS = Object.keys(KINDS).join('|');
// 확장자 뒤에 글자·숫자가 이어지면 파일 이름이 아니다 (예: .mdx, .pngs).
const END = `\\.(?:${EXTENSIONS})(?![\\w])`;
const BACKTICK = /`([^`\n]+)`/g;
const FILE_URI = new RegExp(`file:\\/\\/\\/?[^\\s)>"'\`]+?${END}`, 'gi');
const WINDOWS_PATH = new RegExp(`(?<![\\w/\\\\])[A-Za-z]:[\\\\/][^\\s"'\`<>|*?]*?${END}`, 'gi');
const POSIX_PATH = new RegExp(`(?<![\\w.:/\\\\-])/(?:[\\w.@+-]+/)+[\\w.@+-]+?${END}`, 'gi');

function extensionOf(path: string): string {
	const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 미리 볼 수 있는 형식이면 그 종류를, 아니면 undefined. */
export function reportFileKind(path: string): ReportFileKind | undefined {
	return KINDS[extensionOf(path)];
}

/** 붙인 파일의 종류. 미리 볼 수 없는 형식은 file (받기만 한다). */
export function attachedFileKind(path: string): ReportFileKind {
	return KINDS[extensionOf(path)] ?? 'file';
}

/** 에이전트가 쓰는 보고서 형식. 이름의 낱말로는 거르지 않는다. */
const REPORT_LIKE = new Set(['md', 'markdown', 'html', 'htm', 'pdf']);

/** 비밀이 든 폴더 (그 안의 것은 붙이지 않는다). */
const SECRET_FOLDERS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', 'user data']);

/**
 * 비밀이 든 것으로 보이는 파일. 링크로 집어도 붙이지 않는다 (휴대폰·보고로 새지 않게).
 * 열쇠·인증서·로그인 정보(AI 도구 자신의 것 포함)·환경 변수 파일, 그런 것이 든 폴더, 브라우저 프로필,
 * 앙상블 자료 폴더(페어링·중계 비밀) — 단 세션 작업 폴더·임시 폴더·첨부는 일한 결과물이라 붙인다.
 */
export function looksSecret(path: string): boolean {
	// '.'·'..' 마디를 먼저 풀어, workspaces/../../mobile 처럼 빠져나가는 경로도 실제 자리로 본다.
	const parts: string[] = [];
	for (const part of path.toLowerCase().split(/[\\/]+/)) {
		if (part === '..') {
			parts.pop();
		} else if (part !== '.') {
			parts.push(part);
		}
	}
	const name = parts[parts.length - 1] ?? '';
	const joined = parts.join('/');
	if (parts.some(part => SECRET_FOLDERS.has(part)) || joined.includes('.ensemble/keys') || joined.includes('.config/gh/') || joined.includes('firefox/profiles/')) {
		return true;
	}
	const ensemble = /(^|\/)appdata\/roaming\/ensemble\//.exec(joined);
	if (ensemble && !/^sessionhub\/(workspaces|scratch|attachments)\//.test(joined.slice(ensemble.index + ensemble[0].length))) {
		return true;
	}
	return /^\.env(\..*)?$/.test(name) || /^id_[a-z0-9]+$/.test(name) || /\.(pem|key|p12|pfx|keystore|jks|kdbx)$/.test(name)
		|| name === 'auth.json' || name === '.npmrc' || name === 'login data'
		// 이름에 든 낱말로 거르는 것은 그림·영상·소리와 보고서 형식에는 하지 않는다 (cookie.png, token-usage.md 같은 결과물을 막지 않게).
		|| (!REPORT_LIKE.has(extensionOf(name)) && !/^(image|video|audio)$/.test(KINDS[extensionOf(name)] ?? '') && /credential|secret|token|cookie|password|passwd/.test(name));
}

/**
 * 링크로 집어도 붙이지 않는 코드·설정 파일. 에이전트가 마무리 글에서 고친 코드를 링크로 자주 걸어,
 * 붙이면 대화·보고에 코드 파일이 줄줄이 붙는다. 받을 결과물(APK·ZIP·그 밖의 형식)만 붙인다.
 */
const CODE_EXTENSIONS = new Set([
	'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'java', 'kt', 'kts', 'cs', 'cpp', 'cc', 'cxx', 'c', 'h', 'hh', 'hpp', 'inl', 'm', 'mm',
	'py', 'rb', 'go', 'rs', 'swift', 'php', 'lua', 'dart', 'scala', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd',
	'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'gradle', 'properties', 'ini', 'cfg', 'conf', 'lock', 'editorconfig',
	'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'sql', 'uproject', 'uplugin', 'usf', 'ush', 'hlsl', 'glsl', 'xaml', 'r', 'pl', 'groovy', 'tf', 'cmake', 'mk', 'sln', 'csproj', 'vcxproj', 'props', 'targets',
]);

/** 확장자가 있는 파일 이름인지 (폴더·이름만 있는 것은 아니다). 확장자는 영문·숫자 1~10자. */
function hasFileExtension(path: string): boolean {
	return /^[a-z0-9]{1,10}$/.test(extensionOf(path));
}

/** 글자로 읽어 미리 보여 줄 수 있는 문서인지 본다. */
export function isTextDocument(path: string): boolean {
	return TEXT_DOCUMENTS.has(extensionOf(path));
}

/** anyKind 면 미리 볼 수 없는 형식(file)도 받는다 (마크다운 링크로 콕 집은 경우). */
function clean(candidate: string, anyKind = false): string | undefined {
	let value = candidate.trim().replace(/[.,;:!?)\]}'"」』]+$/, '');
	// C:/a%20b.png → C:/a b.png, file:///C:/a.png → C:/a.png, file:///home/a.png → /home/a.png, file://서버/a.png → \\서버\a.png
	if (looksLocalPath(value)) {
		value = toLocalPath(value) ?? value;
	}
	// UNC(\\서버, //서버)는 확인(stat)만 해도 SMB 연결이 열려 로그인 정보(NTLM)가 새어 나갈 수 있다. 파일로 보지 않는다.
	if (/^[\\/]{2}/.test(value)) {
		return undefined;
	}
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith('#') || value.startsWith('data:')) {
		return undefined; // 웹 주소·앵커는 PC 의 파일이 아니다.
	}
	if (looksSecret(value)) {
		return undefined;
	}
	return reportFileKind(value) || (anyKind && hasFileExtension(value) && !CODE_EXTENSIONS.has(extensionOf(value))) ? value : undefined;
}

/**
 * 보고 글에서 파일을 가리키는 곳을 찾는다. 나온 순서대로, 겹치지 않게 돌려준다.
 * - 마크다운 이미지·링크의 대상 (상대 경로 포함). 링크는 확장자와 상관없이 받는다 (APK·ZIP 등, 비밀 파일은 빼고).
 * - `백틱` 안의 경로 (상대 경로 포함)
 * - 글 속의 절대 경로와 file:/// 주소
 * 실제로 있는 파일인지는 부르는 쪽이 확인한다.
 */
export function findFileMentions(text: string): string[] {
	const found: { index: number; value: string }[] = [];
	const add = (index: number, raw: string | undefined, anyKind = false) => {
		const value = raw ? clean(raw, anyKind) : undefined;
		if (value) {
			found.push({ index, value });
		}
	};
	// 마크다운 대상은 공백이 든 절대 경로·꺾쇠·%20 도 읽는다 (markdownPaths.ts).
	for (const link of findMarkdownLinks(text)) {
		add(link.start, link.localPath ?? link.target, true);
	}
	for (const match of text.matchAll(BACKTICK)) {
		add(match.index, match[1]);
	}
	for (const pattern of [FILE_URI, WINDOWS_PATH, POSIX_PATH]) {
		for (const match of text.matchAll(pattern)) {
			add(match.index, match[0]);
		}
	}
	const seen = new Set<string>();
	return found.sort((a, b) => a.index - b.index).map(item => item.value).filter(value => {
		const key = value.replace(/\\/g, '/').toLowerCase();
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

/** 보고 글을 화면에 보일 때 마크다운 이미지는 "[이미지: 설명]" 으로 바꾼다. 이미지는 따로 모아 보여 준다. */
export function withoutImageMarkdown(text: string): string {
	let out = '';
	let at = 0;
	for (const link of findMarkdownLinks(text)) {
		if (!link.image) {
			continue;
		}
		const alt = link.label.trim();
		out += text.slice(at, link.start) + `[이미지${alt ? `: ${alt}` : ''}]`;
		at = link.end;
	}
	return out + text.slice(at);
}

/** 종류별 개수를 "이미지 2 · 영상 1" 처럼 적는다. */
export function describeReportFiles(files: readonly { readonly kind: ReportFileKind }[]): string {
	const labels: Record<ReportFileKind, string> = { image: '이미지', video: '영상', audio: '소리', document: '문서', file: '파일' };
	const counts = new Map<ReportFileKind, number>();
	for (const file of files) {
		counts.set(file.kind, (counts.get(file.kind) ?? 0) + 1);
	}
	return (['document', 'image', 'video', 'audio', 'file'] as const).filter(kind => counts.has(kind)).map(kind => `${labels[kind]} ${counts.get(kind)}`).join(' · ');
}

/** 파일 크기를 "1.2MB" 처럼 적는다. */
export function formatFileSize(size: number): string {
	if (size < 1024) {
		return `${size}B`;
	}
	if (size < 1024 * 1024) {
		return `${Math.round(size / 1024)}KB`;
	}
	if (size < 1024 * 1024 * 1024) {
		return `${(size / 1024 / 1024).toFixed(1)}MB`;
	}
	return `${(size / 1024 / 1024 / 1024).toFixed(2)}GB`;
}
