import { useCallback, useRef, useState } from 'react';

export function usePanelWidth(id: 'reports' | 'task') {
	const reports = id === 'reports';
	const key = 'ensemble.panel.' + id;
	const [ratio, setRatio] = useState(() => {
		const saved = Number(localStorage.getItem(key));
		return saved > 0 && saved < 1 ? saved : null;
	});
	const drag = useRef<{ pointer: number; offset: number; start: number } | null>(null);
	const handleRef = useCallback((node: HTMLDivElement | null) => {
		if (!node) drag.current = null;
	}, []);
	const fallback = reports ? '360px' : 'clamp(420px, 40%, 720px)';
	const min = reports ? 300 : 360;
	const remaining = reports ? 520 : 280;
	const width = ratio === null ? fallback : `clamp(${min}px, ${ratio * 100}%, 100% - ${remaining}px)`;
	const label = (reports ? '보고' : '일감 상세') + ' 너비 조절';

	function resize(panel: HTMLElement, pixels: number, save: boolean) {
		const total = panel.parentElement!.clientWidth;
		if (!total) return;
		const next = Math.max(min, Math.min(total - remaining, pixels)) / total;
		setRatio(next);
		if (save) localStorage.setItem(key, String(next));
	}

	function reset() {
		setRatio(null);
		localStorage.removeItem(key);
	}

	const handle = (
		<div ref={handleRef} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
			title={label + ' · 좌우로 드래그하거나 방향키 사용 · 두 번 클릭하면 초기화'}
			className="no-drag absolute inset-y-0 -left-1.5 z-30 w-3 cursor-col-resize touch-none select-none after:absolute after:inset-y-0 after:left-1 after:w-0.5 hover:after:bg-accent active:after:bg-accent focus-visible:after:bg-accent"
			onDoubleClick={reset}
			onKeyDown={event => {
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				if (event.key === 'Enter') return reset();
				if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
				event.preventDefault();
				const panel = event.currentTarget.parentElement!;
				resize(panel, panel.offsetWidth + (event.key === 'ArrowLeft' ? 20 : -20), true);
			}}
			onPointerDown={event => {
				if (event.button !== 0 || drag.current) return;
				event.preventDefault();
				event.currentTarget.setPointerCapture(event.pointerId);
				drag.current = { pointer: event.pointerId, start: event.clientX, offset: event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left };
			}}
			onPointerMove={event => {
				if (drag.current?.pointer !== event.pointerId) return;
				const panel = event.currentTarget.parentElement!;
				resize(panel, panel.getBoundingClientRect().right - event.clientX + drag.current.offset, false);
			}}
			onPointerUp={event => {
				if (drag.current?.pointer !== event.pointerId) return;
				const { start, offset } = drag.current;
				drag.current = null;
				if (event.clientX === start) return;
				const panel = event.currentTarget.parentElement!;
				resize(panel, panel.getBoundingClientRect().right - event.clientX + offset, true);
			}}
			onLostPointerCapture={event => {
				if (drag.current?.pointer === event.pointerId) drag.current = null;
			}}
		/>
	);
	return { width, handle };
}
