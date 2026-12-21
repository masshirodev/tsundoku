<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';
	import {
		SERVICES,
		SERVICE_NAME,
		cloudConfig,
		offered,
		offeredServices,
		type CloudService
	} from '$lib/web/cloud/services';
	import { cloud, refreshCloud, serviceNow } from '$lib/web/cloud/state.svelte';
	import { companyOf, seesLine } from '$lib/web/cloud/view';
	import { editionHere } from '$lib/web/room';

	/**
	 * GET STARTED's cloud storage in the web edition (handoff
	 * `web-edition-cloud`, Main, Start-Phone, Start-Desktop, Wait-Tablet; note
	 * n1): the three services, each with what it lets tsundoku see, and SIGN
	 * IN →, which opens the sheet that says what the service will see before
	 * its window does (CloudLayer.svelte). A service the build has no OAuth
	 * app for keeps its name, dimmed, says it is not offered here, and has no
	 * SIGN IN →: a button that could do nothing read as one that should work.
	 * With none offered the block is not drawn at all (StartList.svelte draws
	 * the folder alone then; doc/WEB-CLOUD.md, "Configuration"). `only` draws
	 * one service's row alone: SETTINGS' row of a service not signed in. On
	 * THIS PHONE every row is drawn so, NOT YET with its reason: no service
	 * knows the app's own address (`local.tsundoku.invalid`), so a sign-in
	 * would have nowhere to come back to (doc/PARITY.md).
	 */
	let { only = null }: { only?: CloudService | null } = $props();

	let host = $state('');
	const config = cloudConfig();
	const phone = editionHere() === 'local';

	onMount(() => {
		host = location.host.toUpperCase();
		void refreshCloud();
	});

	function press(s: CloudService) {
		cloud.cancelled = null;
		cloud.band = null;
		const a = serviceNow(s);
		// Signed in and picked already: its screen, to pick more.
		if (a?.present && a.signIn === 'ok')
			return void goto(resolve('/cloud/[service]', { service: s }));
		cloud.asking = s;
	}

	const list = $derived(only ? [only] : SERVICES);
	const any = offeredServices(config).length > 0;
</script>

{#snippet row(s: CloudService)}
	{@const on = !phone && offered(s, config)}
	{@const a = serviceNow(s)}
	<li class:off={!on} data-cloud-service={s}>
		<span class="tx">
			<span class="a">{SERVICE_NAME[s]}</span>
			<span class="k sees">
				{#if phone}
					{m.cloud_not_on_phone()}
				{:else if !on}
					{m.cloud_not_offered()}
				{:else if cloud.signing === s}
					{m.cloud_row_signing({ company: companyOf(s) })}
				{:else if cloud.cancelled === s}
					{m.cloud_row_cancelled()}
				{:else if a?.present}
					{m.cloud_row_signed({ account: a.account.toUpperCase() })}
				{:else}
					<span class="long">{seesLine(s)}</span><span class="short">{seesLine(s, true)}</span>
				{/if}
			</span>
		</span>
		{#if on}
			<button
				type="button"
				class="go"
				disabled={cloud.signing === s}
				onclick={() => press(s)}
				data-cloud-sign-in={s}
				>{cloud.signing === s
					? m.cloud_waiting()
					: a?.present && a.signIn === 'ok'
						? m.cloud_open()
						: m.cloud_sign_in()}</button
			>
		{/if}
	</li>
{/snippet}

{#if only}
	<ul class="services">{@render row(only)}</ul>
{:else if any}
	<div class="cloud" data-cloud-start>
		<div class="k">{m.cloud_start_kicker()}</div>
		<p>
			<span class="long"
				>{m.cloud_start_p_a()} <b>{m.cloud_start_p_b()}</b>{m.cloud_start_p_c()}</span
			><span class="short">{m.cloud_start_p_short()}</span>
		</p>
		<ul class="services">
			{#each list as s (s)}{@render row(s)}{/each}
		</ul>
		<div class="k">{m.cloud_start_through({ host })}</div>
	</div>
{/if}

<style>
	.cloud {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 0;
	}
	.cloud p {
		margin: 0;
		max-width: 62ch;
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	.services {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: var(--hairline);
	}
	.services li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 56px;
		padding: 6px 0;
		border-bottom: var(--hairline);
	}
	/* GET STARTED's list sits inside the step's padding: a block, framed. SETTINGS'
	   one row (`only`) runs edge to edge of its control and keeps its rules. */
	.cloud .services {
		border: var(--hairline);
	}
	.cloud .services li {
		padding: 6px 12px;
		border-bottom: 0;
	}
	.cloud .services li + li {
		border-top: var(--hairline);
	}
	.services li.off .a {
		color: var(--text-2);
	}
	.tx {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.a {
		font-weight: 500;
	}
	.go {
		flex: none;
		min-height: var(--hit-min);
		padding: 0 14px;
		border: var(--hairline);
		background: var(--surface-page);
		color: var(--text-1);
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: var(--tracking-label);
	}
	.go:disabled {
		color: var(--text-2);
	}
	/* A phone says less (Start-Phone): the device rule, as CSS, so the first paint is right. */
	.short {
		display: none;
	}
	@media (pointer: coarse) and (hover: none) and (max-width: 600px) {
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
	}
</style>
