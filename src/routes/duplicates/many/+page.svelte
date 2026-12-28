<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import Banner from '$lib/components/chrome/Banner.svelte';
	import DupesMove from '$lib/components/chrome/DupesMove.svelte';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { tv } from '$lib/device.svelte';
	import { num } from '$lib/i18n/format';
	import { goesWith, takesOver } from '$lib/library/dupes-many';
	import { m } from '$lib/paraglide/messages';
	import {
		back,
		choices,
		choose,
		isLeftOut,
		isTicked,
		postDupes,
		undoDupes,
		stayOf
	} from '$lib/web/dupes-many.svelte';
	import { copiesGo, goNow, sizeSaid, thenGo } from '$lib/web/dupes-many-words';
	import { editionHere } from '$lib/web/room';
	import { couldNot, noChange } from '$lib/web/words';
	import Confirm from './Confirm.svelte';
	import Row from './Row.svelte';

	/**
	 * Duplicates, many at once (doc/DUPLICATE-BOOKS.md): the pairs that need no look
	 * of their own, one row for each book, settled together after one question. The
	 * rows whose copies agree on a language come ticked; the rest are looked at, ten
	 * at a time. Nothing is sent before SETTLE, and nothing moves before the reader
	 * leaves or decides again.
	 */
	let { data } = $props();
	type Row_ = (typeof data.rows)[number];

	const on = editionHere();
	const TEN = 10;

	const same = $derived(data.rows.filter((r) => r.known));
	const unknown = $derived(data.rows.filter((r) => !r.known));
	// svelte-ignore state_referenced_locally
	let part = $state<'same' | 'unknown'>(back.part ?? (same.length ? 'same' : 'unknown'));
	const shownPart = $derived(part === 'same' && !same.length && unknown.length ? 'unknown' : part);
	/** SHOW THE 29: only the unknown rows that are ticked, and those ticked when it was pressed. */
	let only = $state<string[] | null>(null);
	const rows = $derived(
		shownPart === 'same' ? same : only ? unknown.filter((r) => only!.includes(r.id)) : unknown
	);
	const tens = $derived(
		shownPart === 'unknown' && !only
			? Array.from({ length: Math.ceil(rows.length / TEN) }, (_, i) =>
					rows.slice(i * TEN, i * TEN + TEN)
				)
			: [rows]
	);

	// ---- the tens ---------------------------------------------------------------------------
	/** Copies whose page was drawn, and those whose file did not open. */
	const drawn = new SvelteSet<number>();
	const broken = new SvelteSet<number>();
	/**
	 * What a ten's press may tick: rows not left out, with a copy that stays, whose
	 * pages were all on the screen. One whose page never came was not looked at.
	 */
	const lookedAt = (ten: Row_[]) =>
		ten.filter((r) => {
			const stay = stayOf(r);
			if (isLeftOut(r) || stay === null) return false;
			const ids = [stay, ...goesWith(r, stay).map((c) => c.entryId)];
			return ids.every((id) => drawn.has(id) && !broken.has(id));
		});
	function tickTen(ten: Row_[]) {
		const looked = lookedAt(ten);
		const all = looked.every(isTicked);
		for (const r of looked) choose(r.id, { ticked: all ? undefined : true });
	}

	// ---- what is ticked ---------------------------------------------------------------------
	const ticked = $derived(data.rows.filter(isTicked));
	const sum = $derived.by(() => {
		const goes = ticked.map((r) => goesWith(r, stayOf(r)!));
		const all = goes.flat();
		return {
			books: ticked.length,
			copies: all.length,
			bytes: all.reduce((n, c) => n + c.frees, 0),
			here: all.filter((c) => c.frees > 0).length,
			unknown: ticked.filter((r) => !r.known).length,
			takes: ticked.filter((r, i) => {
				const kept = r.copies.find((c) => c.entryId === stayOf(r))!;
				return takesOver(kept, goes[i]).length > 0;
			}).length
		};
	});
	function untickAll() {
		for (const r of ticked) choose(r.id, { ticked: r.known ? false : undefined });
	}

	// ---- settling ---------------------------------------------------------------------------
	let asking = $state(false);
	let busy = $state(false);
	let failed = $state<string | null>(null);
	let notRecorded = $state(0);
	let stuck = $state<string | null>(null);

	type Answer = {
		batch: number | null;
		rowsRefused: { stay: number; reason: string }[];
		failed: { error: string }[];
	};
	async function settle() {
		if (busy || !ticked.length) return;
		busy = true;
		failed = null;
		stuck = null;
		const sent = ticked.map((r) => ({
			stay: stayOf(r)!,
			goes: goesWith(r, stayOf(r)!).map((c) => c.entryId)
		}));
		const answer = await postDupes<Answer>({ many: sent });
		// An answer lost on the way may have been recorded: read what is there now.
		await invalidateAll();
		busy = false;
		asking = false;
		only = null;
		if (!answer) {
			failed = noChange(on);
			return;
		}
		notRecorded = answer.rowsRefused.length;
		stuck = answer.failed[0]?.error ?? null;
		window.scrollTo(0, 0);
	}

	async function undo() {
		const w = data.waiting;
		if (!w || busy) return;
		busy = true;
		failed = null;
		// Its claim is the moment the band's decision or batch was recorded: one
		// decided again since (another tab's UNDO and SETTLE) is refused, and stays.
		const answer = await undoDupes(
			w.batch === null ? { undo: w.pair, at: w.at } : { undoMany: w.batch, at: w.at }
		);
		await invalidateAll();
		busy = false;
		if (!answer) failed = noChange(on);
		else if ('why' in answer) failed = `${answer.why} · ${m.links_nothing_undone()}`;
		else if (!answer.undone) failed = m.many_too_late();
	}

	async function apply() {
		if (busy) return;
		busy = true;
		const answer = await postDupes<Answer>({ apply: true });
		await invalidateAll();
		busy = false;
		if (!answer) failed = noChange(on);
		else stuck = answer.failed[0]?.error ?? null;
	}

	// Leaving the two duplicates screens carries out what waits; going between them doesn't.
	beforeNavigate((nav) => {
		if (!untrack(() => data.waiting)) return;
		if (nav.to?.route.id?.startsWith('/duplicates')) return;
		void postDupes({ apply: true }, true);
	});

	// ---- a move that did not take all -------------------------------------------------------
	const notAll = $derived(
		data.move && !data.move.running && data.move.refused.length + data.move.failed.length
			? data.move
			: null
	);
	async function toList() {
		await postDupes({ seen: true });
		await invalidateAll();
	}

	// ---- a row's own ------------------------------------------------------------------------
	let open = $state<{ row: string; what: 'which' | 'larger' } | null>(null);
	let menu = $state<Row_ | null>(null);

	/** The review on the pair of the copy that stays and the first that goes. */
	function compare(r: Row_) {
		const stay = stayOf(r);
		const p = r.pairs.find((x) => stay === null || x.a === stay || x.b === stay)!;
		back.row = r.id;
		back.part = shownPart;
		void goto(
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, with the pair and the row after it
			`${resolve('/duplicates')}?pair=${encodeURIComponent(p.key)}&row=${encodeURIComponent(r.id)}`
		);
	}
	const openMenu = (r: Row_) => (menu = r);
	/** Closed last: what the button does reads the row the menu is for. */
	const inMenu = (run: () => void) => () => {
		run();
		menu = null;
	};
	const menuStay = $derived(menu ? stayOf(menu) : null);
	const menuKept = $derived(menu?.copies.find((c) => c.entryId === menuStay) ?? null);
	const menuTwo = $derived(!!menu && menu.copies.length === 2 && menu.stay !== null);

	// Back from COMPARE, on the row it was opened from.
	onMount(async () => {
		const id = back.row;
		if (!id) return;
		back.row = null;
		await tick();
		const box = document.querySelector<HTMLElement>(`[data-row="${id}"] [role="checkbox"]`);
		box?.scrollIntoView({ block: 'center' });
		box?.focus({ preventScroll: true });
	});

	// A choice about a row that is gone is about nothing any more.
	$effect(() => {
		const ids = new Set(data.rows.map((r) => r.id));
		untrack(() => {
			for (const id of [...choices.keys()]) if (!ids.has(id)) choices.delete(id);
		});
	});

	function show(p: 'same' | 'unknown') {
		part = p;
		only = null;
		open = null;
		window.scrollTo(0, 0);
	}
	function showTicked() {
		asking = false;
		only = unknown.filter(isTicked).map((r) => r.id);
		part = 'unknown';
		open = null;
		window.scrollTo(0, 0);
	}
</script>

<svelte:head><title>Duplicates · tsundoku</title></svelte:head>

<!-- No load ahead of a press: the library's own load is what ends the UNDO. -->
<div class="many" data-sveltekit-preload-data="off">
	<div class="top">
		<header class="head">
			<a class="back" href={resolve('/')} use:backLink={{ word: m.many_library() }}
				>← <span data-back-word>{m.many_library()}</span></a
			>
			<h1>
				<span class="long">{m.many_title()}</span><span class="short">{m.many_short()}</span>
			</h1>
			<div class="counter">
				{m.many_books({ count: data.rows.length, n: num(data.rows.length) })}
			</div>
		</header>
		{#if data.rows.length && !notAll && !tv.current}{@render parts()}{/if}
	</div>

	{#snippet parts()}
		<nav class="tabs">
			<button
				type="button"
				aria-pressed={shownPart === 'same'}
				data-focus-mark="in"
				onclick={() => show('same')}
				><span>{m.many_same()}</span><span class="c">{num(same.length)}</span></button
			>
			<button
				type="button"
				aria-pressed={shownPart === 'unknown'}
				data-focus-mark="in"
				onclick={() => show('unknown')}
				><span class="long">{m.many_unknown()}</span><span class="short"
					>{m.many_unknown_short()}</span
				><span class="c">{num(unknown.length)}</span></button
			>
			<a href={resolve('/duplicates')} data-focus-mark="in"
				><span>{m.many_one_at_a_time()}</span><span class="c">{num(data.left.all)} →</span></a
			>
		</nav>
	{/snippet}

	{#if failed}
		<div class="alert" role="alert">{failed}</div>
	{/if}
	{#if stuck}
		<!-- What failed is still waiting, so there is nothing to put away. -->
		<div role="alert">
			<Banner kind="action" title={couldNot(on)} detail={stuck.toUpperCase()} />
		</div>
	{/if}
	{#if notRecorded}
		<Banner
			kind="action"
			title={m.many_refused_rows({ count: notRecorded, n: num(notRecorded) })}
			detail={m.many_refused_say()}
			ondismiss={() => (notRecorded = 0)}
		/>
	{/if}
	{#if data.waiting}
		{@const w = data.waiting}
		<!-- Two presses of different weight, and words the phone must not cut: a band of its own. -->
		<div class="wait" role="status">
			<div class="tx">
				<div>
					{w.batch === null
						? m.many_one_waits()
						: m.many_waits({
								count: w.books,
								n: num(w.books),
								copies: m.many_copies_wait({ count: w.copies, n: num(w.copies) })
							})}
				</div>
				<span>{m.many_undo_until()}{w.copies ? ` · ${thenGo(on)}` : ''}</span>
			</div>
			<div class="cells">
				{#if w.batch !== null}
					<button type="button" data-focus-mark="in" disabled={busy} onclick={apply}
						>{goNow(on)}</button
					>
				{/if}
				<button type="button" class="go" data-focus-mark="in" disabled={busy} onclick={undo}
					>{m.many_undo()}</button
				>
			</div>
		</div>
	{/if}
	<DupesMove move={data.move} inList />

	{#if notAll}
		{@render result(notAll)}
	{:else if !data.rows.length}
		<section class="page">
			<div class="l0">{m.many_empty_label()}</div>
			{#if data.left.all}
				{@const l = data.left}
				<h2>{m.many_empty_title()}</h2>
				<p>
					{[
						...(l.maybe ? [m.many_empty_maybe({ count: l.maybe, n: num(l.maybe) })] : []),
						...(l.folds ? [m.many_empty_folds({ count: l.folds, n: num(l.folds) })] : []),
						...(l.other ? [m.many_empty_other({ count: l.other, n: num(l.other) })] : [])
					].join(' ')}
				</p>
				<div class="btns">
					<a class="btn ac" href={resolve('/duplicates')} data-focus-start
						>{m.many_one_at_a_time()} · {num(l.all)} →</a
					>
				</div>
			{:else}
				<h2>{m.many_empty_all()}</h2>
				<div class="btns">
					<a class="btn" href={resolve('/')} data-focus-start>{m.many_back_library()}</a>
				</div>
			{/if}
		</section>
	{:else}
		<div class="body">
			<main>
				{#if only}
					<Banner
						kind="action"
						title={m.many_showing({ n: num(only.length), all: num(unknown.length) })}
						detail={m.many_showing_say()}
					>
						{#snippet action()}
							<button type="button" data-focus-mark="in" onclick={() => (only = null)}
								>{m.many_show_all({ n: num(unknown.length) })}</button
							>
						{/snippet}
					</Banner>
				{:else}
					<div class="lab">
						<div>
							{shownPart === 'same' ? '01' : '02'} —
							<b>{shownPart === 'same' ? m.many_same() : m.many_unknown()}</b> · {num(rows.length)}
						</div>
						{#if rows.length > 1}<div>{m.many_least_first()}</div>{/if}
					</div>
					<p class="say">
						{#if !rows.length}{m.many_section_done()}
						{:else if shownPart === 'same'}{m.many_same_say()}
						{:else}{m.many_unknown_say_a()} <b>{m.many_unknown_say_b()}</b>
							{m.many_unknown_say_c()}{/if}
					</p>
				{/if}
				<div class="rows">
					{#each tens as ten, i (i)}
						{#each ten as r, n (r.id)}
							<div data-focus-start={i === 0 && n === 0 ? '' : undefined}>
								<Row
									row={r}
									open={open?.row === r.id ? open.what : null}
									onopen={(what) => (open = what ? { row: r.id, what } : null)}
									onmenu={() => openMenu(r)}
									oncompare={() => compare(r)}
									onlook={(id) => drawn.add(id)}
									onbroken={(id) => broken.add(id)}
								/>
							</div>
						{/each}
						{#if shownPart === 'unknown' && !only}
							{@const looked = lookedAt(ten)}
							{@const outs = ten.filter(isLeftOut).length}
							{@const all = looked.length > 0 && looked.every(isTicked)}
							<div class="run">
								<div class="tx">
									<div>
										{m.many_run({
											from: num(i * TEN + 1),
											to: num(i * TEN + ten.length)
										})}{outs ? ` · ${m.many_run_out({ n: num(outs) })}` : ''}
									</div>
									{#if looked.length}<span
											>{m.many_run_ask({ count: looked.length, n: num(looked.length) })}</span
										>{/if}
								</div>
								{#if looked.length}
									<button
										type="button"
										class:go={!all}
										data-focus-mark="in"
										onclick={() => tickTen(ten)}
										>{all
											? m.many_untick({ n: num(looked.length) })
											: m.many_tick({ n: num(looked.length) })}</button
									>
								{/if}
							</div>
						{/if}
					{/each}
				</div>
			</main>
			{#if tv.current}
				<aside class="rail">
					<div class="cell">
						<b>{num(sum.books)}</b>
						<span>{sum.books ? copiesGo(sum.copies) : m.many_nothing()}</span>
					</div>
					<button
						type="button"
						class="ink"
						data-focus-mark="in"
						disabled={!sum.books}
						onclick={() => (asking = true)}
						>{sum.books ? m.many_settle_n({ n: num(sum.books) }) : m.many_settle()}</button
					>
					{@render parts()}
				</aside>
			{/if}
		</div>
		{#if tv.current}
			<div class="hint">{m.many_tv_hint()}</div>
		{:else}
			<div class="settle">
				<div class="tx">
					{#if sum.books}
						<div>
							{m.many_ticked({
								count: sum.books,
								n: num(sum.books),
								copies: copiesGo(sum.copies)
							})}
						</div>
						<span>{sizeSaid(sum.bytes)} · {m.many_until_confirm()}</span>
					{:else}
						<div>{m.many_nothing()}</div>
						<span>{m.many_nothing_say()}</span>
					{/if}
				</div>
				{#if sum.books}
					<button type="button" class="un" data-focus-mark="in" onclick={untickAll}
						>{m.many_untick_all()}</button
					>
				{/if}
				<button
					type="button"
					class="ink"
					data-focus-mark="in"
					disabled={!sum.books}
					onclick={() => (asking = true)}
					>{sum.books ? `${m.many_settle_n({ n: num(sum.books) })}…` : m.many_settle()}</button
				>
			</div>
		{/if}
	{/if}
</div>

{#snippet result(now: NonNullable<typeof notAll>)}
	<section class="page">
		<div class="l0">{m.many_result_label()}</div>
		<h2>
			{m.many_result_done({ count: now.books, n: num(now.books) })}
			{now.refused.length
				? m.many_result_back({ count: now.refused.length, n: num(now.refused.length) })
				: ''}
			{now.failed.length
				? m.many_result_wait({ count: now.failed.length, n: num(now.failed.length) })
				: ''}
		</h2>
		{#if now.refused.length}
			<div class="blk">
				<div class="lab">{m.many_back_label()}</div>
				{#each now.refused as r (r.pair)}
					<div class="it">
						<div class="tx">{r.title}<span>{r.reason.toUpperCase()}</span></div>
						<a
							href="{resolve('/duplicates')}?pair={encodeURIComponent(r.pair)}"
							data-focus-mark="in">{m.many_compare()}</a
						>
					</div>
				{/each}
			</div>
		{/if}
		{#if now.failed.length}
			<div class="blk">
				<div class="lab">{m.many_wait_label()}</div>
				{#each now.failed as f (f.pair)}
					<div class="it">
						<div class="tx">{f.title}<span>{f.reason.toUpperCase()}</span></div>
					</div>
				{/each}
			</div>
		{/if}
		<div class="btns">
			{#if now.failed.length}
				<button type="button" class="btn ac" disabled={busy} onclick={apply}
					>{m.many_try_again({ count: now.failed.length, n: num(now.failed.length) })}</button
				>
			{/if}
			<button type="button" class="btn" onclick={toList}
				>{m.many_back_to_list({ n: num(data.rows.length) })}</button
			>
		</div>
	</section>
{/snippet}

<Confirm
	open={asking}
	books={sum.books}
	copies={sum.copies}
	bytes={sum.bytes}
	here={sum.here}
	unknown={sum.unknown}
	takes={sum.takes}
	{busy}
	onclose={() => (asking = false)}
	onshow={showTicked}
	ongo={settle}
/>

<!-- Every change a row takes, for a hold and for the phone's CHANGE. -->
<Sheet open={!!menu} onclose={() => (menu = null)} label={menuKept?.title ?? m.many_change()}>
	{#if menu}
		{@const r = menu}
		<div class="sheet-head">
			<h2>{(menuKept ?? r.copies[0]).title}</h2>
			<button type="button" aria-label={m.chrome_close()} onclick={() => (menu = null)}>✕</button>
		</div>
		<div class="menu">
			{#if menuStay !== null}
				<button
					type="button"
					data-focus-mark="in"
					onclick={inMenu(() =>
						// Put back, an unknown row is one to look at again, not one ticked.
						choose(r.id, { ticked: isLeftOut(r) ? r.known || undefined : false })
					)}
					>{isLeftOut(r) ? m.many_put_back() : m.many_leave_out()}<span>{m.many_say_leave()}</span
					></button
				>
			{/if}
			{#if !r.known}
				<button
					type="button"
					data-focus-mark="in"
					onclick={inMenu(() => (open = { row: r.id, what: 'larger' }))}
					>{m.many_larger()}<span>{m.many_say_larger()}</span></button
				>
				<button
					type="button"
					data-focus-mark="in"
					onclick={inMenu(() => choose(r.id, { look: (choices.get(r.id)?.look ?? 0) + 1 }))}
					>{m.many_other_page()}<span>{m.many_say_other_page()}</span></button
				>
			{/if}
			{#if menuTwo}
				<button
					type="button"
					data-focus-mark="in"
					onclick={inMenu(() =>
						choose(r.id, { stay: r.copies.find((c) => c.entryId !== menuStay)!.entryId })
					)}
					>{menuStay === r.stay ? m.many_keep_other() : m.many_back_to_pick()}<span
						>{m.many_say_keep_other({ site: (menuKept?.site || '—').toUpperCase() })}</span
					></button
				>
			{:else}
				<button
					type="button"
					data-focus-mark="in"
					onclick={inMenu(() => (open = { row: r.id, what: 'which' }))}
					>{m.many_choose()}<span>{m.many_others_go()}</span></button
				>
			{/if}
			<button type="button" data-focus-mark="in" onclick={inMenu(() => compare(r))}
				>{m.many_compare()}<span>{m.many_say_compare()}</span></button
			>
		</div>
	{/if}
</Sheet>

<style>
	.many {
		--head-h: 64px;
		flex: 1;
		min-width: 0;
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		/* A failed save's stack keeps its own room under the footer that ends the
		   page (doc/WAITING.md, "The stack covers nothing"). */
		padding-bottom: var(--save-band-h, 0px);
		background: var(--surface-page);
		color: var(--text-1);
		font-family: var(--font-sans);
	}
	button,
	a {
		font: inherit;
		letter-spacing: inherit;
		color: inherit;
		background: none;
		border: 0;
		border-radius: 0;
		text-decoration: none;
		cursor: pointer;
	}
	button:disabled {
		color: var(--text-2);
		cursor: default;
	}
	.short {
		display: none;
	}
	.top {
		position: sticky;
		top: 0;
		z-index: 5;
		background: var(--surface-page);
	}
	.head {
		display: flex;
		align-items: stretch;
		height: var(--head-h);
		border-bottom: var(--hairline);
		font: var(--type-control);
		white-space: nowrap;
	}
	.back,
	.counter,
	h1 {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
	}
	.back {
		gap: 0.5ch;
		border-right: var(--hairline);
	}
	h1 {
		flex: 1;
		min-width: 0;
		margin: 0;
		overflow: hidden;
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.counter {
		border-left: var(--hairline);
	}
	.tabs {
		display: flex;
		border-bottom: var(--hairline);
		font: var(--type-control);
	}
	.tabs > * {
		flex: 1 1 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 52px;
		padding: 0 var(--pad);
		text-align: left;
	}
	.tabs > * + * {
		border-left: var(--hairline);
	}
	.tabs .c {
		color: var(--text-2);
		white-space: nowrap;
	}
	.tabs [aria-pressed='true'],
	.tabs > :active,
	.ink:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tabs [aria-pressed='true'] .c {
		color: inherit;
	}
	.alert {
		padding: 16px var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: var(--type-control);
	}
	.cells {
		display: flex;
	}
	.cells button {
		flex: 1;
		min-height: 48px;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		white-space: nowrap;
	}
	.body {
		flex: 1;
	}
	.lab {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 16px;
		padding: 24px var(--pad) 12px;
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.lab b,
	.say b {
		font-weight: 500;
		color: var(--text-1);
	}
	.say {
		max-width: 860px;
		margin: 0;
		padding: 0 var(--pad) 18px;
		font: 400 16px/1.5 var(--font-sans);
		color: var(--text-prose);
		text-wrap: pretty;
	}
	.rows {
		border-top: var(--hairline);
	}
	.run,
	.wait,
	.settle {
		display: flex;
		align-items: stretch;
		min-height: 60px;
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: var(--type-control);
	}
	.tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px var(--pad);
	}
	.tx span {
		font: var(--type-meta);
		color: var(--text-2);
	}
	.run button,
	.settle button {
		flex: none;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		white-space: nowrap;
	}
	.run .go,
	.cells .go:not(:disabled) {
		background: var(--accent);
		color: var(--on-accent);
	}
	/* On a failed save's stack, not under it. */
	.settle {
		position: sticky;
		bottom: var(--save-band-h, 0px);
		z-index: 5;
		min-height: 64px;
		padding-bottom: env(safe-area-inset-bottom);
		border-top: var(--rule-strong);
		border-bottom: 0;
		background: var(--surface-page);
	}
	.settle .ink {
		min-width: 220px;
		letter-spacing: var(--tracking-label);
	}
	.page {
		padding: 32px var(--pad) 36px;
	}
	.l0 {
		margin-bottom: 14px;
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.page h2 {
		max-width: 620px;
		margin: 0;
		font: 500 28px/1.25 var(--font-sans);
		text-wrap: pretty;
	}
	.page p {
		max-width: 620px;
		margin: 12px 0 0;
		font: 400 17px/1.5 var(--font-sans);
		color: var(--text-prose);
		text-wrap: pretty;
	}
	.btns {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-top: 24px;
	}
	.btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 56px;
		padding: 0 28px;
		border: 1px solid var(--line-2);
		font: 500 16px/1.2 var(--font-mono);
	}
	.btn.ac {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.blk {
		margin-top: 22px;
		border: var(--hairline);
	}
	.blk .lab {
		padding: 14px;
	}
	.it {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-top: var(--hairline);
	}
	.it .tx {
		padding: 10px 14px;
		font: 500 16px/1.3 var(--font-sans);
	}
	.it a {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border-left: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		white-space: nowrap;
	}
	.sheet-head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.sheet-head h2 {
		flex: 1;
		min-width: 0;
		margin: 0;
		padding: 14px var(--pad);
		align-self: center;
		font: var(--type-row);
		overflow-wrap: anywhere;
	}
	.sheet-head button {
		width: 64px;
		border-left: var(--hairline);
		font: 400 20px/1 var(--font-mono);
	}
	.menu button {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		min-height: 60px;
		padding: 10px var(--pad);
		border-bottom: var(--hairline);
		font: var(--type-control);
		text-align: left;
	}
	.menu span {
		font: var(--type-meta);
		color: var(--text-2);
		text-align: right;
	}
	.menu button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	@media (min-width: 600px) and (max-width: 1023px) {
		.many {
			--head-h: 72px;
		}
	}
	@media (max-width: 599px) {
		.many {
			--head-h: 60px;
		}
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
		.head,
		.run,
		.settle {
			font-size: 13px;
		}
		.counter {
			padding: 0 12px;
		}
		.tabs {
			font-size: 12px;
		}
		.tabs > * {
			flex-direction: column;
			align-items: flex-start;
			justify-content: center;
			gap: 4px;
			min-height: 56px;
			padding: 0 8px 0 12px;
		}
		.many > .body .lab {
			flex-direction: column;
			gap: 4px;
		}
		.wait {
			flex-direction: column;
			font-size: 13px;
		}
		.cells {
			border-top: var(--hairline);
		}
		.cells button:first-child {
			border-left: 0;
		}
		.tx span {
			font-size: 12px;
		}
		.settle .ink {
			min-width: 112px;
		}
		.settle .un {
			padding: 0 10px;
			white-space: normal;
			max-width: 84px;
		}
		.page {
			padding: 24px 16px 28px;
		}
		.page h2 {
			font-size: 22px;
		}
		.page p {
			font-size: 16px;
		}
		.btn {
			width: 100%;
			padding: 0 12px;
			font-size: 14px;
		}
		.menu button {
			flex-direction: column;
			align-items: flex-start;
			justify-content: center;
			gap: 4px;
		}
		.menu span {
			text-align: left;
		}
	}
	@media (pointer: none) and (min-width: 900px) {
		.many {
			--head-h: 56px;
			padding-top: var(--safe-y);
		}
		.top {
			position: static;
			padding: 0 var(--pad);
		}
		.head {
			font-size: 17px;
		}
		.back {
			padding: 0 20px 0 0;
		}
		.counter {
			padding: 0 0 0 20px;
		}
		h1,
		.lab {
			font-size: 15px;
		}
		.body {
			display: flex;
			align-items: flex-start;
			gap: 24px;
			padding: 0 var(--pad);
		}
		main {
			flex: 1;
			min-width: 0;
		}
		.body .lab {
			padding: 18px 0 10px;
		}
		.say {
			padding: 0 0 14px;
			font-size: 17px;
		}
		.rows {
			border-left: var(--hairline);
			border-right: var(--hairline);
		}
		.rail {
			position: sticky;
			top: var(--safe-y);
			flex: none;
			width: 236px;
			margin-top: 18px;
			border: var(--hairline);
			font: 500 17px/1.25 var(--font-mono);
		}
		.cell {
			padding: 10px 14px;
		}
		.cell b {
			display: block;
			font: 500 28px/1.2 var(--font-sans);
		}
		.cell span {
			font: 400 15px/1.3 var(--font-mono);
			color: var(--text-2);
		}
		.rail > .ink {
			width: 100%;
			min-height: 48px;
			padding: 0 14px;
			border-top: var(--hairline);
			text-align: left;
		}
		.rail .tabs {
			flex-direction: column;
			border-top: var(--hairline);
			border-bottom: 0;
			font: inherit;
		}
		.rail .tabs > * {
			flex: none;
			min-height: 48px;
			padding: 6px 14px;
		}
		.rail .tabs > * + * {
			border-left: 0;
			border-top: var(--hairline);
		}
		.rail .long {
			display: none;
		}
		.rail .short {
			display: inline;
		}
		/* Where SETTLE's bar is elsewhere, so on the stack as it is. */
		.hint {
			position: sticky;
			bottom: var(--save-band-h, 0px);
			z-index: 5;
			display: flex;
			align-items: center;
			min-height: calc(44px + var(--safe-y));
			padding: 0 var(--pad) var(--safe-y);
			border-top: var(--hairline);
			background: var(--surface-page);
			font: 500 15px/1.3 var(--font-mono);
			color: var(--text-2);
		}
		.run,
		.wait {
			font-size: 17px;
		}
		.run .tx {
			padding: 8px 14px;
		}
		.tx span,
		.menu span {
			font-size: 15px;
		}
		.menu button {
			flex-direction: column;
			align-items: flex-start;
			justify-content: center;
			gap: 3px;
			padding: 8px 16px;
			font-size: 17px;
		}
		.menu span {
			text-align: left;
		}
		.sheet-head button {
			display: none;
		}
	}
</style>
