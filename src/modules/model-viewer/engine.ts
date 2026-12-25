// 3D 모델 파일을 화면에 넘긴다.

import * as fs from 'fs';
import { basename, dirname, extname, join } from 'path';
import { isAutoReadablePath } from '../../core/sessionHub/common/markdownPaths.js';
import { looksSecret } from '../../core/sessionHub/common/reportFiles.js';
import { isWindows } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

const MODEL = /\.(glb|obj|fbx)$/i;
const TEXTURE = /\.(png|jpe?g|webp|bmp|tga)$/i;
/** GLB 는 읽은 그대로 그리지만, FBX 와 OBJ 는 풀면서 파일의 스무 배가 넘는 메모리를 쓴다. */
const MAX_GLB_MB = 256;
const MAX_PARSED_MB = 128;
/** 압축하지 않은 4096×4096 32비트 TGA 가 64MB 와 머리글 18바이트다. */
const MAX_TEXTURE_MB = 80;

export class ModelViewerModule extends HubModule {
	readModelFile(path: string): Promise<ArrayBuffer> {
		return this.read(path, MODEL, /\.glb$/i.test(path) ? MAX_GLB_MB : MAX_PARSED_MB);
	}

	/**
	 * FBX 가 가리키는 바깥 텍스처. 파일에 적힌 경로는 만든 PC 의 것이라 믿지 않고, 이름만 떼어 모델 옆의 정해진 폴더에서 찾는다.
	 * 없으면 undefined.
	 */
	async readModelTexture(model: string, reference: string): Promise<ArrayBuffer | undefined> {
		if (!readable(model, MODEL)) throw new Error('열 수 없는 모델 경로입니다.');
		const name = String(reference).split(/[\\/]/).pop() ?? '';
		if (!TEXTURE.test(name)) return undefined;
		const folder = dirname(model);
		const own = basename(model, extname(model));
		for (const place of ['.', own + '.fbm', 'textures', 'texture', 'tex', 'maps', own, '../textures', '../texture']) {
			const path = join(folder, place, name);
			if ((await fs.promises.stat(path).catch(() => undefined))?.isFile()) {
				return this.read(path, TEXTURE, MAX_TEXTURE_MB);
			}
		}
		return undefined;
	}

	private async read(path: string, kind: RegExp, maxMb: number): Promise<ArrayBuffer> {
		if (!readable(path, kind)) throw new Error('열 수 없는 모델 경로입니다.');
		const resolved = await fs.promises.realpath(path);
		if (!readable(resolved, kind)) throw new Error('열 수 없는 모델 경로입니다.');
		const file = await fs.promises.open(resolved, 'r');
		try {
			const stat = await file.stat();
			if (!stat.isFile() || !stat.size || stat.size > maxMb * 1024 * 1024) {
				throw new Error(`비어 있거나 ${maxMb}MB를 넘는 파일입니다.`);
			}
			const bytes = new Uint8Array(stat.size);
			for (let offset = 0; offset < bytes.length;) {
				const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
				if (!bytesRead) throw new Error('모델이 변경되었습니다. 다시 열어 주세요.');
				offset += bytesRead;
			}
			return bytes.buffer;
		} finally {
			await file.close();
		}
	}
}

/** 화면에 내용을 넘겨도 되는 경로인지. 드라이브 경로의 정해진 확장자만 되고, 비밀 폴더와 대체 데이터 스트림은 막는다. */
function readable(path: unknown, kind: RegExp): path is string {
	return typeof path === 'string' && isAutoReadablePath(path, isWindows) && !path.slice(2).includes(':') && kind.test(path) && !looksSecret(path);
}
