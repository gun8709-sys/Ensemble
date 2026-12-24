import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'usage-routing',
	title: '남은 사용량 따라 고르기',
	description: 'AI 를 말하지 않은 일을 남은 사용량이 많은 AI 에 맡깁니다.',
	group: 'ai',
	offNote: '끄면 빼 둔 AI 설정도 쓰지 않아, 빼 둔 AI 에도 맡깁니다.',
	methods: ['setUsageRouting'],
} satisfies IModuleManifest as IModuleManifest;
