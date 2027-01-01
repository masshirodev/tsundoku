<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { longpress } from '$lib/actions/longpress';
	import { kindFacts } from '$lib/library/kinds';
	import { enhance } from '$app/forms';
	import { downloadStatus, roomWords, rowAction, type DownloadState } from '$lib/library/downloads';
	import { withLive } from '$lib/downloads-live.svelte';
	import OtherForms from './OtherForms.svelte';
	import type { GroupOther, OtherFormRow } from './other-forms.server';
	import { offline } from '$lib/offline.svelte';
	import type { KeptMark } from '$lib/app/keep-row';
	import { coverPlaceholder, type BookChoice } from '$lib/library/cover';
	import { volumeCoverSrc } from '$lib/library/links';
	import {
		currentEntry,
		entryAtFraction,
		entryStatus,
		entryTitle,
		findByNumber,
		formatNumber,
		chaptersOf,
		listRows,
		railTicks,
		rowsUnderHead,
		volumeCached,
		volumeMeta,
		volumeOf,
		volumeTicks,
		type SeriesEntry,
		type SeriesPage
	} from '$lib/library/series';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';

	/**
	 * The chapter list in reading order, with the fold, the scrub rail and #.
	 *
	 * Rows are a fixed height (60px, 52px on a phone), which is what lets the
	 * rail map a fraction straight to a row without measuring anything.
	 */
	let {
		series,
		own = {},
		selecting,
		selected,
		cached,
		kept = null,
		sizes = null,
		descending = $bindable(false),
		onrow,
		onselect,
		onlong,
		onclose,
		downloads = null,
		canDownload = false,
		readOnline = false,
		notYet = [],
		otherForms = null,
		ongroup
	}: {
		series: SeriesPage;
		/** The volumes' own covers where one was chosen, by the entry that holds it. */
		own?: Record<number, BookChoice>;
		/** The same work's other forms: a folded line under the list. */
		otherForms?: OtherFormRow[] | null;
		ongroup?: GroupOther;
		selecting: boolean;
		selected: Set<number>;
		/** Entry ids cached on the device. */
		cached: Set<number>;
		/**
		 * Entries kept on the phone, or on their way (doc/OFFLINE.md, "Kept on
		 * the phone"): the ↓ cell's mark and the words the status adds. Null
		 * outside the phone app.
		 */
		kept?: Map<number, KeptMark> | null;
		/** While selecting in the phone app: what keeping each entry not yet kept would take. */
		sizes?: Map<number, string> | null;
		descending?: boolean;
		onrow: (entry: SeriesEntry) => void;
		onselect: () => void;
		/** A long press on a row: mark it and everything before it read. */
		onlong?: (entry: SeriesEntry) => void;
		/**
		 * The text reader's CONTENTS sheet: the same list, headed CONTENTS with
		 * a ✕ instead of SELECT, and no # or rail below 60 entries, where
		 * they'd only get in the way.
		 */
		onclose?: () => void;
		/** Each chapter's place in downloading (doc/DOWNLOADS.md); null where downloading has no say. */
		downloads?: Map<number, DownloadState> | null;
		/**
		 * Whether a tap on a row with no file queues it (or retries it, if it
		 * failed): the engine answering, and the device online.
		 */
		canDownload?: boolean;
		/**
		 * A source serves the series (doc/READING-ONLINE.md, "Manga online"):
		 * a tap on a chapter with no file reads it online, and downloading moves to
		 * a ↓ cell of its own at the end of the row.
		 */
		readOnline?: boolean;
		/**
		 * A server's books in no format tsundoku reads yet (doc/OPDS.md, "In the
		 * library"): listed, saying NOT READ YET in ink, and opening nothing.
		 */
		notYet?: number[];
	} = $props();

	const sheet = $derived(onclose !== undefined);
	const tools = $derived(!sheet || series.entries.length >= 60);

	let expanded = $state(false);
	const rows = $derived(listRows(series.entries, { descending, expanded }));
	const ticks = $derived(railTicks(series.entries));
	const novel = $derived(kindFacts(series.kind).medium === 'text');
	const first = $derived(series.entries[0]?.number ?? 1);
	const last = $derived(series.entries[series.entries.length - 1]?.number ?? 1);
	const span = $derived(Math.max(1, last - first));
	const readUpTo = $derived.by(() => {
		let n = first;
		for (const e of series.entries) if (e.readAt !== null) n = e.number;
		return series.entries.some((e) => e.readAt !== null) ? n : first - 1;
	});
	const current = $derived(currentEntry(series.entries));

	const fractionOf = (n: number) => (n - first) / span;

	// ---- jumping --------------------------------------------------------------

	let flash = $state<number | null>(null);

	async function jumpTo(entry: SeriesEntry, flashIt = false) {
		const folded = rows.some(
			(r) => r.type === 'fold' && entry.number >= r.from && entry.number <= r.to
		);
		if (folded) {
			expanded = true;
			await tick();
		}
		const row = document.getElementById(`entry-${entry.id}`);
		if (row) scrollToRow(row);
		if (flashIt) {
			flash = entry.id;
			setTimeout(() => (flash = null), 1200);
		}
	}

	// In the reader's CONTENTS sheet the list opens on the chapter being read.
	onMount(() => {
		if (sheet && current) void jumpTo(current);
	});

	let jumping = $state(false);
	let jumpValue = $state('');
	let jumpInput = $state<HTMLInputElement | null>(null);

	async function openJump() {
		jumping = true;
		jumpValue = '';
		await tick();
		jumpInput?.focus();
	}

	function submitJump(e: SubmitEvent) {
		e.preventDefault();
		const target = findByNumber(series.entries, Number(jumpValue));
		jumping = false;
		if (target) void jumpTo(target, true);
	}

	// ---- the rail ---------------------------------------------------------------

	let track = $state<HTMLElement | null>(null);
	let dragging = $state<SeriesEntry | null>(null);

	function entryAt(clientY: number): SeriesEntry | null {
		if (!track) return null;
		const box = track.getBoundingClientRect();
		return entryAtFraction(series.entries, (clientY - box.top) / box.height);
	}

	function railDown(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		railMove(e);
	}

	function railMove(e: PointerEvent) {
		if (e.type === 'pointermove' && !(e.buttons & 1) && e.pointerType === 'mouse') return;
		const target = entryAt(e.clientY);
		if (!target || target.id === dragging?.id) return;
		dragging = target;
		void jumpTo(target);
	}

	function railUp() {
		dragging = null;
	}

	function railKey(e: KeyboardEvent) {
		const at = dragging ?? current ?? series.entries[0];
		const i = series.entries.indexOf(at);
		const step =
			e.key === 'PageDown'
				? 10
				: e.key === 'PageUp'
					? -10
					: e.key === 'ArrowDown'
						? 1
						: e.key === 'ArrowUp'
							? -1
							: 0;
		const home = e.key === 'Home' ? 0 : e.key === 'End' ? series.entries.length - 1 : null;
		if (step === 0 && home === null) return;
		e.preventDefault();
		const next = series.entries[home ?? Math.min(series.entries.length - 1, Math.max(0, i + step))];
		void jumpTo(next);
		dragging = next;
		setTimeout(() => (dragging = null), 600);
	}

	const thumb = $derived(dragging ?? current);
	/** The volume ticks: a ruler, so it needs the track's own height. */
	let railHeight = $state(0);
	$effect(() => {
		const el = track;
		if (!el) return;
		railHeight = el.clientHeight;
		const ro = new ResizeObserver(() => (railHeight = el.clientHeight));
		ro.observe(el);
		return () => ro.disconnect();
	});
	const volumeRail = $derived(volumeTicks(series.entries, railHeight));
	const thumbVolume = $derived(thumb ? volumeOf(series.entries, thumb) : null);
	const draggingVolume = $derived(dragging ? volumeOf(series.entries, dragging) : null);
	/** The rows that sit under a volume's head: arriving on one shows it. */
	const underHead = $derived(rowsUnderHead(rows));
	/** The list's own sticky bar, which an arriving head must be shown under. */
	let headBar = $state<HTMLElement>();

	/**
	 * Arriving on the row under a volume's head shows that head. The
	 * focus layer's reveal puts the row just below the list's sticky bar, which
	 * leaves the head above it, wholly hidden -- `scrollIntoView` honours a
	 * scroll margin only when the row is off the viewport, and a row under a bar
	 * is on it. So after that reveal, scroll by however far the head's top sits
	 * above the bar's bottom. A pointer's tap focuses the row too and must move
	 * nothing: only `:focus-visible` (a pad's or a keyboard's focus) may.
	 */
	function showHeadUnder(event: FocusEvent) {
		const target = event.target;
		if (!(target instanceof HTMLElement) || !target.matches(':focus-visible')) return;
		const row = target.closest<HTMLElement>('li.under-head');
		if (!row || !headBar) return;
		// After the layer's own reveal, which runs synchronously after focus.
		queueMicrotask(() => {
			if (!row.isConnected) return;
			let head = row.previousElementSibling;
			while (head && !head.classList.contains('volume')) head = head.previousElementSibling;
			if (!head) return;
			const bar = headBar?.getBoundingClientRect();
			const top = head.getBoundingClientRect().top;
			if (!bar || top >= bar.bottom) return;
			const by = top - bar.bottom;
			const scroller = scrollerOf(row);
			(scroller ?? window).scrollBy({ top: by, behavior: 'instant' });
		});
	}

	/**
	 * The row at the top of its own scroller, clear of the list's sticky head
	 * (its `scroll-margin-top`), and nothing else moved. `scrollIntoView`
	 * scrolls every ancestor that can bring the row into view, and the text
	 * reader's CONTENTS mounts below the screen and rises: that scrolled the
	 * reader's root under the sheet too, fixed and overflow hidden as it is,
	 * and the page visibly moved while the sheet came up. Both rects carry the
	 * sheet's translate as it rises, so their difference is the row's place in
	 * its list throughout.
	 */
	function scrollToRow(row: HTMLElement) {
		const margin = parseFloat(getComputedStyle(row).scrollMarginTop) || 0;
		const top = row.getBoundingClientRect().top - margin;
		const scroller = scrollerOf(row);
		if (!scroller) {
			window.scrollBy({ top, behavior: 'instant' });
			return;
		}
		const edge = scroller.getBoundingClientRect().top + scroller.clientTop;
		scroller.scrollBy({ top: top - edge, behavior: 'instant' });
	}

	/** What moves a row vertically: its nearest scroller, else the page. */
	function scrollerOf(el: HTMLElement): HTMLElement | null {
		for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
			const overflow = getComputedStyle(n).overflowY;
			if (overflow === 'auto' || overflow === 'scroll') return n;
		}
		return null;
	}

	/** `entryStatus`' words are series.ts' English; the few that are words are drawn in the reader's language. */
	const STATUS: Record<string, () => string> = {
		READ: m.series_list_read,
		'NO FILE': m.series_list_no_file,
		'NOT DOWNLOADED': m.series_list_not_downloaded
	};
	const statusWords = (said: string) => STATUS[said]?.() ?? said;

	/** The head's count: entries and how many are read, or entries and chapters when matter is among them. */
	function listWords(entries: SeriesEntry[]): string {
		const chapters = chaptersOf(entries);
		if (chapters.length < entries.length)
			return m.series_list_count_entries({
				n: num(entries.length),
				chapters: num(chapters.length)
			});
		const read = chapters.filter((e) => e.readAt !== null).length;
		return m.series_list_count({ n: num(entries.length), read: num(read) });
	}

	/** The words a kept entry's status adds: · KEPT, · COPYING, · WAITING, or why it didn't copy. */
	function keepWords(id: number): string {
		const k = kept?.get(id);
		if (k?.words) return ` · ${k.words}`;
		const size = selecting ? sizes?.get(id) : undefined;
		return size ? ` · ${size}` : '';
	}
</script>

<!-- The row's ↓ cell (Keep-on-phone Calls 00): kept is ↓ on an accent
     square, copying its percent, waiting ·, failed ✕; cached stays the plain ↓. -->
{#snippet keepCell(id: number, cls: string)}
	{@const k = kept?.get(id)}
	<span class={cls} aria-hidden="true"
		>{#if k}<span class="keep-mark" class:kept={k.mark === 'kept'} class:pct={k.mark === 'pct'}
				>{k.cell}</span
			>{:else}{cached.has(id) ? '↓' : ''}{/if}</span
	>
{/snippet}

<!-- The row that is the button ("The row is the button"): a form post, so it works without script. -->
{#if canDownload}<form
		id="dl-rows"
		method="POST"
		action="?/download"
		use:enhance
		hidden
	></form>{/if}

<section
	class="list"
	aria-label={novel ? m.series_list_label_contents() : m.series_list_label_chapters()}
>
	<div class="head" bind:this={headBar}>
		{#if jumping}
			<form class="jump" onsubmit={submitJump}>
				<label for="jump-to">{m.series_list_go_to()}</label>
				<input
					id="jump-to"
					bind:this={jumpInput}
					bind:value={jumpValue}
					inputmode="decimal"
					autocomplete="off"
					onblur={() => (jumping = false)}
					onkeydown={(e) => e.key === 'Escape' && (jumping = false)}
				/>
			</form>
		{:else}
			<div class="title">
				<span
					>{sheet ? '' : '01 — '}{novel ? m.series_list_contents() : m.series_list_chapters()}</span
				>
				<span class="long">{listWords(series.entries)}</span>
				<span class="short">{num(series.entries.length)}</span>
			</div>
			{#if !selecting && tools}
				<button
					type="button"
					class="tool"
					onclick={openJump}
					aria-label={m.series_list_go_to_label()}>#</button
				>
				<button type="button" class="tool sort" onclick={() => (descending = !descending)}>
					{descending
						? `${formatNumber(last)} → ${formatNumber(first)}`
						: `${formatNumber(first)} → ${formatNumber(last)}`}
				</button>
			{/if}
			{#if sheet}
				<button
					type="button"
					class="tool close"
					onclick={onclose}
					aria-label={m.series_list_close()}>✕</button
				>
			{:else if !selecting}
				<button type="button" class="tool" onclick={onselect}>{m.series_list_select()}</button>
			{/if}
		{/if}
	</div>

	<div class="body" class:with-rail={!selecting && series.entries.length > 1 && tools}>
		<ol class="rows" onfocusin={showHeadUnder}>
			{#each rows as row (row.type === 'fold' ? 'fold' : row.type === 'entry' ? row.entry.id : row.key)}
				{#if row.type === 'section'}
					<!-- A book's front and back matter, listed apart (doc/TEXT-READER.md). -->
					<li class="section"><span>{row.label}</span><span>{row.detail}</span></li>
				{:else if row.type === 'volume'}
					<!-- A volume's head: its cover, its number and state, its title
					     and its chapters. Not a button and not a focus stop: the rows under
					     it are what a D-pad walks. -->
					<li class="volume {row.state}" aria-label="{row.label} {row.title}">
						<span class="vcover" style:background={coverPlaceholder(series.hue)}>
							<!-- A coverless volume draws the series' stripes with its number on
							     them; an image, when the EPUB has one, covers it. -->
							<span class="vnum"><span>{row.number}</span></span>
							{#if !offline.online && volumeCached(row.entries, cached)}
								<span class="vd" aria-label={m.series_list_cached()}>↓</span>
							{/if}
							{#if row.available && row.entry > 0}
								<img
									src={volumeCoverSrc(
										row.entry,
										row.entries.map((id) => own[id]).find(Boolean) ?? null
									)}
									alt=""
									loading="lazy"
									decoding="async"
									onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
								/>
							{/if}
						</span>
						<span class="vtx">
							<span class="vk">
								<span>{row.label}</span>
								<span class="vst"
									>{row.state === 'read'
										? m.series_list_vol_read()
										: row.state === 'reading'
											? m.series_list_vol_reading()
											: ''}</span
								>
							</span>
							<span class="vt">{row.title}</span>
							<span class="vm">{volumeMeta(row)}</span>
							{#if row.progress !== null}
								<span class="vpb"><i style:width="{row.progress * 100}%"></i></span>
							{/if}
						</span>
					</li>
				{:else if row.type === 'fold'}
					<li class="fold" class:under-head={underHead.has('fold')}>
						<!-- The stripes are a stylesheet picture: the hover tint must not replace them (doc/MOTION.md). -->
						<button type="button" data-picture onclick={() => (expanded = true)}>
							<span>↑ {formatNumber(row.from)} – {formatNumber(row.to)}</span>
							<span class="long">{m.series_list_fold({ count: row.count, n: num(row.count) })}</span
							>
							<span class="short">{m.series_list_fold_short()}</span>
						</button>
					</li>
				{:else}
					{@const e = row.entry}
					{@const on = selected.has(e.id)}
					{@const dl = withLive(downloads?.get(e.id))}
					{@const room = dl?.kind === 'queued' && dl.room ? roomWords(dl.room) : null}
					<!-- A server's book in a format not read here yet: nothing to read or fetch. -->
					{@const later = !e.available && notYet.includes(e.id)}
					{@const act = !selecting && canDownload && !e.available && !later ? rowAction(dl) : null}
					{@const online = readOnline && !e.available && !later}
					<!-- Offline, a chapter read online can't open: ○ ONLINE ONLY. -->
					{@const opens = selecting || e.available || (online && offline.online)}
					<!-- Read online, the row reads and the ↓ cell downloads; otherwise a tap on a
					     row with no file queues it, as it always has. -->
					{@const rowQueues = !readOnline && !!act}
					<li
						id="entry-{e.id}"
						class="entry {row.state} {dl ? `dl-${dl.kind}` : ''}"
						class:under-head={underHead.has(String(e.id))}
						class:missing={!e.available && !(online && offline.online) && !later}
						class:not-yet={later}
						class:online-only={online && !offline.online}
						class:matter={!!e.matter}
						class:selected={selecting && on}
						class:flash={flash === e.id}
					>
						<button
							type={rowQueues ? 'submit' : 'button'}
							form={rowQueues ? 'dl-rows' : undefined}
							name={rowQueues ? 'entry' : undefined}
							value={rowQueues ? String(e.id) : undefined}
							aria-label={rowQueues && act === 'queue'
								? m.series_list_download_label({ title: entryTitle(e, series.kind) })
								: rowQueues && act === 'retry'
									? m.series_list_retry_label({ title: entryTitle(e, series.kind) })
									: undefined}
							class="entry-btn"
							aria-disabled={!opens && !rowQueues}
							aria-pressed={selecting ? on : undefined}
							data-focus-mark="in"
							data-focus-id={`entry-${e.id}`}
							use:longpress={() => !selecting && onlong?.(e)}
							onclick={() => opens && onrow(e)}
						>
							{#if selecting}
								<span class="check" aria-hidden="true"
									><span class="box" class:on>{on ? '✓' : ''}</span></span
								>
							{/if}
							{#if !novel}<span class="num">{formatNumber(e.number)}</span>{/if}
							<span class="text">
								<span class="t">{entryTitle(e, series.kind)}</span>
								{#if row.state === 'progress'}
									{@const p =
										e.pageCount > 0 && e.lastPosition !== null
											? ((e.lastPosition + 1) / e.pageCount) * 100
											: 0}
									<span class="bar"><span style:width="{p}%"></span></span>
								{:else if dl?.kind === 'downloading'}
									<!-- In ink: accent stays reading's. -->
									<span class="bar ink"><span style:width="{dl.fraction * 100}%"></span></span>
								{/if}
							</span>
							<span class="status">
								{#if e.originSource}
									<!-- A chapter kept from the source the series left (doc/MOVE.md). -->
									<span class="src">{e.originSource.toUpperCase()}</span>
								{:else if later}
									<span class="long">{m.opds_not_read_yet()}</span>
									<span class="short">{m.opds_not_read_yet()}</span>
								{:else if room}
									<!-- Waiting for room: its words follow the row's width (the .room-* rules). -->
									<span class="room-long">{room.long}{keepWords(e.id)}</span>
									<span class="room-mid">{room.mid}</span>
									<span class="room-none">{room.none}</span>
								{:else}
									<span class="long"
										>{downloadStatus(dl) ??
											(online && row.state !== 'read'
												? offline.online
													? m.series_list_online()
													: m.series_list_online_only()
												: statusWords(entryStatus(e, row.state, series.kind)))}{keepWords(
											e.id
										)}</span
									>
									<span class="short"
										>{downloadStatus(dl, true) ??
											(online && row.state !== 'read'
												? offline.online
													? m.series_list_online()
													: m.series_list_online_only_short()
												: statusWords(entryStatus(e, row.state, series.kind, true)))}</span
									>
								{/if}
							</span>
							{#if !novel && !readOnline}{@render keepCell(e.id, 'cache')}{/if}
						</button>
						{#if readOnline}
							<!-- The ↓ cell: downloading's own target; empty on a row
							     with a file, so the column stays straight. -->
							{#if act}
								<button
									type="submit"
									form="dl-rows"
									name="entry"
									value={String(e.id)}
									class="dl-cell"
									aria-label={act === 'retry'
										? m.series_list_retry_label({ title: entryTitle(e, series.kind) })
										: m.series_list_download_label({ title: entryTitle(e, series.kind) })}
									>{act === 'retry' ? m.series_list_retry() : '↓'}</button
								>
							{:else}
								{#if kept?.get(e.id)}
									{@render keepCell(e.id, 'dl-cell empty')}
								{:else}
									<span class="dl-cell empty" aria-hidden="true"
										>{e.available && cached.has(e.id) && !offline.online ? '↓' : ''}</span
									>
								{/if}
							{/if}
						{/if}
					</li>
				{/if}
			{/each}
		</ol>

		{#if !selecting && series.entries.length > 1 && tools}
			<div class="rail">
				<div
					class="track"
					bind:this={track}
					role="slider"
					tabindex="0"
					data-focus-off
					aria-label={m.series_list_scrub({ n: num(series.entries.length) })}
					aria-valuemin={first}
					aria-valuemax={last}
					aria-valuenow={thumb?.number ?? first}
					onpointerdown={railDown}
					onpointermove={railMove}
					onpointerup={railUp}
					onpointercancel={railUp}
					onkeydown={railKey}
				>
					<div class="read-mark" style:height="{Math.max(0, fractionOf(readUpTo)) * 100}%"></div>
					{#if volumeRail.length > 1}
						<!-- One tick per volume: a hairline at its first entry,
						     its label in ink while the thumb is inside it. -->
						{#each volumeRail as t (t.label)}
							<div
								class="tick vol"
								class:on={thumbVolume === t.number}
								style:top="{t.fraction * 100}%"
							>
								{#if t.labelShown}<span>{t.label}</span>{/if}
							</div>
						{/each}
					{:else}
						{#each ticks as t (t.label)}
							<div class="tick" style:top="{t.fraction * 100}%">{t.label}</div>
						{/each}
					{/if}
					{#if thumb}
						<div
							class="thumb"
							class:drag={dragging !== null}
							style:top="{fractionOf(thumb.number) * 100}%"
						>
							{formatNumber(thumb.number)}
						</div>
					{/if}
				</div>
				{#if dragging}
					<div class="bubble" style:top="{fractionOf(dragging.number) * 100}%" aria-live="polite">
						<div class="b-label">
							{(draggingVolume ? m.series_list_dragging_vol : m.series_list_dragging)({
								vol: String(draggingVolume),
								state: dragging.readAt !== null ? m.series_list_read() : m.series_list_unread()
							})}
						</div>
						<div class="b-num">{formatNumber(dragging.number)}</div>
						<div class="b-title">{entryTitle(dragging, series.kind)}</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>
	<!-- Outside the rows: the rail reads a fraction of those, and these are not chapters. -->
	{#if otherForms}<ol class="forms">
			<OtherForms rows={otherForms} seriesId={series.id} {ongroup} />
		</ol>{/if}
</section>

<style>
	.list {
		--row-h: 60px;
		--num-w: 80px;
		--rail-w: 56px;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	@media (max-width: 599px) {
		.list {
			--row-h: 52px;
			--num-w: 60px;
			--rail-w: 44px;
		}
	}
	.head {
		position: sticky;
		top: var(--list-top, 0);
		z-index: 3;
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 52px;
		border-bottom: var(--hairline);
		background: var(--surface-page);
	}
	.title {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
		white-space: nowrap;
		overflow: hidden;
	}
	.tool {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	@media (min-width: 1024px) {
		.tool {
			padding: 0 18px;
		}
	}
	/* The phone has no room for the sort label; # and SELECT stay. */
	@media (max-width: 599px) {
		.tool.sort {
			display: none;
		}
		.tool {
			padding: 0 14px;
		}
	}
	.tool:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.jump {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 var(--pad);
		border-bottom: var(--rule-strong);
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.jump input {
		flex: 1;
		min-width: 0;
		background: transparent;
		border: 0;
		outline: none;
		color: var(--text-1);
		caret-color: var(--accent);
		font: 500 18px var(--font-mono);
	}

	.body {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}
	.body.with-rail {
		grid-template-columns: minmax(0, 1fr) var(--rail-w);
	}
	.forms {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.rows {
		list-style: none;
		margin: 0;
		padding: 0;
		min-width: 0;
	}
	/* Known from the backup, no file on disk: listed, not readable. */
	.entry.missing:not(.read) .t {
		color: var(--text-2);
	}
	.fold button,
	.entry-btn {
		width: 100%;
		height: var(--row-h);
		display: flex;
		align-items: stretch;
		border: 0;
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		padding: 0;
		text-align: left;
		font: inherit;
	}
	.entry {
		scroll-margin-top: calc(var(--list-top, 0px) + 52px);
		/* A row is a container, so a room-waiting row's words follow the room
		   the row has (the .room-* rules). It holds nothing positioned, so the
		   containment changes nothing else. */
		container-type: inline-size;
	}
	.entry-btn[aria-disabled='true'] {
		cursor: default;
		color: inherit;
	}
	.entry-btn:not([aria-disabled='true']) {
		cursor: pointer;
	}
	.section {
		display: flex;
		justify-content: space-between;
		padding: 16px var(--pad) 8px;
		border-bottom: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	/* A volume's head: its cover at 2:2.9, its
	   number and state, its title verbatim, then its chapters. One fixed height,
	   so the list stays a column of known sizes; the read volume's title drops
	   to text-2 as a read row's does, and its 3px bar is the chapters read. */
	.volume {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 16px;
		height: 104px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-page);
	}
	.vcover {
		position: relative;
		flex-shrink: 0;
		width: 52px;
		aspect-ratio: 2 / 2.9;
		overflow: hidden;
	}
	.vcover img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.vd {
		position: absolute;
		z-index: 1;
		right: 0;
		bottom: 0;
		padding: 2px 4px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 12px/1 var(--font-mono);
	}
	.vnum {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.vnum > span {
		min-width: 26px;
		height: 26px;
		padding: 0 4px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-page);
		color: var(--text-1);
		font: 500 15px var(--font-mono);
	}
	.vtx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.vk {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		white-space: nowrap;
	}
	.vst {
		letter-spacing: 0.04em;
	}
	.volume.reading .vst {
		color: var(--accent);
	}
	.vt {
		font: 500 17px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.volume.read .vt {
		color: var(--text-2);
	}
	.vm {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.vpb {
		height: 3px;
		background: var(--line-1);
	}
	.vpb > i {
		display: block;
		height: 3px;
		background: var(--accent);
	}
	@media (max-width: 599px) {
		.volume {
			height: 82px;
			gap: 12px;
		}
		.vcover {
			width: 40px;
		}
		.vnum > span {
			min-width: 22px;
			height: 22px;
			font-size: 13px;
		}
		.vtx {
			gap: 5px;
		}
		.vk,
		.vm {
			font-size: 12px;
		}
		.vt {
			font-size: 16px;
		}
	}
	/* A volume's head is not a focus stop: arriving on the row under it shows
	   the head from the list itself (`showHeadUnder`), so no scroll
	   margin is set here -- nothing would honour one. */
	/* Front and back matter: reachable, but not read as chapters. */
	.entry.matter .entry-btn {
		height: 44px;
		font-size: 14px;
		color: var(--text-2);
	}
	.fold button {
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
		background: repeating-linear-gradient(
			135deg,
			var(--surface-panel) 0 6px,
			var(--surface-page) 6px 12px
		);
		cursor: pointer;
	}
	.short {
		display: none;
	}
	@media (max-width: 599px) {
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
	}
	/* A row waiting for room, by the row's own width and not the screen's:
	   beside the series panel (a desktop's 440 px with its 248 px sidebar, the
	   TV's 352 px) the list is narrower than a phone's. From 600 px a row's
	   number, paddings and ↓ cell take 184 px of it (the scrub rail is beside
	   the row, not in it); each form is kept while it leaves the title 100 px
	   in Portuguese, the wider: the long words (216 px) down to a 500 px row,
	   NO ROOM · 1,2 GB (152) down to 436, NO ROOM below. Below 600 px NO ROOM
	   alone, the ↓ cell beside it (doc/DOWNLOADS.md, "The series screen"). */
	.room-mid,
	.room-none {
		display: none;
	}
	@media (min-width: 600px) {
		@container (max-width: 499px) {
			.room-long {
				display: none;
			}
			.room-mid {
				display: inline;
			}
		}
		@container (max-width: 435px) {
			.room-mid {
				display: none;
			}
			.room-none {
				display: inline;
			}
		}
	}
	@media (max-width: 599px) {
		.room-long,
		.room-mid {
			display: none;
		}
		.room-none {
			display: inline;
		}
	}
	.entry.progress .entry-btn {
		background: var(--surface-panel);
	}
	.entry.selected .entry-btn {
		background: var(--accent-select);
	}
	.entry.flash .entry-btn {
		box-shadow: inset 3px 0 0 var(--accent);
	}
	.check {
		width: 60px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.box {
		width: 24px;
		height: 24px;
		border: 1.5px solid var(--line-2);
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px var(--font-mono);
		color: var(--on-accent);
	}
	.box.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	.num {
		width: var(--num-w);
		flex-shrink: 0;
		padding-left: var(--pad);
		display: flex;
		align-items: center;
		/* A long number is cut, never drawn over the title. */
		overflow: hidden;
		white-space: nowrap;
		padding-right: 8px;
		box-sizing: border-box;
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}
	.list:has(.check) .num {
		padding-left: 0;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 7px;
		padding-right: 12px;
	}
	.list:not(:has(.num)) .text {
		padding-left: var(--pad);
	}
	.t {
		font: 400 16px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.entry.read .t {
		color: var(--text-2);
	}
	.entry.progress .t {
		font-weight: 500;
	}
	.bar {
		height: 2px;
		background: var(--line-1);
	}
	.bar > span {
		display: block;
		height: 2px;
		background: var(--accent);
	}
	.status {
		display: flex;
		align-items: center;
		padding: 0 10px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
	}
	.entry.progress .status {
		color: var(--accent);
	}
	/* NOT READ YET in ink, as the server's own page says it: listed, never missing. */
	.entry.not-yet .status {
		color: var(--text-1);
	}
	/* A chapter kept from the source the series left (doc/MOVE.md; the design's
	   22px `.src` cell), its own box in the status column. */
	.src {
		display: inline-flex;
		align-items: center;
		height: 22px;
		max-width: 160px;
		padding: 0 7px;
		overflow: hidden;
		border: 1px solid var(--line-2);
		color: var(--text-2);
		font: 500 11px var(--font-mono);
		letter-spacing: 0.06em;
		text-overflow: ellipsis;
	}
	/* Downloading: under way in ink, and FAILED the only
	   row in full ink at 500 with a 3px ink rule -- the # jump's flash, in ink. */
	.entry.dl-queued .status,
	.entry.dl-downloading .status,
	.entry.dl-failed .status {
		color: var(--text-1);
	}
	.entry.dl-failed .entry-btn {
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.bar.ink > span {
		background: var(--text-1);
	}
	/* The ↓ cell: 72px, 56px on the phone, over the 44px minimum. */
	.entry:has(.dl-cell) {
		display: flex;
	}
	.entry:has(.dl-cell) .entry-btn {
		flex: 1;
		min-width: 0;
	}
	.dl-cell {
		width: 72px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.dl-cell.empty {
		color: var(--text-2);
		cursor: default;
	}
	@media (max-width: 599px) {
		.dl-cell {
			width: 56px;
		}
	}
	/* Offline, a chapter read online dims and stays closed. */
	.entry.online-only .entry-btn,
	.entry.online-only .dl-cell {
		opacity: 0.35;
	}
	.keep-mark {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 22px;
		height: 22px;
		color: var(--text-1);
	}
	/* Kept: ↓ on the accent, "yours, and you chose it"; it differs from
	   the cache's plain ↓ in lightness as well as colour. */
	.keep-mark.kept {
		background: var(--accent);
		color: var(--on-accent);
	}
	.keep-mark.pct {
		font-size: 11px;
	}
	.cache {
		width: 40px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}

	/* ---- the rail ---- */
	.rail {
		position: sticky;
		top: calc(var(--list-top, 0px) + 52px);
		align-self: start;
		height: var(--rail-h, calc(100dvh - var(--list-top, 0px) - 52px - var(--banner-h, 0px)));
		border-left: var(--hairline);
		background: var(--surface-page);
	}
	.track {
		position: absolute;
		inset: 20px 0;
		touch-action: none;
		cursor: ns-resize;
		outline: none;
	}
	.track:focus-visible {
		box-shadow: inset 0 0 0 1px var(--text-1);
	}
	/* Not `.read`: that is also an entry's state class, and a shared name once
	   pulled every read row to the top of the list. */
	.read-mark {
		position: absolute;
		left: 0;
		top: 0;
		width: 3px;
		background: var(--accent);
	}
	.tick {
		position: absolute;
		left: 0;
		right: 0;
		transform: translateY(-50%);
		display: flex;
		justify-content: flex-end;
		padding-right: 8px;
		font: 400 11px var(--font-mono);
		color: var(--text-2);
		pointer-events: none;
	}
	/* A volume's tick: the hairline everywhere, the label at the
	   right; a label that would crowd its neighbour is dropped, the line stays. */
	.tick.vol {
		transform: none;
		height: 0;
		padding: 0;
		border-top: 1px solid var(--line-2);
	}
	.tick.vol > span {
		position: absolute;
		right: 8px;
		top: 3px;
		font: 500 11px/1 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.tick.vol.on > span {
		color: var(--text-1);
	}
	@media (max-width: 599px) {
		.tick.vol > span {
			right: 6px;
			font-size: 10px;
		}
	}
	.thumb {
		position: absolute;
		left: -1px;
		right: 0;
		transform: translateY(-50%);
		height: 32px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-page);
		color: var(--accent);
		border: 1px solid var(--accent);
		font: 500 12px var(--font-mono);
		pointer-events: none;
	}
	.thumb.drag {
		background: var(--surface-inverse);
		color: var(--text-inverse);
		border-color: var(--surface-inverse);
	}
	.bubble {
		position: absolute;
		right: calc(var(--rail-w) + 16px);
		margin-top: 20px;
		transform: translateY(-50%);
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 18px 22px;
		min-width: 220px;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		pointer-events: none;
		z-index: 4;
	}
	.b-label {
		font: 500 12px var(--font-mono);
		letter-spacing: var(--tracking-label);
		opacity: 0.7;
	}
	.b-num {
		font: 500 36px var(--font-mono);
	}
	.b-title {
		font: 400 14px var(--font-sans);
	}
	/* ---- the TV ----------------------------------------- */
	@media (pointer: none) and (min-width: 900px) {
		.list {
			--row-h: 56px;
			--num-w: 64px;
			--rail-w: 56px;
			border: var(--hairline);
		}
		/* The list's own label is the 36px band TV-Series draws at `01`. */
		.head {
			height: 36px;
		}
		.title,
		.tool {
			font: var(--type-label);
		}
		.t {
			font-size: 17px;
		}
		.status {
			font: var(--type-meta);
		}
		.rail {
			top: 36px;
		}
		/* A volume's head on a TV: 96px, a 48px cover, 20px title. */
		.volume {
			height: 96px;
			gap: 16px;
		}
		.vcover {
			width: 48px;
		}
		.vnum > span {
			min-width: 24px;
			height: 24px;
			font-size: 14px;
		}
		.vtx {
			gap: 5px;
		}
		.vk {
			font: 500 15px/1.2 var(--font-mono);
		}
		.vt {
			font-size: 20px;
		}
		.vm {
			font-size: 15px;
		}
	}
</style>
