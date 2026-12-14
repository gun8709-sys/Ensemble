// PC 앱 업데이트(NAS 패치) 상태. 화면과 엔진이 같이 쓴다.

/** 패치 노트 한 줄: 패치에 든 커밋. */
export interface IPcPatchNote {
	/** 커밋 해시 (전체. 화면에서는 줄여 보인다). */
	readonly hash: string;
	readonly title: string;
	/** 커밋한 때 (ms). */
	readonly at: number;
}

/** 패치 노트: 패치를 만든 때의 최근 커밋들(새것부터). uncommitted 면 커밋하지 않은 변경도 함께 들었다 (dirty: 그 파일들). */
export interface IPcPatchNotes {
	readonly notes: readonly IPcPatchNote[];
	readonly uncommitted?: boolean;
	readonly dirty?: readonly string[];
}

export type PcUpdateState = 'idle' | 'off' | 'checking' | 'downloading' | 'ready' | 'error';

export interface IPcUpdateStatus {
	/** 지금 돌고 있는 코드. */
	readonly current: { readonly version: string; readonly build: number; readonly patched: boolean };
	/** 지금 쓰는 패치의 노트. 패치가 아니거나 노트가 없는 옛 패치면 없다. */
	readonly currentNotes?: IPcPatchNotes;
	readonly state: PcUpdateState;
	/** 받아 두어 다음 시작 때 쓸 패치. */
	readonly ready?: { readonly version: string; readonly build: number; readonly notes?: IPcPatchNotes };
	readonly checkedAt?: number;
	/** state 가 off·error 일 때 까닭. */
	readonly message?: string;
	/** 받아 둔 패치를 어떻게 적용하나. */
	readonly apply?: IPcApplyStatus;
}

export interface IPcApplyStatus {
	/** hot: 앙상블을 끄지 않고 적용한다 (일하는 세션이 없을 때 저절로). restart: 앱 바깥 틀이 바뀌어 다시 시작해야 한다. */
	readonly mode: 'hot' | 'restart';
	/** 지금 일하는 세션 수. 0 이 되면 저절로 적용한다. */
	readonly busy: number;
	/** 적용을 부탁했다 (곧 창이 새로 읽힌다). */
	readonly requested: boolean;
	/** 저절로 적용하는지 (꺼 두면 지금 적용 단추로만). */
	readonly auto: boolean;
}

export interface IPcUpdateService {
	getStatus(): Promise<IPcUpdateStatus>;
	/** NAS 에 새 패치가 있는지 보고, 있으면 받아 둔다. */
	check(): Promise<IPcUpdateStatus>;
	/** 받아 둔 패치를 지금 적용한다. 일하는 세션이 있으면 끊기고, 새 코드로 다시 띄운 뒤 이어서 한다. */
	apply(): Promise<IPcUpdateStatus>;
}
