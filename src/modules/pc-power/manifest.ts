import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'pc-power',
	title: '휴대폰에서 PC 전원',
	description: '휴대폰 메뉴에서 이 PC 를 끄거나 절전·다시 켜기를 합니다.',
	group: 'device',
	requires: ['mobile'],
} satisfies IModuleManifest as IModuleManifest;
