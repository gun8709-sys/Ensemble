/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 세션 설정(모델·생각 깊이·권한·자동 압축) 바꾸기. 언제 적용되는지 알려 준다.

import type { ISessionHubSession, IUpdateSessionOptions, SessionSetting } from '@core/sessionHub';
import { hub } from './engine';
import { toast } from './store';

export const SETTING_LABEL: Record<SessionSetting, string> = {
	model: '모델', effort: '생각 깊이', permissionMode: '권한', autoCompact: '자동 압축',
};

/** 하던 일 중에 바꿔서 이 차례가 끝나야 적용되는 설정인지. */
export function settingPending(session: ISessionHubSession, setting: SessionSetting): boolean {
	return !!session.pendingSettings?.includes(setting);
}

/**
 * 설정을 바꾸고, 바로 적용됐는지 이 차례가 끝나야 적용되는지 알린다.
 * @param valueLabel 알림에 보일 새 값 (예: 'Sonnet', '권한 확인 생략')
 */
export async function changeSessionSetting(session: ISessionHubSession, setting: SessionSetting, change: IUpdateSessionOptions, valueLabel: string): Promise<void> {
	const busy = session.state === 'busy';
	try {
		const result = await hub.updateSession(session.id, change);
		const later = result?.pending?.includes(setting);
		const when = later ? '지금 하던 일이 끝나면 적용됩니다' : busy ? '하던 일에도 바로 적용했습니다' : '적용했습니다';
		toast(`${SETTING_LABEL[setting]}: ${valueLabel} · ${when}`, later ? 'info' : 'ok');
	} catch (error) {
		toast(`${SETTING_LABEL[setting]}을(를) 바꾸지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
	}
}

/** 자동 압축 고르기. 창(토큰)이 지금 모델의 컨텍스트 창보다 작은 것만 보인다. */
export function autoCompactChoices(contextWindow: number | undefined): { value: number | undefined; label: string; description: string }[] {
	const windows = [100_000, 200_000, 400_000, 600_000].filter(window => !contextWindow || window < contextWindow);
	return [
		{ value: undefined, label: '기본', description: '창이 거의 차면 앞 대화를 요약합니다' },
		...windows.map(window => ({ value: window, label: `${window / 10_000}만`, description: `대화가 약 ${window / 10_000}만 토큰에 가까워지면 앞 대화를 요약합니다` })),
		{ value: 0, label: '끔', description: '자동으로 요약하지 않습니다. 창이 차기 전에 지금 압축을 누르세요' },
	];
}

/** 자동 압축 설정을 사람 말로. */
export function autoCompactLabel(value: number | undefined): string {
	return value === undefined ? '기본' : value === 0 ? '끔' : `${value / 10_000}만`;
}
