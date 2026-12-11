/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 마크다운 글 속 로컬 파일 경로: 공백이 든 절대 경로(꺾쇠 있거나 없거나), %20, file:, UNC 를
// 관리창 화면(Markdown.tsx)·보고 파일 모으기·질문 카드 이미지가 같은 규칙으로 읽는다.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled, parseAgentQuestion } from './helpers.mjs';

const paths = await import(compiled('vs/platform/sessionHub/common/markdownPaths.js'));
const files = await import(compiled('vs/platform/sessionHub/common/reportFiles.js'));
const types = await import(compiled('vs/platform/sessionHub/common/attachmentTypes.js'));

const SPACED_IMAGE = '![분리 후 패키지 수조 화면](C:\\Users\\me\\My Projects\\Game\\Saved\\split_package_aquarium.png)';
const SPACED_LINK = '[문서](C:\\Users\\me\\My Projects\\Game\\Docs\\PROJECT.md)';

describe('마크다운 링크 대상 읽기', () => {

	test('꺾쇠 없이 공백이 든 Windows 절대 경로를 이미지·링크로 읽는다', () => {
		const links = paths.findMarkdownLinks(`보고 ${SPACED_IMAGE} 와 ${SPACED_LINK}.`);
		assert.equal(links.length, 2);
		assert.equal(links[0].image, true);
		assert.equal(links[0].label, '분리 후 패키지 수조 화면');
		assert.equal(links[0].localPath, 'C:\\Users\\me\\My Projects\\Game\\Saved\\split_package_aquarium.png');
		assert.equal(links[1].image, false);
		assert.equal(links[1].localPath, 'C:\\Users\\me\\My Projects\\Game\\Docs\\PROJECT.md');
	});

	test('꺾쇠 꼴, %20, file: 주소, UNC, 짝 맞는 괄호, 제목을 읽는다', () => {
		const text = [
			'![a](<C:/작업 폴더/시안 a.png>)',
			'![b](C:/a%20b/c%20d.png)',
			'![c](file:///C:/My%20Shots/%EC%A0%84.png "제목")',
			'[d](\\\\nas\\공유 폴더\\보고서.md)',
			'![e](C:\\Program Files (x86)\\Tool\\shot.png)',
			"![f](D:\\x y\\z.png 'z')",
		].join('\n');
		const links = paths.findMarkdownLinks(text);
		assert.deepEqual(links.map(link => link.localPath), [
			'C:/작업 폴더/시안 a.png',
			'C:/a b/c d.png',
			'C:/My Shots/전.png',
			'\\\\nas\\공유 폴더\\보고서.md',
			'C:\\Program Files (x86)\\Tool\\shot.png',
			'D:\\x y\\z.png',
		]);
		assert.equal(links[2].title, '"제목"');
		assert.equal(links[5].title, "'z'");
	});

	test('웹 주소·상대 경로는 CommonMark 대로 두고, 로컬 경로가 아니라고 본다', () => {
		const links = paths.findMarkdownLinks('[웹](https://example.com/a b) [웹2](https://example.com/x_(y)) ![상대](shots/a.png "t") [앵커](#위)');
		assert.deepEqual(links.map(link => [link.target, link.localPath]), [
			['https://example.com/x_(y)', undefined],
			['shots/a.png', undefined],
			['#위', undefined],
		]);
	});

	test('react-markdown 이 %XX 로 바꾼 대상도 PC 경로로 되돌린다', () => {
		assert.equal(paths.toLocalPath('C:%5CUsers%5Cme%5CMy%20Projects%5C%ED%99%94%EB%A9%B4.png'), 'C:\\Users\\me\\My Projects\\화면.png');
		assert.equal(paths.toLocalPath('%5C%5Cnas%5Cshare%5Ca.png'), '\\\\nas\\share\\a.png');
		assert.equal(paths.toLocalPath('file://nas/share/a%20b.png'), '\\\\nas\\share\\a b.png');
		assert.equal(paths.toLocalPath('file:///home/me/a.png'), '/home/me/a.png');
		assert.equal(paths.toLocalPath('C:/100%.png'), 'C:/100%.png', '낱개 % 는 그대로');
		assert.equal(paths.toLocalPath('https://example.com/a.png'), undefined);
		assert.equal(paths.toLocalPath('shots/a.png'), undefined);
	});
});

describe('화면에 보이기 전 마크다운 고치기', () => {

	test('로컬 경로 대상을 꺾쇠 꼴로 바꾸고 역슬래시를 감춘다', () => {
		assert.equal(paths.normalizeLocalLinks(SPACED_IMAGE),
			'![분리 후 패키지 수조 화면](<C:\\\\Users\\\\me\\\\My Projects\\\\Game\\\\Saved\\\\split_package_aquarium.png>)');
		assert.equal(paths.normalizeLocalLinks('[a](C:/x y/b.md "제목") 끝'), '[a](<C:/x y/b.md> "제목") 끝');
	});

	test('웹 주소·코드 블록·인라인 코드는 건드리지 않는다', () => {
		const text = [
			'[웹](https://example.com/a)',
			'`![코드](C:\\a b\\c.png)`',
			'```',
			'![블록](C:\\a b\\c.png)',
			'```',
			'    ![들여쓰기](C:\\a b\\c.png)',
		].join('\n');
		assert.equal(paths.normalizeLocalLinks(text), text);
	});
});

describe('보고 파일·질문 카드도 같은 규칙', () => {

	test('보고 글의 공백 든 경로 이미지·문서를 찾는다', () => {
		assert.deepEqual(files.findFileMentions(`${SPACED_IMAGE}\n${SPACED_LINK}\n![b](<C:/a b/c.png>) ![c](C:/x%20y/z.webm)`), [
			'C:\\Users\\me\\My Projects\\Game\\Saved\\split_package_aquarium.png',
			'C:\\Users\\me\\My Projects\\Game\\Docs\\PROJECT.md',
			'C:/a b/c.png',
			'C:/x y/z.webm',
		]);
	});

	test('공백 든 경로의 이미지도 "[이미지: 설명]" 으로 바꾼다', () => {
		assert.equal(files.withoutImageMarkdown(`앞 ${SPACED_IMAGE} 뒤 ${SPACED_LINK}`), `앞 [이미지: 분리 후 패키지 수조 화면] 뒤 ${SPACED_LINK}`);
		assert.equal(files.withoutImageMarkdown('![](shots/a.png "t")'), '[이미지]');
	});

	test('선택지 이미지가 공백·괄호·%20 이 든 경로여도 읽는다', () => {
		const parsed = parseAgentQuestion([
			'질문: 어느 시안으로 할까요?',
			'1. 시안 A ![시안 A](C:\\작업 폴더\\Program Files (x86)\\시안-a.png)',
			'2. 시안 B ![시안 B](C:/작업%20폴더/시안-b.png)',
		].join('\n'));
		assert.deepEqual(parsed.options.map(option => [option.label, option.image]), [
			['시안 A', 'C:\\작업 폴더\\Program Files (x86)\\시안-a.png'],
			['시안 B', 'C:/작업 폴더/시안-b.png'],
		]);
	});
});

describe('네트워크 경로는 저절로 읽지 않는다 (SMB 로그인 정보 유출 막기)', () => {

	test('저절로 읽어도 되는 경로: Windows 는 드라이브 경로만', () => {
		const cases = [
			['C:\\a b\\c.png', true],
			['D:/x/y.png', true],
			['\\\\nas\\share\\a.png', false],
			['//nas/share/a.png', false],
			['/nas/share/a.png', false],
			['\\\\?\\C:\\a.png', false],
			['relative/a.png', false],
			['C:\\a\nb.png', false],
			[undefined, false],
		];
		for (const [path, expected] of cases) {
			assert.equal(paths.isAutoReadablePath(path), expected, String(path));
		}
		assert.equal(paths.isAutoReadablePath('/home/me/a.png', false), true, 'POSIX PC 는 / 경로');
		assert.equal(paths.isAutoReadablePath('//nas/a.png', false), false);
	});

	test('file://서버 와 file:////서버 는 드라이브 경로가 아니다', () => {
		assert.equal(paths.isAutoReadablePath(paths.toLocalPath('file://nas/share/a.png')), false);
		assert.equal(paths.isAutoReadablePath(paths.toLocalPath('file:////nas/share/a.png')), false);
		assert.equal(paths.isAutoReadablePath(paths.toLocalPath('file:///C:/a%20b/c.png')), true);
	});

	test('보고 파일 찾기는 UNC·file://서버 경로를 버린다 (stat 하지 않게)', () => {
		const text = [
			String.raw`![a](\\nas\share\a.png) ![b](file://nas/share/b.png) ![c](file:////nas/share/c.png)`,
			String.raw`[d](//nas/share/d.md) 글 속 \\nas\share\e.png 와 file://nas/f.webm`,
			String.raw`![ok](C:\Work\ok.png)`,
		].join('\n');
		assert.deepEqual(files.findFileMentions(text), [String.raw`C:\Work\ok.png`]);
	});

	test('질문 카드 그림은 https·드라이브 경로·상대 경로만 (UNC·//서버·file://서버 는 버린다)', () => {
		const parsed = parseAgentQuestion([
			'질문: 어느 쪽?',
			String.raw`1. 가 ![가](\\nas\share\a.png)`,
			'2. 나 ![나](file://nas/share/b.png)',
			'3. 다 ![다](https://example.com/c.png)',
			'4. 라 ![라](shots/d.png)',
			'5. 마 ![마](C:/e.png)',
			'6. 바 ![바](//nas/share/f.png)',
		].join('\n'));
		assert.deepEqual(parsed.options.map(option => [option.label, option.image]), [
			['가', undefined], ['나', undefined], ['다', 'https://example.com/c.png'], ['라', 'shots/d.png'], ['마', 'C:/e.png'], ['바', undefined],
		]);
	});

	test('눌러서 바로 여는 파일은 허용 목록만 (실행 파일·스크립트·바로 가기는 아니다)', () => {
		for (const path of ['C:/a.png', 'C:/b.PDF', 'C:/c.md', 'C:/d.docx', 'C:/e.json', 'C:/f.mp4', 'C:/g.log', 'C:/h.hwp']) {
			assert.equal(paths.isOpenableFile(path), true, path);
		}
		for (const path of ['C:/a.exe', 'C:/b.bat', 'C:/c.cmd', 'C:/d.ps1', 'C:/e.lnk', 'C:/f.hta', 'C:/g.vbs', 'C:/h.js', 'C:/i.msi', 'C:/j.html', 'C:/k.scr', 'C:/폴더', 'C:/l.png.exe']) {
			assert.equal(paths.isOpenableFile(path), false, path);
		}
	});
});

describe('첨부 종류는 내용으로 가린다', () => {
	const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
	const b64 = bytes => Buffer.from(bytes).toString('base64');

	test('PNG·JPEG·GIF·WebP 만 그림으로 본다', () => {
		assert.equal(types.sniffImageType(PNG), 'image/png');
		assert.equal(types.sniffImageType(b64([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])), 'image/jpeg');
		assert.equal(types.sniffImageType(b64([...Buffer.from('GIF89a'), 1, 0])), 'image/gif');
		assert.equal(types.sniffImageType(b64([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8 ')])), 'image/webp');
		assert.equal(types.sniffImageType(b64([...Buffer.from('BM'), 0, 0, 0, 0, 0, 0])), undefined, 'BMP');
		assert.equal(types.sniffImageType(b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), undefined, 'SVG');
		assert.equal(types.sniffImageType('!!!'), undefined, '깨진 base64');
	});

	test('보낸 쪽이 적은 image/* 는 믿지 않는다', () => {
		assert.equal(types.trustedMimeType({ mimeType: 'image/bmp', data: b64([...Buffer.from('BM'), 0, 0, 0, 0]) }), 'application/octet-stream');
		assert.equal(types.trustedMimeType({ mimeType: 'image/heic', data: b64([0, 0, 0, 0x18, ...Buffer.from('ftypheic')]) }), 'application/octet-stream');
		assert.equal(types.trustedMimeType({ mimeType: 'application/octet-stream', data: PNG }), 'image/png', '내용이 PNG 면 그림');
		assert.equal(types.trustedMimeType({ mimeType: 'image/*', path: 'C:/a.BMP' }), 'application/octet-stream');
		assert.equal(types.trustedMimeType({ mimeType: 'image/*', path: 'C:/a.JPG' }), 'image/jpeg');
		assert.equal(types.trustedMimeType({ mimeType: 'text/plain', path: 'C:/a.txt' }), 'text/plain');
	});
});
