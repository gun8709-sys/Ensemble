// 설정 › 작업 폴더.

import { Check, FolderOpen, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type IFolderRule, type IFolderSettings } from '@core/sessionDispatch';
import { attempt, useStore } from '@ui/lib/store';
import { hub, native } from '@ui/lib/engine';
import { IconButton } from '@ui/components/ui';
import { Section, saved } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

/** 폴더 경로 입력칸과 폴더 고르기 단추. 칸을 떠나거나 골랐을 때만 onCommit 을 부른다. */
function FolderInput({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit: (path: string) => Promise<boolean> | boolean }) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const latest = useRef(value);
	latest.current = value;
	// 저장하지 못했으면(없는 폴더) 친 글을 지금 저장된 값으로 되돌린다. 남겨 두면 저장된 것처럼 보인다.
	const commit = (path: string) => void Promise.resolve(onCommit(path)).then(ok => !ok && setDraft(latest.current), () => setDraft(latest.current));
	return (
		<div className="flex min-w-0 flex-1 items-center gap-1.5">
			<input value={draft} placeholder={placeholder} onChange={event => setDraft(event.target.value)} onBlur={() => draft.trim() !== value && commit(draft.trim())}
				onKeyDown={event => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
				className="selectable h-8 min-w-0 flex-1 rounded-lg border border-line bg-sunken px-2 font-mono text-[12px] outline-none focus:border-accent" />
			{native && <IconButton icon={FolderOpen} label="폴더 고르기" onClick={() => void native!.pickFolder(draft || undefined).then(path => path && commit(path))} className="bg-sunken" />}
		</div>
	);
}

/** 앙상블이 만드는 에이전트의 기본 폴더와 주제별 작업 폴더. */
function FolderSection() {
	const settings = useStore(state => state.snapshot?.folderSettings) ?? { rules: [] };
	const [adding, setAdding] = useState(false);
	const save = (next: IFolderSettings) => attempt(hub.setFolderSettings(next), '폴더 설정을 저장하지 못했습니다');
	const rules = settings.rules;
	const setRule = (index: number, change: Partial<IFolderRule>) => save({ ...settings, rules: rules.map((rule, at) => at === index ? { ...rule, ...change } : rule) });
	return (
		<Section icon={FolderOpen} title="작업 폴더">
			<div className="space-y-3 text-[12.5px]">
				<div className="space-y-1.5">
					<div>기본 폴더 <span className="text-faint">(관리창이 알아서 만드는 에이전트와 새 세션 창의 처음 폴더. 비우면 최근 폴더, 그것도 없으면 세션마다 전용 폴더)</span></div>
					<FolderInput value={settings.defaultFolder ?? ''} placeholder="비어 있음 — 최근 폴더" onCommit={path => saved(save({ ...settings, defaultFolder: path || undefined }))} />
				</div>
				<div className="space-y-1.5 border-t border-line pt-3">
					<div className="flex items-center gap-2">
						<span className="flex-1">주제별 작업 폴더 <span className="text-faint">(관리창 지시에 낱말이 나오면 그 폴더에서 일함. 다른 폴더의 세션이 받으면 그 세션의 작업 폴더를 옮김)</span></span>
						<IconButton icon={Plus} label="주제 더하기" onClick={() => setAdding(true)} className="bg-sunken" />
					</div>
					{rules.map((rule, index) => (
						<div key={`${index}-${rule.topic}`} className="flex items-center gap-1.5">
							<TopicInput value={rule.topic} onCommit={topic => topic ? setRule(index, { topic }) : save({ ...settings, rules: rules.filter((_, at) => at !== index) })} />
							<FolderInput value={rule.folder} placeholder="폴더" onCommit={folder => folder ? saved(setRule(index, { folder })) : false} />
							<IconButton icon={Trash2} label="이 주제 지우기" onClick={() => save({ ...settings, rules: rules.filter((_, at) => at !== index) })} />
						</div>
					))}
					{adding && <NewFolderRule onCancel={() => setAdding(false)} onAdd={rule => { setAdding(false); save({ ...settings, rules: [...rules, rule] }); }} />}
					{!rules.length && !adding && <div className="rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">아직 없습니다. + 로 "모바일, 휴대폰 → C:\work\mobile" 처럼 주제 낱말(쉼표로 여럿)과 폴더를 짝지어 두세요.</div>}
					<div className="text-[11.5px] text-faint">여럿이 맞으면 더 긴 낱말이 맞은 주제를 씁니다. 하던 일 중인 세션은 폴더를 옮기지 않습니다. Claude 대화는 새 폴더에서도 이어 갑니다.</div>
				</div>
			</div>
		</Section>
	);
}

function TopicInput({ value, onCommit }: { value: string; onCommit: (topic: string) => void }) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	return (
		<input value={draft} placeholder="주제 낱말 (쉼표로 여럿)" onChange={event => setDraft(event.target.value)} onBlur={() => draft.trim() !== value && onCommit(draft.trim())}
			onKeyDown={event => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
			className="selectable h-8 w-44 shrink-0 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
	);
}

function NewFolderRule({ onAdd, onCancel }: { onAdd: (rule: IFolderRule) => void; onCancel: () => void }) {
	const [topic, setTopic] = useState('');
	const [folder, setFolder] = useState('');
	return (
		<div className="flex items-center gap-1.5 rounded-lg border border-dashed border-line p-1.5">
			<input autoFocus value={topic} placeholder="주제 낱말 (쉼표로 여럿)" onChange={event => setTopic(event.target.value)} className="selectable h-8 w-44 shrink-0 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
			<FolderInput value={folder} placeholder="폴더" onCommit={path => {
				setFolder(path);
				return true;
			}} />
			<IconButton icon={Check} label="더하기" disabled={!topic.trim() || !folder.trim()} onClick={() => onAdd({ topic: topic.trim(), folder: folder.trim() })} />
			<IconButton icon={X} label="그만두기" onClick={onCancel} />
		</div>
	);
}

export default { settings: { order: 50, Section: FolderSection } } satisfies IModuleView as IModuleView;
