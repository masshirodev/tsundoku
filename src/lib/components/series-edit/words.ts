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

import { coverFrom, isChosen, type CoverChoice } from '$lib/library/cover-pick';
import type { Automatic } from '$lib/library/cover-menu';

import { kindLabel } from '$lib/library/labels';
import { kindFacts, type Kind, type Medium } from '$lib/library/kinds';
import type { Direction } from '$lib/library/series';
import type { HeldEdit } from './held.svelte';
import type { EditView } from '../../../routes/series/[id]/edit/view.server';

/** The edit page's words that are worked out (doc/SERIES.md, "The edit page"), and its band's on the series screen. */

const FACT: Record<Fact, () => string> = {
	title: m.edit_fact_title,
	names: m.edit_fact_names,
	cover: m.edit_fact_cover,
	kind: m.edit_fact_kind,
	description: m.edit_fact_description,
	status: m.edit_fact_status
};
/** A Work's title is its name; the rest are called as a series' are. */
export const factWord = (f: Fact, work = false) =>
	work && f === 'title' ? m.work_fact_name() : FACT[f]();
export const factList = (facts: readonly Fact[], between = ', ', work = false) =>
	facts.map((f) => factWord(f, work)).join(between);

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

export function refusalWord(r: Refusal, work = false): string {
	if (r.why === 'blank') return work ? m.work_blank() : m.edit_blank();
	if (r.why === 'cell') return m.edit_status_cell();
	if (r.why === 'picture') return m.cover_refused();
	if (r.why === 'kind') return m.edit_kind_refused();
	if (r.why === 'many') return m.edit_names_many({ n: num(LIMITS.names) });
	if (r.fact === 'description') return m.edit_description_long({ n: num(LIMITS.description) });
	const n = num(LIMITS.title);
	return r.fact === 'title' ? m.edit_title_long({ n }) : m.edit_name_long({ n });
}

/**
 * What each changed fact was, in the band: a title and a status by name, never a
 * synopsis's own words. `covers` says the covers, where whoever asks knows their names.
 */
export function wasWords(undo: SeriesUndo, covers?: string): string {
	const said: Partial<Record<Fact, string>> = {
		title: undo.told.title && upper(undo.told.title.was),
		names: undo.names.edited ? m.edit_was_names() : undefined,
		cover: undo.cover?.length
			? (covers ?? undo.cover.map((c) => coverWords(c.was)).join(' · '))
			: undefined,
		description:
			undo.told.description &&
			(undo.told.description.was ? m.edit_was_description() : m.edit_was_no_description()),
		status: undo.told.status && statusWord(undo.told.status.was)
	};
	return Object.values(said).filter(Boolean).join(' · ');
}

/** What an UNDO's answer says: what went back, by what it is now, and what someone changed since. */
export function putBackWords(
	u: {
		back: Fact[];
		not: Fact[];
		offered: Told[];
		already: boolean;
		/** A cover stayed, since the picture it had is gone. */
		lost?: boolean;
		facts: { title: string; status: string; kind?: Kind };
	},
	work = false
): { title: string; detail?: string } {
	if (u.already) return { title: m.edit_undone_already(), detail: m.edit_undone_detail() };
	const left = [
		u.not.length > 0 && m.edit_undone_not({ what: factList(u.not, ', ', work) }),
		u.lost && m.cover_lost()
	]
		.filter(Boolean)
		.join(' · ');
	if (u.back.length === 0)
		return u.offered.length > 0 && !left
			? { title: m.edit_undone({ what: factList(u.offered) }), detail: m.edit_undone_offer() }
			: { title: m.edit_undone_nothing(), detail: left };
	const now: Record<Fact, () => string> = {
		title: () => upper(u.facts.title),
		names: m.edit_was_names,
		cover: m.cover_put_back,
		description: m.edit_fact_description,
		kind: () => (u.facts.kind ? kindLabel(u.facts.kind) : m.edit_fact_kind()),
		status: () => statusWord(u.facts.status)
	};
	return {
		title: m.edit_undone({ what: u.back.map((f) => now[f]()).join(', ') }),
		detail: left || m.edit_undone_detail()
	};
}

// ---- the kind ---------------------------------------------------------------------------

/** "MANGA → MANHWA": a kind saved, in the band. */
export const kindChanged = (undo: SeriesUndo): string =>
	undo.kind ? `${kindLabel(undo.kind.was.is)} → ${kindLabel(undo.kind.now.is)}` : '';

/** What each fact was, with how the series reads now where its kind changed that: the band names both kinds already. */
export function editedDetail(edit: HeldEdit): string {
	const { kind, ...rest } = edit.undo;
	const was = wasWords(rest, edit.covers?.was);
	return (
		[
			was && m.edit_done_was({ what: was }),
			edit.direction
				? m.edit_kind_done_direction(edit.direction)
				: kind && !was && m.edit_kind_done()
		]
			.filter(Boolean)
			.join(' · ') || ''
	);
}

const READS: Partial<Record<Direction, () => string>> = {
	vertical: m.edit_kind_vertical,
	rtl: m.edit_kind_rtl,
	ltr: m.edit_kind_ltr
};
/** A direction in words. A novel's layout has none here: no kind is read both ways. */
export const directionWord = (d: Direction) => READS[d]?.() ?? '';

const FILES: Record<Medium, () => string> = {
	text: m.edit_kind_files_text,
	pages: m.edit_kind_files_pages,
	video: m.edit_kind_files_video
};
/** What a kind's files are, as the reason another medium's kind can't be. */
export const filesWord = (k: Kind) => FILES[kindFacts(k).medium]();

const A: Record<Kind, () => string> = {
	manga: m.edit_kind_a_manga,
	manhwa: m.edit_kind_a_manhwa,
	doujin: m.edit_kind_a_doujin,
	novel: m.edit_kind_a_novel,
	anime: m.edit_kind_a_anime,
	movie: m.edit_kind_a_movie,
	show: m.edit_kind_a_show
};
const MEDIUM: Record<Medium, () => string> = {
	text: m.edit_kind_text,
	pages: m.edit_kind_pages,
	video: m.edit_kind_video
};

/** Why a series that is `now` can't be this kind: what it can't be made of, and what to do instead. */
export function kindWhy(
	now: Kind,
	o: Pick<EditView['kind']['offers'][number], 'kind' | 'refused'>
): { head: string; detail: string } {
	const to = kindLabel(o.kind);
	const n = num(o.refused?.n ?? 0);
	if (o.refused)
		return {
			chapters: () => ({
				head: m.edit_kind_not_chapters({ to, n }),
				detail: m.edit_kind_chapters_why()
			}),
			books: () => ({ head: m.edit_kind_not_books({ to, n }), detail: m.edit_kind_books_why() }),
			followed: () => ({
				head: m.edit_kind_not_followed({ to }),
				detail: m.edit_kind_followed_why()
			}),
			none: () => ({ head: m.edit_kind_not_yet({ to }), detail: m.edit_kind_none_why() }),
			grouped: () => ({
				head: m.edit_kind_not_grouped({ to, n }),
				detail: m.edit_kind_grouped_why()
			}),
			folders: () => ({ head: m.edit_kind_not_folders({ to }), detail: m.edit_kind_folders_why() }),
			episodes: () => ({
				head: m.edit_kind_not_episodes({ to, n }),
				detail: m.edit_kind_episodes_why()
			})
		}[o.refused.why]();
	const from = A[now]();
	return {
		head: m.edit_kind_not_from({ to, from: upper(from) }),
		detail: m.edit_kind_medium_why({
			From: from[0].toUpperCase() + from.slice(1),
			fromMedium: MEDIUM[kindFacts(now).medium](),
			to: A[o.kind](),
			toMedium: MEDIUM[kindFacts(o.kind).medium]()
		})
	};
}

// ---- the cover ---------------------------------------------------------------------------

/** What is chosen, in a few words: `label` is a page's entry's. A choice of none is AUTOMATIC COVER. */
export function coverWords(c: CoverChoice, label = ''): string {
	if (!isChosen(c)) return m.cover_w_auto();
	if (c.picture === '') {
		const page = num(c.page! + 1);
		return label ? m.cover_w_page({ entry: upper(label), page }) : `P. ${page}`;
	}
	const f = coverFrom(c.from);
	const name = f ? upper(f.name) : '';
	if (f?.what === 'mine') return m.cover_w_mine();
	if (f?.what === 'web') return m.cover_w_web({ host: name });
	if (f?.what === 'source') return name ? m.cover_w_of({ name }) : m.cover_w_source();
	if (f?.what === 'link' || f?.what === 'part') return m.cover_w_of({ name });
	if (f?.what === 'files') return name ? m.cover_w_of({ name }) : m.cover_w_files();
	if (f?.what === 'epub') return name ? m.cover_w_epub({ name }) : m.cover_w_epub_only();
	if (f?.what === 'first') return name ? m.cover_w_page({ entry: name, page: '1' }) : 'P. 1';
	if (f?.what === 'frame') return m.cover_w_frame({ entry: name });
	return m.cover_w_picture();
}

/** What automatic gives: `name` is its source's, its link's service's, or its first entry's. */
export function automaticWords(a: { is: Automatic | 'epub' | 'part'; name: string }): string {
	const name = upper(a.name);
	if (a.is === 'url') return name ? m.cover_w_of({ name }) : m.cover_w_source();
	if (a.is === 'link' || a.is === 'book' || a.is === 'part') return m.cover_w_of({ name });
	if (a.is === 'epub') return name ? m.cover_w_epub({ name }) : m.cover_w_epub_only();
	if (a.is === 'file') return m.cover_w_files();
	if (a.is === 'page') return name ? m.cover_w_page({ entry: name, page: '1' }) : 'P. 1';
	return m.cover_w_none();
}

/** A book or a volume by its number, as the series screen heads it. */
export const partWord = (volumes: boolean, n: number) => `${volumes ? 'VOL.' : 'BOOK'} ${n}`;

export const keptFacts = (undo: SeriesUndo) => Object.keys(undo.kept) as Told[];
