#!/usr/bin/env node
// 세션 버스 데몬.
// 같은 PC·같은 사용자·같은 상태 디렉터리를 쓰는 세션(Claude, Codex, Code-OSS)들이
// 서로 찾고 메시지를 주고받게 해 준다.
//
// 연결의 두 가지 역할
//   owner : 에이전트 프로세스를 실제로 소유한 쪽(Code-OSS). 메시지를 푸시로 받아 세션을 깨운다.
//   agent : 에이전트 안에서 도는 MCP 서버. 소유자가 없으면 받은 편지함(inbox)에 쌓인 메시지를 가져간다.

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, attachLineReader, encode, resolveEndpoint, resolveStateDir } from './transport.mjs';

const MAX_TEXT_BYTES = 256 * 1024;
const MAX_PENDING_PER_SESSION = 500;
const OFFLINE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const HISTORY_MAX_BYTES = 5 * 1024 * 1024;
const SESSION_STATES = new Set(['awake', 'idle', 'busy']);
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

class BusError extends Error {
	constructor(code, message, data) {
		super(message);
		this.code = code;
		this.data = data;
	}
}

function envNumber(name, fallback) {
	const raw = process.env[name];
	if (raw === undefined || raw === '') {
		return fallback;
	}
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function randomId(prefix, bytes = 4) {
	return `${prefix}-${crypto.randomBytes(bytes).toString('hex')}`;
}

function cleanString(value, maxLength) {
	if (typeof value !== 'string') {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

/**
 * 데몬을 시작한다. 시험에서는 같은 프로세스 안에서 직접 호출한다.
 * @returns {Promise<{endpoint: string, stateDir: string, close: () => Promise<void>, closed: Promise<void>}>}
 */
export async function startDaemon(options = {}) {
	const stateDir = path.resolve(options.stateDir ?? resolveStateDir());
	const endpoint = options.endpoint ?? resolveEndpoint(stateDir);
	const idleExitMs = options.idleExitMs ?? envNumber('SESSION_CHAT_IDLE_EXIT_MS', 10 * 60 * 1000);
	const log = options.log ?? (() => { });
	fs.mkdirSync(stateDir, { recursive: true });

	const statePath = path.join(stateDir, 'state.json');
	const historyPath = path.join(stateDir, 'history.jsonl');
	const infoPath = path.join(stateDir, 'daemon.json');
	const startedAt = Date.now();

	/** @type {Map<string, any>} 세션 등록부 */
	const sessions = new Map();
	/** @type {Map<string, any[]>} 세션별 대기 메시지 */
	const pending = new Map();
	/**
	 * 공지 (버스 전체에 걸어 두는 알림 — 예: 앙상블의 리뷰어 지정). 지울 때까지 남는다.
	 * { id, title, text, version, from: { id, name }, exclude: [세션 ID], createdAt, updatedAt }
	 * @type {Map<string, any>}
	 */
	const notices = new Map();
	const connections = new Set();

	// ---- 저장과 복원 ----

	try {
		const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
		for (const session of Object.values(saved.sessions ?? {})) {
			if (session && typeof session.id === 'string' && ID_PATTERN.test(session.id)) {
				sessions.set(session.id, { ...session, state: 'offline' });
			}
		}
		for (const [sessionId, messages] of Object.entries(saved.pending ?? {})) {
			if (sessions.has(sessionId) && Array.isArray(messages) && messages.length) {
				pending.set(sessionId, messages.slice(-MAX_PENDING_PER_SESSION));
			}
		}
		for (const notice of Object.values(saved.notices ?? {})) {
			if (notice && typeof notice.id === 'string' && ID_PATTERN.test(notice.id) && typeof notice.text === 'string') {
				notices.set(notice.id, notice);
			}
		}
	} catch {
		// 저장 파일이 없거나 깨졌으면 빈 상태로 시작한다.
	}

	let saveTimer;
	function saveNow() {
		clearTimeout(saveTimer);
		saveTimer = undefined;
		const now = Date.now();
		for (const [id, session] of sessions) {
			const stale = now - (session.lastSeen ?? 0) > OFFLINE_RETENTION_MS;
			if (stale && !isOnline(id) && !pending.get(id)?.length) {
				sessions.delete(id);
			}
		}
		const body = JSON.stringify({
			version: PROTOCOL_VERSION,
			sessions: Object.fromEntries(sessions),
			pending: Object.fromEntries(pending),
			notices: Object.fromEntries(notices),
		}, undefined, '\t');
		const temp = `${statePath}.${process.pid}.tmp`;
		try {
			fs.writeFileSync(temp, body);
			fs.renameSync(temp, statePath);
		} catch (error) {
			log(`상태 저장 실패: ${error.message}`);
		}
	}
	function scheduleSave() {
		if (!saveTimer) {
			saveTimer = setTimeout(saveNow, 200);
		}
	}

	function appendHistory(message) {
		try {
			const stat = fs.existsSync(historyPath) ? fs.statSync(historyPath) : undefined;
			if (stat && stat.size > HISTORY_MAX_BYTES) {
				fs.renameSync(historyPath, `${historyPath}.1`);
			}
			fs.appendFileSync(historyPath, JSON.stringify(message) + '\n');
		} catch (error) {
			log(`기록 저장 실패: ${error.message}`);
		}
	}

	// ---- 세션 조회 ----

	function ownerOf(sessionId) {
		for (const connection of connections) {
			if (connection.owned.has(sessionId)) {
				return connection;
			}
		}
		return undefined;
	}

	function isOnline(sessionId) {
		for (const connection of connections) {
			if (connection.owned.has(sessionId) || connection.attached.has(sessionId)) {
				return true;
			}
		}
		return false;
	}

	function view(session) {
		const online = isOnline(session.id);
		return {
			id: session.id,
			name: session.name,
			kind: session.kind,
			cwd: session.cwd,
			pid: session.pid ?? null,
			state: online ? session.state : 'offline',
			online,
			owned: !!ownerOf(session.id),
			registeredAt: session.registeredAt,
			lastSeen: session.lastSeen,
			pendingCount: pending.get(session.id)?.length ?? 0,
			meta: session.meta ?? {},
		};
	}

	function listSessions({ query, includeOffline } = {}) {
		const needle = cleanString(query, 200)?.toLowerCase();
		const result = [];
		for (const session of sessions.values()) {
			const item = view(session);
			if (!includeOffline && !item.online) {
				continue;
			}
			if (needle) {
				const haystack = `${item.id}\n${item.name}\n${item.kind}\n${item.cwd}`.toLowerCase();
				if (!haystack.includes(needle)) {
					continue;
				}
			}
			result.push(item);
		}
		result.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		return result;
	}

	/** 받는 세션을 ID, 이름, 접두어 순으로 찾는다. 같은 이름이 여럿이면 ID를 요구한다. */
	function resolveTarget(to) {
		const key = cleanString(to, 200);
		if (!key) {
			throw new BusError('invalid_argument', '받는 세션(to)을 지정하세요.');
		}
		const exact = sessions.get(key);
		if (exact) {
			return exact;
		}
		const lower = key.toLowerCase();
		const all = [...sessions.values()];
		const tiers = [
			all.filter(s => s.name.toLowerCase() === lower && isOnline(s.id)),
			all.filter(s => s.name.toLowerCase() === lower),
			key.length >= 4 ? all.filter(s => s.id.toLowerCase().startsWith(lower)) : [],
			all.filter(s => s.name.toLowerCase().includes(lower) && isOnline(s.id)),
		];
		for (const candidates of tiers) {
			if (candidates.length === 1) {
				return candidates[0];
			}
			if (candidates.length > 1) {
				throw new BusError('ambiguous', `"${key}" 에 해당하는 세션이 ${candidates.length}개입니다. ID로 지정하세요.`, {
					candidates: candidates.map(view),
				});
			}
		}
		throw new BusError('not_found', `"${key}" 세션을 찾지 못했습니다. session_find 로 목록을 확인하세요.`);
	}

	// ---- 푸시 ----

	function push(connection, event) {
		if (!connection.socket.destroyed) {
			connection.socket.write(encode(event));
		}
	}

	function sessionsChanged() {
		scheduleSave();
		let list;
		for (const connection of connections) {
			if (connection.watch) {
				list ??= listSessions({ includeOffline: true });
				push(connection, { event: 'sessions', sessions: list });
			}
		}
	}

	function deliver(message) {
		for (const connection of connections) {
			if (connection.watch) {
				push(connection, { event: 'traffic', message });
			}
		}
		const owner = ownerOf(message.to);
		if (owner?.subscribed) {
			push(owner, { event: 'message', message });
			return 'pushed';
		}
		const queue = pending.get(message.to) ?? [];
		queue.push(message);
		while (queue.length > MAX_PENDING_PER_SESSION) {
			queue.shift();
		}
		pending.set(message.to, queue);
		scheduleSave();
		return 'queued';
	}

	function flushPending(connection, sessionId) {
		const queue = pending.get(sessionId);
		if (!queue?.length) {
			return;
		}
		pending.delete(sessionId);
		for (const message of queue) {
			push(connection, { event: 'message', message });
		}
		scheduleSave();
	}

	// ---- 공지 ----

	function noticeView(notice) {
		return { id: notice.id, title: notice.title, text: notice.text, version: notice.version, from: notice.from, exclude: notice.exclude ?? [], createdAt: notice.createdAt, updatedAt: notice.updatedAt };
	}

	/** 공지를 세션 하나에 메시지로 보낸다 (받은 편지함 또는 소유자 푸시). 본 판을 세션 정보에 남겨 같은 판을 두 번 보내지 않는다. */
	function deliverNotice(notice, session, verb) {
		session.noticesSeen = { ...(session.noticesSeen ?? {}), [notice.id]: notice.version };
		const message = {
			id: `m-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
			ts: Date.now(),
			from: { id: notice.from?.id ?? 'bus', name: notice.from?.name ?? '세션 버스 공지', kind: 'notice' },
			to: session.id,
			toName: session.name,
			text: `[${verb}] ${notice.title}\n${notice.text}`,
			replyTo: null,
			meta: { notice: notice.id, version: notice.version },
		};
		appendHistory(message);
		deliver(message);
	}

	/** 아직 이 판을 받지 않은 세션에 공지를 보낸다. markOnly 면 보낸 것으로만 친다 (시작 안내문에 이미 공지를 담은 세션). */
	function offerNotices(session, markOnly) {
		for (const notice of notices.values()) {
			if (session.noticesSeen?.[notice.id] === notice.version || (notice.exclude ?? []).includes(session.id) || notice.from?.id === session.id) {
				continue;
			}
			if (markOnly) {
				session.noticesSeen = { ...(session.noticesSeen ?? {}), [notice.id]: notice.version };
			} else {
				deliverNotice(notice, session, '공지');
			}
		}
	}

	// ---- 요청 처리 ----

	const operations = {
		hello(connection, params) {
			connection.kind = cleanString(params.client, 40) ?? 'unknown';
			connection.pid = Number.isInteger(params.pid) ? params.pid : null;
			return { protocol: PROTOCOL_VERSION, daemonPid: process.pid, stateDir, endpoint, startedAt };
		},

		ping() {
			return { now: Date.now() };
		},

		register(connection, params) {
			const role = params.role === 'owner' ? 'owner' : 'agent';
			const id = cleanString(params.sessionId, 128) ?? randomId('s');
			if (!ID_PATTERN.test(id)) {
				throw new BusError('invalid_argument', '세션 ID에는 영문, 숫자, _ . : - 만 쓸 수 있습니다.');
			}
			const now = Date.now();
			let session = sessions.get(id);
			const created = !session;
			if (!session) {
				session = { id, name: '', kind: 'other', cwd: '', pid: null, state: 'awake', registeredAt: now, lastSeen: now, meta: {} };
				sessions.set(id, session);
			}
			// 소유자가 붙인 별칭은 에이전트 쪽 등록이 덮어쓰지 못한다.
			const mayRename = role === 'owner' || created || !session.name || !ownerOf(id) || params.rename === true;
			const name = cleanString(params.name, 120);
			if (name && mayRename) {
				session.name = name;
			}
			const kind = cleanString(params.kind, 40);
			if (kind && (role === 'owner' || created || session.kind === 'other')) {
				session.kind = kind;
			}
			const cwd = cleanString(params.cwd, 1024);
			if (cwd) {
				session.cwd = cwd;
			}
			if (Number.isInteger(params.pid)) {
				session.pid = params.pid;
			}
			if (params.meta && typeof params.meta === 'object' && !Array.isArray(params.meta)) {
				session.meta = { ...session.meta, ...params.meta };
			}
			if (!session.name) {
				session.name = `${session.kind}-${id.slice(-4)}`;
			}
			if (SESSION_STATES.has(params.state)) {
				session.state = params.state;
			} else if (session.state === 'offline') {
				session.state = 'awake';
			}
			session.lastSeen = now;

			if (role === 'owner') {
				connection.owned.add(id);
			} else {
				connection.attached.add(id);
				connection.primary ??= id;
			}
			// 버스에 걸린 공지 가운데 이 세션이 아직 받지 않은 것을 보낸다.
			// noticesInPrompt: 이 세션은 시작 안내문(MCP instructions)으로 공지를 이미 받았다 → 보낸 것으로만 친다
			offerNotices(session, params.noticesInPrompt === true);
			if (role === 'owner' && connection.subscribed) {
				flushPending(connection, id);
			}
			sessionsChanged();
			return { session: view(session), created, notices: [...notices.values()].map(noticeView) };
		},

		update(connection, params) {
			const session = sessions.get(cleanString(params.sessionId, 128) ?? connection.primary ?? '');
			if (!session) {
				throw new BusError('not_found', '등록되지 않은 세션입니다.');
			}
			const name = cleanString(params.name, 120);
			if (name) {
				session.name = name;
			}
			if (SESSION_STATES.has(params.state)) {
				session.state = params.state;
			}
			const cwd = cleanString(params.cwd, 1024);
			if (cwd) {
				session.cwd = cwd;
			}
			if (params.meta && typeof params.meta === 'object' && !Array.isArray(params.meta)) {
				session.meta = { ...session.meta, ...params.meta };
			}
			session.lastSeen = Date.now();
			sessionsChanged();
			return { session: view(session) };
		},

		unregister(connection, params) {
			const id = cleanString(params.sessionId, 128) ?? connection.primary;
			if (!id || !sessions.has(id)) {
				return { removed: false };
			}
			for (const other of connections) {
				other.owned.delete(id);
				other.attached.delete(id);
				if (other.primary === id) {
					other.primary = undefined;
				}
			}
			if (params.forget) {
				sessions.delete(id);
				pending.delete(id);
			}
			sessionsChanged();
			return { removed: true };
		},

		find(_connection, params) {
			return { sessions: listSessions({ query: params.query, includeOffline: !!params.includeOffline }) };
		},

		send(connection, params) {
			if (typeof params.text !== 'string' || !params.text.trim()) {
				throw new BusError('invalid_argument', '보낼 내용(text)이 비어 있습니다.');
			}
			if (Buffer.byteLength(params.text, 'utf8') > MAX_TEXT_BYTES) {
				throw new BusError('invalid_argument', '메시지가 너무 깁니다 (최대 256KB).');
			}
			const target = resolveTarget(params.to);
			const fromId = cleanString(params.from, 128) ?? connection.primary;
			const fromSession = fromId ? sessions.get(fromId) : undefined;
			const from = fromSession
				? { id: fromSession.id, name: fromSession.name, kind: fromSession.kind }
				: { id: fromId ?? 'external', name: cleanString(params.fromName, 120) ?? fromId ?? '외부', kind: cleanString(params.fromKind, 40) ?? 'external' };
			if (fromSession) {
				fromSession.lastSeen = Date.now();
			}
			const message = {
				id: `m-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
				ts: Date.now(),
				from,
				to: target.id,
				toName: target.name,
				text: params.text,
				replyTo: cleanString(params.replyTo, 128) ?? null,
			};
			if (params.meta && typeof params.meta === 'object' && !Array.isArray(params.meta)) {
				message.meta = params.meta;
			}
			appendHistory(message);
			const delivered = deliver(message);
			return { messageId: message.id, to: view(target), delivered };
		},

		inbox(connection, params) {
			const id = cleanString(params.sessionId, 128) ?? connection.primary;
			if (!id || !sessions.has(id)) {
				throw new BusError('not_found', '등록되지 않은 세션입니다. 먼저 session_register 를 호출하세요.');
			}
			sessions.get(id).lastSeen = Date.now();
			const queue = pending.get(id) ?? [];
			const max = Number.isInteger(params.max) && params.max > 0 ? params.max : queue.length;
			const messages = queue.slice(0, max);
			if (!params.peek && messages.length) {
				const rest = queue.slice(messages.length);
				if (rest.length) {
					pending.set(id, rest);
				} else {
					pending.delete(id);
				}
				scheduleSave();
			}
			return { messages, remaining: params.peek ? queue.length : queue.length - messages.length };
		},

		subscribe(connection, params) {
			connection.subscribed = true;
			connection.watch = !!params.watch;
			for (const id of connection.owned) {
				flushPending(connection, id);
			}
			return { sessions: listSessions({ includeOffline: true }) };
		},

		history(_connection, params) {
			const limit = Number.isInteger(params.limit) && params.limit > 0 ? Math.min(params.limit, 1000) : 100;
			const sessionId = cleanString(params.sessionId, 128);
			let lines = [];
			try {
				lines = fs.readFileSync(historyPath, 'utf8').split('\n').filter(Boolean);
			} catch {
				// 기록이 아직 없다.
			}
			const messages = [];
			for (let i = lines.length - 1; i >= 0 && messages.length < limit; i--) {
				try {
					const message = JSON.parse(lines[i]);
					if (!sessionId || message.to === sessionId || message.from?.id === sessionId) {
						messages.push(message);
					}
				} catch {
					// 깨진 줄은 건너뛴다.
				}
			}
			return { messages: messages.reverse() };
		},

		/**
		 * 공지를 걸거나 고친다. 내용(제목·본문)이 바뀌면 판이 오르고, 그 판을 받지 않은 모든 세션(연결이 끊긴 세션은 받은 편지함)에 보낸다.
		 * 같은 내용으로 다시 걸면 아무에게도 다시 보내지 않는다 (앙상블이 다시 시작할 때마다 걸어도 된다).
		 * exclude: 받지 않을 세션 ID (예: 리뷰어 자신). from: 공지를 건 세션 ID (없으면 «세션 버스 공지»)
		 */
		notice(connection, params) {
			const noticeId = cleanString(params.noticeId, 128);
			if (!noticeId || !ID_PATTERN.test(noticeId)) {
				throw new BusError('invalid_argument', '공지 ID(noticeId)에는 영문, 숫자, _ . : - 만 쓸 수 있습니다.');
			}
			const title = cleanString(params.title, 200) ?? '공지';
			if (typeof params.text !== 'string' || !params.text.trim()) {
				throw new BusError('invalid_argument', '공지 내용(text)이 비어 있습니다.');
			}
			if (Buffer.byteLength(params.text, 'utf8') > MAX_TEXT_BYTES) {
				throw new BusError('invalid_argument', '공지가 너무 깁니다 (최대 256KB).');
			}
			const text = params.text.trim();
			const fromId = cleanString(params.from, 128) ?? connection.primary;
			const fromSession = fromId ? sessions.get(fromId) : undefined;
			const from = fromSession ? { id: fromSession.id, name: fromSession.name } : { id: fromId ?? 'bus', name: cleanString(params.fromName, 120) ?? '세션 버스 공지' };
			const exclude = Array.isArray(params.exclude) ? params.exclude.map(value => cleanString(value, 128)).filter(Boolean) : [];
			const version = crypto.createHash('sha1').update(`${title}\n${text}`).digest('hex').slice(0, 12);
			const previous = notices.get(noticeId);
			const now = Date.now();
			const notice = { id: noticeId, title, text, version, from, exclude, createdAt: previous?.createdAt ?? now, updatedAt: previous?.version === version ? previous.updatedAt : now };
			notices.set(noticeId, notice);
			let delivered = 0;
			if (previous?.version !== version) {
				for (const session of sessions.values()) {
					// 연결이 끊긴 세션은 다시 등록할 때 받는다 (offerNotices) — 받은 편지함에 쌓아 두면 그 세션 기록이 정리되지 않는다
					if (exclude.includes(session.id) || session.id === from.id || session.noticesSeen?.[noticeId] === version || !isOnline(session.id)) {
						continue;
					}
					deliverNotice(notice, session, previous ? '공지 바뀜' : '공지');
					delivered++;
				}
			}
			scheduleSave();
			return { notice: noticeView(notice), changed: previous?.version !== version, delivered };
		},

		/** 공지를 내린다. 그 공지를 받았던 세션에 내렸다고 알린다 (text 가 있으면 그 글로). */
		noticeClear(_connection, params) {
			const noticeId = cleanString(params.noticeId, 128);
			const notice = noticeId ? notices.get(noticeId) : undefined;
			if (!notice) {
				return { removed: false };
			}
			notices.delete(noticeId);
			const text = typeof params.text === 'string' && params.text.trim() ? params.text.trim() : '이 공지는 내려졌습니다. 더 따르지 않아도 됩니다.';
			let delivered = 0;
			for (const session of sessions.values()) {
				if (!session.noticesSeen?.[noticeId]) {
					continue;
				}
				const { [noticeId]: _removed, ...rest } = session.noticesSeen;
				if (isOnline(session.id)) {
					deliverNotice({ ...notice, text }, session, '공지 내림');
					delivered++;
				}
				session.noticesSeen = rest; // 내린 공지는 본 판 목록에 남기지 않는다 (연결이 끊긴 세션은 다시 등록할 때 공지가 없으니 따르지 않는다)
			}
			scheduleSave();
			return { removed: true, delivered };
		},

		/** 지금 걸린 공지 목록. */
		notices() {
			return { notices: [...notices.values()].map(noticeView) };
		},

		shutdown() {
			setImmediate(() => { close(); });
			return { stopping: true };
		},
	};

	// ---- 연결 관리 ----

	let idleTimer;
	function updateIdleTimer() {
		clearTimeout(idleTimer);
		idleTimer = undefined;
		if (idleExitMs > 0 && connections.size === 0 && !closing) {
			idleTimer = setTimeout(() => {
				log('연결이 없어 종료합니다.');
				close();
			}, idleExitMs);
			idleTimer.unref?.();
		}
	}

	const server = net.createServer(socket => {
		const connection = {
			socket,
			kind: 'unknown',
			pid: null,
			owned: new Set(),
			attached: new Set(),
			primary: undefined,
			subscribed: false,
			watch: false,
		};
		connections.add(connection);
		updateIdleTimer();

		attachLineReader(socket, message => {
			const id = message?.id;
			const handler = typeof message?.op === 'string' && Object.hasOwn(operations, message.op) ? operations[message.op] : undefined;
			if (!handler) {
				push(connection, { id, ok: false, error: { code: 'unknown_op', message: `알 수 없는 요청입니다: ${message?.op}` } });
				return;
			}
			try {
				const result = handler(connection, message);
				push(connection, { id, ok: true, result });
			} catch (error) {
				const code = error instanceof BusError ? error.code : 'internal';
				if (!(error instanceof BusError)) {
					log(`요청 처리 오류 (${message.op}): ${error.stack ?? error}`);
				}
				push(connection, { id, ok: false, error: { code, message: error.message, data: error.data } });
			}
		}, () => {
			push(connection, { ok: false, error: { code: 'bad_json', message: 'JSON을 해석하지 못했습니다.' } });
		});

		socket.on('error', () => { /* close 에서 정리 */ });
		socket.on('close', () => {
			connections.delete(connection);
			const now = Date.now();
			const touched = [...connection.owned, ...connection.attached];
			for (const id of touched) {
				const session = sessions.get(id);
				if (session) {
					session.lastSeen = now;
				}
			}
			if (touched.length) {
				sessionsChanged();
			}
			updateIdleTimer();
		});
	});

	let closing = false;
	let resolveClosed;
	const closed = new Promise(resolve => { resolveClosed = resolve; });

	async function close() {
		if (closing) {
			return closed;
		}
		closing = true;
		clearTimeout(idleTimer);
		saveNow();
		for (const connection of connections) {
			connection.socket.destroy();
		}
		await new Promise(resolve => server.close(() => resolve()));
		try {
			const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
			if (info.pid === process.pid) {
				fs.unlinkSync(infoPath);
			}
		} catch {
			// 이미 없거나 다른 데몬의 것이다.
		}
		resolveClosed();
		return closed;
	}

	async function listen() {
		await new Promise((resolve, reject) => {
			server.once('error', reject);
			server.listen(endpoint, () => {
				server.off('error', reject);
				resolve();
			});
		});
	}

	try {
		await listen();
	} catch (error) {
		// 유닉스 소켓은 비정상 종료 후 파일이 남는다. 응답이 없으면 지우고 다시 연다.
		if (error.code === 'EADDRINUSE' && process.platform !== 'win32') {
			const alive = await new Promise(resolve => {
				const probe = net.connect(endpoint);
				probe.once('connect', () => { probe.destroy(); resolve(true); });
				probe.once('error', () => resolve(false));
			});
			if (alive) {
				throw error;
			}
			fs.unlinkSync(endpoint);
			await listen();
		} else {
			throw error;
		}
	}

	server.on('error', error => log(`서버 오류: ${error.message}`));
	fs.writeFileSync(infoPath, JSON.stringify({ pid: process.pid, endpoint, startedAt, protocol: PROTOCOL_VERSION }, undefined, '\t'));
	log(`세션 버스 시작: ${endpoint}`);
	updateIdleTimer();

	return { endpoint, stateDir, close, closed };
}

// ---- 직접 실행 ----

function isMainModule() {
	if (!process.argv[1]) {
		return false;
	}
	try {
		const self = fs.realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
		const entry = fs.realpathSync(process.argv[1]).toLowerCase();
		return self === entry;
	} catch {
		return false;
	}
}

if (isMainModule()) {
	const stateDir = resolveStateDir();
	fs.mkdirSync(stateDir, { recursive: true });
	const logPath = path.join(stateDir, 'daemon.log');
	const log = text => {
		try {
			fs.appendFileSync(logPath, `${new Date().toISOString()} [${process.pid}] ${text}\n`);
		} catch {
			// 로그를 못 써도 버스는 계속 돈다.
		}
	};
	startDaemon({ stateDir, log }).then(daemon => {
		const stop = () => { daemon.close(); };
		process.on('SIGINT', stop);
		process.on('SIGTERM', stop);
		daemon.closed.then(() => process.exit(0));
	}, error => {
		if (error.code === 'EADDRINUSE') {
			// 이미 다른 데몬이 같은 버스를 열고 있다.
			process.exit(0);
		}
		log(`시작 실패: ${error.stack ?? error}`);
		process.exit(1);
	});
}
