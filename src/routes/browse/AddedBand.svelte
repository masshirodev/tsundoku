<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { replacing } from '$lib/back';
	import Band, { clearBandUrl } from '$lib/components/chrome/Band.svelte';
	import { addedDetail } from '$lib/library/downloads';
	import {
		BAND_SHELVES,
		SHELF_KEY,
		bandChips,
		bandOrder,
		collectionShelves,
		lastShelf,
		otherShelves,
		shelfLine
	} from '$lib/library/add-shelf';
	import type { Shelf } from '$lib/library/types';
	import ShelfPicker from '../ShelfPicker.svelte';
	import NewShelfSheet from '../NewShelfSheet.svelte';
	import type { AddedBand } from './added.server';
	import { ADDED_DISMISS, addedPost } from './added-band';
	import { m } from '$lib/paraglide/messages';
	import { upper } from '$lib/i18n/format';

	/**
	 * The ADDED band (doc/BROWSE.md, "Added hidden"): a
	 * preview's ADD outside reveal on a source that adds its series hidden.
	 * What the series page's band would have said: the chapters, what ADD AND
	 * DOWNLOAD queued, and UNDO while nothing of it is downloaded or read. On
	 * the source's page it names the source; on BROWSE, where it lands once the
	 * ADD left the source mostly hidden, it does not outside reveal (hidden
	 * means not named, as CONCEAL's band), and inside reveal it does.
	 */
	let {
		band,
		name,
		reveal,
		undo,
		refusal,
		from = null,
		shelves = [],
		onShelves = [],
		shelve = '',
		shelfRefusal = null
	}: {
		band: AddedBand;
		/** The source's name, or null where reveal hides it. */
		name: string | null;
		/** Reveal on: nothing of the source is hidden from this viewer, so there is no tail to point at it. */
		reveal: boolean;
		/** UNDO's form action. */
		undo: string;
		/** Why the last UNDO was refused, if it was. */
		refusal: string | null;
		/**
		 * The tag origin the page was opened with (`backOrigin`'s answer), kept
		 * through the post: without script the answer is a load of the action's
		 * URL, and ← would go to the default cell without it.
		 */
		from?: string | null;
		/**
		 * The band's own shelves (`bandShelfList`), not the layout's: those add
		 * back each shelf only the band's series is on, which with reveal off the
		 * layout's leaves out, so a tapped chip would vanish (never one other
		 * hidden series are on: its name is theirs). Its chips and its SHELVES
		 * sheet both draw from it.
		 */
		shelves?: Shelf[];
		/** The shelves (collection ids) the band's series is on now (`bandShelves`). */
		onShelves?: number[];
		/** PUT ON A SHELF's form action (`?/shelve`); none draws no chips. */
		shelve?: string;
		/** Why the last chip's tap was refused, if it was. */
		shelfRefusal?: string | null;
	} = $props();

	/**
	 * PUT ON A SHELF (doc/BROWSE.md, "Shelves in the ADD band"): the
	 * user's shelves as chips under the band, one tap each, several allowed,
	 * a second tap takes it off again; the last chosen on this device first
	 * (`SHELF_KEY`). Past `BAND_SHELVES` the rest are in the SHELVES sheet,
	 * `ShelfPicker` as it is; + NEW SHELF is `NewShelfSheet` as it is, open
	 * while the URL says `new=shelf`.
	 */
	let last = $state<number | null>(null);
	$effect(() => {
		try {
			last = lastShelf(localStorage.getItem(SHELF_KEY));
		} catch {
			last = null;
		}
	});
	const on = $derived(new Set(onShelves));
	const collections = $derived(collectionShelves(shelves));
	const offered = $derived(bandChips(bandOrder(collections, last), on, BAND_SHELVES));
	let picking = $state(false);
	/** The band's own address with `new` set or taken off: + NEW SHELF opens the sheet, ✕ closes it. */
	const withNew = (open: boolean) => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams(page.url.searchParams);
		if (open) p.set('new', 'shelf');
		else p.delete('new');
		const q = p.toString();
		return `${page.url.pathname}${q ? `?${q}` : ''}`;
	};
	/**
	 * The catalog the ADD was made from, as `addedLanding` recorded it on the
	 * band's URL: UNDO hands it back to the preview, so its ← names
	 * BROWSE rather than SOURCES. Read from the URL here, not from the page's
	 * load, since the band is drawn in two routes and the value is the band's
	 * own. A band from a shared link's preview has none, and UNDO keeps none.
	 */
	const catalog = $derived(page.url.searchParams.get('catalog') ?? '');
	const naming = $derived(!!shelve && page.url.searchParams.get('new') === 'shelf');
	/** A chip's post: without script the answer is a load of this URL, so it carries the band (as UNDO's does). */
	const shelveSubmit = $derived(
		addedPost(
			shelve,
			{
				added: 'hidden',
				series: String(band.seriesId),
				preview: band.preview,
				queued: band.queued || undefined,
				claim: band.claim || undefined,
				catalog: catalog || undefined
			},
			from || undefined
		)
	);
	/**
	 * A chip put on: remembered as the last chosen, once the write answered.
	 * Read from what the form posts, not from the chip's state when it was
	 * drawn: `enhance` keeps the first submit function it is given, so a chip
	 * drawn on and tapped twice would otherwise still read as put off.
	 */
	const chosen: SubmitFunction = ({ formData }) => {
		const id = String(formData.get('collection') ?? '');
		const putOn = formData.get('on') === '1';
		return async ({ result, update }) => {
			// Remembered before the band redraws, so it is never drawn on while unremembered.
			if (result.type === 'success' && putOn && lastShelf(id) !== null)
				try {
					localStorage.setItem(SHELF_KEY, id);
				} catch {
					// Storage unavailable: the shelf is still put on, only not offered first.
				}
			await update({ reset: false });
		};
	};

	// Both of UNDO's refusals are drawn before it is pressed: touched first, as
	// UNDO asks it, then the claim's, in the server's words.
	const refused = $derived(
		refusal ?? (band.touched ? m.browse_undo_refused() : (band.relinkedWords ?? ''))
	);
	const tail = $derived(
		refused
			? ` · ${m.browse_no_undo({ why: upper(refused) })}`
			: reveal
				? ''
				: name || !band.sourceHidden
					? ` · ${m.browse_reveal_shows_it()}`
					: ` · ${m.browse_source_hidden_with_it()}`
	);
	/**
	 * UNDO without script posts to `?/undoAdd`, which is the band's own URL with
	 * its parameters replaced: the page would load with no band, and the 409
	 * refusal, drawn only inside one, would have nowhere to be read. So
	 * the action carries them, and the answer is this band again, refusing.
	 */
	const submit = $derived(
		// No `catalog` in the address: the form posts it as a field.
		addedPost(
			undo,
			{
				added: 'hidden',
				series: String(band.seriesId),
				preview: band.preview,
				queued: band.queued || undefined,
				claim: band.claim || undefined
			},
			from || undefined
		)
	);
</script>

<Band
	title={m.browse_added_hidden_title()}
	detail="{m.browse_adds_hidden({
		count: 1,
		n: '1',
		names: name ? name.toUpperCase() : m.browse_its_source()
	})} · {addedDetail(band.entries, band.queued, band.video)}{tail}"
	ondismiss={() => clearBandUrl(ADDED_DISMISS)}
>
	{#snippet action()}
		{#if !refused}
			<!-- UNDO replaces the landing page's entry rather than pushing over it (as the series' own UNDO does): one swipe back is the catalog. -->
			<form method="POST" action={submit} use:enhance={replacing}>
				<input type="hidden" name="series" value={band.seriesId} />
				<input type="hidden" name="preview" value={band.preview} />
				{#if catalog}<input type="hidden" name="catalog" value={catalog} />{/if}
				<!-- The ADD's claim (doc/UNDO.md): UNDO takes out only this ADD's series. -->
				<input type="hidden" name="claim" value={band.claim ?? ''} />
				<button type="submit">{m.settings_undo()}</button>
			</form>
		{/if}
	{/snippet}
</Band>
{#if shelve}
	<!-- PUT ON A SHELF: the band's second line, chips one tap each.
	     Its names are the shelves' own and + NEW SHELF; nothing here is named
	     UNDO, HIDE, SHOW, MORE or ALL. -->
	<div class="shelves" role="group" aria-label={m.browse_put_on_shelf()}>
		<span class="ask" class:on={on.size > 0}>{shelfLine(offered.chips, on)}</span>
		{#each offered.chips as c (c.id)}
			<form method="POST" action={shelveSubmit} use:enhance={chosen}>
				<input type="hidden" name="series" value={band.seriesId} />
				<input type="hidden" name="preview" value={band.preview} />
				<input type="hidden" name="collection" value={c.id} />
				<input type="hidden" name="on" value={on.has(c.id) ? '0' : '1'} />
				<!-- The ADD's claim: a chip shelves only this ADD's series, as UNDO takes out only it. -->
				<input type="hidden" name="claim" value={band.claim ?? ''} />
				<button type="submit" class="chip" class:on={on.has(c.id)} aria-pressed={on.has(c.id)}
					>{on.has(c.id) ? '✓ ' : ''}{c.name.toUpperCase()}</button
				>
			</form>
		{/each}
		{#if offered.more > 0}
			<button type="button" class="chip" onclick={() => (picking = true)}
				>{otherShelves(offered.more)}</button
			>
		{/if}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own address -->
		<a class="chip new" href={withNew(true)} data-sveltekit-noscroll>{m.nav_new_shelf()}</a>
		{#if shelfRefusal}<span class="refused"
				>{m.browse_not_shelved({ why: upper(shelfRefusal) })}</span
			>{/if}
	</div>
	<ShelfPicker open={picking} ids={[band.seriesId]} {shelves} onclose={() => (picking = false)} />
	{#if naming}<NewShelfSheet closeHref={withNew(false)} band={withNew(false)} />{/if}
{/if}

<style>
	/* The band's second line: the Band's panel and hairline, chips as ShelfPicker's. */
	.shelves {
		flex-shrink: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px var(--pad) 12px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.ask {
		font: var(--type-meta);
		color: var(--text-2);
		margin-right: 4px;
	}
	.ask.on {
		color: var(--text-1);
	}
	.shelves form {
		display: flex;
	}
	.chip {
		height: 40px;
		padding: 0 12px;
		display: flex;
		align-items: center;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		text-decoration: none;
		white-space: nowrap;
		cursor: pointer;
	}
	/* At the right end, under UNDO: a remote's ↓ from UNDO lands in the strip,
	   and ← walks the chips (doc/FOCUS.md: a stop overlapping across the way wins). */
	.chip.new {
		margin-left: auto;
	}
	.chip.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.refused {
		font: var(--type-meta);
		color: var(--text-1);
	}
</style>
