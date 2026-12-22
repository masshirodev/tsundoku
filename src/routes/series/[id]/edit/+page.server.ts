import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { seenSeriesOr404 } from '$lib/server/seen';
import { visibleSeries } from '$lib/server/visibility';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import { tvAsks } from '$lib/server/library-file/view';
import { isShow, saveSeries } from '$lib/server/series-edit';
import { editOf, TOLD, type Typed } from '$lib/library/series-edit';
import { coversChanged, refreshSeriesCover } from '$lib/server/covers';
import { openedFacts, parsePosted, postedCovers } from '../posted-facts';
import { postedKind } from './posted-kind';
import { editView } from './view.server';

export const load: PageServerLoad = ({ params, cookies, request }) => {
	const reveal = isRevealed(cookies);
	const { id } = seenSeriesOr404(params.id, reveal);
	// A TV types nothing: the address opens the series (doc/TV.md).
	if (tvAsks(request)) redirect(303, `/series/${id}`);
	// A browsing record has no edit page: the same answer as a hidden or missing series.
	const view = editView(id, reveal);
	if (!view) error(404, 'not found');
	return view;
};

export const actions: Actions = {
	/**
	 * SAVE: what the fields hold against what the page opened with, all of it or
	 * none. With script the answer is the page's, which leaves and hands the
	 * series screen its UNDO; without, the series opens with the new words.
	 */
	default: async ({ request, params, cookies }) => {
		const id = Number(params.id);
		// Gone, hidden since the page opened, or never there: the page's own GONE,
		// not an error page, for a form that was drawn (the load's guard asked the same).
		if (!visibleSeries(getDb(), id, isRevealed(cookies)))
			return fail(404, { kind: 'gone' as const });
		if (tvAsks(request)) redirect(303, `/series/${id}`);
		const form = await request.formData();
		const opened = openedFacts(parsePosted(form.get('opened')));
		// A form without script has no cover to say anything of.
		const cover = postedCovers(parsePosted(form.get('cover')));
		const kind = postedKind(parsePosted(form.get('kind')));
		if (!opened || !cover || kind === null) return fail(400, { kind: 'stale' as const });
		const text = (name: string) => {
			const v = form.get(name);
			return typeof v === 'string' ? v : null;
		};
		const typed: Typed = {
			title: text('title') ?? opened.was.title.value,
			names: form.getAll('name').filter((n): n is string => typeof n === 'string'),
			description: text('description') ?? '',
			// No cell picked: as it was.
			status: text('status') ?? opened.was.status.value,
			keep: {},
			cover,
			kind,
			asked: text('asked') !== null
		};
		const added = text('add')?.trim();
		if (added) typed.names.push(added);
		for (const f of TOLD) {
			const words = text(`keep-${f}`);
			if (words !== null) typed.keep[f] = words;
		}
		const edit = editOf(opened, typed, { show: isShow(id) });
		// A form without the field says nothing of the synopsis; an empty one empties it.
		if (text('description') === null) delete edit.description;
		const saved = saveSeries(id, edit, isRevealed(cookies));
		if (!saved) return fail(404, { kind: 'gone' as const });
		if (saved.kind === 'refused') return fail(400, saved);
		if (saved.kind === 'conflict') {
			const now = editView(id, isRevealed(cookies));
			return fail(409, { ...saved, now: now!.facts });
		}
		// Made before the answer, so the screen it opens draws the new cover.
		if (saved.kind === 'saved') {
			// Another kind's automatic cover may be another picture.
			if (saved.undo.kind) await refreshSeriesCover(id).catch(() => 'failed');
			await coversChanged(id, saved.undo.cover ?? []);
		}
		if (request.headers.get('x-sveltekit-action') !== 'true') redirect(303, `/series/${id}`);
		return saved.kind === 'same'
			? { kind: 'same' as const }
			: {
					kind: 'saved' as const,
					changed: saved.changed,
					undo: saved.undo,
					facts: { title: saved.facts.title, status: saved.facts.status }
				};
	}
};
