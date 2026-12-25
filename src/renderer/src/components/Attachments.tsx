// 입력창 첨부 (대화·관리창 지시·일감 피드백·질문 답·새 세션 피드백의 입력창이 함께 쓴다).
// 이미지는 붙여넣기·끌어 놓기로, 아무 파일은 클립 단추·끌어 놓기로 붙인다.
// 붙인 그림·영상은 썸네일로 보이고, 누르면 별도 창에서 크게 보며 펜으로 그려 첨부에 바로 적용한다 (AttachmentEditor).
// 경로를 아는 파일은 경로만, 경로가 없는 그림(붙여넣은 캡처 등)은 base64 로 보낸다. 엔진이 받아 세션에 같은 길로 넘긴다.

import { Box, Film, Paperclip, Play, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { trustedMimeType } from '@core/attachmentTypes';
import type { ISessionAttachment } from '@core/sessionHub';
import { clearSentAttachments, updateAttachments, useAttachmentList } from '../lib/attachments';
import { native } from '../lib/engine';
import { basename, cx } from '../lib/format';
import { isModelPath } from '../lib/localFiles';
import { toast } from '../lib/store';
import { attachmentMedia, openAttachment } from './AttachmentEditor';
import { Tip } from './Floating';
import { openModelViewer } from './ModelViewer';
import { IconButton } from './ui';

/** PC 경로의 파일 첨부. 에이전트가 그림으로 받는 PNG·JPEG·GIF·WebP 만 그림으로 적고 나머지는 일반 파일이다. */
function attachmentFromPath(path: string): ISessionAttachment {
	return { name: basename(path), mimeType: trustedMimeType({ path }), path };
}

export function readImage(file: File): Promise<ISessionAttachment> {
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

/** 입력창 첨부 상태와 붙이기 동작 (클립 단추·붙여넣기·끌어 놓기). place 는 입력창의 자리 (쓰다 만 글의 자리와 같다). */
export function useAttachments(place: string) {
	const attachments = useAttachmentList(place);
	const [dragging, setDragging] = useState(false);

	const addFiles = useCallback(async (files: readonly File[]) => {
		let skipped = 0;
		for (const file of files) {
			const path = native?.pathForFile?.(file) ?? '';
			if (path) {
				updateAttachments(place, current => [...current, attachmentFromPath(path)]);
			} else if (file.type.startsWith('image/')) {
				const attachment = await readImage(file).catch(() => undefined);
				if (attachment) {
					updateAttachments(place, current => [...current, { ...attachment, name: attachment.name || `붙여넣은 그림 ${current.length + 1}.png` }]);
				}
			} else {
				skipped++;
			}
		}
		if (skipped) {
			toast(`경로를 알 수 없는 파일 ${skipped}개는 붙이지 못했습니다. 클립 단추로 골라 주세요`, 'error');
		}
	}, [place]);

	const pick = useCallback(() => {
		void native?.pickFiles().then(paths => updateAttachments(place, current => [...current, ...paths.map(attachmentFromPath)]));
	}, [place]);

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
		remove: (attachment: ISessionAttachment) => updateAttachments(place, current => current.filter(item => item !== attachment)),
		/** 보낸 첨부를 비운다. */
		clear: (sent: readonly ISessionAttachment[]) => clearSentAttachments(place, sent),
		open: (attachment: ISessionAttachment) => attachment.path && isModelPath(attachment.path)
			? openModelViewer(attachment.path, /^chat:(.+)$/.exec(place)?.[1])
			: openAttachment(place, attachment),
		pick,
		onPaste,
		dropProps,
		dragging,
	};
}

/** 그림·영상 첨부의 썸네일. 화면에 그릴 수 없는 파일이면 이름 칩으로 바꾼다. */
function Thumbnail({ attachment, onOpen, onFail }: { attachment: ISessionAttachment; onOpen: () => void; onFail: () => void }) {
	const { kind, src } = attachmentMedia(attachment)!;
	const label = `${attachment.name} · 눌러서 크게 보고 그리기`;
	return (
		<Tip label={label}>
			<button type="button" onClick={onOpen} className="relative block h-16 min-w-16 max-w-32 overflow-hidden rounded-xl border border-line bg-sunken transition-[filter,border-color] hover:border-accent hover:brightness-105">
				{kind === 'image'
					? <img src={src} alt="" draggable={false} onError={onFail} className="h-full w-full object-cover" />
					: <video src={src} muted preload="metadata" onError={onFail} className="pointer-events-none h-full w-full object-cover" />}
				{kind === 'video' && <span className="absolute inset-0 flex items-center justify-center"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white"><Play size={13} fill="currentColor" /></span></span>}
			</button>
		</Tip>
	);
}

/** 3D 모델 첨부. 누르면 3D 보기 창을 연다. */
function ModelChip({ attachment, onOpen }: { attachment: ISessionAttachment; onOpen: () => void }) {
	return (
		<Tip label={`${attachment.name} · 눌러서 3D 로 보기`}>
			<button type="button" onClick={onOpen} className="inline-flex h-8 items-center gap-1 rounded-lg bg-sunken pl-2 pr-4 text-[11.5px] text-accent hover:brightness-105">
				<Box size={13} className="shrink-0" /><span className="max-w-40 truncate">{attachment.name}</span>
			</button>
		</Tip>
	);
}

/** 붙인 첨부 목록. 그림·영상은 썸네일, 파일은 이름으로 보이고 X 로 뺀다. */
export function AttachmentStrip({ attachments, onRemove, onOpen, className = 'px-3 pt-2.5' }: { attachments: readonly ISessionAttachment[]; onRemove: (attachment: ISessionAttachment) => void; onOpen: (attachment: ISessionAttachment) => void; className?: string }) {
	const [failed, setFailed] = useState<readonly ISessionAttachment[]>([]);
	if (!attachments.length) {
		return null;
	}
	return (
		<div className={cx('flex flex-wrap items-end gap-2', className)}>
			{attachments.map((attachment, index) => {
				const media = attachmentMedia(attachment);
				return (
					<span key={index} className="relative inline-flex">
						{media && !failed.includes(attachment)
							? <Thumbnail attachment={attachment} onOpen={() => onOpen(attachment)} onFail={() => setFailed(current => [...current, attachment])} />
							: attachment.path && isModelPath(attachment.path) ? <ModelChip attachment={attachment} onOpen={() => onOpen(attachment)} />
							: <span title={attachment.path ?? attachment.name} className="inline-flex h-8 items-center gap-1 rounded-lg bg-sunken pl-2 pr-4 text-[11.5px] text-muted">
								{media?.kind === 'video' ? <Film size={12} className="shrink-0" /> : <Paperclip size={12} className="shrink-0" />}<span className="max-w-40 truncate">{attachment.name}</span>
							</span>}
						<button type="button" onClick={() => onRemove(attachment)} aria-label={`${attachment.name} 빼기`} title="빼기" className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-raised text-muted shadow-sm hover:text-bad"><X size={11} /></button>
					</span>
				);
			})}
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
