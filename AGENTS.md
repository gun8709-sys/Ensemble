# 앙상블을 고치는 에이전트에게

이 폴더(`C:\WorkHub\ensemble`)는 **지금 이 PC 에서 돌고 있는 실제 앙상블의 코드**입니다.
환경 변수 `ENSEMBLE_SESSION_ID` 가 있으면 당신은 그 앙상블 안의 세션에서 돌고 있습니다.
앱을 잘못 건드리면 당신 자신과 다른 세션이 함께 멈추니 아래를 지키세요.

## 하지 말 것

- **앙상블을 끄거나 다시 켜지 않는다.** `taskkill`, `Stop-Process electron`, Electron 프로세스 끄기, 창 닫기 같은 일은 모두 금지입니다.
  당신이 도는 프로세스와 다른 세션의 작업이 함께 끊깁니다. 다시 시작이 필요하면 사용자에게 부탁합니다(아래 "다시 시작이 필요할 때").
- **`pnpm install`·`pnpm add`·`pnpm remove` 를 하지 않고 `node_modules` 를 지우지 않는다.**
  돌고 있는 Electron 파일이 잠겨 있어서 반쯤 깨진 채로 남습니다. `scripts/guard.mjs` 가 막습니다. 의존성을 바꿔야 하면 사용자에게 알립니다.
- **`pnpm dev`·`pnpm start` 로 띄우지 않는다.** 실제 앙상블과 같은 자료 폴더를 씁니다. 시험은 `pnpm try` 로 합니다.
- **`out/` 을 지우거나 손으로 고치지 않는다.** 앙상블을 켤 때 가장 먼저 읽는 코드입니다. 빌드가 필요하면 `pnpm build` 를 씁니다(다 빌드한 뒤 한 번에 바꿔 끼웁니다).
- 실제 자료 폴더(`%APPDATA%\Ensemble`)와 AI일감 기록(`%LOCALAPPDATA%\EnsembleTasks`)을 손으로 고치지 않는다.
- `C:\AICompany` 는 읽기만 한다(옛 앙상블). `C:\WorkHub\code-oss` 도 참고용이다.

## 바꾼 것을 앱에 넣는 법 (끄지 않고)

1. `pnpm typecheck` 와 `pnpm test` 가 통과하는지 본다.
2. 일을 다 마친 뒤 마지막에 **`pnpm pc:patch build`** 를 한 번 한다. `.build/pc` 에 서명한 패치가 생깁니다. 일반 패치는 끝자리가 자동으로 오릅니다. 큰 업데이트에는 `--bump feature`, 재설치가 필요한 변경에는 `--bump reinstall`을 붙입니다. 패치 빌드가 갱신한 package.json 버전도 변경 내역에 포함하세요.
3. 앙상블은 그 패치를 받아 두었다가, **일하는 세션이 하나도 없을 때** 끄지 않고 적용합니다.
   당신 세션도 일하는 중이므로 당신의 차례가 끝난 뒤에 적용됩니다.
   - 적용할 때 엔진이 다시 뜨므로 쉬는 세션들의 에이전트 프로세스도 다시 시작됩니다. 대화는 이어집니다.
   - 화면(`src/renderer`), 엔진(`src/core`), 다리(`src/preload`), 휴대폰 화면(`resources/ensemble-mobile`)은 이렇게 끄지 않고 바뀝니다.
4. 사용자에게 무엇이 바뀌었고 언제 적용되는지 짧게 알린다.

새 코드의 화면이 20초 안에 그려지지 않으면 앙상블이 그 패치를 빼고 하던 코드로 돌아갑니다. 엔진이 곧바로 죽어도 마찬가지로 되돌립니다.
그래도 패치를 만들기 전에 `pnpm try` 로 직접 띄워 보는 것이 좋습니다.

### 다시 시작이 필요할 때

메인 프로세스(`src/main`)나 Electron·`node_modules` 가 바뀐 패치는 끄지 않고 적용할 수 없습니다.
이때는 패치를 만든 뒤 사용자에게 **"설정 › 앙상블 업데이트 › 다시 시작"** 을 일하는 세션이 없을 때 눌러 달라고 말합니다. 직접 끄지 않습니다.

## 시험으로 띄우기

```powershell
pnpm try                # .build/try 에 따로 빌드해서 띄운다 (자료 .build/try/profile, 화면 조종 http://127.0.0.1:9339/json)
pnpm try --no-build     # 빌드 없이 지난번 것을 띄운다
pnpm try --fresh        # 시험 자료를 비우고 띄운다
pnpm try --stop         # 시험 앙상블만 끈다 (실제 앙상블은 건드리지 않는다)
```

시험 앙상블은 실제 앙상블과 자료·AI일감 기록·세션 버스를 나누지 않고, 패치·업데이트도 받지 않습니다.
창이 닫힐 때까지 기다리므로 배경 실행으로 띄우고, 끝나면 `pnpm try --stop` 으로 끕니다.
시험 앙상블에서 휴대폰 연결을 켜면 실제 앙상블과 포트가 겹칠 수 있으니 켜지 않습니다.

## 휴대폰

- 휴대폰 화면: `resources/ensemble-mobile`. 바꾸면 `version.json` 의 `ui` 를 올립니다. PC 패치에 같이 들어가 휴대폰은 다음 연결 때 새 화면을 씁니다.
- 휴대폰 앱(안드로이드): `mobile/android`. 바꾸면 `mobile/android/version.json` 의 버전을 올리고 `pnpm mobile:apk` 로 `.build/mobile/Ensemble.apk` 를 만듭니다.
  그 APK 와 정보 파일(`Ensemble.apk.json`)이 생기면, 이 PC 에 연결된 휴대폰 앱(2.1.5 이상)이 새 앱이 있다고 알림·알림 막대로 알리고 받게 합니다(NAS 에 올리지 않아도 됨).

## 사용자에게 먼저 물을 것

- NAS 에 올리기: `pnpm pc:patch publish`, `pnpm mobile:patch publish`, `pnpm mobile:relay`. 다른 PC·휴대폰에도 바로 퍼집니다.

## 수정 내역 올리기 (GitHub)

이 폴더는 git 저장소이고 수정 내역을 https://github.com/gun8709-sys/Ensemble 의 `main` 에 올리면서 작업합니다 (사용자 지시, 묻지 않고 올림).

- 일 하나를 끝내면(`pnpm typecheck`·`pnpm test` 통과, 리뷰 반영 뒤) **자기가 고친 파일만** 한국어 메시지로 커밋하고 `git push` 합니다.
  다른 세션의 미커밋 변경이 늘 있어서 그냥 `git pull --rebase` 는 거절됩니다. push 가 거절되면(원격이 앞서 있으면) `git pull --rebase --autostash` 로 맞춘 뒤 다시 push 합니다 (autostash 는 남의 변경을 그대로 되돌려 놓습니다).
- index(스테이징)는 모든 세션이 같이 씁니다. 커밋은 반드시 경로를 지정해 `git commit --only -m "<메시지>" -- <내 파일들>` 로 합니다 (새 파일은 먼저 `git add <그 파일>`). 경로 없는 `git commit` 은 남이 올려 둔 스테이징까지 실어 가므로 쓰지 않습니다.
- 한 파일에 남의 미커밋 변경이 섞여 있으면 자기 덩어리만 패치로 만들어 `git apply --cached` 로 올린 뒤 그 경로만 커밋하고, 끝나면 그 세션에 알립니다.
- 여러 세션이 같은 폴더를 함께 고칩니다. `git add -A`·`git add .` 를 쓰지 말고, 남의 고치던 파일을 함께 커밋하지 않습니다. `git reset --hard`·`git checkout -- <파일>`·`git stash` 처럼 작업 트리를 되돌리는 명령도 쓰지 않습니다.
- 강제 푸시(`--force`)와 기록 고쳐 쓰기는 하지 않습니다.
- 올리기 전에 비밀값·개인 경로(사용자 이름이 든 `C:\Users\...`)가 들어가지 않았는지 봅니다 (아래 약속).

## 그 밖의 약속

- 이 저장소는 공개입니다. 비밀값, NAS 주소·계정, 키 내용을 파일에 넣거나 출력하지 않습니다.
  (`~/.ensemble/keys/*.pem`, `~/.ensemble/nas.json`, `~/.aicompany/android/*` 는 읽어 쓰기만 하고 내용을 보이지 않습니다.)
- 화면 글·보고·주석은 한국어로 씁니다. 단추는 글 대신 그림을 두고, 설명은 마우스를 올리거나(PC) 길게 누르면(휴대폰) 보입니다.
- 자세한 구조와 명령은 `README.md` 에 있습니다.
