import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'resources',
	title: 'PC 리소스 사용량 · 리소스 제한',
	description: '맨 위에 PC 리소스 사용량을 보이고, 리소스 제한을 켜면 한도에 가까울 때 일감을 순서대로 시작합니다.',
	group: 'device',
	methods: ['getResources', 'setThrottle'],
} satisfies IModuleManifest as IModuleManifest;
