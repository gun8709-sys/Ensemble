import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'data-cleanup',
	title: '테스트 데이터 정리',
	description: '쓰지 않는 테스트 데이터와 부산물을 정리할 담당 세션을 만듭니다.',
	group: 'session',
	methods: ['startCleanup'],
} satisfies IModuleManifest as IModuleManifest;
