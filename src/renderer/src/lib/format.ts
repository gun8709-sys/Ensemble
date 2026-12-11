// 화면에 보일 글로 바꾸는 도구들.

export function formatTokens(value: number | undefined): string {
	if (value === undefined || !Number.isFinite(value)) {
		return '—';
	}
	if (value >= 1_000_000) {
		return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
	}
	if (value >= 1000) {
		return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k`;
	}
	return String(Math.round(value));
}

export function formatNumber(value: number | undefined): string {
	return value === undefined ? '—' : value.toLocaleString('ko-KR');
}

export function formatPercent(value: number | undefined, digits = 0): string {
	if (value === undefined || !Number.isFinite(value)) {
		return '—';
	}
	if (value > 0 && value < 1 && digits === 0) {
		return '<1%';
	}
	return `${value.toFixed(digits)}%`;
}

/** 걸린 시간: 45초, 3분 20초, 2시간 5분. */
export function formatDuration(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
		return '—';
	}
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) {
		return `${seconds}초`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		const rest = seconds % 60;
		return rest ? `${minutes}분 ${rest}초` : `${minutes}분`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 48) {
		const rest = minutes % 60;
		return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
	}
	const days = Math.floor(hours / 24);
	const rest = hours % 24;
	return rest ? `${days}일 ${rest}시간` : `${days}일`;
}

/** 지난 때: 방금, 5분 전, 3시간 전, 2일 전. */
export function formatAgo(at: number | undefined, now = Date.now()): string {
	if (!at) {
		return '—';
	}
	const diff = now - at;
	if (diff < 45_000) {
		return '방금';
	}
	if (diff < 3_600_000) {
		return `${Math.round(diff / 60_000)}분 전`;
	}
	if (diff < 86_400_000) {
		return `${Math.round(diff / 3_600_000)}시간 전`;
	}
	if (diff < 30 * 86_400_000) {
		return `${Math.round(diff / 86_400_000)}일 전`;
	}
	return new Date(at).toLocaleDateString('ko-KR');
}

/** 다가올 때: 2시간 13분 뒤. */
export function formatUntil(at: number | undefined, now = Date.now()): string {
	if (!at) {
		return '—';
	}
	const diff = at - now;
	if (diff <= 0) {
		return '곧';
	}
	return `${formatDuration(Math.max(60_000, Math.round(diff / 60_000) * 60_000))} 뒤`;
}

export function formatClock(at: number | undefined): string {
	if (!at) {
		return '—';
	}
	const date = new Date(at);
	const today = new Date();
	const sameDay = date.toDateString() === today.toDateString();
	const time = date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
	if (sameDay) {
		return time;
	}
	return `${date.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric', weekday: 'short' })} ${time}`;
}

export function basename(path: string): string {
	const parts = path.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? path;
}

/** 작업 폴더 이름. 세션 전용 폴더(…/workspaces/<세션 ID>)는 그렇게 부른다. */
export function folderLabel(cwd: string, sessionId?: string): string {
	const name = basename(cwd);
	if (sessionId && name === sessionId && /[\\/]workspaces[\\/][^\\/]+[\\/]?$/.test(cwd)) {
		return '전용 폴더';
	}
	return name;
}

export function oneLine(text: string | undefined, max = 140): string {
	if (!text) {
		return '';
	}
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function cx(...classes: (string | false | null | undefined)[]): string {
	return classes.filter(Boolean).join(' ');
}
