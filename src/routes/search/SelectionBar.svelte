<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { filesOf, noAnswer, notDone } from '$lib/web/words';
	import { deserialize, enhance } from '$app/forms';
	import { kindFacts } from '$lib/library/kinds';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import BulkBar from '$lib/components/chrome/BulkBar.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import Switch from '$lib/components/controls/Switch.svelte';
	import { deleteWithLine, keptAcrossLine } from '$lib/library/highlights';
	import { langCode } from '$lib/library/editions';
	import { groupAnswers, isSeasonSet } from '$lib/library/books';
	import { allHiddenAmong } from '$lib/library/works';
	import {
		fetchWithin,
		LIBRARY_READ_WAIT_MS,
		pickedInOrder,
		titlesLine,
		workOf,
		type Picked
	} from '$lib/library/selection';
	import type { Kind, RefreshBatch, Shelf } from '$lib/library/types';
	import { num, upper } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import GroupSheet from '../GroupSheet.svelte';
	import HideSheet from '../HideSheet.svelte';
	import ShelfPicker from '../ShelfPicker.svelte';
	import { navigating, page } from '$app/state';
	import { forget } from '$lib/cache/sweep';
	import {
		formSaves,
		lostWords,
		partsKnown,
		saveKeys,
		saves,
		selectionFacts,
		stillShown,
		type DrawnCard,
		type SaveItem
	} from '$lib/saves.svelte';

	/**
	 * The selection's bulk bar and the sheets its cells open: the one bar
	 * the library and `/search` both draw, so the search has no copy of it. Every
	 * form posts the library's action by its absolute path (`/?/bulk`), since a
	 * relative `?/bulk` on `/search` would post to `/search`'s own actions, which
	 * have none of these. What the answer means differs: the library reads its
	 * `form`, and SvelteKit does not apply an answer to a page it does not belong
	 * to, so `/search` passes `onanswer`/`bulkAnswer` and reads `result.data`
	 * itself (doc/LIBRARY.md, "SELECT across the search").
	 */
	type BookOption = { id: number; title: string; books: number };
	type WorkOption = {
		id: number;
		name: string;
		series: number;
		createdAt: number;
		visibility: 'hidden' | 'visible' | 'mixed';
	};

	let {
		selecting,
		selected,
		facts,
		workFeet = {},
		known = [],
		existing,
		existingVolumes,
		existingWorks,
		shelves,
		hiddenOf,
		fill,
		foldMessage = '',
		batch = null,
		bulkAnswer,
		ondismissBatch,
		ongrouped,
		ongroupstale,
		ondeletefailed,
		onhide,
		onhideanswer,
		ondeleted
	}: {
		selecting: boolean;
		selected: ReadonlySet<number>;
		facts: ReadonlyMap<number, Picked>;
		/** The page's own word on a selected series' Work, fresher than what was noted. */
		workFeet?: Readonly<Record<string, { id: number; name: string } | undefined>>;
		/**
		 * The cards the page draws (the library's tiles, `/search`'s hits): a
		 * HIDE ALL that waits takes off every part of each Work it knows, as
		 * SeriesSheet's HIDE does. `workFeet` is the first page's alone.
		 */
		known?: readonly DrawnCard[];
		existing: BookOption[];
		existingVolumes: BookOption[];
		existingWorks: WorkOption[];
		shelves: Shelf[];
		hiddenOf: (id: number) => boolean | undefined;
		/** What SELECT ALL took unseen, filled in before a sheet reads the selection. */
		fill: () => Promise<void>;
		/** A refusal, drawn over the bar it came from. */
		foldMessage?: string;
		batch?: RefreshBatch | null;
		bulkAnswer: SubmitFunction;
		ondismissBatch: () => void;
		/** GROUP into a Work is done, with its answer (`{ made }` or `{ addedWork }`). */
		ongrouped: (answer?: Record<string, unknown>) => void;
		/** GROUP's sheet refused and closed; `/search` draws why and reads its lists again. */
		ongroupstale?: (message: string) => void;
		/**
		 * A DELETE that came back without a success, for a page that keeps its
		 * own refusal over the bar (`/search`'s `barRefused`, which lasts until
		 * the selection or the query changes, the next bulk action, or the end
		 * of SELECT). Without it the bar says so itself, until the selection
		 * moves or the next DELETE.
		 */
		ondeletefailed?: (message: string) => void;
		onhide: () => void | Promise<void>;
		/** The answer of HIDE's own sheet, for a page SvelteKit does not apply it to. */
		onhideanswer?: (data: Record<string, unknown>) => void;
		ondeleted: () => void | Promise<void>;
	} = $props();

	type GroupRow = {
		seriesId: number;
		title: string;
		hue: number;
		addedAt: number;
		cover: number | null;
		kind: Kind;
		entryCount: number;
		meta: string;
		readCount?: number;
		show?: import('$lib/library/selection').ShowFacts | null;
		/** Already a merged show: withdraws ONE SHOW as well. */
		merged: boolean;
		inWork: string | null;
		/** ONE SHOW's own checks: a mixed hidden set, or two Works, withdraws it. */
		hidden: boolean;
		work: number | string | null;
	};
	const groupRows = $derived(
		pickedInOrder(selected, facts).map((p): GroupRow => ({
			seriesId: p.id,
			title: p.title,
			hue: p.hue,
			addedAt: p.addedAt,
			cover: p.cover,
			kind: p.kind,
			entryCount: p.entryCount,
			meta: p.meta,
			readCount: p.readCount,
			show: p.show,
			merged: p.merged === true,
			inWork: p.inWork,
			hidden: p.hidden,
			work: p.work?.id ?? p.inWork
		}))
	);
	const answers = $derived.by(() => {
		const items = groupRows.map((r) => ({
			kind: r.kind,
			entryCount: r.entryCount,
			hidden: r.hidden,
			work: r.work
		}));
		const base = groupAnswers(items);
		// ONE SHOW is the default for a selection of a show's seasons,
		// and only such a selection offers it. One already a merged show is
		// refused by MERGE (`mergeSeasons`), so it is not offered either.
		const merged = groupRows.some((r) => r.merged);
		return isSeasonSet(items) && !merged ? (['show', ...base] as typeof base) : base;
	});
	/** The noun the sheet's title reads: the first answer the selection allows. */
	const noun = $derived(
		answers[0] === 'show' ? 'SEASONS' : answers[0] === 'volumes' ? 'VOLUMES' : 'BOOKS'
	);
	/**
	 * The selected series in no Work: HIDE ALL (`?/hideAll`, `setHiddenWhole`)
	 * hides them as well as the Works, so its sheet says so.
	 */
	const selectedAlone = $derived([...selected].filter((id) => !workOf(id, workFeet, facts)).length);
	/** The Works the selection touches: HIDE asks when there is one (W4). */
	const selectedWorks = $derived([
		...new Set(
			[...selected]
				.map((id) => workOf(id, workFeet, facts)?.id)
				.filter((id): id is number => typeof id === 'number')
		)
	]);
	/**
	 * FOLD AS LANGUAGES (doc/EDITIONS.md): two or three single books, each in
	 * a language of its own, none folded already, and each with nothing beside
	 * it (`alone`: `?/fold` refuses the rest, and an action that can only
	 * be refused is not offered). Their codes, or null.
	 */
	const foldCodes = $derived.by(() => {
		if (selected.size < 2 || selected.size > 3) return null;
		const picked = pickedInOrder(selected, facts);
		if (picked.length !== selected.size) return null;
		if (
			picked.some(
				(s) =>
					kindFacts(s.kind).grouping !== 'books' ||
					s.entryCount !== 1 ||
					!s.alone ||
					!s.language ||
					s.languages
			)
		)
			return null;
		const langs = picked.map((s) => s.language!);
		return new Set(langs).size === langs.length ? langs.map(langCode) : null;
	});
	/** Every series selected is hidden, and the page can see at least one. */
	const allHidden = $derived(
		allHiddenAmong(selected, (id) => hiddenOf(id) ?? facts.get(id)?.hidden)
	);

	let pickerOpen = $state(false);
	let grouping = $state(false);
	let hiding = $state(false);
	let deleting = $state(false);
	let deleteBusy = $state(false);
	/** DELETE came back without a success: said over the bar, until the selection moves. */
	let deleteFailed = $state(false);
	/**
	 * A cell that would not act on a selection it could not read whole (a
	 * plain HIDE or UNHIDE), or a press nobody answered that could not wait:
	 * why, said over the bar, until the selection moves or the next press
	 * goes out.
	 */
	let notRead = $state('');
	$effect(() => {
		void [...selected];
		deleteFailed = false;
		notRead = '';
	});
	let formEl = $state<HTMLFormElement | null>(null);
	/** What the selection holds, read as DELETE opens. */
	let held = $state.raw({ n: 0, series: 0 });
	/** DELETE THEM TOO: off every time the sheet opens, never carried over. */
	let deleteHeldToo = $state(false);
	/** The one Work HIDE's sheet names, when the selection touches one. */
	const hidingWork = $derived(
		selectedWorks.length === 1 ? existingWorks.find((w) => w.id === selectedWorks[0]) : undefined
	);
	/** DELETE's question, the sheet's name and its title alike. */
	const deleteTitle = $derived(
		m.library_delete_title({ count: selected.size, n: num(selected.size) })
	);
	/** The first few titles, so the question names what it's about. */
	const deletingTitles = $derived(titlesLine(selected, facts));
	/** The last tap still waiting on the reads: only it opens its sheet. */
	let lastTap = 0;
	/** ✕, SHOW or a bulk action's success: a tap still waiting on the reads no longer counts. */
	export function dropTaps(): void {
		lastTap++;
	}
	/**
	 * Open a bulk action's sheet once the selection is whole. A tap made while
	 * the reads are out is dropped by ✕, or by a later tap, which is the one
	 * the user meant.
	 */
	async function openWhenFilled(open: () => void): Promise<void> {
		const tap = ++lastTap;
		await fill();
		// Nothing left to act on (every row unticked, or named missing): no
		// GROUP of none, no DELETE 0 SERIES?.
		if (tap === lastTap && selected.size > 0) open();
	}

	/**
	 * How long a plain cell (FAV, REFRESH, a plain HIDE or UNHIDE) waits for
	 * SELECT ALL's reads before it gives up waiting. The reads themselves may
	 * never answer (a hung by-id POST), and a press held for good is a silent
	 * stall, so past this FAV and REFRESH act on what is selected by then,
	 * and a plain HIDE or UNHIDE refuses rather than act on series it knows
	 * nothing about. The id GET it waits on is allowed the library read's
	 * 30 s (`+page.svelte`'s `PAGE_WAIT_MS`), and it was already out at the
	 * press, so a wait as long as that bound outlasts it: a FAV or REFRESH
	 * never posts only the loaded pages while the GET is still on its way. A
	 * shorter wait did, unsaid, for a GET that took 15 to 30 s.
	 */
	const PLAIN_WAIT_MS = LIBRARY_READ_WAIT_MS;
	/** Whether `fill()` settled within PLAIN_WAIT_MS. */
	async function filledInTime(): Promise<boolean> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), PLAIN_WAIT_MS);
		});
		try {
			return await Promise.race([fill().then(() => true as const), late]);
		} finally {
			clearTimeout(timer);
		}
	}
	/** How many selected series the page still knows nothing about. */
	const unread = () => selected.size - pickedInOrder(selected, facts).length;
	/**
	 * The plain submits wait for SELECT ALL's reads, as GROUP, HIDE's sheet and
	 * DELETE do (`openWhenFilled`, `askDelete`). Pressed while the id GET is
	 * out, the form's ids are only the loaded pages; pressed while the by-id
	 * POST is out, a Work wholly past those pages has no facts yet, so HIDE is
	 * drawn as the plain cell and `?/bulk` would hide that Work whole without
	 * asking (W4). So: wait for `fill()`, bounded; drop the press if ✕ or a
	 * later tap came first (`dropTaps`) or nothing is left; take the ids from
	 * the selection as it is now, not as the hidden inputs were at the press;
	 * and decide HIDE and UNHIDE again, with the facts that landed: a Work
	 * among them opens HIDE's sheet, or makes UNHIDE the Work's (`?/showAll`),
	 * exactly as the cell drawn now would. Then the page's own answer handling
	 * (`bulkAnswer`) is unchanged. `?/fold` needs no wait: its cell is drawn
	 * only when every selected series' facts are known (`foldCodes`).
	 */
	const waitThenSubmit: SubmitFunction = async (input) => {
		const { submitter, cancel, formData } = input;
		const doing =
			submitter instanceof HTMLButtonElement && submitter.name === 'do' ? submitter.value : '';
		const plainHide = doing === 'hide';
		const plainUnhide = doing === 'unhide';
		const tap = ++lastTap;
		// Taken at the tap: the screen a late answer may still act on.
		const shown = stillShown(navigating);
		const inTime = await filledInTime();
		if (tap !== lastTap || selected.size === 0) {
			cancel();
			return;
		}
		if (plainHide || plainUnhide) {
			const n = unread();
			if (!inTime || n > 0) {
				// Not a guess at what the unread series are: a Work among them
				// would be hidden or shown whole without the question.
				notRead = [
					plainHide ? m.library_bar_not_hidden() : m.library_bar_not_shown(),
					n > 0 ? m.library_bar_unread({ count: n, n: num(n) }) : m.library_bar_still_reading(),
					m.save_try_again()
				].join(' · ');
				cancel();
				return;
			}
			if (selectedWorks.length > 0) {
				cancel();
				if (plainHide) {
					hiding = true;
					return;
				}
				// UNHIDE that touches a Work is the Work's cell: post that one.
				await tick();
				const showAll = formEl?.querySelector<HTMLButtonElement>('button[formaction="/?/showAll"]');
				if (showAll && formEl) formEl.requestSubmit(showAll);
				// Read whole, the selection is no longer all hidden: the cell is
				// HIDE now, and an UNHIDE of part of it is not what was pressed.
				else
					notRead = [
						m.library_bar_not_shown(),
						m.library_bar_not_every_hidden(),
						m.save_try_again()
					].join(' · ');
				return;
			}
		}
		// The press's series, taken once: the selection stays live while the
		// POST is out, and a late answer acts on these, never on what is
		// selected by then.
		const ids = [...selected];
		formData.delete('id');
		for (const id of ids) formData.append('id', String(id));
		// This press is the newer word: a line an earlier one left (NOT SHOWN,
		// NOT SAVED) is drawn before the host's refusal, and would hide it.
		notRead = '';
		const waits = bulkWaits(submitter, doing, ids, input.controller);
		// UNHIDE never waits (doc/OFFLINE.md, "What never waits"), the Work's
		// `?/showAll` included: the same cell to the user (`endsSelect`).
		const unhide = plainUnhide || new URLSearchParams(input.action.search).has('/showAll');
		const answer = await bulkAnswer(input);
		if (!waits && !unhide) return answer;
		return async (opts) => {
			if (waits && (await waits(opts.result)) === 'queued') {
				if (doing === 'hide') await hidWaiting(ids);
				return;
			}
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (waits && !shown()) return;
			// Nobody answered, and it did not wait: either host's answer would
			// `update`, and SvelteKit puts its error page up for an error. Said
			// over the bar instead, which stays, with SELECT on.
			if (opts.result.type === 'error' && opts.result.status === undefined) {
				notRead = waits
					? lostWords()
					: [m.library_bar_not_shown(), noAnswer(editionHere()), m.save_try_again()].join(' · ');
				return;
			}
			return answer ? answer(opts) : opts.update();
		};
	};

	/**
	 * RATE, FAV and the plain HIDE over the selection (`?/bulk`), on the
	 * self-hosted app with nobody answering, wait on the device as one item per
	 * series (doc/OFFLINE.md, "Saves on it"), each the tile's own one-series
	 * request: `/?/rate`, `/?/favourite` (`on: 1`; the bar's FAV only sets it)
	 * and `/?/hide`, which call the same setters `?/bulk` does, so the split
	 * ends where the press ends (`tests/saves-bulk-db.spec.ts`). The tile's
	 * actions, not `/?/bulk`, because every reader of a waiting value reads the
	 * tile's fields: `favShown` reads `on`, `ratingShown` reads `rating`. The
	 * press still posts once, as it always did; all wait or none
	 * (`formSaves`). UNHIDE, REFRESH, FOLD and `?/showAll` never wait.
	 */
	function bulkWaits(
		submitter: HTMLElement | null,
		doing: string,
		ids: number[],
		controller: AbortController
	): ((result: Parameters<ReturnType<typeof formSaves>>[0]) => Promise<unknown>) | null {
		const rating =
			submitter instanceof HTMLButtonElement && submitter.name === 'rating'
				? submitter.value
				: null;
		const one = (key: (id: number) => string, url: string, f: (id: number) => object) =>
			ids.map((id): SaveItem => ({
				key: key(id),
				url,
				fields: { id: String(id), ...f(id) } as Record<string, string>,
				facts: waitFacts(id)
			}));
		const items =
			rating !== null
				? one(saveKeys.rating, '/?/rate', () => ({ rating }))
				: doing === 'fav'
					? one(saveKeys.fav, '/?/favourite', () => ({ on: '1' }))
					: doing === 'hide'
						? one(saveKeys.hide, '/?/hide', () => ({ on: '1' }))
						: null;
		if (!items) return null;
		const settle = formSaves(
			items.map((i) => i.key),
			controller
		);
		return (result) => settle(result, items);
	}
	/**
	 * GROUP opens only on the whole selection: its rows are taken once, on
	 * open, from the facts, and its success ends SELECT, so a series still
	 * unread (the by-id read failed, and `UnseenFacts` asks again at the next
	 * fill) would be counted by the bar and left off the sheet, then dropped
	 * without a word. So it refuses and says why; the next GROUP reads again,
	 * and opens whole once that read lands.
	 */
	function openGroup(): void {
		const n = unread();
		if (n > 0) {
			notRead = [
				m.library_bar_group_needs(),
				m.library_bar_group_unread({ count: n, n: num(n) }),
				m.save_try_again()
			].join(' · ');
			return;
		}
		notRead = '';
		grouping = true;
	}
	/** How long DELETE waits for that read before it asks without the row. */
	const HELD_READ_MS = 3000;
	/**
	 * How many highlights `ids` hold. A read that fails answers none, and so
	 * does one that outlasts HELD_READ_MS (a hung read must not hold the sheet
	 * shut): the sheet then says nothing about them and offers no switch, and
	 * the delete keeps them, which is what it does by default.
	 */
	async function readHeld(ids: number[]): Promise<{ n: number; series: number }> {
		const body = new FormData();
		for (const id of ids) body.append('id', String(id));
		try {
			// `fetchWithin`, not `AbortSignal.timeout`: old TV WebViews lack it.
			const answer = deserialize(
				await fetchWithin(
					'/?/held',
					{ method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } },
					HELD_READ_MS,
					(res) => res.text()
				)
			);
			if (answer.type === 'success' && answer.data) {
				const { n, series } = answer.data as { n: number; series: number };
				return { n, series };
			}
		} catch {
			// Falls through: the workstation did not answer.
		}
		return { n: 0, series: 0 };
	}
	const sameMembers = (ids: number[], set: ReadonlySet<number>) =>
		ids.length === set.size && ids.every((id) => set.has(id));
	/**
	 * DELETE: fill in what SELECT ALL never drew, read the highlights, then ask.
	 * In that order so the sheet opens whole, with no row arriving under the
	 * finger on its way to the action. A selection that moved during the read
	 * is read again, or the row would name other series' highlights.
	 */
	async function askDelete(): Promise<void> {
		const tap = ++lastTap;
		deleteFailed = false;
		await fill();
		let asked: number[];
		let answer: { n: number; series: number };
		do {
			if (tap !== lastTap) return;
			asked = [...selected];
			answer = await readHeld(asked);
		} while (tap === lastTap && !sameMembers(asked, selected));
		if (tap !== lastTap || selected.size === 0) return;
		held = answer;
		deleteHeldToo = false;
		deleting = true;
	}

	/** How many failed titles the band names; the count is always the whole truth. */
	const FAILED_SHOWN = 3;
	const batchTitle = $derived(
		!batch
			? ''
			: batch.asked === 0
				? m.library_refresh_nothing()
				: m.library_refresh_asked({ n: num(batch.asked), found: num(batch.found) })
	);
	const batchDetail = $derived.by(() => {
		if (!batch) return '';
		const parts: string[] = [];
		if (batch.failed.length > 0) {
			const named = batch.failed.slice(0, FAILED_SHOWN).map(upper);
			if (batch.failed.length > named.length) named.push('…');
			parts.push(
				m.library_refresh_failed({
					count: batch.failed.length,
					n: num(batch.failed.length),
					titles: named.join(', ')
				})
			);
		} else if (batch.asked > 0) parts.push(m.library_refresh_all_answered());
		if (batch.skipped > 0)
			parts.push(
				batch.asked === 0
					? m.library_refresh_skipped_all({ count: batch.skipped, n: num(batch.skipped) })
					: m.library_refresh_skipped({ count: batch.skipped, n: num(batch.skipped) })
			);
		if (batch.remaining.length > 0)
			parts.push(
				m.library_refresh_not_asked({
					count: batch.remaining.length,
					n: num(batch.remaining.length)
				})
			);
		return parts.join(' · ');
	});

	/**
	 * Who may leave a save waiting on this device, per selected series
	 * (`selectionFacts`): the page's hidden-ness, else SELECT ALL's read (as
	 * `allHidden` reads it), else taken as hidden.
	 */
	const waitFacts = (id: number) => selectionFacts(hiddenOf(id), facts.get(id)?.hidden, page.data);

	/**
	 * HIDE ALL or TAKE OUT got no answer and waits on the device
	 * (doc/OFFLINE.md, "Saves on it"): the device takes the selection off at
	 * once, as an answered HIDE does, and the page draws it no more
	 * (`notHiding`). The screen is not read again: with nobody answering, that
	 * read would put the error page up. SELECT stays on, holding the series it
	 * no longer draws, until it is ended. [ids]: the series the device lets
	 * go of, taken in the submit function: the answer can come ANSWER_MS
	 * after the press, with the selection (and the page's cards) changed since.
	 * `saves.unname` takes the same list as `forget`, as SeriesSheet's does.
	 */
	const hidWaiting = async (ids: number[]) => {
		await forget({ series: ids, entries: [] });
		saves.unname(ids);
		hiding = false;
	};

	/**
	 * What a HIDE ALL over [ids] takes off the device: `/?/hideAll` hides
	 * every part of each Work it touches whole, so the parts the page knows of
	 * go with the pressed ones (`partsKnown`), and not only at the sweep after
	 * the send. Read at the press, from the cards drawn then.
	 */
	const wholeOf = (ids: number[]) => [...new Set(ids.flatMap((id) => partsKnown(known, id)))];

	/** After a HIDE's answer: the screen takes the re-read and ends SELECT. */
	const whenHid = async () => {
		hiding = false;
		await onhide();
	};
</script>

{#if selecting}
	<form method="POST" action="/?/bulk" use:enhance={waitThenSubmit} bind:this={formEl}>
		{#each [...selected] as id (id)}<input type="hidden" name="id" value={id} />{/each}
		{#if foldMessage || deleteFailed || notRead}
			<div class="fold-refused" role="status">
				{deleteFailed ? notDone(editionHere(), 'delete') : notRead ? notRead : foldMessage}
			</div>
		{/if}
		<BulkBar columns={7}>
			{#snippet actions()}
				<button type="submit" name="do" value="fav" disabled={selected.size === 0}
					>{m.dupes_fav()}</button
				>
				<button
					type="button"
					disabled={selected.size === 0}
					onclick={() =>
						// The picker posts the selection at its own press, so it opens
						// once SELECT ALL's reads have landed, and a GROUP or DELETE
						// still waiting on them is dropped by this later tap.
						void openWhenFilled(() => (pickerOpen = true))}>{m.library_bar_shelf()}</button
				>
				<!-- No tag editor is designed yet; see doc/LIBRARY.md. -->
				<button type="button" disabled>{m.library_bar_tag()}</button>
				{#if foldCodes}
					<!-- Editions 1f: books in different languages fold, rather than group. -->
					<button type="submit" class="fold" formaction="/?/fold"
						><span class="long">{m.library_bar_fold_long()}</span><span class="short"
							>{m.library_bar_fold()}</span
						><span class="sub">{foldCodes.join(' · ')}</span></button
					>
				{:else}
					<!-- GROUP, and W4's AS sheet asks what they become. -->
					<button
						type="button"
						class="group"
						disabled={selected.size === 0}
						onclick={() => void openWhenFilled(openGroup)}>{m.library_bar_group()}</button
					>
				{/if}
				<!-- REFRESH: asks each selected series' source once, and downloads nothing. -->
				<button type="submit" formaction="/?/refresh" disabled={selected.size === 0}
					>{m.library_refresh()}</button
				>
				<!-- With reveal on and only hidden tiles selected, the same cell unhides them.
				     A selection that holds part of a Work asks first: a Work is hidden
				     whole, or the part leaves it (W4; doc/WORKS.md, "The one rule").
				     UNHIDE follows the same rule the other way: on a person's page a
				     Work's parts are their own tiles, so showing one must show the Work. -->
				{#if allHidden}
					{#if selectedWorks.length > 0}
						<button type="submit" formaction="/?/showAll" disabled={selected.size === 0}
							>{m.library_bar_unhide()}</button
						>
					{:else}
						<button type="submit" name="do" value="unhide" disabled={selected.size === 0}
							>{m.library_bar_unhide()}</button
						>
					{/if}
				{:else if selectedWorks.length > 0}
					<button
						type="button"
						disabled={selected.size === 0}
						onclick={() => void openWhenFilled(() => (hiding = true))}>{m.ext_hide()}</button
					>
				{:else}
					<button type="submit" name="do" value="hide" disabled={selected.size === 0}
						>{m.ext_hide()}</button
					>
				{/if}
				<!-- Asks first (doc/DELETING.md): duplicates are cleared in bulk. -->
				<button type="button" disabled={selected.size === 0} onclick={() => void askDelete()}
					>{m.library_bar_delete()}</button
				>
			{/snippet}
		</BulkBar>
	</form>
	<!-- REFRESH's answer: pinned over the bar that asked, so it is read where it was
	     pressed. A refusal over the bar takes the same place and is the newer word
	     (a stale GROUP or a failed DELETE does not go through `bulkAnswer`, which
	     clears `batch`), so the band waits under it rather than covering it. -->
	{#if batch && !foldMessage && !deleteFailed && !notRead}
		<div class="refresh-band">
			<Band title={batchTitle} detail={batchDetail} ondismiss={ondismissBatch}>
				{#snippet action()}
					{#if batch && batch.remaining.length > 0}
						<form method="POST" action="/?/refresh" use:enhance={bulkAnswer}>
							{#each batch.remaining as id (id)}<input type="hidden" name="id" value={id} />{/each}
							<button type="submit"
								>{m.library_refresh_more({ n: num(batch.remaining.length) })}</button
							>
						</form>
					{/if}
				{/snippet}
			</Band>
		</div>
	{/if}
{/if}

<GroupSheet
	open={grouping}
	books={groupRows}
	existing={existing.filter((s) => !selected.has(s.id))}
	existingVolumes={existingVolumes.filter((s) => !selected.has(s.id))}
	existingWorks={existingWorks.filter(
		(w) => selectedWorks.length === 0 || !selectedWorks.includes(w.id)
	)}
	{answers}
	{noun}
	absolute
	ondone={(answer) => {
		grouping = false;
		ongrouped(answer);
	}}
	onstale={ongroupstale}
	onclose={() => (grouping = false)}
/>

{#if hiding}
	<HideSheet
		open
		title={m.library_hide_title({ count: selected.size, n: num(selected.size) })}
		detail={selectedWorks.length === 1
			? m.library_hide_part_of({
					name: hidingWork ? upper(hidingWork.name) : m.library_hide_a_work()
				})
			: m.library_hide_part_of_works({
					count: selectedWorks.length,
					n: num(selectedWorks.length)
				})}
		ids={[...selected].map(String)}
		works={selectedWorks.length}
		alone={selectedAlone}
		actionAll="/?/hideAll"
		actionPart="/?/hideParts"
		onanswer={onhideanswer}
		ondone={whenHid}
		waits={{
			address: (action) => action,
			facts: (id) => waitFacts(Number(id)),
			pressed: (ids) => {
				const press = ids.map(Number);
				// Both lists taken now: the answer may come with another selection drawn.
				const whole = wholeOf(press);
				// TAKE OUT takes the parts out of their Works, and the rest stay shown.
				return {
					queued: (action) => hidWaiting(action === '/?/hideAll' ? whole : press)
				};
			}
		}}
		onclose={() => (hiding = false)}
	/>
{/if}

<!-- A copy of the shared ConfirmSheet, with the row highlights add between the
     lines and the actions, where that sheet has no place for it. -->
<Sheet open={deleting} onclose={() => (deleting = false)} label={deleteTitle}>
	<div class="del-head">
		<span class="del-title">{deleteTitle}</span>
		<button
			type="button"
			class="del-x"
			aria-label={m.chrome_close()}
			onclick={() => (deleting = false)}>✕</button
		>
	</div>
	<div class="del-body">
		{#each [`${m.library_selected({ count: selected.size, n: num(selected.size) })}${deletingTitles ? ` · ${deletingTitles}` : ''}`, filesOf(editionHere(), false), m.library_delete_history(), m.library_delete_no_return()] as line, i (i)}<p
			>
				{line}
			</p>{/each}
	</div>
	{#if held.n > 0}
		<div class="del-kept" data-highlights-kept>
			<div class="del-row del-col">
				<span class="del-lbl">{keptAcrossLine(held.n, held.series)}</span>
				<span class="del-why">{m.library_delete_highlights_stay()}</span>
			</div>
			<div class="del-row">
				<span class="del-lbl del-too">{m.library_delete_them_too()}</span>
				<Switch checked={deleteHeldToo} onchange={(v) => (deleteHeldToo = v)} />
			</div>
		</div>
	{/if}
	<form
		method="POST"
		action="/?/delete"
		class="del-actions"
		use:enhance={() => {
			deleteBusy = true;
			return async ({ result }) => {
				deleting = false;
				deleteBusy = false;
				if (result.type === 'success') {
					await ondeleted();
					return;
				}
				// Some of them may be gone already, so the page is read again; the ticks stay.
				// The page's refusal is drawn after `notRead` in the line, so an
				// older GROUP or HIDE refusal still up would hide this one: the
				// newest refusal is the one drawn.
				if (ondeletefailed) {
					notRead = '';
					ondeletefailed(notDone(editionHere(), 'delete'));
				} else deleteFailed = true;
				await invalidateAll();
			};
		}}
	>
		{#each [...selected] as id (id)}<input type="hidden" name="id" value={String(id)} />{/each}
		{#if deleteHeldToo && held.n > 0}<input type="hidden" name="highlights" value="1" />{/if}
		<button type="button" onclick={() => (deleting = false)} disabled={deleteBusy}
			>{m.chrome_cancel()}</button
		>
		<button type="submit" class="del-go" disabled={deleteBusy}
			>{deleteBusy
				? m.chrome_working()
				: deleteHeldToo && held.n > 0
					? deleteWithLine(held.n)
					: m.library_delete_n({ n: num(selected.size) })}</button
		>
	</form>
</Sheet>

<ShelfPicker
	open={pickerOpen}
	ids={[...selected]}
	{shelves}
	waits={{ facts: waitFacts }}
	onclose={() => (pickerOpen = false)}
/>

<style>
	.fold {
		flex-direction: column;
		gap: 2px;
		background: var(--accent) !important;
		color: var(--on-accent) !important;
	}
	.fold .sub {
		font: 400 12px var(--font-mono);
	}
	.fold .short {
		display: none;
	}
	@media (max-width: 599px) {
		.fold .long {
			display: none;
		}
		.fold .short {
			display: inline;
		}
	}
	/* Over the bulk bar, which itself sits over a failed save's band stack by
	   `--save-band-h` (doc/WAITING.md): the line rises with it. */
	.fold-refused {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: calc(121px + env(safe-area-inset-bottom) + var(--save-band-h, 0px));
		z-index: 10;
		padding: 14px var(--pad, 24px);
		background: var(--surface-panel);
		border-top: var(--hairline);
		font: 500 13px var(--font-mono);
		color: var(--accent);
	}

	/* REFRESH's answer, pinned over the bulk bar it came from. A band is
	   an answer, not a wall: the grid under it stays tappable, and only the band
	   itself takes a press (its UNDO, its ASK N MORE). */
	.refresh-band {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: calc(121px + env(safe-area-inset-bottom) + var(--save-band-h, 0px));
		z-index: 10;
		pointer-events: none;
	}
	.refresh-band > :global(.band) {
		pointer-events: auto;
	}
	/* The bulk DELETE's sheet: ConfirmSheet's head, body and actions, unchanged,
	   and the series screen's highlights box. */
	.del-head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.del-title {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 12px var(--pad);
		font: 500 16px var(--font-mono);
		letter-spacing: var(--tracking-label);
		overflow-wrap: anywhere;
	}
	.del-x {
		width: 64px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 400 20px var(--font-mono);
		cursor: pointer;
	}
	.del-body {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 20px var(--pad);
		border-bottom: var(--hairline);
	}
	.del-body p {
		margin: 0;
		font: 400 14px var(--font-mono);
		line-height: 1.5;
		color: var(--text-2);
	}
	.del-kept {
		display: flex;
		flex-direction: column;
		margin: 16px var(--pad);
		border: var(--hairline);
	}
	.del-row {
		display: flex;
		align-items: center;
		gap: 14px;
		min-height: 48px;
		padding: 10px 16px;
	}
	.del-row + .del-row {
		border-top: var(--hairline);
	}
	.del-col {
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
	}
	.del-lbl {
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-1);
	}
	.del-too {
		flex: 1;
		color: var(--text-2);
	}
	.del-why {
		font: 400 14px/1.45 var(--font-sans);
		color: var(--text-2);
	}
	.del-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
	}
	.del-kept + .del-actions {
		border-top: var(--hairline);
	}
	.del-actions button {
		height: 64px;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: var(--tracking-label);
		cursor: pointer;
	}
	.del-actions button + button {
		border-left: var(--hairline);
	}
	.del-actions .del-go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.del-actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
