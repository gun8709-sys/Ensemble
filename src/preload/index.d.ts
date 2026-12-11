import type { IEnsembleBridge } from '../shared/protocol';

declare global {
	interface Window {
		/** PC 창에서만 있다. 휴대폰에서는 없고 HTTP 로 엔진과 이야기한다. */
		readonly ensemble?: IEnsembleBridge;
	}
}

export { };
