// 멈춘 일 깨우기. 상태 띠의 단추와 관리창의 ‘확인할 것’이 함께 쓴다.

import { hub } from './engine';
import { attempt, toast } from './store';

/** 멈춘 세션을 깨워 하던 일을 이어서 하게 한다. sessionIds 를 주지 않으면 모두 깨운다. */
export async function resumeStalled(sessionIds?: readonly string[]): Promise<void> {
	const result = await attempt(hub.resumeStalled(sessionIds), '멈춘 일을 깨우지 못했습니다');
	if (!result) {
		return;
	}
	if (!result.resumed.length && !result.failed.length) {
		toast('깨울 멈춘 일이 없습니다');
		return;
	}
	toast(result.failed.length
		? `${result.resumed.length}개 세션을 깨움, ${result.failed.length}개 실패: ${result.failed.map(item => `${item.name}(${item.error})`).join(', ')}`
		: `멈춘 일 ${result.resumed.length}개를 이어서 합니다: ${result.resumed.join(', ')}`, result.failed.length ? 'error' : 'ok');
}
