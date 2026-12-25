import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'model-viewer',
	title: '3D 모델 보기',
	description: '3D 모델(glb·fbx·obj)을 돌려 봅니다. 보고와 대화의 파일을 누르거나, 창에 끌어 놓거나, 관리창의 상자 단추로 골라 엽니다.',
	group: 'view',
	offNote: 'PC 화면에서만 꺼지고, 휴대폰에서는 그대로 볼 수 있습니다.',
	methods: ['readModelFile', 'readModelTexture'],
} satisfies IModuleManifest as IModuleManifest;
