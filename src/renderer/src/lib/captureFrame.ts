/** 영상의 지금 장면을 캔버스에 옮긴다. 장면을 아직 받지 못했으면 undefined, 읽을 수 없는 영상이면 실패한다. */
export function captureFrame(video: HTMLVideoElement): HTMLCanvasElement | undefined {
	if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
		return undefined;
	}
	return copyToCanvas(video, video.videoWidth, video.videoHeight);
}

/** 그림을 캔버스에 옮긴다. 다른 출처의 그림으로 캔버스 읽기가 막히면 편집 전에 실패한다. */
export function copyToCanvas(source: CanvasImageSource, width: number, height: number, background?: string): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) {
		throw new Error('캔버스 초기화 실패');
	}
	if (background) {
		context.fillStyle = background;
		context.fillRect(0, 0, width, height);
	}
	context.drawImage(source, 0, 0, width, height);
	context.getImageData(0, 0, 1, 1);
	return canvas;
}
