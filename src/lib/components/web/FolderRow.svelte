<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { folder } from '$lib/web/folder-state.svelte';
	import { rowLine } from '$lib/web/folder-view';

	/**
	 * The sidebar's folder row, under the shelves (doc/WEB-FOLDER.md; handoff
	 * `web-edition-folder`, Done-Desktop and the Later and Err boards): the
	 * folder's name and its series, then what it is now. RESCAN asks first, as
	 * the sidebar's own does: `onrescan` opens the layout's question.
	 */
	let { onrescan }: { onrescan: () => void } = $props();

	const f = $derived(folder.now);
	// The clock moves the line on (READ 2 MIN AGO), a minute at a time.
	let now = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (now = Date.now()), 60_000);
		return () => clearInterval(t);
	});
	const row = $derived(f?.present ? rowLine(f, now) : null);
</script>

{#if f?.present && row}
	<div class="folder" data-folder-row aria-label={m.folder_row_label({ name: f.name })}>
		<div class="name"><span class="t">{f.name}</span><span class="n">{num(f.series)}</span></div>
		<div class="meta">
			{row.line}{#if row.rescan}&#32;·&#32;<button type="button" class="link" onclick={onrescan}
					>{m.nav_rescan()}</button
				>{/if}
		</div>
	</div>
{/if}

<style>
	.folder {
		padding: 10px 0 6px;
		border-top: var(--hairline);
		margin-top: 6px;
	}
	.name {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-size: var(--type-row);
	}
	.t {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.n,
	.meta {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--text-2);
	}
	.meta {
		margin-top: 2px;
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		letter-spacing: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
