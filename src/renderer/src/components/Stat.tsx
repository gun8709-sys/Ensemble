// 맨 위 상태 띠의 칸.

import type { LucideIcon } from 'lucide-react';
import { cx } from '../lib/format';
import { Tip } from './Floating';

/** 숫자 하나와 그림. 마우스를 올리면 무엇인지 보인다. 누르는 동작이 있으면 단추가 된다. */
export function Stat({ icon: Icon, value, label, tone, onClick }: { icon: LucideIcon; value: React.ReactNode; label: string; tone?: string; onClick?: () => void }) {
	const className = cx('no-drag inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] tabular-nums', tone ?? 'text-muted', onClick && 'transition-colors duration-150 hover:bg-sunken');
	return (
		<Tip label={label} placement="bottom">
			{onClick
				? <button type="button" className={className} onClick={onClick}><Icon size={14} />{value}</button>
				: <span className={className}><Icon size={14} />{value}</span>}
		</Tip>
	);
}
