<script lang="ts">
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import type { NotRead } from '$lib/import/folder-plan';
	import { whyLine } from '$lib/web/folder-view';

	/**
	 * NOT READ (handoff `web-edition-folder`, Err-NotRead-Desktop): every file the
	 * scan met and did not read, by its path in the folder and why. Never
	 * skipped silently (the owner's decision 2).
	 */
	let {
		open,
		name,
		list,
		onclose
	}: { open: boolean; name: string; list: NotRead[]; onclose: () => void } = $props();
	const title = $derived(
		m.folder_not_read_title({ count: list.length, n: num(list.length), name: name.toUpperCase() })
	);
</script>

<Sheet {open} {onclose} label={title}>
	<div class="nr" data-not-read>
		<div class="head">
			<span class="h">{title}</span>
			<span class="k">{m.folder_not_read_again()}</span>
		</div>
		<ul>
			{#each list as f (f.path)}
				<li><span class="p">{f.path}</span><span class="k">{whyLine(f.why)}</span></li>
			{/each}
		</ul>
		<div class="k foot">{m.folder_not_read_foot()}</div>
		<div class="acts"><button type="button" onclick={onclose}>{m.folder_close()}</button></div>
	</div>
</Sheet>

<style>
	.nr {
		padding: var(--pad);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.head {
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
	}
	.h {
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: var(--tracking-label);
	}
	/* Inside the sheet's padding: a block, framed, with a hairline between rows. */
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		border: var(--hairline);
	}
	li {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 12px;
	}
	li + li {
		border-top: var(--hairline);
	}
	.p {
		overflow-wrap: anywhere;
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
		flex-shrink: 0;
	}
	.foot {
		flex-shrink: 1;
	}
	.acts {
		display: flex;
		justify-content: flex-end;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		font-family: var(--font-mono);
		text-transform: uppercase;
	}
</style>
