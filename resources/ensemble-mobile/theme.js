// 휴대폰 화면의 첫 그림부터 고른 테마(밝기·색)를 입힌다. index.html 의 <head> 에서 app.css·app.js 보다 먼저 돈다.
// 이것이 없으면 로딩 화면이 늘 종이(베이지)로 그려져, 다른 색 테마를 고른 휴대폰에서는
// 앱의 로딩 화면(그 테마 색) → 웹 로딩 화면(베이지) → 앱 화면(그 테마 색)으로 바탕이 바뀌어 보였다.
// 고르는 방법은 app.js 의 readTheme·applyTheme 과 같다 (휴대폰 앱에 저장한 것을 먼저, 없으면 이 주소의 저장소).
(function () {
	'use strict';
	var MODES = ['system', 'light', 'dark'];
	var PALETTES = ['paper', 'aurora', 'ocean', 'forest', 'blossom', 'sunset', 'nebula'];
	var saved = null;
	try {
		var bridge = window.EnsembleApp;
		saved = bridge && bridge.uiTheme ? JSON.parse(bridge.uiTheme()) : null;
	} catch (error) {
		saved = null;
	}
	if (!saved || !saved.mode) {
		try {
			saved = JSON.parse(localStorage.getItem('ensemble.theme') || 'null');
		} catch (error) {
			saved = null;
		}
	}
	var mode = saved && MODES.indexOf(saved.mode) >= 0 ? saved.mode : 'system';
	var palette = saved && PALETTES.indexOf(saved.palette) >= 0 ? saved.palette : 'paper';
	var dark = mode === 'dark' || (mode === 'system' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
	var html = document.documentElement;
	html.setAttribute('data-mode', dark ? 'dark' : 'light');
	html.setAttribute('data-palette', palette);
	html.style.colorScheme = dark ? 'dark' : 'light';
})();
