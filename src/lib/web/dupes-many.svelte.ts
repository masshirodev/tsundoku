import { SvelteMap } from 'svelte/reactivity';
import { resolve } from '$app/paths';
import type { ManyRow } from '$lib/library/dupes-many';

/**
 * What the reader chose in the duplicates list, by row (doc/DUPLICATE-BOOKS.md,
 * "Many at once"). Kept here and not in the screen, so COMPARE and the one-pair
 * review can be opened and left with every choice still made; nothing of it is
 * sent before SETTLE. Written only by a press, so never on the server, whose
 * modules every request shares.
 */
export type Choice = {
	/** Ticked, or left out; undefined is untouched, which only a known row starts ticked from. */
	ticked?: boolean;
	/** The copy that stays, against the pick. */
	stay?: number;
	/** Which matched page is looked at. */
	look?: number;
};

export const choices = new SvelteMap<string, Choice>();

/** The row COMPARE was opened from: the list comes back to it. */
export const back = $state<{ row: string | null; part: 'same' | 'unknown' | null }>({
	row: null,
	part: null
});

export function choose(row: string, with_: Choice): void {
	choices.set(row, { ...choices.get(row), ...with_ });
}

/** The copy that stays: the reader's, while the row still has it, or the pick. */
export function stayOf(row: ManyRow): number | null {
	const own = choices.get(row.id)?.stay;
	return own !== undefined && row.copies.some((c) => c.entryId === own) ? own : row.stay;
}

/**
 * Whether SETTLE takes the row. One whose copies all say the same language comes
 * ticked; one with a language not known, or no winner, only by the reader.
 */
export const isTicked = (row: ManyRow): boolean =>
	stayOf(row) !== null && (choices.get(row.id)?.ticked ?? (row.known && row.stay !== null));

/** Left out by the reader, rather than not looked at yet. */
export const isLeftOut = (row: ManyRow): boolean => choices.get(row.id)?.ticked === false;

/** POST to the review's API; null for no answer. */
export async function postDupes<T>(body: object, keepalive = false): Promise<T | null> {
	const r = await answerOf(body, keepalive);
	return r?.ok ? ((await r.json().catch(() => null)) as T | null) : null;
}

/**
 * The list's UNDO: `{ undone }`, or `{ why }` when it was refused (a 409, in
 * the server's own words: decided again since, and nothing changed), or null
 * for no answer. `postDupes` reads every refusal as no answer.
 */
export async function undoDupes(
	body: object
): Promise<{ undone: boolean } | { why: string } | null> {
	const r = await answerOf(body, false);
	if (r?.status === 409) {
		const why = ((await r.json().catch(() => ({}))) as { message?: string }).message;
		return why ? { why } : null;
	}
	return r?.ok ? ((await r.json().catch(() => null)) as { undone: boolean } | null) : null;
}

async function answerOf(body: object, keepalive: boolean): Promise<Response | null> {
	try {
		return await fetch(resolve('/api/dupes'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
			keepalive
		});
	} catch {
		return null;
	}
}
