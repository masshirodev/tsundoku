import { error, fail, redirect } from '@sveltejs/kit';
import { wantPictures } from '$lib/server/anime/pictures';
import { undoOf } from './edit/posted-kind';
import { seasonOfferPage, showSeasonLines } from './show-seasons.server';
import { seriesBandQuery } from './series-bands';
import { homeBandQuery } from '../../home-band';
import {
	automaticCover,
	coversChanged,
	refreshCovers,
	refreshSeriesCover
} from '$lib/server/covers';
import { coverComing } from '$lib/server/covers';
import { ownChoices, readChoice } from '$lib/server/series-covers';
import { isChosen } from '$lib/library/cover-pick';
import { DeleteError, deleteBook, deleteSeries } from '$lib/server/delete';
import { seriesHighlights } from '$lib/server/highlights';
import { seriesLine } from '$lib/library/highlights';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { setSeriesOcr } from '$lib/server/ocr/queue';
import { restoreNotText } from '$lib/server/ocr/text';
import { offeredPack, seriesOcrPlace } from '$lib/server/ocr/packs';
import { wordsOf } from '$lib/server/languages/ja/mining';
import { readsOnline } from '$lib/server/pages/online';
import {
	DupeRefused,
	decide,
	deleteForCopy,
	otherCopies,
	twinsOf,
	type Decided,
	type Pair
} from '$lib/server/dupes';
import {
	linkState,
	parseUnlinkFacts,
	undoUnlink,
	UndoUnlinkRefused,
	unlink
} from '$lib/server/catalogue';
import { tmdbLinkState } from '$lib/server/tmdb-links';
import { catalogueOf } from '$lib/library/catalogues';
import { filmPage } from './film.server';
import { RELINKED, seriesSeasons } from '$lib/server/season-links';
import { unlinkSeries } from '$lib/server/ranobe';
import { ranobeSeries, retryRanobe } from '$lib/server/ranobe-review';
import { afterReading, editTracking, sendPending, trackingOf } from '$lib/server/tracking';
import { afterReading as ranobeAfterReading } from '$lib/server/ranobe';
import { STATUSES, type Status } from '$lib/library/tracking';
import { isAnime, seasonNamed } from '$lib/library/catalogue';
import {
	collectionExists,
	createCollection,
	setFavourite,
	setHidden,
	setInCollection,
	setRating
} from '$lib/server/library';
import {
	addTag,
	markEntries,
	markReadThrough,
	undoMarkReadThrough,
	removeTag,
	seriesPage,
	setDirection
} from '$lib/server/series';
import { isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { visibleSeries } from '$lib/server/visibility';
import { seriesReadingTime } from '$lib/server/reading-time';
import { setScanlator } from '$lib/server/duplicates';
import { parseRating } from '$lib/library/rating';
import { isBookSeries, isVolumeSeries, parseDirection, parseTag } from '$lib/library/series';
import { kindFacts, storageOf, type Kind } from '$lib/library/kinds';
import {
	GroupingError,
	dismissSuggestion,
	groupIntoSeries,
	moveBook,
	reorderBooks,
	rootOf,
	seriesOfBooks,
	setBookFavourite,
	setBookRating,
	suggestionFor,
	takeOut,
	takeOutVolumes,
	undoDismissal,
	addBookTag,
	removeBookTag,
	EditionError,
	unfoldEditions,
	mergeState,
	appendSeasons,
	appendsOf,
	undoAppend,
	putSeasonBack,
	showSeasons,
	takeOutSeason,
	ungroupSeasons,
	renumberSeasons,
	mergeSeasons,
	seasonOfferFor,
	declineSeasonOffer,
	undoSeasonDecline
} from '$lib/server/books';
import { bookEditions, setBookLanguage } from '$lib/server/editions';
import {
	dequeue,
	isDownloadsError,
	previewIdOf,
	queueSeries,
	retry as retryDownloads,
	seriesDownloads,
	setFollowed,
	undoAdd as undoSourceAdd
} from '$lib/server/downloads';
import { addUndoStanding } from '$lib/server/engine/backend';
import { downloadedHere, removeDownloaded } from '$lib/server/downloaded';
import { edition, hasDisk, runsOcr } from '$lib/server/edition';
import {
	askCatalogue,
	kindSwitchTargets,
	planKindSwitch,
	switchKind,
	undoKindSwitch
} from '$lib/server/kind-switch';
import { declineOffer, undoDecline } from '$lib/server/tmdb-surround';
import { baseToEdition } from '$lib/library/editions';
import { refreshSeries } from '$lib/server/refresh';
import {
	applyMoveBack,
	dismissMoveBand,
	formerCandidate,
	moveState,
	MoveError
} from '$lib/server/move';
import { m } from '$lib/paraglide/messages';
import { num } from '$lib/i18n/format';
import { getSetting } from '$lib/server/settings';
import { libraryRoot } from '$lib/server/import';
import { folderNameOf } from '$lib/server/anime/download';
import { join } from '$lib/server/fspath';
import { originLabel, sourceOrigin } from '$lib/library/origin';
import { keepOrigin } from '$lib/library/tag-search';
import { tagSourceOf } from './tag-source.server';
import { libraryOpds } from '$lib/server/opds/library';
import { cancelSeriesKeep, keepBook, keepSeries, seriesKeepState } from '$lib/server/opds/keep';
import { seasonsAroundOf } from '$lib/server/relations';
import { otherFormsView } from './other-forms.server';
import {
	StaleWorkError,
	WorkError,
	addSeries,
	dismissWorkOffer,
	hideWork,
	parseWorkDismissalKey,
	reorder,
	seriesWorkRow,
	takeOut as takeOutPart,
	takeOutAndHide,
	undoAdds,
	undoHideWhole,
	undoTakeOut,
	undoWorkOffer,
	workOfSeries,
	workOfferFor,
	workParts
} from '$lib/server/works';
import { undoSave } from '$lib/server/series-edit';
import { addFacts, hideFacts, markThroughFacts, parsePosted, takeOutFacts } from './posted-facts';

/** A Work's refusal (a part gone, a Work ended since), as a band on this screen, never a 500. */
function refused(e: unknown) {
	// A Work the screen read at another moment, or one that ended since, is
	// refused: the band says LOOK AGAIN and `stale` lets a sheet tell it
	// apart from a refusal it should keep open on.
	if (e instanceof StaleWorkError)
		return fail(400, { message: e.message.toUpperCase(), stale: true });
	if (e instanceof WorkError) return fail(400, { message: e.message.toUpperCase() });
	throw e;
}

/**
 * The moment of making the screen read its Work at: every Work control
 * here posts it as `made`, and every writer refuses a Work under that id made
 * at another moment. `works.id` is reused once the newest Work ends, so a
 * screen drawn while the series was in Work A, posted after the series joined
 * Work B, would otherwise hide, reorder or ungroup B. A form with no moment (a
 * page from before it was posted, a hand-made post) cannot say which Work it
 * means, so it is refused the same way, by a moment no Work has.
 */
function madeOf(form: FormData): number {
	const made = Number(form.get('made'));
	return Number.isSafeInteger(made) && made > 0 ? made : -1;
}

/**
 * Where a video series' files go: its folder once it has one, else where its
 * first will, by the download's own rule (`folderNameOf`): `Anime/` or
 * `Shows/<Series>`, `Movies/<Title (Year)>`, or the kind's hidden folder.
 */
function animeFolderOf(seriesId: number, kind: Kind, title: string, hidden: boolean): string {
	const known = getDb()
		.prepare(`SELECT folder FROM anime_series WHERE series_id = ?`)
		.get(seriesId) as { folder: string } | undefined;
	const st = storageOf(kind);
	return join(
		libraryRoot(),
		known?.folder ??
			join(hidden ? st.hidden : st.folder, folderNameOf(getDb(), { id: seriesId, kind, title }))
	);
}

/**
 * Where the back cell leads, and what it says. `from` is set by the link that
 * opened the series: a shelf key, `continue`, a source's BROWSE page or the
 * search it was added from (an in-app path), a Work (`work:<id>`,
 * set by its run rows), or nothing.
 */
function backTo(from: string | null, seriesId: number, shelves: { key: string; name: string }[]) {
	if (from?.startsWith('/')) {
		const origin = sourceOrigin(from);
		if (origin) return { label: originLabel(origin), href: origin };
		return { label: m.nav_library_label(), href: '/' };
	}
	if (from === 'continue') return { label: m.series_page_back_continue(), href: '/' };
	if (from === 'history') return { label: m.history_label(), href: '/history' };
	// From a person or tag page: back to it, named by the person.
	if (from?.startsWith('tag:')) {
		const tag = from.slice(4);
		return { label: tag.slice(tag.indexOf(':') + 1), href: `/?tag=${encodeURIComponent(tag)}` };
	}
	// From a Work's run: ← names the Work, and only when this series really is
	// one of its parts. A stale or hand-typed id is not a claim the back cell
	// can repeat, so it falls back to the library (doc/NAVIGATION.md).
	if (from?.startsWith('work:')) {
		const id = Number(from.slice(5));
		const work = Number.isInteger(id) && id > 0 ? workOfSeries(seriesId) : null;
		if (work && work.id === id) return { label: work.name, href: `/work/${work.id}` };
		return { label: m.nav_library_label(), href: '/' };
	}
	const shelf = from ? shelves.find((s) => s.key === from) : undefined;
	if (shelf && shelf.key !== 'all') {
		return { label: shelf.name, href: `/?shelf=${encodeURIComponent(shelf.key)}` };
	}
	return { label: m.nav_library_label(), href: '/' };
}

/**
 * The origin an ADD carried to the series, as UNDO gives it back: the
 * catalog it was found in, or a search with its query. The bare search page is
 * the preview's own fallback (`origin.ts`, `searchOrigin`), not a place the
 * entry was found, so it is no origin at all: a shared link that had no `from`
 * comes back without one, and its ← says SOURCES either way.
 */
const addedOriginOf = (raw: string | null): string => {
	const origin = sourceOrigin(raw);
	return origin === '/downloads/search' ? '' : origin;
};

export const load: PageServerLoad = async ({ params, cookies, url, parent }) => {
	const reveal = isRevealed(cookies);
	// A hidden series is unreachable while reveal is off: the same 404 as a
	// series that does not exist, so the URL cannot be used to probe.
	const { id } = seenSeriesOr404(params.id, reveal);
	let series = seriesPage(id, reveal);
	if (!series) error(404, 'not found');
	// Just added: its cover is a moment behind it (doc/COVERS.md, "Right after ADD").
	const coverLate = series.cover === null && (await coverComing(id));
	if (series.cover === null && !coverLate) series = seriesPage(id, reveal) ?? series;
	// A browsing record (doc/READING-ONLINE.md) has no series screen of its own: it is
	// its source's preview, with + ADD, until it is added.
	const browsing = getDb()
		.prepare(`SELECT origin_key FROM series WHERE id = ? AND in_library = 0`)
		.get(series.id) as { origin_key: string } | undefined;
	if (browsing) {
		const preview = previewIdOf(browsing.origin_key);
		if (preview) redirect(303, `/downloads/source/${preview}`);
		error(404, 'not found');
	}
	// Episodes without a picture get one in the background (doc/ANIME.md,
	// "Episode pictures"): they show on the next visit.
	if (kindFacts(series.kind).medium === 'video')
		wantPictures(series.entries.filter((e) => !e.episode?.thumb).map((e) => e.id));
	const { shelves } = await parent();
	const books = isBookSeries(series);
	/**
	 * A hand-made extra beside a doujin's books: one entry of `?book=`,
	 * so the extra opens its own pages. Without one the series shows its books
	 * (or its single book). A novel's front matter is not this: its
	 * chapters are the entry list, and `?book=` is ignored for it. `grouping`
	 * is the registry's question (the kinds GROUP binds into books), not a
	 * kind's name (`doc/KINDS.md`).
	 */
	const hasExtras =
		kindFacts(series.kind).grouping === 'books' && series.entries.some((e) => e.matter !== '');
	// Only a single book can be suggested into a series, and only one with
	// nothing beside it: `singletonCandidates` counts the `isBookSql` entries
	// and the entries with no `edition_of`, so a book with a hand-made extra is
	// not suggested whatever this says. Counted by entry.
	const single = kindFacts(series.kind).grouping === 'books' && series.entries.length === 1;
	const bookParam = Number(url.searchParams.get('book'));
	const root = rootOf(series.id);
	const twins = twinsOf(series.id, reveal);
	// The book a `?book=` opens, if any: its own page's offer reads this book.
	const openBook =
		books || hasExtras ? (series.entries.find((e) => e.id === bookParam) ?? null) : null;
	return {
		series,
		coverComing: coverLate,
		// TAGS search the series' own source too; its filters only when IN <SOURCE> is followed (tag-search/).
		tagSource: tagSourceOf(series.id, reveal),
		back: backTo(url.searchParams.get('from'), series.id, shelves),
		// Where this series sits in its Work (doc/WORKS.md): one row under
		// CONTINUE, its neighbours, and what the run offers at the end of this part.
		work: seriesWorkRow(series.id, reveal),
		// MIGHT CONTINUE <WORK> · AS PART N (doc/WORKS.md, "MIGHT CONTINUE
		// <WORK>"): the one Work this title continues, for a series in none. It
		// only offers.
		workOffer: workOfferFor(series.id, reveal),
		// MIGHT BE SEASON N OF <SHOW> (doc/WORKS.md, "A season added later"): the
		// show this anime might be the next season of. It only offers.
		seasonOffer: seasonOfferPage(series.id, reveal),
		editing: url.searchParams.get('edit') === 'tags',
		// A book of a series of books opened on its own: its pages. A doujin with
		// an extra beside it takes one too, which is how the extra is reached.
		book: openBook,
		// The open book's own answer to READ ONLINE: the reader's own rule
		// (`readsOnline`), never the group's state, so a book whose source has no
		// extension -- or which holds no key at all -- is not offered it.
		readOnline: openBook ? readsOnline(openBook.id) : false,
		// A series from a server of the reader's own (doc/OPDS.md, "In the
		// library"): its rows read from the server, a book sent whole is
		// downloaded first, and KEEP OFFLINE keeps the lot.
		opds: libraryOpds(series.id),
		opdsKeep: seriesKeepState(series.id),
		// Only a single book can be suggested into a series.
		suggestion: single ? suggestionFor(series.id, reveal) : null,
		// Where a book can move to, or singles can be added: same root only.
		otherSeries: seriesOfBooks(reveal).filter((o) => o.rootId === root && o.id !== series.id),
		created: url.searchParams.get('created') === '1',
		// A merged show: UNGROUP is its undo, and only a show that
		// has a journal offers it. An ordinary anime with seasons has none.
		merged: mergeState(series.id),
		// ADD TO A SHOW's bands: each append the show still holds, so a band's
		// UNDO is offered only while its seasons are there to take out.
		appends: appendsOf(series.id),
		// SEASONS · EDIT's rows: a merged show's seasons in order, empty for any other series.
		// A merged show's seasons: SEASONS · EDIT, the list's heads, SOURCE's lines.
		showSeasons: showSeasonLines(series.id),
		// OCR's progress with the pack that reads its pages (doc/LANGUAGES.md, "OCR"),
		// and the words looked up. Never for novels, which are text, nor anime,
		// which has no pages (doc/ANIME.md).
		ocr:
			runsOcr(edition()) && kindFacts(series.kind).medium === 'pages'
				? seriesOcrPlace(series.id)
				: null,
		// The PAGES grid's page menu: where the covers come from now.
		cover: coverState(series.id),
		// A book here with a likely twin (doc/DUPLICATE-BOOKS.md): the band.
		twin: twinBand(series.id, twins[0]),
		// By book, the other copy DELETE offers to leave in its place.
		copies: otherCopies(series.id, twins),
		// One book in several languages (doc/EDITIONS.md): its LANGUAGE and EDITIONS rows.
		editions: kindFacts(series.kind).grouping === 'books' ? bookEditions(series.id) : null,
		words: kindFacts(series.kind).medium === 'pages' ? wordsOf(series.id, reveal) : null,
		// Its MyAnimeList / AniList entry (doc/LINKS.md): the LINK and COVER rows.
		link: linkState(series.id),
		// A film's or a show's TMDB link: LISTS' TMDB line, SET UP → with no key.
		tmdb: tmdbLinkState(series.id),
		// A film's or a show's screen: its TMDB facts, its collection or
		// seasons from the cache, its genre and its KIND row's folder.
		film: filmPage(series.id, series.kind, reveal),
		// The kind switch's sheet: every kind it may
		// become, each with where its files would go, what changes and what stays,
		// or why it can't. Read from the database alone: nothing moves until asked.
		// A film's and a show's screen has the KIND row it opens from; an anime's is changed on its
		// edit page.
		kindPlans:
			catalogueOf(series.kind) === 'tmdb'
				? kindSwitchTargets(series.kind)
						.map((k) => planKindSwitch(series.id, k))
						.filter((p) => p !== null)
				: [],
		// An anime's seasons: a link each, and the row folds round the one
		// being watched. Null for anything else, which draws the single-link rows.
		seasons: isAnime(series.kind) ? (seriesSeasons(series.id)?.seasons ?? null) : null,
		// The seasons before it and the one after (doc/SERIES.md, "The
		// seasons around it"): from the relation cache alone, never AniList, so
		// the screen never waits. Null for anything with no chain to read.
		around: seasonsAroundOf(series.id, reveal),
		// The same work's other forms (doc/SERIES.md, "OTHER FORMS"): the
		// same cache, read here and refreshed only by the link pass.
		otherForms: otherFormsView(series.id, reveal),
		// What each catalogue's list says, and what tsundoku sent (doc/TRACKING.md).
		tracking: trackingOf(series.id),
		// A novel's Ranobe link and line (doc/RANOBE.md). Null for a comic.
		ranobe: ranobeSeries(series.id),
		// Downloading (doc/DOWNLOADS.md): the DOWNLOAD row and each chapter's state.
		downloads: await seriesDownloads(series.id, series.entries),
		// The chapters whose files this device downloaded for itself, which
		// REMOVE FILE may erase; null on the self-hosted app, whose files are a
		// folder's.
		filesHere: hasDisk(edition()) ? null : downloadedHere(series.id),
		// An anime's ALL asks its QUALITY (doc/ANIME.md, "Downloading"): SETTINGS' height, and where it goes.
		anime:
			kindFacts(series.kind).medium === 'video'
				? {
						quality: Number(getSetting('anime_download_quality')) || 1080,
						folder: animeFolderOf(series.id, series.kind, series.title, series.hidden)
					}
				: null,
		// ALL N's confirmation is a URL, so it opens without script too.
		confirmAll: url.searchParams.get('download') === 'all',
		// Just added from a source search (Download States 1e, after adding): the band, and UNDO.
		// The engine's id for it is `<source>~<url>` (engine/backend.ts), never a number:
		// a Number() here dropped the band after every ADD on the engine. A novel's is
		// `ln:<plugin>~<path>` (novels/source.ts).
		// `added` is this only after ADD. A MOVE's redirect writes a chapter count
		// there (`moved.added`, below) and GROUP into an existing series its entry
		// ids (the page's created band): neither is a source to undo an ADD from.
		addedFrom:
			url.searchParams.get('moved') !== '1' &&
			!url.searchParams.has('created') &&
			/^[\w~.:-]{1,512}$/.test(url.searchParams.get('added') ?? '')
				? url.searchParams.get('added')
				: null,
		// Where the entry was found, as the ADD carried it: UNDO goes back
		// there, and puts it on the preview's own URL. In a form, not the action's
		// `url`, because `?/undoSourceAdd` replaces the page's whole query.
		// The search page is the preview's own fallback origin (`searchOrigin`),
		// not something the entry was found in: a shared link that had no `from`
		// must not come back with `?from=/downloads/search` invented on it.
		// Its ← says SOURCES either way.
		addedOrigin: addedOriginOf(url.searchParams.get('from')),
		// The ADD's claim (doc/UNDO.md), as `addedLanding` wrote it: UNDO posts
		// it back, and takes the series out only while it is that ADD's.
		addedClaim: /^[\w.-]{1,64}$/.test(url.searchParams.get('claim') ?? '')
			? url.searchParams.get('claim')
			: null,
		// ADD AND DOWNLOAD: how many it queued, or `down` when the queue didn't answer.
		addedQueued: /^(\d+|down)$/.test(url.searchParams.get('queued') ?? '')
			? url.searchParams.get('queued')
			: null,
		// MOVE (doc/MOVE.md): the SOURCE row, the NO VIDEO band, and
		// what the series screen says just after a move.
		move: moveState(series.id),
		// Time read (doc/READING-LOG.md): the one summary, under the reveal filter.
		readMs: seriesReadingTime(series.id, reveal),
		// HIGHLIGHTS (doc/HIGHLIGHTS.md): the row's line, and
		// what DELETE's sheet says is kept. Null while the series has none, so
		// the row is not drawn.
		highlights: highlightsOf(series.id, reveal),
		moved:
			url.searchParams.get('moved') === '1'
				? {
						added: Number(url.searchParams.get('added')) || 0,
						kept: Number(url.searchParams.get('kept')) || 0,
						// A MOVE BACK that took chapters away: their highlights' line.
						lost: Number(url.searchParams.get('lost')) || 0
					}
				: null
	};
};

/** The series' highlights for its row and its DELETE: the line, and how many each entry holds. */
function highlightsOf(seriesId: number, reveal: boolean) {
	const list = seriesHighlights(seriesId, reveal);
	if (list.length === 0) return null;
	const byEntry: Record<number, number> = {};
	for (const h of list) if (h.entryId !== null) byEntry[h.entryId] = (byEntry[h.entryId] ?? 0) + 1;
	return { n: list.length, line: seriesLine(list), byEntry };
}

/**
 * The MOVED band's URL. `lost` only when a MOVE BACK took highlights' entries
 * away, so every URL a move gave before it is the same.
 */
function movedUrl(id: number, r: { added: number; kept: number; highlightsLost: number }): string {
	const q = seriesBandQuery('moved', {
		moved: 1,
		added: r.added,
		kept: r.kept,
		lost: r.highlightsLost || undefined
	});
	return `/series/${id}?${q}`;
}

/** DELETE THEM TOO: the sheet's switch, posted as `highlights=1`. */
const withHighlights = (form: FormData) => form.get('highlights') === '1';

/** DELETE with IT TAKES THIS ONE'S PLACE on: the other copy is kept as the review's KEEP does. */
async function leaveToCopy(
	form: FormData,
	seriesId: number,
	entryId: number | null,
	reveal: boolean
): Promise<'no' | 'done' | 'refused'> {
	const key = form.get('copy');
	if (typeof key !== 'string') return 'no';
	try {
		await deleteForCopy(key, seriesId, entryId, reveal);
		return 'done';
	} catch (e) {
		if (e instanceof DupeRefused) return 'refused';
		throw e;
	}
}

/** The series' chosen cover, what automatic would give, and which entries' files carry one. */
function coverState(seriesId: number) {
	const db = getDb();
	const chosen = readChoice(seriesId, null, db);
	return {
		chosen: chosen && isChosen(chosen) ? chosen : null,
		own: ownChoices(seriesId, db),
		automatic: automaticCover(seriesId),
		files: (
			db
				.prepare(
					`SELECT id FROM entries WHERE series_id = ? AND cover_file IS NOT NULL AND cover_file != ''`
				)
				.all(seriesId) as { id: number }[]
		).map((r) => r.id)
	};
}

/** The series screen's SAME BOOK AS band: the other copy, and how alike. */
function twinBand(seriesId: number, p: Pair | undefined) {
	if (!p) return null;
	const other = p.a.seriesId === seriesId ? p.b : p.a;
	const matched = p.rows.filter((r) => r.a !== null && r.b !== null).length;
	return {
		key: p.key,
		title: other.title,
		conf: p.conf,
		pages: m.series_page_twin_pages({
			matched: num(matched),
			total: num(Math.max(p.a.pages, p.b.pages))
		})
	};
}

/**
 * Covers after the books move: a series of books wears its first
 * book's cover, and a book taken out is a new series with none yet. Off the
 * request, never waited on, from the workstation's files only.
 */
const recover = (ids: number[]) => void refreshCovers({ ids, remote: false });

/** Resolve the series a form acted on, refusing one reveal would hide, and a placeholder. */
function target(params: { id: string }, cookies: Parameters<Actions[string]>[0]['cookies']) {
	const reveal = isRevealed(cookies);
	const { id } = seenSeriesOr404(params.id, reveal);
	const series = seriesPage(id, reveal);
	if (!series) error(404, 'not found');
	return series;
}

/**
 * The season a form is about, when it names one: an anime's rows pass it. An
 * absent field is no season at all, not season 0 -- a comic's form has none,
 * and 0 is a real season (a flat list).
 */
function seasonOf(form: FormData): { season?: number; part?: number } {
	const season = seasonNamed(form.get('season'));
	if (season === undefined) return {};
	const part = seasonNamed(form.get('part'));
	return { season, part: part !== undefined && part > 0 ? part : 1 };
}

const entryIds = (form: FormData) =>
	form
		.getAll('entry')
		.map(Number)
		.filter((n) => Number.isInteger(n) && n > 0);

export const actions: Actions = {
	/** KEEP OFFLINE: every book of a server's series kept here, one at a time. */
	opdsKeep: ({ params, cookies }) => {
		keepSeries(target(params, cookies).id);
		return { opdsKeeping: true };
	},
	opdsKeepCancel: ({ params, cookies }) => {
		cancelSeriesKeep(target(params, cookies).id);
		return { opdsCancelled: true };
	},
	/**
	 * A row of a book sent whole: its download starts, and its page follows it.
	 * Only a book of the series on screen: an entry of another series is the
	 * same 404 as a hidden one, so the form cannot reach past this page.
	 */
	opdsKeepOne: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const id = Number((await request.formData()).get('entry'));
		const of = Number.isInteger(id)
			? (getDb().prepare(`SELECT series_id FROM entries WHERE id = ?`).get(id) as
					{ series_id: number } | undefined)
			: undefined;
		if (of?.series_id !== s.id) error(404, 'not found');
		keepBook(id);
		return { opdsKeepingOne: id };
	},
	/**
	 * MAKE IT A SHOW: the files move with the kind. Its new catalogue is asked
	 * with a reader's search, which never links by itself ("and asks you before
	 * it links"), and no list is written to; with no key, nothing is asked.
	 */
	switchKind: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const to = String((await request.formData()).get('kind') ?? '');
		if (!kindSwitchTargets(s.kind).includes(to as Kind))
			return fail(400, { message: m.series_page_not_a_kind() });
		let done: Awaited<ReturnType<typeof switchKind>>;
		// The switch's own moment: its claim, which the band's UNDO posts back.
		const at = Date.now();
		try {
			done = await switchKind(s.id, to as Kind, undefined, undefined, at);
		} catch (e) {
			return fail(409, { message: (e as Error).message });
		}
		// The tile an unlinked series wears is its file's or its site's; its new catalogue is asked behind the answer.
		await coversChanged(s.id, [{ of: null }]);
		void askCatalogue(s.id).catch(() => undefined);
		return { kindSwitched: { ...done, at } };
	},
	/** NOT THIS on SEASON 4 IS OUT: no refresh offers it again. */
	declineOffer: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const offer = String((await request.formData()).get('offer') ?? '');
		if (!/^season:\d+$/.test(offer)) return fail(400, { message: m.series_page_which_offer() });
		declineOffer(s.id, offer);
		return { declined: offer };
	},
	undoDecline: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const offer = String((await request.formData()).get('offer') ?? '');
		return { undeclined: undoDecline(s.id, offer) };
	},
	/**
	 * UNDO of a kind switch, only the one its band names (`at`, the switch's
	 * claim): switched, linked or decided since, or no claim, is refused with
	 * a 409 in RELINKED's words, and nothing moves.
	 */
	undoKindSwitch: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const at = Number((await request.formData()).get('at'));
		if (!Number.isSafeInteger(at)) return fail(409, { message: RELINKED });
		try {
			const undone = await undoKindSwitch(s.id, undefined, undefined, at);
			if (undone) await coversChanged(s.id, [{ of: null }]);
			return { kindUndone: undone };
		} catch (e) {
			return fail(409, { message: (e as Error).message });
		}
	},
	/** A film's one file out of the queue: only this series' own entries. */
	cancelDownload: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const own = new Set(s.entries.map((e) => e.id));
		const ids = entryIds(await request.formData()).filter((id) => own.has(id));
		try {
			await dequeue(ids);
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
		return { ok: true };
	},
	retryDownload: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const own = new Set(s.entries.map((e) => e.id));
		const ids = entryIds(await request.formData()).filter((id) => own.has(id));
		try {
			await retryDownloads(ids);
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
		return { ok: true };
	},
	/** LANGUAGE on a folded book: which edition it opens in; empty is the SETTINGS default. */
	language: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const eds = bookEditions(s.id);
		if (!eds) return fail(400, { message: m.series_page_not_folded() });
		const l = String((await request.formData()).get('language') ?? '');
		if (l && !eds.editions.some((e) => e.language === l))
			return fail(400, { message: m.series_page_no_edition() });
		setBookLanguage(s.id, l || null);
		// Its tile wears the opening edition's cover.
		recover([s.id]);
		return { ok: true };
	},

	/** UNFOLD: each edition a book of its own again, at the page this one is at. */
	unfold: async ({ params, cookies }) => {
		const s = target(params, cookies);
		let created: number[];
		try {
			created = unfoldEditions(s.id, (rows, page) => baseToEdition(rows, page).page);
		} catch (e) {
			if (e instanceof EditionError) return fail(400, { message: e.message });
			throw e;
		}
		recover([s.id, ...created]);
		return { ok: true, unfolded: true };
	},

	rate: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const rating = parseRating((await request.formData()).get('rating'));
		if (rating === undefined) return fail(400, { message: m.library_rating_range() });
		setRating([s.id], rating);
		return { ok: true };
	},

	favourite: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		setFavourite([s.id], (await request.formData()).get('on') === '1');
		return { ok: true };
	},

	direction: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const direction = parseDirection((await request.formData()).get('direction'), s.kind);
		if (!direction) return fail(400, { message: m.series_page_no_direction_kind() });
		setDirection(s.id, direction);
		return { ok: true };
	},

	/**
	 * OCR on the NOT DETECTED row: the series is in the language of the pack the
	 * row offers (doc/LANGUAGES.md, "OCR"), and its chapters queue.
	 */
	ocr: async ({ params, cookies }) => {
		const s = target(params, cookies);
		if (!runsOcr(edition())) return fail(400, { message: m.series_page_nothing_reads() });
		if (kindFacts(s.kind).medium === 'text')
			return fail(400, { message: m.series_page_novels_text() });
		if (kindFacts(s.kind).medium === 'video')
			return fail(400, { message: m.series_page_episode_no_pages() });
		const pack = offeredPack(s.id);
		if (!pack) return fail(400, { message: m.series_page_no_language_reads() });
		setSeriesOcr(pack, s.id, true);
		return { ok: true };
	},

	/**
	 * KEEP BOTH on the SAME BOOK AS band: the pair never comes back.
	 *
	 * `decide` carries out the decisions waiting from before first, and answers
	 * the ones it could not: `refused` (dropped, so the pair is back at
	 * the review undecided) and `failed` (a bug or the disk; still waiting).
	 * This KEEP BOTH is recorded either way -- its INSERT runs after them -- so
	 * the answer is a success that carries both lists, never a 409, which would
	 * say this decision was not carried out. The screen draws them as a
	 * note from `form`, which outlives the reload that takes the band away.
	 */
	keepBoth: async ({ request, params, cookies }) => {
		target(params, cookies);
		const pair = String((await request.formData()).get('pair') ?? '');
		let answer: Decided;
		try {
			answer = await decide(pair, 'both', null, isRevealed(cookies));
		} catch {
			return fail(409, { message: m.series_page_pair_settled() });
		}
		return { ok: true, refused: answer.refused, failed: answer.failed };
	},

	/** RESTORE on the OCR row: every block marked NOT TEXT, back where it was. */
	restoreText: async ({ params, cookies }) => {
		const s = target(params, cookies);
		return { restored: restoreNotText(s.id) };
	},

	/** SCANLATOR: whose copy of a duplicated chapter the list shows. '' is automatic. */
	scanlator: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const name = String((await request.formData()).get('scanlator') ?? '');
		if (name !== '' && !s.scanlators.some((x) => x.name === name))
			return fail(400, { message: m.series_page_no_scanlator() });
		setScanlator(s.id, name === '' ? null : name);
		return { ok: true };
	},

	// The TRACKING sheet (Series Link 1m): status, to both catalogues, now. The
	// score is the rating, sent by the RATING row's own save. An anime
	// sets the season the sheet is on: the other seasons keep theirs.
	tracking: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const status = String(form.get('status') ?? '');
		if (!(STATUSES as string[]).includes(status))
			return fail(400, { message: m.series_page_no_status() });
		const where = seasonOf(form);
		if (editTracking(s.id, { status: status as Status }, Date.now(), where) > 0)
			await sendPending({ seriesId: s.id });
		return { ok: true };
	},

	// TRY AGAIN on a LISTS line: what failed, sent now.
	// A season's line names its season, and only that season's sends go; a
	// comic's names none, and both its lists go (MAL rides on AniList's line).
	retryTracking: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const { season } = seasonOf(await request.formData());
		await sendPending({ seriesId: s.id, season });
		return { ok: true };
	},

	// Ranobe's UNLINK (Ranobe Series 2a): the link goes, and no pass brings it
	// back. What was sent stays on Ranobe (doc/RANOBE.md).
	unlinkRanobe: async ({ params, cookies }) => {
		const s = target(params, cookies);
		unlinkSeries(s.id);
		return { ok: true };
	},

	// TRY AGAIN on the Ranobe line (2d–2f): what failed, sent now.
	retryRanobe: async ({ params, cookies }) => {
		const s = target(params, cookies);
		await retryRanobe(s.id);
		return { ok: true };
	},

	// UNLINK: gone, and an import won't bring it back
	// (doc/LINKS.md). On an anime it is the named season's link that goes, and
	// with no season named (the one-season LINK row posts none) every season's
	// goes. Read through `seasonOf`, never `Number(form.get(...))`: an absent
	// field is no season, and 0 is a real one.
	unlink: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const unlinked = unlink(s.id, Date.now(), seasonOf(await request.formData()).season);
		recover([s.id]);
		// The band's UNDO carries what went: every column, keyed by the
		// series and its season and part, posted back to ?/undoUnlink.
		return { unlinked };
	},

	// UNDO on UNLINK's band: the link back exactly as it was, or a
	// refusal in the band's words when something linked or decided since.
	undoUnlink: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const facts = parseUnlinkFacts(String((await request.formData()).get('facts') ?? ''), s.id);
		if (!facts) return fail(400, { message: m.edit_nothing_to_undo() });
		try {
			undoUnlink(facts);
		} catch (e) {
			if (e instanceof UndoUnlinkRefused) return fail(409, { message: e.message });
			throw e;
		}
		recover([s.id]);
		return { ok: true };
	},

	/**
	 * UNDO of a SAVE on the edit page (doc/SERIES.md, "The edit page"), whose
	 * band this screen draws. Each fact goes back unless it changed since, and
	 * the answer says which did.
	 */
	undoEdit: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		// A band's facts are this series' own; a posted id for another is refused.
		const undo = undoOf(parsePosted((await request.formData()).get('facts')), s.id);
		if (!undo) return fail(400, { message: m.edit_nothing_to_undo() });
		const out = undoSave(undo, isRevealed(cookies));
		if (!out) error(404, 'not found');
		if (out.back.includes('kind')) await refreshSeriesCover(s.id).catch(() => 'failed');
		await coversChanged(s.id, out.covers);
		return {
			ok: true,
			undone: {
				lost: out.lost,
				back: out.back,
				not: out.not,
				offered: out.offered,
				already: out.already,
				facts: { title: out.facts.title, status: out.facts.status, kind: out.facts.kind?.is }
			}
		};
	},

	hide: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const hide = (await request.formData()).get('on') !== '0';
		// A Work is hidden or shown whole: a part goes through ?/hideWork,
		// ?/hidePart (take out, then hide) or ?/showWork. No screen offers this
		// action for a part, and a hand-posted one would leave it hidden among
		// visible parts, so it refuses here too.
		if (workOfSeries(s.id)) return fail(400, { message: m.series_page_work_hidden_whole() });
		setHidden([s.id], hide);
		// Hidden with reveal off, this screen no longer exists for the viewer.
		if (hide && !isRevealed(cookies)) redirect(303, '/');
		return { ok: true };
	},

	/**
	 * HIDE ALL n on a series in a Work: a Work is hidden or
	 * shown whole, so one part never leaves it half-hidden. With reveal off this
	 * screen no longer exists afterwards: the library carries the band and UNDO.
	 *
	 * The facts are what the press changed, and a press that changed
	 * nothing an UNDO may put back has no band: a Work hidden in part
	 * before it is settled hidden with no UNDO (an UNDO could only half-hide it
	 * again), and a Work already hidden whole
	 * changes nothing. A band there would say HIDDEN over an UNDO that answers
	 * NOTHING TO UNDO; with reveal off it was `/?band=hidden&n=0`.
	 */
	hideWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const work = workOfSeries(s.id);
		if (!work) return fail(400, { message: m.series_page_in_no_work(), stale: true });
		let ids: number[];
		try {
			ids = hideWork(work.id, true, madeOf(await request.formData())).ids;
		} catch (e) {
			return refused(e);
		}
		if (ids.length === 0) {
			if (!isRevealed(cookies)) redirect(303, '/');
			return { ok: true };
		}
		const facts = { hidden: ids, out: [], whole: ids, works: 1 };
		if (!isRevealed(cookies)) {
			const gone = homeBandQuery({
				band: 'hidden',
				name: work.name,
				n: ids.length,
				facts: JSON.stringify(facts)
			});
			redirect(303, `/?${gone}`);
		}
		return { hideFacts: facts };
	},

	/**
	 * TAKE OUT on the HIDE sheet: the series leaves its Work and is hidden on
	 * its own, so the other parts stay a Work. UNDO puts both back.
	 *
	 * One write: `takeOutAndHide` takes it out and hides it in one
	 * transaction, so a take-out that fails leaves nothing half done -- no part
	 * hidden alone in its Work -- and the facts hold only what changed. A
	 * refusal is answered as the library answers one, never as a 500.
	 */
	hidePart: async ({ params, cookies }) => {
		const s = target(params, cookies);
		const work = workOfSeries(s.id);
		let done: ReturnType<typeof takeOutAndHide>;
		try {
			done = takeOutAndHide([s.id]);
		} catch (e) {
			return refused(e);
		}
		const facts = {
			hidden: done.facts.ids,
			out: done.out,
			whole: done.facts.whole,
			works: done.facts.works
		};
		if (!isRevealed(cookies)) {
			// TAKE OUT is not HIDE ALL n: only this series is hidden, and the rest
			// of the Work is still on the shelf it stands on (`taken-out` says so,
			// and the band says when the Work ended too).
			const gone = homeBandQuery({
				band: 'taken-out',
				name: work?.name ?? s.title,
				n: 1,
				facts: JSON.stringify(facts)
			});
			redirect(303, `/?${gone}`);
		}
		return { hideFacts: facts };
	},

	/**
	 * UNDO after either HIDE answer, on the screen that is still there (reveal
	 * on): the library's own UNDO, `undoHideWhole` -- the take-outs put back
	 * first, then only what the HIDE hid shown, in one write. A refusal from
	 * either half rolls back both and is answered, not thrown.
	 */
	undoHide: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		// Malformed facts, or a HIDE that was not this series', undo nothing.
		const facts = hideFacts(parsePosted((await request.formData()).get('facts')), s.id);
		if (!facts) return fail(400, { message: m.edit_nothing_to_undo() });
		try {
			undoHideWhole(facts);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/**
	 * UNHIDE on a part of a Work shows the Work whole, not this series alone: one
	 * part visible among hidden ones is the diverged state HIDE settles, and
	 * the rule is a Work is hidden or shown whole everywhere.
	 */
	showWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const work = workOfSeries(s.id);
		if (!work) return fail(400, { message: m.series_page_in_no_work(), stale: true });
		try {
			const { ids } = hideWork(work.id, false, madeOf(await request.formData()));
			return { shown: { ids } };
		} catch (e) {
			return refused(e);
		}
	},

	/**
	 * MOVE ↑ ↓ on the WORK row's sheet: one step earlier or later in the
	 * reader's order. The whole list is rewritten, as `reorder` requires, from
	 * every part the Work holds -- hidden ones too, or a partial list would
	 * leave the rest wherever they fell.
	 */
	moveWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const work = workOfSeries(s.id);
		if (!work) return fail(400, { message: m.series_page_in_no_work(), stale: true });
		const form = await request.formData();
		const dir = String(form.get('dir') ?? '');
		if (dir !== 'up' && dir !== 'down') return fail(400, { message: m.series_page_no_direction() });
		const order = workParts(work.id, true)
			.slice()
			.sort((a, b) => a.position - b.position || a.seriesId - b.seriesId)
			.map((p) => p.seriesId);
		const i = order.indexOf(s.id);
		const j = dir === 'up' ? i - 1 : i + 1;
		if (i < 0 || j < 0 || j >= order.length) return fail(400, { message: m.series_page_no_part() });
		[order[i], order[j]] = [order[j], order[i]];
		try {
			reorder(work.id, order, madeOf(form));
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/**
	 * TAKE OUT on the WORK row's sheet: the series is its own again, and
	 * the Work ends if it is left with one. The band stays on this screen, since
	 * the series itself is still here; the Work's name rides in the facts'
	 * owner (`takenFrom`).
	 */
	takeOutWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const work = workOfSeries(s.id);
		if (!work) return fail(400, { message: m.series_page_in_no_work(), stale: true });
		let facts: ReturnType<typeof takeOutPart>;
		try {
			facts = takeOutPart(work.id, s.id, madeOf(await request.formData()));
		} catch (e) {
			return refused(e);
		}
		return { workTakenOut: facts, workFrom: work.name };
	},

	/**
	 * UNDO after the WORK row's TAKE OUT. The put-back refuses, never
	 * overwrites, when the library has moved on (the series is in another
	 * Work now, the Work has ended or another has its id: `putBack`),
	 * and the refusal is this screen's band, not a 500.
	 */
	undoTakeOutWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		// Malformed facts, or another series' take-out, undo nothing.
		const facts = takeOutFacts(parsePosted((await request.formData()).get('facts')), s.id);
		if (!facts) return fail(400, { message: m.edit_nothing_to_undo() });
		try {
			undoTakeOut(facts);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/**
	 * REVIEW → on MIGHT CONTINUE <WORK>, then the sheet's ADD 1 TO THE WORK:
	 * this series, and only this series, joins the Work the reader picked,
	 * last. The sheet posts here because its ADD TO A WORK cell posts
	 * `?/addToWork` relative to the page it is open on. Nothing else moves --
	 * no rating, FAV, FOLLOW or link crosses between series -- and the band's
	 * UNDO takes it out again.
	 */
	addToWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const workId = Number(form.get('work'));
		if (!Number.isInteger(workId) || workId <= 0)
			return fail(400, { workMessage: m.library_pick_work() });
		const ids = form.getAll('series').map(Number);
		// From this screen the sheet's one tickable row is this series: anything
		// else is not this screen's to add.
		if (ids.length !== 1 || ids[0] !== s.id)
			return fail(400, { workMessage: m.series_page_only_this_series() });
		// `works.id` is reused once the newest Work ends, so the posted id alone
		// may name an unrelated Work by now. The offer's key names the Work by
		// its moment of making and this series; the add goes through only while
		// the offer this screen reads now is that same offer -- which also
		// refuses one dismissed, or one whose Work stopped matching, since load.
		const key = parseWorkDismissalKey(String(form.get('key') ?? ''));
		const now = workOfferFor(s.id, isRevealed(cookies));
		if (!key || !key.endsWith(`:${s.id}`) || now?.workId !== workId || now.key !== key)
			return fail(400, { workMessage: m.series_page_work_changed(), stale: true });
		try {
			const facts = addSeries(workId, s.id, now.createdAt);
			return { workJoined: facts };
		} catch (e) {
			if (e instanceof StaleWorkError)
				return fail(400, { workMessage: e.message.toUpperCase(), stale: true });
			if (e instanceof WorkError) return fail(400, { workMessage: e.message.toUpperCase() });
			throw e;
		}
	},

	/** UNDO on the ADDED TO <WORK> band: the series leaves the Work again (`undoAdds`). */
	undoAddToWork: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		// This screen undoes its own series' add, never one the facts name elsewhere.
		const facts = addFacts(parsePosted((await request.formData()).get('facts')), s.id);
		if (!facts) return fail(400, { message: m.edit_nothing_to_undo() });
		try {
			undoAdds([facts]);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/** NOT THIS on MIGHT CONTINUE <WORK>: never offered again (`work_dismissals`). */
	dismissWorkOffer: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const key = parseWorkDismissalKey(String((await request.formData()).get('key') ?? ''));
		// The key names the series it was offered to: this screen dismisses its own.
		if (!key || !key.endsWith(`:${s.id}`)) return fail(400, { message: m.series_page_no_offer() });
		return { workOfferDismissed: dismissWorkOffer(key) };
	},

	/**
	 * NOT THIS on MIGHT BE SEASON N: this series is never offered that show
	 * again. Only the offer this screen reads now can be declined, so a stale
	 * key from another page stores nothing.
	 */
	dismissSeasonOffer: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const key = String((await request.formData()).get('seasonKey') ?? '');
		const now = seasonOfferFor(s.id, isRevealed(cookies));
		if (!now || now.key !== key) return fail(400, { message: m.series_page_no_offer() });
		declineSeasonOffer(s.id, key);
		return { seasonOfferDismissed: key };
	},

	/** UNDO on its NOT THIS · WON'T ASK AGAIN: the offer can come back. */
	undoSeasonOffer: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const key = String((await request.formData()).get('seasonKey') ?? '');
		if (!/^show:.{1,480}$/.test(key)) return fail(400, { message: m.series_page_no_offer() });
		undoSeasonDecline(s.id, key);
		return { ok: true };
	},

	/** UNDO on NOT THIS · WON'T ASK AGAIN: the offer comes back. */
	undoWorkOffer: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const key = parseWorkDismissalKey(String((await request.formData()).get('key') ?? ''));
		if (!key || !key.endsWith(`:${s.id}`)) return fail(400, { message: m.series_page_no_offer() });
		undoWorkOffer(key);
		return { ok: true };
	},

	shelf: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		const collection = name !== '' ? createCollection(name) : Number(form.get('collection'));
		if (!Number.isInteger(collection) || !collectionExists(collection)) {
			return fail(400, { message: m.browse_no_such_shelf() });
		}
		setInCollection([s.id], collection, form.get('on') !== '0');
		return { ok: true };
	},

	tag: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		// A tapped suggestion arrives as `pick` beside whatever was half-typed in
		// `tag`; it must win, or tapping "isekai" while "ise" is typed would store
		// "ise" -- a second spelling, the thing suggestions exist to prevent.
		const tag = parseTag(String(form.get('pick') ?? form.get('tag') ?? ''));
		if (!tag) return fail(400, { tagMessage: m.series_page_type_tag() });
		addTag(s.id, tag);
		return { ok: true };
	},

	untag: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		removeTag(s.id, {
			namespace: String(form.get('namespace') ?? ''),
			value: String(form.get('value') ?? '')
		});
		return { ok: true };
	},

	// ---- books ------------------------------------------------------------------

	/** TAGS on a book's sheet: its own tags (doc/BOOKS.md, "Every book keeps its own"). */
	bookTag: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const tag = parseTag(String(form.get('pick') ?? form.get('tag') ?? ''));
		if (!tag) return fail(400, { tagMessage: m.series_page_type_tag() });
		if (!addBookTag(s.id, Number(form.get('entry')), tag))
			return fail(400, { tagMessage: m.series_page_book_not_here() });
		return { ok: true };
	},

	bookUntag: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		removeBookTag(s.id, Number(form.get('entry')), {
			namespace: String(form.get('namespace') ?? ''),
			value: String(form.get('value') ?? '')
		});
		return { ok: true };
	},

	/**
	 * A book's rating and FAV match the book by this series: one moved to
	 * another series since (a sheet left open, a save that waited on the
	 * device), deleted, or not named at all changes no row, and is refused as
	 * `?/bookTag` refuses it, so the outbox tells it and the sheet's screen
	 * says it, instead of a 200 for a save that went nowhere. A 400, not a
	 * 404: the series is there (`target` answers 404 when it is not), and a
	 * failure 404 reads as the series gone (`answeredGone`). The same value
	 * sent again still matches its row, so a resend is stored as before.
	 */
	bookRate: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const rating = parseRating(form.get('rating'));
		if (rating === undefined) return fail(400, { message: m.library_rating_range() });
		if (setBookRating(s.id, Number(form.get('entry')), rating) === 0)
			return fail(400, { message: m.series_page_book_not_here() });
		return { ok: true };
	},

	bookFavourite: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		if (setBookFavourite(s.id, Number(form.get('entry')), form.get('on') === '1') === 0)
			return fail(400, { message: m.series_page_book_not_here() });
		return { ok: true };
	},

	reorder: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		reorderBooks(s.id, entryIds(await request.formData()));
		recover([s.id]);
		return { ok: true };
	},

	/** TAKE OUT one book: it becomes a single with its rating, FAV, tags and page. */
	takeOut: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const entry = Number(form.get('entry'));
		const position = s.entries.findIndex((e) => e.id === entry);
		const title = s.entries[position]?.title;
		const [single] = takeOut(s.id, [entry]);
		if (!single) return fail(400, { message: m.series_page_book_not_here_lower() });
		recover([s.id, single]);
		if (s.entries.length === 1) redirect(303, `/series/${single}`);
		return { takenOut: { single, title, position } };
	},

	/** Put a taken-out book back where it was. */
	undoTakeOut: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const single = Number(form.get('single'));
		const position = Number(form.get('position'));
		try {
			const {
				entryIds: [entry]
			} = groupIntoSeries({ seriesIds: [single], into: s.id });
			const order = s.entries.map((e) => e.id);
			order.splice(position, 0, entry);
			reorderBooks(s.id, order);
			recover([s.id]);
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message });
			throw e;
		}
		return { ok: true };
	},

	/**
	 * UNDO after ADD TO EXISTING: take the books just added back out. For a
	 * novel the entries named are each volume's first, and the whole volume goes.
	 */
	undoAdd: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const ids = entryIds(await request.formData());
		if (kindFacts(s.kind).medium === 'text') takeOutVolumes(s.id, ids);
		else recover([s.id, ...takeOut(s.id, ids)]);
		redirect(303, `/series/${s.id}`);
	},

	/**
	 * ADD TO A SHOW (doc/WORKS.md, "Adding a season to a show"): the posted
	 * series join this merged show as its last seasons, in the order posted.
	 * The GROUP sheet posts here by the show's own path from the library,
	 * `/search` and the series screen, and lands on the show with the band
	 * whose UNDO takes out only what came in.
	 */
	addToShow: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const seriesIds = form.getAll('series').map(Number).filter(Number.isInteger);
		// A newcomer the viewer cannot see is no series, as on its own screen.
		for (const id of seriesIds)
			if (!visibleSeries(getDb(), id, isRevealed(cookies)))
				return fail(400, { groupMessage: m.series_page_season_gone() });
		let made;
		try {
			made = appendSeasons({ showId: s.id, seriesIds });
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { groupMessage: e.message.toUpperCase() });
			throw e;
		}
		const query = seriesBandQuery('appended', { created: made.added.length, append: made.at });
		redirect(303, `/series/${s.id}?${query}`);
	},

	/**
	 * SEASONS · EDIT's ✕: one season out of a merged show of three or more,
	 * a series of its own again. Landing on the show (a new id when the
	 * season was the show's own row), with a band whose UNDO puts it back
	 * under the number it had. Two seasons are UNGROUP's: a show of one
	 * cannot exist, and the sheet offers no ✕ there.
	 */
	takeOutSeason: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const season = Number((await request.formData()).get('season'));
		const seasons = showSeasons(s.id);
		if (seasons.length < 3) return fail(400, { message: m.series_page_two_seasons() });
		const out = seasons.find((x) => x.number === season);
		if (!out) return fail(400, { message: m.series_page_no_season() });
		try {
			takeOutSeason(s.id, season);
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message.toUpperCase() });
			throw e;
		}
		void refreshCovers({ ids: [out.seriesId], remote: false });
		const show = out.seriesId === s.id ? seasons.find((x) => x.seriesId !== s.id)!.seriesId : s.id;
		const query = seriesBandQuery('out', { out: out.seriesId, from: season });
		redirect(303, `/series/${show}?${query}`);
	},

	/**
	 * SEASONS · EDIT's ↑ ↓: one season swapped with its neighbour, so both are
	 * renumbered (doc/WORKS.md, "SEASONS · EDIT"). The band names the move, and
	 * its UNDO is the same swap again. The show keeps its id: the numbers move,
	 * the rows do not.
	 */
	renumberSeasons: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const season = Number(form.get('season'));
		const to = form.get('dir') === 'up' ? season - 1 : season + 1;
		const n = showSeasons(s.id).length;
		if (!Number.isInteger(season) || season < 1 || season > n || to < 1 || to > n)
			return fail(400, { message: m.series_page_no_season() });
		const order = Array.from({ length: n }, (_, i) => i + 1);
		[order[season - 1], order[to - 1]] = [order[to - 1], order[season - 1]];
		try {
			renumberSeasons(s.id, order);
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message.toUpperCase() });
			throw e;
		}
		// The band's UNDO is the same swap; it lands with no band, or UNDO would offer UNDO.
		if (form.get('undo') === '1') redirect(303, `/series/${s.id}`);
		redirect(
			303,
			`/series/${s.id}?${seriesBandQuery('renumbered', { renumbered: `${season}-${to}` })}`
		);
	},

	/**
	 * SEASONS · EDIT's UNGROUP's UNDO: the series it split, merged again in the
	 * order they were numbered and under the name the show had. A series since
	 * changed so that it cannot be a season (grouped elsewhere, gone, hidden
	 * apart) refuses the whole, as GROUP AS ONE SHOW would.
	 */
	regroupSeasons: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const ids = String(form.get('ids') ?? '')
			.split(',')
			.map(Number);
		if (ids[0] !== s.id || ids.length < 2 || ids.some((id) => !Number.isInteger(id) || id <= 0))
			return fail(400, { message: m.series_page_nothing_to_regroup() });
		const reveal = isRevealed(cookies);
		if (ids.some((id) => !visibleSeries(getDb(), id, reveal)))
			return fail(400, { message: m.series_page_season_not_alone() });
		try {
			mergeSeasons({ seriesIds: ids, name: String(form.get('name') ?? '') });
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message.toUpperCase() });
			throw e;
		}
		void refreshCovers({ ids: [s.id], remote: false });
		redirect(303, `/series/${s.id}`);
	},

	/** The take-out's UNDO: the season goes back in under the number it had. */
	putSeasonBack: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const id = Number(form.get('series'));
		if (!visibleSeries(getDb(), id, isRevealed(cookies)))
			return fail(400, { message: m.series_page_that_season_gone() });
		try {
			putSeasonBack(s.id, id, Number(form.get('season')));
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message.toUpperCase() });
			throw e;
		}
		redirect(303, `/series/${s.id}`);
	},

	/** ADD TO A SHOW's UNDO: the seasons that append brought go back out, and nothing else. */
	undoAppend: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const at = Number((await request.formData()).get('at'));
		try {
			const out = undoAppend(s.id, at);
			void refreshCovers({ ids: out, remote: false });
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message.toUpperCase() });
			throw e;
		}
		redirect(303, `/series/${s.id}`);
	},

	/**
	 * UNGROUP: every book back out as a single, every volume of a novel back
	 * into a series of its own (doc/BOOKS.md), or a merged show's seasons back
	 * into the series they were, each under its own id (doc/WORKS.md, "Per-season
	 * sources"). The series goes in the first two; a merged show is restored by
	 * its journal.
	 */
	ungroup: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		// The show band's own form says what it is undoing. A
		// second press, or a tab left on `?created=N&merge=1`, reaches here after
		// the journal is gone; the show's first season still exists, so without
		// this flag it would fall through to the books' take-out and delete the
		// anime. It is a no-op redirect now.
		const fromShow = form.get('show') === '1';
		try {
			if (mergeState(s.id)) {
				const name = s.title;
				const made = ungroupSeasons(s.id);
				void refreshCovers({ ids: made, remote: false });
				// SEASONS · EDIT's UNGROUP lands on what was S1, whose band's UNDO
				// groups them again; FILE's lands on the library, as it always has.
				if (form.get('edit') === '1')
					redirect(
						303,
						`/series/${made[0]}?${seriesBandQuery('ungrouped', { ungrouped: made.join(','), name })}`
					);
			} else if (fromShow) {
				redirect(303, `/series/${s.id}`);
			} else if (isVolumeSeries(s)) {
				const made = takeOutVolumes(s.id);
				void refreshCovers({ ids: made, remote: false });
			} else if (isBookSeries(s)) {
				recover(
					takeOut(
						s.id,
						s.entries.map((e) => e.id)
					)
				);
			} else {
				return fail(400, {
					message: m.series_page_only_ungroup()
				});
			}
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message });
			throw e;
		}
		redirect(303, '/?sort=added');
	},

	move: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		try {
			moveBook(s.id, Number(form.get('entry')), Number(form.get('to')));
			recover([s.id, Number(form.get('to'))]);
		} catch (e) {
			if (e instanceof GroupingError) return fail(400, { message: e.message });
			throw e;
		}
		if (s.entries.length === 1) redirect(303, `/series/${Number(form.get('to'))}`);
		return { ok: true };
	},

	/** NOT A SERIES: store the suggestion's set as dismissed. */
	dismiss: async ({ request, params, cookies }) => {
		target(params, cookies);
		const form = await request.formData();
		// From the grouping sheet the whole suggested set is sent as `suggested`;
		// from the band it's `series`. Either way the full set is what's dismissed.
		const raw =
			form.getAll('suggested').length > 0 ? form.getAll('suggested') : form.getAll('series');
		const ids = raw.map(Number).filter(Number.isInteger);
		return { dismissed: dismissSuggestion(ids) };
	},

	undoDismiss: async ({ request, params, cookies }) => {
		target(params, cookies);
		undoDismissal(String((await request.formData()).get('key') ?? ''));
		return { ok: true };
	},

	/** Multi-select's MARK READ / MARK UNREAD, over exactly the selected entries. */
	mark: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const read = form.get('read') === '1';
		const changed = markEntries(s.id, entryIds(form), read);
		// Marked read here is read here: the catalogues move forward (doc/TRACKING.md).
		if (read) afterReading(s.id);
		// Ranobe is told of an unmark too: a read tsundoku sent is taken back (doc/RANOBE.md).
		else ranobeAfterReading(s.id);
		return { ok: true, changed };
	},

	/**
	 * DELETE, after its confirmation (doc/DELETING.md): the series, its files
	 * to the trash, a tombstone so it stays gone.
	 */
	delete: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const kept = await leaveToCopy(form, s.id, null, isRevealed(cookies));
		if (kept === 'refused') return fail(409, { copyRefused: true });
		if (kept === 'no')
			await deleteSeries([s.id], isRevealed(cookies), { highlights: withHighlights(form) });
		// The page leaves by itself, the way its ← does (src/lib/back.ts).
		return { deletedSeries: s.id };
	},

	/** DELETE on a book's sheet: that book only; the series keeps the rest. */
	deleteBook: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const entry = Number(form.get('entry'));
		const kept = await leaveToCopy(form, s.id, entry, isRevealed(cookies));
		if (kept === 'refused') return fail(409, { copyRefused: true });
		if (kept === 'done') {
			// Its last book: the series went too.
			if (!seriesPage(s.id, isRevealed(cookies))) redirect(303, '/');
			return { deletedBook: entry };
		}
		let gone: boolean;
		try {
			gone = (
				await deleteBook(s.id, entry, isRevealed(cookies), { highlights: withHighlights(form) })
			).seriesGone;
		} catch (e) {
			if (e instanceof DeleteError) return fail(400, { message: e.message });
			throw e;
		}
		// Its last book: the series went too.
		if (gone) redirect(303, '/');
		return { deletedBook: entry };
	},

	/**
	 * DOWNLOAD (doc/DOWNLOADS.md): NEXT 10, ALL N, the bulk bar's selection,
	 * a tap on one row, or the end page's DOWNLOAD FIRST 10 (`which=first`:
	 * the first ten unread, whatever is under way). Each chapter is decided again here, from what
	 * the queue says now: one with no file is queued, a failed one retried, and
	 * anything else is left alone.
	 */
	download: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		const which = form.get('which');
		// ALL's QUALITY for an anime (doc/ANIME.md, "Downloading"): these episodes at that height.
		const height = Number(form.get('quality'));
		const quality = [360, 480, 720, 1080].includes(height) ? height : null;
		let result: Awaited<ReturnType<typeof queueSeries>>;
		try {
			result = await queueSeries(
				s.id,
				s.entries,
				which === 'next' || which === 'all' || which === 'first' ? which : entryIds(form),
				quality
			);
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
		if (!result) return fail(400, { message: m.series_page_nothing_to_download() });
		return { downloaded: result };
	},

	/**
	 * REMOVE FILE on a selection, in a tab and on the phone: the chapters'
	 * files, and their space, off this device. They stay in the series and read
	 * online again (doc/DOWNLOADS.md, "Removing a chapter").
	 */
	removeFiles: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		if (hasDisk(edition())) return fail(400, { message: m.series_page_folder_files() });
		return { filesRemoved: await removeDownloaded(s.id, entryIds(await request.formData())) };
	},

	/** FOLLOW and FOLLOWING ✓: new chapters download as the source lists them (doc/DOWNLOADS.md). */
	follow: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const on = (await request.formData()).get('on') === '1';
		try {
			await setFollowed(s.id, on);
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
		return { ok: true };
	},

	/**
	 * REFRESH: ask the source once what it lists now, and make
	 * entries of anything new. It queues nothing — FOLLOW decides downloads, and
	 * this is a look — so the band it answers with says what arrived and leaves
	 * NEXT or ALL to keep them.
	 */
	refresh: async ({ params, cookies }) => {
		const s = target(params, cookies);
		try {
			const r = await refreshSeries(s.id);
			if (!r) return fail(400, { message: m.series_refresh_no_source() });
			return { refreshed: r };
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
	},

	/**
	 * UNDO on ADDED TO THE LIBRARY: out of both libraries again, while nothing
	 * of it is downloaded or read, and back to the result it was added from.
	 * Only the ADD its band names (`claim`): taken out and ADDed again since
	 * (another tab), or no claim, is refused with a 409 in RELINKED's words,
	 * and the series stays. Downloaded or read is asked first, since a chapter
	 * landing moves the claim.
	 */
	undoSourceAdd: async ({ request, params, cookies, url }) => {
		const s = target(params, cookies);
		const form = await request.formData();
		// The preview it was added from, by the backend's own id for it.
		const from = String(form.get('from') ?? '');
		let undone: boolean;
		try {
			// Touched, then the claim (`addUndoStanding`), and the removal are one
			// synchronous run: no await between them, and `undoAdd` reaches the
			// engine's DELETE before its own first await, so nothing lands
			// between. A landed chapter moves the claim: touched is asked first,
			// so it is refused as downloaded, never as acted on again since.
			const standing = addUndoStanding(s.id, String(form.get('claim') ?? ''));
			if (standing === 'touched') return fail(409, { message: m.browse_undo_refused() });
			if (standing === 'relinked') return fail(409, { message: RELINKED });
			undone = await undoSourceAdd(s.id);
		} catch (e) {
			if (isDownloadsError(e)) return fail(503, { message: (e as Error).message });
			throw e;
		}
		if (!undone) return fail(409, { message: m.browse_undo_refused() });
		// Its own `from` goes back too, or the preview's ← says SOURCES after UNDO.
		const origin = sourceOrigin(String(form.get('origin') ?? url.searchParams.get('from') ?? ''));
		// A search's query goes back as `q` as well: the preview
		// reads where it was found from `q` alone (`downloads/source/[id]`'s
		// load, `searchOrigin`), so `from=` on its own would leave ← on the bare
		// search page, though the swipe back is right.
		const preview = /^[\w~.:-]{1,512}$/.test(from) ? `/downloads/source/${from}` : '';
		const query =
			preview && origin.startsWith('/downloads/search')
				? new URL(origin, 'http://in.app').searchParams.get('q')
				: null;
		if (!preview) redirect(303, '/');
		redirect(
			303,
			keepOrigin(query ? `${preview}?q=${encodeURIComponent(query)}` : preview, origin)
		);
	},

	/** A long press on a chapter row: it and everything before it, read. */
	markThrough: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const through = Number((await request.formData()).get('through'));
		const entry = s.entries.find((e) => e.id === through);
		if (!entry) return fail(400, { message: m.series_page_no_chapter() });
		const facts = markReadThrough(s.id, entry.id);
		afterReading(s.id);
		return {
			markedThrough: {
				ids: facts.places.map((p) => p.id),
				label: entry.label,
				number: entry.number,
				facts
			}
		};
	},

	/**
	 * UNDO on MARKED READ THROUGH: unread again at the place each chapter was
	 * left, through its own action because `?/mark read=0` clears the place
	 * (MARK UNREAD starts a finished chapter from the top). A chapter read
	 * or marked since stays as it is, and the answer says how many.
	 */
	undoMarkThrough: async ({ request, params, cookies }) => {
		const s = target(params, cookies);
		const posted = parsePosted((await request.formData()).get('facts'));
		const facts = markThroughFacts(posted, new Set(s.entries.map((e) => e.id)));
		if (!facts) return fail(400, { message: m.edit_nothing_to_undo() });
		const undoneThrough = undoMarkReadThrough(s.id, facts);
		// As `?/mark`'s unmark: a read tsundoku sent is taken back (doc/RANOBE.md).
		if (undoneThrough.undone > 0) ranobeAfterReading(s.id);
		return { undoneThrough };
	},

	/**
	 * MOVE BACK on the SOURCE row (doc/MOVE.md): straight back to the source
	 * the series left, no search and no comparison, for 30 days. It is a move —
	 * reading carries back by number and nothing downloads — so the answer is
	 * the same band a move gives.
	 */
	moveBack: async ({ params, cookies }) => {
		const s = target(params, cookies);
		if (!moveState(s.id).former) return fail(400, { message: m.series_page_way_back_closed() });
		const candidate = await formerCandidate(s.id);
		if (!candidate) return fail(400, { message: m.series_page_no_source_back() });
		let result: Awaited<ReturnType<typeof applyMoveBack>>;
		try {
			result = applyMoveBack(s.id, candidate.chapters);
		} catch (e) {
			if (e instanceof MoveError || isDownloadsError(e)) return fail(503, { message: e.message });
			throw e;
		}
		redirect(303, movedUrl(s.id, result));
	},

	/** UNDO on the MOVED band: the same move back, before the band goes. */
	undoMove: async ({ params, cookies }) => {
		const s = target(params, cookies);
		if (!moveState(s.id).former) return fail(400, { message: m.series_page_way_back_closed() });
		const candidate = await formerCandidate(s.id);
		if (!candidate) return fail(400, { message: m.series_page_no_source_back() });
		let result: Awaited<ReturnType<typeof applyMoveBack>>;
		try {
			result = applyMoveBack(s.id, candidate.chapters);
		} catch (e) {
			if (e instanceof MoveError || isDownloadsError(e)) return fail(503, { message: e.message });
			throw e;
		}
		redirect(303, movedUrl(s.id, result));
	},

	/** NOT NOW on the NO VIDEO band: nothing shows until a new failure. */
	dismissMove: async ({ params, cookies }) => {
		const s = target(params, cookies);
		dismissMoveBand(s.id);
		return { ok: true };
	}
};
