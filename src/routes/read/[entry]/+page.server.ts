import { error, fail, redirect } from '@sveltejs/kit';
import { playerStart } from '$lib/server/anime/choices';
import { kindFacts } from '$lib/library/kinds';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isIncognito, isRevealed } from '$lib/server/prefs';
import { seriesPage } from '$lib/server/series';
import { seenEntryOr404 } from '$lib/server/seen';
import type { SeriesPage } from '$lib/library/series';
import { seriesHighlights } from '$lib/server/highlights';
import { otherCopies, twinsOf } from '$lib/server/dupes';
import { entriesLine } from '$lib/reader/library-row';
import { manifest } from '$lib/server/pages';
import { readerOcr } from '$lib/server/ocr/packs';
import { automaticCover } from '$lib/server/covers';
import { ownChoices, readChoice } from '$lib/server/series-covers';
import { isChosen } from '$lib/library/cover-pick';
import { epubVersions } from '$lib/server/epub';
import { effectiveDirection, isBookSeries } from '$lib/library/series';
import { entryName, modeOf, spelledOut } from '$lib/reader/reader';
import { bookEditions } from '$lib/server/editions';
import { baseToEdition } from '$lib/library/editions';
import { parseAnimeKey, parseKey } from '$lib/library/downloads';
import { readsOnline } from '$lib/server/pages/online';
import { novelReadsOnline, onlineChapters, ONLINE_VERSION } from '$lib/server/novels/online';
import { EngineError } from '$lib/server/engine/client';
import { previewIdOf } from '$lib/server/downloads';
import { moveOpens, noVideoLine, sourceLabel, staleSource } from '$lib/server/move';
import { entryOrigin } from '$lib/server/season-facts';
import { workEndOf } from '$lib/server/works';
import { edition as editionOf, hasDisk, runsOcr } from '$lib/server/edition';
import { downloadedHere } from '$lib/server/downloaded';
import { pageHighlights } from '$lib/server/highlights/pages';
import { quoteHighlights } from '$lib/server/highlights/quotes';
import { keptClipRanges } from '$lib/server/highlights/clips';
import { m } from '$lib/paraglide/messages';
import { num } from '$lib/i18n/format';
import { parseTextDirection } from '$lib/reader/text';
import { PLACE_PARAM, keptPlace, placeOnPage } from '$lib/reader/strip-place';
import { setTextDirection, takesTextDirection, textDirectionOf } from './text-direction.server';

/**
 * The reader (doc/READER.md). `/read/<entry>?p=<page>`, `p` 1-based. With no
 * `p` it resumes where the entry was left, or starts it.
 */
/**
 * The end page's DELETE confirmation: the series screen's own first line,
 * and how many highlights the delete would leave orphaned.
 */
function deleteAsk(series: SeriesPage, reveal: boolean) {
	return {
		entries: entriesLine(series.entries),
		highlights: seriesHighlights(series.id, reveal).length,
		/**
		 * Where the server is on the device itself, whether the delete erases
		 * anything: what was downloaded there goes, and a file of the reader's own
		 * folder stays (the series screen's `filesHere`).
		 */
		erases: !hasDisk(editionOf()) && downloadedHere(series.id).length > 0
	};
}

export const load: PageServerLoad = async ({ params, url, cookies }) => {
	const reveal = isRevealed(cookies);
	// Hidden means hidden: a hidden series is the same 404 as a missing one.
	const { id: entryId } = seenEntryOr404(params.entry, reveal);
	const row = getDb()
		.prepare(`SELECT series_id, edition_of, title, page_count FROM entries WHERE id = ?`)
		.get(entryId) as {
		series_id: number;
		edition_of: number | null;
		title: string;
		page_count: number;
	};
	const series = seriesPage(row.series_id, reveal);
	if (!series) error(404, 'not found');

	// A folded book (doc/EDITIONS.md): one book, read in any of its languages.
	const folded = kindFacts(series.kind).grouping === 'books' ? bookEditions(series.id) : null;
	const p0 = url.searchParams.get('p');
	if (folded && !row!.edition_of && !url.searchParams.has('ed') && folded.opens !== entryId) {
		// The book itself opens in its opening edition, at the same page.
		const to = folded.editions.find((e) => e.entryId === folded.opens)!;
		const asked = Number(p0);
		// The strip's place in the page goes with it (strip-place.ts).
		const at = keptPlace(url.searchParams.get(PLACE_PARAM));
		const q =
			Number.isInteger(asked) && asked >= 1
				? `?p=${baseToEdition(to.rows, asked - 1).page + 1}${at === null ? '' : `&${PLACE_PARAM}=${at}`}`
				: '';
		redirect(307, `/read/${to.entryId}${q}`);
	}
	const edition = folded?.editions.find((e) => e.entryId === entryId) ?? null;
	const index = series.entries.findIndex((e) => e.id === (row!.edition_of ?? entryId));
	const baseEntry = series.entries[index];
	// An edition reads as the book: its own pages and title, the book's place in them.
	const entry =
		baseEntry && row!.edition_of && edition
			? {
					...baseEntry,
					id: entryId,
					title: row!.title,
					pageCount: row!.page_count,
					lastPosition:
						baseEntry.lastPosition === null
							? null
							: baseToEdition(edition.rows, baseEntry.lastPosition).page
				}
			: baseEntry;
	if (!entry) {
		// A copy of a chapter another copy represents (doc/DUPLICATE-CHAPTERS.md): an
		// old link, or a cached screen, opens the chapter it stands for.
		const rep = getDb()
			.prepare(
				`SELECT r.id FROM entries c JOIN entries r
					ON r.series_id = c.series_id AND r.position = c.position AND r.shadowed = 0
				WHERE c.id = ? AND c.shadowed = 1 LIMIT 1`
			)
			.get(entryId) as { id: number } | undefined;
		if (rep) redirect(307, `/read/${rep.id}${url.search}`);
		error(404, 'not found');
	}

	// An episode is watched in the player (doc/ANIME.md, "The player").
	if (kindFacts(series.kind).medium === 'video') {
		const row = getDb()
			.prepare(`SELECT origin_key, in_library FROM series WHERE id = ?`)
			.get(series.id) as { origin_key: string | null; in_library: number };
		// The episode's own season's source: a merged show's seasons can come
		// from different sources, and the opener and its NEEDS A CHECK line
		// must name the one this episode streams from (doc/READING-ONLINE.md).
		const ownKey = entryOrigin(entry.id);
		const key = parseAnimeKey(ownKey);
		const episodes = series.entries.map((e) => ({
			id: e.id,
			number: e.episode?.number ?? e.number,
			season: e.episode?.season ?? null,
			title: e.title,
			note: e.episode?.note ?? '',
			durationS: e.episode?.durationS ?? null,
			endingAt: e.episode?.endingAt ?? null,
			thumb: e.episode?.thumb ?? '',
			available: e.available,
			readAt: e.readAt,
			lastPosition: e.lastPosition
		}));
		return {
			text: false as const,
			video: true as const,
			series: { id: series.id, title: series.title, hidden: series.hidden },
			// A browsing record (doc/READING-ONLINE.md): its preview, where + ADD posts.
			// The series' own key: a record has no seasons, and the preview is the series'.
			record: row.in_library === 0 ? { preview: previewIdOf(row.origin_key) } : null,
			source: key
				? {
						id: key.sourceId,
						// The series' own name for its own source; another season's
						// source by the name the engine knows it by.
						name:
							key.sourceId === parseAnimeKey(row.origin_key)?.sourceId
								? series.source
								: sourceLabel(series.id, ownKey, series.source)
					}
				: null,
			episodes,
			index,
			incognito: isIncognito(cookies),
			// What it starts in: the series', SETTINGS', the last choice.
			player: playerStart(series.id),
			clips: keptClipRanges(entry.id, isRevealed(cookies)),
			// Not just this episode (doc/MOVE.md): the same NO SERVER on others.
			failures: isIncognito(cookies) ? null : await noVideoLine(series.id),
			// NO SERVER's ANOTHER SOURCE →, only where MOVE opens: never on a
			// browsing record, whose cell is + ADD instead.
			canMove: moveOpens(series.id),
			// The Work's next part, where the last episode ends (doc/WORKS.md, "The end of a series").
			work: workEndOf(series.id, reveal)
		};
	}

	// A novel is read as text, from its EPUB (doc/TEXT-READER.md).
	if (kindFacts(series.kind).medium === 'text') {
		// One EPUB per volume: a novel grouped from several books reads each
		// from its own file (doc/BOOKS.md).
		const filed = await epubVersions(series.id, reveal);
		// A chapter with no file reads online when its plugin is installed
		// (doc/READING-ONLINE.md, "Novels online"): a book of one chapter, `online:<id>`,
		// its document where a download would put it.
		const online = novelReadsOnline(series.id) ? onlineChapters(series.id) : new Map();
		const versions: Record<string, string | null> = { ...filed };
		for (const o of online.values()) versions[o.file] = ONLINE_VERSION;
		const reading = online.size
			? {
					...series,
					entries: series.entries.map((e) => {
						const o = online.get(e.id);
						return o
							? { ...e, available: true, online: true, file: o.file, locator: o.locator }
							: e;
					})
				}
			: series;
		const here = reading.entries[index] ?? entry;
		const version = versions[here.file] ?? null;
		// A browsing record (doc/READING-ONLINE.md): its preview, where the end page's
		// + ADD posts. The image branch below computes the same row.
		const libraryRow = getDb()
			.prepare(`SELECT in_library, origin_key FROM series WHERE id = ?`)
			.get(series.id) as { in_library: number; origin_key: string | null };
		const recordPreview = libraryRow.in_library === 0 ? previewIdOf(libraryRow.origin_key) : null;
		return {
			text: true as const,
			series: reading,
			entry: {
				id: entry.id,
				index,
				label: entry.label,
				locator: here.locator,
				matter: entry.matter,
				readAt: entry.readAt,
				lastPosition: entry.lastPosition,
				lastOffset: entry.lastOffset
			},
			layout:
				effectiveDirection(series, series.kindDirection) === 'scroll'
					? ('scroll' as const)
					: ('paged' as const),
			// Which way PAGED turns, the series' own or L→R (doc/TEXT-READER.md).
			textDirection: textDirectionOf(series.id),
			version,
			/** "1 EPUB · 3.1 MB" while it opens: the file's size, from its version. */
			bytes: version && /^\d+-/.test(version) ? Number(version.split('-')[0]) : 0,
			versions,
			incognito: isIncognito(cookies),
			// A browsing record (doc/READING-ONLINE.md): its preview, where the end page's
			// + ADD posts.
			record: recordPreview,
			// What the end page's DELETE asks with.
			deleteAsk: deleteAsk(series, reveal),
			// Its passages kept as highlights, for the markers.
			quotes: quoteHighlights(entry.id, reveal),
			// The Work's next part, at the end of a novel's last volume (doc/WORKS.md, "The end of a series").
			work: workEndOf(series.id, reveal)
		};
	}

	const books = isBookSeries(series);
	const name = (i: number) =>
		series.entries[i] ? entryName(series.entries[i], series.kind, books ? i : undefined) : null;
	const neighbour = (i: number) => {
		const e = series.entries[i];
		return e
			? {
					id: e.id,
					name: name(i)!,
					// What the boundary pages call it: its own title, or "Chapter 42".
					title: e.title || (books ? m.reader_load_book({ n: num(i + 1) }) : spelledOut(e.label)),
					pageCount: e.pageCount,
					// A chapter read online opens too (doc/READING-ONLINE.md); the boundary says ONLINE.
					online: !e.available && readsOnline(e.id),
					available: e.available || readsOnline(e.id),
					/** Its text read by OCR already: the end page says so (doc/JAPANESE.md). */
					ocr: !!(
						getDb().prepare(`SELECT ocr_at FROM entries WHERE id = ?`).get(e.id) as
							{ ocr_at: number | null } | undefined
					)?.ocr_at
				}
			: null;
	};

	const libraryRow = getDb()
		.prepare(`SELECT in_library, origin_key FROM series WHERE id = ?`)
		.get(series.id) as { in_library: number; origin_key: string | null };
	const recordPreview = libraryRow.in_library === 0 ? previewIdOf(libraryRow.origin_key) : null;
	const build = (m: Awaited<ReturnType<typeof manifest>>) => {
		const chosen = readChoice(series.id, null);
		const withCoverFile = new Set(
			(
				getDb()
					.prepare(
						`SELECT id FROM entries WHERE series_id = ? AND cover_file IS NOT NULL AND cover_file != ''`
					)
					.all(series.id) as { id: number }[]
			).map((r) => r.id)
		);
		const pages = m?.pages ?? [];
		const p = p0;
		const asked = Number(p);
		const fromUrl = p === 'last' || (Number.isInteger(asked) && asked >= 1);
		const saved = !fromUrl && entry.readAt === null && entry.lastPosition !== null;
		// `p=last`: stepping back from the next chapter's first page lands here.
		const start =
			p === 'last'
				? Math.max(0, pages.length - 1)
				: fromUrl
					? Math.min(asked - 1, Math.max(0, pages.length - 1))
					: saved
						? Math.min(entry.lastPosition!, Math.max(0, pages.length - 1))
						: 0;
		// Where in that page the strip opens, when the start is the saved place
		// and still a page of the chapter: `last_offset`, ten-thousandths of the
		// page at the reading line with the page it was measured on
		// (strip-place.ts). Only that page's: the writers that move the page
		// clear the place with it, and one an importer, a duplicate's merge or a
		// book's edition left beside a page it moved before they did names the
		// old page, and is refused. None is the page's top; a `?p` in the URL
		// brings its own `?in`, which the reader reads.
		const startIn =
			saved && entry.lastPosition === start ? placeOnPage(entry.lastOffset, start) : null;

		return {
			text: false as const,
			series: {
				id: series.id,
				title: edition?.title || series.title,
				kind: series.kind,
				rating: series.rating,
				favourite: series.favourite,
				direction: series.direction,
				defaultMode: modeOf(
					effectiveDirection({ kind: series.kind, direction: null }, series.kindDirection)
				),
				mode: modeOf(effectiveDirection(series, series.kindDirection)),
				books,
				count: series.entries.length,
				single: series.entries.length === 1,
				hidden: series.hidden,
				// An ongoing series whose source has added nothing for eight weeks
				// (doc/MOVE.md): the END page's line and ANOTHER SOURCE cell.
				stale: staleSource(series.id),
				// For the device cache policy: what comes next, and what is on disk.
				entries: series.entries.map((e) => ({
					id: e.id,
					position: e.number,
					label: e.label,
					readAt: e.readAt,
					available: e.available,
					// The page menu: each entry's own cover, and whether its files carry one.
					coverPage: e.coverPage,
					hasCoverFile: withCoverFile.has(e.id)
				})),
				// Where the series' tile comes from: the page menu says it, and offers the way back.
				cover: {
					chosen: chosen && isChosen(chosen) ? chosen : null,
					own: ownChoices(series.id),
					automatic: automaticCover(series.id)
				}
			},
			entry: {
				id: entry.id,
				index,
				name: name(index)!,
				title: entry.title,
				readAt: entry.readAt,
				rating: entry.rating,
				favourite: entry.favourite
			},
			manifest: m,
			// A browsing record (doc/READING-ONLINE.md): its preview, where the top bar's + ADD posts.
			record: recordPreview,
			// What the end page's DELETE asks with.
			deleteAsk: deleteAsk(series, reveal),
			pages,
			start,
			startIn,
			prev: neighbour(index - 1),
			next: neighbour(index + 1),
			/** Japanese: its pages get text blocks to look words up in (doc/JAPANESE.md). */
			// The pack that reads its pages, if any (doc/LANGUAGES.md, "OCR").
			ocr: runsOcr(editionOf()) ? readerOcr(series.id) : { pack: null, done: 0, total: 0 },
			incognito: isIncognito(cookies),
			// The Work's next part, at the end of this series (doc/WORKS.md, "The end of a series").
			work: workEndOf(series.id, reveal),
			/** Its pages kept as highlights: the cell, the scrubber's ticks, the gutter rule. */
			highlights: pageHighlights(entry.id, reveal),
			/** Its languages, for the switch in the top bar; null for a book in one. */
			editions: folded
				? {
						current: entryId,
						list: folded.editions.map((e) => ({
							entryId: e.entryId,
							code: e.code,
							base: e.base,
							pages: e.pages,
							rows: e.rows,
							title: e.title
						}))
					}
				: null
		};
	};

	// Read online (doc/READING-ONLINE.md, "Manga online"): the source may take
	// a while (a browser check is 20-45 s), so the page comes at once and the
	// chapter streams in; a failure is the reader's waiting page, not an error.
	if (readsOnline(entryId)) {
		const key = parseKey(
			(
				getDb().prepare(`SELECT origin_key FROM series WHERE id = ?`).get(series.id) as {
					origin_key: string | null;
				}
			).origin_key
		);
		return {
			text: false as const,
			online: true as const,
			wait: {
				title: series.title,
				entryName: name(index)!,
				seriesId: series.id,
				source: key ? { id: key.sourceId, name: series.source } : null
			},
			waiting: manifest(entryId, reveal).then(
				(m) => ({ ok: true as const, data: build(m) }),
				(e) => ({
					ok: false as const,
					failure: e instanceof EngineError ? e.failure : ('source' as const),
					message: (e as Error).message
				})
			)
		};
	}
	return build(await manifest(entryId, reveal));
};

export const actions: Actions = {
	/**
	 * The end page's DELETE, as its sheet opens: how many highlights the delete
	 * would leave, counted now. The load's `deleteAsk` is read once, and the
	 * readers make and delete highlights inside the mount by fetch, which no
	 * load re-reads. An action, not a GET of its own, so the service worker
	 * leaves it to the server and a web edition's tab answers it in-tab. The
	 * series is found as the page finds it, so a hidden one is the same 404
	 * with reveal off.
	 */
	deleteAsk: async ({ params, cookies }) => {
		const reveal = isRevealed(cookies);
		const series = seriesPage(seenEntryOr404(params.entry, reveal).seriesId, reveal);
		if (!series) error(404, 'not found');
		return {
			highlights: seriesHighlights(series.id, reveal).length,
			// Asked here and not in the load: it reads every pair, for a sheet few openings reach.
			copy:
				Object.values(otherCopies(series.id, twinsOf(series.id, reveal))).find((c) => c.alone) ??
				null
		};
	},
	/**
	 * REMEMBER on the text reader's DIRECTION row: the series reads that
	 * way from now on. The series is found as the page finds it, so a hidden
	 * one is the same 404 with reveal off.
	 */
	textDirection: async ({ request, params, cookies }) => {
		const reveal = isRevealed(cookies);
		const series = seriesPage(seenEntryOr404(params.entry, reveal).seriesId, reveal);
		if (!series) error(404, 'not found');
		if (!takesTextDirection(series.kind)) return fail(400, { message: 'not a book of text' });
		const direction = parseTextDirection((await request.formData()).get('direction'));
		if (!direction) return fail(400, { message: 'no such direction' });
		setTextDirection(series.id, direction);
		return { ok: true };
	}
};
