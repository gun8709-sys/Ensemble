import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'desktop-notice',
	title: '바탕 화면 알림',
	description: '창을 보고 있지 않을 때 완료 보고와 질문을 Windows 알림으로 알립니다.',
	group: 'view',
} satisfies IModuleManifest as IModuleManifest;
