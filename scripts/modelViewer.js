// PC와 휴대폰 공용. 빌드 절차는 build-model-viewer.mjs 참고.
import {
	AnimationMixer, Box3, Color, DirectionalLight, Group, HemisphereLight, LoadingManager, MeshStandardMaterial,
	PerspectiveCamera, Scene, SkeletonHelper, Texture, TextureLoader, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { MeshoptDecoder } from 'meshoptimizer/meshopt_decoder_reference.js';
import { dracoLoader } from './draco.js';

function release(root, renderer) {
	root?.traverse(node => {
		node.geometry?.dispose();
		node.skeleton?.dispose();
		for (const material of [].concat(node.material || [])) {
			// three 는 물리 재질의 표(DFG) 하나를 모든 렌더러가 함께 쓴다. 놓지 않으면 닫은 렌더러와 모델이 그 표에 매달려 계속 쌓인다.
			renderer?.properties.get(material).uniforms?.dfgLUT?.value?.dispose();
			for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
			material.dispose();
		}
	});
}

class ModelError extends Error {}

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

/** TGA 를 브라우저가 읽는 BMP(32비트, V4 머리)로 담는다. 캔버스를 거치면 알파가 0 인 곳의 색이 사라져, 알파를 비워 두거나 다른 뜻으로 쓴 텍스처가 검어진다. */
function tgaToBmp(bytes) {
	const { data, width, height } = new TGALoader().parse(bytes);
	const head = new DataView(new ArrayBuffer(122));
	head.setUint16(0, 0x424d);
	for (const [at, value] of [
		[2, 122 + data.length], [10, 122], [14, 108], [18, width], [22, -height], [26, 1 | 32 << 16], [30, 3], [34, data.length],
		[54, 0xff], [58, 0xff00], [62, 0xff0000], [66, 0xff000000], [70, 0x73524742],
	]) head.setInt32(at, value, true);
	return new Blob([head, data]);
}

/** 옆에 있는 텍스처 파일을 img 가 읽는 주소로 바꾼다. */
function textureUrl(name, bytes) {
	return URL.createObjectURL(/\.tga$/i.test(name) ? tgaToBmp(bytes) : new Blob([bytes]));
}

/** FBX 의 옛 재질(Phong·Lambert)은 번들거려 색이 뿌옇다. GLB 와 같은 재질로 바꿔 같은 모델이 같은 색으로 보이게 한다. */
function modernize(root) {
	const made = new Map();
	const convert = old => {
		if (!old.isMeshPhongMaterial && !old.isMeshLambertMaterial) return old;
		if (!made.has(old)) {
			const next = new MeshStandardMaterial({ roughness: .8, metalness: 0 });
			for (const key of ['name', 'map', 'normalMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'transparent', 'opacity', 'alphaTest', 'side', 'vertexColors', 'emissiveIntensity', 'bumpScale']) next[key] = old[key];
			next.color.copy(old.color);
			next.emissive.copy(old.emissive);
			next.normalScale.copy(old.normalScale);
			made.set(old, next);
		}
		return made.get(old);
	};
	const colors = [];
	root.traverse(node => {
		if (!node.isMesh) return;
		const { color } = node.geometry.attributes;
		if (color) colors.push({ array: color.array, zero: color.array.every(value => !value), mapped: [].concat(node.material).some(material => material.map) });
		node.material = Array.isArray(node.material) ? node.material.map(convert) : convert(node.material);
	});
	// 언리얼은 안 쓰는 정점 색을 모두 0 으로 적는다. 그대로 곱하면 새까맣다. 다른 메시가 정점 색을 쓰는데 텍스처도 없이 혼자 0 이면 정말 검은 것(눈동자 등)이라 둔다.
	const unused = colors.every(({ zero }) => zero);
	for (const { array, zero, mapped } of colors) if (zero && (unused || mapped)) array.fill(1);
	for (const old of made.keys()) old.dispose();
}

/** 못 찾았거나 읽지 못한 텍스처를 뺀다. 빈 그림이 법선 등으로 쓰이면 음영이 틀어지고, 색으로 쓰이면 새까맣다. */
function dropMissing(root) {
	root.traverse(node => {
		for (const material of [].concat(node.material || [])) {
			for (const [key, value] of Object.entries(material)) {
				if (value?.isTexture && (!value.image || value.image.src === PIXEL)) {
					material[key] = null;
					material.needsUpdate = true;
				}
			}
		}
	});
}

/** FBX 가 가리키는 바깥 텍스처. 이름은 읽어 봐야 알므로 빈 텍스처를 넣어 두고, 모델 옆에서 찾은 그림을 나중에 채운다. */
async function parseFbx(data, manager, urls, warn, readTexture) {
	const images = new TextureLoader(manager);
	const outside = new Map();
	manager.addHandler(/^/, {
		setPath() { },
		load(name) {
			if (/^(blob|data):/.test(name)) return images.load(name);
			const texture = new Texture();
			outside.set(name, [...outside.get(name) || [], texture]);
			return texture;
		},
	});
	manager.itemStart('outside'); // 다 채우기 전에 onLoad 가 불려 빈 텍스처를 빼지 않게 잡아 둔다.
	const root = new FBXLoader(manager).parse(data, '');
	const { onLoad } = manager;
	manager.onLoad = () => {
		dropMissing(root);
		onLoad();
	};
	const names = [...outside.keys()];
	const found = new Set();
	// 한 장씩 읽는다. 한꺼번에 읽으면 큰 텍스처 여러 장이 메모리에 겹쳐 올라간다.
	for (const name of readTexture ? names : []) {
		try {
			const bytes = await readTexture(name);
			if (!bytes) continue;
			const url = textureUrl(name, bytes);
			urls.add(url);
			found.add(name);
			images.load(url, ({ image }) => {
				for (const texture of outside.get(name)) {
					texture.image = image;
					texture.needsUpdate = true;
				}
			});
		} catch (error) {
			console.warn('텍스처 읽기 실패', name, error);
		}
	}
	manager.itemEnd('outside');
	const missing = names.filter(name => !found.has(name));
	if (missing.length) warn(readTexture && `텍스처 ${missing.length}개를 찾지 못했습니다. 모델과 같은 폴더나 textures 폴더에 두면 함께 보입니다`);
	modernize(root);
	if (root.userData.upAxis !== 2) return root;
	// 언리얼·3ds Max 는 Z 가 위쪽이다. 뷰어(Y 가 위쪽)에 맞게 세운다.
	const upright = new Group();
	upright.rotation.x = -Math.PI / 2;
	upright.animations = root.animations;
	return upright.add(root);
}

async function parse(data, name, urls, warn, ready, readTexture) {
	const manager = new LoadingManager();
	manager.onError = () => warn(); manager.onLoad = ready; // onError 는 주소를 넘긴다. 안내 글로 보이지 않게 뺀다.
	manager.setURLModifier(url => {
		if (url.startsWith('blob:')) {
			urls.add(url);
			return url;
		}
		if (/^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i.test(url)) return url;
		warn();
		return PIXEL;
	});
	if (/\.obj$/i.test(name)) return new OBJLoader(manager).parse(new TextDecoder().decode(data));
	if (/\.fbx$/i.test(name)) return parseFbx(data, manager, urls, warn, readTexture);
	if (!/\.glb$/i.test(name) || new DataView(data).getUint32(0, true) !== 0x46546c67) throw Error();
	const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).setDRACOLoader(dracoLoader);
	loader.register(parser => {
		// 휴대폰의 연결 정책을 넓히지 않고 내장 그림만 img로 읽는다.
		parser.textureLoader = new TextureLoader(manager);
		const unsupported = (parser.json.extensionsRequired || []).filter(ext =>
			['KHR_meshopt_compression', 'KHR_texture_basisu'].includes(ext));
		if (unsupported.length) throw new ModelError('지원하지 않는 압축 형식입니다. ' + unsupported.join(', ') + ' 없이 GLB로 내보내 주세요.');
		const { buffers = [], images = [] } = parser.json;
		if (buffers.some(b => b.uri) || images.some(i => i.uri && !/^data:image\//i.test(i.uri))) throw new ModelError('외부 파일을 포함해 GLB로 내보내 주세요.');
		return { name: 'ENSEMBLE_embedded' };
	});
	const result = await loader.parseAsync(data, '');
	result.scene.animations = result.animations;
	return result.scene;
}

// readTexture(이름)은 모델 옆의 텍스처를 ArrayBuffer 로 준다. 없으면 FBX 의 바깥 텍스처는 비워 둔다.
window.ensembleModelViewer = function (host, data, name, onError, onReady, readTexture) {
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
		release(root, renderer);
		renderer?.dispose();
		renderer?.forceContextLoss();
		for (const url of urls) URL.revokeObjectURL(url);
		urls.clear();
	}
	function warn(message) {
		missing = true;
		status.textContent = typeof message === 'string' ? message : '일부 재질을 표시할 수 없습니다. 텍스처를 포함한 GLB 권장';
	}
	async function show() {
		let dirty = true;
		root = await parse(data, name, urls, warn, () => dirty = true, readTexture && (async reference => closed ? undefined : readTexture(reference))); // 닫은 뒤에는 남은 텍스처를 읽지 않는다.
		if (closed) return stop();
		root.updateMatrixWorld(true); // 뼈대로 움직이는 메시는 뼈의 자리까지 맞춘 뒤에야 크기가 맞다.
		const bounds = new Box3().setFromObject(root, true);
		if (bounds.isEmpty()) {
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
