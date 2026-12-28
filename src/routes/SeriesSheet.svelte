<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import { untrack } from 'svelte';
	import { forget } from '$lib/cache/sweep';
	import { onOutboxChange } from '$lib/cache/outbox';
	import {
		formSave,
		partsKnown,
		saveKeys,
		saves,
		shelvesShown,
		stillShown,
		type DrawnCard
	} from '$lib/saves.svelte';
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
	 *
	 * On the self-hosted app a rating, FAV, a shelf chip or HIDE that got no
	 * answer waits on the device (doc/OFFLINE.md, "Saves on it"), under the
	 * tile's and the series screen's keys: the sheet draws the waiting value
	 * over what it read, dashed, and a waiting HIDE takes the series off the
	 * device at once and closes the sheet. + NEW SHELF never waits.
	 */
	let {
		id,
		shelves,
		known = [],
		onclose,
		onchange,
		onhid
	}: {
		id: number | null;
		shelves: Shelf[];
		/** The cards the page draws: a HIDE that waits takes off every part of the Work it knows. */
		known?: readonly DrawnCard[];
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
	/**
	 * Read again what the sheet already shows. One that fails keeps what was
	 * read and the sheet open: the workstation went out between the send and
	 * the read, and the next one tells.
	 */
	async function reload(target: number) {
		try {
			const res = await fetch(`/api/series/${target}`);
			if (res.ok && id === target) detail = await res.json();
		} catch {
			// Kept as it was.
		}
	}

	$effect(() => {
		adding = false;
		newShelf = '';
		if (id === null) detail = null;
		else void load(id);
	});

	const collections = $derived(shelves.filter((s) => s.kind === 'collection'));
	/** The shelves drawn on: what was read, with each one waiting on the device over it. */
	const member = $derived(detail ? shelvesShown(detail.id, detail.collections) : new Set<number>());
	const shelfId = (key: string) => Number(key.slice(2));

	/** What waits for this series' rating and FAV, drawn over what was read. */
	const ratingWaits = $derived(detail ? saves.waitingValue(saveKeys.rating(detail.id)) : undefined);
	const favWaits = $derived(detail ? saves.waitingValue(saveKeys.fav(detail.id)) : undefined);
	const rating = $derived(ratingWaits ? Number(ratingWaits.rating) : (detail?.rating ?? 0));
	const favourite = $derived(favWaits ? favWaits.on === '1' : (detail?.favourite ?? false));

	/**
	 * A value of this series that waited was sent or refused (here, or by
	 * another tab): what the sheet read is stale, so it reads again. Only on
	 * the outbox's word that it went: a waiting value also leaves the device
	 * when a newer press of its field takes it back, and with the workstation
	 * out a read then would fail.
	 */
	const ownSave = (key: string, sid: number) =>
		new RegExp(`^save:(rating|fav|shelf):${sid}(:|$)`).test(key);
	$effect(() =>
		onOutboxChange((c) => {
			const sid = untrack(() => detail?.id);
			if (sid === undefined || id === null) return;
			const went = [...c.sent.map((x) => x.item), ...c.refused].some((i) => ownSave(i.key, sid));
			if (went) void reload(id);
		})
	);

	/** Who may leave a save waiting on this device, taken at the press: never a hidden series, reveal or incognito. */
	const facts = () => ({
		hidden: detail?.hidden === true,
		reveal: page.data.reveal === true,
		incognito: page.data.incognito === true
	});

	/** A form's own fields, as the outbox sends them again. */
	const fieldsOf = (f: FormData) =>
		Object.fromEntries([...f].filter((e): e is [string, string] => typeof e[1] === 'string'));

	/**
	 * A press that sets one of this series' values ([key]: the tile's and the
	 * series screen's). Settled before `update`, which would apply the error
	 * page to a POST that got no answer: one that waits on the device skips
	 * it, and the sheet draws the waiting value.
	 */
	const saving =
		(key: (series: number) => string, action: string): SubmitFunction =>
		({ formData, controller }) => {
			const fields = fieldsOf(formData);
			const settle = detail ? formSave(key(detail.id), controller) : null;
			const asked = facts();
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				if (settle && (await settle(result, action, fields, asked)) === 'queued') return;
				// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
				if (settle && !shown()) return;
				await update({ reset: true, invalidateAll: false });
				await onchange();
				if (id !== null) await load(id);
			};
		};
	const rated = saving(saveKeys.rating, '/?/rate');
	const favoured = saving(saveKeys.fav, '/?/favourite');
	const shelved = (collection: number) =>
		saving((sid) => saveKeys.shelf(sid, collection), '/?/shelf');

	/** + NEW SHELF: it makes a shelf, so it never waits, and keeps its failure. */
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

	/**
	 * HIDE (never UNHIDE, which is about a hidden series and leaves nothing on
	 * the device). One that waits takes the series off the device at once, as
	 * one answered does ("Hiding takes it off the device"): its kept copies go,
	 * and every part of its Work the page knows, since `/?/hide` on a part
	 * hides the Work whole; a band about them drops the name; the page stops
	 * drawing them (`notHiding`), and the sheet closes.
	 */
	const afterHide: SubmitFunction = ({ formData, controller }) => {
		const hiding = detail !== null && !detail.hidden;
		const sid = detail?.id ?? 0;
		const fields = fieldsOf(formData);
		const settle = hiding ? formSave(saveKeys.hide(sid), controller) : null;
		const asked = facts();
		const off = partsKnown(known, sid);
		const shown = stillShown(navigating);
		return async ({ update, result }) => {
			if (settle && (await settle(result, '/?/hide', fields, asked)) === 'queued') {
				await forget({ series: off, entries: [] });
				saves.unname(off);
				onclose();
				return;
			}
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (settle && !shown()) return;
			await update({ invalidateAll: false });
			if (onhid && result.type === 'success' && result.data) {
				const data = result.data as { hideFacts?: HideFacts; showFacts?: ShowFacts };
				if (data.hideFacts) onhid({ hideFacts: data.hideFacts });
				else if (data.showFacts) onhid({ showFacts: data.showFacts });
			}
			await onchange();
			onclose();
		};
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

		<form method="POST" action="/?/rate" use:enhance={rated}>
			<input type="hidden" name="id" value={detail.id} />
			<!-- Ratings out of 10 1c: the blocky slider, the halves submit buttons. -->
			<RatingSlider
				value={rating}
				unsaved={ratingWaits !== undefined}
				waits={ratingWaits !== undefined}
				name="rating"
				borderTop={false}
				fontSize={15}
			/>
		</form>

		<SheetRow label={m.library_sheet_favourite()}>
			<form
				method="POST"
				action="/?/favourite"
				use:enhance={favoured}
				class:waits={favWaits !== undefined}
			>
				<input type="hidden" name="id" value={detail.id} />
				<Switch checked={favourite} name="on" value={favourite ? '0' : '1'} />
			</form>
		</SheetRow>

		<SheetRow label={m.nav_shelves_label()}>
			{#each collections.filter((c) => member.has(shelfId(c.key))) as c (c.key)}
				<form method="POST" action="/?/shelf" use:enhance={shelved(shelfId(c.key))}>
					<input type="hidden" name="id" value={detail.id} />
					<input type="hidden" name="collection" value={shelfId(c.key)} />
					<input type="hidden" name="on" value="0" />
					<button
						type="submit"
						class="shelf on"
						class:waits={saves.waiting.has(saveKeys.shelf(detail.id, shelfId(c.key)))}
						>{c.name.toUpperCase()} ✓</button
					>
				</form>
			{/each}
			{#if adding}
				{#each collections.filter((c) => !member.has(shelfId(c.key))) as c (c.key)}
					<form method="POST" action="/?/shelf" use:enhance={shelved(shelfId(c.key))}>
						<input type="hidden" name="id" value={detail.id} />
						<input type="hidden" name="collection" value={shelfId(c.key)} />
						<!-- Said, not left to the action's default: the same field as the chip that takes it off. -->
						<input type="hidden" name="on" value="1" />
						<button
							type="submit"
							class="shelf"
							class:waits={saves.waiting.has(saveKeys.shelf(detail.id, shelfId(c.key)))}
							>{c.name.toUpperCase()}</button
						>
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
	/* Waiting on the device to be sent: Index's "not stored yet", dashed, as the series screen's chips. */
	.shelf.waits {
		border-style: dashed;
	}
	/* On a shelf, the chip's border is its fill: the dash goes just outside it. */
	.shelf.on.waits {
		outline: 1.5px dashed var(--accent);
		outline-offset: 2px;
	}
	form.waits :global(button) {
		outline: 1.5px dashed var(--accent);
		outline-offset: 2px;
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
