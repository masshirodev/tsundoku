<script lang="ts">
	import { leave } from '$lib/motion';
	import { m } from '$lib/paraglide/messages';

	/**
	 * BACK TO TOP: a corner cell once a long list is about a screen down, gone
	 * again near the top. Not on a TV, where the focus layer moves the page and
	 * BACK climbs to the top (doc/LIBRARY.md, "BACK TO TOP"). A page draws it
	 * last, and not where something else has that corner.
	 */
	let {
		room = true
	}: {
		/** Its own room under the page's last row. The library keeps that itself. */
		room?: boolean;
	} = $props();

	let y = $state(0);
	let h = $state(0);

	function toTop() {
		const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
		// The cell goes as the page passes a screen: focus moves to the bar
		// first, or a keyboard's would drop to the page with it.
		const head = document.querySelector<HTMLElement>('header.bar');
		const first = [...(head?.querySelectorAll<HTMLElement>('a[href], button') ?? [])].find(
			(el) => el.getClientRects().length > 0
		);
		first?.focus({ preventScroll: true });
		scrollTo({ top: 0, behavior: reduced ? 'instant' : 'smooth' });
	}
</script>

<svelte:window bind:scrollY={y} bind:innerHeight={h} />

{#if h > 0 && y > h}
	<button type="button" class="to-top appear" data-focus-mark="in" onclick={toTop} out:leave
		>{m.parts_back_to_top()}</button
	>
	{#if room}<div class="room"></div>{/if}
{/if}

<style>
	/* Ruled on its two inner sides, over the tiles and under the bulk bar and
	   sheets, as the top bar is. */
	.to-top {
		position: fixed;
		right: 0;
		/* Above a failed save's band stack, which covers nothing (doc/WAITING.md). */
		bottom: var(--save-band-h, 0px);
		z-index: 8;
		display: flex;
		align-items: center;
		height: 52px;
		padding: 0 var(--pad) env(safe-area-inset-bottom);
		border: 0;
		border-top: var(--hairline);
		border-left: var(--hairline);
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: var(--type-control);
		white-space: nowrap;
		cursor: pointer;
	}
	.room {
		flex-shrink: 0;
		height: calc(53px + env(safe-area-inset-bottom) + var(--save-band-h, 0px));
	}
	@media (pointer: none) and (min-width: 900px) {
		.to-top,
		.room {
			display: none;
		}
	}
</style>
