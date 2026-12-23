<script lang="ts">
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * A tag tapped on the series screen (doc/SERIES.md, the TAGS row): where to
	 * look for it. Two rows: the library's person or tag page, and the series'
	 * own source finding it (its genre's filter included, or a search for the
	 * value, decided by the server once the source's filters have answered).
	 * Built on the shared Sheet, with UnfoldSheet's head and its rows' cells,
	 * so it is a scope on a TV: the first row takes focus, and BACK closes it.
	 */
	let {
		open,
		tag,
		source,
		libraryHref,
		sourceHref,
		onclose
	}: {
		open: boolean;
		/** What was tapped: its namespace as the row names it, and the value. */
		tag: { namespace: string; value: string } | null;
		/** The source's name, as BROWSE lists it. */
		source: string;
		libraryHref: string;
		sourceHref: string;
		onclose: () => void;
	} = $props();

	/**
	 * IN <SOURCE> chosen, while the browser waits on `tag-search`: up to
	 * TAG_SCHEMA_WAIT_MS on a cold source, with nothing else on screen saying
	 * so (a TV's WebView has no loading bar). The row says it is busy until the
	 * page goes; BACK restores this page from the bfcache, where nothing else
	 * runs, so `pageshow` clears it, and so does another tag.
	 */
	let finding = $state(false);
	$effect(() => {
		void tag;
		finding = false;
	});
</script>

<svelte:window onpageshow={() => (finding = false)} />

<Sheet {open} {onclose} label={m.series_tag_label({ tag: tag?.value ?? m.series_tag_this() })}>
	<div class="head sheet-head">
		<span class="h"
			><span class="ns">{tag?.namespace ? tag.namespace.toUpperCase() : m.series_tag_ns()}</span
			>{tag?.value}</span
		>
		<button type="button" class="x" aria-label={m.chrome_close()} onclick={onclose}>✕</button>
	</div>
	<!-- eslint-disable svelte/no-navigation-without-resolve -- both hrefs are built on resolve() by the panel -->
	<nav class="rows" aria-label={m.series_tag_where()}>
		<a class="row" href={libraryHref} data-focus-start onclick={onclose}>
			<span class="t">{m.series_tag_in_library()}</span>
			<span class="go" aria-hidden="true">→</span>
		</a>
		<!-- A server route (`tag-search`), not a page: it waits for the source's filters, then
		     303s there. The sheet stays while the browser waits (up to TAG_SCHEMA_WAIT_MS on a
		     cold source), so the row just chosen stays in view instead of the screen falling
		     back to the TAGS row as if nothing had been tapped. -->
		<a
			class="row"
			class:finding
			href={sourceHref}
			data-sveltekit-reload
			aria-busy={finding ? 'true' : undefined}
			onclick={() => (finding = true)}
		>
			<span class="t"
				>{m.series_tag_in_source({ source: source.toUpperCase() })}{#if finding}<span class="wait"
						>{m.series_tag_finding({ source: source.toUpperCase() })}</span
					>{/if}</span
			>
			<span class="go" aria-hidden="true">→</span>
		</a>
	</nav>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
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
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px var(--pad);
		font: 500 15px var(--font-sans);
		overflow-wrap: anywhere;
	}
	.ns {
		flex-shrink: 0;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.x {
		width: 64px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 18px var(--font-mono);
		cursor: pointer;
	}
	.rows {
		display: flex;
		flex-direction: column;
	}
	.row {
		display: flex;
		align-items: center;
		min-height: 64px;
		padding: 0 0 0 var(--pad);
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.row:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.t {
		flex: 1;
		min-width: 0;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		overflow-wrap: anywhere;
	}
	.go {
		width: 64px;
		align-self: stretch;
		display: flex;
		align-items: center;
		justify-content: center;
		border-left: var(--hairline);
		font: 500 16px var(--font-mono);
	}
	/* The row chosen, while its source's filters are asked. */
	.row.finding .t {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.wait {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
</style>
