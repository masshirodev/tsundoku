<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { dateWords } from '$lib/i18n/format';
	import { filesOf, notDone, notHere, opensOnce } from '$lib/web/words';
	import { takenOver } from '$lib/web/takeover';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import { coverSrc, readHref } from '$lib/library/links';
	import { count, unitLabel } from '$lib/library/labels';
	import { unitWord } from '$lib/i18n/kinds';
	import {
		kindVerb,
		nextPartWords,
		partWords,
		workPartMeta,
		type WorkEnd
	} from '$lib/library/works';
	import type { Kind } from '$lib/library/types';
	import { offline } from '$lib/offline.svelte';
	import { fileOpensOffline } from '$lib/library/downloads';
	import { kindFacts } from '$lib/library/kinds';
	import { downloadsHere, editionHere } from '$lib/web/room';
	import type { Mode } from '$lib/reader/reader';
	import { libraryCells } from '$lib/reader/library-row';
	import { deserialize, enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { backLink, returnLink, stepsBackTo } from '$lib/back';
	import type { ActionResult } from '@sveltejs/kit';
	import DeleteSheet from '../../series/[id]/DeleteSheet.svelte';
	import { HISTORY_GOES } from '$lib/library/dupes';
	import type { OtherCopy } from '$lib/server/dupes';

	/**
	 * The page after the last page (Index Reader, states endch, endseries and
	 * offline; the addendum's incogEnd). In paged modes the chapter boundary
	 * is a full page of its own, so crossing it is noticed; a tap or swipe
	 * forward carries on. At the end of what is available it is where the
	 * series is rated -- the block stays once the rating is set, showing what
	 * was chosen, so rating it does not empty the page the reader is on.
	 *
	 * A series in a Work offers the next part here (doc/WORKS.md, W6): the
	 * block is a tap, never a swipe, because a chapter boundary swipes on while
	 * the next series may read the other way and the rating is asked once.
	 */
	type Next = {
		name: string;
		title: string;
		pageCount: number;
		available: boolean;
		/** Read from its source (doc/READING-ONLINE.md): its pages aren't counted until asked for. */
		online?: boolean;
	};
	let {
		variant,
		entryName,
		position,
		kind,
		seriesTitle,
		next,
		nextCached = false,
		rating,
		favourite,
		ratingUnsaved = false,
		ratingWaits = false,
		favUnsaved = false,
		incognito,
		mode,
		lastPage,
		seriesHref,
		libraryHref,
		onrate,
		onfav,
		onback,
		words = 0,
		wordsHref = '',
		nextOcr = false,
		stale = null,
		moveHref = '',
		work = null,
		workHref = '',
		unit = '',
		inLibrary,
		seriesHidden,
		addHref = null,
		deleteAsk
	}: {
		/** chapter: next is readable; missing: next has no file; offline: no network; series: nothing next. */
		variant: 'chapter' | 'missing' | 'offline' | 'series';
		entryName: string;
		/** "41 OF 58", "DOUJIN · 1 OF 1". */
		position: string;
		kind: string;
		seriesTitle: string;
		next: Next | null;
		/** The next chapter is cached on the tablet (doc/OFFLINE.md). */
		nextCached?: boolean;
		rating: number;
		favourite: boolean;
		/**
		 * The rating is not stored: NOT SAVED, or, with `ratingWaits`, WAITING
		 * TO SEND while it waits on the device (doc/OFFLINE.md, "Saves on it").
		 */
		ratingUnsaved?: boolean;
		ratingWaits?: boolean;
		/** FAV is not stored (failed, or waiting on the device): drawn dashed, "not stored yet". */
		favUnsaved?: boolean;
		incognito: boolean;
		mode: Mode;
		/** "P. 22 OF 22" */
		lastPage: string;
		seriesHref: string;
		libraryHref: string;
		onrate: (n: number) => void;
		onfav: () => void;
		onback: () => void;
		/**
		 * Japanese: distinct words looked up in this chapter, and where to
		 * review them (Index Japanese 3a, endch). None, or incognito: no row.
		 */
		words?: number;
		wordsHref?: string;
		/** The next chapter has its text read already. */
		nextOcr?: boolean;
		/**
		 * An ongoing series whose source has added nothing for eight weeks
		 * (doc/MOVE.md; Migrate Calls, READER): the quiet source's name and when
		 * it last added something. Null: no line.
		 */
		stale?: { source: string; since: number } | null;
		/** Its MOVE page, for the ANOTHER SOURCE cell. */
		moveHref?: string;
		/** The Work this series is a part of, and what its end offers (doc/WORKS.md, W6). */
		work?: WorkEnd | null;
		/** The Work's own screen, for the block's WORK → and the foot's cell. */
		workHref?: string;
		/** "CH" for pages, "VOL" for a novel's volumes: the kicker adds the dot itself. */
		unit?: string;
		/**
		 * In the library, so the end offers DELETE (the series screen's own,
		 * confirmed first: doc/DELETING.md). False for a browsing record
		 * (doc/READING-ONLINE.md), whose end offers + ADD through `addHref`. Required,
		 * with no default: a reader that forgets it must fail `yarn run check`
		 * rather than quietly offer the wrong cell.
		 */
		inLibrary: boolean;
		/**
		 * The series is hidden, read here under `/reveal`: the row keeps
		 * UNHIDE (`?/hide on=0`) beside DELETE. Its own state, never this page's
		 * answer.
		 */
		seriesHidden: boolean;
		/** A browsing record's ADD: the source preview's own `?/add` action. */
		addHref?: string | null;
		/**
		 * What DELETE's confirmation says of this series: the series screen's
		 * entries line, and how many highlights it would leave orphaned.
		 * Required: a reader that forgets it fails `yarn run check` rather than
		 * asking with a blank sheet.
		 */
		deleteAsk: { entries: string; highlights: number; erases?: boolean };
	} = $props();

	const back = $derived(mode === 'rtl' ? '→' : '←');
	const nextTitle = $derived(next?.title ?? '');
	const staleDay = $derived(stale ? dateWords(stale.since) : '');
	/**
	 * The run is read at its last part (Work-EndStates 4): the page speaks for
	 * the Work, not the series. An earlier part of a read run falls through to
	 * the series' own end page, because "THE WORK IS READ · 1 OF 2" reads as its
	 * own contradiction; the foot still offers the Work.
	 */
	const runRead = $derived(variant === 'series' && work?.mode === 'read' && work.part === work.of);
	const started = $derived(work ? dateWords(work.createdAt, { day: false, year: true }) : '');
	/** The part's own chapter word: CH. for pages, VOL. for a novel's volumes. */
	const partUnit = (k: Kind) => unitWord(unitLabel(k));
	/** The next part's first chapter, if it can open at all. */
	const first = $derived(work?.next?.entry ?? null);
	/** The device keeps it: offline it still opens (doc/OFFLINE.md). */
	const firstCached = $derived(
		!!work?.next && !!first && (offline.entries[work.next.seriesId] ?? []).includes(first.id)
	);
	const firstHere = $derived(fileOpensOffline(first, __WEB_EDITION__));
	const offlineState = $derived(!!work?.next && !offline.online && !firstCached && !firstHere);
	/** Whether this edition keeps the next part's chapters (doc/DOWNLOADS.md, "Where each edition downloads"). */
	const keepsNext = $derived(
		!!work?.next && kindFacts(work.next.kind).sources.some((f) => downloadsHere(editionHere(), f))
	);
	const onlineOnly = $derived(!!first && !first.available && first.online && offline.online);
	const unreadable = $derived(!!first && !first.available && !first.online);
	const nextVerb = $derived(work?.next ? kindVerb(work.next.kind) : 'READ');
	/** The words beside the verb that follow the next part's kind too. */
	const nextWords = $derived(work?.next ? nextPartWords(work.next.kind) : null);
	/** Where START goes: the next part's first chapter, or its screen when there is none. */
	const startHref = $derived(
		first
			? readHref(first.id, 1)
			: work?.next
				? resolve('/series/[id]', { id: String(work.next.seriesId) })
				: ''
	);
	const downloads = $derived(work?.next ? downloadWords(work.next) : '');
	/** The meanwhile row's two lines, built once so no template whitespace splits them. */
	const meanwhileLine = $derived(
		work?.next ? `${work.next.title} · ${partUnit(work.next.kind)}. ${first?.number ?? 1}` : ''
	);
	/**
	 * The row says what a tap would do, and whether it can: the same three states
	 * the block has, because it is the same next part (a caught-up part whose
	 * next one has no file is not a download count but a NOT DOWNLOADED).
	 */
	const meanwhileNote = $derived(
		offlineState
			? m.reader_end_offline_not_cached()
			: onlineOnly
				? m.reader_end_not_downloaded_how({
						how: nextWords?.online(work?.next?.source ?? '') ?? ''
					})
				: unreadable
					? m.reader_end_not_downloaded_mark()
					: downloads
	);
	const meanwhileAction = $derived(
		offlineState
			? m.library_cont_not_cached()
			: unreadable
				? m.series_list_not_downloaded()
				: onlineOnly
					? m.reader_end_verb_online({ verb: nextVerb })
					: m.reader_end_start()
	);
	/** The unopenable row's name, which says why it cannot open. */
	const meanwhileLabel = $derived(
		work?.next
			? m.reader_end_next_in_why({
					work: work.name.toUpperCase(),
					why: offlineState ? m.library_cont_not_cached() : m.series_list_not_downloaded()
				})
			: ''
	);
	const meanwhileSub = $derived(
		work?.next
			? m.reader_end_meanwhile_sub({
					work: work.name.toUpperCase(),
					part: count(work.part + 1),
					n: count(work.next.entries),
					unit: partUnit(work.next.kind),
					note: meanwhileNote
				})
			: ''
	);
	const note = $derived(
		[
			m.reader_end_note_unrated(),
			m.reader_end_note_let_go(),
			...(work?.next ? [m.reader_end_note_tap({ title: work.next.title.toUpperCase() })] : [])
		].join(' · ')
	);
	/**
	 * The kicker names the series that ended when the Work carries on (Work-End:
	 * "END · THE BREAKER"), and keeps END · LAST AVAILABLE when nothing follows
	 * -- caught up on an ongoing part included (Work-EndStates 1).
	 */
	const namesSeries = $derived(
		variant === 'series' && (work?.mode === 'next' || work?.mode === 'read')
	);
	/**
	 * DOWNLOAD FIRST 10's answer: nothing asked yet, asking, queued, already
	 * queued (everything it would ask for is under way), or refused.
	 */
	let queue = $state<'idle' | 'asking' | 'queued' | 'already' | 'failed'>('idle');
	/** Done: a queue that took, or one already there; neither is pressed again. */
	const queueDone = $derived(queue === 'queued' || queue === 'already');
	// ---- the library row -------------------------------------------------
	// A record's ADD takes it in; a library series' DELETE is the series
	// screen's own action and its confirmation, and then the library: there is no
	// series left to stay on. ADD's band belongs to the screen that asked for it.
	// A refused form says so in the row rather than leaving a button that
	// looked like it did nothing.
	let adding = $state(false);
	let added = $state(false);
	let showing = $state(false);
	let unhidden = $state(false);
	let deleting = $state(false);
	/**
	 * DELETE's highlights line, as last counted: the load's until the sheet's
	 * own ask answers. A highlight made or deleted while reading is a fetch no
	 * load re-reads, so each opening asks again (`askHighlights`).
	 */
	let highlightsNow = $state<number | null>(null);
	const highlights = $derived(highlightsNow ?? deleteAsk.highlights);
	/** Another copy that may take this one's place, once the same ask answers. */
	let copy = $state<OtherCopy | null>(null);
	let highlightsAsk = 0;
	// A count belongs to the series it was asked for. Under a strip, and at a
	// novel's last volume, this page stays mounted while a link inside the app
	// opens another series: its count is let go, and an ask still out for the
	// last series is outdated, so its late answer is not taken. Keyed on
	// `seriesHref` (`/series/<id>` in both readers): one per series, where
	// `deleteAsk` is a new object at every load of the same series.
	$effect.pre(() => {
		void seriesHref;
		highlightsNow = null;
		copy = null;
		highlightsAsk++;
	});

	/**
	 * Counts the highlights the delete would leave, as the sheet opens. The
	 * sheet is drawn at once with the last count known, and the answer swaps
	 * in when it lands. Nothing waits on it, so it needs no bound: a fetch
	 * that fails (offline, a refusal, a body that is not an action's answer)
	 * leaves the last count, and DELETE itself cannot be sent then either. Only
	 * the latest opening's answer counts, so an earlier one landing late does
	 * not overwrite it.
	 */
	async function askHighlights() {
		const mine = ++highlightsAsk;
		const r = await fetch(`${location.pathname}?/deleteAsk`, {
			method: 'POST',
			body: new FormData(),
			headers: { 'x-sveltekit-action': 'true' }
		}).catch(() => null);
		try {
			const result = r?.ok ? deserialize(await r.text()) : null;
			const n = result?.type === 'success' ? Number(result.data?.highlights) : NaN;
			if (mine === highlightsAsk && Number.isInteger(n) && n >= 0) {
				highlightsNow = n;
				copy = (result?.type === 'success' && (result.data?.copy as OtherCopy | null)) || null;
			}
		} catch {
			// Not an action's answer: the last count stands.
		}
	}
	/** A refused row action's line, never the action's own words (`rowRefusal`). */
	let rowError = $state<string | null>(null);
	const cells = $derived(
		libraryCells({
			inLibrary,
			inWork: !!work,
			hasAddHref: !!addHref,
			seriesHidden,
			added,
			unhidden
		})
	);
	const cell = $derived(cells.cell);

	/**
	 * After DELETE, the library, as doc/DELETING.md says. Through `stepsBackTo`,
	 * as the series screen leaves a deleted series (it was the page opened
	 * from): from here the reader and the series it was reading are behind, and
	 * going back over them leaves neither in the way of ←. With no library in
	 * this session's trail it replaces the reader, so ← does not reopen a page
	 * whose series is gone.
	 */
	async function afterDelete(r: ActionResult) {
		if (r.type !== 'success') {
			deleting = false;
			rowError = rowRefusal(undefined, r);
			return;
		}
		deleting = false;
		const steps = stepsBackTo(new URL(libraryHref, location.href));
		if (steps) history.go(-steps);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page
		else await goto(libraryHref, { replaceState: true });
	}

	/**
	 * What a refused form says. The row says its own words, never the action's:
	 * an action's line is free to name a control this page also draws, so a
	 * locator for that control would find two elements. Both sentences hold none
	 * of COMMON's control words and none of this page's own cells (DELETE,
	 * UNHIDE, UNHIDDEN ✓, + ADD TO LIBRARY, IN LIBRARY ✓, START, WORK, FAV,
	 * DOWNLOAD FIRST 10, FORGET), so no locator for a row finds this line
	 * instead of its control. One word is shared: SERIES, in the card's own
	 * sentence and in ← SERIES and NOT QUEUED · TRY THE SERIES, so a bare SERIES
	 * substring locator would also find this line.
	 *
	 * `?/hide`'s `failure` is the one that gets its own sentence: that
	 * action has a single `fail`, the series having been taken into a Work since
	 * this page was drawn. Its `data` holds nothing but the sentence
	 * (`{ message }`, no code and no `stale`), and the words are the server's to
	 * reword, so what tells it from any other refusal is what it is and whose:
	 * a `failure`, answering that form. Anything else from that form is an
	 * `error`, and the other forms' failures mean something else.
	 */
	function rowRefusal(hide?: ActionResult, any: ActionResult | undefined = hide): string {
		// Lost with the tab that ran the server (takeover.ts): the write may have
		// been made, so it is not denied. The words are the edition's change, never
		// "DELETE NOT CONFIRMED", which would hold this page's DELETE.
		if (any?.type === 'failure' && takenOver(any.data)) return notDone(editionHere(), 'change');
		return hide?.type === 'failure' ? m.reader_end_series_changed() : m.reader_end_could_not_save();
	}
	const downloadCell = $derived(
		queue === 'queued'
			? m.reader_end_queued()
			: queue === 'already'
				? m.reader_end_already_queued()
				: queue === 'failed'
					? m.reader_end_not_queued()
					: (nextWords?.downloadFirst ?? '')
	);

	function downloadWords(p: NonNullable<WorkEnd['next']>): string {
		if (p.entries > 0 && p.downloaded >= p.entries) return m.reader_end_all_downloaded();
		if (p.downloaded > 0)
			return m.reader_end_some_downloaded({ done: count(p.downloaded), of: count(p.entries) });
		return m.reader_end_none_downloaded();
	}

	/**
	 * DOWNLOAD FIRST 10 of the next part, through its own series screen's
	 * action. An action called this way answers 200 even when it fails: the
	 * outcome is the body's `type`, so `r.ok` alone said QUEUED ✓ over an
	 * engine that was down. A success that queued nothing because
	 * everything it would ask for is already under way (a second press, or a
	 * press after a reload while the first chapter downloads) says ALREADY
	 * QUEUED, from the action's `already`. A success that queued nothing
	 * and found nothing under way (no chapter the source lists is left to
	 * fetch) is no queue: it and any failure say NOT QUEUED and leave the cell
	 * pressable, so a retry is a second press, and the series screen says why.
	 */
	async function downloadFirst() {
		const p = work?.next;
		if (!p || queue === 'asking' || queueDone) return;
		queue = 'asking';
		const body = new FormData();
		// The part's first ten, the same ten on every press: `next` would skip
		// the ones under way and queue ten more after a reload.
		body.set('which', 'first');
		const r = await fetch(`${resolve('/series/[id]', { id: String(p.seriesId) })}?/download`, {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		}).catch(() => null);
		let answer: 'queued' | 'already' | 'failed' = 'failed';
		try {
			const result = r?.ok ? deserialize(await r.text()) : null;
			const done =
				result?.type === 'success'
					? (result.data?.downloaded as { queued?: number; already?: number } | undefined)
					: undefined;
			if (Number(done?.queued) > 0) answer = 'queued';
			else if (Number(done?.already) > 0) answer = 'already';
		} catch {
			// A body that isn't an action's answer (a proxy's page, a cut connection) is no queue.
		}
		queue = answer;
	}
</script>

<div class="end" class:incognito data-end-page>
	{#if variant === 'offline'}
		<div class="offline">
			<span>{m.downloads_offline()}</span><span class="dim">{m.library_offline_detail()}</span>
		</div>
	{/if}

	<div class="body" class:series={variant === 'series'}>
		<div class="kicker">
			<span
				>{m.reader_end_kicker({
					what:
						variant === 'series'
							? namesSeries
								? seriesTitle.toUpperCase()
								: m.reader_end_last_available()
							: entryName
				})}</span
			>
			<span
				>{variant === 'series'
					? `${kind.toUpperCase()} · ${unit ? `${unit}. ` : ''}${position}`
					: position}</span
			>
		</div>
		<div class="rule"></div>

		{#if variant === 'series'}
			{#if runRead && work}
				<!-- The run is read (Work-EndStates 4): its name, what it held, and WORK → where START was. -->
				<div class="kicker">
					<span class="ink"
						>{work.partial
							? m.reader_end_work_read()
							: m.reader_end_work_read_of({ part: count(work.part), of: count(work.of) })}</span
					>
					<span>{m.reader_end_started({ when: started })}</span>
				</div>
			{/if}
			<div class="big">{runRead && work ? work.name : seriesTitle}</div>
			{#if runRead && work?.held}
				<div class="sub">{work.held}</div>
			{/if}
			{#if stale && moveHref}
				<!-- A quiet source isn't a broken one: one line and a way out, no band. -->
				<div class="stale">
					<span>{m.reader_end_stale({ source: stale.source.toUpperCase(), day: staleDay })}</span>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
					<a class="scell" href={moveHref} data-focus-mark="in">{m.series_panel_another_source()}</a
					>
				</div>
			{/if}
			{#if work?.mode === 'next' && work.next}
				<!-- NEXT IN THE WORK (Work-End): a tap, never a swipe, because a chapter
				     boundary swipes on and the next series may read the other way. -->
				<section class="nextw" aria-label={m.reader_end_next_aria()}>
					<div class="cvw">
						<span class="cv"
							><Cover
								src={coverSrc(work.next.seriesId, work.next.cover)}
								hue={work.next.hue}
							/></span
						>
					</div>
					<div class="col">
						<div class="info">
							<div class="k">
								{m.reader_end_next_in({
									work: work.name.toUpperCase(),
									where: partWords(work.part + 1, work.of, work.partial)
								})}
							</div>
							<div class="big m">{work.next.title}</div>
							{#if offlineState}
								<div class="sub">
									<span class="ink">{m.downloads_offline()}</span> · {m.library_cont_not_cached()}
								</div>
							{:else if onlineOnly}
								<div class="sub">
									<span class="ink">{m.reader_end_not_downloaded_mark()}</span> · {nextWords?.online(
										work.next.source
									)}
								</div>
							{:else if unreadable}
								<div class="sub"><span class="ink">{m.reader_end_not_downloaded_mark()}</span></div>
							{:else}
								<div class="sub">{workPartMeta(work.next, work.next.direction)}</div>
							{/if}
						</div>
						<div class="go">
							{#if offlineState || unreadable}
								<span class="acc dim" aria-disabled="true"
									>{m.reader_end_play({
										verb: nextVerb,
										unit: partUnit(work.next.kind),
										n: first?.number ?? 1
									})}<span class="m"
										>{offlineState
											? m.library_cont_not_cached()
											: m.series_list_not_downloaded()}</span
									></span
								>
							{:else}
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
								<a class="acc" href={startHref} data-focus-mark="in"
									>{(onlineOnly ? m.reader_end_play_online : m.reader_end_play)({
										verb: nextVerb,
										unit: partUnit(work.next.kind),
										n: first?.number ?? 1
									})}<span class="m"
										>{onlineOnly
											? nextWords?.streamed
											: m.reader_end_opens_at({
													unit: partUnit(work.next.kind),
													n: first?.number ?? 1
												})}</span
									></a
								>
							{/if}
							{#if keepsNext && (unreadable || onlineOnly)}
								<button
									type="button"
									class="dl"
									disabled={queueDone || queue === 'asking'}
									onclick={downloadFirst}>{downloadCell}</button
								>
							{/if}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
							<a href={workHref} data-focus-mark="in">{m.reader_end_work_go()}</a>
						</div>
					</div>
				</section>
			{:else if work?.mode === 'meanwhile' && work.next}
				<!-- Caught up on an ongoing part (Work-EndStates 1): a row, not a block.
				     A next part that cannot open says so rather than offering a cell
				     that lands on the reader's IS NOT DOWNLOADED page. It is a group
				     named for why, so a screen reader hears it as one thing,
				     and its one stop is the block's own DOWNLOAD FIRST 10: offline
				     there is nothing to queue, so offline it has none, and neither
				     has an edition that keeps nothing of the part's source. -->
				{#if offlineState || unreadable}
					<!-- aria-disabled reaches what a group holds, so only the row with no cell says it. -->
					<div
						class="wrow dim"
						role="group"
						aria-disabled={offlineState || !keepsNext ? 'true' : undefined}
						aria-label={meanwhileLabel}
					>
						<span class="wl">{m.reader_end_meanwhile()}</span>
						<span class="wn">{meanwhileLine}<span class="b">{meanwhileSub}</span></span>
						{#if offlineState || !keepsNext}
							<span class="wr">{meanwhileAction}</span>
						{:else}
							<button
								type="button"
								class="wr dl"
								data-focus-mark="in"
								disabled={queueDone || queue === 'asking'}
								onclick={downloadFirst}>{downloadCell}</button
							>
						{/if}
					</div>
				{:else}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
					<a class="wrow" href={startHref} data-focus-mark="in">
						<span class="wl">{m.reader_end_meanwhile()}</span>
						<span class="wn">{meanwhileLine}<span class="b">{meanwhileSub}</span></span>
						<span class="wr">{meanwhileAction}</span>
					</a>
				{/if}
			{:else if runRead && work}
				<!-- The run is read: WORK → in place of START (Work-EndStates 4). -->
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
				<a class="wrow" href={workHref} data-focus-mark="in">
					<span class="wl">{m.library_group_work()}</span>
					<span class="wn"
						>{m.reader_end_run_from_one()}<span class="b">{m.reader_end_add_series_if_grows()}</span
						></span
					>
					<span class="wr">{m.reader_end_work_go()}</span>
				</a>
			{/if}
			<div class="rate-block">
				<!-- Ratings out of 10 1d: the blocky slider; it saves when the finger lifts. -->
				<RatingSlider
					value={rating}
					height={72}
					phoneHeight={72}
					pad={0}
					phonePad={0}
					phoneLabelWidth={72}
					borderTop={false}
					unsaved={ratingUnsaved}
					waits={ratingWaits}
					onchange={onrate}
				/>
				<div class="rrow">
					<div class="rlabel">{m.dupes_fav()}</div>
					<button
						type="button"
						class="switch"
						role="switch"
						aria-checked={favourite}
						onclick={onfav}
					>
						<span class="track" class:on={favourite} class:waits={favUnsaved}
							><span class="knob"></span></span
						>
						<span>{favourite ? m.settings_on() : m.settings_off()}</span>
					</button>
				</div>
			</div>
			{#if rating === 0}<div class="note">{note}</div>{/if}
			{#if cell === 'delete' || cells.unhide}
				<div class="lib">
					{#if cells.unhide}
						<form
							method="POST"
							action="{seriesHref}?/hide"
							use:enhance={() => {
								showing = true;
								rowError = null;
								return async ({ result }) => {
									showing = false;
									if (result.type === 'success' || result.type === 'redirect') unhidden = true;
									else if (result.type === 'failure' || result.type === 'error')
										rowError = rowRefusal(result);
								};
							}}
						>
							<input type="hidden" name="on" value="0" />
							<button
								type="submit"
								disabled={showing || cells.unhide === 'unhidden'}
								data-focus-mark="in"
								>{cells.unhide === 'unhidden'
									? m.reader_end_unhidden()
									: showing
										? m.reader_end_showing()
										: m.library_bar_unhide()}</button
							>
						</form>
					{/if}
					{#if cell === 'delete'}
						<button
							type="button"
							class="del"
							data-focus-mark="in"
							onclick={() => {
								rowError = null;
								deleting = true;
								void askHighlights();
							}}>{m.library_bar_delete()}</button
						>
					{/if}
				</div>
			{:else if (cell === 'add' || cell === 'added') && addHref}
				<div class="lib">
					<form
						method="POST"
						action={addHref}
						use:enhance={() => {
							adding = true;
							rowError = null;
							return async ({ result }) => {
								adding = false;
								if (result.type === 'redirect' || result.type === 'success') added = true;
								else if (result.type === 'failure' || result.type === 'error')
									rowError = rowRefusal(undefined, result);
							};
						}}
					>
						<button type="submit" disabled={adding || cell === 'added'} data-focus-mark="in"
							>{cell === 'added'
								? m.reader_end_in_library()
								: adding
									? m.downloads_preview_adding()
									: m.opds_add_to_library()}</button
						>
					</form>
				</div>
			{/if}
			{#if rowError}<div class="lib-err" role="alert">{rowError}</div>{/if}
		{:else if next}
			<div class="next">
				<div class="kicker-2">{m.reader_end_next()}</div>
				<div class="big" class:faded={variant !== 'chapter'}>{nextTitle}</div>
				<div class="sub">
					{#if variant === 'chapter' && next.online}
						{m.reader_end_online_from_source()}
					{:else if variant === 'chapter'}
						{m.series_panel_pages({ count: next.pageCount, n: count(next.pageCount) })}{nextCached
							? ` · ${m.reader_end_cached()}`
							: ''}{nextOcr ? ` · ${m.reader_end_ocr()}` : ''}
					{:else if variant === 'missing'}
						{m.reader_end_not_downloaded_mark()}
					{:else if next.online}
						{m.series_list_online_only()}
					{:else}
						{m.reader_end_not_cached_mark()}
					{/if}
				</div>
			</div>
			{#if words > 0 && !incognito}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
				<a class="words" href={wordsHref}>
					<span class="wl">{m.series_panel_words()}</span>
					<span class="wn"
						>{m.reader_end_looked_up({ count: words, n: count(words), entry: entryName })}</span
					>
					<span class="wr">{m.library_review()}</span>
				</a>
			{/if}
			{#if variant === 'chapter'}
				<div class="go">
					{mode === 'rtl' ? m.reader_end_continue_rtl() : m.reader_end_continue()}
				</div>
			{:else if variant === 'missing'}
				<p class="why">
					{notHere(editionHere(), nextTitle)}
				</p>
			{:else}
				<p class="why">{opensOnce(editionHere(), nextTitle)}</p>
			{/if}
		{/if}

		{#if incognito}
			<div class="incog">
				<div class="it">{m.nav_incognito_title()}</div>
				<div class="id">
					{m.reader_end_incognito_body({
						name: `${entryName.charAt(0)}${entryName.slice(1).toLowerCase()}`
					})}
				</div>
			</div>
		{/if}
	</div>

	<div data-end-sheet>
		<DeleteSheet
			open={deleting}
			title={m.series_page_delete_title({ title: seriesTitle.toUpperCase() })}
			lines={[
				deleteAsk.entries,
				// As on the series screen: a file in the reader's own folder stays, and nothing is said of it.
				...(editionHere() === 'self' || deleteAsk.erases ? [filesOf(editionHere(), true)] : []),
				HISTORY_GOES,
				m.series_page_no_return()
			]}
			confirm={m.library_bar_delete()}
			action="{seriesHref}?/delete"
			fields={{}}
			{highlights}
			{copy}
			why={m.library_delete_highlights_stay()}
			onclose={() => (deleting = false)}
			ondone={afterDelete}
		/>
	</div>

	<div class="foot">
		<!-- eslint-disable svelte/no-navigation-without-resolve -- both hrefs are resolved by the page -->
		<a class="fcell" href={seriesHref} use:backLink={{ back: m.name_back() }} data-focus-mark="in"
			>← <span data-back-word>{m.links_back_series()}</span></a
		>
		<span class="spacer"></span>
		{#if variant === 'series' && work}
			<a class="fcell right" href={workHref} use:returnLink data-focus-mark="in"
				>{m.reader_end_foot_work({ work: work.name.toUpperCase() })}</a
			>
		{/if}
		{#if variant === 'chapter'}
			<button type="button" class="fcell right dim" data-focus-mark="in" onclick={onback}
				>{mode === 'rtl'
					? m.reader_end_back_rtl({ page: lastPage, arrow: back })
					: m.reader_end_back({ page: lastPage, arrow: back })}</button
			>
		{:else}
			<a class="fcell right" href={libraryHref} use:returnLink data-focus-mark="in"
				>{m.name_library()}</a
			>
		{/if}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</div>
</div>

<style>
	.end {
		position: relative;
		width: 100vw;
		height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
	}
	.end.incognito::before {
		content: '';
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		border-top: 2px dashed var(--text-2);
	}
	.offline {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 48px;
		flex-shrink: 0;
		padding: 0 24px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: 500 14px var(--font-mono);
	}
	.dim {
		color: var(--text-2);
	}
	.body {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 40px;
		padding: 0 64px;
		min-height: 0;
	}
	.body.series {
		gap: 36px;
	}
	.kicker,
	.kicker-2 {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.rule {
		height: 1px;
		background: var(--line-1);
	}
	.next {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.big {
		font: 500 44px/50.6px var(--font-sans);
		text-wrap: pretty;
	}
	.big.faded {
		opacity: 0.4;
	}
	.sub {
		font: 400 15px var(--font-mono);
		color: var(--text-2);
	}
	/* A row on the boundary page, not a prompt. */
	.words {
		display: flex;
		align-items: stretch;
		height: 72px;
		border-top: var(--hairline);
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.wl {
		display: flex;
		align-items: center;
		width: 120px;
		flex-shrink: 0;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.wn {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 15px var(--font-mono);
	}
	.wr {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
	}
	.words:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* A quiet source (doc/MOVE.md): the line and its cell, on the page's own rule. */
	.stale {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		/* Inside the page's padding: a block, closed on all four sides. */
		border: var(--hairline);
	}
	.stale span {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.scell {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-left: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	.scell:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.go {
		font: 500 16px var(--font-mono);
		color: var(--accent);
	}
	/* NEXT IN THE WORK (Work-End, Work-EndStates 1, 2 and 4) ------------------ */
	.ink {
		color: var(--text-1);
	}
	.big.m {
		font-size: 32px;
		line-height: 38px;
	}
	.nextw {
		display: flex;
		border: var(--hairline);
	}
	.nextw .cvw {
		padding: 20px;
		border-right: var(--hairline);
	}
	.nextw .cv {
		display: block;
		width: 112px;
	}
	.nextw .col {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.nextw .info {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 12px;
		padding: 20px 24px;
	}
	.nextw .info .k {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.nextw .go {
		display: flex;
		align-items: stretch;
		height: 72px;
		border-top: var(--hairline);
		font: inherit;
		color: var(--text-1);
	}
	.nextw .go > * {
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		border-left: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		background: transparent;
		border-top: 0;
		border-right: 0;
		border-bottom: 0;
		cursor: pointer;
	}
	.nextw .go > .acc {
		flex: 1;
		justify-content: space-between;
		background: var(--accent);
		color: var(--on-accent);
		border-left: 0;
	}
	.nextw .go > .acc .m {
		font-weight: 400;
		font-size: 13px;
	}
	.nextw .go > .dim {
		color: var(--text-2);
		background: transparent;
		cursor: default;
	}
	.nextw .go > .dl {
		font-size: 13px;
	}
	.wrow {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.wrow .wl {
		width: 120px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 20px;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.wrow .wn {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 8px 18px;
		font: 500 15px var(--font-mono);
	}
	.wrow .wn .b {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.wrow .wr {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
	}
	.wrow:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* A row that cannot open (no file, or offline and not cached): dimmed, and not a cell. */
	.wrow.dim {
		color: var(--text-2);
	}
	.wrow.dim .wr {
		color: var(--text-2);
	}
	/* The unopenable row's one cell: live ink in a dimmed row, as the block's is. */
	.wrow.dim .wr.dl {
		border: 0;
		border-left: var(--hairline);
		background: transparent;
		color: var(--text-1);
		font-size: 13px;
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.wrow.dim .wr.dl:disabled {
		cursor: default;
	}
	.why {
		margin: 0;
		max-width: 520px;
		font: var(--type-body);
		color: var(--text-2);
	}
	.rate-block {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	/* The library row: ADD for a record, DELETE for a series, UNHIDE beside it for a hidden one. */
	.lib {
		display: flex;
		border: var(--hairline);
	}
	.lib form {
		flex: 1;
		display: flex;
	}
	.lib button {
		flex: 1;
		min-height: 56px;
		padding: 0 20px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-align: left;
		color: var(--text-2);
	}
	.lib button:disabled {
		cursor: default;
	}
	.lib form + .del {
		border-left: var(--hairline);
	}
	/* A refused row action's own words: under the row, never in place of
	   it, so the cell that was pressed is still there for a second try. */
	.lib-err {
		display: flex;
		align-items: center;
		min-height: 40px;
		padding: 0 20px;
		border: var(--hairline);
		border-top: 0;
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.rrow {
		display: flex;
		align-items: stretch;
		height: 72px;
		border-bottom: var(--hairline);
	}
	.rlabel {
		display: flex;
		align-items: center;
		width: 120px;
		flex-shrink: 0;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	button {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	.switch {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 18px;
		font: 500 15px var(--font-mono);
	}
	.track {
		position: relative;
		width: 44px;
		height: 24px;
		border: 1px solid var(--line-2);
	}
	.knob {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		background: var(--text-2);
	}
	.track.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	.track.on .knob {
		left: 22px;
		background: var(--on-accent);
	}
	/* Not stored yet (waiting on the device, or failed): dashed, as the shelf
	   chips (src/lib/styles/waiting.css). */
	.track.waits {
		border-style: var(--waiting-dash);
	}
	/* On, the track's border is its fill: the line goes just outside it. */
	.track.on.waits {
		outline: var(--waiting-line);
		outline-offset: var(--waiting-outside);
	}
	.note {
		font: 400 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.incog {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 18px 20px;
		border: 1px dashed var(--line-2);
	}
	.it {
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.id {
		font: 400 16px/24px var(--font-sans);
		color: var(--text-2);
	}
	.foot {
		display: flex;
		height: 64px;
		flex-shrink: 0;
		border-top: var(--hairline);
	}
	.fcell {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
	}
	.fcell.right {
		border-right: 0;
		border-left: var(--hairline);
	}
	.fcell.dim {
		color: var(--text-2);
	}
	.spacer {
		flex: 1;
	}
	@media (max-width: 599px) {
		/* The board's one phone gap (wk.css .phone .end .body), the ended
		   series' page too: `.body.series` outranks a bare `.body`. */
		.body,
		.body.series {
			padding: 0 20px;
			gap: 22px;
		}
		.big {
			font-size: 28px;
			line-height: 34px;
		}
		.big.m {
			font-size: 20px;
			line-height: 26px;
		}
		.nextw .cvw {
			padding: 14px;
		}
		.nextw .cv {
			width: 64px;
		}
		.nextw .info {
			padding: 14px 16px;
			gap: 8px;
		}
		/* The block's row on a phone: beside a 64px cover the column is
		   about 270px, and its one-line cells (START, DOWNLOAD FIRST 10 EPISODES
		   or NOT QUEUED · TRY THE SERIES, WORK →) are over twice that. So the
		   row leaves the column and spans the block under the cover, as
		   the design draws the phone's START under it, and wraps: START on a
		   line of its own (its note under it where the line is short), the
		   other cells sharing the next. Every cell stays a 64px stop. */
		.nextw {
			flex-wrap: wrap;
		}
		.nextw .col {
			display: contents;
		}
		.nextw .info {
			flex: 1;
			min-width: 0;
		}
		.nextw .go {
			flex-basis: 100%;
			flex-wrap: wrap;
			height: auto;
		}
		.nextw .go > * {
			min-height: 64px;
			padding: 0 16px;
			font-size: 14px;
			flex: 1;
			justify-content: center;
			border-top: var(--hairline);
		}
		.nextw .go > .acc {
			flex-basis: 100%;
			flex-wrap: wrap;
			justify-content: space-between;
			align-content: center;
			column-gap: 12px;
			border-top: 0;
		}
		.nextw .go > .acc + * {
			border-left: 0;
		}
		/* MEANWHILE, the row's one word, whole: 72px cut it by 12. */
		.wrow .wl {
			width: 84px;
			padding-left: 12px;
			font-size: 12px;
			letter-spacing: 0.02em;
		}
		/* The row's one cell can say NOT QUEUED · TRY THE SERIES: on a phone it
		   wraps to two lines rather than squeezing the row's words to nothing. */
		.wrow .wr {
			padding: 0 16px;
			font-size: 13px;
			white-space: normal;
			max-width: 132px;
		}
		.fcell {
			padding: 0 16px;
			font-size: 13px;
		}
		.rlabel {
			width: 72px;
		}
	}
</style>
