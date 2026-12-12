// 글 입력·확인을 묻는 작은 창. window.prompt 는 Electron 에서 쓸 수 없어 직접 만든다.

import { AlertTriangle, Pencil } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ReviewerDialogHost } from './ReviewerDialog';
import { Dialog } from './ui';

type Request =
	| { readonly kind: 'text'; readonly title: string; readonly value: string; readonly placeholder?: string; readonly resolve: (value: string | undefined) => void }
	| { readonly kind: 'confirm'; readonly title: string; readonly body: string; readonly action: string; readonly danger: boolean; readonly option?: IConfirmOption; readonly resolve: (value: boolean, checked: boolean) => void };

/** 확인 창 안의 고를 칸 하나 (예: 대화 기록도 지우기). */
export interface IConfirmOption {
	readonly label: string;
	/** 칸을 골랐을 때 보이는 경고. */
	readonly warning?: string;
	/** 칸을 골랐을 때 실행 단추의 글. */
	readonly action?: string;
}

let current: Request | undefined;
const listeners = new Set<() => void>();

function set(next: Request | undefined): void {
	current = next;
	for (const listener of [...listeners]) {
		listener();
	}
}

export function promptText(title: string, value = '', placeholder?: string): Promise<string | undefined> {
	return new Promise(resolve => set({ kind: 'text', title, value, placeholder, resolve }));
}

export function confirmAction(title: string, body: string, action = '확인', danger = false): Promise<boolean> {
	return new Promise(resolve => set({ kind: 'confirm', title, body, action, danger, resolve }));
}

/** 고를 칸이 있는 확인 창. 취소하면 undefined, 실행하면 칸을 골랐는지 돌려준다. */
export function confirmWithOption(title: string, body: string, action: string, danger: boolean, option: IConfirmOption): Promise<{ readonly checked: boolean } | undefined> {
	return new Promise(resolve => set({ kind: 'confirm', title, body, action, danger, option, resolve: (ok, checked) => resolve(ok ? { checked } : undefined) }));
}

export function PromptHost() {
	const request = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => current);
	const [value, setValue] = useState('');
	const [checked, setChecked] = useState(false);
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		setChecked(false);
		if (request?.kind === 'text') {
			setValue(request.value);
			setTimeout(() => input.current?.select(), 30);
		}
	}, [request]);

	const close = (answer?: string | boolean) => {
		if (!request) {
			return;
		}
		if (request.kind === 'text') {
			request.resolve(typeof answer === 'string' ? answer : undefined);
		} else {
			request.resolve(answer === true, checked);
		}
		set(undefined);
	};

	return (
		<>
		{/* 리뷰어 지정 창도 여기서 함께 띄운다 (앱 어디서든 openReviewerDialog 로 연다) */}
		<ReviewerDialogHost />
		<Dialog open={!!request} onClose={() => close()} title={request?.title ?? ''} icon={request?.kind === 'confirm' && request.danger ? AlertTriangle : Pencil} width="max-w-md">
			{request?.kind === 'text' && (
				<form onSubmit={event => { event.preventDefault(); close(value.trim()); }} className="space-y-3">
					<input ref={input} value={value} onChange={event => setValue(event.target.value)} placeholder={request.placeholder} className="h-9 w-full rounded-lg border border-line bg-sunken px-3 text-[13px] outline-none focus:border-accent" />
					<div className="flex justify-end gap-2">
						<button type="button" onClick={() => close()} className="h-8 rounded-lg px-3 text-[12.5px] text-muted hover:bg-sunken">취소</button>
						<button type="submit" disabled={!value.trim()} className="h-8 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white disabled:opacity-50">확인</button>
					</div>
				</form>
			)}
			{request?.kind === 'confirm' && (
				<div className="space-y-4">
					<div className="whitespace-pre-line text-[13px] text-muted">{request.body}</div>
					{request.option && (
						<label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-sunken px-3 py-2.5 text-[12.5px]">
							<input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} className="mt-0.5 size-3.5 shrink-0 accent-bad" />
							<span className="space-y-1">
								<span className="block text-fg">{request.option.label}</span>
								{checked && request.option.warning && <span className="block text-bad">{request.option.warning}</span>}
							</span>
						</label>
					)}
					<div className="flex justify-end gap-2">
						<button type="button" onClick={() => close(false)} className="h-8 rounded-lg px-3 text-[12.5px] text-muted hover:bg-sunken">취소</button>
						<button type="button" autoFocus onClick={() => close(true)} className={`h-8 rounded-lg px-3 text-[12.5px] font-medium text-white ${request.danger ? 'bg-bad' : 'bg-accent'}`}>{checked && request.option?.action ? request.option.action : request.action}</button>
					</div>
				</div>
			)}
		</Dialog>
		</>
	);
}
