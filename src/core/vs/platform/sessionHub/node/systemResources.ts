/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as os from 'os';
import type { IResourceSample } from '../common/resourceBudget.js';

/** 프로세스 하나: 부모, 메모리(바이트), 지금까지 쓴 CPU 시간(초). */
interface IProcessRow {
	readonly parent: number;
	readonly memory: number;
	readonly cpuSeconds: number;
}

/** 한 번 본 모든 프로세스와 본 때(초). */
interface IProcessSnapshot {
	readonly at: number;
	readonly rows: Map<number, IProcessRow>;
}

function cpuTimes(): { idle: number; total: number } {
	let idle = 0;
	let total = 0;
	for (const cpu of os.cpus()) {
		const times = cpu.times;
		idle += times.idle;
		total += times.user + times.nice + times.sys + times.idle + times.irq;
	}
	return { idle, total };
}

function run(file: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(file, args, { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
	});
}

/**
 * 모든 프로세스를 windowMs 간격으로 두 번 본다.
 * Windows 는 PowerShell 한 번으로 Win32_Process 를 두 번 읽는다 (CPU 시간·시각은 100ns 단위). 그 밖에는 ps 를 두 번 부른다.
 */
async function processSnapshots(windowMs: number): Promise<[IProcessSnapshot, IProcessSnapshot]> {
	if (process.platform === 'win32') {
		const script = [
			'$ErrorActionPreference = "SilentlyContinue"',
			'function Snap($tag) { $t = [DateTime]::UtcNow.Ticks; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ForEach-Object { "$tag $t $($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $([uint64]$_.KernelModeTime + [uint64]$_.UserModeTime)" } }',
			`Snap A; Start-Sleep -Milliseconds ${Math.max(200, windowMs)}; Snap B`,
		].join('\n');
		const output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
		const snaps: Record<string, { at: number; rows: Map<number, IProcessRow> }> = {};
		for (const line of output.split(/\r?\n/)) {
			const [tag, ticks, pid, parent, memory, cpu] = line.trim().split(/\s+/);
			if ((tag !== 'A' && tag !== 'B') || !pid) {
				continue;
			}
			const snap = snaps[tag] ??= { at: Number(ticks) / 1e7, rows: new Map() };
			snap.rows.set(Number(pid), { parent: Number(parent), memory: Number(memory) || 0, cpuSeconds: (Number(cpu) || 0) / 1e7 });
		}
		if (!snaps['A'] || !snaps['B']) {
			throw new Error('프로세스 목록을 읽지 못했습니다.');
		}
		return [snaps['A'], snaps['B']];
	}
	const read = async (): Promise<IProcessSnapshot> => {
		const at = Date.now() / 1000;
		const output = await run('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'time=']);
		const rows = new Map<number, IProcessRow>();
		for (const line of output.split('\n')) {
			const [pid, parent, rss, time] = line.trim().split(/\s+/);
			if (!pid || !time) {
				continue;
			}
			// [[일-]시:]분:초
			const [days, clock] = time.includes('-') ? time.split('-') : ['0', time];
			const seconds = clock.split(':').reduce((sum, part) => sum * 60 + (Number(part) || 0), 0) + Number(days) * 86400;
			rows.set(Number(pid), { parent: Number(parent), memory: (Number(rss) || 0) * 1024, cpuSeconds: seconds });
		}
		return { at, rows };
	};
	const first = await read();
	await new Promise(resolve => setTimeout(resolve, windowMs));
	return [first, await read()];
}

/** roots 와 그 자손 프로세스들. 프로세스 번호가 다시 쓰여 고리가 생겨도 멈춘다. */
function descendants(rows: Map<number, IProcessRow>, roots: readonly number[]): Set<number> {
	const children = new Map<number, number[]>();
	for (const [pid, row] of rows) {
		if (pid !== row.parent) {
			children.set(row.parent, [...(children.get(row.parent) ?? []), pid]);
		}
	}
	const found = new Set<number>();
	const stack = roots.filter(pid => rows.has(pid));
	while (stack.length) {
		const pid = stack.pop()!;
		if (found.has(pid)) {
			continue;
		}
		found.add(pid);
		stack.push(...(children.get(pid) ?? []));
	}
	return found;
}

/**
 * 지금 PC 의 CPU·메모리 사용률과, 그 가운데 agentPids 의 프로세스(와 그 자손: 셸, 빌드·시험 같은 도구)가 쓰는 몫을 잰다.
 * CPU 는 약 1초 동안 쓴 비율이다. 메모리는 쓸 수 있는 메모리(Windows 는 사용 가능 메모리)를 뺀 나머지의 비율이다.
 * 프로세스를 읽지 못하면 에이전트 몫 없이 PC 전체만 돌려준다.
 */
export async function measureSystemResources(agentPids: readonly number[] = [], windowMs = 1000): Promise<IResourceSample> {
	const before = cpuTimes();
	let agents: Pick<IResourceSample, 'agentCpu' | 'agentMemory' | 'agents'> = {};
	const totalMemory = os.totalmem();
	const cores = Math.max(1, os.cpus().length);
	if (agentPids.length) {
		try {
			const [first, second] = await processSnapshots(windowMs);
			const tree = descendants(second.rows, agentPids);
			let cpuSeconds = 0;
			let memory = 0;
			for (const pid of tree) {
				const now = second.rows.get(pid)!;
				const then = first.rows.get(pid);
				memory += now.memory;
				// 두 번 본 사이에 새로 뜬 프로세스는 그동안 쓴 시간이 전부다.
				cpuSeconds += Math.max(0, now.cpuSeconds - (then && then.parent === now.parent ? then.cpuSeconds : 0));
			}
			const elapsed = Math.max(0.2, second.at - first.at);
			agents = {
				agentCpu: Math.min(1, cpuSeconds / elapsed / cores),
				agentMemory: totalMemory > 0 ? Math.min(1, memory / totalMemory) : 0,
				agents: agentPids.filter(pid => second.rows.has(pid)).length,
			};
		} catch {
			// 에이전트 몫은 모른 채로 PC 전체만 쓴다.
		}
	}
	// 프로세스를 두 번 보는 동안 CPU 도 함께 잰 것이다. 보지 않았으면 여기서 그만큼 기다려 잰다.
	if (!agents.agents) {
		await new Promise(resolve => setTimeout(resolve, windowMs));
	}
	const after = cpuTimes();
	const total = after.total - before.total;
	const cpu = total > 0 ? 1 - (after.idle - before.idle) / total : 0;
	return {
		cpu: Math.min(1, Math.max(0, cpu)),
		memory: totalMemory > 0 ? Math.min(1, Math.max(0, 1 - os.freemem() / totalMemory)) : 0,
		cores,
		totalMemory,
		...agents,
	};
}
