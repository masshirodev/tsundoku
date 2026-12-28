<script lang="ts">
	import { enhance } from '$app/forms';
	import { navigating } from '$app/state';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import SheetRow from '$lib/components/chrome/SheetRow.svelte';
	import type { Shelf } from '$lib/library/types';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { formSaves, saveKeys, stillShown, type SaveItem } from '$lib/saves.svelte';
	import type { PrivacyFacts } from '$lib/cache/privacy';

	/**
	 * `+ SHELF` from the bulk bar: every collection as a chip; tapping one puts
	 * the whole selection on it. The mock draws the button but not what it
	 * opens, so this is the sheet's own SHELVES row reused rather than a new
	 * surface -- see doc/LIBRARY.md, "+ SHELF and + ADD".
	 *
	 * With `waits` (the bulk bar's), a press that got no answer on the
	 * self-hosted app waits on the device (doc/OFFLINE.md, "Saves on it"): one
	 * `shelf:<series>:<shelf>` item per series, the series screen's chip's
	 * field, all or none (`formSaves`). Without it (BROWSE's ADD band) a press
	 * with no answer keeps its failure.
	 */
	let {
		open,
		ids,
		shelves,
		waits,
		onclose
	}: {
		open: boolean;
		ids: number[];
		shelves: Shelf[];
		/** Each series' facts at the press: never a hidden series, reveal or incognito. */
		waits?: { facts: (id: number) => PrivacyFacts };
		onclose: () => void;
	} = $props();

	const collections = $derived(shelves.filter((s) => s.kind === 'collection'));

	const done =
		(collection: string): SubmitFunction =>
		({ controller }) => {
			// Each its own request, `on` said as the chip says it: the same field.
			const items: SaveItem[] = waits
				? ids.map((id) => ({
						key: saveKeys.shelf(id, collection),
						url: '/?/shelf',
						fields: { id: String(id), collection, on: '1' },
						facts: waits.facts(id)
					}))
				: [];
			const settle = waits
				? formSaves(
						items.map((i) => i.key),
						controller
					)
				: null;
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				// No `update` for one that waits: it would apply the error page.
				const queued = settle !== null && (await settle(result, items)) === 'queued';
				// Nor for one answered after the reader left (up to ANSWER_MS late).
				if (!queued && (!settle || shown())) await update();
				onclose();
			};
		};
</script>

<Sheet {open} {onclose} label={m.library_shelf_pick_label()}>
	<SheetRow label={m.library_shelf_pick_row({ n: num(ids.length) })}>
		{#each collections as c (c.key)}
			<form method="POST" action="/?/shelf" use:enhance={done(c.key.slice(2))}>
				{#each ids as id (id)}<input type="hidden" name="id" value={id} />{/each}
				<input type="hidden" name="collection" value={c.key.slice(2)} />
				<button type="submit">{c.name.toUpperCase()}</button>
			</form>
		{/each}
	</SheetRow>
</Sheet>

<style>
	button {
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
	button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
