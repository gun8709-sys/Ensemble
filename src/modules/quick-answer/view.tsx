// 설정 › 세션: 바로 답 받기를 기본으로.

import { Zap } from 'lucide-react';
import { setQuickReplyDefault, useQuickReplyDefault } from '@ui/lib/quickReply';
import { Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

function QuickReplyRow() {
	const quickReply = useQuickReplyDefault();
	return (
		<div className="flex items-center gap-3">
			<Zap size={15} className="text-accent" />
			<div className="flex-1">
				<div>바로 답 받기를 기본으로 사용</div>
				<div className="text-faint">작업 중 Enter를 누르면 하던 일을 계속하면서 답합니다. 첨부 파일이 있으면 작업 뒤에 읽습니다.</div>
			</div>
			<Toggle on={quickReply} onChange={setQuickReplyDefault} label="바로 답 받기를 기본으로 사용" />
		</div>
	);
}

export default { session: { order: 10, Row: QuickReplyRow } } satisfies IModuleView as IModuleView;
