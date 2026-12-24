// 설정 › 진행 표시와 말투.

import { Brain } from 'lucide-react';
import { attempt, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import { Section, Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

function StyleSection() {
	const value = useStore(state => state.snapshot?.contextOptimization);
	if (!value) {
		return null;
	}
	return (
		<Section icon={Brain} title="컨텍스트 최적화">
			<div className="space-y-3 text-[12.5px]">
				<label className="flex items-center justify-between gap-3">
					진행 표시
					<select value={value.dots ? 'dots' : 'normal'}
						onChange={event => void attempt(hub.setContextOptimization({ dots: event.target.value === 'dots' }))}
						className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
						<option value="dots">점만 표시</option>
						<option value="normal">일반 대화</option>
					</select>
				</label>
				<div className="flex items-center gap-3">
					<div className="flex-1">
						<div>대화 최적화</div>
						<div className="text-faint">켜면 존댓말 없이 핵심만 짧게 답합니다.</div>
					</div>
					<Toggle on={value.concise} onChange={concise => void attempt(hub.setContextOptimization({ concise }))} label="대화 최적화" />
				</div>
				<div className="text-faint">두 설정 모두 다음 요청부터 적용됩니다.</div>
			</div>
		</Section>
	);
}

export default { settings: { order: 30, Section: StyleSection } } satisfies IModuleView as IModuleView;
