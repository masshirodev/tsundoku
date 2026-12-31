<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { answered, asSentence, checking, unanswered } from '$lib/web/words';
	import { moveLine } from '$lib/library/highlights';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { backLink } from '$lib/back';
	import { SvelteMap } from 'svelte/reactivity';
	import { untrack } from 'svelte';
	import { isSettled, type Settled } from '$lib/library/settled';
	import { SiteCheck } from '$lib/site-check.svelte';
	import { formatNumber } from '$lib/library/series';
	import { answerCounts, arrangeAnswers, sourceTitle } from '$lib/library/source-answers';
	import type { SearchHit } from '$lib/server/download-types';
	import type { MoveComparison } from '$lib/server/move';
	import { comparedKind, searchedSources } from '../move-words';
	import { m } from '$lib/paraglide/messages';
	import { num, upper } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';

	/**
	 * MOVE TO ANOTHER SOURCE (doc/MOVE.md; Migrate Calls Q1–Q4, boards 2–4).
	 * Candidates on the left as each source answers, the comparison beside
	 * them; one pane on a phone or a portrait tablet, where picking a
	 * candidate swaps the candidates for the comparison (CSS decides, not
	 * script). Nothing changes until MOVE, and MOVE downloads nothing.
	 *
	 * The list and the comparison are apart: the sources
	 * answer into the list (matches first, the empty and the failed folded at
	 * the end), and picking a candidate asks `./compare` for that one alone,
	 * since the load reads `to` untracked and never runs again for a pick.
	 */
	let { data, form } = $props();

	const base = $derived(resolve('/series/[id]/move', { id: String(data.series.id) }));
	// svelte-ignore state_referenced_locally
	let q = $state(data.q);
	const failure = $derived(
		form && 'message' in form && typeof form.message === 'string' ? form.message.toUpperCase() : ''
	);

	/**
	 * This page's address with `to` (and `offset`) changed and every other
	 * parameter as it is, so a pick changes nothing the load tracks: a URL
	 * that had no `q` keeps having none.
	 */
	function hrefWith(to: string | null, offset: number | null = null, drop: string[] = []) {
		const u = new URL(page.url);
		for (const k of ['to', 'offset', ...drop]) u.searchParams.delete(k);
		if (to) u.searchParams.set('to', to);
		if (to && offset !== null) u.searchParams.set('offset', String(offset));
		return `${u.pathname}${u.search}`;
	}
	// CANCEL also drops a pasted link, which would otherwise name the candidate again.
	const clearTo = () => hrefWith(null, null, ['paste']);
	const offsetOf = (raw: string | null) => (raw && /^\d+$/.test(raw) ? Number(raw) : null);

	// ---- candidates as each source answers -----------------------------------------
	/**
	 * Each source's answer, keyed by source, in the order the answers arrived:
	 * the order the matches are drawn in, so a late answer joins below.
	 */
	const answers = new SvelteMap<string, Settled<SearchHit[]>>();
	// Without script the answers arrive as values: set at once, on the server too.
	for (const g of untrack(() => data.groups)) if (isSettled(g.hits)) answers.set(g.id, g.hits);
	/** Bumped by every fresh load, so an answer for an earlier search is dropped. */
	let generation = 0;
	$effect(() => {
		const gen = ++generation;
		answers.clear();
		for (const g of data.groups) {
			const h = g.hits;
			if (isSettled(h)) answers.set(g.id, h);
			else void h.then((s) => gen === generation && answers.set(g.id, s));
		}
	});
	/**
	 * TRY AGAIN and TRY ALL AGAIN: only the named sources are asked again, by
	 * `./ask`, and each answers into the list as it would have.
	 */
	function askAgain(ids: string[]) {
		const gen = generation;
		for (const id of ids) {
			answers.delete(id);
			const u = new URLSearchParams({ q: data.q, source: id });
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

	const checks = new SvelteMap<string, SiteCheck>();
	$effect(() => {
		if (!data.engine) return;
		for (const g of data.groups) {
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
	const counts = $derived(answerCounts(answers));
	/**
	 * Whether each fold is open, kept here: a fold whose sources are all being
	 * asked again leaves the list, and comes back as the user left it.
	 */
	const foldOpen = $state({ nothing: false, failed: false });
	/** The sources this search asked, as the list names them. */
	const asked = $derived(data.groups.map((g) => ({ id: g.id, name: g.name, lang: g.lang })));

	// ---- the pick ---------------------------------------------------------------------
	/**
	 * The candidate on screen is the URL's `to`; a pasted link names one the
	 * load found. A tap marks its row at once, before the navigation lands.
	 */
	const urlTo = $derived(
		page.url.searchParams.get('to') ?? (page.url.searchParams.has('paste') ? data.to : null)
	);
	// The tap is kept with the offset it will land with: a candidate's
	// href carries none, so a tap made while the URL had one asked twice, with
	// the old offset and then with none once the navigation landed.
	let tapped = $state<{ to: string; offset: number | null } | null>(null);
	const urlOffset = $derived(offsetOf(page.url.searchParams.get('offset')));
	// Cleared when either half of the URL's pick moves: a tap
	// on the candidate already picked lands on the same `to`, so a tap cleared
	// on `to` alone stayed, and pinned the offset SET then changed in the URL.
	$effect(() => {
		void urlTo;
		void urlOffset;
		tapped = null;
	});
	const selected = $derived(tapped?.to ?? urlTo);
	/** The offset the pick's comparison is for: the tap's own, then the URL's. */
	const pickOffset = $derived(tapped ? tapped.offset : urlOffset);
	const sourceOf = (mangaId: string) => mangaId.split('~')[0] ?? '';
	const arranged = $derived(arrangeAnswers(asked, answers, selected ? sourceOf(selected) : null));

	// ---- the comparison, for the pick alone -------------------------------------------
	type View =
		| { to: string; offset: number | null; state: 'pending' }
		| { to: string; offset: number | null; state: 'ok'; value: MoveComparison }
		| { to: string; offset: number | null; state: 'failed'; error: string };
	const settledView = (to: string, offset: number | null, s: Settled<MoveComparison>): View =>
		s.ok
			? { to, offset, state: 'ok', value: s.value }
			: { to, offset, state: 'failed', error: s.error };
	let answer = $state<View | null>(
		untrack(() =>
			data.to && data.comparison && isSettled(data.comparison)
				? settledView(data.to, data.offset, data.comparison)
				: null
		)
	);
	/** The key TRY AGAIN was pressed for: asked afresh, never the load's answer again. */
	let retried = $state<string | null>(null);
	let tries = $state(0);
	/** Each ask's number: an answer to an earlier pick that arrives late is dropped. */
	let compareSeq = 0;
	/** What a streamed comparison that threw, or a fetch that failed, becomes: TRY AGAIN. */
	const noComparison = (): Settled<MoveComparison> => ({
		ok: false,
		error: asSentence(unanswered(editionHere()))
	});
	async function fetchCompare(
		to: string,
		offset: number | null,
		signal: AbortSignal
	): Promise<Settled<MoveComparison>> {
		const u = new URLSearchParams({
			to,
			...(offset === null ? {} : { offset: String(offset) }),
			// One season's MOVE compares that season alone.
			...(data.season ? { season: String(data.season.number) } : {})
		});
		try {
			const r = await fetch(`${base}/compare?${u}`, { cache: 'no-store', signal });
			if (!r.ok) return { ok: false, error: asSentence(answered(editionHere(), r.status)) };
			return (await r.json()) as Settled<MoveComparison>;
		} catch {
			return noComparison();
		}
	}
	$effect(() => {
		const to = selected;
		const offset = pickOffset;
		void tries;
		if (!to) return;
		const key = `${to}|${offset ?? ''}`;
		const fromLoad =
			to === data.to && offset === data.offset && data.comparison && retried !== key
				? data.comparison
				: null;
		if (fromLoad && isSettled(fromLoad)) {
			answer = settledView(to, offset, fromLoad);
			return;
		}
		const mine = ++compareSeq;
		// A later pick aborts this ask: the page stops waiting on it, and
		// the endpoint never asks the engine for it if it was still waiting.
		const asking = new AbortController();
		// The load's streamed comparison can reject (an unexpected throw in
		// `moveComparison`); unhandled, ASKING THE SOURCE stayed for good.
		void (fromLoad ? fromLoad.catch(noComparison) : fetchCompare(to, offset, asking.signal)).then(
			(s) => {
				if (mine === compareSeq) answer = settledView(to, offset, s);
			}
		);
		return () => asking.abort();
	});
	/**
	 * What the right side draws: the answer only when it is the pick's own,
	 * and the wait otherwise, so an earlier comparison is never beside a new
	 * selection, not even for the frame before an effect runs.
	 */
	const view = $derived<View | null>(
		!selected
			? null
			: answer && answer.to === selected && answer.offset === pickOffset
				? answer
				: { to: selected, offset: pickOffset, state: 'pending' }
	);
	function compareAgain(e: MouseEvent) {
		e.preventDefault();
		if (!view) return;
		retried = `${view.to}|${view.offset ?? ''}`;
		answer = null;
		tries++;
	}
	/** The picked candidate as the list showed it, for the wait's words. */
	const pickedHit = $derived.by(() => {
		if (!selected) return null;
		for (const a of answers.values())
			if (a.ok) for (const h of a.value) if (h.mangaId === selected) return h;
		return null;
	});
	const pickedSource = $derived(
		selected ? (data.all.find((s) => s.id === sourceOf(selected)) ?? null) : null
	);
	// The wait, in the player's words: asking, or the site's check.
	const wait = new SiteCheck();
	$effect(() => {
		const pending = view?.state === 'pending' ? view.to : null;
		if (!pending || !data.engine) return;
		wait.start(sourceOf(pending));
		return () => wait.stop();
	});
	const waitLine = $derived(
		wait.since !== null
			? m.series_move_wait_check({ check: checking(editionHere()) })
			: m.series_move_wait_seconds({ n: num(Math.floor(wait.elapsed / 1000)) })
	);
	const comparison = $derived(view?.state === 'ok' ? view.value : null);

	// ---- PLAYS: one episode, once a candidate is picked (Anime Calls Q2) ------------
	type Plays = { plays: boolean; quality: string | null };
	let plays = $state<Plays | 'checking' | 'failed' | null>(null);
	$effect(() => {
		// The comparison on screen, never the load's: PLAYS follows the pick.
		const check = comparison?.playCheck;
		plays = null;
		if (!check) return;
		plays = 'checking';
		let live = true;
		const u = new URL(
			resolve('/api/anime/candidate/playable'),
			typeof location === 'undefined' ? 'http://x' : location.origin
		);
		u.searchParams.set('source', check.sourceId);
		u.searchParams.set('url', check.url);
		u.searchParams.set('name', check.name);
		void fetch(`${u.pathname}${u.search}`)
			.then(async (r) => {
				if (!live) return;
				if (!r.ok) {
					plays = 'failed';
					return;
				}
				plays = (await r.json()) as Plays;
			})
			.catch(() => {
				if (live) plays = 'failed';
			});
		return () => {
			live = false;
		};
	});
	const playsLine = $derived.by(() => {
		const check = comparison?.playCheck;
		if (!check) return null;
		const ep = formatNumber(check.number);
		if (plays === 'checking') return m.series_move_plays_checking({ ep });
		if (plays === null || plays === 'failed') return null;
		return plays.plays
			? `${m.series_move_plays_yes({ ep, theirs: formatNumber(check.theirNumber) })}${plays.quality ? ` · ${plays.quality}` : ''}`
			: m.series_move_plays_no({ ep });
	});
</script>

<svelte:head><title>{m.series_move_doc_title({ title: data.series.title })}</title></svelte:head>

<!-- eslint-disable svelte/no-navigation-without-resolve -- every href is built from resolve() or base -->

<TopBar strong label={m.series_move_label()}>
	{#snippet left()}
		<a
			class="cell back"
			href={resolve('/series/[id]', { id: String(data.series.id) })}
			use:backLink={{ back: m.name_back() }}
			data-focus-mark="in"
		>
			← <span class="long" data-back-word>{m.links_back_series()}</span>
		</a>
	{/snippet}
	{#snippet middle()}
		<div class="bar-title">
			<div class="t">{m.series_move_title()}</div>
			<div class="s">
				{#if data.season}
					{m.series_move_sub_season({
						title: upper(data.series.title),
						n: num(data.season.number),
						source: data.season.source.toUpperCase()
					})}
				{:else}
					{m.series_move_sub({
						title: upper(data.series.title),
						source: data.state.source.toUpperCase()
					})}
				{/if}
			</div>
		</div>
	{/snippet}
</TopBar>

<div class="frame">
	{#if failure}<div class="failure" role="status">
			{m.series_move_failure({ why: failure })}
		</div>{/if}
	<div class="mv" class:comparing={!!selected}>
		<section class="cands" aria-label={m.series_move_candidates()}>
			<form class="qform" method="GET" action={base} aria-label={m.series_move_search_form()}>
				{#if data.season}<input type="hidden" name="season" value={data.season.number} />{/if}
				<label class="box">
					<span class="p">/</span>
					<input
						name="q"
						bind:value={q}
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						aria-label={m.series_move_search_field()}
					/>
					<button class="b" type="submit">{m.links_search()}</button>
				</label>
				{#if data.names.length}
					<div class="names">
						<span class="k">{m.edit_fact_names()}</span>
						{#each data.names as name (name)}
							<a
								class="chip sm"
								href="{base}?q={encodeURIComponent(name)}{data.season
									? `&season=${data.season.number}`
									: ''}">{name}</a
							>
						{/each}
					</div>
				{/if}
			</form>

			{#if data.series.hidden && !data.groups.length}
				<div class="empty cands-empty">
					<div class="k">{m.series_move_nothing_asked()}</div>
					<div class="big">{m.series_move_hidden_big()}</div>
					<p>
						{m.series_move_hidden_body({
							kind: kindName(searchedSources(data.series.kind)).toLocaleLowerCase()
						})}
					</p>
				</div>
			{:else if data.q}
				<div class="lab">
					<span
						>{m.series_move_answered({
							count: data.groups.length,
							n: num(data.groups.length),
							answered: num(counts.answered)
						})}</span
					>
					<span>{m.series_move_found({ count: counts.found, n: num(counts.found) })}</span>
				</div>
				<!-- The order is the list's own (doc/MOVE.md, "The candidates"):
			     the sources with matches first, in the order they answered, so a late
			     one joins below and never moves the row under the pointer; then the
			     ones still asking, as one line; then, folded at the end, the ones that
			     found nothing and the ones that did not answer. -->
				<div class="scroll">
					{#snippet hitRow(h: SearchHit)}
						{#if h.match.kind === 'in-library' && h.match.seriesId === data.series.id}
							<div class="cand now" aria-disabled="true">
								<Cover src={h.cover} width={44} height={62} />
								<span class="text">
									<span class="t">{h.title}</span>
									<span class="m"
										><span class="lead">{m.series_move_this_series_now()}</span> · {h.meta ||
											m.series_move_at_this_source()}</span
									>
								</span>
							</div>
						{:else}
							<a
								class="cand"
								class:on={selected === h.mangaId}
								aria-current={selected === h.mangaId ? 'true' : undefined}
								href={hrefWith(h.mangaId)}
								onclick={() => (tapped = { to: h.mangaId, offset: null })}
								data-sveltekit-noscroll
								data-focus-mark="in"
							>
								<Cover src={h.cover} width={44} height={62} />
								<span class="text">
									<span class="t">{h.title}</span>
									<span class="m">
										{#if h.match.kind === 'in-library'}<span class="lead"
												>{m.series_move_also_in_library()}</span
											>{#if h.meta}
												· {h.meta}{/if}{:else if h.match.kind === 'same-title'}<span class="lead"
												>{m.downloads_search_same_title()}</span
											>{#if h.match.source}
												· {m.series_move_from({ source: h.match.source })}{/if}{:else}{h.meta ||
												m.series_move_at_this_source()}{/if}
									</span>
								</span>
								<span class="go">→</span>
							</a>
						{/if}
					{/snippet}
					{#each arranged.matches as found (found.source.id)}
						<div class="ghead" data-source={found.source.id}>
							<span>{sourceTitle(found.source)}</span>
							<span class="d">{found.hits.length}</span>
						</div>
						{#each found.hits as h (h.mangaId)}{@render hitRow(h)}{/each}
					{/each}
					{#each arranged.kept as k (k.source.id)}
						<div class="ghead" data-source={k.source.id}>
							<span>{sourceTitle(k.source)}</span>
							<span class="d" class:ink={!k.answer.ok}
								>{k.answer.ok ? '0' : m.browse_fail_no_answer()}</span
							>
						</div>
						{#if k.answer.ok}
							<div class="none">{m.series_move_nothing_found()}</div>
						{:else}
							<div class="failed">
								<span>{m.series_move_no_answer_20()}</span>
								<a href={page.url.pathname + page.url.search} onclick={again([k.source.id])}
									>{m.save_try_again()}</a
								>
							</div>
						{/if}
					{/each}
					{#if arranged.asking.length}
						{@const checking = arranged.asking.find((s) => checks.get(s.id)?.since != null)}
						<div class="asking" role="status">
							<span>{m.series_move_still_asking({ n: num(arranged.asking.length) })}</span>
							<span class="d">
								{#if checking}{m.downloads_search_browser_check({
										source: sourceTitle(checking),
										n: num(Math.floor((checks.get(checking.id)?.elapsed ?? 0) / 1000))
									})}{/if}
							</span>
						</div>
						{#if !arranged.matches.length}
							{#each [62, 48] as w (w)}
								<div class="cand ghost" aria-hidden="true">
									<span class="cov-ghost"></span>
									<span class="text"><i style:width="{w}%"></i><i style:width="34%"></i></span>
								</div>
							{/each}
						{/if}
					{/if}
					{#if arranged.nothing.length}
						<details class="fold nothing" bind:open={foldOpen.nothing}>
							<summary
								><span
									>{m.series_move_found_nothing({
										count: arranged.nothing.length,
										n: num(arranged.nothing.length)
									})}</span
								><span class="ink">↓</span></summary
							>
							{#each arranged.nothing as s (s.id)}
								<div class="ghead quiet" data-source={s.id}>
									<span>{sourceTitle(s)}</span><span class="d">0</span>
								</div>
							{/each}
						</details>
					{/if}
					{#if arranged.failed.length}
						<details class="fold unanswered" bind:open={foldOpen.failed}>
							<summary
								><span
									>{m.series_move_n_no_answer({
										count: arranged.failed.length,
										n: num(arranged.failed.length)
									})}</span
								><span class="ink">↓</span></summary
							>
							<div class="failed all">
								<span>{m.series_move_nothing_from_these()}</span>
								<a
									href={page.url.pathname + page.url.search}
									onclick={again(arranged.failed.map((f) => f.source.id))}
									>{m.downloads_search_try_all()}</a
								>
							</div>
							{#each arranged.failed as f (f.source.id)}
								<div class="failed" data-source={f.source.id}>
									<span>{m.series_move_source_no_answer_20({ source: sourceTitle(f.source) })}</span
									>
									<a href={page.url.pathname + page.url.search} onclick={again([f.source.id])}
										>{m.save_try_again()}</a
									>
								</div>
							{/each}
						</details>
					{/if}
				</div>
			{:else}
				<div class="empty cands-empty">
					<div class="k">{m.series_move_title_to_ask()}</div>
					<div class="big">{m.series_move_search_big()}</div>
					<p>{m.series_move_search_body()}</p>
				</div>
			{/if}

			<form class="paste" method="GET" action={base}>
				{#if data.season}<input type="hidden" name="season" value={data.season.number} />{/if}
				<input
					name="paste"
					placeholder={m.links_paste_a_link()}
					aria-label={m.series_move_paste_label()}
				/>
				<span class="d">{m.series_move_paste_hint()}</span>
				<button type="submit">{m.series_move_ask_it()}</button>
			</form>
			{#if data.pasteFailed}
				<div class="failed"><span>{m.series_move_paste_failed()}</span></div>
			{/if}
		</section>

		<section class="cmp" aria-label={m.series_move_cmp_label()}>
			{#if comparison}
				{@const c = comparison}
				{@const off =
					c.plan.kept.length + c.plan.added.length + c.plan.notTaken.length + c.plan.splits.length}
				<div class="cmp-body">
					<div class="cmp-head">
						<Cover src={c.candidate.cover} width={72} height={104} />
						<div class="nm">
							<div class="meta">
								{c.candidate.source.toUpperCase()} · {comparedKind(c.kind, data.series.kind)}{c
									.candidate.status
									? ` · ${c.candidate.status.toUpperCase()}`
									: ''}
							</div>
							<h2>{c.candidate.title}</h2>
							<div class="yours">
								{#if c.candidate.title.trim().toLowerCase() === data.series.title
										.trim()
										.toLowerCase()}
									{m.series_move_same_title()}
								{:else if c.season}
									{m.series_move_yours_season({ title: data.series.title, n: num(c.season) })}
								{:else}
									{m.series_move_yours({ title: data.series.title })}
								{/if}
							</div>
						</div>
					</div>

					{#if c.offset || c.plan.seasoned}
						<div class="sec">
							<span>{m.series_move_which_part()}</span>
							<span
								>{c.candidate.flat ? m.series_move_list_flat() : m.series_move_list_seasons()}</span
							>
						</div>
						<div class="blk">
							{#if c.offset}
								<form class="offset" method="GET" action={base} data-sveltekit-noscroll>
									<!-- Every parameter as it is, so SET changes only the offset, which
								     the load doesn't track: the comparison alone is asked again. -->
									{#each [...page.url.searchParams].filter(([k]) => k !== 'to' && k !== 'offset') as [k, v], i (i)}
										<input type="hidden" name={k} value={v} />
									{/each}
									<input type="hidden" name="to" value={view?.to ?? ''} />
									<span>{m.series_move_your_ep1()}</span>
									<input
										class="num"
										name="offset"
										value={c.offset.value}
										inputmode="numeric"
										aria-label={m.series_move_offset_label()}
									/>
									<button type="submit">{m.settings_set()}</button>
									<span class="b"
										>{c.offset.guessed ? m.series_move_guessed() : m.edit_edited()} · {m.series_move_agree(
											{
												count: c.offset.of,
												n: num(c.offset.of),
												agree: num(c.offset.agree)
											}
										)}</span
									>
								</form>
							{/if}
							{#if c.plan.seasoned}
								<div class="what">
									<div class="lb">{m.series_move_takes()}</div>
									<div class="tx">
										<div class="a">
											{m.series_move_their_season({
												season: c.season != null ? num(c.season) : '—'
											})}
										</div>
										<div class="b">
											{#each c.candidate.seasons as s (s)}
												<span class="chip sm" class:on={s === c.season}
													>{m.series_move_season_chip({ n: num(s) })}</span
												>
											{/each}
											{m.series_move_other_seasons()}
										</div>
									</div>
								</div>
							{/if}
						</div>
					{/if}

					<div class="sec">
						<span>{m.series_move_what({ nn: c.offset || c.plan.seasoned ? '03' : '02' })}</span>
						<span
							>{m.series_move_from_to({
								from: c.source.toUpperCase(),
								to: c.candidate.source.toUpperCase()
							})}</span
						>
					</div>
					<div class="blk">
						{#each c.summary as row (row.key)}
							<div class="what">
								<div class="lb">{row.label}</div>
								<div class="tx">
									<div class="a">{row.a}</div>
									<div class="b">{row.b}</div>
								</div>
								<div
									class="st"
									class:moves={row.status === 'MOVES'}
									class:kept={row.status === 'KEPT'}
									class:same={row.status === 'UNCHANGED'}
								>
									{row.status}
								</div>
							</div>
						{/each}
						{#if c.highlights && c.highlights.follow + c.highlights.lose > 0}
							<!-- HIGHLIGHTS: from the same map the move applies.
							     Those that don't simply follow are named under the line. -->
							<div class="what" data-move-highlights>
								<div class="lb">{m.name_highlights()}</div>
								<div class="tx">
									<div class="a">{moveLine(c.highlights.follow, c.highlights.lose)}</div>
									{#each c.highlights.named as h (h.id)}
										<div class="b">{h.place} · {h.why}</div>
									{/each}
								</div>
								<div class="st moves">{m.series_move_moves()}</div>
							</div>
						{/if}
						{#if playsLine}
							<div class="what play">
								<div class="lb">{m.local_reads_plays()}</div>
								<div class="tx">
									<div class="a">{playsLine}</div>
									<div class="b">{m.series_move_plays_note()}</div>
								</div>
								<div
									class="st"
									class:moves={plays !== null &&
										plays !== 'checking' &&
										plays !== 'failed' &&
										plays.plays}
								>
									{plays === 'checking'
										? m.tv_servers_checking()
										: plays && plays !== 'failed' && plays.plays
											? m.local_reads_plays()
											: '—'}
								</div>
							</div>
						{/if}
					</div>

					<div class="sec">
						<span>{m.series_move_by_number({ nn: c.offset || c.plan.seasoned ? '04' : '03' })}</span
						>
						<span
							>{m.series_move_match_line({
								count: off,
								n: num(off),
								matches: num(c.plan.matches.length)
							})}</span
						>
					</div>
					<div class="blk map">
						<div class="mh">
							<div>{m.series_move_yours_col({ source: c.source.toUpperCase() })}</div>
							<div>{m.series_move_theirs_col({ source: c.candidate.source.toUpperCase() })}</div>
							<div>{m.merge_col_what()}</div>
						</div>
						{#each c.plan.rows as row, i (i)}
							<div
								class="mr run"
								class:odd={row.variant !== 'match'}
								class:here={row.here}
								class:read={row.variant === 'match' && row.status.includes('READ')}
							>
								<div class:yours={row.yours !== '—'} class:downloaded={row.downloaded}>
									{row.yours}{#if row.downloaded}<span class="sub"
											>{m.series_move_downloaded()}</span
										>{/if}
								</div>
								<div class:theirs={row.theirs !== '—'}>{row.theirs}</div>
								<div>
									<span class="h {row.variant}">{row.status}</span>
									{#if row.detail}<span class="sub">{row.detail}</span>{/if}
								</div>
							</div>
						{/each}
						<details class="more">
							<summary
								><span>{m.series_move_runs_folded()}</span><span class="ink"
									>{m.series_move_show_all({ n: num(c.plan.allRows.length) })}</span
								></summary
							>
							{#each c.plan.allRows as row, i (i)}
								<div class="mr odd" class:here={row.here}>
									<div class:yours={row.yours !== '—'} class:downloaded={row.downloaded}>
										{row.yours}{#if row.downloaded}<span class="sub"
												>{m.series_move_downloaded()}</span
											>{/if}
									</div>
									<div class:theirs={row.theirs !== '—'}>{row.theirs}</div>
									<div>
										<span class="h {row.variant}">{row.status}</span>
										{#if row.detail}<span class="sub">{row.detail}</span>{/if}
									</div>
								</div>
							{/each}
						</details>
					</div>
				</div>

				{#if c.conflict}
					<div class="confirm blocked">
						<a class="cancel" href={clearTo()} data-sveltekit-noscroll data-focus-mark="in"
							>← {m.chrome_cancel()}</a
						>
						<div class="note">
							<span class="ink">{m.series_move_conflict({ title: upper(c.conflict.title) })}</span>
							<span>{m.offer_move_join({ offer: m.offer_might_be_one_series() })}</span>
						</div>
					</div>
				{:else}
					<form class="confirm" method="POST" action="?/move" use:enhance>
						<a class="cancel" href={clearTo()} data-sveltekit-noscroll data-focus-mark="in"
							>← {m.chrome_cancel()}</a
						>
						<div class="note">
							<span class="ink">{m.series_move_no_downloads()}</span>
							<!-- A season has no way back (doc/MOVE.md): only the series keeps one. -->
							<span
								>{data.season
									? m.series_move_season_only({ n: num(data.season.number) })
									: m.series_move_back_30()}</span
							>
						</div>
						<!-- The candidate this comparison is of, never another the URL has moved on to. -->
						<input type="hidden" name="to" value={c.candidate.mangaId} />
						<input type="hidden" name="offset" value={String(c.offset?.value ?? 1)} />
						{#if data.season}<input type="hidden" name="season" value={data.season.number} />{/if}
						<button class="go" type="submit" data-focus-mark="in"
							>{m.series_move_go({ source: c.candidate.source.toUpperCase() })}</button
						>
					</form>
				{/if}
			{:else if view}
				<!-- The pick's own wait, or its failure; MOVE is off for both. -->
				{#if view.state === 'pending'}
					<div class="empty wait" role="status" aria-busy="true">
						<div class="k">
							02 — {wait.since !== null ? checking(editionHere()) : m.series_move_asking_source()}
							· {(pickedSource?.name ?? m.series_move_the_source()).toUpperCase()}
						</div>
						<div class="big">{pickedHit?.title ?? m.series_move_the_candidate()}</div>
						<p class="tag">{waitLine}</p>
					</div>
				{:else if view.state === 'failed'}
					<div class="empty" role="status">
						<div class="k">{m.series_move_what({ nn: '02' })}</div>
						<div class="big">{m.series_move_wouldnt_say()}</div>
						<p>{m.series_move_failed_body({ error: view.error })}</p>
						<div class="acts">
							<a class="again" href={page.url.pathname + page.url.search} onclick={compareAgain}
								>{m.save_try_again()}</a
							>
						</div>
					</div>
				{/if}
				<div class="confirm off">
					<a class="cancel" href={clearTo()} data-sveltekit-noscroll data-focus-mark="in"
						>← {m.chrome_cancel()}</a
					>
					<div class="note">
						<span class="ink"
							>{view.state === 'pending'
								? m.series_move_reading_candidate()
								: m.series_move_nothing_to_compare()}</span
						>
						<span>{m.series_move_nothing_changes()}</span>
					</div>
					<button class="go" type="button" disabled>{m.series_move_move()}</button>
				</div>
			{:else}
				<div class="empty">
					<div class="k">{m.series_move_what({ nn: '02' })}</div>
					<div class="big">{m.series_move_pick_big()}</div>
					<p>{m.series_move_pick_body()}</p>
				</div>
			{/if}
		</section>
	</div>
</div>

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<style>
	/* The frame is the design's: a 440px candidates column beside the
	   comparison, and one pane below 1024px, where the comparison is its own
	   screen. Colours are tokens; the literals are the design's. */
	.bar-title {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 0 20px;
	}
	/* TopBar centres what its middle holds, which sizes each line to its
	   text: without a cap, a long title runs off both edges instead of
	   reaching its ellipsis. */
	.bar-title .t,
	.bar-title .s {
		max-width: 100%;
	}
	.bar-title .t {
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.bar-title .s {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cell.back {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	.failure {
		flex-shrink: 0;
		padding: 12px var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	/* The page under the top bar. Beside the comparison (1024px and up) it is
	   exactly the viewport's height, less a failed save's stack, so the
	   candidates' list and the comparison scroll on their own and the page
	   never does, and both end on the stack rather than under it
	   (doc/WAITING.md, "The stack covers nothing"): the app's frame is only
	   min-height 100dvh, which let .mv grow with the list and the whole page
	   scroll the comparison away. One pane keeps the page's own scroll. */
	.frame {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	@media (min-width: 1024px) {
		.frame {
			flex: none;
			height: calc(100dvh - var(--header-h) - var(--banner-h, 0px) - var(--save-band-h, 0px));
		}
	}
	.mv {
		flex: 1;
		min-height: 0;
		display: flex;
	}
	.cands {
		width: 440px;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		border-right: var(--hairline);
		overflow: hidden;
	}
	.qform {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 20px var(--pad) 18px;
		border-bottom: var(--hairline);
	}
	.box {
		display: flex;
		height: 52px;
		border: 1px solid var(--text-1);
	}
	.box .p {
		display: flex;
		align-items: center;
		padding-left: 14px;
		color: var(--text-2);
		font: 400 15px var(--font-mono);
	}
	.box input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		padding: 0 10px;
		color: var(--text-1);
		font: 400 15px var(--font-mono);
	}
	.box input:focus {
		outline: none;
	}
	.box .b {
		display: flex;
		align-items: center;
		padding: 0 16px;
		border: 0;
		border-left: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.box .b:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.names {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}
	.k {
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.names .k {
		margin-right: 4px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		height: 36px;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		white-space: nowrap;
		text-decoration: none;
	}
	.chip.on {
		background: var(--surface-inverse);
		border-color: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.chip.sm {
		height: 32px;
		font-size: 12px;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.lab {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 18px var(--pad) 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		border-top: var(--hairline);
	}
	.ghead {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 14px var(--pad);
		border-bottom: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.ghead .d {
		color: var(--text-2);
		text-align: right;
	}
	.ghead .d.ink {
		color: var(--text-1);
	}
	.cand {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 10px var(--pad);
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.cand .text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.cand .t {
		font: 500 15px/1.3 var(--font-sans);
		display: -webkit-box;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.cand .m {
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.cand .m .lead {
		color: var(--text-1);
	}
	.cand .go {
		font: 500 15px var(--font-mono);
		color: var(--text-2);
	}
	.cand.on {
		background: var(--accent-select);
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.cand.on .go {
		color: var(--accent);
	}
	.cand.now {
		opacity: 0.4;
	}
	.cand.ghost .cov-ghost {
		width: 44px;
		height: 62px;
		flex-shrink: 0;
		border: 1px dashed var(--line-2);
	}
	.cand.ghost i {
		display: block;
		height: 10px;
		background: var(--line-1);
	}
	.failed {
		display: flex;
		justify-content: space-between;
		align-items: center;
		min-height: 52px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.failed a {
		color: var(--text-1);
		font-weight: 500;
		text-decoration: none;
	}
	.ghead.quiet {
		color: var(--text-2);
	}
	.asking {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		min-height: 44px;
		align-items: center;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.asking .d {
		text-align: right;
	}
	/* The empty and the failed sources, folded at the end: the number map's
	   own fold (.more), so a closed one is a single stop on a remote. */
	.fold {
		display: block;
		border-bottom: var(--hairline);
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
	.fold > :not(summary) {
		border-top: var(--hairline);
	}
	.fold > .ghead,
	.fold > .failed {
		border-bottom: 0;
	}
	.none {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 500 12px var(--font-mono);
		color: var(--text-2);
	}
	.paste {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 60px;
		padding: 0 var(--pad);
		border-top: var(--hairline);
		border-bottom: var(--hairline);
	}
	.paste input {
		width: 130px;
		min-width: 0;
		height: 36px;
		border: 1px solid var(--line-2);
		background: transparent;
		color: var(--text-1);
		padding: 0 10px;
		font: 500 12px var(--font-mono);
	}
	.paste .d {
		flex: 1;
		min-width: 0;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
	}
	.paste button {
		border: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		cursor: pointer;
	}
	.cmp {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}
	.cmp-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 0 32px 32px;
		display: flex;
		flex-direction: column;
	}
	.empty {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 14px;
		padding: 0 64px;
	}
	.cands-empty {
		padding: 0 var(--pad);
		justify-content: flex-start;
		padding-top: 40px;
	}
	.empty .big {
		font: 500 28px/1.25 var(--font-sans);
		max-width: 560px;
	}
	.empty p {
		margin: 0;
		font: 400 17px/1.55 var(--font-sans);
		color: var(--text-2);
		max-width: 560px;
		text-wrap: pretty;
	}
	.empty.wait .k {
		color: var(--text-1);
	}
	.empty .tag {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.empty .acts a {
		display: inline-flex;
		align-items: center;
		height: 44px;
		padding: 0 18px;
		border: 1px solid var(--text-1);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
	}
	.confirm .go:disabled {
		background: transparent;
		border-left: var(--hairline);
		color: var(--text-2);
		cursor: default;
	}
	.cmp-head {
		display: flex;
		gap: 20px;
		padding: 24px 0 20px;
	}
	.cmp-head .nm {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.cmp-head .meta {
		font: 500 13px/1.4 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.cmp-head h2 {
		margin: 0;
		font: 500 24px/1.25 var(--font-sans);
	}
	.cmp-head .yours {
		font: 400 14px var(--font-sans);
		color: var(--text-2);
	}
	.sec {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 20px 0 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.blk {
		border: var(--hairline);
	}
	.blk > * + * {
		border-top: var(--hairline);
	}
	.what {
		display: flex;
		align-items: stretch;
		min-height: 52px;
	}
	.what .lb {
		width: 112px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 16px;
		border-right: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.what .tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 9px 16px;
	}
	.what .tx .a {
		font: 500 15px/1.35 var(--font-sans);
	}
	.what .tx .b {
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.what .st {
		display: flex;
		align-items: center;
		padding: 0 16px;
		border-left: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		white-space: nowrap;
	}
	.what .st.moves {
		color: var(--accent);
	}
	.what .st.kept {
		color: var(--text-1);
	}
	.what .st.same {
		color: var(--text-2);
	}
	.what.play .tx .a {
		color: var(--accent);
	}
	.offset {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px;
		padding: 12px 16px;
		font: 400 14px var(--font-mono);
	}
	.offset .num {
		width: 80px;
		height: 40px;
		padding: 0 12px;
		border: 1px solid var(--text-1);
		background: transparent;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
	}
	.offset button {
		height: 40px;
		padding: 0 14px;
		border: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		cursor: pointer;
	}
	.offset .b {
		font-size: 12px;
		color: var(--text-2);
	}
	.map .mh,
	.map .mr {
		display: grid;
		grid-template-columns: 1fr 1fr 1.25fr;
	}
	.map .mh > * {
		padding: 10px 16px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.map .mr > * {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		min-height: 48px;
		padding: 7px 16px;
		font: 500 14px var(--font-mono);
	}
	.map .mh > * + *,
	.map .mr > * + * {
		border-left: var(--hairline);
	}
	.map .mr .sub {
		font: 400 12px var(--font-sans);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.map .mr .h {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.map .mr .h.kept,
	.map .mr .h.adds,
	.map .mr .h.split,
	.map .mr .h.untaken {
		color: var(--text-1);
	}
	.map .mr.odd {
		background: var(--surface-panel);
	}
	.map .mr.here > :first-child,
	.map .mr.here > :nth-child(2) {
		color: var(--accent);
	}
	.map .more {
		display: block;
		border-top: var(--hairline);
	}
	.map .more summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		height: 44px;
		padding: 0 16px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
		cursor: pointer;
		list-style: none;
	}
	.map .more summary::-webkit-details-marker {
		display: none;
	}
	.map .more .ink {
		color: var(--text-1);
	}
	.confirm {
		flex-shrink: 0;
		display: flex;
		height: 72px;
		border-top: var(--rule-strong);
	}
	.confirm .cancel {
		display: flex;
		align-items: center;
		padding: 0 28px;
		border-right: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
	}
	.confirm .note {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 0 20px;
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.confirm .note .ink {
		font-weight: 500;
		color: var(--text-1);
	}
	.confirm .go {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 28px;
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	/* Portrait and the phone: one pane. Picking a candidate swaps the list for
	   the comparison; layout is the media query's, never script's. */
	@media (max-width: 1023px) {
		.mv {
			flex-direction: column;
		}
		.cands {
			width: auto;
			flex: 1;
			border-right: 0;
		}
		/* A clip that is no scroll container, so the sticky MOVE bar inside it
		   pins to the window: `hidden` made .cmp the bar's scroll container,
		   one that never scrolls, and the bar ended the page instead. */
		.cmp {
			flex: 1;
			overflow: clip;
		}
		.mv.comparing .cands {
			display: none;
		}
		.mv:not(.comparing) .cmp {
			display: none;
		}
		/* Pinned to the window's foot, on a failed save's stack when one is up
		   (doc/WAITING.md, "The stack covers nothing"), while the comparison
		   runs past the window (not on a TV, below). Its own room under it
		   keeps the stack off it at the page's end, where it would otherwise
		   cover the comparison's last stack-height. */
		.confirm {
			position: sticky;
			bottom: var(--save-band-h, 0px);
			margin-bottom: var(--save-band-h, 0px);
			background: var(--surface-page);
		}
		.cmp-body {
			padding: 0 16px 16px;
		}
		/* The phone folds harder: only the odd rows and the reading row. */
		.map .mr.run:not(.odd):not(.here) {
			display: none;
		}
		.map .more .mr.run {
			display: grid;
		}
	}
	/* A TV keeps the MOVE bar ending the page, as the one pane did before it
	   pinned: pinned over the screen's foot, the bar's CANCEL was nearer
	   below than the comparison's own stops under the fold, so ↓ went from ←
	   to the bar before them (doc/MOVE.md, "On a remote"). Clipped and never
	   scrolled, .cmp is the bar's scroll container again. */
	@media (pointer: none) {
		.cmp {
			overflow: hidden;
		}
	}
	@media (max-width: 599px) {
		.cell.back .long {
			display: none;
		}
		.cands .qform {
			padding: 14px 16px;
			gap: 10px;
		}
		.box {
			height: 48px;
		}
		.ghead {
			padding: 12px 16px;
			font-size: 12px;
		}
		.cand {
			padding: 10px 16px;
			gap: 12px;
		}
		.cmp-head {
			padding: 16px 0 12px;
			gap: 14px;
		}
		.cmp-head h2 {
			font-size: 18px;
		}
		.cmp-head .meta {
			font-size: 12px;
		}
		.sec {
			padding: 16px 0 10px;
			font-size: 12px;
		}
		.what {
			min-height: 48px;
		}
		.what .lb {
			width: 84px;
			padding-left: 12px;
			font-size: 11px;
		}
		.what .tx {
			padding: 8px 12px;
		}
		.what .tx .a {
			font-size: 14px;
		}
		.what .tx .b {
			font-size: 11px;
		}
		.what .st {
			padding: 0 10px;
			font-size: 11px;
		}
		.confirm {
			height: 64px;
		}
		.confirm .cancel {
			padding: 0 16px;
			font-size: 13px;
		}
		.confirm .go {
			flex: 1;
			justify-content: space-between;
			padding: 0 16px;
			font-size: 14px;
		}
		.empty {
			padding: 0 16px;
		}
		.empty .big {
			font-size: 22px;
		}
		.empty p {
			font-size: 15px;
		}
		.map .mh,
		.map .mr {
			grid-template-columns: 0.8fr 0.8fr 1.4fr;
		}
		.map .mh > * {
			padding: 8px 10px;
			font-size: 11px;
		}
		.map .mr > * {
			min-height: 44px;
			padding: 6px 10px;
			font-size: 13px;
		}
		.map .mr .h {
			font-size: 11px;
		}
		.map .more summary {
			padding: 0 10px;
			font-size: 11px;
		}
	}
</style>
