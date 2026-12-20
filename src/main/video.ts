import { createReadStream, promises as fs } from 'node:fs';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

const types = new Map([
	['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.mov', 'video/quicktime'],
	['.webm', 'video/webm'], ['.mkv', 'video/x-matroska'], ['.avi', 'video/x-msvideo'], ['.wmv', 'video/x-ms-wmv'],
]);

export function isVideoPath(path: string): boolean {
	return types.has(extname(path).toLowerCase());
}

/** Chromium이 탐색할 때 요구하는 단일 바이트 구간만 읽는다. */
export async function serveVideo(request: Request, path: string): Promise<Response> {
	const mime = types.get(extname(path).toLowerCase());
	if (!mime || !/^[a-z]:[\\/][^:\0\r\n]+$/i.test(path) || !['GET', 'HEAD'].includes(request.method)) {
		return new Response(null, { status: 403 });
	}
	const headers = new Headers({ 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
	const stat = await fs.stat(path).catch(() => undefined);
	if (!stat?.isFile()) {
		return new Response(null, { status: 404 });
	}
	const size = stat.size;
	let start = 0;
	let end = size - 1;
	const range = request.headers.get('range');
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
		if (match?.[1]) {
			start = Number(match[1]);
			if (match[2]) {
				end = Math.min(end, Number(match[2]));
			}
		} else if (match?.[2]) {
			start = Math.max(0, size - Number(match[2]));
		} else {
			start = size;
		}
		if (start > end) {
			headers.set('Content-Range', 'bytes */' + size);
			return new Response(null, { status: 416, headers });
		}
		headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
	}
	headers.set('Content-Length', String(end - start + 1));
	const body = request.method === 'HEAD' || !size ? null :
		Readable.toWeb(createReadStream(path, { start, end, signal: request.signal }), { strategy: { highWaterMark: 4 } }) as ReadableStream<Uint8Array>;
	return new Response(body, { status: range ? 206 : 200, headers });
}
