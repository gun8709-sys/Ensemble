/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Claude·Codex CLI 자동 업데이트의 조건.
//
// 앙상블이 띄우는 Claude 는 스스로 올리지 않게 하고(DISABLE_AUTOUPDATER), 언제 올릴지는 앙상블이 정한다.
// 일하는 도중에 CLI 가 바뀌면 그 차례가 깨질 수 있고, Windows 에서는 Codex(npm 설치)를 쓰는 동안 파일이 잠겨 설치가 실패한다.
//   - off: 자동으로 올리지 않는다. 설정 화면의 "지금 업데이트" 로만 올린다.
//   - idle: 새 버전을 한 시간마다 확인하고, 그 AI 로 일하는 세션이 없을 때 올린다.
//   - daily: 하루 한 번, 정한 시각이 지난 뒤 그 AI 로 일하는 세션이 없을 때 올린다 (그 시각에 일하는 중이면 끝날 때까지 기다린다).

export type CliUpdateMode = 'off' | 'idle' | 'daily';

export interface ICliUpdatePolicy {
	readonly mode: CliUpdateMode;
	/** daily 에서 올리기 시작할 시각 (0~23시, 이 PC 의 시간). */
	readonly hour: number;
}

export const DEFAULT_CLI_UPDATE_POLICY: ICliUpdatePolicy = { mode: 'idle', hour: 4 };

/** idle 에서 새 버전을 확인하는 간격. */
export const CLI_UPDATE_CHECK_MS = 60 * 60_000;

/** 저장된 값을 믿을 수 있는 설정으로 고친다. */
export function normalizeCliUpdatePolicy(value: unknown): ICliUpdatePolicy {
	const raw = (value ?? {}) as Partial<ICliUpdatePolicy>;
	const mode = raw.mode === 'off' || raw.mode === 'idle' || raw.mode === 'daily' ? raw.mode : DEFAULT_CLI_UPDATE_POLICY.mode;
	const hour = typeof raw.hour === 'number' && Number.isInteger(raw.hour) && raw.hour >= 0 && raw.hour <= 23 ? raw.hour : DEFAULT_CLI_UPDATE_POLICY.hour;
	return { mode, hour };
}

/** 오늘(now 의 날짜) hour 시의 시각. */
function slotOf(now: number, hour: number): number {
	const date = new Date(now);
	date.setHours(hour, 0, 0, 0);
	return date.getTime();
}

export interface ICliUpdateDue {
	readonly due: boolean;
	/** 아직 올리지 않는 까닭 (화면에 보인다). */
	readonly waiting?: string;
}

/**
 * 지금 확인·업데이트를 할 때인가.
 * attemptAt 은 마지막으로 확인(또는 업데이트)한 때, busy 는 그 AI 로 일하는 세션이 있는지.
 */
export function cliUpdateDue(policy: ICliUpdatePolicy, attemptAt: number | undefined, now: number, busy: boolean): ICliUpdateDue {
	if (policy.mode === 'off') {
		return { due: false, waiting: '자동 업데이트를 껐습니다' };
	}
	const timeCome = policy.mode === 'idle'
		? !attemptAt || now - attemptAt >= CLI_UPDATE_CHECK_MS
		: now >= slotOf(now, policy.hour) && (attemptAt ?? 0) < slotOf(now, policy.hour);
	if (!timeCome) {
		return { due: false };
	}
	if (busy) {
		return { due: false, waiting: '이 AI 로 일하는 세션이 끝나면 올립니다' };
	}
	return { due: true };
}

/** 버전 글에서 x.y.z 를 꺼낸다. */
export function parseCliVersion(text: string): string | undefined {
	return /(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(text)?.groups?.version;
}

/** a 가 b 보다 새 버전이면 양수. 숫자 부분만 비교하고, 같으면 정식판(꼬리표 없음)을 더 새 것으로 본다. */
export function compareCliVersions(a: string, b: string): number {
	const parts = (value: string) => value.split('-')[0].split('.').map(part => Number(part) || 0);
	const left = parts(a);
	const right = parts(b);
	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0);
		if (diff) {
			return diff;
		}
	}
	return (a.includes('-') ? 0 : 1) - (b.includes('-') ? 0 : 1);
}
