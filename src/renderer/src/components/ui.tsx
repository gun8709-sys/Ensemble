// 작은 공용 부품: 그림 단추, 대화상자, 고리·막대 계기, AI 표시.

import { AnimatePresence, motion } from 'motion/react';
import { forwardRef, ReactNode, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Bot, LucideIcon, X } from 'lucide-react';
import type { SessionKind, SessionState } from '@core/sessionHub';
import { cx } from '../lib/format';
import { Tip } from './Floating';

export const EASE = [0, 0, 0.2, 1] as const;

type Tone = 'plain' | 'accent' | 'danger' | 'ok' | 'warn' | 'ghost';

const TONES: Record<Tone, string> = {
	plain: 'text-muted hover:text-fg hover:bg-sunken',
	ghost: 'text-faint hover:text-fg hover:bg-sunken',
	accent: 'bg-accent text-white hover:brightness-110 shadow-sm shadow-accent/30',
	danger: 'text-bad hover:bg-bad-soft',
	ok: 'text-ok hover:bg-ok-soft',
	warn: 'text-warn hover:bg-warn-soft',
};

export interface IIconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
	icon: LucideIcon;
	/** 마우스를 올리거나 길게 누르면 보이는 설명. */
	label: ReactNode;
	tone?: Tone;
	size?: 'xs' | 'sm' | 'md' | 'lg';
	active?: boolean;
	badge?: ReactNode;
	placement?: 'top' | 'bottom' | 'right' | 'left';
}

const SIZES = { xs: 'h-6 w-6', sm: 'h-7 w-7', md: 'h-8 w-8', lg: 'h-10 w-10' };
const ICON_SIZES = { xs: 13, sm: 15, md: 17, lg: 19 };

/** 그림 단추. 글 대신 그림을 쓰고, 설명은 풍선으로 보인다. */
export const IconButton = forwardRef<HTMLButtonElement, IIconButtonProps>(function IconButton({ icon: Icon, label, tone = 'plain', size = 'sm', active, badge, placement, className, ...rest }, ref) {
	return (
		<Tip label={label} placement={placement}>
			<button
				ref={ref}
				type="button"
				{...rest}
				className={cx(
					'relative inline-flex shrink-0 items-center justify-center rounded-lg transition-[background,color,transform,filter] duration-150 ease-soft active:scale-[0.94] disabled:pointer-events-none disabled:opacity-35',
					SIZES[size],
					TONES[tone],
					active && tone === 'plain' && 'bg-sunken text-fg',
					className,
				)}
			>
				<Icon size={ICON_SIZES[size]} strokeWidth={1.8} />
				{badge !== undefined && badge !== null && badge !== 0 && (
					<span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-bad px-1 text-center text-[10px] font-semibold leading-4 text-white">{badge}</span>
				)}
			</button>
		</Tip>
	);
});

/** 가운데 뜨는 대화상자. */
export function Dialog({ open, onClose, title, children, width = 'max-w-lg', icon: Icon }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; width?: string; icon?: LucideIcon }) {
	useEffect(() => {
		if (!open) {
			return;
		}
		const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [open, onClose]);

	return createPortal(
		<AnimatePresence>
			{open && (
				<motion.div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 pt-[9vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: EASE }}>
					<div className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/55" onClick={onClose} />
					<motion.div
						role="dialog"
						className={cx('glass relative w-full overflow-hidden rounded-2xl border border-line bg-raised shadow-2xl shadow-black/20', width)}
						initial={{ opacity: 0, y: 14, scale: 0.98 }}
						animate={{ opacity: 1, y: 0, scale: 1 }}
						exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.12 } }}
						transition={{ duration: 0.24, ease: EASE }}
					>
						<div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] opacity-80" style={{ backgroundImage: 'var(--grad)' }} />
						<div className="flex items-center gap-2 border-b border-line px-4 py-3">
							{Icon && <Icon size={16} className="text-accent" />}
							<div className="flex-1 text-[14px] font-semibold">{title}</div>
							<IconButton icon={X} label="닫기" onClick={onClose} />
						</div>
						<div className="p-4">{children}</div>
					</motion.div>
				</motion.div>
			)}
		</AnimatePresence>,
		document.body,
	);
}

/** 비율에 따른 색. kind=remaining 이면 남은 양이 적을수록 위험하다. */
export function levelColor(percent: number | undefined, kind: 'used' | 'remaining'): string {
	if (percent === undefined) {
		return 'var(--c-faint)';
	}
	const used = kind === 'used' ? percent : 100 - percent;
	if (used >= 90) {
		return 'var(--c-bad)';
	}
	if (used >= 70) {
		return 'var(--c-warn)';
	}
	return kind === 'used' ? 'var(--c-accent)' : 'var(--c-ok)';
}

/** 작은 고리 계기. */
export function Ring({ percent, size = 16, stroke = 2.5, color }: { percent: number | undefined; size?: number; stroke?: number; color?: string }) {
	const radius = (size - stroke) / 2;
	const length = 2 * Math.PI * radius;
	const value = Math.max(0, Math.min(100, percent ?? 0));
	return (
		<svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
			<circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--c-line-strong)" strokeWidth={stroke} />
			{percent !== undefined && (
				<motion.circle
					cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={color ?? levelColor(value, 'used')} strokeWidth={stroke} strokeLinecap="round"
					strokeDasharray={length}
					initial={false}
					animate={{ strokeDashoffset: length * (1 - value / 100) }}
					transition={{ duration: 0.5, ease: EASE }}
				/>
			)}
		</svg>
	);
}

/** 가로 막대 계기. */
export function Bar({ percent, color, className = 'h-1.5' }: { percent: number | undefined; color?: string; className?: string }) {
	const value = Math.max(0, Math.min(100, percent ?? 0));
	return (
		<div className={cx('w-full overflow-hidden rounded-full bg-sunken', className)}>
			<motion.div className="h-full rounded-full" style={{ background: color ? `linear-gradient(90deg, color-mix(in srgb, ${color} 55%, transparent), ${color})` : 'var(--grad)' }} initial={false} animate={{ width: `${value}%` }} transition={{ duration: 0.5, ease: EASE }} />
		</div>
	);
}

/**
 * AI 회사 로고 (24 칸 그림). Claude 는 Anthropic 의 "A\" 글자, Codex 는 OpenAI 의 매듭.
 * 회사를 알아보게 하는 표시로만 쓴다 (모양은 simple-icons 의 anthropic·openai 와 같다).
 */
const KIND_LOGO: Record<string, string> = {
	claude: 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z',
	codex: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z',
};

/** AI 회사 로고 그림. 모르는 종류면 로봇 그림. */
function KindLogo({ kind, size, color }: { kind: string; size: number; color: string }) {
	const path = KIND_LOGO[kind];
	if (!path) {
		const Icon: LucideIcon = Bot;
		return <Icon size={size} strokeWidth={2} style={{ color }} className="shrink-0" />;
	}
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ color }} className="shrink-0">
			<path d={path} />
		</svg>
	);
}

export const KIND_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

/** AI 종류 표시 (Claude 는 주황 Anthropic 로고, Codex 는 초록 OpenAI 로고). */
export function KindGlyph({ kind, size = 14, withLabel }: { kind: SessionKind | string; size?: number; withLabel?: boolean }) {
	const color = kind === 'codex' ? 'var(--c-codex)' : 'var(--c-claude)';
	// 채운 로고는 선 그림보다 커 보여 한 칸 줄인다. 12px 이하는 줄이면 OpenAI 매듭이 뭉쳐 그대로 둔다.
	const glyph = <KindLogo kind={kind} size={size <= 12 ? size : size - 1} color={color} />;
	if (!withLabel) {
		return <Tip label={KIND_LABEL[kind] ?? kind}><span className="inline-flex">{glyph}</span></Tip>;
	}
	return <span className="inline-flex items-center gap-1">{glyph}<span>{KIND_LABEL[kind] ?? kind}</span></span>;
}

export const STATE_LABEL: Record<SessionState, string> = { busy: '일하는 중', awake: '기다리는 중', idle: '쉬는 중', error: '오류' };

/** 세션 상태 점. 일하는 중이면 숨 쉬듯 깜박인다. */
export function StateDot({ state, questions = 0 }: { state: SessionState; questions?: number }) {
	const color = questions > 0 ? 'bg-warn' : state === 'busy' ? 'bg-accent' : state === 'awake' ? 'bg-ok' : state === 'error' ? 'bg-bad' : 'bg-faint';
	return (
		<Tip label={questions > 0 ? `답을 기다림 (${questions})` : STATE_LABEL[state]}>
			<span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
				{(state === 'busy' || questions > 0) && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-50', color)} />}
				<span className={cx('relative inline-flex h-2 w-2 rounded-full', color)} />
			</span>
		</Tip>
	);
}

/** 여러 갈래 중 하나 고르기. */
export function Segmented<T extends string>({ value, options, onChange, size = 'sm' }: { value: T; options: readonly { value: T; label: ReactNode; tip?: string }[]; onChange: (value: T) => void; size?: 'sm' | 'md' }) {
	return (
		<div className="inline-flex rounded-lg bg-sunken p-0.5">
			{options.map(option => {
				const button = (
					<button
						key={option.value}
						type="button"
						onClick={() => onChange(option.value)}
						className={cx('relative rounded-md px-2.5 transition-colors duration-150', size === 'sm' ? 'h-6 text-[12px]' : 'h-8 text-[13px]', value === option.value ? 'text-fg' : 'text-muted hover:text-fg')}
					>
						{value === option.value && <motion.span layoutId={`seg-${options.map(o => o.value).join('-')}`} className="absolute inset-0 rounded-md bg-raised shadow-sm" transition={{ duration: 0.2, ease: EASE }} />}
						<span className="relative inline-flex items-center gap-1">{option.label}</span>
					</button>
				);
				return option.tip ? <Tip key={option.value} label={option.tip}>{button}</Tip> : button;
			})}
		</div>
	);
}

/** 작은 꼬리표. */
export function Chip({ children, tone = 'plain', className }: { children: ReactNode; tone?: 'plain' | 'accent' | 'ok' | 'warn' | 'bad'; className?: string }) {
	const tones = { plain: 'bg-sunken text-muted', accent: 'bg-accent-soft text-accent', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad' };
	return <span className={cx('inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-medium', tones[tone], className)}>{children}</span>;
}

/** 빈 화면 안내. */
export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
	return (
		<div className="flex flex-col items-center justify-center gap-2 py-14 text-center text-muted">
			<div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sunken"><Icon size={22} className="text-faint" /></div>
			<div className="text-[13px] font-medium text-fg">{title}</div>
			{children && <div className="max-w-sm text-[12px]">{children}</div>}
		</div>
	);
}
