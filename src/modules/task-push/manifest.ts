import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'task-push',
	title: '완료까지 하기 · 빨리 진행',
	description: '멈춘 일감을 끝까지 하라고 하거나, 하는 일을 서두르라고 시킵니다.',
	group: 'work',
	methods: ['finishTask', 'hurryTask', 'hurry'],
} satisfies IModuleManifest as IModuleManifest;
