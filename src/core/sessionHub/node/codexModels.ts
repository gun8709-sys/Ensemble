// Codex 모델 목록. 로그인한 계정마다 쓸 수 있는 모델이 달라 `codex debug models` 로 받아 온다.
// Codex 설정(config.toml)의 모델을 이 계정에서 쓸 수 없으면, 앙상블이 쓸 수 있는 모델을 골라 직접 넘긴다.

import * as fs from 'fs';
import { createHash } from 'crypto';
import { join } from 'path';
import { IChoice } from '../common/sessionHub.js';
import { codexHome } from './providerStatus.js';
import { resolveCommand, runCliOnce } from './sessionHubAgentProcess.js';

interface ICodexModel {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	/** 모델 고르기 목록에 보이는 모델. 숨은 모델도 이름을 알면 쓸 수 있다. */
	readonly listed: boolean;
	readonly priority: number;
	/** 고를 수 있는 생각 깊이. 비어 있으면 모른다는 뜻이라 막지 않는다. */
	readonly efforts: readonly string[];
	readonly defaultEffort?: string;
	readonly contextWindow?: number;
}

export interface ICodexCatalog {
	/** 우선순위 순. 숨은 모델도 들어 있다. */
	readonly models: readonly ICodexModel[];
	/** Codex 설정(config.toml)에 적힌 모델과 생각 깊이. */
	readonly configuredModel?: string;
	readonly configuredEffort?: string;
	/** 지금 쓰는 Codex CLI 의 버전. */
	readonly cliVersion?: string;
	/** 더 새 Codex(Codex 앱 등)가 받아 둔 목록에만 있는 모델. CLI 를 올리면 쓸 수 있다. */
	readonly newer?: { readonly version: string; readonly models: readonly ICodexModel[] };
	readonly at: number;
}

/** Codex CLI 를 올리는 명령. */
export const CODEX_UPDATE_COMMAND = 'npm install -g @openai/codex@latest';

/** 실제로 넘길 값. undefined 는 넘기지 않고 Codex 설정을 따른다는 뜻. */
interface ICodexChoice {
	readonly model?: string;
	readonly effort?: string;
}

/** 생각 깊이: 낮은 것부터. */
export const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** `codex debug models` 나 models_cache.json 의 목록을 읽는다. */
export function parseCodexModels(raw: unknown): ICodexModel[] {
	const list = (raw as { models?: unknown } | undefined)?.models;
	if (!Array.isArray(list)) {
		return [];
	}
	const result: ICodexModel[] = [];
	for (const item of list) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const model = item as Record<string, unknown>;
		const id = text(model['slug']) ?? text(model['id']);
		if (!id) {
			continue;
		}
		const levels = Array.isArray(model['supported_reasoning_levels']) ? model['supported_reasoning_levels'] : [];
		const efforts = levels
			.map(level => typeof level === 'string' ? level : (level as { effort?: unknown } | undefined)?.effort)
			.filter((effort): effort is string => typeof effort === 'string' && !!effort);
		result.push({
			id,
			label: text(model['display_name']) ?? id,
			description: text(model['description']),
			listed: model['visibility'] === undefined || model['visibility'] === 'list',
			priority: typeof model['priority'] === 'number' ? model['priority'] : 1000,
			efforts,
			defaultEffort: text(model['default_reasoning_level']),
			contextWindow: typeof model['context_window'] === 'number' ? model['context_window'] : undefined,
		});
	}
	return result.sort((a, b) => a.priority - b.priority);
}

/** config.toml 맨 위(표 밖)의 model, model_reasoning_effort 만 읽는다. */
export function parseCodexConfig(source: string): { model?: string; effort?: string } {
	const result: { model?: string; effort?: string } = {};
	for (const raw of source.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('[')) {
			break;
		}
		const match = /^(model|model_reasoning_effort)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
		if (match) {
			const value = (match[2] ?? match[3] ?? '').trim() || undefined;
			if (match[1] === 'model') {
				result.model = value;
			} else {
				result.effort = value;
			}
		}
	}
	return result;
}

function find(catalog: ICodexCatalog, id: string | undefined): ICodexModel | undefined {
	return id ? catalog.models.find(model => model.id === id) : undefined;
}

/** 세션이 모델을 고르지 않았을 때 쓰는 모델: 설정의 모델을 쓸 수 있으면 그것, 아니면 목록의 첫 모델. */
export function defaultCodexModel(catalog: ICodexCatalog): ICodexModel | undefined {
	return find(catalog, catalog.configuredModel) ?? catalog.models.find(model => model.listed) ?? catalog.models[0];
}

/** 설정에 모델이 적혀 있는데 이 계정에서 쓸 수 없으면 그 이름. */
export function unusableConfiguredModel(catalog: ICodexCatalog): string | undefined {
	return catalog.configuredModel && !find(catalog, catalog.configuredModel) ? catalog.configuredModel : undefined;
}

/**
 * 세션 설정과 Codex 설정을 보고 실제로 넘길 모델·생각 깊이를 정한다.
 * - 세션이 고른 모델을 이 계정에서 쓸 수 있으면 그대로 넘긴다.
 * - 고르지 않았고 설정의 모델을 쓸 수 있으면 넘기지 않는다 (Codex 설정을 따름).
 * - 그 밖에는 쓸 수 있는 기본 모델을 직접 넘긴다.
 * - 생각 깊이는 그 모델이 받지 않는 값이면 모델의 기본값으로 바꾼다.
 */
export function resolveCodexChoice(catalog: ICodexCatalog | undefined, model: string | undefined, effort: string | undefined): ICodexChoice {
	if (!catalog || !catalog.models.length) {
		return { model, effort };
	}
	let chosen = find(catalog, model);
	let pass = !!chosen;
	if (!chosen) {
		const configured = find(catalog, catalog.configuredModel);
		chosen = configured ?? defaultCodexModel(catalog);
		pass = !configured;
	}
	if (!chosen) {
		return { model, effort };
	}
	const target = chosen;
	const supports = (value: string | undefined) => !!value && (!target.efforts.length || target.efforts.includes(value));
	let nextEffort: string | undefined;
	if (effort) {
		nextEffort = supports(effort) ? effort : target.defaultEffort;
	} else if (catalog.configuredEffort && !supports(catalog.configuredEffort)) {
		nextEffort = target.defaultEffort;
	}
	return { model: pass ? target.id : undefined, effort: nextEffort };
}

/**
 * 모델 고르기 목록: 보이는 모델과, 숨었지만 설정에 적힌 모델. Codex 설명은 영어라 이름만 보인다.
 * CLI 를 올려야 쓰는 모델은 앞에 두되 고를 수 없게 둔다.
 */
export function codexModelChoices(catalog: ICodexCatalog): IChoice[] {
	const usable = catalog.models
		.filter(model => model.listed || model.id === catalog.configuredModel)
		.map(model => ({ id: model.id, label: model.label }));
	const locked = (catalog.newer?.models ?? []).map(model => ({ id: model.id, label: `${model.label} · CLI 업데이트 필요`, disabled: true }));
	return [...locked, ...usable];
}

/** 모델 이름. 지금 목록에 없으면 더 새 목록에서 찾는다. */
export function codexModelLabel(catalog: ICodexCatalog, id: string): string {
	return find(catalog, id)?.label ?? catalog.newer?.models.find(model => model.id === id)?.label ?? id;
}

/** CLI 를 올려야 쓸 수 있는 모델인지. */
export function needsNewerCli(catalog: ICodexCatalog, id: string | undefined): boolean {
	return !!id && !find(catalog, id) && !!catalog.newer?.models.some(model => model.id === id);
}

/** 모델 고르기 옆에 알릴 말. 알릴 것이 없으면 undefined. */
export function codexModelNotice(catalog: ICodexCatalog): string | undefined {
	const fallback = defaultCodexModel(catalog);
	const unusable = unusableConfiguredModel(catalog);
	const cli = catalog.cliVersion ? `Codex CLI ${catalog.cliVersion}` : 'Codex CLI';
	const update = `CLI 를 올리면 쓸 수 있습니다 (${CODEX_UPDATE_COMMAND}).`;
	if (unusable && needsNewerCli(catalog, unusable)) {
		return `Codex 설정의 ${codexModelLabel(catalog, unusable)} 은(는) 지금 ${cli} 로는 쓸 수 없습니다 (Codex 앱은 ${catalog.newer!.version}). ${update} 그때까지 ${fallback?.label ?? '다른 모델'} 을(를) 기본으로 씁니다.`;
	}
	if (unusable) {
		return `Codex 설정의 ${unusable} 모델을 지금 ${cli} 로는 쓸 수 없어 ${fallback?.label ?? '다른 모델'} 을(를) 기본으로 씁니다.`;
	}
	if (catalog.newer?.models.length) {
		return `${cli} 가 오래되어 ${catalog.newer.models.map(model => model.label).join(', ')} 은(는) 아직 고를 수 없습니다. ${update}`;
	}
	return undefined;
}

/** 버전 글에서 숫자 부분을 읽는다 ("codex-cli 0.174.0-alpha.17" → 0.174.0-alpha.17). */
export function parseCodexVersion(output: string | undefined): string | undefined {
	return /(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(output ?? '')?.[1];
}

/** 버전 비교. 앞의 세 숫자만 본다. */
export function compareVersions(a: string, b: string): number {
	const parts = (value: string) => value.split(/[.-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
	const left = parts(a);
	const right = parts(b);
	for (let i = 0; i < 3; i++) {
		if (left[i] !== right[i]) {
			return left[i] - right[i];
		}
	}
	return 0;
}

/**
 * 지금 CLI 의 목록에 더 새 Codex 가 받아 둔 목록을 견준다. 더 새 쪽에만 있는 보이는 모델을 newer 로 단다.
 */
export function withNewerModels(catalog: ICodexCatalog, caches: readonly { readonly version: string; readonly models: readonly ICodexModel[] }[]): ICodexCatalog {
	if (!catalog.cliVersion) {
		return catalog;
	}
	const newest = [...caches].filter(cache => compareVersions(cache.version, catalog.cliVersion!) > 0).sort((a, b) => compareVersions(b.version, a.version))[0];
	if (!newest) {
		return catalog;
	}
	const have = new Set(catalog.models.map(model => model.id));
	const models = newest.models.filter(model => model.listed && !have.has(model.id));
	return models.length ? { ...catalog, newer: { version: newest.version, models } } : catalog;
}

/** 목록의 모델들이 받는 생각 깊이를 모두 모은다. */
export function codexEffortChoices(catalog: ICodexCatalog): IChoice[] {
	const all = new Set<string>();
	for (const model of catalog.models) {
		if (model.listed || model.id === catalog.configuredModel) {
			model.efforts.forEach(effort => all.add(effort));
		}
	}
	const rank = (effort: string) => {
		const index = EFFORT_ORDER.indexOf(effort);
		return index < 0 ? EFFORT_ORDER.length : index;
	};
	return [...all].sort((a, b) => rank(a) - rank(b)).map(id => ({ id, label: id }));
}

/** Codex 가 모델을 받지 않아 끝난 차례인지. */
export function looksUnsupportedModel(error: string | undefined): boolean {
	return !!error && /\bmodel\b[^\n]{0,120}\b(is not supported|not supported|does not exist|not found|unavailable|is not available)\b|unsupported model|unknown model/i.test(error);
}

function readCodexConfig(): { model?: string; effort?: string } {
	try {
		return parseCodexConfig(fs.readFileSync(join(codexHome(), 'config.toml'), 'utf8'));
	} catch {
		return {};
	}
}

/** Codex 들이 남긴 목록 사본(models_cache*.json)을 모두 읽는다. Codex 앱 같은 더 새 Codex 가 받은 목록이 들어 있다. */
function readModelCaches(): { version: string; models: ICodexModel[] }[] {
	const result: { version: string; models: ICodexModel[] }[] = [];
	let names: string[] = [];
	try {
		names = fs.readdirSync(codexHome()).filter(name => /^models_cache(\..+)?\.json$/.test(name));
	} catch {
		return result;
	}
	for (const name of names) {
		try {
			const raw = JSON.parse(fs.readFileSync(join(codexHome(), name), 'utf8'));
			const version = parseCodexVersion(typeof raw?.client_version === 'string' ? raw.client_version : undefined);
			const models = parseCodexModels(raw);
			if (version && models.length) {
				result.push({ version, models });
			}
		} catch {
			// 깨진 사본은 건너뛴다.
		}
	}
	return result;
}

/** 실제 Codex 에서 목록을 받는다. CLI 가 안 되면 Codex 가 남긴 목록 사본(models_cache.json)을 읽는다. */
export async function loadCodexCatalog(): Promise<ICodexCatalog | undefined> {
	const config = readCodexConfig();
	// CLI 가 목록을 받으며 사본을 덮어쓸 수 있어, 더 새 Codex 가 남긴 사본을 먼저 읽어 둔다.
	const caches = readModelCaches();
	let models: ICodexModel[] = [];
	let cliVersion: string | undefined;
	const command = await resolveCommand('codex');
	if (command) {
		try {
			cliVersion = parseCodexVersion((await runCliOnce(command, ['--version'], 15_000)).stdout);
		} catch {
			// 버전을 모르면 더 새 모델을 견주지 않는다.
		}
		try {
			const result = await runCliOnce(command, ['debug', 'models'], 30_000);
			if (result.code === 0) {
				models = parseCodexModels(JSON.parse(result.stdout));
			}
		} catch {
			// 아래 사본으로 넘어간다.
		}
	}
	if (!models.length) {
		try {
			models = parseCodexModels(JSON.parse(fs.readFileSync(join(codexHome(), 'models_cache.json'), 'utf8')));
		} catch {
			// 목록을 모른다.
		}
	}
	if (!models.length) {
		return undefined;
	}
	return withNewerModels({ models, configuredModel: config.model, configuredEffort: config.effort, cliVersion, at: Date.now() }, caches);
}

/** 목록을 못 받은 뒤 다시 해 보기까지의 시간. */
const RETRY_MS = 60_000;

/**
 * 받아 온 목록을 들고 있는다. 처음 한 번만 기다리게 하고, 오래되면 들고 있는 값을 주면서 뒤에서 새로 받는다.
 */
export class ModelCatalog<T extends { readonly models: readonly object[]; readonly at: number }> {

	private current: T | undefined;
	private pending: Promise<T | undefined> | undefined;
	private failedAt = -Infinity;
	/** 목록의 내용이 바뀌면 달라지는 값. */
	key = '';

	constructor(
		private readonly loader: (() => Promise<T | undefined>) | undefined,
		private readonly maxAgeMs = 30 * 60_000,
		private readonly changed?: () => void,
	) { }

	get value(): T | undefined {
		return this.current;
	}

	/** waitMs 를 주면 그만큼만 기다리고, 늦으면 들고 있는 값(없으면 undefined)을 준다. 받기는 뒤에서 이어진다. */
	async ensure(force = false, waitMs?: number): Promise<T | undefined> {
		if (!this.loader) {
			return undefined;
		}
		if (!force && this.current) {
			if (Date.now() - this.current.at > this.maxAgeMs && Date.now() - this.failedAt >= RETRY_MS) {
				void this.load();
			}
			return this.current;
		}
		// 방금 못 받았으면 화면을 열 때마다 다시 기다리게 하지 않는다.
		if (!force && !this.pending && Date.now() - this.failedAt < RETRY_MS) {
			return undefined;
		}
		// 새로 받으라는 때(CLI 업데이트 등)에는 하던 받기가 옛 목록일 수 있어, 끝난 뒤 다시 받는다.
		const loading = force && this.pending ? this.pending.then(() => this.load()) : this.load();
		if (waitMs === undefined) {
			return loading;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<T | undefined>(resolve => { timer = setTimeout(() => resolve(this.current), waitMs); });
		return Promise.race([loading, late]).finally(() => clearTimeout(timer));
	}

	private load(): Promise<T | undefined> {
		if (!this.pending && this.loader) {
			this.pending = this.loader()
				.then(value => {
					if (!value) {
						return this.failed();
					}
					const { at: _at, ...content } = value;
					const key = createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 12);
					const differs = key !== this.key;
					this.current = value;
					this.key = key;
					if (differs) {
						this.changed?.();
					}
					return value;
				}, () => this.failed())
				.finally(() => this.pending = undefined);
		}
		return this.pending ?? Promise.resolve(this.current);
	}

	private failed(): T | undefined {
		this.failedAt = Date.now();
		return this.current;
	}
}
