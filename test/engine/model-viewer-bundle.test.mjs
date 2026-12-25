// 3D 뷰어 묶음(resources/ensemble-mobile/modelViewer.js)이 배포 조건과 자원 정리를 지키는지. 뷰어는 화면에서만 돌아 묶음의 글로 확인한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const bundle = readFileSync(new URL('../../resources/ensemble-mobile/modelViewer.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const read = name => readFileSync(new URL('../../scripts/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('draco 해제기를 담은 묶음에 Apache 2.0 허가서 전문이 들어 있다', () => {
	assert.match(bundle, /The Draco Authors/);
	assert.ok(bundle.includes(read('draco-LICENSE.txt').trim()), '허가서 전문이 빠졌습니다. scripts/build-model-viewer.mjs 로 다시 묶으세요');
	for (const owner of ['three.js authors', 'Arjun Barrett', 'Arseny Kapoulkine']) assert.ok(bundle.includes(owner), owner);
});

test('닫을 때 렌더러끼리 함께 쓰는 표에서 놓여난다 (열고 닫을 때마다 모델이 메모리에 쌓이던 것)', () => {
	assert.match(read('modelViewer.js'), /dfgLUT\?\.value\?\.dispose\(\)/);
	assert.match(bundle, /dfgLUT\?\.value\?\.dispose\(\)/, '묶음이 원본보다 오래됐습니다. scripts/build-model-viewer.mjs 로 다시 묶으세요');
});
