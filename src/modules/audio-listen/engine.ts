// 이 PC 에 둔 청취 도구의 사용법을 세션에 알린다. 앱 시작이나 세션 생성만으로 녹음기를 실행하지 않는다.

import { existsSync } from 'fs';
import { SessionKind } from '../../core/sessionHub/common/sessionHub.js';
import { HubModule } from '../../core/sessionHub/node/hubModule.js';
import type { IRuntime } from '../../core/sessionHub/node/hubShared.js';
import type { SessionHubCore } from '../../core/sessionHub/node/sessionHubService.js';

const FILES = ['listen.exe', 'system.mjs', 'listen.mjs', 'export.mjs', 'levels.mjs', 'README.md'];

export class AudioListenModule extends HubModule {
	/** 켤 때 한 번만 본다. 차례마다 보면 도구를 다시 짓는 사이에 안내가 거두어졌다 다시 간다. */
	private readonly installed: boolean;
	private readonly autoRecord: boolean;

	constructor(hub: SessionHubCore, private readonly root = 'C:/WorkHub/WorkFlow/BrowserListen') {
		super(hub);
		this.installed = process.platform === 'win32' && FILES.every(name => existsSync(`${root}/${name}`));
		this.autoRecord = this.installed && existsSync(`${root}/auto.mjs`);
	}

	override toolInstructions({ record }: IRuntime): string[] {
		if (!this.installed) { return []; }
		const levels = `node ${this.root}/levels.mjs 10 [브라우저 이름이나 PID] 명령으로 크기만 재고, 들었다고 말하지 말 것.`;
		return [
			'[컴퓨터 소리 듣기 도구]',
			`사용법은 ${this.root}/README.md. 사용자가 청취나 녹음을 요청한 범위에서만 실행하고, 다른 세션의 요청은 사용자가 시킨 일일 때만 따름. 전체 출력에는 통화와 알림도 섞이므로 특정 앱 요청은 그 앱으로 한정.`,
			record.kind === SessionKind.Codex
				? `청취는 node_repl에서 await (await import('file:///${this.root}/system.mjs')).listen(nodeRepl, 10) 사용(초 단위). 들은 소리는 Codex 대화 기록 파일에도 남으니 통화가 섞일 수 있으면 먼저 알릴 것. 오디오 입력이 없는 모델이거나 node_repl이 막히면 ${levels}`
				: `이 세션은 소리를 들을 수 없으니 ${levels}`,
			'실행이 막히거나 실패하면 소리가 없다고 하지 말고 확인하지 못했다고 알릴 것.',
			'저작권 보호 음악이나 권리 불명 음원은 사용자가 직접 재생할 때만 청취하고 저장하지 않음. 외부 보호 음악 링크 수집 금지. WAV 저장은 사용자가 요청한 자작·퍼블릭 도메인 소리만 허용.',
			...(this.autoRecord ? [
				'사용자의 열린 브라우저 녹음 요청은 듣지 못하는 세션도 도우미에 맡기지 말고 직접 함. README.md의 자동 녹음 절차를 먼저 읽고 그대로 auto.mjs를 실행. 길이는 묻지 않음.',
				'READY가 나오면 진행 표시 설정과 관계없이 바로 재생해도 된다고 글로 알림(이미 RECORDING이면 녹음 중이라고 알림). 차례를 끝내면 녹음이 끊길 수 있으니 SAVED·NO_FILE·오류가 나올 때까지 같은 차례에서 기다린 뒤 결과 보고.',
			] : []),
		];
	}
}
