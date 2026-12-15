import { seasonFacts, showRowFacts, type ShowRowFacts } from '$lib/server/season-facts';

/** A show row's facts, and whether the series is already a merged show. */
export type ShowFactsAnswer = ShowRowFacts & { merged: boolean };

/**
 * `showRowFacts`, with `merged` beside each answer: whether the series already
 * holds a season merged into it, the test `mergeSeasons` refuses on ("is
 * already part of a merged show"). GROUP's sheet reads it to leave ONE SHOW
 * out rather than offer it and refuse after MERGE. Every place a selection's
 * show facts come from answers through here: the library's and the search's
 * loads (`groupFacts`) and `/series/facts`, the pages after the first's and
 * the by-id read's ask. Only the ids `showRowFacts` answered are asked (video
 * kinds the viewer can see), so it adds one query a show row.
 */
export function showFactsWithMerged(
	ids: readonly number[],
	reveal: boolean
): Record<string, ShowFactsAnswer> {
	const out: Record<string, ShowFactsAnswer> = {};
	for (const [id, facts] of Object.entries(showRowFacts(ids, reveal)))
		out[id] = { ...facts, merged: seasonFacts(Number(id)).length > 0 };
	return out;
}
