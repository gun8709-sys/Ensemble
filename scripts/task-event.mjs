#!/usr/bin/env node
// AI일감 작업 기록에 사건 하나를 남긴다. 세션(에이전트)이 직접 부르거나 사람이 터미널에서 쓴다.
//
//   node scripts/task-event.mjs --kind commit --summary "로그인 검증 수정" --repo app --cl 4f2a1c9 --status doing
//
// 일감 키는 --issue 로 준다. 없으면 앙상블이 적어 두는 이 세션(ENSEMBLE_SESSION_ID)의 지금 일감(session-tasks.json),
// 그것도 없으면 이 세션이 마지막으로 기록된 일감, 그다음 앙상블이 세션에 넣어 주는 ENSEMBLE_ISSUE_KEY 를 쓴다.
// 세션이 일하는 중에 생긴 일감(AI-번호)은 환경 변수에 없고, 끝난 일감에서 풀려난 세션은 기록에 옛 일감이 남아 있어서
// 앙상블이 적어 두는 지금 일감을 먼저 본다.
// 커밋·push·p4 submit 과 단계·도우미의 갈라짐과 합쳐짐은 앙상블이 알아서 남기므로 이 스크립트가 필요 없다.
// 저장 위치는 ENSEMBLE_TASK_DIR, 없으면 Windows 에서 %LOCALAPPDATA%\EnsembleTasks 다.
// 사건은 events.jsonl 에 한 줄씩 덧붙이며, 앙상블이 파일 변경을 보고 보드와 작업 흐름을 갱신한다.

import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// unknown 은 화면에 "보류"로 보인다. hold 로 적어도 unknown 으로 남긴다.
const STATUSES = ['todo', 'doing', 'review', 'done', 'unknown', 'hold'];
const KINDS = ['born', 'assign', 'work', 'step', 'message', 'handoff', 'question', 'answer', 'feedback', 'fork', 'join', 'status', 'commit', 'push', 'note', 'report'];
const FIELDS = ['issue', 'kind', 'summary', 'title', 'status', 'repo', 'worktree', 'cl', 'evidence', 'cause', 'session', 'session-name', 'from', 'to', 'progress', 'purpose', 'vcs', 'branch'];
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

function usage(message) {
	if (message) {
		console.error(`오류: ${message}\n`);
	}
	console.error([
		'사용법: node task-event.mjs --kind <종류> --summary <한 줄 요약> [옵션]',
		'',
		'  --issue <키>        일감 키 (기본: 환경 변수 ENSEMBLE_ISSUE_KEY)',
		`  --kind <종류>       ${KINDS.join(', ')}`,
		'  --summary <글>      한 줄 요약',
		'  --title <글>        일감 제목 (보드 카드에 표시)',
		'  --status <상태>     todo(예정) | doing(진행 중) | review(검토, done 과 같음) | hold(보류, unknown 과 같음)',
		'  --repo <이름>       저장소',
		'  --worktree <경로>   작업 폴더',
		'  --cl <번호>         커밋 해시 또는 변경 목록 번호',
		'  --vcs <git|p4>      --cl 이 어느 저장소의 것인지',
		'  --branch <이름>     커밋한 브랜치 또는 p4 스트림',
		'  --progress <0-100>  이때의 완성도 (%)',
		'  --purpose <글>      일감의 목적 (born 에 적으면 보드와 흐름 머리에 보임)',
		'  --evidence <글>     근거 (원문, 출처, 명령 결과 등)',
		'  --cause <사건 ID>   원인이 확인된 앞선 사건의 ID',
		'  --session <ID>      세션 ID (기본: ENSEMBLE_SESSION_ID)',
		'  --from <ID> --to <ID>  세션 사이 메시지·인계의 보낸 쪽과 받는 쪽',
	].join('\n'));
	process.exit(message ? 2 : 0);
}

function parse(argv) {
	const values = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') {
			usage();
		}
		if (!arg.startsWith('--')) {
			usage(`알 수 없는 인수: ${arg}`);
		}
		const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
		if (!FIELDS.includes(name)) {
			usage(`알 수 없는 옵션: --${name}`);
		}
		const value = inline ?? argv[++i];
		if (value === undefined) {
			usage(`--${name} 의 값이 없습니다.`);
		}
		values[name] = value;
	}
	return values;
}

function taskDir() {
	const explicit = process.env.ENSEMBLE_TASK_DIR?.trim();
	if (explicit) {
		return explicit;
	}
	const windows = process.platform === 'win32';
	const base = windows ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local') : process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
	const current = join(base, windows ? 'EnsembleTasks' : 'ensemble-tasks');
	// 앙상블이 예전 이름 폴더를 아직 새 이름으로 옮기지 않았으면(옮기지 못했으면) 예전 폴더에 남긴다.
	const legacy = join(base, windows ? 'CodeOssTaskHistory' : 'code-oss-task-history');
	return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/**
 * 앙상블이 적어 두는 이 세션의 지금 일감. 세션이 맡은 일감이 없으면 null,
 * 앙상블이 이 세션을 모르면(다른 앱의 세션, 옛 앙상블) undefined.
 */
function currentIssueKey(dir, sessionId) {
	if (!sessionId) {
		return undefined;
	}
	try {
		const current = JSON.parse(readFileSync(join(dir, 'session-tasks.json'), 'utf8'));
		if (current && typeof current === 'object' && Object.hasOwn(current, sessionId)) {
			return typeof current[sessionId] === 'string' ? current[sessionId] : null;
		}
	} catch {
		// 아직 없거나 읽을 수 없다. 기록에서 찾는다.
	}
	return undefined;
}

/** 이 세션이 마지막으로 기록된 일감의 키. */
function sessionIssueKey(dir, sessionId) {
	const file = join(dir, 'events.jsonl');
	if (!sessionId || !existsSync(file)) {
		return undefined;
	}
	let found;
	for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
		try {
			const event = line.trim() ? JSON.parse(line) : undefined;
			if (event?.sessionId === sessionId && KEY.test(event.issueKey ?? '')) {
				found = event.issueKey;
			}
		} catch {
			// 깨진 줄은 건너뛴다.
		}
	}
	return found;
}

const values = parse(process.argv.slice(2));
const dir = taskDir();
const sessionId = values.session ?? process.env.ENSEMBLE_SESSION_ID ?? undefined;
const current = values.issue ? undefined : currentIssueKey(dir, sessionId);
if (current === null) {
	usage('이 세션은 지금 맡은 일감이 없습니다. 새 일을 시작하면(work_status) 일감이 생깁니다. 다른 일감에 남기려면 --issue 로 주세요.');
}
const issueKey = (values.issue ?? current ?? sessionIssueKey(dir, sessionId) ?? process.env.ENSEMBLE_ISSUE_KEY ?? '').trim().toUpperCase();
if (!KEY.test(issueKey)) {
	usage('일감 키가 없거나 형식이 다릅니다. --issue PROJ-123 처럼 주세요.');
}
if (!values.kind) {
	usage('--kind 가 필요합니다.');
}
if (!KINDS.includes(values.kind)) {
	usage(`--kind 는 ${KINDS.join(', ')} 중 하나여야 합니다.`);
}
if (!values.summary) {
	usage('--summary 가 필요합니다.');
}
if (values.status && !STATUSES.includes(values.status)) {
	usage(`--status 는 ${STATUSES.join(', ')} 중 하나여야 합니다.`);
}
if (values.status === 'done') { values.status = 'review'; }
if (values.status === 'hold') {
	values.status = 'unknown';
}
const progress = values.progress === undefined ? undefined : Number(values.progress);
if (progress !== undefined && !(Number.isInteger(progress) && progress >= 0 && progress <= 100)) {
	usage('--progress 는 0 에서 100 사이의 정수여야 합니다.');
}
if (values.vcs && values.vcs !== 'git' && values.vcs !== 'p4') {
	usage('--vcs 는 git 이나 p4 여야 합니다.');
}

const event = {
	id: randomUUID(),
	ts: Date.now(),
	issueKey,
	kind: values.kind,
	summary: values.summary.replace(/\s+/g, ' ').trim(),
	sessionId,
	sessionName: values['session-name'] ?? process.env.SESSION_CHAT_SESSION_NAME ?? undefined,
	fromSessionId: values.from,
	toSessionId: values.to,
	repo: values.repo,
	worktree: values.worktree,
	cl: values.cl,
	vcs: values.vcs,
	branch: values.branch,
	progress,
	purpose: values.purpose,
	evidence: values.evidence,
	status: process.env.ENSEMBLE_HELPER_OF ? undefined : values.status,
	causeId: values.cause,
	title: values.title,
};

mkdirSync(dir, { recursive: true });
// 덧붙이고 바로 디스크에 내린다. 곧바로 전기가 나가도 남은 사건이 사라지지 않는다.
// 전에 꺼져 마지막 줄이 반쯤 쓰였으면 줄을 바꾼 뒤 덧붙인다 (이 사건이 깨진 줄에 붙어 함께 버려지지 않게).
const fd = openSync(join(dir, 'events.jsonl'), 'a+');
try {
	const size = fstatSync(fd).size;
	let prefix = '';
	if (size > 0) {
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		prefix = last[0] === 0x0a ? '' : '\n';
	}
	writeSync(fd, prefix + JSON.stringify(event) + '\n');
	fsyncSync(fd);
} finally {
	closeSync(fd);
}
console.log(`기록했습니다: ${issueKey} ${event.kind} (사건 ID ${event.id})`);
