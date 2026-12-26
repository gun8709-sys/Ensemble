// 기능 모듈을 붙이고 떼는 곳. 어떤 모듈이 있는지는 src/modules 의 목록이 정하고, 켜고 끈 설정은 owned.json 의 modules 에 남는다.

import { IModuleManifest, IModuleState, moduleOffMessage, withDependents, withRequired } from '../common/modules.js';
import { ISessionHubSnapshot } from '../common/sessionHub.js';
import { runEach } from '../common/signal.js';
import { HubModule, IHubServices } from './hubModule.js';
import { IRuntime, IStoredState } from './hubShared.js';
import type { SessionHubCore } from './sessionHubService.js';

export interface IModuleDefinition {
	readonly manifest: IModuleManifest;
	create(hub: SessionHubCore): HubModule;
}

/** 본체가 저장하는 항목. 나머지는 모듈의 것으로 보고, 모듈이 꺼져 있어도 그대로 지킨다. groups 는 없앤 세션 그룹의 옛 자료라 다시 저장하지 않는다. */
const CORE_FIELDS = new Set(['version', 'groups', 'sessions', 'recentFolders', 'sessionDefaults', 'modules']);

export class ModuleHost {

	private readonly definitions: readonly IModuleDefinition[];
	private readonly active = new Map<string, HubModule>();
	private readonly errors = new Map<string, string>();
	/** 저장된 설정을 읽어 들인 모듈. 읽지 못한 모듈의 기본값으로 저장된 설정을 덮지 않는다. */
	private readonly restored = new Set<string>();
	/** 사용자가 켜거나 끈 것만. 나머지는 manifest 의 기본값을 따른다. */
	private chosen: Record<string, boolean> = {};
	private saved: Partial<IStoredState> = {};
	private started = false;
	private disposed = false;
	private switching: Promise<unknown> = Promise.resolve();

	constructor(definitions: readonly IModuleDefinition[], private readonly hub: SessionHubCore, private readonly log: (message: string) => void) {
		const manifests = definitions.map(item => item.manifest);
		const twice = manifests.find((item, index) => manifests.findIndex(other => other.id === item.id) !== index);
		if (twice) {
			throw new Error(`기능 모듈 이름이 겹칩니다: ${twice.id}`);
		}
		// 필요한 모듈이 먼저 오게 늘어놓는다. 없는 모듈이나 서로 필요한 모듈은 여기서 드러난다.
		const order = [...new Set(manifests.flatMap(item => withRequired(manifests, item.id)))];
		this.definitions = order.map(id => definitions.find(item => item.manifest.id === id)!);
		for (const id of order) {
			this.create(id);
		}
	}

	get manifests(): readonly IModuleManifest[] {
		return this.definitions.map(item => item.manifest);
	}

	private wanted({ id, defaultOff }: IModuleManifest): boolean {
		return this.chosen[id] ?? !defaultOff;
	}

	private create(id: string): void {
		const { manifest, create } = this.definitions.find(item => item.manifest.id === id)!;
		if ((manifest.requires ?? []).every(need => this.active.has(need))) {
			this.attempt(id, () => this.active.set(id, create(this.hub)));
		}
	}

	/** 모듈 하나가 잘못돼도 앙상블은 돈다. 그 모듈과 그것이 필요한 모듈만 뗀다. */
	private attempt(id: string, work: () => void): void {
		try {
			work();
		} catch (error) {
			this.log(`기능 모듈 ${id} 을(를) 시작하지 못했습니다: ${error instanceof Error ? error.stack ?? error.message : error}`);
			this.errors.set(id, error instanceof Error ? error.message : String(error));
			for (const other of withDependents(this.manifests, id)) {
				this.drop(other);
			}
		}
	}

	private drop(id: string): void {
		const module = this.active.get(id);
		if (module) {
			if (this.restored.delete(id)) {
				this.keep(module);
			}
			this.active.delete(id);
			runEach([() => module.dispose()], error => this.log(`기능 모듈 ${id} 정리 실패: ${error}`));
		}
	}

	private keep(module: HubModule): void {
		runEach([() => { this.saved = { ...this.saved, ...module.store() }; }], error => this.log(`기능 모듈 설정 저장 실패: ${error}`));
	}

	// ---- 저장과 시작 ----

	/** 저장된 설정을 읽고 꺼 둔 모듈을 뗀다. */
	restore(stored: IStoredState | undefined): void {
		this.saved = Object.fromEntries(Object.entries(stored ?? {}).filter(([key]) => !CORE_FIELDS.has(key)));
		this.chosen = Object.fromEntries(Object.entries(stored?.modules ?? {}).filter(([, on]) => typeof on === 'boolean'));
		for (const { manifest } of this.definitions) {
			if (!this.wanted(manifest) || (manifest.requires ?? []).some(need => !this.active.has(need))) {
				const module = this.active.get(manifest.id);
				this.active.delete(manifest.id);
				module?.dispose();
			}
		}
		for (const [id, module] of [...this.active]) {
			if (this.active.has(id)) {
				this.attempt(id, () => { module.restore(this.saved); this.restored.add(id); });
			}
		}
	}

	start(): void {
		this.started = true;
		for (const [id, module] of [...this.active]) {
			if (this.active.has(id)) {
				this.attempt(id, () => module.start());
			}
		}
	}

	/** 세션 자료를 읽지 못했다. 자료가 없어도 도는 기능(휴대폰 연결·업데이트)만 켜서, 고친 버전을 받고 다시 시작할 수 있게 한다. */
	startWithoutData(): void {
		for (const { manifest: { id, scope } } of this.started ? [] : this.definitions) {
			const module = scope && this.active.get(id);
			if (module) {
				this.attempt(id, () => module.start());
			}
		}
	}

	store(): Partial<IStoredState> {
		for (const [id, module] of this.active) {
			if (this.restored.has(id)) {
				this.keep(module);
			}
		}
		return { ...this.saved, modules: Object.keys(this.chosen).length ? this.chosen : undefined };
	}

	dispose(): void {
		this.disposed = true;
		runEach([...this.active.values()].reverse().map(module => () => module.dispose()), error => this.log(`기능 모듈 정리 실패: ${error}`));
	}

	// ---- 쓰기 ----

	/** 켜져 있으면 그 모듈. */
	use<K extends keyof IHubServices>(id: K): IHubServices[K] | undefined {
		return this.active.get(id) as unknown as IHubServices[K] | undefined;
	}

	/** 켜진 모듈마다 부른다. 하나가 실패해도 나머지는 부른다. */
	each(work: (module: HubModule) => void): void {
		runEach([...this.active.values()].map(module => () => work(module)), error => this.log(`기능 모듈 오류: ${error instanceof Error ? error.stack ?? error.message : error}`));
	}

	snapshot(): Partial<ISessionHubSnapshot> {
		const parts: Partial<ISessionHubSnapshot>[] = [];
		this.each(module => parts.push(module.snapshot()));
		return Object.assign({ modules: this.states() }, ...parts);
	}

	toolInstructions(runtime: IRuntime): string | undefined {
		const lines: string[] = [];
		this.each(module => lines.push(...module.toolInstructions(runtime)));
		return lines.join('\n') || undefined;
	}

	instructions(runtime: IRuntime): string[] {
		const lines: string[] = [];
		this.each(module => lines.push(...module.instructions(runtime)));
		return lines;
	}

	agentFolders(): string[] {
		const folders: string[] = [];
		this.each(module => folders.push(...module.agentFolders()));
		return folders;
	}

	states(): IModuleState[] {
		return this.definitions.map(({ manifest: { id } }) => ({ id, on: this.active.has(id), error: this.errors.get(id) }));
	}

	/** 모듈이 맡은 메서드. 맡은 모듈이 없으면 undefined, 꺼져 있으면 까닭을 알리며 거절하는 함수. */
	method(scope: string, name: string): ((...args: unknown[]) => unknown) | undefined {
		const manifest = this.manifests.find(item => (item.scope ?? 'hub') === scope && item.methods?.includes(name));
		if (!manifest) {
			return undefined;
		}
		const api = this.active.get(manifest.id)?.api as Record<string, (...args: unknown[]) => unknown> | undefined;
		if (!api) {
			return () => Promise.reject(new Error(moduleOffMessage(manifest)));
		}
		return (...args) => api[name](...args);
	}

	// ---- 켜고 끄기 ----

	/**
	 * 모듈을 켜거나 끈다. 켤 때 먼저 켜야 하는 모듈이나 끌 때 함께 꺼야 하는 모듈이 있으면, together 일 때만 같이 바꾼다.
	 * 바뀐 모듈을 돌려준다.
	 */
	setEnabled(id: string, on: boolean, together = false): Promise<IModuleManifest[]> {
		const next = this.switching.then(() => this.change(id, on, together));
		this.switching = next.catch(() => undefined);
		return next;
	}

	private async change(id: string, on: boolean, together: boolean): Promise<IModuleManifest[]> {
		if (!this.started || this.disposed) {
			throw new Error('앙상블이 아직 켜지는 중이거나 꺼지는 중입니다. 잠시 뒤 다시 하세요.');
		}
		const manifest = (key: string) => this.manifests.find(item => item.id === key)!;
		const targets = (on ? withRequired(this.manifests, id) : withDependents(this.manifests, id)).filter(key => this.active.has(key) !== on);
		const others = targets.filter(key => key !== id);
		if (others.length && !together) {
			const titles = others.map(key => `'${manifest(key).title}'`).join(', ');
			throw new Error(on ? `${titles} 기능을 먼저 켜야 합니다.` : `${titles} 기능이 이 기능을 쓰고 있습니다. 함께 꺼야 합니다.`);
		}
		if (!on) {
			for (const key of targets) {
				const reason = this.active.get(key)?.busy();
				if (reason) {
					throw new Error(reason);
				}
			}
		}
		if (on) {
			// 필요한 모듈이 없어 함께 떨어져 있던 것(사용자가 끈 것 말고)도 되살린다.
			targets.push(...withDependents(this.manifests, id).reverse().filter(key => !targets.includes(key) && !this.active.has(key) && this.wanted(manifest(key))));
		}
		for (const key of targets) {
			this.errors.delete(key);
			if (on) {
				if (key === id || others.includes(key)) {
					this.chosen[key] = true;
				}
				this.create(key);
				const module = this.active.get(key);
				if (module) {
					this.attempt(key, () => { module.restore(this.saved); this.restored.add(key); module.start(); });
				}
			} else {
				this.chosen[key] = false;
				const module = this.active.get(key);
				try {
					await module?.stop();
				} catch (error) {
					this.log(`기능 모듈 ${key} 끄기 실패: ${error}`);
				}
				this.drop(key);
			}
		}
		// 켜지 못했던 모듈을 끄면 바뀌는 것은 없어도 고른 값은 남긴다.
		this.chosen[id] = on;
		this.errors.delete(on ? '' : id);
		return targets.map(manifest);
	}
}
