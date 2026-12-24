// 완료 보고에 결과 화면이 없으면 한 번 더 달라고 한다.

import { IReportFile } from '../../core/sessionHub/common/reportFiles.js';
import { evidenceText, isResultFile, saysNoScreen } from '../../core/sessionHub/common/taskDuty.js';
import { IRuntime } from '../../core/sessionHub/node/hubShared.js';
import { HubModule, IHubServices } from '../../core/sessionHub/node/hubModule.js';

type EvidenceService = IHubServices['evidence'];

export class EvidenceModule extends HubModule implements EvidenceService {
	/** 더 달라고 한 차례가 도는 동안 떼면, 그 차례의 «화면 없음» 한 줄만 완료 보고로 나가고 앞서 한 일이 묻힌다. */
	override busy(): string | undefined {
		return [...this.hub.runtimes.values()].some(runtime => runtime.evidenceTurn && runtime.state === 'busy') ? '완료 보고에 붙일 결과 화면을 기다리는 세션이 있어 끌 수 없습니다. 답이 온 뒤 다시 끄세요.' : undefined;
	}

	/** 보완 차례의 글이 화면 이야기뿐이면 («화면 없음: …» 한 줄이나 그림뿐) 앞서 기록만 한 완료 보고 뒤에 붙인다. 그대로 알리면 한 일이 묻힌다. */
	withEarlierReport(runtime: IRuntime, text: string): string {
		const rest = text.replace(/!?\[[^\]]*\]\([^)]*\)/g, '').replace(/^[\s>*_-]*화면\s*없음[^\n]*$/gm, '').replace(/[\s*_>-]+/g, '');
		const earlier = !rest ? this.hub.reports.find(report => report.id === runtime.record.work?.reportId && report.kind === 'done') : undefined;
		return earlier ? `${earlier.body ?? earlier.text}\n\n${text}` : text;
	}

	/** 완료 보고에 결과 화면도, 보일 화면이 없다는 말도 없다. 일감마다 한 번만 더 달라고 한다. */
	lacksEvidence(runtime: IRuntime, text: string, files: readonly IReportFile[]): boolean {
		const { issueKey, evidenceAsked } = runtime.record;
		return this.hub.options.askEvidence !== false && evidenceAsked !== issueKey && !files.some(isResultFile) && !saysNoScreen(text);
	}

	/** 결과 화면을 붙여 완료 보고를 다시 쓰게 한다. 넘기지 못하면 앞서 남긴 보고로 일감을 끝내고 false. */
	async askEvidence(runtime: IRuntime): Promise<boolean> {
		const issueKey = runtime.record.issueKey!;
		runtime.record.evidenceAsked = issueKey;
		await this.hub.notice(runtime, 'info', '완료 보고에 결과 화면이 없어 한 번 더 달라고 했습니다.');
		try {
			this.hub.sendInPlace(runtime, evidenceText(this.hub.taskLabel(issueKey)), [], '완료 보고에 결과 화면 붙이기');
			runtime.evidenceTurn = true;
			return true;
		} catch (error) {
			this.hub.options.log(`결과 화면 요청 실패: ${error}`);
			this.hub.closeTask(runtime);
			return false;
		}
	}
}
