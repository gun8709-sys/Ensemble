// VS Code 의 event 모듈 가운데 엔진이 쓰는 부분만 옮긴 작은 대체본.
import { IDisposable } from './lifecycle.js';

/** 듣는 쪽을 받아 구독을 돌려준다. */
export type Event<T> = (listener: (value: T) => void) => IDisposable;

/** 사건을 내보내는 쪽. event 로 구독하고 fire 로 알린다. */
export class Emitter<T> implements IDisposable {

	private listeners: Set<(value: T) => void> | undefined = new Set();
	private subscribe: Event<T> | undefined;

	get event(): Event<T> {
		this.subscribe ??= listener => {
			this.listeners?.add(listener);
			return {
				dispose: () => {
					this.listeners?.delete(listener);
				},
			};
		};
		return this.subscribe;
	}

	fire(value: T): void {
		if (!this.listeners) {
			return;
		}
		for (const listener of [...this.listeners]) {
			try {
				listener(value);
			} catch (error) {
				console.error(error);
			}
		}
	}

	dispose(): void {
		this.listeners?.clear();
		this.listeners = undefined;
	}
}
