import { error, fail, isRedirect, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { edition, hasDisk } from '$lib/server/edition';
import { getDb } from '$lib/server/db';
import { seenEntryOr404 } from '$lib/server/seen';
import { visibleEntry } from '$lib/server/visibility';
import { serverParam, shownCatalog } from '$lib/server/opds/servers';
import { feedOf } from '$lib/server/opds/client';
import { addSeries, AddRefused, entriesOfBooks, seriesKey } from '$lib/server/opds/library';
import { opdsReadsOnline } from '$lib/server/opds/read';
import { keepBook, cancelKeep } from '$lib/server/opds/keep';
import { seriesView, troubleOf } from '$lib/server/opds/views';
import { hostPort, parseAddress } from '$lib/opds/address';
import { m } from '$lib/paraglide/messages';

/**
 * A series on a server (doc/OPDS.md, "A series from a server"; the boards
 * Series-Desktop and Series-Tablet): its books, each with its format and how
 * it is read here, READ, and + ADD TO LIBRARY. Nothing is downloaded by ADD:
 * a book is read from the server each time, unless the server sends only
 * whole files, which are downloaded to be read and stay kept.
 */
export const load: PageServerLoad = async ({ params, url, cookies }) => {
	const s = serverParam(params.id);
	const feed = url.searchParams.get('feed');
	if (!s || !feed) error(404, 'not found');
	const reveal = isRevealed(cookies);
	const a = parseAddress(shownCatalog(s));
	const head = {
		server: { id: s.id, name: s.name, where: typeof a === 'string' ? '' : hostPort(a) },
		added: url.searchParams.get('added') === '1',
		now: Date.now(),
		// Whose room a book's TOO BIG names: the disk's on a computer, else the browser's share.
		disk: hasDisk(edition())
	};
	try {
		return {
			...head,
			series: await seriesView(s, { feed, book: url.searchParams.get('book') }, reveal),
			trouble: null
		};
	} catch (e) {
		return { ...head, series: null, trouble: troubleOf(e) };
	}
};

const asked = async (request: Request) => {
	const form = await request.formData();
	return {
		feed: String(form.get('feed') ?? ''),
		book: String(form.get('book') ?? '') || null,
		read: String(form.get('read') ?? ''),
		entry: Number(form.get('entry'))
	};
};

export const actions: Actions = {
	/** + ADD TO LIBRARY: the series and its place on the server, nothing downloaded. */
	add: async ({ params, request, url }) => {
		const s = serverParam(params.id);
		if (!s) error(404, 'not found');
		const a = await asked(request);
		try {
			const feed = await feedOf(s, a.feed);
			addSeries(s, a.feed, feed, { alone: a.book });
		} catch (e) {
			if (e instanceof AddRefused) return fail(409, { refused: e.message });
			return fail(502, { trouble: troubleOf(e) });
		}
		redirect(
			303,
			`${url.pathname}?${new URLSearchParams({ feed: a.feed, ...(a.book ? { book: a.book } : {}), added: '1' })}`
		);
	},
	/**
	 * READ: a book read page by page opens in the reader; one the server sends
	 * only whole is downloaded first (its page says how far, with CANCEL). A
	 * series not in the library is kept as a browsing record, as a source's
	 * chapter read from its preview is (doc/READING-ONLINE.md).
	 */
	read: async ({ params, request, cookies }) => {
		const s = serverParam(params.id);
		if (!s) error(404, 'not found');
		const a = await asked(request);
		try {
			const feed = await feedOf(s, a.feed);
			const seriesId = addSeries(s, a.feed, feed, { alone: a.book, browsing: true });
			const e = entriesOfBooks(seriesId, seriesKey(s, a.feed, a.book)).get(a.read);
			// A book of a library series the viewer may not see is no book here:
			// keeping it would start a download its own page then 404s.
			if (!e || !visibleEntry(getDb(), e.id, isRevealed(cookies)))
				return fail(404, { refused: m.opds_refused_no_book() });
			if (e.available || opdsReadsOnline(e.id)) redirect(303, `/read/${e.id}`);
			const started = keepBook(e.id);
			if (!started) return fail(404, { refused: m.opds_refused_not_book() });
			redirect(303, `/read/${e.id}/download`);
		} catch (e) {
			if (isRedirect(e)) throw e;
			if (e instanceof AddRefused) return fail(409, { refused: e.message });
			return fail(502, { trouble: troubleOf(e) });
		}
	},
	/** CANCEL on a book downloading: nothing of it is kept. */
	cancel: async ({ request, cookies }) => {
		const a = await asked(request);
		cancelKeep(seenEntryOr404(a.entry, isRevealed(cookies)).id);
		return { cancelled: a.entry };
	}
};
