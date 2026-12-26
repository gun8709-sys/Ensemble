// 보고에 딸린 파일. 그림은 넉넉한 미리보기로, 영상은 카드 안에서 바로 재생되게, 3D 모델은 모델임을 알 수 있는 칸으로 보인다.
// 누르면 저마다의 큰 보기 창이 열리고(거기서 화면에 그려 피드백할 수 있다), 오른쪽 클릭은 폴더에서 보기다.

import { useInView } from 'motion/react';
import { Box, FileText, Film, Image as ImageIcon, Maximize2, MessageSquareReply, Music } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ISessionReport } from '@core/sessionHub';
import { native } from '../lib/engine';
import { cx } from '../lib/format';
import { isModelPath, isVideoPath, localImageUrl, localVideoUrl, openLocalFile } from '../lib/localFiles';
import { Tip } from './Floating';
import { type IViewerImage, openImageViewer } from './ImageViewer';
import { openModelViewer } from './ModelViewer';
import { openVideoViewer } from './VideoViewer';

type ReportFile = NonNullable<ISessionReport['files']>[number];

/** 미리보기로 깔 그림 수. 더 있으면 마지막 칸에 남은 수를 보이고, 누르면 보기 창에서 이어서 넘겨 본다. */
const MAX_TILES = 6;

/** 그림 위에 얹는 작은 단추. */
const OVERLAY = 'flex h-7 w-7 items-center justify-center rounded-lg bg-black/55 text-white opacity-80 transition-opacity hover:bg-black/75 hover:opacity-100';

const inFolder = (path: string) => (event: React.MouseEvent) => {
	event.preventDefault();
	event.stopPropagation();
	native?.showItemInFolder(path);
};

/** 보고와 같은 대상으로 파일 피드백을 보낸다. */
function FeedbackButton({ file, onFeedback, overlay, label: action }: { label: string; file: ReportFile; onFeedback: () => void; overlay?: boolean }) {
	const label = `${file.name} · ${action}`;
	return (
		<Tip label={label}>
			<button type="button" aria-label={label} onClick={event => { event.stopPropagation(); onFeedback(); }}
				className={overlay ? OVERLAY : 'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-accent hover:bg-sunken'}><MessageSquareReply size={14} /></button>
		</Tip>
	);
}

/** 카드 안에서 바로 재생하는 영상. 화면에 가까이 왔을 때만 파일을 읽는다. */
function VideoTile({ file, src, onOpen, feedback }: { file: ReportFile; src: string; onOpen: () => void; feedback: React.ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	const near = useInView(box, { once: true, margin: '300px' });
	const [failed, setFailed] = useState(false);
	return (
		<div ref={box} onContextMenu={inFolder(file.path)} className="min-w-0 overflow-hidden rounded-xl border border-line bg-sunken">
			{failed ? (
				<button type="button" onClick={() => openLocalFile(file.path)} className="flex aspect-video w-full flex-col items-center justify-center gap-1 text-[12px] text-muted hover:text-fg">
					<Film size={22} />여기서 재생할 수 없는 영상 · 눌러서 기본 앱으로 열기
				</button>
			) : near
				? <video controls playsInline preload="metadata" src={src} aria-label={file.name} onError={() => setFailed(true)} className="block aspect-video max-h-80 w-full bg-black object-contain" />
				: <div className="aspect-video max-h-80 w-full bg-black" />}
			<div className="flex items-center gap-1 px-2 py-1 text-[11.5px] text-muted">
				<Film size={13} className="shrink-0 text-accent" />
				<span className="min-w-0 flex-1 truncate" title={file.path}>{file.name}</span>
				<Tip label="크게 보기 · 장면에 그려 피드백"><button type="button" aria-label={`${file.name} 크게 보기`} onClick={onOpen} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-panel hover:text-fg"><Maximize2 size={13} /></button></Tip>
				{feedback}
			</div>
		</div>
	);
}

/**
 * 보고에 딸린 파일을 종류별로 깐다. onFeedback 은 files 의 자리(index)를 받는다.
 * inlined: 펼친 본문에 이미 그려진 그림의 주소 (소문자, 되풀이하지 않는다). labels: 보고 글에 적힌 그림 설명 (경로 → 설명).
 */
export function ReportMedia({ report, inlined, labels, onFeedback, feedbackLabel }: { feedbackLabel: string; report: ISessionReport; inlined?: ReadonlySet<string>; labels?: ReadonlyMap<string, string>; onFeedback: (index: number) => void }) {
	const files = report.files ?? [];
	if (!files.length) {
		return null;
	}
	const at = (file: ReportFile) => files.indexOf(file);
	const images = files.flatMap(file => {
		const src = file.kind === 'image' ? localImageUrl(file.path) : undefined;
		return src ? [{ file, src }] : [];
	});
	const tiles = inlined?.size ? images.filter(image => !inlined.has(image.src.toLowerCase())) : images;
	const nameOf = (file: ReportFile) => [labels?.get(file.path), file.name].filter(Boolean).join(' · ');
	const videos = files.flatMap(file => {
		const src = isVideoPath(file.path) ? localVideoUrl(file.path) : undefined;
		return src ? [{ file, src }] : [];
	});
	const models = files.filter(file => isModelPath(file.path));
	const rest = files.filter(file => !images.some(image => image.file === file) && !videos.some(video => video.file === file) && !models.includes(file));
	const gallery: IViewerImage[] = images.map(({ file, src }) => ({ src, name: nameOf(file), path: file.path }));
	const openImage = (file: ReportFile) => openImageViewer(gallery, images.findIndex(image => image.file === file), report.sessionId, report);
	const more = tiles.length - MAX_TILES;
	return (
		<div className="@container mt-2 space-y-2">
			{tiles.length > 0 && (
				<div className={cx('grid gap-1.5', tiles.length === 1 ? '' : tiles.length === 2 || tiles.length === 4 ? 'grid-cols-2' : 'grid-cols-2 @min-[26rem]:grid-cols-3')}>
					{tiles.slice(0, MAX_TILES).map(({ file, src }, index) => (
						<div key={file.path} className="group/file relative min-w-0 overflow-hidden rounded-xl border border-line bg-sunken">
							<Tip label={`${nameOf(file)} · 눌러서 크게 보기 (우클릭은 폴더에서 보기)`}>
								<button type="button" aria-label={`${nameOf(file)} 크게 보기`} onClick={event => { event.stopPropagation(); openImage(file); }} onContextMenu={inFolder(file.path)} className="block w-full cursor-zoom-in">
									<img src={src} alt={file.name} loading="lazy" className={tiles.length === 1 ? 'mx-auto aspect-[auto_16/9] max-h-72 min-h-20 w-full object-contain' : 'aspect-[4/3] w-full object-cover transition-transform duration-200 group-hover/file:scale-[1.03]'} />
									{index === MAX_TILES - 1 && more > 0 ? <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-[17px] font-semibold text-white">+{more}</span>
										: labels?.get(file.path) && <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-2 py-0.5 text-left text-[11px] text-white">{labels.get(file.path)}</span>}
								</button>
							</Tip>
							{!(index === MAX_TILES - 1 && more > 0) && <span className="absolute right-1.5 top-1.5"><FeedbackButton label={feedbackLabel} file={file} overlay onFeedback={() => onFeedback(at(file))} /></span>}
						</div>
					))}
				</div>
			)}
			{videos.length > 0 && (
				<div className={cx('grid gap-2', videos.length > 1 && '@min-[34rem]:grid-cols-2')}>
					{videos.map(({ file, src }) => (
						<VideoTile key={file.path} file={file} src={src} onOpen={() => openVideoViewer(file.path, report.sessionId, report)}
							feedback={<FeedbackButton label={feedbackLabel} file={file} onFeedback={() => onFeedback(at(file))} />} />
					))}
				</div>
			)}
			{models.length > 0 && (
				<div className={cx('grid gap-2', models.length > 1 && '@min-[34rem]:grid-cols-2')}>
					{models.map(file => (
						<div key={file.path} className="flex min-w-0 items-center gap-1 rounded-xl border border-line grad-soft pr-2">
							<button type="button" onClick={event => { event.stopPropagation(); openModelViewer(file.path, report.sessionId, report); }} onContextMenu={inFolder(file.path)} title={file.path}
								className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-2 text-left hover:text-accent">
								<span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-panel text-accent"><Box size={26} strokeWidth={1.5} /></span>
								<span className="min-w-0">
									<span className="block truncate text-[12.5px] font-medium">{file.name}</span>
									<span className="block truncate text-[11.5px] text-muted">3D 모델 · 눌러서 돌려 보기</span>
								</span>
							</button>
							<FeedbackButton label={feedbackLabel} file={file} onFeedback={() => onFeedback(at(file))} />
						</div>
					))}
				</div>
			)}
			{rest.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{rest.map(file => {
						const Icon = file.kind === 'image' ? ImageIcon : file.kind === 'video' ? Film : file.kind === 'audio' ? Music : FileText;
						return (
							<div key={file.path} className="flex max-w-full items-center gap-0.5">
								<Tip label={`${file.path} (눌러서 열기, 우클릭은 폴더에서 보기)`}>
									<button type="button" onClick={event => { event.stopPropagation(); openLocalFile(file.path); }} onContextMenu={inFolder(file.path)}
										className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-line bg-sunken px-2 text-[11.5px] text-muted hover:text-fg"><Icon size={13} className="shrink-0" /><span className="truncate">{file.name}</span></button>
								</Tip>
								<FeedbackButton label={feedbackLabel} file={file} onFeedback={() => onFeedback(at(file))} />
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
