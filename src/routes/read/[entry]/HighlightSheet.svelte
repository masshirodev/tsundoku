<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { leave } from '$lib/motion';
	import { lockPage } from '$lib/scroll-lock';
	import { focusScope } from '$lib/focus';
	import { resolve } from '$app/paths';
	import { pageSheetHead, pageSheetLine, type KeptPage } from '$lib/library/highlights';
	import { noteDraft, type NoteSave } from '$lib/reader/note-draft.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * A kept page's sheet, opened from ✓ HIGHLIGHTED or the page menu's ✓
	 * HIGHLIGHTED · OPEN: its copy, NOTE, when it was made and what it keeps on
	 * the workstation, SAVE IMAGE (the copy at the page's own size) and DELETE,
	 * at once, with the band's UNDO.
	 *
	 * The note is saved when it changes and the field is left, or the sheet
	 * closes; a note that did not save says so in the sheet and keeps the words,
	 * and the sheet stays open once (`noteDraft`, the three sheets' one draft).
	 * Gone without a close (BACK, the next chapter opening), the words go on the
	 * way out.
	 */
	let {
		kept,
		entryName,
		offline = false,
		onnote,
		ondelete,
		onclose
	}: {
		kept: KeptPage;
		entryName: string;
		offline?: boolean;
		/**
		 * Answers whether the workstation took the note. Bound to this highlight
		 * when the sheet opens: it is called after the sheet has gone too.
		 */
		onnote: NoteSave;
		ondelete: () => void;
		onclose: () => void;
	} = $props();

	// The sheet edits its own copy of the note: the page's list follows once it saves.
	// svelte-ignore state_referenced_locally
	const draft = noteDraft(onnote, kept.note);
	const copy = $derived(
		resolve('/api/highlights/[id]/[file]', { id: String(kept.id), file: 'copy' })
	);

	async function close() {
		if (await draft.close()) onclose();
	}
	$effect(() => () => draft.destroy());

	// Drawn only while open: the page under its scrim holds still for as long
	// as it is, as under a Sheet (src/lib/scroll-lock.ts).
	$effect(() => lockPage());
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			void close();
		}
	}}
/>

<button
	type="button"
	class="scrim appear"
	aria-label={m.reader_hl_close_label()}
	onclick={() => void close()}
	out:leave
></button>
<div
	class="sheet rise"
	out:leave={'down'}
	role="dialog"
	aria-label={m.reader_hl_label()}
	use:focusScope={{ force: true }}
>
	<div class="head">
		<div class="h">{pageSheetHead(entryName, kept)}</div>
		<button
			type="button"
			class="x"
			aria-label={m.chrome_close()}
			data-focus-mark="in"
			onclick={() => void close()}>✕</button
		>
	</div>
	<div class="body">
		<img class="thumb" src={copy} alt={m.reader_hl_kept_page()} draggable="false" />
		<label class="note">
			<span class="nl">{m.reader_hl_note()}</span>
			<textarea
				bind:value={draft.note}
				rows="3"
				maxlength="4000"
				disabled={offline}
				placeholder={m.reader_hl_note_placeholder()}
				onblur={() => void draft.save()}></textarea>
			{#if draft.failed}<span class="nf">{m.reader_hl_note_not_saved()}</span>{/if}
		</label>
	</div>
	<div class="made">{pageSheetLine(kept, Date.now(), editionHere())}</div>
	<div class="foot">
		<a class="act" href="{copy}?save=1" download data-focus-mark="in" data-focus-start=""
			>{m.reader_hl_save_image()}</a
		>
		<button
			type="button"
			class="act del"
			disabled={offline}
			data-focus-mark="in"
			onclick={() => ondelete()}>{m.reader_hl_delete()}</button
		>
	</div>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		border: 0;
		background: var(--scrim);
	}
	/* The phone's 390 sheet, its literals as designed; colours are tokens. */
	.sheet {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 31;
		display: flex;
		flex-direction: column;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		color: var(--text-1);
		max-height: 90dvh;
		overflow-y: auto;
		/* Its own scroll ends at its edge rather than passing to the page. */
		overscroll-behavior: contain;
	}
	.head {
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.h {
		display: flex;
		flex: 1;
		align-items: center;
		min-width: 0;
		padding: 0 20px;
		font: 500 12px/14.4px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.x {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 56px;
		padding: 0 18px;
		border: 0;
		border-left: var(--hairline);
		background: transparent;
		color: var(--text-1);
		font: 500 16px/16px var(--font-mono);
		letter-spacing: 0.06em;
		cursor: pointer;
	}
	.body {
		display: flex;
		flex-shrink: 0;
		gap: 16px;
		padding: 18px 20px;
	}
	.thumb {
		flex-shrink: 0;
		width: 72px;
		height: 104px;
		object-fit: cover;
		object-position: top;
		background: var(--surface-panel);
	}
	.note {
		display: flex;
		flex: 1 1 0%;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
	}
	.nl,
	.nf {
		font: 500 12px/14.4px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.nf {
		color: var(--text-1);
	}
	textarea {
		min-height: 76px;
		padding: 12px 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: var(--surface-panel);
		color: var(--text-1);
		font: 400 15px/24px var(--font-sans);
		resize: vertical;
	}
	.made {
		flex-shrink: 0;
		padding: 0 20px 14px;
		font: 400 12px/15.6px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.foot {
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		height: 56px;
		border-top: var(--hairline);
	}
	.act {
		display: flex;
		flex: 1 1 0%;
		flex-direction: column;
		align-items: flex-start;
		justify-content: center;
		gap: 6px;
		padding: 0 18px;
		border: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px/13px var(--font-mono);
		letter-spacing: 0.06em;
		text-decoration: none;
		white-space: nowrap;
		cursor: pointer;
	}
	.act.del {
		border-left: var(--hairline);
	}
	.act:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.act:active,
	.x:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* The TV: READING's 420px panel from the right, where the pad reaches it. */
	@media (pointer: none) and (min-width: 900px) {
		.sheet {
			left: auto;
			top: 0;
			width: var(--tv-panel-w);
			max-height: none;
			height: 100dvh;
			border-top: 0;
			border-left: var(--rule-strong);
		}
	}
</style>
