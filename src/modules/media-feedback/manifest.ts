import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'media-feedback',
	title: '그림에 표시해 피드백',
	description: '그림·영상·3D 모델 위에 표시를 그려 세션에 보냅니다.',
	group: 'view',
} satisfies IModuleManifest as IModuleManifest;
