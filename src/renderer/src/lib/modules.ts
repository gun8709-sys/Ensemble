// 기능 모듈이 켜져 있는지. 켜고 끄기는 설정 › 기능 (views/ModuleSettings).

import { getState, useStore } from './store';
import type { ISessionHubSnapshot } from '@core/sessionHub';

export function isOn(snapshot: ISessionHubSnapshot | undefined, id: string): boolean {
	// 상태를 아직 받지 못했으면 켜진 것으로 본다. 꺼져 있으면 곧 사라진다.
	return snapshot?.modules?.find(item => item.id === id)?.on ?? true;
}

export function useModule(id: string): boolean {
	return useStore(state => isOn(state.snapshot, id));
}

export function moduleOn(id: string): boolean {
	return isOn(getState().snapshot, id);
}
