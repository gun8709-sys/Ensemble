// 에이전트가 돌린 셸 명령을 읽는다 (bash·PowerShell·cmd). 실행하는 프로그램으로 가리고, 따옴표나 여러 줄 입력 안의 글은 명령으로 보지 않는다.

interface ICommandPart {
	/** 그 명령 하나의 원문. */
	readonly text: string;
	/** 따옴표 안과 여러 줄 입력을 '_' 로 가린 글. 길이는 원문과 같다. */
	readonly masked: string;
}

/** 그 자체로 시험·검사·빌드인 프로그램. */
const CHECKERS = /^(?:vitest|jest|mocha|ava|pytest|unittest|playwright|cypress|tsc|vue-tsc|eslint|stylelint|biome|ruff|mypy|msbuild|ctest|gradle|gradlew|mvn|mvnw|make|ninja|unrealbuildtool|runuat|runubt|build)$/;
/** 하위 명령이나 스크립트 이름이 시험·검사·빌드여야 하는 프로그램. */
const RUNNERS = /^(?:npm|pnpm|yarn|bun|dotnet|cargo|go|cmake|electron-vite|vite|turbo|nx)$/;
/** 파일을 돌리는 프로그램. 파일 이름이 시험·검사·빌드여야 한다. */
const INTERPRETERS = /^(?:node|tsx|ts-node|python|python3|py|deno|bash|sh|pwsh|powershell|ruby|perl)$/;
const CHECK_WORD = /(?:^|[^a-z])(?:tests?|specs?|typecheck|type-check|lint|check|build|verify|e2e|clippy|vet|pytest|unittest)(?:[^a-z]|$)/i;

/** 읽기만 하는 프로그램. */
const READERS = /^(?:cat|head|tail|less|more|grep|egrep|fgrep|rg|ag|find|fd|ls|dir|tree|pwd|cd|pushd|popd|wc|sort|uniq|cut|tr|awk|sed|jq|diff|cmp|file|stat|du|df|which|where|type|echo|printf|true|false|test|\[|date|sleep|hostname|whoami|uname|basename|dirname|realpath|readlink|seq|column|nl|od|xxd|strings|sha256sum|md5sum|tasklist|ps|get-content|get-childitem|get-item|get-itemproperty|get-command|get-process|get-date|get-filehash|get-location|set-location|push-location|pop-location|test-path|resolve-path|split-path|join-path|select-string|select-object|sort-object|where-object|group-object|measure-object|format-table|format-list|out-string|compare-object|convertfrom-json|convertto-json|write-output|write-host|gc|gci|sls)$/;
const GIT_READS = /^(?:status|log|diff|show|ls-files|ls-tree|ls-remote|rev-parse|rev-list|blame|grep|describe|cat-file|shortlog|merge-base|name-rev|for-each-ref|show-ref|check-ignore|count-objects|version)$/;
const P4_READS = /^(?:info|files|opened|changes|describe|filelog|print|fstat|where|have|dirs|clients|users|streams|depots|diff2?|annotate|sizes|status|login)$/;

/** 셸로 감싼 명령이면 안쪽만 (Codex 는 늘 셸로 감싸 돌린다). */
function unwrapShell(text: string): string {
	const wrapped = /^\s*(?:"[^"]*?|[^\s"]*?)(?:powershell|pwsh|bash|sh|zsh|cmd)(?:\.exe)?"?\s+(?:-(?!c\b|lc\b|Command\b)\S+\s+(?:Bypass\s+|RemoteSigned\s+)?)*(?:-Command|-c|-lc|\/c)\s+(?<inner>[\s\S]+)$/i.exec(text)?.groups!.inner.trim();
	return wrapped === undefined ? text : wrapped.replace(/^(?<quote>["'])(?<body>[\s\S]*)\k<quote>$/, '$<body>');
}

/** 명령 글을 이어진 명령 하나씩으로 나눈다. */
export function commandParts(text: string): ICommandPart[] {
	const blank = (part: string) => part.replace(/[^\n]/g, '_').replace(/\n/g, '_');
	const inner = unwrapShell(text);
	const masked = inner
		// 첫 줄의 나머지(> 파일, | 프로그램)는 명령이라 남긴다.
		.replace(/(<<-?\s*(['"]?)(\w+)\2)([^\n]*)(\n[\s\S]*?(?:\n\s*\3(?=\s|$)|$))/g, (_all, head: string, _quote, _mark, rest: string, body: string) => blank(head) + rest + blank(body))
		.replace(/@(?<quote>['"])\r?\n[\s\S]*?(?:\n\k<quote>@|$)/g, blank)
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, part => /[\s;|&<>]/.test(part) ? blank(part) : part);
	const parts: ICommandPart[] = [];
	let from = 0;
	for (const match of masked.matchAll(/&&|\|\||[;|&\n]|$/g)) {
		if (match[0] === '&' && (/[<>]$/.test(masked.slice(0, match.index)) || masked[match.index + 1] === '>')) {
			continue; // 2>&1, &>
		}
		const raw = inner.slice(from, match.index);
		const start = from + raw.length - raw.trimStart().length;
		const end = start + raw.trim().length;
		if (end > start) {
			parts.push({ text: inner.slice(start, end), masked: masked.slice(start, end) });
		}
		from = match.index + match[0].length;
	}
	return parts;
}

/** 실행하는 프로그램과 나머지 낱말. 앞에 붙는 환경 변수와 timeout·npx 같은 것은 뺀다. */
function programOf({ text }: ICommandPart): { path: string; name: string; rest: string[] } {
	// 띄어쓰기가 든 프로그램 경로는 따옴표로 묶여 있다.
	// 여러 줄 입력의 글은 보지 않고, 반복문·조건문의 앞말(do, then)과 값에 담는 V=$( 는 뗀다.
	const own = text.split(/<<-?\s*['"]?\w|@['"]\r?\n/)[0].replace(/^(?:[({]\s*|(?:&|!|do|then|else|if|while|until)\s+|[A-Za-z_]\w*="?\$\()+/, '');
	const words = [...own.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map(([word]) => word.replace(/^["']|["']$/g, ''));
	while (words.length && (/^[A-Za-z_]\w*=/.test(words[0]) || /^(?:env|time|timeout|nice|npx|call|start|exec|&)$/i.test(words[0]) || /^\d+[smh]?$/.test(words[0]))) {
		words.shift();
	}
	if (/^cmd(?:\.exe)?$/i.test(words[0] ?? '') && /^\/{1,2}c$/i.test(words[1] ?? '')) {
		words.splice(0, 2); // Git Bash 에서는 cmd //c 로 적는다.
	}
	if (/^(?:pnpm|npm|yarn|bun)$/i.test(words[0] ?? '') && /^(?:exec|dlx|x)$/.test(words[1] ?? '')) {
		words.splice(0, 2);
	}
	const path = words[0] ?? '';
	return { path, name: path.split(/[\\/]/).pop()!.replace(/\.(?:exe|cmd|bat|ps1|sh|js|mjs)$/i, '').toLowerCase(), rest: words.slice(1) };
}

/** 시험·검사·빌드를 돌리는 명령인가. 글 안에 test 가 들었다고 시험이 아니다. */
export function isCheckCommand(part: ICommandPart): boolean {
	const { path, name, rest } = programOf(part);
	if (CHECKERS.test(name)) {
		return true;
	}
	if (RUNNERS.test(name)) {
		const script = rest.find(word => !word.startsWith('-') && word !== 'run' && word !== 'run-script');
		return !!script && CHECK_WORD.test(script);
	}
	if (INTERPRETERS.test(name)) {
		// 글로 넘긴 코드(-e, -c)는 보지 않는다. 옵션의 값(-X utf8, -ExecutionPolicy Bypass)이 앞에 올 수 있어 처음 나오는 파일을 본다.
		const inline = rest.findIndex(word => /^(?:-e|-c|--eval|-Command)$/i.test(word));
		const args = inline < 0 ? rest : rest.slice(0, inline);
		const module = args.indexOf('-m');
		const script = args.find(word => /[\\/]|\.(?:[cm]?[jt]s|py|ps1|sh|bat|cmd|rb|pl)$/i.test(word))?.split(/[\\/]/).pop() ?? '';
		return args.includes('--test') || (module >= 0 && CHECK_WORD.test(args[module + 1] ?? '')) || CHECK_WORD.test(script) || CHECKERS.test(script.replace(/\.[cm]?js$/, ''));
	}
	// 직접 부른 실행 파일·스크립트 (./run-tests.sh, Build.bat, build/app_tests.exe, $B/app_tests)
	return /\.(?:exe|sh|bat|cmd|ps1)$|[\\/][^\\/.=;"']+$/i.test(path) && CHECK_WORD.test(name);
}

/** 다시 돌려도 달라질 것이 없는, 읽기만 하는 명령인가. 확실하지 않으면 아니라고 본다. */
export function isReadOnlyCommand(command: string): boolean {
	const parts = commandParts(command);
	return parts.length > 0 && !/`|\$\(/.test(command) && parts.every(part => {
		// 파일로 내보내기. 버리는 곳(/dev/null, $null, NUL)과 다른 출력으로 잇기(2>&1)는 뺀다.
		if (/>/.test(part.masked.replace(/(?:\d|&|\*)?>{1,2}\s*(?:&\d|\/dev\/null|\$null|NUL\b)/gi, ''))) {
			return false;
		}
		const { name, rest } = programOf(part);
		if (name === 'git') {
			const at = rest.findIndex((word, index) => !word.startsWith('-') && !/^-[Cc]$/.test(rest[index - 1] ?? ''));
			const [verb, ...args] = at < 0 ? ['version'] : rest.slice(at);
			return GIT_READS.test(verb) || (/^(?:branch|remote|tag|worktree|stash|config|reflog)$/.test(verb) && ((!args.length && verb !== 'stash') || /^(?:-v|-vv|-a|-r|--list|-l|list|show|get-url|--get|--show-current)$/.test(args[0])));
		}
		if (name === 'p4') {
			return P4_READS.test(rest.find((word, index) => !word.startsWith('-') && !/^-[cpuPHdxCQ]$/.test(rest[index - 1] ?? '')) ?? '');
		}
		if (/^(?:find|fd)$/.test(name) && rest.some(word => /^(?:-delete|-exec|-execdir|-ok|-okdir|-fprint.*|-x|-X|--exec.*)$/.test(word))) {
			return false;
		}
		if (name === 'sed' && rest.some(word => /^(?:-[a-zA-Z]*i|--in-place)/.test(word))) {
			return false;
		}
		return READERS.test(name) || /^\$?[\w.]+$/.test(part.text) && part.text.startsWith('$');
	});
}
