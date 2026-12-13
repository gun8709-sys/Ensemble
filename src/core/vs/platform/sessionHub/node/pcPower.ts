/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';

// 휴대폰에서 이 PC 를 끄거나 절전·다시 켜기(재부팅). Windows 만 된다.
// 끄기·다시 켜기는 바로 하지 않고 1분 뒤로 걸어 두어, 휴대폰이나 PC 에서 취소할 수 있다 (shutdown /a).
// 끄기는 빠른 시작(하이브리드 종료) 없이 완전히 끈다. 그래야 휴대폰의 "PC 켜기"(Wake-on-LAN)가 잘 깨운다.

export type PcPowerAction = 'shutdown' | 'sleep' | 'reboot' | 'cancel';

export const PC_POWER_ACTIONS: readonly PcPowerAction[] = ['shutdown', 'sleep', 'reboot', 'cancel'];

/** 끄기·다시 켜기를 걸어 두는 시간(초). */
export const PC_POWER_DELAY_SECONDS = 60;

export interface IPcPowerControl {
	/** 걸어 둔 끄기·다시 켜기가 일어날 시각 (취소하면 없음). */
	readonly scheduled: { readonly action: 'shutdown' | 'reboot'; readonly at: number } | undefined;
	run(action: PcPowerAction): Promise<void>;
}

/** shutdown.exe 의 끝 코드: 이미 끄기·다시 켜기가 걸려 있음. */
const ALREADY_SCHEDULED = 1190;

/** 명령을 부른다. 오류 글은 OEM 코드페이지(한국어 Windows 는 CP949)라 깨지므로 끝 코드로 정해 둔 한국어를 쓴다. */
function exec(file: string, args: readonly string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		cp.execFile(file, args, { windowsHide: true, timeout: 15_000 }, error => {
			if (!error) {
				return resolve();
			}
			const code: unknown = (error as { code?: unknown }).code;
			reject(new Error(code === ALREADY_SCHEDULED ? '이미 끄기·다시 켜기가 걸려 있습니다. 취소한 뒤 다시 하세요.'
				: typeof code === 'number' ? `명령이 실패했습니다 (코드 ${code}).` : '명령을 부르지 못했습니다.'));
		});
	});
}

/** Windows 의 shutdown·절전 명령으로 전원을 다룬다. */
export class WindowsPcPower implements IPcPowerControl {

	private pending: { action: 'shutdown' | 'reboot'; at: number } | undefined;

	constructor(private readonly log: (message: string) => void) { }

	get scheduled(): { readonly action: 'shutdown' | 'reboot'; readonly at: number } | undefined {
		return this.pending && this.pending.at > Date.now() ? this.pending : undefined;
	}

	async run(action: PcPowerAction): Promise<void> {
		if (process.platform !== 'win32') {
			throw new Error('PC 전원은 Windows 에서만 다룰 수 있습니다.');
		}
		const comment = '휴대폰 앙상블에서 요청했습니다. 취소하려면 휴대폰 메뉴나 명령 프롬프트의 shutdown /a 를 쓰세요.';
		switch (action) {
			case 'shutdown':
			case 'reboot':
				await exec('shutdown.exe', [action === 'shutdown' ? '/s' : '/r', '/t', String(PC_POWER_DELAY_SECONDS), '/c', comment]);
				this.pending = { action, at: Date.now() + PC_POWER_DELAY_SECONDS * 1000 };
				this.log(`휴대폰에서 PC ${action === 'shutdown' ? '끄기' : '다시 켜기'}를 걸었습니다 (${PC_POWER_DELAY_SECONDS}초 뒤).`);
				return;
			case 'cancel':
				// 걸어 둔 것이 없으면 shutdown /a 가 실패한다. 그래도 취소된 상태라 괜찮다.
				await exec('shutdown.exe', ['/a']).catch(() => undefined);
				this.pending = undefined;
				this.log('휴대폰에서 PC 끄기·다시 켜기를 취소했습니다.');
				return;
			case 'sleep':
				// 응답이 휴대폰에 닿도록 몇 초 뒤 절전한다. 최대 절전이 켜져 있어도 절전(S3)으로 들어가게 SetSuspendState('Suspend').
				this.log('휴대폰에서 PC 절전을 요청했습니다.');
				cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
					'Start-Sleep -Seconds 5; Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)'],
				{ windowsHide: true, detached: true, stdio: 'ignore' })
					.on('error', error => this.log(`절전 명령을 시작하지 못했습니다: ${error.message}`))
					.unref();
				return;
		}
	}
}
