// 입력창에 붙인 그림·영상을 여는 별도 창. 크기를 바꾸고 옮길 수 있고, 펜으로 그린 것을 그 입력창의 첨부에 바로 적용한다.
// 창은 window.open 으로 띄우고 내용은 이 화면이 그린다 (React portal). 창을 띄우지 못하면 화면 안에 덮어 보인다.
// 그림은 그린 그림으로 바꾸고, 영상은 그린 장면을 그림 첨부로 더한다. 적용하지 않고 닫아도 그리던 것은 남아 다시 열면 이어 그린다.

import { ArrowLeft, Check, Maximize, Pencil, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ISessionAttachment } from '@core/sessionHub';
import { attachedPlace, updateAttachments } from '../lib/attachments';
import { captureFrame, copyToCanvas } from '../lib/captureFrame';
import { isVideoPath, localImageUrl, localVideoUrl } from '../lib/localFiles';
import { useModule } from '../lib/modules';
import { openPlace } from '../lib/openPicks';
import { toast } from '../lib/store';
import { type IPenHistory, PEN_CSS, penStep, PenTools, usePen, visibleStrokes } from './Pen';

/** 창 이름의 앞부분. 메인 프로세스는 이 이름의 빈 창만 띄워 준다. */
const WINDOW_NAME = 'ensemble-attachment-';

export interface IAttachmentMedia {
	readonly kind: 'image' | 'video';
	readonly src: string;
}

/** 첨부를 화면에 그릴 수 있으면 종류와 주소, 아니면 undefined. */
export function attachmentMedia(attachment: ISessionAttachment): IAttachmentMedia | undefined {
	const { data, mimeType, path } = attachment;
	if (data) {
		return mimeType.startsWith('image/') ? { kind: 'image', src: `data:${mimeType};base64,${data}` } : undefined;
	}
	const kind = !path ? undefined : isVideoPath(path) ? 'video' : /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path) ? 'image' : undefined;
	const src = kind === 'video' ? localVideoUrl(path!) : kind && localImageUrl(path);
	return kind && src ? { kind, src } : undefined;
}

/** 첨부에 그리던 것. 적용한 뒤에도 원본과 획이 남아 다시 열면 고쳐 그리거나 지울 수 있다. */
interface IDrawing extends IPenHistory {
	readonly original: HTMLCanvasElement;
	/** 그리기 전 첨부. 획을 모두 지우고 적용하면 이것으로 돌아간다. */
	readonly base?: ISessionAttachment;
	/** 영상의 장면이면 그 시각(초). */
	readonly time?: number;
	/** 붙어 있는 첨부에 이미 그려져 있는 획. */
	readonly applied?: readonly unknown[];
}
const drawings = new WeakMap<ISessionAttachment, IDrawing>();

/** 편집 창의 단축키. 누른 단추가 사라져 초점이 없을 때도 받게 창에 직접 단다. 화면 안에 덮어 보일 때는 뒤의 화면에 넘기지 않는다. */
function useKeys(view: Window, onKey: (event: KeyboardEvent) => void): void {
	const handle = useEffectEvent(onKey);
	useEffect(() => {
		const listener = (event: KeyboardEvent) => {
			if (!event.isComposing) {
				handle(event);
				event.stopPropagation();
			}
		};
		view.addEventListener('keydown', listener, true);
		return () => view.removeEventListener('keydown', listener, true);
	}, [view]);
}

interface IOpenItem {
	readonly id: number;
	/** 첨부가 붙은 입력창의 자리. */
	readonly place: string;
	readonly attachment: ISessionAttachment;
	readonly media: IAttachmentMedia;
	readonly win: Window | null;
}

let items: readonly IOpenItem[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function setItems(next: readonly IOpenItem[]): void {
	items = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

function close(item: IOpenItem): void {
	if (items.includes(item)) {
		setItems(items.filter(other => other !== item));
		item.win?.close();
	}
}

// 화면을 다시 읽으면(패치 적용 등) 내용을 그리던 쪽이 사라지므로 창도 닫는다.
window.addEventListener('pagehide', () => items.forEach(item => item.win?.close()));

/** 첨부를 편집 창으로 연다. 이미 열려 있으면 그 창을 앞으로 가져온다. */
export function openAttachment(place: string, attachment: ISessionAttachment): void {
	const media = attachmentMedia(attachment);
	if (!media) {
		return;
	}
	const opened = items.find(item => item.attachment === attachment && item.place === place);
	if (opened) {
		opened.win?.focus();
		return;
	}
	const id = ++lastId;
	const win = window.open('about:blank', WINDOW_NAME + id, 'width=1040,height=780');
	const item: IOpenItem = { id, place, attachment, media, win };
	if (win) {
		win.document.title = attachment.name;
		win.document.documentElement.lang = 'ko';
		win.document.body.style.cssText = 'margin:0;background:#101218';
		win.addEventListener('pagehide', () => close(item));
	}
	setItems([...items, item]);
}

/** 이보다 크면 에이전트가 그림으로 받지 못할 수 있어 줄인다 (base64 로 약 5MB). */
const MAX_BYTES = 3.6 * 1024 * 1024;

/** 그린 그림을 첨부로 만든다. PNG 로 담고, 너무 크면 JPEG 로, 그래도 크면 크기를 줄인다. */
async function drawnAttachment(canvas: HTMLCanvasElement, name: string): Promise<ISessionAttachment> {
	const encode = (source: HTMLCanvasElement, type: string) => new Promise<Blob>((resolve, reject) =>
		source.toBlob(blob => blob ? resolve(blob) : reject(new Error('그림을 저장하지 못했습니다')), type, 0.9));
	let blob = await encode(canvas, 'image/png');
	for (let scale = 1; blob.size > MAX_BYTES && scale > 0.1; scale *= 0.7) {
		// JPEG 는 투명한 곳을 검게 채우므로 흰 바탕에 옮긴다.
		blob = await encode(copyToCanvas(canvas, Math.round(canvas.width * scale), Math.round(canvas.height * scale), '#fff'), 'image/jpeg');
	}
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let text = '';
	for (let at = 0; at < bytes.length; at += 0x8000) {
		text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	}
	return { name: name + (blob.type === 'image/png' ? '.png' : '.jpg'), mimeType: blob.type, data: btoa(text) };
}

const CSS = PEN_CSS + `
	.att-editor { box-sizing:border-box; display:flex; flex-direction:column; gap:10px; height:100vh; padding:12px; background:#101218; color:#f5f6fa; font:14px/1.5 'Pretendard Variable', Pretendard, 'Malgun Gothic', system-ui, sans-serif; outline:none; user-select:none; -webkit-app-region:no-drag }
	.att-editor * { box-sizing:border-box }
	.att-stage { flex:1; min-height:0; min-width:0; display:flex }
	.att-stage > * { margin:auto; flex:none }
	.att-stage canvas { display:block; background:#fff; touch-action:none; cursor:crosshair; border-radius:4px }
	.att-stage video { width:100%; height:100%; object-fit:contain; outline:none; border-radius:8px; background:#000 }
	.att-foot { display:flex; align-items:center; gap:8px; min-height:38px }
	.att-hint { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#aab3c5; font-size:12.5px }
	.att-foot button { display:inline-flex; align-items:center; gap:6px; height:38px; padding:0 14px; border:0; border-radius:12px; background:#282d38; color:#fff; font:inherit; cursor:pointer; white-space:nowrap }
	.att-foot button:hover:enabled { background:#41495c }
	.att-foot button.main { background:#326be4; font-weight:600 }
	.att-foot button.main:hover:enabled { background:#4a80f2 }
	.att-foot button:disabled { opacity:.4; cursor:default }
	.att-editor :focus-visible { outline:2px solid #91baff; outline-offset:2px }
	.att-editor[role]:focus-visible { outline:none }
	.att-error { color:#ff9595; text-align:center }
`;

const MAX_ZOOM = 12;

/** 그림 위에 그리는 판. */
function Board({ item, start, holding, onBack }: { item: IOpenItem; start: IDrawing; holding: React.RefObject<() => boolean>; onBack?: () => void }) {
	const { attachment, place } = item;
	const view = item.win ?? window;
	const { original, base, time } = start;
	const canDraw = useModule('media-feedback');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const pen = usePen(original, busy, start);
	const strokes = visibleStrokes(pen.marks);
	/** 붙은 그림과 달라진 것이 없으면 적용할 것도 없다. 영상의 장면은 그리지 않고도 붙일 수 있다. */
	const applied = start.applied ?? [];
	const same = time === undefined && strokes.length === applied.length && strokes.every((stroke, index) => stroke === applied[index]);

	// 적용하지 않고 닫아도 그리던 것을 남긴다.
	const latest = useRef({ marks: pen.marks, done: false });
	latest.current.marks = pen.marks;
	useEffect(() => {
		holding.current = () => busy || pen.isActive();
		return () => { holding.current = () => false; };
	});
	useEffect(() => () => {
		const { marks, done } = latest.current;
		if (!done && (marks.history !== start.history || marks.cursor !== start.cursor)) {
			drawings.set(attachment, { ...start, ...marks });
			toast('그린 것을 적용하지 않고 닫았습니다. 다시 열면 이어서 그릴 수 있습니다', 'info');
		}
	}, [attachment, start]);

	const stage = useRef<HTMLDivElement>(null);
	const [box, setBox] = useState({ width: 1, height: 1 });
	const [zoom, setZoom] = useState(1);
	/** 배율이 바뀌어도 마우스 아래에 그대로 둘 그림의 한 점. */
	const anchor = useRef<{ fx: number; fy: number; x: number; y: number } | undefined>(undefined);
	useLayoutEffect(() => {
		const measure = () => setBox({ width: stage.current!.offsetWidth, height: stage.current!.offsetHeight });
		measure();
		view.addEventListener('resize', measure);
		return () => view.removeEventListener('resize', measure);
	}, [view]);
	const scale = Math.min(box.width / original.width, box.height / original.height, 4) * zoom;

	useEffect(() => {
		const element = stage.current!;
		// 휠은 passive 가 아니어야 막을 수 있어 직접 단다.
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			const rect = pen.canvas.current!.getBoundingClientRect();
			anchor.current = { fx: (event.clientX - rect.left) / rect.width, fy: (event.clientY - rect.top) / rect.height, x: event.clientX, y: event.clientY };
			setZoom(value => Math.min(MAX_ZOOM, Math.max(1, value * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015)))));
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => element.removeEventListener('wheel', onWheel);
	}, [pen.canvas]);
	useLayoutEffect(() => {
		const point = anchor.current;
		anchor.current = undefined;
		if (point) {
			const rect = pen.canvas.current!.getBoundingClientRect();
			stage.current!.scrollBy(rect.left + point.fx * rect.width - point.x, rect.top + point.fy * rect.height - point.y);
		}
	}, [zoom, pen.canvas]);

	const apply = async () => {
		if (busy || pen.isActive() || same || !canDraw) {
			return;
		}
		setBusy(true);
		setError('');
		// 담는 사이 창을 닫아도 적용은 끝난다.
		latest.current.done = true;
		try {
			const title = attachment.name.replace(/\.[^.]*$/, '');
			const next = !strokes.length && base ? base : await drawnAttachment(pen.canvas.current!, time === undefined ? title.replace(/( 표시)?$/, ' 표시') : `${title} ${time.toFixed(1)}초`);
			if (next === base) {
				drawings.delete(base);
			} else {
				drawings.set(next, { ...pen.marks, original, base, applied: strokes });
			}
			const from = attachedPlace(attachment) ?? place;
			const to = openPlace(from);
			if (to !== from) {
				toast('질문이 이미 닫혀 그린 그림을 이 세션의 대화 입력칸에 붙였습니다', 'info');
			}
			updateAttachments(to, current => {
				const at = current.indexOf(attachment);
				// 이미 보냈거나 뺀 첨부면 새로 붙인다. 영상의 장면은 영상 바로 뒤에 더한다.
				return at < 0 ? [...current, next] : [...current.slice(0, time === undefined ? at : at + 1), next, ...current.slice(at + 1)];
			});
			if (onBack) {
				onBack();
			} else {
				close(item);
			}
		} catch (reason) {
			latest.current.done = false;
			setError(reason instanceof Error ? reason.message : '그림을 적용하지 못했습니다');
			setBusy(false);
		}
	};

	useKeys(view, event => {
		if (busy || pen.isActive()) {
			return;
		}
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			void apply();
		} else if (penStep(event)) {
			event.preventDefault();
			pen.step(penStep(event));
		}
	});
	/** 오른쪽·가운데 단추로 끌면 키운 그림을 옮긴다. */
	const pan = (event: React.PointerEvent) => {
		if (event.buttons & 6) {
			stage.current!.scrollBy(-event.movementX, -event.movementY);
		}
	};

	return (
		<>
			{canDraw && <div className="feedback-tools"><PenTools pen={pen} /></div>}
			<div ref={stage} className="att-stage" style={{ overflow: zoom > 1 ? 'auto' : 'hidden' }} onPointerMove={pan} onContextMenu={event => event.preventDefault()}>
				<canvas {...(canDraw ? pen.props : { ref: pen.canvas, width: original.width, height: original.height })} aria-label={canDraw ? '그림 위에 그리기' : attachment.name}
					style={{ width: original.width * scale, height: original.height * scale, ...(!canDraw && { cursor: 'default' }) }} />
			</div>
			{error && <div role="alert" className="att-error">{error}</div>}
			<div className="att-foot">
				{onBack && <button type="button" disabled={busy} title="그린 것을 버리고 영상으로 돌아가기" onClick={() => { latest.current.done = true; onBack(); }}><ArrowLeft size={16} />영상으로</button>}
				<span className="att-hint">{original.width}×{original.height} · 휠: 확대·축소 · 오른쪽 단추로 끌기: 이동</span>
				{zoom > 1 && <button type="button" title="창에 맞추기" onClick={() => setZoom(1)}><Maximize size={16} />{Math.round(zoom * 100)}%</button>}
				<button type="button" title="닫기 (Esc)" disabled={busy} onClick={() => close(item)}><X size={16} />닫기</button>
				{canDraw && <button type="button" className="main" title="입력창의 첨부에 적용 (Ctrl+Enter)" disabled={pen.locked || same} onClick={() => void apply()}><Check size={16} />{time === undefined ? '채팅에 적용' : '이 장면을 채팅에 붙이기'}</button>}
			</div>
		</>
	);
}

function Player({ item, from, onDraw }: { item: IOpenItem; from: number | undefined; onDraw: (drawing: IDrawing) => void }) {
	const canDraw = useModule('media-feedback');
	const player = useRef<HTMLVideoElement>(null);
	const [error, setError] = useState('');
	const capture = () => {
		const video = player.current!;
		video.pause();
		try {
			const original = captureFrame(video);
			if (original) {
				onDraw({ original, history: [], cursor: 0, time: video.currentTime });
			} else {
				setError('장면을 불러온 뒤 다시 누르세요');
			}
		} catch {
			setError('지금 장면을 옮기지 못했습니다');
		}
	};
	return <>
		<div className="att-stage"><video ref={player} controls autoPlay={from === undefined} onLoadedMetadata={event => { if (from !== undefined) { event.currentTarget.currentTime = from; } }} playsInline crossOrigin="anonymous" src={item.media.src} onSeeked={() => setError('')} onError={() => setError('재생할 수 없는 영상입니다')} /></div>
		{error && <div role="alert" className="att-error">{error}</div>}
		<div className="att-foot">
			<span className="att-hint">{canDraw ? '원하는 장면에서 멈추고 그리면 그 장면이 그림으로 채팅에 붙습니다' : ''}</span>
			<button type="button" title="닫기 (Esc)" onClick={() => close(item)}><X size={16} />닫기</button>
			{canDraw && <button type="button" className="main" onClick={capture}><Pencil size={16} />이 장면에 그리기</button>}
		</div>
	</>;
}

function Content({ item }: { item: IOpenItem }) {
	const { attachment, media } = item;
	const [drawing, setDrawing] = useState(() => drawings.get(attachment));
	const [failed, setFailed] = useState(false);
	/** 장면을 그린 뒤 영상으로 돌아오면 그 시각에 멈춰 있는다. */
	const [from, setFrom] = useState<number>();
	/** 그리는 중이거나 적용하는 중에는 Esc 로 닫지 않는다. */
	const holding = useRef(() => false);
	const root = useRef<HTMLDivElement>(null);

	useEffect(() => { root.current?.focus(); }, []);
	useKeys(item.win ?? window, event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			if (!holding.current()) {
				close(item);
			}
		}
	});
	useEffect(() => {
		if (media.kind === 'video' || drawings.has(attachment)) {
			return;
		}
		let active = true;
		const image = new Image();
		if (!media.src.startsWith('data:')) {
			image.crossOrigin = 'anonymous';
		}
		image.src = media.src;
		image.decode().then(() => {
			// 크기를 적지 않은 SVG 는 0 으로 읽힌다.
			const original = copyToCanvas(image, image.naturalWidth || 1024, image.naturalHeight || 768);
			if (active) { setDrawing({ original, base: attachment, history: [], cursor: 0 }); }
		}).catch(() => { if (active) { setFailed(true); } });
		return () => { active = false; };
	}, [attachment, media]);

	return (
		<div ref={root} tabIndex={-1} role="dialog" aria-label={`첨부 편집 · ${attachment.name}`} className="att-editor"
			style={item.win ? undefined : { position: 'fixed', inset: 0, height: '100%', zIndex: 90 }}>
			<style>{CSS}</style>
			{drawing ? <Board key={drawing.time} item={item} start={drawing} holding={holding} onBack={media.kind === 'video' ? () => { drawings.delete(attachment); setFrom(drawing.time); setDrawing(undefined); } : undefined} />
				: media.kind === 'video' ? <Player item={item} from={from} onDraw={setDrawing} />
					: <>
						<div className="att-stage"><div role="status">{failed ? '그림을 읽지 못했습니다' : '여는 중…'}</div></div>
						<div className="att-foot"><span className="att-hint" /><button type="button" onClick={() => close(item)}><X size={16} />닫기</button></div>
					</>}
		</div>
	);
}

/** 앱에 한 번 둔다. */
export function AttachmentEditorHost() {
	const open = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	}, () => items);
	return open.map(item => createPortal(<Content item={item} />, item.win?.document.body ?? document.body, String(item.id)));
}
