// 엔진에서 돌리는 기능. 여기에 없는 기능은 화면만 있는 기능이다.

import type { IModuleDefinition } from '../core/sessionHub/node/moduleHost.js';
import { HubModule } from '../core/sessionHub/node/hubModule.js';
import type { SessionHubCore } from '../core/sessionHub/node/sessionHubService.js';
import type { IAppContext } from './app.js';
import { MODULE_MANIFESTS } from './manifests.js';
import { DispatchModule } from './dispatch/engine.js';
import { BroadcastModule } from './broadcast/engine.js';
import { HelpersModule } from './helpers/engine.js';
import { ReviewerModule } from './reviewer/engine.js';
import { TaskPushModule } from './task-push/engine.js';
import { QuickAnswerModule } from './quick-answer/engine.js';
import { ProgressReportModule } from './progress-report/engine.js';
import { BusModule } from './bus/engine.js';
import { DutyModule } from './duty/engine.js';
import { EvidenceModule } from './evidence/engine.js';
import { ResumeModule } from './resume/engine.js';
import { AutoCompactModule } from './auto-compact/engine.js';
import { IdleCleanupModule } from './idle-cleanup/engine.js';
import { DataCleanupModule } from './data-cleanup/engine.js';
import { AudioListenModule } from './audio-listen/engine.js';
import { WorkFoldersModule } from './work-folders/engine.js';
import { UsageRoutingModule } from './usage-routing/engine.js';
import { EconomyModule } from './economy/engine.js';
import { StyleModule } from './style/engine.js';
import { CliUpdateModule } from './cli-update/engine.js';
import { SearchModule } from './search/engine.js';
import { ModelViewerModule } from './model-viewer/engine.js';
import { ResourcesModule } from './resources/engine.js';
import { MobileModule } from './mobile/engine.js';
import { PcPowerModule } from './pc-power/engine.js';
import { UpdateModule } from './update/engine.js';

type Create = (hub: SessionHubCore) => HubModule;

/** 세션 허브만 있으면 도는 기능. */
const HUB_MODULES: Readonly<Record<string, Create>> = {
	dispatch: hub => new DispatchModule(hub),
	broadcast: hub => new BroadcastModule(hub),
	helpers: hub => new HelpersModule(hub),
	reviewer: hub => new ReviewerModule(hub),
	'task-push': hub => new TaskPushModule(hub),
	'quick-answer': hub => new QuickAnswerModule(hub),
	'progress-report': hub => new ProgressReportModule(hub),
	bus: hub => new BusModule(hub),
	duty: hub => new DutyModule(hub),
	evidence: hub => new EvidenceModule(hub),
	resume: hub => new ResumeModule(hub),
	'auto-compact': hub => new AutoCompactModule(hub),
	'idle-cleanup': hub => new IdleCleanupModule(hub),
	'audio-listen': hub => new AudioListenModule(hub),
	'work-folders': hub => new WorkFoldersModule(hub),
	'data-cleanup': hub => new DataCleanupModule(hub),
	'usage-routing': hub => new UsageRoutingModule(hub),
	economy: hub => new EconomyModule(hub),
	style: hub => new StyleModule(hub),
	'cli-update': hub => new CliUpdateModule(hub),
	search: hub => new SearchModule(hub),
	'model-viewer': hub => new ModelViewerModule(hub),
	resources: hub => new ResourcesModule(hub),
};

/** 앱(창·설치 폴더·메인 프로세스)이 있어야 도는 기능. */
const appModules = (app: IAppContext): Readonly<Record<string, Create>> => ({
	mobile: hub => new MobileModule(hub, app),
	'pc-power': hub => new PcPowerModule(hub),
	update: hub => new UpdateModule(hub, app),
});

/** 붙일 기능 전부. app 을 주지 않으면(시험) 앱이 있어야 도는 기능은 이름만 있고 하는 일이 없다. */
export function moduleDefinitions(app?: IAppContext): IModuleDefinition[] {
	const engines = { ...HUB_MODULES, ...(app && appModules(app)) };
	return MODULE_MANIFESTS.map(manifest => ({ manifest, create: engines[manifest.id] ?? (hub => new HubModule(hub)) }));
}
