// 화면이 PC 파일을 보이거나 여는 길. 에이전트 글에 든 경로는 믿지 않는다.
// - 저절로 읽는 것(그림 미리 보기)은 드라이브 경로만: UNC(\\서버)·file://서버 를 읽으면 SMB 연결로 로그인 정보(NTLM)가 새어 나간다.
// - 눌러서 여는 것은 문서·그림·소리·영상만 기본 앱으로 열고, 실행 파일·스크립트·바로 가기 등은 폴더에서 보여 준다.

import { isAutoReadablePath, isOpenableFile } from '@core/markdownPaths';
import { native } from './engine';
import { toast } from './store';

/** 그림으로 보여도 되는 로컬 파일이면 화면 주소, 아니면 undefined. */
export function localImageUrl(path: string | undefined): string | undefined {
	return native && isAutoReadablePath(path) ? native.fileUrl(path) : undefined;
}

/** 로컬 파일을 연다. 허용한 종류만 기본 앱으로 열고, 그 밖은 폴더에서 보여 준다. */
export function openLocalFile(path: string): void {
	if (!native) {
		return;
	}
	if (!isAutoReadablePath(path)) {
		toast('네트워크 경로(UNC)나 드라이브 경로가 아닌 파일은 열지 않습니다', 'error');
		return;
	}
	// 확장자 없는 경로(폴더 링크 등)는 실행 파일이 아니므로 연다 (main 이 다시 stat 해서 폴더·허용 종류만 연다)
	const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	if (isOpenableFile(path) || !name.includes('.')) {
		void native.openPath(path).then(error => {
			if (error) {
				// 운영체제가 준 영어 글(«Failed to open path» 등)은 그대로 보이지 않는다.
				toast(/[가-힣]/.test(error) ? error : '파일을 열지 못했습니다. 옮겨졌거나 지워졌거나, 여는 앱이 없을 수 있습니다', 'error');
			}
		});
	} else {
		native.showItemInFolder(path);
		toast('실행할 수 있는 파일은 바로 열지 않고 폴더에서 보여 줍니다', 'info');
	}
}

/** 영상 보기 창에서 다루는 로컬 경로. 실제 코덱을 지원하지 않으면 기본 앱으로 열 수 있다. */
export function isVideoPath(path: string): boolean {
	return /\.(mp4|webm|mov|m4v|mkv|avi|wmv)$/i.test(path);
}

/** 3D 보기 창에서 다루는 로컬 경로 (보고 파일의 종류는 file 그대로이고 확장자로 가린다). */
export function isModelPath(path: string): boolean {
	return /\.(glb|fbx|obj)$/i.test(path);
}

/** 3D 보기 창이 원본을 읽어도 되는 경로인지. 드라이브 경로만 되고, 드라이브 문자 뒤의 ':'(대체 데이터 스트림)은 막는다. */
export function isReadableModelPath(path: string): boolean {
	return !!native && isAutoReadablePath(path) && isModelPath(path) && !path.slice(2).includes(':');
}

export function localVideoUrl(path: string): string | undefined {
	return native && isAutoReadablePath(path) && isVideoPath(path) && !path.slice(2).includes(':') ? native.fileUrl(path) : undefined;
}
