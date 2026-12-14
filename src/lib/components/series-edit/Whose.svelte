<script lang="ts">
	import { m } from '$lib/paraglide/messages';

	/**
	 * Whose a fact is, in a word: EDITED (outlined, not saved yet), SET HERE (the
	 * accent badge), FROM ‹SOURCE›, or nothing where no true name can be said.
	 */
	let { edited, set, source }: { edited: boolean; set: boolean; source: string | null } = $props();
</script>

{#if edited}<span class="edited">{m.edit_edited()}</span>
{:else if set}<span class="set">{m.edit_set_here()}</span>
{:else if source}<span class="from">{m.edit_from({ source: source.toUpperCase() })}</span>{/if}

<style>
	.set,
	.edited {
		display: inline-flex;
		align-items: center;
		height: 20px;
		padding: 0 6px;
		font: var(--type-badge);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}
	.set {
		background: var(--accent);
		color: var(--on-accent);
	}
	.edited {
		border: 1px solid var(--text-1);
		color: var(--text-1);
	}
	.from {
		min-width: 0;
		font: var(--type-meta);
		letter-spacing: normal;
		color: var(--text-2);
		text-align: right;
		overflow-wrap: anywhere;
	}
</style>
