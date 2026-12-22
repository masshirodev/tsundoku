<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { takenOver } from '$lib/web/takeover';
	import { notDone } from '$lib/web/words';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { settleReplacing } from '$lib/back';
	import { page } from '$app/state';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import {
		moveItem,
		orderBooks,
		sharedStart,
		type GroupAnswer,
		type OrderMode
	} from '$lib/library/books';
	import { untrack } from 'svelte';
	import { defaultWorkName } from '$lib/library/works';
	import { defaultShowName } from '$lib/library/season-name';
	import { unitLabel } from '$lib/library/labels';
	import { kindUnit } from '$lib/library/kinds';
	import type { ShowFacts } from '$lib/library/selection';
	import type { Kind } from '$lib/library/types';
	import { addedMonth } from '$lib/library/series';
	import { coverSrc } from '$lib/library/links';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { unitWord } from '$lib/i18n/kinds';

	/**
	 * Grouping by hand: what the selection becomes first, then NEW / ADD TO, a NAME, an
	 * ORDER, and the rows.
	 *
	 * The AS row is W4's (doc/WORKS.md). It shows only the answers the
	 * selection allows -- one series of books, one series of volumes, and a Work
	 * always -- and the answer names the noun for the rest of the sheet. A Work
	 * keeps every series apart, so its rows are numbered with ↑ ↓ and its name
	 * defaults to the words every title starts with (empty when they share
	 * none).
	 *
	 * Opened from the library's bulk bar with the selection, or from a
	 * suggestion's REVIEW → with `suggested` set: then each row has a tick, and
	 * the books left unticked are recorded as not belonging (the whole set is
	 * stored as dismissed, so the suggestion doesn't return).
	 *
	 * Opened from MIGHT CONTINUE <WORK>'s REVIEW → with `offer` set (W7):
	 * ADD TO A WORK into that Work, its run numbered above
	 * and the newcomer last and ticked. Nothing joins until ADD 1 TO THE WORK
	 * is tapped; NOT THIS stores the offer as dismissed instead.
	 */
	type Book = {
		seriesId: number;
		title: string;
		hue: number;
		addedAt: number;
		cover?: number | null;
		/** "MANGA · 281 CH. · 41 READ": the row's second line. Absent on a suggestion. */
		meta?: string;
		/** Finished entries, for a show's WATCHED (the card's `readCount`). */
		readCount?: number;
		/** The row's kind and count, as the selection keeps them: the show line's EP. and WATCHED. */
		kind?: Kind;
		entryCount?: number;
		/**
		 * A show's own line's facts (`season-facts.ts`): the season's
		 * source, its AniList year and how many episodes have a file. Null where
		 * the page read none, and the row keeps `meta`.
		 */
		show?: ShowFacts | null;
		/** The Work it is in now: the row says IN <WORK> · MOVES HERE (W4). */
		inWork?: string | null;
		/**
		 * Whether the series is hidden: ADD TO A WORK lists only the Works hidden
		 * the same way. Absent on an offer's row, which never filters.
		 */
		hidden?: boolean;
	};

	let {
		open,
		books,
		existing,
		existingVolumes = [],
		existingWorks = [],
		answers = ['books'],
		suggested = false,
		offer = null,
		seasonOffer = null,
		noun = 'BOOKS',
		absolute = false,
		ondone,
		onstale,
		onclose
	}: {
		open: boolean;
		books: Book[];
		existing: { id: number; title: string; books: number }[];
		/** Novels' series, for ADD TO EXISTING once VOLUMES is the answer. */
		existingVolumes?: { id: number; title: string; books: number }[];
		/**
		 * Works a selection can move into: ADD TO A WORK · N (W4). `createdAt`
		 * is posted back with the id, so a Work that ended and whose id a newer
		 * one took since the sheet was drawn refuses rather than take the
		 * selection.
		 */
		existingWorks?: {
			id: number;
			name: string;
			createdAt: number;
			series: number;
			/** How its parts agree on visibility (`workChoices`); an offer's Work has none. */
			visibility?: 'hidden' | 'visible' | 'mixed';
		}[];
		/** What the selection allows, from `groupAnswers()` (doc/BOOKS.md, "The AS row"). */
		answers?: GroupAnswer[];
		suggested?: boolean;
		/**
		 * Post ADD TO A WORK to the library by its full path: a sheet
		 * drawn on `/search` has no `?/addToWork` of its own, where the series
		 * screen's relative one is its own action.
		 */
		absolute?: boolean;
		/**
		 * A Work offer under review: the Work it would join, the place it would
		 * take, its run as it stands, and the key NOT THIS stores. `books` is then
		 * the newcomer alone, and `existingWorks` holds that Work.
		 */
		offer?: { workId: number; name: string; part: number; key: string; parts: Book[] } | null;
		/**
		 * MIGHT BE SEASON N's ADD AS SEASON N (doc/WORKS.md, "A season added
		 * later"): ONE SHOW on that show alone, the newcomer ticked and last
		 * (`.gr.new`). A merged show is ADD TO A SHOW, and `books` is the
		 * newcomer; an anime of one season is NEW SERIES, and `books` is that
		 * anime then the newcomer. NOT THIS stores `key` as declined instead.
		 */
		seasonOffer?: {
			showId: number;
			merged: boolean;
			season: number;
			key: string;
			newcomer: number;
		} | null;
		/** VOLUMES when the answer is volumes: the same sheet, the same steps. */
		noun?: 'BOOKS' | 'VOLUMES' | 'SEASONS';
		/**
		 * After a Work is made or added to: the sheet closes and the selection
		 * ends. It is handed the action's answer: `?/work` is the library's
		 * action, and SvelteKit applies a form only to the page it belongs to, so
		 * the series screen's `form` and `/search`'s never see it.
		 */
		ondone?: (answer?: Record<string, unknown>) => void;
		/**
		 * A refusal the sheet cannot answer (a Work gone, or remade under its
		 * id), handed over before it closes. Only a page the answer does
		 * not belong to needs it: on the library and the series screen `form`
		 * carries it, and `invalidateAll()` re-reads the lists.
		 */
		onstale?: (message: string) => void;
		onclose: () => void;
	} = $props();

	let answer = $state<GroupAnswer>('books');
	let mode = $state<'new' | 'existing'>('new');
	let orderMode = $state<OrderMode>('date');
	let rows = $state<Book[]>([]);
	let ticked = $state<number[]>([]);
	let name = $state('');
	/** What a show's default name lost: `SEASON 2`, for the NAME label. */
	let showWithout = $state<string | null>(null);
	let into = $state<number | null>(null);
	/**
	 * ADD TO A SHOW's list (doc/WORKS.md, "Adding a season to a show"): the
	 * merged shows the selection could join, closest title first, read from
	 * `/series/<id>/shows` when ONE SHOW is offered. Empty until it answers, or
	 * when it fails: the cell then stays at · 0.
	 */
	type JoinableShow = {
		id: number;
		name: string;
		seasons: { number: number; title: string }[];
	};
	let shows = $state<JoinableShow[]>([]);
	/** The pick unfolded: the list folds to the picked show, and CHANGE opens it. */
	let changing = $state(false);
	/** Why the last try didn't group, from the server; shown until the next. */
	let refused = $state('');
	let busy = $state(false);

	/** The selection's own order, which BY HAND for a Work keeps. */
	function asSelected(list: Book[]): Book[] {
		const at = new Map(books.map((b, i) => [b.seriesId, i]));
		return [...list].sort(
			(a, b) => (at.get(a.seriesId) ?? 0) - (at.get(b.seriesId) ?? 0) || a.seriesId - b.seriesId
		);
	}

	/** A Work's name is the words every title starts with, or empty (W1's rule). */
	const defaultName = (a: GroupAnswer) =>
		a === 'work'
			? defaultWorkName(books.map((b) => b.title))
			: sharedStart(books.map((b) => b.title));

	/**
	 * A show row's second line: the season's source, its episodes, the year,
	 * WATCHED in ink and how many are on disk. A fact the server did not answer
	 * drops out with its dot -- a source a series has none of, a year with no
	 * AniList entry -- and a row with no facts at all keeps the library's line.
	 */
	function showLine(b: Book): { text: string; ink?: boolean }[] | null {
		if (!b.show || !b.kind || b.entryCount === undefined) return null;
		const unit = kindUnit(b.kind);
		const parts = [
			b.show.source ? { text: b.show.source.toUpperCase() } : null,
			{ text: `${num(b.entryCount)} ${unitWord(unitLabel(b.kind))}.` },
			b.show.year ? { text: String(b.show.year) } : null,
			{ text: `${num(b.readCount ?? 0)} ${unitWord(unit.done)}`, ink: true },
			{ text: m.library_group_here({ n: num(b.show.here) }) }
		];
		return parts.filter((p) => p !== null);
	}

	/** A show's name is the shortest title without its trailing season marker. */
	function defaultFor(a: GroupAnswer): { name: string; without: string | null } {
		if (a === 'show') return defaultShowName(books.map((b) => b.title));
		return { name: defaultName(a), without: null };
	}

	// Each time the sheet opens, start from the given books. The reset reads them
	// untracked: only `open` may run it again, or choosing an AS answer would be
	// undone the next time the page handed down a new array (W4's AS row).
	$effect(() => {
		if (!open) return;
		untrack(() => {
			answer = offer ? 'work' : seasonOffer ? 'show' : (answers[0] ?? 'work');
			// A Work's ORDER starts BY HAND, in the order the series were selected;
			// books and volumes start BY DATE ADDED, as they always have. A season
			// offer's newcomer goes last, as handed in.
			orderMode = answer === 'work' || seasonOffer ? 'hand' : 'date';
			rows =
				answer === 'work' || seasonOffer
					? asSelected(books)
					: orderBooks(books.map(withId), 'date');
			// An offer is an add into one Work, never a new one (question 6); a
			// season offer adds to its merged show, or makes one with its anime.
			mode = offer || seasonOffer?.merged ? 'existing' : 'new';
			// No target yet: `intoValue` takes the answer's own first, so a Work's
			// id can never be read as a series' (they are both small integers).
			into = offer ? offer.workId : seasonOffer?.merged ? seasonOffer.showId : null;
			ticked = books.map((b) => b.seriesId);
			refused = '';
			const def = defaultFor(answer);
			name = def.name;
			showWithout = def.without;
			changing = false;
			shows = [];
		});
	});

	// The shows a ONE SHOW selection could join, asked once per opening. A
	// sheet closed before the answer lands drops it.
	$effect(() => {
		if (!open || !answers.includes('show') || books.length === 0) return;
		const [first, ...rest] = untrack(() => books.map((b) => b.seriesId));
		let live = true;
		fetch(`/series/${first}/shows`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ids: rest })
		})
			.then((r) => (r.ok ? r.json() : []))
			.then((list: JoinableShow[]) => {
				if (!live) return;
				shows = list;
				// One season can only be added: NEW SERIES needs two.
				if (answer === 'show' && books.length < 2 && list.length > 0) mode = 'existing';
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	});

	const withId = (b: Book) => ({ ...b, id: b.seriesId });

	function setAnswer(a: GroupAnswer) {
		if (a === answer) return;
		answer = a;
		// The answer names the noun for the rest of the sheet: ORDER's default
		// and the name's default follow it.
		orderMode = a === 'work' ? 'hand' : 'date';
		rows = a === 'work' ? asSelected(rows) : orderBooks(rows.map(withId), 'date');
		mode = 'new';
		// The answer's own first, chosen by `intoValue`; a target from the old
		// answer's list is not carried over.
		into = null;
		const def = defaultFor(a);
		name = def.name;
		showWithout = def.without;
		refused = '';
	}

	function setOrder(to: OrderMode) {
		orderMode = to;
		if (to !== 'hand') rows = orderBooks(rows.map(withId), to);
	}

	function nudge(i: number, by: number) {
		rows = moveItem(rows, i, i + by);
		orderMode = 'hand';
	}

	function toggle(id: number) {
		ticked = ticked.includes(id) ? ticked.filter((t) => t !== id) : [...ticked, id];
	}

	const work = $derived(answer === 'work');
	const show = $derived(answer === 'show');
	const nouns = $derived(
		show ? 'SEASONS' : work ? 'SERIES' : answer === 'volumes' ? 'VOLUMES' : 'BOOKS'
	);
	const sheetNoun = $derived(show ? 'SEASONS' : work ? 'SERIES' : noun);
	/**
	 * A noun in the reader's language. The nouns themselves stay English: they
	 * are the props' and the answers' identities, never drawn as they are.
	 */
	const NOUN_WORDS: Record<'BOOKS' | 'VOLUMES' | 'SEASONS' | 'SERIES', () => string> = {
		BOOKS: m.library_group_noun_books,
		VOLUMES: m.library_group_noun_volumes,
		SEASONS: m.library_group_noun_seasons,
		SERIES: m.library_group_noun_series
	};
	/** "1 BOOK", "3 SERIES": an INTO row's count, in the noun of the answer. */
	const NOUN_COUNTS: Record<
		'BOOKS' | 'VOLUMES' | 'SEASONS' | 'SERIES',
		(i: { count: number; n: string }) => string
	> = {
		BOOKS: m.library_group_n_books,
		VOLUMES: m.library_group_n_volumes,
		SEASONS: m.library_group_n_seasons,
		SERIES: m.library_group_n_series
	};
	const nounCount = (k: keyof typeof NOUN_COUNTS, count: number) =>
		NOUN_COUNTS[k]({ count, n: num(count) });
	const chosen = $derived(rows.filter((b) => ticked.includes(b.seriesId)));
	/** Reading positions for the ticked rows; an unticked row shows a dash. An
	 * offer's newcomer counts on from the run it would join: it goes last. */
	const numbers = $derived.by(() => {
		let n = offer ? offer.parts.length : 0;
		const out: Record<number, string> = {};
		for (const b of rows)
			out[b.seriesId] = ticked.includes(b.seriesId) ? String(++n).padStart(2, '0') : '—';
		return out;
	});
	/**
	 * The order as posted: English, an identity the group action carries on to
	 * the new series' address. `orderWord` is the same order drawn.
	 */
	const orderLabel = $derived(
		orderMode === 'date' ? 'BY DATE ADDED' : orderMode === 'title' ? 'BY TITLE' : 'BY HAND'
	);
	const orderWord = $derived(
		orderMode === 'date'
			? m.library_group_by_date_added()
			: orderMode === 'title'
				? m.library_group_by_title()
				: m.library_group_by_hand()
	);
	/**
	 * The Works this selection can join: hidden and visible series never share
	 * a Work, and a mixed Work takes nothing until HIDE settles it (`addSeries`
	 * refuses both). Read off the whole selection, not the ticks, and so a
	 * selection that is itself mixed can join none. An offer's one Work is
	 * already the one `workOfferFor` found the series could join.
	 */
	const joinableWorks = $derived.by(() => {
		if (offer) return existingWorks;
		const hidden = books.filter((b) => b.hidden === true).length;
		if (hidden !== 0 && hidden !== books.length) return [];
		const want = hidden === 0 ? 'visible' : 'hidden';
		return existingWorks.filter((w) => w.visibility === want);
	});
	/** The INTO choice's list: the answer's own, so a Work never offers a series. */
	const intoList = $derived(
		show
			? shows.map((s) => ({ id: s.id, title: s.name, books: s.seasons.length }))
			: work
				? joinableWorks.map((w) => ({ id: w.id, title: w.name, books: w.series }))
				: answer === 'volumes'
					? existingVolumes
					: existing
	);
	/**
	 * The INTO target that is actually offered, checked and posted: never an id
	 * the visible list does not hold. A change of answer, or a new selection
	 * arriving, can leave `into` pointing at another answer's list; the sheet
	 * then falls back to the first of the answer's own, and only to none when
	 * that list is empty.
	 */
	const intoValue = $derived(
		// A season offer names its one show: none other is put in its place.
		seasonOffer?.merged && answer === 'show'
			? intoList.some((s) => s.id === seasonOffer.showId)
				? seasonOffer.showId
				: null
			: into !== null && intoList.some((s) => s.id === into)
				? into
				: (intoList[0]?.id ?? null)
	);
	/** The show ADD TO A SHOW would add to, and its seasons as they stand. */
	const intoShow = $derived(
		show && mode === 'existing' ? (shows.find((s) => s.id === intoValue) ?? null) : null
	);
	const canCreate = $derived(
		mode === 'new'
			? chosen.length >= 2 && name.trim() !== ''
			: chosen.length >= 1 && intoValue !== null
	);
	const title = $derived(
		seasonOffer
			? m.library_group_title_season({ n: num(seasonOffer.season) })
			: offer
				? m.offer_into_part({ name: offer.name.toUpperCase(), part: offer.part })
				: suggested
					? m.library_group_title_suggested({
							chosen: num(chosen.length),
							total: num(books.length)
						})
					: show
						? m.library_group_title_show({ n: num(books.length) })
						: m.library_group_title({ n: num(books.length), noun: NOUN_WORDS[sheetNoun]() })
	);
	/** Ticks on the rows: a books suggestion's, and an offer's one newcomer. */
	const ticks = $derived(suggested || offer !== null || seasonOffer !== null);

	/** "2 BOOKS, ONE SERIES"; "3 SERIES, KEPT APART": the answer's own line. */
	function answerMeta(a: GroupAnswer): string {
		const count = books.length;
		const say = { count, n: num(count) };
		if (a === 'work') return m.library_group_meta_work(say);
		if (a === 'show') return m.library_group_meta_show(say);
		if (a === 'volumes') return m.library_group_meta_volumes(say);
		return m.library_group_meta_books(say);
	}
</script>

<Sheet {open} {onclose} label={m.library_group_label()}>
	<!-- A refusal says why, in the sheet, which stays open. -->
	<form
		method="POST"
		action={work ? '/?/work' : '/?/group'}
		class="group"
		use:enhance={() => {
			refused = '';
			busy = true;
			return async ({ result, update }) => {
				busy = false;
				if (result.type === 'failure') {
					const data = result.data as Record<string, unknown> | undefined;
					// Lost with the tab that ran the server: no refusal, and the group may
					// have been made, so the sheet stays open and doesn't deny it.
					if (takenOver(result.data)) {
						refused = notDone(editionHere(), 'group');
						return;
					}
					// The Work the sheet was drawn with is gone, or another Work holds
					// its id now: nothing in the sheet can be answered
					// any more, so it closes, the page says why, and the page is read
					// again -- MIGHT CONTINUE then offers what is true now, or nothing,
					// and ADD TO A WORK lists the Works there are. Every other refusal
					// (a name taken, a mixed hidden set) keeps the sheet open on its
					// reason, since another try from the same sheet can succeed.
					if (data?.stale === true) {
						await update();
						await invalidateAll();
						onstale?.(
							String(
								data.workMessage ?? data.groupMessage ?? data.message ?? m.library_group_not_done()
							)
						);
						onclose();
						return;
					}
					refused = String(
						data?.groupMessage ?? data?.workMessage ?? data?.message ?? m.library_group_did_not()
					);
					return;
				}
				if (result.type === 'error') {
					refused = notDone(editionHere(), 'group');
					return;
				}
				// From a singleton's own screen, that series is gone once grouped: the
				// new one takes its place in history, or back lands on a 404. From the
				// library, the library stays to go back to.
				if (page.route.id === '/series/[id]') {
					await settleReplacing({ result, update });
					// An offer's add keeps the series: its screen stays, with its band.
					// So does a Work made from OTHER FORMS, which says so with `ondone`.
					if (offer || seasonOffer) onclose();
					else if (ondone) ondone(result.type === 'success' ? result.data : undefined);
				} else {
					await update();
					// A Work is made or joined in place: the library stays, with its
					// band, and the selection it came from ends (W4). The answer goes
					// with it: `/search` draws the band from it, since SvelteKit gives
					// the library's answer to the library's `form` alone.
					if (work) {
						if (ondone) ondone(result.type === 'success' ? result.data : undefined);
						else onclose();
					}
				}
			};
		}}
	>
		<div class="head sheet-head">
			<div class="h-title">{title}</div>
			<button type="button" class="cancel" onclick={onclose}>{m.chrome_cancel()}</button>
		</div>

		{#if !suggested && !offer}
			<!-- AS: only what the selection allows, and a Work always. -->
			<div class="sl as">
				<span>{m.library_group_as()}</span><span>{m.library_group_as_sub()}</span>
			</div>
			<div class="seg tall answers" role="radiogroup" aria-label={m.library_group_as_label()}>
				{#each answers as a (a)}
					<button
						type="button"
						role="radio"
						aria-checked={answer === a}
						class:on={answer === a}
						onclick={() => setAnswer(a)}
					>
						{a === 'books'
							? m.library_group_ans_books()
							: a === 'volumes'
								? m.library_group_ans_volumes()
								: a === 'show'
									? m.library_group_ans_show()
									: m.library_group_ans_work()}<span class="m">{answerMeta(a)}</span>
					</button>
				{/each}
			</div>
		{/if}

		{#if !offer}
			<div class="sl into"><span>{m.library_group_into()}</span><span></span></div>
			<div class="seg into" role="radiogroup" aria-label={m.library_group_into_label()}>
				<button
					type="button"
					role="radio"
					aria-checked={mode === 'new'}
					class:on={mode === 'new'}
					disabled={show && books.length < 2}
					onclick={() => (mode = 'new')}
					>{work
						? m.library_group_new_work()
						: m.library_group_new_series()}{#if show && books.length < 2}<span class="m"
							>{m.library_group_needs_2()}</span
						>{/if}</button
				>
				<button
					type="button"
					role="radio"
					aria-checked={mode === 'existing'}
					class:on={mode === 'existing'}
					disabled={intoList.length === 0}
					onclick={() => {
						mode = 'existing';
						changing = false;
					}}
					>{(work
						? m.library_group_add_work
						: show
							? m.library_group_add_show
							: m.library_group_add_existing)({ n: num(intoList.length) })}</button
				>
			</div>
		{/if}

		{#if mode === 'new'}
			<div class="sl name-label">
				<span>{m.work_fact_name()}</span>
				<span
					>{show
						? showWithout
							? m.library_group_without({ what: showWithout })
							: m.library_group_shortest()
						: work && name.trim() === ''
							? m.library_group_no_words()
							: m.library_group_shared_words()}</span
				>
			</div>
			<input
				class="name"
				class:show
				name="name"
				bind:value={name}
				aria-label={work
					? m.library_group_work_name()
					: show
						? m.library_group_show_name()
						: m.library_group_series_name()}
				placeholder={work ? m.library_group_name_it() : ''}
				autocomplete="off"
			/>
		{:else if show}
			<!-- The pick: a radio list, closest title first, folded to the picked
			     show once there is one; CHANGE opens it again. -->
			<div class="sl">
				<span>{m.library_group_show()}</span><span
					>{changing || !intoShow ? m.library_group_closest() : ''}</span
				>
			</div>
			<div class="existing">
				{#if intoShow && !changing}
					<div class="ex on picked">
						<span class="ex-title">{intoShow.name}</span>
						<span class="dim">{nounCount('SEASONS', intoShow.seasons.length)}</span>
						<button type="button" class="change" onclick={() => (changing = true)}
							>{m.settings_change()}</button
						>
					</div>
				{:else}
					{#each shows as s (s.id)}
						<label class="ex" class:on={intoValue === s.id}>
							<input
								type="radio"
								name="show-pick"
								value={s.id}
								checked={intoValue === s.id}
								onclick={() => {
									// A click, not a change: picking the show already picked folds too.
									into = s.id;
									changing = false;
								}}
							/>
							<span class="ex-title">{s.name}</span>
							<span class="dim">{nounCount('SEASONS', s.seasons.length)}</span>
						</label>
					{/each}
				{/if}
			</div>
		{:else}
			<div class="sl">
				<span>{work ? m.library_group_work() : m.library_group_series()}</span><span
					>{work ? m.library_group_own_order() : m.library_group_same_root()}</span
				>
			</div>
			<div class="existing">
				{#each intoList as s (s.id)}
					<label class="ex" class:on={intoValue === s.id}>
						<input
							type="radio"
							name="into"
							value={s.id}
							checked={intoValue === s.id}
							onchange={() => (into = s.id)}
						/>
						<span class="ex-title">{s.title}</span>
						<span class="dim">{nounCount(nouns, s.books)}</span>
					</label>
				{/each}
			</div>
		{/if}

		{#if !offer}
			<div class="sl order-label">
				<span
					>{show
						? m.library_group_seasons_n({
								n: num(chosen.length + (intoShow?.seasons.length ?? 0))
							})
						: m.library_group_order()}</span
				><span
					>{show
						? seasonOffer
							? m.library_group_newcomer_last()
							: intoShow
								? m.library_group_new_last()
								: m.library_group_order_numbering()
						: work && orderMode === 'hand'
							? m.library_group_hand_selected()
							: orderWord}</span
				>
			</div>
			<div class="seg order">
				{#if work}
					<button type="button" class:on={orderMode === 'hand'} onclick={() => setOrder('hand')}
						>{m.library_group_by_hand()}</button
					>
					<button type="button" class:on={orderMode === 'date'} onclick={() => setOrder('date')}
						>{show ? m.library_group_by_date_added() : m.library_group_by_date()}</button
					>
					<button type="button" class:on={orderMode === 'title'} onclick={() => setOrder('title')}
						>{m.library_group_by_title()}</button
					>
				{:else}
					<button type="button" class:on={orderMode === 'date'} onclick={() => setOrder('date')}
						>{show ? m.library_group_by_date_added() : m.library_group_by_date()}</button
					>
					<button type="button" class:on={orderMode === 'title'} onclick={() => setOrder('title')}
						>{m.library_group_by_title()}</button
					>
					<button type="button" class:on={orderMode === 'hand'} onclick={() => setOrder('hand')}
						>{m.library_group_by_hand()}</button
					>
				{/if}
			</div>
		{/if}

		<ol class="rows" class:grows={work || show}>
			{#if intoShow}
				<!-- The show as it stands: its numbers kept, no ↑ ↓, not posted. -->
				{#each intoShow.seasons as f (f.number)}
					<li class="row gr inrun">
						<span class="num">{m.library_group_season_short({ n: num(f.number) })}</span>
						<span class="t"
							><span class="a">{f.title}</span><span class="b">{m.library_group_in_show()}</span
							></span
						>
					</li>
				{/each}
			{/if}
			{#if offer}
				<!-- The run it would join, as it stands: numbered, not ticked, not posted. -->
				{#each offer.parts as p, i (p.seriesId)}
					<li class="row gr inrun">
						<span class="tick-gap" aria-hidden="true"></span>
						<span class="num">{String(i + 1).padStart(2, '0')}</span>
						<span class="cov"
							><Cover
								src={coverSrc(p.seriesId, p.cover)}
								hue={p.hue}
								width={34}
								height={49}
							/></span
						>
						<span class="t"
							><span class="a">{p.title}</span><span class="b">{m.library_group_in_work()}</span
							></span
						>
					</li>
				{/each}
			{/if}
			{#each rows as b, i (b.seriesId)}
				{@const on = ticked.includes(b.seriesId)}
				{@const isNew = seasonOffer !== null && b.seriesId === seasonOffer.newcomer}
				<li class="row" class:off={!on} class:gr={work || show} class:new={isNew}>
					{#if ticks}
						<button
							type="button"
							class="tick"
							role="checkbox"
							aria-checked={on}
							aria-label={m.library_group_include({ title: b.title })}
							onclick={() => toggle(b.seriesId)}
							><span class="box" class:on>{on ? '✓' : ''}</span></button
						>
					{/if}
					<span class="num"
						>{show
							? m.library_group_season_short({ n: num(i + 1 + (intoShow?.seasons.length ?? 0)) })
							: numbers[b.seriesId]}</span
					>
					<span class="cov"
						><Cover src={coverSrc(b.seriesId, b.cover)} hue={b.hue} width={34} height={49} /></span
					>
					{#if work}
						<span class="t">
							<span class="a">{b.title}</span>
							<span class="b">
								{b.meta ?? ''}{b.inWork
									? `${b.meta ? ' · ' : ''}${m.library_group_moves_here({ name: b.inWork.toUpperCase() })}`
									: ''}
							</span>
						</span>
					{:else if show}
						{@const line = showLine(b)}
						<span class="t">
							<span class="a">{b.title}</span>
							<span class="b">
								{#if isNew}<span class="ink">{m.library_group_new()}</span>{/if}{isNew
									? ' · '
									: ''}{#if line}{#each line as p, i (i)}{i > 0 ? ' · ' : ''}{#if p.ink}<span
												class="ink">{p.text}</span
											>{:else}{p.text}{/if}{/each}{:else}{b.meta ?? addedMonth(b.addedAt)}{/if}
							</span>
						</span>
					{:else}
						<span class="t">{b.title}</span>
						<span class="d">{addedMonth(b.addedAt)}</span>
					{/if}
					{#if !offer}
						<button
							type="button"
							class="nudge"
							aria-label={m.library_group_move_up({ title: b.title })}
							disabled={i === 0}
							onclick={() => nudge(i, -1)}>↑</button
						>
						<button
							type="button"
							class="nudge"
							aria-label={m.library_group_move_down({ title: b.title })}
							disabled={i === rows.length - 1}
							onclick={() => nudge(i, 1)}>↓</button
						>
					{/if}
				</li>
			{/each}
		</ol>

		{#if work}
			<!-- What a Work promises, and what it does not do: every part stays itself. -->
			<div class="keeps">
				{m.library_group_keeps_a()}
				<span class="ink">{m.library_group_keeps_b()}</span>{m.library_group_keeps_c({
					count: chosen.length,
					n: num(chosen.length)
				})}
			</div>
		{:else if seasonOffer}
			<!-- What ADD AS SEASON N promises, and what NOT THIS does. -->
			<div class="keeps">
				{m.library_group_offer_a({ n: num(seasonOffer.season) })}
				<span class="ink">{m.library_group_offer_b()}</span>. {intoShow
					? m.library_group_nothing_else()
					: m.library_group_each_keeps_watched()}
				{m.library_group_not_this_line()}
			</div>
		{:else if intoShow}
			<!-- What an append promises: the show stays itself, and each season its own things. -->
			<div class="keeps">
				{m.library_group_append_a({ count: chosen.length, n: num(chosen.length) })}
				<span class="ink"
					>{chosen.length === 1
						? m.library_group_season_n({ n: num(intoShow.seasons.length + 1) })
						: m.library_group_seasons_range({
								from: num(intoShow.seasons.length + 1),
								to: num(intoShow.seasons.length + chosen.length)
							})}</span
				>
				{m.library_group_append_c({ name: intoShow.name.toUpperCase() })}
			</div>
		{:else if show}
			<!-- What the merge promises: one tile, and every season's own things stay its own. -->
			<div class="keeps">
				{m.library_group_merge_a({ n: num(chosen.length) })}
				<span class="ink">{m.library_group_season_n({ n: num(chosen.length) })}</span>
				{m.library_group_merge_c({ n: num(chosen.length) })}
			</div>
		{/if}

		{#each chosen as b (b.seriesId)}<input type="hidden" name="series" value={b.seriesId} />{/each}
		{#if offer}<input type="hidden" name="key" value={offer.key} />{/if}
		{#if seasonOffer}<input type="hidden" name="seasonKey" value={seasonOffer.key} />{/if}
		{#if suggested}
			{#each books as b (b.seriesId)}<input
					type="hidden"
					name="suggested"
					value={b.seriesId}
				/>{/each}
		{/if}
		{#if work}
			<!-- The sheet's own mark: it may move a series between Works, which no
			     other caller of ?/work may (see the action). -->
			<input type="hidden" name="sheet" value="1" />
			<input type="hidden" name="answer" value={answer} />
			<input type="hidden" name="mode" value={mode} />
			{#if mode === 'existing'}
				<input type="hidden" name="work" value={intoValue ?? ''} />
				<input
					type="hidden"
					name="made"
					value={existingWorks.find((w) => w.id === intoValue)?.createdAt ?? ''}
				/>
			{/if}
		{:else}
			<input type="hidden" name="order" value={orderLabel} />
			<input type="hidden" name="mode" value={mode} />
			{#if show}<input type="hidden" name="answer" value="show" />{/if}
		{/if}

		{#if refused}
			<div class="refused" role="alert">{refused}</div>
		{/if}
		<div class="foot" class:sfoot={work || show}>
			<button
				type="submit"
				class="create"
				class:acc={work || show}
				disabled={!canCreate || busy}
				formaction={work && mode === 'existing'
					? absolute
						? '/?/addToWork'
						: '?/addToWork'
					: intoShow
						? `/series/${intoShow.id}?/addToShow`
						: undefined}
			>
				{#if intoShow && seasonOffer && chosen.length === 1}
					{m.library_group_add_season({
						n: num(seasonOffer.season),
						name: intoShow.name.toUpperCase()
					})}<span class="m">{m.library_group_undo_after()}</span>
				{:else if intoShow}
					<!-- The foot names the show in full. -->
					{m.library_group_add_seasons({
						count: chosen.length,
						n: num(chosen.length),
						name: intoShow.name.toUpperCase()
					})}<span class="m">{m.library_group_undo_after()}</span>
				{:else if show}
					{m.library_group_merge({ n: num(chosen.length) })}<span class="m"
						>{m.library_group_undo_after()}</span
					>
				{:else if !work}
					{(mode === 'new' ? m.library_group_create_series : m.library_group_add_n)({
						n: num(chosen.length),
						noun: NOUN_WORDS[noun]()
					})}
				{:else if mode === 'new'}
					{m.library_group_create_work({ count: chosen.length, n: num(chosen.length) })}
				{:else}
					{m.library_group_add_to_work({ n: num(chosen.length) })}
				{/if}
			</button>
			{#if seasonOffer}
				<button type="submit" class="not" formaction="?/dismissSeasonOffer"
					>{m.offer_not_this()}</button
				>
			{:else if offer}
				<!-- NOT THIS, never "NOT A …": the books' NOT A SERIES is another
				     cell, and a locator by name matches by substring. -->
				<button type="submit" class="not" formaction="?/dismissWorkOffer"
					>{m.offer_not_this()}</button
				>
			{:else if suggested}
				<button type="submit" class="not" formaction="?/dismiss">{m.offer_not_a_series()}</button>
			{/if}
		</div>
	</form>
</Sheet>

<style>
	.group {
		display: flex;
		flex-direction: column;
	}
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.h-title {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
	}
	button {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.cancel {
		padding: 0 28px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	/* The label / control pair, as the design draws it. */
	.sl {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 20px 24px 10px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.order-label {
		padding-top: 22px;
	}
	/* The first label under the head sits 2px tighter. */
	.sl.as {
		padding-top: 18px;
	}
	.seg {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		margin: 0 24px;
		border: var(--hairline);
	}
	.seg > * {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-height: 52px;
		padding: 6px 8px;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-align: center;
	}
	.seg > *:last-child {
		border-right: 0;
	}
	.seg > * .m {
		font: 400 11px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.02em;
	}
	.seg > .on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.seg > .on .m {
		color: var(--text-inverse);
		opacity: 0.7;
	}
	.seg.tall > * {
		min-height: 64px;
	}
	.name {
		margin: 0 24px;
		height: 52px;
		padding: 0 16px;
		border: var(--rule-strong);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		caret-color: var(--accent);
		font: 500 17px var(--font-sans);
		outline: none;
	}
	/* The show answer is the design's cell: a 14px inset and 16px type.
	   The books' and the Work's sheets keep 16/17. */
	.name.show {
		padding: 0 14px;
		font: 500 16px var(--font-sans);
	}
	.existing {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.ex {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 52px;
		padding: 0 24px;
		border-bottom: var(--hairline);
		cursor: pointer;
	}
	.ex input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	.ex-title {
		flex: 1;
		font: 500 16px var(--font-sans);
	}
	.dim {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.ex.on .dim {
		color: inherit;
	}
	/* The folded pick: the picked show and its CHANGE, the row's own end cell. */
	.ex.picked {
		cursor: default;
		padding-right: 0;
	}
	.change {
		align-self: stretch;
		padding: 0 24px;
		border-left: var(--hairline);
		color: inherit;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	/* A Work's rows are the design's .grows: one frame around every row. */
	.rows.grows {
		display: flex;
		flex-direction: column;
		margin: 0 24px;
		border: var(--hairline);
	}
	.row {
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.rows.grows .row {
		height: auto;
		min-height: 64px;
		border-bottom: 0;
	}
	.rows.grows .row + .row {
		border-top: var(--hairline);
	}
	.row.off {
		opacity: 0.4;
	}
	.tick {
		width: 64px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	/* An offer's run: the tick column kept empty so its numbers line up with the newcomer's. */
	.tick-gap {
		width: 64px;
		flex-shrink: 0;
	}
	.row.inrun {
		color: var(--text-2);
	}
	/* MIGHT BE SEASON N's newcomer: the board's `.gr.new`, an accent ring on the row it adds. */
	.row.gr.new {
		box-shadow: inset 0 0 0 2px var(--accent);
		background: var(--accent-select);
	}
	.box {
		width: 24px;
		height: 24px;
		border: 1.5px solid var(--line-2);
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px var(--font-mono);
		color: var(--on-accent);
	}
	.box.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	.num {
		width: 64px;
		flex-shrink: 0;
		padding-left: 24px;
		display: flex;
		align-items: center;
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}
	.tick + .num {
		padding-left: 0;
	}
	.rows.grows .num {
		width: 52px;
		padding-left: 0;
		justify-content: center;
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
	}
	.cov {
		display: flex;
		align-items: center;
		padding-right: 16px;
	}
	.rows.grows .cov {
		padding: 0 0 0 12px;
	}
	.t {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		font: 400 16px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.rows.grows .t {
		flex-direction: column;
		align-items: flex-start;
		justify-content: center;
		gap: 4px;
		padding: 8px 12px;
	}
	.rows.grows .t .a {
		font: 500 14px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}
	.rows.grows .t .b {
		font: 400 11px/1.35 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}
	/* WATCHED is ink, the design's own emphasis. */
	.rows.grows .t .b .ink {
		color: var(--text-1);
	}
	.d {
		display: flex;
		align-items: center;
		padding: 0 16px;
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.nudge {
		width: 56px;
		flex-shrink: 0;
		border-left: var(--hairline);
		font: 500 15px var(--font-mono);
	}
	.rows.grows .nudge {
		width: 44px;
	}
	.nudge:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.keeps {
		padding: 14px 24px 0;
		font: 400 12px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.keeps .ink {
		color: var(--text-1);
	}
	.refused {
		padding: 14px var(--pad);
		border-top: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-1);
		background: var(--surface-panel);
	}
	.foot {
		display: flex;
		height: 68px;
		margin-top: 24px;
		border-top: var(--hairline);
	}
	.sfoot {
		height: 64px;
	}
	.create {
		flex: 2;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
	}
	.create .m {
		font-weight: 400;
		font-size: 12px;
	}
	.create.acc {
		flex: 1;
		justify-content: space-between;
		padding: 0 24px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.not {
		flex: 1;
		color: var(--text-2);
		font: 500 15px var(--font-mono);
	}
	@media (max-width: 599px) {
		.d {
			display: none;
		}
		.nudge {
			width: 48px;
		}
	}
</style>
