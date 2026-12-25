// 보고에 딸린 보고서·이미지·영상: 복사하지 않고 원본 경로만 보고에 남기고,
// 관리창은 원본을 바로 읽고, 휴대폰은 보고 ID 와 번호로만 원본을 받는다 (경로를 받지 않는다).

import assert from 'node:assert/strict';
import { mkdir, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { compiled, openHub, removeDir, repoRoot, until, untilSettled } from './helpers.mjs';

const files = await import(compiled('sessionHub/common/reportFiles.js'));
const { MobileConnectCore } = await import(compiled('sessionHub/node/mobileConnectService.js'));

describe('보고 글에서 파일 찾기', () => {

	test('마크다운 이미지·링크, 백틱 경로, 절대 경로, file 주소를 나온 순서대로 한 번씩 찾는다', () => {
		const text = [
			'화면을 고쳤습니다. ![전후 비교](shots/전후.png "비교")',
			'보고서: [결과 보고서](C:\\Work\\out\\report.md), 영상은 `out/clip.mp4` 입니다.',
			'원본: C:\\Work\\out\\report.md 그리고 file:///C:/Work/out/%EB%85%B9%ED%99%94.webm.',
			'리눅스: /home/me/result/graph.svg, 웹: https://example.com/a.png, [앵커](#위)',
			'확장자가 다른 것: C:\\Work\\a.mdx `notes.txt`',
		].join('\n');
		assert.deepEqual(files.findFileMentions(text), [
			'shots/전후.png',
			'C:\\Work\\out\\report.md',
			'out/clip.mp4',
			'C:/Work/out/녹화.webm',
			'/home/me/result/graph.svg',
			'notes.txt',
		]);
	});

	test('마크다운 링크로 집은 파일은 확장자와 상관없이 찾고, 글 속 경로·백틱은 아는 형식만, 비밀 파일은 빼고 찾는다', () => {
		const text = [
			'앱: [눈싸움 0.1.1](<C:/Work/out/app-debug.apk>), 묶음 [자료](C:\\Work\\out\\자료.zip), 그 밖의 [데이터](out/data.xyz)',
			'글 속 경로 C:\\Work\\out\\other.apk 와 `out/tool.exe` 는 붙이지 않는다.',
			'폴더 [결과](C:/Work/out) 와 비밀 [키](C:/Users/me/.ssh/id_ed25519), [인증서](C:/Work/server.pem), [환경](C:/Work/.env.local), [열쇠](C:/Users/me/.ensemble/keys/a.txt) 도 뺀다.',
		].join('\n');
		assert.deepEqual(files.findFileMentions(text), ['C:/Work/out/app-debug.apk', 'C:\\Work\\out\\자료.zip', 'out/data.xyz']);
		assert.deepEqual(['a.apk', 'b.ZIP', 'c.png', 'd.md'].map(files.attachedFileKind), ['file', 'file', 'image', 'document']);
		// 코드·설정 파일 링크는 붙이지 않는다 (마무리 글에서 고친 코드를 링크로 거는 일이 잦다).
		assert.deepEqual(files.findFileMentions('[a.ts](src/a.ts) [package.json](package.json) [빌드](app/build.gradle) [MainActivity.java](C:/w/MainActivity.java)'), []);
		// 로그인 정보·브라우저 프로필·앙상블 자료 폴더는 빼고, 그 안의 세션 작업 폴더 결과물은 붙인다.
		const secrets = [
			'C:/Users/me/.claude/.credentials.json', 'C:/Users/me/.codex/auth.json', 'C:/w/credentials.txt', 'C:/w/my_secret.zip', 'C:/w/cookies.sqlite',
			'C:/Users/me/.aws/config.txt', 'C:/Users/me/AppData/Local/Google/Chrome/User Data/Default/History.db',
			'C:/Users/me/AppData/Roaming/Ensemble/sessionHub/owned.json.bak', 'C:/Users/me/AppData/Roaming/Ensemble/sessionHub/mobile/state.dat',
		];
		assert.deepEqual(files.findFileMentions(secrets.map(path => `[x](<${path}>)`).join(' ')), []);
		const work = 'C:/Users/me/AppData/Roaming/Ensemble/sessionHub/workspaces/abc/out/app-debug.apk';
		assert.deepEqual(files.findFileMentions(`[앱](<${work}>) ![과자](<C:/w/cookie.png>) [보고](docs/token-usage.md)`), [work, 'C:/w/cookie.png', 'docs/token-usage.md']);
		// '..' 로 작업 폴더 예외를 빠져나가도 실제 자리로 보고 뺀다. 셰이더 링크는 코드라 붙이지 않는다.
		assert.equal(files.looksSecret('C:/Users/me/AppData/Roaming/Ensemble/sessionHub/workspaces/abc/../../mobile/state.dat'), true);
		// 앙상블 폴더 아래로 옮긴 자료
		assert.equal(files.looksSecret('C:/앙상블/data/sessionHub/mobile/remote.json'), true);
		assert.equal(files.looksSecret('C:/앙상블/data/sessionHub/workspaces/abc/보고.md'), false);
		assert.equal(files.looksSecret('C:/앙상블/data/tests/AI-1/화면.png'), false);
		assert.equal(files.looksSecret('C:/Users/me/AppData/Roaming/Ensemble/tests/AI-1/화면.png'), false, '아직 옮기지 못했을 때');
		for (const path of ['SessionHubHistory/abc.jsonl', 'SESSIO~1/mobile/remote.json', 'SESSIO~2/ABC~1.JSO', 'sessionHub::$INDEX_ALLOCATION/owned.json', 'sessionHub-따로-1/mobile/remote.json']) {
			assert.equal(files.looksSecret('C:/앙상블/data/' + path), true, path);
		}
		assert.deepEqual(files.findFileMentions('[x](<C:/Users/me/AppData/Roaming/Ensemble/sessionHub/workspaces/abc/../../mobile/state.dat>) [M_Snow.usf](M_Snow.usf) [키](<C:/Users/me/AppData/Roaming/Mozilla/Firefox/Profiles/a.default/key4.db>)'), []);
	});

	test('종류, 이미지 표기 바꾸기', () => {
		assert.deepEqual(['a.PNG', 'b.mov', 'c.m4a', 'd.html', 'e.pdf', 'f.exe', 'g'].map(files.reportFileKind), ['image', 'video', 'audio', 'document', 'document', undefined, undefined]);
		assert.equal(files.withoutImageMarkdown('앞 ![화면 1](a.png) 뒤 ![](b.png)'), '앞 [이미지: 화면 1] 뒤 [이미지]');
	});
});

const REPORT_MD = '# 결과\n\n- 로그인 오류를 고쳤습니다.\n';
const REPORT_MD_SIZE = Buffer.byteLength(REPORT_MD);

/** 작업 폴더에 결과 파일을 만든다. */
async function makeOutputs(dir) {
	await mkdir(join(dir, 'shots'), { recursive: true });
	await mkdir(join(dir, 'out'), { recursive: true });
	const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
	const video = Buffer.alloc(100_000);
	for (let i = 0; i < video.length; i++) {
		video[i] = i % 251;
	}
	await writeFile(join(dir, 'shots', '전후.png'), png);
	await writeFile(join(dir, 'out', 'report.md'), REPORT_MD);
	await writeFile(join(dir, 'out', 'clip.mp4'), video);
	return { png, video };
}

/** 에이전트가 결과 파일을 만들고 보고한다. 보고 글이 길어 전문은 따로 남는다. */
async function agentReports(hub, cwd, name) {
	const session = await hub.core.createSession({ kind: 'claude', name, cwd });
	await hub.core.sendMessage(session.id, '로그인 오류를 고치고 결과를 보고해 줘', []);
	const agent = hub.agentFor(session.id);
	assert.match(agent.options.instructions, /결과 파일을 만들었으면 마지막 보고에 그 파일의 경로를 적으세요/);
	// Write 도구로 만든 영상은 보고 글에 없어도 붙는다.
	agent.emit({ type: 'tool-start', id: 'w1', name: 'Write', title: 'clip.mp4 쓰기', rawInput: { file_path: join(cwd, 'out', 'clip.mp4'), content: '...' } });
	const text = [
		'로그인 오류를 고쳤습니다.',
		'![전후 비교](shots/전후.png)',
		`보고서는 [결과 보고서](${join(cwd, 'out', 'report.md')}) 에 있습니다.`,
		'없는 파일: `shots/없음.png`',
		'자세한 기록: ' + '긴 설명 '.repeat(400),
	].join('\n');
	await agent.reply(text);
	await untilSettled(hub.core, session.id);
	const [report] = await hub.core.getReports(1);
	return { session, report, text };
}

describe('보고에 원본 파일을 붙인다', () => {
	let hub;
	test('3D 원본을 다시 읽고 다른 형식과 네트워크 경로는 거부한다', async () => {
		const path = join(hub.dir, '원본.GLB');
		assert.deepEqual(files.findFileMentions('[모델](<C:/a b/c.GLB>) C:/out/d.fbx [모델](<C:/out/e.obj>)'), ['C:/a b/c.GLB', 'C:/out/d.fbx', 'C:/out/e.obj']);
		for (const value of ['A', 'BC']) {
			await writeFile(path, value);
			assert.equal(Buffer.from(await hub.core.readModelFile(path)).toString(), value);
		}
		for (const bad of ['//server/share/a.glb', path + ':hidden.obj', path + '.txt', 'relative.fbx']) {
			await assert.rejects(hub.core.readModelFile(bad), /모델 경로/);
		}
		// 형식마다 다른 크기 상한. 읽기 전에 크기만 보고 거절한다.
		for (const [name, mb] of [['큰.glb', 256], ['큰.fbx', 128], ['큰.obj', 128]]) {
			const large = join(hub.dir, name);
			await writeFile(large, '');
			await truncate(large, mb * 1024 * 1024 + 1);
			await assert.rejects(hub.core.readModelFile(large), new RegExp(`${mb}MB`));
			await rm(large);
		}
	});
	test('FBX 의 바깥 텍스처는 이름만 떼어 모델 옆에서 찾는다', async () => {
		const model = join(hub.dir, '모델', '문.fbx');
		await mkdir(join(hub.dir, '모델', '문.fbm'), { recursive: true });
		await mkdir(join(hub.dir, 'textures'), { recursive: true });
		await writeFile(join(hub.dir, '모델', '문.fbm', 'a.png'), 'A');
		await writeFile(join(hub.dir, 'textures', 'b.tga'), 'B');
		await writeFile(join(hub.dir, '비밀.txt'), 'C');
		const read = async (name, from = model) => {
			const bytes = await hub.core.readModelTexture(from, name);
			return bytes && Buffer.from(bytes).toString();
		};
		assert.equal(await read('a.png'), 'A');
		assert.equal(await read('D:\\다른 PC\\textures\\b.tga'), 'B');
		assert.equal(await read('../비밀.txt'), undefined);
		assert.equal(await read('없음.png'), undefined);
		assert.equal(await read('//server/share/a.png'), 'A');
		await assert.rejects(read('a.png', '//server/share/문.fbx'), /모델 경로/);
		// 압축하지 않은 4096×4096 32비트 TGA 는 64MB 를 머리글만큼 넘는다.
		const large = join(hub.dir, 'textures', '큰.tga');
		await writeFile(large, '');
		await truncate(large, 4096 * 4096 * 4 + 18);
		assert.equal((await hub.core.readModelTexture(model, '큰.tga')).byteLength, 4096 * 4096 * 4 + 18);
	});
	before(async () => hub = await openHub());
	after(async () => {
		await hub.close();
		await removeDir(hub.dir);
	});

	test('보고 글이 가리키는 파일과 이번 차례에 쓴 파일을 원본 경로 그대로 붙이고, 전문은 따로 받는다', async () => {
		const cwd = join(hub.dir, 'work');
		const { png, video } = await makeOutputs(cwd);
		const { session, report, text } = await agentReports(hub, cwd, '보고 파일 시험');

		assert.deepEqual(report.files.map(file => [file.name, file.kind, file.size, file.path]), [
			['전후.png', 'image', png.length, join(cwd, 'shots', '전후.png')],
			['report.md', 'document', REPORT_MD_SIZE, join(cwd, 'out', 'report.md')],
			['clip.mp4', 'video', video.length, join(cwd, 'out', 'clip.mp4')],
		]);
		assert.ok(report.files.every(file => file.mtime > 0));
		assert.equal(report.long, true);
		assert.equal(report.text.length, 1200);
		assert.equal('body' in report, false, '보고 흐름에는 앞부분만 보낸다');

		const detail = await hub.core.getReport(report.id);
		assert.equal(detail.body, text.trim());
		assert.equal(await hub.core.getReport('없는-보고'), undefined);

		// 에이전트 카드는 마지막 보고를 가리킨다.
		const snapshot = await hub.core.getSnapshot();
		assert.equal(snapshot.sessions.find(item => item.id === session.id).work.reportId, report.id);

		// 사본을 만들지 않는다: 허브의 데이터 폴더에는 보고 파일이 없다.
		const stored = await readdir(join(hub.dir, 'sessionHub'), { recursive: true });
		assert.equal(stored.some(name => /전후\.png|clip\.mp4|report\.md/.test(name)), false);
	});

	test('다시 켜도 보고의 파일 목록과 전문이 남는다', async () => {
		const [previous] = await hub.core.getReports(1);
		await hub.close();
		const reopened = await openHub(hub.dir);
		try {
			const [report] = await reopened.core.getReports(1);
			assert.deepEqual(report, previous);
			assert.equal((await reopened.core.getReport(report.id)).body.length > 1200, true);
		} finally {
			await reopened.close();
		}
		hub = await openHub(hub.dir);
	});
});

function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
		server.on('error', reject);
	});
}

function get(port, path, headers = {}) {
	return new Promise((resolve, reject) => {
		const request = https.request({ host: '127.0.0.1', port, path, method: 'GET', headers, rejectUnauthorized: false, agent: false }, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, raw: Buffer.concat(chunks) }));
		});
		request.on('error', reject);
		request.end();
	});
}

function post(port, path, body, token) {
	return new Promise((resolve, reject) => {
		const payload = Buffer.from(JSON.stringify(body));
		const headers = { 'Content-Type': 'application/json', 'Content-Length': String(payload.length), 'X-Ensemble': '1' };
		if (token) {
			headers['Authorization'] = `Bearer ${token}`;
		}
		const request = https.request({ host: '127.0.0.1', port, path, method: 'POST', headers, rejectUnauthorized: false, agent: false }, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }));
		});
		request.on('error', reject);
		request.end(payload);
	});
}

describe('휴대폰: 보고 파일을 원본에서 받는다', () => {
	let hub;
	let mobile;
	let port;
	let token;
	let outputs;
	let cwd;
	let report;

	before(async () => {
		hub = await openHub();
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
		cwd = join(hub.dir, 'work');
		outputs = await makeOutputs(cwd);
		report = (await agentReports(hub, cwd, '휴대폰 보고 시험')).report;
	});

	after(async () => {
		mobile.dispose();
		await hub.close();
		await removeDir(hub.dir);
	});

	const api = (url, data) => post(port, '/remote/api', { url, data }, token);

	test('보고 목록과 관리 화면에는 받을 주소만 있고 PC 경로는 없다', async () => {
		const listed = (await api('/api/reports', { limit: 5 })).json.reports.find(item => item.id === report.id);
		assert.deepEqual(listed.files.map(file => [file.name, file.kind, file.size]), [['전후.png', 'image', outputs.png.length], ['report.md', 'document', REPORT_MD_SIZE], ['clip.mp4', 'video', outputs.video.length]]);
		assert.ok(listed.files.every(file => !('path' in file) && file.url.startsWith(`/remote/report-file?report=${report.id}&i=`)));
		assert.equal(JSON.stringify(listed.files).includes(cwd.replace(/\\/g, '\\\\')), false, 'PC 경로를 보내지 않는다');
		const overview = (await api('/api/overview')).json;
		assert.deepEqual(overview.reports.find(item => item.id === report.id).files.map(file => file.url), listed.files.map(file => file.url));

		const detail = (await api('/api/report', { id: report.id })).json;
		assert.equal(detail.body.length > 1200, true);
		assert.deepEqual(detail.files.map(file => file.url), listed.files.map(file => file.url));
		assert.equal((await api('/api/report', { id: '없는-보고' })).status, 404);
	});

	test('완료 보고서 이미지·문서·영상별로 새 세션에 선택한 원본만 지정한다', async () => {
		const before = hub.agentFor(report.sessionId).sent.length;
		const ids = new Set();
		for (const [index, file] of report.files.entries()) {
			const reportFile = { id: report.id, index, name: file.name };
			const created = await api('/api/create', { kind: 'claude', firstMessage: '선택한 파일 수정', reportFile });
			assert.equal(created.status, 200, created.text);
			const { id } = created.json;
			assert.notEqual(id, report.sessionId);
			ids.add(id);
			await until(() => hub.agentFor(id)?.sent.length === 1, '새 세션에 전달');
			assert.equal(hub.agentFor(id).sent[0].text, '피드백 대상 원본\n' + file.path + '\n\n선택한 파일 수정');
		}
		assert.equal(ids.size, 3);
		assert.equal(hub.agentFor(report.sessionId).sent.length, before);
		for (const index of [-1, 0, 99]) {
			const result = await api('/api/create', { kind: 'claude', firstMessage: '잘못된 대상', reportFile: { id: report.id, index, name: '다른 파일' } });
			assert.equal(result.status, 400);
		}
	});

	test('원본을 그대로 보내고, 영상은 원하는 구간만 받을 수 있다', async () => {
		const [image, , clip] = (await api('/api/reports', { limit: 5 })).json.reports.find(item => item.id === report.id).files;
		const auth = { Authorization: `Bearer ${token}` };

		const whole = await get(port, image.url, auth);
		assert.deepEqual([whole.status, whole.headers['content-type'], whole.raw.equals(outputs.png)], [200, 'image/png', true]);
		assert.equal((await get(port, image.url, { ...auth, 'If-None-Match': whole.headers.etag })).status, 304, '바뀌지 않았으면 다시 보내지 않는다');

		const part = await get(port, clip.url, { ...auth, Range: 'bytes=1000-1999' });
		assert.deepEqual([part.status, part.headers['content-type'], part.headers['content-range'], part.raw.equals(outputs.video.subarray(1000, 2000))], [206, 'video/mp4', `bytes 1000-1999/${outputs.video.length}`, true]);
		const tail = await get(port, clip.url, { ...auth, Range: 'bytes=-100' });
		assert.deepEqual([tail.status, tail.raw.equals(outputs.video.subarray(-100))], [206, true]);
		assert.equal((await get(port, clip.url, { ...auth, Range: `bytes=${outputs.video.length}-` })).status, 416);
	});

	test('토큰이 없거나, 보고에 없는 번호거나, 원본이 사라졌으면 주지 않는다', async () => {
		const auth = { Authorization: `Bearer ${token}` };
		const [image] = (await api('/api/reports', { limit: 5 })).json.reports.find(item => item.id === report.id).files;
		assert.equal((await get(port, image.url)).status, 401);
		for (const query of [`report=${report.id}&i=9`, `report=${report.id}&i=-1`, 'report=..%2F..&i=0', `report=${report.id}&i=abc`]) {
			assert.equal((await get(port, `/remote/report-file?${query}`, auth)).status, 404, query);
		}
		await writeFile(join(cwd, 'out', 'report.md'), '바뀐 내용');
		const changed = await get(port, `/remote/report-file?report=${report.id}&i=1`, auth);
		assert.equal(changed.raw.toString('utf8'), '바뀐 내용', '언제나 지금의 원본을 보낸다');
		await rm(join(cwd, 'shots', '전후.png'));
		assert.equal((await get(port, image.url, auth)).status, 404);
	});

	test('대화 속 답에 나온 영상·이미지도 휴대폰에서 받을 주소로 보고 튼다', async () => {
		const auth = { Authorization: `Bearer ${token}` };
		const session = await hub.core.createSession({ kind: 'claude', name: '대화 파일', cwd });
		await hub.core.sendMessage(session.id, '영상 보여 줘', []);
		const video = join(cwd, 'out', 'clip.mp4');
		const apk = join(cwd, 'out', 'game.apk');
		const apkBytes = Buffer.from('PK\u0003\u0004 가짜 APK 내용');
		await writeFile(apk, apkBytes);
		await hub.agentFor(session.id).reply(`[clip.mp4](${video})\n![전후](${join(cwd, 'shots', '없는.png')})\n상대 경로 [메모](out/report.md) 는 빼고, 없는 파일도 뺀다.\n앱: [game.apk](<${apk}>)`);
		await untilSettled(hub.core, session.id);
		const history = (await api('/api/history', { sessionId: session.id })).json;
		const answer = history.entries.find(entry => entry.type === 'assistant');
		assert.deepEqual(answer.files.map(file => [file.name, file.kind, file.size]), [['clip.mp4', 'video', outputs.video.length], ['game.apk', 'file', apkBytes.length]]);
		const apkFile = await get(port, answer.files[1].url, auth);
		assert.deepEqual([apkFile.status, apkFile.headers['content-type'], apkFile.raw.equals(apkBytes)], [200, 'application/octet-stream', true]);
		assert.ok(answer.files[0].url.startsWith(`/remote/entry-file?session=${session.id}&entry=${answer.id}&i=0&v=`));
		assert.equal(JSON.stringify(answer.files).includes(cwd.replace(/\\/g, '\\\\')), false, '파일 주소에는 PC 경로를 넣지 않는다');

		const part = await get(port, answer.files[0].url, { ...auth, Range: 'bytes=0-99' });
		assert.deepEqual([part.status, part.headers['content-type'], part.raw.equals(outputs.video.subarray(0, 100))], [206, 'video/mp4', true]);
		assert.equal((await get(port, answer.files[0].url)).status, 401);
		for (const query of [`session=${session.id}&entry=${answer.id}&i=1`, `session=${session.id}&entry=${answer.id}&i=9`, `session=${session.id}&entry=없음&i=0`, `session=..&entry=${answer.id}&i=0`]) {
			assert.equal((await get(port, `/remote/entry-file?${encodeURI(query)}`, auth)).status, 404, query);
		}
		const question = history.entries.find(entry => entry.type === 'user');
		assert.equal((await get(port, `/remote/entry-file?session=${session.id}&entry=${question.id}&i=0`, auth)).status, 404, '사용자 글의 경로는 내주지 않는다');
	});

	test('휴대폰 화면은 받아 둔 영상(blob)을 틀 수 있다', async () => {
		const page = await get(port, '/');
		assert.match(page.headers['content-security-policy'], /media-src 'self' blob:/);
		assert.doesNotMatch(page.headers['content-security-policy'], /script-src[^;]*unsafe-inline/);
	});
});
