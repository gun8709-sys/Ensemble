// 화면 방문 기록(뒤로·앞으로). 화면 종류와 무관한 순수 함수라 따로 시험할 수 있다.

/** 기록에 남기는 최대 개수. 넘으면 가장 오래된 것부터 버린다. */
export const NAV_HISTORY_LIMIT = 50;

export interface INavHistory<T> {
	/** 뒤로 가면 나오는 곳들. 마지막이 바로 앞. */
	readonly back: readonly T[];
	readonly current: T;
	/** 앞으로 가면 나오는 곳들. 첫째가 바로 다음. */
	readonly forward: readonly T[];
}

export type Same<T> = (a: T, b: T) => boolean;

/** 새 곳으로 간다. 지금 있는 곳과 같으면 기록을 늘리지 않고, 다르면 앞으로 기록을 지운다. */
export function pushRoute<T>(history: INavHistory<T>, next: T, same: Same<T>): INavHistory<T> {
	if (same(history.current, next)) {
		return { ...history, current: next };
	}
	return { back: [...history.back, history.current].slice(-NAV_HISTORY_LIMIT), current: next, forward: [] };
}

/** 지금 자리만 바꾼다(없어진 세션에서 자동으로 옮길 때처럼 기록을 남기지 않는 이동). */
export function replaceRoute<T>(history: INavHistory<T>, next: T): INavHistory<T> {
	return { ...history, current: next };
}

/**
 * 한 칸 옮긴다. 더는 갈 수 없는 곳(지운 세션·일감)과 지금 자리와 같은 곳은 건너뛰며 버린다.
 * 갈 곳이 없으면 undefined.
 */
function step<T>(from: readonly T[], to: readonly T[], current: T, fromEnd: boolean, valid: (route: T) => boolean, same: Same<T>): { from: T[]; to: T[]; current: T } | undefined {
	const rest = [...from];
	while (rest.length) {
		const candidate = fromEnd ? rest.pop()! : rest.shift()!;
		if (valid(candidate) && !same(candidate, current)) {
			const moved = fromEnd ? [current, ...to] : [...to, current];
			return { from: rest, to: moved.length > NAV_HISTORY_LIMIT ? (fromEnd ? moved.slice(0, NAV_HISTORY_LIMIT) : moved.slice(-NAV_HISTORY_LIMIT)) : moved, current: candidate };
		}
	}
	return undefined;
}

export function goBackRoute<T>(history: INavHistory<T>, valid: (route: T) => boolean, same: Same<T>): INavHistory<T> | undefined {
	const moved = step(history.back, history.forward, history.current, true, valid, same);
	return moved && { back: moved.from, current: moved.current, forward: moved.to };
}

export function goForwardRoute<T>(history: INavHistory<T>, valid: (route: T) => boolean, same: Same<T>): INavHistory<T> | undefined {
	const moved = step(history.forward, history.back, history.current, false, valid, same);
	return moved && { back: moved.to, current: moved.current, forward: moved.from };
}

/** 뒤로(앞으로) 가면 실제로 나올 곳. 단추 풍선에 보인다. */
export function peekRoute<T>(list: readonly T[], current: T, fromEnd: boolean, valid: (route: T) => boolean, same: Same<T>): T | undefined {
	for (let index = 0; index < list.length; index++) {
		const candidate = list[fromEnd ? list.length - 1 - index : index];
		if (valid(candidate) && !same(candidate, current)) {
			return candidate;
		}
	}
	return undefined;
}
