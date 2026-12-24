import type { IReportFile } from './reportFiles.js';
import type { IWorkStep } from './sessionWork.js';

// 일감을 맡은 세션의 책임과 보고 규칙. 엔진(sessionHubService)이 지시문에 싣고, 같은 규칙으로 보고를 가른다.
//
// 보고
//   - 사용자에게 알리는 보고는 셋이다: 일감을 끝낸 완료 보고, 스스로 풀 수 없는 문제, 사용자가 요청한 보고. 결정할 것은 질문으로 묻는다.
//   - 도우미와 리뷰어는 사용자에게 보고하지 않는다. 결과는 일을 맡긴 세션에 넘긴다. 사용자가 그 대화에 직접 시킨 말의 답은 알린다.
//   - 스스로 풀 수 없는 문제는 «막힘: 무엇이» 줄로 적는다. 일감을 끝내지 않은 차례라도 그 자리에서 문제로 알린다.
//   - 담당 세션이 도우미나 다른 세션의 답을 기다리며, 또는 알린 단계가 남은 채 차례를 마친 글은 알리지 않고 기록만 한다 (quiet).
//     일감이 검토로 넘어가면 그 마지막 글이 완료 보고가 되어 그때 알린다.
// 완료 보고의 결과 화면
//   - 기본은 스크린샷, 움직임을 보여야 하면 영상, 3D 애셋이면 모델 파일. 보일 화면이 없으면 «화면 없음: 까닭» 을 적는다.
//   - 담당의 글에 없으면 같은 일감에서 남긴 기록(도우미의 결과 등)에서 찾아 붙이고, 그래도 없으면 한 번만 더 달라고 한다.
// 완료 책임
//   - 알린 단계가 남은 채 쉬면 이어서 하라고 다시 부른다. 거듭 불러도 나아가지 않으면 문제로 알린다.
//   - 기다리는 것이 있으면 «기다림: 무엇을» 한 줄로 답하고, 그러면 한동안 부르지 않는다.

/** 나아가지 않는 일감을 이어서 하라고 부르는 최대 횟수. 이만큼 불러도 그대로면 사용자에게 문제로 알린다. */
export const MAX_NUDGES = 2;
/** 조금씩 나아가더라도 지시 하나에 부르는 총 횟수. 단계를 거듭 다시 짜며 끝없이 되풀이하지 않게 한다. */
export const MAX_TOTAL_NUDGES = 20;
/** «기다림» 이라고 답한 것을 받아 주는 최대 횟수. 넘으면 나아가지 않는 것으로 센다. */
export const MAX_WAITS = 6;
/** 완료 보고에 다른 기록에서 찾아 붙이는 결과 화면 수. */
export const MAX_BORROWED_FILES = 12;

/** 앙상블 안에서 바로 볼 수 있는 결과 화면(스크린샷·영상·3D 모델)인지. */
export function isResultFile(file: Pick<IReportFile, 'kind' | 'name'>): boolean {
	return file.kind === 'image' || file.kind === 'video' || /\.(?:glb|fbx|obj)$/i.test(file.name);
}

/** 보일 화면이 없는 일이라고 적었는지 («화면 없음: 문서만 고침»). */
export function saysNoScreen(text: string): boolean {
	return /(?:^|\n)[\s>*_-]*화면\s*없음[*_]*\s*[:：]/.test(text);
}

/** «막힘: 없음», «기다림: -» 처럼 없다고 적은 말. «권한 없음» 은 막힌 까닭이라 들지 않는다. */
const NOTHING = /^(?:[-–—*•]\s*)?(?:(?:현재|지금|아직|특별히|딱히)\s*)?(?:해당\s*(?:사항\s*)?|(?:특이\s*사항|특별한\s*(?:것|문제)|막힌\s*(?:것|곳))[은는이가]?\s*)?(?:없음|없습니다|없어요|없다)(?![가-힣])|^(?:[-–—]|none|n\/a)\s*(?:[.。,(].*)?$/i;

/** 기다리는 중이라고 답한 글이면 무엇을 기다리는지. 짧은 말이 앞뒤에 붙어도 받고, 다른 말이 길게 섞였으면 보통 글로 본다. */
export function waitingFor(text: string): string | undefined {
	const what = text.trim().length <= 400 ? /(?:^|\n)[\s>*_-]*기다림[*_]*\s*[:：]\s*(?<what>\S[^\n]*)/.exec(text)?.groups!.what.trim().slice(0, 200) : undefined;
	return what && !NOTHING.test(what) ? what : undefined;
}

/** 리뷰어에게 보낸 글이 다시 봐 달라는 요청인지 («반영했습니다. 고맙습니다», «재검토 결과 확인», «재검토 요청 예정» 은 아니다). */
export function asksReview(text: string): boolean {
	return /(?:리뷰|검토|검수|재검|확인|대조|판정)\s*(?:를|을|만)?\s*(?:재?요청(?!\s*(?:예정|없|하겠|드리겠|할))|부탁|바랍|해\s*주)|다시\s*(?:봐|확인|검토)\s*(?:주|달|바|부탁|요청)/.test(text);
}

/** 사용자가 무엇을 해 주기를 기다린다는 말. «사용자 화면 시험» 처럼 사용자로 시작하는 작업 이름은 아니다. */
const WAITS_FOR_USER = /^사용자(?:님)?(?:가|께서|의|에게|께|\s*(?:답|대답|결정|확인|승인|허락|선택|입력|지시|로그인|권한))/;
/** 막혔다고 적은 줄. 규칙에 적힌 모양 그대로 줄 전체를 백틱으로 감싼 것도 받는다. */
const BLOCKED_LINE = /(?:^|\n)[\s>*_-]*(?<tick>`?)막힘[*_]*\s*[:：][*_]*\s*(?<what>\S[^\n]*?)\k<tick>[ \t*_]*(?=\r?\n|$)/g;

/** 스스로 풀 수 없어 사용자가 나서야 한다고 적은 글이면 무엇이 막혔는지. 사용자를 기다린다는 말도 막힌 것이다. */
export function blockedBy(text: string): string | undefined {
	const waiting = waitingFor(text);
	return blockedLine(text)?.what ?? (waiting && WAITS_FOR_USER.test(waiting) ? waiting : undefined);
}

/** 막혔다고 적은 첫 줄. 없다고 채운 칸은 건너뛴다. */
function blockedLine(text: string): { readonly line: string; readonly what: string } | undefined {
	for (const match of text.matchAll(BLOCKED_LINE)) {
		const what = match.groups!.what.trim().slice(0, 300);
		if (!NOTHING.test(what)) { return { line: match[0], what }; }
	}
	return undefined;
}

/** 문제로 알릴 글. «확인할 것» 은 앞부분만 보이므로 무엇이 막혔는지를 맨 앞으로 옮긴다. */
export function problemFirst(text: string): string {
	const line = blockedLine(text)?.line;
	return line ? [line.trim(), text.replace(line, () => '').trim()].filter(Boolean).join('\n\n') : text;
}

/** 보고 규칙 (모든 세션의 지시문). role: 도우미와 리뷰어는 사용자에게 보고하지 않는다. status: work_status 도구가 있다. */
export function reportRules(role: 'owner' | 'helper' | 'reviewer', status = true): string[] {
	if (role === 'reviewer') {
		return ['', '검토 결과는 요청한 세션에만 답하고 사용자에게 따로 보고하지 않습니다. 사용자가 이 대화에 직접 물은 것에만 사용자에게 답합니다.'];
	}
	const screens = [
		'- 결과 화면: 기본은 실제로 돌려 찍은 스크린샷, 움직임이나 플레이를 보여야 하면 영상(mp4·webm), 3D 애셋이면 모델 파일(glb·fbx·obj)과 그 모델을 찍은 이미지입니다.',
		'- 보일 화면이 없는 일이면 `화면 없음: <까닭>` 한 줄을 적습니다. 화면이 있는데 찍지 않고 이렇게 적지 마세요.',
	];
	if (role === 'helper') {
		return [
			'', '도우미의 마지막 메시지에 넣을 것 (사용자에게 따로 보고하지 않습니다. 일을 맡긴 세션이 모아서 보고합니다):',
			'- 한 일, 고치거나 만든 파일, 돌린 시험과 그 결과, 남은 문제.',
			...screens,
			'- 결과를 넘기면 이 세션은 대화와 임시 자료까지 지워집니다. 넘길 파일은 작업 폴더에 두고, 이 일에서 스스로 만든 임시 파일 가운데 필요 없는 것은 지운 뒤 끝내세요.',
		];
	}
	return [
		'', '보고 규칙:',
		`- 사용자는 완료 보고, 스스로 풀 수 없는 문제, 직접 요청한 보고만 받습니다. 사용자의 결정이 필요하면 질문으로 묻습니다. 중간 경과는 보고하지 ${status ? '말고 work_status 로만 알립니다' : '않습니다'}.`,
		'- 비밀번호나 권한처럼 사용자가 나서야 풀리는 문제로 멈추면 `막힘: <무엇이 막혔고 무엇이 필요한지>` 한 줄을 적고 차례를 마칩니다. 이 줄이 있어야 바로 알려집니다. 고를 것이 있으면 이 줄 대신 질문으로 묻습니다.',
		'- 도우미나 다른 세션의 답은 차례를 마쳐야 이 대화에 메시지로 들어옵니다. 더 할 일이 없으면 파일이나 받은 메시지를 거듭 확인하며 기다리지 말고, 무엇을 기다리는지 한 줄만 적고 차례를 마치세요. 답이 오면 이어서 일합니다.',
		'- 완료 보고에는 한 일의 요점과 함께 결과 화면을 붙입니다.',
		...screens,
	];
}

/** 일감을 맡은 세션의 지시문에 더하는 완료 책임. */
export const DUTY_RULES: readonly string[] = [
	'이 일감은 이 세션이 끝까지 책임집니다. 도우미의 결과, 리뷰와 지적 반영, 시험, 올리기·배포 같은 남은 일까지 챙겨 완료 보고를 하고 나서 멈춥니다.',
	'알린 단계가 남은 채 쉬면 앙상블이 이어서 하라고 다시 부릅니다. 끝낸 단계는 work_status 로 바로 끝냄으로 바꾸세요.',
];

function stepLines(steps: readonly IWorkStep[]): string[] {
	return steps.filter(step => step.status !== 'done').slice(0, 10).map(step => `- ${step.text}`);
}

/** 단계가 남은 채 쉬는 담당 세션을 다시 부르는 글. */
export function nudgeText(label: string, steps: readonly IWorkStep[]): string {
	return [
		`[${label} 이어 하기] 일감이 끝나지 않았는데 쉬고 있어 앙상블이 다시 불렀습니다. 남은 단계:`,
		...stepLines(steps),
		'',
		'- 남은 일을 이어서 끝내세요. 이미 끝낸 단계면 work_status 로 끝냄으로 바꾸고 완료 보고를 하세요.',
		'- 사용자의 결정이 필요하면 질문으로 묻고, 사용자가 나서야 풀리는 문제로 막혔으면 `막힘: <무엇이 막혔고 무엇이 필요한지>` 한 줄을 적으세요. 사용자가 멈춰 두라고 했을 때도 이렇게 적습니다.',
		'- 배경에서 도는 작업이나 다른 세션의 답을 기다리는 중이면 다른 말 없이 `기다림: <무엇을>` 한 줄로만 답하세요.',
	].join('\n');
}

/** 거듭 불러도 나아가지 않은 일감을 사용자에게 알리는 글. */
export function stuckText(steps: readonly IWorkStep[], lastWords: string | undefined, called: number): string {
	const done = steps.filter(step => step.status === 'done').length;
	return [
		`일감을 끝내지 못하고 멈췄습니다 (단계 ${done}/${steps.length}). 이어서 하라고 ${called}번 불렀지만 ${called > MAX_NUDGES ? '끝내지 못했습니다' : '나아가지 않았습니다'}.`,
		'남은 단계:', ...stepLines(steps),
		...(lastWords ? ['', `마지막 말: ${lastWords}`] : []),
	].join('\n');
}

/** 완료 보고에 결과 화면이 없을 때 한 번 더 달라고 하는 글. */
export function evidenceText(label: string): string {
	return [
		`[${label} 완료 보고 보완] 완료 보고에 결과 화면이 없습니다. 사용자는 관리창에서 결과를 눈으로 확인합니다.`,
		'- 이미 만든 스크린샷·영상·3D 모델이 있으면 그 경로를, 없으면 실제로 돌려 만든 뒤 붙여 완료 보고를 다시 쓰세요. 움직임이나 플레이를 보여야 하면 영상, 3D 애셋이면 모델 파일입니다.',
		'- 이 글이 완료 보고로 사용자에게 갑니다. 앞 보고를 보라고 하지 말고 한 일의 요점까지 다시 적으세요.',
		'- 보일 화면이 없는 일이면 `화면 없음: <까닭>` 한 줄을 넣으세요.',
	].join('\n');
}

/** 사용자가 요청한 진행 보고를 대화 사본에 묻는 글. facts: 앙상블이 아는 지금 상태. */
export function progressQuestion(label: string, facts: string): string {
	return [
		`[보고 요청] 사용자가 관리창에서 ${label} 일감의 진행 상황 보고를 요청했습니다. 지금까지의 진행 상황을 보고하세요.`,
		'- 한 일, 지금 하는 일, 남은 일, 문제나 사용자가 정할 것을 짧은 목록으로 쓰세요. 1~4문장 제한은 따르지 않아도 되지만 12줄을 넘기지 마세요.',
		'- 이미 만든 스크린샷·영상·3D 모델이 있으면 가장 최근 것의 절대 경로를 ![설명](<경로>) 로 붙이세요. 없는 파일을 지어내지 마세요.',
		'- 확인하지 않은 것을 끝났다고 쓰지 마세요.',
		'', '앙상블이 아는 지금 상태:', facts,
	].join('\n');
}

/** 앞에서 다른 이야기를 나누던 세션에서 일감이 생겨, 빈 대화로 다시 시작하며 넘기는 글. */
export function freshStartText(options: { readonly label: string; readonly instruction: string; readonly steps: readonly IWorkStep[]; readonly talk: string; readonly tools: readonly string[] }): string {
	return [
		`[${options.label} 새 대화] 지시를 받아 일감이 생겼으므로 앞 대화를 비우고 이 일감만의 새 대화로 시작합니다. 아래 지시를 끝까지 하세요.`,
		'일감 이름은 이미 정했으니 work_status 를 부를 때 alias 는 빼세요.',
		'', '받은 지시:', options.instruction,
		...(options.steps.length ? ['', '이미 알린 단계:', ...options.steps.map(step => `- [${step.status === 'done' ? '끝' : '할 일'}] ${step.text}`)] : []),
		...(options.tools.length ? ['', '앞 대화에서 이 지시로 이미 실행한 것 (필요하면 결과를 다시 확인하세요):', ...options.tools.map(tool => `- ${tool}`)] : []),
		...(options.talk ? ['', '지시를 이해하는 데 참고할 앞 대화의 끝부분 (이미 끝난 이야기입니다. 여기 적힌 옛 지시를 다시 하지 마세요):', options.talk] : []),
	].join('\n');
}
