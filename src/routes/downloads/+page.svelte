<script lang="ts">
	import { engineDownLine } from '$lib/waiting';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Banner from '$lib/components/chrome/Banner.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import NotYet from '$lib/components/web/NotYet.svelte';
	import { backLink } from '$lib/back';
	import { coverSrc, seriesHref, withParam } from '$lib/library/links';
	import { formatNumber } from '$lib/library/series';
	import {
		count,
		keptMeta,
		keptStatus,
		offlineNeeds,
		queuedStatus,
		tries
	} from '$lib/library/downloads';
	import { m } from '$lib/paraglide/messages';
	import { bytes, num, upper } from '$lib/i18n/format';
	import { readRoom, roomLeft, type Room } from '$lib/web/room';
	import KeepAsk from '$lib/components/web/KeepAsk.svelte';
	import { clock } from '$lib/library/tracking';
	import { offline } from '$lib/offline.svelte';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import { engineState } from '$lib/web/engine-state.svelte';
	import { live, watchQueue } from '$lib/downloads-live.svelte';

	/**
	 * The download queue (doc/DOWNLOADS.md). Failures first, with RETRY and
	 * ✕; then series in the queue's order, each opening (by URL, so without
	 * script too) on ↑ TO THE TOP, CANCEL N and its next chapters; then a
	 * server's books kept offline, by series, with CANCEL N alone. What
	 * finished is the NEW shelf's, linked from the band.
	 */
	let { data, form } = $props();
	const v = $derived(data.view);
	const kept = $derived(data.kept);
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
	const paused = $derived(!!v && !v.running);
	const newHref = resolve('/') + '?shelf=new';
	// Live, but quiet: the band's bar moves; anything else reads the page again.
	$effect(() => {
		if (!v || !offline.online) return;
		// In a browser the queue runs in the tab that leads: another one took over,
		// so the old one's stream has ended and what it said is old.
		void engineState.now?.since;
		return watchQueue(() => void refreshUnlessLeaving());
	});
	let ledSince = engineState.now?.since ?? null;
	$effect(() => {
		const since = engineState.now?.since ?? null;
		if (since === null || since === ledSince) return;
		ledSince = since;
		void refreshUnlessLeaving();
	});
	/** The downloading chapter's progress, live when the stream has it. */
	const progress = $derived.by(() => {
		const d = v?.downloading;
		if (!d) return null;
		const l = live.downloading;
		return l && l.chapterId === d.chapterId
			? { fraction: l.fraction, page: l.page, pages: l.pages || d.pages }
			: { fraction: d.progress, page: Math.round(d.progress * d.pages), pages: d.pages };
	});
	/**
	 * How much is kept here and what downloads may still use, on a device that is
	 * the server too (doc/DOWNLOADS.md, "A full device waits"). In a tab the
	 * browser says, asked again whenever the queue is read again: a chapter
	 * landed, or one went. On THIS PHONE the app has said it.
	 */
	let room = $state.raw<Room | null>(null);
	$effect(() => {
		if (data.space !== 'browser' || !data.recent) return;
		void readRoom().then((r) => (room = r));
	});
	const space = $derived(
		data.space === 'browser' ? room && { used: room.used, left: roomLeft(room) } : data.space
	);
	/** A size said even when it is nothing, which is what a full device has left. */
	const size = (n: number) => bytes(n, { zero: '0 MB' });
	const spaceLine = $derived(
		!space
			? ''
			: space.left === null
				? m.downloads_space_used({ used: size(space.used) })
				: m.downloads_space({ used: size(space.used), left: size(space.left) })
	);
	/** Why everything waits, in KEEP ON PHONE's words for the same states. */
	const waitTitle = $derived.by(() => {
		if (!v?.waits) return '';
		const n = count(v.queued);
		if (v.waits.why === 'wifi') return m.keep_band_wifi({ n });
		if (v.waits.why === 'limit') return m.keep_band_limit({ limit: bytes(v.waits.limit), n });
		return m.keep_band_full({ n });
	});
	const chapterLabel = (n: number, name: string) =>
		n >= 0 ? m.downloads_chapter_n({ n: formatNumber(n) }) : name || m.downloads_chapter();
	const seriesCount = (n: number) => m.downloads_n_series({ count: n, n: num(n) });
</script>

<svelte:head><title>{m.downloads_head()}</title></svelte:head>

<div class="downloads">
	<TopBar label={m.downloads_bar_label()}>
		{#snippet left()}
			<a class="cell" href={resolve('/')} aria-label={m.downloads_back_library()} use:backLink>←</a>
		{/snippet}
		{#snippet middle()}
			<h1 class="title">{m.name_downloads()}</h1>
		{/snippet}
		{#snippet right()}
			{#if v && (v.queued > 0 || paused)}
				<!-- RESUME is the cell in accent while paused. -->
				<form method="POST" action={paused ? '?/resume' : '?/pause'} use:enhance class="cell-form">
					<button type="submit" class="cell" class:acc={paused} disabled={!offline.online}
						>{paused ? m.keep_resume() : m.keep_pause()}</button
					>
				</form>
			{/if}
		{/snippet}
	</TopBar>
	<!-- The way back to GET STARTED, while FIRST READ's trip lasts (doc/ONBOARDING.md). -->
	<StartTrail start={data.start} />

	{#if refusal}
		<Band title={refusal} detail={m.refused_nothing()} ondismiss={dropAnswer} />
	{/if}

	{#if __WEB_EDITION__ && ((v && v.queued > 0) || kept.books > 0)}
		<!-- A library never asked about (an import, a picked folder) is asked about once it downloads. -->
		<KeepAsk />
	{/if}

	{#if !data.here || data.stuck}
		<!-- Said above a queue an older build filled, which is still listed, so it can be emptied. -->
		<NotYet
			what="download"
			label={m.not_yet_download()}
			line={m.not_yet_download_line()}
			sub={m.not_yet_read_from_series()}
		/>
	{/if}

	{#if !offline.online}
		<Banner kind="info" title={m.downloads_offline()} detail={offlineNeeds(__WEB_EDITION__)} />
	{/if}

	{#if data.down}
		<!-- Not answering: one of the few places that names the engine. -->
		<Banner
			kind="info"
			title={engineDownLine(__WEB_EDITION__)}
			detail={m.downloads_since({ at: clock(data.down.since) })}
		/>
	{:else if v && v.waits && !paused}
		<!-- Out of room, or on mobile data: everything waits, and goes on by itself when that ends. -->
		<Banner kind="info" title={waitTitle} detail={spaceLine || m.keep_band_room()} />
	{:else if v && v.downloading && !paused}
		{@const d = v.downloading}
		{@const p = progress ?? { fraction: d.progress, page: 0, pages: 0 }}
		{@const pages = p.pages > 0 ? ` · ${p.page} / ${p.pages}` : ''}
		<!-- The phone's band keeps the chapter and the counts, and drops the rest. -->
		<div class="long">
			<Banner
				kind="progress"
				title={m.downloads_downloading_title({ title: upper(d.title) })}
				detail="{m.downloads_ch({ n: formatNumber(d.number) })}{pages}"
				progress={p.fraction}
				meta="{m.downloads_n_queued({ n: count(v.queued) })} · {seriesCount(v.series)}{spaceLine &&
					` · ${spaceLine}`}"
				metaRight={m.downloads_last_hour({
					count: data.recent.hour,
					n: count(data.recent.hour)
				})}
				cell={m.downloads_new_cell()}
				cellHref={newHref}
			/>
		</div>
		<div class="short">
			<Banner
				kind="progress"
				title={m.downloads_downloading_title({ title: upper(d.title) })}
				detail={m.downloads_ch({ n: formatNumber(d.number) })}
				progress={p.fraction}
				meta={m.downloads_n_queued({ n: count(v.queued) })}
				metaRight={m.downloads_in_hour_short({ n: count(data.recent.hour) })}
				cell={m.downloads_new_cell()}
				cellHref={newHref}
			/>
		</div>
	{:else if v && paused && v.queued > 0}
		<Banner
			kind="info"
			title={m.downloads_paused({ n: count(v.queued) })}
			detail={v.pausedAt ? m.downloads_since({ at: clock(v.pausedAt) }) : undefined}
		/>
	{/if}
	{#if v && v.downloadingEpisode && !paused && !data.down}
		{@const d = v.downloadingEpisode}
		<!-- The episode lane: minutes an episode, so its share. -->
		<Banner
			kind="progress"
			title="{m.downloads_downloading_title({ title: upper(d.title) })} · {m.downloads_ep({
				n: formatNumber(d.number)
			})}"
			detail="{Math.round(d.progress * 100)}%"
			progress={d.progress}
			meta="{m.downloads_n_queued({ n: count(v.queued) })} · {seriesCount(v.series)}"
			metaRight={m.downloads_in_last_hour({ n: count(data.recent.hour) })}
			cell={m.downloads_new_cell()}
			cellHref={newHref}
		/>
	{/if}

	{#if v && v.failures.length > 0}
		<SectionLabel index={1} text={m.downloads_section_failed()} top={18}>
			{#snippet right()}
				<form method="POST" action="?/retry" use:enhance class="inline-form">
					<input type="hidden" name="all" value="1" />
					<span>{v.failures.length} ·</span>
					<button type="submit" class="link" disabled={!offline.online}
						>{m.downloads_retry_all()}</button
					>
				</form>
			{/snippet}
		</SectionLabel>
		<ol class="fails">
			{#each v.failures as f (f.chapterId)}
				<li class="fail">
					<div class="f-text">
						<div class="f-t">{f.title} · {chapterLabel(f.number, f.name)}</div>
						<!-- How it failed, in a word, and how often it tried; why, for an
						     episode whose host said, which may take a second line. -->
						<div class="f-m" class:said={f.why}>
							<span class="f-why">{m.downloads_status_failed()}</span>{f.why ? ` · ${f.why}` : ''} ·
							<span class="f-n">{tries(f.tries)}</span>
						</div>
					</div>
					<form method="POST" action="?/retry" use:enhance class="cell-form">
						<input type="hidden" name="chapter" value={f.chapterId} />
						<button type="submit" class="f-act" disabled={!offline.online}
							>{m.downloads_retry()}</button
						>
					</form>
					<form method="POST" action="?/drop" use:enhance class="cell-form">
						<input type="hidden" name="chapter" value={f.chapterId} />
						<button
							type="submit"
							class="f-act x"
							aria-label={m.downloads_drop_label()}
							disabled={!offline.online}>✕</button
						>
					</form>
				</li>
			{/each}
		</ol>
	{/if}

	{#if v && v.groups.length > 0}
		{@const episodes = v.groups.filter((g) => g.episodes)}
		{@const chapters = v.groups.filter((g) => !g.episodes)}
		{@const first = v.failures.length > 0 ? 2 : 1}
		<!-- Episodes and chapters share the screen, each its own lane (doc/ANIME.md, "Downloading"). -->
		{#if episodes.length}
			<SectionLabel
				index={first}
				text={m.downloads_section_episodes()}
				top={v.failures.length > 0 ? 24 : 18}
			>
				{#snippet right()}<span
						>{m.downloads_in_order({ n: count(episodes.reduce((n, g) => n + g.count, 0)) })}</span
					>{/snippet}
			</SectionLabel>
			{@render groupList(episodes)}
		{/if}
		{#if chapters.length}
			<SectionLabel
				index={episodes.length ? first + 1 : first}
				text={episodes.length ? m.downloads_section_chapters() : m.downloads_section_queue()}
				top={episodes.length || v.failures.length > 0 ? 24 : 18}
			>
				{#snippet right()}<span
						>{m.downloads_in_order({
							n: count(episodes.length ? chapters.reduce((n, g) => n + g.count, 0) : v.queued)
						})}</span
					>{/snippet}
			</SectionLabel>
			{@render groupList(chapters)}
		{/if}
		{#if v.more > 0}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path -->
			<a class="more-series" href={withParam(page.url, 'more', '1')} data-sveltekit-noscroll
				>{m.downloads_more_series({ count: v.more, n: count(v.more) })}</a
			>
		{/if}
	{/if}

	{#if kept.groups.length > 0}
		{@const before = !v
			? 0
			: (v.failures.length > 0 ? 1 : 0) +
				(v.groups.some((g) => g.episodes) ? 1 : 0) +
				(v.groups.some((g) => !g.episodes) ? 1 : 0)}
		<!-- A server's books kept offline (doc/OPDS.md, "Kept offline"): their own lane, a
		     book at a time per server, which PAUSE does not hold. No ↑ TO THE TOP, RETRY or ✕:
		     a book's TRY AGAIN is its own page's, and CANCEL N is the series page's CANCEL. -->
		<SectionLabel index={before + 1} text={m.downloads_section_kept()} top={before ? 24 : 18}>
			{#snippet right()}<span>{m.downloads_in_order({ n: count(kept.books) })}</span>{/snippet}
		</SectionLabel>
		<ol class="groups kept">
			{#each kept.groups as g (g.series.id)}
				<li class="group" class:open={g.open}>
					<div class="g-row">
						{#if g.series.opens}
							<!-- eslint-disable svelte/no-navigation-without-resolve -- seriesHref() resolves -->
							<a
								class="g-cov"
								href={seriesHref(g.series.id)}
								aria-label={m.downloads_open_series({ title: g.series.title })}
							>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<Cover
									src={coverSrc(g.series.id, g.series.cover)}
									hue={g.series.hue}
									width={44}
									height={62}
								>
									{#if g.series.hidden}<span class="hidden-badge">{m.downloads_hidden()}</span>{/if}
								</Cover>
							</a>
						{:else}
							<!-- A browsing record's book (read from a server's page) has no series screen. -->
							<span class="g-cov"
								><Cover
									src={coverSrc(g.series.id, g.series.cover)}
									hue={g.series.hue}
									width={44}
									height={62}
								>
									{#if g.series.hidden}<span class="hidden-badge">{m.downloads_hidden()}</span>{/if}
								</Cover></span
							>
						{/if}
						<div class="g-text">
							<div class="g-t">{g.series.title}</div>
							<div class="g-m">
								{#if g.active}<span class="now">{m.downloads_now()}&nbsp;</span>{/if}<span
									>{keptMeta(g)}</span
								>
							</div>
						</div>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path -->
						<a
							class="g-more"
							href={g.open
								? withParam(page.url, 'open', null)
								: withParam(page.url, 'open', String(g.series.id))}
							data-sveltekit-noscroll
							data-sveltekit-replacestate>{g.open ? m.downloads_less() : m.cover_more()}</a
						>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
					{#if g.open}
						<div class="g-acts one">
							<form method="POST" action="?/keepCancel" use:enhance class="cell-form">
								<input type="hidden" name="series" value={g.series.id} />
								<button type="submit" disabled={!offline.online}
									>{m.downloads_cancel_n({ n: count(g.count) })}</button
								>
							</form>
						</div>
						{#each g.books as b (b.entryId)}
							<div class="g-ch">
								<span class="c-n">{b.label}</span>
								<span class="c-t">{b.name}</span>
								<span class="c-s"
									>{#if b.state === 'too-big'}<span class="long">{keptStatus(b, kept.disk)}</span
										><span class="short">{keptStatus(b, kept.disk, true)}</span>{:else}{keptStatus(
											b,
											kept.disk
										)}{/if}</span
								>
							</div>
						{/each}
						{#if g.count > g.books.length}
							<div class="g-rest">
								{m.downloads_rest_in_order({ n: count(g.count - g.books.length) })}
							</div>
						{/if}
					{/if}
				</li>
			{/each}
		</ol>
	{/if}

	{#snippet groupList(list: NonNullable<typeof v>['groups'])}
		<ol class="groups">
			{#each list as g (g.mangaId)}
				<li class="group" class:open={g.open}>
					<div class="g-row">
						{#if g.series}
							<!-- eslint-disable svelte/no-navigation-without-resolve -- seriesHref() resolves -->
							<a
								class="g-cov"
								href={seriesHref(g.series.id)}
								aria-label={m.downloads_open_series({ title: g.title })}
							>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<Cover
									src={coverSrc(g.series.id, g.series.cover)}
									hue={g.series.hue}
									width={44}
									height={62}
								>
									{#if g.series.hidden}<span class="hidden-badge">{m.downloads_hidden()}</span>{/if}
								</Cover>
							</a>
						{:else}
							<span class="g-cov"><Cover width={44} height={62} /></span>
						{/if}
						<div class="g-text">
							<div class="g-t">{g.title}</div>
							<div class="g-m">
								{#if g.active && !paused}<span class="now long">{m.downloads_now()}&nbsp;</span
									>{/if}<span>{m.downloads_n_queued({ n: count(g.count) })}</span><span class="long"
									>{g.span ? ` · ${g.span}` : ''}</span
								>
							</div>
						</div>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- withParam() keeps the current, resolved path -->
						<a
							class="g-more"
							href={g.open
								? withParam(page.url, 'open', null)
								: withParam(page.url, 'open', String(g.mangaId))}
							data-sveltekit-noscroll
							data-sveltekit-replacestate>{g.open ? m.downloads_less() : m.cover_more()}</a
						>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
					{#if g.open}
						<div class="g-acts">
							<form method="POST" action="?/top" use:enhance class="cell-form">
								<input type="hidden" name="manga" value={g.mangaId} />
								<button type="submit" disabled={!offline.online}>{m.downloads_to_top()}</button>
							</form>
							<form method="POST" action="?/cancel" use:enhance class="cell-form">
								<input type="hidden" name="manga" value={g.mangaId} />
								<button type="submit" disabled={!offline.online}
									>{m.downloads_cancel_n({ n: count(g.count) })}</button
								>
							</form>
						</div>
						{#each g.chapters as c, i (i)}
							<div class="g-ch">
								<span class="c-n">{c.number >= 0 ? formatNumber(c.number) : ''}</span>
								<span class="c-t"
									>{c.name ||
										(g.episodes
											? m.downloads_episode_n({ n: formatNumber(c.number) })
											: chapterLabel(c.number, c.name))}</span
								>
								<!-- QUEUED, or what it waits for: a phone keeps NO ROOM and the size,
								     so the title keeps its room beside the number's column. -->
								<span class="c-s"
									>{#if c.room?.need}<span class="long">{queuedStatus(c.room)}</span><span
											class="short">{queuedStatus(c.room, true)}</span
										>{:else}{queuedStatus(c.room)}{/if}</span
								>
							</div>
						{/each}
						{#if g.count > g.chapters.length}
							<div class="g-rest">
								{m.downloads_rest_in_order({ n: count(g.count - g.chapters.length) })}
							</div>
						{/if}
					{/if}
				</li>
			{/each}
		</ol>
	{/snippet}

	{#if v && v.queued === 0 && v.failures.length === 0 && kept.books === 0 && data.here}
		<!-- Empty. A queue of hidden series alone draws this too, with reveal off; a
		     server's book listed above is something downloading, so it never does. -->
		<section class="empty">
			<div class="empty-label">{m.downloads_empty_label()}</div>
			<h2>{m.downloads_empty_h()}</h2>
			<p>{m.downloads_empty_p()}</p>
		</section>
		<div class="recent-row">
			<span
				>{m.downloads_recent_day({ n: count(data.recent.day) })}{spaceLine &&
					` · ${spaceLine}`}</span
			>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
			<a href={newHref}>{m.downloads_new_shelf()}</a>
		</div>
	{/if}
</div>

<style>
	.downloads {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-height: calc(100dvh - var(--banner-h, 0px));
		--x-w: 56px;
		--num-w: 80px;
	}
	@media (max-width: 599px) {
		.downloads {
			--x-w: 44px;
			--num-w: 60px;
		}
	}
	.cell {
		display: flex;
		align-items: center;
		height: 100%;
		padding: 0 var(--pad);
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 16px var(--font-mono);
		text-decoration: none;
		cursor: pointer;
	}
	.cell-form .cell {
		font-size: 14px;
	}
	.cell.acc {
		background: var(--accent);
		color: var(--on-accent);
	}
	.cell:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.cell-form {
		display: flex;
	}
	.title {
		margin: 0;
		padding: 0 18px;
		font: 500 16px var(--font-mono);
	}
	/* The phone keeps a queued series' count and drops the rest. */
	.short {
		display: none;
	}
	@media (max-width: 599px) {
		.long {
			display: none;
		}
		.short {
			display: block;
		}
	}
	.inline-form {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		letter-spacing: inherit;
		cursor: pointer;
	}
	.link:disabled {
		opacity: 0.35;
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: var(--hairline);
	}
	/* FAILED, without a new colour: full ink at 500 and a 3px ink rule. */
	.fail {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.f-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px var(--pad);
	}
	.f-t {
		font: 500 16px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.f-m {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.f-m.said {
		white-space: normal;
	}
	.f-n {
		white-space: nowrap;
	}
	.f-why {
		color: var(--text-1);
		font-weight: 500;
	}
	.f-act {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 var(--pad);
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	@media (max-width: 599px) {
		.f-act {
			padding: 0 14px;
		}
	}
	.f-act.x {
		width: var(--x-w);
		padding: 0;
		font-size: 14px;
		color: var(--text-2);
	}
	.f-act:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.group {
		border-bottom: var(--hairline);
	}
	.group.open {
		background: var(--surface-panel);
	}
	.g-row {
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 10px var(--pad);
	}
	.g-cov {
		position: relative;
		flex-shrink: 0;
		display: block;
	}
	.hidden-badge {
		position: absolute;
		top: 0;
		left: 0;
		padding: 2px 3px;
		background: var(--reveal);
		color: var(--on-reveal);
		font: 500 9px/1 var(--font-mono);
	}
	.g-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.g-t {
		font: 500 16px var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.g-m {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.g-m .now {
		color: var(--text-1);
	}
	.g-more {
		flex-shrink: 0;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
		text-decoration: none;
	}
	.g-acts {
		display: grid;
		grid-template-columns: 1fr 1fr;
		min-height: 52px;
		border-top: var(--hairline);
		border-bottom: var(--hairline);
	}
	.g-acts .cell-form + .cell-form {
		border-left: var(--hairline);
	}
	/* A kept series' one action, CANCEL N, takes the row. */
	.g-acts.one {
		grid-template-columns: 1fr;
	}
	.g-acts button {
		flex: 1;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.g-acts button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.g-ch {
		display: flex;
		align-items: center;
		height: 44px;
		border-bottom: var(--hairline);
	}
	.c-n {
		width: var(--num-w);
		flex-shrink: 0;
		box-sizing: border-box;
		padding-left: var(--pad);
		font: 500 14px var(--font-mono);
		color: var(--text-2);
	}
	.c-t {
		flex: 1;
		min-width: 0;
		font: 400 15px var(--font-sans);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.c-s {
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		white-space: nowrap;
	}
	.g-rest {
		display: flex;
		align-items: center;
		height: 44px;
		padding: 0 var(--pad);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.more-series {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
		text-decoration: none;
	}
	.empty {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 48px var(--pad);
	}
	.empty-label {
		font: 500 13px var(--font-mono);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.empty h2 {
		margin: 0;
		font: 500 20px/1.3 var(--font-sans);
	}
	.empty p {
		margin: 0;
		font: 400 15px/1.5 var(--font-sans);
		color: var(--text-prose);
		text-wrap: pretty;
	}
	.recent-row {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-top: var(--hairline);
		border-bottom: var(--hairline);
	}
	.recent-row span {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.recent-row a {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: var(--hairline);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
	}
</style>
