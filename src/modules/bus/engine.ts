// 세션 버스에 붙어 같은 PC 의 다른 세션과 메시지를 주고받는다.

import { IBusSession, ISessionHubBusStatus } from '../../core/sessionHub/common/sessionHub.js';
import { parseWorkStatus } from '../../core/sessionHub/common/sessionWork.js';
import { IBusMessage, IBusSessionInfo, SessionHubBusClient } from '../../core/sessionHub/node/sessionHubBusClient.js';
import { IRuntime } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type BusService = IHubServices['bus'];

export class BusModule extends HubModule implements BusService {
	private bus: SessionHubBusClient | undefined;
	private busError: string | undefined;
	externalSessions: IBusSession[] = [];
	/** 끈 뒤에 늦게 붙은 연결을 버린다. */
	private disposed = false;
	private busRetry: ReturnType<typeof setInterval> | undefined;

	override start(): void {
		if (this.hub.options.autoAttachBus) {
			void this.attachBus(false);
			this.busRetry = setInterval(() => {
				if (!this.bus?.connected) {
					void this.attachBus(false);
				}
			}, 15000);
		}
	}

	/** 다른 앱도 쓰는 버스라 끄지 않고, 이 앙상블의 세션만 거두고 나온다. */
	override async stop(): Promise<void> {
		if (this.bus?.connected) {
			const leaving = [...this.hub.runtimes.keys()].map(sessionId => this.request('unregister', { sessionId }).catch(() => undefined));
			await Promise.race([Promise.all(leaving), new Promise(done => setTimeout(done, 3000))]);
		}
	}

	override dispose(): void {
		this.disposed = true;
		if (this.busRetry) {
			clearInterval(this.busRetry);
		}
		this.bus?.dispose();
	}

	override snapshot() { return { bus: this.busStatus() }; }
	override sessionChanged(runtime: IRuntime): void { this.syncBusSession(runtime); }
	override sessionDeleted(runtime: IRuntime): void {
		if (this.bus?.connected) {
			this.bus.request('unregister', { sessionId: runtime.record.id, forget: true }).catch(() => { /* 무시 */ });
		}
	}

	override instructions(): string[] {
		return this.hub.busServer ? [
			'', '같은 PC의 다른 세션과 이야기하려면 session-chat MCP 도구(session_find, session_send, session_inbox)를 쓰세요.',
			'', '사용자는 앙상블 관리창에서 모든 세션이 지금 무슨 일을 하는지 한눈에 봅니다.',
			'작업을 시작할 때와 단계가 바뀔 때 session-chat 의 work_status 도구로 지금 하는 일을 한 줄로 알리세요.',
			'도구 이름이 아니라 작업 내용을 씁니다 (예: "결제 화면 오류 원인 찾는 중"). 단계가 여럿이면 steps 로 단계와 상태를 함께 보냅니다.',
			'새 일을 시작하며 처음 알릴 때는 alias 에 일감 이름을 4~20자 명사구로 함께 주세요 (예: "결제 화면 오류 수정"). 일감과 이 세션의 이름이 되어 일감이 완료될 때까지 바뀌지 않으니, 지금 단계가 아니라 맡은 일 전체를 나타내게 지으세요.',
			'같은 일에 이어지는 지시(고쳐 달라, 덧붙여 달라 등)에서는 alias 를 빼세요. 사용자가 검토 중인 일감을 완료로 옮긴 뒤 새 일을 시작합니다.',
			'짧은 질문에 바로 답할 때는 부르지 않아도 됩니다.',
		] : [];
	}

	get connected(): boolean { return !!this.bus?.connected; }

	async request<T>(type: string, params: Record<string, unknown>): Promise<T> {
		if (!this.bus?.connected) {
			throw new Error('세션 버스에 연결되어 있지 않습니다.');
		}
		return this.bus.request<T>(type, params);
	}

	private busStatus(): ISessionHubBusStatus {
		return { running: !!this.bus?.connected, stateDir: this.hub.options.busStateDir, error: this.busError, externalSessions: this.externalSessions };
	}

	// ---- 세션 버스 ----

	private busState(runtime: IRuntime): string {
		const state = this.hub.sessionState(runtime);
		return state === 'busy' ? 'busy' : state === 'awake' ? 'awake' : 'idle';
	}

	private syncBusSession(runtime: IRuntime): void {
		if (!this.bus?.connected) {
			return;
		}
		const record = runtime.record;
		if (record.hidden) {
			this.bus.request('unregister', { sessionId: record.id }).catch(() => { /* 무시 */ });
			return;
		}
		// noticesInPrompt: 앙상블 세션은 깨어날 때 session-chat MCP 의 시작 안내문으로 버스 공지를 받는다 (등록만으로 메시지를 받아 깨어나지 않게)
		this.bus.request('register', { role: 'owner', sessionId: record.id, name: record.name, kind: record.kind, cwd: record.cwd, state: this.busState(runtime), noticesInPrompt: true })
			.catch(error => this.hub.options.log(`버스 등록 실패: ${error}`));
	}

	private async attachBus(autoStart: boolean): Promise<void> {
		await this.hub.ready.catch(() => { /* load 안에서 호출될 때는 이미 준비되어 있다 */ });
		if (this.disposed || this.bus?.connected) {
			return;
		}
		this.bus?.dispose();
		const bus = new SessionHubBusClient(this.hub.options.busStateDir);
		try {
			await bus.connect(autoStart && this.hub.busServer ? { nodePath: this.hub.busServer.nodePath, script: this.hub.busServer.daemon, asElectronNode: this.hub.busServer.asElectronNode } : undefined);
			if (this.disposed) {
				bus.dispose();
				return;
			}
			bus.onMessage(message => this.onBusMessage(message));
			bus.onSessions(sessions => this.onBusSessions(sessions));
			bus.onClose(() => {
				if (this.bus === bus) {
					this.externalSessions = [];
					this.hub.changed(false);
				}
			});
			this.bus = bus;
			this.busError = undefined;
			const { sessions } = await bus.request<{ sessions: IBusSessionInfo[] }>('subscribe', { watch: true });
			for (const runtime of this.hub.runtimes.values()) {
				this.syncBusSession(runtime);
			}
			this.hub.modules.each(module => module.busAttached());
			this.onBusSessions(sessions);
		} catch (error) {
			bus.dispose();
			if (autoStart) {
				this.busError = !this.hub.busServer
					? 'session-chat-mcp 폴더를 찾지 못했습니다. 앙상블 소스 폴더와 같은 위치에 두세요.'
					: (error as Error).message;
			}
		}
		this.hub.changed(false);
	}

	private onBusSessions(sessions: IBusSessionInfo[]): void {
		this.externalSessions = sessions.filter(session => !this.hub.runtimes.has(session.id) && session.online)
			.map(session => {
				const reported = session.meta?.['work'] as { at?: unknown } | undefined;
				const status = parseWorkStatus(reported);
				const work = status ? { ...status, at: typeof reported?.at === 'number' ? reported.at : Date.now() } : undefined;
				return { id: session.id, name: session.name, kind: session.kind, cwd: session.cwd, state: session.state, online: session.online, owned: session.owned, work };
			});
		this.hub.changed(false);
	}

	private onBusMessage(message: IBusMessage): void {
		const runtime = this.hub.runtimes.get(message.to);
		if (!runtime) {
			return;
		}
		// 공지는 대상 세션을 깨우되 진행 중인 일과 개별 답장 대기는 유지한다.
		const notice = typeof message.meta?.['notice'] === 'string';
		if (notice || message.meta?.['broadcast'] === true) {
			const from = notice ? { id: message.from.id, name: '세션 버스 공지' } : message.from;
			const text = notice
				? `[세션 버스 공지 — 답장하지 않아도 됩니다] 사용자가 정한 규칙입니다. 앞으로 따르고, 하던 일이 있으면 그대로 이어서 하세요.\n\n${message.text}`
				: `[전체 공지 — ${from.name}] 답장하지 않아도 됩니다. 하던 일이 있으면 그대로 이어서 하세요.\n\n${message.text}`;
			const noticeKey = notice && typeof message.meta?.['version'] === 'string'
				? message.meta['notice'] + '/' + message.meta['version'] : undefined;
			this.hub.receiveFromSession(runtime, from, text, { keepWork: true, raw: true, journal: false, keepAwaiting: true, noticeKey })
				.catch(error => this.hub.options.log(`버스 공지 처리 실패: ${error}`));
			return;
		}
		// 다른 세션이 버스로 보낸 메시지: 쉬고 있어도 같은 대화에서 깨어나 이어 간다.
		this.hub.receiveFromSession(runtime, { id: message.from.id, name: message.from.name }, message.text)
			.catch(error => this.hub.options.log(`버스 메시지 처리 실패: ${error}`));
	}

	async startBus(): Promise<ISessionHubBusStatus> {
		await this.hub.ready;
		await this.attachBus(true);
		return this.busStatus();
	}

	async stopBus(): Promise<ISessionHubBusStatus> {
		await this.hub.ready;
		if (this.bus?.connected) {
			await this.bus.request('shutdown').catch(() => { /* 무시 */ });
			this.bus.close();
		}
		this.externalSessions = [];
		this.hub.changed(false);
		return this.busStatus();
	}
}
