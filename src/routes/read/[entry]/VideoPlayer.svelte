<script lang="ts" module>
	/**
	 * Set by the episode handing over to the next one (`playNext`): whether its
	 * controls were hidden. The next player is a new instance (the page keys it
	 * by episode), so it is passed here and read once, as that player starts.
	 */
	let handOffQuiet = false;
	/**
	 * The same hand-over for FULL in tsundoku's Android app (`appFull`): one
	 * episode flowing into the next stays full, as a browser's fullscreen
	 * element would were it not a new player.
	 */
	let handOffFull = false;
</script>

<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { editionHere } from '$lib/web/room';
	import {
		SERVER_OUT,
		checkHolds,
		checking,
		lookKept as lookKeptLine,
		playsOnce,
		thisPlaysOnce
	} from '$lib/web/words';
	import { enginePartLine } from '$lib/waiting';
	import { leave } from '$lib/motion';
	import { readLocal, writeLocal } from '$lib/settings/local';
	import type { Json } from '$lib/settings/catalog';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { beforeNavigate, goto, replaceState } from '$app/navigation';
	import { leavingReader } from '$lib/reader/leaving';
	import { backLink, goBackTo } from '$lib/back';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import type Hls from 'hls.js';
	import { clock, isWatchedAt } from '$lib/library/anime';
	import { isWatching, WatchClock } from '$lib/reader/reader';
	import { playerCursorOn } from '$lib/reader/cursor';
	import {
		challengeScale,
		clipReason,
		hlsConfig,
		bufferedTo,
		cueAt,
		deviceLang,
		tracksOffered,
		HIDE_MOUSE_MS,
		HIDE_TOUCH_MS,
		isTap,
		leftLabel,
		movedEnough,
		hostReasons,
		hostShort,
		nextServer,
		offerNextAt,
		openAt,
		parseVtt,
		placeLabel,
		playingLabel,
		pictureClick,
		startTracks,
		deviceDecodes,
		burnOf,
		cannotPlay,
		cannotLine,
		clipAudio,
		whatPlays,
		type Decodes,
		type FileHolds,
		type TrackChoice,
		RESUME_MS,
		seekFor,
		SKIP_ALONE_MS,
		SPEEDS,
		streamCellName,
		STALL_S,
		NO_STALL,
		stallClock,
		stallElapsed,
		type StallClock,
		type StallEvent,
		stallStep,
		keepServer,
		keptHeight,
		capIndex,
		keepPick,
		autoQualities,
		type StallStep,
		cleanVolume,
		verticalFraction,
		KEY_STEP,
		WHEEL_STEP,
		spriteTile,
		type Sprite,
		type Cue,
		SUB_COLORS,
		SUB_BGS,
		SUB_OUTLINES,
		SUB_POSITIONS,
		SUB_STEPS,
		TODAYS_LOOK,
		lineClear,
		lookBackground,
		lookShadow,
		lookSummary,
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
	import { startSecond } from '$lib/library/highlights';
	import { CLIP_WHY, ClipMarks, type ClipJob } from './clip-marks.svelte';
	import ClipNoteSheet from './ClipNoteSheet.svelte';
	import { coverSrc, readHref } from '$lib/library/links';
	import { nearFrame, PREVIEW_DEBOUNCE_MS, previewQuality, StreamPreview } from './seek-preview';
	import { canPip, copyStyles, documentPip, moveBack, moveInto, srclang } from './pip';
	import Cover from '$lib/components/content/Cover.svelte';
	import { count as grouped, unitLabel } from '$lib/library/labels';
	import { kindName, unitWord } from '$lib/i18n/kinds';
	import { kindVerb, partWords, type WorkEnd, type WorkNextPart } from '$lib/library/works';
	import {
		type HostFailure,
		langName,
		langRow,
		matchLang,
		qualitiesLine,
		qualityName
	} from '$lib/library/streams';
	import { page } from '$app/state';
	import { offline } from '$lib/offline.svelte';
	import { SiteCheck } from '$lib/site-check.svelte';
	import { keepEpisodesAhead } from '$lib/cache/device';
	import { flushPending, sendProgress } from '$lib/cache/pending';
	import { refreshInBackground } from '$lib/refresh';
	import { SvelteSet } from 'svelte/reactivity';
	import { tv } from '$lib/device.svelte';
	import { fullscreen } from '$lib/reader/fullscreen.svelte';
	import { isTsundokuApp } from '$lib/settings/catalog';
	import { focusScope, registerBack } from '$lib/focus';
	import { isFocusable } from '$lib/focus/dom';

	/**
	 * The player (doc/ANIME.md, "The player"). The reader's rule carries over -- the picture is
	 * the interface -- with the reader's chrome for a video: a 64px top bar, a
	 * scrubber over cells, and the one addition, −10 / pause / +10 in the
	 * middle. Streams come through tsundoku (/api/anime/episode/<id>/videos);
	 * HLS plays through hls.js where the browser has Media Source, natively
	 * where it plays HLS itself. Device layout is CSS (portrait puts the
	 * picture on top with the controls always shown); only what the player
	 * does is script.
	 */
	type Episode = {
		id: number;
		number: number;
		season: number | null;
		title: string;
		note: string;
		durationS: number | null;
		endingAt: number | null;
		/** Its picture's address, '' while it has none. */
		thumb: string;
		available: boolean;
		readAt: number | null;
		lastPosition: number | null;
	};
	/** [lang] the code a cell shows and a choice keeps; [name] in full. */
	type Track = { lang: string; name?: string; src: string };
	type Quality = {
		label: string;
		height: number | null;
		kind: 'hls' | 'file';
		src: string;
		audio: Track[];
		subtitles: Track[];
		/** A downloaded file's seek preview, once the workstation has made it. */
		sprite?: Sprite | null;
		/**
		 * A downloaded file whose tracks switch: the track the file plays by
		 * itself. Any other track plays from its copy (`whatPlays`). A file
		 * without it offers no choice of track; `holds` decides whether it
		 * plays as it is or from its copy with the sound converted.
		 */
		fileTrack?: number;
		/**
		 * What a downloaded file holds, where the workstation read it: what
		 * this device is asked about before the file plays as it is, from a
		 * copy, or from a copy with its sound converted (`whatPlays`).
		 */
		holds?: FileHolds;
		/**
		 * A downloaded file's lower quality: the height its picture is
		 * converted at, and the file's address, which plays where the copy
		 * cannot. Only a press attaches one (`autoQualities`).
		 */
		picture?: number;
		from?: string;
	};
	type Server = { n: number; name: string; qualities: Quality[] };
	type Streams = {
		servers: Server[];
		intro: { start: number; end: number } | null;
		ending: { start: number; end: number } | null;
	};

	let {
		data
	}: {
		data: {
			series: { id: number; title: string; hidden: boolean };
			source: { id: string; name: string } | null;
			episodes: Episode[];
			index: number;
			incognito: boolean;
			/** The clips kept from this episode: the boxes on the scrubber. */
			clips?: { from: number; to: number; id: number }[];
			/** A browsing record (doc/READING-ONLINE.md): its preview, where + ADD posts. */
			record?: { preview: string | null } | null;
			/** Whether MOVE opens for the series (`moveOpens`): NO SERVER's ANOTHER SOURCE. */
			canMove?: boolean;
			/** What it starts in: the series', SETTINGS', the last choice. */
			player: { series: TrackChoice; defaults: TrackChoice; last: TrackChoice; look: SubLook };
			/** The Work's next part, where the last episode ends (doc/WORKS.md, W6). */
			work?: WorkEnd | null;
		};
	} = $props();

	// One player per episode: the page keys it on the episode (+page.svelte), so
	// reading `data` once is right, and NEXT starts a player of its own.
	// svelte-ignore state_referenced_locally
	const { episodes, index } = data;
	const ep = episodes[index];
	const seasons = episodes.some((e) => e.season !== null);
	const ofSeason = episodes.filter((e) => e.season === ep.season).length;
	const next = episodes[index + 1] ?? null;
	const prev = episodes[index - 1] ?? null;
	/**
	 * The Work's next part (doc/WORKS.md, W6). At the last episode the up-next
	 * card the player already draws turns into this one, with the next part's
	 * own verb -- a Work of an anime and its manga says READ -- and nothing
	 * plays it by itself: an episode flows into the next episode, never into
	 * another series.
	 */
	// svelte-ignore state_referenced_locally
	const work = data.work ?? null;
	const workNext =
		work?.next && (work.mode === 'next' || work.mode === 'meanwhile') ? work.next : null;
	const workHref = work ? resolve('/work/[id]', { id: String(work.id) }) : '';
	const workStart = workNext?.entry
		? readHref(workNext.entry.id, 1)
		: workNext
			? resolve('/series/[id]', { id: String(workNext.seriesId) })
			: '';
	let workClosed = $state(false);
	const stateWord = (s: WorkNextPart['state']) =>
		s === 'not-started'
			? m.player_screen_state_not_started()
			: s === 'in-progress'
				? m.player_screen_state_in_progress()
				: s === 'caught-up'
					? m.player_screen_state_caught_up()
					: m.player_screen_state_read();
	/** The next part's own line (Work-EndStates 3): "MANGA · 140 CH. · NOT STARTED". */
	const workMeta = workNext
		? `${kindName(workNext.kind)} · ${grouped(workNext.entries)} ${unitWord(unitLabel(workNext.kind))}. · ${stateWord(workNext.state)}`
		: '';
	const upNext = episodes.slice(index + 1, index + 5);
	const leftInSeason = episodes.filter(
		(e, i) => i > index && e.season === ep.season && e.readAt === null
	).length;
	// svelte-ignore state_referenced_locally
	const seriesHref = resolve('/series/[id]', { id: String(data.series.id) });
	// svelte-ignore state_referenced_locally
	const moveHref = resolve('/series/[id]/move', { id: String(data.series.id) });
	const libraryHref = resolve('/');
	// svelte-ignore state_referenced_locally
	const failureLine = 'failures' in data ? (data.failures ?? null) : null;
	const place = placeLabel(ep, ofSeason, seasons);
	const epShort = (e: Episode) => m.player_screen_ep({ n: e.number });
	const metaOf = (e: Episode) =>
		[
			e.note.toUpperCase(),
			e.durationS ? m.player_screen_minutes({ n: Math.round(e.durationS / 60) }) : ''
		]
			.filter(Boolean)
			.join(' · ');

	// ---- where it is ----------------------------------------------------------------------------
	type Phase =
		| 'resolving'
		| 'challenge'
		| 'playing'
		| 'noServer'
		| 'engine'
		| 'ended'
		/** Offline, and this episode isn't kept on the device (Player Waiting 3d). */
		| 'offline';
	let phase = $state<Phase>('resolving');
	let waited = $state(0);
	/** A site's check, named at once (Browse Calls), not after ten seconds: the readers' own `SiteCheck`. */
	const siteCheck = new SiteCheck();
	const checkingSince = $derived(siteCheck.since);
	$effect(() => {
		if (siteCheck.since !== null && phase === 'resolving') phase = 'challenge';
	});
	let streams = $state<Streams | null>(null);
	let serverN = $state(1);
	let qualityIndex = $state(0);
	const failed = new SvelteSet<number>();
	let failedAt = $state<Record<number, number>>({});
	/** What each failed server's host did, where it said (`askWhy`): a late answer fills the row in. */
	let hostSaid = $state<Record<number, HostFailure>>({});
	let freshTried = false;
	/**
	 * The source's own words when it has the episode only inside a season's zip
	 * ("Only Zip Pack Available"), else null. Known by its words, an extension's
	 * text, never made a kind (doc/BROWSE.md, "A pack of seasons, and an episode
	 * only in a season's zip").
	 */
	let zipSaid = $state<string | null>(null);
	/**
	 * The servers this outage has already moved to. NEVER LOWER's keep branch
	 * records the server it leaves here, and a later move in the same outage
	 * skips them all: without it two slow servers took turns for ever, each
	 * move throwing away what the other had buffered (and `switchServer`'s
	 * stall reset meant nothing bounded it). It lives as long as the outage:
	 * cleared when the picture really plays again (`onTime`), by a manual
	 * server or quality choice, and by a fresh list from `start`.
	 */
	const holdTried = new SvelteSet<number>();
	/** What a stall or a fatal error may move to now: not failed, not already left. */
	const triedNow = () => new Set([...failed, ...holdTried]);

	let video = $state<HTMLVideoElement | null>(null);
	let hls: Hls | null = null;
	let time = $state(0);
	/** The second a reload (a server, a quality, a fresh list) is heading for, until the video is there. */
	let reloadingTo: number | null = null;
	/** How far from that second hls.js may land (a segment's start) and still count as there. */
	const RELOAD_SLACK_S = 10;
	let duration = $state(ep.durationS ?? 0);
	let buffered = $state(0);
	let paused = $state(true);
	let stalled = $state<number | null>(null);
	let stallSeconds = $state(0);
	/**
	 * When the BUFFERING panel's wait began, and its seconds. It is the stall's
	 * start, save across a copy the workstation is still writing: its 503s and
	 * hls.js's asks after them restart only the count that decides
	 * (`stillWriting`), so the panel stays up through the whole wait and counts
	 * from its start. Whatever else ends a count ends the wait: a landing, a
	 * pause, a seek (a held key's every step), a detach.
	 */
	let waitFrom = $state<number | null>(null);
	let waitSeconds = $state(0);
	/** The wait is a copy still being written, which nothing moves at 15 S: the panel names no move. */
	let waitWrites = $state(false);
	/** [landed]: the server it moved to is playing, which a notice held past its 4 s lives to see. */
	let serverNotice = $state<{ from: number; at: number; landed: boolean } | null>(null);
	/** Focus is on the notice (its CHOOSE), so it stays until focus leaves (`holdNotice`). */
	let noticeHeld = $state(false);
	let qualityNotice = $state<{ from: string; to: string; at: number } | null>(null);

	const server = $derived(streams?.servers.find((s) => s.n === serverN) ?? null);
	const quality = $derived(server?.qualities[qualityIndex] ?? null);
	/**
	 * Where PLAYBACK's QUALITY row puts the focus when it opens: the quality in
	 * use, so OK or Enter keeps it; the first when none is (a refused height
	 * sets `qualityIndex` to -1, and CHOOSE opens this sheet), never the
	 * sheet's ✕.
	 */
	const qualityStart = $derived(quality ? qualityIndex : 0);
	const order = $derived(streams?.servers.map((s) => s.n) ?? []);
	/** NO SERVER's reasons, counted over the servers that failed; empty when no host said. */
	const whyNone = $derived(hostReasons(order.map((n) => (failed.has(n) ? hostSaid[n] : null))));
	/**
	 * NEVER LOWER: a stall waits rather than drop the quality, and moves only
	 * to a server where the quality this episode's cap picks (`keptIndex`) is
	 * the chosen one or better: a server's 1080 above a 720 cap is no move.
	 * This device's, as quality is; read once, and the sheet writes it back.
	 */
	let keepQuality = $state(false);
	/** The device's QUALITY from SETTINGS (a cap; null is HIGHEST), read once on mount. */
	let wantedQuality = $state<number | null>(null);
	/**
	 * The quality chosen from this episode's sheet (the no-server panel's CHOOSE
	 * opens the same sheet): a height, or null for a quality the source did not
	 * size, which caps nothing, as a stored null (HIGHEST) does. `undefined` is
	 * "nothing chosen here", so a choice of the uncapped one is still a choice
	 * and wins over the device's QUALITY. It lasts this episode only, and
	 * nothing resets it: the page keys the player on the episode, so the next
	 * one mounts afresh and starts on the device's QUALITY, which only SETTINGS
	 * writes.
	 */
	let episodeQuality = $state<number | null | undefined>(undefined);
	/** The cap this episode plays under: its own choice, else the device's. */
	const wanted = $derived(episodeQuality === undefined ? wantedQuality : episodeQuality);
	/** The height NEVER LOWER keeps: what this episode or the device asked for, or what plays now. */
	const chosenHeight = $derived(keptHeight(wanted, quality?.height ?? null));
	/**
	 * The height NEVER LOWER is waiting at while nothing plays it. Written by
	 * `start` from the height a fresh list was asked to keep, and left standing
	 * when that list is refused, so the panel and TRY AGAIN keep naming it;
	 * cleared when a list plays (`start`), by a choice made by hand
	 * (`byHand`), and by any `start` asked to keep nothing (TRY AGAIN with the
	 * setting off, the next episode's). Left set, it only ever names a height
	 * the next TRY AGAIN asks for, which is what the panel says it waits at.
	 */
	let keptAt = $state<number | null>(null);
	/** The height the words name: the one being kept, or the one playing. */
	const keeping = $derived(keptAt ?? chosenHeight);
	const serverSizes = $derived(
		(streams?.servers ?? []).map((s) => ({ n: s.n, heights: autoOf(s).map((q) => q.height) }))
	);

	// ---- settings: audio and subtitles per series, kept on the workstation ---------
	// The series' choice, else SETTINGS' default, else the last on any anime;
	// quality and dim per device, speed per episode.
	/** A choice made here counts for this series and, as the last one, for every other. */
	const choose = (what: 'audio' | 'subs', v: string | null) => {
		void fetch(`/api/anime/series/${data.series.id}/choice`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ what, v }),
			// A pick and then ← at once: leaving the page cancels a plain request
			// still in flight, and the choice would go with it.
			keepalive: true
		}).catch(() => {
			// Offline: the choice lasts this episode.
		});
	};
	// Quality, dim and volume are this device's, stamped for the workstation's copy (settings/local.ts).
	const load = <T,>(k: string, fallback: T): T => readLocal(k, fallback);
	const save = (k: string, v: Json) => writeLocal(k, v);
	let audioLang = $state<string | null>(null);
	let subLang = $state<string | null>(null);
	/**
	 * How every line looks (doc/ANIME.md, "Subtitles"): the library's one look,
	 * from the page's data so the first line is already drawn in it. In
	 * incognito, the session's look stands in until incognito ends (`SESSION_LOOK`).
	 */
	// The page's look is where it starts: presses change it here, and the page
	// keys the player on the episode, so a new page brings a fresh one.
	// svelte-ignore state_referenced_locally
	let look = $state<SubLook>(readLook(JSON.stringify(data.player.look)));
	let speed = $state(1);
	let dim = $state(0);
	let volume = $state(1);
	let muted = $state(false);
	let cues = $state<Cue[]>([]);
	const line = $derived(cueAt(cues, time));

	/** Where the pointer was, and where the controls last left it. */
	let lastPointer: { x: number; y: number } | null = null;
	let moveAnchor: { x: number; y: number } | null = null;
	/**
	 * The controls come back on a move, not on a jitter: a mouse resting on a
	 * desk sends a pixel or two of movement all the time, and the chrome used
	 * to flash in on every one of them. A quick move from where the pointer
	 * was, or a slow one from where the controls left it, brings them back.
	 */
	function pointerMoved(e: PointerEvent) {
		if (e.pointerType !== 'mouse') return;
		mouse = true;
		const at = { x: e.clientX, y: e.clientY };
		const quick = !!lastPointer && movedEnough(lastPointer, at);
		const drift = !!moveAnchor && movedEnough(moveAnchor, at);
		lastPointer = at;
		if (chrome) {
			moveAnchor = at;
			showChrome();
			return;
		}
		if (quick || drift) {
			moveAnchor = null;
			showChrome();
		} else if (!moveAnchor) moveAnchor = at;
	}

	// ---- chrome --------------------------------------------------------------------------------
	/**
	 * Arrived from the episode before with its controls hidden: they stay
	 * hidden while this one loads and starts, rather than coming up over a
	 * picture nobody touched. The start's own pauses (a server failing over, a
	 * reload) are not the viewer's either, so it lasts until the picture has
	 * played `QUIET_START_S` (onTime) or the viewer shows the controls. Plain,
	 * not state: the effect below reads it as it runs and must not run again
	 * for clearing it.
	 */
	let quietStart = handOffQuiet;
	// eslint-disable-next-line no-useless-assignment -- module state, read by the next player
	handOffQuiet = false;
	let chrome = $state(!quietStart);
	const QUIET_START_S = 3;
	/** Where this episode first played from, for `QUIET_START_S` (it may resume mid-way). */
	let quietFrom: number | null = null;
	let adding = $state(false);
	let added = $state(false);
	let sheet = $state(false);
	let keysOpen = $state(false);
	let resumedAt = $state<number | null>(null);
	let skipAlone = $state(true);
	let seekFlash = $state<{ by: number; to: number } | null>(null);
	let stay = $state(false);
	let mouse = $state(false);
	/**
	 * CURSOR: the player has no timer of its own. It has its own
	 * key, on by default (`$lib/reader/cursor`), and the cursor goes exactly when
	 * the controls go during playback (`chrome` false, HIDE_MOUSE_MS after the
	 * last move) and comes back whenever they do: a move, a key, a pause.
	 * The KEYS dialog holds both up: `?` is a key that brings the
	 * bar, then opens the dialog, and the option must not hide the cursor over
	 * it or its ✕.
	 */
	let cursorOn = $state(true);
	const cursorIdle = $derived(
		cursorOn && mouse && !chrome && !paused && !keysOpen && phase === 'playing'
	);
	let hideTimer: ReturnType<typeof setTimeout> | undefined;

	function showChrome() {
		quietStart = false;
		chrome = true;
		clearTimeout(hideTimer);
		if (!paused && !sheet && !keysOpen)
			hideTimer = setTimeout(() => (chrome = false), mouse ? HIDE_MOUSE_MS : HIDE_TOUCH_MS);
	}

	// BACK: the panel, then the bar, then the series -- which is the
	// screen's own Escape below, so the last step is not this function's.
	$effect(() =>
		registerBack(() => {
			if (noteOf) {
				void noteSheet?.close();
				return true;
			}
			// BACK drops the range before it closes the bar (A9).
			if (clips.mark) {
				clips.drop();
				return true;
			}
			if (keysOpen) {
				keysOpen = false;
				return true;
			}
			// MORE's list and the LOOK page climb before the sheet closes.
			if (sheet && moreOf) {
				void closeMore();
				return true;
			}
			if (sheet && lookOpen) {
				void closeLook();
				return true;
			}
			if (sheet) {
				sheet = false;
				return true;
			}
			// A notice held by the pad goes first, and the pad back to the bar.
			if (serverNotice && noticeHeld) {
				closeNotice();
				if (chrome) barStart()?.focus();
				return true;
			}
			// FULL comes down before the player is left, on any device.
			if (appFull) {
				appFull = false;
				return true;
			}
			if (chrome && phase === 'playing') {
				// On a TV only: elsewhere BACK is not the bar's (the phone, tablet
				// and desktop player leave on Esc).
				if (!tv.current) return false;
				chrome = false;
				clearTimeout(hideTimer);
				return true;
			}
			return false;
		})
	);

	/**
	 * The panel's rows are redrawn when the playing server changes under it (a
	 * stream that fails over), and the row focus was on goes with them; so does
	 * a cell the AUDIO row stops offering as the connection goes (offline, a
	 * downloaded file's row offers its own track alone). A TV has nowhere else
	 * to be, so the panel takes focus back rather than dropping the mark to
	 * nothing. It hears the removal as a `focusout` to nothing, which Chromium
	 * (a TV's WebView) sends as a focused node is removed and Firefox does not.
	 */
	$effect(() => {
		if (!sheet) return;
		const panel = root?.querySelector<HTMLElement>('.sheet');
		if (!panel) return;
		const restore = (e: FocusEvent) => {
			if (e.relatedTarget) return;
			requestAnimationFrame(() => {
				if (document.activeElement !== document.body) return;
				panel.querySelector<HTMLElement>('[data-focus-start]')?.focus();
			});
		};
		panel.addEventListener('focusout', restore);
		return () => panel.removeEventListener('focusout', restore);
	});

	const inIntro = $derived(
		!!streams?.intro && time >= streams.intro.start && time < streams.intro.end
	);
	const inEnding = $derived(
		!!streams?.ending && time >= streams.ending.start && time < streams.ending.end - 1 && !next
	);
	const skip = $derived(
		inIntro ? m.player_screen_skip_intro() : inEnding ? m.player_screen_skip_ending() : null
	);
	// SKIP is the one thing shown without a tap: alone for 8 s, then with the controls only.
	let skipTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		if (!skip) return;
		skipAlone = true;
		clearTimeout(skipTimer);
		skipTimer = setTimeout(() => (skipAlone = false), SKIP_ALONE_MS);
		return () => clearTimeout(skipTimer);
	});
	const offerAt = $derived(
		duration ? offerNextAt(duration, streams?.ending?.start ?? null) : Infinity
	);
	const offering = $derived(phase === 'playing' && !!next && !stay && time >= offerAt);
	/** SKIP on screen: alone for its first seconds, then with the bar. */
	const skipShown = $derived(!!skip && (chrome || skipAlone));
	const endcardShown = $derived(offering && !!next);
	/**
	 * The Work card takes the end card's place on the last episode, from the
	 * same moment the next-episode card would appear (its ending's start, or 30
	 * s before the end). It never counts down and never plays another series
	 * (doc/WORKS.md, W6).
	 */
	const workCardShown = $derived(
		!!workNext && !next && !workClosed && phase === 'playing' && time >= offerAt
	);
	/**
	 * The overlay a TV's pad starts on, PLAY NOW over SKIP: both cannot
	 * be up today (`inEnding` stands down when there is a next), but an ending
	 * skip and PLAY NOW do the same thing and the card is the button the viewer
	 * reaches for, so the card stays first if they ever can be.
	 */
	const overlay = $derived<'next' | 'skip' | 'work' | null>(
		endcardShown ? 'next' : workCardShown ? 'work' : skipShown ? 'skip' : null
	);
	/** The bar's ↑, when an overlay is up: back to the button it was left from. */
	const focusUp = $derived(
		!tv.current || !overlay
			? undefined
			: overlay === 'next'
				? '[data-player-play]'
				: overlay === 'work'
					? '[data-player-work]'
					: '[data-player-skip]'
	);
	const marks = $derived(
		[streams?.intro, streams?.ending]
			.filter((r): r is { start: number; end: number } => !!r && duration > 0)
			.flatMap((r) => [r.start / duration, r.end / duration])
	);
	/**
	 * A copy of this episode's file failed: the file plays as it is from then
	 * on, and its own track is the one named, until a track is picked by hand.
	 */
	let copyRefused = $state(false);
	/**
	 * The track `attach` put in the element for a downloaded file that
	 * switches, with the quality it was for. A connection that comes or goes
	 * moves nothing by itself, so the rule worked out again now would name a
	 * track the element does not play.
	 */
	let attachedHeard = $state.raw<{ quality: Quality; heard: string | null } | null>(null);
	/**
	 * What this device decodes of each file it opens, asked once in this open
	 * and kept nowhere else: a browser is updated between two (`deviceDecodes`).
	 */
	const decodesAsked = new WeakMap<FileHolds, Decodes | null>();
	function decodesOf(q: Quality): Decodes | null {
		if (!q.holds || typeof document === 'undefined') return null;
		let d = decodesAsked.get(q.holds);
		if (d === undefined) {
			const el = document.createElement('video');
			// hls.js takes either; an iPhone has the managed one alone.
			const source =
				globalThis.MediaSource ??
				(globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
			d = deviceDecodes(q.holds, {
				canPlay: (type) => el.canPlayType(type) !== '',
				mse: (type) => source?.isTypeSupported(type) ?? false
			});
			decodesAsked.set(q.holds, d);
		}
		return d;
	}
	/**
	 * What this browser cannot play of the kept file on, where nothing can make
	 * a copy (a tab): said in the band over the picture (`cannotPlay`).
	 */
	const cannot = $derived(quality ? cannotPlay(quality, decodesOf(quality)) : null);
	/**
	 * The one rule, as everything here asks it: the copies allowed now, this
	 * device's answers, and a subtitle track that is pictures chosen, drawn
	 * into a converted copy (doc/ANIME.md, "A subtitle track drawn as pictures").
	 */
	const playsNow = (q: Quality) =>
		whatPlays(q, audioLang, !offline.serverOut && !copyRefused, decodesOf(q), burnOf(q, subLang));
	/**
	 * The track heard, which the label names and the AUDIO row lights where it
	 * offers it (offline, a marked file's own track alone): for a marked
	 * file, the one attached (its copy's, or its own offline and after a copy
	 * failed); for a stream, whose track hls.js switches in place, and an
	 * unmarked file, the one chosen (`whatPlays`).
	 */
	const heard = $derived.by(() => {
		if (!quality) return null;
		if (quality.fileTrack !== undefined && attachedHeard?.quality === quality)
			return attachedHeard.heard;
		return playsNow(quality).heard;
	});
	const playing = $derived(
		playingLabel({
			audio: heard,
			subtitles: subLang,
			burnedIn: !!quality && quality.subtitles.length === 0,
			quality: quality ? qualityName(quality) : null,
			speed
		})
	);

	/** The phone's stream cell names both values, though it draws one (doc/ANIME.md, "Portrait"). */
	const streamName = $derived(
		streamCellName({
			subtitles: subLang
				? (() => {
						// The track's name in full, as its language cell names itself (fullName).
						const t = quality?.subtitles.find((x) => x.lang === subLang);
						return t?.name ?? langName(subLang);
					})()
				: null,
			burnedIn: !!quality && quality.subtitles.length === 0,
			quality: quality ? qualityName(quality) : null
		})
	);

	// ---- who a TV's keys are for ------------------------------------------------------------
	/** Whether the last thing focused was one of the overlay's buttons. */
	let overlayHadFocus = false;
	/** The offer that last took the pad, whether or not the chrome drew it. */
	let offered: 'next' | 'skip' | 'work' | null = null;

	function overlayButton(kind: 'next' | 'skip' | 'work'): HTMLElement | null {
		const selector =
			kind === 'next'
				? '[data-player-play]'
				: kind === 'work'
					? '[data-player-work]'
					: '[data-player-skip]';
		return root?.querySelector<HTMLElement>(selector) ?? null;
	}

	function onFocusIn(e: FocusEvent): void {
		overlayHadFocus = e.target instanceof Element && !!e.target.closest('.endcard, .skip, .upn');
	}

	/**
	 * The offer as it *exists*, not as the chrome draws it: a
	 * SKIP inside its 8 s alone window shows without the bar, and one whose
	 * window has closed shows only with it, so keying the auto-focus on what is
	 * on screen would move the mark every time the bar was revealed -- off the
	 * ▶❚❚ the viewer had just asked for. The offer takes the pad when it starts; a
	 * bar that reveals an offer already running leaves focus where it is.
	 */
	const offer = $derived<'next' | 'skip' | 'work' | null>(
		endcardShown ? 'next' : workCardShown ? 'work' : skip ? 'skip' : null
	);

	/**
	 * PLAY NOW, and SKIP, take focus the moment they are offered on a TV:
	 * OK then does the thing the card offers, in one press. Only a TV, never a
	 * pointer, never over an open sheet. An owner already on the button keeps
	 * it, and PLAY NOW wins over SKIP when both could be up (see `overlay`).
	 */
	$effect(() => {
		const kind = offer;
		const was = offered;
		offered = kind;
		if (!kind || kind === was || !tv.current || sheet || keysOpen) return;
		void tick().then(() => {
			if (offer !== kind || sheet || keysOpen) return;
			const wanted = overlayButton(kind);
			const active = document.activeElement;
			if (!wanted || active === wanted) return;
			// A sheet opened in the same breath keeps the pad: its scope owns it.
			if (active instanceof Element && active.closest('[role="dialog"]')) return;
			wanted.focus({ preventScroll: true });
		});
	});

	/**
	 * The chrome's own 4 s (HIDE_TOUCH_MS) must not strand the pad on a cell it
	 * has just hidden: with the card or SKIP up, `.top` and
	 * `.bottom` are `data-focus-skip`, so a cell focused there is no stop any
	 * more -- every arrow runs the layer's "nothing focused" path (STAY) and OK
	 * clicks the track, which has nothing to do. While an offer is up the offer
	 * keeps the pad; the picture does not take it back.
	 */
	$effect(() => {
		if (!tv.current || chrome || !overlay) return;
		void tick().then(() => {
			if (!tv.current || chrome || !overlay) return;
			const active = document.activeElement;
			if (!(active instanceof HTMLElement) || active === document.body) return;
			if (active.closest('.endcard, .skip, .upn')) return;
			if (isFocusable(active)) return;
			overlayButton(overlay)?.focus({ preventScroll: true });
		});
	});

	/**
	 * When the card or SKIP goes away (STAY, a skip, the mark passed, the
	 * alone window closing), focus lands somewhere real: the seek bar when it
	 * is shown, else nothing -- and the picture keeps the keys. Never on the
	 * node that was removed.
	 */
	$effect(() => {
		if (!tv.current || overlay !== null || !overlayHadFocus) return;
		overlayHadFocus = false;
		if (chrome) scrub?.focus({ preventScroll: true });
		else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});

	// ---- resolving --------------------------------------------------------------------------------
	let waitTimer: ReturnType<typeof setInterval> | undefined;

	async function resolveVideos(fresh: boolean): Promise<Streams | 'down' | 'none'> {
		phase = 'resolving';
		waited = 0;
		zipSaid = null;
		const started = Date.now();
		clearInterval(waitTimer);
		waitTimer = setInterval(() => (waited = Math.round((Date.now() - started) / 1000)), 1000);
		if (data.source) siteCheck.start(data.source.id);
		try {
			const r = await fetch(
				`${resolve('/api/anime/episode/[entry]/videos', { entry: String(ep.id) })}${fresh ? '?fresh=1' : ''}`
			);
			if (r.status === 503) {
				const j = (await r.json().catch(() => ({}))) as { failed?: string; message?: string };
				if (j.failed === 'down') return 'down';
				if (j.message && /only zip pack/i.test(j.message)) zipSaid = j.message;
				return 'none';
			}
			if (!r.ok) return 'none';
			const s = (await r.json()) as Streams;
			return s.servers.length ? s : 'none';
		} catch {
			return 'down';
		} finally {
			clearInterval(waitTimer);
			siteCheck.stop();
		}
	}

	// What this device keeps (doc/ANIME.md, "Offline"): the episodes of this series cached on it.
	const cached = $derived(new Set(offline.entries[data.series.id] ?? []));
	const playable = (e: Episode | null) => !!e && (offline.online || cached.has(e.id));

	/**
	 * `?t=` (doc/HIGHLIGHTS.md, "The way back"): the second this open is
	 * heading for, over the saved place, once. Read here and not on every start:
	 * a retry after a failure hasn't used it yet and still should, and a stream
	 * that fell over and reloaded has, and carries its own second.
	 */
	let urlStart: string | null = page.url.searchParams.get('t');
	/**
	 * The second a `?t=` opened at, until the viewer plays from it or seeks
	 * elsewhere (`takePlace`). A link is not
	 * the viewer's place: nothing is saved while the picture sits where the link
	 * put it (the seek's own timeupdate would have sent it), and an in point past
	 * the ending doesn't mark the episode watched.
	 */
	let heldAt: number | null = null;
	/** MARK IN, MARK OUT, KEEP: the marks, the job's band, and the kept boxes. */
	// The player remounts per episode ({#key} in +page.svelte).
	// svelte-ignore state_referenced_locally
	const clips = new ClipMarks(ep.id, data.clips ?? []);
	$effect(() => {
		// Nothing is ever on the way where no clip can be made: THIS PHONE cuts none.
		if (editionHere() !== 'local') clips.start();
		return () => clips.stopPolling();
	});
	/** Where a clip can't be made, in the player's words; null when it can. */
	const clipRefused = $derived(
		clipReason({
			cuts: !__WEB_EDITION__ ? 'ffmpeg' : editionHere() === 'web' ? 'copy' : null,
			kept: ep.available,
			incognito: data.incognito,
			online: offline.online
		})
	);
	const clipRange$ = $derived(clips.range(time));
	const hasRange = $derived(!!clipRange$ && clipRange$.length > 0);
	/** The band over the picture: a job, newest first, or a KEEP nobody answered. */
	const clipBand = $derived(clips.jobs.at(-1) ?? null);
	/** Made bands go after 6 s of being seen (A7), like UNDO's; a working or failed one stays. */
	let madeHiddenFor = $state<string | null>(null);
	let madeTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const j = clipBand;
		if (!j || j.step !== 'made' || !chrome || madeHiddenFor === j.id) return;
		const id = j.id;
		clearTimeout(madeTimer);
		madeTimer = setTimeout(() => (madeHiddenFor = id), 6000);
		return () => clearTimeout(madeTimer);
	});
	const showBand = $derived(
		chrome &&
			((clipBand !== null && clipBand.step !== 'made') ||
				(clipBand?.step === 'made' && madeHiddenFor !== clipBand.id) ||
				clips.unreachable ||
				clips.refused !== null)
	);
	/**
	 * NOTE on CLIP KEPT's band (A7): its own state, so the band's 6 s timer does
	 * not take it. The episode pauses behind it and plays again on closing only
	 * if it was playing. The sheet owns its words; what it closes with is kept
	 * here, so NOTE again on the same band opens on it.
	 */
	let noteOf = $state<{ job: string; id: number; head: string; wasPlaying: boolean } | null>(null);
	const notesKept: Record<number, string> = {};
	let noteSheet: ClipNoteSheet | undefined = $state();
	function openNote(j: ClipJob) {
		if (j.highlightId === null) return;
		const wasPlaying = !!video && !video.paused;
		video?.pause();
		noteOf = {
			job: j.id,
			id: j.highlightId,
			head: m.player_screen_clip_head({
				length: clock(j.to - j.from),
				entry: j.entryLabel.toUpperCase(),
				from: clock(j.from),
				to: clock(j.to)
			}),
			wasPlaying
		};
	}
	function noteClosed(saved: string) {
		if (!noteOf) return;
		notesKept[noteOf.id] = saved;
		const resume = noteOf.wasPlaying;
		noteOf = null;
		if (resume) void video?.play();
		showChrome();
	}
	// A new KEEP's band is news about another clip: the sheet closes, its words sent.
	$effect(() => {
		const j = clipBand;
		if (noteOf && j && j.id !== noteOf.job) void noteSheet?.close(true);
	});
	const whyWords = (j: ClipJob) =>
		j.why === 'stream' && j.stoppedAt !== null
			? m.player_screen_why_at({ why: CLIP_WHY.stream, at: clock(j.stoppedAt) })
			: CLIP_WHY[j.why ?? 'stream'];
	/**
	 * What a clip is asked for: the subtitle track on now, the audio track
	 * heard (after a copy failed, the file's own, not the one chosen) with its
	 * place in a marked file, and the quality on the screen.
	 */
	const clipTracks = $derived({
		subtitle: subLang,
		...clipAudio(quality, heard, audioLang),
		height: quality?.height ?? null
	});
	/** ENTER is KEEP unless focus is on some other control, which has its own Enter. */
	const enterKeeps = () => {
		const at = document.activeElement;
		if (!(at instanceof HTMLElement)) return true;
		if (at.matches('.track, [data-clip-keep]')) return true;
		return !at.matches('button, a[href], input, select, textarea, summary, [role="button"]');
	};
	/**
	 * A TV marks nothing: its bar is eight cells (▶❚❚, the minute and 10 s
	 * pairs, ← EP., the stream, EP. →), and MARK IN and MARK OUT beside them do
	 * not fit 960 px with the stream's label whole (doc/HIGHLIGHTS.md, "Limits").
	 * It shows the kept ranges and the clips, and makes none; I, O and ENTER
	 * are not its keys, as the KEYS list says.
	 */
	const marksHere = $derived(!tv.current);
	function markInNow() {
		if (clipRefused || !marksHere) return;
		clips.markIn(time);
		showChrome();
	}
	function markOutNow() {
		if (clipRefused || !marksHere || !clips.mark) return;
		clips.markOut(time);
		showChrome();
	}
	function keepRange() {
		if (clipRefused || !marksHere || !hasRange) return;
		void clips.keep(time, clipTracks);
		showChrome();
	}
	/** Where to go instead, if the file turns out shorter than the `?t=`. */
	let pastEnd: { at: number; resumed: boolean } | null = null;

	/** Spends `?t=`, and takes it off the URL so a reload opens at the place it has reached. */
	function takeUrlStart(open: { at: number; resumed: boolean }): number | null {
		if (urlStart === null) return null;
		const t = startSecond(urlStart, duration || ep.durationS);
		urlStart = null;
		const url = new URL(location.href);
		url.searchParams.delete('t');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own URL
		replaceState(url, page.state);
		if (t === null) return null;
		heldAt = t;
		pastEnd = open;
		return t;
	}

	function showResumed(at: number) {
		resumedAt = at;
		setTimeout(() => (resumedAt = null), RESUME_MS);
	}

	/**
	 * A last visit kept what it was sending as it closed or while offline
	 * (`send`), its place and a FINISH among it, and this page loaded before
	 * that was sent. So it goes first, and the page is read again where there
	 * was any.
	 */
	async function sendKept() {
		if (await flushPending()) await refreshInBackground();
		// Its FINISH may have been among it: watched again, it isn't logged twice.
		finished ||= (data.episodes[index] ?? ep).readAt !== null;
	}

	async function start(fresh = false, at?: number, keepAtLeast: number | null = null) {
		const got = await resolveVideos(fresh);
		// Offline, whatever didn't come is an episode the device doesn't keep.
		if (typeof got === 'string' && !offline.online) return void (phase = 'offline');
		if (got === 'down') return void (phase = 'engine');
		if (got === 'none') return void (phase = 'noServer');
		// A fresh list asked to keep a height says so until it plays.
		keptAt = keepAtLeast;
		streams = got;
		failed.clear();
		failedAt = {};
		hostSaid = {};
		holdTried.clear();
		// NEVER LOWER's fresh ask after a fatal error: re-attach only where the
		// quality this episode's cap chooses (as any start) keeps the height. A
		// fresh list that offers less is said out loud below, never attached
		// behind the setting's back.
		let pick = { n: got.servers[0].n, i: startIndex(got.servers[0]) };
		if (keepAtLeast !== null) {
			const keeps = keepPick(
				got.servers.map((s) => ({ n: s.n, heights: autoOf(s).map((q) => q.height) })),
				qualityCap(),
				keepAtLeast
			);
			if (!keeps) {
				// Refused: nothing is current, so no lower quality reads as the one
				// chosen (`chosenHeight` would then name it, and TRY AGAIN keep it).
				// The list stays for CHOOSE's sheet, and the second it stopped at
				// for a choice made there.
				serverN = got.servers[0].n;
				qualityIndex = -1;
				if (at !== undefined) reloadingTo = at;
				phase = 'noServer';
				return;
			}
			pick = keeps;
		}
		// It plays at the kept height (or a higher one): the wait is over.
		keptAt = null;
		serverN = pick.n;
		qualityIndex = pick.i;
		phase = 'playing';
		keepNext();
		await tick();
		// The ending the resolve just found is the one watching counts from, even
		// before the page's own data has it.
		const open =
			at === undefined
				? openAt({
						// The place the last visit left may have come with `sendKept`.
						...(__WEB_EDITION__ ? (data.episodes[index] ?? ep) : ep),
						durationS: duration || ep.durationS,
						endingAt: got.ending?.start ?? ep.endingAt
					})
				: null;
		const linked = open ? takeUrlStart(open) : null;
		attach(at ?? linked ?? open!.at);
		// The band says the saved place won, which it did not when a link did.
		if (open?.resumed && linked === null) showResumed(open.at);
	}

	/**
	 * The cap on a stream's height for this episode: a quality chosen from its
	 * sheet, else the device's QUALITY, else 720 on a phone, else none. The
	 * device's value is read from storage each time, as SETTINGS writes it.
	 */
	function qualityCap(): number | null {
		if (episodeQuality !== undefined) return episodeQuality;
		const want = load<number | null>('tsundoku:anime:quality', null);
		const phone = matchMedia('(max-width: 599px), (max-height: 499px)').matches;
		return want ?? (phone ? 720 : null);
	}

	/** The quality a server starts on: this episode's choice, else the device's, else the best, 720 on a phone. */
	function startIndex(s: Server): number {
		return capIndex(
			autoOf(s).map((q) => q.height),
			qualityCap()
		);
	}

	/**
	 * A server's qualities as the automatic pickers see them (`autoQualities`):
	 * a downloaded file's lower ones only where an encode is already wanted,
	 * because the quality attached on it plays converted, or because the file
	 * itself does (its picture this device cannot take), so the cap picks the
	 * height of the encode it starts anyway.
	 */
	function autoOf(s: Server): Quality[] {
		const first = s.qualities[0];
		const encoding =
			(attachedEncoded && s.n === serverN) ||
			(first?.kind === 'file' &&
				first.picture === undefined &&
				playsNow(first).encoded !== undefined);
		return autoQualities(s.qualities, encoding);
	}

	// ---- playing -----------------------------------------------------------------------------------
	/** When the stream now in the player was asked for (`performance.now()`). */
	let attachedAt = 0;
	/**
	 * The quality `attach` last put in the player and the address it took from
	 * it: a track picked while that quality is on knows whether what plays
	 * moves (`switchTrack`). A new list or another server attaches for itself.
	 */
	let attachedQuality: Quality | null = null;
	let attachedSrc: string | null = null;
	/**
	 * Whether the last attach was made with the server out of reach, which
	 * plays a marked file's own track whatever the choice. Coming back, the
	 * page's data read again as the outbox sends reruns the track effect, which
	 * leaves such an attach alone: the file's own track plays on until a track
	 * is picked (doc/ANIME.md, "In the player"). Every attach sets it again, so
	 * a pick here, a quality, NEXT or a new list ends it. Never true in a tab
	 * and on THIS PHONE, whose server is never out (`offline.serverOut`).
	 */
	let attachedOffline = false;
	/**
	 * The copy the last attach holds, by the address its let-go goes to: its
	 * playlist with this attach's holder. The workstation stops a copy once
	 * nobody holds it (doc/ANIME.md, "When its ffmpeg stops"); a file or a
	 * stream holds nothing.
	 */
	let heldCopy: string | null = null;
	/**
	 * Whether the last attach plays a copy whose picture is encoded: a stall
	 * on it steps down among the converted qualities, then leaves it for the
	 * file.
	 */
	let attachedEncoded = $state(false);
	/** Lets go of [held] on the workstation: kept alive past the page, whose answer nobody waits for. */
	const letGo = (held: string) =>
		void fetch(held, { method: 'DELETE', keepalive: true }).catch(() => undefined);
	async function attach(at: number) {
		if (!video || !quality) return;
		attachedAt = performance.now();
		reloadingTo = at;
		detach();
		// The address comes from the track and the device as much as the
		// quality: a downloaded file's other tracks, and a track this device
		// cannot play in the file, play from copies, through hls.js.
		const q = quality;
		const on = playsNow(q);
		const src = on.src;
		// A copy by what the rule says, not by its address: a file played
		// through hls.js is one the workstation writes for this attach.
		const copy = q.kind === 'file' && on.hls;
		attachedEncoded = on.encoded !== undefined;
		attachedQuality = q;
		attachedSrc = src;
		attachedOffline = offline.serverOut;
		// Each attach holds its copy by an id of its own, which the workstation
		// writes into every piece's name: another tab on the same copy has another.
		if (copy) {
			const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
				b.toString(16).padStart(2, '0')
			).join('');
			heldCopy = `${src}${src.includes('?') ? '&' : '?'}holder=${id}`;
		}
		const load = heldCopy ?? src;
		const { default: HlsClass } = await import('hls.js');
		// Named as the source goes in, so the label never runs ahead of the element.
		attachedHeard = { quality: q, heard: on.heard };
		// A file a hoster links to plays as it is; HLS through hls.js, or the browser's own.
		if (on.hls && HlsClass.isSupported()) {
			const h = new HlsClass(hlsConfig(at, __WEB_EDITION__));
			hls = h;
			/**
			 * The workstation is still writing the copy's piece asked for: it
			 * answered 503 (not written yet), and hls.js asks again. A converted
			 * copy reaches a far second slowly (about 38 times real time for a 5.1
			 * track here: 31 s to 20:00), and that is no stall, so the count that
			 * decides starts again at each answer and each ask again, and runs only
			 * between them (an ask is held 8 s at most, `PIECE_WAIT_MS`, and hls.js
			 * waits at most 8 s before the next). The panel's wait is not restarted
			 * with it (`waitFrom`): BUFFERING stays up and counts from the wait's
			 * start, and names no move at 15 S, since none comes. hls.js's own tries
			 * bound it: once they run out the error is fatal, and the file plays at
			 * the same second.
			 *
			 * A copy whose picture is encoded is not waited for so: a restart's
			 * first piece comes in about a second (measured), so a piece still
			 * not written after that is an encode slower than the picture plays,
			 * which never catches up. Its 503s count as a stall, and the stall
			 * leaves it for the file at the same second (the stall timer below).
			 */
			let writing = false;
			const stillWriting = () => {
				const from = stalled !== null ? waitFrom : null;
				onStall('reset');
				if (video && !video.paused && video.readyState < HAVE_FUTURE_DATA) onStall('waiting');
				if (stalled === null) return;
				// The same wait: only the count that decides started again.
				waitWrites = true;
				if (from === null) return;
				waitFrom = from;
				waitSeconds = stallElapsed(from, Date.now());
			};
			h.on(HlsClass.Events.FRAG_LOADING, () => {
				if (hls === h && writing) stillWriting();
			});
			h.on(HlsClass.Events.FRAG_LOADED, () => (writing = false));
			h.on(HlsClass.Events.ERROR, (_e, d) => {
				if (hls !== h) return;
				if (copy && !on.encoded && !d.fatal && d.response?.code === 503) {
					writing = true;
					stillWriting();
					return;
				}
				// A track's copy that fails (the workstation out of reach, a full
				// disk, a track this browser cannot decode) leaves the file, which is
				// right here, as it is at the same second: its own track beats
				// dropping the download for the source. The file failing is `fail`'s.
				// A 502 is the server's word for a copy whose ffmpeg failed, and is
				// taken on the first ask: hls.js would ask each piece again for half
				// a minute, and a playing player's stall clock (15 s) would drop the
				// download for the source first. A 503 (not written yet) is left to
				// hls.js's own asking again, and is no stall (above).
				if (copy && (d.fatal || d.response?.code === 502)) {
					copyRefused = true;
					void attach(position());
					return;
				}
				if (d.fatal) fail();
			});
			h.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, () => pickAudio());
			h.loadSource(load);
			h.attachMedia(video);
		} else {
			// The browser's own HLS asks with the hold too, so its let-go names it.
			video.src = load;
			video.currentTime = at;
		}
		video.playbackRate = speed;
		void video.play().catch(() => (paused = true));
		void loadSubtitles();
	}

	function detach() {
		hls?.destroy();
		hls = null;
		// A switch, NEXT and leaving all come through here: the copy is let go.
		if (heldCopy) letGo(heldCopy);
		heldCopy = null;
		// What was being waited for is gone with the stream it was on.
		onStall('reset');
	}

	function pickAudio() {
		if (!hls || !quality?.audio.length) return;
		const want = audioLang ?? quality.audio[0].lang;
		const i = hls.audioTracks.findIndex(
			(t) => (t.name ?? '').toUpperCase() === want || (t.lang ?? '').toUpperCase() === want
		);
		if (i >= 0) hls.audioTrack = i;
	}

	async function loadSubtitles() {
		cues = [];
		const i = quality?.subtitles.findIndex((t) => t.lang === subLang) ?? -1;
		const track = quality?.subtitles[i] ?? null;
		// A track that is pictures has no WebVTT (the server's answer is a 404):
		// a converted copy draws it, or nothing does.
		if (!track || quality?.holds?.burns?.includes(i)) return;
		try {
			const r = await fetch(track.src);
			if (r.ok) cues = parseVtt(await r.text());
		} catch {
			// No subtitles this time; the picture still plays.
		}
	}

	/**
	 * Where the episode is: the second a reload is heading for while there is
	 * one. Destroying hls.js empties the video, whose currentTime reads 0 until
	 * the new stream is in, and a server that stopped twice in a row would
	 * otherwise start the episode over.
	 */
	const position = () => reloadingTo ?? video?.currentTime ?? time;

	const NOTICE_MS = 4000;
	let noticeTimer: ReturnType<typeof setTimeout> | undefined;
	/** The notice's 4 s are over, and only focus is keeping it. */
	let noticeDue = false;

	/** SERVER n STOPPED SENDING, for 4 s; a second server stopping starts them again. */
	function showNotice(from: number, at: number) {
		serverNotice = { from, at, landed: false };
		noticeDue = false;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => {
			noticeDue = true;
			if (!noticeHeld) closeNotice();
		}, NOTICE_MS);
	}
	/**
	 * CHOOSE: the sheet, with the bar up under it as from the bar's own cell.
	 * Reached with the bar hidden, the sheet would open inside a player that
	 * reads its own keys (`data-focus-off`), where the pad has no stop.
	 */
	function chooseHere() {
		sheet = true;
		showChrome();
		closeNotice();
	}
	function closeNotice() {
		clearTimeout(noticeTimer);
		serverNotice = null;
	}
	/**
	 * Focus keeps the notice up: 4 s are too few to read a reason and press
	 * CHOOSE with a pad, and a cell that goes from under the mark drops it to
	 * nothing. It goes when focus leaves it, if its time is over.
	 */
	function holdNotice(panel: HTMLElement) {
		const enter = () => (noticeHeld = true);
		const leave = (e: FocusEvent) => {
			if (e.relatedTarget instanceof Node && panel.contains(e.relatedTarget)) return;
			noticeHeld = false;
			if (noticeDue) closeNotice();
		};
		panel.addEventListener('focusin', enter);
		panel.addEventListener('focusout', leave);
		return () => {
			panel.removeEventListener('focusin', enter);
			panel.removeEventListener('focusout', leave);
			// Taken away while held (the end, a quality's own notice): not kept for later.
			noticeHeld = false;
			if (noticeDue) closeNotice();
		};
	}

	/** How often each server's reason was asked for: only the last answer is its row's. */
	const whyAsked: Record<number, number> = {};
	/**
	 * Why server [n] sent nothing, from what the server kept of its host's
	 * answer (`/api/anime/media/<token>/why`): a `<video>` and hls.js say only
	 * that it failed. Nothing waits for it, and no answer leaves the row's
	 * plain STOPPED. One that comes after a fresh list is about the old one.
	 */
	async function askWhy(n: number, src: string | undefined) {
		// A second more, for a slow link between here and the workstation.
		const within = Math.ceil(performance.now() - attachedAt) + 1000;
		const ask = (whyAsked[n] = (whyAsked[n] ?? 0) + 1);
		const list = streams;
		delete hostSaid[n];
		const token = /^\/api\/anime\/media\/([A-Za-z0-9_-]{32})(?:#|$)/.exec(src ?? '')?.[1];
		if (!token) return;
		try {
			const r = await fetch(
				`${resolve('/api/anime/media/[token]/why', { token })}?within=${within}`
			);
			if (!r.ok) return;
			const { host } = (await r.json()) as { host: HostFailure | null };
			if (host && list === streams && whyAsked[n] === ask) hostSaid[n] = host;
		} catch {
			// Said as it always was: STOPPED, with no reason.
		}
	}

	/** A server that stopped: the next at the same second, by itself; only the last failure stops playback. */
	async function fail() {
		const at = position();
		failed.add(serverN);
		failedAt = { ...failedAt, [serverN]: at };
		void askWhy(serverN, quality?.src);
		// NEVER LOWER: only a server that can keep the quality is a move, at the
		// quality this episode's cap picks there; a lower one would be the
		// fall-back the setting refuses.
		const keep = keepQuality ? keepTo() : null;
		const to = keepQuality ? (keep?.n ?? null) : nextServer(order, serverN, failed);
		if (to !== null) {
			showNotice(serverN, at);
			switchServer(to, at, keep?.i);
			return;
		}
		if (keepQuality) {
			// Its address may simply have gone stale, and a fresh list can offer
			// the same height again: ask once, and re-attach only where the kept
			// height plays. A dead hls.js or `<video>` must not be left under a
			// notice that clears in 4 s.
			detach();
			if (!freshTried) {
				freshTried = true;
				await start(true, at, keeping);
				return;
			}
			phase = 'noServer';
			return;
		}
		// Its address may simply have gone stale: the list is asked for afresh once.
		detach();
		if (!freshTried) {
			freshTried = true;
			await start(true, at);
			return;
		}
		phase = 'noServer';
	}

	/**
	 * Onto server [n] at the same second, at quality [index] there. NEVER
	 * LOWER's moves pass the index its rule chose (`keepTo`), and a choice by
	 * hand passes `handIndex`'s (`chooseServer`). Only the setting-off failover
	 * (`fail`) passes none, and takes the height playing now, else the
	 * server's first, as a failover always took.
	 */
	function switchServer(n: number, at = position(), index?: number) {
		const s = streams?.servers.find((x) => x.n === n);
		if (!s) return;
		const height = quality?.height ?? null;
		// Nothing current (a list NEVER LOWER refused): the device's own start.
		const same = quality ? autoOf(s).findIndex((q) => q.height === height) : -1;
		serverN = n;
		qualityIndex = index ?? (same >= 0 ? same : quality ? 0 : startIndex(s));
		onStall('reset');
		void tick().then(() => attach(at));
	}

	/**
	 * A server or a quality picked by hand: the outage it was in is over, so
	 * the tried list is too, and so is any wait NEVER LOWER was holding. From
	 * the no-server panel it is the way out: the stream attaches, and the
	 * player plays it rather than drawing the panel over it.
	 */
	function byHand() {
		holdTried.clear();
		keptAt = null;
		if (phase === 'noServer') phase = 'playing';
	}

	/**
	 * The quality a server picked by hand plays at: the height playing now if
	 * it has it, so a height chosen in the sheet stays chosen, else the one
	 * this device starts it on. Its top would play above a phone's cap.
	 */
	function handIndex(s: Server): number {
		const height = quality?.height ?? null;
		const same = quality ? autoOf(s).findIndex((q) => q.height === height) : -1;
		return same >= 0 ? same : startIndex(s);
	}

	function chooseServer(n: number, index?: number) {
		const s = streams?.servers.find((x) => x.n === n);
		if (!s) return;
		byHand();
		switchServer(n, position(), index ?? handIndex(s));
	}

	/**
	 * A stall with no server left to move to: one quality down on this server,
	 * at the same second. This episode's only: the next starts on the
	 * device's choice again, since the link may be fine by then.
	 */
	function stepDown(i: number) {
		const s = server;
		if (!s?.qualities[i]) return;
		const at = position();
		// A quality picked, by the panel or by hand: the outage's tried list is
		// over with it.
		holdTried.clear();
		qualityNotice = {
			from: quality ? qualityName(quality) : '',
			to: qualityName(s.qualities[i]),
			at
		};
		setTimeout(() => (qualityNotice = null), 4000);
		qualityIndex = i;
		onStall('reset');
		void tick().then(() => attach(at));
	}

	/** The height NEVER LOWER is waiting at, as the no-server panel names it. */
	const keptName = $derived(keeping !== null ? `${keeping}P` : m.player_screen_quality_it_had());

	/** What a stall on what's playing now would move to (the BUFFERING panel names it). */
	const stallNext = (): StallStep => {
		if (!keepQuality)
			return stallStep(
				order,
				serverN,
				failed,
				(server ? autoOf(server) : []).map((q) => q.height),
				qualityIndex
			);
		const to = keepTo();
		return to === null ? null : { server: to.n };
	};

	/** Where NEVER LOWER may move now, and at which quality: this episode's cap decides. */
	const keepTo = () =>
		keepServer(order, serverN, triedNow(), serverSizes, chosenHeight, qualityCap());

	function setQuality(i: number) {
		qualityIndex = i;
		// What the sheet picked is this episode's choice, as `startIndex` reads
		// it, and NEVER LOWER keeps that height until the episode ends. It is
		// not saved: the device's QUALITY is SETTINGS', and a way out of one
		// outage must not cap every later episode. A choice by hand ends the outage.
		byHand();
		episodeQuality = server?.qualities[i]?.height ?? null;
		void tick().then(() => attach(position()));
	}

	function setKeepQuality(on: boolean) {
		keepQuality = on;
		holdTried.clear();
		save('tsundoku:anime:keep', on);
	}

	// The stall clock: a buffer that doesn't fill for 15 s moves to the next
	// server. The rule of when it runs is stallClock's; this is its timer.
	let stallTimer: ReturnType<typeof setInterval> | undefined;
	let stallState: StallClock = NO_STALL;
	/**
	 * When this stall last tried to move (a wall clock, ms). With NEVER LOWER
	 * on, a window that finds no server it may move to leaves the stream where
	 * it is and the panel counting; this is what keeps the 500 ms tick from
	 * trying (and failing) twenty times a second. It lives as long as the stall
	 * and starts over with each new clock (onStall's reset below).
	 */
	let stallTried = 0;
	/** HAVE_FUTURE_DATA: enough at the position to play on from it. */
	const HAVE_FUTURE_DATA = 3;
	function onStall(event: StallEvent) {
		stallState = stallClock(stallState, event, {
			now: Date.now(),
			paused: video?.paused ?? true,
			canPlay: (video?.readyState ?? 0) >= HAVE_FUTURE_DATA
		});
		if (stallState.since === stalled) return;
		// A new start is a new count: a held key's every step goes through here,
		// so the panel (from 2 s) can't paint until the key is let go.
		stalled = stallState.since;
		stallSeconds = 0;
		// A new count is a new wait, unless `stillWriting` carries the wait over it.
		waitFrom = stalled;
		waitSeconds = 0;
		waitWrites = false;
		stallTried = 0;
		clearInterval(stallTimer);
		if (stalled === null) return;
		stallTimer = setInterval(() => {
			if (stalled === null) return clearInterval(stallTimer);
			stallSeconds = stallElapsed(stalled, Date.now());
			waitSeconds = stallElapsed(waitFrom ?? stalled, Date.now());
			if (stallSeconds < STALL_S) return;
			if (keepQuality) {
				// A move that keeps the quality, or a wait. Never `fail()`: it marks
				// this server failed and asks the list afresh, and a fresh list
				// re-attaches whatever it offers. One try a window, so it cannot loop;
				// and the servers already left in this outage are gone for good, so
				// two slow ones cannot take turns.
				if (Date.now() - stallTried < STALL_S * 1000) return;
				stallTried = Date.now();
				const to = keepTo();
				if (to !== null) {
					holdTried.add(serverN);
					switchServer(to.n, position(), to.i);
				}
				return;
			}
			onStall('reset');
			const step = stallNext();
			if (step && 'quality' in step) stepDown(step.quality);
			else if (attachedEncoded) {
				// An encode slower than the picture plays: the file, at the same
				// second, as a copy that failed leaves it. Not `fail()`: the
				// download is right here, and the server list moves on from it.
				copyRefused = true;
				void attach(position());
			} else void fail();
		}, 500);
	}

	// ---- progress: watching is reading --------------------------------------------------------------
	/** How far the picture must have played from a `?t=` to count as the viewer's own. */
	const START_PLAYED_S = 1;
	let opened = false;
	let finished = ep.readAt !== null;
	let lastSent = 0;
	/**
	 * What played, for the log's `duration_ms` (doc/READING-LOG.md).
	 * Only time actually playing counts: paused, buffering, a seek and a hidden
	 * page are not watching (WatchClock). A picture in a floating window is.
	 */
	const watch = new WatchClock();
	/** [leaving]: the page itself is going, not just the player. */
	async function send(kind: 'open' | 'page' | 'finish' | 'close', leaving = false) {
		if (data.incognito) return;
		// Kept until the server has it, on every edition, as the readers keep
		// theirs: a FINISH and the time watched are events, and an episode kept
		// on the device plays offline (src/lib/cache/pending.ts).
		await sendProgress(
			kind,
			{
				seriesId: data.series.id,
				entryId: ep.id,
				page: Math.max(0, Math.floor(time)),
				...(duration > 0 ? { length: Math.round(duration) } : {}),
				durationMs: kind === 'open' ? 0 : watch.lap()
			},
			{ leaving }
		);
	}

	const rangesOf = (b: TimeRanges): [number, number][] =>
		Array.from({ length: b.length }, (_, i) => [b.start(i), b.end(i)]);

	/**
	 * The file's own length, as soon as it is known: the episode's stored one
	 * is a catalogue's figure, and before the first timeupdate a seek on the
	 * scrubber went by it (a paused 8 s clip, tapped at its middle, went
	 * to 720 s of a stored 24 minutes, clamped to the end).
	 */
	function onDuration() {
		if (video && Number.isFinite(video.duration) && video.duration > 0) duration = video.duration;
		else return;
		// The file's own length is the first that can refuse a `?t=` no catalogue
		// could: past it, this open is the plain one it would have been.
		if (pastEnd && heldAt !== null && heldAt >= video.duration) {
			const open = pastEnd;
			heldAt = null;
			// A seek ends the reload's wait: left on the refused second, `onTime`
			// would drop every tick and `position()` would keep answering that second.
			reloadingTo = null;
			video.currentTime = open.at;
			if (open.resumed) showResumed(open.at);
		}
		pastEnd = null;
	}
	function onTime() {
		if (!video) return;
		// Mid-reload the emptied video says 0: neither shown nor sent, or a
		// stream that stopped and never came back wiped the episode's place.
		if (reloadingTo !== null) {
			if (video.readyState < 2 || Math.abs(video.currentTime - reloadingTo) > RELOAD_SLACK_S)
				return;
			reloadingTo = null;
		}
		time = video.currentTime;
		// The picture really plays again: this outage is over, and a later
		// stall may move to a server this one had already left.
		if (holdTried.size && !video.paused && !video.seeking && video.readyState >= HAVE_FUTURE_DATA)
			holdTried.clear();
		if (quietStart && !video.paused) {
			quietFrom ??= time;
			if (time - quietFrom >= QUIET_START_S) quietStart = false;
		}
		watch.tick(Date.now(), time, {
			rate: video.playbackRate,
			watching: isWatching({
				paused: video.paused,
				seeking: video.seeking,
				visibility: document.visibilityState,
				pip: inDocPip || inNativePip
			})
		});
		if (Number.isFinite(video.duration) && video.duration > 0) duration = video.duration;
		buffered = bufferedTo(rangesOf(video.buffered), time);
		if (heldAt !== null) {
			if (video.paused || video.seeking || Math.abs(time - heldAt) < START_PLAYED_S) return;
			heldAt = null;
		}
		if (!opened && time > 0) {
			opened = true;
			void send('open');
		}
		if (opened && Date.now() - lastSent > 15_000) {
			lastSent = Date.now();
			void send('page');
		}
		if (!finished && duration > 0 && isWatchedAt(time, duration, streams?.ending?.start ?? null)) {
			finished = true;
			void send('finish');
		}
	}

	function onEnded() {
		onStall('reset');
		if (!finished && heldAt === null) {
			finished = true;
			void send('finish');
		}
		phase = 'ended';
		// One episode flows into the next (doc/ANIME.md, "The next episode"): no
		// countdown, STAY on the card is the way to stop it. Never into an
		// episode that can't play, and not if the player is on its way out: the
		// next episode would replace the navigation away with one back in.
		if (next && !stay && playable(next) && !leavingReader()) playNext();
	}

	/**
	 * While an episode plays, the device keeps the next one if it's downloaded.
	 * Nothing of a hidden series, nothing while reveal is on, nothing
	 * incognito: the cache refuses those itself, from the facts given.
	 */
	function keepNext() {
		void keepEpisodesAhead(
			data.series.id,
			episodes.map((e, i) => ({
				id: e.id,
				position: i,
				readAt: e.id === ep.id && finished ? Date.now() : e.readAt,
				available: e.available
			})),
			ep.id,
			{ hidden: data.series.hidden, reveal: page.data.reveal, incognito: data.incognito }
		).catch(() => undefined);
	}

	function stayHere() {
		stay = true;
	}
	function playNext() {
		if (!next) return;
		// The next episode starts with the controls as this one leaves them.
		handOffQuiet = !chrome;
		handOffFull = appFull;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves
		void goto(readHref(next.id), { replaceState: true });
	}
	function playPrev() {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves
		if (prev) void goto(readHref(prev.id), { replaceState: true });
	}

	// ---- controls ------------------------------------------------------------------------------------
	function toggle() {
		if (!video) return;
		if (video.paused) void video.play();
		else video.pause();
		showChrome();
	}
	/**
	 * A seek the viewer made: the place is theirs from here. It ends a reload's
	 * wait (left on the second a reload heads for, `onTime` would drop every
	 * tick and `position()` keep answering it) and a `?t=`'s hold, so a seek
	 * made while paused is recorded as a plain open's place is.
	 */
	function takePlace() {
		reloadingTo = null;
		heldAt = null;
	}
	function seek(by: number) {
		if (!video) return;
		takePlace();
		video.currentTime = Math.max(0, Math.min(duration || Infinity, video.currentTime + by));
		time = video.currentTime;
	}
	/** The seek the bar and the media keys show: the flash names the move. */
	function seekWithFlash(by: number) {
		seek(by);
		seekFlash = { by, to: time };
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (seekFlash = null), 900);
		showChrome();
	}
	/** ←/→: the track is a slider and flashes; the picture's own seek stays quiet. */
	function seekArrow(by: number) {
		// Either track: the bar's, or portrait's under the picture.
		if (document.activeElement instanceof HTMLElement && document.activeElement.matches('.track'))
			seekWithFlash(by);
		else seek(by);
	}
	function skipNow() {
		if (!video) return;
		const skippingEnding = !inIntro && !!streams?.ending;
		const r = inIntro ? streams?.intro : streams?.ending;
		if (r) {
			takePlace();
			video.currentTime = r.end;
		}
		// SKIP ENDING is the viewer's other way of finishing an episode:
		// the episode counts as watched the moment it is pressed, not only when
		// the seek's next timeupdate happens to land.
		if (skippingEnding && !finished) {
			finished = true;
			void send('finish');
		}
	}
	function fromStart() {
		takePlace();
		if (video) video.currentTime = 0;
		resumedAt = null;
	}

	let scrub = $state<HTMLElement | null>(null);
	let hoverAt = $state<number | null>(null);
	/**
	 * The line's box, not the element's: on a TV the track carries a
	 * transparent left border so ↑ from ▶❚❚ can reach it, and the line
	 * starts after it. Nothing points at a TV, so no click lands in that
	 * border; everywhere else `clientLeft` is 0.
	 */
	function scrubBox(el: HTMLElement): { left: number; width: number } {
		const box = el.getBoundingClientRect();
		return { left: box.left + el.clientLeft, width: el.clientWidth };
	}
	/**
	 * Where on the timeline a pointer is, 0 to 1, measured on the track it is
	 * over. There are two tracks, the bar's and portrait's, and only one
	 * is drawn at a time: the hidden one's box is 0 wide, so the event's own
	 * track is the one to measure, never a ref to either.
	 */
	function scrubFraction(e: PointerEvent): number | null {
		const box = scrubBox(e.currentTarget as HTMLElement);
		if (!box.width) return null;
		return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
	}
	function scrubTo(e: PointerEvent) {
		const f = scrubFraction(e);
		if (f === null || !video || !duration) return;
		takePlace();
		video.currentTime = f * duration;
		time = video.currentTime;
	}
	function scrubDown(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		// A finger has no hover: its tip shows from the press, the time it sought,
		// and goes with the lift (a touch's pointerleave follows its pointerup).
		if (e.pointerType !== 'mouse') {
			const f = scrubFraction(e);
			if (f !== null && duration) {
				hoverAt = f * duration;
				wantPreview(hoverAt);
			}
		}
		scrubTo(e);
	}
	function scrubMove(e: PointerEvent) {
		const f = scrubFraction(e);
		if (f === null || !duration) return;
		hoverAt = f * duration;
		wantPreview(hoverAt);
		if (e.buttons & 1) scrubTo(e);
	}

	// ---- the seek preview (doc/ANIME.md, "The player") ------------------------------------
	// A downloaded episode shows its sprite's tile in the tip, once the
	// workstation has cut it; until then, and for a downloaded episode always,
	// the time alone. A stream shows a frame of its own lowest quality, read by
	// a hidden second picture only while the pointer is on the bar (seek-preview.ts).
	const sprite = $derived<Sprite | null>(quality?.sprite ?? null);
	let preview: StreamPreview | null = null;
	let previewOf = '';
	let previewTimer: ReturnType<typeof setTimeout> | undefined;
	let previewAsk = 0;
	/**
	 * On a TV there is no pointer: ← → (and ⏩ ⏪) move the time, and while the
	 * move's flash is up the bar's tip shows the sprite's tile for where it
	 * landed, above the time, kept inside the track as the pointer's is.
	 * A downloaded episode's sprite only: a stream's hidden second picture is a
	 * pointer's (it fetches a segment a stop), so a stream's bar shows the time
	 * alone.
	 */
	const tvTipAt = $derived(
		tv.current && sprite && seekFlash && hoverAt === null ? seekFlash.to : null
	);
	/** A stream's last frame, and the time it was drawn for: shown only near it (`nearFrame`). */
	let streamPic = $state<{ src: string; at: number } | null>(null);
	function wantPreview(at: number) {
		// The downloaded server (0) has a file: its sprite, or nothing to fetch.
		if (sprite || !server || server.n === 0) return;
		// In a tab the engine answers one call at a time, so every stop takes the
		// place of the episode's own next slice: on a slow link the picture
		// stalled for it (doc/ANIME.md, "In a tab and on THIS PHONE"). The phone
		// app's engine answers several, and the same build in it keeps this.
		if (__WEB_EDITION__ && !inApp) return;
		const q = previewQuality(server.qualities);
		if (!q) return;
		clearTimeout(previewTimer);
		previewTimer = setTimeout(async () => {
			// Taken before anything is awaited: the first stop may wait on
			// hls.js's chunk, and a leave, a later stop or the player going away
			// meanwhile must find this stop already counted, so it is over.
			const ask = ++previewAsk;
			if (!preview || previewOf !== q.src) {
				// A plain file's preview is the browser's own <video>: hls.js only for a playlist.
				const HlsClass = q.kind === 'hls' ? (await import('hls.js')).default : null;
				if (ask !== previewAsk || hoverAt === null) return;
				preview?.destroy();
				preview = new StreamPreview(q, HlsClass);
				previewOf = q.src;
			}
			const pic = await preview.frameAt(at);
			// A later stop, or the pointer gone: this one is nobody's now.
			if (ask !== previewAsk || hoverAt === null) return;
			streamPic = pic ? { src: pic, at } : null;
		}, PREVIEW_DEBOUNCE_MS);
	}
	// ---- picture-in-picture (doc/ANIME.md, "The player", pip.ts) ------------------------
	let stage = $state<HTMLElement | null>(null);
	let pipWin: Window | null = null;
	/** The picture layer is in a Document Picture-in-Picture window. */
	let inDocPip = $state(false);
	/** The <video> alone is in the browser's own picture-in-picture: the native track shows. */
	let inNativePip = $state(false);
	let pipable = $state(false);
	/**
	 * The subtitles chosen, as a native track for the browser's own PiP to
	 * draw. Not a track that is pictures: it has no WebVTT, and the converted
	 * picture it is drawn into carries it into PiP itself.
	 */
	const pipTrack = $derived(
		quality && burnOf(quality, subLang) === null
			? (quality.subtitles.find((t) => t.lang === subLang) ?? null)
			: null
	);
	let trackEl = $state<HTMLTrackElement | null>(null);
	$effect(() => {
		// Showing always, for whichever PiP window reads it, whether or not
		// the browser says it opened; drawn invisibly on the page (`cueless`)
		// except while it says its PiP has the picture (pip.ts).
		const el = trackEl;
		if (el?.track) el.track.mode = 'showing';
	});
	/**
	 * PIP: the picture layer into a floating window of its own, where Document
	 * Picture-in-Picture exists, else the <video> into the browser's own. A
	 * second press brings it back.
	 */
	async function pip() {
		if (pipWin) {
			closePip();
			return;
		}
		if (document.pictureInPictureElement) {
			await document.exitPictureInPicture().catch(() => undefined);
			return;
		}
		const api = documentPip();
		if (api && stage) {
			const box = stage.getBoundingClientRect();
			let w: Window;
			try {
				w = await api.requestWindow({
					width: Math.max(320, Math.round(box.width / 2)),
					height: Math.max(180, Math.round(box.height / 2))
				});
			} catch {
				return;
			}
			copyStyles(document, w.document);
			w.document.title = document.title;
			moveInto(w, stage);
			pipWin = w;
			inDocPip = true;
			pipInputOff = pipInput(w);
			// The window's own close button, or the browser closing it: the picture comes back.
			w.addEventListener('pagehide', putBack, { once: true });
			return;
		}
		if (video && canPip()) await video.requestPictureInPicture().catch(() => undefined);
	}
	/** The browser's own PiP opening and closing on the <video> (its own button, or PIP). */
	function nativePipEvents(el: HTMLVideoElement) {
		const on = () => (inNativePip = true);
		const off = () => (inNativePip = false);
		el.addEventListener('enterpictureinpicture', on);
		el.addEventListener('leavepictureinpicture', off);
		return () => {
			el.removeEventListener('enterpictureinpicture', on);
			el.removeEventListener('leavepictureinpicture', off);
		};
	}
	let pipInputOff: (() => void) | null = null;
	/**
	 * The floating window's own input. The tapzone's pointer handlers are
	 * Svelte's delegated ones, whose one listener is on the page's root, and
	 * the keys are the page's window: neither hears the floating window's
	 * document. So the window gets native listeners of its own, removed when
	 * the picture comes back: a click on the picture plays or pauses as it does
	 * on the page, and the player's keys work with the window focused, except
	 * Escape, which brings the picture back rather than leaving the page behind
	 * it.
	 */
	function pipInput(w: Window): () => void {
		// Not `instanceof w.Element`: a node moved in keeps the page's prototypes.
		const zoneOf = (e: Event) =>
			((e.target as Element | null)?.closest?.('.tapzone') as HTMLElement | null) ?? null;
		const down = (e: PointerEvent) => {
			if (zoneOf(e)) pressed = { x: e.clientX, y: e.clientY };
		};
		const up = (e: PointerEvent) => {
			const zone = zoneOf(e);
			if (zone) pictureTap(e, zone);
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !keysOpen && !sheet) {
				e.preventDefault();
				closePip();
			} else keydown(e);
		};
		w.document.addEventListener('pointerdown', down);
		w.document.addEventListener('pointerup', up);
		w.addEventListener('keydown', key);
		w.addEventListener('keyup', mediaKeyUp);
		return () => {
			w.document.removeEventListener('pointerdown', down);
			w.document.removeEventListener('pointerup', up);
			w.removeEventListener('keydown', key);
			w.removeEventListener('keyup', mediaKeyUp);
		};
	}
	/** The picture layer back in its place: the player's first child, as the markup has it. */
	function putBack() {
		pipInputOff?.();
		pipInputOff = null;
		if (stage && root) moveBack(root, stage);
		pipWin = null;
		inDocPip = false;
	}
	/** Every way out of PiP: PIP again, NEXT, leaving the page. Never a dead window. */
	function closePip() {
		const w = pipWin;
		putBack();
		w?.close();
	}

	/** The pointer left the bar (a touch's lift too): nothing more is fetched or shown. */
	function leaveScrub() {
		hoverAt = null;
		clearTimeout(previewTimer);
		previewAsk++;
		preview?.leave();
		streamPic = null;
	}
	// Leaving the page is leaving the bar, from the moment it starts.
	// The player stays mounted until the next page's data has loaded: SvelteKit
	// swaps the page only after its load, so a stop whose hls.js chunk came in
	// that window would open a preview behind the way out (the player's sheets
	// carry the only `out:leave`).
	beforeNavigate(({ from, to }) => {
		if (to?.url.pathname !== from?.url.pathname) leaveScrub();
	});

	// Taps on the picture: on a touch screen one shows or hides the controls,
	// and two on a side third seek 10 s, each further tap 10 more. On a mouse a
	// click plays or pauses, and the controls come back by moving the pointer
	// past a threshold: neither a jitter nor a drag is a click.
	let taps: {
		side: -1 | 0 | 1;
		n: number;
		at: number;
		timer?: ReturnType<typeof setTimeout>;
	} | null = null;
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	/** Where the press began: a pointer that wandered is a drag, not a click. */
	let pressed: { x: number; y: number } | null = null;
	function pictureTap(e: PointerEvent, zone = e.currentTarget as HTMLElement) {
		const kind = e.pointerType === 'mouse' ? 'mouse' : 'touch';
		if (kind === 'mouse') {
			mouse = true;
			if (e.button !== 0) return;
		}
		const at = { x: e.clientX, y: e.clientY };
		const tap = isTap(pressed, at);
		pressed = null;
		if (!tap) return;
		const box = zone.getBoundingClientRect();
		const x = (at.x - box.left) / box.width;
		const side: -1 | 0 | 1 = x < 1 / 3 ? -1 : x > 2 / 3 ? 1 : 0;
		const now = Date.now();
		if (taps && now - taps.at < 320 && taps.side === side && side !== 0) {
			clearTimeout(taps.timer);
			taps.n += 1;
			taps.at = now;
			const before = taps.n === 2 ? 0 : seekFor(taps.n - 1);
			seek(side * (seekFor(taps.n) - before));
			seekFlash = { by: side * seekFor(taps.n), to: time };
			clearTimeout(flashTimer);
			flashTimer = setTimeout(() => (seekFlash = null), 900);
			taps.timer = setTimeout(() => (taps = null), 320);
			return;
		}
		taps = { side, n: 1, at: now };
		const does = pictureClick(kind);
		// A click in the middle is never the first of a seek, so it acts at once;
		// on a side third it waits out the double, which seeks instead.
		const act = () => {
			taps = null;
			if (does === 'toggle') toggle();
			else if (chrome && !paused) {
				chrome = false;
				clearTimeout(hideTimer);
			} else showChrome();
		};
		if (does === 'toggle' && side === 0) act();
		else taps.timer = setTimeout(act, 320);
	}

	/**
	 * A held ⏩ / ⏪ moves at most one step this often. The TV app turns
	 * every Android `ACTION_DOWN` into a DOM keydown, repeats included, and its
	 * synthetic event claims `repeat: false` (Keys.kt's `dispatchScript`), so
	 * `e.repeat` alone cannot tell a hold from presses; the pace can. It is
	 * kept per direction, so ⏪ then ⏩ in quick succession both move.
	 *
	 * The pace ends with the key: the app sends the one `ACTION_UP` as a keyup
	 * (Keys.kt), so a press after the button is released is a press again, not
	 * a repeat inside the hold. A remote that never sends a keyup still leaves it
	 * at most this old.
	 */
	const MEDIA_STEP_MS = 500;
	let lastJump: { of: 'forward' | 'back' | null; at: number } = { of: null, at: 0 };

	/** ⏩ or ⏪ let go: the hold is over, so the next press moves. */
	function mediaKeyUp(e: KeyboardEvent) {
		const of = e.key === 'MediaFastForward' ? 'forward' : e.key === 'MediaRewind' ? 'back' : null;
		if (of && lastJump.of === of) lastJump = { of: null, at: 0 };
	}

	function keydown(e: KeyboardEvent) {
		// The clip's note sheet has every key: a letter, a space, ENTER and the
		// arrows are the textarea's, and ESC closes the sheet and nothing else.
		if (noteOf) {
			if (e.key === 'Escape') {
				e.preventDefault();
				void noteSheet?.close();
			}
			return;
		}
		// A TV's remote sends these (doc/TV.md), and they are harmless where
		// nothing does: the same verb as the control it names, on every device.
		const media =
			e.key === 'MediaPlayPause'
				? 'toggle'
				: e.key === 'MediaFastForward'
					? 'forward'
					: e.key === 'MediaRewind'
						? 'back'
						: e.key === 'MediaTrackNext'
							? 'next'
							: e.key === 'MediaTrackPrevious'
								? 'prev'
								: null;
		if (media) {
			e.preventDefault();
			if (media === 'toggle') toggle();
			// ⏩ ⏪ are the long jump: a movie is not clicked through 10 s
			// at a time, and ← → keep the fine step on every device. A browser's
			// own repeats are dropped by `e.repeat`; a remote's arrive as fresh
			// keydowns, which the pace above limits instead. So a held ⏩ moves a
			// minute every 500 ms on a TV; the release ends the pace, so the next
			// press moves even straight after it.
			else if (media === 'forward' || media === 'back') {
				const now = Date.now();
				if (e.repeat || (lastJump.of === media && now - lastJump.at < MEDIA_STEP_MS)) return;
				lastJump = { of: media, at: now };
				seekWithFlash(media === 'forward' ? 60 : -60);
			} else if (media === 'next' && next && playable(next)) playNext();
			else if (media === 'prev' && prev) playPrev();
			return;
		}

		if (keysOpen || sheet) {
			// BACK closes MORE's list before the sheet, and gives MORE its focus back.
			if (e.key === 'Escape' && moreOf) closeMore();
			else if (e.key === 'Escape' && lookOpen) void closeLook();
			else if (e.key === 'Escape') keysOpen = sheet = false;
			return;
		}
		const k = e.key;
		// ← → between STAY and PLAY NOW belong to the focus layer while the
		// card has focus; the picture's seek must not also fire.
		if (
			(k === 'ArrowLeft' || k === 'ArrowRight') &&
			document.activeElement instanceof Element &&
			document.activeElement.closest('.endcard')
		)
			return;
		// On a TV the picture is the interface. With the
		// bar hidden a key brings it: OK, ↑ or ↓ on ▶❚❚; ← → seek and then
		// keep seeking on the bar itself. While a card or SKIP is up the
		// focus layer owns their arrows and OK, so this branch only takes ↓
		// into the bar (their buttons have no stop below them).
		if (
			tv.current &&
			!chrome &&
			(k === 'Enter' ||
				k === 'ArrowUp' ||
				k === 'ArrowDown' ||
				k === 'ArrowLeft' ||
				k === 'ArrowRight')
		) {
			e.preventDefault();
			// The Work card (`.upn`) is an offer too: measured on a Work's
			// last episode, ↓ and ↑ from it brought the bar on ▶❚❚ instead.
			const onOverlay =
				document.activeElement instanceof HTMLElement &&
				!!document.activeElement.closest('.endcard, .skip, .upn');
			if (k === 'Enter' && skip && skipAlone && !onOverlay) skipNow();
			else if (k === 'ArrowLeft' || k === 'ArrowRight') {
				// Part 2: the seek comes with the bar, and the bar keeps the keys.
				seekWithFlash(k === 'ArrowLeft' ? -10 : 10);
				scrub?.focus({ preventScroll: true });
			} else if ((k === 'ArrowDown' || k === 'ArrowUp') && onOverlay) {
				// ↓ out of the card (PLAY NOW's or the Work's, or SKIP) is into
				// the bar; the viewer is on the controls now, so the bar comes
				// with it. ↑ has nothing above it, so the offer keeps the pad
				// rather than opening the bar underneath it and taking the focus
				// back off the button.
				if (k === 'ArrowDown') {
					showChrome();
					scrub?.focus({ preventScroll: true });
				}
			} else {
				// The key brings the bar and puts focus on ▶❚❚, so the next
				// press is the one that acts. While a server's notice is up, ↑ goes
				// straight to its CHOOSE: by way of the bar it is three presses, and
				// the notice is up for 4 s.
				showChrome();
				const choose = k === 'ArrowUp' ? chooseCell() : null;
				(choose ?? barStart())?.focus();
			}
			return;
		}
		if (k === 'Enter' && hasRange && enterKeeps()) {
			keepRange();
			e.preventDefault();
			return;
		}
		if (k === 'Escape' && clips.mark) {
			clips.drop();
			e.preventDefault();
			showChrome();
			return;
		}
		if (k === ' ') toggle();
		else if (k === 'ArrowLeft') seekArrow(-10);
		else if (k === 'ArrowRight') seekArrow(10);
		else if (k === 'ArrowUp') setVolume(volume + KEY_STEP);
		else if (k === 'ArrowDown') setVolume(volume - KEY_STEP);
		else if (k === 'f' || k === 'F') void full();
		else if (k === 'i' || k === 'I') markInNow();
		else if (k === 'o' || k === 'O') markOutNow();
		else if (k === 'm' || k === 'M') setMuted(!muted);
		else if (k === 'c' || k === 'C') setSub(subLang ? null : (quality?.subtitles[0]?.lang ?? null));
		else if ((k === 's' || k === 'S') && skip) skipNow();
		else if ((k === 'n' || k === 'N') && next) playNext();
		else if (k === '?') keysOpen = true;
		else if (k === 'Escape') {
			if (document.fullscreenElement) void document.exitFullscreen();
			else if (appFull) appFull = false;
			else goBackTo(seriesHref);
		} else return;
		e.preventDefault();
		showChrome();
	}

	const VOLUME_KEY = 'tsundoku:anime:volume';
	/**
	 * The one function every volume change goes through: the slider, the
	 * wheel and ↑ ↓. The level is this device's and the next episode starts at
	 * it; mute is never written, so a muted episode can't leave the next one
	 * silent. Setting a level above 0 unmutes, as a slider moved while muted
	 * would otherwise move nothing anyone can hear.
	 */
	function setVolume(v: number) {
		volume = cleanVolume(v);
		if (video) video.volume = volume;
		save(VOLUME_KEY, volume);
		if (muted && volume > 0) setMuted(false);
	}
	/** The VOL cell's slider: a pointer's, so it has no key handler; ↑ ↓ are the keys. */
	let volOpen = $state(false);
	function volAt(e: PointerEvent) {
		const el = e.currentTarget as HTMLElement;
		const box = el.getBoundingClientRect();
		setVolume(verticalFraction(e.clientY, { top: box.top, height: box.height }));
	}
	function volDown(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		volAt(e);
	}
	function volMove(e: PointerEvent) {
		if (e.buttons & 1) volAt(e);
	}
	/** The wheel over the cell or its slider steps 5 %; not passive, so the page doesn't scroll. */
	function volWheel(node: HTMLElement) {
		const onWheel = (e: WheelEvent) => {
			if (!e.deltaY) return;
			e.preventDefault();
			setVolume(volume + (e.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP));
			showChrome();
		};
		node.addEventListener('wheel', onWheel, { passive: false });
		return () => node.removeEventListener('wheel', onWheel);
	}
	function setMuted(m: boolean) {
		muted = m;
		if (video) video.muted = m;
	}
	function setSpeed(s: number) {
		speed = s;
		if (video) video.playbackRate = s;
	}
	function setAudio(lang: string) {
		chosenHere = true;
		audioLang = lang;
		// A track picked by hand tries its copy again, after one failed.
		copyRefused = false;
		choose('audio', lang);
		pickAudio();
		switchTrack();
	}
	/**
	 * A downloaded file's track picked, or worked out, while it plays: the file
	 * or that track's copy is attached again at the same second, as a quality
	 * is (`setQuality`). Only while the quality attached is the one on: a list
	 * or a server that is new attaches itself, once, already on the track.
	 */
	function switchTrack() {
		if (!quality || attachedQuality !== quality) return;
		const want = playsNow(quality).src;
		if (want !== attachedSrc) void attach(position());
	}
	function setSub(lang: string | null) {
		chosenHere = true;
		subLang = lang;
		// A track that is pictures picked by hand tries its copy again, after one failed.
		if (quality && burnOf(quality, lang) !== null) copyRefused = false;
		choose('subs', lang);
		void loadSubtitles();
		// One drawn into a converted copy, and a text one or OFF after it, move
		// what plays: the copy, or the file, at the same second.
		switchTrack();
	}
	/**
	 * The AUDIO and SUBTITLES rows (doc/ANIME.md, "The settings sheet"):
	 * a wrapping grid of codes, and past LANG_ROW_MAX languages only those that
	 * matter, the rest one per line behind MORE · N. [moreOf] is the row whose
	 * list is open.
	 */
	let moreOf = $state<'audio' | 'subs' | null>(null);
	let device = $state<string | undefined>(undefined);
	const fullName = (t: Track) => t.name ?? langName(t.lang);
	const audioOn = (lang: string | null) => !!quality && (heard ?? audioLang) === lang;
	const subOn = (lang: string | null) => subLang === lang;
	const audioRow = $derived.by(() => {
		// Offline a downloaded file plays its own track, and only the workstation
		// makes another's copy: the row offers that one alone (`tracksOffered`).
		// MORE's list is this one too, so the two cannot offer different tracks.
		const all = quality ? tracksOffered(quality, offline.serverOut) : [];
		const r = langRow(
			all.map((t) => t.lang),
			[
				audioLang ?? all[0]?.lang,
				// The original, which the audio starts on.
				all[0]?.lang,
				data.player.series.audio,
				data.player.defaults.audio,
				device,
				'EN'
			]
		);
		return { all, shown: all.filter((t) => r.shown.includes(t.lang)), more: r.more };
	});
	const subRow = $derived.by(() => {
		const all = quality?.subtitles ?? [];
		const r = langRow(
			all.map((t) => t.lang),
			[subLang, data.player.series.subs, data.player.defaults.subs, device, 'EN']
		);
		return { shown: all.filter((t) => r.shown.includes(t.lang)), more: r.more };
	});
	const langCell = (which: 'audio' | 'subs', lang: string) =>
		root?.querySelector<HTMLElement>(`.langs[data-which="${which}"] [data-lang="${lang}"]`);
	async function openMore(which: 'audio' | 'subs') {
		moreOf = moreOf === which ? null : which;
		if (!moreOf) return;
		await tick();
		// Into the list, on what is playing, so a remote's ↓ goes on from there.
		const list = root?.querySelector<HTMLElement>('.langlist');
		(
			list?.querySelector<HTMLElement>('.on') ?? list?.querySelector<HTMLElement>('button')
		)?.focus();
	}
	async function closeMore() {
		const which = moreOf;
		moreOf = null;
		await tick();
		// Focus goes back to MORE, which opened the list. Offline a downloaded
		// file's AUDIO row can be down to one track, with no MORE left (the list
		// stays open, offering what the row offers): then to the row's lit
		// cell, else its first, so it never falls to the page.
		const row = root?.querySelector<HTMLElement>(`.langs[data-which="${which}"]`);
		(
			row?.querySelector<HTMLElement>('.more') ??
			row?.querySelector<HTMLElement>('.on') ??
			row?.querySelector<HTMLElement>('button')
		)?.focus();
	}
	async function pickMore(which: 'audio' | 'subs', lang: string) {
		if (which === 'audio') setAudio(lang);
		else setSub(lang);
		moreOf = null;
		await tick();
		// The pick is a cell of the row now (what is on always is): focus goes there.
		langCell(which, lang)?.focus();
	}
	// ---- the subtitle look's page (SUBTITLES › LOOK, Sub-Look) -----------------------------------
	/**
	 * A look changed in incognito is kept by nobody: it lasts in this tab's
	 * session, read only while the page is incognito, and the first player page
	 * that is not drops it. KEEP IT is the one way it reaches the workstation.
	 */
	const SESSION_LOOK = 'tsundoku:anime:incognito-look';
	/** SUBTITLES › LOOK is open in the sheet, in place of its rows. */
	let lookOpen = $state(false);
	/** The band that says the outline moved to THIN, with UNDO: the look before the press. */
	let lookBand = $state<{ before: SubLook } | null>(null);
	/** KEEP IT was pressed: the look shown is the library's now. */
	let lookKept = $state(false);
	const lookChanged = $derived(!sameLook(look, TODAYS_LOOK));
	/** Each look value's word, SETTINGS' own, called where drawn so it follows the reader's language. */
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
	/** The look is the workstation's: offline the page shows it, and nothing changes it. */
	const lookOffline = $derived(offline.serverOut && !data.incognito);
	function keepLook(next: SubLook, keep = false) {
		if (data.incognito && !keep) {
			try {
				sessionStorage.setItem(SESSION_LOOK, JSON.stringify(next));
			} catch {
				// No session storage: the look lasts this page.
			}
			return;
		}
		void fetch('/api/anime/look', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ look: next, keep }),
			// A press and then ← at once: leaving cancels a plain request in flight.
			keepalive: true
		}).catch(() => {
			// Offline: the cells are dimmed, so nothing is pressed then.
		});
	}
	function setLook(next: SubLook) {
		if (sameLook(next, look)) return;
		look = next;
		lookKept = false;
		keepLook(next);
	}
	function pressLookCell<K extends keyof SubLook>(field: K, value: SubLook[K]) {
		const r = pressLook(look, field, value);
		if (sameLook(r.look, look)) return;
		lookBand = r.moved ? { before: look } : null;
		setLook(r.look);
	}
	function stepLookSize(by: -1 | 1, e: MouseEvent) {
		lookBand = null;
		setLook(stepLook(look, by));
		// At an end its own cell dims: focus goes to the other, so OK, OK, OK walks back.
		const end = by > 0 ? look.size === SUB_STEPS[SUB_STEPS.length - 1] : look.size === SUB_STEPS[0];
		if (end)
			(e.currentTarget as HTMLElement)
				.closest('.lsize')
				?.querySelector<HTMLElement>(by > 0 ? '[data-look="minus"]' : '[data-look="plus"]')
				?.focus();
	}
	function undoLook() {
		if (!lookBand) return;
		const before = lookBand.before;
		lookBand = null;
		setLook(before);
	}
	function resetLook() {
		lookBand = null;
		setLook({ ...TODAYS_LOOK });
	}
	function keepIt() {
		keepLook(look, true);
		lookKept = true;
	}
	async function openLook() {
		lookOpen = true;
		await tick();
		// Into the page, on the size's +, the control a remote reaches first.
		root?.querySelector<HTMLElement>('.lookpage [data-look="plus"]:not([disabled])')?.focus();
	}
	async function closeLook() {
		lookOpen = false;
		lookBand = null;
		await tick();
		root?.querySelector<HTMLElement>('.lookcell')?.focus();
	}
	/**
	 * The page's own arrows on a TV (Sub-Look 2C, 2D): ↑ ↓ move a row,
	 * landing on the cell that is on; ← → walk a row; a dimmed cell is passed
	 * over. The page is `data-focus-off`, so the focus layer leaves these to it;
	 * BACK stays the layer's.
	 */
	function lookKeys(e: KeyboardEvent) {
		if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
		const page = e.currentTarget as HTMLElement;
		const rows = [...page.querySelectorAll<HTMLElement>('[data-look-row]')].filter((r) =>
			r.querySelector('button:not([disabled])')
		);
		const here = document.activeElement as HTMLElement | null;
		const at = rows.findIndex((r) => here && r.contains(here));
		const stops = (r: HTMLElement) => [
			...r.querySelectorAll<HTMLElement>('button:not([disabled])')
		];
		e.preventDefault();
		if (at < 0) return void stops(rows[0] ?? page)[0]?.focus();
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			const row = stops(rows[at]);
			const i = row.indexOf(here!);
			row[i + (e.key === 'ArrowRight' ? 1 : -1)]?.focus();
			return;
		}
		const to = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
		if (!to) return;
		(to.querySelector<HTMLElement>('button.on:not([disabled])') ?? stops(to)[0])?.focus();
	}
	/** This device's px at the size chosen, as the line is drawn: what the size's middle cell says. */
	let linePx = $state(0);
	let lineEl = $state<HTMLElement | null>(null);
	$effect(() => {
		void [look.size, lookOpen, portraitBand, stageH];
		const el = lineEl;
		if (el)
			void tick().then(() => (linePx = Math.round(parseFloat(getComputedStyle(el).fontSize))));
	});
	const pxWords = $derived.by(() => {
		if (!linePx) return '';
		const upright = portraitBand && !tv.current;
		return upright
			? m.player_screen_px_upright({ a: linePx, b: subtitlePx(look.size, 20) })
			: (tv.current
					? m.player_screen_px_tv
					: mouse
						? m.player_screen_px_window
						: m.player_screen_px_screen)({ a: linePx });
	});
	/** Held upright, the picture a band under the bar: the line's size and place are the band's. */
	let portraitBand = $state(false);
	/**
	 * The line shown while the page is open never leaves (Sub-Look's "SEEN AT
	 * ONCE"): the cue on screen, else the last one shown, else the next in the
	 * track, else, before the track has loaded, a sample line.
	 */
	let lastLine = $state<string | null>(null);
	$effect(() => {
		if (line) lastLine = line;
	});
	const shownLine = $derived(
		line ??
			(lookOpen
				? (lastLine ?? cues.find((c) => c.start >= time)?.text ?? m.player_screen_sample_line())
				: null)
	);
	/**
	 * Where the line's edge sits (`lineClear`): measured against what is up,
	 * the bar and an offer over it, or the top bar for TOP, each time one of
	 * them comes or goes, the sheet opens or the picture's size changes.
	 */
	let lineEdge = $state<{ edge: 'bottom' | 'top'; px: number } | null>(null);
	let stageH = $state(0);
	function measureLine() {
		if (!stage || !root) return;
		const s = stage.getBoundingClientRect();
		if (inDocPip || !s.height) {
			lineEdge = lineClear(look.pos, { picture: s.height || stage.clientHeight });
			return;
		}
		// The controls are hidden while the sheet is open, whatever `chrome` says.
		const up = chrome && !sheet;
		const top = root.querySelector<HTMLElement>('header.top');
		const bar = root.querySelector<HTMLElement>('footer.bottom');
		const offers = [...root.querySelectorAll<HTMLElement>('.skip, .endcard, .resume')].map(
			(el) => s.bottom - el.getBoundingClientRect().top
		);
		lineEdge = lineClear(look.pos, {
			picture: s.height,
			bar: up && bar ? s.bottom - bar.getBoundingClientRect().top : 0,
			top: up && top ? top.getBoundingClientRect().bottom - s.top : 0,
			offer: Math.max(0, ...offers)
		});
	}
	$effect(() => {
		void [chrome, sheet, skipShown, endcardShown, resumedAt, look.pos, stageH, inDocPip];
		void tick().then(measureLine);
	});
	function setDim(v: number) {
		dim = v;
		save('tsundoku:anime:dim', v);
	}

	let root = $state<HTMLElement | null>(null);
	/** The bar's own start: ▶❚❚. */
	const barStart = () => root?.querySelector<HTMLElement>('.cells [data-focus-start]') ?? null;
	const chooseCell = () => root?.querySelector<HTMLElement>('[data-player-choose]') ?? null;
	/**
	 * Inside tsundoku's Android app. Its window is the screen already, and a
	 * fullscreen element there is a bare picture the WebView swaps itself for,
	 * which only flashes black (doc/ANDROID.md, "A fullscreen picture"); so FULL
	 * there is the page's own: the picture fills the window, nothing under it.
	 * Read after hydration, as the server can't know.
	 */
	let inApp = $state(false);
	/** FULL in the app (`inApp`): the page's own, never the WebView's. */
	let appFull = $state(false);
	const fullOffered = $derived(fullscreen.available || inApp);
	/**
	 * FULL is on, either way: the picture alone, without portrait's controls
	 * and UP NEXT beneath it (doc/ANIME.md, "Portrait"). The player is the only
	 * element this page makes fullscreen, so the document's answer is its.
	 */
	const filled = $derived(appFull || fullscreen.on);
	async function full() {
		if (inApp) {
			appFull = !appFull;
			showChrome();
			return;
		}
		// Elsewhere, offered only where a browser's frame is around the page (fullscreenOffered).
		if (!fullscreen.available) return;
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			// FULL never turns the phone (doc/ANIME.md, "Portrait"): held upright a
			// portrait drama fills the screen; turned, a film does.
			else await root?.requestFullscreen();
		} catch {
			// Not every browser allows it.
		}
	}

	onMount(() => {
		// Incognito's look, while it lasts; any other player page drops it.
		try {
			if (data.incognito) {
				const kept = sessionStorage.getItem(SESSION_LOOK);
				if (kept) look = readLook(kept);
			} else sessionStorage.removeItem(SESSION_LOOK);
		} catch {
			// No session storage: nothing was kept there.
		}
		const upright = matchMedia('(orientation: portrait)');
		const band = () => (portraitBand = upright.matches);
		band();
		upright.addEventListener('change', band);
		dim = load<number>('tsundoku:anime:dim', 0);
		keepQuality = load<boolean>('tsundoku:anime:keep', false);
		wantedQuality = load<number | null>('tsundoku:anime:quality', null);
		// Read once, before the stream starts, so the first frame is already at it.
		volume = cleanVolume(load<unknown>(VOLUME_KEY, 1));
		if (video) video.volume = volume;
		device = navigator.language;
		inApp = isTsundokuApp(navigator.userAgent);
		appFull = inApp && handOffFull;
		handOffFull = false;
		mouse = matchMedia('(pointer: fine)').matches;
		cursorOn = playerCursorOn();
		pipable = canPip();
		let gone = false;
		// In the web edition the server is this tab, so the wait is short and the
		// place is read after it. A computer's workstation may not answer for a
		// while (asleep, a tunnel down): the episode starts at once, and what
		// was kept is sent beside it.
		if (__WEB_EDITION__)
			void sendKept()
				.catch(() => undefined)
				.then(() => gone || start());
		else {
			void start();
			void sendKept().catch(() => undefined);
		}
		const close = () => opened && void send('close', true);
		// A page closed or left without the component's end (a reload, another
		// site) still lets its copy go. The hold is kept: a page that comes back
		// from the back-forward cache asks on with it, which holds the copy again.
		const release = () => heldCopy && letGo(heldCopy);
		addEventListener('pagehide', close);
		addEventListener('pagehide', release);
		return () => {
			gone = true;
			removeEventListener('pagehide', close);
			removeEventListener('pagehide', release);
			// NEXT and leaving the page destroy the player: the picture comes back
			// first, and the floating window goes with it rather than staying
			// empty. Here and not in onDestroy, which runs on the server too.
			closePip();
			if (document.pictureInPictureElement === video)
				void document.exitPictureInPicture().catch(() => undefined);
		};
	});
	onDestroy(() => {
		if (opened) void send('close');
		detach();
		// A stop still waiting on hls.js's chunk must not open a preview on a gone player.
		previewAsk++;
		preview?.destroy();
		siteCheck.stop();
		for (const t of [waitTimer, stallTimer]) clearInterval(t);
		for (const t of [hideTimer, flashTimer, previewTimer, noticeTimer]) clearTimeout(t);
	});

	// The tracks to start with, once the source says which it has (startTracks:
	// the series', SETTINGS', the last on any anime, then the original audio and
	// the device's language, never a subtitle track that is pictures). Worked
	// out, not chosen, so nothing is saved; worked out again for each server the
	// player moves to (the first may have none), until a choice is made in the
	// sheet.
	let chosenHere = false;
	$effect(() => {
		if (!quality || chosenHere) return;
		const audio = quality.audio.map((a) => a.lang);
		const subs = quality.subtitles.map((t) => t.lang);
		// An older kept choice may name PT for PT-BR, or HUN for HU: each is
		// read as the offered track it meant (matchLang).
		const fit = (c: TrackChoice): TrackChoice => ({
			...c,
			audio: c.audio === undefined ? undefined : (matchLang(c.audio, audio) ?? c.audio),
			subs: c.subs == null ? c.subs : (matchLang(c.subs, subs) ?? c.subs)
		});
		const start = startTracks({
			audio,
			subs,
			series: fit(data.player.series),
			defaults: fit(data.player.defaults),
			last: fit(data.player.last),
			device: matchLang(navigator.language, subs) ?? deviceLang(navigator.language),
			drawn: (quality.holds?.burns ?? []).map((i) => subs[i])
		});
		subLang = start.subs;
		void loadSubtitles();
		audioLang = start.audio;
		pickAudio();
		// A file has no track event to wait for: its first attach (`start`, after
		// this effect has run in its `tick`) already takes the track worked out
		// here. Worked out again over the quality already attached (the page's
		// data reloaded with another series choice, made elsewhere), it moves
		// what plays at the same second, or the label would name a track the
		// element does not play. A new list is a new quality, which attaches
		// itself. Not over a quality attached while the server was out of reach
		// (`attachedOffline`): the data read again as the outbox sends at the
		// return would attach the chosen track's copy unasked, and the file's
		// own track plays on until a pick here, which attaches by itself. A
		// choice made elsewhere waits for that pick too. In a tab and on THIS
		// PHONE the server is never out, so this never holds there.
		if (!attachedOffline) untrack(switchTrack);
	});
	$effect(() => {
		void paused;
		void sheet;
		void keysOpen;
		// Handed over quiet: nothing comes up while the picture loads and starts.
		if (quietStart && !sheet && !keysOpen) {
			chrome = false;
			clearTimeout(hideTimer);
			return;
		}
		if (!paused && !sheet && !keysOpen) showChrome();
		// Reaching the end pauses the element too (`pause` comes before `ended`),
		// but nobody paused it: the controls stay as they were, so the hand-over
		// to the next episode (`playNext`) still knows whether they were hidden.
		else if (paused && video?.ended && !sheet && !keysOpen) clearTimeout(hideTimer);
		else {
			chrome = true;
			clearTimeout(hideTimer);
		}
	});

	const pct = (v: number) => (duration > 0 ? `${Math.min(100, (v / duration) * 100)}%` : '0%');
	const scale = $derived(challengeScale(waited));
	const waitLabel = $derived(
		checkingSince !== null ? checking(editionHere()) : m.player_screen_finding_video()
	);
</script>

<svelte:window onkeydown={keydown} onkeyup={mediaKeyUp} />

<!-- A language row of the sheet: equal cells of codes, as many to a line
     as fit, the name in full as each one's title; MORE · N opens the rest as a
     list, one language a line, in the same sheet. -->
{#snippet langGrid(
	which: 'audio' | 'subs',
	all: Track[],
	row: { shown: Track[]; more: number },
	on: (lang: string | null) => boolean,
	pick: (lang: string | null) => void
)}
	<div
		class="langs"
		data-which={which}
		role="group"
		aria-label={which === 'audio' ? m.player_screen_audio_aria() : m.player_screen_subtitles_aria()}
	>
		{#if which === 'subs'}
			<button type="button" class:on={on(null)} aria-pressed={on(null)} onclick={() => pick(null)}
				>{m.settings_off()}</button
			>
		{/if}
		{#each row.shown as t (t.src)}
			<button
				type="button"
				data-lang={t.lang}
				class:on={on(t.lang)}
				aria-pressed={on(t.lang)}
				title={fullName(t)}
				aria-label={fullName(t)}
				onclick={() => pick(t.lang)}>{t.lang}</button
			>
		{/each}
		{#if row.more}
			<button
				type="button"
				class="more"
				aria-expanded={moreOf === which}
				onclick={() => openMore(which)}>{m.player_screen_more_n({ n: row.more })}</button
			>
		{/if}
	</div>
	{#if moreOf === which}
		<div
			class="langlist"
			role="group"
			aria-label={which === 'audio'
				? m.player_screen_every_audio_aria()
				: m.player_screen_every_subtitle_aria()}
		>
			{#each all as t (t.src)}
				<button
					type="button"
					class="li"
					class:on={on(t.lang)}
					aria-pressed={on(t.lang)}
					onclick={() => pickMore(which, t.lang)}
				>
					<span>{fullName(t).toUpperCase()}</span>
					<span class="r">{on(t.lang) ? `● ${t.lang}` : t.lang}</span>
				</button>
			{/each}
		</div>
	{/if}
{/snippet}

<!--
	SUBTITLES › LOOK (the handoff's Sub-Look): five controls and RESET, every
	press redrawing the held line. Its own arrows on a TV (`lookKeys`).
-->
{#snippet lookPage()}
	<!-- A group of buttons whose arrows the group moves between on a TV (the
	     focus layer leaves a `data-focus-off` subtree to it): the keys reach
	     the buttons, the group only routes them. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="srows lookpage"
		role="group"
		aria-label={m.player_screen_look_aria()}
		data-focus-off
		onkeydown={lookKeys}
	>
		{#if data.incognito && !lookKept}
			<div class="lband incog" role="status">
				<div class="lb-t">
					<div>{m.player_screen_incognito_look()}</div>
					<div class="mut">{m.player_screen_incognito_gone()}</div>
				</div>
				<button type="button" class="lb-c" onclick={keepIt}>{m.player_screen_keep_it()}</button>
			</div>
		{/if}
		{#if lookBand}
			<div class="lband" role="status">
				<div class="lb-t">
					<div>{m.settings_look_moved({ from: OUTLINE_WORD[lookBand.before.outline]() })}</div>
					<div class="mut">{m.settings_look_moved_why()}</div>
				</div>
				<button type="button" class="lb-c" onclick={undoLook}>{m.settings_undo()}</button>
			</div>
		{/if}
		<div class="srow2" data-look-row>
			<div class="lab">{m.settings_row_size()}</div>
			<div class="val">
				<div class="seg lsize" role="group" aria-label={m.settings_look_size_aria()}>
					<button
						type="button"
						data-look="minus"
						aria-label={m.settings_smaller()}
						disabled={lookOffline || look.size === SUB_STEPS[0]}
						onclick={(e) => stepLookSize(-1, e)}>−</button
					>
					<div class="lnow">
						<span>{look.size}%</span><span class="px">{pxWords}</span>
					</div>
					<button
						type="button"
						data-look="plus"
						aria-label={m.settings_larger()}
						disabled={lookOffline || look.size === SUB_STEPS[SUB_STEPS.length - 1]}
						onclick={(e) => stepLookSize(1, e)}>+</button
					>
				</div>
				<div class="note">{m.player_screen_size_range()}</div>
			</div>
		</div>
		<div class="srow2" data-look-row>
			<div class="lab">{m.settings_look_colour()}</div>
			<div class="val">
				<div class="seg lcolors" role="group" aria-label={m.settings_look_colour_aria()}>
					{#each Object.entries(SUB_COLORS) as [c, hex] (c)}
						<button
							type="button"
							class:on={look.color === c}
							aria-pressed={look.color === c}
							disabled={lookOffline}
							onclick={() => pressLookCell('color', c as SubLook['color'])}
							><i style:background={hex} aria-hidden="true"></i>{COLOR_WORD[
								c as SubColor
							]()}</button
						>
					{/each}
				</div>
			</div>
		</div>
		{@render lookSeg(
			m.settings_look_background(),
			'bg',
			SUB_BGS.map((v) => ({
				v,
				t: v === 'none' ? m.settings_look_none() : v === 100 ? m.settings_look_solid() : `${v}%`
			})),
			m.player_screen_bg_note()
		)}
		{@render lookSeg(
			m.settings_look_outline(),
			'outline',
			SUB_OUTLINES.map((v) => ({ v, t: OUTLINE_WORD[v]() })),
			look.bg === 'none' ? m.player_screen_outline_note_bare() : m.player_screen_outline_note()
		)}
		{@render lookSeg(
			m.settings_look_position(),
			'pos',
			SUB_POSITIONS.map((v) => ({ v, t: POSITION_WORD[v]() })),
			m.player_screen_position_note()
		)}
		<div class="srow2" data-look-row>
			<div class="lab"></div>
			<div class="val">
				<button
					type="button"
					class="lreset"
					disabled={lookOffline || !lookChanged}
					onclick={resetLook}
					><span>{m.settings_reset_look()}</span><span class="mut">{lookSummary(TODAYS_LOOK)}</span
					></button
				>
			</div>
		</div>
	</div>
	<div class="sfoot">
		{lookOffline
			? SERVER_OUT.look
			: data.incognito && !lookKept
				? m.player_screen_incognito_foot()
				: lookKeptLine(editionHere())}
	</div>
{/snippet}

{#snippet lookSeg(
	label: string,
	field: 'bg' | 'outline' | 'pos',
	opts: { v: SubLook['bg'] | SubLook['outline'] | SubLook['pos']; t: string }[],
	note: string
)}
	<div class="srow2" data-look-row>
		<div class="lab">{label}</div>
		<div class="val">
			<div class="seg" role="group" aria-label={label}>
				{#each opts as o (o.v)}
					<button
						type="button"
						class:on={look[field] === o.v}
						aria-pressed={look[field] === o.v}
						disabled={lookOffline ||
							(field === 'outline' && !outlineAllowed(look.bg, o.v as SubLook['outline']))}
						onclick={() => pressLookCell(field, o.v as never)}>{o.t}</button
					>
				{/each}
			</div>
			<div class="note">{note}</div>
		</div>
	</div>
{/snippet}

<!-- MARK IN, MARK OUT, KEEP and ✕ (Anime A1-A3). -->
{#snippet clipCells()}
	{#if clips.mark}
		<button
			type="button"
			class="cell clipcell inv"
			aria-label={m.player_screen_mark_in_at_aria({ at: clock(clips.mark.in) })}
			onclick={markInNow}>{m.player_screen_in_cell({ at: clock(clips.mark.in) })}</button
		>
		<button
			type="button"
			class="cell clipcell"
			class:inv={clips.mark.out !== null || clipRange$?.capped}
			aria-label={clipRange$
				? m.player_screen_mark_out_at_aria({ at: clock(clipRange$.to) })
				: m.player_screen_mark_out_aria()}
			onclick={markOutNow}
			>{clips.mark.out !== null || clipRange$?.capped
				? m.player_screen_out_cell({ at: clock(clipRange$?.to ?? time) })
				: m.player_screen_mark_out()}</button
		>
		{#if hasRange}
			<button type="button" class="cell clipcell acc" data-clip-keep onclick={keepRange}
				>{m.player_screen_keep_length({ length: clock(clipRange$?.length ?? 0) })}</button
			>
		{/if}
		<button
			type="button"
			class="cell clipcell"
			aria-label={m.player_screen_drop_range_aria()}
			onclick={() => {
				clips.drop();
				showChrome();
			}}>✕</button
		>
	{:else}
		<button
			type="button"
			class="cell clipcell"
			class:dim={clipRefused !== null}
			aria-disabled={clipRefused !== null}
			aria-label={clipRefused ? m.clip_mark_in_why({ why: clipRefused }) : m.clip_mark_in_label()}
			onclick={markInNow}>{clipRefused ?? m.player_screen_mark_in()}</button
		>
		<button
			type="button"
			class="cell clipcell"
			class:dim={clipRefused !== null}
			disabled
			aria-label={m.player_screen_mark_out_aria()}>{m.player_screen_mark_out()}</button
		>
	{/if}
{/snippet}

<!-- The kept boxes above the track, and the range as it stands (A1-A5). -->
{#snippet clipBoxes()}
	{#each clips.kept as k (k.id)}
		<button
			type="button"
			class="kr"
			data-focus-skip
			style:left={pct(k.from)}
			style:width="calc({pct(k.to)} - {pct(k.from)})"
			aria-label={m.player_screen_clip_box_aria({ from: clock(k.from), to: clock(k.to) })}
			onclick={(e) => {
				e.stopPropagation();
				if (!video) return;
				takePlace();
				video.currentTime = k.from;
			}}
		></button>
	{/each}
	{#each clips.jobs as j (j.id)}
		{#if j.step !== 'made'}
			<div
				class="kr dash"
				style:left={pct(j.from)}
				style:width="calc({pct(j.to)} - {pct(j.from)})"
			></div>
		{/if}
	{/each}
	{#if clipRange$ && clipRange$.length > 0}
		<div
			class="mr"
			style:left={pct(clipRange$.from)}
			style:width="calc({pct(clipRange$.to)} - {pct(clipRange$.from)})"
		></div>
		<span class="io" style:left={pct(clipRange$.from)}
			>{clipRange$.capped
				? m.player_screen_range_capped({
						length: clock(clipRange$.length),
						to: clock(clipRange$.to)
					})
				: clock(clipRange$.length)}</span
		>
	{:else if clips.mark}
		<div class="in-mark" style:left={pct(clips.mark.in)}></div>
		<span class="io" style:left="calc({pct(clips.mark.in)} + 6px)"
			>{m.player_screen_in_mark({ at: clock(clips.mark.in) })}</span
		>
	{/if}
{/snippet}

<!-- The clip's band over the picture's top edge (A5-A8). -->
{#snippet clipBandView()}
	{#if showBand}
		<div class="clipband" role="status">
			{#if clips.unreachable}
				<span>{m.player_screen_clip_not_made({ why: CLIP_WHY.unreachable })}</span>
				<button type="button" onclick={() => void clips.keep(time, clipTracks, true)}
					>{m.reader_wait_try_again()}</button
				>
				<button
					type="button"
					aria-label={m.player_screen_drop_range_aria()}
					onclick={() => clips.drop()}>✕</button
				>
			{:else if clips.refused}
				<span>{m.player_screen_clip_not_made({ why: clips.refused })}</span>
				<button
					type="button"
					aria-label={m.player_screen_drop_range_aria()}
					onclick={() => clips.drop()}>✕</button
				>
			{:else if clipBand}
				{@const j = clipBand}
				{#if j.step === 'failed'}
					<span>{m.player_screen_clip_not_made({ why: whyWords(j) })}</span>
					<button type="button" onclick={() => void clips.retry(j, clipTracks)}
						>{m.reader_wait_try_again()}</button
					>
					<button
						type="button"
						aria-label={m.player_screen_drop_range_aria()}
						onclick={() => void clips.stop(j)}>✕</button
					>
				{:else if j.step === 'made'}
					<span
						>{m.player_screen_clip_kept({
							length: clock(j.to - j.from),
							entry: j.entryLabel.toUpperCase(),
							from: clock(j.from),
							to: clock(j.to)
						})}</span
					>
					<button type="button" onclick={() => openNote(j)}>{m.reader_hl_note()}</button>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an API path built here -->
					<a href="/highlights?open={j.highlightId}">{m.player_screen_open()}</a>
				{:else if j.step === 'fetching'}
					<span
						>{m.player_screen_fetching({ length: clock(j.to - j.from), percent: j.percent })}</span
					>
					<button
						type="button"
						aria-label={m.player_screen_stop_aria()}
						onclick={() => void clips.stop(j)}>✕</button
					>
				{:else if j.step === 'cutting' && j.streamed}
					<span>{m.player_screen_cutting_streamed({ percent: j.percent })}</span>
					<button
						type="button"
						aria-label={m.player_screen_stop_aria()}
						onclick={() => void clips.stop(j)}>✕</button
					>
				{:else if j.step === 'cutting'}
					<span
						>{m.player_screen_cutting({
							from: clock(j.from),
							to: clock(j.to),
							percent: j.percent
						})}</span
					>
				{:else}
					<span>{m.player_screen_waiting_cut({ from: clock(j.from), to: clock(j.to) })}</span>
					<button
						type="button"
						aria-label={m.player_screen_stop_aria()}
						onclick={() => void clips.stop(j)}>✕</button
					>
				{/if}
			{/if}
		</div>
	{/if}
{/snippet}

<!-- The scrubber's tip: the time under the pointer, and above it
     the frame there when there is one, kept inside the track. -->
{#snippet tip(at: number)}
	{@const tile = sprite ? spriteTile(sprite, at) : null}
	{@const still = streamPic && nearFrame(streamPic.at, at, duration) ? streamPic.src : null}
	{@const pic = !!tile || !!still}
	<div
		class="tip"
		class:pic
		style:left="clamp({pic ? 'var(--tip-half)' : '0px'}, {pct(at)}, calc(100% - {pic
			? 'var(--tip-half)'
			: '0px'}))"
	>
		{#if sprite && tile}
			<div
				class="frame"
				style:width="{sprite.w}px"
				style:height="{sprite.h}px"
				style:background-image="url({sprite.src})"
				style:background-position="{-tile.x}px {-tile.y}px"
			></div>
		{:else if still}
			<div class="frame" style:background-image="url({still})"></div>
		{/if}<span class="at">{clock(at)}</span>
	</div>
{/snippet}

{#snippet workCard()}
	{#if workNext && work}
		<!-- The Work's next part, where the end card is (Work-EndStates 3):
				     nothing plays another series by itself. -->
		<section class="upn" aria-label={m.reader_end_next_aria()}>
			<div class="k">
				<span>{m.player_screen_next_in_work({ verb: kindVerb(workNext.kind) })}</span>
				<span>{partWords(work.part + 1, work.of, work.partial)}</span>
			</div>
			<div class="bd">
				<span class="cv"
					><Cover src={coverSrc(workNext.seriesId, workNext.cover)} hue={workNext.hue} /></span
				>
				<div class="t">
					<div class="a">{workNext.title}</div>
					<div class="b">{workMeta}</div>
					<div class="b">{m.player_screen_work_name({ name: work.name.toUpperCase() })}</div>
				</div>
			</div>
			<div class="acts">
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref()/resolve() built both -->
				<a class="acc" href={workStart} data-player-work data-focus-mark="in" data-focus-start
					>{m.reader_end_play({
						verb: kindVerb(workNext.kind),
						unit: unitWord(unitLabel(workNext.kind)),
						n: workNext.entry?.number ?? 1
					})}<span>→</span></a
				>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
				<a href={workHref} data-focus-mark="in">{m.player_screen_work()}</a>
				<button type="button" aria-label={m.chrome_close()} onclick={() => (workClosed = true)}
					>✕</button
				>
			</div>
		</section>
	{/if}
{/snippet}

<div
	class="player"
	class:hidden-series={data.series.hidden}
	class:chrome
	class:filled
	class:cursor-idle={cursorIdle}
	bind:this={root}
	role="presentation"
	data-focus-off={!tv.current || (phase === 'playing' && !chrome && !overlay && !noticeHeld)
		? ''
		: undefined}
	onfocusin={onFocusIn}
	onpointermove={pointerMoved}
>
	<div class="stage" class:pip={inDocPip} bind:this={stage} bind:clientHeight={stageH}>
		<!-- Subtitles are drawn by tsundoku from the WebVTT (Anime Calls, "Subtitles"), in the
		     page and in a Document Picture-in-Picture window alike. The <track> is the same
		     WebVTT for the browser's own picture-in-picture only, which moves the <video>
		     alone: always showing, its cues drawn invisibly on the page except while the
		     browser says that is open (pip.ts). -->
		<video
			bind:this={video}
			bind:paused
			playsinline
			class:cueless={!inNativePip}
			{@attach nativePipEvents}
			ontimeupdate={onTime}
			ondurationchange={onDuration}
			onwaiting={() => onStall('waiting')}
			onseeking={() => onStall('seeking')}
			onseeked={() => onStall('seeked')}
			onpause={() => {
				watch.stop();
				onStall('paused');
			}}
			onplaying={() => {
				if (serverNotice) serverNotice.landed = true;
				onStall('playing');
			}}
			onprogress={() =>
				(buffered = video ? bufferedTo(rangesOf(video.buffered), video.currentTime) : 0)}
			onended={onEnded}
			onerror={() => phase === 'playing' && !hls && void fail()}
		>
			{#if pipTrack}
				{#key pipTrack.src}
					<track
						bind:this={trackEl}
						kind="subtitles"
						src={pipTrack.src}
						srclang={srclang(pipTrack.lang)}
						label={langName(pipTrack.lang)}
					/>
				{/key}
			{/if}
		</video>
		<!-- A surface that draws nothing: hovering or clicking the picture never tints it. -->
		<button
			type="button"
			class="tapzone"
			data-focus-skip
			data-press="off"
			aria-label={mouse
				? paused
					? m.player_screen_play_aria()
					: m.player_screen_pause_aria()
				: chrome
					? m.player_screen_hide_controls_aria()
					: m.player_screen_show_controls_aria()}
			onpointerdown={(e) => (pressed = { x: e.clientX, y: e.clientY })}
			onpointerup={pictureTap}
		></button>
		{#if dim > 0}<div class="dim" style:opacity={dim} aria-hidden="true"></div>{/if}

		{#if shownLine}
			<!-- The look (doc/ANIME.md, "Subtitles"): the size a share of this device's
			     base (`--sub-base`), the rest the line's own values; the edge from
			     `lineClear`. -->
			<div
				class="subs"
				class:top={lineEdge?.edge === 'top'}
				class:sheeted={sheet}
				style:--line-at={lineEdge ? `${lineEdge.px}px` : undefined}
				aria-live="off"
			>
				<div
					class="line"
					class:held={!line}
					data-look={lookSummary(look)}
					style:--sub-scale={look.size / 100}
					style:--sub-color={SUB_COLORS[look.color]}
					style:--sub-bg={lookBackground(look.bg)}
					style:--sub-shadow={lookShadow(look.outline)}
					bind:this={lineEl}
				>
					{shownLine}
				</div>
			</div>
		{/if}
	</div>

	{#if inDocPip}
		<!-- The picture is in its own window: the page says so where it was. -->
		<div class="pipnote" role="status">
			<div>{m.player_screen_in_pip()}</div>
			<div class="mut">{m.player_screen_pip_back()}</div>
		</div>
	{:else if inNativePip}
		<!-- The browser's own: only the <video> went, and the look promises nothing there. -->
		<div class="pipnote" role="status">
			<div>{m.player_screen_in_pip()}</div>
			<div class="mut">{m.player_screen_pip_native()}</div>
		</div>
	{/if}

	<!-- + ADD for a browsing record: the playing bars' cell, and NO SERVER's way out. -->
	{#snippet addCell(cls: string)}
		{#if data.record?.preview}
			<!-- A browsing record has no rating or FAV to trade; + ADD takes the cell
			     (Online Calls, "The reader, for a record"), and adds without leaving. -->
			<form
				method="POST"
				action="{resolve('/downloads/source/[id]', { id: data.record.preview })}?/add"
				use:enhance={() => {
					adding = true;
					return async ({ result }) => {
						adding = false;
						if (result.type === 'redirect') added = true;
					};
				}}
			>
				<button type="submit" class={cls} disabled={adding || added}
					>{added
						? m.reader_end_in_library()
						: adding
							? m.player_screen_adding()
							: m.player_screen_add()}</button
				>
			</form>
		{/if}
	{/snippet}

	{#if phase === 'playing'}
		{@render clipBandView()}
		{#if resumedAt !== null}
			<div class="resume" role="status">
				<div>{m.player_screen_resumed_at({ at: clock(resumedAt) })}</div>
				<button type="button" onclick={fromStart}>{m.player_screen_from_start()}</button>
			</div>
		{/if}
		{#if skipShown}
			<button type="button" class="skip" data-player-skip data-focus-start onclick={skipNow}
				>{skip}</button
			>
		{/if}
		{#if seekFlash}
			<div class="flash" class:back={seekFlash.by < 0} role="status">
				<div class="by">
					{m.reader_wait_seconds({
						n: `${seekFlash.by > 0 ? '+' : '−'}${Math.abs(seekFlash.by)}`
					})}
				</div>
				<div class="to">{clock(seekFlash.to)}</div>
			</div>
		{/if}
		{#if stalled !== null && waitSeconds >= 2 && !noticeHeld}
			{@const step = stallNext()}
			{@const to = step && 'server' in step ? step.server : null}
			{@const down = step && 'quality' in step ? server?.qualities[step.quality] : undefined}
			<!-- NEVER LOWER names no lower step, but the next server is still a
			     press away (the existing choice by hand). -->
			{@const keepAt = keepQuality ? keepTo() : null}
			{@const manual =
				to ?? (keepQuality ? nextServer(order, serverN, new Set([...failed, serverN])) : null)}
			<!-- A lower quality the timer does not take (it starts an encode) is
			     still a press away, by name. -->
			{@const pressed =
				manual === null && !down && server
					? stallStep(
							[],
							serverN,
							failed,
							server.qualities.map((q) => q.height),
							qualityIndex
						)
					: null}
			{@const byPress = pressed && 'quality' in pressed ? pressed.quality : null}
			<div class="panel buffer" role="status">
				<div class="body">
					<div class="head">
						<div>{m.player_screen_buffering()}</div>
						<div>{m.reader_wait_seconds({ n: waitSeconds })}</div>
					</div>
					<div class="ink"></div>
					<div class="m">
						{m.player_screen_buffer_line({
							n: serverN,
							of: num(order.length),
							ahead: Math.max(0, Math.round(buffered - time)),
							at: clock(time)
						})}{waitWrites
							? ''
							: to !== null
								? ` · ${m.player_screen_buffer_moves({ to, s: STALL_S })}`
								: down
									? ` · ${m.player_screen_buffer_drops({ quality: qualityName(down), s: STALL_S })}`
									: ''}
					</div>
				</div>
				{#if manual !== null}
					<button
						type="button"
						onclick={() => chooseServer(manual, keepAt?.n === manual ? keepAt.i : undefined)}
						>{m.player_screen_server_now({ n: manual })}</button
					>
				{:else if down && step && 'quality' in step}
					{@const i = step.quality}
					<button type="button" onclick={() => stepDown(i)}
						>{m.player_screen_quality_now({ quality: qualityName(down) })}</button
					>
				{:else if byPress !== null && server?.qualities[byPress]}
					{@const i = byPress}
					<button type="button" onclick={() => stepDown(i)}
						>{m.player_screen_quality_now({
							quality: qualityName(server.qualities[i])
						})}</button
					>
				{/if}
			</div>
		{/if}
		{#if qualityNotice}
			<div class="panel servers" role="status">
				<div class="head">
					<div>{m.player_screen_couldnt_keep_up({ quality: qualityNotice.from })}</div>
					<div class="mut">{m.player_screen_at({ at: clock(qualityNotice.at) })}</div>
				</div>
				<div class="foot">
					<div class="m">
						{m.player_screen_quality_picks_up({
							at: clock(qualityNotice.at),
							quality: qualityNotice.to
						})}
					</div>
				</div>
			</div>
		{:else if serverNotice}
			<div class="panel servers" class:over={!sheet} role="status" {@attach holdNotice}>
				<div class="head">
					<div>{m.player_screen_server_stopped({ n: serverNotice.from })}</div>
					<div class="mut">{m.player_screen_at({ at: clock(serverNotice.at) })}</div>
				</div>
				{#each streams?.servers ?? [] as s (s.n)}
					<div class="srow" class:on={s.n === serverN} class:off={failed.has(s.n)}>
						<div class="mk">
							{failed.has(s.n) ? '✕' : s.n === serverN ? (serverNotice.landed ? '●' : '…') : ''}
						</div>
						<div class="t">
							{m.player_screen_server_row({ n: s.n, qualities: qualitiesLine(s.qualities) })}
						</div>
						<div class="r">
							{#if failed.has(s.n)}
								<!-- Why on a line of its own: side by side a phone has no room for both. -->
								<span>{m.player_screen_stopped_at({ at: clock(failedAt[s.n] ?? 0) })}</span>
								{#if hostSaid[s.n]}<span class="why">{hostShort(hostSaid[s.n])}</span>{/if}
							{:else if s.n === serverN}
								{serverNotice.landed ? m.player_screen_playing() : m.player_screen_asking()}
							{/if}
						</div>
					</div>
				{/each}
				<div class="foot">
					<div class="m">{m.player_screen_server_picks_up({ at: clock(serverNotice.at) })}</div>
					<button type="button" data-player-choose data-focus-mark="in" onclick={chooseHere}
						>{m.player_screen_choose()}</button
					>
				</div>
			</div>
		{/if}

		{#if !offline.online}
			<div class="offband">
				<div>{m.reader_image_offline()}</div>
				<!-- In a tab, an episode the tab kept plays whole, from its own copy, and
				     a stream plays on from what has loaded. Kept is the downloaded server
				     (0), not any file: a hoster's MP4 is a file too, and is a stream.
				     THIS PHONE keeps no episode, so it has no downloaded server, and what
				     has loaded is all that plays there. The kept words promise the whole
				     episode, and a kept file `cannotPlay` names does not play whole here,
				     so it keeps the stream's words. -->
				<div class="mut">
					{__WEB_EDITION__
						? server?.n === 0 && !cannot
							? m.words_kept_plays()
							: m.words_loaded_plays()
						: m.player_screen_cached_plays()}
				</div>
			</div>
		{:else if cannot}
			<!-- What this browser cannot play of a kept file no copy can mend (a tab),
			     in the band the offline line uses (doc/ANIME.md, "In a tab and on THIS
			     PHONE"): over the picture it is about, for as long as it plays. -->
			<div class="offband" data-cannot={cannot}>
				<div>{cannotLine(cannot)}</div>
			</div>
		{/if}

		<!-- The middle cluster: −1m, −10, pause, +10, +1m, under the thumb. It steps
		     aside while a waiting box holds the middle: the two would overlap. -->
		<div
			class="cluster"
			class:aside={(stalled !== null && waitSeconds >= 2) || !!serverNotice || !!qualityNotice}
		>
			<button
				type="button"
				aria-label={m.player_screen_back_minute_aria()}
				onclick={() => (seek(-60), showChrome())}>−1m</button
			>
			<button
				type="button"
				aria-label={m.player_screen_back_10_aria()}
				onclick={() => (seek(-10), showChrome())}>−10</button
			>
			<button
				type="button"
				class="pp"
				aria-label={paused ? m.player_screen_play_aria() : m.player_screen_pause_aria()}
				onclick={toggle}
			>
				{#if paused}▶{:else}<i></i><i></i>{/if}
			</button>
			<button
				type="button"
				aria-label={m.player_screen_on_10_aria()}
				onclick={() => (seek(10), showChrome())}>+10</button
			>
			<button
				type="button"
				aria-label={m.player_screen_on_minute_aria()}
				onclick={() => (seek(60), showChrome())}>+1m</button
			>
		</div>

		<header class="top" data-focus-skip={!tv.current || chrome ? undefined : ''}>
			<a class="back" href={seriesHref} aria-label={m.player_screen_back_series_aria()} use:backLink
				>←</a
			>
			<div class="names">
				<div class="t">
					{data.series.title}{#if ep.title}<span>{` · ${ep.title}`}</span>{/if}
				</div>
				<div class="m">
					<span class="long"
						>{m.player_screen_top_meta({
							place,
							at: clock(time),
							length: clock(duration)
						})}{data.record && !added ? ` · ${m.player_screen_not_in_library()}` : ''}</span
					>
					<span class="short">{place}</span>
				</div>
			</div>
			{@render addCell('cell add')}
			{#if fullOffered}
				<!-- Shown on a touch screen too while FULL is on: it is the way back
				     to portrait's controls there. -->
				<button type="button" class="cell desk full" onclick={full}
					>{filled ? m.player_screen_exit_full_f() : m.player_screen_full_screen_f()}</button
				>
			{/if}
		</header>

		<footer class="bottom" data-focus-skip={!tv.current || chrome ? undefined : ''}>
			<div class="scrubrow">
				<div class="e">{clock(time)}</div>
				<!-- The pad's OK is turned into a click on the focused thing by the focus
				     layer's own Enter handler, which is why there is no key handler here
				     (and why one would press twice). -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="track"
					bind:this={scrub}
					role="slider"
					tabindex="0"
					data-focus-adjust
					data-focus-up={focusUp}
					aria-label={m.player_screen_position_aria()}
					aria-valuemin={0}
					aria-valuemax={Math.round(duration)}
					aria-valuenow={Math.round(time)}
					aria-valuetext={clock(time)}
					onpointerdown={scrubDown}
					onpointermove={scrubMove}
					onpointerleave={leaveScrub}
					onclick={(e) => {
						// OK on the pad clicks the focused thing (the layer's OK press), and
						// the bar is an arrow stop. A pointer's click on the bar is
						// a seek, so only a detail-less click -- one an element made -- is the
						// pad's, and it toggles the picture, the nearest verb the bar's own
						// row acts out.
						if (e.detail === 0) toggle();
					}}
				>
					<div class="buf" style:width={pct(buffered)}></div>
					<div class="seen" style:width={pct(time)}></div>
					{@render clipBoxes()}
					{#each marks as m, i (i)}<div class="tick" style:left="{m * 100}%"></div>{/each}
					<div class="thumb" style:left={pct(time)}></div>
					{#if hoverAt !== null}
						<div class="hover" style:left={pct(hoverAt)}></div>
						{@render tip(hoverAt)}
					{:else if tvTipAt !== null}
						{@render tip(tvTipAt)}
					{/if}
				</div>
				<div class="l">{leftLabel(time, duration)}</div>
			</div>
			<div class="cells">
				<button
					type="button"
					class="cell desk pause"
					aria-label={paused ? m.player_screen_play_aria() : m.player_screen_pause_aria()}
					data-focus-start
					onclick={toggle}
					>{#if paused}▶{:else}<i></i><i></i>{/if}</button
				>
				<!-- A TV's bar, its cells on one row. They are
				     hidden elsewhere: there, the cluster in the middle is the thumb's.
				     −1m / +1m sit outside the 10 s pair, where a remote's ⏪ / ⏩
				     are the same jump. -->
				<button
					type="button"
					class="cell tv"
					aria-label={m.player_screen_back_minute_aria()}
					onclick={() => (seek(-60), showChrome())}>−1m</button
				>
				<button
					type="button"
					class="cell tv"
					aria-label={m.player_screen_back_10_aria()}
					onclick={() => (seek(-10), showChrome())}>−10</button
				>
				<button
					type="button"
					class="cell tv"
					aria-label={m.player_screen_on_10_aria()}
					onclick={() => (seek(10), showChrome())}>+10</button
				>
				<button
					type="button"
					class="cell tv"
					aria-label={m.player_screen_on_minute_aria()}
					onclick={() => (seek(60), showChrome())}>+1m</button
				>
				<button type="button" class="cell" disabled={!prev} onclick={playPrev}
					>{prev ? `← ${epShort(prev)}` : '←'}</button
				>
				<!-- VOL: the label mutes; hovering or clicking it opens
				     the slider above it, and the wheel over either steps 5 %. -->
				<div
					class="vol desk"
					class:rangegone={hasRange}
					class:open={volOpen}
					role="group"
					aria-label={m.player_screen_volume_aria()}
					onpointerleave={() => (volOpen = false)}
					{@attach volWheel}
				>
					<button
						type="button"
						class="cell"
						aria-label={muted ? m.player_screen_unmute_aria() : m.player_screen_mute_aria()}
						onclick={() => {
							setMuted(!muted);
							volOpen = true;
						}}
						>{muted
							? m.player_screen_muted()
							: m.player_screen_vol({ n: Math.round(volume * 100) })}</button
					>
					<div class="volpop">
						<div
							class="vtrack"
							role="slider"
							tabindex="-1"
							aria-label={m.player_screen_volume_aria()}
							aria-orientation="vertical"
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={Math.round(volume * 100)}
							aria-valuetext={muted ? m.player_screen_muted_aria() : `${Math.round(volume * 100)}%`}
							onpointerdown={volDown}
							onpointermove={volMove}
						>
							<div class="vfill" style:height="{(muted ? 0 : volume) * 100}%"></div>
							<div class="vthumb" style:bottom="{(muted ? 0 : volume) * 100}%"></div>
						</div>
					</div>
				</div>
				{#if marksHere}{@render clipCells()}{/if}
				<button type="button" class="cell grow" onclick={() => (sheet = true)}>{playing}</button>
				{#if pipable}
					<button
						type="button"
						class="cell desk"
						aria-label={inDocPip ? m.player_screen_pip_back_aria() : m.player_screen_pip_aria()}
						aria-pressed={inDocPip}
						onclick={() => void pip()}>{inDocPip ? m.player_screen_pip_on() : 'PIP'}</button
					>
				{/if}
				{#if !hasRange}
					<button type="button" class="cell desk" onclick={() => (keysOpen = true)}
						>{m.player_screen_keys_cell()}</button
					>
				{/if}
				<button type="button" class="cell" disabled={!next || !playable(next)} onclick={playNext}
					>{next
						? playable(next)
							? `${epShort(next)} →`
							: m.player_screen_ep_not_cached({ ep: epShort(next) })
						: '→'}</button
				>
			</div>
		</footer>

		{#if endcardShown}
			<div class="endcard" role="status">
				<div class="row">
					<div
						class="pic"
						style:background-image={next.thumb ? `url(${next.thumb})` : undefined}
					></div>
					<div class="txt">
						<div class="k">
							{m.player_screen_next_place({ place: placeLabel(next, ofSeason, false) })}
						</div>
						<div class="t">{next.title || m.series_eps_untitled({ n: next.number })}</div>
						<div class="m">
							{[metaOf(next), next.available ? m.player_screen_downloaded() : '']
								.filter(Boolean)
								.join(' · ')}
						</div>
					</div>
				</div>
				<div class="when">
					{m.player_screen_plays_when({ left: clock(Math.max(0, duration - time)) })}
				</div>
				<div class="two">
					<button type="button" onclick={stayHere}>{m.player_screen_stay()}</button>
					<button type="button" class="acc" data-player-play data-focus-start onclick={playNext}
						>{m.player_screen_play_now()}</button
					>
				</div>
			</div>
		{/if}

		{#if workCardShown}
			{@render workCard()}
		{/if}

		<!-- Portrait (Anime Calls, "Devices"): the controls always shown beneath, what's next below. -->
		<section class="portrait" aria-label={m.player_screen_controls_aria()}>
			<div class="pbar">
				<a
					class="back"
					href={seriesHref}
					aria-label={m.player_screen_back_series_aria()}
					use:backLink>←</a
				>
				<div class="m">{place}</div>
				{@render addCell('padd')}
				{#if fullOffered}
					<button type="button" onclick={full}>{m.player_screen_full()}</button>
				{/if}
			</div>
			<!-- The scrubber under the picture: the bar's own handlers and
			     slider role, measured on this track. It sits outside the scrolling
			     body, so a drag's tip can rise over the picture rather than be
			     clipped, and what is next scrolls under it. -->
			<!-- A10: on a phone held upright the marking row is a row of its own, three
			     cells wide; ✕ is the IN cell pressed again. -->
			<div class="pmarks">
				{#if clips.mark}
					<button
						type="button"
						class="inv"
						aria-label={m.player_screen_drop_range_aria()}
						onclick={() => clips.drop()}
						>{m.player_screen_in_cell({ at: clock(clips.mark.in) })}</button
					>
					<button type="button" class:inv={clips.mark.out !== null} onclick={markOutNow}
						>{clips.mark.out !== null
							? m.player_screen_out_cell({ at: clock(clips.mark.out) })
							: m.player_screen_mark_out()}</button
					>
					<button type="button" class="acc" disabled={!hasRange} onclick={keepRange}
						>{m.player_screen_keep_length({ length: clock(clipRange$?.length ?? 0) })}</button
					>
				{:else}
					<button
						type="button"
						class:dim={clipRefused !== null}
						aria-disabled={clipRefused !== null}
						aria-label={clipRefused
							? m.clip_mark_in_why({ why: clipRefused })
							: m.clip_mark_in_label()}
						onclick={markInNow}>{clipRefused ?? m.player_screen_mark_in()}</button
					>
					<button type="button" disabled>{m.player_screen_mark_out()}</button>
					<button type="button" disabled>{m.player_screen_keep()}</button>
				{/if}
			</div>
			<div class="pscrub">
				<div>{clock(time)}</div>
				<div
					class="track"
					role="slider"
					tabindex="0"
					aria-label={m.player_screen_position_aria()}
					aria-valuemin={0}
					aria-valuemax={Math.round(duration)}
					aria-valuenow={Math.round(time)}
					aria-valuetext={clock(time)}
					onpointerdown={scrubDown}
					onpointermove={scrubMove}
					onpointerleave={leaveScrub}
				>
					<div class="buf" style:width={pct(buffered)}></div>
					<div class="seen" style:width={pct(time)}></div>
					{@render clipBoxes()}
					<div class="thumb" style:left={pct(time)}></div>
					{#if hoverAt !== null}
						{@render tip(hoverAt)}
					{/if}
				</div>
				<div class="mut">{leftLabel(time, duration)}</div>
			</div>
			<div class="pbody">
				<div class="pcells">
					<button
						type="button"
						aria-label={m.player_screen_back_minute_aria()}
						onclick={() => seek(-60)}>−1m</button
					>
					<button
						type="button"
						aria-label={m.player_screen_back_10_aria()}
						onclick={() => seek(-10)}>−10</button
					>
					<button
						type="button"
						aria-label={paused ? m.player_screen_play_aria() : m.player_screen_pause_aria()}
						onclick={toggle}
						>{#if paused}▶{:else}<i></i><i></i>{/if}</button
					>
					<button type="button" aria-label={m.player_screen_on_10_aria()} onclick={() => seek(10)}
						>+10</button
					>
					<button
						type="button"
						aria-label={m.player_screen_on_minute_aria()}
						onclick={() => seek(60)}>+1m</button
					>
					<!-- Six 60 px cells at 360 px: 'EN · 720P'
					     wraps there, so the phone's cell shows the code alone; the
					     sheet's own rows carry the language and the quality. A
					     second track of a variant language (ZH-HANT-2) is still
					     wider than the cell, and its hyphens would break it onto two
					     lines: it is cut with an ellipsis. No title: the code is cut
					     only at a phone's width, where nothing hovers. The cell's
					     accessible name carries the track's name. -->
					<button type="button" class="small" aria-label={streamName} onclick={() => (sheet = true)}
						>{subLang || (quality ? qualityName(quality) : '')}</button
					>
				</div>
				<div class="pnames">
					<div class="k">{m.player_screen_anime_place({ place })}</div>
					<div class="t">{data.series.title}</div>
					{#if ep.title}<div class="s">{ep.title}</div>{/if}
				</div>
				<div class="plabel">
					<div>{m.player_screen_up_next()}</div>
					<div>{m.player_screen_left({ n: num(leftInSeason) })}</div>
				</div>
				{#each upNext as u (u.id)}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
					<a class="up" href={readHref(u.id)}>
						<div class="n">{u.number}</div>
						<div class="pic" style:background-image={u.thumb ? `url(${u.thumb})` : undefined}></div>
						<div class="txt">
							<div class="t">{u.title || m.series_eps_untitled({ n: u.number })}</div>
							<div class="m">
								{[metaOf(u), u.available ? m.player_screen_downloaded() : '']
									.filter(Boolean)
									.join(' · ')}
							</div>
						</div>
					</a>
				{/each}
			</div>
		</section>
	{/if}

	{#if phase !== 'playing'}
		<!-- Waits and ends are the reader's end-of-chapter page (Player Waiting, "Interstitials").
		     Drawn before the sheets: CHOOSE opens the settings sheet from it, and a
		     sheet painted under the panel could be neither seen nor pressed. -->
		<div class="inter" role="status">
			<div class="imid">
				<div class="kick">
					<div>{phase === 'ended' ? m.reader_end_kicker({ what: epShort(ep) }) : place}</div>
					<div>
						{phase === 'ended'
							? `${m.player_screen_n_of({ n: ep.number, of: num(ofSeason) })}${
									ep.season !== null ? ` · ${m.player_screen_season({ n: ep.season })}` : ''
								}`
							: phase === 'challenge'
								? m.reader_wait_first_call({ name: (data.source?.name ?? '').toUpperCase() })
								: (data.source?.name ?? '').toUpperCase()}
					</div>
				</div>
				<div class="rule" class:ink={phase === 'resolving' || phase === 'challenge'}></div>
				<div class="what">
					<div class="label">
						{phase === 'offline'
							? m.player_screen_not_on_device()
							: phase === 'resolving' || phase === 'challenge'
								? waitLabel
								: phase === 'noServer'
									? keepQuality
										? m.player_screen_nothing_keeps()
										: zipSaid
											? m.player_screen_only_zip()
											: m.player_screen_no_server()
									: phase === 'engine'
										? m.reader_wait_sources_not_answering()
										: next
											? m.reader_end_next()
											: m.reader_end_kicker({ what: m.reader_end_last_available() })}
					</div>
					<div
						class="big"
						class:faint={phase === 'noServer' ||
							phase === 'engine' ||
							phase === 'offline' ||
							(phase === 'ended' && !!next && !playable(next))}
					>
						{phase === 'ended' && next
							? next.title || m.series_eps_untitled({ n: next.number })
							: ep.title || m.series_eps_untitled({ n: ep.number })}
					</div>
					<div
						class="tag"
						class:ink={phase === 'offline' || (phase === 'ended' && !!next && !playable(next))}
					>
						{phase === 'offline' || (phase === 'ended' && next && !playable(next))
							? m.reader_end_not_cached_mark()
							: phase === 'resolving'
								? m.series_move_wait_seconds({ n: waited })
								: phase === 'challenge'
									? m.reader_wait_first_call_takes()
									: phase === 'noServer'
										? zipSaid && !keepQuality
											? m.player_screen_no_server_to_try()
											: order.length
												? m.player_screen_tried({ count: order.length, n: num(order.length) })
												: m.player_screen_none_tried()
										: phase === 'engine'
											? enginePartLine(editionHere())
											: next
												? [
														epShort(next),
														metaOf(next),
														next.available ? m.player_screen_downloaded() : ''
													]
														.filter(Boolean)
														.join(' · ')
												: ''}
					</div>
				</div>
				{#if phase === 'challenge'}
					<div class="scale" aria-hidden="true">
						<div class="base"></div>
						<div
							class="range"
							style:left="{scale.from * 100}%"
							style:width="{(scale.to - scale.from) * 100}%"
						></div>
						<div class="done" style:width="{scale.at * 100}%"></div>
						<div class="mark" style:left="{scale.at * 100}%"></div>
						<div class="now" style:left="{scale.at * 100}%">
							{m.reader_wait_seconds({ n: waited })}
						</div>
						<div class="n0">0</div>
						<div class="n20" style:left="{scale.from * 100}%">20</div>
						<div class="n45" style:left="{scale.to * 100}%">45</div>
						<div class="n60">{m.reader_wait_seconds({ n: 60 })}</div>
					</div>
					<div class="prose">
						{m.player_screen_checks({
							name: data.source?.name ?? '',
							holds: checkHolds(editionHere())
						})}
					</div>
				{/if}
				{#if phase === 'offline' || (phase === 'ended' && next && !playable(next))}
					<div class="prose">
						{phase === 'offline'
							? thisPlaysOnce(editionHere())
							: playsOnce(editionHere(), m.series_eps_untitled({ n: next?.number ?? '' }))}
					</div>
				{/if}
				{#if phase === 'ended' && !next && workNext && !workClosed}
					<!-- The last episode of a Work ends on its next part, not only LIBRARY (W6). -->
					<div class="work-end">{@render workCard()}</div>
				{/if}
				{#if phase === 'noServer'}
					<div class="prose">
						{#if keepQuality}
							<!-- The reasons, where hosts said, in the same words as the other
							     branch: doc/ANIME.md promises the panel counts them. -->
							{m.player_screen_keep_prose({ kept: keptName })}{whyNone
								? ` ${m.player_screen_keep_prose_why({ why: whyNone })}`
								: ''}
							{m.player_screen_keep_prose_how()}
						{:else if zipSaid}
							{m.player_screen_zip_prose({ zip: zipSaid })}
						{:else}
							{order.length
								? m.player_screen_listed({ count: order.length, n: num(order.length) })
								: m.player_screen_listed_none()}{whyNone ? `: ${whyNone}` : ''}.
							{m.player_screen_listed_after()}
						{/if}
					</div>
					{#if failureLine}
						<!-- Not just this episode (doc/MOVE.md; Migrate Calls, PLAYER). -->
						<div class="also">
							<div class="a">{m.player_screen_not_just()}</div>
							<div class="b">{m.player_screen_another_may({ line: failureLine })}</div>
						</div>
					{/if}
				{:else if phase === 'engine'}
					<div class="prose">
						{m.player_screen_engine_prose()}
					</div>
				{/if}
			</div>
			<div class="icells">
				<a class="icell br" href={seriesHref} use:backLink={{ back: m.name_back() }}
					>← <span data-back-word>{m.links_back_series()}</span></a
				>
				<div class="icell flex"></div>
				{#if phase === 'noServer'}
					<!-- The way out when a source sends no video (doc/MOVE.md), only where
					     MOVE opens. A browsing record's MOVE never does, so its way out is
					     + ADD, after which MOVE exists. -->
					{#if data.canMove}
						<a class="icell bl" href={moveHref}>{m.series_panel_another_source()}</a>
					{:else}
						{@render addCell('icell bl')}
					{/if}
					{#if streams && keepQuality}
						<button type="button" class="icell" onclick={() => (sheet = true)}
							>{m.player_screen_choose()}</button
						>
					{/if}
					<button
						type="button"
						class="icell acc"
						onclick={() => (
							(freshTried = false),
							start(true, undefined, keepQuality ? keeping : null)
						)}>{m.reader_wait_try_again()}</button
					>
				{:else if phase === 'engine'}
					<!-- A wait NEVER LOWER was holding when the sources stopped answering
					     is still the wait: the list that comes back is held to it too. -->
					<button
						type="button"
						class="icell acc"
						onclick={() => (
							(freshTried = false),
							start(true, undefined, keepQuality ? keptAt : null)
						)}>{m.reader_wait_try_again()}</button
					>
				{:else if phase === 'ended' && next && playable(next)}
					<!-- Reached after STAY (or while the next one opens): STAY is the card's, before the end. -->
					<button type="button" class="icell acc" onclick={playNext}
						>{m.player_screen_play_now()}</button
					>
				{:else if phase === 'ended' || phase === 'offline'}
					<a class="icell bl" href={libraryHref}>{m.name_library()}</a>
				{/if}
			</div>
		</div>
	{/if}

	{#if noteOf}
		{#key noteOf.id}
			<ClipNoteSheet
				bind:this={noteSheet}
				id={noteOf.id}
				head={noteOf.head}
				note={notesKept[noteOf.id] ?? ''}
				onclose={noteClosed}
			/>
		{/key}
	{/if}

	{#if sheet && streams}
		<button
			type="button"
			class="scrim appear"
			class:looking={lookOpen}
			out:leave
			aria-label={m.player_screen_close_settings_aria()}
			onclick={() => (sheet = false)}
		></button>
		<div
			class="sheet rise rise-right"
			class:looking={lookOpen}
			out:leave={'right'}
			role="dialog"
			aria-label={m.player_part_cell_settings()}
			use:focusScope
		>
			<div class="shead">
				{#if lookOpen}
					<button
						type="button"
						class="lback"
						aria-label={m.player_screen_back_subtitles_aria()}
						onclick={closeLook}>←</button
					>
					<div>{m.settings_row_subtitles()} › {m.settings_row_look()}</div>
				{:else}
					<div>{m.player_screen_playback({ ep: epShort(ep) })}</div>
				{/if}
				<button type="button" aria-label={m.chrome_close()} onclick={() => (sheet = false)}
					>✕</button
				>
			</div>
			{#if lookOpen}{@render lookPage()}{:else}
				<div class="srows">
					<div class="srow2">
						<div class="lab">{m.settings_row_quality()}</div>
						<div class="val">
							<div class="seg">
								{#each server?.qualities ?? [] as q, i (q.src)}
									<button
										type="button"
										class:on={i === qualityIndex}
										data-focus-start={i === qualityStart ? '' : undefined}
										onclick={() => setQuality(i)}>{qualityName(q)}</button
									>
								{/each}
							</div>
							<div class="note">
								{m.player_screen_quality_note({ n: String(server?.qualities.length) })}
							</div>
						</div>
					</div>
					<div class="srow2">
						<div class="lab">{m.settings_row_never_lower()}</div>
						<div class="val">
							<div class="seg">
								<button type="button" class:on={!keepQuality} onclick={() => setKeepQuality(false)}
									>{m.settings_off()}</button
								>
								<button type="button" class:on={keepQuality} onclick={() => setKeepQuality(true)}
									>{m.settings_on()}</button
								>
							</div>
							<div class="note">
								{m.player_screen_never_lower_note()}
							</div>
						</div>
					</div>
					<div class="srow2">
						<div class="lab">{m.player_screen_server()}</div>
						<div class="val">
							{#each streams.servers as s (s.n)}
								<button
									type="button"
									class="li"
									class:on={s.n === serverN && !!quality}
									class:off={failed.has(s.n)}
									onclick={() => chooseServer(s.n)}
								>
									<span>{(s.name || m.player_screen_server_n({ n: s.n })).toUpperCase()}</span>
									<span class="r"
										>{s.n === serverN && quality
											? m.player_screen_playing_line({ qualities: qualitiesLine(s.qualities) })
											: failed.has(s.n)
												? `${m.player_screen_stopped({ at: clock(failedAt[s.n] ?? 0) })}${
														// No break inside it: a narrow sheet breaks before the reason.
														hostSaid[s.n]
															? ` · ${hostShort(hostSaid[s.n]).replaceAll(' ', '\u00a0')}`
															: ''
													}`
												: qualitiesLine(s.qualities)}</span
									>
								</button>
							{/each}
							<div class="note">
								{keepQuality
									? m.player_screen_stalls_keeps({ s: STALL_S })
									: m.player_screen_stalls({ s: STALL_S })}
							</div>
						</div>
					</div>
					{#if quality && quality.audio.length > 1}
						<div class="srow2">
							<div class="lab">{m.settings_row_audio()}</div>
							<div class="val">
								{@render langGrid(
									'audio',
									audioRow.all,
									audioRow,
									audioOn,
									(l) => l && setAudio(l)
								)}
							</div>
						</div>
					{/if}
					<div class="srow2">
						<div class="lab">{m.settings_row_subtitles()}</div>
						<div class="val">
							{#if quality && quality.subtitles.length}
								{@render langGrid('subs', quality.subtitles, subRow, subOn, setSub)}
								<!-- S M L became one cell naming the look, a step away (Sub-Look 2A). -->
								<button
									type="button"
									class="lookcell"
									aria-label={m.player_screen_look_cell_aria({ look: lookSummary(look) })}
									onclick={openLook}
									><span class="k">{m.settings_row_look()}</span><span class="v"
										>{lookSummary(look)} →</span
									></button
								>
								<div class="note">{m.player_screen_track_note()}</div>
							{:else}
								<div class="note">{m.player_screen_picture_note()}</div>
								<div class="note">
									{m.player_screen_no_line_note()}
								</div>
							{/if}
						</div>
					</div>
					<div class="srow2">
						<div class="lab">{m.settings_row_speed()}</div>
						<div class="val">
							<div class="seg">
								{#each SPEEDS as s (s)}
									<button type="button" class:on={speed === s} onclick={() => setSpeed(s)}
										>{s === 1 ? '1×' : s}</button
									>
								{/each}
							</div>
						</div>
					</div>
					<div class="srow2">
						<div class="lab">{m.settings_row_dim()}</div>
						<div class="val">
							<div class="dimrow">
								<input
									type="range"
									min="0"
									max="0.8"
									step="0.05"
									value={dim}
									aria-label={m.reader_sheet_dim_aria()}
									oninput={(e) => setDim(Number((e.currentTarget as HTMLInputElement).value))}
								/>
								<div>{Math.round(dim * 100)}%</div>
							</div>
						</div>
					</div>
				</div>
				<div class="sfoot">
					{m.player_screen_sheet_foot()}
				</div>
				<!-- ALL SETTINGS →: the page, at WATCHING (readerSheet). -->
				<a class="all-settings" href="{resolve('/settings')}?section=watching"
					><span>{m.reader_sheet_all_settings()}</span><span class="n"
						>{m.reader_sheet_all_settings_note()}</span
					></a
				>
			{/if}
		</div>
	{/if}

	{#if keysOpen}
		<button
			type="button"
			class="scrim keys-scrim appear"
			out:leave
			aria-label={m.player_screen_close_keys_aria()}
			onclick={() => (keysOpen = false)}
		></button>
		<!-- The rows scroll under a head that stays, as the settings sheet's do:
		     eleven 56px rows and the head are 672px, past a TV's 540px panel and a
		     short window's. Each row is a stop, so the pad walks to the
		     last and the layer scrolls it into view; the scope keeps the pad in
		     the sheet while it is open. -->
		<div
			class="sheet keys rise rise-right"
			out:leave={'right'}
			role="dialog"
			aria-label={m.player_screen_keys_aria()}
			use:focusScope
		>
			<div class="shead">
				<div>{m.player_screen_keys_title()}</div>
				<button type="button" aria-label={m.chrome_close()} onclick={() => (keysOpen = false)}
					>✕</button
				>
			</div>
			<div class="krows">
				{#each [['SPACE', m.player_screen_key_play_pause()], ['← →', m.player_screen_key_seek_10()], ['<< >>', m.player_screen_key_seek_minute()], ['↑ ↓', m.player_screen_volume_aria()], ['F', m.player_screen_key_full_screen()], ['M', m.player_screen_mute_aria()], ['C', m.player_screen_key_subtitles()], ['S', m.player_screen_key_skip()], ...(tv.current ? [] : [['I', m.clip_mark_in_label()], ['O', m.player_screen_mark_out_aria()], ['ENTER', m.player_screen_key_keep_range()]]), ['N', m.player_screen_key_next_episode()], ['ESC', m.player_screen_key_leave()], ['?', m.player_screen_key_these()]] as [k, a], i (k)}
					<!-- A row is read, not pressed: the stop is there so a pad can scroll to it. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<div
						class="krow"
						tabindex="0"
						data-focus-mark="in"
						data-focus-start={i === 0 ? '' : undefined}
					>
						<div class="k">{k}</div>
						<div class="a">{a}</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}

	{#if data.series.hidden}<div class="reveal" aria-hidden="true"></div>{/if}
	{#if data.incognito}<div class="dashed" aria-hidden="true"></div>{/if}
</div>

<style>
	.all-settings {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 64px;
		padding: 0 var(--pad, 24px);
		border-top: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 14px var(--font-mono);
	}
	.all-settings .n {
		font-weight: 400;
		font-size: 13px;
		color: var(--text-2);
		text-align: right;
	}
	/*
	 * The literals are the design's: a 64px top bar, a 56px scrubber over 64px cells, a 96px
	 * cluster, a 520px sheet. Tokens for colour; the picture's ground is true
	 * black, as the reader's is.
	 */
	.player {
		position: fixed;
		inset: 0;
		background: #000;
		color: var(--text-1);
		overflow: hidden;
		--top-h: 64px;
		--scrub-h: 56px;
		--cell-h: 64px;
		--pad-x: 24px;
		--cl: 96px;
		--cl-font: 18px;
		--play-font: 24px;
		--bar-w: 7px;
		--bar-h: 26px;
		/* The line's 100% (doc/ANIME.md, "Subtitles"; the handoff's 05): a share
		   of the picture's height seen from each device's distance. A tablet's
		   720px picture, 4.17%. */
		--sub-base: 30px;
		--sheet-w: 520px;
	}
	/* CURSOR on, playing, and the controls gone: the cursor goes
	   with them, on the class the chrome's own state already gives, and comes
	   back whenever the controls do. Every descendant is covered because a
	   cell sets its own pointer cursor. */
	.player.cursor-idle,
	.player.cursor-idle * {
		cursor: none;
	}
	/* The phone, landscape: Player States 2d. */
	@media (max-height: 499px) {
		.player {
			--top-h: 52px;
			--scrub-h: 44px;
			--cell-h: 52px;
			--pad-x: 16px;
			--cl: 64px;
			--cl-font: 15px;
			--play-font: 18px;
			--bar-w: 5px;
			--bar-h: 18px;
			/* A turned phone's 390px picture, 5.1%. */
			--sub-base: 20px;
		}
	}
	/* The desktop in a window: 2d. Its window can be any size, so its line
	   follows the picture: 3.15% of a 16:9 picture's height in the viewport
	   (the player is the whole window), 26px in a 1440 × 900 window and 34px
	   full screen at 1080. */
	@media (pointer: fine) and (min-height: 500px) {
		.player {
			--top-h: 56px;
			--cell-h: 56px;
			--sub-base: calc(0.0315 * min(100vh, 56.25vw));
		}
	}
	/* A TV's 540px picture, 4.8%. */
	@media (pointer: none) and (min-width: 900px) {
		.player {
			--sub-base: 26px;
		}
	}
	/* Our own picture-in-picture window (pip.ts): 4.2% of the window's
	   picture, never under 14 at 100%. The stage is moved there whole, so its
	   own declaration is the one the line reads. */
	.stage.pip {
		--sub-base: max(14px, calc(0.042 * min(100vh, 56.25vw)));
	}
	.stage {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	video {
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: #000;
	}
	/* The native track's cues (pip.ts): showing for a PiP window to read,
	   invisible on the page, where tsundoku draws its own line. !important
	   because Chromium writes a user's OS caption style (Accessibility >
	   Captions) as inline style on the cue box, and inline style beats a normal
	   author rule; an author !important beats it. */
	video.cueless::cue {
		color: transparent !important;
		background: transparent !important;
		text-shadow: none !important;
	}
	.tapzone {
		position: absolute;
		inset: 0;
		border: 0;
		padding: 0;
		background: transparent;
		cursor: default;
		touch-action: manipulation;
	}
	.dim {
		position: absolute;
		inset: 0;
		background: #000;
		pointer-events: none;
	}
	.pipnote {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		pointer-events: none;
	}
	.pipnote .mut {
		color: var(--text-2);
	}
	/* The line's edge is `lineClear`'s (--line-at): BOTTOM and RAISED from the
	   picture's bottom, so more lines grow upward; TOP from its top, growing
	   down. 7% until the first measure. */
	.subs {
		position: absolute;
		left: 0;
		right: 0;
		bottom: var(--line-at, 7%);
		display: flex;
		justify-content: center;
		pointer-events: none;
		transition:
			bottom 0.15s,
			top 0.15s,
			right 0.15s;
	}
	.subs.top {
		top: var(--line-at, 7%);
		bottom: auto;
	}
	/* With the sheet open, the line centres in the picture beside it. */
	.subs.sheeted {
		right: min(var(--sheet-w), 100%);
	}
	/* The look's values, today's look where none is set (player.ts). The size
	   is this device's base times the step, never under 12, whole pixels where
	   the browser can round. */
	.line {
		max-width: 80%;
		padding: 4px 14px;
		background: var(--sub-bg, rgba(0, 0, 0, 0.6));
		font-family: var(--font-sans);
		font-weight: 500;
		line-height: 1.35;
		font-size: max(12px, calc(var(--sub-base) * var(--sub-scale, 1)));
		color: var(--sub-color, #fff);
		text-shadow: var(--sub-shadow, none);
		text-align: center;
		text-wrap: balance;
		white-space: pre-line;
	}
	@supports (width: round(1.5px, 1px)) {
		.line {
			font-size: max(12px, round(calc(round(var(--sub-base), 1px) * var(--sub-scale, 1)), 1px));
		}
	}
	.resume {
		position: absolute;
		left: 32px;
		bottom: 32px;
		display: flex;
		align-items: stretch;
		height: 56px;
		background: var(--surface-page);
		border: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.player.chrome .resume {
		bottom: calc(var(--scrub-h) + var(--cell-h) + 24px);
	}
	.resume > div {
		display: flex;
		align-items: center;
		padding: 0 20px;
	}
	/* The class names sit in :where() so the reset weighs as `a`, enough to
	   beat base.css's link colour and no more: as `a.icell` it outranked
	   `.icell`, and the link cells (← SERIES, LIBRARY) and the UP NEXT rows
	   lost their padding while the button cells beside them kept theirs. */
	button,
	a:where(.back, .icell, .up) {
		font: inherit;
		color: inherit;
		background: transparent;
		border: 0;
		border-radius: 0;
		padding: 0;
		text-decoration: none;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.resume button {
		padding: 0 20px;
		border-left: var(--hairline);
	}
	.skip {
		position: absolute;
		right: 32px;
		bottom: 32px;
		height: 56px;
		padding: 0 24px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.player.chrome .skip {
		right: 24px;
		bottom: calc(var(--scrub-h) + var(--cell-h) + 1px + 24px);
	}
	.flash {
		position: absolute;
		right: 16%;
		top: 50%;
		transform: translate(50%, -50%);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		padding: 16px 22px;
		background: var(--surface-page);
		border: var(--hairline);
		pointer-events: none;
	}
	.flash.back {
		right: auto;
		left: 16%;
		transform: translate(-50%, -50%);
	}
	.flash .by {
		font: 500 28px var(--font-mono);
	}
	.flash .to {
		font: 400 14px var(--font-mono);
		color: var(--text-2);
	}
	.panel {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		background: var(--surface-page);
		border: var(--hairline);
		display: flex;
		flex-direction: column;
	}
	.buffer {
		width: min(440px, calc(100% - 32px));
	}
	.buffer .body {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 20px 24px;
	}
	.buffer .head {
		display: flex;
		justify-content: space-between;
		font: 500 16px var(--font-mono);
	}
	.buffer .ink {
		height: 2px;
		background: var(--text-1);
	}
	.m {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.buffer > button,
	.servers .foot button {
		height: 56px;
		border-top: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.servers {
		width: min(600px, calc(100% - 32px));
	}
	.servers .head {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 20px 24px;
		border-bottom: var(--hairline);
		font: 500 15px var(--font-mono);
	}
	.servers .head .mut {
		white-space: nowrap;
	}
	.mut {
		color: var(--text-2);
	}
	.srow {
		display: flex;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
		color: var(--text-2);
		font: 500 14px var(--font-mono);
	}
	.srow.on {
		background: var(--surface-panel);
		color: var(--text-1);
	}
	.srow .mk {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
	}
	.srow .t {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 18px;
	}
	.srow .r {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		justify-content: center;
		padding: 0 24px;
		font-weight: 400;
		font-size: 13px;
	}
	.srow .why {
		color: var(--text-1);
	}
	/* A phone's row: two lines a side, so the reason stands beside its server. */
	@media (max-width: 499px) {
		.srow .mk {
			width: 40px;
		}
		.srow :is(.t, .r) {
			padding: 0 12px;
		}
	}
	.servers .foot {
		display: flex;
		align-items: stretch;
		min-height: 56px;
	}
	.servers .foot .m {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
	}
	.servers .foot button {
		border-top: 0;
		border-left: var(--hairline);
		padding: 0 24px;
	}

	/* Offline, a kept episode playing: Player Waiting 3d's band. */
	.offband {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: 48px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 24px;
		background: var(--surface-panel);
		border-bottom: var(--hairline);
		font: 500 14px var(--font-mono);
		z-index: 2;
	}
	.player.chrome .offband + .cluster ~ .top {
		top: 48px;
	}
	.tag.ink {
		font-weight: 500;
		color: var(--text-1);
	}

	/* ---- the chrome: shown on a tap, gone after a few seconds ---- */
	/* The bars fade both ways here, on the app's own timing (base.css, .appear):
	   they're kept in the page and hidden by class, so they can fade out too.
	   The cluster does not fade: it sits in the middle of the picture, and
	   a box fading over the video read as a patch coming and going. It is all
	   there from its first frame and gone on the next; its ground is translucent
	   throughout (below), which is a different thing from a fade. */
	.top,
	.bottom {
		transition: opacity var(--motion-appear) var(--ease);
	}
	.player:not(.chrome) .cluster,
	.player:not(.chrome) .top,
	.player:not(.chrome) .bottom {
		opacity: 0;
		pointer-events: none;
	}
	.cluster.aside {
		display: none;
	}
	.cluster {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		display: flex;
		/*
		 * Translucent, so the frame shows through while the controls are up,
		 * and the glyphs at full strength. 70% of the page's ground keeps the
		 * labels at AA over a white frame (5.9:1) as well as a black one;
		 * browse-player-cluster measures both.
		 */
		background: color-mix(in oklab, var(--surface-page) 70%, transparent);
		border: var(--hairline);
	}
	.cluster button {
		width: var(--cl);
		height: var(--cl);
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 var(--cl-font) var(--font-mono);
	}
	.cluster .pp {
		gap: var(--bar-w);
		border-left: var(--hairline);
		border-right: var(--hairline);
		font-size: var(--play-font);
	}
	/* Pause is two drawn bars (Player States, "One glyph drawn, not set"). */
	.pp i,
	.pause i,
	.pcells i {
		display: block;
		width: var(--bar-w);
		height: var(--bar-h);
		background: var(--text-1);
	}
	.pause i,
	.pcells i {
		width: 4px;
		height: 16px;
	}
	.top {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: var(--top-h);
		display: flex;
		align-items: stretch;
		background: var(--surface-page);
		border-bottom: var(--hairline);
	}
	.top .back {
		width: var(--top-h);
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	.top .names {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 0 18px;
	}
	.top .t {
		font: 500 16px/1.2 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.top .t span {
		color: var(--text-2);
		font-weight: 400;
	}
	.top .m {
		font: 400 12px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}
	.top .short {
		display: none;
	}
	@media (max-height: 499px) {
		.top .t {
			font-size: 15px;
		}
		.top .long {
			display: none;
		}
		.top .short {
			display: inline;
		}
	}
	.cell {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 0 var(--pad-x);
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.02em;
		white-space: nowrap;
	}
	.top form {
		display: flex;
	}
	.top form .cell {
		height: 100%;
	}
	.top .cell {
		border-right: 0;
		border-left: var(--hairline);
		padding: 0 22px;
		letter-spacing: 0.04em;
	}
	.cell:last-child {
		border-right: 0;
	}
	/*
	 * VOL: the cell keeps its place in the row; the slider rises above
	 * it, a column of the bar's own surface with the hairline, its track the
	 * scrubber's turned upright. It is open while the pointer is over either,
	 * so the gap-free stack is what keeps it open on the way up.
	 */
	.vol {
		position: relative;
		border-right: var(--hairline);
	}
	.vol > .cell {
		border-right: 0;
	}
	.volpop {
		display: none;
		position: absolute;
		bottom: 100%;
		left: 0;
		right: 0;
		height: 148px;
		padding: 16px 0;
		background: var(--surface-page);
		border: var(--hairline);
		border-bottom: 0;
	}
	.vol:hover .volpop,
	.vol.open .volpop {
		display: block;
	}
	.vtrack {
		position: relative;
		width: 4px;
		height: 100%;
		margin: 0 auto;
		background: var(--line-1);
		touch-action: none;
		cursor: pointer;
	}
	.vtrack::before {
		/* A pointer's worth of target around a 4px line: the column's width. */
		content: '';
		position: absolute;
		inset: -16px -20px;
	}
	.vtrack .vfill {
		position: absolute;
		left: 0;
		bottom: 0;
		width: 4px;
		background: var(--accent);
	}
	.vtrack .vthumb {
		position: absolute;
		left: -10px;
		width: 24px;
		height: 4px;
		margin-bottom: -2px;
		background: var(--text-1);
	}
	.cell.grow {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.desk {
		display: none;
	}
	/* The TV's own two cells: `−10` and `+10`, beside ▶❚❚. */
	.cell.tv {
		display: none;
	}
	@media (pointer: fine) and (min-height: 500px) {
		.desk {
			display: flex;
		}
		.cell.pause {
			padding: 0 22px;
		}
	}
	@media (max-height: 499px) {
		.cell {
			font-size: 13px;
		}
	}
	.cells {
		display: flex;
		align-items: stretch;
		height: var(--cell-h);
		border-top: var(--hairline);
	}
	.endcard {
		position: absolute;
		right: 32px;
		bottom: calc(var(--scrub-h) + var(--cell-h) + 32px);
		width: min(460px, calc(100% - 64px));
		background: var(--surface-page);
		border: var(--hairline);
		display: flex;
		flex-direction: column;
	}
	.player:not(.chrome) .endcard {
		bottom: 32px;
	}
	.endcard .row {
		display: flex;
		gap: 16px;
		padding: 20px 22px;
	}
	.pic {
		width: 128px;
		height: 72px;
		flex-shrink: 0;
		background: repeating-linear-gradient(
			135deg,
			var(--surface-panel) 0 8px,
			var(--line-1) 8px 16px
		);
		/* The episode's picture, where it has one, replaces the stripes. */
		background-size: cover;
		background-position: center;
	}
	.endcard .txt {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.endcard .k {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.endcard .t {
		font: 500 20px/1.2 var(--font-sans);
	}
	.endcard .m,
	.endcard .when {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.endcard .when {
		padding: 0 22px 16px;
		font-size: 13px;
	}
	/* The Work's next part where the end card is (Work-EndStates 3) ----------- */
	.upn {
		position: absolute;
		right: 32px;
		bottom: calc(var(--scrub-h) + var(--cell-h) + 32px);
		width: min(460px, calc(100% - 64px));
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		border: var(--hairline);
	}
	.player:not(.chrome) .upn {
		bottom: 32px;
	}
	.upn .k {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 14px 18px 10px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.upn .bd {
		display: flex;
		gap: 16px;
		padding: 0 18px 16px;
	}
	.upn .bd .cv {
		display: block;
		width: 64px;
		flex-shrink: 0;
	}
	.upn .bd .t {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}
	.upn .bd .t .a {
		font: 500 18px/1.25 var(--font-sans);
	}
	.upn .bd .t .b {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.upn .acts {
		display: flex;
		height: 56px;
		border-top: var(--hairline);
	}
	.upn .acts > * {
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		border-left: var(--hairline);
		white-space: nowrap;
		color: var(--text-1);
		text-decoration: none;
		background: transparent;
		border-top: 0;
		border-right: 0;
		border-bottom: 0;
		cursor: pointer;
	}
	.upn .acts > .acc {
		flex: 1;
		justify-content: space-between;
		background: var(--accent);
		color: var(--on-accent);
		border-left: 0;
	}
	/* In the end-of-episode page it sits in the column, not over the picture. */
	.inter .upn {
		position: static;
		width: 100%;
		max-width: 460px;
	}
	.two {
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-top: var(--hairline);
	}
	.two button {
		height: 56px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.acc {
		background: var(--accent) !important;
		color: var(--on-accent) !important;
	}

	/* ---- the settings sheet: a 520px side sheet, the picture playing beside it ---- */
	.scrim {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		right: 520px;
		background: rgba(0, 0, 0, 0.6);
	}
	.keys-scrim {
		right: 440px;
	}
	.sheet {
		position: absolute;
		right: 0;
		top: 0;
		bottom: 0;
		width: 520px;
		max-width: 100%;
		box-sizing: border-box;
		background: var(--surface-page);
		border-left: 1px solid var(--text-1);
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.sheet.keys {
		width: 440px;
	}
	.shead {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.shead > div {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.shead button {
		width: 56px;
		border-left: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	/* The player is a fixed box over a page that doesn't scroll, so its sheets
	   take no page lock; their scroll just ends at their edge. */
	.srows {
		flex: 1;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	/* KEYS' rows: the settings sheet's shape, the head outside the
	   scroller. A row's mark is drawn inside it (`data-focus-mark="in"`), so
	   the scroller's edge never clips it and no scroll padding is needed. */
	.krows {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.srow2 {
		display: flex;
		align-items: stretch;
		border-bottom: var(--hairline);
	}
	.lab {
		width: 116px;
		flex-shrink: 0;
		box-sizing: border-box;
		padding: 26px 0 0 24px;
		border-right: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.val {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 16px;
	}
	.seg {
		display: flex;
		border: 1px solid var(--line-2);
		height: 44px;
		font: 500 14px var(--font-mono);
	}
	.seg button {
		flex: 1;
		min-width: 0;
		border-left: 1px solid var(--line-2);
	}
	.seg button:first-child {
		border-left: 0;
	}
	.seg button.on {
		background: var(--text-1);
		color: var(--surface-page);
	}
	/*
	 * AUDIO and SUBTITLES: equal cells as many to a line as fit (six in
	 * the 520px sheet, four on a TV's 420px panel), wrapping, each a tap high.
	 * A segmented row squeezed thirty languages into one line. The lines are
	 * the cells' own right and bottom borders inside the grid's top and left,
	 * so a short last line still closes.
	 */
	.langs {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(60px, 1fr));
		border-top: 1px solid var(--line-2);
		border-left: 1px solid var(--line-2);
		font: 500 13px var(--font-mono);
	}
	.langs button {
		min-width: 0;
		min-height: 44px;
		padding: 0 2px;
		border-right: 1px solid var(--line-2);
		border-bottom: 1px solid var(--line-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.langs button.on {
		background: var(--text-1);
		color: var(--surface-page);
	}
	.langs .more {
		grid-column: span 2;
	}
	.langs .more[aria-expanded='true'] {
		color: var(--accent);
	}
	.langlist {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.li {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 44px;
		padding: 0 12px !important;
		border: 1px solid var(--line-2) !important;
		font: 500 14px var(--font-mono);
		text-align: left;
	}
	.li span:first-child {
		flex: 1;
	}
	.li .r {
		font-weight: 400;
		font-size: 12px;
		line-height: 1.35;
		text-align: right;
		color: var(--text-2);
	}
	.li.on {
		border-color: var(--accent) !important;
	}
	.li.on .r {
		color: var(--accent);
	}
	.li.off {
		color: var(--text-2);
	}
	.note {
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	/* SUBTITLES › LOOK (Sub-Look). */
	.lookcell {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 44px;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
		text-align: left;
	}
	.lookcell .v {
		flex: 1;
		font-weight: 400;
		font-size: 13px;
		color: var(--text-2);
		text-align: right;
	}
	.lback {
		width: 56px;
		border-right: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	.lsize .lnow {
		flex: 2;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		border-left: 1px solid var(--line-2);
		border-right: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
	}
	.lsize .px {
		font-size: 11px;
		color: var(--text-2);
	}
	.lsize button + .lnow + button {
		border-left: 0;
	}
	.lcolors button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		font-size: 13px;
	}
	.lcolors i {
		width: 12px;
		height: 12px;
		border: 1px solid var(--line-2);
	}
	.lookpage .seg button:disabled {
		opacity: 0.35;
	}
	.lreset {
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: flex-start;
		min-height: 44px;
		padding: 4px 12px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
		text-align: left;
	}
	.lreset:disabled {
		opacity: 0.4;
	}
	.lreset .mut,
	.lband .mut {
		font-weight: 400;
		font-size: 12px;
		color: var(--text-2);
	}
	.lband {
		display: flex;
		align-items: stretch;
		margin: 12px 16px 0;
		border: 1px solid var(--text-1);
		font: 500 13px var(--font-mono);
	}
	.lband.incog {
		border-style: dashed;
	}
	.lband .lb-t {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 10px 14px;
	}
	.lband .lb-c {
		padding: 0 18px;
		border-left: 1px solid var(--line-2);
		font: 500 13px var(--font-mono);
	}
	/* While LOOK is open the line beside the sheet is seen as it will be watched. */
	.scrim.looking {
		background: transparent;
	}
	.dimrow {
		display: flex;
		align-items: center;
		gap: 16px;
		height: 44px;
		font: 500 14px var(--font-mono);
	}
	.dimrow input {
		flex: 1;
		accent-color: var(--text-1);
	}
	.sfoot {
		padding: 14px 24px;
		font: 400 12px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.krow {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
	}
	.krow .k {
		width: 112px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 24px;
		box-sizing: border-box;
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
	}
	.krow .a {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 400 15px var(--font-sans);
	}
	@media (max-width: 699px) {
		.scrim,
		.keys-scrim {
			right: 0;
		}
	}

	/* ---- waits and ends: the reader's end-of-chapter page ---- */
	.inter {
		position: absolute;
		inset: 0;
		background: var(--surface-page);
		display: flex;
		flex-direction: column;
	}
	.imid {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 36px;
		padding: 0 96px;
	}
	@media (max-width: 799px) {
		.imid {
			padding: 0 24px;
		}
	}
	.kick {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.rule {
		height: 1px;
		background: var(--line-1);
	}
	/* The Loading States ink line: the workstation is working, never a faked fill. */
	.rule.ink {
		height: 2px;
		background: var(--text-1);
	}
	.what {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 820px;
	}
	.label {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.big {
		font: 500 44px/1.15 var(--font-sans);
	}
	.big.faint {
		opacity: 0.4;
	}
	.tag {
		font: 400 15px var(--font-mono);
		color: var(--text-2);
	}
	.scale {
		position: relative;
		height: 64px;
		max-width: 820px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.scale > div {
		position: absolute;
	}
	.scale .base {
		left: 0;
		right: 0;
		top: 30px;
		height: 2px;
		background: var(--line-1);
	}
	.scale .range {
		top: 28px;
		height: 6px;
		background: var(--line-2);
	}
	.scale .done {
		left: 0;
		top: 30px;
		height: 2px;
		background: var(--text-1);
	}
	.scale .mark {
		top: 20px;
		width: 2px;
		height: 22px;
		margin-left: -1px;
		background: var(--text-1);
	}
	.scale .now {
		top: 0;
		transform: translateX(-50%);
		font: 500 13px var(--font-mono);
		color: var(--text-1);
	}
	.scale .n0 {
		left: 0;
		top: 46px;
	}
	.scale .n20,
	.scale .n45 {
		top: 46px;
		transform: translateX(-50%);
	}
	.scale .n60 {
		right: 0;
		top: 46px;
	}
	.prose {
		font: 400 18px/1.5 var(--font-sans);
		color: var(--text-2);
		max-width: 600px;
		text-wrap: pretty;
	}
	/* "Not just this episode" (doc/MOVE.md; Migrate Calls, PLAYER). */
	.also {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-width: 720px;
		padding-top: 4px;
	}
	.also .a {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.also .b {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.icells {
		flex-shrink: 0;
		display: flex;
		border-top: var(--hairline);
		height: 64px;
	}
	.icell {
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.icell.flex {
		flex: 1;
	}
	.icell.br {
		border-right: var(--hairline);
	}
	.icell.bl {
		border-left: var(--hairline);
	}
	/* NO SERVER's + ADD on a browsing record: the form is the cell's box. */
	.icells form {
		display: flex;
	}

	/* ---- portrait: the picture on top, the controls always shown beneath ---- */
	.portrait {
		display: none;
	}
	/* FULL is the picture alone: the portrait layout steps aside while it is on,
	   and the player draws as it does turned, its controls over the picture. */
	@media (orientation: portrait) {
		.player:not(.filled) .stage {
			top: 56px;
			bottom: auto;
			height: calc(100vw * 9 / 16);
		}
		.player:not(.filled) :is(.cluster, .top, .bottom, .endcard),
		.player:not(.filled) > .upn {
			display: none;
		}
		/* Held upright the picture is a band, and nothing is over it: BOTTOM and
		   RAISED are both 8px over its bottom, TOP 8px under its top, and 100%
		   is 4.2% of the band, never under 14 (14 on a phone, 19 on a tablet). */
		.player:not(.filled) {
			--sub-base: max(14px, calc(0.042 * 100vw * 9 / 16));
		}
		.player:not(.filled) .subs {
			top: auto;
			bottom: 8px;
			right: 0;
		}
		.player:not(.filled) .subs.top {
			top: 8px;
			bottom: auto;
		}
		/* SUBTITLES › LOOK held upright: the sheet starts under the band, so
		   the line each press redraws is seen over the picture. */
		.player:not(.filled) .sheet.looking,
		.player:not(.filled) .scrim.looking {
			top: calc(56px + 100vw * 9 / 16);
		}
		/* A server's notice is taller than the band, so for its few seconds it
		   is drawn over the controls under the seek bar (56 px of bar, the band,
		   the scrubber and its rule): beneath them, its reasons and CHOOSE could be
		   neither read nor pressed. Never over the sheet. Many servers scroll,
		   and CHOOSE stays in sight. */
		.player:not(.filled) .servers.over {
			--under: calc(56px + 100vw * 9 / 16 + 45px);
			z-index: 1;
			top: var(--under);
			max-height: calc(100% - var(--under) - 8px);
			transform: translateX(-50%);
			overflow-y: auto;
		}
		.player:not(.filled) .servers.over > * {
			flex-shrink: 0;
		}
		.player:not(.filled) .servers.over .foot {
			position: sticky;
			bottom: 0;
			background: var(--surface-page);
		}
		/* BUFFERING held upright sits in the band, over the picture that is
		   waiting: centred on the whole player it fell under the controls
		   beneath the band, which hid it and took its SERVER n NOW → press. */
		.player:not(.filled) .buffer {
			z-index: 1;
			top: calc(56px + 100vw * 9 / 32);
		}
		/* A layer of its own over the picture, letting taps through to it. */
		.player:not(.filled) .portrait {
			display: block;
			position: absolute;
			inset: 0;
			pointer-events: none;
		}
		.portrait > * {
			pointer-events: auto;
		}
		.player:not(.filled) .skip,
		.player.chrome:not(.filled) .skip {
			right: 12px;
			bottom: auto;
			top: calc(56px + 100vw * 9 / 16 - 56px - 12px);
		}
	}
	.player.filled .desk.full {
		display: flex;
	}
	/* Upright and full, the top bar is a phone's width: the short line, as a
	   phone turned (max-height: 499px) has. */
	@media (orientation: portrait) and (max-width: 699px) {
		.player.filled .top .long {
			display: none;
		}
		.player.filled .top .short {
			display: inline;
		}
		.player.filled .top .names {
			min-width: 0;
		}
	}
	.pbar {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: 56px;
		display: flex;
		align-items: stretch;
		background: var(--surface-page);
		border-bottom: var(--hairline);
	}
	.pbar .back {
		width: 56px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 17px var(--font-mono);
	}
	.pbar .m {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 14px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.pbar form {
		display: flex;
	}
	.pbar button {
		padding: 0 16px;
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.pbody {
		position: absolute;
		left: 0;
		right: 0;
		/* Under the picture, the 44px scrubber and the 56px marking row, each
		   with its 1px rule. */
		top: calc(56px + 100vw * 9 / 16 + 45px + 57px);
		bottom: 0;
		overflow-y: auto;
		background: var(--surface-page);
	}
	.pscrub {
		position: absolute;
		left: 0;
		right: 0;
		top: calc(56px + 100vw * 9 / 16);
		box-sizing: content-box;
		background: var(--surface-page);
		display: flex;
		align-items: center;
		gap: 12px;
		height: 44px;
		padding: 0 16px;
		border-bottom: var(--hairline);
		font: 500 12px var(--font-mono);
	}
	.pscrub .track .thumb {
		top: -8px;
		height: 20px;
	}
	/* The whole 44px row is the finger's target, not the 4px line. */
	.pscrub .track::before {
		inset: -20px 0;
	}
	.pcells {
		display: grid;
		grid-template-columns: repeat(6, minmax(0, 1fr));
		height: 56px;
		border-bottom: var(--hairline);
		font: 500 14px var(--font-mono);
	}
	.pcells button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		border-right: var(--hairline);
	}
	.pcells button:last-child {
		border-right: 0;
	}
	/* A block, not a flex box: text-overflow cuts a block's own line, never a
	   flex item's anonymous text. Centred by its line height instead. */
	.pcells .small {
		display: block;
		font-size: 12px;
		line-height: 55px;
		text-align: center;
		padding: 0 4px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.pnames {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 16px;
		border-bottom: var(--hairline);
	}
	.pnames .k {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.pnames .t {
		font: 500 20px/1.2 var(--font-sans);
	}
	.pnames .s {
		font: 400 15px var(--font-sans);
		color: var(--text-2);
	}
	.plabel {
		display: flex;
		justify-content: space-between;
		padding: 16px 16px 10px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.up {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 64px;
		padding: 0 16px;
		border-top: var(--hairline);
	}
	.up .n {
		width: 24px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
	}
	.up .pic {
		width: 72px;
		height: 40px;
	}
	.up .txt {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.up .t {
		font: 500 15px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.up .m {
		font: 400 11px var(--font-mono);
	}

	/* A hidden series plays inside the reveal frame, as a hidden book reads. */
	.reveal {
		position: absolute;
		inset: 0;
		box-shadow: inset 0 0 0 4px var(--reveal);
		pointer-events: none;
		z-index: 10;
	}
	.dashed {
		position: absolute;
		inset: 0;
		border: 2px dashed var(--line-2);
		pointer-events: none;
		z-index: 10;
	}

	.bottom {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		background: var(--surface-page);
		border-top: var(--hairline);
		display: flex;
		flex-direction: column;
	}
	.scrubrow {
		display: flex;
		align-items: center;
		gap: 18px;
		height: var(--scrub-h);
		padding: 0 var(--pad-x);
	}
	.scrubrow .e {
		font: 500 13px var(--font-mono);
		min-width: 44px;
	}
	.scrubrow .l {
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		min-width: 52px;
		text-align: right;
	}
	.track {
		position: relative;
		flex: 1;
		height: 4px;
		background: var(--line-1);
		touch-action: none;
		cursor: pointer;
	}
	.track::before {
		/* A finger's worth of target around a 4px line. */
		content: '';
		position: absolute;
		inset: -14px 0;
	}
	.track .buf,
	.track .seen {
		position: absolute;
		left: 0;
		top: 0;
		height: 4px;
		/* Seen over video: line-2 on line-1 isn't. */
		background: var(--text-2);
	}
	.track .seen {
		background: var(--accent);
	}
	/* The clip's marks (Anime.dc.html, the hl.css `.scrub` rules). Above the
	   track, so the opening and ending ticks below it never overlap them.
	   The player is always dark, so the marker's dark set. */
	.track {
		--mk-y: var(--marker-dark-y);
	}
	.track .mr,
	.track .kr {
		position: absolute;
		top: -7px;
		height: 16px;
	}
	.track .mr {
		top: -12px;
		height: 26px;
		background: oklch(0.5 0.09 95 / 0.5);
		border: 2px solid var(--text-1);
	}
	.track .kr {
		appearance: none;
		padding: 0;
		border: 1px solid var(--mk-y);
		background: oklch(0.5 0.09 95 / 0.35);
		cursor: pointer;
		z-index: 2;
	}
	.track .kr.dash {
		border-style: dashed;
		background: none;
		cursor: default;
	}
	.track .in-mark {
		position: absolute;
		top: -14px;
		width: 2px;
		height: 30px;
		background: var(--mk-y);
	}
	.track .io {
		position: absolute;
		top: -26px;
		font: 500 11px/1 var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		color: var(--text-1);
		pointer-events: none;
	}
	.clipband {
		position: absolute;
		left: 0;
		right: 0;
		top: var(--bar-h, 64px);
		z-index: 6;
		display: flex;
		align-items: stretch;
		min-height: 52px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 13px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.clipband > span {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 10px 18px;
	}
	.clipband button,
	.clipband a {
		appearance: none;
		background: none;
		border: 0;
		border-left: 1px solid oklch(0.5 0.01 95 / 0.35);
		padding: 0 18px;
		font: inherit;
		color: var(--text-inverse);
		display: flex;
		align-items: center;
		text-decoration: none;
		cursor: pointer;
	}
	/* Under the scrubber (A10), placed as the rows around it are: in the flow
	   it would sit at the top, over the bar and its FULL. */
	.pmarks {
		position: absolute;
		left: 0;
		right: 0;
		top: calc(56px + 100vw * 9 / 16 + 45px);
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		background: var(--surface-page);
		border-bottom: var(--hairline);
	}
	.pmarks button {
		appearance: none;
		height: 56px;
		background: none;
		border: 0;
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.pmarks button:last-child {
		border-right: 0;
	}
	.pmarks .inv {
		background: var(--text-1);
		color: var(--surface-page);
	}
	.pmarks .acc {
		color: var(--accent);
	}
	.pmarks .dim,
	.pmarks button:disabled {
		opacity: 0.4;
	}
	.clipcell {
		white-space: nowrap;
	}
	.clipcell.inv {
		background: var(--text-1);
		color: var(--surface-page);
	}
	.clipcell.acc {
		color: var(--accent);
	}
	.clipcell.dim {
		opacity: 0.4;
	}
	.vol.rangegone {
		display: none;
	}
	.track .tick {
		position: absolute;
		top: -9px;
		width: 1px;
		height: 22px;
		background: var(--text-2);
	}
	.track .thumb {
		position: absolute;
		top: -10px;
		width: 4px;
		height: 24px;
		margin-left: -2px;
		background: var(--text-1);
	}
	.track .hover {
		position: absolute;
		top: -10px;
		width: 1px;
		height: 24px;
		background: var(--text-2);
	}
	.track .tip {
		position: absolute;
		bottom: 22px;
		transform: translateX(-50%);
		padding: 6px 10px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 13px var(--font-mono);
		pointer-events: none;
		/* Half the tip with a frame (160 + its hairlines + padding): how far from
		   the track's ends its middle may come, so the frame stays inside. */
		--tip-half: 87px;
	}
	.track .tip.pic {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		padding: 6px;
	}
	.track .tip .frame {
		width: 160px;
		height: 90px;
		border: var(--hairline);
		background-color: var(--surface-page);
		background-repeat: no-repeat;
	}
	/*
	 * The settings panel on a TV: the 420px panel every sheet is
	 * there, with the picture playing at the left, its scrim stopping where
	 * the panel starts.
	 */
	@media (pointer: none) and (min-width: 900px) {
		.player {
			--sheet-w: var(--tv-panel-w);
		}
		.scrim {
			right: var(--tv-panel-w);
		}
		.sheet {
			width: var(--tv-panel-w);
			max-width: var(--tv-panel-w);
		}
	}
	/*
	 * The player on a TV: the safe margin applies to both
	 * bars, the scrubber is 60px over 56px cells, and the eight cells are one
	 * closed row. The middle cluster is the thumb's -- on a TV, the picture is
	 * the interface until a key, and then the bar is everything.
	 *
	 * The margin is inside the bars, not around them: each bar reaches its edge
	 * of the screen and keeps what it holds 28px from the top or bottom and 48px
	 * from the sides (28 0 0 / 0 0 28 padding, 48 either side). Set around
	 * them, the picture shows above the top bar and under the cells on a real
	 * TV.
	 */
	@media (pointer: none) and (min-width: 900px) {
		.player {
			--top-h: 56px;
			--scrub-h: 60px;
			--cell-h: 56px;
			--pad-x: 16px;
		}
		.top {
			top: 0;
			height: calc(var(--top-h) + var(--safe-y) + 1px);
			padding: var(--safe-y) var(--pad) 0;
		}
		.top .back {
			width: auto;
			justify-content: flex-start;
			padding-right: 22px;
		}
		.bottom {
			bottom: 0;
			padding: 0 var(--pad) var(--safe-y);
		}
		.cells {
			border: var(--hairline);
		}
		.cells > :last-child {
			border-right: 0;
		}
		.cluster {
			display: none;
		}
		/*
		 * The bar's cells start at the screen's edge while the line starts after
		 * the time, so ▶❚❚ (49–125) did not overlap the line (126–826): ↑ from it
		 * took the far-away top bar's ←, which does overlap, because an
		 * overlapping candidate wins over a nearer one out of line. The
		 * transparent border reaches the element's own box under that first
		 * cell without moving the line: the fill is clipped to the padding box
		 * and its children are positioned from there, so the bar looks the same
		 * and ↑ from any cell in the row lands on it.
		 *
		 * Only here, where nothing points: set on every bar, the border
		 * was a 20px strip between the time and the line that a click or a tap
		 * turned into a seek to 0:00, where before it was inert.
		 */
		.track {
			margin-left: -20px;
			border-left: 20px solid transparent;
			background-clip: padding-box;
		}
		.cells .pause,
		.cells .cell.tv {
			display: flex;
			flex: 0 0 76px;
			padding: 0;
		}
		.cells .grow {
			flex: 1 1 auto;
		}
		.skip {
			right: var(--pad);
			bottom: calc(var(--safe-y) + 24px);
		}
		.player.chrome .skip {
			right: var(--pad);
			bottom: calc(var(--safe-y) + var(--scrub-h) + var(--cell-h) + 1px + 24px);
		}
		.endcard {
			right: var(--pad);
			bottom: calc(var(--safe-y) + var(--scrub-h) + var(--cell-h) + 24px);
		}
	}
</style>
