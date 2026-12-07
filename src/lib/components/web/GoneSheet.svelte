<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { takeGoneOut } from '$lib/web/cloud/page';
	import { PICKS } from '$lib/web/cloud/services';
	import { refreshCloud } from '$lib/web/cloud/state.svelte';
	import { upperName, type CloudAnswer } from '$lib/web/cloud/view';

	/**
	 * The files a RESCAN found gone from a service (handoff `web-edition-cloud`,
	 * Err-Gone-Desktop): each by its name and where it was, and the way back
	 * (Google's picker, or the service's browse screen). Their chapters stay in
	 * the library until TAKE THE N OUT; CLOSE keeps them listed. Never removed
	 * silently (doc/WEB-CLOUD.md, "When things go wrong").
	 */
	let { open, answer, onclose }: { open: boolean; answer: CloudAnswer; onclose: () => void } =
		$props();

	let busy = $state(false);
	const n = $derived(answer.gone.length);
	const name = $derived(upperName(answer.service));
	const title = $derived(m.cloud_gone_title({ count: n, n: num(n), name }));
	const back = $derived(resolve('/cloud/[service]', { service: answer.service }));

	const fileOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
	const whereOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

	async function takeOut() {
		busy = true;
		try {
			await takeGoneOut(answer.service);
			await refreshCloud();
			await invalidateAll();
			onclose();
		} finally {
			busy = false;
		}
	}
</script>

<Sheet {open} {onclose} label={title}>
	<div class="gone" data-cloud-gone={answer.service}>
		<div class="head">
			<span class="h">{title}</span>
			<span class="k">{m.cloud_gone_found()}</span>
		</div>
		<ul>
			{#each answer.gone as g (g.path)}
				<li>
					<span class="tx">
						<span class="p">{fileOf(g.path)}</span>
						<span class="k"
							>{[whereOf(g.path).toUpperCase(), m.cloud_gone_why({ name })]
								.filter(Boolean)
								.join(' · ')}</span
						>
					</span>
					<a class="again" href={back} onclick={onclose}
						>{PICKS[answer.service] === 'picker'
							? m.cloud_gone_pick_again()
							: m.cloud_gone_choose_again()}</a
					>
				</li>
			{/each}
		</ul>
		<div class="k foot">
			{PICKS[answer.service] === 'picker' ? m.cloud_gone_foot_drive() : m.cloud_gone_foot_browse()}
		</div>
		<div class="acts">
			<button type="button" onclick={onclose}>{m.folder_close()}</button>
			<button type="button" class="go" disabled={busy} onclick={takeOut} data-cloud-take-out
				>{m.cloud_take_out({ count: n, n: num(n) })}</button
			>
		</div>
	</div>
</Sheet>

<style>
	.gone {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.head {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.h {
		font-family: var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: var(--hairline);
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 56px;
		padding: 6px 0;
		border-bottom: var(--hairline);
	}
	.tx {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.p {
		overflow-wrap: anywhere;
	}
	.again {
		flex: none;
		font-family: var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-1);
	}
	.acts {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 14px;
		border: var(--hairline);
		background: var(--surface-page);
		color: var(--text-1);
		font-family: var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.acts .go {
		background: var(--accent);
		color: var(--on-accent);
		border-color: var(--accent);
	}
</style>
