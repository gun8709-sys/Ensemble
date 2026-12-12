/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { IProviderLimits, IProviderStatus, IUsageWindow, SessionKind } from '../common/sessionHub.js';
import { writeFileDurable } from './durableFiles.js';
import { askCliServer, resolveCommand, runCliOnce } from './sessionHubAgentProcess.js';

// AI 계정 상태: 설치됐는지, 로그인했는지, 남은 사용량은 얼마인지.
// - 로그인: `claude auth status`(JSON), `codex login status` 로 확인한다. 계정 정보(이메일 등)는 담지 않는다.
// - 사용량: 확인할 때마다(10분마다·새로고침 단추) 공급자에 직접 묻는다. Claude 는 사용량 조회(Claude Code 의 /usage 와 같은 곳),
//   Codex 는 `codex app-server` 의 account/rateLimits/read. 그 사이에는 일하며 받은 값으로 고친다
//   (Claude 는 스트림의 rate_limit_event, Codex 는 대화 기록(rollout)의 token_count). 직접 묻지 못하면 일하며 받은 마지막 값을 둔다.
//   공급자가 알려 준 마지막 값을 시각과 함께 저장해 두고 보여 준다.

type Json = Record<string, any>;

const RECHECK_MS = 10 * 60 * 1000;
/** 같은 공급자에 직접 묻는 가장 짧은 간격. */
const ASK_GAP_MS = 30 * 1000;

const PROVIDERS: readonly { kind: SessionKind; label: string; command: string; loginCommand: string; loginSteps: readonly string[]; installSteps: readonly string[] }[] = [
	{
		kind: SessionKind.Claude, label: 'Claude', command: 'claude', loginCommand: 'claude auth login',
		loginSteps: ['터미널(PowerShell)을 엽니다.', '`claude auth login` 을 입력합니다.', '열리는 브라우저에서 Claude 계정으로 로그인합니다.', '끝나면 앙상블에서 다시 확인합니다.'],
		installSteps: ['PowerShell 에서 `irm https://claude.ai/install.ps1 | iex` 로 Claude Code 를 설치합니다.', '설치가 끝나면 `claude auth login` 으로 로그인합니다.'],
	},
	{
		kind: SessionKind.Codex, label: 'Codex', command: 'codex', loginCommand: 'codex login',
		loginSteps: ['터미널(PowerShell)을 엽니다.', '`codex login` 을 입력합니다.', '열리는 브라우저에서 ChatGPT 계정으로 로그인합니다.', '끝나면 앙상블에서 다시 확인합니다.'],
		installSteps: ['PowerShell 에서 `npm install -g @openai/codex` 로 Codex CLI 를 설치합니다.', '설치가 끝나면 `codex login` 으로 로그인합니다.'],
	},
];

/** 초·밀리초 어느 쪽이든 밀리초로. */
function toMs(value: unknown): number | undefined {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) {
		return undefined;
	}
	return number < 1e12 ? number * 1000 : number;
}

/** Claude 의 utilization 은 0~1 비율이다 (넘으면 1 보다 크다). 0~100 으로. */
function fractionToPercent(value: unknown): number | undefined {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0) {
		return undefined;
	}
	return Math.min(100, number * 100);
}

const CLAUDE_WINDOW_LABEL: Record<string, string> = {
	'five_hour': '5시간',
	'seven_day': '1주',
	'seven_day_opus': '1주 · Opus',
	'seven_day_sonnet': '1주 · Sonnet',
	'seven_day_overage_included': '1주 · 추가 사용량 포함',
	'overage': '추가 사용량',
};

function claudeStatus(value: unknown): IUsageWindow['status'] {
	return value === 'rejected' ? 'rejected' : value === 'allowed_warning' ? 'warning' : value === 'allowed' ? 'allowed' : undefined;
}

/** Claude 스트림의 rate_limit_info 를 사용량 창으로 바꾼다. 창별 값이 없으면 알려 준 창 하나만 쓴다. */
export function claudeLimits(info: Json, previous?: IProviderLimits): IProviderLimits | undefined {
	const windows = new Map<string, IUsageWindow>((previous?.windows ?? []).map(window => [window.id, window]));
	const unified: Json = info['unifiedWindows'] ?? info['unified_windows'] ?? {};
	for (const [id, value] of Object.entries(unified)) {
		const usedPercent = fractionToPercent((value as Json)?.['utilization']);
		if (usedPercent !== undefined) {
			windows.set(id, { id, label: CLAUDE_WINDOW_LABEL[id] ?? id, usedPercent, resetsAt: toMs((value as Json)['resetsAt']), status: claudeStatus((value as Json)['status']) });
		}
	}
	const type: string | undefined = info['rateLimitType'];
	const utilization = fractionToPercent(info['utilization']);
	if (type && !Object.keys(unified).length) {
		const known = windows.get(type);
		// 쓴 비율을 모르고 막힘 여부만 왔으면 예전 비율을 두고 상태만 바꾼다. 막혔으면 다 쓴 것이다.
		const usedPercent = utilization ?? (info['status'] === 'rejected' ? 100 : known?.usedPercent);
		if (usedPercent !== undefined) {
			windows.set(type, { id: type, label: CLAUDE_WINDOW_LABEL[type] ?? type, usedPercent, resetsAt: toMs(info['resetsAt']) ?? known?.resetsAt, status: claudeStatus(info['status']) });
		}
	}
	if (!windows.size) {
		return undefined;
	}
	return {
		windows: sortClaudeWindows([...windows.values()]),
		at: Date.now(),
		overage: info['isUsingOverage'] === true || undefined,
	};
}

/** 5시간·1주·1주 Opus… 순서로. 모르는 창(모델별 1주 등)은 뒤로. */
function sortClaudeWindows(windows: IUsageWindow[]): IUsageWindow[] {
	const order = Object.keys(CLAUDE_WINDOW_LABEL);
	const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
	return windows.sort((a, b) => rank(a.id) - rank(b.id));
}

/** ISO 시각 글이든 초·밀리초 숫자든 밀리초로. */
function toTime(value: unknown): number | undefined {
	if (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value.trim())) {
		const at = Date.parse(value);
		return Number.isFinite(at) ? at : undefined;
	}
	return toMs(value);
}

const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

/**
 * Claude 사용량 조회 응답을 사용량 창으로 바꾼다. 여기의 utilization 은 0~100 이다 (스트림의 0~1 과 다르다).
 * five_hour·seven_day 같은 창은 맨 위에, 모델별 1주 한도(예: Fable)는 limits 목록에만 온다.
 * "추가 사용량으로 쓰는 중"은 extra_usage 가 켜져 있고 다 쓴 창이 있을 때로 보고, extra_usage 를 모르면 이전 값(일하며 받은 값)을 잇는다.
 */
export function claudeUsageLimits(body: Json, at = Date.now(), previous?: IProviderLimits): IProviderLimits | undefined {
	const windows = new Map<string, IUsageWindow>();
	const add = (id: string, label: string, used: unknown, resetsAt: unknown) => {
		const number = Number(used);
		if (used === null || used === undefined || !Number.isFinite(number) || number < 0 || windows.has(id)) {
			return;
		}
		const usedPercent = Math.min(100, number);
		windows.set(id, { id, label, usedPercent, resetsAt: toTime(resetsAt), status: usedPercent >= 100 ? 'rejected' : usedPercent >= 90 ? 'warning' : 'allowed' });
	};
	for (const [id, label] of Object.entries(CLAUDE_WINDOW_LABEL)) {
		const value: Json | undefined = body[id];
		if (value && typeof value === 'object') {
			add(id, label, value['utilization_precise'] ?? value['utilization'], value['resets_at']);
		}
	}
	for (const limit of Array.isArray(body['limits']) ? body['limits'] as Json[] : []) {
		const model: Json | undefined = limit?.['scope']?.['model'];
		const name = model?.['display_name'] ?? model?.['id'];
		if (limit?.['kind'] === 'weekly_scoped' && typeof name === 'string' && name.trim()) {
			const id = `seven_day_${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
			add(id, CLAUDE_WINDOW_LABEL[id] ?? `1주 · ${name.trim()}`, limit['percent_precise'] ?? limit['percent'], limit['resets_at']);
		}
	}
	if (!windows.size) {
		return undefined;
	}
	const extra: Json | undefined = body['extra_usage'];
	const full = [...windows.values()].some(window => window.usedPercent >= 100);
	const overage = extra && typeof extra === 'object' && typeof extra['is_enabled'] === 'boolean'
		? (extra['is_enabled'] && full) || undefined
		: previous?.overage;
	return { windows: sortClaudeWindows([...windows.values()]), at, overage };
}

export function claudeConfigDir(): string {
	return process.env['CLAUDE_CONFIG_DIR'] || join(os.homedir(), '.claude');
}

/**
 * Claude Code 가 저장해 둔 로그인 토큰. 없거나 곧 만료되면 undefined.
 * 토큰을 새로 받는 일은 하지 않는다 (Claude Code 가 쓰는 토큰을 앙상블이 바꾸지 않게). 세션이 일하면 Claude Code 가 새로 받는다.
 */
export function readClaudeAccessToken(configDir = claudeConfigDir(), now = Date.now()): string | undefined {
	const credential = readClaudeCredential(configDir, now);
	return credential && !credential.expired ? credential.token : undefined;
}

/**
 * Claude Code 로그인 저장 파일의 토큰과 만료 여부. 파일이나 claudeAiOauth 가 없으면 undefined —
 * 맥(키체인에 둔다)이나 API 키로 로그인한 경우라 직접 묻지 못하는 환경이다 (만료와 다르다).
 */
function readClaudeCredential(configDir: string, now: number): { token: string; expired: boolean } | undefined {
	try {
		const stored: Json = JSON.parse(fs.readFileSync(join(configDir, '.credentials.json'), 'utf8'));
		const oauth: Json | undefined = stored['claudeAiOauth'];
		const token = oauth?.['accessToken'];
		if (typeof token !== 'string' || !token) {
			return undefined;
		}
		const expiresAt = Number(oauth?.['expiresAt']);
		return { token, expired: Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now + 60_000 };
	} catch {
		return undefined;
	}
}

/** 직접 물은 결과: 새 값, 또는 사용자에게 보일 못 받은 까닭. */
export interface IUsageAnswer {
	readonly limits?: IProviderLimits;
	readonly error?: string;
}

const CLAUDE_TOKEN_HINT = 'Claude 세션이 한 번 일하면 다시 됩니다';

/**
 * Claude 에 남은 사용량을 직접 묻는다. 못 받으면 error 에 까닭을 담는다 (토큰은 어디에도 남기지 않는다).
 * 로그인 저장 파일이 없는 환경(맥 키체인·API 키 로그인)은 묻지 않고 조용히 빈 답을 준다 — 일하며 받은 값을 쓴다.
 */
export async function fetchClaudeUsage(options: { configDir?: string; fetchImpl?: typeof fetch; log?: (message: string) => void; timeoutMs?: number; previous?: IProviderLimits } = {}): Promise<IUsageAnswer> {
	const credential = readClaudeCredential(options.configDir ?? claudeConfigDir(), Date.now());
	if (!credential) {
		return {};
	}
	if (credential.expired) {
		return { error: `로그인 토큰이 만료되어 새로 받지 못했습니다. ${CLAUDE_TOKEN_HINT}.` };
	}
	const token = credential.token;
	try {
		const response = await (options.fetchImpl ?? fetch)(CLAUDE_USAGE_URL, {
			headers: { 'Authorization': `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'Accept': 'application/json' },
			signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
		});
		if (!response.ok) {
			options.log?.(`Claude 사용량 조회 실패: HTTP ${response.status}`);
			return {
				error: response.status === 401 || response.status === 403
					? `로그인 토큰을 받아 주지 않아 새로 받지 못했습니다 (HTTP ${response.status}). ${CLAUDE_TOKEN_HINT}.`
					: response.status === 429
						? '조회가 너무 잦다며 거절되었습니다 (HTTP 429). 잠시 뒤 다시 누르세요.'
						: `새로 받지 못했습니다 (HTTP ${response.status}).`,
			};
		}
		const limits = claudeUsageLimits(await response.json() as Json, Date.now(), options.previous);
		return limits ? { limits } : { error: '사용량을 알려 주지 않았습니다.' };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		options.log?.(`Claude 사용량 조회 실패: ${message}`);
		return { error: `새로 받지 못했습니다 (${/timeout|abort/i.test(message) ? '응답 없음' : '연결 실패'}).` };
	}
}

function windowLabel(minutes: number | undefined): string {
	if (!minutes) {
		return '한도';
	}
	if (minutes % 10080 === 0) {
		return minutes === 10080 ? '1주' : `${minutes / 10080}주`;
	}
	if (minutes % 1440 === 0) {
		return `${minutes / 1440}일`;
	}
	if (minutes % 60 === 0) {
		return `${minutes / 60}시간`;
	}
	return `${minutes}분`;
}

/** Codex 의 rate_limits 를 사용량 창으로 바꾼다. */
export function codexLimits(rate: Json, at = Date.now()): IProviderLimits | undefined {
	const windows: IUsageWindow[] = [];
	for (const id of ['primary', 'secondary']) {
		const value: Json | undefined = rate[id];
		const used = Number(value?.['used_percent']);
		if (value && Number.isFinite(used) && used >= 0) {
			// used_percent 는 늘 0~100 이다 (0.5 는 0.5%).
			const percent = Math.min(100, used);
			const resetsAt = toMs(value['resets_at']) ?? (value['resets_in_seconds'] ? at + Number(value['resets_in_seconds']) * 1000 : undefined);
			windows.push({ id, label: windowLabel(Number(value['window_minutes']) || undefined), usedPercent: percent, resetsAt, status: percent >= 100 ? 'rejected' : percent >= 90 ? 'warning' : 'allowed' });
		}
	}
	if (!windows.length) {
		return undefined;
	}
	const credits: Json | undefined = rate['credits'];
	return {
		windows, at,
		credits: credits?.['unlimited'] ? '무제한' : credits?.['has_credits'] && credits['balance'] !== undefined ? String(credits['balance']) : undefined,
	};
}

/** `codex app-server` 의 account/rateLimits/read 결과(camelCase)를 사용량 창으로. 대화 기록의 rate_limits 와 내용은 같다. */
export function codexAppLimits(result: Json | undefined, at = Date.now()): IProviderLimits | undefined {
	const rate: Json | undefined = result?.['rateLimits'];
	if (!rate || typeof rate !== 'object') {
		return undefined;
	}
	const window = (value: Json | undefined) => value ? { used_percent: value['usedPercent'], window_minutes: value['windowDurationMins'], resets_at: value['resetsAt'] } : undefined;
	const credits: Json | undefined = rate['credits'];
	return codexLimits({
		primary: window(rate['primary']),
		secondary: window(rate['secondary']),
		credits: credits ? { has_credits: credits['hasCredits'], unlimited: credits['unlimited'], balance: credits['balance'] } : undefined,
	}, at);
}

export function codexHome(): string {
	return process.env['CODEX_HOME'] || join(os.homedir(), '.codex');
}

/** 이름이 큰 것부터 (날짜 폴더). */
function listDesc(dir: string): string[] {
	try {
		return fs.readdirSync(dir).sort().reverse();
	} catch {
		return [];
	}
}

/** 최근 날짜 폴더부터 (최근 30일). 기록은 sessions/연/월/일/rollout-<시각>-<대화 ID>.jsonl 에 쌓인다. */
function* codexDayDirs(): Generator<string> {
	const root = join(codexHome(), 'sessions');
	let days = 0;
	for (const year of listDesc(root)) {
		for (const month of listDesc(join(root, year))) {
			for (const day of listDesc(join(root, year, month))) {
				yield join(root, year, month, day);
				if (++days >= 30) {
					return;
				}
			}
		}
	}
}

/** 최근에 고친 Codex 기록 파일들 (최근 것부터, 많아야 limit 개). */
export function listCodexRollouts(limit = 40): string[] {
	const files: { path: string; mtime: number }[] = [];
	for (const dir of codexDayDirs()) {
		for (const name of listDesc(dir)) {
			if (!name.endsWith('.jsonl')) {
				continue;
			}
			try {
				files.push({ path: join(dir, name), mtime: fs.statSync(join(dir, name)).mtimeMs });
			} catch {
				// 지워졌다.
			}
		}
		if (files.length >= limit) {
			break;
		}
	}
	return files.sort((a, b) => b.mtime - a.mtime).slice(0, limit).map(file => file.path);
}

/** Codex 대화 기록(rollout) 파일을 찾는다. threadId 를 주면 그 대화의 파일을, 아니면 가장 최근에 고친 파일을. */
export function findCodexRollout(threadId?: string): string | undefined {
	if (!threadId) {
		return listCodexRollouts(1)[0];
	}
	for (const dir of codexDayDirs()) {
		const name = listDesc(dir).find(item => item.endsWith('.jsonl') && item.includes(threadId));
		if (name) {
			return join(dir, name);
		}
	}
	return undefined;
}

/** 남은 사용량을 알려 준 가장 최근 token_count. 짧은 대화는 없을 수 있어 최근 기록부터 거슬러 찾는다. */
export function latestCodexTokenCount(): { rateLimits?: Json; info?: Json; at: number } | undefined {
	let best: { rateLimits?: Json; info?: Json; at: number } | undefined;
	for (const path of listCodexRollouts(40)) {
		const token = readCodexTokenCount(path);
		if (token?.rateLimits && (!best || token.at > best.at)) {
			best = token;
			// 파일은 고친 때 순서라, 찾은 것보다 늦은 기록이 뒤에 있을 수는 없다.
			break;
		}
	}
	return best;
}

/** 파일 끝에서 마지막 token_count 사건을 읽는다. */
export function readCodexTokenCount(path: string): { rateLimits?: Json; info?: Json; at: number } | undefined {
	let fd: number | undefined;
	try {
		fd = fs.openSync(path, 'r');
		const size = fs.fstatSync(fd).size;
		const length = Math.min(size, 512 * 1024);
		const buffer = Buffer.alloc(length);
		fs.readSync(fd, buffer, 0, length, size - length);
		const lines = buffer.toString('utf8').split('\n');
		for (let index = lines.length - 1; index >= 0; index--) {
			const line = lines[index];
			if (!line.includes('"token_count"')) {
				continue;
			}
			try {
				const record: Json = JSON.parse(line);
				const payload: Json = record['payload'] ?? record['msg'] ?? record;
				const at = Date.parse(record['timestamp'] ?? '') || fs.statSync(path).mtimeMs;
				return { rateLimits: payload['rate_limits'] ?? undefined, info: payload['info'] ?? undefined, at };
			} catch {
				// 반쯤 쓰인 줄이다.
			}
		}
	} catch {
		// 없거나 읽을 수 없다.
	} finally {
		if (fd !== undefined) {
			fs.closeSync(fd);
		}
	}
	return undefined;
}

/** Codex 대화의 컨텍스트: 마지막 요청에 든 토큰과 모델의 컨텍스트 창. */
export function codexContext(info: Json | undefined): { contextTokens: number; contextWindow?: number } | undefined {
	const last: Json | undefined = info?.['last_token_usage'];
	if (!last) {
		return undefined;
	}
	const contextTokens = Number(last['input_tokens'] ?? 0) + Number(last['output_tokens'] ?? 0);
	const contextWindow = Number(info?.['model_context_window']) || undefined;
	return { contextTokens, contextWindow };
}

interface IStored {
	readonly limits?: Partial<Record<SessionKind, IProviderLimits>>;
}

/** AI 계정 상태를 모아 두고, 바뀌면 알린다. */
export class ProviderMonitor extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<readonly IProviderStatus[]>());
	readonly onDidChange = this._onDidChange.event;

	private readonly statuses = new Map<SessionKind, IProviderStatus>();
	private limits: Partial<Record<SessionKind, IProviderLimits>> = {};
	/** 마지막에 직접 묻지 못한 까닭 (저장하지 않는다). */
	private readonly usageErrors: Partial<Record<SessionKind, string>> = {};
	/** 마지막으로 공급자에 직접 물은 때. */
	private readonly lastAsked: Partial<Record<SessionKind, number>> = {};
	private checking: Promise<void> | undefined;
	private readonly saver = this._register(new RunOnceScheduler(() => this.save(), 1000));
	private timer: ReturnType<typeof setInterval> | undefined;
	private readonly path: string;

	constructor(dataDir: string, private readonly log: (message: string) => void) {
		super();
		this.path = join(dataDir, 'providers.json');
		try {
			const stored: IStored = JSON.parse(fs.readFileSync(this.path, 'utf8'));
			this.limits = stored.limits ?? {};
		} catch {
			// 처음이다.
		}
		for (const provider of PROVIDERS) {
			this.statuses.set(provider.kind, this.compose(provider.kind, { installed: true, loggedIn: undefined, checkedAt: 0 }));
		}
	}

	/** 처음 확인하고 주기적으로 다시 확인한다. */
	start(): void {
		void this.refresh();
		this.timer = setInterval(() => void this.refresh(), RECHECK_MS);
	}

	getAll(): IProviderStatus[] {
		return [...this.statuses.values()];
	}

	/** 로그인과 남은 사용량(Claude 는 직접 조회, Codex 는 기록)을 다시 확인한다. 이미 확인 중이면 그것을 기다린다. */
	refresh(): Promise<void> {
		this.checking ??= this.check().finally(() => {
			this.checking = undefined;
		});
		return this.checking;
	}

	/** 일하면서 받은 사용량을 반영한다. 새 값이 왔으니 못 받은 까닭은 지운다. */
	reportLimits(kind: SessionKind, limits: IProviderLimits): void {
		this.limits[kind] = limits;
		this.usageErrors[kind] = undefined;
		this.update(kind, {});
		this.saver.schedule();
	}

	/**
	 * 지금 공급자에 직접 물어도 되는가. 마지막으로 물은 지 ASK_GAP_MS 안이면 묻지 않고 가진 값을 쓴다
	 * (PC·휴대폰에서 새로고침을 연달아 눌러도 조회·codex app-server 실행이 몰리지 않게). 묻기로 하면 그 시각을 적는다.
	 */
	private due(kind: SessionKind, now = Date.now()): boolean {
		if (now - (this.lastAsked[kind] ?? 0) < ASK_GAP_MS) {
			return false;
		}
		this.lastAsked[kind] = now;
		return true;
	}

	/** 일하다 로그인 문제로 보이는 오류가 났다. 다시 확인한다. */
	suspectLoggedOut(kind: SessionKind): void {
		if (kind === SessionKind.Claude || kind === SessionKind.Codex) {
			void this.refresh();
		}
	}

	private async check(): Promise<void> {
		await Promise.all(PROVIDERS.map(async provider => {
			const command = await resolveCommand(provider.command);
			if (!command) {
				this.update(provider.kind, { installed: false, loggedIn: undefined, plan: undefined, checkedAt: Date.now() });
				return;
			}
			try {
				if (provider.kind === SessionKind.Claude) {
					const result = await runCliOnce(command, ['auth', 'status'], 20000);
					const status: Json = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
					const loggedIn = status['loggedIn'] === true;
					// 일하지 않아도 남은 사용량이 맞게 Claude 에 직접 묻는다. 못 받으면 일하며 받은 마지막 값을 두고 까닭을 보인다.
					if (!loggedIn) {
						this.usageErrors[SessionKind.Claude] = undefined;
					} else if (this.due(SessionKind.Claude)) {
						const answer = await fetchClaudeUsage({ log: this.log, previous: this.limits[SessionKind.Claude] });
						if (answer.limits) {
							this.limits[SessionKind.Claude] = answer.limits;
							this.saver.schedule();
						}
						this.usageErrors[SessionKind.Claude] = answer.error;
					}
					this.update(provider.kind, { installed: true, loggedIn, plan: claudePlan(status), checkedAt: Date.now() });
				} else {
					const result = await runCliOnce(command, ['login', 'status'], 20000);
					const text = `${result.stdout}\n${result.stderr}`;
					const loggedIn = result.code === 0 && /logged in/i.test(text) && !/not logged in/i.test(text);
					const method = /using (?<method>[A-Za-z ]+)/i.exec(text)?.groups?.['method']?.trim();
					// 남은 사용량은 Codex 에 직접 묻고, 안 되면 Codex 가 일하며 남긴 마지막 기록을 본다.
					let limits: IProviderLimits | undefined;
					if (!loggedIn) {
						this.usageErrors[SessionKind.Codex] = undefined;
					} else if (this.due(SessionKind.Codex)) {
						try {
							limits = codexAppLimits(await askCliServer(command, ['app-server'], 'account/rateLimits/read', undefined, 20000) as Json);
							this.usageErrors[SessionKind.Codex] = limits ? undefined : '사용량을 알려 주지 않아 마지막 기록을 보여 줍니다.';
						} catch (error) {
							this.log(`Codex 사용량 조회 실패: ${error instanceof Error ? error.message : error}`);
							this.usageErrors[SessionKind.Codex] = '직접 묻지 못해 Codex 가 일하며 남긴 마지막 기록을 보여 줍니다.';
						}
					}
					if (!limits) {
						const token = latestCodexTokenCount();
						limits = token?.rateLimits ? codexLimits(token.rateLimits, token.at) : undefined;
					}
					if (limits && (!this.limits[SessionKind.Codex] || limits.at >= this.limits[SessionKind.Codex]!.at)) {
						this.limits[SessionKind.Codex] = limits;
						this.saver.schedule();
					}
					this.update(provider.kind, { installed: true, loggedIn, plan: loggedIn ? method : undefined, checkedAt: Date.now() });
				}
			} catch (error) {
				this.log(`${provider.label} 로그인 확인 실패: ${error}`);
				this.update(provider.kind, { installed: true, checkedAt: Date.now() });
			}
		}));
	}

	private update(kind: SessionKind, change: Partial<Pick<IProviderStatus, 'installed' | 'loggedIn' | 'plan' | 'checkedAt'>>): void {
		const current = this.statuses.get(kind);
		if (!current) {
			return;
		}
		this.statuses.set(kind, this.compose(kind, { ...current, ...change }));
		this._onDidChange.fire(this.getAll());
	}

	private compose(kind: SessionKind, state: Pick<IProviderStatus, 'installed' | 'loggedIn' | 'plan' | 'checkedAt'>): IProviderStatus {
		const provider = PROVIDERS.find(item => item.kind === kind)!;
		return {
			kind, label: provider.label, installed: state.installed, loggedIn: state.loggedIn, plan: state.plan,
			loginCommand: provider.loginCommand,
			loginSteps: state.installed ? provider.loginSteps : provider.installSteps,
			limits: this.limits[kind],
			usageError: this.usageErrors[kind],
			checkedAt: state.checkedAt,
		};
	}

	private save(): void {
		try {
			writeFileDurable(this.path, JSON.stringify({ limits: this.limits } satisfies IStored, undefined, '\t'));
		} catch (error) {
			this.log(`사용량 저장 실패: ${error}`);
		}
	}

	override dispose(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
		if (this.saver.isScheduled()) {
			this.saver.cancel();
			this.save();
		}
		super.dispose();
	}
}

function claudePlan(status: Json): string | undefined {
	if (status['loggedIn'] !== true) {
		return undefined;
	}
	const tier: string | undefined = status['planTier'] ?? status['subscriptionType'];
	if (!tier) {
		return status['authMethod'] === 'console' ? 'API' : undefined;
	}
	// max_5x → Max 5x, pro → Pro
	return tier.split('_').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

/** 오류 글이 로그인 문제로 보이는가. */
/** 사용 한도에 걸려 끝나지 못한 차례의 오류 글인지 (예: "You've hit your 5-hour limit · resets 3:40am"). */
export function looksLimited(text: string | undefined): boolean {
	return !!text && /(hit your .*limit|usage limit|rate limit|limit reached|limit · resets|resets \d{1,2}(:\d{2})?\s*[ap]m|사용량 한도|사용 한도)/i.test(text);
}

/**
 * 한도 오류 글의 "resets 3:40am" 에서 한도가 풀리는 때(ms)를 읽는다. 시각만 있으면 이 PC 의 시각으로 보고,
 * 이미 지난 시각이면 다음 날로 본다. 읽지 못하면 undefined.
 */
export function limitResetFromText(text: string | undefined, now = Date.now()): number | undefined {
	const match = text?.match(/resets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
	if (!match) {
		return undefined;
	}
	let hour = Number(match[1]);
	const minute = Number(match[2] ?? 0);
	const half = match[3]?.toLowerCase();
	if (hour > 23 || minute > 59 || (half && (hour < 1 || hour > 12))) {
		return undefined;
	}
	if (half) {
		hour = (hour % 12) + (half === 'pm' ? 12 : 0);
	}
	const at = new Date(now);
	at.setHours(hour, minute, 0, 0);
	if (at.getTime() <= now - 60_000) {
		at.setDate(at.getDate() + 1);
	}
	return at.getTime();
}

export function looksLoggedOut(text: string | undefined): boolean {
	return !!text && /(\/login|not logged in|log ?in again|invalid api key|authentication|unauthorized|401|oauth token|token (has )?expired|please run .*login)/i.test(text);
}
