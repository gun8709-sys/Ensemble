import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'progress-report',
	title: '진행 보고 받기',
	description: '일감이 어디까지 왔는지 담당 세션의 대화 사본에 물어 보고받습니다.',
	group: 'work',
	requires: ['quick-answer'],
	methods: ['requestReport'],
} satisfies IModuleManifest as IModuleManifest;
