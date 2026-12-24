// 질문 카드의 그림과 영상. 선택지·질문·앞말의 그림을 잘리지 않게 모두 보이고, 누르면 카드의 모든 그림을 넘겨 보는 창을 연다.
// 영상은 그 자리에서 재생한다. 읽지 못하는 것은 빈칸 대신 이름과 함께 알린다.

import { ImageOff, Maximize2, VideoOff } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import type { IQuestionEntry, IQuestionImage } from '@core/sessionHub';
import { optionImages, questionItems } from '@core/sessionQuestion';
import { cx } from '../lib/format';
import { isVideoPath, localImageUrl, localVideoUrl, openLocalFile } from '../lib/localFiles';
import { openImageViewer } from './ImageViewer';
import { IconButton } from './ui';
import { openVideoViewer } from './VideoViewer';

interface IPicture {
	readonly id: string;
	/** 그릴 주소. 읽으면 안 되거나 찾을 수 없는 경로면 없다. */
	readonly url: string | undefined;
	readonly path: string | undefined;
	readonly video: boolean;
	/** 그림 자체의 이름. 없으면 파일 이름. */
	readonly name: string;
	/** 보기 창에 보일 이름. 선택지의 그림이면 그 선택지도 함께. */
	readonly title: string;
}

/** 선택지의 그림이 놓이는 자리의 이름. */
export function optionPlace(itemId: string, value: string): string {
	return `${itemId}/${value}`;
}

/** 앞말에 있던 그림의 자리. */
export const CONTEXT_PLACE = '';

function toPicture(id: string, image: IQuestionImage, owner?: string): IPicture {
	const web = /^https?:\/\//i.test(image.src);
	const video = !web && isVideoPath(image.src);
	const name = image.name || decodeURIComponentSafe(image.src.split(/[\\/]/).pop() ?? image.src);
	return {
		// 웹 주소와 드라이브 경로만 그린다 (네트워크 경로는 SMB 로 읽혀 로그인 정보가 샌다).
		id, url: web ? image.src : video ? localVideoUrl(image.src) : localImageUrl(image.src), path: web ? undefined : image.src, video, name,
		title: owner && owner !== name ? `${owner} · ${name}` : name,
	};
}

function decodeURIComponentSafe(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

export interface IQuestionPictures {
	readonly at: (place: string) => readonly IPicture[];
	readonly open: (picture: IPicture) => void;
	readonly broken: ReadonlySet<string>;
	readonly onBroken: (picture: IPicture) => void;
}

/** 카드의 그림을 자리(선택지·질문·앞말)마다 나누고, 한 줄로 이어 넘겨 볼 수 있게 한다. */
export function useQuestionPictures(entry: IQuestionEntry, sessionId: string): IQuestionPictures {
	const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
	const places = useMemo(() => {
		const map = new Map<string, IPicture[]>();
		const add = (place: string, images: readonly IQuestionImage[] | undefined, owner?: string) => {
			if (images?.length) {
				map.set(place, images.map((image, index) => toPicture(`${place}#${index}`, image, owner)));
			}
		};
		for (const item of questionItems(entry)) {
			add(item.id, item.images);
			for (const option of item.options) {
				add(optionPlace(item.id, option.value), optionImages(option), option.label);
			}
		}
		add(CONTEXT_PLACE, entry.images);
		return map;
	}, [entry]);
	const onBroken = useCallback((picture: IPicture) => setBroken(current => new Set(current).add(picture.id)), []);
	return {
		broken, onBroken,
		at: place => places.get(place) ?? [],
		open: picture => {
			if (picture.video) {
				openVideoViewer(picture.path!, sessionId);
				return;
			}
			const all = [...places.values()].flat().flatMap(item => item.url && !item.video && !broken.has(item.id) ? [{ id: item.id, src: item.url, name: item.title, path: item.path }] : []);
			openImageViewer(all, all.findIndex(item => item.id === picture.id), sessionId);
		},
	};
}

/** 읽지 못한 그림·영상의 자리. 영상은 이 앱이 재생하지 못하는 형식일 수 있어 기본 앱으로 열 수 있게 한다. */
function Lost({ picture }: { picture: IPicture }) {
	const Icon = picture.video ? VideoOff : ImageOff;
	const body = <>
		<Icon size={18} className="shrink-0" />
		<span>{picture.video ? '여기서 재생할 수 없는 영상 · 눌러서 기본 앱으로 열기' : '그림을 찾지 못함'}</span>
		<span className="line-clamp-2 max-w-full text-[11px] text-faint [overflow-wrap:anywhere]">{picture.name}</span>
	</>;
	const look = 'flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong bg-sunken px-2 text-center text-[11.5px] text-muted';
	return picture.video
		? <button type="button" title={picture.path} onClick={() => openLocalFile(picture.path!)} className={cx(look, 'hover:text-fg')}>{body}</button>
		: <div title={picture.path ?? picture.name} className={look}>{body}</div>;
}

/** 한 자리의 그림과 영상을 모두 깐다. captions: 그림마다 이름을 보인다. */
export function Pictures({ pictures, place, captions }: { pictures: IQuestionPictures; place: string; captions?: boolean }) {
	const list = pictures.at(place);
	if (!list.length) {
		return null;
	}
	return (
		<div className="flex flex-wrap gap-1.5">
			{list.map(picture => (
				<figure key={picture.id} className="min-w-0 max-w-80 flex-[1_1_8rem]">
					{!picture.url || pictures.broken.has(picture.id) ? <Lost picture={picture} /> : picture.video ? (
						<div className="relative overflow-hidden rounded-lg border border-line bg-black">
							<video controls muted loop playsInline preload="metadata" src={picture.url} aria-label={picture.title} onError={() => pictures.onBroken(picture)} className="aspect-[4/3] w-full object-contain" />
							<span className="absolute right-1 top-1 rounded-md bg-black/55 [&_button]:text-white"><IconButton icon={Maximize2} size="sm" label={`${picture.title} 크게 보기`} onClick={() => pictures.open(picture)} /></span>
						</div>
					) : (
						<button type="button" onClick={() => pictures.open(picture)} title={`${picture.title} · 눌러서 크게 보기`} aria-label={`${picture.title} 크게 보기`}
							className="block w-full cursor-zoom-in overflow-hidden rounded-lg border border-line bg-sunken transition-colors hover:border-accent">
							<img src={picture.url} alt={picture.title} onError={() => pictures.onBroken(picture)} className="aspect-[4/3] w-full object-contain" />
						</button>
					)}
					{captions && picture.url && !pictures.broken.has(picture.id) && <figcaption className="mt-0.5 truncate text-center text-[11px] text-muted" title={picture.name}>{picture.name}</figcaption>}
				</figure>
			))}
		</div>
	);
}
