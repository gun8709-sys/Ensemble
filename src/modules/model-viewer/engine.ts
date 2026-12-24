// 3D 모델 파일을 화면에 넘긴다.

import * as fs from 'fs';
import { isAutoReadablePath } from '../../core/sessionHub/common/markdownPaths.js';
import { looksSecret } from '../../core/sessionHub/common/reportFiles.js';
import { isWindows } from '../../core/sessionHub/node/hubShared.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';

export class ModelViewerModule extends HubModule {
	async readModelFile(path: string): Promise<ArrayBuffer> {
		const allowed = (p: string) => typeof p === 'string' && isAutoReadablePath(p, isWindows)
			&& !p.slice(2).includes(':') && /\.(glb|obj|fbx)$/i.test(p) && !looksSecret(p);
		if (!allowed(path)) throw new Error('열 수 없는 모델 경로입니다.');
		const resolved = await fs.promises.realpath(path);
		if (!allowed(resolved)) throw new Error('열 수 없는 모델 경로입니다.');
		const file = await fs.promises.open(resolved, 'r');
		try {
			const stat = await file.stat();
			if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) {
				throw new Error('비어 있거나 64 MiB를 넘는 모델입니다.');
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
