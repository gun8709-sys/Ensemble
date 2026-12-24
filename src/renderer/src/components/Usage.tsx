// AI 별 남은 사용량, 로그인 안내, 컨텍스트 계기.
// 짧게는 % 로 보이고, 마우스를 올리거나 누르면 자세히 보인다. 보여 주는 내용은 AI 마다 다르다.

import { AlertTriangle, CheckCircle2, Copy, KeyRound, Download, FoldVertical, RefreshCw, SquareTerminal, Clock } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { IProviderStatus, ISessionHubSession, IUsageWindow } from '@core/sessionHub';
import { hub, native } from '../lib/engine';
import { cx, formatAgo, formatClock, formatNumber, formatPercent, formatTokens, formatUntil } from '../lib/format';
import { useRoute } from '../lib/nav';
import { useModule } from '../lib/modules';
import { autoCompactChoices, autoCompactLabel, changeSessionSetting, settingPending } from '../lib/sessionSettings';
import { attempt, setState, toast, useStore } from '../lib/store';
import { Hovercard, Tip } from './Floating';
import { Bar, Chip, Dialog, IconButton, KindGlyph, levelColor, Ring } from './ui';

/** 1분마다 다시 그린다 (남은 시간 표시). */
function useMinuteTick(): number {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

function remaining(window: IUsageWindow): number {
	return Math.max(0, 100 - window.usedPercent);
}

/** 초기화 시각이 지난 창은 다 채워진 것으로 본다. */
function effectiveWindow(window: IUsageWindow, now: number): IUsageWindow {
	if (window.resetsAt && window.resetsAt <= now) {
		return { ...window, usedPercent: 0, status: 'allowed' };
	}
	return window;
}

export function useProvider(kind: string): IProviderStatus | undefined {
	const providers = useStore(state => state.providers);
	return providers.find(provider => provider.kind === kind);
}

export function openLoginGuide(kind: string): void {
	setState({ loginGuide: kind });
}

// ---- 사용량 새로고침 ----
// 단추가 여러 곳(맨 위 띠·자세히·설정)에 있어도 한 번만 묻고, 묻는 동안은 모든 단추가 함께 돈다.

let refreshing: Promise<void> | undefined;
const refreshListeners = new Set<() => void>();

function emitRefreshing(): void {
	refreshListeners.forEach(listener => listener());
}

/** AI 별 남은 사용량과 로그인을 지금 공급자에 다시 묻는다. 새 값은 providers 알림으로 들어온다. */
export function refreshUsage(): Promise<void> {
	if (!refreshing) {
		refreshing = attempt(hub.refreshProviders(), '사용량을 새로 받지 못했습니다').then(providers => {
			// 단추가 돌고 끝났는데 값이 그대로면 고장 난 줄 안다. 직접 묻지 못한 AI 는 까닭을 알린다.
			const failed = (providers ?? []).filter(provider => provider.usageError);
			if (failed.length) {
				toast(failed.map(provider => `${provider.label}: ${provider.usageError}`).join(' · '), 'error');
			}
		}).finally(() => {
			refreshing = undefined;
			emitRefreshing();
		});
		emitRefreshing();
	}
	return refreshing;
}

export function useUsageRefreshing(): boolean {
	return useSyncExternalStore(listener => {
		refreshListeners.add(listener);
		return () => refreshListeners.delete(listener);
	}, () => !!refreshing);
}

/** 사용량 새로고침 단추. */
function UsageRefreshButton({ placement }: { placement?: 'top' | 'bottom' }) {
	const busy = useUsageRefreshing();
	return (
		<IconButton icon={RefreshCw} label={busy ? 'AI 사용량을 받는 중…' : 'AI 사용량 지금 새로 받기 (Claude·Codex 에 직접 물어봄)'} placement={placement} aria-busy={busy}
			className={cx('no-drag', busy && 'text-accent [&_svg]:animate-spin')} onClick={() => void refreshUsage()} />
	);
}

// ---- 남은 사용량 ----

/** 사용량 자세히: 창마다 남은 양, 초기화까지 남은 시간, 받은 때. */
export function ProviderDetail({ provider }: { provider: IProviderStatus }) {
	const now = useMinuteTick();
	const limits = provider.limits;
	const windows = (limits?.windows ?? []).map(window => effectiveWindow(window, now));
	return (
		<div className="space-y-3">
			<div className="flex items-center gap-2">
				<KindGlyph kind={provider.kind} size={15} withLabel />
				{provider.plan && <Chip>{provider.plan}</Chip>}
				<div className="flex-1" />
				<LoginState provider={provider} />
			</div>
			{windows.length > 0 ? (
				<div className="space-y-2.5">
					{windows.map(window => (
						<div key={window.id}>
							<div className="mb-1 flex items-baseline gap-2">
								<span className="font-medium">{window.label}</span>
								<span className="text-muted">{window.status === 'rejected' ? '한도 도달' : `${formatPercent(remaining(window))} 남음`}</span>
								<span className="flex-1" />
								<span className="text-[11px] text-faint">{formatPercent(window.usedPercent)} 사용</span>
							</div>
							<Bar percent={remaining(window)} color={levelColor(remaining(window), 'remaining')} />
							{window.resetsAt && (
								<div className="mt-1 flex items-center gap-1 text-[11px] text-muted">
									<Clock size={11} /> {formatUntil(window.resetsAt, now)} 다시 채워짐 ({formatClock(window.resetsAt)})
								</div>
							)}
						</div>
					))}
					{limits?.overage && <div className="rounded-md bg-warn-soft px-2 py-1 text-[11.5px] text-warn">한도를 넘어 추가 사용량으로 쓰는 중입니다.</div>}
					{limits?.credits && <div className="text-[11.5px] text-muted">남은 크레딧 {limits.credits}</div>}
					{provider.usageError && <div className="rounded-md bg-warn-soft px-2 py-1 text-[11.5px] text-warn">{provider.usageError}</div>}
					<div className="flex items-center gap-2 text-[11px] text-faint">
						<span className="flex-1">{formatAgo(limits?.at, now)} 받은 값 · 10분마다, {provider.label} 로 일할 때마다 새로 받음</span>
						<RefreshLink />
					</div>
				</div>
			) : (
				<div className="flex items-center gap-2 rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">
					<span className="flex-1">{provider.usageError ?? `아직 사용량 정보가 없습니다. 새로고침을 누르거나 ${provider.label} 세션에 일을 시키면 남은 양이 보입니다.`}</span>
					<RefreshLink />
				</div>
			)}
		</div>
	);
}

/** 자세히 보기 안의 작은 새로고침 단추 (그림만, 설명은 마우스를 올리면). */
function RefreshLink() {
	const busy = useUsageRefreshing();
	return (
		<Tip label={busy ? 'AI 사용량을 받는 중…' : 'AI 사용량 지금 새로 받기'}>
			<button type="button" onClick={() => void refreshUsage()} aria-busy={busy} aria-label="AI 사용량 지금 새로 받기" className={cx('inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-sunken hover:text-fg', busy && 'text-accent')}>
				<RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
			</button>
		</Tip>
	);
}

function LoginState({ provider }: { provider: IProviderStatus }) {
	if (!provider.installed) {
		return <Chip tone="bad"><Download size={11} /> 설치 필요</Chip>;
	}
	if (provider.loggedIn === false) {
		return <Chip tone="warn"><KeyRound size={11} /> 로그인 필요</Chip>;
	}
	if (provider.loggedIn) {
		return <Chip tone="ok"><CheckCircle2 size={11} /> 로그인됨</Chip>;
	}
	return <Chip>확인 중</Chip>;
}

/** 짧은 사용량 표시: 창마다 작은 막대와 남은 %. 로그인이 필요하면 안내 단추. */
export function ProviderBadge({ provider, compact }: { provider: IProviderStatus; compact?: boolean }) {
	const now = useMinuteTick();
	if (!provider.installed || provider.loggedIn === false) {
		return (
			<Tip label={!provider.installed ? `${provider.label} 이(가) 설치되어 있지 않습니다. 눌러서 설치 안내 보기` : `${provider.label} 로그인이 필요합니다. 눌러서 로그인 안내 보기`}>
				<button type="button" onClick={() => openLoginGuide(provider.kind)} className="no-drag inline-flex h-7 items-center gap-1.5 rounded-lg bg-warn-soft px-2 text-[12px] font-medium text-warn transition-colors hover:brightness-110">
					<KindGlyph kind={provider.kind} size={13} />
					{!provider.installed ? <Download size={13} /> : <KeyRound size={13} />}
					{!compact && <span>{!provider.installed ? '설치' : '로그인'}</span>}
				</button>
			</Tip>
		);
	}
	const windows = (provider.limits?.windows ?? []).map(window => effectiveWindow(window, now));
	// 짧게는 5시간·1주 같은 큰 창 둘만 보인다. 나머지는 자세히 보기에.
	const shown = windows.filter(window => !window.id.startsWith('seven_day_') || window.status === 'rejected').slice(0, compact ? 1 : 2);
	const tightest = [...windows].sort((a, b) => remaining(a) - remaining(b))[0];
	return (
		<Hovercard content={() => <ProviderDetail provider={provider} />}>
			<button type="button" className="no-drag inline-flex h-7 items-center gap-2 rounded-lg px-2 text-[11.5px] text-muted transition-colors hover:bg-sunken hover:text-fg">
				<KindGlyph kind={provider.kind} size={13} />
				{shown.length === 0 && <span className="text-faint">—</span>}
				{(compact && tightest ? [tightest] : shown).map(window => (
					<span key={window.id} className="inline-flex items-center gap-1">
						<span className="text-faint">{window.label.replace('시간', 'h').replace(/^1주.*/, '1주')}</span>
						<span className="w-8"><Bar percent={remaining(window)} color={levelColor(remaining(window), 'remaining')} className="h-1" /></span>
						<span className={cx('tabular-nums', window.status === 'rejected' && 'text-bad')}>{window.status === 'rejected' ? '소진' : formatPercent(remaining(window))}</span>
					</span>
				))}
			</button>
		</Hovercard>
	);
}

/** 관리창 머리의 AI 사용량 띠. */
export function ProviderStrip() {
	const all = useStore(state => state.providers);
	// 세션 대화 화면에서는 그 세션의 AI(Claude 면 Claude, Codex 면 Codex) 사용량만 보인다.
	const route = useRoute();
	const sessionKind = useStore(state => route.name === 'chat' && route.sessionId
		? state.snapshot?.sessions.find(session => session.id === route.sessionId)?.kind
		: undefined);
	const own = sessionKind ? all.filter(provider => provider.kind === sessionKind) : [];
	const providers = own.length ? own : all;
	if (!providers.length) {
		return null;
	}
	return (
		<div className="flex items-center gap-1">
			{providers.map(provider => <ProviderBadge key={provider.kind} provider={provider} />)}
			<UsageRefreshButton placement="bottom" />
		</div>
	);
}

// ---- 로그인 안내 ----

function CommandLine({ command }: { command: string }) {
	return (
		<div className="flex items-center gap-2 rounded-lg border border-line bg-sunken px-3 py-2 font-mono text-[12.5px]">
			<span className="text-faint">&gt;</span>
			<span className="selectable flex-1">{command}</span>
			<Tip label="명령 복사">
				<button type="button" className="text-muted hover:text-fg" onClick={() => { native?.copyText(command); toast('명령을 복사했습니다', 'ok'); }}>
					<Copy size={14} />
				</button>
			</Tip>
		</div>
	);
}

export function LoginGuide({ provider }: { provider: IProviderStatus }) {
	const [checking, setChecking] = useState(false);
	const install = !provider.installed;
	const command = install ? (provider.kind === 'codex' ? 'npm install -g @openai/codex' : 'irm https://claude.ai/install.ps1 | iex') : provider.loginCommand;
	const recheck = async () => {
		setChecking(true);
		const providers = await attempt(hub.refreshProviders(), '확인하지 못했습니다');
		setChecking(false);
		const next = providers?.find(item => item.kind === provider.kind);
		if (next?.loggedIn) {
			toast(`${provider.label} 로그인을 확인했습니다`, 'ok');
		} else if (next) {
			toast(next.installed ? '아직 로그인되지 않았습니다' : '아직 설치되지 않았습니다', 'error');
		}
	};
	return (
		<div className="space-y-4">
			{provider.loggedIn ? (
				<div className="flex items-start gap-3 rounded-xl bg-ok-soft p-3 text-[12.5px]">
					<CheckCircle2 size={16} className="mt-0.5 shrink-0 text-ok" />
					<div>지금 {provider.label} 에 로그인되어 있습니다{provider.plan ? ` (${provider.plan})` : ''}. 다른 계정으로 바꾸려면 아래처럼 다시 로그인하세요.</div>
				</div>
			) : (
				<div className="flex items-start gap-3 rounded-xl bg-warn-soft p-3 text-[12.5px]">
					<AlertTriangle size={16} className="mt-0.5 shrink-0 text-warn" />
					<div>
						{install
							? <>{provider.label} CLI 가 이 PC 에 없습니다. 설치한 뒤 로그인하면 {provider.label} 세션을 쓸 수 있습니다.</>
							: <>{provider.label} 에 로그인되어 있지 않습니다. 로그인해야 {provider.label} 세션이 일할 수 있습니다.</>}
					</div>
				</div>
			)}
			<ol className="space-y-2">
				{provider.loginSteps.map((step, index) => (
					<li key={index} className="flex gap-2.5">
						<span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">{index + 1}</span>
						<span className="text-[13px]">{step.split('`').map((part, i) => i % 2 ? <code key={i} className="rounded bg-sunken px-1 font-mono text-[12px]">{part}</code> : part)}</span>
					</li>
				))}
			</ol>
			<CommandLine command={command} />
			<div className="flex flex-wrap items-center justify-end gap-2">
				{!install && native && (
					<button type="button" onClick={() => void attempt(native!.openTerminal(provider.loginCommand), '터미널을 열지 못했습니다')} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-sunken px-3 text-[12.5px] hover:bg-line">
						<SquareTerminal size={14} /> 터미널에서 로그인
					</button>
				)}
				<button type="button" onClick={() => void recheck()} disabled={checking} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white hover:brightness-110 disabled:opacity-60">
					<RefreshCw size={14} className={checking ? 'animate-spin' : ''} /> 다시 확인
				</button>
			</div>
		</div>
	);
}

/** 앱 어디서든 여는 로그인 안내 창. */
export function LoginGuideDialog() {
	const kind = useStore(state => state.loginGuide);
	const provider = useProvider(kind ?? '');
	const close = () => setState({ loginGuide: undefined });
	const openedLoggedOut = useRef(false);
	useEffect(() => {
		openedLoggedOut.current = !!kind && provider?.loggedIn !== true;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [kind]);
	useEffect(() => {
		// 로그인이 안 된 상태에서 연 안내는 로그인이 확인되면 저절로 닫는다.
		if (kind && provider?.loggedIn && openedLoggedOut.current) {
			const timer = setTimeout(close, 600);
			return () => clearTimeout(timer);
		}
		return undefined;
	}, [kind, provider?.loggedIn]);
	return (
		<Dialog open={!!kind && !!provider} onClose={close} title={provider ? `${provider.label} ${provider.installed ? '로그인' : '설치'} 안내` : ''} icon={KeyRound}>
			{provider && <LoginGuide provider={provider} />}
		</Dialog>
	);
}

// ---- 컨텍스트 ----

function contextPercent(session: Pick<ISessionHubSession, 'usage'>): number | undefined {
	const usage = session.usage;
	if (!usage?.contextTokens || !usage.contextWindow) {
		return undefined;
	}
	return Math.min(100, (usage.contextTokens / usage.contextWindow) * 100);
}

function formatCost(usd: number): string {
	if (usd > 0 && usd < 0.01) {
		return `$${usd.toFixed(3)}`;
	}
	return `$${usd.toFixed(2)}`;
}

function Row({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
	return (
		<div className="flex items-baseline gap-2">
			<span className="text-muted">{label}</span>
			<span className="flex-1 border-b border-dotted border-line" />
			<span className="tabular-nums">{value}</span>
			{hint && <span className="text-[11px] text-faint">{hint}</span>}
		</div>
	);
}

/** 컨텍스트 자세히. Claude 와 Codex 는 알려 주는 값이 달라 따로 보인다. */
function ContextDetail({ session }: { session: ISessionHubSession }) {
	const usage = session.usage;
	const percent = contextPercent(session);
	const codex = session.kind === 'codex';
	return (
		<div className="space-y-3">
			<div className="flex items-center gap-2">
				<KindGlyph kind={session.kind} size={15} />
				<span className="font-semibold">컨텍스트</span>
				{(session.modelInUse ?? session.model) && <Chip>{session.modelInUse ?? session.model}</Chip>}
				<span className="flex-1" />
				<span className="text-[15px] font-semibold tabular-nums" style={{ color: levelColor(percent, 'used') }}>{formatPercent(percent)}</span>
			</div>
			{usage?.contextTokens !== undefined ? (
				<>
					<Bar percent={percent} color={levelColor(percent, 'used')} className="h-2" />
					<div className="space-y-1.5 text-[12px]">
						<Row label={codex ? '마지막 요청에 든 토큰' : '지금 대화에 든 토큰'} value={formatNumber(usage.contextTokens)} />
						<Row label={codex ? '모델 컨텍스트 창' : '컨텍스트 창'} value={usage.contextWindow ? formatNumber(usage.contextWindow) : '모름'} />
						{usage.contextWindow && <Row label="남은 공간" value={formatNumber(Math.max(0, usage.contextWindow - usage.contextTokens))} />}
					</div>
					<div className="space-y-1.5 border-t border-line pt-2 text-[12px]">
						<Row label={codex ? '마지막 차례 입력' : '마지막 차례 입력 (캐시 포함)'} value={formatTokens(usage.inputTokens)} />
						<Row label="마지막 차례 출력" value={formatTokens(usage.outputTokens)} />
						{!codex && usage.costUsd !== undefined && <Row label="이 대화 비용 (API 환산)" value={formatCost(usage.costUsd)} />}
					</div>
					<div className="text-[11px] leading-relaxed text-faint">
						{codex
							? 'Codex 는 창이 차면 오래된 내용을 스스로 줄입니다. 사용량은 ChatGPT 요금제에서 차감됩니다.'
							: '비용은 요금제 사용자에게는 참고용입니다.'}
					</div>
				</>
			) : (
				<div className="rounded-lg bg-sunken px-3 py-2 text-[12px] text-muted">아직 기록이 없습니다. 한 번 대화하면 보입니다.</div>
			)}
			{useModule('auto-compact') && !codex && <AutoCompact session={session} />}
		</div>
	);
}

/** 자동 압축 고르기와 지금 압축 (Claude). 일하는 중에 바꿔도 바로 적용된다. */
function AutoCompact({ session }: { session: ISessionHubSession }) {
	const choices = autoCompactChoices(session.usage?.contextWindow);
	const current = session.autoCompact;
	const busy = session.state === 'busy';
	const chosen = choices.find(choice => choice.value === current);
	return (
		<div className="space-y-2 border-t border-line pt-2.5 text-[12px]">
			<div className="flex items-center gap-1.5">
				<FoldVertical size={13} className="text-muted" />
				<span className="font-medium">자동 압축</span>
				{settingPending(session, 'autoCompact') && (
					<Tip label="지금 하던 일이 끝나면 적용됩니다"><span className="inline-flex text-warn"><Clock size={12} /></span></Tip>
				)}
				<span className="flex-1" />
				<Tip label={busy ? '하던 일이 끝나면 앞 대화를 요약합니다' : '지금 앞 대화를 요약해 컨텍스트를 비웁니다'}>
					<button type="button" onClick={() => void attempt(hub.sendMessage(session.id, '/compact', []), '압축을 보내지 못했습니다')} className="inline-flex h-6 items-center gap-1 rounded-md bg-sunken px-2 text-[11.5px] text-muted transition-colors hover:text-fg">
						<FoldVertical size={12} />{busy ? '하던 일 뒤에 압축' : '지금 압축'}
					</button>
				</Tip>
			</div>
			<div className="flex flex-wrap gap-1">
				{choices.map(choice => (
					<Tip key={choice.label} label={choice.description}>
						<button type="button" aria-pressed={choice.value === current}
							onClick={() => choice.value !== current && void changeSessionSetting(session, 'autoCompact', { autoCompact: choice.value ?? null }, autoCompactLabel(choice.value))}
							className={cx('h-6 rounded-md px-2 text-[11.5px] tabular-nums transition-colors', choice.value === current ? 'grad-pill font-medium text-fg' : 'bg-sunken text-muted hover:text-fg')}>
							{choice.label}
						</button>
					</Tip>
				))}
			</div>
			<div className="text-[11px] leading-relaxed text-faint">{chosen?.description ?? `대화가 약 ${autoCompactLabel(current)} 토큰에 가까워지면 앞 대화를 요약합니다`}.</div>
		</div>
	);
}

/** 짧은 컨텍스트 표시: 고리와 %. 올리거나 누르면 자세히. */
export function ContextMeter({ session, size = 'sm' }: { session: ISessionHubSession; size?: 'sm' | 'md' }) {
	const percent = contextPercent(session);
	const tokens = session.usage?.contextTokens;
	return (
		<Hovercard content={() => <ContextDetail session={session} />}>
			<button type="button" className={cx('no-drag inline-flex items-center gap-1 rounded-md px-1.5 text-muted tabular-nums transition-colors hover:bg-sunken hover:text-fg', size === 'sm' ? 'h-6 text-[11px]' : 'h-7 text-[12px]')}>
				<Ring percent={percent} size={size === 'sm' ? 13 : 15} color={levelColor(percent, 'used')} />
				{percent !== undefined ? formatPercent(percent) : tokens ? formatTokens(tokens) : '—'}
			</button>
		</Hovercard>
	);
}
