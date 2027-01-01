<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { SERVER_OUT, noAnswer, refusedIt, unsure } from '$lib/web/words';
	import { send as sendRequest } from '$lib/net/send';
	import { END_PAGE_CONTROLS, endSheetOpen, holdWheelForEndSheet } from '$lib/reader/library-row';
	import { kindFacts } from '$lib/library/kinds';
	import { leave } from '$lib/motion';
	import { lockPage } from '$lib/scroll-lock';
	import { readLocal, writeLocal } from '$lib/settings/local';
	import type { Json } from '$lib/settings/catalog';
	import { backLink } from '$lib/back';
	import { browser } from '$app/environment';
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import {
		KEPT_PLACE,
		KeptPlace,
		SmoothScroll,
		isNotch,
		keepPlaceBy,
		NUDGE,
		GLIDE_NUDGE,
		GLIDE_SCREEN,
		screenStep,
		wheelPixels
	} from '$lib/reader/smooth-scroll';
	import { guessStep } from '$lib/reader/strip-guess';
	import type { PageData } from './$types';
	import { unitLabel } from '$lib/library/labels';
	import type { Kind } from '$lib/library/types';
	import { MediaQuery } from 'svelte/reactivity';
	import { TV } from '$lib/device.svelte';
	import {
		clampZoom,
		showsDouble,
		DOUBLE_TAP_MS,
		DoubleTap,
		doubleTapZoom,
		fractionOn,
		keepUnder,
		keptZoom,
		pinchZoom,
		resetZoom,
		stepZoom,
		zoomKey
	} from '$lib/reader/zoom';
	import { afterNavigate, beforeNavigate, goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import { offline } from '$lib/offline.svelte';
	import { fileOpensOffline } from '$lib/library/downloads';
	import { keepAhead } from '$lib/cache/device';
	import { flushPending, sendProgress } from '$lib/cache/pending';
	import {
		dismissRefused,
		isQuoteKey,
		onQueueChange,
		queueHighlight,
		refusedDetail,
		refusedHighlights,
		takeBackHighlight,
		waitingHighlights,
		type QueuedHighlight
	} from '$lib/cache/pending-highlights';
	import { SvelteMap } from 'svelte/reactivity';
	import ReaderPageMenu from './ReaderPageMenu.svelte';
	import HighlightSheet from './HighlightSheet.svelte';
	import {
		type CellState,
		cellState,
		keepKey,
		keptOn,
		pageTicks,
		pagesOf,
		ruleSide,
		spreadChoices,
		type KeptPage,
		type SpreadChoice
	} from '$lib/library/highlights';
	import {
		bandFor,
		choiceOfBody,
		coverSaveKey,
		menuRows,
		type CoverBody,
		type CoverWas,
		type SeriesCover,
		type MenuKind,
		type MenuRow
	} from '$lib/library/cover-menu';
	import { isChosen, type CoverChoice } from '$lib/library/cover-pick';
	import {
		saveAction,
		saveHeld,
		saveKeys,
		saveRequest,
		saves,
		rememberWords,
		type FailedSave
	} from '$lib/saves.svelte';
	import { seriesSaves } from '$lib/serial-saves';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { kindName, unitWord } from '$lib/i18n/kinds';
	import {
		ProgressClock,
		metaLine,
		pageLabel,
		settingsLabel,
		spreadOf,
		spreads,
		swipeAction,
		dragStarts,
		EDGE_GIVE,
		TURN_EASE,
		TURN_MS,
		mouseAction,
		HOVER_EDGE,
		hoverAction,
		EDGE,
		tapAction,
		type Fit,
		type Mode,
		type Page,
		wideTreatment,
		isWide,
		firstHalf,
		type Wide,
		pagesAhead,
		nearEnd,
		pagesWait,
		boxesHeld,
		splitAbove,
		stripEager,
		stripWindow,
		shapeOf,
		CURSOR_IDLE_MS,
		type StripChapter
	} from '$lib/reader/reader';
	import { skipOffscreen } from '$lib/reader/offscreen';
	import { stripSlotAtMiddle } from '$lib/reader/strip-slot';
	import { PLACE_PARAM, keptPlace, placeBy, placeIn, storedPlace } from '$lib/reader/strip-place';
	import { leavingReader } from '$lib/reader/leaving';
	import { keepHistoryUrl } from '$lib/reader/history';
	import { OnePointer } from '$lib/reader/pointer';
	import PageImage from './PageImage.svelte';
	import { isOnlineVersion, onlineHeld } from '$lib/reader/online-pages';
	import Chrome from './Chrome.svelte';
	import { drawUnderCamera } from '$lib/app/surface';
	import ReadingSheet from './ReadingSheet.svelte';
	import EndPage from './EndPage.svelte';
	import Strip from './Strip.svelte';
	import FlingMeter from './FlingMeter.svelte';
	import type { Inset } from '$lib/reader/crop';
	import {
		hitBlock,
		outlined,
		rings,
		shownBlocks,
		type BlocksShown,
		type Ring,
		type TextBlock
	} from '$lib/ocr/blocks';
	import { placement, type Placement } from '$lib/languages/panel';
	import { flushLookups } from '$lib/languages/lookups';
	import LookupPanel from '$lib/components/lookup/LookupPanel.svelte';
	import { packs } from '$lib/languages';
	import { readerPackId, type ReaderOcrData } from '$lib/ocr/place';
	import { between } from '$lib/library/editions';
	import { registerBack, takesEnter } from '$lib/focus';

	/**
	 * The image reader (Index Reader; doc/READER.md). The page is the
	 * interface: nothing is on screen but the art until a tap in the middle
	 * asks for the controls.
	 */
	const thisEdition = editionHere();
	let {
		data
	}: {
		data: Exclude<Extract<PageData, { text: false }>, { video: true } | { online: true }>;
	} = $props();

	// ---- settings -------------------------------------------------------------------
	// Mode is the session's, starting from the series; fit, spreads and dim are
	// the device's, kept in this browser only (they're about the screen).
	// Through settings/local.ts, which stamps each change for the workstation's
	// copy of this device's settings (doc/SETTINGS.md, "Devices").
	const KEY = 'tsundoku.reader.';
	const stored = <T,>(name: string, fallback: T): T => readLocal(KEY + name, fallback);
	const store = (name: string, value: Json) => writeLocal(KEY + name, value);

	/**
	 * A mode posted for the series, when it is one this reader reads: what
	 * waits under `direction:` is checked before it is drawn, since the
	 * column holds a novel's layout too.
	 */
	const asMode = (v: string | undefined): Mode | undefined =>
		v === 'rtl' || v === 'ltr' || v === 'vertical' ? v : undefined;
	// The series' mode is where a session starts, not a binding to it: a
	// REMEMBER still waiting on the device when the reader starts is where it
	// starts too, read once here (doc/OFFLINE.md, "Limits": a whole page load
	// starts before the outbox is read).
	// svelte-ignore state_referenced_locally
	let mode = $state<Mode>(
		asMode(saves.waitingValue(saveKeys.direction(data.series.id))?.direction) ?? data.series.mode
	);
	let fit = $state<Fit>('screen');
	let spreadsOn = $state(false);
	let dim = $state(0);
	/** Vertical: each side's margin, percent of the width (doc/READER.md, "Vertical"). */
	let sides = $state(0);
	/**
	 * Vertical: stop at the chapter's end, the next one a button away, rather
	 * than run on into it. Read at once, before the
	 * strip is first filled, which the effect below does on mount.
	 */
	const stopAtEnd = browser && readLocal<string>(`${KEY}chapters`, 'run') === 'stop';
	/** Vertical: a ↑ back to the chapter's first page, off unless asked for. */
	const toTopOn = browser && readLocal<boolean>(`${KEY}top`, false) === true;
	/** Temporary: the flick-measuring overlay, with ?fling on the address (FlingMeter.svelte). */
	const flingMeter = browser && appPage.url.searchParams.has('fling');
	/** A wide page outside spreads: whole, in halves, or turned (doc/READER.md, "Wide pages"). */
	let wide = $state<Wide>('fit');
	/** Paged: crop each page's plain border (doc/READER.md, "Crop borders"). */
	let crop = $state(false);
	/** Japanese: when the text blocks are outlined (doc/JAPANESE.md, "The tap rule"). */
	let blocksShown = $state<BlocksShown>('controls');
	let shift = $state(false);
	const tvScreen = new MediaQuery(TV, false);
	onMount(() => {
		fit = stored<Fit>('fit', 'screen');
		// A TV is a 16:9 surface seen from the couch: a spread by default
		// (the device's stored choice still wins).
		spreadsOn = stored('spreads', tvScreen.current);
		dim = stored('dim', 0);
		sides = stored('sides', 0);
		wide = stored('wide', 'fit');
		crop = stored('crop', false);
		blocksShown = stored<BlocksShown>('blocks', 'controls');
		// The cursor's idle hide is off unless asked for: a reader needs a
		// mouse, and a reader who has not asked keeps the one it always had.
		cursorOn = stored<boolean>('cursor', false);
	});

	// The phone app draws the pages under the camera while the reader is open,
	// and pads again when it closes (the top bar keeps out of the band itself,
	// Chrome.svelte).
	onMount(() => drawUnderCamera());

	const landscape = new MediaQuery('(orientation: landscape)', false);

	// ---- zoom (doc/READER.md, "Zoom") -----------------------------------
	// The session's zoom starts from the kept one: per mode (manga paged, manhwa the
	// strip) and per screen class on this device, so a phone never overwrites the PC.
	const narrow = new MediaQuery('(max-width: 599px)', false);
	const zoomClass = $derived(narrow.current ? 'phone' : 'wide');
	const zoomAt = $derived(zoomKey(mode === 'vertical' ? 'vertical' : 'paged', zoomClass));
	const doubleAt = $derived(zoomKey('double', zoomClass));
	// A double page reads its own zoom (zoom.ts, `showsDouble`): the screen's
	// one page, wide, shown whole. Its shape is the manifest's, or what the
	// image arrived at for a source that never says; the treatment (whole,
	// halves, turned) goes by the manifest, as everywhere.
	function isDouble(g: number[]) {
		const i = g[0];
		const p = pages[i];
		return showsDouble({
			vertical: mode === 'vertical',
			pages: g.length,
			wide: !!p && isWide(shaped(data.entry.id, i, p)),
			whole: treatment(i) === 'fit'
		});
	}
	let single = $state({ zoom: 1, kept: 1 });
	let double = $state({ zoom: 1, kept: 1 });
	$effect(() => {
		const k = keptZoom(stored<unknown>(zoomAt, null)) ?? 1;
		single = { zoom: k, kept: k };
	});
	$effect(() => {
		const k = keptZoom(stored<unknown>(doubleAt, null)) ?? 1;
		double = { zoom: k, kept: k };
	});
	// Closures: `group` is declared further down, with the screens.
	/** The screen shows a double page, which reads its own zoom. */
	const onDouble = $derived.by(() => isDouble(group));
	const zoom = $derived.by(() => (onDouble ? double.zoom : single.zoom));
	const kept = $derived.by(() => (onDouble ? double.kept : single.kept));
	/** Sets the zoom of what is on screen: a double page's never touches the single pages'. */
	/** A screen's own zoom, so a turn slides the next page in at the size it will settle at. */
	const zoomOf = (g: number[]) => (isDouble(g) ? double.zoom : single.zoom);
	const setZoom = (z: number) => {
		if (onDouble) double.zoom = clampZoom(z);
		else single.zoom = clampZoom(z);
	};
	/** KEEP: this zoom is where every series of this mode (or every double page) starts, on this screen. */
	function keepZoom() {
		const slot = onDouble ? double : single;
		slot.kept = slot.zoom;
		store(onDouble ? doubleAt : zoomAt, slot.zoom);
	}
	/** The strip, for keeping a zoom's point in place on it. */
	let stripView = $state<{ anchorAt: (x: number, y: number) => void } | null>(null);
	/**
	 * Zoom keeping the point at (x, y) where it is: a double tap's
	 * point, a pinch's middle, the pointer under Ctrl + wheel. Before, every
	 * zoom grew the page from its top left, so what was under the fingers slid
	 * away. Paged: the page's box is measured either side of the zoom and the
	 * screen scrolled to put the point back. The strip does it itself, in the
	 * place-keeping it already does when its width changes (Strip's anchorAt).
	 */
	function pagedAt(x: number, y: number) {
		const screen = document.querySelector<HTMLElement>('.stage .screen:not([aria-hidden])');
		const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('.page');
		const page = hit && screen?.contains(hit) ? hit : screen?.querySelector<HTMLElement>('.page');
		return screen && page
			? { screen, page, ...fractionOn(page.getBoundingClientRect(), x, y) }
			: null;
	}
	/**
	 * `held` is a pinch's point on the page, taken where it began: measuring
	 * afresh at every step drifts, since a page still narrower than the screen
	 * is centred and can't scroll to keep anything.
	 */
	function zoomAround(next: number, x: number, y: number, held?: { fx: number; fy: number }) {
		const z = clampZoom(next);
		if (z === zoom) return;
		if (mode === 'vertical') {
			stripView?.anchorAt(x, y);
			return setZoom(z);
		}
		const at = pagedAt(x, y);
		if (!at) return setZoom(z);
		const { screen, page } = at;
		const { fx, fy } = held ?? at;
		setZoom(z);
		flushSync();
		const { dx, dy } = keepUnder(fx, fy, page.getBoundingClientRect(), x, y);
		screen.scrollBy(dx, dy);
	}

	// ---- a tap in the middle: the controls, or with a second, zoom -------
	// A single tap in the middle waits DOUBLE_TAP_MS for a second before it shows
	// or hides the controls, which then fade in (base.css, .appear). A double tap
	// zooms around its point: under 100% to 100%, at 100% to 200%, over to 100%.
	const doubleTap = new DoubleTap();
	let pendingTap: ReturnType<typeof setTimeout> | null = null;
	function middleTap(x: number, y: number) {
		if (pendingTap) clearTimeout(pendingTap);
		pendingTap = null;
		if (doubleTap.tap(x, y, performance.now()) === 'double')
			return zoomAround(doubleTapZoom(zoom), x, y);
		pendingTap = setTimeout(() => {
			pendingTap = null;
			chrome = !chrome;
		}, DOUBLE_TAP_MS);
	}
	/**
	 * Another tap came (an edge, a key) while a middle tap waited: that one
	 * happens first, then this. Otherwise a tap in the middle then one at the
	 * edge would turn the page under controls about to appear.
	 */
	function settleTap() {
		doubleTap.reset();
		if (!pendingTap) return;
		clearTimeout(pendingTap);
		pendingTap = null;
		chrome = !chrome;
	}
	onMount(() => () => {
		if (pendingTap) clearTimeout(pendingTap);
	});

	/**
	 * The strip's own smooth scrolling on a PC (doc/READER.md, "Scrolling on a
	 * PC"): a mouse wheel's notch and ↑ / ↓ ease the window instead of
	 * jumping it. Not with reduced motion asked for: the wheel stays native and
	 * a key moves at once.
	 */
	const smooth = new SmoothScroll({
		now: () => performance.now(),
		frame: (cb) => requestAnimationFrame(cb),
		cancel: (id) => cancelAnimationFrame(id),
		get y() {
			return scrollY;
		},
		set y(v: number) {
			scrollTo(scrollX, v);
		},
		max: () => document.documentElement.scrollHeight - innerHeight
	});
	const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
	/**
	 * The scroll key whose repeats are the held scroll, if one is down.
	 * Not reactive: no markup depends on it.
	 */
	let heldKey: string | null = null;
	/**
	 * The step a held key scrolls at, fixed at the press. A repeat
	 * re-reads its own modifiers, so releasing Ctrl mid-hold would jump a nudge
	 * to a screen's speed, and Shift mid-Space would turn it round; the key's
	 * own press is what the reader meant.
	 */
	let heldMove: { by: number; ms: number } | null = null;

	/**
	 * A scroll key's move. A first press glides one step. While it is
	 * held, its repeats must not add steps to the aim — that ran the target far
	 * ahead of the strip, which then kept travelling after the key came up — so
	 * the strip scrolls at a steady speed instead. The release eases to a stop.
	 * Reduced motion keeps its own path: every key moves at once.
	 */
	function moveKey(e: KeyboardEvent, d: number, ms: number) {
		if (reducedMotion()) {
			endHold();
			scrollBy(0, d);
			return;
		}
		if (e.repeat) {
			if (heldKey === e.key && heldMove) smooth.hold(heldMove.by, heldMove.ms);
			return;
		}
		// A fresh press is its own glide: `glide` drops a hold's steady speed,
		// and starts from where the strip is going so a second press
		// adds its step to the first's, as a double ↓ always has.
		heldKey = e.key;
		heldMove = { by: d, ms };
		smooth.glide(d, ms);
	}

	/**
	 * A held key ends. Every path that can take its keyup away calls this. The
	 * key's own release and the window losing focus ease it out; the lookup panel
	 * or the page menu (each locking the page), the READING sheet, a mode change,
	 * a jump to another chapter and the page being hidden pass `instant`, for a
	 * strip covered, locked or no longer the one on screen. Hidden, the browser
	 * has stopped drawing, so an ease would wait for the return and then land on
	 * its target in one frame, a jump of up to a screen's 185 px. A second key
	 * pressed does not come here: its own glide takes over from the hold. A
	 * crossing does not end it at all (doc/READER.md).
	 */
	function endHold(instant = false) {
		heldKey = null;
		heldMove = null;
		if (instant) smooth.stop();
		else smooth.letGo();
	}

	/** A move that is not a key's (TO THE TOP): a glide, at once if motion is reduced. */
	function move(d: number, ms: number) {
		if (reducedMotion()) scrollBy(0, d);
		else smooth.glide(d, ms);
	}

	/**
	 * The strip's lane, when a zoom has made the strip wider than the screen and
	 * it scrolls sideways inside it (Strip.svelte, `.lane.wider`); null otherwise.
	 */
	/** The paged screen in view (the turn's neighbours sit aside, hidden). */
	function shownScreen() {
		return document.querySelector<HTMLElement>('.screen:not([aria-hidden="true"])');
	}
	function wideLane() {
		const lane = document.querySelector<HTMLElement>('.lane.wider');
		return lane && lane.scrollWidth > lane.clientWidth + 1 ? lane : null;
	}

	// Ctrl + wheel and a two-finger pinch zoom the pages, never the browser's page.
	onMount(() => {
		const wheel = (e: WheelEvent) => {
			if (sheet || lookup || menu || holdWheelForEndSheet(e)) return;
			if (e.ctrlKey) {
				e.preventDefault();
				zoomAround(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX, e.clientY);
				return;
			}
			// A mouse wheel's notch, in the strip, eased; a trackpad's stream and
			// Shift + wheel (sideways, when zoomed past the screen) stay native.
			if (mode !== 'vertical' || e.shiftKey || reducedMotion() || !isNotch(e, devicePixelRatio))
				return;
			e.preventDefault();
			smooth.by(wheelPixels(e, innerHeight));
		};
		let pinch: { zoom: number; dist: number; held?: { fx: number; fy: number } } | null = null;
		const spread = (t: TouchList) =>
			Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
		const middle = (t: TouchList) => [
			(t[0].clientX + t[1].clientX) / 2,
			(t[0].clientY + t[1].clientY) / 2
		];
		const touchstart = (e: TouchEvent) => {
			if (e.touches.length !== 2) return void (pinch = null);
			const [mx, my] = middle(e.touches);
			const at = mode === 'vertical' ? null : pagedAt(mx, my);
			pinch = { zoom, dist: spread(e.touches), held: at ? { fx: at.fx, fy: at.fy } : undefined };
		};
		const touchmove = (e: TouchEvent) => {
			if (!pinch || e.touches.length !== 2) return;
			e.preventDefault();
			// Around the fingers, not the page's top left: where they began on the page stays between them.
			const [mx, my] = middle(e.touches);
			zoomAround(pinchZoom(pinch.zoom, pinch.dist, spread(e.touches)), mx, my, pinch.held);
		};
		const touchend = (e: TouchEvent) => {
			if (e.touches.length < 2) pinch = null;
		};
		const kept = (e: Event) => {
			if (e instanceof KeptPlace) smooth.shift(e.moved);
		};
		addEventListener(KEPT_PLACE, kept);
		addEventListener('wheel', wheel, { passive: false });
		addEventListener('touchstart', touchstart, { passive: true });
		addEventListener('touchmove', touchmove, { passive: false });
		addEventListener('touchend', touchend, { passive: true });
		return () => {
			smooth.stop();
			removeEventListener(KEPT_PLACE, kept);
			removeEventListener('wheel', wheel);
			removeEventListener('touchstart', touchstart);
			removeEventListener('touchmove', touchmove);
			removeEventListener('touchend', touchend);
		};
	});
	/** A zoomed screen starts each page at the top, and in R→L at its right. */
	function startAtTop(node: HTMLElement) {
		node.scrollTop = 0;
		node.scrollLeft = mode === 'rtl' ? node.scrollWidth : 0;
	}
	const useSpreads = $derived(mode !== 'vertical' && spreadsOn && landscape.current);

	// ---- the series' own fields, optimistic ------------------------------------------
	// A book in a series of books keeps its own rating and FAV (doc/BOOKS.md),
	// under the book sheet's keys; a series' are the series screen's and the
	// tile's, so a value set here and one set there offline are one waiting
	// item, the later winning (doc/OFFLINE.md, "Saves on it").
	const ratingKey = $derived(
		data.series.books
			? saveKeys.bookRating(data.series.id, data.entry.id)
			: saveKeys.rating(data.series.id)
	);
	const favKey = $derived(
		data.series.books
			? saveKeys.bookFav(data.series.id, data.entry.id)
			: saveKeys.fav(data.series.id)
	);
	/**
	 * The value last tapped, by the key it was saved under: it stands while
	 * its save is out, unsaved or waiting, and after it was stored (this page
	 * is not read again for it). A key of another book is not this one's.
	 */
	let ratingNow = $state<{ key: string; value: number } | null>(null);
	let favNow = $state<{ key: string; on: boolean } | null>(null);
	const ratingWaiting = $derived(saves.waitingValue(ratingKey));
	const favWaiting = $derived(saves.waitingValue(favKey));
	const rating = $derived(
		ratingNow?.key === ratingKey
			? ratingNow.value
			: ratingWaiting
				? Number(ratingWaiting.rating)
				: data.series.books
					? data.entry.rating
					: data.series.rating
	);
	const favourite = $derived(
		favNow?.key === favKey
			? favNow.on
			: favWaiting
				? favWaiting.on === '1'
				: data.series.books
					? data.entry.favourite
					: data.series.favourite
	);
	const ratingUnsaved = $derived(saves.unsaved(ratingKey));
	const ratingWaits = $derived(ratingUnsaved && saves.waits(ratingKey));
	const favUnsaved = $derived(saves.unsaved(favKey));
	/** Who may leave a save waiting on this device: never a hidden series, reveal or incognito. */
	const saveFacts = () => ({
		hidden: data.series.hidden,
		reveal: data.reveal,
		incognito: data.incognito
	});
	const seriesAction = (name: string) =>
		`${resolve('/series/[id]', { id: String(data.series.id) })}?/${name}`;
	/** The value tapped is no longer the word: its save went, or was put back. */
	const holds = (key: string) => seriesSaves.pending(key) || saves.unsaved(key);
	const dropRating = (key: string) => {
		if (ratingNow?.key === key && !seriesSaves.pending(key)) ratingNow = null;
	};
	const dropFav = (key: string) => {
		if (favNow?.key === key && !seriesSaves.pending(key)) favNow = null;
	};

	function rate(n: number) {
		// Taken now: a save that waits its turn still posts what was tapped, where.
		const key = ratingKey;
		const book = data.series.books ? String(data.entry.id) : null;
		const url = seriesAction(book ? 'bookRate' : 'rate');
		const fields: Record<string, string> = book
			? { entry: book, rating: String(n) }
			: { rating: String(n) };
		const facts = saveFacts();
		const was = data.series.books ? data.entry.rating : data.series.rating;
		ratingNow = { key, value: n };
		void saveHeld({
			key,
			save: () => saveAction(key, url, fields, facts),
			band: () => ({
				what: m.library_rating_not_saved({ rating: String(n) }),
				putBackLabel: m.library_put_back_rating({ rating: String(was) }),
				putBack: () => dropRating(key)
			}),
			done: () => dropRating(key)
		});
	}
	function toggleFav() {
		const on = !favourite;
		const key = favKey;
		const book = data.series.books ? String(data.entry.id) : null;
		const url = seriesAction(book ? 'bookFavourite' : 'favourite');
		const v = on ? '1' : '0';
		const fields: Record<string, string> = book ? { entry: book, on: v } : { on: v };
		const facts = saveFacts();
		const was = data.series.books ? data.entry.favourite : data.series.favourite;
		favNow = { key, on };
		void saveHeld({
			key,
			save: () => saveAction(key, url, fields, facts),
			band: () => ({
				what: on ? m.library_fav_not_saved() : m.library_unfav_not_saved(),
				putBackLabel: was ? m.library_put_back_fav() : m.library_put_back_not_fav(),
				putBack: () => dropFav(key)
			}),
			done: () => dropFav(key)
		});
	}

	// REMEMBER on DIRECTION: the series screen's `?/direction` and its key,
	// which a novel's LAYOUT shares (one column), held as the rating is: on
	// the self-hosted app one nobody answered waits on the device, and the
	// note under the row is marked while it is not stored.
	const modeKey = $derived(saveKeys.direction(data.series.id));
	/** The mode last remembered, by its key: it stands as `ratingNow` does. */
	let modeNow = $state<{ key: string; value: Mode } | null>(null);
	/** What the series reads as: remembered here, else waiting on the device, else stored. */
	const seriesMode = $derived(
		modeNow?.key === modeKey
			? modeNow.value
			: (asMode(saves.waitingValue(modeKey)?.direction) ?? data.series.mode)
	);
	const seriesModeUnsaved = $derived(saves.unsaved(modeKey));
	const dropMode = (key: string) => {
		if (modeNow?.key === key && !seriesSaves.pending(key)) modeNow = null;
	};
	function remember() {
		// Taken now, as the rating's are.
		const key = modeKey;
		const url = seriesAction('direction');
		const fields = { direction: mode };
		const facts = saveFacts();
		modeNow = { key, value: mode };
		void saveHeld({
			key,
			save: () => saveAction(key, url, fields, facts),
			band: () => ({
				what: rememberWords(key, fields.direction),
				putBackLabel: m.save_put_back(),
				putBack: () => dropMode(key)
			}),
			done: () => dropMode(key)
		});
	}

	// ---- pages and position ------------------------------------------------------------
	const pages = $derived<Page[]>(data.pages);
	const groups = $derived(spreads(pages, useSpreads, shift));
	const pageSrc = (entryId: number, version: string, i: number) =>
		`${resolve('/api/entries/[id]/pages/[n]', { id: String(entryId), n: String(i) })}?v=${encodeURIComponent(version)}`;
	const src = $derived((i: number) => pageSrc(data.entry.id, data.manifest?.version ?? '', i));

	/** The page the reader is on (0-based); the end page is `pages.length`. */
	let at = $state(0);
	let atEnd = $state(false);
	/** A split wide page: 0 is the half read first, 1 the other. */
	let half = $state<0 | 1>(0);
	let chrome = $state(false);
	let sheet = $state(false);
	/** The reader's root, for the scrubber the chrome focuses when a remote brings it up. */
	let root = $state<HTMLElement | null>(null);

	// ---- editions (doc/EDITIONS.md): one book, read in any of its languages -------------
	const editions = $derived(data.editions);
	const here = $derived(editions?.list.find((e) => e.entryId === data.entry.id) ?? null);
	/**
	 * After a switch: where it landed, said until the next page turn. Set just
	 * before the new edition loads, and kept by the page it landed on.
	 */
	let switched = $state<{
		at: number;
		main: string;
		short: string;
		detail: string;
		miss: boolean;
	} | null>(null);
	let landing: typeof switched = null;
	/** The same page in another edition: the matched one, or the nearest that has a match. */
	function switchTo(entryId: number, page = at) {
		const to = editions?.list.find((e) => e.entryId === entryId);
		if (!here || !to || to === here) return;
		const land = between(here, to, page);
		landing = land.exact
			? {
					at: land.page,
					main: m.reader_image_switch_same({
						to: to.code,
						page: String(land.page + 1),
						from: here.code,
						was: String(page + 1)
					}),
					short: m.reader_image_switch_same_short({
						to: to.code,
						page: String(land.page + 1),
						from: here.code
					}),
					detail: m.reader_image_switch_shown(),
					miss: false
				}
			: {
					at: land.page,
					main: m.reader_image_switch_missing({
						from: here.code,
						was: String(page + 1),
						to: to.code
					}),
					short: m.reader_image_switch_missing({
						from: here.code,
						was: String(page + 1),
						to: to.code
					}),
					detail: m.reader_image_switch_nearest({ to: to.code, page: String(land.page + 1) }),
					miss: true
				};
		lookup = null;
		// `ed`: this edition, asked for -- not the one the book opens in.
		const href = `${resolve('/read/[entry]', { entry: String(to.entryId) })}?p=${land.page + 1}&ed=1`;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
		void goto(href, { replaceState: true, noScroll: true });
	}
	/** From the lookup panel: the page in the book's other language, read side by side in time. */
	const otherEdition = $derived(
		here && editions ? (editions.list.find((e) => e !== here) ?? null) : null
	);

	// A new entry (or the first): start where the server says.
	let shown = 0;
	/**
	 * Where in its first page the strip opens (strip-place.ts): beside a `?p`
	 * the URL's `?in`, else the server's saved place. Taken by the strip's
	 * opening, and only for the page it names. An entry opened in a paged mode
	 * keeps none: its open sends no place, which clears the server's, so a
	 * later switch to the strip opens the page at its top on the device too.
	 */
	let startPlace: { page: number; in: number } | null = null;
	$effect(() => {
		const id = data.entry.id;
		if (id === shown) return;
		shown = id;
		// `?p` from the URL itself too: offline, the page and its data come
		// from the cache, rendered for whatever page it was cached at.
		const asked = appPage.url.searchParams.get('p');
		const n = Number(asked);
		at =
			asked === 'last'
				? Math.max(0, pages.length - 1)
				: Number.isInteger(n) && n >= 1
					? Math.min(n - 1, Math.max(0, pages.length - 1))
					: data.start;
		// `?p=last`, or a `?p` with no `?in`, is the page's top.
		const inAt =
			asked === 'last'
				? null
				: Number.isInteger(n) && n >= 1
					? n - 1 === at
						? keptPlace(appPage.url.searchParams.get(PLACE_PARAM))
						: null
					: data.startIn;
		startPlace = inAt === null || mode !== 'vertical' ? null : { page: at, in: inAt };
		atEnd = false;
		half = 0;
		shift = false;
		switched = landing;
		landing = null;
		sheet = false;
		finished = false;
		// The chapter's data is fresh: a value tapped earlier goes, unless its
		// save is still out, unsaved or waiting (a book's is under its own key).
		untrack(() => {
			if (ratingNow && !holds(ratingNow.key)) ratingNow = null;
			if (favNow && !holds(favNow.key)) favNow = null;
		});
		clock.resume(Date.now());
		// The place it opens at is the one it sends: one test decides both.
		void send('open', at, false, startPlace?.in ?? null);
		// Keep this chapter and the next ones on the tablet. The cache refuses
		// a hidden series, reveal and incognito itself: those leave nothing.
		void keepAhead(data.series.id, data.series.entries, id, {
			hidden: data.series.hidden,
			reveal: data.reveal,
			incognito: data.incognito
		});
	});

	const group = $derived(groups[spreadOf(groups, at)] ?? [at]);

	// ---- crop borders ----------------------------------------------------------------------
	// Measured on the workstation, once per page (src/lib/server/pages/crops.ts);
	// asked for only while CROP BORDERS is on and the pages are paged.
	let crops = $state<{ entry: number; insets: Inset[] } | null>(null);
	$effect(() => {
		if (!crop || mode === 'vertical' || !data.manifest) return;
		const id = data.entry.id;
		if (crops?.entry === id) return;
		let cancelled = false;
		void fetch(resolve('/api/entries/[id]/crops', { id: String(id) }))
			.then((r) => (r.ok ? (r.json() as Promise<{ crops: Inset[] }>) : null))
			.then((r) => {
				if (!cancelled && r) crops = { entry: id, insets: r.crops };
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	});
	const insetOf = (i: number) =>
		crop && mode !== 'vertical' && crops?.entry === data.entry.id
			? (crops.insets[i] ?? null)
			: null;

	const treatment = (i: number) => wideTreatment(pages[i], { mode, spreads: useSpreads, wide });

	// ---- the shape of a page read online -----------------------------------------------
	// A source never says how big its pages are (src/lib/server/pages/online.ts),
	// so each page's box takes the size its image arrived at, and a page still on
	// its way the last size any page arrived at (shapeOf). Only the box: spreads
	// and wide-page treatment keep going by the manifest, so a paged screen never
	// regroups under the reader as images arrive.
	const learned = new SvelteMap<string, Page>();
	let lastShape = $state<Page | null>(null);
	// A page that has not loaded and whose own size was never learned wears
	// another page's shape, or the manga default: that is a guess, and the
	// strip treats it as one. `shapeOf` is the rule for the shape;
	// `guess` is its other half, passed down rather than read back off the box.
	const shaped = (entry: number, i: number, p: Page): Page & { guess?: boolean } => {
		const held = heldBoxes.get(`${entry}:${i}`);
		if (held) return held;
		const own = learned.get(`${entry}:${i}`);
		const shape = shapeOf(p, own, lastShape);
		return !(p.w > 0 && p.h > 0) && !own ? { ...shape, guess: true } : shape;
	};
	/**
	 * Boxes above the page being read that an image arriving another size
	 * would have changed while the strip moved, in the box they wore then:
	 * a box above that grows shoves the page being read, and the scroll that
	 * puts it back is dropped while a finger moves the strip. They
	 * take what was learned once the strip is still, in one keeping, with
	 * whatever else waited (`whenStill`). Below, and on a paged screen,
	 * nothing waits.
	 */
	const heldBoxes = new SvelteMap<string, Page & { guess?: boolean }>();
	function holdBoxesAbove(key: string, shape: Page) {
		const anchor = stripSlotAtMiddle();
		if (!anchor) return;
		const above = [
			...document.querySelectorAll<HTMLElement>('[data-role="strip"] [data-role="page"]')
		]
			.filter((slot) => slot.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
			.map((slot) => {
				const entry = Number(slot.dataset.entry);
				const i = Number(slot.dataset.index);
				const key = `${entry}:${i}`;
				const p = strip.find((c) => c.id === entry)?.pages?.[i];
				return { key, p, own: learned.get(key) };
			})
			.filter((a): a is { key: string; p: Page; own: Page | undefined } =>
				Boolean(a.p && !heldBoxes.has(a.key))
			);
		const held = boxesHeld(above, lastShape, { key, shape });
		if (held.length === 0) return;
		const waiting = heldBoxes.size > 0;
		for (const [k, box] of held) heldBoxes.set(k, box);
		if (!waiting) whenStill(() => heldBoxes.clear());
	}
	function learnShape(entry: number, i: number, w: number, h: number) {
		// The page held has its own size now: Strip's reshape, which read the
		// hold before this, puts its point back once more, and from then on
		// keeping its top (Strip, keepPlace) keeps the point too.
		if (pendingPlace?.entry === entry && pendingPlace.page === i) pendingPlace = null;
		const key = `${entry}:${i}`;
		if (mode === 'vertical' && !isStill()) holdBoxesAbove(key, { w, h });
		const had = learned.get(key);
		if (had?.w !== w || had?.h !== h) learned.set(key, { w, h });
		if (lastShape?.w !== w || lastShape?.h !== h) lastShape = { w, h };
	}
	/**
	 * When each guessing page first held a key step (`GUESS_WAIT_MS`):
	 * the wait is that page's own, from the moment the reader stood at it.
	 */
	const heldSince = new WeakMap<Element, number>();
	/**
	 * How far a forward key step may go over the strip's pages still loading
	 * at a guessed size ($lib/reader/strip-guess): the first one it would carry
	 * the middle of the screen past stops it at the top of the screen.
	 */
	function stripStep(from: number, step: number): number {
		const strip = document.querySelector<HTMLElement>('[data-role="strip"]');
		if (!strip) return step;
		const els = [...strip.querySelectorAll<HTMLElement>('.page[data-guessing]')];
		const now = performance.now();
		const pages = els.map((el) => {
			const r = el.getBoundingClientRect();
			const since = heldSince.get(el);
			return {
				top: scrollY + r.top,
				bottom: scrollY + r.bottom,
				waited: since === undefined ? 0 : now - since
			};
		});
		const { by, stop } = guessStep(pages, from, step, innerHeight);
		if (stop !== null && !heldSince.has(els[stop])) heldSince.set(els[stop], now);
		return by;
	}
	/** This screen is half of a split wide page. */
	const splitHere = $derived(group.length === 1 && treatment(group[0]) === 'split');

	function go(to: number) {
		if (pages.length === 0) return;
		// A slide in flight is the old place's: the page shown is this one.
		animating = false;
		slideTo = null;
		drag = 0;
		peek = null;
		lookup = null;
		atEnd = false;
		half = 0;
		at = Math.max(0, Math.min(pages.length - 1, to));
	}

	function next() {
		if (atEnd) return continueOn();
		if (splitHere && half === 0) {
			half = 1;
			return;
		}
		half = 0;
		const g = spreadOf(groups, at);
		if (g >= groups.length - 1) {
			atEnd = true;
			markFinished();
			return;
		}
		at = groups[g + 1][0];
	}

	function prev() {
		if (atEnd) {
			atEnd = false;
			return;
		}
		if (splitHere && half === 1) {
			half = 0;
			return;
		}
		const g = spreadOf(groups, at);
		if (g > 0) {
			at = groups[g - 1][0];
			// Back into a split page: its second half, the one just before.
			half = treatment(at) === 'split' ? 1 : 0;
		} else if (data.prev?.available)
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
			void goto(`${resolve('/read/[entry]', { entry: String(data.prev.id) })}?p=last`, {
				replaceState: true
			});
	}

	// ---- preloading -----------------------------------------------------------------------
	// Paged: the next screens and the one before are fetched and decoded before
	// they're turned to, so a turn shows a finished page, not a box saying
	// "P. 15" (doc/READER.md, "Preloading"). The browser's cache keeps the bytes;
	// the images are held here so they stay decoded. Vertical has every page of
	// its strip in the page already. Not state: nothing draws from it, it only
	// keeps the images alive. A chapter read online is held by
	// $lib/reader/online-pages instead: its pages are no-store, so an Image here
	// kept nothing the next element could use, and each one was a second request
	// to the source.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const preloaded = new Map<string, HTMLImageElement>();
	onMount(() => onlineHeld.hold());
	/** What a paged screen draws for page `i`: a page read online comes from the reader's own copy. */
	function shownPage(i: number): { src: string | null; refused: boolean } {
		if (!data.manifest?.online) return { src: src(i), refused: false };
		const h = onlineHeld.get(src(i));
		return h?.state === 'ready'
			? { src: h.url, refused: false }
			: { src: null, refused: h?.state === 'failed' };
	}
	function preload(url: string) {
		if (preloaded.has(url)) return;
		const img = new Image();
		img.decoding = 'async';
		img.src = url;
		void img.decode?.().catch(() => undefined);
		preloaded.set(url, img);
		// A handful is plenty: the ones around the page being read.
		if (preloaded.size > 12) preloaded.delete(preloaded.keys().next().value!);
	}
	let nextFirst = 0;
	$effect(() => {
		if (mode === 'vertical' || !data.manifest || pages.length === 0) return;
		const g = spreadOf(groups, at);
		untrack(() => {
			if (data.manifest?.online)
				onlineHeld.keep(
					(groups[g] ?? []).map((i) => src(i)),
					pagesAhead(groups, g).map((i) => src(i))
				);
			else for (const i of pagesAhead(groups, g)) preload(src(i));
			// The end in sight: the next chapter's first pages too.
			const n = data.next;
			if (
				!nearEnd(groups, g) ||
				!n?.available ||
				nextFirst === n.id ||
				!(offline.online || opensHere(n))
			)
				return;
			nextFirst = n.id;
			void fetch(resolve('/api/entries/[id]/pages', { id: String(n.id) }))
				.then((r) => (r.ok ? (r.json() as Promise<{ pages: Page[]; version: string }>) : null))
				.then((m) => {
					if (!m) return;
					const first = [0, 1].filter((i) => m.pages[i]).map((i) => pageSrc(n.id, m.version, i));
					if (isOnlineVersion(m.version)) onlineHeld.keep([], first);
					else for (const u of first) preload(u);
				})
				.catch(() => undefined);
		});
	});

	// ---- the slide between pages ------------------------------------------------------------
	// Paged turns slide (doc/READER.md, "Turning pages"): the page follows the
	// finger, and a turn -- swipe, tap, key or click -- carries it the rest of
	// the way with the neighbouring screen sliding in beside it. The track
	// holds the screen being read and, while one is showing, that neighbour.
	// How long, how it eases, when a press becomes a drag and how much an edge
	// gives are the text reader's too (src/lib/reader/reader.ts).
	type Screen = { key: string; pos: -1 | 0 | 1; pages: number[]; split: boolean; half: 0 | 1 };
	const reduceMotion = new MediaQuery('(prefers-reduced-motion: reduce)', false);
	/** How far the track is dragged, in px; or while sliding, where it's going. */
	let drag = $state(0);
	let slideTo = $state<string | null>(null);
	let animating = $state(false);
	/**
	 * A turn is in flight, from its first frame to its tail. Not `animating`:
	 * `go()` clears that mid-slide, and a second turn started then had its slide
	 * cleared by the first one's tail.
	 */
	let turning = false;
	/** The side a neighbour is shown on, while dragging or sliding. */
	let peek = $state<-1 | 1 | null>(null);

	/** Which way the screen on a side is: in R->L the next page lies to the left. */
	const dirAt = (side: -1 | 1): 'next' | 'prev' =>
		(side === 1) === (mode !== 'rtl') ? 'next' : 'prev';
	const sideOf = (dir: 'next' | 'prev'): -1 | 1 => (dirAt(1) === dir ? 1 : -1);

	/** The screen a turn would show, when it's another screen of pages in this chapter. */
	function after(dir: 'next' | 'prev'): { at: number; half: 0 | 1 } | null {
		if (atEnd || pages.length === 0) return null;
		const g = spreadOf(groups, at);
		if (dir === 'next') {
			if (splitHere && half === 0) return { at, half: 1 };
			if (g >= groups.length - 1) return null;
			return { at: groups[g + 1][0], half: 0 };
		}
		if (splitHere && half === 1) return { at, half: 0 };
		if (g <= 0) return null;
		const to = groups[g - 1][0];
		return { at: to, half: treatment(to) === 'split' ? 1 : 0 };
	}

	function screenAt(atI: number, halfV: 0 | 1, pos: -1 | 0 | 1): Screen {
		const g = groups[spreadOf(groups, atI)] ?? [atI];
		const split = g.length === 1 && treatment(g[0]) === 'split';
		return {
			key: `${g.join(',')}${split ? `:${halfV}` : ''}`,
			pos,
			pages: mode === 'rtl' ? [...g].reverse() : g,
			split,
			half: halfV
		};
	}
	const screens = $derived.by((): Screen[] => {
		const out = [screenAt(at, half, 0)];
		if (peek !== null) {
			const n = after(dirAt(peek));
			if (n) out.push(screenAt(n.at, n.half, peek));
		}
		return out;
	});
	const halfSide = (h: 0 | 1) =>
		h === 0 ? firstHalf(mode) : firstHalf(mode) === 'left' ? 'right' : 'left';

	/** Turn a page, sliding: the neighbour comes in, then becomes the page being read. */
	/** A turn asked for mid-slide: taken as soon as this one lands, so quick taps all count. */
	let queued: 'next' | 'prev' | null = null;
	/**
	 * The tap zones (doc/READER.md, "Tap zones"; after
	 * Mihon): as a paged chapter opens by finger, the edges that turn and the
	 * middle that brings the controls are drawn over the page, labelled the way
	 * this direction reads. About two seconds, or until the first tap, swipe or
	 * key; the very first time on a device, until then. Never under a mouse,
	 * whose clicks don't go by zones (mouseAction). TAP ZONES: OFF in SETTINGS
	 * turns it off. A one-time "swipe or tap the edges" line is not enough: a
	 * new reader tapped the edges and took the reader for a PC's.
	 */
	const SEEN_ZONES = 'tsundoku.hint.turn';
	const ZONES_MS = 2000;
	let zones = $state(false);
	/** The first time on a device: up until the first tap, not for ZONES_MS. */
	let zonesUntilTap = $state(false);
	// On opening the reader, not on moving to another chapter of it: a chapter
	// change is a navigation from /read to /read, which rebuilds this reader,
	// and the zones would show again on every chapter.
	afterNavigate(({ from }) => {
		if (from?.route.id?.startsWith('/read')) return;
		if (!matchMedia('(pointer: coarse)').matches) return;
		if (readLocal<boolean>(`${KEY}zones`, true) !== true) return;
		try {
			zonesUntilTap = !localStorage.getItem(SEEN_ZONES);
			if (zonesUntilTap) localStorage.setItem(SEEN_ZONES, '1');
		} catch {
			// No storage (a private window): the short showing, every time.
		}
		zones = true;
	});
	$effect(() => {
		if (!zones || zonesUntilTap) return;
		const t = setTimeout(() => (zones = false), ZONES_MS);
		return () => clearTimeout(t);
	});

	async function turn(dir: 'next' | 'prev') {
		zones = false;
		lookup = null;
		if (turning || animating) {
			queued = dir;
			return;
		}
		const n = after(dir);
		if (!n || reduceMotion.current) {
			drag = 0;
			peek = null;
			return dir === 'next' ? next() : prev();
		}
		// The place this turn starts from: anything else that moves the reader
		// meanwhile (the scrubber, another chapter opening, WIDE PAGES changing) is the
		// newer ask, and the turn gives way to it. Turning from where that
		// left off went one past it.
		const from = { entry: data.entry.id, at, half, atEnd };
		// Leaving the reader is newer too: a turn landing after BACK began
		// would go on into the next chapter, or the one before, in its place.
		const still = () =>
			data.entry.id === from.entry &&
			at === from.at &&
			half === from.half &&
			atEnd === from.atEnd &&
			!leavingReader();
		turning = true;
		peek = sideOf(dir);
		await tick();
		await new Promise((r) => requestAnimationFrame(r));
		if (still()) {
			animating = true;
			slideTo = `${-peek * 100}%`;
			await new Promise((r) => setTimeout(r, TURN_MS));
		}
		// The neighbour's element becomes the page's (same key), so nothing redraws.
		animating = false;
		slideTo = null;
		drag = 0;
		peek = null;
		if (still()) {
			if (dir === 'next') next();
			else prev();
		}
		turning = false;
		const then = queued;
		queued = null;
		if (then && !leavingReader()) void turn(then);
	}

	/** A drag that didn't turn: back into place. */
	async function settleBack() {
		if (reduceMotion.current || drag === 0) {
			drag = 0;
			peek = null;
			return;
		}
		animating = true;
		drag = 0;
		await new Promise((r) => setTimeout(r, TURN_MS));
		animating = false;
		peek = null;
		// An arrow or a tap asked for while the page went back is taken now, as
		// after a turn (the text reader's settleBack does the same). Dropped,
		// it was a key that did nothing.
		const then = queued;
		queued = null;
		if (then && !leavingReader()) void turn(then);
	}

	/** A chapter on this device: it opens with no network. */
	const opensHere = (n: typeof data.next) =>
		!!n &&
		((offline.entries[data.series.id] ?? []).includes(n.id) ||
			fileOpensOffline(n, __WEB_EDITION__));
	const nextCached = $derived(opensHere(data.next));
	const endVariant = $derived(
		!data.next
			? 'series'
			: !data.next.available
				? 'missing'
				: !offline.online && !nextCached
					? 'offline'
					: 'chapter'
	);

	function continueOn() {
		if (endVariant !== 'chapter' || !data.next) return;
		markFinished();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
		void goto(`${resolve('/read/[entry]', { entry: String(data.next.id) })}?p=1`, {
			replaceState: true,
			noScroll: true
		});
	}

	// Moving to another chapter or book starts it at page 1, never where it was
	// left: resuming is for opening one from outside the reader (doc/READER.md).
	function chapter(to: 'prev' | 'next') {
		const target = to === 'next' ? data.next : data.prev;
		if (!target) return;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
		void goto(`${resolve('/read/[entry]', { entry: String(target.id) })}?p=1`, {
			replaceState: true
		});
	}

	// ---- progress ------------------------------------------------------------------------
	// Everything goes through /api/reading, which refuses to write while
	// incognito (doc/PRIVACY.md). Nothing here decides that.
	const clock = new ProgressClock(Date.now());
	let finished = false;
	let saved = $state(true);

	/**
	 * [leaving]: the page itself is going, not just the reader (`sendProgress`).
	 * [inPage]: on the strip, the place in [page] (strip-place.ts), sent as the
	 * event's `offset` with that page in it (`storedPlace`); with none the
	 * server keeps no place, as a paged read keeps none.
	 */
	async function send(
		kind: 'open' | 'page' | 'finish' | 'close',
		page: number,
		leaving = false,
		inPage: number | null = null
	) {
		// Opened incognito: nothing this reader sends is saved, whatever the
		// cookie says later. The hide that ends incognito is a beacon
		// (doc/PRIVACY.md, step 2) and this page keeps running until the app
		// comes back, so a settle, a finish or the close on the way out would
		// otherwise reach the server with no cookie and be written as ordinary
		// reading.
		if (data.incognito) return;
		if (!data.manifest) return;
		// Kept until the server has it, and on leaving kept for the next
		// start where the server goes with the page (src/lib/cache/pending.ts).
		const res = await sendProgress(
			kind,
			{
				seriesId: data.series.id,
				entryId: data.entry.id,
				page,
				...(inPage === null ? {} : { offset: storedPlace(page, inPage) }),
				durationMs: kind === 'open' ? 0 : clock.lap(Date.now())
			},
			{ leaving }
		);
		if (res?.ok) {
			saved = ((await res.json()) as { saved: boolean }).saved;
			void flushPending();
		}
	}

	function markFinished() {
		if (finished || pages.length === 0) return;
		finished = true;
		void send('finish', pages.length - 1);
	}

	/** On the strip, the place at the reading line in page [p] of this chapter (strip-place.ts); else none. */
	function placeNow(p: number): number | null {
		if (mode !== 'vertical') return null;
		// Opened at a place on a page still a guess: that place, never one
		// measured on the guessed box, which its image is about to resize.
		if (pendingPlace?.entry === data.entry.id && pendingPlace.page === p) return pendingPlace.in;
		const el = document.querySelector(`[data-entry="${data.entry.id}"][data-index="${p}"]`);
		if (!el) return null;
		// The middle of the screen: the line Strip's `onpage` reads the page being read on.
		const r = el.getBoundingClientRect();
		return placeIn(r.top, r.height, innerHeight / 2);
	}

	// A page event once the reader has settled on a page, not on every flick.
	let settle: ReturnType<typeof setTimeout> | undefined;
	/** The strip's last settled page and place: a still strip that has not moved sends nothing. */
	let settledPlace: { entry: number; page: number; in: number | null } | null = null;
	function settleOn(page: number) {
		// On the way out the window's entry may be the next screen's.
		if (leavingReader()) return;
		const inPage = placeNow(page);
		if (
			mode === 'vertical' &&
			settledPlace?.entry === data.entry.id &&
			settledPlace.page === page &&
			settledPlace.in === inPage
		)
			return;
		settledPlace = { entry: data.entry.id, page, in: inPage };
		void send('page', page, false, inPage);
		// Keep the URL on the page, and the strip's place in it, so a reload resumes here.
		const url = new URL(appPage.url);
		url.searchParams.set('p', String(group[0] + 1));
		if (inPage === null) url.searchParams.delete(PLACE_PARAM);
		else url.searchParams.set(PLACE_PARAM, String(inPage));
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current URL, with ?p
		replaceState(url, {});
		// History has to name the page too: a popstate back into this entry
		// otherwise opens the page the last real navigation named.
		keepHistoryUrl();
		if (page >= pages.length - 1 && mode !== 'vertical') markFinished();
	}
	$effect(() => {
		const page = group[group.length - 1];
		if (data.entry.id !== shown || atEnd) return;
		clearTimeout(settle);
		settle = setTimeout(() => settleOn(page), 800);
		return () => clearTimeout(settle);
	});

	/** The strip's place settle, waiting for the strip to be still. */
	let settleStill: ReturnType<typeof setTimeout> | undefined;
	// On the strip a long page is read by scrolling inside it: once the strip
	// has been still a moment, the place in the page settles too. A timer of
	// its own, so the page's settle keeps its time while the strip goes on
	// moving: re-armed by every scroll, a long unbroken read sent no page
	// event at all, and lost its minutes to the cap on each event's time.
	$effect(() => {
		if (mode !== 'vertical') return;
		const onscroll = () => {
			clearTimeout(settleStill);
			settleStill = setTimeout(() => {
				if (data.entry.id === shown && !atEnd) settleOn(group[group.length - 1]);
			}, 800);
		};
		addEventListener('scroll', onscroll, { passive: true });
		return () => {
			removeEventListener('scroll', onscroll);
			clearTimeout(settleStill);
		};
	});

	beforeNavigate(({ to, willUnload }) => {
		// Moving between chapters is not leaving: the next one sends its own open.
		if (to?.route.id === '/read/[entry]') return;
		// The close carries the page; a settle still to come would write the
		// reader's URL onto the screen being opened.
		clearTimeout(settle);
		clearTimeout(settleStill);
		void send('close', group[0], willUnload, placeNow(group[0]));
	});

	// ---- the vertical strip -------------------------------------------------------------
	// The strip holds the chapter being read and its neighbours, and reading
	// carries on across a band in either direction (doc/READER.md, "Vertical").
	// Crossing one moves the reader to that chapter with replaceState-like
	// navigation, so the URL, the controls and progress follow; the strip
	// itself stays, so nothing on screen moves.
	let strip = $state<StripChapter[]>([]);
	/** Bumped when the strip starts over: the chapter jumped to isn't on it. */
	let stripSession = $state(0);
	/** Set while a scroll across a band is navigating: the strip is already there. */
	let crossing: number | null = null;

	const chapterPosition = (id: number) =>
		m.reader_image_of({
			n: num(data.series.entries.findIndex((e) => e.id === id) + 1),
			total: num(data.series.count)
		});
	/** A neighbour the strip can show: on disk, and reachable from here. */
	const readable = (n: typeof data.next) =>
		n?.available && (offline.online || opensHere(n)) ? n : null;
	const stripChapter = (
		n: NonNullable<typeof data.next>,
		pages: Page[] | null = null,
		version = ''
	): StripChapter => ({
		id: n.id,
		name: n.name,
		title: n.title,
		pageCount: n.pageCount,
		position: chapterPosition(n.id),
		cached: (offline.entries[data.series.id] ?? []).includes(n.id),
		pages,
		version
	});

	/** The strip's neighbours as the reader's data has them now: none when stopped at the ends. */
	const heldPrev = () => {
		const p = stopAtEnd ? null : readable(data.prev);
		return p && stripChapter(p);
	};
	const heldNext = () => {
		const n = stopAtEnd ? null : readable(data.next);
		return n && stripChapter(n);
	};

	/** The keepPlace measuring now, and whether a change joined it while it waited. */
	let placeKept: { again: boolean } | null = null;
	/**
	 * Change the strip without moving what's on screen. A chapter arriving or
	 * leaving above the page being read would shove it down or up; the page
	 * under the middle of the screen is put back where it was. By hand, since
	 * the browser's scroll anchoring does nothing at the very top of a page.
	 *
	 * Measured in the document, not on the screen. Only `await tick()` lies
	 * between the two reads, so no frame (and no glide) runs there, and the
	 * correction's scroll is the same number measured either way. The second
	 * number is the subtle one: Chromium clamps the window when the strip
	 * drops a chapter above and the document becomes shorter than the scroll
	 * position, and that clamp is not the content's move. So the correction
	 * goes to where the content's move alone puts the place, and the ease is
	 * told that move apart from the scroll (`moved`), or its timeline ends
	 * short by the clamp (told the scroll instead, a double ↓ crossing a
	 * chapter landed 124 px off).
	 */
	async function keepPlace(change: () => void) {
		// Another change already being kept: it measures this one too. Two
		// measuring at once (a chapter's data and its neighbour's pages landing
		// in the same moment) both took the place from before either change,
		// and both told the ease the content moved: the window was put back
		// once, a glide under way was carried twice as far, and Page Down
		// went to the top of the strip, a chapter back (c1153, 2026-11-26).
		if (placeKept) {
			placeKept.again = true;
			change();
			return;
		}
		// Through whatever covers the middle: READING's sheet, the
		// controls or the lookup over it are not the place; the strip under them is.
		const anchor = stripSlotAtMiddle();
		const y0 = scrollY;
		const before = anchor ? anchor.getBoundingClientRect().top + y0 : null;
		const run = (placeKept = { again: false });
		try {
			change();
			do {
				run.again = false;
				await tick();
			} while (run.again);
		} finally {
			// Left set, every later change would be made and never kept.
			placeKept = null;
		}
		if (anchor?.isConnected && before !== null) {
			const moved = anchor.getBoundingClientRect().top + scrollY - before;
			keepPlaceBy(y0 + moved - scrollY, moved);
		}
	}

	// ---- what lands above the page being read waits for a still strip (c1158) ----
	// A change above the page being read shoves it, and keepPlace puts it back
	// by scrolling. A touch browser can drop that scroll while a finger or a
	// fling is moving the page: the owner, reading a manhwa online on a
	// tablet over Tailscale, scrolled up into the chapter before and the one
	// above it landed, eleven screens of pages, with the scroll that should
	// have answered it lost. They were at that chapter's start, and the next
	// crossing walked the strip back two chapters by itself. So what lands
	// above waits until nothing is moving the strip, and is then kept in one go.
	/** When the strip last scrolled, by anything. */
	let scrolledAt = 0;
	/** Fingers on the screen now. */
	let touching = 0;
	/** How long without a scroll counts as still. */
	const STILL_MS = 250;
	/** Changes above the page being read, waiting for the strip to be still. */
	let heldAbove: (() => void)[] = [];
	let stillTimer: ReturnType<typeof setTimeout> | undefined;
	const isStill = () => touching === 0 && performance.now() - scrolledAt >= STILL_MS;
	/** Makes [change] now if the strip is still, else once it is. */
	function whenStill(change: () => void) {
		heldAbove.push(change);
		flushWhenStill();
	}
	function flushWhenStill() {
		clearTimeout(stillTimer);
		if (heldAbove.length === 0) return;
		if (!isStill()) {
			stillTimer = setTimeout(flushWhenStill, STILL_MS);
			return;
		}
		const changes = heldAbove;
		heldAbove = [];
		void keepPlace(() => {
			for (const change of changes) change();
		});
	}
	$effect(() => {
		if (mode !== 'vertical') return;
		const scrolled = () => (scrolledAt = performance.now());
		const down = (e: TouchEvent) => (touching = e.touches.length);
		const up = (e: TouchEvent) => {
			touching = e.touches.length;
			scrolledAt = performance.now();
		};
		addEventListener('scroll', scrolled, { passive: true });
		addEventListener('touchstart', down, { passive: true });
		addEventListener('touchend', up, { passive: true });
		addEventListener('touchcancel', up, { passive: true });
		return () => {
			removeEventListener('scroll', scrolled);
			removeEventListener('touchstart', down);
			removeEventListener('touchend', up);
			removeEventListener('touchcancel', up);
			clearTimeout(stillTimer);
			// Off the strip, nothing is kept: what waited is the strip's to redo.
			heldAbove = [];
			heldBoxes.clear();
			touching = 0;
		};
	});

	async function loadStripPages(id: number) {
		// Its kept pages, for the page menu on its pages: beside its manifest.
		void readKept(id);
		try {
			const r = await fetch(resolve('/api/entries/[id]/pages', { id: String(id) }));
			const m = r.ok ? ((await r.json()) as { pages: Page[]; version: string }) : null;
			if (!m) return;
			const arrive = () => {
				strip = strip.map((c) => (c.id === id ? { ...c, pages: m.pages, version: m.version } : c));
			};
			// A chapter above the one being read, or one still waiting to land
			// there: its pages wait for a still strip.
			if (pagesWait(strip, data.entry.id, id)) whenStill(arrive);
			else void keepPlace(arrive);
		} catch {
			// Offline and not kept: the band says LOADING, and the chapter opens from the controls.
		}
	}

	$effect(() => {
		if (mode !== 'vertical' || !data.manifest) {
			// Off the strip: coming back to it is an opening, which places the page.
			settledOn = null;
			return;
		}
		const id = data.entry.id;
		untrack(() => {
			const current = stripChapter(
				{
					id,
					name: data.entry.name,
					title: data.entry.title,
					pageCount: pages.length,
					available: true,
					online: !!data.manifest?.online,
					ocr: false
				},
				pages,
				data.manifest?.version ?? ''
			);
			const onStrip = strip.some((c) => c.id === id);
			// Read on into it, or this chapter's data arriving again. A chapter
			// read online gets its data in more than one step, and a run for the
			// chapter being left, between the crossing and the arrival, used to
			// clear `crossing`: the arrival then looked like CH. → from the
			// controls and put page 1's top at the top of the screen, mid-read.
			// So only the run for another chapter (the arrival) clears it.
			const scrolledHere = crossing === id || settledOn === id;
			if (settledOn !== id) crossing = null;
			settledOn = id;
			// Stopped at the ends: the strip is this chapter alone.
			const prev = stopAtEnd ? null : readable(data.prev);
			const next = stopAtEnd ? null : readable(data.next);
			const held = stripWindow(
				onStrip ? strip : [],
				current,
				prev && stripChapter(prev),
				next && stripChapter(next)
			);
			// A crossing is this strip's own move: the band stays, the pages
			// around it stay, and the key can read on through it, so nothing
			// ends there. A real jump does: the strip the key was moving is not
			// the one on screen any more.
			if (!onStrip) {
				// Opened here, or jumped to a chapter not on the strip: start over at it.
				endHold(true);
				strip = held;
				stripSession += 1;
				placeAt = { id, page: at, in: startIn(at) };
				void tick().then(place);
			} else {
				// Below the page being read now; above it once the strip is still.
				const { safe, above } = splitAbove(strip, held, id);
				void keepPlace(() => (strip = safe));
				if (above)
					whenStill(() => {
						// The window as it is by then, with whatever arrived meanwhile.
						strip = stripWindow(
							strip,
							strip.find((c) => c.id === data.entry.id) ?? current,
							heldPrev(),
							heldNext()
						);
					});
				// CH. → from the controls, to a neighbour already on the strip: go to it.
				if (!scrolledHere) {
					endHold(true);
					placeAt = { id, page: at, in: startIn(at) };
					void tick().then(place);
				}
			}
			for (const c of held) if (!c.pages) void loadStripPages(c.id);
		});
	});

	/**
	 * Where the strip should open: a page's top at the top of the screen, or
	 * with a place in it (strip-place.ts) that point of the page at the reading
	 * line. Done once the page is laid out, and again after SvelteKit's own
	 * scroll on arrival, which would otherwise put it back at the top of the
	 * document.
	 */
	let placeAt: { id: number; page: number; in: number | null } | null = null;
	/**
	 * The place the strip opens [page] at, once: a later opening (a mode switch)
	 * starts at its top, as does a switch from an entry opened paged, which kept none.
	 */
	function startIn(page: number): number | null {
		const kept = startPlace?.page === page ? startPlace.in : null;
		startPlace = null;
		return kept;
	}
	/** The chapter the strip last settled on: a later run for it is its data again, not a jump. */
	let settledOn: number | null = null;
	/**
	 * The place the strip was opened at, while the page it is in is still a
	 * guess (a chapter read online, a page the manifest could not measure):
	 * its box is the guessed shape, and every image that arrives on the way,
	 * its own or one above it whose shape the guesses then wear, resizes it.
	 * Strip's reshape puts this point back at the reading line each time
	 * (`hold`), and the settles and closes send it rather than a place measured
	 * on a box about to change. It ends when the page learns its own size
	 * (`learnShape`), or as soon as the reader moves the strip themselves.
	 */
	let pendingPlace: { entry: number; page: number; in: number } | null = null;
	const heldPlace = () =>
		pendingPlace && { entry: pendingPlace.entry, index: pendingPlace.page, place: pendingPlace.in };
	$effect(() => {
		if (mode !== 'vertical') return;
		// The reader's own moves: a wheel, a finger dragging, a key (the arrows,
		// Page Down, a remote), and anything pressed outside the pages, the
		// scrubber, CH. ← / → and the scrollbar among them. A tap on a page only
		// shows the controls. Scrolls are no sign: the strip's own placing and
		// keeping scroll too, and the reader must never be pulled back to the
		// place once they have read on from it.
		const letGo = (e: Event) => {
			if (!pendingPlace) return;
			if (e.type === 'pointerdown' && (e.target as Element | null)?.closest?.('[data-role="page"]'))
				return;
			pendingPlace = null;
		};
		const kinds = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
		for (const k of kinds) addEventListener(k, letGo, { capture: true, passive: true });
		return () => {
			for (const k of kinds) removeEventListener(k, letGo, { capture: true });
			// Out of the strip (a switch to paged) or gone: nothing left to hold.
			pendingPlace = null;
		};
	});

	function place() {
		if (!placeAt) return;
		const el = document.querySelector(`[data-entry="${placeAt.id}"][data-index="${placeAt.page}"]`);
		if (!el) return;
		if (placeAt.in === null) {
			pendingPlace = null;
			el.scrollIntoView({ block: 'start' });
			return;
		}
		// The point of the page it was left at, back at the reading line. A page
		// whose box is its real size stays put after: a chapter arriving above is
		// kept by keepPlace and an image above by Strip's reshape, both of which
		// keep the page's top. A page still guessing is held until it has its size.
		const r = el.getBoundingClientRect();
		scrollBy({ top: placeBy(r.top, r.height, innerHeight / 2, placeAt.in), behavior: 'instant' });
		pendingPlace = el.querySelector('[data-guessing]')
			? { entry: placeAt.id, page: placeAt.page, in: placeAt.in }
			: null;
	}
	afterNavigate(({ to, type }) => {
		// Only for the entry this navigation arrived at: a placeAt left by
		// the strip's opening on a mode switch (no navigation, so nothing cleared
		// it) is not where a later crossing goes. Replayed, it scrolled the strip
		// back a whole chapter to the page the switch opened at.
		// The navigation's own target, not `data.entry`: a chapter read online
		// keeps this reader, and its data, while the next chapter's data is on
		// its way (+page.svelte), so on a crossing `data.entry` was still the
		// chapter left, matched the place left by the switch, and the strip went
		// back to that chapter's first page (c1158).
		// The document's own load (a reload, a link opened anew) names no params
		// here; there is no crossing then, so its chapter is the reader's. Missed,
		// a reload cleared the place before the opening's own tick placed it, and
		// the strip kept the scroll SvelteKit put back, measured before a zoom
		// kept on the device widened every page.
		const target = type === 'enter' ? data.entry.id : Number(to?.params?.entry);
		if (placeAt && placeAt.id === target) place();
		placeAt = null;
	});

	/**
	 * The scrubber on the strip: page [p] goes where the strip reads the page
	 * being read, under the middle of the screen (Strip's `onpage`). A page as
	 * tall as the screen starts at its top; a shorter one
	 * (zoomed out, at 20% a page is a fifth of the screen) is centred on
	 * the middle, or its top went to the top of the screen and the middle fell
	 * a page or a chapter past it.
	 */
	function scrubStrip(p: number) {
		const el = document.querySelector(`[data-entry="${data.entry.id}"][data-index="${p}"]`);
		if (!el) return;
		const short = el.getBoundingClientRect().height < innerHeight;
		el.scrollIntoView({ block: short ? 'center' : 'start' });
	}

	/** A page crossed the middle of the screen, maybe in another chapter. */
	function stripPage(chapter: number, i: number) {
		if (chapter === data.entry.id) {
			at = i;
			// A fast scroll can skip the end marker; the last page is enough.
			if (i >= pages.length - 1) markFinished();
			return;
		}
		if (crossing !== null) return;
		// A strip still gliding as BACK begins: a crossing now would replace the
		// navigation away with one back into the reader.
		if (leavingReader()) return;
		// Onward past the band: the chapter just left is read.
		if (chapter === data.next?.id) markFinished();
		crossing = chapter;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
		void goto(`${resolve('/read/[entry]', { entry: String(chapter) })}?p=${i + 1}`, {
			replaceState: true,
			noScroll: true,
			keepFocus: true
		});
	}

	// ---- OCR: text blocks and lookup -------------------------------------------------------
	// A series a language pack's OCR reads has pages that carry the text blocks
	// read on the workstation (doc/LANGUAGES.md, "OCR"; doc/JAPANESE.md). A tap
	// on one opens the lookup in that pack; every other tap does what it always
	// did. Kept chapters carry their text for offline.
	// The page's `ocr` (`readerPackId`); a copy kept before migration 83 is
	// brought to its shape by the sweep (`refreshOldReaders`).
	const ocrData: ReaderOcrData = $derived(data.ocr);
	const ocrPack = $derived.by(() => {
		const id = readerPackId(ocrData);
		return id ? packs[id] : null;
	});
	let text = $state<{ entry: number; pages: (TextBlock[] | null)[]; lookedUp: number } | null>(
		null
	);
	async function loadText(id: number) {
		try {
			const r = await fetch(resolve('/api/entries/[id]/text', { id: String(id) }));
			if (!r.ok) return;
			const t = (await r.json()) as { pages: (TextBlock[] | null)[]; lookedUp: number };
			if (id === data.entry.id) text = { entry: id, ...t };
		} catch {
			// Offline and not kept: the pages read as they do without OCR.
		}
	}
	$effect(() => {
		if (!ocrPack || !data.manifest) return;
		const id = data.entry.id;
		untrack(() => {
			lookup = null;
			dropped = null;
			if (text?.entry !== id) void loadText(id);
		});
	});
	// The end page's WORDS row counts this chapter's lookups, these included.
	$effect(() => {
		if (atEnd && ocrPack && !offline.serverOut) untrack(() => void loadText(data.entry.id));
	});
	onMount(() => {
		void flushLookups();
		const online = () => void flushLookups();
		addEventListener('online', online);
		return () => removeEventListener('online', online);
	});

	/** Blocks on a split or turned wide page aren't offered: the page isn't where OCR saw it. */
	const blocksOn = (entry: number, i: number) =>
		text?.entry === entry && treatment(i) !== 'split' && treatment(i) !== 'rotate'
			? shownBlocks(text.pages[i] ?? null, mode === 'vertical' ? null : insetOf(i))
			: [];

	type Lookup = { entry: number; page: number; index: number; block: TextBlock; place: Placement };
	let lookup = $state<Lookup | null>(null);
	const ringsOn = (entry: number, i: number): Ring[] =>
		rings(
			blocksOn(entry, i),
			outlined(blocksShown, chrome),
			lookup?.entry === entry && lookup.page === i ? lookup.index : null
		);

	/** The text block under a point on screen, on the page being read. */
	function blockUnder(x: number, y: number): (Omit<Lookup, 'place'> & { rect: DOMRect }) | null {
		for (const el of document.elementsFromPoint(x, y)) {
			const pg = el.closest<HTMLElement>('[data-page]');
			if (!pg) continue;
			// A neighbour screen, mid-slide: not the page being read.
			if (pg.closest('[aria-hidden="true"]')) return null;
			const slot = pg.closest<HTMLElement>('[data-entry]');
			const entry = slot ? Number(slot.dataset.entry) : data.entry.id;
			const page = Number(pg.dataset.page) - 1;
			// The drawn image, not the page's box: they differ wherever it's letterboxed.
			const r = (pg.querySelector('[data-text-frame]') ?? pg).getBoundingClientRect();
			const hit = hitBlock(blocksOn(entry, page), (x - r.left) / r.width, (y - r.top) / r.height);
			const block = hit && text?.pages[page]?.[hit.index];
			if (!hit || !block) return null;
			const [bx, by, bw, bh] = hit.box;
			return {
				entry,
				page,
				index: hit.index,
				block,
				rect: new DOMRect(r.left + bx * r.width, r.top + by * r.height, bw * r.width, bh * r.height)
			};
		}
		return null;
	}

	/**
	 * The tap rule (Japanese States 1a): with the lookup open, a block moves it
	 * and anywhere else closes it; otherwise a block opens it, winning over the
	 * edge strips. True when the tap was the lookup's.
	 */
	function tapBlocks(x: number, y: number): boolean {
		dropped = null;
		const hit = text ? blockUnder(x, y) : null;
		if (!hit && !lookup) return false;
		if (!hit) {
			lookup = null;
			return true;
		}
		const { rect, ...at } = hit;
		lookup = { ...at, place: placement(rect, innerWidth, innerHeight) };
		chrome = false;
		return true;
	}

	const lookupContext = $derived(
		lookup
			? `${mode === 'vertical' ? `${data.entry.name} · ` : ''}${m.reader_image_lookup_context({ page: String(lookup.page + 1), block: String(lookup.index + 1) })}`
			: ''
	);
	/** Phone: the page slides up so the block clears the panel, and back on close. */
	const lift = $derived(lookup?.place.kind === 'phone' ? lookup.place.lift : 0);
	// Vertical: the strip holds still while the panel is open.
	$effect(() => {
		if (mode !== 'vertical' || !lookup) return;
		// The panel has the keyboard now, and locks the page: a held key stops
		// at once, rather than easing on under the lock.
		endHold(true);
		return lockPage();
	});

	/** NOT TEXT: the block goes for good; the band offers UNDO until the next tap. */
	let dropped = $state<{ entry: number; page: number; index: number; block: TextBlock } | null>(
		null
	);
	const textUrl = (id: number) => resolve('/api/entries/[id]/text', { id: String(id) });
	function setBlocks(page: number, blocks: TextBlock[]) {
		if (text) text.pages[page] = blocks;
	}
	async function notText() {
		const l = lookup;
		const blocks = l && text?.entry === l.entry ? text.pages[l.page] : null;
		if (!l || !blocks) return;
		lookup = null;
		setBlocks(
			l.page,
			blocks.filter((_, k) => k !== l.index)
		);
		dropped = { entry: l.entry, page: l.page, index: l.index, block: l.block };
		const ok = await fetch(textUrl(l.entry), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ drop: { page: l.page, index: l.index } })
		})
			.then((r) => r.ok)
			.catch(() => false);
		if (!ok) {
			// The workstation didn't take it: the block is back, as it still is there.
			setBlocks(l.page, blocks);
			dropped = null;
		}
	}
	async function undoNotText() {
		const d = dropped;
		dropped = null;
		const blocks = d && text?.entry === d.entry ? text.pages[d.page] : null;
		if (!d || !blocks) return;
		setBlocks(d.page, [...blocks.slice(0, d.index), d.block, ...blocks.slice(d.index)]);
		await fetch(textUrl(d.entry), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ restore: { page: d.page, index: d.index, block: d.block } })
		}).catch(() => undefined);
	}

	/** The top bar says a page OCR reads has no text yet, with the controls up. */
	const noText = $derived(
		ocrPack &&
			!atEnd &&
			mode !== 'vertical' &&
			(text?.entry !== data.entry.id || text.pages[at] == null)
			? { done: ocrData.done, total: ocrData.total }
			: null
	);

	// ---- the page menu: a long-pressed page as a cover ----------------------
	// doc/COVERS.md, "Chosen". Held 450ms without moving: a finger, or the left
	// button on desktop. The release that follows turns nothing.
	const HOLD_MS = 450;
	let press: ReturnType<typeof setTimeout> | undefined;
	/** The press opened the menu: the pointerup (and click) after it are its own. */
	let pressed = false;
	type Menu = {
		entry: number;
		page: number;
		pages: number;
		rect: { left: number; top: number; width: number; height: number };
		preview: string;
		title: string;
		meta: string;
	};
	let menu = $state<Menu | null>(null);
	// The covers as they stand, updated as the reader chooses (the tile follows
	// on the workstation).
	// svelte-ignore state_referenced_locally
	let seriesCover = $state<SeriesCover>(data.series.cover);
	// A chapter kept on the device from before a picture could be chosen has no `own`.
	// svelte-ignore state_referenced_locally
	const bookCovers = new SvelteMap<number, CoverChoice | null>(
		data.series.entries.map((e) => [
			e.id,
			data.series.cover.own?.[e.id] ??
				(e.coverPage === null ? null : choiceOfBody(e.coverPage, e.id))
		])
	);
	// svelte-ignore state_referenced_locally
	const coverFiles = new Set(data.series.entries.filter((e) => e.hasCoverFile).map((e) => e.id));
	const labelOf = (id: number) => data.series.entries.find((e) => e.id === id)?.label ?? '';
	const menuKind = $derived<MenuKind>(
		kindFacts(data.series.kind).grouping !== 'books'
			? 'series'
			: data.series.books
				? 'book'
				: 'single'
	);
	const menuRowsNow = $derived(
		menu
			? menuRows({
					kind: menuKind,
					entry: menu.entry,
					page: menu.page,
					book: {
						coverPage: bookCovers.get(menu.entry)?.page ?? null,
						hasFile: coverFiles.has(menu.entry),
						own: bookCovers.get(menu.entry) ?? null
					},
					series: seriesCover,
					labelOf
				})
			: []
	);

	function startPress(e: PointerEvent) {
		clearTimeout(press);
		pressed = false;
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		const { clientX: x, clientY: y } = e;
		press = setTimeout(() => openMenu(x, y), HOLD_MS);
	}
	const cancelPress = () => clearTimeout(press);

	/** The page under the finger -- not the one under the middle of the screen -- and its place. */
	function openMenu(x: number, y: number) {
		if (lookup || sheet || !data.manifest) return;
		for (const el of document.elementsFromPoint(x, y)) {
			const pg = el.closest<HTMLElement>('[data-page]');
			if (!pg) continue;
			if (pg.closest('[aria-hidden="true"]')) return;
			const slot = pg.closest<HTMLElement>('[data-entry]');
			const entry = slot ? Number(slot.dataset.entry) : data.entry.id;
			const page = Number(pg.dataset.page) - 1;
			const c = entry === data.entry.id ? null : strip.find((s) => s.id === entry);
			const r = pg.getBoundingClientRect();
			pressed = true;
			chrome = false;
			coverBand = null;
			const name = c ? c.name : data.entry.name;
			menu = {
				entry,
				page,
				pages: c ? c.pageCount : pages.length,
				rect: { left: r.left, top: r.top, width: r.width, height: r.height },
				preview: c ? pageSrc(c.id, c.version, page) : src(page),
				title:
					menuKind === 'book'
						? c
							? c.title || c.name
							: data.entry.title || data.entry.name
						: data.series.title,
				meta:
					menuKind === 'book'
						? m.reader_image_menu_book({
								name: name.toUpperCase(),
								total: num(data.series.count),
								title: data.series.title.toUpperCase()
							})
						: menuKind === 'single'
							? m.reader_image_menu_single({ count: pages.length, n: num(pages.length) })
							: m.reader_image_menu_series({
									kind: kindName(data.series.kind),
									name: name.toUpperCase(),
									n: num(data.series.entries.findIndex((e) => e.id === entry) + 1),
									total: num(data.series.count)
								})
			};
			return;
		}
	}
	// The strip holds still while the menu is open.
	$effect(() => {
		if (mode !== 'vertical' || !menu) return;
		// The menu has the keyboard, and locks the page: a held key stops at
		// once, rather than easing on under the lock.
		endHold(true);
		return lockPage();
	});

	// The READING sheet covers the strip and takes the keyboard's keys, and a
	// mode change takes the strip itself away: neither is the strip the key was
	// moving, so a hold stops there rather than scrolling under the sheet or on
	// into a paged reader.
	$effect(() => {
		if (mode === 'vertical' && !sheet) return;
		untrack(() => endHold(true));
	});

	let coverBand = $state<{ title: string; detail: string; undo: CoverBody } | null>(null);
	let bandTimer: ReturnType<typeof setTimeout> | undefined;

	/** Apply a choice here at once; the workstation is told behind it. */
	function applyLocal(b: CoverBody) {
		const made = (v: CoverBody['book'] | CoverBody['series']) => {
			const c = choiceOfBody(v, b.entryId);
			return isChosen(c) ? c : null;
		};
		if ('book' in b) bookCovers.set(b.entryId, made(b.book));
		if ('series' in b) seriesCover = { ...seriesCover, chosen: made(b.series) };
	}
	function undoOf(b: CoverBody): CoverBody {
		const u: CoverBody = { entryId: b.entryId };
		if ('book' in b) u.book = bookCovers.get(b.entryId) ?? null;
		if ('series' in b)
			u.series = seriesCover.chosen
				? choiceOfBody(seriesCover.chosen as CoverChoice, b.entryId)
				: null;
		return u;
	}
	/** What was there, as the last save answered: what UNDO posts back, whatever this page thought was there. */
	let answered: Promise<CoverWas | null> = Promise.resolve(null);
	/**
	 * Stored, not stored, or (no answer) waiting on this device to be sent
	 * when the workstation answers (doc/OFFLINE.md, "Saves on it").
	 */
	const postCover = (b: CoverBody): Promise<boolean | 'queued'> => {
		const sent = sendCover(b);
		answered = sent.then((r) => r.was);
		return sent.then((r) => (r.queued ? 'queued' : r.was !== null));
	};
	async function sendCover(b: CoverBody): Promise<{ was: CoverWas | null; queued: boolean }> {
		const r = await saveRequest(
			coverSaveKey(b),
			resolve('/api/covers'),
			{ json: b },
			{
				hidden: data.series.hidden,
				reveal: data.reveal === true,
				incognito: data.incognito === true
			}
		);
		const was = r.saved === true ? ((r.body as { was?: CoverWas } | null)?.was ?? null) : null;
		return { was, queued: r.saved === 'queued' };
	}
	/**
	 * A cover save's band: RETRY and PUT BACK while it is not stored, or, once
	 * it waits on the device, RETRY sending now.
	 */
	function coverBandOf(
		b: CoverBody,
		words: Pick<FailedSave, 'what' | 'putBackLabel' | 'putBack'>,
		queued: boolean
	): FailedSave {
		const key = coverSaveKey(b);
		if (queued) return { ...words, key, waits: true, retry: () => saves.sendNow(key) };
		return {
			...words,
			key,
			retry: async () => {
				const again = await postCover(b);
				if (again === 'queued') saves.fail(coverBandOf(b, words, true));
				return again === true;
			}
		};
	}
	function showBand(b: { title: string; detail: string; undo: CoverBody }) {
		coverBand = b;
		clearTimeout(bandTimer);
		bandTimer = setTimeout(() => (coverBand = null), 6000);
	}

	async function choose(row: MenuRow) {
		const open = menu;
		if (!open) return;
		const at = { entry: open.entry, page: open.page };
		const b: CoverBody = { entryId: open.entry };
		if (row.target !== 'series') b.book = row.isThis ? null : open.page;
		if (row.target !== 'book') b.series = row.isThis ? null : at;
		const undo = undoOf(b);
		const band = bandFor(row, open.page, open.title);
		menu = null;
		// A newer choice makes the older one's band moot: no change of the
		// outbox's says its item was taken back, so nothing else lets it go.
		saves.clear(coverSaveKey(b));
		applyLocal(b);
		showBand({ ...band, undo });
		const saved = await postCover(b);
		if (saved === true) return;
		// Not stored, or waiting on the device: the choice stays, dashed, with
		// RETRY and PUT BACK (doc/WAITING.md).
		coverBand = null;
		const what =
			row.target === 'book'
				? m.series_pages_book_cover_not_saved()
				: row.target === 'series'
					? m.series_pages_series_cover_not_saved()
					: m.series_pages_cover_not_saved();
		saves.fail(
			coverBandOf(
				b,
				{ what, putBackLabel: m.save_put_back(), putBack: () => applyLocal(undo) },
				saved === 'queued'
			)
		);
	}
	async function undoCover() {
		const band = coverBand;
		if (!band) return;
		coverBand = null;
		applyLocal(band.undo);
		const was = await answered;
		const undo: CoverBody = was ? { entryId: band.undo.entryId, ...was } : band.undo;
		applyLocal(undo);
		const saved = await postCover(undo);
		// Pressed while the choice was out, whose band came up once it waited:
		// this UNDO took that item back, and stored, nothing of the key waits.
		if (saved === true) saves.clear(coverSaveKey(undo));
		else
			saves.fail(
				coverBandOf(
					undo,
					{
						what: m.series_pages_cover_not_put_back(),
						putBackLabel: m.series_pages_leave_it(),
						// Nothing to redraw: the layout mounts no save band under /read,
						// so LEAVE IT is pressed only on a screen out of the reader, once
						// this one is gone, and the next reader draws the stored choice
						// from its own load.
						putBack: () => undefined
					},
					saved === 'queued'
				)
			);
	}
	// ---- a page kept (doc/HIGHLIGHTS.md, "Pages") ----------
	// HIGHLIGHT keeps the page on screen (paged), or the one under the middle
	// (the strip, keepPlace's `at`). The workstation makes the copy and the row
	// together, and the cell says ✓ HIGHLIGHTED only once its answer arrives:
	// until then KEEPING…, dashed, and a failure leaves nothing kept. The same
	// page asked for twice is one ask here, and one highlight there.
	/**
	 * The kept lists of the chapters this reader holds, by entry: the one it
	 * shows, each one it has shown or written since it loaded, and the strip's
	 * chapters above and below, read as they join it (`readKept`), so the page
	 * menu on their pages knows them. Each is a whole list, as the workstation
	 * last answered it, with this reader's changes since that answer was asked
	 * on top; written only through `takeList` and `changeKept`. A chapter that
	 * leaves the strip keeps its list: it is read again if it joins it again,
	 * and its own load replaces it if the reader goes there.
	 */
	let keptLocal = $state<Record<number, KeptPage[]>>({});
	/**
	 * The changes this reader made to a kept list, in order, while an answer
	 * asked before them may still come: that answer lacks them, so `takeList`
	 * makes them again on top. Each change is one a second time leaves as it was
	 * (an add by id, a note, a delete, UNDO's sorted put back).
	 */
	let changes: { at: number; entry: number; change: (list: KeptPage[]) => KeptPage[] }[] = [];
	/** Counts changes and asks alike, so an answer knows the changes made after it was asked. */
	let stamp = 0;
	/** When the list each held chapter has now was asked, on `stamp`. */
	const listAsked: Record<number, number> = {};
	/** When the last navigation began, and with it the load it asks for. */
	let loadAsked = 0;
	/** When each read of a chapter's list still out was asked. */
	let readsOut: number[] = [];
	beforeNavigate(() => {
		loadAsked = ++stamp;
	});
	/**
	 * Takes a whole list the workstation answered for [entry], asked at [asked],
	 * with every change made since on top. A list asked before the one held
	 * is older than it, and is let go.
	 */
	function takeList(entry: number, list: KeptPage[], asked: number) {
		if ((listAsked[entry] ?? -1) > asked) return;
		listAsked[entry] = asked;
		const since = changes.filter((c) => c.entry === entry && c.at > asked);
		keptLocal = { ...keptLocal, [entry]: since.reduce((l, c) => c.change(l), list) };
		// Nothing asked before the last navigation, or before the oldest read
		// still out, can still answer.
		const oldest = Math.min(loadAsked, ...readsOut);
		changes = changes.filter((c) => c.at > oldest);
	}
	/**
	 * Reads the kept list of [entry], a chapter of the strip this reader does not
	 * show, from the workstation (`GET /api/highlights/pages?entry=`). Offline
	 * the GET fails and nothing changes: a press there waits on the device as
	 * any does. One answered after the chapter became the one shown, its own
	 * load in, is older than that load's list and goes (`takeList`).
	 */
	async function readKept(entry: number) {
		if (data.record || entry === data.entry.id) return;
		const asked = ++stamp;
		readsOut = [...readsOut, asked];
		try {
			const got = await sendRequest(
				`${resolve('/api/highlights/pages')}?entry=${encodeURIComponent(entry)}`,
				{ on: thisEdition }
			);
			const list = got.ok ? (got.body as { highlights?: KeptPage[] } | null)?.highlights : null;
			if (Array.isArray(list)) takeList(entry, list, asked);
		} finally {
			readsOut = readsOut.filter((a) => a !== asked);
		}
	}
	/** The list the last load brought: a new one is a load arriving. */
	let arrived: KeptPage[] | undefined;
	// A load arriving, for the chapter shown: a turn or a crossing into it, a
	// jump, the scrubber, an edition, a step back. Keyed on the list, not on the
	// navigation, which for a chapter read online ends before its data lands
	// (+page.svelte keeps the old data meanwhile), and not on `data`, which is
	// rebuilt with no new load. Before the frame is drawn, so no frame shows the
	// list it replaces. A load from the workstation is the chapter's list as it
	// is now, a page another tab or device kept since included, and replaces
	// what this reader held. The device's kept copy (the workstation out of
	// reach) may be older than the list this reader holds, which stands then.
	$effect.pre(() => {
		const list = data.highlights;
		untrack(() => {
			if (list === arrived) return;
			arrived = list;
			const entry = data.entry.id;
			if (offline.serverOut && entry in keptLocal) return;
			takeList(entry, list ?? [], loadAsked);
		});
	});
	/** Its file is here, so its pages need no source; a folded book's edition is not in the list, and is. */
	const onDisk = (entry: number) =>
		data.series.entries.find((e) => e.id === entry)?.available ?? true;
	const keptOf = (entry: number): KeptPage[] =>
		keptLocal[entry] ?? (entry === data.entry.id ? (data.highlights ?? []) : []);
	const keptHere = $derived(keptOf(data.entry.id));
	/** The asks on their way, by `keepKey`. */
	let keeping = $state<string[]>([]);
	/** Pages kept offline, waiting on the device for the next connection, by `keepKey`. */
	let waitingKeys = $state<string[]>([]);
	let choices = $state<SpreadChoice[] | null>(null);
	let hlOpen = $state<{ entry: number; kept: KeptPage; entryName: string } | null>(null);
	let hlBand = $state<{
		title: string;
		detail: string;
		action: { label: string; run: () => void } | null;
	} | null>(null);
	let hlBandTimer: ReturnType<typeof setTimeout> | undefined;
	function showHlBand(b: NonNullable<typeof hlBand>, ms = 6000) {
		hlBand = b;
		clearTimeout(hlBandTimer);
		hlBandTimer = setTimeout(() => (hlBand = null), ms);
	}
	/** A browsing record is not in the library: it keeps nothing, as it rates nothing. */
	const highlights = $derived(!data.record && !atEnd);
	/** Is this `keepKey` a page on screen? */
	const keyOnScreen = (key: string) => {
		const [entry, page, end] = key.split(':');
		return (
			Number(entry) === data.entry.id &&
			group.some((p) => p === Number(page) || (end !== '' && p === Number(end)))
		);
	};
	/** An ask on its way for a page on screen: the cell is KEEPING… until it answers. */
	const groupKeeping = $derived([...keeping, ...waitingKeys].some(keyOnScreen));
	/** KEEPING… because it waits on the device: pressing it brings DON'T SEND back. */
	const groupWaiting = $derived(waitingKeys.some(keyOnScreen));
	const hlState = $derived(
		cellState({
			kept: keptHere,
			group,
			keeping: groupKeeping,
			online: !offline.serverOut,
			incognito: data.incognito
		})
	);
	/**
	 * HIGHLIGHT's cell in the reader's language, a word for each of
	 * `cellState`'s states (i18n-domain pins the English). The strip names its
	 * page (HIGHLIGHT P. 23), so a page half off the screen is never a guess;
	 * paged, the page is the one on the screen.
	 */
	const cellWords = (state: CellState, strip: boolean, page: number): string => {
		if (state === 'incognito') return m.clip_incognito();
		if (state === 'keeping') return m.keep_keeping();
		if (state === 'kept') return m.reader_menu_highlighted();
		if (state === 'offline') return m.reader_image_hl_cell_offline();
		return strip ? m.reader_image_hl_cell_page({ page: num(page + 1) }) : m.reader_image_hl_cell();
	};
	const hlCell = $derived(
		highlights
			? {
					state: hlState,
					waiting: groupWaiting,
					label: cellWords(hlState, mode === 'vertical', group[0])
				}
			: null
	);
	const ticks = $derived(pageTicks(keptHere));
	/** Pages with a gutter rule: every page a kept highlight covers. */
	const ruled = $derived(new Set(ticks));

	/**
	 * Changes the kept list of a chapter this reader holds (`keptLocal`), and
	 * notes the change for an answer asked before it (`takeList`). One reader
	 * serves every chapter it moves to, and a list held here stands over that
	 * chapter's next load whenever the device answers it from its kept copy, so
	 * a change to a chapter it does not hold (an answer that lands after the
	 * reader moved on, a page another tab sent) would stand as that chapter's
	 * whole list and hide its other highlights. Such a chapter is left alone:
	 * its own load brings the workstation's list, the change included.
	 */
	function changeKept(entry: number, change: (list: KeptPage[]) => KeptPage[]) {
		changes.push({ at: ++stamp, entry, change });
		if (!(entry in keptLocal) && entry !== data.entry.id) return;
		keptLocal = { ...keptLocal, [entry]: change(keptOf(entry)) };
	}
	/** A row the workstation made, an answer to a press here or heard from another tab. */
	const addKept = (entry: number, row: KeptPage) =>
		changeKept(entry, (list) => (list.some((k) => k.id === row.id) ? list : [...list, row]));
	function openKept(entry: number, k: KeptPage) {
		const e = data.series.entries.find((x) => x.id === entry);
		hlOpen = { entry, kept: k, entryName: e?.label ?? data.entry.name };
	}

	/** The cell, H and the TV's OK on it: keep, ask which, or open what is kept. */
	function pressHighlight() {
		if (!highlights || data.incognito) return;
		const here = keptOn(keptHere, group);
		if (group.length > 1) {
			choices = spreadChoices(group, mode === 'rtl', keptHere);
			return;
		}
		if (here.length) return openKept(data.entry.id, here[0]);
		void keep(data.entry.id, group[0], null);
	}
	function chooseSpread(c: SpreadChoice) {
		choices = null;
		const k = c.keptId === null ? null : keptHere.find((x) => x.id === c.keptId);
		if (k) return openKept(data.entry.id, k);
		void keep(data.entry.id, c.page, c.pageEnd);
	}

	async function keep(entry: number, page: number, pageEnd: number | null) {
		if (data.incognito) return;
		const key = keepKey(entry, page, pageEnd);
		if (waitingKeys.includes(key)) return showWaiting(key, page, pageEnd);
		if (offline.serverOut) {
			// Nowhere it may wait (a hidden series, reveal, storage refused).
			if (!(await waitOnDevice(key, entry, page, pageEnd)))
				showHlBand({
					title: m.reader_image_offline(),
					detail: SERVER_OUT.highlight,
					action: null
				});
			return;
		}
		if (keeping.includes(key)) return;
		keeping = [...keeping, key];
		hlBand = null;
		// A workstation that never answers must not hold KEEPING… for good: past
		// `sendRequest`'s limit it is no answer, and the press waits on the device below.
		const sent = await sendRequest(resolve('/api/highlights/pages'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ entry, page, pageEnd, rtl: mode === 'rtl' }),
			on: thisEdition
		});
		keeping = keeping.filter((k) => k !== key);
		const made = sent.ok
			? ((sent.body as { highlight?: KeptPage } | null)?.highlight ?? null)
			: null;
		if (made) {
			// A chapter of the strip this reader does not hold (its read failed,
			// or is still out): its list, read now, has the row.
			if (!(entry in keptLocal) && entry !== data.entry.id) void readKept(entry);
			addKept(entry, made);
			// Refused on arrival earlier and kept now: no reader should say NOT KEPT.
			void dismissRefused([key]);
			return;
		}
		// No answer at all is the workstation out of reach, whatever the device reports;
		// so is a page served in the answer's place (the sign-in's redirect, a 2xx
		// that is not the highlight).
		const answer = sent.lost || sent.redirected || sent.ok ? null : sent;
		if (answer === null && (await waitOnDevice(key, entry, page, pageEnd))) return;
		const p = pageName(page, pageEnd);
		const lost = !answer;
		showHlBand(
			{
				title: lost
					? `${p} · ${unsure(thisEdition, 'keep')}`
					: m.reader_image_not_kept({ page: p }),
				detail:
					answer?.status === 502
						? m.reader_image_source_did_not_send()
						: answer?.status === 403
							? m.reader_image_incognito_makes_none()
							: lost
								? noAnswer(thisEdition)
								: refusedIt(thisEdition),
				action:
					answer?.status === 403
						? null
						: { label: m.reader_image_try_again(), run: () => void keep(entry, page, pageEnd) }
			},
			10_000
		);
	}

	const pageName = (page: number, pageEnd: number | null) =>
		pageEnd === null
			? m.reader_image_page({ page: String(page + 1) })
			: m.reader_image_page_range({ from: String(page + 1), to: String(pageEnd + 1) });

	/**
	 * Waits on the device for the next connection. `false`: it may not, and the
	 * press keeps its old band. The same rule as the device's other write
	 * (doc/OFFLINE.md, "Never cached"): a hidden series or reveal leaves nothing.
	 */
	async function waitOnDevice(key: string, entry: number, page: number, pageEnd: number | null) {
		if (data.series.hidden || data.reveal) return false;
		const queued = await queueHighlight({
			key,
			url: resolve('/api/highlights/pages'),
			body: { entry, page, pageEnd, rtl: mode === 'rtl' },
			entry,
			label: pageName(page, pageEnd)
		});
		if (queued) showWaiting(key, page, pageEnd);
		return queued;
	}

	/** The band while a page waits: what it is, and the one way to take it back. */
	function showWaiting(key: string, page: number, pageEnd: number | null) {
		showHlBand(
			{
				title: m.reader_image_waiting_to_send(),
				detail: m.reader_image_at_next_connection({ page: pageName(page, pageEnd) }),
				action: {
					label: m.reader_image_dont_send(),
					run: () => {
						hlBand = null;
						void takeBackHighlight(key);
					}
				}
			},
			10_000
		);
	}

	function tellRefused(refused: QueuedHighlight[]) {
		const [first] = refused;
		showHlBand(
			{
				title:
					refused.length === 1
						? m.reader_image_not_kept({ page: first.label })
						: m.reader_image_pages_not_kept({ n: num(refused.length) }),
				detail: refusedDetail(first.refused!),
				action: {
					label: m.reader_image_dismiss(),
					run: () => {
						hlBand = null;
						void dismissRefused(refused.map((r) => r.key));
					}
				}
			},
			30_000
		);
	}

	async function refreshWaiting() {
		waitingKeys = (await waitingHighlights()).filter((i) => !isQuoteKey(i.key)).map((i) => i.key);
	}
	async function tellWhatWasRefused() {
		// A page's only: a quote refused is the text reader's to tell.
		const refused = (await refusedHighlights()).filter((i) => !isQuoteKey(i.key));
		if (refused.length) tellRefused(refused);
	}
	// What waits is the device's, not this page's: it is read on opening, and a
	// send started by the layout (+layout.svelte) tells this reader what it made.
	// A refusal is told on opening and when a pass refuses something new, not on
	// every change, or the retry's next tick would take DON'T SEND off the screen.
	onMount(() => {
		void refreshWaiting();
		void tellWhatWasRefused();
		return onQueueChange(({ sent, refused }) => {
			for (const { item, answer } of sent) {
				if (isQuoteKey(item.key)) continue;
				const made = (answer as { highlight?: KeptPage } | null)?.highlight;
				if (made) addKept(item.entry, made);
			}
			void refreshWaiting();
			if (refused.length) void tellWhatWasRefused();
		});
	});

	/**
	 * The open sheet's note sender, bound to its highlight when the sheet opens:
	 * the sheet sends what wasn't saved as it goes (BACK, a chapter opening),
	 * when `hlOpen` is already null.
	 */
	const noteFor =
		(o: NonNullable<typeof hlOpen>) =>
		(note: string, { keepalive }: { keepalive: boolean }) =>
			noteKept(o, note, keepalive);
	async function noteKept(
		o: NonNullable<typeof hlOpen>,
		note: string,
		keepalive: boolean
	): Promise<boolean> {
		try {
			const r = await fetch(resolve('/api/highlights/[id]', { id: String(o.kept.id) }), {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ note }),
				keepalive
			});
			if (!r.ok) return false;
		} catch {
			return false;
		}
		const k = { ...o.kept, note: note.trim() };
		changeKept(o.entry, (list) => list.map((x) => (x.id === k.id ? k : x)));
		return true;
	}
	async function deleteKept() {
		const o = hlOpen;
		if (!o) return;
		hlOpen = null;
		const url = resolve('/api/highlights/[id]', { id: String(o.kept.id) });
		const ok = await fetch(url, { method: 'DELETE' }).then(
			(r) => r.ok,
			() => false
		);
		if (!ok) {
			showHlBand({
				title: unsure(thisEdition, 'delete'),
				detail: noAnswer(thisEdition),
				action: null
			});
			return;
		}
		changeKept(o.entry, (list) => list.filter((x) => x.id !== o.kept.id));
		// HIGHLIGHT DELETED · UNDO, as a quote's: the row waits on the workstation.
		showHlBand(
			{
				title: m.reader_image_highlight_deleted(),
				detail: o.entryName.toUpperCase(),
				action: {
					label: m.reader_image_undo(),
					run: async () => {
						hlBand = null;
						const back = await fetch(url, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ undo: true })
						}).then(
							(r) => (r.ok ? 'back' : r.status === 404 ? 'gone' : 'failed'),
							() => 'failed'
						);
						// 404: nothing set aside to put back. The page was kept again since
						// (keepPage brought this same row back), so the list already holds it.
						if (back === 'back')
							changeKept(o.entry, (list) =>
								[...list.filter((x) => x.id !== o.kept.id), o.kept].sort(
									(a, b) => a.page - b.page || a.id - b.id
								)
							);
						else if (back === 'failed')
							showHlBand({
								title: unsure(thisEdition, 'undo'),
								detail: noAnswer(thisEdition),
								action: null
							});
					}
				}
			},
			10_000
		);
	}
	/** The page menu's row: what is kept on the pressed page, if anything. */
	const menuKept = $derived(
		menu ? (keptOf(menu.entry).find((k) => pagesOf(k).includes(menu!.page)) ?? null) : null
	);

	// The band goes on the next turn or scroll, or when the controls open.
	$effect(() => {
		void at;
		void chrome;
		untrack(() => {
			if (coverBand && chrome) coverBand = null;
		});
	});
	let bandAt = -1;
	$effect(() => {
		const a = at;
		untrack(() => {
			if (coverBand && bandAt !== -1 && a !== bandAt) coverBand = null;
			bandAt = a;
		});
	});

	// ---- touch -----------------------------------------------------------------------------
	let down: { x: number; y: number } | null = null;
	let dragging = false;
	/** The press's own pointer: a second finger cancels it (src/lib/reader/pointer.ts). */
	const finger = new OnePointer();
	function pointerdown(e: PointerEvent) {
		// The first touch has learned the zones; it still does what it does.
		zones = false;
		const which = finger.down(e);
		if (which === 'cancel') return dropPress();
		if (which === 'ignore') return;
		down = { x: e.clientX, y: e.clientY };
		dragging = false;
		startPress(e);
	}
	/**
	 * The page follows a sideways drag. Not under FIT HEIGHT, where the browser
	 * pans the page sideways itself, nor with reduced motion.
	 */
	function pointermove(e: PointerEvent) {
		if (!finger.owns(e)) return;
		if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) cancelPress();
		// A zoomed page pans under a drag rather than turning (edges and keys still turn).
		// Not while a turn is under way either, slide or not: a scrub that
		// cut a slide short leaves the turn's tail to come, which zeroes the
		// offset, and a drag begun meanwhile snapped back to nothing. The text
		// reader refuses a drag while turning for the same reason.
		if (!down || animating || turning || fit === 'height' || zoom > 1 || reduceMotion.current)
			return;
		const dx = e.clientX - down.x;
		const dy = e.clientY - down.y;
		if (!dragging && !dragStarts(dx, dy)) return;
		// A drag is not a hold. It starts at 8 px and the hold gives up only past
		// 10, so a drag that paused in between opened the page menu over a page
		// pulled aside, and the menu took the second finger that should drop it.
		if (!dragging) cancelPress();
		dragging = true;
		const side: -1 | 1 = dx < 0 ? 1 : -1;
		peek = side;
		// Nothing more that way in this chapter: it gives, but only a little.
		drag = after(dirAt(side)) ? dx : dx * EDGE_GIVE;
	}
	function pointercancel(e: PointerEvent) {
		if (finger.owns(e)) dropPress();
	}
	/** The press ends without a tap or a turn: a drag goes back into place. */
	function dropPress() {
		finger.end();
		cancelPress();
		down = null;
		if (dragging) void settleBack();
		dragging = false;
	}
	/** A right click turns back (mouseAction), so the page never opens the browser's menu. */
	function contextmenu(e: MouseEvent) {
		if (mode !== 'vertical' || menu || pressed) e.preventDefault();
	}

	// ---- the remote's way in: OK held, or MENU -----------------
	// The reader keeps every arrow -- ← → turn pages, ↑ ↓ scroll -- so the focus
	// layer is opted out here. The page menu is the one dialog it forces back in
	// (PageMenu's own scope), and OK is the page's own key: a short press shows
	// the chrome, a hold asks what this page can become.
	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	/** The hold opened the menu: the release belongs to it, not to the chrome. */
	let held = false;

	/** The keys that turn or scroll a page: the reader's own while its chrome is hidden. */
	const TURNS = new Set([
		'ArrowLeft',
		'ArrowRight',
		'ArrowUp',
		'ArrowDown',
		' ',
		'PageUp',
		'PageDown'
	]);

	/**
	 * The menu for the page in the middle of the screen, so a remote never has
	 * to point at one: in a spread it is the right-hand page, the one a turn
	 * leaves behind (in R->L, the next turn's).
	 */
	function menuHere() {
		if (lookup || sheet || menu || !data.manifest) return;
		let best: HTMLElement | null = null;
		let distance = Infinity;
		for (const el of document.querySelectorAll<HTMLElement>('[data-page]')) {
			if (el.closest('[aria-hidden="true"]')) continue;
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.bottom <= 0 || r.top >= innerHeight) continue;
			const d =
				Math.abs(r.left + r.width / 2 - innerWidth / 2) +
				Math.abs(r.top + r.height / 2 - innerHeight / 2);
			if (d < distance) {
				best = el;
				distance = d;
			}
		}
		if (!best) return;
		const r = best.getBoundingClientRect();
		const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
		const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
		openMenu(x, y);
		// No pointer preceded it, so nothing follows to swallow.
		pressed = false;
	}

	function holdKeys(e: KeyboardEvent) {
		if (e.key === 'ContextMenu') {
			e.preventDefault();
			menuHere();
			return true;
		}
		if (e.key !== 'Enter' || e.defaultPrevented) return false;
		// Enter on a focused control is the control's own press (a keyboard's
		// Tab reaches the chrome's cells): taking it would cancel the press.
		if (takesEnter(e.target)) return true;
		e.preventDefault();
		if (e.repeat) return true;
		held = false;
		clearTimeout(holdTimer);
		holdTimer = setTimeout(() => {
			holdTimer = undefined;
			held = true;
			menuHere();
		}, HOLD_MS);
		return true;
	}

	function releaseKeys(e: KeyboardEvent) {
		if (e.key !== 'Enter') {
			if (e.key === heldKey) endHold();
			return;
		}
		clearTimeout(holdTimer);
		holdTimer = undefined;
		if (held) {
			held = false;
			return;
		}
		if (lookup || sheet || menu) return;
		showChrome();
	}

	/**
	 * OK brings the chrome up, and on a TV puts the pad on its scrubber, so the
	 * next ↓ reaches the chapters and READING rather than doing nothing.
	 */
	async function showChrome() {
		chrome = true;
		if (!tvScreen.current) return;
		await tick();
		root?.querySelector<HTMLElement>('footer [data-focus-start]')?.focus();
	}

	// BACK: what is open first, then the chrome, then the series. The
	// layer hands it here because this screen reads its own keys.
	$effect(() =>
		registerBack(() => {
			if (hlOpen) {
				hlOpen = null;
				return true;
			}
			if (choices) {
				choices = null;
				return true;
			}
			if (menu) {
				menu = null;
				return true;
			}
			if (sheet) {
				sheet = false;
				return true;
			}
			// The lookup panel closes itself on Escape, and stays open on BACK.
			if (lookup) return false;
			// The first-visit tap-zone hint is not something a remote opened; the
			// reader's own first key clears it.
			if (chrome) {
				chrome = false;
				return true;
			}
			return false;
		})
	);
	function pointerup(e: PointerEvent) {
		if (!finger.owns(e)) return;
		finger.end();
		cancelPress();
		if (pressed) {
			// The press opened the page menu; lifting the finger is part of it.
			pressed = false;
			down = null;
			dragging = false;
			return;
		}
		if (!down) return;
		// A link or button on the end page is its own; the page doesn't turn under it.
		if ((e.target as Element | null)?.closest?.(END_PAGE_CONTROLS)) {
			down = null;
			return;
		}
		const dx = e.clientX - down.x;
		const dy = e.clientY - down.y;
		down = null;
		const swipe = zoom > 1 ? null : swipeAction(dx, dy, mode);
		const dragged = dragging;
		dragging = false;
		if (swipe && swipe !== 'chrome') {
			chrome = false;
			return void turn(swipe);
		}
		if (dragged) return void settleBack();
		if (Math.hypot(dx, dy) > 10) return;
		// A text block, touched or clicked (not the right or middle button).
		if ((e.pointerType !== 'mouse' || e.button === 0) && tapBlocks(e.clientX, e.clientY)) return;
		const action =
			(e.pointerType === 'mouse' ? mouseAction(e.button, mode) : null) ??
			tapAction(e.clientX, window.innerWidth, mode);
		// The middle, by finger: the controls after a moment, or a double tap's zoom.
		if (action === 'chrome' && e.pointerType !== 'mouse') return middleTap(e.clientX, e.clientY);
		settleTap();
		// With the controls up, a tap on the page only puts them away.
		if (chrome) {
			chrome = false;
			return;
		}
		if (action === 'chrome') chrome = true;
		else void turn(action);
	}

	// ---- the mouse at the window's edge ------------------------------------------------------
	/** The controls came up because the pointer reached an edge: they go when it leaves. */
	let byHover = false;
	/**
	 * CURSOR: with the option on, the cursor goes after three
	 * seconds without the mouse moving, and a move or a press brings it back at
	 * once. Keys and the wheel do not, so reading by arrows stays clean. It
	 * never hides while the bars, the sheet, the page menu, the lookup or the
	 * end page is open: the reader is about to click something.
	 */
	const pointerFine = new MediaQuery('(pointer: fine)', false);
	let cursorOn = $state(false);
	let idle = $state(false);
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	function wakeCursor() {
		idle = false;
		clearTimeout(idleTimer);
		if (!cursorOn || !pointerFine.current) return;
		if (chrome || sheet || lookup || menu || atEnd) return;
		idleTimer = setTimeout(() => (idle = true), CURSOR_IDLE_MS);
	}
	// Everything that opens over the reader, and the option itself, decides
	// whether the mouse may rest: each change shows it and starts over.
	$effect(() => {
		void chrome;
		void sheet;
		void lookup;
		void menu;
		void atEnd;
		void cursorOn;
		void pointerFine.current;
		untrack(wakeCursor);
	});
	function setCursor(on: boolean) {
		cursorOn = on;
		store('cursor', on);
	}
	function hover(e: PointerEvent) {
		if (e.pointerType === 'mouse') wakeCursor();
		if (e.pointerType !== 'mouse' || e.buttons !== 0 || sheet || lookup || !data.manifest) return;
		// A band with its UNDO stands where the controls would come up, and goes when
		// they do: the mouse on its way to press it must not be what takes it away.
		if (coverBand && e.clientY > innerHeight - HOVER_EDGE) return;
		const overBars = !!(e.target as Element | null)?.closest?.('[data-reader-bar]');
		const overEnd = !!(e.target as Element | null)?.closest?.('[data-end-page]');
		const act = hoverAction(e.clientY, innerHeight, { shown: chrome, byHover, overBars, overEnd });
		if (act === 'show') {
			chrome = true;
			byHover = true;
		} else if (act === 'hide') chrome = false;
	}
	// Opened or closed any other way, they're no longer the pointer's.
	$effect(() => {
		if (!chrome) byHover = false;
	});

	function keydown(e: KeyboardEvent) {
		zones = false;
		// The lookup, or the page menu, has the keyboard: Escape closes it (their own).
		if (lookup || menu || hlOpen || choices || endSheetOpen()) return;
		if (sheet) {
			if (e.key === 'Escape') sheet = false;
			return;
		}
		// H keeps the page on screen, as the cell does.
		if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey && !atEnd) {
			e.preventDefault();
			return pressHighlight();
		}
		if (holdKeys(e)) return;
		// The layer's BACK step hides the chrome first; Escape itself is the
		// keyboard's toggle, and brings it up when nothing was open (doc/READER.md).
		if (e.key === 'Escape') {
			if (chrome) chrome = false;
			else void showChrome();
		}
		if (e.key === '+' || e.key === '=') return setZoom(stepZoom(zoom, 1));
		if (e.key === '-') return setZoom(stepZoom(zoom, -1));
		if (e.key === '0') return setZoom(resetZoom(zoom, kept));
		// On a TV with the chrome up the pad owns the arrows and the page-turn
		// keys: an arrow moves among the chrome's cells, and BACK hides
		// it before any of them is the reader's again.
		// An arrow that found no cell is not the browser's either: on a strip
		// its own scroll moved the chapter 40px under the chrome. Space
		// is left alone: on a focused cell it presses it.
		if (tvScreen.current && chrome && TURNS.has(e.key)) {
			if (e.key !== ' ') e.preventDefault();
			return;
		}
		if (mode === 'vertical') {
			// A screen at a time, not the browser's few lines, at any zoom:
			// the strip scrolls the window, so a screen is the window's height.
			const arrow = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
			// Ctrl + ↑ / ↓ nudges, to read a panel the screen cut without the mouse.
			if (arrow && e.ctrlKey) {
				e.preventDefault();
				return moveKey(e, NUDGE * arrow, GLIDE_NUDGE);
			}
			// ← / → nudge too, with one hand and no modifier: reading on is
			// to the right, as in a paged L→R reader. Ctrl + ← / → add nothing.
			// Zoomed wider than the screen they pan the strip sideways instead,
			// the one way a keyboard has to reach its sides; the browser did that
			// only once a click had put its keyboard in the lane.
			const side = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
			if (side && !e.ctrlKey && !e.altKey && !e.metaKey) {
				e.preventDefault();
				const lane = wideLane();
				if (lane)
					return lane.scrollBy({
						left: NUDGE * side,
						behavior: reducedMotion() ? 'instant' : 'smooth'
					});
				return moveKey(e, NUDGE * side, GLIDE_NUDGE);
			}
			const down = arrow === 1 || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey);
			const up = arrow === -1 || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey);
			if (down || up) {
				e.preventDefault();
				const step = screenStep(innerHeight);
				if (up) return moveKey(e, -step, GLIDE_SCREEN);
				// A page still loading at a guessed size is not stepped over:
				// the step stops with it at the top of the screen. ↑
				// goes back over pages already read, so it is free. A held
				// key's repeats come here too: a stop ends the hold where the
				// strip is, then glides the rest of the way to that page's top.
				const by = stripStep(reducedMotion() ? scrollY : smooth.aim, step);
				if (by === step) return moveKey(e, step, GLIDE_SCREEN);
				if (e.repeat || by === 0) {
					endHold(true);
					const rest = stripStep(scrollY, step);
					if (rest > 0 && rest < step) move(rest, GLIDE_SCREEN);
					return;
				}
				moveKey(e, by, GLIDE_SCREEN);
			}
			return;
		}
		// ↑ / ↓ scroll the page on screen when it is taller than the screen (a
		// zoom, or fit width): it scrolls in its own box, which the browser's
		// arrows never reach with the keyboard on the page. A screen at a time
		// as on the strip, Ctrl a nudge; the end of the page is not a turn.
		const vert = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
		if (vert) {
			const page = shownScreen();
			if (page && page.scrollHeight > page.clientHeight + 1) {
				e.preventDefault();
				page.scrollBy({
					top: (e.ctrlKey ? NUDGE : screenStep(page.clientHeight)) * vert,
					behavior: reducedMotion() || e.repeat ? 'instant' : 'smooth'
				});
			}
			return;
		}
		const left = e.key === 'ArrowLeft';
		const right = e.key === 'ArrowRight';
		if (left || right) {
			e.preventDefault();
			// Arrows are spatial: in R->L, left is forward.
			void turn(left === (mode === 'rtl') ? 'next' : 'prev');
		} else if (e.key === ' ' || e.key === 'PageDown') {
			e.preventDefault();
			void turn('next');
		} else if (e.key === 'PageUp') {
			e.preventDefault();
			void turn('prev');
		}
	}

	// ---- the screen stays awake while a page is showing -------------------------------
	onMount(() => {
		let lock: { release(): Promise<void> } | null = null;
		const wake = async () => {
			try {
				lock =
					(await (
						navigator as Navigator & {
							wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> };
						}
					).wakeLock?.request('screen')) ?? null;
			} catch {
				// Not allowed (no secure context, battery saver): the screen may sleep.
			}
		};
		const visible = () => {
			// A page going away can take the keyup with it: the strip must not
			// keep scrolling behind another window, nor jump on the way
			// back (`endHold`).
			if (document.visibilityState !== 'visible') return endHold(true);
			clock.resume(Date.now());
			void wake();
		};
		void wake();
		document.addEventListener('visibilitychange', visible);
		// With the place in the page, like the close on a navigation: a close
		// without one clears it, and a document left (a link opened anew, the
		// tab closed) sends this one after that.
		const leave = () => send('close', group[0], true, placeNow(group[0]));
		addEventListener('pagehide', leave);
		return () => {
			document.removeEventListener('visibilitychange', visible);
			removeEventListener('pagehide', leave);
			void lock?.release().catch(() => undefined);
		};
	});

	// ---- what the chrome says -----------------------------------------------------------
	const seriesHref = $derived(resolve('/series/[id]', { id: String(data.series.id) }));
	const workHref = $derived(data.work ? resolve('/work/[id]', { id: String(data.work.id) }) : '');
	/** A browsing record's ADD, where its rating is asked: the top bar's own link. */
	const recordAddHref = $derived(
		data.record ? `${resolve('/downloads/source/[id]', { id: data.record })}?/add` : null
	);
	const unitOf = (k: Kind) => unitWord(unitLabel(k));
	const moveHref = $derived(resolve('/series/[id]/move', { id: String(data.series.id) }));
	const libraryHref = resolve('/');
	const wordsHref = $derived(`${resolve('/words')}?series=${data.series.id}`);
	const meta = $derived(
		metaLine({
			kind: data.series.kind,
			entry: data.entry.name,
			count: data.series.count,
			page: atEnd ? m.reader_image_end() : pageLabel(group, pages.length),
			incognito: data.incognito || !saved,
			single: data.series.single,
			online: !!data.manifest?.online,
			record: !!data.record
		})
	);
	const position = $derived(
		m.reader_image_of({ n: num(data.entry.index + 1), total: num(data.series.count) })
	);
	const title = $derived(
		data.series.books
			? `${data.series.title} · ${data.entry.title || data.entry.name}`
			: data.series.title
	);
	/** "DOUJIN · EN · P. 13 OF 29": a folded book says which language this is. */
	const metaShown = $derived(here ? meta.replace(/^([^·]+) · /, `$1 · ${here.code} · `) : meta);
	// In R->L the first page sits on the right of a spread.
</script>

<svelte:head><title>{data.series.title} · {data.entry.name}</title></svelte:head>
<svelte:window
	onkeydown={keydown}
	onkeyup={releaseKeys}
	onblur={() => endHold()}
	onpointermove={hover}
	onmousedown={wakeCursor}
/>

<!-- The opt-out is lifted on a TV while the page menu or a highlight's sheet is
     open: both are drawn inside the reader, and the focus layer counts
     nothing under data-focus-off as a stop, so MENU's rows were never the pad's.
     H is the reader's whenever its keydown reads it, so a keyboard's h on a TV's
     chrome keeps the page rather than moving left (doc/FOCUS.md, "h j k l"). -->
<div
	class="reader"
	class:vertical={mode === 'vertical'}
	class:incognito={data.incognito}
	class:cursor-idle={idle}
	bind:this={root}
	data-focus-off={!atEnd && !(tvScreen.current && (chrome || menu || hlOpen)) ? '' : undefined}
	data-focus-keeps={!atEnd && !(lookup || menu || hlOpen || choices || sheet) ? 'h' : undefined}
>
	{#if !data.manifest}
		<div class="missing">
			<div class="mt">{m.reader_image_not_downloaded({ name: data.entry.name })}</div>
			<div class="md">{m.reader_image_not_downloaded_why()}</div>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
			<a href={seriesHref} use:backLink={{ back: m.name_back() }}
				>← <span data-back-word>{m.links_back_series()}</span></a
			>
		</div>
	{:else if mode === 'vertical'}
		{#key stripSession}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="lane-lift"
				style:transform={lift ? `translateY(${-lift}px)` : undefined}
				onpointerdown={(e) => {
					// A pinch's second finger is no long press.
					const which = finger.down(e);
					if (which === 'cancel') return dropPress();
					if (which === 'ignore') return;
					down = { x: e.clientX, y: e.clientY };
					startPress(e);
				}}
				onpointermove={(e) => {
					if (!finger.owns(e)) return;
					if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) cancelPress();
				}}
				onpointerup={(e) => {
					if (!finger.owns(e)) return;
					finger.end();
					cancelPress();
					down = null;
				}}
				onpointercancel={(e) => {
					if (finger.owns(e)) dropPress();
				}}
				oncontextmenu={(e) => (menu || pressed) && e.preventDefault()}
			>
				<Strip
					bind:this={stripView}
					chapters={strip}
					{sides}
					{zoom}
					outline={chrome && hlCell ? { entry: data.entry.id, index: at } : null}
					src={(c, i) => pageSrc(c.id, c.version, i)}
					eager={stripEager(strip, data.entry.id, at)}
					shape={(c, i, p) => shaped(c.id, i, p)}
					onshape={(c, i, w, h) => learnShape(c.id, i, w, h)}
					hold={heldPlace}
					onpage={stripPage}
					onend={(id) => id === data.entry.id && markFinished()}
					ontap={(e) => {
						// The click after a long press belongs to the page menu.
						if (pressed) {
							pressed = false;
							return;
						}
						if (!tapBlocks(e.clientX, e.clientY)) middleTap(e.clientX, e.clientY);
					}}
					rings={ringsOn}
					stopNext={stopAtEnd && data.next ? data.next : null}
					stopPrev={stopAtEnd && data.prev ? data.prev : null}
					padGuard={tvScreen.current && chrome}
					ongo={(id) => goto(resolve('/read/[entry]', { entry: String(id) }))}
				/>
			</div>
		{/key}
		{#if !data.next?.available}
			<!-- Out of the pad's reach while a TV's chrome is up and it is off screen. -->
			<div use:skipOffscreen={tvScreen.current && chrome}>
				<EndPage
					variant={endVariant}
					entryName={data.entry.name}
					{position}
					kind={kindName(data.series.kind)}
					seriesTitle={data.series.title}
					next={data.next}
					{nextCached}
					{rating}
					{favourite}
					{ratingUnsaved}
					{ratingWaits}
					{favUnsaved}
					incognito={data.incognito}
					mode="ltr"
					lastPage={pageLabel([pages.length - 1], pages.length)}
					{seriesHref}
					{moveHref}
					stale={data.series.stale}
					{libraryHref}
					onrate={rate}
					onfav={toggleFav}
					onback={() => undefined}
					words={text?.entry === data.entry.id ? text.lookedUp : 0}
					{wordsHref}
					nextOcr={data.next?.ocr ?? false}
					work={data.work}
					{workHref}
					unit={unitOf(data.series.kind)}
					inLibrary={!data.record}
					deleteAsk={data.deleteAsk}
					seriesHidden={data.series.hidden}
					addHref={recordAddHref}
				/>
			</div>
		{/if}
	{:else if atEnd}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="stage"
			onpointerdown={pointerdown}
			onpointerup={pointerup}
			oncontextmenu={contextmenu}
		>
			<EndPage
				variant={endVariant}
				entryName={data.entry.name}
				{position}
				kind={kindName(data.series.kind)}
				seriesTitle={data.series.title}
				next={data.next}
				{nextCached}
				{rating}
				{favourite}
				{ratingUnsaved}
				{ratingWaits}
				{favUnsaved}
				incognito={data.incognito}
				{mode}
				lastPage={pageLabel([pages.length - 1], pages.length)}
				{seriesHref}
				{moveHref}
				stale={data.series.stale}
				{libraryHref}
				onrate={rate}
				onfav={toggleFav}
				onback={() => (atEnd = false)}
				words={text?.entry === data.entry.id ? text.lookedUp : 0}
				{wordsHref}
				nextOcr={data.next?.ocr ?? false}
				work={data.work}
				{workHref}
				unit={unitOf(data.series.kind)}
				inLibrary={!data.record}
				deleteAsk={data.deleteAsk}
				seriesHidden={data.series.hidden}
				addHref={recordAddHref}
			/>
		</div>
	{:else}
		<!-- Taps and swipes are read here; the keyboard has its own path above. -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="stage fit-{fit}"
			class:zoomed={zoom > 1}
			style:--zoom={zoom}
			style:transform={lift ? `translateY(${-lift}px)` : undefined}
			onpointerdown={pointerdown}
			onpointermove={pointermove}
			onpointerup={pointerup}
			onpointercancel={pointercancel}
			oncontextmenu={contextmenu}
		>
			<div
				class="track"
				class:animating
				style:transform="translateX({slideTo ?? `${drag}px`})"
				style:--turn-ms="{TURN_MS}ms"
				style:--turn-ease={TURN_EASE}
			>
				{#each screens as sc (sc.key)}
					<div
						class="screen fit-{fit}"
						class:zoomed={zoomOf(sc.pages) > 1}
						class:shrunk={zoomOf(sc.pages) < 1}
						style:--zoom={zoomOf(sc.pages)}
						use:startAtTop
						style:transform={sc.pos === 0 ? undefined : `translateX(${sc.pos * 100}%)`}
						aria-hidden={sc.pos === 0 ? undefined : 'true'}
					>
						{#each sc.pages as i, k (src(i))}
							{@const shown = shownPage(i)}
							<PageImage
								src={shown.src}
								refused={shown.refused}
								onretry={data.manifest?.online ? () => onlineHeld.retry(src(i)) : undefined}
								number={i + 1}
								chapter={i === 0 ? data.entry.name : ''}
								w={shaped(data.entry.id, i, pages[i]).w}
								h={shaped(data.entry.id, i, pages[i]).h}
								{fit}
								share={sc.pages.length}
								side={sc.pages.length === 1 ? 'center' : k === 0 ? 'left' : 'right'}
								half={sc.split ? halfSide(sc.half) : null}
								rotate={sc.pages.length === 1 && treatment(i) === 'rotate'}
								inset={insetOf(i)}
								online={!!data.manifest?.online}
								onshape={(w, h) => learnShape(data.entry.id, i, w, h)}
								rings={sc.pos === 0 ? ringsOn(data.entry.id, i) : []}
								rule={ruled.has(i) && zoom <= 1
									? ruleSide(
											sc.pages.length === 1 ? 'center' : k === 0 ? 'left' : 'right',
											mode === 'rtl'
										)
									: null}
							/>
						{/each}
					</div>
				{/each}
			</div>
		</div>
	{/if}

	{#if data.incognito}<div class="dashed" aria-hidden="true"></div>{/if}
	{#if dim > 0}<div class="dim" style:opacity={dim} aria-hidden="true"></div>{/if}

	{#if menu}
		<ReaderPageMenu
			highlight={data.record
				? null
				: {
						kept: !!menuKept,
						incognito: data.incognito,
						// What `waitOnDevice` allows: offline, the press waits rather than fails.
						waits: !data.series.hidden && !data.reveal
					}}
			onhighlight={() => {
				const m = menu;
				// Read before the menu goes: what is kept is derived from it.
				const k = menuKept;
				if (!m) return;
				menu = null;
				if (k) return openKept(m.entry, k);
				void keep(m.entry, m.page, null);
			}}
			page={menu.page}
			pages={menu.pages}
			rect={menu.rect}
			title={menu.title}
			meta={menu.meta}
			preview={menu.preview}
			rows={menuRowsNow}
			offline={offline.serverOut || (!offline.online && !onDisk(menu.entry))}
			onchoose={choose}
			onclose={() => (menu = null)}
		/>
	{/if}

	{#if hlOpen}
		<HighlightSheet
			kept={hlOpen.kept}
			entryName={hlOpen.entryName}
			offline={offline.serverOut}
			onnote={noteFor(hlOpen)}
			ondelete={() => void deleteKept()}
			onclose={() => (hlOpen = null)}
		/>
	{/if}

	{#if hlBand}
		<div class="cover-band hl-band" role="status">
			<div class="cb-text">
				<div class="cb-t">{hlBand.title}</div>
				<div class="cb-d">{hlBand.detail}</div>
			</div>
			{#if hlBand.action}
				{@const act = hlBand.action}
				<button
					type="button"
					onpointerdown={(e) => e.stopPropagation()}
					onpointerup={(e) => e.stopPropagation()}
					onclick={(e) => {
						e.stopPropagation();
						act.run();
					}}>{act.label}</button
				>
			{/if}
		</div>
	{/if}

	{#if coverBand}
		<div class="cover-band" role="status">
			<div class="cb-text">
				<div class="cb-t">{coverBand.title}</div>
				<div class="cb-d">{coverBand.detail}</div>
			</div>
			<button
				type="button"
				onpointerdown={(e) => e.stopPropagation()}
				onpointerup={(e) => e.stopPropagation()}
				onclick={(e) => {
					e.stopPropagation();
					void undoCover();
				}}>{m.reader_image_undo()}</button
			>
		</div>
	{/if}

	{#if lookup && ocrPack}
		<LookupPanel
			pack={ocrPack}
			text={lookup.block.lines.join('')}
			context={lookupContext}
			placement={lookup.place}
			incognito={data.incognito}
			seriesId={data.series.id}
			entryId={lookup.entry}
			place={m.reader_image_page({ page: String(lookup.page + 1) })}
			other={otherEdition && here
				? {
						label: m.reader_image_other_edition({
							code: otherEdition.code,
							page: String(between(here, otherEdition, lookup.page).page + 1)
						}),
						go: () => switchTo(otherEdition.entryId, lookup!.page)
					}
				: null}
			onclose={() => (lookup = null)}
			onnottext={notText}
		/>
	{/if}

	{#if dropped}
		<div class="dropped" role="status">
			<span>{m.reader_image_not_text({ block: String(dropped.index + 1) })}</span>
			<button
				type="button"
				onpointerdown={(e) => e.stopPropagation()}
				onpointerup={(e) => e.stopPropagation()}
				onclick={(e) => {
					e.stopPropagation();
					void undoNotText();
				}}>{m.reader_image_undo()}</button
			>
		</div>
	{/if}

	{#if switched && switched.at === at && !atEnd}
		<!-- After a language switch (Editions 2b, 2c): where it landed, until the next turn. -->
		<div class="switched" class:under={chrome} role="status">
			<div class="sw-main" class:miss={switched.miss}>
				<span class="long">{switched.main}</span><span class="short">{switched.short}</span>
			</div>
			<div class="sw-detail">
				<span class="long">{switched.detail}</span><span class="short"
					>{switched.miss ? switched.detail : m.reader_image_switch_until()}</span
				>
			</div>
		</div>
	{/if}

	<!-- Temporary: measuring a phone's flicks, with ?fling on the address (FlingMeter). -->
	{#if flingMeter && mode === 'vertical'}<FlingMeter />{/if}
	{#if toTopOn && mode === 'vertical' && at > 0 && !chrome && !sheet && !menu && !lookup}
		<!-- TO THE TOP: the Index idiom's square cell, not a floating circle. -->
		<button
			type="button"
			class="to-top appear"
			out:leave
			aria-label={m.reader_image_to_top()}
			onclick={() => {
				const first = document.querySelector(`[data-entry="${data.entry.id}"][data-index="0"]`);
				if (first) move(first.getBoundingClientRect().top, GLIDE_SCREEN);
			}}>↑</button
		>
	{/if}

	{#if zones && mode !== 'vertical' && !chrome && !sheet && !menu}
		<!-- The tap zones (doc/READER.md, "Tap zones"): drawn, never in the way of the tap they explain. -->
		<div
			class="zones appear"
			out:leave
			role="status"
			aria-label={m.reader_image_tap_zones()}
			style:--edge="{EDGE * 100}%"
		>
			<!-- Short words, the arrow above: a phone's edge is 16% of 390 px. -->
			<div class="zone edge">
				<span class="chip"
					><span class="ar">←</span>{mode === 'rtl'
						? m.reader_image_zone_next()
						: m.reader_image_zone_back()}</span
				>
			</div>
			<div class="zone mid">
				<span class="chip"
					><span>{m.reader_image_zone_controls()}</span><span class="or"
						>{m.reader_image_zone_swipe()}</span
					></span
				>
			</div>
			<div class="zone edge">
				<span class="chip"
					><span class="ar">→</span>{mode === 'rtl'
						? m.reader_image_zone_back()
						: m.reader_image_zone_next()}</span
				>
			</div>
		</div>
	{/if}

	{#if chrome && data.manifest}
		<Chrome
			{atEnd}
			{noText}
			{title}
			meta={metaShown}
			languages={editions && here
				? editions.list.map((e) => ({ code: e.code, on: e === here, entryId: e.entryId }))
				: []}
			onlanguage={(id) => switchTo(id)}
			backHref={seriesHref}
			incognito={data.incognito}
			{rating}
			{favourite}
			{favUnsaved}
			mode={mode === 'vertical' ? 'ltr' : mode}
			page={group[0]}
			total={pages.length}
			prev={data.prev?.name ?? null}
			next={data.next?.name ?? null}
			settings={settingsLabel(mode, fit, useSpreads)}
			shift={useSpreads}
			onfav={toggleFav}
			onsheet={() => (sheet = true)}
			addHref={data.record
				? `${resolve('/downloads/source/[id]', { id: data.record })}?/add`
				: null}
			onscrub={(p) => (mode === 'vertical' ? scrubStrip(p) : go(p))}
			onchapter={chapter}
			onshift={() => (shift = !shift)}
			highlight={hlCell}
			{ticks}
			onhighlight={pressHighlight}
			{choices}
			onchoice={chooseSpread}
			onchoicesclose={() => (choices = null)}
		/>
	{/if}

	{#if sheet}
		<ReadingSheet
			{mode}
			{seriesMode}
			{seriesModeUnsaved}
			{fit}
			spreads={spreadsOn}
			{sides}
			{wide}
			{crop}
			landscape={landscape.current}
			{dim}
			{rating}
			{ratingUnsaved}
			{ratingWaits}
			blocks={ocrPack ? blocksShown : null}
			onblocks={(b) => {
				blocksShown = b;
				store('blocks', b);
			}}
			onmode={(m) => (mode = m)}
			onremember={remember}
			onfit={(f) => {
				fit = f;
				store('fit', f);
			}}
			onspreads={(on) => {
				spreadsOn = on;
				store('spreads', on);
			}}
			oncrop={(on) => {
				crop = on;
				store('crop', on);
			}}
			onwide={(w) => {
				wide = w;
				half = 0;
				store('wide', w);
			}}
			onsides={(n) => {
				sides = n;
				store('sides', n);
			}}
			ondim={(d) => {
				dim = d;
				store('dim', d);
			}}
			{zoom}
			keptZoom={kept}
			doublePage={onDouble}
			onzoom={setZoom}
			onkeepzoom={keepZoom}
			cursor={cursorOn}
			oncursor={setCursor}
			onrate={rate}
			onclose={() => (sheet = false)}
		/>
	{/if}
</div>

<style>
	/*
	 * The reader is always dark, whatever the library's theme: its ground is
	 * true black so letterboxing disappears on OLED, and light chrome over a
	 * black page would glare. The tokens are pinned here to the dark set.
	 */
	.reader {
		--surface-page: var(--graphite-950);
		--surface-panel: var(--graphite-900);
		--surface-inverse: var(--graphite-100);
		--line-1: var(--graphite-700);
		--line-2: var(--graphite-600);
		--text-1: var(--graphite-100);
		--text-2: var(--graphite-400);
		--text-inverse: var(--graphite-950);
		--on-accent: var(--graphite-950);
		--hairline: 1px solid var(--graphite-700);
		--rule-strong: 1px solid var(--graphite-100);
		--rating-off: var(--graphite-600);
		position: relative;
		min-height: 100dvh;
		background: #000;
		color: var(--text-1);
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}
	/* CURSOR on, and the mouse still for three seconds: the class is
	   the whole change, so nothing reflows. Every descendant is covered because
	   a cell or a page menu row sets its own pointer cursor. Never while a bar,
	   a sheet, a menu or the end page is open -- `idle` cannot be set then. */
	.reader.cursor-idle,
	.reader.cursor-idle * {
		cursor: none;
	}
	.stage {
		position: relative;
		width: 100vw;
		height: 100dvh;
		overflow: hidden;
		touch-action: none;
	}
	.stage.fit-width {
		touch-action: pan-y;
	}
	.stage.fit-height {
		touch-action: pan-x;
	}
	/* The screens side by side, moved as one: by the finger, or sliding. */
	.track {
		position: absolute;
		inset: 0;
		will-change: transform;
	}
	.track.animating {
		transition: transform var(--turn-ms) var(--turn-ease);
	}
	.screen {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}
	/* Zoomed, the page box grows past the screen and scrolls both ways; the
	   browser pans it, so the stage hands panning back (doc/READER.md, "Zoom"). */
	.stage.zoomed {
		touch-action: pan-x pan-y;
	}
	.screen.zoomed {
		overflow: auto;
		align-items: safe center;
		justify-content: safe center;
	}
	/* Fit width and fit height let the page overflow and scroll the other way. */
	.screen.fit-width {
		align-items: flex-start;
		overflow-y: auto;
	}
	.screen.fit-height {
		overflow-x: auto;
		justify-content: safe center;
	}
	/* Zoomed out (down to 20%): the page box shrinks inside its screen,
	   centred on the reader's ground. Fit screen and fit height centre it
	   already; fit width starts a page at the top, which a page shorter than
	   the screen would leave hanging there. Still the top once it is taller. */
	.screen.fit-width.shrunk {
		align-items: safe center;
	}
	@media (prefers-reduced-motion: reduce) {
		.track.animating {
			transition: none;
		}
	}
	.dashed {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		z-index: 25;
		border-top: 2px dashed var(--text-2);
		pointer-events: none;
	}
	/* Phone: the page slides up under the lookup, and back. */
	.stage,
	.lane-lift {
		transition: transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}
	@media (prefers-reduced-motion: reduce) {
		.stage,
		.lane-lift {
			transition: none;
		}
	}
	/* The band after a cover is chosen, where SaveBand sits. */
	/* The highlight's band is the cover's, under a class of its own. */
	.cover-band,
	.hl-band {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 30;
		display: flex;
		align-items: stretch;
		justify-content: space-between;
		gap: 12px;
		height: 60px;
		padding-left: 24px;
		background: var(--surface-panel);
		border-top: var(--rule-strong);
	}
	.cb-text {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		min-width: 0;
	}
	.cb-t {
		font: 500 14px/1.2 var(--font-mono);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cb-d {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cover-band button,
	.hl-band button {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px/1.2 var(--font-mono);
		cursor: pointer;
	}
	.cover-band button:active,
	.hl-band button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* Index Japanese 1c, NOT TEXT: a band at the foot, UNDO until the next tap. */
	.dropped {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 30;
		height: 64px;
		display: flex;
		align-items: stretch;
		background: var(--surface-page);
		border-top: var(--rule-strong);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.dropped span {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dropped button {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: inherit;
		cursor: pointer;
	}
	.dropped button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.dim {
		position: fixed;
		inset: 0;
		z-index: 15;
		background: #000;
		pointer-events: none;
	}
	.missing {
		width: 100vw;
		height: 100dvh;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		padding: 24px;
		text-align: center;
	}
	.mt {
		font: 500 16px var(--font-mono);
	}
	.md {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.missing a {
		margin-top: 18px;
		display: flex;
		align-items: center;
		height: 56px;
		padding: 0 32px;
		border: 1px solid var(--line-2);
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		text-decoration: none;
	}
	.switched {
		position: fixed;
		left: 0;
		right: 0;
		top: 0;
		z-index: 19;
		min-height: 60px;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px 18px;
		background: var(--surface-panel);
		border-bottom: var(--hairline);
		color: var(--text-1);
		pointer-events: none;
	}
	.switched.under {
		top: 64px;
	}
	.sw-main {
		font: 500 14px/1.3 var(--font-mono);
	}
	.sw-main.miss {
		color: var(--accent);
	}
	.sw-detail {
		font: 400 12px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.switched .short {
		display: none;
	}
	@media (max-width: 599px) {
		.switched {
			padding: 10px 16px;
		}
		.switched .long {
			display: none;
		}
		.switched .short {
			display: inline;
		}
	}
	/* The tap zones: the page's own thirds, hairlines and labels over a light
	   scrim; the edges the width tapAction gives them (EDGE). Never takes a tap. */
	.zones {
		position: fixed;
		inset: 0;
		z-index: 5;
		display: grid;
		grid-template-columns: var(--edge) minmax(0, 1fr) var(--edge);
		background: rgb(0 0 0 / 0.35);
		pointer-events: none;
	}
	.zone {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 0;
		padding: 0 4px;
	}
	.zone.edge {
		background: rgb(0 0 0 / 0.45);
	}
	.zone.edge:first-child {
		border-right: 1px solid rgb(232 232 230 / 0.35);
	}
	.zone.edge:last-child {
		border-left: 1px solid rgb(232 232 230 / 0.35);
	}
	/* Labels on solid chips, so the page's art never decides whether they read. */
	.chip {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		padding: 10px 8px;
		background: var(--surface-page);
		border: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-1);
		text-align: center;
	}
	.edge .chip {
		color: var(--accent);
	}
	.chip .ar {
		font-size: 16px;
	}
	.chip .or {
		font-weight: 400;
		font-size: 12px;
		color: var(--text-2);
	}

	/* TO THE TOP: bottom right, over the pages and the dimming, just above
	   the 56 px edge where a pointer brings the controls up (HOVER_EDGE), so
	   reaching it with the mouse doesn't summon them over it. Away while they're
	   up: they cover the corner, and have their own way between chapters. */
	.to-top {
		position: fixed;
		right: 16px;
		bottom: calc(72px + env(safe-area-inset-bottom));
		z-index: 18;
		width: 52px;
		height: 52px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: var(--hairline);
		background: var(--surface-page);
		color: var(--text-1);
		font: 500 20px var(--font-mono);
		cursor: pointer;
	}
	.to-top:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
