# 앙상블 (Electron · React · Tailwind)

여러 AI 에이전트(Claude, Codex) 세션을 한 화면에서 맡기고 지켜보는 앱입니다.
VS Code(Code-OSS) 기반 앙상블(`C:\WorkHub\code-oss`)의 세션 엔진을 그대로 옮기고, 화면은 React 로 새로 만들었습니다.

## 구조

| 폴더 | 하는 일 |
| --- | --- |
| `src/main` | Electron 주 프로세스. 창, 엔진 프로세스 실행·재시작, 폴더 고르기·파일 열기·알림 |
| `src/core` | 세션 엔진 (code-oss 의 `vs/platform/sessionHub` 를 옮김). `host.ts` 가 별도 프로세스(utilityProcess)로 띄운다 |
| `src/preload` | 창과 엔진을 MessagePort 로 잇는 다리 (`window.ensemble`) |
| `src/shared` | 창과 엔진 사이 약속 (부를 수 있는 메서드, 사건 이름) |
| `src/renderer` | React 화면: 관리창, 대화, AI일감, 보고, 설정 |
| `resources/ensemble-mobile` | 휴대폰 화면. PC 가 직접 내려 주고, 화면 패치로 묶여 휴대폰 앱에도 들어간다 |
| `mobile` | 휴대폰 앱(안드로이드 껍데기), NAS 중계 코드, 화면 패치·앱 빌드 스크립트 |
| `test/engine` | 엔진 시험 (node:test) |

엔진은 창과 따로 돌아서, 창을 새로 고쳐도 에이전트 프로세스는 그대로입니다.
엔진이 죽으면 메인 프로세스가 다시 띄우고 창이 다시 붙습니다.
끌 때는 엔진이 저장을 마친 뒤 끝납니다 (정전에 대비해 저장은 바로 디스크에 내립니다).

## 실행

```powershell
pnpm install
pnpm dev        # 개발 (화면 고치면 바로 반영)
pnpm build      # out/ 에 빌드 (.build/out-next 에 다 빌드한 뒤 바꿔 끼운다. 바로 전 것은 .build/out-prev)
pnpm start      # 빌드한 것을 실행
pnpm try        # 실제 앙상블과 따로 시험 실행 (.build/try, 끄기는 pnpm try --stop)
```

## 앙상블 안에서 앙상블 고치기

앙상블의 세션(Claude·Codex)이 이 폴더를 고칠 때 지킬 규칙은 `AGENTS.md` 에 있습니다(`CLAUDE.md` 가 불러옵니다). 줄이면:

- 실제 앙상블을 끄거나 다시 켜지 않습니다. 바꾼 것은 `pnpm pc:patch build` 로 넣고, 앙상블이 일하는 세션이 없을 때 끄지 않고 적용합니다.
- `pnpm install` 은 이 폴더의 Electron 이 돌고 있으면 `scripts/guard.mjs` 가 막습니다. 세션 안에서 `pnpm dev`·`pnpm start` 도 막고 `pnpm try` 를 알려 줍니다.
- 패치한 코드의 화면이 20초 안에 그려지지 않으면 메인 프로세스가 그 패치를 빼고 하던 코드로 돌아갑니다(켤 때 고른 패치면 빼고 다시 시작).

`pnpm install` 뒤 Electron 실행 파일이 없으면 `node node_modules/electron/install.js` 로 받습니다.

## 시험

```powershell
pnpm typecheck
pnpm test       # 엔진 시험 (src/core 를 .test-out 으로 옮긴 뒤 node --test)
```

## 시험용으로 따로 띄우기

실제 세션·설정과 섞이지 않게 다른 자료 폴더로 띄울 수 있습니다.

| 환경 변수 | 뜻 |
| --- | --- |
| `ENSEMBLE_PROFILE` | 자료 폴더 (기본 `%APPDATA%\Ensemble`) |
| `CODE_OSS_TASK_DIR` | AI일감 기록 폴더 (기본 `%LOCALAPPDATA%\CodeOssTaskHistory`) |
| `ENSEMBLE_NO_BUS=1` | 세션 버스에 스스로 붙지 않음 |
| `ENSEMBLE_NO_THROTTLE=1` | 창이 가려져도 움직임을 멈추지 않음 (화면 찍기) |
| `ENSEMBLE_HUB_ROOT` | `session-chat-mcp`, `build-env` 가 있는 폴더 (기본: 이 폴더의 상위) |

## AI 계정 · 남은 사용량 · 컨텍스트

- 로그인: 켤 때와 10분마다 `claude auth status`, `codex login status` 로 확인합니다. 계정 정보(이메일)는 담지 않습니다.
  로그인이 안 되어 있으면 관리창 머리와 대화 입력창 위에 안내 단추가 뜹니다.
- 남은 사용량: 켤 때·10분마다·새로고침 단추(PC 맨 위 띠·자세히·설정, 휴대폰 맨 위 띠·메뉴)로 공급자에 직접 묻고, 그 사이에는 일하며 받은 값으로 고칩니다.
  같은 AI 에 직접 묻는 것은 30초에 한 번까지입니다. 직접 묻지 못하면 까닭(토큰 만료·HTTP 상태 등)을 알리고 일하며 받은 마지막 값을 보입니다.
  - Claude: Claude Code 로그인 저장 파일(`~/.claude/.credentials.json`)의 토큰으로 사용량 조회(Claude Code 의 `/usage` 와 같은 곳)에 묻습니다.
    토큰은 그 조회에만 쓰고 로그에 남기지 않으며, 새로 받지 않습니다(만료되면 Claude 세션이 일할 때 Claude Code 가 새로 받습니다).
    저장 파일이 없는 환경(맥 키체인·API 키 로그인)은 묻지 않습니다. 일할 때는 `rate_limit_event` 의 창별 사용률로 고칩니다.
  - Codex: `codex app-server` 를 잠깐 띄워 `account/rateLimits/read` 로 묻습니다. 안 되면 Codex 가 남기는 대화 기록(`~/.codex/sessions/…/rollout-*.jsonl`)의 마지막 `token_count` (5시간·1주, 크레딧)를 봅니다.
  - 받은 값은 `sessionHub/providers.json` 에 남겨 다시 켜도 보입니다.
- Codex 모델: `codex debug models` 로 이 계정에서 쓸 수 있는 모델을 받아 새 세션 창과 대화 머리에서 고릅니다.
  Codex 설정(`~/.codex/config.toml`)의 모델을 이 계정에서 쓸 수 없으면 목록의 첫 모델을 기본으로 넘기고, 그 사실을 모델 고르기 옆에 알립니다.
- 컨텍스트: 짧게는 % 로, 마우스를 올리거나 누르면 자세히 보입니다.
  - Claude: 지금 대화에 든 토큰 / 컨텍스트 창, 마지막 차례 입력·출력, 비용(API 환산).
  - Codex: 마지막 요청에 든 토큰 / 모델 컨텍스트 창 (대화 기록에서 읽음).

## 휴대폰 앱 · 화면 패치

휴대폰 앱은 화면을 웹으로 그리는 안드로이드 껍데기입니다. 앱을 다시 설치하지 않고, NAS 에 올린 화면 패치(서명한 zip)를 받아 화면을 바꿉니다.
PC 는 자기 화면의 번호(api·ui)와 지문을 알려 주고, 앱은 PC 와 NAS 패치를 견주어 쓸 화면을 고릅니다.

```powershell
pnpm mobile:patch build      # .build/mobile/patch 에 만들어만 본다
pnpm mobile:patch publish    # NAS updates/mobile 에 올린다
pnpm mobile:relay            # NAS 중계 코드를 서명해 올린다 (중계 시험을 통과할 때만)
pnpm mobile:apk              # 앱 자체를 빌드한다 (.build/mobile/Ensemble.apk, 버전은 앱 정보에 보인다)
```

- 휴대폰 화면(`resources/ensemble-mobile`)을 바꾸면 `version.json` 의 `ui` 를 올립니다. PC 와의 약속이 바뀌면 `api` 를 올립니다.
- 패치 서명 키는 `~/.ensemble/keys/mobile-patch.pem`, NAS 접속 정보는 `~/.ensemble/nas.json` 에 있습니다. 둘 다 이 폴더에 두지 않습니다.
- 앱 서명 키는 옛 앱과 같은 키(`~/.aicompany/android`)여야 덮어 설치됩니다. Android 도구는 `ENSEMBLE_ANDROID_TOOLS` 또는 `C:\AICompany\.cache\android` 를 읽기만 합니다.
- 옛 앙상블(AICompany)의 `publish-nas.mjs` 를 다시 돌리면 새 중계가 덮여 화면 패치 통로(PPAT)가 사라집니다.
- 휴대폰 짝 맺기 정보는 앱 자료 폴더(`%APPDATA%\Ensemble\sessionHub\mobile`)에 있습니다. code-oss 판에서 맺은 짝은 이어지지 않으니 휴대폰에서 QR 을 한 번 다시 찍습니다.

## PC 앱 패치

PC 앱도 다시 설치하지 않고 NAS 에서 새 코드를 받습니다. 받는 길은 휴대폰과 같은 NAS 중계(`ENS1 CPAT`, 이 PC 의 중계 비밀키로 인증)입니다.

```powershell
pnpm pc:exe                          # 설치 없이 쓰는 PC 앱을 만든다 (.build/pc-app/Ensemble/Ensemble.exe, 버전은 exe 속성·앱 설정에 보인다)
pnpm pc:patch build                  # 앱을 빌드해 .build/pc 에 패치를 만들어만 본다
pnpm pc:patch publish                # 앱을 빌드해 NAS updates/pc 에 올린다
pnpm pc:patch publish --min-base 3.1.0   # Electron·node_modules 가 바뀌어 설치 3.1.0 이상에서만 쓸 패치
```

- 패치에는 `out/`, `resources/ensemble-mobile`, `scripts/task-event.mjs` 가 들고, `~/.ensemble/keys/pc-patch.pem` 로 서명합니다. 공개키는 `src/core/vs/platform/sessionHub/node/pcPatch.ts` 에 있습니다.
- 엔진이 NAS 중계가 켜져 있을 때 1분 뒤, 그 뒤로 6시간마다 확인합니다(설정 → 앙상블 업데이트에서 바로 확인도 됩니다). 받은 패치는 `<자료 폴더>/patches/<빌드 번호>/` 에 풀어 둡니다.
- 다시 시작하면 메인 프로세스가 설치된 코드보다 새, 서명·지문이 맞는 패치를 골라 그 코드로 뜹니다. 새 패치로 창이 뜨지 못하면 다음 시작 때 그 패치를 빼고 이전 코드로 뜹니다.
- 빌드 번호는 빌드한 시각입니다(`electron.vite.config.ts` 의 `__ENSEMBLE_BUILD__`). 개발 실행(`pnpm dev`)과 `ENSEMBLE_NO_PATCH=1` 은 패치를 쓰지 않고, `ENSEMBLE_NO_UPDATE=1` 은 저절로 확인하지 않습니다.
