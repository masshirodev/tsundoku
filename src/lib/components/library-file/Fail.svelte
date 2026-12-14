<script lang="ts">
	import type { Snippet } from 'svelte';

	/** What is wrong, what it is about, and what to do (board C9's `.fail`): a 3px ink rule. */
	let { a, b, c = '', acts }: { a: string; b: string; c?: string; acts?: Snippet } = $props();
</script>

<div class="fail" role="alert">
	<div class="a">{a}</div>
	<div class="b">{b}</div>
	{#if c}<div class="c">{c}</div>{/if}
	{#if acts}<div class="acts">{@render acts()}</div>{/if}
</div>

<style>
	.fail {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 16px 20px;
		border: var(--hairline);
		box-shadow: inset 3px 0 0 var(--text-1);
		overflow-wrap: anywhere;
	}
	.a {
		font: 500 14px/1.35 var(--font-mono);
	}
	.b {
		font: 400 13px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.c {
		font: 500 13px/1.5 var(--font-mono);
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-top: 8px;
	}
</style>
