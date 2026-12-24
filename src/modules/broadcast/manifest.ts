import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'broadcast',
	title: '여러 세션에 지시',
	description: '고른 여러 세션에 같은 지시를 한꺼번에 보냅니다.',
	group: 'work',
	methods: ['broadcast'],
} satisfies IModuleManifest as IModuleManifest;
