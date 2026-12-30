<script lang="ts">
	import { browser } from '$app/environment';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { backWords, entryBehind, goBackTo, leftDrawnNow, stayOnDrawn } from '$lib/back';
	import NavLine from '$lib/components/waiting/NavLine.svelte';
	import { kindFacts } from '$lib/library/kinds';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import type { SeriesPage } from '$lib/library/series';
	import type { Kind } from '$lib/library/types';
	import type { SeriesPreview } from '$lib/waiting.svelte';
	import SeriesPanel from './SeriesPanel.svelte';

	/**
	 * The series screen on its way: its own frame, with
	 * the real panel showing what the tapped tile knew -- cover, title, kind,
	 * rating, FAV and counts, and rating and FAV already work -- and the rest,
	 * the list included, in outline under the progress line. Content lands in
	 * the same places, so nothing moves when the screen arrives.
	 */
	let { preview }: { preview: SeriesPreview } = $props();

	/**
	 * ← while the series is still on its way. Which history entry the window is
	 * on depends on how the series is coming, and on what was done since
	 * (`leftDrawn`, src/lib/back.ts):
	 *
	 * - A tap or a link: SvelteKit pushes the series' entry only once its load
	 *   answers, so the window is still on the screen being left, and a step
	 *   back from there would land one screen too far. The series' own ← would
	 *   land on that screen, so this one stays on it: a navigation to the
	 *   address the window shows, in its place, as the layout's stalled band
	 *   makes (`stayOnDrawn`), which ends the one on its way.
	 * - A back or forward trip: the window is already on the series' own entry
	 *   (only `page` still draws the screen left), so writing that screen's
	 *   address in place would put it over the series' entry. This one does
	 *   what the series' own ← does from there: a step back, or the library in
	 *   place when nothing of the app is behind (`goBackTo`).
	 * - A back or forward taken while the series is on its way (SvelteKit runs
	 *   no `beforeNavigate` for it): the window is on the step's destination,
	 *   neither the series' entry nor the screen's, and the series will not
	 *   come, that navigation having replaced it. It steps back to the screen
	 *   drawn, by as many entries as the window moved (`stayOnDrawn`), so it
	 *   lands where its word said, asks nothing, and leaves the destination's
	 *   entry in place.
	 *
	 * A trip is told by the window still standing on the entry the trip went
	 * to, as noted when it began: never by addresses, since a screen that took
	 * a parameter off its own address (the search's `go=1`, by `replaceState`)
	 * moves the window and not `page`, and the two would differ on a tap too.
	 *
	 * Its word is where it lands: LIBRARY when that is the library, BACK
	 * otherwise (the series' own ← names the screen behind it, which this
	 * one cannot know yet). On a trip that is the entry behind, as `backLink`
	 * words it; otherwise the screen drawn.
	 *
	 * Without script, the library's address.
	 */
	function stay(e: MouseEvent) {
		if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		if (leftDrawnNow().onTrip) goBackTo(resolve('/'));
		else stayOnDrawn(page.url.href);
	}

	const library = resolve('/');
	// Read once, as it mounts: the outline lives for one navigation, and is
	// drawn only by the running app (the layout's wait), never by the server.
	const named = (() => {
		if (!browser) return true;
		const home = new URL(library, location.href);
		if (leftDrawnNow().onTrip) return backWords(home, entryBehind()?.href ?? null) === 'named';
		return page.url.pathname === home.pathname;
	})();

	const series = $derived<SeriesPage>({
		id: preview.id,
		title: preview.title,
		kind: preview.kind as Kind,
		rating: preview.rating,
		favourite: preview.favourite,
		hidden: preview.hidden,
		newCount: 0,
		entryCount: preview.entryCount,
		readCount: preview.readCount,
		hue: preview.hue,
		indexed: true,
		cover: preview.cover,
		addedAt: 0,
		collections: [],
		altTitles: [],
		source: '',
		status: '',
		description: '',
		direction: null,
		path: '',
		tags: [],
		entries: [],
		duplicates: 0,
		scanlators: [],
		scanlator: null
	});
	const widths = [
		'58%',
		'44%',
		'66%',
		'38%',
		'52%',
		'61%',
		'47%',
		'70%',
		'41%',
		'55%',
		'63%',
		'49%'
	];
</script>

<div class="series" aria-busy="true" data-arrive>
	<header class="bar" aria-label={m.series_bar_label()}>
		<a class="cell back" href={library} onclick={stay}>
			<span class="arrow">←</span>
			<span class="back-label">{named ? m.name_library() : m.name_back()}</span>
		</a>
		<div class="mid"></div>
		<!-- EDIT, where the series' bar has it: its page needs only the id. -->
		<a
			class="cell edit-cell"
			href={resolve('/series/[id]/edit', { id: String(series.id) })}
			aria-label={m.edit_open()}>{m.edit_word()}</a
		>
		<!-- The TV's MORE, drawn dim until the series is known (TV-Series' outline). -->
		<span class="cell more-cell" aria-hidden="true">{m.name_more()}</span>
		<NavLine force />
	</header>
	<div class="body">
		<div class="panel-col">
			<SeriesPanel {series} shelves={[]} cached={0} onedit={() => undefined} outline />
		</div>
		<div class="list-col" aria-hidden="true">
			<div class="head">
				<span
					>01 — {kindFacts(series.kind).medium === 'text'
						? m.series_list_contents()
						: m.series_list_chapters()}</span
				>
				<span
					>{m.series_list_count({ n: num(series.entryCount), read: num(series.readCount) })}</span
				>
			</div>
			{#each widths as w, i (i)}
				<div class="row"><i class="num"></i><i style:width={w}></i></div>
			{/each}
		</div>
	</div>
</div>

<style>
	.series {
		display: flex;
		flex-direction: column;
		flex: 1;
		overflow: hidden;
		max-height: 100dvh;
	}
	.bar {
		position: relative;
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: var(--header-h);
		border-bottom: var(--hairline);
		background: var(--surface-page);
	}
	.cell {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 var(--pad);
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
	}
	.arrow {
		font-size: 17px;
	}
	.mid {
		flex: 1;
	}
	.edit-cell {
		border-right: 0;
		border-left: var(--hairline);
		white-space: nowrap;
	}
	.body {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
	}
	.list-col {
		min-width: 0;
		overflow: hidden;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 14px;
		height: 52px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		white-space: nowrap;
	}
	.row {
		display: flex;
		align-items: center;
		height: 60px;
		border-bottom: var(--hairline);
	}
	.row i {
		display: block;
		height: 10px;
		background: var(--line-1);
	}
	.row .num {
		width: 32px;
		margin: 0 24px;
		flex-shrink: 0;
	}
	@media (max-width: 599px) {
		.edit-cell {
			padding: 0 14px;
		}
		.row {
			height: 52px;
		}
	}
	@media (min-width: 1024px) {
		.body {
			flex-direction: row;
			height: calc(100dvh - var(--header-h) - var(--banner-h, 0px) - var(--bands-h, 0px));
			flex: none;
		}
		.panel-col {
			flex-shrink: 0;
			width: 440px;
			overflow: hidden;
			border-right: var(--hairline);
		}
		.list-col {
			flex: 1;
		}
	}
	/* ---- the TV ------------------------------- */
	.more-cell {
		display: none;
	}
	@media (pointer: none) and (min-width: 900px) {
		.bar {
			margin-top: var(--safe-y);
		}
		.edit-cell {
			display: none;
		}
		.more-cell {
			display: flex;
			padding: 0 var(--pad) 0 22px;
			border-right: 0;
			border-left: var(--hairline);
			opacity: 0.35;
		}
		.body {
			flex-direction: row;
			height: calc(
				100dvh - var(--header-h) - var(--safe-y) - var(--banner-h, 0px) - var(--bands-h, 0px)
			);
			flex: none;
			gap: 32px;
			padding: 0 var(--pad);
		}
		.panel-col {
			flex-shrink: 0;
			width: 352px;
			overflow: hidden;
			border-right: 0;
		}
		/* Framed as the EntryList it stands in for is on a TV. */
		.list-col {
			flex: 1;
			border: var(--hairline);
		}
		.head {
			height: 36px;
			font: var(--type-label);
		}
		.row {
			height: 56px;
		}
	}
</style>
