// 입력창 첨부 (세션 대화 입력창과 관리창 지시 입력창이 함께 쓴다).
// 이미지는 붙여넣기·끌어 놓기로, 아무 파일은 클립 단추·끌어 놓기로 붙인다.
// 경로를 아는 파일은 경로만, 경로가 없는 그림(붙여넣은 캡처 등)은 base64 로 보낸다. 엔진이 받아 세션에 같은 길로 넘긴다.

import { Image as ImageIcon, Paperclip, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { trustedMimeType } from '@core/attachmentTypes';
import type { ISessionAttachment } from '@core/sessionHub';
import { native } from '../lib/engine';
import { basename } from '../lib/format';
import { localImageUrl } from '../lib/localFiles';
import { toast } from '../lib/store';
import { IconButton } from './ui';

/** PC 경로의 파일 첨부. 에이전트가 그림으로 받는 PNG·JPEG·GIF·WebP 만 그림으로 적고 나머지는 일반 파일이다. */
export function attachmentFromPath(path: string): ISessionAttachment {
	return { name: basename(path), mimeType: trustedMimeType({ path }), path };
}

function readImage(file: File): Promise<ISessionAttachment> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const data = String(reader.result).split(',')[1] ?? '';
			// 브라우저가 적은 종류(file.type)를 믿지 않고 내용으로 가린다 (BMP·HEIC 등은 일반 파일로).
			resolve({ name: file.name, mimeType: trustedMimeType({ data }), data });
		};
		reader.onerror = () => reject(reader.error ?? new Error('그림을 읽지 못했습니다'));
		reader.readAsDataURL(file);
	});
}

/** 입력창 첨부 상태와 붙이기 동작 (클립 단추·붙여넣기·끌어 놓기). */
export function useAttachments() {
	const [attachments, setAttachments] = useState<ISessionAttachment[]>([]);
	const [dragging, setDragging] = useState(false);

	const addFiles = useCallback(async (files: readonly File[]) => {
		let skipped = 0;
		for (const file of files) {
			const path = native?.pathForFile?.(file) ?? '';
			if (path) {
				setAttachments(current => [...current, attachmentFromPath(path)]);
			} else if (file.type.startsWith('image/')) {
				const attachment = await readImage(file).catch(() => undefined);
				if (attachment) {
					setAttachments(current => [...current, { ...attachment, name: attachment.name || `붙여넣은 그림 ${current.length + 1}.png` }]);
				}
			} else {
				skipped++;
			}
		}
		if (skipped) {
			toast(`경로를 알 수 없는 파일 ${skipped}개는 붙이지 못했습니다. 클립 단추로 골라 주세요`, 'error');
		}
	}, []);

	const pick = useCallback(() => {
		void native?.pickFiles().then(paths => setAttachments(current => [...current, ...paths.map(attachmentFromPath)]));
	}, []);

	/** 그림·파일을 붙여넣으면 첨부로 받는다. 글만 붙여넣으면 그대로 둔다. */
	const onPaste = useCallback((event: React.ClipboardEvent) => {
		const files = [...event.clipboardData.items].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => !!file);
		if (!files.length) {
			return;
		}
		event.preventDefault();
		void addFiles(files);
	}, [addFiles]);

	const hasFiles = (event: React.DragEvent) => [...event.dataTransfer.types].includes('Files');
	const dropProps = {
		onDragOver: (event: React.DragEvent) => {
			if (!hasFiles(event)) {
				return;
			}
			event.preventDefault();
			event.dataTransfer.dropEffect = 'copy';
			setDragging(true);
		},
		onDragLeave: (event: React.DragEvent) => {
			if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
				setDragging(false);
			}
		},
		onDrop: (event: React.DragEvent) => {
			setDragging(false);
			if (!hasFiles(event)) {
				return;
			}
			event.preventDefault();
			void addFiles([...event.dataTransfer.files]);
		},
	};

	return {
		attachments,
		setAttachments,
		remove: (index: number) => setAttachments(current => current.filter((_, i) => i !== index)),
		clear: () => setAttachments([]),
		pick,
		onPaste,
		dropProps,
		dragging,
	};
}

/** 붙인 첨부 목록. 이미지는 작은 그림, 파일은 이름으로 보이고 X 로 뺀다. */
export function AttachmentStrip({ attachments, onRemove }: { attachments: readonly ISessionAttachment[]; onRemove: (index: number) => void }) {
	if (!attachments.length) {
		return null;
	}
	return (
		<div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
			{attachments.map((attachment, index) => (
				<span key={index} className="group/att relative inline-flex items-center gap-1 rounded-lg bg-sunken py-1 pl-1.5 pr-6 text-[11.5px] text-muted">
					{attachment.data && attachment.mimeType.startsWith('image/')
						? <img src={`data:${attachment.mimeType};base64,${attachment.data}`} alt="" className="h-8 w-8 rounded object-cover" />
						: attachment.mimeType.startsWith('image/') && localImageUrl(attachment.path)
							? <img src={localImageUrl(attachment.path)} alt="" className="h-8 w-8 rounded object-cover" />
							: attachment.mimeType.startsWith('image/') ? <ImageIcon size={12} /> : <Paperclip size={12} />}
					<span className="max-w-40 truncate">{attachment.name}</span>
					<button type="button" onClick={() => onRemove(index)} className="absolute right-1 text-faint hover:text-fg" aria-label="빼기"><X size={12} /></button>
				</span>
			))}
		</div>
	);
}

/** 클립 단추. PC 앱에서만 보인다. */
export function AttachButton({ onPick }: { onPick: () => void }) {
	if (!native) {
		return null;
	}
	return <IconButton icon={Paperclip} label="이미지·파일 붙이기 (끌어 놓기·붙여넣기도 됩니다)" onClick={onPick} />;
}
