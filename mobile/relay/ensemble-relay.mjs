// Ensemble NAS 중계 서버.
// 휴대폰 ↔ (이 중계) ↔ PC 사이의 TCP 바이트를 그대로 넘긴다. 내용은 PC가 끝단인 TLS(휴대폰이 PC 인증서 지문을 고정)라
// 이 서버는 읽거나 바꿀 수 없다. 이 서버가 하는 일은 "누가 들어올 수 있는가"를 거르는 것뿐이다.
//
// 모든 연결은 첫 줄(512바이트 이하, 5초 안)로 자기소개를 한다.
//   PC 제어:   ENS1 CTRL  <pcId> <ts> <nonce> <mac>            mac = HMAC(secret, "ctrl|pcId|ts|nonce")
//              중계 응답: "OK <HMAC(secret, "ok|pcId|nonce")>" — PC는 이 값으로 진짜 중계인지 확인한다.
//              시각만 틀리면(서명은 맞음) "ERR TIME <중계 시각>"을 보내고 닫는다.
//   PC 데이터: ENS1 DATA  <pcId> <connId> <ts> <nonce> <mac>   mac = HMAC(secret, "data|pcId|connId|ts|nonce")
//   휴대폰:    ENS1 PHONE <pcId> <deviceId> <ts> <nonce> <mac> mac = HMAC(deviceKey, "phone|pcId|deviceId|ts|nonce")
//              deviceKey = hex(HMAC(secret, "device|pcId|deviceId")) — PC가 페어링 때 그 휴대폰에만 알려 준다.
//              (deviceKey는 16진수 문자열 그대로를 HMAC 키 바이트로 쓴다.)
//   앱 받기:   ENS1 PAPK  <pcId> <deviceId> <ts> <nonce> <mac>  mac = HMAC(deviceKey, "papk|pcId|deviceId|ts|nonce")
//              그 뒤는 업데이트 배포(UPD)와 같다(RELEASE … / GET android / FILE …). 휴대폰은 android 파일만 받는다.
//   화면 패치: ENS1 PPAT  <pcId> <deviceId> <ts> <nonce> <mac>  mac = HMAC(deviceKey, "ppat|pcId|deviceId|ts|nonce")
//              updates/mobile/mobile.json(빌드 PC가 휴대폰 화면 패치 키로 서명)을 RELEASE로 보내고, GET patch|shell 로 파일을 준다.
//              휴대폰 앱은 패치를 받아 다시 설치하지 않고 화면을 바꾼다. 서명 확인은 앱이 앱 안의 공개키로 한다.
//   PC 패치:   ENS1 CPAT  <pcId> <ts> <nonce> <mac>             mac = HMAC(secret, "cpat|pcId|ts|nonce")
//              등록된 PC만. updates/pc/pc.json(빌드 PC가 PC 패치 키로 서명)을 RELEASE로 보내고, GET patch 로 파일을 준다.
//              PC 앱은 패치를 받아 두었다가 다음 시작 때 새 코드를 쓴다. 서명 확인은 PC 앱이 앱 안의 공개키로 한다.
//   PC 켜기:   ENS1 WAKE  <pcId> <deviceId> <ts> <nonce> <mac>  mac = HMAC(deviceKey, "wake|pcId|deviceId|ts|nonce")
//              중계 응답: "OK"(매직 패킷 보냄) / "ON"(이미 켜져 있음) / "WAIT"(방금 보냄) / "ERR NOMAC"(켜기 정보 없음)
//              PC가 꺼져 있을 때 쓰므로, PC가 켜져 있을 때 알려 준 랜카드 주소와 허용 기기 목록을 data/wake.json에 저장해 둔다.
// ts는 유닉스 초(±120초), nonce는 한 번만 쓸 수 있다. 제어 연결 위에서는 PC→중계 "ALLOW id,id", "PING", "WAKE <mac,mac> [<브로드캐스트 주소>]",
// 중계→PC "OPEN <connId>", "PONG"을 한 줄씩 주고받는다.
// PC마다 자기 비밀키를 쓴다(비밀키 파일에 PC 한 대당 한 줄). 포트 하나로 여러 PC를 받고, 각 휴대폰은 자기가 페어링한 PC에만 붙는다.
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import dgram from 'node:dgram';

const WINDOW_SECONDS = 120;
const HELLO_TIMEOUT_MS = 5000;
const OPEN_TIMEOUT_MS = 10000;
const IDLE_MS = 10 * 60 * 1000;
const MAX_LINE = 512;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const BAN_AFTER = 10;
const BAN_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10000;
const MAX_PENDING = 64;
const MAX_PENDING_PER_DEVICE = 8;
const MAX_PER_DEVICE = 24;
const MAX_HELLO_PER_IP = 20;
const MAX_CONNECTIONS = 512;
const MAX_UNAUTHENTICATED = 256;
const MAX_PCS = 16;
const MAX_REGISTRATIONS_PER_HOUR = 6;
const MAX_CONCURRENT_REGISTRATIONS = 4;
const MAX_SECRET_LINES = 64;
const WAKE_GAP_MS = 5000;
const MAX_WAKE_MACS = 4;
const MAX_APK_DOWNLOADS = 8;                    // 휴대폰 앱 받기 동시 상한(전체)
const APK_DOWNLOAD_MS = 10 * 60 * 1000;         // 한 번 받기 최대 시간
const MAX_PATCH_DOWNLOADS = 16;                 // 화면 패치 받기 동시 상한(전체)
const PATCH_GAP_MS = 3000;                      // 한 기기가 패치를 다시 확인할 수 있는 간격
const WAKE_STALE_MS = 30 * 24 * 3600 * 1000;    // 이보다 오래 연결이 없던 PC의 저장된 허용 목록은 쓰지 않는다

/** 매직 패킷: FF 6바이트 + 랜카드 주소 16번. mac은 16진수 12자. */
export function magicPacket(mac) {
  const hw = Buffer.from(mac, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(hw)]);
}
/** 집 네트워크(사설 IPv4)의 브로드캐스트 주소만 받는다. */
const privateV4 = ip => net.isIPv4(ip || '') && isLan(ip) && !ip.startsWith('127.');
/** host 네트워크라 NAS가 붙은 집 네트워크로 나간다. 255.255.255.255와 PC가 알려 준 그 네트워크의 브로드캐스트 주소로, 포트 9·7에 보낸다. */
export function sendMagic({macs, net: broadcast}, log = () => {}) {
  const socket = dgram.createSocket('udp4');
  socket.on('error', error => { log(`매직 패킷 오류: ${error.message}`); socket.close(); });
  socket.bind(() => {
    socket.setBroadcast(true);
    const targets = ['255.255.255.255', ...(privateV4(broadcast) ? [broadcast] : [])];
    let left = 0;
    for (const mac of macs) for (const address of targets) for (const port of [9, 7]) { left += 1; socket.send(magicPacket(mac), port, address, () => { if (--left === 0) socket.close(); }); }
  });
}

/** NAS의 기본 게이트웨이(공유기) 주소. host 네트워크라 /proc/net/route가 NAS의 것이다. 읽지 못하면 빈 목록. */
export function defaultGateways() {
  try {
    return fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1).map(line => line.trim().split(/\s+/))
      .filter(cols => cols[1] === '00000000' && /^[0-9A-F]{8}$/i.test(cols[2] || ''))
      .map(cols => cols[2].match(/../g).reverse().map(h => parseInt(h, 16)).join('.'));
  } catch { return []; }
}

export const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');
export const deviceKey = (secret, pcId, deviceId) => hmac(secret, `device|${pcId}|${deviceId}`);
/** 중계에서 쓰는 PC ID. 비밀키에서 만들기 때문에 그 비밀키가 없으면 이 ID를 쓸 수 없다(다른 PC가 먼저 차지하지 못함). */
export const relayId = secret => hmac(secret, 'relay-id').slice(0, 32);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const id = /^[A-Za-z0-9_-]{1,80}$/;

/** 차단 단위: IPv4는 주소 그대로, IPv6는 /64. 사설·루프백·Docker 게이트웨이 주소는 null(차단하지 않음 — 실제 상대가 안 보이므로). */
export function blockKey(address = '') {
  const ip = address.replace(/^::ffff:/i, '');
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return null;
    return ip;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return null;
    const full = lower.includes('::') ? (() => { const [h, t] = lower.split('::'); const head = h ? h.split(':') : [], tail = t ? t.split(':') : []; return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]; })() : lower.split(':');
    return full.slice(0, 4).join(':') + '::/64';
  }
  return null;
}

/**
 * secret: PC 한 대의 비밀키(문자열) 또는 PC마다 다른 비밀키 목록(배열). 포트 하나로 여러 PC를 받는다.
 * 각 PC의 ID는 그 PC 비밀키에서 만든다(relayId). 그래서 ID와 비밀키가 1:1이고, 다른 PC가 그 ID를 차지할 수 없다.
 * 휴대폰 키·데이터 연결·OK 서명도 그 PC의 비밀키로만 만든다. 그래서 PC끼리 서로의 휴대폰·연결에 손댈 수 없다.
 * 잘못된 줄·중복은 로그만 남기고 건너뛴다(한 줄 실수로 모든 PC가 멈추지 않게). 쓸 수 있는 키가 하나도 없을 때만 오류.
 */
export function createRelay({secret = [], store = null, retire = null, updates = null, wakeFile = null, wake: wakeSend = sendMagic, gateways = defaultGateways, log = () => {}, now = () => Date.now()}) {
  const registrations = [];   // 최근 한 시간 자동 등록 시각
  let registering = 0;        // 진행 중인 등록 수
  const owners = new Map();   // pcId(relayId) → 그 PC의 비밀키
  for (const raw of Array.isArray(secret) ? secret : [secret]) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (s.length < 32) { log('비밀키 줄 건너뜀: 32자 미만'); continue; }
    if (owners.has(relayId(s))) { log('비밀키 줄 건너뜀: 중복'); continue; }
    owners.set(relayId(s), s);
  }
  // 자동 등록을 쓰면(store가 있으면) 처음엔 비어 있어도 된다.
  if (!owners.size && !store) throw new Error('RELAY_SECRET는 32자 이상이어야 합니다.');
  const pcs = new Map();      // pcId → {socket, allow:Set, secret}
  const pending = new Map();  // connId → {phone, rest, timer, pcId, deviceId}
  const active = new Map();   // pcId|deviceId → 열린 휴대폰 연결 수
  const nonces = new Map();   // nonce → 만료 시각
  const failures = new Map(); // 차단 단위 → {count, first, until}
  const hellos = new Map();   // 차단 단위 → 자기소개 중인 연결 수
  let unauthenticated = 0;    // 자기소개 중인 연결 전체 수
  // PC 켜기 정보: pcId → {macs, net, allow}. PC가 꺼져 있을 때도 쓰므로 파일에 남긴다(PC 비밀키는 넣지 않음).
  const wakes = new Map();
  const lastWake = new Map();
  try { if (wakeFile && fs.existsSync(wakeFile)) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(wakeFile, 'utf8')))) if (Array.isArray(v?.macs) && Array.isArray(v?.allow)) wakes.set(k, {macs: v.macs.filter(m => /^[0-9a-f]{12}$/.test(m)).slice(0, MAX_WAKE_MACS), net: typeof v.net === 'string' ? v.net : '', allow: v.allow.filter(x => id.test(x)), seen: Number(v.seen) || 0}); } catch (error) { log(`켜기 정보를 읽지 못했습니다: ${error.message}`); }
  const saveWakes = () => {
    if (!wakeFile) return;
    try { const temp = `${wakeFile}.tmp`; fs.writeFileSync(temp, JSON.stringify(Object.fromEntries([...wakes].filter(([k]) => owners.has(k)))), {mode: 0o600}); fs.renameSync(temp, wakeFile); } catch (error) { log(`켜기 정보 저장 실패: ${error.message}`); }
  };
  /** 이 PC가 허용한 휴대폰인지: 켜져 있으면 지금 목록, 꺼져 있으면 저장해 둔 목록. 페어링 출입권(pair-)은 안 된다. */
  const allowedPhone = (pcId, deviceId) => {
    if (deviceId.startsWith('pair-')) return false;
    if (pcs.get(pcId)?.allow.has(deviceId)) return true;
    const saved = wakes.get(pcId);
    return !!saved?.allow.includes(deviceId) && now() - (saved.seen || 0) < WAKE_STALE_MS;
  };
  const lastApk = new Map(), apkActive = new Set();
  const lastPatch = new Map(), patchActive = new Set();
  /** 켜기 정보를 고친다. 페어링용 일회용 출입권(pair-)은 켜기 허용에 넣지 않는다. 바뀐 경우만 저장한다. */
  const noteWake = (pcId, change) => {
    const before = wakes.get(pcId) || {macs: [], net: '', allow: []};
    const after = {...before, ...change, seen: now()};
    after.allow = after.allow.filter(x => !x.startsWith('pair-')).sort();
    // 허용 기기 목록은 랜카드 주소가 없어도 저장한다(PC가 꺼져 있을 때 휴대폰이 새 앱을 받을 때도 쓴다).
    // 마지막 연결 시각(seen)은 하루에 한 번만 저장해 파일을 자주 쓰지 않는다.
    const changed = JSON.stringify({...before, seen: 0}) !== JSON.stringify({...after, seen: 0}) || now() - (before.seen || 0) > 86400000;
    wakes.set(pcId, after);
    if (changed) saveWakes();
  };

  const prune = (map, expired) => { for (const [k, v] of map) if (expired(v)) map.delete(k); while (map.size > MAX_TRACKED) map.delete(map.keys().next().value); };
  const banned = key => { const f = key && failures.get(key); return !!f && f.until > now(); };
  const fail = (socket, why, count = true) => {
    const key = blockKey(socket.remoteAddress);
    if (count && key) {
      let f = failures.get(key);
      if (!f || now() - f.first > FAIL_WINDOW_MS) f = {count: 0, first: now(), until: 0};
      f.count += 1;
      if (f.count >= BAN_AFTER) { f.until = now() + BAN_MS; f.count = 0; f.first = now(); log(`차단 ${key} (${BAN_MS / 60000}분)`); }
      failures.set(key, f);
      if (failures.size > MAX_TRACKED / 2) prune(failures, v => v.until < now() && now() - v.first > FAIL_WINDOW_MS);
    }
    log(`거부 ${socket.remoteAddress || '?'}: ${why}`);
    socket.destroy();
  };
  /** 시각 창 안이고 처음 보는 nonce인지. 'time'은 시각만 벗어난 경우. */
  const fresh = (ts, nonce) => {
    const t = Number(ts) * 1000;
    if (!Number.isFinite(t) || Math.abs(now() - t) > WINDOW_SECONDS * 1000) return 'time';
    if (!/^[A-Za-z0-9]{16,64}$/.test(nonce || '') || nonces.has(nonce)) return false;
    if (nonces.size > 1000) prune(nonces, until => until < now());
    nonces.set(nonce, now() + WINDOW_SECONDS * 2000);
    return true;
  };
  const guard = socket => { socket.setKeepAlive(true, 30000); socket.setTimeout(IDLE_MS, () => socket.destroy()); };
  const splice = (a, b, rest) => {
    guard(a); guard(b);
    if (rest?.length) b.write(rest);
    a.pipe(b); b.pipe(a);
    const close = () => { a.destroy(); b.destroy(); };
    a.on('error', close); b.on('error', close); a.on('close', close); b.on('close', close);
  };

  function control(socket, pcId, nonce, own) {
    const old = pcs.get(pcId);
    if (old) old.socket.destroy();
    const pc = {socket, allow: new Set(), secret: own};
    pcs.set(pcId, pc);
    socket.setKeepAlive(true, 30000);
    socket.setTimeout(120000, () => socket.destroy()); // PC는 25초마다 PING을 보낸다
    socket.write(`OK ${hmac(own, `ok|${pcId}|${nonce}`)}\n`);
    log(`PC 연결 ${pcId}`);
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 64 * 1024) { socket.destroy(); return; }
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
        if (line === 'PING') socket.write('PONG\n');
        else if (line.startsWith('ALLOW')) { pc.allow = new Set(line.slice(5).trim().split(',').filter(x => id.test(x))); noteWake(pcId, {allow: [...pc.allow]}); }
        else if (line.startsWith('WAKE')) {
          const [macs = '', broadcast = ''] = line.slice(4).trim().split(' ');
          const list = [...new Set(macs.toLowerCase().replace(/[-:]/g, '').split(',').filter(m => /^[0-9a-f]{12}$/.test(m) && m !== '000000000000' && m !== 'ffffffffffff'))].slice(0, MAX_WAKE_MACS);
          noteWake(pcId, {macs: list, net: privateV4(broadcast) ? broadcast : ''});
        }
      }
    });
    const gone = () => { if (pcs.get(pcId) === pc) { pcs.delete(pcId); log(`PC 끊김 ${pcId}`); } };
    socket.on('close', gone); socket.on('error', gone);
  }

  function phone(socket, rest, pcId, deviceId) {
    const pc = pcs.get(pcId);
    if (!pc) { socket.destroy(); return; }
    const key = `${pcId}|${deviceId}`;
    const waiting = [...pending.values()].filter(p => p.pcId === pcId && p.deviceId === deviceId).length;
    if ((active.get(key) || 0) >= MAX_PER_DEVICE || waiting >= MAX_PENDING_PER_DEVICE || pending.size >= MAX_PENDING) { socket.destroy(); return; }
    const connId = crypto.randomBytes(16).toString('hex');
    const timer = setTimeout(() => { pending.delete(connId); socket.destroy(); }, OPEN_TIMEOUT_MS);
    pending.set(connId, {phone: socket, rest, timer, pcId, deviceId});
    socket.on('close', () => { const p = pending.get(connId); if (p) { clearTimeout(p.timer); pending.delete(connId); } });
    pc.socket.write(`OPEN ${connId}\n`);
  }

  function data(socket, rest, pcId, connId) {
    const p = pending.get(connId);
    if (!p || p.pcId !== pcId) { socket.destroy(); return; }
    pending.delete(connId); clearTimeout(p.timer);
    const key = `${p.pcId}|${p.deviceId}`;
    active.set(key, (active.get(key) || 0) + 1);
    let counted = true;
    const release = () => { if (counted) { counted = false; const left = (active.get(key) || 1) - 1; if (left > 0) active.set(key, left); else active.delete(key); } };
    p.phone.on('close', release); socket.on('close', release);
    if (rest?.length) p.phone.write(rest);
    splice(p.phone, socket, p.rest);
    p.phone.resume();
  }

  function hello(socket) {
    const key = blockKey(socket.remoteAddress);
    if (banned(key)) { socket.destroy(); return; }
    if (key) {
      const n = (hellos.get(key) || 0) + 1;
      if (n > MAX_HELLO_PER_IP) { socket.destroy(); return; }
      hellos.set(key, n);
    }
    // 자기소개 중인 연결 전체 수에도 상한을 둬, 느린 연결이 인증된 PC·휴대폰 몫까지 차지하지 못하게 한다.
    if (unauthenticated >= MAX_UNAUTHENTICATED) { if (key) { const n = (hellos.get(key) || 1) - 1; if (n > 0) hellos.set(key, n); else hellos.delete(key); } socket.destroy(); return; }
    unauthenticated += 1;
    let done = false;
    const finish = () => { if (done) return; done = true; unauthenticated -= 1; if (key) { const n = (hellos.get(key) || 1) - 1; if (n > 0) hellos.set(key, n); else hellos.delete(key); } };
    socket.on('close', finish);
    let head = Buffer.alloc(0);
    const timer = setTimeout(() => { finish(); fail(socket, '자기소개 시간 초과'); }, HELLO_TIMEOUT_MS);
    const onData = chunk => {
      head = Buffer.concat([head, chunk]);
      const at = head.indexOf(10);
      if (at < 0) { if (head.length > MAX_LINE) { clearTimeout(timer); socket.off('data', onData); finish(); fail(socket, '첫 줄이 너무 김'); } return; }
      clearTimeout(timer); socket.off('data', onData); socket.pause(); finish();
      const line = head.subarray(0, at).toString('utf8').trim(), rest = head.subarray(at + 1);
      const [magic, kind, a, b, c, d, e] = line.split(' ');
      if (magic !== 'ENS1') return fail(socket, '알 수 없는 연결');
      if (kind === 'REG') return register(socket, rest, a);
      if (kind === 'UPD') {
        // 업데이트 받기: 등록된 PC만(자기 비밀키 서명). 파일·버전 정보의 진위는 PC가 앱에 든 공개키로 다시 확인한다.
        const [pcId, ts, nonce, mac] = [a, b, c, d];
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        if (!own || !same(mac, hmac(own, `upd|${pcId}|${ts}|${nonce}`))) return fail(socket, '업데이트 인증 실패');
        if (fresh(ts, nonce) !== true) return fail(socket, '업데이트 인증 재사용', false);
        return update(socket, rest);
      }
      if (kind === 'CTRL') {
        const [pcId, ts, nonce, mac] = [a, b, c, d];
        // 아직 모르는 PC(새 형식 ID): 자동 등록을 하라고 알려 준다. 등록 여부만 드러나고 아무것도 열리지 않으므로 세지 않는다.
        if (/^[0-9a-f]{32}$/.test(pcId || '') && !owners.has(pcId)) { socket.end('ERR UNKNOWN\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); return; }
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        if (!own || !same(mac, hmac(own, `ctrl|${pcId}|${ts}|${nonce}`))) {
          // 서명은 맞는데 ID만 다르면 옛 버전 Ensemble(0.8.9 이하)이다. 공격이 아니므로 세지 않고 알려 준다.
          // 옛 ID는 인스턴스 UUID(하이픈 포함)라 새 ID(16진수 32자)와 형식이 다르다. 새 형식의 남의 ID는 바로 거부한다.
          const legacy = id.test(pcId || '') && !/^[0-9a-f]{32}$/.test(pcId) && [...owners.values()].find(s => same(mac, hmac(s, `ctrl|${pcId}|${ts}|${nonce}`)));
          if (legacy) { socket.end('ERR ID\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); log(`옛 버전 PC ${pcId}: Ensemble을 업데이트하세요`); return; }
          return fail(socket, 'PC 인증 실패');
        }
        const ok = fresh(ts, nonce);
        if (ok === 'time') { socket.end(`ERR TIME ${Math.floor(now() / 1000)}\n`); setTimeout(() => socket.destroy(), 5000).unref?.(); log(`PC 시계 차이 ${pcId}`); return; }
        if (!ok) return fail(socket, 'PC 인증 재사용');
        socket.resume(); return control(socket, pcId, nonce, own);
      }
      if (kind === 'DATA') {
        const [pcId, connId, ts, nonce, mac] = [a, b, c, d, e];
        const own = owners.get(pcId);
        if (!own || !/^[a-f0-9]{32}$/.test(connId || '') || !same(mac, hmac(own, `data|${pcId}|${connId}|${ts}|${nonce}`))) return fail(socket, 'PC 데이터 인증 실패');
        if (fresh(ts, nonce) !== true) return fail(socket, 'PC 데이터 시각·재사용 오류', false);
        socket.resume(); return data(socket, rest, pcId, connId);
      }
      if (kind === 'PAPK') {
        // 휴대폰 앱 새 버전 받기: 구버전 앱이 PC에 붙지 못하거나 PC가 꺼져 있어도 받게 한다.
        // 그 PC가 허용한 기기만, 그 기기 전용 키로 서명해야 한다. 파일은 빌드 PC가 서명한 release.json의 android 항목뿐이다.
        const [pcId, deviceId, ts, nonce, mac] = [a, b, c, d, e];
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        if (!own || !id.test(deviceId || '') || !same(mac, hmac(deviceKey(own, pcId, deviceId), `papk|${pcId}|${deviceId}|${ts}|${nonce}`))) return fail(socket, '앱 받기 인증 실패');
        // 연결을 끊은 구버전 앱이 자동으로 다시 시도할 수 있어 차단 횟수에는 넣지 않는다(같은 통신사 IP를 쓰는 다른 휴대폰 보호).
        if (!allowedPhone(pcId, deviceId)) return fail(socket, '앱 받기 허용되지 않은 기기', false);
        const ok = fresh(ts, nonce);
        if (ok !== true) return fail(socket, ok === 'time' ? '휴대폰 시계 차이' : '앱 받기 인증 재사용', ok !== 'time');
        const key = `${pcId}|${deviceId}`;
        if (apkActive.has(key) || apkActive.size >= MAX_APK_DOWNLOADS || now() - (lastApk.get(key) || 0) < 20000) { socket.end('WAIT\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); return; }
        lastApk.set(key, now());
        // 한 기기는 한 번에 하나, 한 번 받기는 10분까지(느리게 읽어 연결 자리를 차지하지 못하게).
        apkActive.add(key);
        const limit = setTimeout(() => socket.destroy(), APK_DOWNLOAD_MS);
        socket.on('close', () => { clearTimeout(limit); apkActive.delete(key); });
        return update(socket, rest, ['android']);
      }
      if (kind === 'PPAT') {
        // 휴대폰 화면 패치 받기: 앱을 다시 설치하지 않고 화면(웹 묶음)을 바꾼다. 앱이 켜질 때마다 확인하므로 받기 간격을 짧게 둔다.
        // 인증은 앱 받기(PAPK)와 같다. 그 PC가 허용한 기기만, 그 기기 전용 키로 서명해야 한다.
        const [pcId, deviceId, ts, nonce, mac] = [a, b, c, d, e];
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        if (!own || !id.test(deviceId || '') || !same(mac, hmac(deviceKey(own, pcId, deviceId), `ppat|${pcId}|${deviceId}|${ts}|${nonce}`))) return fail(socket, '패치 받기 인증 실패');
        if (!allowedPhone(pcId, deviceId)) return fail(socket, '패치 받기 허용되지 않은 기기', false);
        const ok = fresh(ts, nonce);
        if (ok !== true) return fail(socket, ok === 'time' ? '휴대폰 시계 차이' : '패치 받기 인증 재사용', ok !== 'time');
        const key = `${pcId}|${deviceId}`;
        if (patchActive.has(key) || patchActive.size >= MAX_PATCH_DOWNLOADS || now() - (lastPatch.get(key) || 0) < PATCH_GAP_MS) { socket.end('WAIT\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); return; }
        lastPatch.set(key, now());
        if (lastPatch.size > MAX_TRACKED) prune(lastPatch, at => now() - at > PATCH_GAP_MS);
        patchActive.add(key);
        const limit = setTimeout(() => socket.destroy(), APK_DOWNLOAD_MS);
        socket.on('close', () => { clearTimeout(limit); patchActive.delete(key); });
        return update(socket, rest, ['patch', 'shell'], updates ? `${updates}/mobile` : null, 'mobile.json');
      }
      if (kind === 'CPAT') {
        // PC 앱 패치 받기: 등록된 PC만(자기 비밀키 서명). 옛 업데이트(UPD)의 release.json 과는 다른 폴더(updates/pc)를 쓴다.
        const [pcId, ts, nonce, mac] = [a, b, c, d];
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        if (!own || !same(mac, hmac(own, `cpat|${pcId}|${ts}|${nonce}`))) return fail(socket, 'PC 패치 인증 실패');
        const ok = fresh(ts, nonce);
        if (ok !== true) return fail(socket, ok === 'time' ? 'PC 시계 차이' : 'PC 패치 인증 재사용', ok !== 'time');
        const key = `pc|${pcId}`;
        if (patchActive.has(key) || patchActive.size >= MAX_PATCH_DOWNLOADS || now() - (lastPatch.get(key) || 0) < PATCH_GAP_MS) { socket.end('WAIT\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); return; }
        lastPatch.set(key, now());
        if (lastPatch.size > MAX_TRACKED) prune(lastPatch, at => now() - at > PATCH_GAP_MS);
        patchActive.add(key);
        const limit = setTimeout(() => socket.destroy(), APK_DOWNLOAD_MS);
        socket.on('close', () => { clearTimeout(limit); patchActive.delete(key); });
        return update(socket, rest, ['patch'], updates ? `${updates}/pc` : null, 'pc.json');
      }
      if (kind === 'WAKE') {
        // PC 켜기: PC가 꺼져 있을 때 쓴다. PC가 켜져 있을 때 알려 둔 허용 기기만, 그 기기 전용 키로 서명해야 한다.
        const [pcId, deviceId, ts, nonce, mac] = [a, b, c, d, e];
        const say = text => { socket.end(text + '\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); };
        const own = id.test(pcId || '') ? owners.get(pcId) : undefined;
        const entry = own && wakes.get(pcId);
        if (!own || !id.test(deviceId || '') || !same(mac, hmac(deviceKey(own, pcId, deviceId), `wake|${pcId}|${deviceId}|${ts}|${nonce}`))) return fail(socket, '켜기 인증 실패');
        if (!entry?.allow.includes(deviceId)) return fail(socket, '켜기 허용되지 않은 기기');
        const ok = fresh(ts, nonce);
        if (ok !== true) return fail(socket, ok === 'time' ? '휴대폰 시계 차이' : '켜기 인증 재사용', ok !== 'time');
        if (pcs.has(pcId)) return say('ON');
        if (!entry.macs.length) return say('ERR NOMAC');
        if (now() - (lastWake.get(pcId) || 0) < WAKE_GAP_MS) return say('WAIT');
        lastWake.set(pcId, now());
        try { wakeSend(entry, log); } catch (error) { log(`매직 패킷 오류: ${error.message}`); }
        log(`PC 켜기 ${pcId} · 기기 ${deviceId}`);
        return say('OK');
      }
      if (kind === 'PHONE') {
        const [pcId, deviceId, ts, nonce, mac] = [a, b, c, d, e];
        if (!id.test(pcId || '') || !id.test(deviceId || '')) return fail(socket, '형식 오류');
        // PC가 꺼져 있는 것은 공격이 아니므로 차단 횟수에 넣지 않는다.
        if (!pcs.has(pcId)) { socket.destroy(); return; }
        if (!pcs.get(pcId).allow.has(deviceId) || !same(mac, hmac(deviceKey(pcs.get(pcId).secret, pcId, deviceId), `phone|${pcId}|${deviceId}|${ts}|${nonce}`))) return fail(socket, '휴대폰 인증 실패');
        const ok = fresh(ts, nonce);
        if (ok !== true) return fail(socket, ok === 'time' ? '휴대폰 시계 차이' : '휴대폰 인증 재사용', ok !== 'time');
        return phone(socket, rest, pcId, deviceId);
      }
      return fail(socket, '알 수 없는 연결 종류');
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  }

  /**
   * 자동 등록: PC가 "NAS 중계 사용"을 켜면 자기 비밀키를 등록한다.
   *   PC  → ENS1 REG <PC X25519 공개키 hex>
   *   중계 → KEY <중계 X25519 공개키 hex>      (집 네트워크 밖이면 ERR LAN, 꺼져 있으면 ERR OFF, 가득 차면 ERR FULL, 너무 잦으면 ERR BUSY)
   *   PC  → REG <암호문 hex> <태그 hex> [<옛 relayId> <HMAC(옛 비밀키, "retire|옛ID|새ID")>]
   *          (일회용 키 교환으로 만든 키로 비밀키를 감춰 보낸다 — regSeal. 비밀키를 바꾼 경우 옛 키로 서명해 옛 등록을 지운다.)
   *   중계 → OK <HMAC(비밀키, "reg-ok|<relayId>")>  (중계가 비밀키를 제대로 받았다는 증명)
   * 집 네트워크(사설 주소)에서 온 요청만 받는다. 공유기 주소에서 온 요청은 받지 않는다
   * (공유기가 포트포워딩 때 출발지를 자기 주소로 바꾸면 인터넷 요청도 집 주소처럼 보이기 때문).
   */
  function register(socket, rest, pcPubHex) {
    const say = text => { socket.end(text + '\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); };
    if (!/^[0-9a-f]{64}$/.test(pcPubHex || '')) return fail(socket, '등록 형식 오류');
    if (!store) return say('ERR OFF');
    const from = (socket.remoteAddress || '').replace(/^::ffff:/i, '');
    if (!isLan(from) || gateways().includes(from)) { log(`등록 거부(집 네트워크 밖 또는 공유기 주소) ${from}`); return say('ERR LAN'); }
    if (owners.size >= MAX_PCS) return say('ERR FULL');
    while (registrations.length && now() - registrations[0] > 3600000) registrations.shift();
    if (registrations.length >= MAX_REGISTRATIONS_PER_HOUR || registering >= MAX_CONCURRENT_REGISTRATIONS) return say('ERR BUSY');
    registering += 1;
    let counted = true;
    const release = () => { if (counted) { counted = false; registering -= 1; } };
    socket.on('close', release);
    const mine = crypto.generateKeyPairSync('x25519');
    const relayPub = rawPublic(mine.publicKey), pcPub = Buffer.from(pcPubHex, 'hex');
    let shared;
    try { shared = crypto.diffieHellman({privateKey: mine.privateKey, publicKey: publicFromRaw(pcPub)}); } catch { return fail(socket, '등록 키 오류'); }
    socket.write(`KEY ${relayPub.toString('hex')}\n`);
    let buf = Buffer.from(rest || []);
    const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
    const onData = chunk => {
      buf = Buffer.concat([buf, chunk]);
      const at = buf.indexOf(10);
      if (at < 0) { if (buf.length > MAX_LINE) { clearTimeout(timer); socket.destroy(); } return; }
      clearTimeout(timer); socket.off('data', onData);
      const [word, ctHex, tagHex, oldId, oldMac] = buf.subarray(0, at).toString('utf8').trim().split(' ');
      const secretText = word === 'REG' ? regOpen(shared, pcPub, relayPub, ctHex, tagHex) : null;
      if (!secretText) return fail(socket, '등록 내용 확인 실패');
      const pcId = relayId(secretText);
      if (!owners.has(pcId)) {
        try { store(secretText, from || '?'); } catch (error) { log(`등록 저장 실패: ${error.message}`); return say('ERR STORE'); }
        owners.set(pcId, secretText);
        registrations.push(now());
        log(`PC 자동 등록 ${pcId} · ${from} · 등록된 PC ${owners.size}대`);
      }
      // 비밀키를 바꾼 PC: 옛 비밀키로 만든 서명이 맞으면 옛 등록을 지운다(유출이 의심돼 바꾼 경우에도 옛 키가 남지 않게).
      const old = oldId && owners.get(oldId);
      if (old && oldId !== pcId && same(oldMac, hmac(old, `retire|${oldId}|${pcId}`))) {
        owners.delete(oldId);
        pcs.get(oldId)?.socket.destroy();
        if (wakes.delete(oldId)) saveWakes();
        try { retire?.(old); log(`옛 등록 지움 ${oldId}`); } catch (error) { log(`옛 등록 지우기 실패: ${error.message}`); }
      }
      say(`OK ${hmac(secretText, `reg-ok|${pcId}`)}`);
    };
    socket.on('data', onData);
    socket.resume();
    if (buf.length) onData(Buffer.alloc(0));
  }

  /**
   * 업데이트 배포(빌드 PC가 scripts/publish-nas.mjs로 updates 폴더에 올린 것).
   *   중계 → RELEASE <release.json의 base64>  (없으면 NONE)
   *   PC  → GET <windows|android>
   *   중계 → FILE <크기> 다음 줄부터 파일 바이트
   * 휴대폰 화면 패치(PPAT)는 같은 방식으로 dir=updates/mobile, 정보 파일 mobile.json을 쓴다.
   * PC 앱 패치(CPAT)는 dir=updates/pc, 정보 파일 pc.json을 쓴다.
   */
  function update(socket, rest, only = null, dir = updates, manifestName = 'release.json') {
    const say = text => { socket.end(text + '\n'); setTimeout(() => socket.destroy(), 5000).unref?.(); };
    let release = null, manifest = null;
    try {
      if (dir) { release = fs.readFileSync(`${dir}/${manifestName}`); manifest = JSON.parse(JSON.parse(release.toString('utf8')).manifest); }
    } catch (error) { if (error.code !== 'ENOENT') log(`업데이트 정보를 읽지 못했습니다: ${error.message}`); release = null; }
    if (!release || !manifest?.files) return say('NONE');
    socket.write(`RELEASE ${release.toString('base64')}\n`);
    let buf = Buffer.from(rest || []);
    const timer = setTimeout(() => socket.destroy(), 15000);
    const onData = chunk => {
      buf = Buffer.concat([buf, chunk]);
      const at = buf.indexOf(10);
      if (at < 0) { if (buf.length > MAX_LINE) { clearTimeout(timer); socket.destroy(); } return; }
      clearTimeout(timer); socket.off('data', onData);
      const [word, kind] = buf.subarray(0, at).toString('utf8').trim().split(' ');
      const entry = word === 'GET' && Object.hasOwn(manifest.files, kind) && (!only || only.includes(kind)) ? manifest.files[kind] : null;
      const name = entry?.name;
      if (!name || !/^[A-Za-z0-9._-]{1,80}$/.test(name)) return say('ERR');
      let size;
      try { size = fs.statSync(`${dir}/${name}`).size; } catch { return say('ERR'); }
      guard(socket);
      socket.write(`FILE ${size}\n`);
      const stream = fs.createReadStream(`${dir}/${name}`);
      stream.on('error', () => socket.destroy());
      stream.pipe(socket);
    };
    socket.on('data', onData);
    socket.resume();
    if (buf.length) onData(Buffer.alloc(0));
  }

  const server = net.createServer(hello);
  server.maxConnections = MAX_CONNECTIONS;
  return {server, pcs, pending, failures, wakes, get pcCount() { return owners.size; }};
}

/** 등록은 집 네트워크(사설 주소·루프백)에서만 받는다. Tailscale(100.64/10)·공인 주소는 받지 않는다. */
export function isLan(address = '') {
  const ip = address.replace(/^::ffff:/i, '');
  if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); }
  const lower = ip.toLowerCase();
  return net.isIPv6(ip) && (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80'));
}

// X25519 공개키(32바이트) ↔ Node 키 객체
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
export const rawPublic = key => key.export({type: 'spki', format: 'der'}).subarray(SPKI_X25519.length);
export const publicFromRaw = raw => crypto.createPublicKey({key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki'});
const sha = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts.map(p => Buffer.from(p)))).digest();
/** 등록용 봉인: 일회용 공유키에서 감출 키와 확인 키를 만들고, 비밀키(16진수 64자)를 감춘 뒤 두 공개키와 함께 서명한다. src-tauri/src/relay.rs reg_seal과 같다. */
export function regSeal(shared, pcPub, relayPub, secretText) {
  const enc = sha(shared, 'ens-reg-enc'), macKey = sha(shared, 'ens-reg-mac');
  const pad = Buffer.concat([sha(enc, [0]), sha(enc, [1])]);
  const plain = Buffer.from(secretText, 'utf8');
  if (plain.length !== 64) throw new Error('비밀키 길이 오류');
  const ct = Buffer.alloc(64); for (let i = 0; i < 64; i++) ct[i] = plain[i] ^ pad[i];
  const tag = crypto.createHmac('sha256', macKey).update(Buffer.concat([pcPub, relayPub, ct])).digest();
  return {ct: ct.toString('hex'), tag: tag.toString('hex')};
}
export function regOpen(shared, pcPub, relayPub, ctHex, tagHex) {
  if (!/^[0-9a-f]{128}$/.test(ctHex || '') || !/^[0-9a-f]{64}$/.test(tagHex || '')) return null;
  const enc = sha(shared, 'ens-reg-enc'), macKey = sha(shared, 'ens-reg-mac');
  const ct = Buffer.from(ctHex, 'hex');
  const expected = crypto.createHmac('sha256', macKey).update(Buffer.concat([pcPub, relayPub, ct])).digest('hex');
  if (!same(expected, tagHex)) return null;
  const pad = Buffer.concat([sha(enc, [0]), sha(enc, [1])]);
  const plain = Buffer.alloc(64); for (let i = 0; i < 64; i++) plain[i] = ct[i] ^ pad[i];
  const text = plain.toString('utf8');
  return /^[0-9a-f]{64}$/.test(text) ? text : null;
}

/** 비밀키 목록: RELAY_SECRET_FILE(Docker secret 파일)이 있으면 그 파일, 없으면 RELAY_SECRET. PC 한 대에 한 줄. 빈 줄과 # 주석은 무시한다. */
export function readSecret(env = process.env) {
  const text = env.RELAY_SECRET_FILE ? fs.readFileSync(env.RELAY_SECRET_FILE, 'utf8') : (env.RELAY_SECRET || '');
  return text.split(/\r?\n/).map(line => line.replace(/#.*/, '').trim()).filter(Boolean).slice(0, MAX_SECRET_LINES);
}
/** 파일을 읽지 못해도 중계 전체가 멈추지 않게 한다(로그만 남김). */
function readSecretSafe(file, log) {
  try { return fs.existsSync(file) ? readSecret({RELAY_SECRET_FILE: file}) : []; } catch (error) { log(`비밀키 파일을 읽지 못했습니다(${file}): ${error.message}`); return []; }
}

// 실행: Docker에서는 loader.mjs가 main()을 부른다. 직접 실행: RELAY_SECRET_FILE=/run/secrets/relay_secret RELAY_PORT=47821 node ensemble-relay.mjs
export function main() {
  const port = Number(process.env.RELAY_PORT || 47821);
  const stamp = () => new Date().toISOString();
  // 수동 등록(relay_secret.txt) + 자동 등록(RELAY_DATA_DIR/pcs.txt, PC가 "NAS 중계 사용"을 켤 때 집 네트워크에서 등록)
  const dataDir = process.env.RELAY_DATA_DIR || '';
  const registered = dataDir ? `${dataDir}/pcs.txt` : '';
  const log = text => console.log(`${stamp()} ${text}`);
  const manual = process.env.RELAY_SECRET_FILE ? readSecretSafe(process.env.RELAY_SECRET_FILE, log) : process.env.RELAY_SECRET ? readSecret() : [];
  const secrets = [...manual, ...(registered ? readSecretSafe(registered, log) : [])];
  const store = registered ? (secretText, from) => fs.appendFileSync(registered, `${secretText}  # 자동 등록 ${new Date().toISOString()} ${from}\n`, {mode: 0o600}) : null;
  // 옛 비밀키 줄을 지운다(자동 등록 파일에 있는 것만. 직접 넣은 relay_secret.txt는 손대지 않는다).
  const retire = registered ? secretText => { const kept = fs.readFileSync(registered, 'utf8').split('\n').filter(line => line.replace(/#.*/, '').trim() !== secretText); const temp = `${registered}.tmp`; fs.writeFileSync(temp, kept.join('\n'), {mode: 0o600}); fs.renameSync(temp, registered); } : null;
  const relay = createRelay({secret: secrets, store, retire, updates: dataDir ? `${dataDir}/updates` : null, wakeFile: dataDir ? `${dataDir}/wake.json` : null, log});
  const server = relay.server;
  log(`등록된 PC ${relay.pcCount}대 · 자동 등록 ${store ? '켜짐(집 네트워크만)' : '꺼짐'} · 공유기 주소 ${defaultGateways().join(', ') || '모름'}(이 주소의 등록은 받지 않음)`);
  // '::'는 IPv6와 IPv4(::ffff: 형식)를 함께 받는다. 휴대폰이 IPv6로 먼저 붙어도 된다.
  server.listen(port, '::', () => console.log(`${stamp()} Ensemble 중계 대기 중 · 포트 ${port}`));
  // 포트를 못 열면(이미 쓰는 중 등) 끝낸다. Docker가 다시 띄운다.
  server.on('error', error => { log(`중계 서버 오류: ${error.message}`); process.exit(1); });
}
if (process.argv[1]?.endsWith('ensemble-relay.mjs')) main();

