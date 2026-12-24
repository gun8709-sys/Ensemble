import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'economy',
	title: '긴축재정 · 일괄 변경',
	description: '모든 세션의 모델과 생각 깊이를 임시로 낮추거나 한꺼번에 바꿉니다.',
	group: 'ai',
	affectsAgents: true,
	methods: ['setEconomy', 'applyBulkSettings'],
} satisfies IModuleManifest as IModuleManifest;
