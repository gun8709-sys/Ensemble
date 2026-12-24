// 설정 › 휴대폰 연결.

import { Bug, Check, Eye, EyeOff, KeyRound, Radio, Smartphone, Trash2, Wifi } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { type IMobileAdbStatus, type IMobileConnectStatus } from '@core/mobileConnect';
import { encodeQr } from '@core/qrCode';
import { attempt, useStore } from '@ui/lib/store';
import { formatAgo, formatDuration } from '@ui/lib/format';
import { mobile, transport } from '@ui/lib/engine';
import { Chip, IconButton } from '@ui/components/ui';
import { confirmAction } from '@ui/components/Prompt';
import { Section, Toggle } from '@ui/components/settingsParts';
import type { IModuleView } from '../view';

function Qr({ text }: { text: string }) {
	const matrix = useMemo(() => encodeQr(text, 'M'), [text]);
	const size = matrix.length;
	return (
		<svg viewBox={`-2 -2 ${size + 4} ${size + 4}`} className="h-48 w-48 rounded-xl bg-white p-1" shapeRendering="crispEdges">
			{matrix.flatMap((row, y) => row.map((dark, x) => dark ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#111" /> : null))}
		</svg>
	);
}

function MobileSection() {
	const status = useStore(state => state.mobile);
	const [showSecret, setShowSecret] = useState(false);
	const [relay, setRelay] = useState({ host: '', lanHost: '', port: '' });
	useEffect(() => {
		if (status) {
			setRelay({ host: status.relay.host, lanHost: status.relay.lanHost, port: String(status.relay.port || '') });
		}
	}, [status?.relay.host, status?.relay.lanHost, status?.relay.port]);
	const [adbPort, setAdbPort] = useState('');
	useEffect(() => {
		if (status?.adb) {
			setAdbPort(String(status.adb.port));
		}
	}, [status?.adb?.port]);

	if (!transport.local) {
		return null;
	}
	const update = (work: Promise<IMobileConnectStatus>) => void attempt(work, '바꾸지 못했습니다');
	return (
		<Section icon={Smartphone} title="휴대폰 연결" action={status && <Toggle on={status.enabled} onChange={value => update(mobile.setEnabled(value))} label={status.enabled ? '휴대폰 연결 끄기' : '휴대폰 연결 켜기'} />}>
			{!status ? <div className="text-[12px] text-faint">불러오는 중</div> : (
				<div className="space-y-4 text-[12.5px]">
					<div className="flex flex-wrap items-center gap-2">
						<Chip tone={status.running ? 'ok' : status.enabled ? 'warn' : 'plain'}>{status.running ? '듣는 중' : status.enabled ? (status.error ? '다시 여는 중' : '여는 중') : '꺼짐'}</Chip>
						<span className="text-muted">포트 {status.port}</span>
						{status.addresses.map(address => <Chip key={address.host}><Wifi size={11} />{address.kind === 'tailscale' ? 'Tailscale' : '같은 Wi-Fi'} {address.host}</Chip>)}
						{status.error && <span className="text-bad">{status.error}</span>}
					</div>
					{status.approval && (
						<div className="flex items-center gap-3 rounded-xl bg-warn-soft p-3">
							<div className="flex-1">
								<div className="font-medium">{status.approval.device} 이(가) 연결을 청합니다</div>
								<div className="text-muted">휴대폰에 뜬 확인 번호가 <span className="font-mono text-[15px] font-semibold text-fg">{status.approval.confirm}</span> 이면 허용하세요 ({status.approval.seconds}초)</div>
							</div>
							<button type="button" onClick={() => update(mobile.decidePairing(status.approval!.id, false))} className="h-8 rounded-lg px-3 text-muted hover:bg-sunken">거부</button>
							<button type="button" onClick={() => update(mobile.decidePairing(status.approval!.id, true))} className="h-8 rounded-lg bg-accent px-3 font-medium text-white">허용</button>
						</div>
					)}
					<div className="flex flex-wrap items-start gap-4">
						{status.pairing ? (
							<div className="flex items-center gap-4">
								<Qr text={status.pairing.uri} />
								<div className="space-y-1.5">
									<div className="font-medium">휴대폰 앙상블 앱으로 QR 을 찍으세요</div>
									<div className="text-muted">페어링 코드 <span className="font-mono text-[15px] font-semibold tracking-widest text-fg">{status.pairing.code}</span></div>
									<div className="text-faint">{formatDuration(status.pairing.seconds * 1000)} 남음{status.pairing.viaRelay ? ' · 집 밖에서도 됩니다 (NAS 중계)' : ' · 같은 Wi-Fi 에서만'}</div>
									<button type="button" onClick={() => update(mobile.cancelPairing())} className="h-7 rounded-lg px-2 text-muted hover:bg-sunken">그만두기</button>
								</div>
							</div>
						) : (
							<button type="button" disabled={!status.running} onClick={() => update(mobile.beginPairing())} className="h-8 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-50">새 휴대폰 연결</button>
						)}
					</div>
					{status.devices.length > 0 && (
						<div className="space-y-1">
							<div className="text-[11.5px] font-medium text-faint">연결된 기기</div>
							{status.devices.map(device => (
								<div key={device.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sunken">
									<Smartphone size={14} className="text-muted" />
									<span className="font-medium">{device.name}</span>
									<Chip>{device.via === 'relay' ? 'NAS 중계' : '같은 망'}</Chip>
									<span className="flex-1 text-faint">마지막 접속 {formatAgo(device.lastSeen)}</span>
									<IconButton icon={Trash2} tone="danger" label="연결 끊기 (이 기기의 출입권을 버림)" onClick={() => void confirmAction('기기 연결 끊기', `${device.name} 의 연결을 끊을까요? 다시 쓰려면 새로 페어링해야 합니다.`, '끊기', true).then(ok => ok && update(mobile.revokeDevice(device.id)))} />
								</div>
							))}
						</div>
					)}
					<div className="space-y-2 border-t border-line pt-3">
						<div className="flex items-center gap-2">
							<Radio size={14} className="text-muted" />
							<span className="flex-1 font-medium">NAS 중계 (집 밖에서 연결)</span>
							<Chip tone={status.relay.state === '연결됨' ? 'ok' : 'plain'}>{status.relay.state}</Chip>
							<Toggle on={status.relay.enabled} onChange={value => update(mobile.configureRelay({ enabled: value }))} label={status.relay.enabled ? '중계 끄기' : '중계 켜기'} />
						</div>
						{status.relay.error && <div className="text-bad">{status.relay.error}</div>}
						<div className="grid grid-cols-[1fr_1fr_90px] gap-2">
							<input value={relay.host} onChange={event => setRelay({ ...relay, host: event.target.value })} placeholder="밖에서 쓰는 주소 (DDNS)" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
							<input value={relay.lanHost} onChange={event => setRelay({ ...relay, lanHost: event.target.value })} placeholder="NAS 내부 주소" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
							<input value={relay.port} onChange={event => setRelay({ ...relay, port: event.target.value.replace(/\D/g, '') })} placeholder="포트" className="h-8 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
						</div>
						<div className="flex items-center gap-2">
							<span className="text-muted">비밀키</span>
							<span className="selectable flex-1 truncate font-mono text-[11.5px]">{showSecret ? status.relay.secret : '•'.repeat(24)}</span>
							<IconButton icon={showSecret ? EyeOff : Eye} label={showSecret ? '비밀키 가리기' : '비밀키 보기 (NAS 에 옮겨 적을 때)'} onClick={() => setShowSecret(!showSecret)} />
							<IconButton icon={KeyRound} label="비밀키 새로 만들기 (휴대폰은 같은 Wi-Fi 에서 한 번 다시 접속해야 함)" onClick={() => void confirmAction('비밀키 새로 만들기', '새 비밀키를 NAS 에 다시 적어야 하고, 휴대폰은 같은 Wi-Fi 에서 한 번 다시 접속해야 합니다.', '새로 만들기', true).then(ok => ok && update(mobile.configureRelay({ newSecret: true })))} />
							<button type="button" onClick={() => update(mobile.configureRelay({ host: relay.host.trim(), lanHost: relay.lanHost.trim(), port: Number(relay.port) || undefined }))} className="h-8 rounded-lg bg-sunken px-3 hover:bg-line">저장</button>
						</div>
					</div>
					{status.adb && (
						<div className="space-y-2 border-t border-line pt-3">
							<div className="flex items-center gap-2">
								<Bug size={14} className="text-muted" />
								<span className="flex-1 font-medium">휴대폰 원격 디버깅 (ADB)</span>
								{status.adb.enabled && <Chip tone={adbTone(status.adb)}>{adbLabel(status.adb)}</Chip>}
								<Toggle on={status.adb.enabled} onChange={value => update(mobile.configureAdb({ enabled: value }))} label={status.adb.enabled ? '원격 디버깅 끄기' : '원격 디버깅 켜기'} />
							</div>
							<div className="space-y-0.5 text-muted">
								<div>켜면 휴대폰이 앙상블 연결로 붙어 있는 동안 이 PC 에서 <span className="selectable font-mono text-fg">adb connect 127.0.0.1:{status.adb.port}</span> 로 휴대폰에 붙을 수 있습니다.</div>
								<div className="text-faint">휴대폰 앱 설정에서도 켜야 하고, 휴대폰 개발자 옵션의 무선 디버깅이 켜져 있어야 합니다 (이 PC 의 adb 와 adb pair 로 한 번 페어링, 휴대폰은 Wi-Fi 에 붙어 있어야 함. 또는 adb tcpip 5555). NAS 중계로 붙은 adb 를 10분 넘게 놀리면 끊길 수 있으니 그때는 adb connect 를 다시 하세요.</div>
							</div>
							{status.adb.lastError && <div className="text-bad">{status.adb.lastError}</div>}
							<div className="flex items-center gap-2">
								<span className="text-muted">포트</span>
								<input value={adbPort} onChange={event => setAdbPort(event.target.value.replace(/\D/g, ''))} placeholder="47830" className="h-8 w-24 rounded-lg border border-line bg-sunken px-2 outline-none focus:border-accent" />
								<IconButton icon={Check} label="포트 저장" disabled={!adbPort || Number(adbPort) === status.adb.port} onClick={() => update(mobile.configureAdb({ enabled: status.adb.enabled, port: Number(adbPort) }))} />
							</div>
						</div>
					)}
				</div>
			)}
		</Section>
	);
}

/** 원격 디버깅 상태 한 줄: 오류, 사용 중, 휴대폰 대기 중(이름), 휴대폰 없음. */
function adbLabel(adb: IMobileAdbStatus): string {
	if (adb.lastError || !adb.listening) {
		return adb.lastError ? '오류' : '여는 중';
	}
	if (adb.active) {
		return '사용 중';
	}
	return adb.phone ? `휴대폰 대기 중 (${adb.phone.name})` : '휴대폰 없음';
}

function adbTone(adb: IMobileAdbStatus): 'ok' | 'accent' | 'bad' | 'plain' {
	if (adb.lastError) {
		return 'bad';
	}
	return adb.active ? 'accent' : adb.phone ? 'ok' : 'plain';
}

export default { settings: { order: 70, Section: MobileSection } } satisfies IModuleView as IModuleView;
