import { error, redirect, type Cookies } from '@sveltejs/kit';
import type { SeriesPage } from '$lib/library/series';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import { seriesPage } from '$lib/server/series';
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
/**
 * The entry's series, or the same 404 as a missing one when the viewer may
 * not see it (doc/PRIVACY.md, "hidden means hidden"). It comes first in the
 * load and in both actions: placed after the kept book's redirect, a hidden
 * kept book would answer 303 and a hidden unkept one 404, which names the
 * hidden ones by id.
 */
function visibleEntry(entry: string, cookies: Cookies): { id: number; series: SeriesPage } {
	const id = Number(entry);
	const row = Number.isInteger(id)
		? (getDb().prepare(`SELECT series_id FROM entries WHERE id = ?`).get(id) as
				{ series_id: number } | undefined)
		: undefined;
	const series = row ? seriesPage(row.series_id, isRevealed(cookies)) : null;
	if (!series) error(404, 'not found');
	return { id, series };
}

export const load: PageServerLoad = ({ params, cookies }) => {
	const { id, series } = visibleEntry(params.entry, cookies);
	const b = opdsBook(id);
	if (!b) error(404, 'not found');
	if (b.available) redirect(303, `/read/${id}`);
	const e = getDb().prepare(`SELECT label FROM entries WHERE id = ?`).get(id) as { label: string };
	const way = readWayOf(b);
	return {
		entry: id,
		title: series.title,
		label: e.label,
		seriesId: series.id,
		server: b.server?.name ?? null,
		size: way.way === 'file' && way.file.size ? sizeName(way.file.size) : null,
		state: keepState(id)
	};
};

export const actions: Actions = {
	cancel: ({ params, cookies }) => {
		cancelKeep(visibleEntry(params.entry, cookies).id);
		return { cancelled: true };
	},
	again: ({ params, cookies }) => {
		keepBook(visibleEntry(params.entry, cookies).id);
		return { again: true };
	}
};
