/** 마지막 대화 패널을 떠난 뒤에만 기록의 보관 시간을 센다. */
export function createChatHistoryLifetime(evict: (id: string) => void, delayMs: number) {
	const sessions = new Map<string, { readers: number; timer?: ReturnType<typeof setTimeout> }>();
	return {
		retain(id: string): () => void {
			const slot = sessions.get(id) ?? { readers: 0 };
			sessions.set(id, slot);
			clearTimeout(slot.timer);
			slot.readers++;
			let released = false;
			return () => {
				if (released) return;
				released = true;
				if (--slot.readers === 0) {
					slot.timer = setTimeout(() => {
						if (slot.readers || sessions.get(id) !== slot) return;
						sessions.delete(id);
						evict(id);
					}, delayMs);
				}
			};
		},
	};
}