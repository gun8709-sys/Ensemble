import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'duty',
	title: '일감 챙기기',
	description: '남은 단계가 있는데 쉬는 세션을 다시 부르고, 보고를 마친 일감을 검토로 옮깁니다.',
	group: 'session',
	affectsAgents: true,
} satisfies IModuleManifest as IModuleManifest;
