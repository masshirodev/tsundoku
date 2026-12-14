import type { Fact, SeriesUndo } from '$lib/library/series-edit';

/**
 * A SAVE's answer on its way to the series screen. SvelteKit gives an action's
 * answer to the action's own page, and the band with its UNDO is drawn on
 * another, so the edit page leaves it here.
 *
 * One at a time, for one series, in this page's memory: the edit page sets it as
 * it leaves, the series screen draws it, and **the series screen clears it**: by
 * its ✕, when another action there is answered, and when that screen is left. A
 * reload has none. A save that left for somewhere else waits for the next time
 * its series is opened; UNDO puts back only what nobody changed since.
 */
export type HeldEdit = {
	series: number;
	changed: Fact[];
	undo: SeriesUndo;
	/** Which covers changed and what each was, by the names the edit page knows them by. */
	covers: { what: string; was: string } | null;
	/** How it reads now and how it did, where another kind changed that. */
	direction: { now: string; was: string } | null;
};

let held = $state.raw<HeldEdit | null>(null);

export const heldEdit = (series: number): HeldEdit | null =>
	held?.series === series ? held : null;
export const holdEdit = (edit: HeldEdit) => void (held = edit);
export function dropHeld(series: number): void {
	if (held?.series === series) held = null;
}

/**
 * A Work's, on its way to the Work screen, apart from a series': their ids are
 * two countings, and a Work's is another Work's once it ends, so it is told by its
 * moment too. `reveal` is whether hidden series showed as it was saved: with them
 * hidden since, its words could name a part that isn't shown, so it is not drawn.
 */
export type HeldWork = Omit<HeldEdit, 'series'> & { work: number; made: number; reveal: boolean };

let heldOf = $state.raw<HeldWork | null>(null);

export const heldWork = (work: number, made: number, reveal: boolean): HeldWork | null =>
	heldOf?.work === work && heldOf.made === made && (reveal || !heldOf.reveal) ? heldOf : null;
export const holdWork = (edit: HeldWork) => void (heldOf = edit);
export function dropWork(work: number): void {
	if (heldOf?.work === work) heldOf = null;
}
