import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'idle-cleanup',
	title: '쉬는 세션 정리',
	description: '오래 쉰 세션을 목록에서 정리합니다. 대화 기록은 남깁니다.',
	group: 'session',
	methods: ['setIdleCleanup'],
} satisfies IModuleManifest as IModuleManifest;
