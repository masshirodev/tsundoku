import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import { VISIBLE_SQL } from '$lib/server/visibility';
import { coversChanged } from '$lib/server/covers';
import {
	holdPictures,
	mayUse,
	readChoice,
	seriesOwner,
	writeChoice
} from '$lib/server/series-covers';
import { choiceFrom, isChosen, type CoverChoice } from '$lib/library/cover-pick';
import { choiceOfBody, type CoverBody, type CoverWas } from '$lib/library/cover-menu';

/**
 * The page menu's choices (doc/COVERS.md, "Chosen"). The body names
 * what to set, each part optional:
 *
 * - `book`: the pressed book's cover page (0-based), or null for automatic;
 * - `series`: the series' cover, a page of one of its entries, or null.
 *
 * It answers with what was there before, the whole choice (a kept picture and
 * its cut too), which either part takes back, so UNDO is the same call with the
 * answer. What comes back is a claim: a picture is put back only for the series
 * it was chosen for. The series' thumbnail is remade before it
 * answers, so the tile shows the new cover next time it's drawn. Hidden
 * means hidden: a 404 while reveal is off.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const b = (await request.json().catch(() => null)) as Partial<CoverBody> | null;
	const entryId = Number(b?.entryId);
	if (!b || !Number.isInteger(entryId)) error(400, 'which entry');
	const db = getDb();
	const e = db
		.prepare(
			`SELECT e.id, e.series_id, e.page_count FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
			WHERE e.id = ? AND (? OR ${VISIBLE_SQL})`
		)
		.get(entryId, isRevealed(cookies) ? 1 : 0) as
		| {
				id: number;
				series_id: number;
				page_count: number;
		  }
		| undefined;
	if (!e) error(404, 'not found');
	const owner = seriesOwner(e.series_id, isRevealed(cookies));
	const now = Date.now();
	/** The choice a part asks for, later than the one there, or a 400. */
	const asked = (v: CoverBody['book'] | CoverBody['series'], of: number | null): CoverChoice => {
		const c = choiceFrom(choiceOfBody(v, e.id));
		if (!c) error(400, 'no such cover');
		if (c.picture !== '' && !(owner && mayUse(owner, c.picture))) error(400, 'no such picture');
		if (c.entry !== null) {
			// A page of an entry of this series (a book's, its own), and a page it has.
			const has = db
				.prepare(`SELECT page_count AS n FROM entries WHERE id = ? AND series_id = ?`)
				.get(c.entry, e.series_id) as { n: number } | undefined;
			if (!has || c.page! >= has.n || (of !== null && c.entry !== of)) error(400, 'no such page');
		}
		return { ...c, at: Math.max(now, (readChoice(e.series_id, of, db)?.at ?? -1) + 1) };
	};

	const was: CoverWas = {};
	const changed = db
		.transaction(() =>
			(['book', 'series'] as const).flatMap((part) => {
				if (!(part in b)) return [];
				const of = part === 'book' ? e.id : null;
				const now = asked(b[part], of);
				const had = readChoice(e.series_id, of, db)!;
				was[part] = isChosen(had) ? had : null;
				writeChoice(e.series_id, of, now, db);
				return [{ of, was: had, now }];
			})
		)
		.immediate();
	if (owner) holdPictures(owner, changed);
	// The series' tile: its chosen page, or -- a book's cover changing -- its
	// first book's. Made now, from this computer's files only.
	await coversChanged(e.series_id, changed);
	const at = (
		db.prepare(`SELECT cover_at FROM series WHERE id = ?`).get(e.series_id) as {
			cover_at: number | null;
		}
	).cover_at;
	return json({ was, coverAt: at });
};
