<script lang="ts">
	import Sheet from './Sheet.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * KEEP ON PHONE's sheets (doc/OFFLINE.md, "Kept on the phone";
	 * Keep-on-phone boards 1B, 3E, 3G): ALL N's, which asks before a whole
	 * series joins the queue, and REMOVE ALL's. The title, a choice where
	 * there is one (all or unread only; the part that fits or all with the
	 * rest waiting), what it will do in plain lines, then two cells: CANCEL or
	 * RAISE THE LIMIT, and the action in the accent. ConfirmSheet's shape,
	 * but its action is the app's, not a form post.
	 */
	type Option = { id: string; t: string; m: string };
	type Line = { t: string; strong?: boolean };
	type Act = { label: string; onclick: () => void | Promise<void> };

	let {
		open,
		title,
		options = [],
		chosen = $bindable(''),
		lines,
		left,
		right,
		onclose
	}: {
		open: boolean;
		title: string;
		options?: Option[];
		chosen?: string;
		lines: Line[];
		/** CANCEL by default; RAISE THE LIMIT where the pick doesn't fit. */
		left?: Act;
		right: Act;
		onclose: () => void;
	} = $props();

	let busy = $state(false);

	async function go() {
		busy = true;
		try {
			await right.onclick();
		} finally {
			busy = false;
		}
	}
</script>

<Sheet {open} {onclose} label={title}>
	<div class="head">
		<span class="h">{title}</span>
		<button type="button" class="x" aria-label={m.chrome_close()} onclick={onclose}>✕</button>
	</div>
	{#if options.length}
		<div class="opts" role="radiogroup" aria-label={title}>
			{#each options as o (o.id)}
				<button
					type="button"
					role="radio"
					aria-checked={chosen === o.id}
					class="opt"
					class:on={chosen === o.id}
					data-keep-option={o.id}
					onclick={() => (chosen = o.id)}
				>
					<span class="ot">{o.t}</span>
					<span class="om">{o.m}</span>
					<span class="ok" aria-hidden="true">{chosen === o.id ? '✓' : ''}</span>
				</button>
			{/each}
		</div>
	{/if}
	<div class="body">
		{#each lines as line (line.t)}<p class:strong={line.strong}>{line.t}</p>{/each}
	</div>
	<div class="actions">
		<button
			type="button"
			data-keep-left
			onclick={() => (left ? left.onclick() : onclose())}
			disabled={busy}>{left?.label ?? m.chrome_cancel()}</button
		>
		<button type="button" class="go" data-keep-go onclick={go} disabled={busy}
			>{busy ? m.chrome_working() : right.label}</button
		>
	</div>
</Sheet>

<style>
	.head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.h {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 12px var(--pad);
		font: 500 16px var(--font-mono);
		letter-spacing: var(--tracking-label);
		overflow-wrap: anywhere;
	}
	.x {
		width: 64px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 400 20px var(--font-mono);
		cursor: pointer;
	}
	.opts {
		display: flex;
		flex-direction: column;
		border-bottom: var(--hairline);
	}
	.opt {
		display: grid;
		grid-template-columns: 1fr 44px;
		grid-template-rows: auto auto;
		gap: 4px 0;
		align-items: center;
		padding: 14px 0 14px var(--pad);
		border: 0;
		border-bottom: var(--hairline);
		background: none;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.opt:last-child {
		border-bottom: 0;
	}
	.opt.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.ot {
		font: 400 15px var(--font-sans);
	}
	.om {
		grid-row: 2;
		font: 400 12px var(--font-mono);
		letter-spacing: 0.04em;
		opacity: 0.75;
	}
	.ok {
		grid-row: 1 / 3;
		grid-column: 2;
		text-align: center;
		font: 500 15px var(--font-mono);
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 20px var(--pad);
		border-bottom: var(--hairline);
	}
	.body p {
		margin: 0;
		font: 400 13px var(--font-mono);
		line-height: 1.5;
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.body p.strong {
		color: var(--text-1);
	}
	.actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
	}
	.actions button {
		height: 64px;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: var(--tracking-label);
		cursor: pointer;
	}
	.actions button + button {
		border-left: var(--hairline);
	}
	.actions .go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
