<script lang="ts">
	import { editionHere } from '$lib/web/room';
	import { SERVER_OUT, catalogueOut, noAnswer, noChange, nobodyAnswered } from '$lib/web/words';
	import { backLink, entryBehind } from '$lib/back';
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { coverSrc } from '$lib/library/links';
	import { coverPlaceholder, hueFor } from '$lib/library/cover';
	import {
		anilistUrl,
		candidateKind,
		isAnime,
		isExact,
		matchTitles,
		parsePasted
	} from '$lib/library/catalogue';
	import { langWord, parseRanobeUrl } from '$lib/library/ranobe';
	import { parseTmdbUrl } from '$lib/library/tmdb';
	import { catalogueType } from '$lib/library/catalogues';
	import { seasonTag } from '$lib/library/anime';
	import { SvelteMap } from 'svelte/reactivity';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';
	import { dismissed, mayDismiss } from '$lib/components/chrome/Band.svelte';
	import { offline } from '$lib/offline.svelte';
	import type { QueuedFrom, ReviewCandidate } from '$lib/server/catalogue';
	import type { RanobeReviewCandidate, Sibling } from '$lib/server/ranobe-review';
	import type { TmdbReviewCandidate } from '$lib/server/tmdb-links';
	import type {
		LinkClaim,
		RefusedPick,
		RelationOffer,
		SeasonUndoFacts
	} from '$lib/server/season-links';

	/**
	 * The link review (doc/LINKS.md, doc/RANOBE.md): one series at a time, the
	 * candidates a catalogue found for it, none of them for certain. Nothing is
	 * preselected: a match under another title is the user's to judge, so a tap
	 * chooses one and LINK makes it. Each decision is carried out at once; UNDO
	 * takes the last one back.
	 *
	 * An item is AniList's, Ranobe's or TMDB's (a film or a show). The
	 * two that are not AniList's arrive with THIS SERIES' rows and the searched
	 * line already drawn (`rows`, `searchedLine`). A novel unsure on both comes up twice,
	 * Ranobe first. Ranobe's LINK may offer the same work to the series with
	 * the same title before a volume number.
	 *
	 * `?series=` is one series only (FIND or CHANGE on its screen): deciding
	 * goes back to it, but for LINK N SEASONS, which stays with its UNDO.
	 */
	let { data } = $props();

	type Item = (typeof data.items)[number];
	/** One season of an anime, when FIND opened the page on one. */
	// Any LINK N SEASONS redraws it from the workstation's answer,
	// and its UNDO from a fresh read (`redrawSeason`).
	// svelte-ignore state_referenced_locally
	let season = $state(data.season);
	/** The rest of the show, from the entry just linked: ticked where the counts agree. */
	// svelte-ignore state_referenced_locally
	let relations = $state<RelationOffer[] | null>(data.relations ?? null);
	// svelte-ignore state_referenced_locally
	let pickedSeasons = $state<number[]>(ticked(data.relations ?? []));
	/**
	 * Whether the offer on screen follows a LINK made on this page, rather than
	 * coming with the page's load (EDIT on a linked season). Only then
	 * is the season's decision made, so only then does NOT NOW leave.
	 */
	let offerFromLink = $state(false);
	/**
	 * The seasons the relations tick, each once: a split season's two parts
	 * are both ticked and are one season, so the count, the
	 * button and the band never say two for it.
	 */
	function ticked(offers: RelationOffer[]): number[] {
		return [...new Set(offers.filter((o) => o.ticked).map((o) => o.season))];
	}
	type Service = Item['service'];
	type Cand = ReviewCandidate | RanobeReviewCandidate | TmdbReviewCandidate;
	const SERVICE_NAME: Record<Service, string> = {
		anilist: 'ANILIST',
		ranobe: 'RANOBE',
		tmdb: 'TMDB'
	};
	/** An AniList candidate: the only kind with seasons, parts and MAL. */
	const isAni = (c: Cand): c is ReviewCandidate => 'anilistId' in c;

	/** An item's place in the queue: a novel can be in it once per catalogue. */
	// An anime's item is one season's, so its season is part of its place.
	const qk = (i: { service: Service; seriesId: number; season?: number }) =>
		`${i.service}:${i.seriesId}${i.season !== undefined ? `:${i.season}` : ''}`;
	/** "SEASON 2 · ", for a band about a decision on one season of an anime; '' otherwise. */
	const seasonWord = (on: { no: number } | null) =>
		on ? `${m.links_season({ no: on.no })} · ` : '';
	const keyOf = (c: Cand) => ('key' in c ? c.key : String(c.anilistId));
	const hrefOf = (c: Cand) =>
		'href' in c
			? c.href
			: anilistUrl(c.anilistId, candidateKind(c) === 'anime' ? 'anime' : 'manga');

	// svelte-ignore state_referenced_locally
	const byKey = new SvelteMap(data.items.map((i) => [qk(i), i]));
	// svelte-ignore state_referenced_locally
	const total = data.items.length;
	// svelte-ignore state_referenced_locally
	let single = $state(data.single);
	// The queue is this visit's: SKIP sends a series to the back of it.
	// svelte-ignore state_referenced_locally
	let queue = $state<string[]>(data.items.map(qk));
	let done = $state(0);
	let busy = $state(false);
	let failed = $state<string | null>(null);
	/** The workstation answered that the catalogue couldn't be reached. */
	let nonet = $state<Service | null>(null);

	type UndoKind = 'link' | 'none' | 'search' | 'many' | 'suggest' | 'seasons';
	type Undo = {
		title: string;
		detail: string;
		/** What the workstation is asked to take back; null: nothing to take back (SKIP). */
		undo: {
			kind: UndoKind;
			service: Service;
			series: number;
			/** An anime's season and part it acted on: UNDO takes that one back. */
			season?: number;
			part?: number;
			was?: QueuedFrom;
			many?: number[];
			/** LINK N SEASONS' UNDO: the seasons the post wrote, as they stood. */
			facts?: SeasonUndoFacts;
			/**
			 * The act's claim, as its answer gave it (doc/UNDO.md): LINK's link,
			 * a search's moment, a decision's. Opaque here: posted back as it came,
			 * and the workstation takes back only what still matches it.
			 */
			claim?: unknown;
		} | null;
		before: { queue: string[]; done: number };
		/** A search's UNDO: the series as it was before, candidates and all. */
		restore?: Item;
		/** LINK N MORE's UNDO: the siblings as they were drawn. */
		restoreMany?: Item[];
	};
	let undo = $state<Undo | null>(null);

	const item = $derived<Item | null>(queue.length ? (byKey.get(queue[0]) ?? null) : null);
	/**
	 * The season a decision is about: the page's own on `?series=`, or
	 * the one the queue's item is for -- the queue holds an anime an item a
	 * season. Posted with LINK, NONE OF THESE, SKIP, SEARCH AGAIN and
	 * their UNDO, so the workstation never falls back to a default season.
	 */
	const at = $derived<{ no: number; part: number } | null>(
		season
			? { no: season.no, part: season.part }
			: item && 'season' in item && item.season !== undefined
				? { no: item.season, part: item.part ?? 1 }
				: null
	);
	/**
	 * The season the screen names: the page's own on `?series=`, or a
	 * queue item's, from season 1 up. Season 0 is a flat list, the whole run,
	 * so it names none, on the page's own season as on a queue item's (or its
	 * LINK would read `LINK A TO SEASON 0`); it still posts its
	 * season (`at`), which is the whole show's row.
	 */
	const named = $derived<{ no: number } | null>(
		season && season.no > 0 ? { no: season.no } : !season && at && at.no > 0 ? at : null
	);
	/**
	 * Whether a season's LINK stays on the page for the rest of the show: only
	 * when there is a rest. A show with one season (a flat list, or one
	 * numbered season) has none to offer, so its LINK goes back to the series
	 * as a comic's does, and the new link shows on the LINK row (staying, a LINK
	 * that worked would look like it hadn't, the item still on screen).
	 */
	const staysForTheRest = $derived(!!season && season.of > 1);
	/**
	 * The season's second part by hand (`&part=2`, opened by `+ A SECOND
	 * PART`): where it starts and part 1's entry. Its LINK, UNLINK and their
	 * UNDO act on part 2, and it goes back to the series.
	 */
	const second = $derived(season?.part === 2 && season.second ? season.second : null);
	/**
	 * `FROM EP. n`, filled from part 1's count (the design's `FROM EP. 13`). The
	 * schema keeps no start for a part (part 2 begins after part 1's count), so
	 * another `n` is refused here and at the workstation, saying where it starts.
	 */
	// svelte-ignore state_referenced_locally
	let fromEp = $state(String(data.season?.second?.from ?? ''));
	const fromWhy = $derived(
		second && Number(fromEp.trim()) !== second.from
			? m.links_from_why({ after: num(second.after), from: num(second.from) })
			: null
	);
	/** `+ A SECOND PART`: under a linked season whose part 1 leaves episodes over. */
	const addSecond = $derived(
		!!season &&
			season.part === 1 &&
			!!single?.linked &&
			!!season.second &&
			!season.second.linked &&
			!!item
	);
	/**
	 * Part 2, once linked, from the season's own page: a row naming its entry
	 * and the way to its page, where its UNLINK and CHANGE are. A full load, as
	 * `+ A SECOND PART`'s, so that page opens on part 2's own state.
	 */
	const toSecond = $derived(!!season && season.part === 1 && !!season.second?.linked && !!item);
	const secondHref = $derived(
		item && season ? `${resolve('/links')}?series=${item.seriesId}&season=${season.no}&part=2` : ''
	);
	const ranobe = $derived(item?.service === 'ranobe');
	const tmdb = $derived(item?.service === 'tmdb');
	const name = $derived(item ? SERVICE_NAME[item.service] : '');
	let chosen = $state<string | null>(null);
	let searching = $state(false);
	let pasting = $state(false);
	let query = $state('');
	let pasteText = $state('');
	let pasted = $state<Cand | null>(null);
	let pasteNote = $state<string | null>(null);
	/** A pasted entry another season holds: said so, and LINK stays dimmed. */
	let pastedHeld = $state<string | null>(null);

	/** THE SAME WORK FOR THESE?: after a Ranobe LINK, until decided. */
	let sibs = $state<{
		work: string;
		title: string;
		series: number;
		rows: Sibling[];
		picked: number[];
	} | null>(null);

	// A new series starts clean: nothing chosen, the panels shut.
	let shown = $state<string | null>(null);
	$effect.pre(() => {
		const k = item ? qk(item) : null;
		if (k === shown) return;
		shown = k;
		chosen = null;
		pasted = null;
		pastedHeld = null;
		pasteText = '';
		pasteNote = null;
		searching = false;
		pasting = data.paste && k !== null;
		query = item ? editedTitle(item) : '';
	});

	/** SEARCH AGAIN's field starts from the title, with a "..." Mihon cut it to taken off. */
	function editedTitle(i: Item): string {
		return i.cutShort ? i.title.replace(/\s*(\.\.\.|…)$/, '') : i.query;
	}

	/** The server is out of reach. A catalogue that is, is `nonet`, and LINK still works. */
	const off = $derived(offline.serverOut);
	/** Hidden series are never searched: only a pasted link. */
	const noSearch = $derived(!!single?.hidden);
	const cands = $derived<Cand[]>(
		pasted ? [pasted] : ((item?.candidates as Cand[] | undefined) ?? [])
	);
	const letter = (i: number) =>
		String.fromCharCode(65 + (pasted ? (item?.candidates.length ?? 0) : i));
	const selected = $derived(cands.find((c) => keyOf(c) === chosen) ?? null);
	const selectedLetter = $derived(
		selected ? letter(cands.findIndex((c) => keyOf(c) === chosen)) : ''
	);

	// ---- the workstation -------------------------------------------------------------------
	const API: Record<Service, string> = {
		anilist: resolve('/api/links'),
		ranobe: resolve('/api/links/ranobe'),
		tmdb: resolve('/api/links/tmdb')
	};
	async function post(service: Service, body: object): Promise<Response | null> {
		try {
			const r = await fetch(API[service], {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			return nobodyAnswered(editionHere(), r) ? null : r;
		} catch {
			return null;
		}
	}
	/** Why a decision didn't happen: the catalogue unreachable, refusing, or no answer at all. */
	const failText = (r: Response | null, service: Service, what = m.links_nothing_changed()) =>
		r?.status === 503
			? m.links_fail_no_answer({ service: SERVICE_NAME[service], what })
			: r?.status === 422
				? m.links_fail_refused({ service: SERVICE_NAME[service], what })
				: r?.status === 409
					? // Not this season's to take: another season of the show holds the
						// entry, or it is no longer among the candidates.
						m.links_fail_not_offered({ what })
					: noChange(editionHere());

	/**
	 * A decision that ends the review of one series goes back to it. The review
	 * is over, so it never stays behind the series: when the series is the
	 * entry behind (it opened FIND here), a step back, with the layout's TO LINK
	 * count asked again first, since a popstate reruns the series' own load but
	 * not the layout's; otherwise the series in this entry's place. Pushed, the
	 * series' ← would step back onto a finished review.
	 */
	async function backToSeries(id: number) {
		const href = resolve('/series/[id]', { id: String(id) });
		const b = entryBehind();
		if (b && new URL(b.href).pathname === href) {
			await refreshToLink();
			history.back();
		} else await goto(href, { invalidateAll: true, replaceState: true });
	}

	/** One decision: sent, then the next series (or back to its screen, for one series). */
	async function decide(
		body: object,
		title: string,
		detail: string,
		kind: UndoKind | 'skip'
	): Promise<Record<string, unknown> | null> {
		if (!item || busy) return null;
		const it = item;
		const on = at;
		const before = { queue: [...queue], done };
		busy = true;
		failed = null;
		const r = await post(it.service, {
			series: it.seriesId,
			...(on ? { season: on.no, part: on.part } : {}),
			...body
		});
		busy = false;
		if (!r || !r.ok) {
			if (r?.status === 503) nonet = it.service;
			failed = failText(r, it.service);
			return null;
		}
		const answer = (await r.json().catch(() => ({}))) as Record<string, unknown>;
		const siblings = (answer.siblings as Sibling[] | undefined) ?? [];
		if (single && !siblings.length) {
			await backToSeries(it.seriesId);
			return null;
		}
		if (kind === 'skip') {
			queue = [...queue.slice(1), qk(it)];
			undo = { title, detail, undo: null, before };
			return answer;
		}
		queue = queue.slice(1);
		done += 1;
		undo = {
			title,
			detail,
			undo: {
				kind: kind as UndoKind,
				service: it.service,
				series: it.seriesId,
				// The season the decision was about: UNDO takes that one back, not
				// whichever the page happens to open on.
				...(on ? { season: on.no, part: on.part } : {}),
				was: kind === 'search' ? ((answer.was as QueuedFrom) ?? null) : undefined,
				claim: answer.claim
			},
			before
		};
		return answer;
	}

	async function undoLast() {
		const u = undo;
		if (!u?.undo || busy) return;
		busy = true;
		// A retry that succeeds must not leave the last failure up.
		failed = null;
		const r = await post(u.undo.service, {
			series: u.undo.series,
			undo: u.undo.kind,
			season: u.undo.season,
			part: u.undo.part,
			was: u.undo.was,
			many: u.undo.many,
			facts: u.undo.facts,
			claim: u.undo.claim
		});
		if (!r?.ok) {
			// A refusal says why (LINK N SEASONS' too). No answer at all has no body.
			const why = r
				? ((await r.json().catch(() => ({}))) as { message?: string }).message
				: undefined;
			failed = why ? `${why} · ${m.links_nothing_undone()}` : noChange(editionHere());
			// `undoSeasonLinks`' refusal when every part already stands as the
			// facts read it before the post: another tab's UNDO did this one's
			// work. The page ends as its own press would have, and the reason
			// stays in its own band. Any other refusal (LINKED OR DECIDED AGAIN
			// SINCE, also a 409) keeps the band and its UNDO, and nothing changed.
			if (r?.status === 409 && why === 'ALREADY UNDONE') await undone(u);
			else busy = false;
			return;
		}
		// A 200 that took nothing back (`{ ok: false }`): nothing of the act's
		// was there to take, a journal a restart forgot among them. Nothing
		// changed, so the page stays as it is, and the band says so instead
		// of drawing an UNDO that did not happen.
		const answer = (await r.json().catch(() => null)) as {
			ok?: boolean;
			undone?: number[];
			kept?: number[];
		} | null;
		if (answer?.ok === false) {
			busy = false;
			undo = null;
			failed = m.links_nothing_undone();
			return;
		}
		// LINK N MORE's UNDO takes back only the siblings still linked as it
		// left them: one linked again since (another tab, a pass) stays linked,
		// so it does not come back to the queue.
		const kept = new Set((answer?.kept ?? []).map((id) => `${u.undo!.service}:${id}`));
		await undone(
			kept.size
				? {
						...u,
						before: {
							queue: u.before.queue.filter((k) => !kept.has(k)),
							done: u.before.done + kept.size
						},
						restoreMany: u.restoreMany?.filter((i) => !kept.has(qk(i)))
					}
				: u
		);
	}

	/** The page after its UNDO took effect, here or in another tab. */
	async function undone(u: Undo) {
		// The season under the band came from LINK N SEASONS' answer, which this
		// UNDO has just taken back: its own other part may have been among the
		// picks. Still busy, so no decision can act on the old drawing.
		if (u.undo?.kind === 'seasons' && single && season) {
			await redrawSeason(u.undo.series, season.no);
			void refreshToLink();
		}
		busy = false;
		if (u.restore) byKey.set(qk(u.restore), u.restore);
		for (const i of u.restoreMany ?? []) byKey.set(qk(i), i);
		queue = u.before.queue;
		done = u.before.done;
		undo = null;
		sibs = null;
		shown = null;
		// The offers came from the link just taken back: they have no start any more.
		relations = null;
		pickedSeasons = [];
		offerFromLink = false;
	}

	/**
	 * The layout's TO LINK count, once the page stays after a write that moved
	 * it. ← SERIES steps back in history, and a popstate does not rerun the
	 * layout's load, so it would carry the old number. Only the layout's load
	 * depends on this, so it does not repeat the page's AniList walk.
	 */
	const refreshToLink = () => invalidate('tsundoku:scan');

	/** The page's season as the workstation has it now; unanswered, it stays as drawn. */
	async function redrawSeason(series: number, no: number) {
		const r = await fetch(`${resolve('/links/season')}?series=${series}&season=${no}`).catch(
			() => null
		);
		if (!r?.ok) return;
		// Outside /api/, so a lapsed session is a 303 to /login's HTML: a 200 here.
		const now = (await r.json().catch(() => null)) as {
			single: typeof single;
			season: typeof season;
		} | null;
		if (!now) return;
		single = now.single;
		season = now.season;
	}

	async function linkChosen() {
		if (!item || !selected) return;
		const c = selected;
		const it = item;
		if (isAni(c) && second && season) {
			await linkSecond(c, it.seriesId, season.no);
			return;
		}
		if (isAni(c) && season && staysForTheRest) {
			// A season linked: the page turns to the rest of the show, so it
			// stays rather than going back to the series. A one-season show has no
			// rest, and takes the plain LINK below, back to its screen.
			busy = true;
			failed = null;
			const before = { queue: [...queue], done };
			const r = await post(it.service, {
				series: it.seriesId,
				link: c.anilistId,
				pasted: !!pasted,
				season: season.no,
				part: season.part
			});
			busy = false;
			if (!r?.ok) {
				failed = failText(r, it.service);
				return;
			}
			const a = (await r.json().catch(() => ({}))) as {
				relations?: RelationOffer[];
				claim?: LinkClaim;
			};
			// No rest to show (AniList unreachable, or no chain neighbour inside the
			// show's seasons): staying would redraw the untouched review, so the LINK
			// goes back to the series as a one-season show's does.
			if (single && !a.relations?.length) {
				await backToSeries(it.seriesId);
				return;
			}
			relations = a.relations?.length ? a.relations : null;
			pickedSeasons = ticked(relations ?? []);
			offerFromLink = !!relations;
			chosen = null;
			undo = {
				// Season 0 (a flat part of a longer list) names no season.
				title: named
					? m.links_linked_season({ no: named.no, title: c.title.toUpperCase() })
					: m.links_linked({ title: c.title.toUpperCase() }),
				detail: `${c.ids} · ${m.links_send_starts()}`,
				undo: {
					kind: 'link',
					service: it.service,
					series: it.seriesId,
					season: season.no,
					part: season.part,
					claim: a.claim
				},
				before
			};
			return;
		}
		if ('tmdbId' in c) {
			decide(
				{ link: c.tmdbId, pasted: !!pasted },
				m.links_linked({ title: c.title.toUpperCase() }),
				`${c.ids} · ${catalogueType(it.kind) === 'movie' ? m.links_tmdb_runtime() : m.links_tmdb_seasons()}`,
				'link'
			);
			return;
		}
		if (isAni(c)) {
			decide(
				{ link: c.anilistId, pasted: !!pasted },
				// The queue's item names its season, and so does the band.
				m.links_linked({ title: `${seasonWord(named)}${c.title.toUpperCase()}` }),
				// What the cover pass LINK starts will draw, not whether a picture is
				// drawn now: a first page or a kept picture gives way to the link's
				// cover, and an entry with no cover gives nothing (doc/LINKS.md, "Covers").
				`${c.ids} · ${'coverFromLink' in it && it.coverFromLink && c.coverUrl ? m.links_cover_from_link() : m.links_cover_stays()}`,
				'link'
			);
			return;
		}
		const mapped = c.ids.endsWith('WEB NOVEL')
			? m.links_chapters_mapped()
			: m.links_volumes_mapped();
		const answer = await decide(
			{ link: c.work, pasted: !!pasted },
			m.links_linked({ title: c.title.toUpperCase() }),
			`RANOBE ${c.work.toUpperCase()} · ${mapped}`,
			'link'
		);
		const rows = (answer?.siblings as Sibling[] | undefined) ?? [];
		// The siblings as the review now draws them: the work first, chosen just now.
		for (const i of (answer?.items as Item[] | undefined) ?? []) byKey.set(qk(i), i);
		if (rows.length) sibs = { work: c.work, title: c.title, series: it.seriesId, rows, picked: [] };
	}

	/**
	 * LINK 3 SEASONS: the ticked entries written at once. The page stays, also
	 * from `?series=` and also after a full success (the one exception to
	 * "deciding goes back to the series"), because a multi-season write is the
	 * one that needs its UNDO. The band is the workstation's answer, never the
	 * page's own ticks: a pick another season holds is refused there, and the
	 * band says which, with the true count.
	 */
	async function linkSeasonsNow() {
		if (!item || busy || !relations || !pickedSeasons.length) return;
		const it = item;
		const before = { queue: [...queue], done };
		const picks = relations
			.filter((o) => o.ticked && !o.outside && pickedSeasons.includes(o.season))
			.map((o) => ({ season: o.season, part: o.part, anilistId: o.anilistId }));
		busy = true;
		failed = null;
		const r = await post(it.service, {
			series: it.seriesId,
			seasons: picks,
			...(single && season ? { season: season.no } : {})
		});
		busy = false;
		// `linked` and `of` are seasons, not parts: a pair is one.
		const a = (r ? await r.json().catch(() => ({})) : {}) as {
			linked?: number;
			of?: number;
			refused?: RefusedPick[];
			facts?: SeasonUndoFacts | null;
			review?: { single: typeof single; season: typeof season } | null;
		};
		const refused = a.refused ?? [];
		if (!r?.ok) {
			failed = refused.length
				? `${m.links_nothing_linked()} · ${refusedLine(refused)}`
				: failText(r, it.service);
			return;
		}
		const n = a.linked ?? 0;
		relations = null;
		offerFromLink = false;
		// On one series the page stays, so the season it is on is drawn as
		// it now stands -- linked, its LINK row naming the entry -- not as the
		// review it opened on. After a partial link the band names the
		// season still to do.
		if (single && a.review) {
			single = a.review.single;
			season = a.review.season;
			// The pasted entry and the open forms were the review's, before LINK.
			cancelPaste();
			searching = false;
			chosen = null;
		}
		if (single) void refreshToLink();
		if (!single) {
			queue = queue.slice(1);
			done += 1;
		}
		const of = a.of ?? n;
		undo = {
			// The noun agrees with the seasons offered (`of`), as it always has.
			title: `${m.links_linked_seasons({
				count: of,
				n: refused.length ? m.links_n_of({ n: num(n), of: num(of) }) : num(n)
			})} · ${it.title.toUpperCase()}`,
			detail: refused.length ? refusedLine(refused) : m.links_each_sends(),
			// The band takes back every season the post wrote, and only those.
			undo: a.facts
				? { kind: 'seasons', service: it.service, series: it.seriesId, facts: a.facts }
				: null,
			before
		};
	}

	/**
	 * NOT NOW on the rest of the show. After a LINK made here the season is
	 * linked, so for one series the page goes back to it (its LINK row shows
	 * the new link), never to the untouched review it came from. An offer that
	 * came with the page's load (EDIT on a linked season) follows no decision:
	 * NOT NOW closes it and stays, so the season's own tools (PASTE A LINK,
	 * UNLINK, LINK) are reachable. In the queue, the offer closes and the
	 * band's UNDO stays.
	 */
	async function notNow() {
		const id = item?.seriesId;
		const leave = offerFromLink;
		relations = null;
		pickedSeasons = [];
		offerFromLink = false;
		if (leave && single && id !== undefined) await backToSeries(id);
	}

	/**
	 * "SEASON 1 NOT LINKED · SEASON 3 HOLDS ITS ENTRY", for each season the
	 * workstation refused. A split season is refused whole, each of its
	 * parts carrying the season's one why, which is said once.
	 */
	const refusedLine = (refused: RefusedPick[]) =>
		[...new Set(refused.map((p) => p.why))].join(' · ');

	/** A ticket on one of the seasons the relations offered. */
	function toggleSeason(n: number) {
		pickedSeasons = pickedSeasons.includes(n)
			? pickedSeasons.filter((x) => x !== n)
			: [...pickedSeasons, n];
	}

	// ---- THE SAME WORK FOR THESE? ------------------------------------------
	const sibAll = $derived(!!sibs && sibs.picked.length === sibs.rows.length);
	function toggleSib(id: number) {
		if (!sibs) return;
		sibs.picked = sibs.picked.includes(id)
			? sibs.picked.filter((x) => x !== id)
			: [...sibs.picked, id];
	}
	async function notThese() {
		const id = sibs?.series;
		sibs = null;
		if (single && id !== undefined) await backToSeries(id);
	}
	async function linkMore() {
		const s = sibs;
		if (!s || !s.picked.length || busy) return;
		const before = { queue: [...queue], done };
		const restoreMany = s.picked
			.map((id) => byKey.get(`ranobe:${id}`))
			.filter((i): i is Item => !!i);
		busy = true;
		failed = null;
		const r = await post('ranobe', { series: s.series, many: s.picked, work: s.work });
		busy = false;
		if (!r?.ok) {
			failed = failText(r, 'ranobe');
			return;
		}
		const { linked, claim } = (await r.json()) as { linked: number[]; claim?: unknown };
		const gone = new Set(linked.map((id) => `ranobe:${id}`));
		queue = queue.filter((k) => !gone.has(k));
		done += linked.length;
		sibs = null;
		undo = {
			title: `${m.links_linked_series({ count: linked.length + 1, n: num(linked.length + 1) })} · ${s.title.toUpperCase()}`,
			detail: `RANOBE ${s.work.toUpperCase()} · ${m.links_volumes_mapped()}`,
			undo: { kind: 'many', service: 'ranobe', series: s.series, many: linked, claim },
			before,
			restoreMany
		};
		if (single) await backToSeries(s.series);
	}

	/**
	 * SEARCH AGAIN, at once, not queued for the next cover pass. A search the
	 * user runs never links: its candidates replace these, on the same series,
	 * even when there is only one, and the user presses LINK. Out of reach, it waits for the pass
	 * after all, and says so.
	 */
	let searchingNow = $state(false);
	async function searchAgain() {
		if (!item || !query.trim() || busy) return;
		const it = item;
		const on = at;
		const q = query.trim();
		const beforeQ = { queue: [...queue], done };
		busy = true;
		searchingNow = true;
		failed = null;
		const r = await post(it.service, {
			series: it.seriesId,
			search: q,
			...(on ? { season: on.no, part: on.part } : {})
		});
		busy = false;
		searchingNow = false;
		if (!r?.ok) {
			failed = noChange(editionHere());
			return;
		}
		const a = (await r.json()) as {
			outcome: 'found' | 'queued';
			found?: number;
			was?: QueuedFrom;
			item: Item | null;
			/** The search's claim, which its UNDO posts back. */
			claim?: unknown;
		};
		const back = {
			kind: 'search' as const,
			service: it.service,
			series: it.seriesId,
			// An anime's search is its season's: UNDO puts that season's back.
			...(on ? { season: on.no, part: on.part } : {}),
			was: a.was ?? undefined,
			claim: a.claim
		};
		if (a.outcome === 'queued') {
			nonet = it.service;
			queue = queue.slice(1);
			done += 1;
			undo = {
				title: m.links_queued({ query: q }),
				// AniList's search runs in the cover pass; Ranobe's in its own.
				detail:
					it.service === 'ranobe' ? m.links_ranobe_unreachable() : m.links_anilist_unreachable(),
				undo: back,
				before: beforeQ,
				restore: it
			};
			return;
		}
		if (a.item) byKey.set(qk(a.item), a.item);
		// Drawn afresh: the new candidates, nothing chosen, the panels shut.
		shown = null;
		undo = {
			title: `${m.links_searched_q({ query: q })} · ${found(a.found ?? 0)}`,
			detail: a.found
				? it.service === 'ranobe'
					? m.links_tap_one_to_link()
					: `${m.links_search_links_nothing()} · ${m.links_tap_one_to_link()}`
				: m.links_nothing_under_title(),
			undo: back,
			before: beforeQ,
			restore: it
		};
	}

	/**
	 * SUGGEST TO RANOBE: the EPUB's work and authors, sent through
	 * the app account, to wait for review on Ranobe. Ranobe is searched
	 * once more first: a work that arrived since comes back as candidates.
	 */
	async function suggestIt() {
		if (!item || busy || item.service !== 'ranobe') return;
		const it = item;
		const before = { queue: [...queue], done };
		busy = true;
		failed = null;
		const r = await post('ranobe', { series: it.seriesId, suggest: true });
		busy = false;
		if (!r?.ok) {
			if (r?.status === 503) nonet = 'ranobe';
			failed = failText(r, 'ranobe', m.links_nothing_sent());
			return;
		}
		const a = (await r.json()) as {
			outcome: 'suggested' | 'found';
			bundle?: number;
			found?: number;
			item: Item | null;
		};
		if (a.outcome === 'found') {
			if (a.item) byKey.set(qk(a.item), a.item);
			shown = null;
			undo = {
				title: `${m.links_ranobe_has_it()} · ${found(a.found ?? 0)}`,
				detail: `${m.links_nothing_suggested()} · ${m.links_tap_one_to_link()}`,
				undo: null,
				before
			};
			return;
		}
		if (single) {
			await backToSeries(it.seriesId);
			return;
		}
		queue = queue.slice(1);
		done += 1;
		undo = {
			title: `${m.links_suggested_to_ranobe()} · ${m.links_waits_review_there()}`,
			detail: `${m.links_bundle({ bundle: String(a.bundle) })} · ${m.links_linked_after_approve()}`,
			undo: { kind: 'suggest', service: 'ranobe', series: it.seriesId },
			before
		};
	}

	// FIND on a series never searched: searched as the review opens.
	let autoSearched = false;
	$effect(() => {
		if (autoSearched || !single || !item || item.searched || single.queued || noSearch || off)
			return;
		autoSearched = true;
		void searchAgain();
	});

	// ---- a pasted link, read as one candidate --------------
	let reading = 0;
	async function readPaste(text: string) {
		pasteText = text;
		pastedHeld = null;
		if (!item) return;
		const it = item;
		const r1 = it.service === 'ranobe';
		const t1 = it.service === 'tmdb';
		const ok = r1
			? parseRanobeUrl(text) !== null
			: t1
				? parseTmdbUrl(text) !== null
				: parsePasted(text, it.kind) !== null;
		if (!ok) {
			pasted = null;
			pasteNote = text.trim()
				? r1
					? m.links_not_ranobe_link()
					: t1
						? catalogueType(it.kind) === 'movie'
							? m.links_not_tmdb_film_link()
							: m.links_not_tmdb_show_link()
						: isAnime(it.kind)
							? m.links_not_anime_link()
							: m.links_not_manga_link()
				: null;
			return;
		}
		const mine = ++reading;
		pasteNote = m.links_reading();
		const r = await post(it.service, {
			series: it.seriesId,
			...(at ? { season: at.no, part: at.part } : {}),
			paste: text
		});
		if (mine !== reading) return;
		if (!r) {
			// Reading a paste changes nothing, so a lost answer is no answer, not
			// an unconfirmed change (SEARCH AGAIN, which records its search, is one).
			pasteNote = noAnswer(editionHere());
			return;
		}
		if (r.status === 503) {
			nonet = it.service;
			pasteNote = m.links_paste_no_answer({ service: SERVICE_NAME[it.service] });
			return;
		}
		if (!r.ok) {
			pasted = null;
			pasteNote = r1
				? m.links_no_ranobe_work()
				: t1
					? r.status === 422
						? catalogueType(it.kind) === 'movie'
							? m.links_link_is_show()
							: m.links_link_is_film()
						: m.links_no_tmdb_entry()
					: parsePasted(text, it.kind)?.service === 'mal'
						? m.links_no_mal_entry()
						: m.links_no_anilist_entry();
			return;
		}
		const { candidate, held } = (await r.json()) as { candidate: Cand; held?: string | null };
		pasted = candidate;
		chosen = keyOf(candidate);
		nonet = null;
		pastedHeld = held ?? null;
		pasteNote =
			'tmdbId' in candidate
				? m.links_read_as({ what: `TMDB ${candidate.tmdbId}` })
				: 'work' in candidate
					? m.links_read_as_ranobe({
							work: candidate.work.toUpperCase(),
							lang: langWord('en')
						})
					: (pastedHeld ?? m.links_read_as({ what: `ANILIST ${candidate.anilistId}` }));
	}
	function cancelPaste() {
		pasting = false;
		pasted = null;
		pastedHeld = null;
		pasteText = '';
		pasteNote = null;
		chosen = null;
	}

	// ---- actions -----------------------------------------------------------------------------
	/** `what` names the action in no language: the keyed eaches below key by it, not by the word. */
	type Act = { what: string; label: string; run: () => void; strong?: boolean; dim?: boolean };
	const netDim = $derived(off || (item !== null && nonet === item.service));
	const openSearch = () => ((searching = !searching), (pasting = false));
	/** The search field, to put the caret back in when SEARCH AGAIN is pressed while open. */
	let searchField = $state<HTMLInputElement | null>(null);
	function showSearch() {
		if (searching) {
			searchField?.focus();
			return;
		}
		searching = true;
		pasting = false;
	}
	const openPaste = () => ((pasting = !pasting), (searching = false));
	const notOn = () =>
		decide(
			{ none: true },
			`${m.links_not_on_ranobe()} · ${m.links_wont_ask_again()}`,
			`${m.links_nothing_sent()} · ${m.links_tracking_says_not_on()}`,
			'none'
		);
	const skipIt = () => decide({ skip: true }, m.links_skipped(), m.links_comes_up_later(), 'skip');
	const tools = $derived.by((): Act[] => {
		if (!item || pasted || !item.candidates.length) return [];
		return [
			{ what: 'search', label: m.links_search_again(), run: openSearch, dim: netDim || noSearch },
			{ what: 'paste', label: m.links_paste_a_link(), run: openPaste, dim: netDim },
			// A linked season's own UNLINK: gone, and no pass searches it again.
			// The series screen's EDIT on the season line comes here.
			...unlinkAct
		];
	});
	/**
	 * A linked season's own UNLINK, wherever the season's tools are drawn: in
	 * the tool row beside its candidates, or among the actions when it has
	 * none (a season linked by a pasted link was never searched).
	 */
	const unlinkAct = $derived<Act[]>(
		season && single?.linked
			? [{ what: 'unlink', label: m.links_unlink(), run: unlinkSeason, dim: netDim }]
			: []
	);

	/**
	 * LINK on a second part: part 2 written through the same action as
	 * every season's LINK, with where it starts. A refusal (another season
	 * holds the entry, or a start the schema cannot keep) says why, in the
	 * workstation's words; the link goes back to the series, where its line
	 * names the part.
	 */
	async function linkSecond(c: ReviewCandidate, seriesId: number, no: number) {
		if (busy || fromWhy) return;
		busy = true;
		failed = null;
		const r = await post('anilist', {
			series: seriesId,
			link: c.anilistId,
			pasted: !!pasted,
			season: no,
			part: 2,
			from: Number(fromEp.trim())
		});
		busy = false;
		if (!r?.ok) {
			const why =
				r?.status === 409
					? ((await r.json().catch(() => null)) as { message?: string } | null)?.message
					: null;
			failed =
				why && why !== 'not a candidate' && why !== 'another season holds that entry'
					? m.links_not_linked_why({ why })
					: failText(r, 'anilist');
			return;
		}
		await backToSeries(seriesId);
	}

	/** UNLINK on a season: its row goes. */
	async function unlinkSeason() {
		if (!item || !season || busy) return;
		const it = item;
		busy = true;
		failed = null;
		// A second part's UNLINK is part 2's alone.
		const r = await post(it.service, {
			series: it.seriesId,
			unlink: true,
			season: season.no,
			...(second ? { part: 2 } : {})
		});
		busy = false;
		if (!r?.ok) {
			failed = failText(r, it.service);
			return;
		}
		if (single) await backToSeries(it.seriesId);
	}
	const actions = $derived.by((): Act[] => {
		if (!item) return [];
		const link: Act = selected
			? {
					what: 'link',
					// The season the LINK writes: the page's, or the queue item's own.
					label: second
						? named
							? m.links_link_letter_season_part({ letter: selectedLetter, no: named.no })
							: m.links_link_letter_part({ letter: selectedLetter })
						: named
							? m.links_link_letter_season({ letter: selectedLetter, no: named.no })
							: m.links_link_letter({ letter: selectedLetter }),
					run: linkChosen,
					strong: true,
					dim: off || (!!pasted && !!pastedHeld) || !!fromWhy
				}
			: { what: 'link', label: m.links_tap_one_to_link(), run: () => {}, dim: true };
		if (pasted)
			return [{ what: 'cancel', label: m.chrome_cancel(), run: cancelPaste, dim: off }, link];
		// SEARCH AGAIN only opens the form, and a press while it is open only
		// puts the caret in its field: the search is the form's own SEARCH, below
		// it. Once this cell ran the search when open, so the second tap of a
		// double tap, or the press that opened it on a slow render, searched the
		// shown title nobody typed.
		const search: Act = {
			what: 'search',
			label: m.links_search_again(),
			run: showSearch,
			strong: searching,
			dim: netDim || noSearch
		};
		const paste: Act = {
			what: 'paste',
			label: m.links_paste_a_link(),
			run: openPaste,
			dim: netDim
		};
		// Ranobe with nothing found: NOT ON RANOBE settles it.
		if (!item.candidates.length && ranobe)
			return [
				...(single ? [] : [{ what: 'none', label: m.links_not_on_ranobe(), run: notOn, dim: off }]),
				search,
				paste
			];
		// SKIP too with nothing found, so a series with no answer yet doesn't
		// block the queue.
		if (!item.candidates.length)
			return [
				search,
				paste,
				...unlinkAct,
				...(single ? [] : [{ what: 'skip', label: m.links_skip(), run: skipIt, dim: off }])
			];
		// A second part settles nothing of the season: NOT NOW goes back to it.
		if (second)
			return [
				{
					what: 'not-now',
					label: m.links_not_now(),
					run: () => item && backToSeries(item.seriesId),
					dim: false
				},
				link
			];
		return [
			{
				what: 'none',
				label: m.links_none_of_these(),
				run: ranobe
					? notOn
					: () =>
							decide(
								{ none: true },
								`${m.links_none_of_these()} · ${seasonWord(named)}${m.links_wont_ask_again()}`,
								m.links_find_still_works(),
								'none'
							),
				dim: off
			},
			...(single ? [] : [{ what: 'skip', label: m.links_skip(), run: skipIt, dim: off }]),
			link
		];
	});
	const actionCols = $derived(
		pasted || !item?.candidates.length
			? pasted
				? '1fr 1.4fr'
				: actions.map(() => '1fr').join(' ')
			: actions.length === 3
				? '1fr 1fr 1.4fr'
				: '1fr 1.4fr'
	);

	const counter = $derived(
		item
			? m.links_counter({
					at: String(done + 1).padStart(2, '0'),
					total: String(total).padStart(2, '0')
				})
			: '00'
	);
	const back = $derived(
		single && item
			? {
					href: resolve('/series/[id]', { id: String(item.seriesId) }),
					label: m.links_back_series()
				}
			: { href: resolve('/'), label: m.name_library() }
	);
	/**
	 * A search the user has just run says "JUST NOW"; anything older is
	 * "EARLIER". `searched_at` is written by both the user and the pass, so it
	 * cannot say who searched, and the band must not claim the pass ran it.
	 */
	const when = (at: number | null, now: number) =>
		at !== null && now - at < 120_000 ? m.links_when_just_now() : m.links_when_earlier();
	/** "3 FOUND", the count in the reader's language. */
	const found = (n: number) => m.links_found({ count: n, n: num(n) });
	const searched = $derived(
		!item
			? ''
			: noSearch
				? m.links_hidden_never_searched()
				: 'searchedLine' in item
					? item.searchedLine
					: single?.queued
						? m.links_search_waits_cover_pass({ query: item.query })
						: !item.searched
							? m.links_not_searched_yet({ service: 'ANILIST' })
							: `${m.links_searched_anilist({ query: item.query, when: when(item.searchedAt, Date.now()) })} · ${found(item.found)}${item.found ? ` · ${m.links_tap_one_to_link()}` : ''}`
	);
	const hint = $derived(item?.cutShort ? m.links_hint_cut() : m.links_hint());
	/** THIS SERIES' rows: Ranobe's four, or AniList's. */
	const seriesRows = $derived.by((): { label: string; value: string }[] => {
		if (!item) return [];
		if ('rows' in item) return item.rows;
		return [
			// An Aniyomi source is the series' own; a manga's second name is the
			// site its files came from. One name when they are the same.
			{
				label: m.links_row_source(),
				value: [...new Set([item.sourceKind, item.source].filter(Boolean))].join(' · ')
			},
			{
				label: isAnime(item.kind) ? m.links_row_episodes() : m.links_row_chapters(),
				value: num(item.chapters)
			},
			{
				label: m.links_row_cover(),
				value: [item.cover.a, item.cover.b].filter(Boolean).join(' · ')
			}
		];
	});
	const candCount = $derived(
		pasted
			? isAni(pasted)
				? `ANILIST ${pasted.anilistId}`
				: pasted.ids
			: cands.length
				? ranobe
					? `${found(cands.length)} · ${m.links_a_work_not_edition()}`
					: `${
							item && item.found > cands.length
								? m.links_found({
										count: item.found,
										n: m.links_n_of({ n: num(cands.length), of: num(item.found) })
									})
								: found(cands.length)
						} · ${m.links_tap_one()}`
				: ranobe
					? `${m.links_novels()} · ${found(0)}`
					: found(0)
	);

	// The next series' candidate covers, fetched while this one is decided.
	$effect(() => {
		const next = queue[1] ? byKey.get(queue[1]) : null;
		for (const c of (next?.candidates as Cand[] | undefined) ?? [])
			if (c.coverUrl) new Image().src = c.coverUrl;
	});
</script>

<svelte:head><title>{m.links_page_title()}</title></svelte:head>

<div class="review">
	<header class="head">
		<a class="back" href={back.href} use:backLink={{ word: back.label }}
			>← <span data-back-word>{back.label}</span></a
		>
		<div class="heading">
			{#if named && second}
				<span class="long">{m.links_heading_part({ no: named.no })}</span><span class="short"
					>{m.links_heading_part_short({ no: named.no })}</span
				>
			{:else if named}
				<span class="long">{m.links_heading_season({ no: named.no })}</span><span class="short"
					>{m.links_heading_season_short({ no: named.no })}</span
				>
			{:else}
				<span class="long">{m.links_heading()}</span><span class="short">{m.name_to_link()}</span>
			{/if}
		</div>
		<div class="counter">{counter}</div>
	</header>

	{#if season && item}
		<!-- FIND on a season asks the anime catalogue with that season's own title:
		     the header says what was asked and what is compared. -->
		<div class="seasonbar">
			<div class="sb-a">{item.title.toUpperCase()}</div>
			<div class="sb-b">
				{named
					? `${m.links_season_of({ no: named.no, of: season.of })} · `
					: ''}{m.links_episodes_here({ count: season.aired, n: num(season.aired) })}{season.count >
				season.aired
					? ` ${m.links_and_recap({ n: num(season.count - season.aired) })}`
					: ''}{second
					? ` · ${m.links_part2_from({ from: num(second.from) })}`
					: season.parts.length > 1
						? ` · ${m.links_parts({ n: num(season.parts.length) })}`
						: ''}
			</div>
			<div class="sb-c">{m.links_asked_as({ title: season.title.toUpperCase() })}</div>
		</div>
	{/if}

	{#if off}
		<div class="band two" role="status">
			<div class="bt">
				<div class="line">{SERVER_OUT.linking}</div>
				<div class="line dim">{m.links_off_detail()}</div>
			</div>
		</div>
	{:else if nonet}
		<div class="band two" role="status">
			<div class="bt">
				<div class="line">{m.links_nonet({ service: SERVICE_NAME[nonet] })}</div>
				<div class="line dim">
					{catalogueOut(editionHere())}
				</div>
			</div>
		</div>
	{/if}

	{#if failed}
		<div class="band" role="alert"><div class="bt"><div class="line">{failed}</div></div></div>
	{/if}
	<!-- A failure takes the place of a band with nothing to take back (SKIP's), never of an UNDO. -->
	{#if undo && (undo.undo || !failed)}
		<div class="band" role="status">
			<div class="bt">
				<div class="line">{undo.title}</div>
				<div class="line dim">{undo.detail}</div>
			</div>
			{#if undo.undo}<button type="button" class="undo" onclick={undoLast}
					>{m.settings_undo()}</button
				>{/if}
			<!-- ✕ clears the band, and its UNDO goes with it: the decision stays (doc/BANDS.md). -->
			<button
				type="button"
				class="undo x"
				aria-label={m.band_dismiss()}
				onclick={(e) => {
					if (!mayDismiss(e.timeStamp)) return;
					undo = null;
					dismissed();
				}}>✕</button
			>
		</div>
	{/if}

	{#if sibs}
		<div class="sibs">
			<div class="sibhead">
				<div class="sibq">{m.links_same_work_q()}</div>
				<div class="siblead">{sibs.title}</div>
				<div class="sibwhy">
					{m.links_sib_why({ count: sibs.rows.length, n: num(sibs.rows.length) })}
				</div>
			</div>
			<div class="ch">
				<div>{m.links_sib_head()}</div>
				<div>
					{sibs.picked.length
						? m.links_tapped({ picked: num(sibs.picked.length), n: num(sibs.rows.length) })
						: `${num(sibs.rows.length)} · ${m.links_tap_the_ones()}`}
				</div>
			</div>
			<div class="siblist">
				{#each sibs.rows as r (r.seriesId)}
					{@const on = sibs.picked.includes(r.seriesId)}
					<button
						type="button"
						class="sib"
						class:on
						aria-pressed={on}
						onclick={() => toggleSib(r.seriesId)}
					>
						<span class="tickcell"><span class="tick">{on ? '✓' : ''}</span></span>
						<span class="sibcover" style:background={coverPlaceholder(hueFor(r.title))}></span>
						<span class="sibtext">
							<span class="sibtitle">{r.title}</span>
							<span class="sibmeta">{r.meta}</span>
						</span>
					</button>
				{/each}
			</div>
			<div class="sibnotes">
				<div>{m.links_sib_note_1()}</div>
				<div>{m.links_sib_note_2()}</div>
				<div>{m.links_sib_note_3()}</div>
			</div>
		</div>
		<div class="actions" style:grid-template-columns="1fr 1fr 1.4fr">
			<button type="button" class="first" disabled={busy} onclick={notThese}
				>{m.links_not_these()}</button
			>
			<button
				type="button"
				disabled={busy}
				onclick={() => sibs && (sibs.picked = sibAll ? [] : sibs.rows.map((r) => r.seriesId))}
				>{sibAll ? m.links_clear() : m.links_tap_all({ n: num(sibs.rows.length) })}</button
			>
			{#if sibs.picked.length}
				<button type="button" class="strong" disabled={busy || off} onclick={linkMore}
					>{m.links_link_more({ n: num(sibs.picked.length) })}</button
				>
			{:else}
				<button type="button" class="dim" disabled>{m.links_tap_the_ones()}</button>
			{/if}
		</div>
	{:else if !item}
		<section class="empty">
			<div class="label">{m.links_empty_label()}</div>
			<p>{m.links_empty_body()}</p>
			<a class="home" href={resolve('/')}>{m.links_back_to_library()}</a>
		</section>
	{:else}
		{#key qk(item)}
			<div class="body">
				<section class="series" aria-label={m.links_this_series_label()}>
					<div class="sl">{m.links_this_series()}</div>
					<div class="who">
						<div
							class="cover"
							class:none={!item.hasCover}
							style:background={item.hasCover ? coverPlaceholder(item.hue) : undefined}
						>
							{#if item.hasCover}
								<img src={coverSrc(item.seriesId, item.coverAt)} alt="" />
							{:else}
								<span class="nc">{m.links_no_cover()}</span>
							{/if}
						</div>
						<div class="id">
							<div class="meta">{kindName(item.kind)} · {item.sourceKind}</div>
							<div class="title">{item.title}</div>
							{#each item.alts as al (al)}<div class="alt">{al}</div>{/each}
						</div>
					</div>
					<div class="rows">
						{#each seriesRows as row, i (i)}
							<div class="r"><span class="rl">{row.label}</span><span>{row.value}</span></div>
						{/each}
						{#if second}
							<!-- The season's second part by hand: part 1 as it stands,
							     and where part 2 starts, filled from part 1's count. -->
							<div class="r">
								<span class="rl">{m.links_part_1()}</span>
								<span>{second.part1} · EP. 1 – {second.after}</span>
							</div>
							<div class="r from">
								<span class="rl">{m.links_from_ep()}</span>
								<span class="fromcell">
									<input
										type="text"
										inputmode="numeric"
										class="fromep"
										bind:value={fromEp}
										aria-label={m.links_from_ep_label()}
										autocomplete="off"
									/>
									<span class="fromnote"
										>{fromWhy ?? m.links_from_note({ from: num(second.from) })}</span
									>
								</span>
							</div>
						{/if}
						{#if single?.linked}
							<div class="r">
								<span class="rl">{second ? m.links_part_2() : m.links_linked_row()}</span>
								<span>{single.linked} · {m.links_new_link_replaces()}</span>
							</div>
						{/if}
						{#if addSecond}
							<!-- The design's BY HAND: a season a catalogue splits at an
							     episode its relations do not show. A full load, so the page
							     opens on part 2's own search. -->
							<div class="r">
								<span class="rl">{m.links_part_2()}</span>
								<span
									>{m.links_after_part_1({ after: num(season?.second?.after ?? 0) })}
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- secondHref is resolve('/links') with its query -->
									<a class="relink" href={secondHref} data-sveltekit-reload
										>{m.links_add_second()}</a
									></span
								>
							</div>
						{/if}
						{#if toSecond}
							<div class="r">
								<span class="rl">{m.links_part_2()}</span>
								<span
									>{season?.second?.name || m.links_linked_row()} · {m.links_from_ep_n({
										from: num(season?.second?.from ?? 0)
									})} ·
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- secondHref is resolve('/links') with its query -->
									<a class="relink" href={secondHref} data-sveltekit-reload
										>{m.links_go_to_part_2()}</a
									></span
								>
							</div>
						{/if}
						{#if single?.wrongKind}
							<div class="r">
								<span class="rl">{m.links_wrong_kind()}</span>
								<span
									>{m.links_wrong_kind_line()}
									<button
										type="button"
										class="relink"
										onclick={openSearch}
										disabled={netDim || noSearch}>{m.links_relink()}</button
									></span
								>
							</div>
						{/if}
					</div>
					{#if searched}<div class="searched">{searched}</div>{/if}
				</section>

				<div class="cands">
					<div class="ch">
						<div>
							{pasted
								? m.links_from_your_link()
								: ranobe
									? m.links_on_ranobe()
									: m.links_candidates()}
						</div>
						<div>{candCount}</div>
					</div>

					{#if cands.length}
						<div class="grid">
							{#each cands as c, i (keyOf(c))}
								{@const key = keyOf(c)}
								{@const on = chosen === key}
								{@const note = 'coverNote' in c ? c.coverNote : null}
								{@const exactTitle =
									'tmdbId' in c
										? c.exact
										: isAni(c) && item
											? isExact(matchTitles([item.title, ...item.alts], item.query), c)
											: false}
								<div
									class="cand"
									class:on
									class:faded={chosen !== null && !on}
									class:off
									role="button"
									tabindex="0"
									aria-pressed={on}
									onclick={() => !off && (chosen = on ? null : key)}
									onkeydown={(e) =>
										(e.key === 'Enter' || e.key === ' ') &&
										!off &&
										(e.preventDefault(), (chosen = on ? null : key))}
								>
									<div class="strip">
										<div class="letter">{letter(i)}</div>
										<div class="ids">{c.ids}</div>
										{#if exactTitle}<div class="chip exact">{m.links_exact_title()}</div>{/if}
										{#if on}<div class="chip">{m.links_link_this()}</div>{/if}
										<a
											class="open"
											href={hrefOf(c)}
											target="_blank"
											rel="noopener noreferrer external"
											onclick={(e) => e.stopPropagation()}>{m.links_open()}</a
										>
									</div>
									<div class="cb">
										<div
											class="ccover"
											class:noted={note}
											style:background={note ? undefined : coverPlaceholder(hueFor(c.title))}
										>
											{#if c.coverUrl}<img src={c.coverUrl} alt="" loading="lazy" />{/if}
											{#if note}<span class="nc">{note}</span>{/if}
										</div>
										<div class="ct">
											<div class="ctitle">{c.title}</div>
											{#if !ranobe && c.alts.length}
												<div class="calts">
													{#each c.alts.slice(0, 3) as al (al)}<div class="alt">{al}</div>{/each}
												</div>
											{/if}
											<div class="why">{c.why}</div>
											<div class="rows">
												{#each c.rows as row, ri (ri)}
													<div class="r tight">
														<span class="rl">{row.label}</span>
														<span class:agree={row.agree}>{row.value}</span>
													</div>
												{/each}
											</div>
										</div>
									</div>
								</div>
							{/each}
						</div>
					{:else if ranobe}
						<div class="nothing">
							<p>{m.links_ranobe_lacks()}</p>
							<div class="hint">{m.links_not_on_hint()}</div>
						</div>
						{#if data.canSuggest && !noSearch}
							<div class="suggest live">
								<div class="st">
									<div class="sn">{m.links_suggest_to_ranobe()}</div>
									<div class="sd">{m.links_suggest_from()}</div>
								</div>
								<button type="button" class="sy" disabled={busy || netDim} onclick={suggestIt}
									>{m.links_suggest()}</button
								>
							</div>
						{:else}
							<div class="suggest" aria-disabled="true">
								<div class="st">
									<div class="sn">{m.links_suggest_to_ranobe()}</div>
									<div class="sd">
										{noSearch ? m.links_hidden_never_suggested() : m.links_needs_token()}
									</div>
								</div>
								<div class="sy">{m.links_not_yet()}</div>
							</div>
						{/if}
					{:else}
						<div class="nothing">
							<p>{m.links_found_nothing({ service: tmdb ? 'TMDB' : 'AniList' })}</p>
							<div class="hint">{hint}</div>
						</div>
					{/if}

					{#if searching && !noSearch}
						<div class="ch">
							<div>{m.links_search_head()}</div>
							<div>{m.links_service_title({ service: name })}</div>
						</div>
						<form
							class="field"
							onsubmit={(e) => {
								e.preventDefault();
								searchAgain();
							}}
						>
							<!-- svelte-ignore a11y_autofocus -->
							<input
								type="text"
								bind:this={searchField}
								bind:value={query}
								aria-label={m.links_search_label({
									service: ranobe ? 'Ranobe' : tmdb ? 'TMDB' : 'AniList'
								})}
								autocomplete="off"
								autofocus
							/>
							<button type="submit" class="go" disabled={netDim || busy}
								>{searchingNow ? m.links_searching() : m.links_search()}</button
							>
						</form>
						<div class="fnote">
							{ranobe
								? m.links_note_ranobe()
								: tmdb
									? !!item && catalogueType(item.kind) === 'movie'
										? m.links_note_tmdb_films()
										: m.links_note_tmdb_shows()
									: m.links_note_anilist()}
						</div>
					{/if}

					{#if pasting}
						<div class="ch">
							<div>{m.links_paste_head()}</div>
							<div>{ranobe ? 'RANOBE' : tmdb ? 'TMDB' : m.links_anilist_or_mal()}</div>
						</div>
						<div class="field">
							<!-- svelte-ignore a11y_autofocus -->
							<input
								type="url"
								class="mono"
								value={pasteText}
								oninput={(e) => readPaste(e.currentTarget.value)}
								placeholder={ranobe
									? 'ranobe.ink/w…'
									: tmdb
										? `themoviedb.org/${!!item && catalogueType(item.kind) === 'movie' ? 'movie' : 'tv'}/…`
										: item && isAnime(item.kind)
											? m.links_paste_anime()
											: m.links_paste_manga()}
								aria-label={ranobe
									? m.links_ranobe_link_label()
									: tmdb
										? m.links_tmdb_link_label()
										: m.links_anilist_link_label()}
								autocomplete="off"
								autofocus
								disabled={off}
							/>
						</div>
						<div class="fnote last">
							{pasteNote ?? (ranobe ? m.links_only_id_read() : m.links_only_id_sent())}
						</div>
					{/if}
				</div>
			</div>
		{/key}

		{#if relations && relations.length}
			<!-- THE REST OF THE SERIES ON ANILIST: four seasons linked without four
			     searches. Matched by order along the
			     entry's own prequel and sequel chain, then checked by episode count;
			     ticked where it agrees, and a pair that adds up is one season in two
			     parts. A movie or a special is outside the numbering and never ticked. -->
			<section class="rels" aria-label={m.links_others_label()}>
				<div class="ch">
					<div>{m.links_rest_head()}</div>
					<div>
						{m.links_ticked({
							picked: num(pickedSeasons.length),
							n: num(new Set(relations.filter((o) => !o.outside).map((o) => o.season)).size)
						})}
					</div>
				</div>
				<div class="relnotes">
					<div>{m.links_rel_note_1()}</div>
					<div>{m.links_rel_note_2()}</div>
					<div>{m.links_rel_note_3()}</div>
				</div>
				<div class="rellist">
					{#each relations as o (`${o.season}:${o.part}:${o.anilistId}`)}
						<!-- A ✓ only on an offer that can be ticked: never one outside the
					     numbering, nor one another season holds, even when
					     its season is ticked through another entry. -->
						{@const on = pickedSeasons.includes(o.season) && o.ticked && !o.outside}
						<div class="rel" class:on class:outside={o.outside}>
							<button
								type="button"
								class="relbtn"
								class:on
								disabled={o.outside || !o.ticked || busy}
								aria-pressed={on}
								onclick={() => toggleSeason(o.season)}
							>
								<span class="tickcell"><span class="tick">{on ? '✓' : ''}</span></span>
								<span class="rno"
									>{o.outside
										? '–'
										: o.part > 1
											? m.links_part_n({ n: num(o.part) })
											: seasonTag(o.season)}</span
								>
								<span class="rtext">
									<span class="rtitle">{o.title}</span>
									<span class="rmeta">
										{[
											o.how,
											o.format ? o.format.replace(/_/g, ' ') : '',
											o.episodes ? `${o.episodes} EP.` : '',
											o.year
										]
											.filter(Boolean)
											.join(' · ')}
									</span>
									<span class="rwhy" class:ink={o.ticked || o.outside}>
										{o.why}{o.replaces
											? ` · ${m.links_replaces({ title: o.replaces.toUpperCase() })}`
											: ''}
									</span>
								</span>
							</button>
						</div>
					{/each}
				</div>
				<div class="relacts">
					<button type="button" class="first" disabled={busy} onclick={notNow}
						>{m.links_not_now()}</button
					>
					{#if pickedSeasons.length}
						<button type="button" class="strong" disabled={busy} onclick={linkSeasonsNow}
							>{m.links_link_seasons({
								count: pickedSeasons.length,
								n: num(pickedSeasons.length)
							})}</button
						>
					{:else}
						<button type="button" class="dim" disabled>{m.links_tap_a_season()}</button>
					{/if}
				</div>
			</section>
		{:else}
			{#if tools.length}
				<div class="tools">
					{#each tools as t, i (t.what)}
						<button
							type="button"
							class:first={i === 0}
							class:dim={t.dim}
							disabled={t.dim || busy}
							onclick={t.run}>{t.label}</button
						>
					{/each}
				</div>
			{/if}
			<div class="actions" style:grid-template-columns={actionCols}>
				{#each actions as act, i (act.what)}
					<button
						type="button"
						class:strong={act.strong}
						class:first={i === 0}
						class:dim={act.dim}
						disabled={act.dim || busy}
						onclick={act.run}>{act.label}</button
					>
				{/each}
			</div>
		{/if}
	{/if}
</div>

<style>
	/*
	 * The review's spacing is hand-set, not a ladder (as the pair review's),
	 * so the literals are the decisions. Colours are tokens.
	 */
	.review {
		--pad: 24px;
		--head-h: 72px;
		--cover-w: 104px;
		--cand-cover-w: 96px;
		--title-size: 22px;
		--cand-title: 18px;
		--label-col: 104px;
		--act-font: 14px;
		flex: 1;
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		/* A failed save's stack keeps its own room under the actions, which end
		   the page (doc/WAITING.md, "The stack covers nothing"). */
		padding-bottom: var(--save-band-h, 0px);
		background: var(--surface-page);
		color: var(--text-1);
		font-family: var(--font-sans);
	}
	@media (max-width: 599px) {
		.review {
			--pad: 16px;
			--head-h: 60px;
			--cover-w: 72px;
			--cand-cover-w: 64px;
			--title-size: 18px;
			--cand-title: 16px;
			--label-col: 84px;
			--act-font: 12px;
		}
	}
	@media (min-width: 1200px) {
		/* `flex: 1` in a column as tall as its content wins over this height,
		   so the review is as tall as what it holds or the window, whichever
		   is more, and its room above still ends it. */
		.review {
			--cover-w: 120px;
			height: 100dvh;
			min-height: 0;
		}
	}
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: var(--head-h);
		border-bottom: 1px solid var(--line-1);
	}
	.back {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-right: 1px solid var(--line-1);
		color: var(--text-1);
		font: 500 14px/1.2 var(--font-mono);
		text-decoration: none;
	}
	.heading {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		min-width: 0;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.heading .short {
		display: none;
	}
	@media (max-width: 599px) {
		.heading .long {
			display: none;
		}
		.heading .short {
			display: inline;
		}
	}
	.counter {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-left: 1px solid var(--line-1);
		font: 500 14px/1.2 var(--font-mono);
		white-space: nowrap;
	}
	.band {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 60px;
		padding-left: var(--pad);
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-panel);
		font: 500 14px/1.2 var(--font-mono);
	}
	.band.two {
		height: auto;
		min-height: 60px;
		padding: 8px var(--pad);
	}
	.bt {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0; /* The cells after it sit together at the band's end. */
		margin-right: auto;
	}
	.line {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.band.two .line {
		white-space: normal;
	}
	.line.dim {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.undo {
		align-self: stretch;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border: 0;
		border-left: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px/1.2 var(--font-mono);
		cursor: pointer;
	}
	/* The band's ✕, after its action, as `Band`'s cell is: 48px, inside the band's height. */
	.undo.x {
		flex: 0 0 48px;
		justify-content: center;
		padding: 0;
	}
	.undo:active,
	.home:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.empty {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 18px;
		padding: 64px var(--pad);
	}
	.empty .label {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.empty p {
		margin: 0;
		max-width: 460px;
		font: 500 22px/1.25 var(--font-sans);
		text-wrap: pretty;
	}
	.home {
		display: flex;
		align-items: center;
		height: 56px;
		padding: 0 28px;
		border: 1px solid var(--line-2);
		color: var(--text-1);
		font: 500 16px var(--font-mono);
		text-decoration: none;
	}

	/* The body: the series above its candidates, or beside them on desktop. */
	.body {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	@media (min-width: 1200px) {
		.body {
			flex-direction: row;
			overflow: hidden;
		}
	}
	.series {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 16px var(--pad) 18px;
		background: var(--surface-panel);
		border-bottom: 1px solid var(--line-1);
	}
	@media (min-width: 1200px) {
		.series {
			width: 420px;
			border-right: 1px solid var(--line-1);
		}
	}
	.sl,
	.ch {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.who {
		display: flex;
		gap: 18px;
	}
	.cover {
		position: relative;
		flex-shrink: 0;
		width: var(--cover-w);
		aspect-ratio: 2 / 2.9;
		overflow: hidden;
	}
	.cover.none {
		background: var(--surface-page);
		border: 1px solid var(--line-2);
	}
	.cover img,
	.ccover img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.nc {
		position: absolute;
		inset: 0;
		padding: 8px;
		font: 500 11px/1.3 var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.06em;
	}
	.id {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.meta {
		font: 500 13px/1.3 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.title {
		font: 500 var(--title-size) / 1.2 var(--font-sans);
		text-wrap: pretty;
	}
	.alt {
		font: 400 14px/1.35 var(--font-sans);
		color: var(--text-2);
	}
	.rows {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line-1);
	}
	.r {
		display: grid;
		grid-template-columns: var(--label-col) minmax(0, 1fr);
		align-items: center;
		min-height: 34px;
		border-bottom: 1px solid var(--line-subtle);
		font: 400 13px/1.3 var(--font-mono);
	}
	.r.tight {
		min-height: 32px;
	}
	.rl {
		color: var(--text-2);
		letter-spacing: 0.06em;
	}
	.r .agree {
		font-weight: 500;
	}
	.r.tight span:not(.rl):not(.agree) {
		color: var(--text-2);
	}
	/* RELINK sits in the row it explains: the wrong-kind flag never unlinks by itself. */
	.relink {
		padding: 0 0 0 2px;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--accent);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
	.relink:disabled {
		opacity: 0.35;
	}
	/* FROM EP.: the season's episode part 2 starts at, in its row. */
	.fromcell {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.fromep {
		width: 4.5em;
		height: 28px;
		padding: 0 6px;
		border: 1px solid var(--text-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 13px var(--font-mono);
		caret-color: var(--accent);
		outline: none;
	}
	.fromnote {
		color: var(--text-2);
		text-wrap: pretty;
	}
	.searched {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}

	/* ---- the season ------------------------------------------------- */
	.seasonbar {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 14px;
		padding: 14px var(--pad);
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-panel);
	}
	.sb-a {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
	}
	.sb-b,
	.sb-c {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
	}
	.sb-c {
		margin-left: auto;
	}
	.rels {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line-1);
	}
	.relnotes {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px var(--pad) 14px;
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.rellist {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line-1);
	}
	.rel {
		border-bottom: 1px solid var(--line-1);
	}
	.relbtn {
		display: flex;
		align-items: stretch;
		width: 100%;
		min-height: 64px;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.relbtn.on {
		background: var(--surface-panel);
	}
	.relbtn:disabled {
		cursor: default;
	}
	.rel.outside .relbtn {
		color: var(--text-2);
	}
	.tickcell {
		width: 44px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-1);
		font: 500 15px var(--font-mono);
	}
	.rno {
		width: 64px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 0 8px;
		border-right: 1px solid var(--line-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.rtext {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 10px 14px;
	}
	.rtitle {
		font: 500 14px/1.3 var(--font-sans);
	}
	.rmeta,
	.rwhy {
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.rwhy.ink {
		color: var(--text-1);
	}
	.relacts {
		display: flex;
		height: 60px;
		border-top: 1px solid var(--line-1);
		margin-top: auto;
	}
	.relacts button {
		flex: 1;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.relacts button.strong {
		flex: 1.4;
		background: var(--accent);
		color: var(--on-accent);
	}
	.relacts button.first {
		border-right: 1px solid var(--line-1);
	}
	.relacts button.dim {
		color: var(--text-2);
		cursor: default;
	}
	.cands {
		flex: 1;
		min-width: 0;
	}
	@media (min-width: 1200px) {
		/* ---- the season ------------------------------------------------- */
		.seasonbar {
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 4px 14px;
			padding: 14px var(--pad);
			border-bottom: 1px solid var(--line-1);
			background: var(--surface-panel);
		}
		.sb-a {
			font: 500 13px var(--font-mono);
			letter-spacing: 0.06em;
		}
		.sb-b,
		.sb-c {
			font: 400 12px var(--font-mono);
			color: var(--text-2);
			letter-spacing: 0.04em;
		}
		.sb-c {
			margin-left: auto;
		}
		.rels {
			display: flex;
			flex-direction: column;
			border-top: 1px solid var(--line-1);
		}
		.relnotes {
			display: flex;
			flex-direction: column;
			gap: 6px;
			padding: 10px var(--pad) 14px;
			font: 400 12px/1.4 var(--font-mono);
			color: var(--text-2);
		}
		.rellist {
			display: flex;
			flex-direction: column;
			border-top: 1px solid var(--line-1);
		}
		.rel {
			border-bottom: 1px solid var(--line-1);
		}
		.relbtn {
			display: flex;
			align-items: stretch;
			width: 100%;
			min-height: 64px;
			padding: 0;
			border: 0;
			border-radius: 0;
			background: transparent;
			color: var(--text-1);
			text-align: left;
			cursor: pointer;
		}
		.relbtn.on {
			background: var(--surface-panel);
		}
		.relbtn:disabled {
			cursor: default;
		}
		.rel.outside .relbtn {
			color: var(--text-2);
		}
		.tickcell {
			width: 44px;
			flex-shrink: 0;
			display: flex;
			align-items: center;
			justify-content: center;
			border-right: 1px solid var(--line-1);
			font: 500 15px var(--font-mono);
		}
		.rno {
			width: 64px;
			flex-shrink: 0;
			display: flex;
			align-items: center;
			padding: 0 8px;
			border-right: 1px solid var(--line-1);
			font: 500 12px var(--font-mono);
			letter-spacing: 0.04em;
		}
		.rtext {
			flex: 1;
			min-width: 0;
			display: flex;
			flex-direction: column;
			justify-content: center;
			gap: 3px;
			padding: 10px 14px;
		}
		.rtitle {
			font: 500 14px/1.3 var(--font-sans);
		}
		.rmeta,
		.rwhy {
			font: 400 12px/1.35 var(--font-mono);
			color: var(--text-2);
		}
		.rwhy.ink {
			color: var(--text-1);
		}
		.relacts {
			display: flex;
			height: 60px;
			border-top: 1px solid var(--line-1);
			margin-top: auto;
		}
		.relacts button {
			flex: 1;
			border: 0;
			border-radius: 0;
			background: transparent;
			color: var(--text-1);
			font: 500 14px var(--font-mono);
			letter-spacing: 0.04em;
			cursor: pointer;
		}
		.relacts button.strong {
			flex: 1.4;
			background: var(--accent);
			color: var(--on-accent);
		}
		.relacts button.first {
			border-right: 1px solid var(--line-1);
		}
		.relacts button.dim {
			color: var(--text-2);
			cursor: default;
		}
		.cands {
			min-height: 0;
			overflow-y: auto;
		}
	}
	.ch {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 24px var(--pad) 12px;
	}
	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1px;
		background: var(--line-1);
		border-top: 1px solid var(--line-1);
		border-bottom: 1px solid var(--line-1);
	}
	@media (min-width: 1200px) {
		.grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.cand {
		min-width: 0;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		cursor: pointer;
		outline-offset: -2px;
	}
	.cand.on {
		background: var(--accent-select);
	}
	.cand.off {
		cursor: default;
	}
	.strip {
		display: flex;
		align-items: stretch;
		height: 44px;
		border-bottom: 1px solid var(--line-subtle);
	}
	.letter {
		width: 44px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-subtle);
		font: 500 16px var(--font-mono);
	}
	.ids {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 14px;
		min-width: 0;
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.chip {
		display: flex;
		align-items: center;
		padding: 0 14px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		background: var(--accent);
		color: var(--on-accent);
		white-space: nowrap;
	}
	/* An equal title is marked, never preselected: the user still presses LINK. */
	.chip.exact {
		background: transparent;
		color: var(--text-2);
		border-left: 1px solid var(--line-subtle);
	}
	.open {
		display: flex;
		align-items: center;
		padding: 0 14px;
		border-left: 1px solid var(--line-subtle);
		color: var(--text-1);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
	}
	.cb {
		display: flex;
		gap: 16px;
		padding: 16px var(--pad) 18px;
	}
	.ccover {
		position: relative;
		flex-shrink: 0;
		width: var(--cand-cover-w);
		aspect-ratio: 2 / 2.9;
		align-self: flex-start;
		overflow: hidden;
	}
	.cand.on .ccover {
		box-shadow: 0 0 0 3px var(--accent);
	}
	.cand.off .ccover {
		opacity: 0.4;
	}
	.ct {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.ctitle {
		font: 500 var(--cand-title) / 1.25 var(--font-sans);
		text-wrap: pretty;
	}
	.cand.faded .ctitle {
		color: var(--text-2);
	}
	.calts {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.why {
		font: 500 12px/1.4 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.cand.on .why {
		color: var(--accent);
	}
	.nothing {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px var(--pad) 20px;
		border-bottom: 1px solid var(--line-1);
	}
	.nothing p {
		margin: 0;
		max-width: 520px;
		font: 500 20px/1.3 var(--font-sans);
		text-wrap: pretty;
	}
	.hint {
		max-width: 560px;
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.field {
		display: flex;
		align-items: stretch;
		margin: 0 var(--pad);
		height: 56px;
		border: 1px solid var(--text-1);
	}
	.field input {
		flex: 1;
		min-width: 0;
		padding: 0 16px;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 16px var(--font-sans);
		caret-color: var(--accent);
		outline: none;
	}
	.field input.mono {
		font: 400 15px var(--font-mono);
	}
	.field input::placeholder {
		color: var(--text-2);
	}
	.go {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border: 0;
		border-left: 1px solid var(--text-1);
		border-radius: 0;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.go:disabled {
		opacity: 0.35;
	}
	.fnote {
		padding: 10px var(--pad) 0;
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.fnote.last {
		padding-bottom: 24px;
	}

	/* Tools and actions stay in reach at the foot, as the duplicates review's do. */
	.tools,
	.actions {
		flex-shrink: 0;
		display: grid;
		border-top: 1px solid var(--line-1);
		background: var(--surface-page);
	}
	/* Both on a failed save's stack, not under it: the actions on its top, the
	   tools over the actions. */
	.tools {
		grid-template-columns: 1fr 1fr;
		position: sticky;
		bottom: calc(64px + var(--save-band-h, 0px));
	}
	.actions {
		position: sticky;
		bottom: var(--save-band-h, 0px);
	}
	.tools button,
	.actions button {
		padding: 6px 10px;
		border: 0;
		border-left: 1px solid var(--line-1);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 var(--act-font) var(--font-mono);
		letter-spacing: 0.06em;
		line-height: 1.25;
		cursor: pointer;
	}
	.tools button {
		min-height: 52px;
	}
	.actions button {
		min-height: 64px;
		padding: 8px 10px;
	}
	.tools button.first,
	.actions button.first {
		border-left: 0;
	}
	.actions button.strong {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.tools button.dim,
	.actions button.dim {
		opacity: 0.35;
		cursor: default;
	}
	.tools button:not(.dim):active,
	.actions button:not(.dim):active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* Ranobe: the cover a candidate can't show, and nothing found. */
	.ccover.noted {
		background: var(--surface-page);
		border: 1px solid var(--line-2);
	}
	.suggest {
		display: flex;
		align-items: stretch;
		min-height: 68px;
		border-bottom: 1px solid var(--line-1);
		opacity: 0.4;
	}
	.suggest .st {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 10px var(--pad);
	}
	.suggest .sn {
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.suggest .sd {
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.suggest .sy {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border-left: 1px solid var(--line-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	/* Live once the app account's token is there: the dimmed row, switched on. */
	.suggest.live {
		opacity: 1;
	}
	button.sy {
		border-top: 0;
		border-right: 0;
		border-bottom: 0;
		background: transparent;
		color: var(--text-1);
		cursor: pointer;
	}
	button.sy:disabled {
		opacity: 0.35;
		cursor: default;
	}
	button.sy:not(:disabled):active {
		background: var(--surface-panel);
	}

	/* THE SAME WORK FOR THESE?, spaced as the rest. */
	.sibs {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}
	.sibhead {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 24px var(--pad) 18px;
		background: var(--surface-panel);
		border-bottom: 1px solid var(--line-1);
	}
	.sibq {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.siblead {
		font: 500 var(--title-size) / 1.25 var(--font-sans);
		text-wrap: pretty;
	}
	.sibwhy {
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.siblist {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line-1);
	}
	.sib {
		display: flex;
		align-items: stretch;
		min-height: 72px;
		padding: 0;
		border: 0;
		border-bottom: 1px solid var(--line-1);
		background: var(--surface-page);
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.sib.on {
		background: var(--accent-select);
	}
	.tickcell {
		width: 64px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-1);
	}
	.tick {
		width: 28px;
		height: 28px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line-2);
		color: var(--on-accent);
		font: 500 15px var(--font-mono);
	}
	.sib.on .tick {
		border-color: var(--accent);
		background: var(--accent);
	}
	.sibcover {
		width: 40px;
		flex-shrink: 0;
		margin: 10px 0 10px 16px;
		aspect-ratio: 2 / 2.9;
		align-self: center;
	}
	.sibtext {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px 16px;
	}
	.sibtitle {
		font: 500 15px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.sibmeta {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.sibnotes {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 16px var(--pad) 24px;
		font: 400 13px/1.45 var(--font-mono);
		color: var(--text-2);
		text-wrap: pretty;
	}
</style>
