<script lang="ts" module>
	import type { CoverChoice, CoverOf } from '$lib/library/cover-pick';

	/** One cover picked: what it is, the whole picture it is cut from, and how its page's entry is called. */
	export type CoverPick = { to: CoverChoice; src: string | null; label: string };
	export type Way = 'picture' | 'address' | 'has' | 'page' | 'frame';
	/** A way in the picker's row; `no` says why it stays there dimmed. */
	export type WayCell = { way: Way; name: string; sub: string; no?: boolean };
</script>

<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { focusScope, registerBack } from '$lib/focus';
	import { leave } from '$lib/motion';
	import { lockPage } from '$lib/scroll-lock';
	import { num, upper } from '$lib/i18n/format';
	import { AUTOMATIC, coverFrom, fromText } from '$lib/library/cover-pick';
	import { pageThumbSrc } from '$lib/library/links';
	import { PICTURE_BYTES } from '$lib/library/picture-bytes';
	import { m } from '$lib/paraglide/messages';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import CoverCut from './CoverCut.svelte';
	import { coverWords } from './words';

	/**
	 * The cover picker (doc/COVERS.md, "The four ways"; handoff edit-series,
	 * cover/): a panel from the right on a wide screen, a sheet on a narrow one.
	 * Nothing is asked of a site or a source until its way is opened, and nothing
	 * here changes the series: USE THIS COVER hands the pick to the page, whose
	 * SAVE writes it. CANCEL, Escape and back drop this pick alone.
	 */
	let {
		api,
		of,
		title,
		changing,
		automatic,
		ways,
		hue,
		current,
		onuse,
		onauto,
		onclose
	}: {
		/** The series' (or the Work's) cover address, which every ask goes under. */
		api: string;
		of: CoverOf;
		title: string;
		/** Which tile changes, in words. */
		changing: string;
		/** What automatic would give. */
		automatic: string;
		ways: WayCell[];
		hue: number;
		/** What is picked or chosen now, whose cut can be moved again. */
		current: CoverPick | null;
		onuse: (pick: CoverPick) => void;
		onauto: () => void;
		onclose: () => void;
	} = $props();

	/** The way it opens at: the one that made what is chosen now. */
	const first = untrack((): Way => {
		if (!current) return 'picture';
		const what = current.to.picture === '' ? 'page' : coverFrom(current.to.from)?.what;
		const at: Way =
			what === 'page' || what === 'frame'
				? what
				: what === 'web'
					? 'address'
					: what === 'mine'
						? 'picture'
						: 'has';
		return ways.some((w) => w.way === at && !w.no) ? at : 'picture';
	});
	let way = $state<Way>(first);
	/** The pick of each way, so looking at another loses none. */
	let picks = $state.raw<Partial<Record<Way, CoverPick>>>(
		untrack(() => (current ? { [first]: current } : {}))
	);
	const pick = $derived(picks[way] ?? null);
	let cut = $state<number | null>(untrack(() => current?.to.cut ?? null));
	function put(at: Way, p: CoverPick | null) {
		const { [at]: _was, ...rest } = picks;
		void _was;
		picks = p ? { ...rest, [at]: p } : rest;
		if (at === way) cut = p?.to.cut ?? null;
	}
	function open(to: Way) {
		if (to === way) return;
		// The cut moved goes with its pick.
		if (pick) picks = { ...picks, [way]: { ...pick, to: { ...pick.to, cut } } };
		way = to;
		cut = picks[to]?.to.cut ?? null;
		failed = '';
	}

	let failed = $state('');
	/** What is on its way, by the cell that asked; a later ask, or leaving, drops its answer. */
	let asking = $state<string | null>(null);
	let turn = 0;
	const gone = new AbortController();
	onDestroy(() => {
		turn++;
		gone.abort();
		if (token) void fetch(ask({ token }), { method: 'DELETE', keepalive: true }).catch(() => {});
	});

	const ask = (q: Record<string, string | number | null>) =>
		`${api}/pick?${new URLSearchParams(
			Object.entries({ ...q, of }).flatMap(([k, v]) => (v === null ? [] : [[k, String(v)]]))
		)}`;
	type Kept = {
		name: string;
		width: number;
		height: number;
		came: { type: string; width: number; height: number; bytes: number };
	};
	type Answer =
		| { state: 'kept'; picture: Kept; host?: string }
		| { state: 'more'; token: string }
		| { state: 'refused'; why: string; host?: string | null; status?: number };
	async function post(q: Record<string, string | number | null>, body: BodyInit): Promise<Answer> {
		try {
			const r = await fetch(ask(q), {
				method: 'POST',
				// Said always: the server's Node side reads no body of a request without a type.
				headers: {
					'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream'
				},
				body,
				signal: gone.signal
			});
			return r.ok ? ((await r.json()) as Answer) : { state: 'refused', why: 'unsent' };
		} catch {
			return { state: 'refused', why: 'unsent' };
		}
	}
	const pictureSrc = (name: string) => `${api}/picture/${name}`;
	const keptPick = (k: Kept, from: string): CoverPick => ({
		to: { ...AUTOMATIC, picture: k.name, from },
		src: pictureSrc(k.name),
		label: ''
	});

	// ---- a picture of yours ------------------------------------------------------------

	/** What came, said under the label: its name, and what it was. */
	let mine = $state.raw<{ name: string; came: Kept['came'] } | null>(null);
	let share = $state(0);
	let token: string | null = null;
	let over = $state(false);
	let input = $state<HTMLInputElement | null>(null);
	const PIECE = 256 * 1024;
	const size = (bytes: number) =>
		bytes >= 1024 * 1024
			? `${num(Math.round((bytes / 1024 / 1024) * 10) / 10)} MB`
			: `${num(Math.max(1, Math.round(bytes / 1024)))} KB`;

	async function bring(file: File | null | undefined) {
		if (!file) return;
		open('picture');
		const now = ++turn;
		const name = upper(file.name || m.cover_w_picture());
		failed = '';
		if (file.size > PICTURE_BYTES) {
			failed = m.cover_too_big({ name, size: size(file.size) });
			return;
		}
		asking = 'picture';
		share = 0;
		let last: Answer = { state: 'refused', why: file.size === 0 ? 'not' : 'unsent' };
		token = null;
		for (let offset = 0; offset < file.size; offset += PIECE) {
			const piece = await file
				.slice(offset, offset + PIECE)
				.arrayBuffer()
				.catch(() => null);
			if (!piece || now !== turn) break;
			last = await post({ way: 'picture', token, size: file.size, offset }, piece);
			if (now !== turn) return;
			if (last.state !== 'more') break;
			token = last.token;
			share = Math.round(((offset + PIECE) / file.size) * 100);
		}
		if (now !== turn) return;
		token = null;
		asking = null;
		if (last.state === 'kept') {
			mine = { name: file.name, came: last.picture.came };
			put('picture', keptPick(last.picture, fromText('mine')));
			return;
		}
		const why = last.state === 'refused' ? last.why : 'unsent';
		failed =
			why === 'not' || why === 'page'
				? m.cover_not_picture({ name })
				: why === 'pixels'
					? m.cover_pixels({ name })
					: why === 'broken'
						? m.cover_broken({ name })
						: why === 'big'
							? m.cover_too_big({ name, size: size(file.size) })
							: m.cover_unsent({ name });
	}
	function pasted(e: ClipboardEvent) {
		const file = [...(e.clipboardData?.files ?? [])][0];
		if (!file) return;
		e.preventDefault();
		void bring(file);
	}
	function dropped(e: DragEvent) {
		e.preventDefault();
		over = false;
		void bring(e.dataTransfer?.files[0]);
	}

	// ---- an address ----------------------------------------------------------------------

	let address = $state('');
	let fetched = $state.raw<{ host: string; came: Kept['came'] } | null>(null);
	let addressBad = $state(false);
	async function fetchIt() {
		if (address.trim() === '' || asking === 'address') return;
		const now = ++turn;
		failed = '';
		addressBad = false;
		asking = 'address';
		const a = await post({ way: 'address' }, JSON.stringify({ address: address.trim() }));
		if (now !== turn) return;
		asking = null;
		if (a.state === 'kept') {
			fetched = { host: a.host ?? '', came: a.picture.came };
			put('address', keptPick(a.picture, fromText('web', a.host)));
			return;
		}
		addressBad = true;
		const r = a.state === 'refused' ? a : { why: 'unsent', host: null, status: 0 };
		const host = upper(r.host ?? '');
		const says: Record<string, () => string> = {
			address: m.cover_address_bad,
			local: () => m.cover_address_local({ host }),
			status: () => m.cover_address_status({ host, status: String(r.status ?? '') }),
			page: m.cover_address_page,
			not: () => m.cover_address_not({ host }),
			big: () => m.cover_address_big({ host }),
			pixels: m.cover_address_pixels,
			broken: () => m.cover_address_broken({ host }),
			fetcher: () => m.cover_address_fetcher({ host }),
			silent: () => m.cover_address_silent({ host })
		};
		failed = (says[r.why] ?? (() => m.cover_unsent({ name: m.cover_address_label() })))();
	}

	// ---- one it has ----------------------------------------------------------------------

	type Option = { key: string; from: string; now: boolean; title?: string; src?: string };
	let options = $state.raw<Option[] | null>(null);
	let hasKey = $state<string | null>(null);
	let missing = $state<string[]>([]);
	async function load<T>(q: Record<string, string | number | null>): Promise<T | null> {
		try {
			const r = await fetch(ask(q), { signal: gone.signal });
			return r.ok ? ((await r.json()) as T) : null;
		} catch {
			return null;
		}
	}
	const optionNote = (o: Option) =>
		[
			o.now && m.cover_now(),
			{
				source: m.cover_the_source(),
				link: m.cover_linked(),
				first: m.cover_first_page(),
				files: m.cover_in_files()
			}[coverFrom(o.from)?.what ?? '']
		]
			.filter(Boolean)
			.join(' · ');
	async function take(o: Option) {
		const now = ++turn;
		failed = '';
		asking = o.key;
		const a = await post({ way: 'has' }, JSON.stringify({ key: o.key, of }));
		if (now !== turn) return;
		asking = null;
		if (a.state === 'kept') {
			hasKey = o.key;
			put('has', { ...keptPick(a.picture, o.from), label: '' });
			await show();
		} else failed = `${optionName(o)} · ${m.cover_didnt_come()}`;
	}
	const optionName = (o: Option) =>
		o.title ? upper(o.title) : coverWords({ ...AUTOMATIC, picture: 'x', from: o.from });

	// ---- a page --------------------------------------------------------------------------

	type Pages = {
		chapters: { id: number; label: string; title: string }[];
		entry: number | null;
		pages: number | null;
		version: string;
		bytes: number;
	};
	let book = $state.raw<Pages | null>(null);
	/** Cells drawn: a chapter of two hundred pages asks for its thumbnails as they are wanted. */
	const CELLS = 12;
	let cells = $state(CELLS);
	async function openChapter(entry: number | null) {
		const now = ++turn;
		failed = '';
		asking = 'pages';
		const got = await load<Pages>({ way: 'page', entry });
		if (now !== turn) return;
		asking = null;
		book = got ?? (book && { ...book, entry, pages: null });
		cells = Math.max(CELLS, entry === pick?.to.entry ? (pick?.to.page ?? 0) + 1 : 0);
		if (!got?.pages) failed = m.cover_page_none();
	}
	const chapter = $derived(book?.chapters.find((c) => c.id === book?.entry));
	async function takePage(page: number) {
		if (!book?.entry) return;
		const { entry, version } = book;
		const src = `${resolve('/api/entries/[id]/pages/[n]', { id: String(entry), n: String(page) })}?v=${encodeURIComponent(version)}`;
		put('page', {
			to: { ...AUTOMATIC, entry, page },
			src,
			label: of === null ? (chapter?.label ?? '') : ''
		});
		await show();
	}

	// ---- a frame -------------------------------------------------------------------------

	type Episode = { id: number; label: string; src: string; can: boolean };
	let episodes = $state.raw<Episode[] | null>(null);
	let episode = $state<number | null>(null);
	async function takeFrame(e: Episode) {
		const now = ++turn;
		failed = '';
		asking = `frame-${e.id}`;
		const a = await post({ way: 'frame' }, JSON.stringify({ entry: e.id }));
		if (now !== turn) return;
		asking = null;
		if (a.state === 'kept') {
			episode = e.id;
			put('frame', keptPick(a.picture, fromText('frame', upper(e.label))));
			await show();
		} else failed = m.cover_frame_none({ entry: upper(e.label) });
	}

	// Each way asks for what it needs when it is first opened, never before.
	$effect(() => {
		const at = way;
		untrack(() => {
			if (at === 'has' && options === null)
				void load<{ options: Option[] }>({ way: 'has' }).then((r) => (options = r?.options ?? []));
			if (at === 'page' && book === null) void openChapter(picks.page?.to.entry ?? null);
			if (at === 'frame' && episodes === null)
				void load<{ episodes: Episode[] }>({ way: 'frame' }).then(
					(r) => (episodes = r?.episodes ?? [])
				);
		});
	});

	let cutBoxEl = $state<HTMLElement | null>(null);
	/** The cut under a grid may be out of sight: shown, without taking focus from the cell pressed. */
	async function show() {
		await tick();
		cutBoxEl?.scrollIntoView({ block: 'nearest' });
	}

	onMount(() => {
		const unlock = lockPage();
		const back = registerBack(() => {
			onclose();
			return true;
		});
		return () => {
			unlock();
			back();
		};
	});
	const use = () => pick && onuse({ ...pick, to: { ...pick.to, cut } });
	const came = (c: Kept['came']) =>
		`${c.type.toUpperCase()} · ${c.width} × ${c.height} · ${size(c.bytes)}`;
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key !== 'Escape' || e.defaultPrevented) return;
		e.stopPropagation();
		onclose();
	}}
	onpaste={pasted}
	ondragover={(e) => e.preventDefault()}
	ondrop={(e) => e.preventDefault()}
/>

{#snippet cellMark(on: boolean, wait: boolean)}
	{#if wait}· …{:else if on}· ✓{/if}
{/snippet}

<button
	type="button"
	class="scrim appear"
	aria-label={m.chrome_close()}
	onclick={onclose}
	out:leave
	tabindex="-1"
></button>
<div
	class="panel rise"
	out:leave={'down'}
	role="dialog"
	aria-modal="true"
	aria-label={m.cover_head({ title })}
	use:focusScope
	data-cover-picker
>
	<div class="head">
		<div class="who">
			<span class="h">{m.cover_head({ title: upper(title) })}</span>
			<span class="s">{changing}</span>
		</div>
		<button type="button" class="cancel" onclick={onclose}>{m.edit_cancel()}</button>
	</div>
	<div class="ways" role="group" aria-label={m.cover_ways()}>
		{#each ways as w (w.way)}
			<button
				type="button"
				data-way={w.way}
				class:on={way === w.way}
				aria-pressed={way === w.way}
				disabled={w.no}
				data-focus-start={way === w.way ? '' : undefined}
				onclick={() => open(w.way)}>{w.name}<span class="sub">{w.sub}</span></button
			>
		{/each}
	</div>

	<div class="scroll">
		{#if way === 'picture'}
			<SectionLabel text={m.cover_yours()} top={18}>
				{#snippet right()}
					{#if pick}<button type="button" class="word" onclick={() => input?.click()}
							>{m.cover_another()}</button
						>{/if}
				{/snippet}
			</SectionLabel>
			<input
				bind:this={input}
				type="file"
				accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
				class="file"
				tabindex="-1"
				aria-hidden="true"
				onchange={(e) => {
					const field = e.currentTarget;
					void bring(field.files?.[0]);
					// The same file chosen again is a choice again.
					field.value = '';
				}}
			/>
			{#if pick}
				{#if mine}
					<div class="blk row">
						<span class="ink name">{mine.name}</span>
						<span class="meta">{came(mine.came)} · {m.cover_from_device()}</span>
					</div>
				{/if}
			{:else}
				<div
					class="drop"
					class:over
					role="group"
					aria-label={m.cover_yours()}
					ondragover={(e) => {
						e.preventDefault();
						over = true;
					}}
					ondragleave={() => (over = false)}
					ondrop={dropped}
				>
					<span class="say long">{m.cover_drop()}</span><span class="say short"
						>{m.cover_paste()}</span
					>
					<button type="button" class="boxed" onclick={() => input?.click()}
						>{m.cover_choose()}</button
					>
					<span class="small">{m.cover_takes()}</span>
				</div>
			{/if}
			{#if asking === 'picture'}<p class="meta say-line">
					{m.cover_bringing({ n: num(Math.min(99, share)) })}
				</p>{/if}
		{:else if way === 'address'}
			<SectionLabel text={m.cover_address()} top={18} />
			<form
				class="address"
				onsubmit={(e) => {
					e.preventDefault();
					void fetchIt();
				}}
			>
				<label class="small" for="cover-address">{m.cover_address_label()}</label>
				<div class="fieldrow">
					<input
						id="cover-address"
						class="field"
						class:bad={addressBad}
						type="url"
						inputmode="url"
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						bind:value={address}
						aria-invalid={addressBad}
						aria-describedby={failed ? 'cover-failed' : undefined}
					/>
					<button type="submit" disabled={address.trim() === '' || asking === 'address'}
						>{asking === 'address' ? m.cover_fetching() : m.cover_fetch()}</button
					>
				</div>
			</form>
			{#if fetched && pick && !failed}<p class="meta say-line">
					{m.cover_fetched({ host: upper(fetched.host) })} · {came(fetched.came)}
				</p>{/if}
		{:else if way === 'has'}
			<SectionLabel text={m.cover_has()} top={18}>
				{#snippet right()}<span class="meta">{options ? num(options.length) : ''}</span>{/snippet}
			</SectionLabel>
			{#if options?.length === 0}<p class="meta say-line">{m.cover_has_none()}</p>
			{:else if options}
				<div class="picks has">
					{#each options as o (o.key)}
						{@const none = missing.includes(o.key)}
						<button
							type="button"
							class="p"
							class:sel={hasKey === o.key && pick !== null}
							aria-pressed={hasKey === o.key && pick !== null}
							disabled={none}
							data-option={o.key}
							onclick={() => take(o)}
						>
							<span class="pic">
								<Cover src={null} {hue} />
								{#if !none}<img
										src={o.src ?? `${api}/has/${o.key}${of === null ? '' : `?of=${of}`}`}
										alt=""
										loading="lazy"
										onerror={() => (missing = [...missing, o.key])}
									/>{/if}
							</span>
							<span class="meta ink">{optionName(o)}</span>
							<span class="meta"
								>{[
									none ? m.cover_didnt_come() : optionNote(o),
									asking === o.key ? '…' : hasKey === o.key && pick !== null && '✓'
								]
									.filter(Boolean)
									.join(' · ')}</span
							>
						</button>
					{/each}
				</div>
				<p class="small note">{m.cover_has_note()}</p>
			{/if}
		{:else if way === 'page'}
			<SectionLabel text={m.cover_page()} top={18}>
				{#snippet right()}
					{#if book?.pages}<span class="meta"
							>{m.cover_page_count({
								entry: of === null ? upper(chapter?.label ?? '') : upper(title),
								n: num(book.pages)
							})}</span
						>{/if}
				{/snippet}
			</SectionLabel>
			{#if book && book.chapters.length > 1}
				<div class="blk pickrow">
					<label for="cover-chapter">{m.cover_chapter()}</label>
					<select
						id="cover-chapter"
						value={book.entry}
						onchange={(e) => void openChapter(Number(e.currentTarget.value))}
					>
						{#each book.chapters as c (c.id)}<option value={c.id}
								>{[upper(c.label), c.title].filter(Boolean).join(' · ')}</option
							>{/each}
					</select>
				</div>
			{/if}
			{#if book?.pages && book.entry}
				{@const entry = book.entry}
				<div class="picks pages">
					{#each Array.from({ length: Math.min(cells, book.pages) }, (_, n) => n) as page (`${entry}-${page}`)}
						{@const on = pick?.to.entry === entry && pick.to.page === page}
						<button
							type="button"
							class="p"
							class:sel={on}
							aria-pressed={on}
							data-page-cell={page + 1}
							onclick={() => takePage(page)}
						>
							<span class="pic">
								<Cover src={null} {hue} />
								<img
									src={pageThumbSrc({ id: entry, bytes: book.bytes, pageCount: book.pages }, page)}
									alt=""
									loading="lazy"
									onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
								/>
							</span>
							<span class="meta">P. {num(page + 1)} {@render cellMark(on, false)}</span>
						</button>
					{/each}
				</div>
				{#if cells < book.pages}<button
						type="button"
						class="more"
						onclick={() => (cells += 2 * CELLS)}>{m.cover_more()}</button
					>{/if}
				<p class="small note">{m.cover_page_note()}</p>
			{/if}
		{:else}
			<SectionLabel text={m.cover_frame()} top={18}>
				{#snippet right()}<span class="meta"
						>{episodes ? m.cover_episodes({ n: num(episodes.length) }) : ''}</span
					>{/snippet}
			</SectionLabel>
			{#if episodes}
				{#if episodes.some((e) => !e.can)}<p class="meta say-line ink">
						{m.cover_frame_not_kept()}
					</p>{/if}
				<div class="picks frames">
					{#each episodes.slice(0, cells) as e (e.id)}
						{@const on = pick !== null && episode === e.id}
						<button
							type="button"
							class="p"
							class:sel={on}
							aria-pressed={on}
							disabled={!e.can || asking?.startsWith('frame-')}
							data-episode={e.id}
							onclick={() => takeFrame(e)}
						>
							<span class="pic wide" style:--cover-ratio="16 / 9">
								<Cover src={null} {hue} />
								{#if e.src}<img src={e.src} alt="" loading="lazy" />{/if}
							</span>
							<span class="meta"
								>{upper(e.label)}
								{#if !e.can}· {m.cover_not_yet()}{:else}{@render cellMark(
										on,
										asking === `frame-${e.id}`
									)}{/if}</span
							>
						</button>
					{/each}
				</div>
				{#if cells < episodes.length}<button
						type="button"
						class="more"
						onclick={() => (cells += 2 * CELLS)}>{m.cover_more()}</button
					>{/if}
				{#if asking?.startsWith('frame-')}<p class="meta say-line">
						{m.cover_frame_making()}
					</p>{/if}
			{/if}
		{/if}

		<div aria-live="polite">
			{#if failed}<p class="err" id="cover-failed">✕ {failed}</p>{/if}
		</div>
		{#if pick?.src}
			<div bind:this={cutBoxEl}><CoverCut src={pick.src} bind:cut {hue} /></div>
		{/if}
	</div>

	<div class="foot">
		<button type="button" class="auto" onclick={onauto}>
			<span class="long">{m.cover_back_auto()}</span><span class="short"
				>{m.cover_auto_short()}</span
			><span class="long what">&nbsp;· {automatic}</span>
		</button>
		<button type="button" class="use" class:go={pick !== null} disabled={!pick} onclick={use}
			>{m.cover_use()}</button
		>
	</div>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 20;
		border: 0;
		padding: 0;
		background: var(--scrim);
		cursor: default;
	}
	.panel {
		position: fixed;
		left: 0;
		right: 0;
		bottom: var(--save-band-h, 0px);
		top: max(48px, env(safe-area-inset-top));
		z-index: 21;
		display: flex;
		flex-direction: column;
		border-top: var(--rule-strong);
		background: var(--surface-page);
		padding-bottom: env(safe-area-inset-bottom);
	}
	.panel button {
		border-radius: 0;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.panel button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	.who {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px var(--pad);
	}
	.h {
		font: 500 15px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.s,
	.small {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.cancel {
		flex-shrink: 0;
		padding: 0 20px;
		border: 0;
		border-left: var(--hairline);
		background: none;
	}
	.ways {
		flex-shrink: 0;
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		border-bottom: var(--hairline);
	}
	.ways button {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-height: 52px;
		padding: 6px 8px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		text-align: center;
	}
	.ways button:first-child {
		border-left: 0;
	}
	.ways button.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.sub {
		font: 400 11px/1.2 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.on .sub {
		color: inherit;
		opacity: 0.75;
	}
	.scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0 var(--pad) 20px;
	}
	/* The labels carry the page's own side padding; here the column has it. */
	.scroll :global(.label) {
		padding-left: 0;
		padding-right: 0;
	}
	.word {
		padding: 0;
		border: 0;
		background: none;
		font: var(--type-label) !important;
		letter-spacing: 0.06em;
	}
	.file {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
		pointer-events: none;
	}
	.drop {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		min-height: 180px;
		padding: 24px;
		border: 2px dashed var(--line-2);
		text-align: center;
	}
	.drop.over {
		border-color: var(--text-1);
		background: var(--surface-panel);
	}
	.say {
		font: var(--type-control);
	}
	.boxed,
	.more {
		min-height: 48px;
		padding: 0 20px;
		border: 1px solid var(--line-2) !important;
		background: none;
	}
	.more {
		width: 100%;
		border-top: 0 !important;
	}
	.blk {
		border: var(--hairline);
	}
	.row {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 6px;
		min-height: 48px;
		padding: 10px 18px;
	}
	.name {
		overflow-wrap: anywhere;
	}
	.meta {
		font: var(--type-meta);
		letter-spacing: normal;
		color: var(--text-2);
	}
	.ink {
		font: var(--type-meta);
		font-weight: 500;
		color: var(--text-1);
	}
	.say-line,
	.err {
		margin: 10px 0 0;
	}
	.err {
		font: 500 13px/1.35 var(--font-mono);
		color: var(--text-1);
		overflow-wrap: anywhere;
	}
	.note {
		margin: 8px 0 0;
	}
	.address label {
		display: block;
		margin-bottom: 6px;
	}
	.fieldrow {
		display: flex;
	}
	.field {
		flex: 1;
		min-width: 0;
		box-sizing: border-box;
		height: 48px;
		margin: 0;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: 400 14px/1.3 var(--font-mono);
		caret-color: var(--accent);
	}
	.field.bad {
		border: 2px solid var(--text-1);
	}
	.fieldrow button {
		min-height: 48px;
		padding: 0 18px;
		border: 1px solid var(--line-2);
		border-left: 0;
		background: none;
		white-space: nowrap;
	}
	.pickrow {
		display: flex;
		align-items: stretch;
		min-height: 48px;
		margin-bottom: 12px;
	}
	.pickrow label {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		width: 120px;
		padding: 0 8px 0 16px;
		border-right: var(--hairline);
		font: var(--type-label);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	select {
		flex: 1;
		min-width: 0;
		padding: 0 16px;
		border: 0;
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: var(--type-control);
	}
	.picks {
		display: grid;
		gap: 1px;
		border: var(--hairline);
		/* Each cell draws its own line: a row that isn't full leaves the page, not a slab. */
		overflow: hidden;
	}
	.pages {
		grid-template-columns: repeat(4, minmax(0, 1fr));
	}
	.has,
	.frames {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.p {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		padding: 10px;
		border: 0;
		background: var(--surface-page);
		box-shadow: 0 0 0 1px var(--line-1);
		text-align: left;
	}
	.p.sel {
		box-shadow:
			inset 0 0 0 3px var(--accent),
			0 0 0 1px var(--line-1);
	}
	.p .meta {
		font-size: 12px;
		overflow-wrap: anywhere;
	}
	.pic {
		position: relative;
		display: block;
		width: 100%;
	}
	.pic img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}
	.p:disabled .pic {
		opacity: 0.6;
	}
	.foot {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 60px;
		border-top: var(--rule-strong);
	}
	.foot button {
		flex: 1;
		min-width: 0;
		padding: 8px 14px;
		border: 0;
		background: none;
	}
	.foot button + button {
		border-left: var(--hairline);
	}
	.what {
		font-weight: 400;
	}
	.foot .go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.panel button:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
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
		.cancel {
			padding: 0 14px;
		}
		.ways {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.ways button:nth-child(odd) {
			border-left: 0;
		}
		.ways button:nth-child(n + 3) {
			border-top: var(--hairline);
		}
		.pages {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.has,
		.frames {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.pickrow label {
			width: 92px;
			padding-left: 12px;
		}
	}
	@media (min-width: 600px) and (max-width: 1023px) and (min-height: 1000px) {
		.panel {
			top: 300px;
		}
	}
	@media (min-width: 600px) {
		.has {
			grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
		}
	}
	@media (min-width: 1024px) {
		.panel {
			left: auto;
			top: 0;
			width: 640px;
			border-top: 0;
			border-left: var(--rule-strong);
		}
		.has {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
</style>
