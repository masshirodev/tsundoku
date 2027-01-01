import { error, redirect, type Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { seenEntryOr404 } from '$lib/server/seen';
import type { SeenEntry } from '$lib/server/visibility';
import { isRevealed } from '$lib/server/prefs';
import { opdsBook, readWayOf } from '$lib/server/opds/library';
import { cancelKeep, keepBook, keepState } from '$lib/server/opds/keep';
import { sizeName } from '$lib/opds/formats';
import { edition, hasDisk } from '$lib/server/edition';

/**
 * READ on a book a server sends only whole (doc/OPDS.md, "A book sent
 * whole"; the board Read-Download-Phone): 00 — DOWNLOADING THE FILE, how far
 * it has got, and CANCEL. The reader opens by itself once it is kept. A book
 * bigger than the room left is refused before anything is written, and
 * this page says so (the board Err-TooBig-Tablet).
 */
/**
 * The entry and its series, or the same 404 as a missing one when the viewer
 * may not see it (doc/PRIVACY.md, "hidden means hidden"). It comes first in
 * the load and in both actions: placed after the kept book's redirect, a
 * hidden kept book would answer 303 and a hidden unkept one 404, which names
 * the hidden ones by id. The guard's answer is all it reads: the load reruns
 * every half second while the book downloads, and the series page's whole
 * card and entry list would be read again on each tick.
 */
function seenBook(entry: string, cookies: Cookies): SeenEntry {
	return seenEntryOr404(entry, isRevealed(cookies));
}

export const load: PageServerLoad = ({ params, cookies }) => {
	const { id, seriesId } = seenBook(params.entry, cookies);
	const b = opdsBook(id);
	if (!b) error(404, 'not found');
	if (b.available) redirect(303, `/read/${id}`);
	// One row for the page's two strings: the series' title and the book's label.
	const e = getDb()
		.prepare(
			`SELECT e.label, s.title FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(id) as { label: string; title: string };
	const way = readWayOf(b);
	return {
		entry: id,
		title: e.title,
		label: e.label,
		seriesId,
		server: b.server?.name ?? null,
		size: way.way === 'file' && way.file.size ? sizeName(way.file.size) : null,
		state: keepState(id),
		// Whose room TOO BIG names: the disk's on a computer, else the browser's share.
		disk: hasDisk(edition())
	};
};

export const actions: Actions = {
	cancel: ({ params, cookies }) => {
		cancelKeep(seenBook(params.entry, cookies).id);
		return { cancelled: true };
	},
	again: ({ params, cookies }) => {
		keepBook(seenBook(params.entry, cookies).id);
		return { again: true };
	}
};
