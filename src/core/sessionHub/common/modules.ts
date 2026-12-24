// 기능 모듈의 약속. 모듈마다 src/modules/<id>/manifest.ts 에 이 설명을 두고, 엔진과 화면이 함께 읽는다.

export type ModuleGroup = 'work' | 'session' | 'ai' | 'view' | 'device';

export const MODULE_GROUPS: readonly { readonly id: ModuleGroup; readonly label: string }[] = [
	{ id: 'work', label: '일 맡기기' },
	{ id: 'session', label: '세션 돌보기' },
	{ id: 'ai', label: 'AI 와 사용량' },
	{ id: 'view', label: '보기와 알림' },
	{ id: 'device', label: '휴대폰과 PC' },
];

export interface IModuleManifest {
	/** 폴더 이름과 같다 (src/modules/<id>). 켜고 끈 설정이 이 이름으로 남으니 바꾸지 않는다. */
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly group: ModuleGroup;
	/** 이 모듈이 돌려면 켜져 있어야 하는 모듈. */
	readonly requires?: readonly string[];
	/** 처음에는 꺼 둔다. */
	readonly defaultOff?: boolean;
	/** 끄기 전에 알릴 것 (다른 기능에 미치는 영향). */
	readonly offNote?: string;
	/** 켜고 끄면 에이전트의 지시문이나 실행 설정이 달라진다. 쉬는 세션은 바로, 일하는 세션은 차례가 끝난 뒤 다시 띄운다. */
	readonly affectsAgents?: boolean;
	/** 화면이 부르는 이름의 앞부분 (hub.<메서드> 의 hub). 기본 hub. */
	readonly scope?: string;
	/** 이 모듈이 맡은 메서드. 모듈이 꺼져 있으면 까닭과 함께 거절한다. */
	readonly methods?: readonly string[];
}

export interface IModuleState {
	readonly id: string;
	readonly on: boolean;
	/** 켰지만 시작하지 못한 까닭. 이때 on 은 거짓이다. */
	readonly error?: string;
}

/** 이 모듈과, 이 모듈이 돌려면 있어야 하는 모듈 전부 (먼저 켤 것부터). */
export function withRequired(manifests: readonly IModuleManifest[], id: string, seen: readonly string[] = []): string[] {
	const manifest = manifests.find(item => item.id === id);
	if (!manifest) {
		throw new Error(`없는 기능 모듈입니다: ${id}`);
	}
	if (seen.includes(id)) {
		throw new Error(`기능 모듈이 서로를 필요로 합니다: ${[...seen, id].join(' → ')}`);
	}
	return [...new Set([...(manifest.requires ?? []).flatMap(need => withRequired(manifests, need, [...seen, id])), id])];
}

/** 이 모듈과, 이 모듈이 있어야 도는 모듈 전부 (먼저 끌 것부터). */
export function withDependents(manifests: readonly IModuleManifest[], id: string): string[] {
	return manifests.map(item => item.id).filter(other => withRequired(manifests, other).includes(id))
		.sort((a, b) => withRequired(manifests, b).length - withRequired(manifests, a).length);
}

export function moduleOffMessage(manifest: IModuleManifest): string {
	return `'${manifest.title}' 기능이 꺼져 있습니다. PC 앙상블의 설정 › 기능에서 켜세요.`;
}
