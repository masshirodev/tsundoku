<script lang="ts">
	import { enhance } from '$app/forms';
	import Band, { clearBandUrl } from '$lib/components/chrome/Band.svelte';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { ConcealBand } from './conceal.server';
	import { CONCEAL_PARAMS } from './conceal-band';

	/**
	 * CONCEAL ITS SERIES' band (doc/BROWSE.md, "Conceal its
	 * series"): what the press hid and is still hidden, from the source and,
	 * for its Works, from others, and UNDO. On the source's settings page it
	 * names the source; on BROWSE, where it lands outside reveal once the
	 * source is mostly hidden, it does not.
	 */
	let {
		band,
		name,
		undo
	}: {
		band: ConcealBand;
		/** The source's name, or null where reveal hides it. */
		name: string | null;
		/** UNDO's form action. */
		undo: string;
	} = $props();

	const works = $derived(m.browse_their_works({ count: band.works, n: num(band.works) }));
	const detail = $derived(
		[
			name
				? m.browse_conceal_from({ n: num(band.own), name: name.toUpperCase() })
				: m.browse_conceal_from_source({ n: num(band.own) }),
			band.others ? m.browse_conceal_more({ n: num(band.others), works }) : '',
			name ? m.browse_reveal_shows_them() : m.browse_source_hidden_with_them()
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<Band
	title={m.browse_conceal_title({ count: band.hidden, n: num(band.hidden) })}
	{detail}
	ondismiss={() => clearBandUrl(CONCEAL_PARAMS)}
>
	{#snippet action()}
		<form method="POST" action={undo} use:enhance>
			<input type="hidden" name="concealed" value={band.concealed} />
			<input type="hidden" name="of" value={band.of} />
			<button type="submit">{m.settings_undo()}</button>
		</form>
	{/snippet}
</Band>
