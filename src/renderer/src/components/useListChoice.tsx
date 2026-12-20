import { useState } from 'react';

export function useListChoice<T extends string>(key: string, labels: Record<T, string>, fallback: T, label: string) {
	const [choice, setChoice] = useState<T>(() => {
		const saved = localStorage.getItem(key);
		return saved && Object.hasOwn(labels, saved) ? saved as T : fallback;
	});
	const select = (
		<select aria-label={label} title={label} value={choice} onChange={event => {
			const value = event.target.value as T;
			setChoice(value);
			localStorage.setItem(key, value);
		}} className="h-7 min-w-0 rounded-md border border-line bg-panel px-1 text-[11.5px] text-muted hover:text-fg focus-visible:outline-accent">
			{(Object.keys(labels) as T[]).map(value => <option key={value} value={value}>{labels[value]}</option>)}
		</select>
	);
	return [choice, select] as const;
}
