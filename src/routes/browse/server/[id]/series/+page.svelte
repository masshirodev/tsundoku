<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { pollWhileVisible, refreshInBackground } from '$lib/refresh';
	import Band from '$lib/components/chrome/Band.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import { sizeName, formatName } from '$lib/opds/formats';
	import { num, upper } from '$lib/i18n/format';
	import { tooBigRow } from '$lib/library/downloads';
	import { m } from '$lib/paraglide/messages';
	import ServerTop from '../../ServerTop.svelte';
	import type { BookRow } from '$lib/server/opds/views';
	import type { ActionData, PageData } from './$types';

	/**
	 * A series on a server (doc/OPDS.md, "A series from a server"): READ by
	 * page, or a file downloaded first; + ADD TO LIBRARY keeps the series and
	 * its place on the server, nothing downloaded. SAME TITLE says another
	 * source holds a series by this title, kept apart for now.
	 */
	let { data, form }: { data: PageData; form: ActionData } = $props();
	const s = $derived(data.server);
	const v = $derived(data.series);
	const serverHref = $derived(resolve('/browse/server/[id]', { id: String(s.id) }));
	const hue = $derived(v ? [...v.title].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 0) : 0);
	const downloading = $derived(!!v?.books.some((b) => b.keep?.state === 'running'));

	// A book downloading is asked about again until it is kept, while the tab
	// is shown, never over a tap (`$lib/refresh`).
	$effect(() => {
		if (!downloading) return;
		return pollWhileVisible(1000, refreshInBackground);
	});

	/** A book's line: its format, size, and how it reads here (note n4). */
	function line(b: BookRow): string {
		const head = [b.formats.join(` ${m.opds_or()} `) || null, b.size].filter(Boolean).join(' · ');
		const how = b.entry?.available
			? m.opds_kept_offline()
			: b.how.way === 'pages'
				? b.how.pictures && b.how.format
					? `${m.opds_pages_from_server()} · ${m.opds_reads_here_pictures({ format: formatName(b.how.format) })}`
					: m.opds_pages_from_server()
				: b.how.way === 'file'
					? b.how.others.length
						? m.opds_the_format_read({ format: formatName(b.how.file.format) })
						: m.opds_downloaded_first()
					: m.opds_not_read_yet_files({ server: s.name.toUpperCase() });
		const at =
			b.entry && b.entry.readAt === null && b.entry.position !== null && b.entry.pages > 0
				? m.opds_page_of({ n: num(b.entry.position + 1), of: num(b.entry.pages) })
				: '';
		return [head, how, at].filter(Boolean).join(' · ');
	}
</script>

<svelte:head
	><title>{m.browse_source_doc_title({ name: (v?.title ?? s.name).toLowerCase() })}</title
	></svelte:head
>

<div class="screen">
	<ServerTop server={s} back={serverHref} />

	{#if data.added && v?.inLibrary}
		<Band
			title={m.opds_added_series({ name: s.name })}
			detail={v.pages ? m.opds_added_series_pages() : m.opds_added_series_files()}
		>
			{#snippet action()}
				<a href={resolve('/series/[id]', { id: String(v.inLibrary!.id) })}>{m.opds_open()}</a>
			{/snippet}
		</Band>
	{/if}
	{#if form && 'refused' in form && form.refused}
		<Band title={m.opds_refused_band()} detail={upper(String(form.refused))} />
	{/if}

	{#if data.trouble || (form && 'trouble' in form)}
		<div class="away" role="alert">
			<div class="away-text">
				<div class="away-t">{m.opds_away_band({ name: s.name })}</div>
				<div class="away-d">{m.opds_away_detail({ host: s.where })}</div>
			</div>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- this very page, asked again -->
			<a class="away-go" href={page.url.pathname + page.url.search} data-sveltekit-reload
				>{m.opds_try_again()}</a
			>
		</div>
	{/if}

	{#if v}
		<section class="head">
			<div class="cover"><Cover src={v.cover} {hue} /></div>
			<div class="facts">
				<div class="where">{s.name} <span>{m.opds_a_series_on_server()}</span></div>
				<h1>{v.title}</h1>
				<div class="meta">
					{m.opds_books_n({ count: v.count, n: num(v.count) })} · {s.name}
				</div>
				{#if v.sameTitle}
					<div class="twin">{m.opds_same_title({ from: v.sameTitle })}</div>
				{/if}
				<div class="acts">
					{#if v.inLibrary?.inLibrary}
						<a class="outline" href={resolve('/series/[id]', { id: String(v.inLibrary.id) })}
							>{m.opds_in_library_go()}</a
						>
					{:else}
						<form method="POST" action="?/add" use:enhance>
							<input type="hidden" name="feed" value={v.feed} />
							{#if v.book}<input type="hidden" name="book" value={v.book} />{/if}
							<button type="submit" class="primary">{m.opds_add_to_library()}</button>
						</form>
					{/if}
				</div>
				<div class="note">
					{v.pages
						? m.opds_add_note_pages({ name: s.name.toUpperCase() })
						: m.opds_add_note_files()}
				</div>
			</div>
		</section>

		<div class="label">
			<span>01 — {m.opds_books_label()}</span><span>{num(v.count)} · {m.opds_oldest_first()}</span>
		</div>
		<ol class="books">
			{#each v.books as b (b.id)}
				{@const read = b.entry?.readAt != null}
				{@const at = b.entry && !read && b.entry.position !== null ? b.entry.position + 1 : null}
				<li class="book" class:read class:none={b.how.way === 'none' && !b.entry?.available}>
					<div class="bt">
						<span class="t">{read ? '✓ ' : ''}{b.title}</span>
						{#if b.keep?.state === 'running'}
							<span class="l"
								>{m.opds_downloading()} · {b.keep.total
									? m.opds_of({ got: sizeName(b.keep.got), total: sizeName(b.keep.total) })
									: sizeName(b.keep.got)}</span
							>
						{:else if b.keep?.state === 'too-big'}
							<span class="l wrong">{tooBigRow(data.disk)}</span>
						{:else}
							<span class="l">{line(b)}</span>
						{/if}
					</div>
					{#if b.keep?.state === 'running' && b.entry}
						<form method="POST" action="?/cancel" use:enhance>
							<input type="hidden" name="entry" value={b.entry.id} />
							<button type="submit" class="cell">{m.opds_cancel()}</button>
						</form>
					{:else if b.how.way !== 'none' || b.entry?.available}
						<form method="POST" action="?/read">
							<input type="hidden" name="feed" value={v.feed} />
							{#if v.book}<input type="hidden" name="book" value={v.book} />{/if}
							<input type="hidden" name="read" value={b.id} />
							<button type="submit" class="cell" class:done={read}
								>{read
									? m.opds_read_done()
									: at !== null
										? m.opds_read_at({ n: num(at) })
										: m.opds_read()}</button
							>
						</form>
					{/if}
				</li>
			{/each}
		</ol>
		{#if !v.pages}
			<p class="foot">{m.opds_kept_note()}</p>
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
	/* The board Series-Tablet's literals: the head, then a ruled label over the boxed list. */
	.head {
		display: flex;
		gap: 24px;
		padding: var(--pad);
	}
	.cover {
		flex: 0 0 180px;
	}
	.facts {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.where {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.where span {
		color: var(--text-2);
		margin-left: 6px;
	}
	h1 {
		margin: 0;
		font: 500 28px/1.2 var(--font-sans);
	}
	.meta,
	.note {
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	/* SAME TITLE in ink 500, the idiom BROWSE's tiles use. */
	.twin {
		font: 500 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-1);
	}
	.acts {
		display: flex;
		gap: 12px;
		margin-top: 6px;
	}
	.primary,
	.outline {
		height: 48px;
		padding: 0 16px;
		display: inline-flex;
		align-items: center;
		border-radius: 0;
		font: var(--type-control);
		text-transform: uppercase;
		text-decoration: none;
		cursor: pointer;
	}
	.primary {
		background: var(--accent);
		color: var(--on-accent);
		border: 1px solid var(--accent);
	}
	.outline {
		background: transparent;
		color: var(--text-1);
		border: 1px solid var(--text-1);
	}
	.label {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		margin: 0 var(--pad);
		padding: 0 0 12px;
		border-bottom: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.books {
		margin: 12px var(--pad) 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--line-1);
	}
	.book {
		display: flex;
		align-items: stretch;
		min-height: 60px;
	}
	.book + .book {
		border-top: var(--hairline);
	}
	.bt {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 10px 18px;
	}
	.t {
		font: 500 16px/1.3 var(--font-sans);
	}
	.l {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	/* NOT READ YET in ink: listed, never missing (note n4). */
	.none .l,
	.l.wrong {
		color: var(--text-1);
	}
	.book form {
		display: flex;
	}
	.cell {
		flex-shrink: 0;
		box-sizing: border-box;
		width: 120px;
		padding: 1px 6px;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 14px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.cell.done {
		color: var(--text-2);
	}
	.foot {
		margin: 0;
		padding: 20px var(--pad);
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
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
		color: var(--text-1);
		text-decoration: none;
	}
	@media (max-width: 599px) {
		.head {
			flex-direction: column;
			gap: 16px;
		}
		.cover {
			flex: none;
			width: 120px;
		}
		.cell {
			width: 96px;
		}
	}
</style>
