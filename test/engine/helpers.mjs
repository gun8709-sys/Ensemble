// 세션 업무 화면 시험의 공통 도구.
// 시험은 src/core 를 JS 로 옮긴 결과물(.test-out)을 쓴다. pnpm test 가 먼저 옮긴다.
// 실제 Claude·Codex CLI 는 띄우지 않는다. 에이전트 프로세스는 아래 모의 객체로 바꿔 끼운다.

import { mkdtemp, rm } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

export function compiled(path) {
	return pathToFileURL(join(repoRoot, '.test-out', 'core', path)).href;
}

const { SessionHubCore } = await import(compiled('sessionHub/node/sessionHubService.js'));
const { moduleDefinitions } = await import(pathToFileURL(join(repoRoot, '.test-out', 'modules', 'engines.js')).href);
export const { MODULE_MANIFESTS } = await import(pathToFileURL(join(repoRoot, '.test-out', 'modules', 'manifests.js')).href);
export { moduleDefinitions };

/**
 * 시험이 쓰는 허브. 화면이 부르는 메서드도, 기능 모듈 안쪽도 한 이름으로 만진다.
 * 본체에 있으면 본체, 없으면 그것을 가진 모듈에서 찾는다. 바꿔 넣은 것도 있던 자리에 넣는다.
 */
function wholeHub(core) {
	const owner = name => name in core ? core : [...core.modules.active.values()].find(module => name in module);
	return new Proxy(core, {
		get(target, name) {
			const from = owner(name);
			if (!from) { return target.modules.method('hub', name); }
			const value = from[name];
			return typeof value === 'function' && from !== target ? value.bind(from) : typeof value === 'function' ? value.bind(target) : value;
		},
		set(target, name, value) {
			(owner(name) ?? target)[name] = value;
			return true;
		},
		has: (target, name) => !!owner(name),
	});
}
export const { parseAgentQuestion, agentQuestionInstructions } = await import(compiled('sessionHub/common/sessionQuestion.js'));


export function delay(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

/** 조건이 참이 될 때까지 기다린다. 끝내 안 되면 무엇을 기다렸는지 알리며 실패한다. */
export async function until(condition, what = '조건', timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	for (; ;) {
		const value = await condition();
		if (value) {
			return value;
		}
		if (Date.now() > deadline) {
			throw new Error(`시간 안에 이루어지지 않음: ${what}`);
		}
		await delay(10);
	}
}

let mockPid = 40000;

/** 에이전트 CLI 를 대신하는 모의 프로세스. 시험이 직접 사건을 흘려보낸다. */
export class MockAgent {

	constructor(options) {
		this.options = options;
		this.alive = false;
		this.pid = undefined;
		this.sent = [];
		this.permissionAnswers = [];
		this.interrupts = 0;
		this.listeners = new Set();
		this.blocks = 0;
		/** 하던 일 중에 받은 설정 바꾸기: [이름, 값]. Codex 는 이 기능이 없다. */
		this.controls = [];
		/** false 면 CLI 가 설정 바꾸기를 받지 않는 것처럼 답한다. */
		this.acceptsControl = true;
		if (options.kind !== 'codex') {
			const control = name => value => {
				this.controls.push([name, value]);
				return Promise.resolve(this.acceptsControl);
			};
			this.setPermissionMode = control('permissionMode');
			this.setModel = control('model');
			this.setEffort = control('effort');
			this.setAutoCompact = control('autoCompact');
		}
		this.onEvent = listener => {
			this.listeners.add(listener);
			// 그만 듣는 함수를 돌려준다 (엔진의 Listen 과 같은 모양).
			return () => { this.listeners.delete(listener); };
		};
	}

	emit(event) {
		for (const listener of [...this.listeners]) {
			listener(event);
		}
	}

	send(text, attachments) {
		if (!this.alive) {
			this.alive = true;
			this.pid = ++mockPid;
			this.emit({ type: 'init', providerSessionId: this.options.providerSessionId ?? `provider-${this.options.sessionId}` });
		}
		this.sent.push({ text, attachments });
		this.emit({ type: 'turn-start' });
	}

	/** 글을 조각내 스트리밍한 뒤 차례를 끝낸다. */
	async reply(text, { end = true } = {}) {
		const id = `block-${++this.blocks}`;
		this.emit({ type: 'text-start', id, thinking: false });
		await delay(5);
		const half = Math.ceil(text.length / 2);
		this.emit({ type: 'text-delta', id, delta: text.slice(0, half) });
		this.emit({ type: 'text-delta', id, delta: text.slice(half) });
		this.emit({ type: 'text-end', id, text, thinking: false });
		if (end) {
			await delay(5);
			this.emit({ type: 'turn-end', ok: true, durationMs: 12, text });
		}
	}

	requestPermission(id, toolName, input, title = `${toolName} 실행`) {
		this.emit({ type: 'permission', id, toolName, title, detail: JSON.stringify(input), input });
	}

	answerPermission(id, allow, updatedInput, message) {
		this.permissionAnswers.push({ id, allow, updatedInput, message });
	}

	interrupt() {
		this.interrupts++;
		this.emit({ type: 'turn-end', ok: false, durationMs: 1, error: 'interrupted' });
	}

	stop() {
		if (this.alive) {
			this.alive = false;
			this.emit({ type: 'exit', code: 0 });
		}
	}

	dispose() {
		this.alive = false;
		this.listeners.clear();
	}
}

/**
 * 임시 폴더 위에 세션 허브를 만든다. 같은 dir 로 다시 부르면 앱을 다시 켠 것과 같다.
 * @returns {Promise<{ core: any, dir: string, agents: MockAgent[], agentFor(sessionId: string): MockAgent, logs: string[], close(): Promise<void> }>}
 */
export async function openHub(dir, overrides = {}) {
	dir ??= await mkdtemp(join(tmpdir(), 'ensemble-hub-test-'));
	const agents = [];
	const logs = [];
	const core = wholeHub(new SessionHubCore({
		dataDir: join(dir, 'sessionHub'),
		historyDir: join(dir, 'SessionHubHistory'),
		taskDir: join(dir, 'tasks'),
		hubRoot: undefined,
		busStateDir: join(dir, 'bus'),
		agentFactory: options => {
			const agent = new MockAgent(options);
			agents.push(agent);
			return agent;
		},
		idleTimeoutMs: 0,
		autoAttachBus: false,
		// 시험은 PC 가 넉넉하다고 본다 (도우미를 바로 띄운다). 자원 시험은 이것을 바꿔 넣는다.
		resources: async () => ({ cpu: 0.1, memory: 0.3, cores: 8, totalMemory: 16 * 1024 ** 3 }),
		helperQueueCheckMs: 0,
		// 완료 보고에 결과 화면을 더 달라고 하는 것은 그 시험에서만 켠다.
		askEvidence: false,
		modules: moduleDefinitions(),
		log: message => logs.push(message),
		...overrides,
	}));
	return {
		core, dir, agents, logs,
		/** 그 세션에 가장 최근에 붙은 모의 프로세스. */
		agentFor: sessionId => agents.findLast(agent => agent.options.sessionId === sessionId),
		async close() {
			core.dispose();
			await delay(150); // 끝낼 때 쓰는 저장이 디스크에 닿을 때까지 기다린다.
		},
	};
}

export async function removeDir(dir) {
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** 세션 하나가 한 차례를 끝내고 쉴 때까지 기다린다. */
export function untilSettled(core, sessionId) {
	return until(async () => (await core.getSnapshot()).sessions.find(session => session.id === sessionId)?.state !== 'busy', '세션이 차례를 끝냄');
}

// ---- 휴대폰 연결 서버 시험 ----

/** 비어 있는 TCP 포트. */
export function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
		server.on('error', reject);
	});
}

/** 휴대폰 서버에 GET 을 보낸다 (자체 서명 인증서). */
export function get(port, path, headers = {}) {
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

/** 휴대폰 서버에 POST 를 보낸다. token 이 있으면 Bearer 로 붙인다. */
export function post(port, path, body, token) {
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
