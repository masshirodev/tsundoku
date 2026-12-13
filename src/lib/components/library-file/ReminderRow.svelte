<script lang="ts">
	import { tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { num } from '$lib/i18n/format';
	import type { Reminder } from '$lib/library-file/reminder';
	import { m } from '$lib/paraglide/messages';
	import { answerReminder } from './remind.svelte';
	import { line, series, when } from './words';

	/**
	 * SAVE THIS LIBRARY, in the sidebar's foot and first in MORE (doc/LIBRARY-FILE.md,
	 * "The reminder"; boards C8, C8b and P4): the fact, the way to the screen, and ✕
	 * beside it. A row, never a band or a sheet, and never in accent, which means
	 * yours or active.
	 */
	let { reminder, sheet = false }: { reminder: Reminder; sheet?: boolean } = $props();

	const says = $derived(
		reminder.why === 'never'
			? line(
					m.save_row_never(),
					reminder.days > 0
						? m.remind_series_days({
								series: series(reminder.series),
								days: m.remind_days({ count: reminder.days, n: num(reminder.days) })
							})
						: series(reminder.series)
				)
			: line(
					m.save_row_last({ when: when(reminder.savedAt) }),
					m.remind_reads({ count: reminder.reads, n: num(reminder.reads) })
				)
	);

	let busy = $state(false);
	/** The row goes with the press, so the focus it held goes to the row after it. */
	async function putAway(e: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (busy) return;
		busy = true;
		const x = e.currentTarget;
		const held = document.activeElement === x;
		const all = [
			...(x
				.closest('nav, aside, [role="dialog"]')
				?.querySelectorAll<HTMLElement>('a[href], button') ?? [])
		];
		const next = all[all.indexOf(x) + 1];
		const taken = await answerReminder('put-away');
		busy = false;
		if (!taken || !held) return;
		await tick();
		if (!x.isConnected && next?.isConnected) next.focus();
	}
</script>

<div class="remind" class:sheet data-remind>
	<a href={resolve('/settings/save')} data-focus-mark={sheet ? 'in' : undefined}
		><span class="t"><span aria-hidden="true">○ </span>{m.save_title()}</span><span class="s"
			>{says}</span
		></a
	>
	<button
		type="button"
		aria-label={m.remind_put_away()}
		data-focus-mark={sheet ? 'in' : undefined}
		onclick={putAway}>✕</button
	>
</div>

<style>
	.remind {
		display: flex;
		align-items: stretch;
		min-height: 56px;
	}
	a {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 8px 4px 8px 24px;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		text-decoration: none;
	}
	.s {
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	button {
		width: 48px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: none;
		color: var(--text-2);
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	/* MORE's own rows: their height, their type and the sheet's sides. */
	.sheet {
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.sheet a {
		padding: 8px 12px 8px var(--pad);
		font-size: 15px;
	}
	.sheet button {
		width: 56px;
	}
</style>
