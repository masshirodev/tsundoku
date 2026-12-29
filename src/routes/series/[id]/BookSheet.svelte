<script lang="ts">
	import { fileMeta } from '$lib/library/series';
	import { enhance } from '$app/forms';
	import { settleReplacing } from '$lib/back';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import { hueFor } from '$lib/library/cover';
	import {
		booksOf,
		entryProgress,
		type SeriesEntry,
		type SeriesPage,
		type SeriesTag
	} from '$lib/library/series';
	import { readHref } from '$lib/library/links';
	import { m } from '$lib/paraglide/messages';
	import { num, upper } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { navigating, page as app } from '$app/state';
	import { resolve } from '$app/paths';
	import { formFields, formSave, saveKeys, saves, stillShown, tagsShown } from '$lib/saves.svelte';
	import { refreshUnlessLeaving } from '$lib/refresh';

	/**
	 * A book's sheet inside a series of books: the library's sheet scoped to
	 * the book. Its own rating and FAV, and a SERIES row with MOVE TO… and TAKE
	 * OUT. TAKE OUT makes it a single again, keeping its rating, FAV, tags and
	 * page; the series screen then offers UNDO.
	 *
	 * The rating and FAV are the reader's for this book too (`book-rating:`,
	 * `book-fav:`; doc/OFFLINE.md, "Saves on it"): on the self-hosted app one
	 * that got no answer waits on the device, drawn over the stored value,
	 * dashed, whichever of the two set it.
	 */
	let {
		series,
		book,
		others,
		onclose,
		onpages,
		ondelete,
		ontags
	}: {
		series: SeriesPage;
		book: SeriesEntry | null;
		others: { id: number; title: string; books: number }[];
		onclose: () => void;
		onpages: (book: SeriesEntry) => void;
		/** DELETE: the page asks first (doc/DELETING.md). */
		ondelete?: (book: SeriesEntry) => void;
		/** TAGS: the book's own tags, in the shelves-and-tags sheet's book mode. */
		ontags?: (book: SeriesEntry) => void;
	} = $props();

	const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
	/**
	 * A book's tags as the server sorts them (`ORDER BY t.namespace, t.value
	 * COLLATE NOCASE`, src/lib/server/series.ts): NOCASE folds ASCII's letters
	 * only, as library-file's `noCase` does.
	 */
	const serverOrder = (a: SeriesTag, b: SeriesTag) =>
		compare(a.namespace, b.namespace) ||
		compare(
			a.value.replace(/[A-Z]/g, (c) => c.toLowerCase()),
			b.value.replace(/[A-Z]/g, (c) => c.toLowerCase())
		);

	let moving = $state(false);
	/** The books alone: an extra beside them is not numbered as one. */
	const books = $derived(booksOf(series.entries));
	const index = $derived(book ? books.findIndex((e) => e.id === book.id) : -1);
	const page = $derived(book ? entryProgress(book)?.page : undefined);
	/**
	 * The circle, artist and author lines, as TAGS draws the book's tags
	 * (`tagsShown`): less one whose removal waits on the device, and one whose
	 * add waits drawn marked. In the server's order, not with the waiting ones
	 * put last, so an add sits where it will once stored, and the two lines
	 * drawn are the same two whether it was sent or not.
	 */
	const people = $derived(
		book
			? tagsShown(series.id, book.id, book.tags)
					.filter((t) => ['circle', 'artist', 'author'].includes(t.namespace))
					.sort(serverOrder)
			: []
	);

	$effect(() => {
		if (!book) moving = false;
	});

	/**
	 * The server's refusal of this book's rating or FAV, said in the sheet under
	 * the row that was tapped. The series screen's band says it too, but at the
	 * top of the page, under the sheet's scrim, out of the reader's sight. Taken
	 * back at the next tap, and when the sheet shows another book or closes.
	 */
	let refused = $state('');
	const shownId = $derived(book?.id ?? null);
	$effect(() => {
		void shownId;
		refused = '';
	});

	/**
	 * A refusal answered with no re-read (`update` reads the page again only on
	 * success), so the book that moved away is still in Books: read it once the
	 * sheet is closed, never while its line is up.
	 */
	function closing() {
		const stale = refused !== '';
		onclose();
		if (stale) void refreshUnlessLeaving();
	}

	const ratingKey = $derived(book ? saveKeys.bookRating(series.id, book.id) : '');
	const favKey = $derived(book ? saveKeys.bookFav(series.id, book.id) : '');
	const ratingWaiting = $derived(saves.waitingValue(ratingKey));
	const favWaiting = $derived(saves.waitingValue(favKey));
	/** The value drawn: a waiting one over the stored one, so a second tap sends the next, not the same. */
	const rating = $derived(ratingWaiting ? Number(ratingWaiting.rating) : (book?.rating ?? 0));
	const favourite = $derived(favWaiting ? favWaiting.on === '1' : (book?.favourite ?? false));

	/**
	 * A press of the book's rating or FAV ([key] of the series and book),
	 * settled before `update`, which would put the error page up for a POST
	 * nobody answered: one that waits on the device skips it, and the sheet
	 * draws the waiting value. Who may leave it waiting is taken at the press.
	 * A refusal with words of its own is said in the sheet, if it still shows
	 * the book pressed.
	 */
	const saving =
		(key: (series: number, entry: number) => string, action: string): SubmitFunction =>
		({ formData, controller }) => {
			if (!book) return;
			refused = '';
			const pressed = book.id;
			const fields = formFields(formData);
			const url = `${resolve('/series/[id]', { id: String(series.id) })}?/${action}`;
			const facts = {
				hidden: series.hidden,
				reveal: app.data.reveal === true,
				incognito: app.data.incognito === true
			};
			const settle = formSave(key(series.id, book.id), controller);
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				if ((await settle(result, url, fields, facts)) === 'queued') return;
				// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
				if (!shown()) return;
				const said = result.type === 'failure' ? result.data?.message : undefined;
				if (typeof said === 'string' && book?.id === pressed) {
					refused = `${upper(said)} · ${m.refused_nothing()}`;
				}
				await update();
			};
		};
	const rated = saving(saveKeys.bookRating, 'bookRate');
	const favoured = saving(saveKeys.bookFav, 'bookFavourite');

	const close: SubmitFunction = () => async (input) => {
		// Taking out or moving the last book redirects away from a series that's gone.
		await settleReplacing(input);
		onclose();
	};
</script>

<Sheet open={book !== null} onclose={closing} label={book?.title ?? m.series_book_label()}>
	{#if book}
		<div class="head">
			<Cover hue={hueFor(book.title || series.title)} width={96} height={139} />
			<div class="text">
				<h2>{book.title}</h2>
				<div class="meta">
					{m.series_book_meta({
						kind: kindName('doujin'),
						i: num(index + 1),
						of: num(books.length),
						pages: num(book.pageCount)
					})}{page
						? ` · ${m.series_book_page({ page: num(page) })}`
						: book.readAt !== null
							? ` · ${m.series_book_read()}`
							: ''}
				</div>
				{#each people.slice(0, 2) as p (p.namespace + p.value)}
					<div class="meta person" class:waits={p.waits}>{p.namespace} · {p.value}</div>
				{/each}
			</div>
		</div>

		<div class="rating-row">
			<!-- Ratings out of 10 1c: the book's own rating, the halves submit buttons. -->
			<form method="POST" action="?/bookRate" use:enhance={rated} class="rate-form">
				<input type="hidden" name="entry" value={book.id} />
				<RatingSlider
					value={rating}
					unsaved={saves.unsaved(ratingKey)}
					waits={saves.waits(ratingKey)}
					name="rating"
					height={63}
					phoneHeight={63}
					borderTop={false}
					borderBottom={false}
					fontSize={15}
				/>
			</form>
			<form method="POST" action="?/bookFavourite" use:enhance={favoured} class="fav-form">
				<input type="hidden" name="entry" value={book.id} />
				<input type="hidden" name="on" value={favourite ? '0' : '1'} />
				<button
					type="submit"
					class="fav"
					class:on={favourite}
					class:waits={saves.unsaved(favKey)}
					aria-pressed={favourite}
				>
					{favourite ? m.series_book_fav_on() : m.series_book_fav()}
				</button>
			</form>
		</div>
		{#if refused}
			<div class="msg" aria-live="polite">{refused}</div>
		{/if}

		<div class="series-row">
			<div class="label">{m.series_book_series()}</div>
			<div class="series-name">
				{series.title}<span>{m.series_book_of({ i: num(index + 1), of: num(books.length) })}</span>
			</div>
			<button
				type="button"
				class="cellbtn"
				disabled={others.length === 0}
				onclick={() => (moving = !moving)}>{m.series_book_move_to()}</button
			>
			<form method="POST" action="?/takeOut" use:enhance={close} class="take">
				<input type="hidden" name="entry" value={book.id} />
				<button type="submit" class="cellbtn inverse">{m.series_book_take_out()}</button>
			</form>
		</div>

		<!-- This book's files, and deleting it: a duplicate is the usual reason. -->
		<div class="series-row">
			<div class="label">{m.series_book_files()}</div>
			<div class="series-name">{fileMeta([book])}</div>
			<button type="button" class="cellbtn" onclick={() => book && ondelete?.(book)}
				>{m.series_book_delete()}</button
			>
		</div>

		{#if moving}
			<ul class="targets">
				{#each others as o (o.id)}
					<li>
						<form method="POST" action="?/move" use:enhance={close}>
							<input type="hidden" name="entry" value={book.id} />
							<input type="hidden" name="to" value={o.id} />
							<button type="submit"
								><span>{o.title}</span><span class="dim"
									>{m.series_book_books({ count: o.books, n: num(o.books) })}</span
								></button
							>
						</form>
					</li>
				{/each}
			</ul>
		{:else}
			<div class="note">
				<span>{m.series_book_take_out_note()}</span>
				<span>{m.series_book_undo_after()}</span>
			</div>
		{/if}

		<div class="actions">
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
			<a class="primary" href={readHref(book.id)}
				>▶ {page ? m.series_book_page({ page: num(page) }) : m.series_book_read_word()}</a
			>
			<button type="button" onclick={() => onpages(book)}>{m.series_book_pages()}</button>
			<button type="button" onclick={() => ontags?.(book)}>{m.series_book_tags()}</button>
		</div>
	{/if}
</Sheet>

<style>
	.head {
		display: flex;
		gap: 20px;
		padding: 24px var(--pad);
		border-bottom: var(--hairline);
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	h2 {
		margin: 0;
		font: var(--type-title);
		text-wrap: pretty;
	}
	.meta {
		font: 400 14px var(--font-mono);
		color: var(--text-2);
	}
	/* A tag whose add waits on the device: not stored yet, underlined with
	   the waiting dash, as the series screen's TAGS line draws one. */
	.person.waits {
		text-decoration: underline;
		text-underline-offset: 4px;
		text-decoration-style: var(--waiting-dash);
		text-decoration-color: var(--waiting-ink);
	}
	.label {
		display: flex;
		align-items: center;
		width: 120px;
		flex-shrink: 0;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		border-right: var(--hairline);
	}
	.rating-row,
	.series-row {
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.msg {
		padding: 8px var(--pad);
		border-bottom: var(--hairline);
		font: var(--type-meta);
		color: var(--text-2);
	}
	.rate-form {
		flex: 1;
		min-width: 0;
	}
	button {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	button:disabled {
		cursor: default;
	}
	.fav.on {
		background: var(--accent);
		color: var(--on-accent);
	}
	/* Not stored yet (waiting on the device, or failed): the waiting line
	   inside the cell (src/lib/styles/waiting.css). */
	.fav.waits {
		outline: var(--waiting-line);
		outline-offset: var(--waiting-in-cell);
	}
	.fav.on.waits {
		outline-color: var(--on-accent);
	}
	.fav-form,
	.take {
		display: flex;
	}
	.fav {
		width: 96px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.series-name {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 18px;
		font: 500 15px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
	}
	.series-name span {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.cellbtn {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
	}
	.cellbtn:disabled {
		opacity: 0.4;
	}
	.cellbtn.inverse {
		background: var(--surface-inverse);
		color: var(--text-inverse);
		border-left: 0;
	}
	.note {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 14px var(--pad);
		border-bottom: var(--hairline);
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.targets {
		list-style: none;
		margin: 0;
		padding: 0;
		border-bottom: var(--hairline);
	}
	.targets button {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 52px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 500 15px var(--font-sans);
		text-align: left;
	}
	.targets li:last-child button {
		border-bottom: 0;
	}
	.dim {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.actions {
		display: flex;
		height: 68px;
	}
	.actions button {
		flex: 1;
		border-right: var(--hairline);
		font: 500 15px var(--font-mono);
	}
	.actions button:last-child {
		border-right: 0;
	}
	.actions .primary {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--accent);
		color: var(--on-accent);
		border-right: 0;
		font: 500 15px var(--font-mono);
		text-decoration: none;
	}
	.actions button:not(.primary):disabled {
		opacity: 0.4;
	}
	.fav:active:not(.on),
	.cellbtn:active:not(:disabled),
	.targets button:active,
	.actions button:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
