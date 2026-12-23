import { ArrowDownToLine, ArrowUpToLine } from 'lucide-react';
import { RefObject, useEffect, useState } from 'react';
import { cx } from '../lib/format';
import { IconButton } from './ui';

/**
 * 긴 화면의 맨 위·맨 아래로 가는 단추. 스크롤 칸을 감싼 상자(relative) 오른쪽 아래에 떠 있고, 그쪽이 반 화면 넘게 남았을 때만 보인다.
 * 하나만 보여도 자리는 그대로 두어, 잇따라 눌렀을 때 반대쪽 단추가 눌리지 않게 한다.
 */
export function ScrollEnds({ scroller }: { scroller: RefObject<HTMLElement | null> }) {
	const [far, setFar] = useState({ up: false, down: false });
	useEffect(() => {
		const element = scroller.current;
		if (!element) {
			return;
		}
		const check = () => {
			const near = element.clientHeight / 2;
			const up = element.scrollTop > near;
			const down = element.scrollHeight - element.clientHeight - element.scrollTop > near;
			setFar(current => current.up === up && current.down === down ? current : { up, down });
		};
		const observer = new ResizeObserver(check);
		observer.observe(element);
		for (const child of element.children) {
			observer.observe(child);
		}
		element.addEventListener('scroll', check, { passive: true });
		return () => {
			observer.disconnect();
			element.removeEventListener('scroll', check);
		};
	}, [scroller]);
	const go = (top: number) => scroller.current?.scrollTo({ top });
	const look = 'border border-line bg-raised shadow-md';
	return (
		<div className="pointer-events-none absolute bottom-3 right-4 z-10 flex flex-col gap-1.5">
			<IconButton icon={ArrowUpToLine} label="맨 위로" placement="left" className={cx(look, far.up ? 'pointer-events-auto' : 'invisible')} onClick={() => go(0)} />
			<IconButton icon={ArrowDownToLine} label="맨 아래로" placement="left" className={cx(look, far.down ? 'pointer-events-auto' : 'invisible')} onClick={() => go(scroller.current!.scrollHeight)} />
		</div>
	);
}
