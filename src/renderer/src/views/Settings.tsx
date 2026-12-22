// 설정: AI 계정, 휴대폰 연결, 세션 정리·버스, 화면.

import { motion } from 'motion/react';
import { Brain, Cpu, ListChecks, PiggyBank, ShieldAlert, ShieldCheck, Bug, Check, CloudDownload, Eye, EyeOff, FileText, FolderOpen, KeyRound, RotateCw, Monitor, Plus, Power, Moon, Radio, RefreshCw, Settings as SettingsIcon, Smartphone, Sun, Trash2, Wifi, X, Zap } from 'lucide-react';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { IMobileAdbStatus, IMobileConnectStatus } from '@core/mobileConnect';
import type { IPcPatchNotes, IPcUpdateStatus } from '@core/pcUpdate';
import type { CliUpdateMode } from '@core/cliUpdate';
import { type ICliUpdateState, type IDispatchSettings, type IEconomySettings, type IProviderOptions, SessionKind } from '@core/sessionHub';
import { defaultNewSettings, NewSessionSettings, OPEN_PERMISSIONS, SettingSelect } from '../components/SettingSelect';
import { effortsFor } from '../lib/models';
import type { IStartupSettings } from '@shared/protocol';
import { encodeQr } from '@core/qrCode';
import { DEFAULT_USAGE_ROUTING, IFolderRule, IFolderSettings, IKindUsage, IUsageRouting, remainingPercent, usagePreference } from '@core/sessionDispatch';
import { Tip } from '../components/Floating';
import { confirmAction } from '../components/Prompt';
import { Chip, Dialog, EASE, IconButton, KindGlyph, Segmented } from '../components/ui';
import { openLoginGuide, ProviderDetail, refreshUsage, useUsageRefreshing } from '../components/Usage';
import { hub, mobile, native, transport, updater } from '../lib/engine';
import { formatAgo, formatDuration } from '../lib/format';
import { attempt, toast, useStore } from '../lib/store';
import { setQuickReplyDefault, useQuickReplyDefault } from '../lib/quickReply';
import { GRADIENTS, setGradient, setTheme, ThemeChoice, useGradient, useTheme } from '../lib/theme';

const CLI_UPDATE_MODES: readonly { readonly mode: CliUpdateMode; readonly label: string }[] = [
	{ mode: 'idle', label: '일하는 세션이 없을 때' },
	{ mode: 'daily', label: '매일 정한 시각 뒤에' },
	{ mode: 'off', label: '자동으로 올리지 않음' },
];

/** CLI 하나의 자동 업데이트 줄: 조건(언제 올릴지)·시각, 설치된 버전과 마지막 결과, 지금 업데이트. */
function CliUpdateRow({ state }: { state: ICliUpdateState }) {
	const busy = useStore(store => store.snapshot?.sessions.some(session => session.kind === state.kind && session.state === 'busy'));
	const setPolicy = (patch: Partial<ICliUpdateState['policy']>) => void attempt(hub.setCliUpdatePolicy(state.kind, { ...state.policy, ...patch }), '바꾸지 못했습니다');
	const status = state.running ? '확인하고 올리는 중…'
		: state.waiting ?? (state.message ? `${state.message}${state.checkedAt ? ` · ${formatAgo(state.checkedAt)}` : ''}` : '아직 확인하지 않았습니다');
	return (
		<div className="rounded-xl border border-line p-3">
			<div className="flex items-center gap-2">
				<span className="text-[13px] font-semibold">{state.label}</span>
				{state.version && <Chip>{state.version}</Chip>}
				{state.latest && state.version && state.latest !== state.version && <Chip tone="accent">새 버전 {state.latest}</Chip>}
				<span className="flex-1" />
				<button
					type="button"
					disabled={state.running || busy}
					onClick={() => void attempt(hub.updateCliNow(state.kind), '올리지 못했습니다')}
					title={busy ? `${state.label} 로 일하는 세션이 있어 지금은 올리지 않습니다` : '조건과 상관없이 지금 확인하고, 새 버전이면 올립니다'}
					className="flex h-7 items-center gap-1 rounded-lg border border-line px-2 text-[12px] hover:bg-sunken disabled:opacity-50"
				>
					<RotateCw size={12} className={state.running ? 'animate-spin' : ''} />지금 업데이트
				</button>
			</div>
			<div className="mt-2 flex items-center gap-2 text-[12.5px]">
				<span className="flex-1 whitespace-nowrap text-muted">자동 업데이트</span>
				<select value={state.policy.mode} onChange={event => setPolicy({ mode: event.target.value as CliUpdateMode })} className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
					{CLI_UPDATE_MODES.map(option => <option key={option.mode} value={option.mode}>{option.label}</option>)}
				</select>
				{state.policy.mode === 'daily' && (
					<select value={state.policy.hour} onChange={event => setPolicy({ hour: Number(event.target.value) })} aria-label="올리기 시작할 시각" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
						{Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hour}시</option>)}
					</select>
				)}
			</div>
			<div className={`mt-1.5 text-[11.5px] ${state.failed ? 'text-bad' : 'text-faint'}`}>{status}</div>
		</div>
	);
}

/** Claude·Codex CLI 자동 업데이트 조건 (common/cliUpdate). */
function CliUpdateSection() {
	const states = useStore(store => store.snapshot?.cliUpdates);
	if (!states?.length) {
		return null;
	}
	return (
		<Section icon={RotateCw} title="AI CLI 업데이트">
			<div className="mb-3 text-[12px] leading-relaxed text-muted">
				앙상블이 띄우는 Claude·Codex 는 스스로 올리지 않고, 아래 조건에 맞을 때 앙상블이 올립니다. 일하는 도중에 CLI 가 바뀌면 그 차례가 깨질 수 있어,
				그 AI 로 일하는 세션이 있으면 끝날 때까지 기다립니다. "일하는 세션이 없을 때"는 한 시간마다 새 버전을 확인합니다.
			</div>
			<div className="space-y-3">
				{states.map(state => <CliUpdateRow key={state.kind} state={state} />)}
			</div>
		</Section>
	);
}

function Section({ icon: Icon, title, children, action }: { icon: typeof Sun; title: string; children: ReactNode; action?: ReactNode }) {
	return (
		<motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }} className="rounded-2xl border border-line bg-panel p-4">
			<div className="mb-3 flex items-center gap-2">
				<Icon size={16} className="text-accent" />
				<div className="flex-1 text-[13.5px] font-semibold">{title}</div>
				{action}
			</div>
			{children}
		</motion.section>
	);
}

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

/** 저장이 됐는지 (attempt 는 실패하면 알림을 띄우고 undefined). */
const saved = (work: Promise<unknown>) => work.then(result => result !== undefined);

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

const MARGIN_OPTIONS = [5, 10, 15, 20, 30, 50];
const RESERVE_OPTIONS = [0, 5, 10, 20, 30];

/** 관리창 지시를 AI 별 남은 사용량에 따라 나누는 설정과, 지금 설정으로 본 판단. */
function UsageRoutingSetting() {
	const routing = useStore(state => state.snapshot?.usageRouting) ?? DEFAULT_USAGE_ROUTING;
	const providers = useStore(state => state.providers);
	const change = (value: Partial<IUsageRouting>) => void attempt(hub.setUsageRouting(value), '설정을 바꾸지 못했습니다');
	const usages: IKindUsage[] = providers.map(provider => ({
		kind: provider.kind === 'codex' ? 'codex' : 'claude', label: provider.label,
		available: provider.installed && provider.loggedIn !== false, remaining: remainingPercent(provider.limits?.windows),
	}));
	const now = usagePreference(usages, routing);
	const select = 'h-8 rounded-lg border border-line bg-sunken px-2 outline-none disabled:opacity-50';
	return (
		<div className="mt-4 space-y-2.5 border-t border-line pt-3 text-[12.5px]">
			<div className="flex items-center gap-3">
				<span className="flex-1">남은 사용량 따라 AI 고르기 <span className="text-faint">(관리창에서 AI 를 말하지 않고 맡긴 일을 많이 남은 AI 쪽에 더 줌)</span></span>
				<Toggle on={routing.enabled} onChange={enabled => change({ enabled })} label={routing.enabled ? '사용량 비교 끄기' : '켜기'} />
			</div>
			<div className="flex items-center gap-3">
				<span className="flex-1">많이 남은 쪽 먼저 <span className="text-faint">(5시간·1주 중 적게 남은 양의 차이가 이만큼 나면)</span></span>
				<select disabled={!routing.enabled} value={routing.margin} onChange={event => change({ margin: Number(event.target.value) })} className={select}>
					{MARGIN_OPTIONS.map(value => <option key={value} value={value}>{value}%p 이상 차이</option>)}
				</select>
			</div>
			<div className="flex items-center gap-3">
				<span className="flex-1">거의 다 쓴 AI 피하기 <span className="text-faint">(이만큼 아래로 남으면 하던 일도 다른 AI 에 맡김)</span></span>
				<select disabled={!routing.enabled} value={routing.reserve} onChange={event => change({ reserve: Number(event.target.value) })} className={select}>
					{RESERVE_OPTIONS.map(value => <option key={value} value={value}>{value ? `${value}% 아래면 피함` : '피하지 않음'}</option>)}
				</select>
			</div>
			{(['claude', 'codex'] as const).map(kind => {
				const label = usages.find(usage => usage.kind === kind)?.label ?? (kind === 'codex' ? 'Codex' : 'Claude');
				const excluded = routing.excluded.includes(kind);
				// 둘 다 빼면 맡길 데가 없으므로, 다른 AI 를 이미 뺐으면 이 AI 는 뺄 수 없다.
				const locked = !excluded && routing.excluded.length > 0;
				return (
					<div key={kind} className="flex items-center gap-3">
						<span className="flex-1">{label} 에 알아서 맡기기 <span className="text-faint">(끄면 자동 배정에서 제외합니다. AI나 세션, 일감 번호를 직접 지정하면 해당 지시를 따릅니다)</span></span>
						<Toggle disabled={locked} on={!excluded} onChange={use => { if (use || !locked) { change({ excluded: use ? routing.excluded.filter(item => item !== kind) : [...routing.excluded, kind] }); } }}
							label={excluded ? `${label} 다시 쓰기` : locked ? '둘 다 뺄 수는 없습니다' : `${label} 빼기`} />
					</div>
				);
			})}
			<div className="rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">
				{!routing.enabled && !now.note ? '꺼져 있습니다. AI 를 말하지 않은 일은 남는 세션 순서대로, 새 세션은 기본 도구에 맡깁니다.'
					: !routing.enabled ? `사용량 따라 고르기는 꺼져 있습니다. 지금: ${now.note}`
					: now.note ? `지금: ${now.note}` : `지금: 남은 양 차이가 크지 않아 남는 세션 순서대로 맡깁니다${usages.some(usage => usage.remaining !== undefined) ? ` (${usages.filter(usage => usage.remaining !== undefined).map(usage => `${usage.label} ${Math.round(usage.remaining!)}%`).join(' · ')})` : ''}.`}
				<span className="text-faint"> 지시에 "코덱스로"·"클로드에게" 처럼 AI 를 말하거나 세션을 콕 집으면 그대로 따릅니다.</span>
			</div>
		</div>
	);
}

const AI_KINDS = [SessionKind.Claude, SessionKind.Codex] as const;

function AiChoices({ options, value, onChange, bulk = false }: {
	options: IProviderOptions; value: IDispatchSettings; onChange: (next: IDispatchSettings) => void; bulk?: boolean;
}) {
	const efforts = value.model ? effortsFor(options, value.model) : options.efforts;
	const open = OPEN_PERMISSIONS.has(value.permissionMode ?? '');
	const changeModel = (model: string) => {
		const allowed = model ? effortsFor(options, model) : options.efforts;
		const effort = allowed.some(item => item.id === value.effort && !item.disabled) ? value.effort : undefined;
		onChange({ ...value, model: model || undefined, effort });
	};
	return (
		<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
			<SettingSelect icon={Cpu} label={options.modelNotice ? `모델 · ${options.modelNotice}` : '모델'} value={value.model ?? ''}
				options={[{ id: '', label: '모델 유지' }, ...options.models]} onChange={changeModel} />
			{options.efforts.length > 0 && <SettingSelect icon={Brain} label="생각 깊이" value={value.effort ?? ''}
				options={[{ id: '', label: '깊이 유지' }, ...efforts]} onChange={effort => onChange({ ...value, effort: effort || undefined })} />}
			{bulk && <SettingSelect icon={open ? ShieldAlert : ShieldCheck} tone={open ? 'warn' : 'plain'} label="권한" value={value.permissionMode ?? ''}
				options={[{ id: '', label: '권한 유지' }, ...options.permissionModes]} onChange={permissionMode => onChange({ ...value, permissionMode: permissionMode || undefined })} />}
		</div>
	);
}

function BulkChoices({ options }: { options: IProviderOptions }) {
	const [value, setValue] = useState<IDispatchSettings>({});
	const [busy, setBusy] = useState(false);
	const changes = [
		value.model && `모델 ${options.models.find(item => item.id === value.model)?.label ?? value.model}`,
		value.effort && `생각 깊이 ${options.efforts.find(item => item.id === value.effort)?.label ?? value.effort}`,
		value.permissionMode && `권한 ${options.permissionModes.find(item => item.id === value.permissionMode)?.label ?? value.permissionMode}`,
	].filter(Boolean);
	const apply = async () => {
		if (busy || !changes.length) { return; }
		setBusy(true);
		try {
			const open = OPEN_PERMISSIONS.has(value.permissionMode ?? '');
			const message = `리뷰어를 제외하고 열려 있는 ${options.label} 세션에 다음 설정을 적용할까요?\n\n${changes.join(' · ')}${open ? '\n작업을 실행할 때 권한 확인을 건너뜁니다.' : ''}`;
			if (!await confirmAction('세션 설정 일괄 변경', message, '적용', open)) { return; }
			const count = await attempt(hub.applyBulkSettings(options.kind, value), '세션 설정을 바꾸지 못했습니다');
			if (count !== undefined) {
				toast(count ? `${options.label} 세션 ${count}개의 설정을 바꿨습니다` : '변경된 세션이 없습니다');
				setValue({});
			}
		} finally {
			setBusy(false);
		}
	};
	return (
		<fieldset disabled={busy} className="flex min-w-0 flex-1 items-center gap-2 disabled:opacity-60">
			<AiChoices options={options} value={value} onChange={setValue} bulk />
			<IconButton icon={Check} label={`${options.label} 세션에 일괄 적용`} disabled={busy || !changes.length} onClick={() => void apply()} />
		</fieldset>
	);
}

function AiSettings({ economy }: { economy: IEconomySettings }) {
	const [providers, setProviders] = useState<Partial<Record<SessionKind, IProviderOptions | null>>>({});
	const [saving, setSaving] = useState(false);
	const loads = useRef<Partial<Record<SessionKind, number>>>({});
	const load = (kind: SessionKind, refresh = false) => {
		// 늦게 온 옛 응답이 새 응답을 덮지 않게 한다.
		const turn = loads.current[kind] = (loads.current[kind] ?? 0) + 1;
		const latest = () => loads.current[kind] === turn;
		if (!refresh) { setProviders(prev => ({ ...prev, [kind]: undefined })); }
		return hub.getProviderOptions(kind).then(
			options => { if (latest()) { setProviders(prev => ({ ...prev, [kind]: options })); } },
			() => { if (latest()) { setProviders(prev => prev[kind] ? prev : { ...prev, [kind]: null }); } },
		);
	};
	const modelKeys = useStore(state => state.snapshot?.modelKeys);
	const claudeKey = modelKeys?.[SessionKind.Claude];
	const codexKey = modelKeys?.[SessionKind.Codex];
	// 처음 열 때와 모델 목록이 바뀔 때 받는다.
	useEffect(() => { void load(SessionKind.Claude, !!providers[SessionKind.Claude]); }, [claudeKey]);
	useEffect(() => { void load(SessionKind.Codex, !!providers[SessionKind.Codex]); }, [codexKey]);
	const save = async (next: IEconomySettings) => {
		setSaving(true);
		try {
			await attempt(hub.setEconomy(next), '긴축재정 설정을 저장하지 못했습니다');
		} finally {
			setSaving(false);
		}
	};
	const configured = AI_KINDS.some(kind => economy[kind]?.model || economy[kind]?.effort);
	const defaults = useStore(state => state.snapshot?.sessionDefaults);
	const saveDefaults = async (kind: SessionKind, settings?: IDispatchSettings) => {
		if (settings && OPEN_PERMISSIONS.has(settings.permissionMode ?? '') && settings.permissionMode !== defaults?.[kind]?.permissionMode &&
			!await confirmAction('새 세션 권한 변경', '앞으로 이 도구로 만드는 세션은 작업 실행 시 권한 확인을 건너뜁니다. 계속할까요?', '적용', true)) { return; }
		setSaving(true);
		try {
			await attempt(hub.setSessionDefaults(kind, settings), '새 세션 기본값을 저장하지 못했습니다');
			if (settings) { await load(kind, true); }
		} finally {
			setSaving(false);
		}
	};
	const rows = (mode: 'bulk' | 'economy' | 'defaults') => AI_KINDS.map(kind => {
		const options = providers[kind];
		return (
			<div key={kind} className="flex items-center gap-2 py-1.5 text-[12px]">
				<div className="w-20 shrink-0"><KindGlyph kind={kind} withLabel /></div>
				{options === undefined ? <span className="text-faint">선택 항목 불러오는 중…</span> : !options ? (
					<div className="flex items-center gap-2 text-bad">선택 항목을 불러오지 못했습니다<IconButton icon={RefreshCw} label="다시 불러오기" onClick={() => load(kind)} /></div>
				) : mode === 'defaults' ? (
					<fieldset disabled={saving} className="flex min-w-0 flex-1 flex-wrap gap-1 disabled:opacity-60">
						<NewSessionSettings options={options} value={defaultNewSettings(options)} onChange={({ model, effort, permissionMode }) => void saveDefaults(kind, { model: model || undefined, effort: effort || undefined, permissionMode })} />
					</fieldset>
				) : mode === 'bulk' ? <BulkChoices options={options} /> : (
					<fieldset disabled={saving} className="min-w-0 flex-1 disabled:opacity-60">
						<AiChoices options={options} value={economy[kind] ?? {}} onChange={({ model, effort }) => void save({ ...economy, [kind]: { model, effort } })} />
					</fieldset>
				)}
			</div>
		);
	});
	return (
		<>
			<Section icon={Plus} title="새 세션 기본값">
				<p className="mb-2 text-[12px] text-muted">새 세션을 만들 때마다 변경할 수 있습니다. 관리창에서는 지시에 지정한 도구와 사용량에 따른 자동 배정이 우선합니다.</p>
				<fieldset disabled={saving} className="mb-1 flex items-center gap-2 text-[12px]">
					<span className="w-20">기본 도구</span>
					<Segmented<SessionKind> value={defaults?.kind ?? SessionKind.Claude} onChange={kind => void saveDefaults(kind)}
						options={AI_KINDS.map(kind => ({ value: kind, label: <KindGlyph kind={kind} withLabel /> }))} />
				</fieldset>
				{rows('defaults')}
			</Section>
			<Section icon={PiggyBank} title="긴축재정 모드" action={
				<Toggle on={economy.enabled} disabled={saving || (!configured && !economy.enabled)} onChange={enabled => void save({ ...economy, enabled })} label={economy.enabled ? '긴축재정 모드 끄기' : configured ? '긴축재정 모드 켜기' : '모델이나 생각 깊이를 먼저 고르세요'} />
			}>
				<p className="mb-2 text-[12px] text-muted">모델이나 생각 깊이를 고르고 켜면 모든 세션에 임시로 적용됩니다. 끄면 각 세션의 설정으로 돌아갑니다.</p>
				{rows('economy')}
			</Section>
			<Section icon={ListChecks} title="열린 세션 일괄 변경">
				<p className="mb-2 text-[12px] text-muted">리뷰어를 제외하고 열려 있는 세션의 설정을 바꿉니다. 바꿀 항목만 고른 뒤 해당 AI의 체크 표시를 누르세요.</p>
				{economy.enabled && <p className="mb-2 text-[12px] text-warn">긴축재정 모드에서 지정한 항목은 모드를 끈 뒤 변경한 값으로 적용됩니다.</p>}
				{rows('bulk')}
			</Section>
		</>
	);
}

function Toggle({ on, onChange, label, disabled }: { disabled?: boolean; on: boolean; onChange: (value: boolean) => void; label: string }) {
	return (
		<Tip label={label}>
			<button type="button" role="switch" disabled={disabled} aria-label={label} aria-checked={on} onClick={() => onChange(!on)} className={`relative h-5 w-9 rounded-full disabled:opacity-50 transition-colors duration-200 ${on ? 'bg-accent' : 'bg-line-strong'}`}>
				<motion.span className="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow" animate={{ left: on ? 18 : 2 }} transition={{ duration: 0.18, ease: EASE }} />
			</button>
		</Tip>
	);
}

function Qr({ text }: { text: string }) {
	const matrix = useMemo(() => encodeQr(text, 'M'), [text]);
	const size = matrix.length;
	return (
		<svg viewBox={`-2 -2 ${size + 4} ${size + 4}`} className="h-48 w-48 rounded-xl bg-white p-1" shapeRendering="crispEdges">
			{matrix.flatMap((row, y) => row.map((dark, x) => dark ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#111" /> : null))}
		</svg>
	);
}

function MobileSection() {
	const status = useStore(state => state.mobile);
	const [showSecret, setShowSecret] = useState(false);
	const [relay, setRelay] = useState({ host: '', lanHost: '', port: '' });
	useEffect(() => {
		if (status) {
			setRelay({ host: status.relay.host, lanHost: status.relay.lanHost, port: String(status.relay.port || '') });
		}
	}, [status?.relay.host, status?.relay.lanHost, status?.relay.port]);
	const [adbPort, setAdbPort] = useState('');
	useEffect(() => {
		if (status?.adb) {
			setAdbPort(String(status.adb.port));
		}
	}, [status?.adb?.port]);

	if (!transport.local) {
		return null;
	}
	const update = (work: Promise<IMobileConnectStatus>) => void attempt(work, '바꾸지 못했습니다');
	return (
		<Section icon={Smartphone} title="휴대폰 연결" action={status && <Toggle on={status.enabled} onChange={value => update(mobile.setEnabled(value))} label={status.enabled ? '휴대폰 연결 끄기' : '휴대폰 연결 켜기'} />}>
			{!status ? <div className="text-[12px] text-faint">불러오는 중</div> : (
				<div className="space-y-4 text-[12.5px]">
					<div className="flex flex-wrap items-center gap-2">
						<Chip tone={status.running ? 'ok' : status.enabled ? 'warn' : 'plain'}>{status.running ? '듣는 중' : status.enabled ? (status.error ? '다시 여는 중' : '여는 중') : '꺼짐'}</Chip>
						<span className="text-muted">포트 {status.port}</span>
						{status.addresses.map(address => <Chip key={address.host}><Wifi size={11} />{address.kind === 'tailscale' ? 'Tailscale' : '같은 Wi-Fi'} {address.host}</Chip>)}
						{status.error && <span className="text-bad">{status.error}</span>}
					</div>
					{status.approval && (
						<div className="flex items-center gap-3 rounded-xl bg-warn-soft p-3">
							<div className="flex-1">
								<div className="font-medium">{status.approval.device} 이(가) 연결을 청합니다</div>
								<div className="text-muted">휴대폰에 뜬 확인 번호가 <span className="font-mono text-[15px] font-semibold text-fg">{status.approval.confirm}</span> 이면 허용하세요 ({status.approval.seconds}초)</div>
							</div>
							<button type="button" onClick={() => update(mobile.decidePairing(status.approval!.id, false))} className="h-8 rounded-lg px-3 text-muted hover:bg-sunken">거부</button>
							<button type="button" onClick={() => update(mobile.decidePairing(status.approval!.id, true))} className="h-8 rounded-lg bg-accent px-3 font-medium text-white">허용</button>
						</div>
					)}
					<div className="flex flex-wrap items-start gap-4">
						{status.pairing ? (
							<div className="flex items-center gap-4">
								<Qr text={status.pairing.uri} />
								<div className="space-y-1.5">
									<div className="font-medium">휴대폰 앙상블 앱으로 QR 을 찍으세요</div>
									<div className="text-muted">페어링 코드 <span className="font-mono text-[15px] font-semibold tracking-widest text-fg">{status.pairing.code}</span></div>
									<div className="text-faint">{formatDuration(status.pairing.seconds * 1000)} 남음{status.pairing.viaRelay ? ' · 집 밖에서도 됩니다 (NAS 중계)' : ' · 같은 Wi-Fi 에서만'}</div>
									<button type="button" onClick={() => update(mobile.cancelPairing())} className="h-7 rounded-lg px-2 text-muted hover:bg-sunken">그만두기</button>
								</div>
							</div>
						) : (
							<button type="button" disabled={!status.running} onClick={() => update(mobile.beginPairing())} className="h-8 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-50">새 휴대폰 연결</button>
						)}
					</div>
					{status.devices.length > 0 && (
						<div className="space-y-1">
							<div className="text-[11.5px] font-medium text-faint">연결된 기기</div>
							{status.devices.map(device => (
								<div key={device.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sunken">
									<Smartphone size={14} className="text-muted" />
									<span className="font-medium">{device.name}</span>
									<Chip>{device.via === 'relay' ? 'NAS 중계' : '같은 망'}</Chip>
									<span className="flex-1 text-faint">마지막 접속 {formatAgo(device.lastSeen)}</span>
									<IconButton icon={Trash2} tone="danger" label="연결 끊기 (이 기기의 출입권을 버림)" onClick={() => void confirmAction('기기 연결 끊기', `${device.name} 의 연결을 끊을까요? 다시 쓰려면 새로 페어링해야 합니다.`, '끊기', true).then(ok => ok && update(mobile.revokeDevice(device.id)))} />
								</div>
							))}
						</div>
					)}
					<div className="space-y-2 border-t border-line pt-3">
						<div className="flex items-center gap-2">
							<Radio size={14} className="text-muted" />
							<span className="flex-1 font-medium">NAS 중계 (집 밖에서 연결)</span>
							<Chip tone={status.relay.state === '연결됨' ? 'ok' : 'plain'}>{status.relay.state}</Chip>
							<Toggle on={status.relay.enabled} onChange={value => update(mobile.configureRelay({ enabled: value }))} label={status.relay.enabled ? '중계 끄기' : '중계 켜기'} />
						</div>
						{status.relay.error && <div className="text-bad">{status.relay.error}</div>}
						<div className="grid grid-cols-[1fr_1fr_90px] gap-2">
							<input value={relay.host} onChange={event => setRelay({ ...relay, host: event.target.value })} placeholder="밖에서 쓰는 주소 (DDNS)" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
							<input value={relay.lanHost} onChange={event => setRelay({ ...relay, lanHost: event.target.value })} placeholder="NAS 내부 주소" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
							<input value={relay.port} onChange={event => setRelay({ ...relay, port: event.target.value.replace(/\D/g, '') })} placeholder="포트" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
						</div>
						<div className="flex items-center gap-2">
							<span className="text-muted">비밀키</span>
							<span className="selectable flex-1 truncate font-mono text-[11.5px]">{showSecret ? status.relay.secret : '•'.repeat(24)}</span>
							<IconButton icon={showSecret ? EyeOff : Eye} label={showSecret ? '비밀키 가리기' : '비밀키 보기 (NAS 에 옮겨 적을 때)'} onClick={() => setShowSecret(!showSecret)} />
							<IconButton icon={KeyRound} label="비밀키 새로 만들기 (휴대폰은 같은 Wi-Fi 에서 한 번 다시 접속해야 함)" onClick={() => void confirmAction('비밀키 새로 만들기', '새 비밀키를 NAS 에 다시 적어야 하고, 휴대폰은 같은 Wi-Fi 에서 한 번 다시 접속해야 합니다.', '새로 만들기', true).then(ok => ok && update(mobile.configureRelay({ newSecret: true })))} />
							<button type="button" onClick={() => update(mobile.configureRelay({ host: relay.host.trim(), lanHost: relay.lanHost.trim(), port: Number(relay.port) || undefined }))} className="h-8 rounded-lg bg-sunken px-3 hover:bg-line">저장</button>
						</div>
					</div>
					{status.adb && (
						<div className="space-y-2 border-t border-line pt-3">
							<div className="flex items-center gap-2">
								<Bug size={14} className="text-muted" />
								<span className="flex-1 font-medium">휴대폰 원격 디버깅 (ADB)</span>
								{status.adb.enabled && <Chip tone={adbTone(status.adb)}>{adbLabel(status.adb)}</Chip>}
								<Toggle on={status.adb.enabled} onChange={value => update(mobile.configureAdb({ enabled: value }))} label={status.adb.enabled ? '원격 디버깅 끄기' : '원격 디버깅 켜기'} />
							</div>
							<div className="space-y-0.5 text-muted">
								<div>켜면 휴대폰이 앙상블 연결로 붙어 있는 동안 이 PC 에서 <span className="selectable font-mono text-fg">adb connect 127.0.0.1:{status.adb.port}</span> 로 휴대폰에 붙을 수 있습니다.</div>
								<div className="text-faint">휴대폰 앱 설정에서도 켜야 하고, 휴대폰 개발자 옵션의 무선 디버깅이 켜져 있어야 합니다 (이 PC 의 adb 와 adb pair 로 한 번 페어링, 휴대폰은 Wi-Fi 에 붙어 있어야 함. 또는 adb tcpip 5555). NAS 중계로 붙은 adb 를 10분 넘게 놀리면 끊길 수 있으니 그때는 adb connect 를 다시 하세요.</div>
							</div>
							{status.adb.lastError && <div className="text-bad">{status.adb.lastError}</div>}
							<div className="flex items-center gap-2">
								<span className="text-muted">포트</span>
								<input value={adbPort} onChange={event => setAdbPort(event.target.value.replace(/\D/g, ''))} placeholder="47830" className="h-8 w-24 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
								<IconButton icon={Check} label="포트 저장" disabled={!adbPort || Number(adbPort) === status.adb.port} onClick={() => update(mobile.configureAdb({ enabled: status.adb.enabled, port: Number(adbPort) }))} />
							</div>
						</div>
					)}
				</div>
			)}
		</Section>
	);
}

/** 원격 디버깅 상태 한 줄: 오류, 사용 중, 휴대폰 대기 중(이름), 휴대폰 없음. */
function adbLabel(adb: IMobileAdbStatus): string {
	if (adb.lastError || !adb.listening) {
		return adb.lastError ? '오류' : '여는 중';
	}
	if (adb.active) {
		return '사용 중';
	}
	return adb.phone ? `휴대폰 대기 중 (${adb.phone.name})` : '휴대폰 없음';
}

function adbTone(adb: IMobileAdbStatus): 'ok' | 'accent' | 'bad' | 'plain' {
	if (adb.lastError) {
		return 'bad';
	}
	return adb.active ? 'accent' : adb.phone ? 'ok' : 'plain';
}

const CLEANUP_OPTIONS = [
	{ ms: 0, label: '정리 안 함' },
	{ ms: 60 * 60 * 1000, label: '1시간' },
	{ ms: 3 * 60 * 60 * 1000, label: '3시간' },
	{ ms: 6 * 60 * 60 * 1000, label: '6시간' },
	{ ms: 12 * 60 * 60 * 1000, label: '12시간' },
	{ ms: 24 * 60 * 60 * 1000, label: '하루' },
];

function HelperHistoryCleanupRow() {
	const [progress, setProgress] = useState('');
	const keep = '본 세션의 대화 합본과 첨부 파일, 일감, 작업 폴더는 그대로 남습니다.';
	const cleanup = async () => {
		setProgress('조회 중…');
		try {
			const preview = await attempt(hub.helperHistoryCleanup(false), '도우미 대화 원본을 조회하지 못했습니다');
			if (!preview) { return; }
			if (!preview.count) {
				toast('정리할 도우미 대화 원본이 없습니다');
				return;
			}
			if (!await confirmAction('도우미 대화 원본 정리', `완료된 도우미의 중복 대화 원본 ${preview.count}건을 삭제할까요? ${keep}`, '삭제', true)) { return; }
			setProgress('정리 중…');
			const result = await attempt(hub.helperHistoryCleanup(true), '도우미 대화 원본을 정리하지 못했습니다');
			if (!result) { return; }
			if (result.removed < result.count) {
				toast(`도우미 대화 원본 ${result.count}건 중 ${result.removed}건만 삭제했습니다`, 'error');
			} else {
				toast(result.removed ? `도우미 대화 원본 ${result.removed}건을 삭제했습니다` : '정리할 도우미 대화 원본이 없습니다', 'ok');
			}
		} finally {
			setProgress('');
		}
	};
	return (
		<div className="flex items-center gap-3">
			<div className="flex-1">
				<div>완료된 도우미의 중복 대화 원본 정리</div>
				<div className="text-faint">{keep}</div>
			</div>
			<button type="button" disabled={!!progress} onClick={() => void cleanup()} className="h-8 shrink-0 rounded-lg border border-line px-3 hover:bg-sunken disabled:opacity-50">
				{progress || '정리 대상 확인'}
			</button>
		</div>
	);
}

/** Windows 시작 때 자동 실행·트레이 모드 (PC 창에서만). */
function StartupSection() {
	const [settings, setSettings] = useState<IStartupSettings | undefined>();
	useEffect(() => {
		void native?.getStartup().then(setSettings).catch(() => undefined);
	}, []);
	if (!settings || !native) {
		return null;
	}
	const api = native;
	const change = async (next: { autoStart?: boolean; trayMode?: boolean }, done: string) => {
		const result = await attempt(api.setStartup(next), '바꾸지 못했습니다');
		if (result) {
			setSettings(result);
			toast(done, 'ok');
		}
	};
	return (
		<Section icon={Power} title="시작과 트레이">
			<div className="space-y-3 text-[12.5px]">
				<div className="flex items-center gap-3">
					<span className="flex-1">
						Windows 시작 때 자동 실행 <span className="text-faint">(로그인하면 앙상블을 켬)</span>
						{settings.blocked && <span className="ml-1 text-warn">작업 관리자 → 시작 앱에서 꺼져 있어 켜지지 않습니다</span>}
					</span>
					<Toggle on={settings.autoStart} onChange={value => void change({ autoStart: value }, value ? 'Windows 시작 때 앙상블을 켭니다' : '자동 실행을 껐습니다')} label={settings.autoStart ? '자동 실행 끄기' : '자동 실행 켜기'} />
				</div>
				<div className="flex items-center gap-3">
					<span className="flex-1">트레이 모드 <span className="text-faint">(창을 닫아도 트레이에서 계속 돌고, 자동 실행 때는 창 없이 시작)</span></span>
					<Toggle on={settings.trayMode} onChange={value => void change({ trayMode: value }, value ? '창을 닫으면 트레이로 숨깁니다' : '창을 닫으면 앙상블을 끝냅니다')} label={settings.trayMode ? '트레이 모드 끄기' : '트레이 모드 켜기'} />
				</div>
			</div>
		</Section>
	);
}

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
	if (!status) {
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

/** 그라데이션 고르기: 견본을 누르면 앱 전체 색이 부드럽게 바뀐다. 이름은 풍선으로 보인다. */
function GradientPicker() {
	const current = useGradient();
	return (
		<div className="flex flex-wrap items-center gap-2">
			{GRADIENTS.map(item => {
				const active = item.id === current;
				return (
					<Tip key={item.id} label={item.label}>
						<button
							type="button"
							data-gradient={item.id}
							data-art={item.id}
							onClick={() => setGradient(item.id)}
							aria-label={item.label}
							aria-pressed={active}
							className="relative flex w-28 flex-col gap-1 rounded-xl bg-panel p-1 text-[12px] transition-transform duration-200 hover:-translate-y-0.5 active:translate-y-0"
							style={{ boxShadow: '0 6px 16px -8px var(--g1)' }}
						>
							<span aria-hidden className="theme-choice block aspect-[3] w-full rounded-lg" />
							<span>{item.id === 'plain' ? '단색' : item.label}</span>
							{active && (
								<motion.span layoutId="gradient-active" className="absolute -inset-[3px] rounded-[14px] ring-2 ring-fg/70" transition={{ duration: 0.25, ease: EASE }} />
							)}
							{active && <Check size={15} strokeWidth={3} className="absolute right-1.5 top-1.5 rounded-full bg-black/70 p-0.5 text-white" />}
						</button>
					</Tip>
				);
			})}
		</div>
	);
}

export function SettingsView() {
	const providers = useStore(state => state.providers);
	const snapshot = useStore(state => state.snapshot);
	const quickReply = useQuickReplyDefault();
	const theme = useTheme();
	const checking = useUsageRefreshing();
	const bus = snapshot?.bus;

	return (
		<div className="h-full overflow-y-auto">
			<div className="drag sticky top-0 z-10 flex h-12 items-center gap-2 bg-bg/80 px-6 backdrop-blur">
				<SettingsIcon size={17} className="text-accent" /><span className="text-[15px] font-semibold">설정</span>
			</div>
			<div className="mx-auto max-w-3xl space-y-4 px-6 pb-10 pt-2">
				<Section icon={KeyRound} title="AI 계정 · 남은 사용량" action={
					<IconButton icon={RefreshCw} label="로그인과 사용량 다시 확인" className={checking ? '[&_svg]:animate-spin' : ''} onClick={() => void refreshUsage()} />
				}>
					<div className="grid gap-3 md:grid-cols-2">
						{providers.map(provider => (
							<div key={provider.kind} className="rounded-xl border border-line p-3">
								<ProviderDetail provider={provider} />
								{(!provider.installed || provider.loggedIn === false) ? (
									<button type="button" onClick={() => openLoginGuide(provider.kind)} className="mt-3 h-8 w-full rounded-lg bg-warn-soft text-[12.5px] font-medium text-warn hover:brightness-110">{provider.installed ? '로그인 안내 보기' : '설치 안내 보기'}</button>
								) : (
									<button type="button" onClick={() => openLoginGuide(provider.kind)} className="mt-2 text-[11.5px] text-faint hover:text-fg">다른 계정으로 다시 로그인</button>
								)}
							</div>
						))}
					</div>
					<UsageRoutingSetting />
				</Section>

				{snapshot?.economy && <AiSettings economy={snapshot.economy} />}

				{snapshot?.contextOptimization && (
					<Section icon={Brain} title="컨텍스트 최적화">
						<div className="space-y-3 text-[12.5px]">
							<label className="flex items-center justify-between gap-3">
								진행 표시
								<select value={snapshot.contextOptimization.dots ? 'dots' : 'normal'}
									onChange={event => void attempt(hub.setContextOptimization({ dots: event.target.value === 'dots' }))}
									className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
									<option value="dots">점만 표시</option>
									<option value="normal">일반 대화</option>
								</select>
							</label>
							<div className="flex items-center gap-3">
								<div className="flex-1">
									<div>대화 최적화</div>
									<div className="text-faint">켜면 존댓말 없이 핵심만 짧게 답합니다.</div>
								</div>
								<Toggle on={snapshot.contextOptimization.concise} onChange={concise => void attempt(hub.setContextOptimization({ concise }))} label="대화 최적화" />
							</div>
							<div className="text-faint">두 설정 모두 다음 요청부터 적용됩니다.</div>
						</div>
					</Section>
				)}

				{transport.local && <CliUpdateSection />}

				<FolderSection />

				{transport.local && <UpdateSection />}

				<MobileSection />

				{transport.local && native && <StartupSection />}

				<Section icon={Radio} title="세션">
					<div className="space-y-3 text-[12.5px]">
						<div className="flex items-center gap-3">
							<Zap size={15} className="text-accent" />
							<div className="flex-1">
								<div>바로 답 받기를 기본으로 사용</div>
								<div className="text-faint">작업 중 Enter를 누르면 하던 일을 계속하면서 답합니다. 첨부 파일이 있으면 작업 뒤에 읽습니다.</div>
							</div>
							<Toggle on={quickReply} onChange={setQuickReplyDefault} label="바로 답 받기를 기본으로 사용" />
						</div>
						<div className="flex items-center gap-3">
							<span className="flex-1">오래 쉰 세션 정리 <span className="text-faint">(프로세스만 끄고 대화는 남김, 늘 깨어 있는 세션은 빼고)</span></span>
							<select value={snapshot?.idleCleanupMs ?? 0} onChange={event => void attempt(hub.setIdleCleanup(Number(event.target.value)))} className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none">
								{CLEANUP_OPTIONS.map(option => <option key={option.ms} value={option.ms}>{option.label}</option>)}
							</select>
						</div>
						{transport.local && <HelperHistoryCleanupRow />}
						<div className="flex items-center gap-3">
							<span className="flex-1">세션 버스 <span className="text-faint">(다른 앱의 세션과 메시지를 주고받음)</span>{bus?.error && <span className="ml-1 text-bad">{bus.error}</span>}</span>
							<Chip tone={bus?.running ? 'ok' : 'plain'}>{bus?.running ? `연결됨 · 다른 세션 ${bus.externalSessions.length}` : '꺼짐'}</Chip>
							<Toggle on={!!bus?.running} onChange={value => void attempt(value ? hub.startBus() : hub.stopBus()).then(result => result && toast(result.running ? '버스에 연결했습니다' : '버스를 껐습니다'))} label={bus?.running ? '버스 끄기' : '버스 켜기'} />
						</div>
					</div>
				</Section>

				<Section icon={Monitor} title="화면">
					<div className="mb-4 flex items-center gap-3 text-[12.5px]">
						<span className="shrink-0">테마</span>
						<GradientPicker />
					</div>
					<div className="flex items-center gap-3 text-[12.5px]">
						<span className="flex-1">밝기</span>
						<Segmented<ThemeChoice> value={theme} onChange={setTheme} options={[
							{ value: 'system', label: <Monitor size={13} />, tip: '시스템 따라' },
							{ value: 'light', label: <Sun size={13} />, tip: '밝게' },
							{ value: 'dark', label: <Moon size={13} />, tip: '어둡게' },
						]} />
					</div>
				</Section>
			</div>
		</div>
	);
}
