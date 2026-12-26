import { useState, useSyncExternalStore } from 'react';
import { hub } from '../lib/engine';
import { useSessions } from '../lib/hooks';
import { SessionKind } from '@core/sessionHub';
import { navigate, openChat } from '../lib/nav';
import { dropAttachments } from '../lib/attachments';
import { pickedFiles, withPicks } from '../lib/openPicks';
import { closeImageViewer } from './ImageViewer';
import { setVideo } from './VideoViewer';
import { toast, useStore } from '../lib/store';
import { readImage } from './Attachments';
import { FeedbackEditor } from './FeedbackEditor';

interface Frame {
	source: HTMLCanvasElement;
	name: string;
	sessionId?: string;
	time?: number;
	gifFrame?: string;
	reportText?: string;
	model?: { close: () => void };
}
let frame: Frame | undefined;
const listeners = new Set<() => void>();
function update(next?: Frame) {
	frame = next;
	for (const listener of listeners) listener();
}
export function isMediaFeedbackOpen() {
	return !!frame;
}
export function openMediaFeedback(source: HTMLCanvasElement, name: string, sessionId?: string, time?: number, reportText?: string, gifFrame?: string) {
	if (!frame) update({ source, name, sessionId, time, reportText, gifFrame });
}

export function openModelFeedback(source: HTMLCanvasElement, name: string, close: () => void, sessionId?: string, reportText?: string) {
	if (!frame) update({ source, name, sessionId, reportText, model: { close } });
}

type Draft = { message: string; file: Awaited<ReturnType<typeof readImage>> };
const drafts = new Map<string, Draft>();
export function clearMediaDraft(key: string) {
	drafts.delete(key);
	for (const listener of listeners) listener();
}
export function useMediaDraft(key: string) {
	return useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => drafts.get(key));
}

function Editor({ item }: { item: Frame }) {
	const sessions = useSessions();
	const source = sessions.find(s => s.id === item.sessionId);
	const kind = useStore(state => state.snapshot?.sessionDefaults?.kind) ?? SessionKind.Claude;
	const [target, select] = useState(item.reportText !== undefined ? 'new' : source?.id ?? 'new');
	const fresh = target === 'new';
	const [createdId, setCreatedId] = useState<string>();
	const session = sessions.find(s => s.id === target);
	const reviewing = useStore(state => state.tasks.some(task => task.issueKey === session?.issueKey && task.status === 'review'));
	return <FeedbackEditor source={item.source} onCancel={() => update()} recipient={<>
		<select aria-label="피드백 받을 세션" className="no-drag"
			value={fresh || target === createdId ? target : session?.id ?? ''} onChange={event => select(event.target.value)}>
			{createdId && target === createdId && !session && <option value={createdId}>방금 만든 세션</option>}
			<option value="">받을 세션 선택</option>
			<option value="new">새 세션으로 피드백 · {kind === SessionKind.Claude ? 'Claude' : 'Codex'}</option>
			{sessions.map(s => <option key={s.id} value={s.id}>{s.name} · {s.issueKey ?? s.id.slice(0, 6)}</option>)}
		</select>
		{reviewing && <small>{session?.id === item.sessionId ? '검토 피드백 바로 전송' : '일감 상세에서 전송 확인'}</small>}</>
	} onSend={async (file, text) => {
		const media = item.model ? '3D' : item.gifFrame ? 'GIF ' + item.gifFrame + '프레임' : item.time === undefined ? '이미지' : '영상 ' + item.time.toFixed(3) + '초 장면';
		const message = '[' + media + ' 피드백] ' + item.name + '\n' + text.trim();
		const attachment = await readImage(file);
		if (fresh || target === createdId) {
			const id = fresh ? (await hub.createSession({ kind, cwd: source?.cwd })).id : target;
			// 전송이 실패해도 편집 내용을 유지하고 같은 세션으로 다시 보낸다.
			setCreatedId(id);
			select(id);
			const context = item.reportText ? '[완료 보고서]\n' + item.reportText + '\n\n' : '';
			await hub.sendMessage(id, context + message, [attachment]);
			update();
			closeImageViewer();
			setVideo();
			item.model?.close();
			openChat(id);
			return;
		}
		if (!session) throw new Error('피드백을 받을 세션을 선택하세요.');
		const review = session.issueKey && (reviewing || (await hub.getTasks()).some(task => task.issueKey === session.issueKey && task.status === 'review'));
		if (review && session.issueKey && session.id !== item.sessionId) {
			const key = session.issueKey + ':' + session.id;
			if (drafts.has(key)) throw new Error('일감 상세에 보내지 않은 화면 피드백이 있습니다.');
			drafts.set(key, { file: attachment, message });
			update();
			closeImageViewer();
			setVideo();
			item.model?.close();
			navigate({ name: 'tasks', issueKey: session.issueKey });
			toast('일감 상세에서 첨부와 지시를 확인하고 보내세요.', 'info');
			return;
		}
		const files = pickedFiles(session.id, message);
		if (review && session.issueKey) {
			await hub.sendBetweenSessions(undefined, session.id, withPicks(session.id, message), session.issueKey, [attachment, ...files]);
		} else {
			await hub.sendMessage(session.id, withPicks(session.id, message), [attachment, ...files]);
		}
		dropAttachments(files);
		update();
		toast(session.name + '에 피드백을 보냈습니다', 'ok');
	}} />;
}

export function MediaFeedbackHost() {
	const item = useSyncExternalStore(listener => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => frame);
	return item ? <Editor item={item} /> : null;
}
