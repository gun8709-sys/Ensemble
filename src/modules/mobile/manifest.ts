import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'mobile',
	title: '휴대폰 연결',
	description: '휴대폰에서 앙상블을 보고 지시합니다. NAS 중계와 원격 디버깅도 포함합니다.',
	group: 'device',
	offNote: '끄면 휴대폰에서 이 PC 에 연결할 수 없고, NAS 에서 새 버전도 확인하지 못합니다. 다시 켜려면 PC 에서 켜야 합니다.',
	scope: 'mobile',
	methods: ['getStatus', 'setEnabled', 'setPort', 'beginPairing', 'cancelPairing', 'decidePairing', 'revokeDevice', 'configureRelay', 'configureAdb'],
} satisfies IModuleManifest as IModuleManifest;
