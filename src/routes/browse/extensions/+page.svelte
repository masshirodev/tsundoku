<script lang="ts">
	import { dateWords, num } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';
	import { backLink } from '$lib/back';
	import HelpMark from '$lib/components/help/HelpMark.svelte';
	import HelpSheet from '$lib/components/help/HelpSheet.svelte';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import BackToTop from '$lib/components/chrome/BackToTop.svelte';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import OwnNetwork from '$lib/components/web/OwnNetwork.svelte';
	import { ownNetwork } from '$lib/web/own-network.svelte';
	import { m } from '$lib/paraglide/messages';
	import ConfirmSheet from '$lib/components/chrome/ConfirmSheet.svelte';
	import { extFilterParams } from '$lib/library/ext-filters';
	import { extensionsFrom, keepOrigin } from '$lib/library/tag-search';
	import ExtFilter from './ExtFilter.svelte';
	import { ago } from '$lib/library/tracking';
	import { isSearchCommand, runSearchCommand } from '$lib/library/commands';
	import ExtRow from './ExtRow.svelte';
	import SelectBand from './SelectBand.svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { onMount, untrack } from 'svelte';
	import { registerBack } from '$lib/focus';
	import { WebViewWatch } from '$lib/webview-watch.svelte';
	import { NEEDS, markWord } from '$lib/webview';

	/**
	 * EXTENSIONS: states in words, no new colour; updates ask and can be taken
	 * back; removing says what stays; no repository ships. INSTALLED sorts what needs a hand
	 * first, then UPDATES with UPDATE ALL, then the rest; AVAILABLE is every
	 * repository's listings, in the user's languages unless ALL; REPOSITORIES
	 * adds one by its address, after saying what it holds.
	 */
	/** REPOSITORIES' "?" sheet (doc/HELP.md). */
	let helpOpen = $state(false);
	let { data, form } = $props();

	/**
	 * The bar's leading `/` runs a command, as the library's does: the
	 * list keeps filtering for anything else. A refusal is the bar's to show,
	 * and the list stays as it was.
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

	const base = resolve('/browse/extensions');
	/** A host the reader just allowed in the fetcher from this form (c1156), said once in FOUND. */
	const allowedNow = $derived(__WEB_EDITION__ ? page.url.searchParams.get('allowed') : null);
	function link(over: Record<string, string | null>): string {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams(page.url.searchParams);
		for (const [k, v] of Object.entries(over)) {
			if (v === null) p.delete(k);
			else p.set(k, v);
		}
		const s = p.toString();
		return s ? `${base}?${s}` : base;
	}
	const icon = (pkg: string) => resolve('/api/browse/icon/[pkg]', { pkg });
	const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 0);
	const sources = (n: number) => m.ext_sources({ count: n, n: num(n) });
	/**
	 * Drawn in English in every language: the found band but its trust line,
	 * the address's ✕ above it, and a repository row's count of extensions.
	 * tests/browse-extensions.e2e.ts' Portuguese describe pins them so (FOUND ·
	 * …, ADD …, 1 NOVEL PLUGIN, Clear, 2 EXTENSIONS); their Portuguese is in
	 * messages/, for the day it doesn't.
	 */
	const ENGLISH = { locale: 'en' } as const;
	const enNum = (n: number) => n.toLocaleString('en');
	const nExtensions = (n: number) => m.ext_n_extensions({ count: n, n: enNum(n) }, ENGLISH);
	const nPlugins = (n: number) => m.ext_n_plugins({ count: n, n: num(n) });
	/** CHECKED 3 H AGO, or JUST NOW under a minute. */
	const checkedLine = (at: number) => {
		const when = ago(at, data.now);
		return when ? m.ext_checked({ when }) : m.ext_checked_now();
	};
	/** FILTER's title, by AVAILABLE's tab: the family, not a kind. */
	const FILTER_TITLES = {
		mihon: m.ext_filter_manga,
		aniyomi: m.ext_filter_anime,
		lnreader: m.ext_filter_novels
	};
	const langs = (ls: string[]) => [...new Set(ls.map((l) => l.toUpperCase()))].join(', ');
	const hereLine = (series: number, hidden: number) =>
		series === 0
			? ''
			: hidden === 0
				? m.ext_here({ count: series, n: num(series) })
				: hidden === series
					? m.ext_here_all_hidden({ count: series, n: num(series) })
					: m.ext_here_some_hidden({
							series: num(series),
							hidden: m.ext_n_hidden({ count: hidden, n: num(hidden) })
						});

	/**
	 * The sources BROWSE lists of an installed extension (the user's
	 * languages, and any the library reads from): MangaDex is "2 OF 61
	 * SOURCES SHOWN", and its languages EN, JA, not sixty-one.
	 */
	const listed = (shown: { lang: string; series: number }[]) =>
		shown.filter(
			(s) =>
				data.languages.includes(s.lang.toLowerCase()) ||
				['all', 'multi'].includes(s.lang) ||
				s.series > 0
		);
	const sourcesLine = (shown: { lang: string; series: number }[], total: number) => {
		const n = listed(shown).length;
		return n < total
			? m.ext_sources_shown({ shown: num(n), sources: sources(total) })
			: sources(total);
	};

	/** The form result for this package, if the last action was about it. */
	const about = (pkg: string) => (form && 'pkg' in form && form.pkg === pkg ? form : null);
	/**
	 * The answer the band's ✕ cleared: only that answer, so the next
	 * action's new `form` draws its own band.
	 */
	let droppedAnswer = $state.raw<typeof form>(null);
	const latest = $derived(form === droppedAnswer ? null : form);
	const dropAnswer = () => (droppedAnswer = form);
	const refusal = $derived(
		latest && 'message' in latest && typeof latest.message === 'string' ? latest : null
	);
	/** An install refused for its signature: both keys, side by side. */
	const untrustedKeys = $derived(
		form && 'signers' in form && Array.isArray(form.signers)
			? {
					signers: form.signers as string[],
					expected: 'expected' in form ? String(form.expected) : ''
				}
			: null
	);

	// ---- the WebView (doc/BROWSE.md, "Extensions that need a WebView") -------------
	/** The installed extensions whose code uses a WebView, by name, for the band. */
	const webviewNames = $derived(
		data.installed
			? [...data.installed.needsHand, ...data.installed.updates, ...data.installed.current]
					.filter((r) => r.webview)
					.map((r) => r.name)
			: []
	);
	/**
	 * While one is installed and this install runs WebViews, the engine's first
	 * download of the browser is watched, so the line says how far it is where
	 * the extension was installed. Nothing is said when it's ready or idle.
	 */
	const webview = new WebViewWatch();
	$effect(() => {
		if (webviewNames.length === 0 || data.webviewMark !== NEEDS) return;
		webview.start();
		return () => webview.stop();
	});
	const webviewSay = $derived(
		webviewNames.length && data.webviewMark === NEEDS ? (webview.view?.firstUse ?? null) : null
	);

	/** Which package's button is working, for INSTALLING / UPDATING. */
	let busy = $state('');
	const working = (pkg: string) => () => {
		busy = pkg;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = '';
		};
	};
	let checking = $state(false);
	/**
	 * The bar's form out: 'update' while UPDATE n runs (it can take minutes),
	 * 'press' for a switch. Every cell is disabled until it answers, so a second
	 * press can't start a second run whose band covers only what it took.
	 */
	let bulkBusy = $state<'' | 'update' | 'press'>('');
	const bulkWorking: SubmitFunction = ({ submitter }) => {
		const action = (submitter as HTMLButtonElement | null)?.formAction;
		// The action's `/` is encoded in the address (`%2FupdateSome`): ask its parameters.
		bulkBusy =
			action && new URL(action, location.href).searchParams.has('/updateSome') ? 'update' : 'press';
		return async ({ update }) => {
			try {
				// REMOVE's question answers data, a success: a reset would put every
				// box back to how the server drew it, while the ticks stand.
				await update({ reset: false });
			} finally {
				bulkBusy = '';
			}
		};
	};

	// ---- SELECT ---------------------
	/**
	 * The four switches of a source's 01 — IN TSUNDOKU, in their order, named as
	 * that page names them. SELECT changes every source of a ticked extension,
	 * so a row here is a package and a mixed cell is counted in extensions.
	 */
	const SWITCHES = [
		{ flag: 'hidden', name: m.ext_flag_hidden },
		{ flag: 'addedHidden', name: m.ext_flag_added_hidden },
		{ flag: 'offHistory', name: m.ext_flag_off_history },
		{ flag: 'neverTracked', name: m.ext_flag_never_tracked }
	] as const;
	type SwitchKey = (typeof SWITCHES)[number]['flag'];

	/** Selecting is the URL (`?select=1`), so a reload and a no-script press keep it. */
	const selecting = $derived(data.select);
	/**
	 * What is ticked. The URL carries it when the server answered a no-script
	 * press (`?pkg=` per row); with script a tap only moves this set, so the
	 * list is not read again per tick. A package that leaves the list (HIDE
	 * outside reveal, REMOVE, gone on another device) leaves the selection. A
	 * refused no-script press answers with the ticks it read (`form.selected`),
	 * because its page is a fresh mount on an action URL that carries none.
	 */
	const startTicked = () =>
		form && 'selected' in form && Array.isArray(form.selected)
			? (form.selected as string[])
			: data.selected;
	let selected = new SvelteSet<string>(untrack(startTicked));
	/**
	 * Whether the page has hydrated. The bar's cells are disabled on an empty
	 * selection only here: the server cannot know which boxes a no-script page
	 * will tick, so it must draw them pressable, and an empty no-script press
	 * answers the refusal band instead (the actions refuse it).
	 */
	let js = $state(false);
	onMount(() => (js = true));
	$effect(() => {
		const drawn = new Set(data.drawn);
		for (const pkg of [...selected]) if (!drawn.has(pkg)) selected.delete(pkg);
	});
	/**
	 * SELECT ends on the server too: an UPDATE or REMOVE answers with a redirect
	 * that has no `select=1`, and because both forms are `use:enhance` that
	 * redirect is a client `goto` on this same component — the set would survive
	 * into the next SELECT with the last press's ticks. ✕ clears it itself; this
	 * covers every other way SELECT can end (UPDATE, REMOVE, Escape's Back, a
	 * history move to the plain list).
	 */
	$effect(() => {
		if (!data.select && selected.size > 0) selected.clear();
	});

	function toggleSelection(pkg: string) {
		if (selected.has(pkg)) selected.delete(pkg);
		else selected.add(pkg);
	}
	function selectAll() {
		// Every ticked row is drawn: INSTALLED is one page, so reveal decides what it takes.
		for (const pkg of data.drawn) selected.add(pkg);
	}
	const sectionPkgs = (s: { rows: { pkg: string }[]; plugins: { id: string }[] }) => [
		...s.rows.map((r) => r.pkg),
		...s.plugins.map((p) => `ln:${p.id}`)
	];
	/** TICK n, or UNTICK n once every row of its section is ticked. */
	function toggleSection(pkgs: string[]) {
		const all = pkgs.every((p) => selected.has(p));
		for (const pkg of pkgs) {
			if (all) selected.delete(pkg);
			else selected.add(pkg);
		}
	}
	/** A SELECT address: the state, the ticked rows, then whatever the link adds. */
	function selectHref(pkgs: readonly string[], extra: Record<string, string | null> = {}): string {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams({ select: '1' });
		for (const pkg of pkgs) p.append('pkg', pkg);
		for (const [k, v] of Object.entries(extra)) {
			if (v === null) p.delete(k);
			else p.set(k, v);
		}
		return `${base}?${p.toString()}`;
	}
	function stopSelecting() {
		selected.clear();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- link() builds it from base, the resolved path
		void goto(link({ select: null, pkg: null, removeSel: null }), {
			replaceState: true,
			noScroll: true,
			keepFocus: true
		});
	}
	// The bar's cells post the form the rows are: one press, every ticked row's
	// sources. The ticks travel in the **body**, as the rows' own checkboxes;
	// they are not repeated in the action's URL, which is why `selectHref` gets
	// an empty list here. A request head past Node's 16 KB is answered with 431
	// before any action runs, and `use:enhance` then fails in `JSON.parse` and
	// draws the error page instead of the refusal — measured: 320 real-length
	// rows put ~18 KB in the formaction. The redirect a press writes still
	// carries the selection, and is budgeted (`select.server.ts`).
	const flagHref = (flag: SwitchKey, on: boolean) =>
		selectHref([], { '/flags': '', flag, value: on ? 'true' : 'false' });
	const updateHref = () => selectHref([], { '/updateSome': '' });
	/**
	 * REMOVE's question is the same form's POST (`?/askRemove`), so its ticks
	 * are the checked boxes, in the body, at any size: the server refuses a
	 * selection too big to remove with the same band as every press, with or
	 * without script, and answers the sheet as its data.
	 */
	const askRemoveHref = () => selectHref([], { '/askRemove': '' });
	/**
	 * The sheet REMOVE's question answered: the action's data, or an address's
	 * (`?removeSel=1`, one kept from before the question was a POST). Closed,
	 * the answer is dropped as a band's is.
	 */
	const removingSome = $derived(
		data.removingSome ??
			(latest && 'removingSome' in latest && latest.removingSome ? latest.removingSome : null)
	);
	function closeRemoving() {
		if (data.removingSome)
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- link() builds it from base, the resolved path
			void goto(link({ removeSel: null }), { noScroll: true, replaceState: true });
		else dropAnswer();
	}

	/** A switch's state across the selection: on, off, or MIXED, counted in extensions. */
	function cellFor(flag: SwitchKey) {
		const total = selected.size;
		let on = 0;
		let off = 0;
		let part = 0;
		let known = 0;
		for (const pkg of selected) {
			const f = data.packageFlags[pkg];
			if (!f || f.total === 0) continue;
			known++;
			const n = f.on[flag];
			if (n >= f.total) on++;
			else if (n === 0) off++;
			else part++;
		}
		const state = known === 0 ? 'off' : on === known ? 'on' : off === known ? 'off' : 'mixed';
		return { state: state as 'on' | 'off' | 'mixed', total, on, off, part, known };
	}
	/**
	 * The cell's second line: what the next press does, always. Without script
	 * the boxes ticked by hand since the last answer are not counted (only a
	 * submit tells the server), so the line says what the press does to the
	 * ticked rows, with no count: the value it posts is the one drawn here.
	 */
	function cellNote(c: ReturnType<typeof cellFor>, flag: SwitchKey): string {
		const tap = (what: () => string) => m.ext_tap({ what: what() });
		const off = flag === 'hidden' ? m.ext_tap_show_all : m.ext_tap_all_off;
		const of = (a: number) => m.ext_of({ a: num(a), b: num(c.total) });
		if (!js) return `${m.ext_ticked_rows()} · ${tap(c.state !== 'on' ? m.ext_tap_all_on : off)}`;
		if (c.known === 0) return m.ext_sources_not_known();
		const unknown = c.total - c.known;
		const extra = unknown > 0 ? ` · ${m.ext_n_not_known({ count: unknown, n: num(unknown) })}` : '';
		if (c.state === 'on') return `${of(c.known)} · ${tap(off)}${extra}`;
		const head =
			c.state === 'mixed'
				? `${m.ext_mixed()} · ${of(c.on)}${c.part ? ` · ${m.ext_n_part({ n: num(c.part) })}` : ''}`
				: of(0);
		return `${head} · ${tap(m.ext_tap_all_on)}${extra}`;
	}
	/** A row's read-only line in SELECT: its switches, or its split ones by source. */
	function switchesOf(pkg: string): string {
		const f = data.packageFlags[pkg];
		if (!f || f.total === 0) return m.ext_its_sources_unknown();
		// Hidden is not filtered here: the server sends no hidden count outside
		// reveal (`flagsByPackage`), so there is nothing to hide.
		const parts = SWITCHES.map((s) => {
			const on = f.on[s.flag] ?? 0;
			if (on === 0) return '';
			if (on === f.total) return s.name();
			return m.ext_switch_part({ name: s.name(), on: num(on), total: num(f.total) });
		}).filter(Boolean);
		return parts.length ? parts.join(' · ') : m.ext_no_switches();
	}
	/** The drawn rows' names, for a band that names a failed update. */
	const names = $derived.by(() => {
		const out: Record<string, string> = {};
		const v = data.installed;
		const pv = data.plugins;
		if (v) for (const r of [...v.needsHand, ...v.updates, ...v.current]) out[r.pkg] = r.name;
		if (pv)
			for (const p of [...pv.needsHand, ...pv.updates, ...pv.current]) out[`ln:${p.id}`] = p.name;
		return out;
	});
	const updateCount = $derived([...selected].filter((p) => data.updates.includes(p)).length);
	const removableCount = $derived([...selected].filter((p) => !data.obsolete.includes(p)).length);

	/** Escape while a tick has the focus: an `input` keeps Escape from the layer, so the form ends SELECT itself. */
	function selectKey(e: KeyboardEvent) {
		if (!selecting || e.key !== 'Escape' || removingSome) return;
		e.preventDefault();
		stopSelecting();
	}

	// BACK takes SELECT back down before it leaves the screen; with REMOVE's
	// sheet open the sheet closes first (it is a scope, and this step declines).
	$effect(() =>
		registerBack(() => {
			if (!selecting || removingSome) return false;
			stopSelecting();
			return true;
		})
	);
</script>

<svelte:head><title>{m.ext_page_title()}</title></svelte:head>

<!-- Escape from a focused tick: an `input` keeps it from the layer (doc/FOCUS.md). -->
<svelte:window onkeydown={selectKey} />

<!-- eslint-disable svelte/no-navigation-without-resolve -- every href below is built from resolve(), by base, link() or icon() -->

<div class="screen" class:selecting>
	{#if selecting}
		<!-- SELECT's bar: ✕, the count, SELECT ALL. -->
		<TopBar inverse label={m.ext_selection_label()}>
			{#snippet left()}
				<a
					class="cell x"
					href={base}
					aria-label={m.ext_stop_selecting()}
					data-focus-mark="in"
					onclick={(e) => {
						e.preventDefault();
						stopSelecting();
					}}>✕<span class="esc">ESC</span></a
				>
			{/snippet}
			{#snippet middle()}
				<div class="cell count" aria-live="polite">
					{m.ext_selected({ count: selected.size, n: num(selected.size) })}
				</div>
			{/snippet}
			{#snippet right()}
				<button
					type="button"
					class="cell all"
					aria-label={m.ext_select_all()}
					data-focus-mark="in"
					onclick={selectAll}
					><span class="all-long">{m.ext_select_all()}</span><span class="all-short"
						>{m.library_select_all_short()}</span
					></button
				>
			{/snippet}
		</TopBar>
	{:else}
		<TopBar label={m.name_extensions()}>
			{#snippet middle()}
				<a
					class="cell back"
					href={resolve('/browse')}
					aria-label={m.ext_back_to({ place: m.name_browse() })}
					use:backLink>←</a
				>
				<span class="cell title"
					><span class="name">{m.name_extensions()}</span><span class="sub">{m.name_browse()}</span
					></span
				>
				<!-- SELECT: INSTALLED's, a cell between the title and CHECK NOW. Not on a TV. -->
				{#if data.tab === 'installed'}
					<a
						class="cell sel"
						href={link({ select: '1', pkg: null, removeSel: null })}
						data-focus-mark="in">{m.search_select()}</a
					>
				{/if}
				<form
					method="POST"
					action="{base}?/check"
					class="cell check"
					data-hover={checking || data.counts.repos === 0 ? undefined : 'group'}
					use:enhance={() => {
						checking = true;
						return async ({ update }) => {
							await update({ reset: false });
							checking = false;
						};
					}}
				>
					<span class="top"
						>{data.checkedAt ? checkedLine(data.checkedAt) : m.ext_never_checked()}</span
					>
					<button
						type="submit"
						data-press="fill"
						data-hover="off"
						disabled={checking || data.counts.repos === 0}
						>{checking ? m.ext_checking() : m.ext_check_now()}</button
					>
				</form>
			{/snippet}
		</TopBar>
	{/if}

	{#if commandNote}<Band title={commandNote} ondismiss={() => (commandNote = '')} />{/if}

	<!-- The way back to GET STARTED, while step 01's or 02's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />

	<nav class="tabs" aria-label={m.ext_tabs_label()}>
		<a class="tab" class:on={data.tab === 'installed'} href={base}
			>{m.name_installed_tab()} <span class="n">{data.counts.installed}</span></a
		>
		{#if selecting}
			<!-- Leaving the tab would drop the selection without a word: dimmed and inert. -->
			<span class="tab off" aria-disabled="true"
				>{m.name_available_tab()}
				<span class="n">{num(data.availableCounts.manga + data.availableCounts.anime)}</span></span
			>
			<span class="tab off" aria-disabled="true"
				>{m.name_repositories_tab()} <span class="n">{data.counts.repos}</span></span
			>
		{:else}
			<a class="tab" class:on={data.tab === 'available'} href="{base}?tab=available"
				>{m.name_available_tab()}
				<span class="n">{num(data.availableCounts.manga + data.availableCounts.anime)}</span></a
			>
			<a class="tab" class:on={data.tab === 'repos'} href="{base}?tab=repos"
				>{m.name_repositories_tab()} <span class="n">{data.counts.repos}</span></a
			>
		{/if}
	</nav>

	<!-- SELECT's band, under the tabs (Results); one at a time, its URL. -->
	{#if !refusal && !data.removeRefusal}
		<SelectBand
			{base}
			flags={data.band}
			update={data.updateBand}
			remove={data.removeBand}
			back={data.backBand}
			selection={[...selected]}
			{selecting}
			{names}
		/>
	{/if}

	{#if untrustedKeys}
		<!-- Never installed by a tap: the key it was signed with beside the one its repository lists. -->
		<div class="untrusted" role="alert">
			<div class="u-t">{m.ext_untrusted_title()}</div>
			<div class="u-k">
				<span>{m.ext_signed_with()}</span><code
					>{untrustedKeys.signers.length ? untrustedKeys.signers.join(', ') : m.ext_no_key()}</code
				>
			</div>
			<div class="u-k">
				<span>{m.ext_its_repo_lists()}</span><code>{untrustedKeys.expected}</code>
			</div>
		</div>
	{:else if refusal}
		<Band
			title={String(refusal.message).toUpperCase().slice(0, 160)}
			detail={m.refused_nothing()}
			ondismiss={dropAnswer}
		/>
	{:else if data.removeRefusal}
		<!-- REMOVE's question at an address carried no ticks, or none that may go: nothing changed. -->
		<Band
			title={data.removeRefusal}
			detail={m.refused_nothing()}
			ondismiss={() => goto(link({ removeSel: null }), { noScroll: true, replaceState: true })}
		/>
	{/if}

	{#if webviewSay && webview.view?.status?.state === 'failed'}
		<!-- The engine's own words: written for a person to act on (FORK.md). -->
		<Band
			title={m.ext_webview_failed({ names: webviewNames.join(', ').toUpperCase() })}
			detail={webviewSay}
		>
			{#snippet action()}<a class="again" href="{resolve('/settings')}?section=browse"
					>{m.name_settings()} →</a
				>{/snippet}
		</Band>
	{:else if webviewSay}
		<!-- Non-blocking: everything else here works while it comes. -->
		<Band
			title={webviewSay}
			detail={m.ext_webview_once({ names: webviewNames.join(', ').toUpperCase() })}
		/>
	{/if}

	{#if data.counts.repos === 0 && data.tab !== 'repos'}
		<div class="empty">
			<div class="lab">00 — {m.ext_no_repos()}</div>
			<p>{m.ext_no_repos_body({ repos: m.name_repositories_tab() })}</p>
			<a class="cta" href="{base}?tab=repos">{m.name_repositories_tab()} →</a>
		</div>
	{/if}

	{#if data.installed}
		{@const v = data.installed}
		{#snippet installedRow(
			r: (typeof v.current)[number],
			section: 'hand' | 'updates' | 'current',
			selectMode: boolean
		)}
			{@const res = about(r.pkg)}
			{@const missed = data.band
				? data.band.gone.includes(r.pkg)
					? 'gone'
					: data.band.miss.includes(r.pkg)
						? 'miss'
						: null
				: null}
			<!-- The settings' ← comes back to this list, this tab and filter. -->
			{@const settings = r.shown[0]
				? keepOrigin(
						resolve('/browse/[source]/settings', { source: r.shown[0].id }),
						extensionsFrom(page.url)
					)
				: null}
			<ExtRow
				name={r.name}
				pkg={r.pkg}
				icon={icon(r.pkg)}
				hue={hue(r.pkg)}
				adult={r.adult}
				hidden={r.mostlyHidden}
				rule={section === 'hand' || !!missed}
				selecting={selectMode}
				selected={selected.has(r.pkg)}
				switches={selectMode ? switchesOf(r.pkg) : ''}
				ontoggle={() => toggleSelection(r.pkg)}
				state={missed
					? missed === 'gone'
						? m.ext_no_longer_installed()
						: m.ext_sources_unknown_row()
					: busy === r.pkg
						? m.ext_updating()
						: r.failed
							? m.ext_failed_to_load({ why: r.failed.toUpperCase().slice(0, 40) })
							: r.obsolete
								? m.ext_obsolete()
								: ''}
				sub={r.obsolete && !r.failed
					? ` · ${m.ext_gone_from_repo()}${r.webview && data.webviewMark ? ` · ${markWord(data.webviewMark)}` : ''}`
					: [
							(r.failed || busy === r.pkg) && '',
							sourcesLine(r.shown, r.sources.length),
							(r.webview && markWord(data.webviewMark)) || '',
							hereLine(r.series, r.hidden),
							res && 'done' in res ? m.ext_done_row() : ''
						]
							.filter((x) => x !== false && x !== '')
							.join(' · ')
							.replace(/^/, r.failed || busy === r.pkg ? ' · ' : '')}
				kind="{kindName(r.kind)} · {langs(
					(listed(r.shown).length ? listed(r.shown) : r.sources).map((s) => s.lang)
				) || '—'}"
				version={r.update ? `${r.versionName} → ${r.update}` : r.versionName}
				versionInk={!!r.update}
			>
				{#snippet actions()}
					{#if r.failed}
						<form method="POST" action="{base}?/retry" use:enhance={working(r.pkg)}>
							<input type="hidden" name="pkg" value={r.pkg} />
							<button class="act" disabled={busy === r.pkg}>{m.update_try_again()}</button>
						</form>
					{:else if r.backTo}
						<form method="POST" action="{base}?/back" use:enhance={working(r.pkg)}>
							<input type="hidden" name="pkg" value={r.pkg} />
							<button class="act">{m.ext_back_to_version({ version: r.backTo })}</button>
						</form>
					{:else if settings}
						<a class="act" href={settings}>{m.name_settings()}</a>
					{:else}
						<span class="act muted"></span>
					{/if}
					{#if section === 'updates'}
						<form method="POST" action="{base}?/update" use:enhance={working(r.pkg)}>
							<input type="hidden" name="pkg" value={r.pkg} />
							<button class="act ink" disabled={!!busy}
								>{busy === r.pkg ? m.ext_updating_dots() : m.ext_update()}</button
							>
						</form>
					{:else}
						<a class="act" href={link({ remove: r.pkg })} data-sveltekit-noscroll
							>{m.ext_remove_ask()}</a
						>
					{/if}
				{/snippet}
			</ExtRow>
		{/snippet}

		{@const pv = data.plugins ?? { needsHand: [], updates: [], current: [] }}
		{#snippet pluginRow(
			p: (typeof pv.current)[number],
			section: 'hand' | 'updates' | 'current',
			selectMode: boolean
		)}
			{@const key = `ln:${p.id}`}
			{@const missed = data.band
				? data.band.gone.includes(key)
					? 'gone'
					: data.band.miss.includes(key)
						? 'miss'
						: null
				: null}
			<ExtRow
				name={p.name}
				pkg={key}
				icon={icon(key)}
				hue={hue(key)}
				rule={section === 'hand' || !!missed}
				selecting={selectMode}
				selected={selected.has(key)}
				switches={selectMode ? switchesOf(key) : ''}
				ontoggle={() => toggleSelection(key)}
				state={missed
					? missed === 'gone'
						? m.ext_no_longer_installed()
						: m.ext_sources_unknown_row()
					: busy === key
						? m.ext_updating()
						: p.failed
							? m.ext_failed_to_load({ why: p.failed.toUpperCase().slice(0, 40) })
							: p.obsolete
								? m.ext_obsolete()
								: ''}
				sub={p.obsolete && !p.failed
					? ` · ${m.ext_gone_from_repo()}`
					: `${p.failed || busy === key ? ' · ' : ''}${sources(1)}${p.series ? ` · ${hereLine(p.series, p.hidden)}` : ''}`}
				kind="{m.ext_novels()} · {p.lang.toUpperCase() || '—'}"
				version={p.update ? `${p.version} → ${p.update}` : p.version}
				versionInk={!!p.update}
			>
				{#snippet actions()}
					{#if p.failed}
						<form method="POST" action="{base}?/retry" use:enhance={working(key)}>
							<input type="hidden" name="pkg" value={key} />
							<button class="act" disabled={busy === key}>{m.update_try_again()}</button>
						</form>
					{:else if p.backTo}
						<form method="POST" action="{base}?/back" use:enhance={working(key)}>
							<input type="hidden" name="pkg" value={key} />
							<button class="act">{m.ext_back_to_version({ version: p.backTo })}</button>
						</form>
					{:else}
						<span class="act muted"></span>
					{/if}
					{#if section === 'updates'}
						<form method="POST" action="{base}?/update" use:enhance={working(key)}>
							<input type="hidden" name="pkg" value={key} />
							<button class="act ink" disabled={!!busy}
								>{busy === key ? m.ext_updating_dots() : m.ext_update()}</button
							>
						</form>
					{:else}
						<a class="act" href={link({ remove: key })} data-sveltekit-noscroll
							>{m.ext_remove_ask()}</a
						>
					{/if}
				{/snippet}
			</ExtRow>
		{/snippet}
		{@const sections = [
			{ key: 'hand' as const, title: m.ext_needs_hand(), rows: v.needsHand, plugins: pv.needsHand },
			{ key: 'updates' as const, title: m.ext_updates(), rows: v.updates, plugins: pv.updates },
			{
				key: 'current' as const,
				title: m.ext_installed_section(),
				rows: v.current,
				plugins: pv.current
			}
		]
			.map((s) => ({ ...s, n: s.rows.length + s.plugins.length }))
			.filter((s) => s.n > 0)}
		{#snippet list(selectMode: boolean)}
			{#each sections as s, i (s.key)}
				{@const pkgs = sectionPkgs(s)}
				{@const all = pkgs.length > 0 && pkgs.every((p) => selected.has(p))}
				<div class="label" class:first={i === 0}>
					<span class="l">{String(i + 1).padStart(2, '0')} — {s.title}</span>
					<span class="r">
						<span class="r-t"
							>{s.n}{s.key === 'updates'
								? ` · ${m.ext_nothing_updates_itself()}`
								: s.key === 'current'
									? ` · ${m.ext_up_to_date()}`
									: ''}</span
						>
						{#if selectMode}
							<!-- UPDATE ALL gives way to TICK n: the quick way to a section.
							     Without script it is a GET of the SELECT form, so the boxes
							     ticked by hand travel with it; the server adds or takes off
							     the section, as its label says. -->
							<button
								type="submit"
								class="btn"
								formmethod="get"
								formaction={base}
								name="tick"
								value="{s.key}:{all ? 'untick' : 'tick'}"
								onclick={(e) => {
									e.preventDefault();
									toggleSection(pkgs);
								}}>{all ? m.ext_untick({ n: num(s.n) }) : m.ext_tick({ n: num(s.n) })}</button
							>
						{:else if s.key === 'updates'}
							<form method="POST" action="{base}?/updateAll" use:enhance={working('*')}>
								<button class="all" disabled={!!busy}
									>{busy === '*'
										? m.ext_updating_dots()
										: m.ext_update_all({ n: num(s.n) })}</button
								>
							</form>
						{/if}
					</span>
				</div>
				{#if i === 0}
					<div class="cols" aria-hidden="true">
						<span class="c0">{m.ext_col_name_sources()}</span><span class="c1"
							>{m.ext_col_kind_language()}</span
						><span class="c2">{m.ext_col_version()}</span><span class="c3"
							>{selectMode ? m.ext_col_switches() : ''}</span
						>
					</div>
				{/if}
				<div class="rows" class:bt={i > 0}>
					{#each s.rows as r (r.pkg)}{@render installedRow(r, s.key, selectMode)}{/each}
					{#each s.plugins as p (p.id)}{@render pluginRow(p, s.key, selectMode)}{/each}
				</div>
			{/each}
		{/snippet}
		{#if selecting}
			<!-- One form: every ticked row's `pkg`, and each bar cell its own action. -->
			<form
				method="POST"
				action="{base}?/flags"
				class="selform"
				use:enhance={bulkWorking}
				aria-busy={bulkBusy !== ''}
			>
				{@render list(true)}
				<div class="bulk" role="toolbar" aria-label={m.ext_bulk_label()}>
					<!-- A GET of this form (TICK n without script) replaces the action's
					     query with the form's own data, so SELECT's state is carried as a
					     field. The POST actions ignore it. -->
					<input type="hidden" name="select" value="1" />
					<div class="swr">
						{#each SWITCHES as sw (sw.flag)}
							{@const c = cellFor(sw.flag)}
							{#if sw.flag === 'hidden' && !data.reveal}
								<!-- Outside reveal HIDE is an action, not a switch: a count would
								     hint that hidden sources exist, and hidden means hidden. -->
								<button
									type="submit"
									class="swc"
									formaction={flagHref('hidden', true)}
									disabled={(js && c.known === 0) || bulkBusy !== ''}
								>
									<span class="w"
										><span class="k">{m.ext_hide()}</span><span class="n">{m.ext_hide_note()}</span
										></span
									>
								</button>
							{:else}
								<button
									type="submit"
									class="swc"
									formaction={flagHref(sw.flag, c.state !== 'on')}
									role="switch"
									aria-checked={c.state === 'mixed' ? 'mixed' : c.state === 'on'}
									disabled={(js && c.known === 0) || bulkBusy !== ''}
								>
									<span class="w"
										><span class="k">{sw.name()}</span><span class="n">{cellNote(c, sw.flag)}</span
										></span
									>
									<span class="trk" class:on={c.state === 'on'} class:mix={c.state === 'mixed'}
										><i></i></span
									>
								</button>
							{/if}
						{/each}
						<button
							type="submit"
							class="swc go"
							formaction={updateHref()}
							disabled={(js && updateCount === 0) || bulkBusy !== ''}
						>
							<span class="w"
								><span class="k"
									>{bulkBusy === 'update'
										? m.ext_updating_dots()
										: js
											? m.ext_update_n({ n: num(updateCount) })
											: m.ext_update()}</span
								><span class="n"
									>{js ? m.ext_of_n({ n: num(selected.size) }) : m.ext_ticked_with_one()}</span
								></span
							>
						</button>
						{#if js && removableCount === 0}
							<span class="swc go solo dis" aria-disabled="true"
								><span class="w"
									><span class="k">{m.ext_remove()}</span><span class="n"
										>{m.ext_nothing_may_go()}</span
									></span
								></span
							>
						{:else}
							<!-- The same form's POST: its ticks are the checked boxes, in the
							     body, so REMOVE asks without script and at any size. -->
							<button
								type="submit"
								class="swc go solo"
								formaction={askRemoveHref()}
								disabled={bulkBusy !== ''}
								>{js && removableCount
									? m.ext_remove_n_ask({ n: num(removableCount) })
									: m.ext_remove_ask()}</button
							>
						{/if}
					</div>
				</div>
			</form>
		{:else}
			{@render list(false)}
		{/if}
	{/if}

	{#if data.available}
		{@const a = data.available}
		<nav class="tabs kinds" aria-label={m.ext_kinds_label()}>
			<a class="tab" class:on={a.family === 'mihon'} href={link({ kind: null, n: null })}
				>{m.kind_manga()} <span class="n">{num(a.counts.manga)}</span></a
			>
			<a class="tab" class:on={a.family === 'aniyomi'} href={link({ kind: 'anime', n: null })}
				>{m.kind_anime()} <span class="n">{num(a.counts.anime)}</span></a
			>
			<a class="tab" class:on={a.family === 'lnreader'} href={link({ kind: 'novels', n: null })}
				>{m.ext_novels()} <span class="n">{num(data.availableCounts.novels)}</span></a
			>
		</nav>
		{@const nv = data.novelsAvailable}
		<form method="GET" action={base} class="filter" onsubmit={onSearch}>
			<input type="hidden" name="tab" value="available" />
			{#if a.family !== 'mihon'}<input type="hidden" name="kind" value={a.kind} />{/if}
			<input
				class="find"
				type="search"
				name="q"
				value={page.url.searchParams.get('q') ?? ''}
				placeholder={m.ext_search_placeholder({
					n: num(
						a.family === 'lnreader'
							? data.availableCounts.novels
							: a.family === 'mihon'
								? a.counts.manga
								: a.counts.anime
					)
				})}
				aria-label={m.ext_search_label()}
				autocomplete="off"
			/>
			<ExtFilter
				filters={data.filters}
				mine={data.languages}
				languages={nv ? nv.languages : a.languages}
				repos={a.family === 'lnreader' ? data.filterRepos.novels : data.filterRepos.engine}
				novels={a.family === 'lnreader'}
				title={FILTER_TITLES[a.family]()}
				count={m.ext_found({
					count: nv ? nv.rows.length : a.rows.length,
					n: num(nv ? nv.rows.length : a.rows.length)
				})}
				href={(f) => link({ ...extFilterParams(f), all: null, n: null })}
			/>
		</form>
		{@const shown = Number(page.url.searchParams.get('n')) || 150}
		{@const found = nv ? nv.rows.length : a.rows.length}
		{@const others = nv ? nv.otherLanguages : a.otherLanguages}
		<div class="label first">
			<span class="l"
				>01 — {m.ext_found({ count: found, n: num(found) })}{(nv ? nv.asked : a.asked).length
					? ` · ${(nv ? nv.asked : a.asked).map((l) => l.toUpperCase()).join(', ')}`
					: ` · ${m.ext_every_language()}`}</span
			>
			{#if others > 0}
				<a class="r more" href={link({ lang: '', all: null, n: null })}
					>{m.ext_other_languages({ n: num(others) })}</a
				>
			{/if}
		</div>
		<div class="cols" aria-hidden="true">
			<span class="c0">{m.ext_col_name()}</span><span class="c1">{m.ext_col_kind_language()}</span
			><span class="c2">{m.ext_col_version()}</span><span class="c3"></span>
		</div>
		<div class="rows">
			{#each nv ? nv.rows.slice(0, shown) : [] as l (l.id)}
				{@const key = `ln:${l.id}`}
				<ExtRow
					name={l.name}
					icon={icon(key)}
					hue={hue(key)}
					quiet={l.installed}
					state={busy === key ? m.ext_installing() : l.installed ? m.ext_installed_state() : ''}
					sub={l.installed || busy === key ? '' : sources(1)}
					kind="{m.ext_novels()} · {l.lang.toUpperCase() || '—'}"
					version={l.version}
				>
					{#snippet actions()}
						<span class="act muted"></span>
						{#if l.installed}
							<span class="act muted">{m.ext_installed_tick()}</span>
						{:else}
							<form method="POST" action="{base}?/install" use:enhance={working(key)}>
								<input type="hidden" name="pkg" value={key} />
								<button class="act accent" disabled={!!busy}
									>{busy === key ? m.ext_installing_dots() : m.ext_install()}</button
								>
							</form>
						{/if}
					{/snippet}
				</ExtRow>
			{/each}
			{#each nv ? [] : a.rows.slice(0, shown) as r (r.pkg)}
				{@const res = about(r.pkg)}
				{@const untrusted = !!(res && 'untrusted' in res && res.untrusted)}
				<ExtRow
					name={r.name}
					icon={icon(r.pkg)}
					hue={hue(r.pkg)}
					adult={r.adult}
					hidden={r.mostlyHidden}
					rule={untrusted}
					quiet={r.installed}
					state={busy === r.pkg
						? m.ext_installing()
						: untrusted
							? m.ext_untrusted()
							: r.installed
								? m.ext_installed_state()
								: ''}
					sub={untrusted
						? ` · ${m.ext_signed_unlisted()}`
						: r.installed || busy === r.pkg
							? hereLine(r.series, r.hidden)
								? ` · ${hereLine(r.series, r.hidden)}`
								: ''
							: sources(r.sourcesShown)}
					kind="{kindName(r.kind)} · {langs(
						r.sources
							.map((s) => s.lang)
							.filter(
								(l) =>
									a.asked.length === 0 ||
									a.asked.includes(l.toLowerCase()) ||
									['all', 'multi'].includes(l)
							)
					) ||
						langs(r.sources.map((s) => s.lang)) ||
						'—'}"
					version={r.versionName}
				>
					{#snippet actions()}
						<span class="act muted"></span>
						{#if r.installed}
							<span class="act muted">{m.ext_installed_tick()}</span>
						{:else if untrusted}
							<span class="act muted">{m.ext_not_installed()}</span>
						{:else}
							<form method="POST" action="{base}?/install" use:enhance={working(r.pkg)}>
								<input type="hidden" name="pkg" value={r.pkg} />
								<button class="act accent" disabled={!!busy}
									>{busy === r.pkg ? m.ext_installing_dots() : m.ext_install()}</button
								>
							</form>
						{/if}
					{/snippet}
				</ExtRow>
			{/each}
		</div>
		{#if found > shown}
			<div class="more-row">
				<span>{m.ext_of({ a: num(shown), b: num(found) })}</span>
				<a href={link({ n: String(shown + 150) })} data-sveltekit-noscroll>{m.opds_more()}</a>
			</div>
		{/if}
		<p class="prose">
			{#if data.reveal}
				{m.ext_prose_reveal()}
			{:else}
				{m.ext_prose_available({
					langs: data.languages.map((l) => l.toUpperCase()).join(', ')
				})}
			{/if}
		</p>
	{/if}

	{#if data.repos}
		<div class="label first">
			<!-- The "?" after the section's name (doc/HELP.md): 03, at EXTENSIONS AND REPOSITORIES. -->
			<button
				type="button"
				class="l ask"
				aria-label={m.ext_help_repos()}
				aria-expanded={helpOpen}
				onclick={() => (helpOpen = true)}>01 — {m.ext_add_a_repo()}<HelpMark /></button
			><span class="r">{m.ext_paste_address()}</span>
		</div>
		<form method="GET" action={base} class="field">
			<input type="hidden" name="tab" value="repos" />
			<input
				name="add"
				value={data.address}
				placeholder="https://…/index.min.json"
				aria-label={m.ext_repo_address_label()}
				autocomplete="off"
				inputmode="url"
			/>
			{#if data.address}
				<a class="f-btn" href="{base}?tab=repos" aria-label={m.ext_clear({}, ENGLISH)}>✕</a>
			{:else}
				<button class="f-btn">{m.start_repo_ask()}</button>
			{/if}
		</form>
		{#if data.preview && 'error' in data.preview && __WEB_EDITION__ && ownNetwork.in(data.preview.error)}
			<!-- The fetcher refused the reader's own network (c1156): ALLOW asks the
			     fetcher, the reader answers in its window, and the form asks again. -->
			<OwnNetwork
				refused={ownNetwork.in(data.preview.error)!}
				compact
				onallowed={(entry) =>
					goto(
						`${base}?tab=repos&add=${encodeURIComponent(data.address ?? '')}&allowed=${encodeURIComponent(entry)}`,
						{ invalidateAll: true }
					)}
			/>
		{:else if data.preview && 'error' in data.preview}
			<div class="found rule">
				<div class="f-text">
					<div class="f-a">{m.ext_not_a_repo()}</div>
					<div class="f-b">
						{data.preview.error.toUpperCase().slice(0, 160)} · {m.ext_not_a_repo_why()}
					</div>
				</div>
			</div>
		{:else if data.preview}
			{@const p = data.preview}
			<form method="POST" action="{base}?/addRepo" class="found" use:enhance>
				<input type="hidden" name="address" value={p.base} />
				<div class="f-text">
					<div class="f-a">
						{m.ext_found_head(
							{
								name: p.name,
								what:
									[
										p.manga && m.ext_n_manga_ext({ count: p.manga, n: enNum(p.manga) }, ENGLISH),
										p.anime && m.ext_n_anime_ext({ count: p.anime, n: enNum(p.anime) }, ENGLISH),
										p.novels &&
											m.ext_n_novel_plugin({ count: p.novels, n: enNum(p.novels) }, ENGLISH)
									]
										.filter(Boolean)
										.join(', ') || m.ext_nothing_listed({}, ENGLISH)
							},
							ENGLISH
						)}
					</div>
					<div class="f-b">
						{#if allowedNow}<span class="allowed"
								>{m.own_network_allowed({ host: '' })}<span class="host">{allowedNow}</span></span
							>
							·
						{/if}{p.novels ? m.ext_found_plugins({}, ENGLISH) : m.ext_found_extensions({}, ENGLISH)}
					</div>
					<!-- Before ADD in the DOM, so the keyboard and a screen reader meet it first (doc/BROWSE.md). -->
					<div class="f-c" id="found-trust">
						{p.novels ? m.repo_trust_plugin() : m.repo_trust_extension()}
					</div>
				</div>
				<button class="f-add" aria-describedby="found-trust"
					>{m.ext_add_name({ name: p.name }, ENGLISH)}</button
				>
			</form>
		{/if}

		<div class="label">
			<span class="l">02 — {m.name_repositories_tab()}</span>
			<span class="r"
				>{data.repos.length + (data.novelRepos?.length ?? 0)}{data.checkedAt
					? ` · ${checkedLine(data.checkedAt)}`
					: ''}</span
			>
		</div>
		{#if data.repos.length + (data.novelRepos?.length ?? 0)}
			<div class="cols" aria-hidden="true">
				<span class="c0">{m.ext_col_name_address()}</span><span class="c1">{m.ext_col_kind()}</span
				><span class="c2">{m.ext_col_holds()}</span><span class="c3"></span>
			</div>
		{/if}
		<div class="rows">
			{#each data.repos as r (r.id)}
				{@const kinds = [r.counts.manga && m.kind_manga(), r.counts.anime && m.kind_anime()].filter(
					Boolean
				)}
				<ExtRow
					name={r.name}
					icon={null}
					rule={!!r.failedAt}
					state={r.failedAt ? m.ext_stopped_answering() : ''}
					sub={r.failedAt
						? ` · ${m.ext_since({ date: dateWords(r.failedAt) })} · ${r.installed ? m.ext_repo_ext_keep({ count: r.installed, n: num(r.installed) }) : m.ext_nothing_installed_from()}`
						: r.base.replace(/^https?:\/\//, '')}
					kind={kinds.join(', ') || '—'}
					version={r.failedAt ? m.ext_not_reached() : nExtensions(r.counts.manga + r.counts.anime)}
				>
					{#snippet actions()}
						<span class="act muted"
							>{r.installed
								? m.ext_n_installed({ count: r.installed, n: num(r.installed) })
								: ''}</span
						>
						{#if r.installed}
							<a class="act" href={link({ removeRepo: String(r.id) })} data-sveltekit-noscroll
								>{m.ext_remove_ask()}</a
							>
						{:else}
							<form method="POST" action="{base}?/removeRepo" use:enhance>
								<input type="hidden" name="id" value={r.id} />
								<button class="act">{m.ext_remove()}</button>
							</form>
						{/if}
					{/snippet}
				</ExtRow>
			{/each}
			{#each data.novelRepos ?? [] as r (r.id)}
				<ExtRow
					name={r.name}
					icon={null}
					rule={!!r.failedAt}
					state={r.failedAt ? m.ext_stopped_answering() : ''}
					sub={r.failedAt
						? ` · ${m.ext_since({ date: dateWords(r.failedAt) })} · ${r.installed ? m.ext_repo_plugin_keep({ count: r.installed, n: num(r.installed) }) : m.ext_nothing_installed_from()}`
						: r.url.replace(/^https?:\/\//, '')}
					kind={m.ext_novels()}
					version={r.failedAt ? m.ext_not_reached() : nPlugins(r.plugins)}
				>
					{#snippet actions()}
						<span class="act muted"
							>{r.installed
								? m.ext_n_plugins_installed({ count: r.installed, n: num(r.installed) })
								: ''}</span
						>
						{#if r.installed}
							<a class="act" href={link({ removeNovelRepo: String(r.id) })} data-sveltekit-noscroll
								>{m.ext_remove_ask()}</a
							>
						{:else}
							<form method="POST" action="{base}?/removeRepo" use:enhance>
								<input type="hidden" name="id" value={r.id} />
								<input type="hidden" name="kind" value="novels" />
								<button class="act">{m.ext_remove()}</button>
							</form>
						{/if}
					{/snippet}
				</ExtRow>
			{/each}
		</div>
		<p class="prose">
			{m.ext_prose_repos()}
		</p>
	{/if}
</div>

{#if !selecting}<BackToTop />{/if}

{#if removingSome}
	{@const r = removingSome}
	{@const n = r.pkgs.length}
	<ConfirmSheet
		open
		title={m.ext_rm_some_title({ count: n, n: num(n) })}
		lines={[
			`${m.ext_rm_some_of({ n: num(r.of) })} · ${r.names.map((x) => x.toUpperCase()).join(' · ')}`,
			m.ext_rm_some_series({ count: r.series, n: num(r.series) }),
			`${m.ext_rm_some_queued({ count: r.queued, n: num(r.queued) })} · ${m.ext_rm_some_followed({ count: r.followed, n: num(r.followed) })}`,
			m.ext_rm_some_kept(),
			r.stayed.length
				? m.ext_rm_some_stayed({ count: r.stayed.length, n: num(r.stayed.length) })
				: ''
		].filter(Boolean)}
		confirm={m.ext_remove_n({ n: num(n) })}
		action="{base}?/removeSome"
		fields={{ pkg: r.pkgs }}
		onclose={closeRemoving}
	/>
{/if}

{#if data.removing}
	{@const r = data.removing}
	<ConfirmSheet
		open
		title={m.ext_remove_name_q({ name: r.name.toUpperCase() })}
		lines={[
			m.ext_rm_series_here({ count: r.series ?? 0, n: num(r.series ?? 0) }),
			m.ext_rm_stop_downloading({
				queued: m.ext_rm_queued_chapters({ count: r.queued ?? 0, n: num(r.queued ?? 0) }),
				followed: m.ext_rm_followed_series({ count: r.followed ?? 0, n: num(r.followed ?? 0) })
			}),
			m.ext_rm_settings_kept({ name: r.name })
		]}
		confirm={m.ext_remove_name({ name: r.name.toUpperCase() })}
		action="{base}?/remove"
		fields={{ pkg: r.pkg }}
		onclose={() => goto(link({ remove: null }), { noScroll: true, replaceState: true })}
	/>
{/if}

{#if data.removingNovelRepo}
	{@const r = data.removingNovelRepo}
	<ConfirmSheet
		open
		title={m.ext_remove_name_q({ name: r.name.toUpperCase() })}
		lines={[
			m.ext_rm_repo_plugins_stay({ count: r.installed, n: num(r.installed) }),
			m.ext_rm_repo_listings({ available: m.name_available_tab() })
		]}
		confirm={m.ext_remove_name({ name: r.name.toUpperCase() })}
		action="{base}?/removeRepo"
		fields={{ id: String(r.id), kind: 'novels' }}
		onclose={() => goto(link({ removeNovelRepo: null }), { noScroll: true, replaceState: true })}
	/>
{/if}

{#if data.removingRepo}
	{@const r = data.removingRepo}
	<ConfirmSheet
		open
		title={m.ext_remove_name_q({ name: r.name.toUpperCase() })}
		lines={[
			m.ext_rm_repo_ext_stay({ count: r.installed, n: num(r.installed) }),
			m.ext_rm_repo_listings({ available: m.name_available_tab() })
		]}
		confirm={m.ext_remove_name({ name: r.name.toUpperCase() })}
		action="{base}?/removeRepo"
		fields={{ id: String(r.id) }}
		onclose={() => goto(link({ removeRepo: null }), { noScroll: true, replaceState: true })}
	/>
{/if}

<!-- eslint-enable svelte/no-navigation-without-resolve -->

{#if helpOpen}
	<HelpSheet open onclose={() => (helpOpen = false)} topic="downloading" part="extensions" />
{/if}

<style>
	/* Transcribed from the design: its literals; colours are tokens. */
	.screen {
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
	}
	.cell {
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: stretch;
		gap: 4px;
		height: 100%;
		padding: 0 var(--pad);
		font: 500 14px/1.2 var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
		white-space: nowrap;
	}
	.cell + .cell {
		border-left: var(--hairline);
	}
	.back {
		font: 500 16px/1 var(--font-mono);
	}
	.title {
		flex: 1 1 auto;
		min-width: 0;
		padding: 0 18px;
	}
	.name {
		font: 500 16px/1.2 var(--font-mono);
	}
	.sub,
	.top {
		font: 400 12px/1 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.top {
		font: 500 11px/1 var(--font-mono);
		letter-spacing: 0.06em;
	}
	/* The cell is the target, as SELECT's beside it is: the button reads as a
	   line of text, so its own box would take only a press on the words. */
	.check {
		position: relative;
	}
	.check button {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px/1 var(--font-mono);
		text-align: left;
		cursor: pointer;
	}
	.check button::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.check button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	/* The press layer marks the button; the whole cell shows it, as SELECT does. */
	.check:has(:global(button[data-pressed])) {
		background-color: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.check:has(:global(button[data-pressed])) .top {
		color: inherit;
	}
	/* The ring goes round the cell it now answers for, inset as SELECT's. */
	.check button:focus-visible {
		box-shadow: none;
	}
	.check button:focus-visible::after {
		box-shadow: var(--focus-ring-in);
	}
	.tabs {
		flex-shrink: 0;
		display: flex;
		border-bottom: var(--hairline);
		overflow-x: auto;
	}
	.tab {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 52px;
		padding: 0 16px;
		border-right: var(--hairline);
		font: 500 14px/1.2 var(--font-mono);
		white-space: nowrap;
		color: var(--text-1);
		text-decoration: none;
	}
	.kinds .tab {
		padding: 12px 18px;
	}
	.tab.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tab .n {
		opacity: 0.6;
	}
	.label {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 22px var(--pad) 10px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.label .l {
		padding-bottom: 0;
	}
	/* The section's "?": its name and mark, the label's height its target. */
	.label button.l.ask {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding-top: 0;
		border: 0;
		border-radius: 0;
		background: none;
		color: inherit;
		font: inherit;
		letter-spacing: inherit;
		cursor: pointer;
	}
	.label .r {
		display: flex;
		align-items: center;
		gap: 12px;
		white-space: nowrap;
	}
	.label a.r {
		color: var(--text-1);
		text-decoration: none;
	}
	@media (max-width: 599px) {
		.label {
			flex-wrap: wrap;
		}
	}
	.all {
		display: flex;
		align-items: center;
		height: 44px;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	.all:disabled {
		opacity: 0.6;
	}
	.cols {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		height: 34px;
		border-bottom: var(--hairline);
		font: 500 11px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.c0 {
		flex: 1;
		padding-left: calc(var(--pad) + 56px);
	}
	.c1 {
		width: 160px;
		flex-shrink: 0;
	}
	.c2 {
		width: 190px;
		flex-shrink: 0;
	}
	.c3 {
		width: 300px;
		flex-shrink: 0;
	}
	.rows {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
	}
	.rows.bt {
		border-top: var(--hairline);
	}
	/* The search, and FILTER beside it; the panel opens under the whole bar. */
	.filter {
		position: relative;
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
	}
	.find {
		flex: 1 1 auto;
		min-width: 120px;
		padding: 0 16px;
		border: 0;
		border-bottom: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 16px var(--font-mono);
		outline: none;
	}
	.more-row {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.more-row span {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		color: var(--text-2);
	}
	.more-row a {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.field {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 56px;
		margin: 0 var(--pad);
		border: 1px solid var(--text-1);
	}
	.field input {
		flex: 1;
		min-width: 0;
		padding: 0 16px;
		border: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		outline: none;
	}
	.f-btn {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-left: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-2);
		font: 500 14px var(--font-mono);
		text-decoration: none;
		cursor: pointer;
	}
	.found {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 64px;
		margin: 0 var(--pad);
		border: var(--hairline);
		border-top: 0;
		background: var(--surface-panel);
	}
	.found.rule {
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.f-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 18px;
	}
	.f-a {
		font: 500 14px/1.3 var(--font-mono);
	}
	.f-b {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.f-c {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.f-b .allowed {
		color: var(--text-1);
	}
	.f-b .host {
		text-transform: none;
	}
	.f-add {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
		cursor: pointer;
	}
	.untrusted {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px var(--pad);
		border-bottom: var(--hairline);
		box-shadow: inset 3px 0 0 var(--text-1);
		background: var(--surface-panel);
		font: 400 13px/1.4 var(--font-mono);
	}
	.u-t {
		font: 500 14px var(--font-mono);
	}
	.u-k {
		display: flex;
		gap: 12px;
		color: var(--text-2);
		min-width: 0;
	}
	.u-k code {
		color: var(--text-1);
		overflow-wrap: anywhere;
	}
	/* A band's own link (the WebView's SETTINGS →), as a source page's TRY AGAIN. */
	.again {
		color: inherit;
		font: 500 14px var(--font-mono);
	}
	.empty {
		display: flex;
		flex-direction: column;
		gap: 18px;
		max-width: 640px;
		padding: 40px var(--pad) 20px;
	}
	.lab {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.empty p,
	.prose {
		margin: 0;
		font: 400 15px/1.5 var(--font-sans);
		color: var(--text-prose);
		text-wrap: pretty;
	}
	.prose {
		max-width: 760px;
		padding: 20px var(--pad);
	}
	.cta {
		align-self: flex-start;
		padding: 16px 24px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
	}
	@media (max-width: 1023px) {
		.c1 {
			display: none;
		}
		.c2 {
			width: 120px;
		}
		.c3 {
			width: 220px;
		}
	}
	@media (max-width: 599px) {
		.cols {
			display: none;
		}
	}

	/* ---- SELECT ------------------ */
	/* The present tab stays; the other two dim and stop. */
	.tab.off {
		opacity: 0.4;
	}
	.cell.sel {
		flex-shrink: 0;
		justify-content: center;
		padding: 0 18px;
		color: var(--text-1);
		text-decoration: none;
	}
	/* The inverse bar's cells: ✕, the count, SELECT ALL. */
	.cell.x,
	.cell.all,
	.cell.count {
		color: var(--text-inverse);
		text-decoration: none;
	}
	.cell.x {
		justify-content: center;
		font: 500 16px/1 var(--font-mono);
	}
	.esc {
		margin-left: 10px;
		font: 400 12px/1 var(--font-mono);
		color: var(--text-2);
	}
	.cell.count {
		flex: 1;
		font: 500 17px/1 var(--font-mono);
	}
	.cell.all {
		justify-content: center;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: none;
		cursor: pointer;
	}
	.all-short {
		display: none;
	}
	/* The rows and the bar are one form; display: contents keeps the screen's
	   own column of labels, headers and rows exactly as it was. */
	.selform {
		display: contents;
	}
	/* A section's TICK / UNTICK, on the label's line. */
	.label .btn {
		/* A submit since TICK n works without script: a button drawn as the link was. */
		background: none;
		cursor: pointer;
		display: flex;
		align-items: center;
		height: 36px;
		padding: 0 12px;
		border: 1px solid var(--line-2);
		color: var(--text-1);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	/* The bulk bar's room, and a failed save's stack under it (doc/WAITING.md). */
	.screen.selecting {
		padding-bottom: calc(64px + env(safe-area-inset-bottom) + var(--save-band-h, 0px));
	}
	/* The bulk bar: six cells, one row on the tablet and the desktop. On a
	   failed save's stack, not under it. */
	.bulk {
		position: fixed;
		left: var(--sheet-left, 0);
		right: 0;
		bottom: var(--save-band-h, 0px);
		z-index: 10;
		background: var(--surface-page);
		border-top: var(--rule-strong);
		padding-bottom: env(safe-area-inset-bottom);
	}
	.swr {
		display: grid;
		grid-template-columns: repeat(6, minmax(0, 1fr));
	}
	.swc {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		min-width: 0;
		height: 64px;
		padding: 0 16px;
		border: 0;
		border-right: var(--hairline);
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		text-align: left;
		font: inherit;
		text-decoration: none;
		cursor: pointer;
	}
	.swc .w {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}
	.swc .k {
		font: 500 14px/1.2 var(--font-mono);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.swc .n {
		font: 400 12px/1.2 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.swc.go {
		justify-content: center;
	}
	.swc.go .w {
		align-items: center;
	}
	.swc.solo {
		border-right: 0;
	}
	.swc.dis,
	.swc:disabled {
		opacity: 0.4;
		cursor: default;
	}
	/* The system's square switch, with the mixed state drawn as its own. */
	.trk {
		position: relative;
		flex-shrink: 0;
		width: 44px;
		height: 24px;
		border: 1px solid var(--line-2);
	}
	.trk i {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		background: var(--text-2);
	}
	.trk.on {
		background: var(--accent);
		border-color: var(--accent);
	}
	.trk.on i {
		left: 22px;
		background: var(--on-accent);
	}
	.trk.mix {
		border-color: var(--text-1);
	}
	.trk.mix i {
		left: 12px;
		background: transparent;
	}
	.trk.mix i::after {
		content: '';
		position: absolute;
		left: 3px;
		right: 3px;
		top: 8px;
		height: 2px;
		background: var(--text-1);
	}
	@media (max-width: 599px) {
		.swr {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.swc {
			padding: 0 12px;
		}
		.swc .k {
			font-size: 12px;
		}
		.all-long {
			display: none;
		}
		.all-short {
			display: inline;
		}
		.screen.selecting {
			padding-bottom: calc(192px + env(safe-area-inset-bottom) + var(--save-band-h, 0px));
		}
	}
	/* A TV draws no SELECT, as the library draws none. */
	@media (pointer: none) and (min-width: 900px) {
		.cell.sel {
			display: none;
		}
	}
</style>
