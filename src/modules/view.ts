// 기능 모듈이 화면에 끼우는 것. 자리(이름)는 화면 틀이 정하고, 켜져 있는 기능의 것만 보인다.

import type { ComponentType } from 'react';

export interface IModuleView {
	/** 설정 화면의 구역. order 가 작은 것부터. */
	readonly settings?: { readonly order: number; readonly Section: ComponentType };
	/** 설정 › AI 계정 구역의 아래. */
	readonly account?: ComponentType;
	/** 설정 › 세션 구역의 한 줄. */
	readonly session?: { readonly order: number; readonly Row: ComponentType };
	/** 맨 위 상태 띠의 표시. */
	readonly status?: ComponentType;
	/** 관리창 머리의 단추. */
	readonly centerAction?: ComponentType;
	/** 어느 화면에서나 떠 있는 것 (창·알림). */
	readonly Host?: ComponentType;
}
