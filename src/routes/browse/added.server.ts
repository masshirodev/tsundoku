import { seriesPage } from '$lib/server/series';
import { isSourceMangaId, mangaKey, sourceOfMangaId, undoAdd } from '$lib/server/downloads';
import { addClaimOf, addStands } from '$lib/server/engine/backend';
import { RELINKED, SeasonUndoRefused } from '$lib/server/season-links';
import { browseSource } from '$lib/server/engine/browse';
import { addedHere } from '$lib/server/engine/source-flags';
import { seriesWithOrigin, sourceOrigin } from '$lib/library/origin';
import { kindFacts } from '$lib/library/kinds';
import { keepOrigin } from '$lib/library/tag-search';
import { m } from '$lib/paraglide/messages';
import {
	collectionExists,
	createCollection,
	listShelves,
	seriesDetail,
	setInCollection
} from '$lib/server/library';
import { getDb } from '$lib/server/db';
import type { Shelf } from '$lib/library/types';
import { ADDED_PARAMS, setAdded } from './added-band';
import { SERIES_BANDS, type SeriesBandParam } from '../series/[id]/series-bands';

/**
 * The ADDED band (doc/BROWSE.md, "Added hidden"): what a
 * preview's ADD outside reveal says when the source's ADDED HIDDEN switch hid
 * the series it added, since the series page it would land on is not found.
 * The band is its URL (`ADDED_PARAMS`, `added-band.ts`), so it survives a reload, and it is
 * drawn in one of two places:
 *
 * - the source's own page, `/browse/<source>`, while the source is still
 *   found outside reveal;
 * - BROWSE, `/browse`, once it is not: the ADD itself can make the source
 *   mostly hidden (`mostlyHidden`, more than half its series hidden), which
 *   is what the first ADD from a source with ADDED HIDDEN on and nothing else
 *   here does. There the band names no source outside reveal, as CONCEAL's
 *   does: hidden means not named. Inside reveal it is here, so the band
 *   names it and drops the REVEAL tail.
 *
 * UNDO is the same on both, and asks only the band's own facts (the series'
 * id and key, through `addedHere`, the preview it was added from, and the
 * ADD's claim, `claim`), never whether the source is found, so a band that was
 * drawn can always be undone while it is that ADD's.
 */

export type Added = { seriesId: number; hidByThisAdd: boolean };

/**
 * Where ADD lands. Normally the new series. With reveal off a
 * series this ADD hid is not found, so it lands on the source's page (the
 * BROWSE page the preview came from, its place kept), or on BROWSE when the
 * ADD left the source mostly hidden, with the band's parameters. A series
 * ADD only answered with (already here, hidden for its own reasons: a stale
 * preview) gets no band, since the band would claim this ADD hid it and
 * offer UNDO on a series the ADD did not make; the page is just the
 * source's again (or BROWSE, if the source is not found).
 */
export function addedLanding(
	added: Added,
	mangaId: string,
	origin: string,
	reveal: boolean,
	/** The series screen's ADD band, as the action knows it: all of it but the claim. */
	params: { [K in Exclude<SeriesBandParam<'added'>, 'claim'>]?: string }
): string {
	// The ADD's claim, read in the request that added it (`addClaimOf`): the
	// band's UNDO posts it back, and takes out only this ADD's series.
	const claim = addClaimOf(added.seriesId);
	if (reveal || seriesPage(added.seriesId, false)) {
		// The series screen's band, by its own names only (`SERIES_BANDS.added`).
		const band: { [K in SeriesBandParam<'added'>]?: string } = {
			...params,
			claim: claim || undefined
		};
		const written: Record<string, string> = {};
		for (const k of SERIES_BANDS.added) {
			const value = band[k];
			if (value !== undefined) written[k] = value;
		}
		return seriesWithOrigin(added.seriesId, origin, written);
	}
	const source = sourceOfMangaId(mangaId);
	// Asked after the ADD: `addToLibrary` forgets BROWSE's counts, so this is fresh.
	const found = !!source && !!browseSource(source, false);
	const safe = sourceOrigin(origin);
	const page = !found ? '/browse' : safe.startsWith('/browse/') ? safe : `/browse/${source}`;
	// A band from an earlier ADD on the same page is replaced, not added to.
	const [path, search = ''] = page.split('?');
	const kept = new URLSearchParams(found ? search : '');
	for (const k of ADDED_PARAMS) kept.delete(k);
	if (added.hidByThisAdd)
		setAdded(kept, {
			added: 'hidden',
			series: String(added.seriesId),
			preview: mangaId,
			queued: params.queued || undefined,
			claim: claim || undefined,
			// The catalog the entry was found in, for the band's UNDO to hand back to
			// the preview: recorded here, where the ADD still knows it, and
			// only when there was one — a shared link's preview has no catalog behind
			// it, and an invented `from=` would make ← point at a place the entry was
			// never found. The page itself is a source's, so the preview answers it.
			catalog: found && safe.startsWith('/browse/') ? safe : undefined
		});
	const q = kept.toString();
	return q ? `${path}?${q}` : path;
}

/**
 * The band's series, when its URL still names one: the one added from that
 * preview (`addedHere` checks its id and its key both), still in the library,
 * and, where the page is a source's (`sourceId`), from that source. Null when
 * it isn't (UNDO ran, or the URL is stale): then nothing is said.
 */
async function bandSeries(
	sourceId: string | null,
	seriesParam: string | null,
	preview: string | null
) {
	const seriesId = Number(seriesParam);
	if (!Number.isInteger(seriesId) || seriesId <= 0 || !preview || !isSourceMangaId(preview))
		return null;
	const source = sourceOfMangaId(preview);
	if (!source || (sourceId !== null && source !== sourceId)) return null;
	const key = await mangaKey(preview).catch(() => null);
	const here = key ? addedHere(seriesId, key) : null;
	return here && { seriesId, preview, source, ...here };
}

export type AddedBand = {
	seriesId: number;
	preview: string;
	entries: number;
	video: boolean;
	queued: string | null;
	/** UNDO's own refusal: something of it is downloaded or read. */
	touched: boolean;
	/**
	 * The ADD's claim, as the URL carries it, for UNDO to post back: null when
	 * the URL has none (one built by hand), whose UNDO is refused.
	 */
	claim: string | null;
	/**
	 * UNDO's other refusal: the claim names no ADD of this series now (taken
	 * out and ADDed again since, or none), whatever is downloaded or read,
	 * since no landing moves the claim. Both can be true: the band draws
	 * `touched`'s words first, as UNDO asks touched first, and its chips are
	 * refused either way (`shelveAdded`).
	 */
	relinked: boolean;
	/**
	 * That refusal's words while `relinked` is true (`RELINKED`, the server's
	 * own), else null: the band draws them before UNDO is pressed, as it draws
	 * the touched refusal, and offers no UNDO the server would refuse.
	 */
	relinkedWords: string | null;
	/** Whether the source is not found outside reveal now (BROWSE's band says so). */
	sourceHidden: boolean;
	/** The source's name, as this viewer may see it: null outside reveal when it is not found. */
	sourceName: string | null;
};

/**
 * The band, from its URL: on a source's page `sourceId` is that source, and
 * on BROWSE it is null (any source's band, named by none).
 */
export async function addedBand(
	p: URLSearchParams,
	sourceId: string | null,
	reveal: boolean
): Promise<AddedBand | null> {
	if (p.get('added') !== 'hidden') return null;
	const s = await bandSeries(sourceId, p.get('series'), p.get('preview'));
	if (!s) return null;
	const queued = /^(\d+|down)$/.test(p.get('queued') ?? '') ? p.get('queued') : null;
	const claim = p.get('claim');
	const relinked = !addStands(s.seriesId, claim);
	// Outside reveal the band is a hidden source's, and hidden means not named;
	// inside it the source is here, so the band says which one it is.
	const outside = browseSource(s.source, false);
	const shown = reveal ? browseSource(s.source, true) : outside;
	return {
		seriesId: s.seriesId,
		preview: s.preview,
		entries: s.entries,
		video: kindFacts(s.kind).medium === 'video',
		queued,
		touched: s.touched,
		claim,
		relinked,
		relinkedWords: relinked ? RELINKED : null,
		sourceHidden: !outside,
		sourceName: shown?.name ?? null
	};
}

/**
 * The shelves (collection ids) a drawn band's series is on now, which chips
 * are pressed: the SHELVES row's own read (`seriesDetail`), whatever reveal
 * says, since the band was drawn for this viewer already. Beside the band, not
 * in it, so the band's own facts stay what they were (their specs pin them).
 * `bandShelfList` reads it too, so a shelf only the series is on keeps its chip.
 */
export const bandShelves = (band: AddedBand | null): number[] =>
	band ? (seriesDetail(band.seriesId, true)?.collections ?? []) : [];

/**
 * The shelves a drawn band offers as chips and in its SHELVES sheet
 * (doc/BROWSE.md, "Shelves in the ADD band"): every shelf `listShelves` names
 * for this viewer, plus each one the band's own series is on, in the
 * library's order (`position, id`, as `listShelves` reads them).
 *
 * The plus is the band's alone, and only for a shelf nothing but its own
 * series is on. With reveal off, a shelf only hidden series are on is named
 * nowhere (`listShelves`), and a band's series is hidden: the moment a chip
 * puts it on an empty shelf, that shelf would drop out of the layout's list,
 * and its chip with it, so the band could neither say ON it nor take it off
 * again. A shelf other hidden series are on is never added back, though the
 * band's series is on it too (a chip tapped inside reveal, or a post naming
 * any shelf's id): its name is theirs, and naming it here would read it out
 * with reveal off. Nothing else draws this list: the sidebar, the search and
 * every other sheet keep `listShelves` as it is.
 *
 * The rule is taken by calling `listShelves`, never copied, so the two
 * cannot drift; the band adds only shelves no other series is on. Such a
 * shelf has a visible count of 0, which is what the rule says it is. No band,
 * no list.
 */
export function bandShelfList(band: AddedBand | null, reveal: boolean): Shelf[] {
	if (!band) return [];
	const named = new Map(
		listShelves({ reveal, withNew: false })
			.filter((s) => s.kind === 'collection')
			.map((s) => [s.key, s])
	);
	const on = new Set(bandShelves(band));
	// `alone`: nothing but the band's series is on it. A shelf another series is on
	// is kept only if `listShelves` names it: a hidden one's name is that series'.
	const all = getDb()
		.prepare(
			`SELECT id, name,
				NOT EXISTS (SELECT 1 FROM collection_series
					WHERE collection_id = c.id AND series_id <> ?) AS alone
			FROM collections c ORDER BY position, id`
		)
		.all(band.seriesId) as { id: number; name: string; alone: number }[];
	const out: Shelf[] = [];
	for (const c of all) {
		const key = `c:${c.id}`;
		const shelf = named.get(key);
		if (shelf) out.push(shelf);
		else if (on.has(c.id) && c.alone) out.push({ key, name: c.name, kind: 'collection', count: 0 });
	}
	return out;
}

/** shelveGone()'s English, as the specs compare it. */
export const SHELVE_GONE = 'the series is not in the library now';
/**
 * A chip tapped on a band whose series has gone (UNDO, another tab): the words
 * the band shows, in the request's language, so made per call.
 */
export const shelveGone = () => m.browse_shelve_gone();

/** bandUnknown()'s English, as the specs compare it. */
export const BAND_UNKNOWN = 'this page could not say which series · use a shelf above';
/**
 * + NEW SHELF posted with no band to read (no `band` field and no usable
 * Referer: an old page under a no-referrer policy): nothing is known about the
 * series, so the words say so and send the reader to the chips.
 */
export const bandUnknown = () => m.browse_band_unknown();

/**
 * PUT ON A SHELF from the ADDED band (doc/BROWSE.md, "Shelves in
 * the ADD band"): one chip's tap, on (`on=1`) or off (`on=0`), through the
 * SHELVES sheet's own write (`setInCollection`). It asks the band's own facts
 * (`bandSeries`: the series' id and key, from that preview), as UNDO does, so
 * a chip tapped after UNDO, or on a band whose URL is stale, shelves nothing:
 * the id alone is never trusted, since a later series may have been given it.
 * Nor are the id and key, as UNDO's are not: the chip posts the band's claim,
 * and a series whose ADD it no longer names (`addStands`: taken out and ADDed
 * again since), whatever was downloaded or read since, is refused with
 * RELINKED's words and not shelved. A post with no claim is a claim of none.
 * A series a chapter landed in, or read, is still the band's, since no landing
 * moves the claim (its UNDO says downloaded or read). A second tap of the same
 * chip is the same write again (`INSERT OR IGNORE`, or a delete of nothing).
 */
export async function shelveAdded(
	form: FormData,
	sourceId: string | null
): Promise<{ collection: number; on: boolean } | { status: 400 | 409; message: string }> {
	const s = await bandSeries(
		sourceId,
		String(form.get('series') ?? ''),
		String(form.get('preview') ?? '')
	);
	if (!s) return { status: 409, message: shelveGone() };
	// Asked, and written, with no await between them.
	if (!addStands(s.seriesId, String(form.get('claim') ?? '')))
		return { status: 409, message: RELINKED };
	const collection = Number(form.get('collection'));
	if (!Number.isInteger(collection) || !collectionExists(collection))
		return { status: 400, message: m.browse_no_such_shelf() };
	const on = form.get('on') !== '0';
	setInCollection([s.seriesId], collection, on);
	return { collection, on };
}

/**
 * + NEW SHELF from the ADDED band: `NewShelfSheet`, whose form posts `name`
 * to `?/newShelf`. The band is its page's URL, and a form's relative
 * `?/newShelf` drops that query, so the sheet posts it back as `band`. A page
 * from before that field is read from where the post came from (`Referer`,
 * sent in full to the same origin under the browsers' default policy); with
 * neither, the answer says the band is not known here rather than that the
 * series is gone, which would be false. Either is used only when it is this
 * page (`path`) on this origin. The shelf is made and the series put on it
 * only while the band's own facts hold, its claim (the band URL's `claim`,
 * `addStands`, whatever was downloaded or read since) included, as for a chip;
 * a refusal makes no shelf. It lands back on the
 * band, the sheet closed.
 */
export async function newShelfAdded(
	form: FormData,
	referer: string | null,
	here: URL,
	sourceId: string | null
): Promise<{ to: string; collection: number } | { status: 400 | 409; message: string }> {
	const name = String(form.get('name') ?? '').trim();
	if (name === '') return { status: 400, message: m.browse_shelf_needs_name() };
	const band = String(form.get('band') ?? '');
	let from: URL;
	try {
		from = band ? new URL(band, here.origin) : new URL(referer ?? '');
	} catch {
		return { status: 409, message: bandUnknown() };
	}
	if (from.origin !== here.origin || from.pathname !== here.pathname)
		return { status: 409, message: bandUnknown() };
	const p = from.searchParams;
	if (p.get('added') !== 'hidden') return { status: 409, message: bandUnknown() };
	const s = await bandSeries(sourceId, p.get('series'), p.get('preview'));
	if (!s) return { status: 409, message: shelveGone() };
	// Before the shelf is made, so a refused post leaves no empty one behind.
	if (!addStands(s.seriesId, p.get('claim') ?? '')) return { status: 409, message: RELINKED };
	const collection = createCollection(name);
	setInCollection([s.seriesId], collection, true);
	p.delete('new');
	const q = p.toString();
	return { to: `${from.pathname}${q ? `?${q}` : ''}`, collection };
}

/**
 * Where UNDO lands: the preview the series was added from, while its source
 * is found; BROWSE when it is not (the source is mostly hidden for other
 * series, so the preview would not be found either). Two values put the way
 * back on the preview's URL, and the first that is real wins:
 *
 * - `catalog`, the BROWSE page the ADD was made from, as `addedLanding`
 *   recorded it: the preview's ← says BROWSE and one swipe back is
 *   that list at its place. Its own query rides along, so a tag origin the
 *   source's page carried is still there.
 * - `origin`, the tag origin the source's page was opened with, already
 *   through `backOrigin`. A preview's ← takes only a source's page or
 *   the search (`sourceOrigin`), never that origin itself, so it goes where
 *   the tile's did before the ADD: to the source's page, whose own ← is the
 *   tag's screen.
 *
 * With neither — a preview opened by a shared link, which has nothing in the
 * app behind it — no `from=` is written at all: ← says SOURCES, and one swipe
 * back leaves the app.
 */
export function afterUndo(
	preview: string,
	reveal: boolean,
	origin = '',
	/** The catalog the entry was found in, as the ADD recorded it, or ''. */
	catalog = ''
): string {
	const source = isSourceMangaId(preview) ? sourceOfMangaId(preview) : null;
	if (!source || !browseSource(source, reveal)) return '/browse';
	const home = sourceOrigin(catalog);
	const back = home.startsWith('/browse/')
		? home
		: origin
			? keepOrigin(`/browse/${source}`, origin)
			: '';
	return keepOrigin(`/downloads/source/${preview}`, back);
}

/** undoRefused()'s English, as the specs compare it. */
export const UNDO_REFUSED = 'something of it is downloaded or read now';
/** The refusal words the band shows, and the e2e reads; per call, in the request's language. */
export const undoRefused = () => m.browse_undo_refused();

/**
 * Where a refused UNDO lands when the page that drew the band can no longer
 * answer for it: BROWSE, which draws any band, with the band's own
 * parameters (the ADD's `catalog` among them) and the refusal's **code**,
 * which BROWSE's load turns back into the words (`refusedWords`). UNDO has two
 * refusals, each with its code: `409`, something of it is downloaded or read
 * (`undoAdd` is a local DELETE, which never asks the engine), and `relinked`,
 * its claim names no ADD of this series now (`message` is RELINKED's words).
 * `undoAdded` asks touched first, so a downloaded series' landing is a `409`.
 */
export function refusedLanding(form: FormData, queued: string | null, message?: string): string {
	const p = new URLSearchParams();
	// The ADD's catalog rides along, so the UNDO this band draws once the cause
	// is gone (a reload asks again) hands the preview a ← that says BROWSE.
	// Only a catalog of BROWSE's own: `afterUndo` reads no other.
	const catalog = sourceOrigin(String(form.get('catalog') ?? ''));
	setAdded(p, {
		added: 'hidden',
		series: String(form.get('series') ?? ''),
		preview: String(form.get('preview') ?? ''),
		refused: message === RELINKED ? 'relinked' : '409',
		queued: queued && /^(\d+|down)$/.test(queued) ? queued : undefined,
		claim: String(form.get('claim') ?? '') || undefined,
		catalog: catalog.startsWith('/browse/') ? catalog : undefined
	});
	return `/browse?${p}`;
}

/** A `refused` code in BROWSE's URL as the band's words, or null when there is none. */
export function refusedWords(code: string | null): string | null {
	return code === '409' ? undoRefused() : code === 'relinked' ? RELINKED : null;
}

/**
 * The refusal a `refused=` code still stands for, or null once it no longer
 * does. Kept on a reload, "NO UNDO" would stay after its cause had gone,
 * although UNDO would succeed. So the load asks again:
 * a 409 is "something of it is downloaded or read now", which the band's own
 * `touched` is (the same query `undoAdd` refuses on), and `relinked` is the
 * claim naming no ADD of it now, which the band's own `relinked` is (the same
 * compare UNDO refuses on). Touched wins, as UNDO asks it first: a series
 * downloaded or read stands as that, whichever code the URL carries. With no
 * band drawn there is no place for the words, and the code is the URL's
 * alone.
 */
export function standingRefusal(code: string | null, band: AddedBand | null): string | null {
	if (!refusedWords(code) || !band) return null;
	if (band.touched) return undoRefused();
	return code === 'relinked' && band.relinked ? RELINKED : null;
}

/**
 * UNDO on the band: the series added hidden leaves the library again, as the
 * series page's UNDO does (`undoAdd`), while nothing of it is downloaded or
 * read, and the preview opens again. A band whose series is gone (UNDO twice,
 * a reload after UNDO, a stale URL) undoes nothing and lands the same: the id
 * alone is never trusted, since a later series may have been given it. One
 * still here whose ADD is not the band's (`claim`: taken out and ADDed again
 * since, in another tab, or no claim, empty or not posted at all) is refused
 * (RELINKED), and the newer series stays. Downloaded or read is asked first,
 * and refused as that.
 */
export async function undoAdded(
	form: FormData,
	sourceId: string | null,
	reveal: boolean,
	origin = ''
): Promise<{ to: string } | { status: 409; message: string }> {
	const preview = String(form.get('preview') ?? '');
	const s = await bandSeries(sourceId, String(form.get('series') ?? ''), preview);
	if (s) {
		// The engine asks touched, then the claim, in the read that takes the
		// series out: false is downloaded or read, a refusal the claim's.
		// Touched is asked first, so a series downloaded since is refused as
		// downloaded, never as acted on again since. The band's form
		// always posts the field; an empty one (a band URL with none) and a post
		// without it at all are both refused, since neither names an ADD, and
		// the id and key alone would take back a newer one.
		let undone: boolean;
		try {
			undone = await undoAdd(s.seriesId, String(form.get('claim') ?? ''));
		} catch (e) {
			if (e instanceof SeasonUndoRefused) return { status: 409, message: RELINKED };
			throw e;
		}
		if (!undone) return { status: 409, message: undoRefused() };
	}
	if (isSourceMangaId(preview))
		return { to: afterUndo(preview, reveal, origin, String(form.get('catalog') ?? '')) };
	return { to: sourceId ? `/browse/${sourceId}` : '/browse' };
}
