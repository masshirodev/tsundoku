<script lang="ts">
	import { onDestroy, type Snippet } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import ProgressBar from '../content/ProgressBar.svelte';
	import { dismissed, mayDismiss } from './Band.svelte';

	/**
	 * The status band under (or, for reveal, above) the header. Measurements
	 * follow the screen mock rather than the component sketch where the two
	 * disagree -- see doc/design/README.md, "Departures".
	 *
	 * - `reveal`: 52px magenta, `● HIDDEN SHOWN`, an outlined HIDE AGAIN.
	 * - `progress`: panel band, title + detail, a 4px bar, a second meta row,
	 *   and with `cellHref` an accent end cell, full height (doc/BANDS.md).
	 * - `action`: 60px panel band, two stacked lines, an accent action cell,
	 *   and with `ondismiss` `Band`'s plain ✕ cell after it (doc/BANDS.md).
	 * - `info`: 48px panel band, one line, detail on the right.
	 */
	type Kind = 'reveal' | 'progress' | 'action' | 'info';
	let {
		kind,
		title,
		detail,
		detailHref,
		meta,
		metaRight,
		cell,
		cellHref,
		progress,
		action,
		ondismiss,
		dismissLabel,
		children
	}: {
		kind: Kind;
		title: string;
		detail?: string;
		/** Where an action band's detail line leads, when it is a link ("SEE LOG"). */
		detailHref?: string;
		/** Second row of a progress band: its left and right, both prose. */
		meta?: string;
		metaRight?: string;
		/**
		 * A progress band's door (`LOG →`, `NEW →`, `ON THIS PHONE →`): the
		 * band's end cell, its whole height, with its words only; the count
		 * beside it stays prose in `metaRight`.
		 */
		cell?: string;
		cellHref?: string;
		progress?: number;
		/** The action cell: a form button or a link, supplied by the caller. */
		action?: Snippet;
		/**
		 * The `action` kind's ✕ cell, after the action (doc/BANDS.md): what
		 * clearing this band does. `Band`'s cell, with `Band`'s double-tap guard.
		 */
		ondismiss?: () => void;
		/** The ✕'s name when the caller's says more than "Dismiss this band". */
		dismissLabel?: string;
		children?: Snippet;
	} = $props();

	let pressed = false;
	function dismiss(e: MouseEvent) {
		if (!mayDismiss(e.timeStamp)) return;
		pressed = true;
		ondismiss?.();
	}
	// As `Band`: only a ✕ starts the wait, when its band goes.
	onDestroy(() => {
		if (pressed) dismissed();
	});
</script>

{#if kind === 'reveal'}
	<div class="band reveal" role="status">
		<div>● {title}</div>
		{@render action?.()}
	</div>
{:else if kind === 'progress'}
	<div class="band progress" role="status">
		<div class="col">
			<div class="line">
				<div>{title}</div>
				{#if detail}<div class="dim">{detail}</div>{/if}
			</div>
			<ProgressBar value={progress ?? 0} height={4} />
			<div class="line meta">
				<div>{meta}</div>
				{#if metaRight}<div>{metaRight}</div>{/if}
			</div>
		</div>
		{#if cell && cellHref}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller resolves it -->
			<a class="door" href={cellHref} data-focus-mark="in">{cell}</a>
		{/if}
	</div>
{:else if kind === 'action'}
	<div class="band act" role="status">
		<div class="stack">
			<div class="strong">{title}</div>
			{#if detail && detailHref}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller resolves it -->
				<a class="meta" href={detailHref}>{detail}</a>
			{:else if detail}<div class="meta">{detail}</div>{/if}
		</div>
		{#if ondismiss}
			<div class="end">
				{@render action?.()}
				<button
					type="button"
					class="x"
					aria-label={dismissLabel ?? m.band_dismiss()}
					data-focus-mark="in"
					onclick={dismiss}>✕</button
				>
			</div>
		{:else}
			{@render action?.()}
		{/if}
	</div>
{:else}
	<div class="band info" role="status">
		<div>{title}</div>
		{#if detail}<div class="dim">{detail}</div>{/if}
		{@render children?.()}
	</div>
{/if}

<style>
	.band {
		flex-shrink: 0;
		display: flex;
		font: var(--type-control);
	}
	.reveal {
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 52px;
		padding: 0 var(--pad);
		background: var(--reveal);
		color: var(--on-reveal);
		letter-spacing: 0.04em;
	}
	.reveal :global(button) {
		height: 36px;
		padding: 0 14px;
		border: 1.5px solid var(--on-reveal);
		border-radius: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		letter-spacing: inherit;
		cursor: pointer;
	}
	/* A row: the band's column at 16px/10px, then its door, if it has one. */
	.progress {
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.col {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 16px var(--pad);
	}
	/* The door is a cell, as every band's action is (`.act`'s): accent, the
	   band's whole height, out to its edge, its hairline against the column. */
	.door {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		background: var(--accent);
		color: var(--on-accent);
		font: var(--type-control);
		white-space: nowrap;
		text-decoration: none;
	}
	/* One line each, as the mocks draw them: a long title is cut, never wrapped. */
	.line {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		white-space: nowrap;
	}
	.line > :first-child {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.dim {
		color: var(--text-2);
	}
	.meta {
		font: var(--type-meta);
		color: var(--text-2);
	}
	.act {
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 60px;
		padding-left: var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.stack {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}
	/* The band is a fixed 60px: a long detail (every failed series) is cut, never wrapped over its neighbours. */
	.stack > div {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	/* A caller's form wrapper must not break the stretch to the band's height. */
	.act > :global(form) {
		align-self: stretch;
		display: flex;
	}
	/* The action and the ✕ as one block at the band's end: the band spreads
	   its children apart, so without it the action would sit in the middle. */
	.end {
		align-self: stretch;
		display: flex;
		flex-shrink: 0;
	}
	.end > :global(form) {
		display: flex;
	}
	/* Every caller's button and link is the accent cell; the ✕ is not one, and
	   nor is the band's own detail link (SEE LOG, `.meta`), which this rule's
	   higher specificity otherwise painted as one. */
	.act :global(:is(button, a):not(.x):not(.meta)) {
		align-self: stretch;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: var(--type-control);
		white-space: nowrap;
		cursor: pointer;
	}
	/* An action that needs the workstation, offline (Catalogue Links 1a): not accent, dimmed. */
	.act :global(.dimmed) {
		align-self: stretch;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: var(--type-control);
		white-space: nowrap;
		opacity: 0.35;
	}
	/* Band's ✕ cell: 48px, its own hairline, plain, inside the band's height. */
	.x {
		width: 48px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: none;
		color: var(--text-1);
		font: var(--type-control);
		cursor: pointer;
	}
	.x:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.info {
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 48px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
</style>
