import type { IChoice, IProviderOptions } from '@core/sessionHub';

/** "기본" 항목 이름. 모델을 고르지 않으면 실제로 쓰이는 모델을 알면 함께 보인다. */
export function defaultModelLabel(options: IProviderOptions, short = false): string {
	if (options.fallbackModel) {
		return `기본 · ${options.fallbackModel.label}`;
	}
	return short ? '기본' : '기본 모델';
}

/** 고른 모델(없으면 기본 모델)이 받는 생각 깊이만 남긴다. */
export function effortsFor(options: IProviderOptions, model: string | undefined): IChoice[] {
	const id = model || options.fallbackModel?.id;
	const allowed = id ? options.modelEfforts?.[id] : undefined;
	return allowed ? options.efforts.filter(effort => allowed.includes(effort.id)) : [...options.efforts];
}
