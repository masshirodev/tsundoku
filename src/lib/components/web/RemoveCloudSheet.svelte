<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { removeCloud } from '$lib/web/cloud/page';
	import { SERVICE_NAME } from '$lib/web/cloud/services';
	import { cloud, refreshCloud } from '$lib/web/cloud/state.svelte';
	import { upperName, type CloudAnswer } from '$lib/web/cloud/view';
	import { size } from '$lib/web/folder-view';

	/**
	 * REMOVE asks (handoff `web-edition-cloud`, Settings-Remove-Desktop; note
	 * n6): keep its series, checked by default, or take them out, remembered by
	 * series key so picking the same files brings them back as they were.
	 * Either way the sign-in is forgotten in this browser, what was kept here
	 * is deleted, and nothing in the service is touched. SIGN OUT is the
	 * lighter step, and the sheet says so.
	 */
	let { open, answer, onclose }: { open: boolean; answer: CloudAnswer; onclose: () => void } =
		$props();

	let takeOut = $state(false);
	let busy = $state(false);
	const title = $derived(m.cloud_remove_title({ name: upperName(answer.service) }));

	/** Why the last REMOVE was not confirmed: the sheet stays open and says so. */
	let said = $state('');
	$effect(() => {
		if (!open) said = '';
	});

	/**
	 * The sheet closes on a REMOVE the library confirmed, and on one whose
	 * answer was lost with the tab after it landed: the library's next answer
	 * no longer has the service, so its row goes, and the sheet must be closed
	 * through `onclose` rather than unmounted with it, or the page's flag that
	 * opens it stays set and the sheet opens by itself over the next one. One
	 * refused, or lost before it landed, keeps the sheet open with its line.
	 */
	async function remove() {
		busy = true;
		said = '';
		try {
			const r = await removeCloud(answer.service, takeOut);
			await refreshCloud();
			await invalidateAll();
			if (r.removed || !cloud.now.find((a) => a.service === answer.service)?.present) onclose();
			else said = r.said;
		} finally {
			busy = false;
		}
	}
</script>

<Sheet {open} {onclose} label={title}>
	<div class="rm" data-remove-cloud={answer.service}>
		<div class="head">
			<span class="h">{title}</span>
			<span class="k">{answer.account.toUpperCase()}</span>
		</div>
		<p>{m.cloud_remove_q({ count: answer.series, n: num(answer.series) })}</p>
		{#if said}<div class="k said" role="status">{said}</div>{/if}
		<label class="opt">
			<input
				type="radio"
				name="take"
				value="keep"
				checked={!takeOut}
				onchange={() => (takeOut = false)}
			/>
			<span>
				<span class="t">{m.cloud_remove_keep()}</span>
				<span class="p">{m.cloud_remove_keep_p()}</span>
			</span>
		</label>
		<label class="opt">
			<input
				type="radio"
				name="take"
				value="out"
				checked={takeOut}
				onchange={() => (takeOut = true)}
			/>
			<span>
				<span class="t">{m.cloud_remove_out()}</span>
				<span class="p">{m.cloud_remove_out_p()}</span>
			</span>
		</label>
		<p>
			{m.cloud_remove_either_a()}<b
				>{answer.way === 'copy'
					? m.cloud_remove_either_copy({ size: size(answer.bytes) })
					: m.cloud_remove_either_kept()}</b
			>{m.cloud_remove_either_c({ name: SERVICE_NAME[answer.service] })}
		</p>
		<div class="k">{m.cloud_remove_foot()}</div>
		<div class="acts">
			<button type="button" onclick={onclose}>{m.folder_cancel()}</button>
			<button type="button" class="go" onclick={remove} disabled={busy} data-cloud-remove-go
				>{title}</button
			>
		</div>
	</div>
</Sheet>

<style>
	/* The answer to the press: the reader's to read, in the body's colour. */
	.k.said {
		color: var(--text-1);
	}
	.rm {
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
	.k,
	.p {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	p {
		margin: 0;
	}
	.opt {
		display: flex;
		gap: 12px;
		align-items: flex-start;
		padding: 10px 0;
		border-top: var(--hairline);
		cursor: pointer;
	}
	.opt > span {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.t {
		font-weight: 500;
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
