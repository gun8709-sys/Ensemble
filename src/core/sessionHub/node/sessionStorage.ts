import * as fs from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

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

/**
 * 폴더 이름을 바꾼다. 막 끝난 에이전트가 폴더를 놓는 데 잠깐 걸릴 수 있어 몇 번 더 해 본다.
 */
function renameFolder(from: string, to: string): void {
	for (let left = 8; ; left--) {
		try {
			return fs.renameSync(from, to);
		} catch (error) {
			if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
		}
	}
}

function linked(source: string, target: string): boolean {
	return !!stat(source)?.isSymbolicLink() && !!stat(target)?.isDirectory()
		&& relative(fs.realpathSync(source), fs.realpathSync(target)) === '';
}

/**
 * 우리가 남긴 접합점(<앙상블 폴더>/data/<이름>)이 끊겼으면 치운다. 앙상블 폴더를 옮기거나 이름을 바꾸면 이렇게 된다.
 * 다른 곳을 가리키는 링크는 그 드라이브가 잠깐 없는 것일 수 있어 건드리지 않는다.
 */
function dropBrokenLink(source: string, target: string): void {
	if (stat(source)?.isSymbolicLink() && !fs.existsSync(source)
		&& fs.readlinkSync(source).replace(/[\\/]+$/, '').toLowerCase().endsWith((sep + join('data', basename(target))).toLowerCase())) {
		fs.unlinkSync(source);
	}
}

/**
 * 옛 경로에 접합점을 남긴다. 옮긴 뒤 이음을 만들기 전에 다른 프로세스가 옛 경로에 폴더를 새로 만들었으면,
 * 옮긴 쪽이 원본이므로 새로 생긴 것은 지우지 않고 자료 폴더로 치워 두고 잇는다.
 */
function linkBack(source: string, target: string, log: (message: string) => void): void {
	for (let left = 3; ; left--) {
		if (stat(source)?.isDirectory()) {
			const aside = target + '-따로-' + Date.now();
			renameFolder(source, aside);
			log('예전 경로에 따로 생긴 폴더를 치워 두었습니다. ' + aside);
		}
		try {
			return fs.symlinkSync(target, source, 'junction');
		} catch (error) {
			if (!left || !stat(source)?.isDirectory()) {
				throw error;
			}
		}
	}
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
function moveOnVolume(userData: string, root: string, log: (message: string) => void): void {
	const journal = join(root, pending);
	if (!stat(journal)) {
		fs.mkdirSync(root, { recursive: true });
		fs.writeFileSync(journal, userData, { flag: 'wx', flush: true });
	} else if (!stat(journal)?.isFile() || fs.readFileSync(journal, 'utf8') !== userData) {
		throw new Error('다른 프로필의 이전 기록입니다.');
	}
	// 옮기다 만 채로 켜져도(파일이 쓰이는 중) 바깥 저장소의 git clean 이 옮긴 자료를 지우지 않게 먼저 나눈다.
	fenceData(dirname(root), root, log);
	let unlinked = false;
	for (const name of folders) {
		const source = join(userData, name);
		const target = join(root, name);
		dropBrokenLink(source, target);
		const old = stat(source);
		let moved = stat(target);
		// 대상이 비어 있으면 아직 옮긴 것이 없다. 옛 자리의 것이 원본이다.
		if (old?.isDirectory() && moved?.isDirectory() && !fs.readdirSync(target).length) {
			fs.rmdirSync(target);
			moved = undefined;
		}
		if (moved) {
			if (!moved.isDirectory()) {
				throw new Error('이동 대상이 폴더가 아닙니다.');
			}
			if (old && !old.isDirectory()) {
				if (linked(source, target)) {
					continue;
				}
				throw new Error('원본이 다른 파일이나 링크입니다.');
			}
		} else if (old?.isDirectory()) {
			renameFolder(source, target);
		} else if (!old) {
			fs.mkdirSync(target);
		} else {
			throw new Error('원본이 다른 파일이나 링크입니다.');
		}
		try {
			linkBack(source, target, log);
		} catch (error) {
			// 누가 옛 경로에 폴더를 자꾸 새로 만든다. 거기에는 자료가 없으니 옮긴 쪽을 쓰고, 잇기는 다음에 켤 때 다시 한다.
			if (stat(source)?.isDirectory()) {
				log('예전 경로를 잇지 못해 다음에 다시 합니다. ' + source + ' ' + error);
				unlinked = true;
				continue;
			}
			// 예전 경로를 못 만들면 데이터가 원래 위치에서 계속 열리게 한다.
			if (!stat(source)) {
				renameFolder(target, source);
			}
			throw error;
		}
	}
	if (!unlinked) {
		fs.renameSync(journal, join(root, marker));
	}
}

// 완료 후에는 설치 폴더가 기준이다. 복구 실패로 예전 경로에 새 자료를 쓰지 않는다.
function restoreJunctions(userData: string, root: string, log: (message: string) => void): void {
	for (const name of folders) {
		try {
			const source = join(userData, name);
			const target = join(root, name);
			dropBrokenLink(source, target);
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

/**
 * 앙상블이 있는 폴더. 설치판은 Ensemble.exe 옆이고, 개발 폴더에서 돌면 그 폴더다
 * (그때 실행 파일은 node_modules 안의 electron.exe 라 다시 설치하면 지워진다). 시험판·별도 프로필은 자기 폴더를 쓰므로 없다.
 */
export function installFolder(exe: string, env: NodeJS.ProcessEnv): string | undefined {
	if (env['ENSEMBLE_PROFILE'] || env['ENSEMBLE_TRY'] === '1') {
		return undefined;
	}
	const name = basename(exe).toLowerCase();
	if (name === 'ensemble.exe') {
		return dirname(exe);
	}
	// 메인 프로세스가 개발 폴더에서 돌 때만 주는 <개발 폴더>/.build/pc
	const patches = env['ENSEMBLE_LOCAL_PATCH_DIR'];
	if (name !== 'electron.exe' || !patches || basename(patches) !== 'pc' || basename(dirname(patches)) !== '.build') {
		return undefined;
	}
	const home = dirname(dirname(patches));
	// 곁가지 작업 트리(.git 이 파일)는 일이 끝나면 지우는 폴더다. 거기로 자료를 옮기면 git worktree remove 가 함께 지운다.
	return stat(join(home, '.git'))?.isFile() ? undefined : home;
}

/**
 * 따로 생긴 예전 폴더의 일감 사건(events.jsonl) 가운데 자료 폴더에 없는 줄만 덧붙인다.
 * 사건은 시각 순서로 읽으므로 뒤에 붙어도 된다 (taskJournal.ts). 거듭 불러도 겹쳐 쓰지 않는다.
 */
function mergeEvents(from: string, to: string): void {
	const read = (folder: string) => {
		const path = join(folder, 'events.jsonl');
		return stat(path)?.isFile() ? fs.readFileSync(path, 'utf8') : '';
	};
	const kept = read(to);
	const known = new Set(kept.split(/\r?\n/));
	const missing = read(from).split(/\r?\n/).filter(line => line.trim() && !known.has(line));
	if (missing.length) {
		fs.appendFileSync(join(to, 'events.jsonl'), (kept && !kept.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n', { flush: true });
	}
}

/**
 * AppData 에 있던 폴더(일감 기록, 세션 버스 기록)를 자료 폴더로 옮기고, 예전 자리에는 새 폴더로 가는 접합점만 남긴다.
 * 옮기지 못하면(다른 프로그램이 쓰는 중, 다른 볼륨) 예전 폴더를 그대로 쓰고 다음에 켤 때 다시 한다. 쓸 폴더를 돌려준다.
 * 둘이 따로 있으면(잇지 못한 사이 다른 프로그램이 예전 자리에 새로 만들었다) 일감 사건은 합친 뒤 치워 두고 잇는다.
 * 나머지는 어느 쪽이 새것인지 알 수 없어 그대로 둔다.
 */
export function keepFolder(target: string, legacy: string, log: (message: string) => void): string {
	try {
		dropBrokenLink(legacy, target);
		const old = stat(legacy);
		const moved = stat(target);
		if (old?.isSymbolicLink()) {
			return linked(legacy, target) ? target : legacy;
		}
		if (moved && !moved.isDirectory() || old && !old.isDirectory()) {
			throw new Error('폴더가 있을 자리에 다른 파일이 있습니다.');
		}
		if (moved && old) {
			if (!fs.readdirSync(legacy).length) {
				fs.rmdirSync(legacy);
			} else if (stat(join(legacy, 'events.jsonl'))?.isFile()) {
				const aside = target + '-따로-' + Date.now();
				try {
					mergeEvents(legacy, target);
					renameFolder(legacy, aside);
					mergeEvents(aside, target); // 이름을 바꾸기 직전에 적힌 것
				} catch (error) {
					log('따로 생긴 일감 기록을 다 합치지 못해 다음에 다시 합니다. ' + legacy + ' ' + error);
					return target;
				}
				log('예전 자리에 따로 생긴 일감 기록을 합치고 치워 두었습니다. ' + aside);
			} else {
				log('예전 폴더와 자료 폴더가 따로 있어 잇지 않고 둘 다 그대로 둡니다. ' + legacy);
				return target;
			}
		} else if (old) {
			renameFolder(legacy, target);
		} else if (!moved) {
			fs.mkdirSync(target, { recursive: true });
			fs.mkdirSync(dirname(legacy), { recursive: true });
		}
		try {
			fs.symlinkSync(target, legacy, 'junction');
		} catch (error) {
			if (old && !moved && !stat(legacy)) {
				fs.renameSync(target, legacy);
				throw error;
			}
			log('예전 경로를 잇지 못했습니다. ' + legacy + ' ' + error);
		}
		return target;
	} catch (error) {
		log('자료 폴더로 옮기지 못해 예전 폴더를 씁니다. ' + legacy + ' ' + error);
		return legacy;
	}
}

/** 자료 폴더에 빈 저장소를 두어 바깥 저장소와 나눈다. 바깥이 저장소가 아니면 false. */
function fenceData(home: string, root: string, log: (message: string) => void): boolean {
	if (!stat(join(home, '.git'))) {
		return false;
	}
	const fence = join(root, '.git');
	try {
		// 만들다 꺼졌거나 빈 폴더가 지워졌으면 git 이 저장소로 보지 않아 바깥의 git clean -fdx 가 자료를 지운다. 켤 때마다 채운다.
		// bare: 자료 폴더 안에서 부른 git clean·add 가 자료를 지우거나 담지 않고 거절된다.
		fs.mkdirSync(join(fence, 'objects'), { recursive: true });
		fs.mkdirSync(join(fence, 'refs'), { recursive: true });
		fs.writeFileSync(join(fence, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = true\n');
		fs.writeFileSync(join(fence, 'HEAD'), 'ref: refs/heads/main\n');
	} catch (error) {
		log('자료 폴더를 저장소와 나누지 못했습니다. ' + error);
	}
	return true;
}

interface IPlacedAgent {
	readonly cwd: string;
	readonly env: Record<string, string>;
	readonly ignoredGuides?: readonly string[];
}

/**
 * 자료 폴더가 git 저장소 안에 있으면(개발 폴더) 거기서 일하는 에이전트가 그 저장소를 제 것으로 여긴다. 자료 폴더에서 끊는다.
 * - 자료 폴더에 빈 저장소를 두어 바깥 저장소의 git clean 이 자료를 지우지 않고, Codex 가 바깥 AGENTS.md 를 읽지 않게 한다.
 *   bare 로 두어, 자료 폴더 밖의 세션이 시험·리뷰 폴더에서 git add 를 해도 자료 전체를 이 저장소에 담지 않는다.
 * - git 명령은 자료 폴더 위를 찾지 않게 하고(GIT_CEILING_DIRECTORIES), Claude 는 바깥 저장소의 지침을 읽지 않게 한다.
 * - 세션 전용 폴더마다 빈 .git 을 둔다. 없으면 Claude 가 자동 메모리를 저장소 단위로 묶어 다른 세션들과 섞는다.
 */
export function agentPlace(home: string, root: string, log: (message: string) => void): (<T extends IPlacedAgent>(options: T) => T) | undefined {
	if (!fenceData(home, root, log)) {
		return undefined;
	}
	const base = fs.realpathSync(root);
	// Claude 는 진짜 경로(대소문자까지)로 견준다.
	const guides = [...new Set([home, fs.realpathSync.native(home)])].map(path => path.split(sep).join('/'));
	return options => {
		let tail: string;
		try {
			tail = relative(base, fs.realpathSync(options.cwd));
		} catch {
			return options;
		}
		const parts = tail.split(sep);
		if (parts[0] === '..' || isAbsolute(tail)) {
			return options;
		}
		if (parts[0] === folders[0] && parts[1] === 'workspaces' && parts[2]) {
			try {
				fs.mkdirSync(join(base, parts[0], parts[1], parts[2], '.git'), { recursive: true });
			} catch { /* .git 이 파일이면(작업 트리) 이미 나뉘어 있다 */ }
		}
		return {
			...options,
			env: { ...options.env, GIT_CEILING_DIRECTORIES: [base, process.env['GIT_CEILING_DIRECTORIES']].filter(Boolean).join(delimiter) },
			ignoredGuides: guides.flatMap(path => [path + '/*.md', path + '/.claude/**']),
		};
	};
}

/** 패치 엔진도 설치한 실행 파일을 사용한다. 패치 폴더와 구분한다. */
export function sessionStorageRoot(userData: string, exe: string, env: NodeJS.ProcessEnv, log: (message: string) => void): string {
	const home = installFolder(exe, env);
	if (!home) {
		return userData;
	}
	const root = join(home, 'data');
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
				moveOnVolume(userData, root, log);
				return root;
			}
			// 시험·리뷰 폴더는 옮기기 전에 먼저 생겨 있어도 된다.
			if (fs.readdirSync(root).some(name => name !== 'tests' && name !== 'reviews')) {
				throw new Error('설치 자료 폴더에 기존 파일이 있어 덮어쓰지 않습니다.');
			}
			if (!fs.readdirSync(root).length) {
				fs.rmdirSync(root);
			}
		}
		const profile = fs.statSync(userData, { throwIfNoEntry: false });
		if (profile && profile.dev === fs.statSync(home).dev) {
			for (const name of folders) {
				const info = stat(join(userData, name));
				if (info && !info.isDirectory()) {
					throw new Error('이전할 세션 폴더가 파일 또는 링크입니다.');
				}
			}
			moveOnVolume(userData, root, log);
			return root;
		}
		if (stat(root)) {
			throw new Error('설치 자료 폴더에 기존 파일이 있어 덮어쓰지 않습니다.');
		}
		// 다른 볼륨은 원본을 남기고 완성한 복사본만 한 번에 공개한다.
		stage = fs.mkdtempSync(join(home, '.sessions-'));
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
