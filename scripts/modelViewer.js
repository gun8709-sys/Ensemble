// PC와 휴대폰 공용. 빌드 절차는 build-model-viewer.mjs 참고.
import {
	AnimationMixer, Box3, Color, DirectionalLight, HemisphereLight, LoadingManager,
	PerspectiveCamera, Scene, SkeletonHelper, TextureLoader, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

function release(root) {
	root?.traverse(node => {
		node.geometry?.dispose();
		node.skeleton?.dispose();
		for (const material of [].concat(node.material || [])) {
			for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
			material.dispose();
		}
	});
}

class ModelError extends Error {}

async function parse(data, name, urls, warn, ready) {
	const manager = new LoadingManager();
	manager.onError = warn; manager.onLoad = ready;
	manager.setURLModifier(url => {
		if (url.startsWith('blob:')) {
			urls.add(url);
			return url;
		}
		if (/^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i.test(url)) return url;
		warn();
		return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
	});
	if (/\.obj$/i.test(name)) return new OBJLoader(manager).parse(new TextDecoder().decode(data));
	if (/\.fbx$/i.test(name)) return new FBXLoader(manager).parse(data, '');
	if (!/\.glb$/i.test(name) || new DataView(data).getUint32(0, true) !== 0x46546c67) throw Error();
	const loader = new GLTFLoader(manager);
	loader.register(parser => {
		// 휴대폰의 연결 정책을 넓히지 않고 내장 그림만 img로 읽는다.
		parser.textureLoader = new TextureLoader(manager);
		const unsupported = (parser.json.extensionsRequired || []).filter(ext =>
			['EXT_meshopt_compression', 'KHR_draco_mesh_compression', 'KHR_texture_basisu'].includes(ext));
		if (unsupported.length) throw new ModelError('지원하지 않는 압축 형식입니다. ' + unsupported.join(', ') + ' 없이 GLB로 내보내 주세요.');
		const { buffers = [], images = [] } = parser.json;
		if (buffers.some(b => b.uri) || images.some(i => i.uri && !/^data:image\//i.test(i.uri))) throw new ModelError('외부 파일을 포함해 GLB로 내보내 주세요.');
		return { name: 'ENSEMBLE_embedded' };
	});
	const result = await loader.parseAsync(data, '');
	result.scene.animations = result.animations;
	return result.scene;
}

window.ensembleModelViewer = function (host, data, name, onError, onReady) {
	function add(parent, tag, css, label = '') {
		const el = document.createElement(tag);
		el.style.cssText = css;
		if (label) {
			el.title = label;
			el.setAttribute('aria-label', label);
		}
		parent.append(el);
		return el;
	}
	const box = add(host, 'div', 'display:flex;flex-direction:column;position:relative;width:100%;height:100%;min-height:0;overflow:hidden;background:#202633;color:#edf2ff;font:14px system-ui');
	const status = add(box, 'div', 'flex:none;background:#121824;width:100%;overflow-wrap:anywhere;text-align:center;pointer-events:none;z-index:1');
	status.textContent = '모델 읽는 중… 큰 파일은 시간이 걸릴 수 있습니다.';
	const stage = add(box, 'div', 'position:relative;flex:1;min-height:0');
	const urls = new Set();
	let helper, renderer, controls, observer, root, mixer, frame, closed = false, missing = false;
	function stop() {
		cancelAnimationFrame(frame);
		observer?.disconnect();
		controls?.dispose();
		mixer?.stopAllAction();
		helper?.dispose();
		release(root);
		renderer?.dispose();
		renderer?.forceContextLoss();
		for (const url of urls) URL.revokeObjectURL(url);
		urls.clear();
	}
	function warn() {
		missing = true;
		status.textContent = '일부 재질을 표시할 수 없습니다. 텍스처를 포함한 GLB 권장';
	}
	async function show() {
		let dirty = true;
		root = await parse(data, name, urls, warn, () => dirty = true);
		if (closed) return stop();
		const bounds = new Box3().setFromObject(root, true);
		if (bounds.isEmpty()) {
			root.updateMatrixWorld(true);
			helper = new SkeletonHelper(root);
			for (const bone of helper.bones) bounds.expandByPoint(new Vector3().setFromMatrixPosition(bone.matrixWorld));
			if (!helper.bones.length) throw new ModelError('표시할 메시나 뼈대가 없습니다.');
			status.textContent = '메시 없는 동작 파일 · 뼈대 보기';
		}
		const center = bounds.getCenter(new Vector3());
		const radius = bounds.getSize(new Vector3()).length() / 2;
		if (!(radius > 0 && Number.isFinite(radius))) throw Error();
		const scene = new Scene();

		scene.background = new Color(0x202633);
		const key = new DirectionalLight(0xfff1de, 2.2);
		key.position.set(4, 7, 5);
		const rim = new DirectionalLight(0xc0dbff, 1.6);
		rim.position.set(-3, 2, -4);
		scene.add(root, new HemisphereLight(0xffffff, 0xc9d4ed, 1.8), key, rim);
		const camera = new PerspectiveCamera(40, 1, radius / 1000, radius * 1000);
		if (helper) scene.add(helper);
		try {
			renderer = new WebGLRenderer({ antialias: true });
		} catch {
			throw new ModelError('WebGL 2를 시작하지 못했습니다. 기기와 그래픽 설정을 확인해 주세요.');
		}
		renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
		const canvas = renderer.domElement;
		canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
		stage.append(canvas);
		controls = new OrbitControls(camera, canvas);
		controls.minDistance = radius * .02;
		controls.maxDistance = radius * 200;
		let fitted = false;
		controls.addEventListener('change', () => dirty = true);
		function reset() {
			const half = camera.fov * Math.PI / 360;
			const distance = radius * 1.08 / Math.sin(Math.min(half, Math.atan(camera.aspect * Math.tan(half))));
			controls.target.copy(center);
			camera.position.copy(center).add(new Vector3(0, .28, 1).normalize().multiplyScalar(distance));
			controls.update();
			dirty = true;
		}
		observer = new ResizeObserver(() => {
			const { clientWidth: w, clientHeight: h } = stage;
			if (!w || !h) return;
			camera.aspect = w / h;
			camera.updateProjectionMatrix();
			renderer.setSize(w, h, false);
			reset();
			fitted = dirty = true;
		});
		observer.observe(stage);
		const bar = add(box, 'div', 'width:max-content;flex:none;margin:6px auto;display:flex;align-items:center;gap:5px;background:#101622e8;padding:6px;border-radius:14px;max-width:94%;box-sizing:border-box;flex-wrap:wrap;justify-content:center');
		const style = 'background:#303b51;color:white;border:none;border-radius:9px;height:38px;min-width:38px;padding:0 8px;font:16px system-ui;cursor:pointer';
		function button(label, icon, click) {
			const b = add(bar, 'button', style, label);
			b.type = 'button';
			b.textContent = icon;
			b.onclick = click;
			return b;
		}
		button('처음 시점', '⌂', reset);
		const spin = button('자동 회전', '↻', () => {
			controls.autoRotate = !controls.autoRotate;
			spin.style.background = controls.autoRotate ? '#3569bb' : '#303b51';
			spin.setAttribute('aria-pressed', String(controls.autoRotate));
		});
		const clips = root.animations.filter(c => c.duration > 0 && c.tracks.length);
		let playing = false, seek, action, pause;
		if (clips.length) {
			mixer = new AnimationMixer(root);
			const select = add(bar, 'select', style + ';max-width:min(34vw,200px);font-size:14px', '애니메이션 선택');
			clips.forEach((clip, i) => select.add(new Option(clip.name || '동작 ' + (i + 1), String(i))));
			function play(value) {
				playing = value;
				toggle.textContent = value ? 'Ⅱ' : '▶';
				toggle.title = value ? '일시 정지' : '재생';
				toggle.setAttribute('aria-label', toggle.title);
			}
			pause = () => play(false);
			const toggle = button('재생', '▶', () => play(!playing));
			seek = add(bar, 'input', 'width:clamp(85px,18vw,200px);accent-color:#83b6ff', '재생 위치');
			seek.type = 'range';
			seek.min = 0;
			seek.step = 'any';
			seek.oninput = () => {
				play(false);
				action.time = Math.min(+seek.value, +seek.max * .9999999);
				mixer.update(0);
				dirty = true;
			};
			select.onchange = () => {
				mixer.stopAllAction();
				const clip = clips[select.selectedIndex];
				action = mixer.clipAction(clip).reset().play();
				seek.max = clip.duration;
				seek.value = 0;
				play(true);
			};
			select.onchange();
		}
		if (!missing && !helper) status.textContent = '';
		let last = performance.now();
		function draw(now) {
			const delta = Math.min(.1, (now - last) / 1000);
			last = now;
			if (playing) {
				mixer.update(delta);
				seek.value = action.time;
			}
			if (controls.autoRotate) controls.update(delta);
			if (fitted && (playing || dirty)) renderer.render(scene, camera);
			if (fitted && onReady) {
				// WebGL 버퍼가 비워지기 전에 현재 시점으로 다시 그려 독립된 사본을 만든다.
				onReady(() => {
					if (closed || !canvas.width || !canvas.height) throw Error('화면 준비 중');
					pause?.();
					if (controls.autoRotate) spin.click();
					renderer.render(scene, camera);
					const image = document.createElement('canvas');
					const scale = Math.min(1, 2048 / Math.max(canvas.width, canvas.height));
					image.width = Math.max(1, Math.round(canvas.width * scale));
					image.height = Math.max(1, Math.round(canvas.height * scale));
					image.getContext('2d').drawImage(canvas, 0, 0, image.width, image.height);
					const clip = action?.getClip();
					const detail = clip ? ' · ' + (clip.name || '동작 ' + (clips.indexOf(clip) + 1)) + ' · ' + action.time.toFixed(3) + '초' : '';
					return { image, detail };
				});
				onReady = undefined;
			}
			dirty = false;
			frame = requestAnimationFrame(draw);
		}
		frame = requestAnimationFrame(draw);
	}
	show().catch(error => {
		if (closed) return;
		console.error('3D 모델 열기 실패', error);
		stop();
		status.textContent = error instanceof ModelError ? error.message : '모델을 열 수 없습니다. 올바른 GLB, FBX, OBJ 파일인지 확인해 주세요.';
		onError?.(status.textContent);
	});
	return () => { closed = true; stop(); box.remove(); };
};
