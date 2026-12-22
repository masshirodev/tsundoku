<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Band from '$lib/components/chrome/Band.svelte';
	import { ago } from '$lib/library/tracking';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import ServerTop from '../ServerTop.svelte';
	import ServerTile from '../ServerTile.svelte';
	import type { PageData } from './$types';

	/**
	 * A server's page (doc/OPDS.md, "A server reads as a source"; the boards
	 * Server-Desktop, Server-Landscape and Server-Phone). HOME draws the root's
	 * groups and links; a tab or a feed of books is the cover grid; a feed of
	 * links is ruled rows with their counts. MORE ↓ counts what is loaded,
	 * never a total the feed doesn't give.
	 */
	let { data }: { data: PageData } = $props();
	const s = $derived(data.server);
	const p = $derived(data.page);
	const base = $derived(resolve('/browse/server/[id]', { id: String(s.id) }));
	const hue = (t: string) => [...t].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 0);
	const pad = (n: number) => String(n).padStart(2, '0');
	/** The away band's detail with when it last answered: `ago` is the amount alone. */
	const lastAway = (host: string, at: number) => {
		const a = ago(at, data.now);
		return a ? m.opds_away_detail_last({ host, when: a }) : m.opds_away_detail_last_now({ host });
	};
	const seriesHref = (feed: string, book: string | null) =>
		`${resolve('/browse/server/[id]/series', { id: String(s.id) })}?feed=${encodeURIComponent(feed)}${book ? `&book=${encodeURIComponent(book)}` : ''}`;
	const feedHref = (href: string) => `${base}?feed=${encodeURIComponent(href)}&row=1`;
	const tabHref = (id: string) => `${base}?tab=${id}`;
	/** MORE ↓: the same page, one more of the feed's pages loaded. */
	const moreHref = $derived.by(() => {
		// A string built once per change, never mutated by the page, so a plain URLSearchParams.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const u = new URLSearchParams();
		if (data.q) u.set('q', data.q);
		else if (p?.mode === 'tab' && p.tab) u.set('tab', p.tab);
		else if (p?.mode === 'feed') {
			const f = page.url.searchParams.get('feed');
			if (f) u.set('feed', f);
		}
		u.set('pages', String((p?.pages ?? 1) + 1));
		return `${base}?${u}`;
	});
	const loaded = $derived(p ? p.tiles.length + p.rows.length : 0);
</script>

<svelte:head><title>{m.browse_source_doc_title({ name: s.name.toLowerCase() })}</title></svelte:head
>

<div class="screen">
	<ServerTop
		server={s}
		back={p && p.mode !== 'home' ? base : resolve('/browse')}
		search={!!p?.search}
		q={data.q}
	/>

	{#if data.added}
		<Band title={m.opds_added_band({ name: s.name })} detail={m.opds_added_band_detail()} />
	{/if}

	{#if data.trouble}
		<!-- A server away from home is not a missing source: its page waits, and nothing is marked gone (note n6). -->
		<div class="away" role="alert">
			<div class="away-text">
				<div class="away-t">
					{data.trouble.kind === 'sign-in'
						? m.opds_signin_refused_band({ name: s.name })
						: m.opds_away_band({ name: s.name })}
				</div>
				<div class="away-d">
					{data.trouble.kind === 'sign-in'
						? m.opds_signin_refused_detail()
						: s.answeredAt
							? lastAway(s.where, s.answeredAt)
							: m.opds_away_detail({ host: s.where })}
				</div>
			</div>
			{#if data.trouble.kind === 'sign-in'}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built on the resolved base, with its query -->
				<a class="away-go" href={resolve('/settings') + '#servers'}>{m.opds_change_signin()}</a>
			{:else}
				<a class="away-go" href="{base}?again=1" data-sveltekit-reload>{m.opds_try_again()}</a>
			{/if}
		</div>
	{/if}

	{#if p}
		<nav class="tabs" aria-label={m.opds_lists()}>
			<a class="tab" class:on={p.mode === 'home'} href={base}>{m.opds_home()}</a>
			{#each p.tabs as t (t.id)}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built on the resolved base, with its query -->
				<a class="tab" class:on={p.tab === t.id && p.mode !== 'search'} href={tabHref(t.id)}
					>{t.title.toUpperCase()}</a
				>
			{/each}
			{#if p.mode === 'search'}<span class="tab on">{m.opds_search_word()}</span>{/if}
		</nav>

		{#if p.mode === 'home'}
			{#each p.sections as sec, i (i)}
				<div class="label">
					<span>{pad(i + 1)} — {sec.title.toUpperCase()}</span>
					<span class="r"
						>{sec.count !== null ? num(sec.count) : ''}{#if sec.href && sec.tiles.length}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built on the resolved base, with its query -->
							· <a href={feedHref(sec.href)}>{m.opds_all()}</a>{/if}</span
					>
				</div>
				{#if sec.tiles.length}
					<div class="grid">
						{#each sec.tiles as t (t.id)}<ServerTile
								tile={t}
								href={seriesHref(t.feed, t.book)}
								hue={hue(t.title)}
							/>{/each}
					</div>
				{/if}
				{#if sec.rows.length}
					<div class="rows">
						{#each sec.rows as r (r.href)}
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built on the resolved base, with its query -->
							<a class="row" href={feedHref(r.href)}>
								<span class="rt">{r.title}</span>
								<span class="rc"
									>{r.count !== null ? m.opds_series_n({ count: r.count, n: num(r.count) }) : ''} →</span
								>
							</a>
						{/each}
					</div>
				{/if}
			{/each}
			<p class="foot">{m.opds_home_foot()}</p>
		{:else}
			<div class="label">
				<span
					>{p.mode === 'search'
						? m.opds_in_server({ name: s.name.toUpperCase() })
						: p.title.toUpperCase()}</span
				>
				<span class="r">{m.opds_so_far({ n: num(loaded) })}</span>
			</div>
			{#if !p.tiles.length && !p.rows.length}
				<p class="foot">{p.mode === 'search' ? m.opds_search_none() : m.opds_feed_empty()}</p>
			{/if}
			{#if p.rows.length}
				<div class="rows">
					{#each p.rows as r (r.href)}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built on the resolved base, with its query -->
						<a class="row" href={feedHref(r.href)}>
							<span class="rt">{r.title}</span>
							<span class="rc"
								>{r.count !== null ? m.opds_series_n({ count: r.count, n: num(r.count) }) : ''} →</span
							>
						</a>
					{/each}
				</div>
			{/if}
			{#if p.tiles.length}
				<div class="grid">
					{#each p.tiles as t (`${t.feed} ${t.id}`)}<ServerTile
							tile={t}
							href={seriesHref(t.feed, t.book)}
							hue={hue(t.title)}
						/>{/each}
				</div>
			{/if}
			{#if p.more}
				<div class="more">
					<span class="pg">{m.opds_so_far({ n: num(loaded) })}</span>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from base, resolved above -->
					<a class="go" href={moreHref} data-sveltekit-noscroll>{m.opds_more()}</a>
				</div>
			{/if}
			{#if p.mode === 'search'}<p class="foot">{m.opds_search_foot()}</p>{/if}
		{/if}
	{/if}
</div>

<style>
	.screen {
		min-height: 100%;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
	}
	.tabs {
		flex-shrink: 0;
		display: flex;
		overflow-x: auto;
		border-bottom: var(--hairline);
	}
	.tab {
		padding: 14px 16px;
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
		color: var(--text-1);
		text-decoration: none;
	}
	.tab.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* The board Server-Landscape: the lists sit inside the page's padding, a
	   ruled label over a boxed grid or boxed rows. */
	.label {
		flex-shrink: 0;
		display: flex;
		justify-content: space-between;
		gap: 12px;
		margin: 0 var(--pad);
		padding: 18px 0 12px;
		border-bottom: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.label .r {
		white-space: nowrap;
	}
	/* ALL → is a cell standing on the label's own rule, at its end: four
	   sides, --hit-min tall. Its bottom side lies on the rule (12px of padding
	   and the rule's 1px) and it takes the rest from the 18px above, so the
	   label keeps its height. The label's line is 15.6px (13px/1.2), laid
	   out as 15.58: counting it as 13px leaves the stretched cell 2.6px past
	   --hit-min, never a rounding under it. */
	.label .r {
		display: flex;
		align-items: stretch;
		gap: 0.5em;
	}
	.label a {
		display: flex;
		align-items: center;
		margin: calc(13px + 13px - var(--hit-min)) 0 -13px;
		padding: 0 16px;
		border: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.label a:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* A TV's --hit-min (56px) is taller than the label: the cell stops at
	   the label's top edge rather than reach into the rows above. */
	@media (pointer: none) and (min-width: 900px) {
		.label a {
			margin-top: -18px;
		}
	}
	.grid {
		flex-shrink: 0;
		display: grid;
		grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr));
		gap: 1px;
		margin: 12px var(--pad) 0;
		border: 1px solid var(--line-1);
		background: var(--line-1);
	}
	.rows {
		margin: 12px var(--pad) 0;
		border: 1px solid var(--line-1);
		border-bottom: 0;
	}
	.row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 16px;
		min-height: 56px;
		padding: 0 20px;
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.row:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.rt {
		font: 500 16px/1.3 var(--font-sans);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.rc {
		flex-shrink: 0;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.more {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 52px;
		margin: 0 var(--pad);
		border: 1px solid var(--line-1);
		border-top: 0;
	}
	.pg {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 20px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.go {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		color: var(--text-1);
		text-decoration: none;
	}
	.foot {
		margin: 0;
		padding: 20px var(--pad);
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	/* The away band: the house's ink rule and a hollow mark, never a new colour (note n6). */
	.away {
		display: flex;
		align-items: stretch;
		border-bottom: var(--hairline);
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.away-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 12px var(--pad);
	}
	.away-t {
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.away-d {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.away-go {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
		white-space: nowrap;
	}
</style>
