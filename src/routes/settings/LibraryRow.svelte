<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * One of 05 — LIBRARY's rows about the library file: a name over a line, an
	 * act beside them, a note under a rule, and whose it is. SETTINGS' own grid
	 * and measurements; on a phone the act and the scope take lines of their own.
	 */
	let {
		id,
		label,
		short,
		name,
		meta,
		act,
		note,
		scope,
		dim = false
	}: {
		id: string;
		label: string;
		/** The label where its column has no room for nine letters. */
		short?: string;
		name: string;
		meta: string | Snippet;
		act?: Snippet;
		note?: Snippet;
		scope: Snippet;
		dim?: boolean;
	} = $props();
</script>

<div class="row library" class:dim data-row={id}>
	<div class="label" data-short={short}><span class="full">{label}</span></div>
	<div class="ctl">
		<div class="body">
			<div class="who">
				<div class="name">{name}</div>
				<div class="meta">
					{#if typeof meta === 'string'}{meta}{:else}{@render meta()}{/if}
				</div>
			</div>
			{#if act}{@render act()}{/if}
		</div>
		{#if note}<div class="note">{@render note()}</div>{/if}
		<div class="scope inline">{@render scope()}</div>
	</div>
	<div class="scope side">{@render scope()}</div>
</div>

<style>
	.row {
		display: flex;
		align-items: stretch;
		min-height: 68px;
		border-bottom: var(--hairline);
	}
	.label {
		display: flex;
		align-items: center;
		width: var(--label-w);
		flex-shrink: 0;
		box-sizing: border-box;
		padding-left: var(--pad);
		padding-right: 8px;
		border-right: var(--hairline);
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.ctl {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.row.dim .label,
	.row.dim .ctl {
		opacity: 0.4;
	}
	.body {
		flex: 1;
		display: flex;
		align-items: stretch;
	}
	.who {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 12px 14px;
	}
	.name {
		font: 500 15px/1.35 var(--font-sans);
	}
	.meta,
	.note {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.note {
		padding: 10px 14px 12px;
		border-top: var(--hairline);
	}
	.scope {
		font: 500 12px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.side {
		width: var(--scope-w);
		flex-shrink: 0;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: flex-start;
		gap: 8px;
		padding: 10px 14px;
		border-left: var(--hairline);
	}
	.inline {
		display: none;
	}
	@media (max-width: 599px) {
		.label[data-short] > .full {
			display: none;
		}
		.label[data-short]::after {
			content: attr(data-short);
		}
		.side {
			display: none;
		}
		.inline {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 6px 12px;
			padding: 8px 14px;
			border-top: var(--hairline);
		}
		.body {
			flex-direction: column;
		}
		.who {
			flex: none;
		}
	}
</style>
