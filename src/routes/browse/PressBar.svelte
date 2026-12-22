<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { SELF_HOSTED } from '$lib/components/web/NotYet.svelte';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import { addOnlyLine, firstTenLine, pressLine } from '$lib/library/browse-select';
	import { browseSelection } from '$lib/library/browse-selection.svelte';
	import type { Which } from '$lib/library/browse-press';
	import { SOURCE_FAMILIES } from '$lib/library/kinds';
	import { downloadsHere, editionHere } from '$lib/web/room';

	/**
	 * The bulk bar while selecting in a catalog: a line saying what the press
	 * will do, then ADD TO LIBRARY, ADD + FIRST 10 EACH (accent, the common
	 * case) and ADD + ALL, the preview's ADD and its two DOWNLOAD cells, for
	 * many. ALL asks first. Nothing ticked dims the cells and the line says
	 * what a tap does. `here` is the list on screen (`listKey`), null on
	 * BROWSE.
	 *
	 * ALL's question is cut 1's (doc/BROWSE.md, "Limits"): it
	 * says what ALL does in plain lines and how many series, not the totals and
	 * the size a counting sheet would, since nothing of a catalog's series is
	 * known before each is asked.
	 */
	let { here = null }: { here?: string | null } = $props();

	const sel = browseSelection;
	const ticks = $derived(sel.list);
	const line = $derived(pressLine(ticks, here));
	const none = $derived(ticks.length === 0);
	/** One press at a time (cut 1): ticking goes on while one runs, pressing waits for it. */
	const busy = $derived(sel.running);
	const off = $derived(none || busy);
	let asking = $state(false);
	const on = editionHere();
	/**
	 * What of the selection this edition keeps (doc/DOWNLOADS.md, "Where each
	 * edition downloads"). A press adds every series and queues these alone, so
	 * the count beside FIRST 10 is theirs; with none of them ticked the cells give
	 * way to where the rest are downloaded.
	 */
	const kept = $derived(ticks.filter((t) => downloadsHere(on, t.source.family)));
	const keeps = $derived(
		none ? SOURCE_FAMILIES.some((f) => downloadsHere(on, f)) : kept.length > 0
	);

	function go(which: Which) {
		asking = false;
		sel.press(which, () => void invalidateAll());
	}
</script>

<div class="bulk" role="toolbar" aria-label={m.browse_press_aria()}>
	<div class="say" aria-live="polite">
		{#if none}
			<span>{m.browse_tap_ticks()}</span>
		{:else if busy}
			<span><span class="ink">{line.lead}</span> · {m.browse_press_busy()}</span>
		{:else}
			<span
				><span class="ink">{line.lead}</span>{#each line.wide as w (w)}<span class="wide"
						>{` · ${w}`}</span
					>{/each}{#each line.phone as w (w)}<span class="phone">{` · ${w}`}</span>{/each}</span
			>
			<span class="right"
				><span class="wide">{line.right}</span><span class="phone">{line.rightPhone}</span></span
			>
		{/if}
	</div>
	<div class="acts" class:add-only={!keeps}>
		<button type="button" disabled={off} onclick={() => go('none')}>
			<span class="wide">{m.browse_add_to_library()}</span><span class="phone"
				>{m.browse_add()}</span
			>
			<small
				><span class="wide">{addOnlyLine(ticks.length)}</span><span class="phone"
					>{m.browse_no_download()}</span
				></small
			>
		</button>
		{#if !keeps}
			<!-- Nothing ticked downloads in this edition: ADD TO LIBRARY is the one press. -->
			<a href={SELF_HOSTED} target="_blank" rel="noopener noreferrer external">
				<span class="wide">{m.browse_downloading_here()}</span><span class="phone"
					>{m.browse_downloading()}</span
				>
				<small
					><span class="wide">{m.not_yet_link()}</span><span class="phone"
						>{m.not_yet_link_short()}</span
					></small
				>
			</a>
		{:else}
			{@render downloading()}
		{/if}
	</div>
</div>

{#snippet downloading()}
	<button type="button" class="acc" disabled={off} onclick={() => go('first')}>
		<span class="wide">{m.browse_add_first()}</span><span class="phone">{m.browse_add_ten()}</span>
		<small
			><span class="wide">{firstTenLine(kept)}</span><span class="phone"
				>{m.browse_first_each()}</span
			></small
		>
	</button>
	<button type="button" disabled={off} onclick={() => (asking = true)}>
		{m.browse_add_all()}
		<small
			><span class="wide">{m.browse_asks_first()}</span><span class="phone">{m.browse_asks()}</span
			></small
		>
	</button>
{/snippet}

<Sheet open={asking} onclose={() => (asking = false)} label={m.browse_all_sheet_label()}>
	<div class="head">
		<span class="h">{m.browse_all_sheet_title({ count: ticks.length, n: num(ticks.length) })}</span>
		<button type="button" class="x" aria-label={m.chrome_close()} onclick={() => (asking = false)}
			>✕</button
		>
	</div>
	<div class="body">
		<p>{m.browse_all_sheet_p1()}</p>
		<p>{m.browse_all_sheet_p2()}</p>
		<p>{m.browse_all_sheet_p3()}</p>
	</div>
	<div class="foot">
		<button type="button" onclick={() => (asking = false)}>{m.chrome_cancel()}</button>
		<button type="button" class="acc" onclick={() => go('all')}
			>{m.browse_all_sheet_go({ n: num(ticks.length) })}</button
		>
	</div>
</Sheet>

<style>
	/* Transcribed from the design: its literals; colours are tokens. */
	/* On a failed save's stack, not under it (doc/WAITING.md, "The stack
	   covers nothing"); the screens that mount the bar keep its room. */
	.bulk {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: var(--save-band-h, 0px);
		z-index: 10;
		display: flex;
		flex-direction: column;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		padding-bottom: env(safe-area-inset-bottom);
	}
	.say {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		min-height: 44px;
		padding: 8px var(--pad);
		border-bottom: var(--hairline);
		font: var(--type-meta);
		color: var(--text-2);
	}
	.ink {
		color: var(--text-1);
	}
	.right {
		white-space: nowrap;
	}
	.acts {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.acts.add-only {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.acts button,
	.acts a {
		height: 60px;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		white-space: nowrap;
		cursor: pointer;
	}
	.acts a {
		color: var(--text-2);
		text-decoration: none;
	}
	.acts button:last-child,
	.acts a {
		border-right: 0;
	}
	.acts small {
		font: 400 11px var(--font-mono);
		color: var(--text-2);
	}
	.acts .acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.acts .acc small {
		color: var(--on-accent);
	}
	.acts button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.phone {
		display: none;
	}
	@media (max-width: 599px) {
		.wide {
			display: none;
		}
		.phone {
			display: inline;
		}
		.acts button,
		.acts a {
			font-size: 12px;
		}
	}
	/* ALL's question: ConfirmSheet's head, lines and foot, its action a press, not a post. */
	.head {
		display: flex;
		align-items: stretch;
		min-height: 60px;
		border-bottom: var(--hairline);
	}
	.h {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: var(--type-control);
	}
	.x {
		width: 60px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		cursor: pointer;
	}
	.body {
		padding: 8px var(--pad);
	}
	.body p {
		margin: 8px 0;
		font: 400 15px/1.5 var(--font-sans);
		color: var(--text-prose);
	}
	.foot {
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-top: var(--hairline);
		margin-top: 16px;
	}
	.foot button {
		height: 60px;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		cursor: pointer;
	}
	.foot .acc {
		border-right: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
</style>
