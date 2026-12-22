// Claude 모델 목록. 새 CLI 에 새 모델이 들어오면 앙상블을 고치지 않아도 고를 수 있게, CLI 의 첫 응답(initialize)에서 받아 온다.
// 모델을 부르지 않으므로 사용량이 들지 않는다. 목록을 못 받으면 계열 이름 넷(CLAUDE_FALLBACK_MODELS)을 쓴다.

import { claudeModelFamily, CLAUDE_FAMILIES, modelDisplayName } from '../common/sessionDispatch.js';
import { IChoice } from '../common/sessionHub.js';
import { EFFORT_ORDER } from './codexModels.js';
import { resolveCommand, runCliOnce } from './sessionHubAgentProcess.js';

interface IClaudeModel {
	/** CLI 의 --model 에 넘기는 값. 계열 이름(opus)이나 전체 ID(claude-opus-4-8). */
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	/** 계열 이름. 모르는 새 계열이면 전체 ID 에서 읽은 이름. */
	readonly family: string;
	/** 실제로 쓰이는 모델의 전체 ID. 계열 이름이 지금 가리키는 판을 안다. */
	readonly resolved?: string;
	/** 받는 생각 깊이. 빈 목록은 생각 깊이를 받지 않는 모델, undefined 는 모름. */
	readonly efforts?: readonly string[];
}

export interface IClaudeCatalog {
	readonly models: readonly IClaudeModel[];
	/** 모델을 고르지 않았을 때 CLI 가 쓰는 모델의 전체 ID. */
	readonly defaultModel?: string;
	readonly at: number;
}

const DESCRIPTIONS: Readonly<Record<string, string>> = { fable: '가장 지능이 높은 모델', haiku: '가장 빠른 모델' };

const CLAUDE_FALLBACK_MODELS: readonly IClaudeModel[] = CLAUDE_FAMILIES.map(family => ({
	id: family, label: family[0].toUpperCase() + family.slice(1), family, description: DESCRIPTIONS[family],
}));
const CLAUDE_FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 아는 계열은 높은 것부터, 모르는 새 계열은 맨 앞. */
function familyRank(family: string): number {
	return CLAUDE_FAMILIES.indexOf(family);
}

/** initialize 응답의 models 를 읽는다. 계열 이름(늘 최신 판)을 앞에, 판을 정한 모델을 뒤에 둔다. */
export function parseClaudeModels(raw: unknown): IClaudeCatalog | undefined {
	if (!Array.isArray(raw)) {
		return undefined;
	}
	const items = raw.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !!text(item['value']));
	// 생각 깊이를 알려 주지 않는 CLI 라면 "받지 않음" 으로 보지 않는다.
	const tellsEfforts = items.some(item => Array.isArray(item['supportedEffortLevels']));
	const found = new Map<string, IClaudeModel & { readonly pinned: boolean }>();
	let defaultModel: string | undefined;
	for (const item of items) {
		const id = text(item['value'])!;
		const resolved = text(item['resolvedModel']) ?? id;
		if (id === 'default') {
			defaultModel = text(item['resolvedModel']);
			continue;
		}
		if (item['disabled'] === true || found.has(id)) {
			continue;
		}
		const named = text(item['displayName']) ?? id;
		const known = modelDisplayName(resolved);
		const family = claudeModelFamily(resolved) ?? claudeModelFamily(id) ?? id.toLowerCase();
		const levels = item['supportedEffortLevels'];
		found.set(id, {
			id, family, resolved, pinned: id.startsWith('claude-'),
			label: known && known !== resolved ? known : named,
			description: DESCRIPTIONS[id],
			efforts: Array.isArray(levels) ? levels.filter((level): level is string => typeof level === 'string') : tellsEfforts ? [] : undefined,
		});
	}
	const latest = new Set([...found.values()].filter(model => !model.pinned).map(model => model.resolved));
	const models = [...found.values()]
		// 계열 이름이 이미 가리키는 판은 거듭 보이지 않는다.
		.filter(model => !model.pinned || !latest.has(model.resolved))
		.sort((a, b) => Number(a.pinned) - Number(b.pinned) || (a.pinned ? 0 : familyRank(a.family) - familyRank(b.family)))
		.map(({ pinned: _pinned, ...model }) => model);
	return models.length ? { models, defaultModel, at: Date.now() } : undefined;
}

/** 실제 Claude CLI 에서 목록을 받는다. */
export async function loadClaudeCatalog(): Promise<IClaudeCatalog | undefined> {
	const command = await resolveCommand('claude');
	if (!command) {
		return undefined;
	}
	const request = { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } };
	// 목록만 받는 실행이라 사용자의 훅·MCP 서버를 띄우지 않고 대화 기록도 남기지 않는다.
	// 응답만 받으면 되므로 CLI 가 다 끝나기를 기다리지 않는다.
	const answered = (stdout: string) => /"type":\s*"control_response"[^\n]*\n/.test(stdout);
	const result = await runCliOnce(command, [
		'-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
		'--strict-mcp-config', '--no-session-persistence', '--settings', '{"disableAllHooks":true}',
	], 20_000, undefined, `${JSON.stringify(request)}\n`, answered);
	for (const line of result.stdout.split('\n')) {
		try {
			const message = JSON.parse(line);
			if (message?.type === 'control_response') {
				return parseClaudeModels(message.response?.response?.models);
			}
		} catch {
			// 응답이 아닌 줄은 건너뛴다.
		}
	}
	return undefined;
}

function modelsOf(catalog: IClaudeCatalog | undefined): readonly IClaudeModel[] {
	return catalog?.models ?? CLAUDE_FALLBACK_MODELS;
}

export function claudeModelChoices(catalog: IClaudeCatalog | undefined): IChoice[] {
	return modelsOf(catalog).map(({ id, label, description }) => ({ id, label, description }));
}

export function claudeModelEfforts(catalog: IClaudeCatalog | undefined): Record<string, readonly string[]> | undefined {
	const known = modelsOf(catalog).filter(model => model.efforts);
	return known.length ? Object.fromEntries(known.map(model => [model.id, model.efforts!])) : undefined;
}

/** 목록의 모델들이 받는 생각 깊이를 모두 모은다 (낮은 것부터). */
export function claudeEffortChoices(catalog: IClaudeCatalog | undefined): IChoice[] {
	const all = [...new Set(modelsOf(catalog).flatMap(model => model.efforts ?? []))];
	const rank = (effort: string) => {
		const index = EFFORT_ORDER.indexOf(effort);
		return index < 0 ? EFFORT_ORDER.length : index;
	};
	return (all.length ? all.sort((a, b) => rank(a) - rank(b)) : CLAUDE_FALLBACK_EFFORTS).map(id => ({ id, label: id }));
}

/** 목록에서 ID·전체 ID·이름표로 찾는다. 계열 이름이 앞에 있어, 최신 판은 계열 이름으로 찾아진다. */
function findModel(catalog: IClaudeCatalog | undefined, name: string | undefined): IClaudeModel | undefined {
	const models = modelsOf(catalog);
	const wanted = name?.trim().toLowerCase();
	return wanted ? models.find(model => model.id.toLowerCase() === wanted)
		?? models.find(model => model.resolved?.toLowerCase() === wanted || model.label.toLowerCase() === wanted) : undefined;
}

/** 모델의 계열. 새 계열의 짧은 이름도 목록에 있으면 안다. */
export function claudeFamilyOf(catalog: IClaudeCatalog | undefined, model: string | undefined): string | undefined {
	return findModel(catalog, model)?.family ?? claudeModelFamily(model);
}

/** 계열들 (높은 것부터). 등급을 모르는 새 계열은 가장 높다고 본다. */
export function claudeFamilyOrder(catalog: IClaudeCatalog | undefined): string[] {
	const extra = modelsOf(catalog).map(model => model.family).filter(family => familyRank(family) < 0);
	return [...new Set([...extra, ...CLAUDE_FAMILIES])];
}

/** 등급을 알고 지금 목록에도 있는 계열들 (높은 것부터). */
export function claudeListedFamilies(catalog: IClaudeCatalog | undefined): string[] {
	const listed = CLAUDE_FAMILIES.filter(family => modelsOf(catalog).some(model => model.family === family));
	return listed.length ? listed : [...CLAUDE_FAMILIES];
}

/** CLI 에 넘길 모델: 목록에 있는 것은 그 ID, 계열 이름은 그 계열을 대표하는 ID. 목록에 없는 판은 다른 판으로 바꾸지 않고 모른다고 한다. */
export function claudeModelId(catalog: IClaudeCatalog | undefined, model: string | undefined): string | undefined {
	const listed = findModel(catalog, model);
	if (listed) {
		return listed.id;
	}
	const family = claudeModelFamily(model);
	return family && model!.trim().toLowerCase() === family ? modelsOf(catalog).find(item => item.family === family)?.id : undefined;
}

/** 판 번호를 견줄 수 있는 수로. 모르면 undefined. */
function versionOf(catalog: IClaudeCatalog | undefined, model: string): number | undefined {
	const match = /^claude-[a-z]+-(?<major>\d{1,2})(?:-(?<minor>\d{1,2}))?(?!\d)/i.exec(findModel(catalog, model)?.resolved ?? model);
	return match?.groups ? Number(match.groups['major']) * 100 + Number(match.groups['minor'] ?? 0) : undefined;
}

/**
 * requested 가 ceiling 보다 높지 않은지. 계열이 다르면 계열 등급으로, 같으면 판으로 본다.
 * 등급을 모르는 새 계열은 아는 계열보다 높다고 보고, 모르는 계열끼리는 같은 계열만 된다.
 */
export function claudeWithin(catalog: IClaudeCatalog | undefined, requested: string | undefined, ceiling: string | undefined): boolean {
	const want = claudeFamilyOf(catalog, requested);
	const limit = claudeFamilyOf(catalog, ceiling);
	if (!want || !limit) {
		return false;
	}
	if (want !== limit) {
		return familyRank(want) >= 0 && familyRank(want) > familyRank(limit);
	}
	const top = versionOf(catalog, ceiling!);
	if (claudeModelId(catalog, requested) === claudeModelId(catalog, ceiling) && claudeModelId(catalog, ceiling) || (top === undefined && ceiling!.toLowerCase() === limit)) {
		return true;
	}
	const version = versionOf(catalog, requested!);
	return version !== undefined && top !== undefined && version <= top;
}
