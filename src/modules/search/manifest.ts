import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'search',
	title: '일감 대화 검색',
	description: '일감을 한 모든 세션과 도우미의 대화에서 찾습니다.',
	group: 'view',
	methods: ['searchConversations'],
} satisfies IModuleManifest as IModuleManifest;
