import { useCallback, useEffect, useRef, useState } from 'react';

const KEY = 'ensemble.zoom.task';
const clamp = (value: number) => Math.max(0.5, Math.min(2.5, value));

interface IPoint { readonly x: number; readonly y: number }

/** 일감 상세 배율. 단추, Ctrl+휠(터치패드 벌리기), 터치 화면의 두 손가락으로 바꾸고 이 PC 에 기억한다. */
export function useDetailZoom() {
	const [zoom, setState] = useState(() => clamp(Number(localStorage.getItem(KEY)) || 1));
	const current = useRef(zoom);
	const frame = useRef(0);
	const saving = useRef(0);
	const pageRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);

	/** from 에 있던 내용이 to 자리에 오게 스크롤을 맞춘다. 없으면 화면 가운데를 지킨다. */
	const setZoom = useCallback((next: number, from?: IPoint, to?: IPoint) => {
		const page = pageRef.current;
		const body = bodyRef.current;
		if (!page || !body) return;
		const box = page.getBoundingClientRect();
		const start = from ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 };
		const end = to ?? start;
		const hit = document.elementFromPoint(start.x, start.y);
		const anchor = hit && body.contains(hit) ? hit : body;
		const old = anchor.getBoundingClientRect();
		const value = clamp(next);
		current.current = value;
		body.style.zoom = String(value);
		const now = anchor.getBoundingClientRect();
		page.scrollTop += now.top + (start.y - old.top) / (old.height || 1) * now.height - end.y;
		const wrap = anchor.closest('[data-zoom-scroll]');
		if (wrap) wrap.scrollLeft += (now.left + (start.x - old.left) / (old.width || 1) * now.width - end.x) / value;
		// 본문은 바로 키우고, 머리줄 숫자는 프레임마다 한 번, 저장은 멈춘 뒤 한 번만 한다.
		cancelAnimationFrame(frame.current);
		frame.current = requestAnimationFrame(() => setState(value));
		clearTimeout(saving.current);
		saving.current = window.setTimeout(() => localStorage.setItem(KEY, String(value)), 300);
	}, []);
	/** 단추: 10% 씩. */
	const stepZoom = useCallback((delta: number) => setZoom(Math.round(current.current * 10 + delta) / 10), [setZoom]);

	useEffect(() => {
		const page = pageRef.current;
		if (!page) return;
		let pinch: { x: number; y: number; distance: number; zoom: number } | null = null;
		const read = (touches: TouchList) => {
			const a = touches[0]!, b = touches[1]!;
			return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1 };
		};
		const start = (event: TouchEvent) => {
			pinch = event.touches.length === 2 ? { ...read(event.touches), zoom: current.current } : null;
			if (pinch && event.cancelable) event.preventDefault();
		};
		const move = (event: TouchEvent) => {
			if (!pinch || event.touches.length !== 2) return;
			if (event.cancelable) event.preventDefault();
			const now = read(event.touches);
			// 이미 스크롤 중이면(막을 수 없는 이벤트) 브라우저가 손가락을 따라 옮기므로 여기서 또 옮기지 않는다.
			setZoom(pinch.zoom * now.distance / pinch.distance, event.cancelable ? pinch : now, now);
			pinch.x = now.x;
			pinch.y = now.y;
		};
		const wheel = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			event.preventDefault();
			setZoom(current.current * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) / 1000), { x: event.clientX, y: event.clientY });
		};
		page.addEventListener('touchstart', start, { passive: false });
		page.addEventListener('touchmove', move, { passive: false });
		page.addEventListener('touchend', start);
		page.addEventListener('touchcancel', start);
		page.addEventListener('wheel', wheel, { passive: false });
		return () => {
			page.removeEventListener('touchstart', start);
			page.removeEventListener('touchmove', move);
			page.removeEventListener('touchend', start);
			page.removeEventListener('touchcancel', start);
			page.removeEventListener('wheel', wheel);
		};
	}, [setZoom]);

	return { zoom, setZoom, stepZoom, pageRef, bodyRef };
}
