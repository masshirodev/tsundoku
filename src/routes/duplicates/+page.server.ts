import type { PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import { openQueue } from '$lib/server/dupes';
import { manyCount, waitingNow } from '$lib/server/dupes-many';

/**
 * The duplicate books review (Pair Review; doc/DUPLICATE-BOOKS.md): the pairs
 * to settle, closest first, as many as reveal lets be seen. `?pair=` opens on
 * one, from a series screen's band; `?row=` is that row of the list, whose COMPARE
 * looks at its pair alone and decides only what the row does.
 */
export const load: PageServerLoad = ({ cookies, url }) => {
	const reveal = isRevealed(cookies);
	const pairs = openQueue(reveal);
	// What the covers and page thumbnails are asked for with.
	const info = getDb().prepare(`SELECT bytes, page_count, cover_page FROM entries WHERE id = ?`);
	const art = (entryId: number) => {
		const r = info.get(entryId) as { bytes: number; page_count: number; cover_page: number | null };
		return { id: entryId, bytes: r.bytes, pageCount: r.page_count, coverPage: r.cover_page };
	};
	return {
		pairs: pairs.map((p) => ({ ...p, art: { a: art(p.a.entryId), b: art(p.b.entryId) } })),
		start: url.searchParams.get('pair'),
		row: url.searchParams.get('row'),
		many: manyCount(pairs),
		waiting: waitingNow(reveal)
	};
};
