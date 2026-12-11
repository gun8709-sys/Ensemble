// VS Code 의 lifecycle 모듈 가운데 엔진이 쓰는 부분만 옮긴 작은 대체본.

/** 치울 수 있는 것. */
export interface IDisposable {
	dispose(): void;
}

/** 치울 것을 모아 두었다가 한꺼번에 치운다. */
export class DisposableStore implements IDisposable {

	private readonly items = new Set<IDisposable>();
	private disposed = false;

	get isDisposed(): boolean {
		return this.disposed;
	}

	add<T extends IDisposable>(item: T): T {
		if (this.disposed) {
			item.dispose();
		} else {
			this.items.add(item);
		}
		return item;
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		for (const item of [...this.items].reverse()) {
			try {
				item.dispose();
			} catch {
				// 하나가 실패해도 나머지는 치운다.
			}
		}
		this.items.clear();
	}
}

/** 수명이 있는 객체의 바탕. _register 로 맡긴 것은 dispose 때 함께 치운다. */
export abstract class Disposable implements IDisposable {

	protected readonly _store = new DisposableStore();

	protected _register<T extends IDisposable>(item: T): T {
		return this._store.add(item);
	}

	dispose(): void {
		this._store.dispose();
	}
}

/** 함수를 치울 수 있는 것으로 감싼다. */
export function toDisposable(fn: () => void): IDisposable {
	let done = false;
	return {
		dispose: () => {
			if (!done) {
				done = true;
				fn();
			}
		},
	};
}
