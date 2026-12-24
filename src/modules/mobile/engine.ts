// 휴대폰에서 앙상블을 보고 지시하게 한다 (같은 망·Tailscale·NAS 중계).

import * as os from 'os';
import { dirname, join } from 'path';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';
import { MobileConnectCore } from '../../core/sessionHub/node/mobileConnectService.js';
import type { SessionHubCore } from '../../core/sessionHub/node/sessionHubService.js';
import type { IAppContext } from '../app.js';

type MobileService = IHubServices['mobile'];

export class MobileModule extends HubModule implements MobileService {

	private core: MobileConnectCore | undefined;

	constructor(hub: SessionHubCore, private readonly app: IAppContext) {
		super(hub);
	}

	override get api(): object { return this.core!; }

	override start(): void {
		const { hub, app } = this;
		const update = () => {
			const service = hub.use('update');
			if (!service) {
				throw new Error('앙상블 업데이트 기능이 꺼져 있습니다. PC 앙상블의 설정 › 기능에서 켜세요.');
			}
			return service;
		};
		const power = () => hub.use('pc-power');
		const localPatches = app.env['ENSEMBLE_LOCAL_PATCH_DIR'];
		const core = this.core = new MobileConnectCore({
			dataDir: join(app.hubData, 'mobile'),
			webRoot: join(app.appRoot, 'resources', 'ensemble-mobile'),
			attachmentsDir: join(app.hubData, 'attachments'),
			// 개발 PC 에서는 pnpm mobile:apk 가 만든 APK 를 휴대폰에 알린다(.build/pc 옆의 .build/mobile).
			mobileApk: app.env['ENSEMBLE_MOBILE_APK'] || (localPatches ? join(dirname(localPatches), 'mobile', 'Ensemble.apk') : undefined),
			hub: hub.service,
			computerName: app.env['COMPUTERNAME'] || os.hostname() || 'PC',
			version: app.version,
			treatLoopbackAsRelayed: true,
			// 휴대폰 메뉴에서 PC 앙상블 새 버전을 확인·적용하고 다시 시작한다.
			pc: {
				getStatus: async () => update().getStatus(),
				check: async () => update().check(),
				apply: async () => update().apply(),
				restart: () => app.restart(),
			},
			// 휴대폰 메뉴에서 이 PC 를 끄기·절전·다시 켜기. 켜고 끄는 기능이라 부를 때마다 본다.
			get power() { return power(); },
			log: hub.options.log,
		});
		let relayWasConnected = false;
		core.onStatus(status => {
			app.emit('mobile', status);
			// 중계가 새로 연결되면(= 이 PC 가 등록돼 있음) 못 했던 업데이트 확인을 바로 한다.
			const connected = status.relay.state === '연결됨';
			if (connected && !relayWasConnected) {
				hub.use('update')?.relayConnected();
			}
			relayWasConnected = connected;
		});
		// 켜자마자 창의 휴대폰 구역이 상태를 그리게 한다.
		void core.getStatus().then(status => app.emit('mobile', status), () => undefined);
	}

	override stop(): void { this.app.emit('mobile', undefined); }
	override dispose(): void { this.core?.dispose(); }

	relaySettings() { return this.core!.getRelaySettings(); }
	relayState() { return this.core!.getRelayState(); }
	pcChanged(): void { this.core?.pcChanged(); }
}
