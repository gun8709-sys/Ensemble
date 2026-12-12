// 관리창 카드 격자: 카드가 적으면 빈 자리를 가득 채우게 키우고, 많으면 읽기 좋은 최소 크기에서 멈추고 아래로 넘긴다.

import { RefObject, useLayoutEffect, useState } from 'react';

/** 읽기 좋은 최소 카드 크기(px). 이보다 작아지면 크기를 줄이지 않고 아래로 넘긴다. */
export const CARD_MIN_WIDTH = 300;
export const CARD_MIN_HEIGHT = 200;
/** 카드 가로세로 비의 목표. 이 비에 가까운 배치를 고른다(너무 길쭉하거나 납작하지 않게). */
const TARGET_RATIO = 1.45;

export interface IFillGrid {
	/** 열 수. undefined 면 넓이에 맞춰 알아서(넘치는 경우). */
	readonly columns: number | undefined;
	/** 줄 높이(px). 카드 내용이 더 길면 그만큼 늘어난다. */
	readonly rowHeight: number;
}

/**
 * 빈 자리(width × height)에 묶음별 카드 수(counts)를 놓을 열 수와 줄 높이를 고른다.
 * 모든 묶음은 같은 열 수를 쓴다. 최소 크기를 지키며 다 들어가는 배치가 없으면 columns 는 undefined.
 */
export function planFillGrid(width: number, height: number, counts: readonly number[], gap: number): IFillGrid {
	const total = counts.reduce((sum, count) => sum + count, 0);
	if (!total || width <= 0 || height <= 0) {
		return { columns: undefined, rowHeight: CARD_MIN_HEIGHT };
	}
	const maxColumns = Math.max(1, Math.floor((width + gap) / (CARD_MIN_WIDTH + gap)));
	let best: { columns: number; rowHeight: number; score: number } | undefined;
	for (let columns = 1; columns <= Math.min(maxColumns, total); columns++) {
		const rows = counts.reduce((sum, count) => sum + Math.ceil(count / columns), 0);
		const cardWidth = (width - gap * (columns - 1)) / columns;
		const rowHeight = Math.floor((height - gap * (rows - 1)) / rows) - 1;
		if (rowHeight < CARD_MIN_HEIGHT) {
			continue;
		}
		// 목표 비에서 얼마나 먼지(로그 비). 빈 칸이 많은 배치는 조금 덜 좋게 본다.
		const empty = rows * columns - total;
		const score = Math.abs(Math.log(cardWidth / rowHeight / TARGET_RATIO)) + empty * 0.08;
		if (!best || score < best.score) {
			best = { columns, rowHeight, score };
		}
	}
	return best ? { columns: best.columns, rowHeight: best.rowHeight } : { columns: undefined, rowHeight: CARD_MIN_HEIGHT };
}

/**
 * 스크롤 상자(scroller) 안에서 카드 격자가 쓸 수 있는 자리를 재어 배치를 고른다.
 * 카드 말고 자리를 차지하는 것(질문함, 묶음 제목)에는 data-fill-extra 를 붙여 두면 그 높이(바깥 여백 포함)를 뺀다.
 * reserve 는 그 밖에 늘 비워 둘 높이(묶음 사이 여백 등).
 */
export function useFillGrid(scroller: RefObject<HTMLElement | null>, counts: readonly number[], gap: number, reserve = 0): IFillGrid {
	const [plan, setPlan] = useState<IFillGrid>({ columns: undefined, rowHeight: CARD_MIN_HEIGHT });
	const key = counts.join(',');
	useLayoutEffect(() => {
		const element = scroller.current;
		if (!element) {
			return;
		}
		const measure = () => {
			const style = getComputedStyle(element);
			const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
			let height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - reserve;
			for (const extra of element.querySelectorAll<HTMLElement>('[data-fill-extra]')) {
				const box = getComputedStyle(extra);
				height -= extra.offsetHeight + parseFloat(box.marginTop) + parseFloat(box.marginBottom);
			}
			const next = planFillGrid(width, height, counts, gap);
			setPlan(current => current.columns === next.columns && current.rowHeight === next.rowHeight ? current : next);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		for (const extra of element.querySelectorAll<HTMLElement>('[data-fill-extra]')) {
			observer.observe(extra);
		}
		return () => observer.disconnect();
		// counts 는 key 로 본다.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [scroller, key, gap, reserve]);
	return plan;
}
