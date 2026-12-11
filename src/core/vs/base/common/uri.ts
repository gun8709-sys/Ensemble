// 엔진은 file:// 주소를 파일 경로로 바꿀 때만 URI 를 쓴다.
import { fileURLToPath } from 'node:url';

export const URI = {
	parse(value: string): { readonly fsPath: string } {
		return { fsPath: fileURLToPath(value) };
	},
};
