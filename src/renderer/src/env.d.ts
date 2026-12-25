/// <reference types="vite/client" />

/** 3D 모델 보기 (src/modelViewer.js 가 불러올 때 window 에 건다). 돌려준 함수는 닫을 때 불러 자원을 정리한다. */
type EnsembleModelViewerCleanup = () => void;

type ModelCapture = () => { image: HTMLCanvasElement; detail: string };

interface Window {
	ensembleModelViewer?: (
		container: HTMLElement,
		data: ArrayBuffer,
		filename: string,
		onError?: (message: string) => void,
		onReady?: (capture: ModelCapture) => void,
		readTexture?: (name: string) => Promise<ArrayBuffer | undefined>,
	) => EnsembleModelViewerCleanup | void | Promise<EnsembleModelViewerCleanup | void>;
}

declare module '*/modelViewer.js';
