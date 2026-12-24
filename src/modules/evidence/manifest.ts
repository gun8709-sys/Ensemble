import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'evidence',
	title: '결과 화면 받기',
	description: '완료 보고에 결과 화면이 없으면 한 번 더 달라고 합니다.',
	group: 'session',
} satisfies IModuleManifest as IModuleManifest;
