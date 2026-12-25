import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'dispatch',
	title: '알아서 맡기기',
	description: '관리창에 적은 지시를 새 세션에 맡깁니다. 일감 번호나 세션 이름을 말하면 그 세션에 맡깁니다. 작업 폴더 규칙도 여기서 씁니다.',
	group: 'work',
	offNote: '끄면 작업 폴더 규칙과 새 세션의 기본 폴더도 쓰지 않습니다.',
	methods: ['planDispatch', 'dispatch', 'setFolderSettings'],
} satisfies IModuleManifest as IModuleManifest;
