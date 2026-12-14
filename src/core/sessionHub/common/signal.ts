// 엔진이 쓰는 작은 도구 셋 (앙상블이 직접 만든 것).
// - Signal: 바뀐 것을 듣는 쪽에 알린다. 듣기를 시작하면 그만 듣는 함수를 돌려받는다.
// - DelayedTask: 잠깐 기다렸다가 한 번 한다. 기다리는 동안 다시 부르면 기다림을 처음부터 다시 센다.
// - Teardown: 끝날 때 할 뒷정리를 모아 두었다가 나중에 넣은 것부터 한 번에 한다.

/** 그만 들으려면 부른다. 여러 번 불러도 된다. */
export type StopListening = () => void;

/** 들을 수 있는 소식. 듣는 함수를 넘기면 그만 듣는 함수를 돌려준다. */
export type Listen<T> = (listener: (value: T) => void) => StopListening;

/** 소식을 보내는 곳. listen 을 밖에 내주고 send 로 보낸다. close 뒤로는 아무에게도 보내지 않는다. */
export class Signal<T> {

	private listeners: ((value: T) => void)[] = [];
	private closed = false;

	readonly listen: Listen<T> = listener => {
		if (this.closed) {
			return () => { };
		}
		this.listeners = [...this.listeners, listener];
		let listening = true;
		return () => {
			if (listening) {
				listening = false;
				// 같은 함수를 두 번 들었어도 이 듣기 하나만 뺀다.
				const at = this.listeners.indexOf(listener);
				if (at >= 0) {
					this.listeners = [...this.listeners.slice(0, at), ...this.listeners.slice(at + 1)];
				}
			}
		};
	};

	send(value: T): void {
		// 보내는 도중에 듣기를 그만두거나 새로 들어도 이번 소식은 보낼 때의 목록으로 돈다 (목록을 바꿀 때 새 배열을 만든다).
		for (const listener of this.listeners) {
			try {
				listener(value);
			} catch (error) {
				// 한 쪽이 실패해도 나머지는 받는다.
				console.error(error);
			}
		}
	}

	close(): void {
		this.closed = true;
		this.listeners = [];
	}
}

/** 잠깐 기다렸다가 한 번 하는 일. 저장·알림처럼 짧은 사이에 여러 번 생기는 일을 한 번으로 모은다. */
export class DelayedTask {

	private handle: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly work: () => void, private readonly waitMs: number) { }

	/** 기다렸다가 한다. 이미 기다리는 중이면 처음부터 다시 센다. */
	start(waitMs = this.waitMs): void {
		this.close();
		this.handle = setTimeout(() => {
			this.handle = undefined;
			this.work();
		}, waitMs);
	}

	/** 기다리는 중인지. */
	get waiting(): boolean {
		return this.handle !== undefined;
	}

	/** 기다리는 중이면 지금 바로 한다 (끝낼 때 남은 저장을 쓰려고). */
	runNow(): void {
		if (this.handle !== undefined) {
			this.close();
			this.work();
		}
	}

	/** 기다리던 일을 하지 않고 거둔다. */
	close(): void {
		if (this.handle !== undefined) {
			clearTimeout(this.handle);
			this.handle = undefined;
		}
	}
}

/**
 * 끝낼 때 할 일들을 차례로 한다. 하나가 실패해도 나머지는 한다 (저장 하나가 실패해도 에이전트는 꺼야 한다).
 * 실패는 onError 로 알린다.
 */
export function runEach(steps: readonly (() => void)[], onError?: (error: unknown) => void): void {
	for (const step of steps) {
		try {
			step();
		} catch (error) {
			try {
				onError?.(error);
			} catch {
				// 알리기가 실패해도 다음 일을 한다.
			}
		}
	}
}

/** 끝날 때 할 뒷정리 목록. run 뒤에 넣는 것은 바로 한다. */
export class Teardown {

	private tasks: (() => void)[] | undefined = [];

	/** 뒷정리를 넣는다. 듣기를 그만두는 함수를 그대로 넣을 수 있다. */
	add(task: () => void): void {
		if (this.tasks) {
			this.tasks.push(task);
		} else {
			task();
		}
	}

	/** close 로 닫는 것(Signal·DelayedTask 등)을 넣고 그대로 돌려준다. */
	hold<T extends { close(): void }>(item: T): T {
		this.add(() => item.close());
		return item;
	}

	/** 뒷정리를 이미 했는지 (끝난 객체가 늦게 온 일을 하지 않게). */
	get done(): boolean {
		return this.tasks === undefined;
	}

	/** 나중에 넣은 것부터 한다. 하나가 실패해도 나머지는 한다. 두 번째부터는 아무것도 하지 않는다. */
	run(): void {
		const tasks = this.tasks ?? [];
		this.tasks = undefined;
		for (let i = tasks.length - 1; i >= 0; i--) {
			try {
				tasks[i]();
			} catch {
				// 뒷정리 하나가 실패해도 나머지를 한다.
			}
		}
	}
}
