<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ActionResult } from '@sveltejs/kit';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import Switch from '$lib/components/controls/Switch.svelte';
	import { m } from '$lib/paraglide/messages';
	import { resolve } from '$app/paths';
	import { deleteWithLine, keptLine } from '$lib/library/highlights';
	import { HISTORY_GOES } from '$lib/library/dupes';
	import type { OtherCopy } from '$lib/server/dupes';

	/**
	 * DELETE's confirmation on the series screen (doc/DELETING.md), with the
	 * row highlights add: `14 HIGHLIGHTS ARE KEPT`, and DELETE
	 * THEM TOO as a switch under it, off. A copy of the shared ConfirmSheet
	 * (src/lib/components/chrome/), which other screens use as it is: the row
	 * sits after the lines and before the actions, where the shared sheet has
	 * no place for it. With no highlights it draws exactly what ConfirmSheet
	 * does.
	 *
	 * With another copy of the book in the library (doc/DUPLICATE-BOOKS.md),
	 * it offers to let that one take the place: then nothing of this one's is
	 * lost, so the lines and the row about what goes are not drawn.
	 */
	let {
		open,
		title,
		lines,
		confirm,
		action,
		fields,
		highlights,
		copy = null,
		why,
		onclose,
		ondone
	}: {
		open: boolean;
		title: string;
		lines: string[];
		confirm: string;
		action: string;
		fields: Record<string, string>;
		/** How many highlights this delete would leave ORPHAN; 0 draws no row. */
		highlights: number;
		/** Another copy that may take this one's place; null draws no row. */
		copy?: OtherCopy | null;
		/** Where the kept ones will say they came from, in the sheet's words. */
		why: string;
		onclose: () => void;
		ondone?: (result: ActionResult) => void | Promise<void>;
	} = $props();

	let busy = $state(false);
	let too = $state(false);
	let refused = $state<string | null>(null);
	/** The reader's own answer on the other copy; null follows how sure the pair is. */
	let answered = $state<boolean | null>(null);
	const takes = $derived(!!copy && !copy.review && (answered ?? copy.likely));
	// Off every time the sheet opens: deleting them is never carried over.
	$effect(() => {
		if (!open) return;
		too = false;
		answered = null;
		refused = null;
	});
</script>

<Sheet {open} {onclose} label={title}>
	<div class="head sheet-head">
		<span class="h">{title}</span>
		<button type="button" class="x" aria-label={m.chrome_close()} onclick={onclose}>✕</button>
	</div>
	<div class="body">
		<!-- HISTORY_GOES is compared as dupes.ts' English, and drawn in the reader's language. -->
		{#each lines.filter((l) => !takes || l !== HISTORY_GOES) as line (line)}<p>
				{line === HISTORY_GOES ? m.series_delete_history_goes() : line}
			</p>{/each}
	</div>
	{#if copy}
		<div class="kept" data-other-copy>
			<div class="r col">
				<span class="lbl">{m.series_delete_other_copy({ title: copy.title.toUpperCase() })}</span>
				<span class="why"
					>{copy.review ? m.series_delete_review_why() : m.series_delete_takes_why()}</span
				>
			</div>
			{#if copy.review}
				<a class="r lbl" href="{resolve('/duplicates')}?pair={encodeURIComponent(copy.key)}"
					>{m.series_delete_review()}</a
				>
			{:else}
				<div class="r">
					<span class="lbl too">{m.series_delete_takes()}</span>
					<Switch checked={takes} onchange={(v) => (answered = v)} />
				</div>
			{/if}
		</div>
	{/if}
	{#if highlights > 0 && !takes}
		<div class="kept" data-highlights-kept>
			<div class="r col">
				<span class="lbl">{keptLine(highlights)}</span>
				<span class="why">{why}</span>
			</div>
			<div class="r">
				<span class="lbl too">{m.series_delete_them_too()}</span>
				<Switch checked={too} onchange={(v) => (too = v)} />
			</div>
		</div>
	{/if}
	{#if refused}<p class="refused" role="alert">{refused}</p>{/if}
	<form
		method="POST"
		{action}
		class="actions"
		use:enhance={() => {
			busy = true;
			refused = null;
			return async ({ result, update }) => {
				// The library's own no: said here, where the other answer is one press away.
				if (result.type === 'failure' && result.data?.copyRefused) {
					refused = m.series_delete_copy_refused();
					busy = false;
					return;
				}
				if (ondone) await ondone(result);
				else await update();
				busy = false;
			};
		}}
	>
		{#each Object.entries(fields) as [name, value] (name)}<input
				type="hidden"
				{name}
				{value}
			/>{/each}
		{#if takes && copy}<input type="hidden" name="copy" value={copy.key} />{/if}
		{#if too && highlights > 0 && !takes}<input type="hidden" name="highlights" value="1" />{/if}
		<button type="button" onclick={onclose} disabled={busy}>{m.chrome_cancel()}</button>
		<button type="submit" class="go" disabled={busy}
			>{busy
				? m.chrome_working()
				: too && highlights > 0 && !takes
					? deleteWithLine(highlights)
					: confirm}</button
		>
	</form>
</Sheet>

<style>
	/* The head, body and actions are ConfirmSheet's, unchanged. */
	.head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.h {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 12px var(--pad);
		font: 500 16px var(--font-mono);
		letter-spacing: var(--tracking-label);
		overflow-wrap: anywhere;
	}
	.x {
		width: 64px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 400 20px var(--font-mono);
		cursor: pointer;
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 20px var(--pad);
		border-bottom: var(--hairline);
	}
	.body p {
		margin: 0;
		font: 400 14px var(--font-mono);
		line-height: 1.5;
		color: var(--text-2);
	}
	/* The highlights box: a hairline box 16px in, two ruled rows (hl.css .box > .r). */
	.kept {
		display: flex;
		flex-direction: column;
		margin: 16px var(--pad);
		border: var(--hairline);
	}
	.r {
		display: flex;
		align-items: center;
		gap: 14px;
		min-height: 48px;
		padding: 10px 16px;
	}
	.r + .r {
		border-top: var(--hairline);
	}
	.r.col {
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
	}
	.lbl {
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-1);
	}
	.lbl.too {
		flex: 1;
		color: var(--text-2);
	}
	.why {
		font: 400 14px/1.45 var(--font-sans);
		color: var(--text-2);
	}
	a.r {
		color: var(--text-1);
		text-decoration: none;
	}
	.refused {
		margin: 0;
		padding: 0 var(--pad) 16px;
		font: 500 13px/1.4 var(--font-mono);
		color: var(--accent);
	}
	.actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
	}
	.kept + .actions {
		border-top: var(--hairline);
	}
	.actions button {
		height: 64px;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: var(--tracking-label);
		cursor: pointer;
	}
	.actions button + button {
		border-left: var(--hairline);
	}
	.actions .go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
