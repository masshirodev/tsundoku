import type { Typed } from '$lib/library/series-edit';

/**
 * What is typed and not saved on the edit page, kept beside the page for one
 * case: the series goes (deleted on another device) while the page is open. The
 * next refresh of any screen answers 404 then, and SvelteKit draws the error
 * page in the edit page's place, with the text gone. `edit/+error.svelte` draws
 * it from here.
 *
 * The edit page writes it while there are changes and clears it when there are
 * none and when the page is left. A hidden series' is never drawn with reveal
 * off, which is also how its page comes to answer 404.
 */
export type Draft = {
	series: number;
	hidden: boolean;
	typed: Pick<Typed, 'title' | 'names' | 'description'>;
};

let draft: Draft | null = null;

export const keepDraft = (d: Draft | null) => void (draft = d);
export const draftOf = (series: number, reveal: boolean): Draft | null =>
	draft && draft.series === series && (reveal || !draft.hidden) ? draft : null;
