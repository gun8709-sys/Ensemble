import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'quick-answer',
	title: '바로 답 받기',
	description: '하던 일을 멈추지 않고 대화의 사본에서 바로 답을 받습니다.',
	group: 'work',
	methods: ['askNow'],
} satisfies IModuleManifest as IModuleManifest;
