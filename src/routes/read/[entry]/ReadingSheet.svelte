<script lang="ts">
	import { leave } from '$lib/motion';
	import { lockPage } from '$lib/scroll-lock';
	import HelpSheet from '$lib/components/help/HelpSheet.svelte';
	import { resolve } from '$app/paths';
	import { modeName, type Fit, type Mode, type Wide } from '$lib/reader/reader';
	import type { BlocksShown } from '$lib/ocr/blocks';
	import { resetZoom, stepZoom, zoomLabel } from '$lib/reader/zoom';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import { focusScope } from '$lib/focus';
	import { MediaQuery } from 'svelte/reactivity';
	import { TV } from '$lib/device.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * READING: mode, fit, spreads, crop
	 * borders, wide pages, sides, dim
	 * and the rating, over a scrim. A row that doesn't apply is dimmed with the
	 * reason, not removed, so the sheet doesn't jump when MODE changes (the
	 * addendum's rule). Mode is this session's until REMEMBER makes it the
	 * series'; fit, spreads, crop, wide pages, sides and dim belong to the device.
	 *
	 * On a TV it is a focus scope and a 420px panel from the right:
	 * the pad lands on the mode in use, ← → step between a row's
	 * values and ↑ ↓ move between rows, and the pages stay in view at the left.
	 */
	let {
		mode,
		seriesMode,
		seriesModeUnsaved = false,
		fit,
		spreads,
		sides,
		wide,
		crop,
		landscape,
		dim,
		cursor,
		zoom = 1,
		keptZoom = 1,
		doublePage = false,
		rating,
		ratingUnsaved = false,
		ratingWaits = false,
		blocks = null,
		onblocks = () => undefined,
		onmode,
		onremember,
		onfit,
		onspreads,
		onsides,
		onwide,
		oncrop,
		ondim,
		onzoom = () => undefined,
		onkeepzoom = () => undefined,
		oncursor,
		onrate,
		onclose
	}: {
		mode: Mode;
		/** What the series reads as: its own direction, or its kind's default. */
		seriesMode: Mode;
		/**
		 * The series' mode is not stored: a REMEMBER waiting on the device, or
		 * failed (doc/OFFLINE.md, "Saves on it"). SERIES DEFAULT is marked.
		 */
		seriesModeUnsaved?: boolean;
		fit: Fit;
		spreads: boolean;
		/** Vertical: each side's margin, percent of the screen's width. */
		sides: number;
		/** A wide page outside spreads: whole, in halves, or turned. */
		wide: Wide;
		/** Paged: each page's plain border cropped away. */
		crop: boolean;
		landscape: boolean;
		/** 0 to 0.8. */
		dim: number;
		/** CURSOR: the device's, shared with the text reader. */
		cursor: boolean;
		/** The session's zoom and the kept one for this mode on this screen (doc/READER.md, "Zoom"). */
		zoom?: number;
		keptZoom?: number;
		/** The screen shows a double page, whose zoom is its own (doc/READER.md, "Zoom"). */
		doublePage?: boolean;
		rating: number;
		/**
		 * The rating is not stored: NOT SAVED, or, with `ratingWaits`, WAITING
		 * TO SEND while it waits on the device (doc/OFFLINE.md, "Saves on it").
		 */
		ratingUnsaved?: boolean;
		ratingWaits?: boolean;
		/** A Japanese series: when its text blocks are outlined (doc/JAPANESE.md). Null hides the row. */
		blocks?: BlocksShown | null;
		onblocks?: (b: BlocksShown) => void;
		onmode: (m: Mode) => void;
		onremember: () => void;
		onfit: (f: Fit) => void;
		onspreads: (on: boolean) => void;
		onsides: (percent: number) => void;
		onwide: (w: Wide) => void;
		oncrop: (on: boolean) => void;
		ondim: (d: number) => void;
		onzoom?: (z: number) => void;
		onkeepzoom?: () => void;
		oncursor: (on: boolean) => void;
		onrate: (r: number) => void;
		onclose: () => void;
	} = $props();

	const MODES: Mode[] = ['rtl', 'ltr', 'vertical'];
	// Words as functions, called where drawn: the language is per request (doc/I18N.md).
	const FITS: [Fit, () => string][] = [
		['width', m.settings_opt_width],
		['height', m.settings_opt_height],
		['screen', m.settings_opt_screen]
	];
	const SIDES = [0, 10, 20, 30];
	const BLOCKS: [BlocksShown, () => string][] = [
		['controls', m.settings_opt_with_controls],
		['always', m.settings_opt_always],
		['never', m.settings_opt_never]
	];
	const WIDES: [Wide, () => string][] = [
		['fit', m.settings_opt_whole],
		['split', m.settings_opt_split],
		['rotate', m.settings_opt_rotate]
	];
	const paged = $derived(mode !== 'vertical');
	const spreadsApply = $derived(paged && landscape);
	/** Wide pages are treated only where spreads aren't showing them whole. */
	const wideApplies = $derived(paged && !(spreadsApply && spreads));

	/** READING's "?": its rows give way to 02 — READING's In short (doc/HELP.md). */
	let asking = $state(false);
	const tvScreen = new MediaQuery(TV, false);
	/** Only a mouse draws a cursor: a phone, a tablet and a TV leave the row out. */
	const pointerFine = new MediaQuery('(pointer: fine)', false);

	let dimTrack = $state<HTMLElement | null>(null);
	let sliding = false;
	function dimAt(e: PointerEvent) {
		if (!dimTrack) return;
		const r = dimTrack.getBoundingClientRect();
		ondim(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 80) / 100);
	}

	// Drawn only while open: the page under its scrim holds still for as long
	// as it is, as under a Sheet (src/lib/scroll-lock.ts).
	$effect(() => lockPage());
</script>

<button
	type="button"
	class="scrim appear"
	aria-label={m.reader_sheet_close_aria()}
	onclick={onclose}
	out:leave
></button>
<div
	class="sheet rise"
	out:leave={'down'}
	role="dialog"
	aria-label={m.reader_sheet_aria()}
	use:focusScope
>
	{#if asking}
		<!-- READING's "?" (doc/HELP.md): the same sheet changes,
		     rather than a second one stacking on it; ← READING brings the rows back. -->
		<HelpSheet content topic="reading" at={m.reader_sheet_help_at()} {onclose}>
			{#snippet back()}
				<button type="button" class="back-r" onclick={() => (asking = false)}
					><span class="arrow">←</span>{m.reader_sheet_title()}</button
				>
			{/snippet}
		</HelpSheet>
	{:else}
		<div class="head">
			<div class="h">{m.reader_sheet_title()}</div>
			<button
				type="button"
				class="x ask"
				aria-label={m.reader_sheet_help_aria()}
				data-focus-mark="in"
				onclick={() => (asking = true)}>?</button
			>
			<button
				type="button"
				class="x"
				aria-label={m.chrome_close()}
				data-focus-mark="in"
				onclick={onclose}>✕</button
			>
		</div>

		<div class="row">
			<div class="label">{m.settings_row_mode()}</div>
			<div class="body col">
				<div class="seg" role="radiogroup" aria-label={m.reader_sheet_mode_aria()}>
					{#each MODES as md (md)}
						<button
							type="button"
							role="radio"
							aria-checked={mode === md}
							class:on={mode === md}
							data-focus-mark="in"
							data-focus-start={mode === md ? '' : undefined}
							onclick={() => onmode(md)}>{modeName(md)}</button
						>
					{/each}
				</div>
				<div class="under">
					<span class="note" class:waits={seriesModeUnsaved}
						>{m.reader_sheet_series_default({ mode: modeName(seriesMode) })}</span
					>
					{#if mode !== seriesMode}
						<button type="button" class="remember" onclick={onremember}
							>{m.reader_sheet_remember({ mode: modeName(mode) })}</button
						>
					{/if}
				</div>
			</div>
		</div>

		<div class="row">
			<div class="label">{m.settings_row_fit()}</div>
			<div class="body col" class:off={!paged}>
				<div class="seg" role="radiogroup" aria-label={m.reader_sheet_fit_aria()}>
					{#each FITS as [f, name] (f)}
						<button
							type="button"
							role="radio"
							aria-checked={paged ? fit === f : f === 'width'}
							class:on={paged ? fit === f : f === 'width'}
							disabled={!paged}
							data-focus-mark="in"
							onclick={() => onfit(f)}>{name()}</button
						>
					{/each}
				</div>
				{#if !paged}<div class="under">
						<span class="note">{m.reader_sheet_vertical_fits_width()}</span>
					</div>{/if}
			</div>
		</div>

		<div class="row">
			<div class="label">{m.settings_row_spreads()}</div>
			<div class="body split" class:off={!spreadsApply}>
				<button
					type="button"
					class="switch"
					role="switch"
					aria-checked={spreads}
					disabled={!spreadsApply}
					onclick={() => onspreads(!spreads)}
				>
					<span class="track" class:on={spreads}><span class="knob"></span></span>
					<span>{spreads ? m.settings_on() : m.settings_off()}</span>
				</button>
				<span class="note"
					>{paged ? m.reader_sheet_landscape_only() : m.reader_sheet_paged_only()}</span
				>
			</div>
		</div>

		<!-- White or black margins around the art, measured on the workstation. -->
		<div class="row">
			<div class="label">{m.settings_row_crop()}</div>
			<div class="body split" class:off={!paged}>
				<button
					type="button"
					class="switch"
					role="switch"
					aria-checked={paged && crop}
					disabled={!paged}
					onclick={() => oncrop(!crop)}
				>
					<span class="track" class:on={paged && crop}><span class="knob"></span></span>
					<span>{paged && crop ? m.settings_on() : m.settings_off()}</span>
				</button>
				<span class="note"
					>{paged ? m.reader_sheet_white_or_black() : m.reader_sheet_paged_only()}</span
				>
			</div>
		</div>

		<!-- A page wider than it is tall, on a screen showing one page: split it or turn it. -->
		<div class="row">
			<div class="label">{m.settings_row_wide()}</div>
			<div class="body col" class:off={!wideApplies}>
				<div class="seg" role="radiogroup" aria-label={m.reader_sheet_wide_aria()}>
					{#each WIDES as [w, name] (w)}
						<button
							type="button"
							role="radio"
							aria-checked={wideApplies && wide === w}
							class:on={wideApplies && wide === w}
							disabled={!wideApplies}
							data-focus-mark="in"
							onclick={() => onwide(w)}>{name()}</button
						>
					{/each}
				</div>
				{#if !wideApplies}
					<div class="under">
						<span class="note"
							>{paged ? m.reader_sheet_spreads_whole() : m.reader_sheet_paged_only()}</span
						>
					</div>
				{/if}
			</div>
		</div>

		<!-- A strip fit to the width of a landscape tablet is enormous: margins bring it in. -->
		<div class="row">
			<div class="label">{m.settings_row_sides()}</div>
			<div class="body col" class:off={paged}>
				<div class="seg" role="radiogroup" aria-label={m.reader_sheet_sides_aria()}>
					{#each SIDES as n (n)}
						<button
							type="button"
							role="radio"
							aria-checked={!paged && sides === n}
							class:on={!paged && sides === n}
							disabled={paged}
							data-focus-mark="in"
							onclick={() => onsides(n)}>{n === 0 ? m.settings_opt_none() : `${n}%`}</button
						>
					{/each}
				</div>
				{#if paged}<div class="under">
						<span class="note">{m.settings_meta_vertical_only()}</span>
					</div>{/if}
			</div>
		</div>

		<!-- Zoom: − and + step, RESET goes to the kept zoom and then 100%,
	     KEEP makes this one where every series of this mode starts on this screen. -->
		<div class="row">
			<div class="label">{m.settings_row_zoom()}</div>
			<div class="body col">
				<div class="seg" role="group" aria-label={m.reader_sheet_zoom_aria()}>
					<button
						type="button"
						aria-label={m.reader_sheet_zoom_out()}
						data-focus-mark="in"
						onclick={() => onzoom(stepZoom(zoom, -1))}>−</button
					>
					<span class="zval" aria-live="polite">{zoomLabel(zoom)}</span>
					<button
						type="button"
						aria-label={m.reader_sheet_zoom_in()}
						data-focus-mark="in"
						onclick={() => onzoom(stepZoom(zoom, 1))}>+</button
					>
					<button
						type="button"
						disabled={zoom === 1 && keptZoom === 1}
						data-focus-mark="in"
						onclick={() => onzoom(resetZoom(zoom, keptZoom))}>{m.settings_reset()}</button
					>
				</div>
				<div class="under">
					<span class="note"
						>{doublePage ? `${m.reader_sheet_double_page()} · ` : ''}{zoom === keptZoom
							? doublePage
								? m.reader_sheet_zoom_every_double()
								: paged
									? m.reader_sheet_zoom_every_paged()
									: m.reader_sheet_zoom_every_vertical()
							: m.reader_sheet_zoom_kept({ zoom: zoomLabel(keptZoom) })}</span
					>
					{#if zoom !== keptZoom}
						<button type="button" class="remember" onclick={onkeepzoom}
							>{doublePage
								? m.reader_sheet_keep_double()
								: paged
									? m.reader_sheet_keep_paged()
									: m.reader_sheet_keep_vertical()}</button
						>
					{/if}
				</div>
			</div>
		</div>

		{#if blocks}
			<!-- Japanese: where the OCR'd text blocks are, outlined. A tap on one looks it up either way. -->
			<div class="row">
				<div class="label">{m.settings_row_blocks()}</div>
				<div class="body col">
					<div class="seg" role="radiogroup" aria-label={m.reader_sheet_blocks_aria()}>
						{#each BLOCKS as [b, name] (b)}
							<button
								type="button"
								role="radio"
								aria-checked={blocks === b}
								class:on={blocks === b}
								data-focus-mark="in"
								onclick={() => onblocks(b)}>{name()}</button
							>
						{/each}
					</div>
					<div class="under"><span class="note">{m.reader_sheet_blocks_note()}</span></div>
				</div>
			</div>
		{/if}

		{#if pointerFine.current}
			<!-- CURSOR: the cursor goes after three seconds still, and
			     a move or a press brings it back. Only where there is a mouse. -->
			<div class="row">
				<div class="label">{m.settings_row_cursor()}</div>
				<div class="body split">
					<button
						type="button"
						class="switch"
						role="switch"
						aria-checked={cursor}
						data-focus-mark="in"
						onclick={() => oncursor(!cursor)}
					>
						<span class="track" class:on={cursor}><span class="knob"></span></span>
						<span>{cursor ? m.settings_on() : m.settings_off()}</span>
					</button>
					<span class="note">{m.reader_sheet_cursor_note()}</span>
				</div>
			</div>
		{/if}

		<div class="row dim">
			<div class="label">{m.settings_row_dim()}</div>
			<div class="body split">
				<div
					class="dimtrack"
					bind:this={dimTrack}
					role="slider"
					tabindex="0"
					aria-label={m.reader_sheet_dim_aria()}
					aria-valuemin={0}
					aria-valuemax={80}
					aria-valuenow={Math.round(dim * 100)}
					data-focus-adjust={tvScreen.current ? '' : undefined}
					onpointerdown={(e) => {
						sliding = true;
						(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
						dimAt(e);
					}}
					onpointermove={(e) => sliding && dimAt(e)}
					onpointerup={() => (sliding = false)}
					onkeydown={(e) => {
						if (e.key === 'ArrowRight') ondim(Math.min(0.8, Math.round((dim + 0.05) * 100) / 100));
						if (e.key === 'ArrowLeft') ondim(Math.max(0, Math.round((dim - 0.05) * 100) / 100));
					}}
				>
					<div class="dimfill" style:width="{(dim / 0.8) * 100}%"></div>
					<div class="dimthumb" style:left="{(dim / 0.8) * 100}%"></div>
				</div>
				<span class="pct">{Math.round(dim * 100)}%</span>
			</div>
		</div>

		<!-- Ratings out of 10: the blocky slider, as on the series screen. -->
		<RatingSlider
			value={rating}
			borderTop={false}
			fontSize={15}
			unsaved={ratingUnsaved}
			waits={ratingWaits}
			onchange={onrate}
		/>
		<!-- ALL SETTINGS →: the page, at this sheet's section (readerSheet). -->
		<a class="all-settings" href="{resolve('/settings')}?section=images"
			><span>{m.reader_sheet_all_settings()}</span><span class="n"
				>{m.reader_sheet_all_settings_note()}</span
			></a
		>
		<div class="foot"></div>
	{/if}
</div>

<style>
	.all-settings {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 64px;
		padding: 0 var(--pad, 24px);
		border-top: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 14px var(--font-mono);
	}
	.all-settings .n {
		font-weight: 400;
		font-size: 13px;
		color: var(--text-2);
		text-align: right;
	}
	button {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	button:disabled {
		cursor: default;
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		background: var(--scrim);
	}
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
		/* A focused row stops under the sticky head, not beneath it. */
		scroll-padding-top: 56px;
	}
	/* The sheet is a column capped at 90dvh that scrolls: nothing in it may
	   shrink to fit, or every row is squeezed to its min-height and a segmented
	   row's 48px cells become 20px strips. The head stays at the top as
	   the rows scroll under it, so ✕ is always reachable: it needs the
	   sheet's own ground, or a row would show through it. */
	.head {
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--surface-page);
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.h {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.x {
		padding: 0 24px;
		border-left: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	/* The "?" before ✕: a cell like it (Help Calls, D). */
	.x.ask {
		width: 56px;
		padding: 0;
	}
	.back-r {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 0 16px;
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}
	.back-r .arrow {
		font-size: 17px;
	}
	.row {
		display: flex;
		flex-shrink: 0;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.row.dim {
		min-height: 72px;
	}
	.label {
		display: flex;
		align-items: center;
		width: 120px;
		flex-shrink: 0;
		padding: 0 24px;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.body {
		flex: 1;
		min-width: 0;
		padding: 14px 18px;
	}
	.body.off {
		opacity: 0.4;
	}
	.col {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.split {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 18px;
		padding-top: 0;
		padding-bottom: 0;
	}
	.seg {
		display: flex;
		flex-shrink: 0;
		height: 48px;
		border: 1px solid var(--line-2);
	}
	.seg button {
		flex: 1;
		border-right: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
	}
	.seg button:last-child {
		border-right: 0;
	}
	.zval {
		flex: 1.4;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
	}
	.seg button.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.under {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
	}
	.note {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	/*
	 * The series' value is not stored yet (a REMEMBER waiting on the device,
	 * or failed): the waiting mark's text tag (src/lib/styles/waiting.css).
	 */
	.note.waits {
		text-decoration: underline;
		text-underline-offset: 4px;
		text-decoration-style: var(--waiting-dash);
		text-decoration-color: var(--waiting-ink);
	}
	.remember {
		display: flex;
		align-items: center;
		height: 44px;
		padding: 0 16px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 14px var(--font-mono);
	}
	.switch {
		display: flex;
		align-items: center;
		gap: 12px;
		font: 500 15px var(--font-mono);
	}
	.track {
		position: relative;
		width: 44px;
		height: 24px;
		border: 1px solid var(--line-2);
	}
	.knob {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		background: var(--text-2);
	}
	.track.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	.track.on .knob {
		left: 22px;
		background: var(--on-accent);
	}
	.dimtrack {
		position: relative;
		flex: 1;
		height: 4px;
		background: var(--line-1);
		touch-action: none;
		cursor: pointer;
	}
	.dimtrack::before {
		content: '';
		position: absolute;
		inset: -20px 0;
	}
	.dimfill {
		height: 4px;
		background: var(--accent);
	}
	.dimthumb {
		position: absolute;
		top: -10px;
		width: 4px;
		height: 24px;
		margin-left: -2px;
		background: var(--text-1);
	}
	.pct {
		width: 44px;
		text-align: right;
		font: 500 14px var(--font-mono);
	}
	.foot {
		height: 24px;
		flex-shrink: 0;
	}
	/* On a TV, READING is a panel from the right: the pages
	   stay in view at the left and change as a row does, and the panel is the
	   same 420px the other sheets are (Sheet.svelte), with the same 48px right
	   side -- that padding is what makes its content 372px wide. */
	@media (pointer: none) and (min-width: 900px) {
		.sheet {
			left: auto;
			right: 0;
			top: 0;
			bottom: 0;
			width: var(--tv-panel-w);
			max-height: none;
			height: 100dvh;
			border-top: 0;
			border-left: var(--rule-strong);
			padding: var(--safe-y) var(--pad) var(--safe-y) 0;
		}
	}
	@media (max-width: 599px) {
		.label {
			width: 88px;
			padding: 0 14px;
		}
	}
</style>
