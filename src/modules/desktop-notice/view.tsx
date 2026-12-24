// Windows 알림으로 알리기.

import { useEffect } from 'react';
import type { ISessionReport } from '@core/sessionHub';
import { native } from '@ui/lib/engine';
import { oneLine } from '@ui/lib/format';
import { onReport } from '@ui/lib/store';
import type { IModuleView } from '../view';

/** 운영체제 알림으로 알리는 보고와 그 이름. */
const NOTIFIED: Partial<Record<ISessionReport['kind'], string>> = { done: '완료 보고', progress: '진행 보고', failed: '멈춤', question: '질문' };

/** 창을 보고 있지 않을 때 끝난 일·요청한 진행 보고·질문을 운영체제 알림으로 알린다. 알리지 않는 기록(quiet)은 store 가 거른다. */
function DesktopNotice(): null {
	useEffect(() => onReport(report => {
		if (!native || (document.visibilityState === 'visible' && document.hasFocus())) {
			return;
		}
		const kind = NOTIFIED[report.kind];
		if (kind) {
			const title = `${report.sessionName ?? '앙상블'} · ${kind}`;
			native.notify(title, oneLine(report.text.replace(/[#*`>_]/g, ''), 160));
		}
	}), []);
	return null;
}

export default { Host: DesktopNotice } satisfies IModuleView as IModuleView;
