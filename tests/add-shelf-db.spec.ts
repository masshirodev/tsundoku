import { beforeAll, describe, expect, it } from 'vitest';
import type { PlannedEntry, PlannedSeries } from '$lib/import/plan';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.ENGINE_TOKEN = 't';

const { getDb } = await import('$lib/server/db');
const { ensureRoot, writeSeries } = await import('$lib/server/import/write');
const { forgetSourceUse } = await import('$lib/server/library-sources');
const flags = await import('$lib/server/engine/source-flags');
const { addToLibrary, sourceMangaId, undoAdd } = await import('$lib/server/engine/backend');
const { createCollection, listShelves, seriesDetail, setInCollection } =
	await import('$lib/server/library');
const { keyOf } = await import('$lib/library/downloads');
const { RELINKED } = await import('$lib/server/season-links');
const {
	addedBand,
	addedLanding,
	bandShelfList,
	bandShelves,
	BAND_UNKNOWN,
	newShelfAdded,
	shelveAdded,
	SHELVE_GONE
} = await import('../src/routes/browse/added.server');

/**
 * PUT ON A SHELF on the ADDED band (doc/BROWSE.md, "Shelves in the
 * ADD band"): a chip's write and + NEW SHELF's, against an in-memory library
 * reached through the app's own actions (an ADD outside reveal from a source
 * with ADDED HIDDEN on, as the preview's action runs it), and what UNDO does
 * to the shelves after.
 */

const db = getDb();
const NOW = Date.UTC(2026, 10, 7, 12);
const SRC = '510';
const root = ensureRoot(db, 'Mihon', '/nowhere/Mihon', false);
const entry = (n: number, url: string): PlannedEntry => ({
	position: n,
	label: `Ch. ${n}`,
	title: '',
	sourceUrl: url,
	scanlator: '',
	available: false,
	file: `c${n}.cbz`,
	bytes: 0,
	pageCount: 10,
	addedAt: NOW,
	readAt: null,
	lastPosition: null,
	lastOpenedAt: null,
	history: null
});
const plan = (originKey: string, title: string): PlannedSeries => ({
	originKey,
	source: 'mihon',
	title,
	kind: 'manga',
	rating: 0,
	favourite: false,
	hidden: false,
	shelves: [],
	tags: [],
	description: '',
	status: '',
	direction: null,
	addedAt: NOW,
	sourceUrl: '',
	path: '',
	entries: [entry(1, `${originKey}/c1`), entry(2, `${originKey}/c2`)]
});
const idOf = (key: string) =>
	(db.prepare(`SELECT id FROM series WHERE origin_key = ?`).get(key) as { id: number }).id;

db.prepare(
	`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at)
	VALUES ('en.shelf', 'Shelf Source', 'manga', 1, '1.0', '1.4', ?, 0, 0)`
).run('en.shelf'.padEnd(64, 'x'));
db.prepare(
	`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, 'en.shelf', 'Shelf Source', 'en', 'https://shelf.example')`
).run(SRC);
// Two shown series, so one ADD hidden leaves the source found: the band is the source page's.
for (const p of ['/manga/s1', '/manga/s2'])
	writeSeries(plan(keyOf(SRC, p), `Shown ${p}`), { rootId: root, jobId: null, now: NOW }, db);
flags.setSourceFlag(SRC, 'addedHidden', true);
forgetSourceUse();

const later = createCollection('Later');
const faves = createCollection('Faves');

/** A browsing record of `path`, then ADD outside reveal as the preview's action runs it, and the band's URL. */
async function addHidden(path: string) {
	const key = keyOf(SRC, path);
	const id = sourceMangaId(SRC, path);
	writeSeries(
		plan(key, `Added ${path}`),
		{ rootId: root, jobId: null, now: NOW, browsing: true },
		db
	);
	const r = await flags.addWatchingHidden(key, () => addToLibrary(id, NOW));
	const to = new URL(addedLanding(r, id, `/browse/${SRC}`, false, { added: id }), 'http://x');
	return { id, key, seriesId: r.seriesId, to };
}
/**
 * A chip's post, as AddedBand's form makes it: the band's claim (its URL's
 * `claim`) included. Null leaves the field out, as a page from before the
 * field would.
 */
const chip = (
	seriesId: number,
	preview: string,
	collection: number,
	on: boolean,
	claim: string | null
) => {
	const f = new FormData();
	f.set('series', String(seriesId));
	f.set('preview', preview);
	f.set('collection', String(collection));
	f.set('on', on ? '1' : '0');
	if (claim !== null) f.set('claim', claim);
	return f;
};
/** The claim a band's URL carries. */
const claimOf = (added: { to: URL }) => added.to.searchParams.get('claim');
const shelvesOf = (seriesId: number) => seriesDetail(seriesId, true)?.collections ?? [];

describe('a chip on the band', () => {
	it('puts the band’s series on a shelf, on two, and a second tap takes one off', async () => {
		const a = await addHidden('/manga/a');
		expect(a.to.pathname).toBe(`/browse/${SRC}`);
		expect(a.to.searchParams.get('added')).toBe('hidden');
		const band = await addedBand(a.to.searchParams, SRC, false);
		expect(band?.seriesId).toBe(a.seriesId);
		expect(bandShelves(band)).toEqual([]);
		expect(bandShelves(null)).toEqual([]);

		expect(await shelveAdded(chip(a.seriesId, a.id, later, true, claimOf(a)), SRC)).toEqual({
			collection: later,
			on: true
		});
		// The same tap twice is the same write: still on it once.
		expect(await shelveAdded(chip(a.seriesId, a.id, later, true, claimOf(a)), SRC)).toEqual({
			collection: later,
			on: true
		});
		await shelveAdded(chip(a.seriesId, a.id, faves, true, claimOf(a)), SRC);
		expect(bandShelves(band).sort()).toEqual([later, faves].sort());
		// BROWSE's band (any source's) shelves it the same.
		await shelveAdded(chip(a.seriesId, a.id, faves, false, claimOf(a)), null);
		expect(bandShelves(band)).toEqual([later]);
		// Hidden still: the chip did not show it.
		expect(seriesDetail(a.seriesId, false)).toBeNull();
		// A post with no claim (a page from before the field) names no ADD:
		// refused with UNDO's words, and nothing shelved.
		expect(await shelveAdded(chip(a.seriesId, a.id, faves, true, null), SRC)).toEqual({
			status: 409,
			message: RELINKED
		});
		expect(bandShelves(band)).toEqual([later]);
	});

	it('refuses a shelf that does not exist, and a band that is not its series’', async () => {
		const b = await addHidden('/manga/b');
		expect(await shelveAdded(chip(b.seriesId, b.id, 9999, true, claimOf(b)), SRC)).toEqual({
			status: 400,
			message: 'no such shelf'
		});
		const bad = chip(b.seriesId, b.id, later, true, claimOf(b));
		bad.set('collection', 'x');
		expect(await shelveAdded(bad, SRC)).toMatchObject({ status: 400 });
		// Another series' id under this preview: the band's own facts don't hold.
		const shown = idOf(keyOf(SRC, '/manga/s1'));
		expect(await shelveAdded(chip(shown, b.id, later, true, claimOf(b)), SRC)).toEqual({
			status: 409,
			message: SHELVE_GONE
		});
		expect(shelvesOf(shown)).toEqual([]);
		// Another source page's band.
		expect(await shelveAdded(chip(b.seriesId, b.id, later, true, claimOf(b)), '999')).toMatchObject(
			{
				status: 409
			}
		);
		expect(shelvesOf(b.seriesId)).toEqual([]);
	});

	it('UNDO takes both back: the series and its shelves; a chip tapped after UNDO shelves nothing', async () => {
		const c = await addHidden('/manga/c');
		await shelveAdded(chip(c.seriesId, c.id, later, true, claimOf(c)), SRC);
		await shelveAdded(chip(c.seriesId, c.id, faves, true, claimOf(c)), SRC);
		expect(shelvesOf(c.seriesId).length).toBe(2);
		expect(await undoAdd(c.seriesId)).toBe(true);
		// The series row is gone, and its shelf rows with it (ON DELETE CASCADE).
		const rows = db
			.prepare(`SELECT COUNT(*) AS n FROM collection_series WHERE series_id = ?`)
			.get(c.seriesId) as { n: number };
		expect(rows.n).toBe(0);
		expect(await shelveAdded(chip(c.seriesId, c.id, later, true, claimOf(c)), SRC)).toEqual({
			status: 409,
			message: SHELVE_GONE
		});
		const after = db
			.prepare(`SELECT COUNT(*) AS n FROM collection_series WHERE series_id = ?`)
			.get(c.seriesId) as { n: number };
		expect(after.n).toBe(0);
		// The shelves themselves stay: only the series left them.
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM collections WHERE id IN (?, ?)`).get(later, faves)
		).toEqual({
			n: 2
		});
	});
});

describe('+ NEW SHELF on the band', () => {
	/** The action's own URL on the page the band landed on, and that page's source (BROWSE's is none). */
	const at = (to: URL) => ({
		here: new URL(`http://app.test${to.pathname}?/newShelf`),
		source: to.pathname === '/browse' ? null : SRC,
		other: to.pathname === '/browse' ? `/browse/${SRC}` : '/browse'
	});
	const named = (name: string) => {
		const f = new FormData();
		f.set('name', name);
		return f;
	};

	it('makes the shelf, puts the band’s series on it, and lands on the band with the sheet closed', async () => {
		const d = await addHidden('/manga/d');
		const { here, source } = at(d.to);
		const band = `http://app.test${d.to.pathname}?${d.to.searchParams}&new=shelf`;
		const r = await newShelfAdded(named('  To Read  '), band, here, source);
		expect(r).toHaveProperty('to');
		if (!('to' in r)) return;
		const to = new URL(r.to, 'http://app.test');
		expect(to.pathname).toBe(d.to.pathname);
		expect(to.searchParams.has('new')).toBe(false);
		expect(to.searchParams.get('series')).toBe(String(d.seriesId));
		expect(shelvesOf(d.seriesId)).toEqual([r.collection]);
		const name = db.prepare(`SELECT name FROM collections WHERE id = ?`).get(r.collection);
		expect(name).toEqual({ name: 'To Read' });
		// The same name again is the same shelf (createCollection), and the series stays on it once.
		const again = await newShelfAdded(named('To Read'), band, here, source);
		expect(again).toMatchObject({ collection: r.collection });
		expect(shelvesOf(d.seriesId)).toEqual([r.collection]);
	});

	// A browser or an extension set to no-referrer sends none: the sheet posts
	// the band's own address, which is read first (c791).
	it('reads the band the sheet posts, with no Referer at all', async () => {
		const f2 = await addHidden('/manga/f2');
		const { here, source } = at(f2.to);
		const form = named('No Referer');
		form.set('band', `${f2.to.pathname}?${f2.to.searchParams}&new=shelf`);
		const r = await newShelfAdded(form, null, here, source);
		expect(r).toHaveProperty('to');
		if (!('to' in r)) return;
		expect(new URL(r.to, 'http://app.test').searchParams.has('new')).toBe(false);
		expect(shelvesOf(f2.seriesId)).toEqual([r.collection]);
		// The field must name this page too: another page's address is no band of this one's.
		const elsewhere = named('Elsewhere');
		elsewhere.set('band', `/somewhere-else?${f2.to.searchParams}`);
		expect(await newShelfAdded(elsewhere, null, here, source)).toEqual({
			status: 409,
			message: BAND_UNKNOWN
		});
	});

	it('makes nothing for a band it cannot read, or one that is gone', async () => {
		const e = await addHidden('/manga/e');
		const { here, source, other } = at(e.to);
		const count = () =>
			(db.prepare(`SELECT COUNT(*) AS n FROM collections`).get() as { n: number }).n;
		const before = count();
		const band = `http://app.test${e.to.pathname}?${e.to.searchParams}`;
		for (const referer of [
			null,
			'',
			'not a url',
			// Another origin, and another page of this one.
			`http://evil.example${e.to.pathname}?${e.to.searchParams}`,
			`http://app.test${other}?${e.to.searchParams}`,
			// This page, without a band.
			`http://app.test${e.to.pathname}`
		])
			// Nothing here says which series: not "gone", which would be false.
			expect(await newShelfAdded(named('Nope'), referer, here, source), String(referer)).toEqual({
				status: 409,
				message: BAND_UNKNOWN
			});
		expect(await newShelfAdded(named('   '), band, here, source)).toEqual({
			status: 400,
			message: 'a shelf needs a name'
		});
		expect(await undoAdd(e.seriesId)).toBe(true);
		expect(await newShelfAdded(named('After Undo'), band, here, source)).toEqual({
			status: 409,
			message: SHELVE_GONE
		});
		expect(count()).toBe(before);
	});
});

describe('the band’s own shelves', () => {
	// Its own world inside the file: three shelves no other case uses, placed
	// so that the library's order (position, then id) is not the ids' order.
	let empty = 0;
	let shown = 0;
	let others = 0;
	let hiddenOther = 0;
	// Made when this block runs, not when the file is read: the cases above count shelves.
	beforeAll(() => {
		empty = createCollection('Band Empty');
		shown = createCollection('Band Shown');
		others = createCollection('Band Others');
		const place = db.prepare(`UPDATE collections SET position = ? WHERE id = ?`);
		place.run(1001, shown);
		place.run(1002, empty);
		place.run(1003, others);
		setInCollection([idOf(keyOf(SRC, '/manga/s1'))], shown, true);
		// A hidden series that is not the band's: its shelf is named nowhere while reveal is off.
		const otherKey = keyOf('999', '/manga/elsewhere');
		writeSeries(
			{ ...plan(otherKey, 'Hidden Elsewhere'), hidden: true },
			{ rootId: root, jobId: null, now: NOW },
			db
		);
		hiddenOther = idOf(otherKey);
		setInCollection([hiddenOther], others, true);
	});
	const ids = (list: { key: string }[]) =>
		list.map((s) => Number(s.key.slice(2))).filter((id) => [empty, shown, others].includes(id));
	const keys = (list: { key: string }[]) => ids(list).map((id) => `c:${id}`);

	it('keeps the shelf its series is on, at its place, and names no other hidden one', async () => {
		expect(seriesDetail(hiddenOther, false)).toBeNull();
		const g = await addHidden('/manga/g');
		const band = await addedBand(g.to.searchParams, SRC, false);
		expect(band?.seriesId).toBe(g.seriesId);
		// Before the tap: the empty shelf is the reader's own, and named.
		expect(ids(bandShelfList(band, false))).toEqual([shown, empty]);

		await shelveAdded(chip(g.seriesId, g.id, empty, true, claimOf(g)), SRC);
		// The rule itself is unchanged: with only a hidden series on it, the library names it nowhere.
		expect(keys(listShelves({ reveal: false, withNew: false }))).toEqual([`c:${shown}`]);
		// The band still names it, at the same place, with its visible count (0).
		const list = bandShelfList(band, false);
		expect(ids(list)).toEqual([shown, empty]);
		expect(list.find((s) => s.key === `c:${empty}`)).toEqual({
			key: `c:${empty}`,
			name: 'Band Empty',
			kind: 'collection',
			count: 0
		});
		// Only collections, in the library's order (position, then id) across the whole list.
		expect(list.every((s) => s.kind === 'collection')).toBe(true);
		const order = (
			db.prepare(`SELECT id FROM collections ORDER BY position, id`).all() as { id: number }[]
		).map((r) => `c:${r.id}`);
		const at = list.map((s) => order.indexOf(s.key));
		expect(at.every((i) => i >= 0)).toBe(true);
		expect(at).toEqual([...at].sort((a, b) => a - b));
		// Taken off again, the shelf is empty and named by the rule itself.
		await shelveAdded(chip(g.seriesId, g.id, empty, false, claimOf(g)), SRC);
		expect(ids(bandShelfList(band, false))).toEqual([shown, empty]);
		expect(keys(listShelves({ reveal: false, withNew: false }))).toEqual([
			`c:${shown}`,
			`c:${empty}`
		]);
	});

	it('names no shelf another hidden series is on, even once its own series is on it', async () => {
		const i = await addHidden('/manga/i');
		const band = await addedBand(i.to.searchParams, SRC, false);
		// A chip tapped inside reveal, or a post naming any shelf's id: the write is taken.
		await shelveAdded(chip(i.seriesId, i.id, others, true, claimOf(i)), SRC);
		await shelveAdded(chip(i.seriesId, i.id, empty, true, claimOf(i)), SRC);
		expect(shelvesOf(i.seriesId).sort()).toEqual([empty, others].sort());
		// Outside reveal the shelf other hidden series are on keeps its name theirs;
		// the one only the band's series is on is still kept.
		expect(ids(bandShelfList(band, false))).toEqual([shown, empty]);
		expect(
			bandShelfList(band, false).some((s) => s.name === 'Band Others' || s.key === `c:${others}`)
		).toBe(false);
		// Inside reveal it is the library's like any shelf.
		expect(ids(bandShelfList(band, true))).toEqual([shown, empty, others]);
		expect(await undoAdd(i.seriesId)).toBe(true);
	});

	it('is the library’s own list with reveal on, and nothing with no band', async () => {
		const h = await addHidden('/manga/h');
		const band = await addedBand(h.to.searchParams, SRC, true);
		await shelveAdded(chip(h.seriesId, h.id, empty, true, claimOf(h)), SRC);
		expect(ids(bandShelfList(band, true))).toEqual([shown, empty, others]);
		expect(bandShelfList(band, true)).toEqual(
			listShelves({ reveal: true, withNew: false }).filter((s) => s.kind === 'collection')
		);
		expect(bandShelfList(null, false)).toEqual([]);
		expect(bandShelfList(null, true)).toEqual([]);
		await undoAdd(h.seriesId);
	});
});
