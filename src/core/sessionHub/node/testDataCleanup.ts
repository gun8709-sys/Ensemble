import * as fs from 'fs';
import { basename, dirname, isAbsolute, join, relative } from 'path';
import { createInterface } from 'readline';
import { writeFileDurable } from './durableFiles.js';

// 테스트 데이터·부산물 정리 담당에게 넘기는 목록과 지시.
// 엔진은 자기가 아는 것(자료 폴더에 세션마다 만든 폴더, 세션들이 일한 폴더, 보고에 링크된 파일)만 목록으로 적는다.
// 무엇이 시험 자료인지 조사하고, 남길 것과 지울 것을 사용자에게 묻고, 승인받은 것만 지우는 일은 담당 에이전트가 한다.

export const CLEANUP_NAME = '테스트 데이터 정리';

interface ICleanupSession {
	readonly id: string;
	readonly name: string;
	readonly folders: readonly string[];
	readonly issueKey?: string;
	readonly busy: boolean;
}

interface ICleanupSource {
	readonly dataDir: string;
	readonly historyDir: string;
	readonly taskDir: string;
	/** 시험·리뷰 자료를 모으는 폴더. 그 아래 폴더가 일감이나 리뷰 하나다. */
	readonly testDirs?: readonly string[];
	readonly sessions: readonly ICleanupSession[];
	/** 다른 앱에서 세션 버스에 붙은 세션이 일하는 폴더. */
	readonly otherFolders?: readonly { readonly name: string; readonly folder: string }[];
	/** 지금까지의 일감 사건에 적힌 작업 폴더. */
	readonly workFolders: readonly string[];
	/** 보고·질문이 원본 경로로 가리키는 파일. 지우면 관리창에서 열리지 않는다. */
	readonly linkedFiles: readonly string[];
}

interface ILeftover { readonly path: string; readonly modified: string; readonly bytes?: number }

/** 살아 있는 세션의 대화에 적힌, 다른 세션 ID 로 된 폴더와 그 대화의 세션 이름. 도우미의 첨부는 맡긴 세션의 대화가 계속 보여 준다. */
async function mentionedFolders(historyDir: string, sessions: readonly ICleanupSession[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
	const found = new Map<string, Set<string>>();
	for (const session of sessions) {
		const stream = fs.createReadStream(join(historyDir, `${session.id}.jsonl`), { encoding: 'utf8' });
		try {
			for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
				for (const { groups } of line.matchAll(/(?<kind>workspaces|scratch|attachments)[\\/]+(?<id>[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})/gi)) {
					const key = `${groups!.kind}/${groups!.id}`.toLowerCase();
					found.set(key, (found.get(key) ?? new Set()).add(session.name));
				}
			}
		} catch { /* 대화가 아직 없는 세션 */ } finally {
			stream.destroy();
		}
	}
	return found;
}

/** 이어진 링크를 풀고 크기 다름을 없앤 경로. 없는 경로는 적힌 그대로 본다. */
async function realPath(path: string): Promise<string> {
	const real = await fs.promises.realpath(path).catch(() => path);
	return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** 같은 폴더이거나 한쪽이 다른 쪽 안에 있다. */
function overlaps(a: string, b: string): boolean {
	const inside = (parent: string, child: string) => {
		const path = relative(parent, child);
		return !path || (!isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path));
	};
	return inside(a, b) || inside(b, a);
}

/** 세션 ID 로 이름 지은 폴더·파일 가운데 그 ID 의 세션이 없는 것. 다른 세션이 넘겨받아 쓰고 있을 수 있다. */
async function leftovers(dir: string, alive: ReadonlySet<string>, suffix = ''): Promise<ILeftover[]> {
	const found: ILeftover[] = [];
	for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
		const id = suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
		if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) || alive.has(id)) {
			continue;
		}
		const path = join(dir, name);
		const stat = await fs.promises.stat(path).catch(() => undefined);
		if (stat) {
			found.push({ path, modified: stat.mtime.toISOString(), bytes: stat.isFile() ? stat.size : undefined });
		}
	}
	return found;
}

/** 시험·리뷰 폴더 바로 아래의 것. */
async function gathered(dirs: readonly string[]): Promise<ILeftover[]> {
	const found: ILeftover[] = [];
	for (const dir of dirs) {
		for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
			const stat = await fs.promises.stat(join(dir, name)).catch(() => undefined);
			if (stat) {
				found.push({ path: join(dir, name), modified: stat.mtime.toISOString(), bytes: stat.isFile() ? stat.size : undefined });
			}
		}
	}
	return found;
}

function uniquePaths(paths: readonly string[]): string[] {
	const seen = new Map<string, string>();
	for (const path of paths) {
		const key = path.replace(/[\\/]+$/, '').toLowerCase();
		if (key && !seen.has(key)) {
			seen.set(key, path);
		}
	}
	return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** 정리 목록을 적고 그 경로를 돌려준다. 크기는 재지 않는다 (큰 폴더에서 오래 걸려 담당이 필요한 곳만 잰다). */
export async function writeCleanupInventory(source: ICleanupSource, now = new Date()): Promise<string> {
	const alive = new Set(source.sessions.map(session => session.id));
	// 살아 있는 세션을 센 바로 뒤에 남은 것부터 적는다. 대화를 훑는 몇 초 사이에 새로 생긴 세션의 것이 «지워진 세션이 남긴 것» 이 되지 않게 한다.
	const [workspaces, scratch, attachments, histories] = await Promise.all([
		...['workspaces', 'scratch', 'attachments'].map(kind => leftovers(join(source.dataDir, kind), alive)), leftovers(source.historyDir, alive, '.jsonl'),
	]);
	const folders = uniquePaths([...source.sessions.flatMap(session => session.folders), ...source.workFolders]);
	// 앞 세션의 전용 폴더를 넘겨받아 쓰는 세션이 있어, 폴더 이름의 ID 만으로는 버려진 폴더인지 알 수 없다.
	const used = await Promise.all([
		...source.sessions.flatMap(session => session.folders.map(folder => ({ name: session.name, folder }))),
		...(source.otherFolders ?? []),
	].map(async ({ name, folder }) => ({ name, folder: await realPath(folder) })));
	const usersOf = async (path: string) => {
		const real = await realPath(path);
		return [...new Set(used.filter(({ folder }) => overlaps(real, folder)).map(({ name }) => name))];
	};
	const existing: { 폴더: string; 쓰는세션?: string[] }[] = [];
	for (const folder of folders) {
		if ((await fs.promises.stat(folder).catch(() => undefined))?.isDirectory()) {
			const users = await usersOf(folder);
			existing.push({ 폴더: folder, 쓰는세션: users.length ? users : undefined });
		}
	}
	const mentioned = await mentionedFolders(source.historyDir, source.sessions);
	const inUse: (ILeftover & { 쓰는세션: string[] })[] = [];
	const abandoned = async (kind: string, items: readonly ILeftover[]) => {
		const free: (ILeftover & { 대화에적은세션?: string[] })[] = [];
		for (const item of items) {
			const writers = [...mentioned.get(`${kind}/${basename(item.path)}`.toLowerCase()) ?? []];
			const users = await usersOf(item.path);
			if (users.length || (kind === 'attachments' && writers.length)) {
				inUse.push({ ...item, 쓰는세션: users.length ? users : writers });
			} else {
				free.push({ ...item, 대화에적은세션: writers.length ? writers : undefined });
			}
		}
		return free;
	};
	const tests: (ILeftover & { 쓰는세션?: string[] })[] = [];
	for (const item of await gathered(source.testDirs ?? [])) {
		const users = await usersOf(item.path);
		tests.push({ ...item, 쓰는세션: users.length ? users : undefined });
	}
	const inventory = {
		만든때: now.toISOString(),
		자료폴더: source.dataDir,
		대화이력폴더: source.historyDir,
		일감기록폴더: source.taskDir,
		살아있는세션: source.sessions.map(session => ({ id: session.id, 이름: session.name, 일감: session.issueKey, 일하는중: session.busy, 폴더: session.folders })),
		시험과리뷰폴더: tests,
		세션들이일한폴더: existing,
		지워진세션이남긴것: {
			작업폴더: await abandoned('workspaces', workspaces),
			임시폴더: await abandoned('scratch', scratch),
			첨부: await abandoned('attachments', attachments),
			대화이력: histories,
		},
		지우면안되는폴더: inUse,
		// 옛 경로(AppData 의 접합점)로 적힌 것도 위의 폴더와 같은 경로로 견주게 한다.
		보고에링크된파일: uniquePaths(await Promise.all(source.linkedFiles.map(path => fs.promises.realpath(path).catch(() => path)))),
	};
	const root = join(source.dataDir, 'cleanup');
	const pad = (value: number) => String(value).padStart(2, '0');
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const path = join(root, stamp, '정리목록.json');
	await fs.promises.mkdir(dirname(path), { recursive: true });
	writeFileDurable(path, JSON.stringify(inventory, undefined, '\t'));
	return path;
}

/** 정리 담당에게 주는 지시. */
export function cleanupInstruction(inventoryPath: string): string {
	return [
		'[테스트 데이터 정리] 앙상블 세션들이 일하며 만든 테스트 데이터와 부산물을 정리해 주세요. 남길 것과 지울 것은 사용자에게 물어보며 진행하고, 승인받은 것만 지웁니다.',
		'',
		'정리 목록의 `시험과리뷰폴더` 는 세션들이 나중에 지우려고 따로 모아 둔 자료이니 먼저 봅니다. 세션이 작업 폴더로 삼지 않고도 쓰고 있을 수 있어 `쓰는세션` 이 비었다고 안 쓰는 것은 아닙니다. 이름의 일감 번호나 리뷰어가 살아 있는 세션의 것이면 그 일이 끝났는지 확인하고, 리뷰어 폴더는 그 안의 리뷰 하나씩 봅니다. 그 밖에 세션들이 일한 폴더, 지워진 세션이 남긴 폴더·대화 이력, 보고에 링크된 파일이 적혀 있습니다. `쓰는세션` 이 있는 폴더와 `지우면안되는폴더` 는 살아 있는 세션이 쓰고 있으니 지울 것으로 묻지 않습니다. `대화에적은세션` 이 있는 것은 그 대화에서 파일을 보여 주고 있을 수 있으니 확인하고, 지우면 그 파일이 안 열린다고 질문에 적습니다. 목록은 출발점이고, 무엇이 시험 자료인지는 직접 확인합니다.',
		// 앞 160자는 카드의 «하는 일» 과 일감 사건으로 휴대폰에도 나간다. PC 경로는 그 뒤에 둔다.
		`정리 목록: ${inventoryPath}`,
		'',
		'1. 조사 (지우지 않음)',
		'- 목록의 폴더에서 시험 실행 결과, 임시 사본, 리뷰용 사본, 빌드 중간물, 로그, 캡처, 쓰지 않는 작업 트리처럼 세션이 만든 것을 찾아 크기와 마지막 수정 때를 잽니다. 사용자가 만든 원본·소스·문서와 섞지 않습니다.',
		'- 누가 만들었는지는 대화 이력(<세션 ID>.jsonl)의 도구 기록, 일감 기록, git 상태로 확인합니다. 확인되지 않은 것은 "모름"으로 두고 지울 것으로 권하지 않습니다.',
		'- 큰 것부터 봅니다. 폴더가 많으면 크기 재기를 도우미에게 나눠 맡겨도 되지만, 지우는 일은 맡기지 않습니다.',
		'2. 물어보기',
		'- 종류나 폴더별로 묶어 경로, 크기, 무엇인지, 지우면 무엇이 안 되는지, 권하는 쪽을 질문에 함께 적습니다. 사용자는 관리창의 질문 카드만 보고 정합니다.',
		'- `대화이력` 은 관리창의 일감 대화 찾기가 읽는 기록입니다. 지우면 그 일감에서 나눈 대화를 더는 찾지 못한다고 질문에 적습니다. 본 세션에 합쳐진 도우미의 원본은 설정의 도우미 대화 정리가 견줘 보고 지우니 여기서 지우지 않습니다.',
		'- 시험 결과에서 얻은 지식이 있으면 짧은 정리 문서로 남기고 나머지를 지우는 방법도 선택지로 줍니다.',
		'- 답을 받지 않은 것, 답이 모호한 것은 지우지 않습니다.',
		'3. 지우기 전 확인 (하나라도 걸리면 지우지 않고 까닭을 보고)',
		'- 보고에 링크된 파일과 그 폴더, 살아 있는 세션(쉬는 세션과 도우미도)이 쓰는 폴더, 실행 중인 프로그램이 쓰는 폴더가 아닌지. 폴더 이름의 ID 가 없는 세션이어도 다른 세션이 넘겨받아 쓰고 있을 수 있습니다. 목록을 만든 뒤 바뀌었을 수 있으니 `session_find` 로 지금 세션들의 폴더를 다시 봅니다.',
		'- git 저장소면 커밋하지 않은 변경, 원격에 없는 커밋, 다른 저장소가 객체를 빌려 쓰는지(.git/objects/info/alternates), 등록된 작업 트리인지(git worktree list → git worktree remove). 퍼포스 작업 공간이면 열린 파일과 서밋하지 않은 변경.',
		'- 교차점(junction)·심볼릭 링크 안쪽은 지우지 않습니다. 링크 자체만 풀고, 가리키는 원본은 그대로 둡니다.',
		'- 앙상블이 쓰는 파일(owned.json, reports.json, 살아 있는 세션의 대화 이력·첨부·임시 폴더, 일감 기록, 실행 중인 앙상블의 코드)은 건드리지 않습니다.',
		'- 자료 폴더(sessionHub 의 상위 폴더) 자체와 그 안의 `.git`·`.ensemble-*`, AppData 에서 자료 폴더로 이어지는 링크(Ensemble 의 sessionHub·SessionHubHistory, EnsembleTasks, SessionChat)는 비었거나 쓸모없어 보여도 지우거나 풀지 않습니다.',
		'4. 지우기',
		'- 승인받은 경로만, 한 묶음씩 지웁니다. 폴더 이름을 먼저 바꿔 보고(쓰는 중이면 실패합니다) 바뀐 것만 지웁니다. 상위 폴더나 넓은 와일드카드로 지우지 않습니다.',
		'- 지울 때마다 경로와 크기를 이 폴더의 `지운목록.txt` 에 적습니다.',
		'5. 완료 보고',
		'- 비운 용량(드라이브 여유 공간 전·후), 지운 것과 남긴 것, 지우지 못한 것과 까닭을 표로 적습니다. 보일 화면이 없으면 `화면 없음: 파일 정리` 를 적습니다.',
	].join('\n');
}
