// PC 리소스 사용량을 재고, 리소스 제한을 켜면 한도에 가까울 때 새 차례를 순서대로 시작하게 한다.
// 이미 시작한 차례는 멈추지 않는다. 멈추면 하던 명령이 끊기고 대화가 어긋난다.

import { busiestResource, IResourceState, IResourceUsage, resourceReason, RESOURCE_LIMIT, THROTTLE_AT, THROTTLE_UNTIL, TURN_SHARE } from '../../core/sessionHub/common/resourceUsage.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';
import { IRuntime, IStoredState } from '../../core/sessionHub/node/hubShared.js';
import { IResourceMeter, ResourceMeter } from '../../core/sessionHub/node/resourceMeter.js';

/** 화면이 이만큼 묻지 않으면 그만 잰다 (리소스 제한을 껐을 때). */
const WATCH_MS = 60_000;
/** 막 시작한 차례가 사용량에 드러나기까지 걸린다고 보는 시간. */
const WARM_MS = 20_000;
/** 다른 프로그램이 리소스를 계속 써도 끝없이 기다리지 않게, 이만큼 기다린 차례는 하나씩 시작한다. */
const MAX_WAIT_MS = 10 * 60_000;

type ResourcesService = IHubServices['resources'];

export class ResourcesModule extends HubModule implements ResourcesService {
	private throttle = false;
	private tight = false;
	private usage: IResourceUsage | undefined;
	private watchedAt = 0;
	/** 최근에 시작한 차례들의 때. */
	private started: number[] = [];
	private forcedAt = 0;
	/** 줄 선 도우미를 그렇게 하나 시작한 때. */
	private forcedHelperAt = 0;
	private disposed = false;
	private pumping: ReturnType<typeof setTimeout> | undefined;
	/** 까닭을 알린 세션과 그때 기다리기 시작한 때. */
	private readonly told = new Map<string, number>();
	private readonly meter: IResourceMeter = this.hub.options.resourceMeter ?? new ResourceMeter(this.hub.options.log);

	override restore({ throttle }: Partial<IStoredState>): void { this.throttle = throttle === true; }
	override store(): Partial<IStoredState> { return { throttle: this.throttle }; }
	override snapshot() { return { throttle: this.throttle }; }
	override start(): void { if (this.throttle) { this.measure(); } }
	override stop(): void {
		this.disposed = true; // 떼기 전에 여는 차례를 붙들면 시작해 줄 곳이 없다.
		this.releaseAll();
	}
	override dispose(): void {
		this.disposed = true;
		clearTimeout(this.pumping);
		this.meter.stop();
	}
	/** 하던 차례가 끝났으면 바로 다음 순서를 본다. */
	override sessionChanged(): void { this.pumpSoon(); }
	override sessionDeleted(runtime: IRuntime): void {
		this.told.delete(runtime.record.id);
		this.pumpSoon();
	}

	// ---- 화면이 부르는 것 ----

	async getResources(): Promise<IResourceState> {
		await this.hub.ready;
		this.watchedAt = Date.now();
		this.measure();
		return this.state();
	}

	async setThrottle(enabled: boolean): Promise<IResourceState> {
		await this.hub.ready;
		this.throttle = enabled === true;
		if (this.throttle) {
			this.measure();
		} else {
			this.releaseAll();
		}
		this.hub.changed(true, true);
		return this.state();
	}

	private state(): IResourceState {
		const waiting = this.waiting().length;
		return { usage: this.usage, throttle: this.throttle, tight: this.throttle && (this.tight || waiting > 0), waiting };
	}

	// ---- 재기 ----

	private measure(): void {
		this.meter.start(usage => {
			if (!this.throttle && Date.now() - this.watchedAt > WATCH_MS) {
				this.meter.stop();
				this.usage = undefined;
				this.tight = false;
				return;
			}
			this.usage = usage;
			this.tight = busiestResource(usage).percent >= (this.tight ? THROTTLE_UNTIL : THROTTLE_AT);
			this.pump();
		});
	}

	// ---- 순서대로 시작하기 ----

	holds(runtime: IRuntime): boolean {
		const queuedAt = runtime.helperQueuedAt;
		runtime.helperQueuedAt = undefined;
		if (!this.throttle || this.disposed) {
			return false;
		}
		if (queuedAt !== undefined && this.helperOverdue(queuedAt)) {
			this.forcedHelperAt = Date.now();
			this.started.push(this.forcedHelperAt);
			return false;
		}
		// 먼저 온 것이 기다리고 있으면 뒤에 선다.
		if (!this.waiting().length && this.hasRoom(runtime)) {
			this.started.push(Date.now());
			return false;
		}
		this.pumpSoon();
		return true;
	}

	helperRoom(queuedAt?: number): number | undefined {
		if (!this.throttle) {
			return undefined;
		}
		const least = this.working() && !(queuedAt !== undefined && this.helperOverdue(queuedAt)) ? 0 : 1;
		if (this.waiting().length || this.tight || !this.usage) {
			return least;
		}
		return Math.max(least, Math.floor((THROTTLE_AT - this.expected()) / TURN_SHARE));
	}

	reason(): string {
		return this.usage ? resourceReason(this.usage) : '사용량 재는 중';
	}

	/**
	 * 줄 선 도우미도 세션처럼, 오래 기다리면 하나씩 시작한다. 맡긴 세션이 도우미의 결과를 기다리며 일하는 중이면,
	 * 일하는 세션이 없어지기를 기다려서는 둘 다 끝나지 않는다.
	 */
	private helperOverdue(queuedAt: number): boolean {
		const now = Date.now();
		return now - queuedAt > MAX_WAIT_MS && now - this.forcedHelperAt > MAX_WAIT_MS;
	}

	/** 순서를 기다리는 세션들. 사용자가 직접 시킨 것이 먼저, 그다음은 온 차례대로. */
	private waiting(): IRuntime[] {
		return [...this.hub.runtimes.values()].filter(runtime => runtime.holding)
			.sort((a, b) => Number(!!b.record.askedByUser) - Number(!!a.record.askedByUser) || a.holding!.since - b.holding!.since);
	}

	/** 지금 일하는 세션 수. 순서나 사용자의 답을 기다리는 세션은 리소스를 쓰지 않는다. */
	private working(except?: IRuntime): number {
		return [...this.hub.runtimes.values()].filter(runtime => runtime !== except && runtime.state === 'busy' && !runtime.holding && !runtime.pendingPermissions.size).length;
	}

	/** 막 시작한 차례들이 쓸 몫까지 더한 사용량(%). */
	private expected(): number {
		const now = Date.now();
		this.started = this.started.filter(at => now - at < WARM_MS);
		return (this.usage ? busiestResource(this.usage).percent : 100) + this.started.length * TURN_SHARE;
	}

	/** 하나 더 시작해도 되는지. 일하는 세션이 없으면 다른 프로그램 때문에 리소스가 차 있어도 하나는 시작한다. */
	private hasRoom(runtime: IRuntime): boolean {
		return !this.working(runtime) || (!this.tight && this.expected() < THROTTLE_AT);
	}

	private pumpSoon(): void {
		if (!this.throttle || this.pumping || this.disposed) {
			return;
		}
		this.pumping = setTimeout(() => {
			this.pumping = undefined;
			this.pump();
		}, 0);
	}

	/** 자리가 나는 만큼 순서대로 시작한다. */
	private pump(): void {
		const now = Date.now();
		for (const runtime of this.waiting()) {
			const overdue = now - runtime.holding!.since > MAX_WAIT_MS && now - this.forcedAt > MAX_WAIT_MS;
			if (!this.hasRoom(runtime) && !overdue) {
				this.tell(runtime);
				continue;
			}
			if (overdue) { this.forcedAt = now; }
			this.started.push(now);
			this.hub.startHeld(runtime);
		}
	}

	private releaseAll(): void {
		for (const runtime of this.waiting()) {
			this.hub.startHeld(runtime);
		}
	}

	/** 왜 아직 시작하지 않는지 대화에 한 번 알린다. */
	private tell(runtime: IRuntime): void {
		const { id } = runtime.record;
		if (!this.usage || !runtime.holding || this.told.get(id) === runtime.holding.since) {
			return;
		}
		this.told.set(id, runtime.holding.since);
		this.hub.touch(runtime, 'PC 리소스가 나기를 기다리는 중');
		void this.hub.notice(runtime, 'info', `PC 리소스가 한도(${RESOURCE_LIMIT}%)에 가까워 순서를 기다립니다 (${resourceReason(this.usage)}). 앞선 일이 끝나거나 리소스가 내려가면 알아서 시작합니다.`)
			.catch(error => this.hub.options.log(String(error)));
		this.hub.changed(false);
	}
}
