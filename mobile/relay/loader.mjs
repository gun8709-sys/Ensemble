// Ensemble NAS 중계 시작 프로그램(이미지에 고정). 중계 코드를 고르고, 새 코드가 오면 다시 시작한다.
//
// - /code/ensemble-relay.mjs(빌드 PC가 publish-nas로 올림)는 /code/relay.sig의 Ed25519 서명이 맞을 때만 쓴다.
//   서명 키는 앱 업데이트와 같은 빌드 PC 전용 키이고, 공개키는 이미지 안(/app/release-public.key)에 있다.
//   확인한 바이트 그대로를 메모리에서 실행해, 확인한 뒤 파일이 바뀌어도 그 파일을 실행하지 않는다.
// - 옛 서명(더 작은 seq)은 받지 않는다(취약했던 옛 코드로 되돌리기 방지).
// - 같은 코드가 켜진 지 1분 안에 3번 죽으면 이미지에 든 사본(/app/ensemble-relay.mjs)으로 돈다.
// - 15초마다 새 코드·서명을 확인해, 서명이 맞는 새 코드면 끝낸다. Docker(restart: unless-stopped)가 다시 띄운다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const BUILTIN = process.env.RELAY_BUILTIN || '/app/ensemble-relay.mjs';
const CODE = process.env.RELAY_CODE || '/code/ensemble-relay.mjs';
const SIG = process.env.RELAY_CODE_SIG || '/code/relay.sig';
const STATE = process.env.RELAY_DATA_DIR ? `${process.env.RELAY_DATA_DIR}/code-state.json` : '';
const PUBLIC = process.env.RELAY_PUBLIC_KEY || '/app/release-public.key';
const MAX_FAILS = 3;
const HEALTHY_MS = 60_000;
const log = text => console.log(`${new Date().toISOString()} ${text}`);

/** 서명 확인: {code, seq, sha256} 또는 이유가 담긴 {error}. */
export function verifyCode(codeBytes, sigText, publicHex) {
  try {
    const {manifest, signature} = JSON.parse(sigText);
    const key = crypto.createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicHex.trim(), 'hex')]), format: 'der', type: 'spki'});
    if (!crypto.verify(null, Buffer.from(manifest), key, Buffer.from(signature, 'hex'))) return {error: '서명이 맞지 않습니다'};
    const m = JSON.parse(manifest);
    const sha256 = crypto.createHash('sha256').update(codeBytes).digest('hex');
    if (m.kind !== 'relay' || m.sha256 !== sha256) return {error: '서명한 코드와 파일이 다릅니다'};
    if (!Number.isSafeInteger(m.seq)) return {error: '서명 형식 오류'};
    return {code: codeBytes, seq: m.seq, sha256};
  } catch (error) { return {error: `서명을 읽지 못했습니다(${error.message})`}; }
}

const readState = () => { try { return STATE ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {}; } catch { return {}; } };
const writeState = state => { if (!STATE) return; try { fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(state), {mode: 0o600}); fs.renameSync(`${STATE}.tmp`, STATE); } catch (error) { log(`시작 기록 저장 실패: ${error.message}`); } };

/** 지금 /code에 있는 것을 확인한다. 없거나 틀리면 {error}. */
function inspect(publicHex) {
  let codeBytes, sigText;
  try { codeBytes = fs.readFileSync(CODE); sigText = fs.readFileSync(SIG, 'utf8'); } catch { return {error: '새 코드 없음'}; }
  return verifyCode(codeBytes, sigText, publicHex);
}

export async function start() {
  let publicHex = '';
  try { publicHex = fs.readFileSync(PUBLIC, 'utf8').trim(); } catch { log('공개키가 없어 이미지에 든 중계 코드로 돕니다.'); }
  const state = readState();
  let chosen = publicHex ? inspect(publicHex) : {error: '공개키 없음'};
  const judged = chosen.sha256 || ''; // 쓰기로 했든 거부했든, 시작할 때 본 코드(같은 코드로는 다시 시작하지 않는다)
  if (!chosen.error && chosen.seq < (state.maxSeq || 0)) chosen = {error: `옛 코드입니다(seq ${chosen.seq} < ${state.maxSeq})`};
  if (!chosen.error && state.hash === chosen.sha256 && (state.fails || 0) >= MAX_FAILS) chosen = {error: `이 코드가 켜지자마자 ${state.fails}번 죽어 쓰지 않습니다`};
  let main;
  if (chosen.error) {
    if (chosen.error !== '새 코드 없음') log(`새 중계 코드를 쓰지 않습니다: ${chosen.error}. 이미지에 든 코드로 돕니다.`);
    ({main} = await import(pathToFileURL(BUILTIN).href));
  } else {
    // 켜지자마자 죽는지 세려고, 실행 전에 횟수를 올리고 1분 동안 잘 돌면 지운다.
    writeState({...state, hash: chosen.sha256, fails: state.hash === chosen.sha256 ? (state.fails || 0) + 1 : 1, maxSeq: Math.max(state.maxSeq || 0, chosen.seq)});
    setTimeout(() => writeState({...readState(), fails: 0}), HEALTHY_MS).unref();
    log(`서명 확인한 중계 코드로 돕니다(seq ${chosen.seq}, ${chosen.sha256.slice(0, 12)}).`);
    ({main} = await import(`data:text/javascript;base64,${chosen.code.toString('base64')}`));
  }
  main();
  // 새 코드 확인: 서명이 맞고 지금과 다른 코드면 끝내 새 코드로 다시 뜨게 한다.
  if (publicHex) setInterval(() => {
    const next = inspect(publicHex);
    if (next.error || next.sha256 === judged || next.seq < (readState().maxSeq || 0)) return;
    log('서명 확인한 새 중계 코드를 받아 다시 시작합니다.');
    process.exit(0);
  }, 15_000).unref?.();
}

if (process.argv[1]?.endsWith('loader.mjs')) start().catch(error => { log(`시작 실패: ${error.stack || error.message}`); process.exit(1); });
