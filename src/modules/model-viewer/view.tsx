// 3D 모델 보기 창과, 파일을 바로 여는 길 (창에 끌어 놓기·관리창 단추).

import { Box } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isMediaFeedbackOpen } from '@ui/components/MediaFeedback';
import { ModelViewerHost, openModelViewer } from '@ui/components/ModelViewer';
import { IconButton } from '@ui/components/ui';
import { native } from '@ui/lib/engine';
import { isModelPath } from '@ui/lib/localFiles';
import { toast } from '@ui/lib/store';
import type { IModuleView } from '../view';

const KINDS = 'glb·fbx·obj';

/** 고르거나 끌어 놓은 파일 가운데 첫 모델을 연다. */
function openFiles(files: readonly File[]): void {
	const models = files.filter(file => isModelPath(file.name));
	const [model] = models;
	const path = model && native?.pathForFile?.(model);
	if (path) {
		openModelViewer(path);
		if (models.length > 1) {
			toast(`3D 파일 ${models.length}개 가운데 ${model.name} 만 열었습니다`);
		}
	} else {
		toast(model ? '파일이 PC 어디에 있는지 알 수 없습니다. 폴더에 저장한 뒤 여세요' : `3D 로 열 수 있는 파일은 ${KINDS} 입니다`, 'error');
	}
}

/** 끄는 동안에는 파일 이름을 알 수 없다. 3D 파일은 종류가 비어 있거나 model/ 이라, 그림·영상·문서처럼 종류를 아는 것은 거른다. */
function mayBeModel(event: DragEvent): boolean {
	return [...event.dataTransfer?.items ?? []].some(item => item.kind === 'file' && (!item.type || item.type.startsWith('model/')));
}

/** 입력창이 아닌 곳에 놓은 3D 파일을 바로 연다. 입력창은 먼저 받아(preventDefault) 첨부로 붙인다. */
function useModelDrop(): boolean {
	const [over, setOver] = useState(false);
	useEffect(() => {
		const takes = (event: DragEvent) => !event.defaultPrevented && !isMediaFeedbackOpen() && mayBeModel(event);
		const onOver = (event: DragEvent) => {
			const mine = takes(event);
			if (mine) {
				event.preventDefault();
				event.dataTransfer!.dropEffect = 'copy';
			}
			setOver(mine);
		};
		const onLeave = (event: DragEvent) => {
			if (!event.relatedTarget) {
				setOver(false);
			}
		};
		const onDrop = (event: DragEvent) => {
			setOver(false);
			if (takes(event)) {
				event.preventDefault();
				openFiles([...event.dataTransfer!.files]);
			}
		};
		window.addEventListener('dragover', onOver);
		window.addEventListener('dragleave', onLeave);
		window.addEventListener('drop', onDrop);
		return () => {
			window.removeEventListener('dragover', onOver);
			window.removeEventListener('dragleave', onLeave);
			window.removeEventListener('drop', onDrop);
		};
	}, []);
	return over;
}

function Host() {
	const over = useModelDrop();
	return (
		<>
			<ModelViewerHost />
			{over && (
				<div className="pointer-events-none fixed inset-2 z-[85] flex items-center justify-center rounded-2xl border-2 border-dashed border-accent">
					<span className="flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2.5 text-[13px] text-fg shadow-lg"><Box size={16} className="text-accent" />놓으면 3D 로 열기 ({KINDS}) · 입력창에 놓으면 첨부</span>
				</div>
			)}
		</>
	);
}

function OpenButton() {
	const input = useRef<HTMLInputElement>(null);
	return (
		<>
			<IconButton icon={Box} label={`3D 모델 열기 · ${KINDS} (창에 끌어 놓아도 열립니다)`} onClick={() => input.current?.click()} />
			<input ref={input} type="file" accept=".glb,.fbx,.obj" hidden onChange={event => {
				openFiles([...event.target.files ?? []]);
				event.target.value = ''; // 같은 파일을 다시 골라도 열리게 한다.
			}} />
		</>
	);
}

export default { Host, centerAction: OpenButton } satisfies IModuleView as IModuleView;
