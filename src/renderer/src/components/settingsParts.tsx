// 설정 구역이 함께 쓰는 조각.

import { motion } from 'motion/react';
import { type ReactNode } from 'react';
import { EASE } from './ui';
import { Tip } from './Floating';
import type { LucideIcon } from 'lucide-react';

export function Section({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
	return (
		<motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }} className="rounded-2xl border border-line bg-panel p-4">
			<div className="mb-3 flex items-center gap-2">
				<Icon size={16} className="text-accent" />
				<div className="flex-1 text-[13.5px] font-semibold">{title}</div>
				{action}
			</div>
			{children}
		</motion.section>
	);
}

export function Toggle({ on, onChange, label, disabled }: { disabled?: boolean; on: boolean; onChange: (value: boolean) => void; label: string }) {
	return (
		<Tip label={label}>
			<button type="button" role="switch" disabled={disabled} aria-label={label} aria-checked={on} onClick={() => onChange(!on)} className={`relative h-5 w-9 rounded-full disabled:opacity-50 transition-colors duration-200 ${on ? 'bg-accent' : 'bg-line-strong'}`}>
				<motion.span className="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow" animate={{ left: on ? 18 : 2 }} transition={{ duration: 0.18, ease: EASE }} />
			</button>
		</Tip>
	);
}

/** 저장이 됐는지 (attempt 는 실패하면 알림을 띄우고 undefined). */
export const saved = (work: Promise<unknown>) => work.then(result => result !== undefined);
