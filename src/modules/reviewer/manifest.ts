import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'reviewer',
	title: '리뷰어 지정',
	description: '세션을 리뷰어로 정해 두고 다른 세션이 일을 마치기 전에 리뷰를 받게 합니다.',
	group: 'work',
	requires: ['bus'],
	affectsAgents: true,
} satisfies IModuleManifest as IModuleManifest;
