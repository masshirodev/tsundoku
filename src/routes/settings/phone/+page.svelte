<script lang="ts">
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import KeepSheet from '$lib/components/chrome/KeepSheet.svelte';
	import { keeping } from '$lib/app/keep.svelte';
	import {
		keepControl,
		keepSweep,
		readKeepList,
		unitCount,
		unkeepEverything,
		unkeepItems,
		type KeepList,
		type KeepListRow
	} from '$lib/app/keep';
	import { kindName } from '$lib/i18n/kinds';
	import { KINDS, type Kind } from '$lib/library/kinds';
	import { bytes, num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import { SvelteSet } from 'svelte/reactivity';
	import { onMount } from 'svelte';

	/**
	 * ON THIS PHONE (doc/OFFLINE.md, "Kept on the phone"; Keep-on-phone board
	 * 3C): everything the app keeps, every computer's, largest first, under
	 * the meter. What is still copying first, with PAUSE ALL; then what is
	 * kept, with SELECT to remove several, and REMOVE READ and REMOVE ALL
	 * pinned at the bottom. Reached from SETTINGS › 09 and LOCAL's FREE SPACE.
	 *
	 * The list is read at once, then again after the computers are asked what
	 * they now hide: the sweep waits on the network, the screen does not.
	 */
	let list = $state<KeepList | null>(null);
	let read = $state(false);

	async function load() {
		list = await readKeepList();
		read = true;
	}

	$effect(() => keeping.follow());
	onMount(() => {
		void load().then(async () => {
			if (!list) return;
			if ((await keepSweep('', true)) > 0) await load();
		});
	});
	// A copy finishing moves rows from COPYING to KEPT: read the list again as the state moves.
	let lastDone = -1;
	$effect(() => {
		const done = keeping.state?.queue.done ?? -1;
		if (done !== lastDone && lastDone !== -1) void load();
		lastDone = done;
	});

	const tablet = $derived(keeping.tablet);
	const meter = $derived(keeping.state ?? list);
	const copying = $derived(list ? list.series.filter((r) => r.queued > r.done) : []);
	const kept = $derived(list ? list.series.filter((r) => r.kept > 0) : []);
	const anyPaused = $derived(copying.some((r) => r.paused));
	const toGo = $derived(copying.reduce((n, r) => n + r.queued - r.done, 0));
	const readN = $derived(kept.reduce((n, r) => n + r.read, 0));

	const keyOf = (r: KeepListRow) => `${r.origin} ${r.id}`;
	let selecting = $state(false);
	const picked = new SvelteSet<string>();
	const pickedRows = $derived(kept.filter((r) => picked.has(keyOf(r))));
	const pickedBytes = $derived(pickedRows.reduce((n, r) => n + r.bytes, 0));

	function toggle(r: KeepListRow) {
		const k = keyOf(r);
		if (picked.has(k)) picked.delete(k);
		else picked.add(k);
	}
	function endSelect() {
		selecting = false;
		picked.clear();
	}

	/** A row may be another computer's, of a kind this build doesn't know: said as stored. */
	const kindWord = (k: string) =>
		KINDS.includes(k as Kind) ? kindName(k as Kind) : k.toUpperCase();
	const metaOf = (r: KeepListRow) =>
		[kindWord(r.kind), unitCount(r.kept, r.unit), bytes(r.bytes)].filter(Boolean).join(' · ');
	const copyLine = (r: KeepListRow) =>
		r.paused
			? m.keep_list_row_paused({ done: num(r.done), items: num(r.queued) })
			: m.keep_list_row_copying({
					done: num(r.done),
					items: num(r.queued),
					doneSize: bytes(r.qDone, { zero: '0 B' }),
					size: bytes(r.qBytes, { zero: '0 B' })
				});
	/** A row opens its series where it is this computer's; another's is opened from SERVERS. */
	const hrefOf = (r: KeepListRow) =>
		typeof location !== 'undefined' && r.origin === location.origin
			? resolve('/series/[id]', { id: String(r.id) })
			: null;

	function pauseAll() {
		keepControl(anyPaused ? 'resume' : 'pause');
		keeping.kick();
		void load();
	}

	let busy = $state(false);
	async function removeRows(rows: KeepListRow[], which: 'all' | 'read') {
		busy = true;
		try {
			for (const r of rows) await unkeepItems(r.id, which, r.origin);
		} finally {
			busy = false;
		}
		keeping.kick();
		await load();
	}
	async function removePicked() {
		await removeRows(pickedRows, 'all');
		endSelect();
	}

	let askAll = $state(false);
	async function removeAll() {
		await unkeepEverything();
		askAll = false;
		keeping.kick();
		await load();
	}

	const title = $derived(tablet ? m.local_on_tablet() : m.local_on_phone());
</script>

<svelte:head><title>{title}</title></svelte:head>

<div class="phone-list">
	<TopBar label={title} inverse={selecting}>
		{#snippet left()}
			{#if selecting}
				<button type="button" class="cell-btn x" aria-label={m.chrome_close()} onclick={endSelect}
					>✕</button
				>
			{:else}
				<a class="back" href={resolve('/settings')} use:backLink={{ back: m.name_back() }}
					><span class="arrow">←</span><span data-back-word>{m.name_settings()}</span></a
				>
			{/if}
		{/snippet}
		{#snippet middle()}
			<h1 class="title">
				{selecting ? m.keep_list_selected({ count: picked.size, n: num(picked.size) }) : title}
			</h1>
		{/snippet}
		{#snippet right()}
			{#if kept.length && !selecting}
				<button type="button" class="cell-btn" data-phone-select onclick={() => (selecting = true)}
					>{m.keep_select()}</button
				>
			{/if}
		{/snippet}
	</TopBar>

	{#if read && !list}
		<p class="empty" data-phone-none>{m.keep_list_no_app()}</p>
	{:else if list && meter}
		{@const share = meter.limit > 0 ? Math.min(1, meter.kept / meter.limit) : 0}
		<div class="meter" data-phone-meter>
			<div class="big">
				<span class="b">{bytes(meter.kept, { zero: '0 B' })}</span>
				<span class="of"
					>{meter.limit > 0
						? m.keep_meter_of({ limit: bytes(meter.limit) })
						: m.keep_meter_of_none()}</span
				>
			</div>
			{#if meter.limit > 0}
				<div class="bar" aria-hidden="true"><span style:width="{share * 100}%"></span></div>
			{/if}
			{#if meter.free >= 0}
				<div class="sub">
					{tablet
						? m.keep_meter_free_tablet({ free: bytes(meter.free, { zero: '0 B' }) })
						: m.keep_meter_free_phone({ free: bytes(meter.free, { zero: '0 B' }) })}
				</div>
			{/if}
			{#if meter.queue.waiting === 'limit'}
				<div class="sub strong">{m.keep_meter_reached()}</div>
			{/if}
		</div>

		{#if copying.length}
			<div class="lab">
				<span>01 — {m.keep_list_copying()}</span>
				<span>{m.keep_list_copying_n({ series: num(copying.length), n: num(toGo) })}</span>
			</div>
			<ul class="rows" data-phone-copying>
				{#each copying as r (keyOf(r))}
					<li class="row">
						<span class="tx">
							<span class="t">{r.title}</span>
							<span class="m">{copyLine(r)}</span>
							<span class="pbar" aria-hidden="true"
								><span style:width="{r.queued ? (r.done / r.queued) * 100 : 0}%"></span></span
							>
						</span>
					</li>
				{/each}
			</ul>
			<div class="acts one">
				<button type="button" data-phone-pause onclick={pauseAll}
					>{anyPaused ? m.keep_resume_all() : m.keep_pause_all()}</button
				>
			</div>
			<p class="note">{m.keep_list_note_phone()}</p>
		{/if}

		{#if kept.length}
			<div class="lab">
				<span>{copying.length ? '02' : '01'} — {m.keep_list_kept()}</span>
				<span>{m.keep_list_kept_n({ series: num(kept.length) })}</span>
			</div>
			<ul class="rows" data-phone-kept>
				{#each kept as r (keyOf(r))}
					{@const href = hrefOf(r)}
					{@const on = picked.has(keyOf(r))}
					<li class="row" class:sel={selecting}>
						{#if selecting}
							<button
								type="button"
								class="pick"
								role="checkbox"
								aria-checked={on}
								data-phone-pick={r.id}
								onclick={() => toggle(r)}
							>
								<span class="box" class:on aria-hidden="true">{on ? '✓' : ''}</span>
								<span class="tx"
									><span class="t">{r.title}</span><span class="m">{metaOf(r)}</span></span
								>
							</button>
						{:else if href}
							<a class="open" {href}>
								<span class="tx"
									><span class="t">{r.title}</span><span class="m">{metaOf(r)}</span></span
								>
								<span class="mark" aria-hidden="true">↓</span>
							</a>
						{:else}
							<span class="open">
								<span class="tx"
									><span class="t">{r.title}</span><span class="m">{metaOf(r)} · {r.server}</span
									></span
								>
								<span class="mark" aria-hidden="true">↓</span>
							</span>
						{/if}
					</li>
				{/each}
			</ul>
		{:else if !copying.length}
			<p class="empty" data-phone-empty>
				{tablet ? m.keep_list_empty_tablet() : m.keep_list_empty_phone()}
			</p>
		{/if}

		{#if kept.length}
			<div class="foot">
				{#if selecting}
					<div class="acts one">
						<button
							type="button"
							class="go"
							data-phone-remove-picked
							disabled={!pickedRows.length || busy}
							onclick={removePicked}
							>{m.keep_remove_n({ n: num(pickedRows.length) })}
							<span class="n">{bytes(pickedBytes)}</span></button
						>
					</div>
				{:else}
					<div class="acts">
						<button
							type="button"
							data-phone-remove-read
							disabled={readN === 0 || busy}
							onclick={() =>
								removeRows(
									kept.filter((r) => r.read > 0),
									'read'
								)}>{m.keep_remove_read()} <span class="n">{num(readN)}</span></button
						>
						<button
							type="button"
							data-phone-remove-all
							disabled={busy}
							onclick={() => (askAll = true)}
							>{m.keep_remove_all()} <span class="n">{bytes(meter.kept)}</span></button
						>
					</div>
				{/if}
			</div>
		{/if}

		<KeepSheet
			open={askAll}
			title={tablet ? m.keep_remove_everything_tablet() : m.keep_remove_everything_phone()}
			lines={[
				{
					t: m.keep_remove_everything_count({
						n: num(kept.length),
						size: bytes(meter.kept, { zero: '0 B' })
					}),
					strong: true
				},
				{ t: m.keep_remove_everything_stays() },
				{ t: m.keep_remove_everything_offline() }
			]}
			right={{ label: m.keep_remove_all(), onclick: removeAll }}
			onclose={() => (askAll = false)}
		/>
	{/if}
</div>

<style>
	.phone-list {
		display: flex;
		flex-direction: column;
		min-height: 100%;
		/* A failed save's stack keeps its own room under the footer that ends the
		   page (doc/WAITING.md, "The stack covers nothing"). */
		padding-bottom: var(--save-band-h, 0px);
	}
	.back,
	.cell-btn {
		display: flex;
		align-items: center;
		gap: 14px;
		height: 100%;
		padding: 0 var(--pad);
		border: 0;
		background: none;
		color: inherit;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		cursor: pointer;
	}
	.back {
		border-right: var(--hairline);
	}
	.cell-btn:not(.x) {
		border-left: var(--hairline);
	}
	.x {
		border-right: var(--hairline);
		font-size: 17px;
	}
	.arrow {
		font-size: 17px;
	}
	.title {
		margin: 0;
		display: flex;
		align-items: center;
		height: 100%;
		padding: 0 16px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.meter {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 24px var(--pad);
		border-bottom: var(--hairline);
	}
	.big {
		display: flex;
		align-items: baseline;
		gap: 12px;
		flex-wrap: wrap;
	}
	.big .b {
		font: 500 28px var(--font-mono);
	}
	.big .of,
	.sub {
		font: 400 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.sub.strong {
		color: var(--text-1);
	}
	.bar,
	.pbar {
		display: block;
		height: 4px;
		background: var(--surface-panel);
	}
	.bar > span,
	.pbar > span {
		display: block;
		height: 100%;
		background: var(--accent);
	}
	.lab {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 20px var(--pad) 12px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.rows {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: var(--hairline);
	}
	.row {
		border-bottom: var(--hairline);
	}
	.row > .tx {
		padding: 14px var(--pad);
	}
	.open,
	.pick {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		min-height: 64px;
		padding: 0 0 0 var(--pad);
		border: 0;
		background: none;
		color: var(--text-1);
		text-align: left;
		text-decoration: none;
		cursor: pointer;
	}
	span.open {
		cursor: default;
	}
	.pick {
		padding-left: 14px;
	}
	.tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.t {
		font: 400 15px var(--font-sans);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.m {
		font: 400 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.mark {
		display: flex;
		align-items: center;
		justify-content: center;
		align-self: stretch;
		width: 56px;
		border-left: var(--hairline);
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
	}
	.box {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border: var(--hairline);
		font: 500 14px var(--font-mono);
	}
	.box.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.acts {
		display: grid;
		grid-template-columns: 1fr 1fr;
		border-bottom: var(--hairline);
	}
	.acts.one {
		grid-template-columns: 1fr;
	}
	.acts button {
		height: 64px;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.acts button + button {
		border-left: var(--hairline);
	}
	.acts button.go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.acts button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.acts .n {
		margin-left: 8px;
		color: inherit;
		opacity: 0.7;
	}
	/* On a failed save's stack, not under it. */
	.foot {
		position: sticky;
		bottom: var(--save-band-h, 0px);
		margin-top: auto;
		border-top: var(--hairline);
		background: var(--surface-page);
	}
	.note,
	.empty {
		margin: 0;
		padding: 16px var(--pad);
		font: 400 12px/1.5 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.empty {
		font: 400 15px/1.5 var(--font-sans);
		letter-spacing: 0;
		padding-top: 32px;
	}
</style>
