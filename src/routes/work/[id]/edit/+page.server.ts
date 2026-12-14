import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { tvAsks } from '$lib/server/library-file/view';
import { isRevealed } from '$lib/server/prefs';
import { saveWork, StaleWorkError } from '$lib/server/works';
import { editOf, type Typed } from '$lib/library/series-edit';
import { openedFacts, parsePosted, postedCovers } from '../../../series/[id]/posted-facts';
import { workEditView } from './view.server';

export const load: PageServerLoad = ({ params, cookies, request }) => {
	// A TV types nothing: the address opens the Work (doc/TV.md).
	if (tvAsks(request)) redirect(303, `/work/${Number(params.id)}`);
	const view = workEditView(Number(params.id), isRevealed(cookies));
	if (!view) error(404, 'not found');
	return view;
};

export const actions: Actions = {
	/**
	 * SAVE, as a series' page does it (series/[id]/edit): all of it or none, and the
	 * page takes the answer's UNDO to the Work screen. `made` is the moment of making
	 * the page read: another Work under this id is refused (`StaleWorkError`).
	 */
	default: async ({ request, params, cookies }) => {
		const id = Number(params.id);
		if (tvAsks(request)) redirect(303, `/work/${id}`);
		const reveal = isRevealed(cookies);
		const form = await request.formData();
		const opened = openedFacts(parsePosted(form.get('opened')));
		const cover = postedCovers(parsePosted(form.get('cover')));
		const made = Number(form.get('made'));
		if (!opened || !cover || !Number.isSafeInteger(made))
			return fail(400, { kind: 'stale' as const });
		const text = (name: string) => {
			const v = form.get(name);
			return typeof v === 'string' ? v : null;
		};
		const typed: Typed = {
			title: text('title') ?? opened.was.title.value,
			names: form.getAll('name').filter((n): n is string => typeof n === 'string'),
			description: '',
			status: '',
			keep: {},
			cover
		};
		const added = text('add')?.trim();
		if (added) typed.names.push(added);
		let saved: ReturnType<typeof saveWork>;
		try {
			saved = saveWork(id, made, editOf(opened, typed), reveal);
		} catch (e) {
			if (e instanceof StaleWorkError) return fail(400, { kind: 'gone' as const });
			throw e;
		}
		if (!saved) return fail(404, { kind: 'gone' as const });
		if (saved.kind === 'refused') return fail(400, saved);
		if (saved.kind === 'conflict')
			return fail(409, { ...saved, now: workEditView(id, reveal)!.facts });
		if (request.headers.get('x-sveltekit-action') !== 'true') redirect(303, `/work/${id}`);
		return saved.kind === 'same'
			? { kind: 'same' as const }
			: { kind: 'saved' as const, changed: saved.changed, undo: saved.undo };
	}
};
