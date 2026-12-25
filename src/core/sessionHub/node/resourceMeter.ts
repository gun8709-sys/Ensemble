// PC 리소스를 몇 초마다 잰다. CPU·메모리는 Node 로, GPU·디스크·네트워크는 Windows 성능 카운터(PDH)로 잰다.
// 카운터는 PowerShell 하나를 띄워 두고 계속 읽는다. 잴 때마다 새로 띄우면 재는 일이 CPU 를 쓴다.

import { ChildProcess, spawn } from 'child_process';
import * as os from 'os';
import { IResourceUsage, smoothUsage } from '../common/resourceUsage.js';

/** 리소스를 재는 것. 시험은 모의로 바꿔 끼운다. */
export interface IResourceMeter {
	/** 재기 시작한다. 이미 재고 있으면 그대로 둔다. */
	start(onSample: (usage: IResourceUsage) => void): void;
	stop(): void;
}

const SAMPLE_MS = 3000;
/** 카운터를 읽지 못했을 때 다시 해 보는 간격. */
const RETRY_MS = 5 * 60_000;

/** 카운터가 한 번에 알려 주는 것. 없는 값은 잴 수 없는 것이다. */
type Counters = Pick<IResourceUsage, 'gpu' | 'disk' | 'network'>;

/**
 * 영어 이름으로 카운터를 여는 PdhAddEnglishCounter 를 쓴다 (한글 Windows 는 카운터 이름이 한글이라 Get-Counter 로는 갈린다).
 * 한 줄에 JSON 하나씩 쓰고, 읽는 쪽이 사라져 쓰지 못하면 끝난다.
 */
const COUNTER_SOURCE = String.raw`
using System; using System.Collections.Generic; using System.Globalization; using System.Runtime.InteropServices; using System.Threading;
public static class EnsembleMeter {
	[DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
	[DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
	[DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
	[DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr buffer);
	[StructLayout(LayoutKind.Sequential)] struct Item { public IntPtr Name; public uint Status; public double Value; }
	static IntPtr query;
	static IntPtr Add(string path) { IntPtr counter; return PdhAddEnglishCounterW(query, path, IntPtr.Zero, out counter) == 0 ? counter : IntPtr.Zero; }
	static List<KeyValuePair<string, double>> Read(IntPtr counter) {
		var list = new List<KeyValuePair<string, double>>();
		if (counter == IntPtr.Zero) return list;
		uint size = 0, count;
		PdhGetFormattedCounterArrayW(counter, 0x8200, ref size, out count, IntPtr.Zero);
		if (size == 0) return list;
		IntPtr buffer = Marshal.AllocHGlobal((int)size);
		try {
			if (PdhGetFormattedCounterArrayW(counter, 0x8200, ref size, out count, buffer) != 0) return list;
			int step = Marshal.SizeOf(typeof(Item));
			for (int i = 0; i < count; i++) {
				var item = (Item)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64() + (long)i * step), typeof(Item));
				if (item.Status <= 1) list.Add(new KeyValuePair<string, double>(Marshal.PtrToStringUni(item.Name), item.Value));
			}
		} finally { Marshal.FreeHGlobal(buffer); }
		return list;
	}
	static string N(double value) { return Math.Round(value, 1).ToString("0.#", CultureInfo.InvariantCulture); }
	public static void Run(int every, double gpuTotal) {
		if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0) return;
		IntPtr gpu = Add(@"\GPU Engine(*)\Utilization Percentage"), vram = Add(@"\GPU Adapter Memory(*)\Dedicated Usage");
		IntPtr idle = Add(@"\PhysicalDisk(*)\% Idle Time"), read = Add(@"\PhysicalDisk(_Total)\Disk Read Bytes/sec"), write = Add(@"\PhysicalDisk(_Total)\Disk Write Bytes/sec");
		IntPtr got = Add(@"\Network Interface(*)\Bytes Received/sec"), sent = Add(@"\Network Interface(*)\Bytes Sent/sec"), speed = Add(@"\Network Interface(*)\Current Bandwidth");
		PdhCollectQueryData(query);
		while (true) {
			Thread.Sleep(every);
			PdhCollectQueryData(query);
			var parts = new List<string>();
			// 작업 관리자와 같게: 엔진마다 모든 프로세스의 몫을 더하고, 가장 바쁜 엔진을 GPU 사용률로 본다.
			var engines = new Dictionary<string, double>();
			foreach (var item in Read(gpu)) {
				int at = item.Key.IndexOf("luid_", StringComparison.Ordinal);
				string key = at < 0 ? item.Key : item.Key.Substring(at);
				double old; engines.TryGetValue(key, out old); engines[key] = old + item.Value;
			}
			double most = 0; foreach (var value in engines.Values) most = Math.Max(most, value);
			double memory = 0; foreach (var item in Read(vram)) memory = Math.Max(memory, item.Value);
			if (engines.Count > 0) parts.Add("\"gpu\":{\"percent\":" + N(Math.Min(100, most)) + ",\"memoryUsed\":" + N(memory) + (gpuTotal > 0 ? ",\"memoryTotal\":" + N(gpuTotal) : "") + "}");
			double active = -1; foreach (var item in Read(idle)) if (item.Key != "_Total") active = Math.Max(active, 100 - item.Value);
			double reads = 0, writes = 0; foreach (var item in Read(read)) reads = item.Value; foreach (var item in Read(write)) writes = item.Value;
			if (active >= 0) parts.Add("\"disk\":{\"percent\":" + N(Math.Min(100, Math.Max(0, active))) + ",\"read\":" + N(reads) + ",\"write\":" + N(writes) + "}");
			var down = new Dictionary<string, double>(); foreach (var item in Read(got)) down[item.Key] = item.Value;
			var up = new Dictionary<string, double>(); foreach (var item in Read(sent)) up[item.Key] = item.Value;
			double use = -1, rate = 0, d = 0, u = 0;
			foreach (var item in Read(speed)) {
				double a, b; down.TryGetValue(item.Key, out a); up.TryGetValue(item.Key, out b);
				if (item.Value <= 0) continue;
				// 보내기와 받기는 따로 흐르므로 더하지 않고 큰 쪽을 본다.
				double part = Math.Min(100, Math.Max(a, b) * 800 / item.Value);
				if (part > use) { use = part; rate = item.Value; d = a; u = b; }
			}
			if (use >= 0) parts.Add("\"network\":{\"percent\":" + N(use) + ",\"received\":" + N(d) + ",\"sent\":" + N(u) + ",\"speed\":" + N(rate) + "}");
			Console.Out.WriteLine("{" + string.Join(",", parts.ToArray()) + "}");
			Console.Out.Flush();
		}
	}
}`;

const COUNTER_SCRIPT = [
	'$ErrorActionPreference = "Stop"',
	'Add-Type -TypeDefinition $env:ENSEMBLE_METER_SOURCE',
	'$total = 0',
	'try { $total = [double](Get-ItemProperty "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*" -ErrorAction SilentlyContinue | ForEach-Object { $_."HardwareInformation.qwMemorySize" } | Measure-Object -Maximum).Maximum } catch { }',
	`[EnsembleMeter]::Run(${SAMPLE_MS}, $total)`,
].join('\n');

function cpuTimes(): { readonly idle: number; readonly total: number } {
	let idle = 0;
	let total = 0;
	for (const { times } of os.cpus()) {
		idle += times.idle;
		total += times.user + times.nice + times.sys + times.idle + times.irq;
	}
	return { idle, total };
}

export class ResourceMeter implements IResourceMeter {
	private timer: ReturnType<typeof setInterval> | undefined;
	private child: ChildProcess | undefined;
	/** line 은 마지막 줄 그대로, value 는 그 줄에 빠진 것을 바로 앞 줄로 채운 값. */
	private counters: { readonly at: number; readonly line: Counters; readonly value: Counters } | undefined;
	private retryAt = 0;
	private last: IResourceUsage | undefined;

	constructor(private readonly log: (message: string) => void) { }

	start(onSample: (usage: IResourceUsage) => void): void {
		if (this.timer) {
			return;
		}
		this.last = undefined;
		let before = cpuTimes();
		const sample = () => {
			const after = cpuTimes();
			const elapsed = after.total - before.total;
			const cpu = elapsed > 0 ? (1 - (after.idle - before.idle) / elapsed) * 100 : 0;
			before = after;
			this.openCounters();
			const total = os.totalmem();
			const used = Math.max(0, total - os.freemem());
			// 카운터가 멈췄으면 옛 값을 지금 값처럼 보이지 않는다.
			const counters = this.counters && Date.now() - this.counters.at < SAMPLE_MS * 4 ? this.counters.value : {};
			this.last = smoothUsage(this.last, { at: Date.now(), cpu: { percent: cpu, cores: os.cpus().length }, memory: { percent: total ? used / total * 100 : 0, used, total }, ...counters });
			onSample(this.last);
		};
		this.openCounters();
		// 첫 값은 빨리 낸다. 화면과 처음 시작하는 일이 기다린다.
		const first = setTimeout(sample, 500);
		first.unref?.();
		this.timer = setInterval(sample, SAMPLE_MS);
		this.timer.unref?.();
		this.stopFirst = () => clearTimeout(first);
	}

	private stopFirst: () => void = () => { };

	stop(): void {
		this.stopFirst();
		clearInterval(this.timer);
		this.timer = undefined;
		const child = this.child;
		this.child = undefined;
		this.counters = undefined;
		this.retryAt = 0; // 스스로 멈춘 것은 실패가 아니다. 다시 시작하면 바로 잰다.
		child?.kill();
	}

	private openCounters(): void {
		if (this.child || process.platform !== 'win32' || Date.now() < this.retryAt) {
			return;
		}
		this.retryAt = Date.now() + RETRY_MS;
		const failed = (why: string) => this.log(`GPU·디스크·네트워크 사용량을 재지 못했습니다. 잠시 뒤 다시 합니다: ${why}`);
		let child: ChildProcess;
		try {
			child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', COUNTER_SCRIPT], {
				windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ENSEMBLE_METER_SOURCE: COUNTER_SOURCE },
			});
		} catch (error) {
			// 정책이나 백신이 PowerShell 을 막은 PC 에서는 그 자리에서 던진다. CPU·메모리는 그대로 잰다.
			failed((error as Error).message);
			return;
		}
		this.child = child;
		let rest = '';
		let failure = '';
		child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
			const lines = (rest + chunk).split(/\r?\n/);
			rest = lines.pop() ?? '';
			for (const line of lines) {
				try {
					if (line && this.child === child) {
						// 카운터 하나가 한 번 비는 일이 있다. 가장 바쁜 것이 비면 여유가 난 것으로 보여 일이 몰리므로 한 번은 앞 값으로 본다.
						const now = JSON.parse(line) as Counters;
						this.counters = { at: Date.now(), line: now, value: { ...this.counters?.line, ...now } };
					}
				} catch {
					// 잘린 줄은 버린다. 곧 다음 값이 온다.
				}
			}
		});
		child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { failure = (failure + chunk).slice(0, 500); });
		const ended = (why: string) => {
			if (this.child === child) {
				this.child = undefined;
				failed(why);
			}
		};
		child.on('error', error => ended(error.message));
		child.on('exit', code => ended(failure.trim() || `종료 코드 ${code}`));
	}
}
