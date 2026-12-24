// 세션에 하는 일: 이름 바꾸기, 재우기·깨우기, 숨기기, 지우기 (여럿 한꺼번에도).
// 대화 머리의 더 보기, 세션 목록과 일감 카드의 세션 줄에서 오른쪽 클릭으로 연다.

import { ArrowUpRight, Eye, EyeOff, FolderOpen, Pencil, Power, PowerOff, ShieldCheck, ShieldOff, Square, Trash2, Zap } from 'lucide-react';
import type { ISessionHubSession } from '@core/sessionHub';
import { confirmAction, confirmWithOption, type IConfirmOption, promptText } from '../components/Prompt';
import { clearReviewer, openReviewerDialog } from '../components/ReviewerDialog';
import { AwakeSun, MoonZzz } from '../components/SleepIcons';
import { moduleOn } from '../lib/modules';
import { hurryTask } from '../components/TaskActions';
import { hub, native } from '../lib/engine';
import { openChat } from '../lib/nav';
import { isHelperSession } from '../lib/sessionListSort';
import { attempt, getState, toast } from '../lib/store';

/** 메뉴는 열 때의 세션을 쥐고 있다. 그 뒤 일을 시작했을 수 있으니 묻기 전에 지금 상태를 읽는다. */
function latest(session: ISessionHubSession): ISessionHubSession {
	return getState().snapshot?.sessions.find(item => item.id === session.id) ?? session;
}

export async function renameSession(session: ISessionHubSession): Promise<void> {
	const name = (await promptText('세션 이름 바꾸기', session.name))?.trim();
	if (name && name !== session.name) {
		await attempt(hub.updateSession(session.id, { name }), '이름을 바꾸지 못했습니다');
	}
}

/** 세션을 지울 때 대화 기록까지 지울지 고르는 칸. */
const DELETE_HISTORY_OPTION: IConfirmOption = {
	label: '대화 기록도 지우기',
	warning: '대화 기록과 보낸 첨부 파일을 PC에서 지웁니다. 되살릴 수 없습니다. 보고함의 보고는 남습니다.',
	action: '기록까지 지우기',
};

async function removeSession(session: ISessionHubSession): Promise<void> {
	const busy = session.state === 'busy' ? '\n일하는 중이라 하던 일을 멈추고 지웁니다.' : '';
	const answer = await confirmWithOption('세션 지우기', `'${session.name}' 세션을 지울까요?\n고르지 않으면 대화 기록은 PC에 남겨 둡니다.${busy}`, '지우기', true, DELETE_HISTORY_OPTION);
	if (!answer) {
		return;
	}
	try {
		await hub.deleteSession(session.id, answer.checked);
		toast(`'${session.name}' 세션을 ${answer.checked ? '대화 기록까지 ' : ''}지웠습니다`, 'ok');
	} catch (error) {
		toast(`지우지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, 'error');
	}
}

/** 고른 세션을 한꺼번에 지운다. 고르면 대화 기록까지 지운다. done 에는 지우지 못한 세션의 ID 를 준다. */
export async function deleteSessions(targets: readonly ISessionHubSession[], done: (left: readonly string[]) => void): Promise<void> {
	const busy = targets.filter(session => session.state === 'busy').length;
	const names = targets.slice(0, 6).map(session => `· ${session.name}`).join('\n') + (targets.length > 6 ? `\n외 ${targets.length - 6}개` : '');
	const answer = await confirmWithOption('세션 지우기', `고른 세션 ${targets.length}개를 지울까요?\n${names}\n고르지 않으면 대화 기록은 PC에 남겨 둡니다.${busy ? `\n일하는 중인 세션 ${busy}개는 하던 일을 멈추고 지웁니다.` : ''}`, '지우기', true, DELETE_HISTORY_OPTION);
	if (!answer) {
		return;
	}
	const results = await Promise.allSettled(targets.map(session => hub.deleteSession(session.id, answer.checked)));
	const failed = results.flatMap((result, index) => result.status === 'rejected' ? [{ session: targets[index], error: result.reason instanceof Error ? result.reason.message : String(result.reason) }] : []);
	done(failed.map(item => item.session.id));
	toast(failed.length ? `${targets.length - failed.length}개 지움, ${failed.length}개 실패: ${failed.slice(0, 3).map(item => `${item.session.name}(${item.error})`).join(', ')}` : `세션 ${targets.length}개를 ${answer.checked ? '대화 기록까지 ' : ''}지웠습니다`, failed.length ? 'error' : 'ok');
}

/** 숨기면 엔진이 프로세스를 끄고 리뷰어 지정도 푼다. 잃는 것이 있으면 먼저 묻는다. */
async function hideSession(session: ISessionHubSession): Promise<void> {
	const lost = [...(session.state === 'busy' ? ['일하는 중이라 하던 일을 멈춥니다.'] : []), ...(session.reviewer ? ['리뷰어 지정이 풀리고, 적어 둔 역할이 지워집니다.'] : [])];
	if (lost.length && !await confirmAction('세션 숨기기', `'${session.name}' 세션을 숨길까요?\n${lost.join('\n')}`, '숨기기', true)) {
		return;
	}
	await attempt(hub.updateSession(session.id, { hidden: true }));
}

export function sessionMenu(session: ISessionHubSession) {
	const busy = session.state === 'busy';
	const live = busy || session.state === 'awake';
	return [
		{ icon: ArrowUpRight, label: '대화 열기', onSelect: () => openChat(session.id) },
		...(busy ? [
			...(moduleOn('task-push') ? [{ icon: Zap, label: '서두르기 (나눌 수 있는 일은 도우미에게 맡김)', onSelect: () => void hurryTask({ sessionId: session.id }, session.name) }] : []),
			{ icon: Square, label: '하던 일 멈추기', onSelect: () => void attempt(hub.interrupt(session.id)) },
		] : []),
		{ icon: Pencil, label: '이름 바꾸기', onSelect: () => void renameSession(session) },
		live
			// 지금 프로세스를 끄고 켜는 동작은 전원 그림. 해·달은 아래 '늘 깨어 있기' 옵션에만 쓴다.
			? { icon: PowerOff, label: '재우기 (프로세스 끄기)', onSelect: () => void attempt(hub.sleep(session.id)), disabled: busy }
			: { icon: Power, label: '깨우기 (프로세스 켜기)', onSelect: () => void attempt(hub.wake(session.id)) },
		// 늘 깨어 있기: 켜면 유휴로 넘어가지 않는다(해), 끄면 오래 쉴 때 유휴로 넘어간다(달과 zzz).
		session.keepAwake
			? { icon: MoonZzz, label: session.reviewer ? '늘 깨어 있기 끄기 (리뷰어는 늘 깨어 있음)' : '늘 깨어 있기 끄기 (오래 쉬면 유휴로)', onSelect: () => void attempt(hub.updateSession(session.id, { keepAwake: false })), disabled: !!session.reviewer }
			: { icon: AwakeSun, label: '늘 깨어 있기 (유휴로 넘어가지 않음)', onSelect: () => void attempt(hub.updateSession(session.id, { keepAwake: true })) },
		// 리뷰어: 사용자가 정한 역할만 하고 늘 깨어 있으며 정리되지 않는다. 세션 버스 공지로 모든 세션에 알린다
		...(moduleOn('reviewer') ? [session.reviewer
			? { icon: ShieldCheck, label: '리뷰어 역할 고치기', onSelect: () => openReviewerDialog(session) }
			: { icon: ShieldCheck, label: '리뷰어로 지정…', onSelect: () => openReviewerDialog(session), disabled: isHelperSession(session) || session.hidden }] : []),
		...(session.reviewer ? [{ icon: ShieldOff, label: '리뷰어 지정 풀기', onSelect: () => void clearReviewer(session) }] : []),
		// 숨기면 대화 화면의 세션 목록과 관리창 일감 카드에 나오지 않는다. 목록 머리의 눈 단추로 다시 볼 수 있다.
		session.hidden
			? { icon: Eye, label: '숨기기 풀기', onSelect: () => void attempt(hub.updateSession(session.id, { hidden: false })) }
			: { icon: EyeOff, label: '숨기기 (세션 목록·일감 카드에서)', onSelect: () => void hideSession(latest(session)) },
		{ icon: FolderOpen, label: '작업 폴더 열기', onSelect: () => void native?.openPath((session.mainFolder ?? session.cwd)) },
		'divider' as const,
		{ icon: Trash2, label: '세션 지우기', danger: true, onSelect: () => void removeSession(latest(session)) },
	];
}
