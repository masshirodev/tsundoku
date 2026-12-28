import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { setTmdbFetch } = await import('$lib/server/tmdb');
const links = await import('$lib/server/tmdb-links');
const { linkCover, linkState, refreshLinks, setAnilistFetch } =
	await import('$lib/server/catalogue');
const { RELINKED } = await import('$lib/server/season-links');
const { PUBLIC_STALE_MS } = await import('$lib/library/catalogue');

/**
 * TMDB links (doc/LINKS.md, "TMDB links"): the AniList link's rules
 * in TMDB's terms. No network: TMDB is a stub that answers by path, and
 * AniList refuses, as it does for every spec.
 */

const db = getDb();
const NOW = Date.UTC(2026, 10, 12);
db.prepare(
	`INSERT INTO roots (id, name, path, hidden) VALUES (901, 'Aniyomi', '/tmdb-links', 0)`
).run();

const add = (title: string, kind: 'movie' | 'show' | 'manga' = 'movie', hidden = 0) =>
	Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, hidden, in_library) VALUES (901, ?, ?, 1, ?, 1)`
			)
			.run(title, kind, hidden).lastInsertRowid
	);

type Hit = {
	id: number;
	title?: string;
	name?: string;
	release_date?: string;
	first_air_date?: string;
	runtime?: number;
	number_of_seasons?: number;
	belongs_to_collection?: { id: number; name: string } | null;
	poster_path?: string;
};

/** What the fake TMDB holds: searches by query, details by id. */
let searches: Record<string, Hit[]> = {};
let details: Record<number, Hit> = {};
const asked: URL[] = [];

beforeEach(() => {
	process.env.TMDB_API_KEY = 'k';
	delete process.env.TMDB_API_RC_TOKEN;
	searches = {};
	details = {};
	asked.length = 0;
	setAnilistFetch((async () => new Response('{}', { status: 503 })) as unknown as typeof fetch);
	setTmdbFetch((async (url: URL) => {
		asked.push(url);
		const m = /\/(movie|tv)\/(\d+)$/.exec(url.pathname);
		if (m) {
			const d = details[Number(m[2])];
			return new Response(JSON.stringify(d ?? {}), { status: d ? 200 : 404 });
		}
		const q = url.searchParams.get('query') ?? '';
		const year = url.searchParams.get('year') ?? url.searchParams.get('first_air_date_year');
		const hits = (searches[q] ?? []).filter(
			(h) => !year || (h.release_date ?? h.first_air_date ?? '').startsWith(year)
		);
		return new Response(JSON.stringify({ results: hits }), { status: 200 });
	}) as unknown as typeof fetch);
});

afterEach(() => {
	setTmdbFetch(null);
	setAnilistFetch(null);
	delete process.env.TMDB_API_KEY;
});

const film = (id: number, title: string, year: number, more: Partial<Hit> = {}): Hit => ({
	id,
	title,
	release_date: `${year}-05-01`,
	...more
});

describe('the pass', () => {
	it('links one equal title, read by id for its runtime and collection', async () => {
		const id = add('The Long Ferry [Hindi-English] 1080p WEB-DL');
		searches['The Long Ferry'] = [film(11, 'The Long Ferry', 2024)];
		details[11] = film(11, 'The Long Ferry', 2024, {
			runtime: 118,
			belongs_to_collection: { id: 5, name: 'Ferry Collection' }
		});
		const r = await links.tmdbPass({ now: NOW });
		expect(r.linked).toBeGreaterThanOrEqual(1);
		const s = links.tmdbLinkState(id)!;
		expect(s.linked).toMatchObject({
			tmdbId: 11,
			via: 'exact',
			runtime: 118,
			collection: { id: 5, name: 'Ferry Collection' }
		});
		expect(links.tmdbQueue(false).some((x) => x.seriesId === id)).toBe(false);
	});

	it('tells a remake from the original by the year the source named', async () => {
		const id = add('Solaris (2002)');
		searches['Solaris'] = [film(21, 'Solaris', 1972), film(22, 'Solaris', 2002)];
		details[22] = film(22, 'Solaris', 2002);
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbLinkState(id)!.linked?.tmdbId).toBe(22);
	});

	it('offers two equal titles with no year, and links neither', async () => {
		const id = add('Nosferatu');
		searches['Nosferatu'] = [film(31, 'Nosferatu', 1922), film(32, 'Nosferatu', 2024)];
		await links.tmdbPass({ now: NOW });
		const s = links.tmdbLinkState(id)!;
		expect(s.linked).toBeNull();
		expect(s.candidates).toBe(2);
		const item = links.tmdbQueue(false).find((x) => x.seriesId === id)!;
		expect(item.candidates.map((c) => c.tmdbId)).toEqual([31, 32]);
		expect(item.candidates[0].rows.map((r) => r.label)).toEqual(['FORMAT', 'YEAR', 'RUNTIME']);
	});

	it('searches a show as TMDB tv, and links the whole show once', async () => {
		const id = add('Alchemy of Souls S2 720p ESub', 'show');
		searches['Alchemy of Souls'] = [
			{ id: 41, name: 'Alchemy of Souls', first_air_date: '2022-06-18' }
		];
		details[41] = {
			id: 41,
			name: 'Alchemy of Souls',
			first_air_date: '2022-06-18',
			number_of_seasons: 2
		};
		await links.tmdbPass({ now: NOW });
		expect(asked.some((u) => u.pathname.endsWith('/search/tv'))).toBe(true);
		expect(links.tmdbLinkState(id)!.linked).toMatchObject({ tmdbId: 41, media: 'tv', seasons: 2 });
	});

	it('never searches a hidden film, nor a comic', async () => {
		const hidden = add('Hidden Film', 'movie', 1);
		const comic = add('A Comic', 'manga');
		searches['Hidden Film'] = [film(51, 'Hidden Film', 2020)];
		await links.tmdbPass({ now: NOW });
		expect(asked.some((u) => u.searchParams.get('query') === 'Hidden Film')).toBe(false);
		expect(asked.some((u) => u.searchParams.get('query') === 'A Comic')).toBe(false);
		expect(links.tmdbLinkState(hidden)!.searched).toBe(false);
		expect(links.tmdbLinkState(comic)).toBeNull();
	});

	it('runs inside refreshLinks even when AniList is out of reach', async () => {
		const id = add('Paper Moons');
		searches['Paper Moons'] = [film(61, 'Paper Moons', 2019)];
		details[61] = film(61, 'Paper Moons', 2019);
		// AniList answers 503 here: its failure still reaches the caller, after TMDB ran.
		await expect(refreshLinks({ now: NOW })).rejects.toThrow(/AniList 503/);
		expect(links.tmdbLinkState(id)!.linked?.tmdbId).toBe(61);
	});
});

describe('no key', () => {
	it('is a state: nothing searched, nothing marked, and the key later backfills', async () => {
		delete process.env.TMDB_API_KEY;
		const id = add('Quiet Harbour');
		searches['Quiet Harbour'] = [film(71, 'Quiet Harbour', 2021)];
		details[71] = film(71, 'Quiet Harbour', 2021);
		expect(await links.tmdbPass({ now: NOW })).toEqual({ searched: 0, linked: 0, offered: 0 });
		expect(asked).toHaveLength(0);
		expect(links.tmdbLinkState(id)).toMatchObject({
			configured: false,
			searched: false,
			linked: null
		});
		expect(links.tmdbQueueCount(true)).toBe(0);
		process.env.TMDB_API_KEY = 'k';
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbLinkState(id)!.linked?.tmdbId).toBe(71);
	});
});

describe('the user’s decisions', () => {
	it('LINK from the review, then UNDO puts back what stood', async () => {
		const id = add('Twin Lakes');
		searches['Twin Lakes'] = [film(81, 'Twin Lakes', 1990), film(82, 'Twin Lakes', 2011)];
		details[82] = film(82, 'Twin Lakes', 2011);
		await links.tmdbPass({ now: NOW });
		const before = await links.tmdbLink(id, 82, 'review', NOW);
		expect(links.tmdbLinkState(id)!.linked).toMatchObject({ tmdbId: 82, via: 'review' });
		links.tmdbUndo(id, before);
		expect(links.tmdbLinkState(id)!.linked).toBeNull();
		expect(links.tmdbQueue(false).some((x) => x.seriesId === id)).toBe(true);
	});

	it('NONE OF THESE leaves the queue, and no pass asks again', async () => {
		const id = add('Glass Orchard');
		searches['Glass Orchard'] = [film(91, 'Glass Orchards', 2000)];
		await links.tmdbPass({ now: NOW });
		const before = links.tmdbNone(id, NOW);
		expect(links.tmdbLinkState(id)!.decision).toBe('none');
		expect(links.tmdbQueue(false).some((x) => x.seriesId === id)).toBe(false);
		asked.length = 0;
		await links.tmdbPass({ now: NOW });
		expect(asked.some((u) => u.searchParams.get('query') === 'Glass Orchard')).toBe(false);
		links.tmdbUndo(id, before);
		expect(links.tmdbLinkState(id)!.decision).toBeNull();
	});

	it('UNLINK takes the link and keeps every pass from making it again', async () => {
		const id = add('Salt Road');
		searches['Salt Road'] = [film(101, 'Salt Road', 2015)];
		details[101] = film(101, 'Salt Road', 2015);
		await links.tmdbPass({ now: NOW });
		const before = links.tmdbUnlink(id, NOW);
		expect(links.tmdbLinkState(id)).toMatchObject({ linked: null, decision: 'unlinked' });
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbLinkState(id)!.linked).toBeNull();
		links.tmdbUndo(id, before);
		expect(links.tmdbLinkState(id)!.linked?.tmdbId).toBe(101);
	});

	it('SEARCH AGAIN with the user’s words stores what it found, and never links by itself', async () => {
		const id = add('Untitled Rip 1080p');
		searches['Untitled Rip'] = [];
		await links.tmdbPass({ now: NOW });
		searches['The Real Name'] = [film(111, 'The Real Name', 2018)];
		expect(await links.tmdbSearchNow(id, 'The Real Name', NOW)).toBe(1);
		expect(links.tmdbLinkState(id)).toMatchObject({ linked: null, candidates: 1 });
	});

	it('a pasted id that TMDB lacks refuses, and writes nothing', async () => {
		const id = add('Nowhere Film');
		await expect(links.tmdbLink(id, 999999, 'pasted', NOW)).rejects.toThrow(/no such TMDB/);
		expect(links.tmdbLinkState(id)!.linked).toBeNull();
	});
});

describe('AniList’s line', () => {
	it('is never drawn for a film: linkState answers null, tmdbLinkState answers', () => {
		const id = add('Only TMDB');
		expect(linkState(id)).toBeNull();
		expect(links.tmdbLinkState(id)).not.toBeNull();
	});
});

describe('the review', () => {
	it('draws a film’s item in the page’s shape, its rows and searched line its own', async () => {
		const id = add('Tide Line (2021) 1080p');
		searches['Tide Line'] = [film(121, 'Tide Line', 2021), film(122, 'Tide Lines', 2021)];
		await links.tmdbPass({ now: NOW });
		const item = links.tmdbReviewItem(id)!;
		expect(item).toMatchObject({ service: 'tmdb', query: 'Tide Line', year: 2021, found: 2 });
		expect(item.rows.map((r) => r.label)).toEqual(['SOURCE', 'FILE', 'YEAR']);
		expect(item.searchedLine).toBe(
			'SEARCHED TMDB FOR “Tide Line” · 2021 · 2 FOUND · TAP ONE TO LINK'
		);
		expect(item.candidates.map((c) => [c.key, c.exact, c.href])).toEqual([
			['tmdb:121', true, 'https://www.themoviedb.org/movie/121'],
			['tmdb:122', false, 'https://www.themoviedb.org/movie/122']
		]);
	});

	it('counts a thumbnail kept with no key as a cover, and none drawn as none', () => {
		// A merged show handed to its next season keeps that season's file with no
		// key until a pass that may ask its site (doc/COVERS.md): still drawn.
		const id = add('Kept Harbour', 'show');
		db.prepare(`UPDATE series SET cover_key = '', cover_at = ? WHERE id = ?`).run(NOW, id);
		expect(links.tmdbReviewItem(id)!.hasCover).toBe(true);
		db.prepare(`UPDATE series SET cover_at = NULL WHERE id = ?`).run(id);
		expect(links.tmdbReviewItem(id)!.hasCover).toBe(false);
	});

	it('remembers what a decision replaced, so UNDO alone takes it back', async () => {
		const id = add('Ember Coast');
		searches['Ember Coast'] = [film(131, 'Ember Coast', 1999), film(132, 'Ember Coast', 2019)];
		details[132] = film(132, 'Ember Coast', 2019);
		await links.tmdbPass({ now: NOW });
		expect(await links.tmdbLinkFromReview(id, 132, 'review', NOW + 1)).toBe('Ember Coast');
		expect(links.tmdbUndoLast(id, { tmdbId: 132, linkedAt: NOW + 1 })).toBe(true);
		expect(links.tmdbLinkState(id)!.linked).toBeNull();
		expect(links.tmdbUndoLast(id, { tmdbId: 132, linkedAt: NOW + 1 })).toBe(false);
		searches['Ember'] = [];
		await links.tmdbSearchAgain(id, 'Ember', NOW + 2);
		expect(links.tmdbLinkState(id)!.candidates).toBe(0);
		expect(links.tmdbUndoSearch(id, NOW + 2)).toBe(true);
		expect(links.tmdbLinkState(id)!.candidates).toBe(2);
	});

	it('reads a pasted link by id, and refuses a show’s link on a film', async () => {
		const id = add('Paste Me');
		details[141] = film(141, 'Paste Me', 2010);
		expect((await links.tmdbPastedCandidate(id, { media: 'movie', id: 141 }))?.key).toBe(
			'tmdb:141'
		);
		await expect(links.tmdbPastedCandidate(id, { media: 'tv', id: 141 })).rejects.toThrow(
			/wrong kind/
		);
	});

	it('counts and lists the waiting ones only with a key', async () => {
		const id = add('Count Me');
		searches['Count Me'] = [film(151, 'Count Mee', 2001)];
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbQueue(false).some((x) => x.seriesId === id)).toBe(true);
		const n = links.tmdbQueueCount(false);
		delete process.env.TMDB_API_KEY;
		expect(links.tmdbQueueCount(false)).toBe(0);
		expect(links.tmdbQueue(false)).toEqual([]);
		process.env.TMDB_API_KEY = 'k';
		expect(links.tmdbQueueCount(false)).toBe(n);
	});
});

describe('the poster as a cover', () => {
	it('is a linked film’s link cover, named for TMDB, and none without a poster', async () => {
		const id = add('Poster Film');
		searches['Poster Film'] = [film(161, 'Poster Film', 2012)];
		details[161] = { ...film(161, 'Poster Film', 2012), poster_path: '/p.jpg' } as Hit;
		expect(linkCover(id)).toBeNull();
		await links.tmdbPass({ now: NOW });
		expect(linkCover(id)).toEqual({
			provider: 'tmdb',
			id: 161,
			url: 'https://image.tmdb.org/t/p/w500/p.jpg'
		});
		const bare = add('Bare Film');
		searches['Bare Film'] = [film(171, 'Bare Film', 2013)];
		details[171] = film(171, 'Bare Film', 2013);
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbLinkState(bare)!.linked?.tmdbId).toBe(171);
		expect(linkCover(bare)).toBeNull();
	});
});

describe('UNDO takes back only what its act wrote: linked, decided or searched again since, it is refused', () => {
	const linkRow = (id: number) =>
		db
			.prepare(`SELECT tmdb_id, via, linked_at FROM series_tmdb_links WHERE series_id = ?`)
			.get(id) as { tmdb_id: number; via: string; linked_at: number } | undefined;
	const decisionOf = (id: number) =>
		db
			.prepare(`SELECT decision, decided_at FROM tmdb_link_searches WHERE series_id = ?`)
			.get(id) as { decision: string | null; decided_at: number | null } | undefined;
	/** A film the pass searched and offered two entries for, neither linked. */
	const offered = async (title: string, a: number, b: number) => {
		const id = add(title);
		searches[title] = [film(a, title, 1999), film(b, title, 2019)];
		details[a] = film(a, title, 1999);
		details[b] = film(b, title, 2019);
		await links.tmdbPass({ now: NOW });
		expect(links.tmdbLinkState(id)!.linked).toBeNull();
		return id;
	};

	it('LINK, then LINK again (another tab) or the same entry again: refused, and the newer link stands', async () => {
		const id = await offered('Relinked Coast', 201, 202);
		await links.tmdbLinkFromReview(id, 201, 'review', NOW + 1);
		await links.tmdbLinkFromReview(id, 202, 'review', NOW + 2);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 201, linkedAt: NOW + 1 })).toThrow(RELINKED);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 202, linked_at: NOW + 2 });
		// The same entry again, a moment later.
		await links.tmdbLinkFromReview(id, 202, 'review', NOW + 3);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 202, linkedAt: NOW + 2 })).toThrow(RELINKED);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 202, linked_at: NOW + 3 });
		// Another entry in that same moment: the entry tells them apart.
		await links.tmdbLinkFromReview(id, 201, 'review', NOW + 3);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 202, linkedAt: NOW + 3 })).toThrow(RELINKED);
		// No claim is refused too; its own claim is taken back.
		expect(() => links.tmdbUndoLast(id, null)).toThrow(RELINKED);
		expect(links.tmdbUndoLast(id, { tmdbId: 201, linkedAt: NOW + 3 })).toBe(true);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 202, linked_at: NOW + 3 });
		expect(links.tmdbUndoLast(id, { tmdbId: 201, linkedAt: NOW + 3 })).toBe(false);
	});

	it('LINK, then the pass relinks it in place: refused, and the pass’s link stands', async () => {
		const id = await offered('Passed Coast', 211, 212);
		await links.tmdbLinkFromReview(id, 211, 'review', NOW + 1);
		// What the pass writes, by the journal’s back: the same series, its own entry and moment.
		db.prepare(
			`UPDATE series_tmdb_links SET tmdb_id = 212, via = 'exact', linked_at = ? WHERE series_id = ?`
		).run(NOW + 2, id);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 211, linkedAt: NOW + 1 })).toThrow(RELINKED);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 212, via: 'exact' });
	});

	it('LINK, then the pass relinks the same entry later, or another entry in that moment: refused', async () => {
		const id = await offered('Moment Coast', 281, 282);
		await links.tmdbLinkFromReview(id, 281, 'review', NOW + 1);
		const relink = db.prepare(
			`UPDATE series_tmdb_links SET tmdb_id = ?, linked_at = ? WHERE series_id = ?`
		);
		relink.run(281, NOW + 2, id);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 281, linkedAt: NOW + 1 })).toThrow(RELINKED);
		relink.run(282, NOW + 1, id);
		expect(() => links.tmdbUndoLast(id, { tmdbId: 281, linkedAt: NOW + 1 })).toThrow(RELINKED);
		relink.run(281, NOW + 1, id);
		expect(links.tmdbUndoLast(id, { tmdbId: 281, linkedAt: NOW + 1 })).toBe(true);
	});

	it('LINK, then NONE OF THESE from a tab that still showed it: the LINK’s UNDO is refused, and NONE stands', async () => {
		const id = await offered('Stale Tab Coast', 291, 292);
		await links.tmdbLinkFromReview(id, 291, 'review', NOW + 1);
		links.tmdbNoneFromReview(id, NOW + 2);
		// The link is still the LINK's own; the journal is NONE's.
		expect(linkRow(id)).toMatchObject({ tmdb_id: 291, linked_at: NOW + 1 });
		expect(() => links.tmdbUndoLast(id, { tmdbId: 291, linkedAt: NOW + 1 })).toThrow(RELINKED);
		expect(decisionOf(id)).toEqual({ decision: 'none', decided_at: NOW + 2 });
		expect(linkRow(id)).toMatchObject({ tmdb_id: 291 });
	});

	it('NONE OF THESE, then decided otherwise in that moment, or again later: refused', async () => {
		const id = await offered('Decided Coast', 301, 302);
		links.tmdbNoneFromReview(id, NOW + 1);
		const decide = db.prepare(
			`UPDATE tmdb_link_searches SET decision = ?, decided_at = ? WHERE series_id = ?`
		);
		decide.run('unlinked', NOW + 1, id);
		expect(() => links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 1 })).toThrow(
			RELINKED
		);
		decide.run('none', NOW + 2, id);
		expect(() => links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 1 })).toThrow(
			RELINKED
		);
		decide.run('none', NOW + 1, id);
		expect(links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 1 })).toBe(true);
	});

	it('NONE OF THESE twice, then the first UNDO: refused, and the second stands', async () => {
		const id = await offered('Twice None', 221, 222);
		links.tmdbNoneFromReview(id, NOW + 1);
		links.tmdbNoneFromReview(id, NOW + 2);
		expect(() => links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 1 })).toThrow(
			RELINKED
		);
		expect(decisionOf(id)).toEqual({ decision: 'none', decided_at: NOW + 2 });
		expect(links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 2 })).toBe(true);
		expect(decisionOf(id)).toMatchObject({ decision: 'none' });
	});

	it('NONE OF THESE, then the pass links it: refused, and the link stands', async () => {
		const id = await offered('None Then Linked', 231, 232);
		links.tmdbNoneFromReview(id, NOW + 1);
		// The pass’s writeLink clears the decision with its link.
		db.prepare(
			`UPDATE tmdb_link_searches SET decision = NULL, decided_at = NULL WHERE series_id = ?`
		).run(id);
		expect(() => links.tmdbUndoLast(id, { decision: 'none', decidedAt: NOW + 1 })).toThrow(
			RELINKED
		);
	});

	it('LINK, then the pass refreshes its score: still its own, and UNDO takes it back', async () => {
		const id = await offered('Scored Coast', 241, 242);
		// Linked at the moment it runs, read back: the claim is the row's `linked_at`.
		await links.tmdbLinkFromReview(id, 241, 'review');
		const at = linkRow(id)!.linked_at;
		details[241] = { ...film(241, 'Scored Coast', 1999), vote_average: 7.5, vote_count: 40 } as Hit;
		await links.tmdbPass({ now: at + PUBLIC_STALE_MS });
		expect(
			db
				.prepare(`SELECT public_score, public_at FROM series_tmdb_links WHERE series_id = ?`)
				.get(id)
		).toEqual({ public_score: 7.5, public_at: at + PUBLIC_STALE_MS });
		expect(links.tmdbUndoLast(id, { tmdbId: 241, linkedAt: at })).toBe(true);
		expect(linkRow(id)).toBeUndefined();
	});

	it('SEARCH AGAIN, then NONE OF THESE, then the search’s UNDO: refused, and NONE stands', async () => {
		const id = await offered('Searched Then None', 251, 252);
		searches['Searched'] = [];
		await links.tmdbSearchAgain(id, 'Searched', NOW + 1);
		links.tmdbNoneFromReview(id, NOW + 2);
		expect(() => links.tmdbUndoSearch(id, NOW + 1)).toThrow(RELINKED);
		expect(decisionOf(id)).toEqual({ decision: 'none', decided_at: NOW + 2 });
		expect(links.tmdbLinkState(id)!.candidates).toBe(0);
	});

	it('SEARCH AGAIN after NONE OF THESE, then NONE again, or a linked one relinked: refused', async () => {
		const id = await offered('Searched After None', 311, 312);
		links.tmdbNoneFromReview(id, NOW + 1);
		searches['After'] = [];
		await links.tmdbSearchAgain(id, 'After', NOW + 2);
		links.tmdbNoneFromReview(id, NOW + 3);
		expect(() => links.tmdbUndoSearch(id, NOW + 2)).toThrow(RELINKED);
		expect(decisionOf(id)).toEqual({ decision: 'none', decided_at: NOW + 3 });

		// A linked film searched again (CHANGE), then the same entry linked again.
		await links.tmdbLink(id, 311, 'review', NOW + 4);
		await links.tmdbSearchAgain(id, 'After', NOW + 5);
		await links.tmdbLink(id, 311, 'review', NOW + 6);
		expect(() => links.tmdbUndoSearch(id, NOW + 5)).toThrow(RELINKED);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 311, linked_at: NOW + 6 });
	});

	it('SEARCH AGAIN, then searched again or linked since: refused; its own is taken back', async () => {
		const id = await offered('Searched Twice', 261, 262);
		searches['Twice'] = [];
		await links.tmdbSearchAgain(id, 'Twice', NOW + 1);
		// The pass's or a kind switch's search, by the journal's back.
		await links.tmdbSearchNow(id, 'Twice', NOW + 2);
		expect(() => links.tmdbUndoSearch(id, NOW + 1)).toThrow(RELINKED);
		expect(() => links.tmdbUndoSearch(id, null)).toThrow(RELINKED);

		await links.tmdbSearchAgain(id, 'Twice', NOW + 3);
		await links.tmdbLink(id, 261, 'review', NOW + 4);
		expect(() => links.tmdbUndoSearch(id, NOW + 3)).toThrow(RELINKED);
		expect(linkRow(id)).toMatchObject({ tmdb_id: 261 });
		links.tmdbUndo(id, { link: null, decision: null });

		await links.tmdbSearchAgain(id, 'Twice', NOW + 5);
		expect(links.tmdbUndoSearch(id, NOW + 5)).toBe(true);
		expect(
			db.prepare(`SELECT searched_at FROM tmdb_link_searches WHERE series_id = ?`).pluck().get(id)
		).toBe(NOW + 3);
		expect(links.tmdbUndoSearch(id, NOW + 5)).toBe(false);
	});
});

describe('through /api/links/tmdb: each act answers its claim, and its UNDO posts it back', () => {
	const api = async (body: object) => {
		const { POST } = await import('../src/routes/api/links/tmdb/+server');
		try {
			const r = await POST({
				request: new Request('http://x/api/links/tmdb', {
					method: 'POST',
					body: JSON.stringify(body)
				}),
				cookies: { get: () => undefined }
			} as never);
			return { status: r.status, body: (await r.json()) as Record<string, unknown> };
		} catch (e) {
			const x = e as { status: number; body: { message: string } };
			if (typeof x?.status !== 'number') throw e;
			return { status: x.status, body: { message: x.body.message } };
		}
	};
	const refused = { status: 409, body: { message: RELINKED } };

	it('LINK, NONE OF THESE, UNLINK and SEARCH AGAIN: no claim is refused, their own is taken back', async () => {
		const id = add('Routed Film');
		searches['Routed Film'] = [film(271, 'Routed Film', 2001), film(272, 'Routed Film', 2011)];
		details[271] = film(271, 'Routed Film', 2001);
		await links.tmdbPass({ now: NOW });

		const linked = await api({ series: id, link: 271 });
		expect(linked.status).toBe(200);
		expect(linked.body.claim).toEqual({
			tmdbId: 271,
			linkedAt: db
				.prepare(`SELECT linked_at FROM series_tmdb_links WHERE series_id = ?`)
				.pluck()
				.get(id)
		});
		for (const claim of [undefined, { tmdbId: 271 }, { decision: 'maybe', decidedAt: 1 }])
			expect(await api({ series: id, undo: 'link', claim })).toEqual(refused);
		expect(await api({ series: id, undo: 'link', claim: linked.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});

		// UNLINK of a link made since: its own claim takes it back, and the link returns.
		await api({ series: id, link: 271 });
		const unlinked = await api({ series: id, unlink: true });
		expect(unlinked.body.claim).toMatchObject({ decision: 'unlinked' });
		expect(await api({ series: id, undo: 'unlink' })).toEqual(refused);
		expect(await api({ series: id, undo: 'unlink', claim: unlinked.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});
		expect(links.tmdbLinkState(id)!.linked).toMatchObject({ tmdbId: 271 });

		links.tmdbUndo(id, { link: null, decision: null });
		const none = await api({ series: id, none: true });
		expect(none.body.claim).toMatchObject({ decision: 'none' });
		expect(await api({ series: id, undo: 'none', claim: none.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});

		searches['Routed'] = [];
		const searched = await api({ series: id, search: 'Routed' });
		expect(searched.body).toMatchObject({ outcome: 'found', found: 0 });
		expect(await api({ series: id, undo: 'search', claim: {} })).toEqual(refused);
		expect(await api({ series: id, undo: 'search', claim: searched.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});
	});
});
