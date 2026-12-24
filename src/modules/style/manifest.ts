import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'style',
	title: '진행 표시와 말투',
	description: '세션이 진행 상황을 알리는 방식과 말투를 정합니다.',
	group: 'ai',
	affectsAgents: true,
	methods: ['setContextOptimization'],
} satisfies IModuleManifest as IModuleManifest;
