import { Pause, Play, StepBack, StepForward } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '@ui/components/ui';

/** 풀어 둔 장면이 이만큼(화소) 쌓이면 디코더를 새로 연다. 네 바이트씩 약 256MB. */
const KEPT_PIXELS = 64 * 1024 * 1024;

interface Player {
	count: number;
	index: number;
	playing: boolean;
	seek: (index: number) => void;
	toggle: () => void;
	pause: () => void;
}

export function useGifPlayer(src?: string) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const [player, setPlayer] = useState<Player>();
	const [error, setError] = useState(false);
	const [loading, setLoading] = useState(false);
	useLayoutEffect(() => {
		setPlayer(undefined);
		setError(false);
		setLoading(!!src);
		if (!src) return;
		const controller = new AbortController();
		const { signal } = controller;
		let decoder: ImageDecoder | undefined;
		let timer: number | undefined;
		let revision = 0;
		function fail() {
			if (signal.aborted) return;
			setPlayer(undefined);
			setLoading(false);
			setError(true);
			decoder?.close();
		}
		async function start() {
			const response = await fetch(src!, { signal, credentials: 'omit' });
			if (!response.ok) throw new Error();
			const data = await response.arrayBuffer();
			if (signal.aborted) return;
			const open = () => new ImageDecoder({ data, type: 'image/gif' });
			decoder = open();
			await decoder.tracks.ready;
			if (signal.aborted) return;
			const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
			if (!count) throw new Error();
			if (count === 1) {
				decoder.close();
				setLoading(false);
				return;
			}
			const surface = canvas.current!;
			const ctx = surface.getContext('2d')!;
			let playing = true;
			let index = 0;
			let wanted = 0;
			let busy = false;
			let decoded = -1;
			let kept = 0;
			// 디코더는 0번부터 차례대로 풀 때만 앞 장면을 버린다. 한 번이라도 뒤로 가거나 건너뛰면 그 뒤로 푼 장면을 모두 쌓아 둔다
			// (1920×1080 200장이면 1.7GB). 많이 쌓였거나 처음으로 돌아왔으면 새로 연다.
			async function decode(next: number) {
				if (kept || (next !== decoded && next !== (decoded + 1) % count)) kept++;
				if (kept && (next === 0 || kept * surface.width * surface.height > KEPT_PIXELS)) {
					decoder!.close();
					decoder = open();
					await decoder.tracks.ready;
					kept = next ? 1 : 0;
				}
				decoded = next;
				return decoder!.decode({ frameIndex: next });
			}
			function update() {
				setPlayer({ count, index, playing, seek, toggle, pause });
			}
			function pause() {
				playing = false;
				clearTimeout(timer);
				revision++;
				wanted = index;
				delete surface.dataset.seeking;
				update();
			}
			function toggle() {
				if (playing) return pause();
				playing = true;
				update();
				request((index + 1) % count);
			}
			function seek(next: number) {
				pause();
				surface.dataset.seeking = "true";
				request(next);
			}
			// 드래그 중에는 최신 요청만 남기고, 이미 그린 프레임과 번호를 함께 교체한다.
			function request(next: number) {
				wanted = next;
				revision++;
				if (!busy) void draw().catch(fail);
			}
			async function draw() {
				busy = true;
				while (!signal.aborted) {
					const token = revision;
					const next = wanted;
					const { image } = await decode(next);
					try {
						if (signal.aborted) return;
						if (token !== revision) continue;
						if (surface.width !== image.displayWidth) surface.width = image.displayWidth;
						if (surface.height !== image.displayHeight) surface.height = image.displayHeight;
						ctx.clearRect(0, 0, surface.width, surface.height);
						ctx.drawImage(image, 0, 0);
						index = next;
						delete surface.dataset.seeking;
						surface.dataset.frame = String(index + 1);
						update();
						setLoading(false);
						// 브라우저의 <img> 처럼 10ms 이하는 100ms 로 튼다.
						if (playing) timer = window.setTimeout(() => request((index + 1) % count), image.duration! > 10000 ? image.duration! / 1000 : 100);
						break;
					} finally {
						image.close();
					}
				}
				busy = false;
			}
			request(0);
		}
		void start().catch(fail);
		return () => {
			controller.abort();
			clearTimeout(timer);
			decoder?.close();
		};
	}, [src]);
	return { canvas, player, loading, error };
}

export function GifControls({ player }: { player: Player }) {
	const { playing, index, count, seek, toggle } = player;
	return <div className="no-drag mx-auto flex w-full max-w-2xl shrink-0 items-center gap-2 px-4 py-1 [&_button]:text-white/90 [&_button:hover]:bg-white/10">
		<IconButton icon={playing ? Pause : Play} label={playing ? '일시정지' : '재생'} onClick={toggle} />
		<IconButton icon={StepBack} label="이전 프레임" onClick={() => seek((index + count - 1) % count)} />
		<IconButton icon={StepForward} label="다음 프레임" onClick={() => seek((index + 1) % count)} />
		<input type="range" className="min-w-0 flex-1 accent-sky-400" aria-label="GIF 프레임" min={1} max={count}
			value={index + 1} onChange={event => seek(event.currentTarget.valueAsNumber - 1)} />
		<span className="text-xs tabular-nums">{index + 1} / {count} 프레임</span>
	</div>;
}
