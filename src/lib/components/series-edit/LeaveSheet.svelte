<script lang="ts">
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { num } from '$lib/i18n/format';
	import type { Fact } from '$lib/library/series-edit';
	import { m } from '$lib/paraglide/messages';
	import { factList } from './words';

	/**
	 * Leaving the edit page with changes not saved (handoff edit-series,
	 * page/Leaving). Closing it any other way is KEEP EDITING, the answer that
	 * loses nothing.
	 */
	let {
		open,
		facts,
		work = false,
		saves,
		onsave,
		ondrop,
		onstay
	}: {
		open: boolean;
		facts: Fact[];
		/** They are a Work's: its title is its name. */
		work?: boolean;
		/** Whether SAVE can be pressed now: not with no title, offline, or a choice waiting. */
		saves: boolean;
		onsave: () => void;
		ondrop: () => void;
		onstay: () => void;
	} = $props();
	const title = $derived(m.edit_changes({ count: facts.length, n: num(facts.length) }));
</script>

<Sheet {open} onclose={onstay} label={title}>
	<div data-leave-sheet>
		<div class="head">
			<span class="h">{title}</span>
			<span class="s">{factList(facts, ' · ', work)}</span>
		</div>
		<p>{m.edit_leave_detail()}</p>
		<div class="cells">
			<button type="button" class="go" disabled={!saves} onclick={onsave}
				>{m.edit_leave_save()}</button
			>
			<button type="button" onclick={ondrop}>{m.edit_leave_drop()}</button>
			<button type="button" onclick={onstay}>{m.edit_leave_stay()}</button>
		</div>
	</div>
</Sheet>

<style>
	.head {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		min-height: 64px;
		padding: 10px var(--pad);
		border-bottom: var(--hairline);
	}
	.h {
		font: 500 15px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.s {
		font: 400 12px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	p {
		margin: 14px var(--pad) 16px;
		font: 400 13px/1.5 var(--font-mono);
		color: var(--text-1);
	}
	.cells {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	button {
		min-height: 56px;
		padding: 8px var(--pad);
		border: 0;
		border-radius: 0;
		background: none;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	button + button {
		border-top: var(--hairline);
	}
	.go {
		background: var(--accent);
		color: var(--on-accent);
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	button:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
