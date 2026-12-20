import * as fs from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

function stat(path: string): fs.Stats | undefined {
	return fs.lstatSync(path, { throwIfNoEntry: false });
}

// 대화 본문·외부 경로는 그대로 두고 관리 폴더 안의 구조화된 경로만 바꾼다.
function relocate(file: string, from: string, to: string, lines = false): void {
	if (!stat(file)?.isFile()) {
		return;
	}
	function rewrite(raw: string): string {
		if (lines && !raw.includes('path')) { return raw; }
		let changed = false;
		function move(value: unknown): unknown {
			if (typeof value !== 'string' || !isAbsolute(value)) {
				return value;
			}
			const tail = relative(from, value);
			if (tail === '..' || tail.startsWith('..' + sep) || isAbsolute(tail)) {
				return value;
			}
			changed = true;
			return join(to, tail);
		}
		try {
			const record = JSON.parse(raw.replace(/^\uFEFF/, ''), function (this: Record<string, unknown>, key, value) {
				if (key === 'cwd') {
					const next = move(value);
					// 인계·도우미 세션은 다른 세션의 작업 폴더를 함께 쓸 수 있다.
					if (next !== value && this.kind === 'claude' && this.providerSessionId) {
						this.carryClaudeHistory = true;
					}
					return next;
				}
				if (key === 'recentFolders' && Array.isArray(value)) {
					return value.map(move);
				}
				return ['path', 'folder', 'defaultFolder'].includes(key) ? move(value) : value;
			});
			return changed ? JSON.stringify(record) : raw;
		} catch {
			// 손상된 줄과 본 파일은 보존한다. 허브가 .bak을 읽을 수 있다.
			return raw;
		}
	}
	const raw = fs.readFileSync(file, 'utf8');
	const next = lines ? raw.replace(/[^\r\n]+/g, rewrite) : rewrite(raw);
	if (next !== raw) {
		fs.writeFileSync(file, next, { flush: true });
	}
}

const folders = ['sessionHub', 'SessionHubHistory'];
const pending = '.ensemble-sessions-moving';
const copied = '.ensemble-sessions-copied';
const marker = '.ensemble-sessions-v1';

function linked(source: string, target: string): boolean {
	return !!stat(source)?.isSymbolicLink() && !!stat(target)?.isDirectory()
		&& relative(fs.realpathSync(source), fs.realpathSync(target)) === '';
}

// 다른 볼륨에만 적용한다. 링크를 따라가지 않고 파일 누락·잘림과 폴더 구성 차이를 확인한다.
function verifyCopy(source: string, target: string): void {
	const original = fs.lstatSync(source);
	const copy = fs.lstatSync(target);
	if (original.isDirectory() && copy.isDirectory()) {
		const names = fs.readdirSync(source);
		if (names.length === fs.readdirSync(target).length) {
			for (const name of names) {
				verifyCopy(join(source, name), join(target, name));
			}
			return;
		}
	} else if (original.isFile() && copy.isFile() && original.size === copy.size) {
		if (!/^(owned|reports|remote)\.json(\.bak)?$/i.test(basename(source))
			|| fs.readFileSync(source).equals(fs.readFileSync(target))) {
			return;
		}
	} else if (original.isSymbolicLink() && copy.isSymbolicLink() && fs.readlinkSync(source) === fs.readlinkSync(target)) {
		return;
	}
	throw new Error('이전한 세션 자료가 원본과 다릅니다.');
}

// 동일 볼륨은 수십 GB 작업 폴더도 이름만 바꾼다. 예전 절대경로와 구버전은 접합점으로 같은 자료를 쓴다.
// 이동 직후 중단된 경우에도 다음 부팅에서 새 폴더를 확인하고 빠진 접합점만 마저 만든다.
function moveOnVolume(userData: string, root: string): void {
	const journal = join(root, pending);
	if (!stat(journal)) {
		fs.mkdirSync(root, { recursive: true });
		fs.writeFileSync(journal, userData, { flag: 'wx', flush: true });
	} else if (!stat(journal)?.isFile() || fs.readFileSync(journal, 'utf8') !== userData) {
		throw new Error('다른 프로필의 이전 기록입니다.');
	}
	for (const name of folders) {
		const source = join(userData, name);
		const target = join(root, name);
		const old = stat(source);
		const moved = stat(target);
		if (moved) {
			if (!moved.isDirectory()) {
				throw new Error('이동 대상이 폴더가 아닙니다.');
			}
			if (old) {
				if (linked(source, target)) {
					continue;
				}
				throw new Error('원본과 대상 폴더가 함께 있어 덮어쓰지 않습니다.');
			}
		} else if (old?.isDirectory()) {
			fs.renameSync(source, target);
		} else if (!old) {
			fs.mkdirSync(target);
		} else {
			throw new Error('원본이 다른 파일이나 링크입니다.');
		}
		try {
			fs.symlinkSync(target, source, 'junction');
		} catch (error) {
			// 예전 경로를 못 만들면 데이터가 원래 위치에서 계속 열리게 한다.
			if (!stat(source)) {
				fs.renameSync(target, source);
			}
			throw error;
		}
	}
	fs.renameSync(journal, join(root, marker));
}

// 완료 후에는 설치 폴더가 기준이다. 복구 실패로 예전 경로에 새 자료를 쓰지 않는다.
function restoreJunctions(userData: string, root: string, log: (message: string) => void): void {
	for (const name of folders) {
		try {
			const source = join(userData, name);
			const target = join(root, name);
			if (stat(source) || !stat(target)?.isDirectory()) {
				continue;
			}
			// 기존 완료 기록에는 프로필만 있어 볼륨도 확인한다.
			if (!stat(join(root, copied)) && fs.statSync(userData).dev === fs.statSync(target).dev) {
				fs.symlinkSync(target, source, 'junction');
			}
		} catch (error) {
			log('세션 접합점 복구 실패, 설치 자료 폴더를 유지합니다. ' + name + ' ' + error);
		}
	}
}

/** 패치 엔진도 설치한 실행 파일을 사용한다. 패치 폴더·개발용 electron.exe와 구분한다. */
export function sessionStorageRoot(userData: string, exe: string, env: NodeJS.ProcessEnv, log: (message: string) => void): string {
	if (basename(exe).toLowerCase() !== 'ensemble.exe' || env['ENSEMBLE_PROFILE'] || env['ENSEMBLE_TRY'] === '1') {
		return userData;
	}
	const root = join(dirname(exe), 'data');
	let stage: string | undefined;
	try {
		const existing = stat(root);
		if (existing) {
			if (!existing.isDirectory()) {
				throw new Error('설치 자료 폴더가 다른 파일이나 링크와 겹칩니다.');
			}
			const completed = join(root, marker);
			if (stat(completed)?.isFile()) {
				if (fs.readFileSync(completed, 'utf8') !== userData) {
					throw new Error('다른 프로필의 세션 자료입니다.');
				}
				restoreJunctions(userData, root, log);
				return root;
			}
			if (stat(join(root, pending)) || folders.every(name => linked(join(userData, name), join(root, name)))) {
				moveOnVolume(userData, root);
				return root;
			}
			if (fs.readdirSync(root).length) {
				throw new Error('설치 자료 폴더에 기존 파일이 있어 덮어쓰지 않습니다.');
			}
			fs.rmdirSync(root);
		}
		const profile = fs.statSync(userData, { throwIfNoEntry: false });
		if (profile && profile.dev === fs.statSync(dirname(exe)).dev) {
			for (const name of folders) {
				const info = stat(join(userData, name));
				if (info && !info.isDirectory()) {
					throw new Error('이전할 세션 폴더가 파일 또는 링크입니다.');
				}
			}
			moveOnVolume(userData, root);
			return root;
		}
		// 다른 볼륨은 원본을 남기고 완성한 복사본만 한 번에 공개한다.
		stage = fs.mkdtempSync(join(dirname(exe), '.sessions-'));
		for (const name of folders) {
			const source = join(userData, name);
			const target = join(stage, name);
			const info = stat(source);
			if (!info) {
				fs.mkdirSync(target);
				continue;
			}
			if (!info.isDirectory()) {
				throw new Error('이전할 세션 폴더가 파일 또는 링크입니다.');
			}
			fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
			verifyCopy(source, target);
		}
		const from = join(userData, 'sessionHub');
		const to = join(root, 'sessionHub');
		for (const name of ['owned.json', 'owned.json.bak', 'reports.json', 'reports.json.bak']) {
			relocate(join(stage, 'sessionHub', name), from, to);
		}
		const history = join(stage, 'SessionHubHistory');
		for (const name of fs.readdirSync(history)) {
			if (name.endsWith('.jsonl')) {
				relocate(join(history, name), from, to, true);
			}
		}
		fs.writeFileSync(join(stage, copied), '', { flush: true });
		fs.writeFileSync(join(stage, marker), userData, { flush: true });
		fs.renameSync(stage, root);
		return root;
	} catch (error) {
		if (stage) {
			try {
				fs.rmSync(stage, { recursive: true, force: true });
			} catch {
				log('세션 이전 임시 폴더를 정리하지 못했습니다.');
			}
		}
		log('세션 자료 이전 실패, 기존 경로를 유지합니다. ' + error);
		return userData;
	}
}
