// 시험 자료와 리뷰 자료를 자료 폴더의 tests·reviews 아래에 이름 붙인 폴더로 모으게 한다.

import * as fs from 'fs';
import { dirname, join } from 'path';
import { IRuntime } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

/** Windows 가 받지 않는 글자를 뺀 폴더 이름. */
function folderName(name: string): string {
	return name.replace(/[\\/:*?"<>|\s\x00-\x1f]+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '') || '이름 없음';
}

export class WorkFoldersModule extends HubModule {
	private readonly data = dirname(this.hub.options.dataDir);
	private readonly tests = join(this.data, 'tests');
	private readonly reviews = join(this.data, 'reviews');

	override start(): void { this.agentFolders(); }
	override snapshot() { return { workFolders: { data: this.data, tests: this.tests, reviews: this.reviews } }; }

	/** 사용자가 폴더째 지웠어도 다시 만들어 둔다. */
	override agentFolders(): string[] {
		return [this.tests, this.reviews].filter(folder => {
			try {
				fs.mkdirSync(folder, { recursive: true });
				return true;
			} catch (error) {
				this.hub.options.log(`시험·리뷰 폴더를 만들지 못했습니다: ${error}`);
				return false;
			}
		});
	}

	override instructions({ record }: IRuntime): string[] {
		const reviewer = record.reviewer ? record : record.helperOf ? this.hub.runtimes.get(record.helperOf)?.record : undefined;
		const review = reviewer?.reviewer ? join(this.reviews, folderName(reviewer.name)) : this.reviews;
		return [
			'', '나중에 지울 자료는 아래 자리에 이름 붙인 폴더를 만들어 모으세요. 작업 폴더·임시 폴더(TEMP)·AppData 에 흩어 두지 않습니다.',
			`- 시험 자료(시험용 사본·프로필·자료, 확인용 빌드와 로그): ${join(this.tests, '<일감 번호나 이름>')}`,
			`- 리뷰 자료(리뷰용 사본·작업 트리와 그 부산물): ${join(review, '<리뷰 이름>')}`,
			'- 프로젝트가 시험 자료 자리를 따로 정해 두었으면 그 규칙을 따릅니다. 남길 결과물(소스·문서·보고에 붙이는 화면)은 여기에 두지 않습니다.',
		];
	}
}
