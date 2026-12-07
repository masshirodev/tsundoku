<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { scanCloud } from '$lib/web/cloud/page';
	import { cloud, refreshCloud, scanStarted } from '$lib/web/cloud/state.svelte';
	import { cloudRowLine, nameOf } from '$lib/web/cloud/view';
	import type { CloudService } from '$lib/web/cloud/services';
	import GoneSheet from './GoneSheet.svelte';

	/**
	 * The sidebar's rows of the cloud services the library reads, under the
	 * folder's (doc/WEB-CLOUD.md; handoff `web-edition-cloud`, Settings-Desktop,
	 * Later-SignIn-Desktop, Err-Gone-Desktop): the service's name and its
	 * series, then when it was read, or what stops it. RESCAN lists the
	 * service again and reads what changed; the gone files' SHOW lists them
	 * (Err-Gone), and a chosen folder not found goes to the service's screen
	 * to be chosen again.
	 */
	const rows = $derived(cloud.now.filter((a) => a.present));
	let now = $state(Date.now());
	let note = $state('');
	let showing = $state<CloudService | null>(null);
	const gone = $derived(rows.find((a) => a.service === showing && a.gone.length > 0) ?? null);
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 60_000);
		return () => clearInterval(t);
	});

	async function rescan(service: (typeof rows)[number]['service']) {
		note = '';
		const r = await scanCloud(service);
		if (r.started) scanStarted();
		await refreshCloud();
		if (!r.started) note = r.message ?? '';
		else await invalidateAll();
	}
</script>

{#each rows as a (a.service)}
	{@const row = cloudRowLine(a, now)}
	<div class="cloud" data-cloud-row={a.service}>
		<div class="name">
			<a class="t" href={resolve('/cloud/[service]', { service: a.service })}>{nameOf(a.service)}</a
			>
			<span class="n">{num(a.series)}</span>
		</div>
		<div class="meta">
			{#if a.missing.length > 0}
				<a class="link" href={resolve('/cloud/[service]', { service: a.service })}>{row.line}</a>
			{:else if a.gone.length > 0}
				<button
					type="button"
					class="link"
					data-cloud-gone-show={a.service}
					onclick={() => (showing = a.service)}>{row.line}</button
				>
			{:else}
				{row.line}{#if row.rescan}&#32;·&#32;<button
						type="button"
						class="link"
						data-cloud-rescan={a.service}
						onclick={() => rescan(a.service)}>{m.nav_rescan()}</button
					>{/if}
			{/if}
		</div>
	</div>
{/each}
{#if note}<div class="meta note" role="status">{note}</div>{/if}
{#if gone}<GoneSheet open answer={gone} onclose={() => (showing = null)} />{/if}

<style>
	.cloud {
		padding: 10px 0 6px;
		border-top: var(--hairline);
		margin-top: 6px;
	}
	.name {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-size: var(--type-row);
	}
	.t {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: inherit;
		text-decoration: none;
	}
	.n,
	.meta {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--text-2);
	}
	.meta {
		margin-top: 2px;
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		letter-spacing: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
