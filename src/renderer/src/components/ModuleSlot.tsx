// 켜져 있는 기능이 이 자리에 끼우는 것들.

import { ComponentType, Fragment } from 'react';
import type { IModuleView } from '@modules/view';
import { MODULE_VIEWS } from '@modules/views';
import { isOn } from '../lib/modules';
import { useStore } from '../lib/store';

/** 자리에 끼울 화면 조각. order 가 있으면 그 순서, 없으면 기능 목록 순서. */
function pieces(name: keyof IModuleView): { readonly id: string; readonly order: number; readonly Piece: ComponentType }[] {
	return Object.entries(MODULE_VIEWS).flatMap(([id, view], index) => {
		const item = view[name];
		if (!item) { return []; }
		return typeof item === 'function' ? [{ id, order: index, Piece: item }] : [{ id, order: item.order, Piece: 'Section' in item ? item.Section : item.Row }];
	}).sort((a, b) => a.order - b.order);
}

export function ModuleSlot({ name }: { name: keyof IModuleView }) {
	const shown = useStore(state => pieces(name).filter(item => isOn(state.snapshot, item.id)).map(item => item.id).join());
	return <>{pieces(name).filter(item => shown.split(',').includes(item.id)).map(({ id, Piece }) => <Fragment key={id}><Piece /></Fragment>)}</>;
}
