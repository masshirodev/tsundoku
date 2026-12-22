import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { isIncognito, isRevealed } from '$lib/server/prefs';
import { seenSeriesOr404 } from '$lib/server/seen';
import { downloadsHere, edition } from '$lib/server/edition';
import { seriesPage } from '$lib/server/series';
import {
	addToLibrary,
	configured,
	isAddError,
	isDownloadsError,
	isSourceMangaId,
	mangaKey,
	openFromSource,
	queueSeries,
	seriesForKey,
	sourceManga,
	sourceOfMangaId,
	entryKey
} from '$lib/server/downloads';
import { forgetRecord, recordView } from '$lib/server/browsing';
import { browseSource, keptSeriesTitle, titleKeeper } from '$lib/server/engine/browse';
import { sourceFamily, sourceMedium } from '$lib/server/engine/backend';
import { addWatchingHidden } from '$lib/server/engine/source-flags';
import { searchOrigin, seriesWithOrigin, sourceOrigin } from '$lib/library/origin';
// Where ADD lands and the band it leaves: BROWSE's, since the band is drawn there.
import { addedLanding, type Added } from '../../../browse/added.server';
import { m } from '$lib/paraglide/messages';

/**
 * A search result's preview: the series
 * screen's layout with what the source gave, and + ADD TO LIBRARY in
 * CONTINUE's place. Downloading from here adds it first, after asking (ADD
 * AND DOWNLOAD). A result tsundoku
 * already has opens its series instead; a hidden one, with reveal off, is not found.
 */
function mangaId(raw: string): string {
	if (!configured() || !isSourceMangaId(raw)) error(404, 'not found');
	return raw;
}

/**
 * ADD, and whether it was this ADD that hid the series
 * (`addWatchingHidden`). With reveal on nothing is hidden from the viewer, so
 * nothing is read.
 */
async function add(id: string, reveal: boolean): Promise<Added> {
	const key = reveal ? null : await mangaKey(id).catch(() => null);
	return addWatchingHidden(key, () => addToLibrary(id));
}

/**
 * The band's words for "Only Zip Pack Available", which an anime extension
 * throws when it finds a show's season pages but no episode on them (doc/BROWSE.md,
 * "A pack of seasons, and an episode only in a season's zip"). ▶, ADD and
 * DOWNLOAD meet it once the list the preview showed is older than ten
 * minutes and the source is asked again. The same words come from a site that
 * turned the source away for a moment (doc/ANIME.md), so they are the
 * source's claim, said as its claim, with a way to try again.
 */
const zipOnly = () => m.downloads_preview_zip_only();

/**
 * A refused ▶, ADD or DOWNLOAD: the refusal's own words, except an
 * extension's zip-only answer, recognised by its text (never made a kind),
 * which gets the app's words and keeps the extension's as `detail`.
 */
function refused(e: unknown) {
	const said = (e as Error).message;
	return /only zip pack/i.test(said)
		? fail(409, { message: zipOnly(), detail: said })
		: fail(409, { message: said });
}

export const load: PageServerLoad = async ({ params, cookies, url }) => {
	const id = mangaId(params.id);
	let key: string | null;
	try {
		key = await mangaKey(id);
	} catch {
		error(503, m.downloads_not_answering());
	}
	if (!key) error(404, 'not found');
	// Back to where it was found: a source's BROWSE page, or the search. The
	// series keeps it when it's added, or when it already was.
	const q = url.searchParams.get('q') ?? '';
	const from = sourceOrigin(url.searchParams.get('from'));
	const browsed = from.startsWith('/browse/') ? from : '';
	const origin = browsed || searchOrigin(q);
	const mine = seriesForKey(key);
	if (mine) {
		seenSeriesOr404(mine.id, isRevealed(cookies));
		redirect(303, seriesWithOrigin(mine.id, origin));
	}
	// Hidden means hidden: a mostly-hidden source's series isn't previewed with reveal off.
	const sourceId = sourceOfMangaId(id);
	const source = sourceId ? browseSource(sourceId, isRevealed(cookies)) : null;
	if (!sourceId || !source) error(404, 'not found');
	// Its title from an earlier visit, while the tab's engine starts
	// (doc/BROWSE.md, "While the engine starts"). Incognito keeps none.
	const inTab = edition() === 'web';
	const keptTitle = inTab ? keptSeriesTitle(sourceId, id) : null;
	const keep = inTab && !isIncognito(cookies) ? titleKeeper(sourceId, id) : null;
	const family = sourceFamily(sourceId);
	// A browsing record of it (doc/READING-ONLINE.md): what was watched, where it
	// stopped, and when it goes. Rows are matched by their address at the source.
	const record = recordView(key);
	const asked = sourceManga(id).then((found) => {
		if (found) keep?.(found.title);
		return found && record
			? {
					...found,
					states: Object.fromEntries(
						found.chapters.map((c) => [c.id, record.entries[entryKey(c.url)] ?? null])
					)
				}
			: found;
	});
	asked.catch(() => {});
	// Where the server runs in the browser, a refusal can reach the page before
	// its `{#await}` is there to take it, and a refusal nobody takes while the
	// tab starts is a broken start, which ends the library (web/boot.js,
	// `handOver`). So there a source's failure is an answer, drawn as the same
	// line, whatever failed and however soon; its reason goes to the log.
	const manga = __WEB_EDITION__
		? asked.catch((e: unknown) => {
				console.error(
					`tsundoku: ${source.name} did not answer a preview: ${(e as Error)?.message ?? e}`
				);
				return { failed: true as const };
			})
		: asked;
	return {
		id,
		q,
		from: browsed,
		origin,
		// What its source serves, known before it answers (doc/KINDS.md).
		medium: sourceMedium(sourceId),
		// Whether this edition keeps what it serves: no DOWNLOAD row where it doesn't.
		downloadsHere: !!family && downloadsHere(edition(), family),
		sourceName: source.name,
		keptTitle,
		record: record && { ...record, entries: undefined },
		manga
	};
};

export const actions: Actions = {
	/**
	 * An episode, played without ADD (doc/READING-ONLINE.md): the series
	 * becomes a browsing record on the first open, on no shelf, its progress and
	 * HISTORY kept for ADD later.
	 */
	/** FORGET: the record's place and marks go now; HISTORY keeps its reading, dimmed. */
	forget: async ({ params }) => {
		const key = await mangaKey(mangaId(params.id)).catch(() => null);
		const record = key ? recordView(key) : null;
		if (record) forgetRecord(record.seriesId);
		return { forgotten: true };
	},
	open: async ({ params, request }) => {
		const id = mangaId(params.id);
		const ep = String((await request.formData()).get('ep') ?? '');
		if (!ep) return fail(400, { message: m.downloads_preview_no_episode() });
		let entryId: number | null;
		try {
			entryId = await openFromSource(id, ep);
		} catch (e) {
			if (isAddError(e)) return refused(e);
			throw e;
		}
		if (entryId === null) return fail(409, { message: m.downloads_preview_cant_open() });
		redirect(303, `/read/${entryId}`);
	},
	/** + ADD TO LIBRARY: into both libraries, then the new series, with a band to UNDO. */
	add: async ({ params, request, cookies }) => {
		const id = mangaId(params.id);
		const origin = String((await request.formData()).get('from') ?? '');
		const reveal = isRevealed(cookies);
		let added: Added;
		try {
			added = await add(id, reveal);
		} catch (e) {
			if (isAddError(e)) return refused(e);
			throw e;
		}
		redirect(303, addedLanding(added, id, origin, reveal, { added: id }));
	},
	/**
	 * DOWNLOAD's FIRST 10 or ALL N, confirmed: a download lives in
	 * the library, so it's ADD, then the queue, then the new series. The add
	 * stands if the queue doesn't answer: the series' own DOWNLOAD row says
	 * so, and the band says how many were queued.
	 */
	addDownload: async ({ params, request, cookies }) => {
		const id = mangaId(params.id);
		const form = await request.formData();
		const which = form.get('which') === 'all' ? 'all' : 'next';
		const origin = String(form.get('from') ?? '');
		const reveal = isRevealed(cookies);
		let added: Added;
		try {
			added = await add(id, reveal);
		} catch (e) {
			if (isAddError(e)) return refused(e);
			throw e;
		}
		const { seriesId } = added;
		// The series this ADD hid is the viewer's to queue, even when reveal is
		// off: queueing it shows nothing. Only that one: a
		// series already here and hidden for its own reasons is not found
		// outside reveal, and is not queued.
		const s = seriesPage(seriesId, reveal || added.hidByThisAdd);
		let queued = 'none';
		try {
			const r = s ? await queueSeries(seriesId, s.entries, which) : null;
			if (r) queued = String(r.queued);
		} catch (e) {
			if (!isDownloadsError(e)) throw e;
			queued = 'down';
		}
		redirect(303, addedLanding(added, id, origin, reveal, { added: id, queued }));
	}
};
