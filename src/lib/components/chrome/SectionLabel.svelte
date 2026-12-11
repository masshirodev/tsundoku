<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * `01 — CONTINUE` on the left, a count or the sort on the right. The top
	 * padding differs by position on the screen -- 18px for the first section,
	 * 24px after content -- which is why it is a prop rather than fixed.
	 */
	let {
		index,
		text,
		top = 24,
		extra = '',
		right
	}: {
		index?: number;
		text: string;
		top?: number;
		/** What narrows it, in full ink after the text: " · RATED 4+ · NOT FAV" (doc/FILTERS.md). */
		extra?: string;
		right?: Snippet;
	} = $props();
</script>

<div class="label" style:--label-top="{top}px">
	<div>
		{index != null
			? `${String(index).padStart(2, '0')} — `
			: ''}{text.toUpperCase()}{#if extra}<span class="extra">{` · ${extra}`}</span>{/if}
	</div>
	{#if right}<div class="right">{@render right()}</div>{/if}
</div>

<style>
	.label {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		--label-bottom: 12px;
		padding: var(--tv-label-top, var(--label-top, 24px)) var(--pad) var(--label-bottom);
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.right {
		display: flex;
		align-items: center;
		white-space: nowrap;
	}
	.extra {
		color: var(--text-1);
	}
	.right :global(button) {
		all: unset;
		cursor: pointer;
	}
	/* A link on the right is the label's end cell (the library's
	   OPEN · HISTORY →): it fills the label from its top edge to its bottom
	   one and out to the screen's edge, by taking back the label's own
	   padding, so the label keeps its height and the cell is the label's
	   height (45.6px, past --hit-min). Its one drawn side is the divider; the
	   rules above and below the label close it. */
	.right :global(a) {
		display: flex;
		align-items: center;
		margin: calc(-1 * var(--tv-label-top, var(--label-top, 24px))) calc(-1 * var(--pad))
			calc(-1 * var(--label-bottom)) 0;
		padding: var(--tv-label-top, var(--label-top, 24px)) var(--pad) var(--label-bottom);
		border-left: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.right :global(a:active) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* At 360px a four-digit count (1,284 OPEN · HISTORY →) beside the page's
	   16px on both sides would push 01 — CONTINUE onto a second line. */
	@media (max-width: 599px) {
		.right :global(a) {
			padding-inline: 8px;
		}
	}
	/* The TV's section label is a 36px band (tv.css .sl): 9px under it, none
	   above the rule the content before it already drew. */
	@media (pointer: none) and (min-width: 900px) {
		.label {
			--tv-label-top: 9px;
			align-items: flex-end;
			min-height: 36px;
			--label-bottom: 9px;
		}
		/* A TV insets the CONTINUE rows by its safe margin and frames them:
		   the cell stops at the safe line, over the frame's right side, and
		   closes its end there rather than run into the overscan margin. It
		   stays the 36px band's height, under the TV's --hit-min
		   (doc/design/README.md, "Departures"). */
		.right :global(a) {
			margin-right: 0;
			border-right: var(--hairline);
		}
	}
</style>
