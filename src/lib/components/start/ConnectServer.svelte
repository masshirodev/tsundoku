<script lang="ts">
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';

	/**
	 * GET STARTED's other way to tick 01 (doc/ONBOARDING.md, "A server of your
	 * own"; the boards Main and Start-Phone): OR · Connect a server of your
	 * own, inside part one, since a server is the reader's own files rather
	 * than a source on the web. Where the fetcher is needed is said only in
	 * the web edition; the self-hosted app and the phone's LOCAL reach the
	 * server themselves.
	 */
	let { edition }: { edition: 'web' | 'self' | 'local' } = $props();
</script>

<div class="or" data-connect-server>
	<div class="or-k"><span>{m.opds_start_or()}</span></div>
	<div class="t">{m.opds_start_title()}</div>
	<div class="kinds">{m.opds_start_kinds()}</div>
	<p>{edition === 'local' ? m.opds_start_body_phone() : m.opds_start_body()}</p>
	{#if edition === 'web'}
		<div class="reach">
			<div><span>{m.opds_start_reach_own()}</span><span>{m.opds_start_reach_own_v()}</span></div>
			<div>
				<span>{m.opds_start_reach_https()}</span><span>{m.opds_start_reach_https_v()}</span>
			</div>
		</div>
	{/if}
	<div class="go-row">
		<a class="btn" href="{resolve('/browse/server/add')}?from=start">{m.opds_start_go()}</a>
		<span class="note">{m.opds_start_either()}</span>
	</div>
</div>

<style>
	.or {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-top: 18px;
		padding-top: 18px;
		border-top: var(--hairline);
	}
	.or-k {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.t {
		font: 500 17px/1.3 var(--font-sans);
	}
	.kinds,
	.note {
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	p {
		margin: 0;
		font: 400 15px/1.55 var(--font-sans);
		color: var(--text-prose);
		max-width: 62ch;
	}
	.reach {
		border: 1px solid var(--line-1);
	}
	.reach div {
		display: flex;
		justify-content: space-between;
		gap: 16px;
		padding: 10px 14px;
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
	}
	.reach div + div {
		border-top: 1px solid var(--line-1);
	}
	.reach span:last-child {
		color: var(--text-2);
		text-align: right;
	}
	.go-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 20px;
	}
	.btn {
		display: inline-flex;
		align-items: center;
		height: 48px;
		padding: 0 16px;
		border: 1px solid var(--text-1);
		color: var(--text-1);
		font: var(--type-control);
		text-transform: uppercase;
		text-decoration: none;
	}
</style>
