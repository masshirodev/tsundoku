/**
 * The series screen's PHONE row (TABLET on a tablet), under FILE and built
 * like it: a line saying what is on the phone, a meta line, sometimes a
 * bar, and the cells under it (Keep-on-phone Calls 02 and 03; boards 1A,
 * 1F–1H, 2A, 2F, 3A). Pure, so the words are tested without a screen; the
 * series screen draws it and answers its cells.
 *
 * What a press does is the page's: NEXT 10 and KEEP THE BOOK keep at once,
 * ALL N opens its sheet first, SELECT opens the bar.
 */
import { m } from '$lib/paraglide/messages';
import { num } from '$lib/i18n/format';
import { formatBytes } from '$lib/library/series';
import {
	sizeOf,
	type KeepData,
	type KeepItemState,
	type KeepPlan,
	type KeepSeries,
	type PlanItem
} from '$lib/app/keep';

export type PhoneAct =
	| 'next'
	| 'all'
	| 'select'
	| 'book'
	| 'remove-read'
	| 'remove-all'
	| 'pause'
	| 'resume'
	| 'stop'
	| 'retry';

export type PhoneCell = { act: PhoneAct; label: string; n: string; dim: boolean };

export type PhoneRowModel = {
	label: string;
	text: string;
	meta: string;
	/** 0..1 while the series copies; null otherwise. */
	bar: number | null;
	cells: PhoneCell[];
};

/** NEXT 10's ten, NEXT 2's two for episodes: the items after your place not yet kept or on their way. */
export function nextItems(
	plan: KeepPlan,
	items: Record<string, KeepItemState> | undefined
): PlanItem[] {
	const count = plan.unit === 'episode' ? 2 : 10;
	const start = plan.items.findIndex((i) => !i.read);
	if (start < 0) return [];
	return plan.items
		.slice(start)
		.filter((i) => !items?.[String(i.id)])
		.slice(0, count);
}

const cell = (act: PhoneAct, label: string, n = '', dim = false): PhoneCell => ({
	act,
	label,
	n,
	dim
});

/**
 * The row, or null where there is none: no keeper, a hidden series (it has
 * no PHONE row at all), or nothing the computer could give a plan for.
 */
export function phoneRow(o: {
	plan: KeepPlan | null;
	kept: KeepSeries | undefined;
	tablet: boolean;
	data: KeepData;
	hidden: boolean;
}): PhoneRowModel | null {
	const { plan, kept, tablet } = o;
	if (o.hidden) return null;
	const label = tablet ? m.keep_tablet() : m.keep_phone();
	const nothing = tablet ? m.keep_nothing_tablet() : m.keep_nothing_phone();
	const left = kept ? kept.queued - kept.done : 0;

	// Copying: the series' progress, with PAUSE and STOP AND REMOVE.
	if (kept && left > 0) {
		const size = formatBytes(kept.qBytes);
		const text = size
			? m.keep_copying({
					done: num(kept.done),
					items: num(kept.queued),
					doneSize: formatBytes(kept.qDone) || '0 B',
					size
				})
			: m.keep_copying_bare({ done: num(kept.done), items: num(kept.queued) });
		return {
			label,
			text,
			meta: kept.paused ? m.keep_paused() : '',
			bar: kept.queued > 0 ? kept.done / kept.queued : 0,
			cells: [
				kept.paused ? cell('resume', m.keep_resume()) : cell('pause', m.keep_pause()),
				cell('stop', m.keep_stop())
			]
		};
	}

	// Some didn't copy: TRY AGAIN n beside REMOVE ALL.
	if (kept && kept.failed > 0) {
		return {
			label,
			text: m.keep_failed_row({
				kept: num(kept.kept),
				items: num(kept.kept + kept.failed),
				failed: num(kept.failed)
			}),
			meta: m.keep_tried(),
			bar: null,
			cells: [
				cell('retry', m.keep_try_again(), num(kept.failed)),
				cell('remove-all', m.keep_remove_all(), num(kept.kept), kept.kept === 0)
			]
		};
	}

	// A book, whole: one cell, KEEP THE BOOK, or REMOVE THE BOOK once kept.
	if (plan?.unit === 'book' && plan.items.length === 1) {
		const book = plan.items[0];
		const size = sizeOf([book]);
		if (kept && kept.kept > 0)
			return {
				label,
				text: m.keep_book_kept({ size: formatBytes(kept.bytes) || size }),
				meta: m.keep_book_kept_meta(),
				bar: null,
				cells: [cell('remove-all', m.keep_remove_book())]
			};
		return {
			label,
			text: nothing,
			meta: m.keep_book_meta(),
			bar: null,
			cells: [cell('book', m.keep_the_book(), size)]
		};
	}

	// Kept: the count and the size, REMOVE READ and REMOVE ALL.
	if (kept && kept.kept > 0) {
		const size = formatBytes(kept.bytes);
		return {
			label,
			text: size
				? m.keep_kept_count({ n: num(kept.kept), size })
				: m.keep_kept_count_bare({ n: num(kept.kept) }),
			meta: kept.whole ? m.keep_new_too() : '',
			bar: null,
			cells: [
				cell('remove-read', m.keep_remove_read(), num(kept.read), kept.read === 0),
				cell('remove-all', m.keep_remove_all(), num(kept.kept))
			]
		};
	}

	// Nothing kept: NEXT 10 (2 for episodes), ALL N, SELECT, each with its size.
	if (!plan || !plan.items.length) return null;
	const next = nextItems(plan, kept?.items);
	const episodes = plan.unit === 'episode';
	return {
		label,
		text: nothing,
		meta: episodes
			? o.data === 'all'
				? m.keep_episode_meta_data()
				: m.keep_episode_meta()
			: m.keep_stays(),
		bar: null,
		cells: [
			cell('next', m.keep_next({ n: num(episodes ? 2 : 10) }), sizeOf(next), next.length === 0),
			cell('all', m.keep_all({ n: num(plan.items.length) }), sizeOf(plan.items)),
			cell('select', m.keep_select())
		]
	};
}

/** One entry's ↓ cell and the words its status adds. */
export type KeptMark = { mark: 'kept' | 'pct' | 'wait' | 'fail'; cell: string; words: string };

/** What one entry's ↓ cell and meta say of it, by the item that holds it. */
export function entryKeep(state: KeepItemState | undefined, inBook: boolean): KeptMark | null {
	if (!state) return null;
	switch (state.s) {
		case 'kept':
			if (state.newer !== undefined)
				return {
					mark: 'kept',
					cell: '↓',
					words:
						state.newer >= 0
							? `${m.keep_row_newer()} · ${Math.round(state.newer * 100)}%`
							: m.keep_row_newer()
				};
			return { mark: 'kept', cell: '↓', words: inBook ? m.keep_row_in_book() : m.keep_row_kept() };
		case 'copying': {
			const pct = Math.round((state.p ?? 0) * 100);
			return { mark: 'pct', cell: `${pct}%`, words: m.keep_row_copying() };
		}
		case 'failed':
			return { mark: 'fail', cell: '✕', words: '' };
		case 'paused':
			return { mark: 'wait', cell: '·', words: m.keep_paused() };
		default:
			return { mark: 'wait', cell: '·', words: m.keep_row_waiting() };
	}
}
