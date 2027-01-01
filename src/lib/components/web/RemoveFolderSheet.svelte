<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { removeFolder } from '$lib/web/folder';
	import { folder, refreshFolder } from '$lib/web/folder-state.svelte';

	/**
	 * REMOVE asks (handoff `web-edition-folder`, Settings-Remove-Desktop; note
	 * n5): keep its series, checked by default, or take them out, remembered by
	 * series key so choosing the folder again brings them back as they were.
	 * The files on the computer are never touched either way; a copy in this
	 * browser is deleted, freeing its space.
	 */
	let {
		open,
		name,
		series,
		onclose
	}: { open: boolean; name: string; series: number; onclose: () => void } = $props();

	let takeOut = $state(false);
	let busy = $state(false);
	const title = $derived(m.folder_remove_title({ name: name.toUpperCase() }));

	/** Why the last REMOVE was not confirmed: the sheet stays open and says so. */
	let said = $state('');
	$effect(() => {
		if (!open) said = '';
	});

	/**
	 * The sheet closes on a REMOVE the library confirmed, and on one whose
	 * answer was lost with the tab after it landed: the library's next answer
	 * no longer has the folder, so its row goes, and the sheet must be closed
	 * through `onclose` rather than unmounted with it, or the page's flag that
	 * opens it stays set and the sheet opens by itself over the next one. One
	 * refused, or lost before it landed, keeps the sheet open with its line.
	 */
	async function remove() {
		busy = true;
		said = '';
		try {
			const r = await removeFolder(name, takeOut);
			await refreshFolder();
			await invalidateAll();
			if (r.removed || !folder.now?.present) onclose();
			else said = r.said;
		} finally {
			busy = false;
		}
	}
</script>

<Sheet {open} {onclose} label={title}>
	<div class="rm" data-remove-folder>
		<div class="head">
			<span class="h">{title}</span>
			<span class="k">{m.folder_meta_series({ count: series, n: num(series) })}</span>
		</div>
		<p>{m.folder_remove_lede()}</p>
		{#if said}<div class="k said" role="status">{said}</div>{/if}
		<label class="opt">
			<input
				type="radio"
				name="take"
				value="keep"
				checked={!takeOut}
				onchange={() => (takeOut = false)}
			/>
			<span>
				<span class="t">{m.folder_remove_keep({ count: series, n: num(series) })}</span>
				<span class="p">{m.folder_remove_keep_p()}</span>
			</span>
		</label>
		<label class="opt">
			<input
				type="radio"
				name="take"
				value="out"
				checked={takeOut}
				onchange={() => (takeOut = true)}
			/>
			<span>
				<span class="t">{m.folder_remove_out({ count: series, n: num(series) })}</span>
				<span class="p">{m.folder_remove_out_p()}</span>
			</span>
		</label>
		<div class="acts">
			<button type="button" onclick={onclose}>{m.folder_cancel()}</button>
			<button type="button" class="go" onclick={remove} disabled={busy}>{m.folder_remove()}</button>
		</div>
	</div>
</Sheet>

<style>
	/* The answer to the press: the reader's to read, in the body's colour. */
	.k.said {
		color: var(--text-1);
	}
	.rm {
		padding: var(--pad);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.head {
		display: flex;
		justify-content: space-between;
		gap: 8px;
	}
	.h,
	.k {
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: var(--tracking-label);
	}
	.k {
		font-size: var(--type-meta);
		color: var(--text-2);
	}
	p {
		margin: 0;
	}
	.opt {
		display: flex;
		gap: 10px;
		padding: 10px;
		border: var(--hairline);
		cursor: pointer;
	}
	.opt > span {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.t {
		font-weight: 600;
	}
	.p {
		color: var(--text-2);
	}
	.acts {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		font-family: var(--font-mono);
		text-transform: uppercase;
	}
	.acts button.go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
