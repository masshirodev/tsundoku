<script lang="ts">
	import type { Snippet } from 'svelte';
	import RatingSlider from '../controls/RatingSlider.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * Pinned to the bottom while selecting: a RATE row over a row of actions.
	 * The rate slider's halves submit `rating` with whichever form wraps this
	 * bar, and a drag submits the half it ends on (Ratings out of 10 1c); the
	 * actions are supplied by the caller, one grid cell each.
	 */
	let { actions, columns }: { actions: Snippet; columns: number } = $props();
</script>

<div class="bulk" role="toolbar" aria-label={m.chrome_selection_actions()}>
	<!-- Several series at once: nothing filled, no number (1c). -->
	<RatingSlider
		label={m.chrome_rate()}
		labelWidth={null}
		height={60}
		phoneHeight={60}
		borderTop={false}
		name="rating"
	/>
	<div class="actions" style:grid-template-columns="repeat({columns}, 1fr)">
		{@render actions()}
	</div>
</div>

<style>
	/* Above a failed save's band stack, by its height (doc/WAITING.md). */
	.bulk {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: var(--save-band-h, 0px);
		z-index: 10;
		background: var(--surface-page);
		border-top: var(--rule-strong);
		display: flex;
		flex-direction: column;
		padding-bottom: env(safe-area-inset-bottom);
	}
	.actions {
		display: grid;
	}
	.actions > :global(*) {
		height: 60px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-right: var(--hairline);
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		white-space: nowrap;
		cursor: pointer;
	}
	.actions > :global(*:disabled) {
		opacity: 0.4;
		cursor: default;
	}
	.actions > :global(*:active:not(:disabled)) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* Seven cells: at the control size the widest doesn't fit a phone's share
	   of the width. */
	@media (max-width: 480px) {
		.actions > :global(*) {
			font-size: 12px;
		}
	}
</style>
