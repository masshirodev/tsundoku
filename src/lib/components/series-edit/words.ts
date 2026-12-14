import { getLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
import { num, upper } from '$lib/i18n/format';
import {
	LIMITS,
	statusCell,
	type Fact,
	type Refusal,
	type SeriesUndo,
	type StatusCell,
	type Told
} from '$lib/library/series-edit';

/** The edit page's words that are worked out (doc/SERIES.md, "The edit page"), and its band's on the series screen. */

const FACT: Record<Fact, () => string> = {
	title: m.edit_fact_title,
	names: m.edit_fact_names,
	description: m.edit_fact_description,
	status: m.edit_fact_status
};
export const factWord = (f: Fact) => FACT[f]();
export const factList = (facts: readonly Fact[], between = ', ') =>
	facts.map(factWord).join(between);

const CELL: Record<StatusCell, () => string> = {
	ongoing: m.edit_ongoing,
	finished: m.edit_finished,
	hiatus: m.edit_hiatus,
	cancelled: m.edit_cancelled
};
export const cellWord = (c: StatusCell) => CELL[c]();
/** A stored status as it is said: its cell, its own word where it is none of the four, or that there is none. */
export function statusWord(status: string): string {
	const cell = statusCell(status);
	return cell ? cellWord(cell) : status.trim() ? upper(status.trim()) : m.edit_no_status();
}

/** "3 DEC" in the device's language. */
export const day = (at: number) =>
	upper(
		new Date(at)
			.toLocaleDateString(getLocale() === 'en' ? 'en-GB' : getLocale(), {
				day: 'numeric',
				month: 'short'
			})
			.replace(/\./g, '')
	);

export function refusalWord(r: Refusal): string {
	if (r.why === 'blank') return m.edit_blank();
	if (r.why === 'cell') return m.edit_status_cell();
	if (r.why === 'many') return m.edit_names_many({ n: num(LIMITS.names) });
	if (r.fact === 'description') return m.edit_description_long({ n: num(LIMITS.description) });
	const n = num(LIMITS.title);
	return r.fact === 'title' ? m.edit_title_long({ n }) : m.edit_name_long({ n });
}

/** What each changed fact was, in the band: a title and a status by name, never a synopsis's own words. */
export function wasWords(undo: SeriesUndo): string {
	const said: Partial<Record<Fact, string>> = {
		title: undo.told.title && upper(undo.told.title.was),
		names: undo.names.edited ? m.edit_was_names() : undefined,
		description:
			undo.told.description &&
			(undo.told.description.was ? m.edit_was_description() : m.edit_was_no_description()),
		status: undo.told.status && statusWord(undo.told.status.was)
	};
	return Object.values(said).filter(Boolean).join(' · ');
}

/** What an UNDO's answer says: what went back, by what it is now, and what someone changed since. */
export function putBackWords(u: {
	back: Fact[];
	not: Fact[];
	offered: Told[];
	already: boolean;
	facts: { title: string; status: string };
}): { title: string; detail?: string } {
	if (u.already) return { title: m.edit_undone_already(), detail: m.edit_undone_detail() };
	const left = u.not.length > 0 ? m.edit_undone_not({ what: factList(u.not) }) : '';
	if (u.back.length === 0)
		return u.offered.length > 0 && !left
			? { title: m.edit_undone({ what: factList(u.offered) }), detail: m.edit_undone_offer() }
			: { title: m.edit_undone_nothing(), detail: left };
	const now: Record<Fact, () => string> = {
		title: () => upper(u.facts.title),
		names: m.edit_was_names,
		description: m.edit_fact_description,
		status: () => statusWord(u.facts.status)
	};
	return {
		title: m.edit_undone({ what: u.back.map((f) => now[f]()).join(', ') }),
		detail: left || m.edit_undone_detail()
	};
}

export const keptFacts = (undo: SeriesUndo) => Object.keys(undo.kept) as Told[];
