<script module lang="ts">
	/**
	 * The TV header's MORE (doc/TV.md, "The series screen"): its accessible
	 * name, `MORE` or `MORE · <state>` while a mark or running work is there,
	 * its ink mark, and running work's bar.
	 */
	export type MoreMark = { label: string; ink: boolean; bar: number | null };
</script>

<script lang="ts">
	import NotYet from '$lib/components/web/NotYet.svelte';
	import HelpMark from '$lib/components/help/HelpMark.svelte';
	import HelpSheet from '$lib/components/help/HelpSheet.svelte';
	import {
		animeContinue,
		openSeason,
		seriesCountLine,
		seriesCountParts,
		showDownloadLines
	} from '$lib/library/anime';
	import type { ShowSeasonLine } from './show-seasons.server';
	import { listedWords } from './show-words';
	import { ocrLines, type OcrPlace } from '$lib/ocr/place';
	import { enhance } from '$app/forms';
	import type { ActionResult, SubmitFunction } from '@sveltejs/kit';
	import { replacing, settleReplacing } from '$lib/back';
	import Badge from '$lib/components/content/Badge.svelte';
	import { coverPlaceholder } from '$lib/library/cover';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import RatingBars from '$lib/components/content/RatingBars.svelte';
	import {
		continueAction,
		continueCta,
		directionOptions,
		directionRowLabel,
		effectiveDirection,
		fileMeta,
		formatNumber,
		openingOf,
		seriesMeta,
		tagGroups,
		type SeriesPage
	} from '$lib/library/series';
	import type { Shelf } from '$lib/library/types';
	import { booksOf, isBookSeries, isVolumeSeries } from '$lib/library/series';
	import { m } from '$lib/paraglide/messages';
	import { dateWords, dayKey, num } from '$lib/i18n/format';
	import { kindName, unitWord } from '$lib/i18n/kinds';
	import { suggestionLabel, type Suggestion } from '$lib/library/books';
	import { readTime } from '$lib/library/history';
	import { kindFacts, kindUnit } from '$lib/library/kinds';
	import { coverSrc, tagHref, readHref, seriesHref, withParam } from '$lib/library/links';
	import Band from '$lib/components/chrome/Band.svelte';
	import { tagSearchHref } from '$lib/library/tag-search';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		formSave,
		lostWords,
		saveAction,
		saveKeys,
		saves,
		shelvesShown,
		stillShown,
		tagsShown,
		type FailedSave
	} from '$lib/saves.svelte';
	import { forget } from '$lib/cache/sweep';
	import { seriesSaves, type Saved } from '$lib/serial-saves';
	import type { Rating } from '$lib/library/types';
	import type { BookEditions } from '$lib/server/editions';
	import { baseToEdition, langName } from '$lib/library/editions';
	import UnfoldSheet from './UnfoldSheet.svelte';
	import TagSheet from './TagSheet.svelte';
	import { libraryTagKey, tagRouteHref } from '$lib/library/tag-search';
	import type { LinkState } from '$lib/server/catalogue';
	import type { TmdbLinkState } from '$lib/server/tmdb-links';
	import type { FilmPage } from './film.server';
	import type { DownloadCell, DownloadRow } from '$lib/library/downloads';
	import { tmdbScoreWords } from '$lib/library/tmdb';
	import {
		filmAction,
		filmCountLine,
		filmDownloadRow,
		kindRow,
		type FilmFile
	} from '$lib/library/film';
	import type { SeasonRow } from '$lib/library/catalogue';
	import { offline } from '$lib/offline.svelte';
	import TrackingSheet from './TrackingSheet.svelte';
	import type { Tracking } from '$lib/server/tracking';
	import { ago, clock } from '$lib/library/tracking';
	import ListsRow from './ListsRow.svelte';
	import {
		DETAILS_KEY,
		detailsLine,
		detailsOpen,
		listsMarks,
		namesLine,
		sentWord,
		sourceMark,
		type DetailsRunning
	} from './details';
	import { listsRow, seasonCellTag, type SheetAt } from './lists';
	import type { RanobeSeries } from '$lib/server/ranobe-review';
	import type { PendingFailed, Refusal } from '$lib/server/dupes';
	import type { SeriesDownloads } from '$lib/server/downloads';
	import type { MoveState } from '$lib/server/move';
	import { partDone, partWords, wholeBand } from '$lib/library/works';
	import type { SeriesWorkRow, TakeOutFacts, WorkOffer } from '$lib/server/works';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { longpress } from '$lib/actions/longpress';
	import HideSheet from '../../HideSheet.svelte';
	import { unitLabel } from '$lib/library/labels';
	import {
		downloadCounts,
		downloadRow,
		EPISODES,
		fileQueueMeta,
		type DownloadState
	} from '$lib/library/downloads';
	import { navigating, page } from '$app/state';
	import { untrack } from 'svelte';
	import type { PhoneAct, PhoneRowModel } from '$lib/app/keep-row';
	import KeepSheet from '$lib/components/chrome/KeepSheet.svelte';

	/**
	 * The series' metadata: a header that scrolls away in portrait, a 440px
	 * panel with its own scroll in landscape (the CSS decides which). Order is
	 * the design's: identity, then rating and FAV, then CONTINUE -- all within
	 * thumb reach -- then direction, shelves, tags, about, and the file row with
	 * HIDE at the very end, away from CONTINUE.
	 */
	let {
		series,
		ringDownload = false,
		shelves,
		cached,
		kept = 0,
		phone = null,
		onphone,
		keptLine = '',
		onhidden,
		onedit,
		ondelete,
		suggestion = null,
		dismissedKey = null,
		onreview,
		workOffer = null,
		workOfferDismissed = null,
		seasonOffer = null,
		seasonOfferDismissed = null,
		onseasonreview,
		onworkreview,
		cta = $bindable<HTMLElement | null>(null),
		outline = false,
		ocr = null,
		words = null,
		twin = null,
		keptBoth = null,
		editions = null,
		link = null,
		tmdb = null,
		film = null,
		onkind,
		tracking = null,
		ranobe = null,
		seasons = null,
		downloads = null,
		move = null,
		tagSource = null,
		noVideo = null,
		readOnline = false,
		notYet = [],
		whole = [],
		onwhole,
		work = null,
		merged = false,
		show = null,
		readMs = 0,
		takenOut = null,
		dropAnswer = () => undefined,
		hideFacts = null,
		highlights = null,
		moreOpen = $bindable(false),
		onmore
	}: {
		/** MORE's panel on a TV, opened from the page's header cell. */
		moreOpen?: boolean;
		/** What the header's MORE draws and says: DETAILS' state line's marks and running work. */
		onmore?: (mark: MoreMark) => void;
		/** FIRST READ's next step is this row: a 2px accent ring while its trip lasts (doc/ONBOARDING.md). */
		ringDownload?: boolean;
		/**
		 * HIGHLIGHTS: `14 · 3 NOTES`, `6 PAGES · 1 NOTE`.
		 * Null while the series has none, and then the row is not drawn.
		 */
		highlights?: { line: string } | null;
		series: SeriesPage;
		shelves: Shelf[];
		/** Entries of this series cached on the device. */
		cached: number;
		/** Items of this series kept on the phone (doc/OFFLINE.md, "Kept on the phone"). */
		kept?: number;
		/** The PHONE row under FILE (src/lib/app/keep-row.ts): only the phone app draws one. */
		phone?: PhoneRowModel | null;
		/** A PHONE row cell, pressed. */
		onphone?: (act: PhoneAct) => void;
		/**
		 * What hiding takes off this phone, said before HIDE (Keep-on-phone
		 * board 5E): "ITS 10 KEPT ON THIS PHONE (220 MB) ARE REMOVED", or ''
		 * with nothing kept, where HIDE stays the one press it was.
		 */
		keptLine?: string;
		/**
		 * A HIDE of the series [id] went through or waits: the page lets go of
		 * what this phone kept of it. [id] is the one pressed, taken at the
		 * press: the answer can come ANSWER_MS later, after a link to another
		 * series has reused this screen.
		 */
		onhidden?: (id: number) => void;
		onedit: () => void;
		/** DELETE: the page asks first (doc/DELETING.md). */
		ondelete?: () => void;
		/** "Might be one series": only on a single book, only visible books. */
		suggestion?: Suggestion | null;
		/** Set just after NOT A SERIES, so the band can offer UNDO. */
		dismissedKey?: string | null;
		onreview?: () => void;
		/** MIGHT CONTINUE <WORK> · AS PART N (W7): only for a series in no Work. */
		workOffer?: WorkOffer | null;
		/**
		 * MIGHT BE SEASON N OF <SHOW> (doc/WORKS.md, "A season added later"):
		 * under CONTINUE, as MIGHT CONTINUE is. ADD AS SEASON N opens the GROUP
		 * sheet; NOT THIS never asks again.
		 */
		seasonOffer?: { name: string; season: number; reason: string; key: string } | null;
		/** Set just after its NOT THIS, so the band can offer UNDO. */
		seasonOfferDismissed?: string | null;
		onseasonreview?: () => void;
		/** A merged show: UNGROUP is its undo. Never an ordinary anime with seasons. */
		merged?: boolean;
		/**
		 * A merged show's seasons (doc/ANIME.md, "A merged show's screen"): the
		 * count line inks its size, DOWNLOAD speaks per season, and SOURCE is a
		 * line a season with MOVE → on each. Null draws any other series as it was.
		 */
		show?: ShowSeasonLine[] | null;
		/** Set just after NOT THIS, so its band can offer UNDO. */
		workOfferDismissed?: string | null;
		/** REVIEW → on the offer: the page opens the sheet in ADD TO A WORK. */
		onworkreview?: () => void;
		/** The CONTINUE bar, observed by the page to know when it scrolled away. */
		cta?: HTMLElement | null;
		/**
		 * Waiting: only what the tapped tile knew is real -- cover, title,
		 * kind, rating, FAV, counts. The rest is drawn in outline, and CONTINUE
		 * doesn't open until its chapter is known.
		 */
		outline?: boolean;
		/** OCR's progress on the workstation; null for novels. */
		ocr?: OcrPlace | null;
		/** Words looked up in it: waiting for review, and sent to Kumiko. */
		words?: { toReview: number; sent: number } | null;
		/** A likely twin of a book here (doc/DUPLICATE-BOOKS.md): the SAME BOOK AS band. */
		twin?: { key: string; title: string; conf: string; pages: string } | null;
		/**
		 * KEEP BOTH's answer: the decisions waiting from before that it
		 * could not carry out first. Read from the page's `form`, so the note
		 * outlives the reload that takes the twin band away, and goes with the
		 * next action, a navigation or a reload.
		 */
		keptBoth?: { refused: Refusal[]; failed: PendingFailed[] } | null;
		/** One book in several languages (doc/EDITIONS.md): LANGUAGE, EDITIONS and FOLDED. */
		editions?: BookEditions | null;
		/** Its catalogue link (doc/LINKS.md): the LINK and COVER rows. Null for a doujin. */
		link?: LinkState | null;
		/** A film's or a show's TMDB link: LISTS' TMDB line. Null for any other kind. */
		tmdb?: TmdbLinkState | null;
		/** A film's or a show's screen: its TMDB facts, the KIND row's folder. Null for any other kind. */
		film?: FilmPage | null;
		/** KIND's CHANGE: the kind switch's sheet. */
		onkind?: () => void;
		/** What the catalogues' lists say of it, and what was sent (doc/TRACKING.md). */
		tracking?: Tracking | null;
		/**
		 * A novel's Ranobe link and line (doc/RANOBE.md). With a token, they
		 * stand in for AniList's LINK and TRACKING rows: Ranobe is where a
		 * novel's reads go. Null for a comic.
		 */
		ranobe?: RanobeSeries | null;
		/**
		 * An anime's seasons: a link and a line each, folded round the one
		 * being watched. Null for a series that isn't an anime, which draws the
		 * rows exactly as it did.
		 */
		seasons?: SeasonRow[] | null;
		/** Downloading (doc/DOWNLOADS.md): the DOWNLOAD row and the FILE line's queue. */
		downloads?: SeriesDownloads | null;
		/** MOVE's SOURCE row (doc/MOVE.md): where the series comes from and the way out. */
		move?: MoveState | null;
		/** The source TAGS search besides the library; null for none, and a tag opens the library. */
		tagSource?: { id: string; name: string } | null;
		/** A source that lists episodes but sends no video: the NO VIDEO band under CONTINUE. */
		noVideo?: { title: string; detail: string } | null;
		/** A chapter with no file reads online (doc/READING-ONLINE.md): START opens it, as an episode streams. */
		readOnline?: boolean;
		/** A server's books not read here yet (doc/OPDS.md): START names one and opens nothing. */
		notYet?: number[];
		/** A server's books sent only whole (doc/OPDS.md): START goes to the download's page. */
		whole?: number[];
		/** START on a book sent whole: its download starts, as its row's does, and its page opens. */
		onwhole?: (id: number) => void;
		/** Where this series sits in its Work (W5; doc/WORKS.md): the WORK row and its sheet. */
		work?: SeriesWorkRow | null;
		/** Time read, ms, from the reading log: READ 12 H 40, or WATCHED. */
		readMs?: number;
		/** TAKE OUT from the WORK row: the facts UNDO reads, and the Work it left. */
		takenOut?: { facts: TakeOutFacts; from: string } | null;
		/** Clears the answer the four bands below draw. */
		dropAnswer?: () => void;
		/** HIDE ALL n or TAKE OUT, THEN HIDE, where the screen is still here (W4). */
		hideFacts?: {
			hidden: number[];
			out: TakeOutFacts[];
			whole: number[];
			works: number;
		} | null;
	} = $props();

	/**
	 * KEEP BOTH's note, in the words the duplicates review uses: what
	 * could not be carried out, and where each one is now. Nothing when every
	 * earlier decision was carried out, as KEEP BOTH answered before.
	 */
	const keptBothNote = $derived.by(() => {
		if (!keptBoth) return null;
		const r = keptBoth.refused.length;
		const f = keptBoth.failed.length;
		const n = r + f;
		if (n === 0) return null;
		const where = [
			r ? (r === n ? m.series_panel_kept_back() : m.series_panel_kept_back_n({ n: num(r) })) : '',
			f
				? f === n
					? m.series_panel_kept_waiting()
					: m.series_panel_kept_waiting_n({ n: num(f) })
				: ''
		].filter(Boolean);
		return {
			title: m.series_panel_kept_both({ count: n, n: num(n) }),
			detail: where.join(' · ')
		};
	});

	/** An anime series: episodes for chapters, here and in DOWNLOAD (doc/ANIME.md). */
	const anime = $derived(kindFacts(series.kind).medium === 'video');
	/** A film's one cell, else an anime's or a show's, else a book's. */
	const filmed = $derived(
		film?.film ? filmAction(series.entries, film.facts?.runtime ?? null, Date.now()) : null
	);

	/** SHOW on a fold opens every season's line, and closes when the screen is left. */
	let seasonsOpen = $state(false);

	// ---- DOWNLOAD ------------------------------------------------
	/** DOWNLOAD's "?" sheet (doc/HELP.md). */
	let helpOpen = $state(false);
	// ---- the WORK row (W5) ---------------------------------------------------------------
	/** The WORK row's own sheet: OPEN, MOVE ↑ ↓, TAKE OUT. */
	let workSheet = $state(false);
	/** HIDE on a part asks first (W4). */
	let hiding = $state(false);
	let hidingKept = $state(false);
	let hideKeptForm = $state<HTMLFormElement | null>(null);
	/** The moment this Work was made, as the Work controls post it back. */
	const workMade = $derived(work?.createdAt ?? null);
	/**
	 * Whether `work.of` is the whole Work, as HIDE ALL n hides it. With reveal
	 * off it counts only the parts the viewer may see (`seriesWorkRow` reads
	 * `workParts(…, reveal)`), and `?/hideWork` hides the hidden parts too, so
	 * the sheet draws its words with no number ('Every part of the Work'), as
	 * the bulk bar's does: a number there would say less than HIDE ALL does,
	 * and an honest one would tell that hidden parts exist.
	 */
	const wholeKnown = $derived(page.data.reveal === true);
	/**
	 * Whether an answer refused because this screen's Work has moved on since
	 * it was drawn -- ended, or its id given to another (`StaleWorkError`).
	 * SvelteKit's `update()` applies the action's `form` on a failure; it
	 * re-reads the page only on a success, so a route that keeps drawing the
	 * Work it read must invalidate here.
	 */
	function staleWork(result: ActionResult): boolean {
		return (
			result.type === 'failure' &&
			(result.data as Record<string, unknown> | undefined)?.stale === true
		);
	}
	/**
	 * `use:enhance` for the WORK row sheet's MOVE and TAKE OUT: other answers
	 * behave as before; a stale refusal closes the sheet and reads the page
	 * again, so the band says LOOK AGAIN over the Work the series is in now and
	 * the next press posts that Work's moment.
	 */
	const workAfter =
		(close: boolean): SubmitFunction =>
		() =>
		async ({ result, update }) => {
			// On a success `update()` re-reads the page already (SvelteKit's
			// fallback); on a failure it only applies the action's `form`.
			await update();
			// Re-read before closing: a sheet re-opened while the read is still
			// out would be drawn on the old Work's moment, and refused again.
			if (staleWork(result)) await invalidateAll();
			if (close || staleWork(result)) workSheet = false;
		};
	/**
	 * `replacing` for the two UNHIDE forms, plus a read of the page on a stale
	 * refusal: the Work the screen drew is gone or its id names another,
	 * so the band must be drawn over the Work there is now.
	 */
	/**
	 * HIDE's answer: as `replacing`, and a library band still naming this
	 * series stops naming it (doc/WAITING.md, "Writes that fail").
	 */
	const hid: SubmitFunction = ({ controller }) => {
		// The same form UNHIDEs a hidden series, which must not take a name away.
		const hiding = !series.hidden;
		const id = series.id;
		const entries = series.entries.map((e) => e.id);
		// Taken now, as `rate`'s: the facts and the address are the tap's series.
		const asked = facts();
		const url = `${actionBase}?/hide`;
		const settle = hiding ? formSave(`hide:${id}`, controller) : null;
		const shown = stillShown(navigating);
		return async ({ result, update }) => {
			const saved = settle ? await settle(result, url, { on: '1' }, asked) : false;
			if (saved === 'queued') {
				// Waits on the device (doc/OFFLINE.md, "Saves on it"), and the
				// device takes the series off now: its kept copies go, and the
				// screen leaves as a hidden series' does with reveal off.
				// The device takes it off wherever the reader is now; only a
				// screen still shown leaves (it can be ANSWER_MS after the tap).
				await forget({ series: [id], entries });
				saves.unname([id]);
				onhidden?.(id);
				if (shown()) await goto(resolve('/'));
				return;
			}
			if (hiding && (result.type === 'success' || result.type === 'redirect')) {
				saves.unname([id]);
				onhidden?.(id);
			}
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (settle && !shown()) return;
			await settleReplacing({ result, update });
		};
	};
	const replacingStale: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await settleReplacing({ result, update });
			if (staleWork(result)) await invalidateAll();
		};
	/** HIDE ALL n's band, worded from the count (`wholeBand`); TAKE OUT has its own words. */
	const hiddenBand = $derived(
		hideFacts && hideFacts.whole.length > 0
			? wholeBand('HIDDEN', {
					ids: hideFacts.hidden,
					whole: hideFacts.whole,
					works: hideFacts.works
				})
			: null
	);
	/** This part is done, so CONTINUE goes quiet and the run's next is the accent (Work-Row B3). */
	const quiet = $derived(
		!outline && ((!!work && partDone(work.state)) || (filmed?.quiet ?? false))
	);
	/**
	 * The WORK row's second line, in two pieces so its title stays in ink:
	 * `PART 2 OF 3 · NEXT · ` + the neighbouring part, or `... · YOU'RE IN ` +
	 * the part the run has moved into (`workRowLine` decides which).
	 */
	const workLine = $derived.by(() => {
		if (!work) return { lead: '', ink: '' };
		const place = partWords(work.part, work.of, work.partial);
		if (work.youAreIn)
			return {
				lead: `${place} · ${m.series_panel_youre_in()} `,
				ink: work.youAreIn.toUpperCase()
			};
		if (work.nextTitle)
			return { lead: `${place} · ${m.series_panel_next()} · `, ink: work.nextTitle.toUpperCase() };
		return { lead: place, ink: '' };
	});
	const dlStates = $derived(
		downloads?.kind === 'ok'
			? new Map(Object.entries(downloads.states).map(([k, v]) => [Number(k), v as DownloadState]))
			: null
	);
	const seriesDl = $derived(
		dlStates
			? downloadRow(
					series.entries,
					{ kind: 'ok', states: dlStates },
					offline.online,
					clock,
					downloads?.kind === 'ok' ? downloads.follow : null,
					(at) => {
						const a = ago(at, Date.now());
						return a ? m.series_panel_ago({ when: a }) : m.links_when_just_now();
					},
					anime ? EPISODES : undefined,
					downloads?.kind === 'ok' && downloads.refreshable,
					__WEB_EDITION__
				)
			: downloads?.kind === 'down'
				? downloadRow(
						series.entries,
						downloads,
						offline.online,
						clock,
						null,
						clock,
						anime ? EPISODES : undefined,
						false,
						__WEB_EDITION__
					)
				: null
	);
	const dlFile = $derived(dlStates ? fileQueueMeta(downloadCounts(series.entries, dlStates)) : []);
	/**
	 * A film's DOWNLOAD row: one file, so where that file is
	 * and one cell; no NEXT 10, ALL, REFRESH or FOLLOW. The quality is said once
	 * the file is here, as its size is.
	 */
	const filmDl = $derived.by((): DownloadRow | null => {
		if (!film?.film || !dlStates) return null;
		const e = series.entries[0];
		if (!e) return null;
		const st = dlStates.get(e.id);
		const f: FilmFile =
			!st || st.kind === 'none'
				? { state: 'none', bytes: null, height: null }
				: st.kind === 'have' || st.kind === 'importing'
					? { state: 'here', bytes: e.bytes, height: null }
					: st.kind === 'queued'
						? { state: 'queued', ahead: null, bytes: null }
						: st.kind === 'downloading'
							? { state: 'downloading', done: st.fraction, bytes: null, leftS: null }
							: { state: 'failed', why: m.series_panel_last_try_failed() };
		const r = filmDownloadRow(f);
		const which = f.state === 'none' ? 'next' : f.state === 'failed' ? 'retry' : 'cancel';
		return {
			a: r.title,
			b: r.meta,
			cells: r.cell ? [{ label: r.cell, which, acc: false, dim: !offline.online }] : []
		};
	});
	/**
	 * A film's or a show's watch in the local log's words, for LISTS' LIST line:
	 * `WATCHED 3 NOV`, `EP. 6 OF 16`, `NOT WATCHED`.
	 */
	const watchWords = $derived.by(() => {
		if (filmed) return filmed.quiet ? filmed.meta : m.series_panel_not_watched();
		const seen = series.entries.filter((e) => e.readAt !== null).length;
		return seen
			? m.start_where_episode({ i: num(seen), total: num(series.entries.length) })
			: m.series_panel_not_watched();
	});
	/** The offer NOT THIS just declined, for its band's UNDO. */
	let declined = $state<string | null>(null);
	/**
	 * Its catalogue's public score in that catalogue's words, or ''. An anime's is of the
	 * season LISTS speaks of, named where there is more than one.
	 */
	const publicScore = $derived.by(() => {
		const words = film ? tmdbScoreWords(film.facts) : (link?.linked?.publicScore ?? '');
		const of = words && seasons && seasons.length > 1 ? link?.season : null;
		return of ? m.series_panel_score_season({ score: words, n: num(of) }) : words;
	});
	/** A show's seasons from TMDB: the SEASONS row and SEASON N IS OUT. */
	const showView = $derived(film?.surround?.kind === 'seasons' ? film.surround.view : null);
	/** FIND for a show's missing season: the screen's own source searched for the show's name. */
	const showFind = $derived(
		showView && tagSource && film?.facts?.title
			? tagSearchHref(
					resolve('/browse/[source]', { source: tagSource.id }),
					[],
					{ namespace: 'title', value: film.facts.title },
					resolve('/series/[id]', { id: String(series.id) })
				)
			: null
	);
	/** This edition downloads nothing of the series' family (doc/DOWNLOADS.md, "Where each edition downloads"). */
	const notHere = $derived(
		(downloads?.kind === 'ok' || downloads?.kind === 'down') && !!downloads.notHere
	);
	/**
	 * A merged show's DOWNLOAD, said per season: only while the engine answers
	 * and the screen is online, where the row's own second line has nothing
	 * else to explain (a dimmed cell's reason stays the row's).
	 */
	const showDl = $derived(
		show && downloads?.kind === 'ok' && offline.online ? showDownloadLines(series.entries) : null
	);
	/** The season being watched: its SOURCE tag is inverted. */
	const watchingSeason = $derived(show ? openSeason(series.entries) : null);
	/** The DOWNLOAD row as drawn: a film's one file, or the series'. */
	const dlRow = $derived.by((): DownloadRow | null => {
		const base = filmDl ?? seriesDl;
		const row = base && showDl ? { ...base, a: showDl.a, b: showDl.b ?? base.b } : base;
		if (!notHere || !row) return row;
		// This edition keeps none of them, so no cell of its row queues one.
		// REFRESH only asks the source; FOLLOW queues what arrives, so it can
		// be ended here and not begun.
		return {
			...row,
			cells: row.cells.filter((c) => c.which === 'refresh' || c.which === 'unfollow')
		};
	});
	/** The KIND row: the kind, its folder and how many files it holds. */
	const kindLine = $derived(
		film
			? kindRow({
					kind: film.film ? 'movie' : 'show',
					folder: film.folder,
					files: series.entries.filter((e) => e.available).length
				})
			: null
	);
	/**
	 * REFRESH asks the source while the request runs, so after its answer the
	 * screen reads again: the chapters it just added are in the list it drew.
	 * The band comes from the action's own data (the page's `form`).
	 */
	const refreshAfter: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update();
			if (result.type === 'success') await invalidateAll();
		};
	// No extension for its source (Bato.to, Hitomi): said once, on the FILE line.
	// It cannot say the tablet downloads it: a device's
	// Mihon downloads are not imported (doc/DOWNLOADS.md, "Limits").
	const elsewhere = $derived(
		downloads?.kind === 'elsewhere'
			? ` · ${m.series_panel_no_extension({ source: downloads.source.toUpperCase() })}`
			: ''
	);

	// ---- LISTS: LINK and TRACKING as one row, a line per list ------------------------
	const linkOff = $derived(offline.serverOut);
	/** EDIT's sheet, and the line it was opened from. */
	let trackingOpen = $state(false);
	let sheetAt = $state<SheetAt>({ list: 'anilist', season: null });
	const lists = $derived(
		outline
			? null
			: listsRow({
					seriesId: series.id,
					kind: series.kind,
					link,
					tmdb,
					watch: tmdb ? watchWords : undefined,
					tracking,
					ranobe,
					seasons,
					// NEVER TRACKED is the source's switch: the row says why, and
					// offers no send, instead of a line per list that would never move.
					neverTracked: !!tracking?.neverTracked,
					expanded: seasonsOpen,
					offline: linkOff,
					privacy: { reveal: page.data.reveal === true, incognito: page.data.incognito === true },
					now: Date.now(),
					linksHref: resolve('/links'),
					settingsHref: resolve('/settings'),
					// A STATUS tap the sheet lost says so on its season's line too.
					// Read here, inside the derived, with this series' id: the panel
					// is reused from one series to the next by in-page links.
					lost: (season) => saves.lost(saveKeys.tracking(series.id, season)),
					lostWord: lostWords()
				})
	);

	// ---- a folded book ---------------------------------------------------
	/** The edition it opens in: its title leads, READ opens it, its pages are the grid. */
	const opened = $derived(openingOf(editions));
	const opening = $derived(opened?.edition ?? null);
	const sameSize = $derived(
		!!editions &&
			editions.editions[0].size !== '' &&
			editions.editions.every((e) => e.size === editions.editions[0].size)
	);
	/** The language READ would open in without this book's own choice. */
	const defaultLanguage = $derived(
		editions
			? editions.editions.some((e) => e.language === editions.preferred)
				? editions.preferred
				: (editions.lastRead ?? editions.editions[0].language)
			: ''
	);
	const foldedOn = $derived(editions?.folded ? dayKey(editions.folded) : null);
	let unfolding = $state(false);
	const ocrRow = $derived(ocr ? ocrLines(ocr) : null);

	// Rating and FAV show their new value at once and save behind it. A save
	// that fails keeps the value, drawn dashed, with RETRY and PUT BACK in the
	// layout's band.
	// ---- DETAILS: the fold on a phone (a TV has MORE instead) ------------------------
	// Closed by default and remembered for the device, not the series
	// (`DETAILS_KEY`): wanting the settings showing is the user's habit. The
	// server draws it closed, so the first paint is never a flash of it open; a
	// device that remembers it open opens it once the page runs. Without
	// script the <noscript> rule below shows every row, as it always did.
	let detailsShown = $state(false);
	$effect(() => {
		try {
			detailsShown = detailsOpen(localStorage.getItem(DETAILS_KEY));
		} catch {
			detailsShown = false;
		}
	});
	function toggleDetails() {
		detailsShown = !detailsShown;
		try {
			if (detailsShown) localStorage.setItem(DETAILS_KEY, '1');
			else localStorage.removeItem(DETAILS_KEY);
		} catch {
			// Storage unavailable: the fold still holds for this visit.
		}
	}
	/** The direction row's words are series.ts' English (its labels are also its keys): drawn here in the reader's. */
	const DIRECTION_WORDS: Record<string, () => string> = {
		DIRECTION: m.series_panel_direction,
		LAYOUT: m.series_panel_layout,
		PAGED: m.series_panel_paged,
		SCROLL: m.series_panel_scroll,
		'↓ SCROLL': m.series_panel_scroll_down,
		'R→L': m.series_panel_rtl,
		'L→R': m.series_panel_ltr
	};
	const directionWord = (said: string): string => DIRECTION_WORDS[said]?.() ?? said;
	/** The names of the rows inside, in their order (the folded line's second line). */
	const detailsNames = $derived(
		[
			dlRow && m.not_yet_download(),
			editions && opening && m.edit_language(),
			!anime && directionWord(directionRowLabel(series.kind)),
			ocrRow && 'OCR',
			series.duplicates > 0 && series.scanlators.length > 1 && m.edit_scanlator(),
			lists && m.edit_lists(),
			link && m.links_row_cover(),
			move?.eligible && m.links_row_source(),
			m.browse_tags(),
			editions && opening ? m.series_panel_folded() : m.series_panel_file(),
			phone?.label
		].filter((n): n is string => !!n)
	);
	/** Work under way inside: a chapter downloading, else OCR running. */
	const detailsRunning = $derived.by((): DetailsRunning | null => {
		const unit = unitWord(kindUnit(series.kind).short);
		for (const e of series.entries) {
			const st = dlStates?.get(e.id);
			if (st?.kind === 'downloading')
				return {
					word: m.series_panel_downloading({ unit, number: formatNumber(e.number) }),
					fraction: st.fraction
				};
		}
		if (ocr?.running && ocrRow?.bar != null)
			return { word: `OCR ${ocrRow.a}`, fraction: ocrRow.bar };
		// The PHONE row copying, folded on a phone: its progress on the line and the bar.
		if (phone && phone.bar !== null)
			return { word: `${phone.label} · ${phone.text.toUpperCase()}`, fraction: phone.bar };
		return null;
	});
	const detailsState = $derived(
		detailsLine({
			names: detailsNames,
			marks: [...listsMarks(lists), ...sourceMark(move)],
			quiet: [
				downloads?.kind === 'ok' && downloads.follow.on
					? m.series_panel_following()
					: anime
						? ''
						: directionWord(
								directionOptions(series.kind).find((d) => d.value === direction)?.label ?? ''
							),
				sentWord(lists)
			],
			running: detailsRunning
		})
	);

	// MORE carries what the folded line told: a mark (something needs the
	// user) or running work draws on the header's cell and is in its name;
	// the quiet state (FOLLOWING, the direction, what was sent) is not, since
	// the rows inside say it and the block's FOLLOW says it too.
	$effect(() => {
		const loud = detailsState.ink || detailsState.bar !== null;
		onmore?.({
			label:
				loud && detailsState.state ? `${m.name_more()} · ${detailsState.state}` : m.name_more(),
			ink: detailsState.ink,
			bar: detailsState.bar
		});
	});

	const actionBase = $derived(resolve('/series/[id]', { id: String(series.id) }));
	const moveHref = $derived(resolve('/series/[id]/move', { id: String(series.id) }));
	/** "1 DEC": the last day MOVE BACK is offered. */
	const formerUntil = $derived(move?.former ? dateWords(move.former.until) : '');
	let ratingNow = $state<Rating | null>(null);
	let favNow = $state<boolean | null>(null);
	/**
	 * A value waiting on the device to be sent (doc/OFFLINE.md, "Saves on it"):
	 * drawn, dashed, after a reload or in another tab too, where the local
	 * values are gone.
	 */
	const ratingWaits = $derived(saves.waitingValue(`rating:${series.id}`));
	const favWaits = $derived(saves.waitingValue(`fav:${series.id}`));
	const rating = $derived(
		ratingNow ?? (ratingWaits ? (Number(ratingWaits.rating) as Rating) : series.rating)
	);
	const favourite = $derived(favNow ?? (favWaits ? favWaits.on === '1' : series.favourite));
	/** Who may leave a save waiting on this device: never a hidden series, reveal or incognito. */
	const facts = () => ({
		hidden: series.hidden,
		reveal: page.data.reveal === true,
		incognito: page.data.incognito === true
	});
	/**
	 * FAV and the rating save one at a time per series, the last tap winning
	 * (`serial-saves.ts`, doc/SERIES.md, "FAV and the rating"). The local
	 * value stands while any save of its field is pending or unsaved, so an
	 * earlier answer's reload, or one from elsewhere, never puts the stored
	 * value back over a newer tap. The queue is the app's, not this panel's, so
	 * a panel mounted again (out to the library and back) still waits.
	 */
	const turns = seriesSaves;
	$effect(() => {
		// The stored values moved (the save landed, or the page changed): drop the local ones.
		void series.rating;
		void series.favourite;
		const id = series.id;
		untrack(() => {
			if (!holds(`rating:${id}`)) ratingNow = null;
			if (!holds(`fav:${id}`)) favNow = null;
		});
	});
	/** The field's local value is still the user's word, not the stored one. */
	const holds = (key: string) => turns.pending(key) || saves.unsaved(key);
	/**
	 * Save one tap in its turn. A superseded save does nothing more; the newest
	 * reloads the page, or (when it fails) shows the band, naming the value
	 * stored now, reloaded first if an earlier tap of the burst was stored.
	 */
	async function saveInTurn(
		key: string,
		id: number,
		save: () => Promise<Saved>,
		failed: () => Omit<FailedSave, 'key' | 'retry'>,
		clear: () => void,
		stored: () => boolean
	) {
		/** Its band while it waits on the device: RETRY sends now, and its end lets go of the value. */
		const waiting = (): FailedSave => ({
			...failed(),
			key,
			waits: true,
			retry: () => saves.sendNow(key),
			done: clear
		});
		saves.clear(key);
		const turn = await turns.run(key, save);
		if (!turn.latest) return;
		// The reload is this turn's: the next tap's save waits for it to land.
		// `finally`, because the queue is the app's: a turn never settled
		// would hold the key for the whole session.
		try {
			if (turn.ok || turn.earlierStored) await invalidateAll();
		} finally {
			turns.settle(key);
		}
		// A newer tap came during the reload, or the screen is another series': theirs now.
		// Not `pending()`: that is true of an older turn still reloading too.
		if (turn.newer() || series.id !== id) return;
		if (turn.ok) return clear();
		// It waits on the device: the value stands, with its band, until it is sent.
		if (turn.queued) return saves.fail(waiting());
		// A failed save of the value already stored (FAV, then FAV again,
		// both lost) leaves nothing unsaved and no band to show.
		if (stored()) return clear();
		saves.fail({
			...failed(),
			key,
			// RETRY (and the nudge) wait their turn too; a tap meanwhile clears the band.
			retry: async () => {
				const again = await turns.run(key, save);
				if (again.queued && again.latest) {
					turns.settle(key);
					if (!again.newer() && series.id === id) saves.fail(waiting());
					return false;
				}
				if (!again.latest) return again.ok;
				try {
					if (again.ok) await invalidateAll();
				} finally {
					turns.settle(key);
				}
				if (again.ok && !again.newer() && series.id === id) clear();
				return again.ok;
			}
		});
	}
	function rate(n: Rating) {
		const id = series.id;
		const key = `rating:${id}`;
		// Taken now: a save that waits its turn must still post to this series.
		const url = `${actionBase}?/rate`;
		ratingNow = n;
		void saveInTurn(
			key,
			id,
			() => saveAction(key, url, { rating: String(n) }, facts()),
			() => ({
				what: m.library_rating_not_saved({ rating: String(n) }),
				putBackLabel: m.library_put_back_rating({ rating: String(series.rating) }),
				putBack: () => (ratingNow = null)
			}),
			() => (ratingNow = null),
			() => series.rating === n
		);
	}
	function toggleFav() {
		const on = !favourite;
		const id = series.id;
		const key = `fav:${id}`;
		const url = `${actionBase}?/favourite`;
		favNow = on;
		void saveInTurn(
			key,
			id,
			() => saveAction(key, url, { on: on ? '1' : '0' }, facts()),
			() => ({
				what: on ? m.library_fav_not_saved() : m.library_unfav_not_saved(),
				putBackLabel: series.favourite ? m.library_put_back_fav() : m.library_put_back_not_fav(),
				putBack: () => (favNow = null)
			}),
			() => (favNow = null),
			() => series.favourite === on
		);
	}
	const ratingUnsaved = $derived(saves.unsaved(`rating:${series.id}`));
	const favUnsaved = $derived(saves.unsaved(`fav:${series.id}`));
	/** The rating waits on the device to be sent: WAITING TO SEND, its blocks still drawn. */
	const ratingWaiting = $derived(ratingUnsaved && saves.waits(`rating:${series.id}`));

	// ---- the TV's block (doc/TV.md, "The series screen") ----------------------------
	// Under ▶ CONTINUE on a TV: RATING | FAV, then SHELVES | DOWNLOAD | FOLLOW,
	// the last three each opening a 420px panel drawn with the row's own
	// snippet. CSS decides where it is drawn; the other devices keep their rows.
	type TvPanel = 'shelves' | 'download' | 'follow';
	let tvPanel = $state<TvPanel | null>(null);
	/** What the panel draws: kept through its exit, so it does not empty as it leaves. */
	let shownPanel = $state<TvPanel>('shelves');
	/** The DOWNLOAD row's FOLLOW or FOLLOWING cell: the block's FOLLOW, read from the row, never the kind. */
	const followCell = $derived(
		dlRow?.cells.find((c) => c.which === 'follow' || c.which === 'unfollow') ?? null
	);
	/**
	 * A sheet opened from a row inside a TV panel (DOWNLOAD's ?, SHELVES' EDIT,
	 * a tag) opens over it, and BACK closes that one first, the focus going
	 * back to the row inside the panel (its scope's opener, doc/FOCUS.md "A
	 * scope is a stack"). Every `Sheet` closes on Escape from the window, so
	 * one BACK reaches both: the panel lets that one pass while another
	 * dialog is open over it, and closes on the next.
	 */
	function closeUnlessCovered(marker: string, close: () => void) {
		const mine = document.querySelector(`[data-tv-panel="${marker}"]`)?.closest('[role="dialog"]');
		const covered = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].some(
			(d) => d !== mine && !d.inert && d.getClientRects().length > 0
		);
		if (!covered) close();
	}
	function openPanel(which: TvPanel) {
		shownPanel = which;
		tvPanel = which;
	}
	/** Functions, not words: the language is the request's, read where the head is drawn. */
	const panelHead: Record<TvPanel, () => string> = {
		shelves: m.dupes_f_shelves,
		download: m.not_yet_download,
		follow: m.help_downloading_download_follow
	};

	/**
	 * The waiting rows' labels: the English names stay the keys of the outline's
	 * list, and each is drawn in the reader's language, the direction row's
	 * (`directionRowLabel`'s) too.
	 */
	const OUTLINE_LABELS: Record<string, () => string> = {
		SHELVES: m.dupes_f_shelves,
		TAGS: m.browse_tags,
		FILE: m.series_panel_file,
		DIRECTION: m.series_panel_direction,
		LAYOUT: m.series_panel_layout
	};
	const outlineLabel = (label: string): string => OUTLINE_LABELS[label]?.() ?? label;

	// An anime series' CONTINUE is its episode and the time left (doc/ANIME.md).
	const action = $derived(
		filmed ?? (anime ? animeContinue(series.entries) : continueAction(series))
	);
	const direction = $derived(effectiveDirection(series, series.kindDirection));
	/**
	 * The tags as drawn: the stored ones, less a removal waiting on the device,
	 * with an add waiting marked (`tagsShown`, the EDIT sheet's own reading).
	 */
	const shownTags = $derived(tagsShown(series.id, null, series.tags));
	const tags = $derived(tagGroups(shownTags));
	/**
	 * Which series has `+ N MORE` open. The id, not a flag: this component
	 * outlives a move from one series to another, and the next one's tags start
	 * folded. Both copies of TAGS read it, so a resize across the fold keeps it.
	 */
	let tagsOpenOn = $state<number | null>(null);
	const tagsOpen = $derived(tagsOpenOn === series.id);

	// ---- a tag searched for (doc/SERIES.md, the TAGS row) ------------------------------
	// Every value is a link to the library; with a source BROWSE can open, a tap
	// asks where to look instead (TagSheet), and without script the link stands.
	// IN <SOURCE> names the tag, not the answer: `tag-search` waits for the
	// source's filters and only then says where to go, so this screen asks the
	// source nothing, and the row is never a guess made before they came.
	/**
	 * Each group's tags as stored, in `tagGroups`' own order: a bare tag is
	 * grouped under `tag` but has no namespace, so a bare `Mecha` and a
	 * `tag:Mecha` are two values of one group, and each link is built from its
	 * own tag, never looked up by value, which would find the first for both
	 * and link to `?tag=Mecha`.
	 */
	const groupTags = $derived(
		(tagsOpen ? [...tags.groups, ...tags.rest] : tags.groups).map((g) => ({
			...g,
			tags: shownTags.filter((t) => (t.namespace || 'tag') === g.namespace)
		}))
	);
	/** The tag last tapped, kept while its sheet leaves so the head doesn't empty mid-motion. */
	let tagAsked = $state<{ namespace: string; value: string } | null>(null);
	let tagOpen = $state(false);
	const tagLibraryHref = (t: { namespace: string; value: string }) => tagHref(libraryTagKey(t));
	const tagSourceHref = $derived(
		tagSource && tagAsked
			? tagRouteHref(
					resolve('/series/[id]/tag-search', { id: String(series.id) }),
					tagAsked,
					page.url.pathname + page.url.search
				)
			: ''
	);
	function askTag(e: MouseEvent, t: { namespace: string; value: string }) {
		if (!tagSource) return;
		e.preventDefault();
		tagAsked = t;
		tagOpen = true;
	}
	/**
	 * DETAILS' shelves as drawn: the stored ones with each waiting on the device
	 * put on or taken off (`shelvesShown`, the chips' and the EDIT sheet's
	 * reading), a waiting one dashed as they draw it.
	 */
	const shelvesOn = $derived(shelvesShown(series.id, series.collections));
	const onShelves = $derived(
		shelves.filter((s) => s.kind === 'collection' && shelvesOn.has(Number(s.key.slice(2))))
	);
	// A novel without a cover image of its own is set in type, not striped.
	const noCover = $derived(kindFacts(series.kind).medium === 'text' && !series.cover);
	let aboutOpen = $state(false);
	/**
	 * ▶ CONTINUE, decided once with the header bar's ▶ (`continueCta`): a
	 * folded book opens its opening edition; the book it lands on being a
	 * server's in a format not read here yet, it names it and opens nothing, as
	 * its row does, rather than pass over it to a later book (NOT READ YET); a
	 * chapter with no file (after adding) is dimmed until it has one, as a row
	 * with no file doesn't open, unless it reads online, and an episode streams,
	 * so it plays either way ("Two kinds of have").
	 */
	const go = $derived(continueCta({ action, editions, outline, anime, readOnline, notYet, whole }));
	const notYetCta = $derived(go.dimmed === 'not-yet');
	const noFile = $derived(go.dimmed === 'no-file');
	/**
	 * Where the cover goes: the same place as ▶ CONTINUE, once it's known. A
	 * book sent whole goes to its download's page, which offers the download
	 * when no script runs; with one, `openWhole` starts it first.
	 */
	const resumeHref = $derived(
		go.opens === null
			? undefined
			: go.whole
				? resolve('/read/[entry]/download', { entry: String(go.opens) })
				: readHref(go.opens)
	);
	/**
	 * A plain press on a cell that opens a book sent whole: the page starts its
	 * download. Such a cell preloads nothing: a hover's preload of the
	 * download's page would be read before the download is asked for, and say
	 * it never started.
	 */
	function openWhole(e: MouseEvent) {
		if (!go.whole || go.opens === null || !onwhole) return;
		if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		onwhole(go.opens);
	}
</script>

<section class="panel" aria-label={m.downloads_preview_about_label()}>
	<div class="identity">
		<!-- The cover resumes, as ▶ CONTINUE does: the biggest thing on the screen is the way in.
		     A second way for the finger only: CONTINUE is the one a screen reader and Tab find. -->
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
		<svelte:element
			this={resumeHref ? 'a' : 'div'}
			href={resumeHref}
			onclick={openWhole}
			data-sveltekit-preload-data={go.whole ? 'off' : undefined}
			aria-hidden={resumeHref ? 'true' : undefined}
			tabindex={resumeHref ? -1 : undefined}
			class="cover"
			class:typeset={noCover}
			style:background={noCover
				? undefined
				: series.cover
					? `center / cover no-repeat url(${coverSrc(series.id, series.cover)}), ${coverPlaceholder(series.hue)}`
					: coverPlaceholder(series.hue)}
		>
			{#if noCover}
				<span class="nocover">{m.series_panel_no_cover()}</span>
				<span class="nocover-title">{series.title}</span>
			{/if}
			{#if series.hidden}<Badge tone="reveal" corner="top-left">{m.browse_hidden()}</Badge>{/if}
			{#if favourite}<Badge tone="accent" corner="top-right">{m.dupes_fav()}</Badge>{/if}
		</svelte:element>
		<div class="names">
			<div class="meta">
				{outline
					? kindName(series.kind)
					: editions
						? m.series_panel_languages({
								kind: kindName('doujin'),
								count: editions.editions.length,
								n: num(editions.editions.length)
							})
						: seriesMeta(series)}
			</div>
			<h1>{opening?.title || series.title}</h1>
			{#if outline}
				<div class="out-lines" aria-hidden="true">
					<i style:width="46%"></i><i style:width="62%"></i>
				</div>
			{:else if editions && opening}
				<!-- The other editions' titles, each with its language. -->
				{#each editions.editions.filter((e) => e !== opening) as e (e.entryId)}
					<div class="alt ed-alt"><span class="ed-code">{e.code}</span><span>{e.title}</span></div>
				{/each}
			{:else}
				{#each series.altTitles as alt (alt)}<div class="alt">{alt}</div>{/each}
			{/if}
			{#if film?.film && !outline}
				<!-- A film's line: TMDB's year and runtime, or the source's words with no link. -->
				<div class="count">
					{filmCountLine({
						tmdb: film.facts,
						source: series.tags.find((t) => t.namespace === 'source')?.value ?? series.source,
						files: series.entries.filter((e) => e.available).length || series.entries.length,
						genre: film.genre,
						watched: !!filmed?.quiet
					})}
				</div>
			{:else if anime && !outline && show}
				{@const c = seriesCountParts(series.entries)}
				<div class="count">
					<span class="ink">{c.size}</span>{c.watched ? ` · ${c.watched}` : ''}
				</div>
			{:else if anime && !outline}<div class="count">{seriesCountLine(series.entries)}</div>{/if}
			{#if !outline && publicScore}
				<!-- What everyone gives it (doc/RATINGS.md). A film's is in ABOUT, beside TMDB's
				     words, which a TV doesn't draw. -->
				<div class="count public" class:tv-only={film?.film}>{publicScore}</div>
			{/if}
			<!-- The time read, as a fact beside the read progress: the reading
			     log's, so it is only what was recorded, and nothing when none was. -->
			{#if !outline && readMs > 0}
				<div class="count readtime">
					{anime
						? m.series_panel_watched_for({ time: readTime(readMs) })
						: m.series_panel_read_for({ time: readTime(readMs) })}
				</div>
			{/if}
			<!-- On a TV the slider is the block's, under CONTINUE, so the identity
			     carries the rating as the tiles do: five read-only bars. -->
			<div class="tv-rb"><RatingBars value={rating} height={6} gap={3} /></div>
		</div>
	</div>

	<!-- RATING: the blocky slider, FAV at its end. On a TV it is drawn in the
	     block under CONTINUE instead (`.tv-block`), so this copy is hidden there:
	     two markups, each the screen's order, as DETAILS' groups are. -->
	<div class="rate-here">
		<RatingSlider
			value={rating}
			unsaved={ratingUnsaved}
			waits={ratingWaiting}
			height={64}
			phoneHeight={52}
			onchange={(n) => rate(n as Rating)}
			fav={{ on: favourite, onclick: toggleFav, unsaved: favUnsaved }}
		/>
	</div>

	<!-- ↓ from CONTINUE on a TV lands on the block's chosen half, not the first,
	     so the mark starts at the value (OK there rates nothing; ← → do). -->
	<!-- eslint-disable svelte/no-navigation-without-resolve -- readHref() resolves -->
	<a
		class="cta"
		class:nofile={noFile || notYetCta}
		class:quiet
		bind:this={cta}
		href={resumeHref}
		onclick={openWhole}
		data-sveltekit-preload-data={go.whole ? 'off' : undefined}
		aria-disabled={!resumeHref}
		data-focus-id="series-continue"
		data-focus-start="true"
		data-focus-down={rating > 0 ? '.tv-block .half[aria-pressed="true"]' : '.tv-block .half'}
	>
		<span
			>{quiet
				? `↺ ${filmed ? m.series_panel_watch_again() : m.series_panel_read_again()}`
				: `▶ ${go.label}`}</span
		>
		{#if filmed?.progress != null && !quiet}
			<!-- The film's only progress line: 3px of on-accent at the cell's foot. -->
			<i
				class="cta-line"
				aria-hidden="true"
				style:width="{Math.round(filmed.progress * 1000) / 10}%"
			></i>
		{/if}
		{#if outline}
			<i class="cta-out" aria-hidden="true"></i>
		{:else}
			<span class="cta-meta">
				{#if quiet}
					<span class="long">{action.meta}</span>
					<span class="short">{action.short || action.meta}</span>
				{:else if opening}
					<span class="long"
						>{opening.code} · {m.series_panel_pages({
							count: opening.pages,
							n: num(opening.pages)
						})}</span
					>
					<span class="short">{opening.code}</span>
				{:else}
					<span class="long"
						>{action.meta}{noFile ? ` · ${m.settings_not_downloaded()}` : ''}{notYetCta
							? ` · ${m.opds_not_read_yet()}`
							: ''}{kindFacts(series.kind).grouping === 'books' && cached > 0
							? ` · ↓ ${m.series_panel_cached()}`
							: ''}</span
					>
					<span class="short"
						>{noFile
							? m.series_panel_no_file()
							: notYetCta
								? m.opds_not_read_yet()
								: action.short || action.meta}</span
					>
				{/if}
			</span>
		{/if}
	</a>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->

	<!-- The TV's block (TV-Series): one closed box under CONTINUE, RATING | FAV,
	     then SHELVES | DOWNLOAD | FOLLOW, each of those opening a panel with
	     its row. Drawn on a TV only, after the slider above in the DOM, so the
	     other devices' first `.rs` is still theirs. A series with no DOWNLOAD
	     row, or no FOLLOW on it, draws that cell dim and inert, never missing.
	     In outline the rating and FAV are real (the tile knew them) and the
	     three panels wait, dim. -->
	<div class="tv-block" role="group" aria-label={m.series_panel_rating_actions()}>
		<!-- RATING's words are drawn by CSS from these attributes, not as text: the
		     block is in every device's DOM, and a second UNRATED or NOT SAVED
		     there, hidden, would be a second match for the slider's own words
		     (`getByText`, which counts hidden copies). The halves name the value
		     for a screen reader. -->
		<div class="tb-rate">
			<span
				class="tb-lab"
				class:alert={ratingUnsaved}
				aria-hidden="true"
				data-word={ratingWaiting
					? m.save_waiting_to_send()
					: ratingUnsaved
						? m.save_not_saved()
						: rating === 0
							? m.parts_unrated()
							: m.dupes_f_rating()}
				data-num={rating > 0 && (!ratingUnsaved || ratingWaiting) ? String(rating) : ''}
			></span>
			<RatingSlider
				value={rating}
				unsaved={ratingUnsaved}
				waits={ratingWaiting}
				label={null}
				height={56}
				phoneHeight={52}
				borderTop={false}
				borderBottom={false}
				onchange={(n) => rate(n as Rating)}
				fav={{ on: favourite, onclick: toggleFav, unsaved: favUnsaved }}
			/>
		</div>
		<button
			type="button"
			class="tb"
			data-tb="shelves"
			data-focus-mark="in"
			aria-haspopup="dialog"
			disabled={outline}
			onclick={() => openPanel('shelves')}>{m.dupes_f_shelves()}</button
		>
		<button
			type="button"
			class="tb"
			class:ring={ringDownload}
			data-tb="download"
			data-focus-mark="in"
			aria-haspopup="dialog"
			disabled={outline || !dlRow}
			onclick={() => openPanel('download')}>{m.not_yet_download()}</button
		>
		<button
			type="button"
			class="tb"
			data-tb="follow"
			data-focus-mark="in"
			aria-haspopup="dialog"
			disabled={outline || !followCell || followCell.dim}
			onclick={() => openPanel('follow')}
			>{followCell?.which === 'unfollow'
				? m.series_panel_follow_on()
				: m.help_downloading_download_follow()}</button
		>
	</div>

	{#if !outline && declined}
		<Band
			title={m.series_panel_not_this_again()}
			detail={declined.startsWith('season:')
				? m.series_panel_season_n({ n: declined.slice('season:'.length) })
				: declined}
			ondismiss={() => (declined = null)}
		>
			{#snippet action()}
				<form
					method="POST"
					action="?/undoDecline"
					use:enhance={() =>
						async ({ update }) => {
							declined = null;
							await update();
						}}
				>
					<input type="hidden" name="offer" value={declined} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if !outline && showView?.band}
		<!-- SEASON 4 IS OUT: MIGHT CONTINUE's band, under CONTINUE, on a
		     show's screen only. NOT THIS is kept, and no refresh asks it again. -->
		{@const offer = `season:${showView.band.season}`}
		<Band title={showView.band.title} detail={showView.band.meta}>
			{#snippet action()}
				{#if showFind}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- tagSearchHref resolves -->
					<a href={showFind}>{m.series_panel_find()}</a>
				{/if}
				<form
					method="POST"
					action="?/declineOffer"
					use:enhance={() =>
						async ({ update }) => {
							declined = offer;
							await update();
						}}
				>
					<input type="hidden" name="offer" value={offer} />
					<button type="submit">{m.offer_not_this()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}
	{#if !outline && takenOut}
		<Band
			title={takenOut.facts.ended
				? m.library_gone_ended({ name: takenOut.from.toUpperCase() })
				: m.series_panel_taken_out_of({ name: takenOut.from.toUpperCase() })}
			detail={takenOut.facts.ended ? m.library_gone_one_left() : m.series_panel_own_again_keeps()}
			ondismiss={dropAnswer}
		>
			{#snippet action()}
				<form method="POST" action="?/undoTakeOutWork" use:enhance>
					<input type="hidden" name="facts" value={JSON.stringify(takenOut.facts)} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if !outline && hideFacts}
		<!-- TAKE OUT's words say what happened: a part that was hidden
		     already is only taken out, and its UNDO only puts it back. -->
		<Band
			title={hiddenBand?.title ??
				(hideFacts.hidden.length > 0
					? m.library_gone_taken_out()
					: m.series_panel_taken_out_already())}
			detail={hiddenBand?.detail ??
				(hideFacts.hidden.length > 0
					? m.series_panel_own_again_shown()
					: m.series_panel_own_again_back())}
			ondismiss={dropAnswer}
		>
			{#snippet action()}
				<form method="POST" action="?/undoHide" use:enhance>
					<input type="hidden" name="facts" value={JSON.stringify(hideFacts)} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}

	{#if !outline && work}
		{#if work.accent && work.nextPart}
			<!-- Read through (or caught up while the next part has something): one accent
			     on the screen, and it is the run's. A tap opens the next part's CH. 1. -->
			{@const next = work.nextPart}
			{@const opens = !!next.entry && (next.entry.available || next.entry.online)}
			<svelte:element
				this={opens ? 'a' : 'div'}
				class="prow next"
				class:off={!opens}
				href={opens && next.entry ? readHref(next.entry.id) : undefined}
				aria-disabled={opens ? undefined : 'true'}
			>
				<div class="label">{m.series_panel_next()}</div>
				<div class="lk">
					<div class="lk-a">{next.title}</div>
					<div class="lk-b">
						{m.series_panel_next_in({
							name: work.name.toUpperCase(),
							part: num(work.part + 1),
							n: num(next.entries),
							unit: unitWord(unitLabel(next.kind))
						})}
					</div>
				</div>
				<div class="lc next-cell">
					{opens && next.entry
						? `▶ ${unitWord(unitLabel(next.kind))}. ${next.entry.number}`
						: m.settings_not_downloaded()}
				</div>
			</svelte:element>
		{:else}
			<div class="prow work-row">
				<div class="label">{m.library_group_work()}</div>
				<!-- A long press (or MENU, or a held OK) opens its sheet; a tap opens the Work. -->
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() builds the Work's URL -->
				<a
					class="lk"
					href={resolve('/work/[id]', { id: String(work.id) })}
					use:longpress={() => (workSheet = true)}
				>
					<span class="lk-a">{work.name}</span>
					<span class="lk-b"
						>{workLine.lead}{#if workLine.ink}<span class="ink">{workLine.ink}</span>{/if}</span
					>
				</a>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- seriesHref() resolves -->
				{#if work.prev}
					<a
						class="pn"
						href={seriesHref(work.prev.seriesId, `work:${work.id}`)}
						aria-label={m.series_panel_part_label({
							part: num(work.part - 1),
							title: work.prev.title
						})}>←</a
					>
				{:else}
					<span class="pn off" aria-hidden="true">←</span>
				{/if}
				{#if work.next}
					<a
						class="pn"
						href={seriesHref(work.next.seriesId, `work:${work.id}`)}
						aria-label={m.series_panel_part_label({
							part: num(work.part + 1),
							title: work.next.title
						})}>→</a
					>
				{:else}
					<span class="pn off" aria-hidden="true">→</span>
				{/if}
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{/if}
	{/if}

	<!-- DETAILS (doc/SERIES.md, "DETAILS"):
	     on a phone the rows a visit rarely touches fold behind one line. A TV
	     takes the fold's order for what stays in the column (the bands and
	     HIGHLIGHTS), and draws neither the line nor the rows in place: they are
	     in MORE's panel, from the same snippets (the TV query at the end).
	     The screen's order is the markup's where nothing folds, and the fold's
	     where it applies, so Tab and a screen reader read what is drawn. The four
	     groups the two orders place differently (the bands, SHELVES, ABOUT and
	     TAGS) are drawn twice, one copy for each order
	     (`fold-only`, `screen-only`), and CSS shows one: no script, so the
	     first paint is right, and `display: none` takes the other out of Tab, the
	     focus layer and the screen reader. Neither copy holds an id, a `bind:this`
	     or a focus scope, and their state is this component's. -->
	<div class="o o2 fold-only">{@render bandsGroup(true)}</div>

	{#if !outline}
		<div class="o o4 fold-only">{@render shelvesGroup()}</div>
		{#if series.description}
			<div class="o o6 fold-only">{@render aboutGroup()}</div>
		{/if}
		{#if highlights}
			<!-- HIGHLIGHTS on the phone and the TV: after ABOUT, above the
			     DETAILS fold (on a TV, under the block). The tablet's and the
			     desktop's is after LISTS (below). -->
			{@render highlightsRow('hl-fold')}
		{/if}
		{@render detailsLineCell()}
	{/if}

	<div class="details" class:open={detailsShown} id="series-details" data-details>
		<div class="o o1">
			{#if !outline && dlRow}{@render dlGroup(dlRow)}{/if}
		</div>
		{#if !outline}
			<!-- ABOUT and TAGS under REFRESH and FOLLOW where nothing folds. -->
			{#if series.description}
				<div class="o o6 screen-only">{@render aboutGroup()}</div>
			{/if}
			<div class="o o8 screen-only">{@render tagsGroup()}</div>
		{/if}
		<div class="o o2 screen-only">{@render bandsGroup(false)}</div>
		<div class="o o3">
			{@render o3Rows()}
		</div>
		{#if !outline}
			<div class="o o4 screen-only">{@render shelvesGroup()}</div>
			<div class="o o5">
				{@render o5Rows()}
			</div>
			<!-- TAGS inside DETAILS, where it stays on a phone (a TV's is in MORE). -->
			<div class="o o8 fold-only">{@render tagsGroup()}</div>
			<div class="o o7">
				{@render o7Rows()}
			</div>
		{/if}
	</div>
</section>

<!-- The TV block's panels (TV-Series): SHELVES, DOWNLOAD and FOLLOW, each a
     420px panel holding its row, drawn from the row's own snippet. Out of
     `.panel`, so the panel's right edge keeps the screen's 48px margin; the
     rows inside pad as the column's do (`.tvp`). Mounted only while open
     (`Sheet`), so the TV never holds two live copies of a form. Before every
     other sheet here, so one opened from a row inside is drawn over it. -->
<Sheet
	open={tvPanel !== null}
	onclose={() => closeUnlessCovered(shownPanel, () => (tvPanel = null))}
	label={panelHead[tvPanel ?? shownPanel]()}
>
	<div class="tvp" data-tv-panel={shownPanel}>
		<div class="sh-head">
			<div class="sh-title">
				<div class="t">{panelHead[shownPanel]()}</div>
				<div class="s">{series.title}</div>
			</div>
		</div>
		{#if shownPanel === 'shelves'}
			{@render shelvesGroup()}
		{:else if shownPanel === 'download' && dlRow}
			{@render dlGroup(dlRow)}
		{:else if shownPanel === 'follow' && dlRow && followCell}
			{@render followGroup(dlRow, followCell)}
		{/if}
	</div>
</Sheet>

<!-- MORE (TV-Series' bar): on a TV the rows DETAILS folds elsewhere, but
     DOWNLOAD (the block's panel), and ABOUT first, in a 420px panel opened
     from the header's MORE (`bind:moreOpen`). The same snippets as the rows
     in place, mounted only while it is open; never remembered (a sheet is
     not), so it opens closed after every load. -->
<Sheet
	open={moreOpen}
	onclose={() => closeUnlessCovered('more', () => (moreOpen = false))}
	label={m.name_more()}
>
	<div class="tvp" data-tv-panel="more">
		<div class="sh-head">
			<div class="sh-title">
				<div class="t">{m.name_more()}</div>
				<div class="s">{series.title}</div>
			</div>
		</div>
		{#if !outline}
			{#if series.description}{@render aboutGroup()}{/if}
			{@render o3Rows()}
			{@render o5Rows()}
			{@render tagsGroup()}
			{@render o7Rows()}
		{/if}
	</div>
</Sheet>

<!-- LISTS' EDIT sheet, once, for the row in place and the one in MORE. -->
{#if !outline && lists}
	<TrackingSheet
		open={trackingOpen}
		at={sheetAt}
		{tracking}
		{link}
		{ranobe}
		kind={link?.linked?.kind ?? series.kind}
		{seasons}
		seriesId={series.id}
		linksHref={resolve('/links')}
		offline={linkOff}
		{facts}
		onclose={() => (trackingOpen = false)}
	/>
{/if}

{#snippet o3Rows()}
	<!-- LANGUAGE to SCANLATOR (o3): in place, and in MORE's panel on a TV. -->
	{#if !outline && editions && opening}
		<!-- LANGUAGE: which edition it opens in. The default language clears the book's own choice. -->
		<form method="POST" action="?/language" use:enhance class="row">
			<div class="label">{m.edit_language()}</div>
			<div class="seg">
				{#each editions.editions as e (e.entryId)}
					<button
						type="submit"
						name="language"
						value={e.language === defaultLanguage ? '' : e.language}
						class:on={e === opening}
						aria-pressed={e === opening}
						><span class="lg-long">{e.code} · {langName(e.language)}</span><span class="lg-short"
							>{e.code}</span
						></button
					>
				{/each}
			</div>
		</form>
		{#if editions.own && editions.own !== defaultLanguage}
			<form method="POST" action="?/language" use:enhance class="row panel-row override">
				<div class="ov">
					{m.series_panel_opens_in({
						lang: langName(editions.own),
						others: langName(editions.preferred)
					})}
				</div>
				<button type="submit" name="language" value="" class="edit">{m.settings_reset()}</button>
			</form>
		{/if}
	{/if}

	<!-- KIND: in DIRECTION's slot, which a video has no use for.
	     CHANGE opens the switch's sheet, which moves the file. -->
	{#if !outline && kindLine && onkind}
		<div class="row link-row kind-row">
			<div class="label">{m.edit_fact_kind()}</div>
			<div class="lk">
				<div class="lk-a">{kindLine.title}</div>
				<div class="lk-b">{kindLine.meta}</div>
			</div>
			<!-- One cell at the row's end on every device, as SHELVES' EDIT. -->
			<button type="button" class="edit" disabled={offline.serverOut} onclick={onkind}
				>{m.folder_change()}</button
			>
		</div>
	{/if}
	<!-- A video has no reading direction: an anime series has no such row. -->
	{#if !outline && !anime}
		<form method="POST" action="?/direction" use:enhance class="row">
			<div class="label">{directionWord(directionRowLabel(series.kind))}</div>
			<div class="seg">
				{#each directionOptions(series.kind) as d (d.value)}
					<button
						type="submit"
						name="direction"
						value={d.value}
						class:on={d.value === direction}
						aria-pressed={d.value === direction}>{directionWord(d.label)}</button
					>
				{/each}
			</div>
		</form>
	{/if}
	{#if !outline}
		{#if ocrRow}
			<!-- Japanese (doc/JAPANESE.md): how far OCR has read it, on the panel ground. -->
			<form method="POST" action="?/ocr" use:enhance class="row panel-row ocr-row">
				<div class="label">OCR</div>
				<div class="ocr">
					<div class="oa">{ocrRow.a}</div>
					{#if ocrRow.bar !== null}
						<div class="obar"><div style:width="{ocrRow.bar * 100}%"></div></div>
					{/if}
					{#if ocrRow.b}<div class="ob">{ocrRow.b}</div>{/if}
					{#if ocr && ocr.notText > 0}
						<div class="ob">
							{m.series_panel_not_text({ count: ocr.notText, n: num(ocr.notText) })}
						</div>
					{/if}
				</div>
				{#if ocrRow.offer}<button type="submit" class="edit">OCR</button>{/if}
				{#if ocr && ocr.notText > 0}
					<!-- NOT TEXT is kept, not deleted: this puts every such block back. -->
					<button type="submit" class="edit" formaction="?/restoreText"
						>{m.series_panel_restore()}</button
					>
				{/if}
			</form>
			{#if ocr?.reads && words && (words.toReview > 0 || words.sent > 0)}
				<div class="row panel-row">
					<div class="label">{m.series_panel_words()}</div>
					<div class="wcount">
						<span>{m.series_panel_to_review({ n: num(words.toReview) })}</span><span class="ws"
							>{m.series_panel_sent({ n: num(words.sent) })}</span
						>
					</div>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
					<a class="edit" href="{resolve('/words')}?series={series.id}">{m.library_review()}</a>
				</div>
			{/if}
		{/if}

		{#if series.duplicates > 0 && series.scanlators.length > 1}
			<!-- One chapter, several scanlators (doc/DUPLICATE-CHAPTERS.md): whose copy the list shows. -->
			<form method="POST" action="?/scanlator" use:enhance class="row top">
				<div class="label">{m.edit_scanlator()}</div>
				<div class="picks">
					<button
						type="submit"
						name="scanlator"
						value=""
						class:on={series.scanlator === null}
						aria-pressed={series.scanlator === null}>{m.settings_opt_auto()}</button
					>
					{#each series.scanlators as s (s.name)}
						<button
							type="submit"
							name="scanlator"
							value={s.name}
							class:on={series.scanlator === s.name}
							aria-pressed={series.scanlator === s.name}>{s.name} · {s.count}</button
						>
					{/each}
					<span class="none"
						>{m.series_panel_duplicates_hidden({
							count: series.duplicates,
							n: num(series.duplicates)
						})}</span
					>
				</div>
			</form>
		{/if}
	{/if}
{/snippet}

{#snippet o5Rows()}
	<!-- LISTS to SOURCE (o5): in place, and in MORE's panel on a TV. -->
	<!-- LISTS (doc/SERIES.md): LINK and TRACKING as one row, a line per
			     list, each with its entry, its list's word and its cells. EDIT opens the
			     sheet on that line's entry and season. COVER stays its own row. -->
	{#if lists}
		<ListsRow
			{lists}
			onedit={(at) => {
				sheetAt = at;
				trackingOpen = true;
			}}
			onexpand={() => (seasonsOpen = !seasonsOpen)}
		/>
	{/if}
	{#if showView}
		<!-- SEASONS: under LISTS on a show TMDB knows. No key, no row. -->
		<div class="row link-row seasons-row">
			<div class="label">{m.library_group_noun_seasons()}</div>
			<div class="lk">
				<div class="lk-a">{showView.row.title}</div>
				<div class="lk-b">{showView.row.meta}</div>
			</div>
			{#if showView.row.findRest && showFind}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- tagSearchHref resolves -->
				<a class="edit" href={showFind}>{m.series_panel_find_rest()}</a>
			{/if}
		</div>
	{/if}
	{#if highlights}
		<!-- HIGHLIGHTS where nothing folds (Series S2): after LISTS, in the
		     o5 group, so `order` keeps it there. The phone's is after ABOUT. -->
		{@render highlightsRow('hl-wide')}
	{/if}
	{#if link}
		<div class="row cover-row">
			<div class="label">{m.links_row_cover()}</div>
			<div class="cv">
				<div class="cv-a">{link.cover.a}</div>
				{#if link.cover.b}<div>{link.cover.b}</div>{/if}
			</div>
		</div>
	{/if}

	{#if !outline && move?.eligible}
		<!-- SOURCE (doc/MOVE.md; Migrate-Start): where the series comes from, its
	     trouble in ink, and the way to another source. Rare enough to sit
	     away from CONTINUE, next to FILE. -->
		{#snippet sourceCells()}
			{#if move.former}
				<form method="POST" action="?/moveBack" use:enhance class="lc-form">
					<button type="submit" class="lc" data-focus-mark="in">{m.series_panel_move_back()}</button
					>
				</form>
			{/if}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
			<a class="lc" href={moveHref} data-focus-mark="in">{m.series_panel_move()}</a>
		{/snippet}
		{#if show}
			<!-- A merged show: a line a season, in LISTS' line idiom, the season being
			     watched inverted, and MOVE → moving that season alone (doc/MOVE.md,
			     "A season with a source of its own"). -->
			<div class="row source-row show-sources">
				<div class="label top">{m.links_row_source()}</div>
				<div class="lines">
					{#each show as l (l.number)}
						<div class="ln" data-season={l.number}>
							<span class="tg" class:now={l.number === watchingSeason}
								>{seasonCellTag(l.number)}</span
							>
							<span class="tx">
								<span class="a">{l.source}</span>
								<span class="b"
									>{#if l.followed}<span class="ink">{m.series_panel_followed()}</span
										>{/if}{l.followed ? ` · ${listedWords(l)}` : listedWords(l)}</span
								>
							</span>
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
							<a
								class="c"
								href="{moveHref}?season={l.number}"
								data-focus-mark="in"
								aria-label={m.series_panel_move_season({ n: num(l.number) })}
								>{m.series_panel_move()}</a
							>
						</div>
					{/each}
					{#if move.trouble}<div class="ln-note ink">{move.trouble}</div>{/if}
					{#if move.former}
						<div class="ln-note">
							{m.series_panel_was_until({ name: move.former.name.toUpperCase(), day: formerUntil })}
						</div>
						<form method="POST" action="?/moveBack" use:enhance class="lc-form">
							<button type="submit" class="lc" data-focus-mark="in"
								>{m.series_panel_move_back()}</button
							>
						</form>
					{/if}
				</div>
			</div>
		{:else}
			<div class="row link-row source-row">
				<div class="label">{m.links_row_source()}</div>
				<div class="lk">
					<div class="lk-a">{move.source}</div>
					<div class="lk-b" class:ink={!!move.trouble}>{move.trouble ?? move.meta}</div>
					{#if move.former}
						<div class="lk-b">
							{m.series_panel_was_until({ name: move.former.name.toUpperCase(), day: formerUntil })}
						</div>
					{/if}
				</div>
				<div class="lcs inline">{@render sourceCells()}</div>
			</div>
			<div class="lcs stack">{@render sourceCells()}</div>
		{/if}
	{/if}
{/snippet}

{#snippet o7Rows()}
	<!-- EDITIONS, FILE or FOLDED and PHONE (o7): in place, and in MORE's panel on a TV. -->
	{#if editions && opening}
		<!-- EDITIONS: each language's copy, what only it has, and where it is. -->
		<div class="row top">
			<div class="label">{m.series_panel_editions()}</div>
			<div class="eds">
				{#each editions.editions as e (e.entryId)}
					<div class="ed">
						<div class="ed-cell" class:on={e === opening}>{e.code}</div>
						<div class="ed-text">
							<div class="ed-line">
								{[
									e.site.toUpperCase(),
									m.series_panel_pages({ count: e.pages, n: num(e.pages) }),
									sameSize ? '' : e.size
								]
									.filter(Boolean)
									.join(' · ')}
							</div>
							<div class="ed-note" class:only={e.only.length > 0}>
								{e.only.length
									? m.series_panel_only_in({ pages: e.only.join(', '), code: e.code })
									: m.series_panel_every_page()}
							</div>
							<div class="path">{e.file}</div>
						</div>
					</div>
				{/each}
				{#if sameSize}<div class="ed-shared">
						{m.series_panel_every_edition({ size: editions.editions[0].size })}
					</div>{/if}
			</div>
		</div>
		<!-- Its cells follow LISTS' rule: two or more drop under the line in
	     equal columns where the panel is narrow, so the text keeps its width. -->
		<div class="row file-row many">
			<div class="label">{m.series_panel_folded()}</div>
			<div class="file">{foldedOn ? `${foldedOn} · ` : ''}{m.series_panel_from_review()}</div>
			<div class="cells">
				<button type="button" class="edit" onclick={() => (unfolding = true)}
					>{m.unfold_go()}</button
				>
				{#if work && !series.hidden}
					<!-- A Work is hidden or shown whole (W4): on a part, HIDE asks. -->
					<button type="button" class="edit" onclick={() => (hiding = true)}
						>{m.library_sheet_hide()}</button
					>
				{:else if work && series.hidden}
					<!-- Showing one part would leave the Work half-hidden, so this shows it whole. -->
					<form method="POST" action="?/showWork" use:enhance={replacingStale} class="hide-form">
						<input type="hidden" name="made" value={work.createdAt} />
						<button type="submit" class="edit">{m.library_sheet_unhide()}</button>
					</form>
				{:else}
					{#if keptLine && !series.hidden}
						<!-- Kept chapters go with a HIDE, so it says so first (doc/OFFLINE.md). -->
						<button type="button" class="edit" data-hide-kept onclick={() => (hidingKept = true)}
							>{m.library_sheet_hide()}</button
						>
					{:else}
						<form method="POST" action="?/hide" use:enhance={hid} class="hide-form">
							<input type="hidden" name="on" value={series.hidden ? '0' : '1'} />
							<button type="submit" class="edit"
								>{series.hidden ? m.library_sheet_unhide() : m.library_sheet_hide()}</button
							>
						</form>
					{/if}
				{/if}
			</div>
		</div>
	{:else}
		<!-- FILE: the text keeps the row's width; its cells drop under it in
	     equal columns where the panel is narrow (LISTS' rule, doc/SERIES.md). -->
		<div class="row file-row many">
			<div class="label">{m.series_panel_file()}</div>
			<div class="file">
				{#if series.path}<div class="path">{series.path}</div>{/if}
				<div class="file-meta">
					{fileMeta(series.entries, dlFile)}{kept > 0
						? ` · ↓ ${kept} ${m.keep_row_kept()}${cached > 0 ? ` · ${m.series_panel_cached_n({ n: num(cached) })}` : ''}`
						: kindFacts(series.kind).grouping !== 'books' && cached > 0
							? ` · ↓ ${m.series_panel_cached_n({ n: num(cached) })}`
							: ''}{elsewhere}
				</div>
			</div>
			<div class="cells">
				{#if merged || isBookSeries(series) || isVolumeSeries(series)}
					<!-- Every book (or volume) back out on its own; the series goes.
					     A merged show's seasons go back under their own ids. -->
					<form method="POST" action="?/ungroup" use:enhance={replacing} class="hide-form">
						<button type="submit" class="edit">{m.series_panel_ungroup()}</button>
					</form>
				{/if}
				{#if work && !series.hidden}
					<!-- A Work is hidden or shown whole (W4): on a part, HIDE asks. -->
					<button type="button" class="edit" onclick={() => (hiding = true)}
						>{m.library_sheet_hide()}</button
					>
				{:else if work && series.hidden}
					<!-- Showing one part would leave the Work half-hidden, so this shows it whole. -->
					<form method="POST" action="?/showWork" use:enhance={replacingStale} class="hide-form">
						<input type="hidden" name="made" value={work.createdAt} />
						<button type="submit" class="edit">{m.library_sheet_unhide()}</button>
					</form>
				{:else}
					{#if keptLine && !series.hidden}
						<!-- Kept chapters go with a HIDE, so it says so first (doc/OFFLINE.md). -->
						<button type="button" class="edit" data-hide-kept onclick={() => (hidingKept = true)}
							>{m.library_sheet_hide()}</button
						>
					{:else}
						<form method="POST" action="?/hide" use:enhance={hid} class="hide-form">
							<input type="hidden" name="on" value={series.hidden ? '0' : '1'} />
							<button type="submit" class="edit"
								>{series.hidden ? m.library_sheet_unhide() : m.library_sheet_hide()}</button
							>
						</form>
					{/if}
				{/if}
				<button type="button" class="edit" onclick={ondelete}>{m.library_bar_delete()}</button>
			</div>
		</div>
	{/if}
	{#if phone}
		<!-- PHONE (TABLET on a tablet): what is kept on this device, built
		     like FILE (doc/OFFLINE.md, "Kept on the phone"). -->
		<div class="row file-row many phone-row" data-phone-row>
			<div class="label">{phone.label}</div>
			<div class="file">
				<div class="file-meta" data-phone-text>{phone.text}</div>
				{#if phone.meta}<div data-phone-meta>{phone.meta}</div>{/if}
				{#if phone.bar !== null}
					<span class="phone-bar" aria-hidden="true"
						><span style:width="{Math.round(phone.bar * 100)}%"></span></span
					>
				{/if}
			</div>
			<div class="cells">
				{#each phone.cells as c (c.act)}
					<button
						type="button"
						class="edit"
						data-phone-act={c.act}
						disabled={c.dim}
						onclick={() => onphone?.(c.act)}
						>{c.label}{#if c.n}<span class="phone-n">{c.n}</span>{/if}</button
					>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet bandsGroup(folded: boolean)}
	{#if !outline && noVideo}
		<!-- NO VIDEO (doc/MOVE.md; Migrate-Start): the MIGHT BE ONE SERIES idiom,
		     under CONTINUE. NOT NOW hides it until a new failure. -->
		<section class="sugg" aria-label={m.series_panel_no_video()}>
			<div class="sugg-head">
				<span>{noVideo.title}</span>
				<span class="dim">{noVideo.detail}</span>
			</div>
			<div class="sugg-actions">
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
				<a href={moveHref} data-focus-mark="in">{m.series_panel_another_source()}</a>
				<form method="POST" action="?/dismissMove" use:enhance>
					<button type="submit" class="dim" data-focus-mark="in">{m.links_not_now()}</button>
				</form>
			</div>
		</section>
	{/if}

	{#if outline}
		<!-- The rows in the order the screen lands them: where nothing folds TAGS
		     comes first, above the direction row and SHELVES (its own copy is
		     under ABOUT); in the fold it comes after them. -->
		{#each folded ? [directionRowLabel(series.kind), 'SHELVES', 'TAGS', 'FILE'] : ['TAGS', directionRowLabel(series.kind), 'SHELVES', 'FILE'] as label, i (label)}
			<div class="row out-row" aria-hidden="true">
				<div class="label">{outlineLabel(label)}</div>
				<div class="out-lines"><i style:width={['34%', '52%', '74%', '60%'][i]}></i></div>
			</div>
		{/each}
	{:else if suggestion}
		<!-- MIGHT BE ONE SERIES: under CONTINUE, on this book's screen only. -->
		<section class="sugg" aria-label={m.series_panel_might_be_one()}>
			<div class="sugg-head">
				<span>{m.offer_might_be_one_series()}</span>
				<span class="dim"
					>{m.offer_suggestion_books({
						count: suggestion.books.length,
						n: num(suggestion.books.length)
					})} · {suggestionLabel(suggestion.books)}</span
				>
			</div>
			<div class="sugg-covers">
				{#each suggestion.books as b (b.seriesId)}
					<span
						class="sugg-cover"
						class:this={b.seriesId === series.id}
						style:background={b.cover
							? `center / cover no-repeat url(${coverSrc(b.seriesId, b.cover)}), ${coverPlaceholder(b.hue)}`
							: coverPlaceholder(b.hue)}
						title={b.title}
					></span>
				{/each}
			</div>
			<div class="sugg-actions">
				<button type="button" onclick={() => onreview?.()}>{m.library_review()}</button>
				<form method="POST" action="?/dismiss" use:enhance>
					{#each suggestion.books as b (b.seriesId)}<input
							type="hidden"
							name="series"
							value={b.seriesId}
						/>{/each}
					<button type="submit" class="dim">{m.offer_not_a_series()}</button>
				</form>
			</div>
		</section>
	{:else if dismissedKey}
		<Band title={m.offer_not_a_series_again()} ondismiss={dropAnswer}>
			{#snippet action()}
				<form method="POST" action="?/undoDismiss" use:enhance>
					<input type="hidden" name="key" value={dismissedKey} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}

	{#if !outline && workOffer}
		<!-- MIGHT CONTINUE (W7): under CONTINUE, on the
		     newcomer's own screen only. It offers; nothing joins without
		     REVIEW's sheet and its tap, and NOT THIS never asks again. -->
		<section
			class="sugg offer"
			aria-label={m.series_panel_might_continue({ name: workOffer.name })}
		>
			<div class="sugg-head offer-head">
				<span
					>{m.offer_might_continue({
						name: workOffer.name.toUpperCase(),
						part: workOffer.part
					})}</span
				>
				<span class="dim offer-why">{workOffer.reason}</span>
			</div>
			<div class="sugg-actions">
				<button type="button" onclick={() => onworkreview?.()}>{m.library_review()}</button>
				<form method="POST" action="?/dismissWorkOffer" use:enhance>
					<input type="hidden" name="key" value={workOffer.key} />
					<button type="submit" class="dim">{m.offer_not_this()}</button>
				</form>
			</div>
		</section>
	{:else if !outline && workOfferDismissed}
		<Band title={m.offer_not_this_again()} ondismiss={dropAnswer}>
			{#snippet action()}
				<form method="POST" action="?/undoWorkOffer" use:enhance>
					<input type="hidden" name="key" value={workOfferDismissed} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}

	{#if !outline && seasonOfferDismissed}
		<!-- Whenever NOT THIS was just pressed, a next show offered or not:
		     the reload can offer the next-ranked show at once, and its UNDO
		     must still be reachable. First, as it speaks of the answer given. -->
		<Band title={m.series_panel_not_this_again()} ondismiss={dropAnswer}>
			{#snippet action()}
				<form method="POST" action="?/undoSeasonOffer" use:enhance>
					<input type="hidden" name="seasonKey" value={seasonOfferDismissed} />
					<button type="submit">{m.many_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}
	{#if !outline && seasonOffer}
		<!-- MIGHT BE SEASON N (doc/WORKS.md, "A season added later"): MIGHT
		     CONTINUE's band, for a show. Nothing merges without the sheet's tap. -->
		<section
			class="sugg offer season-offer"
			aria-label={m.series_panel_might_be_season({ n: num(seasonOffer.season) })}
		>
			<div class="sugg-head offer-head">
				<span
					>{m.series_panel_season_offer({
						n: num(seasonOffer.season),
						name: seasonOffer.name.toUpperCase()
					})}</span
				>
				<span class="dim offer-why">{seasonOffer.reason}</span>
			</div>
			<div class="sugg-actions">
				<button type="button" onclick={() => onseasonreview?.()}
					>{m.series_panel_add_as_season({ n: num(seasonOffer.season) })}</button
				>
				<form method="POST" action="?/dismissSeasonOffer" use:enhance>
					<input type="hidden" name="seasonKey" value={seasonOffer.key} />
					<button type="submit" class="dim">{m.offer_not_this()}</button>
				</form>
			</div>
		</section>
	{/if}

	{#if !outline && keptBothNote}
		<!-- This KEEP BOTH is recorded; an earlier decision it carried out
		     first was not. Refused ones are back at the review, undecided;
		     failed ones (a bug or the disk) still wait. -->
		<div class="kept-both">
			<Band title={keptBothNote.title} detail={keptBothNote.detail}>
				{#snippet action()}
					<a href={resolve('/duplicates')}>{m.series_panel_see_duplicates()}</a>
				{/snippet}
			</Band>
		</div>
	{/if}
	{#if !outline && twin}
		<!-- Duplicate Books 1d: the group suggestion's treatment, for a twin. -->
		<div class="twin" role="status">
			<div class="tw-text">
				<div class="tw-title">{m.series_panel_same_book({ title: twin.title.toUpperCase() })}</div>
				<div class="tw-meta">
					{twin.conf === 'likely'
						? m.series_panel_likely()
						: twin.conf === 'maybe'
							? m.dupes_conf_maybe()
							: m.series_panel_other_language()} ·
					{twin.pages}
				</div>
			</div>
			<div class="tw-acts">
				<form method="POST" action="?/keepBoth" use:enhance>
					<input type="hidden" name="pair" value={twin.key} />
					<button type="submit">{m.dupes_keep_both()}</button>
				</form>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
				<a href="{resolve('/duplicates')}?pair={encodeURIComponent(twin.key)}"
					>{m.library_review()}</a
				>
			</div>
		</div>
	{/if}
{/snippet}

{#snippet dlGroup(row: DownloadRow)}
	{#if notHere}
		<NotYet
			what="download"
			label={m.not_yet_download()}
			line={m.not_yet_download_line()}
			sub={anime ? m.not_yet_nothing_kept() : m.not_yet_read_above()}
		/>
		{#if row.cells.length}
			<div class="row link-row dl-row">
				<div class="label">{anime ? m.links_row_episodes() : m.links_row_chapters()}</div>
				<div class="lk">
					<div class="lk-a">{m.series_panel_ask_source()}</div>
					{#if downloads?.kind === 'down'}<div class="lk-b">{row.b}</div>{/if}
				</div>
				<div class="lcs inline">{@render dlCells(row)}</div>
			</div>
			<div class="lcs stack">{@render dlCells(row)}</div>
		{/if}
	{:else}
		{@render queueRow(row)}
	{/if}
{/snippet}

{#snippet queueRow(row: DownloadRow)}
	<!-- DOWNLOAD: under CONTINUE, as LINK's shape. NEXT never asks; ALL opens its confirmation by URL. -->
	<div class="row link-row dl-row" class:solo={row.cells.length === 0} class:ring={ringDownload}>
		<!-- The "?" in the label (doc/HELP.md): 03 — FINDING AND DOWNLOADING, at ADD, DOWNLOAD, FOLLOW. -->
		<button
			type="button"
			class="label ask"
			aria-label={m.series_panel_help_downloading()}
			aria-expanded={helpOpen}
			onclick={() => (helpOpen = true)}>{m.not_yet_download()}<HelpMark /></button
		>
		<div class="lk">
			<div class="lk-a">{row.a}</div>
			<div class="lk-b">{row.b}</div>
		</div>
		{#if row.cells.length}<div class="lcs inline">{@render dlCells(row)}</div>{/if}
	</div>
	{#if row.cells.length}<div class="lcs stack">{@render dlCells(row)}</div>{/if}
{/snippet}

{#snippet dlCells(row: DownloadRow)}
	{#each row.cells as c (c.which)}
		{#if c.dim}
			<span class="lc dim" class:acc={c.acc} aria-disabled="true">{c.label}</span>
		{:else if c.which === 'follow' || c.which === 'unfollow'}
			<form method="POST" action="?/follow" use:enhance class="lc-form">
				<input type="hidden" name="on" value={c.which === 'follow' ? '1' : '0'} />
				<button type="submit" class="lc" class:acc={c.acc}>{c.label}</button>
			</form>
		{:else if c.which === 'refresh'}
			<!-- REFRESH asks the source once and downloads nothing: the band says what arrived. -->
			<form method="POST" action="?/refresh" use:enhance={refreshAfter} class="lc-form">
				<button type="submit" class="lc" class:acc={c.acc} disabled={c.dim}>{c.label}</button>
			</form>
		{:else if c.which === 'cancel' || c.which === 'retry'}
			<!-- A film's one file: out of the queue, or tried again. -->
			<form
				method="POST"
				action={c.which === 'cancel' ? '?/cancelDownload' : '?/retryDownload'}
				use:enhance
				class="lc-form"
			>
				<input type="hidden" name="entry" value={series.entries[0]?.id} />
				<button type="submit" class="lc" class:acc={c.acc}>{c.label}</button>
			</form>
		{:else if c.which === 'all'}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path -->
			<a class="lc" href={withParam(page.url, 'download', 'all')} data-sveltekit-noscroll
				>{c.label}</a
			>
		{:else}
			<form method="POST" action="?/download" use:enhance class="lc-form">
				<input type="hidden" name="which" value="next" />
				<button type="submit" class="lc" class:acc={c.acc}>{c.label}</button>
			</form>
		{/if}
	{/each}
{/snippet}

{#snippet followGroup(row: DownloadRow, cell: DownloadCell)}
	<!-- The TV's FOLLOW panel: the DOWNLOAD row's state line and its FOLLOW or
	     FOLLOWING cell, drawn as that row is (dlCells' form, one cell). -->
	{#snippet followCellForm()}
		<form method="POST" action="?/follow" use:enhance class="lc-form">
			<input type="hidden" name="on" value={cell.which === 'follow' ? '1' : '0'} />
			<button type="submit" class="lc" class:acc={cell.acc}>{cell.label}</button>
		</form>
	{/snippet}
	<div class="row link-row dl-row follow-row">
		<div class="label">{m.help_downloading_download_follow()}</div>
		<div class="lk">
			<div class="lk-a">{row.a}</div>
			<div class="lk-b">{row.b}</div>
		</div>
		<div class="lcs inline">{@render followCellForm()}</div>
	</div>
	<div class="lcs stack">{@render followCellForm()}</div>
{/snippet}

{#snippet shelvesGroup()}
	<div class="row">
		<div class="label">{m.dupes_f_shelves()}</div>
		<div class="chips">
			{#each onShelves as s (s.key)}<span
					class="chip"
					class:waits={saves.waiting.has(saveKeys.shelf(series.id, s.key.slice(2)))}>{s.name}</span
				>{/each}
			{#if onShelves.length === 0}<span class="none">{m.series_panel_no_shelf()}</span>{/if}
		</div>
		<button type="button" class="edit" onclick={onedit}>{m.edit_word()}</button>
	</div>
{/snippet}

{#snippet tagsGroup()}
	<div class="row top">
		<div class="label">{m.browse_tags()}</div>
		<div class="tags">
			{#each groupTags as g (g.namespace)}
				<div class="tag-line">
					<span class="ns">{g.namespace}</span>
					<span class="vals">
						<!-- Every value opens the library's person or tag page, or,
						     with a source, asks where to look. -->
						<!-- eslint-disable svelte/no-navigation-without-resolve -- tagHref() resolves -->
						{#each g.tags as t, i (i)}<span class="val"
								><a
									class="person"
									class:waits={t.waits}
									href={tagLibraryHref(t)}
									aria-haspopup={tagSource ? 'dialog' : undefined}
									onclick={(e) => askTag(e, t)}>{t.value}</a
								>{#if i < g.tags.length - 1}<span class="sep">·</span>{/if}</span
							>{/each}
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</span>
				</div>
			{/each}
			{#if tags.groups.length === 0}<span class="none">{m.series_panel_no_tags()}</span>{/if}
			{#if tags.more > 0}
				<button
					type="button"
					class="more tags-more"
					aria-expanded={tagsOpen}
					onclick={() => (tagsOpenOn = tagsOpen ? null : series.id)}
				>
					{tagsOpen ? m.downloads_less() : m.series_panel_tags_more({ n: num(tags.more) })}
				</button>
			{/if}
			{#if isBookSeries(series)}
				<div class="more">
					{m.series_panel_from_books({
						count: booksOf(series.entries).length,
						n: num(booksOf(series.entries).length)
					})}
				</div>
			{/if}
		</div>
		<button type="button" class="edit" onclick={onedit}>{m.edit_word()}</button>
	</div>
{/snippet}

{#snippet aboutGroup()}
	<div class="row top">
		<div class="label">{m.downloads_preview_about()}</div>
		<div class="about">
			<p class:open={aboutOpen}>{series.description}</p>
			<button type="button" class="more" onclick={() => (aboutOpen = !aboutOpen)}>
				{aboutOpen ? m.downloads_less() : m.opds_more()}
			</button>
		</div>
	</div>
{/snippet}

{#snippet highlightsRow(where: string)}
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
	<a
		class="row hl-row {where}"
		href="{resolve('/highlights')}?series={series.id}"
		data-focus-mark="in"
		data-highlights-row
	>
		<span class="label">{m.name_highlights()}</span>
		<span class="hl-line">{highlights?.line}</span>
		<span class="hl-go" aria-hidden="true">→</span>
	</a>
{/snippet}

{#snippet detailsLineCell()}
	<!-- The folded line: DETAILS | what needs the user, or the quiet state,
	     over the names inside | SHOW ↓. A mark is told, never acted on: it does
	     not open the fold. Its name says DETAILS and the state, never SHOW or
	     HIDE, so no other control's locator finds it. While FIRST READ points at
	     DOWNLOAD and the fold is closed, the ring sits here, on the way in. -->
	<button
		type="button"
		class="details-line"
		class:open={detailsShown}
		class:ink={detailsState.ink}
		class:ring={ringDownload && !detailsShown}
		aria-expanded={detailsShown}
		aria-controls="series-details"
		aria-label={!detailsShown && detailsState.state
			? `${m.series_panel_details()} · ${detailsState.state}`
			: m.series_panel_details()}
		data-row="details"
		onclick={toggleDetails}
	>
		<span class="label">{m.series_panel_details()}</span>
		<span class="dt">
			{#if !detailsShown && detailsState.state}<span class="dt-state">{detailsState.state}</span
				>{/if}
			<span class="dt-names dt-all">{namesLine(detailsState.names)}</span>
		</span>
		<span class="dt-go">{detailsShown ? m.browse_recent_hide() : m.browse_recent_show()}</span>
		{#if !detailsShown && detailsState.bar !== null}
			<span class="dt-bar" aria-hidden="true"
				><span style:width="{Math.round(detailsState.bar * 100)}%"></span></span
			>
		{/if}
	</button>
{/snippet}

<svelte:head>
	<!-- Without script nothing can open the fold, so nothing is folded. -->
	<noscript>
		<style>
			.details {
				display: contents !important;
			}
			.details-line {
				display: none !important;
			}
			/* A TV's MORE (the page's bar) opens nothing without script either. */
			[data-more] {
				display: none !important;
			}
		</style>
	</noscript>
</svelte:head>

{#if tagSource}
	<TagSheet
		open={tagOpen}
		tag={tagAsked}
		source={tagSource.name}
		libraryHref={tagAsked ? tagLibraryHref(tagAsked) : ''}
		sourceHref={tagSourceHref}
		onclose={() => (tagOpen = false)}
	/>
{/if}

{#if editions}
	<UnfoldSheet
		open={unfolding}
		lines={editions.editions.map((e) => ({
			code: e.code,
			title: e.title,
			detail: [
				editions.read
					? m.series_panel_read_done()
					: editions.at === null
						? m.series_panel_pages({ count: e.pages, n: num(e.pages) })
						: m.series_panel_page_of({
								at: num((e.base ? editions.at : baseToEdition(e.rows, editions.at).page) + 1),
								of: num(e.pages)
							}),
				m.series_panel_rating({ rating: String(series.rating) }),
				m.edit_shelves({
					count: series.collections.length,
					n: num(series.collections.length)
				})
			].join(' · ')
		}))}
		onclose={() => (unfolding = false)}
	/>
{/if}

{#if work && workSheet}
	<!-- The WORK row's sheet (W5; Work-Row B3): OPEN, MOVE ↑ ↓, TAKE OUT. A long
	     press, MENU or a held OK opens it, the same event as every long press. -->
	<Sheet
		open
		onclose={() => (workSheet = false)}
		label={m.series_panel_work_of({ name: work.name })}
	>
		<div class="sh-head">
			<div class="sh-title">
				<div class="t">{m.series_panel_work_of({ name: work.name.toUpperCase() })}</div>
				<div class="s">{partWords(work.part, work.of, work.partial)}</div>
			</div>
		</div>
		<div class="prow">
			<div class="label">{m.tv_servers_open()}</div>
			<div class="lk">
				<div class="lk-a">{m.series_panel_work_screen()}</div>
			</div>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() builds the Work's URL -->
			<a class="lc" href={resolve('/work/[id]', { id: String(work.id) })}>→</a>
		</div>
		<form method="POST" action="?/moveWork" use:enhance={workAfter(false)} class="prow">
			<div class="label">{m.series_panel_move_word()}</div>
			<div class="lk">
				<div class="lk-a">{m.series_panel_earlier_later()}</div>
			</div>
			<!-- The Work this sheet was drawn on, not whatever holds its id now. -->
			<input type="hidden" name="made" value={work.createdAt} />
			<button type="submit" name="dir" value="up" class="lc" disabled={!work.prev}>↑</button>
			<button type="submit" name="dir" value="down" class="lc" disabled={!work.next}>↓</button>
		</form>
		<form method="POST" action="?/takeOutWork" use:enhance={workAfter(true)} class="prow">
			<div class="label">{m.library_hide_take_out()}</div>
			<div class="lk">
				<div class="lk-a">{m.series_panel_out_of_work()}</div>
				<div class="lk-b">{m.series_panel_own_again_undo()}</div>
			</div>
			<input type="hidden" name="made" value={work.createdAt} />
			<button type="submit" class="lc">{m.library_hide_take_out()}</button>
		</form>
	</Sheet>
{/if}

{#if keptLine && !work}
	<form
		method="POST"
		action="?/hide"
		use:enhance={hid}
		bind:this={hideKeptForm}
		class="hide-form"
		hidden
	>
		<input type="hidden" name="on" value="1" />
	</form>
	<KeepSheet
		open={hidingKept}
		title={m.series_panel_hide_title({ title: series.title.toUpperCase() })}
		lines={[
			{ t: keptLine, strong: true },
			{ t: m.keep_hide_others() },
			{ t: m.keep_hide_nothing() }
		]}
		right={{
			label: m.library_sheet_hide(),
			onclick: () => {
				hidingKept = false;
				hideKeptForm?.requestSubmit();
			}
		}}
		onclose={() => (hidingKept = false)}
	/>
{/if}

{#if work && hiding}
	<HideSheet
		open
		title={m.series_panel_hide_title({ title: series.title.toUpperCase() })}
		detail={m.series_panel_part_of({ part: num(work.part), name: work.name.toUpperCase() })}
		{keptLine}
		ids={[String(series.id)]}
		wholeCount={wholeKnown ? work.of : undefined}
		remainCount={wholeKnown ? work.of - 1 : undefined}
		{workMade}
		actionAll="?/hideWork"
		actionPart="?/hidePart"
		waits={{
			address: (action) => `${actionBase}${action}`,
			facts: () => facts(),
			// Taken at the press, as `hid` takes its series: a link to the
			// Work's next part reuses this screen, and `series` and `work` are
			// that part's by the time the answer comes.
			pressed: () => {
				const id = series.id;
				const entries = series.entries.map((e) => e.id);
				const parts = [work?.prev?.seriesId, work?.next?.seriesId];
				return {
					// As `hid`'s: the device takes the series off now, and the screen
					// leaves as a hidden series' does with reveal off. HIDE ALL n hides
					// the Work whole, so the parts it named go too; TAKE OUT leaves
					// them a Work, shown.
					queued: async (action, shown) => {
						const whole = action === '?/hideWork';
						const off = [id, ...(whole ? parts : [])].filter(
							(s): s is number => typeof s === 'number'
						);
						await forget({ series: off, entries });
						saves.unname(off);
						hiding = false;
						onhidden?.(id);
						if (shown) await goto(resolve('/'));
					},
					taken: () => onhidden?.(id)
				};
			}
		}}
		ondone={async () => {
			// The sheet's `update` does not re-read on success: the
			// screen must, since HIDE ALL n changes the Work it draws.
			hiding = false;
			await invalidateAll();
		}}
		onclose={() => (hiding = false)}
	/>
{/if}

{#if helpOpen}
	<HelpSheet open onclose={() => (helpOpen = false)} topic="downloading" part="download" />
{/if}

<style>
	/* Waiting: what isn't known yet, as flat grey bars. */
	.out-lines {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 10px;
		padding-top: 6px;
	}
	.out-row .out-lines {
		flex: 1;
		padding: 10px 14px;
	}
	.out-lines i,
	.cta-out {
		display: block;
		height: 10px;
		background: var(--line-1);
	}
	.cta-out {
		width: 150px;
		background: rgba(14, 15, 16, 0.28);
	}
	.out-row {
		min-height: 58px;
	}
	.panel {
		display: flex;
		flex-direction: column;
		--label-w: 120px;
		--cov-w: 184px;
		--title-size: 28px;
		--cta-h: 64px;
		--ns-w: 72px;
	}
	/* The TV's panels draw the column's rows: the same measures (doc/TV.md). */
	.tvp {
		display: flex;
		flex-direction: column;
		--label-w: 120px;
		--ns-w: 72px;
	}
	/* Drawn on a TV only (the TV query at the end of this sheet): the
	   identity's read-only bars and the block; the slider's own copy is the
	   other devices'. */
	.tv-rb,
	.public.tv-only,
	.tv-block {
		display: none;
	}
	.rate-here {
		display: contents;
	}
	/* Landscape: a narrower cover and title in the 440px panel. */
	@media (min-width: 1024px) {
		.panel {
			--cov-w: 132px;
			--title-size: 22px;
		}
	}
	@media (max-width: 599px) {
		.panel {
			--label-w: 84px;
			--cov-w: 104px;
			--title-size: 20px;
			--cta-h: 56px;
			/* The common long namespaces (`character`, `publisher`, `cosplayer`,
			   `translator`: 67 to 75px at 12px mono with its tracking) stand
			   whole in the 80px box this gives `.ns`; at 56 they broke a letter
			   short of their end. A longer one still wraps (`overflow-wrap`). */
			--ns-w: 72px;
		}
		/* Only the ← → cells narrow on a phone: 52px to 44px. The row itself keeps
		   the board's 64px (`wk.css`'s `.prow`; the note's "52px" is the cell's
		   width, and the row measured 64px at 390x844 too). `.panel` here because
		   the base `.prow .pn` width comes later in this file. */
		.panel .prow .pn {
			width: 44px;
		}
	}

	.identity {
		display: flex;
		gap: var(--pad);
		padding: var(--pad);
	}
	.cover {
		position: relative;
		flex-shrink: 0;
		width: var(--cov-w);
		aspect-ratio: var(--cover-ratio);
		align-self: flex-start;
	}
	a.cover {
		display: block;
		color: inherit;
		text-decoration: none;
	}
	.cover.typeset {
		background: var(--surface-panel);
		border: 1px solid var(--line-2);
		padding: 14px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
	}
	.nocover {
		font: 500 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.nocover-title {
		font: 500 15px/1.3 var(--font-sans);
		text-wrap: pretty;
	}
	.names {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.meta {
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	h1 {
		margin: 0;
		font: 500 var(--title-size) / 1.2 var(--font-sans);
		text-wrap: pretty;
	}
	.alt {
		font: 400 15px/1.35 var(--font-sans);
		color: var(--text-2);
	}
	.names .alt + .alt {
		margin-top: -6px;
	}
	/* "24 EPISODES · 2 SEASONS · 18 WATCHED". */
	.count {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}

	.label {
		display: flex;
		align-items: center;
		width: var(--label-w);
		/* Never narrower than its word: at a larger text size (130% on
		   the phone app) SHELVES ran past the rule into its chips. A one-word
		   label cannot wrap, so the column widens on that row instead. */
		min-width: min-content;
		padding-left: var(--pad);
		flex-shrink: 0;
		font: 500 12px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
		border-right: var(--hairline);
	}
	/* A label with a "?" (doc/HELP.md): the cell is the button; on a narrow cell the mark wraps under the word. */
	button.label.ask {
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
	.top .label {
		align-items: flex-start;
		padding-top: 18px;
	}

	.cta {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: var(--cta-h);
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		text-align: left;
	}
	.cta {
		text-decoration: none;
	}
	.cta[aria-disabled='true'] {
		pointer-events: none;
	}
	.cta.nofile {
		opacity: 0.4;
	}
	.cta {
		position: relative;
	}
	.cta-line {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 3px;
		background: var(--on-accent);
	}
	.cta-meta .short {
		display: none;
	}
	@media (max-width: 599px) {
		.cta-meta .long,
		.lg-long {
			display: none;
		}
		.cta-meta .short,
		.lg-short {
			display: inline;
		}
	}

	.row {
		display: flex;
		align-items: stretch;
		border-bottom: var(--hairline);
		min-height: 60px;
	}
	/* The WORK row (W5; Work-Row B3): a label, the run's name, two 52px cells.
	   Under CONTINUE, because it answers what after this. */
	.prow {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.prow .lk {
		text-decoration: none;
		color: inherit;
	}
	.prow .pn {
		width: 52px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
	}
	.prow .pn.off {
		opacity: 0.35;
	}
	.prow .lc {
		justify-content: center;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		padding: 0 18px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.prow .lc:disabled {
		opacity: 0.35;
		cursor: default;
	}
	/* Read through (or caught up): the run's next is the one accent on the screen. */
	.prow.next {
		background: var(--accent);
		color: var(--on-accent);
	}
	.prow.next .label,
	.prow.next .lk-b {
		color: var(--on-accent);
	}
	.prow.next .label {
		border-right-color: rgba(14, 15, 16, 0.25);
	}
	.prow.next .next-cell {
		border-left-color: rgba(14, 15, 16, 0.25);
		color: var(--on-accent);
	}
	.prow.next.off {
		opacity: 0.5;
	}
	.sh-head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 64px;
		border-top: var(--hairline);
		border-bottom: var(--hairline);
	}
	.sh-title {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 0 var(--pad);
	}
	.sh-title .t {
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.sh-title .s {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.cta.quiet {
		background: none;
		color: var(--text-1);
		border-bottom: var(--hairline);
	}
	.cta.quiet .cta-meta {
		color: var(--text-2);
	}
	.twin {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 60px;
		padding-left: var(--pad);
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-panel);
		font: 500 14px/1.2 var(--font-mono);
	}
	.tw-text {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	.tw-title {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tw-meta {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.tw-acts {
		align-self: stretch;
		display: flex;
	}
	.tw-acts form {
		display: flex;
	}
	.tw-acts button,
	.tw-acts a {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		text-decoration: none;
		cursor: pointer;
	}
	.tw-acts a {
		border-left: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
	/* Index Japanese 4a: OCR and WORDS sit on the panel ground, under DIRECTION. */
	.panel-row {
		background: var(--surface-panel);
		min-height: 56px;
	}
	.ocr-row {
		min-height: 64px;
	}
	.ocr {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 8px;
		padding: 10px 14px;
	}
	.oa {
		font: 500 14px var(--font-mono);
	}
	.ob {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.obar {
		height: 2px;
		background: var(--line-1);
	}
	.obar div {
		height: 2px;
		background: var(--accent);
	}
	.wcount {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 10px 14px;
		font: 500 14px var(--font-mono);
	}
	.ws {
		font-weight: 400;
		font-size: 13px;
		color: var(--text-2);
	}
	.seg {
		flex: 1;
		display: flex;
		min-height: 56px;
	}
	.seg button {
		flex: 1;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	.seg button.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.picks {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px 14px;
	}
	.picks button {
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		cursor: pointer;
	}
	.picks button.on {
		border-color: var(--surface-inverse);
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.picks .none {
		flex-basis: 100%;
	}
	.chips {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px 14px;
	}
	.chip {
		height: 36px;
		display: flex;
		align-items: center;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-sans);
	}
	/* Waiting on the device to be sent: Index's "not stored yet", dashed, as
	   the band's chip (src/lib/styles/waiting.css). */
	.chip.waits {
		border-style: var(--waiting-dash);
	}
	.none {
		font: 500 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
	}
	.edit {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	a.edit {
		text-decoration: none;
	}
	.hide-form {
		display: flex;
	}
	.seg button:active:not(.on),
	.edit:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tags {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
	}
	.tag-line {
		display: flex;
		gap: 12px;
		align-items: baseline;
	}
	.ns {
		flex-shrink: 0;
		/* A namespace can be any length (parseTag), so a long one wraps rather than
		   painting over its values. The box borrows 8px of the 12px gutter and
		   gives them back in the margin, so `.vals` stays where `.tags-more` aligns to
		   it: inside the phone's bare 56px, `language`, one the design draws, broke. */
		width: calc(var(--ns-w) + 8px);
		margin-right: -8px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
		overflow-wrap: anywhere;
	}
	.vals {
		flex: 1;
		min-width: 0;
		font: 400 15px/1.35 var(--font-sans);
		/* Every value is read whole: lines wrap, and one longer than the
		   row breaks inside itself rather than pushing the row wider. */
		overflow-wrap: anywhere;
	}
	.more {
		align-self: flex-start;
		padding: 0;
		border: 0;
		background: none;
		font: 500 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	/* Under the values, not the namespaces: on a TV ↑ and ↓ go by column overlap,
	   and in the namespaces' column the pad would pass every line of tags. */
	.tags-more {
		margin-left: calc(var(--ns-w) + 12px);
	}
	/* On a touch screen MORE ↓ is a hit target's height, not a line of 12px type:
	   it is the only way to the tags past the cap and to ABOUT's rest. The box
	   grows to the right and downwards only, so its text stays under the values
	   and nothing overlaps the tag line above it. A `div.more` is a note, not a
	   control, and keeps its line. */
	@media (pointer: coarse) {
		button.more {
			display: inline-flex;
			align-items: center;
			min-height: var(--hit-min);
			min-width: var(--hit-min);
		}
	}
	.about {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px;
	}
	.about p {
		margin: 0;
		font: 400 15px/1.45 var(--font-sans);
		color: var(--text-prose);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		text-wrap: pretty;
		/* A source's synopsis can end in its links, `[MangaUpdates](https://…)`,
		   one word wider than a phone's column. The phone sizes this paragraph
		   to its content (MORE ↓ below is as wide as its word), so an unbroken
		   word would widen the page; `anywhere` lets it break and size down. */
		overflow-wrap: anywhere;
	}
	.about p.open {
		display: block;
	}
	/* One box per value, so a value that wraps is still a stop the pad can reach
	   (the layer compares boxes; an inline link's is the whole wrapped area), and
	   its dot goes with it, so no line starts on one. */
	.val {
		display: inline-flex;
		align-items: baseline;
		max-width: 100%;
	}
	.val .sep {
		flex-shrink: 0;
		margin: 0 6px;
		color: var(--text-2);
	}
	.person {
		min-width: 0;
		color: inherit;
		text-decoration: underline;
		text-underline-offset: 4px;
		text-decoration-color: var(--line-2);
	}
	/* A tag whose add waits on the device: not stored yet, its underline
	   dashed in the accent (src/lib/styles/waiting.css). */
	.person.waits {
		text-decoration-style: var(--waiting-dash);
		text-decoration-color: var(--waiting-ink);
	}
	.person:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.sugg {
		display: flex;
		flex-direction: column;
		background: var(--surface-panel);
		border-bottom: var(--hairline);
	}
	.sugg-head {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 16px var(--pad) 12px;
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.dim {
		color: var(--text-2);
	}
	/* The offer's head stacks its reason under the line. */
	.offer-head {
		flex-direction: column;
		justify-content: flex-start;
		gap: 6px;
	}
	.offer-why {
		font: 400 11px/1.35 var(--font-mono);
	}
	.sugg-covers {
		display: flex;
		gap: 8px;
		padding: 0 var(--pad) 16px;
		overflow-x: auto;
	}
	.sugg-cover {
		width: 64px;
		aspect-ratio: var(--cover-ratio);
		flex-shrink: 0;
	}
	.sugg-cover.this {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.sugg-actions {
		display: flex;
		height: 56px;
		border-top: var(--hairline);
	}
	.sugg-actions > button,
	.sugg-actions > form,
	.sugg-actions > a {
		flex: 1;
		display: flex;
	}
	.sugg-actions > a {
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
	}
	.sugg-actions > a:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.sugg-actions button {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.sugg-actions > button {
		border-right: var(--hairline);
	}
	.sugg-actions button.dim {
		color: var(--text-2);
	}
	.sugg-actions button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* FILE and FOLDED: the label, the text, then the cells. The line
	   wraps, so where the cells drop (below) they take a line of their own. */
	.file-row {
		min-height: 64px;
		flex-wrap: wrap;
	}
	.file-row > .label {
		min-height: 64px;
	}
	.cells {
		display: flex;
	}
	/* Narrow (the phone, the 440px landscape panel and the TV's 352px column),
	   as LISTS' rule has it: two or more cells drop
	   under the line in equal columns, so `13 EPUB · 6.8 MB` keeps the row's
	   width instead of a word a line. One cell stays at the line's end. The
	   tablet in portrait has the width, and keeps them inline. */
	@media (max-width: 599px), (min-width: 1024px), (pointer: none) and (min-width: 900px) {
		.file-row.many .cells {
			flex-basis: 100%;
			display: grid;
			grid-auto-flow: column;
			grid-auto-columns: minmax(0, 1fr);
			min-height: 52px;
			border-top: var(--hairline);
		}
		.file-row.many .cells .edit {
			justify-content: center;
			width: 100%;
			padding: 0 8px;
		}
		.file-row.many .cells > :first-child,
		.file-row.many .cells > :first-child .edit {
			border-left: 0;
		}
	}
	/* A merged show's SOURCE: LISTS' line (ListsRow), a line a season. */
	.show-sources {
		align-items: stretch;
	}
	.show-sources .label.top {
		align-items: flex-start;
		padding-top: 18px;
	}
	.show-sources .lines {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.show-sources .ln {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: 1px solid var(--line-subtle);
	}
	.show-sources .ln:last-of-type {
		border-bottom: 0;
	}
	.show-sources .tg {
		width: 64px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-1);
		font: 500 11px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	/* The season being watched: inverted, the house mark for "active". */
	.show-sources .tg.now {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.show-sources .tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 8px 14px;
	}
	.show-sources .a {
		font: 500 14px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.show-sources .b {
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.show-sources .b .ink,
	.show-sources .ln-note.ink {
		color: var(--text-1);
	}
	.show-sources .c {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 64px;
		padding: 0 14px;
		border-left: 1px solid var(--line-1);
		color: var(--text-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
	}
	.show-sources .ln-note {
		padding: 10px 14px 0;
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.count .ink {
		color: var(--text-1);
	}
	/* SOURCE and DOWNLOAD keep LINK's old row shape: the design's literals. */
	.link-row {
		min-height: 68px;
	}
	.lk {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
	}
	.lk-a {
		font: 500 15px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.lk-b {
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.lk-b.ink {
		color: var(--text-1);
	}
	.lcs {
		display: flex;
		--cell-pad: 20px;
	}
	.lcs.stack {
		display: none;
	}
	.lc-form {
		display: flex;
	}
	.lc {
		display: flex;
		align-items: center;
		padding: 0 var(--cell-pad);
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
	}
	.lc.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.lc.dim {
		opacity: 0.35;
		cursor: default;
	}
	/* Narrow (the phone, the 440px landscape panel and the TV's 352px column):
	   the cells drop below, in equal columns. The TV is 960 wide, so it met
	   neither width, and its column got the tablet's full-width inline row:
	   cells past the edge and over ▶ CONTINUE on a real TV. */
	@media (max-width: 599px), (min-width: 1024px), (pointer: none) and (min-width: 900px) {
		.link-row {
			border-bottom: 0;
		}
		/* A row with no cells to drop keeps its own rule. */
		.link-row.solo {
			border-bottom: var(--hairline);
		}
		.lcs.inline {
			display: none;
		}
		.lcs.stack {
			display: grid;
			grid-auto-flow: column;
			grid-auto-columns: minmax(0, 1fr);
			min-height: 52px;
			border-top: var(--hairline);
			border-bottom: var(--hairline);
			--cell-pad: 14px;
		}
		.lcs.stack .lc {
			justify-content: center;
			border-left: 0;
			border-right: var(--hairline);
		}
		.lcs.stack .lc-form .lc {
			flex: 1;
		}
	}
	.cover-row {
		min-height: 64px;
	}
	.cv {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.cv-a {
		color: var(--text-1);
	}
	.ed-alt {
		display: flex;
		align-items: baseline;
		gap: 10px;
	}
	.ed-code {
		flex-shrink: 0;
		font: 500 12px var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.lg-short {
		display: none;
	}
	.override {
		min-height: 48px;
	}
	.ov {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.eds {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.ed {
		display: flex;
		align-items: stretch;
		border-bottom: 1px solid var(--line-subtle);
	}
	.ed-cell {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-subtle);
		font: 500 14px var(--font-mono);
	}
	.ed-cell.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.ed-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 10px 14px;
		font: 400 12px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.ed-line {
		font-size: 13px;
		font-weight: 500;
		color: var(--text-1);
	}
	.ed-note.only {
		color: var(--accent);
	}
	.ed-shared {
		padding: 12px 14px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.file {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.path {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.file-meta {
		color: var(--text-1);
	}
	/* The PHONE row's progress, in the accent: it is the reader's own copy. */
	.phone-bar {
		display: block;
		height: 3px;
		background: var(--line-1);
	}
	.phone-bar > span {
		display: block;
		height: 100%;
		background: var(--accent);
	}
	.phone-n {
		margin-left: 8px;
		color: var(--text-2);
	}
	.phone-row .edit:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.ring {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	/* ---- HIGHLIGHTS --------
	   One row, the series screen's label-then-value form, and a → cell. It is
	   in the markup twice: after ABOUT for the phone and the TV (S1, above the
	   DETAILS fold) and after LISTS where nothing folds (S2); each media query
	   shows one. The row itself is o5's direct child, so `order` places it. */
	.hl-row {
		color: var(--text-1);
		text-decoration: none;
	}
	.hl-line {
		flex: 1;
		display: flex;
		align-items: center;
		min-width: 0;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.hl-go {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 64px;
		flex-shrink: 0;
		border-left: var(--hairline);
		font: 500 16px var(--font-mono);
	}
	@media (min-width: 600px) and (not ((pointer: none) and (min-width: 900px))) {
		.hl-row.hl-fold {
			display: none;
		}
	}
	@media (max-width: 599px), (pointer: none) and (min-width: 900px) {
		.hl-row.hl-wide {
			display: none;
		}
	}
	/* ---- DETAILS -------------------
	   Where nothing folds the wrappers are no boxes, and the screen's order is
	   the markup's: DOWNLOAD, ABOUT, TAGS, the bands, LANGUAGE to SCANLATOR,
	   SHELVES, LISTS to SOURCE, EDITIONS and FILE. Folded, the bands, SHELVES and
	   ABOUT stand above the line and TAGS stays inside it, after SOURCE.
	   Those four are drawn once in each order, and each copy is hidden by the
	   other's query. */
	.o,
	.details {
		display: contents;
	}
	.details-line {
		display: none;
	}
	@media (min-width: 600px) and (not ((pointer: none) and (min-width: 900px))) {
		.o.fold-only {
			display: none;
		}
	}
	/* The other query's exact complement: `max-width: 599px` would leave a
	   fractional viewport (browser zoom) between 599 and 600 px drawing both. */
	@media (not (min-width: 600px)), (pointer: none) and (min-width: 900px) {
		.o.screen-only {
			display: none;
		}
	}
	/* The phone: SHELVES, ABOUT, then one 64px line. The TV shares the fold's
	   order, and hides the line and the rows in place at the end. */
	@media (max-width: 599px), (pointer: none) and (min-width: 900px) {
		.details {
			display: none;
		}
		.details.open {
			display: flex;
			flex-direction: column;
		}
		.details-line {
			position: relative;
			display: flex;
			align-items: stretch;
			width: 100%;
			min-height: 64px;
			margin: 0;
			padding: 0;
			border: 0;
			border-bottom: var(--hairline);
			border-radius: 0;
			background: transparent;
			color: var(--text-1);
			text-align: left;
			cursor: pointer;
		}
		/* Open, a mode surface: the rule goes full ink, the cell inverts. */
		.details-line.open {
			border-bottom-color: var(--text-1);
		}
		.dt {
			flex: 1;
			min-width: 0;
			display: flex;
			flex-direction: column;
			justify-content: center;
			gap: 5px;
			padding: 12px 14px;
		}
		.dt-state {
			font: 400 13px/1.35 var(--font-mono);
			letter-spacing: 0.02em;
			color: var(--text-2);
		}
		/* Something needs the user: SOURCE's idiom for trouble, ink and 500. */
		.details-line.ink .dt-state {
			font-weight: 500;
			color: var(--text-1);
		}
		.dt-names {
			font: 400 11px/1.45 var(--font-mono);
			letter-spacing: 0.02em;
			color: var(--text-2);
		}
		.dt-go {
			display: flex;
			align-items: center;
			justify-content: center;
			padding: 0 var(--pad);
			border-left: var(--hairline);
			font: 500 13px var(--font-mono);
			letter-spacing: 0.04em;
			white-space: nowrap;
		}
		.details-line.open .dt-go {
			background: var(--text-1);
			color: var(--surface-page);
		}
		/* Running work (OCR, a download): 3px of accent on the bottom rule. */
		.dt-bar {
			position: absolute;
			left: 0;
			right: 0;
			bottom: -1px;
			height: 3px;
			background: var(--line-1);
		}
		.dt-bar > span {
			display: block;
			height: 3px;
			background: var(--accent);
		}
		/* ABOUT clamps to three lines where it sits above the fold, and
		   MORE ↓ is as wide as its word. */
		.about {
			align-items: flex-start;
		}
		.about p {
			-webkit-line-clamp: 3;
			line-clamp: 3;
		}
	}
	/* ---- the TV ----------------------------------------- */
	@media (pointer: none) and (min-width: 900px) {
		.panel {
			/* The column already sits inside the 48px safe margin: its rows pad
			   as a column does, not as the screen's edge. At 48 a 116px label
			   had 68 left for RATING and its value, and cut them off. */
			--pad: 16px;
			--cov-w: 96px;
			--title-size: 22px;
			--label-w: 116px;
			--cta-h: 64px;
			--ns-w: 72px;
		}
		/* Identity at the top of the 352px column: a 96px cover, the title,
		   the meta and the rating (100..258). */
		.identity {
			gap: 16px;
			padding: 16px 0;
		}
		.names {
			gap: 8px;
		}
		h1 {
			font-size: 22px;
		}
		.meta {
			font: var(--type-meta);
		}
		/* CONTINUE, the one accent block: 64px, focused on arrival. */
		.cta {
			margin-top: 16px;
			padding: 0 20px;
			gap: 14px;
			font: var(--type-control);
			letter-spacing: 0.02em;
		}
		/* The rows under it are one ruled block, 56px a row. */
		.row {
			min-height: 56px;
		}
		.label {
			font: var(--type-label);
		}
		.edit,
		.lc,
		.seg button,
		.picks button {
			font-size: 15px;
		}
		/* No DETAILS on the TV: MORE in the header is the one way to the rows
		   it folds (MORE's panel, above), so neither the line nor the rows in
		   place are drawn, and ABOUT is MORE's first row. SHELVES is the
		   block's panel. ABOUT is the design's two lines, in MORE. */
		.details,
		.details.open,
		.details-line,
		.o4.fold-only,
		.o6.fold-only {
			display: none;
		}
		.about p {
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}
		/* The panels' rows pad as the column's do, inside the panel's own
		   48px right margin (the Sheet reads the screen's --pad, above this). */
		.tvp {
			--pad: 16px;
			--label-w: 116px;
			--ns-w: 72px;
		}
		/* ---- the block (TV-Series, the `acts`): RATING | FAV over SHELVES |
		   DOWNLOAD | FOLLOW, 16px under CONTINUE, one closed box of 56px cells
		   on 1px rules. The identity carries the rating as bars instead. */
		.rate-here {
			display: none;
		}
		.public.tv-only {
			display: block;
		}
		.tv-rb {
			display: block;
			width: 120px;
			margin-top: 4px;
		}
		.tv-block {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1px;
			margin-top: 16px;
			background: var(--line-1);
			border: var(--hairline);
		}
		/* RATING spans two columns and FAV one: the label and the slider are one
		   item over the row, FAV a column wide ((350 - 2) / 3), its left rule
		   the grid's. No 0 cell: on a TV ← from the first half already clears it. */
		.tb-rate {
			position: relative;
			grid-column: 1 / -1;
			display: flex;
			background: var(--surface-page);
		}
		.tb-lab {
			display: flex;
			flex-direction: column;
			justify-content: center;
			gap: 5px;
			min-width: 84px;
			flex-shrink: 0;
			padding: 0 12px 0 16px;
			border-right: var(--hairline);
		}
		.tb-lab::before {
			content: attr(data-word);
			font: var(--type-label);
			letter-spacing: 0.06em;
			color: var(--text-2);
			white-space: nowrap;
		}
		.tb-lab.alert::before {
			color: var(--text-1);
		}
		.tb-lab::after {
			content: attr(data-num);
			font: 500 17px/1 var(--font-mono);
		}
		.tb-lab[data-num='']::after {
			display: none;
		}
		.tb-rate :global(.rs) {
			flex: 1;
			min-width: 0;
			--rs-fav-w: 116px !important;
		}
		.tb-rate :global(.rs .zero) {
			display: none;
		}
		/* The mark frames the cell the pad is on: RATING (label and blocks),
		   or FAV, never both as the slider's own row-wide mark would. */
		.tb-rate :global(.rs:has(.half:focus-visible)),
		.tb-rate :global(.rs:has(.fav:focus-visible)) {
			box-shadow: none !important;
		}
		.tb-rate:has(:global(.half:focus-visible))::after {
			content: '';
			position: absolute;
			inset: 0 116px 0 0;
			box-shadow: var(--focus-ring-in);
			pointer-events: none;
		}
		.tb-rate :global(.rs .fav:focus-visible) {
			box-shadow: var(--focus-ring-in) !important;
		}
		.tb {
			display: flex;
			align-items: center;
			justify-content: center;
			min-width: 0;
			height: 56px;
			margin: 0;
			padding: 0 8px;
			border: 0;
			border-radius: 0;
			background: var(--surface-page);
			color: var(--text-1);
			font: var(--type-control);
			letter-spacing: 0.02em;
			white-space: nowrap;
			cursor: pointer;
		}
		/* Dim and inert, never missing, so the block keeps its shape. The ink is
		   dimmed rather than the cell, whose ground would let the rules show. */
		.tb:disabled {
			color: color-mix(in oklab, var(--text-1) 35%, var(--surface-page));
			cursor: default;
		}
	}
</style>
