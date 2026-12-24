import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'auto-compact',
	title: '대화 자동 압축',
	description: '대화가 정한 크기를 넘으면 앞 대화를 요약합니다.',
	group: 'session',
	affectsAgents: true,
} satisfies IModuleManifest as IModuleManifest;
