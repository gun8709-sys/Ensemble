// 늘 깨어 있기 표시: 깨어 있게 둠 = 해, 오래 쉬면 유휴(재움)로 넘어감 = 달과 zzz.

import { createLucideIcon, Sun } from 'lucide-react';
import type { ISessionHubSession } from '@core/sessionHub';
import { hub } from '../lib/engine';
import { attempt, toast } from '../lib/store';
import { IconButton } from './ui';

/** 달 옆에 zzz 가 떠 있는 그림. 크기·색은 lucide 그림과 같이 다룬다. */
export const MoonZzz = createLucideIcon('moon-zzz', [
	// lucide 달을 조금 줄여 왼쪽 아래로 옮기고, 오른쪽 위에 커지며 올라가는 z 셋.
	['path', { d: 'M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401', transform: 'translate(-1 3.5) scale(0.85)', key: 'moon' }],
	['path', { d: 'M13 6.5h2.5L13 9h2.5', strokeWidth: 1.6, key: 'z1' }],
	['path', { d: 'M16.5 3.2h3l-3 3h3', strokeWidth: 1.8, key: 'z2' }],
	['path', { d: 'M20 .3h3.4L20 3.7h3.4', key: 'z3' }],
]);

export const AwakeSun = Sun;

/** 늘 깨어 있기 단추의 그림과 설명. */
export function keepAwakeLook(keepAwake: boolean, reviewer: boolean): { icon: typeof Sun; label: string } {
	if (reviewer) {
		return { icon: AwakeSun, label: '늘 깨어 있음 (리뷰어는 유휴로 넘어가지 않음)' };
	}
	return keepAwake
		? { icon: AwakeSun, label: '늘 깨어 있음 · 유휴로 넘어가지 않습니다\n누르면 오래 쉴 때 재웁니다' }
		: { icon: MoonZzz, label: '오래 쉬면 유휴로 넘어갑니다(재우고 정리)\n누르면 늘 깨어 있게 합니다' };
}

/** 늘 깨어 있기 토글 단추. 카드와 대화 머리줄에 늘 보인다. */
export function KeepAwakeToggle({ session, size = 'xs' }: { session: ISessionHubSession; size?: 'xs' | 'sm' }) {
	const reviewer = !!session.reviewer;
	const on = session.keepAwake || reviewer;
	const look = keepAwakeLook(on, reviewer);
	return (
		<IconButton
			icon={look.icon}
			size={size}
			tone={on ? 'warn' : 'ghost'}
			// 풍선은 줄바꿈을 그대로 보이게, 화면 읽기에는 한 줄로.
			label={<span className="whitespace-pre-line">{look.label}</span>}
			aria-label={look.label.replace(/\n/g, ' ')}
			aria-pressed={on}
			onClick={event => {
				event.stopPropagation();
				if (reviewer) {
					toast('리뷰어는 늘 깨어 있습니다. 리뷰어 지정을 풀면 바꿀 수 있습니다.');
					return;
				}
				// 실패하면 attempt 가 오류를 알리고 undefined 를 돌려준다. 그때는 성공 알림을 띄우지 않는다.
				void attempt(hub.updateSession(session.id, { keepAwake: !session.keepAwake }), '바꾸지 못했습니다').then(result => {
					if (result) {
						toast(session.keepAwake ? '이제 오래 쉬면 유휴로 넘어갑니다' : '늘 깨어 있게 했습니다. 유휴로 넘어가지 않습니다', 'ok');
					}
				});
			}}
		/>
	);
}
