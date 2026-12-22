<script lang="ts">
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	// `m` is the series' metadata on this page, so the messages take another name.
	import { m as say } from '$lib/paraglide/messages';
	import { page } from '$app/state';
	import { trail } from '$lib/start-trail.svelte';
	import { applyAction, enhance } from '$app/forms';
	import { backLink, settleReplacing } from '$lib/back';
	import Band from '$lib/components/chrome/Band.svelte';
	import NotYet from '$lib/components/web/NotYet.svelte';
	import EngineStarting from '$lib/components/web/EngineStarting.svelte';
	import { SourceWait } from '$lib/web/engine-state.svelte';
	import { formatNumber } from '$lib/library/series';
	import { kindFacts } from '$lib/library/kinds';
	import { resolve } from '$app/paths';
	import { distinct, previewPeople, tagRouteHref } from '$lib/library/tag-search';
	import { count, previewConfirm, previewDownload } from '$lib/library/downloads';
	import ConfirmSheet from '$lib/components/chrome/ConfirmSheet.svelte';
	import { coverPlaceholder } from '$lib/library/cover';
	import { offline } from '$lib/offline.svelte';
	import { continueCell, KEEP_DAYS, keptLine, recordLine, rowLook } from '$lib/library/browsing';
	import { beforeNavigate, goto } from '$app/navigation';
	import { browseSelection } from '$lib/library/browse-selection.svelte';
	import { num, upper } from '$lib/i18n/format';

	/**
	 * A search result's preview: the series screen's layout with what the
	 * source gave -- no rating, shelves or FILE -- and + ADD TO LIBRARY beside
	 * reading. Its DOWNLOAD row is the library series' own, but each cell asks
	 * first, in our sheet, since downloading adds the series; adding lands on
	 * the new series.
	 */
	let { data, form } = $props();
	/** FIRST READ's next control, ringed while its trip lasts (doc/ONBOARDING.md, "The way back"). */
	const ring = $derived(trail.ring(data.start, page.url.pathname));
	/** The web edition's engine starting, while this preview waits on it (doc/BROWSE.md, "While the engine starts"). */
	const engineWait = new SourceWait();
	$effect(() => {
		// A novel's plugin runs without the engine, so nothing here waits on it.
		if (data.medium === 'text') return;
		let live = true;
		const done = () => {
			if (live) engineWait.stop();
		};
		engineWait.start();
		data.manga.then(done, done);
		return () => {
			live = false;
			engineWait.stop();
		};
	});
	let adding = $state(false);
	/** Which DOWNLOAD cell is asking: its sheet is open while this is set. */
	let asking = $state<'next' | 'all' | null>(null);
	/** Where it was found (src/lib/library/origin.ts); + ADD hands it to the series. */
	const back = $derived(data.origin);
	/**
	 * Author, artist and each genre search the source (doc/BROWSE.md,
	 * "Arriving from a tag"). Each link names the tag, and `tag-search` waits for
	 * the source's filters before it says where to go, so the link is right from
	 * the first paint and never a search for a genre the filters name. The
	 * source page's back cell returns here, and this page's own ← opens the
	 * screen it names (its URL keeps its `from`), a plain link: a back
	 * link here would match the tag search it came through by path, and loop.
	 */
	const searchTag = (namespace: string, value: string) =>
		tagRouteHref(
			resolve('/downloads/source/[id]/tag-search', { id: data.id }),
			{ namespace, value },
			page.url.pathname + page.url.search
		);
	/**
	 * The tag link tapped, while the browser waits on `tag-search`: up
	 * to TAG_SCHEMA_WAIT_MS on a cold source, and a TV's WebView draws no
	 * loading bar, so the link says it is busy and a line says why. A page
	 * restored by BACK (the bfcache, where nothing else runs) clears it.
	 */
	let tagWaiting = $state<string | null>(null);
	/**
	 * A preview opened by a long press while selecting in a catalog is part
	 * of the browse world: its ← goes back still selecting, and
	 * so does a tag tapped here. A tag link is a document load
	 * (`data-sveltekit-reload`, since `tag-search` is a server route), which
	 * would end a selection held in this tab's memory, so while selecting the
	 * address is asked for and gone to inside the app. Anywhere else ends it.
	 */
	beforeNavigate((n) => browseSelection.follow(n.to?.route.id));
	async function tagWhileSelecting(e: MouseEvent) {
		if (!browseSelection.selecting) return;
		const a = (e.target as HTMLElement | null)?.closest('a');
		if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
		e.preventDefault();
		e.stopPropagation();
		tagWaiting = a.dataset.tag ?? null;
		try {
			const res = await fetch(a.href, { headers: { accept: 'application/json' } });
			const { to } = (await res.json()) as { to: string };
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the server's tagSearchHref, built on resolve()
			await goto(to);
		} catch {
			// Not answered: the plain link, which ends SELECT but still finds the tag.
			location.href = a.href;
		}
	}
	/** The author and artist lines, one link a person (`previewPeople`). */
	const people = (m: { author?: string | null; artist?: string | null }) =>
		previewPeople(m.author, m.artist);
	/**
	 * The answer the band's ✕ cleared: only that answer, so the next
	 * action's new `form` draws its own band.
	 */
	let droppedAnswer = $state.raw<typeof form>(null);
	const latest = $derived(form === droppedAnswer ? null : form);
	const dropAnswer = () => (droppedAnswer = form);
	const refusal = $derived(
		latest && 'message' in latest && typeof latest.message === 'string'
			? latest.message.toUpperCase()
			: ''
	);
	/**
	 * What the band says under a refusal: the source's own words where the
	 * answer carries them (an extension's zip-only answer), else that nothing changed.
	 */
	const sourceSaid = $derived(
		latest && 'detail' in latest && typeof latest.detail === 'string' ? latest.detail : ''
	);
	const refusalDetail = $derived(
		sourceSaid ? say.downloads_preview_source_said({ detail: sourceSaid }) : say.refused_nothing()
	);
	/** The source's status, by its code: each word asked where it is drawn. */
	const STATUS: Record<string, () => string> = {
		ONGOING: say.edit_ongoing,
		COMPLETED: say.downloads_preview_completed,
		LICENSED: say.downloads_preview_licensed,
		PUBLISHING_FINISHED: say.downloads_preview_completed,
		CANCELLED: say.edit_cancelled,
		ON_HIATUS: say.edit_hiatus
	};
	const statusWord = (code: string) => STATUS[code]?.() ?? '';
	const backWord = $derived(data.from ? say.name_browse() : say.downloads_preview_sources());
	const host = (u: string) => {
		try {
			return new URL(u).hostname.replace(/^www\./, '').toUpperCase();
		} catch {
			return '';
		}
	};
</script>

<svelte:head><title>{say.downloads_preview_head()}</title></svelte:head>
<svelte:window onpageshow={() => (tagWaiting = null)} />

<div class="preview">
	<header class="bar">
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an in-app path, checked by sourceOrigin -->
		<a class="back" href={back} use:backLink={{ word: backWord }}
			><span class="arrow">←</span><span data-back-word>{backWord}</span></a
		>
	</header>
	<!-- The way back to GET STARTED, while FIRST READ's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />

	{#if refusal}<Band
			title={refusal}
			detail={refusalDetail}
			wrap={!!sourceSaid}
			ondismiss={dropAnswer}
		/>{/if}

	{@render preview()}
</div>

{#snippet starting(wait: NonNullable<typeof engineWait.on>)}
	{@const video = data.medium === 'video'}
	<EngineStarting {wait} />
	<div class="body">
		<section class="panel" aria-label={say.downloads_preview_about_label()}>
			<div class="identity">
				<span class="cover" style:background={coverPlaceholder(160)}></span>
				<div class="names">
					<div class="meta">
						{upper(data.sourceName)} · {say.downloads_preview_not_in_library()}
					</div>
					{#if data.keptTitle}<h1>{data.keptTitle}</h1>{:else}<span
							class="bar-title"
							aria-hidden="true"
						></span>{/if}
				</div>
			</div>
			<!-- Neither is a button yet: the chapter to open, and the series to add, are the source's to say. -->
			<div class="cta-bar" aria-hidden="true">
				<span class="cta dim">{continueCell(data.record?.next ?? null, video).label}</span>
				<span class="add dim"
					><span class="long">{say.opds_add_to_library()}</span><span class="short"
						>{say.help_downloading_download_add()}</span
					></span
				>
			</div>
		</section>
		<section
			class="list waits"
			aria-label={video ? say.downloads_section_episodes() : say.downloads_section_chapters()}
		>
			<div class="head">
				<span>{video ? say.downloads_preview_episodes() : say.keep_data_chapters()}</span>
				<span class="n wait-n"
					>{#if data.keptTitle}<span class="wide">{say.downloads_preview_waiting_kept()}</span><span
							class="narrow">{say.downloads_preview_kept_short()}</span
						>{:else}{say.downloads_waiting_engine()}{/if}</span
				>
			</div>
			<div aria-hidden="true">
				{#each { length: 6 }, i (i)}<div class="ch"><span class="bar-row"></span></div>{/each}
			</div>
		</section>
	</div>
{/snippet}

{#snippet preview()}
	{#await data.manga}
		{#if engineWait.on}
			{@render starting(engineWait.on)}
		{:else}
			<div class="asking">{say.downloads_preview_asking()}</div>
		{/if}
	{:then m}
		{#if m && 'failed' in m}
			<!-- The web edition's failure is an answer (+page.server.ts); the self-hosted app's is caught below. -->
			{@render unanswered()}
		{:else if !m}
			<div class="asking">{say.downloads_preview_gone()}</div>
		{:else}
			<!-- Episodes, or chapters: the preview's medium. Only an Aniyomi preview names its kind. -->
			{@const anime = !!m.kind && kindFacts(m.kind).medium === 'video'}
			{@const cell = continueCell(data.record?.next ?? null, anime)}
			{@const meta = [
				upper(m.source),
				statusWord(m.status),
				data.record ? say.downloads_preview_not_in_library() : ''
			]
				.filter(Boolean)
				.join(' · ')}
			<!-- What DOWNLOAD counts: the source's list less what a record has read. -->
			{@const unread = m.chapters.filter((c) => !('states' in m) || !m.states[c.id]?.read).length}
			{@const dl = previewDownload(unread, anime, offline.online, __WEB_EDITION__)}
			{@const ask = previewConfirm(m.title, unread, asking ?? 'next', anime)}
			{@const read = data.record?.read ?? 0}
			<div class="body">
				<section class="panel" aria-label={say.downloads_preview_about_label()}>
					<div class="identity">
						<span
							class="cover"
							style:background={m.thumbnailUrl
								? `center / cover no-repeat url(${m.cover}), ${coverPlaceholder(160)}`
								: coverPlaceholder(160)}
						></span>
						<div class="names">
							<div class="meta">{meta}</div>
							<h1>{m.title}</h1>
						</div>
					</div>

					<!-- Reading first, adding beside it: ▶ continues a record, or starts the
						     first episode or chapter. -->
					<div class="cta-bar">
						<form method="POST" action="?/open" class="cta-go" use:enhance>
							<button
								type="submit"
								class="cta"
								name="ep"
								value={data.record?.next?.sourceUrl ?? m.chapters.at(-1)?.url ?? ''}
								disabled={!offline.online || !m.chapters.length}
							>
								<span>{cell.label}</span>
								{#if cell.meta}<span class="cta-meta">{cell.meta}</span>{/if}
							</button>
						</form>
						<form
							method="POST"
							action="?/add"
							use:enhance={() => {
								adding = true;
								return async ({ result, update }) => {
									// The add ends this screen: its entry is the one the series takes.
									await settleReplacing({ result, update });
									adding = false;
								};
							}}
						>
							<input type="hidden" name="from" value={data.origin} />
							<button
								type="submit"
								class="add"
								class:ring={ring === 'add'}
								disabled={adding || !offline.online}
							>
								<span class="long"
									>{adding ? say.downloads_preview_adding() : say.opds_add_to_library()}</span
								>
								<span class="short">{adding ? '…' : say.help_downloading_download_add()}</span>
							</button>
						</form>
					</div>

					{#if !data.downloadsHere}
						<NotYet
							what="download"
							label={say.not_yet_download()}
							line={say.not_yet_download_line()}
							sub={anime ? say.not_yet_watch_above() : say.not_yet_read_above()}
						/>
					{:else}
						{@render downloadRow()}
					{/if}
					<!-- DOWNLOAD: the library series' row, every cell asking first. -->
					{#snippet downloadRow()}
						{#snippet dlCells()}
							{#each dl.cells as c (c.which)}
								<button
									type="button"
									class="lc"
									class:acc={c.acc}
									disabled={!offline.online}
									onclick={() => (asking = c.which)}>{c.label}</button
								>
							{/each}
						{/snippet}
						<div
							class="row dl-row"
							class:solo={dl.cells.length === 0}
							class:ring={ring === 'download'}
						>
							<div class="label">{say.start_mini_download()}</div>
							<div class="lk">
								<div class="lk-a">{dl.a}</div>
								<div class="lk-b">{dl.b}</div>
							</div>
							{#if dl.cells.length}<div class="lcs inline">{@render dlCells()}</div>{/if}
						</div>
						{#if dl.cells.length}<div class="lcs stack">{@render dlCells()}</div>{/if}
						<ConfirmSheet
							open={asking !== null}
							title={ask.title}
							lines={ask.lines}
							confirm={ask.confirm}
							action="?/addDownload"
							fields={{ which: asking ?? 'next', from: data.origin }}
							onclose={() => (asking = null)}
							ondone={(result) =>
								// The same: ADD AND DOWNLOAD ends the preview. A failure is drawn
								// in its band, as `update()` would.
								settleReplacing({ result, update: () => applyAction(result) })}
						/>
					{/snippet}

					{#if data.record}
						<div class="row record">
							<div class="label">{say.downloads_preview_record()}</div>
							<div class="lk">
								<div class="lk-a">
									<span class="long">{recordLine(data.record, anime)}</span>
									<span class="short">{recordLine(data.record, anime, true)}</span>
								</div>
								<div class="lk-b">
									<span class="long">{keptLine(data.record, Date.now(), KEEP_DAYS)}</span>
									<span class="short">{keptLine(data.record, Date.now(), KEEP_DAYS, true)}</span>
								</div>
							</div>
							<form method="POST" action="?/forget" class="lc-form" use:enhance>
								<button type="submit" class="lc">{say.tv_servers_forget()}</button>
							</form>
						</div>
					{/if}

					<div class="row link-row">
						<div class="label">{say.edit_source()}</div>
						<div class="lk">
							<div class="lk-a">{m.source}{m.lang ? ` · ${m.lang}` : ''}</div>
							{#if m.realUrl}<div class="lk-b">{host(m.realUrl)}</div>{/if}
						</div>
						{#if m.realUrl}
							<a class="lc" href={m.realUrl} target="_blank" rel="noopener noreferrer external"
								>{say.downloads_preview_open_site()}</a
							>
						{/if}
					</div>

					<div class="row top">
						<div class="label">{say.downloads_preview_tags()}</div>
						<!-- `onclickcapture` reroutes the links inside while selecting; they stay the controls. -->
						<div class="tags" data-sveltekit-reload onclickcapture={tagWhileSelecting}>
							<!-- eslint-disable svelte/no-navigation-without-resolve -- searchTag() builds on resolve() -->
							<!-- tag-search is a server route, not a page: the browser follows its 303. -->
							<!-- One link a person: "A, B" is two, each searched on its own. -->
							{#each people(m) as line (line.ns)}<div class="tag-line">
									<span class="ns">{line.ns}</span><span
										>{#each line.names as name, i (name)}{#if i > 0}<span class="sep">
													·
												</span>{/if}<a
												class="tv"
												class:pending={tagWaiting === `${line.ns}:${name}`}
												aria-busy={tagWaiting === `${line.ns}:${name}` ? 'true' : undefined}
												href={searchTag(line.ns, name)}
												data-tag="{line.ns}:{name}"
												onclick={() => (tagWaiting = `${line.ns}:${name}`)}>{name}</a
											>{/each}</span
									>
								</div>{/each}
							{#if m.genres.length}<div class="tag-line">
									<span class="ns">genre</span><span
										>{#each distinct(m.genres) as g, i (i)}{#if i > 0}<span class="sep">
													·
												</span>{/if}<a
												class="tv"
												class:pending={tagWaiting === `genre:${g}`}
												aria-busy={tagWaiting === `genre:${g}` ? 'true' : undefined}
												href={searchTag('genre', g)}
												data-tag="genre:{g}"
												onclick={() => (tagWaiting = `genre:${g}`)}>{g}</a
											>{/each}</span
									>
								</div>{/if}
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
							<div class="more">{say.downloads_preview_from_source()}</div>
							{#if tagWaiting}
								<div class="tag-wait" role="status">
									{say.downloads_preview_finding_filters({ source: upper(m.source) })}
								</div>
							{/if}
						</div>
					</div>

					{#if m.description}
						<div class="row top">
							<div class="label">{say.downloads_preview_about()}</div>
							<div class="about">{m.description}</div>
						</div>
					{/if}
				</section>

				<section
					class="list"
					aria-label={anime ? say.downloads_section_episodes() : say.downloads_section_chapters()}
				>
					<div class="head">
						<span>01 — {anime ? say.downloads_preview_episodes() : say.keep_data_chapters()}</span
						><span class="n"
							>{count(m.chapters.length)}{anime
								? data.record
									? ` · ${say.downloads_preview_watched({ count: read, n: num(read) })}`
									: ` · ${say.downloads_preview_streams()}`
								: data.record
									? ` · ${say.downloads_preview_read({ count: read, n: num(read) })} · ${say.downloads_preview_all_online()}`
									: ` · ${say.downloads_preview_all_online()}`}</span
						>
					</div>
					<!-- Every row opens without ADD (doc/READING-ONLINE.md): one form, a
						     button per row, so it works without script. -->
					<form method="POST" action="?/open" use:enhance>
						<ol>
							{#each m.chapters as c (c.id)}
								{@const look = rowLook('states' in m ? m.states[c.id] : null, anime)}
								<li class="ch {look.kind}">
									<button
										class="open"
										name="ep"
										value={c.url}
										disabled={!offline.online}
										aria-label={(anime
											? say.downloads_preview_play
											: say.downloads_preview_read_one)({
											name: c.name
										})}
									>
										<span class="num">{c.number >= 0 ? formatNumber(c.number) : ''}</span>
										<span class="t">{c.name}</span>
										{#if look.status}<span class="go">{look.status}</span>{/if}
									</button>
									{#if look.kind === 'progress'}<span class="prog" style:width="{look.share * 100}%"
										></span>{/if}
								</li>
							{/each}
						</ol>
					</form>
				</section>
			</div>
		{/if}
	{:catch}
		{@render unanswered()}
	{/await}
{/snippet}

{#snippet unanswered()}
	<div class="asking">{say.downloads_preview_unanswered()}</div>
{/snippet}

<style>
	.preview {
		--label-w: 120px;
		display: flex;
		flex-direction: column;
		min-height: calc(100dvh - var(--banner-h, 0px));
	}
	@media (max-width: 599px) {
		.preview {
			--label-w: 84px;
		}
	}
	.bar {
		display: flex;
		height: 72px;
		border-bottom: var(--hairline);
	}
	@media (max-width: 599px) {
		.bar {
			height: 60px;
		}
	}
	.back {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 var(--pad);
		border-right: var(--hairline);
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
	}
	.arrow {
		font-size: 17px;
	}
	/* While the engine starts (handoff web-edition-states, EnginePreview). */
	.dim {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		opacity: 0.45;
		cursor: default;
	}
	.bar-title {
		width: 60%;
		height: 28px;
		background: var(--line-1);
	}
	.bar-row {
		width: 40%;
		height: 10px;
		margin-left: var(--pad);
		background: var(--line-1);
	}
	.wait-n {
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* Beside the panel the list can be narrower than a phone's is wide: its own width chooses the words. */
	.wait-n .narrow {
		display: none;
	}
	.waits {
		min-width: 0;
		container-type: inline-size;
	}
	@container (max-width: 599px) {
		.wait-n .wide {
			display: none;
		}
		.wait-n .narrow {
			display: inline;
		}
	}
	.asking {
		padding: 48px var(--pad);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.body {
		display: flex;
		flex-direction: column;
	}
	/* Landscape: the 440px panel beside the list, as the series screen. Both
	   columns run the row's height, so the rule between them reaches the list's
	   last episode, not the panel's last row. */
	@media (min-width: 1024px) {
		.body {
			flex-direction: row;
			align-items: stretch;
		}
		.panel {
			width: 440px;
			flex-shrink: 0;
			border-right: var(--hairline);
		}
		.list {
			flex: 1;
		}
	}
	.identity {
		display: flex;
		gap: 24px;
		padding: 24px var(--pad);
	}
	.cover {
		flex-shrink: 0;
		width: 184px;
		aspect-ratio: 2 / 2.9;
	}
	@media (max-width: 599px) {
		.cover {
			width: 104px;
		}
	}
	@media (min-width: 1024px) {
		.cover {
			width: 132px;
		}
	}
	.names {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.meta {
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	h1 {
		margin: 0;
		font: 500 28px/1.2 var(--font-sans);
		text-wrap: pretty;
	}
	@media (max-width: 599px) {
		h1 {
			font-size: 20px;
		}
	}
	@media (min-width: 1024px) {
		h1 {
			font-size: 22px;
		}
	}
	form {
		display: flex;
	}
	.cta {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 64px;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	@media (max-width: 599px) {
		.cta {
			height: 56px;
		}
	}
	.cta:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.short {
		display: none;
	}
	/* The phone, and the 440px landscape panel: the short count. */
	@media (max-width: 599px), (min-width: 1024px) {
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
	}
	.cta > span {
		white-space: nowrap;
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 60px;
		border-bottom: var(--hairline);
	}
	.link-row {
		min-height: 68px;
	}
	.label {
		display: flex;
		align-items: center;
		width: var(--label-w);
		flex-shrink: 0;
		box-sizing: border-box;
		padding-left: var(--pad);
		border-right: var(--hairline);
		font: 500 12px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.row.top .label {
		align-items: flex-start;
		padding-top: 18px;
	}
	.lk {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px 14px;
	}
	.lk-a {
		font: 500 15px/1.3 var(--font-sans);
	}
	.lk-b {
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	/* DOWNLOAD, as the series panel's: cells inline, dropping below
	   in equal columns on the phone and in the 440px landscape panel. */
	.dl-row {
		min-height: 68px;
	}
	.lcs {
		display: flex;
		--cell-pad: 20px;
	}
	.lcs.stack {
		display: none;
	}
	.lcs .lc {
		padding: 0 var(--cell-pad);
		border-radius: 0;
		font: 500 13px var(--font-mono);
	}
	.lc.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.lc:disabled {
		opacity: 0.35;
		cursor: default;
	}
	@media (max-width: 599px), (min-width: 1024px) {
		.dl-row {
			border-bottom: 0;
		}
		.dl-row.solo {
			border-bottom: var(--hairline);
		}
		.lcs.inline {
			display: none;
		}
		.lcs.stack {
			display: grid;
			grid-auto-flow: column;
			grid-auto-columns: minmax(0, 1fr);
			min-height: 52px;
			border-top: var(--hairline);
			border-bottom: var(--hairline);
			--cell-pad: 14px;
		}
		.lcs.stack .lc {
			justify-content: center;
			border-left: 0;
			border-right: var(--hairline);
		}
	}
	/* The RECORD row, 68px like SOURCE's, FORGET its cell. */
	.record {
		min-height: 68px;
	}
	.lc-form {
		display: flex;
	}
	button.lc {
		background: none;
		border: 0;
		border-left: var(--hairline);
		cursor: pointer;
	}
	/* The bar, for anime: ▶ in accent takes the width, + ADD beside it outlined. */
	.cta-bar {
		display: flex;
	}
	.cta-go {
		flex: 1;
		min-width: 0;
		display: flex;
	}
	.cta-go .cta {
		min-width: 0;
	}
	.add {
		height: 64px;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: none;
		box-shadow: inset 0 0 0 1px var(--line-2);
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
	@media (max-width: 599px) {
		.add {
			height: 56px;
		}
	}
	/* FIRST READ's next step (FirstRead boards 2): a 2px accent ring, inside. */
	.ring {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.add:disabled {
		opacity: 0.6;
		cursor: default;
	}
	/* A record's rows: watched ones mute, the one in progress is a panel with its
	   share in accent along the bottom, as on a library series. */
	.ch {
		position: relative;
	}
	.ch.read .t,
	.ch.read .num {
		color: var(--text-2);
	}
	.ch.progress {
		background: var(--surface-panel);
	}
	.ch.progress .t {
		font-weight: 500;
	}
	.ch.progress .go {
		color: var(--accent);
	}
	.prog {
		position: absolute;
		left: 0;
		bottom: -1px;
		height: 3px;
		background: var(--accent);
		pointer-events: none;
	}
	.lc {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border-left: var(--hairline);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	.tags {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
	}
	.tag-line {
		display: flex;
		gap: 14px;
		font: 400 15px var(--font-sans);
	}
	.ns {
		width: 72px;
		flex-shrink: 0;
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	@media (max-width: 599px) {
		.ns {
			width: 56px;
		}
	}
	/* A value that searches the source: the series screen's person link. */
	.tv {
		color: inherit;
		text-decoration: underline;
		text-underline-offset: 4px;
		text-decoration-color: var(--line-2);
	}
	.tv:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.more {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.about {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
		padding: 14px;
		font: 400 15px/1.5 var(--font-sans);
		color: var(--text-prose);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		height: 52px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	/* The list's form (one per page, so rows open without script) is a block: the
	   flex every other form here is would shrink the rows to their longest title. */
	.list > form {
		display: block;
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.ch {
		display: flex;
		align-items: center;
		height: 60px;
		border-bottom: var(--hairline);
	}
	@media (max-width: 599px) {
		.ch {
			height: 52px;
		}
	}
	.open {
		all: unset;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		width: 100%;
		height: 100%;
		cursor: pointer;
	}
	.open:hover .go,
	.open:focus-visible .go {
		color: var(--text);
	}
	.open:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.open:disabled {
		cursor: default;
		opacity: 0.4;
	}
	.go {
		flex-shrink: 0;
		padding-right: var(--pad);
		font: 500 12px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.num {
		width: 80px;
		flex-shrink: 0;
		box-sizing: border-box;
		padding-left: var(--pad);
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}
	@media (max-width: 599px) {
		.num {
			width: 60px;
		}
	}
	.t {
		flex: 1;
		min-width: 0;
		padding-right: var(--pad);
		font: 400 16px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* A tag link waiting on its source: underlined in ink and said below. */
	.tv.pending {
		color: var(--text-1);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.tag-wait {
		margin-top: 6px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
</style>
