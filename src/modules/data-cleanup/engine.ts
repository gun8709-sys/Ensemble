// 테스트 데이터·부산물을 정리할 담당 세션을 만든다.

import { dirname, join } from 'path';
import { planDispatch } from '../../core/sessionHub/common/sessionDispatch.js';
import { SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { CLEANUP_NAME, cleanupInstruction, writeCleanupInventory } from '../../core/sessionHub/node/testDataCleanup.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class DataCleanupModule extends HubModule {
	private startingCleanup: Promise<{ sessionId: string; sessionName: string; existing: boolean }> | undefined;

	/** 테스트 데이터·부산물 정리 담당을 만든다. 거듭 눌러도 하나만 만든다. */
	startCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }> {
		const starting = this.startingCleanup;
		if (starting) {
			return starting.then(result => ({ ...result, existing: true }));
		}
		const started = this.createCleanup().finally(() => { this.startingCleanup = undefined; });
		this.startingCleanup = started;
		return started;
	}

	private async createCleanup(): Promise<{ sessionId: string; sessionName: string; existing: boolean }> {
		await this.hub.ready;
		await this.hub.journal.ensureLoaded();
		this.hub.journal.syncFromDisk();
		const current = [...this.hub.runtimes.values()].find(runtime => this.hub.cleaning(runtime.record) && !runtime.record.hidden
			&& (runtime.state === 'busy' || runtime.pendingQuestions.size > 0 || this.hub.activeTask(runtime)));
		if (current) {
			return { sessionId: current.record.id, sessionName: current.record.name, existing: true };
		}
		const tasks = await this.hub.getTasks();
		const events = (await Promise.all(tasks.map(task => this.hub.journal.getEvents(task.issueKey)))).flat();
		const inventory = await writeCleanupInventory({
			dataDir: this.hub.options.dataDir, historyDir: this.hub.options.historyDir, taskDir: this.hub.options.taskDir,
			testDirs: [join(dirname(this.hub.options.dataDir), 'tests'), join(dirname(this.hub.options.dataDir), 'reviews')],
			sessions: [...this.hub.runtimes.values()].map(({ record, state }) => ({
				id: record.id, name: record.name, issueKey: record.issueKey, busy: state === 'busy',
				folders: [record.cwd, record.mainFolder].filter((folder): folder is string => !!folder),
			})),
			otherFolders: (this.hub.use('bus')?.externalSessions ?? []).flatMap(session => session.cwd ? [{ name: session.name, folder: session.cwd }] : []),
			workFolders: events.map(event => event.worktree).filter((folder): folder is string => !!folder),
			linkedFiles: this.hub.reports.flatMap(report => report.files?.map(file => file.path) ?? []),
		});
		// 어떤 AI 가 맡을지는 관리창에서 맡기는 새 일과 같은 기준으로 정한다.
		const kind = planDispatch(CLEANUP_NAME, [], this.hub.use('usage-routing')?.usagePreference() ?? { avoid: [] }, undefined, this.hub.sessionDefaults.kind).kind === 'codex' ? SessionKind.Codex : SessionKind.Claude;
		const runtime = await this.hub.createOwned({ kind, cwd: dirname(inventory) }, { rememberFolder: false, origin: 'dispatch' });
		try {
			await this.hub.recordTask(runtime, CLEANUP_NAME, () => [], true, CLEANUP_NAME);
			runtime.record.cleanupKey = runtime.record.issueKey;
			await this.hub.submit(runtime, cleanupInstruction(inventory), [], { broadcast: true });
		} catch (error) {
			// 지시를 받지 못한 담당을 남기면 다시 눌러도 그 세션만 돌아온다.
			const key = runtime.record.issueKey;
			await this.hub.deleteSession(runtime.record.id, true);
			if (key) { await this.hub.journal.setDeleted(key, true); }
			throw error;
		}
		return { sessionId: runtime.record.id, sessionName: runtime.record.name, existing: false };
	}
}
