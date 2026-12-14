<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Band from '$lib/components/chrome/Band.svelte';
	import { draftOf, keepDraft } from '$lib/components/series-edit/draft';
	import { m } from '$lib/paraglide/messages';
	import { onDestroy } from 'svelte';

	/**
	 * The series went while its edit page was open (deleted on another device):
	 * the words typed are still here to be copied, and nothing else is. Any other
	 * error, and a hidden series' with reveal off, is the app's plain one.
	 */
	const draft = draftOf(Number(page.params.id), page.data.reveal === true);
	onDestroy(() => keepDraft(null));
</script>

{#if draft && page.status === 404}
	<Band title={m.edit_gone()} detail={m.edit_gone_detail()} wrap>
		{#snippet action()}<a href={resolve('/')}>{m.edit_gone_library()}</a>{/snippet}
	</Band>
	<div class="typed" data-edit-gone>
		<h1>{draft.typed.title}</h1>
		{#each draft.typed.names as name (name)}<p class="name">{name}</p>{/each}
		<p>{draft.typed.description}</p>
	</div>
{:else}
	<h1>{page.status}</h1>
	<p>{page.error?.message}</p>
{/if}

<style>
	.typed {
		max-width: 760px;
		padding: 18px var(--pad) 48px;
		overflow-wrap: anywhere;
	}
	.typed h1 {
		margin: 0 0 12px;
		font: var(--type-title);
	}
	.typed p {
		margin: 0 0 12px;
		font: 400 16px/1.55 var(--font-sans);
		color: var(--text-prose);
		white-space: pre-line;
	}
	.typed .name {
		margin-bottom: 4px;
		color: var(--text-2);
	}
</style>
