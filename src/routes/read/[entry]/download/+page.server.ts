import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { opdsBook, readWayOf } from '$lib/server/opds/library';
import { cancelKeep, keepBook, keepState } from '$lib/server/opds/keep';
import { sizeName } from '$lib/opds/formats';

/**
 * READ on a book a server sends only whole (doc/OPDS.md, "A book sent
 * whole"; the board Read-Download-Phone): 00 — DOWNLOADING THE FILE, how far
 * it has got, and CANCEL. The reader opens by itself once it is kept. A book
 * bigger than the room left is refused before anything is written, and
 * this page says so (the board Err-TooBig-Tablet).
 */
export const load: PageServerLoad = ({ params }) => {
	const id = Number(params.entry);
	const b = Number.isInteger(id) ? opdsBook(id) : null;
	if (!b) error(404, 'not found');
	if (b.available) redirect(303, `/read/${id}`);
	const e = getDb()
		.prepare(
			`SELECT e.label, e.title, s.title AS series, s.id AS series_id FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(id) as { label: string; title: string; series: string; series_id: number };
	const way = readWayOf(b);
	return {
		entry: id,
		title: e.series,
		label: e.label,
		seriesId: e.series_id,
		server: b.server?.name ?? null,
		size: way.way === 'file' && way.file.size ? sizeName(way.file.size) : null,
		state: keepState(id)
	};
};

export const actions: Actions = {
	cancel: ({ params }) => {
		cancelKeep(Number(params.entry));
		return { cancelled: true };
	},
	again: ({ params }) => {
		keepBook(Number(params.entry));
		return { again: true };
	}
};
