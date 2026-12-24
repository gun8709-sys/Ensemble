// 앱이 있어야 도는 기능(휴대폰 연결·업데이트)에 엔진 프로세스(core/host.ts)가 건네는 것.

import type { EngineEventName } from '../shared/protocol.js';

export interface IAppContext {
	/** 돌고 있는 코드의 뿌리. */
	readonly appRoot: string;
	/** 앱 설정과 받아 둔 패치가 있는 폴더. */
	readonly userData: string;
	/** 세션 자료 폴더 (sessionHub). */
	readonly hubData: string;
	readonly version: string;
	readonly env: NodeJS.ProcessEnv;
	/** 열린 창에 알린다. */
	emit(event: EngineEventName, data: unknown): void;
	/** 저장하고 끈 뒤 새로 띄운다. 할 수 없으면 까닭을 던진다. */
	restart(): void;
	/** 받아 둔 패치를 끄지 않고 적용해 달라고 메인 프로세스에 부탁한다. */
	applyPatch(seq: number): void;
}
