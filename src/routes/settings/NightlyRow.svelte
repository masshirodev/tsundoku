<script lang="ts">
	import { num } from '$lib/i18n/format';
	import { line, when } from '$lib/components/library-file/words';
	import { m } from '$lib/paraglide/messages';
	import LibraryRow from './LibraryRow.svelte';

	/**
	 * SETTINGS › 05 — LIBRARY › NIGHTLY COPY (doc/BACKUPS.md): the database's own
	 * copies on a self-hosted computer, so SAVE is not read as the only safety.
	 * Nothing to press, and "every night" only where the copies say so.
	 */
	let {
		copy
	}: {
		copy: {
			at: number;
			nightly: boolean;
			/** Null for whoever isn't at the computer. */
			dir: string | null;
			tiers: { daily: number; weekly: number; monthly: number };
		};
	} = $props();
</script>

{#snippet note()}{m.save_nightly_meta()}{/snippet}
{#snippet scope()}<span>{m.save_nightly_scope()}</span>{/snippet}

<LibraryRow
	id="nightly"
	label={m.save_nightly()}
	short={m.save_nightly_short()}
	name={copy.nightly ? m.save_nightly_name() : m.save_nightly_name_old()}
	meta={line(
		m.save_nightly_last({ when: when(copy.at, true) }),
		copy.nightly &&
			m.save_nightly_kept({
				days: num(copy.tiers.daily),
				weeks: num(copy.tiers.weekly),
				months: num(copy.tiers.monthly)
			}),
		copy.dir
	)}
	{note}
	{scope}
/>
