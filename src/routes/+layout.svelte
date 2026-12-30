<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { rescanReads } from '$lib/web/words';
	import { onLocalChange, readLocal, syncDevice, writeLocal } from '$lib/settings/local';
	const THEME_KEY = 'tsundoku.theme';
	const LANG_KEY = 'tsundoku.lang';
	import { chosenLocale, LANG_COOKIE } from '$lib/i18n/locale';
	import '$lib/styles/index.css';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { applyAction, enhance } from '$app/forms';
	import type { ActionResult } from '@sveltejs/kit';
	import { page, updated } from '$app/state';
	import { checkForNewWorker, moveToNewBuild } from '$lib/web/move';
	import { resolve } from '$app/paths';
	import Banner from '$lib/components/chrome/Banner.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import ConfirmSheet from '$lib/components/chrome/ConfirmSheet.svelte';
	import PrivacyShield from '$lib/components/chrome/PrivacyShield.svelte';
	import Wordmark from '$lib/components/chrome/Wordmark.svelte';
	import ShelfTabs from '$lib/components/controls/ShelfTabs.svelte';
	import { shelfHref, withParam } from '$lib/library/links';
	import { flushPending } from '$lib/cache/pending';
	import { onMount, tick } from 'svelte';
	import { afterNavigate, beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { installPress } from '$lib/press';
	import { screenMove, type ScreenMove } from '$lib/motion';
	import { saveFocus, restoreFocus, installFocusLayer } from '$lib/focus';
	import { isFocusable } from '$lib/focus/dom';
	import { noteNavigation, noteVisit } from '$lib/back';
	import { trail } from '$lib/start-trail.svelte';
	import { waiting } from '$lib/waiting.svelte';
	import { saves } from '$lib/saves.svelte';
	import WaitingScreen from '$lib/components/waiting/WaitingScreen.svelte';
	import StalledBand from '$lib/components/waiting/StalledBand.svelte';
	import SaveBand from '$lib/components/waiting/SaveBand.svelte';
	import SeriesOutline from './series/[id]/SeriesOutline.svelte';
	import { followSurface } from '$lib/app/surface';
	import { hasBridge, send as sendToApp } from '$lib/app/bridge';
	import { tellHolds } from '$lib/app/local-holds';
	import { appUpdater } from '$lib/app/update.svelte';
	import { offline } from '$lib/offline.svelte';
	// The highlight kind of the outbox: loaded here, so every screen's pass sends it.
	import '$lib/cache/pending-highlights';
	import { sweepSoon } from '$lib/cache/sweep';
	import { keepSweepSoon } from '$lib/app/keep.svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { actionName, actionWords, takenOver } from '$lib/web/takeover';
	import FolderLayer from '$lib/components/web/FolderLayer.svelte';
	import FolderRow from '$lib/components/web/FolderRow.svelte';
	import CloudLayer from '$lib/components/web/CloudLayer.svelte';
	import CloudRow from '$lib/components/web/CloudRow.svelte';
	import ReminderRow from '$lib/components/library-file/ReminderRow.svelte';
	import { readOwedReminder } from '$lib/components/library-file/remind.svelte';
	import { refreshFolder } from '$lib/web/folder-state.svelte';
	import { saveThroughServer, takesDownloadLinks } from '$lib/web/download';
	import { refreshInBackground, retryDroppedLinks } from '$lib/refresh';
	import { poll } from '$lib/net/poll';

	let { data, children } = $props();

	// ---- the web edition's own band (doc/WEB-EDITION.md, "Taking over") ----
	// A write lost in a takeover is answered as a refusal (src/lib/web/takeover.ts).
	// It can come from any screen, so the layout draws it, with the form that
	// sent it kept by its action's name for TRY AGAIN.
	const sentBy = new SvelteMap<string, { form: HTMLFormElement; submitter: HTMLElement | null }>();
	let droppedLost: unknown = $state(null);
	const lost = $derived(__WEB_EDITION__ && page.form !== droppedLost ? takenOver(page.form) : null);
	function sent(e: SubmitEvent) {
		if (!__WEB_EDITION__ || !(e.target instanceof HTMLFormElement)) return;
		const by = e.submitter as HTMLButtonElement | HTMLInputElement | null;
		const url = by?.hasAttribute('formaction') ? by.formAction : e.target.action;
		sentBy.set(actionName(url), { form: e.target, submitter: by });
	}
	/** The form the lost write came from, while it is still on screen. */
	const resend = $derived(
		lost && sentBy.get(lost.action)?.form.isConnected ? sentBy.get(lost.action)! : null
	);
	function tryAgain() {
		const again = resend;
		droppedLost = page.form;
		if (!again) return;
		again.form.requestSubmit(again.submitter?.isConnected ? again.submitter : undefined);
	}

	// What waits on the device's outbox (doc/OFFLINE.md, "Writes that wait":
	// reading kept offline or unanswered, highlights) goes at the next
	// connection, on any screen and with no further press: on opening the app,
	// and each time the connection comes back. While anything waits, the
	// outbox keeps itself going. Only reading the server didn't have yet
	// refreshes the screen.
	$effect(() => {
		// In a tab and on the phone a passage needs no network to be sent, and a
		// page read online still waits for one (src/lib/cache/pending-highlights.ts):
		// so it is asked again when the network is back.
		if (offline.online || !offline.serverOut)
			void flushPending({ again: true }).then((taken) => {
				if (taken > 0) void refreshInBackground();
			});
	});

	// Saves waiting on the device (doc/OFFLINE.md, "Saves on it"): their marks
	// and bands follow the outbox in every tab, and a screen whose save was
	// sent, or refused, is read again to draw what is stored.
	onMount(() => saves.watch(() => refreshInBackground()));

	// What the device keeps of a series hidden since (or deleted) goes
	// (src/lib/cache/sweep.ts; doc/OFFLINE.md): asked on opening, on coming
	// back online, and after every screen change or reload of its data, which
	// is what a HIDE anywhere ends in. Debounced, so a burst asks once. Then,
	// once per build, every kept reader copy from before a release is brought
	// up to date.
	$effect(() => {
		void page.data;
		if (offline.serverOut) return;
		sweepSoon({ reveal: !!page.data.reveal });
		// LOCAL keeps nothing of its own: only a computer's pages ask.
		if (!__WEB_EDITION__ && hasBridge()) keepSweepSoon();
	});

	// D-pad focus for the whole app (src/lib/focus, doc/FOCUS.md): one key
	// listener, arrow keys moving by geometry, sheets as scopes.
	onMount(() => installFocusLayer());

	// The TV app keeps a list of servers (doc/ANDROID.md, "Servers"): a
	// server tells it its own name, the one /pair/tv says, so a TV paired
	// before the list existed is named too. Only the app's user agent is sent
	// a name, and only a page inside the app tells it (src/lib/app/bridge.ts).
	onMount(() => {
		if (data.computer && hasBridge()) sendToApp('named', location.origin, data.computer);
	});

	// LOCAL, the web edition inside the phone app, has no name to say: it says
	// what it holds instead, for its SERVERS row (src/lib/app/local-holds.ts).
	// Read on every count the library shows, so the row follows what is added.
	const allCount = $derived(data.shelves.find((s) => s.key === 'all')?.count ?? null);
	$effect(() => {
		if (__WEB_EDITION__ && allCount !== null) void tellHolds(allCount);
	});

	// The phone app's camera band takes the page's colour, dark or light, and
	// follows a theme switched in place (src/lib/app/surface.ts).
	onMount(() => followSurface());
	onMount(() => appUpdater.connect());

	// The scan action's refusal is drawn by the empty library only, so the
	// sidebar's RESCAN says it in its own place rather than nowhere. A scan
	// that waits behind a backup's import is not a refusal: its WAITING line
	// is the server's state (`data.scanWaits`): set only while a scan
	// someone asked for is queued behind a backup's import (not for the
	// import alone), and gone once the scan starts, where the action's answer
	// stayed until the next press, on every page.
	let rescanNote = $state('');
	const rescanShown = $derived(data.scanWaits ?? rescanNote);
	/**
	 * The height of every band above the route but reveal's (incognito, a lost
	 * answer, RESCAN's note, the web edition's folder and cloud bands, the
	 * stalled band), as `--bands-h` on `.app`: a screen sized to the viewport
	 * subtracts it beside `--banner-h`, or the band pushes that screen past the
	 * window's foot and the window scrolls (the series screen's TV columns,
	 * whose list then walked the page down by the band's height). Measured,
	 * not added up, since a band grows with a detail line and wraps; observed,
	 * since bands come and go on any screen. Reveal's banner is left out: its
	 * 52px `--banner-h` is right from the server's first paint. This one is
	 * not set before hydration, so a load with a band up draws such a screen
	 * the band's height too tall until the observer's first answer.
	 */
	let bands = $state<HTMLElement | null>(null);
	let bandsH = $state(0);
	$effect(() => {
		const el = bands;
		if (!el) return;
		const put = () => (bandsH = el.getBoundingClientRect().height);
		const seen = new ResizeObserver(put);
		seen.observe(el);
		put();
		return () => seen.disconnect();
	});
	// Where the remote came from to reach the band's ✕ (the bar, on a TV): the
	// ✕ goes with the band, and the mark goes back there rather than to the
	// page's body, where nothing shows it until the next arrow.
	let bandFrom: HTMLElement | null = null;
	async function closeBand(e: MouseEvent) {
		const held = e.currentTarget === document.activeElement;
		// A key's press hands the mark back (a remote's OK, a keyboard's Enter);
		// a tap must not. `detail` is the click count: 0 for a key's
		// press (and a screen reader's activation), 1 or more for a pointer's.
		// On Chrome for Android and the phone app's WebView a tap also focuses
		// the ✕, so on a tap the hand-back would put the mark back in whatever
		// field the reader left -- and the soft keyboard with it.
		const byKey = e.detail === 0;
		rescanNote = '';
		const to = bandFrom;
		bandFrom = null;
		if (!held || !byKey || !to) return;
		await tick();
		if (to.isConnected && isFocusable(to) && document.activeElement === document.body) to.focus();
	}
	// Only this load is asked again, every two seconds, while a scan is queued:
	// no other page follows the queue, and the line must not outlive the wait.
	// Not from a hidden tab, and the next ask only after the last answer (`poll`).
	$effect(() => {
		if (!data.scanWaits) return;
		return poll(() => refreshInBackground('tsundoku:scan'), { everyMs: 2000 });
	});

	// ---- RESCAN asks first (doc/LIBRARY.md, "RESCAN") ---------------------------
	// A stray tap on the sidebar started a scan. Now the house's own question
	// comes first, CANCEL the default; the form is the same, so without script
	// it still posts and scans. A scan already running is joined at once, as
	// before: there is nothing new to agree to.
	let rescanAsking = $state(false);
	const scanRunning = $derived(data.scan !== null && data.scan.finishedAt === null);
	const rescanLines = $derived.by(() => {
		const ms = data.lastScanMs;
		const took =
			ms === null
				? []
				: ms < 60_000
					? [m.nav_rescan_took_short()]
					: [m.nav_rescan_took({ n: num(Math.round(ms / 60_000)) })];
		return [rescanReads(editionHere()), m.nav_rescan_new(), m.nav_rescan_keeps(), ...took];
	});
	/** The scan's answer, as the sidebar's form took it before it asked: the note, then the page. */
	async function rescanDone(result: ActionResult) {
		rescanAsking = false;
		rescanNote = result.type === 'failure' ? String(result.data?.scanMessage ?? '') : '';
		// The web edition's folder may have been found moved by the scan's walk:
		// the band and the row say so at once (doc/WEB-FOLDER.md).
		if (__WEB_EDITION__) await refreshFolder();
		if (result.type === 'failure') return;
		if (result.type === 'success') await invalidateAll();
		await applyAction(result);
	}
	// CANCEL is where the sheet opens, on a TV's remote and a keyboard alike:
	// OK or Enter straight away is the safe answer.
	$effect(() => {
		if (!rescanAsking) return;
		const id = requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				const sheet = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
					(d) => d.getAttribute('aria-label') === m.nav_rescan_title()
				);
				sheet?.querySelector<HTMLElement>('.actions button[type="button"]')?.focus();
			})
		);
		return () => cancelAnimationFrame(id);
	});

	// ---- waiting (doc/WAITING.md) -------------------------------------------------
	// The element a tap landed on, so it can hold its pressed look until the
	// next screen draws. Captured before any handler runs, so a tile's own
	// goto() finds it.
	let lastTap: { el: Element; at: number } | null = null;
	onMount(() => {
		const tap = (e: Event) => {
			const el = (e.target as Element | null)?.closest('a[href], button, [role="tab"]');
			lastTap = el ? { el, at: Date.now() } : null;
		};
		addEventListener('click', tap, true);
		return () => removeEventListener('click', tap, true);
	});

	// ---- motion (doc/MOTION.md) ----------------------------------------------------
	// Every tap is drawn, held long enough to be seen (src/lib/press.ts).
	onMount(installPress);
	// The next screen slides in from the side it lies on (src/lib/motion.ts,
	// screenMove; motion.css, "Screens"): the move is worked out as the
	// navigation starts, and drawn once the new screen is in the page.

	// The theme on the page follows the server's, as it changes. The server
	// writes it into the first page it renders (hooks.server.ts), but `/light`
	// and `/dark` are an enhanced post now, which keeps the page, and the web
	// edition renders no page on a server at all (doc/WEB-EDITION.md). Kept on
	// this device as well, which is what the web edition's starting screen
	// paints with before any of this runs.
	// Mirrored only when it differs (a write is stamped and synced), and not
	// at all while it is the default on a fresh browser: nothing to keep.
	$effect(() => {
		const theme = data.theme;
		document.documentElement.dataset.theme = theme;
		const kept = readLocal<string | null>(THEME_KEY, null);
		if (kept !== theme && (kept !== null || theme !== 'dark')) writeLocal(THEME_KEY, theme);
	});

	// ---- this device's settings, kept on the workstation too (doc/SETTINGS.md, "Devices") ----
	// Checked in on load and when the network is back. The theme and the
	// language are cookies the server reads; the device record mirrors it, and a newer one from the
	// workstation (SETTINGS changing this device from another) sets the cookie.
	onMount(() => {
		const keptLang = readLocal<string | null>(LANG_KEY, null);
		if (keptLang !== data.lang && (keptLang !== null || data.lang !== 'auto'))
			writeLocal(LANG_KEY, data.lang);
		const stop = onLocalChange((key) => {
			if (key === LANG_KEY) {
				// Every word on the page is the server's, so a new language is a reload (doc/I18N.md).
				const l = chosenLocale(readLocal<string>(LANG_KEY, 'auto'));
				if ((l ?? 'auto') === data.lang) return;
				const secure = location.protocol === 'https:' ? '; secure' : '';
				document.cookie = l
					? `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax${secure}`
					: `${LANG_COOKIE}=; path=/; max-age=0; samesite=lax${secure}`;
				// The workstation hears of it first: the reload's check-in must not hand the old choice back.
				void syncDevice().finally(() => location.reload());
				return;
			}
			if (key !== THEME_KEY) return;
			const t = readLocal<string>(THEME_KEY, 'dark') === 'light' ? 'light' : 'dark';
			if (t === data.theme) return;
			document.cookie = `tsundoku_theme=${t}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
			document.documentElement.dataset.theme = t;
			void invalidateAll();
		});
		void syncDevice();
		const back = () => void syncDevice();
		addEventListener('online', back);
		return () => {
			stop();
			removeEventListener('online', back);
		};
	});

	// Tells the server this browser runs script, so streamed pages may stream
	// (server/prefs.ts, SCRIPT_COOKIE). Not httpOnly: script is what sets it.
	onMount(() => {
		if (!document.cookie.split('; ').includes('tsundoku_js=1'))
			document.cookie = `tsundoku_js=1; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
	});

	// A finger held on an image opens the browser's menu (save, share, open
	// in new tab) over the page being read. Only for touch: a mouse's right
	// click keeps its menu where the screen doesn't claim it (doc/TOUCH.md).
	onMount(() => {
		let touch = false;
		const down = (e: PointerEvent) => (touch = e.pointerType !== 'mouse');
		const menu = (e: MouseEvent) => {
			if (touch && (e.target as Element | null)?.closest('img, .page')) e.preventDefault();
		};
		addEventListener('pointerdown', down, true);
		addEventListener('contextmenu', menu);
		return () => {
			removeEventListener('pointerdown', down, true);
			removeEventListener('contextmenu', menu);
		};
	});
	// ---- a deploy reaches the installed app (doc/SERVING.md) ------------------------
	// The tablet keeps the app open for days, and an open app runs the build it
	// loaded: the server's new screens never draw, and its new data has nowhere
	// to go. So the build's version is asked every five minutes (vite.config.ts)
	// and whenever the app comes back to the front, and the first navigation
	// after a deploy loads the next screen whole, from the new build. It is also
	// asked once at mount: a screen kept by an older build that starts offline
	// and runs on once the network is back is the old client against the new
	// server, and the first tap after such a start must load the page whole. A
	// check that fails says nothing (SvelteKit's `check` answers false), and
	// offline nothing is asked.
	onMount(() => {
		if (navigator.onLine) void updated.check();
		const back = () => {
			if (document.visibilityState === 'visible' && navigator.onLine) void updated.check();
		};
		document.addEventListener('visibilitychange', back);
		return () => document.removeEventListener('visibilitychange', back);
	});
	beforeNavigate((nav) => {
		// Taps and goto() only: back and forward stay as they are, or history would jump.
		if (updated.current && nav.to && (nav.type === 'link' || nav.type === 'goto')) {
			nav.cancel();
			// The web edition's tabs share one server, so they move together
			// (doc/WEB-EDITION.md, "A new build").
			if (__WEB_EDITION__) void moveToNewBuild(nav.to.url.href);
			else location.href = nav.to.url.href;
		}
	});
	// A `download` link must reach the tab's server, which only fetch() does
	// in every browser, and inside the phone app the app's door, as its WebView
	// saves no download (src/lib/web/download.ts).
	if (takesDownloadLinks())
		$effect(() => {
			document.addEventListener('click', saveThroughServer);
			return () => document.removeEventListener('click', saveThroughServer);
		});
	// A deploy seen: the web edition fetches the new service worker now, so it
	// is in by the time the reader goes somewhere.
	if (__WEB_EDITION__)
		$effect(() => {
			if (updated.current) void checkForNewWorker();
		});

	let navSeq = 0;
	/** Which way the screen on its way moves: its outline, if one shows first, slides in with it. */
	let arriving = $state<ScreenMove | null>(null);
	/** Which way the screen just drawn moved in; null for none. */
	let arrived = $state<ScreenMove | null>(null);
	// A link a form's refresh dropped is pressed again, on every screen (src/lib/refresh.ts).
	retryDroppedLinks();
	beforeNavigate((nav) => {
		if (nav.willUnload || !nav.to) return;
		// Which thing on this screen has focus, so a back returns to it
		// (doc/FOCUS.md, "Going back"). The screen is still the
		// one being left, whatever the URL now says.
		saveFocus(nav.from?.url ?? null, { url: nav.to.url, type: nav.type });
		// How it comes, for the series' loading outline's ← (src/lib/back.ts).
		noteNavigation(nav.type);
		const seq = ++navSeq;
		const from = lastTap && Date.now() - lastTap.at < 400 ? lastTap.el : null;
		lastTap = null;
		waiting.start(nav.to.url, nav.to.route.id, from);
		// Which way the next screen comes in. Its outline, if one shows first,
		// slides in at once; the screen itself once it's drawn.
		arrived = null;
		arriving = screenMove({
			type: nav.type,
			delta: nav.delta,
			from: nav.from?.route.id ?? null,
			to: nav.to.route.id,
			covered: false
		});
		// A navigation that fails or is replaced ends its wait too.
		void nav.complete.then(
			() => undefined,
			() => seq === navSeq && waiting.end()
		);
	});
	/** SvelteKit's index of the window's history entry, which a shallow `replaceState` keeps. */
	const entryIndex = (): unknown =>
		(history.state as Record<string, unknown> | null)?.['sveltekit:history'];
	/** The index of the entry the drawn screen arrived on, for the stalled band's stay. */
	let drawnEntry: unknown;
	afterNavigate((navigation) => {
		// The new screen is in the page and not yet painted: it moves in now. A
		// screen whose outline already slid in only fades over it.
		if (navigation.type !== 'enter') arrived = cover !== null && arriving ? 'fade' : arriving;
		// Where this history entry is, so a back link can go back to it (src/lib/back.ts).
		noteVisit();
		drawnEntry = entryIndex();
		steppedFrom = null;
		noteNavigation(null);
		// A trip back puts focus on what the screen was left from (src/lib/focus).
		if (navigation.type === 'popstate') restoreFocus(page.url.pathname, page.url.search);
		// A GET STARTED trip ends once its screen is left (src/lib/start-trail.svelte.ts).
		trail.load();
		trail.follow(page.url.pathname);
		waiting.end();
		readOwedReminder();
		// Something reached the workstation: a failed save tries again.
		saves.nudge();
	});

	const past = (p: 'line' | 'outline') =>
		waiting.phase === 'stalled' ||
		waiting.phase === 'outline' ||
		(p === 'line' && waiting.phase === 'line');
	/**
	 * What replaces the old screen while the next is on its way. Series and
	 * person pages open with what's known once the line shows; the library
	 * and history in outline from 1 s. Search never outlines: its last answer
	 * stays. A screen going to itself (a shelf tab on the library) outlines
	 * its own content instead.
	 */
	const cover = $derived.by((): 'series' | 'screen' | null => {
		const to = waiting.to;
		if (!past('line')) return null;
		if (to.kind === 'series') {
			if (page.route.id === '/series/[id]' && page.params.id === String(to.id)) return null;
			return waiting.preview || past('outline') ? 'series' : null;
		}
		if (to.kind === 'person') return 'screen';
		if (to.kind === 'library' && !(page.route.id === '/' && !page.url.searchParams.has('tag')))
			return past('outline') ? 'screen' : null;
		if (to.kind === 'history' && page.route.id !== '/history')
			return past('outline') ? 'screen' : null;
		return null;
	});
	const blankPreview = $derived({
		id: waiting.to.kind === 'series' ? waiting.to.id : 0,
		title: '',
		kind: 'manga',
		hue: 0,
		rating: 0 as const,
		favourite: false,
		hidden: false,
		entryCount: 0,
		readCount: 0,
		cover: null
	});
	/**
	 * ← BACK while not answering: stay on the screen drawn, which ends the
	 * wait and asks the workstation nothing.
	 *
	 * While the window is still on the drawn screen's entry (a tap, a link, a
	 * `goto`: SvelteKit pushes the next entry only once its load answers), that
	 * is a navigation to the address the window shows, in its place. The
	 * window's, not `page.url`: a screen that took a parameter off its own
	 * address (the search's `go=1`, by `replaceState`) moved the window and
	 * not `page`, and a stay on `page.url` put it back.
	 *
	 * Once the window has moved to another entry (a back or forward trip, even
	 * one taken during the wait, which runs no `beforeNavigate` while the
	 * stalled navigation is in flight), that entry is the destination's, and a
	 * navigation in its place would write the screen over it. So the stay steps
	 * back through history to the drawn entry, as far as the window moved:
	 * SvelteKit lands that step on the page it still holds, so nothing is
	 * asked, and the destination's entry stays where it was. Only two numbers
	 * that differ make a step (`history.go(0)` reloads the page, and so does a
	 * difference that is not a number). An index the stay cannot read keeps
	 * the old rule: the window's address while the two compare equal,
	 * `page.url` otherwise.
	 *
	 * The step lands as a trip back does: SvelteKit scrolls to the place it
	 * kept for the entry, or to the top when it kept none (where the navigation
	 * in place left the screen too), and `afterNavigate` puts focus back where
	 * the keyboard had it as the trip began (`restoreFocus`).
	 */
	function stay() {
		const now = entryIndex();
		// A second press before the step is taken (the window still on the
		// entry it left: `history.state` moves only once the traversal ends)
		// would step as far again, past the screen.
		if (steppedFrom !== null && now === steppedFrom) return;
		if (typeof now === 'number' && typeof drawnEntry === 'number' && now !== drawnEntry) {
			steppedFrom = now;
			history.go(drawnEntry - now);
			return;
		}
		const here = now === drawnEntry ? location.href : page.url.href;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current URL
		void goto(here, { replaceState: true, noScroll: true, keepFocus: true });
	}
	/** The entry `stay` stepped back from, until a navigation lands. */
	let steppedFrom: number | null = null;

	const activeShelf = $derived(page.url.searchParams.get('shelf') ?? (data.scan ? 'new' : 'all'));
	// The sidebar keeps plain totals: on the desktop a filtered count lives in
	// the section label (Library Filters 3j). PEOPLE comes after + NEW SHELF.
	const shelvesAbove = $derived(data.shelves.filter((s) => s.key !== 'people'));
	const shelvesBelow = $derived(data.shelves.filter((s) => s.key === 'people'));
	/** + NEW SHELF is a field in place while the URL says so, so it works without script. */
	const naming = $derived(page.url.searchParams.get('new') === 'shelf');
	const stopNaming = $derived(withParam(page.url, 'new', null));
</script>

<svelte:head>
	<meta name="theme-color" content={data.theme === 'light' ? '#f5f4ef' : '#0e0f10'} />
</svelte:head>

<svelte:window onsubmitcapture={sent} />

{#snippet tryAgainCell()}
	<button type="button" onclick={tryAgain}>{m.web_takeover_retry()}</button>
{/snippet}

{#if page.route.id?.startsWith('/read')}
	<!--
		The reader is the page and nothing else (doc/READER.md): no sidebar, no
		banners, and no reveal frame either: it crowds the page. Leaving the app
		still blanks it.
	-->
	{@render children()}
	<PrivacyShield />
	{#if __WEB_EDITION__}<FolderLayer bands={false} /><CloudLayer bands={false} />{/if}
{:else}
	<div class="app" class:revealed={data.reveal} style:--bands-h={bandsH > 0 ? `${bandsH}px` : null}>
		{#if !['/login', '/setup', '/welcome', '/pair/tv'].includes(page.url.pathname)}
			<!--
			The desktop sidebar. Rendered on every device and shown only on a
			desktop, so the server can send it without knowing the screen.
		-->
			<aside class="sidebar" aria-label={m.nav_shelves_label()}>
				<!-- The app's name is the way home, from any screen. -->
				<a class="brand" href={resolve('/')} aria-label={m.nav_library_label()}
					><Wordmark size={17} /></a
				>
				<div class="side-label">{m.name_shelves()}</div>
				<!-- The shelves scroll in their own space, so the foot stays put and
				     nothing between them is squeezed (eleven shelves would press
				     + NEW SHELF to its text's height). -->
				<div class="shelf-scroll">
					<ShelfTabs
						vertical
						shelves={shelvesAbove}
						active={activeShelf}
						href={(k) => shelfHref(page.url, k)}
					/>
					{#if naming}
						<form class="new-shelf" method="POST" action="/?/newShelf" use:enhance>
							<!-- The field exists to take this one name. -->
							<!-- svelte-ignore a11y_autofocus -->
							<input
								name="name"
								aria-label={m.nav_new_shelf_label()}
								autocomplete="off"
								required
								autofocus
								onkeydown={(e) => {
									if (e.key !== 'Escape') return;
									// eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam keeps the current, resolved path
									void goto(stopNaming, { noScroll: true, replaceState: true });
								}}
							/>
							<div class="new-hint">{m.nav_new_shelf_hint()}</div>
						</form>
					{:else}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam keeps the current, resolved path -->
						<a class="new-link" href={withParam(page.url, 'new', 'shelf')} data-sveltekit-noscroll
							>{m.nav_new_shelf()}</a
						>
					{/if}
					{#if shelvesBelow.length}
						<ShelfTabs
							vertical
							shelves={shelvesBelow}
							active={activeShelf}
							href={(k) => shelfHref(page.url, k)}
						/>
					{/if}
					{#if __WEB_EDITION__}
						<!-- The web edition's folder of the reader's own, under the shelves (doc/WEB-FOLDER.md). -->
						<FolderRow onrescan={() => (rescanAsking = true)} />
						<CloudRow />
					{/if}
				</div>
				<div class="side-foot">
					{#if data.start && !data.start.finished}
						<!-- The quiet way back to GET STARTED, until every step is done or skipped (doc/ONBOARDING.md).
						     The web edition counts its own files, part one: 0 / 1, then 1 / 1. -->
						<a
							class="with-n start"
							href={resolve('/start')}
							aria-current={page.url.pathname === '/start' ? 'page' : undefined}
							>{m.name_get_started()}<span class="n"
								>{#if __WEB_EDITION__ && data.start.web}{data.start.parts[0].done +
										data.start.parts[0].skipped} / {data.start.parts[0].steps.length}{:else}{data
										.start.done + data.start.skipped} / {data.start.steps.length}{/if}</span
							></a
						>
					{/if}
					{#if data.toLink > 0}
						<!-- The links review's own way in: the library's band can be put
						     away, and nothing else opens /links. TO LINK, the review's
						     short name, not SERIES TO LINK: links-flow finds the band by those
						     words, first in the page (doc/LIBRARY.md, "The links band"). -->
						<a
							class="with-n"
							href={resolve('/links')}
							aria-current={page.url.pathname.startsWith('/links') ? 'page' : undefined}
							>{m.name_to_link()}<span class="n">{num(data.toLink)}</span></a
						>
					{/if}
					<a
						href={resolve('/history')}
						aria-current={page.url.pathname === '/history' ? 'page' : undefined}
						>{m.name_history()}</a
					>
					{#if data.highlights > 0}
						<!-- HIGHLIGHTS after HISTORY with its count, absent while there are
						     none. /highlights reaches it then, and the series screen's row. -->
						<a
							class="with-n"
							href={resolve('/highlights')}
							aria-current={page.url.pathname === '/highlights' ? 'page' : undefined}
							>{m.name_highlights()}<span class="n">{num(data.highlights)}</span></a
						>
					{/if}
					{#if data.browse}
						<!-- BROWSE under HISTORY, counting extension updates. -->
						<a
							class="with-n"
							href={resolve('/browse')}
							aria-current={page.url.pathname.startsWith('/browse') ? 'page' : undefined}
							>{m.name_browse()}<span class="n"
								>{data.browse.updates ? `${num(data.browse.updates)} ↑` : ''}</span
							></a
						>
					{/if}
					{#if data.queue}
						<!-- DOWNLOADS under HISTORY with its count, always there. -->
						<a
							class="with-n"
							href={resolve('/downloads')}
							aria-current={page.url.pathname === '/downloads' ? 'page' : undefined}
							>{m.name_downloads()}<span class="n" class:stale={data.queue.stale}
								>{data.queue.queued ? num(data.queue.queued) : ''}</span
							></a
						>
					{/if}
					<!-- The foot comes in three groups, each opened by an ink rule: where
					     to go (GET STARTED to DOWNLOADS), the library's upkeep (RESCAN,
					     IMPORT LOG), and the app itself (HELP, SETTINGS last). MORE's
					     sheet keeps the same order.
					     START SCAN for a library that isn't empty. A press while a
					     scan runs joins it (doc/IMPORT-MIHON.md, "Running it"); while a
					     backup's import runs it waits its turn and says so. -->
					<form
						class="group"
						method="POST"
						action="/?/scan"
						data-rescan
						use:enhance={({ cancel }) => {
							// Asks first, unless one is running already.
							if (!scanRunning) {
								cancel();
								rescanAsking = true;
								return;
							}
							return async ({ result, update }) => {
								rescanNote =
									result.type === 'failure' ? String(result.data?.scanMessage ?? '') : '';
								if (result.type !== 'failure') await update();
							};
						}}
					>
						<button type="submit">{m.nav_rescan()}</button>
						{#if rescanShown}<div class="rescan-note" role="status">{rescanShown}</div>{/if}
					</form>
					{#if data.reminder}
						<!-- The reminder to save the library (doc/LIBRARY-FILE.md), where it can be lost. -->
						<div><ReminderRow reminder={data.reminder} /></div>
					{/if}
					<!-- IMPORT LOG: live, counting a running
					     import or scan in accent. -->
					<a
						class="with-n run"
						href={resolve('/import/log')}
						aria-current={page.url.pathname === '/import/log' ? 'page' : undefined}
						>{m.name_import_log()}<span class="n"
							>{data.scan && data.scan.finishedAt === null
								? `${data.scan.bytesTotal > 0 ? Math.floor((data.scan.bytesDone / data.scan.bytesTotal) * 100) : 0}%`
								: ''}</span
						></a
					>
					<!-- HELP, then SETTINGS, last (doc/HELP.md). -->
					<a
						class="group"
						href={resolve('/help')}
						aria-current={page.url.pathname.startsWith('/help') ? 'page' : undefined}
						>{m.name_help()}</a
					>
					<a
						href={resolve('/settings')}
						aria-current={page.url.pathname === '/settings' ? 'page' : undefined}
						>{m.name_settings()}</a
					>
				</div>
			</aside>
		{/if}

		<div class="main" data-arriving={arriving} data-arrived={arrived}>
			{#if data.reveal}
				<Banner kind="reveal" title={m.nav_reveal_title()}>
					{#snippet action()}
						<form method="POST" action="/?/command" use:enhance>
							<input type="hidden" name="command" value="hide" />
							<button type="submit">{m.nav_reveal_hide()}</button>
						</form>
					{/snippet}
				</Banner>
			{/if}
			<!-- Every band but reveal's, in one box so its height can be measured (`--bands-h`). -->
			<div class="bands" bind:this={bands}>
				{#if data.incognito}
					<!-- Dashed is Index's "not stored yet"; magenta stays reveal's. -->
					<Band title={m.nav_incognito_title()} dashed>
						{#snippet action()}
							<form method="POST" action="/?/command" use:enhance>
								<input type="hidden" name="command" value="incognito-end" />
								<button type="submit">{m.nav_incognito_end()}</button>
							</form>
						{/snippet}
					</Band>
				{/if}
				{#if lost}
					<!-- A refusal: it reports what happened, so it has a ✕ (doc/BANDS.md). -->
					<Band
						title={[m.web_takeover_title(), actionWords(lost.action)].filter(Boolean).join(' · ')}
						detail={m.web_takeover_detail()}
						action={resend ? tryAgainCell : undefined}
						ondismiss={() => (droppedLost = page.form)}
					/>
				{/if}
				{#if rescanShown}
					<!-- RESCAN's answer where there is no sidebar: MORE's RESCAN
				     closes MORE before it asks, so its note has no row to sit under.
				     Band's shape, but the line wraps: a refusal names the folders it
				     looked in, which a phone's width would cut. The desktop draws it
				     under the sidebar's row instead (CSS, below).
				     A refusal is put away with ✕; SCAN_WAITS is the server's queue and
				     goes when the scan starts. -->
					<div class="rescan-band" role="status">
						<span>{rescanShown}</span>
						{#if !data.scanWaits}
							<button
								type="button"
								aria-label={m.chrome_close()}
								onfocus={(e) =>
									(bandFrom = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null)}
								onclick={closeBand}>✕</button
							>
						{/if}
					</div>
				{/if}
				{#if __WEB_EDITION__}<FolderLayer /><CloudLayer />{/if}
				<StalledBand onback={stay} />
			</div>
			{#if cover === 'series'}
				<SeriesOutline preview={waiting.preview ?? blankPreview} />
			{:else if cover === 'screen'}
				<WaitingScreen to={waiting.to} shelves={data.shelves} active={activeShelf} />
			{/if}
			<div class="route-view" class:covered={cover !== null}>
				{@render children()}
			</div>
		</div>

		<SaveBand />
		<!-- RESCAN's question: the house's ConfirmSheet, posting the same action. -->
		<ConfirmSheet
			open={rescanAsking}
			title={m.nav_rescan_title()}
			lines={rescanLines}
			confirm={m.nav_rescan()}
			action="/?/scan"
			fields={{}}
			onclose={() => (rescanAsking = false)}
			ondone={rescanDone}
		/>
		<PrivacyShield />

		{#if data.reveal}
			<!-- The 4px magenta frame: on every screen but the reader, for as long as reveal is on. -->
			<div class="reveal-frame" aria-hidden="true"></div>
		{/if}
	</div>
{/if}

<style>
	/* The old screen stays mounted under an outline, so coming back to it loses nothing. */
	.route-view {
		display: contents;
	}
	.route-view.covered {
		display: none;
	}
	/* The tapped element holds its pressed inversion until the next screen draws. */
	:global(.nav-pressed) {
		background: var(--surface-inverse) !important;
		color: var(--text-inverse) !important;
	}
	:global(.tile:has(.nav-pressed)) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.app {
		display: flex;
		min-height: 100dvh;
	}
	/* The reveal banner's height, for screens that size themselves to the viewport. */
	.app.revealed {
		--banner-h: 52px;
	}
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	/* The bands keep the column they had as `.main`'s own children: one under
	   another, full width, never shrunk. */
	.bands {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
	}
	.sidebar {
		display: none;
	}
	.rescan-band {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		justify-content: space-between;
		min-height: 48px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: var(--type-control);
	}
	.rescan-band > span {
		flex: 1;
		min-width: 0;
		align-self: center;
		padding: 12px var(--pad);
		overflow-wrap: anywhere;
	}
	.rescan-band > button {
		width: 56px;
		flex-shrink: 0;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: var(--type-control);
		cursor: pointer;
	}
	@media (min-width: 1024px) and (pointer: fine) {
		/* The sidebar's row carries the note here. */
		.rescan-band {
			display: none;
		}
		.sidebar {
			position: sticky;
			top: 0;
			height: 100dvh;
			width: var(--sidebar-w);
			flex-shrink: 0;
			border-right: var(--hairline);
			display: flex;
			flex-direction: column;
			overflow-y: auto;
		}
	}
	.brand {
		display: flex;
		align-items: center;
		height: 64px;
		padding: 0 24px;
		color: inherit;
		text-decoration: none;
		border-bottom: var(--hairline);
		flex-shrink: 0;
	}
	.side-label {
		padding: 20px 24px 10px;
		font: 500 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	/* Everything in the sidebar keeps its own height; only the shelves give,
	   by scrolling. On a screen too short even for the foot, the sidebar itself
	   scrolls (its overflow-y), the shelves keeping three rows. */
	.sidebar > * {
		flex-shrink: 0;
	}
	.sidebar > .shelf-scroll {
		flex: 1 1 auto;
		min-height: 140px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	/* + NEW SHELF, and the field it turns into (Library Filters 3j). */
	.new-link {
		display: flex;
		align-items: center;
		height: 44px;
		padding: 0 24px;
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}
	.new-link:hover {
		color: var(--text-1);
	}
	.new-shelf {
		padding: 4px 12px 0;
	}
	.new-shelf input {
		box-sizing: border-box;
		width: 100%;
		height: 40px;
		padding: 0 12px;
		border: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 15px var(--font-sans);
		caret-color: var(--accent);
		outline: none;
	}
	.new-hint {
		padding: 8px 12px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.side-foot {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.side-foot a,
	.side-foot span,
	.side-foot button {
		display: flex;
		align-items: center;
		height: 48px;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
	}
	.side-foot > * + * {
		border-top: var(--hairline);
	}
	.side-foot > .group {
		border-top: var(--rule-strong);
	}
	.side-foot a {
		color: var(--text-1);
		text-decoration: none;
	}
	.side-foot a.with-n {
		justify-content: space-between;
	}
	.side-foot a .n {
		height: auto;
		padding: 0;
		color: var(--text-2);
	}
	.side-foot a.start .n {
		color: var(--accent);
		font-weight: 500;
	}
	.side-foot a.start[aria-current='page'] .n {
		color: var(--text-inverse);
	}
	.side-foot a.run .n {
		color: var(--accent);
		font-weight: 500;
	}
	.side-foot a.run[aria-current='page'] .n {
		color: var(--text-inverse);
	}
	.side-foot a .n.stale {
		opacity: 0.35;
	}
	.side-foot button {
		width: 100%;
		border: 0;
		background: none;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.rescan-note {
		padding: 0 24px 12px;
		font: 500 11px var(--font-mono);
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.side-foot a[aria-current='page'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.reveal-frame {
		position: fixed;
		inset: 0;
		box-shadow: var(--reveal-frame);
		pointer-events: none;
		z-index: 30;
	}
</style>
