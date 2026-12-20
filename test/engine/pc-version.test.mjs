import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextPcVersion } from '../../scripts/pc-patch.mjs';

test('일반 패치마다 마지막 숫자를 올린다', () => {
	assert.equal(nextPcVersion('0.0.0'), '0.0.1');
	assert.equal(nextPcVersion('0.2.9'), '0.2.10');
});
test('큰 업데이트와 재설치 업데이트는 하위 번호를 초기화한다', () => {
	assert.equal(nextPcVersion('0.2.9', 'feature'), '0.3.0');
	assert.equal(nextPcVersion('0.3.7', 'reinstall'), '1.0.0');
});
test('잘못된 버전과 증가 유형을 거절한다', () => {
	for (const input of ['1.0', 'a.b.c', '0.0.-1', '0.0.01']) assert.throws(() => nextPcVersion(input));
	assert.throws(() => nextPcVersion('0.0.0', 'other'));
});