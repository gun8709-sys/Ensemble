// 화면이 있는 기능. 여기에 없는 기능은 엔진에서만 일하거나, 본 화면의 단추가 켜져 있는지만 본다 (lib/modules).

import type { IModuleView } from './view';
import dispatch from './dispatch/view';
import helpers from './helpers/view';
import quickAnswer from './quick-answer/view';
import bus from './bus/view';
import resume from './resume/view';
import idleCleanup from './idle-cleanup/view';
import workFolders from './work-folders/view';
import dataCleanup from './data-cleanup/view';
import usageRouting from './usage-routing/view';
import economy from './economy/view';
import style from './style/view';
import cliUpdate from './cli-update/view';
import modelViewer from './model-viewer/view';
import mediaFeedback from './media-feedback/view';
import desktopNotice from './desktop-notice/view';
import mobile from './mobile/view';
import resources from './resources/view';
import update from './update/view';

export const MODULE_VIEWS: Readonly<Record<string, IModuleView>> = {
	dispatch,
	helpers,
	'quick-answer': quickAnswer,
	bus,
	resume,
	'idle-cleanup': idleCleanup,
	'work-folders': workFolders,
	'data-cleanup': dataCleanup,
	'usage-routing': usageRouting,
	economy,
	style,
	'cli-update': cliUpdate,
	'model-viewer': modelViewer,
	'media-feedback': mediaFeedback,
	'desktop-notice': desktopNotice,
	mobile,
	resources,
	update,
};
