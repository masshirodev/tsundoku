<script lang="ts">
	import { onMount } from 'svelte';
	import { applyAction, enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { num, upper } from '$lib/i18n/format';
	import { SEE_ALL_PAGE } from '$lib/import/backup-preview';
	import type { Edition } from '$lib/library/start';
	import type { Kind } from '$lib/library/types';
	import { m } from '$lib/paraglide/messages';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import type { Elsewhere, FilePreview } from '$lib/server/library-file/opened';
	import Fail from './Fail.svelte';
	import { Installing } from './install.svelte';
	import MergeWhat from './MergeWhat.svelte';
	import ReplaceSheet from './ReplaceSheet.svelte';
	import { roomHere } from './out';
	import { line, series, size } from './words';

	/**
	 * What a library file holds, before anything is written (boards C4b, P3).
	 * Every number is the server's for this viewer; SERIES HIDDEN IN THE FILE COME
	 * IN HIDDEN is here whatever the file holds, so it says nothing of this one.
	 */
	let {
		preview: p,
		on,
		running,
		form
	}: {
		preview: FilePreview;
		on: Edition;
		running: { label: string; progress: number } | null;
		form: Record<string, unknown> | null;
	} = $props();

	const by = $derived({
		sources: p.from.sources,
		missing: p.needs.length,
		waiting: p.elsewhere.filter((e) => !e.here).reduce((a, e) => a + e.series, 0)
	});

	/** 212 series, from 9 sources, a folder, a server and cloud storage. */
	const heading = $derived.by(() => {
		const n = m.open_head_series({ count: p.series, n: num(p.series) });
		if (p.merge && p.series > 0)
			return p.merge.here === 0
				? m.merge_head_none({ series: n })
				: p.merge.fresh === 0
					? m.merge_head_all({ series: n })
					: m.merge_head({ series: n, n: num(p.merge.here) });
		const places = [
			p.from.sources > 0 && m.open_head_sources({ count: p.from.sources, n: num(p.from.sources) }),
			p.from.folders > 0 && m.open_head_folders({ count: p.from.folders, n: num(p.from.folders) }),
			p.from.servers > 0 && m.open_head_servers({ count: p.from.servers, n: num(p.from.servers) }),
			p.from.computer && m.open_head_computer(),
			p.from.clouds > 0 && m.open_head_cloud()
		].flatMap((x) => (x ? [x as string] : []));
		if (p.series === 0) return m.open_head_none();
		return places.length === 0
			? `${n}.`
			: m.open_head_from({
					series: n,
					places: new Intl.ListFormat(document.documentElement.lang || 'en', {
						type: 'conjunction'
					}).format(places)
				});
	});

	// ---- the room ------------------------------------------------------------------------
	/** This computer's, or the browser's and the phone's own answer, which only a page can ask. */
	let asked = $state<number | null>(null);
	onMount(() => {
		if (on !== 'self') void roomHere().then((r) => (asked = r.free));
	});
	const free = $derived(p.room.free ?? asked);
	const noRoom = $derived(free !== null && p.room.all > free);
	const fitsWithout = $derived(free !== null && p.highlights.bytes > 0 && p.room.text <= free);

	// ---- the list ------------------------------------------------------------------------
	let seeing = $state(false);
	let query = $state('');
	/** A kind, or what happens to it. */
	let tab = $state<Kind | 'what:new' | 'what:here' | 'what:moves' | null>(null);
	const inTab = (r: (typeof p.rows)[number]) =>
		!tab ||
		(tab === 'what:new'
			? r.what === 'new'
			: tab === 'what:here'
				? r.what !== 'new'
				: tab === 'what:moves'
					? r.what === 'moves'
					: r.kind === tab);
	let shown = $state(SEE_ALL_PAGE);
	const matching = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return p.rows.filter((r) => inTab(r) && (q === '' || r.title.toLowerCase().includes(q)));
	});
	const STAND = {
		now: () => '',
		extension: m.open_stand_extension,
		files: m.open_stand_files,
		'not-yet': m.open_stand_not_yet
	} as const;

	// ---- the sections, numbered by what is there -------------------------------------------
	const sections = $derived(
		[
			p.merge !== null && p.merge.examples.length > 0 && 'change',
			p.merge !== null && 'differ',
			'sources',
			p.elsewhere.length > 0 && 'elsewhere',
			p.merge === null && 'comes',
			p.signIns.length > 0 && 'signed',
			'room'
		].filter(Boolean)
	);
	const no = (what: string) => String(sections.indexOf(what) + 2).padStart(2, '0');

	const installing = new Installing();
	const found = $derived(p.needs.filter((s) => s.found));
	const packages = $derived([...new Set(found.map((s) => s.found!.pkg))]);

	const place = (e: Elsewhere) =>
		e.at === 'folder'
			? { a: m.open_place_folder({ name: e.name }), b: m.open_folder_meta() }
			: e.at === 'server'
				? { a: m.open_place_server({ name: e.name }), b: m.open_server_meta() }
				: e.at === 'cloud'
					? { a: e.name, b: m.open_cloud_meta() }
					: { a: m.open_place_computer(), b: m.open_computer_meta() };
	const when = (e: Elsewhere) =>
		e.here
			? m.open_place_now()
			: !e.later
				? m.open_place_not_yet()
				: e.at === 'server'
					? m.open_place_later_server()
					: e.at === 'cloud'
						? m.open_place_later_cloud()
						: on === 'self'
							? m.open_place_later_library()
							: m.open_place_later_folder();
	const here = {
		self: m.open_elsewhere_self,
		web: m.open_elsewhere_web,
		local: m.open_elsewhere_local
	};
	const room = { self: m.open_room_self, web: m.open_room_web, local: m.open_room_local };

	let starting = $state(false);
	let ratings = $state(false);
	let settings = $state(false);
	let replacing = $state(false);
</script>

<section class="pg" aria-label={m.open_holds()}>
	<div class="lab first">
		<span>01 — {m.open_holds()}</span><span class="r">{m.open_nothing_yet()}</span>
	</div>
	<h2 class="h1">{heading}</h2>
	{#if p.merge}
		<div class="nums" aria-label={m.open_holds()}>
			{#each [[p.merge.fresh, m.merge_new(), ''], [p.merge.here, m.merge_here(), ''], [p.merge.moves, m.merge_moves(), 'acc'], [p.merge.stays, m.merge_stays(), '']] as [v, t, look] (t)}
				<div>
					<div class="v {look}">{num(Number(v))}</div>
					<div class="t">{t}</div>
				</div>
			{/each}
		</div>
	{:else}
		<div class="nums" aria-label={m.open_holds()}>
			{#each p.kinds.slice(0, 3) as k (k.kind)}
				<div>
					<div class="v">{num(k.series)}</div>
					<div class="t">{k.kind.toUpperCase()}</div>
				</div>
			{/each}
			<div>
				<div class="v acc">{num(p.withReading)}</div>
				<div class="t">
					{m.open_with_reading({ count: p.chaptersRead, n: num(p.chaptersRead) })}
				</div>
			</div>
			<!-- Four cells always, as the board draws them. -->
			{#each [0, 1, 2].slice(Math.min(3, p.kinds.length)) as i (i)}<div
					aria-hidden="true"
				></div>{/each}
		</div>
	{/if}
	<div class="blk under">
		<div class="r">
			<div class="tx">
				<div class="am">{p.merge ? m.merge_lost() : m.open_into_empty()}</div>
				<div class="b">{p.merge ? m.merge_lost_meta() : m.open_into_empty_meta()}</div>
			</div>
			{#if p.series > 0}
				<button type="button" class="ac" aria-expanded={seeing} onclick={() => (seeing = !seeing)}
					>{seeing ? m.open_close() : m.open_see_all({ n: num(p.series) })}</button
				>
			{/if}
		</div>
		{#if seeing}
			<div class="see">
				<input
					type="search"
					bind:value={query}
					placeholder={m.open_search()}
					aria-label={m.open_search_label()}
				/>
				<div class="tabs" role="tablist">
					<button type="button" role="tab" aria-selected={tab === null} onclick={() => (tab = null)}
						>{m.open_all()} <span>{num(p.series)}</span></button
					>
					{#if p.merge}
						{#each [['what:new', m.merge_tab_new(), p.merge.fresh], ['what:here', m.merge_tab_here(), p.merge.here], ['what:moves', m.merge_tab_moves(), p.merge.moves]] as const as [id, name, n] (id)}
							<button type="button" role="tab" aria-selected={tab === id} onclick={() => (tab = id)}
								>{name} <span>{num(n)}</span></button
							>
						{/each}
					{/if}
					{#each p.kinds as k (k.kind)}
						<button
							type="button"
							role="tab"
							aria-selected={tab === k.kind}
							onclick={() => (tab = k.kind)}
							>{k.kind.toUpperCase()} <span>{num(k.series)}</span></button
						>
					{/each}
				</div>
				{#each matching.slice(0, shown) as r, i (i)}
					<div class="r">
						<div class="tx">
							<div class="a one">{r.title}</div>
							<div class="b">
								{line(
									r.kind.toUpperCase(),
									upper(r.source),
									r.read > 0
										? m.open_row_read({ n: num(r.read), total: num(r.chapters) })
										: m.open_row_not_started(),
									upper(r.shelves.join(', '))
								)}
							</div>
						</div>
						{#if r.standing !== 'now'}<div class="cl">{STAND[r.standing]()}</div>{/if}
					</div>
				{/each}
				<div class="r foot">
					<div class="tx">
						<div class="b">
							{m.open_rows_shown({
								n: num(Math.min(shown, matching.length)),
								total: num(matching.length)
							})}
						</div>
					</div>
					{#if shown < matching.length}<button
							type="button"
							class="ac"
							onclick={() => (shown += SEE_ALL_PAGE)}
							>{m.open_rows_more({ n: num(SEE_ALL_PAGE) })}</button
						>{/if}
				</div>
			</div>
		{/if}
	</div>
	<div class="note">{line(m.open_hidden_rule(), m.open_no_chapters())}</div>

	{#if p.merge}
		<MergeWhat
			merge={p.merge}
			total={p.series}
			no={[no('change'), no('differ')]}
			bind:ratings
			bind:settings
		/>
	{/if}

	<div class="lab">
		<span>{no('sources')} — {m.open_sources()}</span><span class="r"
			>{by.missing > 0
				? m.open_sources_missing({ n: num(by.missing), total: num(by.sources) })
				: m.open_sources_none()}</span
		>
	</div>
	<div class="blk">
		{#if by.missing === 0}
			<div class="r"><div class="tx"><div class="am">{m.open_sources_all()}</div></div></div>
		{:else}
			{#if found.length > 1}
				<div class="band">
					<div class="bt"><div class="a">{m.open_found({ n: num(found.length) })}</div></div>
					<button
						type="button"
						class="bc fill"
						disabled={installing.busy}
						onclick={() => installing.install(packages)}
						>{installing.busy ? m.open_installing() : m.open_install_all()}</button
					>
				</div>
			{/if}
			{#each p.needs as s (s.id)}
				<div class="r" class:ruled={!s.found && !s.with}>
					<div class="tx">
						<div class="a">{s.name}</div>
						<div class="b">
							{line(
								upper(s.lang),
								series(s.series),
								s.found
									? m.open_found_in({ repo: upper(s.found.repo) })
									: s.with
										? m.open_comes_with({ repo: upper(s.with) })
										: m.open_found_nowhere()
							)}
						</div>
					</div>
					{#if s.found}
						<div class="cl wide">{m.open_source_skip()}</div>
						<button
							type="button"
							class="ac fill"
							disabled={installing.busy}
							onclick={() => installing.install([s.found!.pkg])}
							>{installing.now === s.found.pkg ? m.open_installing() : m.open_install()}</button
						>
					{:else}
						<div class="cl">{s.with ? m.open_source_after() : m.open_source_skip()}</div>
					{/if}
				</div>
			{/each}
		{/if}
	</div>
	{#if by.missing > 0}
		<div class="note" role={installing.failed ? 'alert' : undefined}>
			{line(installing.failed > 0 && m.open_install_failed(), m.open_source_note())}
		</div>
	{/if}

	{#if p.elsewhere.length > 0}
		<div class="lab">
			<span>{no('elsewhere')} — {m.open_elsewhere()}</span><span class="r"
				>{series(p.elsewhere.reduce((a, e) => a + e.series, 0))}</span
			>
		</div>
		<p class="prose before">{here[on]()}</p>
		<div class="blk">
			{#each p.elsewhere as e (`${e.at} ${e.name}`)}
				<div class="r">
					<div class="gl" aria-hidden="true">○</div>
					<div class="tx">
						<div class="a">{place(e).a}</div>
						<div class="b">{line(series(e.series), place(e).b)}</div>
						<div class="b narrow">{when(e)}</div>
					</div>
					<div class="cl wide">{when(e)}</div>
				</div>
			{/each}
		</div>
	{/if}

	{#if !p.merge}
		<div class="lab">
			<span>{no('comes')} — {m.open_comes()}</span><span class="r">{m.open_comes_meta()}</span>
		</div>
		<div class="nums flush">
			<div>
				<div class="v">{num(p.shelves.length)}</div>
				<div class="t">{m.open_comes_shelves({ count: p.shelves.length, n: '' })}</div>
			</div>
			<div>
				<div class="v">{num(p.rated)}</div>
				<div class="t">{m.open_comes_ratings({ n: num(p.favourites) })}</div>
			</div>
			<div>
				<div class="v">{num(p.highlights.n)}</div>
				<div class="t">
					{p.highlights.pictured > 0
						? m.open_comes_highlights({ n: num(p.highlights.pictured) })
						: m.open_comes_highlights_plain()}
				</div>
			</div>
			<div>
				<div class="v">{num(p.repositories.length)}</div>
				<div class="t">
					{line(
						m.open_comes_repositories({ count: p.repositories.length, n: '' }),
						upper(p.repositories.join(', '))
					)}
				</div>
			</div>
		</div>
	{/if}

	{#if p.signIns.length > 0}
		<div class="lab">
			<span>{no('signed')} — {m.open_signed()}</span><span class="r">{num(p.signIns.length)}</span>
		</div>
		<div class="blk">
			{#each p.signIns as s (`${s.what} ${s.name}`)}
				<div class="r">
					<div class="tx">
						<div class="a">{s.name}</div>
						<div class="b">
							{s.what === 'tracker'
								? m.open_signed_tracker()
								: s.what === 'server'
									? m.open_signed_server()
									: m.open_signed_cloud()}
						</div>
					</div>
					<div class="cl">{s.later ? m.open_signed_listed() : m.open_not_yet_here()}</div>
				</div>
			{/each}
		</div>
	{/if}

	<div class="lab"><span>{no('room')} — {m.open_room()}</span></div>
	{#if noRoom && free !== null}
		<Fail
			a={on === 'local' ? m.refused_room_phone() : m.refused_room()}
			b={line(
				m.refused_room_what({ need: size(p.room.all), free: size(free) }),
				m.refused_nothing()
			)}
			c={fitsWithout ? m.refused_room_do_without({ size: size(p.room.text) }) : m.refused_room_do()}
		/>
	{:else}
		<div class="blk">
			<div class="r">
				<div class="tx">
					<div class="a">{room[on]({ size: size(p.room.all) })}</div>
					<div class="b">
						{line(m.open_room_meta(), free !== null && m.open_room_free({ size: size(free) }))}
					</div>
				</div>
			</div>
		</div>
	{/if}
</section>

{#if form && 'not' in form}
	<div class="band" role="alert">
		<div class="bt"><div class="a">{m.open_did_not_start()}</div></div>
	</div>
{/if}
<form
	method="POST"
	action="?/open"
	class="confirm"
	class:four={p.merge !== null}
	use:enhance={() => {
		starting = true;
		// Not `update()`: it puts the focus back on the page after its answer, and an
		// open that was quick has given it to its result's title by then.
		return async ({ result }) => {
			if (result.type === 'success') await refreshUnlessLeaving();
			else await applyAction(result);
			starting = false;
		};
	}}
>
	<input type="hidden" name="pictures" value={noRoom ? 'no' : 'yes'} />
	<input type="hidden" name="ratings" value={ratings ? 'yes' : 'no'} />
	<input type="hidden" name="settings" value={settings ? 'yes' : 'no'} />
	<div class="sum">
		<div class="a">
			{#if p.merge}{m.merge_sum({
					fresh: num(p.merge.fresh),
					moves: num(p.merge.moves)
				})}{:else}{line(
					series(p.series),
					m.open_sum_shelves({ count: p.shelves.length, n: num(p.shelves.length) }),
					by.missing > 0 && m.open_sum_missing({ count: by.missing, n: num(by.missing) })
				)}{/if}
		</div>
		<div class="b">
			{running
				? m.open_sum_running({ what: running.label })
				: p.merge
					? m.merge_sum_copy({ size: size(p.copy) })
					: line(
							by.waiting > 0 && m.open_sum_wait({ count: by.waiting, n: num(by.waiting) }),
							m.open_sum_undo()
						)}
		</div>
	</div>
	{#if p.merge && (!noRoom || fitsWithout)}
		<button type="button" class="c quiet" onclick={() => (replacing = true)}
			>{m.replace_open()}</button
		>
	{/if}
	<a class="c" href={resolve('/import')}>{m.open_cancel()}</a>
	{#if !noRoom || fitsWithout}
		<button type="submit" class="c go" disabled={starting}
			>{noRoom
				? m.open_go_without()
				: p.merge
					? m.merge_go()
					: m.open_go({ count: p.series, n: num(p.series) })}</button
		>
	{/if}
</form>

{#if p.merge}
	<ReplaceSheet
		open={replacing}
		onclose={() => (replacing = false)}
		merge={p.merge}
		file={p.series}
		{on}
		pictures={!noRoom}
		{settings}
	/>
{/if}

<style>
	.confirm .quiet {
		color: var(--text-2);
	}
	.h1 {
		margin: 0;
		font: 500 34px/1.2 var(--font-sans);
	}
	.blk.under {
		border-top: 0;
	}
	.nums.flush {
		margin-top: 0;
	}
	.prose.before {
		margin-bottom: 16px;
	}
	.gl {
		flex-shrink: 0;
		width: 56px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 16px var(--font-mono);
		color: var(--text-2);
	}
	.one {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.see input {
		box-sizing: border-box;
		width: 100%;
		height: 52px;
		padding: 0 20px;
		border: 0;
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 15px var(--font-mono);
	}
	.tabs {
		display: flex;
		flex-wrap: wrap;
		border-bottom: var(--hairline);
	}
	.tabs button {
		height: 44px;
		padding: 0 18px;
		border: 0;
		border-right: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tabs span {
		margin-left: 8px;
		opacity: 0.7;
	}
	.see > .r + .r {
		border-top: var(--hairline);
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.narrow {
		display: none;
	}
	/* With REPLACE beside the other two, a tablet held upright has no room for the
	   words too: they take a line of their own over the buttons. */
	.confirm.four {
		height: auto;
		min-height: 72px;
	}
	.confirm.four .sum {
		padding-block: 10px;
	}
	@media (min-width: 600px) and (max-width: 1099px) {
		.confirm.four {
			flex-wrap: wrap;
		}
		.confirm.four .sum {
			flex: 1 0 100%;
			box-sizing: border-box;
			padding: 12px 24px;
			border-bottom: var(--hairline);
		}
		.confirm.four .c {
			flex: 1 0 auto;
			justify-content: center;
			height: 64px;
		}
		.confirm.four .quiet {
			border-left: 0;
		}
	}
	@media (max-width: 599px) {
		.h1 {
			font-size: 24px;
		}
		.gl {
			width: 44px;
		}
		.narrow {
			display: block;
		}
	}
</style>
