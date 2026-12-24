import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'work-folders',
	title: '시험·리뷰 폴더',
	description: '세션이 만드는 시험 자료와 리뷰 자료를 이름 붙인 폴더에 따로 모아, 나중에 폴더째 지우기 쉽게 합니다.',
	group: 'session',
	offNote: '끄면 시험·리뷰 자료를 세션마다 작업 폴더나 임시 폴더에 흩어 둘 수 있습니다. 이미 모은 폴더는 그대로 둡니다.',
	affectsAgents: true,
} satisfies IModuleManifest as IModuleManifest;
