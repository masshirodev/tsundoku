<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import SheetRow from '$lib/components/chrome/SheetRow.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import Switch from '$lib/components/controls/Switch.svelte';
	import TagChip from '$lib/components/controls/TagChip.svelte';
	import { sheetMeta } from '$lib/library/labels';
	import { coverSrc, seriesHref, readHref } from '$lib/library/links';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import type { SeriesDetail, Shelf } from '$lib/library/types';
	import type { HideFacts, LibraryCard, ShowFacts, WholeAnswer } from '$lib/library/works';
	import type { SubmitFunction } from '@sveltejs/kit';

	/**
	 * The long-press sheet: where a series is rated, favourited, shelved and
	 * hidden without leaving the library. Every control is a form, so the
	 * change is a server write; after each one the sheet re-reads the series
	 * and the page re-reads its data.
	 */
	let {
		id,
		shelves,
		onclose,
		onchange,
		onhid
	}: {
		id: number | null;
		shelves: Shelf[];
		onclose: () => void;
		onchange: () => Promise<void>;
		/**
		 * HIDE's answer when it took a Work whole (its band's facts), for a page
		 * that is not the library: the library's own `form` carries the answer
		 * there, but SvelteKit applies an action's result only on the action's
		 * own page, so the search page would never see it.
		 */
		onhid?: (answer: WholeAnswer) => void;
	} = $props();

	/**
	 * `/api/series/N` is `seriesDetail`, built on the library's card, so it
	 * carries the card's Work too (`LibraryCard.work`): which Work, and how
	 * many parts HIDE takes with it.
	 */
	let detail = $state<(SeriesDetail & Pick<LibraryCard, 'work'>) | null>(null);
	let adding = $state(false);
	let newShelf = $state('');

	/**
	 * A read that fails closes the sheet, a thrown one (offline) as well as a
	 * refused one: `onclose` clears the page's id, so the next hold on the same
	 * series is a new id and asks again. Left set, it asked nothing and said
	 * nothing, and on a TV a held OK on a cached offline CONTINUE row opened
	 * nothing for good.
	 */
	async function load(target: number) {
		try {
			const res = await fetch(`/api/series/${target}`);
			detail = res.ok ? await res.json() : null;
			if (!res.ok) onclose();
		} catch {
			detail = null;
			onclose();
		}
	}

	$effect(() => {
		adding = false;
		newShelf = '';
		if (id === null) detail = null;
		else void load(id);
	});

	const collections = $derived(shelves.filter((s) => s.kind === 'collection'));
	const member = $derived(new Set(detail?.collections ?? []));
	const shelfId = (key: string) => Number(key.slice(2));

	const after: SubmitFunction =
		() =>
		async ({ update }) => {
			await update({ reset: true, invalidateAll: false });
			await onchange();
			if (id !== null) await load(id);
		};

	/**
	 * HIDE or UNHIDE, and on a Work's part ALL with the count of its parts,
	 * which only a revealed library says (see the cell's own note).
	 */
	function hideWord(hidden: boolean, of: number | null): string {
		if (of === null) return hidden ? m.library_sheet_unhide() : m.library_sheet_hide();
		if (page.data.reveal !== true)
			return hidden ? m.library_sheet_unhide_all() : m.library_hide_all();
		const n = num(of);
		return hidden ? m.library_sheet_unhide_all_n({ n }) : m.library_hide_all_n({ n });
	}

	const afterHide: SubmitFunction =
		() =>
		async ({ update, result }) => {
			await update({ invalidateAll: false });
			if (onhid && result.type === 'success' && result.data) {
				const data = result.data as { hideFacts?: HideFacts; showFacts?: ShowFacts };
				if (data.hideFacts) onhid({ hideFacts: data.hideFacts });
				else if (data.showFacts) onhid({ showFacts: data.showFacts });
			}
			await onchange();
			onclose();
		};
</script>

<Sheet
	open={id !== null && detail !== null}
	{onclose}
	label={detail?.title ?? m.library_sheet_label()}
>
	{#if detail}
		<div class="head">
			<Cover src={coverSrc(detail.id, detail.cover)} hue={detail.hue} width={96} height={139} />
			<div class="text">
				<h2>{detail.title}</h2>
				<div class="meta">{sheetMeta(detail)}</div>
				{#if detail.artist}<div class="meta">
						{m.library_sheet_artist({ name: detail.artist })}
					</div>{/if}
			</div>
		</div>

		<form method="POST" action="/?/rate" use:enhance={after}>
			<input type="hidden" name="id" value={detail.id} />
			<!-- Ratings out of 10 1c: the blocky slider, the halves submit buttons. -->
			<RatingSlider value={detail.rating} name="rating" borderTop={false} fontSize={15} />
		</form>

		<SheetRow label={m.library_sheet_favourite()}>
			<form method="POST" action="/?/favourite" use:enhance={after}>
				<input type="hidden" name="id" value={detail.id} />
				<Switch checked={detail.favourite} name="on" value={detail.favourite ? '0' : '1'} />
			</form>
		</SheetRow>

		<SheetRow label={m.nav_shelves_label()}>
			{#each collections.filter((c) => member.has(shelfId(c.key))) as c (c.key)}
				<form method="POST" action="/?/shelf" use:enhance={after}>
					<input type="hidden" name="id" value={detail.id} />
					<input type="hidden" name="collection" value={shelfId(c.key)} />
					<input type="hidden" name="on" value="0" />
					<button type="submit" class="shelf on">{c.name.toUpperCase()} ✓</button>
				</form>
			{/each}
			{#if adding}
				{#each collections.filter((c) => !member.has(shelfId(c.key))) as c (c.key)}
					<form method="POST" action="/?/shelf" use:enhance={after}>
						<input type="hidden" name="id" value={detail.id} />
						<input type="hidden" name="collection" value={shelfId(c.key)} />
						<button type="submit" class="shelf">{c.name.toUpperCase()}</button>
					</form>
				{/each}
				<form method="POST" action="/?/shelf" use:enhance={after} class="new-shelf">
					<input type="hidden" name="id" value={detail.id} />
					<input
						name="name"
						bind:value={newShelf}
						placeholder={m.library_new_shelf()}
						aria-label={m.nav_new_shelf_label()}
						autocomplete="off"
					/>
					<button type="submit" class="shelf" disabled={newShelf.trim() === ''}>+</button>
				</form>
			{:else}
				<TagChip height={40} onclick={() => (adding = true)}>{m.library_sheet_add_shelf()}</TagChip>
			{/if}
		</SheetRow>

		<div class="actions">
			{#if detail.nextEntryId !== null}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- readHref() resolves -->
				<a class="primary" href={readHref(detail.nextEntryId)}
					>▶ {(detail.nextEntry ?? m.library_sheet_read()).toUpperCase()}</a
				>
			{:else}
				<button type="button" class="primary" disabled>{m.opds_read()}</button>
			{/if}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- seriesHref() resolves -->
			<a href={seriesHref(detail.id)}>{m.library_sheet_series()}</a>
			<!-- EDIT's page (doc/SERIES.md, "The edit page"): never on a TV, which types nothing. -->
			<a
				class="edit-cell"
				href={resolve('/series/[id]/edit', { id: String(detail.id) })}
				aria-label={m.edit_open()}>{m.edit_word()}</a
			>
			<a href={seriesHref(detail.id, null, { edit: 'tags' })}>{m.browse_tags()}</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			<!-- A Work is hidden or shown whole (doc/WORKS.md, "The one rule"): on a
			     part, ?/hide takes every part with it, so the cell says how many, in
			     the HIDE sheet's words, and the library's band says it was the Work.
			     The count is every part, hidden ones too, so with reveal off it is
			     left out: a number past the parts the viewer sees would tell that a
			     hidden one exists (HIDE ALL, as the bar's sheet says it). -->
			<form method="POST" action="/?/hide" use:enhance={afterHide}>
				<input type="hidden" name="id" value={detail.id} />
				<input type="hidden" name="on" value={detail.hidden ? '0' : '1'} />
				<button type="submit">{hideWord(detail.hidden, detail.work ? detail.work.of : null)}</button
				>
			</form>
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
	.shelf {
		height: 40px;
		padding: 0 12px;
		display: flex;
		align-items: center;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		cursor: pointer;
	}
	.shelf.on {
		border-color: var(--surface-inverse);
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.shelf:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.new-shelf {
		display: flex;
	}
	.new-shelf input {
		height: 40px;
		width: 160px;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		border-right: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		caret-color: var(--accent);
		outline: none;
	}
	.new-shelf input:focus {
		border-color: var(--text-1);
	}
	.actions {
		display: flex;
		align-items: stretch;
		height: 68px;
	}
	.actions > button,
	.actions > form {
		flex: 1;
		display: flex;
	}
	.actions button,
	.actions > a {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		cursor: pointer;
	}
	.actions > form button {
		border-right: 0;
	}
	.actions .primary {
		background: var(--accent);
		color: var(--on-accent);
		border-right: 0;
	}
	.actions button:disabled {
		cursor: default;
	}
	.actions button:not(.primary):disabled {
		opacity: 0.4;
	}
	.actions > a {
		border-right: var(--hairline);
	}
	/* Five don't fit a phone's width (UNHIDE ALL 3): ▶ over two rows of two. */
	@media (max-width: 599px) {
		.actions {
			flex-wrap: wrap;
			height: auto;
		}
		.actions > a,
		.actions > button,
		.actions > form {
			flex: 1 0 50%;
			box-sizing: border-box;
			min-height: 56px;
		}
		.actions > .primary {
			flex-basis: 100%;
		}
		.actions > a:not(.primary),
		.actions > form {
			border-right: 0;
			border-top: var(--hairline);
		}
		.actions > .edit-cell,
		.actions > form {
			border-left: var(--hairline);
		}
	}
	@media (pointer: none) and (min-width: 900px) {
		.actions > .edit-cell {
			display: none;
		}
	}
	.actions button:active:not(:disabled),
	.actions > a:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
