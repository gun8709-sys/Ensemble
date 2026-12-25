// exe 의 아이콘·버전 정보를 고치는 rcedit.exe 를 찾는다 (pc-exe.mjs, pc-brand.mjs).

import fs from 'node:fs';
import path from 'node:path';

export function findRcedit(repoRoot) {
	const candidates = [
		process.env.RCEDIT,
		path.join(repoRoot, 'node_modules', 'rcedit', 'bin', 'rcedit.exe'),
		path.join(repoRoot, '..', '_tools', 'rcedit', 'bin', 'rcedit.exe'),
	];
	const found = candidates.find(file => file && fs.existsSync(file));
	if (!found) {
		throw new Error('rcedit.exe 를 찾지 못했습니다. RCEDIT 환경 변수에 경로를 주세요.');
	}
	return found;
}
