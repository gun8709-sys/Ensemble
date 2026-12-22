// 별도 폴더에 npm install --prefix ../viewer-build three@0.182.0 esbuild@0.27.2 fflate@0.8.2
// 저장소 루트에서 node scripts/build-model-viewer.mjs ../viewer-build 실행
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const modules = resolve(process.argv[2], 'node_modules');
const { build } = createRequire(resolve(modules, '../package.json'))('esbuild');
const notices = ['three', 'fflate'].map(pkg => readFileSync(resolve(modules, pkg, 'LICENSE'), 'utf8'));
await build({
	entryPoints: ['scripts/modelViewer.js'],
	nodePaths: [modules], bundle: true, minify: true, target: 'es2020',
	banner: { js: '/*!\n' + notices.join('\n') + '\n*/' },
	outfile: 'resources/ensemble-mobile/modelViewer.js',
});
