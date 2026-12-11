// 고유 ID.
export function generateUuid(): string {
	return globalThis.crypto.randomUUID();
}
