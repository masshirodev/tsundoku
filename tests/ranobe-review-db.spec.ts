import { vi, beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.RANOBE_TOKEN = 'rb_test';
process.env.RANOBE_URL = 'https://ranobe.test/api/v1';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const rb = await import('$lib/server/ranobe');
const rv = await import('$lib/server/ranobe-review');
const seasonLinks = await import('$lib/server/season-links');

const db = getDb();
const NOW = Date.UTC(2026, 8, 27, 14, 20);
seedSample(db, NOW);

const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number }).id;
const hentoid = (db.prepare(`SELECT id FROM roots WHERE name = 'Hentoid'`).get() as { id: number })
	.id;
/** A novel series of one EPUB volume, with `n` chapters and `read` of them read. */
function volume(title: string, n = 3, read = 0, rootId = root, source = 'epub'): number {
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at) VALUES (?, ?, 'novel', ?, 230, ?, ?)`
			)
			.run(rootId, title, source, NOW, NOW).lastInsertRowid
	);
	for (let i = 1; i <= n; i++)
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, read_at, file) VALUES (?, ?, ?, ?, ?, ?)`
		).run(id, i, `Chapter ${i}`, NOW, i <= read ? NOW : null, `${title}.epub`);
	return id;
}
const V2 = volume('The Beginning After the End, Vol. 2', 3, 3);
const V3 = volume('The Beginning After the End, Vol. 3');
const V8 = volume('The Beginning After The End 08');
const V8B = volume('The Beginning After the End Volume 8');
const LOTM = volume('Lord of the Mysteries: 1-1429');
const HIDDEN = volume('The Beginning After the End, Vol. 9');
db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(HIDDEN);
const FROM_HENTOID = volume('The Beginning After the End, Vol. 10', 3, 0, hentoid, 'hentoid');

// ---- Ranobe, faked --------------------------------------------------------------------------

type Call = { method: string; path: string; query: string };
let calls: Call[] = [];
let down = false;
const tbate = {
	ref: 'w388',
	kind: { id: 'web_novel', label: 'Web novel' },
	title: 'The Beginning After the End',
	matched: 'The Beginning After the End',
	status: 'ongoing',
	years: '2017–',
	cover: { url: '/img/388.jpg', sensitive: false },
	units: { volume: 9 }
};
const side = {
	...tbate,
	ref: 'w1301',
	title: 'The Beginning After the End: Side Stories',
	cover: { url: '/img/1301.jpg', sensitive: true },
	units: { volume: 1 }
};
const json = (d: unknown, status = 200) =>
	new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
rb.setRanobeFetch(async (input, init) => {
	if (down) throw new TypeError('fetch failed');
	const url = new URL(String(input));
	const path = url.pathname.replace('/api/v1', '');
	calls.push({ method: init?.method ?? 'GET', path, query: url.search });
	if (path === '/lookup') return json({ results: {} });
	if (path === '/search') {
		const q = url.searchParams.get('q') ?? '';
		return json({
			items: q.startsWith('The Beginning After the End') ? [tbate, side] : [],
			nextCursor: null
		});
	}
	if (path === '/works/w2')
		return json({
			ref: 'w2',
			title: 'Lord of the Mysteries',
			kind: { id: 'web_novel' },
			cover: null,
			editions: [
				{ ref: 'e5', lang: 'en', origin: 'licensed', format: 'ebook', units: { chapter: 1432 } }
			],
			snapshot: { status: 'completed' }
		});
	if (path.startsWith('/works/')) return json({ error: { code: 'not_found' } }, 404);
	if (path === '/me/library') return json({ items: [], nextCursor: null });
	return json({ error: { code: 'not_found' } }, 404);
});

beforeEach(() => {
	calls = [];
	down = false;
});

const searched = () =>
	calls.filter((c) => c.path === '/search').map((c) => new URLSearchParams(c.query).get('q'));
const queueIds = () => rv.ranobeQueue().map((i) => i.seriesId);

describe('searching', () => {
	it('searches by title with the volume taken off, novels only, never hidden or Hentoid', async () => {
		await rb.syncRanobe(NOW);
		const qs = searched();
		expect(qs).toContain('The Beginning After the End');
		expect(qs).toContain('Lord of the Mysteries');
		expect(calls.find((c) => c.path === '/search')?.query).toContain('kind=light_novel,web_novel');
		// Nothing of a hidden series or Hentoid's is ever asked, even its title.
		const asked = db
			.prepare(`SELECT series_id FROM ranobe_searches`)
			.all()
			.map((r) => (r as { series_id: number }).series_id);
		expect(asked).not.toContain(HIDDEN);
		expect(asked).not.toContain(FROM_HENTOID);
		// A search links nothing: the user chooses.
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM ranobe_links WHERE via != 'lookup'`).get()
		).toEqual({ n: 0 });
	});

	it('queues what it found, with nothing found at the back', () => {
		const q = rv.ranobeQueue();
		expect(q.map((i) => i.seriesId)).toEqual(expect.arrayContaining([V2, V3, V8, V8B, LOTM]));
		expect(q.at(-1)?.found).toBe(0);
		const item = q.find((i) => i.seriesId === V2)!;
		expect(item.candidates.map((c) => c.work)).toEqual(['w388', 'w1301']);
		expect(item.candidates[0]).toMatchObject({
			why: 'TITLE EQUAL WITHOUT “VOL. 2”',
			ids: 'RANOBE W388 · WEB NOVEL',
			coverUrl: 'https://ranobe.test/img/388.jpg',
			href: 'https://ranobe.ink/w388'
		});
		// A sensitive cover is never drawn.
		expect(item.candidates[1]).toMatchObject({
			coverUrl: null,
			coverNote: 'SENSITIVE · NOT SHOWN'
		});
		expect(item.rows.find((r) => r.label === 'ANILIST')?.value).toBe('NOT LINKED');
		expect(item.searchedLine).toBe(
			'NO ANILIST OR MAL ID TO SAY WHICH · SEARCHED RANOBE, NOVELS ONLY · 2 FOUND'
		);
	});
});

describe('LINK, and the same work for its siblings (1b)', () => {
	it('links, and offers the siblings with nothing preselected', async () => {
		const r = await rv.linkFromReview(V2, 'w388', 'review', NOW);
		expect(r.title).toBe('The Beginning After the End');
		expect(r.siblings.map((s) => s.seriesId)).toEqual(expect.arrayContaining([V3, V8, V8B]));
		expect(r.siblings.map((s) => s.seriesId)).not.toContain(HIDDEN);
		expect(r.siblings.map((s) => s.seriesId)).not.toContain(LOTM);
		// Two copies of volume 8: the second says so.
		expect(r.siblings.filter((s) => s.meta.endsWith('A SECOND COPY'))).toHaveLength(1);
		expect(
			db.prepare(`SELECT work, via, volume FROM ranobe_links WHERE series_id = ?`).get(V2)
		).toEqual({
			work: 'w388',
			via: 'review',
			volume: '2'
		});
		// Left out, a sibling leads with the work (1c).
		expect(rv.ranobeItem(V3)?.candidates[0]).toMatchObject({
			work: 'w388',
			why: 'CHOSEN FOR VOL. 2 JUST NOW',
			prior: true
		});
	});

	it('links the ones tapped, and UNDO puts them back', () => {
		const done = rv.linkMany([V8, V8B], 'w388', NOW);
		expect(done).toEqual([V8, V8B]);
		expect(queueIds()).not.toContain(V8);
		expect(rv.undoMany(done, { work: 'w388', linkedAt: NOW })).toEqual({ undone: done, kept: [] });
		expect(queueIds()).toEqual(expect.arrayContaining([V8, V8B]));
		// UNDO is no decision: the pass may still link them.
		expect(db.prepare(`SELECT COUNT(*) AS n FROM ranobe_decisions`).get()).toEqual({ n: 0 });
	});

	it('UNDO of the LINK takes back what it gave the siblings', () => {
		expect(rv.undoLink(V2, { work: 'w388', linkedAt: NOW })).toBe(true);
		expect(rv.ranobeItem(V3)?.candidates.some((c) => c.prior)).toBe(false);
		expect(queueIds()).toContain(V2);
	});
});

describe('the other decisions', () => {
	it('NOT ON RANOBE settles it, and UNDO unsettles it', () => {
		rv.notOnRanobe(LOTM, NOW);
		expect(queueIds()).not.toContain(LOTM);
		expect(rv.ranobeAccount().notOn).toBeGreaterThanOrEqual(1);
		expect(rv.undoNone(LOTM, NOW)).toBe(true);
		expect(queueIds()).toContain(LOTM);
	});

	it('SKIP sends it to the back', () => {
		rv.skip(V3, NOW);
		expect(queueIds().at(-1)).toBe(V3);
	});

	it('PASTE reads the work by its id, and LINK takes it', async () => {
		const r = await rv.linkFromReview(LOTM, 'w2', 'pasted', NOW);
		expect(r.title).toBe('Lord of the Mysteries');
		// PASTE reads the work by its id first; then the link's own steps follow at
		// once (afterLinking: the edition, the units, the reads so far), not at the
		// next pass, which is what "Ane no Tomodachi" missed.
		expect(calls[0].path).toBe('/works/w2');
		await vi.waitFor(() => expect(calls.length).toBeGreaterThan(1));
		expect(db.prepare(`SELECT via FROM ranobe_links WHERE series_id = ?`).get(LOTM)).toEqual({
			via: 'pasted'
		});
		await expect(rv.linkFromReview(V3, 'w999', 'pasted', NOW)).rejects.toThrow();
	});

	it('SEARCH AGAIN waits for the pass when Ranobe is down, and UNDO restores it', async () => {
		down = true;
		expect(await rv.searchAgain(V3, 'TBATE', NOW)).toEqual({ outcome: 'queued' });
		expect(queueIds()).not.toContain(V3);
		expect(rv.undoSearch(V3, { queued: 'TBATE' })).toBe(true);
		expect(queueIds()).toContain(V3);
		expect(rv.ranobeItem(V3)?.candidates).toHaveLength(2);
	});

	it('UNLINK on the series screen is a decision the pass keeps', async () => {
		rb.unlinkSeries(LOTM, NOW);
		await rb.syncRanobe(NOW);
		expect(db.prepare(`SELECT 1 FROM ranobe_links WHERE series_id = ?`).get(LOTM)).toBeUndefined();
		expect(searched()).not.toContain('Lord of the Mysteries');
	});
});

describe('the series screen and SETTINGS', () => {
	it('draws the link row and the line for a linked novel', () => {
		rv.linkMany([V8], 'w388', NOW);
		db.prepare(`UPDATE ranobe_links SET edition = 'e9' WHERE work = 'w388'`).run();
		db.prepare(`UPDATE entries SET ranobe_unit = 'e9:volume:8' WHERE series_id = ?`).run(V8);
		db.prepare(`UPDATE entries SET read_at = ? WHERE series_id = ? AND position = 1`).run(NOW, V8);
		const s = rv.ranobeSeries(V8)!;
		expect(s.link).toMatchObject({ work: 'w388', href: 'https://ranobe.ink/w388' });
		expect(s.link?.meta).toContain('RANOBE W388 · ENGLISH EDITION');
		expect(s.facts.half).toEqual({ unit: 'e9:volume:8', read: 1, of: 3 });
		expect(rv.ranobeSeries(HIDDEN)?.facts.hidden).toBe(true);
		expect(rv.ranobeSeries(FROM_HENTOID)).toBeNull();
	});

	it('counts SETTINGS from the database', () => {
		const a = rv.ranobeAccount();
		expect(a).toMatchObject({ configured: true, passAt: NOW });
		expect(a.linked).toBe(
			(db.prepare(`SELECT COUNT(*) AS n FROM ranobe_links`).get() as { n: number }).n
		);
		// TO CHOOSE and NOT ON RANOBE never count one series twice.
		expect(a.toChoose).toBe(rv.ranobeQueue().filter((i) => i.found > 0).length);
	});
});

describe('UNDO takes back only what its act wrote: acted on again since, it is refused', () => {
	let n = 0;
	/** A family of its own per case: volumes of one title, none of them searched or linked yet. */
	const family = (vols: number) => {
		n += 1;
		return Array.from({ length: vols }, (_, i) => volume(`Undo Shelf ${n}, Vol. ${i + 1}`));
	};
	/** A candidate the review offers, as a search would have kept it. */
	const offer = (id: number, work: string, rank = 0) =>
		db
			.prepare(
				`INSERT INTO ranobe_candidates (series_id, work, rank, data) VALUES (?, ?, ?, ?)
				ON CONFLICT (series_id, work) DO UPDATE SET rank = excluded.rank, data = excluded.data`
			)
			.run(
				id,
				work,
				rank,
				JSON.stringify({
					work,
					kind: 'web_novel',
					title: `Work ${work}`,
					matched: `Work ${work}`,
					status: 'ongoing',
					years: '2020–',
					units: {},
					cover: null
				})
			);
	const linkOf = (id: number) =>
		db.prepare(`SELECT work, via, linked_at FROM ranobe_links WHERE series_id = ?`).get(id) as
			{ work: string; via: string; linked_at: number } | undefined;
	const candidatesOf = (id: number) =>
		db
			.prepare(`SELECT work, rank FROM ranobe_candidates WHERE series_id = ? ORDER BY rank, work`)
			.all(id) as { work: string; rank: number }[];

	it('LINK, then a pass’s relink: refused, and the newer link stands', async () => {
		const [a] = family(2);
		offer(a, 'wa');
		await rv.linkFromReview(a, 'wa', 'review', NOW);
		rb.linkWork(a, 'wpass', 'lookup', NOW + 1, { title: 'Passed' });
		expect(() => rv.undoLink(a, { work: 'wa', linkedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(a)).toEqual({ work: 'wpass', via: 'lookup', linked_at: NOW + 1 });
	});

	it('LINK, then LINK again: refused, and the siblings keep the newer work’s candidates', async () => {
		const [a, b] = family(2);
		offer(a, 'wa');
		offer(a, 'wb');
		await rv.linkFromReview(a, 'wa', 'review', NOW);
		await rv.linkFromReview(a, 'wb', 'review', NOW + 1);
		const sibling = candidatesOf(b);
		expect(sibling).toEqual(
			expect.arrayContaining([
				{ work: 'wa', rank: -1 },
				{ work: 'wb', rank: -1 }
			])
		);
		expect(() => rv.undoLink(a, { work: 'wa', linkedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(a)).toMatchObject({ work: 'wb', linked_at: NOW + 1 });
		expect(candidatesOf(b)).toEqual(sibling);
		// No claim, or another series’ link: refused too.
		expect(() => rv.undoLink(a, null)).toThrow(seasonLinks.RELINKED);
		// The newer LINK’s own UNDO takes it, and cleans its own work’s candidates.
		expect(rv.undoLink(a, { work: 'wb', linkedAt: NOW + 1 })).toBe(true);
		expect(linkOf(a)).toBeUndefined();
		expect(candidatesOf(b)).toEqual([{ work: 'wa', rank: -1 }]);
		// Nothing left is nothing to take back.
		expect(rv.undoLink(a, { work: 'wb', linkedAt: NOW + 1 })).toBe(false);
	});

	it('LINK, then the same work linked again, or another linked in the same moment: refused', async () => {
		const [a, b, c] = family(3);
		offer(a, 'wa');
		offer(a, 'wb');
		await rv.linkFromReview(a, 'wa', 'review', NOW);
		await rv.linkFromReview(a, 'wa', 'review', NOW + 1);
		expect(() => rv.undoLink(a, { work: 'wa', linkedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(a)).toMatchObject({ work: 'wa', linked_at: NOW + 1 });

		// Two acts in one millisecond: the work tells them apart.
		await rv.linkFromReview(a, 'wb', 'review', NOW + 1);
		expect(() => rv.undoLink(a, { work: 'wa', linkedAt: NOW + 1 })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(a)).toMatchObject({ work: 'wb' });

		// A pass's relink of the same work in that moment: the review never made it.
		offer(b, 'wc');
		await rv.linkFromReview(b, 'wc', 'review', NOW);
		rb.linkWork(b, 'wc', 'lookup', NOW, { title: 'Passed' });
		expect(() => rv.undoLink(b, { work: 'wc', linkedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(b)).toMatchObject({ work: 'wc', via: 'lookup' });
		void c;
	});

	it('LINK N MORE, then one of them linked to the same work again: that one is kept', () => {
		const [, b, c] = family(3);
		expect(rv.linkMany([b, c], 'wm', NOW)).toEqual([b, c]);
		rb.linkWork(c, 'wm', 'review', NOW + 1, { title: 'Again' });
		expect(rv.undoMany([b, c], { work: 'wm', linkedAt: NOW })).toEqual({ undone: [b], kept: [c] });
		expect(linkOf(c)).toMatchObject({ work: 'wm', linked_at: NOW + 1 });
	});

	it('LINK N MORE, then one of them linked again: UNDO takes back the rest, and says which it kept', () => {
		const [a, b, c] = family(3);
		void a;
		const linked = rv.linkMany([b, c], 'wm', NOW);
		expect(linked).toEqual([b, c]);
		rb.linkWork(c, 'wc', 'review', NOW + 1, { title: 'Again' });
		expect(rv.undoMany([b, c], { work: 'wm', linkedAt: NOW })).toEqual({
			undone: [b],
			kept: [c]
		});
		expect(linkOf(b)).toBeUndefined();
		expect(linkOf(c)).toMatchObject({ work: 'wc', linked_at: NOW + 1 });
		// None left to undo, one kept: refused.
		expect(() => rv.undoMany([b, c], { work: 'wm', linkedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(linkOf(c)).toMatchObject({ work: 'wc' });
	});

	it('NOT ON RANOBE twice, then the first UNDO: refused; and after a LINK: refused', async () => {
		const [a, b] = family(2);
		rv.notOnRanobe(a, NOW);
		rv.notOnRanobe(a, NOW + 1);
		expect(() => rv.undoNone(a, NOW)).toThrow(seasonLinks.RELINKED);
		expect(
			db.prepare(`SELECT decision, at FROM ranobe_decisions WHERE series_id = ?`).get(a)
		).toEqual({ decision: 'none', at: NOW + 1 });
		expect(rv.undoNone(a, NOW + 1)).toBe(true);
		expect(rv.undoNone(a, NOW + 1)).toBe(false);

		rv.notOnRanobe(b, NOW);
		offer(b, 'wl');
		await rv.linkFromReview(b, 'wl', 'review', NOW + 1);
		expect(() => rv.undoNone(b, NOW)).toThrow(seasonLinks.RELINKED);
		expect(linkOf(b)).toMatchObject({ work: 'wl' });
	});

	it('SEARCH AGAIN, then a pass’s search: refused, and the pass’s candidates stand', async () => {
		const [a] = family(1);
		expect(await rv.searchAgain(a, 'The Beginning After the End', NOW)).toEqual({
			outcome: 'found',
			found: 2
		});
		db.prepare(`DELETE FROM ranobe_candidates WHERE series_id = ?`).run(a);
		await rb.searchOne(a, 'The Beginning After the End', NOW + 1);
		const passed = candidatesOf(a);
		expect(() => rv.undoSearch(a, { searchedAt: NOW })).toThrow(seasonLinks.RELINKED);
		expect(candidatesOf(a)).toEqual(passed);
		expect(
			db.prepare(`SELECT searched_at FROM ranobe_searches WHERE series_id = ?`).pluck().get(a)
		).toBe(NOW + 1);
	});

	it('SEARCH AGAIN, then a sibling’s LINK puts its work first: UNDO keeps that candidate', async () => {
		const [a, b] = family(2);
		await rv.searchAgain(a, 'The Beginning After the End', NOW);
		offer(b, 'wsib');
		await rv.linkFromReview(b, 'wsib', 'review', NOW + 1);
		expect(candidatesOf(a)).toContainEqual({ work: 'wsib', rank: -1 });
		expect(rv.undoSearch(a, { searchedAt: NOW })).toBe(true);
		// The search's own candidates went, the sibling's chosen work stayed.
		expect(candidatesOf(a)).toEqual([{ work: 'wsib', rank: -1 }]);
		expect(rv.undoSearch(a, { searchedAt: NOW })).toBe(false);
	});

	it('SEARCH AGAIN after a sibling’s LINK, then that LINK’s UNDO: the search’s UNDO brings back no stale first', async () => {
		const [a, b] = family(2);
		offer(b, 'wsib');
		await rv.linkFromReview(b, 'wsib', 'review', NOW);
		expect(candidatesOf(a)).toEqual([{ work: 'wsib', rank: -1 }]);
		await rv.searchAgain(a, 'The Beginning After the End', NOW + 1);
		expect(rv.undoLink(b, { work: 'wsib', linkedAt: NOW })).toBe(true);
		expect(candidatesOf(a).some((c) => c.work === 'wsib')).toBe(false);
		expect(rv.undoSearch(a, { searchedAt: NOW + 1 })).toBe(true);
		expect(candidatesOf(a)).toEqual([]);
	});

	it('a sibling’s LINK, SEARCH AGAIN, then both UNDOs, the search’s first: no stale first is left', async () => {
		const [a, b] = family(2);
		offer(b, 'wsib');
		await rv.linkFromReview(b, 'wsib', 'review', NOW);
		await rv.searchAgain(a, 'The Beginning After the End', NOW + 1);
		expect(rv.undoSearch(a, { searchedAt: NOW + 1 })).toBe(true);
		expect(candidatesOf(a)).toEqual([{ work: 'wsib', rank: -1 }]);
		expect(rv.undoLink(b, { work: 'wsib', linkedAt: NOW })).toBe(true);
		expect(candidatesOf(a)).toEqual([]);
	});

	it('SEARCH AGAIN, a sibling’s LINK of a work it had offered before, then both UNDOs: the old offer comes back', async () => {
		const [a, b] = family(2);
		offer(a, 'wold', 0);
		await rv.searchAgain(a, 'The Beginning After the End', NOW);
		expect(candidatesOf(a).some((c) => c.work === 'wold')).toBe(false);
		offer(b, 'wold');
		await rv.linkFromReview(b, 'wold', 'review', NOW + 1);
		expect(rv.undoSearch(a, { searchedAt: NOW })).toBe(true);
		// Still the sibling's first; what lies under it is the offer the search replaced.
		expect(candidatesOf(a)).toEqual([{ work: 'wold', rank: -1 }]);
		expect(rv.undoLink(b, { work: 'wold', linkedAt: NOW + 1 })).toBe(true);
		expect(candidatesOf(a)).toEqual([{ work: 'wold', rank: 0 }]);
	});

	it('a queued SEARCH AGAIN’s UNDO takes back its own query only', async () => {
		const [a] = family(1);
		down = true;
		expect(await rv.searchAgain(a, 'Mine', NOW)).toEqual({ outcome: 'queued' });
		expect(await rv.searchAgain(a, 'Theirs', NOW + 1)).toEqual({ outcome: 'queued' });
		expect(() => rv.undoSearch(a, { queued: 'Mine' })).toThrow(seasonLinks.RELINKED);
		expect(rv.undoSearch(a, { queued: 'Theirs' })).toBe(true);
		expect(
			db.prepare(`SELECT query, searched_at FROM ranobe_searches WHERE series_id = ?`).get(a)
		).toEqual({ query: 'Mine', searched_at: null });
	});
});

describe('through /api/links/ranobe: each act answers its claim, and its UNDO posts it back', () => {
	const api = async (body: object) => {
		const { POST } = await import('../src/routes/api/links/ranobe/+server');
		try {
			const r = await POST({
				request: new Request('http://x/api/links/ranobe', {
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
	const refused = { status: 409, body: { message: seasonLinks.RELINKED } };

	it('LINK, NOT ON RANOBE and SEARCH AGAIN: no claim is refused, their own is taken back', async () => {
		const a = volume('Routed Shelf, Vol. 1');
		const b = volume('Routed Shelf, Vol. 2');
		db.prepare(
			`INSERT INTO ranobe_candidates (series_id, work, rank, data) VALUES (?, 'wr', 0, ?)`
		).run(a, JSON.stringify({ work: 'wr', title: 'Routed', kind: 'web_novel', units: {} }));
		const linked = await api({ series: a, link: 'wr' });
		expect(linked.status).toBe(200);
		const claim = linked.body.claim as { work: string; linkedAt: number };
		expect(claim).toEqual({
			work: 'wr',
			linkedAt: db.prepare(`SELECT linked_at FROM ranobe_links WHERE series_id = ?`).pluck().get(a)
		});
		for (const none of [undefined, { work: 'wr' }, { work: 'wr', linkedAt: 1.5 }])
			expect(await api({ series: a, undo: 'link', claim: none })).toEqual(refused);
		expect(await api({ series: a, undo: 'link', claim })).toEqual({
			status: 200,
			body: { ok: true }
		});

		const none = await api({ series: b, none: true });
		expect(await api({ series: b, undo: 'none' })).toEqual(refused);
		expect(await api({ series: b, undo: 'none', claim: none.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});

		const searched = await api({ series: b, search: 'The Beginning After the End' });
		expect(searched.body).toMatchObject({ outcome: 'found', found: 2 });
		expect(await api({ series: b, undo: 'search', claim: {} })).toEqual(refused);
		expect(await api({ series: b, undo: 'search', claim: searched.body.claim })).toEqual({
			status: 200,
			body: { ok: true }
		});
	});

	it('LINK N MORE answers its claim, and its UNDO says which it took back', async () => {
		const [b, c] = [volume('Routed Many, Vol. 2'), volume('Routed Many, Vol. 3')];
		const many = await api({ series: b, many: [b, c], work: 'wmany' });
		expect(many.body).toMatchObject({ ok: true, linked: [b, c] });
		expect(await api({ series: b, undo: 'many', many: [b, c] })).toEqual(refused);
		expect(await api({ series: b, undo: 'many', many: [b, c], claim: many.body.claim })).toEqual({
			status: 200,
			body: { ok: true, undone: [b, c], kept: [] }
		});
		// Taken back already: nothing to take back.
		expect(await api({ series: b, undo: 'many', many: [b, c], claim: many.body.claim })).toEqual({
			status: 200,
			body: { ok: false, undone: [], kept: [] }
		});
	});
});
