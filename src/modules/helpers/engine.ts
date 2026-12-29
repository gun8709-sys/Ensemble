// 일을 나눠 맡을 도우미 세션을 띄우고 결과를 합친다.

import * as fs from 'fs';
import { join } from 'path';
import { createHash, randomUUID } from 'crypto';
import { allowedHelperChoice, claudeModelFamily, helperRequestKey, IHelperTask, MAX_ACTIVE_HELPERS, MAX_HELPERS_PER_REQUEST, parseHelperRequest, remainingPercent } from '../../core/sessionHub/common/sessionDispatch.js';
import { cleanupHelperHistory, isSessionId, removeMergedHelper } from '../../core/sessionHub/node/helperHistory.js';
import { SessionEntry, SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { helperDigest } from '../../core/sessionHub/common/helperDigest.js';
import { appendFileDurable } from '../../core/sessionHub/node/durableFiles.js';
import { claudeEffortChoices, claudeFamilyOf, claudeListedFamilies, claudeModelEfforts, claudeModelId } from '../../core/sessionHub/node/claudeModels.js';
import { codexEffortChoices, EFFORT_ORDER, codexModelChoices, defaultCodexModel } from '../../core/sessionHub/node/codexModels.js';
import { RESOURCE_LIMIT } from '../../core/sessionHub/common/resourceUsage.js';
import { agentRoom, IResourceSample, RESOURCE_CEILING, resourceLine } from '../../core/sessionHub/common/resourceBudget.js';
import { measureSystemResources } from '../../core/sessionHub/node/systemResources.js';
import { mentionedTaskKeys } from '../../core/sessionHub/common/taskFlow.js';
import { namedReview, reviewFor } from '../../core/sessionHub/common/taskReview.js';
import { IStoredSession, IQueuedHelperTask, IStartedHelper, IRuntime, CLAUDE_PERMISSIONS, CODEX_EFFORTS, CODEX_PERMISSIONS, CLAUDE_MODELS_WAIT_MS, KIND_LABELS, REPORT_BODY_CHARS, oneLine } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type HelpersService = IHubServices['helpers'];

export class HelpersModule extends HubModule implements HelpersService {
	private helperPump: ReturnType<typeof setInterval> | undefined;
	private lastResources: { readonly at: number; readonly sample: IResourceSample } | undefined;
	private pumpingHelpers = false;
	private disposed = false;
	/** 도우미를 띄우는 중인 요청 수. 자원을 재고 모델 목록을 읽는 동안은 아직 도우미도 줄도 없다. */
	private granting = 0;

	private cleanupCandidates = new Set<string>();

	override start(): void { setTimeout(() => this.scheduleHelperPump(), 0); }
	override dispose(): void {
		this.disposed = true;
		clearInterval(this.helperPump);
		this.helperPump = undefined;
	}
	override tick(): void { this.retryHelperResults(); }
	override settled(): void { this.retryHelperResults(); }

	override busy(): string | undefined {
		const working = [...this.hub.runtimes.values()].filter(runtime => runtime.record.helperOf).length;
		const waiting = this.queuedHelperCount();
		if (this.granting && !working && !waiting) { return '도우미를 띄우는 중이라 끌 수 없습니다. 도우미의 일이 끝난 뒤 다시 끄세요.'; }
		return working || waiting ? `일하거나 결과를 넘기는 도우미가 있어 끌 수 없습니다 (도우미 ${working}개, 줄 선 일 ${waiting}개). 끝난 뒤 다시 끄세요.` : undefined;
	}

	override instructions(runtime: IRuntime): string[] {
		return this.hub.busServer ? [
			'', '일이 크거나 사용자가 서두르라고 하면(예: "더 빨리") 나눌 수 있는 일을 session-chat 의 request_helpers 도구로 도우미 세션에 맡기세요.',
			'도우미는 같은 작업 폴더에서 일하므로 서로 같은 파일을 고치지 않게 나누고, 맡긴 일과 끝낼 조건을 분명히 적습니다.',
			'도우미의 결과는 끝나는 대로 이 대화에 "[도우미 결과]" 메시지로 옵니다. 모든 결과를 받으면 합쳐서 마지막에 한 번만 보고하세요. 도우미의 결과 화면도 골라 함께 붙입니다.',
			...this.helperRules(runtime),
		] : [];
	}

	async helperHistoryCleanup(remove: boolean): Promise<{ count: number; removed: number }> {
		await this.hub.ready;
		// 확인창을 띄운 뒤 새로 끝난 도우미는 다음 정리 때까지 남겨 둔다.
		const allowed = this.cleanupCandidates;
		this.cleanupCandidates = new Set();
		return cleanupHelperHistory(this.hub.options.historyDir, id => this.hub.runtimes.has(id)
			|| (remove === true && !allowed.has(id)), remove, this.cleanupCandidates);
	}

	/** 그 모델이 받는 생각 깊이. 모르면 undefined, 빈 목록은 받지 않는 모델. */
	private modelEfforts(kind: SessionKind, model: string | undefined): readonly string[] | undefined {
		if (kind === SessionKind.Claude) {
			const catalog = this.hub.claudeModels.value;
			// 세션이 알려 준 실제 모델에는 [1m] 같은 꼬리표가 붙을 수 있다.
			return claudeModelEfforts(catalog)?.[claudeModelId(catalog, model) ?? claudeModelId(catalog, model?.replace(/\[[^\]]*\]$/, '')) ?? ''];
		}
		const efforts = this.hub.codexModels.value?.models.find(item => item.id === model)?.efforts;
		return efforts?.length ? efforts : undefined;
	}

	/** 그 AI 가 받는 생각 깊이 (높은 것부터). */
	private effortOrder(kind: SessionKind): string[] {
		const catalog = kind === SessionKind.Codex ? this.hub.codexModels.value : undefined;
		const ids = (kind === SessionKind.Codex ? (catalog ? codexEffortChoices(catalog) : CODEX_EFFORTS) : claudeEffortChoices(this.hub.claudeModels.value)).map(choice => choice.id);
		// 모르는 새 깊이는 가장 높다고 보아, 낮은 세션의 도우미가 쓰지 않게 한다.
		const rank = (id: string) => EFFORT_ORDER.includes(id) ? EFFORT_ORDER.indexOf(id) : EFFORT_ORDER.length;
		return ids.sort((a, b) => rank(b) - rank(a));
	}

	/** 세션이 실제로 쓰는 모델·생각 깊이 (고르지 않았으면 알려진 기본값). 모르면 undefined. */
	private effectiveChoice(runtime: IRuntime): { model?: string; effort?: string } {
		const record = { ...runtime.record, ...this.hub.agentChoice(runtime.record) };
		if (record.kind === SessionKind.Codex) {
			const catalog = this.hub.codexModels.value;
			if (!catalog) {
				return { model: record.model, effort: record.effort };
			}
			const model = catalog.models.find(item => item.id === record.model)
				?? catalog.models.find(item => item.id === catalog.configuredModel) ?? defaultCodexModel(catalog);
			return { model: model?.id ?? record.model, effort: record.effort ?? catalog.configuredEffort ?? model?.defaultEffort };
		}
		const known = this.hub.claudeModels.value;
		return { model: claudeFamilyOf(known, record.model) ?? claudeFamilyOf(known, record.liveModel), effort: record.effort };
	}

	/**
	 * 도우미의 모델·생각 깊이. 맡긴 세션이 고른 값이 맡긴 세션과 같거나 낮으면 쓰고, 높거나 모르는 값이면 맡긴 세션과 같게 둔다(notes 에 남김).
	 * 맡긴 세션의 모델을 모르면 가장 낮은 모델만, Claude 생각 깊이를 모르면(기본값) medium 까지만 낮춰 쓸 수 있다.
	 */
	private helperChoice(requester: IRuntime, task: IHelperTask, notes: string[]): { model?: string; effort?: string } {
		const record = requester.record;
		const mine = this.effectiveChoice(requester);
		const models = this.hub.modelOrder(record.kind);
		const model = record.kind === SessionKind.Codex
			? allowedHelperChoice(models.find(id => id.toLowerCase() === task.model?.toLowerCase()), mine.model, models, models.at(-1))
			: this.hub.allowedClaudeModel(task.model, this.claudeCeiling(record) ?? models.at(-1));
		const order = this.effortOrder(record.kind);
		const effort = allowedHelperChoice(task.effort, mine.effort, order, record.kind === SessionKind.Codex ? undefined : 'medium');
		if (task.model && !model) {
			notes.push(`"${task.title}" 의 모델 ${task.model} 은(는) 이 세션(${mine.model ?? '기본 모델'})보다 높거나 모르는 모델이라 이 세션과 같게 둡니다.`);
		}
		if (task.effort && !effort) {
			notes.push(`"${task.title}" 의 생각 깊이 ${task.effort} 은(는) 이 세션(${mine.effort ?? '기본'})보다 높거나 모르는 값이라 이 세션과 같게 둡니다.`);
		}
		const depth = effort ?? record.effort;
		// 도우미가 실제로 쓸 모델로 본다. 고르지 않은 도우미는 같은 폴더에서 떠 맡긴 세션과 같은 기본 모델을 쓴다.
		const levels = this.modelEfforts(record.kind, model ?? record.model
			?? (record.kind === SessionKind.Claude ? this.claudeCeiling(record) ?? this.hub.claudeFallback().id : mine.model));
		if (!depth || !levels || levels.includes(depth)) {
			return { model: model ?? record.model, effort: depth };
		}
		// 고른 모델이 그 깊이를 받지 않으면, 받는 것 가운데 그보다 낮은 가장 높은 깊이로 맞춘다.
		const lower = order.slice(order.indexOf(depth) + 1).find(level => order.includes(depth) && levels.includes(level));
		if (lower || !levels.length) {
			notes.push(`"${task.title}" 의 모델은 생각 깊이 ${depth} 을(를) 받지 않아 ${lower ? `${lower} (으)로 낮춥니다` : '깊이 없이 맡깁니다'}.`);
			return { model: model ?? record.model, effort: lower };
		}
		// 더 높은 깊이만 받는 모델이면 상한을 넘으므로 그 모델을 쓰지 않는다.
		notes.push(`"${task.title}" 의 모델은 생각 깊이 ${depth} 이하를 받지 않아 이 세션과 같게 둡니다.`);
		return { model: record.model, effort: record.effort };
	}

	/** Claude 도우미 모델의 상한. 고르지 않은 세션은 CLI 가 알려 준 실제 모델로 본다. */
	private claudeCeiling(record: IStoredSession): string | undefined {
		return this.hub.agentChoice(record).model ?? record.liveModel;
	}

	/** 대기열에서도 실행 직전에 설치·로그인·잔량과 자동 배정 설정을 다시 본다. */
	private helperKind(parent: SessionKind, task: IHelperTask, notes: string[]): SessionKind | undefined {
		const usage = this.hub.use('usage-routing');
		const preference = usage?.usagePreference() ?? { avoid: [] };
		const replacing = (candidate: SessionKind) => this.hub.use('cli-update')?.isReplacing(candidate) ?? false;
		const eligible = this.hub.providers.getAll().filter(provider =>
			provider.installed && provider.loggedIn !== false && !usage?.usageRouting.excluded.includes(provider.kind));
		const available = eligible.filter(provider =>
			!replacing(provider.kind) && remainingPercent(provider.limits?.windows) !== 0);
		// 보호 기준 아래인 AI는 다른 선택지가 없을 때만 쓴다. 단순 잔량 차이보다 명시한 AI가 우선이다.
		const preferred = available.filter(provider => !preference.avoid.includes(provider.kind));
		const pool = preferred.length ? preferred : available;
		const other = parent === SessionKind.Claude ? SessionKind.Codex : SessionKind.Claude;
		for (const candidate of [task.kind, preference.prefer, parent, other]) {
			const match = pool.find(provider => provider.kind === candidate);
			if (match) {
				if (task.kind && task.kind !== match.kind) {
					notes.push(`"${task.title}"은 설정 또는 사용 가능 여부에 따라 ${match.label}에 맡깁니다.`);
				}
				return match.kind;
			}
		}
		// CLI 교체 또는 해제 시각을 아는 한도만 자동으로 다시 시도한다.
		if (eligible.some(provider => replacing(provider.kind)
			|| remainingPercent(provider.limits?.windows?.filter(window => !window.resetsAt)) !== 0)) {
			return undefined;
		}
		throw new Error('배정 가능한 AI가 없습니다. 자동 배정 설정과 설치·로그인·남은 사용량을 확인하세요.');
	}

	/**
	 * 다른 AI 도우미의 설정. 그 AI 의 새 세션 기본값을 쓰고, 일마다 고른 값은 기본값보다 낮출 때만 받는다.
	 * 저장한 기본값이 없는 항목만 맡긴 세션에서 환산한다.
	 */
	private crossHelperChoice(requester: IRuntime, kind: SessionKind, task: IHelperTask, notes: string[]) {
		const saved = this.hub.sessionDefaults[kind];
		const mine = this.effectiveChoice(requester);
		const source = this.hub.modelOrder(requester.record.kind);
		const catalog = this.hub.codexModels.value;
		const target = kind === SessionKind.Codex && catalog
			? codexModelChoices(catalog).filter(choice => !choice.disabled).map(choice => choice.id)
			// 등급을 모르는 새 계열과 지금 CLI 에 없는 계열은 다른 AI 의 도우미에게 알아서 맡기지 않는다.
			: kind === SessionKind.Claude ? claudeListedFamilies(this.hub.claudeModels.value) : this.hub.modelOrder(kind);
		// 서로 다른 계정 목록의 상대 순위로 상한을 환산한다. 모르는 모델은 가장 낮은 등급으로 본다.
		const index = mine.model ? source.indexOf(mine.model) : -1;
		const rank = index < 0 || source.length < 2 ? 1 : index / (source.length - 1);
		// 저장한 Claude 모델이 목록에서 사라졌으면 같은 계열을 쓴다. 환산값이 저장값보다 높아지지 않게 한다.
		const preset = kind === SessionKind.Claude
			? claudeModelId(this.hub.claudeModels.value, saved?.model) ?? claudeModelId(this.hub.claudeModels.value, claudeModelFamily(saved?.model))
			: target.find(id => id === saved?.model);
		const ceiling = preset ?? target[Math.ceil(rank * (target.length - 1))];
		const wanted = kind === SessionKind.Claude ? claudeModelId(this.hub.claudeModels.value, task.model)
			: target.find(id => id.toLowerCase() === task.model?.toLowerCase());
		const model = kind === SessionKind.Claude
			? this.hub.allowedClaudeModel(task.model, ceiling) ?? claudeModelId(this.hub.claudeModels.value, ceiling) ?? ceiling
			: allowedHelperChoice(wanted, ceiling, target) ?? ceiling;
		const supported = kind === SessionKind.Codex ? this.hub.codexModels.value?.models.find(item => item.id === model)?.efforts
			: claudeModelEfforts(this.hub.claudeModels.value)?.[model];
		const levels = supported?.length ? supported : this.effortOrder(kind);
		const order = [...EFFORT_ORDER].reverse();
		// 모델이 받는 깊이가 하나도 남지 않는 저장값은 무시한다.
		const usable = (level: string | undefined) => !!level && levels.some(item => allowedHelperChoice(item, level, order));
		const cap = usable(saved?.effort) ? saved!.effort! : mine.effort && order.includes(mine.effort) ? mine.effort : 'medium';
		const requested = allowedHelperChoice(task.effort, cap, order) ?? cap;
		// Claude 의 빈 목록은 모름이 아니라 깊이를 받지 않는 모델이다. 깊이 없이 맡긴다.
		const noEffort = kind === SessionKind.Claude && supported?.length === 0;
		const effort = noEffort ? undefined : order.find(level => levels.includes(level) && allowedHelperChoice(level, requested, order));
		if (!effort && !noEffort) { throw new Error('새 세션 기본값이나 부모 세션의 생각 깊이 이하로 실행할 수 있는 모델 설정이 없습니다.'); }
		if ((task.model && (!wanted || model !== wanted)) || (task.effort && effort !== task.effort)) {
			notes.push(`"${task.title}"의 요청 설정을 ${KIND_LABELS[kind]} 지원 범위와 새 세션 기본값(없으면 부모 세션) 상한에 맞췄습니다.`);
		}
		const mode = requester.record.permissionMode;
		const converted = kind === SessionKind.Claude
			? mode === 'read-only' ? 'plan' : mode === 'full-access' ? 'bypassPermissions' : 'manual'
			: mode === 'plan' || mode === 'manual' ? 'read-only' : mode === 'bypassPermissions' ? 'full-access' : 'ask';
		const permissions = kind === SessionKind.Claude ? CLAUDE_PERMISSIONS : CODEX_PERMISSIONS;
		const preferred = permissions.find(choice => choice.id === saved?.permissionMode)?.id;
		// 설정 화면은 모델만 바꿔도 실행 전 확인을 함께 저장한다. 전체 권한 세션의 도우미가 그 값 때문에 승인 대기로 멈추지 않게 한다.
		// Claude '자동' 은 같은 등급인 '자동 검토' 까지만 받고, 나머지 제한된 세션은 환산값을 지켜 권한을 넓히지 않는다.
		const accepts = mode === 'full-access' || mode === 'bypassPermissions' ? preferred !== 'manual' && preferred !== 'ask'
			: mode === 'auto-review' || (mode === 'auto' && preferred === 'auto-review');
		const permissionMode = accepts && preferred ? preferred : converted;
		return { model, effort, permissionMode };
	}

	/** 도우미 권한은 같게, 모델·생각 깊이는 이 세션 이하로 제한한다. */
	private helperRules(runtime: IRuntime): string[] {
		const mine = this.effectiveChoice(runtime);
		// Claude 는 지금 CLI 목록에 있는 계열만 알린다.
		const models = this.hub.modelOrder(runtime.record.kind)
			.filter(id => runtime.record.kind !== SessionKind.Claude || claudeModelId(this.hub.claudeModels.value, id)).slice(0, 8);
		const efforts = this.effortOrder(runtime.record.kind);
		return [
			`도우미 수는 정해져 있지 않습니다. 서로 기다리지 않고 따로 끝낼 수 있는 조각으로, 전체가 가장 빨리 끝나는 수만큼 나눠 요청하세요 (한 번에 ${MAX_HELPERS_PER_REQUEST}개까지). 너무 잘게 나누면 맡기고 합치는 품이 더 듭니다.`,
			`앙상블은 떠 있는 모든 에이전트가 함께 지금 PC 에서 쓸 수 있는 CPU·메모리(다른 프로그램이 쓰고 남은 것)의 ${Math.round(RESOURCE_CEILING * 100)}% 까지 쓰도록, 지금 잰 자원 상태로 그 안에서 바로 띄우고 나머지는 자원이 나는 대로 차례로 띄웁니다.`,
			'도우미는 배정마다 같은 폴더에서 빈 대화로 시작합니다. 다른 AI의 도우미는 그 AI의 새 세션 기본값(모델·생각 깊이·권한)을 쓰고, 저장한 기본값이 없는 항목은 이 세션 설정에서 환산합니다. 이 세션의 권한이 제한돼 있으면(읽기 전용·계획·실행 전 확인·편집만 허용 등) 도우미 권한도 제한합니다. 결과와 기록을 본 세션에 넘기면 늘 깨어 있음 설정과 관계없이 닫힙니다.',
			'일마다 kind로 claude 또는 codex를 지정할 수 있습니다. 자동 배정에서 제외되거나 사용할 수 없는 AI는 피합니다. 생략하면 사용량 설정을 따르고 우선순위가 같으면 이 세션의 AI를 씁니다.',
			`같은 AI에서는 일마다 model·effort 로 도우미의 모델·생각 깊이를 일에 맞게 고를 수 있습니다 (생략하면 이 세션과 같음). 이 세션(${mine.model ?? '기본 모델'} · 생각 ${mine.effort ?? '기본'})보다 높게 고르면 이 세션과 같게 맞춥니다.`,
			models.length ? `이 AI의 모델은 높은 것부터 ${models.join(', ')}, 생각 깊이는 높은 것부터 ${efforts.join(', ')} 입니다.` : `생각 깊이는 높은 것부터 ${efforts.join(', ')} 입니다.`,
		];
	}

	/**
	 * 에이전트가 요청한 일마다 전용 도우미를 만들고,
	 * 요청한 쪽 MCP 서버가 기다리는 응답을 버스의 세션 정보(helperGrant)에 남긴다.
	 */
	async grantHelpers(requester: IRuntime, input: unknown): Promise<void> {
		this.granting++;
		try {
			await this.grant(requester, input);
		} finally {
			this.granting--;
		}
	}

	private async grant(requester: IRuntime, input: unknown): Promise<void> {
		const request = parseHelperRequest(input);
		if (!request) {
			return;
		}
		const record = requester.record;
		// 도우미 수는 PC 자원이 정한다. 이 상한은 잘못된 요청이 끝없이 늘지 않게 막는 안전장치다.
		const active = [...this.hub.runtimes.values()].filter(runtime => runtime.record.helperOf === record.id && !runtime.record.helperDone).length
			+ (record.helperQueue?.length ?? 0);
		const room = Math.max(0, MAX_ACTIVE_HELPERS - active);
		const tasks = this.withReviews(record, request.tasks.slice(0, room), request.reason);
		const failures: string[] = [];
		if (tasks.length < request.tasks.length) {
			failures.push(`도우미는 한 세션에 ${MAX_ACTIVE_HELPERS}개까지(일하는 것과 기다리는 것을 합쳐)라 ${request.tasks.length - tasks.length}개는 맡지 않았습니다.`);
		}
		if (tasks.length) {
			await this.hub.recordTask(requester, request.reason ?? tasks.map(task => task.title).join(', '), () => []);
		}
		await this.hub.journal.ensureLoaded();
		// 전용 도우미 하나마다 새 프로세스 한 자리씩 쓴다.
		const sample = tasks.length ? await this.measureResources() : undefined;
		let budget = sample ? this.helperBudget(sample) : 0;
		const resources = this.hub.use('resources');
		// 리소스 제한이 더 적게 띄우게 했으면 CPU·메모리만 적은 줄로는 까닭이 맞지 않는다.
		const throttled = sample && (resources?.helperRoom() ?? Infinity) < agentRoom(sample) ? resources!.reason() : undefined;
		const started: IStartedHelper[] = [];
		const queued: (typeof tasks)[number][] = [];
		let waitingForProvider = false;
		for (const task of tasks) {
			if (budget < 1 || queued.length) {
				queued.push(task);
				continue;
			}
			budget--;
			try {
				const helper = await this.startHelper(requester, task, failures);
				if (helper) {
					started.push(helper);
				} else {
					waitingForProvider = true;
					queued.push(task);
				}
			} catch (error) {
				failures.push(`${task.title}: ${(error as Error).message}`);
			}
		}
		if (queued.length) {
			const at = Date.now();
			record.helperQueue = [...(record.helperQueue ?? []), ...queued.map(task => ({ ...task, at, issueKey: record.issueKey }))];
			this.scheduleHelperPump();
		}
		// 요청한 세션의 MCP 서버가 이 응답을 기다린다.
		const helpers = started.map(helper => ({ id: helper.runtime.record.id, name: helper.runtime.record.name, title: helper.title, detail: helper.detail }));
		const usage = throttled ?? (sample ? resourceLine(sample) : undefined);
		const bus = this.hub.use('bus');
		if (bus?.connected) {
			// 기존 서버용 key는 유지하고 새 서버는 요청 내용과 응답 ID를 함께 확인한다.
			const fingerprint = createHash('sha256').update(JSON.stringify(request.tasks.map(t =>
				[t.title, t.kind, t.instruction, t.model, t.effort]))).digest('hex');
			const grant = { key: helperRequestKey(request.tasks), id: randomUUID(), fingerprint, waitingForProvider, at: Date.now(), helpers, queued: queued.map(task => task.title), usage, note: failures.join(' ') || undefined };
			// 연속 요청의 응답이 덮이지 않도록 MCP 대기 시간 동안 함께 게시한다.
			requester.helperReplies = [...(requester.helperReplies ?? []).filter(item => item.at >= grant.at - 60000), grant].slice(-64);
			bus.request('update', { sessionId: record.id, meta: { helperGrant: grant, helperReplies: requester.helperReplies } }).catch(error => this.hub.options.log(`도우미 응답 실패: ${error}`));
		}
		if (started.length) {
			await this.hub.notice(requester, 'info', `도우미 세션 ${started.length}개를 받았습니다: ${started.map(helper => `${helper.runtime.record.name} (${helper.detail})`).join(', ')}`);
		}
		if (queued.length) {
			await this.hub.notice(requester, 'info', waitingForProvider
				? `사용량이 회복되거나 CLI 업데이트가 끝나면 도우미 ${queued.length}개를 다시 배정합니다.`
				: throttled ? `PC 리소스가 한도(${RESOURCE_LIMIT}%)에 가까워(${throttled}) 도우미 ${queued.length}개는 줄 세웠습니다. 앞선 일이 끝나거나 리소스가 내려가면 차례로 띄워 맡깁니다: ${queued.map(task => task.title).join(', ')}`
				: `지금 PC 자원(${usage})으로는 앙상블의 에이전트들이 쓸 수 있는 자원의 ${Math.round(RESOURCE_CEILING * 100)}% 를 넘게 되어 ${queued.length}개는 줄 세웠습니다. 자원이 나는 대로 차례로 도우미를 띄워 맡깁니다: ${queued.map(task => task.title).join(', ')}`);
		}
		if (started.length || queued.length) {
			const parts = [
				started.length ? `도우미 ${started.length}개 발급: ${started.map(helper => helper.runtime.record.name).join(', ')}` : undefined,
				queued.length ? `${queued.length}개는 ${waitingForProvider ? '사용량 회복 또는 CLI 업데이트를 기다림' : '자원을 기다림'}: ${queued.map(task => task.title).join(', ')}` : undefined,
			].filter(Boolean).join(' · ');
			this.hub.addReport({
				kind: 'system', sessionId: record.id, sessionName: record.name,
				text: `${parts}${request.reason ? ` · ${request.reason}` : ''}`,
				targets: started.map(helper => helper.runtime.record.name),
			});
		}
		if (failures.length) {
			const short = started.length + queued.length < request.tasks.length;
			await this.hub.notice(requester, 'warning', short ? `도우미를 다 만들지 못했습니다. ${failures.join(' ')}` : `도우미 설정을 맞췄습니다. ${failures.join(' ')}`);
		}
		for (const helper of started) {
			await this.deliverHelper(requester, helper);
		}
		this.hub.changed();
	}

	/** 리뷰어가 맡기는 일을 그 리뷰를 요청한 일감에 붙인다 (규칙: common/taskReview). 자원을 기다리는 사이 다른 요청이 와도 바뀌지 않는다. */
	private withReviews(record: IStoredSession, tasks: readonly IHelperTask[], reason = ''): readonly (IHelperTask & Pick<IQueuedHelperTask, 'forTask' | 'reviewId'>)[] {
		if (!record.reviewer || !record.reviews) { return tasks; }
		const texts = tasks.map(task => `${task.title}\n${task.instruction}`);
		const all = [reason, ...texts].join('\n');
		const open = new Set(record.reviews.filter(item => !item.closed).flatMap(item => [item.issueKey, item.from]));
		// 열린 요청에 없는 일감이나 세션을 적은 글은 그 일(일감 없는 세션의 리뷰, 사용자가 직접 시킨 일)이다. 다른 일감의 카드에 붙이지 않는다.
		const elsewhere = (text: string) => mentionedTaskKeys(text).some(key => !open.has(key) && this.hub.journal.statusOf(key) !== undefined)
			|| [...this.hub.runtimes.keys()].some(id => id !== record.id && !open.has(id) && text.includes(id));
		const chosen = texts.map(text => {
			for (const part of [text, all]) {
				const named = namedReview(record.reviews!, part);
				if (named || elsewhere(part)) { return named; }
			}
			return reviewFor(record.reviews!);
		});
		record.reviews = record.reviews.map(item => {
			const added = chosen.filter(review => review?.id === item.id).length;
			// 닫힌 요청에 도우미를 맡겼으면 다시 보는 것이다.
			return added ? { ...item, helpers: (item.closed ? 0 : item.helpers) + added, closed: undefined } : item;
		});
		return tasks.map((task, index) => ({ ...task, forTask: chosen[index]?.issueKey, reviewId: chosen[index]?.id }));
	}

	/** 전용 세션을 만들고 첫 지시는 deliverHelper에서 보낸다. */
	private async startHelper(requester: IRuntime, task: IHelperTask & Pick<IQueuedHelperTask, 'issueKey' | 'forTask' | 'reviewId'>, notes: string[]): Promise<IStartedHelper | undefined> {
		const record = requester.record;
		const kind = this.helperKind(record.kind, task, notes);
		if (!kind) { return undefined; }
		await Promise.all([
			kind !== record.kind ? this.hub.codexModels.ensure() : undefined,
			kind === SessionKind.Claude || record.kind === SessionKind.Claude ? this.hub.claudeModels.ensure(false, CLAUDE_MODELS_WAIT_MS) : undefined,
		]);
		const choice = kind === record.kind
			? { ...this.helperChoice(requester, task, notes), permissionMode: record.permissionMode }
			: this.crossHelperChoice(requester, kind, task, notes);
		// 자원을 기다리는 사이 떠난 일감의 도우미면 그 일감의 것으로 띄운다.
		const home = this.hub.leftOpen(requester, task.issueKey) ? task.issueKey : undefined;
		const helper = await this.hub.createOwned(
			{ kind, cwd: record.cwd, ...choice, issueKey: home ?? record.issueKey },
			{ rememberFolder: false, origin: 'helper', helperOf: record.id, helperTask: task.title },
		);
		helper.record.forTask = record.reviewer ? task.forTask : this.hub.workingFor(record);
		helper.record.reviewId = task.reviewId;
		helper.helperStartedAt = Date.now();
		this.hub.setAlias(helper, task.title);
		if (record.issueKey) {
			void this.hub.recordTask(requester, task.title, issueKey => [{
				...this.hub.taskEventBase(requester, home ?? issueKey), kind: 'fork', summary: task.title, toSessionId: helper.record.id,
				evidence: oneLine(task.instruction, 200), actor: 'agent',
			}]);
		}
		return {
			runtime: helper,
			title: task.title,
			detail: ['새 세션', KIND_LABELS[kind], choice.model ?? '기본 모델', `생각 ${choice.effort ?? '기본'}`].join(' · '),
			text: [
				`[도우미 작업] "${record.name}" 세션이 일을 나눠 맡겼습니다.`,
				`맡은 일: ${task.title}`,
				'',
				task.instruction,
				'',
				`끝나면 결과를 마지막 메시지에 정리하세요. 앙상블이 그 글을 "${record.name}" 세션에 전합니다.`,
			].join('\n'),
		};
	}

	private async deliverHelper(requester: IRuntime, helper: IStartedHelper): Promise<void> {
		const runtime = helper.runtime;
		await this.hub.addEntry(runtime, { id: this.hub.newEntryId(), ts: Date.now(), type: 'user', text: helper.text, from: { id: requester.record.id, name: requester.record.name } });
		this.hub.newInstruction(runtime, oneLine(`${runtime.record.helperTask}`, 160));
		try {
			await this.hub.deliver(runtime, helper.text, [], { helperParent: requester });
		} catch (error) {
			await this.hub.onTurnEnd(runtime, false, 0, (error as Error).message);
		}
	}

	/** 원본 이력과 첨부는 그대로 두고 부모 대화에 복사한다. 일감 사건은 작성자를 유지하고 합침으로 연결한다. */
	private retryHelperResults(): void {
		for (const runtime of this.hub.runtimes.values()) {
			if (runtime.state === 'busy' || runtime.record.openTurn || runtime.record.limitStop || runtime.joiningHelper) { continue; }
			if (runtime.record.helperResult) {
				void this.completeHelper(runtime, runtime.record.helperResult).catch(error => this.hub.options.log(String(error)));
				continue;
			}
			// 떠난 일감의 답도 다시 본다. 막던 일이 차례 없이 사라지면(멈춘 일감을 지움) 넘길 때를 알려 주는 것이 없다. 아직 막혀 있으면 그대로 남는다.
			const next = this.hub.upNext(runtime);
			if (next?.helperId || this.hub.leftOpen(runtime, next?.homeKey) || (this.hub.inReview(runtime) && runtime.queued.some(item => item.helperId))) {
				void this.hub.deliverNextQueued(runtime).catch(error => this.hub.options.log(String(error)));
			}
		}
	}

	async completeHelper(runtime: IRuntime, result: string): Promise<void> {
		const record = runtime.record;
		const parent = record.helperOf && this.hub.runtimes.get(record.helperOf);
		if (!parent || runtime.joiningHelper || this.hub.runtimes.get(record.id) !== runtime) {
			return;
		}
		if (runtime.state === 'busy' || runtime.queued.length || runtime.pendingPermissions.size || runtime.pendingQuestions.size || record.answered?.length || this.hub.helpersWorking(record.id)) { return; }
		runtime.joiningHelper = true;
		record.keepAwake = false;
		record.helperResult = result;
		try {
			this.hub.saveNow(true);
			await Promise.all([runtime.taskQueue, parent.taskQueue, this.hub.loadEntries(parent)]);
			const history = await this.hub.loadEntries(runtime);
			this.hub.appender.flush(this.hub.historyPath(record.id));
			await this.hub.journal.ensureLoaded();
			this.hub.journal.syncFromDisk();
			const tasks = await this.hub.journal.getTasks(new Map());
			const keys = new Set(tasks.filter(task => task.sessionIds.includes(record.id)).map(task => task.issueKey));
			if (record.issueKey) {
				keys.add(record.issueKey);
			}
			for (const key of keys) {
				if ((await this.hub.journal.getEvents(key)).some(event => event.kind === 'join' && event.fromSessionId === record.id && event.sessionId === parent.record.id)) { continue; }
				await this.hub.journal.append({
					...this.hub.taskEventBase(parent, key), kind: 'join', summary: oneLine(result, 160),
					fromSessionId: record.id, actor: 'agent',
				});
			}
			if (this.hub.runtimes.get(parent.record.id) !== parent || this.hub.runtimes.get(record.id) !== runtime) {
				return;
			}
			const from = { id: record.id, name: record.name };
			// 도우미는 곧 지워진다. 마지막 글에 빠졌을 수 있는 고친 파일·돌린 시험·올린 변경도 함께 넘긴다.
			const digest = helperDigest(record.id, history, (await Promise.all([...keys].map(key => this.hub.journal.getEvents(key)))).flat());
			const cut = result.length - REPORT_BODY_CHARS;
			const text = [`[도우미 결과] "${record.name}" (ID ${record.id})`, `맡은 일: ${record.helperTask ?? record.name}`, '', result.slice(0, REPORT_BODY_CHARS),
				...(cut > 0 ? ['', `(결과가 길어 뒤 ${cut.toLocaleString('ko-KR')}자를 줄임. 전문은 이 대화의 기록 파일에 있음: ${this.hub.historyPath(parent.record.id)})`] : []), ...(digest ? ['', digest] : [])].join('\n');
			// 같은 시각에 여러 도우미가 끝나도 한 도우미의 기록이 도중에 섞이지 않게 한 번에 붙인다.
			const ids = new Set(parent.entries!.map(entry => entry.id));
			const prefix = 'helper:' + record.id + ':';
			const merged: SessionEntry[] = [
				{ id: prefix + 'begin', ts: Date.now(), type: 'notice', level: 'info', text: `[도우미 대화] ${record.name} (${record.id})` },
				...history.map(entry => ({ ...entry, id: prefix + 'entry:' + entry.id })),
				{ id: prefix + 'end', ts: Date.now(), type: 'user', text, from },
			];
			const missing = merged.filter(entry => !ids.has(entry.id));
			const path = this.hub.historyPath(parent.record.id);
			this.hub.appender.flush(path);
			appendFileDurable(path, missing.map(entry => JSON.stringify({ op: 'add', entry }) + '\n').join(''));
			for (const entry of missing) {
				void this.hub.addStreamEntry(parent, entry, false);
			}
			this.hub.reports = this.hub.reports.map(report => report.sessionId === record.id
				? { ...report, sessionId: parent.record.id, sessionName: parent.record.name } : report);
			this.hub.saveReportsNow(true);
			parent.record.awaitingPeerAt = undefined;
			if (!parent.queued.some(item => item.helperId === record.id)) {
				parent.queued.push({ helperId: record.id, homeKey: record.issueKey, text, attachments: [] });
			}
			try { this.hub.saveNow(true); } catch (error) {
				parent.queued.splice(parent.queued.findIndex(item => item.helperId === record.id), 1);
				throw error;
			}
			record.helperDone = true;
			await this.hub.deleteSession(record.id, false);
			this.hub.changed(true, true); // 지운 것을 먼저 저장한다. 원본을 지운 뒤 저장 전에 꺼지면 다시 켤 때 빈 도우미가 살아난다.
			await this.clearHelperRemains(record.id, parent.record.id, merged);
			if (this.hub.upNext(parent)?.helperId || this.hub.inReview(parent)) { await this.hub.deliverNextQueued(parent); }
		} catch (error) {
			await this.hub.notice(parent, 'error', `도우미 "${record.name}"의 기록을 합치지 못했습니다. 원본을 보존합니다. ${error}`);
		} finally {
			runtime.joiningHelper = false;
		}
		if (this.queuedHelperCount()) {
			void this.pumpHelperQueue().catch(error => this.hub.options.log(`기다리던 도우미 시작 실패: ${error}`));
		}
	}

	/**
	 * 결과를 넘긴 도우미가 남긴 것을 지운다: 맡긴 세션의 대화에 합친 것과 똑같은지 확인한 대화 원본, 임시 폴더, 합친 기록에서 쓰지 않는 첨부.
	 * 하나라도 다르면 대화 원본과 그 첨부는 남긴다 (설정의 도우미 대화 정리에서 다시 본다).
	 */
	private async clearHelperRemains(id: string, parentId: string, merged: readonly SessionEntry[]): Promise<void> {
		if (!isSessionId(id)) {
			return;
		}
		this.hub.appender.flush(this.hub.historyPath(parentId));
		const removed = await removeMergedHelper(this.hub.options.historyDir, parentId, id);
		if (!removed) {
			this.hub.options.log(`도우미 대화 원본을 남겼습니다 (합친 기록과 다르거나 지우지 못함): ${id}`);
		}
		const attachments = join(this.hub.options.dataDir, 'attachments', id);
		// 자료 폴더를 옮기기 전에 받은 첨부는 옛 경로로 적혀 있다. 폴더 경로가 아니라 세션 ID 로 찾는다.
		const used = !removed || new RegExp(`attachments[\\\\/]+${id}`, 'i').test(JSON.stringify(merged));
		for (const path of [join(this.hub.options.dataDir, 'scratch', id), ...(used ? [] : [attachments])]) {
			await fs.promises.rm(path, { recursive: true, force: true }).catch(error => this.hub.options.log(`도우미 임시 자료 지우기 실패: ${error}`));
		}
	}

	/** 지금 자원 상태. 떠 있는 모든 에이전트(어느 세션이든)의 프로세스를 함께 잰다. 직접 잴 때는 잇따라 불러도 3초 안의 것을 다시 쓴다. */
	private async measureResources(): Promise<IResourceSample> {
		if (!this.hub.options.resources && this.lastResources && Date.now() - this.lastResources.at < 3000) {
			return this.lastResources.sample;
		}
		const pids = [...this.hub.runtimes.values()].map(runtime => runtime.process?.alive ? runtime.process.pid : undefined).filter((pid): pid is number => typeof pid === 'number');
		const sample = await (this.hub.options.resources ? this.hub.options.resources(pids) : measureSystemResources(pids));
		this.lastResources = { at: Date.now(), sample };
		return sample;
	}

	/**
	 * 지금 더 띄울 수 있는 도우미 수. 에이전트들이 PC 자원을 RESOURCE_CEILING 까지 쓰는 만큼이다.
	 * 막 띄운 도우미(1분 반 안)는 아직 자원을 덜 쓰므로 그만큼 뺀다.
	 */
	private helperBudget(sample: IResourceSample, queuedAt?: number): number {
		const now = Date.now();
		const warming = [...this.hub.runtimes.values()].filter(runtime => runtime.helperStartedAt && now - runtime.helperStartedAt < 90_000).length;
		return Math.max(0, Math.min(agentRoom(sample) - warming, this.hub.use('resources')?.helperRoom(queuedAt) ?? Infinity));
	}

	private queuedHelperCount(): number {
		return [...this.hub.runtimes.values()].reduce((sum, runtime) => sum + (runtime.record.helperQueue?.length ?? 0), 0);
	}

	private scheduleHelperPump(): void {
		const every = this.hub.options.helperQueueCheckMs ?? 15_000;
		if (this.disposed || this.helperPump || !every || !this.queuedHelperCount()) {
			return;
		}
		this.helperPump = setInterval(() => {
			this.pumpHelperQueue().catch(error => this.hub.options.log(`기다리던 도우미 시작 실패: ${error}`));
		}, every);
		this.helperPump.unref?.();
	}

	/** 자원이 났으면 줄 선 도우미 일을 먼저 줄 선 것부터 맡긴다. 맡긴 수를 돌려준다. */
	async pumpHelperQueue(): Promise<number> {
		await this.hub.ready;
		if (this.pumpingHelpers) {
			return 0;
		}
		this.pumpingHelpers = true;
		let count = 0;
		try {
			const waiting = [...this.hub.runtimes.values()].filter(runtime => runtime.record.helperQueue?.length)
				.sort((a, b) => a.record.helperQueue![0].at - b.record.helperQueue![0].at);
			if (!waiting.length) {
				return 0;
			}
			const sample = await this.measureResources();
			let budget = this.helperBudget(sample, waiting[0].record.helperQueue![0].at);
			await this.hub.journal.ensureLoaded();
			for (const requester of waiting) {
				const queue = requester.record.helperQueue ?? [];
				while (queue.length && this.hub.runtimes.get(requester.record.id) === requester) {
					if (budget < 1) {
						break;
					}
					const task = queue[0]!;
					budget--;
					const notes: string[] = [];
					try {
						const helper = await this.startHelper(requester, task, notes);
						if (!helper) {
							budget++;
							break;
						}
						queue.shift();
						count++;
						helper.runtime.helperQueuedAt = task.at;
						await this.hub.notice(requester, 'info', `기다리던 도우미를 띄웠습니다: ${helper.runtime.record.name} (${helper.detail})${notes.length ? ` ${notes.join(' ')}` : ''}`);
						await this.deliverHelper(requester, helper);
					} catch (error) {
						if (queue[0] === task) {
							queue.shift();
						}
						await this.hub.notice(requester, 'warning', `기다리던 도우미 "${task.title}" 을(를) 띄우지 못했습니다: ${(error as Error).message}`);
						await this.hub.receiveFromSession(requester, { id: requester.record.id, name: requester.record.name }, `[도우미 결과] ${task.title}\n끝내지 못했습니다: ${(error as Error).message}`, { keepWork: true, raw: true });
					}
				}
				if (!queue.length) {
					requester.record.helperQueue = undefined;
				}
			}
			if (count) {
				this.hub.changed(true);
			}
		} finally {
			this.pumpingHelpers = false;
			if (!this.queuedHelperCount() && this.helperPump) {
				clearInterval(this.helperPump);
				this.helperPump = undefined;
			}
		}
		return count;
	}
}
