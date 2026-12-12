// 리뷰어 지정 창. 세션 하나를 리뷰어로 정하고 역할(리뷰어가 할 일)과 리뷰를 받아야 하는 작업을 적는다.
// 지정하면 앙상블이 세션 버스에 공지를 걸어 버스의 모든 세션이 알게 한다 (지정·바뀜·해제 때 메시지, 새로 시작하는 세션은 시작 안내문).
// 리뷰어 세션은 늘 깨어 있고, 오래 쉬어도 정리되지 않으며, 지시 배정·도우미 대상에서 빠진다.

import { ShieldCheck } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ISessionHubSession } from '@core/sessionHub';
import { hub } from '../lib/engine';
import { attempt, toast } from '../lib/store';
import { Tip } from './Floating';
import { Dialog } from './ui';

/** 리뷰어 표시: 이름 옆 방패 그림. 마우스를 올리면(휴대폰은 길게 누르면) 역할과 리뷰 받을 작업이 보인다. 리뷰어가 아니면 그리지 않는다. */
export function ReviewerMark({ session, size = 13 }: { session: ISessionHubSession; size?: number }) {
	if (!session.reviewer) {
		return null;
	}
	return (
		<Tip label={<span className="whitespace-pre-line">{`리뷰어 · ${session.reviewer.role}\n리뷰 받을 작업: ${session.reviewer.scope}`}</span>}>
			<span className="inline-flex shrink-0 text-accent" aria-label="리뷰어"><ShieldCheck size={size} /></span>
		</Tip>
	);
}

/** 처음 지정할 때 «리뷰를 받아야 하는 작업» 기본값. */
export const DEFAULT_REVIEW_SCOPE = '코드를 고친 뒤 끝났다고 보고하거나 커밋하기 전';

let current: ISessionHubSession | undefined;
const listeners = new Set<() => void>();

function set(next: ISessionHubSession | undefined): void {
	current = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

/** 리뷰어 지정 창을 연다 (이미 리뷰어면 역할 고치기·해제). */
export function openReviewerDialog(session: ISessionHubSession): void {
	set(session);
}

/** 리뷰어 지정을 푼다. */
export async function clearReviewer(session: ISessionHubSession): Promise<void> {
	const done = await attempt(hub.updateSession(session.id, { reviewer: null }), '리뷰어 지정을 풀지 못했습니다');
	if (done) {
		toast(`'${session.name}' 세션의 리뷰어 지정을 풀었습니다. 버스의 세션들에 알렸습니다`, 'ok');
	}
}

export function ReviewerDialogHost() {
	const session = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => current);
	const [role, setRole] = useState('');
	const [scope, setScope] = useState('');
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setRole(session?.reviewer?.role ?? '');
		setScope(session?.reviewer?.scope ?? DEFAULT_REVIEW_SCOPE);
		setSaving(false);
	}, [session]);

	const close = () => set(undefined);
	const editing = !!session?.reviewer;
	const save = async () => {
		if (!session || !role.trim() || !scope.trim()) {
			return;
		}
		setSaving(true);
		const done = await attempt(hub.updateSession(session.id, { reviewer: { role: role.trim(), scope: scope.trim() } }), editing ? '리뷰어 역할을 고치지 못했습니다' : '리뷰어로 지정하지 못했습니다');
		setSaving(false);
		if (done) {
			toast(editing ? `'${session.name}' 리뷰어 역할을 고쳤습니다. 버스의 세션들에 알렸습니다` : `'${session.name}' 세션을 리뷰어로 정했습니다. 버스의 세션들에 공지했습니다`, 'ok');
			close();
		}
	};

	return (
		<Dialog open={!!session} onClose={close} title={session ? `${session.name} — ${editing ? '리뷰어 역할 고치기' : '리뷰어로 지정'}` : ''} icon={ShieldCheck} width="max-w-lg">
			{session && (
				<form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-3">
					<p className="text-[12.5px] leading-relaxed text-muted">
						리뷰어는 늘 깨어 있고, 오래 쉬어도 정리되지 않으며, 지시 배정·도우미 대상에서 빠집니다.
						지정하면 세션 버스에 공지가 걸려 지금 있는 세션들은 메시지로, 나중에 시작하는 세션들은 시작할 때 알게 됩니다.
					</p>
					<label className="block space-y-1">
						<span className="text-[12.5px] font-medium">역할 (리뷰어가 할 일)</span>
						<textarea autoFocus rows={4} value={role} onChange={event => setRole(event.target.value)} maxLength={4000}
							placeholder="예: 코드 리뷰어 — 고친 코드의 정확성·회귀·시험 누락을 보고, 막을 결함과 권장 사항을 나눠 답한다"
							className="w-full resize-y rounded-lg border border-line bg-sunken px-3 py-2 text-[13px] outline-none focus:border-accent" />
					</label>
					<label className="block space-y-1">
						<span className="text-[12.5px] font-medium">리뷰를 받아야 하는 작업</span>
						<textarea rows={2} value={scope} onChange={event => setScope(event.target.value)} maxLength={2000}
							placeholder={DEFAULT_REVIEW_SCOPE}
							className="w-full resize-y rounded-lg border border-line bg-sunken px-3 py-2 text-[13px] outline-none focus:border-accent" />
						<span className="block text-[11.5px] text-faint">다른 세션들은 이 작업을 하면 끝났다고 보고하거나 커밋하기 전에 이 리뷰어에게 리뷰를 요청합니다.</span>
					</label>
					<div className="flex items-center justify-end gap-2">
						{editing && (
							<button type="button" onClick={() => { close(); void clearReviewer(session); }} className="mr-auto h-8 rounded-lg px-3 text-[12.5px] text-bad hover:bg-bad-soft">리뷰어 지정 풀기</button>
						)}
						<button type="button" onClick={close} className="h-8 rounded-lg px-3 text-[12.5px] text-muted hover:bg-sunken">취소</button>
						<button type="submit" disabled={saving || !role.trim() || !scope.trim()} className="h-8 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white disabled:opacity-50">
							{editing ? '고치기' : '리뷰어로 지정'}
						</button>
					</div>
				</form>
			)}
		</Dialog>
	);
}
