<script lang="ts">
	import { enhance } from '$app/forms';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { settleReplacing } from '$lib/back';
	import { count } from '$lib/library/labels';
	import type { SeriesEntry } from '$lib/library/series';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { m } from '$lib/paraglide/messages';

	/**
	 * SEASONS · EDIT (doc/WORKS.md, "SEASONS · EDIT"): a merged show's seasons
	 * in place, numbered as the show numbers them. ↑ ↓ swap a season with its
	 * neighbour; ✕ takes one out, a series of its own again; UNGROUP splits them
	 * all. Each lands with a band whose UNDO puts it back. Two seasons are one
	 * show or none, so ✕ is offered from three, and UNGROUP always.
	 */
	let {
		open,
		seasons,
		entries,
		onclose
	}: {
		open: boolean;
		seasons: { number: number; seriesId: number; title: string }[];
		/** The show's episodes, for each season's EP. and WATCHED. */
		entries: SeriesEntry[];
		onclose: () => void;
	} = $props();

	/** A press in flight: the sheet's forms wait for it, so a second press is not a second take-out. */
	let busy = $state(false);

	function line(n: number): string {
		const own = entries.filter((e) => e.episode?.season === n);
		const watched = own.filter((e) => e.readAt !== null).length;
		return m.series_seasons_line({ eps: count(own.length), watched: count(watched) });
	}

	const press: SubmitFunction = () => {
		busy = true;
		return async (args) => {
			try {
				await settleReplacing(args);
			} finally {
				busy = false;
				onclose();
			}
		};
	};

	const canTakeOut = $derived(seasons.length > 2);
	const NUDGES = [
		{ dir: 'up', glyph: '↑', word: m.series_seasons_earlier },
		{ dir: 'down', glyph: '↓', word: m.series_seasons_later }
	] as const;
</script>

<Sheet {open} {onclose} label={m.series_seasons_label()}>
	<div class="seasons">
		<div class="head sheet-head">
			<div class="h-title">{m.series_seasons_head({ n: String(seasons.length) })}</div>
			<button type="button" class="cancel" onclick={onclose}>{m.chrome_cancel()}</button>
		</div>
		<div class="sl">
			<span>{m.series_seasons_head({ n: String(seasons.length) })}</span><span
				>{m.series_seasons_order()}</span
			>
		</div>
		<ol class="rows">
			{#each seasons as s (s.seriesId)}
				<li class="row">
					<span class="num">{m.series_seasons_num({ n: String(s.number) })}</span>
					<span class="t"
						><span class="a">{s.title}</span><span class="b">{line(s.number)}</span></span
					>
					{#each NUDGES as nudge (nudge.dir)}
						{@const none = nudge.dir === 'up' ? s.number === 1 : s.number === seasons.length}
						<form method="POST" action="?/renumberSeasons" use:enhance={press}>
							<input type="hidden" name="season" value={s.number} />
							<input type="hidden" name="dir" value={nudge.dir} />
							<button
								type="submit"
								class="nudge"
								disabled={busy || none}
								aria-label={m.series_seasons_move({ title: s.title, where: nudge.word() })}
								>{nudge.glyph}</button
							>
						</form>
					{/each}
					{#if canTakeOut}
						<form method="POST" action="?/takeOutSeason" use:enhance={press}>
							<input type="hidden" name="season" value={s.number} />
							<button
								type="submit"
								class="out"
								disabled={busy}
								aria-label={m.series_seasons_take_out({ title: s.title })}>✕</button
							>
						</form>
					{/if}
				</li>
			{/each}
		</ol>
		<div class="keeps">
			{#if canTakeOut}
				{m.series_seasons_keeps_a()} <span class="ink">{m.series_seasons_keeps_b()}</span>
				{m.series_seasons_keeps_c()}
			{:else}
				{m.series_seasons_pair_a()} <span class="ink">{m.series_seasons_pair_b()}</span>
				{m.series_seasons_pair_c()}
			{/if}
		</div>
		<form method="POST" action="?/ungroup" class="foot" use:enhance={press}>
			<input type="hidden" name="show" value="1" />
			<input type="hidden" name="edit" value="1" />
			<button type="submit" class="ungroup" disabled={busy}
				>{m.series_seasons_ungroup({ n: String(seasons.length) })}<span class="m"
					>{m.series_seasons_ungroup_m()}</span
				></button
			>
		</form>
	</div>
</Sheet>

<style>
	/* GroupSheet's ONE SHOW rows, as the board draws SEASONS · EDIT reopening it. */
	.seasons {
		display: flex;
		flex-direction: column;
	}
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.h-title {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
	}
	button {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.cancel {
		padding: 0 28px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.sl {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 18px 24px 10px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: var(--hairline);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: var(--hit-min);
		border-bottom: var(--hairline);
	}
	.num {
		flex: 0 0 52px;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
	}
	.t {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
		padding: 8px 16px;
	}
	.a {
		font: 500 15px var(--font-sans);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.b {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.02em;
	}
	.row form {
		display: flex;
	}
	.nudge {
		width: 48px;
		border-left: var(--hairline);
		font: 500 16px var(--font-mono);
	}
	.out {
		width: 56px;
		border-left: var(--hairline);
		font: 500 16px var(--font-mono);
	}
	.keeps {
		padding: 16px 24px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.02em;
		line-height: 1.6;
	}
	.ink {
		color: var(--text-1);
	}
	.foot {
		display: flex;
		border-top: var(--hairline);
	}
	.ungroup {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-height: 64px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.ungroup .m {
		font: 400 11px var(--font-mono);
		color: var(--text-2);
	}
</style>
