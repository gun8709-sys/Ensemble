import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'helpers',
	title: '도우미 세션',
	description: '세션이 일을 나눠 도우미 세션에 맡기고 결과를 합칩니다.',
	group: 'work',
	requires: ['bus'],
	affectsAgents: true,
	methods: ['helperHistoryCleanup'],
} satisfies IModuleManifest as IModuleManifest;
