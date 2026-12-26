import type { ISessionReport } from '@core/sessionHub';
// 3D 모델(.glb·.fbx·.obj) 보기 창. 원본을 엔진(hub.readModelFile, 상한 GLB 256MB · FBX·OBJ 128MB)으로 읽어 modelViewer.js 의 window.ensembleModelViewer 에 넘긴다.
// 뷰어 코드(three)는 처음 열 때만 불러온다.

import { FolderOpen, PencilLine, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { hub, native } from '../lib/engine';
import { isReadableModelPath } from '../lib/localFiles';
import { toast } from '../lib/store';
import { IconButton } from './ui';

import { moduleOn, useModule } from '../lib/modules';
import { isMediaFeedbackOpen, openModelFeedback } from './MediaFeedback';

interface ModelSource {
	sessionId?: string;
	feedbackReport?: ISessionReport;
	path: string;
	/** 몇 번째로 열었는지. 보는 중에 같은 파일을 다시 놓으면(다시 내보낸 모델) 새로 읽는다. */
	turn: number;
}

let turns = 0;
let current: ModelSource | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

function setModel(source?: ModelSource): void {
	current = source;
	for (const listener of listeners) {
		listener();
	}
}

export function openModelViewer(path: string, sessionId?: string, feedbackReport?: ISessionReport): void {
	if (!isReadableModelPath(path)) {
		toast('PC 드라이브에 있는 3D 파일만 열 수 있습니다', 'error');
		return;
	}
	if (!moduleOn('model-viewer')) {
		toast('3D 모델 보기 기능이 꺼져 있습니다. 설정 › 기능에서 켜세요', 'error');
		return;
	}
	setModel({ path, sessionId, feedbackReport, turn: ++turns });
}

function Viewer({ path, sessionId, feedbackReport }: ModelSource) {
	const [capture, setCapture] = useState<ModelCapture>();
	const canMark = useModule('media-feedback');
	function feedback() {
		if (!capture) return;
		try {
			const { image, detail } = capture();
			openModelFeedback(image, path + detail, () => setModel(), sessionId, feedbackReport);
		} catch {
			toast('현재 3D 화면을 캡처하지 못했습니다', 'error');
		}
	}
	const dialog = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
	const [reason, setReason] = useState('');
	const name = path.split(/[\\/]/).pop() ?? path;

	useEffect(() => {
		dialog.current?.focus();
		const container = stage.current;
		if (!container) {
			return;
		}
		let closed = false;
		let cleanup: (() => void) | undefined;
		const dispose = (fn: (() => void) | undefined) => {
			try {
				fn?.();
			} catch {
				// 정리 중 오류는 닫는 데 지장이 없다.
			}
		};
		void (async () => {
			try {
				const [data] = await Promise.all([hub.readModelFile(path), import('../modelViewer.js')]);
				if (closed) {
					return;
				}
				if (!window.ensembleModelViewer) {
					throw new Error('3D 뷰어를 불러오지 못했습니다');
				}
				let failed = false;
				const result = await window.ensembleModelViewer(container, data, name, message => {
					failed = true;
					if (!closed) {
						setReason(message);
						setState('failed');
					}
				}, take => {
					if (!closed) setCapture(() => take);
				}, texture => hub.readModelTexture(path, texture));
				const fn = typeof result === 'function' ? result : undefined;
				if (closed) {
					dispose(fn);
					return;
				}
				cleanup = fn;
				if (!failed) setState('ready');
			} catch (error) {
				if (!closed) {
					console.error('3D 모델 열기 실패', error);
					setReason(error instanceof Error ? error.message : String(error));
					setState('failed');
				}
			}
		})();
		return () => {
			closed = true;
			dispose(cleanup);
			container.replaceChildren();
		};
	}, [path, name]);

	return (
		<div ref={dialog} role="dialog" aria-modal="true" data-media-viewer="" aria-label="3D 모델 보기" tabIndex={-1}
			className="no-drag fixed inset-x-0 bottom-0 top-[var(--status-bar-height)] z-[80] flex flex-col bg-black/95 text-white outline-none"
			onKeyDown={event => {
				if (isMediaFeedbackOpen()) return;
				if (event.key === 'Escape') {
					event.stopPropagation();
					setModel();
				}
			}}>
			<div className="drag flex h-12 shrink-0 items-center gap-2 pl-4 pr-[154px] [&_button]:text-white/80 [&_button:hover]:bg-white/10">
				<div className="min-w-0 flex-1 truncate text-[13px]" title={path}>{name}</div>
				{canMark && <IconButton icon={PencilLine} label="현재 3D 화면에 피드백" placement="bottom" disabled={!capture || state !== 'ready'} onClick={feedback} />}
				<IconButton icon={FolderOpen} label="폴더에서 보기" placement="bottom" onClick={() => native?.showItemInFolder(path)} />
				<IconButton icon={X} label="닫기 (Esc)" placement="bottom" onClick={() => setModel()} />
			</div>
			<div className="relative min-h-0 flex-1">
				<div ref={stage} className={state === 'failed' ? 'hidden' : 'absolute inset-0 overflow-hidden'} />
				{state === 'loading' && <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-white/70">3D 모델을 불러오는 중…</div>}
				{state === 'failed' && <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-sm">
					<div>3D 모델을 열 수 없습니다. 파일을 확인하거나 위의 폴더에서 보기를 사용하세요.</div>
					{reason && <div className="selectable text-[12px] text-white/60">{reason}</div>}
				</div>}
			</div>
		</div>
	);
}

export function ModelViewerHost() {
	const source = useSyncExternalStore(subscribe, () => current);
	return source ? createPortal(<Viewer key={source.turn} {...source} />, document.body) : null;
}
