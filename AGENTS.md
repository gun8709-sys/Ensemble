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
- 실제 자료 폴더(`data/`, 옛 경로 `%APPDATA%\Ensemble`·`%LOCALAPPDATA%\EnsembleTasks`)를 손으로 고치거나 지우지 않는다. `git clean -ff` 도 쓰지 않는다. `data/tests`·`data/reviews` 아래의 자기가 만든 폴더는 지워도 된다.
- 파일을 찾을 때는 `src`·`test` 처럼 폴더를 정한다. 저장소 전체를 훑으면 `data/` 속 사본이 섞인다.
- `C:\AICompany` 는 읽기만 한다(옛 앙상블). `C:\WorkHub\code-oss` 도 참고용이다.

## 기능을 더하거나 고칠 때

세션·대화·일감 기록 말고는 모두 `src/modules/<이름>` 의 모듈로 만든다. 본체(`src/core`, `src/renderer/src/views`)에 새 기능을 바로 넣지 않는다. 만드는 법은 README 의 "기능 모듈" 에 있다.

## 바꾼 것을 앱에 넣는 법 (끄지 않고)

1. `pnpm typecheck` 와 `pnpm test` 가 통과하는지 본다.
2. 검증과 리뷰를 마친 뒤 **`pnpm pc:patch build`** 를 한 번 한다. `.build/pc` 에 서명한 패치가 생깁니다. 일반 패치는 끝자리가 자동으로 오릅니다. 큰 업데이트에는 `--bump feature`, 재설치가 필요한 변경에는 `--bump reinstall`을 붙입니다. 패치 빌드가 갱신한 package.json 버전도 변경 내역에 포함하세요.
3. 아래 세 곳 배포 절차에 따라 GitHub와 NAS에 즉시 올립니다. 앙상블은 그 패치를 받아 두었다가, **일하는 세션이 하나도 없을 때** 끄지 않고 적용합니다.
   당신 세션도 일하는 중이므로 당신의 차례가 끝난 뒤에 적용됩니다.
   - 적용할 때 엔진이 다시 뜨므로 쉬는 세션들의 에이전트 프로세스도 다시 시작됩니다. 대화는 이어집니다.
   - 화면(`src/renderer`), 엔진(`src/core`), 다리(`src/preload`), 휴대폰 화면(`resources/ensemble-mobile`)은 이렇게 끄지 않고 바뀝니다.
4. 사용자에게 무엇이 바뀌었고 언제 적용되는지 짧게 알린다.

새 코드의 화면이 20초 안에 그려지지 않으면 앙상블이 그 패치를 빼고 하던 코드로 돌아갑니다. 엔진이 곧바로 죽어도 마찬가지로 되돌립니다.
그래도 패치를 만들기 전에 `pnpm try` 로 직접 띄워 보는 것이 좋습니다.

### 다시 시작이 필요할 때

메인 프로세스(`src/main`)나 Electron·`node_modules` 가 바뀐 패치는 끄지 않고 적용할 수 없습니다.
이때는 패치를 만든 뒤 사용자에게 **"설정 › 앙상블 업데이트 › 다시 시작"** 을 일하는 세션이 없을 때 눌러 달라고 말합니다. 직접 끄지 않습니다.

### 패치로 할 수 없을 때: 설치 파일을 항상 만든다

패치로 넣을 수 없을 만큼 큰 변화면 **설치 파일(`EnsembleSetup.exe`)까지 만들어야 일이 끝난 것입니다** (사용자 지시, 묻지 않고 만듦). 패치만 만들고 끝내지 않습니다.

- **설치 파일이 필요한 변화**: Electron 버전, 패치에 들지 않는 실행 파일·`node_modules`·동봉 파일(Node, 세션 채팅 서버, `resources/icons`), exe 아이콘·정보, 설치 화면(`setup.iss`), 옛 설치본에서 새 코드가 돌지 않는 변화. 이런 변화는 `--bump reinstall` 로 올립니다.
- **필요 없는 변화**: 패치에 드는 것(`out/`, 휴대폰 화면, `scripts` 의 일부)만 바뀐 때. `src/main` 이 바뀌어 다시 시작해야 하는 패치와 `--bump feature` 도 여기에 듭니다.
- 가르기 어려우면 설치 파일도 만듭니다.

만드는 차례 (도구는 저장소 밖 `C:\WorkHub\WorkFlow\EnsembleInstaller` 의 `prepare.mjs`·`setup.iss`):

1. `pnpm pc:patch build --bump reinstall` 로 패치를 만들고, 같은 코드에서 `pnpm pc:exe` 와 `pnpm test` 를 돌립니다. 준비 도구가 `package.json`·exe·패치의 버전이 모두 같은지와 `.test-out` 을 봅니다. rcedit 을 못 찾으면 `RCEDIT` 에 `C:\WorkHub\_tools\rcedit\bin\rcedit.exe` 를 줍니다.
2. `node prepare.mjs` 로 준비 폴더 `stage-<빌드 번호>` 를 만듭니다. 이 도구의 `repo` 는 `C:/WorkHub/ensemble` 로 고정돼 있습니다. 별도 작업 트리에서 빌드했으면 도구 폴더의 사본에서 `repo` 는 그 작업 트리로, `hubRoot` 는 `C:/WorkHub` 로 바꿔 씁니다.
3. Inno Setup 6 의 `ISCC.exe "/DStage=<준비 폴더 절대 경로>" setup.iss` 로 `EnsembleSetup.exe` 를 만들고, 파일 속성의 버전이 패치와 같은지 봅니다. 사본에서 만들었으면 `C:\WorkHub\WorkFlow\EnsembleInstaller\EnsembleSetup.exe` 로 옮깁니다.
4. 설치 파일이 준비된 **뒤에** NAS 에 패치를 게시합니다. `reinstall` 패치는 옛 설치본이 받지 못하고 다시 설치하라고만 알리기 때문입니다.
5. 완료 보고에 설치 파일 경로와 버전, 다시 설치해야 하는 까닭을 적습니다.

설치 파일에는 NAS 중계 주소가 들어 있습니다. 공개 저장소나 GitHub Releases 에 올리지 않습니다. 앙상블이 돌고 있는 이 PC 에서 에이전트가 직접 설치하지도 않습니다.

### 작업 관리자에 보이는 이름

소스에서 도는 앙상블은 `node_modules` 의 `electron.exe` 로 돌아, 그대로 두면 작업 관리자에 `Electron` 으로 보입니다.
`pnpm pc:brand` 가 이름·아이콘을 바꾼 사본을 `.build/electron` 에 만들고, 앙상블이 다음에 켜질 때 스스로 바꿔 끼웁니다(경로는 그대로라 방화벽 허용과 자동 실행이 유지됩니다).
Electron 을 다시 설치하거나 버전을 올리면 이름이 돌아가므로 `pnpm pc:brand` 를 한 번 더 돌립니다. 돌고 있는 `electron.exe` 를 손으로 바꾸지 않습니다.
`node_modules` 를 교차점으로 빌려 쓰는 작업 트리에서는 돌지 않습니다. 실제 폴더에서 돌리거나 `node scripts/pc-brand.mjs --root C:\WorkHub\ensemble` 로 돌립니다.
바꿔 끼운 뒤 앙상블이 켜지지 않으면 `.build\electron\electron-<버전>-original.exe` 를 `node_modules\electron\dist\electron.exe` 로 베껴 되돌립니다.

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
  그 APK 와 정보 파일(`Ensemble.apk.json`)이 생기면, 이 PC 에 연결된 휴대폰 앱(2.1.5 이상)이 새 앱이 있다고 알림·알림 막대로 알리고 받게 합니다.

## 작업 완료 즉시 로컬·GitHub·NAS 배포

사용자가 앙상블 작업의 세 곳 배포를 사전 승인했습니다. 사용자가 해당 작업에서 따로 보류를 지시하지 않으면 검증과 리뷰가 끝난 즉시 추가 확인 없이 진행합니다. 도우미가 나눠 작업할 때는 담당 세션이 취합해 한 번만 배포합니다.

1. 다른 세션의 미완성 변경이 섞이면 별도 작업 트리에서 이번 변경을 검증하고 빌드합니다. PC 패치는 위 절차로 한 번만 만들어 실제 로컬 앙상블이 감시하는 저장소의 `.build/pc`에 둡니다. 별도 빌드 시 서명된 ZIP을 먼저 놓고 `pc.json`을 마지막에 원자적으로 교체합니다.
2. 아래 GitHub 절차에 따라 버전 변경까지 커밋하고 `main`에 푸시합니다.
3. 로컬에서 검증한 동일한 PC 패치를 `pnpm pc:patch publish`로 NAS에 즉시 올립니다. 버전·빌드 번호·파일 해시가 준비한 패치와 일치하는지 먼저 확인합니다. 재빌드되는 `--bump`와 `--min-base`는 게시할 때 붙이지 않습니다.
4. 변경된 휴대폰 화면은 `pnpm mobile:patch build`와 `pnpm mobile:patch publish`로 배포합니다. Android 앱도 변경했으면 두 명령에 `--shell .build/mobile/Ensemble.apk`를 붙입니다. 중계 코드 변경은 `pnpm mobile:relay`로 배포합니다.
5. GitHub 원격 커밋과 로컬·NAS 패치의 서명, 버전, 빌드 번호와 파일 해시를 대조합니다. 더 최신 패치가 있으면 변경 포함 여부를 확인하고 누락 시 최신본에 통합합니다. 실패한 곳은 원인을 해결해 재시도하고 미완료 상태를 알립니다.

문서나 작업 지침만 바뀌면 로컬과 GitHub에 반영하고 앱 버전은 유지합니다.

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
