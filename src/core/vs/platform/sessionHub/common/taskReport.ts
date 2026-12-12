/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ISessionReport, ITaskEvent } from './sessionHub.js';
import { taskEventActor } from './taskFlow.js';

// 일감의 보고서: 일감 흐름에 남은 보고 사건을 관리창 보고 흐름의 보고(전문·딸린 파일)와 잇는다.
// PC 일감 화면과 휴대폰 일감 화면이 같은 규칙으로 고른다.

/** 보고 흐름의 보고 ID (sessionHubService.addReport 가 짓는 모양). 보고 사건의 근거(evidence)에 들어 있다. */
const REPORT_ID = /^r-[0-9a-z]+-[0-9a-z]+$/;

/** 보고 ID 를 남기기 전의 옛 보고 사건은, 같은 세션이 이 시간 안에 남긴 보고와 잇는다. */
const MATCH_MS = 2 * 60_000;

/** 보고 글 없이 끝난 차례(sessionHubService.noteTurnClosed). 보고서가 아니다. */
const NO_TEXT_SUMMARY = '보고 글 없이 차례를 마침';

/** 보고 사건이 가리키는 보고 ID. 옛 사건이면 없다. */
export function taskReportId(event: ITaskEvent): string | undefined {
	return event.kind === 'report' && event.evidence && REPORT_ID.test(event.evidence) ? event.evidence : undefined;
}

/** 에이전트가 글로 남긴 보고 사건. 새것부터. */
export function taskReportEvents(events: readonly ITaskEvent[]): ITaskEvent[] {
	return events
		.filter(event => event.kind === 'report' && taskEventActor(event) === 'agent' && event.summary !== NO_TEXT_SUMMARY)
		.sort((a, b) => b.ts - a.ts);
}

/**
 * 보고 사건이 가리키는 보고 흐름의 보고. 보고 ID 가 있으면 그것만 찾고(이미 밀려나 지워졌으면 없다),
 * 없으면 같은 세션이 가장 가까운 때에 남긴 완료 보고를 고른다.
 */
export function matchTaskReport(event: ITaskEvent, reports: readonly ISessionReport[]): ISessionReport | undefined {
	const id = taskReportId(event);
	if (id) {
		return reports.find(report => report.id === id);
	}
	if (!event.sessionId) {
		return undefined;
	}
	let best: ISessionReport | undefined;
	let bestGap = MATCH_MS + 1;
	for (const report of reports) {
		const gap = Math.abs(report.ts - event.ts);
		if (report.kind === 'done' && report.sessionId === event.sessionId && gap < bestGap) {
			best = report;
			bestGap = gap;
		}
	}
	return best;
}

/** 일감의 보고서: 새것부터, 보고 흐름에서 찾은 보고와 짝지어. 찾지 못한 사건은 report 가 없다. */
export function taskReports(events: readonly ITaskEvent[], reports: readonly ISessionReport[]): { readonly event: ITaskEvent; readonly report: ISessionReport | undefined }[] {
	return taskReportEvents(events).map(event => ({ event, report: matchTaskReport(event, reports) }));
}
