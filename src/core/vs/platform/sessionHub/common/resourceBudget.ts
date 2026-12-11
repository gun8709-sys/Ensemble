/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 에이전트를 더 띄울 PC 자원이 있는지 정한다.
// 앙상블에 떠 있는 모든 에이전트(그 에이전트가 띄운 도구 프로세스까지)가 함께, 지금 PC 에서 쓸 수 있는 자원
// (다른 프로그램이 쓰고 남은 CPU·메모리)의 RESOURCE_CEILING(90%)까지 쓴다. 모두 지금 잰 값으로 센다.

/** 지금 PC 자원 사용. 비율은 모두 0~1 이고 PC 전체에 대한 것이다. */
export interface IResourceSample {
	/** PC 전체 CPU 사용률. */
	readonly cpu: number;
	/** PC 전체 메모리 사용률. */
	readonly memory: number;
	/** 논리 코어 수. */
	readonly cores: number;
	/** 전체 메모리 (바이트). */
	readonly totalMemory: number;
	/** 앙상블의 에이전트들(도구 프로세스 포함)이 쓰는 CPU·메모리. 재지 못했으면 없다(0 으로 본다). */
	readonly agentCpu?: number;
	readonly agentMemory?: number;
	/** 잰 에이전트 수. */
	readonly agents?: number;
}

/** 에이전트들이 함께 쓸 수 있는 몫: 지금 쓸 수 있는 자원의 90%. */
export const RESOURCE_CEILING = 0.9;
/** 떠 있는 에이전트가 없어 잴 수 없을 때, 에이전트 하나(CLI 와 그 도구들)가 쓴다고 보는 CPU(코어)·메모리. */
export const AGENT_CPU_CORES = 0.5;
export const AGENT_MEMORY_BYTES = 600 * 1024 * 1024;
/**
 * 떠 있는 에이전트들의 평균으로 하나의 몫을 셀 때의 바닥. 모델의 답을 기다리는 에이전트는 거의 쓰지 않지만,
 * 빌드·시험을 돌리면 갑자기 많이 쓰므로 평균이 이보다 작아도 이만큼은 쓴다고 본다.
 */
export const AGENT_CPU_FLOOR_CORES = 0.25;
export const AGENT_MEMORY_FLOOR_BYTES = 300 * 1024 * 1024;

/** 자원 하나(CPU 또는 메모리)에서 에이전트들에게 남은 몫 (PC 전체에 대한 비율). */
function headroom(used: number, agents: number, ceiling: number): number {
	const others = Math.max(0, used - agents);
	return ceiling * (1 - others) - agents;
}

/**
 * 한도를 넘지 않고 더 띄울 수 있는 에이전트 수. CPU 와 메모리 가운데 먼저 차는 쪽을 따른다.
 * 에이전트 하나의 몫은 떠 있는 에이전트들이 지금 쓰는 평균(바닥 있음)이고, 떠 있는 것이 없으면 기본값이다.
 */
export function agentRoom(sample: IResourceSample, ceiling = RESOURCE_CEILING): number {
	const agentCpu = Math.max(0, sample.agentCpu ?? 0);
	const agentMemory = Math.max(0, sample.agentMemory ?? 0);
	const count = sample.agents ?? 0;
	const cpuEach = count ? Math.max(AGENT_CPU_FLOOR_CORES, (agentCpu * sample.cores) / count) : AGENT_CPU_CORES;
	const memoryEach = count ? Math.max(AGENT_MEMORY_FLOOR_BYTES, (agentMemory * sample.totalMemory) / count) : AGENT_MEMORY_BYTES;
	const byCpu = Math.floor((headroom(sample.cpu, agentCpu, ceiling) * sample.cores) / cpuEach + 1e-9);
	const byMemory = Math.floor((headroom(sample.memory, agentMemory, ceiling) * sample.totalMemory) / memoryEach + 1e-9);
	return Math.max(0, Math.min(byCpu, byMemory));
}

/** "CPU 35% · 메모리 62% (에이전트 3개 CPU 10% · 메모리 8%)" */
export function resourceLine(sample: IResourceSample): string {
	const percent = (value: number) => `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
	const pc = `CPU ${percent(sample.cpu)} · 메모리 ${percent(sample.memory)}`;
	return sample.agents ? `${pc} (에이전트 ${sample.agents}개 CPU ${percent(sample.agentCpu ?? 0)} · 메모리 ${percent(sample.agentMemory ?? 0)})` : pc;
}
