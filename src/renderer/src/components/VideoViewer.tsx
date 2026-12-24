import { ExternalLink, FolderOpen, PencilLine, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { native } from '../lib/engine';
import { localVideoUrl, openLocalFile } from '../lib/localFiles';
import { toast } from '../lib/store';
import { useModule } from '../lib/modules';
import { isMediaFeedbackOpen, openMediaFeedback } from './MediaFeedback';
import { IconButton } from './ui';

interface VideoSource {
	path: string;
	src: string;
	sessionId?: string;
	reportText?: string;
}

let current: VideoSource | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

export function setVideo(source?: VideoSource): void {
	current = source;
	for (const listener of listeners) {
		listener();
	}
}

export function openVideoViewer(path: string, sessionId?: string, reportText?: string): void {
	const src = localVideoUrl(path);
	if (!src) {
		toast('PC 드라이브에 있는 영상만 열 수 있습니다', 'error');
		return;
	}
	// 보고 카드에서 재생하던 영상을 멈춘다. 그대로 두면 보기 창과 소리가 겹친다.
	document.querySelectorAll('video').forEach(video => video.pause());
	setVideo({ src, path, sessionId, reportText });
}

function Viewer({ src, path, sessionId, reportText }: VideoSource) {
	const player = useRef<HTMLVideoElement>(null);
	const [ready, setReady] = useState(false);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		const video = player.current;
		// 닫으면 연 단추로 초점을 돌려준다. 그대로 두면 창과 함께 사라져 Tab 이 앱 맨 앞에서 다시 시작한다.
		const opener = document.activeElement;
		video?.focus();
		return () => {
			video?.pause();
			if (opener instanceof HTMLElement && opener.isConnected) {
				opener.focus({ preventScroll: true });
			}
		};
	}, []);

	function capture() {
		const video = player.current;
		if (!video) {
			return;
		}
		video.pause();
		if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
			toast('프레임을 불러온 뒤 다시 시도하세요', 'info');
			return;
		}
		try {
			const canvas = document.createElement('canvas');
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			const context = canvas.getContext('2d');
			if (!context) {
				throw new Error('캔버스 초기화 실패');
			}
			context.drawImage(video, 0, 0);
			// 다른 출처의 영상으로 캔버스 읽기가 막히면 편집 전에 알린다.
			context.getImageData(0, 0, 1, 1);
			openMediaFeedback(canvas, path, sessionId, video.currentTime, reportText);
		} catch {
			toast('현재 영상 프레임을 캡처하지 못했습니다', 'error');
		}
	}

	return (
		<div role="dialog" aria-modal="true" data-media-viewer="" aria-label="영상 보기"
			className="no-drag fixed inset-x-0 bottom-0 top-[var(--status-bar-height)] z-[80] flex flex-col bg-black/95 text-white"
			onKeyDown={event => {
				if (isMediaFeedbackOpen()) {
					event.preventDefault();
					return;
				}
				if (event.key === 'Escape' && !document.fullscreenElement) {
					event.stopPropagation();
					setVideo();
				}
			}}>
			<div className="drag flex h-12 shrink-0 items-center gap-2 pl-4 pr-[154px] [&_button]:text-white/80 [&_button:hover]:bg-white/10">
				<div className="min-w-0 flex-1 truncate text-[13px]" title={path}>{path.split(/[\\/]/).pop()}</div>
				{useModule('media-feedback') && <IconButton icon={PencilLine} label="현재 프레임에 피드백" placement="bottom" disabled={!ready || failed} onClick={capture} />}
				<IconButton icon={ExternalLink} label="기본 앱으로 열기" placement="bottom" onClick={() => { player.current?.pause(); openLocalFile(path); }} />
				<IconButton icon={FolderOpen} label="폴더에서 보기" placement="bottom" onClick={() => native?.showItemInFolder(path)} />
				<IconButton icon={X} label="닫기 (Esc)" placement="bottom" onClick={() => setVideo()} />
			</div>
			{failed && <div role="alert" className="m-auto text-sm">영상을 재생할 수 없습니다. 파일을 확인하거나 위의 기본 앱으로 열기를 사용하세요.</div>}
			<video ref={player} controls autoPlay playsInline tabIndex={0} crossOrigin="anonymous" src={src}
				className={failed ? 'hidden' : 'min-h-0 w-full flex-1 object-contain outline-none'}
				onLoadedData={() => setReady(true)} onSeeking={() => setReady(false)} onSeeked={() => setReady(true)}
				onError={() => setFailed(true)} />
		</div>
	);
}

export function VideoViewerHost() {
	const source = useSyncExternalStore(subscribe, () => current);
	return source ? createPortal(<Viewer key={source.src} {...source} />, document.body) : null;
}
