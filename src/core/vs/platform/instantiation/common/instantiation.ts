// VS Code 의 서비스 식별자 대신 쓰는 자리표. 새 앱은 의존성 주입을 쓰지 않는다.
export interface ServiceIdentifier<T> {
	readonly id: string;
	readonly type?: T;
}

export function createDecorator<T>(id: string): ServiceIdentifier<T> {
	return { id };
}
