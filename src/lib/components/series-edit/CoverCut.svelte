<script lang="ts">
	import { cutBox, dragged, nudged, roomy } from '$lib/library/cover-pick';
	import { m } from '$lib/paraglide/messages';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import CoverTile from './CoverTile.svelte';

	/**
	 * Where a cover is cut (doc/COVERS.md, "The cut"): the tile's frame over the
	 * whole picture, dragged or moved by the arrows along the one side that has
	 * room, with the tile beside it. The frame is a slider along that side, so the
	 * arrow keys of its axis move it and the other two leave it (doc/FOCUS.md).
	 */
	let {
		src,
		cut = $bindable(null),
		hue = 200
	}: { src: string; cut: number | null; hue?: number } = $props();

	let size = $state.raw<{ src: string; w: number; h: number } | null>(null);
	const is = $derived(size?.src === src ? size : null);
	const box = $derived(is ? cutBox(is.w, is.h, cut) : null);
	const way = $derived(is ? roomy(is.w, is.h) : null);
	const place = $derived(cut ?? (way === 'across' ? 0.5 : 0));

	let picture = $state<HTMLElement | null>(null);
	let drag: { pointer: number; from: number; cut: number | null } | null = null;
	const along = (e: PointerEvent) => (way === 'down' ? e.clientY : e.clientX);

	function down(e: PointerEvent) {
		if (!way || (e.pointerType === 'mouse' && e.button !== 0)) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { pointer: e.pointerId, from: along(e), cut };
	}
	function move(e: PointerEvent) {
		if (!drag || drag.pointer !== e.pointerId || !is || !picture) return;
		const shown = way === 'down' ? picture.clientHeight : picture.clientWidth;
		const whole = way === 'down' ? is.h : is.w;
		const moved = ((along(e) - drag.from) / Math.max(1, shown)) * whole;
		if (moved !== 0) cut = dragged(is.w, is.h, drag.cut, moved);
	}
	const up = () => void (drag = null);

	function step(by: -1 | 1) {
		if (is) cut = nudged(is.w, is.h, cut, by);
	}
	function key(e: KeyboardEvent) {
		const keys = way === 'down' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
		const at = keys.indexOf(e.key);
		if (at < 0 || !way) return;
		e.preventDefault();
		step(at === 0 ? -1 : 1);
	}
</script>

<div data-cover-cut>
	<SectionLabel text={m.cover_the_cut()}>
		{#snippet right()}{#if is}<span class="size">{is.w} × {is.h}</span>{/if}{/snippet}
	</SectionLabel>
	<div class="blk">
		<div class="both">
			<div class="picture" class:tall={is !== null && is.h > is.w} bind:this={picture}>
				<img
					{src}
					alt=""
					draggable="false"
					onload={(e) => {
						const img = e.currentTarget as HTMLImageElement;
						size = { src, w: img.naturalWidth, h: img.naturalHeight };
					}}
				/>
				{#if box && is}
					<div
						class="frame"
						class:still={!way}
						role="slider"
						tabindex={way ? 0 : -1}
						aria-label={m.cover_cut_label()}
						aria-orientation={way === 'down' ? 'vertical' : 'horizontal'}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={Math.round(place * 100)}
						aria-disabled={!way}
						style:left="{(box.left / is.w) * 100}%"
						style:top="{(box.top / is.h) * 100}%"
						style:width="{(box.width / is.w) * 100}%"
						style:height="{(box.height / is.h) * 100}%"
						onpointerdown={down}
						onpointermove={move}
						onpointerup={up}
						onpointercancel={up}
						onkeydown={key}
					>
						{#if way}<span class="hand" aria-hidden="true">✥</span>{/if}
					</div>
				{/if}
			</div>
			<div class="beside">
				<span class="small">{m.edit_tile().toUpperCase()}</span>
				<CoverTile {src} {cut} {hue} />
			</div>
		</div>
		<div class="under">
			<button type="button" disabled={!way || place <= 0} onclick={() => step(-1)}
				>{way === 'down' ? m.cover_cut_up() : m.cover_cut_left()}</button
			>
			<button type="button" disabled={!way || place >= 1} onclick={() => step(1)}
				>{way === 'down' ? m.cover_cut_down() : m.cover_cut_right()}</button
			>
			<button type="button" disabled={cut === null} onclick={() => (cut = null)}
				>{m.cover_cut_reset()}</button
			>
		</div>
	</div>
	<p class="small note">
		{!is || way
			? way === 'across'
				? m.cover_cut_note_wide()
				: m.cover_cut_note()
			: m.cover_cut_whole()}
	</p>
</div>

<style>
	.size {
		font: var(--type-meta);
		letter-spacing: normal;
		color: var(--text-2);
	}
	.blk {
		border: var(--hairline);
	}
	.both {
		display: flex;
		align-items: flex-start;
		gap: 24px;
		padding: 18px 18px 30px;
	}
	.picture {
		position: relative;
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		line-height: 0;
	}
	img {
		display: block;
		max-width: 100%;
		max-height: 300px;
	}
	.frame {
		position: absolute;
		box-sizing: border-box;
		/* The rest of the picture, dimmed: the shade ends at the picture's edge. */
		box-shadow: 0 0 0 2000px var(--scrim);
		outline: 2px solid var(--text-1);
		outline-offset: -2px;
		cursor: grab;
		/* A drag moves the frame, never the sheet under the finger. */
		touch-action: none;
	}
	.frame:active {
		cursor: grabbing;
	}
	.frame.still {
		cursor: default;
	}
	.frame:focus-visible {
		outline: 4px solid var(--accent);
		outline-offset: -4px;
	}
	.hand {
		position: absolute;
		left: 50%;
		bottom: 8px;
		transform: translateX(-50%);
		display: flex;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 32px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 14px/1 var(--font-mono);
	}
	.beside {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 120px;
	}
	.small {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.note {
		margin: 8px 0 0;
	}
	.under {
		display: flex;
		border-top: var(--hairline);
	}
	.under button {
		flex: 1;
		min-width: 0;
		min-height: 48px;
		padding: 8px 12px;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.under button + button {
		border-left: var(--hairline);
	}
	.under button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.under button:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	@media (max-width: 599px) {
		.both {
			flex-direction: column;
			padding: 18px 12px 24px;
		}
		.beside {
			width: 96px;
		}
		.under button {
			padding: 8px 6px;
		}
	}
</style>
