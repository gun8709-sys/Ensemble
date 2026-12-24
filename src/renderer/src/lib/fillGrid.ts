// 관리창 카드 격자: 카드가 적으면 빈 자리를 가득 채우게 키우고, 많으면 읽기 좋은 최소 크기에서 멈추고 아래로 넘긴다.

import { RefObject, useLayoutEffect, useState } from 'react';

/** 읽기 좋은 최소 카드 크기(px). 이보다 작아지면 크기를 줄이지 않고 아래로 넘긴다. */
const CARD_MIN_WIDTH = 330;
const CARD_MIN_HEIGHT = 200;
/** 카드 가로세로 비의 목표. 이 비에 가까운 배치를 고른다(너무 길쭉하거나 납작하지 않게). */
const TARGET_RATIO = 1.45;

interface IFillGrid {
	readonly columns: number;
	/** 카드 하나의 너비(px). */
	readonly cardWidth: number;
	/** 줄마다의 높이(px). 카드 내용이 더 길면 그만큼 늘어난다. */
	readonly rows: readonly number[];
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** 줄마다 필요한 높이(needs)를 지키면서 남는 자리(room)를 낮은 줄부터 채워, 줄 높이를 되도록 고르게 한다. */
function levelRows(needs: readonly number[], room: number): number[] {
	let level = 0;
	let left = room;
	let count = needs.length;
	// 고른 높이보다 더 필요한 줄은 필요한 만큼 주고, 나머지 줄끼리 다시 나눈다.
	for (const need of [...needs].sort((a, b) => b - a)) {
		level = Math.floor(left / count);
		if (need <= level) {
			break;
		}
		left -= need;
		count--;
	}
	return needs.map(need => Math.max(need, level));
}

/**
 * 빈 자리(width × height)에 카드들을 놓을 열 수와 줄 높이를 고른다. cards 는 카드 너비를 주면 카드마다 적어도 필요한 높이(보이는 차례)를 준다.
 * 다 들어가는 배치가 없으면 넓이에 들어가는 만큼 놓고 아래로 넘긴다.
 */
function planFillGrid(width: number, height: number, cards: (cardWidth: number) => readonly number[], gap: number): IFillGrid {
	const count = cards(width).length;
	const maxColumns = Math.max(1, Math.min(count, Math.floor((width + gap) / (CARD_MIN_WIDTH + gap))));
	const layout = (columns: number): IFillGrid => {
		const cardWidth = (width - gap * (columns - 1)) / columns;
		const needs = cards(cardWidth);
		return { columns, cardWidth, rows: Array.from({ length: Math.ceil(count / columns) }, (_, row) => Math.max(CARD_MIN_HEIGHT, ...needs.slice(row * columns, (row + 1) * columns))) };
	};
	let best: IFillGrid & { readonly score: number } | undefined;
	for (let columns = 1; columns <= maxColumns; columns++) {
		const plan = layout(columns);
		const room = height - gap * (plan.rows.length - 1) - 1;
		if (!count || sum(plan.rows) > room) {
			continue;
		}
		// 목표 비에서 얼마나 먼지(로그 비). 빈 칸이 많은 배치는 조금 덜 좋게 본다.
		const score = Math.abs(Math.log(plan.cardWidth / (room / plan.rows.length) / TARGET_RATIO)) + (plan.rows.length * columns - count) * 0.08;
		if (!best || score < best.score) {
			best = { ...plan, rows: levelRows(plan.rows, room), score };
		}
	}
	return best ?? layout(maxColumns);
}

/**
 * 스크롤 상자(scroller) 안에서 카드 격자가 쓸 수 있는 자리를 재어 배치를 고른다.
 * 카드 말고 자리를 차지하는 것(‘확인할 것’ 등)에는 data-fill-extra 를 붙여 두면 그 높이(바깥 여백 포함)를 뺀다.
 * reserve 는 그 밖에 늘 비워 둘 높이(격자 아래 여백 등).
 */
export function useFillGrid(scroller: RefObject<HTMLElement | null>, cards: (cardWidth: number) => readonly number[], gap: number, reserve = 0): IFillGrid {
	const [size, setSize] = useState({ width: 0, height: 0 });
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
			setSize(current => current.width === width && current.height === height ? current : { width, height });
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		for (const extra of element.querySelectorAll<HTMLElement>('[data-fill-extra]')) {
			observer.observe(extra);
		}
		return () => observer.disconnect();
	}, [scroller, reserve]);
	return planFillGrid(size.width, size.height, cards, gap);
}
