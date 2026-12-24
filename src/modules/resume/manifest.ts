import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'resume',
	title: '멈춘 일 이어 하기',
	description: '사용 한도가 풀리면 멈춘 일을 이어서 하고, 멈춘 세션을 한꺼번에 깨웁니다.',
	group: 'session',
	offNote: '끄면 사용 한도로 멈춘 세션은 한도가 풀려도 직접 메시지를 보내야 이어서 합니다.',
	methods: ['resumeStalled'],
} satisfies IModuleManifest as IModuleManifest;
