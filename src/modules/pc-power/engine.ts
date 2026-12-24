// 휴대폰 메뉴에서 이 PC 를 끄거나 절전·다시 켜기를 한다.

import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';
import { PcPowerAction, WindowsPcPower } from '../../core/sessionHub/node/pcPower.js';

type PcPowerService = IHubServices['pc-power'];

export class PcPowerModule extends HubModule implements PcPowerService {

	private readonly power = new WindowsPcPower(this.hub.options.log);

	override busy(): string | undefined {
		return this.power.scheduled ? 'PC 끄기·다시 켜기를 걸어 두어 끌 수 없습니다. 휴대폰에서 취소한 뒤 다시 끄세요.' : undefined;
	}

	get scheduled() { return this.power.scheduled; }
	run(action: PcPowerAction): Promise<void> { return this.power.run(action); }
}
