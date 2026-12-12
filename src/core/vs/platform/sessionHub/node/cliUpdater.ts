/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Claude·Codex CLI 를 조건(common/cliUpdate)에 맞춰 올린다.
//   Claude: `claude update` (설치 방식에 맞춰 CLI 가 스스로 올린다). 앙상블이 띄우는 Claude 는 DISABLE_AUTOUPDATER 로 스스로 올리지 않는다.
//   Codex: npm 의 최신 버전과 비교해 새것이면 `npm install -g @openai/codex@latest`.
// 그 AI 로 일하는 세션이 있으면 올리지 않는다. 올리는 동안 그 AI 의 새 차례는 끝날 때까지 기다린다 (whenIdle).

import { cliUpdateDue, compareCliVersions, DEFAULT_CLI_UPDATE_POLICY, ICliUpdatePolicy, normalizeCliUpdatePolicy, parseCliVersion } from '../common/cliUpdate.js';
import { ICliUpdateState, SessionKind } from '../common/sessionHub.js';
import { resolveCommand, runCliOnce } from './sessionHubAgentProcess.js';

type CliRun = (command: string, args: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string | undefined>>) => Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>;

export interface ICliUpdaterOptions {
	readonly log: (message: string) => void;
	/** 그 AI 로 일하는 세션이 있는가. */
	readonly busy: (kind: SessionKind) => boolean;
	/** 상태가 바뀌었다 (저장하고 화면에 알린다). */
	readonly changed: () => void;
	/**
	 * 조건을 바꾸면 바로 한 번 볼지. 주기 확인을 켠 앱에서만 켠다 (시험 앙상블에서 조건만 바꿔도 이 PC 의 CLI 가 바뀌지 않게).
	 * 꺼져 있어도 "지금 업데이트"(updateNow)는 돈다.
	 */
	readonly auto?: boolean;
	/** CLI 를 새 버전으로 바꿨다 (Codex 모델 목록처럼 버전에 딸린 것을 새로 받는다). */
	readonly updated?: (kind: SessionKind) => void;
	/** 시험용: CLI 를 찾고 돌리는 방법. */
	readonly resolve?: (name: string) => Promise<string | undefined>;
	readonly run?: CliRun;
	readonly now?: () => number;
}

/** 저장하는 CLI 하나의 기록. */
interface ICliRecord {
	policy: ICliUpdatePolicy;
	version?: string;
	latest?: string;
	checkedAt?: number;
	updatedAt?: number;
	message?: string;
	failed?: boolean;
	/** npm 에 설치했는데도 앙상블이 쓰는 codex 가 그대로였던 버전. 같은 버전은 자동으로 다시 설치하지 않는다. */
	stuckLatest?: string;
}

const KINDS: readonly SessionKind[] = [SessionKind.Claude, SessionKind.Codex];
const LABEL: Record<SessionKind, string> = { [SessionKind.Claude]: 'Claude', [SessionKind.Codex]: 'Codex' };
const CODEX_PACKAGE = '@openai/codex';

function firstLine(text: string): string {
	return text.split(/\r?\n/).map(line => line.trim()).find(line => line) ?? '';
}

export class CliUpdater {
	private readonly records = new Map<SessionKind, ICliRecord>();
	private readonly running = new Map<SessionKind, Promise<void>>();
	/** 실제로 CLI 파일을 바꾸는 단계 (claude update, npm install). 이 동안만 그 AI 의 새 프로세스를 띄우지 않는다. */
	private readonly replacing = new Map<SessionKind, Promise<unknown>>();
	private readonly waiting = new Map<SessionKind, string>();
	private readonly resolve: (name: string) => Promise<string | undefined>;
	private readonly run: CliRun;
	private readonly now: () => number;

	constructor(private readonly options: ICliUpdaterOptions, stored?: unknown) {
		this.resolve = options.resolve ?? resolveCommand;
		this.run = options.run ?? runCliOnce;
		this.now = options.now ?? Date.now;
		this.restore(stored);
	}

	/** 저장해 둔 조건과 지난 결과를 되살린다. */
	restore(stored: unknown): void {
		const saved = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<SessionKind, Partial<ICliRecord>>>;
		for (const kind of KINDS) {
			const item = saved[kind] ?? {};
			this.records.set(kind, {
				policy: normalizeCliUpdatePolicy(item.policy ?? DEFAULT_CLI_UPDATE_POLICY),
				version: typeof item.version === 'string' ? item.version : undefined,
				latest: typeof item.latest === 'string' ? item.latest : undefined,
				checkedAt: typeof item.checkedAt === 'number' ? item.checkedAt : undefined,
				updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : undefined,
				message: typeof item.message === 'string' ? item.message : undefined,
				failed: item.failed === true || undefined,
				stuckLatest: typeof item.stuckLatest === 'string' ? item.stuckLatest : undefined,
			});
		}
	}

	/** 저장할 내용. */
	toStored(): Record<string, ICliRecord> {
		return Object.fromEntries(KINDS.map(kind => [kind, { ...this.records.get(kind)! }]));
	}

	states(): ICliUpdateState[] {
		return KINDS.map(kind => {
			const record = this.records.get(kind)!;
			return {
				kind, label: LABEL[kind], policy: record.policy, version: record.version, latest: record.latest,
				checkedAt: record.checkedAt, updatedAt: record.updatedAt, message: record.message, failed: record.failed,
				running: this.running.has(kind), waiting: this.waiting.get(kind),
			};
		});
	}

	setPolicy(kind: SessionKind, policy: ICliUpdatePolicy): void {
		const record = this.records.get(kind);
		if (!record) {
			throw new Error('알 수 없는 AI 입니다.');
		}
		record.policy = normalizeCliUpdatePolicy(policy);
		this.waiting.delete(kind);
		this.options.changed();
		if (this.options.auto) {
			this.tick();
		}
	}

	/** 그 AI 의 CLI 파일을 바꾸는 중인가 (새 버전 확인만 하는 동안은 아니다). */
	isReplacing(kind: SessionKind): boolean {
		return this.replacing.has(kind);
	}

	/** 그 AI 의 CLI 파일을 바꾸는 중이면 끝날 때까지 기다린다 (새 차례가 바뀌는 중인 파일을 띄우지 않게). */
	async whenIdle(kind: SessionKind): Promise<void> {
		await this.replacing.get(kind)?.catch(() => undefined);
	}

	/** 다 끝날 때까지 기다린다 (확인 포함, 시험용). */
	async whenDone(kind: SessionKind): Promise<void> {
		await this.running.get(kind)?.catch(() => undefined);
	}

	/** CLI 파일을 바꾸는 명령을 돌린다. 도는 동안 whenIdle 이 기다린다. */
	private replace<T>(kind: SessionKind, work: Promise<T>): Promise<T> {
		const pending = work.finally(() => this.replacing.delete(kind));
		this.replacing.set(kind, pending);
		return pending;
	}

	/** 조건이 맞는 CLI 를 확인·업데이트한다. 주기 시계가 부른다. */
	tick(): void {
		const now = this.now();
		for (const kind of KINDS) {
			if (this.running.has(kind)) {
				continue;
			}
			const record = this.records.get(kind)!;
			const due = cliUpdateDue(record.policy, record.checkedAt, now, this.options.busy(kind));
			const before = this.waiting.get(kind);
			if (due.waiting) {
				this.waiting.set(kind, due.waiting);
			} else {
				this.waiting.delete(kind);
			}
			if (before !== due.waiting) {
				this.options.changed();
			}
			if (due.due) {
				void this.start(kind, false);
			}
		}
	}

	/** 조건과 상관없이 지금 확인하고 새 버전이면 올린다. */
	async updateNow(kind: SessionKind): Promise<void> {
		if (!this.records.has(kind)) {
			throw new Error('알 수 없는 AI 입니다.');
		}
		if (this.running.has(kind)) {
			return this.running.get(kind);
		}
		if (this.options.busy(kind)) {
			throw new Error(`${LABEL[kind]} 로 일하는 세션이 있어 지금은 올리지 않습니다. 일이 끝난 뒤 다시 누르세요.`);
		}
		return this.start(kind, true);
	}

	private start(kind: SessionKind, manual: boolean): Promise<void> {
		const pending = this.check(kind, manual).catch(error => {
			this.finish(kind, `확인하지 못했습니다: ${(error as Error).message}`, true);
		}).finally(() => {
			this.running.delete(kind);
			this.options.changed();
		});
		this.running.set(kind, pending);
		this.waiting.delete(kind);
		this.options.changed();
		return pending;
	}

	private finish(kind: SessionKind, message: string, failed: boolean, patch: Partial<ICliRecord> = {}): void {
		const record = this.records.get(kind)!;
		Object.assign(record, patch, { message, failed: failed || undefined, checkedAt: this.now() });
		this.options.log(`${LABEL[kind]} CLI 업데이트: ${message}`);
	}

	private async version(command: string): Promise<string | undefined> {
		try {
			const result = await this.run(command, ['--version'], 30_000);
			return parseCliVersion(`${result.stdout}\n${result.stderr}`);
		} catch {
			return undefined;
		}
	}

	private async check(kind: SessionKind, manual: boolean): Promise<void> {
		const command = await this.resolve(kind === SessionKind.Codex ? 'codex' : 'claude');
		if (!command) {
			this.finish(kind, 'CLI 를 찾지 못했습니다 (설치되지 않음)', true);
			return;
		}
		const before = await this.version(command);
		if (kind === SessionKind.Claude) {
			// 업데이트 명령에서는 스스로 올리지 말라는 표시를 뺀다.
			const result = await this.replace(kind, this.run(command, ['update'], 10 * 60_000, { DISABLE_AUTOUPDATER: undefined }));
			const after = await this.version(command);
			if (result.code !== 0) {
				this.finish(kind, `올리지 못했습니다: ${firstLine(result.stderr) || firstLine(result.stdout) || `종료 코드 ${result.code}`}`, true, { version: after ?? before });
			} else if (before && after && compareCliVersions(after, before) > 0) {
				this.finish(kind, `${before} → ${after} 로 올렸습니다`, false, { version: after, latest: after, updatedAt: this.now() });
				this.options.updated?.(kind);
			} else {
				this.finish(kind, `최신입니다${after ?? before ? ` (${after ?? before})` : ''}`, false, { version: after ?? before, latest: after ?? before });
			}
			return;
		}
		const npm = await this.resolve('npm');
		if (!npm) {
			this.finish(kind, 'npm 을 찾지 못해 Codex 를 올릴 수 없습니다', true, { version: before });
			return;
		}
		const view = await this.run(npm, ['view', CODEX_PACKAGE, 'version'], 90_000);
		const latest = parseCliVersion(view.stdout);
		if (!latest) {
			this.finish(kind, `최신 버전을 확인하지 못했습니다: ${firstLine(view.stderr) || '응답 없음'}`, true, { version: before });
			return;
		}
		if (before && compareCliVersions(latest, before) <= 0) {
			this.finish(kind, `최신입니다 (${before})`, false, { version: before, latest, stuckLatest: undefined });
			return;
		}
		const record = this.records.get(kind)!;
		if (!manual && record.stuckLatest === latest) {
			// 지난번에 설치해도 바뀌지 않았다. 같은 버전을 매시간 다시 설치하지 않는다.
			this.finish(kind, `새 버전 ${latest} 을(를) 설치해도 앙상블이 쓰는 codex 가 바뀌지 않아 자동으로는 다시 하지 않습니다. "지금 업데이트" 로 다시 해 보세요`, true, { version: before, latest });
			return;
		}
		// 확인하는 사이에 일을 시작했으면 다음으로 미룬다 (Windows 는 쓰는 중인 파일을 바꾸지 못한다). 확인한 때는 남기지 않아 곧 다시 본다.
		if (!manual && this.options.busy(kind)) {
			Object.assign(record, { version: before, latest });
			this.waiting.set(kind, `새 버전 ${latest} · 이 AI 로 일하는 세션이 끝나면 올립니다`);
			return;
		}
		const install = await this.replace(kind, this.run(npm, ['install', '-g', `${CODEX_PACKAGE}@latest`], 10 * 60_000));
		const after = await this.version(command);
		if (install.code !== 0) {
			const detail = firstLine(install.stderr) || `종료 코드 ${install.code}`;
			const reason = /EBUSY|EPERM/.test(install.stderr) ? `쓰는 중이거나 권한이 없어 바꾸지 못했습니다: ${detail}` : detail;
			this.finish(kind, `올리지 못했습니다: ${reason}`, true, { version: after ?? before, latest });
		} else if (before && (!after || compareCliVersions(after, before) <= 0)) {
			// npm 은 설치했지만 앙상블이 찾는 codex 는 다른 곳(다른 Node 의 npm, 따로 설치한 것)에서 온다.
			this.finish(kind, after
				? `npm 에는 ${latest} 을(를) 설치했지만 앙상블이 쓰는 codex(${command})는 ${after} 그대로입니다`
				: `npm 에는 ${latest} 을(를) 설치했지만 설치 뒤 codex(${command}) 버전을 읽지 못했습니다`, true, { version: after ?? before, latest, stuckLatest: latest });
		} else {
			this.finish(kind, before ? `${before} → ${after} 로 올렸습니다` : `${after ?? latest} 을(를) 설치했습니다`, false, { version: after ?? latest, latest, updatedAt: this.now(), stuckLatest: undefined });
			this.options.updated?.(kind);
		}
	}
}

