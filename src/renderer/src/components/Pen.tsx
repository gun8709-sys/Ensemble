// 그림 위에 펜으로 그리는 부품. 화면 피드백 편집기와 입력창 첨부 편집 창이 함께 쓴다.
// 별도 창에 그려질 수 있어 앱의 스타일(테일윈드)·설명 풍선에 기대지 않고 자기 스타일(PEN_CSS)을 쓴다.

import { Redo2, Trash2, Undo2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';

type Point = [number, number];
type Stroke = { color: string; width: number; points: Point[] };
const colors = [['빨강', '#ff3838'], ['노랑', '#ffdf00'], ['파랑', '#2285ff'], ['초록', '#21d876'], ['흰색', '#ffffff'], ['검정', '#101010']] as const;

/** 그린 기록. 초기화(null)도 한 단계로 기록해 되돌릴 수 있게 한다. */
export interface IPenHistory {
	readonly history: readonly (Stroke | null)[];
	readonly cursor: number;
}

const NOTHING: IPenHistory = { history: [], cursor: 0 };

/** 지금 보이는 획. */
export function visibleStrokes({ history, cursor }: IPenHistory): Stroke[] {
	const shown = history.slice(0, cursor);
	return shown.slice(shown.lastIndexOf(null) + 1) as Stroke[];
}

export const PEN_CSS = `
	.feedback-tools { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:6px; -webkit-app-region:no-drag }
	.feedback-tools button { display:grid; place-items:center; width:34px; height:34px; border-radius:8px; background:#282d38; color:white; border:1px solid transparent; cursor:pointer; padding:0 }
	.feedback-tools button:hover:enabled { background:#41495c }
	.feedback-tools button[aria-pressed=true] { border-color:#fff; background:#41495c }
	.feedback-tools button:disabled { opacity:.4; cursor:default }
	.feedback-tools span { display:block; border-radius:50% }
`;

function draw(ctx: CanvasRenderingContext2D, stroke: Stroke, start = 0) {
	ctx.strokeStyle = stroke.color;
	ctx.lineWidth = stroke.width;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.beginPath();
	ctx.moveTo(...stroke.points[start]);
	for (let i = start; i < stroke.points.length; i++) ctx.lineTo(...stroke.points[i]);
	ctx.stroke();
}

/** 원본 위에 그리는 펜. canvas 에 props 를 펼쳐 넣고, 도구 줄은 PenTools 로 그린다. */
export function usePen(original: HTMLCanvasElement, busy: boolean, saved: IPenHistory = NOTHING) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const active = useRef<{ id: number; stroke: Stroke } | null>(null);
	const [color, setColor] = useState<string>(colors[0][1]);
	const [width, setWidth] = useState(4);
	const [drawing, setDrawing] = useState(false);
	const [marks, setMarks] = useState(saved);
	const { history, cursor } = marks;

	useLayoutEffect(() => {
		const ctx = canvas.current!.getContext('2d')!;
		ctx.clearRect(0, 0, original.width, original.height);
		ctx.drawImage(original, 0, 0);
		for (const stroke of visibleStrokes(marks)) draw(ctx, stroke);
	}, [original, marks]);

	function point(e: PointerEvent<HTMLCanvasElement>): Point {
		const rect = e.currentTarget.getBoundingClientRect();
		return [(e.clientX - rect.left) * original.width / rect.width, (e.clientY - rect.top) * original.height / rect.height];
	}

	function record(stroke: Stroke | null) {
		setMarks({ history: [...history.slice(0, cursor), stroke], cursor: cursor + 1 });
	}

	function begin(e: PointerEvent<HTMLCanvasElement>) {
		if (busy || active.current || e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		// 크게 확대해 그리면 그림에서는 1픽셀보다 가늘어져 보이지 않으므로 2픽셀보다 가늘게 긋지 않는다.
		const stroke = { color, width: Math.max(2, width * original.width / e.currentTarget.getBoundingClientRect().width), points: [point(e)] };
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

	return {
		canvas,
		marks,
		color, setColor,
		width, setWidth,
		/** 그리는 중이거나 바쁘면 도구를 누를 수 없다. */
		locked: drawing || busy,
		isActive: () => !!active.current,
		/** 한 단계 되돌리거나(-1) 다시 한다(1). */
		step: (by: number) => setMarks({ history, cursor: Math.max(0, Math.min(history.length, cursor + by)) }),
		clear: () => record(null),
		props: {
			ref: canvas, width: original.width, height: original.height,
			onPointerDown: begin, onPointerMove: move, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish,
		},
	};
}

/** Ctrl+Z·Ctrl+Y(Ctrl+Shift+Z) 면 옮길 단계 수, 아니면 0. */
export function penStep(event: { readonly key: string; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean }): number {
	const key = event.key.toLowerCase();
	return !(event.ctrlKey || event.metaKey) || !['z', 'y'].includes(key) ? 0 : event.shiftKey || key === 'y' ? 1 : -1;
}

/** 색·굵기·되돌리기·초기화 단추. .feedback-tools 안에 둔다. */
export function PenTools({ pen }: { pen: ReturnType<typeof usePen> }) {
	const { history, cursor } = pen.marks;
	return <>
		{colors.map(([name, value]) => <button type="button" key={value} title={name} aria-label={name} aria-pressed={pen.color === value} disabled={pen.locked} onClick={() => pen.setColor(value)}>
			<span style={{ background: value, width: 20, height: 20 }} />
		</button>)}
		{[2, 4, 8, 12].map(size => <button type="button" key={size} title={`펜 굵기 ${size}px`} aria-label={`펜 굵기 ${size}px`} aria-pressed={pen.width === size} disabled={pen.locked} onClick={() => pen.setWidth(size)}>
			<span style={{ background: 'white', width: size, height: size }} />
		</button>)}
		<button type="button" title="실행 취소 (Ctrl+Z)" aria-label="실행 취소" disabled={pen.locked || !cursor} onClick={() => pen.step(-1)}><Undo2 size={18} /></button>
		<button type="button" title="다시 실행 (Ctrl+Y)" aria-label="다시 실행" disabled={pen.locked || cursor === history.length} onClick={() => pen.step(1)}><Redo2 size={18} /></button>
		<button type="button" title="그림 초기화" aria-label="그림 초기화" disabled={pen.locked || !history[cursor - 1]} onClick={pen.clear}><Trash2 size={18} /></button>
	</>;
}
