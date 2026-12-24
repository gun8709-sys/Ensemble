// 에이전트 글을 마크다운으로 보인다. 링크는 기본 브라우저로, 로컬 파일은 PC 에서 연다.
// 로컬 파일 경로는 공백이 있어도(꺾쇠 없이 써도), %20 으로 적어도, file: 주소여도 이미지·링크가 된다 (@core/markdownPaths).
// 에이전트 글은 믿지 않는다: 그림은 웹 주소(https)와 드라이브 경로만 그리고(UNC·file://서버 는 SMB 로 읽혀 로그인 정보가 샌다),
// 로컬 링크는 문서·그림 등만 열고 실행 파일은 폴더에서 보여 준다 (lib/localFiles).

import { Film } from 'lucide-react';
import { memo, useMemo } from 'react';
import ReactMarkdown, { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { normalizeLocalLinks, toLocalPath } from '@core/markdownPaths';
import { native } from '../lib/engine';
import { localImageUrl, openLocalFile } from '../lib/localFiles';
import { isModelPath, isVideoPath } from '../lib/localFiles';
import { openVideoViewer } from './VideoViewer';
import { openModelViewer } from './ModelViewer';
import { ZoomableImage, openImageViewer } from './ImageViewer';

/** 남길 주소: 로컬 파일 경로, 웹 주소, 메일, 글 안 앵커. 나머지(상대 경로, //서버 같은 프로토콜 상대 주소, 모르는 형식)는 지운다. */
function urlTransform(url: string): string {
	if (toLocalPath(url)) {
		return url;
	}
	return /^(?:https?:\/\/|mailto:|#)/i.test(url) ? url : '';
}

const mediaComponents = (sessionId?: string, reportText?: string): Components => ({
	a: ({ href, children }) => (
		<a
			href={href}
			onClick={event => {
				event.preventDefault();
				if (!href) {
					return;
				}
				const path = toLocalPath(href);
				if (path) {
					const src = localImageUrl(path);
					if (isVideoPath(path)) openVideoViewer(path, sessionId, reportText);
					else if (isModelPath(path)) openModelViewer(path, sessionId, reportText);
					else if (src && /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path)) openImageViewer([{ src, path }], 0, sessionId, reportText);
					else openLocalFile(path);
				} else if (/^https?:/i.test(href)) {
					void native?.openExternal(href);
				}
			}}
		>
			{children}
		</a>
	),
	img: ({ src, alt }) => {
		const value = typeof src === 'string' ? src : '';
		const video = toLocalPath(value);
		if (video && isVideoPath(video)) {
			// 영상을 그림 문법으로 붙인 글(질문의 선택지·결과 화면). <img> 로는 깨진 그림이 되므로 눌러서 보기 창을 여는 단추로 보인다.
			return (
				<button type="button" title={video} onClick={() => openVideoViewer(video, sessionId, reportText)} className="inline-flex max-w-full items-center gap-1 rounded-lg border border-line bg-sunken px-2 py-0.5 align-middle text-[12px] text-accent hover:border-accent">
					<Film size={13} className="shrink-0" /><span className="truncate">{alt || video.split(/[\\/]/).pop()}</span>
				</button>
			);
		}
		const source = toLocalPath(value) !== undefined ? localImageUrl(toLocalPath(value)) : /^https?:\/\//i.test(value) ? value : undefined;
		if (!source) {
			// 그리지 않는 그림(네트워크 경로 등)은 설명만 보인다. src 를 넘기면 브라우저가 그 주소를 읽으러 간다.
			return <span className="text-faint">[이미지{alt ? `: ${alt}` : ''}]</span>;
		}
		// 누르면 그림 보기 창에서 크게(휠 확대·끌기). 로컬 그림이면 기본 앱으로 열기·폴더 보기도 된다.
		return <ZoomableImage reportText={reportText} sessionId={sessionId} image={{ src: source, name: alt || undefined, path: toLocalPath(value) }} alt={alt ?? ''} />;
	},
});

/** 마크다운 본문. 같은 글이면 다시 그리지 않는다. */
export const Markdown = memo(function Markdown({ text, sessionId, reportText, className = '' }: { text: string; sessionId?: string; reportText?: string; className?: string }) {
	const components = useMemo(() => mediaComponents(sessionId, reportText), [sessionId, reportText]);
	const source = useMemo(() => normalizeLocalLinks(text), [text]);
	return (
		<div className={`prose-chat selectable ${className}`}>
			<ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>{source}</ReactMarkdown>
		</div>
	);
});
