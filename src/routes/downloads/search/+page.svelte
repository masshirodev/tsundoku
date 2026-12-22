<script lang="ts">
	import BackToTop from '$lib/components/chrome/BackToTop.svelte';
	import { editionHere } from '$lib/web/room';
	import { answered, unanswered } from '$lib/web/words';
	import { backLink } from '$lib/back';
	import { engineDownLine } from '$lib/waiting';
	import EngineStarting from '$lib/components/web/EngineStarting.svelte';
	import { engineState } from '$lib/web/engine-state.svelte';
	import { engineWait } from '$lib/web/engine-state';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import type { SearchHit } from '$lib/server/download-types';
	import SearchField from '$lib/components/controls/SearchField.svelte';
	import { seriesHref } from '$lib/library/links';
	import { count } from '$lib/library/downloads';
	import { SvelteMap } from 'svelte/reactivity';
	import { untrack } from 'svelte';
	import { isSettled, type Settled } from '$lib/library/settled';
	import { SiteCheck } from '$lib/site-check.svelte';
	import { answerCounts, arrangeAnswers, sourceTitle } from '$lib/library/source-answers';
	import { isSearchCommand, runSearchCommand } from '$lib/library/commands';
	import { kindTab } from './source-kinds';
	import { m } from '$lib/paraglide/messages';
	import { num, upper } from '$lib/i18n/format';
	import type { Kind } from '$lib/library/kinds';
	import { enhance } from '$app/forms';

	/**
	 * Searching the sources. Results fill in source by source under their
	 * names; a source still asking shows two dashed rows, Index's "not here
	 * yet"; one that didn't answer says so with TRY AGAIN. A result already in
	 * the library says IN LIBRARY and opens it; the same title from another
	 * source says so, to head off a twin. Tabs narrow to one source. Without
	 * script the server waits for every source and sends their answers as
	 * values: streamed data needs script, and without it the page drew its
	 * waiting rows for good.
	 */
	let { data } = $props();

	// svelte-ignore state_referenced_locally
	let q = $state(data.q);
	const base = resolve('/downloads/search');
	/**
	 * A search's own address: the query, then the kind and the source
	 * when there is one. A source tab keeps the kind it was picked under, so
	 * ALL beside it is that kind's ALL.
	 */
	const href = (
		source?: string,
		kind: Kind | null = data.kind,
		all: boolean = data.asks?.askRest ?? false
	) =>
		`${base}?q=${encodeURIComponent(data.q)}${kind ? `&kind=${kind}` : ''}${source ? `&source=${source}` : ''}${all ? '&all=1' : ''}`;
	/** Both sections' sources: 01's, then 02's once ASK THEM was pressed. */
	const everyGroup = $derived([...data.groups, ...data.restGroups]);

	/**
	 * What each source answered, keyed by source, in the order the answers
	 * arrived: the matches are drawn in that order, so a late one joins below
	 * (the order MOVE's candidates share: `source-answers.ts`).
	 */
	const answers = new SvelteMap<string, Settled<SearchHit[]>>();
	// Without script the answers arrive as values: set at once, on the server too.
	for (const g of untrack(() => [...data.groups, ...data.restGroups]))
		if (isSettled(g.hits)) answers.set(g.id, g.hits);
	/** Bumped by every fresh load, so an answer for an earlier search is dropped. */
	let generation = 0;
	$effect(() => {
		const gen = ++generation;
		answers.clear();
		for (const g of everyGroup) {
			const h = g.hits;
			if (isSettled(h)) answers.set(g.id, h);
			else void h.then((s) => gen === generation && answers.set(g.id, s));
		}
	});
	/** TRY AGAIN and TRY ALL AGAIN: only the named sources are asked again (`./ask`). */
	function askAgain(ids: string[]) {
		const gen = generation;
		for (const id of ids) {
			answers.delete(id);
			// Under a kind, only that kind's sources answer again (`./ask`).
			const u = new URLSearchParams({
				q: data.q,
				source: id,
				...(data.kind && !data.only ? { kind: data.kind } : {})
			});
			void fetch(`${base}/ask?${u}`, { cache: 'no-store' })
				.then(async (r): Promise<Settled<SearchHit[]>> =>
					r.ok
						? ((await r.json()) as Settled<SearchHit[]>)
						: { ok: false, error: answered(editionHere(), r.status) }
				)
				.catch((): Settled<SearchHit[]> => ({ ok: false, error: unanswered(editionHere()) }))
				.then((s) => gen === generation && answers.set(id, s));
		}
	}
	const again = (ids: string[]) => (e: MouseEvent) => {
		e.preventDefault();
		askAgain(ids);
	};
	// A source still asking: is its site's check being passed? The engine
	// says for an extension, the app itself for a novel; asked only with
	// the engine set up, which BROWSE needs anyway.
	const checks = new SvelteMap<string, SiteCheck>();
	$effect(() => {
		if (!data.engine) return;
		for (const g of everyGroup) {
			if (answers.has(g.id)) {
				checks.get(g.id)?.stop();
				checks.delete(g.id);
			} else if (!checks.has(g.id)) {
				const c = new SiteCheck();
				c.start(g.id);
				checks.set(g.id, c);
			}
		}
	});
	$effect(() => () => {
		for (const c of checks.values()) c.stop();
	});

	/**
	 * The web edition's engine starting: every source of the engine's is still
	 * asking, so each is drawn waiting. Once it is up, they answer one by one
	 * and the line below counts them, as ever. A novel plugin never waits on it.
	 */
	const waitsOnEngine = (id: string) => engineState.starting && !id.startsWith('ln:');
	const engineOn = $derived(
		engineState.starting && everyGroup.some((g) => !answers.has(g.id) && waitsOnEngine(g.id))
			? engineWait(engineState.now, 0)
			: null
	);
	const counts = $derived(answerCounts(answers));
	/**
	 * Whether each fold is open, kept here: a fold whose sources are all being
	 * asked again leaves the list, and comes back as the user left it.
	 */
	const foldOpen = $state({
		first: { nothing: false, failed: false },
		rest: { nothing: false, failed: false }
	});
	const named = (gs: { id: string; name: string; lang: string }[]) =>
		gs.map((g) => ({ id: g.id, name: g.name, lang: g.lang }));
	/** 01's sources, then 02's, as the list names them, each arranged on its own. */
	const arranged = $derived(arrangeAnswers(named(data.groups), answers));
	const arrangedRest = $derived(arrangeAnswers(named(data.restGroups), answers));
	/** One section's answered and found, of its own sources' answers. */
	const countsOf = (gs: { id: string }[]) =>
		answerCounts(
			new Map(gs.flatMap((g) => (answers.has(g.id) ? [[g.id, answers.get(g.id)!]] : [])))
		);
	const firstCounts = $derived(countsOf(data.groups));
	const restCounts = $derived(countsOf(data.restGroups));
	/**
	 * What the band's button pins: the sources the library reads from, known
	 * now, or the ones whose answers found the title, known as they land.
	 */
	const toPin = $derived(
		data.asks?.offer === 'read-from'
			? data.asks.offered
			: data.groups.filter((g) => {
					const a = answers.get(g.id);
					return a?.ok && a.value.length > 0;
				})
	);
	/** The band's button: one source by name, several by how many and why. */
	const pinLabel = $derived(
		toPin.length === 1
			? m.downloads_search_pin_one({ name: upper(toPin[0].name) })
			: (data.asks?.offer === 'read-from'
					? m.downloads_search_pin_read_from
					: m.downloads_search_pin_found)({ n: num(toPin.length) })
	);
	/** The band's NO … SOURCE PINNED: "NO MANGA SOURCE PINNED", or plain "NO SOURCE PINNED". */
	const nonePinned = $derived(
		data.kind
			? m.downloads_search_none_pinned_kind({ kind: kindTab(data.kind) })
			: m.downloads_search_none_pinned()
	);
	/**
	 * ASK THEM's row: "3 MORE MANGA SOURCES NOT ASKED". Its two forms are two
	 * messages, since a plural message takes no input but its count, and this
	 * one carries the kind too; `rest` is never 0 here, so 1 is the one form.
	 */
	const restLine = (rest: number) => {
		const n = num(rest);
		if (!data.kind)
			return (rest === 1 ? m.downloads_search_rest_one : m.downloads_search_rest_other)({ n });
		const kind = kindTab(data.kind);
		return (rest === 1 ? m.downloads_search_rest_kind_one : m.downloads_search_rest_kind_other)({
			n,
			kind
		});
	};
	const answeredLine = (n: number) => m.downloads_search_answered({ count: n, n: num(n) });
	const foundLine = (n: number) => m.downloads_search_found({ count: n, n: count(n) });
	/**
	 * A kind cell's count: the hits its sources found so far. A kind this
	 * search did not ask (another one is picked) has none to say: `—`.
	 */
	const kindCount = (kind: Kind | null) => {
		const ids = everyGroup
			.map((g) => g.id)
			.filter((id) => kind === null || data.kindOf?.[id] === kind);
		if (ids.length === 0) return '—';
		let n = 0;
		for (const id of ids) {
			const v = answers.get(id);
			if (v?.ok) n += v.value.length;
		}
		return count(n);
	};
	const tabCount = (id: string) => {
		const v = answers.get(id);
		return v === undefined ? '…' : !v.ok ? '✕' : String(v.value.length);
	};
	/** In the ALL tab, a source shows three and links the rest. */
	const SHOWN = 3;

	/**
	 * The bar's leading `/` runs a command, as the library's does: the
	 * sources are searched for anything else. A refusal is said above the
	 * results, and the search that was here stays.
	 */
	let commandNote = $state('');
	/**
	 * Presses so far. A press clears the note as it starts, and its answer
	 * says a refusal only while it is still the latest: a command still
	 * running when the next press is refused must not wipe that refusal when
	 * it lands.
	 */
	let presses = 0;
	async function onSearch(e: SubmitEvent) {
		const text = String(new FormData(e.currentTarget as HTMLFormElement).get('q') ?? '');
		if (!isSearchCommand(text)) return;
		e.preventDefault();
		const press = ++presses;
		commandNote = '';
		const outcome = await runSearchCommand(text);
		if (press === presses && outcome.type === 'refused') commandNote = outcome.message;
	}
</script>

<svelte:head><title>{m.downloads_search_head()}</title></svelte:head>

<!-- eslint-disable svelte/no-navigation-without-resolve -- every href below is built from resolve(), by href() or seriesHref() -->

<form method="GET" action={base} class="search" onsubmit={onSearch}>
	<TopBar strong label={m.downloads_search_label()}>
		{#snippet left()}
			<a
				class="cell"
				href={data.q ? `${resolve('/search')}?q=${encodeURIComponent(data.q)}` : resolve('/search')}
				aria-label={m.downloads_search_back()}
				use:backLink>←</a
			>
		{/snippet}
		{#snippet middle()}
			<SearchField
				bind:value={q}
				placeholder={m.downloads_search_placeholder()}
				autofocus={!data.q}
			/>
		{/snippet}
		{#snippet right()}
			<a class="cell clear" href={base}>{m.downloads_search_clear()}</a>
		{/snippet}
	</TopBar>
	<!-- The way back to GET STARTED, while FIRST READ's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />
</form>

{#if commandNote}
	<div class="note" role="status">{commandNote}</div>
{/if}

{#if data.down}
	<div class="note">
		{m.downloads_search_down({ line: engineDownLine(__WEB_EDITION__) })}
	</div>
{:else if data.q && data.asks}
	{@const a = data.asks}
	{#if engineOn}<EngineStarting wait={engineOn} />{/if}
	<!-- The KIND band, the sources' tabs' idiom above them: ALL is every
	     source; a kind asks only its own. It ends in ASKS (c1142): what the
	     search asked first, and ALL SOURCES. One row on a TV. -->
	<div class="tabs kinds-row">
		{#if data.kinds.length > 1}
			<nav class="kinds" aria-label={m.downloads_search_kinds()}>
				<span class="tab lead-cell">{m.edit_fact_kind()}</span>
				<a class="tab" class:on={!data.kind} href={href(undefined, null)}
					><span>{m.downloads_search_all_kinds()}</span><span class="n"
						>{data.kind ? '—' : count(counts.found)}</span
					></a
				>
				{#each data.kinds as k (k.kind)}
					<a class="tab" class:on={data.kind === k.kind} href={href(undefined, k.kind)}
						><span>{kindTab(k.kind)}</span><span class="n">{kindCount(k.kind)}</span></a
					>
				{/each}
			</nav>
		{/if}
		<nav class="asks" aria-label={m.downloads_search_asks()}>
			<a
				class="tab"
				class:on={!a.askRest && a.mode !== 'all'}
				class:quiet={a.mode === 'all'}
				href={href(undefined, data.kind, false)}
				><span
					>{a.mode === 'recent'
						? m.downloads_search_last_browsed()
						: m.downloads_search_pinned()}</span
				><span class="n">{a.mode === 'all' ? 0 : a.first}</span></a
			>
			<a
				class="tab"
				class:on={a.askRest || a.mode === 'all'}
				href={href(undefined, data.kind, true)}
				data-sveltekit-preload-data="off"
				><span>{m.downloads_search_all_sources()}</span><span class="n">{a.total}</span></a
			>
		</nav>
	</div>
	{#if a.band && !data.only}
		{@const askedLast = m.downloads_search_asked_last({ n: num(a.first) })}
		{@const askedAll = m.downloads_search_asked_all({ n: num(a.first) })}
		<!-- Why this search asked what it did, and one press to pin. -->
		<div class="band" role="status">
			<div class="band-text">
				<span>
					{#if a.band === 'nothing-pinned'}{m.downloads_search_nothing_pinned()} · {askedLast}
					{:else if a.band === 'kind-none-pinned'}{nonePinned} · {a.mode === 'recent'
							? askedLast
							: askedAll}
					{:else}{m.downloads_search_nothing_yet()} · {askedAll}{/if}
				</span>
				<span class="dim">
					{#if a.band === 'nothing-pinned'}{m.downloads_search_pin_how({ browse: m.name_browse() })}
					{:else if a.band === 'kind-none-pinned'}{m.downloads_search_kind_how()}
					{:else}{m.downloads_search_until()}{__WEB_EDITION__
							? ` · ${m.downloads_search_slow_web()}`
							: ''}{/if}
				</span>
			</div>
			{#if toPin.length}
				<form method="POST" action="{href()}&/pin" use:enhance class="band-pin">
					{#each toPin as s (s.id)}<input type="hidden" name="source" value={s.id} />{/each}
					<button class:accent={a.band !== 'kind-none-pinned'}>{pinLabel}</button>
				</form>
			{/if}
		</div>
	{/if}
	<nav class="tabs" aria-label={m.downloads_search_sources()}>
		<a class="tab" class:on={!data.only} href={href()}
			><span>{m.downloads_search_all_tab()}</span><span class="n">{count(counts.found)}</span></a
		>
		{#each data.all as s (s.id)}
			<a class="tab" class:on={data.only === s.id} href={href(s.id)}
				><span>{sourceTitle(s)}</span><span class="n">{tabCount(s.id)}</span></a
			>
		{/each}
	</nav>

	{#if !engineOn || counts.answered > 0}{@render firstLabel(a)}{/if}
	{@render results(arranged, foldOpen.first)}

	{#if !data.only && a.rest > 0}
		{#if a.askRest}
			<div class="label rest-label">
				<div>
					{m.downloads_search_the_other({ n: num(a.rest) })} · {answeredLine(restCounts.answered)}
				</div>
				<div>{foundLine(restCounts.found)}</div>
			</div>
			<!-- Its waiting sources go on numbering from the first section's. -->
			{@render results(
				arrangedRest,
				foldOpen.rest,
				arranged.asking.filter((s) => waitsOnEngine(s.id)).length
			)}
		{:else}
			<!-- ALL SOURCES in the band and this row do the same thing (c1142). -->
			<div class="ask-rest">
				<span class="ask-text">
					<span>{restLine(a.rest)}</span>
					<span class="dim">{m.downloads_search_rest_stays()}</span>
				</span>
				<a href={href(undefined, data.kind, true)} data-sveltekit-preload-data="off"
					>{m.downloads_search_ask_them()}</a
				>
			</div>
		{/if}
	{/if}
{:else if !data.q}
	{@const n = data.asks?.mode === 'all' || !data.asks ? (data.asks?.total ?? 0) : data.asks.first}
	<div class="note">
		{m.downloads_search_type()} · {(data.asks?.mode === 'pinned'
			? m.downloads_search_pinned_asked
			: data.asks?.mode === 'recent'
				? m.downloads_search_recent_asked
				: m.downloads_search_all_asked)({ count: n, n: num(n) })}
	</div>
{/if}

{#snippet firstLabel(a: NonNullable<typeof data.asks>)}
	{@const asked = data.groups.length}
	<div class="label">
		<div>
			01 — {#if data.only || a.mode === 'all'}{m.downloads_search_sources_answered({
					count: asked,
					n: m.downloads_search_of({ a: num(firstCounts.answered), b: num(asked) })
				})}{:else if a.mode === 'recent'}{m.downloads_search_asked_last({ n: num(asked) })} · {answeredLine(
					firstCounts.answered
				)}{:else}{m.downloads_search_asked_pinned({ n: num(asked) })} · {answeredLine(
					firstCounts.answered
				)}{/if}
		</div>
		<div>{foundLine(firstCounts.found)}</div>
	</div>
{/snippet}

{#snippet results(
	ar: typeof arranged,
	fold: { nothing: boolean; failed: boolean },
	from: number = 0
)}
	<!-- The order MOVE's candidates share (doc/READING-ONLINE.md, the search
	     page): the sources with results first, in the order they answered;
	     the ones still asking as one line; then, folded at the end, the ones
	     that found nothing and the ones that did not answer. -->
	{#each ar.matches as found (found.source.id)}
		<div class="g-head">
			<span>{sourceTitle(found.source)}</span>
			<span class="dim">{found.hits.length}</span>
		</div>
		{#each data.only ? found.hits : found.hits.slice(0, SHOWN) as h (h.mangaId)}
			<!-- A preview asks the source: loaded on tap, not hover (see ResultTile).
			     An in-library hit is the series, not its preview, and keeps the
			     search it was found by as its origin, so its ← says SOURCES: the
			     same rule BROWSE's tile follows. -->
			<a
				class="hit"
				data-sveltekit-preload-data="tap"
				href={h.match.kind === 'in-library'
					? seriesHref(h.match.seriesId, page.url.pathname + page.url.search)
					: `${resolve('/downloads/source/[id]', { id: String(h.mangaId) })}?q=${encodeURIComponent(data.q)}`}
			>
				<Cover src={h.cover} width={44} height={62} />
				<span class="text">
					<span class="t">{h.parts.pre}<mark>{h.parts.mid}</mark>{h.parts.post}</span>
					<span class="m">
						{#if h.match.kind === 'in-library'}<span class="lead">{m.opds_in_library()}</span> · {h
								.match.meta}
						{:else if h.match.kind === 'same-title'}<span class="lead"
								>{m.downloads_search_same_title()}</span
							>{#if h.match.source}
								· {m.downloads_search_from({ source: h.match.source })}{/if}
						{:else}{h.meta}{/if}
					</span>
				</span>
				{#if h.match.kind === 'in-library'}<span class="open">{m.start_open_go()}</span>{/if}
			</a>
		{/each}
		{#if !data.only && found.hits.length > SHOWN}
			<a class="more" href={href(found.source.id)}
				>{m.downloads_search_more_from({
					n: num(found.hits.length - SHOWN),
					source: upper(found.source.name)
				})}</a
			>
		{/if}
	{/each}
	{@const held = ar.asking.filter((s) => waitsOnEngine(s.id))}
	{@const asking = ar.asking.filter((s) => !waitsOnEngine(s.id))}
	{#each held as s, i (s.id)}
		<div class="label held" data-waiting-source={s.id}>
			<span>{String(from + i + 1).padStart(2, '0')} — {sourceTitle(s)}</span>
			<span>{m.downloads_waiting_engine()}</span>
		</div>
		<div class="one-row" aria-hidden="true">
			{#each { length: 12 }, t (t)}
				<div class="tile"><i class="cv"></i><i class="tt"></i></div>
			{/each}
		</div>
	{/each}
	{#if asking.length}
		{@const checking = asking.find((s) => checks.get(s.id)?.since != null)}
		<div class="asking" role="status">
			<span>{m.downloads_search_still_asking({ n: num(asking.length) })}</span>
			<span class="dim">
				{#if checking}{m.downloads_search_browser_check({
						source: sourceTitle(checking),
						n: num(Math.floor((checks.get(checking.id)?.elapsed ?? 0) / 1000))
					})}{/if}
			</span>
		</div>
		{#if !ar.matches.length}
			{#each [62, 48] as w (w)}
				<div class="hit ghost" aria-hidden="true">
					<span class="cov-ghost"></span>
					<span class="text"><i style:width="{w}%"></i><i style:width="34%"></i></span>
				</div>
			{/each}
		{/if}
	{/if}
	{#if ar.nothing.length}
		<details class="fold nothing" bind:open={fold.nothing}>
			<summary
				><span
					>{m.downloads_search_found_nothing({
						count: ar.nothing.length,
						n: num(ar.nothing.length)
					})}</span
				><span class="ink">↓</span></summary
			>
			{#each ar.nothing as s (s.id)}
				<div class="g-head quiet"><span>{sourceTitle(s)}</span><span class="dim">0</span></div>
			{/each}
		</details>
	{/if}
	{#if ar.failed.length}
		<details class="fold unanswered" bind:open={fold.failed}>
			<summary
				><span
					>{m.downloads_search_did_not_answer({
						count: ar.failed.length,
						n: num(ar.failed.length)
					})}</span
				><span class="ink">↓</span></summary
			>
			<div class="failed all">
				<span>{m.downloads_search_nothing_from()}</span>
				<!-- The href is the way without script. With it, a hover must not
				     preload it: that load asks every source again. -->
				<a
					href={href()}
					data-sveltekit-preload-data="off"
					onclick={again(ar.failed.map((f) => f.source.id))}>{m.downloads_search_try_all()}</a
				>
			</div>
			{#each ar.failed as f (f.source.id)}
				<div class="failed">
					<span>{m.downloads_search_no_answer_in({ source: sourceTitle(f.source) })}</span>
					<a
						href={href(f.source.id)}
						data-sveltekit-preload-data="off"
						onclick={again([f.source.id])}>{m.update_try_again()}</a
					>
				</div>
			{/each}
		</details>
	{/if}
{/snippet}

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<BackToTop />

<style>
	.search {
		display: contents;
	}
	.cell {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		color: var(--text-1);
		font: 500 16px var(--font-mono);
		text-decoration: none;
	}
	.clear {
		color: var(--text-2);
		font: 500 14px var(--font-mono);
	}
	.tabs {
		display: flex;
		border-bottom: var(--hairline);
		overflow-x: auto;
		scrollbar-width: none;
	}
	.tab {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 14px 16px;
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 14px/1.2 var(--font-mono);
		white-space: nowrap;
		text-decoration: none;
	}
	.tab .n {
		opacity: 0.6;
	}
	.tab.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.label {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 18px var(--pad) 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	/* A source waiting for the engine (handoff web-edition-states, EngineSearch):
	   its name, and one row of the grid in outline. */
	.held span {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.held span:last-child {
		flex-shrink: 0;
	}
	.one-row {
		display: grid;
		grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr));
		/* Twelve are drawn, for the widest grid; what wraps has no height. */
		grid-template-rows: auto;
		grid-auto-rows: 0;
		column-gap: 1px;
		background: var(--line-1);
		border-top: var(--hairline);
		border-bottom: var(--hairline);
		overflow: hidden;
	}
	.tile {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 10px 36px;
		background: var(--surface-page);
	}
	.tile .cv {
		aspect-ratio: 2 / 2.9;
		background: var(--surface-panel);
	}
	.tile .tt {
		width: 70%;
		height: 10px;
		background: var(--line-1);
	}
	.g-head {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 14px var(--pad) 10px;
		border-top: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.dim {
		color: var(--text-2);
	}
	.hit {
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 10px var(--pad);
		border-top: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.t {
		font: 500 16px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	mark {
		background: var(--accent-highlight);
		color: inherit;
	}
	.m {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.lead {
		color: var(--text-1);
	}
	.open {
		flex-shrink: 0;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	/* Asking: Index's "not here yet", dashed. */
	.cov-ghost {
		flex-shrink: 0;
		width: 44px;
		height: 62px;
		box-sizing: border-box;
		border: 1px dashed var(--line-2);
	}
	.ghost i {
		display: block;
		height: 10px;
		background: var(--line-1);
	}
	.failed {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-top: var(--hairline);
	}
	.failed span {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.failed a {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		text-decoration: none;
	}
	.more {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 0 var(--pad);
		border-top: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
		text-decoration: none;
	}
	.g-head.quiet {
		color: var(--text-2);
	}
	.asking {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		align-items: center;
		min-height: 44px;
		padding: 0 var(--pad);
		border-top: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	/* The empty and the failed sources, folded at the end: a closed one is a
	   single stop on a remote (doc/FOCUS.md). */
	.fold {
		display: block;
		border-top: var(--hairline);
	}
	.fold summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		min-height: 48px;
		padding: 0 var(--pad);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		cursor: pointer;
		list-style: none;
	}
	.fold summary::-webkit-details-marker {
		display: none;
	}
	.fold summary .ink {
		color: var(--text-1);
	}
	.fold[open] summary .ink {
		transform: rotate(180deg);
	}
	/* KIND's own label, and the ASKS pair pushed to the band's end (c1142). */
	.tab.lead-cell {
		color: var(--text-2);
	}
	.kinds {
		display: flex;
	}
	.asks {
		display: flex;
		margin-left: auto;
		border-left: var(--hairline);
	}
	.asks .tab:last-child {
		border-right: 0;
	}
	.tab.quiet {
		color: var(--text-2);
	}
	/* Why the search asked what it did, and one press to pin. */
	.band {
		display: flex;
		align-items: stretch;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.band-text {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px var(--pad);
		font: 500 13px/1.4 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.band-pin {
		display: flex;
	}
	.band-pin button {
		padding: 0 var(--pad);
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	.band-pin button.accent {
		border-left: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
	.rest-label {
		border-top: 1px solid var(--line-2);
	}
	/* ASK THEM: one ruled row under 01, as the design draws it. */
	.ask-rest {
		display: flex;
		align-items: stretch;
		border-top: 1px solid var(--text-1);
		border-bottom: var(--hairline);
	}
	.ask-text {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px var(--pad);
		font: 500 13px/1.3 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.ask-rest a {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	@media (max-width: 599px) {
		/* The phone gives ASKS its own row, and the band its button below. */
		.kinds-row {
			flex-wrap: wrap;
		}
		.asks {
			width: 100%;
			margin-left: 0;
			border-left: 0;
			border-top: var(--hairline);
		}
		.asks .tab {
			flex: 1;
		}
		.band {
			flex-direction: column;
		}
		.band-pin button {
			width: 100%;
			min-height: 52px;
			border-left: 0;
			border-top: var(--hairline);
		}
	}
	.note {
		padding: 24px var(--pad);
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
</style>
