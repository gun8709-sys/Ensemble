import { Redo2, Send, Trash2, Undo2, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type Point = [number, number];
type Stroke = { color: string; width: number; points: Point[] };
const colors = [['빨강', '#ff3838'], ['노랑', '#ffdf00'], ['파랑', '#2285ff'], ['초록', '#21d876'], ['흰색', '#ffffff'], ['검정', '#101010']] as const;

function draw(ctx: CanvasRenderingContext2D, stroke: Stroke, start = 0) {
	ctx.strokeStyle = stroke.color;
	ctx.lineWidth = stroke.width;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.beginPath();
	ctx.moveTo(...stroke.points[start]);
	for (let i = start; i < stroke.points.length; i++) ctx.lineTo(...stroke.points[i]);
	ctx.stroke();
}

export function FeedbackEditor({ source, recipient, onCancel, onSend }: {
	source: HTMLCanvasElement;
	recipient: ReactNode;
	onCancel: () => void;
	onSend: (file: File, text: string) => Promise<void>;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const active = useRef<{ id: number; stroke: Stroke } | null>(null);
	const [color, setColor] = useState<string>(colors[0][1]);
	const [width, setWidth] = useState(4);
	const [text, setText] = useState('');
	const [drawing, setDrawing] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	// 초기화도 한 단계로 기록해 되돌릴 수 있게 한다.
	const [history, setHistory] = useState<(Stroke | null)[]>([]);
	const [cursor, setCursor] = useState(0);
	const [original] = useState(() => {
		const copy = document.createElement('canvas');
		copy.width = source.width;
		copy.height = source.height;
		copy.getContext('2d')!.drawImage(source, 0, 0);
		return copy;
	});

	useLayoutEffect(() => {
		const modal = dialog.current!;
		modal.showModal();
		return () => modal.close();
	}, []);

	useLayoutEffect(() => {
		const ctx = canvas.current!.getContext('2d')!;
		ctx.clearRect(0, 0, original.width, original.height);
		ctx.drawImage(original, 0, 0);
		const visible = history.slice(0, cursor);
		for (const stroke of visible.slice(visible.lastIndexOf(null) + 1)) {
			if (stroke) draw(ctx, stroke);
		}
	}, [original, history, cursor]);

	function record(stroke: Stroke | null) {
		setHistory([...history.slice(0, cursor), stroke]);
		setCursor(cursor + 1);
	}

	function point(e: PointerEvent<HTMLCanvasElement>): Point {
		const rect = e.currentTarget.getBoundingClientRect();
		return [(e.clientX - rect.left) * original.width / rect.width, (e.clientY - rect.top) * original.height / rect.height];
	}

	function begin(e: PointerEvent<HTMLCanvasElement>) {
		if (busy || active.current || e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		const stroke = { color, width: width * original.width / e.currentTarget.getBoundingClientRect().width, points: [point(e)] };
		setDrawing(true);
		active.current = { id: e.pointerId, stroke };
		draw(e.currentTarget.getContext('2d')!, stroke);
	}

	function move(e: PointerEvent<HTMLCanvasElement>) {
		if (active.current?.id !== e.pointerId) return;
		const { stroke } = active.current;
		stroke.points.push(point(e));
		draw(e.currentTarget.getContext('2d')!, stroke, stroke.points.length - 2);
	}

	function finish(e: PointerEvent<HTMLCanvasElement>) {
		if (active.current?.id !== e.pointerId) return;
		if (e.type === 'pointerup') move(e);
		record(active.current.stroke);
		active.current = null;
		setDrawing(false);
	}

	async function send() {
		if (busy || active.current) return;
		setBusy(true);
		setError('');
		try {
			const blob = await new Promise<Blob>((resolve, reject) => {
				canvas.current!.toBlob(value => value ? resolve(value) : reject(new Error('이미지 저장 실패')), 'image/png');
			});
			await onSend(new File([blob], `feedback-${Date.now()}.png`, { type: blob.type }), text.trim());
		} catch (err) {
			setError(err instanceof Error && err.message ? err.message : '전송 실패. 다시 시도해 주세요.');
		} finally {
			setBusy(false);
		}
	}

	return createPortal(
		<dialog ref={dialog} role="dialog" aria-label="화면 피드백" aria-busy={busy}
			style={{ ...{ WebkitAppRegion: 'no-drag' }, position: 'fixed', inset: 0, zIndex: 2147483647, margin: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', boxSizing: 'border-box', border: 0, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: '#101218', color: '#f5f6fa' }}
			onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
			onCancel={e => e.preventDefault()} onKeyUp={e => e.stopPropagation()}
			onKeyDown={e => {
				e.stopPropagation();
				if (e.nativeEvent.isComposing || busy || active.current) return;
				if (e.key === 'Escape') {
					e.preventDefault();
					onCancel();
				} else if (e.ctrlKey || e.metaKey) {
					if (e.key === 'Enter') {
						e.preventDefault();
						if (!e.repeat) void send();
					} else if (!(e.target instanceof HTMLTextAreaElement) && ['z', 'y'].includes(e.key.toLowerCase())) {
						e.preventDefault();
						const redo = e.shiftKey || e.key.toLowerCase() === 'y';
						setCursor(Math.max(0, Math.min(history.length, cursor + (redo ? 1 : -1))));
					}
				}
			}}>
			<style>{`
				.feedback-tools { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:6px; -webkit-app-region:no-drag }
				.feedback-tools button { display:grid; place-items:center; width:34px; height:34px; border-radius:8px; background:#282d38; color:white; border:1px solid transparent; cursor:pointer; padding:0 }
				.feedback-tools button:hover:enabled { background:#41495c }
				.feedback-tools button[aria-pressed=true] { border-color:#fff; background:#41495c }
				.feedback-tools button:disabled { opacity:.4; cursor:default }
				.feedback-compose { width:100%; max-width:1200px; margin-inline:auto; display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:8px 12px; padding:12px; border:1px solid #383f50; border-radius:14px; background:#191d26; color-scheme:dark }
				.feedback-compose fieldset { grid-column:1/-1; display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px }
				.feedback-compose select { width:min(100%, 360px); min-width:0; text-overflow:ellipsis; padding:7px 10px; border-radius:8px; border:1px solid #647087; background:#282f3e; color:#f5f7ff; font-size:14px }
				.feedback-compose small { color:#bcd6ff; font-size:13px }
				.feedback-compose textarea::placeholder { color:#c2cada; opacity:1 }
				.feedback-compose :focus-visible { outline:2px solid #91baff; outline-offset:2px }
				.feedback-compose button { width:42px; height:42px }
				.feedback-tools span { display:block; border-radius:50% }
			`}</style>
			<div className="feedback-tools">
				{colors.map(([name, value]) => <button key={value} title={name} aria-label={name} aria-pressed={color === value} disabled={drawing || busy} onClick={() => setColor(value)}>
					<span style={{ background: value, width: 20, height: 20 }} />
				</button>)}
				{[2, 4, 8, 12].map(size => <button key={size} title={`펜 굵기 ${size}px`} aria-label={`펜 굵기 ${size}px`} aria-pressed={width === size} disabled={drawing || busy} onClick={() => setWidth(size)}>
					<span style={{ background: 'white', width: size, height: size }} />
				</button>)}
				<button title="실행 취소 (Ctrl+Z)" aria-label="실행 취소" disabled={drawing || busy || !cursor} onClick={() => setCursor(cursor - 1)}><Undo2 size={18} /></button>
				<button title="다시 실행 (Ctrl+Y)" aria-label="다시 실행" disabled={drawing || busy || cursor === history.length} onClick={() => setCursor(cursor + 1)}><Redo2 size={18} /></button>
				<button title="그림 초기화" aria-label="그림 초기화" disabled={drawing || busy || !history[cursor - 1]} onClick={() => record(null)}><Trash2 size={18} /></button>
				<button title="편집 취소 (Esc)" aria-label="편집 취소" disabled={drawing || busy} onClick={onCancel}><X size={18} /></button>
			</div>
			<div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
				<canvas ref={canvas} width={original.width} height={original.height} aria-label="화면에 그리기"
					style={{ maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', minWidth: 0, touchAction: 'none', cursor: busy ? 'wait' : 'crosshair' }}
					onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
			</div>
			{error && <div role="alert" style={{ color: '#ff9595', maxHeight: '15vh', overflow: 'auto', overflowWrap: 'anywhere' }}>{error}</div>}
			<div className="feedback-tools feedback-compose">
				<fieldset disabled={busy} style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>{recipient}</fieldset>
				<textarea aria-label="수정 지시" placeholder="수정할 내용을 입력하세요 (Ctrl+Enter로 전송)" rows={2} readOnly={busy} value={text} onChange={e => setText(e.target.value)}
					style={{ width: '100%', minWidth: 0, padding: 10, resize: 'none', borderRadius: 8, background: '#20242d', color: 'white', border: '1px solid #485062', fontFamily: 'inherit', fontSize: 15, lineHeight: 1.5 }} />
				<button title="전송 (Ctrl+Enter)" aria-label="전송" disabled={drawing || busy} style={{ background: '#326be4' }} onClick={() => void send()}><Send size={18} /></button>
			</div>
		</dialog>, document.body
	);
}
