<script lang="ts">
	import { onMount } from 'svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { SERVICE_NAME } from '$lib/web/cloud/services';
	import { cloud, refreshCloud } from '$lib/web/cloud/state.svelte';
	import { doneDetail } from '$lib/web/cloud/view';
	import NotReadSheet from './NotReadSheet.svelte';

	/**
	 * The scan of a cloud service, ended (handoff `web-edition-cloud`,
	 * Done-Landscape, Done-Phone, Err-NotRead-Phone), in place of the library's
	 * IMPORT FINISHED in the web edition: `✓ 38 SERIES · 2 FILES NOT READ`, then
	 * where it read from and how it is kept, with SHOW THE 2 →. The service is
	 * the one read last.
	 */
	let { ondismiss }: { ondismiss: () => void } = $props();

	let listing = $state(false);
	const a = $derived(
		cloud.now
			.filter((x) => x.present && x.readAt !== null)
			.sort((x, y) => (y.readAt ?? 0) - (x.readAt ?? 0))[0] ?? null
	);
	const title = $derived.by(() => {
		if (!a) return '';
		const series = m.folder_done_series({ count: a.series, n: num(a.series) });
		const n = a.notRead.length;
		return n === 0 ? series : `${series} · ${m.folder_done_not_read({ count: n, n: num(n) })}`;
	});

	// The scan's own record lands with its end: read it as the band draws.
	onMount(() => void refreshCloud());
</script>

{#snippet show()}
	<button type="button" onclick={() => (listing = true)}
		>{m.folder_show_not_read({ n: num(a?.notRead.length ?? 0) })}</button
	>
{/snippet}

{#if a}
	<div data-cloud-done={a.service}>
		<Band
			{title}
			detail={doneDetail(a)}
			action={a.notRead.length > 0 ? show : undefined}
			{ondismiss}
		/>
	</div>
	<NotReadSheet
		open={listing}
		name={SERVICE_NAME[a.service]}
		list={a.notRead}
		onclose={() => (listing = false)}
	/>
{/if}
