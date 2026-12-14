<script lang="ts">
	import { cutBox } from '$lib/library/cover-pick';
	import { coverPlaceholder } from '$lib/library/cover';

	/**
	 * A picture as the tile it will be (doc/COVERS.md, "The cut"), before the
	 * server has made one: the same piece of it, from the same `cutBox`.
	 */
	let { src, cut, hue = 200 }: { src: string | null; cut: number | null; hue?: number } = $props();

	/** Its size, and whose: the last picture's says nothing of the next one. */
	let size = $state.raw<{ src: string; w: number; h: number } | null>(null);
	const box = $derived(size && size.src === src ? cutBox(size.w, size.h, cut) : null);
</script>

<div class="tile" data-cover-tile style:background={coverPlaceholder(hue)}>
	{#if src}
		<img
			{src}
			alt=""
			draggable="false"
			class:there={box !== null}
			style:width={box && size ? `${(size.w / box.width) * 100}%` : undefined}
			style:height={box && size ? `${(size.h / box.height) * 100}%` : undefined}
			style:left={box ? `${(-box.left / box.width) * 100}%` : undefined}
			style:top={box ? `${(-box.top / box.height) * 100}%` : undefined}
			onload={(e) => {
				const img = e.currentTarget as HTMLImageElement;
				size = { src: src!, w: img.naturalWidth, h: img.naturalHeight };
			}}
		/>
	{/if}
</div>

<style>
	.tile {
		position: relative;
		width: 100%;
		aspect-ratio: var(--cover-ratio);
		overflow: hidden;
	}
	img {
		position: absolute;
		max-width: none;
		visibility: hidden;
	}
	img.there {
		visibility: visible;
	}
</style>
