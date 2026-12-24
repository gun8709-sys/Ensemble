// 앱 틀: 왼쪽 그림 단추 줄, 맨 위 상태 띠(모든 화면에 고정), 가운데 화면, 알림 띠와 대화상자.

import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CheckCircle2, ChevronLeft, ChevronRight, Inbox, Info, KanbanSquare, LayoutGrid, MessagesSquare, Settings, TriangleAlert, Unplug } from 'lucide-react';
import { useEffect } from 'react';
import type { ISessionReport } from '@core/sessionHub';
import { Tip } from './components/Floating';
import { MediaFeedbackHost } from './components/MediaFeedback';
import { VideoViewerHost } from './components/VideoViewer';
import { ModelViewerHost } from './components/ModelViewer';
import { ImageViewerHost } from './components/ImageViewer';
import { PromptHost } from './components/Prompt';
import { StatusBar } from './components/StatusBar';
import { EASE } from './components/ui';
import { LoginGuideDialog } from './components/Usage';
import { connected, native } from './lib/engine';
import { cx, oneLine } from './lib/format';
import { dialogOpen } from './lib/hooks';
import { goBack, goForward, navigate, Route, useNavTargets, useRoute } from './lib/nav';
import { onReport, useStore } from './lib/store';
import { ChatView } from './views/Chat';
import { CommandCenter } from './views/CommandCenter';
import { NewSessionDialog } from './views/NewSession';
import { ReportsView } from './views/Reports';
import { SettingsView } from './views/Settings';
import { TasksView } from './views/Tasks';

const RAIL: readonly { name: Route['name']; icon: typeof LayoutGrid; label: string }[] = [
	{ name: 'center', icon: LayoutGrid, label: '관리창' },
	{ name: 'chat', icon: MessagesSquare, label: '대화' },
	{ name: 'tasks', icon: KanbanSquare, label: 'AI일감' },
	{ name: 'reports', icon: Inbox, label: '보고' },
];

function RailButton({ item, active, badge, dot }: { item: typeof RAIL[number]; active: boolean; badge?: number; dot?: boolean }) {
	return (
		<Tip label={item.label} placement="right">
			<button
				type="button"
				onClick={() => navigate({ name: item.name } as Route)}
				className={cx('no-drag relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors duration-150', active ? 'text-accent' : 'text-faint hover:bg-sunken hover:text-fg')}
			>
				{active && <motion.span layoutId="rail-active" className="grad-pill absolute inset-0 rounded-xl" transition={{ duration: 0.25, ease: EASE }} />}
				<item.icon size={19} strokeWidth={1.8} className="relative" />
				{!!badge && <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-warn px-1 text-center text-[10px] font-semibold leading-4 text-white">{badge}</span>}
				{dot && <span className="absolute right-1 top-1 h-2 w-2 rounded-full ring-2 ring-canvas" style={{ backgroundImage: 'var(--grad)' }} />}
			</button>
		</Tip>
	);
}

/** 단추 풍선에 보일 화면 이름. */
function routeLabel(route: Route, sessionName: (id: string) => string | undefined): string {
	switch (route.name) {
		case 'center': return '관리창';
		case 'chat': return route.sessionId ? `대화 · ${sessionName(route.sessionId) ?? '세션'}` : '대화';
		case 'tasks': return route.issueKey ? `AI일감 · ${route.issueKey}` : 'AI일감';
		case 'reports': return '보고';
		case 'settings': return '설정';
	}
}

const IS_MAC = /Mac/i.test(navigator.platform);

/** 뒤로·앞으로 단추. 풍선에 갈 곳과 단축키를 보인다. */
function HistoryButtons() {
	const sessions = useStore(state => state.snapshot?.sessions);
	useStore(state => state.tasks);
	const { back, forward } = useNavTargets();
	const name = (id: string) => sessions?.find(session => session.id === id)?.name;
	const items = [
		{ icon: ChevronLeft, target: back, go: goBack, label: '뒤로', key: IS_MAC ? '⌘[' : 'Alt+←' },
		{ icon: ChevronRight, target: forward, go: goForward, label: '앞으로', key: IS_MAC ? '⌘]' : 'Alt+→' },
	];
	return (
		<div className="no-drag mb-1 flex gap-0.5">
			{items.map(item => (
				<Tip key={item.label} label={item.target ? `${item.label} · ${routeLabel(item.target, name)} (${item.key})` : `${item.label} · 갈 곳 없음`} placement="right">
					<button
						type="button"
						onClick={() => item.go()}
						disabled={!item.target}
						className="flex h-7 w-6 items-center justify-center rounded-lg text-faint transition-colors duration-150 hover:bg-sunken hover:text-fg disabled:pointer-events-none disabled:opacity-30"
					>
						<item.icon size={16} strokeWidth={2} />
					</button>
				</Tip>
			))}
		</div>
	);
}

/** Alt+←/→(맥은 ⌘[ ⌘]), 키보드의 뒤로·앞으로 키, 마우스 4·5번(뒤로·앞으로) 단추. */
function useHistoryKeys(): void {
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || dialogOpen()) {
				return;
			}
			let go: (() => boolean) | undefined;
			if (event.key === 'BrowserBack') {
				go = goBack;
			} else if (event.key === 'BrowserForward') {
				go = goForward;
			} else if (IS_MAC ? (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) : (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey)) {
				const backKey = IS_MAC ? '[' : 'ArrowLeft';
				const forwardKey = IS_MAC ? ']' : 'ArrowRight';
				go = event.key === backKey ? goBack : event.key === forwardKey ? goForward : undefined;
			}
			if (go) {
				event.preventDefault();
				go();
			}
		};
		const onMouse = (event: MouseEvent) => {
			if (event.button !== 3 && event.button !== 4) {
				return;
			}
			event.preventDefault();
			if (event.type === 'mouseup' && !dialogOpen()) {
				(event.button === 3 ? goBack : goForward)();
			}
		};
		window.addEventListener('keydown', onKey);
		window.addEventListener('mousedown', onMouse, true);
		window.addEventListener('mouseup', onMouse, true);
		return () => {
			window.removeEventListener('keydown', onKey);
			window.removeEventListener('mousedown', onMouse, true);
			window.removeEventListener('mouseup', onMouse, true);
		};
	}, []);
}

function Rail({ route }: { route: Route }) {
	const questions = useStore(state => state.questions.filter(question => question.entry.answer === undefined).length);
	const busy = useStore(state => state.snapshot?.sessions.filter(session => session.state === 'busy').length ?? 0);
	const updateReady = useStore(state => !!state.update?.ready);
	return (
		<nav className="drag flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-bg pb-3 pt-2">
			<Tip label={busy ? `앙상블 · ${busy}개 세션이 일하는 중` : '앙상블'} placement="right">
				<div className="mb-2 flex h-9 w-9 items-center justify-center">
					{/* 앱 아이콘(노래하는 세 친구). 일하는 세션이 있으면 콩콩 뛴다. */}
					<motion.img
						src="icons/app.svg"
						alt=""
						draggable={false}
						className="h-8 w-8 select-none drop-shadow-sm"
						animate={busy ? { y: [0, -3, 0, 0], rotate: [0, -4, 4, 0] } : { y: 0, rotate: 0 }}
						transition={busy ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.3 }}
					/>
				</div>
			</Tip>
			<HistoryButtons />
			{RAIL.map(item => <RailButton key={item.name} item={item} active={route.name === item.name} badge={item.name === 'center' ? questions : undefined} />)}
			<div className="flex-1" />
			<RailButton item={{ name: 'settings', icon: Settings, label: updateReady ? '설정 · 새 버전 준비됨' : '설정' }} active={route.name === 'settings'} dot={updateReady} />
		</nav>
	);
}

function Toasts() {
	const toasts = useStore(state => state.toasts);
	return (
		<div className="pointer-events-none fixed bottom-24 left-1/2 z-[70] flex -translate-x-1/2 flex-col items-center gap-2">
			<AnimatePresence>
				{toasts.map(toast => {
					const Icon = toast.kind === 'error' ? TriangleAlert : toast.kind === 'ok' ? CheckCircle2 : Info;
					return (
						<motion.div
							key={toast.id}
							layout
							initial={{ opacity: 0, y: 12, scale: 0.96 }}
							animate={{ opacity: 1, y: 0, scale: 1 }}
							exit={{ opacity: 0, y: 6, scale: 0.97 }}
							transition={{ duration: 0.2, ease: EASE }}
							className={cx('glass flex max-w-md items-center gap-2 rounded-xl border px-3 py-2 text-[12.5px] shadow-lg', toast.kind === 'error' ? 'border-bad/30 bg-raised text-bad' : 'border-line bg-raised text-fg')}
						>
							<Icon size={14} className={toast.kind === 'ok' ? 'text-ok' : undefined} />{toast.text}
						</motion.div>
					);
				})}
			</AnimatePresence>
		</div>
	);
}

/** 운영체제 알림으로 알리는 보고와 그 이름. */
const NOTIFIED: Partial<Record<ISessionReport['kind'], string>> = { done: '완료 보고', progress: '진행 보고', failed: '멈춤', question: '질문' };

/** 창을 보고 있지 않을 때 끝난 일·요청한 진행 보고·질문을 운영체제 알림으로 알린다. 알리지 않는 기록(quiet)은 store 가 거른다. */
function useDesktopNotifications(): void {
	useEffect(() => onReport(report => {
		if (!native || (document.visibilityState === 'visible' && document.hasFocus())) {
			return;
		}
		const kind = NOTIFIED[report.kind];
		if (kind) {
			const title = `${report.sessionName ?? '앙상블'} · ${kind}`;
			native.notify(title, oneLine(report.text.replace(/[#*`>_]/g, ''), 160));
		}
	}), []);
}

function Screen({ route }: { route: Route }) {
	switch (route.name) {
		case 'center': return <CommandCenter />;
		case 'chat': return <ChatView sessionId={route.sessionId} />;
		case 'tasks': return <TasksView issueKey={route.issueKey} />;
		case 'reports': return <ReportsView />;
		case 'settings': return <SettingsView />;
	}
}

export function App() {
	const route = useRoute();
	useDesktopNotifications();
	useHistoryKeys();

	if (!connected) {
		return (
			<div className="flex h-full items-center justify-center">
				<div className="flex flex-col items-center gap-2 text-muted">
					<Unplug size={28} className="text-faint" />
					<div className="text-[14px] font-medium text-fg">엔진에 연결되지 않았습니다</div>
					<div className="text-[12px]">앙상블 앱 안에서 여세요.</div>
				</div>
			</div>
		);
	}

	return (
		<MotionConfig reducedMotion="user" transition={{ duration: 0.2, ease: EASE }}>
			<div className="app-backdrop" aria-hidden />
			<div className="fixed inset-0 z-[1] flex overflow-clip">
				<Rail route={route} />
				<div className="flex min-w-0 flex-1 flex-col">
					{/* 상태 띠는 화면을 바꿔도 그대로 위에 고정된다 */}
					<StatusBar />
					<main className="relative min-h-0 min-w-0 flex-1 overflow-clip">
						<AnimatePresence mode="wait" initial={false}>
							<motion.div
								key={route.name}
								className="absolute inset-0"
								initial={{ opacity: 0, y: 6 }}
								animate={{ opacity: 1, y: 0 }}
								exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
								transition={{ duration: 0.2, ease: EASE }}
							>
								<Screen route={route} />
							</motion.div>
						</AnimatePresence>
					</main>
				</div>
			</div>
			<Toasts />
			<NewSessionDialog />
			<LoginGuideDialog />
			<PromptHost />
			<ImageViewerHost />
			<VideoViewerHost />
			<ModelViewerHost />
			<MediaFeedbackHost />
		</MotionConfig>
	);
}
