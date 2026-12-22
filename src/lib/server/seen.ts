import { error } from '@sveltejs/kit';
import { getDb } from './db.ts';
import { visibleEntry, visibleSeries, type SeenEntry, type SeenSeries } from './visibility.ts';
import { visibleWork, type WorkRecord } from './works.ts';

/**
 * The route guards (doc/LIBRARY.md, "Hidden means hidden"): every route that
 * takes a series, an entry or a Work by id asks one of these first, so an id
 * the viewer may not see answers exactly as an id nothing holds. A hand-typed
 * id must not tell a hidden series from a missing one.
 *
 * They live apart from `visibility.ts` because they throw SvelteKit's 404 and
 * open the database; `visibility.ts` imports nothing, so `db.ts` can build its
 * triggers from the rule there without a cycle. `tests/visibility-guard.spec.ts`
 * lists every `[param]` route and fails on one that calls none of these and
 * is not exempt with a reason.
 */

/** A path or form id: a positive integer, or the same 404 as a missing one. */
function idOr404(raw: string | number | null | undefined): number {
	const id = typeof raw === 'number' ? raw : Number(raw ?? '');
	if (!Number.isInteger(id) || id <= 0) error(404, 'not found');
	return id;
}

/**
 * The series behind a route's id, or a 404. A browsing record passes: whether
 * the route takes one is its own question, asked after this.
 */
export function seenSeriesOr404(
	raw: string | number | null | undefined,
	reveal: boolean
): SeenSeries {
	const seen = visibleSeries(getDb(), idOr404(raw), reveal);
	if (!seen) error(404, 'not found');
	return seen;
}

/** The entry behind a route's id, and its series, or a 404. */
export function seenEntryOr404(
	raw: string | number | null | undefined,
	reveal: boolean
): SeenEntry {
	const seen = visibleEntry(getDb(), idOr404(raw), reveal);
	if (!seen) error(404, 'not found');
	return seen;
}

/** The Work behind a route's id, or a 404: the rule `workPage` answers by (`visibleWork`). */
export function seenWorkOr404(
	raw: string | number | null | undefined,
	reveal: boolean
): WorkRecord {
	const work = visibleWork(idOr404(raw), reveal);
	if (!work) error(404, 'not found');
	return work;
}
