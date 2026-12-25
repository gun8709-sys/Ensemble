// 관리창의 지시를 새 세션에 맡긴다. 일감 키나 이름으로 콕 집은 세션이 있으면 그 세션에 맡긴다.

import * as fs from 'fs';
import { basename } from 'path';
import { aliasFromText, IDispatchPlan, requestedSettings, withoutSettingRequests, planDispatch, withoutKindRequest, IFolderSettings, normalizeFolderSettings, sameFolder, topicFolder } from '../../core/sessionHub/common/sessionDispatch.js';
import { carryClaudeConversation } from '../../core/sessionHub/node/agentFolders.js';
import { IDispatchResult, IDispatchSettings, ISessionAttachment, SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { IRuntime, IStoredState, unreadSettingsNote, describeSettings, excerpt } from '../../core/sessionHub/node/hubShared.js';
import { addressedTaskKey } from '../../core/sessionHub/common/taskFlow.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class DispatchModule extends HubModule {
	private folderSettings: IFolderSettings = { rules: [] };

	override restore({ folderSettings }: Partial<IStoredState>): void { this.folderSettings = normalizeFolderSettings(folderSettings); }
	override store(): Partial<IStoredState> { return { folderSettings: this.folderSettings }; }
	override snapshot() { return { folderSettings: this.folderSettings }; }

	async setFolderSettings(value: IFolderSettings): Promise<IFolderSettings> {
		await this.hub.ready;
		const next = normalizeFolderSettings(value);
		// 새로 적거나 바꾼 폴더만 본다. 예전에 둔 폴더가 지워졌다고 다른 규칙을 고치지 못하면 안 된다 (없는 폴더 규칙은 맡길 때 건너뛴다).
		const before = [this.folderSettings.defaultFolder, ...this.folderSettings.rules.map(rule => rule.folder)];
		for (const folder of [next.defaultFolder, ...next.rules.map(rule => rule.folder)]) {
			if (folder && !before.some(old => sameFolder(old, folder)) && !(await fs.promises.stat(folder).catch(() => undefined))?.isDirectory()) {
				throw new Error(`작업 폴더를 찾지 못했습니다: ${folder}`);
			}
		}
		this.folderSettings = next;
		this.hub.changed(true, true);
		return this.folderSettings;
	}

	/** 지시에 나온 주제의 작업 폴더 (설정의 주제별 폴더). 폴더가 없어졌으면 없음. */
	private async topicFolderFor(text: string): Promise<{ readonly folder: string; readonly word: string } | undefined> {
		const match = topicFolder(text, this.folderSettings.rules);
		const exists = match ? (await fs.promises.stat(match.rule.folder).catch(() => undefined))?.isDirectory() : false;
		return match && exists ? { folder: match.rule.folder, word: match.word } : undefined;
	}

	/**
	 * 세션의 작업 폴더를 옮긴다 (관리창에서 다른 주제의 일을 받을 때). 쉬는 세션만: 떠 있는 프로세스는 끄고 다음 차례에 새 폴더로 띄운다.
	 * Claude 대화는 새 폴더 쪽에 복사해 이어 가고, 못 하면 새 대화로 시작한다 (leaves: 다른 대화로 할 일이라 지금 대화는 복사하지 않는다).
	 * 돌려주는 것은 알림에 붙일 한 줄.
	 */
	private async moveSessionFolder(runtime: IRuntime, folder: string, word: string, leaves: boolean): Promise<string> {
		const record = runtime.record;
		const from = record.cwd;
		let fresh = false;
		if (!leaves && record.kind === SessionKind.Claude && record.providerSessionId && !await carryClaudeConversation(record.providerSessionId, folder)) {
			record.providerSessionId = undefined;
			fresh = true;
		}
		record.cwd = folder;
		record.mainFolder = undefined;
		runtime.pendingFolders.clear(); runtime.folderVotes = [];
		if (runtime.process) {
			this.hub.replaceProcess(runtime);
		}
		this.hub.sessionChanged(runtime);
		this.hub.changed(true, true);
		await this.hub.notice(runtime, 'info', `작업 폴더를 옮겼습니다: ${from} → ${folder} (주제 "${word}")${fresh ? '. 이전 대화를 이어 가지 못해 새 대화로 시작합니다.' : ''}`);
		return `작업 폴더를 ${basename(folder)} 로 옮김 (주제 "${word}")${fresh ? ', 새 대화로 시작' : ''}`;
	}

	/**
	 * 주제 폴더로 옮겨도 되는 세션인지. 하던 일·답 기다림이 있거나, 지시 글에서 콕 집었으면(일감 한가운데서 다른 저장소로 가면 안 된다) 옮기지 않는다.
	 * 화면에서 직접 고른 세션만, 끝나지 않은 일감에 묶여 있지 않을 때 옮긴다.
	 */
	private canMoveFolder(runtime: IRuntime, chosen: boolean): boolean {
		if (!chosen || runtime.state === 'busy' || runtime.pendingPermissions.size || runtime.pendingQuestions.size) {
			return false;
		}
		const key = runtime.record.issueKey;
		const status = key ? this.hub.journal.statusOf(key) : undefined;
		return status !== 'todo' && status !== 'doing' && status !== 'review';
	}

	/** 알아서 만드는 새 세션의 작업 폴더: 설정의 기본 폴더, 없으면 가장 최근에 고른 폴더. 둘 다 없으면 세션 전용 폴더. */
	private async defaultFolder(): Promise<string | undefined> {
		const preset = this.folderSettings.defaultFolder;
		if (preset && (await fs.promises.stat(preset).catch(() => undefined))?.isDirectory()) {
			return preset;
		}
		for (const folder of this.hub.recentFolders) {
			const stat = await fs.promises.stat(folder).catch(() => undefined);
			if (stat?.isDirectory()) {
				return folder;
			}
		}
		return undefined;
	}

	async planDispatch(text: string): Promise<IDispatchPlan> {
		await this.hub.ready;
		const topic = await this.topicFolderFor(text);
		const plan = planDispatch(text.trim(), this.hub.dispatchCandidates(), this.hub.use('usage-routing')?.usagePreference() ?? { avoid: [] }, this.hub.sessionDefaults.kind);
		// 지시 글에 적은 설정을 미리 보인다 (받을 세션의 AI 가 받는 값만).
		const kind = plan.sessionId ? this.hub.runtimes.get(plan.sessionId)?.record.kind : plan.kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
		const options = kind ? await this.hub.getProviderOptions(kind) : undefined;
		const settings = options ? describeSettings(options, requestedSettings(text, options)) : '';
		const unread = options && kind ? unreadSettingsNote(text, options, kind) : undefined;
		const reason = [plan.reason, settings, unread].filter(Boolean).join(' · ');
		if (plan.route === 'new') {
			const folder = topic?.folder ?? await this.defaultFolder();
			await this.hub.journal.ensureLoaded();
			const key = this.hub.mentionedTask(undefined, text);
			if (key && this.hub.reviewing(key)) {
				return { ...plan, reason: `${key} 일감은 검토 중이라 맡길 수 없음 (피드백으로 보내거나 완료 뒤에)` };
			}
			return { ...plan, reason: `${key ? `${key} 대화를 이을 세션이 없어 빈 대화로 ` : ''}${reason} · 폴더 ${folder ? basename(folder) : '세션 전용 폴더'}${topic ? ` (주제 "${topic.word}")` : ''}` };
		}
		const target = plan.sessionId ? this.hub.runtimes.get(plan.sessionId) : undefined;
		if (topic && target && !sameFolder(target.record.cwd, topic.folder)) {
			return { ...plan, reason: `${reason} · 하던 일이 있어 폴더는 그대로` };
		}
		return { ...plan, reason };
	}

	async dispatch(text: string, sessionId?: string, settings?: IDispatchSettings, attachments: readonly ISessionAttachment[] = []): Promise<IDispatchResult> {
		await this.hub.ready;
		const body = text.trim();
		if (!body) {
			// 누구에게 맡길지·새 세션 이름을 지시 글로 정하므로, 첨부만으로는 맡기지 않는다.
			throw new Error(attachments.length ? '첨부와 함께 할 일을 적으세요.' : '보낼 지시가 비어 있습니다.');
		}
		let plan: IDispatchPlan;
		let runtime: IRuntime;
		let created = false;
		/** 지시 글에 적은 설정으로 만들거나 바꾼 것. 맡긴 뒤 알림에 보여, 잘못 읽었으면 바로 알아채게 한다. */
		let settingsNote: string | undefined;
		/** 지시에 나온 주제의 작업 폴더 (설정의 주제별 폴더). */
		const topic = await this.topicFolderFor(body);
		let folderNote: string | undefined;
		/** 일감 카드에 보낸 지시는 글머리에 [AI-1] 이 붙는다. 그때는 그 일감만 따라가고, 글 가운데에 적힌 일감은 참고로 본다. */
		const addressed = sessionId && /^\s*\[[^\]]+\]/.test(body) ? addressedTaskKey(body) : undefined;
		if (sessionId) {
			runtime = this.hub.runtime(sessionId);
			await runtime.taskQueue;
			this.hub.assertAvailable(runtime.record.issueKey);
			const refusal = this.hub.reviewerRefusal(runtime);
			if (refusal) {
				throw new Error(refusal);
			}
			plan = { route: 'continue', sessionId, sessionName: runtime.record.name, reason: '직접 고른 세션' };
		} else {
			plan = planDispatch(body, this.hub.dispatchCandidates(), this.hub.use('usage-routing')?.usagePreference() ?? { avoid: [] }, this.hub.sessionDefaults.kind);
			if (plan.sessionId && this.hub.runtimes.has(plan.sessionId)) {
				runtime = this.hub.runtime(plan.sessionId);
			} else {
				// 검토 중인 일감을 적었으면 세션을 만들기 전에 거절한다. 만든 뒤에 거절하면 빈 세션이 남는다.
				await this.hub.journal.ensureLoaded();
				this.hub.assertAvailable(this.hub.mentionedTask(undefined, body));
				// 지시에서 말한 AI 로 만든다 (코덱스로 → Codex). 고른 설정은 그 AI 가 받는 값만 쓴다.
				const kind = plan.kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
				// 지시 글에 적은 모델·생각 깊이·권한이 관리창에서 고른 설정보다 앞선다.
				const kindOptions = await this.hub.getProviderOptions(kind);
				const written = requestedSettings(body, kindOptions);
				const requested = { ...settings, ...written };
				const fitted = this.hub.supportedSettings(kindOptions, requested);
				settingsNote = describeSettings(kindOptions, written) || undefined;
				if (topic) {
					folderNote = `작업 폴더 ${basename(topic.folder)} (주제 "${topic.word}")`;
				}
				runtime = await this.hub.createOwned({
					kind, cwd: topic?.folder ?? await this.defaultFolder(),
					model: requested.model === '' ? '' : fitted.model,
					effort: requested.effort === '' ? '' : fitted.effort, permissionMode: fitted.permissionMode,
				}, { rememberFolder: false, origin: 'dispatch' });
				plan = { ...plan, route: 'new' };
				created = true;
			}
			// 새로 맡은 일에 맞춰 임시 이름을 짓는다. 일감이 생기면 일감 이름으로 바뀐다.
			// 설정을 먼저 지운다: "클로드로 높음으로" 처럼 맡길 AI 뒤에서만 설정으로 읽는 말은 "클로드로" 가 있어야 찾는다.
			if (plan.route !== 'continue') {
				this.hub.setAlias(runtime, aliasFromText(withoutKindRequest(withoutSettingRequests(body))) || aliasFromText(body));
			}
		}
		const adopt = !addressed || this.hub.mentionedTask(runtime, body) === addressed;
		await this.hub.journal.ensureLoaded();
		/** 일감 키로 고른 세션은 그 일감을 이어서 한다. 글에 적힌 다른 일감은 참고다. */
		const adoptKey = plan.issueKey && this.hub.journal.statusOf(plan.issueKey) !== undefined ? plan.issueKey : undefined;
		if (!created) {
			// 이미 있던 세션에 맡겨도 지시 글에 적은 설정은 그 세션에 적용한다 (하던 일 중이면 되는 것은 바로, 나머지는 차례가 끝난 뒤).
			settingsNote = await this.applyRequestedSettings(runtime, body);
			// 직접 고른 세션은 주제 폴더로 옮긴다. 하던 일이 있는 세션은 그대로 두고 알리기만 한다.
			if (topic && !sameFolder(runtime.record.cwd, topic.folder)) {
				const leaves = !!this.hub.turnTarget(runtime, body, { origin: 'dispatch', adopt, adoptKey }).conversation;
				folderNote = this.canMoveFolder(runtime, !!sessionId)
					? await this.moveSessionFolder(runtime, topic.folder, topic.word, leaves)
					: `하던 일이 있어 작업 폴더는 그대로 (주제 "${topic.word}" 폴더: ${basename(topic.folder)})`;
			}
		}
		// 설정처럼 적었는데 읽지 못한 말이 있으면 알린다 (모델·생각 깊이가 바뀌지 않은 것을 바로 알게).
		const unreadNote = unreadSettingsNote(body, await this.hub.getProviderOptions(runtime.record.kind), runtime.record.kind);
		settingsNote = [settingsNote, folderNote, unreadNote].filter(Boolean).join(' · ') || undefined;
		// 일감 키를 말했으면 그 일감을 따르고, 끝난 일감에 묶인 세션은 새 일감으로 한다.
		await this.hub.submit(runtime, body, attachments, { broadcast: true, adopt, adoptKey });
		const result: IDispatchResult = { ...plan, sessionId: runtime.record.id, sessionName: runtime.record.name, settingsNote };
		this.hub.addReport({ kind: 'instruction', text: excerpt(body), targets: [runtime.record.name], route: sessionId ? 'chosen' : plan.route, reason: settingsNote ? `${plan.reason} · ${settingsNote}` : plan.reason });
		return result;
	}

	/** 지시 글에 적은 모델·생각 깊이·권한 가운데 그 세션과 다른 것을 세션에 적용한다. */
	private async applyRequestedSettings(runtime: IRuntime, text: string): Promise<string | undefined> {
		const record = runtime.record;
		const options = await this.hub.getProviderOptions(record.kind);
		const wanted = requestedSettings(text, options);
		const change: { model?: string; effort?: string; permissionMode?: string } = {};
		if (wanted.model && wanted.model !== record.model) {
			change.model = wanted.model;
		}
		if (wanted.effort && wanted.effort !== record.effort) {
			change.effort = wanted.effort;
		}
		if (wanted.permissionMode && wanted.permissionMode !== record.permissionMode) {
			change.permissionMode = wanted.permissionMode;
		}
		if (!Object.keys(change).length) {
			return undefined;
		}
		await this.hub.updateSession(record.id, change);
		return `${describeSettings(options, change)}(으)로 바꿈`;
	}
}
