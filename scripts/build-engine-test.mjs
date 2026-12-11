// 엔진 시험용으로 src/core 를 JS 로 옮긴 .test-out 을 ES 모듈 폴더로 표시한다.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(fileURLToPath(new URL('..', import.meta.url)), '.test-out');
writeFileSync(join(out, 'package.json'), '{ "type": "module" }\n');
