<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { refusedIt, saveNoAnswer } from '$lib/web/words';
	import { saves, type FailedSave } from '$lib/saves.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';

	/**
	 * Writes that didn't go through (Loading States 1o), pinned to the bottom,
	 * one band each: this tab's failures and every save waiting on the device
	 * (`saves.bands`), and one band for the waiting saves the workstation
	 * refused since (doc/OFFLINE.md, "Saves on it"), with the settings it
	 * refused on a band of their own.
	 */

	/**
	 * A refused setting's band: its count, and the reason in `words.ts`' own
	 * (`refusedIt`, which names the workstation on a computer).
	 */
	const settingsRefused = (n: number) =>
		m.save_settings_refused({ count: n, n: num(n), reason: refusedIt(editionHere()) });

	let stack = $state<HTMLDivElement | null>(null);
	/** The bands the last draw held: a newest band not among them is a failure just added. */
	let drawn = new Set<FailedSave>();
	/**
	 * The stack is oldest first and scrolls past 60dvh, so a new failure would
	 * land below the fold: it is scrolled to its end when the newest band is
	 * one the stack did not hold before. `saves.fail` moves a key that failed
	 * again to the end as a new entry, so that counts too; a RETRY or PUT BACK
	 * that only removes bands, or a redraw that leaves the newest as it was,
	 * moves nothing, so a user who scrolled up to an older band stays there.
	 * The list keeps its order, since the pad walks it top to bottom.
	 */
	$effect(() => {
		const now = saves.bands;
		const newest = now.at(-1);
		const added = newest !== undefined && !drawn.has(newest);
		drawn = new Set(now);
		if (added && stack) stack.scrollTop = stack.scrollHeight;
	});

	/**
	 * The stack's height, as the CSS variable `--save-band-h` on the root:
	 * every sheet and the bulk bar sit above the stack by it, so the band
	 * covers nothing (doc/WAITING.md, "Writes that fail"). A variable, not a
	 * store, because nearly every reader is a stylesheet: the media queries
	 * and the first paint stay in CSS. The one reader in script, `panelFit`,
	 * reads it from the root's computed style and hears it change by watching
	 * the root's `style`, so this stays its only writer. It changes with every
	 * band, the two-line clamp and the 60dvh cap, so it is observed, and
	 * removed when the stack goes.
	 */
	$effect(() => {
		const el = stack;
		if (!el) return;
		const root = document.documentElement;
		const put = () =>
			root.style.setProperty('--save-band-h', `${el.getBoundingClientRect().height}px`);
		const seen = new ResizeObserver(put);
		seen.observe(el);
		put();
		return () => {
			seen.disconnect();
			root.style.removeProperty('--save-band-h');
		};
	});
</script>

{#if saves.bands.length > 0 || saves.refused > 0 || saves.refusedSettings > 0}
	<!-- One band each, stacked in the same shape: the newest sits where a lone band does. -->
	<div class="stack" bind:this={stack}>
		{#if saves.refused > 0}
			<!-- No title: no waiting save holds one. The screen was read again, so it shows what is stored. -->
			<div class="band" role="alert">
				<div class="text">
					<div class="what">{m.save_refused({ count: saves.refused })}</div>
				</div>
				<button type="button" class="retry" onclick={() => saves.forgetRefused()}
					>{m.save_refused_ok()}</button
				>
			</div>
		{/if}
		{#if saves.refusedSettings > 0}
			<!-- A setting is refused for its own reasons (a value it won't take, a device gone): never the series' words. -->
			<div class="band" role="alert">
				<div class="text">
					<div class="what">{settingsRefused(saves.refusedSettings)}</div>
				</div>
				<button type="button" class="retry" onclick={() => saves.forgetRefused(true)}
					>{m.save_refused_ok()}</button
				>
			</div>
		{/if}
		{#each saves.bands as f (f.key)}
			<div class="band" role="alert">
				<div class="text">
					<!-- Clamped to two lines; the whole words stay in the alert's text and its title. -->
					<div class="what" title={saves.words(f)}>{saves.words(f)}</div>
					<div class="why">{saveNoAnswer(editionHere(), f.waits)}</div>
				</div>
				<button type="button" class="put" onclick={() => saves.putBack(f.key)}
					>{f.putBackLabel}</button
				>
				<button type="button" class="retry" onclick={() => saves.retry(f.key)}
					>{m.downloads_retry()}</button
				>
			</div>
		{/each}
	</div>
{/if}

<style>
	.stack {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: 0;
		z-index: 45;
		/* Many failures must not bury the screen: the stack scrolls instead. */
		max-height: 60dvh;
		overflow-y: auto;
	}
	.band {
		display: flex;
		align-items: stretch;
		min-height: 76px;
		background: var(--surface-panel);
		border-top: 1px solid var(--text-1);
		color: var(--text-1);
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 12px var(--pad);
	}
	.what {
		font: 500 14px/1.35 var(--font-mono);
		letter-spacing: 0.04em;
		/* A long title beside two button cells must not grow the band without limit. */
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.why {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	button {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	.put {
		background: transparent;
		color: var(--text-1);
		border-left: var(--hairline);
	}
	.retry {
		background: var(--accent);
		color: var(--on-accent);
	}
	@media (max-width: 599px) {
		.why {
			display: none;
		}
	}
</style>
