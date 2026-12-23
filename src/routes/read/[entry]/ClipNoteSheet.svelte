<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { leave } from '$lib/motion';
	import { focusScope } from '$lib/focus';
	import { noteDraft } from '$lib/reader/note-draft.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * NOTE on CLIP KEPT's band (Anime.dc.html A7): a small sheet over the paused
	 * picture with the clip's note, saved by `PATCH /api/highlights/<id>` the way
	 * the page sheet saves a page's, through the one draft the three sheets share
	 * (`noteDraft`, src/lib/reader/note-draft.svelte.ts): when the field is left,
	 * and on closing. A save that fails keeps the words here and says so; closing
	 * again with nothing typed since lets them go, so a workstation that is away
	 * cannot hold the episode.
	 *
	 * Its own state, not the band's: the band's 6 s timer does not take it.
	 * Who closes it is the player's (✕, ESC, BACK, a new KEEP's band) or the
	 * player going (NEXT, leaving), when a note not yet sent is sent on the way
	 * out, unanswered (doc/HIGHLIGHTS.md, "Clips").
	 */
	let {
		id,
		head,
		note: start,
		onclose
	}: {
		/** The highlight's id, the clip the band says was kept. */
		id: number;
		head: string;
		/** What this player knows the note to be: empty for a clip just made. */
		note: string;
		/** Closed, with the note as the workstation now has it. */
		onclose: (saved: string) => void;
	} = $props();

	let field: HTMLTextAreaElement | undefined = $state();
	const url = $derived(resolve('/api/highlights/[id]', { id: String(id) }));

	async function send(text: string, keepalive = false): Promise<boolean> {
		try {
			const r = await fetch(url, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ note: text }),
				keepalive
			});
			return r.ok;
		} catch {
			return false;
		}
	}

	// svelte-ignore state_referenced_locally
	const draft = noteDraft((text, o) => send(text, o.keepalive), start);

	/**
	 * ✕, ESC, BACK, the scrim: saved first, or kept here once. `now` (a new
	 * KEEP's band) closes at once, the save sent on its way unanswered.
	 */
	export async function close(now = false): Promise<void> {
		if (await draft.close(now)) onclose(draft.saved);
	}

	onMount(() => field?.focus({ preventScroll: true }));
	// NEXT or leaving the episode unmounts the player and this with it: words not
	// yet sent go with the page, unanswered.
	onDestroy(() => draft.destroy());
</script>

<button
	type="button"
	class="nscrim"
	aria-label={m.player_part_note_close()}
	onclick={() => void close()}
	out:leave
></button>
<div
	class="nsheet rise"
	out:leave={'down'}
	role="dialog"
	aria-label={m.player_part_note_label()}
	use:focusScope
>
	<div class="nhead">
		<div class="nh">{head}</div>
		<button
			type="button"
			class="nx"
			aria-label={m.chrome_close()}
			data-focus-mark="in"
			onclick={() => void close()}>✕</button
		>
	</div>
	<label class="nbody">
		<span class="nl">{m.reader_hl_note()}</span>
		<textarea
			bind:this={field}
			bind:value={draft.note}
			rows="3"
			maxlength="4000"
			placeholder={m.reader_hl_note_placeholder()}
			data-focus-start=""
			onblur={() => void draft.save()}></textarea>
		{#if draft.failed}<span class="nf">{m.reader_hl_note_not_saved()}</span>{/if}
	</label>
</div>

<style>
	/* Over the paused picture and everything the player draws on it (the bar,
	   the band, a phone's marking row), inside the player's own fixed box. */
	.nscrim {
		position: absolute;
		inset: 0;
		z-index: 40;
		border: 0;
		background: var(--scrim);
	}
	.nsheet {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 41;
		margin: 0 auto;
		max-width: 560px;
		max-height: 90%;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		overflow-y: auto;
		overscroll-behavior: contain;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		color: var(--text-1);
	}
	/* Past its 560px it floats free of the box's sides, so it draws its own. */
	@media (min-width: 561px) {
		.nsheet {
			border-left: var(--hairline);
			border-right: var(--hairline);
		}
	}
	.nhead {
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.nh {
		display: flex;
		flex: 1;
		align-items: center;
		min-width: 0;
		padding: 0 20px;
		font: 500 12px/14.4px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.nx {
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
		cursor: pointer;
	}
	.nx:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.nbody {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 18px 20px 20px;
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
</style>
