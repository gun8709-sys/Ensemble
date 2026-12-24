// 설정 › 앙상블 업데이트.

import { CloudDownload, FileText, RotateCw, RefreshCw, Zap } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { type IPcPatchNotes, type IPcUpdateStatus } from '@core/pcUpdate';
import { attempt, useStore } from '@ui/lib/store';
import { formatAgo } from '@ui/lib/format';
import { native, transport, updater } from '@ui/lib/engine';
import { Chip, Dialog, IconButton } from '@ui/components/ui';
import { Tip } from '@ui/components/Floating';
import { Section } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

/** 빌드 번호(빌드 시각)를 사람이 읽는 날짜로. 0 이면 개발 실행. */
function buildLabel(build: number): string {
	return build ? new Date(build).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' 빌드' : '개발 실행';
}

/** 받아 둔 패치를 언제 어떻게 적용하는지. */
function applyLine(apply: IPcUpdateStatus['apply']): string {
	if (!apply || apply.mode === 'restart') {
		return '앱 바깥 틀이 바뀌어 다시 시작해야 적용됩니다 (하던 대화는 그대로 남습니다)';
	}
	if (apply.requested) {
		return '적용하는 중 · 창이 잠깐 새로 고쳐집니다';
	}
	return apply.busy
		? `일하는 세션 ${apply.busy}개가 끝나면 저절로 적용합니다 (앙상블은 꺼지지 않습니다)`
		: '곧 저절로 적용합니다 (앙상블은 꺼지지 않고 창만 잠깐 새로 고쳐집니다)';
}

/** 패치 노트에 보일 때 (월/일 시:분). */
function noteTime(at: number): string {
	const date = new Date(at);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 패치 노트 대화상자: 패치에 든 커밋을 새것부터 보인다. */
function PatchNotesDialog({ open, onClose, title, notes }: { open: boolean; onClose: () => void; title: string; notes: IPcPatchNotes | undefined }) {
	return (
		<Dialog open={open} onClose={onClose} title={title} icon={FileText} width="max-w-xl">
			<div className="max-h-[60vh] space-y-1 overflow-y-auto px-4 py-3 text-[12.5px]">
				{notes?.uncommitted && (
					<div className="mb-2 rounded-lg bg-sunken px-2.5 py-1.5 text-[11.5px] text-warn">
						커밋하지 않은 변경도 함께 들어 있는 빌드입니다.{notes.dirty?.length ? '' : ' 아래 목록에 없는 변경이 더 있을 수 있습니다.'}
						{notes.dirty?.length ? <div className="mt-1 break-all font-mono text-[10.5px] text-muted">{notes.dirty.join(' · ')}</div> : null}
					</div>
				)}
				{!notes ? (
					<div className="py-6 text-center text-faint">이 패치에는 패치 노트가 없습니다 (노트를 넣기 전에 만든 패치).</div>
				) : !notes.notes.length ? (
					<div className="py-6 text-center text-faint">{notes.uncommitted ? '새 커밋은 없고 커밋하지 않은 변경만 바뀐 빌드입니다.' : '지금 쓰는 패치와 같은 커밋으로 만든 빌드입니다.'}</div>
				) : notes.notes.map(item => (
					<div key={item.hash} className="flex items-baseline gap-2 rounded-md px-1 py-0.5 hover:bg-sunken">
						<span className="w-[72px] shrink-0 tabular-nums text-faint">{noteTime(item.at)}</span>
						<span className="min-w-0 flex-1">{item.title}</span>
						<span className="shrink-0 font-mono text-[10.5px] text-faint">{item.hash.slice(0, 7)}</span>
					</div>
				))}
			</div>
		</Dialog>
	);
}

/** PC 앱 업데이트: NAS·개발 폴더에서 받아 둔 패치를 끄지 않고 적용한다. 앱 바깥 틀이 바뀐 패치만 다시 시작한다. */
function UpdateSection() {
	const status = useStore(state => state.update);
	const [checking, setChecking] = useState(false);
	const [note, setNote] = useState<string | undefined>();
	/** 열어 본 패치 노트: 지금 쓰는 패치 또는 받아 둔 새 패치. */
	const [notesOf, setNotesOf] = useState<'current' | 'ready' | undefined>();
	if (!transport.local || !status) {
		return null;
	}
	const busy = checking || status.state === 'checking' || status.state === 'downloading';
	const line = status.state === 'checking' ? 'NAS 에서 새 버전을 찾는 중'
		: status.state === 'downloading' ? '새 버전을 받는 중'
			: status.state === 'ready' ? undefined
				: status.state === 'idle' ? (status.checkedAt ? `최신입니다 · ${formatAgo(status.checkedAt)} 확인` : '아직 확인하지 않았습니다')
					: status.message ?? '';
	return (
		<Section icon={CloudDownload} title="앙상블 업데이트" action={
			<IconButton icon={RefreshCw} label="NAS 에서 새 버전 확인" disabled={busy} className={busy ? '[&_svg]:animate-spin' : ''} onClick={async () => {
				setChecking(true);
				setNote(undefined);
				const result = await attempt(updater.check(), '확인하지 못했습니다');
				setChecking(false);
				if (result?.message && result.state !== 'error' && result.state !== 'off') {
					setNote(result.message);
				}
			}} />
		}>
			<div className="space-y-3 text-[12.5px]">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-muted">지금</span>
					<span className="font-medium">{status.current.version}</span>
					<span className="text-faint">{buildLabel(status.current.build)}</span>
					{status.current.patched && (
						<Tip label="패치 노트 보기 · 이 패치에 든 변경">
							<button type="button" onClick={() => setNotesOf('current')} className="rounded-md transition hover:brightness-95 active:scale-95">
								<Chip tone="accent"><FileText size={10} />패치</Chip>
							</button>
						</Tip>
					)}
				</div>
				{status.ready ? (
					<motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-3 rounded-xl p-3 grad-soft ring-1 ring-[color-mix(in_srgb,var(--g2)_25%,transparent)]">
						<CloudDownload size={16} className="shrink-0 text-accent" />
						<div className="min-w-0 flex-1">
							<div className="font-medium">새 버전 {status.ready.version} 준비됨</div>
							<div className="text-[11.5px] text-muted">{buildLabel(status.ready.build)} · {applyLine(status.apply)}</div>
							<button type="button" onClick={() => setNotesOf('ready')} className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-accent hover:underline">
								<FileText size={11} />{!status.ready.notes ? '패치 노트 보기'
									: !status.ready.notes.notes.length && status.ready.notes.uncommitted ? '커밋 안 한 변경만 있음 · 보기' : `바뀐 것 ${status.ready.notes.notes.length}개 보기`}
							</button>
						</div>
						{status.apply?.mode === 'hot' ? (
							<Tip label={status.apply.busy ? `일하는 세션 ${status.apply.busy}개는 잠깐 끊겼다가 새 코드로 이어서 합니다` : '앙상블을 끄지 않고 지금 적용합니다 (창만 잠깐 새로 고쳐짐)'}>
								<button type="button" disabled={status.apply.requested} onClick={() => void attempt(updater.apply(), '적용하지 못했습니다')} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white shadow-sm hover:brightness-110 disabled:opacity-60">
									<Zap size={13} />{status.apply.requested ? '적용하는 중' : '지금 적용'}
								</button>
							</Tip>
						) : (
							<button type="button" onClick={() => native?.restart()} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white shadow-sm hover:brightness-110">
								<RotateCw size={13} />다시 시작
							</button>
						)}
					</motion.div>
				) : (
					<div className={status.state === 'error' ? 'text-bad' : status.state === 'off' ? 'text-warn' : 'text-muted'}>{line}</div>
				)}
				{note && <div className="text-[11.5px] text-faint">{note}</div>}
			</div>
			<PatchNotesDialog open={!!notesOf} onClose={() => setNotesOf(undefined)}
				title={notesOf === 'ready' && status.ready ? `새 버전 ${status.ready.version} 패치 노트 · ${buildLabel(status.ready.build)}` : `지금 쓰는 패치 노트 · ${buildLabel(status.current.build)}`}
				notes={notesOf === 'ready' ? status.ready?.notes : status.currentNotes} />
		</Section>
	);
}

export default { settings: { order: 60, Section: UpdateSection } } satisfies IModuleView as IModuleView;
