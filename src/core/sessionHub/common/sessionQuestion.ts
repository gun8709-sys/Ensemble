import { findMarkdownLinks, isAutoReadablePath } from './markdownPaths.js';
import type { IQuestionEntry, IQuestionImage, IQuestionItem, IQuestionOption, IQuestionPick } from './sessionHub.js';

// 에이전트 질문 규약.
//
//   질문: 어떤 화면 배치로 진행할까요?
//   1. 목록과 상세를 좌우로 배치
//   2. 상세를 별도 탭으로 열기
//
//   질문(여러 개): 함께 넣을 기능을 골라 주세요.
//   1. 검색
//   2. 정렬
//
// Jira 배정 세션은 첫 줄을 "[이슈키] 질문: …" 으로 시작한다. 선택지는 없어도 된다(자유 답변).
// 한 메시지에 질문이 여럿이면 카드 하나에 함께 보이고, 사용자가 모두 답한 뒤 한 번에 보낸다.
// 메시지는 마지막 선택지에서 끝나야 한다. 뒤에 다른 글이 이어지면 질문으로 보지 않는다.
// 그래야 일반 진행 보고의 숫자 목록을 질문으로 오인하지 않는다.
//
// 그림은 선택지 줄에 붙이는 것이 규약이지만, 에이전트가 선택지 위아래 줄이나 표, 질문 앞의 본문에 두기도 한다.
// 이름이나 번호가 맞는 선택지에 짝지어 주고, 짝을 찾지 못한 그림도 버리지 않고 이름과 함께 카드에 보인다.
// 틀린 그림을 보고 고르는 것이 그림이 떨어져 보이는 것보다 나쁘다. 확실하지 않으면 짝짓지 않는다.

interface IParsedQuestion {
	readonly issueKey: string | undefined;
	/** 질문이 하나면 그 질문, 여럿이면 줄인 이름. */
	readonly title: string;
	readonly detail: string | undefined;
	readonly options: readonly IQuestionOption[];
	readonly items: readonly IQuestionItem[];
	/** 질문 앞의 본문과 거기 있던 그림. */
	readonly context: string | undefined;
	readonly images: readonly IQuestionImage[];
}

// 빈칸을 읽는 \s* 를 잇달아 두지 않는다. «질문» 뒤에 빈칸이 길면 엔진 전체가 몇 초씩 멈춘다.
const QUESTION_LINE = /^(?:\[(?<key>[A-Za-z][A-Za-z0-9_]*-\d+)\]\s*)?질문(?:\s*\d{1,2}(?:\s*\/\s*\d{1,2})?)?(?:\s*[(\[](?<note>[^)\]\n]{1,20})[)\]])?\s*[:：]\s*(?<title>.+)$/;
/** 규약에 맞는지와 상관없이 질문을 꺼낸 줄. */
const QUESTION_START = /^(?:\[[A-Za-z][A-Za-z0-9_]*-\d+\]\s*)?질문[\s\d/.-]*(?:[(\[][^)\]]*[)\]]\s*)?[:：]/;
/** 묻는 줄이 아닌 «질문:» 줄: 이미 끝났다고 표시한 줄, 남의 말을 옮긴 줄, 없다고 적은 줄. */
const SETTLED_LINE = /^[^:：]*[(\[]\s*(?:(?:해결|완료|종료|답변?)\s?(?:됨|함|완료)?|리뷰어|사용자)\s*[)\]]\s*[:：]|[:：]\s*(?:(?:추가|따로|더|남은|다른|질문)(?:은|는|이|가)?\s+)*(?:없음|없습니다|없어요|-)[.!]?$/;
/** 물은 것을 되짚고 바로 아래에 적은 답. */
const ANSWER_LINE = /^(?:[-*•>]\s+)?[*_]*(?:답변?|대답)\s?\d{0,2}[*_]*\s?[:：]/;
const MULTIPLE_NOTE = /여러\s*(?:개|가지)|복수|다중|중복|모두/;
/** 질문 글이 여러 개를 고르라고 하는지. «모두 몇 개인가요», «모두 올릴지 골라 주세요» 같은 물음은 들지 않는다. */
const MULTIPLE_TITLE = /(?:여러\s*(?:개|가지)|복수|다중)[^\n]{0,12}(?:고르|골라|고를|선택)|모두\s*(?:다\s*)?(?:고르|골라|고를|선택)|(?:복수|다중|중복)\s*(?:선택|가능)/;
const SINGLE_TITLE = /하나만|하나를|한\s*(?:개|가지)만|중\s*(?:에서\s*)?하나/;
const OPTION_LINE = /^(?:[-*•]\s+)?(?<open>\*\*)?(?<number>\d{1,2})[.)](?<close>\*\*)?\s+(?<text>.+)$/;
const TABLE_LINE = /^\|.*\|$/;
const MAX_CONTEXT = 4000;
const MAX_IMAGES = 12;

/** 모든 에이전트에게 주는 공통 지시. 생성·재개·인계되는 세션이 같은 규약을 쓰게 한다. */
export function agentQuestionInstructions(issueKey: string | undefined): string {
	const head = issueKey ? `[${issueKey}] 질문: <질문 내용>` : '질문: <질문 내용>';
	return [
		'사용자의 결정이 필요하면 아래 형식으로 묻고, 그 메시지는 거기서 끝내세요. 앙상블이 관리창과 휴대폰에 질문 카드로 띄우고, 사용자가 고른 답을 이 대화로 보냅니다.',
		'',
		head,
		'1. <선택지>',
		'2. <선택지>',
		'',
		'- 선택지는 필요한 수만큼 쓰고, 자유 답변만 필요하면 선택지 없이 질문 줄만 씁니다.',
		'- 정할 것이 여럿이면(예: 상자와 나무) 선택지 하나로 섞지 말고, 같은 메시지에 `질문:` 줄과 그 선택지(1번부터)를 정할 것마다 따로 씁니다. 카드 하나에 함께 보이고, 사용자가 모두 고른 뒤 한 번에 답이 옵니다.',
		'- 물은 뒤에는 모든 질문의 답을 받을 때까지 다른 세션의 글이나 새 지시도 전하지 않습니다. 답 없이 할 수 있는 일을 먼저 끝내고 물으세요.',
		'- 여러 개를 골라도 되면 `질문(여러 개): <질문 내용>` 으로 씁니다.',
		'- 사용자는 대화를 열지 않고 카드만 보고 정합니다. 배경과 선택지의 차이를 질문 바로 아랫줄이나 선택지에 짧게 적습니다.',
		'- 화면 시안처럼 이미지를 보고 골라야 하면 선택지마다 그 줄 끝에 이미지를 붙입니다 (예: 1. 시안 A ![시안 A](<C:/작업 폴더/시안-a.png>)). 관리창과 휴대폰에 이미지와 고르기 버튼이 짝지어 보입니다. 본문이나 표에 따로 두지 마세요. 움직임을 보고 골라야 하면 같은 모양으로 영상(mp4·webm)을 붙입니다. 경로는 절대 경로로 쓰고 < > 로 감쌉니다.',
		'- 마지막 선택지 뒤에는 아무 글도 덧붙이지 않습니다. 전송 후기나 안내 문구도 쓰지 않습니다.',
		'- 진행 보고에서는 이 형식을 쓰지 않습니다.',
	].join('\n');
}

/** 화면이 저절로 읽어도 되는 그림 주소인지 보고 돌려준다. 네트워크 경로는 SMB 로 읽혀 로그인 정보가 새므로 버린다. */
function safeImage(target: string, localPath: string | undefined): string | undefined {
	if (localPath !== undefined) {
		return isAutoReadablePath(localPath) ? localPath : undefined;
	}
	// 웹 주소와 상대 경로(엔진이 작업 폴더 기준으로 푼다)만 쓴다.
	const relative = !!target && !/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[\\/]/.test(target);
	return /^https?:\/\//i.test(target) || relative ? target : undefined;
}

/** 글에서 마크다운 이미지를 모두 떼어 낸다. 공백 든 절대 경로·꺾쇠·%20·file: 를 읽는다 (markdownPaths.ts). */
function takeImages(text: string): { images: IQuestionImage[]; rest: string } {
	const images: IQuestionImage[] = [];
	let rest = '';
	let from = 0;
	for (const link of findMarkdownLinks(text)) {
		if (!link.image) {
			continue;
		}
		rest += text.slice(from, link.start);
		from = link.end;
		const src = safeImage(link.target.trim(), link.localPath);
		if (src) {
			images.push({ src, name: link.label.trim() || undefined });
		}
	}
	return { images, rest: rest + text.slice(from) };
}

/** 선택지 단추에 보일 글. 굵게 표시와 링크 주소는 빼고 이름만 남긴다. */
function plainLabel(text: string): string {
	let plain = '';
	let from = 0;
	for (const link of findMarkdownLinks(text)) {
		plain += text.slice(from, link.start) + link.label;
		from = link.end;
	}
	return (plain + text.slice(from)).replace(/\*\*(.+?)\*\*/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

/** 글 한 줄. code: 코드 블록 안이라 질문·선택지·그림으로 읽지 않는다. */
interface ILine {
	readonly text: string;
	readonly code: boolean;
}

/** 글을 줄로 나누고 코드 블록을 가린다. 한 줄에서 여닫는 코드와 닫히지 않은 코드 블록은 보통 글로 본다. */
function readLines(text: string): ILine[] {
	const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n').map(line => line.trimEnd());
	const code = new Set<number>();
	for (let i = 0; i < lines.length; i++) {
		const open = /^\s*(?<mark>`{3,}|~{3,})(?<info>.*)$/.exec(lines[i])?.groups;
		if (!open || open.mark[0] === '`' && open.info.includes('`')) {
			continue;
		}
		const close = lines.findIndex((line, at) => at > i && line.trim().length >= open.mark.length && !line.trim().replaceAll(open.mark[0], ''));
		while (i < close) {
			code.add(i++);
		}
		if (close >= 0) {
			code.add(close);
		}
	}
	return lines.map((line, index) => ({ text: line, code: code.has(index) }));
}

/** 들여 쓴 칸 수. 탭은 네 칸으로 센다. */
function indentOf(line: string): number {
	return /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;
}

/** 글에서 떼어 낸 그림과 그 짝을 찾을 실마리. */
interface IFoundImage extends IQuestionImage {
	/** 그림을 가리키는 글. 앞 묶음부터 본다: 그림 이름, 같은 줄의 글, 표의 같은 줄, 표의 같은 칸. */
	readonly texts: readonly (readonly string[])[];
	/** 선택지 번호로 읽어도 되는 수. 그림 이름과 표의 «번호» 칸에서만 얻는다. */
	readonly numbers: readonly number[];
	/** 그림이 있던 줄의 자리와 들여 쓴 칸 수. */
	readonly line: number;
	readonly indent: number;
}

const NUMBER_HEAD = /^(?:번호|순번|(?:선택지|시안|옵션|안)(?:\s*번호)?|#|no\.?)$/i;
/** 무엇의 그림인지 알려 주지 않는 표 머리. */
const PLAIN_HEAD = /^(?:그림|이미지|사진|화면|스크린샷|미리\s*보기|시안|모습|image|preview|screenshot)$/i;

/** 이름 앞에 적힌 선택지 번호: «2», «2번», «2. 어둡게», «시안 2 휴대폰». 1.5배·2개·2번 실행 같은 수는 번호가 아니다. */
function numberIn(name: string): number[] {
	const match = /^\s*(?:시안|선택지|옵션|안)\s*[-#]?\s*(\d{1,2})(?=$|\s|번|[.):：,_-](?!\d))/.exec(name)
		?? /^\s*(\d{1,2})\s*(?:$|[.):：](?!\d)|안(?=$|[\s.):：,_-])|번(?=\s*(?:$|[.):：,_-]|시안|안|선택지|옵션|화면|그림|이미지|사진|모습|배치|휴대폰|PC)))/i.exec(name);
	return match ? [Number(match[1])] : [];
}

/** 표에서 그림을 떼어 낸다. 이름 없는 그림에는 그 줄과 칸의 머리를 이름으로 준다. */
function takeImagesFromTable(table: readonly string[], line: number, indent: number): IFoundImage[] {
	const rows = table.map(row => row.slice(1, -1).split('|').map(cell => {
		const taken = takeImages(cell);
		const text = plainLabel(taken.rest);
		return { images: taken.images, text: /^:?-*:?$/.test(text) ? '' : text };
	}));
	const head = (column: number) => rows[0][column]?.text ?? '';
	const cellNumber = (text: string) => numberIn(text.replace(/^(\d{1,2})[.)]$/, '$1'));
	return rows.flatMap((row, at) => row.flatMap((cell, column) => cell.images.map(image => {
		const others = row.map((other, index) => ({ text: other.text, head: at > 0 ? head(index) : '', index })).filter(other => other.index !== column && other.text && !PLAIN_HEAD.test(other.text));
		const above = rows.flatMap((other, index) => index !== at && other[column]?.text && !PLAIN_HEAD.test(other[column].text) ? [other[column].text] : []);
		const first = others.find(other => !/^[\d.,%]+$/.test(other.text)) ?? others.find(other => !NUMBER_HEAD.test(other.head));
		const rowName = first && (/^[\d.,%]+$/.test(first.text) ? `${first.head} ${first.text}`.trim() : first.text);
		const numbered = NUMBER_HEAD.test(row[0].text) || NUMBER_HEAD.test(head(0));
		return {
			src: image.src, name: image.name ?? ([rowName, above[0]].filter(Boolean).join(' · ') || undefined),
			texts: [[image.name ?? ''], [cell.text], others.map(other => other.text), above],
			numbers: [
				...numberIn(image.name ?? ''),
				...others.filter(other => NUMBER_HEAD.test(other.head) || /^\D|안$/.test(other.text)).flatMap(other => cellNumber(other.text)),
				...above.filter(text => numbered || /\D/.test(text)).flatMap(cellNumber),
			],
			line: line + at, indent,
		};
	})));
}

/** 여러 줄에서 그림을 떼어 낸다. 그림만 있던 줄과 그림이 든 표, 그림의 이름이 된 줄은 남은 글에서 뺀다. */
function takeImagesFromLines(lines: readonly ILine[]): { images: IFoundImage[]; rest: string[] } {
	const images: IFoundImage[] = [];
	const rest: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const { text, code } = lines[i];
		if (code || !text.trim()) {
			rest.push(...(text.trim() ? [text] : []));
			continue;
		}
		if (!TABLE_LINE.test(text.trim())) {
			const taken = takeImages(text);
			const caption = plainLabel(taken.rest.replace(/^\s*(?:[-*•>]\s+)?/, '')).replace(/[\s:：|·,—–-]+$/, '');
			// 이름 없는 그림 하나 앞에 적은 글은 그 그림의 이름이다 («전: ![](a.png)»).
			const naming = taken.images.length === 1 && !taken.images[0].name && caption.length <= 40 ? caption : '';
			images.push(...taken.images.map(image => ({
				src: image.src, name: image.name ?? (naming || undefined), texts: [[image.name ?? ''], [caption]],
				numbers: [...numberIn(image.name ?? ''), ...(/^(?:시안|선택지|옵션|안)?\s*-?\d{1,2}\s*(?:번|안)?$/.test(caption) ? numberIn(caption) : [])], line: i, indent: indentOf(text),
			})));
			if (!taken.images.length || caption && !(naming && /[:：]\s*\**\s*$/.test(taken.rest))) {
				rest.push(taken.rest.trimEnd());
			}
			continue;
		}
		const start = i;
		while (i < lines.length && !lines[i].code && TABLE_LINE.test(lines[i].text.trim())) {
			i++;
		}
		const table = lines.slice(start, i--).map(line => line.text.trim());
		const found = takeImagesFromTable(table, start, indentOf(text));
		images.push(...found);
		if (!found.length) {
			rest.push(...table);
		}
	}
	return { images, rest };
}

/** 견줄 글과 선택지 이름. */
interface IName {
	/** 소문자로 바꾸고 문장 부호를 뺀 글. 로마자·숫자 사이의 띄어쓰기와 숫자 사이의 점·줄표는 남긴다 (v1.2 와 v12, 1.5배와 15배는 다르다). */
	readonly key: string;
	/** «시안 A»·«A안»·«A: 밝음» 의 A. */
	readonly letter: string | undefined;
	/** 띄어쓰기·로마자·숫자가 없는 한 낱말. 앞부분만 같다고 짝으로 믿기에는 흔하다 («배포» 와 «배포 전»). */
	readonly common: boolean;
}

/** 선택지를 부르는 말에 글자 하나를 붙인 이름 (시안 A, A안, plan b). */
const LETTER_NAME = /^(?:(?:시안|안|옵션|선택지|타입|버전) ?|(?:plan|option|type|version) )?(?<letter>[a-z])(?<rest>.*)$/;

function nameOf(text: string): IName {
	const key = text.toLowerCase().trim().replace(/[\s*_`'"“”‘’.,:：()[\]<>—–-]+/g, (run: string, at: number, whole: string) => {
		const before = whole[at - 1] ?? '';
		const next = whole[at + run.length] ?? '';
		const between = /[a-z0-9]/.test(before) && /[a-z0-9]/.test(next);
		if (/\d/.test(next) && /(?:^|\s)[–-]$/.test(run) && (at === 0 || /^\s/.test(run))) {
			return between ? ' -' : '-'; // 음수
		}
		return !between ? '' : /\d/.test(before) && /\d/.test(next) && run.length === 1 && run.trim() ? run.replace(/[—–]/, '-') : ' ';
	});
	const named = LETTER_NAME.exec(key)?.groups;
	return { key, letter: named && cutsCleanly(named.letter, named.rest) ? named.letter : undefined, common: !/[a-z0-9]|\S[\s·/_-]+\S/i.test(text.trim()) };
}

/** 띄어쓰기만 다른 이름을 같게 본다. 숫자 사이의 띄어쓰기는 남긴다. */
function squash(key: string): string {
	return key.replace(/(?<!\d) | (?!\d)/g, '');
}

/** 이름이 head 에서 끝나고 rest 가 덧붙은 말인지. 숫자·로마자 중간이거나(시안 1|0, v1|.2, A|/B) 둘을 잇는 말(A와 B)이면 아니다. */
function cutsCleanly(head: string, rest: string): boolean {
	return !(/[a-z0-9]$/.test(head) && /^[^\p{L}\p{N}\s]*[a-z0-9]|^[+#%]/u.test(rest)) && !/^ ?(?:와|과|및|vs(?![a-z]))/.test(rest);
}

/** long 이 short 로 시작하면 덧붙은 나머지. 이름이 깨끗이 끊기지 않으면 undefined. */
function restAfter(long: string, short: string): string | undefined {
	const target = squash(short);
	for (let i = target.length; target && i < long.length; i++) {
		const head = squash(long.slice(0, i));
		if (head.length >= target.length) {
			return head === target && cutsCleanly(long.slice(0, i), long.slice(i)) ? long.slice(i) : undefined;
		}
	}
	return undefined;
}

/** 글과 똑같은 이름의 선택지. 똑같은 것이 없으면 같은 글자(시안 A 와 A안)의 선택지. */
function sameNames(text: IName, labels: readonly IName[]): number[] {
	const where = (test: (label: IName) => boolean) => labels.flatMap((label, index) => test(label) ? [index] : []);
	const same = text.key ? where(label => squash(label.key) === squash(text.key)) : [];
	return same.length || !text.letter || !/^(?:안|시안|타입|버전)?$/.test(LETTER_NAME.exec(text.key)!.groups!.rest) ? same : where(label => label.letter === text.letter);
}

/** 앞부분이 같은 선택지의 자리. 둘 이상 맞거나 다른 선택지도 함께 적었으면 -1. */
function nearName(text: IName, labels: readonly IName[]): number {
	const long = (name: IName) => name.key.length > 1 || /[a-z0-9]/.test(name.key);
	if (!long(text) || /^\d+$/.test(text.key)) {
		return -1;
	}
	// 그림 이름이 통째로 든 선택지가 먼저다. «상자 크게» 는 «상자» 가 아니라 «상자 크게: 넓음» 의 그림이다.
	const outside = labels.flatMap((label, index) => restAfter(label.key, text.key) === undefined ? [] : [index]);
	if (outside.length) {
		return outside.length === 1 ? outside[0] : -1;
	}
	const inside = labels.flatMap((label, index) => {
		const rest = long(label) ? restAfter(text.key, label.key) : undefined;
		return rest === undefined || /^\d+$/.test(label.key) && rest.startsWith('번') ? [] : [{ index, rest, size: squash(label.key).length }];
	}).sort((a, b) => b.size - a.size);
	const [best, second] = inside;
	const mixed = best && labels.some((label, index) => index !== best.index && label.key.length > 1 && squash(best.rest).includes(squash(label.key)));
	return !best || mixed || second?.size === best.size ? -1 : best.index;
}

/**
 * 그림마다 짝이 되는 선택지의 자리, 모르면 -1. 이름을 먼저 보고, byNumber 인 그림은 이름이 맞지 않을 때 번호로도 찾는다.
 * near: 그 그림이 이 선택지 가까이 있는지. 흔한 낱말의 앞부분만 맞은 것을 믿을지 정할 때 본다.
 */
function findPlaces(images: readonly IFoundImage[], options: readonly IDraftOption[], byNumber: (image: IFoundImage) => boolean, near: (index: number, place: number) => boolean): number[] {
	const labels = options.map(option => nameOf(option.label));
	// 선택지 이름도 그림 이름도 수일 때(1. 2줄, 그림 1·2·3): 이름과 맞지 않는 수가 하나라도 있으면 모두 번호로 본다.
	const digits = (image: IFoundImage) => /^\d{1,2}$/.test(image.name ?? '');
	const numbered = images.some(image => digits(image) && !labels.some(label => label.key === image.name));
	// 선택지 이름에 제 번호가 있으면(1. 시안 10, 2. 시안 11) 그림의 번호는 그 번호를 가리킨다. «시안 1» 은 1번 선택지가 아니다.
	const own = options.map(option => /\D/.test(option.label) ? numberIn(option.label)[0] : undefined);
	const placeOf = (number: number) => own.some(value => value !== undefined) ? own.indexOf(number) : options.findIndex(option => option.value === String(number));
	const found = images.map(image => {
		const tiers = image.texts.map(tier => tier.flatMap(text => {
			// «2. 어둡게» 는 번호를 뗀 이름으로도 본다.
			const bare = text.replace(/^\s*\d{1,2}\s*(?:번(?=[\s.:：)])|[.):：](?!\d))[\s.:：)]*/, '');
			return bare && bare !== text ? [nameOf(text), nameOf(bare)] : text && !(numbered && image.texts[0] === tier && digits(image)) ? [nameOf(text)] : [];
		}));
		for (const tier of tiers) {
			const same = new Set(tier.flatMap(text => sameNames(text, labels)));
			if (same.size === 1) {
				return { place: [...same][0], weak: false };
			}
		}
		const alike = tiers.flat().flatMap(text => {
			const place = nearName(text, labels);
			return place < 0 ? [] : [{ place, weak: text.key.length < labels[place].key.length ? text.common : labels[place].common }];
		});
		const strong = alike.find(match => !match.weak);
		const number = !strong && byNumber(image) ? image.numbers.map(placeOf).find(index => index >= 0) : undefined;
		return strong ?? (number !== undefined ? { place: number, weak: false } : alike[0] ?? { place: -1, weak: false });
	});
	// 흔한 낱말의 앞부분만 맞은 것은 선택지를 견주는 그림일 때(둘 이상의 선택지에 그림이 있을 때)나 가까이 있을 때만 믿는다.
	const several = new Set(found.map(match => match.place).filter(place => place >= 0)).size > 1;
	return found.map((match, index) => match.weak && !several && !near(index, match.place) ? -1 : match.place);
}

interface IDraftOption {
	readonly value: string;
	readonly label: string;
	description: string[];
	images: IQuestionImage[];
}

interface IDraftQuestion {
	readonly issueKey: string | undefined;
	readonly title: string;
	readonly multiple: boolean;
	readonly detail: string[];
	readonly options: IDraftOption[];
	images: IQuestionImage[];
}

/** 이름이 없거나 차례뿐인(a, b, c) 그림들인지. 이런 그림만 선택지에 차례로 붙인다. */
function inOrder(images: readonly IFoundImage[]): boolean {
	return images.every(image => !image.name && !image.texts.flat().some(Boolean))
		|| images.every((image, index) => /^[a-z]$/i.test(image.name ?? '') && (index === 0 || images[index - 1].name!.toLowerCase() < image.name!.toLowerCase()));
}

/** 선택지 밖에 있던 그림의 자리. */
interface ILooseImage {
	readonly image: IFoundImage;
	/** 바로 앞의 선택지. 첫 선택지보다 앞이면 -1. */
	readonly owner: number;
	/** 앞이나 뒤의 선택지에 바로 붙어 있는 그림. */
	readonly beside: boolean;
}

/** 선택지 밖의 그림을 선택지에 짝짓고, 짝을 찾지 못한 것을 돌려준다. gaps: 선택지마다 다음 선택지까지의 줄. */
function pairImages(loose: readonly ILooseImage[], options: readonly IDraftOption[], gaps: readonly (readonly ILine[])[]): IQuestionImage[] {
	const last = options.length - 1;
	const plain = (image: IFoundImage): IQuestionImage => ({ src: image.src, name: image.name });
	const bare = options.every(option => !option.images.length);
	const between = loose.filter(entry => entry.owner >= 0 && entry.owner < last);
	const tail = loose.filter(entry => entry.owner === last);
	// 그림을 선택지 앞줄에 둔 글인지 (그림, 선택지, 그림, 선택지). 첫 선택지 앞과 선택지 사이마다 그림이 있고 끝에는 없다.
	const leading = bare && last > 0 && !tail.length && loose.some(entry => entry.owner < 0 && entry.beside) && options.every((_, index) => index === last || between.some(entry => entry.owner === index));
	// 선택지마다 아랫줄에 그림을 둔 글의 «1번 화면» 은 그 선택지의 첫 화면이다.
	const under = !leading && (between.length > 0 || !bare);
	const places = findPlaces(loose.map(entry => entry.image), options, image => !under || loose.some(entry => entry.image === image && entry.owner < 0),
		(index, place) => between.includes(loose[index]) && (place === loose[index].owner || leading && place === loose[index].owner + 1));
	// 첫 선택지 위에 그림이 여럿이면 다른 선택지에 붙은 수만큼만 그 선택지의 것이다. 더 위의 그림은 질문에 딸린 화면이다.
	const each = Math.max(0, ...options.map((_, index) => between.filter(entry => entry.owner === index).length));
	const ahead = new Set(loose.filter(entry => entry.owner < 0 && entry.beside).slice(-each));
	let shift: number | undefined = 0;
	if (leading) {
		const own = loose.filter((entry, index) => places[index] >= 0 && places[index] === entry.owner).length;
		const next = loose.filter((entry, index) => places[index] >= 0 && places[index] === entry.owner + 1).length;
		const blankFirst = gaps.slice(0, last).map(gap => !gap[0]?.text.trim());
		const blankLast = gaps.slice(0, last).map(gap => !gap.at(-1)?.text.trim());
		const apart = blankFirst.every((blank, index) => blank && !blankLast[index]) ? 1 : blankLast.every((blank, index) => blank && !blankFirst[index]) ? 0 : undefined;
		// 이름이 맞은 쪽, 빈 줄로 나뉜 쪽을 차례로 본다. 그래도 모르면 이름 있는 그림은 정하지 않는다.
		shift = !!own !== !!next ? next ? 1 : 0 : apart ?? (inOrder(loose.map(entry => entry.image)) ? 1 : undefined);
	}
	if (bare && loose.length === options.length && loose.length > 1 && !between.length && (!tail.length || tail.length === loose.length)
		&& places.every(place => place < 0) && inOrder(loose.map(entry => entry.image))) {
		options.forEach((option, index) => option.images.push(plain(loose[index].image)));
		return [];
	}
	// 끝에 남은 그림: 다른 선택지에 그림이 있고 마지막 선택지에만 없으면 그 선택지의 것이다.
	const pictured = (index: number) => options[index].images.length > 0 || between.some(entry => entry.owner === index);
	const others = options.slice(0, -1).map((_, index) => pictured(index));
	const spare = tail.filter(entry => places[loose.indexOf(entry)] < 0);
	const toLast = !options[last].images.length && spare.length === tail.length && (tail.length === 1 ? others.some(Boolean) : others.every(Boolean));
	const left: IQuestionImage[] = [];
	loose.forEach((entry, index) => {
		const guess = entry.owner === last ? toLast && (entry.beside || inOrder([entry.image])) ? last : -1
			: shift === undefined || entry.owner < 0 && !(shift && ahead.has(entry)) ? -1 : entry.owner + shift;
		const place = places[index] >= 0 ? places[index] : guess;
		(place >= 0 ? options[place].images : left).push(plain(entry.image));
	});
	return left;
}

/** 선택지 줄들을 찾는다. 1번에서 시작하는 것을 먼저 찾고, 없으면 4·5 처럼 이어지는 번호를 찾는다. */
function findOptions(lines: readonly ILine[], first: boolean): { index: number; groups: Record<string, string>; number: number; indent: number }[] {
	const listed = lines.flatMap((line, index) => {
		const groups = line.code ? undefined : OPTION_LINE.exec(line.text.trim())?.groups;
		return groups ? [{ index, groups, number: Number(groups.number), indent: indentOf(line.text) }] : [];
	});
	const follow = (start: typeof listed[number]) => {
		const run = [start];
		for (const line of listed) {
			// 더 들여 쓴 번호는 선택지 설명 안의 목록이다.
			if (line.index > run[run.length - 1].index && line.number === run[run.length - 1].number + 1 && line.indent < start.indent + 2) {
				run.push(line);
			}
		}
		return run;
	};
	const ones = listed.filter(line => line.number === 1);
	const start = ones.find(line => ones.every(other => line.indent <= other.indent)) ?? listed.find(line => follow(line).length > 1) ?? (first ? undefined : listed[0]);
	return start ? follow(start) : [];
}

/** 질문 줄 하나와 그 아래 줄들을 읽는다. last: 메시지의 마지막 질문이다. 규약에 맞지 않으면 undefined. */
function parseSection(match: RegExpExecArray, lines: readonly ILine[], first: boolean, last: boolean): IDraftQuestion | undefined {
	const found = findOptions(lines, first);
	if (found.length === 1) {
		return undefined;
	}
	const head = lines.slice(0, found[0]?.index);
	const intro = takeImagesFromLines(head);
	// 선택지가 없는 자유 답변 질문은 질문 줄이 메시지의 끝 근처여야 한다. 배경을 적은 목록·표·들여 쓴 줄은 길어도 된다.
	if (!found.length && intro.rest.length > 3) {
		const prose = head.filter(line => !line.code && line.text.trim() && !/^(?:[-*•]\s|[|>]|\d{1,2}[.)]\s|\s{2,}|\t)/.test(line.text));
		if (prose.length > 3 || prose.some(line => /^#{1,6}\s/.test(line.text))) {
			return undefined;
		}
	}
	const title = takeImages(match.groups!.title);
	const options = found.map(({ groups, number }): IDraftOption => {
		const { images, rest } = takeImages(groups.text);
		const value = String(number);
		const label = plainLabel(groups.open && !groups.close ? rest.replace('**', '') : rest).replace(/(?<=[\s:：])[—–-]+$/, '').replace(/(?<![\s:：])[\s:：]+$/, '');
		return { value, label: label || images.find(image => image.name)?.name || `선택지 ${value}`, description: [], images };
	});
	const edge = Math.min(...found.map(option => option.indent)) + 2;
	const gaps = found.map((option, index) => lines.slice(option.index + 1, found[index + 1]?.index));
	const describe = (option: IDraftOption, rest: readonly string[]) => option.description.push(...rest.map(line => plainLabel(line.replace(/^\s*[-*•]\s+/, ''))).filter(Boolean));
	// 첫 선택지 바로 앞에 잇달아 놓인 그림 줄.
	let above = head.findLastIndex(line => line.text.trim()) + 1;
	while (intro.images.some(image => image.line === above - 1)) {
		above--;
	}
	const loose: ILooseImage[] = [
		...title.images.map(image => ({ image: { ...image, texts: [[image.name ?? '']], numbers: numberIn(image.name ?? ''), line: -1, indent: 0 }, owner: -1, beside: false })),
		...intro.images.map(image => ({ image, owner: -1, beside: image.line >= above })),
	];
	const detail = [...intro.rest];
	gaps.forEach((gap, owner) => {
		// 마지막 선택지 뒤: 들여 쓴 줄은 그 선택지의 설명이고, 그림이나 그림 표는 선택지에 짝짓는다. 다른 글이 있으면 질문이 아니다.
		const closing = owner === gaps.length - 1;
		const inner = (line: ILine) => indentOf(line.text) >= edge;
		const taken = takeImagesFromLines(closing ? gap.map(line => inner(line) ? line : { text: '', code: false }) : gap);
		describe(options[owner], taken.rest);
		options[owner].images.push(...taken.images.filter(image => image.indent >= edge).map(({ src, name }) => ({ src, name })));
		loose.push(...taken.images.filter(image => image.indent < edge).map(image => ({ image, owner, beside: true })));
		if (closing) {
			const outer = gap.filter(line => !inner(line) || !line.text.trim());
			const trailing = takeImagesFromLines(outer);
			const blank = outer.findIndex(line => !line.text.trim());
			loose.push(...trailing.images.map(image => ({ image, owner, beside: blank < 0 || image.line < blank })));
			detail.push(...trailing.rest);
		}
	});
	if (detail.length - intro.rest.length > (last ? 0 : 3)) {
		return undefined;
	}
	return {
		issueKey: match.groups!.key, title: plainLabel(title.rest) || '질문',
		multiple: options.length > 0 && (MULTIPLE_NOTE.test(match.groups!.note ?? '') || MULTIPLE_TITLE.test(title.rest)) && !SINGLE_TITLE.test(title.rest),
		detail: detail.map(line => line.trim()), options,
		images: options.length ? pairImages(loose, options, gaps) : loose.map(({ image }) => ({ src: image.src, name: image.name })),
	};
}

function finishItem(draft: IDraftQuestion, index: number): IQuestionItem {
	return {
		id: String(index + 1), title: draft.title, detail: draft.detail.length ? draft.detail.join('\n') : undefined,
		options: draft.options.map(option => ({
			label: option.label, value: option.value, description: option.description.length ? option.description.join('\n') : undefined,
			image: option.images[0]?.src, images: option.images.length ? option.images : undefined,
		})),
		multiple: draft.multiple || undefined,
		images: draft.images.length ? draft.images.slice(0, MAX_IMAGES) : undefined,
	};
}

/** 카드 이름: 질문이 하나면 그 질문, 여럿이면 «질문 2개: 상자 / 나무». */
export function questionTitle(items: readonly IQuestionItem[]): string {
	return items.length === 1 ? items[0].title : `질문 ${items.length}개: ${items.map(item => item.title).join(' / ')}`;
}

/** 줄에서 제목 기호와 굵게 표시를 뗀 글. «질문:» 으로 시작하는지 볼 때 쓴다. */
function questionLine(line: ILine): string {
	return line.code ? '' : line.text.trim().replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').replace(/^(\[[^\]]+\]\s*)\*\*/, '$1').replace(/^((?:\[[^\]]+\]\s*)?질문[^:：]{0,24}[:：])\*\*/, '$1');
}

/** 물은 것을 되짚거나 «없음» 이라고 적은 줄인지. 이런 줄은 질문도, 읽지 못한 질문도 아니다. */
function isSettled(lines: readonly ILine[], index: number): boolean {
	return SETTLED_LINE.test(questionLine(lines[index])) || ANSWER_LINE.test(lines.slice(index + 1).find(line => line.text.trim())?.text.trim() ?? '');
}

/**
 * 에이전트의 마지막 메시지가 질문 규약을 따르면 질문으로 해석한다.
 * 규약에 맞지 않으면 undefined 를 돌려준다.
 */
export function parseAgentQuestion(text: string): IParsedQuestion | undefined {
	const lines = readLines(text);
	const heads = lines.flatMap((line, index) => {
		const match = QUESTION_LINE.exec(questionLine(line));
		return match && !isSettled(lines, index) ? [{ index, match }] : [];
	});
	// 끝에서부터 거슬러 올라가며 이어진 질문을 모은다. 규약에 맞지 않는 데서 멈추고, 그 앞은 본문으로 본다.
	const drafts: IDraftQuestion[] = [];
	let begin = lines.length;
	for (let i = heads.length - 1; i >= 0; i--) {
		const draft = parseSection(heads[i].match, lines.slice(heads[i].index + 1, heads[i + 1]?.index), i === 0, i === heads.length - 1);
		if (!draft) {
			break;
		}
		drafts.unshift(draft);
		begin = heads[i].index;
	}
	if (!drafts.length) {
		return undefined;
	}
	// 앞말의 그림은 이름이 맞는 선택지에만 짝짓는다. 보고에 붙인 화면이 우연히 선택지 수와 같을 수 있다.
	const before = lines.slice(0, begin);
	const options = drafts.flatMap(draft => draft.options);
	const shown = takeImagesFromLines(before).images;
	const places = findPlaces(shown, options, () => false, () => false);
	const loose = shown.map(({ src, name }): IQuestionImage => ({ src, name })).filter((image, index) => {
		options[places[index]]?.images.push(image);
		return places[index] < 0;
	});
	const context = before.map(line => line.text).join('\n').trim();
	const items = drafts.map(finishItem);
	return {
		issueKey: drafts.map(draft => draft.issueKey).find(Boolean),
		title: questionTitle(items),
		detail: items.length === 1 ? items[0].detail : undefined,
		options: items.length === 1 ? items[0].options : [],
		items,
		context: context ? (context.length > MAX_CONTEXT ? `…${context.slice(-MAX_CONTEXT)}` : context) : undefined,
		images: loose.slice(-MAX_IMAGES),
	};
}

/** «질문:» 줄이 코드 블록 밖에 있는데 규약에 맞지 않아 카드로 만들지 못하는 글인지. 이런 글은 보고로 넘기면 질문이 묻힌다. */
export function looksLikeQuestion(text: string): boolean {
	const lines = readLines(text);
	return lines.some((line, index) => QUESTION_START.test(questionLine(line)) && !isSettled(lines, index)) && !parseAgentQuestion(text);
}

/** Claude 의 질문 도구(AskUserQuestion) 입력을 카드의 질문으로 바꾼다. 물은 것이 없으면 빈 목록. */
export function askedQuestions(input: Readonly<Record<string, unknown>>): IQuestionItem[] {
	const text = (value: unknown): string => typeof value === 'string' ? value : '';
	const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(item => !!item && typeof item === 'object') as Record<string, unknown>[] : [];
	return records(input['questions']).map((question, index) => {
		const title = takeImages(text(question['question']) || '질문');
		return {
			id: String(index + 1), title: title.rest.trim() || '질문', multiple: question['multiSelect'] === true || undefined,
			images: title.images.length ? title.images : undefined,
			options: records(question['options']).map(option => {
				const label = takeImages(text(option['label']));
				const description = takeImages(text(option['description']));
				const preview = takeImages(text(option['preview']));
				const images = [...label.images, ...description.images, ...preview.images];
				return {
					label: plainLabel(label.rest) || images.find(image => image.name)?.name || text(option['label']), value: text(option['label']),
					description: description.rest.trim() || undefined, preview: preview.rest.trim() ? preview.rest.replace(/^\s*\n|\s+$/g, '') : undefined,
					image: images[0]?.src, images: images.length ? images : undefined,
				};
			}),
		};
	});
}

/** 카드의 질문들. 옛 기록과 권한 요청은 질문 하나로 본다. */
export function questionItems(entry: Pick<IQuestionEntry, 'title' | 'detail' | 'options' | 'items'>): readonly IQuestionItem[] {
	return entry.items?.length ? entry.items : [{ id: '1', title: entry.title, detail: entry.detail, options: entry.options }];
}

/** 선택지에 딸린 그림 모두. */
export function optionImages(option: Pick<IQuestionOption, 'image' | 'images'>): readonly IQuestionImage[] {
	return option.images ?? (option.image ? [{ src: option.image }] : []);
}

/** 카드에 나오는 그림을 정해진 순서로 모두: 질문마다 그 그림과 선택지의 그림, 끝으로 앞말의 그림. 휴대폰은 이 차례로 그림을 받는다. */
export function questionImages(entry: Pick<IQuestionEntry, 'title' | 'detail' | 'options' | 'items' | 'images'>): readonly IQuestionImage[] {
	return [
		...questionItems(entry).flatMap(item => [...(item.images ?? []), ...item.options.flatMap(optionImages)]),
		...(entry.images ?? []),
	];
}

/** 받은 답을 질문에 맞게 다듬는다. 모르는 질문과 선택지는 버리고, 하나만 고르는 질문에는 하나만 남긴다. */
export function readPicks(items: readonly IQuestionItem[], answer: string | readonly IQuestionPick[]): IQuestionPick[] {
	if (typeof answer === 'string') {
		const text = answer.trim();
		// 글 하나로 온 답은 첫 질문의 것이다. 질문이 여럿이면 통째로 직접 쓴 답이 된다.
		// 값이 먼저다. 이름이 «2» 인 1번 선택지가 2번을 고른 답을 가로채면 안 된다.
		const options = items.length === 1 ? items[0].options : [];
		const option = [answer, text].flatMap(value => options.filter(candidate => candidate.value === value))[0] ?? options.find(candidate => candidate.label === text);
		return option ? [{ id: items[0].id, values: [option.value] }] : text ? [{ id: items[0].id, values: [], text }] : [];
	}
	return items.flatMap(item => {
		const pick = answer.find(candidate => candidate.id === item.id);
		const values = item.options.map(option => option.value).filter(value => pick?.values.includes(value));
		const text = pick?.text?.trim();
		return values.length || text ? [{ id: item.id, values, ...(text && { text }) }] : [];
	});
}

/** 고른 답 하나를 글로: «1. 둥근 상자, 3. 네모 상자». 직접 쓴 글은 뒤에 붙인다. */
export function pickText(item: IQuestionItem, pick: IQuestionPick, separator = '\n'): string {
	const chosen = item.options.filter(option => pick.values.includes(option.value))
		.map(option => /^\d{1,2}$/.test(option.value) && option.value !== option.label ? `${option.value}. ${option.label}` : option.label).join(', ');
	return chosen && pick.text ? `${chosen}${separator}덧붙임: ${pick.text}` : chosen || pick.text || '';
}

/**
 * 답에 적은 첨부의 PC 경로를 이름만 남긴다 (휴대폰·일감 기록·검색에 보이는 글). 엔진이 저장한 파일은 이름 앞의 <시각>-<번호>- 도 뺀다.
 * 경로는 줄 끝까지이므로 한 줄로 잇거나 줄이기 전의 글에 쓴다.
 */
export function withoutAnswerPaths(text: string): string {
	return text.replace(/첨부 파일: (?:(?:[A-Za-z]:)?\\(?:[^\n]*\\)?|\/(?:[^\n]*\/)?)(?:(?<=[\\/]attachments[\\/][^\\/\n]+[\\/])[a-z0-9]+-[a-z0-9]+-)?/g, '첨부 파일: ');
}

/** 세션에 보낼 답 글. 질문이 여럿이면 질문마다 한 줄씩 짝지어 쓴다. */
export function answerText(items: readonly IQuestionItem[], picks: readonly IQuestionPick[]): string {
	if (items.length === 1) {
		return picks.length ? pickText(items[0], picks[0]) : '';
	}
	return ['[질문 답변]', ...answerLines(items, picks)].join('\n');
}

function answerLines(items: readonly IQuestionItem[], picks: readonly IQuestionPick[]): string[] {
	return items.flatMap(item => {
		const pick = picks.find(candidate => candidate.id === item.id);
		return pick ? [`- ${item.title} → ${pickText(item, pick, ' / ')}`] : [];
	});
}

/** 답한 카드 여러 장의 답을 한 글로 잇는다. 한 장이면 그 답 그대로이고, titled 면 한 장이어도 물은 것과 짝지어 쓴다. */
export function joinedAnswers(cards: readonly IQuestionEntry[], titled = false): string {
	if (cards.length === 1 && !titled) {
		return cards[0].answer ?? '';
	}
	return cards.length ? ['[질문 답변]', ...cards.flatMap(card => card.picks?.length ? answerLines(questionItems(card), card.picks) : [`- ${card.title} → ${card.answer}`])].join('\n') : '';
}
