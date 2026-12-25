// 별도 폴더에 npm install --prefix ../viewer-build three@0.182.0 esbuild@0.27.2 fflate@0.8.2 meshoptimizer@1.3.0
// 저장소 루트에서 node scripts/build-model-viewer.mjs ../viewer-build 실행
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const modules = resolve(process.argv[2], 'node_modules');
const { build } = createRequire(resolve(modules, '../package.json'))('esbuild');
const notices = ['three/LICENSE', 'fflate/LICENSE', 'meshoptimizer/LICENSE.md'].map(file => readFileSync(resolve(modules, file), 'utf8'));
// Apache 2.0 은 허가서 전문과 고쳤다는 말을 함께 주어야 한다. three 에는 들어 있지 않아 저장소에 둔다.
notices.push('Draco decoder: Copyright The Draco Authors. Modified: an ES module export was appended and the code was minified.\n' + readFileSync(new URL('draco-LICENSE.txt', import.meta.url), 'utf8'));
/** 라이브러리에서 고쳐 쓰는 곳. */
const fixes = {
	name: 'fixes',
	setup({ onLoad }) {
		// draco 해제기는 전역 변수로만 내놓는 옛 꼴이라 내보내기를 붙인다.
		onLoad({ filter: /draco_decoder\.js$/ }, ({ path }) => ({ contents: readFileSync(path, 'utf8') + '\nexport default DracoDecoderModule;' }));
		onLoad({ filter: /FBXLoader\.js$/ }, ({ path }) => {
			let contents = readFileSync(path, 'utf8');
			const change = (from, to) => {
				if (contents.split(from).length !== 2) throw new Error('FBXLoader 에서 고칠 곳을 찾지 못했습니다: ' + from);
				contents = contents.replace(from, () => to);
			};
			// 든 그림의 이름에 확장자가 없으면(블렌더 등) 버리는데, 종류는 브라우저가 내용으로 가리므로 PNG 라고 적어 넘긴다. 비워 두면 글자 FBX 에서 data: 그림으로 알아보지 못한다.
			change(/console\.warn\( 'FBXLoader: Image type "' \+ extension \+ '" is not supported\.' \);\s*return;/, "type = 'image/png';");
			// 언리얼은 그림 항목 없이 텍스처에 경로만 적는다. 버리면 검게 나온다.
			change(/console\.warn\( 'FBXLoader: Undefined filename, creating placeholder texture\.' \);\s*return new Texture\(\);/, 'fileName = textureNode.FileName;');
			// 위쪽 축을 버린다. 뷰어가 세울 수 있게 남긴다.
			change('this.parseScene( deformers, geometryMap, materials );', 'this.parseScene( deformers, geometryMap, materials ); sceneGraph.userData.upAxis = fbxTree.GlobalSettings?.UpAxis?.value;');
			// 읽은 파일 전체를 모듈 변수에 쥐고 있어, 큰 FBX 를 닫은 뒤에도 메모리에 남는다.
			change(/return sceneGraph;(?=\s*\}\s*\/\/ Parses FBXTree\.Connections)/, 'const made = sceneGraph; fbxTree = connections = sceneGraph = undefined; return made;');
			return { contents };
		});
	},
};
await build({
	plugins: [fixes],
	entryPoints: ['scripts/modelViewer.js'],
	external: ['fs', 'path'], // draco 해제기의 노드 전용 갈래. 화면에서는 부르지 않는다.
	// 휴대폰의 연결 정책이 WebAssembly 를 막아 순수 자바스크립트 해제기를 쓴다. 패키지가 밖으로 내놓지 않은 파일이라 자리를 직접 적는다.
	alias: { 'meshoptimizer/meshopt_decoder_reference.js': resolve(modules, 'meshoptimizer/meshopt_decoder_reference.js') },
	nodePaths: [modules], bundle: true, minify: true, target: 'es2020',
	banner: { js: '/*!\n' + notices.join('\n') + '\n*/' },
	outfile: 'resources/ensemble-mobile/modelViewer.js',
});
