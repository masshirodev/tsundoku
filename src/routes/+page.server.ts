import { error, fail, redirect } from '@sveltejs/kit';
import { m } from '$lib/paraglide/messages';
import { kindFacts, type Kind } from '$lib/library/kinds';
import type { Actions, PageServerLoad } from './$types';
import { offerFold, openQueue, settleWaiting } from '$lib/server/dupes';
import { manyCount, moveNow } from '$lib/server/dupes-many';
import { linkQueueCount } from '$lib/server/catalogue';
import { tmdbQueueCount } from '$lib/server/tmdb-links';
import { ranobeQueueCount } from '$lib/server/ranobe-review';
import { getDb } from '$lib/server/db';
import {
	collectionExists,
	continueReading,
	anyFollowed,
	anyPublicScore,
	countListed,
	countTiles,
	createCollection,
	dismissScan,
	kindCounts,
	languagesOn,
	listTiles,
	publicScores,
	setFavourite,
	setInCollection,
	setRating
} from '$lib/server/library';
import { isRevealed, runCommand } from '$lib/server/prefs';
import { visibleSeries } from '$lib/server/visibility';
import { parseRating } from '$lib/library/rating';
import { defaultWorkName } from '$lib/library/works';
import { activeCount, legacyShelf, parseFilters } from '$lib/library/filters';
import { parseDir, parseSeed, parseSort } from '$lib/library/labels';
import {
	GroupingError,
	dismissSuggestion,
	groupIntoSeries,
	isBookSql,
	mergeSeasons,
	seriesOfBooks,
	seriesOfVolumes
} from '$lib/server/books';
import { setPersonFavourite, tagPage } from '$lib/server/people';
import { showFactsWithMerged } from './series/facts/show-facts.server';
import { libraryRoot, SCAN_WAITS, startScan } from '$lib/server/import';
import { folderBridge, walkBeforeScan } from '$lib/server/import/folder';
import { cloudBridge, cloudRecords, startCloudScan } from '$lib/server/import/cloud';
import { pickedRecord } from '$lib/server/import/picked';
import { isService } from '$lib/web/cloud/services';
import { lastImport, tickingImport } from '$lib/server/import/log';
import { seeOpen, tidyNowAndThen } from '$lib/server/library-file/open';
import { unfinishedOpen } from '$lib/server/library-file/opened';
import { firstReadExtras, readSources } from '$lib/server/start';
import { coverComing, refreshCovers } from '$lib/server/covers';
import { refreshMany } from '$lib/server/refresh';
import { deleteSeries } from '$lib/server/delete';
import { heldBy } from '$lib/server/highlights';
import { isGated } from '$lib/server/unlock';
import {
	StaleWorkError,
	WorkError,
	addSeries,
	createWork,
	setHiddenWhole,
	takeOutAndHide,
	undoAdds,
	undoCreate,
	undoHideWhole,
	undoTakeOuts,
	undoUngroup,
	workChoices,
	workFeetFor,
	workRecords,
	worksOnTagPage,
	type AddFacts,
	type CreateFacts,
	type TakeOutFacts,
	type UngroupFacts,
	type WholeFacts
} from '$lib/server/works';
import { pageSizeOf } from '$lib/library/paging';
import { HOME_BAND_KINDS, type HomeBandKind } from './home-band';
import { seriesBandQuery } from './series/[id]/series-bands';

export const load: PageServerLoad = async ({ url, cookies, parent }) => {
	const { scan } = await parent();
	// A series just added has its cover a moment later (doc/COVERS.md, "Right after ADD").
	const coverLate = await coverComing();
	const reveal = isRevealed(cookies);
	// While a scan is running or just finished, the grid defaults to what it
	// brought in: "02 — ARRIVING" / "02 — JUST IMPORTED".
	const shelf = url.searchParams.get('shelf') ?? (scan ? 'new' : 'all');
	// CACHED and KEPT are the device's shelves (doc/OFFLINE.md): only the
	// device knows what it holds, so the server lists every series, unpaged
	// and unfiltered, and the page narrows it.
	const onDevice = shelf === 'cached' || shelf === 'kept';
	// FAVOURITES, RATED and DOWNLOADED are filters (doc/FILTERS.md), and
	// SERIES, ONE-OFF and the kind shelves (FORM and the KIND band's
	// ?kind=): an old link lands on the same books, permanently.
	const legacy = legacyShelf(shelf, url.searchParams);
	if (legacy) redirect(308, `/?${legacy}`);
	const tag = url.searchParams.get('tag');
	const filters = parseFilters(url.searchParams, reveal);
	// LANGUAGE offers what the shelf holds; the shelf's own size is what
	// "44 OF 188" is out of, counted only while a filter narrows it.
	const languages =
		shelf === 'people' || onDevice
			? []
			: languagesOn({ reveal, shelf, tag, kind: tag ? null : filters.kind });
	// The KIND band (doc/LIBRARY.md, "The KIND band"): this shelf's
	// tiles by kind, every other filter applied. A kind the shelf doesn't hold
	// is kept, unlike a language: the band draws it at 0 and the grid says so,
	// so the kind chosen on TO READ is still chosen on DROPPED. A person's page
	// filters on the device and draws no band.
	const kindBand =
		shelf === 'people' || onDevice || tag ? null : kindCounts({ reveal, shelf, tag, filters });
	// A language this shelf doesn't hold drops, rather than emptying the grid
	// (Library Filters 1c: MANHWA offers none, so switching to it drops JA).
	if (filters.lang && !onDevice && !languages.includes(filters.lang)) {
		const next = new URLSearchParams(url.searchParams);
		next.delete('lang');
		redirect(307, `/?${next}`);
	}
	// NEWEST while a scan brings things in, and on NEW, where it means newest
	// arrival (doc/LIBRARY.md): RECENT would sort by an open that, on NEW, never
	// happened since.
	const sort =
		!url.searchParams.has('sort') && (shelf === 'new' || (scan && !scan.finishedAt))
			? 'added'
			: parseSort(url.searchParams.get('sort'));
	const dir = parseDir(url.searchParams.get('dir'), sort);

	// A tag is a person or tag page: the library with a richer header. One
	// whose books are all hidden has no page while reveal is off -- the same
	// 404 as a tag that doesn't exist.
	const person = tag ? tagPage(tag, reveal) : null;
	if (tag && !person) error(404, 'not found');

	const total = countTiles(reveal);
	// Duplicate books (doc/DUPLICATE-BOOKS.md): a decision the review left
	// waiting is carried out, then the pairs still to review are counted. A
	// decision that cannot be carried out is answered and logged by
	// `applyPending` itself, and many settled together go on as a job (dupes-many.ts):
	// the library doesn't wait for them. This is the belt to that braces -- the library's
	// own load is never the place a review's fault becomes a 500.
	try {
		await settleWaiting(false);
	} catch (e) {
		console.error('tsundoku: carrying out the duplicates review failed:', e);
	}
	const pairs = openQueue(reveal);
	const dupes = pairs.length;
	const dupesMany = manyCount(pairs);
	// Catalogue links AniList found, not for certain (doc/LINKS.md).
	// One review for both catalogues (doc/RANOBE.md, "The review").
	const ranobe = ranobeQueueCount();
	const toLink = linkQueueCount(reveal) + ranobe + tmdbQueueCount(reveal);
	// The same queue without hidden series, whatever reveal is: what the
	// band's ✕ measures growth by, so turning reveal off and on again is never
	// news. Never the other way round: with reveal off, nothing counts hidden.
	const toLinkPublic = reveal ? linkQueueCount(false) + ranobe + tmdbQueueCount(false) : toLink;
	// RANDOM's shuffle: one per choice of RANDOM, kept in the URL.
	const seed = parseSeed(url.searchParams.get('seed'));
	const pageSize = pageSizeOf(cookies.get('tsundoku_grid_page'));
	// The last import, read once: IMPORT LOG under MORE says when it came in.
	// 03's done row names the import that ticked it, not the last one, so that
	// is its own read.
	tidyNowAndThen();
	const unfinished = unfinishedOpen(reveal);
	const last = lastImport(reveal);
	// 03's done row is drawn only by the empty library's start list (this page)
	// and by GET STARTED; here that list shows only with no tiles at all, so
	// the busiest page's load does not pay for a value nothing can draw.
	const tick = total === 0 && !scan ? tickingImport(reveal) : null;
	// PEOPLE lists favourite people (from the layout), not series.
	// The first page; the grid asks /api/library for the rest as it scrolls.
	// CACHED is the exception: only the tablet knows which series it holds,
	// so it gets them all, to narrow down itself.
	const tiles =
		shelf === 'people'
			? []
			: listTiles({
					reveal,
					shelf,
					tag,
					// CACHED and KEPT narrow on the device, filters and all.
					filters: onDevice ? undefined : filters,
					sort,
					dir,
					seed,
					limit: onDevice ? undefined : pageSize
				});
	// A person's page is finding, so its series keep their own tiles -- each
	// wearing the Work it is a part of (doc/WORKS.md, "The one rule"). A
	// browsing Work tile carries its parts, so a selection made through it can
	// name the Work it would move them out of (MOVES HERE). One query for
	// the page, never one per tile.
	const tileIds = [
		...(person ? person.items.map((i) => i.seriesId) : []),
		...tiles.flatMap((c) => (c.tile ? c.tile.parts.map((p) => p.seriesId) : [c.id]))
	];
	const workFeet = Object.fromEntries(
		[...workFeetFor(tileIds, reveal)].map(([id, w]) => [String(id), w])
	);
	return {
		coverComing: coverLate,
		shelf,
		tag,
		filters,
		languages,
		kindBand,
		shelfTotal:
			activeCount(filters) > 0 && shelf !== 'people' && !onDevice
				? countListed({ reveal, shelf, tag })
				: null,
		person,
		workFeet,
		// A GROUP row's show line (season-facts.ts): source, year and files
		// on disk, read for the tiles this page drew and no other.
		groupFacts: showFactsWithMerged(tileIds, reveal),
		existing: seriesOfBooks(reveal),
		existingVolumes: seriesOfVolumes(reveal),
		sort,
		dir,
		seed,
		empty: total === 0 && !scan,
		// The first day (doc/ONBOARDING.md): an empty library whose
		// checklist is through lists the sources it can read from instead.
		firstDay: total === 0 && !scan ? readSources(reveal) : [],
		// FIRST READ's open steps (doc/ONBOARDING.md): while the list is the library.
		firstRead: total === 0 && !scan ? firstReadExtras(reveal) : null,
		dupes,
		dupesMany,
		dupesMove: moveNow(reveal),
		toLink,
		toLinkPublic,
		// FOLLOWED is a filter while something the viewer can see is followed (doc/DOWNLOADS.md).
		following: anyFollowed(reveal),
		// PUBLIC SCORE likewise, while something the viewer can see has a score (doc/FILTERS.md).
		scored: anyPublicScore(reveal),
		// CACHED and KEPT narrow their unfiltered cards on the device, and a card carries
		// no score: those shelves carry every visible one, by series, for `?public=`.
		publicScores: onDevice ? publicScores(reveal) : null,
		libraryRoot: libraryRoot(),
		// IMPORT LOG under MORE says when the last backup came in.
		lastImportAt: last?.at ?? null,
		// A tab or the app closed while a library file opened: said once (doc/LIBRARY-FILE.md).
		unfinished,
		// 03's done row on the empty library names the import that ticked it, as
		// /start's does. It can never draw here -- 03 done
		// means a visible series, and this list only shows with no tiles at all
		// (`data.empty`) -- so it is read only when that list can draw (`empty`
		// alone: a scan turns the list off too). Both loads pass the same facts,
		// so the line is the same wherever the row is drawn.
		imported: tick,
		cont: continueReading(reveal),
		// A Work that ended (TAKE OUT of the second-to-last, UNGROUP) has no
		// screen of its own any more: the library carries its band and its UNDO.
		gone: goneBand(url),
		// What GROUP can make of a selection (doc/BOOKS.md, "The AS row"): the
		// Works a selection may move into, and the series' own Work names.
		existingWorks: workChoices(reveal),
		// A person's page says the run exists without pulling it in.
		works: person
			? worksOnTagPage(
					person.items.map((i) => i.seriesId),
					reveal
				)
			: [],
		series: tiles,
		total: shelf === 'people' ? 0 : countListed({ reveal, shelf, tag, filters }),
		pageSize
	};
};

/** The band a Work's own screen or a series screen leaves behind (doc/NAVIGATION.md). */
function goneBand(url: URL): {
	kind: HomeBandKind;
	name: string;
	facts: string;
	/** SERIES hidden by HIDE ALL n, for the band's own line. */
	n: number;
	/** TAKE OUT of a Work of two leaves one series: the Work ended with it. */
	ended: boolean;
} | null {
	const kind = url.searchParams.get('band') as HomeBandKind | null;
	const facts = url.searchParams.get('facts') ?? '';
	if (!kind || !HOME_BAND_KINDS.includes(kind) || facts === '') return null;
	return {
		kind,
		name: url.searchParams.get('name') ?? '',
		facts,
		n: Number(url.searchParams.get('n')) || 0,
		// Only TAKE OUT can carry a Work's ending this way: it says so in its facts.
		ended: kind === 'taken-out' && workEnded(facts)
	};
}

/** Whether a TAKE OUT's facts left the Work with one series (its `ended` is set). */
function workEnded(facts: string): boolean {
	try {
		const out = JSON.parse(facts) as { out?: { ended?: unknown }[] };
		return out.out?.[0]?.ended != null;
	} catch {
		return false;
	}
}

/** The ids a form acted on, as submitted by `name="id"` inputs. */
/** How many series one `heldBy` asks about: well under SQLite's bind limit. */
const HELD_CHUNK = 10_000;

function ids(form: FormData): number[] {
	return form
		.getAll('id')
		.map((v) => Number(v))
		.filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * The ids a save names that are still there to save, by the route guards'
 * rule (`seenSeriesOr404`, doc/LIBRARY.md, "Hidden means hidden"): a series
 * deleted since, a merge's placeholder, and with [reveal] off a hidden one
 * are left out. When the form named ids and none is left, the answer is a
 * 404: a save that waited on a device for a series gone since is then
 * refused by the outbox as gone (`arrival`) and its band says so, as the
 * series screen's saves are. The outbox sends one series per item, so there
 * the 404 is exactly that series'; a press online over several saves the
 * ones still there, so a series deleted in another tab does not cost the
 * rest of the selection its press.
 *
 * `fail(404)`, not `error(404)`: the outbox reads either as 404 (`statusOf`,
 * pending-saves.ts), but the library's sheet and bar apply an answer with
 * `update()`, which draws SvelteKit's error page over the whole library
 * for an `error`. A failure is the bar's refusal (`workMessage`, the field
 * the library's bar and `/search` draw a refusal from), and the sheet
 * reads the series again and closes on its own. The tile's own FAV and
 * rating (`write` in `+page.svelte`) tell this answer from no answer
 * (`answeredGone`): no band and no retry, and the list is read again, so
 * the tile goes.
 */
function seenIds(form: FormData, reveal: boolean): number[] | null {
	const named = ids(form);
	const db = getDb();
	const seen = named.filter((id) => visibleSeries(db, id, reveal) !== null);
	return named.length > 0 && seen.length === 0 ? null : seen;
}

/** `seenIds`' refusal: every series the save named is gone, or hidden from this viewer. */
const gone = () => fail(404, { workMessage: m.library_series_gone() });

/**
 * The band facts for a HIDE or UNHIDE that changed a Work: what UNDO puts back,
 * and the counts the band is worded from (`wholeBand`), with the series in no
 * Work kept apart from the Works' own. Every count is of what the write
 * changed: a press that changed no Work -- a selection whose Work was
 * already hidden, say -- is the plain HIDE of series on their own, which has
 * no band, as `?/bulk`'s never had.
 */
function wholeAnswer(facts: WholeFacts, hidden: boolean) {
	if (facts.works === 0) return { ok: true };
	return hidden
		? { hideFacts: { hidden: facts.ids, out: [], whole: facts.whole, works: facts.works } }
		: { showFacts: { shown: facts.ids, whole: facts.whole, works: facts.works } };
}

/**
 * An UNDO the library has moved past: the refusal, worded by
 * `WorkError`, in the field the library page already draws a Work's
 * refusals from. Anything else is a real failure and is thrown.
 */
function refused(e: unknown) {
	// A Work named by an id another Work holds now also says `stale`,
	// which the GROUP sheet reads to close and read the library again.
	if (e instanceof StaleWorkError)
		return fail(400, { workMessage: e.message.toUpperCase(), stale: true });
	if (e instanceof WorkError) return fail(400, { workMessage: e.message.toUpperCase() });
	throw e;
}

export const actions: Actions = {
	// RATING and FAV refuse a series hidden from this viewer as the series
	// screen's do (`target()`): one that waited for a series hidden since is
	// told GONE OR HIDDEN, never written behind reveal's back.
	rate: async ({ request, cookies }) => {
		const form = await request.formData();
		const rating = parseRating(form.get('rating'));
		if (rating === undefined) return fail(400, { message: m.library_rating_range() });
		const target = seenIds(form, isRevealed(cookies));
		if (!target) return gone();
		setRating(target, rating);
		return { ok: true };
	},

	favourite: async ({ request, cookies }) => {
		const form = await request.formData();
		const target = seenIds(form, isRevealed(cookies));
		if (!target) return gone();
		setFavourite(target, form.get('on') === '1');
		return { ok: true };
	},

	/**
	 * The plain HIDE / UNHIDE, which the library's series sheet posts -- on the
	 * search page too, for any hit, a Work's part included. A Work is hidden or
	 * shown whole (doc/WORKS.md, "The one rule"), so a part takes its Work with
	 * it, both ways, and the library's band says so. A series in no Work is
	 * hidden or shown on its own, with no band.
	 *
	 * Every HIDE (this one, HIDE ALL, TAKE OUT and the bar's) refuses only a
	 * series gone (`seenIds` with reveal on), never one hidden: a HIDE that
	 * waited for a series hidden since already holds, and a refusal would tell
	 * the owner a hide failed while the series is hidden. UNHIDE and the UNDOs
	 * are not guarded: they act on hidden series with reveal off (the band's
	 * UNDO right after a HIDE), and none of them waits.
	 */
	hide: async ({ request }) => {
		const form = await request.formData();
		const on = form.get('on') !== '0';
		const target = on ? seenIds(form, true) : ids(form);
		if (!target) return gone();
		return wholeAnswer(setHiddenWhole(target, on), on);
	},

	/**
	 * HIDE ALL n: a Work is hidden or shown whole (doc/WORKS.md, "The one
	 * rule"), so a selection that holds part of one asks before it leaves a
	 * Work half-hidden. This answer hides every part of every Work the
	 * selection touches, and the selected series that are in none.
	 *
	 * It answers a band whenever the press hid anything an UNDO may show:
	 * the selection's Work may be
	 * one it only settled (hidden in part before, so no UNDO for it), with
	 * loose series beside it that it did hide, and those deserve their UNDO
	 * as much as a Work's parts do. The band's words are of what changed
	 * (`HIDDEN · 2 SERIES`), never a Work it did not hide. A press that
	 * changed nothing UNDO could put back has no band.
	 */
	hideAll: async ({ request }) => {
		const form = await request.formData();
		if (ids(form).length === 0) return fail(400, { message: m.library_nothing_selected() });
		const target = seenIds(form, true);
		if (!target) return gone();
		const facts = setHiddenWhole(target, true);
		if (facts.ids.length === 0) return { ok: true };
		return { hideFacts: { hidden: facts.ids, out: [], whole: facts.whole, works: facts.works } };
	},

	/**
	 * TAKE OUT, THEN HIDE: the selected parts leave their Works and are hidden
	 * on their own; the rest stay a Work. Every part taken out keeps its rating,
	 * FAV, link and folder, and UNDO puts both back.
	 */
	hideParts: async ({ request }) => {
		const form = await request.formData();
		if (ids(form).length === 0) return fail(400, { message: m.library_nothing_selected() });
		const target = seenIds(form, true);
		if (!target) return gone();
		const { out, facts } = takeOutAndHide(target);
		return { hideFacts: { hidden: facts.ids, out, whole: facts.whole, works: facts.works } };
	},

	/**
	 * UNHIDE over the selection: the same rule as HIDE ALL n, the other way
	 * round. With reveal on a person's page draws a Work's series as their own
	 * tiles, so selecting one hidden part of a hidden Work and pressing UNHIDE
	 * must show the Work whole -- one part visible among hidden ones is the
	 * diverged state this branch exists to remove, and a rule about a state is
	 * not a rule until every way into it keeps it. The selected series in no Work
	 * are shown with the rest.
	 */
	showAll: async ({ request }) => {
		const target = ids(await request.formData());
		if (target.length === 0) return fail(400, { message: m.library_nothing_selected() });
		return wholeAnswer(setHiddenWhole(target, false), false);
	},

	/**
	 * UNDO after either HIDE answer: every take-out put back, then what the
	 * press hid shown again -- only what it changed, so a series that
	 * was hidden before the press stays hidden. The library may have moved on
	 * since (the series added to another Work, the Work ended): that refuses,
	 * whole, and says why.
	 */
	undoHide: async ({ request }) => {
		const form = await request.formData();
		const facts = JSON.parse(String(form.get('facts') ?? 'null')) as {
			hidden: number[];
			out: TakeOutFacts[];
		};
		try {
			undoHideWhole(facts);
		} catch (e) {
			return refused(e);
		}
		// A band that came from the URL (`from=band`) outlives an answer in the
		// same shape: leaving the page is what takes it down.
		if (form.get('from') === 'band') redirect(303, '/');
		return { ok: true };
	},

	/** UNDO of UNHIDE: what it showed is hidden again, whole. */
	undoShow: async ({ request }) => {
		const facts = JSON.parse(String((await request.formData()).get('facts') ?? 'null')) as {
			shown: number[];
		};
		setHiddenWhole(facts.shown, true);
		return { ok: true };
	},

	/**
	 * A shelf refuses only a series gone, as HIDE does, never one hidden:
	 * BROWSE's ADDED band (doc/BROWSE.md, "Added hidden") posts here through
	 * `ShelfPicker` for the series its ADD just hid, with reveal off. Asked
	 * before + NEW SHELF makes its shelf, so a refusal leaves no shelf behind.
	 */
	shelf: async ({ request }) => {
		const form = await request.formData();
		const target = seenIds(form, true);
		if (!target) return gone();
		const name = String(form.get('name') ?? '').trim();
		let collection = Number(form.get('collection'));
		if (name !== '') collection = createCollection(name);
		if (!Number.isInteger(collection) || !collectionExists(collection)) {
			return fail(400, { message: m.browse_no_such_shelf() });
		}
		setInCollection(target, collection, form.get('on') !== '0');
		return { ok: true };
	},

	/**
	 * + NEW (Library Filters 3g, 3j): a shelf by name alone, landing on it.
	 * A name already taken lands on that shelf rather than making a twin.
	 */
	newShelf: async ({ request }) => {
		const name = String((await request.formData()).get('name') ?? '').trim();
		if (name === '') return fail(400, { message: m.browse_shelf_needs_name() });
		redirect(303, `/?shelf=c:${createCollection(name)}`);
	},

	/**
	 * The bulk bar: a rating cell or one of the action cells. Each guarded as
	 * its one-series action is (`rate`, `favourite`, `hide`): the series still
	 * there are written, and a press whose every series is gone is refused.
	 */
	bulk: async ({ request, cookies }) => {
		const form = await request.formData();
		if (ids(form).length === 0) return fail(400, { message: m.library_nothing_selected() });
		if (form.has('rating')) {
			const rating = parseRating(form.get('rating'));
			if (rating === undefined) return fail(400, { message: m.library_rating_range() });
			const target = seenIds(form, isRevealed(cookies));
			if (!target) return gone();
			setRating(target, rating);
		} else if (form.get('do') === 'fav') {
			const target = seenIds(form, isRevealed(cookies));
			if (!target) return gone();
			setFavourite(target, true);
		} else if (form.get('do') === 'hide' || form.get('do') === 'unhide') {
			// The bar sends a selection holding a Work's part to ?/hideAll's sheet
			// or ?/showAll instead; this action keeps the rule anyway, so a posted
			// part still takes its Work whole. UNHIDE comes out of a hidden root
			// too: each becomes public (src/lib/server/visibility.ts).
			const on = form.get('do') === 'hide';
			const target = on ? seenIds(form, true) : ids(form);
			if (!target) return gone();
			return wholeAnswer(setHiddenWhole(target, on), on);
		}
		return { ok: true };
	},

	/**
	 * REFRESH over the selection (doc/DOWNLOADS.md, "REFRESH"):
	 * each series whose source can be asked is asked once, through the same
	 * `refreshSeries` the series screen uses, and nothing is downloaded. The
	 * batch bounds itself and leaves out what reveal hides, so the band can
	 * say what was asked, what found something, and what failed.
	 */
	refresh: async ({ request, cookies }) => {
		const result = await refreshMany(ids(await request.formData()), {
			reveal: isRevealed(cookies)
		});
		return { refreshed: result };
	},

	/**
	 * FOLD AS LANGUAGES (doc/EDITIONS.md): two or three single books, one per
	 * language, go to the duplicates review as a pair to fold -- the review is
	 * where editions are folded, whoever found them. A single book is one as
	 * ONE-OFF counts it (`isBookSql`) WITH nothing beside it: FOLD lands
	 * in `foldEditions`, which folds one `edition_of IS NULL` entry (a folded
	 * edition beside the book is left out and still passes), so a book with an
	 * extra or a set-aside duplicate is refused here rather than sent to a
	 * review that cannot carry it out (`doc/FILTERS.md`).
	 */
	fold: async ({ request }) => {
		const target = ids(await request.formData());
		if (target.length < 2 || target.length > 3)
			return fail(400, { foldMessage: m.library_fold_two_three() });
		const rows = getDb()
			.prepare(
				`SELECT s.id, s.kind, (SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND ${isBookSql('e')}) AS n,
					(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.edition_of IS NULL) AS whole,
					(SELECT MIN(e.id) FROM entries e WHERE e.series_id = s.id AND ${isBookSql('e')}) AS entry
				FROM series s WHERE s.id IN (${target.map(() => '?').join(',')})`
			)
			.all(...target) as { id: number; kind: string; n: number; whole: number; entry: number }[];
		if (
			rows.length !== target.length ||
			rows.some((r) => kindFacts(r.kind as Kind).grouping !== 'books' || r.n !== 1)
		)
			return fail(400, { foldMessage: m.library_fold_singles() });
		if (rows.some((r) => r.whole !== 1)) return fail(400, { foldMessage: m.library_fold_extra() });
		const key = await offerFold(target.map((id) => rows.find((r) => r.id === id)!.entry));
		if (!key) return fail(400, { foldMessage: m.library_fold_pages() });
		redirect(303, `/duplicates?pair=${encodeURIComponent(key)}`);
	},

	/**
	 * A WORK: gather the selection into a Work, in the order the sheet sent its
	 * rows (doc/WORKS.md). This is the AS sheet's create.
	 *
	 * The sheet is the only caller that may move a series out of another Work
	 * (`sheet=1`): its rows say `IN <WORK> · MOVES HERE`, so the move is the
	 * reader's. Every other caller is refused, because a whole-shelf
	 * SELECT ALL must not collapse every Work on it into one. The sheet too
	 * refuses a selection that touches two or more Works, which is exactly that
	 * collapse by another route.
	 *
	 * The name defaults to the words every title starts with; titles that share
	 * none have no default, and the sheet's own cell is disabled until one is
	 * typed (`THE TITLES SHARE NO WORDS`).
	 */
	work: async ({ request }) => {
		const form = await request.formData();
		const seriesIds = form
			.getAll('series')
			.map(Number)
			.filter((n) => Number.isInteger(n) && n > 0);
		if (seriesIds.length < 2) return fail(400, { workMessage: m.library_work_two() });
		const sheet = form.get('sheet') === '1';
		const involved = getDb()
			.prepare(
				`SELECT DISTINCT work_id AS id FROM work_series
					WHERE series_id IN (${seriesIds.map(() => '?').join(',')})`
			)
			.all(...seriesIds) as { id: number }[];
		if (!sheet && involved.length > 0)
			return fail(400, {
				workMessage: m.library_work_keeps()
			});
		if (involved.length > 1)
			return fail(400, {
				workMessage: m.library_work_keeps()
			});
		const titles = seriesIds.map(
			(id) =>
				(getDb().prepare(`SELECT title FROM series WHERE id = ?`).get(id) as { title: string })
					.title
		);
		const name = String(form.get('name') ?? '').trim() || defaultWorkName(titles);
		if (name === '') return fail(400, { workMessage: m.library_work_name() });
		let made: CreateFacts;
		try {
			// The sheet's rows are already in the reader's order: BY HAND is what
			// it posts, whatever ORDER sorted them.
			made = createWork({ seriesIds, name, order: 'hand' });
		} catch (e) {
			if (e instanceof WorkError) return fail(400, { workMessage: e.message.toUpperCase() });
			throw e;
		}
		return { made };
	},

	/**
	 * ADD TO A WORK · N: the sheet's existing Work, each chosen series moving in
	 * at the end of the run (a Work left with one ends, and UNDO puts it back).
	 * The sheet posts the Work's id and its moment of making (`made`), and the
	 * add refuses a Work under that id made at another moment, or none:
	 * `works.id` is reused once the newest Work ends, so a sheet drawn before an
	 * UNGROUP elsewhere would otherwise move the selection into a newer Work.
	 * A post with no moment cannot say which Work it means and refuses too.
	 */
	addToWork: async ({ request }) => {
		const form = await request.formData();
		const workId = Number(form.get('work'));
		if (!Number.isInteger(workId) || workId <= 0)
			return fail(400, { workMessage: m.library_pick_work() });
		const posted = Number(form.get('made'));
		const made = Number.isSafeInteger(posted) && posted > 0 ? posted : -1;
		const seriesIds = form
			.getAll('series')
			.map(Number)
			.filter((n) => Number.isInteger(n) && n > 0);
		const facts: AddFacts[] = [];
		for (const id of seriesIds) {
			try {
				facts.push(addSeries(workId, id, made));
			} catch (e) {
				if (!(e instanceof WorkError)) throw e;
				if (facts.length === 0) return refused(e);
				break;
			}
		}
		if (facts.length === 0) return fail(400, { workMessage: m.library_nothing_added() });
		return { addedWork: { workId, name: workRecords([workId])[0]?.name ?? '', facts } };
	},

	/**
	 * GROUP: singles into a new series, or onto the end of an existing one, in
	 * the order the sheet sent them. From a suggestion, the whole suggested set
	 * is also stored as dismissed, so books left unticked don't bring it back.
	 *
	 * `answer=show` is the season sheet's own answer: the same selection,
	 * merged into one show, landing on the show's screen with the band whose
	 * UNDO is UNGROUP.
	 */
	group: async ({ request }) => {
		const form = await request.formData();
		const seriesIds = form.getAll('series').map(Number).filter(Number.isInteger);
		if (form.get('answer') === 'show') {
			let made;
			try {
				made = mergeSeasons({ seriesIds, name: String(form.get('name') ?? '') });
			} catch (e) {
				if (e instanceof GroupingError) return fail(400, { groupMessage: e.message.toUpperCase() });
				throw e;
			}
			const params = seriesBandQuery('merged', { created: made.seasons, merge: 1 });
			redirect(303, `/series/${made.seriesId}?${params}`);
		}
		const suggested = form.getAll('suggested').map(Number).filter(Number.isInteger);
		const into = form.get('mode') === 'existing' ? Number(form.get('into')) : undefined;
		let result;
		try {
			result = groupIntoSeries({ seriesIds, name: String(form.get('name') ?? ''), into });
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { groupMessage: e.message.toUpperCase() });
			throw e;
		}
		if (suggested.length > 0) dismissSuggestion(suggested);
		const order = String(form.get('order') ?? '');
		// Volumes of a novel are counted, and undone, by the volume, not the chapter.
		const moved = result.volumes ?? result.entryIds;
		const params = seriesBandQuery('grouped', {
			created: moved.length,
			order,
			unit: result.volumes ? 'volumes' : undefined,
			added: into !== undefined ? moved.join(',') : undefined
		});
		// The new series' cover, from its first book or volume: off the
		// request, never waited on.
		void refreshCovers({ ids: [result.seriesId], remote: false });
		redirect(303, `/series/${result.seriesId}?${params}`);
	},

	personFavourite: async ({ request }) => {
		const form = await request.formData();
		try {
			setPersonFavourite(
				String(form.get('namespace')),
				String(form.get('value')),
				form.get('on') === '1'
			);
		} catch {
			return fail(400, { message: m.library_person_fav_only() });
		}
		return { ok: true };
	},

	/**
	 * UNDO after a Work ended. TAKE OUT's facts are a list (last first), an
	 * UNGROUP's are the whole Work; the facts ride in the band's form because
	 * the screen that made them is gone. A create and an add name their own
	 * kinds, and the library's own band carries them (`?/work`, `?/addToWork`).
	 */
	undoWork: async ({ request }) => {
		const form = await request.formData();
		const kind = String(form.get('kind') ?? '');
		const facts = JSON.parse(String(form.get('facts') ?? 'null'));
		try {
			if (kind === 'create') undoCreate(facts as CreateFacts);
			else if (kind === 'add') undoAdds(facts as AddFacts[]);
			else if (kind === 'ended') undoTakeOuts(facts as TakeOutFacts[]);
			else undoUngroup(facts as UngroupFacts);
		} catch (e) {
			return refused(e);
		}
		if (kind === 'create' || kind === 'add') return { ok: true };
		redirect(303, '/');
	},

	/** Search commands land here: /reveal, /hide, /light, /dark, /incognito, and END. */
	command: async ({ request, cookies, url }) => {
		const form = await request.formData();
		if (!runCommand(cookies, String(form.get('command')), url, { gated: isGated() })) {
			return fail(400, { message: m.library_unknown_command() });
		}
		redirect(303, '/');
	},

	/** THE LAST OPEN DIDN'T FINISH was drawn: the next visit says nothing (doc/LIBRARY-FILE.md). */
	seenOpen: async ({ request }) => {
		seeOpen(Number((await request.formData()).get('id')));
		return {};
	},

	dismissScan: async ({ request }) => {
		const form = await request.formData();
		dismissScan(Number(form.get('scan')));
		// The band's ✕ only clears it; TIDY NEW goes on to the NEW shelf.
		if (form.get('stay') === '1') return { scanDismissed: true };
		redirect(303, '/?shelf=new');
	},

	/**
	 * START SCAN: the importers run in the background and the library follows
	 * the job (doc/IMPORT-MIHON.md). With nothing to import it says where it
	 * looked, rather than pretending to start.
	 */
	/** DELETE in the bulk bar, after its confirmation (doc/DELETING.md). */
	delete: async ({ request, cookies }) => {
		const form = await request.formData();
		// DELETE THEM TOO, which only says so when the sheet showed a row.
		const r = await deleteSeries(ids(form), isRevealed(cookies), {
			highlights: form.get('highlights') === '1'
		});
		return { deleted: r.series };
	},

	/**
	 * What the bulk DELETE's sheet says about the highlights: how
	 * many the selection holds, and across how many series. Hidden ones count
	 * only with reveal on, as `deleteSeries` will only reach those then.
	 */
	held: async ({ request, cookies }) => {
		const target = ids(await request.formData());
		const reveal = isRevealed(cookies);
		// SELECT ALL can name more series than one read can bind.
		let n = 0;
		let series = 0;
		for (let at = 0; at < target.length; at += HELD_CHUNK) {
			const part = heldBy(target.slice(at, at + HELD_CHUNK), reveal);
			n += part.n;
			series += part.series;
		}
		return { n, series };
	},

	scan: async (event) => {
		// The web edition's cloud services (doc/WEB-CLOUD.md, "The scan"): a
		// service's RESCAN names it (`cloud`); with no folder, the library's
		// own RESCAN reads every service it has. Each is listed again first.
		const clouds = cloudBridge();
		if (clouds) {
			const form = await event.request.formData().catch(() => null);
			const named = String(form?.get('cloud') ?? '');
			const services = isService(named)
				? [named]
				: !pickedRecord(getDb(), true)
					? cloudRecords(getDb(), true).map((c) => c.service)
					: [];
			if (services.length > 0) {
				const c = await startCloudScan(services, clouds);
				if (!c.started) return fail(400, { scanMessage: c.message });
				if (c.waiting) return { scanMessage: SCAN_WAITS };
				redirect(303, '/');
			}
		}
		// The web edition's folder is walked first, and a folder that moved or
		// lost its permission refuses here, saying why (doc/WEB-FOLDER.md, "The
		// scan"). The scan itself still starts through `startScan`.
		const picked = folderBridge();
		if (picked) await walkBeforeScan(picked);
		const r = startScan();
		if (!r.started) {
			return fail(400, { scanMessage: r.message });
		}
		// One import or scan at a time: behind a backup's import it says it waits.
		if (r.waiting) return { scanMessage: SCAN_WAITS };
		redirect(303, '/');
	}
};
