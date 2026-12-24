// 설정 › 자료 폴더: 세션 자료가 있는 곳과 시험·리뷰 폴더를 연다.

import { FolderOpen, FolderTree } from 'lucide-react';
import { IconButton } from '@ui/components/ui';
import { Section } from '@ui/components/settingsParts';
import { native } from '@ui/lib/engine';
import { useStore } from '@ui/lib/store';
import type { IModuleView } from '../view';

const ROWS = [
	['data', '세션 자료', '대화·일감 기록·첨부·세션 작업 폴더'],
	['tests', '시험 폴더', '일감마다 폴더 하나. 필요 없으면 폴더째 지웁니다'],
	['reviews', '리뷰 폴더', '리뷰마다 폴더 하나. 필요 없으면 폴더째 지웁니다'],
] as const;

function WorkFoldersSection() {
	const folders = useStore(state => state.snapshot?.workFolders);
	return folders ? (
		<Section icon={FolderTree} title="자료 폴더">
			<div className="space-y-3 text-[12.5px]">
				{ROWS.map(([key, title, help]) => (
					<div key={key} className="flex items-center gap-3">
						<div className="min-w-0 flex-1">
							<div>{title} <span className="text-faint">({help})</span></div>
							<div className="selectable truncate text-[11.5px] text-muted">{folders[key]}</div>
						</div>
						{native && <IconButton icon={FolderOpen} label={`${title} 열기`} onClick={() => void native?.openPath(folders[key])} />}
					</div>
				))}
			</div>
		</Section>
	) : null;
}

export default { settings: { order: 75, Section: WorkFoldersSection } } satisfies IModuleView as IModuleView;
