<script lang="ts">
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * A server's bar, on its page and its series' pages: ←, its name with OPDS
	 * and where it is, its search when the catalog offers one (otherwise the
	 * field is not drawn), and SETTINGS, which is SETTINGS › 05 — LIBRARY's row.
	 */
	let {
		server,
		back,
		search = false,
		q = ''
	}: {
		server: { id: number; name: string; where: string };
		back: string;
		search?: boolean;
		q?: string;
	} = $props();
	const page = $derived(resolve('/browse/server/[id]', { id: String(server.id) }));

	/**
	 * The search box's term. Bound, not drawn from `q`: a page reached by a whole
	 * load (ADD THE SERVER answers 303, a reload) draws `value={q}` on the server,
	 * and a term typed before the script runs was reset by hydration, so Enter
	 * searched for nothing. A bound value takes what was typed (Svelte's
	 * `bind_value`, on hydration, reads the input's own value when it differs).
	 * It follows `q` only when `q` changes (a client step to another search on
	 * the same mount), never at mount, which would undo the same typing.
	 */
	// svelte-ignore state_referenced_locally
	let term = $state(q);
	// svelte-ignore state_referenced_locally
	let lastQ = q;
	$effect.pre(() => {
		if (q === lastQ) return;
		lastQ = q;
		term = q;
	});
</script>

<TopBar label={m.opds_server_bar({ name: server.name })}>
	{#snippet middle()}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller resolves back -->
		<a class="cell back" href={back} aria-label={m.opds_back()} use:backLink>←</a>
		<div class="title">
			<span class="name">{server.name}</span>
			<span class="sub">OPDS{server.where ? ` · ${server.where}` : ''}</span>
		</div>
		{#if search}
			<form method="GET" action={page} class="find">
				<input
					type="search"
					name="q"
					bind:value={term}
					placeholder={m.opds_search_server({ name: server.name })}
					aria-label={m.opds_search_server_label({ name: server.name })}
					autocomplete="off"
				/>
			</form>
		{/if}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the resolved settings page, at its servers -->
		<a class="cell settings" href={resolve('/settings') + '#servers'}
			><span class="long">{m.opds_settings()}</span><span class="short"
				>{m.opds_settings_short()}</span
			></a
		>
	{/snippet}
</TopBar>

<style>
	.cell {
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-1);
		text-decoration: none;
	}
	.back {
		width: 64px;
		flex-shrink: 0;
		font: 500 18px/1.2 var(--font-mono);
	}
	.title {
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
		padding: 0 20px;
		border-left: var(--hairline);
		flex: 1;
	}
	.name {
		font: 500 17px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.sub {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
		white-space: nowrap;
	}
	.find {
		display: flex;
		width: 360px;
		border-left: var(--hairline);
	}
	.find input {
		flex: 1;
		min-width: 0;
		border: 0;
		padding: 0 16px;
		background: none;
		color: var(--text-1);
		font: 400 14px var(--font-mono);
	}
	.settings {
		padding: 0 20px;
		border-left: var(--hairline);
		font: 500 14px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.short {
		display: none;
	}
	@media (max-width: 1099px) {
		.find {
			width: 220px;
		}
	}
	@media (max-width: 599px) {
		.title {
			padding: 0 12px;
		}
		.find {
			width: auto;
			flex: 1;
		}
		.title:has(+ .find) {
			display: none;
		}
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
		.settings {
			padding: 0 12px;
		}
	}
</style>
