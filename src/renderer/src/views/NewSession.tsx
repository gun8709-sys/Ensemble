// 새 세션 만들기: AI 종류, 이름, 작업 폴더, 그룹, 모델·노력·권한.

import { AlertTriangle, FolderOpen, History, Plus } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { IProviderOptions, SessionKind } from '@core/sessionHub';
import { Menu } from '../components/Floating';
import { Dialog, IconButton, KindGlyph, Segmented } from '../components/ui';
import { LoginGuide, useProvider } from '../components/Usage';
import { hub, native } from '../lib/engine';
import { defaultModelLabel, effortsFor } from '../lib/models';
import { openChat } from '../lib/nav';
import { attempt, useStore } from '../lib/store';

let openState: { groupId?: string } | undefined;
const listeners = new Set<() => void>();
function setOpen(value: { groupId?: string } | undefined): void {
	openState = value;
	for (const listener of [...listeners]) {
		listener();
	}
}

export function openNewSession(groupId?: string): void {
	setOpen({ groupId });
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="block">
			<div className="mb-1 text-[11.5px] font-medium text-muted">{label}</div>
			{children}
		</label>
	);
}

const inputClass = 'h-9 w-full rounded-lg border border-line bg-sunken px-3 text-[13px] outline-none transition-colors focus:border-accent';

function Select({ value, onChange, options, placeholder }: { value: string; onChange: (value: string) => void; options: readonly { id: string; label: string; description?: string; disabled?: boolean }[]; placeholder?: string }) {
	return (
		<select value={value} onChange={event => onChange(event.target.value)} className={`${inputClass} appearance-none`}>
			{placeholder !== undefined && <option value="">{placeholder}</option>}
			{options.map(option => <option key={option.id} value={option.id} disabled={option.disabled}>{option.label}{option.description ? ` — ${option.description}` : ''}</option>)}
		</select>
	);
}

export function NewSessionDialog() {
	const state = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => openState);
	const groups = useStore(app => app.snapshot?.groups);
	const defaultFolder = useStore(app => app.snapshot?.folderSettings?.defaultFolder);
	const defaultKind = useStore(app => app.snapshot?.sessionDefaults?.kind);
	const [selectedKind, setKind] = useState<SessionKind>();
	const kind = selectedKind ?? defaultKind ?? SessionKind.Claude;
	const [name, setName] = useState('');
	const [cwd, setCwd] = useState('');
	const [groupId, setGroupId] = useState('');
	const [options, setOptions] = useState<IProviderOptions | undefined>();
	const [model, setModel] = useState('');
	const [effort, setEffort] = useState('');
	const [permission, setPermission] = useState('');
	const [recent, setRecent] = useState<string[]>([]);
	const [loadFailed, setLoadFailed] = useState(false);
	const [creating, setCreating] = useState(false);
	const provider = useProvider(kind);

	useEffect(() => {
		if (!state) {
			return;
		}
		setGroupId(state.groupId ?? '');
		// 설정의 기본 폴더가 있으면 그것으로 시작한다 (비우면 세션 전용 폴더).
		setCwd(defaultFolder || '');
		void hub.getRecentFolders().then(setRecent, () => setRecent([]));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [state]);

	useEffect(() => {
		setLoadFailed(false);
		setOptions(undefined);
		if (!state) {
			setKind(undefined);
			return;
		}
		let active = true;
		void hub.getProviderOptions(kind).then(value => {
			if (!active) { return; }
			setOptions(value);
			setModel(value.defaultModel ?? '');
			setEffort(value.defaultEffort ?? '');
			setPermission(value.defaultPermissionMode);
		}, () => { if (active) { setLoadFailed(true); } });
		return () => { active = false; };
	}, [kind, state]);

	const close = () => setOpen(undefined);
	const blocked = provider && (!provider.installed || provider.loggedIn === false);

	const create = async () => {
		setCreating(true);
		const session = await attempt(hub.createSession({
			kind,
			name: name.trim() || undefined,
			cwd: cwd.trim() || undefined,
			groupId: groupId || undefined,
			model, effort,
			permissionMode: permission || undefined,
		}), '세션을 만들지 못했습니다');
		setCreating(false);
		if (session) {
			close();
			setName('');
			openChat(session.id);
		}
	};

	return (
		<Dialog open={!!state} onClose={close} title="새 세션" icon={Plus}>
			<div className="space-y-3.5">
				<Segmented<SessionKind> size="md" value={kind} onChange={setKind} options={[
					{ value: SessionKind.Claude, label: <KindGlyph kind="claude" withLabel /> },
					{ value: SessionKind.Codex, label: <KindGlyph kind="codex" withLabel /> },
				]} />
				{blocked && provider ? (
					<LoginGuide provider={provider} />
				) : (
					<>
						<Field label="이름 (비우면 하는 일에 맞춰 붙습니다)">
							<input value={name} onChange={event => setName(event.target.value)} placeholder="예: 로그인 화면" className={inputClass} autoFocus />
						</Field>
						<Field label="작업 폴더 (비우면 전용 폴더를 만듭니다)">
							<div className="flex gap-1.5">
								<input value={cwd} onChange={event => setCwd(event.target.value)} placeholder="C:\프로젝트" className={`${inputClass} selectable font-mono text-[12px]`} />
								{native && <IconButton icon={FolderOpen} size="lg" label="폴더 고르기" onClick={() => void native!.pickFolder(cwd || undefined).then(path => path && setCwd(path))} className="bg-sunken" />}
								{recent.length > 0 && (
									<Menu items={recent.slice(0, 12).map(path => ({ label: path, onSelect: () => setCwd(path) }))}>
										<IconButton icon={History} size="lg" label="최근 폴더" className="bg-sunken" />
									</Menu>
								)}
							</div>
						</Field>
						{groups && groups.length > 0 && (
							<Field label="그룹">
								<Select value={groupId} onChange={setGroupId} options={groups.map(group => ({ id: group.id, label: group.name }))} placeholder="그룹 없음" />
							</Field>
						)}
						{options && (
							<div className="grid grid-cols-3 gap-2">
								{options.models.length > 0 && <Field label="모델"><Select value={model} onChange={value => {
									setModel(value);
									// 새 모델이 받지 않는 생각 깊이는 기본으로 돌린다.
									if (effort && !effortsFor(options, value).some(item => item.id === effort)) {
										setEffort('');
									}
								}} options={options.models} placeholder={defaultModelLabel(options, true)} /></Field>}
								{options.efforts.length > 0 && <Field label="생각 깊이"><Select value={effort} onChange={setEffort} options={effortsFor(options, model)} placeholder="기본" /></Field>}
								<Field label="권한"><Select value={permission} onChange={setPermission} options={options.permissionModes} /></Field>
							</div>
						)}
						{loadFailed && <div className="text-[12px] text-bad">설정을 불러오지 못했습니다. 새 세션 창을 다시 열어 주세요.</div>}
						{options?.modelNotice && (
							<div className="flex items-start gap-2 text-[11.5px] text-muted"><AlertTriangle size={13} className="mt-px shrink-0 text-warn" />{options.modelNotice}</div>
						)}
						{options && !options.available && options.unavailableReason && (
							<div className="rounded-lg bg-bad-soft px-3 py-2 text-[12px] text-bad">{options.unavailableReason}</div>
						)}
						<div className="flex justify-end gap-2 pt-1">
							<button type="button" onClick={close} className="h-9 rounded-lg px-4 text-[13px] text-muted hover:bg-sunken">취소</button>
							<button type="button" disabled={creating || !options?.available || options.kind !== kind} onClick={() => void create()} className="h-9 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:brightness-110 disabled:opacity-50">만들기</button>
						</div>
					</>
				)}
			</div>
		</Dialog>
	);
}
