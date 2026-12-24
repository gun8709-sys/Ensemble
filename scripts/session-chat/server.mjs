#!/usr/bin/env node
// session-chat MCP 서버 (stdio).
// Claude·Codex 세션 안에서 실행되어, 세션 버스 데몬을 거쳐 다른 세션을 찾고 메시지를 주고받게 한다.
// 외부 의존성 없이 MCP(JSON-RPC 2.0, 한 줄에 메시지 하나)를 직접 처리한다.
//
// 환경 변수
//   SESSION_CHAT_STATE_DIR     버스 상태 디렉터리. 같은 버스를 쓰려면 모든 세션이 같은 값을 써야 한다.
//   SESSION_CHAT_SESSION_ID    이 세션의 고정 ID. 앙상블이 만든 세션은 앙상블이 넣어 준다.
//   SESSION_CHAT_SESSION_NAME  이 세션의 별칭.
//   SESSION_CHAT_HIDE_TOOLS    보이지 않을 도구 이름 (쉼표로 여럿). 앙상블에서 꺼 둔 기능의 도구를 뺀다.
//   SESSION_CHAT_KIND          claude | codex | 기타.
//   SESSION_CHAT_OWNED         1 이면 앙상블이 띄운 세션. 이름은 앙상블이 정하므로 시작할 때 받은 이름으로 덮어쓰지 않는다.

import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { BusClient, BusRequestError, resolveStateDir } from './transport.mjs';

const SERVER_INFO = { name: 'session-chat', title: '세션 채팅 버스', version: '0.1.0' };
const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-06-18';

/** 앙상블에서 꺼 둔 기능의 도구. */
const HIDDEN_TOOLS = new Set((process.env.SESSION_CHAT_HIDE_TOOLS ?? '').split(',').map(name => name.trim()).filter(Boolean));

const INSTRUCTIONS = [
	'같은 PC의 다른 에이전트 세션과 메시지를 주고받는 버스입니다.',
	'session_find 로 세션 목록을 보고, session_send 로 이름이나 ID를 지정해 보냅니다.',
	'전체 공지를 명시한 경우에만 session_broadcast를 쓰세요. 발신자를 제외한 모든 접속 세션에 보냅니다.',
	'받은 메시지는 session_inbox 로 확인합니다. 같은 이름의 세션이 여럿이면 ID로 지정하세요.',
	'작업을 시작하거나 단계가 바뀌면 work_status 로 지금 하는 일을 알리세요. 사용자는 관리창에서 그것으로 각 세션의 작업을 봅니다.',
	!HIDDEN_TOOLS.has('request_helpers') && '일을 나눠 빨리 끝내야 하면 request_helpers 로 도우미 세션을 받아 일을 맡기세요 (앙상블이 띄운 세션에서만 됩니다).',
	'버스에 걸린 공지(예: 사용자가 정한 리뷰어)는 사용자가 정한 규칙이니 따르고, 다시 보려면 session_notices 를 쓰세요.',
].filter(Boolean).join(' ');

const STEP_STATUSES = new Set(['pending', 'active', 'done']);
/** 싣는 단계 수. 넘는 뒤쪽은 버리지 않고 한 단계로 묶는다 (앙상블의 sessionWork.ts 와 같다). */
const MAX_STEPS = 100;
/** request_helpers 한 번에 요청할 수 있는 도우미 수. 앙상블의 MAX_HELPERS_PER_REQUEST 와 같다. 몇 개를 바로 띄울지는 앙상블이 PC 자원을 보고 정한다. */
const MAX_HELPERS_PER_REQUEST = 16;
/** 앙상블이 도우미를 만들어 응답할 때까지 기다리는 시간. */
const HELPER_WAIT_MS = 60_000;

const TOOLS = [
	{
		name: 'session_whoami',
		title: '내 세션 정보',
		description: '이 세션이 버스에 등록된 ID, 별칭, 종류, 읽지 않은 메시지 수를 알려 준다.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
	},
	{
		name: 'session_notices',
		title: '버스 공지 보기',
		description: '세션 버스에 걸린 공지(예: 사용자가 정한 리뷰어와 리뷰 받는 규칙)를 모두 보여 준다. 공지는 사용자가 정한 규칙이니 따른다.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
	},
	{
		name: 'session_register',
		title: '세션 등록·별칭 변경',
		description: '이 세션을 버스에 등록하거나 별칭을 바꾼다. 처음 연결될 때 자동 등록되므로 보통은 별칭을 바꿀 때만 쓴다.',
		inputSchema: {
			type: 'object',
			properties: {
				name: { type: 'string', description: '다른 세션에게 보일 별칭' },
			},
			additionalProperties: false,
		},
	},
	{
		name: 'session_find',
		title: '세션 찾기',
		description: '버스에 등록된 세션 목록을 돌려준다. query 를 주면 이름·ID·종류·작업 폴더에 그 글자가 들어간 세션만 고른다.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: '찾을 글자 (생략하면 전체)' },
				include_offline: { type: 'boolean', description: '연결이 끊긴 세션도 포함할지 여부. 기본값 false' },
			},
			additionalProperties: false,
		},
	},
	{
		name: 'session_send',
		title: '세션에 메시지 보내기',
		description: '다른 세션에 메시지를 보낸다. to 에는 세션 ID 또는 별칭을 쓴다. 상대가 쉬고 있으면 깨어나서 같은 대화에서 이어 간다.',
		inputSchema: {
			type: 'object',
			properties: {
				to: { type: 'string', description: '받는 세션의 ID 또는 별칭' },
				message: { type: 'string', description: '보낼 내용' },
				reply_to: { type: 'string', description: '답장 대상 메시지 ID (선택)' },
			},
			required: ['to', 'message'],
			additionalProperties: false,
		},
	},
	{
		name: 'session_broadcast',
		title: '접속한 세션에 전체 공지',
		description: '전체 공지 요청에만 사용합니다. 발신자를 제외한 접속 세션 모두에 한 번 보내고, 쉬는 앙상블 세션은 깨웁니다. 개별 메시지는 session_send를 쓰세요.',
		inputSchema: {
			type: 'object',
			properties: { message: { type: 'string', description: '전체 공지 내용' } },
			required: ['message'],
			additionalProperties: false,
		},
	},
	{
		name: 'session_inbox',
		title: '받은 메시지 확인',
		description: '이 세션 앞으로 온 메시지 중 아직 읽지 않은 것을 가져온다. peek 가 true 면 읽음 처리하지 않는다.',
		inputSchema: {
			type: 'object',
			properties: {
				peek: { type: 'boolean', description: '읽음 처리 없이 보기만 할지 여부. 기본값 false' },
			},
			additionalProperties: false,
		},
	},
	{
		name: 'work_status',
		title: '지금 하는 일 알리기',
		description: [
			'사용자의 관리창에 이 세션이 지금 무슨 작업을 하는지 알린다.',
			'task 에는 도구 이름이 아니라 작업 내용을 한 줄로 쓴다 (예: "로그인 화면 오류 원인 찾는 중").',
			'단계가 여럿이면 steps 에 단계 목록과 각 단계의 상태(pending, active, done)를 함께 보낸다.',
			'작업을 시작할 때와 단계가 바뀔 때 부른다.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				task: { type: 'string', description: '지금 하는 일 (한 줄)' },
				alias: { type: 'string', description: '일감 이름 (4~20자 명사구, 예: "결제 화면 오류 수정"). 새 일을 시작하며 처음 알릴 때 준다. 일감과 이 세션의 이름이 되고 일감이 완료될 때까지 바뀌지 않으니, 지금 단계가 아니라 맡은 일 전체를 나타내게 짓는다.' },
				steps: {
					type: 'array',
					description: '작업 단계 목록 (선택). 진행 중인 단계는 하나만 active 로 둔다.',
					items: {
						type: 'object',
						properties: {
							text: { type: 'string', description: '단계 내용' },
							status: { type: 'string', enum: ['pending', 'active', 'done'], description: '단계 상태' },
						},
						required: ['text', 'status'],
						additionalProperties: false,
					},
				},
			},
			required: ['task'],
			additionalProperties: false,
		},
	},
	{
		name: 'request_helpers',
		title: '도우미 세션 요청',
		description: [
			'일을 나눠 빨리 끝내려고 도우미 세션을 요청한다. 같은 작업 폴더에 전용 도우미 세션을 만들어 일을 하나씩 맡긴다.',
			'일마다 kind로 Claude 또는 코덱스를 요청할 수 있다. 사용 금지 설정과 사용량에 따라 다른 AI가 배정될 수 있다. 사용 가능한 AI가 없으면 배정하지 않는다.',
			'도우미가 끝내면 결과가 이 대화에 "[도우미 결과]" 메시지로 온다.',
			'서로 같은 파일을 고치지 않게 나누고, instruction 에 맡길 일과 끝낼 조건을 자세히 쓴다.',
			'도우미 수는 정해져 있지 않다. 서로 기다리지 않고 따로 끝낼 수 있는 조각으로, 전체가 가장 빨리 끝나는 수만큼 나눠 요청한다 (너무 잘게 나누면 맡기고 합치는 품이 더 든다).',
			`한 번에 ${MAX_HELPERS_PER_REQUEST}개까지 요청할 수 있다. 앙상블은 떠 있는 모든 에이전트가 함께 지금 PC 에서 쓸 수 있는 CPU·메모리(다른 프로그램이 쓰고 남은 것)의 90% 까지 쓰도록, 지금 잰 자원 상태로 그 안에서 바로 띄우고 나머지는 자원이 나는 대로 차례로 띄운다.`,
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				tasks: {
					type: 'array',
					description: '도우미에게 맡길 일 목록',
					minItems: 1,
					maxItems: MAX_HELPERS_PER_REQUEST,
					items: {
						type: 'object',
						properties: {
							title: { type: 'string', description: '맡길 일의 짧은 이름. 도우미 세션의 이름이 된다 (예: "로그인 화면 시험 작성")' },
							instruction: { type: 'string', description: '도우미에게 줄 지시. 맡을 범위, 고칠 파일, 끝낼 조건을 쓴다.' },
							kind: { type: 'string', enum: ['claude', 'codex'], description: '선호하는 도우미 AI. 생략하면 자동 배정한다.' },
							model: { type: 'string', description: '대상 AI에 요청할 모델. 요청 세션의 모델 이하로 제한한다.' },
							effort: { type: 'string', description: '대상 AI에 요청할 생각 깊이. 요청 세션 이하로 제한한다.' },
						},
						required: ['title', 'instruction'],
						additionalProperties: false,
					},
				},
				reason: { type: 'string', description: '도우미가 필요한 까닭 (한 줄, 선택)' },
			},
			required: ['tasks'],
			additionalProperties: false,
		},
	},
];

/** 도우미 이름. 앙상블(sessionDispatch.helperTitle)과 같은 규칙으로 다듬어 요청과 응답을 맞춘다. */
function helperTitle(title) {
	return typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
}

// 세션 엔진과 같은 규칙으로 정규화하고 같은 응답을 두 번 돌려주지 않는다.
const usedGrants = new Map();
let savingGrants = Promise.resolve();
function normalizeHelperTasks(args) {
	const flat = (value, limit) => {
		const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
		return text.length > limit ? text.slice(0, limit - 1) + '…' : text || undefined;
	};
	const tasks = (Array.isArray(args?.tasks) ? args.tasks : [])
		.map(task => ({
			title: helperTitle(task?.title),
			kind: flat(task?.kind, 10)?.toLowerCase(),
			instruction: typeof task?.instruction === 'string' ? task.instruction.trim().slice(0, 20000) : '',
			model: flat(task?.model, 80),
			effort: flat(task?.effort, 20)?.toLowerCase(),
		}))
		.filter(task => task.title && task.instruction)
		.slice(0, MAX_HELPERS_PER_REQUEST);
	if (!tasks.length) {
		throw new BusRequestError('invalid_argument', '맡길 일(tasks)에 title 과 instruction 을 채우세요.');
	}
	return tasks;
}

function delay(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

/** work_status 입력을 검사해 버스에 실을 모양으로 바꾼다. */
function normalizeWorkStatus(args) {
	const task = typeof args?.task === 'string' ? args.task.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
	if (!task) {
		throw new BusRequestError('invalid_argument', '지금 하는 일(task)을 한 줄로 쓰세요.');
	}
	const steps = (Array.isArray(args.steps) ? args.steps : [])
		.filter(step => step && typeof step.text === 'string' && step.text.trim())
		.map(step => ({ text: step.text.replace(/\s+/g, ' ').trim().slice(0, 160), status: STEP_STATUSES.has(step.status) ? step.status : 'pending' }));
	if (steps.length > MAX_STEPS) {
		const rest = steps.splice(MAX_STEPS - 1);
		const status = rest.every(step => step.status === 'done') ? 'done' : rest.some(step => step.status === 'active') ? 'active' : 'pending';
		steps.push({ text: `그 밖의 단계 ${rest.length}개`, status });
	}
	return { task, steps, at: Date.now() };
}

// ---- 세션 신원 ----

const identity = {
	sessionId: (process.env.SESSION_CHAT_SESSION_ID ?? '').trim() || `s-${crypto.randomBytes(4).toString('hex')}`,
	name: (process.env.SESSION_CHAT_SESSION_NAME ?? '').trim() || undefined,
	kind: (process.env.SESSION_CHAT_KIND ?? '').trim() || undefined,
	explicitName: !!(process.env.SESSION_CHAT_SESSION_NAME ?? '').trim(),
};

function inferKind(clientName) {
	const lower = (clientName ?? '').toLowerCase();
	if (lower.includes('claude')) {
		return 'claude';
	}
	if (lower.includes('codex')) {
		return 'codex';
	}
	return 'other';
}

// ---- 버스 연결 ----

let bus;
let connecting;

/**
 * 버스 공지 (예: 리뷰어 지정). 시작할 때 받은 공지는 시작 안내문(instructions)에 넣고, 안내문이 이미 나간 뒤에 받은 공지는
 * 다음 도구 응답 앞에 한 번 붙인다. 버스는 등록할 때 이 세션이 공지를 본 것으로 쳐서 같은 공지를 메시지로 다시 보내지 않는다.
 */
let lateNotices = [];
let instructionsSent = false;
const shownNotices = new Map(); // 공지 ID → 이 세션에 보여 준 판
// 이 프로세스를 깨운 공지는 첫 메시지에 전문이 들어 있다.
// 공지 ID와 판에는 /가 없으며 이 형식은 Codex의 TOML 인자에서도 그대로 유지된다.
const [wakeId, wakeVersion] = (process.env.SESSION_CHAT_NOTICE_KEY ?? '').split('/');
if (wakeId && wakeVersion) shownNotices.set(wakeId, wakeVersion);

function formatNotices(notices) {
	return notices.map(notice => `- ${notice.title}${notice.from?.name ? ` (${notice.from.name})` : ''}: ${notice.text.replace(/\s*\n\s*/g, ' ')}`).join('\n');
}

async function ensureBus() {
	if (bus?.connected) {
		return bus;
	}
	connecting ??= (async () => {
		const client = new BusClient({ stateDir: resolveStateDir(), clientKind: 'mcp' });
		await client.connect();
		client.on('close', () => {
			if (bus === client) {
				bus = undefined;
			}
		});
		const registered = await client.request('register', {
			role: 'agent',
			sessionId: identity.sessionId,
			name: identity.name,
			kind: identity.kind,
			cwd: process.cwd(),
			pid: process.ppid,
			// 앙상블이 띄운 세션의 이름은 앙상블이 하는 일에 맞춰 바꾼다. 시작할 때 받은 이름으로 덮어쓰지 않는다.
			rename: identity.explicitName && process.env.SESSION_CHAT_OWNED !== '1',
			// 공지는 이 서버가 시작 안내문이나 다음 도구 응답에 실어 전한다 (버스가 메시지로 따로 보내지 않게)
			noticesInPrompt: true,
		});
		// 이미 보여 준 판은 다시 붙이지 않는다 (버스가 끊겼다 다시 붙어도 한 번만)
		const notices = (Array.isArray(registered?.notices) ? registered.notices : [])
			.filter(notice => !(notice.exclude ?? []).includes(identity.sessionId) && notice.from?.id !== identity.sessionId && shownNotices.get(notice.id) !== notice.version);
		for (const notice of notices) {
			shownNotices.set(notice.id, notice.version);
		}
		if (instructionsSent) {
			lateNotices = [...lateNotices, ...notices];
		} else {
			startupNotices = notices;
		}
		bus = client;
		return client;
	})().finally(() => { connecting = undefined; });
	return connecting;
}

let startupNotices = [];

/** 시작 안내문에 넣을 공지를 받는다. 버스가 늦으면 기다리지 않는다 (그때는 다음 도구 응답에 붙는다). */
async function noticesForInstructions() {
	try {
		await Promise.race([ensureBus(), delay(1500).then(() => { throw new Error('timeout'); })]);
		return startupNotices;
	} catch {
		return [];
	}
}

// ---- 도구 구현 ----

const STATE_LABELS = { awake: '깨어 있음', idle: '쉬는 중', busy: '작업 중', offline: '연결 끊김' };

function describeSession(session) {
	const parts = [`${session.name} (ID ${session.id})`, session.kind, STATE_LABELS[session.state] ?? session.state];
	if (session.cwd) {
		parts.push(session.cwd);
	}
	return parts.join(' · ');
}

function formatMessage(message) {
	const time = new Date(message.ts).toLocaleString('ko-KR', { hour12: false });
	const reply = message.replyTo ? ` (답장 대상 ${message.replyTo})` : '';
	return `[${time}] ${message.from?.name ?? '알 수 없음'} (ID ${message.from?.id ?? '?'}) → 메시지 ID ${message.id}${reply}\n${message.text}`;
}

async function unreadHint(client) {
	try {
		const { remaining } = await client.request('inbox', { sessionId: identity.sessionId, peek: true, max: 1 });
		return remaining > 0 ? `\n\n읽지 않은 메시지가 ${remaining}건 있습니다. session_inbox 로 확인하세요.` : '';
	} catch {
		return '';
	}
}

const toolHandlers = {
	async session_whoami() {
		const client = await ensureBus();
		const { sessions } = await client.request('find', { query: identity.sessionId, includeOffline: true });
		const me = sessions.find(session => session.id === identity.sessionId);
		const lines = [
			me ? describeSession(me) : `ID ${identity.sessionId} (등록 정보를 찾지 못했습니다)`,
			`버스 상태 디렉터리: ${client.stateDir}`,
			`읽지 않은 메시지: ${me?.pendingCount ?? 0}건`,
		];
		return lines.join('\n');
	},

	async session_notices() {
		const client = await ensureBus();
		const { notices } = await client.request('notices');
		const mine = notices.filter(notice => !(notice.exclude ?? []).includes(identity.sessionId) && notice.from?.id !== identity.sessionId);
		const own = notices.filter(notice => notice.from?.id === identity.sessionId || (notice.exclude ?? []).includes(identity.sessionId));
		if (!notices.length) {
			return '걸린 공지가 없습니다.';
		}
		for (const notice of mine) {
			shownNotices.set(notice.id, notice.version);
		}
		lateNotices = lateNotices.filter(notice => !mine.some(item => item.id === notice.id));
		const lines = [];
		if (mine.length) {
			lines.push(`공지 ${mine.length}건 (사용자가 정한 규칙이니 따르세요)`, formatNotices(mine));
		}
		if (own.length) {
			lines.push(`${lines.length ? '\n' : ''}이 세션에 관한 공지 ${own.length}건 (다른 세션들이 받은 내용)`, formatNotices(own));
		}
		return lines.join('\n');
	},

	async session_register(args) {
		const client = await ensureBus();
		const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined;
		if (name) {
			identity.name = name;
			identity.explicitName = true;
		}
		const { session } = await client.request('register', {
			role: 'agent',
			sessionId: identity.sessionId,
			name: identity.name,
			kind: identity.kind,
			cwd: process.cwd(),
			pid: process.ppid,
			rename: !!name,
		});
		const note = name && session.name !== name ? `\n별칭은 이 세션을 소유한 앱에서 "${session.name}" 로 정해 두어 바뀌지 않았습니다.` : '';
		return `등록되었습니다: ${describeSession(session)}${note}`;
	},

	async session_find(args) {
		const client = await ensureBus();
		const { sessions } = await client.request('find', {
			query: typeof args.query === 'string' ? args.query : undefined,
			includeOffline: args.include_offline === true,
		});
		if (!sessions.length) {
			return '조건에 맞는 세션이 없습니다.';
		}
		const lines = sessions.map(session => `- ${describeSession(session)}${session.id === identity.sessionId ? ' ← 이 세션' : ''}`);
		return `세션 ${sessions.length}개\n${lines.join('\n')}${await unreadHint(client)}`;
	},

	async session_send(args) {
		if (typeof args.to !== 'string' || !args.to.trim()) {
			throw new BusRequestError('invalid_argument', '받는 세션(to)을 지정하세요.');
		}
		if (typeof args.message !== 'string' || !args.message.trim()) {
			throw new BusRequestError('invalid_argument', '보낼 내용(message)이 비어 있습니다.');
		}
		const client = await ensureBus();
		const result = await client.request('send', {
			from: identity.sessionId,
			to: args.to,
			text: args.message,
			replyTo: typeof args.reply_to === 'string' ? args.reply_to : undefined,
		});
		const how = result.delivered === 'pushed'
			? '상대 세션에 바로 전달했습니다.'
			: '상대 세션의 받은 편지함에 넣었습니다. 상대가 session_inbox 를 확인하면 읽습니다.';
		return `보냈습니다 → ${describeSession(result.to)}\n메시지 ID ${result.messageId}. ${how}${await unreadHint(client)}`;
	},

	async session_broadcast(args) {
		if (typeof args.message !== 'string' || !args.message.trim()) {
			throw new BusRequestError('invalid_argument', '전체 공지 내용이 비어 있습니다.');
		}
		const client = await ensureBus();
		const { sessions } = await client.request('find', { includeOffline: false });
		const targets = sessions.filter(session => session.online && session.id !== identity.sessionId);
		const results = await Promise.allSettled(targets.map(session => client.request('send', {
			from: identity.sessionId, to: session.id, text: args.message, meta: { broadcast: true },
		})));
		let pushed = 0;
		const failed = [];
		for (const [index, result] of results.entries()) {
			if (result.status === 'rejected') failed.push(targets[index].id);
			else if (result.value.delivered === 'pushed') pushed++;
		}
		const queued = targets.length - pushed - failed.length;
		return `전체 공지 · 직접 전달 ${pushed}개 · 받은 편지함 ${queued}개` +
			(failed.length ? ` · 전달 실패 ${failed.join(', ')}` : '');
	},

	async session_inbox(args) {
		const client = await ensureBus();
		const { messages, remaining } = await client.request('inbox', { sessionId: identity.sessionId, peek: args.peek === true });
		if (!messages.length) {
			return '새 메시지가 없습니다.';
		}
		const tail = args.peek === true ? `\n\n(읽음 처리하지 않았습니다. 남은 메시지 ${remaining}건)` : '';
		return `새 메시지 ${messages.length}건\n\n${messages.map(formatMessage).join('\n\n')}${tail}`;
	},

	async work_status(args) {
		const work = normalizeWorkStatus(args);
		// 앙상블이 소유한 세션은 앙상블이 이 도구 호출을 직접 읽는다.
		// 다른 앱의 세션도 관리창에 보이도록 버스의 세션 정보에도 남긴다. 버스가 없어도 실패로 보지 않는다.
		try {
			const client = await ensureBus();
			await client.request('update', { sessionId: identity.sessionId, meta: { work } });
		} catch {
			// 버스에 닿지 않는다.
		}
		const done = work.steps.filter(step => step.status === 'done').length;
		return work.steps.length
			? `관리창에 알렸습니다: ${work.task} (${done}/${work.steps.length} 단계)`
			: `관리창에 알렸습니다: ${work.task}`;
	},

	async request_helpers(args) {
		const tasks = normalizeHelperTasks(args);
		const fingerprint = crypto.createHash('sha256').update(JSON.stringify(tasks.map(t =>
			[t.title, t.kind, t.instruction, t.model, t.effort]))).digest('hex');
		const started = Date.now();
		for (const [id, at] of usedGrants) if (at < started - HELPER_WAIT_MS) usedGrants.delete(id);
		const client = await ensureBus();
		// 앙상블은 이 도구 호출을 대화 흐름에서 직접 읽고 도우미를 만든 뒤, 이 세션의 버스 정보(helperGrant)에 결과를 남긴다.
		while (Date.now() - started < HELPER_WAIT_MS) {
			const { sessions } = await client.request('find', { query: identity.sessionId, includeOffline: true });
			const meta = sessions.find(session => session.id === identity.sessionId)?.meta;
			const replies = Array.isArray(meta?.helperReplies) ? meta.helperReplies : [meta?.helperGrant];
			for (const item of Array.isArray(meta?.usedHelperGrants) ? meta.usedHelperGrants : []) {
				if (item?.id && item.at >= started - HELPER_WAIT_MS) usedGrants.set(item.id, item.at);
			}
			const grant = replies.find(item => item?.id && item.fingerprint === fingerprint
				&& !usedGrants.has(item.id) && typeof item.at === 'number' && item.at >= started - HELPER_WAIT_MS);
			if (grant) {
				usedGrants.set(grant.id, grant.at);
				// 재시작 뒤에도 같은 응답을 재사용하지 않도록 버스에 소비 기록을 남긴다.
				savingGrants = savingGrants.catch(() => {}).then(() => client.request('update', {
					sessionId: identity.sessionId,
					meta: { usedHelperGrants: [...usedGrants].slice(-64).map(([id, at]) => ({ id, at })) },
				}));
				await savingGrants;
				const helpers = Array.isArray(grant.helpers) ? grant.helpers : [];
				const queued = Array.isArray(grant.queued) ? grant.queued.filter(title => typeof title === 'string') : [];
				if (!helpers.length && !queued.length) {
					return `도우미를 받지 못했습니다. ${grant.note ?? ''}`.trim();
				}
				const lines = helpers.map(helper => `- ${helper.name} (ID ${helper.id}) · 맡은 일: ${helper.title}${helper.detail ? ` · ${helper.detail}` : ''}`);
				return [
					helpers.length ? `도우미 세션 ${helpers.length}개를 받아 일을 맡겼습니다.` : undefined,
					...lines,
					queued.length && grant.waitingForProvider ? `AI 사용량 한도 해제 또는 업데이트 완료를 기다리는 작업 ${queued.length}개: ${queued.join(', ')}` :
					queued.length ? `PC 자원${grant.usage ? `(${grant.usage})` : ''}이 모자라 ${queued.length}개는 줄 세웠습니다. 자원이 나는 대로 앙상블이 도우미를 띄워 맡깁니다: ${queued.join(', ')}` : undefined,
					grant.note ? `참고: ${grant.note}` : undefined,
					'',
					'각 도우미의 결과는 끝나는 대로 이 대화에 "[도우미 결과]" 메시지로 옵니다. 그동안 남은 일을 계속하세요.',
					'도우미에게 더 전할 말이 있으면 session_send 로 그 ID 에 보내세요.',
				].filter(line => line !== undefined).join('\n');
			}
			await delay(400);
		}
		return '앙상블의 응답이 없습니다. 이 세션이 앙상블에서 띄운 세션이 아니거나 앙상블이 꺼져 있습니다. 혼자 이어서 하세요.';
	},
};

// ---- JSON-RPC ----

function write(message) {
	process.stdout.write(JSON.stringify(message) + '\n');
}

function reply(id, result) {
	write({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
	write({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(request) {
	const { id, method, params } = request;
	switch (method) {
		case 'initialize': {
			const requested = params?.protocolVersion;
			const clientName = params?.clientInfo?.name;
			identity.kind ??= inferKind(clientName);
			identity.name ??= `${identity.kind === 'other' ? (clientName || '세션') : identity.kind}-${path.basename(process.cwd()) || 'home'}`;
			const notices = await noticesForInstructions();
			instructionsSent = true;
			reply(id, {
				protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL,
				capabilities: { tools: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions: notices.length
					? `${INSTRUCTIONS}\n\n세션 버스 공지 (사용자가 정한 규칙이니 따르세요. 바뀌거나 내려가면 메시지로 알려 드립니다. 다시 보려면 session_notices):\n${formatNotices(notices)}`
					: INSTRUCTIONS,
			});
			return;
		}
		case 'ping':
			reply(id, {});
			return;
		case 'tools/list':
			reply(id, { tools: TOOLS.filter(tool => !HIDDEN_TOOLS.has(tool.name)) });
			return;
		case 'tools/call': {
			const name = params?.name;
			const handler = typeof name === 'string' && !HIDDEN_TOOLS.has(name) && Object.hasOwn(toolHandlers, name) ? toolHandlers[name] : undefined;
			if (!handler) {
				replyError(id, -32602, `알 수 없는 도구입니다: ${name}`);
				return;
			}
			try {
				let text = await handler(params?.arguments ?? {});
				if (lateNotices.length) {
					// 시작 안내문이 나간 뒤에 붙은 버스에서 받은 공지: 한 번만 앞에 붙인다
					text = `[세션 버스 공지] 사용자가 정한 규칙이니 따르세요.\n${formatNotices(lateNotices)}\n\n${text}`;
					lateNotices = [];
				}
				reply(id, { content: [{ type: 'text', text }], isError: false });
			} catch (error) {
				let text = error instanceof BusRequestError ? error.message : `세션 버스 오류: ${error?.message ?? error}`;
				const candidates = error?.data?.candidates;
				if (Array.isArray(candidates) && candidates.length) {
					text += `\n${candidates.map(session => `- ${describeSession(session)}`).join('\n')}`;
				}
				reply(id, { content: [{ type: 'text', text }], isError: true });
			}
			return;
		}
		default:
			replyError(id, -32601, `지원하지 않는 요청입니다: ${method}`);
	}
}

function handleLine(line) {
	const text = line.trim();
	if (!text) {
		return;
	}
	let message;
	try {
		message = JSON.parse(text);
	} catch {
		replyError(null, -32700, 'JSON을 해석하지 못했습니다.');
		return;
	}
	if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
		return; // 응답이나 알 수 없는 형식은 무시한다.
	}
	if (message.id === undefined || message.id === null) {
		// 알림. 초기화가 끝나면 버스에 미리 등록해 둔다.
		if (message.method === 'notifications/initialized') {
			ensureBus().catch(error => process.stderr.write(`[session-chat] 버스 연결 실패: ${error?.message ?? error}\n`));
		}
		return;
	}
	handleRequest(message).catch(error => {
		replyError(message.id, -32603, `내부 오류: ${error?.message ?? error}`);
	});
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', handleLine);
input.on('close', () => {
	bus?.close();
	process.exit(0);
});
