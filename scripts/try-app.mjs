// 시험용 앙상블을 실제 앙상블과 따로 띄운다. 앙상블 세션 안에서 앙상블을 고칠 때 쓰는 시험 실행이다.
//
//   node scripts/try-app.mjs              빌드해서 띄운다 (창이 닫힐 때까지 기다린다)
//   node scripts/try-app.mjs --no-build   빌드 없이 지난번 것을 띄운다
//   node scripts/try-app.mjs --fresh      시험 자료 폴더를 비우고 띄운다
//   node scripts/try-app.mjs --stop       띄워 둔 시험 앙상블만 끈다 (실제 앙상블은 건드리지 않는다)
//   --cdp <포트>                          화면 조종 포트 (기본 9339, http://127.0.0.1:9339/json)
//
// 실제 앙상블과 섞이지 않게:
//   - 코드는 .build/try/app 에 따로 빌드한다 (이 폴더의 out/ 은 실제 앙상블이 켤 때 쓰므로 건드리지 않는다).
//   - 자료는 .build/try/profile, AI일감 기록은 .build/try/tasks 에 둔다.
//   - 세션 버스에 붙지 않고, 패치·업데이트를 받지 않는다. 휴대폰 연결은 시험 자료에서 켜지 않은 한 꺼져 있다.

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tryDir = path.join(repoRoot, '.build', 'try');
const appDir = path.join(tryDir, 'app');
const profileDir = path.join(tryDir, 'profile');
const taskDir = path.join(tryDir, 'tasks');
const pidFile = path.join(tryDir, 'app.pid');
const args = process.argv.slice(2);
const has = name => args.includes(name);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};

/** 띄워 둔 시험 앙상블만 끈다. 기록해 둔 프로세스가 시험 폴더를 띄운 Electron 일 때만 그 프로세스 나무를 끈다. */
function stop() {
	let pid;
	try {
		pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
	} catch {
		console.log('띄워 둔 시험 앙상블이 없습니다.');
		return;
	}
	if (!Number.isInteger(pid) || pid <= 0) {
		fs.rmSync(pidFile, { force: true });
		return;
	}
	if (process.platform === 'win32') {
		const query = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' });
		const line = (query.stdout || '').trim();
		if (!line) {
			console.log('시험 앙상블이 이미 꺼져 있습니다.');
		} else if (!line.toLowerCase().includes(appDir.toLowerCase())) {
			console.log(`프로세스 ${pid} 는 시험 앙상블이 아니어서 끄지 않습니다.`);
		} else {
			spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
			console.log(`시험 앙상블(프로세스 ${pid})을 껐습니다.`);
		}
	} else {
		try {
			process.kill(pid);
			console.log(`시험 앙상블(프로세스 ${pid})을 껐습니다.`);
		} catch {
			console.log('시험 앙상블이 이미 꺼져 있습니다.');
		}
	}
	fs.rmSync(pidFile, { force: true });
}

function build() {
	const cli = path.join(repoRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
	fs.rmSync(path.join(appDir, 'out'), { recursive: true, force: true });
	const result = spawnSync(process.execPath, [cli, 'build', '--outDir', path.join(appDir, 'out')], { cwd: repoRoot, stdio: 'inherit' });
	if (result.status !== 0) {
		throw new Error('시험 앙상블 빌드가 실패했습니다.');
	}
	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, versionScheme: pkg.versionScheme, main: './out/main/index.js' }, null, '\t') + '\n');
	for (const dir of ['ensemble-mobile', 'icons']) {
		fs.rmSync(path.join(appDir, 'resources', dir), { recursive: true, force: true });
		fs.cpSync(path.join(repoRoot, 'resources', dir), path.join(appDir, 'resources', dir), { recursive: true });
	}
	fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
	fs.copyFileSync(path.join(repoRoot, 'scripts', 'task-event.mjs'), path.join(appDir, 'scripts', 'task-event.mjs'));
	fs.cpSync(path.join(repoRoot, 'scripts', 'session-chat'), path.join(appDir, 'scripts', 'session-chat'), { recursive: true });
}

function launch() {
	const electron = path.join(repoRoot, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
	if (!fs.existsSync(electron)) {
		throw new Error(`Electron 이 없습니다: ${electron}`);
	}
	if (has('--fresh')) {
		fs.rmSync(profileDir, { recursive: true, force: true });
		fs.rmSync(taskDir, { recursive: true, force: true });
	}
	fs.mkdirSync(profileDir, { recursive: true });
	fs.mkdirSync(taskDir, { recursive: true });
	const cdp = option('--cdp', '9339');
	const env = {
		...process.env,
		ENSEMBLE_PROFILE: profileDir,
		ENSEMBLE_TASK_DIR: taskDir,
		ENSEMBLE_NO_BUS: '1',
		ENSEMBLE_NO_UPDATE: '1',
		ENSEMBLE_NO_PATCH: '1',
		ENSEMBLE_LOCAL_PATCH_DIR: '',
		ENSEMBLE_NO_THROTTLE: '1',
		ENSEMBLE_TRY: '1',
	};
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.ELECTRON_RENDERER_URL;
	const child = spawn(electron, [appDir, `--remote-debugging-port=${cdp}`], { cwd: tryDir, env, stdio: 'inherit' });
	fs.writeFileSync(pidFile, String(child.pid));
	console.log(`시험 앙상블을 띄웠습니다 (프로세스 ${child.pid}, 자료 ${profileDir}, 화면 조종 http://127.0.0.1:${cdp}/json). 끄려면: node scripts/try-app.mjs --stop`);
	child.on('exit', code => {
		fs.rmSync(pidFile, { force: true });
		process.exitCode = code ?? 0;
	});
}

if (has('--stop')) {
	stop();
} else {
	fs.mkdirSync(appDir, { recursive: true });
	if (!has('--no-build') || !fs.existsSync(path.join(appDir, 'out', 'main', 'index.js'))) {
		build();
	}
	launch();
}
