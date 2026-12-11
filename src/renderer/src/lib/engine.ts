// 화면이 엔진과 이야기하는 길. PC 창에서는 preload 가 건넨 다리(MessagePort)를 쓴다.
// 휴대폰에서도 같은 화면을 쓰도록, 길(Transport)만 바꿔 끼울 수 있게 해 둔다.

import type { IMobileConnectService } from '@core/mobileConnect';
import type { IPcUpdateService } from '@core/pcUpdate';
import type { ISessionHubService } from '@core/sessionHub';
import type { HubMethod, IEngineEvent, INativeApi, MobileMethod, UpdateMethod } from '@shared/protocol';

export interface ITransport {
	call(method: string, args: readonly unknown[]): Promise<unknown>;
	onEvent(listener: (event: IEngineEvent) => void): () => void;
	onReconnect(listener: () => void): () => void;
	readonly native: INativeApi | undefined;
	/** PC 창이면 참. 휴대폰 연결 관리처럼 PC 에서만 되는 기능을 가린다. */
	readonly local: boolean;
}

function bridgeTransport(): ITransport | undefined {
	const bridge = window.ensemble;
	if (!bridge) {
		return undefined;
	}
	return {
		call: (method, args) => bridge.call(method, args),
		onEvent: listener => bridge.onEvent(listener),
		onReconnect: listener => bridge.onReconnect(listener),
		native: bridge.native,
		local: true,
	};
}

/** 엔진이 없을 때 (브라우저에서 화면만 열었을 때). 부르면 실패한다. */
function offlineTransport(): ITransport {
	return {
		call: () => Promise.reject(new Error('엔진에 연결되지 않았습니다.')),
		onEvent: () => () => { },
		onReconnect: () => () => { },
		native: undefined,
		local: false,
	};
}

export const transport: ITransport = bridgeTransport() ?? offlineTransport();
export const connected = !!window.ensemble;

type AsyncMethods<T, K extends keyof T> = { [P in K]: T[P] extends (...args: infer A) => Promise<infer R> ? (...args: A) => Promise<R> : never };

function proxy<T, K extends keyof T>(scope: string): AsyncMethods<T, K> {
	return new Proxy({} as AsyncMethods<T, K>, {
		get: (_target, name) => (...args: unknown[]) => transport.call(`${scope}.${String(name)}`, args),
	});
}

/** 세션 허브. */
export const hub = proxy<ISessionHubService, HubMethod>('hub');
/** 휴대폰 연결 관리 (PC 창에서만). */
export const mobile = proxy<IMobileConnectService, MobileMethod>('mobile');
/** PC 앱 업데이트 (PC 창에서만). */
export const updater = proxy<IPcUpdateService, UpdateMethod>('update');
export const native = transport.native;
