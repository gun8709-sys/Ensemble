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

/**
 * 세션의 모델 고르기 목록. 에이전트가 알려 준 실제 모델(modelInUse)을 알면 고른 항목 이름에 판까지 보인다.
 * 모델을 고르지 않았으면 "기본 · Opus 5.5", 계열만 골랐으면(opus) "Opus 5.5".
 * 고른 모델이 목록에서 빠졌어도(CLI 업데이트 등) 무엇을 골랐는지 보이게 끝에 붙인다.
 */
export function sessionModelChoices(options: IProviderOptions, session: { readonly model?: string; readonly modelInUse?: string }): IChoice[] {
	if (!options.models.length) {
		return [];
	}
	const inUse = session.modelInUse;
	const first = { id: '', label: !session.model && inUse ? `기본 · ${inUse}` : defaultModelLabel(options) };
	const family = (label: string) => label.toLowerCase().split(' ')[0];
	const models = options.models.map(choice => choice.id === session.model && inUse && family(inUse) === family(choice.label) ? { ...choice, label: inUse } : choice);
	const missing = session.model && !options.models.some(choice => choice.id === session.model) ? [{ id: session.model, label: inUse ?? session.model }] : [];
	return [first, ...models, ...missing];
}
