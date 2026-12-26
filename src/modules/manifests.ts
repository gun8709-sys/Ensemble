// 앙상블의 기능 목록. 설정 › 기능에 이 순서로 나온다.
// 기능을 더할 때: src/modules/<id>/ 폴더에 manifest.ts 를 두고 여기에 한 줄, 엔진에서 하는 일이 있으면 engine.ts 와 engines.ts 에,
// 화면이 있으면 view.tsx 와 views.ts 에 한 줄씩 더한다. 뺄 때는 폴더와 그 줄들을 지운다.

import type { IModuleManifest } from '../core/sessionHub/common/modules.js';
import dispatch from './dispatch/manifest.js';
import broadcast from './broadcast/manifest.js';
import helpers from './helpers/manifest.js';
import reviewer from './reviewer/manifest.js';
import taskPush from './task-push/manifest.js';
import quickAnswer from './quick-answer/manifest.js';
import progressReport from './progress-report/manifest.js';
import bus from './bus/manifest.js';
import duty from './duty/manifest.js';
import evidence from './evidence/manifest.js';
import resume from './resume/manifest.js';
import autoCompact from './auto-compact/manifest.js';
import idleCleanup from './idle-cleanup/manifest.js';
import dataCleanup from './data-cleanup/manifest.js';
import audioListen from './audio-listen/manifest.js';
import workFolders from './work-folders/manifest.js';
import usageRouting from './usage-routing/manifest.js';
import economy from './economy/manifest.js';
import style from './style/manifest.js';
import cliUpdate from './cli-update/manifest.js';
import search from './search/manifest.js';
import modelViewer from './model-viewer/manifest.js';
import mediaFeedback from './media-feedback/manifest.js';
import desktopNotice from './desktop-notice/manifest.js';
import mobile from './mobile/manifest.js';
import resources from './resources/manifest.js';
import pcPower from './pc-power/manifest.js';
import update from './update/manifest.js';

export const MODULE_MANIFESTS: readonly IModuleManifest[] = [
	dispatch,
	broadcast,
	helpers,
	reviewer,
	taskPush,
	quickAnswer,
	progressReport,
	bus,
	duty,
	evidence,
	resume,
	autoCompact,
	idleCleanup,
	workFolders,
	audioListen,
	dataCleanup,
	usageRouting,
	economy,
	style,
	cliUpdate,
	search,
	modelViewer,
	mediaFeedback,
	desktopNotice,
	mobile,
	resources,
	pcPower,
	update,
];
