import type { IModuleManifest } from '../../core/sessionHub/common/modules.js';

export default {
	id: 'cli-update',
	title: 'AI CLI 업데이트',
	description: 'Claude·Codex CLI 를 조건에 맞춰 새 버전으로 올립니다.',
	group: 'ai',
	methods: ['setCliUpdatePolicy', 'updateCliNow'],
} satisfies IModuleManifest as IModuleManifest;
