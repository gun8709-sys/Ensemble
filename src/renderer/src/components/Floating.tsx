// 떠 있는 작은 창: 설명 풍선(Tip), 자세히 보기(Hovercard), 메뉴(Menu 는 눌러서, ContextMenu 는 오른쪽 클릭으로).
// PC 는 마우스를 올리면, 휴대폰은 길게 누르면 보인다. Hovercard 는 눌러서 고정할 수 있다.

import { AnimatePresence, motion } from 'motion/react';
import { cloneElement, isValidElement, ReactElement, ReactNode, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** corner: 왼쪽 위 모서리를 기준 자리에 맞춘다 (오른쪽 클릭 메뉴). */
type Placement = 'top' | 'bottom' | 'right' | 'left' | 'corner';

interface IPosition {
	readonly left: number;
	readonly top: number;
	readonly origin: string;
}

const GAP = 8;
const MARGIN = 8;
const stop = (event: React.SyntheticEvent) => event.stopPropagation();

/** 떠 있는 창을 닫은 마지막 누름. */
let closing: PointerEvent | undefined;

/** 떠 있는 창을 닫으려고 밖을 누른 것인지. 뒤의 카드가 그 누름에 다른 화면을 열지 않으려고 본다. */
export function closedFloating(press: PointerEvent): boolean {
	return press === closing;
}

function place(anchor: DOMRect, size: { width: number; height: number }, placement: Placement): IPosition {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	let side = placement;
	if (side === 'bottom' && anchor.bottom + GAP + size.height > vh - MARGIN && anchor.top - GAP - size.height > MARGIN) {
		side = 'top';
	} else if (side === 'top' && anchor.top - GAP - size.height < MARGIN && anchor.bottom + GAP + size.height < vh - MARGIN) {
		side = 'bottom';
	} else if (side === 'right' && anchor.right + GAP + size.width > vw - MARGIN) {
		side = 'left';
	} else if (side === 'left' && anchor.left - GAP - size.width < MARGIN) {
		side = 'right';
	}
	let left: number;
	let top: number;
	if (side === 'corner') {
		left = anchor.left;
		top = anchor.top;
	} else if (side === 'top' || side === 'bottom') {
		left = anchor.left + anchor.width / 2 - size.width / 2;
		top = side === 'bottom' ? anchor.bottom + GAP : anchor.top - GAP - size.height;
	} else {
		top = anchor.top + anchor.height / 2 - size.height / 2;
		left = side === 'right' ? anchor.right + GAP : anchor.left - GAP - size.width;
	}
	left = Math.max(MARGIN, Math.min(left, vw - size.width - MARGIN));
	top = Math.max(MARGIN, Math.min(top, vh - size.height - MARGIN));
	const origin = side === 'corner' ? 'top left' : side === 'bottom' ? 'top center' : side === 'top' ? 'bottom center' : side === 'right' ? 'center left' : 'center right';
	return { left, top, origin };
}

function FloatingLayer({ anchor, placement, open, children, onPointerEnter, onPointerLeave, className, layerRef }: {
	anchor: HTMLElement | null;
	placement: Placement;
	open: boolean;
	children: ReactNode;
	onPointerEnter?: () => void;
	onPointerLeave?: () => void;
	className: string;
	layerRef?: React.RefObject<HTMLDivElement | null>;
}) {
	const ref = useRef<HTMLDivElement | null>(null);
	const [position, setPosition] = useState<IPosition | undefined>();

	useLayoutEffect(() => {
		if (!open || !anchor || !ref.current) {
			setPosition(undefined);
			return;
		}
		const update = () => {
			if (ref.current && anchor.isConnected) {
				setPosition(place(anchor.getBoundingClientRect(), { width: ref.current.offsetWidth, height: ref.current.offsetHeight }, placement));
			}
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(ref.current);
		window.addEventListener('resize', update);
		window.addEventListener('scroll', update, true);
		return () => {
			observer.disconnect();
			window.removeEventListener('resize', update);
			window.removeEventListener('scroll', update, true);
		};
	}, [open, anchor, placement]);

	return createPortal(
		<AnimatePresence>
			{open && (
				<motion.div
					ref={element => {
						ref.current = element;
						if (layerRef) {
							layerRef.current = element;
						}
					}}
					className={className}
					style={{ position: 'fixed', left: position?.left ?? -9999, top: position?.top ?? -9999, transformOrigin: position?.origin, zIndex: anchor?.closest('[data-media-viewer]') ? 81 : 60 }}
					initial={{ opacity: 0, scale: 0.96 }}
					animate={{ opacity: position ? 1 : 0, scale: 1 }}
					exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.1 } }}
					transition={{ duration: 0.16, ease: [0, 0, 0.2, 1] }}
					onPointerEnter={onPointerEnter}
					onPointerLeave={onPointerLeave}
					// 포털이어도 React 사건은 이 창을 연 카드로 올라간다. 안에서 누른 것이 뒤의 카드를 고르거나 메뉴를 하나 더 열지 않게 한다.
					onClick={stop}
					onDoubleClick={stop}
					onContextMenu={stop}
				>
					{children}
				</motion.div>
			)}
		</AnimatePresence>,
		document.body,
	);
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
	if (typeof ref === 'function') {
		ref(value);
	} else if (ref && typeof ref === 'object') {
		(ref as React.RefObject<T | null>).current = value;
	}
}

/** 감싼 요소의 ref 를 살리면서 위치를 잴 요소를 받는다. 콜백은 늘 같아야 렌더마다 다시 불리지 않는다. */
function useAnchorRef(children: ReactNode): [HTMLElement | null, (element: HTMLElement | null) => void] {
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	const childRef = useRef<React.Ref<HTMLElement> | undefined>(undefined);
	childRef.current = isValidElement<TriggerProps>(children) ? children.props.ref : undefined;
	const setRef = useCallback((element: HTMLElement | null) => {
		setAnchor(element);
		assignRef(childRef.current, element);
	}, []);
	return [anchor, setRef];
}

/** 길게 누르기를 알아본다 (휴대폰). */
function useLongPress(onLongPress: () => void, ms = 450) {
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const fired = useRef(false);
	const start = useCallback((event: React.PointerEvent) => {
		if (event.pointerType !== 'touch') {
			return;
		}
		fired.current = false;
		clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			fired.current = true;
			onLongPress();
		}, ms);
	}, [onLongPress, ms]);
	const cancel = useCallback(() => clearTimeout(timer.current), []);
	return { start, cancel, fired };
}

type TriggerProps = {
	ref?: React.Ref<HTMLElement>;
	onPointerEnter?: (event: React.PointerEvent) => void;
	onPointerLeave?: (event: React.PointerEvent) => void;
	onPointerDown?: (event: React.PointerEvent) => void;
	onPointerUp?: (event: React.PointerEvent) => void;
	onClick?: (event: React.MouseEvent) => void;
	onContextMenu?: (event: React.MouseEvent) => void;
	onFocus?: (event: React.FocusEvent) => void;
	onBlur?: (event: React.FocusEvent) => void;
	'aria-label'?: string;
};

/** 설명 풍선. 단추에 글 대신 그림을 쓰므로 설명은 여기에 둔다. */
export function Tip({ label, children, placement = 'top', delay = 300 }: { label: ReactNode; children: ReactElement; placement?: Placement; delay?: number }) {
	const [anchor, setRef] = useAnchorRef(children);
	const [open, setOpen] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const longPress = useLongPress(() => setOpen(true));

	useEffect(() => () => clearTimeout(timer.current), []);

	if (!isValidElement<TriggerProps>(children) || !label) {
		return children;
	}
	const props = children.props;
	return (
		<>
			{cloneElement(children, {
				ref: setRef,
				'aria-label': props['aria-label'] ?? (typeof label === 'string' ? label : undefined),
				onPointerEnter: event => {
					props.onPointerEnter?.(event);
					if (event.pointerType === 'mouse') {
						clearTimeout(timer.current);
						timer.current = setTimeout(() => setOpen(true), delay);
					}
				},
				onPointerLeave: event => {
					props.onPointerLeave?.(event);
					clearTimeout(timer.current);
					longPress.cancel();
					setOpen(false);
				},
				onPointerDown: event => {
					props.onPointerDown?.(event);
					clearTimeout(timer.current);
					setOpen(false);
					longPress.start(event);
				},
				onPointerUp: event => {
					props.onPointerUp?.(event);
					longPress.cancel();
					if (longPress.fired.current) {
						setTimeout(() => setOpen(false), 1400);
					}
				},
				onClick: event => {
					if (longPress.fired.current) {
						// 길게 눌러 설명을 본 것은 누름이 아니다.
						longPress.fired.current = false;
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					props.onClick?.(event);
				},
				onContextMenu: event => {
					if (longPress.fired.current) {
						event.preventDefault();
					}
					props.onContextMenu?.(event);
				},
				onFocus: event => {
					props.onFocus?.(event);
					if ((event.target as HTMLElement).matches(':focus-visible')) {
						setOpen(true);
					}
				},
				onBlur: event => {
					props.onBlur?.(event);
					setOpen(false);
				},
			})}
			<FloatingLayer anchor={anchor} placement={placement} open={open} className="pointer-events-none max-w-72 rounded-md bg-fg px-2 py-1 text-[12px] leading-snug text-canvas shadow-lg">
				{label}
			</FloatingLayer>
		</>
	);
}

/**
 * 자세히 보기. 마우스를 올리면 잠깐 보이고, 누르면 고정된다 (밖을 누르거나 Esc 로 닫는다).
 * 휴대폰은 누르면 열린다.
 */
export function Hovercard({ content, children, placement = 'bottom', className = '' }: { content: () => ReactNode; children: ReactElement; placement?: Placement; className?: string }) {
	const [anchor, setRef] = useAnchorRef(children);
	const [hover, setHover] = useState(false);
	const [pinned, setPinned] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const layer = useRef<HTMLDivElement | null>(null);
	const open = hover || pinned;

	const enter = () => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setHover(true), 220);
	};
	const leave = () => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setHover(false), 160);
	};

	useEffect(() => {
		if (!pinned) {
			return;
		}
		const onDown = (event: PointerEvent) => {
			const target = event.target as Node;
			if (!layer.current?.contains(target) && !anchor?.contains(target)) {
				closing = event;
				setPinned(false);
				setHover(false);
			}
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				setPinned(false);
				setHover(false);
			}
		};
		window.addEventListener('pointerdown', onDown, true);
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('pointerdown', onDown, true);
			window.removeEventListener('keydown', onKey);
		};
	}, [pinned, anchor]);

	useEffect(() => () => clearTimeout(timer.current), []);

	if (!isValidElement<TriggerProps>(children)) {
		return children;
	}
	const props = children.props;
	return (
		<>
			{cloneElement(children, {
				ref: setRef,
				onPointerEnter: event => {
					props.onPointerEnter?.(event);
					if (event.pointerType === 'mouse') {
						enter();
					}
				},
				onPointerLeave: event => {
					props.onPointerLeave?.(event);
					if (event.pointerType === 'mouse') {
						leave();
					}
				},
				onClick: event => {
					props.onClick?.(event);
					event.stopPropagation();
					setPinned(value => !value);
					setHover(false);
				},
			})}
			<FloatingLayer
				anchor={anchor}
				placement={placement}
				open={open}
				layerRef={layer}
				onPointerEnter={() => clearTimeout(timer.current)}
				onPointerLeave={() => !pinned && leave()}
				className={`glass selectable w-80 max-w-[calc(100vw-16px)] rounded-xl border border-line bg-raised p-3 text-[12.5px] text-fg shadow-xl shadow-black/10 dark:shadow-black/40 ${className}`}
			>
				{open && content()}
			</FloatingLayer>
		</>
	);
}

interface IMenuItem {
	readonly icon?: React.ComponentType<{ size?: number; className?: string }>;
	readonly label: string;
	readonly onSelect: () => void;
	readonly danger?: boolean;
	readonly disabled?: boolean;
}

type MenuItems = readonly (IMenuItem | 'divider')[];

const MENU_CLASS = 'glass max-h-[min(70vh,34rem)] min-w-44 max-w-[min(26rem,calc(100vw-16px))] overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-xl shadow-black/10 dark:shadow-black/40';

/** 열려 있는 동안 밖을 누르거나 Esc 를 누르면 닫는다. Esc 는 메뉴만 닫고, 메뉴를 연 대화상자까지 닫지 않는다. */
function useDismiss(open: boolean, close: () => void, layer: React.RefObject<HTMLDivElement | null>, anchor: HTMLElement | null): void {
	const onClose = useEffectEvent(close);
	useEffect(() => {
		if (!open) {
			return;
		}
		const onDown = (event: PointerEvent) => {
			const target = event.target as Node;
			// 메뉴를 연 단추는 누르면 스스로 닫는다. 오른쪽으로 누르면 그 자리의 메뉴가 따로 열리므로 닫는다.
			if (!layer.current?.contains(target) && (event.button !== 0 || !anchor?.contains(target))) {
				closing = event;
				onClose();
			}
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				onClose();
			}
		};
		window.addEventListener('pointerdown', onDown, true);
		window.addEventListener('keydown', onKey, true);
		return () => {
			window.removeEventListener('pointerdown', onDown, true);
			window.removeEventListener('keydown', onKey, true);
		};
	}, [open, anchor, layer]);
}

/** 메뉴의 항목들. 열리면 첫 항목에 초점을 두어 화살표로 고르고, 닫히면 초점을 있던 곳으로 돌린다. */
function MenuList({ items, onClose }: { items: MenuItems; onClose: () => void }) {
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const before = document.activeElement;
		list.current?.querySelector<HTMLElement>('button:enabled')?.focus({ preventScroll: true });
		return () => {
			// 고른 일이 초점을 옮겼으면(대화상자, 입력 칸) 그대로 둔다.
			if (before instanceof HTMLElement && document.activeElement === document.body) {
				before.focus({ preventScroll: true });
			}
		};
	}, []);
	const onKeyDown = (event: React.KeyboardEvent) => {
		const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
		if (step) {
			event.preventDefault();
			const buttons = [...list.current!.querySelectorAll<HTMLElement>('button:enabled')];
			buttons.at((buttons.indexOf(document.activeElement as HTMLElement) + step) % buttons.length)?.focus();
		} else if (event.key === 'Tab') {
			event.preventDefault();
			onClose();
		}
	};
	return <div ref={list} role="menu" onKeyDown={onKeyDown}>{items.map((item, index) => item === 'divider'
		? <div key={`d${index}`} className="my-1 h-px bg-line" />
		: (
			<button
				key={`${index}:${item.label}`}
				type="button"
				role="menuitem"
				disabled={item.disabled}
				onClick={event => {
					event.stopPropagation();
					onClose();
					item.onSelect();
				}}
				className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition-colors disabled:opacity-40 ${item.danger ? 'text-bad hover:bg-bad-soft' : 'hover:bg-sunken'}`}
			>
				{item.icon && <item.icon size={14} className="shrink-0 opacity-80" />}
				<span className="min-w-0 truncate">{item.label}</span>
			</button>
		))}</div>;
}

/** 누르면 열리는 메뉴. 항목은 열 때 정한다. 열려 있는 동안 상태가 바뀌어도 누르려던 자리의 항목이 달라지지 않는다. */
export function Menu({ items, children, placement = 'bottom' }: { items: MenuItems | (() => MenuItems); children: ReactElement; placement?: Placement }) {
	const [anchor, setRef] = useAnchorRef(children);
	const [shown, setShown] = useState<MenuItems>();
	const layer = useRef<HTMLDivElement | null>(null);
	const close = () => setShown(undefined);
	useDismiss(!!shown, close, layer, anchor);

	if (!isValidElement<TriggerProps>(children)) {
		return children;
	}
	const props = children.props;
	return (
		<>
			{cloneElement(children, {
				ref: setRef,
				onClick: event => {
					props.onClick?.(event);
					event.stopPropagation();
					setShown(shown ? undefined : typeof items === 'function' ? items() : items);
				},
			})}
			<FloatingLayer anchor={anchor} placement={placement} open={!!shown} layerRef={layer} className={MENU_CLASS}>
				{shown && <MenuList items={shown} onClose={close} />}
			</FloatingLayer>
		</>
	);
}

/** 오른쪽 클릭 메뉴. 마우스 자리에 열린다. 겹쳐 두면 안쪽 것만 열린다. 항목은 Menu 처럼 열 때 정한다. */
export function ContextMenu({ items, children }: { items: () => MenuItems; children: ReactElement }) {
	const [point, setPoint] = useState<{ readonly x: number; readonly y: number; readonly items: MenuItems }>();
	const [spot, setSpot] = useState<HTMLElement | null>(null);
	const layer = useRef<HTMLDivElement | null>(null);
	const close = () => setPoint(undefined);
	useDismiss(!!point, close, layer, null);

	if (!isValidElement<TriggerProps>(children)) {
		return children;
	}
	const props = children.props;
	return (
		<>
			{cloneElement(children, {
				onContextMenu: event => {
					props.onContextMenu?.(event);
					event.preventDefault();
					event.stopPropagation();
					setPoint({ x: event.clientX, y: event.clientY, items: items() });
				},
			})}
			{point && createPortal(<span key={`${point.x}:${point.y}`} ref={setSpot} aria-hidden className="pointer-events-none fixed h-0 w-0" style={{ left: point.x, top: point.y }} />, document.body)}
			<FloatingLayer anchor={spot} placement="corner" open={!!point} layerRef={layer} className={MENU_CLASS}>
				{point && <MenuList key={`${point.x}:${point.y}`} items={point.items} onClose={close} />}
			</FloatingLayer>
		</>
	);
}
