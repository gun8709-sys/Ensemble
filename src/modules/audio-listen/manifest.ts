import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'audio-listen',
	title: '컴퓨터 소리 듣기',
	description: '사용자가 요청하면 세션이 이 PC의 재생음을 듣거나 크기를 재고, 자작·퍼블릭 도메인 소리는 WAV 파일로 녹음합니다. 마이크는 쓰지 않지만 알림과 통화가 섞일 수 있고, Codex 가 들은 소리는 대화 기록 파일에 남습니다. 청취 도구가 없는 PC에서는 아무 일도 하지 않습니다.',
	group: 'session',
	offNote: '새 대화에는 알리지 않고, 이미 안내한 대화에는 다음 글을 보낼 때 쓰지 말라고 알립니다. 도구와 저장한 파일은 그대로 둡니다.',
	affectsAgents: true,
} satisfies IModuleManifest as IModuleManifest;
