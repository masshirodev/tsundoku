<script lang="ts">
	import Cover from '$lib/components/content/Cover.svelte';
	import Badge from '$lib/components/content/Badge.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { Tile } from '$lib/server/opds/views';

	/**
	 * A book on a server's page: its cover, its title, and its volume and
	 * format (VOL. 12 · CBZ), as a source's result tile is drawn
	 * (ResultTile.svelte). IN LIBRARY sits in FAV's corner; a book whose format
	 * tsundoku doesn't read yet says NOT READ YET, and is still listed.
	 */
	let { tile, href, hue }: { tile: Tile; href: string; hue: number } = $props();
	const meta = $derived(
		[
			tile.vol ? m.opds_vol({ n: tile.vol }) : null,
			tile.format,
			tile.notRead ? m.opds_not_read_yet() : null
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the page builds href from resolve() -->
<a class="tile" {href} data-focus-id={`opds-${tile.id}`}>
	<Cover src={tile.cover} {hue}>
		{#if tile.inLibrary}<Badge tone="accent" corner="top-right">{m.opds_in_library()}</Badge>{/if}
	</Cover>
	<span class="t">{tile.title}</span>
	<span class="m">{meta}</span>
</a>

<style>
	/* The board Server-Landscape's literals; colours are tokens. The grid's
	   own background draws the rules between tiles. */
	.tile {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		padding: 10px;
		background: var(--surface-page);
		color: var(--text-1);
		text-decoration: none;
	}
	.tile:focus-visible :global(.cover) {
		box-shadow: var(--focus-ring);
	}
	.tile:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.t,
	.m {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}
	.t {
		height: 32px;
		font: 500 13px/1.25 var(--font-sans);
	}
	.m {
		font: 400 11px/1.3 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.tile:active .m {
		color: inherit;
	}
</style>
