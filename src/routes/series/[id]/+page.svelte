<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { filesOf, noAnswer, notDone, unsure } from '$lib/web/words';
	import { takenOver } from '$lib/web/takeover';
	import { animeConfirm, animeContinue } from '$lib/library/anime';
	import { resolve } from '$app/paths';
	import { formSave, saveKeys, saves, shelvesShown, stillShown } from '$lib/saves.svelte';
	import EpisodeList from './EpisodeList.svelte';
	import { SERIES_BANDS } from './series-bands';
	import FilmStage from './FilmStage.svelte';
	import KindSheet from './KindSheet.svelte';
	import { showAround } from '$lib/library/surroundings';
	import { movedUnit } from './move-words';
	import { markedWords, putBackWords } from './through-words';
	import ConfirmSheet from '$lib/components/chrome/ConfirmSheet.svelte';
	import DeleteSheet from './DeleteSheet.svelte';
	import { HISTORY_GOES } from '$lib/library/dupes';
	import { entriesLine } from '$lib/reader/library-row';
	import { lostLine } from '$lib/library/highlights';
	import { replacing, settleReplacing, stepsBackTo } from '$lib/back';
	import type { ActionResult, SubmitFunction } from '@sveltejs/kit';
	import { backLink } from '$lib/back';
	import { enhance } from '$app/forms';
	import { SvelteSet } from 'svelte/reactivity';
	import { tick } from 'svelte';
	import { placeFocus, registerBack } from '$lib/focus';
	import { browser } from '$app/environment';
	import SeriesPanel, { type MoreMark } from './SeriesPanel.svelte';
	import EntryList from './EntryList.svelte';
	import PageGrid from './PageGrid.svelte';
	import EditSheet from './EditSheet.svelte';
	import BookGrid from './BookGrid.svelte';
	import BookSheet from './BookSheet.svelte';
	import type { GroupBook } from './other-forms.server';
	import GroupSheet from '../../GroupSheet.svelte';
	import SeasonsSheet from './SeasonsSheet.svelte';
	import Band, { clearBandUrl } from '$lib/components/chrome/Band.svelte';
	import KeepAsk from '$lib/components/web/KeepAsk.svelte';
	import NavLine from '$lib/components/waiting/NavLine.svelte';
	import { m } from '$lib/paraglide/messages';
	import { bytes, num } from '$lib/i18n/format';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { dropHeld, heldEdit } from '$lib/components/series-edit/held.svelte';
	import {
		factList,
		factWord,
		keptFacts,
		putBackWords as editPutBack,
		kindChanged,
		editedDetail
	} from '$lib/components/series-edit/words';
	import { trail } from '$lib/start-trail.svelte';
	import { partOf, trailHere } from '$lib/library/start';
	import { afterNavigate, beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { lookAgain } from '$lib/look-again.svelte';
	import { navigating, page } from '$app/state';
	import { offline } from '$lib/offline.svelte';
	import { watchQueue } from '$lib/downloads-live.svelte';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import { engineState } from '$lib/web/engine-state.svelte';
	import { cacheMany, dropMany } from '$lib/cache/device';
	import KeepSheet from '$lib/components/chrome/KeepSheet.svelte';
	import { keeping } from '$lib/app/keep.svelte';
	import {
		keepControl,
		keepItems,
		readPlan,
		reasonWords,
		roomLeft,
		selectLine,
		sizeOf,
		thatFit,
		unkeepItems,
		type KeepPlan,
		type PlanItem
	} from '$lib/app/keep';
	import { entryKeep, nextItems, phoneRow, type KeptMark, type PhoneAct } from '$lib/app/keep-row';
	import { orderBooks } from '$lib/library/books';
	import { kindFacts } from '$lib/library/kinds';
	import { partDone } from '$lib/library/works';
	import { filmAction } from '$lib/library/film';
	import type { AddFacts, TakeOutFacts } from '$lib/server/works';
	import type { UnlinkFacts } from '$lib/server/catalogue';
	import type { PendingFailed, Refusal } from '$lib/server/dupes';
	import { withParam, readHref } from '$lib/library/links';
	import OpdsStrip from './OpdsStrip.svelte';
	import {
		BAND_SHELVES,
		SHELF_KEY,
		bandChips,
		bandOrder,
		collectionShelves,
		lastShelf,
		otherShelves,
		shelfLine
	} from '$lib/library/add-shelf';
	import {
		addedDetail,
		allToDownload,
		confirmLines,
		rowAction,
		type DownloadState
	} from '$lib/library/downloads';
	import {
		booksOf,
		bulkCounts,
		continueAction,
		continueCta,
		fileMeta,
		isBookSeries,
		rangeBetween,
		type SeriesEntry
	} from '$lib/library/series';

	let { data, form } = $props();
	lookAgain(() => data);
	// FIRST READ's band (doc/ONBOARDING.md, "The way back"): just after ADD it
	// takes the place of ADDED TO THE LIBRARY, with its UNDO, and the DOWNLOAD
	// row wears the ring while 07 is next.
	const readBand = $derived(
		!!data.start &&
			!!trail.step &&
			partOf(trail.step) === 'read' &&
			trailHere(trail.step, page.url.pathname)
	);
	const ring = $derived(trail.ring(data.start, page.url.pathname));
	// A refusal from MIGHT CONTINUE's sheet (`workMessage`) lands here only when
	// the sheet closed on it: the offer it was drawn with has gone.
	/**
	 * The answer the band's ✕ cleared: only that answer, so the next
	 * action's new `form` draws its own band.
	 */
	let droppedAnswer = $state.raw<typeof form>(null);
	const latest = $derived(form === droppedAnswer ? null : form);
	const dropAnswer = () => (droppedAnswer = form);
	const refusal = $derived(
		latest && 'message' in latest && typeof latest.message === 'string'
			? latest.message.toUpperCase()
			: latest && 'workMessage' in latest && typeof latest.workMessage === 'string'
				? latest.workMessage.toUpperCase()
				: ''
	);

	const series = $derived(data.series);
	const doujin = $derived(kindFacts(series.kind).grouping === 'books');
	const books = $derived(isBookSeries(series));

	// ---- series of books ---------------------------------------------------------------

	/**
	 * The book whose sheet is open (long-press), by id: the sheet reads the
	 * entry from the current data, so a rating or FAV it saves shows at once.
	 */
	let sheetBookId = $state<number | null>(null);
	/** The book whose tags are being edited (TAGS on its sheet), by id so it follows the data. */
	let tagsBookId = $state<number | null>(null);
	const tagsBook = $derived(
		tagsBookId === null ? null : (series.entries.find((e) => e.id === tagsBookId) ?? null)
	);
	const sheetBook = $derived(series.entries.find((e) => e.id === sheetBookId) ?? null);
	let reordering = $state(false);
	let order = $state<number[]>([]);
	let reviewing = $state(false);

	function startOrder() {
		// The books alone: reorderBooks appends an entry it was not given,
		// so an extra keeps its place behind the ordered books.
		order = booksOf(series.entries).map((e) => e.id);
		reordering = true;
	}

	function orderBy(mode: 'date' | 'title') {
		const byId = new Map(booksOf(series.entries).map((e) => [e.id, e]));
		order = orderBooks(
			order
				.map((id) => byId.get(id)!)
				.map((e) => ({ id: e.id, title: e.title, addedAt: e.addedAt })),
			mode
		).map((e) => e.id);
	}

	/** A book of this series opened on its own: its page grid. */
	function openBook(e: SeriesEntry) {
		sheetBookId = null;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path
		void goto(withParam(page.url, 'book', String(e.id)));
	}

	/** "SERIES CREATED · 6 BOOKS", from the grouping sheet's redirect. */
	const created = $derived(Number(page.url.searchParams.get('created')) || 0);
	/**
	 * A merged show's band: the redirect's own flag, whose UNDO is
	 * UNGROUP. Only while the journal is there: after an undo the band's URL
	 * can be stale, and a stale band must not offer a press that could reach
	 * the books' take-out.
	 */
	const mergedShow = $derived(
		!!data.merged && page.url.searchParams.get('merge') === '1' && created > 0
	);
	/**
	 * ADD TO A SHOW's band: the append the redirect names, while the show still
	 * holds it. Its UNDO takes out only the seasons that append brought.
	 */
	const appended = $derived.by(() => {
		const at = Number(page.url.searchParams.get('append'));
		if (!at || created <= 0) return null;
		return data.appends.find((a) => a.at === at) ?? null;
	});
	/** SEASONS · EDIT is open: a merged show's seasons, ✕ and UNGROUP. */
	let editingSeasons = $state(false);
	/**
	 * A take-out's band: the season the redirect names, while it is a series
	 * of its own and not back in the show. Its UNDO puts it back under the
	 * number it had.
	 */
	const takenOutSeason = $derived.by(() => {
		const id = Number(page.url.searchParams.get('out'));
		const from = Number(page.url.searchParams.get('from'));
		if (!id || !from || data.showSeasons.length < 2) return null;
		if (data.showSeasons.some((s) => s.seriesId === id)) return null;
		return { id, from };
	});
	/**
	 * SEASONS · EDIT's ↑ ↓: "3-2" is S3 become S2 (and S2 become S3). Its UNDO
	 * is the same swap from the other side. Only on a merged show with both.
	 */
	const renumbered = $derived.by(() => {
		const m = /^(\d+)-(\d+)$/.exec(page.url.searchParams.get('renumbered') ?? '');
		if (!m) return null;
		const [from, to] = [Number(m[1]), Number(m[2])];
		const n = data.showSeasons.length;
		if (Math.abs(from - to) !== 1 || from < 1 || to < 1 || from > n || to > n) return null;
		return { from, to };
	});
	/**
	 * SEASONS · EDIT's UNGROUP, landed on what was S1: the series it split, in
	 * their order, and the show's name. Its UNDO groups them again; it goes
	 * once this series is in a show again.
	 */
	const ungrouped = $derived.by(() => {
		const ids = (page.url.searchParams.get('ungrouped') ?? '').split(',').map(Number);
		if (ids.length < 2 || ids[0] !== data.series.id || data.showSeasons.length > 0) return null;
		if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return null;
		return { ids, name: page.url.searchParams.get('name') ?? '' };
	});
	/** Its UNDO is in flight: a second press is the 500 this band once caused. */
	let undoingShow = $state(false);
	const undoShow: SubmitFunction = () => {
		undoingShow = true;
		return async (args) => {
			try {
				await settleReplacing(args);
			} finally {
				undoingShow = false;
			}
		};
	};
	const added = $derived(page.url.searchParams.get('added'));
	// Grouped novels are counted by the volume (doc/BOOKS.md).
	const volumes = $derived(page.url.searchParams.get('unit') === 'volumes');
	const createdOrder = $derived(page.url.searchParams.get('order') ?? 'BY DATE ADDED');
	// GroupSheet's order reaches the URL as its English name, the identity;
	// the band draws it in the reader's language, and anything else as it came.
	const ORDER_WORDS: Record<string, () => string> = {
		'BY DATE ADDED': m.library_group_by_date_added,
		'BY TITLE': m.library_group_by_title,
		'BY HAND': m.library_group_by_hand
	};
	const orderWord = (o: string) => ORDER_WORDS[o]?.() ?? o;
	const takenOut = $derived(latest && 'takenOut' in latest ? latest.takenOut : null);
	/** MIGHT CONTINUE's REVIEW, once its sheet added this series (W7): the band and its UNDO. */
	const workJoined = $derived(
		latest && 'workJoined' in latest ? (latest.workJoined as AddFacts) : null
	);
	/** NOT THIS's key, so its band can offer UNDO. */
	const workOfferDismissed = $derived(
		latest && 'workOfferDismissed' in latest ? String(latest.workOfferDismissed) : null
	);
	/** REVIEW → on MIGHT CONTINUE <WORK>: the sheet, in ADD TO A WORK. */
	let reviewingWork = $state(false);
	/** ADD AS SEASON N on MIGHT BE SEASON N: the sheet, on that show. */
	let reviewingSeason = $state(false);
	/** Its NOT THIS's key, so the band can offer UNDO. */
	const seasonOfferDismissed = $derived(
		latest && 'seasonOfferDismissed' in latest ? String(latest.seasonOfferDismissed) : null
	);
	/** GROUP AS A WORK on an IN LIBRARY row: the other series, while its sheet is open. */
	let groupingForm = $state<GroupBook | null>(null);
	/** A film collection's GROUP →: the GROUP sheet with the parts in the library. */
	let groupingParts = $state(false);
	/** KIND's CHANGE: the switch's sheet, and the band its move answers with. */
	let kindOpen = $state(false);
	/** `at`: the switch's claim, which its UNDO posts back (doc/UNDO.md). */
	let kindSwitched = $state<{ done: string; where: string; undo: boolean; at?: number } | null>(
		null
	);
	/** Why nothing moved, in the server's words: a file began to download, a folder is there already. */
	const notSwitched = (result: ActionResult) =>
		// Lost with the tab that ran the server: the move may have been made.
		result.type === 'failure' && takenOver(result.data)
			? { done: unsure(editionHere(), 'change'), where: noAnswer(editionHere()), undo: false }
			: {
					done: m.edit_kind_not_switched(),
					where: String(
						(result.type === 'failure' && result.data?.message) || m.tv_servers_no_answer()
					).toUpperCase(),
					undo: false
				};
	/**
	 * The band after its UNDO: gone once the switch is taken back. A 200 that
	 * took nothing back (no record of the switch: a restart, or undone in
	 * another tab) says so instead of closing as if undone; a refusal
	 * (switched, linked or decided since) says why. Either way the UNDO goes.
	 */
	const kindUndone = (result: ActionResult) =>
		result.type !== 'success'
			? notSwitched(result)
			: result.data?.kindUndone === false
				? { done: m.edit_kind_not_switched(), where: m.undo_gone(), undo: false }
				: null;
	type MadeWork = { work: { name: string }; members: unknown[] };
	/**
	 * That sheet's answer, which the sheet hands over (see its `ondone`). It
	 * stands until the next navigation or the next action's answer, as a band
	 * read from `form` does: SvelteKit clears `form` on a navigation and reuses
	 * this component from one series to the next, so `made` is cleared by hand
	 * (`afterNavigate`) or BACK would draw it again. `refused` is its UNDO's
	 * refusal.
	 */
	let made = $state<{ facts: MadeWork; series: number; form: unknown; refused: string } | null>(
		null
	);
	const madeWork = $derived(
		made && made.series === data.series.id && made.form === form ? made : null
	);
	afterNavigate(() => {
		made = null;
	});
	/** `/?/undoWork` is the library's too: its answer is read here, not from `form`. */
	const undoMade: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update();
			if (result.type === 'success') made = null;
			else if (result.type === 'failure' && takenOver(result.data)) {
				// Lost with the tab that ran the server: it may have been undone.
				await invalidateAll();
				if (made) made.refused = notDone(editionHere(), 'undo');
			} else if (result.type === 'failure') {
				// `update()` re-reads the page only on a success, and a refusal means
				// what the rows drew has moved on.
				await invalidateAll();
				if (made) made.refused = String(result.data?.workMessage ?? m.series_page_could_not_undo());
			}
		};
	const markedThrough = $derived(latest && 'markedThrough' in latest ? latest.markedThrough : null);
	/** UNDO's answer: what it put back, and what had moved on since the press and was left. */
	const undoneThrough = $derived(latest && 'undoneThrough' in latest ? latest.undoneThrough : null);
	// UNLINK's band: what went, every column of it, so UNDO puts it back.
	const unlinked = $derived(
		latest && 'unlinked' in latest ? (latest.unlinked as UnlinkFacts) : null
	);
	// EDIT's band: the edit page's SAVE, left for this screen (held.svelte.ts).
	// This screen clears it: by its ✕, when another action is answered here,
	// and when it is left.
	/** A page the device kept from before a picture could be chosen has none of these. */
	const ownCovers = $derived(data.cover.own ?? {});
	const edited = $derived(heldEdit(data.series.id));
	$effect(() => {
		if (form) dropHeld(data.series.id);
	});
	beforeNavigate(({ from, to }) => {
		if (from && to?.url.pathname !== from.url.pathname) dropHeld(data.series.id);
	});
	/** Its UNDO's answer: what went back, and what had changed since and was left. */
	const undone = $derived(
		latest && 'undone' in latest && latest.undone ? editPutBack(latest.undone) : null
	);
	/**
	 * REFRESH's answer: what the source lists that no entry was.
	 * REFRESH never downloads, so the band says so and leaves NEXT or ALL to
	 * keep them — FOLLOW's own turn won't pick them up either, since they are
	 * no longer new to the source.
	 */
	const refreshed = $derived(
		latest && 'refreshed' in latest
			? (latest.refreshed as { kind: 'manga' | 'anime' | 'novel'; added: number })
			: null
	);
	/**
	 * The MOVED band (doc/MOVE.md): just after a move, the series screen says
	 * where it went, what changed, and UNDO. It goes when the screen is left.
	 */
	const movedDetail = $derived(
		data.moved
			? [
					data.moved.added
						? (movedUnit(series.kind) === 'EPISODE'
								? m.series_page_moved_added_episodes
								: m.series_page_moved_added_chapters)({
								count: data.moved.added,
								n: num(data.moved.added)
							})
						: '',
					data.moved.kept
						? typeof data.move.former?.name === 'string'
							? m.series_page_moved_kept({
									count: data.moved.kept,
									n: num(data.moved.kept),
									source: data.move.former.name.toUpperCase()
								})
							: m.series_page_moved_kept_old({ count: data.moved.kept, n: num(data.moved.kept) })
						: '',
					// MOVE BACK took chapters away: their highlights keep their copies.
					data.moved.lost ? lostLine(data.moved.lost) : ''
				]
					.filter(Boolean)
					.join(' · ') || m.series_page_moved_nothing()
			: ''
	);

	// A long press on a chapter row: it and everything before it, read. The
	// band that follows offers UNDO for exactly the chapters that changed.
	let throughForm = $state<HTMLFormElement | null>(null);
	let throughId = $state(0);
	async function markThrough(e: SeriesEntry) {
		throughId = e.id;
		await tick();
		throughForm?.requestSubmit();
	}
	const dismissedKey = $derived(latest && 'dismissed' in latest ? latest.dismissed : null);
	/** A film's one cell (its PLAY, its time left), as the panel's CTA has it. */
	const filmed = $derived(
		data.film?.film
			? filmAction(series.entries, data.film.facts?.runtime ?? null, Date.now())
			: null
	);
	/** The step CONTINUE stands on, the panel's own: the bar's ▶ offers the same. */
	const action = $derived(
		filmed ??
			(kindFacts(series.kind).medium === 'video'
				? animeContinue(series.entries)
				: continueAction(series))
	);
	/**
	 * The run's accent (W5; Work-Row B3): a part that is done makes CONTINUE
	 * quiet, and the WORK row offers the next part; a film watched is quiet
	 * too. The panel decides the same thing from `data.work` and the film, so
	 * the header's ▶ and the bar cannot disagree.
	 */
	const quiet = $derived((!!data.work && partDone(data.work.state)) || (filmed?.quiet ?? false));

	// ---- deleting ------------------------------------------------------------------
	let deletingSeries = $state(false);
	let deletingBook = $state<SeriesEntry | null>(null);
	/**
	 * A deleted series has no page to stay on: back where it was opened from,
	 * the way ← goes (src/lib/back.ts), so the shelf comes back as it was.
	 */
	async function leaveDeleted(r: ActionResult) {
		if (r.type !== 'success') return;
		deletingSeries = false;
		const steps = stepsBackTo(new URL(data.back.href, location.href));

		if (steps) history.go(-steps);
		else await goto(data.back.href, { replaceState: true });
	}

	// ---- compact top bar ---------------------------------------------------------
	// Once CONTINUE has scrolled away, the top bar carries the title and a ▶ cell.

	let cta = $state<HTMLElement | null>(null);
	/**
	 * MORE, the TV's way to the series' other rows (doc/TV.md, "The series
	 * screen"): the panel's sheet, opened from this bar, and what the cell
	 * draws (the panel's DETAILS marks). Never remembered: it opens closed.
	 */
	let moreOpen = $state(false);
	let more = $state<MoreMark>({ label: m.more_title(), ink: false, bar: null });
	let ctaVisible = $state(true);
	$effect(() => {
		if (!cta) return;
		const io = new IntersectionObserver(([e]) => (ctaVisible = e.isIntersecting), {
			rootMargin: '-80px 0px 0px 0px'
		});
		io.observe(cta);
		return () => io.disconnect();
	});

	// ---- selection -------------------------------------------------------------------

	let selecting = $state(false);
	/**
	 * The bulk bar's drawn height, published on `.series` as `--bulk-h` for the
	 * room it keeps under the list: a line under the cells (`.noted`) or a
	 * second row of them (`.wrap`) is `height: auto`, which CSS can't add up.
	 * Its border box, as the browser laid it out, to the fraction (a KEEP line
	 * makes the bar 119.39px): `offsetHeight` rounds to a whole pixel, which
	 * left the room short of the bar, and the room must hold the bar's top
	 * rule and its safe-area padding too. SaveBand reads the stack's height
	 * as exactly. On `.series`, the bar's ancestor, so it goes with the screen
	 * and SELECT, never on the root. 0 before the bar is measured: the room is
	 * then 76px.
	 */
	let bulkBox = $state<ResizeObserverSize[]>();
	const bulkH = $derived(bulkBox?.[0]?.blockSize ?? 0);
	/**
	 * Whether the details column is drawn beside the list. Only then are the two
	 * focus sections (doc/FOCUS.md, "Sections"): a lone list has nothing to be
	 * kept apart from, and as a section it would strand SELECT's fixed bulk bar,
	 * which sits over its bottom edge.
	 */
	const twoColumns = $derived(!selecting && !reordering && !data.book);
	const selected = new SvelteSet<number>();
	let anchor = $state<number | null>(null);
	let rangeArmed = $state(false);

	/**
	 * A book its server sends only whole: its download starts, and the
	 * download's page opens the reader once it is kept (doc/OPDS.md, "A book
	 * sent whole").
	 */
	async function keepThenOpen(id: number) {
		const body = new FormData();
		body.set('entry', String(id));
		await fetch('?/opdsKeepOne', {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		await goto(resolve('/read/[entry]/download', { entry: String(id) }));
	}

	/** A server's books not read here yet; a page held from before the field has none. */
	const notYet = $derived(data.opds?.notYet ?? []);

	function onrow(e: SeriesEntry) {
		// A tap on a chapter reads it; while selecting, it selects. A server's
		// book in a format not read here yet opens nothing.
		if (!selecting && !e.available && notYet.includes(e.id)) return;
		if (!selecting && !e.available && data.opds?.files.includes(e.id))
			return void keepThenOpen(e.id);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves
		if (!selecting) return void goto(readHref(e.id));
		if (rangeArmed && anchor !== null) {
			for (const id of rangeBetween(series.entries, anchor, e.id)) selected.add(id);
			rangeArmed = false;
		} else if (selected.has(e.id)) {
			selected.delete(e.id);
		} else {
			selected.add(e.id);
		}
		anchor = e.id;
	}

	function stopSelecting() {
		selecting = false;
		rangeArmed = false;
		anchor = null;
		selected.clear();
	}

	/**
	 * SELECT ended by a key (BACK, or OK on ✕: a click with no pointer behind
	 * it, `detail` 0): the header and the bulk bar go, and a pad on either
	 * would fall to the page with no mark. A row keeps it; otherwise the row
	 * last selected takes it, else the screen's start.
	 */
	async function endSelecting() {
		const was = document.activeElement;
		const last = anchor;
		stopSelecting();
		await tick();
		if (was instanceof HTMLElement && was !== document.body && was.isConnected) return;
		const to =
			(last !== null && document.querySelector<HTMLElement>(`[data-focus-id="entry-${last}"]`)) ||
			[...document.querySelectorAll<HTMLElement>('[data-focus-start]')].find(
				(el) => el.getClientRects().length > 0
			);
		if (to) placeFocus(to);
	}

	// BACK ends SELECT (doc/SERIES.md), but never under a sheet: back() runs the
	// steps before it closes a sheet, so BACK on a sheet over SELECT would end
	// the selection beneath it.
	$effect(() =>
		registerBack(() => {
			if (!selecting) return false;
			const sheet = [
				...document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"]')
			].some((d) => d.getClientRects().length > 0);
			if (sheet) return false;
			void endSelecting();
			return true;
		})
	);

	const counts = $derived(bulkCounts(series.entries, selected));

	// ---- sort, remembered per series on this device --------------------------------

	let descending = $state(false);
	const sortKey = $derived(`tsundoku:series-sort:${series.id}`);
	$effect(() => {
		try {
			descending = browser && localStorage.getItem(sortKey) === 'desc';
		} catch {
			descending = false;
		}
	});
	function setDescending(v: boolean) {
		descending = v;
		try {
			if (v) localStorage.setItem(sortKey, 'desc');
			else localStorage.removeItem(sortKey);
		} catch {
			// Storage unavailable: the flip still holds for this visit.
		}
	}

	// ---- device cache ------------------------------------------------------------------
	// Which entries are cached on this device (doc/OFFLINE.md): the reader keeps
	// the next chapters, and ↓ CACHE adds the selection. A hidden series is never
	// cached, nor anything while revealed or incognito.
	const cachedEntries = $derived(new Set(offline.entries[series.id] ?? []));
	const cachedCount = $derived(offline.cached[series.id] ?? 0);
	const mayCache = $derived(!series.hidden && !data.reveal && !data.incognito && offline.online);
	const toCache = $derived(
		mayCache
			? series.entries
					.filter((e) => selected.has(e.id) && e.available && !cachedEntries.has(e.id))
					.map((e) => e.id)
			: []
	);
	const toDrop = $derived([...selected].filter((id) => cachedEntries.has(id)));
	let caching = $state(false);
	/**
	 * A phone over Wi-Fi (doc/WIFI.md): plain http on a home address, where
	 * the browser keeps no offline storage, so ↓ CACHE can't work. Dimmed, with
	 * the one line after sign-in that says why. Known after hydration only.
	 */
	const noCache = $derived(browser && !window.isSecureContext);
	async function cacheSelection() {
		caching = true;
		try {
			await cacheMany(series.id, toCache, kindFacts(series.kind).medium === 'video', {
				hidden: series.hidden,
				reveal: data.reveal,
				incognito: data.incognito
			});
		} finally {
			caching = false;
		}
	}

	// ---- kept on the phone (doc/OFFLINE.md, "Kept on the phone") --------------------------
	// The phone and tablet app copies chosen chapters into its own storage as
	// real files. Only the app answers `keepState`, so in a browser, on the TV
	// and in LOCAL (which keeps nothing of itself) none of this is drawn, and
	// SELECT keeps today's ↓ CACHE.
	$effect(() => (__WEB_EDITION__ ? undefined : keeping.follow()));
	const meter = $derived(__WEB_EDITION__ ? null : keeping.state);
	const keepOn = $derived(!!meter);
	const tablet = $derived(keeping.tablet);
	const keptHere = $derived(meter?.series[String(series.id)]);
	/** What the computer would copy, with each item's size: read once a keeper answers. */
	let plan = $state<KeepPlan | null>(null);
	function readPlanNow(id: number) {
		void readPlan(id).then((p) => {
			if (series.id === id) plan = p;
		});
	}
	// Once per series a keeper answers for; again after each KEEP, since a
	// chapter downloaded meanwhile is a new item.
	$effect(() => {
		if (keepOn && !series.hidden) readPlanNow(series.id);
	});
	/** Each entry's item: a chapter's own, every chapter of a book its book's. */
	const itemOfEntry = $derived(
		new Map((plan?.items ?? []).flatMap((i) => i.entries.map((e) => [e, i] as const)))
	);
	const keptMarks = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derivation, never reactive state
		const out = new Map<number, KeptMark>();
		if (!keptHere) return out;
		for (const [entry, item] of itemOfEntry) {
			const st = keptHere.items[String(item.id)];
			const mark = entryKeep(st, item.entries.length > 1);
			if (!mark) continue;
			out.set(
				entry,
				mark.mark === 'fail' ? { ...mark, words: `✕ ${reasonWords(st?.r, tablet)}` } : mark
			);
		}
		// An item the plan has not listed yet (read before the plan arrived) is its entry's.
		for (const [id, st] of Object.entries(keptHere.items))
			if (!out.has(Number(id))) {
				const mark = entryKeep(st, false);
				if (mark) out.set(Number(id), mark);
			}
		return out;
	});
	/**
	 * Each entry's size while selecting, before anything is pressed: a
	 * chapter or an episode not yet kept. A book is kept whole, so its
	 * chapters say nothing of their own; its size is on KEEP THE BOOK.
	 */
	const keepSizes = $derived.by(() => {
		if (!selecting || !plan) return null;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derivation, never reactive state
		const out = new Map<number, string>();
		for (const i of plan.items)
			if (i.entries.length === 1 && i.bytes > 0 && !keptHere?.items[String(i.id)])
				out.set(i.entries[0], bytes(i.bytes));
		return out;
	});
	/** Reveal and incognito leave nothing on the device, and a hidden series is never kept. */
	const mayKeep = $derived(!series.hidden && !data.reveal && !data.incognito);
	/** SELECT's KEEP: the selection's items with a file, not kept or on their way; a book whole. */
	const toKeep = $derived.by(() => {
		if (!mayKeep || !plan) return [] as PlanItem[];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derivation, never reactive state
		const out = new Map<number, PlanItem>();
		for (const id of selected) {
			const item = itemOfEntry.get(id);
			if (item && !keptHere?.items[String(item.id)]) out.set(item.id, item);
		}
		return [...out.values()];
	});
	/** SELECT's REMOVE FROM PHONE: kept or on their way. Live in every mode: removing leaves less. */
	const toUnkeep = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derivation, never reactive state
		const out = new Set<number>();
		for (const id of selected) {
			const item = itemOfEntry.get(id);
			const key = item ? item.id : id;
			if (keptHere?.items[String(key)]) out.add(key);
		}
		return [...out];
	});
	const keepLine = $derived.by(() => {
		if (!meter) return '';
		if (series.hidden || data.reveal)
			return tablet ? m.keep_select_reveal_tablet() : m.keep_select_reveal_phone();
		if (data.incognito)
			return tablet ? m.keep_select_incognito_tablet() : m.keep_select_incognito_phone();
		return selectLine(toKeep, meter);
	});
	const phone = $derived(
		meter
			? phoneRow({
					plan,
					kept: keptHere,
					tablet,
					data: meter.data,
					hidden: series.hidden || !mayKeep
				})
			: null
	);
	let keepBusy = $state(false);
	async function keepNow(which: number[] | 'all') {
		keepBusy = true;
		try {
			await keepItems(series.id, which);
		} finally {
			keepBusy = false;
			keeping.kick();
			readPlanNow(series.id);
		}
	}
	async function unkeepNow(which: number[] | 'all' | 'read') {
		await unkeepItems(series.id, which);
		keeping.kick();
	}
	/** HIDE's first line where this phone keeps any of the series: it goes with the hide. */
	const hideKeptLine = $derived(
		keptHere && keptHere.kept > 0
			? (tablet ? m.keep_hide_kept_tablet : m.keep_hide_kept_phone)({
					n: num(keptHere.kept),
					size: bytes(keptHere.bytes, { zero: '0 B' })
				})
			: ''
	);
	/** RAISE THE LIMIT: SETTINGS › 09, where the limit is. */
	function raiseLimit() {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve()
		void goto(`${resolve('/settings')}#s-phone`);
	}
	let keepAllOpen = $state(false);
	let keepChoice = $state('all');
	const room = $derived(meter ? roomLeft(meter) : -1);
	const allItems = $derived(plan?.items ?? []);
	const allBytes = $derived(allItems.reduce((t, i) => t + Math.max(0, i.bytes), 0));
	const allFits = $derived(room < 0 || allBytes <= room);
	const fitting = $derived(thatFit(allItems, room));
	const unread = $derived(allItems.filter((i) => !i.read));
	function onphone(act: PhoneAct) {
		if (!plan) return;
		switch (act) {
			case 'next':
				void keepNow(nextItems(plan, keptHere?.items).map((i) => i.id));
				break;
			case 'book':
				void keepNow('all');
				break;
			case 'all':
				keepChoice = allFits ? 'all' : 'fit';
				keepAllOpen = true;
				break;
			case 'select':
				selecting = true;
				break;
			case 'remove-read':
				void unkeepNow('read');
				break;
			case 'remove-all':
				void unkeepNow('all');
				break;
			case 'stop':
				keepControl('stop', series.id);
				keeping.kick();
				break;
			default:
				keepControl(act, series.id);
				keeping.kick();
		}
	}
	const sheetTitle = $derived(
		tablet
			? m.keep_sheet_title_tablet({ n: num(allItems.length) })
			: m.keep_sheet_title_phone({ n: num(allItems.length) })
	);
	const sheetOptions = $derived(
		allFits
			? [
					{
						id: 'all',
						t: m.keep_sheet_all({ n: num(allItems.length) }),
						m: m.keep_sheet_all_meta({ size: sizeOf(allItems) || '—' })
					},
					...(unread.length && unread.length < allItems.length
						? [
								{
									id: 'unread',
									t: m.keep_sheet_unread({ n: num(unread.length) }),
									m: m.keep_sheet_unread_meta({
										size: sizeOf(unread) || '—',
										range: [unread[0].label, unread.at(-1)!.label]
											.filter((x, i, a) => a.indexOf(x) === i)
											.join('–')
											.toUpperCase()
									})
								}
							]
						: [])
				]
			: [
					...(fitting.length
						? [
								{
									id: 'fit',
									t: m.keep_sheet_fit({ n: num(fitting.length) }),
									m: sizeOf(fitting) || '—'
								}
							]
						: []),
					{
						id: 'all',
						t: m.keep_sheet_rest({ n: num(allItems.length) }),
						m: m.keep_sheet_rest_meta({
							size: sizeOf(allItems) || '—',
							wait: num(allItems.length - fitting.length)
						})
					}
				]
	);
	const sheetLines = $derived.by(() => {
		if (!meter) return [];
		const kept = bytes(meter.kept, { zero: '0 B' });
		const meterLine =
			meter.limit > 0
				? m.keep_sheet_meter({
						kept,
						limit: bytes(meter.limit),
						left: bytes(Math.max(0, room), { zero: '0 B' })
					})
				: m.keep_sheet_meter_none({ kept });
		if (!allFits)
			return [
				{
					t: m.keep_sheet_over({
						size: sizeOf(allItems) || '—',
						left: bytes(Math.max(0, room), { zero: '0 B' }),
						limit: bytes(meter.limit)
					}),
					strong: true
				},
				{ t: m.keep_nothing_removed() }
			];
		return [
			{ t: meterLine },
			{ t: meter.data === 'no' ? m.keep_sheet_wifi() : m.keep_sheet_kept() }
		];
	});
	const sheetGoCount = $derived(
		keepChoice === 'fit'
			? fitting.length
			: keepChoice === 'unread'
				? unread.length
				: allItems.length
	);
	async function keepFromSheet() {
		const which =
			keepChoice === 'fit'
				? fitting.map((i) => i.id)
				: keepChoice === 'unread'
					? unread.map((i) => i.id)
					: ('all' as const);
		await keepNow(which);
		keepAllOpen = false;
	}

	// ---- downloading (doc/DOWNLOADS.md) ----------------------------------------------------
	const dlStates = $derived(
		data.downloads.kind === 'ok'
			? new Map(
					Object.entries(data.downloads.states).map(([k, v]) => [Number(k), v as DownloadState])
				)
			: null
	);
	/** An edition that keeps nothing of this family: its doors to the queue go, and reading online stays. */
	const notHere = $derived('notHere' in data.downloads && !!data.downloads.notHere);
	const keepsIt = $derived(data.downloads.kind === 'ok' && !notHere);
	const canDownload = $derived(keepsIt && !!dlStates && offline.online);
	/**
	 * The series reads its chapters online here: the panel's CONTINUE and the
	 * bar's ▶ both ask it, as the rows do (a source the engine serves, or a
	 * server of the reader's own, which needs no engine; doc/OPDS.md, "In the
	 * library"). Offline nothing reads online; the rows say so on their own.
	 */
	const readsOnlineHere = $derived((!!dlStates || !!data.opds?.server) && offline.online);
	/**
	 * The bar's ▶: what the panel's CTA opens and says, decided once
	 * (`continueCta`): a folded book's edition, NO FILE and NOT READ YET dimmed
	 * and opening nothing, a book sent whole its download (`keepThenOpen`, as
	 * its row). The bar is never drawn under the outline.
	 */
	const go = $derived(
		continueCta({
			action,
			editions: data.editions,
			outline: false,
			anime: kindFacts(series.kind).medium === 'video',
			readOnline: readsOnlineHere,
			notYet,
			whole: data.opds?.files
		})
	);
	/** The bulk bar's DOWNLOAD: selected chapters it would queue or retry. */
	const toDownload = $derived(
		canDownload ? [...selected].filter((id) => rowAction(dlStates!.get(id)) !== null) : []
	);
	/**
	 * SELECT's REMOVE FILE, beside DOWNLOAD where the files are this device's own
	 * (doc/DOWNLOADS.md, "Removing a chapter"); null on the self-hosted app, whose
	 * files are a folder's. Offline and with no engine it still works: it only
	 * takes away.
	 */
	const removable = $derived(data.filesHere ? new Set(data.filesHere) : null);
	const toRemove = $derived(removable ? [...selected].filter((id) => removable.has(id)) : []);
	const allIds = $derived(dlStates ? allToDownload(series.entries, dlStates) : []);
	// An anime's ALL chooses its QUALITY, with each height's ABOUT size.
	let allQuality = $state(0);
	let sizes = $state<{
		sizes: { height: number; bytes: number | null }[];
		free: number | null;
	} | null>(null);
	$effect(() => {
		if (!data.anime || !data.confirmAll) return;
		allQuality ||= data.anime.quality;
		if (sizes) return;
		void fetch(resolve('/api/anime/series/[id]/sizes', { id: String(series.id) }))
			.then((r) => (r.ok ? r.json() : null))
			.then((j) => (sizes = j ?? { sizes: [], free: null }))
			.catch(() => (sizes = { sizes: [], free: null }));
	});
	const allConfirm = $derived(
		data.anime
			? animeConfirm({
					entries: series.entries,
					ids: allIds,
					elsewhere: data.downloads.kind === 'ok' ? data.downloads.queuedElsewhere : 0,
					each:
						sizes?.sizes.find((x) => x.height === allQuality)?.bytes ??
						sizes?.sizes.find((x) => x.height <= allQuality)?.bytes ??
						null,
					free: sizes?.free ?? null,
					folder: data.anime.folder
				})
			: confirmLines(
					series.entries,
					allIds,
					data.downloads.kind === 'ok' ? data.downloads.queuedElsewhere : 0,
					data.filesHere ? m.downloads_place() : undefined
				)
	);
	const downloaded = $derived(latest && 'downloaded' in latest ? latest.downloaded : null);
	// Live while the engine answers: only the downloading chapter moves; anything else reads the page again.
	const watching = $derived(canDownload);
	$effect(() => {
		if (!watching) return;
		// In a browser the queue runs in the tab that leads: another one took over,
		// so the old one's stream has ended and what it said is old.
		void engineState.now?.since;
		return watchQueue(() => void refreshUnlessLeaving());
	});
	let ledSince = engineState.now?.since ?? null;
	$effect(() => {
		const since = engineState.now?.since ?? null;
		if (since === null || since === ledSince) return;
		ledSince = since;
		void refreshUnlessLeaving();
	});
	/** ALL's confirmation lives in the URL; closing it takes the parameter away. */
	function closeAll(reload = false) {
		const u = new URL(page.url);
		u.searchParams.delete('download');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current, resolved path
		return goto(u, { replaceState: true, noScroll: true, keepFocus: true, invalidateAll: reload });
	}

	/**
	 * What DELETE does with the files. On the device itself they are erased, and
	 * only its own: a file in the reader's folder stays, so nothing is said of it.
	 */
	const filesGo = (ids: number[]) =>
		!removable
			? [filesOf('self', true)]
			: ids.some((id) => removable.has(id))
				? [filesOf(editionHere(), true)]
				: [];

	// `?edit=tags` (the library sheet's TAGS button) opens straight into editing.
	// svelte-ignore state_referenced_locally
	let editing = $state(data.editing);

	/**
	 * PUT ON A SHELF under ADDED TO THE LIBRARY (doc/SERIES.md,
	 * "Shelves in the ADDED band"): the user's shelves as chips, one tap each,
	 * several allowed, a second tap takes it off; the last one chosen on this
	 * device first (`SHELF_KEY`, read once, so the chips keep their places
	 * while the band is up). The rules are `add-shelf.ts`', the band /browse
	 * draws for a hidden ADD; the write is this screen's own `?/shelf`, the
	 * SHELVES sheet's. Past `BAND_SHELVES`, and for + NEW SHELF, the SHELVES
	 * sheet itself (`EditSheet`), which has both.
	 */
	let lastAdded = $state<number | null>(null);
	$effect(() => {
		try {
			lastAdded = lastShelf(localStorage.getItem(SHELF_KEY));
		} catch {
			lastAdded = null;
		}
	});
	const shelfKey = saveKeys.shelf;
	/** A chip's state: the stored one, or the one waiting on the device to be sent. */
	const addedOn = $derived(shelvesShown(series.id, series.collections));
	const addedChips = $derived(
		bandChips(bandOrder(collectionShelves(data.shelves), lastAdded), addedOn, BAND_SHELVES)
	);
	/** EDIT's sheet opened by the band's + NEW SHELF: straight to the name field. */
	let namingShelf = $state(false);
	/** Why the last chip's tap wrote nothing, drawn in the strip so the band and its UNDO stay. */
	let shelfRefused = $state('');
	/** A chip's post lost with the tab that ran the server: not known, so not "NOT SHELVED". */
	let shelfUnsure = $state('');
	/**
	 * A chip's post carries the page's own query (`added`, `queued`, `from`):
	 * without script its answer is a load of the action's URL, which would
	 * otherwise lose the band (the `?/undoSourceAdd` form needs `added` too).
	 */
	const shelfAction = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const q = new URLSearchParams(page.url.searchParams);
		for (const k of [...q.keys()]) if (k.startsWith('/')) q.delete(k);
		const rest = q.toString();
		return `?/shelf${rest ? `&${rest}` : ''}`;
	});
	/**
	 * A chip's answer. Put on: remembered as the last chosen once the write
	 * answered, read from what the form posted (`enhance` keeps the first
	 * submit function it is given), and the page read again without touching
	 * `form`. Refused (a shelf deleted elsewhere, the
	 * series gone after an UNDO in another tab): said in the strip and the
	 * page read again, never `form`, whose `message` would put a refusal band
	 * in place of ADDED TO THE LIBRARY and its UNDO.
	 */
	const shelfChosen: SubmitFunction = ({ formData, controller }) => {
		const id = String(formData.get('collection') ?? '');
		const putOn = formData.get('on') === '1';
		shelfRefused = '';
		shelfUnsure = '';
		// Only a chip waits: it names a shelf that exists, and sets it on or off,
		// so sent twice it stores the same. + NEW SHELF creates one, and is
		// never posted here (doc/OFFLINE.md, "Saves on it").
		const fields = { collection: id, on: putOn ? '1' : '0' };
		const url = `${resolve('/series/[id]', { id: String(series.id) })}?/shelf`;
		const asked = { hidden: series.hidden, reveal: data.reveal, incognito: data.incognito };
		const settle = id ? formSave(shelfKey(series.id, id), controller) : null;
		const shown = stillShown(navigating);
		return async ({ result, update }) => {
			if (settle && (await settle(result, url, fields, asked)) === 'queued') return;
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (settle && !shown()) return;
			if (result.type === 'failure' && takenOver(result.data)) {
				// Lost with the tab that ran the server: the shelf may have changed.
				shelfUnsure = notDone(editionHere(), 'change');
				await invalidateAll();
				return;
			}
			if (result.type === 'failure') {
				const said = result.data?.message;
				shelfRefused = typeof said === 'string' ? said : m.series_page_shelf_nothing();
				await invalidateAll();
				return;
			}
			if (result.type === 'error' && result.status === 404) {
				shelfRefused = m.series_page_shelf_gone();
				return;
			}
			if (result.type !== 'success') return update({ reset: false });
			if (putOn && lastShelf(id) !== null)
				try {
					localStorage.setItem(SHELF_KEY, id);
				} catch {
					// Storage unavailable: the shelf is still put on, only not offered first.
				}
			// The shelves read again, `form` left alone: applying `{ ok: true }`
			// would clear the bands beside the chips (FIRST 10's answer, …).
			await invalidateAll();
		};
	};
</script>

<svelte:head><title>{series.title} · tsundoku</title></svelte:head>

<div class="series" class:selecting style:--bulk-h={selecting && bulkH ? `${bulkH}px` : null}>
	{#if selecting}
		<header class="bar inverse" aria-label={m.browse_selection_label()}>
			<button
				type="button"
				class="cell x"
				aria-label={m.browse_stop_selecting()}
				data-focus-mark="in"
				onclick={(e) => (e.detail === 0 ? endSelecting() : stopSelecting())}>✕</button
			>
			<div class="mid count" aria-live="polite">
				{m.series_page_selected({ count: selected.size, n: num(selected.size) })}{rangeArmed
					? ` · ${m.series_page_tap_other_end()}`
					: ''}
			</div>
			<button
				type="button"
				class="cell"
				class:armed={rangeArmed}
				aria-pressed={rangeArmed}
				disabled={anchor === null}
				data-focus-mark="in"
				onclick={() => (rangeArmed = !rangeArmed)}>{m.series_page_range()}</button
			>
			<button
				type="button"
				class="cell"
				data-focus-mark="in"
				onclick={() =>
					series.entries.filter((e) => e.readAt === null).forEach((e) => selected.add(e.id))}
				>{m.series_page_all_unread()}</button
			>
		</header>
	{:else if reordering}
		<form
			method="POST"
			action="?/reorder"
			use:enhance={() =>
				async ({ update }) => {
					await update();
					reordering = false;
				}}
			class="bar inverse"
			aria-label={m.series_page_reorder_label()}
		>
			<button
				type="button"
				class="cell x"
				aria-label={m.series_page_reorder_cancel()}
				data-focus-mark="in"
				onclick={() => (reordering = false)}>✕</button
			>
			<div class="mid count">
				<span class="long"
					>{m.series_page_reorder_n({ n: num(booksOf(series.entries).length) })}</span
				><span class="short">{m.series_page_reorder()}</span>
			</div>
			<button type="button" class="cell" data-focus-mark="in" onclick={() => orderBy('date')}
				>{m.library_group_by_date()}</button
			>
			<button type="button" class="cell" data-focus-mark="in" onclick={() => orderBy('title')}
				>{m.library_group_by_title()}</button
			>
			{#each order as id (id)}<input type="hidden" name="entry" value={id} />{/each}
			<button type="submit" class="cell done" data-focus-mark="in">{m.browse_done()}</button>
		</form>
	{:else if data.book}
		<header class="bar" aria-label={m.series_page_book_label()}>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path -->
			<a class="cell back" href={withParam(page.url, 'book', null)} data-focus-mark="in">
				<span class="arrow">←</span>
				<span class="back-label">{series.title.toUpperCase()}</span>
			</a>
			<div class="mid title shown">{data.book.title}</div>
		</header>
	{:else}
		<header class="bar" class:compact={!ctaVisible} aria-label={m.library_sheet_label()}>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- data.back.href is a library URL built on the server -->
			<a
				class="cell back"
				href={data.back.href}
				use:backLink={{ word: data.back.label.toUpperCase(), back: m.name_back() }}
				data-focus-mark="in"
				data-focus-id="series-back"
			>
				<span class="arrow">←</span>
				<span class="back-label" data-back-word>{data.back.label.toUpperCase()}</span>
			</a>
			<div class="mid title">{series.title}</div>
			<!-- EDIT (doc/SERIES.md, "The edit page"): never folded, and never on a TV. -->
			<a
				class="cell edit-cell"
				href={resolve('/series/[id]/edit', { id: String(series.id) })}
				aria-label={m.edit_open()}
				data-focus-mark="in"
				data-focus-id="series-edit">{m.edit_word()}</a
			>
			<!-- eslint-disable svelte/no-navigation-without-resolve -- readHref() resolves -->
			<a
				class="cell go"
				class:dim={go.dimmed !== null}
				href={go.opens === null
					? undefined
					: go.whole
						? resolve('/read/[entry]/download', { entry: String(go.opens) })
						: readHref(go.opens)}
				data-sveltekit-preload-data={go.whole ? 'off' : undefined}
				onclick={(e) => {
					// A book sent whole: its download first, as its row; nothing preloaded
					// before it is asked for (SeriesPanel's `openWhole`).
					if (!go.whole || go.opens === null || e.button !== 0) return;
					if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
					e.preventDefault();
					void keepThenOpen(go.opens);
				}}
				aria-disabled={go.stop === 'inert' || undefined}
				tabindex={go.stop === 'inert' ? 0 : undefined}
				data-focus-mark="in"
				data-focus-id="series-continue"
				data-focus-start="true"
				>{quiet ? '↺' : '▶'}
				{quiet ? (filmed ? m.series_page_watch_again() : m.series_page_read_again()) : go.short}</a
			>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			<!-- MORE (TV-Series' bar): on a TV only, the one way to the rows the
			     panel's block leaves out; it opens the panel's own sheet. A mark
			     DETAILS would have shown is drawn on it and named in it. -->
			{#if twoColumns}
				<button
					type="button"
					class="cell more-cell"
					class:ink={more.ink}
					data-focus-mark="in"
					data-more
					aria-haspopup="dialog"
					aria-expanded={moreOpen}
					aria-label={more.label}
					onclick={() => (moreOpen = true)}
					>{m.more_title()}{#if more.bar !== null}<span class="more-bar" aria-hidden="true"
							><span style:width="{Math.round(more.bar * 100)}%"></span></span
						>{/if}</button
				>
			{/if}
			<NavLine />
		</header>
	{/if}

	<form method="POST" action="?/markThrough" use:enhance bind:this={throughForm} hidden>
		<input type="hidden" name="through" value={throughId} />
	</form>

	{#if readBand && data.addedFrom && !refusal}
		<StartTrail
			start={data.start}
			prefix={addedDetail(series.entries.length, data.addedQueued, !!data.anime)}
		>
			{#snippet extra()}
				<form method="POST" action="?/undoSourceAdd" use:enhance={replacing}>
					<input type="hidden" name="from" value={data.addedFrom} />
					<input type="hidden" name="origin" value={data.addedOrigin} />
					<!-- The ADD's claim (doc/UNDO.md): UNDO takes out only this ADD's series. -->
					<input type="hidden" name="claim" value={data.addedClaim ?? ''} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</StartTrail>
	{:else}
		<StartTrail start={data.start} />
	{/if}

	<!-- An action refused (a move, a take-out, a delete): it says why, never silently. -->
	{#if data.addedFrom && !refusal && !readBand}
		<!-- After adding: every chapter NOT DOWNLOADED, FIRST 10 offered below. -->
		<!-- ADD AND DOWNLOAD on the preview: what it queued, or that the queue didn't answer. -->
		<Band
			title={m.start_done_word_add()}
			detail={addedDetail(series.entries.length, data.addedQueued, !!data.anime)}
			ondismiss={() => clearBandUrl(SERIES_BANDS.added)}
		>
			{#snippet action()}
				<form method="POST" action="?/undoSourceAdd" use:enhance={replacing}>
					<input type="hidden" name="from" value={data.addedFrom} />
					<input type="hidden" name="origin" value={data.addedOrigin} />
					<!-- The ADD's claim (doc/UNDO.md): UNDO takes out only this ADD's series. -->
					<input type="hidden" name="claim" value={data.addedClaim ?? ''} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
		<!-- The web edition's first ADD: ask the browser to keep the library. -->
		{#if __WEB_EDITION__}<KeepAsk />{/if}
		<!-- PUT ON A SHELF: the band's second line, chips one tap each.
		     Its names are the shelves' own, N OTHER SHELVES and + NEW SHELF; nothing
		     here is named UNDO, HIDE, SHOW, MORE or ALL. -->
		<div class="added-shelves" role="group" aria-label={m.browse_put_on_shelf()}>
			<span class="ask" class:on={addedOn.size > 0}>{shelfLine(addedChips.chips, addedOn)}</span>
			{#each addedChips.chips as c (c.id)}
				<form method="POST" action={shelfAction} use:enhance={shelfChosen}>
					<input type="hidden" name="collection" value={c.id} />
					<input type="hidden" name="on" value={addedOn.has(c.id) ? '0' : '1'} />
					<button
						type="submit"
						class="chip"
						class:on={addedOn.has(c.id)}
						class:waits={saves.waiting.has(shelfKey(series.id, c.id))}
						aria-pressed={addedOn.has(c.id)}
						>{addedOn.has(c.id) ? '✓ ' : ''}{c.name.toUpperCase()}</button
					>
				</form>
			{/each}
			{#if addedChips.more > 0}
				<button type="button" class="chip" onclick={() => (editing = true)}
					>{otherShelves(addedChips.more)}</button
				>
			{/if}
			<button
				type="button"
				class="chip new"
				onclick={() => {
					namingShelf = true;
					editing = true;
				}}>{m.nav_new_shelf()}</button
			>
			{#if shelfRefused}<span class="refused"
					>{m.series_page_not_shelved({ why: shelfRefused.toUpperCase() })}</span
				>{/if}
			{#if shelfUnsure}<span class="refused">{shelfUnsure}</span>{/if}
		</div>
	{/if}
	{#if kindSwitched}
		<!-- The kind switch, done: what moved and where, and UNDO, which moves it back. -->
		<Band
			title={kindSwitched.done}
			detail={kindSwitched.where}
			ondismiss={() => (kindSwitched = null)}
		>
			{#snippet action()}
				{#if kindSwitched?.undo}
					<form
						method="POST"
						action="?/undoKindSwitch"
						use:enhance={() =>
							async ({ result, update }) => {
								kindSwitched = kindUndone(result);
								await update();
							}}
					>
						<input type="hidden" name="at" value={kindSwitched.at ?? ''} />
						<button type="submit">{m.start_undo()}</button>
					</form>
				{/if}
			{/snippet}
		</Band>
	{/if}
	{#if data.moved && !refusal}
		<!-- MOVE (doc/MOVE.md; Migrate-Moved): the same series, its new source, UNDO. -->
		<Band
			title={data.move.source
				? m.series_page_moved_to({ source: data.move.source.toUpperCase() })
				: m.series_page_moved_elsewhere()}
			detail={movedDetail}
			ondismiss={() => clearBandUrl(SERIES_BANDS.moved)}
		>
			{#snippet action()}
				<form method="POST" action="?/undoMove" use:enhance>
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if refusal}
		<Band title={refusal} detail={m.refused_nothing()} ondismiss={dropAnswer} />
	{:else if downloaded && downloaded.missing > 0}
		<!-- Chapters the source no longer lists, after one refresh: queued what it could. -->
		<Band
			title={m.series_page_not_at_source({
				count: downloaded.missing,
				n: num(downloaded.missing)
			})}
			detail={m.series_page_queued_rest({ count: downloaded.queued, n: num(downloaded.queued) })}
			ondismiss={dropAnswer}
		/>
	{/if}

	<!-- A library never asked about (an import, a picked folder) is asked about at its first download. -->
	{#if __WEB_EDITION__ && !data.addedFrom && downloaded && downloaded.queued > 0}<KeepAsk />{/if}

	{#if refreshed}
		<!-- REFRESH's answer: it downloads nothing, so the band names the way to keep them. -->
		<Band
			title={refreshed.added === 0
				? m.series_refresh_none()
				: kindFacts(refreshed.kind).medium === 'video'
					? m.series_refresh_new_episode({ count: refreshed.added, n: num(refreshed.added) })
					: m.series_refresh_new({ count: refreshed.added, n: num(refreshed.added) })}
			detail={refreshed.added === 0
				? m.series_refresh_none_detail()
				: notHere
					? m.not_yet_nothing_kept()
					: m.series_refresh_detail()}
			ondismiss={dropAnswer}
		/>
	{:else if markedThrough}
		<!-- EpisodeList's long press reaches it too: through-words.ts takes the kind. -->
		{@const words = markedWords(series.kind, markedThrough.ids.length, markedThrough.label)}
		<Band title={words.title} detail={words.detail} ondismiss={dropAnswer}>
			{#snippet action()}
				{#if markedThrough.ids.length > 0}
					<!-- Its own action: ?/mark read=0 is MARK UNREAD, which clears the place. -->
					<form method="POST" action="?/undoMarkThrough" use:enhance>
						<input type="hidden" name="facts" value={JSON.stringify(markedThrough.facts)} />
						<button type="submit">{m.start_undo()}</button>
					</form>
				{/if}
			{/snippet}
		</Band>
	{:else if undoneThrough && undoneThrough.kept > 0}
		<!-- A chapter read or marked since the press stays as it is. -->
		{@const words = putBackWords(series.kind, undoneThrough.undone, undoneThrough.kept)}
		<Band title={words.title} detail={words.detail} ondismiss={dropAnswer} />
	{:else if madeWork}
		<!-- OTHER FORMS' GROUP AS A WORK: the library's own band and UNDO. -->
		<Band
			title={m.offer_work_made({ name: madeWork.facts.work.name.toUpperCase() })}
			detail={madeWork.refused ||
				m.library_work_made_detail({
					count: madeWork.facts.members.length,
					n: num(madeWork.facts.members.length)
				})}
			ondismiss={() => (made = null)}
		>
			{#snippet action()}
				<form method="POST" action="/?/undoWork" use:enhance={undoMade}>
					<input type="hidden" name="kind" value="create" />
					<input type="hidden" name="facts" value={JSON.stringify(madeWork.facts)} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if workJoined}
		<!-- REVIEW's sheet added it (W7): the Work's name and the place it took, with UNDO. -->
		<Band
			title={typeof workJoined.workName === 'string'
				? m.series_page_joined({
						name: workJoined.workName.toUpperCase(),
						part: String(data.work?.part ?? '?')
					})
				: m.series_page_joined_work({ part: String(data.work?.part ?? '?') })}
			detail={m.series_page_joined_detail()}
			ondismiss={dropAnswer}
		>
			{#snippet action()}
				<form method="POST" action="?/undoAddToWork" use:enhance>
					<input type="hidden" name="facts" value={JSON.stringify(workJoined)} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if unlinked}
		<!-- UNLINK in EDIT's ENTRY: the band with UNDO. -->
		<Band
			title={m.series_page_unlinked({
				title: unlinked.title ? unlinked.title.toUpperCase() : m.series_page_the_entry()
			})}
			detail={unlinked.season !== null
				? m.series_page_unlinked_season({ season: String(unlinked.season) })
				: m.series_page_unlinked_detail()}
			ondismiss={dropAnswer}
		>
			{#snippet action()}
				<form method="POST" action="?/undoUnlink" use:enhance>
					<input type="hidden" name="facts" value={JSON.stringify(unlinked)} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if undone}
		<!-- What an EDIT's UNDO put back. -->
		<Band title={undone.title} detail={undone.detail} ondismiss={dropAnswer} />
	{:else if edited}
		<!-- A SAVE on the edit page: what changed and what it was, with the one UNDO. -->
		<Band
			title={edited.changed.length > 0
				? m.edit_done({
						what: edited.changed
							.map(
								(f) =>
									(f === 'cover' && edited.covers?.what) ||
									(f === 'kind' && kindChanged(edited.undo)) ||
									factWord(f)
							)
							.join(', ')
					})
				: m.edit_done_kept({ what: factList(keptFacts(edited.undo)) })}
			detail={edited.changed.length > 0 ? editedDetail(edited) : m.edit_done_kept_detail()}
			ondismiss={() => dropHeld(series.id)}
		>
			{#snippet action()}
				<!-- A synopsis can be long: multipart, which doesn't triple it. -->
				<form method="POST" action="?/undoEdit" enctype="multipart/form-data" use:enhance>
					<input type="hidden" name="facts" value={JSON.stringify(edited.undo)} />
					<button type="submit">{m.edit_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if takenOut}
		<Band
			title={m.series_page_taken_out({ title: takenOut.title?.toUpperCase() ?? '' })}
			detail={m.series_page_taken_out_detail()}
			ondismiss={dropAnswer}
		>
			{#snippet action()}
				<form method="POST" action="?/undoTakeOut" use:enhance>
					<input type="hidden" name="single" value={takenOut.single} />
					<input type="hidden" name="position" value={takenOut.position} />
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if renumbered}
		<!-- SEASONS · EDIT's ↑ ↓: two seasons swap numbers, and UNDO swaps them back. -->
		<Band
			title={m.series_page_renumbered({
				from: String(renumbered.from),
				to: String(renumbered.to)
			})}
			detail={m.series_page_renumbered_detail()}
			ondismiss={() => clearBandUrl(SERIES_BANDS.renumbered)}
		>
			{#snippet action()}
				<form method="POST" action="?/renumberSeasons" use:enhance={undoShow}>
					<input type="hidden" name="season" value={renumbered.to} />
					<input type="hidden" name="dir" value={renumbered.to < renumbered.from ? 'down' : 'up'} />
					<input type="hidden" name="undo" value="1" />
					<button type="submit" disabled={undoingShow}>{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if ungrouped}
		<!-- SEASONS · EDIT's UNGROUP: each season its own series again; UNDO groups them again. -->
		<Band
			title={m.series_page_ungrouped({
				count: ungrouped.ids.length,
				n: num(ungrouped.ids.length)
			})}
			detail={m.series_page_ungrouped_detail()}
			ondismiss={() => clearBandUrl(SERIES_BANDS.ungrouped)}
		>
			{#snippet action()}
				<form method="POST" action="?/regroupSeasons" use:enhance={undoShow}>
					<input type="hidden" name="ids" value={ungrouped.ids.join(',')} />
					<input type="hidden" name="name" value={ungrouped.name} />
					<button type="submit" disabled={undoingShow}>{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if takenOutSeason}
		<!-- SEASONS · EDIT's ✕: a series of its own again, and UNDO puts it back. -->
		<Band
			title={m.series_page_season_out({ season: String(takenOutSeason.from) })}
			detail={m.series_page_season_out_detail({ season: String(takenOutSeason.from) })}
			ondismiss={() => clearBandUrl(SERIES_BANDS.out)}
		>
			{#snippet action()}
				<form method="POST" action="?/putSeasonBack" use:enhance={undoShow}>
					<input type="hidden" name="series" value={takenOutSeason.id} />
					<input type="hidden" name="season" value={takenOutSeason.from} />
					<button type="submit" disabled={undoingShow}>{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if appended}
		<!-- ADD TO A SHOW: UNDO takes out only what came in. -->
		<Band
			title={m.series_page_appended({
				count: appended.seasons.length,
				n: num(appended.seasons.length),
				list: appended.seasons
					.map((n) => m.series_page_season_short({ season: String(n) }))
					.join(', ')
			})}
			detail={m.series_page_appended_detail({
				count: appended.seasons.length,
				n: num(appended.seasons.length)
			})}
			ondismiss={() => clearBandUrl(SERIES_BANDS.appended)}
		>
			{#snippet action()}
				<form method="POST" action="?/undoAppend" use:enhance={undoShow}>
					<input type="hidden" name="at" value={appended.at} />
					<button type="submit" disabled={undoingShow}>{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if mergedShow}
		<!-- GROUP AS ONE SHOW: one tile, one CONTINUE, and UNDO is UNGROUP. -->
		<Band
			title={m.series_page_merged({ count: created, n: num(created) })}
			detail={m.series_page_merged_detail()}
			ondismiss={() => clearBandUrl(SERIES_BANDS.merged)}
		>
			{#snippet action()}
				<form method="POST" action="?/ungroup" use:enhance={undoShow}>
					<input type="hidden" name="show" value="1" />
					<button type="submit" disabled={undoingShow}>{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{:else if created > 0 && !reordering && page.url.searchParams.get('merge') !== '1' && !page.url.searchParams.has('append')}
		<Band
			title={added
				? (volumes ? m.series_page_volumes_added : m.series_page_books_added)({
						count: created,
						n: num(created)
					})
				: (volumes ? m.series_page_created_volumes : m.series_page_created_books)({
						count: created,
						n: num(created)
					})}
			detail={added
				? m.series_page_at_end()
				: m.series_page_ordered({ order: orderWord(createdOrder) })}
			ondismiss={() => clearBandUrl(SERIES_BANDS.grouped)}
		>
			{#snippet action()}
				<form method="POST" action={added ? '?/undoAdd' : '?/ungroup'} use:enhance={replacing}>
					{#each (added ?? '').split(',').filter(Boolean) as id (id)}<input
							type="hidden"
							name="entry"
							value={id}
						/>{/each}
					<button type="submit">{m.start_undo()}</button>
				</form>
			{/snippet}
		</Band>
	{/if}

	<div class="body">
		{#if twoColumns}
			<div class="panel-col" data-focus-section="details">
				<SeriesPanel
					{series}
					ringDownload={ring === 'download'}
					highlights={data.highlights}
					readOnline={readsOnlineHere}
					{notYet}
					whole={data.opds?.files}
					onwhole={(id) => void keepThenOpen(id)}
					shelves={data.shelves}
					cached={cachedCount}
					kept={keptHere?.kept ?? 0}
					{phone}
					{onphone}
					keptLine={hideKeptLine}
					onhidden={(id) => {
						// The series pressed, not the one shown now: a late answer can follow a link.
						if (keeping.state) void unkeepItems(id, 'all').then(() => keeping.kick());
					}}
					bind:cta
					bind:moreOpen
					onmore={(m) => (more = m)}
					onedit={() => (editing = true)}
					ondelete={() => (deletingSeries = true)}
					suggestion={data.suggestion}
					{dismissedKey}
					onreview={() => (reviewing = true)}
					workOffer={data.workOffer}
					{workOfferDismissed}
					onworkreview={() => (reviewingWork = true)}
					seasonOffer={data.seasonOffer}
					{seasonOfferDismissed}
					onseasonreview={() => (reviewingSeason = true)}
					ocr={data.ocr}
					twin={data.twin}
					keptBoth={form && 'refused' in form && 'failed' in form
						? (form as unknown as { refused: Refusal[]; failed: PendingFailed[] })
						: null}
					words={data.words}
					editions={data.editions}
					link={data.link}
					tmdb={data.tmdb}
					film={data.film}
					onkind={data.kindPlans.length ? () => (kindOpen = true) : undefined}
					tracking={data.tracking}
					ranobe={data.ranobe}
					seasons={data.seasons}
					downloads={data.downloads}
					move={data.move}
					tagSource={data.tagSource}
					noVideo={data.move.band}
					work={data.work}
					merged={!!data.merged}
					show={data.showSeasons.length > 1 ? data.showSeasons : null}
					readMs={data.readMs}
					takenOut={latest && 'workTakenOut' in latest
						? {
								facts: latest.workTakenOut as TakeOutFacts,
								from: String(('workFrom' in latest && latest.workFrom) || '')
							}
						: null}
					{dropAnswer}
					hideFacts={latest && 'hideFacts' in latest
						? (latest.hideFacts as {
								hidden: number[];
								out: TakeOutFacts[];
								whole: number[];
								works: number;
							})
						: null}
				/>
			</div>
		{/if}
		<div class="list-col" data-focus-section={twoColumns ? 'list' : undefined}>
			{#if data.book}
				<!-- READ ONLINE: the book's own answer (`readsOnline`), and the engine
				     answering, as the panel and the list ask. -->
				<PageGrid
					{series}
					book={data.book}
					cover={data.cover}
					downloads={canDownload ? dlStates : null}
					readOnline={data.readOnline && data.downloads.kind !== 'down' && offline.online}
				/>
			{:else if books}
				<BookGrid
					{series}
					own={ownCovers}
					{reordering}
					bind:order
					onbook={openBook}
					onlong={(e) => (sheetBookId = e.id)}
					onorder={startOrder}
				/>
			{:else if doujin}
				<PageGrid {series} cover={data.cover} editions={data.editions} />
			{:else if data.film?.film}
				<!-- A film has no list: its column is the stage. -->
				<FilmStage
					seriesId={series.id}
					hue={series.hue}
					facts={data.film.facts}
					collection={data.film.surround?.kind === 'collection' ? data.film.surround.view : null}
					genres={series.tags.filter((t) => t.namespace === 'genre').map((t) => t.value)}
					tagSource={data.tagSource}
					ongroup={() => (groupingParts = true)}
				/>
			{:else if kindFacts(series.kind).medium === 'video'}
				<EpisodeList
					{series}
					{selecting}
					{selected}
					cached={cachedEntries}
					kept={keepOn ? keptMarks : null}
					sizes={keepOn && mayKeep ? keepSizes : null}
					{onrow}
					onselect={() => (selecting = true)}
					onlong={markThrough}
					downloads={dlStates}
					around={data.film?.surround?.kind === 'seasons'
						? showAround(data.film.surround.view)
						: data.around}
					tagSource={data.tagSource}
					otherForms={data.otherForms?.rows ?? null}
					ongroup={(b) => (groupingForm = b)}
					onseasons={data.showSeasons.length > 1 ? () => (editingSeasons = true) : undefined}
					show={data.showSeasons.length > 1 ? data.showSeasons : null}
				/>
			{:else}
				{#if data.opds}<OpdsStrip opds={data.opds} keeping={data.opdsKeep} />{/if}
				<EntryList
					{series}
					own={ownCovers}
					{selecting}
					{selected}
					cached={cachedEntries}
					kept={keepOn ? keptMarks : null}
					sizes={keepOn && mayKeep ? keepSizes : null}
					bind:descending={() => descending, setDescending}
					{onrow}
					onselect={() => (selecting = true)}
					onlong={markThrough}
					downloads={dlStates}
					{canDownload}
					readOnline={!!dlStates || !!data.opds?.server}
					{notYet}
					otherForms={data.otherForms?.rows ?? null}
					ongroup={(b) => (groupingForm = b)}
				/>
			{/if}
		</div>
	</div>

	{#if selecting}
		<form
			method="POST"
			action="?/mark"
			use:enhance={({ action }) => {
				const removing = action.search === '?/removeFiles' ? [...toRemove] : [];
				return async ({ result, update }) => {
					// The reader's own second copy goes too (↓ CACHE), or the space doesn't come back.
					if (result.type === 'success' && removing.length) await dropMany(removing);
					await update({ reset: false });
				};
			}}
			class="bulk"
			class:wrap={(keepsIt && !!dlStates) || !!removable?.size}
			class:noted={(noCache && !keepOn) || (keepOn && !!keepLine)}
			bind:borderBoxSize={bulkBox}
		>
			{#each [...selected] as id (id)}<input type="hidden" name="entry" value={id} />{/each}
			{#if keepsIt && dlStates}
				<!-- DOWNLOAD first, counted like the others. -->
				<button type="submit" formaction="?/download" disabled={toDownload.length === 0}>
					<span>{m.start_mini_download()}</span><span class="n">{toDownload.length}</span>
				</button>
			{/if}
			{#if removable?.size || (removable && keepsIt)}
				<button type="submit" formaction="?/removeFiles" disabled={toRemove.length === 0}>
					<span>{m.downloads_remove()}</span><span class="n">{toRemove.length}</span>
				</button>
			{/if}
			<button type="submit" name="read" value="1" disabled={counts.markRead === 0}>
				<span>{m.series_page_mark_read()}</span><span class="n">{counts.markRead}</span>
			</button>
			<button type="submit" name="read" value="0" disabled={counts.markUnread === 0}>
				<span>{m.series_page_mark_unread()}</span><span class="n">{counts.markUnread}</span>
			</button>
			{#if keepOn}
				<!-- In the app, a pick made by hand is meant to stay: KEEP ON PHONE and
				     REMOVE FROM PHONE take ↓ CACHE's place (doc/OFFLINE.md, "Kept on the
				     phone"), counted the same way. No https needed, so no Wi-Fi line. -->
				<button
					type="button"
					class="cache"
					data-keep-select
					disabled={toKeep.length === 0 || keepBusy}
					onclick={() => keepNow(toKeep.map((i) => i.id))}
				>
					<span
						>{keepBusy ? m.keep_keeping() : tablet ? m.keep_on_tablet() : m.keep_on_phone()}</span
					><span class="n">{toKeep.length}</span>
				</button>
				<button
					type="button"
					class="cache"
					data-unkeep-select
					disabled={toUnkeep.length === 0}
					onclick={() => unkeepNow(toUnkeep)}
				>
					<span>{tablet ? m.keep_remove_tablet() : m.keep_remove_phone()}</span><span class="n"
						>{toUnkeep.length}</span
					>
				</button>
				{#if keepLine}
					<div class="no-cache" data-keep-line>{keepLine}</div>
				{/if}
			{:else}
				<!-- The device cache (doc/OFFLINE.md): counts are what each would change. -->
				<button
					type="button"
					class="cache"
					disabled={noCache || toCache.length === 0 || caching}
					onclick={cacheSelection}
				>
					<span>{caching ? m.series_page_caching() : m.series_page_cache()}</span><span class="n"
						>{toCache.length}</span
					>
				</button>
				<button
					type="button"
					class="cache"
					disabled={noCache || toDrop.length === 0}
					onclick={() => dropMany(toDrop)}
				>
					<span>{m.series_page_remove_cache()}</span><span class="n">{toDrop.length}</span>
				</button>
			{/if}
			{#if noCache && !keepOn}
				<div class="no-cache">{m.series_page_no_cache()}</div>
			{/if}
		</form>
	{/if}
</div>

<!-- ALL N asks first (Keep-on-phone 1B, 3E): the total, a second choice, and what
     it leaves under the limit; a pick that doesn't fit offers the part that does. -->
<KeepSheet
	open={keepAllOpen && !!plan}
	title={sheetTitle}
	options={sheetOptions}
	bind:chosen={keepChoice}
	lines={sheetLines}
	left={allFits ? undefined : { label: m.keep_raise(), onclick: raiseLimit }}
	right={{ label: m.keep_sheet_go({ n: num(sheetGoCount) }), onclick: keepFromSheet }}
	onclose={() => (keepAllOpen = false)}
/>

<BookSheet
	{series}
	book={sheetBook}
	others={data.otherSeries}
	onclose={() => (sheetBookId = null)}
	onpages={openBook}
	ondelete={(b) => {
		sheetBookId = null;
		deletingBook = b;
	}}
	ontags={(b) => {
		sheetBookId = null;
		tagsBookId = b.id;
	}}
/>

<!-- ALL N asks first, with the count, the size and the queue it joins; NEXT 10 never does. -->
<ConfirmSheet
	open={keepsIt && data.confirmAll && allIds.length > 0}
	title={allConfirm.title}
	lines={allConfirm.lines}
	confirm={m.series_page_download_n({ n: num(allIds.length) })}
	action="?/download"
	fields={data.anime ? { which: 'all', quality: String(allQuality) } : { which: 'all' }}
	onclose={() => void closeAll()}
	ondone={() => closeAll(true)}
	extra={data.anime ? qualityChoice : undefined}
/>

{#snippet qualityChoice()}
	<div class="q-row">
		<div class="q-label">{m.settings_row_quality()}</div>
		<div class="q-body">
			<div class="q-seg">
				{#each [1080, 720, 360] as h (h)}
					{@const b = sizes?.sizes.find((x) => x.height === h)?.bytes ?? null}
					<button type="button" class:on={allQuality === h} onclick={() => (allQuality = h)}>
						<span>{h}P</span><span class="q-s">{b ? bytes(b * allIds.length) : '…'}</span>
					</button>
				{/each}
			</div>
			<div class="q-note">
				{m.series_page_quality_note({
					quality: String(data.anime?.quality ?? ''),
					count: allIds.length,
					n: num(allIds.length)
				})}
			</div>
		</div>
	</div>
{/snippet}

<!-- Deleting asks first (doc/DELETING.md). -->
<DeleteSheet
	open={deletingSeries}
	title={m.series_page_delete_title({ title: series.title.toUpperCase() })}
	lines={[
		entriesLine(series.entries),
		...filesGo(series.entries.map((e) => e.id)),
		HISTORY_GOES,
		m.series_page_no_return()
	]}
	confirm={m.library_bar_delete()}
	action="?/delete"
	fields={{}}
	highlights={data.highlights?.n ?? 0}
	copy={Object.values(data.copies).find((c) => c.alone) ?? null}
	why={m.library_delete_highlights_stay()}
	onclose={() => (deletingSeries = false)}
	ondone={leaveDeleted}
/>
<DeleteSheet
	open={deletingBook !== null}
	title={deletingBook?.title
		? m.series_page_delete_title({ title: deletingBook.title.toUpperCase() })
		: m.series_page_delete_this_book()}
	lines={[
		m.series_page_book_from({
			title: series.title.toUpperCase(),
			meta: deletingBook ? fileMeta([deletingBook]) : ''
		}),
		...filesGo(deletingBook ? [deletingBook.id] : []),
		m.series_page_keeps_other_books(),
		m.series_page_no_return()
	]}
	confirm={m.series_page_delete_book()}
	action="?/deleteBook"
	fields={{ entry: String(deletingBook?.id ?? '') }}
	highlights={deletingBook ? (data.highlights?.byEntry[deletingBook.id] ?? 0) : 0}
	copy={deletingBook ? (data.copies[deletingBook.id] ?? null) : null}
	why={m.series_page_book_highlights_stay()}
	onclose={() => (deletingBook = null)}
	ondone={async (r) => {
		deletingBook = null;
		// The series' last book: the series went with it.
		if (r.type === 'redirect') await goto(r.location, { replaceState: true });
		else await invalidateAll();
	}}
/>

{#if data.workOffer}
	<!-- MIGHT CONTINUE's REVIEW → (W7): ADD TO A WORK, this series last and ticked. -->
	<GroupSheet
		open={reviewingWork}
		books={[data.workOffer.series]}
		existing={[]}
		answers={['work']}
		existingWorks={[
			{
				id: data.workOffer.workId,
				name: data.workOffer.name,
				createdAt: data.workOffer.createdAt,
				series: data.workOffer.parts.length
			}
		]}
		offer={{
			workId: data.workOffer.workId,
			name: data.workOffer.name,
			part: data.workOffer.part,
			key: data.workOffer.key,
			parts: data.workOffer.parts
		}}
		onclose={() => (reviewingWork = false)}
	/>
{/if}

{#if data.seasonOffer}
	<!-- MIGHT BE SEASON N's ADD AS SEASON N: ADD TO A SHOW on that show with
	     this series ticked and last, or ONE SHOW · NEW SERIES with the anime
	     it would be merged with. -->
	<GroupSheet
		open={reviewingSeason}
		books={data.seasonOffer.books}
		existing={[]}
		answers={['show', 'work']}
		seasonOffer={{
			showId: data.seasonOffer.showId,
			merged: data.seasonOffer.merged,
			season: data.seasonOffer.season,
			key: data.seasonOffer.key,
			newcomer: data.series.id
		}}
		onclose={() => (reviewingSeason = false)}
	/>
{/if}

{#if data.otherForms}
	<!-- OTHER FORMS' GROUP AS A WORK: both series picked, this one first;
	     ORDER, the name and UNDO are the flow's own. -->
	<GroupSheet
		open={groupingForm !== null}
		books={groupingForm ? [data.otherForms.self, groupingForm] : [data.otherForms.self]}
		existing={[]}
		answers={['work']}
		ondone={(answer) => {
			groupingForm = null;
			if (answer?.made)
				made = { facts: answer.made as MadeWork, series: data.series.id, form, refused: '' };
		}}
		onclose={() => (groupingForm = null)}
	/>
{/if}

{#if data.kindPlans.length}
	<KindSheet
		open={kindOpen}
		title={data.series.title}
		source={data.series.tags.find((t) => t.namespace === 'source')?.value ?? data.series.source}
		kind={data.series.kind}
		plans={data.kindPlans}
		onclose={() => (kindOpen = false)}
		ondone={async (result) => {
			kindOpen = false;
			const done = (result.type === 'success' ? result.data?.kindSwitched : undefined) as
				{ done: string; where: string; at: number } | undefined;
			kindSwitched = done ? { ...done, undo: true } : notSwitched(result);
			await invalidateAll();
		}}
	/>
{/if}

{#if data.film?.groupBooks.length}
	<!-- A film collection's GROUP →: the parts in the library ticked
	     in TMDB's order, free to reorder; a Work, never a chain. -->
	<GroupSheet
		open={groupingParts}
		books={data.film.groupBooks}
		existing={[]}
		answers={['work']}
		ondone={(answer) => {
			groupingParts = false;
			if (answer?.made)
				made = { facts: answer.made as MadeWork, series: data.series.id, form, refused: '' };
		}}
		onclose={() => (groupingParts = false)}
	/>
{/if}

{#if data.suggestion}
	<GroupSheet
		open={reviewing}
		suggested
		books={data.suggestion.books}
		existing={data.otherSeries}
		onclose={() => (reviewing = false)}
	/>
{/if}

{#if data.showSeasons.length > 1}
	<SeasonsSheet
		open={editingSeasons}
		seasons={data.showSeasons}
		entries={series.entries}
		onclose={() => (editingSeasons = false)}
	/>
{/if}

<EditSheet
	open={editing}
	{series}
	shelves={data.shelves}
	naming={namingShelf}
	tagMessage={form && 'tagMessage' in form ? form.tagMessage : undefined}
	onclose={() => {
		editing = false;
		namingShelf = false;
	}}
/>
<!-- A book's own tags (doc/BOOKS.md): the same sheet, the book's tags only. -->
<EditSheet
	open={tagsBook !== null}
	{series}
	shelves={data.shelves}
	book={tagsBook}
	tagMessage={form && 'tagMessage' in form ? form.tagMessage : undefined}
	onclose={() => (tagsBookId = null)}
/>

<style>
	/* PUT ON A SHELF: the band's second line, as /browse's AddedBand
	   draws it: the Band's panel and hairline, chips as ShelfPicker's. */
	.added-shelves {
		flex-shrink: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px var(--pad) 12px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.added-shelves .ask {
		font: var(--type-meta);
		color: var(--text-2);
		margin-right: 4px;
	}
	.added-shelves .ask.on {
		color: var(--text-1);
	}
	.added-shelves form {
		display: flex;
	}
	.added-shelves .chip {
		height: 40px;
		padding: 0 12px;
		display: flex;
		align-items: center;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		text-decoration: none;
		white-space: nowrap;
		cursor: pointer;
	}
	/* At the right end, under UNDO: a remote's ↓ from UNDO lands in the strip,
	   and ← walks the chips (doc/FOCUS.md: a stop overlapping across the way wins). */
	.added-shelves .chip.new {
		margin-left: auto;
	}
	/* Waiting on the device to be sent: Index's "not stored yet", dashed. */
	.added-shelves .chip.waits {
		border-style: dashed;
	}
	.added-shelves .chip.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.added-shelves .refused {
		font: var(--type-meta);
		color: var(--text-1);
	}

	/* An anime's ALL: QUALITY, as Index Anime Series' confirm draws it. */
	.q-row {
		display: flex;
		align-items: stretch;
		border-bottom: var(--hairline);
	}
	.q-label {
		display: flex;
		align-items: center;
		width: 120px;
		padding-left: 24px;
		box-sizing: border-box;
		flex-shrink: 0;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		border-right: var(--hairline);
	}
	.q-body {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px 18px;
	}
	.q-seg {
		display: flex;
		border: 1px solid var(--line-2);
		height: 56px;
		font: 500 14px var(--font-mono);
	}
	.q-seg button {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 4px;
		border: 0;
		border-left: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: inherit;
		cursor: pointer;
	}
	.q-seg button:first-child {
		border-left: 0;
	}
	.q-seg button.on {
		background: var(--text-1);
		color: var(--surface-page);
	}
	.q-s {
		font-weight: 400;
		font-size: 12px;
	}
	.q-note {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}

	.series {
		display: flex;
		flex-direction: column;
		flex: 1;
		--list-top: var(--header-h);
	}
	/* The bulk bar's room, as tall as the bar really is (a line under its
	   cells or a second row of them makes it taller than 76px), and a failed
	   save's stack under it (doc/WAITING.md). Below 1024px the list is in the
	   page's flow, so the room ends the page; from 1024px it is the list
	   column's own (below). */
	.series.selecting {
		padding-bottom: calc(var(--bulk-h, 76px) + var(--save-band-h, 0px));
	}

	/* ---- top bar ---- */
	.bar {
		position: sticky;
		top: 0;
		z-index: 5;
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: var(--header-h);
		border-bottom: var(--hairline);
		background: var(--surface-page);
	}
	.bar.inverse {
		background: var(--surface-inverse);
		color: var(--text-inverse);
		border-bottom: 0;
	}
	.cell {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: transparent;
		color: inherit;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	.cell:disabled {
		cursor: default;
	}
	.bar:not(.inverse) .cell.back {
		border-right: var(--hairline);
		color: var(--text-1);
	}
	.inverse .cell {
		border-left: 1px solid var(--text-2);
	}
	.inverse .cell.x {
		border-left: 0;
		border-right: 1px solid var(--text-2);
		font: 500 18px var(--font-mono);
	}
	.inverse .cell:disabled {
		opacity: 0.4;
	}
	.cell.done {
		background: var(--accent);
		color: var(--on-accent);
	}
	.mid .short {
		display: none;
	}
	@media (max-width: 599px) {
		.mid .long {
			display: none;
		}
		.mid .short {
			display: inline;
		}
	}
	.title.shown {
		visibility: visible;
	}
	.cell.armed {
		background: var(--accent);
		color: var(--on-accent);
	}
	.arrow {
		font-size: 17px;
	}
	.mid {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
	}
	.count {
		font: 500 17px var(--font-mono);
	}
	.title {
		font: 500 17px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		visibility: hidden;
	}
	/* EDIT keeps its place beside ▶ whether or not the bar is compact. */
	.edit-cell {
		border-left: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.go {
		display: none;
		text-decoration: none;
		background: var(--accent);
		color: var(--on-accent);
	}
	/* Compact: CONTINUE has scrolled away, so the bar carries title and ▶. */
	.bar.compact .title {
		visibility: visible;
	}
	.bar.compact .go {
		display: flex;
	}
	/* NOT READ YET or NO FILE: dimmed and inert, as the panel's CTA is. */
	.go.dim {
		opacity: 0.4;
	}
	.bar.compact .back-label {
		display: none;
	}
	/* MORE is the TV's (its query, below): elsewhere the rows are in the panel. */
	.more-cell {
		display: none;
	}
	@media (max-width: 599px) {
		.back-label {
			font-size: 13px;
		}
		.edit-cell {
			padding: 0 14px;
		}
		.bar.compact .mid {
			padding: 0 10px;
		}
	}

	/* ---- frame: header above the list in portrait, a panel beside it in landscape ---- */
	.body {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
	}
	.list-col {
		min-width: 0;
	}
	/* A failed save's stack is pinned over the foot of the screen, so the list
	   keeps its height as room under its last row, and whatever ends a list (an
	   extra's link, the last row) is pressed above it (doc/WAITING.md, "The
	   stack covers nothing"). Below 1024px the column is in the page's flow and
	   lengthens it; from 1024px it is the column's own scroll, and the details
	   column beside it keeps the same room at its own foot (below). Only from
	   1024px: under it the details sit above the list in the page's flow, and
	   the list's room already ends the page. Nothing while no band is up, not
	   while selecting, whose room counts the stack already, and not on a TV
	   (below). */
	.series:not(.selecting) .list-col {
		padding-bottom: var(--save-band-h, 0px);
	}
	@media (min-width: 1024px) {
		.series {
			--list-top: 0px;
		}
		.body {
			flex-direction: row;
			height: calc(100dvh - var(--header-h) - var(--banner-h, 0px) - var(--bands-h, 0px));
			flex: none;
		}
		.panel-col {
			flex-shrink: 0;
			width: 440px;
			overflow-y: auto;
			border-right: var(--hairline);
			/* Not drawn while selecting, so no :not(.selecting) here. */
			padding-bottom: var(--save-band-h, 0px);
		}
		.list-col {
			flex: 1;
			overflow-y: auto;
			--rail-h: calc(100dvh - var(--header-h) - var(--banner-h, 0px) - var(--bands-h, 0px) - 52px);
		}
		/* The list scrolls inside its column here, and the body is the window's
		   height, so the bar's room goes at the column's own foot: on the page
		   it made the window scroll too, the last row stayed under the bar at
		   the column's end until it did, and then the top bar covered the
		   column's top by as much. One scroll, the column's, reaches the end. */
		.series.selecting {
			padding-bottom: 0;
		}
		.series.selecting .list-col {
			padding-bottom: calc(var(--bulk-h, 76px) + var(--save-band-h, 0px));
		}
	}

	/* ---- bulk bar ---- */
	/* On a failed save's stack, not under it (doc/WAITING.md, "The stack covers nothing"). */
	.bulk {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: var(--save-band-h, 0px);
		z-index: 10;
		display: flex;
		height: 76px;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		padding-bottom: env(safe-area-inset-bottom);
	}
	.bulk button {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 5px;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.bulk button:last-child {
		border-right: 0;
	}
	.bulk button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.bulk button:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* Over Wi-Fi (doc/WIFI.md): the reason under the row, the cache cells at 0.35. */
	.bulk.noted {
		flex-wrap: wrap;
		height: auto;
	}
	.bulk.noted:not(.wrap) button {
		height: 76px;
	}
	.bulk.noted button.cache:disabled {
		opacity: 0.35;
	}
	.no-cache {
		flex-basis: 100%;
		grid-column: 1 / -1;
		padding: 10px 16px 14px;
		border-top: var(--hairline);
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.bulk .n {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	@media (max-width: 599px) {
		.bulk button {
			font-size: 12px;
		}
		/* Five actions don't fit 360: two rows of cells, as the library's. */
		.bulk.wrap {
			display: grid;
			grid-template-columns: repeat(3, 1fr);
			height: auto;
		}
		.bulk.wrap button {
			height: 60px;
			border-bottom: var(--hairline);
		}
	}

	/* ---- the TV ----------------------------------------- */
	@media (pointer: none) and (min-width: 900px) {
		.bar {
			margin-top: var(--safe-y);
		}
		/* A TV types nothing, so it has no way to the page. */
		.edit-cell {
			display: none;
		}
		/* MORE at the bar's right end, ruled off what is before it. Something
		   that needs the user (DETAILS' ink) is an 8px ink square before the
		   word; running work, 3px of accent along its foot. */
		.more-cell {
			position: relative;
			display: flex;
			margin-left: auto;
			/* The word ends on the safe margin, as ← LIBRARY starts on it. */
			padding: 0 var(--pad) 0 22px;
			border-left: var(--hairline);
			color: var(--text-1);
		}
		.more-cell.ink::before {
			content: '';
			width: 8px;
			height: 8px;
			flex-shrink: 0;
			background: var(--text-1);
		}
		.more-bar {
			position: absolute;
			left: 0;
			right: 0;
			bottom: 0;
			height: 3px;
			background: var(--line-1);
		}
		.more-bar > span {
			display: block;
			height: 3px;
			background: var(--accent);
		}
		.cell {
			font: var(--type-control);
			letter-spacing: 0.02em;
		}
		.mid {
			padding: 0 22px;
		}
		.title {
			font: var(--type-row);
		}
		/*
		 * The metadata is a 352px column at the left and the list sits beside
		 * it, 32px away, both inside the 48px safe margin (TV-Series: the
		 * panel at 48..400, the list at 432..912).
		 */
		.body {
			flex-direction: row;
			height: calc(
				100dvh - var(--header-h) - var(--safe-y) - var(--banner-h, 0px) - var(--bands-h, 0px)
			);
			flex: none;
			gap: 32px;
			padding: 0 var(--pad);
		}
		.panel-col {
			flex-shrink: 0;
			width: 352px;
			overflow-y: auto;
			border-right: 0;
		}
		.list-col {
			flex: 1;
			overflow-y: auto;
			/* Under the list's 36px head, and inside its hairline border (1px above
			   and below, the TV's own): with the border counted the list was 2px
			   taller than the column, and a short list's last ↓ scrolled 2px. */
			--rail-h: calc(
				100dvh - var(--header-h) - var(--safe-y) - var(--banner-h, 0px) - var(--bands-h, 0px) -
					36px - 2px
			);
		}
		/* No room for the stack here: a TV has no pointer for the band to take,
		   and its two columns let the band cover the list's last rows by design,
		   with ↓ reaching the band from a row it covers and ↑ going back to that
		   row (doc/FOCUS.md, "Sections"). */
		.series:not(.selecting) .list-col {
			padding-bottom: 0;
		}
		.series {
			--list-top: 0px;
		}
	}
</style>
