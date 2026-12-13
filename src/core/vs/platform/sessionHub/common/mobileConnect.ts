/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

// 모바일 연결. 휴대폰 앱이 이 PC의 앙상블에 접속하는 길을 연다.
// PC 는 자체 서명 인증서의 HTTPS 서버를 열고, 휴대폰은 페어링 때 받은 인증서 지문으로만 접속한다.
// 집 밖에서는 NAS 중계를 거치며, 중계는 암호화된 바이트만 넘긴다.
// 규약(주소, 페어링, 중계 첫 줄)은 기존 앙상블(Tauri)과 같아 같은 휴대폰 앱과 같은 중계를 그대로 쓴다.

export const IMobileConnectService = createDecorator<IMobileConnectService>('ensembleMobileConnectService');
export const MOBILE_CONNECT_CHANNEL_NAME = 'ensembleMobileConnect';

export const MOBILE_DEFAULT_PORT = 47820;
export const RELAY_DEFAULT_PORT = 47821;

export interface IMobileAddress {
	readonly kind: 'lan' | 'tailscale';
	readonly host: string;
}

export interface IMobileDevice {
	readonly id: string;
	readonly name: string;
	/** 페어링한 길. lan: 같은 Wi-Fi·Tailscale, relay: NAS 중계. */
	readonly via: 'lan' | 'relay';
	readonly created: number;
	readonly lastSeen: number;
}

export interface IMobilePairing {
	readonly code: string;
	/** 남은 시간(초). */
	readonly seconds: number;
	/** QR 에 담는 주소 (ensemble://pair?…). */
	readonly uri: string;
	/** QR 에 NAS 중계 출입권이 들어 있어 집 밖에서도 스캔할 수 있다. */
	readonly viaRelay: boolean;
}

/** NAS 중계로 들어온 페어링 요청. PC 화면에서 허용해야 끝난다. */
export interface IMobileApproval {
	readonly id: string;
	readonly device: string;
	/** 휴대폰 화면에 뜬 4자리 확인 번호. */
	readonly confirm: string;
	readonly seconds: number;
}

export interface IMobileWakeInfo {
	readonly mac: string;
	readonly broadcast: string;
	readonly adapter: string;
	/** 랜카드의 "매직 패킷 웨이크 온" 설정. undefined 면 그 설정이 없다. */
	readonly magic: boolean | undefined;
	readonly shutdownWake: boolean | undefined;
	readonly fastStartup: boolean;
}

export interface IMobileRelayStatus {
	/** 휴대폰이 밖에서 쓰는 주소(DDNS)와 PC 가 쓰는 NAS 내부 주소. */
	readonly host: string;
	readonly lanHost: string;
	readonly port: number;
	readonly enabled: boolean;
	/** NAS 에 옮겨 적을 비밀키. PC 화면에만 보여 준다. */
	readonly secret: string;
	/** 꺼짐, 대기, 등록 중, 연결됨, 재시도 중. */
	readonly state: string;
	readonly error: string | undefined;
	readonly wake: IMobileWakeInfo | undefined;
}

/** 휴대폰 원격 디버깅(ADB 터널): 휴대폰이 앙상블 연결로 붙어 있는 동안 이 PC 의 adb 가 127.0.0.1:<port> 로 휴대폰의 adbd 에 붙는다. */
export const MOBILE_ADB_DEFAULT_PORT = 47830;

export interface IMobileAdbStatus {
	readonly enabled: boolean;
	/** adb 가 붙을 이 PC 의 포트 (127.0.0.1 에서만 연다). */
	readonly port: number;
	readonly listening: boolean;
	/** 지금 터널을 열어 두고 기다리는 휴대폰 (여럿이면 가장 최근에 붙은 것). */
	readonly phone: { readonly deviceId: string; readonly name: string; readonly since: number } | null;
	/** adb 가 휴대폰에 붙어 쓰는 중이다. */
	readonly active: boolean;
	readonly lastError?: string;
}

export interface IMobileAdbOptions {
	readonly enabled: boolean;
	readonly port?: number;
}

export interface IMobileConnectStatus {
	readonly enabled: boolean;
	readonly running: boolean;
	readonly error: string | undefined;
	readonly port: number;
	readonly addresses: readonly IMobileAddress[];
	/** 인증서 지문 (SHA-256, 16진수 64자). */
	readonly fingerprint: string;
	readonly computer: string;
	readonly pairing: IMobilePairing | undefined;
	readonly approval: IMobileApproval | undefined;
	readonly devices: readonly IMobileDevice[];
	readonly relay: IMobileRelayStatus;
	readonly adb: IMobileAdbStatus;
}

export interface IMobileRelayOptions {
	readonly host?: string;
	readonly lanHost?: string;
	readonly port?: number;
	readonly enabled?: boolean;
	/** 비밀키를 새로 만든다. 휴대폰은 같은 Wi-Fi 에서 한 번 다시 접속해야 한다. */
	readonly newSecret?: boolean;
}

export interface IMobileConnectService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeStatus: Event<IMobileConnectStatus>;

	getStatus(): Promise<IMobileConnectStatus>;
	setEnabled(enabled: boolean): Promise<IMobileConnectStatus>;
	setPort(port: number): Promise<IMobileConnectStatus>;
	/** 새 페어링 코드(10분)를 만든다. 앞서 만든 코드와 출입권은 버린다. */
	beginPairing(): Promise<IMobileConnectStatus>;
	cancelPairing(): Promise<IMobileConnectStatus>;
	/** NAS 중계로 들어온 페어링 요청을 허용하거나 거부한다. */
	decidePairing(id: string, approve: boolean): Promise<IMobileConnectStatus>;
	/** 기기 연결을 끊는다. 그 기기의 토큰은 바로 쓸 수 없게 된다. */
	revokeDevice(id: string): Promise<IMobileConnectStatus>;
	configureRelay(options: IMobileRelayOptions): Promise<IMobileConnectStatus>;
	/** 휴대폰 원격 디버깅(ADB 터널)을 켜고 끄거나 포트를 바꾼다. */
	configureAdb(options: IMobileAdbOptions): Promise<IMobileConnectStatus>;
}
