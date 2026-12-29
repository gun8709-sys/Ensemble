// PC 리소스(CPU·GPU·메모리·디스크·네트워크) 사용량과, 그것으로 일감을 순서대로 시작하게 하는 기준.
// 비율은 모두 0~100 이다. PC·휴대폰 화면과 엔진이 함께 쓴다.

/** 리소스 하나. 이 PC 에서 잴 수 없는 것은 IResourceUsage 에 없다. */
export interface IResourcePart {
	/** 사용률(%). 순간값이 튀지 않게 최근 몇 초를 고르게 한 값이다. */
	readonly percent: number;
}

export interface IResourceUsage {
	/** 잰 때 (ms). */
	readonly at: number;
	readonly cpu: IResourcePart & { readonly cores: number };
	readonly memory: IResourcePart & { readonly used: number; readonly total: number };
	readonly gpu?: IResourcePart & { readonly memoryUsed?: number; readonly memoryTotal?: number };
	/** 가장 바쁜 디스크. read·write 는 모든 디스크의 초당 바이트. */
	readonly disk?: IResourcePart & { readonly read: number; readonly write: number };
	/** 가장 바쁜 연결. received·sent 는 초당 바이트, speed 는 그 연결의 초당 비트. */
	readonly network?: IResourcePart & { readonly received: number; readonly sent: number; readonly speed: number };
}

export type ResourceKey = 'cpu' | 'gpu' | 'memory' | 'disk' | 'network';

export const RESOURCE_LABELS: Readonly<Record<ResourceKey, string>> = { cpu: 'CPU', gpu: 'GPU', memory: '메모리', disk: '디스크', network: '네트워크' };
export const RESOURCE_KEYS: readonly ResourceKey[] = ['cpu', 'gpu', 'memory', 'disk', 'network'];

/** 리소스 제한이 넘지 않으려는 사용량(%). */
export const RESOURCE_LIMIT = 90;
/** 이만큼 차면 새 일을 순서대로 시작한다. 시작한 일이 리소스를 쓰는 데 시간이 걸려 한도보다 앞에서 막는다. */
export const THROTTLE_AT = 85;
/** 막은 뒤에는 이 아래로 내려가야 푼다 (기준 언저리에서 켜졌다 꺼졌다 하지 않게). */
export const THROTTLE_UNTIL = 80;
/** 막 시작해 아직 사용량에 드러나지 않은 일 하나가 쓴다고 보는 몫(%). */
export const TURN_SHARE = 5;

/** 화면이 받는 리소스 상태. */
export interface IResourceState {
	/** 아직 재지 못했으면 없다. */
	readonly usage?: IResourceUsage;
	/** 리소스 제한 적용을 켰는지. */
	readonly throttle: boolean;
	/** 지금 새 일을 순서대로 시작하는 중인지. */
	readonly tight: boolean;
	/** 리소스가 나기를 기다리는 세션 수. */
	readonly waiting: number;
}

/** 종합 사용량: 가장 많이 찬 리소스가 PC 의 한도를 정하므로 그 값을 쓴다. */
export function busiestResource(usage: IResourceUsage): { readonly key: ResourceKey; readonly percent: number } {
	return RESOURCE_KEYS.map(key => ({ key, percent: usage[key]?.percent ?? 0 })).reduce((most, item) => item.percent > most.percent ? item : most);
}

/** 새로 잰 값을 앞 값과 섞는다. 디스크·CPU 는 순간적으로 100% 를 오가므로 그대로 쓰면 일이 까닭 없이 막힌다. */
export function smoothUsage(before: IResourceUsage | undefined, now: IResourceUsage): IResourceUsage {
	const mix = <T extends IResourcePart>(key: ResourceKey, part: T): T => {
		const old = before?.[key]?.percent;
		return { ...part, percent: Math.min(100, Math.max(0, old === undefined ? part.percent : (old + part.percent) / 2)) };
	};
	return {
		at: now.at, cpu: mix('cpu', now.cpu), memory: mix('memory', now.memory),
		gpu: now.gpu && mix('gpu', now.gpu), disk: now.disk && mix('disk', now.disk), network: now.network && mix('network', now.network),
	};
}

/** "CPU 92%" */
export function resourceReason(usage: IResourceUsage): string {
	const { key, percent } = busiestResource(usage);
	return `${RESOURCE_LABELS[key]} ${Math.round(percent)}%`;
}

/** 1.5 GB, 320 KB. 1024 단위. */
function bytes(value: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let size = Math.max(0, value);
	let unit = 0;
	while (size >= 1000 && unit < units.length - 1) {
		size /= 1024;
		unit++;
	}
	return `${size < 10 && unit > 0 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}

/** 자세히 보기에서 % 옆에 적는 말. */
export function resourceDetail(usage: IResourceUsage, key: ResourceKey): string {
	const { cpu, memory, gpu, disk, network } = usage;
	switch (key) {
		case 'cpu': return `${cpu.cores}코어`;
		case 'memory': return `${bytes(memory.used)} / ${bytes(memory.total)}`;
		case 'gpu': return !gpu ? '잴 수 없음' : gpu.memoryUsed === undefined ? '' : `전용 메모리 ${bytes(gpu.memoryUsed)}${gpu.memoryTotal ? ` / ${bytes(gpu.memoryTotal)}` : ''}`;
		case 'disk': return disk ? `읽기 ${bytes(disk.read)}/초 · 쓰기 ${bytes(disk.write)}/초` : '잴 수 없음';
		case 'network': return network ? `받기 ${bytes(network.received)}/초 · 보내기 ${bytes(network.sent)}/초` : '잴 수 없음';
	}
}
