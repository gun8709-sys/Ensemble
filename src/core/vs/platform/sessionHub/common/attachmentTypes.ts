/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 첨부의 종류. 보낸 쪽(휴대폰·붙여넣기)이 적은 mimeType 을 믿지 않고, 그림이면 내용의 첫 바이트로 가린다.
// Claude 는 PNG·JPEG·GIF·WebP 그림만 받으므로, 그 밖의 "image/…"(BMP·SVG·HEIC 등)를 그림으로 보내면 차례가 통째로 실패한다.
// 그런 것은 일반 파일(application/octet-stream)로 바꿔 경로만 알린다.

/** 에이전트에게 그림으로 보낼 수 있는 종류. */
export const AGENT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type AgentImageType = typeof AGENT_IMAGE_TYPES[number];

const GENERIC_FILE = 'application/octet-stream';

function base64Head(data: string): Uint8Array {
	try {
		const head = atob(data.replace(/\s+/g, '').slice(0, 16)); // 16글자 = 12바이트
		return Uint8Array.from(head, ch => ch.charCodeAt(0));
	} catch {
		return new Uint8Array(0);
	}
}

/** 그림 내용(base64)의 첫 바이트로 종류를 가린다. 에이전트가 받는 그림이 아니면 undefined. */
export function sniffImageType(data: string): AgentImageType | undefined {
	const b = base64Head(data);
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
		return 'image/png';
	}
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
		return 'image/jpeg';
	}
	if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
		return 'image/gif';
	}
	if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
		return 'image/webp';
	}
	return undefined;
}

/** 경로의 확장자로 본 그림 종류. 에이전트가 받는 그림이 아니면 undefined. */
export function imageTypeOfPath(path: string): AgentImageType | undefined {
	const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
	switch (ext) {
		case 'png': return 'image/png';
		case 'jpg': case 'jpeg': return 'image/jpeg';
		case 'gif': return 'image/gif';
		case 'webp': return 'image/webp';
		default: return undefined;
	}
}

/**
 * 첨부의 mimeType 을 믿을 수 있는 값으로 고친다.
 * - 내용(data)이 있으면 첫 바이트로 가린 그림 종류, 그림이 아니면 일반 파일
 * - 경로만 있으면 확장자로 가린 그림 종류, 아니면 일반 파일
 */
export function trustedMimeType(attachment: { readonly mimeType?: string; readonly data?: string; readonly path?: string; readonly name?: string }): string {
	if (attachment.data) {
		return sniffImageType(attachment.data) ?? GENERIC_FILE;
	}
	const named = imageTypeOfPath(attachment.path ?? attachment.name ?? '');
	if (named) {
		return named;
	}
	const declared = String(attachment.mimeType ?? '');
	return declared && !declared.toLowerCase().startsWith('image/') ? declared : GENERIC_FILE;
}
