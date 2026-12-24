// 관리창 머리의 테스트 데이터 정리 단추.

import { BrushCleaning } from 'lucide-react';
import { type ISessionHubSession } from '@core/sessionHub';
import { attempt, toast, useStore } from '@ui/lib/store';
import { hub } from '@ui/lib/engine';
import { IconButton } from '@ui/components/ui';
import { confirmAction } from '@ui/components/Prompt';
import type { IModuleView } from '../view';
import { openChat } from '@ui/lib/nav';

/** 앙상블 세션들이 남긴 시험 자료와 부산물을 정리할 담당에게 맡긴다. 이미 정리 중이면 그 대화를 연다. */
async function startCleanup(running: ISessionHubSession | undefined): Promise<void> {
	if (running) {
		openChat(running.id);
		toast('이미 정리하는 중입니다. 정리 담당의 대화를 열었습니다');
		return;
	}
	if (!await confirmAction('테스트 데이터 정리', [
		'앙상블 세션들이 일하며 만든 시험 자료와 부산물을 정리할 담당 에이전트에게 맡길까요?',
		'',
		'1. 담당이 남아 있는 시험 자료·빌드 부산물·임시 파일을 조사합니다.',
		'2. 남길 것과 지울 것을 정리해 이 관리창의 ‘확인할 것’으로 물어봅니다.',
		'3. 승인한 것만 지웁니다. 묻지 않고 지우는 것은 없습니다.',
	].join('\n'), '정리 맡기기')) {
		return;
	}
	const result = await attempt(hub.startCleanup(), '정리를 맡기지 못했습니다');
	if (!result) {
		return;
	}
	if (result.existing) {
		openChat(result.sessionId);
		toast('이미 정리하는 중입니다. 정리 담당의 대화를 열었습니다');
	} else {
		toast('정리 담당이 조사를 시작했습니다. 지울 것을 정하면 ‘확인할 것’으로 물어봅니다', 'ok');
	}
}

function CleanupButton() {
	const cleaning = useStore(state => state.snapshot?.sessions.find(session => session.cleanup && (session.state === 'busy' || session.pendingQuestions > 0)));
	return <IconButton icon={BrushCleaning} label={cleaning ? '테스트 데이터 정리 중 · 눌러서 정리 담당의 대화 열기' : '테스트 데이터 정리 · 시험 자료와 부산물을 조사해 물어본 뒤 지웁니다'} className={cleaning ? 'text-accent' : undefined} onClick={() => void startCleanup(cleaning)} />;
}

export default { centerAction: CleanupButton } satisfies IModuleView as IModuleView;
