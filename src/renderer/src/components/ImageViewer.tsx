import type { ISessionReport } from '@core/sessionHub';
// 그림을 화면 가득 크게 보는 창. 대화·보고·질문·첨부의 그림을 누르면 열린다.
// 휠로 확대·축소(마우스 자리 기준), 끌어서 이동, 두 번 누르면 맞춤 ↔ 원본 크기, 여러 장이면 ←/→ 로 넘긴다.
// 대화상자(role=dialog)라 떠 있는 동안 뒤로·앞으로 단축키는 화면을 바꾸지 않는다.

import { GifControls, useGifPlayer } from '@modules/media-feedback/GifPlayer';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronLeft, ChevronRight, ExternalLink, FolderOpen, Maximize, Minus, Plus, Scan, X } from 'lucide-react';
import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ISessionAttachment } from '@core/sessionHub';
import { Pencil } from 'lucide-react';
import { useModule } from '../lib/modules';
import { isMediaFeedbackOpen, openMediaFeedback } from './MediaFeedback';
import { toast } from '../lib/store';
import { native } from '../lib/engine';
import { localImageUrl, openLocalFile } from '../lib/localFiles';
import { EASE, IconButton } from './ui';

export interface IViewerImage {
	/** 그릴 주소(화면 주소·data: 주소·https). */
	readonly src: string;
	readonly name?: string;
	/** PC 파일이면 그 경로. 기본 앱으로 열기·폴더에서 보기에 쓴다. */
	readonly path?: string;
}

interface IViewerState {
	readonly images: readonly IViewerImage[];
	readonly index: number;
	readonly sessionId?: string;
	readonly feedbackReport?: ISessionReport;
}

let state: IViewerState | undefined;
const listeners = new Set<() => void>();

function set(next: IViewerState | undefined): void {
	state = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

/** 그림 보기 창을 연다. 여러 장을 주면 index 번째부터 보이고 ←/→ 로 넘긴다. */
export function openImageViewer(images: readonly IViewerImage[], index = 0, sessionId?: string, feedbackReport?: ISessionReport): void {
	const list = images.filter(image => !!image.src);
	if (list.length) {
		set({ sessionId, feedbackReport, images: list, index: Math.min(Math.max(index, 0), list.length - 1) });
	}
}

export function closeImageViewer(): void {
	set(undefined);
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const PAD = 48;

interface IView {
	/** 화면 픽셀 / 그림 픽셀. */
	readonly zoom: number;
	/** 그림 가운데가 화면 가운데에서 떨어진 거리(px). */
	readonly x: number;
	readonly y: number;
}

function clampZoom(zoom: number): number {
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

function Viewer({ images, index, sessionId, feedbackReport }: IViewerState) {
	const image = images[index];
	const stage = useRef<HTMLDivElement>(null);
	// 읽은 크기·실패는 어느 그림 것인지 함께 둔다. 넘길 때 지우는 effect 를 두면, 캐시된 그림의 load 가
	// 먼저 와서 새 크기를 넣은 뒤 effect 가 지워 버려 그림이 숨은 채 남을 수 있다.
	const canMark = useModule('media-feedback');
	const [loaded, setLoaded] = useState<{ src: string; w: number; h: number } | undefined>();
	const [plainSrc, setPlainSrc] = useState<string>();
	const [failedSrc, setFailedSrc] = useState<string | undefined>();
	const natural = loaded && loaded.src === image.src ? loaded : undefined;
	const failed = failedSrc === image.src;
	const isGif = /^data:image\/gif[;,]/i.test(image.src) || [image.name, image.path, image.src].some(value => value && /\.gif(?:[?#]|$)/i.test(value));
	const gif = useGifPlayer(canMark && isGif && !failed ? image.src : undefined);
	const [view, setView] = useState<IView>({ zoom: 1, x: 0, y: 0 });
	const drag = useRef<{ id: number; sx: number; sy: number; vx: number; vy: number; moved: boolean } | undefined>(undefined);

	/** 창에 들어가는 배율(작은 그림은 키우지 않는다). */
	const fitZoom = useCallback((size = natural): number => {
		const box = stage.current?.getBoundingClientRect();
		if (!box || !size) {
			return 1;
		}
		return Math.min(1, (box.width - PAD * 2) / size.w, (box.height - PAD * 2) / size.h);
	}, [natural]);

	const fit = useCallback(() => setView({ zoom: fitZoom(), x: 0, y: 0 }), [fitZoom]);

	/** 화면의 한 점(cx, cy: 창 가운데 기준)을 붙잡은 채 배율을 바꾼다. */
	const zoomAt = useCallback((next: number, cx = 0, cy = 0) => {
		setView(current => {
			const zoom = clampZoom(next);
			const ratio = zoom / current.zoom;
			return { zoom, x: cx - (cx - current.x) * ratio, y: cy - (cy - current.y) * ratio };
		});
	}, []);

	useLayoutEffect(() => {
		if (natural) {
			setView({ zoom: fitZoom(natural), x: 0, y: 0 });
		}
	}, [natural, fitZoom]);

	// 보는 동안 창 단추(최소화·최대화·닫기)를 막는다. 그 단추는 늘 맨 위에 떠 있어 보기 창 단추와 헷갈려 눌린다.
	useEffect(() => {
		native?.setWindowControls?.(false);
		return () => native?.setWindowControls?.(true);
	}, []);

	const go = useCallback((step: number) => {
		if (images.length > 1) {
			set({ images, sessionId, feedbackReport, index: (index + step + images.length) % images.length });
		}
	}, [images, index, sessionId, feedbackReport]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.target instanceof HTMLInputElement && event.target.type === 'range' && event.key !== 'Escape') return;
			if (isMediaFeedbackOpen() || event.isComposing) {
				return;
			}
			const handled = (() => {
				switch (event.key) {
					case 'Escape': closeImageViewer(); return true;
					case 'ArrowLeft': go(-1); return true;
					case 'ArrowRight': go(1); return true;
					case '+': case '=': zoomAt(view.zoom * 1.25); return true;
					case '-': case '_': zoomAt(view.zoom / 1.25); return true;
					case '0': fit(); return true;
					case '1': zoomAt(1); return true;
					default: return false;
				}
			})();
			if (handled) {
				event.preventDefault();
				event.stopPropagation();
			}
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [go, zoomAt, fit, view.zoom]);

	// 휠은 passive 가 아니어야 막을 수 있어 직접 단다.
	useEffect(() => {
		const element = stage.current;
		if (!element) {
			return;
		}
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			const box = element.getBoundingClientRect();
			const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
			setView(current => {
				const zoom = clampZoom(current.zoom * factor);
				const ratio = zoom / current.zoom;
				const cx = event.clientX - box.left - box.width / 2;
				const cy = event.clientY - box.top - box.height / 2;
				return { zoom, x: cx - (cx - current.x) * ratio, y: cy - (cy - current.y) * ratio };
			});
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => element.removeEventListener('wheel', onWheel);
	}, []);

	/** 화면의 점이 지금 그려진 그림 위인가. */
	const onImage = (clientX: number, clientY: number): boolean => {
		const box = stage.current?.getBoundingClientRect();
		if (!box || !natural) {
			return false;
		}
		const cx = clientX - box.left - box.width / 2 - view.x;
		const cy = clientY - box.top - box.height / 2 - view.y;
		return Math.abs(cx) <= natural.w * view.zoom / 2 && Math.abs(cy) <= natural.h * view.zoom / 2;
	};

	const onPointerDown = (event: ReactPointerEvent) => {
		if (event.button !== 0) {
			return;
		}
		drag.current = { id: event.pointerId, sx: event.clientX, sy: event.clientY, vx: view.x, vy: view.y, moved: false };
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	};
	const onPointerMove = (event: ReactPointerEvent) => {
		const current = drag.current;
		if (!current || current.id !== event.pointerId) {
			return;
		}
		const dx = event.clientX - current.sx;
		const dy = event.clientY - current.sy;
		if (Math.abs(dx) + Math.abs(dy) > 3) {
			current.moved = true;
		}
		setView(value => ({ ...value, x: current.vx + dx, y: current.vy + dy }));
	};
	const onPointerUp = (event: ReactPointerEvent) => {
		const current = drag.current;
		drag.current = undefined;
		// 그림 밖 빈 곳을 끌지 않고 누르면 닫는다. (그림은 마우스를 받지 않으므로 자리로 가린다)
		if (current && !current.moved && event.target === event.currentTarget && !onImage(event.clientX, event.clientY)) {
			closeImageViewer();
		}
	};
	const onDoubleClick = (event: React.MouseEvent) => {
		const box = stage.current!.getBoundingClientRect();
		const cx = event.clientX - box.left - box.width / 2;
		const cy = event.clientY - box.top - box.height / 2;
		const fitted = fitZoom();
		if (Math.abs(view.zoom - fitted) < 0.01) {
			zoomAt(fitted < 1 ? 1 : Math.min(MAX_ZOOM, fitted * 2), cx, cy);
		} else {
			fit();
		}
	};

	const picture: React.CSSProperties = {
		width: natural ? natural.w * view.zoom : undefined,
		height: natural ? natural.h * view.zoom : undefined,
		transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px))`,
		// 크게 키우면 픽셀이 보이게(점묘), 줄일 때는 부드럽게.
		imageRendering: view.zoom >= 3 ? 'pixelated' : 'auto',
		visibility: natural ? 'visible' : 'hidden',
	};
	const percent = Math.round(view.zoom * 100);
	const name = image.name ?? image.path?.split(/[\\/]/).pop() ?? '';
	return (
		<motion.div
			role="dialog"
			aria-modal="true" data-media-viewer=""
			aria-label={`그림 보기 · ${name}`}
			/* 뒤에 깔린 창 끌기 띠(왼쪽 메뉴·윗줄)가 누르기를 가로채지 않게 끌기를 끈다. */
			className="no-drag fixed inset-x-0 bottom-0 top-[var(--status-bar-height)] z-[80] flex flex-col bg-black/85 text-white backdrop-blur-sm"
			initial={{ opacity: 0 }}
			animate={{ opacity: 1 }}
			exit={{ opacity: 0 }}
			transition={{ duration: 0.16, ease: EASE }}
		>
			{/* 보는 동안 창 단추(최소화·최대화·닫기)는 막고 숨긴다. 막힌 닫기 자리(오른쪽 끝 46px)만 비우고 단추를 오른쪽 위에 둔다. 윗줄 빈 곳은 창 끌기 띠다. */}
			<div className={`drag flex h-12 shrink-0 items-center gap-2 pl-4 ${native?.setWindowControls ? 'pr-[52px]' : native ? 'pr-[154px]' : 'pr-4'} [&_button]:text-white/75 [&_button:hover]:bg-white/10 [&_button:hover]:text-white`}>
				<div className="min-w-0 flex-1 truncate text-[13px] text-white/85" title={image.path ?? name}>
					{name}
					{images.length > 1 && <span className="ml-2 tabular-nums text-white/50">{index + 1} / {images.length}</span>}
					{natural && <span className="ml-2 tabular-nums text-white/50">{natural.w}×{natural.h}</span>}
				</div>
				{canMark && natural && !gif.loading && <IconButton icon={Pencil} label="이미지 피드백" placement="bottom" onClick={() => {
					const img = stage.current?.querySelector('img');
					if (!img?.naturalWidth) return;
					try {
						const canvas = document.createElement('canvas');
						canvas.width = img.naturalWidth;
						canvas.height = img.naturalHeight;
						const ctx = canvas.getContext('2d');
						if (!ctx) throw new Error();
						if (gif.player && gif.canvas.current?.dataset.seeking) return;
						gif.player?.pause();
						const frame = gif.player && gif.canvas.current;
						ctx.drawImage(frame || img, 0, 0);
						ctx.getImageData(0, 0, 1, 1);
						openMediaFeedback(canvas, image.path || name || '첨부 이미지', sessionId, undefined, feedbackReport, frame?.dataset.frame);
					} catch {
						toast('이 그림은 복사할 수 없습니다. 로컬 파일로 열거나 앱을 업데이트하세요.', 'error');
					}
				}} />}
				<IconButton icon={Minus} label="축소 (-, 휠)" placement="bottom" onClick={() => zoomAt(view.zoom / 1.25)} />
				<button type="button" onClick={() => zoomAt(1)} className="h-7 min-w-14 rounded-lg px-1.5 text-center text-[12px] tabular-nums" title="원본 크기로 (1)">{percent}%</button>
				<IconButton icon={Plus} label="확대 (+, 휠)" placement="bottom" onClick={() => zoomAt(view.zoom * 1.25)} />
				<IconButton icon={Maximize} label="창에 맞춤 (0, 두 번 누르기)" placement="bottom" onClick={fit} />
				<IconButton icon={Scan} label="원본 크기 1:1 (1)" placement="bottom" onClick={() => zoomAt(1)} />
				{image.path && native && (
					<>
						<div className="mx-1 h-5 w-px bg-white/20" />
						<IconButton icon={ExternalLink} label="기본 앱으로 열기" placement="bottom" onClick={() => openLocalFile(image.path!)} />
						<IconButton icon={FolderOpen} label="폴더에서 보기" placement="bottom" onClick={() => native?.showItemInFolder(image.path!)} />
					</>
				)}
				<div className="mx-1 h-5 w-px bg-white/20" />
				<IconButton icon={X} label="닫기 (Esc)" placement="bottom" onClick={closeImageViewer} />
			</div>
			<div
				ref={stage}
				className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={() => { drag.current = undefined; }}
				onDoubleClick={onDoubleClick}
			>
				{canMark && isGif && <canvas ref={gif.canvas} className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
					style={{ ...picture, display: gif.player ? undefined : "none" }} />}
				{failed ? (
					<div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-white/60">그림을 읽지 못했습니다</div>
				) : (
					<img
						key={String(plainSrc === image.src)}
						crossOrigin={plainSrc !== image.src && /^(ensemble-file:|https:)/.test(image.src) ? 'anonymous' : undefined}
						src={image.src}
						alt={name}
						draggable={false}
						onLoad={event => setLoaded({ src: image.src, w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
						onError={event => { if (event.currentTarget.crossOrigin) setPlainSrc(image.src); else setFailedSrc(image.src); }}
						className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
						style={{ ...picture, display: gif.player ? "none" : undefined }}
					/>
				)}
				{images.length > 1 && (
					<>
						<button type="button" aria-label="이전 그림 (←)" onPointerDown={event => event.stopPropagation()} onClick={() => go(-1)} className="absolute left-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white"><ChevronLeft size={22} /></button>
						<button type="button" aria-label="다음 그림 (→)" onPointerDown={event => event.stopPropagation()} onClick={() => go(1)} className="absolute right-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white"><ChevronRight size={22} /></button>
					</>
				)}
			</div>
			{gif.player && <GifControls player={gif.player} />}
			{gif.error && <div className="text-center text-xs">GIF 프레임을 나누지 못했습니다. 피드백은 첫 장면에 그립니다.</div>}
			<div className="pointer-events-none h-8 shrink-0 text-center text-[11.5px] leading-8 text-white/45">휠: 확대·축소 · 끌기: 이동 · 두 번 누르기: 맞춤 ↔ 원본 · 빈 곳 누르기·Esc: 닫기</div>
		</motion.div>
	);
}

/** 첨부가 그림이면 보기 창에 넘길 정보, 아니면 undefined. */
export function attachmentImage(attachment: ISessionAttachment): IViewerImage | undefined {
	if (!attachment.mimeType.startsWith('image/')) {
		return undefined;
	}
	const src = attachment.data ? `data:${attachment.mimeType};base64,${attachment.data}` : localImageUrl(attachment.path);
	return src ? { src, name: attachment.name, path: attachment.path } : undefined;
}

/** 앱에 한 번 둔다. */
export function ImageViewerHost() {
	const current = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => state);
	return createPortal(<AnimatePresence>{current && <Viewer key="viewer" {...current} />}</AnimatePresence>, document.body);
}

/** 누르면 그림 보기 창을 여는 작은 그림. 여러 장 묶음(gallery)을 주면 그 안에서 넘길 수 있다. */
export function ZoomableImage({ image, gallery, className, alt, sessionId, feedbackReport }: { sessionId?: string; feedbackReport?: ISessionReport; image: IViewerImage; gallery?: readonly IViewerImage[]; className?: string; alt?: string }) {
	const open = () => {
		const list = gallery ?? [image];
		openImageViewer(list, Math.max(0, list.findIndex(item => item.src === image.src)), sessionId, feedbackReport);
	};
	return (
		<img
			src={image.src}
			alt={alt ?? image.name ?? ''}
			title={image.name ? `${image.name} (눌러서 크게 보기)` : '눌러서 크게 보기'}
			loading="lazy"
			role="button"
			tabIndex={0}
			className={`cursor-zoom-in ${className ?? ''}`}
			onClick={event => {
				event.stopPropagation();
				open();
			}}
			onKeyDown={event => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault();
					event.stopPropagation();
					open();
				}
			}}
		/>
	);
}
