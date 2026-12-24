import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'bus',
	title: '세션 버스',
	description: '같은 PC 의 다른 세션과 메시지를 주고받고, 세션이 지금 하는 일을 알립니다.',
	group: 'session',
	offNote: '끄면 세션이 하는 일과 단계를 관리창에 알리지 못합니다.',
	affectsAgents: true,
	methods: ['startBus', 'stopBus'],
} satisfies IModuleManifest as IModuleManifest;
