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
import { resolveCommand, runCliOnce } from './sessionHubAgentProcess.js';

// AI 계정 상태: 설치됐는지, 로그인했는지, 남은 사용량은 얼마인지.
// - 로그인: `claude auth status`(JSON), `codex login status` 로 확인한다. 계정 정보(이메일 등)는 담지 않는다.
// - 사용량: Claude 는 일할 때 스트림에 오는 rate_limit_event 로, Codex 는 Codex 가 남기는 대화 기록(rollout)의 token_count 로 안다.
//   공급자가 알려 준 마지막 값을 시각과 함께 저장해 두고 보여 준다.

type Json = Record<string, any>;

const RECHECK_MS = 10 * 60 * 1000;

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
	const order = Object.keys(CLAUDE_WINDOW_LABEL);
	return {
		windows: [...windows.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)),
		at: Date.now(),
		overage: info['isUsingOverage'] === true || undefined,
	};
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

	/** 로그인과 Codex 사용량을 다시 확인한다. 이미 확인 중이면 그것을 기다린다. */
	refresh(): Promise<void> {
		this.checking ??= this.check().finally(() => {
			this.checking = undefined;
		});
		return this.checking;
	}

	/** 일하면서 받은 사용량을 반영한다. */
	reportLimits(kind: SessionKind, limits: IProviderLimits): void {
		this.limits[kind] = limits;
		this.update(kind, {});
		this.saver.schedule();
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
					this.update(provider.kind, { installed: true, loggedIn: status['loggedIn'] === true, plan: claudePlan(status), checkedAt: Date.now() });
				} else {
					const result = await runCliOnce(command, ['login', 'status'], 20000);
					const text = `${result.stdout}\n${result.stderr}`;
					const loggedIn = result.code === 0 && /logged in/i.test(text) && !/not logged in/i.test(text);
					const method = /using (?<method>[A-Za-z ]+)/i.exec(text)?.groups?.['method']?.trim();
					const token = latestCodexTokenCount();
					const limits = token?.rateLimits ? codexLimits(token.rateLimits, token.at) : undefined;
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
