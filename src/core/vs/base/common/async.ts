// VS Code 의 async 모듈 가운데 엔진이 쓰는 RunOnceScheduler 만 옮긴 대체본.
import { IDisposable } from './lifecycle.js';

/** 잠깐 모았다가 한 번만 실행한다. 이미 걸려 있으면 다시 걸 때 처음부터 센다. */
export class RunOnceScheduler implements IDisposable {

	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly runner: () => void, private readonly delay: number) { }

	schedule(delay = this.delay): void {
		this.cancel();
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.runner();
		}, delay);
	}

	cancel(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
	}

	isScheduled(): boolean {
		return this.timer !== undefined;
	}

	dispose(): void {
		this.cancel();
	}
}
