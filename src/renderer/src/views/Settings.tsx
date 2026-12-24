// 설정: AI 계정, 새 세션, 화면. 나머지 구역은 켜져 있는 기능(src/modules)이 끼운다. 기능 탭에서 기능을 켜고 끈다.

import { motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Blocks, Check, KeyRound, Monitor, Moon, Plus, Power, Radio, RefreshCw, Settings as SettingsIcon, SlidersHorizontal, Sun } from 'lucide-react';
import { type IDispatchSettings, SessionKind } from '@core/sessionHub';
import type { IStartupSettings } from '@shared/protocol';
import { AI_KINDS, AiRow, useAiOptions } from '../components/AiRows';
import { Tip } from '../components/Floating';
import { ModuleSlot } from '../components/ModuleSlot';
import { confirmAction } from '../components/Prompt';
import { defaultNewSettings, NewSessionSettings, OPEN_PERMISSIONS } from '../components/SettingSelect';
import { Section, Toggle } from '../components/settingsParts';
import { EASE, IconButton, KindGlyph, Segmented } from '../components/ui';
import { openLoginGuide, ProviderDetail, refreshUsage, useUsageRefreshing } from '../components/Usage';
import { hub, native, transport } from '../lib/engine';
import { MODULE_VIEWS } from '@modules/views';
import { isOn } from '../lib/modules';
import { attempt, toast, useStore } from '../lib/store';
import { GRADIENTS, setGradient, setTheme, ThemeChoice, useGradient, useTheme } from '../lib/theme';
import { ModuleSettings } from './ModuleSettings';

/** 새 세션을 만들 때 처음에 골라 둘 도구와 모델·생각 깊이·권한. */
function NewSessionDefaults() {
	const defaults = useStore(state => state.snapshot?.sessionDefaults);
	const ai = useAiOptions();
	const [saving, setSaving] = useState(false);
	const save = async (kind: SessionKind, settings?: IDispatchSettings) => {
		if (settings && OPEN_PERMISSIONS.has(settings.permissionMode ?? '') && settings.permissionMode !== defaults?.[kind]?.permissionMode &&
			!await confirmAction('새 세션 권한 변경', '앞으로 이 도구로 만드는 세션은 작업 실행 시 권한 확인을 건너뜁니다. 계속할까요?', '적용', true)) { return; }
		setSaving(true);
		try {
			await attempt(hub.setSessionDefaults(kind, settings), '새 세션 기본값을 저장하지 못했습니다');
			if (settings) { await ai.load(kind, true); }
		} finally {
			setSaving(false);
		}
	};
	return (
		<Section icon={Plus} title="새 세션 기본값">
			<p className="mb-2 text-[12px] text-muted">새 세션을 만들 때마다 변경할 수 있습니다. 관리창에서는 지시에 지정한 도구와 사용량에 따른 자동 배정이 우선합니다.</p>
			<fieldset disabled={saving} className="mb-1 flex items-center gap-2 text-[12px]">
				<span className="w-20">기본 도구</span>
				<Segmented<SessionKind> value={defaults?.kind ?? SessionKind.Claude} onChange={kind => void save(kind)}
					options={AI_KINDS.map(kind => ({ value: kind, label: <KindGlyph kind={kind} withLabel /> }))} />
			</fieldset>
			{AI_KINDS.map(kind => (
				<AiRow key={kind} kind={kind} ai={ai}>{options => (
					<fieldset disabled={saving} className="flex min-w-0 flex-1 flex-wrap gap-1 disabled:opacity-60">
						<NewSessionSettings options={options} value={defaultNewSettings(options)} onChange={({ model, effort, permissionMode }) => void save(kind, { model: model || undefined, effort: effort || undefined, permissionMode })} />
					</fieldset>
				)}</AiRow>
			))}
		</Section>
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

/** 세션을 다루는 기능들의 한 줄 설정. 보일 것이 없으면 구역도 없다. */
function SessionSection() {
	const any = useStore(state => Object.entries(MODULE_VIEWS).some(([id, view]) => view.session && isOn(state.snapshot, id)));
	return any && (
		<Section icon={Radio} title="세션">
			<div className="space-y-3 text-[12.5px]"><ModuleSlot name="session" /></div>
		</Section>
	);
}

function General() {
	const providers = useStore(state => state.providers);
	const theme = useTheme();
	const checking = useUsageRefreshing();
	const unmoved = useStore(state => state.snapshot?.dataUnmoved);

	return (
		<>
			{unmoved && <div className="rounded-xl bg-warn-soft px-4 py-3 text-[12.5px] text-warn">세션 자료를 앙상블 폴더로 다 옮기지 못했습니다. 지금 자리의 자료는 그대로 쓰며, 앙상블을 다음에 켤 때 다시 시도합니다.</div>}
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
				<ModuleSlot name="account" />
			</Section>

			<NewSessionDefaults />

			<ModuleSlot name="settings" />

			{transport.local && native && <StartupSection />}

			<SessionSection />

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
		</>
	);
}

type Tab = 'general' | 'modules';
/** 다른 화면에 다녀와도 보던 탭을 보인다. */
let lastTab: Tab = 'general';

export function SettingsView() {
	const [tab, setTab] = useState(lastTab);
	return (
		<div className="h-full overflow-y-auto">
			<div className="drag sticky top-0 z-10 flex h-12 items-center gap-3 bg-bg/80 px-6 backdrop-blur">
				<span className="flex items-center gap-2 text-[15px] font-semibold"><SettingsIcon size={17} className="text-accent" />설정</span>
				<Segmented<Tab> value={tab} onChange={value => { lastTab = value; setTab(value); }} options={[
					{ value: 'general', label: <><SlidersHorizontal size={13} />일반</>, tip: '계정·새 세션·켜져 있는 기능의 설정' },
					{ value: 'modules', label: <><Blocks size={13} />기능</>, tip: '기능 켜고 끄기' },
				]} />
			</div>
			<div className="mx-auto max-w-3xl space-y-4 px-6 pb-10 pt-2">{tab === 'general' ? <General /> : <ModuleSettings />}</div>
		</div>
	);
}
