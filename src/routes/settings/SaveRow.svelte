<script lang="ts">
	import { resolve } from '$app/paths';
	import { num } from '$lib/i18n/format';
	import type { Edition } from '$lib/library/start';
	import {
		goesTo,
		line,
		series,
		size,
		uninstalling,
		when
	} from '$lib/components/library-file/words';
	import { answerReminder } from '$lib/components/library-file/remind.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { SaveRow } from '$lib/server/library-file/view';
	import LibraryRow from './LibraryRow.svelte';

	/**
	 * SETTINGS › 05 — LIBRARY › SAVE (doc/LIBRARY-FILE.md, "The rows"; boards C1,
	 * C1b, C3, P1 and T3): when this library was last saved to a file, or how big
	 * one would be, and the way to save one. A TV, and a computer's page inside an
	 * app without the save door, say where to do it, with nothing to press.
	 */
	let {
		row,
		edition,
		reminding,
		dim,
		how,
		onhow
	}: {
		row: SaveRow;
		edition: Edition;
		/** What can be said of the reminder: STOP, or the way back; null says nothing. */
		reminding: 'stop' | 'again' | null;
		/** The server is out of reach. */
		dim: boolean;
		/** HOW ?'s sheet is open. */
		how: boolean;
		onhow: () => void;
	} = $props();

	/** A SAVE to press: here, or through the app's door. */
	const here = $derived(row.by === 'here' || row.by === 'door');
	/** What is worth knowing before the press, by where the library lives. */
	const where = $derived(
		row.by === 'door'
			? // A computer's page inside the phone app: Android's sheet, and the file is the computer's.
				[goesTo(edition, row.by), m.save_row_move()]
			: edition === 'self'
				? [m.save_row_move()]
				: edition === 'web'
					? [m.save_row_downloads()]
					: [m.save_to_android(), uninstalling()]
	);
	const hidden = $derived(
		!row.last?.hidden
			? ''
			: 'in' in row.last.hidden
				? m.save_row_hidden_in({ n: num(row.last.hidden.in) })
				: m.save_row_hidden_out()
	);
</script>

{#snippet meta()}
	{#if !here}
		{row.by === 'tv' ? m.save_tv_meta() : m.save_app_meta()}
	{:else if row.last}
		{line(m.save_row_last({ when: when(row.last.at, true) }), series(row.last.series)) +
			' · '}{#if hidden}<span class="rv">{hidden}</span>{` · ${row.last.name}`}{:else}{row.last
				.name}{/if}
	{:else if row.about}
		{line(
			m.save_row_never(),
			series(row.about.series),
			row.about.all > row.about.text
				? m.save_row_about_with({ text: size(row.about.text), all: size(row.about.all) })
				: m.save_row_about({ size: size(row.about.text) })
		)}
	{/if}
{/snippet}
{#snippet act()}
	<a class="go" href={resolve('/settings/save')}>{m.save_row_go()}</a>
{/snippet}
{#snippet note()}
	{line(...where, m.save_rule())} ·
	<button type="button" aria-expanded={how} aria-label={m.save_how_label()} onclick={onhow}
		>{m.save_how()}</button
	>
{/snippet}
{#snippet scope()}
	<span>{here ? m.save_row_scope() : m.save_row_scope_all()}</span>
	{#if here && reminding}
		<button type="button" class="quiet" onclick={() => answerReminder(reminding)}
			>{reminding === 'stop' ? m.remind_stop() : m.remind_again()}</button
		>
	{/if}
{/snippet}

<LibraryRow
	id="save"
	label={m.save_label()}
	name={here ? m.save_row_name() : row.by === 'tv' ? m.save_tv_name() : m.save_app_name()}
	{meta}
	act={here ? act : undefined}
	note={here ? note : undefined}
	{scope}
	{dim}
/>

<style>
	.go {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 48px;
		padding: 0 18px;
		border-left: var(--hairline);
		color: var(--accent);
		font: 500 13px var(--font-mono);
		text-decoration: none;
		white-space: nowrap;
	}
	.rv {
		color: var(--reveal);
	}
	button.quiet {
		color: var(--text-2);
		letter-spacing: inherit;
	}
	button {
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	@media (max-width: 599px) {
		.go {
			border-left: 0;
			border-top: var(--hairline);
		}
	}
</style>
