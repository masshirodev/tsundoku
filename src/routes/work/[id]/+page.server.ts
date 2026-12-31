import { error, fail, redirect, type Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { parseRating } from '$lib/library/rating';
import { continuePart } from '$lib/library/works';
import { resumeEntry } from '$lib/server/library';
import {
	StaleWorkError,
	WorkError,
	addSeries,
	reorder,
	setWorkFavourite,
	setWorkRating,
	takeOut,
	ungroup,
	undoAdd,
	undoTakeOuts,
	undoWorkSave,
	visibleWork,
	workPage
} from '$lib/server/works';
import { seenWorkOr404 } from '$lib/server/seen';
import { m } from '$lib/paraglide/messages';
import {
	editUndo,
	parsePosted,
	takeOutFactsList,
	workAddFacts
} from '../../series/[id]/posted-facts';
import { homeBandQuery } from '../../home-band';

/**
 * A Work's own screen (Work-Screen; doc/WORKS.md, question 2). `workPage` is
 * null for a Work that does not exist and for one hidden whole while reveal is
 * off: both are the same 404, because a hidden Work must not be findable by
 * trying ids.
 */
export const load: PageServerLoad = async ({ params, cookies }) => {
	const reveal = isRevealed(cookies);
	const { id } = seenWorkOr404(params.id, reveal);
	const page = workPage(id, { reveal });
	if (!page) error(404, 'not found');
	const current = continuePart(page.parts);
	const first = page.parts[0];
	return {
		...page,
		reveal,
		// CONTINUE across the Work: the part CONTINUE opens and where ▶ resumes in
		// it; once the run is read, part 1 is the way back in (Work-Screen).
		resume: current ? resumeEntry(current.seriesId) : null,
		again: first ? resumeEntry(first.seriesId) : null
	};
};

/**
 * The Work a form acts on, as this viewer may see it (`visibleWork`, the rule
 * the load's guard asks). One the viewer may not see is refused as a stale
 * Work, the answer an ended one gets: a form drawn before the Work ended or
 * was hidden keeps its band, and a hidden Work answers as an ended one does.
 */
function idOf(params: { id: string }, cookies: Cookies): number {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0 || !visibleWork(id, isRevealed(cookies)))
		throw new StaleWorkError();
	return id;
}

/**
 * The moment of making the screen read its Work at: every form here
 * posts it as `made`, and every writer refuses a Work under the URL's id made
 * at another moment. `works.id` is reused once the newest Work ends, so a tab
 * left on `/work/1` after its Work ended would otherwise act on the next Work
 * given id 1. A form with no moment (a page from before it was posted, a
 * hand-made post) cannot say which Work it means, so it is refused the same
 * way, by a moment no Work has.
 */
function madeOf(form: FormData): number {
	const made = Number(form.get('made'));
	return Number.isSafeInteger(made) && made > 0 ? made : -1;
}

/**
 * A refusal the screen can say: the Work actions throw, and the band reads the
 * reason. A stale Work also says so as `stale`, the field the GROUP sheet
 * reads, so every path that refuses one answers in the same shape.
 */
function refused(e: unknown) {
	if (e instanceof StaleWorkError)
		return fail(400, { message: e.message.toUpperCase(), stale: true });
	if (e instanceof WorkError) return fail(400, { message: e.message.toUpperCase() });
	throw e;
}

export const actions: Actions = {
	/** ORDER's DONE: the whole list, in the order the rows were dragged into. */
	reorder: async ({ request, params, cookies }) => {
		const form = await request.formData();
		try {
			reorder(
				idOf(params, cookies),
				form.getAll('part').map(Number).filter(Number.isInteger),
				madeOf(form)
			);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/**
	 * SELECT → TAKE OUT. Fewer than two parts left ends the Work, and a screen
	 * that no longer exists cannot show its own band: that case goes back to the
	 * library with the facts UNDO needs (doc/NAVIGATION.md, "Screens that are
	 * gone").
	 */
	takeOut: async ({ request, params, cookies }) => {
		const form = await request.formData();
		const facts = [];
		for (const seriesId of form.getAll('part').map(Number)) {
			try {
				const one = takeOut(idOf(params, cookies), seriesId, madeOf(form));
				facts.push(one);
				if (one.ended) break;
			} catch (e) {
				if (facts.length === 0) return refused(e);
				break;
			}
		}
		const ended = facts.find((f) => f.ended)?.ended ?? null;
		if (ended) {
			const gone = homeBandQuery({
				band: 'ended',
				name: ended.work.name,
				facts: JSON.stringify(facts)
			});
			redirect(303, `/?${gone}`);
		}
		return { out: facts };
	},

	undoTakeOut: async ({ request }) => {
		// Whatever arrives is a claim: a stale page, a hand-made form or a truncated
		// field can send anything, so the facts are read inside a guard and checked
		// field by field before the write. Malformed ones undo nothing, as a band,
		// never a 500.
		const facts = takeOutFactsList(parsePosted((await request.formData()).get('facts')));
		if (!facts) return fail(400, { message: 'NOTHING TO UNDO' });
		// Last first, as one write (`undoTakeOuts`): the second take-out is the
		// one that ended the Work, and it restores every member the ending left
		// behind. A series the library has moved on with since -- added to
		// another Work, say -- refuses the whole UNDO, and the band says why.
		try {
			undoTakeOuts(facts);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/** + ADD A SERIES: a series from the library, or one moving in from another Work. */
	add: async ({ request, params, cookies }) => {
		const form = await request.formData();
		try {
			const facts = addSeries(idOf(params, cookies), Number(form.get('series')), madeOf(form));
			return { added: facts };
		} catch (e) {
			return refused(e);
		}
	},

	undoAdd: async ({ request }) => {
		// As TAKE OUT's UNDO above: a malformed band undoes nothing.
		const facts = workAddFacts(parsePosted((await request.formData()).get('facts')));
		if (!facts) return fail(400, { message: 'NOTHING TO UNDO' });
		try {
			undoAdd(facts);
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	/** UNDO of the edit page's SAVE, for the Work it was made on: its id and its moment. */
	undoEdit: async ({ request, params, cookies }) => {
		let id: number;
		try {
			id = idOf(params, cookies);
		} catch (e) {
			return refused(e);
		}
		const form = await request.formData();
		// A claim, read as a series' is, whose facts these have the shape of.
		const undo = editUndo(parsePosted(form.get('facts')), id);
		if (!undo) return fail(400, { message: m.edit_nothing_to_undo() });
		try {
			const out = undoWorkSave(id, madeOf(form), undo, isRevealed(cookies));
			if (!out) error(404, 'not found');
			return {
				undone: {
					back: out.back,
					not: out.not,
					offered: out.offered,
					already: out.already,
					lost: out.lost,
					facts: { title: out.facts.title, status: '' }
				}
			};
		} catch (e) {
			return refused(e);
		}
	},

	/**
	 * UNGROUP takes every series out and ends the Work, so the screen goes too:
	 * the library shows the band and UNDO restores the same id, name and order.
	 */
	ungroup: async ({ request, params, cookies }) => {
		const form = await request.formData();
		let facts;
		try {
			facts = ungroup(idOf(params, cookies), madeOf(form));
		} catch (e) {
			return refused(e);
		}
		const gone = homeBandQuery({
			band: 'ungrouped',
			name: facts.work.name,
			facts: JSON.stringify(facts)
		});
		redirect(303, `/?${gone}`);
	},

	/**
	 * RATING and FAV are the parts', set together only while they agree
	 * (doc/WORKS.md, "A Work's rating and FAV"). The server's own setters check
	 * the agreement again over every membership, so a partial page cannot write
	 * what it could not see.
	 */
	rate: async ({ request, params, cookies }) => {
		const form = await request.formData();
		const rating = parseRating(form.get('rating'));
		if (rating === undefined) return fail(400, { message: 'RATING MUST BE 0-10' });
		try {
			setWorkRating(idOf(params, cookies), rating, madeOf(form));
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	},

	favourite: async ({ request, params, cookies }) => {
		const form = await request.formData();
		try {
			setWorkFavourite(idOf(params, cookies), form.get('on') === '1', madeOf(form));
		} catch (e) {
			return refused(e);
		}
		return { ok: true };
	}
};
