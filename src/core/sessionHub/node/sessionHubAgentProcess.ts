import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { basename, delimiter, dirname, join } from 'path';
import { Listen, Signal, Teardown } from '../common/signal.js';
import { IProviderLimits, ISessionAttachment, ISessionUsage, SessionKind } from '../common/sessionHub.js';
import { isWorkStatusTool, IWorkStep, parseCodexTodos, parseWorkStatus } from '../common/sessionWork.js';
import { claudeLimits, codexContext, codexLimits, findCodexRollout, readCodexTokenCount } from './providerStatus.js';

const isWindows = process.platform === 'win32';

// 에이전트 CLI(Claude, Codex)를 자식 프로세스로 돌리고, 출력 스트림을 공통 사건으로 바꾼다.

export type AgentEvent =
	| { readonly type: 'init'; readonly providerSessionId: string; readonly model?: string; readonly slashCommands?: readonly string[] }
	| { readonly type: 'turn-start' }
	| { readonly type: 'text-start'; readonly id: string; readonly thinking: boolean }
	| { readonly type: 'text-delta'; readonly id: string; readonly delta: string }
	| { readonly type: 'text-end'; readonly id: string; readonly text: string; readonly thinking: boolean }
	| { readonly type: 'tool-start'; readonly id: string; readonly name: string; readonly title: string; readonly input?: string; readonly rawInput?: unknown }
	| { readonly type: 'tool-end'; readonly id: string; readonly output?: string; readonly error: boolean }
	| { readonly type: 'permission'; readonly id: string; readonly toolName: string; readonly title: string; readonly detail: string; readonly input: unknown }
	| { readonly type: 'usage'; readonly usage: ISessionUsage }
	/** 앞 대화를 요약했다 (Claude 의 compact_boundary). preTokens·postTokens: 요약 전·뒤 컨텍스트 토큰. */
	| { readonly type: 'compacted'; readonly trigger?: string; readonly preTokens?: number; readonly postTokens?: number }
	/** 공급자가 알려 준 남은 사용량. */
	| { readonly type: 'limits'; readonly limits: IProviderLimits }
	/** 에이전트가 세운 할 일 목록 (Codex 의 계획). */
	| { readonly type: 'plan'; readonly steps: readonly IWorkStep[] }
	| { readonly type: 'notice'; readonly level: 'info' | 'warning' | 'error'; readonly text: string }
	| { readonly type: 'turn-end'; readonly ok: boolean; readonly durationMs: number; readonly text?: string; readonly error?: string }
	| { readonly type: 'exit'; readonly code: number | null; readonly error?: string };

export interface IAgentProcess {
	readonly onEvent: Listen<AgentEvent>;
	/** 프로세스가 살아 있는지. 대기 중이어도 true 다. */
	readonly alive: boolean;
	readonly pid: number | undefined;
	/** 사용자 메시지를 보내 한 차례 작업을 시작한다. */
	send(text: string, attachments: readonly ISessionAttachment[], noticeKey?: string): void;
	interrupt(): void;
	/** 한 차례를 돌고 있는지 (차례마다 프로세스가 뜨는 에이전트만 알린다). false 인데 세션이 '작업 중' 이면 차례 끝을 놓친 것이다. */
	readonly inTurn?: boolean;
	answerPermission(id: string, allow: boolean, updatedInput?: unknown, message?: string): void;
	/** 돌고 있는 프로세스의 권한 설정을 바로 바꾼다 (되는 에이전트만). 받아들였으면 true. 아니면 다음에 프로세스를 다시 띄울 때 적용된다. */
	setPermissionMode?(mode: string): Promise<boolean>;
	/** 돌고 있는 프로세스의 모델을 바로 바꾼다 (되는 에이전트만). undefined 면 기본 모델. 받아들였으면 true. */
	setModel?(model: string | undefined): Promise<boolean>;
	/** 돌고 있는 프로세스의 생각 깊이를 바로 바꾼다 (되는 에이전트만). */
	setEffort?(effort: string | undefined): Promise<boolean>;
	/** 돌고 있는 프로세스의 자동 압축 설정을 바로 바꾼다 (되는 에이전트만). 0 이면 끔, undefined 면 기본. */
	setAutoCompact?(window: number | undefined): Promise<boolean>;
	/** 프로세스를 끝낸다. 대화는 공급자 쪽에 남아 있어 나중에 재개할 수 있다. */
	stop(): void;
	dispose(): void;
}

interface IAgentProcessOptions {
	readonly kind: SessionKind;
	readonly sessionId: string;
	readonly name: string;
	readonly cwd: string;
	readonly model: string | undefined;
	readonly effort: string | undefined;
	readonly permissionMode: string;
	/** 자동 압축 창(토큰). 0 이면 끔, 없으면 CLI 기본. */
	readonly autoCompact?: number;
	readonly providerSessionId: string | undefined;
	/** 모든 에이전트에게 주는 공통 지시 (질문 규약 등). */
	readonly instructions: string;
	/** 에이전트에 넘길 추가 환경 변수. */
	readonly env: Record<string, string>;
	/** session-chat MCP 서버 실행 정보. 없으면 주입하지 않는다. */
	readonly busServer: { readonly nodePath: string; readonly script: string; readonly asElectronNode: boolean } | undefined;
	/** 이 세션 전용 임시 파일 폴더 (MCP 설정, 첨부 이미지). */
	readonly scratchDir: string;
	/** 작업 폴더 밖에서 쓸 수 있는 폴더 (시험·리뷰 자료). */
	readonly folders?: readonly string[];
	/** Claude 가 읽지 않을 지침 파일 (glob). */
	readonly ignoredGuides?: readonly string[];
}

export type AgentProcessFactory = (options: IAgentProcessOptions) => IAgentProcess;

// ---- 실행 파일 찾기와 환경 ----

const commandCache = new Map<string, Promise<string | undefined>>();

/** PATH 에서 실행 파일을 찾는다. Windows 에서는 .exe, .cmd, .bat 순으로 본다. */
export function resolveCommand(name: string): Promise<string | undefined> {
	let pending = commandCache.get(name);
	if (!pending) {
		pending = (async () => {
			const extensions = isWindows ? ['.exe', '.cmd', '.bat', ''] : [''];
			for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
				if (!dir) {
					continue;
				}
				for (const extension of extensions) {
					const candidate = join(dir, name + extension);
					try {
						const stat = await fs.promises.stat(candidate);
						if (stat.isFile()) {
							return candidate;
						}
					} catch {
						// 다음 후보를 본다.
					}
				}
			}
			return undefined;
		})();
		commandCache.set(name, pending);
		pending.then(found => {
			if (!found) {
				commandCache.delete(name); // 나중에 설치할 수 있으니 실패는 기억하지 않는다.
			}
		});
	}
	return pending;
}

/**
 * 에이전트에게 넘길 환경. 편집기 내부용 변수와 중첩 실행 표시는 뺀다.
 * 앙상블이 띄우는 Claude 는 스스로 업데이트하지 않는다 (DISABLE_AUTOUPDATER). 언제 올릴지는 앙상블이 정한다 (common/cliUpdate).
 */
export function createAgentEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (/^(ELECTRON_|VSCODE_)/.test(key) || key === 'CLAUDECODE' || key === 'CLAUDE_CODE_ENTRYPOINT' || key === 'CLAUDE_CODE_SSE_PORT' || key === 'NODE_ENV') {
			continue;
		}
		env[key] = value;
	}
	return { ...env, DISABLE_AUTOUPDATER: '1', ...extra };
}

/** 실제로 띄울 프로그램과 인수. */
interface ICliLaunch {
	readonly file: string;
	readonly args: readonly string[];
	/** cmd.exe 를 거친다 (인수를 이미 cmd 에 맞게 감쌌다). */
	readonly viaCmd: boolean;
}

const shimCache = new Map<string, Promise<{ readonly node: string; readonly script: string } | undefined>>();

async function isFile(path: string): Promise<boolean> {
	try {
		return (await fs.promises.stat(path)).isFile();
	} catch {
		return false;
	}
}

/**
 * npm·pnpm 이 만든 .cmd 실행 파일(cmd-shim)이 부르는 JS 파일과 node 를 찾는다.
 * cmd.exe 는 여러 줄 인수를 넘기지 못하고 % · " · | · < · > 같은 글자를 해석해, 지시문 같은 글을 cmd 로 넘기면 깨진다.
 * 그래서 shim 을 풀어 node 로 바로 띄운다.
 */
function resolveCmdShim(command: string): Promise<{ readonly node: string; readonly script: string } | undefined> {
	let pending = shimCache.get(command);
	if (!pending) {
		pending = (async () => {
			try {
				const text = await fs.promises.readFile(command, 'utf8');
				const target = /"%~?dp0%?\\(?<script>[^"%]+?\.[cm]?js)"\s+%\*/i.exec(text)?.groups?.script;
				if (!target) {
					return undefined;
				}
				const dir = dirname(command);
				const script = join(dir, target);
				if (!await isFile(script)) {
					return undefined;
				}
				const local = join(dir, 'node.exe');
				const node = await isFile(local) ? local : await resolveCommand('node');
				return node && /\.exe$/i.test(node) ? { node, script } : undefined;
			} catch {
				return undefined;
			}
		})();
		shimCache.set(command, pending);
		pending.then(found => {
			if (!found) {
				shimCache.delete(command); // node 를 나중에 설치할 수 있으니 실패는 기억하지 않는다.
			}
		});
	}
	return pending;
}

/** cmd.exe 가 해석하는 글자. 인수 안의 이 글자는 ^ 로 막는다. */
const CMD_META = /(?<meta>[()\][%!^"`<>&|;, *?])/g;

/**
 * cmd.exe 에 넘길 인수 하나를 감싼다 (cross-spawn 과 같은 방식).
 * .cmd 는 %* 로 인수를 한 번 더 펼치므로 막음 글자도 두 번 넣는다.
 */
function escapeForCmd(argument: string): string {
	let value = argument.replace(/(?<slashes>\\*)"/g, '$<slashes>$<slashes>\\"').replace(/(?<slashes>\\*)$/, '$<slashes>$<slashes>');
	value = `"${value}"`.replace(CMD_META, '^$<meta>');
	return value.replace(CMD_META, '^$<meta>');
}

/** 실행 파일과 인수로 띄울 방법을 정한다. Windows 의 .cmd 는 가능하면 풀어서 node 로 바로 띄운다. */
async function cliLaunch(command: string, args: readonly string[]): Promise<ICliLaunch> {
	if (!isWindows || !/\.(cmd|bat)$/i.test(command)) {
		return { file: command, args, viaCmd: false };
	}
	const shim = await resolveCmdShim(command);
	if (shim) {
		return { file: shim.node, args: [shim.script, ...args], viaCmd: false };
	}
	// 풀 수 없는 .cmd 는 cmd.exe 를 거친다. 줄바꿈은 cmd 로 넘길 방법이 없다.
	if (args.some(arg => /[\r\n]/.test(arg))) {
		throw new Error(`${basename(command)} 은(는) cmd.exe 로만 띄울 수 있어 여러 줄 인수를 넘길 수 없습니다. 이 도구를 npm 으로 설치하거나 .exe 로 설치하세요.`);
	}
	const line = [command.replace(CMD_META, '^$<meta>'), ...args.map(escapeForCmd)].join(' ');
	return { file: process.env['ComSpec'] || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], viaCmd: true };
}

function spawnCli(launch: ICliLaunch, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
	return spawn(launch.file, [...launch.args], { cwd, env, windowsHide: true, windowsVerbatimArguments: launch.viaCmd, stdio: ['pipe', 'pipe', 'pipe'] });
}

/**
 * CLI 를 한 번 돌려 출력을 받는다 (로그인 확인 같은 짧은 명령용).
 * envOverride 에서 값이 undefined 인 이름은 환경에서 뺀다 (예: 업데이트 명령에서 DISABLE_AUTOUPDATER). input 은 표준 입력으로 넘긴다.
 * answered 가 참이 되면 끝나기를 기다리지 않고 돌려준다 (code 는 null). CLI 는 스스로 끝나게 두고, 시간이 지나도 남아 있으면 끈다.
 */
export async function runCliOnce(command: string, args: readonly string[], timeoutMs: number, envOverride?: Readonly<Record<string, string | undefined>>, input?: string, answered?: (stdout: string) => boolean): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
	const launch = await cliLaunch(command, args);
	const env = createAgentEnvironment({});
	for (const [key, value] of Object.entries(envOverride ?? {})) {
		if (value === undefined) {
			delete env[key];
		} else {
			env[key] = value;
		}
	}
	return new Promise((resolve, reject) => {
		const child = spawnCli(launch, os.homedir(), env);
		let stdout = '';
		let stderr = '';
		child.stdout?.setEncoding('utf8');
		child.stdout?.on('data', (chunk: string) => {
			stdout += chunk;
			if (answered?.(stdout)) {
				resolve({ code: null, stdout, stderr });
			}
		});
		child.stderr?.setEncoding('utf8');
		child.stderr?.on('data', (chunk: string) => stderr += chunk);
		// 입력을 읽기 전에 끝난 CLI 는 아래 close 로 안다.
		child.stdin?.on('error', () => undefined);
		child.stdin?.end(input);
		const timer = setTimeout(() => {
			killTree(child);
			reject(new Error(`${basename(command)} 응답이 없습니다.`));
		}, timeoutMs);
		child.on('error', error => {
			clearTimeout(timer);
			reject(error);
		});
		child.on('close', code => {
			clearTimeout(timer);
			resolve({ code, stdout, stderr });
		});
	});
}

/**
 * JSON-RPC 로 말하는 CLI 서버(예: `codex app-server`)를 잠깐 띄워 요청 하나의 결과만 받고 끈다.
 * initialize → initialized 알림 → 요청 순서로 보낸다. 오류 응답·시간 초과·먼저 끝남은 오류로.
 */
export async function askCliServer(command: string, args: readonly string[], method: string, params: unknown, timeoutMs: number): Promise<unknown> {
	const launch = await cliLaunch(command, args);
	return new Promise((resolve, reject) => {
		const child = spawnCli(launch, os.homedir(), createAgentEnvironment({}));
		let settled = false;
		const finish = (error: Error | undefined, value?: unknown) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			child.stdin?.end();
			killTree(child);
			if (error) {
				reject(error);
			} else {
				resolve(value);
			}
		};
		const timer = setTimeout(() => finish(new Error(`${basename(command)} 응답이 없습니다.`)), timeoutMs);
		const send = (message: Record<string, unknown>) => child.stdin?.write(`${JSON.stringify(message)}\n`);
		child.stdin?.on('error', () => { /* 먼저 끝났다. close 에서 알린다. */ });
		child.stderr?.resume();
		attachLineReader(child, line => {
			let message: Json;
			try {
				message = JSON.parse(line);
			} catch {
				return;
			}
			if (message['id'] === 1) {
				if (message['error']) {
					finish(new Error(`${basename(command)} 시작 실패: ${message['error']?.['message'] ?? '알 수 없음'}`));
					return;
				}
				send({ method: 'initialized' });
				send({ id: 2, method, params });
			} else if (message['id'] === 2) {
				finish(message['error'] ? new Error(`${method} 실패: ${message['error']?.['message'] ?? '알 수 없음'}`) : undefined, message['result']);
			}
		});
		child.on('error', error => finish(error));
		child.on('close', code => finish(new Error(`${basename(command)} 이(가) 답하기 전에 끝났습니다 (${code}).`)));
		send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'ensemble', title: 'Ensemble', version: '1.0.0' } } });
	});
}

function killTree(child: ChildProcess): void {
	if (child.exitCode !== null || child.pid === undefined) {
		return;
	}
	if (isWindows) {
		const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
		killer.on('error', () => child.kill());
	} else {
		child.kill('SIGTERM');
	}
}

function attachLineReader(child: ChildProcess, onLine: (line: string) => void): void {
	let buffer = '';
	child.stdout?.setEncoding('utf8');
	child.stdout?.on('data', (chunk: string) => {
		buffer += chunk;
		let index: number;
		while ((index = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			if (line) {
				onLine(line);
			}
		}
	});
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max}자 생략)` : text;
}

function oneLine(text: string, max = 140): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** 도구 호출을 한 줄로 요약한다. */
function describeTool(name: string, input: Json | undefined): string {
	if (!input) {
		return name;
	}
	if (isWorkStatusTool(name)) {
		const work = parseWorkStatus(input);
		return work ? `지금 하는 일: ${work.task}` : '지금 하는 일';
	}
	// 경로는 앞이 아니라 뒤(파일 이름)가 보이게 줄인다.
	const path = input['file_path'] ?? input['notebook_path'];
	if (typeof path === 'string' && path) {
		return `${name}: ${path.length > 96 ? `…${path.slice(-95)}` : path}`;
	}
	const pick = input['command'] ?? input['file_path'] ?? input['path'] ?? input['pattern'] ?? input['query'] ?? input['url'] ?? input['description'] ?? input['prompt'] ?? input['skill'];
	return typeof pick === 'string' && pick ? `${name}: ${oneLine(pick)}` : name;
}

function toolResultText(content: unknown): string {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content.map(part => typeof part?.text === 'string' ? part.text : part?.type === 'image' ? '[이미지]' : '').filter(Boolean).join('\n');
	}
	return '';
}

// ---- Claude ----

/**
 * Claude CLI 를 스트림 입출력 모드로 계속 띄워 둔다.
 * 한 프로세스가 여러 차례의 대화를 처리하고, 끝내도 --resume 으로 이어 갈 수 있다.
 */
/** Claude CLI 의 자동 압축 설정. 0 이면 끔, 숫자면 그 토큰 수를 창으로 보고 압축, undefined 면 CLI 기본. */
function autoCompactSettings(window: number | undefined): Json {
	if (window === 0) {
		return { autoCompactEnabled: false };
	}
	return { autoCompactEnabled: true, autoCompactWindow: window ?? null };
}

class ClaudeAgentProcess implements IAgentProcess {

	private readonly teardown = new Teardown();

	private readonly eventSignal = this.teardown.hold(new Signal<AgentEvent>());
	readonly onEvent = this.eventSignal.listen;

	private child: ChildProcess | undefined;
	private starting: Promise<void> | undefined;
	/** 창별 사용량은 사건마다 일부만 올 수 있어, 앞서 받은 값에 덧붙인다. */
	private lastLimits: IProviderLimits | undefined;
	private readonly queue: string[] = [];
	private exited = false;
	private stderrTail = '';
	private controlId = 1;
	/** 우리가 보낸 제어 요청의 답을 기다리는 곳: 요청 ID → 성공 여부를 받을 함수. */
	private readonly controlWaiters = new Map<string, (ok: boolean) => void>();
	/** 스트리밍 중인 글 블록: API 메시지 ID → 블록 ID 목록(순서대로). */
	private readonly openBlocks = new Map<string, { id: string; thinking: boolean }[]>();
	private readonly blockByIndex = new Map<number, { id: string; thinking: boolean }>();
	private readonly permissionInputs = new Map<string, unknown>();
	private blockCounter = 0;

	constructor(private readonly options: IAgentProcessOptions) {
		// 자동 압축 설정은 첫 메시지보다 먼저 보낸다 (프로세스가 뜨면 줄 선 순서대로 넘어간다).
		if (options.autoCompact !== undefined) {
			this.write({ type: 'control_request', request_id: `ctl-${this.controlId++}`, request: { subtype: 'apply_flag_settings', settings: autoCompactSettings(options.autoCompact) } });
		}
		this.starting = this.start();
	}

	get alive(): boolean {
		return !this.exited;
	}

	get pid(): number | undefined {
		return this.child?.pid;
	}

	private async start(): Promise<void> {
		const options = this.options;
		const command = await resolveCommand('claude');
		if (!command) {
			this.fail('Claude CLI(claude)를 찾지 못했습니다. 설치하고 로그인한 뒤 다시 시도하세요.');
			return;
		}
		// --allow-dangerously-skip-permissions: 확인 생략을 켜 두지는 않고, 일하는 중에 사용자가 권한 확인 생략으로 바꿀 수 있게만 한다.
		const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
			'--permission-mode', options.permissionMode, '--allow-dangerously-skip-permissions', '--permission-prompt-tool', 'stdio', '-n', options.name];
		if (options.model) {
			args.push('--model', options.model);
		}
		if (options.effort) {
			args.push('--effort', options.effort);
		}
		if (options.providerSessionId) {
			args.push('--resume', options.providerSessionId);
		}
		if (options.instructions) {
			args.push('--append-system-prompt', options.instructions);
		}
		if (options.folders?.length) {
			args.push('--add-dir', ...options.folders);
		}
		if (options.ignoredGuides?.length) {
			args.push('--settings', JSON.stringify({ claudeMdExcludes: options.ignoredGuides }));
		}
		const env: Record<string, string> = { ...options.env };
		if (options.busServer) {
			const serverEnv: Record<string, string> = {
				SESSION_CHAT_SESSION_ID: options.env['SESSION_CHAT_SESSION_ID'] ?? options.sessionId,
				SESSION_CHAT_SESSION_NAME: options.name,
				SESSION_CHAT_KIND: 'claude',
				SESSION_CHAT_NOTICE_KEY: options.env['SESSION_CHAT_NOTICE_KEY'] ?? '',
				SESSION_CHAT_STATE_DIR: options.env['SESSION_CHAT_STATE_DIR'] ?? '',
				// 앙상블이 이름을 관리하는 세션이다. MCP 서버가 시작할 때 받은 이름으로 버스의 이름을 덮어쓰지 않는다.
				SESSION_CHAT_OWNED: '1',
				// 꺼진 기능의 도구는 보이지 않게 한다.
				...(options.env['SESSION_CHAT_HIDE_TOOLS'] ? { SESSION_CHAT_HIDE_TOOLS: options.env['SESSION_CHAT_HIDE_TOOLS'] } : {}),
			};
			if (options.busServer.asElectronNode) {
				serverEnv['ELECTRON_RUN_AS_NODE'] = '1';
			}
			const configPath = join(options.scratchDir, 'mcp.json');
			try {
				await fs.promises.mkdir(options.scratchDir, { recursive: true });
				await fs.promises.writeFile(configPath, JSON.stringify({
					mcpServers: { 'session-chat': { command: options.busServer.nodePath, args: [options.busServer.script], env: serverEnv } },
				}, undefined, '\t'));
				args.push('--mcp-config', configPath);
				// 세션끼리 대화하는 도구는 앙상블이 직접 제공하는 것이라 매번 허용을 묻지 않는다.
				args.push('--allowedTools', 'mcp__session-chat');
			} catch {
				// MCP 설정을 못 써도 대화는 할 수 있다.
			}
		}
		let launch: ICliLaunch;
		try {
			launch = await cliLaunch(command, args);
		} catch (error) {
			this.fail(`즉시 답을 시작하지 못했습니다: ${(error as Error).message}`);
			return;
		}
		if (this.teardown.done) {
			return;
		}

		let child: ChildProcess;
		try {
			child = spawnCli(launch, options.cwd, createAgentEnvironment(env));
		} catch (error) {
			this.fail(`Claude 를 시작하지 못했습니다: ${(error as Error).message}`);
			return;
		}
		this.child = child;
		attachLineReader(child, line => this.onLine(line));
		child.stderr?.setEncoding('utf8');
		child.stderr?.on('data', (chunk: string) => { this.stderrTail = (this.stderrTail + chunk).slice(-2000); });
		child.stdin?.on('error', () => { /* 프로세스가 먼저 끝난 경우 */ });
		child.on('error', error => this.fail(`Claude 를 시작하지 못했습니다: ${error.message}`));
		child.on('exit', code => {
			if (this.exited) {
				return;
			}
			this.exited = true;
			const error = code && code !== 0 ? oneLine(this.stderrTail, 400) || `종료 코드 ${code}` : undefined;
			this.eventSignal.send({ type: 'exit', code, error });
		});
		for (const line of this.queue.splice(0)) {
			child.stdin?.write(line);
		}
	}

	private fail(message: string): void {
		if (this.exited) {
			return;
		}
		this.exited = true;
		this.eventSignal.send({ type: 'exit', code: null, error: message });
	}

	private write(message: unknown): void {
		const line = JSON.stringify(message) + '\n';
		if (this.child?.stdin && !this.exited) {
			this.child.stdin.write(line);
		} else if (!this.exited) {
			this.queue.push(line);
		}
	}

	send(text: string, attachments: readonly ISessionAttachment[]): void {
		const content: Json[] = [];
		const fileNotes: string[] = [];
		for (const attachment of attachments) {
			if (attachment.data && attachment.mimeType.startsWith('image/')) {
				content.push({ type: 'image', source: { type: 'base64', media_type: attachment.mimeType, data: attachment.data } });
			} else if (attachment.path) {
				fileNotes.push(`첨부 파일: ${attachment.path}`);
			}
		}
		content.push({ type: 'text', text: fileNotes.length ? `${text}\n\n${fileNotes.join('\n')}` : text });
		this.write({ type: 'user', message: { role: 'user', content } });
	}

	interrupt(): void {
		this.write({ type: 'control_request', request_id: `interrupt-${this.controlId++}`, request: { subtype: 'interrupt' } });
	}

	/** 하던 일 중에도 권한 설정을 바꾼다 (stream-json 제어 요청). CLI 가 받지 않으면 다음 시작 때 적용된다. */
	setPermissionMode(mode: string): Promise<boolean> {
		return this.control({ subtype: 'set_permission_mode', mode });
	}

	/** 하던 일 중에도 모델을 바꾼다. 이 차례의 다음 응답부터 새 모델이 답한다. */
	setModel(model: string | undefined): Promise<boolean> {
		return this.control(model ? { subtype: 'set_model', model } : { subtype: 'set_model' });
	}

	/** 하던 일 중에도 생각 깊이를 바꾼다 (설정 덮어쓰기). 다음 응답부터 적용된다. */
	setEffort(effort: string | undefined): Promise<boolean> {
		return this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort ?? null } });
	}

	setAutoCompact(window: number | undefined): Promise<boolean> {
		return this.control({ subtype: 'apply_flag_settings', settings: autoCompactSettings(window) });
	}

	/** 제어 요청을 보내고 CLI 의 답(성공·실패)을 기다린다. 5초 안에 답이 없으면 실패로 본다. */
	private control(request: Json): Promise<boolean> {
		if (this.exited || !this.child) {
			return Promise.resolve(false);
		}
		const id = `ctl-${this.controlId++}`;
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				this.controlWaiters.delete(id);
				resolve(false);
			}, 5000);
			this.controlWaiters.set(id, ok => {
				clearTimeout(timer);
				resolve(ok);
			});
			this.write({ type: 'control_request', request_id: id, request });
		});
	}

	answerPermission(id: string, allow: boolean, updatedInput?: unknown, message?: string): void {
		const original = this.permissionInputs.get(id);
		this.permissionInputs.delete(id);
		const response = allow
			? { behavior: 'allow', updatedInput: updatedInput ?? original ?? {} }
			: { behavior: 'deny', message: message || '사용자가 거부했습니다.' };
		this.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
	}

	stop(): void {
		if (this.exited) {
			return;
		}
		const child = this.child;
		if (!child) {
			this.fail('시작 전에 종료했습니다.');
			return;
		}
		child.stdin?.end();
		const timer = setTimeout(() => killTree(child), 3000);
		child.once('exit', () => clearTimeout(timer));
	}

	private newBlock(messageId: string, index: number, thinking: boolean): string {
		const block = { id: `b${++this.blockCounter}`, thinking };
		let list = this.openBlocks.get(messageId);
		if (!list) {
			list = [];
			this.openBlocks.set(messageId, list);
		}
		list.push(block);
		this.blockByIndex.set(index, block);
		return block.id;
	}

	private onLine(line: string): void {
		let message: Json;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		const isSubagent = !!message['parent_tool_use_id'];
		switch (message['type']) {
			case 'system':
				if (message['subtype'] === 'init') {
					this.eventSignal.send({ type: 'init', providerSessionId: message['session_id'], model: message['model'], slashCommands: message['slash_commands'] });
				} else if (message['subtype'] === 'status' && message['status'] === 'requesting' && !isSubagent) {
					this.eventSignal.send({ type: 'turn-start' });
				} else if (message['subtype'] === 'compact_boundary' && !isSubagent) {
					const metadata = message['compact_metadata'] ?? {};
					this.eventSignal.send({ type: 'compacted', trigger: typeof metadata['trigger'] === 'string' ? metadata['trigger'] : undefined, preTokens: typeof metadata['pre_tokens'] === 'number' ? metadata['pre_tokens'] : undefined, postTokens: typeof metadata['post_tokens'] === 'number' ? metadata['post_tokens'] : undefined });
				}
				return;
			case 'stream_event': {
				if (isSubagent) {
					return;
				}
				const event: Json = message['event'] ?? {};
				const messageId: string = message['api_message_id'] ?? 'm';
				if (event['type'] === 'message_start') {
					this.blockByIndex.clear();
					const usage = event['message']?.['usage'];
					if (usage) {
						this.eventSignal.send({
							type: 'usage', usage: {
								inputTokens: usage['input_tokens'] ?? 0,
								outputTokens: usage['output_tokens'] ?? 0,
								contextTokens: (usage['input_tokens'] ?? 0) + (usage['cache_creation_input_tokens'] ?? 0) + (usage['cache_read_input_tokens'] ?? 0),
							}
						});
					}
				} else if (event['type'] === 'content_block_start') {
					const blockType = event['content_block']?.['type'];
					if (blockType === 'text' || blockType === 'thinking') {
						const thinking = blockType === 'thinking';
						this.eventSignal.send({ type: 'text-start', id: this.newBlock(messageId, event['index'], thinking), thinking });
					}
				} else if (event['type'] === 'content_block_delta') {
					const block = this.blockByIndex.get(event['index']);
					const delta = event['delta']?.['text'] ?? event['delta']?.['thinking'];
					if (block && typeof delta === 'string' && delta) {
						this.eventSignal.send({ type: 'text-delta', id: block.id, delta });
					}
				}
				return;
			}
			case 'assistant': {
				if (isSubagent) {
					return;
				}
				const body: Json = message['message'] ?? {};
				const open = this.openBlocks.get(body['id']) ?? [];
				for (const block of (body['content'] ?? []) as Json[]) {
					if (block['type'] === 'text' || block['type'] === 'thinking') {
						const thinking = block['type'] === 'thinking';
						const text: string = (thinking ? block['thinking'] : block['text']) ?? '';
						const position = open.findIndex(candidate => candidate.thinking === thinking);
						let id: string;
						if (position >= 0) {
							id = open.splice(position, 1)[0].id;
						} else {
							id = `b${++this.blockCounter}`;
							this.eventSignal.send({ type: 'text-start', id, thinking });
						}
						this.eventSignal.send({ type: 'text-end', id, text, thinking });
					} else if (block['type'] === 'tool_use') {
						let input: string | undefined;
						try {
							input = clip(JSON.stringify(block['input'], undefined, 2), 4000);
						} catch {
							input = undefined;
						}
						this.eventSignal.send({ type: 'tool-start', id: block['id'], name: block['name'], title: describeTool(block['name'], block['input']), input, rawInput: block['input'] });
					}
				}
				if (!open.length) {
					this.openBlocks.delete(body['id']);
				}
				return;
			}
			case 'user': {
				if (isSubagent) {
					return;
				}
				const content = message['message']?.['content'];
				if (Array.isArray(content)) {
					for (const block of content as Json[]) {
						if (block['type'] === 'tool_result') {
							this.eventSignal.send({ type: 'tool-end', id: block['tool_use_id'], output: clip(toolResultText(block['content']), 6000), error: !!block['is_error'] });
						}
					}
				}
				return;
			}
			case 'control_response': {
				// 우리가 보낸 제어 요청(권한·모델 바꾸기)의 답.
				const response: Json = message['response'] ?? {};
				const waiter = this.controlWaiters.get(response['request_id']);
				if (waiter) {
					this.controlWaiters.delete(response['request_id']);
					waiter(response['subtype'] === 'success');
				}
				return;
			}
			case 'control_request': {
				const request: Json = message['request'] ?? {};
				const requestId: string = message['request_id'];
				if (request['subtype'] === 'can_use_tool') {
					this.permissionInputs.set(requestId, request['input']);
					let detail = '';
					try {
						detail = clip(JSON.stringify(request['input'], undefined, 2), 4000);
					} catch {
						detail = '';
					}
					this.eventSignal.send({ type: 'permission', id: requestId, toolName: request['tool_name'], title: describeTool(request['tool_name'], request['input']), detail, input: request['input'] });
				} else {
					this.write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: '지원하지 않는 요청입니다.' } });
				}
				return;
			}
			case 'rate_limit_event': {
				const info: Json = message['rate_limit_info'] ?? {};
				const limits = claudeLimits(info, this.lastLimits);
				if (limits) {
					this.lastLimits = limits;
					this.eventSignal.send({ type: 'limits', limits });
				}
				// allowed_warning 은 한도에 가까워졌다는 뜻일 뿐이라 차례마다 알리지 않는다. 막혔을 때만 알린다.
				if (info['status'] && info['status'] !== 'allowed' && info['status'] !== 'allowed_warning') {
					this.eventSignal.send({ type: 'notice', level: 'warning', text: `사용량 한도에 걸렸습니다 (${info['status']}). 한도가 풀린 뒤 다시 보내세요.` });
				}
				return;
			}
			case 'result': {
				const usage: Json = message['usage'] ?? {};
				const models = Object.values((message['modelUsage'] ?? {}) as Record<string, Json>);
				this.eventSignal.send({
					type: 'usage', usage: {
						inputTokens: (usage['input_tokens'] ?? 0) + (usage['cache_creation_input_tokens'] ?? 0) + (usage['cache_read_input_tokens'] ?? 0),
						outputTokens: usage['output_tokens'] ?? 0,
						contextWindow: models[0]?.['contextWindow'],
						costUsd: message['total_cost_usd'],
					}
				});
				const ok = message['subtype'] === 'success' && !message['is_error'];
				const text = typeof message['result'] === 'string' ? message['result'] : undefined;
				this.eventSignal.send({ type: 'turn-end', ok, durationMs: message['duration_ms'] ?? 0, text, error: ok ? undefined : (text || String(message['subtype'] ?? '실패')) });
				return;
			}
		}
	}

	dispose(): void {
		if (this.child) {
			killTree(this.child);
		}
		this.exited = true;
		void this.starting;
		this.teardown.run();
	}
}

// ---- Codex ----

const CODEX_SANDBOX: Record<string, { sandbox: string; approval: string }> = {
	'ask': { sandbox: 'workspace-write', approval: 'on-request' },
	'read-only': { sandbox: 'read-only', approval: 'never' },
	'workspace-write': { sandbox: 'workspace-write', approval: 'never' },
	'full-access': { sandbox: 'danger-full-access', approval: 'never' },
};

function tomlString(value: string): string {
	// TOML 리터럴 문자열(작은따옴표)은 이스케이프가 없어 Windows 경로를 그대로 담을 수 있다.
	return `'${value.replace(/['"%!\r\n]/g, ' ')}'`;
}

/**
 * 권한 방식에 맞는 Codex 샌드박스·승인 인자. 자동 검토는 처음 차례에 --approve-for-me, 이어 가는 차례(resume)에는 같은 샌드박스·승인 설정을 준다.
 * 작업 폴더에 쓸 수 있는 샌드박스면 일감 기록 폴더(taskDir, scripts/task-event.mjs 가 쓰는 곳)도 쓸 수 있게 연다.
 * 그 폴더는 작업 폴더 밖이라 막혀 있었고, 에이전트가 권한을 올려 다시 부르면 자동 검토가 거절해 일감을 완료로 남기지 못했다.
 * resume 에는 --add-dir 가 없어 설정(sandbox_workspace_write.writable_roots)으로 넣는다. 사용자 ~/.codex/config.toml 의 writable_roots 는 이것으로 대체된다.
 */
export function codexSandboxArgs(permissionMode: string, resumed: boolean, taskDir: string | undefined, folders: readonly string[] = []): string[] {
	const args: string[] = [];
	let sandbox: string;
	if (permissionMode === 'auto-review') {
		sandbox = 'workspace-write';
		// --approve-for-me 는 아래 세 설정과 같다. resume 에는 이 옵션이 없어 설정으로 준다.
		// 빠뜨리면 이어 가는 차례의 승인 요청이 사람에게 가고, exec 에서는 물을 사람이 없어 모두 취소된다
		// ("MCP tool call cancelled: interactive approval is unavailable in exec mode", 작업 폴더 밖 쓰기 거절).
		args.push(...(resumed ? ['-c', `sandbox_mode='workspace-write'`, '-c', `approval_policy='on-request'`, '-c', `approvals_reviewer='auto_review'`] : ['--approve-for-me']));
	} else {
		const mode = CODEX_SANDBOX[permissionMode] ?? CODEX_SANDBOX['ask'];
		sandbox = mode.sandbox;
		args.push('-c', `sandbox_mode=${tomlString(mode.sandbox)}`, '-c', `approval_policy=${tomlString(mode.approval)}`);
	}
	const writable = [...(taskDir ? [taskDir] : []), ...folders];
	if (sandbox === 'workspace-write' && writable.length) {
		args.push('-c', `sandbox_workspace_write.writable_roots=[${writable.map(tomlString).join(', ')}]`);
	}
	return args;
}

/**
 * Codex CLI 는 한 차례마다 `codex exec --json` 프로세스를 새로 띄운다.
 * 대화는 스레드 ID 로 이어 간다 (`codex exec resume <id>`).
 */
/** Codex 가 영어로 남기는 알림 중 자주 보는 것을 우리말로 바꾼다. */
export function codexWarningText(text: string): string {
	const resumed = /recorded with model `([^`]+)` but is resuming with `([^`]+)`/.exec(text);
	if (resumed) {
		return `이 대화는 ${resumed[1]} 모델로 시작했는데 지금은 ${resumed[2]} 모델로 이어 갑니다.`;
	}
	const unknown = /Model metadata for `([^`]+)` not found/.exec(text);
	if (unknown) {
		return `Codex 가 ${unknown[1]} 모델 정보를 찾지 못했습니다. 이 계정에서 쓸 수 없는 모델일 수 있습니다.`;
	}
	return text;
}

/** 다음 차례를 띄우기 전에 앞 차례 codex 프로세스가 스스로 끝나기를 기다리는 시간. */
const CODEX_PREVIOUS_EXIT_MS = 15_000;

export class CodexAgentProcess implements IAgentProcess {

	private readonly teardown = new Teardown();

	private readonly eventSignal = this.teardown.hold(new Signal<AgentEvent>());
	readonly onEvent = this.eventSignal.listen;

	private child: ChildProcess | undefined;
	private threadId: string | undefined;
	private turnStartedAt = 0;
	private turnEnded = true;
	private lastError: string | undefined;
	private stderrTail = '';
	private first = true;
	private readonly toolIds = new Set<string>();
	/** 지금 차례의 번호. 앞 차례 프로세스가 늦게 내는 출력·종료는 이 번호가 달라 무시한다. */
	private turn = 0;
	/** this.child 가 몇 번째 차례의 프로세스인지. */
	private childTurn = 0;

	constructor(private readonly options: IAgentProcessOptions) {
		this.threadId = options.providerSessionId;
		this.first = !options.providerSessionId;
	}

	get alive(): boolean {
		return !!this.child && this.child.exitCode === null;
	}

	get pid(): number | undefined {
		return this.child?.pid;
	}

	get inTurn(): boolean {
		return !this.turnEnded;
	}

	send(text: string, attachments: readonly ISessionAttachment[], noticeKey?: string): void {
		const turn = ++this.turn;
		this.turnStartedAt = Date.now();
		this.turnEnded = false;
		this.lastError = undefined;
		this.stderrTail = '';
		void this.run(turn, text, attachments, noticeKey);
	}

	/**
	 * 앞 차례의 codex 프로세스가 끝날 때까지 기다린다.
	 * Codex 는 turn.completed 를 낸 뒤에도 잠깐 대화 기록을 쓰고 닫는다. 그 사이에 같은 대화를 다시 열면
	 * "already has an active writer" 로 실패하고, 앞 프로세스의 종료가 새 차례를 끝난 것으로 만들어 세션이 '작업 중' 에 멈췄다.
	 * 'close' 가 아니라 'exit' 를 기다린다: 에이전트가 띄워 둔 백그라운드 프로세스가 출력을 물려받으면 'close' 는 그것이 끝날 때까지 오지 않는다.
	 * 끝나지 않으면 CODEX_PREVIOUS_EXIT_MS 뒤에 끄고 더 기다리지 않는다.
	 */
	private async previousClosed(): Promise<void> {
		const previous = this.child;
		if (!previous || previous.exitCode !== null || previous.signalCode !== null) {
			return;
		}
		await new Promise<void>(resolve => {
			const timer = setTimeout(() => {
				killTree(previous);
				resolve();
			}, CODEX_PREVIOUS_EXIT_MS);
			previous.once('exit', () => {
				clearTimeout(timer);
				resolve();
			});
		});
	}

	private async run(turn: number, text: string, attachments: readonly ISessionAttachment[], noticeKey?: string): Promise<void> {
		const options = this.options;
		await this.previousClosed();
		if (turn !== this.turn || this.turnEnded || this.teardown.done) {
			return; // 기다리는 동안 중단했거나 다음 차례가 왔다.
		}
		const command = await resolveCommand('codex');
		if (!command) {
			this.endTurn(false, 'Codex CLI(codex)를 찾지 못했습니다. 설치하고 로그인한 뒤 다시 시도하세요.');
			this.eventSignal.send({ type: 'exit', code: null });
			return;
		}
		const args = ['exec'];
		if (this.threadId) {
			args.push('resume', this.threadId);
		}
		args.push('--json', '--skip-git-repo-check');
		if (options.model) {
			args.push('-m', options.model);
		}
		if (options.effort) {
			args.push('-c', `model_reasoning_effort=${tomlString(options.effort)}`);
		}
		args.push(...codexSandboxArgs(options.permissionMode, !!this.threadId, options.env['ENSEMBLE_TASK_DIR'], options.folders));
		if (options.busServer) {
			const pairs = [
				`SESSION_CHAT_SESSION_ID=${tomlString(options.env['SESSION_CHAT_SESSION_ID'] ?? options.sessionId)}`,
				`SESSION_CHAT_SESSION_NAME=${tomlString(options.name)}`,
				`SESSION_CHAT_KIND='codex'`,
				`SESSION_CHAT_NOTICE_KEY=${tomlString(noticeKey ?? '')}`,
				`SESSION_CHAT_STATE_DIR=${tomlString(options.env['SESSION_CHAT_STATE_DIR'] ?? '')}`,
				`SESSION_CHAT_OWNED='1'`,
				...(options.env['SESSION_CHAT_HIDE_TOOLS'] ? [`SESSION_CHAT_HIDE_TOOLS=${tomlString(options.env['SESSION_CHAT_HIDE_TOOLS'])}`] : []),
			];
			if (options.busServer.asElectronNode) {
				pairs.push(`ELECTRON_RUN_AS_NODE='1'`);
			}
			args.push(
				'-c', `mcp_servers.session-chat.command=${tomlString(options.busServer.nodePath)}`,
				'-c', `mcp_servers.session-chat.args=[${tomlString(options.busServer.script)}]`,
				'-c', `mcp_servers.session-chat.env={${pairs.join(',')}}`,
				// 앙상블이 붙인 버스 도구(work_status, session_send 등)는 승인을 묻지 않는다. exec 에는 물을 사람이 없어 취소된다.
				'-c', `mcp_servers.session-chat.default_tools_approval_mode='approve'`,
			);
		}
		for (const attachment of attachments) {
			if (attachment.path && attachment.mimeType.startsWith('image/')) {
				args.push('-i', attachment.path);
			}
		}
		args.push('-');

		const fileNotes = attachments.filter(attachment => attachment.path && !attachment.mimeType.startsWith('image/')).map(attachment => `첨부 파일: ${attachment.path}`);
		let prompt = fileNotes.length ? `${text}\n\n${fileNotes.join('\n')}` : text;
		if (this.first && options.instructions) {
			prompt = `${options.instructions}\n\n---\n\n${prompt}`;
		}
		let child: ChildProcess;
		try {
			const launch = await cliLaunch(command, args);
			if (this.teardown.done || turn !== this.turn || this.turnEnded) {
				return;
			}
			child = spawnCli(launch, options.cwd, createAgentEnvironment(options.env));
		} catch (error) {
			this.endTurn(false, `Codex 를 시작하지 못했습니다: ${(error as Error).message}`);
			this.eventSignal.send({ type: 'exit', code: null });
			return;
		}
		this.child = child;
		this.childTurn = turn;
		const current = () => turn === this.turn;
		attachLineReader(child, line => {
			if (current()) {
				this.onLine(line);
			}
		});
		child.stderr?.setEncoding('utf8');
		child.stderr?.on('data', (chunk: string) => {
			if (current()) {
				this.stderrTail = (this.stderrTail + chunk).slice(-2000);
			}
		});
		child.stdin?.on('error', () => { /* 프로세스가 먼저 끝난 경우 */ });
		child.on('error', error => {
			if (current()) {
				this.endTurn(false, `Codex 를 시작하지 못했습니다: ${error.message}`);
			}
		});
		child.on('exit', code => {
			if (this.child === child) {
				this.child = undefined;
			}
			// 끝남이 마지막 출력보다 먼저 올 수 있다. 남은 줄(마지막 글, turn.completed)을 읽은 뒤 차례를 닫는다.
			const finish = () => {
				clearTimeout(timer);
				child.off('close', finish);
				if (!current()) {
					return; // 앞 차례의 프로세스다. 지금 차례와 상관없다.
				}
				if (!this.turnEnded) {
					this.endTurn(code === 0, code === 0 ? undefined : this.lastError ?? (oneLine(this.stderrTail, 400) || `종료 코드 ${code}`));
				}
				this.eventSignal.send({ type: 'exit', code });
			};
			// codex 가 띄운 다른 프로세스가 출력을 붙들고 있으면 close 가 오지 않는다.
			const timer = setTimeout(finish, 1000);
			child.on('close', finish);
		});
		child.stdin?.end(prompt);
	}

	private endTurn(ok: boolean, error?: string): void {
		if (this.turnEnded) {
			return;
		}
		this.turnEnded = true;
		for (const id of this.toolIds) {
			this.eventSignal.send({ type: 'tool-end', id, error: !ok });
		}
		this.toolIds.clear();
		this.eventSignal.send({ type: 'turn-end', ok, durationMs: Date.now() - this.turnStartedAt, error });
	}

	private readableError(raw: unknown): string {
		const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
		try {
			const parsed = JSON.parse(text);
			return parsed?.error?.message ?? parsed?.message ?? text;
		} catch {
			return text;
		}
	}

	private onLine(line: string): void {
		let message: Json;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		switch (message['type']) {
			case 'thread.started':
				this.first = false; // 대화가 생기기 전에 멈췄으면 지시문을 다시 붙인다.
				this.threadId = message['thread_id'];
				this.eventSignal.send({ type: 'init', providerSessionId: message['thread_id'] });
				return;
			case 'turn.started':
				this.eventSignal.send({ type: 'turn-start' });
				return;
			case 'item.started':
			case 'item.updated':
			case 'item.completed':
				this.onItem(message['item'] ?? {}, message['type'] === 'item.completed');
				return;
			case 'turn.completed': {
				const usage: Json = message['usage'] ?? {};
				// turn.completed 의 입력 토큰은 그 차례의 모든 요청을 더한 값이라 컨텍스트가 아니다.
				// 컨텍스트와 남은 사용량은 Codex 가 남기는 대화 기록의 마지막 token_count 에서 읽는다.
				const rollout = this.threadId ? findCodexRollout(this.threadId) : undefined;
				const token = rollout ? readCodexTokenCount(rollout) : undefined;
				const context = codexContext(token?.info);
				this.eventSignal.send({ type: 'usage', usage: { inputTokens: usage['input_tokens'] ?? 0, outputTokens: usage['output_tokens'] ?? 0, contextTokens: context?.contextTokens, contextWindow: context?.contextWindow } });
				const limits = token?.rateLimits ? codexLimits(token.rateLimits, token.at) : undefined;
				if (limits) {
					this.eventSignal.send({ type: 'limits', limits });
				}
				this.endTurn(true);
				return;
			}
			case 'turn.failed':
				this.endTurn(false, this.readableError(message['error']?.['message'] ?? message['error']));
				return;
			case 'error':
				this.lastError = this.readableError(message['message']);
				return;
		}
	}

	private onItem(item: Json, completed: boolean): void {
		const id: string = item['id'] ?? `item-${Date.now()}`;
		const startTool = (name: string, title: string, input?: string, rawInput?: unknown) => {
			if (!this.toolIds.has(id)) {
				this.toolIds.add(id);
				this.eventSignal.send({ type: 'tool-start', id, name, title, input, rawInput });
			}
		};
		const endTool = (output: string | undefined, error: boolean) => {
			this.toolIds.delete(id);
			this.eventSignal.send({ type: 'tool-end', id, output: output ? clip(output, 6000) : undefined, error });
		};
		switch (item['type']) {
			case 'agent_message':
			case 'reasoning':
				if (completed && typeof item['text'] === 'string' && item['text']) {
					const thinking = item['type'] === 'reasoning';
					this.eventSignal.send({ type: 'text-start', id, thinking });
					this.eventSignal.send({ type: 'text-end', id, text: item['text'], thinking });
				}
				return;
			case 'command_execution':
				startTool('명령', `명령: ${oneLine(String(item['command'] ?? ''))}`, item['command']);
				if (completed) {
					endTool(item['aggregated_output'], item['status'] === 'failed' || (typeof item['exit_code'] === 'number' && item['exit_code'] !== 0));
				}
				return;
			case 'file_change': {
				const changes = ((item['changes'] ?? []) as Json[]).map(change => `${change['kind'] ?? '변경'} ${change['path']}`);
				startTool('파일 변경', `파일 변경: ${oneLine(changes.join(', '))}`, changes.join('\n'));
				if (completed) {
					endTool(undefined, item['status'] === 'failed');
				}
				return;
			}
			case 'mcp_tool_call':
				startTool(`${item['server']}.${item['tool']}`, describeTool(`${item['server']}.${item['tool']}`, item['arguments']), item['arguments'] ? clip(JSON.stringify(item['arguments'], undefined, 2), 4000) : undefined, item['arguments']);
				if (completed) {
					endTool(item['error']?.['message'] ?? toolResultText(item['result']?.['content']), item['status'] === 'failed');
				}
				return;
			case 'web_search':
				startTool('웹 검색', `웹 검색: ${oneLine(String(item['query'] ?? ''))}`);
				if (completed) {
					endTool(undefined, false);
				}
				return;
			case 'todo_list':
				if (completed) {
					const lines = ((item['items'] ?? []) as Json[]).map(todo => `${todo['completed'] ? '완료' : '예정'} · ${todo['text']}`);
					this.eventSignal.send({ type: 'notice', level: 'info', text: `할 일 목록\n${lines.join('\n')}` });
				}
				if (Array.isArray(item['items'])) {
					this.eventSignal.send({ type: 'plan', steps: parseCodexTodos(item['items']) });
				}
				return;
			case 'error':
				if (completed) {
					this.eventSignal.send({ type: 'notice', level: 'warning', text: codexWarningText(this.readableError(item['message'])) });
				}
				return;
		}
	}

	interrupt(): void {
		this.lastError = '사용자가 중단했습니다.';
		this.killAndCancel();
	}

	/** 돌고 있는 프로세스를 끄고, 앞 프로세스를 기다리며 아직 띄우지 않은 차례는 띄우지 않고 끝낸다. */
	private killAndCancel(): void {
		const own = !!this.child && this.childTurn === this.turn && this.child.exitCode === null;
		if (this.child) {
			killTree(this.child);
		}
		if (!this.turnEnded && !own) {
			// 앞 차례 프로세스를 기다리던 중이라 이 차례의 프로세스는 아직 없다. 여기서 끝낸다 (run 은 turnEnded 를 보고 띄우지 않는다).
			this.endTurn(false, this.lastError ?? '중단했습니다.');
			this.eventSignal.send({ type: 'exit', code: null });
		}
	}

	answerPermission(): void {
		// codex exec 는 실행 중 승인 요청을 보내지 않는다.
	}

	stop(): void {
		this.killAndCancel();
	}

	dispose(): void {
		if (this.child) {
			killTree(this.child);
		}
		this.teardown.run();
	}
}

export const createAgentProcess: AgentProcessFactory = options =>
	options.kind === SessionKind.Codex ? new CodexAgentProcess(options) : new ClaudeAgentProcess(options);

// ---- 즉시 답 ----

/** 즉시 답에 쓰는 빠른 모델. 대화 사본을 다시 읽으므로 빠르고 값싼 모델로 답한다. */
const QUICK_MODEL = 'haiku';
/** 즉시 답을 기다리는 가장 긴 시간. */
const QUICK_TIMEOUT_MS = 90_000;
/** 즉시 답 끝 줄에 이 표시가 있으면 하던 일에도 전한다. */
export const QUICK_FORWARD_MARK = '[[하던 일에 전달]]';

interface IQuickAnswerOptions {
	readonly kind: SessionKind;
	readonly cwd: string;
	readonly model: string | undefined;
	/** 이 대화를 이어 받은 공급자 세션 ID. Claude 세션이면 그 대화의 사본(포크)으로 답한다. */
	readonly providerSessionId: string | undefined;
	/** 대화 사본을 쓸 수 없을 때 넘기는 상황 요약 (지금 하는 일과 최근 대화). */
	readonly context: string;
	/** 지금 이 순간의 상태 (실행 중인 도구, 답을 기다리는 질문). 대화 사본에는 아직 결과가 없는 도구 호출만 보이므로 함께 준다. */
	readonly live: string;
	/** 이 메시지는 하던 일에도 이미 보냈다 (작업 중에 보내 아직 읽지 않은 메시지에 바로 답할 때). 다시 전하지 않는다. */
	readonly alreadySent?: boolean;
	/** 원래 세션이 쉬고 있다 (진행 상황 보고 요청). */
	readonly idle?: boolean;
	readonly concise?: boolean;
	readonly question: string;
}

/** 즉시 답을 받는다. 글이 오는 대로 onDelta 로 알리고, 끝나면 전체 글을 돌려준다. */
export type QuickAnswerRunner = (options: IQuickAnswerOptions, onDelta: (delta: string) => void) => Promise<string>;

export const CONCISE_STYLE = '존댓말, 인사, 군더더기를 빼고 핵심만 짧게 쓰세요. 반말로 바꾸는 대신 문장을 명사형으로 끝내세요. “할게”, “했어”, “하겠습니다” 같은 어미는 쓰지 마세요. 예정·진행·완료를 구분하세요. 예시 “승인 확인. GitHub와 NAS의 최신 상태를 대조한 뒤 누락된 변경만 배포.”, “테스트 진행 중.”, “설정 저장 완료.”';

const QUICK_RULES = [
	'도구를 쓰지 말고, 지금까지 아는 것만으로 한국어로 짧게(1~4문장) 답하세요. 작업을 이어서 하지 마세요.',
	`메시지가 하던 일을 바꾸거나 더하라는 지시라면, 무엇을 반영할지 답한 뒤 맨 끝 줄에 ${QUICK_FORWARD_MARK} 라고만 쓰세요. 지시가 아니면 반영 여부는 말하지 마세요.`,
];

/** 즉시 답 요청 글. 대화 사본으로 답할 때와 요약으로 답할 때 앞머리만 다르다. */
export function quickPrompt(options: IQuickAnswerOptions, forked: boolean): string {
	const head = forked
		? options.idle ? ['[즉시 답 요청] 사용자가 바로 답을 원합니다. 이것은 이 대화의 사본이라, 여기서 한 일은 원래 작업에 남지 않습니다.', '원래 세션은 지금 쉬고 있습니다. 하는 중이라고 말하지 마세요.']
		: ['[즉시 답 요청] 사용자가 작업 중에 바로 답을 원합니다. 이것은 이 대화의 사본이라, 여기서 한 일은 원래 작업에 남지 않습니다.',
			'원래 세션은 지금도 작업 중입니다. 이 사본 끝에 결과가 없는 도구 호출은 끊긴 것이 아니라 아직 실행 중이거나 허용을 기다리는 중입니다.']
		: [`[즉시 답 요청] 아래는 지금 ${options.idle ? '쉬고 있는' : '작업 중인'} 에이전트 세션의 상황입니다. 사용자가 그 세션에 바로 답을 원합니다. 그 세션을 대신해 답하세요.`, '', options.context];
	const live = options.live ? ['', '지금 상태:', options.live] : [];
	const rules = [
		...(options.alreadySent
			? [QUICK_RULES[0], '이 메시지는 원래 세션에도 이미 보냈고, 하던 일이 읽고 반영합니다. 지금 아는 것으로 짧게 답만 하세요.']
			: QUICK_RULES),
		// 사본 끝의 결과 없는 도구 호출을 "끊겼다"로 읽지 않게, 질문 바로 앞에서 한 번 더 일러 둔다.
		...(forked && !options.idle ? ['결과가 아직 없는 도구는 지금 실행 중이거나 허용을 기다리는 중입니다. 끊겼다·기록되지 않았다·다시 실행해야 한다고 말하지 마세요.'] : []),
	];
	return [...head, ...live, '', ...rules, ...(options.concise ? [CONCISE_STYLE] : []), '', '사용자 메시지:', options.question].join('\n');
}

/** 원래 작업과 같은 공급자로 별도 요청을 보낸다. */
export const runQuickAnswer: QuickAnswerRunner = async (options, onDelta) => {
	const codex = options.kind === SessionKind.Codex;
	const command = await resolveCommand(codex ? 'codex' : 'claude');
	if (!command) {
		throw new Error((codex ? 'Codex' : 'Claude') + ' CLI를 찾지 못했습니다.');
	}
	const forked = !codex && !!options.providerSessionId;
	const args = codex
		? ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config',
			...codexSandboxArgs('read-only', false, undefined), ...(options.model ? ['-m', options.model] : []), '-']
		: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
			'--no-session-persistence', '--max-turns', '1', '--tools', '', '--strict-mcp-config',
			...(forked ? ['--resume', options.providerSessionId!, '--fork-session'] : []), '--model', QUICK_MODEL];
	const child = spawnCli(await cliLaunch(command, args), options.cwd, createAgentEnvironment({}));
	return new Promise<string>((resolve, reject) => {
		let text = '';
		let streamed = false;
		let stderr = '';
		let settled = false;
		const finish = (error: Error | undefined, value = '') => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			killTree(child);
			if (error) {
				reject(error);
			} else {
				resolve(value);
			}
		};
		const timer = setTimeout(() => finish(new Error('즉시 답이 너무 오래 걸려 멈췄습니다.')), QUICK_TIMEOUT_MS);
		child.stderr?.setEncoding('utf8');
		child.stderr?.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-1000); });
		child.on('error', error => finish(new Error(`Claude 를 시작하지 못했습니다: ${error.message}`)));
		child.on('close', code => finish(new Error(oneLine(stderr, 300) || `즉시 답 프로세스가 끝났습니다 (종료 코드 ${code}).`)));
		attachLineReader(child, line => {
			let message: Json;
			try {
				message = JSON.parse(line);
			} catch {
				return;
			}
			if (settled) return;
			if (codex) {
				const item = message['item'];
				if (message['type'] === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') {
					text = item.text;
				} else if (message['type'] === 'turn.completed') {
					if (!text.trim()) return finish(new Error('답이 비어 있습니다.'));
					onDelta(text);
					finish(undefined, text);
				} else if (message['type'] === 'turn.failed') {
					finish(new Error(message['error']?.message || 'Codex 즉시 답 실패'));
				} else if (message['type'] === 'error' && message['message']) {
					stderr = String(message['message']);
				}
				return;
			}
			if (message['type'] === 'assistant' && message['error']) {
				finish(new Error(message['error'] === 'rate_limit' ? 'Claude 사용량 한도에 도달했습니다.' : String(message['error'])));
				return;
			}
			if (message['type'] === 'stream_event' && !message['parent_tool_use_id']) {
				const event: Json = message['event'] ?? {};
				const delta = event['type'] === 'content_block_delta' ? event['delta']?.['text'] : undefined;
				if (typeof delta === 'string' && delta) {
					streamed = true;
					text += delta;
					onDelta(delta);
				}
			} else if (message['type'] === 'assistant' && !streamed) {
				for (const block of (message['message']?.['content'] ?? []) as Json[]) {
					if (block['type'] === 'text' && typeof block['text'] === 'string') {
						text += block['text'];
						onDelta(block['text']);
					}
				}
			} else if (message['type'] === 'result') {
				const result = typeof message['result'] === 'string' && message['result'] ? message['result'] : text;
				if (message['is_error'] || message['subtype'] !== 'success' || /^you['’]ve hit your weekly limit/i.test(result.trim())) {
					finish(new Error(oneLine(result, 300) || 'Claude 즉시 답 실패'));
				} else if (result.trim()) {
					finish(undefined, result);
				} else {
					finish(new Error(message['subtype'] === 'success' ? '답이 비어 있습니다.' : String(message['subtype'] ?? '즉시 답 실패')));
				}
			}
		});
		child.stdin?.on('error', () => { /* 프로세스가 먼저 끝난 경우 */ });
		const prompt = quickPrompt(options, forked);
		child.stdin?.end(codex ? prompt : JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
	});
};
