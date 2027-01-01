<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import {
		SERVER_OUT,
		allScope,
		keptPlace,
		logsPlace,
		noAnswer,
		oneValue,
		signInsNeed,
		unsure,
		webviewWhere
	} from '$lib/web/words';
	import { updateRun } from '$lib/update-run.svelte';
	import { kindFacts } from '$lib/library/kinds';
	import { appUpdater } from '$lib/app/update.svelte';
	import { appLine, type AppUpdate } from '$lib/app/update';
	import { m } from '$lib/paraglide/messages';
	import { bytes, clockWord, dateWords, num } from '$lib/i18n/format';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import HelpMark from '$lib/components/help/HelpMark.svelte';
	import HelpSheet from '$lib/components/help/HelpSheet.svelte';
	import { onMount, tick } from 'svelte';
	import { enhance, deserialize } from '$app/forms';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import { page } from '$app/state';
	import { MediaQuery } from 'svelte/reactivity';
	import Band, { clearBandUrl } from '$lib/components/chrome/Band.svelte';
	import QrCode from '$lib/components/content/QrCode.svelte';
	import { offline } from '$lib/offline.svelte';
	import {
		SERVICE_NAME,
		TRACKERS,
		clock,
		unconfiguredDetail,
		unregisteredLine,
		type Service
	} from '$lib/library/tracking';
	import type { AccountView } from '$lib/server/tracking';
	import {
		DEVICE_KEYS,
		VALUES,
		deviceChanged,
		deviceName,
		deviceWord,
		equal,
		isChanged,
		movesLine,
		keptOf,
		ORIGINAL_ONLY,
		resetMoves,
		rowChanged,
		rowValues,
		scopeLabel,
		sectionChanged,
		sectionFor,
		sections as catalogSections,
		valueDef,
		valueLabel,
		type DeviceKind,
		type Json,
		type RowDef,
		type SectionDef,
		type SectionId,
		type ValueId,
		type Values
	} from '$lib/settings/catalog';
	import { deviceValues, plain, writeValue } from '$lib/settings/stamped';
	import { lostWords, saveActions, saveKeys, saves, type SaveItem } from '$lib/saves.svelte';
	import { mayLeave } from '$lib/cache/privacy';
	import {
		deviceId,
		onLocalChange,
		readLocal,
		syncDevice,
		thisKind,
		writeLocal
	} from '$lib/settings/local';
	import { audioLine, differ, inUse, overrideLine, subsLine, when } from '$lib/settings/lines';
	import { clampZoom, stepZoom, zoomLabel } from '$lib/reader/zoom';
	import { modeLine } from './mode-line';
	import { SIGNIN_PARAMS } from './settings-band';
	import {
		SUB_BGS,
		SUB_COLORS,
		SUB_OUTLINES,
		SUB_POSITIONS,
		SUB_STEPS,
		lookBackground,
		lookShadow,
		outlineAllowed,
		pressLook,
		readLook,
		sameLook,
		stepLook,
		subtitlePx,
		type SubColor,
		type SubLook,
		type SubOutline,
		type SubPosition
	} from '$lib/library/player';
	import { SIZE_MAX, SIZE_MIN, baseFontSize, deviceOf } from '$lib/reader/text';
	import { WebViewWatch } from '$lib/webview-watch.svelte';
	import { CHROMIUM_MB, sizeWords } from '$lib/webview';
	import type { WebViewView } from '$lib/server/engine/webview';
	import RemoveFolderSheet from '$lib/components/web/RemoveFolderSheet.svelte';
	import ServerRows from './ServerRows.svelte';
	import NightlyRow from './NightlyRow.svelte';
	import SaveRow from './SaveRow.svelte';
	import { when as savedWhen } from '$lib/components/library-file/words';
	import { FILE_LABEL } from '$lib/library-file/name';
	import NotReadSheet from '$lib/components/web/NotReadSheet.svelte';
	import OpenFolder from '$lib/components/web/OpenFolder.svelte';
	import CloudStart from '$lib/components/web/CloudStart.svelte';
	import RemoveCloudSheet from '$lib/components/web/RemoveCloudSheet.svelte';
	import { cloud as cloudState, refreshCloud, scanStarted } from '$lib/web/cloud/state.svelte';
	import { changeWay, scanCloud, signOut } from '$lib/web/cloud/page';
	import { SERVICES, SERVICE_NAME as CLOUD_NAME, type CloudService } from '$lib/web/cloud/services';
	import {
		keptLines,
		pickedLines,
		signedLine,
		upperName,
		type CloudAnswer
	} from '$lib/web/cloud/view';
	import { folder as folderState, refreshFolder } from '$lib/web/folder-state.svelte';
	import {
		askAgain as askFolder,
		notOpenedLine,
		openKeptFolder,
		scanFolder,
		share
	} from '$lib/web/folder';
	import { folderMeta, notReadMeta, size as folderSize } from '$lib/web/folder-view';
	import { browserName, browserWords } from '$lib/web/keep';
	import type { FolderAnswer } from '$lib/web/folder-view';
	import { askToKeep, keepLines, readKeep, type KeepLines, type KeepState } from '$lib/web/keep';
	import { keeping } from '$lib/app/keep.svelte';
	import {
		LIMITS,
		DATA_CHOICES,
		readKeepList,
		roomLeft,
		setKeepData,
		setKeepLimit,
		unkeepEverything,
		type KeepData,
		type KeepList
	} from '$lib/app/keep';
	import KeepSheet from '$lib/components/chrome/KeepSheet.svelte';

	/**
	 * SETTINGS, one page (doc/SETTINGS.md): every setting once, in eight
	 * sections, each row ending in where it's kept. A value off its default
	 * carries accent's rule and RESET; RESET SECTION applies at once and says
	 * what moved, with UNDO. No modal anywhere.
	 */
	let { data, form } = $props();
	/**
	 * WEBVIEW (doc/SETTINGS.md, "07 — BROWSE"): the server's view, and, while
	 * it changes (the engine restarting to take the switch, or Chromium
	 * downloading), the engine's own, asked every two seconds until it settles.
	 * The engine not answering counts as changing: a restart passes through it.
	 */
	const webview = new WebViewWatch();
	const settling = (v: WebViewView | null) =>
		!!v && (v.restarting || v.status === null || v.status.state === 'starting');
	$effect(() => {
		const v = data.webview;
		// A fresh load's view is the newest: the last poll's gives way to it.
		webview.view = null;
		if (!settling(v)) return;
		webview.start();
		return () => webview.stop();
	});
	$effect(() => {
		if (webview.view && !settling(webview.view)) webview.stop();
	});
	const wv = $derived(webview.view ?? data.webview);
	let webviewBusy = $state(false);
	const webviewPost = () => {
		webviewBusy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			webviewBusy = false;
		};
	};
	/**
	 * WI-FI (doc/WIFI.md): the server's view, overridden by ON,
	 * OFF and NEW CODE, and polled while the panel is open, so the code counts
	 * down by the minute and turns USED when a phone scans it.
	 */
	type Wifi = NonNullable<typeof data.wifi>;
	let wf = $derived<Wifi | null>(data.wifi);
	let wifiBusy = $state(false);
	/** The firewall's disclosure under the pairing panel, closed until asked. */
	let fwOpen = $state(false);
	async function wifiPost(action: 'on' | 'off' | 'code') {
		wifiBusy = true;
		// The first time on Windows, STARTING… stays long enough to read: that's
		// when the firewall dialog appears, maybe behind the browser.
		const hold =
			action === 'on' && wf?.firstTime && /Windows/.test(navigator.userAgent)
				? new Promise((ok) => setTimeout(ok, 4000))
				: null;
		try {
			// Asked at once: the dialog comes with the listening, the hold only keeps the words up.
			const [r] = await Promise.all([
				fetch('/api/wifi', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ action })
				}),
				hold
			]);
			if (r.ok) wf = (await r.json()) as Wifi;
		} finally {
			wifiBusy = false;
		}
	}
	$effect(() => {
		if (!wf?.on || data.viaLan) return;
		const usedBefore = wf.code?.state === 'used';
		const t = setInterval(async () => {
			// A late answer to an earlier ask: NEW CODE, ON or OFF answered while
			// this poll was out, and theirs is the newer view.
			const asked = wf;
			try {
				const r = await fetch('/api/wifi', { cache: 'no-store' });
				if (!r.ok || wf !== asked) return;
				const next = (await r.json()) as Wifi;
				if (wf !== asked) return;
				wf = next;
				// A phone just paired: its row appears in the list below.
				if (!usedBefore && next.code?.state === 'used') void refreshUnlessLeaving();
			} catch {
				// Not answering for a moment: the next tick tries again.
			}
		}, 5000);
		return () => clearInterval(t);
	});
	/**
	 * The TV's six digits where there is no WI-FI panel to carry them:
	 * a tailnet install. Their countdown is the page's own, ticked
	 * from the moment the server says they stop working -- the install has no
	 * `/api/wifi` to poll, and `/api/pair/tv` answers at the computer only.
	 * What the code itself is comes from `GET /settings/tv` (`refreshTv`).
	 */
	type Tv = NonNullable<typeof data.tv>;
	let tv = $derived<Tv | null>(data.tv);
	let tvBusy = $state(false);
	let tvNow = $state(Date.now());
	$effect(() => {
		if (!tv || tv.state !== 'live') return;
		const t = setInterval(() => (tvNow = Date.now()), 15_000);
		return () => clearInterval(t);
	});
	const tvLive = (t: Tv) => t.state === 'live' && tvNow < t.expiresAt;
	const tvMinutes = (t: Tv) => Math.max(0, Math.ceil((t.expiresAt - tvNow) / 60_000) - 1);
	/**
	 * A TV that pairs with the code, or burns it, while SETTINGS stays open
	 * changes nothing on this page by itself, and a spent code left showing as
	 * live invites a second TV to type it. So the row asks the server
	 * what the code is now: every 5 s while it shows anything but a burned code
	 * and the page is in view, and once whenever the window regains focus or the page
	 * becomes visible again. The user usually keeps SETTINGS in front while
	 * typing on the TV, so focus alone would miss the common case.
	 *
	 * The answer is drawn as it is. Only a code that has just become USED
	 * reloads the page's data, so the TV that paired joins the list below (the
	 * WI-FI panel's `usedBefore`). A burned or expired code stays on the row,
	 * and a reload of the page's data leaves it so: only a real visit renews
	 * (`settingsVisit`). A new code comes from NEW CODE, from opening
	 * SETTINGS again, or from the TV's own /pair/tv (`renewForTv`), in
	 * place of none, a merely expired one, or one used over 2 minutes ago,
	 * which the 5 s poll then draws. The row is asked about with no code at
	 * all too (`data.tvHere`): after a restart the server has none
	 * until a visit or a TV makes one.
	 *
	 * An answer is about the code the row showed when it asked. If NEW CODE (or
	 * any reload of the page's data) replaced `tv` while it was out, the answer
	 * is the old code's, burned or used, and drawing it would put the old code
	 * back over the new live one. `tv` is a `$derived` that the reload
	 * recomputes to a new object and this assigns, so identity is the test:
	 * nothing else writes it.
	 */
	async function refreshTv() {
		const before = tv;
		if (!data.tvHere) return;
		try {
			const r = await fetch('/settings/tv', { cache: 'no-store' });
			if (!r.ok || tv !== before) return;
			const { tv: next } = (await r.json()) as { tv: Tv | null };
			if (tv !== before) return;
			if (next?.code === before?.code && next?.state === before?.state) return;
			tv = next;
			if (next?.state === 'used' && before?.state !== 'used') await refreshUnlessLeaving();
		} catch {
			// Not answering for a moment: the next tick, or the next focus, asks again.
		}
	}
	// Keyed on the state alone, not `tvLive`: that reads the 15 s countdown, which
	// would tear the interval down and rebuild it, losing one tick in three.
	// Every state but burned is asked about, and so is no code at all: an
	// unpaired TV opening /pair/tv makes a new code in place of none, a merely
	// expired one, or one used over 2 minutes ago (`renewForTv`), and
	// says THE NEW ONE IS ON THE COMPUTER, so the row must draw it without
	// waiting for a focus the user, typing on the TV, never gives (else a
	// second TV paired with SETTINGS left on ✓ USED). A burned code is not
	// asked about: only the computer replaces it, and its own actions (NEW CODE,
	// a real visit) redraw the row.
	const tvPolls = $derived(data.tvHere && tv?.state !== 'burned');
	$effect(() => {
		if (!tvPolls) return;
		const t = setInterval(() => {
			if (document.visibilityState === 'visible') void refreshTv();
		}, 5000);
		return () => clearInterval(t);
	});
	const tvBack = () => {
		if (document.visibilityState === 'visible') void refreshTv();
	};
	async function newTvCode() {
		tvBusy = true;
		try {
			await act('tvCode', []);
		} finally {
			tvBusy = false;
		}
	}
	/**
	 * Arriving here from another screen is a real visit, which renews a spent
	 * code: opened as a document, the load itself renews; arrived at by
	 * a client-side navigation, the load was a data request like any reload of
	 * this page's data, which must not renew, so the page says so itself with
	 * `?/renew` and then reloads to draw the result (`act`). Not on a change of
	 * this page's own URL (`?section=`), not where neither row is drawn, and
	 * not over Wi-Fi, where `?/renew` renews nothing. Whether the TV's
	 * row is here is the server's `tvHere`, never `data.tv`: after a restart
	 * there is no code, so `data.tv` is null on exactly the visit that must
	 * make one.
	 */
	afterNavigate((nav) => {
		if (nav.type === 'enter' || nav.from?.route.id === nav.to?.route.id) return;
		if (data.viaLan || (!data.wifi && !data.tvHere)) return;
		void act('renew', []);
	});

	const wifiMeta = (w: Wifi) => {
		if (w.reach === 'public') return m.settings_wifi_public({ address: String(w.address) });
		if (!w.on) return m.settings_wifi_off_meta();
		if (wifiBusy && !w.listening) return m.settings_wifi_turning_on();
		return m.settings_wifi_on_meta();
	};
	/** A paired phone's line in DEVICES. */
	const pairedMeta = (p: { address: string; pairedAt: number }, mine: boolean, n: number) => {
		const w = wf;
		if (w?.changed && p.address.startsWith(`${w.changed.from}:`))
			return m.settings_paired_at_scan({ address: w.changed.from });
		if (w && !w.on) return m.settings_paired_wifi_off();
		if (w && !w.listening) return m.settings_paired_no_address();
		// No WI-FI panel means it paired on the tailnet: the row says so.
		const door = w ? m.settings_over_wifi() : m.settings_over_tailscale();
		if (Date.now() - p.pairedAt < 60_000)
			return m.settings_paired_just({ door, changed: changedWord(n) });
		const line = m.settings_paired_when({ door, when: when(p.pairedAt) });
		return mine ? `${line} · ${m.settings_open_now()}` : line;
	};

	/** A "?"'s sheet, open on a topic's part (doc/HELP.md). */
	let helpAt = $state<{ topic: string; part: string } | null>(null);

	/** The PASSWORD row's open form, if any (doc/SIGN-IN.md). */
	let pw = $state<null | 'set' | 'remove'>(null);

	/**
	 * UPDATES (doc/UPDATES.md): the server's view, refreshed by CHECK and polled
	 * while an install runs. The installer stops this server and starts the new
	 * one, so the poll goes unanswered for a while, then reloads onto it.
	 */
	type Updates = NonNullable<typeof data.updates>;
	// The server's view, overridden by CHECK and the poll until the page loads again.
	let upd = $derived<Updates | null>(data.updates);
	let checkingUpdates = $state(false);
	async function checkUpdates() {
		checkingUpdates = true;
		try {
			const r = await fetch('/api/updates', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'check' })
			});
			if (r.ok) upd = (await r.json()) as Updates;
		} finally {
			checkingUpdates = false;
		}
	}
	// UPDATE runs the one loop the update modal runs too (lib/update-run.svelte.ts).
	function installUpdate() {
		const target = upd?.available?.version;
		if (target) void updateRun.start(target);
	}
	$effect(() => {
		if (updateRun.view) upd = updateRun.view;
	});
	// The band on the library has done its job once SETTINGS is open.
	$effect(() => {
		const v = data.updates?.available?.version;
		if (!v) return;
		try {
			localStorage.setItem('tsundoku.update.seen', v);
		} catch {
			// Storage refused: the band shows again, no harm.
		}
	});
	const updateLine = (u: Updates) => {
		const i = u.install;
		if (i?.phase === 'downloading')
			return m.update_app_downloading({
				pct: String(i.total ? Math.floor((i.bytes / i.total) * 100) : 0)
			});
		if (i?.phase === 'installing')
			return `${m.update_app_installing()} · ${m.update_band_reopen()}`;
		if (i?.phase === 'failed') return m.settings_update_failed({ error: i.error.toUpperCase() });
		if (u.available)
			return m.update_app_out({ version: u.available.version, date: u.available.date });
		if (u.error) return m.settings_update_couldnt({ error: u.error.toUpperCase() });
		return u.checkedAt
			? m.update_app_current({ when: when(u.checkedAt) })
			: m.update_app_not_checked();
	};

	// ---- where the page is drawn -------------------------------------------------------------
	const phone = new MediaQuery('(max-width: 599px)', false);
	const wide = new MediaQuery('(min-width: 1024px)', false);
	const desktop = new MediaQuery('(min-width: 1024px) and (pointer: fine)', false);
	/** The server is out of reach: nothing it keeps can change. */
	const off = $derived(offline.serverOut);
	/** No internet: what asks a catalogue waits, wherever the server runs. */
	const netOff = $derived(!offline.online);
	/** TMDB's row: its field open, what is typed, SHOW, the check under way, REMOVE asked. */
	let keyOpen = $state(false);
	let keyValue = $state('');
	let keyShown = $state(false);
	let keyChecking = $state(false);
	let keyRemoving = $state(false);
	/** Ranobe's row: the same five, for a token typed here (service-tokens.ts). */
	let rbOpen = $state(false);
	let rbValue = $state('');
	let rbShown = $state(false);
	let rbChecking = $state(false);
	let rbRemoving = $state(false);
	/** Kumiko's row: open, the token and deck typed, SHOW, REMOVE asked. */
	let kmOpen = $state(false);
	let kmToken = $state('');
	let kmDeck = $state('');
	let kmShown = $state(false);
	let kmRemoving = $state(false);
	/** The saved band's ✕: gone until the next save. */
	let keyBandGone = $state(false);
	$effect(() => {
		if (form?.tmdbKey === 'saved') keyBandGone = false;
	});
	/**
	 * DEVICES' SIGN OUT band: what it ended, and the sign-in it could not
	 * (doc/SIGN-IN.md). The server says which this install has; with neither,
	 * there is nothing more to say and no band.
	 */
	let signOutBandGone = $state(false);
	$effect(() => {
		if (form && 'signedOut' in form) signOutBandGone = false;
	});
	const signOutBand = $derived.by(() => {
		if (!form || !('signedOut' in form) || !form.ends || signOutBandGone) return null;
		const title = m.settings_signed_out({
			device: (form.signedOut || m.settings_that_device()).toUpperCase()
		});
		return form.ends === 'password'
			? { title, detail: m.settings_signed_out_password(), change: true }
			: { title, detail: m.settings_signed_out_token(), change: false };
	});
	/** The band's CHANGE PASSWORD: the PASSWORD row's own form, which asks for the current one. */
	async function changePassword() {
		pw = 'set';
		await tick();
		document.getElementById('pw-current')?.scrollIntoView({ block: 'center' });
		document.getElementById('pw-current')?.focus({ preventScroll: true });
	}

	// ---- this device, and the one shown -------------------------------------------------
	let myId = $state('');
	let myKind = $state<DeviceKind>('tablet');
	/** This browser's storage, by key: what its rows read. */
	let local = $state<Record<string, Json>>({});
	let showing = $state<string | null>(null);
	/** The band's height while another device is shown, which the index and every scroll clear. */
	let bandH = $state(0);
	const readAll = () =>
		Object.fromEntries(
			DEVICE_KEYS.flatMap((k) => {
				const v = readLocal<Json | undefined>(k, undefined);
				return v === undefined ? [] : [[k, v]];
			})
		);
	onMount(() => {
		myId = deviceId();
		myKind = thisKind();
		local = readAll();
		const stop = onLocalChange(() => (local = readAll()));
		// A visit here checks in, so the DEVICES section lists this one as it is now.
		void syncDevice({ register: true }).then((ok) => {
			if (ok) void refreshUnlessLeaving();
		});
		return stop;
	});

	/**
	 * `?section=` opens the page at that section (SEARCH's `/settings watching`,
	 * doc/SETTINGS.md). After a navigation, not on mount: arriving by a
	 * client-side navigation, SvelteKit puts the scroll back at the top after
	 * the page has mounted, which undid a scroll made in `onMount`. A change of
	 * this page's own URL keeps its place.
	 */
	afterNavigate((nav) => {
		if (nav.type !== 'enter' && nav.from?.route.id === nav.to?.route.id) return;
		const target = sectionFor(page.url.searchParams.get('section') ?? '');
		if (target) document.getElementById(`s-${target}`)?.scrollIntoView();
	});
	const other = $derived(
		showing && showing !== myId ? (data.devices.find((d) => d.id === showing) ?? null) : null
	);
	const store = $derived(other ? plain(other.settings) : local);
	const deviceIds = (Object.keys(VALUES) as ValueId[]).filter(
		(id) => valueDef(id).where === 'device'
	);
	/**
	 * What the page draws: the stored values with what waits on this device to
	 * be sent over them (doc/SETTINGS.md, "Offline"), so a row, its RESET and a
	 * second step all start from the value last set.
	 */
	const values = $derived<Values>({
		...data.values,
		...waitingLibrary(),
		...deviceValues(deviceIds, waitingStore())
	});
	const shownKind = $derived(other ? other.kind : myKind);
	const devName = $derived(deviceName(shownKind, !other));

	/**
	 * The web edition keeps the library in this browser's own storage, which
	 * the browser may clear (doc/WEB-EDITION.md, "Keeping the library"): 05 —
	 * LIBRARY says where it is kept and who can clear it, and a standing band
	 * says so when the browser refused to keep it. The self-hosted app's
	 * library is a file on the computer, so none of this is drawn there.
	 */
	let keep = $state<KeepState | null>(null);
	const storeLines = $derived(
		keep
			? keepLines(
					data.edition,
					keep,
					devName,
					data.save.last
						? m.keep_saved({ when: savedWhen(data.save.last.at) })
						: m.keep_never_saved()
				)
			: null
	);
	if (__WEB_EDITION__) onMount(() => void readKeep().then((k) => (keep = k)));
	async function askAgain() {
		keep = await askToKeep();
	}
	/**
	 * The folder of the reader's own, in the web edition (doc/WEB-FOLDER.md,
	 * "SETTINGS"; handoff `web-edition-folder`, Settings-Desktop and
	 * Settings-Tablet): FOLDER (or FILES, copied in on a phone or tablet) and
	 * NOT READ, beside KEPT and CLEARED BY.
	 */
	const picked = $derived(folderState.now);
	let removing = $state(false);
	let notReadOpen = $state(false);
	let wfShare = $state<{ quota: number; usage: number } | null>(null);
	let wfBrand = $state<string | null>(null);
	const wfBrowser = $derived(browserWords(wfBrand).caps);
	let wfNow = $state(Date.now());
	if (__WEB_EDITION__)
		onMount(() => {
			void refreshFolder();
			void share().then((x) => (wfShare = x));
			wfBrand = browserName(navigator.userAgent);
			const t = setInterval(() => (wfNow = Date.now()), 60_000);
			return () => clearInterval(t);
		});
	// The cloud services (doc/WEB-CLOUD.md, "SETTINGS"): one block of rows each.
	let removingCloud = $state<CloudService | null>(null);
	let cloudNotReadOpen = $state(false);
	let cloudNote = $state('');
	const cloudAnswers = $derived(cloudState.now);
	const cloudNotRead = $derived(
		cloudAnswers
			.filter((a) => a.present)
			.flatMap((a) => a.notRead.map((n) => ({ ...n, path: `${CLOUD_NAME[a.service]}/${n.path}` })))
	);
	if (__WEB_EDITION__) onMount(() => void refreshCloud());
	async function rescanCloud(service: CloudService) {
		cloudNote = '';
		const r = await scanCloud(service);
		if (r.started) scanStarted();
		await refreshCloud();
		if (!r.started) cloudNote = r.message ?? '';
	}
	async function changeCloudWay(a: CloudAnswer) {
		await changeWay(a.service, a.way === 'copy' ? 'cloud' : 'copy');
		await refreshCloud();
	}
	async function signOutCloud(service: CloudService) {
		await signOut(service);
		await refreshCloud();
	}
	/**
	 * What the folder's last press came to, under its rows, as `cloudNote` is
	 * under the services': a scan refused or lost with the tab, or a folder
	 * the library did not confirm. OPEN A FOLDER's compact press hands its own
	 * line here too, since its row goes once the folder is read again.
	 */
	let folderNote = $state('');
	/** The scan of the folder: nothing said once it starts, else why not. */
	async function scanSaying() {
		const r = await scanFolder();
		folderNote = r.started ? '' : (r.message ?? '');
	}
	/** CHANGE: another folder, the old one's series kept as REMOVE's default keeps them. */
	async function changeFolder() {
		folderNote = '';
		const r = await openKeptFolder();
		if (r.opened) await scanSaying();
		else folderNote = notOpenedLine(r);
		await refreshFolder();
	}
	async function rescanFolder() {
		folderNote = '';
		if (picked?.why === 'ask' || picked?.why === 'refused') await askFolder();
		await scanSaying();
		await refreshFolder();
	}
	// The kind alone, as DEVICES' label cell names it: PHONE, CELULAR.
	const kindWord = (k: DeviceKind) => deviceWord(k, '');

	// ---- setting ----------------------------------------------------------------------------
	async function act(name: string, fields: [string, string][]): Promise<boolean> {
		const body = new FormData();
		for (const [k, v] of fields) body.append(k, v);
		try {
			const res = await fetch(`?/${name}`, {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const r = deserialize(await res.text());
			await refreshUnlessLeaving();
			return r.type === 'success';
		} catch {
			return false;
		}
	}

	/** Who may leave a setting waiting on this device: reveal and incognito keep nothing. */
	const settingFacts = () => ({
		reveal: page.data.reveal === true,
		incognito: page.data.incognito === true
	});
	/**
	 * A value kept on the workstation, posted as `act` posts it. On the
	 * self-hosted app one nobody answered waits on the device, an item per
	 * value (doc/SETTINGS.md, "Offline"), and the page is not read again: with
	 * nobody answering, that read would put the error page up.
	 */
	async function saveSettings(
		name: 'set' | 'device',
		fields: [string, string][],
		items: Omit<SaveItem, 'url' | 'facts'>[]
	) {
		const url = `${resolve('/settings')}?/${name}`;
		const facts = settingFacts();
		const r = await saveActions(
			url,
			fields,
			items.map((i) => ({ ...i, url, facts }))
		);
		// Read again only when the workstation answered: with nobody answering
		// that read puts the error page up, whether the press waits or not.
		// One that could not wait ('lost') says so on its row (`rowLost`).
		if (r === true || r === false) await refreshUnlessLeaving();
	}
	/**
	 * The store the page draws and writes from: this device's, or the one shown
	 * with what waits for it on this device over it, so a field set while
	 * another of its key waits keeps the waiting one.
	 */
	function waitingStore(): Record<string, Json> {
		if (!other) return store;
		const st: Record<string, Json> = { ...store };
		for (const key of new Set(deviceIds.map((id) => valueDef(id).key))) {
			const w = saves.waitingValue(saveKeys.deviceSetting(other.id, key));
			if (w && 'v' in w) st[key] = JSON.parse(w.v) as Json;
		}
		return st;
	}
	/** The library's values waiting on this device: a reset is an id with no value. */
	function waitingLibrary(): Values {
		const out: Values = {};
		for (const id of Object.keys(VALUES) as ValueId[]) {
			if (valueDef(id).where !== 'library') continue;
			const w = saves.waitingValue(saveKeys.setting(id));
			if (w) out[id] = 'v' in w ? (JSON.parse(w.v) as Json) : undefined;
		}
		return out;
	}
	/**
	 * Whether the row's last press got no answer and could not wait
	 * (`saves.lost`, marked by `saveActions`): nothing was kept and nothing
	 * will be sent, so its scope cell says NOT SAVED until it is pressed again.
	 */
	function rowLost(row: RowDef): boolean {
		return rowValues(row).some((id) => {
			const d = valueDef(id);
			if (d.where === 'library') return saves.lost(saveKeys.setting(id));
			return !!other && saves.lost(saveKeys.deviceSetting(other.id, d.key));
		});
	}
	/** Whether [id]'s value waits on this device to be sent. */
	function waitsFor(id: ValueId): boolean {
		const d = valueDef(id);
		if (d.where === 'library') return saves.waits(saveKeys.setting(id));
		return !!other && saves.waits(saveKeys.deviceSetting(other.id, d.key));
	}

	/** Set or reset (undefined) several values at once: the library's in one request. */
	async function setValues(changes: { id: ValueId; v: Json | undefined }[]) {
		const lib = changes.filter((c) => valueDef(c.id).where === 'library');
		const dev = changes.filter((c) => valueDef(c.id).where === 'device');
		let st = waitingStore();
		for (const c of dev) {
			const key = valueDef(c.id).key;
			const v = writeValue(c.id, st, c.v);
			st = { ...st, [key]: v };
			if (other) {
				const fields = { device: other.id, key, v: JSON.stringify(v) };
				await saveSettings('device', Object.entries(fields), [
					{ key: saveKeys.deviceSetting(other.id, key), fields }
				]);
			} else writeLocal(key, v === null ? undefined : v);
		}
		const sets = lib.filter((c) => c.v !== undefined);
		const resets = lib.filter((c) => c.v === undefined);
		// A reset is an id with no value: the one request, or each item, says so.
		if (sets.length)
			await saveSettings(
				'set',
				sets.flatMap((c): [string, string][] => [
					['id', c.id],
					['v', JSON.stringify(c.v)]
				]),
				sets.map((c) => ({
					key: saveKeys.setting(c.id),
					fields: { id: c.id, v: JSON.stringify(c.v) }
				}))
			);
		if (resets.length)
			await saveSettings(
				'set',
				resets.map((c): [string, string] => ['id', c.id]),
				resets.map((c) => ({ key: saveKeys.setting(c.id), fields: { id: c.id } }))
			);
	}
	const set = (id: ValueId, v: Json) =>
		setValues([{ id, v: equal(v, valueDef(id).def) ? undefined : v }]);

	// ---- resetting, with UNDO ------------------------------------------------------------------
	/** What a RESET just moved, on the section (RESET SECTION) or on its row. Gone when the page is left. */
	let band = $state<{ at: string; a: string; b: string; undo: { id: ValueId; v: Json }[] } | null>(
		null
	);
	function reset(rows: RowDef[], at: string, a: string) {
		const moves = resetMoves(rows, values);
		if (!moves.length) return;
		const undo = moves.map((m) => ({ id: m.id, v: values[m.id] as Json }));
		band = { at, a, b: movesLine(moves), undo };
		void setValues(moves.map((m) => ({ id: m.id, v: undefined })));
	}
	function undo() {
		if (!band) return;
		const u = band.undo;
		band = null;
		void setValues(u);
	}

	// ---- lists behind N SERIES DIFFER → ---------------------------------------------------
	let open = $state<string | null>(null);
	type Item = { href: string; t: string; v: string; ids: number[] };
	function itemsOf(row: RowDef): { what: string; items: Item[] } | null {
		const href = (id: number) => resolve('/series/[id]', { id: String(id) });
		if (row.overrides === 'audio' || row.overrides === 'subs') {
			const what = row.overrides;
			return {
				what,
				items: data.lists[what].map((o) => ({
					href: href(o.seriesId),
					t: o.title,
					v: overrideLine(what, o.value, o.chosenAt),
					ids: [o.seriesId]
				}))
			};
		}
		if (row.overrides === 'mode') {
			const novel = row.id === 'layout';
			return {
				what: 'mode',
				items: data.lists.mode
					.filter((o) => (kindFacts(o.kind).medium === 'text') === novel)
					.map((o) => ({
						href: href(o.seriesId),
						t: o.title,
						v: modeLine(o),
						ids: [o.seriesId]
					}))
			};
		}
		return null;
	}
	function differCount(row: RowDef): number {
		if (row.overrides === 'mode')
			return row.id === 'layout'
				? (data.counts.mode.novel ?? 0)
				: (data.counts.mode.manga ?? 0) +
						(data.counts.mode.manhwa ?? 0) +
						(data.counts.mode.doujin ?? 0);
		if (row.overrides === 'audio') return data.counts.audio;
		if (row.overrides === 'subs') return data.counts.subs;
		if (row.overrides === 'edition') return data.counts.edition;
		return 0;
	}
	async function clear(what: string, ids: number[]) {
		await act('clear', [
			['what', what],
			...ids.map((id): [string, string] => ['series', String(id)])
		]);
	}

	// ---- what a row says ------------------------------------------------------------------------
	function metaOf(row: RowDef): string {
		if (row.id === 'audio')
			return audioLine((data.values['anime.audio'] as string) || undefined, data.last.audio);
		if (row.id === 'subtitles') {
			const s = data.values['anime.subs'] as string | undefined;
			return subsLine({ subs: s ? (s === 'off' ? null : s) : undefined }, { subs: data.last.subs });
		}
		if (row.id === 'audio-kept')
			return values['dl.audio'] === ORIGINAL_ONLY
				? m.settings_meta_audio_original()
				: values['dl.audio']
					? m.settings_meta_audio_kept()
					: m.settings_meta_audio_every();
		if (phone.current && row.id === 'mode') return '';
		if (phone.current && row.id === 'look') return m.settings_meta_look_phone();
		return row.meta ?? '';
	}
	/**
	 * The value a segment shows pressed: the set one (or the one waiting on
	 * this device to be sent: `values`), else what stands in for an unset default.
	 */
	function shown(id: ValueId): Json {
		const v = values[id];
		if (v !== undefined) return v;
		return valueDef(id).def;
	}
	/**
	 * A row the workstation keeps, with it out of reach. Its value still
	 * changes and waits on this device; only the series that differ (their
	 * list and CLEAR) need the workstation.
	 */
	const needsWorkstation = (row: RowDef) => off && (row.where === 'all' || row.where === 'default');
	/** Whether a change may wait on this device at all: never with reveal or incognito on. */
	const canWait = $derived(mayLeave(settingFacts()));
	/**
	 * A row the workstation keeps that cannot wait now: dimmed and disabled,
	 * as every such row was offline before changes could wait.
	 */
	const cantWait = (row: RowDef) => needsWorkstation(row) && !canWait;
	function scopeOf(row: RowDef): string {
		if (cantWait(row)) return row.where === 'all' ? SERVER_OUT.allNeeds : SERVER_OUT.defaultNeeds;
		if (needsWorkstation(row)) return row.where === 'all' ? SERVER_OUT.all : SERVER_OUT.default;
		return scopeLabel(row, devName, data.edition);
	}
	const resetWord = (row: RowDef) => row.reset ?? m.settings_reset();

	// ---- the zoom cells and the novel size ----------------------------------------------------
	const zoomOf = (id: ValueId) => (typeof values[id] === 'number' ? (values[id] as number) : 1);
	const sizeDevice = $derived(
		other
			? other.kind === 'phone'
				? 'phone'
				: other.kind === 'desktop' || other.kind === 'tv'
					? 'landscape'
					: 'tablet'
			: typeof window === 'undefined'
				? 'tablet'
				: deviceOf(innerWidth, innerHeight)
	);
	const size = $derived(
		typeof values['text.size'] === 'number'
			? (values['text.size'] as number)
			: baseFontSize(sizeDevice)
	);
	const stepSize = (d: 1 | -1) =>
		set('text.size', Math.min(SIZE_MAX, Math.max(SIZE_MIN, size + d)));

	// ---- the subtitle look (03's LOOK; doc/SETTINGS.md) ----------------------------------------
	/** The library's look, as the player draws it: unset is today's. */
	const look = $derived(readLook(JSON.stringify(values['anime.look'] ?? null)));
	/**
	 * The preview's line, at this device's size as a share of its picture,
	 * drawn into a 132px frame: a phone's turned picture is 390px with a 20px
	 * line, a tablet's 720 with 30.
	 */
	const lookScale = $derived(
		sizeDevice === 'phone' ? { base: 20, pic: 390 } : { base: 30, pic: 720 }
	);
	const previewPx = $derived(
		Math.max(7, Math.round((subtitlePx(look.size, lookScale.base) * 132) / lookScale.pic))
	);
	const lookPx = $derived(
		sizeDevice === 'phone'
			? m.settings_look_px_phone({
					a: String(subtitlePx(look.size, 20)),
					b: String(subtitlePx(look.size, 14))
				})
			: (sizeDevice === 'tablet' ? m.settings_look_px_tablet : m.settings_look_px_other)({
					a: String(subtitlePx(look.size, 30)),
					b: String(subtitlePx(look.size, 26))
				})
	);
	/** Each value's word, called where drawn so it follows the reader's language. */
	const OUTLINE_WORD: Record<SubOutline, () => string> = {
		none: m.settings_look_none,
		shadow: m.settings_look_shadow,
		thin: m.settings_look_thin,
		thick: m.settings_look_thick
	};
	const POSITION_WORD: Record<SubPosition, () => string> = {
		bottom: m.settings_look_bottom,
		raised: m.settings_look_raised,
		top: m.settings_look_top
	};
	const COLOR_WORD: Record<SubColor, () => string> = {
		white: m.settings_look_white,
		soft: m.settings_look_soft,
		yellow: m.settings_look_yellow,
		cyan: m.settings_look_cyan
	};
	// Keyed by `field`, never by the label: the label is a word in the reader's language.
	const LOOK_GROUPS = [
		{
			k: m.settings_look_background,
			field: 'bg',
			opts: SUB_BGS.map((v) => ({
				v,
				t: () =>
					v === 'none' ? m.settings_look_none() : v === 100 ? m.settings_look_solid() : `${v}%`
			}))
		},
		{
			k: m.settings_look_outline,
			field: 'outline',
			opts: SUB_OUTLINES.map((v) => ({ v, t: OUTLINE_WORD[v] }))
		},
		{
			k: m.settings_look_position,
			field: 'pos',
			opts: SUB_POSITIONS.map((v) => ({ v, t: POSITION_WORD[v] }))
		}
	] as const;
	/**
	 * A press on the row: the look with one field changed, through the
	 * player's own rule. Taking the box away with no outline moves it to THIN,
	 * and the row's band says so with UNDO, which puts the look back.
	 */
	function pressLookRow<K extends keyof SubLook>(field: K, v: SubLook[K]) {
		const r = pressLook(look, field, v);
		if (sameLook(r.look, look)) return;
		if (r.moved)
			band = {
				at: 'look',
				a: m.settings_look_moved({ from: OUTLINE_WORD[look.outline]() }),
				b: m.settings_look_moved_why(),
				undo: [{ id: 'anime.look', v: { ...look } as Json }]
			};
		else if (band?.at === 'look') band = null;
		void set('anime.look', { ...r.look } as Json);
	}
	function stepLookRow(by: -1 | 1) {
		if (band?.at === 'look') band = null;
		void set('anime.look', { ...stepLook(look, by) } as Json);
	}

	// ---- AUDIO KEPT ------------------------------------------------------------------------
	const KEPT_CHIPS = ['EN', 'ES', 'PT', 'FR', 'DE', 'IT', 'AR'];
	const kept = $derived(
		keptOf((values['dl.audio'] as string | undefined) ?? '') ?? [...KEPT_CHIPS]
	);
	function toggleKept(l: string) {
		const next = kept.includes(l) ? kept.filter((x) => x !== l) : [...kept, l];
		// Every chip kept is every track kept, the default; none is the original alone.
		const all = KEPT_CHIPS.every((c) => next.includes(c));
		void set(
			'dl.audio',
			all ? '' : next.length ? KEPT_CHIPS.filter((c) => next.includes(c)).join(',') : ORIGINAL_ONLY
		);
	}

	// ---- the section index (landscape and desktop) ----------------------------------------------
	let active = $state<SectionId>('images');
	let io: IntersectionObserver | null = null;
	onMount(() => {
		io = new IntersectionObserver(
			(entries) => {
				const seen = entries.filter((e) => e.isIntersecting);
				if (seen.length) active = seen[0].target.id.slice(2) as SectionId;
			},
			{ rootMargin: '-20% 0px -70% 0px' }
		);
		for (const s of catalogSections()) {
			const el = document.getElementById(`s-${s.id}`);
			if (el) io!.observe(el);
		}
		return () => io?.disconnect();
	});

	/**
	 * A tap on the index scrolls to its section, and the address takes its hash
	 * in place: a section is a place on this screen, not a screen. Pushed, as a
	 * plain hash link is, every tap would be a history entry that the app never
	 * notes, so ← LIBRARY and the browser's back would land on this page again
	 * before they reached the library (doc/SETTINGS.md, "Layout").
	 */
	function toSection(e: MouseEvent, id: SectionId) {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
			return;
		const el = document.getElementById(`s-${id}`);
		if (!el) return;
		e.preventDefault();
		el.scrollIntoView();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own URL
		replaceState(`${location.pathname}${location.search}#s-${id}`, page.state);
	}

	// The page scrolls a section or a focused control to the window's top, which
	// is behind the band while one stays there.
	$effect(() => {
		if (!other || !bandH) return;
		const root = document.documentElement;
		const was = root.style.scrollPaddingTop;
		root.style.scrollPaddingTop = `${bandH}px`;
		return () => {
			root.style.scrollPaddingTop = was;
		};
	});

	const sections = $derived(
		catalogSections().filter(
			(s) => (s.id !== 'browse' || data.browse) && (s.id !== 'phone' || keeping.state !== null)
		)
	);
	const titleOf = (s: SectionDef) =>
		s.id === 'phone'
			? keeping.tablet
				? deviceName('tablet', true)
				: s.title
			: phone.current && s.short
				? s.short
				: s.title;

	// ---- 09 — THIS PHONE (doc/OFFLINE.md, "Kept on the phone") -----------
	// Only the app answers `keepState`; anywhere else the section is never drawn.
	$effect(() => keeping.follow());
	/** Every computer's kept series, for the count: `keepState` knows only this one's. */
	let keptList = $state<KeepList | null>(null);
	async function readList() {
		keptList = await readKeepList();
	}
	let phoneShown = false;
	$effect(() => {
		if (!keeping.state || phoneShown) return;
		phoneShown = true;
		void readList();
		// Drawn after the first answer, so the observer and a #s-phone link
		// (the series' RAISE THE LIMIT) find it only now.
		void tick().then(() => {
			const el = document.getElementById('s-phone');
			if (!el) return;
			io?.observe(el);
			if (location.hash === '#s-phone') el.scrollIntoView();
		});
	});
	const keptSeriesN = $derived(keptList ? keptList.series.filter((r) => r.kept > 0).length : 0);
	function setLimit(bytes: number) {
		setKeepLimit(bytes);
		keeping.kick();
	}
	function setData(d: KeepData) {
		setKeepData(d);
		keeping.kick();
	}
	const DATA_WORD: Record<KeepData, () => string> = {
		no: m.keep_data_no,
		chapters: m.keep_data_chapters,
		all: m.keep_data_all
	};
	let removeAsk = $state(false);
	async function removeEverything() {
		await unkeepEverything();
		removeAsk = false;
		keeping.kick();
		await readList();
	}

	// ---- CATALOGUES (doc/TRACKING.md) -----------------------------------
	const DAY = 24 * 3600_000;
	function accountMeta(a: AccountView): { text: string; alert: boolean } {
		if (!a.configured) return { text: unregisteredLine(data.edition), alert: false };
		if (!a.userName)
			return {
				text: m.settings_acct_shown({ count: a.linked, n: num(a.linked) }),
				alert: false
			};
		const head =
			a.service === 'anilist'
				? `${m.settings_main_list()} · ${m.settings_read_written()}`
				: m.settings_read_written();
		if (a.failed.count)
			return {
				text: `${m.settings_acct_not_sent({ count: a.failed.count, n: num(a.failed.count) })} · ${a.failed.error ?? m.settings_did_not_answer()}${a.failed.at ? ` · ${clock(a.failed.at)}` : ''}`,
				alert: true
			};
		// AniList's token lasts a year, with no refresh: say so a month ahead.
		if (a.service === 'anilist' && a.expiresAt && a.expiresAt - Date.now() < 30 * DAY)
			return {
				text: `${head} · ${m.settings_signin_runs_out({ date: dateWords(a.expiresAt) })}`,
				alert: true
			};
		if (a.waiting)
			return {
				text: `${head} · ${m.settings_acct_waiting({ n: num(a.waiting) })}`,
				alert: false
			};
		return {
			text: `${head} · ${a.listReadAt ? m.settings_list_read({ time: clock(a.listReadAt) }) : m.settings_all_sent()}`,
			alert: false
		};
	}
	const rb = $derived(data.catalogues.ranobe);
	/** A TV's line for a token or key it can't type: where to add one. */
	const addElsewhere = () =>
		m.settings_add_elsewhere({
			settings: m.name_settings(),
			catalogues: m.settings_s_catalogues()
		});
	const rbSend = $derived.by((): { text: string; alert: boolean } => {
		if (rb.failed.count)
			return {
				text: `${m.settings_rb_not_sent({ count: rb.failed.count, n: num(rb.failed.count) })} · ${rb.failed.error ?? m.settings_rb_did_not_answer()}${rb.failed.at ? ` · ${clock(rb.failed.at)}` : ''}`,
				alert: true
			};
		return {
			text: `${m.settings_rb_novels()} · ${m.settings_read_written()} · ${rb.lastSent ? m.settings_last_sent({ time: clock(rb.lastSent) }) : m.settings_nothing_sent_yet()}`,
			alert: false
		};
	});
	const rbPassHead = $derived(
		`${rb.passAt ? m.settings_last_pass({ time: clock(rb.passAt) }) : m.settings_no_pass_yet()} · ${m.settings_n_linked({ count: rb.linked, n: num(rb.linked) })}`
	);
	const signinBand = $derived.by(() => {
		const s = data.signin;
		if (!s) return null;
		const name = SERVICE_NAME[s.service as Service] ?? s.service.toUpperCase();
		if (s.outcome === 'ok')
			return { title: m.settings_signed_in_to({ name }), detail: m.settings_list_being_read() };
		if (s.outcome === 'refused')
			return { title: m.settings_signin_cancelled({ name }), detail: m.save_nothing_changed() };
		if (s.outcome === 'unconfigured')
			return { title: m.settings_not_set_up({ name }), detail: unconfiguredDetail(data.edition) };
		// The answer was lost with the tab that ran the server: the sign-in may
		// have been kept (the TRACKING row below says), so it is not called failed.
		if (s.outcome === 'unsure')
			return {
				title: `${name} · ${unsure(data.edition, 'change')}`,
				detail: noAnswer(data.edition)
			};
		return { title: m.settings_signin_failed({ name }), detail: m.settings_nothing_changed_try() };
	});

	// ---- DEVICES ---------------------------------------------------------------------------------
	const changedOn = (settings: Record<string, Json>) =>
		deviceChanged(deviceValues(deviceIds, settings));
	const myChanged = $derived(changedOn(local));
	const changedWord = (n: number) =>
		n === 0
			? m.settings_nothing_changed()
			: n === 1
				? m.settings_one_changed()
				: m.settings_n_changed({ n });
	const others = $derived(data.devices.filter((d) => d.id !== myId));
	async function startFromDevice(from: string) {
		if (
			await act('startFrom', [
				['device', myId],
				['from', from]
			])
		)
			await syncDevice();
		local = readAll();
	}
</script>

<svelte:head><title>{m.settings_doc_title()}</title></svelte:head>
<!-- The DEVICES row's TV code, asked again when the user comes back. -->
<svelte:window onfocus={tvBack} />
<svelte:document onvisibilitychange={tvBack} />

<div
	class="settings"
	class:phone={phone.current}
	class:wide={wide.current}
	class:desk={desktop.current}
>
	<div class="bar">
		{#if !desktop.current}
			<a class="back" href={resolve('/')} use:backLink={{ back: m.name_back() }}
				><span class="arrow">←</span><span data-back-word>{m.name_library()}</span></a
			>
		{/if}
		<h1>{m.name_settings()}</h1>
		<div class="dev" class:ink={!!other}>
			{other ? m.settings_showing_bar({ kind: kindWord(other.kind) }) : devName}
		</div>
	</div>

	<!-- The way back to GET STARTED, while step 04's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />

	{#if signinBand}<Band
			title={signinBand.title}
			detail={signinBand.detail}
			ondismiss={() => clearBandUrl(SIGNIN_PARAMS)}
		/>{/if}

	{#if form?.tmdbKey === 'saved' && !keyBandGone}
		<!-- What the new key will look up; matches are only ever offered. -->
		{@const w = form.waiting}
		<Band
			title={m.settings_tmdb_saved()}
			detail={m.settings_tmdb_saved_detail({
				films: m.settings_tmdb_films({ count: w.films, n: num(w.films) }),
				shows: m.settings_tmdb_shows({ count: w.shows, n: num(w.shows) })
			})}
			ondismiss={() => (keyBandGone = true)}
		/>
	{/if}

	{#if other}
		<!-- It stays at the window's top: SHOW is pressed far down the page, in
		     DEVICES, and what it changes is everything above. -->
		<div class="topband stays" bind:offsetHeight={bandH}>
			<div class="tb-text">
				<div class="a">{m.settings_showing_head({ kind: kindWord(other.kind) })}</div>
				<div class="b">{m.settings_showing_detail()}</div>
			</div>
			<button type="button" class="tb-cell" onclick={() => (showing = null)}
				>{m.settings_back_to({ device: deviceName(myKind, true) })}</button
			>
		</div>
	{:else if off}
		<div class="topband">
			<div class="tb-text">
				<div class="a">{m.settings_offline()}</div>
				<div class="b">
					{devName}{canWait ? SERVER_OUT.rows : SERVER_OUT.rowsNeed}
				</div>
			</div>
		</div>
	{/if}

	<div class="body">
		{#if wide.current}
			<nav
				class="index"
				aria-label={m.settings_sections_aria()}
				style:top={other ? `${bandH}px` : null}
			>
				{#each sections as s (s.id)}
					{@const n = sectionChanged(s, values)}
					<a
						href="#s-{s.id}"
						onclick={(e) => toSection(e, s.id)}
						class:on={active === s.id}
						aria-current={active === s.id ? 'true' : undefined}
						><span>{s.n} {s.short ?? s.title}</span><span class="n"
							>{n ? m.settings_changed({ n }) : ''}</span
						></a
					>
				{/each}
			</nav>
		{/if}

		<div class="content">
			{#if storeLines?.band}
				<Band title={storeLines.band.title} detail={storeLines.band.detail} wrap>
					{#snippet action()}<button type="button" onclick={askAgain}>{m.keep_ask_again()}</button
						>{/snippet}
				</Band>
			{/if}
			{#if !wide.current}
				<div class="legend">
					<div class="lg">
						<div class="lg-a">{allScope(editionHere())}</div>
						<div class="lg-b">{oneValue(editionHere())}</div>
					</div>
					<div class="lg">
						<div class="lg-a">{devName}</div>
						<div class="lg-b">{m.settings_legend_device()}</div>
					</div>
					<div class="lg">
						<div class="lg-a">{m.settings_legend_default()}</div>
						<div class="lg-b">{m.settings_legend_default_b()}</div>
					</div>
				</div>
			{/if}

			{#each sections as s (s.id)}
				{@const n = sectionChanged(s, values)}
				<section id="s-{s.id}" aria-label="{s.n} — {titleOf(s)}">
					<div class="sec-head">
						<h2>{s.n} — {titleOf(s)}</h2>
						<span class="sec-right">
							{#if s.id === 'library'}<span>{m.settings_folded({ n: num(data.folded) })}</span>
							{:else if s.id === 'catalogues'}<span
									>{netOff
										? signInsNeed(editionHere())
										: m.settings_linked({
												linked: num(data.catalogues.linked),
												review: data.catalogues.toReview
											})}</span
								>
							{:else if s.id === 'browse' && data.browse}<span
									>{data.browse.chosen.map((l) => l.toUpperCase()).join(', ')}</span
								>
							{:else if s.id === 'devices'}<span
									>{m.settings_devices_kept({ n: data.devices.length })}</span
								>
							{:else if s.id === 'phone'}<span>{m.keep_settings_only()}</span>
							{:else if n}<span>{m.settings_changed({ n })} ·</span><button
									type="button"
									class="link"
									onclick={() =>
										reset(
											s.rows,
											s.id,
											n === 1 ? m.settings_section_reset_one() : m.settings_section_reset({ n })
										)}>{phone.current ? m.settings_reset() : m.settings_reset_section()}</button
								>{/if}
						</span>
					</div>
					{#if band && band.at === s.id}
						{@render resetBand()}
					{/if}
					{#if s.id === 'devices' && signOutBand}
						<Band
							title={signOutBand.title}
							detail={signOutBand.detail}
							wrap
							action={signOutBand.change ? changeCell : undefined}
							ondismiss={() => (signOutBandGone = true)}
						/>
					{/if}
					<div class="rows">
						{#each s.rows as row (row.id)}
							<!-- The web edition says who can clear the library right above the row that saves it. -->
							{#if row.id === 'save' && storeLines}{@render keptRows(storeLines)}{/if}
							{#if row.id === 'save'}
								<SaveRow
									row={data.save}
									edition={data.edition}
									reminding={data.reminding}
									dim={off}
									how={helpAt?.part === 'library-file'}
									onhow={() => (helpAt = { topic: 'backups', part: 'library-file' })}
								/>
							{:else if row.control.type === 'account'}
								{@render account(row)}
							{:else if s.id === 'browse'}
								{@render browseRow(row)}
							{:else}
								{@render settingRow(row)}
							{/if}
							{#if row.id === 'import' && data.nightly}
								<NightlyRow copy={data.nightly} />
							{/if}
							{#if band && band.at === row.id}
								{@render resetBand()}
							{/if}
						{/each}
						{#if s.id === 'library'}
							{#if __WEB_EDITION__ && picked?.present}{@render folderRows(
									picked
								)}{:else if __WEB_EDITION__ && picked}{@render noFolderRow()}{/if}
							<!-- SERVERS (doc/OPDS.md, "SETTINGS"): under FOLDER, every edition. -->
							<ServerRows
								servers={data.servers}
								kept={data.keptOffline}
								web={data.edition === 'web'}
								now={data.now}
								failed={form && 'opds' in form ? (form.opds ?? null) : null}
							/>
							{#if __WEB_EDITION__}{@render cloudRows()}{/if}
							{@render report()}
						{/if}
						{#if s.id === 'browse' && data.browse}
							{@render extensionsRow(data.browse.extensions)}
							{#if data.edition === 'web'}{@render cheerpjRow()}{/if}
							{#if wv}
								{@render webviewRow(wv)}
							{/if}
						{/if}
						{#if s.id === 'devices'}
							{#if wf}
								{@render wifiRow(wf)}
							{:else if data.tvHere}
								{@render tvRow(tv)}
							{/if}
							{@render devices()}
							{#if upd}
								{@render updates(upd)}
							{/if}
							{#if appUpdater.state}
								{@render thisApp(appUpdater.state)}
							{/if}
							{#if data.signIn}
								{@render signIn(data.signIn)}
							{/if}
						{/if}
						{#if s.id === 'phone' && keeping.state}
							{@render phoneRows(keeping.state)}
						{/if}
					</div>
				</section>
			{/each}
			<div class="end"></div>
		</div>
	</div>
</div>

{#snippet changeCell()}<button type="button" onclick={changePassword}
		>{m.settings_change_password()}</button
	>{/snippet}

{#snippet resetBand()}
	{#if band}
		<div class="secband" role="status">
			<div class="sb-text">
				<div class="a">{band.a}</div>
				<div class="b">{band.b}</div>
			</div>
			<button type="button" class="sb-cell" onclick={undo}>{m.settings_undo()}</button>
		</div>
	{/if}
{/snippet}

{#snippet scope(row: RowDef)}
	{@const n = differCount(row)}
	{@const list = itemsOf(row)}
	<span class="sa" class:quiet={row.where === 'all' || needsWorkstation(row)}>{scopeOf(row)}</span>
	{#if rowLost(row)}
		<span class="lost" role="status">{lostWords()}</span>
	{/if}
	{#if n && !needsWorkstation(row)}
		{#if list}
			<button
				type="button"
				class="sb"
				aria-expanded={open === row.id}
				onclick={() => (open = open === row.id ? null : row.id)}
				>{differ(n, row.overrides === 'edition' ? 'BOOK' : 'SERIES')}</button
			>
		{:else}
			<span class="sb plain">{differ(n, 'BOOK').replace(' →', '')}</span>
		{/if}
	{/if}
	{#if rowChanged(row, values) && !cantWait(row)}
		<button
			type="button"
			class="reset"
			onclick={() => reset([row], row.id, m.settings_row_reset({ label: row.label }))}
			>{resetWord(row)}</button
		>
	{/if}
{/snippet}

{#snippet settingRow(row: RowDef)}
	{@const c = row.control}
	{@const tall =
		(c.type === 'seg' && c.groups.length > 1) ||
		c.type === 'zoom' ||
		c.type === 'chips' ||
		c.type === 'look' ||
		open === row.id}
	{@const meta = metaOf(row)}
	{@const list = open === row.id ? itemsOf(row) : null}
	{@const dim = cantWait(row)}
	<div class="row" class:changed={rowChanged(row, values)} class:dim data-row={row.id}>
		<div class="label" class:tall data-short={row.short}><span class="full">{row.label}</span></div>
		<div class="ctl">
			{#if c.type === 'seg'}
				{#each c.groups as g (g.value)}
					<div class="seg" role="group" aria-label={g.k ?? row.label}>
						{#if g.k && !(phone.current && row.id === 'subtitles')}<div class="k">{g.k}</div>{/if}
						{#each g.opts as o (JSON.stringify(o.value))}
							{@const on = equal(shown(g.value), o.value)}
							<button
								type="button"
								aria-pressed={on}
								class:on
								class:waits={on && waitsFor(g.value)}
								disabled={dim}
								onclick={() => set(g.value, o.value)}
								>{phone.current && o.short ? o.short : o.label}</button
							>
						{/each}
					</div>
				{/each}
			{:else if c.type === 'chips'}
				<div class="chips">
					<button type="button" class="on locked" aria-pressed="true" disabled
						>{m.settings_chip_original()}</button
					>
					{#each KEPT_CHIPS as l (l)}
						{@const on = kept.includes(l)}
						<button
							type="button"
							aria-pressed={on}
							class:on
							class:waits={on && waitsFor('dl.audio')}
							disabled={dim}
							onclick={() => toggleKept(l)}>{on ? `✓ ${l}` : l}</button
						>
					{/each}
				</div>
			{:else if c.type === 'zoom'}
				<div class="zooms">
					{#each c.cells as z (z.value)}
						{@const v = zoomOf(z.value)}
						<div class="zoom" class:changed={isChanged(z.value, values[z.value])}>
							<div class="zh">
								<span>{z.h}</span><span class="flag"
									>{!other && inUse(z.value, phone.current) ? m.settings_in_use() : ''}</span
								>
							</div>
							<div class="zb">
								<button
									type="button"
									aria-label={m.settings_smaller()}
									onclick={() => set(z.value, clampZoom(stepZoom(v, -1)))}>−</button
								>
								<div class="zv">{zoomLabel(v)}</div>
								<button
									type="button"
									aria-label={m.settings_larger()}
									onclick={() => set(z.value, clampZoom(stepZoom(v, 1)))}>+</button
								>
							</div>
						</div>
					{/each}
				</div>
			{:else if c.type === 'step'}
				<div class="seg" role="group" aria-label={row.label}>
					<button type="button" disabled={size <= SIZE_MIN} onclick={() => stepSize(-1)}>A −</button
					>
					<button
						type="button"
						class:on={values['text.size'] !== undefined}
						aria-pressed={values['text.size'] !== undefined}
						>{m.settings_value_px({ n: String(size) })}</button
					>
					<button type="button" disabled={size >= SIZE_MAX} onclick={() => stepSize(1)}>A +</button>
				</div>
			{:else if c.type === 'look'}
				{@render lookControl(dim)}
			{:else if c.type === 'info'}
				<div class="info">
					{c.value === 'speed' ? '1×' : valueLabel(c.value, values[c.value])}
				</div>
			{/if}
			{#if meta}<div class="meta">{meta}</div>{/if}
			{#if list}
				<div class="list">
					{#each list.items as it (it.href)}
						<div class="item">
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in itemsOf -->
							<a href={it.href}><span class="it-t">{it.t}</span><span class="it-v">{it.v}</span></a>
							<button
								type="button"
								aria-label={m.settings_back_default_aria()}
								onclick={() => clear(list.what, it.ids)}>✕</button
							>
						</div>
					{/each}
					<div class="list-foot">
						<span>{differ(list.items.length).replace(' →', '')} · {m.settings_puts_one_back()}</span
						>
						<button
							type="button"
							class="link"
							onclick={() =>
								clear(
									list.what,
									list.items.flatMap((i) => i.ids)
								)}>{m.settings_clear_all({ n: num(list.items.length) })}</button
						>
					</div>
				</div>
			{/if}
			{#if phone.current}
				<div class="scope inline">{@render scope(row)}</div>
			{/if}
		</div>
		{#if !phone.current}
			<div class="scope">{@render scope(row)}</div>
		{/if}
	</div>
{/snippet}

<!--
	03's LOOK (the handoff's Sub-Settings): the line on a bright and a dark
	frame, redrawn on each press, then SIZE and the four groups. On a phone
	each group's label is a line above its cells.
-->
{#snippet lookControl(dim: boolean)}
	<div class="lprev" aria-hidden="true">
		{#each ['bright', 'dark'] as scene (scene)}
			<div class="lframe {scene}">
				<span class="ltag"
					>{scene === 'bright' ? m.settings_look_bright() : m.settings_look_dark()}</span
				>
				<div
					class="lline"
					data-look-preview={scene}
					style:font-size="{previewPx}px"
					style:color={SUB_COLORS[look.color]}
					style:background={lookBackground(look.bg)}
					style:text-shadow={lookShadow(look.outline)}
				>
					{m.settings_look_sample()}
				</div>
			</div>
		{/each}
	</div>
	<div class="lgrp">
		<div class="k">{m.settings_row_size()}</div>
		<div class="seg lsize" role="group" aria-label={m.settings_look_size_aria()}>
			<button
				type="button"
				aria-label={m.settings_smaller()}
				disabled={dim || look.size === SUB_STEPS[0]}
				onclick={() => stepLookRow(-1)}>−</button
			>
			<div class="lnow"><span>{look.size}%</span><span class="px">{lookPx}</span></div>
			<button
				type="button"
				aria-label={m.settings_larger()}
				disabled={dim || look.size === SUB_STEPS[SUB_STEPS.length - 1]}
				onclick={() => stepLookRow(1)}>+</button
			>
		</div>
	</div>
	<div class="lgrp">
		<div class="k">{m.settings_look_colour()}</div>
		<div class="seg" role="group" aria-label={m.settings_look_colour_aria()}>
			{#each Object.entries(SUB_COLORS) as [c, hex] (c)}
				{@const on = look.color === c}
				<button
					type="button"
					class="lsw"
					class:on
					aria-pressed={on}
					disabled={dim}
					onclick={() => pressLookRow('color', c as SubLook['color'])}
					><i style:background={hex} aria-hidden="true"></i>{COLOR_WORD[c as SubColor]()}</button
				>
			{/each}
		</div>
	</div>
	{#each LOOK_GROUPS as g (g.field)}
		<div class="lgrp">
			<div class="k">{g.k()}</div>
			<div class="seg" role="group" aria-label={g.k()}>
				{#each g.opts as o (o.v)}
					{@const on = look[g.field] === o.v}
					<button
						type="button"
						class:on
						aria-pressed={on}
						disabled={dim ||
							(g.field === 'outline' && !outlineAllowed(look.bg, o.v as SubLook['outline']))}
						onclick={() => pressLookRow(g.field, o.v as never)}>{o.t()}</button
					>
				{/each}
			</div>
		</div>
	{/each}
{/snippet}

{#snippet account(row: RowDef)}
	{#if row.id === 'import'}
		{@const last = data.lastImport}
		{@const lastLine = last
			? m.settings_import_last({
					what:
						last.app === 'tsundoku'
							? FILE_LABEL
							: m.settings_import_backup({ app: last.app.toUpperCase() }),
					date: dateWords(last.at),
					count: last.series,
					n: num(last.series)
				})
			: m.settings_no_import_yet()}
		<!-- On a TV: no button, and nothing to focus. -->
		<div class="row acct import" class:dim={off}>
			<div class="label">{m.open_bar()}</div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name">
							<span class="not-tv">{m.open_row_name()}</span><span class="tv-only"
								>{m.open_row_tv()}</span
							>
						</div>
						<div class="meta">{lastLine}</div>
					</div>
					<a class="cell acc not-tv" href={resolve('/import')}>{m.open_row_go()}</a>
				</div>
				<div class="meta not-tv">{m.open_row_note()}</div>
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa quiet">{allScope(data.edition)}</span><a
						class="sa not-tv"
						href={resolve('/import/log')}>{m.start_done_link_import()}</a
					>
				</div>{/if}
		</div>
	{:else if row.id === 'tmdb'}
		{@const k = data.catalogues.tmdb}
		{@const hm = clockWord}
		<!-- TMDB: a key typed here, checked with TMDB before it is kept
		     and never shown again. The environment's key wins and has no cells. A TV reads it. -->
		<div class="row acct tmdb" id="tmdb" class:dim={netOff && !keyOpen}>
			<div class="label">TMDB</div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name" class:muted={!k.source && !keyRemoving}>
							{keyRemoving
								? m.settings_key_remove_ask()
								: k.source === 'env'
									? m.settings_key_env({ end: k.endsIn })
									: k.source
										? m.settings_key_saved({ end: k.endsIn })
										: m.settings_no_key()}
						</div>
						<div class="meta" class:alert={!!k.refusedAt && !keyRemoving}>
							{#if keyRemoving}
								{m.settings_key_removing()}
							{:else if keyChecking}
								{m.settings_key_checking()}
							{:else if k.refusedAt}
								{m.settings_key_refused_at({ time: hm(k.refusedAt) })}
							{:else if k.source === 'env'}
								{m.settings_films_shows_env()}
							{:else if k.source}
								{m.settings_films_shows()}{k.checkedAt
									? ` · ${m.settings_checked_at({ time: hm(k.checkedAt) })}`
									: ''}
							{:else}
								<span class="not-tv">{m.settings_films_shows_free()}</span><span class="tv-only"
									>{addElsewhere()}</span
								>
							{/if}
						</div>
					</div>
					{#if keyRemoving}
						<button type="button" class="cell not-tv" onclick={() => (keyRemoving = false)}
							>{m.settings_keep()}</button
						>
						<form
							method="POST"
							action="?/tmdbKeyRemove"
							class="cell-form not-tv"
							use:enhance={() =>
								async ({ update }) => {
									keyRemoving = false;
									await update();
								}}
						>
							<button type="submit" class="cell">{m.settings_remove_key()}</button>
						</form>
					{:else if k.source === 'saved'}
						<button
							type="button"
							class="cell not-tv"
							class:acc={keyOpen || !!k.refusedAt}
							aria-expanded={keyOpen}
							onclick={() => (keyOpen = !keyOpen)}>{m.settings_replace()}</button
						>
						<button
							type="button"
							class="cell not-tv"
							onclick={() => ((keyRemoving = true), (keyOpen = false))}
							>{m.settings_remove()}</button
						>
					{:else if !k.source}
						<button
							type="button"
							class="cell not-tv"
							class:acc={keyOpen}
							aria-expanded={keyOpen}
							onclick={() => (keyOpen = !keyOpen)}>{m.settings_add_key()}</button
						>
					{/if}
				</div>
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa quiet">{allScope(data.edition)}</span>
				</div>{/if}
		</div>
		{#if keyOpen}
			<form
				method="POST"
				action="?/tmdbKey"
				class="pw-form not-tv"
				use:enhance={() => {
					keyChecking = true;
					return async ({ result, update }) => {
						keyChecking = false;
						await update({ reset: false });
						if (result.type === 'success') {
							keyOpen = false;
							keyValue = '';
						}
					};
				}}
			>
				<label class="pw-l" for="tmdb-key">{m.settings_your_tmdb_key()}</label>
				<span class="key-field" class:wrong={form?.tmdbKey === 'refused'}>
					<input
						id="tmdb-key"
						name="key"
						type={keyShown ? 'text' : 'password'}
						autocomplete="off"
						spellcheck="false"
						bind:value={keyValue}
						readonly={keyChecking}
						onblur={() => (keyShown = false)}
					/>
					<button
						type="button"
						class="key-show"
						onmousedown={(e) => e.preventDefault()}
						onclick={() => (keyShown = !keyShown)}>{m.settings_show_typed()}</button
					>
				</span>
				<p class="pw-p" class:alert={!!form?.tmdbKey && form.tmdbKey !== 'saved'}>
					{#if netOff}
						{m.settings_key_offline()}
					{:else if form?.tmdbKey === 'refused'}
						{m.settings_key_refused()}<br />{m.settings_key_whole()}
					{:else if form?.tmdbKey === 'offline'}
						{m.settings_key_no_answer()}
					{:else}
						{m.settings_key_note()}
					{/if}
				</p>
				<div class="key-acts">
					<button
						type="submit"
						class="pw-go"
						class:waiting={keyChecking}
						disabled={netOff || keyChecking || !keyValue.trim()}
						>{keyChecking ? m.settings_checking_tmdb() : m.settings_save()}</button
					>
					<button
						type="button"
						class="pw-go plain"
						onclick={() => ((keyOpen = false), (keyValue = ''))}>{m.chrome_cancel()}</button
					>
				</div>
			</form>
		{/if}
	{:else if row.id === 'ranobe'}
		{@const t = rb.token}
		<!-- Ranobe: a token typed here, checked with Ranobe before it is kept and never shown
		     again, as TMDB's key is. The environment's token wins and has no cells. A TV reads it. -->
		<div class="row acct ranobe" id="ranobe" class:dim={netOff && !rbOpen}>
			<div class="label">RANOBE</div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						{#if rbRemoving}
							<div class="name">{m.settings_token_remove_ask()}</div>
							<div class="meta">{m.settings_rb_removing()}</div>
						{:else if rb.configured}
							<!-- Ranobe has no endpoint naming a token's account, so the account's name can't be shown (doc/RANOBE.md). -->
							<div class="name">
								{t.source === 'env'
									? m.settings_token_env({ end: t.endsIn })
									: m.settings_token_saved({ end: t.endsIn })}
							</div>
							<div class="meta" class:alert={rbSend.alert}>{rbSend.text}</div>
							<div class="meta">
								{rbPassHead}{#if rb.toChoose}
									· <a class="choose" href={resolve('/links')}
										>{m.settings_rb_to_choose({ n: num(rb.toChoose) })}</a
									>{/if}
								· {m.settings_rb_not_on({ n: num(rb.notOn) })}{rb.suggested
									? ` · ${m.settings_rb_suggested({ count: rb.suggested, n: num(rb.suggested) })}`
									: ''}
							</div>
						{:else}
							<div class="name muted">{m.settings_no_token()}</div>
							<div class="meta">
								{#if rbChecking}
									{m.settings_rb_checking()}
								{:else}
									<span class="not-tv">{m.settings_rb_none()}</span><span class="tv-only"
										>{addElsewhere()}</span
									>
								{/if}
							</div>
						{/if}
					</div>
					{#if rbRemoving}
						<button type="button" class="cell not-tv" onclick={() => (rbRemoving = false)}
							>{m.settings_keep()}</button
						>
						<form
							method="POST"
							action="?/ranobeTokenRemove"
							class="cell-form not-tv"
							use:enhance={() =>
								async ({ update }) => {
									rbRemoving = false;
									await update();
								}}
						>
							<button type="submit" class="cell">{m.settings_remove_token()}</button>
						</form>
					{:else}
						{#if rb.configured && rb.failed.count}
							<form method="POST" action="?/retryRanobe" use:enhance class="cell-form">
								<button type="submit" class="cell" disabled={netOff}>{m.update_try_again()}</button>
							</form>
						{/if}
						{#if t.source === 'saved'}
							<button
								type="button"
								class="cell not-tv"
								class:acc={rbOpen}
								aria-expanded={rbOpen}
								onclick={() => (rbOpen = !rbOpen)}>{m.settings_replace()}</button
							>
							<button
								type="button"
								class="cell not-tv"
								onclick={() => ((rbRemoving = true), (rbOpen = false))}
								>{m.settings_remove()}</button
							>
						{:else if !t.source}
							<button
								type="button"
								class="cell not-tv"
								class:acc={rbOpen}
								aria-expanded={rbOpen}
								onclick={() => (rbOpen = !rbOpen)}>{m.settings_add_token()}</button
							>
						{/if}
					{/if}
				</div>
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa quiet">{allScope(data.edition)}</span>
				</div>{/if}
		</div>
		{#if rbOpen}
			<form
				method="POST"
				action="?/ranobeToken"
				class="pw-form not-tv"
				use:enhance={() => {
					rbChecking = true;
					return async ({ result, update }) => {
						rbChecking = false;
						await update({ reset: false });
						if (result.type === 'success') {
							rbOpen = false;
							rbValue = '';
						}
					};
				}}
			>
				<label class="pw-l" for="ranobe-token">{m.settings_your_ranobe_token()}</label>
				<span class="key-field" class:wrong={form?.ranobeToken === 'refused'}>
					<input
						id="ranobe-token"
						name="token"
						type={rbShown ? 'text' : 'password'}
						autocomplete="off"
						spellcheck="false"
						bind:value={rbValue}
						readonly={rbChecking}
						onblur={() => (rbShown = false)}
					/>
					<button
						type="button"
						class="key-show"
						onmousedown={(e) => e.preventDefault()}
						onclick={() => (rbShown = !rbShown)}>{m.settings_show_typed()}</button
					>
				</span>
				<p
					class="pw-p"
					class:alert={!!form?.ranobeToken &&
						form.ranobeToken !== 'saved' &&
						form.ranobeToken !== 'removed'}
				>
					{#if netOff}
						{m.settings_token_offline()}
					{:else if form?.ranobeToken === 'refused'}
						{m.settings_rb_refused()}<br />{m.settings_token_whole()}
					{:else if form?.ranobeToken === 'offline'}
						{m.settings_rb_no_answer()}
					{:else}
						{m.settings_rb_note()}
					{/if}
				</p>
				<div class="key-acts">
					<button
						type="submit"
						class="pw-go"
						class:waiting={rbChecking}
						disabled={netOff || rbChecking || !rbValue.trim()}
						>{rbChecking ? m.settings_checking_ranobe() : m.settings_save()}</button
					>
					<button
						type="button"
						class="pw-go plain"
						onclick={() => ((rbOpen = false), (rbValue = ''))}>{m.chrome_cancel()}</button
					>
				</div>
			</form>
		{/if}
	{:else if row.id === 'kumiko'}
		{@const km = data.catalogues.kumiko}
		<!-- Kumiko: where WORDS sends the words approved there (doc/JAPANESE.md). A token and a deck
		     typed here, never shown again but by the token's last four; the environment's pair wins
		     and has no cells. Unchecked until the first SEND. A TV reads it. -->
		<div class="row acct kumiko" id="kumiko" class:dim={off && !kmOpen}>
			<div class="label">KUMIKO</div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						{#if kmRemoving}
							<div class="name">{m.settings_token_remove_ask()}</div>
							<div class="meta">{m.settings_km_removing()}</div>
						{:else if km.source}
							<div class="name">
								{km.source === 'env'
									? m.settings_token_env({ end: km.endsIn })
									: m.settings_token_saved({ end: km.endsIn })}
							</div>
							<div class="meta">
								{km.deck
									? `${m.settings_km_deck({ deck: km.deck.toUpperCase() })}${km.source === 'env' ? ` · ${m.settings_set_in_env()}` : ''}`
									: m.settings_km_no_deck()}
							</div>
						{:else}
							<div class="name muted">{m.settings_no_token()}</div>
							<div class="meta">
								<span class="not-tv">{m.settings_km_none()}</span><span class="tv-only"
									>{addElsewhere()}</span
								>
							</div>
						{/if}
					</div>
					{#if kmRemoving}
						<button type="button" class="cell not-tv" onclick={() => (kmRemoving = false)}
							>{m.settings_keep()}</button
						>
						<form
							method="POST"
							action="?/kumikoRemove"
							class="cell-form not-tv"
							use:enhance={() =>
								async ({ update }) => {
									kmRemoving = false;
									await update();
								}}
						>
							<button type="submit" class="cell">{m.settings_remove_token()}</button>
						</form>
					{:else if km.source === 'saved'}
						<button
							type="button"
							class="cell not-tv"
							class:acc={kmOpen}
							aria-expanded={kmOpen}
							onclick={() => ((kmOpen = !kmOpen), (kmDeck = km.deck))}
							>{m.settings_replace()}</button
						>
						<button
							type="button"
							class="cell not-tv"
							onclick={() => ((kmRemoving = true), (kmOpen = false))}>{m.settings_remove()}</button
						>
					{:else if !km.source}
						<button
							type="button"
							class="cell not-tv"
							class:acc={kmOpen}
							aria-expanded={kmOpen}
							onclick={() => (kmOpen = !kmOpen)}>{m.settings_add_token()}</button
						>
					{/if}
				</div>
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa quiet">{allScope(data.edition)}</span>
				</div>{/if}
		</div>
		{#if kmOpen}
			<form
				method="POST"
				action="?/kumiko"
				class="pw-form not-tv"
				use:enhance={() =>
					async ({ result, update }) => {
						await update({ reset: false });
						if (result.type === 'success') {
							kmOpen = false;
							kmToken = '';
							kmDeck = '';
						}
					}}
			>
				<label class="pw-l" for="kumiko-token">{m.settings_your_kumiko_token()}</label>
				<span class="key-field">
					<input
						id="kumiko-token"
						name="token"
						type={kmShown ? 'text' : 'password'}
						autocomplete="off"
						spellcheck="false"
						bind:value={kmToken}
						onblur={() => (kmShown = false)}
					/>
					<button
						type="button"
						class="key-show"
						onmousedown={(e) => e.preventDefault()}
						onclick={() => (kmShown = !kmShown)}>{m.settings_show_typed()}</button
					>
				</span>
				<label class="pw-l" for="kumiko-deck">{m.settings_deck()}</label>
				<input
					id="kumiko-deck"
					name="deck"
					autocomplete="off"
					spellcheck="false"
					bind:value={kmDeck}
				/>
				<p class="pw-p" class:alert={form?.kumiko === 'empty'}>
					{#if form?.kumiko === 'empty'}
						{m.settings_km_empty()}
					{:else}
						{m.settings_km_note()}
					{/if}
				</p>
				<div class="key-acts">
					<button type="submit" class="pw-go" disabled={off || !kmToken.trim() || !kmDeck.trim()}
						>{m.settings_save()}</button
					>
					<button
						type="button"
						class="pw-go plain"
						onclick={() => ((kmOpen = false), (kmToken = ''), (kmDeck = ''))}
						>{m.chrome_cancel()}</button
					>
				</div>
			</form>
		{/if}
	{:else}
		{@const a = data.catalogues.accounts.find((x) => x.service === row.id)}
		{#if a}
			{@const am = accountMeta(a)}
			<div class="row acct" class:dim={netOff}>
				<div class="label">{SERVICE_NAME[a.service]}</div>
				<div class="ctl">
					<div class="acct-body">
						<div class="who">
							<div class="name" class:muted={!a.userName}>
								{a.userName
									? m.settings_signed_in_as({ name: a.userName })
									: m.settings_not_signed_in()}
							</div>
							<div class="meta" class:alert={am.alert}>{am.text}</div>
							<!-- What it takes, once, so MAL is never looked for on a film (doc/TRACKING.md). -->
							<div class="takes">{TRACKERS[a.service].takesWords}</div>
						</div>
						{#if a.userName}
							{#if a.failed.count}
								<form method="POST" action="?/retry" use:enhance class="cell-form">
									<input type="hidden" name="service" value={a.service} />
									<button type="submit" class="cell" disabled={netOff}
										>{m.update_try_again()}</button
									>
								</form>
							{/if}
							<form method="POST" action="?/signOut" use:enhance class="cell-form">
								<input type="hidden" name="service" value={a.service} />
								<button type="submit" class="cell" disabled={off}>{m.settings_sign_out()}</button>
							</form>
						{:else if a.configured}
							{#if netOff}
								<span class="cell acc dim" aria-disabled="true">{m.cloud_sign_in()}</span>
							{:else if a.signIn === 'public'}
								<!-- The build's public app (doc/TRACKING.md, "In the web edition"): a page
								     sends the reader off and reads the answer when they're back. Never
								     preloaded: its load makes the sign-in's state. -->
								<a
									class="cell acc"
									href="{resolve('/settings/catalogues/[service]/return', {
										service: a.service
									})}?start"
									data-sveltekit-preload-data="off">{m.cloud_sign_in()}</a
								>
							{:else}
								<!-- A full navigation: off to the catalogue and back (doc/TRACKING.md). -->
								<a
									class="cell acc"
									href={resolve('/settings/catalogues/[service]', { service: a.service })}
									data-sveltekit-reload>{m.cloud_sign_in()}</a
								>
							{/if}
						{/if}
					</div>
				</div>
				{#if !phone.current}<div class="scope">
						<span class="sa quiet">{allScope(data.edition)}</span>
					</div>{/if}
			</div>
		{/if}
	{/if}
{/snippet}

{#snippet browseRow(row: RowDef)}
	{#if data.browse}
		<div class="row" class:dim={off}>
			<div class="label tall" data-short={row.short}><span class="full">{row.label}</span></div>
			<div class="ctl">
				<form method="POST" action="?/browseLanguage" use:enhance class="chips">
					{#each data.browse.cells as l (l)}
						{@const on = data.browse.chosen.includes(l)}
						<button type="submit" name="lang" value={l} class:on aria-pressed={on} disabled={off}
							>{l.toUpperCase()}</button
						>
					{/each}
				</form>
				<div class="meta">{row.meta}</div>
				{#if phone.current}<div class="scope inline">
						<span class="sa quiet">{allScope(data.edition)}</span>
					</div>{/if}
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa quiet">{allScope(data.edition)}</span>
				</div>{/if}
		</div>
	{/if}
{/snippet}

{#snippet extensionsRow(e: { installed: number; updates: number })}
	<!-- EXTENSIONS (doc/SETTINGS.md, "07 — BROWSE"): a second way to
	     BROWSE › EXTENSIONS, where Mihon's and Aniyomi's readers look first.
	     Nothing is managed here; the meta says where it lives. The whole body
	     is the link, so a TV's ↓ from LANGUAGES lands on it (the focus layer
	     moves by geometry, and a cell at the row's right end is off that line). -->
	<div class="row acct extensions" class:dim={off}>
		<div class="label" data-short={m.name_extensions_short()}>
			<span class="full">{m.name_extensions()}</span>
		</div>
		<div class="ctl">
			<a class="acct-body ext-go" href={resolve('/browse/extensions')}>
				<span class="who">
					<span class="name">
						{m.settings_extensions_installed({ count: e.installed, n: num(e.installed) })} ·
						{m.settings_extensions_updates({ count: e.updates, n: num(e.updates) })}
					</span>
					<span class="meta">
						{m.settings_extensions_where({
							browse: m.name_browse(),
							extensions: m.name_extensions()
						})}
					</span>
				</span>
				<span class="cell acc">{m.name_extensions()} →</span>
			</a>
		</div>
		{#if !phone.current}<div class="scope">
				<span class="sa quiet">{allScope(data.edition)}</span>
			</div>{/if}
	</div>
{/snippet}

{#snippet cheerpjRow()}
	<!-- The web edition's engine runs on CheerpJ, whose free Community licence
	     asks for a "Built with CheerpJ" credit in the application
	     (doc/WEB-EDITION.md, "The CheerpJ licence"; c1135). Beside
	     EXTENSIONS, the engine they run in. The self-hosted app runs the engine
	     as a JVM on the computer and draws none of this. -->
	<div class="row acct extensions cheerpj">
		<div class="label">{m.settings_engine()}</div>
		<div class="ctl">
			<a class="acct-body ext-go" href="https://cheerpj.com/" target="_blank" rel="noopener">
				<span class="who">
					<span class="name">{m.settings_cheerpj()}</span>
					<span class="meta">{m.settings_cheerpj_meta()}</span>
				</span>
				<span class="cell acc">CHEERPJ ↗</span>
			</a>
		</div>
		{#if !phone.current}<div class="scope">
				<span class="sa quiet">{allScope(data.edition)}</span>
			</div>{/if}
	</div>
{/snippet}

{#snippet webviewRow(v: WebViewView)}
	<!-- WEBVIEW (doc/SETTINGS.md, "07 — BROWSE"; WI-FI's row again, its
	     OFF | ON, meta and strip). The engine's headless browser for the
	     extensions that need one; off unless this install turns it on. The
	     launcher restarts the engine to take a change. -->
	{@const on = v.on ?? v.support === 'on'}
	{@const lan = data.viaLan}
	{@const removable = v.managed && !v.on && !v.restarting && v.chromium.bytes !== null}
	<div class="row wifi webview" class:dim={off}>
		<div class="label top">{m.settings_webview()}</div>
		<div class="ctl col">
			{#if v.managed}
				<form
					method="POST"
					action="?/webview"
					use:enhance={webviewPost}
					class="wifi-seg"
					role="group"
					aria-label={m.settings_webview_aria()}
				>
					<button name="on" value="off" aria-pressed={!on} disabled={webviewBusy || lan || off}
						>{!on && v.restarting ? m.settings_off_restarting() : m.settings_off()}</button
					>
					<button
						name="on"
						value="on"
						aria-pressed={on}
						disabled={webviewBusy || lan || off || v.support === 'unsupported'}
						>{on && v.restarting ? m.settings_on_restarting() : m.settings_on()}</button
					>
				</form>
			{:else}
				<div class="wifi-value">{v.support === 'on' ? m.settings_on() : m.settings_off()}</div>
			{/if}
			<div class="wifi-meta" class:loud={v.status?.state === 'failed'}>
				{v.managed ? '' : `${webviewWhere(data.edition)} · `}{v.line}
			</div>
			<!-- Chromium is the self-hosted engine's download: a tab has no WebView
			     to give, and THIS PHONE lends its own. -->
			{#if data.edition === 'self'}
				<div class="wifi-meta">
					{m.settings_chromium_meta({ mb: String(CHROMIUM_MB) })}
				</div>
				<div class="wifi-strip">
					<div>
						<div class="sk">CHROMIUM</div>
						<div class="sv wv-dir">{v.chromium.dir ?? '—'}</div>
					</div>
					<div class="wv-size">
						<div class="wv-size-text">
							<div class="sk">{m.settings_on_disk()}</div>
							<div class="sv">
								{v.chromium.bytes === null
									? m.settings_not_downloaded()
									: sizeWords(v.chromium.bytes)}
							</div>
						</div>
						{#if removable}
							<form method="POST" action="?/removeChromium" use:enhance={webviewPost}>
								<button class="cell" disabled={webviewBusy || lan || off}
									>{m.settings_remove()}</button
								>
							</form>
						{/if}
					</div>
				</div>
			{/if}
			{#if form && 'webview' in form && typeof form.webview === 'string'}
				<div class="wifi-meta loud">{form.webview.toUpperCase()}</div>
			{/if}
		</div>
		{#if !phone.current && data.edition === 'self'}<div class="scope wifi-scope">
				<span class="sa">{m.settings_this_computer()}</span>
				<span class="sb2">{m.settings_off_until_on()}</span>
			</div>{/if}
	</div>
{/snippet}

{#snippet updates(u: Updates)}
	{@const busy = u.install !== null && u.install.phase !== 'failed'}
	<div class="row device">
		<button
			type="button"
			class="label ask"
			aria-label={m.settings_help_updates_aria()}
			aria-expanded={helpAt?.part === 'shows'}
			onclick={() => (helpAt = { topic: 'updates', part: 'shows' })}
			>{m.name_updates_section()}<HelpMark /></button
		>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{u.current}</div>
					<div class="meta" class:alert={!!u.available || u.install?.phase === 'failed'}>
						{updateLine(u)}
					</div>
				</div>
				<button type="button" class="cell" disabled={checkingUpdates || busy} onclick={checkUpdates}
					>{checkingUpdates ? m.update_app_checking() : m.settings_check()}</button
				>
				{#if u.available && u.how === 'install'}
					<button type="button" class="cell acc" disabled={busy} onclick={installUpdate}
						>{m.settings_update()}</button
					>
				{:else if u.available && u.download}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the release host, not a route -->
					<a class="cell acc" href={u.download}>{m.settings_download()}</a>
				{/if}
			</div>
		</div>
		{#if !phone.current}<div class="scope">
				<span class="sa">{m.settings_from_releases()}</span>
			</div>{/if}
	</div>
	{#if u.available}
		<div class="pw-form">
			<div class="pw-l">{m.settings_whats_new_in({ version: u.available.version })}</div>
			<p class="pw-p notes">{u.available.notes}</p>
			{#if u.how === 'install'}
				<p class="pw-p">{m.settings_update_install_say()}</p>
			{:else}
				<p class="pw-p">{m.settings_update_download_say()}</p>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet thisApp(a: AppUpdate)}
	<!-- tsundoku's Android app, which updates itself (doc/UPDATES.md, "The Android apps"). -->
	{@const offer = a.phase === 'available' || a.phase === 'ready'}
	{@const retry = a.phase === 'error' && appUpdater.offer !== null}
	{@const busy = ['checking', 'downloading', 'permission', 'installing'].includes(a.phase)}
	<div class="row device">
		<div class="label">{m.update_app_row()}</div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{a.running}</div>
					<div class="meta" class:alert={offer || a.phase === 'error'}>{appLine(a, when)}</div>
				</div>
				<button type="button" class="cell" disabled={busy} onclick={() => appUpdater.check()}
					>{a.phase === 'checking' ? m.update_app_checking() : m.settings_check()}</button
				>
				{#if offer || retry}
					<button type="button" class="cell acc" onclick={() => appUpdater.start()}
						>{retry ? m.update_try_again() : m.settings_update()}</button
					>
				{/if}
			</div>
		</div>
	</div>
	{#if offer}
		<div class="pw-form">
			<div class="pw-l">{m.settings_whats_new_in({ version: a.version ?? '' })}</div>
			<p class="pw-p notes">{a.notes}</p>
			<p class="pw-p">{m.update_app_say()}</p>
		</div>
	{/if}
{/snippet}

{#snippet signIn(si: { kind: 'password' | 'none'; local: boolean; min: number })}
	<!-- A friend's sign-in (doc/SIGN-IN.md): the workstation signs in with its token and has no row. -->
	<div class="row device">
		<div class="label">{m.settings_password()}</div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">
						{si.kind === 'password' ? m.settings_pw_state_set() : m.settings_pw_state_none()}
					</div>
					<div class="meta" class:alert={!!form?.password}>
						{form?.password?.toUpperCase() ??
							form?.passwordDone ??
							(si.kind === 'password' ? m.settings_password_needed() : m.settings_password_open())}
					</div>
				</div>
				<button
					type="button"
					class="cell"
					class:acc={pw === 'set'}
					aria-expanded={pw === 'set'}
					onclick={() => (pw = pw === 'set' ? null : 'set')}
					>{si.kind === 'password' ? m.settings_change() : m.settings_set()}</button
				>
				{#if si.kind === 'password' && si.local}
					<button
						type="button"
						class="cell"
						class:acc={pw === 'remove'}
						aria-expanded={pw === 'remove'}
						onclick={() => (pw = pw === 'remove' ? null : 'remove')}>{m.settings_remove()}</button
					>
				{/if}
			</div>
		</div>
		{#if !phone.current}<div class="scope">
				<span class="sa">{m.settings_kept_here()}</span>
			</div>{/if}
	</div>
	{#if pw}
		<form
			method="POST"
			action={pw === 'set' ? '?/password' : '?/noPassword'}
			class="pw-form"
			use:enhance={() =>
				async ({ result, update }) => {
					await update();
					if (result.type === 'success') pw = null;
				}}
		>
			{#if si.kind === 'password'}
				<label class="pw-l" for="pw-current">{m.settings_current_password()}</label>
				<input
					id="pw-current"
					name="current"
					type="password"
					autocomplete="current-password"
					required
				/>
			{/if}
			{#if pw === 'set'}
				<label class="pw-l" for="pw-new">{m.settings_new_password()}</label>
				<input
					id="pw-new"
					name="password"
					type="password"
					autocomplete="new-password"
					minlength={si.min}
					required
				/>
				<label class="pw-l" for="pw-again">{m.setup_again_label()}</label>
				<input id="pw-again" name="again" type="password" autocomplete="new-password" required />
				<p class="pw-p">{m.settings_password_others()}</p>
				<button type="submit" class="pw-go"
					>{si.kind === 'password' ? m.settings_change_password() : m.setup_set_password()}</button
				>
			{:else}
				<p class="pw-p">{m.settings_password_remove_say()}</p>
				<input type="hidden" name="sure" value="yes" />
				<button type="submit" class="pw-go">{m.settings_password_remove_go()}</button>
			{/if}
		</form>
	{/if}
{/snippet}

{#snippet phoneRows(k: NonNullable<typeof keeping.state>)}
	{@const room = roomLeft(k)}
	<div class="row device" data-row="phone-kept">
		<div class="label"><span class="full">{m.keep_settings_kept()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">
						{m.keep_settings_kept_v({ size: bytes(k.kept, { zero: '0 B' }), n: num(keptSeriesN) })}
					</div>
					{#if k.limit > 0}
						<div class="meta">
							{m.keep_settings_kept_meta({ left: bytes(room, { zero: '0 B' }) })}
						</div>
					{/if}
				</div>
				<a class="cell" data-phone-open href={resolve('/settings/phone')}
					>{keeping.tablet ? m.local_on_tablet() : m.local_on_phone()} →</a
				>
			</div>
		</div>
	</div>
	<div class="row device" data-row="phone-limit">
		<div class="label"><span class="full">{m.keep_settings_limit()}</span></div>
		<div class="ctl">
			<div class="seg" role="group" aria-label={m.keep_settings_limit()}>
				{#each LIMITS as l (l)}
					<button
						type="button"
						aria-pressed={k.limit === l}
						class:on={k.limit === l}
						data-limit={l}
						onclick={() => setLimit(l)}>{l ? bytes(l) : m.keep_settings_none()}</button
					>
				{/each}
			</div>
			<div class="meta">
				{keeping.tablet ? m.keep_settings_limit_meta_tablet() : m.keep_settings_limit_meta_phone()}
			</div>
		</div>
	</div>
	<div class="row device" data-row="phone-data">
		<div class="label"><span class="full">{m.keep_settings_data()}</span></div>
		<div class="ctl">
			<div class="seg" role="group" aria-label={m.keep_settings_data()}>
				{#each DATA_CHOICES as d (d)}
					<button
						type="button"
						aria-pressed={k.data === d}
						class:on={k.data === d}
						data-data={d}
						onclick={() => setData(d)}>{DATA_WORD[d]()}</button
					>
				{/each}
			</div>
			<div class="meta">{m.keep_settings_data_meta()}</div>
		</div>
	</div>
	<div class="row device" data-row="phone-remove">
		<div class="label"><span class="full">{m.keep_settings_remove()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who"><div class="meta">{m.keep_settings_android()}</div></div>
				<button
					type="button"
					class="cell"
					data-phone-remove
					disabled={k.kept === 0}
					onclick={() => (removeAsk = true)}
					>{m.keep_remove_all()}&#32;<span class="n">{bytes(k.kept)}</span></button
				>
			</div>
		</div>
	</div>
	<KeepSheet
		open={removeAsk}
		title={keeping.tablet ? m.keep_remove_everything_tablet() : m.keep_remove_everything_phone()}
		lines={[
			{
				t: m.keep_remove_everything_count({
					n: num(keptSeriesN),
					size: bytes(k.kept, { zero: '0 B' })
				}),
				strong: true
			},
			{ t: m.keep_remove_everything_stays() },
			{ t: m.keep_remove_everything_offline() }
		]}
		right={{ label: m.keep_remove_all(), onclick: removeEverything }}
		onclose={() => (removeAsk = false)}
	/>
{/snippet}

{#snippet keptRows(k: KeepLines)}
	<!-- The web edition only: where the library lives (handoff web-edition-start, Keep-Refused). -->
	<div class="row device" data-row="kept">
		<div class="label"><span class="full">{m.settings_kept_label()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{k.kept.name}</div>
					<div class="meta">
						{k.kept.meta}{#if k.kept.ask}&#32;·&#32;<button
								type="button"
								class="link"
								onclick={askAgain}>{k.kept.ask}</button
							>{/if}
					</div>
				</div>
			</div>
		</div>
		{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
	</div>
	<div class="row device" data-row="cleared">
		<div class="label"><span class="full">{m.settings_cleared_label()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{k.cleared.name}</div>
					<div class="meta">{k.cleared.meta}</div>
				</div>
			</div>
		</div>
		{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
	</div>
{/snippet}

{#snippet noFolderRow()}
	<!-- The web edition with no folder (none yet, or after REMOVE): the way to open one. -->
	<div class="row device" data-row="folder">
		<div class="label"><span class="full">{m.settings_folder()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{m.folder_not_read_none()}</div>
					<div class="meta acts">
						<OpenFolder compact onsaid={(line) => (folderNote = line)} />
					</div>
				</div>
			</div>
		</div>
		{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
	</div>
{/snippet}

{#snippet cloudRows()}
	<!-- The web edition only: each cloud service, signed in or not (doc/WEB-CLOUD.md, "SETTINGS"). -->
	{#each SERVICES as service (service)}
		{@const a = cloudAnswers.find((x) => x.service === service)}
		{#if a?.present}
			<div class="row device" data-row="cloud-{service}">
				<div class="label"><span class="full">{upperName(service)}</span></div>
				<div class="ctl">
					<div class="acct-body">
						<div class="who">
							<div class="name">{a.account || CLOUD_NAME[service]}</div>
							<div class="meta">{signedLine(a)}</div>
							<div class="meta acts">
								{#if a.signIn === 'ok'}<button
										type="button"
										class="link"
										onclick={() => signOutCloud(service)}>{m.cloud_sign_out()}</button
									>&#32;·&#32;{:else}<button
										type="button"
										class="link"
										onclick={() => (cloudState.asking = service)}>{m.cloud_sign_in()}</button
									>&#32;·&#32;{/if}<button
									type="button"
									class="link"
									data-cloud-remove={service}
									onclick={() => (removingCloud = service)}>{m.folder_remove()}</button
								>
							</div>
						</div>
					</div>
				</div>
				{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
			</div>
			{@const p = pickedLines(a)}
			<div class="row device" data-row="cloud-{service}-picked">
				<div class="label"><span class="full">{m.cloud_picked_label()}</span></div>
				<div class="ctl">
					<div class="acct-body">
						<div class="who">
							<div class="name">{p.name}</div>
							<div class="meta">{p.meta}</div>
							<div class="meta acts">
								<a class="link" href={resolve('/cloud/[service]', { service })}
									>{service === 'drive' ? m.cloud_add_more() : m.cloud_choose()}</a
								>
							</div>
						</div>
					</div>
				</div>
				{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
			</div>
			{@const k = keptLines(a, wfShare, wfNow)}
			<div class="row device" data-row="cloud-{service}-kept">
				<div class="label"><span class="full">{m.cloud_kept_label()}</span></div>
				<div class="ctl">
					<div class="acct-body">
						<div class="who">
							<div class="name">{k.name}</div>
							<div class="meta">{k.meta}</div>
							<div class="meta acts">
								<button type="button" class="link" onclick={() => rescanCloud(service)}
									>{m.nav_rescan()}</button
								>&#32;·&#32;<button
									type="button"
									class="link"
									data-cloud-change={service}
									onclick={() => changeCloudWay(a)}>{m.folder_change()}</button
								>
							</div>
						</div>
					</div>
				</div>
				{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
			</div>
			<RemoveCloudSheet
				open={removingCloud === service}
				answer={a}
				onclose={() => (removingCloud = null)}
			/>
		{:else}
			<div class="row device" data-row="cloud-{service}">
				<div class="label"><span class="full">{upperName(service)}</span></div>
				<div class="ctl"><CloudStart only={service} /></div>
				{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
			</div>
		{/if}
	{/each}
	{#if cloudNote}<p class="folder-note" role="status">{cloudNote}</p>{/if}
	{#if cloudNotRead.length > 0}
		{@const nr = notReadMeta(cloudNotRead)}
		<div class="row device" data-row="cloud-not-read">
			<div class="label"><span class="full">{m.settings_not_read()}</span></div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name">{nr.name}</div>
						<div class="meta">
							{nr.meta}&#32;·&#32;<button
								type="button"
								class="link"
								onclick={() => (cloudNotReadOpen = true)}>{m.folder_show()}</button
							>
						</div>
					</div>
				</div>
			</div>
			{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
		</div>
		<NotReadSheet
			open={cloudNotReadOpen}
			name={m.cloud_way_title()}
			list={cloudNotRead}
			onclose={() => (cloudNotReadOpen = false)}
		/>
	{/if}
{/snippet}

{#snippet folderRows(f: FolderAnswer)}
	<!-- The web edition only: the folder the library reads (doc/WEB-FOLDER.md, "SETTINGS"). -->
	{#if f.way === 'files'}
		<div class="row device" data-row="files">
			<div class="label"><span class="full">{m.settings_files_row()}</span></div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name">{m.folder_files_name({ count: f.files, n: num(f.files) })}</div>
						<div class="meta">
							{[
								wfShare
									? m.folder_meta_share({
											used: folderSize(wfShare.usage),
											quota: folderSize(wfShare.quota)
										})
									: folderSize(f.bytes),
								m.folder_meta_series({ count: f.series, n: num(f.series) }),
								f.addedAt !== null && wfNow - f.addedAt >= 86_400_000
									? m.folder_meta_added_days({
											count: Math.floor((wfNow - f.addedAt) / 86_400_000),
											n: num(Math.floor((wfNow - f.addedAt) / 86_400_000))
										})
									: m.folder_meta_added_today()
							].join(' · ')}
						</div>
						<div class="meta acts">
							<OpenFolder add />&#32;·&#32;<button
								type="button"
								class="link"
								onclick={() => (removing = true)}>{m.folder_remove()}</button
							>
						</div>
					</div>
				</div>
			</div>
			{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
		</div>
	{:else}
		<div class="row device" data-row="folder">
			<div class="label"><span class="full">{m.settings_folder()}</span></div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name">{f.name}</div>
						<div class="meta">{folderMeta(f, wfBrowser, wfNow)}</div>
						<div class="meta acts">
							<button type="button" class="link" onclick={rescanFolder}>{m.nav_rescan()}</button
							>{#if f.way === 'kept'}&#32;·&#32;<button
									type="button"
									class="link"
									onclick={changeFolder}>{m.folder_change()}</button
								>{/if}&#32;·&#32;<button
								type="button"
								class="link"
								onclick={() => (removing = true)}>{m.folder_remove()}</button
							>
						</div>
					</div>
				</div>
			</div>
			{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
		</div>
	{/if}
	{#if folderNote}<p class="folder-note" role="status" data-folder-note>{folderNote}</p>{/if}
	{@const nr = notReadMeta(f.notRead)}
	<div class="row device" data-row="not-read">
		<div class="label"><span class="full">{m.settings_not_read()}</span></div>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{nr.name}</div>
					<div class="meta">
						{nr.meta}{#if f.notRead.length > 0}&#32;·&#32;<button
								type="button"
								class="link"
								onclick={() => (notReadOpen = true)}>{m.folder_show()}</button
							>{/if}
					</div>
				</div>
			</div>
		</div>
		{#if !phone.current}<div class="scope"><span class="sa">{devName}</span></div>{/if}
	</div>
	{#if f.way === 'files'}<p class="folder-note">{m.folder_tablet_note()}</p>{/if}
	<RemoveFolderSheet
		open={removing}
		name={f.name}
		series={f.series}
		onclose={() => (removing = false)}
	/>
	<NotReadSheet
		open={notReadOpen}
		name={f.name}
		list={f.notRead}
		onclose={() => (notReadOpen = false)}
	/>
{/snippet}

{#snippet report()}
	<!-- SAVE A REPORT (doc/LOGS.md): a file to send when something breaks, never sent by itself. -->
	<div class="row device">
		<button
			type="button"
			class="label ask"
			aria-label={m.settings_help_report_aria()}
			aria-expanded={helpAt?.part === 'save'}
			onclick={() => (helpAt = { topic: 'report', part: 'save' })}
			>{m.settings_report()}<HelpMark /></button
		>
		<div class="ctl">
			<div class="acct-body">
				<div class="who">
					<div class="name">{m.settings_report_name()}</div>
					<div class="meta">{m.settings_report_meta()}</div>
				</div>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a download, not a route -->
				<a class="cell" href="/api/report" download>{m.settings_save()}</a>
			</div>
		</div>
		{#if !phone.current}<div class="scope">
				<span class="sa">{logsPlace(editionHere())}</span>
			</div>{/if}
	</div>
{/snippet}

{#snippet wifiRow(w: Wifi)}
	<!-- Reading on a phone over Wi-Fi (doc/WIFI.md). -->
	{#if data.viaLan}
		<div class="row wifi">
			<button
				type="button"
				class="label top ask"
				aria-label={m.settings_help_wifi_aria()}
				aria-expanded={helpAt?.part === 'wifi'}
				onclick={() => (helpAt = { topic: 'phone', part: 'wifi' })}>WI-FI<HelpMark /></button
			>
			<div class="ctl col">
				<div class="wifi-value">{w.on ? m.settings_on() : m.settings_off()}</div>
				<div class="wifi-meta">{m.settings_wifi_lan_meta()}</div>
			</div>
			{#if !phone.current}<div class="scope wifi-scope">
					<span class="sa">{m.settings_set_on_computer()}</span>
				</div>{/if}
		</div>
	{:else}
		{@const on = w.on && w.reach !== 'public'}
		{@const starting = on && !w.listening && w.reach === 'home'}
		<div class="row wifi">
			<button
				type="button"
				class="label top ask"
				aria-label={m.settings_help_wifi_aria()}
				aria-expanded={helpAt?.part === 'wifi'}
				onclick={() => (helpAt = { topic: 'phone', part: 'wifi' })}>WI-FI<HelpMark /></button
			>
			<div class="ctl col">
				<div class="wifi-seg" role="group" aria-label={m.settings_wifi_aria()}>
					<button
						type="button"
						aria-pressed={!on}
						disabled={wifiBusy}
						onclick={() => w.on && wifiPost('off')}>{m.settings_off()}</button
					>
					<button
						type="button"
						aria-pressed={on}
						disabled={wifiBusy || w.reach === 'public'}
						onclick={() => !w.on && wifiPost('on')}
						>{starting || (wifiBusy && !w.on) ? m.settings_on_starting() : m.settings_on()}</button
					>
				</div>
				<div class="wifi-meta" class:loud={w.reach === 'public'}>{wifiMeta(w)}</div>
				{#if w.reach !== 'public'}
					<div class="wifi-strip">
						<div>
							<div class="sk">{m.settings_on_the_phone()}</div>
							<div class="sv">{m.settings_on_the_phone_v()}</div>
						</div>
						<div>
							<div class="sk">{m.settings_not_over_wifi()}</div>
							<div class="sv">{m.settings_not_over_wifi_v()}</div>
						</div>
					</div>
				{/if}
			</div>
			{#if !phone.current}<div class="scope wifi-scope">
					<span class="sa">{m.settings_this_computer()}</span>
					<span class="sb2">{m.settings_set_here_only()}</span>
				</div>{/if}
		</div>
		{#if on}
			{@render pairingPanel(w, starting || (wifiBusy && !w.listening))}
		{/if}
	{/if}
{/snippet}

{#snippet tvRow(t: Tv | null)}
	<!-- The app's six digits where there is no WI-FI panel to carry them
	     (doc/WIFI.md): a tailnet install. The block is the pairing panel's
	     own, without the browser's QR; it is the app's, on a TV, a phone or a
	     tablet, and it writes out the whole address the app types, since a
	     tailnet install has no last-number shortcut. With no code at all (a
	     restart, until a visit or the app makes one) the row is still drawn, with NEW CODE. -->
	{@const live = !!t && tvLive(t)}
	{@const mins = t ? tvMinutes(t) : 0}
	<div class="row wifi">
		<div class="label top">{m.settings_the_app()}</div>
		<div class="ctl col">
			<div class="pair-tv">
				<div class="pk ink">{m.settings_for_the_app()}</div>
				{#if t && live}
					<div class="tvcode" aria-label={m.settings_app_code_aria()}>
						<span>{t.code.slice(0, 3)}</span><span>{t.code.slice(3)}</span>
					</div>
				{:else if !t}
					<div class="tvcode dim">—</div>
				{:else}
					<!-- Used, burned (the refresh reads the code as it is), or
					     past its time by the server or by this page's own clock. -->
					<div class="tvcode dim">
						{t.state === 'used'
							? m.settings_code_used()
							: t.state === 'burned'
								? m.settings_code_burned()
								: m.settings_code_expired()}
					</div>
				{/if}
				<div class="pnote">{m.settings_tv_note()}</div>
				{#if data.appOrigin}
					<div class="whole">
						<span class="pk">{m.settings_whole_address()}</span><span class="wa"
							>{data.appOrigin}</span
						>
					</div>
				{/if}
				{#if live}
					<div class="tvline ink">
						{`${mins > 0 ? m.settings_good_for({ n: String(mins) }) : m.settings_under_a_minute()} · ${m.settings_one_device_once()}`}
					</div>
				{:else if t?.state === 'used'}
					<div class="tvline">{m.settings_code_used()} · {m.settings_one_device_once()}</div>
				{:else if t?.state === 'burned'}
					<div class="tvline">{m.settings_no_tries_left()} · {m.settings_make_new_code()}</div>
				{:else if !t}
					<!-- No code at all, which is not an expired one: the server's
					     memory after a restart, until a visit, NEW CODE or a TV makes one. -->
					<div class="tvline">{m.settings_no_code_yet()} · {m.settings_make_new_code()}</div>
				{:else}
					<div class="tvline">{m.settings_code_expired()} · {m.settings_make_new_code()}</div>
				{/if}
			</div>
			<div class="pair-foot">
				<div class="pf" class:ink={live}>{m.settings_burn_it()}</div>
				<button type="button" class="new" class:acc={!live} disabled={tvBusy} onclick={newTvCode}
					>{m.settings_new_code()}</button
				>
			</div>
		</div>
		{#if !phone.current}<div class="scope wifi-scope">
				<span class="sa">{m.settings_this_computer()}</span>
				<span class="sb2">{m.settings_set_here_only()}</span>
			</div>{/if}
	</div>
{/snippet}

{#snippet pairingPanel(w: Wifi, starting: boolean)}
	<!-- A friend's install with WI-FI on (doc/WIFI.md), arranged around one
	     address: THIS COMPUTER'S ADDRESS across the top, since both ways in
	     start from it, then the two ways side by side: FOR THE APP (the six digits, first and larger) and
	     FOR A BROWSER (the QR, for a phone without the app). -->
	{@const c = w.code}
	{@const noAddr = !starting && w.reach === 'none'}
	{@const ready = !starting && !noAddr}
	<div class="pair" aria-label={m.settings_pairing_aria()}>
		{#if w.changed}
			<div class="pair-band" role="status">
				<div class="pa">
					{m.settings_address_changed({ from: w.changed.from, to: w.changed.to })}
				</div>
				<div class="pb">{m.settings_address_changed_b()}</div>
			</div>
		{/if}
		{#if w.phone && ready}
			<div class="pair-addr">
				<div class="pk">{m.settings_computer_address()}</div>
				<div class="paddr">{w.phone.replace(/^https?:\/\//, '')}</div>
				<div class="pnote">{m.settings_address_note()}</div>
			</div>
		{/if}
		<div class="pair-main" class:one={!(w.tv && ready)}>
			{#if w.tv && ready}
				<!-- The digits typed in tsundoku's own app, on a TV, a phone or a
				     tablet (doc/TV.md, doc/ANDROID.md). -->
				<div class="pair-tv">
					<div class="pk ink">{m.settings_for_the_app()}</div>
					{#if w.tv.state === 'live'}
						<div class="tvcode" aria-label={m.settings_app_code_aria()}>
							<span>{w.tv.code.slice(0, 3)}</span><span>{w.tv.code.slice(3)}</span>
						</div>
					{:else}
						<!-- The poll reads the code as it is: a burned one stays
						     BURNED until NEW CODES, as on the DEVICES row. -->
						<div class="tvcode dim">
							{w.tv.state === 'used'
								? m.settings_code_used()
								: w.tv.state === 'burned'
									? m.settings_code_burned()
									: m.settings_code_expired()}
						</div>
					{/if}
					<div class="ph">{m.settings_typed_in_app()}</div>
					<div class="pnote">{m.settings_app_digits_note()}</div>
					{#if w.tv.state === 'live'}
						<div class="tvline ink">
							{m.settings_good_for({ n: String(w.tv.minutes) })} · {m.settings_one_device_once()}
						</div>
					{:else if w.tv.state === 'used'}
						<div class="tvline ink">
							{m.settings_code_used()} · {m.settings_one_device_once()}
						</div>
					{:else if w.tv.state === 'burned'}
						<div class="tvline">{m.settings_no_tries_left()} · {m.settings_make_new_code()}</div>
					{:else}
						<div class="tvline">{m.settings_code_expired()} · {m.settings_make_new_code()}</div>
					{/if}
				</div>
			{/if}
			<div class="pair-code">
				{#if c && c.state === 'live' && ready}
					<div class="qr">
						<QrCode text={c.url} size={150} label={m.settings_browser_code_aria()} />
					</div>
				{:else}
					<div class="qr-empty">
						<div class="ql">
							{starting
								? m.settings_starting_dots()
								: noAddr
									? m.settings_no_address()
									: c?.state === 'used'
										? m.settings_code_used()
										: m.settings_code_expired()}
						</div>
						<div class="qs">
							{starting
								? m.settings_code_appears()
								: noAddr
									? m.settings_still_looking()
									: c?.state === 'used'
										? m.settings_one_phone_once()
										: m.settings_not_scanned()}
						</div>
					</div>
				{/if}
				<div class="pair-text">
					{#if starting && w.firstTime}
						<div class="pk">{m.settings_windows_asks()}</div>
						<div class="ph">{m.settings_windows_window()}</div>
						<div class="pbody">{m.settings_windows_body()}</div>
					{:else if starting}
						<div class="pk">{m.settings_starting()}</div>
						<div class="ph">{m.settings_starts_listening()}</div>
						<div class="pbody">{m.settings_codes_soon()}</div>
					{:else if noAddr}
						<div class="pk">{m.settings_no_home_address()}</div>
						<div class="ph">{m.settings_not_on_wifi()}</div>
						<div class="pbody">{m.settings_not_on_wifi_body()}</div>
					{:else if c?.state === 'used'}
						<div class="pk ink">
							{m.settings_signed_in_when({ when: when(c.usedAt ?? Date.now()) })}
						</div>
						<div class="ph">{c.usedBy}</div>
						<div class="pbody">{m.settings_in_list_below()}</div>
					{:else if c?.state === 'expired'}
						<div class="pk">{m.settings_code_expired()}</div>
						<div class="ph">{m.settings_code_unscanned()}</div>
						<div class="pbody">{m.settings_make_new_ones()}</div>
					{:else}
						<div class="pk">{m.settings_for_a_browser()}</div>
						<div class="ph">{m.settings_opens_signed_in()}</div>
						<div class="pbody">
							{data.signIn?.kind === 'password'
								? m.settings_browser_body_password()
								: m.settings_browser_body()}
						</div>
					{/if}
				</div>
			</div>
		</div>
		<div class="pair-foot">
			<div class="pf" class:ink={ready && c?.state === 'live' && (!w.tv || w.tv.state === 'live')}>
				{starting
					? m.settings_a_few_seconds()
					: noAddr
						? m.settings_looking_now()
						: w.tv && w.tv.state !== 'live'
							? w.tv.state === 'used'
								? m.settings_app_digits_used()
								: w.tv.state === 'burned'
									? m.settings_app_digits_burned()
									: m.settings_app_digits_expired()
							: c?.state === 'used'
								? m.settings_browser_code_used()
								: c?.state === 'expired'
									? m.settings_codes_last()
									: c
										? `${c.minutes > 0 ? m.settings_good_for({ n: String(c.minutes) }) : m.settings_under_a_minute()} · ${m.settings_each_signs_in()}`
										: ''}
			</div>
			{#if ready}
				<button
					type="button"
					class="new"
					class:acc={c?.state !== 'live' || (!!w.tv && w.tv.state !== 'live')}
					disabled={wifiBusy}
					onclick={() => wifiPost('code')}>{m.settings_new_codes()}</button
				>
			{/if}
		</div>
		<div class="pair-help">{m.settings_fw_wifi()}</div>
		{#if w.firewall && ready}{@render firewallHelp(w.firewall, w.noPhoneYet)}{/if}
	</div>
{/snippet}

{#snippet firewallHelp(f: NonNullable<Wifi['firewall']>, quiet: boolean)}
	<!-- A firewall on the computer (doc/WIFI.md, "A firewall on the
	     computer"): the server's platform and what its probe found, the port
	     and the home network read from the running app. A line the probe can
	     name is said with its command; otherwise the general line, with the
	     commands behind a disclosure. Opened by itself when no phone has
	     reached this computer 30 s after the code was made. -->
	{@const found = f.platform === 'linux' && f.found}
	{@const open = fwOpen || quiet}
	<div class="pair-fw" class:loud={quiet} role="group" aria-label={m.settings_fw_aria()}>
		{#if quiet}<div class="fw-quiet" role="status">{m.settings_fw_quiet()}</div>{/if}
		<div class="fw-head">
			<div class="fw-line">
				{f.platform === 'windows'
					? m.settings_fw_windows()
					: found
						? m.settings_fw_found({ name: found.toUpperCase(), port: String(f.port) })
						: m.settings_fw_general({ port: String(f.port) })}
			</div>
			{#if f.platform === 'windows' || (f.platform === 'linux' && !found)}
				<button
					type="button"
					class="fw-more"
					aria-expanded={open}
					disabled={quiet}
					onclick={() => (fwOpen = !fwOpen)}
					>{f.platform === 'windows' ? m.settings_fw_windows_ask() : m.settings_fw_commands()}
					{open ? '↑' : '↓'}</button
				>
			{/if}
		</div>
		{#if found}
			<p class="fw-body">{m.settings_fw_found_body({ subnet: f.subnet })}</p>
			<code class="fw-cmd">{f.commands[found]}</code>
		{:else if open && f.platform === 'linux'}
			<p class="fw-body">{m.settings_fw_commands_body({ subnet: f.subnet })}</p>
			<div class="fw-k">UFW</div>
			<code class="fw-cmd">{f.commands.ufw}</code>
			<div class="fw-k">FIREWALLD</div>
			<code class="fw-cmd">{f.commands.firewalld}</code>
		{:else if open && f.platform === 'windows'}
			<p class="fw-body">{m.settings_fw_windows_fix_1()}</p>
			<p class="fw-body">{m.settings_fw_windows_fix_2()}</p>
		{/if}
	</div>
{/snippet}

{#snippet devices()}
	{@const me = data.devices.find((d) => d.id === myId)}
	{#each [...(me ? [me] : []), ...others] as d (d.id)}
		{@const mine = d.id === myId}
		{@const n = mine ? myChanged : changedOn(plain(d.settings))}
		{@const shownHere = mine ? !other : other?.id === d.id}
		<div class="row device" class:dim={off}>
			<div class="label">
				{mine
					? other
						? m.settings_device_this_after({ device: deviceWord(d.kind, d.label) })
						: m.settings_device_this()
					: deviceWord(d.kind, d.label)}
			</div>
			<div class="ctl">
				<div class="acct-body">
					<div class="who">
						<div class="name">{d.label}</div>
						<div class="meta">
							{#if data.paired[d.id]}
								{pairedMeta(data.paired[d.id], mine, n)}
							{:else}
								{mine ? m.settings_open_now() : m.settings_last_opened({ when: when(d.seenAt) })} · {changedWord(
									n
								)}
							{/if}
						</div>
					</div>
					{#if !mine && myChanged === 0 && changedOn(plain(d.settings)) > 0}
						<!-- A new device starts on the defaults; its first visit offers another's (question 1). -->
						<button type="button" class="cell" disabled={off} onclick={() => startFromDevice(d.id)}
							>{m.settings_start_from()}</button
						>
					{/if}
					<button
						type="button"
						class="cell"
						class:acc={shownHere}
						aria-pressed={shownHere}
						disabled={off && !mine}
						onclick={() => (showing = mine ? null : d.id)}
						>{shownHere ? m.settings_showing() : m.settings_show()}</button
					>
					{#if data.paired[d.id] && !mine && !data.viaLan}
						<!-- A lost phone (doc/WIFI.md): at once, no confirm; a new code brings it back. -->
						<form method="POST" action="?/signOutDevice" use:enhance class="cell-form">
							<input type="hidden" name="id" value={d.id} />
							<button type="submit" class="cell" disabled={off}>{m.settings_sign_out()}</button>
						</form>
					{/if}
				</div>
			</div>
			{#if !phone.current}<div class="scope">
					<span class="sa">{keptPlace(editionHere())}</span>
				</div>{/if}
		</div>
	{/each}
{/snippet}

{#if helpAt}
	<HelpSheet open onclose={() => (helpAt = null)} topic={helpAt.topic} part={helpAt.part} />
{/if}

<style>
	/*
	 * The design's measurements, transcribed: hand-set, not
	 * a spacing scale, as everywhere in tsundoku. tests/settings-frame.e2e.ts
	 * pins them so a tidy-up can't round them away.
	 */
	.settings {
		--pad: 24px;
		--label-w: 132px;
		--k-w: 84px;
		--seg-fs: 14px;
		--scope-w: 168px;
		--bar-h: 72px;
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
		background: var(--surface-page);
		color: var(--text-1);
	}
	.settings.phone {
		--pad: 16px;
		--label-w: 84px;
		--k-w: 70px;
		--seg-fs: 13px;
		--bar-h: 60px;
	}
	.settings.desk {
		--bar-h: 64px;
		--scope-w: 176px;
	}
	button {
		font: inherit;
		color: inherit;
		background: none;
		border: 0;
		padding: 0;
		border-radius: 0;
		cursor: pointer;
	}
	button:disabled {
		cursor: default;
	}

	/* ---- the bar ---- */
	.bar {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: var(--bar-h);
		border-bottom: var(--hairline);
	}
	.back {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 var(--pad);
		border-right: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.back .arrow {
		font-size: 17px;
	}
	h1 {
		flex: 1;
		margin: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.dev {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.dev.ink {
		color: var(--text-1);
	}

	/* ---- the bands under the bar ---- */
	.topband {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 60px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.tb-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px var(--pad);
	}
	.topband.stays {
		position: sticky;
		top: 0;
		z-index: 8;
	}
	.topband .a,
	.secband .a {
		font: 500 14px var(--font-mono);
	}
	.topband .b {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.tb-cell {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}

	/* ---- index and content ---- */
	.body {
		flex: 1;
		min-height: 0;
		display: flex;
	}
	/* The index is sticky and only as tall as its entries, so the rule between it
	   and the rows is the content's: it runs the page's length. */
	.index {
		width: 260px;
		flex-shrink: 0;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		position: sticky;
		top: 0;
		align-self: flex-start;
	}
	.desk .index {
		width: 232px;
	}
	.index a {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		min-height: 52px;
		padding: 0 20px;
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.index a .n {
		white-space: nowrap;
		font-weight: 400;
		color: var(--text-2);
	}
	.index a.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.index a.on .n {
		color: var(--text-inverse);
	}
	.content {
		flex: 1;
		min-width: 0;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		width: 100%;
	}
	/* The rows stop at 880px; the column closes there, or their rules run out into nothing. */
	.wide .content {
		border-left: var(--hairline);
	}
	.desk .content {
		max-width: 880px;
		border-right: var(--hairline);
	}
	.legend {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.phone .legend {
		grid-template-columns: repeat(1, minmax(0, 1fr));
	}
	.lg {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 12px var(--pad);
		border-right: var(--hairline);
	}
	.phone .lg {
		border-bottom: var(--hairline);
	}
	.lg-a {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.lg-b {
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	section {
		display: flex;
		flex-direction: column;
		scroll-margin-top: 0;
	}
	.sec-head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 12px;
		padding: 24px var(--pad) 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.sec-head h2 {
		margin: 0;
		font: inherit;
	}
	.sec-right {
		display: flex;
		gap: 10px;
		white-space: nowrap;
	}
	.link {
		color: var(--text-1);
		text-decoration: underline;
		text-underline-offset: 3px;
		letter-spacing: 0.04em;
	}
	.secband {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-top: 1px solid var(--text-1);
		background: var(--surface-panel);
	}
	.sb-text {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 8px var(--pad);
	}
	.secband .b {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.sb-cell {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.rows {
		border-top: var(--hairline);
	}
	.end {
		height: 96px;
	}

	/* ---- a row ---- */
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.row.changed {
		box-shadow: inset 3px 0 0 var(--accent);
	}
	.label {
		display: flex;
		align-items: center;
		width: var(--label-w);
		flex-shrink: 0;
		box-sizing: border-box;
		padding-left: var(--pad);
		padding-right: 8px;
		border-right: var(--hairline);
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	/* A phone's 84px column leaves 59px for a word (and 8px of padding it may
	   run into): eight letters fit, nine (LANGUAGES, SUBTITLES, EXTENSIONS) ran
	   into the control beside it. Those rows carry a shorter word, drawn here
	   so the first paint has it; the full one stays the row's text. */
	@media (max-width: 599px) {
		.label[data-short] > .full {
			display: none;
		}
		.label[data-short]::after {
			content: attr(data-short);
		}
	}
	/* A label with a "?" (doc/HELP.md): the whole cell is the button, its mark after the word. */
	button.label.ask {
		/* Where the word fills a narrow cell, the mark wraps under it. */
		flex-wrap: wrap;
		align-content: center;
		gap: 6px 8px;
		border-top: 0;
		border-bottom: 0;
		border-left: 0;
		border-radius: 0;
		background: none;
		text-align: left;
		cursor: pointer;
	}
	button.label.ask:active,
	button.label.ask[aria-expanded='true'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.label.tall {
		align-items: flex-start;
		padding-top: 20px;
	}
	.ctl {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.row.dim .label,
	.row.dim .ctl {
		opacity: 0.4;
	}
	.seg {
		display: flex;
		min-height: 52px;
	}
	.seg + .seg {
		border-top: var(--hairline);
	}
	.k {
		width: var(--k-w);
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 14px;
		box-sizing: border-box;
		border-right: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	/* Equal, as drawn, until a word won't fit: FOLLOW THE PLAYER takes the room it needs. */
	.seg button {
		flex: 1 1 0;
		min-width: max-content;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 6px;
		border-right: var(--hairline);
		font: 500 var(--seg-fs) var(--font-mono);
		white-space: nowrap;
		text-align: center;
	}
	.seg button:last-child {
		border-right: 0;
	}
	/* A narrow phone hasn't the room for three words on one line each (PLEX
	   SERIF · PLEX SANS · OPENDYSLEXIC overran a 360px screen): a label wraps
	   at its spaces instead of pushing the row past the edge. */
	@media (max-width: 419px) {
		.seg button {
			min-width: min-content;
			white-space: normal;
		}
	}
	.seg button.on,
	.chips button.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* Waiting on this device to be sent: pressed, and dashed, Index's "not stored yet". */
	.seg button.on.waits,
	.chips button.on.waits {
		outline: 1px dashed var(--text-inverse);
		outline-offset: -5px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
	}
	/* 03's LOOK. The frames are scenes, not the app's surfaces: a bright
	   picture and a dark one, so a look is seen where it is hardest. */
	.lprev {
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-bottom: var(--hairline);
	}
	.lframe {
		position: relative;
		height: 132px;
		overflow: hidden;
	}
	.lframe + .lframe {
		border-left: var(--hairline);
	}
	.lframe.bright {
		background: linear-gradient(180deg, #cfd8dc 0%, #e9e4d6 55%, #b9a98a 100%);
	}
	.lframe.dark {
		background: linear-gradient(180deg, #1b2230 0%, #10141b 60%, #07080a 100%);
	}
	.ltag {
		position: absolute;
		left: 8px;
		top: 8px;
		padding: 2px 6px;
		background: var(--surface-page);
		font: 500 11px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.lline {
		position: absolute;
		left: 50%;
		bottom: 7%;
		transform: translateX(-50%);
		max-width: 80%;
		padding: 0.13em 0.47em;
		font-family: var(--font-sans);
		font-weight: 500;
		line-height: 1.35;
		text-align: center;
		white-space: nowrap;
	}
	.lgrp {
		display: flex;
	}
	.lgrp + .lgrp {
		border-top: var(--hairline);
	}
	.lgrp .k {
		width: 104px;
	}
	.lgrp .seg {
		flex: 1;
	}
	.lsize .lnow {
		flex: 1;
		display: flex;
		align-items: baseline;
		justify-content: center;
		gap: 8px;
		align-self: center;
		white-space: nowrap;
		font: 500 16px var(--font-mono);
	}
	.lsize .px {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.lsize button {
		flex: 0 0 52px;
		font-size: 18px;
	}
	.lsize button:first-child {
		border-right: var(--hairline);
	}
	.lsize button:last-child {
		border-left: var(--hairline);
	}
	.lsw {
		gap: 6px;
	}
	.lsw i {
		width: 10px;
		height: 10px;
		flex-shrink: 0;
		outline: 1px solid var(--line-2);
	}
	.lgrp button:disabled {
		opacity: 0.35;
	}
	@media (max-width: 599px) {
		.lgrp {
			flex-direction: column;
		}
		.lgrp .k {
			width: auto;
			min-height: 30px;
			border-right: 0;
			border-bottom: var(--hairline);
		}
		.lsw {
			gap: 4px;
			padding: 0 2px;
		}
		/* 274px of control on a 360px phone: the px words wrap under the step
		   rather than push the row past the screen. */
		.lsize .lnow {
			flex-direction: column;
			align-items: center;
			gap: 2px;
			min-width: 0;
			padding: 4px 0;
			white-space: normal;
			text-align: center;
		}
		.lgrp .seg button {
			min-width: 0;
		}
	}
	.chips button {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		min-height: 52px;
		padding: 0 16px;
		border-right: var(--hairline);
		border-bottom: var(--hairline);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
	}
	.chips button.locked {
		opacity: 0.6;
	}
	.zooms {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.zoom {
		display: flex;
		flex-direction: column;
		border-bottom: var(--hairline);
	}
	.zoom:nth-child(odd) {
		border-right: var(--hairline);
	}
	.zoom.changed {
		box-shadow: inset 3px 0 0 var(--accent);
	}
	.zh {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		padding: 10px 14px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.zh .flag {
		color: var(--text-1);
	}
	/* Ruled from its label, as a row's controls are from what's said under them. */
	.zb {
		display: flex;
		align-items: center;
		height: 52px;
		border-top: var(--hairline);
	}
	.zb button {
		width: 52px;
		height: 52px;
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 18px var(--font-mono);
		text-align: center;
	}
	.zv {
		flex: 1;
		text-align: center;
		font: 500 16px var(--font-mono);
	}
	.info {
		display: flex;
		align-items: center;
		min-height: 52px;
		padding: 0 14px;
		font: 500 15px var(--font-mono);
	}
	.meta {
		padding: 10px 14px 12px;
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	/* A rule between the controls and what's said under them,
	   laid over the one a zoom cell or a chip already draws, so it's never doubled. */
	.ctl > .meta {
		border-top: var(--hairline);
		margin-top: -1px;
	}
	/* With nothing under them, the controls fill the row: its 64px, not their 52px
	   and a gap (WIDE PAGES). */
	.ctl > .seg:last-child,
	.ctl > .info:last-child {
		flex: 1;
	}
	.list {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.item {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
	}
	.item a {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 8px 14px;
		color: var(--text-1);
		text-decoration: none;
	}
	.it-t {
		font: 500 15px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.it-v {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.item button {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-left: var(--hairline);
		font: 500 16px var(--font-mono);
		text-align: center;
	}
	.list-foot {
		display: flex;
		justify-content: space-between;
		align-items: center;
		min-height: 52px;
		padding: 0 14px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.list-foot span {
		color: var(--text-2);
		font-weight: 400;
	}

	/* ---- where it applies ---- */
	.scope {
		width: var(--scope-w);
		flex-shrink: 0;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 8px;
		padding: 10px 14px;
		border-left: var(--hairline);
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.scope.inline {
		width: auto;
		flex-direction: row;
		justify-content: flex-start;
		flex-wrap: wrap;
		gap: 6px 12px;
		padding: 0 14px 12px;
		border-left: 0;
		font: 500 12px var(--font-mono);
	}
	.sa {
		color: var(--text-1);
	}
	.sa.quiet {
		color: var(--text-2);
	}
	/* Its own class, not .sa: a row's scope words are one element, as the specs read them. */
	.lost {
		color: var(--text-1);
	}
	.sb,
	.reset {
		color: var(--text-1);
		text-decoration: underline;
		text-underline-offset: 3px;
		text-align: left;
	}
	.sb.plain {
		text-decoration: none;
	}

	/* ---- accounts and devices ---- */
	.row.acct,
	.row.device {
		min-height: 68px;
	}
	/* Three lines, so taller than a sign-in's row (Ranobe 3a: 84px against 68px). */
	.row.acct.ranobe {
		min-height: 84px;
	}
	/* EXTENSIONS: the whole body is the link; its spans keep the row's blocks. */
	.ext-go {
		color: inherit;
		text-decoration: none;
	}
	.ext-go .who,
	.ext-go .name,
	.ext-go .meta {
		display: block;
	}
	/* OPEN A FILE: the row's body above its meta line, as designed. */
	.row.acct.import .ctl {
		display: flex;
		flex-direction: column;
	}
	.row.acct.import .ctl > .meta {
		padding: 10px 14px 12px;
		border-top: var(--hairline);
	}
	.row.acct.import .scope a {
		text-decoration: none;
	}
	.tv-only {
		display: none;
	}
	/* The TV never imports: the row says so, with no button and nothing to focus. */
	@media (pointer: none) and (min-width: 900px) {
		/* `.cell`, `.cell-form` and `.pw-form` come later in this sheet with the same
		   weight, so a bare `.not-tv` lost to them: the TV could focus ADD KEY or
		   CHOOSE A FILE, and would draw a key's form REPLACE opened. */
		.not-tv,
		.cell.not-tv,
		.cell-form.not-tv,
		.pw-form.not-tv {
			display: none;
		}
		.tv-only {
			display: inline;
		}
	}
	.acct-body {
		flex: 1;
		display: flex;
		align-items: stretch;
	}
	.who {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
	}
	.name {
		font: 500 15px var(--font-sans);
	}
	.name.muted {
		color: var(--text-2);
	}
	.who .meta {
		padding: 0;
		font: 400 13px/1.35 var(--font-mono);
	}
	.who .meta.alert {
		color: var(--text-1);
	}
	/* What the tracker takes: a line under the state, as quiet as it. */
	.who .takes {
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.choose {
		color: var(--text-1);
	}
	.cell-form {
		display: flex;
	}
	/* A phone hasn't the room for a device's name beside two or three actions
	   (START FROM · SHOW · SIGN OUT took 284px of a 360px screen's 276, and
	   the row ran off it with the name drawn under the buttons): the name
	   takes its own line and the actions share the one below. */
	@media (max-width: 599px) {
		.acct-body:has(> .who + * + *) {
			flex-wrap: wrap;
		}
		.acct-body:has(> .who + * + *) > .who {
			flex-basis: 100%;
		}
		.acct-body:has(> .who + * + *) > :not(.who) {
			flex: 1 1 0;
			min-height: 52px;
			border-top: var(--hairline);
		}
		.acct-body:has(> .who + * + *) > .who + *,
		.acct-body:has(> .who + * + *) > .who + .cell-form > .cell {
			border-left: 0;
		}
		/* Narrower sides so three actions share one line even at 360px. */
		.acct-body:has(> .who + * + *) .cell {
			flex: 1;
			justify-content: center;
			padding: 0 10px;
		}
	}
	.cell {
		display: flex;
		align-items: center;
		padding: 0 18px;
		border-left: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}
	.cell.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.cell:disabled,
	.cell.dim {
		opacity: 0.4;
	}
	/* ---- WI-FI: the design's measurements, transcribed ---- */
	.label.top {
		align-items: flex-start;
		padding-top: 20px;
	}
	.ctl.col {
		flex-direction: column;
		align-items: stretch;
	}
	.wifi-seg {
		display: flex;
		min-height: 52px;
	}
	.wifi-seg button {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px var(--font-mono);
		text-align: center;
		color: var(--text-1);
	}
	.wifi-seg button:first-child {
		border-right: 1px solid var(--line-1);
	}
	.wifi-seg button[aria-pressed='true'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.wifi-seg button:disabled:not([aria-pressed='true']) {
		opacity: 0.35;
	}
	.wifi-value {
		display: flex;
		align-items: center;
		min-height: 52px;
		padding: 0 14px;
		font: 500 15px var(--font-mono);
	}
	.wifi-meta {
		padding: 10px 14px 12px;
		border-top: 1px solid var(--line-1);
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.wifi-meta.loud {
		color: var(--text-1);
	}
	.wifi-strip {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		border-top: 1px solid var(--line-1);
	}
	.wifi-strip > div {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 12px 14px;
	}
	.wifi-strip > div:first-child {
		border-right: 1px solid var(--line-1);
	}
	.sk {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.sv {
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	/* WEBVIEW: WI-FI's strip, with REMOVE as the size cell's own button. */
	.wv-dir {
		overflow-wrap: anywhere;
	}
	.wifi-strip > .wv-size {
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
	}
	.wv-size-text {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.wifi-scope {
		flex-direction: column;
		justify-content: center;
		align-items: flex-start;
		gap: 8px;
	}
	.sb2 {
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.pair {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--text-1);
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-panel);
	}
	.pair-band {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 12px 24px;
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-page);
	}
	.pa {
		font: 500 14px var(--font-mono);
	}
	.pb {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	/*
	 * The two ways in, side by side: the app's digits, then the browser's
	 * QR. One column when there are no digits to show (starting, no address, a
	 * panel with no TV code yet).
	 */
	.pair-main {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1px;
		background: var(--line-1);
	}
	.pair-main.one {
		grid-template-columns: minmax(0, 1fr);
	}
	.pair-code {
		display: flex;
		gap: 20px;
		padding: 22px 24px;
		background: var(--surface-panel);
	}
	/* Dark on light, so a camera reads it off a monitor. */
	.qr {
		flex-shrink: 0;
		width: 182px;
		height: 182px;
		box-sizing: border-box;
		padding: 16px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.qr :global(svg) {
		display: block;
	}
	.qr-empty {
		flex-shrink: 0;
		width: 182px;
		height: 182px;
		box-sizing: border-box;
		border: 1px dashed var(--line-2);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
	}
	.ql {
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.qs {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.pair-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.pk {
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.pk.ink {
		color: var(--text-1);
	}
	.ph {
		font: 500 17px/1.35 var(--font-sans);
	}
	.pbody {
		font: 400 14px/1.5 var(--font-sans);
		color: var(--text-2);
		text-wrap: pretty;
	}
	/* THIS COMPUTER'S ADDRESS: the one line both ways in start from. */
	.pair-addr {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 24px;
		padding: 16px 24px;
		border-bottom: 1px solid var(--line-1);
	}
	.pair-addr .pk {
		width: 150px;
		flex-shrink: 0;
	}
	.paddr {
		font: 500 22px var(--font-mono);
		letter-spacing: 0.01em;
	}
	.pair-addr .pnote {
		margin-left: auto;
		text-align: right;
	}
	.pnote {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	/* The app's six digits: first and larger than the QR. */
	.pair-tv {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 22px 24px;
		background: var(--surface-panel);
	}
	/* The tailnet row's block sits in the row's own column. */
	.row .pair-tv {
		padding: 20px 14px;
		background: none;
	}
	.tvcode {
		display: flex;
		gap: 18px;
		font: 500 48px/1.1 var(--font-mono);
		letter-spacing: 0.08em;
	}
	.tvcode.dim {
		color: var(--text-2);
		letter-spacing: 0.04em;
	}
	.tvline {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.tvline.ink {
		color: var(--text-1);
	}
	.whole {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 4px 12px;
	}
	.wa {
		font: 500 16px var(--font-mono);
		overflow-wrap: anywhere;
	}
	.pair-foot {
		display: flex;
		align-items: stretch;
		min-height: 52px;
		border-top: 1px solid var(--line-1);
	}
	.pf {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.row .pf {
		padding: 0 14px;
	}
	.pf.ink {
		color: var(--text-1);
	}
	.new {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-left: 1px solid var(--line-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		color: var(--text-1);
	}
	.row .new {
		padding: 0 20px;
	}
	.new.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.pair-help {
		padding: 10px 24px 12px;
		border-top: 1px solid var(--line-1);
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	/* The firewall's line, in the help line's own idiom; loud when no
	   phone has reached this computer, as WI-FI's meta is for a public address. */
	.pair-fw {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 24px 12px;
		border-top: 1px solid var(--line-1);
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.pair-fw.loud {
		color: var(--text-1);
	}
	.fw-quiet {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--accent);
	}
	.fw-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 16px;
	}
	.fw-more {
		flex: none;
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.fw-more:disabled {
		cursor: default;
	}
	.fw-body {
		margin: 0;
		max-width: 680px;
		font: 400 13px/1.5 var(--font-sans);
		color: var(--text-1);
	}
	.fw-k {
		font: 500 11px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.fw-cmd {
		display: block;
		padding: 8px 12px;
		border: 1px solid var(--line-1);
		background: var(--surface-page);
		color: var(--text-1);
		font: 400 12px/1.5 var(--font-mono);
		overflow-wrap: anywhere;
		user-select: all;
	}
	/* A phone shows SETTINGS too: the two ways stack, the address line wraps. */
	.settings.phone .pair-main {
		grid-template-columns: minmax(0, 1fr);
	}
	.settings.phone .pair-code {
		flex-direction: column;
	}
	.settings.phone .pair-addr .pnote {
		margin-left: 0;
		text-align: left;
	}

	/* The PASSWORD row's form, under it: the sign-in page's fields at the row's inset. */
	.pw-form {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 10px;
		padding: 16px var(--pad) 20px calc(var(--pad) + var(--label-w));
		border-bottom: var(--hairline);
	}
	/* The rule runs the row's full width, as every row's does; the fields and text keep a measure. */
	.pw-form > * {
		max-width: 460px;
		box-sizing: border-box;
	}
	.settings.phone .pw-form {
		padding-left: var(--pad);
	}
	.pw-l {
		font: 500 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.pw-form input {
		width: 100%;
		font: 500 15px var(--font-mono);
		padding: 12px 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		caret-color: var(--accent);
		outline: none;
	}
	.pw-form input:focus {
		border-color: var(--text-1);
	}
	.pw-p {
		margin: 4px 0;
		font: var(--type-body);
		color: var(--text-2);
	}
	.notes {
		white-space: pre-line;
		color: var(--text-1);
	}
	.pw-go {
		padding: 12px 18px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	/* TMDB's key: the password form's shape, with SHOW in the field and SAVE beside CANCEL. */
	.key-field {
		display: flex;
		align-items: stretch;
		border: var(--hairline);
	}
	/* A wrong key: a full ink border, never red (an error is drawn in ink; magenta is reveal's). */
	.key-field.wrong {
		border-color: var(--text-1);
	}
	.key-field input {
		border: 0;
	}
	.key-show {
		padding: 0 14px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.key-acts {
		display: flex;
		gap: 10px;
	}
	.pw-go.plain {
		background: none;
		color: var(--text-1);
		border: var(--hairline);
	}
	/* CHECKING WITH TMDB: the dashed line is the house sign for waiting. */
	.pw-go.waiting {
		background: none;
		color: var(--text-2);
		border: 1px dashed var(--line-2);
	}
	.pw-go:disabled:not(.waiting) {
		opacity: 0.4;
	}
	.pw-p.alert {
		color: var(--text-1);
	}
	/* The web edition's FILES row says why a tablet copies rather than reads. */
	.folder-note {
		margin: 0;
		padding: 8px var(--pad);
		color: var(--text-2);
		border-bottom: var(--hairline);
	}
</style>
