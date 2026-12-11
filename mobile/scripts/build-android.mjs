/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// 휴대폰 앱(안드로이드 껍데기)을 만든다.
//   node mobile/scripts/build-android.mjs [--debug]
// 결과: .build/mobile/Ensemble.apk (시험용은 Ensemble-debug.apk)
// 배포 파일 이름에는 버전을 넣지 않는다. 버전(mobile/android/version.json)은 휴대폰의 앱 정보와 앱 안 설정에 보인다.
//
// 도구(Android SDK·Gradle·JDK 21)는 ENSEMBLE_ANDROID_TOOLS 폴더(sdk, gradle-*, jdk21)를 읽기만 한다.
// Gradle 이 쓰는 캐시는 .build/android/gradle-home 에 두고, 도구 폴더의 gradle-home/caches 는 읽기 전용 의존성 캐시로만 쓴다.
// 서명 키는 옛 앱과 같은 키(~/.aicompany/android)여야 옛 앱 위에 덮어 설치되고 페어링이 남는다.
// 화면 패치 공개키는 ~/.ensemble/keys/mobile-patch.pem 에서 꺼내 앱에 넣는다.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { patchKey, shellVersion } from './mobile-patch.mjs';
import { publicKeyText } from './patch-bundle.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const debug = process.argv.includes('--debug');

const tools = [process.env.ENSEMBLE_ANDROID_TOOLS, 'C:/AICompany/.cache/android'].find(dir => dir && fs.existsSync(path.join(dir, 'sdk')));
if (!tools) {
	throw new Error('Android 도구 폴더를 찾지 못했습니다. ENSEMBLE_ANDROID_TOOLS 에 sdk·gradle-*·jdk21 이 든 폴더를 지정하세요.');
}
const sdk = path.join(tools, 'sdk');
const gradleDir = fs.readdirSync(tools).filter(name => /^gradle-\d/.test(name)).sort().pop();
const jdk = [path.join(tools, 'jdk21'), process.env.JAVA_HOME].find(dir => dir && fs.existsSync(path.join(dir, 'bin', 'jlink.exe')));
if (!gradleDir || !jdk) {
	throw new Error('Gradle 또는 JDK 21 을 찾지 못했습니다.');
}

const { version, versionCode } = shellVersion();
const keyDir = path.join(os.homedir(), '.aicompany', 'android');
const keystore = path.join(keyDir, 'ensemble-release.jks');
const project = path.join(repoRoot, 'mobile', 'android');
fs.writeFileSync(path.join(project, 'local.properties'), `sdk.dir=${sdk.replace(/\\/g, '/')}\n`);

const gradleHome = path.join(repoRoot, '.build', 'android', 'gradle-home');
fs.mkdirSync(gradleHome, { recursive: true });
const env = {
	...process.env,
	JAVA_HOME: jdk,
	ANDROID_HOME: sdk,
	ANDROID_SDK_ROOT: sdk,
	GRADLE_USER_HOME: gradleHome,
	GRADLE_RO_DEP_CACHE: path.join(tools, 'gradle-home', 'caches'),
};
const args = ['--no-daemon', '--console=plain', '--offline', debug ? 'assembleDebug' : 'assembleRelease',
	`-PensembleVersion=${version}`, `-PensembleVersionCode=${versionCode}`, `-PensemblePatchKey=${publicKeyText(patchKey())}`];
if (!debug) {
	if (!fs.existsSync(keystore)) {
		throw new Error(`앱 서명 키가 없습니다: ${keystore} (옛 앱과 같은 키여야 덮어 설치됩니다)`);
	}
	env.ORG_GRADLE_PROJECT_ensembleKeyPassword = JSON.parse(fs.readFileSync(path.join(keyDir, 'signing.json'), 'utf8')).password;
	args.push(`-PensembleKeystore=${keystore}`);
}
const result = spawnSync(path.join(tools, gradleDir, 'bin', 'gradle.bat'), args, { cwd: project, env, stdio: 'inherit', shell: true, windowsHide: true });
if (result.status !== 0) {
	throw new Error('안드로이드 빌드 실패');
}
const kind = debug ? 'debug' : 'release';
const apk = path.join(project, 'app', 'build', 'outputs', 'apk', kind, `app-${kind}.apk`);
if (!fs.existsSync(apk)) {
	throw new Error(`APK 가 만들어지지 않았습니다: ${apk}`);
}
const out = path.join(repoRoot, '.build', 'mobile');
fs.mkdirSync(out, { recursive: true });
const target = path.join(out, debug ? 'Ensemble-debug.apk' : 'Ensemble.apk');
fs.copyFileSync(apk, target);
// PC 앙상블이 이 정보로 휴대폰에 새 앱이 있다고 알린다(배포용 APK 만). 크기가 APK 와 같아야 다 만든 것으로 본다.
if (!debug) {
	fs.writeFileSync(`${target}.json`, JSON.stringify({ version, versionCode, size: fs.statSync(target).size }) + '\n');
}
console.log(`APK: ${target} (버전 ${version}, versionCode ${versionCode})`);
