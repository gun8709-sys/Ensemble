/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { dirname } from '../../../base/common/path.js';

// 앱이 꺼지거나 전기가 나가도 저장한 내용이 남게 쓰는 방법.
// - 통째로 바꾸는 파일은 임시 파일에 쓰고 디스크에 내린(fsync) 뒤 이름을 바꾼다. 도중에 꺼져도 옛 내용이나 새 내용 가운데 하나는 온전히 남는다.
// - 덧붙이는 기록은 쓰자마자 디스크에 내린다. 마지막 줄이 반쯤 쓰였으면 읽는 쪽이 그 줄만 건너뛴다.
// 모두 동기로 쓴다. 함수가 돌아오면 이미 디스크에 닿아 있어, 곧바로 프로세스가 끝나도 잃지 않는다.

/* eslint-disable local/code-no-sync-fs -- Durable writes must reach the disk before returning: the shared process exits right after dispose, so an unawaited async write can be lost, and the write-fsync-rename order must not interleave with another save of the same file. */

let tempCounter = 0;

/** 잠깐 멈춘다 (동기). 다른 프로그램이 파일을 잠깐 쥐고 있을 때 다시 해 보려고 쓴다. */
function pause(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows 에서 백신·검색 색인이 파일을 잠깐 쥐고 있으면 이름 바꾸기가 실패한다. 몇 번 다시 해 본다. */
function renameRetrying(from: string, to: string): void {
	for (let attempt = 0; ; attempt++) {
		try {
			fs.renameSync(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
				throw error;
			}
			pause(30 * (attempt + 1));
		}
	}
}

/** 폴더의 목록(이름 바꾸기)을 디스크에 내린다. Windows 는 폴더를 열 수 없고 NTFS 가 목록 변경을 따로 지켜 주므로 건너뛴다. */
function syncDirectory(path: string): void {
	if (process.platform === 'win32') {
		return;
	}
	try {
		const fd = fs.openSync(path, 'r');
		try {
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
	} catch {
		// 폴더 동기화를 지원하지 않는 파일 시스템이다.
	}
}

/** 파일 내용을 통째로 바꾼다. 돌아오면 새 내용이 디스크에 닿아 있다. */
export function writeFileDurable(path: string, data: string | Uint8Array, mode?: number): void {
	const temp = `${path}.${process.pid}-${tempCounter++}.tmp`;
	const fd = fs.openSync(temp, 'w', mode);
	try {
		fs.writeFileSync(fd, data);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	try {
		renameRetrying(temp, path);
	} catch (error) {
		try {
			fs.unlinkSync(temp);
		} catch {
			// 임시 파일이 이미 없다.
		}
		throw error;
	}
	syncDirectory(dirname(path));
}

/** 파일 끝에 덧붙인다. 돌아오면 덧붙인 내용이 디스크에 닿아 있다. 덧붙인 바이트 수를 돌려준다. */
export function appendFileDurable(path: string, data: string): number {
	const bytes = Buffer.from(data, 'utf8');
	const fd = fs.openSync(path, 'a');
	try {
		fs.writeFileSync(fd, bytes);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	return bytes.length;
}

/**
 * 덧붙이는 기록(대화 이력 등)을 모아 쓴다. 같은 순간에 생긴 줄은 한 번의 쓰기와 한 번의 디스크 내림으로 묶는다.
 * 줄은 생긴 뒤 곧바로(다음 이벤트 루프 차례에) 디스크에 닿는다. 읽기 전에는 flush 로 남은 줄을 먼저 쓴다.
 */
export class DurableAppender {

	private readonly pending = new Map<string, string[]>();
	private scheduled: ReturnType<typeof setImmediate> | undefined;
	private retry: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	constructor(private readonly onError: (path: string, error: Error) => void) { }

	append(path: string, text: string): void {
		const lines = this.pending.get(path);
		if (lines) {
			lines.push(text);
		} else {
			this.pending.set(path, [text]);
		}
		this.scheduled ??= setImmediate(() => {
			this.scheduled = undefined;
			this.flush();
		});
	}

	/** 모아 둔 줄을 지금 쓴다. path 를 주면 그 파일만 쓴다. */
	flush(path?: string): void {
		const targets = path !== undefined ? (this.pending.has(path) ? [path] : []) : [...this.pending.keys()];
		for (const target of targets) {
			const lines = this.pending.get(target)!;
			this.pending.delete(target);
			try {
				appendFileDurable(target, lines.join(''));
			} catch (error) {
				// 쓰지 못한 줄은 버리지 않고 앞에 다시 두었다가 잠시 뒤 다시 쓴다.
				this.pending.set(target, [...lines, ...(this.pending.get(target) ?? [])]);
				this.onError(target, error as Error);
				if (this.disposed) {
					continue;
				}
				this.retry ??= setTimeout(() => {
					this.retry = undefined;
					this.flush();
				}, 1000);
			}
		}
	}

	/** 그 파일에 아직 쓰지 않은 줄을 버린다 (파일을 지울 때). */
	discard(path: string): void {
		this.pending.delete(path);
	}

	dispose(): void {
		this.disposed = true;
		if (this.scheduled) {
			clearImmediate(this.scheduled);
			this.scheduled = undefined;
		}
		if (this.retry) {
			clearTimeout(this.retry);
			this.retry = undefined;
		}
		this.flush();
	}
}
