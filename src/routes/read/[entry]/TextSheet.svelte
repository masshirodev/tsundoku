<script lang="ts">
	import { leave } from '$lib/motion';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { resolve } from '$app/paths';
	import RatingSlider from '$lib/components/controls/RatingSlider.svelte';
	import {
		LINES,
		SIZE_MAX,
		SIZE_MIN,
		TEXT_DIRECTIONS,
		TEXT_FONTS,
		TEXT_WIDTHS,
		fontOf,
		textDirectionName,
		textWidthName,
		loadReadingFonts,
		type Furigana,
		type Layout,
		type Margins,
		type TextDirection,
		type TextFont,
		type TextSettings,
		type TextWidth,
		type Theme
	} from '$lib/reader/text';
	import { focusScope } from '$lib/focus';
	import { MediaQuery } from 'svelte/reactivity';
	import { TV } from '$lib/device.svelte';

	/**
	 * READING for text (Index Text Reader 1c, "sheet"): the image reader's sheet
	 * with rows for type. No scrim, so size and spacing change in view as
	 * they're set. LAYOUT and DIRECTION are the series' (REMEMBER keeps each);
	 * everything below them belongs to the device. A row that doesn't apply is dimmed with the
	 * reason, not removed, so the sheet never jumps.
	 *
	 * On a TV it is a focus scope and a panel from the right, as the image
	 * reader's READING is: the pad lands on the layout in use, and ↑ ↓
	 * walk the rows.
	 */
	let {
		layout,
		seriesLayout,
		seriesLayoutUnsaved = false,
		settings,
		size,
		lineHeight,
		landscape,
		vertical,
		direction,
		seriesDirection,
		seriesDirectionUnsaved = false,
		width,
		dim,
		cursor,
		rating,
		ratingUnsaved = false,
		ratingWaits = false,
		onlayout,
		onremember,
		ondirection,
		onrememberdirection,
		onwidth,
		onsettings,
		ondim,
		oncursor,
		onrate,
		onclose
	}: {
		layout: Layout;
		seriesLayout: Layout;
		/**
		 * The series' layout, or its direction, is not stored: a REMEMBER
		 * waiting on the device, or failed (doc/OFFLINE.md, "Saves on it").
		 * Its SERIES DEFAULT note is marked.
		 */
		seriesLayoutUnsaved?: boolean;
		settings: TextSettings;
		/** The size and line height in use, the device's defaults included. */
		size: number;
		lineHeight: number;
		landscape: boolean;
		vertical: boolean;
		/** Which way PAGED turns, this session's and the series'. */
		direction: TextDirection;
		seriesDirection: TextDirection;
		seriesDirectionUnsaved?: boolean;
		/** WIDTH: this series' own, else the device's last choice. */
		width: TextWidth;
		dim: number;
		/** CURSOR: the device's, shared with the image reader. */
		cursor: boolean;
		rating: number;
		/**
		 * The rating is not stored: NOT SAVED, or, with `ratingWaits`, WAITING
		 * TO SEND while it waits on the device (doc/OFFLINE.md, "Saves on it").
		 */
		ratingUnsaved?: boolean;
		ratingWaits?: boolean;
		onlayout: (l: Layout) => void;
		onremember: () => void;
		ondirection: (d: TextDirection) => void;
		onrememberdirection: () => void;
		onwidth: (w: TextWidth) => void;
		onsettings: (s: Partial<TextSettings>) => void;
		ondim: (d: number) => void;
		oncursor: (on: boolean) => void;
		onrate: (r: number) => void;
		onclose: () => void;
	} = $props();

	// Words as functions, called where drawn: the language is per request (doc/I18N.md).
	const LAYOUTS: [Layout, () => string][] = [
		['paged', m.settings_opt_paged],
		['scroll', m.settings_opt_scroll]
	];
	const layoutName = (l: Layout) => LAYOUTS.find(([v]) => v === l)![1]();
	const THEMES: [Theme, () => string][] = [
		['dark', m.settings_opt_dark],
		['paper', m.settings_opt_paper]
	];
	// A font's name is its own, in every language.
	const FONTS: [TextFont, () => string][] = TEXT_FONTS.map((f) => [f.id, () => f.name]);
	// Each name is drawn in its own font, so the row declares the lazy
	// faces while it is open: a face's file is fetched only for what is drawn.
	$effect(() => void loadReadingFonts());
	const MARGINS: [Margins, () => string][] = [
		['narrow', m.settings_opt_narrow],
		['normal', m.settings_opt_normal],
		['wide', m.settings_opt_wide]
	];
	const FURIGANA: [Furigana, () => string][] = [
		['all', m.settings_opt_all],
		['unknown', m.settings_opt_unknown],
		['none', m.settings_opt_none]
	];
	const columnsApply = $derived(landscape && layout === 'paged' && !vertical);
	/**
	 * DIRECTION turns a horizontal book's pages: not in SCROLL, which
	 * never turns, nor in vertical Japanese, which always reads R→L. Dimmed
	 * with the reason there, as the image sheet's PAGED ONLY rows are.
	 */
	const directionApplies = $derived(layout === 'paged' && !vertical);
	/** What the row shows: vertical Japanese is R→L whatever the series says. */
	const directionShown = $derived<TextDirection>(vertical ? 'rtl' : direction);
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
</script>

<div
	class="sheet rise"
	out:leave={'down'}
	role="dialog"
	aria-label={m.reader_sheet_aria()}
	use:focusScope
>
	<div class="head">
		<div class="h">{m.reader_sheet_title()}</div>
		<button
			type="button"
			class="x"
			aria-label={m.chrome_close()}
			data-focus-mark="in"
			onclick={onclose}>✕</button
		>
	</div>

	<div class="row">
		<div class="label">{m.settings_row_layout()}</div>
		<div class="body col">
			<div class="seg" role="radiogroup" aria-label={m.reader_tui_layout_aria()}>
				{#each LAYOUTS as [l, name] (l)}
					<button
						type="button"
						role="radio"
						aria-checked={layout === l}
						class:on={layout === l}
						data-focus-mark="in"
						data-focus-start={layout === l ? '' : undefined}
						onclick={() => onlayout(l)}>{name()}</button
					>
				{/each}
			</div>
			<div class="under">
				<span class="note" class:waits={seriesLayoutUnsaved}
					>{m.reader_sheet_series_default({ mode: layoutName(seriesLayout) })}</span
				>
				{#if layout !== seriesLayout}
					<button type="button" class="remember" onclick={onremember}
						>{m.reader_sheet_remember({ mode: layoutName(layout) })}</button
					>
				{/if}
			</div>
		</div>
	</div>

	<div class="row">
		<div class="label">{m.reader_tui_direction()}</div>
		<div class="body col" class:off={!directionApplies}>
			<div class="seg" role="radiogroup" aria-label={m.reader_tui_direction_aria()}>
				{#each TEXT_DIRECTIONS as [d] (d)}
					<button
						type="button"
						role="radio"
						aria-checked={directionShown === d}
						class:on={directionShown === d}
						disabled={!directionApplies}
						data-focus-mark="in"
						onclick={() => ondirection(d)}>{textDirectionName(d)}</button
					>
				{/each}
			</div>
			<div class="under">
				{#if !directionApplies}
					<span class="note"
						>{vertical ? m.reader_tui_vertical_reads_rtl() : m.reader_sheet_paged_only()}</span
					>
				{:else}
					<!-- Only SERIES DEFAULT is marked: PAGED ONLY says nothing of what is stored. -->
					<span class="note" class:waits={seriesDirectionUnsaved}
						>{m.reader_sheet_series_default({ mode: textDirectionName(seriesDirection) })}</span
					>
					{#if direction !== seriesDirection}
						<button type="button" class="remember" onclick={onrememberdirection}
							>{m.reader_sheet_remember({ mode: textDirectionName(direction) })}</button
						>
					{/if}
				{/if}
			</div>
		</div>
	</div>

	<div class="row">
		<div class="label">{m.settings_row_columns()}</div>
		<div class="body split" class:off={!columnsApply}>
			<button
				type="button"
				class="switch"
				role="switch"
				aria-checked={settings.columns}
				disabled={!columnsApply}
				onclick={() => onsettings({ columns: !settings.columns })}
			>
				<span class="track" class:on={settings.columns}><span class="knob"></span></span>
				<span>{settings.columns ? m.settings_on() : m.settings_off()}</span>
			</button>
			<span class="note"
				>{vertical ? m.reader_tui_horizontal_only() : m.reader_sheet_landscape_only()}</span
			>
		</div>
	</div>

	{#snippet seg(
		label: string,
		opts: [string, () => string][],
		on: string,
		pick: (v: string) => void,
		fonts = false
	)}
		<div class="row">
			<div class="label">{label}</div>
			<div class="body col">
				<div class="seg" class:fonts role="radiogroup" aria-label={label}>
					{#each opts as [v, name] (v)}
						<button
							type="button"
							role="radio"
							aria-checked={on === v}
							class:on={on === v}
							data-focus-mark="in"
							style:font-family={fonts ? fontOf(v as TextFont).family : undefined}
							onclick={() => pick(v)}>{name()}</button
						>
					{/each}
				</div>
			</div>
		</div>
	{/snippet}

	{@render seg(m.settings_row_theme(), THEMES, settings.theme, (theme) =>
		onsettings({ theme: theme as Theme })
	)}
	{@render seg(
		m.reader_tui_font(),
		FONTS,
		settings.font,
		(font) => onsettings({ font: font as TextFont }),
		true
	)}

	<div class="row">
		<div class="label">{m.settings_row_size()}</div>
		<div class="body col">
			<div class="seg" role="group" aria-label={m.reader_tui_size_aria()}>
				<button
					type="button"
					aria-label={m.settings_smaller()}
					disabled={size <= SIZE_MIN}
					data-focus-mark="in"
					onclick={() => onsettings({ size: Math.max(SIZE_MIN, size - 1) })}>A −</button
				>
				<button
					type="button"
					class="on"
					aria-label={m.reader_tui_device_default()}
					data-focus-mark="in"
					onclick={() => onsettings({ size: null, line: null })}
					>{m.settings_value_px({ n: num(size) })}</button
				>
				<button
					type="button"
					aria-label={m.settings_larger()}
					disabled={size >= SIZE_MAX}
					data-focus-mark="in"
					onclick={() => onsettings({ size: Math.min(SIZE_MAX, size + 1) })}>A +</button
				>
			</div>
		</div>
	</div>

	{@render seg(
		m.reader_tui_line(),
		LINES.map((l) => [l.toFixed(1), () => l.toFixed(1)] as [string, () => string]),
		LINES.reduce((a, b) => (Math.abs(b - lineHeight) < Math.abs(a - lineHeight) ? b : a)).toFixed(
			1
		),
		(line) => onsettings({ line: Number(line) })
	)}
	{@render seg(m.settings_row_margins(), MARGINS, settings.margins, (margins) =>
		onsettings({ margins: margins as Margins })
	)}

	<!-- WIDTH: how much of the screen the text takes, or a centred page of
	     A4's proportion. The SIDES row's look, for text: on a PC the full column
	     was a line too long. The series keeps it, and it is where the next new
	     series opens on this device. -->
	<div class="row">
		<div class="label">{m.reader_tui_width()}</div>
		<div class="body col">
			<div class="seg" role="radiogroup" aria-label={m.reader_tui_width_aria()}>
				{#each TEXT_WIDTHS as [w] (w)}
					<button
						type="button"
						role="radio"
						aria-checked={width === w}
						class:on={width === w}
						data-focus-mark="in"
						onclick={() => onwidth(w)}>{textWidthName(w)}</button
					>
				{/each}
			</div>
			<div class="under">
				<!-- Vertical text: the page's width across its lines, not a line's length. -->
				<span class="note"
					>{vertical
						? m.reader_tui_kept_across()
						: columnsApply && settings.columns
							? m.reader_tui_kept_columns()
							: m.reader_tui_kept_series()}</span
				>
			</div>
		</div>
	</div>

	<div class="row">
		<div class="label">{m.settings_row_justify()}</div>
		<div class="body split">
			<button
				type="button"
				class="switch"
				role="switch"
				aria-checked={settings.justify}
				onclick={() => onsettings({ justify: !settings.justify })}
			>
				<span class="track" class:on={settings.justify}><span class="knob"></span></span>
				<span>{settings.justify ? m.settings_on() : m.settings_off()}</span>
			</button>
			<span class="note">{m.settings_meta_justify()}</span>
		</div>
	</div>

	<div class="row">
		<div class="label">{m.settings_row_furigana()}</div>
		<div class="body col" class:off={!vertical}>
			<div class="seg" role="radiogroup" aria-label={m.reader_tui_furigana_aria()}>
				{#each FURIGANA as [f, name] (f)}
					<button
						type="button"
						role="radio"
						aria-checked={settings.furigana === f}
						class:on={settings.furigana === f}
						disabled={!vertical || f === 'unknown'}
						data-focus-mark="in"
						onclick={() => onsettings({ furigana: f })}>{name()}</button
					>
				{/each}
			</div>
			{#if !vertical}<div class="under">
					<span class="note">{m.reader_tui_japanese_only()}</span>
				</div>{/if}
		</div>
	</div>

	{#if pointerFine.current}
		<!-- CURSOR: the cursor goes after three seconds still, and a
		     move or a press brings it back. Only where there is a mouse. -->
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
	<a class="all-settings" href="{resolve('/settings')}?section=novels"
		><span>{m.reader_sheet_all_settings()}</span><span class="n"
			>{m.reader_sheet_all_settings_note()}</span
		></a
	>
	<div class="foot"></div>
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
	.sheet {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 31;
		display: flex;
		flex-direction: column;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		color: var(--text-1);
		max-height: calc(100dvh - 64px);
		overflow-y: auto;
		/* A focused row stops under the sticky head, not beneath it. */
		scroll-padding-top: 56px;
	}
	/* The head stays at the top as the rows scroll under it, so ✕ is always
	   reachable: it needs the sheet's own ground, or a row would show
	   through it. */
	.head {
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--surface-page);
		display: flex;
		align-items: stretch;
		height: 56px;
		flex-shrink: 0;
		border-bottom: var(--hairline);
	}
	.h {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.x {
		padding: 0 24px;
		border-left: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		flex-shrink: 0;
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
		box-sizing: border-box;
		border-right: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.body {
		flex: 1;
		min-width: 0;
		display: flex;
		gap: 8px;
		padding: 8px 18px;
	}
	.body.off {
		opacity: 0.4;
	}
	.col {
		flex-direction: column;
		justify-content: center;
		align-items: stretch;
	}
	.split {
		flex-direction: row;
		justify-content: space-between;
		align-items: center;
	}
	.seg {
		display: flex;
		height: 46px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
	}
	.seg button {
		flex: 1;
		border-right: 1px solid var(--line-2);
		font: inherit;
	}
	.seg button:last-child {
		border-right: 0;
	}
	.seg button.on {
		background: var(--text-1);
		color: var(--surface-page);
	}
	/*
	 * FONT names are drawn in their own fonts, and OpenDyslexic is wide: when
	 * the three don't fit on one line (a phone, a TV's panel) they wrap into
	 * blocky cells of the sheet's own height, never crushed. The 1px gap over
	 * the line colour draws the cells' rules however they wrap.
	 */
	.seg.fonts {
		height: auto;
		flex-wrap: wrap;
		gap: 1px;
		background: var(--line-2);
	}
	.seg.fonts button {
		flex: 1 0 auto;
		min-height: 46px;
		padding: 0 14px;
		border-right: 0;
		background: var(--surface-page);
		white-space: nowrap;
	}
	.seg.fonts button.on {
		background: var(--text-1);
	}
	.under {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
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
		height: 36px;
		padding: 0 14px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 13px var(--font-mono);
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
		box-sizing: border-box;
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
	/* On a TV, READING is a panel from the right, the same 420px with the
	   same 48px right side the other sheets are (Sheet.svelte) -- the padding
	   is what makes its content 372px wide: the page stays in view at the left
	   as type changes. */
	@media (pointer: none) and (min-width: 900px) {
		.sheet {
			left: auto;
			right: 0;
			top: 0;
			bottom: 0;
			width: var(--tv-panel-w);
			max-height: none;
			border-top: 0;
			border-left: var(--rule-strong);
			padding: var(--safe-y) var(--pad) var(--safe-y) 0;
		}
	}
	@media (max-width: 599px) {
		.label {
			width: 96px;
			padding: 0 14px;
		}
		.body {
			padding: 8px 12px;
		}
	}
</style>
