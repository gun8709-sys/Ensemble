import { Send, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PEN_CSS, penStep, PenTools, usePen } from './Pen';

export function FeedbackEditor({ source, recipient, onCancel, onSend }: {
	source: HTMLCanvasElement;
	recipient: ReactNode;
	onCancel: () => void;
	onSend: (file: File, text: string) => Promise<void>;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [text, setText] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [original] = useState(() => {
		const copy = document.createElement('canvas');
		copy.width = source.width;
		copy.height = source.height;
		copy.getContext('2d')!.drawImage(source, 0, 0);
		return copy;
	});

	const pen = usePen(original, busy);

	useLayoutEffect(() => {
		const modal = dialog.current!;
		modal.showModal();
		return () => modal.close();
	}, []);

	async function send() {
		if (busy || pen.isActive()) return;
		setBusy(true);
		setError('');
		try {
			const blob = await new Promise<Blob>((resolve, reject) => {
				pen.canvas.current!.toBlob(value => value ? resolve(value) : reject(new Error('이미지 저장 실패')), 'image/png');
			});
			await onSend(new File([blob], `feedback-${Date.now()}.png`, { type: blob.type }), text.trim());
		} catch (err) {
			setError(err instanceof Error && err.message ? err.message : '전송 실패. 다시 시도해 주세요.');
		} finally {
			setBusy(false);
		}
	}

	return createPortal(
		<dialog ref={dialog} role="dialog" aria-label="화면 피드백" aria-busy={busy}
			style={{ ...{ WebkitAppRegion: 'no-drag' }, position: 'fixed', inset: 0, zIndex: 2147483647, margin: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', boxSizing: 'border-box', border: 0, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: '#101218', color: '#f5f6fa' }}
			onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
			onCancel={e => e.preventDefault()} onKeyUp={e => e.stopPropagation()}
			onKeyDown={e => {
				e.stopPropagation();
				if (e.nativeEvent.isComposing || busy || pen.isActive()) return;
				if (e.key === 'Escape') {
					e.preventDefault();
					onCancel();
				} else if (e.ctrlKey || e.metaKey) {
					if (e.key === 'Enter') {
						e.preventDefault();
						if (!e.repeat) void send();
					} else if (!(e.target instanceof HTMLTextAreaElement) && penStep(e)) {
						e.preventDefault();
						pen.step(penStep(e));
					}
				}
			}}>
			<style>{PEN_CSS + `
				.feedback-compose { width:100%; max-width:1200px; margin-inline:auto; display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:8px 12px; padding:12px; border:1px solid #383f50; border-radius:14px; background:#191d26; color-scheme:dark }
				.feedback-compose fieldset { grid-column:1/-1; display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px }
				.feedback-compose select { width:min(100%, 360px); min-width:0; text-overflow:ellipsis; padding:7px 10px; border-radius:8px; border:1px solid #647087; background:#282f3e; color:#f5f7ff; font-size:14px }
				.feedback-compose small { color:#bcd6ff; font-size:13px }
				.feedback-compose textarea::placeholder { color:#c2cada; opacity:1 }
				.feedback-compose :focus-visible { outline:2px solid #91baff; outline-offset:2px }
				.feedback-compose button { width:42px; height:42px }
			`}</style>
			<div className="feedback-tools">
				<PenTools pen={pen} />
				<button title="편집 취소 (Esc)" aria-label="편집 취소" disabled={pen.locked} onClick={onCancel}><X size={18} /></button>
			</div>
			<div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
				<canvas {...pen.props} aria-label="화면에 그리기"
					style={{ maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', minWidth: 0, touchAction: 'none', cursor: busy ? 'wait' : 'crosshair' }} />
			</div>
			{error && <div role="alert" style={{ color: '#ff9595', maxHeight: '15vh', overflow: 'auto', overflowWrap: 'anywhere' }}>{error}</div>}
			<div className="feedback-tools feedback-compose">
				<fieldset disabled={busy} style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>{recipient}</fieldset>
				<textarea aria-label="수정 지시" placeholder="수정할 내용을 입력하세요 (Ctrl+Enter로 전송)" rows={2} readOnly={busy} value={text} onChange={e => setText(e.target.value)}
					style={{ width: '100%', minWidth: 0, padding: 10, resize: 'none', borderRadius: 8, background: '#20242d', color: 'white', border: '1px solid #485062', fontFamily: 'inherit', fontSize: 15, lineHeight: 1.5 }} />
				<button title="전송 (Ctrl+Enter)" aria-label="전송" disabled={pen.locked} style={{ background: '#326be4' }} onClick={() => void send()}><Send size={18} /></button>
			</div>
		</dialog>, document.body
	);
}
