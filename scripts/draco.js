// GLTFLoader 의 draco 해제기. three 의 DRACOLoader 는 blob 워커와 WebAssembly 를 쓰는데 화면의 연결 정책이 막아, 순수 자바스크립트 해제기를 그 자리에서 돌린다.
import { BufferAttribute, BufferGeometry } from 'three';
import DracoDecoderModule from 'three/addons/libs/draco/gltf/draco_decoder.js';

let ready;
/** 해제기는 Promise 처럼 생겨서(then) 감싸 넘긴다. 처음 쓸 때만 만든다. */
const load = () => ready ??= new Promise(resolve => DracoDecoderModule({ onModuleLoaded: draco => resolve({ draco }) }));

const TYPES = {
	Float32Array: [Float32Array, 'DT_FLOAT32'],
	Int8Array: [Int8Array, 'DT_INT8'],
	Int16Array: [Int16Array, 'DT_INT16'],
	Int32Array: [Int32Array, 'DT_INT32'],
	Uint8Array: [Uint8Array, 'DT_UINT8'],
	Uint16Array: [Uint16Array, 'DT_UINT16'],
	Uint32Array: [Uint32Array, 'DT_UINT32'],
};

function decode(draco, bytes, attributeIds, attributeTypes) {
	const decoder = new draco.Decoder();
	const mesh = new draco.Mesh();
	/** 해제기의 메모리에 쓰게 한 뒤 복사해 온다. */
	const read = (ArrayType, length, write) => {
		const size = length * ArrayType.BYTES_PER_ELEMENT;
		const ptr = draco._malloc(size);
		try {
			write(size, ptr);
			return new ArrayType(draco.HEAPF32.buffer, ptr, length).slice();
		} finally {
			draco._free(ptr);
		}
	};
	try {
		if (decoder.GetEncodedGeometryType(bytes) !== draco.TRIANGULAR_MESH) throw new Error('메시가 아닌 draco 자료입니다.');
		const status = decoder.DecodeArrayToMesh(bytes, bytes.byteLength, mesh);
		if (!status.ok() || !mesh.ptr) throw new Error('draco 해제 실패: ' + status.error_msg());
		const geometry = new BufferGeometry();
		for (const [name, id] of Object.entries(attributeIds)) {
			const attribute = decoder.GetAttributeByUniqueId(mesh, id);
			const [ArrayType, dataType] = TYPES[attributeTypes[name]];
			const itemSize = attribute.num_components();
			const array = read(ArrayType, mesh.num_points() * itemSize, (size, ptr) =>
				decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco[dataType], size, ptr));
			geometry.setAttribute(name, new BufferAttribute(array, itemSize));
		}
		geometry.setIndex(new BufferAttribute(read(Uint32Array, mesh.num_faces() * 3, (size, ptr) =>
			decoder.GetTrianglesUInt32Array(mesh, size, ptr)), 1));
		return geometry;
	} finally {
		draco.destroy(mesh);
		draco.destroy(decoder);
	}
}

export const dracoLoader = {
	preload() { },
	decodeDracoFile(buffer, onLoad, attributeIds, attributeTypes, _colorSpace, onError) {
		load().then(({ draco }) => onLoad(decode(draco, new Int8Array(buffer), attributeIds, attributeTypes))).catch(onError);
	},
};
