// 찾은 낱말 칠하기. 글을 이루는 요소는 건드리지 않고 브라우저의 강조 기능(CSS Custom Highlight)으로 칠해,
// 마크다운으로 그린 글에도 그대로 쓴다. 색은 index.css 의 ::highlight(found-words) 에 있다.

const NAME = 'found-words';

/** 요소 안에서 낱말이 적힌 자리들. 굵은 글씨 등으로 쪼개져 적힌 낱말은 찾지 못한다. */
export function wordRanges(element: Element, words: readonly string[]): Range[] {
	const ranges: Range[] = [];
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode as Text;
		const lower = node.data.toLowerCase();
		if (lower.length !== node.data.length) {
			continue; // 소문자로 바꾸며 길이가 달라지는 글자가 있으면 자리를 맞출 수 없다.
		}
		for (const word of words) {
			for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
				const range = new Range();
				range.setStart(node, at);
				range.setEnd(node, at + word.length);
				ranges.push(range);
			}
		}
	}
	return ranges;
}

/** 요소들 안의 낱말을 칠한다. 앞서 칠한 것은 지워진다. 돌려준 함수를 부르면 이번에 칠한 것을 지운다. */
export function paintWords(elements: Iterable<Element>, words: readonly string[]): () => void {
	const highlight = new Highlight();
	for (const element of elements) {
		for (const range of wordRanges(element, words)) {
			highlight.add(range);
		}
	}
	CSS.highlights.set(NAME, highlight);
	return () => {
		if (CSS.highlights.get(NAME) === highlight) {
			CSS.highlights.delete(NAME);
		}
	};
}
