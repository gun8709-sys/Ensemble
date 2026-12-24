import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'model-viewer',
	title: '3D 모델 보기',
	description: '보고와 대화에 붙은 3D 모델(glb·fbx·obj)을 돌려 봅니다.',
	group: 'view',
	offNote: 'PC 화면에서만 꺼지고, 휴대폰에서는 그대로 볼 수 있습니다.',
	methods: ['readModelFile'],
} satisfies IModuleManifest as IModuleManifest;
