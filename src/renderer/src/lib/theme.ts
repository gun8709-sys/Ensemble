// 밝은·어두운 테마와 그라데이션 색. 밝기는 고르지 않으면 시스템을 따른다.

import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** 고를 수 있는 그라데이션. 색은 index.css 의 [data-gradient] 규칙에 있다. */
export const GRADIENTS = [
	{ id: 'aurora', label: '오로라' },
	{ id: 'ocean', label: '바다' },
	{ id: 'nebula', label: '은하' },
	{ id: 'blossom', label: '벚꽃' },
	{ id: 'sunset', label: '노을' },
	{ id: 'forest', label: '숲' },
	{ id: 'plain', label: '단색 (그라데이션 없음)' },
] as const;

type GradientChoice = typeof GRADIENTS[number]['id'];

const KEY = 'ensemble.theme';
const GRADIENT_KEY = 'ensemble.gradient';
const media = window.matchMedia('(prefers-color-scheme: dark)');
let choice: ThemeChoice = (localStorage.getItem(KEY) as ThemeChoice | null) ?? 'system';
let gradient: GradientChoice = readGradient();
const listeners = new Set<() => void>();

function readGradient(): GradientChoice {
	const saved = localStorage.getItem(GRADIENT_KEY);
	return GRADIENTS.some(item => item.id === saved) ? saved as GradientChoice : 'aurora';
}

function apply(): void {
	const root = document.documentElement;
	const dark = choice === 'dark' || (choice === 'system' && media.matches);
	root.classList.toggle('dark', dark);
	root.dataset['gradient'] = gradient;
	// Electron 창과 제목 표시줄에도 현재 CSS 색을 그대로 전달한다.
	const styles = getComputedStyle(root);
	const context = document.createElement('canvas').getContext('2d');
	if (context) {
		context.fillStyle = styles.getPropertyValue('--c-base').trim();
		const background = context.fillStyle;
		context.fillStyle = styles.getPropertyValue('--c-fg').trim();
		window.ensemble?.native.setTheme(choice, background, context.fillStyle);
	}
}

function notify(): void {
	for (const listener of [...listeners]) {
		listener();
	}
}

media.addEventListener('change', apply);
apply();

export function setTheme(next: ThemeChoice): void {
	choice = next;
	localStorage.setItem(KEY, next);
	apply();
	notify();
}

export function setGradient(next: GradientChoice): void {
	gradient = next;
	localStorage.setItem(GRADIENT_KEY, next);
	apply();
	notify();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useTheme(): ThemeChoice {
	return useSyncExternalStore(subscribe, () => choice);
}

export function useGradient(): GradientChoice {
	return useSyncExternalStore(subscribe, () => gradient);
}
