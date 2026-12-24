// PC 앙상블의 새 버전을 NAS 중계와 개발 폴더(.build/pc)에서 받아 적용한다.
// 앱 바깥 틀이 같으면 일하는 세션이 없을 때 끄지 않고 적용하고, 다르면 다음 시작 때 고른다.

import { join } from 'path';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';
import { PcPatchService } from '../../core/sessionHub/node/pcPatchService.js';
import type { SessionHubCore } from '../../core/sessionHub/node/sessionHubService.js';
import type { IAppContext } from '../app.js';

type UpdateService = IHubServices['update'];

const NO_RELAY = { host: '', lanHost: '', port: 0, secret: '', previousSecret: undefined, enabled: false };

export class UpdateModule extends HubModule implements UpdateService {

	private service: PcPatchService | undefined;

	constructor(hub: SessionHubCore, private readonly app: IAppContext) {
		super(hub);
	}

	override get api(): object { return this.service!; }

	override start(): void {
		const { hub, app } = this;
		const { env, version } = app;
		const service = this.service = new PcPatchService({
			patchesDir: env['ENSEMBLE_PATCHES_DIR'] || join(app.userData, 'patches'),
			current: {
				version,
				build: Number(env['ENSEMBLE_CODE_BUILD']) || 0,
				patched: env['ENSEMBLE_CODE_PATCHED'] === '1',
			},
			baseVersion: env['ENSEMBLE_BASE_SCHEME'] === '2'
				? { version: env['ENSEMBLE_BASE_VERSION'] || version, versionScheme: 2 }
				: env['ENSEMBLE_BASE_VERSION'] || version,
			getRelay: () => hub.use('mobile')?.relaySettings() ?? NO_RELAY,
			relayBlocked: () => {
				const relay = hub.use('mobile')?.relayState();
				if (!relay) {
					return '휴대폰 연결 기능이 꺼져 있어 NAS 에서 확인하지 못합니다. 설정 › 기능에서 켜세요.';
				}
				return relay.connected ? undefined : `NAS 중계에 연결되면 확인합니다. 지금 중계: ${relay.state}${relay.error ? ` — ${relay.error}` : ''}`;
			},
			// 개발 실행·시험 실행(빌드 번호 없음)과 ENSEMBLE_NO_UPDATE=1 에서는 저절로 확인하지 않는다.
			autoCheck: env['ENSEMBLE_NO_UPDATE'] !== '1' && !!Number(env['ENSEMBLE_CODE_BUILD']),
			localDir: env['ENSEMBLE_LOCAL_PATCH_DIR'] || undefined,
			shell: env['ENSEMBLE_SHELL'] || undefined,
			// 메인 프로세스·창이 쓰는 패치 폴더는 새 패치를 받아도 지우지 않는다.
			keep: (env['ENSEMBLE_KEEP_BUILDS'] ?? '').split(',').map(Number).filter(seq => Number.isSafeInteger(seq) && seq > 0),
			busyCount: () => [...hub.runtimes.values()].filter(runtime => hub.sessionState(runtime) === 'busy').length,
			requestApply: seq => app.applyPatch(seq),
			autoApply: true,
			log: hub.options.log,
		});
		service.onStatus(status => {
			app.emit('update', status);
			hub.use('mobile')?.pcChanged();
		});
		void service.getStatus().then(status => app.emit('update', status), () => undefined);
	}

	override stop(): void { this.app.emit('update', undefined); }
	override dispose(): void { this.service?.dispose(); }

	getStatus() { return this.service!.getStatus(); }
	check() { return this.service!.check(); }
	apply() { return this.service!.apply(); }
	relayConnected(): void { this.service?.relayConnected(); }
}
