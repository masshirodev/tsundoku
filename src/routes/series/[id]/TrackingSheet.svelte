<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { navigating } from '$app/state';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { mayLeave, type PrivacyFacts } from '$lib/cache/privacy';
	import { formSave, lostWords, saveKeys, saves, stillShown } from '$lib/saves.svelte';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { anilistUrl, malUrl, viaLabel, type SeasonRow } from '$lib/library/catalogue';
	import { kindUnit } from '$lib/library/kinds';
	import { unitWord } from '$lib/i18n/kinds';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { Kind } from '$lib/library/types';
	import { ago, clock, SERVICE_NAME, STATUSES, statusLabel } from '$lib/library/tracking';
	import { ranobeLines } from '$lib/library/ranobe';
	import type { LinkState } from '$lib/server/catalogue';
	import type { SeasonTrack, Tracking } from '$lib/server/tracking';
	import type { RanobeSeries } from '$lib/server/ranobe-review';
	import {
		entryWords,
		listState,
		mainList,
		seasonCellTag,
		seasonWords,
		sheetSeason,
		type SheetAt
	} from './lists';

	/**
	 * EDIT's sheet (doc/TRACKING.md). It is the entry's home: ENTRY holds OPEN ↗,
	 * CHANGE and UNLINK, which left the row; STATUS, set once for both
	 * catalogues, sends at once; PROGRESS is each catalogue's, from the reading
	 * or watching here. DONE only closes. No SCORE: the RATING row is the score.
	 *
	 * An anime edits one season at a time: a tab per season, opening on
	 * the line EDIT was pressed on, and a change goes to that season's entries
	 * only. A flat list, or a show of one season, has no tabs and names no
	 * season anywhere: its one "season" is 0 inside, never on screen.
	 *
	 * On Ranobe's line it is the same sheet without STATUS to set: Ranobe works
	 * the status out from the reads, and the RATING row and FAV are what it gets.
	 *
	 * STATUS is a save of the device's outbox (doc/OFFLINE.md, "Saves on it"):
	 * `tracking:<series>:<season|all>`, posted to `?/tracking`. On the
	 * self-hosted app one that got no answer waits on the device, drawn pressed
	 * and dashed, so STATUS stays live with the workstation out; the rest of
	 * the sheet still needs it.
	 *
	 * OPEN ↗ needs the entry's own kind: a linked anime's entries are AniList's
	 * and MAL's `/anime/` ones, and `/manga/23` is another work.
	 */
	let {
		open,
		at,
		tracking,
		link,
		ranobe = null,
		kind,
		seasons = null,
		seriesId,
		linksHref,
		offline = false,
		facts: saveFacts = () => ({ hidden: true, reveal: false, incognito: false }),
		onclose
	}: {
		open: boolean;
		/** The line EDIT was pressed on. */
		at: SheetAt;
		tracking: Tracking | null;
		/** AniList's link, for a comic's ENTRY; an anime's comes from `seasons`. */
		link: LinkState | null;
		ranobe?: RanobeSeries | null;
		/** The entry's kind, for OPEN ↗ (`link.linked.kind`, else the series'). */
		kind: Kind;
		/** An anime's seasons, for the tabs and each season's ENTRY; null for a comic. */
		seasons?: SeasonRow[] | null;
		seriesId: number;
		linksHref: string;
		offline?: boolean;
		/** Who may leave a STATUS waiting on this device; without it none waits. */
		facts?: () => PrivacyFacts;
		onclose: () => void;
	} = $props();

	const anime = $derived(!!seasons && seasons.length > 0);
	const tabbed = $derived(anime && (seasons?.length ?? 0) > 1);
	let picked = $state<number | null>(null);
	// Every opening starts on the line it was opened from.
	$effect(() => {
		if (open) picked = at.list === 'anilist' ? at.season : null;
	});
	// The one rule the lists row also asks, to say a lost tap on its season's line.
	const seasonNo = $derived(sheetSeason(picked, seasons, tracking?.openSeason));
	/** The season's own rows: its link (ENTRY) and its facts (STATUS, PROGRESS). */
	const sv = $derived(
		seasonNo === null ? null : (seasons?.find((s) => s.season === seasonNo) ?? null)
	);
	const st = $derived<SeasonTrack | null>(
		seasonNo === null ? null : (tracking?.seasons?.find((s) => s.season === seasonNo) ?? null)
	);
	const facts = $derived(st ? st.facts : (tracking?.facts ?? []));
	/** What this sheet calls the season, or nothing on a flat list. */
	const words = $derived(seasonWords(seasonNo, tabbed));

	// ---- ENTRY -----------------------------------------------------------------
	const entry = $derived.by(() => {
		if (anime) {
			const l = sv?.link ?? null;
			return l
				? {
						title: l.title,
						anilistId: l.anilistId,
						malId: l.malId,
						via: l.via,
						format: l.format,
						country: null,
						episodes: l.episodes,
						year: l.year,
						entryKind: kind
					}
				: null;
		}
		const l = link?.linked ?? null;
		return l
			? {
					title: l.title,
					anilistId: l.anilistId,
					malId: l.malId,
					via: l.via as string,
					format: l.format,
					country: l.country,
					episodes: null,
					year: l.year,
					entryKind: l.kind ?? kind
				}
			: null;
	});
	const entryMeta = $derived(
		entry
			? [
					entry.anilistId ? `ANILIST ${entry.anilistId}` : '',
					entry.malId ? `MAL ${entry.malId}` : '',
					entryWords(entry.format, entry.country),
					entry.episodes ? m.series_lists_episodes({ n: num(entry.episodes) }) : '',
					entry.year ? String(entry.year) : ''
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);
	const openHref = $derived(
		entry
			? entry.anilistId
				? anilistUrl(entry.anilistId, entry.entryKind)
				: entry.malId
					? malUrl(entry.malId, entry.entryKind)
					: null
			: null
	);
	/** CHANGE and FIND: the review, on this season when the show has several. */
	const findHref = $derived(
		`${linksHref}?series=${seriesId}${tabbed && seasonNo !== null ? `&season=${seasonNo}` : ''}`
	);

	// ---- STATUS and PROGRESS ------------------------------------------------------
	/** Sends nothing: hidden, cover-only, the wrong kind, or a kind AniList doesn't track. */
	const untracked = $derived.by(() => {
		if (!tracking || !entry) return m.series_tracking_nothing_to_set();
		if (tracking.hidden) return m.series_lists_hidden_off_lists();
		if (st ? st.wrongKind : link?.linked?.wrongKind) return m.series_lists_wrong_kind();
		if (st ? st.coverOnly : tracking.coverOnly) return m.series_lists_cover_only();
		if (!tracking.catalogueTracks)
			return ranobe?.configured
				? m.series_lists_tracked_on_ranobe()
				: m.series_lists_not_tracked_here();
		return null;
	});
	const signed = $derived(
		facts
			.filter((f) => f.linked && f.signedIn)
			.map((f) => SERVICE_NAME[f.service])
			.join(` ${m.many_and()} `)
	);
	const linkedNames = $derived(
		facts
			.filter((f) => f.linked)
			.map((f) => SERVICE_NAME[f.service])
			.join(` ${m.many_and()} `)
	);
	const statusKey = $derived(saveKeys.tracking(seriesId, anime ? seasonNo : null));
	const statusWaits = $derived(saves.waitingValue(statusKey)?.status ?? null);
	const status = $derived(statusWaits ?? listState(facts)?.status ?? null);
	/**
	 * The last STATUS tap got no answer and could not wait (`saves.lost`):
	 * nothing changed and nothing will be sent, so the sheet says so under
	 * STATUS, and the lists row on its season's line (or the fold that holds
	 * it, `foldWord`), until a tap of it again. Both find the key through
	 * `sheetSeason`, so the row's line is the season tapped, not the line
	 * EDIT was pressed on.
	 */
	const statusLost = $derived(saves.lost(statusKey));
	/** Offline, STATUS is live only where it may wait: never with reveal or incognito on. */
	const statusOff = $derived(offline && !mayLeave(saveFacts()));
	/**
	 * Settled before `update`, which would put the error page up for a POST
	 * nobody answered; one that waits skips it, and the waiting status is
	 * drawn from the device.
	 */
	const statusSent: SubmitFunction = ({ formData, controller }) => {
		const fields: Record<string, string> = { status: String(formData.get('status') ?? '') };
		for (const k of ['season', 'part'] as const) {
			const v = formData.get(k);
			if (v !== null) fields[k] = String(v);
		}
		const url = `${resolve('/series/[id]', { id: String(seriesId) })}?/tracking`;
		const asked = saveFacts();
		const settle = formSave(statusKey, controller);
		const shown = stillShown(navigating);
		return async ({ result, update }) => {
			if ((await settle(result, url, fields, asked)) === 'queued') return;
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (!shown()) return;
			// Nobody answered and it could not wait: `update` would put the error
			// page up over the series screen. The stored status stays drawn, and
			// `statusLost` says it was not saved, here and on the lists row.
			if (result.type === 'error' && result.status === undefined) return;
			await update();
		};
	};
	/** "EP." on an anime's season, "CH." on a comic: the registry's unit. */
	const unit = $derived(
		`${unitWord(kindUnit(anime ? kind : (link?.linked?.kind ?? kind)).short)}.`
	);
	/** "EP." in the reader's language, for a season's own words. */
	const ep = $derived(`${unitWord('EP')}.`);
	const rows = $derived(
		facts
			.filter((f) => f.linked)
			.map((f) => {
				const media =
					(f.service === 'anilist' ? entry?.anilistId : entry?.malId) ??
					tracking?.links.find((l) => l.service === f.service)?.mediaId ??
					0;
				const of = 'of' in f && typeof f.of === 'number' ? f.of : null;
				return {
					service: f.service,
					a: f.state
						? [
								f.state.progress ? `${unit} ${f.state.progress}` : m.series_tracking_not_started(),
								of ? m.series_tracking_of({ total: of }) : '',
								f.state.score ? String(Math.round(f.state.score)) : ''
							]
								.filter(Boolean)
								.join(' · ')
						: m.series_lists_not_on_list(),
					b: !f.signedIn
						? m.cloud_not_signed_in()
						: f === mainList(facts)
							? m.series_tracking_signed_in_main()
							: m.series_tracking_signed_in(),
					href:
						f.service === 'anilist'
							? anilistUrl(media, entry?.entryKind ?? kind)
							: malUrl(media, entry?.entryKind ?? kind)
				};
			})
	);
	/** The season's own short word under its tab: "COMPLETED", "EP. 8 / 24", "NOT LINKED". */
	function tabWord(t: SeasonTrack | undefined, row: SeasonRow): string {
		if (!row.link) return m.series_tracking_tab_not_linked();
		const main = t ? listState(t.facts) : null;
		if (!main) return m.series_lists_not_listed();
		// The English status is compared below; it is tracking.ts' word, drawn as it is.
		const label = statusLabel(main.status ?? 'reading', true);
		const of = t?.facts.find((f) => f.linked)?.of ?? null;
		const where = main.progress > 0 ? `${ep} ${main.progress}${of ? ` / ${of}` : ''}` : '';
		return label === 'COMPLETED' ? label : where || label;
	}

	// ---- Ranobe's sheet ------------------------------------------------------------
	const rnb = $derived(at.list === 'ranobe');
	const rnbTrack = $derived(
		ranobe ? ranobeLines(ranobe.facts, { now: Date.now(), offline, ago, clock }) : null
	);
	const rnbWord = $derived(
		ranobe?.facts.remote?.status
			? ranobe.facts.remote.status.replace(/_/g, ' ').toUpperCase()
			: m.series_tracking_not_in_library()
	);
	const rnbScope = $derived(
		(seasons?.length ?? 0) > 1
			? m.series_lists_one_entry_all({ count: seasons!.length, n: num(seasons!.length) })
			: m.series_tracking_one_for_series()
	);
	const title = $derived(
		rnb
			? 'RANOBE'
			: [tabbed && seasonNo !== null ? seasonCellTag(seasonNo) : '', linkedNames || 'ANILIST']
					.filter(Boolean)
					.join(' · ')
	);
</script>

<Sheet {open} {onclose} label={m.series_tracking_label()}>
	<div class="head sheet-head">
		<div class="ti">{title}</div>
		<button type="button" class="done" onclick={onclose}>{m.browse_done()}</button>
	</div>

	{#if rnb && ranobe}
		<div class="sl">
			<div>{m.series_tracking_entry()}</div>
			<div class="r">{rnbScope}</div>
		</div>
		<div class="blk">
			{#if ranobe.link}
				<div class="ent">
					<div class="t">{ranobe.link.title}</div>
					<div class="m">{ranobe.link.meta}</div>
				</div>
				<div class="cells">
					<a class="c" href={ranobe.link.href} target="_blank" rel="noopener noreferrer external"
						>RANOBE ↗</a
					>
					{#if offline}
						<span class="c dim" aria-disabled="true">{m.folder_change()}</span>
						<span class="c dim" aria-disabled="true">{m.links_unlink()}</span>
					{:else}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
						<a class="c" href="{linksHref}?series={seriesId}&service=ranobe">{m.folder_change()}</a>
						<form method="POST" action="?/unlinkRanobe" use:enhance class="cf">
							<button type="submit" class="c">{m.links_unlink()}</button>
						</form>
					{/if}
				</div>
			{:else}
				<div class="ent"><div class="t mu">{m.series_lists_title_not_on_ranobe()}</div></div>
			{/if}
		</div>
		<div class="sl"><div>{m.edit_fact_status()}</div></div>
		<div class="note">
			<b>{m.series_tracking_worked_out({ word: rnbWord })}</b>
			{m.series_tracking_ranobe_gets()}
		</div>
		{#if rnbTrack}
			<div class="sl"><div>{m.library_sort_progress()}</div></div>
			<div class="blk">
				<div class="pr">
					<div class="k">RANOBE</div>
					<div class="v">
						<span>{rnbTrack.lines[0].l.replace(/^RANOBE · /, '')}</span>
						{#if rnbTrack.lines[0].r}<span class="d">{rnbTrack.lines[0].r}</span>{/if}
					</div>
				</div>
			</div>
		{/if}
		<div class="note">
			{m.series_tracking_unlink_decision()}
		</div>
	{:else}
		{#if tabbed && seasons}
			<!-- One season at a time (Track Calls, question 2): a tab each, opening on the
			     line EDIT was pressed on. The tab's own word says where that season is. -->
			<div class="sl">
				<div>{m.series_tracking_season()}</div>
				<div class="r">{m.series_tracking_opened_on()}</div>
			</div>
			<div
				class="tabs"
				role="tablist"
				aria-label={m.series_tracking_season_aria()}
				style:grid-template-columns="repeat({seasons.length}, minmax(0, 1fr))"
			>
				{#each seasons as row (row.season)}
					<button
						type="button"
						role="tab"
						class="tab"
						aria-selected={row.season === seasonNo}
						class:on={row.season === seasonNo}
						onclick={() => (picked = row.season)}
					>
						<span class="no">{seasonCellTag(row.season)}</span>
						<span class="w"
							>{tabWord(
								tracking?.seasons?.find((s) => s.season === row.season),
								row
							)}</span
						>
					</button>
				{/each}
			</div>
		{/if}

		<div class="sl">
			<div>{m.series_tracking_entry()}</div>
			<div class="r">{entry ? viaLabel(entry.via) : ''}</div>
		</div>
		<div class="blk">
			{#if entry}
				<div class="ent">
					<div class="t">{entry.title}</div>
					<div class="m">{entryMeta}</div>
				</div>
				<div class="cells">
					{#if openHref}
						<a class="c" href={openHref} target="_blank" rel="noopener noreferrer external"
							>{m.links_open()}</a
						>
					{/if}
					{#if offline}
						<span class="c dim" aria-disabled="true">{m.folder_change()}</span>
						<span class="c dim" aria-disabled="true">{m.links_unlink()}</span>
					{:else}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
						<a class="c" href={findHref}>{m.folder_change()}</a>
						<!-- The sheet closes on UNLINK, so the band's UNDO is in sight. -->
						<form
							method="POST"
							action="?/unlink"
							use:enhance={() =>
								async ({ result, update }) => {
									await update();
									if (result.type === 'success') onclose();
								}}
							class="cf"
						>
							{#if tabbed && seasonNo !== null}
								<!-- The season the tab is on; a show of one season names none, and its UNLINK takes every part. -->
								<input type="hidden" name="season" value={seasonNo} />
							{/if}
							<button type="submit" class="c">{m.links_unlink()}</button>
						</form>
					{/if}
				</div>
			{:else}
				<div class="ent"><div class="t mu">{m.series_lists_title_not_linked()}</div></div>
				<div class="cells">
					{#if offline}
						<span class="c dim" aria-disabled="true">{m.series_lists_find()}</span>
					{:else}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
						<a class="c" href={findHref}>{m.series_lists_find()}</a>
					{/if}
				</div>
			{/if}
		</div>

		{#if untracked}
			<div class="sl"><div>{m.edit_fact_status()}</div></div>
			<div class="note">{untracked}</div>
		{:else}
			<div class="sl">
				<div>{m.edit_fact_status()}</div>
				<div class="r">
					{signed
						? m.series_tracking_goes_to({ names: signed })
						: m.series_tracking_nothing_signed_in()}
				</div>
			</div>
			{#if signed}
				<form method="POST" action="?/tracking" use:enhance={statusSent} class="sts">
					{#if anime && seasonNo !== null}
						<!-- One season's entry, named even when it is the only one: a part's
						     send must not reach its sibling. -->
						<input type="hidden" name="season" value={seasonNo} />
						<input type="hidden" name="part" value={st?.part ?? 1} />
					{/if}
					{#each STATUSES as s (s)}
						<button
							type="submit"
							class="st"
							name="status"
							value={s}
							disabled={statusOff}
							class:on={s === status}
							class:waits={s === statusWaits}
							aria-pressed={s === status}>{statusLabel(s, anime)}</button
						>
					{/each}
				</form>
				{#if statusLost}
					<div class="note lost" role="status">{lostWords()}</div>
				{/if}
			{:else}
				<div class="note">
					{m.series_tracking_sign_in_first({
						settings: m.name_settings(),
						catalogues: m.settings_s_catalogues()
					})}
				</div>
			{/if}

			<div class="sl">
				<div>{m.library_sort_progress()}</div>
				<div class="r">
					{anime
						? [
								words.subject,
								st && st.parts.length > 1
									? m.series_tracking_in_each_part()
									: m.series_tracking_from_watching()
							]
								.filter(Boolean)
								.join(' ')
						: m.series_tracking_from_reading()}
				</div>
			</div>
			<div class="blk">
				{#each rows as r (r.service)}
					<div class="pr">
						<div class="k">{SERVICE_NAME[r.service]}</div>
						<div class="v"><span>{r.a}</span><span class="d">{r.b}</span></div>
						<a class="o" href={r.href} target="_blank" rel="noopener noreferrer external"
							>{m.links_open()}</a
						>
					</div>
				{/each}
				{#if st && st.other}
					<!-- The season's other part is named, so a part completed at EP. 12 reads as
					     expected beside the one being watched (Track Calls, "question 3"). -->
					<div class="pr">
						<div class="k">{m.series_lists_part({ part: st.other.part })}</div>
						<div class="v">
							<span>
								{[
									st.other.state ? statusLabel(st.other.state, true) : m.series_lists_not_listed(),
									st.other.progress > 0
										? st.other.of
											? m.series_lists_progress_of({
													unit: ep,
													progress: st.other.progress,
													total: st.other.of
												})
											: `${ep} ${st.other.progress}`
										: ''
								]
									.filter(Boolean)
									.join(' · ')}
							</span>
						</div>
					</div>
				{/if}
			</div>

			<div class="note">
				{#if anime}
					<p>
						{tabbed
							? m.series_tracking_change_goes_tabbed({ scope: words.scope })
							: m.series_tracking_change_goes({ scope: words.scope })}
					</p>
					<p>{m.series_tracking_season_sends()}</p>
					<p>
						{tabbed ? m.series_tracking_rating_season_tabbed() : m.series_tracking_rating_season()}
					</p>
				{:else}
					<p>{m.series_tracking_change_goes({ scope: m.series_lists_scope_both() })}</p>
					<p>{m.series_tracking_chapter_forward()}</p>
					<p>{m.series_tracking_rating_both()}</p>
				{/if}
			</div>
		{/if}
	{/if}
</Sheet>

<style>
	/* Transcribed from the design: its literals,
	   colours from tokens. The spacing is hand-set and on no ladder: leave it. */
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: 1px solid var(--line-1);
	}
	.ti {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 16px;
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.done {
		display: flex;
		align-items: center;
		padding: 0 18px;
		border: 0;
		border-left: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.sl {
		flex-shrink: 0;
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 18px 16px 8px;
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.sl .r {
		font-weight: 400;
		letter-spacing: 0.02em;
		text-align: right;
	}
	.blk {
		flex-shrink: 0;
		margin: 0 16px;
		border: 1px solid var(--line-1);
		display: flex;
		flex-direction: column;
	}
	.ent {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 12px 14px;
	}
	.ent .t {
		font: 500 15px/1.3 var(--font-sans);
	}
	.ent .t.mu {
		color: var(--text-2);
	}
	.ent .m {
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.cells {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		min-height: 48px;
		border-top: 1px solid var(--line-1);
	}
	.cf {
		display: flex;
	}
	.c {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 12px;
		border: 0;
		border-right: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
	}
	.cells > :last-child,
	.cells > :last-child .c {
		border-right: 0;
	}
	.c.dim {
		opacity: 0.35;
		cursor: default;
	}
	.tabs {
		flex-shrink: 0;
		display: grid;
		margin: 0 16px;
		border: 1px solid var(--line-1);
	}
	.tab {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		min-height: 52px;
		padding: 8px 10px;
		border: 0;
		border-right: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.tab:last-child {
		border-right: 0;
	}
	.tab .no {
		font: 500 12px var(--font-mono);
	}
	.tab .w {
		font: 400 11px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tab.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tab.on .w {
		color: var(--text-inverse);
	}
	.sts {
		flex-shrink: 0;
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		margin: 0 16px;
		border: 1px solid var(--line-1);
	}
	.st {
		min-height: 48px;
		border: 0;
		border-right: 1px solid var(--line-1);
		border-bottom: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	/* By type, not child: an anime's two hidden fields come first in the form. */
	.st:nth-of-type(3n) {
		border-right: 0;
	}
	.st.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.st:disabled {
		opacity: 0.35;
		cursor: default;
	}
	/* Waiting on the device: pressed, and dashed, Index's "not stored yet". */
	.st.waits {
		outline: 1px dashed var(--text-inverse);
		outline-offset: -5px;
	}
	.pr {
		display: flex;
		align-items: stretch;
		min-height: 52px;
		border-bottom: 1px solid var(--line-1);
	}
	.pr:last-child {
		border-bottom: 0;
	}
	.k {
		width: 84px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 12px;
		border-right: 1px solid var(--line-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.v {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		padding: 8px 12px;
		font: 500 13px var(--font-mono);
	}
	.v .d {
		font-weight: 400;
		color: var(--text-2);
	}
	.o {
		display: flex;
		align-items: center;
		padding: 0 14px;
		border-left: 1px solid var(--line-1);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
	}
	.note {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 16px;
		font: 400 12px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.note b {
		font-weight: 500;
		color: var(--text-1);
	}
	/* Under STATUS, tight to its grid: the word is about the tap just made. */
	.note.lost {
		padding-top: 8px;
		color: var(--text-1);
	}
	.note p {
		margin: 0;
	}
</style>
