// 설정 › 세션: 끝난 도우미의 대화 원본 정리.

import { useState } from 'react';
import { attempt, toast } from '@ui/lib/store';
import { hub, transport } from '@ui/lib/engine';
import { confirmAction } from '@ui/components/Prompt';
import type { IModuleView } from '../view';

function HelperHistoryCleanupRow() {
	const [progress, setProgress] = useState('');
	const keep = '본 세션의 대화 합본과 첨부 파일, 일감, 작업 폴더는 그대로 남습니다.';
	const cleanup = async () => {
		setProgress('조회 중…');
		try {
			const preview = await attempt(hub.helperHistoryCleanup(false), '도우미 대화 원본을 조회하지 못했습니다');
			if (!preview) { return; }
			if (!preview.count) {
				toast('정리할 도우미 대화 원본이 없습니다');
				return;
			}
			if (!await confirmAction('도우미 대화 원본 정리', `완료된 도우미의 중복 대화 원본 ${preview.count}건을 삭제할까요? ${keep}`, '삭제', true)) { return; }
			setProgress('정리 중…');
			const result = await attempt(hub.helperHistoryCleanup(true), '도우미 대화 원본을 정리하지 못했습니다');
			if (!result) { return; }
			if (result.removed < result.count) {
				toast(`도우미 대화 원본 ${result.count}건 중 ${result.removed}건만 삭제했습니다`, 'error');
			} else {
				toast(result.removed ? `도우미 대화 원본 ${result.removed}건을 삭제했습니다` : '정리할 도우미 대화 원본이 없습니다', 'ok');
			}
		} finally {
			setProgress('');
		}
	};
	return (
		<div className="flex items-center gap-3">
			<div className="flex-1">
				<div>완료된 도우미의 중복 대화 원본 정리</div>
				<div className="text-faint">{keep}</div>
			</div>
			<button type="button" disabled={!!progress} onClick={() => void cleanup()} className="h-8 shrink-0 rounded-lg border border-line px-3 hover:bg-sunken disabled:opacity-50">
				{progress || '정리 대상 확인'}
			</button>
		</div>
	);
}

export default { session: { order: 30, Row: () => transport.local ? <HelperHistoryCleanupRow /> : null } } satisfies IModuleView as IModuleView;
