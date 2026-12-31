<script module lang="ts">
	import { engineDownLine } from '$lib/waiting';
	/**
	 * Whether this document has navigated since it loaded. SvelteKit restores a
	 * history entry's snapshot on a popstate **and** while a fresh document boots
	 * (a reload: the entry's snapshot is in sessionStorage, client.js's
	 * `restore_snapshot`). A reload keeps today's behaviour — the URL's pages, and
	 * the browser's own scroll — so the boot's restore is refused.
	 */
	let navigated = false;
</script>

<script lang="ts">
	import { backLink } from '$lib/back';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { resolve } from '$app/paths';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import { enhance } from '$app/forms';
	import { onMount, tick, untrack } from 'svelte';
	import type { Snapshot } from './$types';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import EngineStarting from '$lib/components/web/EngineStarting.svelte';
	import { SourceWait } from '$lib/web/engine-state.svelte';
	import OwnNetwork from '$lib/components/web/OwnNetwork.svelte';
	import { ownNetwork } from '$lib/web/own-network.svelte';
	import GridOutline from '$lib/components/waiting/GridOutline.svelte';
	import KeptOutline from './KeptOutline.svelte';
	import { writeFilters } from '$lib/library/browse-filters';
	import { backOriginLabel, keepOrigin } from '$lib/library/tag-search';
	import { isRefusedCheck } from './refused-check';
	import { isSettled, type Settled } from '$lib/library/settled';
	import ResultTile from './ResultTile.svelte';
	import AddedBand from '../AddedBand.svelte';
	import { ADDED_KEPT_ON, ADDED_SAID_ONCE } from '../added-band';
	import { SiteCheck, checkLine } from '$lib/site-check.svelte';
	import { WebViewWatch } from '$lib/webview-watch.svelte';
	import { NEEDS, parseWebViewError } from '$lib/webview';
	import { askedLine } from '$lib/waiting';
	import FilterForm from './FilterForm.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';
	import { isSearchCommand, runSearchCommand } from '$lib/library/commands';
	import BackToTop from '$lib/components/chrome/BackToTop.svelte';
	import SelectBar from '../SelectBar.svelte';
	import PressBar from '../PressBar.svelte';
	import PressBand from '../PressBand.svelte';
	import TickSheet from '../TickSheet.svelte';
	import { browseSelection } from '$lib/library/browse-selection.svelte';
	import { oneTag, tickable, whereLabel, type Tick } from '$lib/library/browse-select';
	import type { SearchHit } from '$lib/server/download-types';

	/**
	 * A source's page in BROWSE: a shelf that scrolls on, with the URL keeping
	 * the place. POPULAR and LATEST are tabs, FILTERED joins them once
	 * filters are applied, and FILTER sits at their right end. The grid is the
	 * library's. The next page is asked for as the end comes near and added;
	 * MORE ↓ is the same as a link (?pages=N), which is the no-script way on and
	 * what back returns to.
	 */
	let { data, form } = $props();

	/**
	 * The bar's leading `/` runs a command, as the library's does; the
	 * source's own search keeps everything else. A refusal is said above the
	 * grid and the list stays as it was.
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

	type Answer = Extract<Awaited<typeof data.answer>, { ok: true }>['value'];
	type Shown = { key: string; ok: true; value: Answer } | { key: string; ok: false; error: string };

	/**
	 * The preview's ← is a step back in history now (src/lib/back.ts), so the
	 * way back from a preview is a popstate: the root layout puts the tile's
	 * focus back (`restoreFocus`) and the entry's snapshot, below, its place. A
	 * forward visit starts at the top with no tile held, and so does a reload.
	 */
	afterNavigate((n) => {
		if (n.type !== 'enter') navigated = true;
	});

	const base = $derived(resolve('/browse/[source]', { source: data.source.id }));
	/**
	 * The ADDED band's parameters kept as the list pages on (`nextPage`), from
	 * the band's own list (`ADDED_KEPT_ON`, `added-band.ts`): never part of which
	 * list this is. Not `catalog`, which rides every link, nor `refused`.
	 */
	const ADDED_BAND = ADDED_KEPT_ON;
	/**
	 * The band's own parameters, ADDED's and the two it opens: + NEW SHELF's
	 * sheet (`new=shelf`) and a refusal (`ADDED_SAID_ONCE`, `added-band.ts`).
	 * None is part of which list this is, and none is carried onto another
	 * list: a tab or MORE ↓ built while NEW SHELF was open took `new=shelf` with
	 * it. The next page is the same list, so ADDED's ride along to it; `new` and
	 * `refused` never do. `catalog` is not among them: it rides every link.
	 */
	const SAID_ONCE = ADDED_SAID_ONCE;
	/** The current URL with some parameters changed; null removes one. `keep` names band parameters that stay. */
	function link(over: Record<string, string | null>, keep: readonly string[] = []): string {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams(page.url.searchParams);
		// The ADDED band is said once, not carried onto the next list.
		for (const k of SAID_ONCE) if (!keep.includes(k)) p.delete(k);
		for (const [k, v] of Object.entries(over)) {
			if (v === null) p.delete(k);
			else p.set(k, v);
		}
		const s = p.toString();
		return s ? `${base}?${s}` : base;
	}
	/**
	 * The next page of this list, for MORE ↓ and the page-on as the end nears
	 * alike: one builder, so the way on without script lands where the scroll
	 * does. The band said over this list stays with it, with what ADD AND
	 * DOWNLOAD queued and the claim UNDO posts; NEW SHELF's sheet and a
	 * refusal do not.
	 */
	const nextPage = () => link({ pages: String(data.pages + 1) }, ADDED_BAND);
	/**
	 * Every way to another list of this source keeps `from`, the preview or
	 * series a tag opened it from, so ← still returns there. The
	 * value kept is the one `backOrigin` accepted, never the raw parameter.
	 */
	const fromPair = $derived<[string, string][]>(data.back ? [['from', data.back]] : []);
	const withFrom = (href: string) => keepOrigin(href, data.back);
	/**
	 * Which list this is, whatever page it's on: what decides appending vs
	 * starting over, and what a kept place is kept for. Reveal and incognito are
	 * part of it: a revealed list may not be drawn to a non-revealed
	 * visit, and an incognito one leaves nothing (doc/PRIVACY.md).
	 */
	const listKey = (u: URL) => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams(u.searchParams);
		for (const k of ['pages', 'panel', 'find', ...SAID_ONCE]) p.delete(k);
		return `${u.pathname}?${p}|${data.reveal ? 'reveal' : ''}|${data.incognito ? 'incognito' : ''}`;
	};

	// The answer on screen. Kept while the next page is asked for, so the grid
	// grows rather than flashing back to its outline; a different list (another
	// tab, other filters) starts from the outline.
	// svelte-ignore state_referenced_locally
	let shown = $state<Shown | null>(
		isSettled(data.answer) ? { key: listKey(page.url), ...data.answer } : null
	);
	/**
	 * The kept list's height and its MORE row, drawn as an outline until this
	 * visit's answer is here (see "the place, kept" below). Null when
	 * nothing is kept or the answer has arrived.
	 */
	let held = $state<{ count: number; more: boolean } | null>(null);
	let asking = $state(false);
	/**
	 * A re-read of the list on screen that failed: a band's ✕, MORE ↓ or a
	 * reload asking the source again. The grid it already drew stays, under a
	 * band that says so; only a list not yet drawn falls to the failure.
	 */
	let failedAgain = $state<string | null>(null);
	const land = (key: string, s: Settled<Answer>) => {
		const kept = untrack(() => shown);
		if (!s.ok && kept?.ok && kept.key === key) failedAgain = s.error;
		else {
			shown = { key, ...s };
			failedAgain = null;
		}
		asking = false;
		held = null;
		// Drawn, the end may still be in reach: ask on without waiting for a scroll.
		void tick().then(keepOn);
	};
	$effect(() => {
		const a = data.answer;
		const key = listKey(page.url);
		// Read without depending on it: this effect is what writes it.
		if (untrack(() => shown && shown.key !== key)) {
			shown = null;
			failedAgain = null;
		}
		if (isSettled(a)) return land(key, a);
		let current = true;
		asking = true;
		void a.then((s) => {
			if (current) land(key, s);
		});
		return () => (current = false);
	});

	// ---- the place, kept ----------------------------------------------------------
	/*
	 * Back to the catalog comes back to the pages loaded and the place in them
	 * (doc/BROWSE.md, doc/NAVIGATION.md). Every way back is a popstate (the
	 * browser's back, Android's edge swipe, a TV's BACK, the preview's ←, which
	 * steps back in history), and restores the history entry's own snapshot,
	 * kept by SvelteKit for this route's instance: `{ key, count, more, y }`,
	 * below. The preview's ← once was a plain link and had a record of its own
	 * in sessionStorage (`tsundoku.browse-left`); nothing writes it now.
	 *
	 * What is kept is a list's own key (reveal and incognito in it), how many
	 * tiles it had drawn and the scroll — never the answer itself. The answer
	 * drawn at the time is the list as it was then, and a result of it may have
	 * become a hidden library series since (ADD with ADDED HIDDEN, HIDE, another
	 * screen): drawing it again, title and cover, until this visit's answer
	 * arrives would break "hidden means hidden" (doc/BROWSE.md, "A source's
	 * page"). So a restore draws an outline of the kept list's size — no title
	 * and no cover — holds the place on it, and this visit's own answer, which
	 * the server cleared for it, draws in its place. The covers come from the
	 * browser's cache either way, so redrawing them asks the source for nothing
	 * (measured: 0 requests, doc/BROWSE.md). A list drawn under reveal or
	 * incognito is kept by no snapshot.
	 */
	type Kept = { key: string; count: number; more: boolean; y: number };
	/** Where the grid was when a navigation began: SvelteKit's capture may run after an outline moved it. */
	let leftAt: number | null = null;

	/** What a way back's outline is sized to: the tiles and the MORE row it had. */
	const keptOf = (s: Shown) =>
		s.ok
			? { count: s.value.results.hits.length, more: s.value.results.more }
			: { count: 0, more: false };

	beforeNavigate((n) => {
		// SELECT lasts through the browse world, and ends anywhere else.
		sel.follow(n.to?.route.id);
		leftAt = scrollY;
	});

	/**
	 * Scroll to `y` once the grid is drawn: the page can be shorter than the
	 * place for a moment while the answer streams, and a scroll then lands short.
	 * Tried each frame for two seconds, and given up the moment the reader
	 * touches or scrolls themselves.
	 */
	function settleScroll(y: number, drawn: () => boolean = () => true) {
		const until = performance.now() + 2000;
		let stop = false;
		const halt = () => (stop = true);
		const opts = { once: true, passive: true } as const;
		addEventListener('pointerdown', halt, opts);
		addEventListener('wheel', halt, opts);
		addEventListener('keydown', halt, opts);
		const place = () => {
			if (stop) return;
			scrollTo({ top: y, behavior: 'instant' });
			if (Math.abs(scrollY - y) <= 2 && drawn()) return;
			if (performance.now() < until) requestAnimationFrame(place);
		};
		place();
	}

	/**
	 * Hold a kept place, without drawing what is in it: an outline of its own
	 * size, the scroll set on that. This visit's answer draws in its place when
	 * it lands, and the scroll is set again as it does so. A load that has
	 * already answered for this list wins — a fast server on a popstate — and
	 * then only the place comes back.
	 *
	 * "For this list" is the key, not whether anything is drawn: a back inside
	 * one instance (the catalog → a tag or search list of the same source →
	 * back) comes here with the other list still in `shown`, or with it already
	 * cleared by the load's effect, in whichever order SvelteKit and Svelte run
	 * them. Either way the list on screen is not this one, so the outline holds
	 * the place; and the scroll is settled only once this list is drawn.
	 */
	async function keepPlace(v: Kept) {
		if (!shown || shown.key !== v.key) held = { count: v.count, more: v.more };
		await tick();
		settleScroll(v.y, () => shown?.key === v.key);
	}

	/**
	 * A snapshot belongs to a history entry: a popstate restores it. A reload does
	 * not (its `restore` runs while the document boots, with `navigated` false),
	 * and a forward visit has no entry of its own.
	 */
	export const snapshot: Snapshot<Kept | undefined> = {
		capture: () => {
			// Nothing of a revealed list outlives reveal's end, and incognito leaves
			// nothing behind (doc/PRIVACY.md): neither keeps a place at all.
			if (data.reveal || data.incognito || !shown) return undefined;
			return { key: shown.key, ...keptOf(shown), y: leftAt ?? scrollY };
		},
		restore: async (v) => {
			if (!navigated || !v || data.reveal || data.incognito) return;
			if (v.key !== listKey(page.url)) return;
			await keepPlace(v);
		}
	};

	// Waiting for the first answer: is the engine passing the site's browser check?
	const check = new SiteCheck();
	$effect(() => {
		if (shown) return;
		check.start(data.source.id);
		return () => check.stop();
	});

	/**
	 * The web edition's engine starting, while this page waits on it
	 * (doc/BROWSE.md, "While the engine starts"). At its last step a site's
	 * check is what the source is at, so the check is named instead.
	 */
	const engineWait = new SourceWait();
	$effect(() => {
		if (shown || novel) return;
		engineWait.start();
		return () => engineWait.stop();
	});
	const starting = $derived(
		!shown && !(engineWait.on?.step === 3 && check.since !== null) ? engineWait.on : null
	);
	/**
	 * What this list began with on an earlier visit, drawn only while the
	 * engine starts. Never `shown`, which is this visit's own answer and what
	 * MORE, SELECT and the kept place go by; and a way back's outline (`held`)
	 * wins over it, since it holds the place.
	 */
	const keptHits = $derived(starting && !held && !browseSelection.selecting ? data.keptHits : null);

	// A WebView source (doc/BROWSE.md, "Extensions that need a WebView"): while
	// it waits, or after a call failed for want of the browser, the engine's
	// first download of it is watched, so the page says how far it is, and
	// offers TRY AGAIN only once it's ready.
	const webviewFailed = $derived(shown && !shown.ok ? parseWebViewError(shown.error) : null);
	const webview = new WebViewWatch();
	$effect(() => {
		if (data.webviewMark !== NEEDS) return;
		if (shown && !(webviewFailed && webviewFailed.state !== 'off')) return;
		webview.start();
		return () => webview.stop();
	});
	/** The browser as the watch last saw it: starting, ready, failed; null before it answers. */
	const browserState = $derived(webview.view?.status?.state ?? null);

	const value = $derived(shown?.ok ? shown.value : null);
	const results = $derived(value?.results ?? null);
	const name = $derived(data.source.name);
	// An LNReader plugin (doc/NOVELS.md): its search takes no filters, and its
	// settings page has only tsundoku's own switches. The family is asked, not the kind.
	const novel = $derived(data.source.family === 'lnreader');
	const tabTitle = $derived(
		data.q
			? `“${data.q.toUpperCase()}”`
			: data.mode === 'filtered'
				? m.browse_filtered()
				: data.mode === 'latest'
					? m.browse_latest()
					: m.browse_popular()
	);

	// ---- it scrolls on ------------------------------------------------------------
	// Without script there's no scrolling on, only MORE ↓: the label says so only with it.
	let js = $state(false);
	let moreEl = $state<HTMLElement | null>(null);
	let io = $state<IntersectionObserver | null>(null);
	/** The server's cap on `?pages=` (`MAX_PAGES`, src/lib/server/engine/browse.ts). */
	const PAGES_CAP = 20;
	/** A `?pages=N+1` asked and not yet answered by the router: one at a time. */
	let going = false;
	/**
	 * A navigation is on its way: a push shows in `navigating`, and a popstate
	 * moves the address before any handler runs (src/lib/refresh.ts). The next
	 * page is built from `page.url`, which is then the list being left, and its
	 * `replaceState` would land on the entry the reader went to: measured, a
	 * back press from one search to another came to rest on the second search's
	 * next page, in the first one's history entry.
	 */
	const leaving = () => !!navigating.to || location.href !== page.url.href;
	/**
	 * Whether the next page may be asked for now. Not while one is on its way,
	 * not past the source's end or the cap, not while a way back's outline
	 * holds the place (an outline is not an end), not after a page failed
	 * (asking again would loop on the same failure: MORE ↓ and its band say it),
	 * and not while the page is being left.
	 */
	const mayAskOn = () =>
		js &&
		!going &&
		!asking &&
		!!results?.more &&
		data.pages < PAGES_CAP &&
		!held &&
		!failedAgain &&
		!leaving();
	/** "As the end comes near": the MORE row's top within a screen below the viewport. */
	const endInReach = (el: HTMLElement) => el.getBoundingClientRect().top < innerHeight * 2;
	function askNext() {
		if (!mayAskOn()) return;
		going = true;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- link() builds on base, from resolve()
		void goto(nextPage(), {
			// The same entry, not one per page, so back does not walk through them.
			noScroll: true,
			keepFocus: true,
			replaceState: true
		}).then(
			// Landed: the page drawn may leave the end still in reach.
			() => {
				going = false;
				void tick().then(keepOn);
			},
			// Overtaken by another navigation: that one's answer measures when it lands.
			() => (going = false)
		);
	}
	/**
	 * The observer only speaks on a change, and the MORE row is often already in
	 * view when the next page lands (a short page, a tall screen), so it would
	 * say nothing and the list would stop. So, as the library does (c858,
	 * src/routes/+page.svelte, `keepGoing`), the end is measured whenever the
	 * list settles (a page drawn, the router done) and on scroll, once a frame.
	 */
	function keepOn() {
		if (moreEl && mayAskOn() && endInReach(moreEl)) askNext();
	}
	onMount(() => {
		js = true;
		io = new IntersectionObserver(
			(seen) => {
				if (seen.some((e) => e.isIntersecting)) askNext();
			},
			// "As the end comes near": a screen ahead of it.
			{ rootMargin: '0px 0px 100% 0px' }
		);
		let frame = 0;
		const onScroll = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				keepOn();
			});
		};
		addEventListener('scroll', onScroll, { passive: true });
		return () => {
			io?.disconnect();
			removeEventListener('scroll', onScroll);
			if (frame) cancelAnimationFrame(frame);
		};
	});
	$effect(() => {
		const el = moreEl;
		const watcher = io;
		if (!el || !watcher) return;
		watcher.observe(el);
		return () => watcher.unobserve(el);
	});

	/** Where this page is, so the preview and the series it opens can come back to it. */
	const here = $derived(encodeURIComponent(page.url.pathname + page.url.search));
	const tileHref = (h: { mangaId: string; match: { kind: string; seriesId?: number } }) =>
		h.match.kind === 'in-library' && h.match.seriesId
			? `${resolve('/series/[id]', { id: String(h.match.seriesId) })}?from=${here}`
			: `${resolve('/downloads/source/[id]', { id: h.mangaId })}?from=${here}`;
	const hue = (id: string) => [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 0);

	// ---- SELECT (doc/BROWSE.md, "SELECT in a catalog") ---------------
	/*
	 * Held in this tab's memory (`browseSelection`), never the URL: it outlives
	 * POPULAR, LATEST, FILTER, a search, a tag's arrival, MORE, other sources and
	 * BROWSE, and a reload ends it. A tap on a tile ticks it, a long press opens
	 * its preview (and ← comes back still selecting). SETTINGS goes while
	 * selecting, since its switches change what a press would do.
	 */
	const sel = browseSelection;
	const selecting = $derived(sel.selecting);
	let showing = $state(false);
	// A selection never outlives the reveal it was made in.
	$effect(() => sel.checkReveal(data.reveal));
	/** Where a tick is made, in SHOW's words: the tab, a search, or a tag's arrival. */
	const where = $derived(
		whereLabel(
			data.mode,
			data.q,
			data.mode === 'filtered' && !data.q && value ? oneTag(value.schema, value.applied) : null
		)
	);
	/** The list on screen, as a tick notes it: SHOW and the bulk bar count what it does not draw. */
	const onList = $derived(shown?.key ?? listKey(page.url));
	const addingHere = $derived(sel.addingIds());
	const tickOf = (h: SearchHit): Tick => ({
		id: h.mangaId,
		title: h.title,
		cover: h.cover,
		hue: hue(h.mangaId),
		meta: h.meta,
		source: {
			id: data.source.id,
			name,
			family: data.source.family,
			addsHidden: data.addsHidden,
			hidden: data.source.mostlyHidden
		},
		twin: h.match.kind === 'same-title',
		where,
		list: onList
	});
	/** ✕ is the bar's; Escape ends SELECT too, once no sheet and no FILTER panel is open to close first. */
	function onKey(e: KeyboardEvent) {
		if (!sel.selecting || e.key !== 'Escape' || data.panel || showing) return;
		if (document.querySelector('[role="dialog"]')) return;
		sel.end();
	}

	/** RESET is the source's own choices, on the filtered tab, with the panel open. */
	const resetHref = $derived(
		value
			? `${base}?${new URLSearchParams([['tab', 'filtered'], ['panel', '1'], ...(data.q ? [['q', data.q]] : []), ...writeFilters(value.schema), ...fromPair] as [string, string][])}`
			: withFrom(base)
	);
	/** The search keeps the filters it was asked with. */
	const keptFilters = $derived(
		data.mode === 'filtered' && value ? writeFilters(value.applied) : []
	);
</script>

{#snippet pinCell(cls: string)}
	<form
		method="POST"
		action="{page.url.search ? `${page.url.search}&` : '?'}/pin"
		use:enhance={() =>
			({ update }) =>
				update({ reset: false })}
		class="pin-form {cls}"
		class:pinned={data.pin.on}
	>
		<input type="hidden" name="to" value={data.pin.on ? '0' : '1'} />
		<button
			aria-pressed={data.pin.on}
			aria-label={data.pin.on ? m.browse_pinned_colon_aria({ name }) : m.browse_pin_aria({ name })}
			><span class="sq" aria-hidden="true"></span>{data.pin.on
				? m.browse_pinned()
				: m.browse_pin()}</button
		>
	</form>
{/snippet}

<svelte:head><title>{m.browse_source_doc_title({ name: name.toLowerCase() })}</title></svelte:head>
<svelte:window onkeydown={onKey} />

<!-- eslint-disable svelte/no-navigation-without-resolve -- every href below is built from resolve(), by base, link() or tileHref() -->

<div class="screen" class:selecting>
	{#if !selecting || data.find || data.q}
		<TopBar sticky={!selecting} label={m.browse_source_bar({ name })}>
			<!-- Every cell in the middle, each with its own left rule, as the design builds the bar. -->
			{#snippet middle()}
				{#if data.back}
					<!-- From a tag on a preview or a series: a step back, or that screen when nothing is behind. -->
					<a
						class="cell back"
						href={data.back}
						aria-label={backOriginLabel(data.back)}
						use:backLink={{ label: backOriginLabel(data.back) }}>←</a
					>
				{:else}
					<a
						class="cell back"
						href={resolve('/browse')}
						aria-label={m.browse_back_browse()}
						use:backLink={{ label: m.browse_back_browse() }}>←</a
					>
				{/if}
				<div class="title" class:searching={data.find || !!data.q}>
					<span class="name">{name.toUpperCase()}</span>
					<span class="sub">{kindName(data.source.kind)} · {data.source.lang.toUpperCase()}</span>
				</div>
				<form
					method="GET"
					action={base}
					class="find"
					class:open={data.find || !!data.q}
					onsubmit={onSearch}
				>
					{#each keptFilters as [k, v] (k)}<input type="hidden" name={k} value={v} />{/each}
					{#if keptFilters.length}<input type="hidden" name="tab" value="filtered" />{/if}
					{#each fromPair as [k, v] (k)}<input type="hidden" name={k} value={v} />{/each}
					<input
						type="search"
						name="q"
						value={data.q}
						placeholder={novel
							? m.browse_source_search({ name })
							: m.browse_source_search_filters({ name })}
						aria-label={m.browse_source_search_aria({ name })}
						autocomplete="off"
					/>
				</form>
				<a
					class="cell slash"
					href={link({ find: '1' })}
					aria-label={m.browse_source_search_aria({ name })}>/</a
				>
				{#if !selecting}
					<!-- SELECT: before SETTINGS, after / on a phone. It needs script,
				     so it is drawn once the page runs; a TV has no SELECT. -->
					{#if js}
						<button type="button" class="cell select" onclick={() => sel.start(data.reveal)}
							>{m.search_select()}</button
						>
					{/if}
					<!-- PIN (c1142): before SETTINGS; a phone has it in the lists row. -->
					{@render pinCell('cell pin-bar')}
					<!-- Every family's, since tsundoku's own switches are every source's. -->
					<a
						class="cell settings"
						href={withFrom(`${base}/settings`)}
						aria-label={m.opds_settings()}
						><span class="long">{m.opds_settings()}</span><span class="short"
							>{m.opds_settings_short()}</span
						></a
					>
				{/if}
			{/snippet}
		</TopBar>
	{/if}
	{#if selecting}
		<SelectBar
			find={data.find || data.q ? null : link({ find: '1' })}
			findLabel={name}
			onshow={() => (showing = true)}
		/>
	{/if}
	<!-- The way back to GET STARTED, while FIRST READ's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />
	<!-- A press's band: while it runs and its one result, on every browse screen. -->
	<PressBand reveal={data.reveal} />
	{#if data.pin.on && !selecting}
		<!-- What a pin means, where it was set (c1142). Not on a phone: its PIN says it. -->
		<div class="pin-band" role="status">
			<span>{m.browse_pin_band()}</span>
			<span class="dim"
				>{m.browse_pin_total({ count: data.pin.total, n: num(data.pin.total) })}{data.pin.kind
					? ` · ${m.browse_pin_of_kind({ n: num(data.pin.ofKind), kind: kindName(data.pin.kind) })}`
					: ''}</span
			>
		</div>
	{/if}
	{#if commandNote}<Band title={commandNote} ondismiss={() => (commandNote = '')} />{/if}
	{#if data.addedHidden}
		<!-- What the series page's band would have said: what ADD AND
		     DOWNLOAD queued, and UNDO while nothing of it is downloaded or read.
		     Inside reveal there is nothing to point at, so the tail goes. -->
		<AddedBand
			band={data.addedHidden}
			{name}
			reveal={data.reveal}
			undo="?/undoAdd"
			refusal={form?.message ?? null}
			from={data.back}
			shelves={data.addedShelfList}
			onShelves={data.addedShelves}
			shelve="?/shelve"
			shelfRefusal={form && 'shelf' in form ? (form.shelf ?? null) : null}
		/>
	{/if}

	{#if starting}<EngineStarting wait={starting} />{/if}

	<nav class="tabs" aria-label={m.browse_lists()}>
		<div class="tab-list">
			{#if selecting}
				<!-- The source's name moves here while the bar holds the selection. -->
				<span class="tab where"
					>{m.browse_in_source({ name: name.toUpperCase() })}<span class="long"
						>{` · ${kindName(data.source.kind)} · ${data.source.lang.toUpperCase()}`}</span
					></span
				>
			{/if}
			<!-- Ids, so a back to this list puts the pad on the tab or FILTER it left
			     from (doc/FOCUS.md, "Going back"). -->
			<a
				class="tab"
				class:on={data.mode === 'popular'}
				href={withFrom(base)}
				data-focus-id="catalog-popular">{m.browse_popular()}</a
			>
			{#if value?.latest}
				<a
					class="tab"
					class:on={data.mode === 'latest'}
					href={withFrom(`${base}?tab=latest`)}
					data-focus-id="catalog-latest">{m.browse_latest()}</a
				>
			{/if}
			{#if data.mode === 'filtered'}
				<span class="tab on">{data.q ? m.opds_search_word() : m.browse_filtered()}</span>
			{/if}
		</div>
		{#if !selecting}{@render pinCell('pin-lists')}{/if}
		{#if value && value.schema.length > 0}
			<a
				class="filter"
				class:open={data.panel}
				href={link({ panel: data.panel ? null : '1' })}
				aria-expanded={data.panel}
				data-focus-id="catalog-filter"
			>
				<span>{m.browse_filter()}</span>
				{#if data.mode === 'filtered' && value.changed > 0}<span class="badge">{value.changed}</span
					>{/if}
				<span aria-hidden="true">{data.panel ? '▴' : '▾'}</span>
			</a>
		{/if}
	</nav>

	{#if data.panel && value}
		<FilterForm
			action={base}
			title="{name} · {data.source.lang}"
			schema={value.schema}
			applied={value.applied}
			q={data.q}
			keep={fromPair}
			{resetHref}
			cancelHref={link({ panel: null })}
		/>
	{/if}

	{#if failedAgain}
		<!-- Asked again and refused: what it sent before stays drawn below. -->
		<Band
			title={m.browse_did_not_answer({ name: name.toUpperCase() })}
			detail={m.browse_sent_before({ why: failedAgain.toUpperCase().slice(0, 100) })}
			ondismiss={() => (failedAgain = null)}
		/>
	{/if}
	{#if shown && !shown.ok}
		{#if webviewFailed}
			{@render webviewBand(webviewFailed)}
		{:else if shown.error === 'down'}
			<Band title={engineDownLine(__WEB_EDITION__)} detail={m.browse_down_detail()} />
		{:else if shown.error === 'rate-limited'}
			<!-- No TRY AGAIN to hammer it with: asking again is what the source objects to. -->
			<Band
				title={m.browse_slow_down({ name: name.toUpperCase() })}
				detail={m.browse_slow_down_detail()}
			/>
		{:else if data.source.failed}
			<Band
				title={m.browse_failed_to_load({ why: data.source.failed.toUpperCase() })}
				detail={m.browse_try_in_extensions()}
			/>
		{:else if __WEB_EDITION__ && ownNetwork.in(shown.error)}
			<!-- The fetcher refused the reader's own network (c1156). A real load
			     after ALLOW, as TRY AGAIN's: SvelteKit would not ask this URL again. -->
			<OwnNetwork
				refused={ownNetwork.in(shown.error)!}
				proxy={ownNetwork.proxy}
				{name}
				onallowed={() => location.reload()}
			/>
		{:else}
			<!-- A check the site refused is remembered for ten minutes (doc/NOVELS.md),
			     so TRY AGAIN forgets it first (`again`) and says it will. -->
			{@const refusedCheck = isRefusedCheck(shown.error)}
			<Band
				title={m.browse_did_not_answer({ name: name.toUpperCase() })}
				detail={shown.error.toUpperCase().slice(0, 140) +
					(refusedCheck ? ` · ${m.browse_check_again()}` : '')}
			>
				<!-- A real load, not the client's: a plain TRY AGAIN is this page's own URL, which
				     SvelteKit would not ask for again, and a hovering pointer must not forget a
				     refused check's memos by preloading `again=1`. -->
				{#snippet action()}<a
						class="again"
						data-sveltekit-reload
						href={link(refusedCheck ? { again: '1' } : {})}>{m.opds_try_again()}</a
					>{/snippet}
			</Band>
		{/if}
	{:else}
		{#if !results && webview.view?.firstUse}
			<!-- Non-blocking: the source answers once its browser is there. -->
			{#if browserState === 'failed'}
				<Band title={m.browse_browser_failed()} detail={webview.view.firstUse} />
			{:else}
				<Band title={webview.view.firstUse} detail={m.browse_once_then()} />
			{/if}
		{:else if !results && check.since !== null}
			<Band
				title={m.browse_passing_check({ name: name.toUpperCase() })}
				detail={checkLine(check.elapsed)}
			/>
		{:else if !results && !starting && check.elapsed >= 10_000}
			<Band
				title={m.browse_still_asking({ name: name.toUpperCase() })}
				detail={askedLine(check.elapsed)}
			/>
		{/if}
		<div class="label">
			<div>01 — {tabTitle}</div>
			<div class="r">
				{#if starting}{#if keptHits?.length}<span class="long"
							>{m.browse_waiting_engine()} ·&nbsp;</span
						><span>{m.browse_last_visit()}</span
						>{:else}{m.browse_waiting_engine()}{/if}{:else if !results && check.since !== null}{m.browse_waiting_site()}{:else if !results}{m.browse_asking(
						{ name: name.toUpperCase() }
					)}{:else if results.more}<span>{m.opds_so_far({ n: num(results.hits.length) })}</span
					>{#if js}<span class="long">&nbsp;· {m.browse_more_scroll()}</span
						>{/if}{:else}{m.browse_in_all({ n: num(results.hits.length) })}{/if}
			</div>
		</div>

		{#if !results}
			{#if held}
				<!-- The kept list's size, no title and no cover: the place a
				     way back holds while this visit's answer is on its way. -->
				<KeptOutline count={held.count} more={held.more} />
			{:else if keptHits?.length}
				<div class="grid" data-kept-list>
					{#each keptHits as h (h.mangaId)}
						<ResultTile hit={h} href={tileHref(h)} hue={hue(h.mangaId)} />
					{/each}
				</div>
			{:else}
				<GridOutline />
			{/if}
		{:else if results.hits.length === 0}
			<div class="none">
				{m.browse_nothing_here()}{data.mode === 'filtered' ? ` · ${m.browse_fewer_filters()}` : ''}
			</div>
		{:else}
			<div class="grid" class:dim={data.panel}>
				{#each results.hits as h (h.mangaId)}
					<ResultTile
						hit={h}
						href={tileHref(h)}
						hue={hue(h.mangaId)}
						{selecting}
						ticked={sel.has(h.mangaId)}
						tickable={tickable(h, addingHere.has(h.mangaId))}
						adding={!!h.adding || addingHere.has(h.mangaId)}
						ontick={() => sel.toggle(tickOf(h))}
						onlong={() => void goto(tileHref(h))}
					/>
				{/each}
			</div>
			{#if results.more}
				<div class="more" bind:this={moreEl}>
					<span class="pg"
						>{asking
							? m.browse_asking_page({ n: num(data.pages + 1) })
							: m.browse_page_n({ n: num(data.pages + 1) })}</span
					>
					<!-- One page at a time: a click while one is asked for would only queue
					     more calls at the source. -->
					<a
						class="go"
						href={nextPage()}
						data-sveltekit-noscroll
						data-sveltekit-preload-data="tap"
						aria-disabled={asking}
						onclick={(e) => asking && e.preventDefault()}>{m.opds_more()}</a
					>
				</div>
			{/if}
		{/if}
	{/if}
</div>

<!-- The bulk bar has that corner while selecting, and FILTER's panel its own buttons. -->
{#if !selecting && !data.panel}<BackToTop />{/if}

{#if selecting}
	<PressBar here={onList} />
	<TickSheet open={showing} here={onList} onclose={() => (showing = false)} />
{/if}

{#snippet webviewBand(f: { state: 'starting' | 'failed' | 'off'; line: string })}
	{#if f.state === 'off'}
		<!-- Said in words, not as an error: this install has it off. -->
		<Band
			title={f.line}
			detail="{m.name_settings()} › {m.name_browse()} › {m.settings_webview()}"
		/>
	{:else if f.state === 'starting' && browserState !== 'ready' && browserState !== 'failed'}
		<!-- No TRY AGAIN while the browser comes: asking now would only wait again. -->
		<Band title={webview.view?.firstUse ?? f.line} detail={m.browse_once_try()} />
	{:else}
		{@const failed =
			browserState === 'failed' || (f.state === 'failed' && browserState !== 'ready')}
		<Band
			title={failed ? m.browse_browser_failed() : m.browse_browser_ready()}
			detail={failed
				? (webview.view?.firstUse ?? f.line)
				: m.browse_ask_again({ name: name.toUpperCase() })}
		>
			{#snippet action()}<a class="again" data-sveltekit-reload href={link({})}
					>{m.opds_try_again()}</a
				>{/snippet}
		</Band>
	{/if}
{/snippet}

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<style>
	/* Transcribed from the design: its literals; colours are tokens. */
	.screen {
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
	}
	/* The mock's cells: a column, centred, 4px between a cell's lines. */
	.cell {
		display: flex;
		flex-direction: column;
		justify-content: center;
		/* TopBar centres what it holds; the design's cells stretch, their text at the left. */
		align-items: stretch;
		gap: 4px;
		height: 100%;
		padding: 0 var(--pad);
		font: 500 14px/1.2 var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
		white-space: nowrap;
	}
	.cell + .cell,
	.cell + .title,
	.title + .find,
	.find + .cell {
		border-left: var(--hairline);
	}
	.back {
		font: 500 16px/1 var(--font-mono);
	}
	.title {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		flex-shrink: 0;
		min-width: 0;
		padding: 0 var(--pad);
	}
	.name {
		font: 500 16px/1.2 var(--font-mono);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sub {
		font: 400 12px/1 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
		white-space: nowrap;
	}
	.find {
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: stretch;
		gap: 4px;
		flex: 1 1 auto;
		min-width: 0;
		padding: 0 18px;
	}
	.find input {
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 16px/1.2 var(--font-mono);
		outline: none;
	}
	.find input::placeholder {
		color: var(--text-2);
	}
	.slash {
		display: none;
		font: 500 16px/1 var(--font-mono);
	}
	/* PIN (c1142): a filled accent square and PINNED in ink, or an outlined
	   square and PIN. In the bar before SETTINGS; a phone has it in the lists row. */
	.pin-form {
		display: flex;
	}
	.pin-form button {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 var(--pad);
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-2);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	.pin-form.pinned button {
		color: var(--text-1);
	}
	.sq {
		width: 9px;
		height: 9px;
		box-sizing: border-box;
		border: 1px solid currentColor;
	}
	.pinned .sq {
		border-color: var(--accent);
		background: var(--accent);
	}
	/* In the bar the form is the cell, with one hairline whether SELECT is
	   drawn before it or not; its button draws none of its own. */
	.pin-form.pin-bar {
		padding: 0;
		border-left: var(--hairline);
	}
	.pin-form.pin-bar button {
		border-left: 0;
	}
	.pin-form.pin-lists {
		display: none;
	}
	.pin-band {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: 500 13px/1.3 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.pin-band .dim {
		color: var(--text-2);
	}
	@media (max-width: 599px) {
		.pin-form.pin-bar,
		.pin-band {
			display: none;
		}
		.pin-form.pin-lists {
			display: flex;
		}
	}
	/* SELECT: a cell like SETTINGS, a button. */
	button.cell {
		border: 0;
		border-radius: 0;
		background: transparent;
		cursor: pointer;
	}
	button.cell + .cell {
		border-left: var(--hairline);
	}
	.settings .short {
		display: none;
	}
	/* Selecting: the bulk bar is pinned under the grid, on a failed save's stack
	   while one is up (doc/WAITING.md), so the grid ends above both. */
	.screen.selecting {
		padding-bottom: calc(120px + var(--save-band-h, 0px));
	}
	/* The source's name at the head of the tabs while selecting: drawn as the
	   design draws a tab, its own weight and ink. */
	.tab.where {
		display: flex;
		align-items: center;
		gap: 8px;
		font: 400 14px/1.2 var(--font-mono);
		color: var(--text-2);
	}
	.tabs {
		flex-shrink: 0;
		display: flex;
		border-top: var(--hairline);
		border-bottom: var(--hairline);
	}
	.tab-list {
		flex: 1;
		min-width: 0;
		display: flex;
		overflow: hidden;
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
	.filter {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
		padding: 0 16px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
	}
	.filter.open {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.badge {
		padding: 1px 6px;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 12px var(--font-mono);
	}
	.label {
		flex-shrink: 0;
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 22px var(--pad) 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.label .r {
		white-space: nowrap;
	}
	.grid {
		position: relative;
		flex-shrink: 0;
		display: grid;
		grid-template-columns: repeat(var(--grid-cols), minmax(0, 1fr));
		gap: 1px;
		/* Each tile draws its rules into the gap (ResultTile), not the grid's
		   background, so a short last row ends in page, not a grey block: the
		   library counts filler cells in script, and this page draws without it.
		   The last row's own rule lands on the border, so it reads as one. */
		background: var(--surface-page);
		border-bottom: var(--hairline);
	}
	.grid.dim::after {
		content: '';
		position: absolute;
		inset: 0;
		background: var(--scrim);
	}
	.more {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
	}
	.pg {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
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
	.go[aria-disabled='true'] {
		color: var(--text-2);
		cursor: default;
	}
	.none {
		padding: 24px var(--pad);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.again {
		color: inherit;
		font: 500 14px var(--font-mono);
	}

	/* The TV has no SELECT: every tap there is a remote's OK. */
	@media (pointer: none) and (min-width: 900px) {
		.select {
			display: none;
		}
	}

	/* The phone: no room for the field, so / opens it in the title's place. */
	@media (max-width: 599px) {
		/* SETTINGS says SET. beside SELECT on a phone's bar. */
		.settings .long,
		.where .long {
			display: none;
		}
		.settings .short {
			display: inline;
		}
		.title {
			flex: 1 1 auto;
		}
		.sub,
		.long {
			display: none;
		}
		.find {
			display: none;
		}
		.find.open {
			display: flex;
		}
		.title.searching {
			display: none;
		}
		.slash {
			display: flex;
		}
		.find.open ~ .slash {
			display: none;
		}
		.label {
			padding-top: 18px;
		}
	}
</style>
