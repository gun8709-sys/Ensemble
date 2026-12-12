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

/**
 * 보고 ID 를 남기기 전의 옛 보고 사건은 같은 세션의 완료 보고와 시각으로 잇는다. 보고가 먼저 남고 사건이 곧이어 남으므로
 * 사건보다 MATCH_BEFORE_MS 안쪽 앞이거나 MATCH_AFTER_MS 안쪽 뒤인 보고만 받는다. 원래 짝이 밀려났을 때 그 세션의
 * 다음 차례 보고와 잘못 잇지 않게 좁게 둔다.
 */
const MATCH_BEFORE_MS = 15_000;
const MATCH_AFTER_MS = 3_000;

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
 * 없으면 같은 세션이 사건 바로 전후에 남긴 완료 보고 가운데 가장 가까운 것을 고른다. taken 에 든 보고는 건너뛴다.
 */
export function matchTaskReport(event: ITaskEvent, reports: readonly ISessionReport[], taken?: ReadonlySet<string>): ISessionReport | undefined {
	const id = taskReportId(event);
	if (id) {
		return reports.find(report => report.id === id);
	}
	if (!event.sessionId) {
		return undefined;
	}
	let best: ISessionReport | undefined;
	let bestGap = Infinity;
	for (const report of reports) {
		const lead = event.ts - report.ts;
		const gap = Math.abs(lead);
		if (report.kind === 'done' && report.sessionId === event.sessionId && lead <= MATCH_BEFORE_MS && lead >= -MATCH_AFTER_MS
			&& gap < bestGap && !taken?.has(report.id)) {
			best = report;
			bestGap = gap;
		}
	}
	return best;
}

/**
 * 일감의 보고서: 새것부터, 보고 흐름에서 찾은 보고와 짝지어. 찾지 못한 사건은 report 가 없다.
 * 보고 하나는 사건 하나에만 잇는다. 보고 ID 로 이은 것을 먼저 정하고, 옛 사건은 남은 보고에서 시각으로 찾는다.
 */
export function taskReports(events: readonly ITaskEvent[], reports: readonly ISessionReport[]): { readonly event: ITaskEvent; readonly report: ISessionReport | undefined }[] {
	const items = taskReportEvents(events);
	const taken = new Set<string>();
	const byId = new Map<string, ISessionReport | undefined>();
	for (const event of items) {
		if (taskReportId(event)) {
			const report = matchTaskReport(event, reports);
			byId.set(event.id, report);
			if (report) {
				taken.add(report.id);
			}
		}
	}
	return items.map(event => {
		if (byId.has(event.id)) {
			return { event, report: byId.get(event.id) };
		}
		const report = matchTaskReport(event, reports, taken);
		if (report) {
			taken.add(report.id);
		}
		return { event, report };
	});
}
