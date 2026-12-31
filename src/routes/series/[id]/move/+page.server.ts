import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { linkedNames } from '$lib/server/catalogue';
import { hasScript } from '$lib/server/prefs';
import { downloadsBackend } from '$lib/server/engine/run';
import { parseSourceMangaId } from '$lib/server/engine/backend';
import { pastedSourceId } from './paste.server';
import { askOne, compared, movable, offsetOf, seasonScope } from './access.server';
import { seriesBandQuery } from '../series-bands';
import { applyMove, candidateOf, moveSources, MoveError, withLanguages } from '$lib/server/move';
import { isDownloadsError } from '$lib/server/downloads';
import { m } from '$lib/paraglide/messages';

/**
 * MOVE TO ANOTHER SOURCE (doc/MOVE.md; Migrate Calls, boards 2–4): the
 * candidates live, the comparison beside them, and one tap to move. A page
 * of its own because the search is slow and live and the comparison is
 * something to read (Q1). Hidden means hidden: without reveal the series is
 * the same 404, and a hidden series is never searched by itself.
 */

/**
 * Each source's answer as a Settled (never rejecting), streamed with script;
 * without it the server waits for every source (as the download search
 * does). A site behind a browser check takes 20–45 s on a first call.
 * The listing shares the answers kept for these words (`askOne`'s `fresh`).
 */
async function groups(
	asked: { id: string; name: string; lang: string }[],
	q: string,
	reveal: boolean,
	script: boolean
) {
	const all = asked.map((s) => ({ ...s, hits: askOne(s.id, q, reveal, false) }));
	if (script) return all;
	return Promise.all(all.map(async (g) => ({ ...g, hits: await g.hits })));
}

export const load: PageServerLoad = async ({ params, cookies, url, untrack }) => {
	// A hidden series is unreachable while reveal is off: the same 404 as the series.
	const { id, reveal, state, series } = movable(params.id, cookies);
	const script = hasScript(cookies);

	// One season of a merged show (its SOURCE line's MOVE →), searched by that season's own title.
	const scope = seasonScope(id, url.searchParams.get('season'));
	const qParam = url.searchParams.get('q');
	// A hidden series is never searched by itself (LINK's rule): the field is
	// filled and nothing is asked until the user taps SEARCH.
	const q = qParam !== null ? qParam.trim() : series.hidden ? '' : scope?.title || series.title;

	// OTHER NAMES: the series' own alternative titles, and its catalogue's names.
	const names = [...new Set([...series.altTitles, ...linkedNames(id)].filter(Boolean))];

	// The search depends on `q`, the comparison on `to`. `to` and
	// `offset` are read untracked, so picking a candidate (or setting the
	// offset) is a navigation that never runs this load again, and so never
	// asks every source again: the page asks `./compare` for the one pick. A
	// reload, or a page without script, still lands here with `to` and gets
	// its comparison from this load, once.
	const offset = untrack(() => offsetOf(url.searchParams.get('offset')));
	let to = untrack(() => url.searchParams.get('to'));
	const paste = (url.searchParams.get('paste') ?? '').trim();
	let pasteFailed = false;
	if (!to && paste) {
		to = pastedSourceId(paste, state.kind);
		pasteFailed = !to;
	}

	const sources = q
		? withLanguages(await moveSources(state.kind, reveal, state.formerSourceId).catch(() => []))
		: [];
	// Streamed with script, so the list paints at once and the comparison
	// follows; waited for without it.
	const comparison = to ? compared(id, to, reveal, offset, undefined, scope?.season ?? null) : null;

	return {
		series: {
			id: series.id,
			title: series.title,
			kind: series.kind,
			status: series.status,
			hidden: series.hidden,
			altTitles: series.altTitles,
			entries: series.entries.length,
			hue: series.hue
		},
		state,
		/** One season's MOVE: its number and its source, which the bar names. */
		season: scope ? { number: scope.season, source: scope.source } : null,
		q,
		names,
		to,
		offset,
		paste,
		pasteFailed,
		comparison: script || !comparison ? comparison : await comparison,
		groups: q ? await groups(sources, q, reveal, script) : [],
		all: sources.map((s) => ({ id: s.id, name: s.name, lang: s.lang })),
		// Only the engine can say a site's browser check is being passed.
		engine: downloadsBackend() === 'engine'
	};
};

export const actions: Actions = {
	/**
	 * MOVE, the one tap: the candidate's chapters are asked afresh, the map is
	 * built again (never trusting the page's), and the series is moved in one
	 * transaction. Nothing downloads.
	 */
	move: async ({ request, params, cookies }) => {
		const { id, state } = movable(params.id, cookies);
		const form = await request.formData();
		const to = String(form.get('to') ?? '');
		const offset = offsetOf(String(form.get('offset') ?? ''));
		const scope = seasonScope(id, form.get('season') as string | null);
		if (!parseSourceMangaId(to)) return fail(400, { message: m.series_move_choose_first() });
		try {
			const candidate = await candidateOf(state.kind, to);
			const result = applyMove(
				id,
				{
					key: candidate.key,
					source: candidate.source,
					sourceId: candidate.sourceId,
					url: candidate.url
				},
				candidate.chapters,
				{ offset: offset ?? 1, ...(scope ? { season: scope.season } : {}) }
			);
			const q = seriesBandQuery('moved', { moved: 1, added: result.added, kept: result.kept });
			redirect(303, `/series/${id}?${q}`);
		} catch (e) {
			if (e instanceof MoveError || isDownloadsError(e)) return fail(503, { message: e.message });
			throw e;
		}
	}
};
