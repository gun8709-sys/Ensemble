/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// QR 코드 생성기 (ISO/IEC 18004, 바이트 모드). 페어링 QR 을 그릴 때 쓴다.
// 버전은 내용 길이에 맞춰 고르고, 마스크는 벌점이 가장 낮은 것을 고른다.

export type QrErrorLevel = 'L' | 'M';

// 버전별(1~40) 블록당 오류 정정 코드워드 수와 블록 수. 0번 칸은 쓰지 않는다.
const ECC_CODEWORDS_PER_BLOCK: Record<QrErrorLevel, readonly number[]> = {
	L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
	M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
};
const NUM_ERROR_CORRECTION_BLOCKS: Record<QrErrorLevel, readonly number[]> = {
	L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
	M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
};
// 형식 정보에 들어가는 오류 정정 수준 값.
const FORMAT_BITS: Record<QrErrorLevel, number> = { L: 1, M: 0 };

function utf8(text: string): number[] {
	const bytes: number[] = [];
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (code < 0x80) {
			bytes.push(code);
		} else if (code < 0x800) {
			bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
		} else if (code < 0x10000) {
			bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
		} else {
			bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
		}
	}
	return bytes;
}

/** 기능 무늬를 뺀, 데이터와 오류 정정에 쓸 수 있는 모듈 수. */
function rawDataModules(version: number): number {
	let result = (16 * version + 128) * version + 64;
	if (version >= 2) {
		const alignments = Math.floor(version / 7) + 2;
		result -= (25 * alignments - 10) * alignments - 55;
		if (version >= 7) {
			result -= 36;
		}
	}
	return result;
}

function dataCodewords(version: number, level: QrErrorLevel): number {
	return Math.floor(rawDataModules(version) / 8) - ECC_CODEWORDS_PER_BLOCK[level][version] * NUM_ERROR_CORRECTION_BLOCKS[level][version];
}

// ---- 리드 솔로몬 (GF(2^8), 기약 다항식 0x11D) ----

function gfMultiply(x: number, y: number): number {
	let z = 0;
	for (let i = 7; i >= 0; i--) {
		z = (z << 1) ^ ((z >>> 7) * 0x11d);
		z ^= ((y >>> i) & 1) * x;
	}
	return z;
}

function rsDivisor(degree: number): number[] {
	const result = new Array<number>(degree).fill(0);
	result[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) {
		for (let j = 0; j < degree; j++) {
			result[j] = gfMultiply(result[j], root);
			if (j + 1 < degree) {
				result[j] ^= result[j + 1];
			}
		}
		root = gfMultiply(root, 0x02);
	}
	return result;
}

function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
	const result = new Array<number>(divisor.length).fill(0);
	for (const byte of data) {
		const factor = byte ^ result.shift()!;
		result.push(0);
		for (let i = 0; i < divisor.length; i++) {
			result[i] ^= gfMultiply(divisor[i], factor);
		}
	}
	return result;
}

/** 데이터 코드워드를 블록으로 나눠 오류 정정을 붙이고 번갈아 섞는다. */
function addErrorCorrection(data: readonly number[], version: number, level: QrErrorLevel): number[] {
	const blockCount = NUM_ERROR_CORRECTION_BLOCKS[level][version];
	const eccLength = ECC_CODEWORDS_PER_BLOCK[level][version];
	const rawCodewords = Math.floor(rawDataModules(version) / 8);
	const shortBlocks = blockCount - rawCodewords % blockCount;
	const shortLength = Math.floor(rawCodewords / blockCount);
	const divisor = rsDivisor(eccLength);
	const blocks: number[][] = [];
	for (let i = 0, offset = 0; i < blockCount; i++) {
		const length = shortLength - eccLength + (i < shortBlocks ? 0 : 1);
		const block = data.slice(offset, offset + length);
		offset += length;
		const ecc = rsRemainder(block, divisor);
		if (i < shortBlocks) {
			block.push(0); // 길이를 맞추는 자리. 아래에서 건너뛴다.
		}
		blocks.push(block.concat(ecc));
	}
	const result: number[] = [];
	for (let i = 0; i < blocks[0].length; i++) {
		for (let j = 0; j < blocks.length; j++) {
			if (i !== shortLength - eccLength || j >= shortBlocks) {
				result.push(blocks[j][i]);
			}
		}
	}
	return result;
}

// ---- 무늬 그리기 ----

class Matrix {
	readonly modules: boolean[][];
	readonly reserved: boolean[][];

	constructor(readonly size: number) {
		this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
		this.reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
	}

	/** 기능 무늬 한 칸. 데이터를 놓거나 마스크를 씌우지 않는다. */
	set(x: number, y: number, dark: boolean): void {
		this.modules[y][x] = dark;
		this.reserved[y][x] = true;
	}
}

function alignmentPositions(version: number, size: number): number[] {
	if (version === 1) {
		return [];
	}
	const count = Math.floor(version / 7) + 2;
	const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
	const result = [6];
	for (let position = size - 7; result.length < count; position -= step) {
		result.splice(1, 0, position);
	}
	return result;
}

function drawFunctionPatterns(matrix: Matrix, version: number): void {
	const size = matrix.size;
	for (let i = 0; i < size; i++) {
		matrix.set(6, i, i % 2 === 0);
		matrix.set(i, 6, i % 2 === 0);
	}
	// 위치 찾기 무늬 셋 (둘레의 흰 띠 포함).
	for (const [centerX, centerY] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
		for (let dy = -4; dy <= 4; dy++) {
			for (let dx = -4; dx <= 4; dx++) {
				const x = centerX + dx;
				const y = centerY + dy;
				if (x >= 0 && x < size && y >= 0 && y < size) {
					const distance = Math.max(Math.abs(dx), Math.abs(dy));
					matrix.set(x, y, distance !== 2 && distance !== 4);
				}
			}
		}
	}
	const positions = alignmentPositions(version, size);
	const last = positions.length - 1;
	for (let i = 0; i <= last; i++) {
		for (let j = 0; j <= last; j++) {
			if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
				continue; // 위치 찾기 무늬와 겹치는 자리
			}
			for (let dy = -2; dy <= 2; dy++) {
				for (let dx = -2; dx <= 2; dx++) {
					matrix.set(positions[i] + dx, positions[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
				}
			}
		}
	}
	drawFormatBits(matrix, 'L', 0); // 자리만 잡아 둔다. 마스크를 고른 뒤 다시 쓴다.
	if (version >= 7) {
		let remainder = version;
		for (let i = 0; i < 12; i++) {
			remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
		}
		const bits = (version << 12) | remainder;
		for (let i = 0; i < 18; i++) {
			const dark = ((bits >>> i) & 1) !== 0;
			const a = size - 11 + i % 3;
			const b = Math.floor(i / 3);
			matrix.set(a, b, dark);
			matrix.set(b, a, dark);
		}
	}
}

function drawFormatBits(matrix: Matrix, level: QrErrorLevel, mask: number): void {
	const size = matrix.size;
	const data = (FORMAT_BITS[level] << 3) | mask;
	let remainder = data;
	for (let i = 0; i < 10; i++) {
		remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
	}
	const bits = ((data << 10) | remainder) ^ 0x5412;
	const bit = (index: number) => ((bits >>> index) & 1) !== 0;
	for (let i = 0; i <= 5; i++) {
		matrix.set(8, i, bit(i));
	}
	matrix.set(8, 7, bit(6));
	matrix.set(8, 8, bit(7));
	matrix.set(7, 8, bit(8));
	for (let i = 9; i < 15; i++) {
		matrix.set(14 - i, 8, bit(i));
	}
	for (let i = 0; i < 8; i++) {
		matrix.set(size - 1 - i, 8, bit(i));
	}
	for (let i = 8; i < 15; i++) {
		matrix.set(8, size - 15 + i, bit(i));
	}
	matrix.set(8, size - 8, true); // 항상 검은 칸
}

function drawCodewords(matrix: Matrix, codewords: readonly number[]): void {
	const size = matrix.size;
	let index = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) {
			right = 5;
		}
		for (let vertical = 0; vertical < size; vertical++) {
			for (let j = 0; j < 2; j++) {
				const x = right - j;
				const upward = ((right + 1) & 2) === 0;
				const y = upward ? size - 1 - vertical : vertical;
				if (!matrix.reserved[y][x] && index < codewords.length * 8) {
					matrix.modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0;
					index++;
				}
			}
		}
	}
}

function maskAt(mask: number, x: number, y: number): boolean {
	switch (mask) {
		case 0: return (x + y) % 2 === 0;
		case 1: return y % 2 === 0;
		case 2: return x % 3 === 0;
		case 3: return (x + y) % 3 === 0;
		case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
		case 5: return x * y % 2 + x * y % 3 === 0;
		case 6: return (x * y % 2 + x * y % 3) % 2 === 0;
		default: return ((x + y) % 2 + x * y % 3) % 2 === 0;
	}
}

function applyMask(matrix: Matrix, mask: number): void {
	for (let y = 0; y < matrix.size; y++) {
		for (let x = 0; x < matrix.size; x++) {
			if (!matrix.reserved[y][x] && maskAt(mask, x, y)) {
				matrix.modules[y][x] = !matrix.modules[y][x];
			}
		}
	}
}

/** 마스크 벌점. 낮을수록 읽기 쉽다. */
function penalty(modules: readonly boolean[][]): number {
	const size = modules.length;
	let result = 0;
	const line = (get: (index: number) => boolean) => {
		// 규칙 1: 같은 색이 5칸 이상 이어짐. 규칙 3: 위치 찾기 무늬와 닮은 1:1:3:1:1 줄.
		let run = 1;
		for (let i = 1; i < size; i++) {
			if (get(i) === get(i - 1)) {
				run++;
				if (run === 5) {
					result += 3;
				} else if (run > 5) {
					result++;
				}
			} else {
				run = 1;
			}
		}
		for (let i = 0; i + 6 < size; i++) {
			if (get(i) && !get(i + 1) && get(i + 2) && get(i + 3) && get(i + 4) && !get(i + 5) && get(i + 6)) {
				const lightBefore = i >= 4 && !get(i - 1) && !get(i - 2) && !get(i - 3) && !get(i - 4);
				const lightAfter = i + 10 < size && !get(i + 7) && !get(i + 8) && !get(i + 9) && !get(i + 10);
				if (lightBefore || lightAfter) {
					result += 40;
				}
			}
		}
	};
	for (let i = 0; i < size; i++) {
		line(index => modules[i][index]);
		line(index => modules[index][i]);
	}
	// 규칙 2: 같은 색 2×2 덩어리.
	let dark = 0;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			if (modules[y][x]) {
				dark++;
			}
			if (x + 1 < size && y + 1 < size && modules[y][x] === modules[y][x + 1] && modules[y][x] === modules[y + 1][x] && modules[y][x] === modules[y + 1][x + 1]) {
				result += 3;
			}
		}
	}
	// 규칙 4: 검은 칸 비율이 절반에서 멀어질수록.
	const total = size * size;
	result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
	return result;
}

/**
 * 글을 QR 코드로 만든다. 돌려주는 값은 [행][열] 의 검은 칸 여부이고, 둘레 여백은 넣지 않는다.
 * 내용이 너무 길면(가장 큰 버전으로도 담지 못하면) 오류를 던진다.
 * forcedMask 는 시험용이다. 주면 벌점 비교 없이 그 마스크(0~7)를 쓴다.
 */
export function encodeQr(text: string, level: QrErrorLevel = 'M', forcedMask?: number): boolean[][] {
	const bytes = utf8(text);
	let version = 1;
	for (; ; version++) {
		if (version > 40) {
			throw new Error('QR 코드에 담기에는 내용이 너무 깁니다.');
		}
		const countBits = version <= 9 ? 8 : 16;
		if (4 + countBits + bytes.length * 8 <= dataCodewords(version, level) * 8) {
			break;
		}
	}

	// 모드(바이트 0100), 길이, 내용, 끝 표시, 채움.
	const bits: number[] = [];
	const append = (value: number, length: number) => {
		for (let i = length - 1; i >= 0; i--) {
			bits.push((value >>> i) & 1);
		}
	};
	append(0b0100, 4);
	append(bytes.length, version <= 9 ? 8 : 16);
	for (const byte of bytes) {
		append(byte, 8);
	}
	const capacity = dataCodewords(version, level) * 8;
	append(0, Math.min(4, capacity - bits.length));
	append(0, (8 - bits.length % 8) % 8);
	for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) {
		append(pad, 8);
	}
	const data: number[] = [];
	for (let i = 0; i < bits.length; i += 8) {
		let byte = 0;
		for (let j = 0; j < 8; j++) {
			byte = (byte << 1) | bits[i + j];
		}
		data.push(byte);
	}

	const size = version * 4 + 17;
	const matrix = new Matrix(size);
	drawFunctionPatterns(matrix, version);
	drawCodewords(matrix, addErrorCorrection(data, version, level));

	let best = 0;
	let bestPenalty = Infinity;
	for (let mask = 0; mask < 8 && forcedMask === undefined; mask++) {
		applyMask(matrix, mask);
		drawFormatBits(matrix, level, mask);
		const score = penalty(matrix.modules);
		if (score < bestPenalty) {
			best = mask;
			bestPenalty = score;
		}
		applyMask(matrix, mask); // 같은 마스크를 한 번 더 씌우면 원래대로 돌아온다.
	}
	if (forcedMask !== undefined) {
		best = forcedMask & 7;
	}
	applyMask(matrix, best);
	drawFormatBits(matrix, level, best);
	return matrix.modules;
}
