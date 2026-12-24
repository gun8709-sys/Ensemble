import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'update',
	title: '앙상블 업데이트',
	description: 'NAS 와 개발 폴더에서 새 버전을 받아 적용합니다.',
	group: 'device',
	offNote: '끄면 새 버전을 받지 않고, 휴대폰의 «PC 앙상블 다시 시작» 단추도 사라집니다.',
	scope: 'update',
	methods: ['getStatus', 'check', 'apply'],
} satisfies IModuleManifest as IModuleManifest;
