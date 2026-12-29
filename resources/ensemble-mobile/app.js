// 앙상블 모바일 화면. PC 의 앙상블이 내려주고, 휴대폰 앱(웹뷰)이나 브라우저가 띄운다.
// 빌드 없이 그대로 쓰는 스크립트다. PC 와는 /remote/* 주소로만 이야기한다.
(function () {
	'use strict';

	/** 휴대폰 앱이 넣어 주는 다리. 브라우저로 열면 없다. */
	const bridge = window.EnsembleApp || null;

	// ---- 테마 (밝기·색) ----
	// 휴대폰 앱이면 앱에 저장한다(같은 Wi-Fi·중계 등 주소가 달라도 같은 테마). 브라우저나 옛 앱은 이 주소의 저장소에 둔다.
	const THEME_KEY = 'ensemble.theme';
	const THEME_MODES = [['system', '휴대폰 설정'], ['light', '밝게'], ['dark', '어둡게']];
	/** 색 테마. [id, 이름, 밝을 때 색, 어두울 때 색]. 종이 말고는 PC 의 그라데이션 테마와 같은 강조색이다. */
	/** [이름, 보이는 이름, 밝을 때 강조색, 어두울 때 강조색, 그라데이션 세 색(종이는 없음)]. 색은 app.css 의 data-palette 규칙과 같다. */
	// 팔레트를 더하거나 바꿀 때는 theme.js 의 PALETTES, index.html 로딩 화면의 팔레트 규칙, 앱의 Ui.java 도 같이 고친다.
	const THEME_PALETTES = [
		['paper', '종이', '#795323', '#D2A566', null],
		['aurora', '오로라', '#6D5CF5', '#9A8CFF', ['#7C5CFF', '#4F8CFF', '#22C3B5']],
		['ocean', '바다', '#2563EB', '#60A5FA', ['#22D3EE', '#3B82F6', '#6366F1']],
		['forest', '숲', '#0F9F7A', '#34D399', ['#34D399', '#14B8A6', '#A3E635']],
		['blossom', '벚꽃', '#DB2777', '#F472B6', ['#F472B6', '#E879F9', '#A78BFA']],
		['sunset', '노을', '#E5484D', '#FF8A8F', ['#FF5E7E', '#FF8A4C', '#FFC145']],
		['nebula', '은하', '#7C3AED', '#B794FF', ['#6366F1', '#A855F7', '#EC4899']],
	];
	const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

	function readTheme() {
		let saved = null;
		try {
			saved = bridge && bridge.uiTheme ? JSON.parse(bridge.uiTheme()) : null;
		} catch (error) {
			saved = null;
		}
		if (!saved || !saved.mode) {
			try {
				saved = JSON.parse(localStorage.getItem(THEME_KEY) || 'null');
			} catch (error) {
				saved = null;
			}
		}
		const mode = saved && THEME_MODES.some(item => item[0] === saved.mode) ? saved.mode : 'system';
		const palette = saved && THEME_PALETTES.some(item => item[0] === saved.palette) ? saved.palette : 'paper';
		return { mode, palette };
	}

	let theme = readTheme();

	/** 고른 테마를 화면에 입힌다. 밝기가 "휴대폰 설정"이면 휴대폰의 어두운 모드를 따른다. */
	function applyTheme() {
		const dark = theme.mode === 'dark' || (theme.mode === 'system' && darkQuery.matches);
		const html = document.documentElement;
		html.dataset.mode = dark ? 'dark' : 'light';
		html.dataset.palette = theme.palette;
		html.style.colorScheme = dark ? 'dark' : 'light';
		// 브라우저의 위 막대 색(휴대폰 앱에서는 앱이 따로 맞춘다).
		const side = getComputedStyle(html).getPropertyValue('--side').trim();
		const context = document.createElement('canvas').getContext('2d');
		if (context && side) context.fillStyle = side;
		document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
			meta.removeAttribute('media');
			if (side) {
				meta.setAttribute('content', context?.fillStyle || side);
			}
		});
	}

	function setTheme(changes) {
		theme = { ...theme, ...changes };
		try {
			localStorage.setItem(THEME_KEY, JSON.stringify(theme));
		} catch (error) {
			// 저장소를 못 써도 이번에는 바꾼다.
		}
		try {
			if (bridge && bridge.setUiTheme) {
				bridge.setUiTheme(JSON.stringify(theme));
			}
		} catch (error) {
			// 옛 앱: 이 주소에만 남는다.
		}
		applyTheme();
	}

	darkQuery.addEventListener('change', () => {
		if (theme.mode === 'system') {
			applyTheme();
		}
	});
	applyTheme();

	// ---- 로딩 화면 (index.html 의 #splash) ----
	// 화면 파일을 다 받아 이 글이 돌기 시작했으니 "화면 받기"는 끝났다. 첫 PC 상태를 받아 그리면 걷는다.
	const splash = document.getElementById('splash');
	let booted = !splash;
	function bootStep(step, value) {
		const node = splash && splash.querySelector('[data-step="' + step + '"]');
		if (node) {
			node.dataset.state = value;
		}
	}
	function bootNote(text) {
		const note = splash && splash.querySelector('.splash-note');
		if (note) {
			note.textContent = text || '';
		}
	}
	/** 첫 화면을 그렸거나 더 기다릴 까닭이 없으면 로딩 화면을 걷는다. */
	function bootDone() {
		if (booted) {
			return;
		}
		booted = true;
		splash.classList.add('leaving');
		setTimeout(() => splash.remove(), 300);
	}
	bootStep('screen', 'done');
	bootStep('state', 'active');
	// 무슨 일이 있어도 로딩 화면에 갇히지 않는다.
	setTimeout(bootDone, 20000);
	// 화면 틀: 넓은 화면(펼친 폴드, 태블릿)에서는 PC 처럼 왼쪽에 그림 막대(rail)와 목록(side)을 두고, 오른쪽(view)에 본문을 둔다.
	// 좁은 화면(휴대폰)에서는 rail 과 side 를 감추고 view 만 쓴다. 각 화면은 view(root) 에 그린다.
	const appRoot = document.getElementById('app');
	const rail = document.createElement('nav');
	rail.className = 'rail';
	rail.setAttribute('aria-label', '화면');
	const side = document.createElement('aside');
	side.className = 'side';
	const root = document.createElement('div');
	root.className = 'view';
	// 처음 화면("PC에 연결하는 중…")은 본문으로 옮긴다.
	while (appRoot.firstChild) {
		root.appendChild(appRoot.firstChild);
	}
	appRoot.appendChild(rail);
	appRoot.appendChild(side);
	appRoot.appendChild(root);
	/** 펼친 폴드·태블릿처럼 넓은 화면. 접거나 펴면 화면을 다시 그린다. */
	const wideQuery = window.matchMedia('(min-width: 700px)');
	const isWide = () => wideQuery.matches;
	/** 관리 화면의 일감과 보고가 저마다 따로 넘어가는 화면 (app.css 의 태블릿 관리 화면과 같은 조건). */
	const paneQuery = window.matchMedia('(min-width: 700px) and (min-device-height: 560px)');

	const state = {
		snapshot: null,
		gen: 0,
		sessionId: null,
		entries: null,
		rev: 0,
		failures: 0,
		offline: false,
		unpaired: false,
		drafts: new Map(),
		/** 질문 카드에서 고르다 만 답. 질문 ID → { many, picks: { 질문 번호: { values, text } } } */
		answers: new Map(),
		/** 열 대화에서 찾아갈 질문. { sessionId, entryId } */
		seek: null,
		attachments: [],
		sending: false,
		/** 관리 화면: 지시할 세션(세션 탭이나 다른 앱 목록에서 고른 것), 지시 대상 방식, 쓰던 지시. */
		selected: new Set(),
		/** 지시할 일감: 관리 화면에서 고른 카드의 ID → 이름. 한 담당이 여러 일감을 맡고 있어도 고른 일감만 지시한다. */
		picked: new Map(),
		target: 'auto',
		commandDraft: '',
		/** 관리 화면 지시에 붙인 사진·파일. */
		commandAttachments: [],
		/** 새 세션 화면에 쓰던 이름·첫 메시지와 고른 에이전트. */
		newDraft: { name: '', message: '', kind: '' },
		/** 알아서 맡기기: 받을 세션 미리 보기와 사용자가 직접 고른 세션. */
		plan: null,
		planOverride: undefined,
		/** 대화에서 뒤로 갈 곳 (관리 또는 세션 목록). */
		home: '#/',
		reports: null,
		reportFilter: 'all',
		/** 보고 검색어 (보고 화면·넓은 화면 왼쪽 목록이 같이 쓴다). */
		reportQuery: '',
		/** 보고 화면에서 뒤로 갈 곳과, 펼친 뒤 보여 줄 파일 번호. */
		reportFocus: undefined,
		lastHash: '#/',
		/** AI일감 보드: 받은 일감, 못 받았을 때의 까닭, 상태 거르기. */
		tasks: null,
		tasksError: '',
		taskFilter: 'all',
		/** 에이전트 종류별 설정 목록 (모델·생각 깊이·권한). 대화 화면이 처음 열 때 받는다. */
		kindOptions: {},
		/** 관리 화면에서 알아서 맡길 때 새 세션을 만들게 되면 쓸 모델·생각 깊이·권한. 고르기 전에는 null. */
		dispatchSettings: null,
	};

	// ---- 쓰다 만 글 ----
	// 대화·관리 지시·새 세션에 쓰던 글은 앱을 닫거나 휴대폰이 꺼져도 남도록 기기에 적어 둔다. 보내면 지운다.

	const DRAFT_KEY = 'ensemble.drafts.v1';
	let draftTimer = 0;

	function restoreDrafts() {
		try {
			const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
			if (!saved || typeof saved !== 'object') {
				return;
			}
			for (const pair of Array.isArray(saved.chat) ? saved.chat : []) {
				if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[1]) {
					state.drafts.set(pair[0], pair[1]);
				}
			}
			for (const pair of Array.isArray(saved.answers) ? saved.answers : []) {
				if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1].picks === 'object') {
					state.answers.set(pair[0], pair[1]);
				}
			}
			if (typeof saved.command === 'string') {
				state.commandDraft = saved.command;
			}
			const fresh = saved.newSession;
			if (fresh && typeof fresh === 'object') {
				state.newDraft = { reportFile: fresh.reportFile, reportFeedback: !!fresh.reportFeedback, hadScreen: !!fresh.hadScreen, name: String(fresh.name || ''), message: String(fresh.message || ''), kind: String(fresh.kind || ''), cwd: String(fresh.cwd || ''), settings: fresh.settings && typeof fresh.settings === 'object' ? fresh.settings : undefined };
			}
		} catch {
			// 기기 저장소를 쓸 수 없다. 쓰던 글은 이번에만 남는다.
		}
	}

	/** 쓰던 글을 기기에 적는다. now 가 아니면 잠깐 모았다가 적는다. */
	function saveDrafts(now) {
		clearTimeout(draftTimer);
		const write = () => {
			try {
				const chat = [...state.drafts].filter(pair => pair[0] && pair[1]);
				localStorage.setItem(DRAFT_KEY, JSON.stringify({ chat, answers: [...state.answers], command: state.commandDraft, newSession: state.newDraft }));
			} catch {
				// 기기 저장소를 쓸 수 없다.
			}
		};
		if (now) {
			write();
		} else {
			draftTimer = setTimeout(write, 300);
		}
	}

	restoreDrafts();
	// 앱을 내리거나 닫기 직전에는 모은 글을 바로 적는다.
	document.addEventListener('visibilitychange', () => {
		if (document.hidden) {
			saveDrafts(true);
		}
	});
	window.addEventListener('pagehide', () => saveDrafts(true));

	// ---- 작은 도구 ----

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined && text !== null) {
			node.textContent = text;
		}
		return node;
	}

	/**
	 * PC 앙상블의 기능(설정 › 기능)에 딸린 단추·구역. 그 기능을 끄면 숨긴다 (PC 의 src/modules/<id> 와 같은 이름).
	 * 이미 그려 둔 것도 바로 사라지고 다시 나타나게 스타일 한 곳에서 숨긴다.
	 */
	function ofModule(id, node) {
		node.dataset.module = id;
		return node;
	}

	/** 꺼진 기능을 알리지 않는 옛 PC 는 모두 켜진 것으로 본다. */
	function moduleOn(id) {
		return !((state.snapshot && state.snapshot.modulesOff) || []).includes(id);
	}

	const moduleStyle = document.head.appendChild(document.createElement('style'));
	function hideOffModules() {
		const css = ((state.snapshot && state.snapshot.modulesOff) || []).map(id => '[data-module="' + id + '"]{display:none!important}').join('');
		if (moduleStyle.textContent !== css) {
			moduleStyle.textContent = css;
			// 메뉴는 열 때 한 번 받은 값으로 그린다. 꺼진 동안 받은 기본값이 남지 않게 다시 그린다.
			if (location.hash === '#/menu') {
				route();
			}
		}
	}

	/** 지시 대상을 고르지 않았을 때. 알아서 맡기기를 껐으면 일감이나 세션을 골라야 보낸다. */
	function restTarget() {
		return moduleOn('dispatch') ? 'auto' : 'selected';
	}

	function button(className, text, onClick) {
		const node = el('button', className, text);
		node.type = 'button';
		node.addEventListener('click', onClick);
		return node;
	}

	/** 그림 글자(픽토그램). 글은 선으로, { fill } 은 채운 모양으로 그린다. */
	const ICONS = {
		// PC ui.tsx의 KIND_LOGO와 동일한 Claude·Codex 식별 그림.
		claude: { fill: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' },
		codex: { fill: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' },
		back: 'M15 5l-7 7 7 7',
		plus: 'M12 5v14M5 12h14',
		search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20',
		up: 'M6 15l6-6 6 6',
		down: 'M6 9l6 6 6-6',
		toTop: 'M5 4h14M12 20V8M6 14l6-6 6 6',
		toEnd: 'M5 20h14M12 4v12M6 10l6 6 6-6',
		zoomIn: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20M10.5 7.5v6M7.5 10.5h6',
		zoomOut: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20M7.5 10.5h6',
		more: 'M5 12h.01M12 12h.01M19 12h.01',
		image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
		attach: 'M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9',
		file: 'M6 3h8l5 5v13H6zM14 3v5h5',
		send: 'M12 19V5M6 11l6-6 6 6',
		stop: { fill: 'M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z' },
		zap: 'M13 2 4.5 13.5H11L10 22l8.5-11.5H13z',
		clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
		gauge: 'M12 14l4-4M3.3 19a10 10 0 1 1 17.4 0',
		alarm: 'M12 9v4l2 2M5 3 2 6M19 3l3 3M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
		trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
		close: 'M6 6l12 12M18 6 6 18',
		expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
		play: { fill: 'M8 5.6v12.8a1 1 0 0 0 1.53.85l10.2-6.4a1 1 0 0 0 0-1.7L9.53 4.75A1 1 0 0 0 8 5.6z' },
		pause: { fill: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' },
		rotate: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
		external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
		sun: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
		moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
		broom: 'M20 4l-7 7M10.5 8.5l5 5M9.5 9.5c-3 1-5.5 3.5-6 8 0 1.5 1 3 3 3 4.5-.5 7-3 8-6M7.5 16.5l-1.5 4M11 17l-2 3',
		cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
		power: 'M12 3v8M6.3 6.6a8 8 0 1 0 11.4 0',
		// 오래 쉬면 유휴로 넘어감: 달 옆에 zzz.
		moonZzz: 'M16 15.8A7.2 7.2 0 0 1 7.1 6.9 7.2 7.2 0 1 0 16 15.8zM13 6.5h2.5L13 9h2.5M16.5 3.2h3l-3 3h3M20 .3h3.4L20 3.7h3.4',
		hurry: 'M4 6l7 6-7 6zM13 6l7 6-7 6z',
		broadcast: 'M3 10v4h4l6 4V6l-6 4zM17 9a4 4 0 0 1 0 6M19.5 6.5a8 8 0 0 1 0 11',
		apply: 'M12 4v11M7 10l5 5 5-5M5 20h14',
		folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
		forward: 'M14 5l6 6-6 6M20 11H9a5 5 0 0 0-5 5v3',
		// 넓은 화면의 그림 막대
		manage: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
		sessions: 'M4 5h16v11H9l-5 4z',
		tasks: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v7h-4z',
		reports: 'M4 4h16v16H4zM4 14h5l1.5 2h3l1.5-2h5',
		// 일감 흐름의 사건 종류
		born: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z',
		assign: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M19 8v6M16 11h6',
		work: 'M7 5l12 7-12 7z',
		step: 'M5 12l5 5 9-10',
		checks: 'M3 6l2 2 3-4M3 14l2 2 3-4M12 7h9M12 15h9M12 20h9',
		message: 'M4 5h16v11H9l-5 4z',
		feedback: 'M4 5h16v11H9l-5 4zM12 8v3M12 13.5h.01',
		question: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01',
		answer: 'M10 8l-5 5 5 5M5 13h9a5 5 0 0 1 5 5v1',
		fork: 'M6 3v12M6 21a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM18 9a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM18 9a9 9 0 0 1-9 9',
		join: 'M6 21V9M6 9a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM18 21a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM6 9a9 9 0 0 0 9 9',
		handoff: 'M4 8h15l-4-4M20 16H5l4 4',
		report: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7',
		commit: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v6M12 16v6',
		push: 'M12 16V4M7 9l5-5 5 5M5 20h14',
		status: 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z',
		note: 'M9 3h6l-1 6 3 3H7l3-3zM12 12v9',
		todo: 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z',
		review: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
		doing: 'M7 5l12 7-12 7z',
		done: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6',
		unknown: 'M9 6v12M15 6v12',
		open: 'M12 3a9 9 0 1 0 9 9',
		// 일감 칩
		agents: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6 6 0 0 1 3.5 6',
		calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
		history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
		target: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 12h.01',
		chevron: 'M9 6l6 6-6 6',
		// 대화 화면의 설정 고르기
		cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM10 10h4v4h-4z',
		brain: 'M12 5a3 3 0 0 0-5.6-1.5A3 3 0 0 0 4 8a3 3 0 0 0 0 5 3 3 0 0 0 2.5 4.5A3 3 0 0 0 12 19zM12 5a3 3 0 0 1 5.6-1.5A3 3 0 0 1 20 8a3 3 0 0 1 0 5 3 3 0 0 1-2.5 4.5A3 3 0 0 1 12 19z',
		shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
		shieldOpen: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM12 8v5M12 16h.01',
		fold: 'M12 3v6M9 6l3 3 3-3M12 21v-6M9 18l3-3 3 3M4 12h16',
		caret: 'M7 10l5 5 5-5',
		// 맨 위 띠의 상태 칸: 일하는 세션, 세션 버스
		activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
		radio: 'M4.9 19.1a10 10 0 0 1 0-14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M19.1 4.9a10 10 0 0 1 0 14.2M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
	};

	function svgIcon(name) {
		const ns = 'http://www.w3.org/2000/svg';
		const shape = ICONS[name];
		const filled = typeof shape === 'object';
		const svg = document.createElementNS(ns, 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', filled ? 'none' : 'currentColor');
		svg.setAttribute('stroke-width', name === 'more' ? '3' : '2');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		svg.setAttribute('aria-hidden', 'true');
		const path = document.createElementNS(ns, 'path');
		path.setAttribute('d', filled ? shape.fill : shape);
		if (filled) {
			path.setAttribute('fill', 'currentColor');
		}
		svg.appendChild(path);
		return svg;
	}

	/** 이름표를 단다. 아이콘만 있어도 길게 누르거나 마우스를 올리면 무엇인지 보인다. */
	function tip(node, text) {
		node.dataset.tip = text;
		node.setAttribute('aria-label', text);
		return node;
	}

	/** 그림 글자 단추. label 은 이름표로 보인다. */
	function iconButton(name, label, onClick, className) {
		const node = button('icon' + (className ? ' ' + className : ''), '', onClick);
		node.appendChild(svgIcon(name));
		return tip(node, label);
	}

	/** 글 옆에 붙이는 작은 그림 글자. */
	function badge(name, label) {
		const node = el('span', 'mark');
		node.appendChild(svgIcon(name));
		return tip(node, label);
	}

	// ---- 이름표: 길게 누르기(터치)·마우스 올리기 ----

	let tipNode = null;
	let tipTimer = 0;
	let tipHideTimer = 0;
	let tipPress = null;
	let swallowClick = false;

	function showTip(target) {
		if (!target.isConnected || !target.dataset.tip) {
			return;
		}
		if (!tipNode) {
			tipNode = el('div', 'tip');
			tipNode.setAttribute('role', 'tooltip');
			document.body.appendChild(tipNode);
		}
		clearTimeout(tipHideTimer);
		tipNode.textContent = target.dataset.tip;
		tipNode.classList.add('show');
		const box = target.getBoundingClientRect();
		const left = Math.max(8, Math.min(window.innerWidth - tipNode.offsetWidth - 8, box.left + box.width / 2 - tipNode.offsetWidth / 2));
		const above = box.top - tipNode.offsetHeight - 8;
		tipNode.style.left = left + 'px';
		tipNode.style.top = (above >= 8 ? above : box.bottom + 8) + 'px';
	}

	function hideTip(delay) {
		clearTimeout(tipTimer);
		clearTimeout(tipHideTimer);
		tipHideTimer = setTimeout(() => {
			if (tipNode) {
				tipNode.classList.remove('show');
			}
		}, delay || 0);
	}

	function tipTarget(event) {
		return event.target && event.target.closest ? event.target.closest('[data-tip]') : null;
	}

	document.addEventListener('pointerdown', event => {
		hideTip();
		const target = tipTarget(event);
		if (!target || event.pointerType === 'mouse') {
			return;
		}
		tipPress = { x: event.clientX, y: event.clientY };
		tipTimer = setTimeout(() => {
			// 길게 누르면 이름표만 보이고, 손을 떼도 누른 것으로 치지 않는다.
			swallowClick = true;
			showTip(target);
		}, 450);
	}, true);
	document.addEventListener('pointermove', event => {
		if (tipPress && Math.hypot(event.clientX - tipPress.x, event.clientY - tipPress.y) > 10) {
			tipPress = null;
			clearTimeout(tipTimer);
		}
	}, true);
	const endPress = () => {
		if (!tipPress) {
			return;
		}
		tipPress = null;
		clearTimeout(tipTimer);
		if (swallowClick) {
			hideTip(1600);
			setTimeout(() => { swallowClick = false; }, 400);
		}
	};
	// 글을 쓰거나 화면을 밀면 이름표를 바로 치운다.
	document.addEventListener('input', () => hideTip(), true);
	document.addEventListener('scroll', () => hideTip(), true);
	document.addEventListener('pointerup', endPress, true);
	document.addEventListener('pointercancel', endPress, true);
	document.addEventListener('click', event => {
		if (swallowClick) {
			swallowClick = false;
			event.preventDefault();
			event.stopPropagation();
		}
	}, true);
	document.addEventListener('contextmenu', event => {
		if (tipTarget(event)) {
			event.preventDefault();
		}
	});
	document.addEventListener('pointerover', event => {
		const target = event.pointerType === 'mouse' ? tipTarget(event) : null;
		if (target) {
			clearTimeout(tipTimer);
			tipTimer = setTimeout(() => showTip(target), 350);
		}
	});
	document.addEventListener('pointerout', event => {
		const target = event.pointerType === 'mouse' ? tipTarget(event) : null;
		if (target && !target.contains(event.relatedTarget)) {
			hideTip();
		}
	});

	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

	function ago(ts) {
		if (!ts) {
			return '';
		}
		const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
		if (seconds < 60) {
			return '방금';
		}
		if (seconds < 3600) {
			return Math.floor(seconds / 60) + '분 전';
		}
		if (seconds < 86400) {
			return Math.floor(seconds / 3600) + '시간 전';
		}
		if (seconds < 86400 * 7) {
			return Math.floor(seconds / 86400) + '일 전';
		}
		const date = new Date(ts);
		return (date.getMonth() + 1) + '월 ' + date.getDate() + '일';
	}

	function duration(ms) {
		const seconds = Math.round(ms / 1000);
		return seconds < 60 ? seconds + '초' : Math.floor(seconds / 60) + '분 ' + (seconds % 60) + '초';
	}

	const STATE_LABEL = { busy: '작업 중', awake: '대기', idle: '쉬는 중', error: '오류', left: '이 일감에서 떠남' };
	const KIND_LABEL = { 'claude': 'Claude', 'codex': 'Codex' };

	let toastTimer = 0;
	function toast(message) {
		let node = document.querySelector('.toast');
		if (!node) {
			node = el('div', 'toast');
			node.setAttribute('role', 'status');
			document.body.appendChild(node);
		}
		node.textContent = message;
		node.classList.toggle('high', !!document.querySelector('body > .sheet-overlay'));
		node.classList.add('show');
		clearTimeout(toastTimer);
		// 긴 글은 읽을 만큼 더 둔다.
		toastTimer = setTimeout(() => node.classList.remove('show'), Math.min(10000, Math.max(3500, String(message).length * 70)));
	}

	// ---- PC 와 이야기하기 ----

	class ApiError extends Error { }
	class NetworkError extends Error { }

	async function post(path, body, timeoutMs, signal) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs || 15000);
		if (signal) {
			signal.addEventListener('abort', () => controller.abort());
		}
		let response;
		try {
			response = await fetch(path, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Ensemble': '1' },
				body: JSON.stringify(body || {}),
				credentials: 'same-origin',
				cache: 'no-store',
				signal: controller.signal,
			});
		} catch (error) {
			throw new NetworkError(String(error && error.message || error));
		} finally {
			clearTimeout(timer);
		}
		if (response.status === 401) {
			becomeUnpaired();
			throw new ApiError('이 기기는 연결이 해제됐습니다.');
		}
		let data = {};
		try {
			data = await response.json();
		} catch (error) {
			// 본문이 없거나 JSON 이 아니다.
		}
		if (!response.ok) {
			throw new ApiError(data && data.error || '요청을 처리하지 못했습니다.');
		}
		return data;
	}

	function api(url, data, timeoutMs) {
		return post('/remote/api', { url, data: data || {} }, timeoutMs || 30000);
	}

	/** 첨부를 실어 보내는 요청은 크기에 맞춰 더 기다린다 (NAS 중계로 몇 MB 를 올리면 30초를 넘을 수 있다). */
	function uploadTimeout(attachments) {
		const bytes = attachments.reduce((sum, item) => sum + (item.data ? item.data.length : 0), 0);
		return 30000 + Math.min(150000, Math.round(bytes / 1024 / 1024 * 12000));
	}

	function becomeUnpaired() {
		if (state.unpaired) {
			return;
		}
		state.unpaired = true;
		topUsage.hidden = true;
		sizeTopUsage();
		if (bridge && bridge.unpaired) {
			bridge.unpaired();
			return;
		}
		bootDone();
		appRoot.classList.add('unpaired');
		root.textContent = '';
		const box = el('div', 'empty');
		box.appendChild(el('h2', null, '연결이 해제됐습니다'));
		box.appendChild(el('p', null, 'PC의 앙상블에서 "모바일 연결"을 열어 새 QR을 만들고, 휴대폰 앱으로 다시 스캔하세요.'));
		root.appendChild(box);
	}

	let lastReconnect = 0;
	let rejoinTimer = 0;
	function setOffline(offline) {
		if (state.offline !== offline) {
			state.offline = offline;
			document.body.classList.toggle('offline', offline);
			clearTimeout(rejoinTimer);
			document.body.classList.toggle('rejoined', !offline);
			if (offline) {
				// 숨어 있던 띠가 다시 보이면 고양이 걸음이 처음부터 시작되므로 시계에 다시 맞춘다.
				document.querySelectorAll('.banner').forEach(syncCatRoad);
			} else {
				// 다시 닿으면 잠깐 "다시 연결됐습니다!" 와 함께 고양이들이 만세를 부르고 띠가 내려간다.
				rejoinTimer = setTimeout(() => {
					document.body.classList.remove('rejoined');
					// PC 를 다시 켜고(새 버전을 넣고) 돌아왔다. 다음 끊김은 평소 말로 알린다.
					if (state.pcWork) {
						setPcWork('');
					}
				}, 2600);
			}
		}
		if (offline) {
			// 닿지 않으면 로딩 화면 대신 평소 화면과 "연결 끊김" 띠를 보인다. 메뉴로 가 설정을 볼 수 있다.
			bootDone();
		}
		if (offline && bridge && bridge.reconnect && Date.now() - lastReconnect > 20000) {
			// 화면은 그대로 두고, 앱이 뒤에서 길(같은 Wi-Fi 또는 중계)을 다시 고른다.
			lastReconnect = Date.now();
			bridge.reconnect();
		}
	}

	/** 처음 켤 때 미리 보낸 관리 화면 자료 요청. 한 번만 쓴다. */
	let bootSnapshot = null;

	async function loadSnapshot() {
		// 관리 화면 한 장에 필요한 것(세션별 지금 하는 일, 답을 기다리는 질문, 최근 보고)을 한 번에 받는다.
		const early = bootSnapshot;
		bootSnapshot = null;
		const snapshot = await (early || api('/api/overview'));
		// 받았으면 닿은 것이다. 기다림 요청(최대 35초)이 돌아오기 전에도 끊김 띠를 내린다.
		state.failures = 0;
		setOffline(false);
		refreshKindOptions(state.snapshot && state.snapshot.modelKeys, snapshot.modelKeys);
		state.snapshot = snapshot;
		state.gen = snapshot.gen;
		hideOffModules();
		settleReportAsks();
		renderForSnapshot();
		if (state.pcWork && state.pcWorkFrom && snapshot.started && snapshot.started !== state.pcWorkFrom) {
			pcBack();
		}
		offerPc(snapshot.pc);
		if (!booted) {
			bootStep('state', 'done');
			bootDone();
		}
	}

	/** 더 보기로 한 번에 받는 대화 수와, 화면에 두는 가장 많은 수. */
	const TALK_MORE = 100;
	const TALK_MAX = 1000;
	let talkRequest = 0;
	/** 누른 더 보기·찾은 글·최신 대화를 받는 일. 그동안 온 새 글이 앞지르면 누른 것이 버려지므로, 새 글은 그 뒤에 받는다. */
	let talkMove = null;

	/** 새 글과 떨어진 앞부분을 보고 있는가. */
	function talkApart() {
		return !!state.talk && state.talk.end < state.talk.total;
	}

	/** 이어진 두 범위의 대화를 합친다. 겹치는 곳은 새로 받은 것을 쓴다. 사이가 비었으면 null. */
	function joinTalk(seen, got) {
		if (got.start > seen.end || got.end < seen.start) {
			return null;
		}
		return {
			start: Math.min(seen.start, got.start),
			end: Math.max(seen.end, got.end),
			// 끝까지 이어져 있던 대화는 이전 대화를 더 받는 사이 새 글이 와도 이어진 채로 둔다. 새 글은 곧 받는다.
			total: seen.end === seen.total && got.end < seen.end ? seen.total : got.total,
			entries: seen.entries.slice(0, Math.max(0, got.start - seen.start)).concat(got.entries, seen.entries.slice(got.end - seen.start)),
		};
	}

	/**
	 * 보고 있는 세션의 대화를 받는다. 맨 끝을 보고 있으면 최근 글만 두고, 앞부분을 읽는 중이면 보던 대화 뒤에 새 글을 잇는다.
	 * range: { around } 는 그 글 둘레로, { latest } 는 최근 글로 옮기고, { start, end } 는 보던 대화 앞뒤에 잇는다.
	 */
	async function loadHistory(range) {
		if (range) {
			const move = talkMove = fetchTalk(range).finally(() => {
				if (talkMove === move) {
					talkMove = null;
				}
			});
			return move;
		}
		const sessionId = state.sessionId;
		while (talkMove) {
			await talkMove.catch(() => {});
		}
		if (state.sessionId === sessionId) {
			await fetchTalk();
		}
	}

	async function fetchTalk(range) {
		const sessionId = state.sessionId;
		if (!sessionId) {
			return;
		}
		if (!range && state.talk) {
			range = talkApart() ? { start: state.talk.start, end: state.talk.end } : {};
		} else if (!range) {
			// 처음 열 때: 검색해서 찾은 글이나 찾아갈 질문이 있으면 그 둘레, 읽다가 나간 대화면 그때 보이던 범위.
			const found = state.chatFind && state.chatFind.at || state.seek && state.seek.sessionId === sessionId && state.seek.entryId;
			const left = positions.get(state.lastHash);
			range = found ? { around: found } : left && left.talk || {};
		}
		const more = range.start !== undefined;
		const request = ++talkRequest;
		const result = await api('/api/history', { sessionId, ...range });
		if (state.sessionId !== sessionId || request !== talkRequest) {
			return;
		}
		const seen = state.talk;
		// 범위를 모르는 옛 PC 는 최근 글만 준다. 더 받을 수 없으니 그것이 전부인 것으로 본다.
		const { entries, end = entries.length } = result;
		const total = result.end === undefined ? end : result.total;
		const got = { start: end - entries.length, end, total, entries };
		let next = got;
		if (seen && !range.around && !range.latest && (more || !chatAtEnd())) {
			next = joinTalk(seen, got);
			if (!next) {
				// 그새 새 글이 많이 쌓여 사이가 비었다. 새 글과 떨어진 채로 두고, 쓰다 만 답이 남지 않게 보던 대화를 다시 받는다.
				state.talk = { ...seen, total };
				return fetchTalk();
			}
			const over = next.entries.length - TALK_MAX;
			if (over > 0 && more && got.end > seen.end) {
				next.entries = next.entries.slice(over);
				next.start += over;
			} else if (over > 0) {
				next.entries = next.entries.slice(0, TALK_MAX);
				next.end -= over;
			}
		} else if (more && got.start !== range.start) {
			positions.delete(state.lastHash); // 나간 뒤 글이 너무 많이 쌓여 보던 자리까지 받지 못했다.
		}
		state.talk = next;
		// 내용이 남지 않은 생각(끝난 것)은 보여 줄 것이 없다.
		state.entries = next.entries.filter(entry => !(entry.type === 'thinking' && !entry.streaming && !String(entry.text || '').trim()));
		if (got.end >= next.end) {
			state.rev = result.rev; // 이전 대화만 받았으면 그새 온 새 글은 아직 받지 않은 것이다.
		}
		renderEntries(more);
		if (range.around) {
			showFound();
		}
	}

	/** 이전(older)이나 다음 대화를 더 받아 잇는다. */
	async function moreTalk(older) {
		const { start, end } = state.talk;
		try {
			await loadHistory(older ? { start: Math.max(0, start - TALK_MORE), end: start } : { start: end, end: end + TALK_MORE });
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 받지 못했습니다.' : (error.message || '대화를 받지 못했습니다.'));
		}
	}

	async function showLatest() {
		if (talkApart()) {
			try {
				await loadHistory({ latest: true });
			} catch (error) {
				toast(error instanceof NetworkError ? 'PC에 닿지 않아 받지 못했습니다.' : (error.message || '대화를 받지 못했습니다.'));
				return;
			}
		}
		if (chatBox) {
			chatBox.scrollTop = chatBox.scrollHeight;
		}
	}

	let waitAbort = null;
	/** 보고 있는 세션이 바뀌면 기다리던 요청을 끊고 새 세션으로 다시 기다린다. */
	function restartWait() {
		if (waitAbort) {
			waitAbort.abort();
		}
	}

	async function loop() {
		while (!state.unpaired) {
			const sessionId = state.sessionId;
			waitAbort = new AbortController();
			const aborted = waitAbort.signal;
			try {
				if (!state.snapshot) {
					await loadSnapshot();
				}
				const result = await post('/remote/wait', { gen: state.gen, session: sessionId || undefined, rev: state.rev }, 35000, aborted);
				state.failures = 0;
				setOffline(false);
				if (result.gen !== state.gen) {
					await loadSnapshot();
				}
				if (sessionId && sessionId === state.sessionId && result.rev !== undefined && result.rev !== state.rev) {
					if (talkApart()) {
						state.rev = result.rev; // 새 글과 떨어진 앞부분은 바뀌지 않는다.
					} else {
						await loadHistory();
					}
				}
				await sleep(300); // 글자가 쏟아질 때 너무 자주 묻지 않는다.
			} catch (error) {
				if (state.unpaired) {
					return;
				}
				if (aborted.aborted) {
					continue;
				}
				if (error instanceof NetworkError) {
					// PC 를 다시 켜는 중이면 다시 닿자마자 스냅숏을 새로 받아 새로 뜬 것을 알아본다.
					if (state.pcWork) {
						state.gen = -1;
					}
					state.failures++;
					if (state.failures >= 2) {
						setOffline(true);
					}
				}
				if (!booted) {
					bootStep('state', 'retry');
					bootNote(error instanceof NetworkError ? 'PC가 답하지 않아 다시 묻는 중입니다…' : (error.message || 'PC 상태를 받지 못해 다시 묻는 중입니다…'));
				}
				await sleep(2000);
			}
		}
	}

	// ---- 글 꾸미기 (HTML 을 만들지 않고 요소로만 조립한다) ----

	/*
	 * 마크다운 링크·이미지의 대상. PC 화면·엔진(common/markdownPaths.ts)과 같은 규칙이다.
	 *  - `(<경로>)` 꺾쇠: 안에 공백이 있어도 된다.
	 *  - 꺾쇠 없는 PC 절대 경로(C:\ C:/ \\서버 file:)는 줄 안에서 괄호 짝이 맞는 첫 ) 까지 통째로 경로다
	 *    (공백·"(x86)" 가능). 끝의 "제목"·'제목' 은 뗀다.
	 *  - 그 밖(웹 주소·상대 경로)은 공백 전까지.
	 * start 는 "](" 바로 뒤. 링크가 아니면 null, 맞으면 { target, end(닫는 괄호 다음) }.
	 */
	const LOCAL_TARGET = /^(?:[A-Za-z]:[\\/]|\\\\|file:)/i;
	function linkTargetAt(text, start) {
		const lineEnd = text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start);
		const line = text.slice(start, lineEnd);
		const lead = /^[ \t]*/.exec(line)[0].length;
		const rest = line.slice(lead);
		const closeAfter = offset => {
			const tail = /^(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/.exec(rest.slice(offset));
			return tail ? start + lead + offset + tail[0].length : -1;
		};
		let target;
		let end;
		if (rest[0] === '<') {
			const close = rest.indexOf('>');
			if (close < 0) {
				return null;
			}
			target = rest.slice(1, close);
			end = closeAfter(close + 1);
		} else if (LOCAL_TARGET.test(rest)) {
			let depth = 0;
			let at = 0;
			for (; at < rest.length; at++) {
				if (rest[at] === '(') {
					depth++;
				} else if (rest[at] === ')') {
					if (!depth) {
						break;
					}
					depth--;
				}
			}
			if (at >= rest.length) {
				return null;
			}
			target = rest.slice(0, at).replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
			end = start + lead + at + 1;
		} else {
			const plain = /^[^\s()]+(?:\([^\s()]*\)[^\s()]*)*/.exec(rest);
			if (!plain) {
				return null;
			}
			target = plain[0];
			end = closeAfter(plain[0].length);
		}
		return target && end >= 0 ? { target, end } : null;
	}

	/** 마크다운 이미지가 휴대폰 글에서 남기는 표시. 이미지는 답 아래(PC 에서 받아 보기)나 보고 파일에서 본다. */
	function imageLabel(alt) {
		return '[이미지' + (alt.trim() ? ': ' + alt.trim() : '') + ']';
	}

	/** 링크·이미지 하나. 웹 주소만 누르면 열리고, PC 경로는 이름만 남긴다(휴대폰에서 바로 열 수 없다). */
	function linkNode(label, target, image) {
		const shown = image ? imageLabel(label) : (label || target);
		if (/^https?:\/\//i.test(target)) {
			const link = el('a', null, shown);
			link.href = target;
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
			return link;
		}
		const name = target.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || target;
		return tip(el('span', 'md-file', shown), name);
	}

	function inline(parent, text) {
		const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(!?\[[^\]\n]*\]\()|(https?:\/\/[^\s<>"')\]]+)/g;
		let last = 0;
		let match;
		while ((match = pattern.exec(text))) {
			if (match.index > last) {
				parent.appendChild(document.createTextNode(text.slice(last, match.index)));
			}
			const token = match[0];
			if (match[1]) {
				parent.appendChild(el('code', null, token.slice(1, -1)));
			} else if (match[2]) {
				parent.appendChild(el('strong', null, token.slice(2, -2)));
			} else if (match[3]) {
				const image = token[0] === '!';
				const link = linkTargetAt(text, match.index + token.length);
				if (!link) {
					// 링크가 아니다. 첫 글자만 글로 두고 그 뒤부터 다시 찾는다.
					parent.appendChild(document.createTextNode(token[0]));
					last = match.index + 1;
					pattern.lastIndex = last;
					continue;
				}
				parent.appendChild(linkNode(token.slice(image ? 2 : 1, -2), link.target, image));
				last = link.end;
				pattern.lastIndex = last;
				continue;
			} else {
				const link = el('a', null, token);
				link.href = token;
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
				parent.appendChild(link);
			}
			last = match.index + token.length;
		}
		if (last < text.length) {
			parent.appendChild(document.createTextNode(text.slice(last)));
		}
	}

	function markdown(text) {
		const box = el('div', 'md');
		const parts = String(text || '').split(/```/);
		parts.forEach((part, index) => {
			if (index % 2 === 1) {
				// 코드 덩어리. 첫 줄은 언어 이름일 수 있다.
				const newline = part.indexOf('\n');
				const first = newline >= 0 ? part.slice(0, newline).trim() : '';
				const code = /^[\w+#.-]{0,20}$/.test(first) && newline >= 0 ? part.slice(newline + 1) : part;
				const pre = el('pre');
				pre.appendChild(el('code', null, code.replace(/\n$/, '')));
				box.appendChild(pre);
				return;
			}
			for (const block of part.split(/\n{2,}/)) {
				if (!block.trim()) {
					continue;
				}
				const heading = /^(#{1,6})\s+(.*)$/.exec(block.trim());
				if (heading && !block.trim().includes('\n')) {
					const node = el('p', 'md-heading');
					inline(node, heading[2]);
					box.appendChild(node);
					continue;
				}
				const paragraph = el('p');
				block.replace(/^\n+|\n+$/g, '').split('\n').forEach((line, lineIndex) => {
					if (lineIndex) {
						paragraph.appendChild(document.createElement('br'));
					}
					const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
					if (bullet) {
						paragraph.appendChild(document.createTextNode(bullet[1].replace(/\t/g, '  ') + '• '));
						inline(paragraph, bullet[2]);
					} else {
						inline(paragraph, line.replace(/^#{1,6}\s+/, ''));
					}
				});
				box.appendChild(paragraph);
			}
		});
		return box;
	}

	// ---- 화면 틀 ----

	function header(title, subtitle, options) {
		const bar = el('header', 'bar');
		if (options && options.back) {
			// 넓은 화면에서 왼쪽 목록이 보이면 뒤로 단추는 감춘다 (CSS).
			// 다른 화면(일감 상세 등)에서 왔으면 목록이 보여도 남겨, 언제나 온 곳으로 돌아갈 수 있게 한다.
			const away = pageOf(backTarget(options.back)) !== pageOf(location.hash || '#/');
			bar.appendChild(iconButton('back', '뒤로', () => goBack(options.back), 'bar-back' + (away ? ' keep' : '')));
		}
		if (options && options.brand) {
			// 첫 화면: "앙상블" 글 대신 앱 아이콘을 두고, 그 옆 제목에 연결된 PC 이름을 둔다.
			const mark = el('img', 'bar-brand');
			mark.src = '/m/icon.svg';
			mark.alt = '';
			bar.appendChild(tip(mark, '앙상블'));
		}
		const titles = el('div', 'bar-titles');
		titles.appendChild(el('div', 'bar-title', title));
		if (subtitle) {
			titles.appendChild(el('div', 'bar-sub', subtitle));
		}
		bar.appendChild(titles);
		for (const action of (options && options.actions) || []) {
			// node 를 주면 그대로 둔다 (대화 머리줄의 늘 깨어 있기 토글처럼 상태에 따라 다시 그리는 것).
			const node = bar.appendChild(action.node || iconButton(action.icon, action.label, action.run));
			if (action.module) {
				ofModule(action.module, node);
			}
		}
		return bar;
	}

	/*
	 * 연결 끊김 띠. PC 에 닿지 않는 동안 앙상블 고양이 셋이 PC 에서 휴대폰으로 문서를 손수 나르고 빈손으로 돌아간다.
	 * 왕복마다 연출(PORTER_ACTS)을 하나 고른다. 대개는 그냥 나르지만, 가끔
	 *   fall  : 걸려 넘어진다(얼굴부터 철퍼덕, × 눈, 별). 앞에 떨어진 문서를 주워 다시 간다.
	 *   nap   : 가다가 하품하고 식빵 자세로 존다(Zzz). 깜짝 깨서(!) 후다닥 뛰어간다.
	 *   plane : 문서를 종이비행기로 접어 날린다. 비틀비틀 날다 땅에 꽂히고(땀), 뛰어가 주워 나른다.
	 *   chase : 바람에 문서가 날아간다(!). 쫓아가 엉덩이를 흔들다 덮쳐서 잡는다.
	 *   happy : 문서를 넣고 신나서 하트를 띄우며 제자리에서 빙글빙글 돈다.
	 * 한 왕복은 모두 PORTER_TRIP 이고 같은 시계(Date.now)에 맞춘다. 연출은 왕복 번호로 정하므로
	 * 화면을 다시 그려 띠가 새로 생겨도 고양이는 하던 자리에서 하던 연출을 이어 간다.
	 * 다시 닿으면 잠깐 "다시 연결됐습니다!" 와 함께 고양이들이 만세를 부르고 꽃가루가 날린다(setOffline).
	 */
	const PORTER_TRIP = 9000;
	const PORTER_KINDS = ['siamese', 'gray', 'ginger'];
	/** [연출, 문서가 휴대폰에 들어가는 때(왕복 중 비율), 뽑힐 몫(합 100)] */
	const PORTER_ACTS = [
		['walk', 0.52, 34],
		['fall', 0.67, 16],
		['nap', 0.63, 12],
		['plane', 0.68, 13],
		['chase', 0.50, 13],
		['happy', 0.47, 12],
	];
	const PORTER_CAT = '<svg class="cat" viewBox="0 0 40 32" width="40" height="32" aria-hidden="true">'
		+ '<g class="gust"><path d="M-14 9h13M-10 15h17M-16 21h11"/></g>'
		+ '<g class="fig"><g class="bob">'
		+ '<path class="tail" d="M10 19 C4.5 18.5 2.5 12.5 6.5 8.5" style="transform-origin:10px 19px"/>'
		+ '<g class="hip r" style="transform-origin:12.7px 23px"><rect class="leg a pt" x="11" y="22" width="3.4" height="7" rx="1.6" style="transform-origin:12.7px 23px"/></g>'
		+ '<g class="hip r" style="transform-origin:16.5px 23px"><rect class="leg b pt" x="14.8" y="22" width="3.4" height="7" rx="1.6" style="transform-origin:16.5px 23px"/></g>'
		+ '<g class="hip f" style="transform-origin:24.2px 23px"><rect class="leg b pt" x="22.5" y="22" width="3.4" height="7" rx="1.6" style="transform-origin:24.2px 23px"/></g>'
		+ '<g class="hip f" style="transform-origin:28px 23px"><rect class="leg a pt" x="26.3" y="22" width="3.4" height="7" rx="1.6" style="transform-origin:28px 23px"/></g>'
		+ '<ellipse class="fur" cx="19.5" cy="19.5" rx="11" ry="6.2"/>'
		+ '<g class="head">'
		+ '<path class="pt" d="M23.6 9.6 L24.4 3.4 L28.6 7.2 Z"/><path class="pt" d="M30.2 6.6 L34.6 3.6 L35 9.8 Z"/>'
		+ '<circle class="fur" cx="29.5" cy="13" r="6.8"/>'
		+ '<ellipse class="mask" cx="33.2" cy="15" rx="3.3" ry="2.5"/>'
		+ '<circle class="eye" cx="32" cy="12" r="1"/><path class="eye-x" d="M30.9 10.9l2.2 2.2M33.1 10.9l-2.2 2.2"/>'
		+ '<path class="eye-z" d="M30.7 12.1q1.3 1.3 2.6 0"/><circle class="glass" cx="32" cy="12" r="2.5"/>'
		+ '<circle class="nose" cx="36" cy="14.6" r="0.8"/>'
		+ '</g></g></g>'
		+ '<g class="doc" style="transform-origin:17px 9px"><g transform="rotate(-8 17 9)">'
		+ '<rect x="12" y="3" width="10" height="12" rx="1"/><path d="M14.2 6.6h5.6M14.2 9.2h5.6M14.2 11.8h3.6"/>'
		+ '</g></g>'
		+ '<g class="stars"><g transform="translate(27.5 8)"><path class="star" d="M0 -3.4Q.7 -.7 3.4 0Q.7 .7 0 3.4Q-.7 .7 -3.4 0Q-.7 -.7 0 -3.4Z"/></g>'
		+ '<g transform="translate(38 7)"><path class="star late" d="M0 -2.9Q.6 -.6 2.9 0Q.6 .6 0 2.9Q-.6 .6 -2.9 0Q-.6 -.6 0 -2.9Z"/></g>'
		+ '<g transform="translate(33 3)"><path class="star" d="M0 -2.2Q.4 -.4 2.2 0Q.4 .4 0 2.2Q-.4 .4 -2.2 0Q-.4 -.4 0 -2.2Z"/></g></g>'
		+ '<g class="puff" style="transform-origin:34px 28px"><circle cx="28.5" cy="28.2" r="2.3"/><circle cx="34" cy="27" r="2.8"/><circle cx="39.5" cy="28.2" r="2.3"/></g>'
		+ '<g class="zz"><text class="z" x="34" y="6">z</text><text class="z late" x="37" y="3">z</text><text class="z later" x="40" y="0">Z</text></g>'
		+ '<g class="bang"><path d="M33 -7.5v5.5"/><circle cx="33" cy="1.6" r="1.25"/></g>'
		+ '<g transform="translate(33 -1)"><path class="heart" d="M0 2.6C-3.6 0-3.4-3.2-1.2-3.2-.4-3.2 0-2.6 0-2 0-2.6.4-3.2 1.2-3.2 3.4-3.2 3.6 0 0 2.6Z"/></g>'
		+ '<path class="sweat" d="M24.5 3.5q-1.8 2.6 0 3.4 1.8-.8 0-3.4Z"/>'
		+ '</svg>';
	/** 고양이 손을 떠난 문서(종이비행기·바람에 날린 문서). 길 너비 기준으로 움직이도록 고양이 그림 밖에 둔다. */
	const PORTER_FLYER = '<div class="flyer"><svg viewBox="0 0 12 14" width="12" height="14" aria-hidden="true">'
		+ '<g class="plane" transform="translate(6 7) scale(1.5) translate(-6 -7)"><path class="paper" d="M-3 7 L15 3 L5 9 Z"/><path class="fold" d="M5 9 L15 3 L8 12.5 Z"/></g>'
		+ '<g class="loose"><rect x="1" y="1" width="10" height="12" rx="1"/><path d="M3.2 4.6h5.6M3.2 7.2h5.6M3.2 9.8h3.6"/></g>'
		+ '</svg></div>';
	const ROAD_PC = '<svg class="road-pc" viewBox="0 0 40 34" aria-hidden="true">'
		+ '<rect class="dev" x="2" y="2" width="36" height="23" rx="3.5"/>'
		+ '<rect class="screen" x="5" y="5" width="30" height="17" rx="1.6"/>'
		+ '<path class="ln g" d="M8.5 9.5h8"/><path class="ln y" d="M19 9.5h6"/><path class="ln p" d="M10.5 13.5h11"/><path class="ln b" d="M8.5 17.5h6"/>'
		+ '<rect class="cursor" x="16.5" y="16" width="2" height="3" rx="0.5"/>'
		+ '<path class="dev" d="M16.5 25 L15.5 29.5 H24.5 L23.5 25 Z"/><rect class="dev" x="11" y="29.5" width="18" height="3" rx="1.5"/>'
		+ '</svg>';
	const ROAD_PHONE = '<svg class="road-phone" viewBox="0 0 24 36" aria-hidden="true">'
		+ '<rect class="dev" x="2" y="1.5" width="20" height="33" rx="4"/>'
		+ '<rect class="phone-screen" x="4.5" y="5" width="15" height="24" rx="1.8"/>'
		+ '<rect class="phone-doc" x="7" y="9" width="10" height="2.4" rx="1.2"/><rect class="phone-doc" x="7" y="13.5" width="7" height="2.4" rx="1.2"/><rect class="phone-doc" x="7" y="18" width="9" height="2.4" rx="1.2"/>'
		+ '<circle class="dev" cx="12" cy="31.7" r="1"/>'
		+ '</svg>';

	/** 고정 문자열(그림)만 넣는다. 밖에서 온 글은 넣지 않는다. */
	function markup(html) {
		const box = document.createElement('div');
		box.innerHTML = html;
		return box.firstElementChild;
	}

	/** 고양이마다 왕복 시작을 1/3 씩 어긋나게 한다. */
	function porterShift(cat) {
		return cat * PORTER_TRIP / PORTER_KINDS.length;
	}

	/** 그 고양이가 그 왕복에서 할 연출. 왕복 번호로 정하므로 띠를 다시 만들어도 같다. */
	function porterAct(cat, trip) {
		let h = Math.imul(trip ^ 0x5bd1e995, 0x2c1b3c6d) ^ Math.imul(cat + 7, 0x297a2d39);
		h ^= h >>> 15;
		h = Math.imul(h, 0x85ebca6b);
		h ^= h >>> 13;
		let roll = (h >>> 0) % 100;
		for (const act of PORTER_ACTS) {
			roll -= act[2];
			if (roll < 0) {
				return act;
			}
		}
		return PORTER_ACTS[0];
	}

	/** 그 왕복에서 문서가 휴대폰에 들어갈 때 휴대폰 화면을 밝히고 "+1" 을 띄운다. */
	function schedulePing(porter, trip, arrive) {
		const wait = (trip + arrive) * PORTER_TRIP - (Date.now() + porterShift(Number(porter.dataset.cat)));
		if (wait <= 0) {
			return;
		}
		setTimeout(() => {
			const road = porter.isConnected && porter.closest('.cat-road');
			if (!road) {
				return;
			}
			road.classList.remove('ping');
			void road.offsetWidth;
			road.classList.add('ping');
		}, wait);
	}

	/**
	 * trip 번째 왕복을 하는 고양이를 새로 만든다. 같은 시계에 맞춰 지연(--d)을 정한다.
	 * 왕복이 끝날 때 다음 연출이 다르면 새 고양이로 바꿔 끼운다(모든 움직임이 같은 때 새로 시작하도록).
	 */
	function makePorter(cat, trip) {
		const act = porterAct(cat, trip);
		const porter = el('div', 'porter ' + PORTER_KINDS[cat]);
		porter.dataset.cat = String(cat);
		porter.dataset.act = act[0];
		porter.style.setProperty('--d', (trip * PORTER_TRIP - (Date.now() + porterShift(cat))) + 'ms');
		porter.appendChild(markup(PORTER_CAT));
		porter.appendChild(markup(PORTER_FLYER));
		porter.addEventListener('animationiteration', event => {
			if (event.target !== porter) {
				return;
			}
			const next = Math.round((Date.now() + porterShift(cat)) / PORTER_TRIP);
			const nextAct = porterAct(cat, next);
			if (nextAct[0] !== porter.dataset.act) {
				porter.replaceWith(makePorter(cat, next));
			} else {
				// 같은 연출이면 그대로 둔다. 지연을 바꾸면 걷던 고양이가 튄다.
				schedulePing(porter, next, nextAct[1]);
			}
		});
		schedulePing(porter, trip, act[1]);
		return porter;
	}

	/** 띠의 고양이들을 지금 시계로 새로 만든다. 숨어 있던 띠가 다시 보일 때(움직임이 처음부터 시작될 때) 부른다. */
	function syncCatRoad(banner) {
		for (const porter of banner.querySelectorAll('.porter')) {
			const cat = Number(porter.dataset.cat);
			porter.replaceWith(makePorter(cat, Math.floor((Date.now() + porterShift(cat)) / PORTER_TRIP)));
		}
	}

	function offlineBanner() {
		const banner = el('div', 'banner');
		banner.setAttribute('role', 'status');
		const head = el('div', 'banner-head');
		head.appendChild(el('span', 'banner-dot'));
		head.appendChild(el('span', 'banner-off'));
		head.appendChild(el('span', 'banner-on'));
		if (bridge && bridge.wakePc) {
			head.appendChild(pcButton('secondary wake-pc', 'power', 'PC 켜기', 'NAS를 통해 PC 켜기', () => bridge.wakePc()));
		}
		banner.appendChild(head);
		bannerWords(banner);
		const road = el('div', 'cat-road');
		road.setAttribute('aria-hidden', 'true');
		road.appendChild(markup(ROAD_PC));
		const lane = el('div', 'cat-lane');
		PORTER_KINDS.forEach((_kind, cat) => {
			lane.appendChild(makePorter(cat, Math.floor((Date.now() + porterShift(cat)) / PORTER_TRIP)));
		});
		road.appendChild(lane);
		road.appendChild(markup(ROAD_PHONE));
		road.appendChild(el('span', 'phone-plus', '+1'));
		banner.appendChild(road);
		const confetti = el('div', 'confetti');
		confetti.setAttribute('aria-hidden', 'true');
		for (let i = 0; i < 12; i++) {
			confetti.appendChild(el('i'));
		}
		banner.appendChild(confetti);
		return banner;
	}

	/** 휴대폰에서 PC 앙상블을 다시 시작했거나 새 버전을 넣는 중이면 끊김 띠에 그 말을 쓴다. [끊겼을 때, 다시 닿았을 때] */
	const PC_WORK_WORDS = {
		restart: ['PC 앙상블을 다시 켜는 중…', '다시 켜졌습니다!'],
		apply: ['PC 앙상블에 새 버전을 넣는 중…', '새 버전으로 바뀌었습니다!'],
	};
	let pcWorkTimer = 0;

	function bannerWords(banner) {
		const words = PC_WORK_WORDS[state.pcWork] || ['PC에 닿지 않습니다. 다시 연결하는 중…', '다시 연결됐습니다!'];
		banner.querySelector('.banner-off').textContent = words[0];
		banner.querySelector('.banner-on').textContent = words[1];
	}

	/**
	 * kind: restart | apply | '' (끝남). 하는 동안은 끊기기 전부터 띠를 보이고(고양이들이 계속 나른다),
	 * PC 엔진이 새로 뜬 것(스냅숏의 started 가 바뀜)을 보면 만세를 부르고 끝낸다. 3분이 지나도 끝낸다.
	 */
	function setPcWork(kind) {
		state.pcWork = kind || '';
		state.pcWorkFrom = kind && state.snapshot ? state.snapshot.started || 0 : 0;
		clearTimeout(pcWorkTimer);
		if (kind) {
			pcWorkTimer = setTimeout(() => setPcWork(''), 180000);
		}
		if (kind && !document.body.classList.contains('pc-working')) {
			document.querySelectorAll('.banner').forEach(syncCatRoad);
		}
		document.body.classList.toggle('pc-working', !!kind);
		document.querySelectorAll('.banner').forEach(bannerWords);
	}

	/** PC 앙상블이 다시 떴다: "다시 켜졌습니다!" 와 만세를 잠깐 보이고 띠를 내린다. */
	function pcBack() {
		clearTimeout(rejoinTimer);
		document.body.classList.add('rejoined');
		rejoinTimer = setTimeout(() => {
			document.body.classList.remove('rejoined');
			setPcWork('');
		}, 2600);
	}

	function sessionOf(id) {
		return state.snapshot && state.snapshot.sessions.find(session => session.id === id);
	}

	function isHelperSession(session) {
		return !!session.helperOf || session.origin === 'helper';
	}

	function canAssign(session) {
		return !!session && !session.reviewer && !isHelperSession(session);
	}

	// ---- 세션 목록 ----

	/** 관리 · 세션 · 일감 · 보고. 휴대폰에서는 위 탭, 넓은 화면에서는 왼쪽 그림 막대로 오간다. */
	const PAGES = [['#/', '관리', 'manage'], ['#/sessions', '세션', 'sessions'], ['#/tasks', '일감', 'tasks'], ['#/reports', '보고', 'reports']];

	/**
	 * 첫 화면들의 위 막대. 휴대폰에서는 앙상블 아이콘·연결된 PC 이름과 새 세션·메뉴 단추를 두고,
	 * 넓은 화면에서는 그림 막대에 그 단추가 있으므로 지금 화면 이름만 둔다.
	 */
	function homeHeader(page) {
		const snapshot = state.snapshot;
		const computer = snapshot ? snapshot.computer : '';
		if (isWide()) {
			const entry = PAGES.find(item => item[0] === page);
			return header(entry ? entry[1] : '앙상블', computer);
		}
		return header(computer || 'PC에 연결하는 중…', '', {
			brand: true,
			actions: [
				{ icon: 'power', label: 'PC 전원', module: 'pc-power', run: () => {
					if (state.offline) {
						if (bridge && bridge.wakePc) bridge.wakePc();
						else toast('연결 실패 화면의 PC 켜기를 사용하세요.');
						return;
					}
					sheet('PC 전원', body => body.appendChild(powerPanel()));
				} },
				{ icon: 'plus', label: '새 세션', run: () => { location.hash = '#/new'; } },
				{ icon: 'more', label: '메뉴', run: () => { location.hash = '#/menu'; } },
			],
		});
	}

	/** 관리 · 세션 · 일감 · 보고 사이를 오가는 탭 (휴대폰). */
	function tabs(active) {
		const nav = el('nav', 'tabs');
		nav.setAttribute('aria-label', '화면');
		PAGES.forEach(([hash, label]) => {
			const link = el('a', 'tab' + (active === hash ? ' on' : ''), label);
			link.href = hash;
			if (active === hash) {
				link.setAttribute('aria-current', 'page');
			}
			nav.appendChild(link);
		});
		return nav;
	}

	function renderList() {
		root.textContent = '';
		root.appendChild(homeHeader('#/sessions'));
		root.appendChild(tabs('#/sessions'));
		root.appendChild(offlineBanner());
		if (isWide()) {
			// 넓은 화면: 목록은 왼쪽에 있다. 고른 세션의 대화가 여기에 열린다.
			root.appendChild(placeholder('sessions', '왼쪽에서 세션을 고르면 대화가 여기에 열립니다.'));
			return;
		}
		const list = el('main', 'list');
		root.append(sessionTools(list), list);
		fillSessions(list);
	}

	// 정렬과 구분은 휴대폰의 보기 설정이다. PC의 수동 배치는 그대로 둔다.
	const sessionSorts = { created: '세션 생성순', recent: '최근 활동순', oldest: '오래된 순', name: '이름순', reverse: '이름 역순', priority: '답 필요 우선', closed: '일감 종료순', order: 'PC 순서' };
	const sessionGroups = { type: '종류별', phase: '상태별', kind: 'AI별', role: '역할별', task: '일감별', none: '구분 없음' };
	const phaseLabels = { waiting: '답 필요', busy: '작업 중', error: '오류', ready: '대기', idle: '쉬는 중' };
	const sessionViewKey = 'ensemble.sessionOrder';
	const sessionView = { sort: 'created', group: 'type', query: '', folded: new Set() };
	try {
		const saved = JSON.parse(localStorage.getItem(sessionViewKey));
		if (saved && Object.keys(sessionSorts).includes(saved.sort)) sessionView.sort = saved.sort;
		if (saved && Object.keys(sessionGroups).includes(saved.group)) sessionView.group = saved.group;
	} catch { /* 저장소가 없으면 기본 보기 사용 */ }

	function sessionTools(list) {
		const tools = el('div', 'session-tools');
		const input = el('input', 'report-search-input');
		input.type = 'search';
		input.placeholder = '세션 · 작업 검색';
		input.setAttribute('aria-label', input.placeholder);
		input.value = sessionView.query;
		input.oninput = () => {
			sessionView.query = input.value;
			fillSessions(list);
			list.scrollTop = 0;
		};
		const controls = el('div', 'session-options');
		for (const [key, title, options] of [['sort', '정렬', sessionSorts], ['group', '구분', sessionGroups]]) {
			const select = el('select', 'notify-select');
			select.setAttribute('aria-label', '세션 ' + title);
			for (const [id, name] of Object.entries(options)) select.add(new Option(name, id));
			select.value = sessionView[key];
			select.onchange = () => {
				sessionView[key] = select.value;
				sessionView.folded.clear();
				const { sort, group } = sessionView;
				try { localStorage.setItem(sessionViewKey, JSON.stringify({ sort, group })); } catch { /* 이번 실행에만 적용 */ }
				fillSessions(list);
				list.scrollTop = 0;
			};
			controls.appendChild(select);
		}
		const find = el('div', 'session-find');
		find.append(input, iconButton('checks', '세션 여러 개 고르기 · 한꺼번에 지시하거나 지웁니다', openSessionPicker), iconButton('folder', '세션 관리와 순서 변경', openSessionAdmin));
		tools.append(find, controls);
		return tools;
	}

	function sessionSections(snapshot) {
		const { sort, group, query } = sessionView;
		const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
		const roleOf = s => s.reviewer ? '리뷰어' : isHelperSession(s) ? '도우미' : '일반';
		const found = snapshot.sessions.filter(s => {
			const fields = [s.name, s.work?.title, s.lastActivity, s.issueKey, KIND_LABEL[s.kind] || s.kind, phaseLabels[phaseOf(s)], roleOf(s)].join(' ').toLowerCase();
			return words.every(word => fields.includes(word));
		});
		// 순서와 종류별 구분은 PC 대화 목록과 같은 규칙을 쓰고, 'PC 순서'와 거꾸로 보기만 여기서 더한다.
		const parts = boardSections(found, { oldest: 'recent', reverse: 'name' }[sort] || sort, group === 'type' ? 'kind' : 'all')
			.map(part => ({ key: group + ':' + part.id, label: part.name, items: part.items }));
		for (const part of parts) {
			if (sort === 'order') part.items.sort((a, b) => a.order - b.order);
			else if (sort === 'oldest' || sort === 'reverse') part.items.reverse();
		}
		const labelOf = {
			phase: s => phaseLabels[phaseOf(s)], kind: s => KIND_LABEL[s.kind] || s.kind, role: roleOf, task: s => s.issueKey || '일감 없음',
		}[group];
		if (!labelOf) {
			return parts;
		}
		const sections = new Map();
		if (group === 'phase') {
			for (const label of Object.values(phaseLabels)) sections.set(label, { key: 'phase:' + label, label, items: [] });
		}
		for (const s of parts.flatMap(part => part.items)) {
			const label = labelOf(s);
			if (!sections.has(label)) sections.set(label, { key: group + ':' + label, label, items: [] });
			sections.get(label).items.push(s);
		}
		return [...sections.values()].filter(part => part.items.length);
	}

	/** 다른 앱에서 세션 버스에 들어온 세션. 대화는 이 앱에 없어 지시만 보낼 수 있다. */
	function externalSessions(snapshot) {
		const words = sessionView.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
		return (snapshot.external || []).filter(session => {
			const fields = [session.name, session.work?.task, KIND_LABEL[session.kind] || session.kind, '다른 앱'].join(' ').toLowerCase();
			return words.every(word => fields.includes(word));
		});
	}

	function externalRow(session) {
		const busy = session.state === 'busy';
		const row = el('div', 'row' + (busy ? ' busy' : ''));
		row.appendChild(el('span', 'dot ' + session.state));
		const body = el('div', 'row-body');
		const top = el('div', 'row-top');
		top.appendChild(el('span', 'row-name', session.name));
		appendSessionKind(top, session);
		if (busy) {
			top.appendChild(el('span', 'working', '작업 중'));
		}
		const bottom = el('div', 'row-bottom');
		bottom.appendChild(el('span', 'row-last', session.work ? session.work.task : '지금 하는 일을 알리지 않았습니다.'));
		body.append(top, bottom);
		row.append(body, iconButton('send', '지시 쓰기 · 받은 편지함으로 전해지고, 그 세션이 확인할 때 읽습니다', () => {
			state.picked.clear();
			state.selected.clear();
			state.selected.add(session.id);
			state.target = 'selected';
			location.hash = '#/';
		}));
		return row;
	}

	/** 휴대폰 탭과 넓은 화면의 왼쪽 목록에서 함께 사용한다. */
	function fillSessions(list) {
		list.replaceChildren();
		const snapshot = state.snapshot;
		if (!snapshot) {
			list.appendChild(el('p', 'boot', '세션을 불러오는 중…'));
			return;
		}
		const sections = sessionSections(snapshot).map(part => ({ ...part, draw: sessionRow }));
		const external = externalSessions(snapshot);
		if (external.length) {
			sections.push({ key: 'external', label: '다른 앱의 세션', items: external, draw: externalRow });
		}
		if (!sections.length) {
			list.appendChild(el('p', 'boot', snapshot.sessions.length || (snapshot.external || []).length ? '검색 결과가 없습니다.' : '세션이 없습니다. ＋로 새 세션을 만드세요.'));
			return;
		}
		for (const { key, label, items, draw } of sections) {
			const rows = el('div', 'session-rows');
			if (label) {
				const toggle = button('session-section', '', () => {
					rows.hidden = !rows.hidden;
					if (rows.hidden) sessionView.folded.add(key);
					else sessionView.folded.delete(key);
					toggle.setAttribute('aria-expanded', String(!rows.hidden));
				});
				rows.hidden = !sessionView.query.trim() && sessionView.folded.has(key);
				toggle.setAttribute('aria-expanded', String(!rows.hidden));
				toggle.append(svgIcon('chevron'), el('span', null, label), el('strong', null, String(items.length)));
				list.appendChild(toggle);
			}
			for (const session of items) rows.appendChild(draw(session));
			list.appendChild(rows);
		}
	}

	/** 넓은 화면에서 왼쪽 목록만 있고 아직 고른 것이 없을 때의 본문. */
	function placeholder(icon, text) {
		const box = el('main', 'placeholder');
		const mark = el('div', 'placeholder-mark');
		mark.appendChild(svgIcon(icon));
		box.appendChild(mark);
		box.appendChild(el('p', null, text));
		return box;
	}

	function appendAgentLogo(parent, session) {
		const kind = session.kind || sessionOf(session.id)?.kind;
		if (kind !== 'claude' && kind !== 'codex') return;
		const logo = tip(el('span', 'agent-logo ' + kind), KIND_LABEL[kind]);
		logo.setAttribute('role', 'img');
		logo.appendChild(svgIcon(kind));
		parent.appendChild(logo);
	}

	function appendSessionKind(parent, session) {
		const label = KIND_LABEL[session.kind || sessionOf(session.id)?.kind];
		if (label) {
			parent.appendChild(el('span', 'chip', label));
		}
	}

	function sessionRow(session) {
		// 작업 중·답 필요 세션은 줄 전체에 색을 깔아 목록에서 바로 보이게 한다.
		const live = session.pendingQuestions ? ' waiting' : session.state === 'busy' ? ' busy' : '';
		const row = el('a', 'row' + live + (session.id === state.sessionId ? ' on' : ''));
		row.href = '#/s/' + session.id;
		row.appendChild(el('span', 'dot ' + session.state));
		const body = el('div', 'row-body');
		const top = el('div', 'row-top');
		top.appendChild(el('span', 'row-name', session.name));
		appendSessionKind(top, session);
		if (isHelperSession(session)) {
			top.appendChild(tip(el('span', 'chip', '도우미'), session.helperOfName ? session.helperOfName + '에게서 받은 일' : '도우미 · 맡긴 세션은 정리됨'));
		}
		if (session.reviewer) {
			// 리뷰어로 지정한 세션: 이름 옆 방패 그림. 길게 누르면 역할과 리뷰 받을 작업이 보인다.
			const mark = top.appendChild(badge('shield', '리뷰어 · ' + session.reviewer.role + ' · 리뷰 받을 작업: ' + session.reviewer.scope));
			mark.classList.add('row-reviewer');
		}
		if (session.issueKey) {
			top.appendChild(el('span', 'chip', session.issueKey));
		}
		top.appendChild(el('span', 'row-time', ago(session.lastActivityAt)));
		body.appendChild(top);
		const bottom = el('div', 'row-bottom');
		bottom.appendChild(el('span', 'row-last', session.state === 'error' && session.errorMessage ? session.errorMessage : (session.lastActivity || '')));
		if (session.pendingQuestions) {
			bottom.appendChild(el('span', 'badge', '답 필요 ' + session.pendingQuestions));
		} else if (session.state === 'busy') {
			const working = el('span', 'working');
			working.appendChild(el('span', 'working-spin'));
			working.appendChild(document.createTextNode(session.throttled ? '리소스 대기' : session.turnStartedAt ? '작업 중 · ' : '작업 중'));
			if (session.turnStartedAt && !session.throttled) {
				working.appendChild(since(session.turnStartedAt));
			}
			bottom.appendChild(working);
		} else if (session.stalled) {
			bottom.appendChild(el('span', 'badge stalled', session.limitResumeAt > Date.now() ? '멈춤 · ' + resumeClock(session.limitResumeAt) + '쯤 다시 함' : '멈춤'));
		}
		body.appendChild(bottom);
		row.appendChild(body);
		return row;
	}

	// ---- 대화 ----

	let chatNodes = new Map();
	let chatBox = null;
	/** 앞뒤에 남은 대화를 더 받는 단추. 대화 칸의 처음과 끝에 둔다. */
	let chatOlder = null;
	let chatNewer = null;
	let chatLatest = null;
	let chatStatus = null;
	let chatAwake = null;
	let chatReviewer = null;
	let composer = null;
	let waitingBar = null;

	function renderChat() {
		root.textContent = '';
		chatNodes = new Map();
		const session = sessionOf(state.sessionId);
		// 늘 깨어 있기 토글 자리: 세션 상태가 오면 updateChatHeader 가 채운다 (PC 대화 머리줄과 같다).
		chatAwake = el('span', 'bar-slot');
		// 리뷰어 단추 자리: 리뷰어인지에 따라 updateChatHeader 가 채운다 (PC 카드 메뉴의 리뷰어 지정·역할 고치기·풀기).
		chatReviewer = el('span', 'bar-slot');
		const bar = header(session ? session.name : '세션', '', {
			back: state.home,
			actions: [{ icon: 'search', label: '대화 내용 검색', module: 'search', run: () => state.chatFind ? closeChatFind() : openChatFind() }, { node: chatReviewer, module: 'reviewer' }, { node: chatAwake }, { icon: 'trash', label: '세션 지우기', run: () => deleteSessionFromPhone(state.sessionId) }],
		});
		bar.classList.add('chat-bar');
		chatStatus = bar.querySelector('.bar-titles').appendChild(el('div', 'bar-sub'));
		root.appendChild(bar);
		root.appendChild(offlineBanner());
		chatBox = el('main', 'chat');
		chatBox.appendChild(el('p', 'boot', '대화를 불러오는 중…'));
		root.appendChild(chatBox);
		chatOlder = button('chat-more', '', () => moreTalk(true));
		chatNewer = button('chat-more', '', () => moreTalk(false));
		const ends = root.appendChild(el('div', 'scroll-ends'));
		chatLatest = ends.appendChild(iconButton('down', '최신 대화로 이동', showLatest, 'round off'));
		chatBox.addEventListener('scroll', drawLatest, { passive: true });
		// 작업 중에 보내 아직 읽지 않은 메시지가 있으면 대화와 입력창 사이에 나온다 (대화를 가리지 않는다).
		waitingBar = el('div', 'waiting-bar');
		waitingBar.hidden = true;
		root.appendChild(waitingBar);
		root.appendChild(buildComposer());
		updateChatHeader();
		if (state.entries) {
			renderEntries();
		}
		if (state.chatFind) {
			openChatFind();
			showFound(); // 화면 폭이 바뀌어 다시 그렸으면 보던 글이 밀려나 있다.
		}
	}

	/** 세션을 지운다. 대화 기록은 PC 에 남는다. 일하는 중이면 하던 일을 멈추고 지운다. */
	/** 세션을 지울 때 대화 기록까지 지울지 고르는 칸. */
	const DELETE_HISTORY_OPTION = {
		label: '대화 기록도 지우기',
		warning: '대화 기록과 보낸 첨부 파일을 PC에서 지웁니다. 되살릴 수 없습니다. 보고함의 보고는 남습니다.',
		action: '기록까지 지우기',
	};

	async function deleteSessionFromPhone(sessionId) {
		const session = sessionOf(sessionId);
		if (!session) {
			toast('이미 지웠거나 숨긴 세션입니다.');
			return;
		}
		const busy = session.state === 'busy' ? ' 일하는 중이라 하던 일을 멈추고 지웁니다.' : '';
		const answer = await askWithOption('세션 지우기', '"' + session.name + '" 세션을 지울까요? 고르지 않으면 대화 기록은 PC에 남겨 둡니다.' + busy, '지우기', DELETE_HISTORY_OPTION);
		if (!answer) {
			return;
		}
		try {
			await api('/api/delete-session', { sessionId, deleteHistory: answer.checked });
			if (answer.checked) {
				forgetSessionFiles(sessionId);
			}
			toast('"' + session.name + '" 세션을 ' + (answer.checked ? '대화 기록까지 ' : '') + '지웠습니다.');
			await loadSnapshot().catch(() => undefined);
			const target = backTarget(state.home || '#/');
			goneScreens.add('#/s/' + sessionId);
			trail = trail.filter(item => !goneScreens.has(item));
			location.replace(target);
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 지우지 못했습니다.' : (error.message || '지우지 못했습니다.'));
		}
	}

	/** 처음 지정할 때 «리뷰를 받아야 하는 작업» 기본값 (PC 의 리뷰어 지정 창과 같다). */
	const DEFAULT_REVIEW_SCOPE = '코드를 고친 뒤 끝났다고 보고하거나 커밋하기 전';

	/**
	 * 리뷰어 지정 판 (PC 카드 메뉴의 리뷰어 지정 창과 같다). 역할과 리뷰를 받아야 하는 작업을 적어 지정하고, 이미 리뷰어면 고치거나 푼다.
	 * 지정하면 PC 앙상블이 세션 버스에 공지를 걸어 다른 세션들이 이 리뷰어에게 리뷰를 요청한다.
	 */
	function openReviewerSheet(sessionId) {
		const session = sessionOf(sessionId);
		if (!session) {
			toast('이미 지웠거나 숨긴 세션입니다.');
			return;
		}
		if (isHelperSession(session) && !session.reviewer) {
			toast('도우미 세션은 리뷰어로 지정할 수 없습니다. 보통 세션을 고르거나 새 세션을 만들어 지정하세요.');
			return;
		}
		const editing = !!session.reviewer;
		sheet(session.name + ' — ' + (editing ? '리뷰어 역할 고치기' : '리뷰어로 지정'), (body, close) => {
			body.appendChild(el('p', 'sheet-text', '리뷰어는 늘 깨어 있고, 오래 쉬어도 정리되지 않으며, 리뷰 말고 다른 일은 맡지 않습니다. 지정하면 세션 버스에 공지가 걸려 다른 세션들이 알게 됩니다.'));
			const form = el('form', 'reviewer-form');
			const roleLabel = el('label', 'label', '역할 (리뷰어가 할 일)');
			roleLabel.htmlFor = 'reviewer-role';
			const role = el('textarea');
			role.id = 'reviewer-role';
			role.rows = 4;
			role.maxLength = 4000;
			role.placeholder = '예: 코드 리뷰어 — 고친 코드의 정확성·회귀·시험 누락을 보고, 막을 결함과 권장 사항을 나눠 답한다';
			role.value = editing ? session.reviewer.role : '';
			const scopeLabel = el('label', 'label', '리뷰를 받아야 하는 작업');
			scopeLabel.htmlFor = 'reviewer-scope';
			const scope = el('textarea');
			scope.id = 'reviewer-scope';
			scope.rows = 2;
			scope.maxLength = 2000;
			scope.placeholder = DEFAULT_REVIEW_SCOPE;
			scope.value = editing ? session.reviewer.scope : DEFAULT_REVIEW_SCOPE;
			form.appendChild(roleLabel);
			form.appendChild(role);
			form.appendChild(scopeLabel);
			form.appendChild(scope);
			form.appendChild(el('p', 'sheet-sub', '다른 세션들은 이 작업을 하면 끝났다고 보고하거나 커밋하기 전에 이 리뷰어에게 리뷰를 요청합니다.'));
			let sending = false;
			const row = el('div', 'sheet-actions');
			const save = el('button', 'primary', editing ? '고치기' : '리뷰어로 지정');
			save.type = 'submit';
			let clear = null;
			const refresh = () => {
				save.disabled = sending || !role.value.trim() || !scope.value.trim();
				if (clear) {
					clear.disabled = sending;
				}
			};
			const send = async (data, done, failed) => {
				sending = true;
				refresh();
				try {
					await api('/api/reviewer', { sessionId, ...data });
					toast(done);
					close();
					loadSnapshot().catch(() => undefined);
				} catch (error) {
					toast(error instanceof NetworkError ? 'PC에 닿지 않아 ' + failed + ' 못했습니다.' : (error.message || failed + ' 못했습니다.'));
				} finally {
					sending = false;
					refresh();
				}
			};
			if (editing) {
				clear = row.appendChild(button('secondary danger', '지정 풀기', () => {
					if (!sending) {
						send({ clear: true }, '"' + session.name + '" 세션의 리뷰어 지정을 풀었습니다. 버스의 세션들에 알렸습니다.', '지정을 풀지');
					}
				}));
			}
			row.appendChild(button('secondary', '취소', () => close()));
			row.appendChild(save);
			form.appendChild(row);
			role.addEventListener('input', refresh);
			scope.addEventListener('input', refresh);
			form.addEventListener('submit', event => {
				event.preventDefault();
				if (save.disabled) {
					return;
				}
				send({ role: role.value.trim(), scope: scope.value.trim() },
					editing ? '"' + session.name + '" 리뷰어 역할을 고쳤습니다. 버스의 세션들에 알렸습니다.' : '"' + session.name + '" 세션을 리뷰어로 정했습니다. 버스의 세션들에 공지했습니다.',
					editing ? '역할을 고치지' : '리뷰어로 지정하지');
			});
			refresh();
			body.appendChild(form);
			// 새로 지정할 때만 역할 칸에 바로 쓰게 한다. 고치기 판은 풀기만 하려는 때가 많아 키보드를 올리지 않는다
			if (!editing) {
				setTimeout(() => role.focus(), 0);
			}
		});
	}

	function updateChatHeader() {
		const session = sessionOf(state.sessionId);
		if (!chatStatus) {
			return;
		}
		if (!session) {
			chatStatus.textContent = state.snapshot ? '이 세션은 지워졌거나 숨겨졌습니다.' : '';
			for (const slot of [chatAwake, chatReviewer]) {
				if (slot) {
					slot.textContent = '';
					delete slot.dataset.look;
				}
			}
			return;
		}
		// 도우미 세션은 리뷰어로 지정할 수 없어 방패를 그리지 않는다 (PC 카드 메뉴도 막아 둔다)
		const reviewerLook = isHelperSession(session) && !session.reviewer ? 'helper' : session.reviewer ? 'on' : 'off';
		if (chatReviewer && chatReviewer.dataset.look !== reviewerLook) {
			const focused = chatReviewer.contains(document.activeElement);
			chatReviewer.textContent = '';
			chatReviewer.dataset.look = reviewerLook;
			if (reviewerLook !== 'helper') {
				const node = chatReviewer.appendChild(iconButton('shield', session.reviewer ? '리뷰어 · 누르면 역할을 고치거나 지정을 풉니다' : '리뷰어로 지정', () => openReviewerSheet(session.id), 'bar-reviewer' + (session.reviewer ? ' on' : '')));
				node.setAttribute('aria-pressed', String(!!session.reviewer));
				if (focused) {
					node.focus({ preventScroll: true });
				}
			}
		}
		// 늘 깨어 있기 토글은 켜짐·리뷰어가 바뀔 때만 다시 만든다 (키보드 포커스가 풀리지 않게).
		const look = (session.keepAwake ? 'on' : 'off') + (session.reviewer ? ':reviewer' : '');
		if (chatAwake && chatAwake.dataset.look !== look) {
			const focused = chatAwake.contains(document.activeElement);
			chatAwake.textContent = '';
			chatAwake.dataset.look = look;
			const toggle = chatAwake.appendChild(awakeToggle(session, 'bar-awake'));
			if (focused) {
				toggle.focus({ preventScroll: true });
			}
		}
		const title = root.querySelector('.bar-title');
		if (title) {
			title.textContent = session.name;
		}
		const parts = [KIND_LABEL[session.kind] || session.kind, session.throttled ? '리소스 대기' : STATE_LABEL[session.state] || session.state];
		if (isHelperSession(session)) {
			parts.unshift('도우미');
		}
		if (session.contextPercent !== undefined) {
			parts.push('컨텍스트 ' + session.contextPercent + '%');
		}
		chatStatus.textContent = parts.join(' · ');
		chatStatus.className = 'bar-sub state-' + session.state;
		if (composer) {
			composer.refresh();
		}
		drawWaiting();
	}

	/** 작업 중에 보내 에이전트가 아직 읽지 않은 메시지가 있으면, 바로 답 받기와 멈추고 읽기를 보인다. */
	function drawWaiting() {
		if (!waitingBar) {
			return;
		}
		const session = sessionOf(state.sessionId);
		const waiting = session && session.state === 'busy' && state.entries ? state.entries.filter(entry => entry.type === 'user' && entry.waiting) : [];
		const signature = waiting.map(entry => entry.id).join(',');
		if (waitingBar.dataset.signature === signature) {
			return;
		}
		waitingBar.dataset.signature = signature;
		waitingBar.textContent = '';
		waitingBar.hidden = !waiting.length;
		if (!waiting.length) {
			return;
		}
		const last = waiting[waiting.length - 1];
		const label = badge('clock', '작업 중이라 에이전트가 아직 읽지 않았습니다. 지금 단계가 끝나면 읽습니다');
		label.classList.add('waiting-mark');
		if (waiting.length > 1) {
			label.appendChild(el('span', 'waiting-count', String(waiting.length)));
		}
		waitingBar.appendChild(label);
		waitingBar.appendChild(el('span', 'waiting-text', last.text || '첨부'));
		waitingBar.appendChild(ofModule('quick-answer', iconButton('zap', '바로 답 받기 · 하던 일은 그대로 둡니다', event => {
			event.currentTarget.disabled = true;
			askWaiting(last.id);
		}, 'round quick')));
		waitingBar.appendChild(iconButton('stop', '멈추고 이 메시지부터 읽기', event => {
			event.currentTarget.disabled = true;
			stopWork(true, last.id);
		}, 'round halt'));
	}

	async function askWaiting(entryId) {
		try {
			await api('/api/ask-now', { sessionId: state.sessionId, entryId });
			await loadHistory();
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않았습니다.' : (error.message || '바로 답을 받지 못했습니다.'));
			if (waitingBar) {
				waitingBar.dataset.signature = '';
				drawWaiting();
			}
		}
	}

	/** 하던 일을 멈춘다. thenRead 면 작업 중에 보낸 메시지를 버리지 않고 멈춘 뒤 바로 읽게 한다. */
	async function stopWork(thenRead, entryId) {
		try {
			await api('/api/interrupt', { sessionId: state.sessionId, thenRead, entryId });
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않았습니다.' : (error.message || '멈추지 못했습니다.'));
		}
	}

	function attachmentNode(attachment, sessionId) {
		const isImage = /^image\//.test(attachment.mimeType || '') && attachment.url;
		const open = (target = attachment) => {
			if (!target.url) {
				toast('PC에 있는 파일이라 휴대폰에서 열 수 없습니다.');
			} else if (bridge && bridge.openFile) {
				bridge.openFile(location.origin + target.url, target.name);
			} else {
				window.open(target.url, '_blank', 'noopener');
			}
		};
		if (attachment.url && /^video\//.test(attachment.mimeType || '')) {
			return button('attach-file', '▶ ' + attachment.name, () => mediaViewer([
				{ kind: 'video', src: attachment.url, label: attachment.name, sessionId },
			], 0, { outside: () => open() }));
		}
		if (isImage) {
			const image = el('img', 'attach-image');
			image.src = attachment.url;
			image.alt = attachment.name;
			image.loading = 'lazy';
			image.ensembleMedia = { kind: 'image', src: attachment.url, label: attachment.name, attachment, sessionId };
			// 대화에 보이는 그림을 한 묶음으로 열어 옆으로 밀어 넘긴다.
			image.addEventListener('click', () => openMediaGroup(image, 'img.attach-image', document, { outside: item => open(item.attachment) }));
			return image;
		}
		if (attachment.url && isModel(attachment.name)) {
			// 첨부에는 크기가 없어 받을 때 상한을 본다.
			return button('attach-file', '📎 ' + attachment.name, () => modelViewer({ url: attachment.url, name: attachment.name, size: 0, kind: 'file' }, undefined, { sessionId }));
		}
		return button('attach-file', '📎 ' + attachment.name, () => open());
	}

	function foldable(className, summaryText, build) {
		const details = el('details', className);
		details.appendChild(el('summary', null, summaryText));
		let built = false;
		const ensure = () => {
			if (!built && details.open) {
				built = true;
				build(details);
			}
		};
		details.addEventListener('toggle', ensure);
		details.ensure = ensure;
		return details;
	}

	/** 진행 중이라는 표시로만 쓴 글(점 하나 등)인지 본다. */
	function isProgressDots(text) {
		return /^[\s.·…。]+$/.test(text || '') && /[.·…。]/.test(text);
	}

	function entryNode(entry) {
		switch (entry.type) {
			case 'user': {
				const node = el('div', 'msg user');
				if (entry.from) {
					node.appendChild(el('div', 'msg-from', '↪ 보낸 세션: ' + entry.from.name));
				} else if (entry.quick) {
					node.classList.add('quick');
					node.appendChild(badge('zap', '즉시 보냄 · 하던 일은 그대로 이어 갑니다'));
				} else if (entry.broadcast) {
					node.appendChild(badge('broadcast', '관리 화면에서 여러 에이전트에게 보낸 지시'));
				}
				if (entry.waiting) {
					node.classList.add('waiting');
					node.appendChild(badge('clock', '작업 중이라 아직 읽지 않았습니다'));
				}
				if (entry.attachments && entry.attachments.length) {
					const attachments = el('div', 'attachments');
					entry.attachments.forEach(attachment => attachments.appendChild(attachmentNode(attachment, state.sessionId)));
					node.appendChild(attachments);
				}
				if (entry.text) {
					node.appendChild(el('div', 'msg-text', entry.text));
				}
				return node;
			}
			case 'assistant': {
				if (!entry.streaming && isProgressDots(entry.text)) {
					// 진행 중이라는 표시로 찍은 점은 작게 이어 보인다.
					const dots = el('div', 'msg dots', '·'.repeat(Math.min(entry.text.trim().length, 3)));
					dots.setAttribute('aria-label', '진행 중');
					return dots;
				}
				const node = el('div', 'msg assistant' + (entry.streaming ? ' streaming' : '') + (entry.quick ? ' quick' : ''));
				if (entry.quick) {
					const marks = el('div', 'quick-label');
					marks.appendChild(badge('zap', '즉시 답 · 하던 일과 따로 바로 답했습니다'));
					if (entry.forwarded) {
						marks.appendChild(badge('forward', '지시가 있어 하던 일에도 전했습니다'));
					}
					node.appendChild(marks);
				}
				// 답에 나온 PC 파일(영상·이미지 등)은 글에서는 이름만 남기고, 아래에서 바로 보고 틀게 한다.
				const files = !entry.streaming && Array.isArray(entry.files) ? entry.files : [];
				node.appendChild(markdown(files.length ? plainLinks(entry.text) : entry.text));
				if (files.length) {
					const list = el('div', 'chat-files');
					files.slice(0, 12).forEach((file, index) => list.appendChild(fileView(file, index, state.sessionId)));
					node.appendChild(list);
				}
				return node;
			}
			case 'thinking':
				return foldable('fold thinking', entry.streaming ? '생각하는 중…' : '생각', details => details.appendChild(el('div', 'fold-text', entry.text)));
			case 'tool': {
				const mark = entry.status === 'running' ? '⏳' : entry.status === 'error' ? '⚠' : '✓';
				return foldable('fold tool ' + entry.status, mark + ' ' + (!entry.title || entry.title === entry.name ? entry.name : entry.title.startsWith(entry.name) ? entry.title : entry.name + ' — ' + entry.title), details => {
					if (entry.input) {
						details.appendChild(el('div', 'fold-label', '입력'));
						details.appendChild(el('pre', null, entry.input));
					}
					if (entry.output) {
						details.appendChild(el('div', 'fold-label', '결과'));
						details.appendChild(el('pre', null, entry.output));
					}
					if (!entry.input && !entry.output) {
						details.appendChild(el('div', 'fold-text', '내용이 없습니다.'));
					}
				});
			}
			case 'notice':
				return el('div', 'notice ' + entry.level, entry.text);
			case 'question':
				return questionNode(entry);
			case 'result': {
				const node = el('div', 'result' + (entry.ok ? '' : ' failed'), (entry.ok ? '끝남' : '실패') + ' · ' + duration(entry.durationMs));
				if (!entry.ok && entry.text) {
					node.appendChild(el('div', 'result-text', entry.text));
				}
				return node;
			}
			case 'handoff': {
				const node = el('div', 'card handoff');
				node.appendChild(el('div', 'card-kind', '인계'));
				node.appendChild(el('div', 'card-title', entry.fromName + ' → ' + entry.toName));
				node.appendChild(el('div', 'card-detail', entry.text.length > 600 ? entry.text.slice(0, 600) + '…' : entry.text));
				return node;
			}
		}
		return el('div', 'notice info', '');
	}

	// -- 질문 카드 --

	/** 카드의 질문들. 옛 PC 와 권한 요청은 질문 하나의 제목과 선택지만 온다. */
	function questionItems(entry) {
		return Array.isArray(entry.items) && entry.items.length ? entry.items
			: [{ id: '1', title: entry.title, detail: entry.detail, options: entry.options || [] }];
	}

	/** 선택지의 그림 모두. 옛 PC 는 첫 그림의 주소만 준다. */
	function optionImages(option) {
		return option.images && option.images.length ? option.images : option.imageUrl ? [{ imageUrl: option.imageUrl }] : [];
	}

	function optionName(option) {
		return (/^\d{1,2}$/.test(option.value) && option.value !== option.label ? option.value + '. ' : '') + option.label;
	}

	/** 질문 하나의 답을 글로: «1. 둥근 상자, 3. 네모 상자 · 덧붙임: 뚜껑은 빼고». */
	function pickText(item, pick, separator = ' · ') {
		const chosen = item.options.filter(option => pick.values.includes(option.value)).map(optionName).join(', ');
		return chosen && pick.text ? chosen + separator + '덧붙임: ' + pick.text : chosen || pick.text || '';
	}

	/** 답한 질문의 답들. 옛 기록은 값("4")이나 보낸 글("4. 시안-04") 하나로만 남아 있다. */
	function answeredPicks(entry, items) {
		if (Array.isArray(entry.picks) && entry.picks.length) {
			return entry.picks;
		}
		const chosen = items.length === 1 && items[0].options.find(option => option.value === entry.answer || option.value + '. ' + option.label === entry.answer);
		return [{ id: items[0].id, values: chosen ? [chosen.value] : [], text: chosen ? '' : String(entry.answer) }];
	}

	/** 고르다 만 답을 이만큼만 기기에 남긴다. 오래된 것부터 버린다. */
	const ANSWER_DRAFTS = 40;

	/** 질문 카드에서 고르다 만 답. 카드를 다시 그리거나 화면을 옮겨도, 앱을 닫아도 남는다. */
	function answerDraft(entryId, items) {
		const kept = state.answers.get(entryId) || {};
		const picks = {};
		for (const item of items) {
			const pick = kept.picks && kept.picks[item.id];
			picks[item.id] = {
				values: item.options.map(option => option.value).filter(value => !!pick && Array.isArray(pick.values) && pick.values.includes(value)),
				text: pick && typeof pick.text === 'string' ? pick.text : '',
			};
		}
		return { many: kept.many === true, picks };
	}

	/** 질문의 직접 답하기 칸에 붙인 첨부 ('질문 카드:질문' → 목록). 크기가 커서 기기에 남기지 않는다. */
	const answerFiles = new Map();
	function filesOf(entryId, itemId) {
		const key = entryId + ':' + itemId;
		if (!answerFiles.has(key)) {
			answerFiles.set(key, []);
		}
		return answerFiles.get(key);
	}

	/** 그린 것을 붙일 목록. 답을 기다리던 질문이 그리는 사이 닫혔으면 그 대화의 입력칸이다 (PC 와 같다). */
	function openFiles(list) {
		const key = [...answerFiles.keys()].find(each => answerFiles.get(each) === list);
		const mine = entry => key.startsWith(entry.id + ':');
		const shown = key && (state.entries || []).find(mine);
		if (!key || (shown ? shown.answer === undefined : ((state.snapshot && state.snapshot.questions) || []).some(question => mine(question.entry)))) {
			return list;
		}
		if (!shown) {
			throw new Error('질문이 이미 닫혀 붙일 곳이 없습니다. 그 세션의 대화에 다시 첨부해 주세요.');
		}
		return state.attachments;
	}

	/** 에이전트가 다시 물어 닫힌 앞 카드에서 고르다 만 답을 새 카드로 옮긴다. */
	function carryAnswer(entry, items) {
		if (entry.answer === undefined) {
			for (const item of items.filter(each => each.before)) {
				const from = item.before.join(':');
				const to = entry.id + ':' + item.id;
				// 목록을 통째로 넘긴다. 앞 카드에서 열어 둔 그리기 창과 읽던 파일도 새 카드에 붙는다.
				if (answerFiles.has(from) && !answerFiles.has(to)) {
					answerFiles.set(to, answerFiles.get(from));
					answerFiles.delete(from);
				}
			}
		}
		const carried = items.filter(item => item.before && state.answers.has(item.before[0]));
		if (entry.answer !== undefined || !carried.length) {
			return;
		}
		if (!state.answers.has(entry.id)) {
			const picks = {};
			let many = false;
			for (const item of carried) {
				const old = answerDraft(item.before[0], [{ ...item, id: item.before[1] }]);
				picks[item.id] = old.picks[item.before[1]];
				many = many || old.many;
			}
			keepAnswer(entry.id, { many, picks });
		}
		carried.forEach(item => keepAnswer(item.before[0]));
	}

	function keepAnswer(entryId, draft) {
		state.answers.delete(entryId);
		if (draft && (draft.many || Object.values(draft.picks).some(pick => pick.values.length || pick.text))) {
			state.answers.set(entryId, draft);
			while (state.answers.size > ANSWER_DRAFTS) {
				state.answers.delete(state.answers.keys().next().value);
			}
		}
		saveDrafts();
	}

	/**
	 * 그 세션에 글을 보내면 그 글을 답으로 삼아 닫히는 질문들.
	 * 권한 요청과 질문 도구로 물은 카드는 닫히지 않고, 대화 명령(/compact 등)은 답이 아니다.
	 * 글로 물은 질문은 선택지의 값이 번호이고, 질문 도구는 값과 이름이 같다 (이름이 숫자일 수도 있다).
	 */
	function questionsClosedBy(sessionId, text) {
		return text.startsWith('/') ? [] : ((state.snapshot && state.snapshot.questions) || []).filter(question => question.sessionId === sessionId)
			.filter(({ entry, cards }) => {
				if (cards) { // 새 PC 는 글로 닫히는 카드를 알려 준다. 도구로 물은 채 끊겨 글 질문이 된 카드도 있다.
					return entry.answer === undefined;
				}
				const options = questionItems(entry).flatMap(item => item.options);
				return entry.questionKind === 'question' && entry.answer === undefined && options.every(option => /^\d{1,2}$/.test(option.value)) &&
					(!options.length || options.some(option => option.value !== option.label));
			}).map(question => question.entry);
	}

	/** 세션에 보내는 글 끝에 열린 질문에서 고르다 만 답을 붙인다. 그 글로 질문이 닫혀도 고른 것이 사라지지 않게 한다 (PC 와 같은 모양). */
	function withPicks(sessionId, text) {
		const lines = questionsClosedBy(sessionId, text).flatMap(entry => {
			const items = questionItems(entry);
			const { picks } = answerDraft(entry.id, items);
			const answers = items.map(item => [pickText(item, { values: picks[item.id].values, text: picks[item.id].text.trim() }, ' / '),
				filesOf(entry.id, item.id).length ? '첨부: ' + filesOf(entry.id, item.id).map(file => file.name).join(', ') : ''].filter(Boolean).join(' / '));
			return answers.some(Boolean) ? items.map((item, index) => '- ' + item.title + ' → ' + (answers[index] || '아직 답하지 않음')) : [];
		});
		return lines.length ? [text, ['[질문 답변 · 고르던 것까지]', ...lines].join('\n')].filter(Boolean).join('\n\n') : text;
	}

	/** 글을 보내면 닫히는 질문에 붙여 둔 첨부를 그 글의 첨부 뒤에 더한다. 한 번에 보낼 수 있는 만큼을 넘으면 보내지 않고 알린다. */
	function withPickFiles(sessionId, text, files) {
		const all = files.concat(questionsClosedBy(sessionId, text).flatMap(entry => questionItems(entry).flatMap(item => filesOf(entry.id, item.id))));
		if (all.length > files.length && (all.length > ATTACH_MAX || all.reduce((sum, file) => sum + (file.size || 0), 0) > ATTACH_BYTES)) {
			throw new Error('질문에 붙인 첨부까지 ' + ATTACH_MAX + '개, 9MB 를 넘습니다. 첨부를 빼거나 질문에 먼저 답해 주세요.');
		}
		return all;
	}

	/** 답했거나 닫힌 질문에 붙인 첨부를 치운다. */
	function dropAnswerFiles(entry) {
		for (const item of questionItems(entry)) {
			const files = filesOf(entry.id, item.id);
			if (files.length) {
				releaseAttachments(files);
			}
			answerFiles.delete(entry.id + ':' + item.id);
		}
	}

	/** 글을 보내 닫힌 질문은 고르던 답·첨부와 함께 치운다. */
	function closeQuestions(sessionId, text) {
		for (const entry of questionsClosedBy(sessionId, text)) {
			keepAnswer(entry.id);
			dropAnswerFiles(entry);
			forgetQuestion(entry.id);
		}
	}

	/** 그 세션의 대화를 열고 질문이 있는 자리로 간다. */
	function openQuestion(sessionId, entryId) {
		state.seek = { sessionId, entryId };
		location.hash = '#/s/' + sessionId;
	}

	/** 질문 자리로 가려고 연 대화면 그 질문을 화면에 보인다. 대화에 없으면 false. */
	function showSeek() {
		const seek = state.seek;
		if (!seek || seek.sessionId !== state.sessionId) {
			return false;
		}
		state.seek = null;
		const item = chatNodes.get(seek.entryId);
		if (!item) {
			return false;
		}
		chatBox.scrollTop += item.node.getBoundingClientRect().top - chatBox.getBoundingClientRect().top - 12;
		item.node.classList.add('sought');
		return true;
	}

	/**
	 * 질문 카드. owner 를 주면 관리 화면의 질문함 카드로 그린다 (세션 이름과 시각, 대화로 가는 단추를 함께 보인다).
	 * 질문 하나에서 하나만 고를 때는 누르는 즉시 보내고, 질문이 여럿이거나 여러 개를 고를 때는 고른 뒤 '답 보내기'로 한 번에 보낸다.
	 */
	function questionNode(entry, owner) {
		const permission = entry.questionKind === 'permission';
		const answered = entry.answer !== undefined;
		const items = questionItems(entry);
		const several = items.length > 1;
		const sessionId = owner ? owner.sessionId : state.sessionId;
		const node = el('div', 'card question' + (answered ? ' answered' : '') + (permission ? ' permission' : '') + (several ? ' several' : ''));
		node.dataset.question = entry.id;
		const kind = permission ? '권한 요청' : several ? '질문 ' + items.length + '개' : '질문';
		if (owner) {
			const top = el('div', 'card-top');
			const who = el('a', 'card-who', owner.sessionName);
			who.href = '#/s/' + owner.sessionId;
			who.addEventListener('click', () => { state.seek = { sessionId: owner.sessionId, entryId: entry.id }; });
			top.appendChild(who);
			top.appendChild(el('span', 'card-kind', kind));
			top.appendChild(el('span', 'card-time', ago(entry.ts)));
			top.appendChild(iconButton('message', '대화 열기 · 이 질문이 있는 자리로 갑니다', () => openQuestion(owner.sessionId, entry.id), 'chip-icon card-chat'));
			node.appendChild(top);
		} else {
			node.appendChild(el('div', 'card-kind', kind));
		}

		/** 카드에 보이는 그림 모두. 하나를 누르면 이 차례로 넘겨 본다. */
		const album = [];
		// 크게 보는 동안 화면 폭이 바뀌면 카드가 새로 만들어진다. 고르기는 그때 화면에 있는 카드에 한다.
		const picking = () => document.querySelector('[data-question="' + CSS.escape(entry.id) + '"]')?.picking;
		const viewAlbum = spot => {
			const shown = album.filter(item => !item.broken);
			mediaViewer(shown, Math.max(0, shown.indexOf(spot)), {
				caption: (item, index) => item.label + '  ·  ' + (index + 1) + ' / ' + shown.length,
				pick: answered || !album.some(item => item.option) ? undefined : {
					label: item => !item.option || !picking() ? '' : picking().holds(item.item, item.option) ? '고르기 풀기' : '이걸로 고르기',
					run: index => {
						const card = picking();
						if (card) {
							card.choose(shown[index].item, shown[index].option);
						} else {
							toast('이미 답했거나 사라진 질문입니다.');
						}
					},
				},
			});
		};
		/** 그림이나 영상 하나. 잘리지 않게 보이고 누르면 크게 본다(영상은 재생한다). 받지 못하면 이름과 다시 받기를 보인다. */
		const picture = (image, label, item, option) => {
			const name = image.name || label;
			const video = !!image.videoUrl;
			const url = image.videoUrl || image.imageUrl;
			if (!url && /^https?:\/\//i.test(image.link || '')) {
				const link = el('a', 'qpic qpic-link');
				link.href = image.link;
				link.target = '_blank';
				link.rel = 'noopener noreferrer';
				link.append(svgIcon('external'), el('span', 'qpic-name', name), el('span', null, '웹 그림 열기'));
				return link;
			}
			const frame = el('div', 'qpic');
			const spot = { kind: video ? 'video' : 'image', src: url, name, label, sessionId, item, option, broken: !url };
			album.push(spot);
			const view = button('qpic-view', '', () => viewAlbum(spot));
			view.setAttribute('aria-label', label + (video ? ' 재생' : ' 크게 보기'));
			const img = el(video ? 'video' : 'img');
			if (video) {
				// 첫 장면만 받아 보인다. 재생은 크게 보는 창에서 한다.
				img.muted = true;
				img.preload = 'metadata';
				img.setAttribute('playsinline', '');
				img.tabIndex = -1;
			} else {
				img.alt = label;
				img.loading = 'lazy';
				img.decoding = 'async';
			}
			view.appendChild(img);
			const big = video && image.size > AUTO_VIDEO_BYTES; // 보고 미리보기와 같은 한도. 큰 영상은 누르면 그때 받는다.
			if (video) {
				view.appendChild(el('span', 'rmedia-play')).appendChild(svgIcon('play'));
				if (big) {
					view.appendChild(el('span', 'qpic-size', fileSize(image.size)));
				}
			}
			const lost = el('div', 'qpic-lost');
			lost.append(el('span', null, video ? '받지 못했거나 이 휴대폰이 틀 수 없는 영상' : '그림을 받지 못함'), el('span', 'qpic-name', name), button('chip-button', '다시 받기', () => {
				if (url) {
					load();
				} else {
					(owner ? loadSnapshot() : loadHistory()).catch(() => toast('PC에 닿지 않아 받지 못했습니다.'));
				}
			}));
			const draw = broken => {
				spot.broken = broken;
				view.hidden = broken;
				lost.hidden = !broken;
			};
			const load = () => {
				draw(false);
				img.removeAttribute('src');
				img.src = video ? url + '#t=0.1' : url;
			};
			// 영상 코덱만 모르면 오류 없이 소리만 받는다. 빈칸 대신 틀 수 없다고 알린다.
			img.addEventListener(video ? 'loadeddata' : 'load', () => video && !img.videoWidth ? draw(true) : frame.classList.add('ready'));
			img.addEventListener('error', () => draw(true));
			frame.append(view, lost);
			if (url) {
				draw(false);
				if (!video) {
					load();
				} else if (!big) {
					whenVisible(frame, load);
				}
			} else {
				draw(true);
			}
			return frame;
		};
		const pictures = (images, label, item, option) => {
			const box = el('div', 'qpics' + (images.length === 1 ? ' one' : ''));
			images.forEach((image, index) => box.appendChild(picture(image, option ? label + (images.length > 1 ? ' (' + (index + 1) + ')' : '') : image.name || label, item, option)));
			return box;
		};

		if (entry.context) {
			node.appendChild(foldable('fold card-fold', '앞말 보기', details => details.appendChild(el('div', 'card-context')).appendChild(markdown(plainLinks(entry.context)))));
		}
		if (entry.images && entry.images.length) {
			node.appendChild(pictures(entry.images, '질문 앞의 그림'));
		}

		carryAnswer(entry, items);
		const draft = answerDraft(entry.id, items);
		/** 고른 뒤 한 번에 보내는 카드인지. */
		const deferred = () => several || !!items[0].multiple || draft.many;
		const sections = [];
		items.forEach((item, index) => {
			const part = el('section', 'qitem');
			const head = el('div', 'qhead');
			if (several) {
				head.appendChild(el('span', 'qnumber', String(index + 1)));
			}
			head.appendChild(el('div', 'card-title', item.title));
			if (item.multiple && !answered) {
				head.appendChild(el('span', 'chip', '여러 개'));
			}
			part.appendChild(head);
			if (item.detail && owner && (permission || item.detail.length > 300)) {
				part.appendChild(foldable('fold card-fold', permission ? '요청 내용 보기' : '자세히', details => details.appendChild(el('pre', 'card-detail', item.detail))));
			} else if (item.detail) {
				part.appendChild(el('pre', 'card-detail', item.detail));
			}
			if (item.images && item.images.length) {
				part.appendChild(pictures(item.images, item.title, item));
			}
			node.appendChild(part);
			sections.push({ item, part, head, choices: [] });
		});

		if (answered && several && !(entry.picks && entry.picks.length)) {
			// 대화에 쓴 글 하나로 닫힌 카드: 질문마다 나누지 않고 그 글을 그대로 보인다.
			node.appendChild(el('div', 'card-answer', '답: ' + entry.answer));
			return node;
		}
		if (answered) {
			const picks = answeredPicks(entry, items);
			for (const { item, part } of sections) {
				const pick = picks.find(each => each.id === item.id);
				part.appendChild(el('div', 'card-answer', pick ? '답: ' + pickText(item, pick) : '답하지 않음'));
				const chosen = pick ? item.options.filter(option => pick.values.includes(option.value) && optionImages(option).length) : [];
				if (chosen.length) {
					const box = el('div', 'qpics small');
					chosen.forEach(option => optionImages(option).forEach(image => box.appendChild(picture(image, optionName(option), item, option))));
					part.appendChild(box);
				}
			}
			return node;
		}

		node.appendChild(el('div', 'card-kind card-wait'));
		drawWaitNote(node);

		const send = async payload => {
			node.classList.add('sending');
			node.querySelectorAll('button, input').forEach(control => { control.disabled = true; });
			try {
				await api('/api/answer', { sessionId, questionId: entry.id, ...payload }, uploadTimeout((payload.picks || []).flatMap(pick => pick.attachments || [])));
			} catch (error) {
				const lost = error instanceof NetworkError;
				toast(lost ? 'PC가 답을 받았는지 확인하지 못했습니다. 질문이 남아 있으면 다시 눌러 주세요.' : error.message || '답을 보내지 못했습니다.');
				if (lost) { // 이미 받은 답을 다시 보내지 않게, 새 소식을 받아 본 뒤에 다시 누르게 한다
					await (owner ? loadSnapshot() : loadHistory()).catch(() => undefined);
				}
				node.classList.remove('sending');
				node.querySelectorAll('button, input').forEach(control => { control.disabled = false; });
				refresh();
				return;
			}
			keepAnswer(entry.id);
			dropAnswerFiles(entry);
			forgetQuestion(entry.id);
			if (owner) {
				owner.answered();
			} else {
				loadHistory().catch(() => undefined); // 답은 이미 갔다. 이어지면 다시 받는다
			}
		};
		const filled = item => draft.picks[item.id].values.length > 0 || !!draft.picks[item.id].text.trim() || filesOf(entry.id, item.id).length > 0;
		/** 질문 하나의 답. 붙인 첨부는 PC 가 저장해 그 경로를 답에 적는다. */
		const pickFor = (item, values) => {
			const files = filesOf(entry.id, item.id);
			return { id: item.id, values, text: draft.picks[item.id].text.trim() || undefined, ...(files.length ? { attachments: attachmentPayload(files) } : {}) };
		};
		const sendAll = () => {
			if (!items.every(filled)) {
				return;
			}
			const files = items.flatMap(item => filesOf(entry.id, item.id));
			if (files.reduce((sum, file) => sum + (file.size || 0), 0) > ATTACH_BYTES) {
				toast('첨부는 모두 합쳐 9MB 까지 보낼 수 있습니다.');
				return;
			}
			const picks = items.map(item => pickFor(item, draft.picks[item.id].values));
			// 옛 PC 는 여러 개를 고른 답을 몰라 글로 보낸다.
			send(entry.items || files.length ? { picks } : { answer: pickText(items[0], picks[0]) });
		};
		/** 선택지를 누름: 바로 보내거나, 고르고 푼다. */
		const choose = (item, option) => {
			const pick = draft.picks[item.id];
			if (!deferred()) {
				const files = filesOf(entry.id, item.id).length > 0;
				send(files || (entry.items && pick.text.trim()) ? { picks: [pickFor(item, [option.value])] } : { answer: option.value });
				return;
			}
			const on = pick.values.includes(option.value);
			pick.values = item.multiple || draft.many
				? item.options.map(each => each.value).filter(value => value === option.value ? !on : pick.values.includes(value))
				: on ? [] : [option.value];
			keepAnswer(entry.id, draft);
			refresh();
		};
		node.picking = { choose, holds: (item, option) => deferred() && draft.picks[item.id].values.includes(option.value) };

		for (const section of sections) {
			const { item, part, head, choices } = section;
			// 에이전트가 여러 개를 골라도 된다는 표시를 빠뜨렸을 때 사용자가 켠다.
			if (!several && !item.multiple && !permission && item.options.length > 1 && (entry.items || entry.allowFreeText)) {
				section.many = iconButton('checks', '', () => {
					draft.many = !draft.many;
					draft.picks[item.id].values = [];
					keepAnswer(entry.id, draft);
					refresh();
				}, 'chip-icon qmany');
				head.appendChild(section.many);
			}
			// 그림이 하나라도 있으면 칸으로 늘어놓는다. 그림 없는 선택지도 같은 칸에 넣어 빠지는 것이 없게 한다.
			const pictured = item.options.some(option => optionImages(option).length);
			const box = el('div', pictured ? 'gallery' : 'options');
			for (const option of item.options) {
				const images = optionImages(option);
				const label = optionName(option);
				let press;
				if (pictured) {
					const tile = el('div', 'gallery-item' + (images.length > 1 ? ' wide-item' : ''));
					if (images.length) {
						tile.appendChild(pictures(images, label, item, option));
					}
					const foot = el('div', 'gallery-foot');
					foot.appendChild(el('span', 'gallery-label', label));
					if (option.description) {
						foot.appendChild(el('span', 'option-desc', option.description));
					}
					if (option.preview) {
						foot.appendChild(el('pre', 'option-preview', option.preview));
					}
					press = button('primary pick', '고르기', () => choose(item, option));
					foot.appendChild(press);
					tile.appendChild(foot);
					box.appendChild(tile);
					choices.push({ option, node: tile, press, label, tile: true });
				} else {
					press = button('option' + (permission && (option.value === 'allow' || option.value === 'deny') ? ' ' + option.value : ''), '', () => choose(item, option));
					if (!permission) {
						const mark = el('span', 'option-mark');
						mark.appendChild(svgIcon('step'));
						press.appendChild(mark);
					}
					const text = el('span', 'option-text', permission ? option.label : label);
					if (option.description) {
						text.appendChild(el('span', 'option-desc', option.description));
					}
					press.appendChild(text);
					box.appendChild(press);
					if (option.preview) {
						box.appendChild(el('pre', 'option-preview', option.preview));
					}
					choices.push({ option, node: press, press, label });
				}
			}
			if (item.options.length) {
				part.appendChild(box);
			}
			if (entry.allowFreeText) {
				const form = el('form', 'free');
				const input = el('input');
				input.type = 'text';
				input.placeholder = '직접 답하기';
				input.setAttribute('aria-label', (several ? item.title + ' · ' : '') + '직접 답하기');
				input.value = draft.picks[item.id].text;
				input.addEventListener('input', () => {
					draft.picks[item.id].text = input.value;
					keepAnswer(entry.id, draft);
					refresh();
				});
				const previews = el('div', 'previews');
				const files = filesOf(entry.id, item.id);
				const showPreviews = () => {
					drawAttachmentPreviews(previews, files, showPreviews);
					refresh();
				};
				// 옛 PC 는 답에 붙인 첨부를 말없이 버린다. 화면 패치가 PC 보다 먼저 오면 이 화면이 옛 PC 에 붙을 수 있다.
				if (entry.attachable) {
					const { picker, attach } = attachPicker(() => files, showPreviews, input);
					drawAttachmentPreviews(previews, files, showPreviews);
					form.append(picker, attach);
				}
				form.append(input);
				section.submit = el('button', 'primary', '보내기');
				section.submit.type = 'submit';
				form.appendChild(section.submit);
				form.addEventListener('submit', event => {
					event.preventDefault();
					if (several) {
						input.blur();
					} else if (deferred()) {
						sendAll();
					} else if (files.length) {
						send({ picks: [pickFor(item, [])] });
					} else if (input.value.trim()) {
						send({ answer: input.value });
					}
				});
				part.append(form, previews);
			}
		}
		const foot = el('div', 'qsend');
		const count = el('span', 'qcount');
		count.setAttribute('aria-live', 'polite');
		const sendButton = button('primary', '답 보내기', sendAll);
		foot.append(count, sendButton);
		node.appendChild(foot);

		/** 고른 표시와 보내기 단추를 지금 답에 맞춘다. 카드를 다시 만들지 않아 그림과 쓰던 칸이 그대로 있다. */
		const refresh = () => {
			const later = deferred();
			node.classList.toggle('deferred', later);
			for (const { item, part, choices, many, submit } of sections) {
				part.classList.toggle('done', later && filled(item));
				part.classList.toggle('multiple', !!item.multiple || draft.many);
				for (const choice of choices) {
					const on = later && draft.picks[item.id].values.includes(choice.option.value);
					choice.node.classList.toggle('on', on);
					if (later) {
						choice.press.setAttribute('aria-pressed', String(on));
					} else {
						choice.press.removeAttribute('aria-pressed');
					}
					if (choice.tile) {
						choice.press.textContent = on ? '✓ 고름' : '고르기';
						choice.press.setAttribute('aria-label', choice.label + (on ? ' 고르기 풀기' : ' 고르기'));
					}
				}
				if (many) {
					many.classList.toggle('on', draft.many);
					many.setAttribute('aria-pressed', String(draft.many));
					tip(many, draft.many ? '하나만 고르기 · 누르는 즉시 보냅니다' : '여러 개 고르기 · 고른 뒤 한 번에 보냅니다');
				}
				if (submit) {
					submit.hidden = later;
				}
			}
			foot.hidden = !later;
			const done = items.filter(filled).length;
			const chosen = draft.picks[items[0].id].values.length;
			count.textContent = several ? items.length + '개 중 ' + done + '개 답함' : chosen ? chosen + '개 고름' : done ? '직접 쓴 답' : '골라 주세요';
			sendButton.disabled = done < items.length;
		};
		refresh();
		return node;
	}

	/**
	 * 누른 그림(node)과 같은 묶음(scope 안의 selector, 화면 순서)을 함께 열어 옆으로 밀어 넘기게 한다.
	 * 각 노드는 ensembleMedia({ kind, src, label, ... })를 들고 있다.
	 */
	function openMediaGroup(node, selector, scope, opts) {
		const nodes = [...scope.querySelectorAll(selector)].filter(each => each.ensembleMedia);
		const at = nodes.indexOf(node);
		const items = at < 0 ? [node.ensembleMedia] : nodes.map(each => each.ensembleMedia);
		mediaViewer(items, Math.max(0, at), opts);
	}

	// 원래 세션이 사라져도 새 세션에서 화면 피드백을 이어갈 수 있다.
	function feedbackPanel(item, target, leave, close) {
		let route = item.report && reportDestination(item.report);
		let sessionId = route ? route.id : item.sessionId;
		let session = sessionOf(sessionId);
		const video = item.kind === 'video';
		const width = video ? target.videoWidth : target.naturalWidth ?? target.width;
		const height = video ? target.videoHeight : target.naturalHeight ?? target.height;
		if (!width || !height || (video && (target.readyState < 2 || target.seeking))) {
			throw new Error('화면 준비 중');
		}
		const source = (item.label || (video ? '영상' : '이미지')) + (video ? ' · ' + target.currentTime.toFixed(3) + '초' : '');
		const panel = el('div', 'viewer-body feedback-panel');
		panel.tabIndex = -1;
		const head = el('div', 'viewer-head');
		const cancel = button('viewer-close', '취소', leave);
		const recipient = el('select', 'notify-select');
		recipient.style.minWidth = '0';
		recipient.setAttribute('aria-label', '피드백 대상');
		const aim = () => {
			recipient.replaceChildren(...(session ? [new Option('받는 세션 · ' + session.name, 'current')] : []), new Option('새 세션으로 피드백', 'new'));
			if (route) {
				recipient.value = route.fresh ? 'new' : 'current';
				recipient.disabled = true;
			}
		};
		aim();
		head.append(item.draw ? el('div', 'viewer-caption', '그리기 · ' + source) : recipient, cancel);
		const area = el('div', 'feedback-area');
		const base = el('canvas');
		const canvas = el('canvas');
		const scale = Math.min(1, 2048 / Math.max(width, height));
		base.width = canvas.width = Math.max(1, Math.round(width * scale));
		base.height = canvas.height = Math.max(1, Math.round(height * scale));
		base.getContext('2d').drawImage(target, 0, 0, base.width, base.height);
		const ctx = canvas.getContext('2d');
		ctx.drawImage(base, 0, 0);
		ctx.lineCap = ctx.lineJoin = 'round';
		area.appendChild(canvas);

		const tools = el('div', 'feedback-tools');
		let color;
		for (const [name, value] of [['빨강', '#ff3030'], ['노랑', '#ffdd00'], ['파랑', '#2480ff'], ['초록', '#00ce65']]) {
			const swatch = button('feedback-color', '', () => {
				color = value;
				for (const node of tools.querySelectorAll('.feedback-color')) {
					node.setAttribute('aria-pressed', String(node === swatch));
				}
			});
			swatch.style.background = value;
			swatch.setAttribute('aria-label', name);
			tools.appendChild(swatch);
			if (!color) {
				swatch.click();
			}
		}
		const size = el('select');
		size.setAttribute('aria-label', '펜 굵기');
		for (const [name, value] of [['얇게', 2], ['보통', 4], ['굵게', 8]]) {
			size.add(new Option(name, String(value), false, value === 4));
		}
		const strokes = [];
		let active = null;
		const draw = (stroke, a, b) => {
			ctx.strokeStyle = stroke.color;
			ctx.lineWidth = stroke.width;
			ctx.beginPath();
			if (a === b) {
				ctx.fillStyle = stroke.color;
				ctx.arc(a.x, a.y, stroke.width / 2, 0, Math.PI * 2);
				ctx.fill();
			} else {
				ctx.moveTo(a.x, a.y);
				ctx.lineTo(b.x, b.y);
				ctx.stroke();
			}
		};
		const redraw = () => {
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(base, 0, 0);
			for (const stroke of strokes) {
				stroke.points.forEach((point, i, points) => draw(stroke, points[i - 1] || point, point));
			}
			undo.disabled = !strokes.length;
		};
		/** 획이 바뀔 때마다 부른다. 첨부에 그릴 때는 그리던 것을 적어 둔다 (아래 item.draw). */
		let keep = () => { };
		const undo = button('viewer-close', '되돌리기', () => {
			if (active) return;
			strokes.pop();
			redraw();
			keep();
		});
		undo.disabled = true;
		tools.append(size, undo);
		const mark = event => {
			if (!active || active.id !== event.pointerId) {
				return;
			}
			const rect = canvas.getBoundingClientRect();
			const point = {
				x: (event.clientX - rect.left) * canvas.width / rect.width,
				y: (event.clientY - rect.top) * canvas.height / rect.height,
			};
			draw(active, active.points[active.points.length - 1] || point, point);
			active.points.push(point);
		};
		// 화면만 변환하고 전송 캔버스와 펜 좌표는 전체 프레임 기준으로 유지한다.
		const fingers = new Map();
		let pinch = null;
		let zoom = 1, tx = 0, ty = 0;
		const transform = () => {
			const x = Math.max(0, (canvas.offsetWidth * zoom - area.clientWidth) / 2);
			const y = Math.max(0, (canvas.offsetHeight * zoom - area.clientHeight) / 2);
			tx = Math.max(-x, Math.min(x, tx));
			ty = Math.max(-y, Math.min(y, ty));
			canvas.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + zoom + ')';
		};
		const reset = button('viewer-close', '원래 크기', () => {
			if (fingers.size) return;
			zoom = 1;
			transform();
		});
		tools.appendChild(reset);
		// 획을 긋던 손을 그대로 떼면 브라우저가 관성 스크롤로 보고 바로 뒤의 단추 누름을 삼킨다. 손짓 처리를 끈다.
		area.addEventListener('touchstart', event => event.preventDefault(), { passive: false });
		area.addEventListener('pointerdown', event => {
			if (event.button !== 0 || fingers.size >= 2) return;
			area.setPointerCapture(event.pointerId);
			fingers.set(event.pointerId, event);
			if (fingers.size === 2) {
				// 첫 손가락이 그린 임시 획만 취소한다.
				if (active) {
					active = null;
					strokes.pop();
					redraw();
				}
				const [a, b] = fingers.values();
				pinch = {
					distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
					x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, zoom, tx, ty,
				};
			} else if (event.target === canvas) {
				active = { id: event.pointerId, color, width: Number(size.value) * canvas.width / canvas.getBoundingClientRect().width, points: [] };
				strokes.push(active);
				undo.disabled = false;
				mark(event);
			}
		});
		area.addEventListener('pointermove', event => {
			if (!fingers.has(event.pointerId)) return;
			fingers.set(event.pointerId, event);
			if (!pinch) return mark(event);
			const [a, b] = fingers.values();
			const rect = area.getBoundingClientRect();
			const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
			zoom = Math.max(1, Math.min(MAX_ZOOM, pinch.zoom * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.distance));
			tx = (a.clientX + b.clientX) / 2 - cx - (pinch.x - cx - pinch.tx) * zoom / pinch.zoom;
			ty = (a.clientY + b.clientY) / 2 - cy - (pinch.y - cy - pinch.ty) * zoom / pinch.zoom;
			transform();
		});
		const release = event => {
			if (!fingers.delete(event.pointerId)) return;
			pinch = null;
			if (active && active.id === event.pointerId) {
				active = null;
				keep();
			}
		};
		for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
			area.addEventListener(type, release);
		}
		new ResizeObserver(transform).observe(area);
		const row = el('div', 'feedback-input');
		const status = el('div', 'feedback-status', item.draw ? '' : source);
		status.setAttribute('role', 'status');
		if (item.draw) {
			const time = video ? target.currentTime : item.gifFrame;
			keep = () => item.draw.keep([...strokes], time); // 적용하지 않고 닫아도 다시 열면 이어서 그린다
			strokes.push(...item.draw.strokes(time));
			redraw();
			const applyButton = button('primary wide', time !== undefined ? '이 장면을 채팅에 붙이기' : '채팅에 적용', () => {
				if (fingers.size) return;
				let moved;
				try {
					moved = item.draw.apply(canvas, base, [...strokes], time);
				} catch (error) {
					status.textContent = error.message || '적용하지 못했습니다.';
					return;
				}
				if (time !== undefined) {
					leave();
					if (!moved) toast('그린 장면을 첨부했습니다.');
				} else {
					close();
				}
			});
			row.append(applyButton);
			panel.append(head, area, tools, status, row);
			return panel;
		}
		const input = el('textarea');
		input.placeholder = '수정 지시 입력';
		input.rows = 2;
		const send = button('primary', '전송', async () => {
			const instruction = input.value.trim();
			if (!instruction) {
				input.focus();
				return;
			}
			const fresh = recipient.value === 'new';
			if (!fresh && !route && !sessionOf(sessionId)) {
				status.textContent = '받는 세션을 찾을 수 없습니다.';
				return;
			}
			if (send.disabled || fingers.size) {
				return;
			}
			const busy = value => {
				panel.setAttribute('aria-busy', String(value));
				recipient.disabled = !!route || value;
				send.disabled = cancel.disabled = input.disabled = tools.inert = area.inert = value;
			};
			busy(true);
			status.textContent = '전송 중…';
			try {
				const checked = route && await checkReportDestination(item.report, route);
				const shots = [canvasAttachment(canvas, 'feedback-' + Date.now())];
				const text = '[화면 피드백] ' + source + '\n' + instruction;
				if (fresh) {
					const opened = await openFeedbackDraft({
						reportFile: reportFileRef(item.report, item.fileIndex),
						reportFeedback: !!route,
						name: ('피드백 · ' + source).slice(0, 80),
						message: [route && reportContext(item.report), text].filter(Boolean).join('\n\n'),
						cwd: item.report?.feedbackCwd || session?.cwd || '',
					}, shots, panel.parentElement);
					if (opened) close(true);
					else { busy(false); status.textContent = source; }
					return;
				}
				const issueKey = session.issueKey;
				if (sessionOf(sessionId)?.issueKey !== issueKey) throw new Error('담당 일감이 변경되었습니다.');
				const review = checked ? checked.status === 'review' : !route && issueKey && (await api('/api/tasks')).tasks.some(task => task.issueKey === issueKey && task.status === 'review');
				const message = withPicks(sessionId, text);
				const attachments = attachmentPayload(withPickFiles(sessionId, text, shots));
				if (checked || review) {
					await api(review ? '/api/review-feedback' : '/api/board/feedback', { issueKey, previous: checked?.status || 'review', sessionId, message, attachments, reportFile: reportFileRef(item.report, item.fileIndex) }, uploadTimeout(attachments));
				} else {
					await api('/api/send', { sessionId, text: message, attachments }, uploadTimeout(attachments));
				}
				closeQuestions(sessionId, text);
			} catch (error) {
				status.textContent = error.message || '전송 실패. 다시 시도하세요.';
				if (error.moved) {
					// 그리는 사이 담당이나 일감이 바뀌었다. 그린 것은 두고 받는 곳만 바꿔 보인다.
					await loadSnapshot().catch(() => undefined);
					route = reportDestination(item.report);
					sessionId = route.id;
					session = sessionOf(sessionId);
					aim();
					recipient.onchange();
				}
				busy(false);
				return;
			}
			close();
			toast(session.name + '에 피드백을 보냈습니다.');
			if (state.sessionId === sessionId) {
				loadHistory().catch(() => {});
			}
		});
		recipient.onchange = () => { send.textContent = recipient.value === 'new' ? '다음' : '전송'; };
		recipient.onchange();
		row.append(input, send);
		panel.append(head, area, tools, status, row);
		return panel;
	}

	/** 그린 캔버스를 첨부로 만든다. PNG 로 담고 pngLimit(바이트)을 넘으면 JPEG 로 줄인다. */
	function canvasAttachment(canvas, name, limit = ATTACH_BYTES, pngLimit = limit) {
		let url = canvas.toDataURL('image/png');
		if (url.length > pngLimit * 4 / 3) {
			// JPEG 는 투명한 곳을 검게 채우므로 흰 바탕에 옮긴다.
			const paper = el('canvas');
			paper.width = canvas.width;
			paper.height = canvas.height;
			const context = paper.getContext('2d');
			context.fillStyle = '#fff';
			context.fillRect(0, 0, paper.width, paper.height);
			context.drawImage(canvas, 0, 0);
			url = paper.toDataURL('image/jpeg', 0.9);
		}
		const [header, data] = url.split(',');
		if (!data || data.length > limit * 4 / 3) {
			throw new Error('화면을 첨부할 수 없습니다.');
		}
		const jpeg = header.includes('image/jpeg');
		return { name: name + (jpeg ? '.jpg' : '.png'), mimeType: jpeg ? 'image/jpeg' : 'image/png', data, size: Math.ceil(data.length * 3 / 4), preview: url };
	}

	/** 그림의 원본 바이트. 화면 정책(connect-src 'self')은 첨부(data:)와 받아 둔 파일(blob:)을 fetch 로 읽지 못하게 하므로 가진 것에서 꺼낸다. */
	async function mediaBytes(src, signal) {
		if (/^data:/i.test(src)) {
			const text = atob(src.slice(src.indexOf(',') + 1));
			const bytes = new Uint8Array(text.length);
			for (let i = 0; i < text.length; i++) {
				bytes[i] = text.charCodeAt(i);
			}
			return bytes;
		}
		if (/^blob:/i.test(src)) {
			return [...saved.files.values()].find(entry => entry.url === src).blob.arrayBuffer();
		}
		const response = await fetch(src, { signal });
		if (!response.ok) {
			throw new Error('그림을 받지 못했습니다.');
		}
		return response.arrayBuffer();
	}

	/** 크게 볼 때 두 번 톡 치면 이 배율로 키운다. */
	const DOUBLE_TAP_ZOOM = 2.5;
	const MAX_ZOOM = 8;

	/** 영상 시간: 1:05, 1:02:03 */
	function mediaClock(seconds) {
		const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor(total / 60) % 60;
		const rest = String(total % 60).padStart(2, '0');
		return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + rest : minutes + ':' + rest;
	}

	/**
	 * 그림·영상을 화면 가득 보는 창. 휴대폰의 뒤로 가기로도 닫힌다.
	 * - 그림·영상 모두: 두 손가락으로 벌려 키우고, 두 번 톡 쳐 키우거나 되돌리고, 키운 채로 끌어 옮긴다.
	 * - 영상: 한 번 톡 치면 틀고 멈춘다. 아래 막대로 원하는 곳으로 옮긴다.
	 * - 그림이 여럿이면 옆으로 밀어 넘긴다.
	 * - "가로로 돌려 보기" 는 창 전체를 돌린다. 화면 회전을 잠가 둔 휴대폰에서도 가로로 크게 본다.
	 * items: [{ kind: 'image'|'video', src, label, value?, draw? }]
	 *   draw: { strokes(time), keep(strokes, time), apply(canvas, base, strokes, time), time } 가 있으면 입력창 첨부다. 피드백 대신 그린 것을 첨부에 적용한다.
	 *   그림은 열자마자 그리고, 영상은 그리던 장면(time)이 있으면 그 장면으로 옮겨 이어 그린다.
	 * opts: { caption(item, index), pick: { label(item, index), run(index) }, time, onClose(time), outside(item) }
	 */
	function mediaViewer(items, start, opts) {
		opts = opts || {};
		const overlay = el('div', 'viewer');
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		const body = el('div', 'viewer-body');
		overlay.appendChild(body);
		const head = el('div', 'viewer-head');
		const caption = el('div', 'viewer-caption');
		caption.setAttribute('aria-live', 'polite');
		head.appendChild(caption);
		const stage = el('div', 'viewer-stage zoomable');
		// 여러 장이면 비스듬히 밀어도 브라우저가 손가락을 가져가지 않게 한다 (옆으로 밀어 넘기기).
		if (items.length > 1) {
			stage.style.touchAction = 'none';
		}
		const frame = el('div', 'viewer-frame');
		stage.appendChild(frame);
		let index = start;
		let closed = false;
		let turned = false;
		/** 지금 보이는 그림 또는 영상. 키우고 옮기는 대상이다. */
		let target = null;
		let video = null;
		let gif = null;
		// 키운 상태: 틀 가운데 기준으로 옮긴 거리(tx, ty)와 배율(scale)
		let scale = 1;
		let tx = 0;
		let ty = 0;

		/** 화면에서 뗀 영상도 끝까지 받는다. 그만 받게 주소를 뗀다. */
		const dropMedia = () => {
			clearTimeout(tapTimer);
			gif?.dispose();
			gif = null;
			feedback.disabled = false;
			if (video) {
				video.pause();
				video.removeAttribute('src');
				video.load();
			}
		};
		const close = fromHistory => {
			if (closed) {
				return;
			}
			closed = true;
			const time = video ? video.currentTime : 0;
			dropMedia();
			overlay.remove();
			document.removeEventListener('keydown', onKey);
			window.removeEventListener('hashchange', onLeave);
			window.removeEventListener('popstate', onLeave);
			window.removeEventListener('resize', fitTurn);
			if (document.fullscreenElement && document.exitFullscreen) {
				document.exitFullscreen().catch(() => { /* 이미 나왔다 */ });
			}
			// 열 때 넣은 뒤로 가기 자리를 걷어 낸다.
			if (fromHistory !== true && history.state && history.state.ensembleViewer) {
				history.back();
			}
			if (opts.onClose) {
				opts.onClose(time);
			}
		};
		const onLeave = () => close(true);

		const apply = () => {
			if (target) {
				target.style.transform = scale > 1.001 || tx || ty ? 'translate(' + tx + 'px, ' + ty + 'px) scale(' + scale + ')' : '';
			}
			overlay.classList.toggle('zoomed', scale > 1.01);
		};
		const resetZoom = () => {
			scale = 1;
			tx = 0;
			ty = 0;
			apply();
		};
		const fitTurn = () => {
			body.style.setProperty('--turn-w', 'calc(' + window.innerHeight + 'px - var(--status-height, 0px))');
			body.style.setProperty('--turn-h', window.innerWidth + 'px');
		};
		/** 화면 좌표를 틀 가운데 기준 좌표로 바꾼다. 창을 돌려 볼 때는 거꾸로 돌린다. */
		const local = (x, y) => {
			const rect = stage.getBoundingClientRect();
			const dx = x - (rect.left + rect.width / 2);
			const dy = y - (rect.top + rect.height / 2);
			return turned ? { x: dy, y: -dx } : { x: dx, y: dy };
		};
		/** 그림·영상이 화면 밖으로 다 나가지 않게 옮긴 거리를 줄인다. */
		const clampPan = () => {
			if (!target) {
				return;
			}
			const width = stage.clientWidth;
			const height = stage.clientHeight;
			// 틀에 맞춰 늘거나 줄어 보인다. 실제로 차지한 크기로 잰다.
			const naturalWidth = target.naturalWidth || target.videoWidth || target.width;
			const naturalHeight = target.naturalHeight || target.videoHeight || target.height;
			const ratio = naturalWidth && naturalHeight ? naturalWidth / naturalHeight : width / height;
			const shownWidth = Math.min(width, height * ratio);
			const shownHeight = shownWidth / ratio;
			const maxX = Math.max(0, (shownWidth * scale - width) / 2);
			const maxY = Math.max(0, (shownHeight * scale - height) / 2);
			tx = Math.min(maxX, Math.max(-maxX, tx));
			ty = Math.min(maxY, Math.max(-maxY, ty));
		};
		/** point(틀 좌표)를 붙잡은 채 배율을 next 로 바꾼다. */
		const zoomAt = (point, next) => {
			next = Math.min(MAX_ZOOM, Math.max(1, next));
			tx = point.x - (next / scale) * (point.x - tx);
			ty = point.y - (next / scale) * (point.y - ty);
			scale = next;
			if (scale <= 1.001) {
				scale = 1;
				tx = 0;
				ty = 0;
			}
			clampPan();
			apply();
		};

		const turnButton = iconButton('rotate', '가로로 돌려 보기', () => {
			turned = !turned;
			fitTurn();
			body.classList.toggle('turned', turned);
			tip(turnButton, turned ? '바로 세워 보기' : '가로로 돌려 보기');
			resetZoom();
		}, 'viewer-tool');
		let editor = null;
		const feedback = ofModule('media-feedback', button('viewer-close', '피드백', () => {
			clearTimeout(tapTimer);
			if (video) {
				video.pause();
			}
			const leave = () => {
				// 첨부 그림은 열자마자 그리므로, 그리기를 그만두면 창도 닫는다.
				if (items[index].draw && !video && !gif) {
					close();
					return;
				}
				editor.remove();
				editor = null;
				body.inert = false;
				feedback.focus();
			};
			try {
				gif?.pause();
				const item = items[index];
				editor = feedbackPanel(gif ? { ...item, gifFrame: gif.frame(), label: (item.label || 'GIF') + ' · ' + gif.position() } : item, target, leave, close);
				overlay.appendChild(editor);
				body.inert = true;
				editor.focus();
			} catch (error) {
				caption.textContent = '화면을 불러온 뒤 다시 시도하세요.';
			}
		}));
		head.appendChild(feedback);
		head.appendChild(turnButton);
		if (opts.outside) {
			head.appendChild(iconButton('external', '다른 앱으로 열기', () => opts.outside(items[index], index), 'viewer-tool'));
		}
		head.appendChild(iconButton('close', '닫기', () => close(), 'viewer-close'));
		body.appendChild(head);

		const previous = button('viewer-nav previous', '‹', () => show(index - 1));
		previous.setAttribute('aria-label', '이전');
		const next = button('viewer-nav next', '›', () => show(index + 1));
		next.setAttribute('aria-label', '다음');
		stage.appendChild(previous);
		stage.appendChild(next);
		body.appendChild(stage);

		// 영상 막대: 틀기·멈추기, 지금 시간, 옮기기, 전체 시간
		const controls = el('div', 'viewer-controls');
		controls.hidden = true;
		const togglePlay = () => {
			if (gif) {
				gif.toggle();
				return;
			}
			if (!video) {
				return;
			}
			if (video.paused || video.ended) {
				video.play().catch(() => { /* 형식을 틀 수 없으면 error 로 알린다 */ });
			} else {
				video.pause();
			}
		};
		const playButton = iconButton('play', '틀기', togglePlay, 'viewer-tool viewer-play');
		const current = el('span', 'viewer-time', '0:00');
		const seek = el('input', 'viewer-seek');
		seek.type = 'range';
		seek.min = '0';
		seek.max = '0';
		seek.step = '0.1';
		seek.value = '0';
		seek.setAttribute('aria-label', '재생 위치');
		const length = el('span', 'viewer-time', '0:00');
		let seeking = false;
		seek.addEventListener('pointerdown', () => { seeking = true; });
		seek.addEventListener('pointerup', () => { seeking = false; });
		seek.addEventListener('input', () => {
			if (video) {
				video.currentTime = Number(seek.value);
				current.textContent = mediaClock(Number(seek.value));
			}
		});
		seek.addEventListener('change', () => { seeking = false; });
		controls.appendChild(playButton);
		controls.appendChild(current);
		controls.appendChild(seek);
		controls.appendChild(length);
		body.appendChild(controls);
		const drawPlayState = () => {
			const paused = !video || video.paused || video.ended;
			playButton.textContent = '';
			playButton.appendChild(svgIcon(paused ? 'play' : 'pause'));
			tip(playButton, paused ? '틀기' : '멈추기');
			overlay.classList.toggle('playing', !paused);
		};

		const foot = el('div', 'viewer-foot');
		const dots = el('div', 'viewer-dots');
		const dotNodes = items.length > 1 ? items.map((item, i) => {
			const dot = button('viewer-dot', '', () => show(i));
			dot.setAttribute('aria-label', (item.value || i + 1) + '번 보기');
			dots.appendChild(dot);
			return dot;
		}) : [];
		if (dotNodes.length) {
			foot.appendChild(dots);
		}
		let pick = null;
		if (opts.pick) {
			pick = button('primary wide', '', () => {
				const chosen = index;
				close();
				opts.pick.run(chosen);
			});
			foot.appendChild(pick);
		}
		if (foot.childNodes.length) {
			body.appendChild(foot);
		}

		// 한 번에 한 장만 풀고, 탐색 중 밀린 요청은 마지막 위치만 그린다.
		const openGif = (item, image) => {
			const abort = new AbortController();
			const bar = el('div', 'viewer-controls gif-controls');
			const canvas = el('canvas', 'viewer-image');
			canvas.setAttribute('aria-label', image.alt || 'GIF');
			const context = canvas.getContext('2d');
			let decoder, timer, count, duration, data;
			let decoded = -1;
			let kept = 0;
			let shown = -1;
			let wanted = 0;
			let busy = false;
			let playing = true;
			const position = () => (shown + 1) + ' / ' + count + ' 프레임';
			const play = iconButton('pause', '일시정지', togglePlay, 'viewer-tool');
			const number = el('span', 'viewer-time');
			const slider = el('input', 'viewer-seek');
			slider.type = 'range';
			slider.min = '1';
			slider.setAttribute('aria-label', 'GIF 프레임');
			const back = button('viewer-tool', '‹', () => jump(wanted - 1));
			const forward = button('viewer-tool', '›', () => jump(wanted + 1));
			tip(back, '이전 프레임');
			tip(forward, '다음 프레임');
			bar.append(play, back, slider, forward, number);
			// 재생 중에는 막지 않는다. 한 바퀴마다 첫 장과 끝 장에서 단추가 깜박인다.
			const edges = () => {
				back.disabled = !playing && shown === 0;
				forward.disabled = !playing && shown === count - 1;
			};
			const pause = () => {
				clearTimeout(timer);
				playing = false;
				wanted = shown;
				slider.value = String(shown + 1);
				feedback.disabled = shown < 0;
				edges();
				play.replaceChildren(svgIcon('play'));
				tip(play, '재생');
			};
			const schedule = () => {
				clearTimeout(timer);
				if (playing) timer = setTimeout(() => {
					wanted = (shown + 1) % count;
					render();
				}, duration);
			};
			const jump = to => {
				pause();
				wanted = Math.max(0, Math.min(count - 1, to));
				slider.value = String(wanted + 1);
				feedback.disabled = wanted !== shown;
				return render();
			};
			slider.addEventListener('input', () => jump(Number(slider.value) - 1));
			slider.addEventListener('keydown', event => event.stopPropagation());
			const dispose = () => {
				abort.abort();
				clearTimeout(timer);
				decoder?.close();
				bar.remove();
			};
			const fallback = () => {
				if (abort.signal.aborted) return;
				dispose();
				gif = null;
				feedback.disabled = false;
				if (target === canvas) {
					canvas.replaceWith(image);
					target = image;
					apply();
				}
				if (item.draw && image.naturalWidth && moduleOn('media-feedback')) feedback.click();
			};
			const openDecoder = async () => {
				decoder = new ImageDecoder({ type: 'image/gif', data, preferAnimation: true });
				await decoder.tracks.ready;
			};
			// 디코더는 0번부터 차례대로 풀 때만 앞 장면을 버린다. 한 번이라도 뒤로 가거나 건너뛰면 그 뒤로 푼 장면을 모두 쌓아 둔다
			// (1920×1080 200장이면 1.7GB). 약 128MB 가 쌓였거나 처음으로 돌아왔으면 새로 연다.
			const decode = async index => {
				if (kept || (index !== decoded && index !== (decoded + 1) % count)) kept++;
				if (kept && (index === 0 || kept * canvas.width * canvas.height * 4 > 128 * 1024 * 1024)) {
					decoder.close();
					await openDecoder();
					kept = index ? 1 : 0;
				}
				decoded = index;
				return decoder.decode({ frameIndex: index });
			};
			const render = async () => {
				if (busy) return;
				busy = true;
				try {
					while (shown !== wanted && !abort.signal.aborted) {
						const index = wanted;
						const { image: bitmap } = await decode(index);
						try {
							if (abort.signal.aborted || index !== wanted) continue;
							if (shown < 0) {
								canvas.width = bitmap.displayWidth;
								canvas.height = bitmap.displayHeight;
								image.replaceWith(canvas);
								target = canvas;
								apply();
								controls.after(bar);
							}
							context.clearRect(0, 0, canvas.width, canvas.height);
							context.drawImage(bitmap, 0, 0);
							duration = bitmap.duration > 10000 ? bitmap.duration / 1000 : 100; // <img> 처럼 10ms 이하는 100ms 로 튼다
							shown = index;
							number.textContent = position();
							slider.value = String(shown + 1);
							edges();
							feedback.disabled = false;
						} finally {
							bitmap.close();
						}
					}
					if (!abort.signal.aborted) schedule();
				} catch {
					fallback();
				} finally {
					busy = false;
				}
			};
			gif = { pause, position, dispose, frame: () => shown + 1, toggle() {
				if (shown < 0) return;
				if (playing) return pause();
				playing = true;
				edges();
				play.replaceChildren(svgIcon('pause'));
				tip(play, '일시정지');
				if (!busy) schedule();
			} };
			feedback.disabled = true;
			const load = async () => {
				data = await mediaBytes(item.src, abort.signal);
				if (abort.signal.aborted) return;
				await openDecoder();
				if (abort.signal.aborted) return;
				count = decoder.tracks.selectedTrack.frameCount;
				if (!(count > 1)) return fallback();
				slider.max = String(count);
				if (item.draw?.time >= 1 && item.draw.time <= count) {
					await jump(item.draw.time - 1);
					if (!abort.signal.aborted && !editor && moduleOn('media-feedback')) feedback.click();
				} else {
					render();
				}
			};
			load().catch(fallback);
		};

		const show = i => {
			index = (i + items.length) % items.length;
			const item = items[index];
			feedback.hidden = !item.sessionId && !item.report && !item.draw;
			feedback.textContent = item.draw ? '그리기' : '피드백';
			dropMedia();
			frame.textContent = '';
			target = null;
			video = null;
			resetZoom();
			controls.hidden = item.kind !== 'video';
			if (item.kind === 'video') {
				const player = el('video', 'viewer-video');
				player.preload = 'auto';
				player.setAttribute('playsinline', '');
				player.addEventListener('loadedmetadata', () => {
					if (opts.time && index === start) {
						player.currentTime = opts.time;
					}
					seek.max = String(player.duration || 0);
					length.textContent = mediaClock(player.duration);
				}, { once: true });
				player.addEventListener('timeupdate', () => {
					if (!seeking) {
						seek.value = String(player.currentTime);
					}
					current.textContent = mediaClock(player.currentTime);
				});
				player.addEventListener('play', drawPlayState);
				player.addEventListener('pause', drawPlayState);
				player.addEventListener('ended', drawPlayState);
				player.addEventListener('error', () => toast('영상을 틀지 못했습니다. 원본이 옮겨졌거나 이 휴대폰이 틀 수 없는 형식입니다.'));
				player.src = item.src;
				frame.appendChild(player);
				target = player;
				video = player;
				drawPlayState();
				if (item.draw && item.draw.time !== undefined) {
					player.addEventListener('loadeddata', () => {
						player.addEventListener('seeked', () => !closed && !editor && moduleOn('media-feedback') && feedback.click(), { once: true });
						player.currentTime = item.draw.time;
					}, { once: true });
				} else {
					player.play().catch(() => { /* 사용자가 직접 누른다 */ });
				}
			} else {
				const image = el('img', 'viewer-image');
				image.alt = item.label || '';
				image.draggable = false;
				image.decoding = 'async';
				if (item.draw) {
					image.addEventListener('load', () => {
						if (!closed && !editor && target === image && !gif && moduleOn('media-feedback')) {
							feedback.click();
						}
					}, { once: true });
					image.addEventListener('error', () => { caption.textContent = '그림을 열지 못했습니다.'; });
				}
				image.src = item.src;
				frame.appendChild(image);
				target = image;
				if (window.ImageDecoder && (/\.gif(?:$|[?#])/i.test(item.name || item.label || '') ||
					/^data:image\/gif[;,]|\.gif(?:$|[?#])/i.test(item.src) || item.attachment?.mimeType === 'image/gif')) {
					openGif(item, image);
				}
			}
			caption.textContent = opts.caption ? opts.caption(item, index) : (item.label || '') + (items.length > 1 ? '  ·  ' + (index + 1) + ' / ' + items.length : '');
			if (pick) {
				pick.textContent = opts.pick.label(item, index);
				pick.hidden = !pick.textContent;
			}
			dotNodes.forEach((dot, j) => dot.classList.toggle('on', j === index));
			previous.hidden = next.hidden = items.length < 2;
		};

		// 손가락 다루기: 한 손가락은 옮기기·넘기기·톡, 두 손가락은 벌려 키우기.
		const pointers = new Map();
		let gesture = null;
		let lastTap = null;
		let tapTimer = 0;
		stage.addEventListener('pointerdown', event => {
			if (!target || event.target.closest('button')) {
				return;
			}
			try {
				stage.setPointerCapture(event.pointerId);
			} catch (error) {
				// 잡지 못해도 움직임은 받는다.
			}
			pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
			if (pointers.size === 1) {
				gesture = { kind: 'pan', x: event.clientX, y: event.clientY, tx, ty, moved: false };
			} else if (pointers.size === 2) {
				const [a, b] = [...pointers.values()];
				gesture = { kind: 'pinch', distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, tx, ty, mid: local((a.x + b.x) / 2, (a.y + b.y) / 2) };
			}
		});
		stage.addEventListener('pointermove', event => {
			if (!gesture || !pointers.has(event.pointerId)) {
				return;
			}
			pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
			if (gesture.kind === 'pinch' && pointers.size >= 2) {
				const [a, b] = [...pointers.values()];
				const nextScale = Math.min(MAX_ZOOM, Math.max(1, gesture.scale * Math.hypot(a.x - b.x, a.y - b.y) / gesture.distance));
				const mid = local((a.x + b.x) / 2, (a.y + b.y) / 2);
				// 집은 곳이 두 손가락 가운데를 따라온다.
				tx = mid.x - (nextScale / gesture.scale) * (gesture.mid.x - gesture.tx);
				ty = mid.y - (nextScale / gesture.scale) * (gesture.mid.y - gesture.ty);
				scale = nextScale;
				clampPan();
				apply();
			} else if (gesture.kind === 'pan') {
				if (Math.abs(event.clientX - gesture.x) + Math.abs(event.clientY - gesture.y) > 8) {
					gesture.moved = true;
				}
				if (scale > 1.01) {
					const from = local(gesture.x, gesture.y);
					const to = local(event.clientX, event.clientY);
					tx = gesture.tx + to.x - from.x;
					ty = gesture.ty + to.y - from.y;
					clampPan();
					apply();
				} else if (items.length > 1 && target && gesture.moved) {
					// 넘길 수 있으면 그림이 손가락을 따라 옆으로 움직인다. 놓을 때 넘기거나 제자리로 돌아온다.
					const dx = local(event.clientX, event.clientY).x - local(gesture.x, gesture.y).x;
					target.style.transform = 'translateX(' + dx + 'px)';
				}
			}
		});
		const release = event => {
			if (!pointers.has(event.pointerId)) {
				return;
			}
			pointers.delete(event.pointerId);
			const ended = gesture;
			if (pointers.size === 1 && ended && ended.kind === 'pinch') {
				// 한 손가락이 남으면 그 손가락으로 이어서 옮긴다.
				const [rest] = [...pointers.values()];
				gesture = { kind: 'pan', x: rest.x, y: rest.y, tx, ty, moved: true };
				return;
			}
			if (pointers.size) {
				return;
			}
			gesture = null;
			if (!ended || ended.kind !== 'pan' || event.type === 'pointercancel') {
				apply();
				return;
			}
			if (!ended.moved) {
				apply();
				const now = Date.now();
				if (lastTap && now - lastTap.t < 320 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30) {
					// 두 번 톡: 키우거나 되돌린다.
					lastTap = null;
					clearTimeout(tapTimer);
					if (scale > 1.01) {
						resetZoom();
					} else {
						zoomAt(local(event.clientX, event.clientY), DOUBLE_TAP_ZOOM);
					}
				} else {
					lastTap = { t: now, x: event.clientX, y: event.clientY };
					// 한 번 톡: 영상은 틀고 멈춘다. 두 번 톡인지 잠깐 기다렸다가 한다.
					clearTimeout(tapTimer);
					if (video || gif) {
						tapTimer = setTimeout(() => {
							lastTap = null;
							togglePlay();
						}, 320);
					}
				}
				return;
			}
			if (scale <= 1.01 && items.length > 1) {
				const moved = local(event.clientX, event.clientY).x - local(ended.x, ended.y).x;
				if (Math.abs(moved) > 50) {
					show(index + (moved < 0 ? 1 : -1));
					return;
				}
			}
			apply();
		};
		stage.addEventListener('pointerup', release);
		stage.addEventListener('pointercancel', release);
		stage.addEventListener('wheel', event => {
			if (!target) {
				return;
			}
			event.preventDefault();
			zoomAt(local(event.clientX, event.clientY), scale * (event.deltaY < 0 ? 1.25 : 0.8));
		}, { passive: false });

		const onKey = event => {
			if (editor) {
				return;
			}
			if (event.key === 'Escape') {
				close();
			} else if (event.key === ' ' && video) {
				event.preventDefault();
				togglePlay();
			} else if (event.key === 'ArrowLeft' && items.length > 1) {
				show(index - 1);
			} else if (event.key === 'ArrowRight' && items.length > 1) {
				show(index + 1);
			}
		};
		document.addEventListener('keydown', onKey);
		window.addEventListener('hashchange', onLeave);
		window.addEventListener('resize', fitTurn);
		// 휴대폰의 뒤로 가기가 앞 화면으로 가지 않고 이 창을 닫게 자리를 하나 넣는다.
		history.pushState({ ensembleViewer: true }, '');
		window.addEventListener('popstate', onLeave);
		document.body.appendChild(overlay);
		show(index);
		// 휴대폰 브라우저에서는 주소창까지 가린다. 앱(WebView)은 전체 화면을 받지 못해 이 창만으로 채운다.
		if (!bridge && overlay.requestFullscreen && window.matchMedia && matchMedia('(pointer: coarse)').matches) {
			overlay.requestFullscreen().catch(() => { /* 막혀도 창은 화면을 채운다 */ });
		}
		if (pick) {
			pick.focus();
		} else {
			overlay.tabIndex = -1;
			overlay.focus();
		}
	}

	function chatAtEnd() {
		return !!chatBox && !talkApart() && chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 120;
	}

	function drawLatest() {
		chatLatest.classList.toggle('off', chatAtEnd() || !chatNodes.size);
	}

	/** 화면 위쪽에 걸린 글의 자리를 적어 두고, 부르면 그 글을 같은 자리로 되돌리는 함수를 준다. */
	function holdChatPlace() {
		const edge = chatBox.getBoundingClientRect().top;
		const item = Array.from(chatNodes).find(([, { node }]) => node.getBoundingClientRect().bottom > edge && node.getBoundingClientRect().top < edge + chatBox.clientHeight);
		const top = item && item[1].node.getBoundingClientRect().top;
		return () => {
			const kept = item && chatNodes.get(item[0]);
			const moved = kept ? kept.node.getBoundingClientRect().top - top : 0;
			if (moved) {
				chatBox.scrollTop += moved;
			}
		};
	}

	/** 맨 끝을 보고 있으면 새 글을 따라가고, 아니면 보던 글이 제자리에 있게 한다. hold: 앞뒤 대화를 더 받아 이을 때는 끝이어도 따라가지 않는다. */
	function renderEntries(hold) {
		if (!chatBox || !state.entries) {
			return;
		}
		const nearBottom = chatAtEnd();
		const first = !chatNodes.size;
		const restore = !first && (hold || !nearBottom) ? holdChatPlace() : null;
		if (first) {
			chatBox.textContent = '';
			chatBox.append(chatOlder, chatNewer);
		}
		for (const [node, count, name] of [[chatOlder, state.talk.start, '이전'], [chatNewer, state.talk.total - state.talk.end, '다음']]) {
			node.hidden = !count;
			node.textContent = name + ' 대화 ' + count + '개 더 보기';
		}
		const seen = new Set();
		let previous = chatOlder;
		for (const entry of state.entries) {
			seen.add(entry.id);
			let item = chatNodes.get(entry.id);
			const signature = item && item.entry === entry ? item.signature : JSON.stringify(entry);
			if (!item || item.signature !== signature) {
				// 답을 쓰고 있던 질문 카드는 내용이 같으면 건드리지 않는다 (위 비교에서 걸러진다).
				const node = entryNode(entry);
				if (item && item.node.tagName === 'DETAILS' && item.node.open && node.tagName === 'DETAILS') {
					node.open = true;
					node.ensure();
				}
				if (item) {
					item.node.replaceWith(node);
				}
				item = { node, signature };
				chatNodes.set(entry.id, item);
			}
			item.entry = entry;
			const expectedNext = previous.nextSibling;
			if (item.node !== expectedNext) {
				chatBox.insertBefore(item.node, expectedNext);
			}
			previous = item.node;
		}
		for (const [id, item] of chatNodes) {
			if (!seen.has(id)) {
				item.node.remove();
				chatNodes.delete(id);
			}
		}
		if (!state.entries.length && !chatBox.querySelector('.empty')) {
			const empty = el('div', 'empty');
			empty.appendChild(el('p', null, '아직 대화가 없습니다. 아래에 첫 메시지를 써 보세요.'));
			chatBox.appendChild(empty);
		} else if (state.entries.length) {
			const empty = chatBox.querySelector('.empty');
			if (empty) {
				empty.remove();
			}
		}
		if (restore) {
			restore();
		} else if (first || nearBottom) {
			chatBox.scrollTop = chatBox.scrollHeight;
		}
		if (first && !showSeek()) restorePosition(chatBox);
		drawWaiting();
		drawLatest();
		paintFound();
	}

	// ---- 대화 내용 검색 ----
	// 대화 화면에서는 그 세션의 대화에서, 일감 상세에서는 그 일감을 한 모든 세션의 대화에서 찾는다. 찾는 일은 PC 가 한다.

	/** 글을 치는 동안 기다리는 시간. */
	const FIND_WAIT_MS = 350;

	/** 검색어를 띄어쓰기로 나눈 낱말. 대소문자는 가리지 않는다. */
	function queryWords(query) {
		return [...new Set(String(query || '').toLowerCase().split(/\s+/).filter(Boolean))];
	}

	/** 요소 안에서 낱말이 적힌 자리들. */
	function wordRanges(node, words) {
		const ranges = [];
		const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
		while (walker.nextNode()) {
			const text = walker.currentNode;
			const lower = text.data.toLowerCase();
			if (lower.length !== text.data.length) {
				continue; // 소문자로 바꾸며 길이가 달라지는 글자가 있으면 자리를 맞출 수 없다.
			}
			for (const word of words) {
				for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
					const range = new Range();
					range.setStart(text, at);
					range.setEnd(text, at + word.length);
					ranges.push(range);
				}
			}
		}
		return ranges;
	}

	/** 요소들 안의 낱말을 칠한다(글의 요소는 바꾸지 않는다). 앞서 칠한 것은 지워진다. 옛 웹뷰에는 이 기능이 없어 칠하지 않는다. */
	function paintWords(nodes, words) {
		if (window.Highlight && window.CSS && CSS.highlights) {
			const marks = new Highlight();
			for (const node of nodes) {
				wordRanges(node, words).forEach(range => marks.add(range));
			}
			CSS.highlights.set('found-words', marks);
		}
	}

	/** 검색 줄. 글을 멈추거나 자판의 검색을 누르면 run(검색어) 을 부른다. tools: 닫기 앞에 둘 단추들. */
	function findBar(label, query, run, close, tools) {
		const node = ofModule('search', el('div', 'find-bar'));
		const input = el('input', 'report-search-input');
		input.type = 'search';
		input.enterKeyHint = 'search';
		input.maxLength = 200;
		input.placeholder = label;
		input.setAttribute('aria-label', label);
		input.value = query;
		const count = el('span', 'find-count');
		count.setAttribute('role', 'status');
		let timer = 0;
		let asked = query;
		const ask = () => {
			clearTimeout(timer);
			if (input.value !== asked && node.isConnected) {
				asked = input.value;
				run(asked);
			}
		};
		input.addEventListener('input', () => {
			clearTimeout(timer);
			timer = setTimeout(ask, FIND_WAIT_MS);
		});
		input.addEventListener('keydown', event => {
			if (event.isComposing) {
				return;
			}
			if (event.key === 'Enter') {
				ask();
				input.blur();
			} else if (event.key === 'Escape') {
				close();
			}
		});
		node.append(input, count, ...tools, iconButton('close', '검색 닫기', close));
		return { node, input, count };
	}

	function findError(error) {
		return error instanceof NetworkError ? 'PC에 닿지 않아 찾지 못했습니다.' : (error.message || '찾지 못했습니다.');
	}

	/** 찾은 글과 그 안의 낱말을 표시한다. 대화를 다시 그릴 때마다 부른다. */
	function paintFound() {
		const find = state.chatFind;
		if (!find) {
			return;
		}
		const ids = new Set(find.hits.map(hit => hit.entryId).concat(find.at));
		const nodes = [];
		for (const [id, item] of chatNodes) {
			item.node.classList.toggle('found', id === find.at);
			if (ids.has(id)) {
				nodes.push(item.node);
			}
		}
		paintWords(nodes, queryWords(find.query));
	}

	/** 찾은 글의 낱말이 화면 위에서 3분의 1 자리에 오게 한다. */
	function showFound() {
		const item = chatBox && state.chatFind && chatNodes.get(state.chatFind.at);
		if (item) {
			paintFound();
			const spot = wordRanges(item.node, queryWords(state.chatFind.query))[0] || item.node;
			chatBox.scrollTop += spot.getBoundingClientRect().top - chatBox.getBoundingClientRect().top - chatBox.clientHeight / 3;
		}
	}

	/** 대화 안 검색 줄을 연다. state.chatFind: 검색어, 찾은 글들(새것부터), 지금 보고 있는 글(at). */
	function openChatFind() {
		const sessionId = state.sessionId;
		const find = state.chatFind = state.chatFind || { query: '', hits: [], total: 0, at: '' };
		const draw = finding => {
			const index = find.hits.findIndex(hit => hit.entryId === find.at);
			bar.count.textContent = finding ? '찾는 중' : !queryWords(find.query).length ? '' : find.total ? (index < 0 ? '–' : index + 1) + '/' + find.total : '없음';
			older.disabled = newer.disabled = !find.hits.length;
			paintFound();
		};
		const go = async entryId => {
			find.at = entryId;
			draw();
			if (chatNodes.has(entryId)) {
				showFound();
				return;
			}
			try {
				await loadHistory({ around: entryId });
			} catch (error) {
				toast(findError(error));
			}
		};
		const step = delta => {
			const index = find.hits.findIndex(hit => hit.entryId === find.at);
			go(find.hits[(index + delta + find.hits.length) % find.hits.length].entryId);
		};
		/** stay: 일감에서 찾아 온 글을 그대로 보면서 나머지 글만 찾는다. */
		const run = async (query, stay) => {
			find.query = query;
			let result = { hits: [], total: 0 };
			if (queryWords(query).length) {
				draw(true);
				try {
					result = await api('/api/conversation-search', { sessionId, query });
				} catch (error) {
					if (state.chatFind === find && find.query === query) {
						draw();
						toast(findError(error));
					}
					return;
				}
				if (state.chatFind !== find || find.query !== query) {
					return;
				}
			}
			find.hits = result.hits;
			find.total = result.total;
			if (!stay) {
				find.at = '';
			}
			draw();
			if (!stay && find.hits.length) {
				await go(find.hits[0].entryId);
			}
		};
		const older = iconButton('up', '이전 글', () => step(1));
		const newer = iconButton('down', '다음 글', () => step(-1));
		const bar = findBar('대화 내용 검색', find.query, run, closeChatFind, [older, newer]);
		chatBox.before(bar.node);
		draw();
		if (find.query && !find.hits.length) {
			run(find.query, !!find.at);
		} else if (!find.query) {
			bar.input.focus();
		}
	}

	function closeChatFind() {
		state.chatFind = null;
		const bar = root.querySelector('.find-bar');
		if (bar) {
			bar.remove();
		}
		paintWords([], []);
		for (const item of chatNodes.values()) {
			item.node.classList.remove('found');
		}
	}

	/** 일감 상세에서 연 검색. 찾은 글을 보러 대화로 갔다가 돌아오면 보던 자리부터 잇는다. */
	let taskFind = null;

	const HIT_ICON = { user: 'message', agent: 'cpu', question: 'question', session: 'forward' };

	/** 찾은 글 하나. 누르면 그 대화로 가고, 닫힌 세션의 글은 그 자리에서 펼친다. */
	function hitCard(hit, opened, select) {
		const closed = typeof hit.text === 'string';
		const card = el('div', 'find-hit by-' + hit.by);
		const head = button('find-hit-head', '', select);
		const line = head.appendChild(el('span', 'find-hit-line'));
		line.appendChild(svgIcon(HIT_ICON[hit.by] || 'message'));
		line.appendChild(el('span', 'find-hit-who', (hit.by === 'user' ? '나 → ' : hit.by === 'session' ? hit.from + ' → ' : '') + hit.name));
		const day = dayText(hit.ts);
		line.appendChild(el('span', 'find-hit-at', (day === dayText(Date.now()) ? '' : day + ' ') + clockText(hit.ts)));
		line.appendChild(svgIcon(closed ? (opened ? 'up' : 'down') : 'chevron'));
		if (closed) {
			head.setAttribute('aria-expanded', String(opened));
		}
		tip(head, closed ? (opened ? '접기' : '닫힌 세션의 남은 기록 · 글 전체 보기') : '대화에서 이 글 보기');
		card.appendChild(head);
		if (opened) {
			const body = card.appendChild(markdown(hit.text));
			body.classList.add('find-hit-text');
		} else {
			head.appendChild(el('span', 'find-hit-text clamp', hit.excerpt));
		}
		return card;
	}

	function openTaskFind(view) {
		const { issueKey, page } = view;
		const find = taskFind = taskFind || { home: location.hash, chat: '', query: '', result: null, opened: new Set(), scroll: 0 };
		const panel = el('section', 'find-panel');
		const list = el('div', 'find-list');
		const paint = () => paintWords(list.querySelectorAll('.find-hit-text'), queryWords(find.query));
		const card = hit => {
			const id = hit.sessionId + ' ' + hit.entryId;
			const node = hitCard(hit, find.opened.has(id), () => {
				if (typeof hit.text !== 'string') {
					find.chat = '#/s/' + hit.sessionId;
					state.found = { query: find.query, at: hit.entryId };
					location.hash = find.chat;
					return;
				}
				if (!find.opened.delete(id)) {
					find.opened.add(id);
				}
				node.replaceWith(card(hit));
				paint();
			});
			return node;
		};
		const draw = note => {
			const result = find.result;
			bar.count.textContent = result ? result.total + '개' : '';
			list.textContent = '';
			const text = note || (!result ? '이 일감을 한 모든 세션과 도우미의 대화에서 찾습니다. 닫힌 세션에 남은 기록도 찾습니다.'
				: !result.hits.length ? '맞는 글이 없습니다. 적은 낱말이 모두 든 글만 찾고, 도구 기록과 생각은 찾지 않습니다.' : '');
			if (text) {
				list.appendChild(el('p', 'section-empty', text));
				return;
			}
			result.hits.forEach(hit => list.appendChild(card(hit)));
			if (result.total > result.hits.length) {
				list.appendChild(el('p', 'section-empty', result.total + '개 가운데 최근 ' + result.hits.length + '개만 보입니다. 낱말을 더 적으면 좁혀집니다.'));
			}
			list.scrollTop = find.scroll;
			paint();
		};
		const run = async query => {
			find.query = query;
			let result = null;
			if (queryWords(query).length) {
				bar.count.textContent = '찾는 중';
				try {
					result = await api('/api/conversation-search', { issueKey, query });
				} catch (error) {
					if (find.query === query && panel.isConnected) {
						find.result = null;
						draw(findError(error));
					}
					return;
				}
				if (find.query !== query || !panel.isConnected) {
					return;
				}
			}
			Object.assign(find, { result, opened: new Set(), scroll: 0 });
			draw();
		};
		const bar = findBar('이 일감의 대화 내용 검색', find.query, run, () => closeTaskFind(view), []);
		list.addEventListener('scroll', () => { find.scroll = list.scrollTop; }, { passive: true });
		panel.append(bar.node, list);
		page.after(panel);
		page.classList.add('covered');
		page.inert = true;
		view.ends.hidden = true;
		draw();
		if (!find.query) {
			bar.input.focus();
		}
	}

	function closeTaskFind(view) {
		taskFind = null;
		root.querySelector('.find-panel').remove();
		view.page.classList.remove('covered');
		view.page.inert = false;
		view.ends.hidden = false;
		view.page.dispatchEvent(new Event('scroll'));
	}

	/** 긴 본문의 맨 위·맨 아래로 가는 단추. 본문 바로 아래에 두면 그 오른쪽 아래에 떠 있고, 그쪽이 반 화면 넘게 남았을 때만 보인다. */
	function scrollEnds(page) {
		const box = el('div', 'scroll-ends');
		const up = box.appendChild(iconButton('toTop', '맨 위로', () => { page.scrollTop = 0; }, 'round off'));
		const down = box.appendChild(iconButton('toEnd', '맨 아래로', () => { page.scrollTop = page.scrollHeight; }, 'round off'));
		page.addEventListener('scroll', () => {
			const near = page.clientHeight / 2;
			up.classList.toggle('off', page.scrollTop <= near);
			down.classList.toggle('off', page.scrollHeight - page.clientHeight - page.scrollTop <= near);
		}, { passive: true });
		return box;
	}

	// ---- 입력 ----

	/** 휴대폰 사진은 크다. 긴 변 1600px 의 JPEG 으로 줄여 보낸다. */
	async function shrinkImage(file) {
		const bitmap = await createImageBitmap(file);
		const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		context.fillStyle = '#fff'; // JPEG 는 투명한 곳을 검게 채운다
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const url = canvas.toDataURL('image/jpeg', 0.85);
		return { name: (file.name || 'image').replace(/\.[^.]*$/, '') + '.jpg', mimeType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1), preview: url };
	}

	/** 한 번에 보내는 첨부 수와 크기 합 상한. PC 는 요청을 13MB 까지 받는다 (base64 로 보내면 4/3 배가 된다). */
	const ATTACH_MAX = 8;
	const ATTACH_BYTES = 9 * 1024 * 1024;
	/** AI 가 그림으로 바로 읽는 형식. 나머지 그림(HEIC·SVG 등)은 파일로 보내 PC 경로로 읽게 한다. */
	const AI_IMAGE = /^image\/(png|jpeg|gif|webp)$/;

	function fileBase64(file) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				const url = String(reader.result || '');
				resolve(url.slice(url.indexOf(',') + 1));
			};
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(file);
		});
	}

	/** 고른 파일 하나를 보낼 첨부로 읽는다. 사진은 줄여 보내고, 그 밖의 파일과 휴대폰이 열지 못한 그림은 그대로 보낸다. */
	async function readAttachment(file) {
		const name = file.name || 'file';
		const imageLike = /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i.test(name);
		if (imageLike && !/^image\/(gif|svg)/.test(file.type)) {
			try {
				const image = await shrinkImage(file);
				return { ...image, size: Math.ceil(image.data.length * 3 / 4) };
			} catch (error) {
				// 휴대폰 브라우저가 열지 못하는 그림이다. 파일로 보낸다.
			}
		}
		const data = await fileBase64(file);
		const mimeType = AI_IMAGE.test(file.type) ? file.type : imageLike ? 'application/octet-stream' : (file.type || 'application/octet-stream');
		// 화면 정책(CSP)은 영상에 blob 주소만 허락한다. 첨부를 치울 때 releaseAttachments 로 놓아준다.
		const video = /^video\//.test(file.type) || /\.(mp4|webm|mov|m4v)$/i.test(name) ? URL.createObjectURL(file) : undefined;
		return { name, mimeType, data, size: file.size, video, preview: AI_IMAGE.test(mimeType) ? 'data:' + mimeType + ';base64,' + data : undefined };
	}

	/** 고른 파일들을 첨부 목록에 더한다. 수·크기 상한을 넘는 것은 알리고 뺀다. */
	async function addAttachments(list, files) {
		for (const file of files) {
			if (list.length >= ATTACH_MAX) {
				toast('첨부는 한 번에 ' + ATTACH_MAX + '개까지 보낼 수 있습니다.');
				break;
			}
			const used = list.reduce((sum, item) => sum + (item.size || 0), 0);
			if (!/^image\//.test(file.type) && file.size > ATTACH_BYTES - used) {
				toast('첨부는 모두 합쳐 9MB 까지 보낼 수 있습니다: ' + (file.name || '파일'));
				continue;
			}
			let attachment;
			try {
				attachment = await readAttachment(file);
			} catch (error) {
				toast('파일을 읽지 못했습니다: ' + (file.name || '파일'));
				continue;
			}
			if (used + attachment.size > ATTACH_BYTES) {
				toast('첨부는 모두 합쳐 9MB 까지 보낼 수 있습니다: ' + attachment.name);
				continue;
			}
			list.push(attachment);
		}
	}

	/** PC 로 보낼 첨부 (미리 보기·크기는 빼고). */
	function attachmentPayload(list) {
		return list.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
	}

	/** 보냈거나 뺀 첨부의 영상 주소를 놓아준다. */
	function releaseAttachments(list) {
		list.forEach(item => item.video && URL.revokeObjectURL(item.video));
	}

	/** 그린 그림은 AI 가 그림으로 받을 수 있는 크기(base64 로 약 5MB)를 넘기지 않는다. */
	const DRAWN_BYTES = 3.6 * 1024 * 1024;
	/** 사진은 PNG 로 담으면 몇 배로 커져 몇 장만 그려도 9MB 를 넘는다. 이보다 크면 JPEG 로 담는다. */
	const DRAWN_PNG_BYTES = 700 * 1024;

	/** 첨부에 그리다 적용하지 않은 것 (첨부 → { strokes, time }). 뒤로 가기로 닫혀도 다시 열면 이어서 그린다. */
	const unapplied = new WeakMap();

	/**
	 * 입력창에 붙인 그림·영상을 팝업으로 열어 그리게 한다. 그림은 그린 그림으로 바꾸고, 영상은 그린 장면을 그 뒤에 더한다.
	 * source 에 원본과 획을 남겨, 다시 열면 고쳐 그리거나 모두 지워 처음 첨부로 돌릴 수 있다.
	 */
	function openAttachment(list, attachment, changed) {
		const video = !!attachment.video;
		const source = attachment.source || { src: attachment.preview, strokes: [], base: attachment };
		mediaViewer([{
			kind: video ? 'video' : 'image',
			src: video ? attachment.video : source.src,
			label: attachment.name,
			draw: {
				time: unapplied.get(attachment)?.time,
				strokes(time) {
					const kept = unapplied.get(attachment);
					return kept && (kept.time === time || (video && Math.abs(kept.time - time) < 0.02)) ? kept.strokes : time !== undefined ? [] : source.strokes;
				},
				keep(strokes, time) {
					const same = time !== undefined ? !strokes.length : strokes.length === source.strokes.length && strokes.every((stroke, index) => stroke === source.strokes[index]);
					if (same) {
						unapplied.delete(attachment);
					} else {
						unapplied.set(attachment, { strokes, time });
					}
				},
				apply(canvas, base, strokes, time) {
					const to = openFiles(list);
					const title = attachment.name.replace(/\.[^.]*$/, '');
					let next = source.base;
					const scene = time !== undefined;
					if (scene || strokes.length || !next) {
						const suffix = video ? time.toFixed(1) + '초' : time + '프레임';
						next = canvasAttachment(canvas, scene ? title + ' ' + suffix : title.replace(/( 표시)?$/, ' 표시'), DRAWN_BYTES, DRAWN_PNG_BYTES);
						next.source = { src: video ? base.toDataURL('image/jpeg', 0.92) : scene ? base.toDataURL() : source.src, strokes, base: scene ? undefined : source.base };
					}
					const at = to.indexOf(attachment);
					const rest = scene || at < 0 ? to : to.filter(item => item !== attachment);
					if (rest.length >= ATTACH_MAX) {
						throw new Error('첨부는 한 번에 ' + ATTACH_MAX + '개까지 보낼 수 있습니다.');
					}
					if (rest.reduce((sum, item) => sum + (item.size || 0), 0) + (next.size || 0) > ATTACH_BYTES) {
						throw new Error('첨부는 모두 합쳐 9MB 까지 보낼 수 있습니다.');
					}
					to.splice(at < 0 ? to.length : scene ? at + 1 : at, scene || at < 0 ? 0 : 1, next);
					unapplied.delete(attachment);
					(previewRefresh.get(to) || changed)();
					if (to !== list) {
						toast('질문이 이미 닫혀 그린 그림을 이 대화의 입력칸에 붙였습니다.');
						return true;
					}
				},
			},
		}], 0, {
			onClose: () => unapplied.has(attachment) && toast('그린 것을 적용하지 않고 닫았습니다. 다시 열면 이어서 그릴 수 있습니다.'),
		});
	}

	/** 첨부 목록을 지금 화면에 다시 그리는 함수. 그리거나 파일을 읽는 사이 화면이 새로 만들어져도(회전·접기) 새 화면의 줄을 고친다. */
	const previewRefresh = new WeakMap();

	/** 첨부 미리 보기 줄. 그림·영상은 썸네일(누르면 팝업에서 그린다), 파일은 이름 칩. × 로 뺀다. */
	function drawAttachmentPreviews(box, list, changed) {
		previewRefresh.set(list, changed);
		box.textContent = '';
		list.forEach(attachment => {
			const media = attachment.preview || attachment.video;
			const item = el('div', 'preview' + (media ? '' : ' file'));
			if (media) {
				const open = button('preview-open' + (attachment.video ? ' video' : ''), '', () => {
					if (!state.sending) {
						openAttachment(list, attachment, changed);
					}
				});
				open.setAttribute('aria-label', attachment.name + ' 크게 보고 그리기');
				const image = el(attachment.video ? 'video' : 'img');
				if (attachment.video) {
					image.muted = true;
					image.preload = 'metadata';
					image.setAttribute('playsinline', '');
					image.src = attachment.video + '#t=0.1';
				} else {
					image.src = attachment.preview;
					image.alt = '';
				}
				open.appendChild(image);
				item.appendChild(open);
			} else {
				item.appendChild(svgIcon('file'));
				item.appendChild(el('span', 'preview-name', attachment.name));
			}
			const remove = button('preview-remove', '×', () => {
				const at = list.indexOf(attachment);
				if (state.sending || at < 0) {
					return;
				}
				list.splice(at, 1);
				releaseAttachments([attachment]);
				changed();
			});
			remove.setAttribute('aria-label', attachment.name + ' 빼기');
			item.appendChild(remove);
			box.appendChild(item);
		});
	}

	/** 첨부 단추와 숨은 파일 고르기. 사진·파일 모두 고를 수 있다 (앱은 휴대폰의 파일 고르기 창을 연다). input 을 주면 그 칸에 붙여넣은 그림도 받는다. */
	function attachPicker(listOf, changed, input) {
		const picker = el('input');
		picker.type = 'file';
		picker.multiple = true;
		picker.hidden = true;
		const attach = iconButton('attach', '사진·파일 첨부', () => picker.click());
		const add = async files => {
			const list = listOf();
			await addAttachments(list, files);
			(previewRefresh.get(list) || changed)();
		};
		picker.addEventListener('change', () => {
			const files = Array.from(picker.files || []);
			picker.value = '';
			return add(files);
		});
		input?.addEventListener('paste', event => {
			const files = Array.from(event.clipboardData?.files || []);
			if (files.length && !state.sending) {
				event.preventDefault();
				add(files);
			}
		});
		return { picker, attach };
	}

	function resizeComposerInput(input, maxHeight) {
		input.style.height = '';
		// 빈 입력창은 WebView 가 반환한 스크롤 높이 대신 기본 한 줄 높이를 쓴다.
		if (!input.value.trim()) {
			return;
		}
		const height = input.scrollHeight + input.offsetHeight - input.clientHeight;
		input.style.height = Math.min(height, maxHeight) + 'px';
	}

	function buildComposer() {
		const box = el('footer', 'composer');
		const previews = el('div', 'previews');
		const line = el('div', 'composer-line');
		const input = el('textarea');
		const { picker, attach } = attachPicker(() => state.attachments, () => showPreviews(), input);
		input.rows = 1;
		input.placeholder = '메시지';
		input.setAttribute('aria-label', '메시지');
		const sessionId = state.sessionId;
		const draftKey = sessionId;
		input.value = state.drafts.get(sessionId) || '';
		let reviewKey;
		const label = el('div', 'bar-sub');
		// 담당 세션에서 검토를 마치면 보드로 가지 않고 바로 완료로 보낸다.
		const approve = iconButton('done', '검토 완료 · 완료로 보내기', () => reviewKey && approveTaskFromPhone(reviewKey), 'chip-icon review-approve');
		const reviewLine = el('div', 'composer-review');
		reviewLine.append(label, approve);
		// 단추 하나: 쓴 글이 있으면 보내기(↑), 비어 있고 작업 중이면 멈추기(■).
		const send = button('send-button', '', () => {
			if (send.dataset.mode === 'stop') {
				send.disabled = true;
				stopWork(false);
			} else {
				submit();
			}
		});
		const refresh = () => {
			const session = sessionOf(sessionId);
			if (sessionId !== state.sessionId) return;
			const busy = !!session && session.state === 'busy';
			reviewKey = session?.reviewing ? session.issueKey : undefined;
			const locked = !!session?.reviewLocked;
			previews.hidden = locked;
			input.hidden = attach.hidden = locked;
			line.style.display = locked && !busy ? 'none' : '';
			input.readOnly = state.sending;
			attach.disabled = state.sending;
			input.placeholder = reviewKey ? '수정할 내용 입력' : '메시지';
			input.setAttribute('aria-label', reviewKey ? '검토 피드백' : '메시지');
			reviewLine.hidden = !reviewKey && !locked;
			approve.hidden = !reviewKey || locked;
			label.textContent = locked ? '담당 세션에서 피드백을 보낼 수 있습니다' : reviewKey ? reviewKey + ' · 검토 피드백 · 보내면 진행으로 전환' : '';
			const hasContent = !!input.value.trim() || (!reviewKey && state.attachments.length > 0);
			const mode = busy && (locked || !hasContent) ? 'stop' : 'send';
			if (send.dataset.mode !== mode) {
				send.dataset.mode = mode;
				send.textContent = '';
				send.appendChild(svgIcon(mode));
			}
			send.setAttribute('aria-busy', String(state.sending));
			tip(send, state.sending ? '보내는 중' : mode === 'stop' ? '멈추기' : reviewKey ? '피드백 보내기' : busy ? '보내기 · 지금 단계가 끝나면 읽습니다' : '보내기');
			send.disabled = state.sending || (mode === 'send' && (locked || !hasContent || (!!reviewKey && busy)));
		};

		const grow = () => resizeComposerInput(input, 160);
		const showPreviews = () => {
			drawAttachmentPreviews(previews, state.attachments, showPreviews);
			refresh();
		};
		const submit = async () => {
			const text = input.value.trim();
			if (send.disabled || state.sending || (!text && !state.attachments.length)) {
				return;
			}
			state.sending = true;
			refresh();
			const sentText = input.value;
			try {
				const attachments = attachmentPayload(withPickFiles(sessionId, text, state.attachments));
				const message = withPicks(sessionId, text);
				if (reviewKey) {
					await api('/api/review-feedback', { issueKey: reviewKey, previous: 'review', sessionId, message, attachments }, uploadTimeout(attachments));
				} else {
					await api('/api/send', { sessionId, text: message, attachments }, uploadTimeout(attachments));
				}
				closeQuestions(sessionId, text);
				if (state.drafts.get(draftKey) === sentText) state.drafts.delete(draftKey);
				saveDrafts(true);
				if (composer?.input !== input || input.value !== sentText) return;
				input.value = '';
				releaseAttachments(state.attachments);
				state.attachments = [];
				showPreviews();
				grow();
				await loadHistory({ latest: true });
				if (chatBox) {
					chatBox.scrollTop = chatBox.scrollHeight;
				}
			} catch (error) {
				toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '보내지 못했습니다.'));
			} finally {
				state.sending = false;
				composer?.refresh();
			}
		};
		input.addEventListener('input', () => {
			state.drafts.set(draftKey, input.value);
			saveDrafts();
			grow();
			refresh();
		});
		line.appendChild(picker);
		line.appendChild(attach);
		line.appendChild(input);
		line.appendChild(send);
		const settings = el('div', 'composer-settings');
		const baseRefresh = refresh;
		const refreshAll = () => {
			baseRefresh();
			drawSettings(settings);
		};
		box.appendChild(reviewLine);
		box.appendChild(previews);
		box.appendChild(line);
		box.appendChild(settings);
		composer = { input, refresh: refreshAll };
		drawSettings(settings);
		showPreviews();
		setTimeout(grow, 0);
		return box;
	}

	// ---- 세션 설정 ----
	// 입력창 아래: 모델 · 생각 깊이 · 권한 · 자동 압축. 일하는 중에 바꿔도 되는 것은 바로 적용되고, 아니면 시계 표시가 붙는다.

	const SETTING_LABEL = { model: '모델', effort: '생각 깊이', permissionMode: '권한', autoCompact: '자동 압축' };
	/** 모든 확인을 건너뛰는 권한 (주황으로 표시한다). */
	const OPEN_PERMISSIONS = ['bypassPermissions', 'full-access'];
	const COMPACT_NOW = 'compact-now';
	/** 알아서 맡길 때 새로 만드는 세션의 에이전트. */
	const NEW_KIND = 'claude';
	const loadingKinds = new Set();

	async function loadKindOptions(kind) {
		if (loadingKinds.has(kind)) {
			return;
		}
		loadingKinds.add(kind);
		try {
			const options = await api('/api/options', { kind });
			// 받는 사이에 새로 받은 것이 있으면 덮지 않는다.
			state.kindOptions[kind] = state.kindOptions[kind] || options;
			if (composer) {
				composer.refresh();
			}
		} catch (error) {
			// 옛 PC 앙상블은 이 기능이 없다. 설정 줄을 보이지 않는다.
			state.kindOptions[kind] = state.kindOptions[kind] || null;
		} finally {
			loadingKinds.delete(kind);
		}
	}

	const kindRefreshes = {};

	/** PC 의 모델 목록이 바뀌었으면(CLI 업데이트 등) 받아 둔 선택지를 새로 받는다. 받는 동안에는 쓰던 것을 보인다. */
	function refreshKindOptions(before, after) {
		for (const kind of Object.keys(after || {})) {
			if (before && before[kind] !== after[kind] && (state.kindOptions[kind] || loadingKinds.has(kind) || kindOptionLoads[kind])) {
				const turn = kindRefreshes[kind] = (kindRefreshes[kind] || 0) + 1;
				api('/api/options', { kind }).then(options => {
					// 늦게 온 옛 응답은 버린다.
					if (kindRefreshes[kind] !== turn) { return; }
					state.kindOptions[kind] = options;
					const picked = state.dispatchSettings && state.dispatchSettings[kind];
					if (picked) {
						state.dispatchSettings[kind] = fitSettings(options, picked);
					}
					if (composer) {
						composer.refresh();
					}
					drawPlan();
				}, () => undefined);
			}
		}
	}

	/** 고른 모델(없으면 기본 모델)이 받는 생각 깊이만 남긴다. */
	function effortsFor(options, model) {
		const id = model || (options.fallbackModel && options.fallbackModel.id);
		const allowed = id && options.modelEfforts ? options.modelEfforts[id] : undefined;
		return allowed ? options.efforts.filter(effort => allowed.includes(effort.id)) : options.efforts.slice();
	}

	/** 자동 압축 고르기. 창(토큰)이 지금 모델의 컨텍스트 창보다 작은 것만 보인다. */
	function compactChoices(contextWindow) {
		const windows = [100000, 200000, 400000, 600000].filter(size => !contextWindow || size < contextWindow);
		return [{ id: '', label: '압축 기본', description: '창이 거의 차면 앞 대화를 요약합니다' }]
			.concat(windows.map(size => ({ id: String(size), label: '압축 ' + size / 10000 + '만', description: '대화가 약 ' + size / 10000 + '만 토큰에 가까워지면 앞 대화를 요약합니다' })))
			.concat([{ id: '0', label: '압축 끔', description: '자동으로 요약하지 않습니다' }]);
	}

	const kindOptionLoads = {};

	/** 에이전트의 모델·생각 깊이·권한 목록. 한 번 받으면 다시 묻지 않는다. 옛 PC 라 못 받으면 null. */
	function ensureKindOptions(kind) {
		if (state.kindOptions[kind] !== undefined) {
			return Promise.resolve(state.kindOptions[kind]);
		}
		if (!kindOptionLoads[kind]) {
			kindOptionLoads[kind] = api('/api/options', { kind }).then(options => options, () => null).then(options => {
				state.kindOptions[kind] = state.kindOptions[kind] || options;
				delete kindOptionLoads[kind];
				return state.kindOptions[kind];
			});
		}
		return kindOptionLoads[kind];
	}

	/** 새로 받은 목록에 없는 값은 기본으로 돌린다 (보낸 뒤 조용히 바뀌지 않게). */
	function fitSettings(options, picked) {
		const model = picked.model === options.defaultModel || options.models.some(choice => choice.id === picked.model && !choice.disabled) ? picked.model : '';
		const effort = effortsFor(options, model).some(choice => choice.id === picked.effort) ? picked.effort : '';
		return { ...picked, model, effort };
	}

	/** 새로 만들 세션의 처음 설정: 그 에이전트의 기본값. */
	function defaultSettings(kind, options) {
		return { kind, model: options.defaultModel || '', effort: options.defaultEffort || '', permissionMode: options.defaultPermissionMode || '' };
	}

	/** 새로 만들 세션의 모델 · 생각 깊이 · 권한 고르기. 바꾸면 onChange 에 새 값을 준다. */
	function drawPickedSettings(container, options, picked, onChange) {
		container.textContent = '';
		const set = (key, value) => {
			let next = { ...picked, [key]: value };
			// 모델을 바꾸면 그 모델이 받지 않는 생각 깊이는 기본으로 돌린다.
			if (key === 'model' && next.effort && !effortsFor(options, value).some(effort => effort.id === next.effort)) {
				next = { ...next, effort: '' };
			}
			onChange(next);
		};
		const models = options.models.length ? [{ id: '', label: options.fallbackModel ? '기본 · ' + options.fallbackModel.label : '기본 모델' }].concat(options.models) : [];
		const efforts = options.efforts.length ? [{ id: '', label: '기본 깊이' }].concat(effortsFor(options, picked.model)) : [];
		if (models.length) {
			container.appendChild(settingChip('cpu', options.modelNotice ? '새 세션 모델 · ' + options.modelNotice : '새 세션 모델', models, picked.model, { change: value => set('model', value) }));
		}
		if (efforts.length) {
			container.appendChild(settingChip('brain', '새 세션 생각 깊이', efforts, picked.effort, { change: value => set('effort', value) }));
		}
		if (options.permissionModes.length) {
			const open = OPEN_PERMISSIONS.includes(picked.permissionMode);
			container.appendChild(settingChip(open ? 'shieldOpen' : 'shield', '새 세션 권한', options.permissionModes, picked.permissionMode, { warn: open, change: value => set('permissionMode', value) }));
		}
	}

	/** 그림 + 지금 값 + 펼침 표시. 누르면 휴대폰의 고르기 창이 열린다. */
	function settingChip(icon, label, choices, value, options) {
		const chip = el('label', 'setting-chip' + (options.warn ? ' warn' : '') + (options.pending ? ' pending' : ''));
		const current = choices.find(choice => choice.id === value);
		chip.appendChild(svgIcon(icon));
		chip.appendChild(el('span', 'setting-value', current ? current.label : (value || '기본')));
		chip.appendChild(svgIcon(options.pending ? 'clock' : 'caret'));
		const select = el('select');
		const add = (id, text, disabled) => {
			const option = el('option', null, text);
			option.value = id;
			option.disabled = !!disabled;
			select.appendChild(option);
		};
		if (!current) {
			add(value, value || '기본');
		}
		choices.forEach(choice => add(choice.id, choice.label, choice.disabled));
		(options.actions || []).forEach(action => add(action.id, action.label));
		select.value = value;
		select.setAttribute('aria-label', label);
		select.addEventListener('change', () => {
			const picked = select.value;
			const action = (options.actions || []).find(item => item.id === picked);
			select.value = value;
			if (action) {
				action.run();
			} else if (picked !== value) {
				options.change(picked, (choices.find(choice => choice.id === picked) || { label: picked }).label);
			}
		});
		chip.appendChild(select);
		chip.dataset.tip = [label, current && current.description, options.pending && '지금 하던 일이 끝나면 적용됩니다'].filter(Boolean).join(' · ');
		return chip;
	}

	function drawSettings(container) {
		const session = sessionOf(state.sessionId);
		const options = session ? state.kindOptions[session.kind] : null;
		if (session && options === undefined) {
			loadKindOptions(session.kind);
		}
		const signature = session && options ? JSON.stringify([session.id, session.kind, session.model, session.modelInUse, session.effort, session.permissionMode, session.autoCompact, session.pendingSettings, session.state, session.contextWindow, options.models, options.modelEfforts]) : '';
		if (container.dataset.signature === signature) {
			return;
		}
		container.dataset.signature = signature;
		container.textContent = '';
		if (!signature) {
			return;
		}
		const pending = setting => !!(session.pendingSettings && session.pendingSettings.includes(setting));
		const change = setting => (picked, label) => changeSetting(container, session, setting, picked, label);
		// 에이전트가 알려 준 실제 모델(modelInUse)을 알면 고른 항목 이름에 판까지 보인다 (기본 · Opus 5.5 / Opus 5.5).
		const inUse = session.modelInUse;
		const family = label => label.toLowerCase().split(' ')[0];
		// 고른 모델이 목록에서 빠졌어도 무엇을 골랐는지 보이게 끝에 붙인다.
		const missing = session.model && !options.models.some(choice => choice.id === session.model) ? [{ id: session.model, label: inUse || session.model }] : [];
		const models = options.models.length ? [{ id: '', label: !session.model && inUse ? '기본 · ' + inUse : options.fallbackModel ? '기본 · ' + options.fallbackModel.label : '기본 모델' }]
			.concat(options.models.map(choice => choice.id === session.model && inUse && family(inUse) === family(choice.label) ? Object.assign({}, choice, { label: inUse }) : choice), missing) : [];
		const efforts = options.efforts.length ? [{ id: '', label: '기본 깊이' }].concat(effortsFor(options, session.model)) : [];
		if (models.length) {
			container.appendChild(settingChip('cpu', options.modelNotice ? '모델 · ' + options.modelNotice : '모델', models, session.model || '', { pending: pending('model'), change: change('model') }));
		}
		if (efforts.length) {
			container.appendChild(settingChip('brain', '생각 깊이', efforts, session.effort || '', { pending: pending('effort'), change: change('effort') }));
		}
		const open = OPEN_PERMISSIONS.includes(session.permissionMode);
		container.appendChild(settingChip(open ? 'shieldOpen' : 'shield', '권한', options.permissionModes, session.permissionMode, { warn: open, pending: pending('permissionMode'), change: change('permissionMode') }));
		if (session.kind !== 'codex') {
			const busy = session.state === 'busy';
			container.appendChild(ofModule('auto-compact', settingChip('fold', '자동 압축', compactChoices(session.contextWindow), session.autoCompact === undefined || session.autoCompact === null ? '' : String(session.autoCompact), {
				pending: pending('autoCompact'), change: change('autoCompact'),
				actions: [{ id: COMPACT_NOW, label: busy ? '하던 일 뒤에 지금 압축' : '지금 압축하기', run: () => compactNow(session) }],
			})));
		}
	}

	/** 설정을 바꾸고, 바로 적용됐는지 이 차례가 끝나야 적용되는지 알린다. */
	async function changeSetting(container, session, setting, picked, label) {
		const busy = session.state === 'busy';
		const value = setting === 'autoCompact' ? (picked === '' ? null : Number(picked)) : picked;
		try {
			const result = await api('/api/settings', { sessionId: session.id, [setting]: value });
			const later = !!(result && result.pending && result.pending.includes(setting));
			toast(SETTING_LABEL[setting] + ': ' + label + ' · ' + (later ? '지금 하던 일이 끝나면 적용됩니다' : busy ? '하던 일에도 바로 적용했습니다' : '적용했습니다'));
			await loadSnapshot();
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 바꾸지 못했습니다.' : (error.message || '바꾸지 못했습니다.'));
			container.dataset.signature = '';
			drawSettings(container);
		}
	}

	/** 앞 대화를 요약해 컨텍스트를 비운다. 일하는 중이면 하던 일이 끝난 뒤 한다. */
	async function compactNow(session) {
		try {
			await api('/api/send', { sessionId: session.id, text: '/compact', attachments: [] });
			toast(session.state === 'busy' ? '하던 일이 끝나면 앞 대화를 요약합니다' : '앞 대화를 요약합니다');
			await loadHistory();
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않았습니다.' : (error.message || '압축을 보내지 못했습니다.'));
		}
	}

	// ---- 관리 ----
	// 모든 에이전트가 지금 무슨 일을 하는지(도구 호출이 아니라 작업 단위로), 답을 기다리는 질문, 최근 보고를 한 화면에 모으고,
	// 아래 지시 줄에서 여러 에이전트에게 한꺼번에 지시한다.

	const PHASE_LABEL = { waiting: '답 필요', busy: '작업 중', error: '오류', ready: '대기', idle: '쉬는 중' };
	/** 보고 검색어: 공백으로 나눈 낱말이 모두 들어 있는 보고만 (대소문자 무시). 글·세션 이름·지시 대상·파일 이름에서 찾는다. */
	function reportMatches(report, query) {
		const words = queryWords(query);
		if (!words.length) {
			return true;
		}
		const hay = [report.text, report.sessionName, report.issueKey].concat(report.targets || [], (report.files || []).map(file => file && file.name))
			.filter(Boolean).join('\n').toLowerCase();
		return words.every(word => hay.includes(word));
	}

	/** 보고로 보이는 것: 완료 보고, 끝내지 못했다는 보고, 요청해서 받은 보고와 답 (PC 의 isFeedReport). 질문은 관리 화면의 '확인할 것'에 있고, 지시·앙상블 알림은 보고가 아니다. */
	function isShownReport(report) {
		return report.kind === 'done' || report.kind === 'failed' || report.kind === 'progress' || report.kind === 'answer';
	}

	/** 거르기 칩과 검색어를 함께 적용한 보고. */
	function shownReports(reports) {
		return reports.filter(report => isShownReport(report) && (state.reportFilter === 'all' || report.kind === state.reportFilter) && reportMatches(report, state.reportQuery));
	}

	/** 아무것도 안 보일 때의 안내. */
	function noReportsText(reports) {
		return !reports.some(isShownReport) ? '아직 보고가 없습니다. 일을 마치거나 보고를 요청하면 여기에 쌓입니다.' : (state.reportQuery || '').trim() ? '검색 결과가 없습니다.' : '이 종류의 보고가 없습니다.';
	}

	/** 보고 검색 칸. 칸은 한 번만 만들고, 입력하면 목록만 다시 그린다(포커스·커서가 남는다). */
	function reportSearchBox(onInput) {
		const box = el('div', 'report-search');
		const input = el('input', 'report-search-input');
		input.type = 'search';
		input.placeholder = '보고 검색 (글·세션·파일)';
		input.setAttribute('aria-label', '보고 검색');
		input.value = state.reportQuery || '';
		input.addEventListener('input', () => {
			state.reportQuery = input.value;
			onInput();
		});
		box.appendChild(input);
		return box;
	}

	const REPORT_FILTERS = [['all', '전체'], ['done', '완료'], ['failed', '멈춤'], ['progress', '진행'], ['answer', '즉시 답']];
	const REPORT_MARK = { done: '✓', progress: '≡', failed: '!', question: '?', instruction: '→', system: '✦', answer: '⚡' };
	const ROUTE_LABEL = { continue: '지시에서 말한 세션', idle: '남는 세션', new: '새 세션', chosen: '직접 고른 세션' };
	const CLEANUP_CHOICES = [[0, '정리하지 않음'], [3600000, '1시간'], [10800000, '3시간'], [21600000, '6시간'], [43200000, '12시간'], [86400000, '하루'], [604800000, '일주일']];
	const RECENT_REPORTS = 5;
	/** 보고 칸이 따로 넘어가면 더 많이 보인다. 한 화면으로 넘기는 눕힌 휴대폰은 그대로 둔다. */
	const RECENT_REPORTS_WIDE = 20;

	function phaseOf(session) {
		if (session.pendingQuestions > 0) {
			return 'waiting';
		}
		switch (session.state) {
			case 'busy': return 'busy';
			case 'error': return 'error';
			case 'awake': return 'ready';
			default: return 'idle';
		}
	}

	/** 작업 중 경과 시간. 1초마다 [data-since] 를 새로 쓴다. brief 면 1분부터는 초를 빼고 짧게 적는다. */
	function since(ts, brief) {
		const node = el('span');
		node.dataset.since = String(ts);
		if (brief) {
			node.dataset.brief = '1';
		}
		drawSince(node);
		return node;
	}

	function drawSince(node) {
		const ms = Date.now() - Number(node.dataset.since);
		const text = node.dataset.brief ? span(ms) : duration(ms);
		if (node.textContent !== text) {
			node.textContent = text;
		}
	}

	function sessionsInOrder() {
		const snapshot = state.snapshot;
		if (!snapshot) {
			return [];
		}
		return snapshot.sessions.slice().sort((a, b) => a.order - b.order);
	}

	/**
	 * 지시 대상 방식에 맞는 세션. 고른 세션에는 다른 앱의 세션도 들어갈 수 있다.
	 * 리뷰어와 도우미는 배정에서 빼되 전체 중지는 도우미에게도 적용한다.
	 */
	function targetsOf(mode, includeHelpers = false) {
		const sessions = sessionsInOrder().filter(session => includeHelpers ? !session.reviewer : canAssign(session));
		const owned = filter => sessions.filter(filter).map(session => ({ id: session.id, name: session.name, asleep: session.state === 'idle' || session.state === 'error' }));
		if (mode === 'auto') {
			// 받을 세션은 보낼 때 PC 가 정한다. 늘 하나로 센다.
			const id = state.planOverride || (state.plan && state.plan.sessionId);
			const session = id ? sessionOf(id) : null;
			if (session && !canAssign(session)) {
				return [];
			}
			return [{ id: session ? session.id : '', name: session ? session.name : (state.plan ? state.plan.sessionName : '새 세션'), asleep: false }];
		}
		if (mode === 'all') {
			return owned(() => true);
		}
		if (mode === 'busy') {
			return owned(session => session.state === 'busy');
		}
		if (mode === 'free') {
			return owned(session => session.state !== 'busy' && !session.pendingQuestions);
		}
		const mains = new Set(pickedCards().map(card => card.mainId));
		const external = ((state.snapshot && state.snapshot.external) || []).filter(session => state.selected.has(session.id))
			.map(session => ({ id: session.id, name: session.name, asleep: false }));
		return owned(session => state.selected.has(session.id) || mains.has(session.id)).concat(external);
	}

	function targetLabel(mode, count) {
		if (mode === 'auto') {
			return '알아서 맡기기';
		}
		if (mode === 'all') {
			return '모든 에이전트 (' + count + ')';
		}
		if (mode === 'busy') {
			return '작업 중 (' + count + ')';
		}
		if (mode === 'free') {
			return '대기·쉬는 중 (' + count + ')';
		}
		if (!count) {
			return '고른 일감 없음';
		}
		const cards = pickedCards();
		const reviews = cards.filter(isReview).length;
		return cards.length && !state.selected.size ? (reviews === cards.length ? '검토 피드백' : '고른 일감') + ' (' + cards.length + ')' + (cards.length === 1 ? ' · ' + cardName(cards[0]) : reviews && reviews < cards.length ? ' · 검토 ' + reviews + '개는 피드백' : '')
			: '고른 세션 (' + count + ')' + (count === 1 ? ' · ' + targetsOf(mode)[0].name : '');
	}

	/** 관리 화면에서 골라 글을 보낼 수 있는 일감인지. 검토 중인 일감은 그 글을 피드백으로 받으므로, 일감을 든 담당이 있어야 한다 (PC 의 canInstruct). */
	function canInstruct(card) {
		return !!card.mainId && card.status !== 'done' && (card.status !== 'review' || !!card.mainHolds);
	}

	/** 글이 지시가 아니라 검토 피드백으로 가는 일감. */
	function isReview(card) {
		return card.status === 'review';
	}

	/** 지금 쓰는 글이 검토 피드백으로만 가는지. */
	function feedbackOnly() {
		const cards = state.target === 'selected' && !state.selected.size ? pickedCards() : [];
		return cards.length > 0 && cards.every(isReview);
	}

	/** 지시 대상으로 고른 일감. */
	function pickedCards() {
		return (boardCards() || []).filter(card => canInstruct(card) && state.picked.has(card.id));
	}

	function cardName(card) {
		return (card.issueKey ? card.issueKey + ' ' : '') + card.title;
	}

	/** 끝났거나 담당이 사라진 일감은 고른 것에서 빼고 알린다. 준비 중이던 카드에 일감이 생겼으면 그 일감 카드로 잇는다. */
	function keepPicked() {
		const cards = (boardCards() || []).filter(canInstruct);
		const gone = [];
		for (const [id, name] of [...state.picked]) {
			if (cards.some(card => card.id === id)) {
				continue;
			}
			state.picked.delete(id);
			const session = id.startsWith('session:') && sessionOf(id.slice('session:'.length));
			const card = session && session.issueKey && cards.find(item => item.issueKey === session.issueKey && item.mainId === session.id);
			if (card) state.picked.set(card.id, cardName(card));
			else gone.push(name);
		}
		if (gone.length) {
			toast(gone.join(', ') + ' 은(는) 이제 글을 받을 수 없어 고른 일감에서 뺐습니다.');
		}
	}

	/** 고른 것이 하나도 없으면 대상을 알아서 맡기기로 되돌린다. 저절로 빠졌는데 쓰던 지시가 있으면 엉뚱한 세션이 받지 않게 그대로 두고, 사용자가 대상을 다시 고른다. */
	function settleTarget(byUser) {
		if (state.target === 'auto' && !moduleOn('dispatch')) {
			state.target = 'selected';
		} else if (state.target !== 'auto' && state.target !== 'selected' && !moduleOn('broadcast')) {
			// 쓰던 지시가 있으면 알아서 맡기기로 넘기지 않는다. 고르지 않은 세션이 받게 된다.
			state.target = state.commandDraft.trim() || state.commandAttachments.length ? 'selected' : restTarget();
		} else if (state.target === 'selected' && !targetsOf('selected').length && (byUser || !state.commandDraft.trim() && !state.commandAttachments.length)) {
			state.target = restTarget();
		}
	}

	/** 화면 아래에서 올라오는 판. onClose 는 닫힐 때 한 번 불린다. */
	function sheet(title, build, onClose, host = document.body) {
		document.querySelector('.toast.show')?.classList.add('high');
		const overlay = el('div', 'sheet-overlay');
		const panel = el('div', 'sheet');
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-modal', 'true');
		panel.setAttribute('aria-label', title);
		const head = el('div', 'sheet-head');
		head.appendChild(el('h3', null, title));
		let closed = false;
		const close = () => {
			if (closed) {
				return;
			}
			closed = true;
			overlay.remove();
			document.removeEventListener('keydown', onKey);
			window.removeEventListener('hashchange', close);
			if (host !== document.body) window.removeEventListener('popstate', close);
			if (onClose) {
				onClose();
			}
		};
		const onKey = event => {
			// 판 위에 그림을 크게 열어 두었으면 그 창이 받을 키다.
			const viewer = document.querySelector('body > .viewer');
			if (event.key === 'Escape' && (!viewer || viewer.contains(overlay))) {
				close();
			}
		};
		head.appendChild(iconButton('close', '닫기', close, 'sheet-close'));
		panel.appendChild(head);
		const body = el('div', 'sheet-body');
		panel.appendChild(body);
		overlay.appendChild(panel);
		overlay.addEventListener('click', event => {
			if (event.target === overlay) {
				close();
			}
		});
		document.addEventListener('keydown', onKey);
		window.addEventListener('hashchange', close);
		if (host !== document.body) window.addEventListener('popstate', close);
		host.appendChild(overlay);
		build(body, close);
		return close;
	}

	/** 앱의 웹뷰에서는 confirm() 이 막혀 있을 수 있어 판으로 묻는다. */
	function ask(title, detail, okLabel, host) {
		return new Promise(resolve => {
			let answer = false;
			sheet(title, (body, close) => {
				if (detail) {
					body.appendChild(el('p', 'sheet-text', detail));
				}
				const row = el('div', 'sheet-actions');
				row.appendChild(button('secondary', '취소', () => close()));
				const ok = button('primary', okLabel, () => {
					answer = true;
					close();
				});
				row.appendChild(ok);
				body.appendChild(row);
				setTimeout(() => ok.focus(), 0);
			}, () => resolve(answer), host);
		});
	}

	/** ask 에 고를 칸 하나를 더한 확인 창. 취소하면 null, 실행하면 { checked }. option: { label, warning, action } */
	function askWithOption(title, detail, okLabel, option) {
		return new Promise(resolve => {
			let answer = null;
			sheet(title, (body, close) => {
				if (detail) {
					body.appendChild(el('p', 'sheet-text', detail));
				}
				const box = el('label', 'sheet-option');
				const check = el('input');
				check.type = 'checkbox';
				box.appendChild(check);
				const words = el('span', 'sheet-option-text');
				words.appendChild(el('span', null, option.label));
				const warning = el('span', 'sheet-option-warning', option.warning || '');
				warning.hidden = true;
				words.appendChild(warning);
				box.appendChild(words);
				body.appendChild(box);
				const row = el('div', 'sheet-actions');
				row.appendChild(button('secondary', '취소', () => close()));
				const ok = button('primary', okLabel, () => {
					answer = { checked: check.checked };
					close();
				});
				check.addEventListener('change', () => {
					warning.hidden = !check.checked || !option.warning;
					ok.textContent = check.checked && option.action ? option.action : okLabel;
					ok.classList.toggle('danger', check.checked);
				});
				row.appendChild(ok);
				body.appendChild(row);
				setTimeout(() => ok.focus(), 0);
			}, () => resolve(answer));
		});
	}

	let manage = null;

	// ---- AI 별 남은 사용량 (PC 관리창 머리의 사용량 띠와 같은 값, 스냅숏의 providers) ----

	/** 초기화 시각이 지난 창은 다 채워진 것으로 본다 (PC 와 같다). */
	function usageWindows(provider) {
		const now = Date.now();
		return (provider.windows || []).map(window => window.resetsAt && window.resetsAt <= now ? Object.assign({}, window, { usedPercent: 0, status: 'allowed' }) : window);
	}

	function usageLeft(window) {
		return Math.max(0, Math.min(100, 100 - (Number(window.usedPercent) || 0)));
	}

	function usageLevel(window) {
		const left = usageLeft(window);
		return window.status === 'rejected' || left < 15 ? 'low' : left < 40 ? 'mid' : 'ok';
	}

	function usagePercent(value) {
		return Math.round(value) + '%';
	}

	/** «3시간 20분 뒤», «2일 뒤». 지난 시각은 «곧», 1분 안은 «1분 뒤» (PC formatUntil 과 같다) */
	function usageUntil(at) {
		if (at <= Date.now()) {
			return '곧';
		}
		const minutes = Math.max(1, Math.round((at - Date.now()) / 60000));
		if (minutes < 60) {
			return minutes + '분 뒤';
		}
		const hours = Math.floor(minutes / 60);
		if (hours < 24) {
			return hours + '시간' + (minutes % 60 ? ' ' + (minutes % 60) + '분' : '') + ' 뒤';
		}
		return Math.round(hours / 24) + '일 뒤';
	}

	function usageClock(at) {
		const date = new Date(at);
		return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
	}

	function usageBar(window) {
		const bar = el('span', 'usage-bar');
		const fill = el('span', 'usage-fill ' + usageLevel(window));
		fill.style.width = usageLeft(window) + '%';
		bar.appendChild(fill);
		return bar;
	}

	/** AI 하나의 자세한 사용량: 창마다 남은 양·막대·다시 채워지는 때, 추가 사용량·크레딧, 받은 때. */
	function usageDetail(provider) {
		const box = el('div', 'usage-detail');
		const windows = usageWindows(provider);
		if (!windows.length) {
			box.appendChild(el('p', 'muted', provider.usageError || '아직 사용량 정보가 없습니다. 새로고침 단추를 누르거나 ' + provider.label + ' 세션에 일을 시키면 남은 양이 보입니다.'));
			return box;
		}
		for (const window of windows) {
			const row = el('div', 'usage-row');
			const head = el('div', 'usage-row-head');
			head.appendChild(el('span', 'usage-row-name', window.label));
			head.appendChild(el('span', 'usage-row-left' + (window.status === 'rejected' ? ' low' : ''), window.status === 'rejected' ? '한도 도달' : usagePercent(usageLeft(window)) + ' 남음'));
			row.appendChild(head);
			row.appendChild(usageBar(window));
			if (window.resetsAt) {
				row.appendChild(el('div', 'usage-row-reset', usageUntil(window.resetsAt) + ' 다시 채워짐 (' + usageClock(window.resetsAt) + ')'));
			}
			box.appendChild(row);
		}
		if (provider.overage) {
			box.appendChild(el('p', 'usage-note warn', '한도를 넘어 추가 사용량으로 쓰는 중입니다.'));
		}
		if (provider.credits) {
			box.appendChild(el('p', 'usage-note', '남은 크레딧 ' + provider.credits));
		}
		if (provider.usageError) {
			box.appendChild(el('p', 'usage-note warn', provider.usageError));
		}
		if (provider.at) {
			const minutes = Math.max(0, Math.round((Date.now() - provider.at) / 60000));
			box.appendChild(el('p', 'usage-note', (minutes < 1 ? '방금' : minutes < 60 ? minutes + '분 전' : Math.floor(minutes / 60) + '시간 전') + ' 받은 값 · 10분마다, ' + provider.label + ' 로 일할 때마다 새로 받음'));
		}
		return box;
	}

	// 사용량 새로고침: 단추가 맨 위 띠·설정에 함께 있어도 한 번만 묻고, 묻는 동안은 모든 단추가 돈다.
	let usageRefreshing = null;
	function refreshUsage() {
		if (usageRefreshing) {
			return usageRefreshing;
		}
		usageRefreshing = api('/api/providers/refresh', {}, 60000).then(result => {
			if (result && Array.isArray(result.providers) && state.snapshot) {
				state.snapshot.providers = result.providers;
			}
			// 돌고 끝났는데 값이 그대로면 고장 난 줄 안다. 직접 묻지 못한 AI 는 까닭을 알린다.
			const failed = result && Array.isArray(result.providers) ? result.providers.filter(provider => provider.usageError) : [];
			if (failed.length) {
				toast(failed.map(provider => provider.label + ': ' + provider.usageError).join(' · '));
			}
		}).catch(error => {
			toast((error && error.message) || '사용량을 새로 받지 못했습니다.');
		}).finally(() => {
			usageRefreshing = null;
			redrawUsage();
		});
		redrawUsage();
		return usageRefreshing;
	}
	/** 화면에 있는 사용량 띠(맨 위·설정의 자세히)를 모두 다시 그린다. */
	function redrawUsage() {
		drawTopUsage();
		root.querySelectorAll('.usage-strip.detailed').forEach(box => drawUsage(box, true));
	}

	/**
	 * 사용량 띠. AI 마다 5시간·1주처럼 큰 창 둘의 남은 % (로그인이 필요하면 그 안내).
	 * detailed 가 true 면 늘 자세히(설정 화면), 아니면 AI 마다 카드 한 줄이고 누르면 그 자리에서 자세히를 펼친다.
	 * 'top' 은 모든 화면 위의 띠(카드는 같고, 펼치고 접은 뒤 상태 칸까지 함께 다시 그린다).
	 */
	function drawUsage(box, detailed) {
		const top = detailed === 'top';
		if (top) {
			detailed = false;
		}
		// 다시 그려도 키보드 포커스가 띠 안에 있었으면 같은 AI 의 머리 줄로 돌려준다
		const focused = box.contains(document.activeElement) && document.activeElement.dataset ? document.activeElement.dataset.kind : undefined;
		box.textContent = '';
		const providers = (state.snapshot && state.snapshot.providers) || [];
		box.hidden = !providers.length;
		state.usageOpen = state.usageOpen instanceof Set ? state.usageOpen : new Set();
		let refocus = null;
		for (const provider of providers) {
			const open = detailed || state.usageOpen.has(provider.kind);
			const card = el('div', 'usage-card');
			const line = el('div', 'usage-line');
			line.dataset.kind = provider.kind;
			if (top) {
				appendAgentLogo(line, provider);
			}
			line.appendChild(el('span', 'usage-name', provider.label));
			if (provider.plan) {
				line.appendChild(el('span', 'usage-plan', provider.plan));
			}
			if (!provider.installed || provider.loggedIn === false) {
				line.appendChild(el('span', 'usage-need', (!provider.installed ? '설치 필요' : '로그인 필요') + (top ? '' : ' (PC 에서)')));
			} else {
				const windows = usageWindows(provider);
				// 짧게는 5시간·1주 같은 큰 창 둘만 (나머지는 자세히에서). PC 의 띠와 같은 규칙
				const shown = windows.filter(window => !String(window.id).startsWith('seven_day_') || window.status === 'rejected').slice(0, 2);
				if (!shown.length) {
					line.appendChild(el('span', 'usage-none', '—'));
				}
				// 맨 위 띠가 좁으면 가장 적게 남은 창만 남긴다 (fitTopUsage)
				const tight = shown.slice().sort((a, b) => (b.status === 'rejected') - (a.status === 'rejected') || usageLeft(a) - usageLeft(b))[0];
				for (const window of shown) {
					const item = el('span', 'usage-item' + (window === tight ? '' : ' spare'));
					item.appendChild(el('span', 'usage-label', String(window.label || '').replace('시간', 'h').replace(/^1주.*/, '1주')));
					item.appendChild(usageBar(window));
					item.appendChild(el('span', 'usage-value ' + usageLevel(window), window.status === 'rejected' ? '소진' : usagePercent(usageLeft(window))));
					line.appendChild(item);
				}
			}
			card.appendChild(line);
			if (!detailed) {
				// 머리 줄만 누를 수 있다 (펼친 자세히를 스크롤하려다 눌러도 접히지 않게). 넓은 화면 브라우저에서는 키보드로도
				line.setAttribute('role', 'button');
				line.tabIndex = 0;
				line.setAttribute('aria-expanded', open ? 'true' : 'false');
				line.setAttribute('aria-label', provider.label + ' 남은 사용량. 눌러서 ' + (open ? '접기' : '자세히 보기'));
				const toggle = () => {
					if (state.usageOpen.has(provider.kind)) {
						state.usageOpen.delete(provider.kind);
					} else {
						if (top) { state.usageOpen.clear(); }
						state.usageOpen.add(provider.kind);
					}
					if (top) {
						drawTopUsage();
					} else {
						drawUsage(box, false);
					}
				};
				if (focused === provider.kind) {
					refocus = line;
				}
				line.addEventListener('click', toggle);
				line.addEventListener('keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						toggle();
					}
				});
			}
			if (open && provider.installed && provider.loggedIn !== false) {
				const detail = usageDetail(provider);
				detail.dataset.kind = provider.kind;
				card.appendChild(detail);
			}
			box.appendChild(card);
		}
		if (providers.length) {
			// 새로고침: PC 가 Claude·Codex 에 지금 다시 묻는다 (그 밖에는 10분마다·일할 때마다 새로 받는다).
			// 단추는 그림만 (설명은 길게 누르면). 맨 위 띠에는 테두리 없이 작게, 설정의 자세히에는 테두리 단추로.
			const busy = !!usageRefreshing;
			const refresh = el('button', 'usage-refresh' + (top ? ' compact' : '') + (busy ? ' busy' : ''));
			refresh.type = 'button';
			refresh.dataset.kind = 'refresh';
			refresh.setAttribute('aria-busy', busy ? 'true' : 'false');
			tip(refresh, busy ? 'AI 사용량을 받는 중' : 'AI 사용량 지금 새로 받기');
			refresh.appendChild(svgIcon('rotate'));
			refresh.addEventListener('click', event => {
				event.stopPropagation();
				refreshUsage();
			});
			if (focused === 'refresh') {
				refocus = refresh;
			}
			box.appendChild(refresh);
		}
		if (refocus) {
			refocus.focus({ preventScroll: true }); // 1분 타이머·스냅숏 갱신으로 다시 그려도 보던 자리로 끌어올리지 않는다
		}
	}

	const topUsage = el('div', 'usage-strip usage-top');
	topUsage.hidden = true;
	topUsage.setAttribute('role', 'region');
	topUsage.setAttribute('aria-label', '상태와 AI 별 남은 사용량');
	appRoot.before(topUsage);
	/** 띠를 늘 한 줄로: 넘치면 AI 이름 → 막대 → 여유 있는 사용량 창 → 0인 상태 칸 순으로 줄이고, 그래도 넘치면 줄을 바꾼다 (app.css 의 data-fit). */
	function fitTopUsage() {
		for (let fit = 0; fit <= 5; fit++) {
			topUsage.dataset.fit = String(fit);
			if (topUsage.scrollWidth <= topUsage.clientWidth) {
				return;
			}
		}
	}
	function sizeTopUsage() {
		fitTopUsage();
		document.documentElement.style.setProperty('--status-height', topUsage.offsetHeight + 'px');
	}
	if (typeof ResizeObserver === 'function') {
		new ResizeObserver(sizeTopUsage).observe(topUsage);
	} else {
		window.addEventListener('resize', sizeTopUsage);
	}
	// ---- PC 리소스 (맨 위 띠의 칸과 자세히, 설정의 리소스 제한). 값과 글은 PC 가 정해 보낸다 (common/resourceUsage.ts) ----

	// picked: 토글을 눌러 PC 의 답을 기다리는 값. 그사이 온 옛 값이 누른 것을 되돌려 보이지 않게 한다.
	const resources = { data: null, open: false, timer: 0, asking: false, picked: undefined };

	function resourceLevel(percent) {
		return percent >= 90 ? 'low' : percent >= 70 ? 'mid' : 'ok';
	}

	function resourceKnown() {
		return !!(state.snapshot && state.snapshot.resources) && !state.unpaired;
	}

	/** 보이는 동안만 묻는다. 자세히를 펼쳤으면 PC 가 재는 때마다, 아니면 가끔. */
	async function pollResources() {
		clearTimeout(resources.timer);
		if (resources.asking) {
			return;
		}
		if (resourceKnown() && !document.hidden) {
			resources.asking = true;
			try {
				const data = await api('/api/resources');
				if (resources.picked === undefined) { resources.data = data; }
			} catch {
				resources.data = null;
			} finally {
				resources.asking = false;
			}
			showResources();
		}
		const measuring = resources.data && !resources.data.busiest;
		resources.timer = setTimeout(pollResources, measuring ? 1000 : resources.open || root.querySelector('.resource-now') ? 3000 : 10000);
	}
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden) { pollResources(); }
	});

	function resourceLabel() {
		const busiest = resources.data && resources.data.busiest;
		if (!busiest) { return 'PC 리소스를 재는 중'; }
		const part = resources.data.parts.find(item => item.key === busiest.key);
		return 'PC 리소스 ' + Math.round(busiest.percent) + '% (' + part.label + ')' + (resources.data.waiting ? ' · 기다리는 세션 ' + resources.data.waiting + '개' : '') + '. 눌러서 자세히 보기';
	}

	/** 맨 위 띠의 리소스 칸. */
	function resourceStat() {
		const node = topStat('resources', 'gauge', '—', resourceLabel(), '', () => {
			resources.open = !resources.open;
			if (resources.open && state.usageOpen instanceof Set) { state.usageOpen.clear(); }
			drawTopUsage();
			if (resources.open) { pollResources(); }
		});
		fillResourceStat(node);
		return ofModule('resources', node);
	}

	function fillResourceStat(node) {
		const { data, open } = resources;
		const percent = data && data.busiest ? Math.round(data.busiest.percent) : undefined;
		const value = node.querySelector('.top-stat-value');
		value.textContent = percent === undefined ? '—' : percent + '%';
		if (data && data.waiting) { value.append(' · ', el('span', 'wide-word', '대기 '), String(data.waiting)); }
		node.classList.toggle('waiting', !!(data && data.waiting) || percent >= 90);
		node.setAttribute('aria-expanded', open ? 'true' : 'false');
		tip(node, resourceLabel());
	}

	/** 새 값을 받았다. 띠를 통째로 다시 그리면 누르던 칸과 이름표가 사라지므로 값만 바꾼다. */
	function showResources() {
		const node = topUsage.querySelector('[data-stat="resources"]');
		if (node) {
			fillResourceStat(node);
			sizeTopUsage();
		}
		for (const box of [topUsage, root]) {
			for (const old of box.querySelectorAll('.resource-now')) { fillResources(old); }
		}
	}

	/** 자세히: 리소스마다 사용률과 막대, 리소스 제한 적용. */
	function resourceDetail(className) {
		const box = el('div', 'resource-now ' + className);
		box.dataset.kind = 'resources';
		const rows = el('div', 'resource-rows');
		const label = el('label', 'kind');
		const toggle = el('input');
		toggle.type = 'checkbox';
		toggle.addEventListener('change', async () => {
			resources.picked = toggle.checked;
			toggle.disabled = true;
			try {
				resources.data = await api('/api/resources/throttle', { enabled: toggle.checked });
				toast(resources.data.throttle ? '리소스 제한을 켰습니다.' : '리소스 제한을 껐습니다.');
			} catch (error) {
				toast(error.message || '바꾸지 못했습니다.');
			} finally {
				resources.picked = undefined;
			}
			showResources();
		});
		label.append(toggle, el('span', null, '리소스 제한 적용'));
		box.append(rows, label, el('p', 'usage-note'));
		fillResources(box);
		return box;
	}

	function fillResources(box) {
		const { data } = resources;
		const rows = box.querySelector('.resource-rows');
		rows.textContent = '';
		if (!data || !data.parts) {
			rows.appendChild(el('p', 'muted', 'PC 리소스를 재는 중입니다.'));
		}
		for (const part of data && data.parts || []) {
			const row = el('div', 'usage-row');
			const head = el('div', 'usage-row-head');
			head.appendChild(el('span', 'usage-row-name', part.label));
			head.appendChild(el('span', 'resource-detail', part.detail));
			head.appendChild(el('span', 'usage-row-left' + (part.percent >= 90 ? ' low' : ''), part.percent === undefined ? '—' : Math.round(part.percent) + '%'));
			row.appendChild(head);
			const bar = el('span', 'usage-bar');
			const fill = el('span', 'usage-fill ' + resourceLevel(part.percent));
			fill.style.width = (part.percent || 0) + '%';
			bar.appendChild(fill);
			row.appendChild(bar);
			rows.appendChild(row);
		}
		const toggle = box.querySelector('input');
		toggle.disabled = !data || resources.picked !== undefined;
		toggle.checked = resources.picked ?? !!(data && data.throttle);
		box.querySelector('.usage-note').textContent = data && data.waiting ? '리소스가 나기를 기다리는 세션 ' + data.waiting + '개'
			: '맨 위 %는 가장 많이 찬 리소스입니다. 켜면 ' + (data ? data.limit : 90) + '%에 가까울 때 일감을 순서대로 시작합니다.';
	}

	/** 설정: PC 리소스와 리소스 제한. */
	function resourcesPanel() {
		const panel = ofModule('resources', el('section', 'panel'));
		panel.appendChild(el('h3', null, '리소스 제한'));
		panel.appendChild(resourceDetail(''));
		panel.appendChild(el('p', 'muted', '리소스가 차면 새로 시작할 일을 세워 두고 하나씩 시작합니다. 이미 하고 있는 일은 멈추지 않습니다.'));
		pollResources();
		return panel;
	}

	function drawTopUsage() {
		if (state.unpaired) {
			return;
		}
		if (state.usageOpen instanceof Set && state.usageOpen.size) {
			resources.open = false; // 자세히는 한 번에 하나만 펼친다.
		}
		// 다시 그려도 키보드 포커스가 상태 칸에 있었으면 같은 칸으로 돌려준다 (AI 칸은 drawUsage 가 돌려준다).
		const active = document.activeElement;
		const stat = topUsage.contains(active) && active.dataset ? active.dataset.stat : undefined;
		// 펼친 자세히에서 내려 보던 자리 (비우고 다시 채울 때 맨 위로 튀지 않게)
		const opened = topUsage.querySelector('.usage-detail');
		const scroll = opened ? opened.scrollTop : 0;
		drawUsage(topUsage, 'top');
		const stats = topStats();
		topUsage.insertBefore(stats, topUsage.firstChild);
		if (resources.open && resourceKnown()) {
			topUsage.appendChild(ofModule('resources', resourceDetail('usage-detail')));
		}
		// 상태 칸이 있으므로 AI 사용량을 못 받아도 띠는 보인다.
		topUsage.hidden = !state.snapshot;
		sizeTopUsage();
		const detail = topUsage.querySelector('.usage-detail');
		if (detail && opened && detail.dataset.kind === opened.dataset.kind) {
			detail.scrollTop = scroll;
		}
		const again = stat && stats.querySelector('[data-stat="' + stat + '"]');
		if (again) {
			again.focus({ preventScroll: true });
		}
	}

	/*
	 * 맨 위 띠 앞쪽의 상태 칸 (PC 의 맨 위 상태 띠와 같다): 일하는 세션 · 답을 기다리는 질문 · 띄워 둔 에이전트 프로세스 ·
	 * 세션 버스 · 멈춘 일(있을 때만). 칸마다 이름표가 있어 길게 누르면(마우스는 올리면) 무엇인지 보인다.
	 */
	function topStats() {
		const box = el('div', 'top-stats');
		const snapshot = state.snapshot;
		if (!snapshot) {
			return box;
		}
		const sessions = snapshot.sessions || [];
		const busy = sessions.filter(session => session.state === 'busy').length;
		const questions = (snapshot.questions || []).length;
		const stalled = sessions.filter(session => session.stalled);
		box.appendChild(topStat('busy', 'activity', busy,
			(busy ? '일하는 중인 세션 ' + busy + '개' : '일하는 중인 세션 없음') + ' · 눌러서 관리 화면 보기', busy ? 'busy' : '', () => showManage(false)));
		box.appendChild(topStat('questions', 'question', questions,
			questions ? '답을 기다리는 질문 ' + questions + '개 · 눌러서 관리 화면에서 답하기' : '답을 기다리는 질문 없음 · 눌러서 관리 화면 보기', questions ? 'waiting' : '', () => showManage(true)));
		// 옛 PC 는 프로세스 수·버스 상태를 보내지 않는다. 그때는 칸을 뺀다.
		if (typeof snapshot.live === 'number') {
			box.appendChild(topStat('live', 'cpu', snapshot.live, '띄워 둔 에이전트 프로세스 ' + snapshot.live + '개 (최대 ' + (snapshot.maxLive || 256) + '개)'));
		}
		if (resourceKnown()) {
			box.appendChild(resourceStat());
			if (!resources.timer && !resources.asking) { pollResources(); }
		}
		if (snapshot.bus) {
			const external = (snapshot.external || []).length;
			box.appendChild(ofModule('bus', topStat('bus', 'radio', '', snapshot.bus.running
				? '세션 버스 연결됨 · 다른 앱의 세션 ' + external + '개와 메시지를 주고받을 수 있습니다'
				: '세션 버스 꺼짐' + (snapshot.bus.error ? ' · 오류가 났습니다. 자세한 내용은 PC 에서 봅니다' : ''), snapshot.bus.running ? 'ok' : 'off')));
		}
		if (stalled.length) {
			const waiting = stalled.filter(session => session.limitResumeAt && session.limitResumeAt > Date.now());
			const next = waiting.length ? Math.min.apply(null, waiting.map(session => session.limitResumeAt)) : 0;
			box.appendChild(ofModule('resume', topStat('stalled', 'alarm', stalled.length,
				'멈춘 일 깨우기 · 끝나지 않은 일감을 든 채 멈춘 세션 ' + stalled.length + '개가 하던 일을 이어서 합니다'
				+ (next ? '. 사용 한도로 멈춘 세션은 ' + clockText(next) + '쯤 한도가 풀리면 알아서 이어서 합니다. 그 전에 깨우면 다시 한도에 걸릴 수 있습니다' : ''),
				'warn', node => resumeStalled(node))));
		}
		return box;
	}

	/** 상태 칸 하나: 그림과 숫자. 누르는 동작이 있으면 단추가 된다. */
	function topStat(id, icon, value, label, tone, onClick) {
		const className = 'top-stat' + (tone ? ' ' + tone : '');
		const node = onClick ? button(className, '', () => onClick(node)) : el('span', className);
		node.dataset.stat = id;
		if (value === 0 || id === 'bus' && tone === 'ok') {
			node.classList.add('quiet');
		}
		if (!onClick) {
			// 단추가 아니어도 키보드(넓은 화면)로 닿아 이름표를 볼 수 있게
			node.tabIndex = 0;
		}
		node.appendChild(svgIcon(icon));
		if (value !== '') {
			node.appendChild(el('span', 'top-stat-value', String(value)));
		}
		return tip(node, label);
	}

	/** 관리 화면으로 간다. 이미 관리 화면이고 inbox 면 질문함이 보이게 올린다. */
	function showManage(inbox) {
		const hash = location.hash || '#/';
		if (hash !== '#/' && hash !== '#') {
			location.hash = '#/';
		} else if (inbox && manage) {
			manage.checkSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}
	// 1분마다 다시 그린다 (남은 시간·초기화 지남 — PC 띠와 같다).
	setInterval(drawTopUsage, 60000);

	// ---- 관리 화면: 확인할 것과 일감 카드 ----
	// 카드의 내용과 카드 안 세션의 순서는 PC(common/taskBoard.ts)가 정해 보낸다. 여기서는 정렬·거르기·검색만 PC 와 같은 규칙으로 한다.
	const BOARD_FILTERS = [['all', '전체'], ['doing', '진행'], ['review', '검토']];
	const BOARD_SORTS = { created: '만든 순서', recent: '최근 활동순', name: '이름순', progress: '진행률순' };
	const BOARD_ROLES = { main: '담당', helper: '도우미', member: '함께', reviewer: '리뷰어' };
	/** 카드에 한 번에 보이는 세션 줄 수. 넘으면 접고, 답이나 확인이 필요한 세션은 접어도 보인다. */
	const BOARD_ROWS = 4;
	/** 넓은 화면 카드 사이 간격(px). 세로 간격은 카드가 차지할 줄 수에 더한다 (packCards). */
	const BOARD_GAP = 10;
	const BOARD_SORT_KEY = 'ensemble.taskBoard.order';
	const OLD_PC = 'PC 앙상블을 업데이트하면 쓸 수 있습니다.';
	const boardView = { sort: 'created', filter: 'all', query: '', open: new Set() };
	try {
		const saved = localStorage.getItem(BOARD_SORT_KEY);
		if (Object.keys(BOARD_SORTS).includes(saved)) boardView.sort = saved;
	} catch { /* 저장소가 없으면 기본 순서 */ }

	/** 확인했다고 치운 실패 보고. */
	const SEEN_FAILURES_KEY = 'ensemble.failures.seen';
	const seenFailures = new Set();
	try {
		for (const id of JSON.parse(localStorage.getItem(SEEN_FAILURES_KEY) || '[]')) seenFailures.add(id);
	} catch { /* 처음부터 모은다 */ }

	/** 일감 카드. 일감 카드를 모르는 옛 PC(0.2.51 이하)면 null. */
	function boardCards() {
		const board = state.snapshot && state.snapshot.board;
		return Array.isArray(board) ? board : null;
	}

	/** 새 요청이 실패한 까닭. 옛 PC 는 요청을 몰라 거절하므로 업데이트하라고 알린다. */
	function requestError(error, fallback) {
		if (error instanceof NetworkError) {
			return 'PC에 닿지 않아 보내지 못했습니다.';
		}
		return !boardCards() ? OLD_PC : (error.message || fallback);
	}

	// 세션 탭의 순서와 구분. PC 대화 목록(renderer/src/lib/sessionListSort.ts)과 같은 규칙이다.
	const boardNames = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
	function boardSections(sessions, sort, grouping) {
		const ranks = { busy: 1, awake: 2, error: 3, idle: 4 };
		const rank = s => s.pendingQuestions > 0 ? 0 : ranks[s.state] ?? 5;
		const sorted = sessions.slice().sort((a, b) => {
			if (sort === 'priority') return rank(a) - rank(b) || a.order - b.order;
			const primary = sort === 'name' ? boardNames.compare(a.name, b.name)
				: sort === 'created' ? (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id)
				: sort === 'closed' ? (b.lastClosedAt || 0) - (a.lastClosedAt || 0) : 0;
			return primary || b.lastActivityAt - a.lastActivityAt || boardNames.compare(a.name, b.name) || a.id.localeCompare(b.id);
		});
		const sections = new Map();
		const add = (id, name) => sections.set(id, { id, name, items: [] });
		if (grouping === 'kind') {
			add('claude', 'Claude');
			add('codex', '코덱스');
			add('helper', '도우미');
		}
		add('', '');
		for (const session of sorted) {
			const key = grouping === 'kind' ? (isHelperSession(session) ? 'helper' : session.kind) : '';
			(sections.get(key) || sections.get('')).items.push(session);
		}
		return [...sections.values()].filter(section => section.items.length);
	}

	/** 만든 순서에서는 카드가 자리를 지킨다. 다른 순서에서는 답을 기다리는 카드를 맨 앞에 두고, 나머지는 고른 순서로 (PC 의 sortTaskBoard). */
	function sortTaskBoard(cards, sort) {
		const by = {
			recent: (a, b) => b.updatedAt - a.updatedAt,
			created: (a, b) => a.createdAt - b.createdAt,
			name: (a, b) => a.title.localeCompare(b.title, 'ko'),
			progress: (a, b) => (b.progress ?? -1) - (a.progress ?? -1) || b.updatedAt - a.updatedAt,
		};
		const waiting = card => Number(sort !== 'created' && card.questions > 0);
		return cards.slice().sort((a, b) => waiting(b) - waiting(a) || by[sort](a, b) || a.id.localeCompare(b.id));
	}

	/** 카드가 거르기에 드는지. 예정·보류·준비 중은 진행으로 본다 (PC 의 inTaskBoardFilter). */
	function inTaskBoardFilter(card, filter) {
		return filter === 'all' || (filter === 'review') === (card.status === 'review');
	}

	/** 카드가 검색어에 맞는지: 일감 키·이름·폴더·세션 이름·하는 일 (PC 의 matchesTaskBoard). */
	function matchesTaskBoard(card, query) {
		const text = [card.issueKey, card.title, card.folder, ...card.queuedHelpers, ...card.sessions.flatMap(session => [session.name, session.doing])].join('\n').toLowerCase();
		return query.toLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word));
	}

	function renderManage() {
		cardSizes?.disconnect();
		root.textContent = '';
		root.appendChild(homeHeader('#/'));
		root.appendChild(tabs('#/'));
		root.appendChild(offlineBanner());
		const main = el('main', 'list manage');

		// 확인할 것: 답할 질문과 문제. 없으면 묶음을 보이지 않는다.
		const checkSection = el('section', 'section check-section');
		const checkTitle = el('h3', 'section-title');
		const inbox = el('div', 'check-list');
		inbox.setAttribute('aria-live', 'polite');
		const problems = el('div', 'check-list');
		const checks = el('div', 'check-cols');
		checks.append(inbox, problems);
		checkSection.append(checkTitle, checks);

		const boardSection = el('section', 'section board-section');
		const boardHead = el('div', 'section-head');
		const boardTitle = el('h3', 'section-title');
		const pickAll = button('link-button', '', () => toggleAll());
		const cleanup = ofModule('data-cleanup', iconButton('broom', '테스트 데이터 정리 · 앙상블 세션들이 만든 시험 자료와 부산물을 조사해 물어보고 지웁니다', () => startCleanup(cleanup)));
		boardHead.append(boardTitle, pickAll, cleanup);
		const tools = el('div', 'board-tools');
		const stats = el('div', 'stats');
		stats.setAttribute('role', 'toolbar');
		stats.setAttribute('aria-label', '일감 거르기');
		const search = el('input', 'report-search-input');
		search.type = 'search';
		search.placeholder = '일감·세션 검색';
		search.setAttribute('aria-label', '일감 이름·키, 세션, 하는 일로 검색');
		search.value = boardView.query;
		search.addEventListener('input', () => {
			boardView.query = search.value;
			drawBoard();
			cards.scrollTop = 0;
		});
		const sort = el('select', 'notify-select');
		sort.setAttribute('aria-label', '일감 정렬');
		for (const [id, name] of Object.entries(BOARD_SORTS)) sort.add(new Option(name, id));
		sort.value = boardView.sort;
		sort.addEventListener('change', () => {
			boardView.sort = sort.value;
			try { localStorage.setItem(BOARD_SORT_KEY, sort.value); } catch { /* 이번 실행에만 적용 */ }
			drawBoard();
			cards.scrollTop = 0;
		});
		tools.append(stats, search, sort);
		const cards = el('div', 'board-list pane');
		boardSection.append(boardHead, tools, cards);

		const reportSection = el('section', 'section reports-section');
		const reportHead = el('div', 'section-head');
		reportHead.appendChild(el('h3', 'section-title', '최근 보고'));
		const all = el('a', 'link-button', '모두 보기');
		all.href = '#/reports';
		reportHead.appendChild(all);
		const reports = el('div', 'reports pane');
		reportSection.append(reportHead, reports);

		// 휴대폰에서는 확인할 것 → 일감 → 보고 순으로 한 줄로 쌓이고,
		// 넓은 화면에서는 확인할 것 아래 왼쪽에 일감, 오른쪽에 보고가 나란히 놓인다.
		// 태블릿처럼 높이도 넉넉하면 확인할 것은 내용만큼 늘어나고, 일감과 보고는 저마다 정한 높이 안에서 따로 넘긴다 (CSS 의 .pane).
		const columns = el('div', 'manage-cols');
		columns.append(boardSection, reportSection);
		main.append(checkSection, columns);
		root.appendChild(main);
		const command = buildCommand();
		root.appendChild(command.box);
		manage = { main, checkSection, checkTitle, inbox, problems, boardTitle, pickAll, cleanup, tools, stats, cards, reports, columns, command, questionNodes: new Map(), cardNodes: new Map(), steadyAt: 0 };
		inbox.addEventListener('click', event => {
			if (Date.now() < manage.steadyAt && event.target.closest('.option, .pick, .qsend')) { // 방금 카드가 움직였다 (holdPlace)
				event.preventDefault();
				event.stopPropagation();
			}
		}, true);
		updateManage();
	}

	function updateManage() {
		if (!manage) {
			return;
		}
		const snapshot = state.snapshot;
		if (!snapshot) {
			manage.checkSection.hidden = true;
			manage.boardTitle.textContent = '일감';
			manage.tools.hidden = manage.pickAll.hidden = manage.cleanup.hidden = true;
			manage.cards.replaceChildren(el('p', 'boot', '일감을 불러오는 중…'));
			return;
		}
		const main = manage.main;
		const keepPlace = holdPlace();
		const known = new Set(snapshot.sessions.filter(canAssign).map(session => session.id).concat((snapshot.external || []).map(session => session.id)));
		state.selected.forEach(id => {
			if (!known.has(id)) {
				state.selected.delete(id);
			}
		});
		keepPicked();
		settleTarget();
		if (state.planOverride && !canAssign(sessionOf(state.planOverride))) {
			state.planOverride = undefined;
		}
		if (state.plan && state.plan.sessionId && !canAssign(sessionOf(state.plan.sessionId))) {
			state.plan = null;
		}
		const titles = root.querySelector('.bar .bar-titles');
		if (titles && snapshot.computer) {
			if (root.querySelector('.bar .bar-brand')) {
				// 휴대폰: 아이콘 옆 제목이 PC 이름이다.
				titles.querySelector('.bar-title').textContent = snapshot.computer;
			} else {
				const sub = titles.querySelector('.bar-sub') || titles.appendChild(el('div', 'bar-sub'));
				sub.textContent = snapshot.computer;
			}
		}
		drawChecks();
		drawBoard();
		drawRecentReports();
		updateTarget();
		keepPlace();
	}

	/**
	 * 관리 화면을 고쳐 그려도 보던 카드가 제자리에 있게 한다. 돌려준 함수를 그린 뒤에 부른다.
	 * 질문은 누르는 즉시 답이 가므로, 되돌리지 못하고 카드가 움직였으면 잠깐 누름을 받지 않는다. 다른 질문에 답이 가지 않게 한다.
	 * 칸이 따로 넘어가는 화면에서 맨 위를 보고 있었으면 맨 위에 둔다. 새로 온 질문과 방금 바뀐 일감·보고가 위로 숨지 않는다. 보던 질문이나 쓰던 검색 칸이 있으면 그것을 지킨다.
	 */
	function holdPlace() {
		const { main, inbox, problems, cards, reports, columns, tools } = manage;
		// 일감 칸이 따로 넘어가면 칸 안의 자리와 화면의 자리를 따로 지킨다.
		const apart = getComputedStyle(cards).overflowY === 'auto';
		const asked = new Set(inbox.children);
		const spots = (box, nodes, rest) => {
			const top = box.scrollTop;
			const { top: from, bottom: to } = box.getBoundingClientRect();
			const placed = nodes.map(node => ({ node, box: node.getBoundingClientRect() }))
				.filter(({ box }) => box.height && box.bottom > from && box.top < to).map(({ node, box }) => ({ node, y: box.top - from }));
			const moved = ({ node, y }) => node.getBoundingClientRect().top - box.getBoundingClientRect().top - y;
			return () => {
				box.scrollTop = top;
				const kept = placed.filter(({ node }) => node.isConnected);
				if (kept.length && (top || !rest(kept[0].node))) {
					box.scrollTop += moved(kept[0]);
				}
				return { kept, moved };
			};
		};
		// 보고는 다시 그릴 때마다 새로 만들므로 번호로 찾는다.
		const reportsTop = reports.scrollTop;
		const reportY = node => node.getBoundingClientRect().top - reports.getBoundingClientRect().top;
		const read = apart && reportsTop > 0 && [...reports.children].find(node => node.dataset.reportId && reportY(node) + node.offsetHeight > 0);
		const readY = read && reportY(read);
		const keepPage = spots(main, [...inbox.children, ...problems.children, ...(apart ? [columns] : cards.children)], node => node === columns && !tools.contains(document.activeElement));
		const keepCards = apart && spots(cards, [...cards.children], () => true);
		return () => {
			const { kept, moved } = keepPage();
			if (keepCards) {
				keepCards();
				reports.scrollTop = reportsTop;
				const same = read && [...reports.children].find(node => node.dataset.reportId === read.dataset.reportId);
				if (same) {
					reports.scrollTop += reportY(same) - readY;
				}
			}
			// 일감·보고를 누르려던 자리에 새 질문이 들어온 때도 막는다.
			const came = [...inbox.children].some(node => !asked.has(node));
			if (kept.some(item => Math.abs(moved(item)) > 8 && (came || item.node === columns || inbox.contains(item.node)))) {
				manage.steadyAt = Date.now() + 500;
			}
		};
	}

	// -- 확인할 것 --

	/** 사용자가 멈춘 차례의 보고 글. 실패가 아니다. */
	const INTERRUPTED = '중단했습니다.';
	/** 일감이 없는 세션의 실패는 이 시간 안의 것만 보인다. */
	const LOOSE_FAILURE_MS = 24 * 3600000;

	/** 지난 실패인지: 그 뒤 같은 세션이 같은 일감에서 다른 차례를 마쳤다. 그 보고는 알리지 않는 기록일 수 있어 목록에는 없다 (PC 의 isOpenFailure). */
	function pastFailure(report, session, card) {
		if (report.issueKey && session.issueKey !== report.issueKey) {
			return !!(card && card.reported); // 다른 일감으로 옮겨 갔으면 그 일감의 마지막 소식으로 가른다
		}
		const work = session.work;
		return !!work && !!work.reportId && work.reportId !== report.id && (work.reportAt || 0) > report.ts;
	}

	/** 지금 확인할 문제: 한도·오류로 멈춘 세션, 끝내지 못했다는 보고. 다시 일하고 있거나 그 뒤에 끝냈으면 뺀다. */
	function problemsNow() {
		const snapshot = state.snapshot;
		if (!snapshot) {
			return [];
		}
		const cards = boardCards();
		const cardOf = id => (cards || []).find(card => card.sessions.some(session => session.id === id));
		const reports = snapshot.reports || [];
		const list = [];
		const add = (session, kind, text, report, card = cardOf(session.id)) => {
			const issueKey = card ? card.issueKey : session.issueKey;
			list.push({ id: kind === 'failed' ? report.id : session.id, kind, text, report, sessionId: session.id, issueKey, title: card ? card.title : session.name, name: session.name, at: session.limitResumeAt });
		};
		for (const session of sessionsInOrder()) {
			if (!session.stalled && session.state !== 'error') {
				continue;
			}
			const failed = reports.find(report => report.sessionId === session.id && report.kind === 'failed');
			const reason = session.errorMessage || (failed && failed.text) || '';
			add(session, !session.stalled ? 'error' : session.limitResumeAt ? 'limit' : 'stalled', session.stalled && session.limitResumeAt
				? '사용 한도로 멈춤 · ' + (session.limitResumeAt > Date.now() ? resumeClock(session.limitResumeAt) + '쯤 한도가 풀리면 알아서 이어 함' : '한도가 풀려 곧 이어 함')
				: (session.state === 'error' ? '오류로 멈춤' : '끝내지 못하고 멈춤') + (reason ? ' · ' + reason : ''), failed);
		}
		const stopped = new Set(list.map(item => item.sessionId));
		const judged = new Set();
		for (const report of reports) { // 새것부터: 일감(없으면 세션)마다 마지막 보고 하나만 본다
			const author = report.sessionId && sessionOf(report.sessionId);
			const owner = report.issueKey || author && author.issueKey || report.sessionId;
			if ((report.kind !== 'failed' && report.kind !== 'done' && report.kind !== 'progress') || !owner || judged.has(owner)) {
				continue;
			}
			judged.add(owner);
			const card = cards && cards.find(item => item.issueKey ? item.issueKey === owner : item.mainId === owner);
			// 실패한 세션이 지워졌으면 지금 담당이 이어받는다.
			const session = author || card && sessionOf(card.mainId);
			if (report.kind !== 'failed' || report.text === INTERRUPTED || !session || stopped.has(session.id) || seenFailures.has(report.id) || pastFailure(report, session, card)) {
				continue;
			}
			const settled = card ? card.stalled || card.working || card.questions || card.status === 'review'
				: session.state === 'busy' || cards && !!report.issueKey || report.ts < Date.now() - LOOSE_FAILURE_MS;
			if (!settled) {
				add(session, 'failed', '끝내지 못했다는 보고 · ' + report.text, report, card || undefined);
			}
		}
		return list;
	}

	/** 다시 이어 하는 때. 오늘이 아니면 날짜도 적는다. */
	function resumeClock(at) {
		return new Date(at).toDateString() === new Date().toDateString() ? clockText(at) : usageClock(at);
	}

	function drawChecks() {
		const questions = drawInbox();
		const problems = problemsNow();
		const look = JSON.stringify(problems.map(item => [item.id, item.kind, item.text, item.title, item.issueKey]));
		if (manage.problems.dataset.look !== look) {
			manage.problems.dataset.look = look;
			manage.problems.replaceChildren(...problems.map(problemItem));
		}
		manage.inbox.hidden = !questions;
		manage.problems.hidden = !problems.length;
		manage.checkSection.hidden = !questions && !problems.length;
		manage.checkTitle.textContent = '확인할 것 ' + (questions + problems.length);
	}

	/** 문제 하나: 어느 일감의 무엇이 문제인지 한 줄, 그 자리에서 이어서 하기와 대화 열기. */
	function problemItem(item) {
		const node = el('div', 'problem ' + item.kind);
		node.appendChild(svgIcon(item.kind === 'limit' ? 'clock' : 'alarm'));
		const body = el('a', 'problem-body');
		body.href = item.report && item.kind === 'failed' ? '#/r/' + item.report.id : '#/s/' + item.sessionId;
		const top = el('div', 'problem-top');
		if (item.issueKey) {
			top.appendChild(el('span', 'chip issue', item.issueKey));
		}
		top.appendChild(el('span', 'problem-title', item.title));
		if (item.name !== item.title) {
			top.appendChild(el('span', 'problem-who', item.name));
		}
		body.appendChild(top);
		body.appendChild(el('div', 'problem-text', item.text));
		node.appendChild(body);
		const actions = el('div', 'problem-actions');
		if (item.kind === 'limit' || item.kind === 'stalled') {
			const wake = ofModule('resume', iconButton('work', '이어서 하기 · 이 일만 이어서 합니다', () => resumeProblem(item, wake)));
			actions.appendChild(wake);
		} else if (item.kind === 'failed' && item.issueKey) {
			const card = (boardCards() || []).find(other => other.issueKey === item.issueKey);
			if (!card || canHurryTask(card)) {
				actions.appendChild(ofModule('task-push', iconButton('work', '이어서 하기 · 남은 작업을 마치도록 요청합니다', () => finishTaskFromPhone({ issueKey: item.issueKey, title: item.title, progress: card && card.progress }))));
			}
		}
		actions.appendChild(iconButton('message', '담당 대화 열기', () => { location.hash = '#/s/' + item.sessionId; }));
		if (item.kind === 'failed') {
			actions.appendChild(iconButton('step', '확인함 · 이 목록에서 치웁니다', () => {
				seenFailures.add(item.id);
				try { localStorage.setItem(SEEN_FAILURES_KEY, JSON.stringify([...seenFailures].slice(-100))); } catch { /* 이번 실행에만 기억 */ }
				updateManage();
				drawRail();
			}));
		}
		node.appendChild(actions);
		return node;
	}

	/** 멈춘 일 하나만 이어서 하게 한다. 한도가 아직 안 풀렸으면 먼저 묻는다. */
	async function resumeProblem(item, trigger) {
		if (item.at > Date.now() && !await ask('지금 이어서 할까요?', (item.issueKey ? item.issueKey + ' ' : '') + item.title + '\n\n한도가 풀리기 전에 이어서 하면 다시 한도에 걸릴 수 있습니다.', '이어서 하기')) {
			return;
		}
		return resumeStalled(trigger, item.sessionId);
	}

	/** 멈춘 일을 이어서 하게 한다. sessionId 를 주지 않으면 모두 깨운다. */
	async function resumeStalled(trigger, sessionId) {
		if (trigger) {
			trigger.disabled = true;
		}
		try {
			const result = await (sessionId ? api('/api/resume-session', { sessionId }) : api('/api/resume-stalled', {}));
			if (!result.resumed.length && !result.failed.length) {
				toast('깨울 멈춘 일이 없습니다.');
			} else if (result.failed.length) {
				toast(result.resumed.length + '개 깨움, ' + result.failed.length + '개 실패: ' + result.failed.map(item => item.name + '(' + item.error + ')').join(', '));
			} else {
				toast('멈춘 일 ' + result.resumed.length + '개를 이어서 합니다: ' + result.resumed.join(', '));
			}
			loadSnapshot().catch(() => undefined);
		} catch (error) {
			const old = sessionId && /쓸 수 없는 기능/.test(error.message); // 하나만 깨우기를 모르는 옛 PC
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 깨우지 못했습니다.' : old ? OLD_PC + ' 지금은 맨 위의 멈춘 일 단추로 모두 이어서 할 수 있습니다.' : (error.message || '깨우지 못했습니다.'));
		} finally {
			if (trigger) {
				trigger.disabled = false;
			}
		}
	}

	/** 답한 질문을 들고 있는 관리 화면 자료에서 뺀다. 대화 화면에서 답하고 관리 화면으로 돌아와도 남아 있지 않다. */
	function forgetQuestion(entryId) {
		if (state.snapshot && Array.isArray(state.snapshot.questions)) {
			state.snapshot.questions = state.snapshot.questions.filter(question => question.entry.id !== entryId);
			drawTopUsage(); // 맨 위 띠의 질문 수도 바로 줄인다
		}
	}

	/**
	 * 같은 세션의 질문 카드가 더 있으면, 모두 답해야 넘어간다고 알린다 (PC 와 같은 글).
	 * cards 는 PC 가 준다: 답하면 바로 넘어가는 카드(권한 요청·질문 도구)와 하나만 답해도 넘기는 옛 PC 에는 없다.
	 * 카드를 다시 만들지 않고 글만 바꾼다. 펼친 앞말·그림·치던 칸이 그대로 있다.
	 */
	function drawWaitNote(node) {
		const line = node.querySelector(':scope > .card-wait');
		const { cards, answered } = ((state.snapshot && state.snapshot.questions) || []).find(question => question.entry.id === node.dataset.question) || {};
		if (line) {
			line.textContent = !cards ? '' : cards > 1 ? '이 세션의 질문 카드 ' + cards + '장에 모두 답하면 이어서 진행합니다' : answered ? '먼저 답한 카드 ' + answered + '장과 함께 넘깁니다' : '';
			line.hidden = !line.textContent;
		}
	}

	/** 질문 카드는 내용이 그대로면 답할 때까지 그대로 둔다. 바뀌어 다시 만들어도 고르다 만 답은 남는다 (answerDraft). */
	function drawInbox() {
		const questions = state.snapshot.questions || [];
		const nodes = manage.questionNodes;
		const seen = new Set(questions.map(question => question.entry.id));
		// 사라진 카드를 먼저 치운다. 나중에 치우면 남은 카드를 옮겨 꽂게 되어 치던 칸의 초점이 빠진다 (자판이 내려간다).
		nodes.forEach(({ node }, id) => {
			if (!seen.has(id)) {
				node.remove();
				nodes.delete(id);
			}
		});
		let previous = null;
		for (const question of questions) {
			const look = JSON.stringify([question.sessionName, question.entry]);
			const old = nodes.get(question.entry.id);
			let node = old && old.node;
			// 직접 답을 치는 중이면 자판이 내려가지 않게 다음 소식 때 바꾼다.
			if (!node || old.look !== look && !node.querySelector('input:focus')) {
				if (node) {
					node.remove();
				}
				node = questionNode(question.entry, {
					sessionId: question.sessionId,
					sessionName: question.sessionName,
					answered: () => {
						const keepPlace = holdPlace();
						nodes.get(question.entry.id)?.node.remove();
						nodes.delete(question.entry.id);
						keepPlace();
						toast(question.sessionName + '에 답했습니다.');
						loadSnapshot().catch(() => undefined);
					},
				});
				nodes.set(question.entry.id, { node, look });
			}
			drawWaitNote(node);
			const expected = previous ? previous.nextSibling : manage.inbox.firstChild;
			if (node !== expected) {
				manage.inbox.insertBefore(node, expected);
			}
			previous = node;
		}
		return questions.length;
	}

	// -- 일감 카드 --

	function boardStatusLabel(status) {
		return status === 'starting' ? '준비 중' : taskStatusLabel(status);
	}

	/** 거르기와 검색에 드는 카드. */
	function shownCards() {
		return sortTaskBoard(boardCards() || [], boardView.sort).filter(card => inTaskBoardFilter(card, boardView.filter) && matchesTaskBoard(card, boardView.query));
	}

	function drawBoard() {
		if (!manage || !state.snapshot) {
			return;
		}
		const board = boardCards();
		const shown = shownCards();
		const pickable = pickAllCards();
		manage.tools.hidden = manage.cleanup.hidden = !board;
		manage.boardTitle.textContent = !board ? '일감' : '일감 ' + (shown.length === board.length ? board.length : shown.length + ' / ' + board.length);
		manage.pickAll.hidden = !pickable.length;
		manage.pickAll.textContent = pickable.length && pickable.every(card => state.picked.has(card.id)) ? '고른 것 풀기' : '모두 고르기';
		if (!board) {
			const note = el('div', 'section-empty board-old');
			note.appendChild(el('p', null, 'PC 앙상블을 업데이트하면 여기에 일감 카드가 나옵니다. 그동안은 일감 탭에서 봅니다.'));
			const open = el('a', 'secondary board-old-link', '일감 탭 열기');
			open.href = '#/tasks';
			note.appendChild(open);
			manage.cards.replaceChildren(note);
			packCards();
			return;
		}
		manage.stats.replaceChildren(...BOARD_FILTERS.map(([id, label]) => {
			const chip = button('stat ' + (id === 'all' ? '' : id) + (boardView.filter === id ? ' on' : ''), '', () => {
				boardView.filter = id;
				drawBoard();
				manage.cards.scrollTop = 0;
			});
			chip.setAttribute('aria-pressed', String(boardView.filter === id));
			chip.append(el('span', 'stat-count', String(board.filter(card => inTaskBoardFilter(card, id)).length)), el('span', 'stat-label', label));
			return chip;
		}));
		if (!shown.length) {
			manage.cards.replaceChildren(el('p', 'section-empty', !board.length ? '하고 있는 일감이 없습니다. 아래에 할 일을 적으면 시작합니다.'
				: boardView.query.trim() ? '검색 결과가 없습니다.' : boardView.filter === 'review' ? '검토할 일감이 없습니다.' : '진행 중인 일감이 없습니다.'));
			packCards();
			return;
		}
		// 바뀐 카드만 새로 만든다. 누르는 중인 다른 카드의 단추와 키보드 포커스가 그대로 남는다.
		const minute = Math.floor(Date.now() / 60000);
		const nodes = shown.map(card => {
			const report = progressReport(card);
			const look = JSON.stringify([card, state.picked.has(card.id), boardView.open.has(card.id), report && report.id, minute]);
			const old = manage.cardNodes.get(card.id);
			if (old && old.look === look) {
				return old.node;
			}
			const node = boardCard(card, report);
			if (old) {
				node.style.gridRowEnd = old.node.style.gridRowEnd; // 높이를 다시 재기 전에 목록이 줄어 스크롤이 튀지 않게
				const act = old.node.contains(document.activeElement) ? document.activeElement.dataset.act : '';
				old.node.replaceWith(node);
				cardSizes?.unobserve(old.node);
				if (act) {
					[...node.querySelectorAll('[data-act]')].find(item => item.dataset.act === act)?.focus({ preventScroll: true });
				}
			}
			cardSizes?.observe(node);
			manage.cardNodes.set(card.id, { look, node });
			return node;
		});
		const ids = new Set(board.map(card => card.id));
		for (const [id, { node }] of manage.cardNodes) {
			if (!ids.has(id)) {
				cardSizes?.unobserve(node);
				manage.cardNodes.delete(id);
			}
		}
		if (nodes.length !== manage.cards.childNodes.length || nodes.some((node, index) => node !== manage.cards.childNodes[index])) {
			manage.cards.replaceChildren(...nodes);
		}
		packCards();
	}

	/** 화면을 돌리거나 단추 글이 늘어 카드 높이가 바뀌면 다시 채운다. */
	const cardSizes = window.ResizeObserver ? new ResizeObserver(() => packCards()) : null;

	/** 넓은 화면에서 카드 높이가 제각각이라 생기는 빈 자리를 다음 카드가 채우게, 카드마다 차지할 줄 수를 높이로 정한다. */
	function packCards() {
		if (!manage) {
			return;
		}
		const nodes = [...manage.cards.querySelectorAll('.board-card')];
		manage.cards.classList.toggle('packed', isWide() && nodes.length > 0);
		const heights = isWide() ? nodes.map(node => node.offsetHeight) : [];
		nodes.forEach((node, index) => {
			const rows = heights[index] ? 'span ' + (heights[index] + BOARD_GAP) : '';
			if (node.style.gridRowEnd !== rows) {
				node.style.gridRowEnd = rows;
			}
		});
	}

	/** 카드를 연 누름 뒤 이 시간 안에 같은 자리를 또 누르면 이어 누른 것으로 본다. */
	const BOARD_TAP_GUARD_MS = 500;

	/**
	 * 화면이 바뀐 직후 같은 자리를 이어 눌러 질문에 답하거나 권한을 허용하지 않게 한다. 세 번 넘게 이어 눌러도 막는다.
	 * 타이머가 아니라 누른 시각(timeStamp)으로 가른다. 대화를 그리느라 늦게 처리돼도 같다.
	 */
	function guardBoardTap(event) {
		if (!event.detail) return;
		const { clientX, clientY } = event;
		let last = event.timeStamp;
		const guard = next => {
			if (next.timeStamp - last > BOARD_TAP_GUARD_MS) {
				window.removeEventListener('click', guard, true);
			} else if (next.detail && Math.hypot(next.clientX - clientX, next.clientY - clientY) <= 24) {
				last = next.timeStamp;
				next.preventDefault();
				next.stopPropagation();
			}
		};
		window.addEventListener('click', guard, true);
	}

	/** 빈 곳을 누르기 시작한 카드의 ID. 일하는 카드는 누르는 사이에도 새로 그려지므로 카드 노드에 두지 않는다. */
	let boardPress = '';

	/** 글을 치던 중이라 화면 자판이 올라와 있는지. 이때 빈 곳을 누르면 자판만 내린다. */
	function typing() {
		return !!document.activeElement?.matches('textarea, input:not([type=checkbox])') && (window.visualViewport?.height ?? window.innerHeight) < screen.height * 0.75;
	}

	/** 일감 하나: 진행률과 지금 하는 일이 먼저, 자잘한 정보와 단추는 뒤에. */
	function boardCard(card, report) {
		const key = card.issueKey;
		const phase = card.questions ? 'waiting' : card.stalled ? 'stalled' : card.working ? 'busy' : '';
		const node = el('article', 'board-card ' + phase + (card.status === 'review' ? ' review' : '') + (state.picked.has(card.id) ? ' selected' : ''));
		const act = (name, item) => {
			item.dataset.act = name;
			return item;
		};
		const top = el('div', 'task-top');
		if (canInstruct(card)) {
			const pick = el('label', 'pick');
			const check = act('pick', el('input'));
			check.type = 'checkbox';
			check.checked = state.picked.has(card.id);
			check.setAttribute('aria-label', card.title + (isReview(card) ? ' 담당에게 검토 피드백을 보내려고 고르기' : ' 담당을 지시 대상으로 고르기'));
			check.addEventListener('change', () => pickCard(card, check.checked));
			pick.appendChild(check);
			top.appendChild(pick);
		}
		if (key) {
			top.appendChild(el('span', 'chip issue', key));
		}
		top.appendChild(el('span', 'pill task-status ' + card.status, boardStatusLabel(card.status)));
		if (card.questions) {
			top.appendChild(el('span', 'badge', '답 필요 ' + card.questions));
		} else if (card.stalled) {
			top.appendChild(el('span', 'badge stalled', '멈춤'));
		}
		top.appendChild(tip(el('span', 'task-time', ago(card.updatedAt)), '마지막 활동 ' + ago(card.updatedAt)));
		node.appendChild(top);

		const title = act('title', el('a', 'board-title'));
		const detail = key && '#/t/' + encodeURIComponent(key);
		const destination = card.mainId ? '#/s/' + card.mainId : detail;
		if (destination) title.href = destination;
		// 단추에서 누르기 시작해 밖에서 놓은 경우와 세션·보고 링크는 카드 이동에서 제외한다.
		const blank = target => !target.closest('a, button, label, input');
		node.addEventListener('pointerdown', event => { boardPress = blank(event.target) && !typing() ? card.id : ''; }, true);
		node.addEventListener('pointercancel', () => { boardPress = ''; });
		node.addEventListener('click', event => {
			if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
			if (event.target.closest('.board-title, .board-row, .board-report')) {
				guardBoardTap(event);
			} else if (boardPress === card.id && blank(event.target) && destination) {
				guardBoardTap(event);
				location.hash = destination;
			}
		});
		title.append(el('span', 'task-title', card.title), svgIcon('chevron'));
		node.appendChild(title);
		if (typeof card.progress === 'number') {
			node.appendChild(progressBar(card.progress, card.progress === 100));
		}

		const rows = el('div', 'board-rows');
		const open = boardView.open.has(card.id);
		const many = card.sessions.length > BOARD_ROWS;
		const shown = !many || open ? card.sessions
			: card.sessions.filter((session, index) => index < BOARD_ROWS - 1 || session.questions || session.stalled);
		shown.forEach(session => rows.appendChild(act('s:' + session.id, boardRow(card, session))));
		if (!card.sessions.length) {
			rows.appendChild(el('p', 'board-none', '지금 맡은 세션이 없습니다.'));
		}
		const hidden = card.sessions.filter(session => !shown.includes(session));
		if (many && (open || hidden.length)) {
			const working = hidden.filter(session => session.state === 'busy').length;
			const more = act('more', button('board-more', '', () => {
				if (open) boardView.open.delete(card.id);
				else boardView.open.add(card.id);
				drawBoard();
			}));
			more.append(svgIcon('caret'), el('span', null, open ? '접기' : '세션 ' + hidden.length + '개 더 보기' + (working ? ' · 작업 중 ' + working : '')));
			more.setAttribute('aria-expanded', String(open));
			rows.appendChild(more);
		}
		node.appendChild(rows);
		if (card.queuedHelpers.length) {
			const queue = el('div', 'board-queue');
			queue.append(svgIcon('clock'), el('span', null, '자리 나기를 기다리는 도우미 ' + card.queuedHelpers.length + ' · ' + card.queuedHelpers.join(', ')));
			node.appendChild(tip(queue, 'PC 자원이 나는 대로 시작합니다: ' + card.queuedHelpers.join(', ')));
		}
		if (report) {
			node.appendChild(act('report', progressReportLink(report)));
		}

		const foot = el('div', 'board-foot');
		const facts = el('div', 'task-foot');
		if (card.workMs > 0) {
			facts.appendChild(iconChip('tchip', 'clock', span(card.workMs), '일한 시간 ' + span(card.workMs)));
		}
		if (card.changes) {
			facts.appendChild(iconChip('tchip', 'commit', String(card.changes), '올린 변경 ' + card.changes + '개'));
		}
		if (card.folder) {
			facts.appendChild(iconChip('tchip board-folder', 'folder', card.folder, '작업 폴더 ' + card.folder));
		}
		const actions = el('div', 'board-actions');
		if (card.status === 'review') {
			actions.appendChild(act('approve', approveTaskButton(key, card.title, 'task-approve')));
		} else {
			if (key || card.mainId) {
				actions.appendChild(act('ask', reportAskButton(key || card.mainId, key || card.title)));
			}
			if (key) {
				actions.appendChild(act('hurry', hurryTaskButton(card)));
			} else if (card.working) {
				actions.appendChild(act('hurry', hurrySessionButton(card.mainId, card.title)));
			}
		}
		if (detail) {
			actions.appendChild(act('detail', iconButton('tasks', '일감 상세 열기', event => {
				guardBoardTap(event);
				location.hash = detail;
			})));
		}
		foot.append(facts, actions);
		node.appendChild(foot);
		return node;
	}

	/** 카드 안의 세션 한 줄: 누가, 무엇을, 얼마나. 누르면 그 대화가 열린다. */
	function boardRow(card, session) {
		const phase = session.questions ? 'waiting' : session.stalled ? 'stalled' : session.state === 'busy' ? 'busy' : session.state === 'error' ? 'error' : session.state === 'awake' ? 'ready' : 'idle';
		const row = el('a', 'board-row ' + session.role + ' ' + phase);
		row.href = '#/s/' + session.id;
		row.style.setProperty('--depth', String(Math.min(session.depth, 3)));
		const top = el('div', 'board-row-top');
		appendAgentLogo(top, session);
		top.appendChild(el('span', 'chip board-role', BOARD_ROLES[session.role] || session.role));
		// 담당은 일감과 이름이 같다. 다를 때만 적는다.
		if (session.name !== card.title) {
			top.appendChild(el('span', 'board-row-name', session.name));
		}
		const pill = el('span', 'pill ' + phase);
		if (phase === 'busy' && session.throttled) {
			pill.textContent = '리소스 대기';
		} else if (phase === 'busy' && session.turnStartedAt) {
			pill.append('작업 중 · ', since(session.turnStartedAt, true));
		} else {
			pill.textContent = phase === 'waiting' ? '답 필요 ' + session.questions
				: phase === 'stalled' ? '멈춤'
				: phase === 'busy' || phase === 'error' ? PHASE_LABEL[phase] : PHASE_LABEL[phase] + ' · ' + ago(session.lastActivityAt);
		}
		top.appendChild(pill);
		row.appendChild(top);
		if (session.stalled && session.limitResumeAt) {
			row.appendChild(el('div', 'board-row-stall', '사용 한도 · ' + (session.limitResumeAt > Date.now() ? resumeClock(session.limitResumeAt) + '쯤 다시 함' : '곧 다시 함')));
		}
		const doing = session.doing === card.title ? '' : session.doing;
		if (doing || session.steps) {
			const bottom = el('div', 'board-row-bottom');
			bottom.appendChild(el('span', 'board-row-doing', doing));
			if (session.steps) {
				bottom.appendChild(el('span', 'board-row-steps', session.stepsDone + '/' + session.steps + ' 단계'));
			}
			row.appendChild(bottom);
		}
		return row;
	}

	// -- 보고 요청 --

	/** 보고를 요청하고 기다리는 일감: 일감 키(준비 중이면 세션 ID) → { sessionId, known: 요청할 때 이미 있던 진행 보고, until, started: 요청을 받은 PC 앙상블이 켜진 때 }. */
	const reportAsks = new Map();
	/** 이만큼 지나도 보고가 없으면 다시 요청할 수 있게 한다. */
	const REPORT_ASK_MS = 10 * 60000;
	/** 앞에 줄 선 보고 하나마다 더 기다리는 시간. */
	const REPORT_AHEAD_MS = 3 * 60000;
	/** 카드와 일감 상세에 보이는 진행 보고는 이 시간 안의 것만. 더 지나면 지금 상황과 다르다. */
	const PROGRESS_FRESH_MS = 60 * 60000;

	function progressReports() {
		return ((state.snapshot && state.snapshot.reports) || []).filter(report => report.kind === 'progress');
	}

	/** 그 일감(준비 중 카드면 담당 세션)의 가장 새 진행 보고. */
	function progressReport({ issueKey, mainId }) {
		return progressReports().find(report => (issueKey ? report.issueKey === issueKey : !report.issueKey && report.sessionId === mainId) && Date.now() - report.ts < PROGRESS_FRESH_MS);
	}

	function progressReportLink(report) {
		const link = el('a', 'board-report');
		link.href = '#/r/' + report.id;
		const text = el('span', 'board-report-text');
		text.append(el('strong', null, '진행 보고 · ' + ago(report.ts)), ' ' + plainLinks(report.text));
		link.append(svgIcon('report'), text);
		return link;
	}

	/** 보고 요청 단추. 요청한 뒤에는 보고가 올 때까지 '요청됨'으로 남는다. */
	function reportAskButton(id, name, className) {
		const node = iconButton('report', '', event => {
			event.stopPropagation();
			askReport(id, name);
		}, 'report-ask' + (className ? ' ' + className : ''));
		node.dataset.ask = id;
		drawReportAsk(node);
		return ofModule('progress-report', node);
	}

	function drawReportAsk(node) {
		const ask = reportAsks.get(node.dataset.ask);
		const asked = !!ask && ask.until > Date.now();
		if (node.classList.contains('on') === asked && node.dataset.tip) {
			return;
		}
		node.classList.toggle('on', asked);
		node.setAttribute('aria-disabled', String(asked));
		tip(node, asked ? '보고 요청됨 · 보고가 오면 여기와 최근 보고에 나옵니다' : '보고 요청 · 하던 일은 그대로 두고 지금까지의 진행 상황을 알립니다');
		node.querySelector('.report-ask-text')?.remove();
		if (asked) {
			node.appendChild(el('span', 'report-ask-text', '요청됨'));
		}
	}

	function drawReportAsks() {
		document.querySelectorAll('[data-ask]').forEach(drawReportAsk);
	}

	/** 지금까지의 진행 상황 보고를 요청한다. 보고는 만들어지는 대로 보고 흐름에 온다. quiet 면 알림은 부른 쪽이 낸다. */
	async function askReport(id, name, quiet) {
		const waiting = reportAsks.get(id);
		if (waiting && waiting.until > Date.now()) {
			if (!quiet) toast('이미 요청했습니다. 보고가 오면 알립니다.');
			return true;
		}
		const ask = { sessionId: '', known: new Set(progressReports().map(report => report.id)), until: Date.now() + REPORT_ASK_MS, started: (state.snapshot || {}).started };
		reportAsks.set(id, ask);
		drawReportAsks();
		try {
			const result = await api('/api/request-report', { id });
			ask.sessionId = result.sessionId || '';
			ask.until += (result.ahead || 0) * REPORT_AHEAD_MS;
			if (!quiet) toast(name + ' 진행 상황 보고를 요청했습니다.' + (result.ahead ? ' 앞의 보고 ' + result.ahead + '개에 이어 차례로 만듭니다.' : ''));
			settleReportAsks();
			return true;
		} catch (error) {
			reportAsks.delete(id);
			drawReportAsks();
			if (!quiet) toast(requestError(error, '보고를 요청하지 못했습니다.'));
			return false;
		}
	}

	/** 기다리던 진행 보고가 왔으면 알리고 단추를 되돌린다. */
	function settleReportAsks() {
		for (const [id, ask] of [...reportAsks]) { // 준비 중이던 세션에 일감이 생겼으면 그 일감의 요청으로 잇는다
			const key = (sessionOf(id) || {}).issueKey;
			if (key) {
				reportAsks.delete(id);
				reportAsks.set(key, { ...ask, sessionId: id });
			}
		}
		let lost = 0;
		for (const [id, ask] of reportAsks) {
			const report = progressReports().find(item => !ask.known.has(item.id) && (item.issueKey === id || item.sessionId === id || (ask.sessionId && item.sessionId === ask.sessionId && !item.issueKey)));
			if (report) {
				toast((report.issueKey || report.sessionName || '일감') + ' 진행 보고가 왔습니다.');
			}
			// PC 앙상블이 다시 켜지면 만들던 보고와 줄 선 보고가 사라진다.
			const cut = !report && ask.started !== (state.snapshot || {}).started;
			lost += cut;
			if (report || cut || ask.until <= Date.now()) {
				reportAsks.delete(id);
			}
		}
		if (lost) {
			toast('PC 앙상블이 다시 켜져 보고 요청 ' + lost + '개가 끊겼습니다. 다시 요청하세요.');
		}
		drawReportAsks();
	}

	/** 아직 일감이 생기지 않은 세션을 서두르게 한다. */
	function hurrySessionButton(sessionId, name) {
		const node = iconButton('hurry', '빨리 진행 · 나눌 수 있는 일은 도우미 세션이 받습니다', async () => {
			if (node.disabled) {
				return;
			}
			node.disabled = true;
			try {
				await api('/api/hurry', { sessionId });
				toast(name + ' 빨리 진행을 요청했습니다.');
			} catch (error) {
				toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '보내지 못했습니다.'));
			}
			node.disabled = false;
		});
		return ofModule('task-push', node);
	}

	/** 테스트 데이터 정리: 담당 세션을 만들고 그 대화를 연다. 남길 것과 지울 것은 담당이 질문으로 물어본다. */
	async function startCleanup(trigger) {
		if (state.snapshot && !boardCards()) {
			toast(OLD_PC);
			return;
		}
		if (!await ask('테스트 데이터 정리', '담당 에이전트가 앙상블 세션들이 만든 시험 자료와 부산물을 조사합니다. 남길 것과 지울 것을 먼저 물어보고, 승인한 것만 지웁니다.', '정리 시작')) {
			return;
		}
		trigger.disabled = true;
		try {
			const result = await api('/api/cleanup/start');
			toast(result.existing ? '이미 정리하고 있어 그 대화를 엽니다.' : '정리를 맡겼습니다. 조사가 끝나면 무엇을 지울지 물어봅니다.');
			location.hash = '#/s/' + result.sessionId;
			loadSnapshot().catch(() => undefined);
		} catch (error) {
			toast(requestError(error, '정리를 시작하지 못했습니다.'));
		} finally {
			trigger.disabled = false;
		}
	}

	/**
	 * 늘 깨어 있기 토글 (해 = 늘 깨어 있음, 달+zzz = 오래 쉬면 유휴로 넘어감). 대화 머리줄에 늘 보인다.
	 * 리뷰어로 지정한 세션은 늘 깨어 있어 바꿀 수 없다.
	 */
	function awakeToggle(session, className) {
		const reviewer = !!session.reviewer;
		const on = !!session.keepAwake || reviewer;
		const label = reviewer
			? '늘 깨어 있음 · 리뷰어는 늘 깨어 있습니다. 리뷰어 지정을 풀면 바꿀 수 있습니다'
			: on ? '늘 깨어 있음 · 유휴로 넘어가지 않습니다. 누르면 오래 쉴 때 재웁니다' : '오래 쉬면 유휴로 넘어감 · 누르면 늘 깨어 있게 합니다';
		const node = iconButton(on ? 'sun' : 'moonZzz', label, async () => {
			if (reviewer) {
				toast('리뷰어는 늘 깨어 있습니다. 대화 머리줄의 방패 단추로 리뷰어 지정을 풀면 바꿀 수 있습니다.');
				return;
			}
			try {
				await api('/api/keep-awake', { sessionId: session.id, on: !session.keepAwake });
				toast(session.keepAwake ? '이제 오래 쉬면 유휴로 넘어갑니다.' : '늘 깨어 있게 했습니다. 유휴로 넘어가지 않습니다.');
				loadSnapshot().catch(() => undefined);
			} catch (error) {
				toast(error instanceof NetworkError ? 'PC에 닿지 않아 바꾸지 못했습니다.' : (error.message || '바꾸지 못했습니다.'));
			}
		}, className + (on ? ' on' : ''));
		node.setAttribute('aria-pressed', String(on));
		return node;
	}

	function reportItem(report) {
		const item = el('div', 'report ' + report.kind);
		item.dataset.reportId = report.id;
		const top = el('div', 'report-top');
		top.appendChild(el('span', 'report-mark', REPORT_MARK[report.kind] || '·'));
		if (report.sessionId && sessionOf(report.sessionId)) {
			const who = el('a', 'report-who', report.sessionName || '세션');
			who.href = '#/s/' + report.sessionId;
			top.appendChild(who);
		} else {
			top.appendChild(el('span', 'report-who', report.sessionName || '지워진 세션'));
		}
		top.appendChild(el('span', 'report-time', ago(report.ts)));
		item.appendChild(top);
		const tags = el('div', 'report-tags');
		tags.appendChild(el('span', 'report-kind', REPORT_KIND_LABEL[report.kind] || '보고'));
		if (report.issueKey) {
			tags.appendChild(reportTaskLink(report));
		}
		item.appendChild(tags);
		const text = el('div', 'report-text', report.text);
		item.appendChild(text);
		if (report.text.length > 140 || report.text.indexOf('\n') >= 0) {
			foldReport(item, top, text);
		}
		item.append(...[reportPreviews(report), fileStrip(report, 5)].filter(Boolean));
		const foot = el('div', 'report-foot');
		const meta = [];
		if (report.durationMs !== undefined) {
			meta.push('걸린 시간 ' + span(report.durationMs));
		}
		if (report.files && report.files.length) {
			meta.push(describeFiles(report.files));
		}
		foot.appendChild(el('span', 'report-meta', meta.join(' · ')));
		const open = el('a', 'report-open', '자세히 ›');
		open.href = '#/r/' + report.id;
		open.setAttribute('aria-label', '보고 전문과 파일 보기');
		foot.appendChild(open);
		item.appendChild(foot);
		if (isShownReport(report)) item.appendChild(reportFeedbackButton(report));
		return item;
	}

	/** 보고할 때 맡고 있던 일감. 누르면 일감 상세가 열린다. */
	function reportTaskLink(report) {
		const link = el('a', 'chip issue report-task', report.issueKey);
		link.href = '#/t/' + encodeURIComponent(report.issueKey);
		return tip(link, report.issueKey + ' 일감 상세 보기');
	}

	/**
	 * 길어서 접히는 보고의 펼치기·접기 (PC 보고 화면과 같다).
	 * 접힌 본문은 눌러 펼친다. 펼친 본문은 눌러도 접히지 않아 글을 골라 복사할 수 있다.
	 * 접기는 제목 줄, 제목 줄 오른쪽 화살표, 본문 아래 접기 단추로 한다. 세션 이름은 늘 대화를 연다.
	 * 누른 채 끌어서(글 고르기) 뗀 것은 펼치기·접기로 보지 않는다 (이 누름의 움직임만 본다).
	 */
	function foldReport(item, top, text) {
		let open = expandedReports.has(item.dataset.reportId);
		let pressAt = null;
		const arrow = iconButton('caret', '전체 보기', event => {
			event.stopPropagation();
			toggle();
		}, 'report-fold');
		top.appendChild(arrow);
		const more = button('report-fold-text', '', () => toggle());
		more.appendChild(svgIcon('caret'));
		const moreLabel = more.appendChild(el('span'));
		text.after(more);
		const draw = () => {
			item.classList.toggle('open', open);
			text.classList.toggle('clamp', !open);
			// 접혀 있을 때만 본문이 펼치기 단추 노릇을 한다.
			if (open) {
				text.removeAttribute('role');
				text.removeAttribute('tabindex');
				text.removeAttribute('aria-label');
			} else {
				text.setAttribute('role', 'button');
				text.tabIndex = 0;
				text.setAttribute('aria-label', '보고 전체 보기');
			}
			const label = open ? '접기' : '전체 보기';
			tip(arrow, label);
			moreLabel.textContent = label;
			arrow.setAttribute('aria-expanded', String(open));
			more.setAttribute('aria-expanded', String(open));
		};
		const toggle = () => {
			open = !open;
			if (open) expandedReports.add(item.dataset.reportId);
			else expandedReports.delete(item.dataset.reportId);
			draw();
		};
		const press = event => {
			pressAt = { x: event.clientX, y: event.clientY };
		};
		const dragged = event => {
			const start = pressAt;
			pressAt = null;
			return !!start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4;
		};
		top.classList.add('foldable');
		top.addEventListener('pointerdown', press);
		top.addEventListener('click', event => {
			// 세션 이름(대화 열기 링크)은 펼치기·접기로 보지 않는다.
			if (event.target.closest('a') || dragged(event)) {
				return;
			}
			toggle();
		});
		text.addEventListener('pointerdown', press);
		text.addEventListener('click', event => {
			if (!open && !dragged(event)) {
				toggle();
			}
		});
		text.addEventListener('keydown', event => {
			if (!open && event.target === text && (event.key === 'Enter' || event.key === ' ')) {
				event.preventDefault();
				toggle();
			}
		});
		draw();
	}

	/** 완료·멈춤 보고와 요청해 받은 보고만. 질문은 위의 '확인할 것'에 있다. */
	function drawRecentReports() {
		const reports = (state.snapshot.reports || []).filter(isShownReport).slice(0, paneQuery.matches ? RECENT_REPORTS_WIDE : RECENT_REPORTS);
		const look = JSON.stringify([reports, reports.map(report => !!sessionOf(report.sessionId)), Math.floor(Date.now() / 60000)]);
		if (manage.reports.dataset.look === look) {
			return;
		}
		manage.reports.dataset.look = look;
		manage.reports.replaceChildren(...(reports.length ? reports.map(reportItem)
			: [el('p', 'section-empty', '아직 보고가 없습니다. 일을 마치거나 보고를 요청하면 여기에 쌓입니다.')]));
	}

	/** 대상을 고른 일감으로 바꾼다. 다른 대상을 쓰다가 바꾸는 것이면, 화면에 보이지 않는 전에 고른 세션은 비운다. */
	function targetPicked() {
		if (state.target !== 'selected') {
			state.selected.clear();
			state.target = 'selected';
		}
	}

	function pickCard(card, on) {
		if (on) {
			targetPicked();
			state.picked.set(card.id, cardName(card));
		} else {
			state.picked.delete(card.id);
			settleTarget(true);
		}
		updateManage();
	}

	/** '모두 고르기'로 고를 일감. 지시 하나로 검토 중인 일감까지 모두 진행으로 돌아가지 않게, 검토만 볼 때가 아니면 검토 중인 일감은 뺀다. */
	function pickAllCards() {
		return shownCards().filter(card => canInstruct(card) && (boardView.filter === 'review' || !isReview(card)));
	}

	/** 보이는 일감을 모두 고르거나 푼다. */
	function toggleAll() {
		const cards = pickAllCards();
		const all = cards.every(card => state.picked.has(card.id));
		if (all) shownCards().forEach(card => state.picked.delete(card.id));
		else cards.forEach(card => state.picked.set(card.id, cardName(card)));
		if (!all) targetPicked();
		settleTarget(true);
		updateManage();
	}

	// ---- 지시 줄 ----

	function buildCommand() {
		const box = el('footer', 'composer command');
		const target = button('target', '', () => openTargets());
		target.setAttribute('aria-haspopup', 'dialog');
		const line = el('div', 'composer-line');
		const plan = el('div', 'plan');
		plan.setAttribute('aria-live', 'polite');
		const input = el('textarea');
		input.rows = 1;
		input.placeholder = '할 일을 적으세요';
		input.setAttribute('aria-label', '에이전트에게 지시');
		input.value = state.commandDraft;
		// 단추 하나: 쓴 글이 있으면 지시 보내기(↑), 비어 있고 고른 대상이 작업 중이면 멈추기(■).
		const send = button('send-button', '', () => {
			if (send.dataset.mode === 'stop') {
				interruptTargets();
			} else {
				sendInstruction(input.value, true);
			}
		});
		// 대상이 작업 중이면 하던 일을 멈추지 않고 바로 답을 받는다.
		const quick = ofModule('quick-answer', iconButton('zap', '바로 답 받기 · 작업 중인 대상이 하던 일을 멈추지 않고 답합니다', () => sendQuick(input.value), 'round quick'));
		quick.hidden = true;
		// 지시에 붙이는 사진·파일 (받는 세션에는 세션 대화의 첨부와 같은 길로 들어간다).
		const previews = el('div', 'previews');
		const showPreviews = () => {
			drawAttachmentPreviews(previews, state.commandAttachments, showPreviews);
			refresh();
		};
		const { picker, attach } = attachPicker(() => state.commandAttachments, showPreviews, input);
		const refresh = () => {
			const hasText = !!input.value.trim();
			const busy = quickTargets();
			// 멈출 대상: 고른 대상 가운데 작업 중인 세션 (알아서 맡기기면 모든 에이전트 가운데). 멈추기 전에 한 번 묻는다.
			const mode = !hasText && busyTargets().length ? 'stop' : 'send';
			if (send.dataset.mode !== mode) {
				send.dataset.mode = mode;
				send.textContent = '';
				send.appendChild(svgIcon(mode));
			}
			const feedback = feedbackOnly();
			input.placeholder = feedback ? '수정할 내용 · 진행으로 전환' : '할 일을 적으세요';
			input.setAttribute('aria-label', feedback ? '검토 피드백' : '에이전트에게 지시');
			tip(send, mode === 'stop' ? '대상 가운데 작업 중인 세션 멈추기' : feedback ? '피드백 보내기' : '지시 보내기');
			send.disabled = state.sending || (mode === 'send' && (!hasText || !targetsOf(state.target).length));
			// 바로 답 받기는 글만 보낸다. 첨부가 있으면 보통 지시로 보낸다.
			quick.hidden = !hasText || !busy.length || state.commandAttachments.length > 0;
			quick.disabled = state.sending;
			attach.disabled = state.sending;
		};
		let planTimer = 0;
		let planRequest = 0;
		const loadPlan = () => {
			clearTimeout(planTimer);
			planTimer = setTimeout(async () => {
				const text = input.value.trim();
				const request = ++planRequest;
				if (!text || state.target !== 'auto') {
					state.plan = null;
					drawPlan();
					return;
				}
				try {
					const result = await api('/api/dispatch-plan', { text });
					if (request === planRequest) {
						state.plan = result.sessionId && !canAssign(sessionOf(result.sessionId)) ? null : result;
						drawPlan();
					}
				} catch (error) {
					// 미리 보기만 못 할 뿐 보내기는 된다.
				}
			}, 350);
		};
		const grow = () => resizeComposerInput(input, 140);
		input.addEventListener('input', () => {
			state.commandDraft = input.value;
			saveDrafts();
			grow();
			refresh();
			loadPlan();
		});
		line.appendChild(picker);
		line.appendChild(attach);
		line.appendChild(input);
		line.appendChild(quick);
		line.appendChild(send);
		const details = el('div', 'command-details');
		details.append(target, plan, previews);
		box.appendChild(details);
		box.appendChild(line);
		setTimeout(grow, 0);
		if (state.commandDraft.trim()) {
			setTimeout(loadPlan, 0);
		}
		// 다른 화면에 다녀와도 붙여 둔 첨부가 남아 있게 다시 그린다.
		setTimeout(() => drawAttachmentPreviews(previews, state.commandAttachments, showPreviews), 0);
		return { box, target, plan, input, send, quick, grow, loadPlan, refresh, showPreviews };
	}

	/** 알아서 맡기기: 쓰는 지시를 누가 받을지 보여 주고, 다른 세션으로 바꿀 수 있게 한다. */
	function drawPlan() {
		if (!manage) {
			return;
		}
		const box = manage.command.plan;
		box.textContent = '';
		box.hidden = state.target !== 'auto';
		if (box.hidden) {
			return;
		}
		const override = state.planOverride ? sessionOf(state.planOverride) : null;
		const plan = state.plan;
		if (!override && (!plan || !manage.command.input.value.trim())) {
			box.appendChild(el('span', 'plan-hint', '새 세션에 맡깁니다'));
			return;
		}
		const route = override ? 'chosen' : plan.route;
		box.appendChild(el('span', 'plan-route ' + route, ROUTE_LABEL[route]));
		const planKind = plan && plan.kind === 'codex' ? 'Codex ' : '';
		box.appendChild(el('strong', 'plan-name', override ? override.name : plan.route === 'new' ? '새 ' + planKind + '세션 "' + plan.sessionName + '"' : plan.sessionName));
		if (!override && plan.reason) {
			box.appendChild(el('span', 'plan-reason', plan.reason));
		}
		box.appendChild(button('link-button', override ? '되돌리기' : '바꾸기', () => {
			if (override) {
				state.planOverride = undefined;
				updateTarget();
			} else {
				pickPlanSession();
			}
		}));
		// 새 세션이 받을 지시면 그 세션의 모델·생각 깊이·권한을 아랫줄에서 고른다.
		// 지시에 "코덱스로" 처럼 AI 를 말하면 새 세션은 그 AI 로 만들어지므로 그 AI 의 목록을 보인다. 고른 값은 AI 마다 남긴다.
		if (!override && plan.route === 'new') {
			const kind = plan.kind || NEW_KIND;
			const options = state.kindOptions[kind];
			if (options === undefined) {
				ensureKindOptions(kind).then(() => drawPlan());
			} else if (options) {
				state.dispatchSettings = state.dispatchSettings || {};
				state.dispatchSettings[kind] = state.dispatchSettings[kind] || defaultSettings(kind, options);
				const row = el('div', 'composer-settings plan-settings');
				drawPickedSettings(row, options, state.dispatchSettings[kind], next => {
					state.dispatchSettings[kind] = next;
					drawPlan();
				});
				box.appendChild(row);
			}
		}
	}

	function pickPlanSession() {
		const sessions = sessionsInOrder().filter(canAssign);
		if (!sessions.length) {
			toast('맡길 수 있는 세션이 없습니다. 보내면 새 세션이 받습니다.');
			return;
		}
		sheet('받을 세션 고르기', (body, close) => {
			const list = el('div', 'kinds');
			for (const session of sessions) {
				const option = el('label', 'kind');
				const radio = el('input');
				radio.type = 'radio';
				radio.name = 'plan-session';
				radio.checked = session.id === (state.planOverride || (state.plan && state.plan.sessionId));
				radio.addEventListener('change', () => {
					if (!canAssign(sessionOf(session.id))) {
						close();
						toast('지시할 수 있는 세션이 바뀌었습니다. 대상을 다시 골라 주세요.');
						return;
					}
					state.planOverride = session.id;
					updateTarget();
					close();
				});
				option.appendChild(radio);
				const text = el('div');
				text.appendChild(el('div', 'kind-name', session.name));
				text.appendChild(el('div', 'kind-reason', [KIND_LABEL[session.kind], PHASE_LABEL[phaseOf(session)]].filter(Boolean).join(' · ') + (session.work && session.work.title ? ' · ' + session.work.title : '')));
				option.appendChild(text);
				list.appendChild(option);
			}
			body.appendChild(list);
		});
	}

	function updateTarget() {
		if (!manage) {
			return;
		}
		const list = targetsOf(state.target);
		const command = manage.command;
		command.target.textContent = '';
		command.target.appendChild(el('span', 'target-label', '대상'));
		command.target.appendChild(el('span', 'target-value', targetLabel(state.target, list.length)));
		command.target.appendChild(el('span', 'target-more', '바꾸기'));
		command.refresh();
		drawPlan();
	}

	/** 대상 가운데 지금 작업 중인 세션. */
	function quickTargets() {
		return targetsOf(state.target).filter(target => {
			const session = target.id ? sessionOf(target.id) : null;
			return session && session.state === 'busy';
		});
	}

	/** 작업 중인 대상에게 즉시 보낸다. 답은 대화와 보고(즉시 답)에 온다. */
	async function sendQuick(raw) {
		const text = String(raw || '').trim();
		const list = quickTargets();
		if (!text || state.sending) {
			return;
		}
		if (!list.length) {
			return sendInstruction(raw, true);
		}
		if (list.length > 1 && !await ask('작업 중인 ' + list.length + '개 세션에 즉시 보낼까요?', '하던 일은 멈추지 않고, 각 세션이 지금까지 아는 것으로 바로 답합니다.', '즉시 보내기')) {
			return;
		}
		state.sending = true;
		updateTarget();
		try {
			for (const target of list) {
				await api('/api/ask-now', { sessionId: target.id, text });
			}
			if (manage && manage.command.input.value.trim() === text) {
				manage.command.input.value = '';
				state.commandDraft = '';
				saveDrafts(true);
				manage.command.grow();
			}
			state.plan = null;
			toast(list.map(target => target.name).join(', ') + '에 즉시 보냈습니다. 답은 곧 보고에 옵니다.');
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '보내지 못했습니다.'));
		} finally {
			state.sending = false;
			updateTarget();
		}
	}

	function openTargets() {
		// 여러 세션에 지시를 껐으면 고른 곳에만, 알아서 맡기기를 껐으면 대상을 골라 보낸다.
		const modes = (moduleOn('dispatch') ? ['auto'] : []).concat(moduleOn('broadcast') ? ['all', 'busy', 'free'] : [], ['selected']);
		sheet('지시 대상', (body, close) => {
			const list = el('div', 'kinds');
			for (const mode of modes) {
				const count = targetsOf(mode).length;
				const none = mode === 'selected' && !count;
				const option = el('label', 'kind' + (none ? ' unavailable' : ''));
				const radio = el('input');
				radio.type = 'radio';
				radio.name = 'target';
				radio.checked = state.target === mode;
				radio.disabled = none;
				radio.addEventListener('change', () => {
					state.target = mode;
					updateTarget();
					if (mode === 'auto' && manage) {
						manage.command.loadPlan();
					}
					close();
				});
				option.appendChild(radio);
				const text = el('div');
				text.appendChild(el('div', 'kind-name', targetLabel(mode, count)));
				if (mode === 'auto') {
					text.appendChild(el('div', 'kind-reason', '새 세션이 받습니다. 글에 일감 번호를 적으면 그 일감의 세션이 받습니다.'));
				}
				if (none) {
					text.appendChild(el('div', 'kind-reason', '일감 카드 왼쪽 위의 칸을 누르면 그 일감의 담당에게 지시합니다. 검토 중인 일감에는 피드백을 보냅니다.'));
				}
				option.appendChild(text);
				list.appendChild(option);
			}
			body.appendChild(list);
			body.appendChild(el('h4', 'sheet-sub', '빠른 지시'));
			if (boardCards()) {
				body.appendChild(ofModule('progress-report', button('secondary wide', '진행 상황 보고 요청', () => {
					close();
					askTargetReports();
				})));
			}
			body.appendChild(button('stop wide', '대상 가운데 작업 중인 세션 모두 중단', () => {
				close();
				interruptTargets();
			}));
		});
	}

	/** 대상이 맡은 일감마다 진행 상황 보고를 요청한다. 알아서 맡기기면 진행 중인 일감 모두. 하던 일은 끊지 않는다. */
	async function askTargetReports() {
		const ids = state.target === 'selected' ? state.selected : new Set(targetsOf(state.target === 'auto' ? 'all' : state.target).map(target => target.id));
		const cards = (boardCards() || []).filter(card => card.status !== 'review' && (ids.has(card.mainId) || state.target === 'selected' && state.picked.has(card.id)));
		if (!cards.length) {
			toast('보고를 요청할 진행 중인 일감이 없습니다.');
			return;
		}
		if (cards.length > 1 && !await ask('일감 ' + cards.length + '개에 보고를 요청할까요?', cards.map(cardName).join('\n'), '보고 요청')) {
			return;
		}
		const sent = await Promise.all(cards.map(card => askReport(card.issueKey || card.mainId, card.issueKey || card.title, true)));
		const failed = sent.filter(ok => !ok).length;
		toast('일감 ' + (sent.length - failed) + '개에 보고를 요청했습니다.' + (sent.length - failed > 2 ? ' 차례로 만들어 오는 대로 알립니다.' : '') + (failed ? ' ' + failed + '개는 요청하지 못했습니다.' : ''));
	}

	/** 새 세션에 맡긴다 (글에서 일감이나 세션을 콕 집었으면 그 세션). 새 세션은 고른 모델·생각 깊이·권한으로 만든다. */
	/** 보낸 지시의 글(sent)과 첨부를 비운다. 보내는 사이 고쳐 쓴 글은 아직 가지 않았으므로 남긴다. */
	function clearCommand(sent) {
		if (manage.command.input.value.trim() === sent) {
			manage.command.input.value = '';
			state.commandDraft = '';
			saveDrafts(true);
			manage.command.grow();
		}
		releaseAttachments(state.commandAttachments);
		state.commandAttachments = [];
		manage.command.showPreviews();
	}

	async function dispatchInstruction(text, fromInput) {
		state.sending = true;
		updateTarget();
		try {
			// 새 세션이 받을 때만, 그 세션의 AI 에 맞춰 고른 설정을 보낸다.
			const plan = state.plan;
			const chosen = !state.planOverride && plan && plan.route === 'new' && state.dispatchSettings ? state.dispatchSettings[plan.kind || NEW_KIND] : null;
			const picked = chosen ? { model: chosen.model, effort: chosen.effort, permissionMode: chosen.permissionMode } : {};
			const attachments = fromInput ? attachmentPayload(state.commandAttachments) : [];
			const result = await api('/api/dispatch', { text, sessionId: state.planOverride || '', ...picked, attachments }, uploadTimeout(attachments));
			if (fromInput && manage) {
				clearCommand(text);
			}
			state.plan = null;
			state.planOverride = undefined;
			toast(result.sessionName + '이(가) 맡았습니다 · ' + (ROUTE_LABEL[result.route] || '') + (result.settingsNote ? ' · ' + result.settingsNote : ''));
			loadSnapshot().catch(() => undefined);
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '지시를 맡기지 못했습니다.'));
		} finally {
			state.sending = false;
			updateTarget();
		}
	}

	/** 담당이 지금 그 일감을 들고 있지 않으면 글머리에 일감 키를 붙인다. 붙이지 않으면 새 일감이 된다 (PC 의 addressed). */
	function addressed(card, text) {
		const main = sessionOf(card.mainId);
		return !card.issueKey || main && main.issueKey === card.issueKey ? text : '[' + card.issueKey + '] ' + text;
	}

	/** 지시를 받을 곳들. 일감을 골랐으면 일감마다 하나라서, 한 담당이 고른 일감 여럿을 맡고 있으면 일감마다 따로 받는다. */
	function receiversOf(mode) {
		const cards = mode === 'selected' ? pickedCards() : [];
		const sessions = targetsOf(mode).filter(target => mode !== 'selected' || state.selected.has(target.id));
		return cards.map(card => ({ id: card.mainId, name: cardName(card), card })).concat(sessions.map(({ id, name }) => ({ id, name })));
	}

	/** 글이 같은 곳끼리 묶는다: { text, to: 받을 곳들 }. 검토 중인 일감은 피드백으로 가므로 하나씩 따로 둔다: { text, to, review: 일감 키 }. */
	function instructionsOf(receivers, text) {
		const byText = new Map();
		const reviews = [];
		for (const to of receivers) {
			if (to.card && isReview(to.card)) {
				reviews.push({ text, to: [to], review: to.card.issueKey });
				continue;
			}
			const body = to.card ? addressed(to.card, text) : text;
			byText.set(body, (byText.get(body) || []).concat(to));
		}
		return reviews.concat([...byText].map(([body, to]) => ({ text: body, to })));
	}

	/** 검토 중인 일감의 담당에게 피드백을 보낸다. 일감은 진행으로 돌아간다. */
	async function sendFeedback(issueKey, sessionId, text, attachments) {
		const files = attachmentPayload(withPickFiles(sessionId, text, attachments.map(file => ({ ...file, size: Math.floor(file.data.length * 3 / 4) }))));
		await api('/api/review-feedback', { issueKey, previous: 'review', sessionId, message: withPicks(sessionId, text), attachments: files }, uploadTimeout(files));
		closeQuestions(sessionId, text);
		return {};
	}

	/** 같은 글을 여러 세션에 보낸다. 여러 세션에 지시를 껐으면 하나씩 보낸다. */
	async function sendToAll(sessionIds, text, attachments) {
		if (moduleOn('broadcast')) {
			return api('/api/broadcast', { sessionIds, text, attachments }, uploadTimeout(attachments));
		}
		const failed = [];
		let lost = false; // 연결이 끊겨 가지 못한 곳. 쓴 글을 남기고 그곳만 다시 보내게 한다.
		for (const id of sessionIds) {
			if (!lost) {
				try {
					await api('/api/send', { sessionId: id, text, attachments, command: true }, uploadTimeout(attachments));
					continue;
				} catch (error) {
					lost = error instanceof NetworkError;
					if (!lost) {
						failed.push({ id, error: error.message });
						continue;
					}
				}
			}
			failed.push({ id, error: 'PC에 닿지 않음', lost });
		}
		return { failed };
	}

	/** 묶음을 차례로 보내고 받은 곳(received)과 못 받은 곳(failed, 까닭은 error, 묶음째 가지 못했으면 lost)을 돌려준다. 연결이 끊기면 남은 묶음은 보내지 않는다. */
	async function broadcastAll(instructions, attachments) {
		const received = [];
		const failed = [];
		let offline = false;
		for (const { text, to, review } of instructions) {
			let errors = new Map();
			let lost = new Set();
			let error = 'PC에 닿지 않음';
			if (!offline) {
				try {
					const result = review ? await sendFeedback(review, to[0].id, text, attachments) : await sendToAll([...new Set(to.map(item => item.id))], text, attachments);
					errors = new Map((result.failed || []).map(item => [item.id, item.error || '받지 못함']));
					lost = new Set((result.failed || []).filter(item => item.lost).map(item => item.id));
					offline = lost.size > 0;
					error = '';
				} catch (reason) {
					offline = reason instanceof NetworkError;
					error = offline ? error : reason.message || '보내지 못함';
				}
			}
			for (const item of to) {
				const why = error || errors.get(item.id);
				if (why) failed.push({ ...item, error: why, lost: !!error || lost.has(item.id) });
				else received.push(item);
			}
		}
		return { received, failed };
	}

	async function sendInstruction(raw, fromInput) {
		const text = String(raw || '').trim();
		if (text && !state.sending && state.target === 'auto') {
			return dispatchInstruction(text, fromInput);
		}
		if (!text || state.sending) {
			return;
		}
		const mode = state.target;
		let receivers = receiversOf(mode);
		if (receivers.length > 1) {
			const cardsOnly = receivers.every(to => to.card);
			const asleep = targetsOf(mode).filter(target => target.asleep).length;
			const place = to => to.card ? to.card.id : to.id;
			const agreed = new Set(receivers.map(place));
			const agreedReviews = new Set(receivers.filter(to => to.card && isReview(to.card)).map(place));
			const reviews = agreedReviews.size;
			const detail = (cardsOnly ? '받는 일감: ' : '받는 세션: ') + receivers.map(to => to.name).join(', ') + (asleep ? '\n쉬는 세션 ' + asleep + '개는 깨어나 작업을 시작합니다.' : '') + (reviews < receivers.length ? '\n작업 중인 세션은 지금 차례를 마친 뒤 이어서 받습니다.' : '') + (reviews ? '\n검토 중인 일감 ' + reviews + '개에는 피드백으로 가고, 그 일감은 진행으로 돌아갑니다.' : '');
			if (!await ask(cardsOnly ? '일감 ' + receivers.length + '개의 담당에게 ' + (reviews === receivers.length ? '검토 피드백을' : reviews ? '이 글을' : '지시를') + ' 보낼까요?' : receivers.length + '개 세션에 지시를 보낼까요?', detail, '보내기')) {
				return;
			}
			// 묻는 사이에 받을 수 없게 된 곳은 빼고, 새로 생긴 곳에는 보내지 않는다.
			receivers = receiversOf(mode).filter(to => agreed.has(place(to)));
			// 묻는 사이 검토로 넘어간 일감은 지시가 아니라 피드백을 받아 진행으로 돌아가므로, 바뀐 대로 다시 묻는다.
			if (receivers.some(to => to.card && isReview(to.card) && !agreedReviews.has(place(to)))) {
				return sendInstruction(raw, fromInput);
			}
		}
		if (!receivers.length) {
			toast('지시를 받을 에이전트가 없습니다. 대상을 고르세요.');
			return;
		}
		state.sending = true;
		updateTarget();
		try {
			const attachments = fromInput ? attachmentPayload(state.commandAttachments) : [];
			const { received, failed } = await broadcastAll(instructionsOf(receivers, text), attachments);
			const told = received.filter(to => to.card && isReview(to.card)).length;
			const count = received.length && (received.every(to => to.card) ? '일감 ' + received.length + '개의 담당에게' : new Set(received.map(to => to.id)).size + '개 세션에') + (told === received.length ? ' 검토 피드백을 보냈습니다.' : told ? ' 글을 보냈습니다 (검토 피드백 ' + told + '개).' : ' 지시를 보냈습니다.');
			// 피드백을 받은 일감은 고치는 동안 다른 지시를 받지 않으므로 고른 것에서 뺀다.
			received.forEach(to => to.card && isReview(to.card) && state.picked.delete(to.card.id));
			const lost = failed.filter(to => to.lost);
			const why = failed.map(to => to.name + ' (' + to.error + ')').join(', ');
			if (received.length && !lost.length) {
				// PC 가 받지 않겠다고 한 곳은 다시 보내도 같다. 까닭만 알린다.
				if (fromInput && manage) {
					clearCommand(text);
				}
				// 남은 글이 있으면 대상을 알아서 맡기기로 넘기지 않는다. 고르지 않은 새 세션이 받게 된다.
				settleTarget(!state.commandDraft.trim());
				toast(count + (failed.length ? ' ' + failed.length + '곳은 받지 못했습니다: ' + why : ''));
			} else {
				// 글과 첨부는 남긴다. 받은 곳이 있으면 가지 못한 곳만 고른 채로 두어, 다시 보내도 두 번 받는 곳이 없게 한다.
				if (received.length) {
					state.picked = new Map(lost.filter(to => to.card).map(to => [to.card.id, to.name]));
					state.selected = new Set(lost.filter(to => !to.card).map(to => to.id));
					state.target = 'selected';
				}
				toast((count ? count + ' ' : '') + failed.length + '곳은 보내지 못해 쓴 글을 남겼습니다: ' + why);
			}
			loadSnapshot().catch(() => undefined);
		} catch (error) {
			toast(error.message || '지시를 보내지 못했습니다.');
		} finally {
			state.sending = false;
			updateManage();
		}
	}

	/** 멈출 대상: 고른 대상 가운데 작업 중인 세션 (알아서 맡기기면 모든 에이전트 가운데). */
	function busyTargets() {
		return targetsOf(state.target === 'auto' ? 'all' : state.target, true).filter(target => {
			const session = sessionOf(target.id);
			return session && session.state === 'busy';
		});
	}

	async function interruptTargets() {
		const busy = busyTargets();
		if (!busy.length) {
			toast('대상 가운데 작업 중인 세션이 없습니다.');
			return;
		}
		if (!await ask('작업 중인 ' + busy.length + '개 세션을 멈출까요?', busy.map(target => target.name).join(', '), '중단')) {
			return;
		}
		let failed = 0;
		for (const target of busy) {
			try {
				await api('/api/interrupt', { sessionId: target.id });
			} catch (error) {
				failed++;
			}
		}
		toast(busy.length - failed + '개 세션에 중단을 요청했습니다.' + (failed ? ' ' + failed + '개는 실패했습니다.' : ''));
	}

	// ---- 보고 파일 ----
	// 보고에 딸린 보고서·이미지·영상은 PC 의 원본을 그대로 받는다 (PC 에 사본을 만들지 않는다).
	// 한 번 받은 파일과 보고 전문은 휴대폰(IndexedDB)에 남겨 두고, 다시 볼 때는 PC 에 묻지 않고 바로 보인다.

	const FILE_DB = 'ensemble-files';
	/** 이 크기 이하의 이미지는 보일 때 알아서 받는다. */
	const AUTO_IMAGE_BYTES = 8 * 1024 * 1024;
	/** 이 크기 이하의 영상은 목록에서 첫 장면을 보인다. */
	const AUTO_VIDEO_BYTES = 8 * 1024 * 1024;
	/** 이 크기 이하의 글 문서(md·txt·html)는 열 때 알아서 받는다. */
	const AUTO_TEXT_BYTES = 2 * 1024 * 1024;
	/** 휴대폰에 남겨 두는 보고 전문 수. */
	const KEEP_REPORTS = 200;
	// file: 미리 볼 수 없는 그 밖의 파일(APK·ZIP 등). 받기·다운로드·다른 앱으로 열기만 한다.
	const FILE_KIND_LABEL = { image: '이미지', video: '영상', model: '3D 모델', audio: '소리', document: '문서', file: '파일' };
	const REPORT_KIND_LABEL = { done: '완료 보고', progress: '진행 보고', failed: '실패 보고', question: '질문', instruction: '지시', system: '앙상블 알림', answer: '즉시 답' };
	const TEXT_EXTENSIONS = ['md', 'markdown', 'txt', 'csv', 'log'];
	const MODEL_EXTENSIONS = ['glb', 'fbx', 'obj'];
	/** 휴대폰에서 3D 로 여는 크기 상한. 더 크면 메모리가 모자라 화면이 죽을 수 있다. */
	const MAX_MODEL_BYTES = 64 * 1024 * 1024;
	const MODEL_TOO_BIG = '64MB 를 넘는 모델은 휴대폰에서 3D 로 열 수 없습니다. 다른 앱으로 여세요.';

	/** 휴대폰에서 하나씩 지운 파일(받는 주소). 작은 이미지라도 저절로 다시 받지 않고, 누를 때만 받는다. */
	const FORGOTTEN_KEY = 'ensemble.forgotten.v1';
	const forgotten = (() => {
		try {
			return new Set(JSON.parse(localStorage.getItem(FORGOTTEN_KEY) || '[]'));
		} catch (error) {
			return new Set();
		}
	})();
	function storeForgotten() {
		try {
			localStorage.setItem(FORGOTTEN_KEY, JSON.stringify([...forgotten].slice(-500)));
		} catch (error) {
			// 저장소가 꽉 찼다. 이번 실행 동안만 기억한다.
		}
	}

	const saved = {
		db: null,
		/** 받아 둔 파일: 받는 주소 → { url(blob:), blob, size, name, kind, savedAt } */
		files: new Map(),
		/** 받아 둔 보고 전문: 보고 ID → 보고 */
		reports: new Map(),
		/** 받는 중인 파일: 받는 주소 → { promise, listeners } */
		pending: new Map(),
	};

	function fileSize(size) {
		if (size < 1024) {
			return size + 'B';
		}
		if (size < 1024 * 1024) {
			return Math.round(size / 1024) + 'KB';
		}
		if (size < 1024 * 1024 * 1024) {
			return (size / 1024 / 1024).toFixed(1) + 'MB';
		}
		return (size / 1024 / 1024 / 1024).toFixed(2) + 'GB';
	}

	function extensionOf(name) {
		const dot = String(name).lastIndexOf('.');
		return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : '';
	}

	/** 화면에서 나누는 종류. 3D 모델은 PC 가 '파일'로 보내므로 이름으로 가린다. */
	function fileGroup(file) {
		return isModel(file.name) ? 'model' : file.kind;
	}

	function describeFiles(files) {
		const counts = {};
		(files || []).map(fileGroup).forEach(kind => { counts[kind] = (counts[kind] || 0) + 1; });
		return ['document', 'image', 'video', 'model', 'audio', 'file'].filter(kind => counts[kind]).map(kind => FILE_KIND_LABEL[kind] + ' ' + counts[kind]).join(' · ');
	}

	/** 보고 글의 파일 링크·이미지는 글자로만 남긴다. 파일은 아래에 따로 모아 보여 준다. */
	function plainLinks(text) {
		// 대상은 linkTargetAt 규칙으로 읽는다 (꺾쇠·공백 있는 PC 경로·괄호 든 경로). 웹 주소 링크는 그대로 둔다.
		const source = String(text || '');
		const pattern = /!?\[([^\]\n]*)\]\(/g;
		let out = '';
		let last = 0;
		let match;
		while ((match = pattern.exec(source))) {
			const image = match[0][0] === '!';
			const link = linkTargetAt(source, match.index + match[0].length);
			if (!link || (!image && /^https?:\/\//i.test(link.target))) {
				continue;
			}
			out += source.slice(last, match.index) + (image ? imageLabel(match[1]) : match[1] || link.target);
			last = link.end;
			pattern.lastIndex = last;
		}
		return out + source.slice(last);
	}

	function openFileDb() {
		return new Promise(resolve => {
			let request;
			try {
				request = window.indexedDB && indexedDB.open(FILE_DB, 1);
			} catch (error) {
				request = null;
			}
			if (!request) {
				resolve(null);
				return;
			}
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains('files')) {
					db.createObjectStore('files', { keyPath: 'key' });
				}
				if (!db.objectStoreNames.contains('reports')) {
					db.createObjectStore('reports', { keyPath: 'id' });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(null);
			request.onblocked = () => resolve(null);
		});
	}

	/** 저장소 하나에 한 번 묻는다. run 이 돌려준 요청의 결과로 끝난다. */
	function idb(storeName, mode, run) {
		return new Promise((resolve, reject) => {
			if (!saved.db) {
				reject(new Error('휴대폰 저장소를 쓸 수 없습니다.'));
				return;
			}
			let request;
			try {
				const transaction = saved.db.transaction(storeName, mode);
				request = run(transaction.objectStore(storeName));
				transaction.oncomplete = () => resolve(request ? request.result : undefined);
				transaction.onerror = () => reject(transaction.error || new Error('휴대폰에 저장하지 못했습니다.'));
				transaction.onabort = () => reject(transaction.error || new Error('휴대폰 저장 공간이 모자랍니다.'));
			} catch (error) {
				reject(error);
			}
		});
	}

	/** 처음 켤 때 받아 둔 파일을 모두 바로 쓸 수 있게 준비한다. 파일 내용은 읽지 않고 주소만 만든다. */
	async function loadSaved() {
		saved.db = await openFileDb();
		if (!saved.db) {
			return;
		}
		try {
			const [files, reports] = await Promise.all([idb('files', 'readonly', store => store.getAll()), idb('reports', 'readonly', store => store.getAll())]);
			for (const record of files || []) {
				saved.files.set(record.key, { url: URL.createObjectURL(record.blob), blob: record.blob, size: record.size, name: record.name, kind: record.kind, savedAt: record.savedAt });
			}
			for (const report of reports || []) {
				saved.reports.set(report.id, report);
			}
		} catch (error) {
			// 비어 있는 것으로 시작한다.
		}
		if (navigator.storage && navigator.storage.persist) {
			navigator.storage.persist().catch(() => { /* 브라우저가 거절했다 */ });
		}
	}

	function savedFile(file) {
		return saved.files.get(file.url) || null;
	}

	/** 원본 파일을 받아 휴대폰에 남긴다. 같은 파일을 두 번 받지 않는다. onProgress(받은 바이트, 전체 바이트). maxBytes 를 넘으면 받지 않는다(3D 모델). */
	function downloadFile(file, onProgress, maxBytes) {
		const existing = savedFile(file);
		if (existing) {
			return Promise.resolve(existing);
		}
		let job = saved.pending.get(file.url);
		if (!job) {
			job = { listeners: new Set() };
			job.promise = (async () => {
				let response;
				try {
					response = await fetch(file.url, { credentials: 'same-origin' });
				} catch (error) {
					throw new NetworkError('PC에 닿지 않습니다.');
				}
				if (response.status === 401) {
					becomeUnpaired();
					throw new ApiError('이 기기는 연결이 해제됐습니다.');
				}
				if (!response.ok) {
					let message = '원본 파일을 받지 못했습니다.';
					try {
						message = (await response.json()).error || message;
					} catch (error) {
						// 본문이 JSON 이 아니다.
					}
					throw new ApiError(message);
				}
				const total = Number(response.headers.get('Content-Length')) || file.size;
				if (maxBytes && total > maxBytes) {
					if (response.body) {
						response.body.cancel().catch(() => { /* 이미 끊겼다 */ });
					}
					throw new ApiError(MODEL_TOO_BIG);
				}
				const chunks = [];
				let loaded = 0;
				if (response.body && response.body.getReader) {
					const reader = response.body.getReader();
					for (;;) {
						const part = await reader.read();
						if (part.done) {
							break;
						}
						chunks.push(part.value);
						loaded += part.value.length;
						if (maxBytes && loaded > maxBytes) {
							void reader.cancel().catch(() => {});
							throw new ApiError(MODEL_TOO_BIG);
						}
						job.listeners.forEach(listener => listener(loaded, total));
					}
				} else {
					chunks.push(await response.arrayBuffer());
				}
				const blob = new Blob(chunks, { type: response.headers.get('Content-Type') || '' });
				if (maxBytes && blob.size > maxBytes) throw new ApiError(MODEL_TOO_BIG);
				const record = { key: file.url, blob, size: blob.size, name: file.name, kind: file.kind, savedAt: Date.now() };
				try {
					await idb('files', 'readwrite', store => store.put(record));
				} catch (error) {
					toast('휴대폰 저장 공간에 남기지 못했습니다. 이번에만 보입니다.');
				}
				const entry = { url: URL.createObjectURL(blob), blob, size: blob.size, name: file.name, kind: file.kind, savedAt: record.savedAt };
				saved.files.set(file.url, entry);
				if (forgotten.delete(file.url)) {
					storeForgotten();
				}
				return entry;
			})();
			saved.pending.set(file.url, job);
			job.promise.then(() => saved.pending.delete(file.url), () => saved.pending.delete(file.url));
		}
		if (onProgress) {
			job.listeners.add(onProgress);
		}
		return job.promise;
	}

	async function clearSaved() {
		try {
			await Promise.all([idb('files', 'readwrite', store => store.clear()), idb('reports', 'readwrite', store => store.clear())]);
		} catch (error) {
			// 저장소가 없다.
		}
		saved.files.forEach(entry => URL.revokeObjectURL(entry.url));
		saved.files.clear();
		saved.reports.clear();
	}

/**
	 * 받아 둔 파일을 휴대폰에서 지운다 (keys: 받는 주소). PC 의 원본은 그대로다.
	 * remember 면 작은 이미지라도 저절로 다시 받지 않는다.
	 */
	function forgetFiles(keys, remember) {
		const found = keys.filter(key => saved.files.has(key));
		found.forEach(key => {
			URL.revokeObjectURL(saved.files.get(key).url);
			saved.files.delete(key);
		});
		if (remember) {
			keys.forEach(key => forgotten.add(key));
			storeForgotten();
		}
		if (!found.length) {
			return Promise.resolve();
		}
		return idb('files', 'readwrite', store => {
			found.forEach(key => store.delete(key));
			return null;
		}).catch(() => { /* 다음에 다시 정리한다 */ });
	}

	/** 대화 기록까지 지운 세션에서 휴대폰에 받아 둔 파일(답 속 영상·첨부)도 지운다. */
	function forgetSessionFiles(sessionId) {
		const marks = ['/remote/entry-file?session=' + encodeURIComponent(sessionId) + '&', '/remote/file?session=' + encodeURIComponent(sessionId) + '&'];
		forgetFiles([...saved.files.keys()].filter(key => marks.some(mark => key.startsWith(mark))), false);
	}

	function rememberReport(report) {
		saved.reports.set(report.id, report);
		idb('reports', 'readwrite', store => store.put(report)).catch(() => { /* 다음에 다시 받는다 */ });
		if (saved.reports.size > KEEP_REPORTS) {
			const old = [...saved.reports.values()].sort((a, b) => a.ts - b.ts).slice(0, saved.reports.size - KEEP_REPORTS);
			old.forEach(item => saved.reports.delete(item.id));
			idb('reports', 'readwrite', store => {
				old.forEach(item => store.delete(item.id));
				return null;
			}).catch(() => { /* 다음에 다시 정리한다 */ });
		}
	}

	/** 화면에 들어올 때 한 번 일을 시킨다 (목록의 이미지를 미리 다 받지 않게). */
	const lazyJobs = new WeakMap();
	const lazyObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
		for (const entry of entries) {
			if (entry.isIntersecting) {
				lazyObserver.unobserve(entry.target);
				const run = lazyJobs.get(entry.target);
				lazyJobs.delete(entry.target);
				if (run) {
					run();
				}
			}
		}
	}, { rootMargin: '200px' }) : null;

	function whenVisible(node, run) {
		if (lazyObserver) {
			lazyJobs.set(node, run);
			lazyObserver.observe(node);
		} else {
			run();
		}
	}

	/** 미리보기로 한 번에 보이는 이미지·영상 수. 더 있으면 마지막 칸에 몇 장 남았는지 적고, 누르면 이어서 넘겨 본다. */
	const PREVIEW_TILES = 4;
	/** 보고별 미리보기. 목록을 다시 그려도 같은 것을 써서 영상을 다시 받지 않는다. */
	const previewNodes = new Map();

	/** 보고에 딸린 이미지·영상·3D 모델의 넉넉한 미리보기. 누르면 앙상블 안에서 바로 크게 연다. 없으면 null. */
	function reportPreviews(report) {
		const files = (report.files || []).map((file, index) => ({ file, index }));
		const media = files.filter(({ file }) => file.kind === 'image' || file.kind === 'video');
		const models = files.filter(({ file }) => isModel(file.name));
		if (!media.length && !models.length) {
			return null;
		}
		const kept = previewNodes.get(report.id);
		if (kept) {
			kept.querySelectorAll('.rmedia-tile').forEach(tile => tile.again?.());
			return kept;
		}
		const box = el('div', 'rmedia');
		if (media.length) {
			const grid = el('div', 'rmedia-grid' + (media.length === 1 ? ' one' : ''));
			media.slice(0, PREVIEW_TILES).forEach((item, at) => {
				const tile = previewTile(item.file, () => mediaViewer(media.map(({ file, index }) => ({
					kind: file.kind, src: (savedFile(file) || file).url, label: file.name, sessionId: report.sessionId, report, fileIndex: index, file,
				})), at, { outside: shown => openOutside(shown.file) }));
				if (at === PREVIEW_TILES - 1 && media.length > PREVIEW_TILES) {
					tile.appendChild(el('span', 'rmedia-more', '+' + (media.length - PREVIEW_TILES)));
				}
				grid.appendChild(tile);
			});
			box.appendChild(grid);
		}
		for (const { file, index } of models) {
			const open = button('rmodel', '', () => {
				if (file.size > MAX_MODEL_BYTES) {
					toast(MODEL_TOO_BIG);
					return;
				}
				modelViewer(file, undefined, { sessionId: report.sessionId, report, fileIndex: index });
			});
			const words = el('span', 'rmodel-text');
			words.append(el('span', 'rmodel-name', file.name), el('span', 'rmodel-meta', '3D 모델 · ' + fileSize(file.size)));
			open.append(svgIcon('cube'), words, svgIcon('expand'));
			box.appendChild(tip(open, file.name + ' 3D로 보기'));
		}
		previewNodes.set(report.id, box);
		if (previewNodes.size > KEEP_REPORTS) {
			previewNodes.delete(previewNodes.keys().next().value);
		}
		return box;
	}

	/** 이미지나 영상 하나의 미리보기 칸. 화면에 들어올 때 받는다. */
	function previewTile(file, open) {
		const tile = button('rmedia-tile ' + file.kind, '', open);
		tile.setAttribute('aria-label', FILE_KIND_LABEL[file.kind] + ' ' + file.name + ' 크게 보기');
		const wait = tile.appendChild(el('span', 'rmedia-wait', FILE_KIND_LABEL[file.kind] + ' · ' + fileSize(file.size)));
		let load = () => { };
		const missing = () => {
			wait.textContent = '미리보기 없음 · ' + file.name;
			tile.classList.remove('ready');
			// 끊긴 동안 받지 못했을 수 있다. 목록을 다시 그릴 때 한 번 더 받아 본다.
			tile.again = () => {
				tile.again = null;
				whenVisible(tile, load);
			};
		};
		if (file.kind === 'image') {
			const image = tile.appendChild(el('img'));
			image.alt = '';
			image.decoding = 'async';
			image.addEventListener('load', () => tile.classList.add('ready'));
			image.addEventListener('error', missing);
			const kept = savedFile(file);
			if (kept) {
				image.src = kept.url;
			} else if (file.size <= AUTO_IMAGE_BYTES && !forgotten.has(file.url)) {
				load = () => downloadFile(file).then(loaded => { image.src = loaded.url; }, missing);
				whenVisible(tile, load);
			}
		} else {
			// 영상은 첫 장면만 먼저 받는다. 통째로 받는 것은 보고 화면의 '받아 두기'가 한다.
			const video = tile.appendChild(el('video'));
			video.muted = true;
			video.preload = 'metadata';
			video.setAttribute('playsinline', '');
			video.tabIndex = -1;
			video.addEventListener('loadeddata', () => tile.classList.add('ready'));
			video.addEventListener('error', missing);
			load = () => { video.src = (savedFile(file) || file).url + '#t=0.1'; };
			if (savedFile(file) || file.size <= AUTO_VIDEO_BYTES) { // 큰 영상은 첫 장면만 받으려 해도 많이 받는다. 누르면 그때 받는다.
				whenVisible(tile, load);
			}
			const play = tile.appendChild(el('span', 'rmedia-play'));
			play.appendChild(svgIcon('play'));
		}
		return tile;
	}

	/** 미리보기로 보이지 않는 파일(문서·소리·그 밖)의 작은 타일 줄. 누르면 보고를 펼쳐 그 파일로 간다. 없으면 null. */
	function fileStrip(report, max) {
		const files = (report.files || []).map((file, index) => ({ file, index })).filter(({ file }) => file.kind !== 'image' && file.kind !== 'video' && !isModel(file.name));
		if (!files.length) {
			return null;
		}
		const strip = el('div', 'rfiles');
		strip.setAttribute('aria-label', '딸린 파일: ' + describeFiles(files.map(item => item.file)));
		const shown = files.length > max ? max - 1 : files.length;
		const link = (node, index) => {
			node.href = '#/r/' + report.id;
			node.addEventListener('click', () => { state.reportFocus = index; });
		};
		files.slice(0, shown).forEach(({ file, index }) => {
			const tile = el('a', 'rtile ' + file.kind);
			link(tile, index);
			tile.setAttribute('aria-label', FILE_KIND_LABEL[file.kind] + ' ' + file.name + ' 보기');
			tile.appendChild(el('span', 'rtile-ext', file.kind === 'audio' ? '♪' : (extensionOf(file.name).toUpperCase().slice(0, 4) || '문서')));
			tile.appendChild(el('span', 'rtile-name', file.name));
			if (savedFile(file)) {
				tile.classList.add('saved');
			}
			strip.appendChild(tile);
		});
		if (files.length > shown) {
			const more = el('a', 'rtile more', '+' + (files.length - shown));
			link(more, files[shown].index);
			more.setAttribute('aria-label', '파일 ' + (files.length - shown) + '개 더 보기');
			strip.appendChild(more);
		}
		return strip;
	}

	/** 다른 앱(PDF 보기 등)으로 연다. 휴대폰 앱은 자기 받기 기능으로, 브라우저는 새 탭으로 연다. */
	function openOutside(file) {
		if (bridge && bridge.openFile) {
			bridge.openFile(location.origin + file.url, file.name);
			return;
		}
		const entry = savedFile(file);
		window.open(entry ? entry.url : file.url, '_blank', 'noopener');
	}

	/** APK 를 받아 안드로이드 설치 화면을 띄운다 (휴대폰 앱 2.1.12 부터). 옛 앱은 다운로드 폴더에 저장한다. */
	function installOnDevice(file) {
		if (bridge && bridge.installFile) {
			bridge.installFile(location.origin + file.url, file.name);
			return;
		}
		toast('휴대폰 앱을 새 버전으로 올리면 바로 설치할 수 있습니다. 지금은 다운로드 폴더에 저장합니다.');
		saveToDevice(file);
	}

	/**
	 * 휴대폰의 다운로드 폴더에 파일로 저장한다. 휴대폰 앱은 자기 저장 기능으로(내 파일 › 다운로드),
	 * 브라우저는 받아 둔 것(없으면 PC 에서 받아)을 내려받기로 넘긴다.
	 */
	function saveToDevice(file) {
		if (bridge && bridge.saveFile) {
			bridge.saveFile(location.origin + file.url, file.name);
			return;
		}
		if (bridge && bridge.openFile) {
			toast('휴대폰 앱을 새 버전으로 올리면 다운로드 폴더에 저장할 수 있습니다. 지금은 다른 앱으로 엽니다.');
			openOutside(file);
			return;
		}
		downloadFile(file).then(entry => {
			const link = el('a');
			link.href = entry.url;
			link.download = file.name;
			document.body.appendChild(link);
			link.click();
			link.remove();
		}, error => toast(error instanceof NetworkError ? 'PC에 닿지 않아 받지 못했습니다.' : (error && error.message) || '받지 못했습니다.'));
	}

	/** 3D 모델인지. 서버의 파일 종류는 file 그대로 두고 확장자로만 가린다. */
	function isModel(name) {
		return MODEL_EXTENSIONS.indexOf(extensionOf(name)) >= 0;
	}

	let modelScript = null;
	/** 3D 보기 코드. 크므로 처음 3D 를 열 때만 받는다. 받지 못했으면 다음에 열 때 다시 받는다. */
	function loadModelViewer() {
		if (typeof window.ensembleModelViewer === 'function') {
			return Promise.resolve();
		}
		if (!modelScript) {
			modelScript = new Promise((resolve, reject) => {
				const script = el('script');
				const fail = () => {
					modelScript = null;
					script.remove();
					reject(new NetworkError('3D 보기를 불러오지 못했습니다. PC 연결을 확인하고 다시 여세요.'));
				};
				script.src = '/m/modelViewer.js';
				script.onload = () => typeof window.ensembleModelViewer === 'function' ? resolve() : fail();
				script.onerror = fail;
				document.head.appendChild(script);
			});
		}
		return modelScript;
	}

	/**
	 * 3D 모델을 화면 가득 본다. 받아 둔 것이 없으면 받아서 휴대폰에 남긴 뒤 연다.
	 * file: { url, name, size, kind }. onSaved 는 파일이 휴대폰에 있게 되면 불린다.
	 */
	function modelViewer(file, onSaved, context = {}) {
		const overlay = el('div', 'viewer');
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-label', '3D 모델 ' + file.name);
		overlay.tabIndex = -1;
		const body = el('div', 'viewer-body');
		const head = el('div', 'viewer-head');
		head.appendChild(el('div', 'viewer-caption', file.name));
		const stage = el('div', 'viewer-stage');
		const model = el('div', 'viewer-model');
		const note = el('p', 'viewer-model-note', '모델을 준비하는 중…');
		note.setAttribute('role', 'status');
		stage.append(model, note);
		let closed = false;
		let dispose = null;
		const cleanUp = () => {
			const run = dispose;
			dispose = null;
			if (typeof run === 'function') {
				try {
					run();
				} catch (error) {
					console.error(error);
				}
			}
		};
		const close = fromHistory => {
			if (closed) {
				return;
			}
			closed = true;
			document.removeEventListener('keydown', onKey);
			window.removeEventListener('hashchange', onLeave);
			window.removeEventListener('popstate', onLeave);
			cleanUp();
			overlay.remove();
			// 열 때 넣은 뒤로 가기 자리를 걷어 낸다.
			if (fromHistory !== true && history.state && history.state.ensembleViewer) {
				history.back();
			}
		};
		const onLeave = () => close(true);
		let editor, capture;
		const leave = () => {
			editor?.remove();
			editor = null;
			body.inert = false;
			feedback.focus();
		};
		const onKey = event => {
			if (event.key === 'Escape') {
				if (editor?.getAttribute('aria-busy') === 'true') return;
				if (editor) leave();
				else close();
			}
		};
		const feedback = ofModule('media-feedback', button('viewer-close', '피드백', () => {
			if (!capture || editor) return;
			try {
				const { image, detail } = capture();
				editor = feedbackPanel({ ...context, kind: 'model', label: '3D · ' + file.name + detail }, image, leave, close);
				overlay.appendChild(editor);
				body.inert = true;
				editor.focus();
			} catch {
				toast('현재 3D 화면을 캡처하지 못했습니다.');
			}
		}));
		feedback.disabled = true;
		head.appendChild(feedback);
		head.appendChild(iconButton('external', '다른 앱으로 열기', () => openOutside(file), 'viewer-tool'));
		head.appendChild(iconButton('close', '닫기', () => close(), 'viewer-close'));
		body.append(head, stage);
		overlay.appendChild(body);
		document.addEventListener('keydown', onKey);
		window.addEventListener('hashchange', onLeave);
		history.pushState({ ensembleViewer: true }, '');
		window.addEventListener('popstate', onLeave);
		document.body.appendChild(overlay);
		overlay.focus();

		(async () => {
			const entry = await downloadFile(file, (loaded, total) => {
				note.textContent = '받는 중 ' + (total ? Math.min(100, Math.round(loaded / total * 100)) + '% · ' : '') + fileSize(loaded) + (total ? ' / ' + fileSize(total) : '');
			}, MAX_MODEL_BYTES);
			if (onSaved) {
				onSaved();
			}
			if (closed) {
				return;
			}
			if (entry.size > MAX_MODEL_BYTES) {
				throw new ApiError(MODEL_TOO_BIG);
			}
			note.textContent = '모델을 여는 중…';
			const [bytes] = await Promise.all([entry.blob.arrayBuffer(), loadModelViewer()]);
			if (closed) {
				return;
			}
			// 큰 모델은 읽는 동안 화면이 멈추므로 안내 글이 먼저 그려지게 한 박자 쉰다.
			await new Promise(resolve => setTimeout(resolve, 50));
			if (closed) {
				return;
			}
			dispose = await window.ensembleModelViewer(model, bytes, file.name, undefined, take => {
				if (closed) return;
				capture = take;
				feedback.disabled = false;
			});
			if (closed) {
				cleanUp();
				return;
			}
			note.remove();
		})().catch(error => {
			if (closed) {
				return;
			}
			if (!(error instanceof NetworkError || error instanceof ApiError)) {
				console.error(error);
			}
			model.textContent = '';
			note.textContent = error instanceof NetworkError || error instanceof ApiError ? error.message : '3D 모델을 열지 못했습니다. 파일이 깨졌거나 휴대폰에서 열 수 없는 형식입니다.';
		});
	}

	/** 보고 화면의 파일 하나. 받아 둔 것은 바로, 아니면 받거나 바로 재생한다. */
	function fileView(file, index, sessionId, report) {
		const box = el('div', 'rfile ' + file.kind);
		box.dataset.index = String(index);
		const media = el('div', 'rfile-media');
		box.appendChild(media);
		const bar = el('div', 'rfile-progress');
		const fill = el('span');
		bar.appendChild(fill);
		bar.hidden = true;
		box.appendChild(bar);
		const foot = el('div', 'rfile-foot');
		foot.appendChild(el('span', 'rfile-name', file.name));
		const status = el('span', 'rfile-status', fileSize(file.size));
		foot.appendChild(status);
		box.appendChild(foot);
		const actions = el('div', 'rfile-actions');
		box.appendChild(actions);
		if (report && isShownReport(report)) foot.appendChild(reportFeedbackButton(report, index));

		const forget = async () => {
			await forgetFiles([file.url], true);
			toast('휴대폰에서 지웠습니다. PC 원본은 남아 있습니다.');
			box.replaceWith(fileView(file, index, sessionId, report));
		};
		const markSaved = () => {
			box.classList.add('saved');
			status.textContent = fileSize(file.size) + ' · 휴대폰에 있음';
			// 휴대폰에 있으니 받기·PC 에서 바로 재생 단추는 더 필요 없다.
			actions.querySelectorAll('.save, .stream').forEach(node => node.remove());
			if (!actions.querySelector('.rfile-forget')) {
				actions.appendChild(iconButton('trash', '휴대폰에서 지우기 (PC 원본은 남음)', forget, 'rfile-forget'));
			}
		};
		/** 그림·영상 위 오른쪽 위의 크게 보기 단추. */
		const expandButton = run => iconButton('expand', file.kind === 'video' ? '화면 가득 보기' : '크게 보기', run, 'media-expand');
		const missing = message => {
			media.textContent = '';
			media.appendChild(el('p', 'rfile-missing', message || '원본 파일을 찾을 수 없습니다. 옮겨졌거나 지워졌을 수 있습니다.'));
			actions.textContent = '';
		};
		/** 받아서 휴대폰에 남긴 뒤 show(받은 것). */
		const fetchThen = show => {
			actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
			bar.hidden = false;
			fill.style.width = '0%';
			status.textContent = '받는 중…';
			downloadFile(file, (loaded, total) => {
				const percent = total ? Math.min(100, Math.round(loaded / total * 100)) : 0;
				fill.style.width = percent + '%';
				status.textContent = '받는 중 ' + percent + '% · ' + fileSize(loaded) + ' / ' + fileSize(total);
			}).then(entry => {
				bar.hidden = true;
				actions.querySelectorAll('button').forEach(node => { node.disabled = false; });
				markSaved();
				show(entry);
			}, error => {
				bar.hidden = true;
				actions.querySelectorAll('button').forEach(node => { node.disabled = false; });
				status.textContent = fileSize(file.size);
				if (error instanceof NetworkError) {
					toast('PC에 닿지 않아 받지 못했습니다.');
				} else {
					missing(error && error.message);
				}
			});
		};
		const saveButton = (label, show) => {
			const node = button('secondary save', label, () => fetchThen(show));
			actions.appendChild(node);
			return node;
		};

		const entry = savedFile(file);
		if (entry) {
			markSaved();
		}
		if (file.kind === 'image') {
			const showImage = loaded => {
				media.textContent = '';
				const image = el('img');
				image.alt = file.name;
				image.src = loaded.url;
				const enlarge = () => mediaViewer([{ kind: 'image', src: loaded.url, label: file.name, sessionId, report, fileIndex: index }], 0);
				image.addEventListener('click', enlarge);
				media.appendChild(image);
				media.appendChild(expandButton(enlarge));
			};
			if (entry) {
				showImage(entry);
			} else {
				media.appendChild(el('div', 'rfile-wait', '이미지 · ' + fileSize(file.size)));
				if (file.size <= AUTO_IMAGE_BYTES && !forgotten.has(file.url)) {
					fetchThen(showImage);
				} else {
					saveButton('받아서 보기', showImage);
				}
			}
			actions.appendChild(button('secondary', '다른 앱으로 열기', () => openOutside(file)));
		} else if (file.kind === 'video' || file.kind === 'audio') {
			let player = null;
			const play = (src, start) => {
				media.textContent = '';
				player = el(file.kind);
				player.controls = true;
				player.preload = 'metadata';
				player.setAttribute('playsinline', '');
				player.addEventListener('error', () => missing(src.startsWith('blob:') ? '이 휴대폰에서 재생할 수 없는 형식입니다. "다른 앱으로 열기" 를 쓰세요.' : '재생하지 못했습니다. 원본이 옮겨졌거나 휴대폰이 이 형식을 틀 수 없습니다.'));
				player.src = src;
				media.appendChild(player);
				if (file.kind === 'video') {
					media.appendChild(expandButton(() => {
						const time = player.currentTime;
						player.pause();
						mediaViewer([{ kind: 'video', src, label: file.name, sessionId, report, fileIndex: index }], 0, { time, onClose: at => { player.currentTime = at; } });
					}));
				}
				if (start) {
					player.play().catch(() => { /* 사용자가 직접 누른다 */ });
				}
			};
			if (entry) {
				play(entry.url, false);
			} else {
				media.appendChild(el('div', 'rfile-wait', FILE_KIND_LABEL[file.kind] + ' · ' + fileSize(file.size)));
				actions.appendChild(button('primary stream', '바로 재생', () => play(file.url, true)));
				saveButton('받아 두기', loaded => {
					// 바로 재생 중이면 끊지 않는다. 다음에 열 때부터 휴대폰의 것을 튼다.
					if (!player || player.paused) {
						play(loaded.url, false);
					}
				});
			}
			actions.appendChild(button('secondary', '다른 앱으로 열기', () => openOutside(file)));
		} else {
			const extension = extensionOf(file.name);
			const card = el('div', 'rfile-doc');
			card.appendChild(el('span', 'rtile-ext', extension.toUpperCase().slice(0, 4) || '문서'));
			card.appendChild(el('span', 'rfile-doc-name', file.name));
			media.appendChild(card);
			const html = extension === 'html' || extension === 'htm';
			const textual = TEXT_EXTENSIONS.indexOf(extension) >= 0;
			const preview = loaded => {
				loaded.blob.text().then(text => {
					const area = el('div', 'rfile-preview' + (html ? ' html' : ''));
					if (html) {
						const frame = el('iframe');
						// 스크립트·양식·이동을 모두 막은 채로 보여 준다.
						frame.setAttribute('sandbox', '');
						frame.title = file.name;
						frame.srcdoc = text;
						area.appendChild(frame);
					} else if (extension === 'md' || extension === 'markdown') {
						area.appendChild(markdown(plainLinks(text.slice(0, 200000))));
					} else {
						area.appendChild(el('pre', null, text.slice(0, 200000)));
					}
					media.appendChild(area);
				}, () => missing('파일을 읽지 못했습니다.'));
			};
			if (html || textual) {
				if (entry) {
					preview(entry);
				} else if (file.size <= AUTO_TEXT_BYTES && !forgotten.has(file.url)) {
					fetchThen(preview);
				} else {
					saveButton('받아서 보기', preview);
				}
			} else if (!entry) {
				saveButton('받아 두기', () => { /* 받아 두면 다른 앱으로 열 때도 바로 연다 */ });
			}
			const model = isModel(file.name) && file.size <= MAX_MODEL_BYTES;
			if (model) {
				actions.prepend(button('primary', '3D로 보기', () => modelViewer(file, markSaved, { sessionId, report, fileIndex: index })));
			} else if (isModel(file.name)) {
				media.appendChild(el('p', 'rfile-missing', MODEL_TOO_BIG));
			}
			// APK 는 "설치" 단추가 따로 있으니(휴대폰 앱) 다른 앱으로 열기를 두지 않는다 (검사 없는 설치 길이 되지 않게).
			if (!(bridge && extension === 'apk')) {
				actions.appendChild(button(textual || html || model ? 'secondary' : 'primary', extension === 'pdf' ? 'PDF 열기' : '다른 앱으로 열기', () => openOutside(file)));
			}
		}
		// 휴대폰 앱이면 APK 는 받아서 바로 설치 화면을 띄운다 (브라우저는 설치할 수 없어 단추를 두지 않는다).
		if (bridge && extensionOf(file.name) === 'apk') {
			actions.appendChild(button('primary rfile-install', '설치', () => installOnDevice(file)));
		}
		// 휴대폰의 다운로드 폴더에 파일로 남긴다 (앱 안에 받아 두는 것과 따로).
		actions.appendChild(button('secondary rfile-download', '다운로드', () => saveToDevice(file)));
		// 휴대폰에서 지우기 단추는 늘 맨 끝에 둔다.
		const forgetNode = actions.querySelector('.rfile-forget');
		if (forgetNode) {
			actions.appendChild(forgetNode);
		}
		return box;
	}

	function knownReport(id) {
		return saved.reports.get(id)
			|| ((state.snapshot && state.snapshot.reports) || []).find(report => report.id === id)
			|| (state.reports || []).find(report => report.id === id)
			|| null;
	}

	let reportPage = null;

	/** 보고 하나: 전문, 이미지, 영상, 문서. 받아 둔 보고는 PC 에 묻지 않고 바로 그린다. */
	function renderReportPage(id) {
		root.textContent = '';
		const bar = header('보고', '', { back: '#/reports' });
		root.appendChild(bar);
		root.appendChild(offlineBanner());
		const page = el('main', 'report-page');
		root.appendChild(page);
		const view = { id, focus: state.reportFocus, position: positions.get(state.lastHash) };
		// 늦게 도착한 본문·이미지가 높이를 바꿔도 직접 스크롤한 뒤에는 위치를 강제하지 않는다.
		const release = () => {
			view.focus = undefined;
			view.position = undefined;
		};
		for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
			page.addEventListener(type, release, { passive: true });
		}
		const align = () => {
			if (reportPage !== view) return;
			if (view.focus !== undefined) {
				page.querySelector('.rfile.focused')?.scrollIntoView({ block: 'center' });
			} else if (view.position) {
				restorePosition(page, view.position);
			}
		};
		page.addEventListener('load', align, true);
		page.addEventListener('loadedmetadata', align, true);
		state.reportFocus = undefined;
		reportPage = view;

		const draw = (report, full) => {
			if (reportPage !== view) {
				return;
			}
			const titles = bar.querySelector('.bar-titles');
			titles.textContent = '';
			titles.appendChild(el('div', 'bar-title', report.kind === 'instruction' ? '관리 → ' + ((report.targets && report.targets.length) || 0) + '개 세션' : report.kind === 'system' && !report.sessionId ? '앙상블' : report.sessionName || '지워진 세션'));
			titles.appendChild(el('div', 'bar-sub', (REPORT_KIND_LABEL[report.kind] || '보고') + ' · ' + ago(report.ts)));

			const focus = view.focus;
			const position = view.position || (page.querySelector('.report-head') ? readPosition(page) : null);
			page.textContent = '';
			const head = el('section', 'report-head report ' + report.kind);
			const top = el('div', 'report-top');
			top.appendChild(el('span', 'report-mark', REPORT_MARK[report.kind] || '·'));
			top.appendChild(el('span', 'report-who', REPORT_KIND_LABEL[report.kind] || '보고'));
			top.appendChild(el('span', 'report-time', new Date(report.ts).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })));
			head.appendChild(top);
			const meta = [];
			if (report.durationMs !== undefined && report.kind !== 'question') {
				meta.push('걸린 시간 ' + span(report.durationMs));
			}
			if (report.files && report.files.length) {
				meta.push(describeFiles(report.files));
			}
			if (report.kind === 'instruction' && report.targets && report.targets.length) {
				meta.push('받은 세션: ' + report.targets.join(', '));
			}
			if (meta.length) {
				head.appendChild(el('div', 'report-meta', meta.join(' · ')));
			}
			const links = el('div', 'report-links');
			if (report.sessionId && sessionOf(report.sessionId)) {
				const open = el('a', 'report-open', '대화 열기 ›');
				open.href = '#/s/' + report.sessionId;
				links.appendChild(open);
			}
			if (report.issueKey) {
				const task = el('a', 'report-open', report.issueKey + ' 일감 ›');
				task.href = '#/t/' + encodeURIComponent(report.issueKey);
				links.appendChild(task);
			}
			if (isShownReport(report)) links.appendChild(reportFeedbackButton(report));
			if (links.childNodes.length) head.appendChild(links);
			page.appendChild(head);

			const body = markdown(plainLinks(full ? (report.body || report.text) : report.text));
			body.classList.add('report-body');
			page.appendChild(body);
			if (!full) {
				page.appendChild(el('p', 'muted report-more', '전문을 불러오는 중…'));
			}

			const files = report.files || [];
			for (const kind of ['image', 'video', 'model', 'audio', 'document', 'file']) {
				const group = files.map((file, index) => ({ file, index })).filter(item => fileGroup(item.file) === kind);
				if (!group.length) {
					continue;
				}
				const section = el('section', 'rgroup ' + kind);
				section.appendChild(el('h3', 'section-title', FILE_KIND_LABEL[kind] + ' ' + group.length));
				group.forEach(item => section.appendChild(fileView(item.file, item.index, report.sessionId, report)));
				page.appendChild(section);
			}
			if (focus !== undefined) {
				const target = page.querySelector('.rfile[data-index="' + focus + '"]');
				if (target) {
					target.classList.add('focused');
					requestAnimationFrame(align);
				}
			} else {
				restorePosition(page, position);
			}
		};

		const cached = knownReport(id);
		const full = !!cached && (cached.body !== undefined || !cached.long);
		if (cached) {
			draw(cached, full);
		} else {
			page.appendChild(el('p', 'boot', '보고를 불러오는 중…'));
		}
		if (cached && cached.body !== undefined) {
			return; // 보고는 바뀌지 않는다. 받아 둔 것을 그대로 쓴다.
		}
		api('/api/report', { id }).then(report => {
			rememberReport(report);
			if (!full) {
				draw(report, true);
			}
		}, error => {
			if (reportPage !== view || cached) {
				return;
			}
			page.textContent = '';
			page.appendChild(el('p', 'boot', error instanceof NetworkError ? 'PC에 닿지 않습니다. 연결되면 다시 여세요.' : error.message || '보고를 불러오지 못했습니다.'));
		});
	}

	// ---- 보고 ----

	let reportsView = null;

	async function renderReports() {
		root.textContent = '';
		root.appendChild(homeHeader('#/reports'));
		root.appendChild(tabs('#/reports'));
		root.appendChild(offlineBanner());
		if (isWide()) {
			// 넓은 화면: 목록과 거르기는 왼쪽에 있다. 고른 보고가 여기에 열린다.
			root.appendChild(placeholder('reports', '왼쪽에서 보고를 고르면 전문과 파일이 여기에 열립니다.'));
			await refreshReports();
			return;
		}
		const filters = el('div', 'stats filters');
		filters.setAttribute('role', 'toolbar');
		filters.setAttribute('aria-label', '보고 거르기');
		const list = el('main', 'list report-list');
		root.appendChild(filters);
		// 검색 칸은 draw 가 다시 만들지 않는다 (입력 중 포커스가 날아가지 않게).
		root.appendChild(reportSearchBox(() => drawList()));
		root.appendChild(list);
		const drawList = () => {
			const position = list.querySelector('.report') ? readPosition(list) : positions.get('#/reports');
			list.textContent = '';
			if (!state.reports) {
				list.appendChild(el('p', 'boot', '보고를 불러오는 중…'));
				return;
			}
			const shown = shownReports(state.reports);
			if (!shown.length) {
				list.appendChild(el('p', 'boot', noReportsText(state.reports)));
				return;
			}
			shown.forEach(report => list.appendChild(reportItem(report)));
			restorePosition(list, position);
		};
		const draw = () => {
			filters.textContent = '';
			for (const [id, label] of REPORT_FILTERS) {
				const chip = button('stat small' + (state.reportFilter === id ? ' on' : ''), label, () => {
					state.reportFilter = id;
					draw();
				});
				chip.setAttribute('aria-pressed', String(state.reportFilter === id));
				filters.appendChild(chip);
			}
			drawList();
		};
		reportsView = draw;
		draw();
		await refreshReports();
	}

	async function refreshReports() {
		try {
			const result = await api('/api/reports', { limit: 200 });
			state.reports = result.reports;
		} catch (error) {
			if (!(error instanceof NetworkError)) {
				toast(error.message || '보고를 불러오지 못했습니다.');
			}
		}
		if (reportsView && location.hash === '#/reports') {
			reportsView();
		}
		if (sideMode() === 'reports') {
			drawSide();
		}
	}

	// ---- AI일감 ----
	// PC 의 AI일감 보드와 일감 흐름을 휴대폰에서 본다.
	// 흐름의 배치(줄·칸)와 작업 시간은 PC 가 흐름 그래프와 같은 코드로 계산해 내려주므로 PC 와 같은 그림이 된다.

	const TASK_COLUMNS = [['unknown', '보류'], ['todo', '예정'], ['doing', '진행'], ['review', '검토'], ['done', '완료']];
	const TASK_KIND_LABEL = {
		born: '일감 생김', assign: '배정', start: '시작', work: '작업 시작', step: '단계 끝', message: '메시지', handoff: '인계', question: '질문', answer: '답변',
		feedback: '피드백', fork: '나눔 (도우미)', join: '합침 (도우미 결과)', status: '상태', commit: '커밋', push: '올림', note: '메모', report: '보고',
	};

	function taskStatusLabel(status) {
		const column = TASK_COLUMNS.find(item => item[0] === status);
		return column ? column[1] : status;
	}

	function taskKindLabel(event) {
		if (event.kind === 'message') {
			return event.fromSessionId ? '세션 메시지' : '지시';
		}
		if (event.kind === 'commit' && event.vcs === 'p4') {
			return '제출';
		}
		return TASK_KIND_LABEL[event.kind] || event.kind;
	}

	/** 걸린 시간을 짧게: 40초, 12분, 3시간 5분, 2일 4시간 (PC 와 같다). */
	function span(ms) {
		const minutes = Math.floor(ms / 60000);
		if (minutes < 1) {
			return Math.max(0, Math.round(ms / 1000)) + '초';
		}
		if (minutes < 60) {
			return minutes + '분';
		}
		const hours = Math.floor(minutes / 60);
		if (hours < 24) {
			return minutes % 60 ? hours + '시간 ' + (minutes % 60) + '분' : hours + '시간';
		}
		return hours % 24 ? Math.floor(hours / 24) + '일 ' + (hours % 24) + '시간' : Math.floor(hours / 24) + '일';
	}

	function clockText(ts) {
		const date = new Date(ts);
		return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
	}

	function dayText(ts) {
		const date = new Date(ts);
		return (date.getMonth() + 1) + '월 ' + date.getDate() + '일';
	}

	/** 커밋 해시는 앞 10자리만 보인다. 변경 목록 번호는 그대로. */
	function shortChange(cl) {
		return /^[0-9a-f]{11,40}$/.test(cl) ? cl.slice(0, 10) : cl;
	}

	/** 그림과 짧은 글로 된 칩. 뜻(label)은 길게 누르거나 마우스를 올리면 보인다. */
	function iconChip(className, icon, text, label) {
		const chip = el('span', className);
		chip.appendChild(svgIcon(icon));
		chip.appendChild(el('span', null, text));
		return tip(chip, label);
	}

	/** 작업 시간의 설명: 걸린 시간, 그리고 에이전트마다 일한 시간의 합이 다르면 그것도. */
	function workTip(title, workMs, agentMs) {
		return title + ' ' + span(workMs) + (Math.abs(agentMs - workMs) >= 60000 ? ' · 에이전트마다 일한 시간을 더하면 ' + span(agentMs) : '');
	}

	/** 완성도 막대. 값이 없으면 막대는 비우고 "—" 로 보인다. */
	function progressBar(progress, done) {
		const known = typeof progress === 'number';
		const row = el('div', 'tprogress' + (done ? ' done' : ''));
		row.setAttribute('role', 'progressbar');
		row.setAttribute('aria-valuemin', '0');
		row.setAttribute('aria-valuemax', '100');
		if (known) {
			row.setAttribute('aria-valuenow', String(progress));
		}
		const track = el('div', 'progress-track');
		const fill = el('span', 'progress-fill');
		fill.style.width = (known ? progress : 0) + '%';
		track.appendChild(fill);
		row.appendChild(track);
		row.appendChild(el('span', 'tprogress-value', known ? progress + '%' : '—'));
		return row;
	}

	/** 일감 전체의 작업 시간, 생긴 때부터 걸린 시간, 참여한 에이전트 수. 끝났으면 총합이다. */
	function taskTotals(parent, task, className) {
		const done = task.status === 'done';
		if (task.workMs > 0) {
			const title = done ? '총 작업 시간' : '지금까지 작업 시간';
			parent.appendChild(iconChip(className, 'clock', span(task.workMs), workTip(title, task.workMs, task.agentMs)));
		}
		if (task.createdAt) {
			const elapsed = (task.closedAt || Date.now()) - task.createdAt;
			const title = task.closedAt ? '생긴 때부터 끝날 때까지' : '생긴 지';
			parent.appendChild(iconChip(className, 'calendar', span(elapsed), title + ' ' + span(elapsed)));
		}
		const agents = done ? '참여한 에이전트' : '지금까지 참여한 에이전트';
		parent.appendChild(iconChip(className, 'agents', String(task.agentCount), agents + ' ' + task.agentCount));
	}

	// -- 보드 --

	let tasksView = null;

	function renderTasks() {
		root.textContent = '';
		root.appendChild(homeHeader('#/tasks'));
		root.appendChild(tabs('#/tasks'));
		root.appendChild(offlineBanner());
		const filters = el('div', 'stats filters task-filters');
		filters.setAttribute('role', 'toolbar');
		filters.setAttribute('aria-label', '일감 상태로 거르기');
		const board = el('main', 'list task-board');
		root.appendChild(filters);
		root.appendChild(board);
		const draw = () => {
			const tasks = (state.tasks || []).filter(task => !task.removedFromBoard);
			filters.textContent = '';
			for (const [id, label] of [['all', '전체']].concat(TASK_COLUMNS)) {
				const count = id === 'all' ? tasks.length : tasks.filter(task => task.status === id).length;
				const chip = button('stat ' + id + (state.taskFilter === id ? ' on' : ''), '', () => {
					state.taskFilter = state.taskFilter === id ? 'all' : id;
					draw();
				});
				chip.setAttribute('aria-pressed', String(state.taskFilter === id));
				chip.appendChild(el('span', 'stat-count', String(count)));
				chip.appendChild(el('span', 'stat-label', label));
				filters.appendChild(chip);
			}
			const scroll = readPosition(board);
			board.textContent = '';
			board.classList.toggle('single', state.taskFilter !== 'all');
			if (!state.tasks) {
				board.appendChild(el('p', 'boot', state.tasksError || '일감을 불러오는 중…'));
				return;
			}
			if (!tasks.length) {
				const empty = el('div', 'empty');
				empty.appendChild(el('h2', null, '일감이 없습니다'));
				empty.appendChild(el('p', null, '에이전트가 일을 시작하면 일감이 생기고, 하는 일이 흐름으로 쌓입니다.'));
				board.appendChild(empty);
				return;
			}
			for (const [status, label] of TASK_COLUMNS) {
				if (state.taskFilter !== 'all' && state.taskFilter !== status) {
					continue;
				}
				const list = tasks.filter(task => task.status === status).sort((a, b) => b.updatedAt - a.updatedAt);
				// 휴대폰에서 전체를 볼 때는 빈 칸을 감춘다. 넓은 화면에서는 PC 보드처럼 다섯 칸을 다 둔다 (CSS).
				const column = el('section', 'task-col ' + status + (list.length ? '' : ' is-empty'));
				const head = el('div', 'task-col-head');
				const mark = el('span', 'task-col-mark');
				mark.appendChild(svgIcon(status));
				head.appendChild(mark);
				head.appendChild(el('span', 'task-col-name', label));
				head.appendChild(el('span', 'task-col-count', String(list.length)));
				column.appendChild(head);
				const cards = el('div', 'task-col-list');
				if (!list.length) {
					cards.appendChild(el('p', 'section-empty', '일감이 없습니다.'));
				}
				list.forEach(task => cards.appendChild(taskCard(task)));
				column.appendChild(cards);
				board.appendChild(column);
			}
			restorePosition(board, scroll);
		};
		tasksView = draw;
		draw();
		refreshTasks();
	}

	let tasksRequest = 0;

	async function refreshTasks() {
		// 겹쳐 보낸 요청은 마지막 것만 쓴다. 늦게 온 옛 응답이 새 목록을 덮지 않게 한다.
		const request = ++tasksRequest;
		try {
			const result = await api('/api/tasks');
			if (request !== tasksRequest) {
				return;
			}
			state.tasks = result.tasks;
			state.tasksError = '';
		} catch (error) {
			if (request !== tasksRequest) {
				return;
			}
			if (!state.tasks) {
				state.tasksError = error instanceof NetworkError ? 'PC에 닿지 않습니다. 연결되면 다시 불러옵니다.' : error.message || '일감을 불러오지 못했습니다.';
			}
		}
		if (tasksView && location.hash === '#/tasks') {
			tasksView();
		}
	}

	/** 일감 카드의 두 번 누르기로 볼 간격. */
	const TASK_DOUBLE_TAP_MS = 250;
	/** 일감별 첫 누름 뒤 기다리는 타이머 (두 번 누름 구분). */
	const taskTapPending = new Map();

	/** 일감의 지금 작업 세션 이름 (일감의 세션 목록에서 찾는다). */
	function workSessionName(task) {
		const id = task && task.workSession && task.workSession.id;
		const found = id && task.sessions ? task.sessions.find(session => session.id === id) : null;
		return found && found.name ? found.name : '세션';
	}

	/** 일감을 지금 작업하는(또는 마지막으로 일하고 쉬는) 세션의 대화로 간다. 없으면 알린다. */
	function openWorkSession(task) {
		if (task && task.workSession && task.workSession.id) {
			location.hash = '#/s/' + task.workSession.id;
			return;
		}
		toast('지금 이 일감을 맡은 세션이 없습니다. 마지막으로 일한 세션이 다른 일을 하거나 닫혔습니다.');
	}

	// 화면 데이터는 로컬 저장소에 쓰지 않는다.
	let newAttachments = [];
	let creatingSession = false;

	async function openFeedbackDraft(fields, attachments = [], viewer) {
		const draft = state.newDraft;
		const from = location.hash;
		if (creatingSession) { toast('새 세션을 만드는 중입니다.'); return false; }
		if ((draft.name || draft.message || draft.cwd || draft.hadScreen || newAttachments.length) &&
			!await ask('새 세션 초안 교체', '작성 중인 이름, 첫 메시지, 폴더와 첨부를 새 피드백 초안으로 바꿀까요?', '교체', viewer)) {
			return false;
		}
		if (creatingSession || location.hash !== from || state.newDraft !== draft || (viewer && !viewer.isConnected)) return false;
		releaseAttachments(newAttachments);
		newAttachments = attachments;
		state.newDraft = { ...draft, reportFile: undefined, reportFeedback: undefined, ...fields, hadScreen: !!attachments.length };
		saveDrafts(true);
		// 뷰어의 방문 기록을 교체해 뒤로 가기와 화면 전환이 경합하지 않게 한다.
		if (viewer) location.replace('#/new');
		else location.hash = '#/new';
		return true;
	}

	function reportContext(report) {
		return ['[보고서 피드백] ' + [report.issueKey, report.sessionName || report.sessionId, report.id].filter(Boolean).join(' · '),
			report.body || report.text, '기존 일감은 그대로 두고 새 일감으로 진행해 주세요.'].filter(Boolean).join('\n');
	}

	function reportFileRef(report, index) {
		const file = report?.files?.[index];
		return report && isShownReport(report) && file ? { id: report.id, index, name: file.name } : undefined;
	}

	/** 보고 피드백을 받을 수 있는 담당이면 그 ID. 도우미·리뷰어는 사용자의 피드백을 받지 않는다. */
	function feedbackOwner(id) {
		const session = id ? sessionOf(id) : undefined;
		return session && !isHelperSession(session) && !session.reviewer ? session.id : undefined;
	}

	/** 보고 피드백을 받을 곳. 열린 일감이면 지금 담당(id), 완료·지운 일감이나 담당이 없는 보고는 새 세션(fresh). PC 의 reportTarget 과 같은 규칙이다. */
	function reportDestination(report) {
		const key = report.issueKey;
		let id;
		if (!key) {
			const session = sessionOf(report.sessionId);
			// 그 세션이 그사이 맡은 다른 일감이 검토 중이면, 이 보고의 피드백으로 그 일감을 되돌리지 않는다.
			id = session && !session.reviewing && !session.reviewLocked ? session.id : undefined;
		} else {
			const owners = state.snapshot?.reportOwners;
			const card = owners ? undefined : boardCards()?.find(item => item.issueKey === key);
			id = feedbackOwner(owners ? Object.hasOwn(owners, key) && owners[key] : card?.mainHolds && card.mainId);
		}
		return id ? { id } : { fresh: true };
	}

	/** 보내기 직전에 PC 의 지금 상태로 한 번 더 본다. 받을 곳이 바뀌었으면 moved 오류를 낸다. */
	async function checkReportDestination(report, route) {
		const task = report.issueKey && (await api('/api/tasks')).tasks.find(item => item.issueKey === report.issueKey);
		const id = !report.issueKey ? reportDestination(report).id
			: task && task.status !== 'done' && task.workSession?.working ? feedbackOwner(task.workSession.id) : undefined;
		if (id !== route.id) {
			throw Object.assign(new Error('받는 곳이 바뀌었습니다. 확인하고 다시 보내세요.'), { moved: true });
		}
		return task || undefined;
	}

	/** 담당에게 쓰다 만 보고 피드백(글·첨부). 판을 닫거나 받는 곳이 바뀌어도 남는다. */
	const reportReplies = new Map();

	/** 보고 피드백을 지금 받을 곳으로 연다. 열었으면 true. */
	async function openReportFeedback(report, ref) {
		const place = report.id + ':' + (ref ? ref.index : '');
		let route = reportDestination(report);
		try {
			await checkReportDestination(report, route).catch(async error => {
				if (!error.moved) throw error;
				await loadSnapshot(); // 화면이 아직 모르는 변화다
				route = reportDestination(report);
				await checkReportDestination(report, route);
			});
		} catch (error) {
			toast(error.message);
			return false;
		}
		const kept = reportReplies.get(place) || { text: '', files: [] };
		if (!route.fresh) {
			reportReplies.set(place, kept);
			openReviewFeedback(report.issueKey, sessionOf(route.id), { report, route, ref, kept, place });
			return true;
		}
		const opened = await openFeedbackDraft({
			reportFile: ref,
			reportFeedback: true,
			name: ('피드백 · ' + (ref?.name || report.sessionName || report.issueKey || report.id)).slice(0, 80),
			message: reportContext(report) + (ref ? '\n대상 파일 · ' + ref.name : '') + '\n\n피드백: ' + kept.text,
			cwd: report.feedbackCwd || sessionOf(report.sessionId)?.cwd || '',
		}, kept.files);
		if (opened) reportReplies.delete(place);
		return opened;
	}

	function reportFeedbackButton(report, index) {
		const node = button('chip-button report-feedback', '', event => {
			event.stopPropagation();
			return openReportFeedback(report, reportFileRef(report, index));
		});
		// 보고는 그대로여도 일감이 완료되거나 담당이 바뀌면 이름을 고친다 (renderForSnapshot).
		node.relabel = () => {
			const text = reportDestination(report).fresh ? '새 세션으로 피드백' : '담당 세션에 피드백';
			if (node.textContent !== text) node.textContent = text;
		};
		node.relabel();
		return node;
	}

	function doneFeedbackButton(task) {
		return button('chip-button', '새 세션으로 피드백', event => {
			event.stopPropagation();
			clearTimeout(taskTapPending.get(task.issueKey));
			taskTapPending.delete(task.issueKey);
			const owner = task.workSession && sessionOf(task.workSession.id);
			const title = task.issueKey + ' ' + (task.title || '(제목 없음)');
			return openFeedbackDraft({
				name: ('피드백 · ' + title).slice(0, 80),
				message: [
					'[완료 일감 피드백] ' + title,
					task.purpose && '원래 요청: ' + task.purpose,
					task.changes?.length && '관련 변경: ' + task.changes.join(', '),
					'기존 일감은 완료 상태로 두고 새 일감으로 진행해 주세요.',
					'\n피드백: ',
				].filter(Boolean).join('\n'),
				cwd: task.feedbackCwd || task.workSession?.cwd || owner?.cwd || '',
			});
		});
	}

	/** 일감을 맡은 세션에 더 빨리 하라고 시킨다 (받을 세션은 PC 가 고른다). 검토·완료 일감에는 두지 않는다. */
	function hurryTaskButton(task, className) {
		const node = iconButton('hurry', '빨리 진행 · 나눌 수 있는 일은 도우미 세션이 받습니다', async event => {
			event.stopPropagation();
			clearTimeout(taskTapPending.get(task.issueKey));
			taskTapPending.delete(task.issueKey);
			if (node.disabled) {
				return;
			}
			node.disabled = true;
			try {
				const result = await api('/api/hurry-task', { issueKey: task.issueKey });
				toast(result.sessionName + '에게 ' + task.issueKey + ' 빨리 진행을 요청했습니다.');
			} catch (error) {
				toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '보내지 못했습니다.'));
			}
			node.disabled = false;
		}, className);
		return ofModule('task-push', node);
	}

	function canHurryTask(task) {
		return task.status !== 'review' && task.status !== 'done';
	}

	/** 검토 중인 일감을 완료로 보낸다. 되돌리기 어려우니 먼저 묻는다. */
	async function approveTaskFromPhone(issueKey, title) {
		if (!await ask('검토 완료', issueKey + (title ? ' ' + title : '') + ' 일감을 완료로 보낼까요?', '완료로 보내기')) {
			return;
		}
		try {
			await api('/api/approve-task', { issueKey });
			toast(issueKey + ' 일감을 완료로 보냈습니다.');
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 완료 여부를 확인하지 못했습니다.' : (error.message || '완료로 보내지 못했습니다.'));
		}
		refreshTask();
		refreshTasks();
	}

	function approveTaskButton(issueKey, title, className) {
		return iconButton('done', '검토 완료 · 완료로 보내기', event => {
			event.stopPropagation();
			clearTimeout(taskTapPending.get(issueKey));
			taskTapPending.delete(issueKey);
			return approveTaskFromPhone(issueKey, title);
		}, className);
	}

	function taskCard(task) {
		const card = el('div', 'task-card ' + task.status);
		card.setAttribute('role', 'link');
		card.tabIndex = 0;
		const open = () => { location.hash = '#/t/' + encodeURIComponent(task.issueKey); };
		// 한 번 누르면 일감 흐름, 두 번 누르면 지금 작업 세션의 대화로 간다.
		// 한 번 누름이 곧바로 화면을 바꾸면 두 번째 누름을 못 받으니, 잠깐(TASK_DOUBLE_TAP_MS) 기다렸다 두 번째가 없으면 연다.
		// 기다림은 일감별로 둔다 (그사이 보드가 새로 그려져 카드가 바뀌어도 두 번 누름으로 본다).
		// 그사이 다른 곳(세션 칩·뒤로 가기)으로 옮겼으면 열지 않는다.
		card.addEventListener('click', () => {
			const waiting = taskTapPending.get(task.issueKey);
			if (waiting) {
				clearTimeout(waiting);
				taskTapPending.delete(task.issueKey);
				openWorkSession(task);
				return;
			}
			const from = location.hash;
			taskTapPending.set(task.issueKey, setTimeout(() => {
				taskTapPending.delete(task.issueKey);
				if (location.hash === from) {
					open();
				}
			}, TASK_DOUBLE_TAP_MS));
		});
		card.addEventListener('keydown', event => {
			if (event.target === card && event.key === 'Enter') {
				event.preventDefault();
				open();
			}
		});
		const top = el('div', 'task-top');
		top.appendChild(el('span', 'chip issue', task.issueKey));
		top.appendChild(el('span', 'task-time', ago(task.updatedAt)));
		if (canHurryTask(task)) {
			top.appendChild(hurryTaskButton(task, 'chip-icon task-hurry'));
		}
		if (task.status === 'review') {
			top.appendChild(approveTaskButton(task.issueKey, task.title, 'chip-icon task-approve'));
		}
		card.appendChild(top);
		card.appendChild(el('div', 'task-title', task.title || '(제목 없음)'));
		if (task.purpose && task.purpose !== task.title) {
			card.appendChild(el('div', 'task-purpose', task.purpose));
		}
		if (typeof task.progress === 'number') {
			card.appendChild(progressBar(task.progress, task.status === 'done'));
		}
		if (task.sessions && task.sessions.length) {
			const row = el('div', 'task-sessions');
			for (const session of task.sessions) {
				const chip = el('a', 'task-session');
				chip.href = '#/s/' + session.id;
				chip.addEventListener('click', event => event.stopPropagation());
				chip.appendChild(el('span', 'dot ' + session.state));
				chip.appendChild(el('span', 'task-session-name', session.name));
				appendSessionKind(chip, session);
				if (session.pendingQuestions) {
					chip.appendChild(el('span', 'badge', '답 필요 ' + session.pendingQuestions));
				}
				tip(chip, session.name + ' 대화 열기 · ' + (STATE_LABEL[session.state] || session.state));
				row.appendChild(chip);
			}
			card.appendChild(row);
		}
		if (task.lastEvent) {
			card.appendChild(el('div', 'task-last', taskKindLabel(task.lastEvent) + ' · ' + task.lastEvent.summary));
		}
		// 좁은 칸에서도 잘리지 않게 그림과 숫자로 보인다. 뜻은 길게 누르면 나온다.
		const foot = el('div', 'task-foot');
		const done = task.status === 'done';
		if (task.workMs > 0) {
			foot.appendChild(iconChip('tchip', 'clock', span(task.workMs), workTip(done ? '총 작업 시간' : '지금까지 작업 시간', task.workMs, task.agentMs)));
		}
		if (task.agentCount > 0) {
			foot.appendChild(iconChip('tchip', 'agents', String(task.agentCount), (done ? '참여한 에이전트 ' : '지금까지 참여한 에이전트 ') + task.agentCount));
		}
		foot.appendChild(iconChip('tchip', 'history', String(task.eventCount), '기록된 사건 ' + task.eventCount));
		if (done) {
			foot.appendChild(doneFeedbackButton(task));
		}
		if (task.changes && task.changes.length) {
			foot.appendChild(iconChip('tchip', 'commit', String(task.changes.length), '올린 변경 ' + task.changes.map(shortChange).join(', ')));
		}
		card.appendChild(foot);
		return card;
	}

	// -- 일감 흐름 --

	let taskPage = null;
	/** 일감 흐름을 받아 올 때마다 늘린다. */
	let taskRequest = 0;
	/** 펼쳐 본 사건 카드. 다시 그려도 펼친 채로 둔다. */
	const expandedEvents = new Set();

	function renderTask(issueKey) {
		root.textContent = '';
		// 기록을 어디까지 내려 읽든 보이게 머리줄에 둔다. 일감을 받아 상태를 안 뒤에 보인다.
		const hurry = hurryTaskButton({ issueKey }, 'task-hurry');
		hurry.hidden = true;
		const bar = header(issueKey, '', {
			back: '#/tasks',
			actions: [{ node: taskZoomTools() }, { icon: 'search', label: '대화 내용 검색', module: 'search', run: () => taskFind ? closeTaskFind(taskPage) : openTaskFind(taskPage) }, { node: hurry, module: 'task-push' }, { node: iconButton('trash', '일감 지우기', () => deleteTaskFromPhone(issueKey), 'task-delete') }],
		});
		root.appendChild(bar);
		root.appendChild(offlineBanner());
		const page = el('main', 'task-page');
		page.appendChild(el('p', 'boot', '일감 흐름을 불러오는 중…'));
		root.appendChild(page);
		const ends = root.appendChild(scrollEnds(page));
		taskPage = { issueKey, bar, page, ends, data: null, first: true, observer: null, frame: 0 };
		bindTaskZoom(taskPage);
		if (taskFind) {
			openTaskFind(taskPage);
		}
		refreshTask();
	}

	// 넓은 화면(태블릿, PC 모드)의 일감 흐름 그래프 배율. 그래프 위 두 손가락·Ctrl+휠과 머리줄 단추로 바꾸고 이 기기에 기억한다.
	const TASK_ZOOM_KEY = 'ens-task-zoom';
	const clampTaskZoom = value => Math.max(0.5, Math.min(2.5, value));
	let taskZoom = 1;
	let taskZoomSave = 0;
	try { taskZoom = clampTaskZoom(Number(localStorage.getItem(TASK_ZOOM_KEY)) || 1); } catch { /* 기본 배율로 연다 */ }

	function taskZoomTools() {
		const tools = el('div', 'task-zoom-tools');
		const step = delta => () => setTaskZoom(Math.round(taskZoom * 10 + delta) / 10);
		const reset = button('task-zoom-reset', Math.round(taskZoom * 100) + '%', () => setTaskZoom(1));
		tools.append(iconButton('zoomOut', '그래프 축소', step(-1)), tip(reset, '그래프 배율 ' + reset.textContent + ' · 원래 크기로'), iconButton('zoomIn', '그래프 확대', step(1)));
		return tools;
	}

	/** 배율을 바꾼다. from 에 있던 내용이 to 자리에 오게 스크롤을 맞춘다 (없으면 화면에 보이는 그래프의 가운데를 지킨다). */
	function setTaskZoom(next, from, to) {
		const view = taskPage;
		if (!view || !isWide()) {
			return;
		}
		const wrap = view.page.querySelector('.tflow-wrap');
		const graph = wrap && wrap.firstElementChild;
		if (wrap && !from) {
			const box = view.page.getBoundingClientRect();
			const area = wrap.getBoundingClientRect();
			const top = Math.max(box.top, area.top);
			from = { x: area.left + area.width / 2, y: Math.max(top, (top + Math.min(box.bottom, area.bottom)) / 2) };
		}
		to = to || from;
		const hit = graph && document.elementFromPoint(from.x, from.y);
		const anchor = graph && (graph.contains(hit) ? hit : graph);
		const old = anchor && anchor.getBoundingClientRect();
		taskZoom = clampTaskZoom(next);
		const reset = view.bar.querySelector('.task-zoom-reset');
		reset.textContent = Math.round(taskZoom * 100) + '%';
		reset.setAttribute('aria-label', '그래프 배율 ' + reset.textContent + ' · 원래 크기로');
		// 벌리는 동안 움직일 때마다 저장하지 않고 멈춘 뒤 한 번만 저장한다.
		clearTimeout(taskZoomSave);
		taskZoomSave = setTimeout(() => {
			try { localStorage.setItem(TASK_ZOOM_KEY, String(taskZoom)); } catch { /* 이번 실행에만 적용 */ }
		}, 300);
		if (!graph) {
			return;
		}
		graph.style.zoom = String(taskZoom);
		const now = anchor.getBoundingClientRect();
		view.page.scrollTop += now.top + (from.y - old.top) / (old.height || 1) * now.height - to.y;
		wrap.scrollLeft += now.left + (from.x - old.left) / (old.width || 1) * now.width - to.x;
		scheduleTaskEdges(view);
	}

	/** 넓은 화면에서만 붙인다. 폭이 700px 을 넘나들면 화면을 새로 그리며 다시 부른다. */
	function bindTaskZoom(view) {
		if (!isWide()) {
			return;
		}
		const page = view.page;
		let pinch = null;
		// 그래프 밖에서는 아무것도 바꾸지 않는다. 다시 그리면 그래프가 새로 생기므로 그때그때 찾는다.
		// 한 손가락을 댄 사이 다시 그리면 그 손가락의 요소는 떨어져 나간다. 그것까지 밖으로 보면 둘째 손가락을 대도 벌어지지 않는다.
		const inGraph = target => target?.isConnected === false || !!page.querySelector('.tflow-wrap')?.contains(target);
		const read = touches => {
			const [a, b] = touches;
			return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1 };
		};
		const start = event => {
			pinch = event.touches.length === 2 && inGraph(event.touches[0].target) && inGraph(event.touches[1].target) ? { ...read(event.touches), zoom: taskZoom } : null;
			view.pinching = !!pinch;
			if (!pinch && view.redraw && taskPage === view) {
				view.redraw = false;
				drawTask(view);
			}
			if (pinch && event.cancelable) {
				event.preventDefault();
			}
		};
		page.addEventListener('touchstart', start, { passive: false });
		page.addEventListener('touchmove', event => {
			if (!pinch || event.touches.length !== 2) {
				return;
			}
			if (event.cancelable) {
				event.preventDefault();
			}
			const now = read(event.touches);
			// 이미 스크롤 중이면(막을 수 없는 이벤트) 브라우저가 손가락을 따라 옮기므로 여기서 또 옮기지 않는다.
			setTaskZoom(pinch.zoom * now.distance / pinch.distance, event.cancelable ? pinch : now, now);
			pinch.x = now.x;
			pinch.y = now.y;
		}, { passive: false });
		page.addEventListener('touchend', start);
		page.addEventListener('touchcancel', start);
		page.addEventListener('wheel', event => {
			if (!event.ctrlKey) {
				return;
			}
			event.preventDefault();
			if (inGraph(event.target)) {
				setTaskZoom(taskZoom * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) / 1000), { x: event.clientX, y: event.clientY });
			}
		}, { passive: false });
	}

	/** 잘못 만들어진 일감을 지운다. 그 일감을 든 세션은 일감에서 풀린다. */
	async function deleteTaskFromPhone(issueKey) {
		const loaded = taskPage && taskPage.issueKey === issueKey && taskPage.data ? taskPage.data.task : undefined;
		const task = loaded || (state.tasks || []).find(item => item.issueKey === issueKey);
		const holding = task && task.sessions ? task.sessions.filter(session => session.state !== 'left').length : 0;
		const holders = holding ? ' 이 일감을 든 세션 ' + holding + '개는 일감에서 풀립니다 (세션은 남습니다).' : '';
		if (!await ask('일감 지우기', issueKey + (task && task.title ? ' ' + task.title : '') + ' 일감을 지울까요? 보드와 목록에서 사라지고 되돌릴 수 없습니다.' + holders, '지우기')) {
			return;
		}
		try {
			await api('/api/delete-task', { issueKey });
			toast(issueKey + ' 일감을 지웠습니다.');
			if (state.tasks) {
				state.tasks = state.tasks.filter(item => item.issueKey !== issueKey);
			}
			location.replace('#/tasks');
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 지우지 못했습니다.' : (error.message || '지우지 못했습니다.'));
		}
	}

	async function refreshTask() {
		const view = taskPage;
		if (!view) {
			return;
		}
		// 겹쳐 보낸 요청은 마지막 것만 쓴다. 늦게 온 옛 흐름이 새 흐름을 덮지 않게 한다.
		const request = ++taskRequest;
		let data;
		try {
			data = await api('/api/task', { issueKey: view.issueKey });
		} catch (error) {
			if (taskPage === view && !view.data && request === taskRequest) {
				view.page.textContent = '';
				view.page.appendChild(el('p', 'boot', error instanceof NetworkError ? 'PC에 닿지 않습니다. 연결되면 다시 엽니다.' : error.message || '일감을 불러오지 못했습니다.'));
			}
			return;
		}
		if (taskPage !== view || request !== taskRequest) {
			return;
		}
		view.data = data;
		drawTask(view);
	}

	function closeTaskPage() {
		if (taskPage) {
			if (taskPage.observer) {
				taskPage.observer.disconnect();
			}
			cancelAnimationFrame(taskPage.frame);
		}
		taskPage = null;
	}

	function drawTask(view) {
		// 벌리는 중에 본문을 새로 만들면 손가락이 닿은 요소가 사라져 이벤트가 끊긴다. 손을 뗀 뒤 그린다.
		if (view.pinching) {
			view.redraw = true;
			return;
		}
		const data = view.data;
		const task = data.task;
		const page = view.page;
		const titles = view.bar.querySelector('.bar-titles');
		view.bar.querySelector('.task-delete').hidden = task?.status === 'review';
		view.bar.querySelector('.task-hurry').hidden = !task || !canHurryTask(task);
		titles.textContent = '';
		titles.appendChild(el('div', 'bar-title', task && task.title ? task.title : view.issueKey));
		titles.appendChild(el('div', 'bar-sub', view.issueKey + (task ? ' · ' + taskStatusLabel(task.status) : '')));

		const atEnd = page.scrollTop + page.clientHeight >= page.scrollHeight - 8;
		const scrollTop = page.scrollTop;
		const oldWrap = page.querySelector('.tflow-wrap');
		const scrollLeft = oldWrap ? oldWrap.scrollLeft : 0;
		if (view.observer) {
			view.observer.disconnect();
			view.observer = null;
		}
		page.textContent = '';
		page.appendChild(taskHero(task, data.events.length));
		if (!data.events.length) {
			page.appendChild(el('p', 'section-empty', '아직 기록된 일이 없습니다. 에이전트가 이 일감의 일을 시작하면 사건이 카드로 쌓입니다.'));
			return;
		}

		const events = new Map(data.events.map(event => [event.id, event]));
		const context = {
			names: data.names || {},
			stepMs: data.work.stepMs || {},
			units: new Map(data.work.units.map(unit => [unit.headId, unit])),
			finalDoneId: undefined,
			live: new Set(data.live || []),
			task,
		};
		if (task && task.status === 'done') {
			for (const event of data.events) {
				if (event.status) {
					context.finalDoneId = event.status === 'done' ? event.id : undefined;
				}
			}
		}

		// 넓은 화면: PC 처럼 왼쪽에 시간 칸, 세션마다 세로 칸을 두고 카드 사이를 선으로 잇는다.
		// 휴대폰: 같은 카드를 시간순 한 줄로 쌓고, 도우미 칸은 조금 들여 쓴다. 날이 바뀌면 날짜를 끼운다.
		const wrap = el('div', 'tflow-wrap');
		const graph = el('div', 'tflow');
		graph.style.setProperty('--cols', String(Math.max(1, data.flow.columns)));
		graph.style.zoom = isWide() ? String(taskZoom) : '';
		const edges = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		edges.setAttribute('class', 'tflow-edges');
		edges.setAttribute('aria-hidden', 'true');
		graph.appendChild(edges);
		wrap.appendChild(graph);
		page.appendChild(wrap);

		const cards = new Map();
		const nodes = data.flow.nodes.filter(node => events.has(node.id)).sort((a, b) => a.row - b.row || a.column - b.column);
		// 줄마다 그 줄에서 가장 이른 사건의 시각. 앞 줄과 같은 시각은 거른다.
		const rowTime = new Map();
		for (const node of nodes) {
			const ts = events.get(node.id).ts;
			rowTime.set(node.row, Math.min(rowTime.has(node.row) ? rowTime.get(node.row) : Infinity, ts));
		}
		let lastDay = '';
		let lastClock = '';
		let lastRow = -1;
		for (const node of nodes) {
			const event = events.get(node.id);
			if (node.row !== lastRow) {
				lastRow = node.row;
				const ts = rowTime.get(node.row);
				const day = dayText(ts);
				const at = clockText(ts);
				if (day !== lastDay || at !== lastClock) {
					const time = el('div', 'tflow-time' + (day !== lastDay ? ' day' : ''));
					time.style.gridRow = String(node.row + 1);
					if (day !== lastDay) {
						time.appendChild(el('span', 'tflow-date', day));
					}
					time.appendChild(el('span', 'tflow-clock', at));
					graph.appendChild(time);
					lastDay = day;
					lastClock = at;
				}
			}
			const card = flowCard(node, event, context);
			graph.appendChild(card);
			cards.set(event.id, card);
		}

		// 끝 카드: 끝났으면 언제, 얼마나 걸렸고 무엇을 올렸는지. 아직이면 지금 완성도.
		const trunk = nodes.filter(node => node.column === 0).pop() || nodes[nodes.length - 1];
		const end = endCard(task, data.events, data.report);
		end.style.gridRow = String(data.flow.rows + 1);
		end.style.gridColumn = String(trunk.column + 2);
		end.style.setProperty('--col', String(trunk.column));
		graph.appendChild(end);
		cards.set('__end__', end);
		view.lines = data.flow.edges.concat([{ from: trunk.id, to: '__end__', kind: 'next' }]);
		view.cards = cards;
		view.graph = graph;
		view.edges = edges;
		if (typeof ResizeObserver === 'function') {
			view.observer = new ResizeObserver(() => scheduleTaskEdges(view));
			view.observer.observe(graph);
		}
		scheduleTaskEdges(view);

		if (view.first) {
			// 처음 열 때 끝난 일감은 태어난 곳부터, 진행 중인 일감은 가장 최근 사건부터 보인다.
			view.first = false;
			page.scrollTop = task && task.status === 'done' ? 0 : page.scrollHeight;
			restorePosition(page);
		} else {
			page.scrollTop = atEnd ? page.scrollHeight : scrollTop;
			wrap.scrollLeft = scrollLeft;
		}
		page.dispatchEvent(new Event('scroll'));
	}

	function taskHero(task, eventCount) {
		const hero = el('section', 'task-hero');
		if (!task) {
			return hero;
		}
		const top = el('div', 'task-hero-top');
		top.appendChild(el('span', 'chip issue', task.issueKey));
		const status = el('span', 'pill task-status ' + task.status, taskStatusLabel(task.status));
		top.appendChild(status);
		if (canHurryTask(task)) {
			top.appendChild(reportAskButton(task.issueKey, task.issueKey, 'chip-icon'));
		}
		hero.appendChild(top);
		const progressed = canHurryTask(task) && progressReport(task);
		if (progressed) {
			hero.appendChild(progressReportLink(progressed));
		}
		if (task.status === 'done') {
			hero.appendChild(doneFeedbackButton(task));
		}
		if (task.purpose) {
			const purpose = el('div', 'task-purpose-line');
			const mark = el('span', 'task-purpose-mark');
			mark.appendChild(svgIcon('target'));
			tip(mark, '목적: 이 일감을 시킨 지시');
			purpose.appendChild(mark);
			purpose.appendChild(el('span', null, task.purpose));
			hero.appendChild(purpose);
		}
		const progress = progressBar(task.progress, task.status === 'done');
		tip(progress, typeof task.progress === 'number' ? '완성도: 에이전트가 알린 단계 가운데 끝낸 비율' : '완성도: 에이전트가 아직 단계를 알리지 않았습니다');
		hero.appendChild(progress);
		if (task.workSession && task.workSession.id) {
			// 지금 작업 세션: 누르면 그 대화로 간다.
			// 완료된 일감은 세션이 새 일을 받을 때까지 일감 표시가 남으므로 '작업 중'이라 하지 않는다.
			const done = task.status === 'done';
			const working = !!task.workSession.working && !done;
			const name = workSessionName(task);
			const line = el('a', 'task-work-session' + (working ? ' working' : ''));
			line.href = '#/s/' + task.workSession.id;
			line.appendChild(el('span', 'dot ' + (working ? 'busy' : 'idle')));
			line.appendChild(el('span', 'task-work-label', done ? '이 일감을 마친 세션' : '지금 작업 세션'));
			line.appendChild(el('span', 'task-work-name', name));
			line.appendChild(el('span', 'task-work-state', done ? '마친 세션' : working ? '작업 중' : '쉬는 중 · 마지막으로 일한 세션'));
			line.appendChild(svgIcon('chevron'));
			tip(line, name + ' 대화 열기');
			hero.appendChild(line);
		}
		const facts = el('div', 'task-facts');
		if (task.createdAt) {
			facts.appendChild(iconChip('tchip', 'born', dayText(task.createdAt) + ' ' + clockText(task.createdAt), task.origin === 'dispatch' ? '생긴 때 · 관리창 지시에서' : '생긴 때'));
		}
		taskTotals(facts, task, 'tchip');
		facts.appendChild(iconChip('tchip', 'history', String(eventCount), '기록된 사건 ' + eventCount));
		if (task.changes && task.changes.length) {
			facts.appendChild(iconChip('tchip', 'commit', String(task.changes.length), '올린 변경: ' + task.changes.map(shortChange).join(', ')));
		}
		hero.appendChild(facts);
		return hero;
	}

	function flowSummary(event, names) {
		const name = id => (id && names[id]) || '다른 세션';
		if (event.kind === 'fork') {
			// 도우미 이름이 맡긴 일의 제목과 같으면, 제목 대신 맡긴 일의 내용을 보인다.
			const helper = name(event.toSessionId);
			return '→ ' + helper + ': ' + (event.summary === helper && event.evidence ? event.evidence : event.summary);
		}
		if (event.kind === 'join') {
			return '← ' + name(event.fromSessionId) + ': ' + event.summary;
		}
		return event.summary || '(내용 없음)';
	}

	/**
	 * 흐름 카드를 눌러 갈 세션: 그 카드를 남긴 세션(줄)이 살아 있고 숨기지 않았으면 그 세션, 아니면 일감의 지금 작업 세션 (PC 와 같은 기준).
	 */
	function flowTarget(node, context) {
		if (context.live.has(node.lane)) {
			return node.lane;
		}
		const work = context.task && context.task.workSession;
		return work && work.id ? work.id : '';
	}

	function flowCard(node, event, context) {
		const kind = String(event.kind || '').replace(/[^a-z]/gi, '');
		// 이름이 겹치지 않게 누가(a-) 와 종류(k-) 에 머리를 붙인다 (.agent 는 관리 화면의 카드다).
		const card = el('div', 'tf-card a-' + node.actor + (kind ? ' k-' + kind : '') + ' lane-' + (node.column % 6));
		card.style.gridRow = String(node.row + 1);
		card.style.gridColumn = String(node.column + 2);
		card.style.setProperty('--col', String(node.column));

		const head = el('div', 'tf-head');
		const iconName = event.kind === 'status' && event.status ? event.status : (TASK_KIND_LABEL[event.kind] && ICONS[event.kind] ? event.kind : 'status');
		const icon = el('span', 'tf-icon');
		icon.appendChild(svgIcon(iconName));
		head.appendChild(tip(icon, taskKindLabel(event)));
		const who = node.actor === 'user' ? '나' : node.actor === 'system' ? '앙상블' : context.names[node.lane] || event.sessionName || '에이전트';
		head.appendChild(el('span', 'tf-who', who));
		const took = context.stepMs[event.id];
		if (typeof took === 'number') {
			head.appendChild(iconChip('tf-took', 'clock', span(took), '이 단계에 걸린 시간 ' + span(took)));
		}
		head.appendChild(el('span', 'tf-at', clockText(event.ts)));
		card.appendChild(head);
		card.appendChild(el('div', 'tf-summary', flowSummary(event, context.names)));

		// 작업의 첫 카드에 그 작업에 걸린 시간과 참여한 에이전트 수.
		const unit = context.units.get(event.id);
		if (unit && (!unit.open || unit.endedAt > unit.startedAt)) {
			const row = el('div', 'tf-effort' + (unit.open ? ' open' : ''));
			const elapsed = unit.endedAt - unit.startedAt;
			row.appendChild(iconChip('tf-effort-chip', 'clock', span(elapsed), unit.open ? '진행 중 · 마지막 기록까지 ' + span(elapsed) : workTip('이 작업에 걸린 시간', elapsed, unit.agentMs)));
			const names = unit.agents.map(id => context.names[id] || '세션');
			row.appendChild(iconChip('tf-effort-chip', 'agents', String(unit.agents.length), '참여한 에이전트 ' + unit.agents.length + ': ' + names.join(', ')));
			card.appendChild(row);
		}
		if (event.kind === 'status' && event.status === 'done' && typeof event.workMs === 'number' && event.id !== context.finalDoneId) {
			// 끝났다가 다시 열린 일감: 그때 남긴 총합을 그 완료 카드에 보인다.
			const row = el('div', 'tf-effort');
			row.appendChild(iconChip('tf-effort-chip', 'clock', span(event.workMs), workTip('그때까지 총 작업 시간', event.workMs, typeof event.agentMs === 'number' ? event.agentMs : event.workMs)));
			if (typeof event.agentCount === 'number') {
				row.appendChild(iconChip('tf-effort-chip', 'agents', String(event.agentCount), '그때까지 참여한 에이전트 ' + event.agentCount));
			}
			card.appendChild(row);
		}
		if ((event.kind === 'commit' || event.kind === 'push') && event.cl) {
			card.appendChild(changeRow(event, [event.vcs === 'p4' ? 'Perforce' : 'git', event.branch, event.repo].filter(Boolean).join(' · ')));
		}
		if (event.reportId) {
			card.appendChild(reportLink(event.reportId, '보고서 열기'));
		}
		if (typeof event.progress === 'number' && (event.kind === 'work' || event.kind === 'step' || event.kind === 'report')) {
			card.appendChild(progressBar(event.progress, false));
		}

		const details = [];
		if (event.purpose && event.purpose !== event.summary) {
			details.push(['목적', event.purpose]);
		}
		if (event.evidence) {
			details.push([event.kind === 'fork' ? '맡긴 일' : '근거', event.evidence]);
		}
		if (event.repo && event.kind !== 'commit' && event.kind !== 'push') {
			details.push(['저장소', event.repo]);
		}
		if (event.cl && event.kind !== 'commit' && event.kind !== 'push') {
			details.push(['변경', event.cl]);
		}
		// 카드를 누르면 그 작업을 한 세션의 대화로 간다. 근거·목적 같은 자세한 내용은 오른쪽 화살표로 펼친다.
		const target = flowTarget(node, context);
		let toggle = null;
		if (details.length) {
			card.classList.add('has-details');
			card.classList.toggle('expanded', expandedEvents.has(event.id));
			const more = button('tf-more', null, domEvent => {
				domEvent.stopPropagation();
				toggle();
			});
			more.appendChild(svgIcon('chevron'));
			more.setAttribute('aria-label', '자세히 펼치기');
			more.setAttribute('aria-expanded', String(expandedEvents.has(event.id)));
			head.insertBefore(more, head.lastChild);
			const box = el('div', 'tf-details');
			// 펼친 근거·목적 칸을 눌러도(고르기·복사) 세션으로 가지 않는다.
			box.addEventListener('click', domEvent => domEvent.stopPropagation());
			for (const [label, value] of details) {
				const row = el('div', 'tf-detail');
				row.appendChild(el('span', 'tf-detail-label', label));
				row.appendChild(el('span', 'tf-detail-value', value));
				box.appendChild(row);
			}
			card.appendChild(box);
			toggle = () => {
				const open = !card.classList.contains('expanded');
				card.classList.toggle('expanded', open);
				more.setAttribute('aria-expanded', String(open));
				if (open) {
					expandedEvents.add(event.id);
				} else {
					expandedEvents.delete(event.id);
				}
				if (taskPage) {
					scheduleTaskEdges(taskPage);
				}
			};
		}
		card.tabIndex = 0;
		card.setAttribute('role', target ? 'link' : details.length ? 'button' : 'article');
		if (target) {
			// 카드 전체에는 이름표(tip)를 달지 않는다. 달면 카드 글을 길게 눌러 고를 수 없고 화면 읽기가 카드 내용을 못 읽는다.
			// 머리줄 끝의 작은 '→ 이름' 표시가 누를 수 있다는 표시이자 이름표다.
			card.classList.add('goes');
			const name = target === node.lane ? context.names[target] || '세션' : workSessionName(context.task);
			const go = el('span', 'tf-go');
			go.appendChild(el('span', 'tf-go-name', name));
			go.appendChild(svgIcon('external'));
			head.appendChild(tip(go, name + ' 대화로 가기'));
		}
		const activate = () => {
			if (target) {
				location.hash = '#/s/' + target;
			} else if (toggle) {
				toggle(); // 갈 세션이 없으면(닫힘) 예전처럼 펼친다.
			} else {
				toast('이 작업을 한 세션이 닫혀 갈 대화가 없습니다.');
			}
		};
		card.addEventListener('click', activate);
		card.addEventListener('keydown', domEvent => {
			if (domEvent.target === card && (domEvent.key === 'Enter' || domEvent.key === ' ')) {
				domEvent.preventDefault();
				activate();
			}
		});
		return card;
	}

	/** 커밋·올림 한 줄: 번호(누르면 복사)와 어디에 올렸는지. */
	function changeRow(event, where) {
		const row = el('div', 'tf-cl');
		const id = button('tf-cl-id', shortChange(event.cl), domEvent => {
			domEvent.stopPropagation();
			copyText(event.cl);
		});
		tip(id, event.cl + ' · 누르면 복사합니다');
		row.appendChild(id);
		row.appendChild(el('span', 'tf-cl-where', where));
		return row;
	}

	async function copyText(text) {
		try {
			await navigator.clipboard.writeText(text);
			toast('복사했습니다.');
		} catch (error) {
			toast('복사하지 못했습니다.');
		}
	}

	/** 보고서 단추: 그 보고 화면(전문, 딸린 보고서·이미지·영상)으로 간다. 카드의 펼치기는 하지 않는다. */
	function reportLink(id, text) {
		const link = button('tf-report', null, domEvent => {
			domEvent.stopPropagation();
			location.hash = '#/r/' + encodeURIComponent(id);
		});
		link.appendChild(svgIcon('file'));
		link.appendChild(el('span', null, text));
		return link;
	}

	function endCard(task, events, report) {
		const done = !!task && task.status === 'done';
		const card = el('div', 'tf-card end' + (done ? '' : ' open'));
		const head = el('div', 'tf-head');
		const icon = el('span', 'tf-icon');
		icon.appendChild(svgIcon(done ? 'done' : 'open'));
		head.appendChild(icon);
		head.appendChild(el('span', 'tf-who', done ? '끝' : task ? taskStatusLabel(task.status) : '진행 중'));
		if (done && task.closedAt) {
			head.appendChild(el('span', 'tf-at', clockText(task.closedAt)));
		}
		card.appendChild(head);
		if (!done) {
			card.appendChild(progressBar(task ? task.progress : undefined, false));
		}
		if (task) {
			const totals = el('div', 'tf-effort total');
			taskTotals(totals, task, 'tf-effort-chip');
			card.appendChild(totals);
		}
		// 진행 중 카드를 누르면 일감의 지금 작업 세션 대화로 간다 (흐름 카드와 같다). 단추들은 따로 멈춘다.
		const work = !done && task && task.workSession && task.workSession.id ? task.workSession : null;
		if (work) {
			const name = workSessionName(task);
			card.classList.add('goes');
			card.tabIndex = 0;
			card.setAttribute('role', 'link');
			const go = el('span', 'tf-go');
			go.appendChild(el('span', 'tf-go-name', name));
			go.appendChild(svgIcon('external'));
			head.appendChild(tip(go, name + ' 대화로 가기'));
			const activate = () => {
				location.hash = '#/s/' + work.id;
			};
			card.addEventListener('click', activate);
			card.addEventListener('keydown', domEvent => {
				if (domEvent.target === card && (domEvent.key === 'Enter' || domEvent.key === ' ')) {
					domEvent.preventDefault();
					activate();
				}
			});
		}
		if (task && task.status === 'review') {
			const approve = button('tf-report tf-finish', null, domEvent => {
				domEvent.stopPropagation();
				return approveTaskFromPhone(task.issueKey, task.title);
			});
			approve.appendChild(svgIcon('done'));
			approve.appendChild(el('span', null, '완료로 보내기'));
			const actions = el('div', 'tf-finish-actions');
			const owner = work?.working && sessionOf(work.id);
			if (owner && canAssign(owner) && owner.issueKey === task.issueKey) {
				actions.appendChild(button('tf-report tf-finish', '검토 피드백', event => {
					event.stopPropagation();
					openReviewFeedback(task.issueKey, owner);
				}));
			}
			actions.appendChild(approve);
			card.appendChild(actions);
		} else if (!done && task) {
			const actions = ofModule('task-push', el('div', 'tf-finish-actions'));
			const finish = button('tf-report tf-finish', null, domEvent => {
				domEvent.stopPropagation();
				finishTaskFromPhone(task);
			});
			finish.appendChild(svgIcon('done'));
			finish.appendChild(el('span', null, '남은 작업 요청'));
			actions.appendChild(tip(finish, '남은 작업 요청 · 이 일감을 하던 세션에 남은 일을 끝내고 검토로 옮기라고 시킵니다'));
			const handoff = button('tf-report tf-finish', null, domEvent => {
				domEvent.stopPropagation();
				finishTaskFromPhone(task, true);
			});
			handoff.appendChild(svgIcon('handoff'));
			handoff.appendChild(el('span', null, '클로드에게 남은 작업 요청'));
			actions.appendChild(handoff);
			card.appendChild(actions);
		}
		if ((done || task?.status === 'review') && report) {
			const link = reportLink(report.id, '보고서' + (report.files ? ' · 파일 ' + report.files + '개' : ''));
			tip(link, (report.sessionName ? report.sessionName + '의 ' : '') + '마지막 보고 · ' + clockText(report.ts));
			card.appendChild(link);
		}
		if (done) {
			const changes = events.filter(event => (event.kind === 'commit' || event.kind === 'push') && event.cl);
			const list = el('div', 'tf-end-list');
			if (!changes.length) {
				list.appendChild(el('span', 'muted', '저장소에 올린 변경 기록이 없습니다.'));
			}
			changes.forEach(change => list.appendChild(changeRow(change, change.summary)));
			card.appendChild(list);
		}
		return card;
	}

	function openReviewFeedback(issueKey, owner, source) {
		sheet(source ? (source.ref?.name || issueKey || owner.name) + ' · 담당 세션에 피드백' : issueKey + ' 검토 피드백', (body, close) => {
			const input = el('textarea', 'report-search-input');
			input.placeholder = owner.name + '에게 피드백';
			input.setAttribute('aria-label', input.placeholder);
			input.maxLength = 20000;
			const files = source ? source.kept.files : [];
			if (source) {
				input.value = source.kept.text;
				input.addEventListener('input', () => { source.kept.text = input.value; });
			}
			const previews = el('div', 'previews');
			const showPreviews = () => drawAttachmentPreviews(previews, files, showPreviews);
			showPreviews();
			const { picker, attach } = attachPicker(() => files, showPreviews, input);
			const send = button('primary', '피드백 보내기', async () => {
				const message = input.value;
				if (!message.trim() || send.disabled) { return; }
				send.disabled = input.readOnly = previews.inert = attach.disabled = true;
				try {
					const attachments = attachmentPayload(withPickFiles(owner.id, message, files));
					const task = source && await checkReportDestination(source.report, source.route);
					const prefix = source ? '[보고 피드백] ' + source.report.id + (source.ref ? ' · ' + source.ref.name : '') + '\n' : '';
					const text = withPicks(owner.id, prefix + message);
					if (source && !task) {
						await api('/api/send', { sessionId: owner.id, text, attachments }, uploadTimeout(attachments));
					} else {
						await api(task && task.status !== 'review' ? '/api/board/feedback' : '/api/review-feedback', { issueKey, previous: task?.status || 'review', sessionId: owner.id, message: text, attachments, reportFile: source?.ref }, uploadTimeout(attachments));
					}
					releaseAttachments(files);
					closeQuestions(owner.id, message);
					if (source) reportReplies.delete(source.place);
					close();
					toast('피드백 전송 완료');
					if (!source) refreshTask();
				} catch (error) {
					send.disabled = input.readOnly = previews.inert = attach.disabled = false;
					toast(error.message || '피드백 전송 실패');
					// 쓰는 사이 담당이나 일감이 바뀌었다. 쓴 글과 첨부를 들고 새로 받을 곳을 연다.
					if (error.moved && await openReportFeedback(source.report, source.ref)) close();
				}
			});
			const line = el('div', 'attach-line');
			line.append(picker, attach, previews);
			body.append(input, line, send);
			input.focus();
		});
	}

	/** 멈춘 일감을 검토 단계까지 진행하도록 요청한다. 맡길 세션은 PC 가 고르고, 맡길 수 없으면 까닭을 알린다. */
	async function finishTaskFromPhone(task, toClaude = false) {
		const progress = task.progress !== undefined && task.progress !== null ? ' (지금 ' + task.progress + '%)' : '';
		const action = toClaude ? '클로드에게 남은 작업 요청' : '남은 작업 요청';
		const recipient = toClaude ? '클로드 세션' : '이 일감을 하던 세션';
		if (!await ask(action, task.issueKey + (task.title ? ' ' + task.title : '') + ' 일감' + progress + '의 남은 작업을 마치도록 ' + recipient + '에 보낼까요? 남은 리뷰·커밋·패치까지 마치고 검토로 옮깁니다. 완료는 직접 확정하세요.', '보내기')) {
			return;
		}
		try {
			const path = toClaude ? '/api/finish-task-with-claude' : '/api/finish-task';
			const result = await api(path, { issueKey: task.issueKey });
			toast(result.sessionName + '에게 ' + task.issueKey + '의 남은 작업을 요청했습니다.');
			refreshTask();
		} catch (error) {
			toast(error instanceof NetworkError ? 'PC에 닿지 않아 보내지 못했습니다.' : (error.message || '보내지 못했습니다.'));
		}
	}

	function scheduleTaskEdges(view) {
		cancelAnimationFrame(view.frame);
		view.frame = requestAnimationFrame(() => drawTaskEdges(view));
	}

	/** 카드 사이 선 (넓은 화면): 같은 세션은 곧은 선, 갈라짐·합쳐짐·인계·메시지는 굽은 선. */
	function drawTaskEdges(view) {
		const graph = view.graph;
		const layer = view.edges;
		if (taskPage !== view || !graph || !graph.isConnected) {
			return;
		}
		layer.textContent = '';
		if (!isWide()) {
			return;
		}
		const origin = graph.getBoundingClientRect();
		// 확대한 만큼 커진 화면 좌표를 선을 그리는 좌표로 되돌린다.
		const zoom = graph.currentCSSZoom || origin.width / graph.offsetWidth || 1;
		// 앞서 그린 선의 크기가 남아 있으면 줄였을 때 흐름 칸이 헛되이 스크롤된다. 비우고 잰다.
		layer.setAttribute('width', '0');
		layer.setAttribute('height', '0');
		const width = graph.scrollWidth;
		const height = graph.scrollHeight;
		layer.setAttribute('width', String(width));
		layer.setAttribute('height', String(height));
		for (const edge of view.lines) {
			const fromCard = view.cards.get(edge.from);
			const toCard = view.cards.get(edge.to);
			if (!fromCard || !toCard) {
				continue;
			}
			const from = fromCard.getBoundingClientRect();
			const to = toCard.getBoundingClientRect();
			const x1 = (from.left + from.width / 2 - origin.left) / zoom;
			const y1 = (from.bottom - origin.top) / zoom;
			const x2 = (to.left + to.width / 2 - origin.left) / zoom;
			const y2 = (to.top - origin.top) / zoom;
			const bend = Math.max(14, (y2 - y1) / 2);
			const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			path.setAttribute('d', Math.abs(x1 - x2) < 1 ? 'M ' + x1 + ' ' + y1 + ' L ' + x2 + ' ' + y2 : 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + (y1 + bend) + ', ' + x2 + ' ' + (y2 - bend) + ', ' + x2 + ' ' + y2);
			path.setAttribute('class', 'tflow-edge ' + edge.kind);
			layer.appendChild(path);
		}
	}

	// ---- 넓은 화면의 틀: 왼쪽 그림 막대와 목록 ----

	/** 지금 주소가 속한 화면 (그림 막대에서 켜 둘 것). */
	function pageOf(hash) {
		if (/^#\/(s\/|sessions$)/.test(hash)) {
			return '#/sessions';
		}
		if (/^#\/(t\/|tasks$)/.test(hash)) {
			return '#/tasks';
		}
		if (/^#\/(r\/|reports$)/.test(hash)) {
			return '#/reports';
		}
		if (hash === '#/new' || hash === '#/menu') {
			return hash;
		}
		if (hash === '#/files') {
			return '#/menu'; // 받아 둔 파일은 메뉴 안의 화면
		}
		return '#/';
	}

	/** 넓은 화면에서 왼쪽 목록에 둘 것: 세션 화면이면 세션 목록, 보고 화면이면 보고 목록. */
	function sideMode() {
		if (!isWide() || state.unpaired) {
			return '';
		}
		const page = pageOf(location.hash || '#/');
		return page === '#/sessions' ? 'sessions' : page === '#/reports' ? 'reports' : '';
	}

	function drawRail() {
		if (!isWide() || state.unpaired) {
			rail.textContent = '';
			return;
		}
		const current = pageOf(location.hash || '#/');
		rail.textContent = '';
		const item = (hash, icon, label, badgeCount) => {
			const link = el('a', 'rail-item' + (current === hash ? ' on' : ''));
			link.href = hash;
			link.appendChild(svgIcon(icon));
			if (badgeCount) {
				link.appendChild(el('span', 'rail-badge', String(badgeCount)));
			}
			if (current === hash) {
				link.setAttribute('aria-current', 'page');
			}
			rail.appendChild(tip(link, label + (badgeCount ? ' · 확인할 것 ' + badgeCount : '')));
		};
		const checks = (state.snapshot && state.snapshot.questions ? state.snapshot.questions.length : 0) + problemsNow().length;
		PAGES.forEach(([hash, label, icon]) => item(hash, icon, label, hash === '#/' ? checks : 0));
		rail.appendChild(el('div', 'rail-gap'));
		item('#/new', 'plus', '새 세션', 0);
		item('#/menu', 'more', '메뉴', 0);
	}

	function drawSide() {
		const mode = sideMode();
		if (side.dataset.mode) sidePositions.set(side.dataset.mode, side.querySelector('.side-list')?.scrollTop || 0);
		appRoot.classList.toggle('with-side', !!mode);
		if (!mode) {
			side.textContent = '';
			delete side.dataset.mode;
			return;
		}
		const old = side.querySelector('.side-list');
		if (mode === 'sessions' && side.dataset.mode === mode && old) {
			side.querySelector('.side-title').textContent = '세션 ' + (state.snapshot?.sessions.length || 0);
			const top = old.scrollTop;
			fillSessions(old);
			old.scrollTop = top;
			return;
		}
		const scroll = sidePositions.get(mode) || 0;
		// 보고 목록을 이미 그려 두었으면 검색 칸은 두고 거르기 칩과 목록만 다시 그린다 (입력 중 포커스·커서가 남는다).
		if (mode === 'reports' && side.dataset.mode === 'reports' && old && side.querySelector('.report-search')) {
			drawSideReports(side.querySelector('.side-filters'), old);
			return;
		}
		side.dataset.mode = mode;
		side.textContent = '';
		const head = el('div', 'side-head');
		const list = el('div', 'side-list');
		if (mode === 'sessions') {
			const count = state.snapshot ? state.snapshot.sessions.length : 0;
			head.appendChild(el('div', 'side-title', '세션 ' + count));
			side.append(head, sessionTools(list));
			fillSessions(list);
		} else {
			head.appendChild(el('div', 'side-title', '보고'));
			const filters = el('div', 'side-filters');
			head.appendChild(filters);
			head.appendChild(reportSearchBox(() => {
				const current = side.querySelector('.side-list');
				if (current) {
					drawSideReports(null, current);
				}
			}));
			side.appendChild(head);
			drawSideReports(filters, list);
		}
		side.appendChild(list);
		list.scrollTop = scroll;
	}

	/** 왼쪽 보고 목록: 거르기 칩(filters 를 주면)과 목록을 그린다. 검색 칸은 건드리지 않는다. */
	function drawSideReports(filters, list) {
		if (filters) {
			filters.textContent = '';
			for (const [id, label] of REPORT_FILTERS) {
				const chip = button('stat small' + (state.reportFilter === id ? ' on' : ''), label, () => {
					state.reportFilter = id;
					drawSide();
				});
				chip.setAttribute('aria-pressed', String(state.reportFilter === id));
				filters.appendChild(chip);
			}
		}
		const position = readPosition(list);
		list.textContent = '';
		const match = /^#\/r\/([\w-]{1,80})$/.exec(location.hash);
		const reports = state.reports;
		if (!reports) {
			list.appendChild(el('p', 'boot', '보고를 불러오는 중…'));
			return;
		}
		const shown = shownReports(reports);
		if (!shown.length) {
			list.appendChild(el('p', 'boot', noReportsText(reports)));
		}
		shown.forEach(report => {
			list.appendChild(reportRow(report, !!match && match[1] === report.id));
			const previews = reportPreviews(report);
			if (previews) list.appendChild(previews);
			if (isShownReport(report)) list.appendChild(reportFeedbackButton(report));
		});
		restorePosition(list, position);
	}

	/** 왼쪽 보고 목록의 한 줄: 누가, 언제, 앞부분. 누르면 오른쪽에 전문이 열린다. */
	function reportRow(report, on) {
		const row = el('a', 'srow report ' + report.kind + (on ? ' on' : ''));
		row.href = '#/r/' + report.id;
		row.dataset.reportId = report.id;
		const top = el('div', 'report-top');
		top.appendChild(el('span', 'report-mark', REPORT_MARK[report.kind] || '·'));
		top.appendChild(el('span', 'report-who', report.sessionName || '지워진 세션'));
		top.appendChild(el('span', 'report-time', ago(report.ts)));
		row.appendChild(top);
		row.appendChild(el('div', 'srow-text', report.text));
		row.appendChild(el('div', 'report-meta', [REPORT_KIND_LABEL[report.kind], report.issueKey, describeFiles(report.files)].filter(Boolean).join(' · ')));
		return row;
	}

	// ---- 새 세션 ----

	async function renderNew() {
		root.textContent = '';
		root.appendChild(header('새 세션', '', { back: '#/' }));
		root.appendChild(offlineBanner());
		const form = el('form', 'form');
		root.appendChild(form);
		const folder = el('input');
		folder.placeholder = '비우면 세션 전용 폴더 사용';
		folder.value = state.newDraft.cwd || '';
		folder.maxLength = 1000;
		folder.setAttribute('list', 'recent-folders');
		const recent = el('datalist');
		recent.id = 'recent-folders';
		const locationLabel = el('label', 'label', 'PC 작업 폴더');
		locationLabel.appendChild(folder);
		form.append(locationLabel, recent);
		api('/api/session-locations').then(info => {
			for (const path of info.recent) recent.appendChild(new Option(path, path));
		}).catch(() => { /* 최근 폴더 없이 직접 쓴다 */ });
		folder.oninput = () => { state.newDraft = { ...state.newDraft, cwd: folder.value }; saveDrafts(); };
		const kinds = el('div', 'kinds');
		kinds.appendChild(el('p', 'boot', '쓸 수 있는 에이전트를 확인하는 중…'));
		form.appendChild(el('label', 'label', '에이전트'));
		form.appendChild(kinds);
		// 모델 · 생각 깊이 · 권한. 에이전트를 고르면 그 에이전트가 받는 것만 보인다. 만든 뒤에도 대화 화면 입력창 아래에서 바꿀 수 있다.
		const settingsLabel = el('label', 'label', '모델 · 생각 깊이 · 권한');
		const settingsRow = el('div', 'composer-settings new-settings');
		settingsLabel.hidden = true;
		form.appendChild(settingsLabel);
		form.appendChild(settingsRow);
		/** 고른 설정. 에이전트를 바꾸면 그 에이전트의 기본값으로 돌아간다. */
		let picked = null;
		const formOptions = new Map();
		const drawNewSettings = async () => {
			const kind = chosen;
			settingsRow.textContent = '';
			settingsLabel.hidden = true;
			if (!kind) {
				return;
			}
			// 양식을 열 때 PC 설정을 읽고 이 양식 안에서만 재사용한다.
			if (!formOptions.has(kind)) {
				formOptions.set(kind, api('/api/options', { kind }).catch(() => {
					formOptions.delete(kind);
					return null;
				}));
			}
			const options = await formOptions.get(kind);
			if (kind !== chosen || !options) {
				return;
			}
			if (!picked || picked.kind !== kind) {
				const saved = state.newDraft.settings && state.newDraft.settings.kind === kind ? state.newDraft.settings : null;
				picked = saved || defaultSettings(kind, options);
			}
			drawPickedSettings(settingsRow, options, picked, next => {
				picked = next;
				state.newDraft = { ...state.newDraft, settings: picked };
				saveDrafts();
				drawNewSettings();
			});
			settingsLabel.hidden = !settingsRow.childElementCount;
		};
		const nameLabel = el('label', 'label', '이름 (비워도 됩니다)');
		nameLabel.htmlFor = 'new-name';
		const name = el('input');
		name.id = 'new-name';
		name.type = 'text';
		name.maxLength = 80;
		const messageLabel = el('label', 'label', '첫 메시지');
		messageLabel.htmlFor = 'new-message';
		const message = el('textarea');
		message.id = 'new-message';
		message.rows = 5;
		const create = el('button', 'primary wide', '만들기');
		create.type = 'submit';
		create.disabled = true;
		form.appendChild(nameLabel);
		form.appendChild(name);
		form.appendChild(messageLabel);
		form.appendChild(message);
		if (state.newDraft.reportFile) {
			form.appendChild(el('div', 'label', '피드백 대상 원본 · ' + state.newDraft.reportFile.name));
		}
		const attachLine = el('div', 'attach-line');
		const previews = el('div', 'previews');
		const showPreviews = () => {
			// 첨부는 새로고침하면 사라진다. 사라졌는지 알 수 있게 있었다는 것만 남긴다.
			state.newDraft.hadScreen = newAttachments.length > 0;
			saveDrafts(true);
			form.querySelector('.lost-attachments')?.remove();
			drawAttachmentPreviews(previews, newAttachments, showPreviews);
		};
		const { picker, attach } = attachPicker(() => newAttachments, showPreviews, message);
		attachLine.append(picker, attach, previews);
		form.appendChild(attachLine);
		drawAttachmentPreviews(previews, newAttachments, showPreviews);
		if (state.newDraft.hadScreen && !newAttachments.length) {
			const screen = el('div', 'label lost-attachments', '첨부가 사라졌습니다. 다시 첨부하거나 첨부 없이 진행하세요.');
			screen.appendChild(button('chip-button', '첨부 없이 진행', () => {
				state.newDraft.hadScreen = false;
				saveDrafts(true);
				screen.remove();
			}));
			form.appendChild(screen);
		}
		form.appendChild(create);
		// 쓰던 글은 접거나 펴서 화면을 다시 그리거나 앱을 다시 열어도 남는다.
		name.value = state.newDraft.name;
		message.value = state.newDraft.message;
		const keepDraft = () => {
			state.newDraft = { ...state.newDraft, name: name.value, message: message.value };
			saveDrafts();
		};
		name.addEventListener('input', keepDraft);
		message.addEventListener('input', keepDraft);

		let chosen = '';
		form.addEventListener('submit', async event => {
			event.preventDefault();
			if (!chosen || creatingSession) return;
			if (state.newDraft.hadScreen && !newAttachments.length) {
				toast('첨부 화면을 확인하세요.');
				return;
			}
			creatingSession = form.inert = true;
			const draft = state.newDraft;
			create.disabled = true;
			create.textContent = '만드는 중…';
			try {
				const selection = picked?.kind === chosen ? picked : state.newDraft.settings;
				const settings = selection?.kind === chosen ? { model: selection.model, effort: selection.effort, permissionMode: selection.permissionMode } : {};
				const result = await api('/api/create', { kind: chosen, name: name.value.trim(), firstMessage: message.value, reportFile: draft.reportFile, reportFeedback: draft.reportFeedback, cwd: folder.value.trim(), ...settings,
					...(newAttachments.length ? { attachments: attachmentPayload(newAttachments) } : {}) }, uploadTimeout(newAttachments));
				if (state.newDraft !== draft) { toast('세션을 만들었습니다.'); return; }
				releaseAttachments(newAttachments);
				newAttachments = [];
				state.newDraft = { name: '', message: '', kind: '' };
				saveDrafts(true);
				await loadSnapshot().catch(() => undefined);
				leaveNew();
				location.replace('#/s/' + result.id);
			} catch (error) {
				toast(error.message || '세션을 만들지 못했습니다.');
				create.disabled = false;
				create.textContent = '만들기';
			} finally {
				creatingSession = form.inert = false;
			}
		});
		try {
			const result = await api('/api/kinds');
			kinds.textContent = '';
			for (const kind of result.kinds) {
				const option = el('label', 'kind' + (kind.available ? '' : ' unavailable'));
				const radio = el('input');
				radio.type = 'radio';
				radio.name = 'kind';
				radio.value = kind.id;
				radio.disabled = !kind.available;
				radio.addEventListener('change', () => {
					chosen = kind.id;
					create.disabled = false;
					state.newDraft = { ...state.newDraft, kind: kind.id };
					saveDrafts();
					drawNewSettings();
				});
				option.appendChild(radio);
				const text = el('div');
				text.appendChild(el('div', 'kind-name', kind.label));
				if (!kind.available && kind.reason) {
					text.appendChild(el('div', 'kind-reason', kind.reason));
				}
				option.appendChild(text);
				kinds.appendChild(option);
				// 전에 고른 에이전트가 있으면 그것을, 없으면 쓸 수 있는 첫 에이전트를 고른다.
				if (kind.available && (kind.id === state.newDraft.kind || !chosen)) {
					radio.checked = true;
					chosen = kind.id;
					create.disabled = false;
				}
			}
			drawNewSettings();
		} catch (error) {
			kinds.textContent = '';
			kinds.appendChild(el('p', 'boot', error.message || '에이전트 목록을 불러오지 못했습니다.'));
		}
	}

	// ---- 메뉴 ----

	/** 옛 휴대폰 앱(2.1.1 이하): 방식만 고른다. "15분마다 확인"은 앱이 켜져 있어도 15분마다만 확인한다. */
	const NOTIFY_MODES = [
		['off', '끄기', '작업 알림을 받지 않습니다.'],
		['app', '앱이 켜져 있을 때', '앱을 열어 둔 동안 작업이 끝나거나 답이 필요하면 알립니다.'],
		['periodic', '15분마다 확인', '앱을 닫아도 15분마다 PC에 물어 알립니다. 최대 15분 늦게 옵니다.'],
	];
	/** 앱을 닫은 뒤 확인 간격(분). Android 는 15분보다 자주 확인하지 않는다. */
	const NOTIFY_INTERVALS = [[15, '15분'], [30, '30분'], [60, '1시간'], [180, '3시간']];
	/** 알릴 일. */
	const NOTIFY_EVENTS = [['done', '작업 완료'], ['ask', '답 필요'], ['error', '오류']];

	function intervalLabel(minutes) {
		const found = NOTIFY_INTERVALS.find(item => item[0] === minutes);
		if (found) {
			return found[1];
		}
		const hours = Math.floor(minutes / 60);
		const rest = minutes % 60;
		return hours ? hours + '시간' + (rest ? ' ' + rest + '분' : '') : minutes + '분';
	}

	function hourLabel(hour) {
		return hour === 0 ? '밤 12시' : hour < 6 ? '새벽 ' + hour + '시' : hour < 12 ? '아침 ' + hour + '시' : hour === 12 ? '낮 12시' : hour < 18 ? '오후 ' + (hour - 12) + '시' : hour < 21 ? '저녁 ' + (hour - 12) + '시' : '밤 ' + (hour - 12) + '시';
	}

	// ---- 받아 둔 파일 (메뉴 › 받아 둔 파일 › 파일 관리) ----

	/** 파일 관리 화면의 종류 거르기. */
	const SAVED_FILTERS = [['all', '전체'], ['image', '이미지'], ['video', '영상'], ['other', '문서·소리']];
	/** 한 번에 그리는 줄 수. 더 있으면 "더 보기" 로 늘린다 (파일이 수백 개여도 화면이 무겁지 않게). */
	const SAVED_PAGE = 60;

	function savedMatches(entry, filter) {
		return filter === 'all' || (filter === 'other' ? entry.kind !== 'image' && entry.kind !== 'video' : entry.kind === filter);
	}

	/** "104개 · 83.9MB" */
	function savedSummary() {
		let total = 0;
		saved.files.forEach(entry => { total += entry.size; });
		return saved.files.size + '개 · ' + fileSize(total);
	}

	/** 받아 둔 파일 한 줄: 작은 그림(누르면 크게 보기·틀기), 이름·종류·크기·받은 때, 지우기. */
	function savedRow(key, entry, redraw) {
		const row = el('div', 'saved-row');
		const viewable = entry.kind === 'image' || entry.kind === 'video';
		const model = isModel(entry.name) && entry.size <= MAX_MODEL_BYTES;
		const thumb = el(viewable || model ? 'button' : 'span', 'saved-thumb ' + (entry.kind || 'document'));
		if (entry.kind === 'image') {
			const image = el('img');
			image.alt = '';
			image.loading = 'lazy';
			image.src = entry.url;
			thumb.appendChild(image);
		} else {
			thumb.textContent = entry.kind === 'video' ? '▶' : entry.kind === 'audio' ? '♪' : (extensionOf(entry.name).toUpperCase().slice(0, 4) || '문서');
		}
		if (viewable) {
			thumb.type = 'button';
			tip(thumb, entry.name + (entry.kind === 'video' ? ' 틀기' : ' 크게 보기'));
			thumb.ensembleMedia = { kind: entry.kind, src: entry.url, label: entry.name };
			// 목록에 보이는 그림·영상을 한 묶음으로 열어 옆으로 밀어 넘긴다.
			thumb.addEventListener('click', () => openMediaGroup(thumb, '.saved-thumb', thumb.closest('.saved-list, .page, main') || document));
		} else if (model) {
			thumb.type = 'button';
			tip(thumb, entry.name + ' 3D로 보기');
			thumb.addEventListener('click', () => modelViewer({ url: key, name: entry.name, size: entry.size, kind: entry.kind }));
		}
		row.appendChild(thumb);
		const text = el('div', 'saved-text');
		text.appendChild(el('div', 'saved-name', entry.name));
		text.appendChild(el('div', 'saved-meta', (FILE_KIND_LABEL[entry.kind] || '파일') + ' · ' + fileSize(entry.size) + (entry.savedAt ? ' · ' + ago(entry.savedAt) : '')));
		row.appendChild(text);
		row.appendChild(iconButton('trash', entry.name + ' 휴대폰에서 지우기', async () => {
			await forgetFiles([key], true);
			toast('"' + entry.name + '" 을(를) 휴대폰에서 지웠습니다.');
			redraw();
		}, 'saved-forget'));
		return row;
	}

	/** 파일 관리 화면: 받아 둔 파일을 종류별로 거르고, 하나씩·종류째·모두 지운다. 새로 받은 것부터. */
	function renderFiles() {
		root.textContent = '';
		const bar = header('받아 둔 파일', '', { back: '#/menu' });
		root.appendChild(bar);
		root.appendChild(offlineBanner());
		const filters = el('div', 'stats filters');
		filters.setAttribute('role', 'toolbar');
		filters.setAttribute('aria-label', '파일 종류로 거르기');
		const page = el('main', 'list files-page');
		root.appendChild(filters);
		root.appendChild(page);
		let shown = state.savedShown || SAVED_PAGE;
		const draw = () => {
			const sub = bar.querySelector('.bar-sub') || bar.querySelector('.bar-titles').appendChild(el('div', 'bar-sub'));
			sub.textContent = saved.files.size ? savedSummary() : '';
			const all = [...saved.files.entries()].sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0));
			let filter = state.savedFilter || 'all';
			if (filter !== 'all' && !all.some(([, entry]) => savedMatches(entry, filter))) {
				filter = state.savedFilter = 'all'; // 그 종류를 다 지웠으면 전체로
			}
			filters.textContent = '';
			filters.hidden = !all.length;
			for (const [id, label] of SAVED_FILTERS) {
				const count = all.filter(([, entry]) => savedMatches(entry, id)).length;
				if (id !== 'all' && !count) {
					continue;
				}
				const chip = button('stat small' + (filter === id ? ' on' : ''), label + ' ' + count, () => {
					state.savedFilter = id;
					shown = state.savedShown = SAVED_PAGE;
					page.scrollTop = 0;
					draw();
				});
				chip.setAttribute('aria-pressed', String(filter === id));
				filters.appendChild(chip);
			}
			// 지운 뒤 다시 그려도 보던 자리에 머문다.
			const scroll = page.scrollTop;
			page.textContent = '';
			const rows = all.filter(([, entry]) => savedMatches(entry, filter));
			const head = el('div', 'saved-head files-head');
			head.appendChild(el('p', 'muted', all.length
				? '다시 볼 때 PC에서 받지 않고 바로 보입니다. 지워도 PC의 원본은 남습니다.'
				: '아직 받아 둔 파일이 없습니다. 보고나 대화의 이미지·영상·문서를 열면 휴대폰에 남겨 둡니다.'));
			if (filter === 'all' ? (saved.files.size || saved.reports.size) : rows.length) {
				const kindLabel = (SAVED_FILTERS.find(item => item[0] === filter) || [])[1];
				head.appendChild(button('secondary saved-clear', filter === 'all' ? '모두 지우기' : kindLabel + ' 모두 지우기', async () => {
					if (filter === 'all') {
						if (await ask('받아 둔 파일을 모두 지울까요?', '휴대폰에 받아 둔 파일 ' + saved.files.size + '개를 지웁니다. PC의 원본은 그대로 남고, 다시 볼 때 PC에서 새로 받습니다.', '모두 지우기')) {
							await clearSaved();
							toast('받아 둔 파일을 모두 지웠습니다.');
							draw();
						}
					} else if (await ask(kindLabel + ' ' + rows.length + '개를 지울까요?', '휴대폰에 받아 둔 ' + kindLabel + ' 파일을 지웁니다. PC의 원본은 그대로 남고, 다시 볼 때 PC에서 새로 받습니다.', '지우기')) {
						await forgetFiles(rows.map(([key]) => key), true);
						toast(kindLabel + ' ' + rows.length + '개를 휴대폰에서 지웠습니다.');
						draw();
					}
				}));
			}
			page.appendChild(head);
			if (rows.length) {
				const list = el('div', 'saved-list');
				rows.slice(0, shown).forEach(([key, entry]) => list.appendChild(savedRow(key, entry, draw)));
				page.appendChild(list);
				if (rows.length > shown) {
					page.appendChild(button('secondary saved-more', '더 보기 (' + (rows.length - shown) + '개 남음)', () => {
						shown += SAVED_PAGE;
						state.savedShown = shown;
						draw();
					}));
				}
			}
			page.scrollTop = scroll;
		};
		draw();
	}

	/** 원격 디버깅 상태 이름 (휴대폰 앱 RemoteAdbService 와 같다). */
	const REMOTE_ADB_LABEL = {
		off: '꺼짐', connecting: 'PC 에 연결하는 중', waiting: 'PC 대기 중', active: 'adb 사용 중',
		'pc-off': 'PC 에서 꺼 둠', 'adb-off': '휴대폰 adbd(5555)에 못 붙음', error: '오류',
	};

	/**
	 * 메뉴 › 원격 디버깅 (ADB): PC 의 adb 가 앙상블 연결(직접·NAS 중계)을 타고 이 휴대폰에 붙게 한다.
	 * 휴대폰 앱의 포그라운드 서비스가 PC 와 대기 연결을 붙잡는다. 브라우저에서는 메뉴가 이 패널까지 오지 않는다.
	 */
	function remoteAdbPanel() {
		const panel = el('section', 'panel');
		panel.appendChild(el('h3', null, '원격 디버깅 (ADB)'));
		if (!bridge.setRemoteAdb || !bridge.remoteAdbState) {
			panel.appendChild(el('p', 'muted', '휴대폰 앱을 새 버전으로 올려야 합니다 (2.1.13 이상).'));
			return panel;
		}
		const read = () => {
			try {
				return JSON.parse(bridge.remoteAdbState()) || {};
			} catch (error) {
				return {};
			}
		};
		const body = el('div');
		panel.appendChild(body);
		let timer = 0;
		const draw = () => {
			clearTimeout(timer);
			if (!panel.isConnected && body.childNodes.length) {
				return; // 메뉴를 떠났다
			}
			body.textContent = '';
			const current = read();
			const on = !!current.on;
			const option = el('label', 'kind');
			const box = el('input');
			box.type = 'checkbox';
			box.checked = on;
			box.addEventListener('change', () => {
				bridge.setRemoteAdb(box.checked);
				toast(box.checked ? '원격 디버깅을 켭니다.' : '원격 디버깅을 껐습니다.');
				setTimeout(draw, 500);
			});
			option.appendChild(box);
			const text = el('div');
			text.appendChild(el('div', 'kind-name', on ? '켜짐 · ' + (REMOTE_ADB_LABEL[current.state] || current.state || '') : '꺼짐'));
			text.appendChild(el('div', 'kind-reason', on && current.detail ? current.detail : 'PC 의 adb 가 앙상블 연결을 타고 이 휴대폰에 붙습니다. 켜 둔 동안 알림이 보입니다.'));
			option.appendChild(text);
			body.appendChild(option);
			body.appendChild(el('p', 'muted', 'PC 설정에서도 원격 디버깅을 켜야 합니다. PC 에서 adb connect 127.0.0.1:47830 으로 붙습니다.'));
			body.appendChild(el('p', 'muted', '휴대폰 개발자 옵션에서 무선 디버깅을 켜 두세요 (PC 의 adb 가 이 휴대폰과 한 번 페어링되어 있어야 함). 앱이 무선 디버깅 포트를 알아서 찾습니다. 무선 디버깅은 밖에서도 Wi-Fi 에 붙어 있어야 켜지고 (모바일 데이터만으로는 안 됨), Wi-Fi 가 바뀌면 꺼지므로 새 Wi-Fi 에서 다시 켜고 "이 네트워크 허용"을 눌러야 합니다. 무선 디버깅 대신 adb tcpip 5555 도 됩니다.'));
			body.appendChild(el('p', 'muted', '주의: adb tcpip 5555 를 켜 두면 같은 Wi-Fi 의 다른 기기도 이 휴대폰에 붙기를 시도할 수 있습니다 (허용 창은 뜸). 다 쓰면 PC 에서 adb usb 를 하거나 휴대폰을 다시 켜서 끄세요. 무선 디버깅은 페어링한 PC 만 붙습니다.'));
			body.appendChild(el('p', 'muted', '켜 두는 동안 배터리를 조금 쓰니 쓸 때만 켜세요. NAS 중계로 붙은 adb 를 10분 넘게 놀리면 끊길 수 있으니 그때는 adb connect 를 다시 하세요.'));
			// 켜 둔 동안 상태가 바뀌면 다시 그린다.
			if (on) {
				timer = setTimeout(draw, 2000);
			}
		};
		draw();
		return panel;
	}

	function contextOptimizationPanel() {
		const panel = ofModule('style', el('section', 'panel'));
		panel.appendChild(el('h3', null, '컨텍스트 최적화'));
		const body = el('div', null, '불러오는 중…');
		panel.appendChild(body);
		let settings, busy = false;
		const save = async patch => {
			if (busy) { return; }
			busy = true;
			draw();
			try {
				settings = await api('/api/context-optimization/set', patch);
			} catch (error) {
				toast(error.message || '설정을 바꾸지 못했습니다.');
			} finally {
				busy = false;
				draw();
			}
		};
		const draw = () => {
			body.textContent = '';
			body.appendChild(el('div', 'notify-label', '진행 표시'));
			const row = el('div', 'notify-row');
			for (const [dots, label] of [[true, '점만 표시'], [false, '일반 대화']]) {
				const selected = settings.dots === dots;
				const chip = button('chip-button' + (selected ? ' on' : ''), label, () => {
					if (!selected) { save({ dots }); }
				});
				chip.setAttribute('aria-pressed', String(selected));
				chip.disabled = busy;
				row.appendChild(chip);
			}
			body.appendChild(row);
			const label = el('label', 'kind');
			const box = el('input');
			box.type = 'checkbox';
			box.checked = settings.concise;
			box.disabled = busy;
			box.addEventListener('change', () => save({ concise: box.checked }));
			label.appendChild(box);
			label.appendChild(el('span', null, '대화 최적화'));
			body.appendChild(label);
			body.appendChild(el('p', 'muted', '켜면 존댓말 없이 핵심만 짧게 답합니다. 두 설정 모두 다음 요청부터 적용됩니다.'));
		};
		api('/api/context-optimization').then(result => {
			settings = result;
			draw();
		}).catch(() => { body.textContent = '설정을 불러오지 못했습니다. PC 연결과 버전을 확인하세요.'; });
		return panel;
	}

	/** 사용량 따라 AI 고르기의 기준 고르기 (PC 설정 화면과 같은 값). */
	const USAGE_MARGINS = [5, 10, 15, 20, 30, 50];
	const USAGE_RESERVES = [0, 5, 10, 20, 30];

	/**
	 * 메뉴 › 사용량 따라 AI 고르기: 관리 화면에서 AI 를 말하지 않고 맡긴 일을 남은 사용량이 많은 AI 쪽에 더 준다.
	 * PC 설정의 «AI 계정 · 남은 사용량» 아래 설정과 같은 것을 휴대폰에서 켜고 끄고 기준을 고른다.
	 */
	function aiSettingsPanel() {
		const panel = ofModule('economy', el('section', 'panel'));
		const kinds = ['claude', 'codex'];
		const options = {};
		const draft = { claude: {}, codex: {} };
		let economy, busy = false;
		const change = async (path, data) => {
			if (busy) { return; }
			busy = true;
			draw();
			try {
				const result = await api(path, data);
				if (path === '/api/settings/bulk') {
					draft[data.kind] = {};
					toast(result.count + '개 세션의 설정을 바꿨습니다.');
				} else {
					economy = result;
				}
			} catch (error) { toast(error.message || '설정을 바꾸지 못했습니다.'); }
			finally { busy = false; draw(); }
		};
		const draw = () => {
			panel.textContent = '';
			panel.appendChild(el('h3', null, '긴축재정 모드'));
			if (!economy) {
				panel.appendChild(el('p', 'muted', '불러오는 중…'));
				return;
			}
			const toggle = el('input');
			toggle.type = 'checkbox';
			toggle.checked = economy.enabled;
			toggle.disabled = busy || (!economy.enabled && !kinds.some(kind => economy[kind]));
			toggle.addEventListener('change', () => change('/api/economy/set', { enabled: toggle.checked }));
			const label = el('label', 'kind');
			label.appendChild(toggle);
			label.appendChild(el('span', null, '모든 세션에 임시 적용'));
			panel.appendChild(label);
			panel.appendChild(el('p', 'muted', '모델이나 생각 깊이를 고른 뒤 켜세요. 끄면 각 세션의 설정으로 돌아갑니다. 진행 중인 작업에는 다음 차례부터 적용됩니다.'));
			for (const bulk of [false, true]) {
				if (bulk) {
					panel.appendChild(el('h3', null, '열린 세션 일괄 변경'));
					panel.appendChild(el('p', 'muted', '리뷰어를 제외한 열린 세션에 적용합니다. 긴축 모드로 덮어쓴 항목은 모드를 끄면 변경한 값이 적용됩니다.'));
				}
				for (const kind of kinds) {
					const name = kind === 'claude' ? 'Claude' : 'Codex';
					const opt = options[kind];
					panel.appendChild(el('div', 'notify-label', name));
					if (!opt) { panel.appendChild(el('p', 'muted', '선택 항목을 불러오지 못했습니다.')); continue; }
					const row = el('div', 'notify-row');
					const picked = bulk ? draft[kind] : economy[kind] || {};
					const changes = [];
					const add = (key, icon, title, choices) => {
						if (!choices.length) { return; }
						const current = picked[key] || '';
						const item = choices.find(c => c.id === current);
						if (current) { changes.push(title + ' ' + (item ? item.label : current)); }
						const chip = settingChip(icon, name + ' ' + title, [{ id: '', label: title + ' 유지' }, ...choices], current, {
							warn: key === 'permissionMode' && OPEN_PERMISSIONS.includes(current),
							change: value => {
								const patch = { [key]: value };
								if (key === 'model' && value && picked.effort && !effortsFor(opt, value).some(e => e.id === picked.effort)) { patch.effort = ''; }
								if (bulk) { Object.assign(picked, patch); draw(); }
								else { change('/api/economy/set', { kind, ...patch }); }
							}
						});
						chip.querySelector('select').disabled = busy;
						row.appendChild(chip);
					};
					add('model', 'cpu', '모델', opt.models);
					add('effort', 'brain', '생각 깊이', picked.model ? effortsFor(opt, picked.model) : opt.efforts);
					if (bulk) {
						add('permissionMode', 'shield', '권한', opt.permissionModes);
						const apply = button('secondary', '적용', async () => {
							const warn = OPEN_PERMISSIONS.includes(picked.permissionMode) ? '\n권한 확인이 생략될 수 있습니다.' : '';
							if (await ask(name + ' 일괄 변경', '리뷰어를 제외한 열린 ' + name + ' 세션에 적용합니다.\n' + changes.join(' · ') + warn, '적용')) {
								await change('/api/settings/bulk', { kind, ...picked });
							}
						});
						apply.disabled = busy || !changes.length;
						row.appendChild(apply);
					}
					panel.appendChild(row);
				}
			}
		};
		draw();
		Promise.all([api('/api/economy'), ...kinds.map(kind => api('/api/options', { kind }).catch(() => null))]).then(values => {
			economy = values[0];
			kinds.forEach((kind, i) => { options[kind] = values[i + 1]; });
			draw();
		}).catch(() => { panel.textContent = 'AI 설정을 불러오지 못했습니다. PC 연결을 확인한 뒤 설정을 다시 여세요.'; });
		return panel;
	}

	function usageRoutingPanel() {
		const panel = ofModule('usage-routing', el('section', 'panel'));
		panel.appendChild(el('h3', null, '사용량 따라 AI 고르기'));
		const body = el('div');
		body.appendChild(el('p', 'muted', '불러오는 중…'));
		panel.appendChild(body);
		let saving = false;
		const draw = data => {
			body.textContent = '';
			const routing = data.routing || { enabled: false, margin: 15, reserve: 10, excluded: [] };
			const editable = data.editable !== false;
			const save = async (change, done) => {
				if (saving) {
					return;
				}
				saving = true;
				try {
					draw(await api('/api/usage-routing/set', change));
					if (done) {
						toast(done);
					}
				} catch (error) {
					toast(error.message || '바꾸지 못했습니다.');
				} finally {
					saving = false;
				}
			};
			const option = el('label', 'kind');
			const box = el('input');
			box.type = 'checkbox';
			box.checked = !!routing.enabled;
			box.disabled = !editable;
			box.addEventListener('change', () => save({ enabled: box.checked }, box.checked ? '남은 사용량이 많은 AI 에 일을 더 줍니다.' : '사용량 비교를 껐습니다. AI별 자동 배정 설정은 유지됩니다.'));
			option.appendChild(box);
			const text = el('div');
			text.appendChild(el('div', 'kind-name', routing.enabled ? '켜짐' : '꺼짐'));
			text.appendChild(el('div', 'kind-reason', '관리 화면에서 AI 를 말하지 않고 맡긴 일을 많이 남은 AI 쪽에 더 줍니다.'));
			option.appendChild(text);
			body.appendChild(option);

			const choices = (label, help, values, current, format, key) => {
				body.appendChild(el('div', 'notify-label', label));
				body.appendChild(el('p', 'muted', help));
				const row = el('div', 'notify-row');
				for (const value of values) {
					const chip = button('chip-button' + (current === value ? ' on' : ''), format(value), () => {
						if (current !== value) {
							save({ [key]: value });
						}
					});
					chip.disabled = !editable || !routing.enabled;
					chip.setAttribute('aria-pressed', current === value ? 'true' : 'false');
					row.appendChild(chip);
				}
				body.appendChild(row);
			};
			choices('많이 남은 쪽 먼저', '5시간·1주 중 적게 남은 양의 차이가 이만큼 나면 많이 남은 AI 의 세션을 먼저 고릅니다.',
				USAGE_MARGINS, routing.margin, value => value + '%p', 'margin');
			choices('거의 다 쓴 AI 피하기', '이만큼 아래로 남은 AI 는 하던 일도 다른 AI 에 맡깁니다.',
				USAGE_RESERVES, routing.reserve, value => value ? value + '% 아래' : '피하지 않음', 'reserve');

			// 사용량과 상관없이 알아서 맡기지 않을 AI (PC 설정과 같음). 둘 다 뺄 수는 없다.
			const excluded = Array.isArray(routing.excluded) ? routing.excluded : [];
			body.appendChild(el('div', 'notify-label', '알아서 맡길 AI'));
			body.appendChild(el('p', 'muted', '끄면 자동 배정에서 제외합니다. AI나 세션, 일감 번호를 직접 지정하면 해당 지시를 따릅니다. 둘 다 끌 수는 없습니다.'));
			const kindRow = el('div', 'notify-row');
			for (const kind of ['claude', 'codex']) {
				const label = ((data.usages || []).find(usage => usage.kind === kind) || {}).label || (kind === 'codex' ? 'Codex' : 'Claude');
				const out = excluded.includes(kind);
				const chip = button('chip-button' + (out ? '' : ' on'), label + (out ? ' 안 씀' : ' 씀'), () => {
					const next = out ? excluded.filter(item => item !== kind) : excluded.concat(kind);
					save({ excluded: next }, out ? label + ' 에 다시 맡깁니다.' : label + ' 에는 알아서 맡기지 않습니다.');
				});
				chip.disabled = !editable || (!out && excluded.length > 0);
				chip.setAttribute('aria-pressed', out ? 'false' : 'true');
				kindRow.appendChild(chip);
			}
			body.appendChild(kindRow);

			const known = (data.usages || []).filter(usage => usage.remaining !== undefined && usage.remaining !== null);
			const amounts = known.map(usage => usage.label + ' ' + usage.remaining + '%').join(' · ');
			const now = !routing.enabled && !data.note ? '꺼져 있습니다. AI 를 말하지 않은 일은 기본 AI의 새 세션에 맡깁니다.'
				: !routing.enabled ? '사용량 따라 고르기는 꺼져 있습니다. 지금: ' + data.note
				: data.note ? '지금: ' + data.note
					: '지금: 남은 양 차이가 크지 않아 기본 AI에 맡깁니다' + (amounts ? ' (' + amounts + ')' : '') + '.';
			body.appendChild(el('p', 'muted usage-routing-now', now));
			body.appendChild(el('p', 'muted', '지시에 "코덱스로"·"클로드에게" 처럼 AI 를 말하거나 세션을 콕 집으면 그대로 따릅니다.'));
			if (!editable) {
				body.appendChild(el('p', 'muted', 'PC 앙상블을 새 버전으로 올리면 여기서 바꿀 수 있습니다.'));
			}
		};
		api('/api/usage-routing').then(draw, error => {
			body.textContent = '';
			// PC 가 답은 했지만 거절했으면 이 기능을 모르는 옛 PC 다.
			body.appendChild(el('p', 'muted', error instanceof ApiError ? 'PC 앙상블을 새 버전으로 올리면 여기서 고를 수 있습니다.' : 'PC 에 닿지 않아 불러오지 못했습니다.'));
		});
		return panel;
	}

	const POWER_VERB = { shutdown: 'PC 를 끕니다', reboot: 'PC 를 다시 켭니다' };

	/**
	 * 메뉴 › 연결된 PC › 전원: 이 PC 를 끄기·절전·다시 켜기(재부팅). 끄기·다시 켜기는 1분 뒤로 걸어 두고 그 사이 취소할 수 있다.
	 * 끈 PC 는 연결이 끊긴 화면의 "PC 켜기"(NAS 중계 · Wake-on-LAN)로 다시 켠다.
	 */
	function powerPanel() {
		const box = el('div', 'pc-power');
		let timer = 0;
		/** 걸어 둔 끄기·다시 켜기가 일어날 휴대폰 시각 (PC 가 보낸 남은 시간으로 센다). */
		let deadline = 0;
		const draw = (status, fresh) => {
			clearTimeout(timer);
			box.textContent = '';
			if (fresh) {
				deadline = status && status.scheduled ? Date.now() + status.scheduled.left : 0;
			}
			if (!status || !status.available) {
				box.hidden = true;
				return;
			}
			box.hidden = false;
			box.appendChild(el('div', 'notify-label', 'PC 전원'));
			const scheduled = status.scheduled;
			if (scheduled && deadline > Date.now()) {
				const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
				const card = el('div', 'pc-ready');
				const words = el('div', 'pc-ready-words');
				words.appendChild(el('div', 'pc-ready-title', left + '초 뒤 ' + POWER_VERB[scheduled.action]));
				words.appendChild(el('div', 'muted', '취소하면 PC 를 그대로 둡니다.'));
				card.appendChild(words);
				card.appendChild(pcButton('primary', 'close', '취소', '걸어 둔 끄기·다시 켜기를 취소합니다', () => run('cancel')));
				box.appendChild(card);
				timer = setTimeout(() => {
					if (box.isConnected) {
						draw(status);
					}
				}, 1000);
			}
			const row = el('div', 'notify-row pc-actions');
			row.appendChild(pcButton('secondary', 'power', '끄기', '1분 뒤 PC 를 끕니다 (그 사이 취소할 수 있음)', () => confirmRun('shutdown', status)));
			row.appendChild(pcButton('secondary', 'moon', '절전', 'PC 를 절전 상태로 둡니다', () => confirmRun('sleep', status)));
			row.appendChild(pcButton('secondary', 'rotate', '재부팅', '1분 뒤 PC를 재부팅합니다', () => confirmRun('reboot', status)));
			box.appendChild(row);
			if (status.wake && status.wake.note) {
				box.appendChild(el('p', 'muted', status.wake.note));
			}
		};
		const run = async action => {
			try {
				const next = await api('/api/pc-power', { action });
				draw(next, true);
				toast(action === 'cancel' ? 'PC 끄기·다시 켜기를 취소했습니다.'
					: action === 'sleep' ? '곧 PC 가 절전에 들어갑니다. 연결이 끊긴 화면의 "PC 켜기"로 깨웁니다.'
						: '1분 뒤 ' + POWER_VERB[action] + '. 그 사이 여기서 취소할 수 있습니다.');
			} catch (error) {
				toast(error.message || '하지 못했습니다.');
			}
		};
		const confirmRun = async (action, status) => {
			const busy = status.busy ? '지금 작업 중인 세션이 ' + status.busy + '개 있습니다. 하던 일은 멈추고, 다시 켜면 이어서 할 수 있습니다. ' : '';
			const unsaved = 'PC 의 다른 프로그램은 저장하지 않은 것을 묻지 않고 닫힙니다. ';
			const titles = { shutdown: 'PC 를 끌까요?', sleep: 'PC 를 절전할까요?', reboot: 'PC 를 다시 켤까요?' };
			const details = {
				shutdown: busy + unsaved + '1분 뒤 꺼집니다. ' + ((status.wake && status.wake.note) || ''),
				sleep: busy + '5초 뒤 절전에 들어갑니다. 연결이 끊긴 화면의 "PC 켜기"로 깨웁니다.',
				reboot: busy + unsaved + '1분 뒤 다시 켜집니다. Windows 로그인 뒤 앙상블이 저절로 켜지면 다시 이어집니다.',
			};
			const labels = { shutdown: '끄기', sleep: '절전', reboot: '다시 켜기' };
			if (await ask(titles[action], details[action], labels[action])) {
				await run(action);
			}
		};
		box.textContent = 'PC 전원 상태 확인 중…';
		api('/api/pc-power/status').then(status => {
			if (status && status.available) draw(status, true);
			else box.textContent = '이 PC에서는 전원을 제어할 수 없습니다.';
		}, () => { box.textContent = '전원 상태 확인 실패. PC 연결 후 다시 시도하세요.'; });
		return box;
	}

	function sessionAdminPanel() {
		const panel = el('section', 'panel');
		panel.appendChild(el('h3', null, '세션 관리'));
		panel.appendChild(button('secondary', '세션 이름·순서 관리', openSessionAdmin));
		return panel;
	}

	function openSessionAdmin() {
		sheet('세션 관리', body => {
			let current = '';
			let pending = false;
			const request = (path, data) => api('/api/session-admin/' + path, data);
			const row = (...nodes) => {
				const line = el('div', 'sheet-actions');
				line.style.marginTop = '8px';
				line.style.flexWrap = 'wrap';
				line.append(...nodes);
				body.appendChild(line);
			};
			const field = (tag, label) => {
				const wrap = el('label', 'sheet-sub', label);
				wrap.style.display = 'block';
				const input = el(tag, 'notify-select');
				input.style.cssText = 'display:block;width:100%;box-sizing:border-box;min-height:42px;margin-top:4px;border-radius:10px;padding:8px;font-size:16px';
				wrap.appendChild(input);
				body.appendChild(wrap);
				return input;
			};
			const select = (label, items, value, change) => {
				const box = field('select', label);
				for (const item of items) {
					const option = el('option', null, item.name);
					option.value = item.id;
					box.appendChild(option);
				}
				if (items.some(item => item.id === value)) { box.value = value; }
				if (change) { box.onchange = () => change(box.value); }
				return box;
			};
			const action = (label, fn, disabled) => {
				const btn = button('secondary', label, fn);
				btn.disabled = !!disabled;
				return btn;
			};
			async function refresh(path, payload) {
				if (pending) { return; }
				pending = true;
				body.inert = true;
				let saved = false;
				try {
					if (path) {
						await request(path, payload);
						saved = true;
						toast(path === 'message' ? '메시지를 보냈습니다.' : '변경했습니다.');
					}
					const list = await request('list');
					if (body.isConnected) { draw(list); }
				} catch (error) {
					if (saved || !path) {
						body.textContent = saved ? '변경은 반영됐지만 목록을 받지 못했습니다.' : '목록을 받지 못했습니다.';
						row(action('다시 불러오기', () => refresh()));
					}
					toast(error.message || 'PC 연결을 확인하세요.');
				} finally {
					pending = false;
					body.inert = false;
				}
			}
			function draw(list) {
				body.textContent = '';
				const { sessions } = list;
				const ordered = sessions.map(s => ({ id: s.id, name: (s.hidden ? '[숨김] ' : '') + s.name + ' · ' + s.kind + ' · ' + s.id.slice(0, 6) }));
				row(action('목록 새로고침', () => refresh()));
				if (ordered.length) {
					current = select('관리할 세션', ordered, current, id => { current = id; draw(list); }).value;
					const s = sessions.find(item => item.id === current);
					const sessionId = s.id;
					// 0.4.0 까지의 PC 는 그룹 안에서만 옮기고 groupId 가 없으면 거절한다. 새 PC 는 groupId 를 보내지 않아 모두 한 줄이다.
					const peers = sessions.filter(item => item.groupId === s.groupId);
					const index = peers.indexOf(s);
					const name = field('input', '세션 이름');
					name.value = s.name;
					name.maxLength = 200;
					row(action('이름 변경', () => refresh('rename', { sessionId, name: name.value })),
						action(s.hidden ? '숨김 해제' : '숨기기', async () => {
							if (s.hidden || await ask('세션을 숨길까요?', s.name + ' 세션의 실행이 중단되고 리뷰어 지정도 해제됩니다.', '숨기기')) {
								refresh('hidden', { sessionId, hidden: !s.hidden });
							}
						}));
					const order = delta => refresh('session-order', { sessionId, groupId: s.groupId || '', delta });
					row(action('위로', () => order(-1), index === 0), action('아래로', () => order(1), index === peers.length - 1));
					if (!s.hidden) {
						const live = s.state === 'awake' || s.state === 'busy';
						body.appendChild(el('p', 'sheet-sub', (STATE_LABEL[s.state] || s.state) +
							(s.keepAwake ? ' · 늘 깨어 있기' : '') + (s.kind === 'codex' ? ' · Codex는 메시지를 받을 때 실행됩니다.' : '')));
						if (live || s.kind !== 'codex') {
							row(action(live ? '재우기' : '깨우기', () => refresh(live ? 'sleep' : 'wake', { sessionId }),
								live && (s.state === 'busy' || s.keepAwake)));
						}
						const visible = new Set(sessions.filter(item => !item.hidden && item.id !== sessionId).map(item => item.id));
						if (visible.size) {
							const recipient = select('받는 세션', ordered.filter(item => visible.has(item.id)));
							const message = field('textarea', s.name + ' 세션에서 보낼 메시지');
							message.rows = 3;
							message.maxLength = 32000;
							row(action('세션 간 메시지 보내기', async () => {
								const value = message.value.trim();
								if (!value) { message.focus(); return; }
								const to = recipient.value;
								if (await ask('메시지를 보낼까요?', s.name + ' → ' + recipient.selectedOptions[0].textContent + '\n' + value, '보내기')) {
									refresh('message', { sessionId, to, message: value });
								}
							}));
						}
					}
				} else {
					body.appendChild(el('p', 'sheet-sub', '등록된 세션이 없습니다.'));
				}
			}
			body.textContent = '목록을 불러오는 중…';
			refresh();
		});
	}

	function pcSettingsPanel() {
		const panel = el('section', 'panel');
		panel.appendChild(el('h3', null, 'PC 설정'));
		const entry = (title, draw) => panel.appendChild(button('secondary wide', title, () => {
			sheet(title, body => {
				const load = async () => {
					body.textContent = '불러오는 중…';
					try {
						const info = await api('/api/pc-settings/state');
						body.textContent = '';
						draw(body, info, action);
					} catch (error) {
						body.textContent = error.message || 'PC 연결을 확인하세요.';
						body.appendChild(button('secondary wide', '다시 시도', load));
					}
				};
				const action = (label, run) => button('primary wide', label, async event => {
					const node = event.currentTarget;
					const controls = Array.from(body.querySelectorAll('button, input, select')).filter(c => !c.disabled);
					controls.forEach(c => { c.disabled = true; });
					node.textContent = '처리 중…';
					try {
						if (await run() === false) { return; }
						toast('적용했습니다.');
						if (body.isConnected) { await load(); }
					} catch (error) { toast(error.message || '변경하지 못했습니다.'); }
					finally {
						node.textContent = label;
						controls.forEach(c => { c.disabled = false; });
					}
				});
				load();
			});
		}));
		const select = (label, choices, value) => {
			const node = el('select');
			node.setAttribute('aria-label', label);
			choices.forEach(([id, name]) => node.add(new Option(name, id)));
			node.value = String(value);
			return node;
		};
		ofModule('cli-update', entry('CLI 업데이트', (body, info, action) => {
			for (const item of info.cli) {
				const kind = item.kind;
				const box = el('div', 'panel');
				box.appendChild(el('h3', null, [item.label, item.version, item.latest && item.latest !== item.version ? '최신 ' + item.latest : ''].filter(Boolean).join(' · ')));
				const status = item.running ? '업데이트 중…' : item.waiting || item.message || '아직 확인하지 않았습니다.';
				box.appendChild(el('p', 'muted', status + (item.checkedAt ? ' · ' + new Date(item.checkedAt).toLocaleString() : '')));
				const mode = select('자동 업데이트', [['idle', '일하는 세션이 없을 때'], ['daily', '매일 정한 시각 뒤에'], ['off', '자동 업데이트 끄기']], item.policy.mode);
				const hour = select('PC 기준 시각', Array.from({ length: 24 }, (_, i) => [i, i + '시 (PC 기준)']), item.policy.hour);
				mode.onchange = () => { hour.hidden = mode.value !== 'daily'; };
				mode.onchange();
				box.append(mode, hour, action('조건 저장', () => api('/api/pc-settings/policy', { kind, mode: mode.value, hour: Number(hour.value) })));
				const update = action('지금 업데이트', async () => {
					if (!await ask(item.label + ' 업데이트', 'PC에서 새 버전을 확인하고 설치합니다.', '업데이트')) { return false; }
					return api('/api/pc-settings/update', { kind }, 300000);
				});
				update.disabled = item.running || item.busy;
				if (item.busy) { box.appendChild(el('p', 'muted', '작업 중인 세션이 있어 지금은 업데이트할 수 없습니다.')); }
				box.appendChild(update);
				body.appendChild(box);
			}
		}));
		ofModule('bus', entry('세션 버스', (body, { bus }, action) => {
			body.appendChild(el('p', null, bus.running ? '연결됨 · 다른 세션 ' + bus.count + '개' : '꺼짐'));
			if (bus.error) { body.appendChild(el('p', 'muted', bus.error)); }
			body.appendChild(action(bus.running ? '버스 중지' : '버스 시작', async () => {
				if (bus.running && !await ask('버스 중지', '다른 앱의 세션과 메시지를 주고받을 수 없게 됩니다.', '중지')) { return false; }
				return api('/api/pc-settings/bus', { running: !bus.running });
			}));
		}));
		ofModule('dispatch', entry('작업 폴더', (body, { folders }, action) => {
			const field = (label, value, max) => {
				const input = el('input');
				input.placeholder = label;
				input.setAttribute('aria-label', label);
				input.value = value || '';
				input.maxLength = max;
				input.style.width = '100%';
				return input;
			};
			const base = field('기본 폴더 경로', folders.defaultFolder, 1000);
			body.append(el('h3', null, '기본 폴더'), base, el('p', 'muted', 'PC의 로컬 절대 경로를 입력하세요. 비우면 최근 폴더 또는 세션 전용 폴더를 사용합니다.'));
			const list = el('div');
			body.append(el('h3', null, '주제별 작업 폴더'), el('p', 'muted', '관리창 지시에 맞는 낱말이 여럿이면 가장 긴 낱말의 폴더를 사용합니다.'), list);
			const rows = new Map();
			const add = rule => {
				if (rows.size >= 50) { toast('최대 50개까지 추가할 수 있습니다.'); return; }
				const row = el('div', 'panel');
				const topic = field('주제 낱말 (쉼표로 구분)', rule.topic, 500);
				const folder = field('PC 폴더 경로', rule.folder, 1000);
				row.append(topic, folder, button('secondary', '주제 삭제', () => { rows.delete(row); row.remove(); }));
				list.appendChild(row);
				rows.set(row, { topic, folder });
			};
			folders.rules.forEach(add);
			body.append(button('secondary wide', '주제 추가', () => add({})), action('폴더 저장', async () => {
				const rules = Array.from(rows.values(), r => ({ topic: r.topic.value.trim(), folder: r.folder.value.trim() }));
				if (!await ask('폴더 설정 저장', '새 작업에 적용되며, 주제가 맞으면 쉬고 있는 세션의 작업 폴더도 바뀔 수 있습니다.', '저장')) { return false; }
				return api('/api/pc-settings/folders', { defaultFolder: base.value.trim(), rules });
			}));
		}));
		entry('새 세션 기본값', (body, info, action) => {
			const kinds = [['claude', 'Claude'], ['codex', 'Codex']];
			const tool = select('기본 도구', kinds, info.kind);
			body.append(el('h3', null, '기본 도구'), tool, action('기본 도구 저장', () => api('/api/pc-settings/tool', { kind: tool.value })));
			for (const [kind, label] of kinds) {
				const box = el('div', 'panel');
				body.appendChild(box);
				box.appendChild(el('h3', null, label));
				const row = el('div', 'composer-settings new-settings', '불러오는 중…');
				box.appendChild(row);
				api('/api/options', { kind }).then(options => {
					if (!box.isConnected) { return; }
					let picked = defaultSettings(kind, options);
					const refresh = () => drawPickedSettings(row, options, picked, next => { picked = next; refresh(); });
					refresh();
					box.appendChild(action(label + ' 기본값 저장', async () => {
						const confirmed = OPEN_PERMISSIONS.includes(picked.permissionMode);
						if (confirmed && !await ask('새 세션 권한 변경', '앞으로 이 도구로 만드는 세션은 작업 실행 시 권한 확인을 건너뜁니다.', '적용')) { return false; }
						await api('/api/pc-settings/defaults', { ...picked, confirmed });
						delete state.kindOptions[kind];
					}));
				}).catch(() => { row.textContent = '설정을 불러오지 못했습니다. 창을 다시 여세요.'; });
			}
		});
		return panel;
	}

	/** 판 안의 검색 칸. */
	function sheetSearch(body, label, changed) {
		const input = el('input', 'report-search-input');
		input.type = 'search';
		input.maxLength = 256;
		input.placeholder = label;
		input.setAttribute('aria-label', label);
		input.addEventListener('input', changed);
		const box = el('div', 'report-search');
		box.appendChild(input);
		body.appendChild(box);
		return input;
	}

	function sheetMatches(input, fields) {
		const value = fields.join(' ').toLowerCase();
		return input.value.trim().toLowerCase().split(/\s+/).every(word => value.includes(word));
	}

	/** 세션을 여러 개 골라 한꺼번에 지시하거나 지운다. */
	function openSessionPicker() {
		sheet('세션 여러 개 고르기', pickSessions);
	}

	function pickSessions(body, close) {
		const selected = new Set(); // 전에 지시하려고 고른 세션이 지울 것에 섞이지 않게 늘 빈 채로 시작한다
		let timer, folders = new Set(), only = false, generation = 0;
		const query = sheetSearch(body, '세션 · 작업 · 일감 번호 · 폴더 검색', () => {
			clearTimeout(timer);
			const ticket = ++generation;
			folders = new Set();
			draw();
			const term = query.value.trim();
			if (!term) { return; }
			timer = setTimeout(async () => {
				if (!body.isConnected) { return; }
				try {
					const result = await api('/api/board/search', { query: term });
					if (generation === ticket) { folders = new Set(result.ids); draw(); }
				} catch {
					if (generation === ticket && body.isConnected) { toast('폴더 검색 실패'); }
				}
			}, 300);
		});
		const actions = el('div', 'notify-row');
		const list = el('div');
		const apply = button('primary', '', () => {
			const valid = new Set(candidates().filter(entry => entry.allowed).map(entry => entry.session.id));
			if ([...selected].some(id => !valid.has(id))) { toast('대상 변경됨. 선택 초기화 후 다시 선택'); return; }
			if (selected.size > 256) { toast('한 번에 최대 256개 선택 가능'); return; }
			state.selected.clear();
			for (const id of selected) { state.selected.add(id); }
			state.target = selected.size || state.picked.size ? 'selected' : restTarget();
			close();
			location.hash = '#/';
		});
		const remove = button('secondary', '지우기', async () => {
			const targets = candidates().filter(item => !item.external && item.allowed && selected.has(item.session.id)).map(item => item.session);
			if (!targets.length || targets.length !== selected.size) {
				toast('이 PC의 일반 세션만 골라 주세요.');
				return;
			}
			const names = targets.map(s => s.name + (s.state === 'busy' ? ' (작업 중)' : '')).join(' · ');
			const answer = await askWithOption('세션 ' + targets.length + '개 지우기', names + '\n진행 중인 작업도 중단됩니다. 기본적으로 대화 기록은 PC에 남습니다.', '지우기', DELETE_HISTORY_OPTION);
			if (!answer || !body.isConnected) return;
			body.inert = true;
			const failed = [];
			for (const s of targets) {
				try {
					await api('/api/delete-session', { sessionId: s.id, deleteHistory: answer.checked });
					selected.delete(s.id);
					state.selected.delete(s.id);
					if (answer.checked) forgetSessionFiles(s.id);
				} catch (error) {
					failed.push(s.name + ' (' + (error instanceof NetworkError ? 'PC에 닿지 않음' : error.message) + ')');
				}
			}
			toast('세션 ' + (targets.length - failed.length) + '개를 지웠습니다.' + (failed.length ? ' ' + failed.length + '개는 지우지 못했습니다: ' + failed.join(', ') : ''));
			settleTarget(true);
			await loadSnapshot().catch(() => undefined);
			body.inert = false;
			if (body.isConnected) draw();
		});
		remove.setAttribute('aria-label', '고른 세션 지우기');
		const run = el('div', 'sheet-actions');
		run.append(remove, apply);
		body.append(actions, run, list);
		function candidates() {
			return sessionsInOrder().map(session => ({ session, allowed: canAssign(session), external: false }))
				.concat((state.snapshot?.external || []).map(session => ({ session, allowed: true, external: true })));
		}
		function draw() {
			const shown = candidates().filter(({ session }) => (!only || selected.has(session.id)) &&
				(folders.has(session.id) || sheetMatches(query, [session.name, session.work?.title, session.issueKey, session.kind])));
			actions.replaceChildren();
			for (const add of [true, false]) {
				actions.appendChild(button('chip-button', add ? '결과 모두 선택' : '결과 선택 해제', () => {
					for (const { session, allowed } of shown) {
						if (add && allowed) { selected.add(session.id); }
						if (!add) { selected.delete(session.id); }
					}
					draw();
				}));
			}
			actions.append(button('chip-button', only ? '전체 보기' : '선택만 보기', () => { only = !only; draw(); }),
				button('chip-button', '전체 해제', () => { selected.clear(); only = false; draw(); }));
			remove.hidden = !selected.size;
			apply.textContent = selected.size ? selected.size + '개 세션에 지시 작성' : '지시할 세션을 고르세요';
			remove.textContent = selected.size + '개 지우기';
			apply.disabled = remove.disabled = !selected.size;
			list.replaceChildren();
			for (const { session, allowed, external } of shown) {
				const line = el('div', 'notify-row');
				const check = el('input');
				check.type = 'checkbox';
				check.checked = selected.has(session.id);
				check.disabled = !allowed && !check.checked;
				check.addEventListener('change', () => {
					if (check.checked) { selected.add(session.id); } else { selected.delete(session.id); }
					draw();
				});
				const label = el('label', 'kind');
				label.append(check, el('span', null, [session.name, session.issueKey, session.work?.title,
					external ? '외부' : !allowed ? '지시 제외' : ''].filter(Boolean).join(' · ')));
				line.appendChild(label);
				if (!external) {
					line.appendChild(button('chip-button', '대화', () => { location.hash = '#/s/' + session.id; }));
				}
				list.appendChild(line);
			}
			if (!shown.length) { list.textContent = '표시할 세션 없음'; }
		}
		draw();
	}

	function boardToolsPanel() {
		const panel = el('section', 'panel');
		panel.appendChild(el('h3', null, '일감과 지시 대상'));
		const row = el('div', 'notify-row');
		panel.appendChild(row);
		function tasks(body) {
			let items = [], attachable = false, removed = false, pending = false;
			const query = sheetSearch(body, '일감 번호 · 제목 · 목적 · 세션 검색', draw);
			const toggle = button('chip-button', '', () => { removed = !removed; draw(); });
			const list = el('div');
			body.append(toggle, button('chip-button', '새로고침', reload), list);
			async function reload() {
				if (pending) { return; }
				pending = true;
				list.textContent = '일감 불러오는 중…';
				try {
					const result = await api('/api/tasks');
					items = result.tasks;
					attachable = result.attachable === true; // 옛 PC 는 진행 중 일감 피드백의 첨부를 말없이 버린다
				} catch (error) {
					items = [];
					toast(error.message || '일감 조회 실패');
				} finally {
					pending = false;
					draw();
				}
			}
			function draw() {
				if (pending) { return; }
				toggle.textContent = removed ? '보드에서 뺀 일감 감추기' : '보드에서 뺀 일감도 보기';
				toggle.setAttribute('aria-pressed', String(removed));
				list.replaceChildren();
				for (const task of items) {
					if ((!removed && task.removedFromBoard) || !sheetMatches(query, [task.issueKey, task.title, task.purpose,
						...task.sessions.map(session => session.name)])) { continue; }
					const item = el('details', 'panel');
					item.appendChild(el('summary', null, (task.removedFromBoard ? '[보드 제외] ' : '') +
						task.issueKey + ' · ' + taskStatusLabel(task.status) + ' · ' + (task.title || '제목 없음')));
					item.addEventListener('toggle', () => {
						if (item.open && item.childElementCount === 1) { controls(item, task); }
					});
					list.appendChild(item);
				}
				if (!list.childElementCount) { list.textContent = '표시할 일감 없음'; }
			}
			function controls(item, task) {
				const issueKey = task.issueKey;
				let saving = false;
				async function change(path, patch, label, input, text, sent) {
					if (saving) { return; }
					saving = true;
					try {
						if (!input && !await ask(label, issueKey + ' · ' + (task.title || ''), label)) { return; }
						if (!item.isConnected) { return; }
						await api(path, { issueKey, previous: task.status, ...patch }, uploadTimeout(patch.attachments || []));
						toast(label + ' 완료');
						if (input) {
							closeQuestions(patch.sessionId, text);
							if (input.value.trim() === text) { input.value = ''; }
							sent();
						} else {
							state.tasks = null;
							await reload();
						}
					} catch (error) {
						toast(error.message || '요청 실패');
					} finally { saving = false; }
				}
				const actions = el('div', 'notify-row');
				item.appendChild(actions);
				actions.appendChild(button('chip-button', '일감 흐름', () => { location.hash = '#/t/' + encodeURIComponent(issueKey); }));
				if (task.status === 'done') {
					actions.appendChild(doneFeedbackButton(task));
				}
				for (const [status, name] of TASK_COLUMNS) {
					if (status === task.status || (task.status === 'review') !== (status === 'done')) { continue; }
					const label = name + '(으)로 이동';
					actions.appendChild(button('chip-button', name, () =>
						change(status === 'done' ? '/api/approve-task' : '/api/board/status', { status }, label)));
				}
				if (task.status !== 'review' || task.removedFromBoard) {
					const label = task.removedFromBoard ? '보드에 되돌리기' : '보드에서 빼기';
					actions.appendChild(button('secondary', label, () => change('/api/board/visibility', { removed: !task.removedFromBoard }, label)));
				}
				const owner = task.workSession?.working && sessionOf(task.workSession.id);
				if (task.status !== 'done' && task.status !== 'review' && owner && canAssign(owner) && owner.issueKey === issueKey) {
					const input = el('textarea', 'report-search-input');
					input.placeholder = owner.name + '에게 피드백';
					input.setAttribute('aria-label', input.placeholder);
					input.maxLength = 20000;
					const files = [];
					const line = el('div', 'attach-line');
					const previews = el('div', 'previews');
					const showPreviews = () => drawAttachmentPreviews(previews, files, showPreviews);
					if (attachable) {
						const { picker, attach } = attachPicker(() => files, showPreviews, input);
						line.append(picker, attach, previews);
					}
					item.append(input, line, button('secondary', '피드백 보내기', () => {
						const text = input.value.trim();
						if (!text) {
							if (files.length) { toast('첨부와 함께 피드백을 적으세요.'); }
							return;
						}
						const mine = [...files];
						try {
							const attachments = attachmentPayload(withPickFiles(owner.id, text, mine));
							change('/api/board/feedback', { sessionId: owner.id, message: withPicks(owner.id, text), attachments }, '피드백 전송', input, text, () => {
								// 보내는 사이 새로 붙이거나 그린 것은 남긴다.
								files.splice(0, files.length, ...files.filter(file => !mine.includes(file)));
								releaseAttachments(mine);
								showPreviews();
							});
						} catch (error) { toast(error.message); }
					}));
				}
			}
			reload();
		}
		row.append(button('secondary', '일감 상태·보드', () => sheet('일감 관리', tasks)),
			button('secondary', '세션 검색·다중 지시', openSessionPicker));
		return panel;
	}

	function renderMenu() {
		root.textContent = '';
		root.appendChild(header('메뉴', '', { back: '#/' }));
		// 여기서 PC 를 다시 시작하거나 새 버전을 넣으면 이 띠에서 고양이들이 기다리다 만세를 부른다.
		root.appendChild(offlineBanner());
		const page = el('main', 'menu');
		root.appendChild(page);
		const snapshot = state.snapshot;
		const info = el('section', 'panel');
		info.appendChild(el('h3', null, '연결된 PC'));
		info.appendChild(el('p', null, snapshot ? snapshot.computer + ' · 앙상블 ' + snapshot.version : '확인하는 중…'));
		info.appendChild(el('p', 'muted', state.offline ? 'PC에 닿지 않습니다.' : '연결됨 · ' + location.host));
		pcBox = el('div', 'pc-update');
		info.appendChild(pcBox);
		drawPc(snapshot && snapshot.pc);
		refreshPc();
		if (!state.offline) {
			info.appendChild(ofModule('pc-power', powerPanel()));
		}
		page.appendChild(info);

		// AI 별 남은 사용량 (자세히)
		if (snapshot && snapshot.providers && snapshot.providers.length) {
			const usagePanel = el('section', 'panel');
			usagePanel.appendChild(el('h3', null, 'AI 사용량'));
			const usageBox = el('div', 'usage-strip detailed');
			usagePanel.appendChild(usageBox);
			drawUsage(usageBox, true);
			page.appendChild(usagePanel);
		}
		if (!state.offline) {
			page.appendChild(sessionAdminPanel());
			page.appendChild(boardToolsPanel());
			page.appendChild(pcSettingsPanel());
			page.appendChild(contextOptimizationPanel());
			if (resourceKnown()) { page.appendChild(resourcesPanel()); }
			page.appendChild(aiSettingsPanel());
			page.appendChild(usageRoutingPanel());
		}

		const look = el('section', 'panel');
		page.appendChild(look);
		/** 테마: 밝기와 색. 누르면 바로 바뀐다. */
		const drawLook = () => {
			look.textContent = '';
			look.appendChild(el('h3', null, '테마'));
			look.appendChild(el('div', 'notify-label', '밝기'));
			const modes = el('div', 'notify-row');
			for (const [mode, label] of THEME_MODES) {
				const chip = button('chip-button' + (theme.mode === mode ? ' on' : ''), label, () => {
					setTheme({ mode });
					drawLook();
				});
				chip.setAttribute('aria-pressed', theme.mode === mode ? 'true' : 'false');
				modes.appendChild(chip);
			}
			look.appendChild(modes);
			look.appendChild(el('div', 'notify-label', '색'));
			const colors = el('div', 'theme-swatches');
			const dark = document.documentElement.dataset.mode === 'dark';
			for (const [id, label, light, night, grad] of THEME_PALETTES) {
				const swatch = button('theme-swatch' + (theme.palette === id ? ' on' : ''), '', () => {
					setTheme({ palette: id });
					drawLook();
				});
				const preview = el('span', 'theme-preview');
				preview.dataset.art = id;
				preview.setAttribute('aria-hidden', 'true');
				preview.style.setProperty('--preview-fill', grad ? 'linear-gradient(135deg, ' + grad[0] + ', ' + grad[1] + ' 55%, ' + grad[2] + ')' : dark ? night : light);
				swatch.appendChild(preview);
				swatch.appendChild(el('span', 'theme-name', label));
				swatch.setAttribute('aria-pressed', theme.palette === id ? 'true' : 'false');
				colors.appendChild(tip(swatch, label + ' 테마'));
			}
			look.appendChild(colors);
		};
		drawLook();

		if (!state.offline) {
			const tidy = ofModule('data-cleanup', el('section', 'panel'));
			tidy.appendChild(el('h3', null, '테스트 데이터 정리'));
			tidy.appendChild(el('p', 'muted', '앙상블 세션들이 만든 시험 자료와 부산물을 담당 에이전트가 조사합니다. 남길 것과 지울 것을 물어보고, 승인한 것만 지웁니다.'));
			const start = button('secondary', '정리 시작', () => startCleanup(start));
			tidy.appendChild(start);
			page.appendChild(tidy);
		}

		const cleanup = ofModule('idle-cleanup', el('section', 'panel'));
		cleanup.appendChild(el('h3', null, '쉬는 세션 정리'));
		cleanup.appendChild(el('p', 'muted', '오래 쉰 세션은 목록에서 정리합니다 (대화 기록은 PC에 남음). 항상 깨어 있게 한 세션은 정리하지 않습니다.'));
		const currentCleanup = snapshot ? snapshot.idleCleanupMs : undefined;
		for (const [ms, label] of CLEANUP_CHOICES) {
			const option = el('label', 'kind');
			const radio = el('input');
			radio.type = 'radio';
			radio.name = 'cleanup';
			radio.checked = currentCleanup === ms;
			radio.addEventListener('change', async () => {
				try {
					await api('/api/idle-cleanup', { ms });
					toast(ms ? label + ' 넘게 쉰 세션은 정리합니다.' : '쉬는 세션을 정리하지 않습니다.');
					await loadSnapshot();
				} catch (error) {
					toast(error.message || '바꾸지 못했습니다.');
				}
			});
			option.appendChild(radio);
			const text = el('div');
			text.appendChild(el('div', 'kind-name', ms ? label + ' 쉬면 정리' : label));
			option.appendChild(text);
			cleanup.appendChild(option);
		}
		page.appendChild(cleanup);

		// 받아 둔 파일: 메뉴에는 몇 개·얼마인지만 두고, 목록과 지우기는 따로 된 파일 관리 화면(#/files)에서 한다.
		// (목록을 메뉴에 다 펼치면 파일이 많을 때 아래 설정까지 한참 내려야 한다)
		const files = el('section', 'panel saved-files');
		files.appendChild(el('h3', null, '받아 둔 파일'));
		files.appendChild(el('p', 'muted', saved.files.size
			? savedSummary() + ' · 다시 볼 때 PC에서 받지 않고 바로 보입니다.'
			: '아직 받아 둔 파일이 없습니다. 보고나 대화의 이미지·영상·문서를 열면 휴대폰에 남겨 둡니다.'));
		if (saved.files.size || saved.reports.size) {
			const manageFiles = button('secondary saved-open', '', () => { location.hash = '#/files'; });
			manageFiles.appendChild(el('span', null, '파일 관리'));
			manageFiles.appendChild(svgIcon('chevron'));
			files.appendChild(manageFiles);
		}
		page.appendChild(files);

		if (!bridge) {
			const note = el('section', 'panel');
			note.appendChild(el('h3', null, '브라우저로 접속 중'));
			note.appendChild(el('p', 'muted', '작업 알림과 집 밖 접속(NAS 중계)은 휴대폰 앱에서 쓸 수 있습니다.'));
			page.appendChild(note);
			return;
		}

		const notify = el('section', 'panel');
		notify.appendChild(el('h3', null, '작업 알림'));
		/** 확인 간격을 직접 적는 칸을 펼쳤는지. */
		let notifyCustomOpen = false;
		const readNotify = () => {
			try {
				return JSON.parse(bridge.notifyState()) || {};
			} catch (error) {
				return {};
			}
		};
		const drawNotify = () => {
			while (notify.children.length > 1) {
				notify.lastChild.remove();
			}
			if (!bridge.notifyState || !bridge.setNotifyMode) {
				notify.appendChild(el('p', 'muted', '이 앱 버전에서는 작업 알림을 쓸 수 없습니다.'));
				return;
			}
			const current = readNotify();
			const rich = !!bridge.setNotifyOptions;
			const interval = current.interval || 15;
			// 2.1.4 부터는 간격을 마음대로 정할 수 있다(앱이 받는 범위를 알려 준다).
			const minInterval = Number(current.minInterval) || 0;
			const maxInterval = Number(current.maxInterval) || 0;
			const custom = minInterval > 0 && maxInterval >= minInterval;
			const modes = rich ? [
				['off', '끄기', '작업 알림을 받지 않습니다.'],
				['app', '앱이 켜져 있을 때', '앱을 열어 둔 동안 바로 알립니다. 앱을 닫으면 오지 않습니다.'],
				['periodic', '앱을 닫아도 확인', '앱이 켜져 있으면 바로 알리고, 닫은 뒤에는 ' + intervalLabel(interval) + '마다 PC에 물어 알립니다.'],
			] : NOTIFY_MODES;
			for (const [mode, label, description] of modes) {
				const option = el('label', 'kind');
				const radio = el('input');
				radio.type = 'radio';
				radio.name = 'notify';
				radio.checked = current.mode === mode;
				radio.addEventListener('change', () => {
					bridge.setNotifyMode(mode);
					setTimeout(drawNotify, 400);
				});
				option.appendChild(radio);
				const text = el('div');
				text.appendChild(el('div', 'kind-name', label));
				text.appendChild(el('div', 'kind-reason', description));
				option.appendChild(text);
				notify.appendChild(option);
			}
			if (current.mode && current.mode !== 'off' && current.allowed === false && bridge.openNotifySettings) {
				notify.appendChild(el('p', 'muted', '휴대폰에서 이 앱의 알림이 꺼져 있습니다.'));
				notify.appendChild(button('secondary wide', '알림 설정 열기', () => bridge.openNotifySettings()));
			}
			if (!rich) {
				notify.appendChild(el('p', 'muted', '확인 간격·알릴 일·조용한 시간은 새 휴대폰 앱(2.1.2 이상)에서 고를 수 있습니다. 새 앱에서는 "앱을 닫아도 확인"을 골라도 앱이 켜져 있으면 바로 알립니다.'));
				return;
			}
			if (!current.mode || current.mode === 'off') {
				return;
			}
			const save = (changes, message) => {
				bridge.setNotifyOptions(JSON.stringify(changes));
				if (message) {
					toast(message);
				}
				setTimeout(drawNotify, 300);
			};
			/** 칩 단추 한 줄. on 이면 고른 것으로 보인다. */
			const chipRow = (label, items) => {
				notify.appendChild(el('div', 'notify-label', label));
				const row = el('div', 'notify-row');
				for (const item of items) {
					const chip = button('chip-button' + (item.on ? ' on' : ''), item.label, item.run);
					chip.setAttribute('aria-pressed', item.on ? 'true' : 'false');
					row.appendChild(chip);
				}
				notify.appendChild(row);
				return row;
			};
			/** 확인 간격을 직접 적는 칸: 숫자와 단위(분·시간). 앱이 받는 범위 밖이면 알려 주고 저장하지 않는다. */
			const drawCustomInterval = () => {
				const row = el('div', 'notify-row');
				const amount = el('input', 'notify-number');
				amount.type = 'number';
				amount.inputMode = 'numeric';
				amount.min = '1';
				amount.setAttribute('aria-label', '확인 간격');
				const unit = el('select', 'notify-select');
				for (const [value, label] of [['m', '분'], ['h', '시간']]) {
					const option = el('option', null, label);
					option.value = value;
					unit.appendChild(option);
				}
				unit.setAttribute('aria-label', '간격 단위');
				const inHours = interval % 60 === 0;
				amount.value = String(inHours ? interval / 60 : interval);
				unit.value = inHours ? 'h' : 'm';
				const range = intervalLabel(minInterval) + '부터 ' + intervalLabel(maxInterval);
				const apply = () => {
					const minutes = Math.round(Number(amount.value) * (unit.value === 'h' ? 60 : 1));
					if (!Number.isFinite(minutes) || minutes < minInterval || minutes > maxInterval) {
						toast(range + ' 사이로 정해 주세요.');
						return;
					}
					notifyCustomOpen = false;
					save({ interval: minutes }, '앱을 닫은 뒤에는 ' + intervalLabel(minutes) + '마다 확인합니다.');
				};
				amount.addEventListener('keydown', event => {
					if (event.key === 'Enter') {
						event.preventDefault();
						apply();
					}
				});
				row.appendChild(amount);
				row.appendChild(unit);
				row.appendChild(button('chip-button on', '정하기', apply));
				notify.appendChild(row);
				notify.appendChild(el('p', 'muted', range + '까지 정할 수 있습니다. 안드로이드가 배터리를 아끼려고 조금 늦게 확인할 때가 있습니다.'
					+ (minInterval < 15 ? ' 15분보다 짧으면 배터리를 더 쓰고, 휴대폰이 오래 잠자기(화면 꺼짐)에 있으면 더 늦어질 수 있습니다.' : '')));
			};
			if (current.mode === 'periodic') {
				const preset = NOTIFY_INTERVALS.some(([minutes]) => minutes === interval);
				const chips = NOTIFY_INTERVALS.map(([minutes, label]) => ({
					label,
					on: interval === minutes,
					run: () => {
						notifyCustomOpen = false;
						save({ interval: minutes }, '앱을 닫은 뒤에는 ' + label + '마다 확인합니다.');
					},
				}));
				if (custom) {
					chips.push({
						label: preset ? '직접 정하기' : '직접 · ' + intervalLabel(interval),
						on: !preset || notifyCustomOpen,
						run: () => {
							notifyCustomOpen = !notifyCustomOpen;
							drawNotify();
						},
					});
				}
				chipRow('앱을 닫은 뒤 확인 간격', chips);
				if (custom && notifyCustomOpen) {
					drawCustomInterval();
				}
				if (!custom) {
					notify.appendChild(el('p', 'muted', '간격을 직접 정하려면 새 휴대폰 앱(2.1.4 이상)을 까세요.'));
				}
			}
			chipRow('알릴 일', NOTIFY_EVENTS.map(([key, label]) => ({
				label,
				on: current[key] !== false,
				run: () => save({ [key]: current[key] === false }, label + (current[key] === false ? ' 을(를) 알립니다.' : ' 은(는) 알리지 않습니다.')),
			})));
			// 조용한 시간: 그 시간에는 소리·진동 없이 알림만 쌓는다.
			const quietFrom = Number.isInteger(current.quietFrom) ? current.quietFrom : 23;
			const quietTo = Number.isInteger(current.quietTo) ? current.quietTo : 7;
			const quietRow = chipRow('조용한 시간', [
				{ label: '끄기', on: !current.quiet, run: () => save({ quiet: false }, '조용한 시간을 껐습니다.') },
				{ label: '켜기', on: !!current.quiet, run: () => save({ quiet: true, quietFrom, quietTo }, hourLabel(quietFrom) + '부터 ' + hourLabel(quietTo) + '까지는 소리 없이 알립니다.') },
			]);
			if (current.quiet) {
				const hourSelect = (value, label, key) => {
					const select = el('select', 'notify-select');
					for (let hour = 0; hour < 24; hour++) {
						const option = el('option', null, hourLabel(hour));
						option.value = String(hour);
						select.appendChild(option);
					}
					select.value = String(value);
					select.setAttribute('aria-label', label);
					select.addEventListener('change', () => save({ [key]: Number(select.value) }));
					return select;
				};
				quietRow.appendChild(hourSelect(quietFrom, '조용한 시간 시작', 'quietFrom'));
				quietRow.appendChild(el('span', 'muted', '~'));
				quietRow.appendChild(hourSelect(quietTo, '조용한 시간 끝', 'quietTo'));
				notify.appendChild(el('p', 'muted', '이 시간에는 소리·진동 없이 알림만 쌓아 둡니다.' + (quietFrom === quietTo ? ' 시작과 끝이 같으면 조용한 시간이 없습니다.' : '')));
			}
			if (current.checkedAt) {
				notify.appendChild(el('p', 'muted', '마지막 확인: ' + ago(current.checkedAt) + ' · ' + (current.checkOk ? 'PC에 닿음' : 'PC에 닿지 못함')));
			}
			const tools = el('div', 'notify-row');
			tools.appendChild(button('secondary', '시험 알림 보내기', () => {
				let sent = false;
				try {
					sent = !!bridge.testNotify();
				} catch (error) {
					sent = false;
				}
				toast(sent ? '시험 알림을 보냈습니다.' : '알림이 막혀 있습니다. 허용한 뒤 다시 눌러 보세요.');
				setTimeout(drawNotify, 600);
			}));
			if (bridge.openNotifySettings) {
				tools.appendChild(button('secondary', '소리·진동 설정', () => bridge.openNotifySettings()));
			}
			notify.appendChild(tools);
		};
		drawNotify();
		page.appendChild(notify);

		page.appendChild(remoteAdbPanel());

		const app = el('section', 'panel');
		app.appendChild(el('h3', null, '휴대폰 앱'));
		let version = '';
		try {
			version = bridge.appVersion ? bridge.appVersion() : '';
		} catch (error) {
			// 버전을 알 수 없다.
		}
		if (version) {
			app.appendChild(el('p', 'muted', '앱 버전 ' + version));
		}
		if (bridge.patchInfo) {
			patchBox = el('div', 'patch-info');
			app.appendChild(patchBox);
			drawPatch();
		}
		if (bridge.settings) {
			app.appendChild(button('secondary wide', '연결 설정', () => bridge.settings()));
		}
		if (bridge.reconnect) {
			app.appendChild(button('secondary wide', '다시 연결', () => bridge.reconnect()));
		}
		if (bridge.repair) {
			app.appendChild(button('secondary wide', '다시 페어링', () => bridge.repair()));
		}
		page.appendChild(app);
	}

	// ---- 화면 패치 ----
	// 휴대폰 앱은 NAS 에서 화면 패치를 받아 다시 설치하지 않고 화면을 바꾼다. 메뉴에서 상태를 보고, 받아 둔 화면을 바로 켠다.

	let patchBox = null;
	let patchBanner = null;
	let patchOffered = 0;

	function patchState() {
		try {
			return JSON.parse(bridge.patchInfo());
		} catch (error) {
			return {};
		}
	}

	function drawPatch() {
		if (!patchBox) {
			return;
		}
		const info = patchState();
		patchBox.textContent = '';
		const using = info.serving === 'patch' ? 'NAS에서 받은 화면 ' + (info.activeUi || '') : 'PC 화면' + (info.pcUi ? ' ' + info.pcUi : '');
		patchBox.appendChild(el('p', 'muted', '화면: ' + using + (info.trial ? ' (확인 중)' : '')));
		if (info.lastCheck) {
			patchBox.appendChild(el('p', 'muted', '화면 업데이트 확인: ' + ago(info.lastCheck)));
		}
		if (info.error) {
			patchBox.appendChild(el('p', 'muted patch-error', info.error));
		}
		if (info.stagedUi) {
			patchBox.appendChild(el('p', null, '새 화면 ' + info.stagedUi + '을(를) 받아 두었습니다.'));
			patchBox.appendChild(button('primary wide', '지금 적용', () => bridge.applyPatch()));
		}
		if (info.canPatch !== false && bridge.checkPatch) {
			const check = button('secondary wide', info.checking ? '확인하는 중…' : '화면 업데이트 확인', () => {
				check.disabled = true;
				check.textContent = '확인하는 중…';
				bridge.checkPatch();
			});
			check.disabled = !!info.checking;
			patchBox.appendChild(check);
		}
		// 새 휴대폰 앱: 2.1.5 부터는 앱이 PC·NAS 중 받을 곳과 받는 상태(app)를 알려 준다. 그 전 앱은 NAS 의 새 앱(shellVersion)만 안다.
		const update = info.app && info.app.version ? info.app : info.shellVersion ? { version: info.shellVersion } : null;
		if (update && info.app && info.app.saved && !info.app.downloading && bridge.openDownloads) {
			// 이미 받아 다운로드 폴더에 두었다. 설치만 하면 된다.
			patchBox.appendChild(el('p', null, '새 앱 ' + update.version + '을(를) 받아 두었습니다.'));
			patchBox.appendChild(button('primary wide', '다운로드 폴더 열기', () => bridge.openDownloads()));
			patchBox.appendChild(button('secondary wide', '다시 받기', () => bridge.downloadUpdate()));
		} else if (bridge.downloadUpdate && (update || (info.app && info.app.downloading))) {
			const busy = !!(info.app && info.app.downloading);
			const label = busy ? '새 앱 받는 중 ' + (info.app.progress || 0) + '%' : '새 앱 받기 (' + update.version + (update.source === 'pc' ? ' · PC' : update.source === 'nas' ? ' · NAS' : '') + ')';
			const get = button('primary wide', label, () => bridge.downloadUpdate());
			get.disabled = busy;
			patchBox.appendChild(get);
			if (!busy) {
				patchBox.appendChild(el('p', 'muted', '받으면 다운로드 폴더가 열립니다. 거기서 Ensemble.apk 를 눌러 설치하세요.'));
			}
		}
	}

	// ---- 새 휴대폰 앱 ----
	// 연결된 PC(또는 NAS)에 새 앱이 있으면 위쪽 알림 막대로 한 번 알린다. 받는 동안은 진행률을 보이고, 다 받으면 앱이 다운로드 폴더를 연다.

	let appBanner = null;
	let appOffered = '';

	function closeAppBanner() {
		if (appBanner) {
			appBanner.remove();
			appBanner = null;
		}
	}

	function offerApp(info) {
		const app = info && info.app;
		if (!app || !bridge.downloadUpdate) {
			return;
		}
		if (app.downloading) {
			if (appBanner) {
				appBanner.querySelector('.app-banner-text').textContent = '새 앱 받는 중 ' + (app.progress || 0) + '%';
				appBanner.classList.add('busy');
			}
			return;
		}
		if (!app.version || app.saved) {
			// 새 앱이 없어졌거나, 다 받았다(앱이 다운로드 폴더를 연다. 다시 열기는 메뉴 › 휴대폰 앱).
			closeAppBanner();
			return;
		}
		if (appBanner) {
			if (appBanner.classList.contains('busy')) {
				// 받다가 멈췄다(이유는 앱이 알린다). 다시 받을 수 있게 되돌린다.
				appBanner.classList.remove('busy');
				appBanner.querySelector('.app-banner-text').textContent = '휴대폰 앱 새 버전 ' + app.version;
			}
			return;
		}
		if (appOffered === app.version) {
			return;
		}
		appOffered = app.version;
		appBanner = el('div', 'patch-banner app-banner');
		appBanner.setAttribute('role', 'status');
		if (patchBanner) {
			appBanner.classList.add('stacked');
		}
		appBanner.appendChild(el('span', 'app-banner-text', '휴대폰 앱 새 버전 ' + app.version));
		const get = button('primary patch-apply app-get', '', () => {
			appBanner.classList.add('busy');
			appBanner.querySelector('.app-banner-text').textContent = '새 앱 받는 중…';
			bridge.downloadUpdate();
		});
		get.appendChild(svgIcon('apply'));
		get.appendChild(el('span', null, '받기'));
		tip(get, (app.source === 'pc' ? '연결된 PC에서' : 'NAS에서') + ' 새 앱을 받고, 다 받으면 다운로드 폴더를 엽니다');
		appBanner.appendChild(get);
		appBanner.appendChild(iconButton('close', '나중에 · 메뉴 › 휴대폰 앱에서 받을 수 있습니다', closeAppBanner, 'patch-later'));
		document.body.appendChild(appBanner);
	}

	// ---- PC 앙상블 업데이트·다시 시작 ----
	// PC 가 받아 둔 새 버전을 휴대폰에서 적용하거나, PC 앙상블을 다시 시작한다(바깥 틀이 바뀐 새 버전은 다시 시작해야 적용된다).

	let pcBox = null;
	let pcBanner = null;
	let pcTimer = 0;
	/** 펼친 패치 노트: 'current' 지금 쓰는 패치, 'ready' 받아 둔 새 패치. */
	let pcNotesOpen = null;
	let pcLastStatus = null;
	/** 메뉴에서 받은 패치 노트 (스냅숏에는 노트가 빠져 온다). 빌드가 같을 때만 쓴다. */
	let pcNotesCache = { current: null, ready: null };

	/** 빌드 번호(빌드 시각)를 읽는 날짜로. 0 이면 개발 실행. */
	function buildLabel(build) {
		return build ? new Date(build).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' 빌드' : '개발 실행';
	}

	function busySessions() {
		return state.snapshot && state.snapshot.sessions ? state.snapshot.sessions.filter(session => session.state === 'busy').length : 0;
	}

	/** 받아 둔 새 버전을 언제 어떻게 적용하는지 (PC 설정 › 앙상블 업데이트와 같은 말). */
	function pcApplyLine(apply) {
		if (!apply || apply.mode === 'restart') {
			return '앱 바깥 틀이 바뀌어 다시 시작해야 적용됩니다 (하던 대화는 그대로 남습니다)';
		}
		if (apply.requested) {
			return '적용하는 중 · PC 화면이 잠깐 새로 고쳐집니다';
		}
		return apply.busy ? '일하는 세션 ' + apply.busy + '개가 끝나면 저절로 적용합니다' : '곧 저절로 적용합니다 (앙상블은 꺼지지 않습니다)';
	}

	function pcStateLine(status) {
		switch (status.state) {
			case 'checking': return 'NAS에서 새 버전을 찾는 중…';
			case 'downloading': return '새 버전을 받는 중…';
			case 'idle': return status.checkedAt ? '최신입니다 · ' + ago(status.checkedAt) + ' 확인' : '아직 새 버전을 확인하지 않았습니다';
			default: return status.message || '';
		}
	}

	/** 그림과 짧은 글이 같이 있는 단추. 무엇을 하는지는 길게 누르면 보인다. */
	function pcButton(className, icon, label, help, onClick) {
		const node = button(className + ' pc-button', '', onClick);
		node.appendChild(svgIcon(icon));
		node.appendChild(el('span', null, label));
		return tip(node, help);
	}

	function togglePcNotes(which) {
		pcNotesOpen = pcNotesOpen === which ? null : which;
		drawPc(pcLastStatus);
		// 노트 없이 온 상태(스냅숏)면 메뉴용 전체 상태를 받아 다시 그린다.
		if (pcNotesOpen && pcLastStatus && pcLastStatus.notesOmitted) {
			refreshPc();
		}
	}

	/** 노트가 실려 온 상태면 기억하고, 노트가 빠진 상태(스냅숏)면 같은 빌드의 기억한 노트를 붙인다. 모르면 notesOmitted 가 남는다. */
	function withPcNotes(status) {
		if (!status.notesOmitted) {
			pcNotesCache = {
				current: { build: status.current.build, notes: status.currentNotes },
				ready: status.ready ? { build: status.ready.build, notes: status.ready.notes } : null,
			};
			return status;
		}
		const knownCurrent = !!(pcNotesCache.current && pcNotesCache.current.build === status.current.build);
		const knownReady = !status.ready || !!(pcNotesCache.ready && pcNotesCache.ready.build === status.ready.build);
		return Object.assign({}, status, {
			currentNotes: knownCurrent ? pcNotesCache.current.notes : undefined,
			ready: status.ready ? Object.assign({}, status.ready, { notes: knownReady ? pcNotesCache.ready.notes : undefined }) : status.ready,
			notesOmitted: !(knownCurrent && knownReady),
		});
	}

	/** 패치 노트 목록: 패치에 든 커밋을 새것부터 (PC 설정 › 앙상블 업데이트의 패치 노트와 같다). */
	function pcNotesList(notes, loading) {
		const box = el('div', 'pc-notes');
		if (loading) {
			box.appendChild(el('p', 'muted', '패치 노트를 받는 중'));
			return box;
		}
		if (notes && notes.uncommitted) {
			box.appendChild(el('p', 'pc-notes-warn', '커밋하지 않은 변경도 함께 들어 있는 빌드입니다' + (notes.dirty && notes.dirty.length ? ': ' + notes.dirty.join(', ') : '. 목록에 없는 변경이 더 있을 수 있습니다.')));
		}
		if (!notes) {
			box.appendChild(el('p', 'muted', '이 패치에는 패치 노트가 없습니다 (노트를 넣기 전에 만든 패치).'));
			return box;
		}
		if (!notes.notes.length) {
			box.appendChild(el('p', 'muted', notes.uncommitted ? '새 커밋은 없고 커밋하지 않은 변경만 바뀐 빌드입니다.' : '지금 쓰는 패치와 같은 커밋으로 만든 빌드입니다.'));
			return box;
		}
		const pad = value => String(value).padStart(2, '0');
		for (const item of notes.notes) {
			const at = new Date(item.at);
			const line = el('div', 'pc-note');
			line.appendChild(el('span', 'pc-note-time', (at.getMonth() + 1) + '/' + at.getDate() + ' ' + pad(at.getHours()) + ':' + pad(at.getMinutes())));
			line.appendChild(el('span', 'pc-note-title', item.title));
			box.appendChild(line);
		}
		return box;
	}

	function drawPc(status) {
		if (!pcBox) {
			return;
		}
		clearTimeout(pcTimer);
		pcBox.textContent = '';
		// 휴대폰 업데이트를 모르는 옛 PC 면 보이지 않는다.
		pcBox.hidden = !status;
		if (!status) {
			return;
		}
		const now = el('p', 'muted pc-now', '지금 ' + status.current.version + ' · ' + buildLabel(status.current.build));
		status = withPcNotes(status);
		pcLastStatus = status;
		if (status.current.patched) {
			const chip = button('pc-chip pc-chip-button', '패치', () => togglePcNotes('current'));
			chip.setAttribute('aria-expanded', pcNotesOpen === 'current' ? 'true' : 'false');
			now.appendChild(tip(chip, '패치 노트 보기 · 이 패치에 든 변경'));
		}
		pcBox.appendChild(now);
		if (pcNotesOpen === 'current') {
			pcBox.appendChild(pcNotesList(status.currentNotes, status.notesOmitted));
		}
		const ready = status.ready;
		const restartMode = !!ready && (!status.apply || status.apply.mode === 'restart');
		if (ready) {
			const card = el('div', 'pc-ready');
			const mark = el('span', 'pc-ready-mark');
			mark.appendChild(svgIcon('apply'));
			card.appendChild(mark);
			const words = el('div', 'pc-ready-words');
			words.appendChild(el('div', 'pc-ready-title', '새 버전 ' + ready.version + ' 준비됨'));
			words.appendChild(el('div', 'muted', buildLabel(ready.build) + ' · ' + pcApplyLine(status.apply)));
			const verb = pcNotesOpen === 'ready' ? '접기' : '보기';
			const more = button('pc-notes-link', !ready.notes ? '패치 노트 ' + verb
				: !ready.notes.notes.length && ready.notes.uncommitted ? '커밋 안 한 변경만 있음 · ' + verb : '바뀐 것 ' + ready.notes.notes.length + '개 ' + verb, () => togglePcNotes('ready'));
			words.appendChild(more);
			card.appendChild(words);
			if (restartMode) {
				card.appendChild(pcButton('primary', 'rotate', '다시 시작', 'PC 앙상블을 다시 시작해 새 버전을 적용합니다', () => restartPc()));
			} else {
				const go = pcButton('primary', 'zap', status.apply.requested ? '적용하는 중' : '지금 적용', 'PC 앙상블을 끄지 않고 지금 새 버전을 넣습니다', () => applyPc());
				go.disabled = !!status.apply.requested;
				card.appendChild(go);
			}
			pcBox.appendChild(card);
			if (pcNotesOpen === 'ready') {
				pcBox.appendChild(pcNotesList(ready.notes, status.notesOmitted));
			}
		} else {
			const line = pcStateLine(status);
			if (line) {
				pcBox.appendChild(el('p', status.state === 'error' ? 'muted pc-error' : 'muted', line));
			}
		}
		const row = el('div', 'notify-row pc-actions');
		const busy = status.state === 'checking' || status.state === 'downloading';
		const check = pcButton('secondary', 'history', busy ? '찾는 중' : '새 버전 확인', 'PC가 NAS에서 새 앙상블을 찾아 받아 둡니다', () => checkPc(check));
		check.disabled = busy;
		row.appendChild(check);
		if (!restartMode) {
			row.appendChild(pcButton('secondary', 'rotate', '다시 시작', 'PC 앙상블을 다시 시작합니다', () => restartPc()));
		}
		pcBox.appendChild(row);
		// 찾는 중·받는 중·적용하는 중이면 바뀔 때까지 자주 다시 본다.
		if (busy || (status.apply && status.apply.requested)) {
			pcTimer = setTimeout(refreshPc, 2000);
		}
	}

	function refreshPc() {
		if (!pcBox || !pcBox.isConnected) {
			return;
		}
		api('/api/pc-update').then(status => {
			if (state.snapshot) {
				state.snapshot.pc = status;
			}
			drawPc(status);
		}, () => {
			// 닿지 않으면 보이던 것을 그대로 둔다.
		});
	}

	async function checkPc(node) {
		node.disabled = true;
		node.querySelector('span').textContent = '찾는 중';
		try {
			const status = await api('/api/pc-update/check');
			drawPc(status);
			if (status.message && status.state !== 'error' && status.state !== 'off') {
				toast(status.message);
			} else if (!status.ready && status.state === 'idle') {
				toast('PC 앙상블이 최신입니다.');
			}
		} catch (error) {
			toast(error.message || '확인하지 못했습니다.');
			refreshPc();
		}
	}

	async function applyPc() {
		const busy = busySessions();
		if (busy && !(await ask('새 버전을 지금 넣을까요?', '일하는 세션 ' + busy + '개가 잠깐 끊겼다가 새 코드로 이어서 합니다. 휴대폰도 잠깐 끊겼다가 다시 연결됩니다.', '지금 적용'))) {
			return;
		}
		try {
			drawPc(await api('/api/pc-update/apply'));
			setPcWork('apply');
		} catch (error) {
			toast(error.message || '적용하지 못했습니다.');
		}
	}

	async function restartPc() {
		const pc = state.snapshot && state.snapshot.pc;
		const busy = busySessions();
		const lines = [];
		if (busy) {
			lines.push('일하는 세션 ' + busy + '개가 잠깐 멈췄다가, 다시 켜진 뒤 이어서 합니다.');
		}
		if (pc && pc.ready) {
			lines.push('받아 둔 새 버전(' + buildLabel(pc.ready.build) + ')이 이때 적용됩니다.');
		}
		lines.push('휴대폰은 잠깐 끊겼다가 저절로 다시 연결됩니다.');
		if (!(await ask('PC 앙상블을 다시 시작할까요?', lines.join(' '), '다시 시작'))) {
			return;
		}
		try {
			await api('/api/pc-restart');
			closePcBanner();
			setPcWork('restart');
			toast('PC 앙상블을 다시 시작합니다. 다시 켜지면 저절로 이어집니다.');
		} catch (error) {
			toast(error.message || '다시 시작하지 못했습니다.');
		}
	}

	function closePcBanner() {
		if (pcBanner) {
			pcBanner.remove();
			pcBanner = null;
		}
	}

	/** 다시 시작해야 적용되는 PC 새 버전을 받아 두었으면 위쪽 알림 막대로 한 번 알린다(끄지 않고 적용되는 것은 저절로 들어간다). */
	function offerPc(pc) {
		const ready = pc && pc.ready;
		if (!ready || (pc.apply && pc.apply.mode !== 'restart')) {
			closePcBanner();
			return;
		}
		let offered = '';
		try {
			offered = localStorage.getItem('ens-pc-offered') || '';
		} catch (error) {
			// 적어 두지 못하면 이번에만 알린다.
		}
		if (pcBanner || offered === String(ready.build) || state.pcWork) {
			return;
		}
		try {
			localStorage.setItem('ens-pc-offered', String(ready.build));
		} catch (error) {
			// 무시
		}
		pcBanner = el('div', 'patch-banner pc-banner');
		pcBanner.setAttribute('role', 'status');
		pcBanner.style.setProperty('--stack', String(document.querySelectorAll('.patch-banner').length));
		pcBanner.appendChild(el('span', null, 'PC 앙상블 새 버전 준비됨'));
		const go = button('primary patch-apply', '', () => restartPc());
		go.appendChild(svgIcon('rotate'));
		go.appendChild(el('span', null, '다시 시작'));
		tip(go, 'PC 앙상블을 다시 시작해 새 버전을 적용합니다');
		pcBanner.appendChild(go);
		pcBanner.appendChild(iconButton('close', '나중에 · 메뉴 › 연결된 PC 에서 다시 시작할 수 있습니다', closePcBanner, 'patch-later'));
		document.body.appendChild(pcBanner);
	}

	/** 새 화면을 받아 두었으면 한 번 알린다. 지금 켜거나, 다음에 앱을 열 때 켠다. */
	function offerPatch(info) {
		if (!info.stagedUi || patchOffered === info.stagedUi || patchBanner) {
			return;
		}
		patchOffered = info.stagedUi;
		patchBanner = el('div', 'patch-banner');
		patchBanner.setAttribute('role', 'status');
		patchBanner.appendChild(el('span', null, '새 화면을 받았습니다.'));
		const close = () => {
			patchBanner.remove();
			patchBanner = null;
		};
		const apply = button('primary patch-apply', '', () => {
			close();
			bridge.applyPatch();
		});
		apply.appendChild(svgIcon('apply'));
		apply.appendChild(el('span', null, '적용'));
		tip(apply, '지금 새 화면으로 바꿉니다');
		patchBanner.appendChild(apply);
		patchBanner.appendChild(iconButton('close', '나중에 · 앱을 다시 열면 적용됩니다', close, 'patch-later'));
		document.body.appendChild(patchBanner);
	}

	if (bridge && bridge.patchInfo) {
		// 앱이 화면 패치를 확인하거나 받으면 부른다.
		window.ensembleOnPatch = text => {
			let info = {};
			try {
				info = typeof text === 'string' ? JSON.parse(text) : text || {};
			} catch (error) {
				// 상태를 읽지 못하면 메뉴만 다시 그린다.
			}
			if (patchBox && patchBox.isConnected) {
				drawPatch();
			}
			offerPatch(info);
			offerApp(info);
		};
		// 앱은 새 앱 알림 막대를 아는 화면인지 이것으로 본다(모르는 옛 화면이면 앱이 창으로 묻는다).
		window.ensembleOnApp = text => window.ensembleOnPatch(text);
		// 연결할 때 PC 가 알려 준 새 앱은 화면이 뜬 뒤 알린다.
		setTimeout(() => offerApp(patchState()), 1200);
	}

	// ---- 길 찾기 ----

	// 화면마다 마지막으로 읽던 곳을 기억한다. 보고가 위에 추가돼도 같은 카드가 보이도록 한다.
	const positions = new Map();
	const sidePositions = new Map();
	const expandedReports = new Set();

	function readPosition(page) {
		const top = page.scrollTop;
		const position = { top, pageLeft: page.scrollLeft, left: page.querySelector('.tflow-wrap')?.scrollLeft || 0, panes: Array.from(page.querySelectorAll('.pane'), pane => pane.scrollTop) };
		if (top) {
			const edge = page.getBoundingClientRect().top;
			const card = Array.from(page.children).find(item => item.dataset.reportId && item.getBoundingClientRect().bottom > edge);
			if (card) {
				position.id = card.dataset.reportId;
				position.offset = card.getBoundingClientRect().top - edge;
			}
		}
		return position;
	}

	function restorePosition(page, position = positions.get(state.lastHash)) {
		if (!position || !page.isConnected) return;
		const card = position.id && Array.from(page.children).find(item => item.dataset.reportId === position.id);
		page.scrollTop = card
			? page.scrollTop + card.getBoundingClientRect().top - page.getBoundingClientRect().top - position.offset
			: position.top;
		page.scrollLeft = position.pageLeft;
		const wrap = page.querySelector('.tflow-wrap');
		if (wrap) wrap.scrollLeft = position.left;
		page.querySelectorAll('.pane').forEach((pane, index) => { pane.scrollTop = position.panes?.[index] || 0; });
	}

	/*
	 * 지나온 화면. 뒤로 단추는 늘 바로 앞 화면으로 간다 (일감 상세 → 대화 → 뒤로 = 그 일감 상세).
	 * 지나온 화면에 다시 오면 거기까지 되감으므로 두 화면이 서로를 가리켜 맴돌지 않는다.
	 * 화면을 새로 읽어도 남도록 sessionStorage 에 둔다.
	 */
	const TRAIL_KEY = 'ens-trail';
	const TRAIL_ROOTS = ['#/', '#/sessions', '#/tasks', '#/reports'];
	let trail = [];
	let trailAt = null;
	/** 지운 세션의 화면. 되살린 길에서도 뺀다. */
	const goneScreens = new Set();
	try {
		const saved = JSON.parse(sessionStorage.getItem(TRAIL_KEY) || 'null');
		if (saved && Array.isArray(saved.trail) && typeof saved.at === 'string') {
			trail = saved.trail.filter(item => typeof item === 'string' && item.startsWith('#/'));
			trailAt = saved.at;
		}
	} catch { /* 처음부터 쌓는다 */ }

	/** onward: 지나온 화면이라도 되감지 않고 앞으로 나아간 것으로 본다. 일감에서 찾은 글을 보러 갈 때, 뒤로 가면 그 검색으로 돌아오게 한다. */
	function followTrail(hash, onward) {
		if (hash !== trailAt) {
			const seen = trail.indexOf(hash);
			const kept = history.state && history.state.ensembleTrail;
			if (Array.isArray(kept)) {
				// 휴대폰의 뒤로 가기로 돌아온 화면: 탭을 눌러 비웠더라도 그 화면에 처음 왔을 때의 길을 되살린다.
				trail = kept.filter(item => !goneScreens.has(item));
			} else if (TRAIL_ROOTS.includes(hash)) {
				trail = [];
			} else if (seen >= 0 && !onward) {
				trail = trail.slice(0, seen);
			} else if (trailAt && trailAt !== '#/new') {
				// 새 세션 화면은 만들고 나면 돌아갈 곳이 아니라 건너뛴다.
				trail = trail.concat(trailAt).slice(-50);
			}
			// 브라우저 기록의 바로 앞이 어느 화면인지 적어 두면 뒤로 단추와 휴대폰의 뒤로 가기가 같은 기록을 쓴다.
			if (!history.state) {
				history.replaceState({ ensembleFrom: trailAt, ensembleTrail: trail }, '');
			}
			trailAt = hash;
		}
		try { sessionStorage.setItem(TRAIL_KEY, JSON.stringify({ trail, at: trailAt })); } catch { /* 이번 실행에만 기억 */ }
	}

	/** 새 세션 화면 자리를 만든 대화로 바꾸기(location.replace) 직전에 부른다. 대화의 바로 앞은 새 세션을 열기 전 화면이다. */
	function leaveNew() {
		if (trailAt === '#/new') {
			trailAt = trail[trail.length - 1] || null;
			trail = trail.slice(0, -1);
		}
	}

	function backTarget(fallback) {
		return trail[trail.length - 1] || fallback;
	}

	function goBack(fallback) {
		const target = backTarget(fallback);
		if (history.state && history.state.ensembleFrom === target) {
			history.back();
		} else {
			location.hash = target;
		}
	}

	function route() {
		const old = root.querySelector(':scope > main:not(.placeholder), :scope > .form');
		const hash = location.hash || '#/';
		if (old && !old.querySelector(':scope > .boot')) {
			positions.delete(state.lastHash);
			const talk = old.classList.contains('chat') ? state.talk : null;
			if (!talk || talkApart() || old.scrollHeight - old.clientHeight - old.scrollTop > 8) {
				// 대화는 보이던 범위도 적어 두었다가, 다시 열 때 그만큼 받는다.
				positions.set(state.lastHash, { ...readPosition(old), talk: talk && { start: talk.start, end: talkApart() ? talk.end : undefined } });
			}
			if (positions.size > 200) positions.delete(positions.keys().next().value);
		}
		const session = /^#\/s\/([A-Za-z0-9_-]{1,80})$/.exec(hash);
		const report = /^#\/r\/([\w-]{1,80})$/.exec(hash);
		const task = /^#\/t\/([A-Za-z0-9_%-]{1,80})$/.exec(hash);
		followTrail(hash, !!state.found);
		state.lastHash = hash;
		const previous = state.sessionId;
		state.sessionId = session ? session[1] : null;
		chatBox = null;
		chatStatus = null;
		chatAwake = null;
		chatReviewer = null;
		composer = null;
		manage = null;
		reportsView = null;
		reportPage = null;
		tasksView = null;
		closeTaskPage();
		if (taskFind && hash !== taskFind.home && hash !== taskFind.chat) {
			taskFind = null;
		}
		if (state.sessionId !== previous) {
			state.entries = null;
			state.talk = null;
			talkMove = null;
			state.chatFind = session && state.found ? { ...state.found, hits: [], total: 0 } : null;
			state.found = null;
			if (state.seek && state.seek.sessionId !== state.sessionId) {
				state.seek = null;
			}
			state.rev = 0;
			releaseAttachments(state.attachments);
			state.attachments = [];
			restartWait();
		}
		if (state.unpaired) {
			return;
		}
		drawRail();
		drawSide();
		if (state.usageOpen) { state.usageOpen.clear(); }
		resources.open = false;
		drawTopUsage();
		if (session) {
			renderChat();
			loadHistory().catch(error => {
				if (error instanceof NetworkError) {
					state.rev = -1; // 바뀐 것이 없는 대화도 다시 이어지면 받는다
				} else if (chatBox) {
					chatBox.textContent = '';
					chatBox.appendChild(el('p', 'boot', error.message || '대화를 불러오지 못했습니다.'));
				}
			});
		} else if (report) {
			renderReportPage(report[1]);
			if (sideMode() === 'reports' && !state.reports) {
				refreshReports();
			}
		} else if (task) {
			let issueKey = task[1];
			try {
				issueKey = decodeURIComponent(issueKey);
			} catch (error) {
				// 잘못된 주소면 그대로 쓴다. PC 가 찾지 못했다고 답한다.
			}
			renderTask(issueKey);
		} else if (hash === '#/tasks') {
			renderTasks();
		} else if (hash === '#/new') {
			renderNew();
		} else if (hash === '#/menu') {
			renderMenu();
		} else if (hash === '#/files') {
			renderFiles();
		} else if (hash === '#/sessions') {
			state.home = hash;
			renderList();
		} else if (hash === '#/reports') {
			renderReports();
		} else {
			state.home = '#/';
			renderManage();
			if (state.snapshot) {
				// 다른 화면에 있던 사이에 바뀐 질문·상태를 바로 맞춘다. 그리는 것은 들고 있던 자료로 먼저 한다.
				loadSnapshot().catch(() => undefined);
			}
		}
		const page = root.querySelector(':scope > main:not(.placeholder), :scope > .form');
		// 대화와 일감·보고 상세는 비동기 본문을 그린 다음 복원한다.
		if (page && !session && !task && !report) restorePosition(page);
	}

	function renderForSnapshot() {
		drawTopUsage();
		document.querySelectorAll('.report-feedback').forEach(node => node.relabel());
		const hash = location.hash || '#/';
		if (state.sessionId) {
			updateChatHeader();
			chatBox?.querySelectorAll('[data-question]').forEach(drawWaitNote);
		} else if (hash === '#/' || hash === '#') {
			updateManage();
		} else if (hash === '#/reports') {
			refreshReports();
		} else if (hash === '#/tasks') {
			refreshTasks();
		} else if (taskPage) {
			refreshTask();
		} else if (hash === '#/sessions' && !isWide()) {
			const title = root.querySelector('.bar-title');
			if (title && state.snapshot?.computer) title.textContent = state.snapshot.computer;
			const list = root.querySelector('.list');
			if (list) {
				const top = list.scrollTop;
				fillSessions(list);
				list.scrollTop = top;
			} else renderList();
		}
		// 넓은 화면: 그림 막대의 질문 수와 왼쪽 목록도 고친다. 보고 목록은 보고가 바뀌면 refreshReports 가 고친다.
		drawRail();
		if (sideMode() === 'sessions') {
			drawSide();
		} else if (sideMode() === 'reports' && hash !== '#/reports') {
			refreshReports();
		}
	}

	window.addEventListener('hashchange', route);
	// 펴거나 접으면(넓은 화면 ↔ 휴대폰) 지금 화면을 그 크기에 맞게 다시 그린다.
	const relayout = () => {
		if (state.unpaired) {
			return;
		}
		// 받아 둔 일감 흐름은 그대로 써서, 펴고 접을 때 "불러오는 중" 없이 바로 그린다 (새 흐름은 뒤이어 받아 고친다).
		const kept = taskPage && taskPage.data ? { issueKey: taskPage.issueKey, data: taskPage.data } : null;
		route();
		if (kept && taskPage && taskPage.issueKey === kept.issueKey && !taskPage.data) {
			taskPage.data = kept.data;
			drawTask(taskPage);
		}
	};
	if (wideQuery.addEventListener) {
		wideQuery.addEventListener('change', relayout);
	} else if (wideQuery.addListener) {
		wideQuery.addListener(relayout);
	}
	// 목록의 "3분 전" 같은 시각 표시를 가끔 새로 그린다.
	setInterval(() => {
		const hash = location.hash || '#/';
		if (document.hidden) {
			return;
		}
		if (!state.sessionId && (hash === '#/' || hash === '#/sessions')) {
			renderForSnapshot();
		} else if (tasksView && hash === '#/tasks') {
			tasksView();
		}
	}, 60000);
	// 작업 중 경과 시간은 1초마다 고친다.
	setInterval(() => {
		if (document.hidden) {
			return;
		}
		document.querySelectorAll('[data-since]').forEach(drawSince);
	}, 1000);
	document.addEventListener('visibilitychange', () => {
		// 화면을 다시 켜면 기다리던 요청이 죽어 있을 수 있다. 바로 새로 묻는다.
		if (!document.hidden) {
			restartWait();
		}
	});
	// 관리 화면 자료는 받아 둔 파일을 여는 동안 함께 받는다. 차례로 하면 그만큼 늦게 뜬다.
	bootSnapshot = api('/api/overview');
	bootSnapshot.catch(() => undefined);
	// 받아 둔 파일을 먼저 준비해 첫 화면부터 기다림 없이 보이게 한다. 저장소가 늦으면 기다리지 않는다.
	Promise.race([loadSaved(), sleep(1500)]).then(() => {
		route();
		loop();
		// 화면이 떴다고 앱에 알린다. 새로 켠 화면 패치가 20초 안에 이 소식을 보내지 못하면 앱이 이전 화면으로 되돌린다.
		if (bridge && bridge.patchReady) {
			bridge.patchReady();
		}
		// 화면이 뜨기 전에 새 화면을 받아 두었으면 지금 알린다.
		if (bridge && bridge.patchInfo) {
			offerPatch(patchState());
		}
	});
})();
