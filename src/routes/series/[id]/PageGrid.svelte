<script lang="ts">
	import { coverPlaceholder } from '$lib/library/cover';
	import {
		booksOf,
		entryProgress,
		extrasOf,
		type SeriesEntry,
		type SeriesPage
	} from '$lib/library/series';
	import { pageThumbSrc, readHref } from '$lib/library/links';
	import { rowAction, type DownloadState } from '$lib/library/downloads';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { longpress } from '$lib/actions/longpress';
	import { offline } from '$lib/offline.svelte';
	import { saveRequest, saves, type FailedSave } from '$lib/saves.svelte';
	import { lockPage } from '$lib/scroll-lock';
	import Band from '$lib/components/chrome/Band.svelte';
	import PageMenu from '$lib/components/content/PageMenu.svelte';
	import {
		bandFor,
		choiceOfBody,
		coverSaveKey,
		menuRows,
		type Automatic,
		type CoverBody,
		type CoverWas,
		type MenuRow
	} from '$lib/library/cover-menu';
	import { isChosen, type CoverChoice } from '$lib/library/cover-pick';
	import type { BookEditions } from '$lib/server/editions';
	import { baseToEdition } from '$lib/library/editions';
	import ExtrasList from './ExtrasList.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';

	/**
	 * A doujin reads as a book, so its contents are its pages rather than a
	 * chapter list of one. The page last opened carries the accent ring.
	 *
	 * Each page shows its thumbnail, made on the workstation on first ask
	 * (doc/COVERS.md, "Page thumbnails"), over the striped placeholder while it
	 * loads; only the cells on screen ask. Each page opens the reader there.
	 */
	let {
		series,
		book: only,
		cover,
		editions = null,
		downloads = null,
		readOnline = false
	}: {
		series: SeriesPage;
		book?: SeriesEntry | null;
		/** The series' chosen cover and what automatic gives: the page menu's rows. */
		cover: {
			chosen: CoverChoice | null;
			/** The books' own choices, by their entry. */
			own: Record<number, CoverChoice>;
			automatic: Automatic;
			files: number[];
		};
		/** A folded book (doc/EDITIONS.md): the grid is the opening edition's pages. */
		editions?: BookEditions | null;
		/** A book with no file: READ ONLINE and DOWNLOAD, its own. */
		downloads?: Map<number, DownloadState> | null;
		readOnline?: boolean;
	} = $props();

	const opening = $derived(
		editions && !only ? (editions.editions.find((e) => e.entryId === editions.opens) ?? null) : null
	);
	/**
	 * A one-book doujin shows its book; a book of a series is passed in. A
	 * hand-made extra beside the book is not the book, even when its row sorts
	 * first: the books are what the screen draws. A folded book shows the
	 * edition it opens in, at the book's place in it.
	 */
	const book = $derived.by(() => {
		const b = only ?? booksOf(series.entries)[0];
		if (!b || !opening || opening.base) return b;
		return {
			...b,
			id: opening.entryId,
			pageCount: opening.pages,
			coverPage: null,
			lastPosition:
				b.lastPosition === null ? null : baseToEdition(opening.rows, b.lastPosition).page
		};
	});
	/** Pages only the shown edition has: "29 · EN ONLY". */
	const onlyHere = $derived(new Set(opening?.only ?? []));
	const pages = $derived(book?.pageCount ?? 0);
	const current = $derived(book && book.readAt === null ? (entryProgress(book)?.page ?? 0) : 0);
	/**
	 * A book with no file offers READ ONLINE and DOWNLOAD, its own
	 * (doc/BOOKS.md). A folded book keeps the screen it had: its pages are the
	 * opening edition's, and a tap already opens the edition it means.
	 */
	const offered = $derived(!opening && book && !book.available ? book : null);
	const act = $derived(offered && downloads ? rowAction(downloads.get(offered.id)) : null);
	const countLabel = $derived(
		!book
			? '0'
			: opening
				? [
						num(pages),
						opening.code,
						book.readAt !== null
							? m.series_pages_read()
							: current > 0
								? m.series_pages_at({ page: num(current) })
								: ''
					]
						.filter(Boolean)
						.join(' · ')
				: book.readAt !== null
					? m.series_pages_count_read({ pages: num(pages) })
					: current > 0
						? m.series_pages_last_opened({ pages: num(pages), page: num(current) })
						: num(pages)
	);

	// ---- the page menu: long-press a cell ----------------------------------
	let menu = $state<{ page: number; rect: DOMRect } | null>(null);
	let band = $state<{ title: string; detail: string; undo: CoverBody } | null>(null);
	// The screen holds still under the open menu, as the reader's strip does:
	// its scrim takes every tap, and a wheel or a drag over it must not move
	// the grid out from under the ringed page (src/lib/scroll-lock.ts).
	$effect(() => {
		if (menu) return lockPage();
	});
	/**
	 * A choice made here, drawn at once, as the image reader draws its own
	 * (doc/WAITING.md, "Writes that fail"): the grid's COVER corner and the
	 * menu's rows read it before the workstation's answer. Each one goes when
	 * its save is stored (the reloaded data says the same) or is put back.
	 * A key absent is the workstation's; present, a `choice` of `null` is
	 * automatic. A
	 * book's choice is kept under the entry it was made for: the screen keeps
	 * this grid when `?book=` changes (an extra, another book), so another
	 * book must not wear it, and coming back draws it again while its save
	 * band is up. A book's choice and the series' are each wrapped, so a
	 * take-back finds its own choice by identity (raw, not a proxy of it) and
	 * never a later one: two choices of the same value, two BACK TO AUTOMATIC
	 * made from two entries whose saves both failed, are still two, and the
	 * first's PUT BACK leaves the second drawn.
	 */
	type Made = { choice: CoverChoice | null };
	let mine = $state.raw<{ books: Record<number, Made>; series?: Made }>({
		books: {}
	});
	const chosenOf = (v: CoverBody['book'] | CoverBody['series'], entry: number) => {
		const c = choiceOfBody(v, entry);
		return isChosen(c) ? c : null;
	};
	/** Draws `b` here; what it returns takes exactly that back, unless a later choice replaced it. */
	function applyLocal(b: CoverBody): () => void {
		const made: Made | null = 'book' in b ? { choice: chosenOf(b.book, b.entryId) } : null;
		const series: Made | null = 'series' in b ? { choice: chosenOf(b.series, b.entryId) } : null;
		mine = {
			books: made ? { ...mine.books, [b.entryId]: made } : mine.books,
			...(series ? { series } : mine.series ? { series: mine.series } : {})
		};
		return () => {
			const books = { ...mine.books };
			if (made && books[b.entryId] === made) delete books[b.entryId];
			const left: typeof mine = { books };
			if (mine.series && mine.series !== series) left.series = mine.series;
			mine = left;
		};
	}
	/** This book's own choice made here, if one is drawn: never another book's. */
	const ownMade = $derived(book ? mine.books[book.id] : undefined);
	const ownShown = $derived(ownMade ? ownMade.choice : cover.own?.[book?.id ?? -1]);
	/** The book's page cover as drawn: a kept picture is no page, automatic is none. */
	const coverPageShown = $derived(
		ownMade
			? ownMade.choice && !ownMade.choice.picture
				? ownMade.choice.page
				: null
			: (book?.coverPage ?? null)
	);
	const rows = $derived(
		menu && book
			? menuRows({
					kind: only ? 'book' : 'single',
					entry: book.id,
					page: menu.page,
					book: {
						coverPage: coverPageShown,
						hasFile: cover.files.includes(book.id),
						own: ownShown
					},
					series: mine.series ? { ...cover, chosen: mine.series.choice } : cover,
					labelOf: (id) => series.entries.find((e) => e.id === id)?.label ?? ''
				})
			: []
	);
	/**
	 * What was there, which puts it back; null when it wasn't saved. `queued`:
	 * it got no answer and waits on this device, to be sent when the
	 * workstation answers (doc/OFFLINE.md, "Saves on it").
	 */
	async function post(b: CoverBody): Promise<{ was: CoverWas | null; queued: boolean }> {
		const r = await saveRequest(
			coverSaveKey(b),
			resolve('/api/covers'),
			{ json: b },
			{
				hidden: series.hidden,
				reveal: page.data.reveal === true,
				incognito: page.data.incognito === true
			}
		);
		const was = r.saved === true ? ((r.body as { was?: CoverWas } | null)?.was ?? null) : null;
		return { was, queued: r.saved === 'queued' };
	}
	/**
	 * A cover save's band: RETRY and PUT BACK while it is not stored, or, once
	 * it waits on the device, RETRY sending now and its end letting go of the
	 * choice drawn here.
	 */
	function coverBand(
		b: CoverBody,
		words: Pick<FailedSave, 'what' | 'putBackLabel'>,
		takeBack: () => void,
		queued: boolean
	): FailedSave {
		const key = coverSaveKey(b);
		if (queued)
			return {
				...words,
				key,
				waits: true,
				retry: () => saves.sendNow(key),
				putBack: takeBack,
				done: takeBack
			};
		return {
			...words,
			key,
			retry: async () => {
				const again = await post(b);
				if (again.queued) {
					saves.fail(coverBand(b, words, takeBack, true));
					return false;
				}
				if (!again.was) return false;
				await invalidateAll();
				takeBack();
				return true;
			},
			putBack: takeBack
		};
	}
	async function choose(row: MenuRow) {
		const at = menu;
		if (!at || !book) return;
		const b: CoverBody = { entryId: book.id };
		if (row.target !== 'series') b.book = row.isThis ? null : at.page;
		if (row.target !== 'book') b.series = row.isThis ? null : { entry: book.id, page: at.page };
		const text = bandFor(row, at.page, only ? book.title || book.label : series.title);
		menu = null;
		// A newer choice makes the older one's band moot: no change of the
		// outbox's says its item was taken back, so nothing else lets it go.
		saves.clear(coverSaveKey(b));
		const takeBack = applyLocal(b);
		const { was, queued } = await post(b);
		if (was) {
			band = { ...text, undo: { entryId: b.entryId, ...was } };
			await invalidateAll();
			takeBack();
		} else
			// Not stored, or waiting on the device: the choice stays drawn, with
			// RETRY and PUT BACK (doc/WAITING.md).
			saves.fail(
				coverBand(
					b,
					{
						what:
							row.target === 'book'
								? m.series_pages_book_cover_not_saved()
								: row.target === 'series'
									? m.series_pages_series_cover_not_saved()
									: m.series_pages_cover_not_saved(),
						putBackLabel: m.save_put_back()
					},
					takeBack,
					queued
				)
			);
	}
	/**
	 * A hand-made extra beside the book: its pages are not this book's,
	 * so it is listed apart under the grid, where it stays reachable. No
	 * importer writes `matter` on a doujin (doc/BOOKS.md).
	 */
	const extras = $derived(extrasOf(series.entries));

	/**
	 * UNDO draws what was there at once, and says so when it is not stored, as
	 * the reader does: LEAVE IT keeps the choice the workstation still has.
	 */
	async function undoBand() {
		const u = band?.undo;
		band = null;
		if (!u) return;
		// UNDO stays up while a newer choice of the same cover waits: this press
		// takes that one back too, as a choice does.
		saves.clear(coverSaveKey(u));
		const takeBack = applyLocal(u);
		const { was, queued } = await post(u);
		if (was) {
			await invalidateAll();
			takeBack();
			return;
		}
		saves.fail(
			coverBand(
				u,
				{ what: m.series_pages_cover_not_put_back(), putBackLabel: m.series_pages_leave_it() },
				takeBack,
				queued
			)
		);
	}
</script>

<section class="list" aria-label={m.series_pages_label()}>
	<div class="head">
		<span>01 — {m.series_pages_head()}</span>
		<span>{countLabel}</span>
	</div>
	{#if band}
		<Band title={band.title} detail={band.detail} ondismiss={() => (band = null)}>
			{#snippet action()}
				<button type="button" onclick={undoBand}>{m.series_pages_undo()}</button>
			{/snippet}
		</Band>
	{/if}
	{#if offered && offline.online && (readOnline || act)}
		<div class="book-offer">
			{#if readOnline}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
				<a class="cell" href={readHref(offered.id)}>{m.series_pages_read_online()}</a>
			{/if}
			{#if act}
				<form method="POST" action="?/download" use:enhance>
					<input type="hidden" name="entry" value={offered.id} />
					<button type="submit" class="cell"
						>{act === 'retry' ? m.series_pages_retry() : m.series_pages_download()}</button
					>
				</form>
			{/if}
		</div>
	{/if}
	<ol class="grid">
		{#each { length: pages }, i (i)}
			{@const n = i + 1}
			<li
				class="page"
				class:current={n === current}
				style:background={coverPlaceholder((series.hue + n * 11) % 360)}
				aria-current={n === current ? 'page' : undefined}
				data-cell={i}
			>
				{#if coverPageShown === i}<span class="is-cover">{m.series_pages_cover()}</span>{/if}
				{#if book?.available}
					<img
						class="thumb"
						src={pageThumbSrc(book, i)}
						alt=""
						loading="lazy"
						decoding="async"
						draggable="false"
					/>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- readHref() resolves -->
					<a
						class="open"
						href={readHref(book.id, n)}
						aria-label={m.series_pages_read_from({ n: num(n) })}
						use:longpress={() => {
							// An edition's page isn't a cover the book can wear (doc/EDITIONS.md).
							if (opening && !opening.base) return;
							const cell = document.querySelector(`[data-cell="${i}"]`);
							if (cell) menu = { page: i, rect: cell.getBoundingClientRect() };
						}}
					></a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/if}
				<span class="n" class:only={onlyHere.has(n)}
					>{onlyHere.has(n)
						? m.series_pages_only({ n: num(n), code: opening?.code ?? '' })
						: num(n)}</span
				>
			</li>
		{/each}
	</ol>
	<ExtrasList entries={extras} />
</section>

{#if menu && book}
	<PageMenu
		page={menu.page}
		{pages}
		rect={menu.rect}
		{rows}
		offline={offline.serverOut || (!offline.online && !book.available)}
		readHref={readHref(book.id, menu.page + 1)}
		onchoose={choose}
		onclose={() => (menu = null)}
	/>
{/if}

<style>
	.open {
		position: absolute;
		inset: 0;
	}
	/* Over the stripes, which show until it arrives. Cut from the top, as a cover is. */
	.thumb {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}
	.list {
		display: flex;
		flex-direction: column;
		min-width: 0;
		--cols: 5;
	}
	@media (min-width: 1024px) {
		.list {
			--cols: 6;
		}
	}
	@media (max-width: 599px) {
		.list {
			--cols: 3;
		}
	}
	.head {
		position: sticky;
		top: var(--list-top, 0);
		z-index: 3;
		display: flex;
		align-items: center;
		gap: 14px;
		height: 52px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-page);
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
		white-space: nowrap;
	}
	/* The book's own offer: the house cells, equal halves at every width. */
	.book-offer {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		min-height: 52px;
		border-bottom: var(--hairline);
		background: var(--surface-page);
	}
	.book-offer form {
		display: flex;
	}
	.book-offer .cell {
		display: flex;
		flex: 1;
		align-items: center;
		justify-content: center;
		min-width: 0;
		padding: 0 14px;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
	}
	.book-offer > :last-child .cell,
	.book-offer > .cell:last-child {
		border-right: 0;
	}
	.grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
		gap: 1px;
		background: var(--line-1);
		border-bottom: var(--hairline);
	}
	/* A TV draws the list inside the body's 48px safe margin, open at both
	   ends without a frame of its own: framed, as EntryList's is there. The
	   grid's own bottom rule would lie on the frame's when it ends the list. */
	@media (pointer: none) and (min-width: 900px) {
		.list {
			border: var(--hairline);
		}
		.grid:last-child {
			border-bottom: 0;
		}
	}
	.page {
		position: relative;
		aspect-ratio: var(--cover-ratio);
	}
	.current {
		box-shadow: inset 0 0 0 3px var(--accent);
	}
	.n {
		position: absolute;
		left: 0;
		bottom: 0;
		padding: 4px 7px;
		background: var(--surface-page);
		color: var(--text-1);
		font: 500 12px var(--font-mono);
	}
	/* The page chosen as the book's cover. */
	.is-cover {
		position: absolute;
		left: 0;
		top: 0;
		z-index: 1;
		padding: 2px 5px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 12px/1 var(--font-mono);
		pointer-events: none;
	}
	.n.only {
		color: var(--accent);
	}
	.current .n {
		background: var(--accent);
		color: var(--on-accent);
	}
</style>
