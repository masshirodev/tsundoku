import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import Database from 'better-sqlite3';

const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tsundoku-work-edit-'));
// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.COVER_DIR = join(dir, 'covers');
process.env.COVER_PICTURES_DIR = join(dir, 'cover-pictures');
process.env.IMPORT_DIR = join(dir, 'imports');

/**
 * A Work's own name, other names and cover (doc/WORKS.md, "Its names and its
 * cover"): one save with one UNDO, every way a Work ends and comes back, another
 * Work under its id, and with reveal off nothing that hints at a hidden part. The
 * hidden cases change the hidden part alone and compare the whole answer.
 */
const { getDb, climb } = await import('$lib/server/db');
const works = await import('$lib/server/works');
const { search, listTiles, setHidden } = await import('$lib/server/library');
const { readWorkCover } = await import('$lib/server/covers');
const { namedPictures } = await import('$lib/server/backup');
const { hasPicture, sweepPictures } = await import('$lib/server/series-covers');
const { AUTOMATIC, coverSign } = await import('$lib/library/cover-pick');
const { editOf, openedFacts } = await import('$lib/library/series-edit');
const { editUndo } = await import('../src/routes/series/[id]/posted-facts');
const { workEditView } = await import('../src/routes/work/[id]/edit/view.server');
const { load } = await import('../src/routes/work/[id]/+page.server');
const pick = await import('../src/routes/api/works/[id]/cover/pick/+server');
const picture = await import('../src/routes/api/works/[id]/cover/picture/[name]/+server');
const coverRoute = await import('../src/routes/api/works/[id]/cover/+server');
const { setRevealed } = await import('$lib/server/prefs');

const db = getDb();
db.prepare(`INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', ?)`).run(dir);
mkdirSync(process.env.COVER_DIR, { recursive: true });
const colours = ['#e02020', '#20c040', '#2040e0'];
let n = 0;
async function part(title = `Part ${++n}`) {
	const id = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, added_at, cover_key, cover_at) VALUES (1, ?, 'manga', ?, 'x', ?)`
			)
			.run(title, ++n, n).lastInsertRowid
	);
	const colour = colours[id % 3];
	writeFileSync(
		join(process.env.COVER_DIR!, `${id}.webp`),
		// Of a width of its own: no two parts' covers are one picture.
		await sharp({ create: { width: 200 + id, height: 290, channels: 3, background: colour } })
			.webp()
			.toBuffer()
	);
	return id;
}
async function work(name: string, parts = 2) {
	const ids: number[] = [];
	for (let i = 0; i < parts; i++) ids.push(await part());
	const { work } = works.createWork({ seriesIds: ids, name });
	return { ...work, parts: ids };
}
type W = { id: number; createdAt: number };

// The cookies a real reveal leaves, signed as the app signs them.
const jar = new Map<string, string>();
const cookiesOf = (reveal: boolean) => {
	jar.clear();
	const cookies = {
		get: (k: string) => jar.get(k),
		set: (k: string, v: string) => void jar.set(k, v),
		delete: (k: string) => void jar.delete(k)
	};
	if (reveal) setRevealed(cookies as never, true, false);
	return cookies;
};
const call = (
	handler: (e: never) => unknown,
	params: Record<string, string | number>,
	reveal: boolean,
	q = '',
	body?: object
) =>
	Promise.resolve().then(
		() =>
			handler({
				params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, `${v}`])),
				cookies: cookiesOf(reveal),
				url: new URL(`http://x/?${q}`),
				request: new Request('http://x/', {
					method: body ? 'POST' : 'GET',
					body: body && JSON.stringify(body)
				})
			} as never) as Response
	);
const status = (p: Promise<Response>) =>
	p.then(
		(r) => r.status,
		(e: { status: number }) => e.status
	);

/** Takes a part's cover in the picker, as the page does; its name. */
async function take(w: W, of: number, reveal = true): Promise<string> {
	const r = await call(pick.POST as never, { id: w.id }, reveal, 'way=has', { key: String(of) });
	const a = (await r.json()) as { state: string; picture: { name: string } };
	expect(a.state).toBe('kept');
	return a.picture.name;
}
type Typed = { name?: string; names?: string[]; cover?: string | null; cut?: number };
/** SAVE, with what the page opened with as this viewer sees it. */
function save(w: W, typed: Typed, reveal = true, opened = works.workEditFacts(w.id, reveal)!) {
	const edit = editOf(openedFacts(opened.facts), {
		title: typed.name ?? opened.facts.title,
		names: typed.names ?? opened.facts.names,
		description: '',
		status: '',
		keep: {},
		cover:
			typed.cover === undefined
				? []
				: [
						{
							of: null,
							was: coverSign(opened.cover),
							to: { ...AUTOMATIC, picture: typed.cover ?? '', cut: typed.cut ?? null }
						}
					]
	});
	return works.saveWork(w.id, w.createdAt, edit, reveal);
}
function saved(w: W, typed: Typed, reveal = true) {
	const s = save(w, typed, reveal);
	if (s?.kind !== 'saved') throw new Error(`not saved: ${JSON.stringify(s)}`);
	return editUndo(JSON.parse(JSON.stringify(s.undo)), w.id)!;
}
const row = (id: number) =>
	db.prepare(`SELECT * FROM works WHERE id = ?`).get(id) as Record<string, string | number | null>;
const kept = (id: number) => {
	const { id: _id, ...rest } = row(id);
	void _id;
	return rest;
};

describe('one save', () => {
	it('renames, names and covers, and one UNDO puts it all back, twice pressed', async () => {
		const w = await work('The Run');
		const before = kept(w.id);
		const name = await take(w, w.parts[0]);
		const undo = saved(w, { name: ' The  Whole Run ', names: ['Run'], cover: name, cut: 0.5 });
		expect(row(w.id)).toMatchObject({
			name: 'The Whole Run',
			// The name it had joins the others, as a series' title does.
			other_names: JSON.stringify(['The Run', 'Run']),
			cover_picture: name,
			cover_cut: 0.5,
			cover_from: expect.stringMatching(/^part:Part \d+$/),
			cover_part: w.parts[0]
		});
		expect(works.undoWorkSave(w.id, w.createdAt, undo, true)).toMatchObject({
			back: ['title', 'names', 'cover'],
			not: []
		});
		expect(kept(w.id)).toEqual(before);
		expect(works.undoWorkSave(w.id, w.createdAt, undo, true)).toMatchObject({ already: true });
	});
	it('leaves what changed since, and refuses what can’t be kept', async () => {
		const w = await work('Since');
		const undo = saved(w, { name: 'Since Then', cover: await take(w, w.parts[1]) });
		saved(w, { name: 'Since Again' });
		expect(works.undoWorkSave(w.id, w.createdAt, undo, true)).toMatchObject({
			back: ['cover'],
			not: ['title']
		});
		expect(save(w, { name: '  ' })).toMatchObject({ refusals: [{ fact: 'title', why: 'blank' }] });
		for (const cover of [`${'0'.repeat(40)}.webp`, '../../x'])
			expect(save(w, { cover })).toMatchObject({ refusals: [{ fact: 'cover', why: 'picture' }] });
		const other = await work('Other');
		expect(save(w, { cover: await take(other, other.parts[0]) })).toMatchObject({
			kind: 'refused'
		});
		expect(row(w.id).name).toBe('Since Again');
	});
	it('tells another device’s change, and refuses another Work under the id', async () => {
		const w = await work('Two Hands');
		const opened = works.workEditFacts(w.id, true)!;
		saved(w, { name: 'Theirs' });
		expect(save(w, { name: 'Mine' }, true, opened)).toMatchObject({
			kind: 'conflict',
			conflicts: [{ fact: 'title', yours: 'Mine', theirs: 'Theirs' }]
		});
		const undo = saved(w, { name: 'Last' });
		works.ungroup(w.id);
		const [a, b] = [await part(), await part()];
		const { work: next } = works.createWork({ seriesIds: [a, b], name: 'Next' });
		expect(next.id).toBe(w.id);
		expect(() => save(w, { name: 'X' })).toThrow(works.StaleWorkError);
		expect(() => works.undoWorkSave(w.id, w.createdAt, undo, true)).toThrow(works.StaleWorkError);
		expect(row(next.id).name).toBe('Next');
	});
});

describe('where its cover and its names show', () => {
	it('on its tile, in the search by any name, and on its screen', async () => {
		const w = await work('Paper Moon');
		const name = await take(w, w.parts[1]);
		saved(w, { names: ['Kami no Tsuki'], cover: name });
		const version = works.workCovers([w.id], false).get(w.id)!;
		const tile = listTiles({ reveal: false, shelf: 'all' }).find((c) => c.tile?.id === w.id)!.tile!;
		expect(tile.cover).toBe(version);
		const hits = search('kami no', false).works;
		expect(hits.map((h) => [h.name, h.cover])).toEqual([['Paper Moon', version]]);
		expect(search('Paper Moon', false).works).toHaveLength(1);
		expect(works.workPage(w.id, { reveal: false })!.cover).toBe(version);
		expect((await readWorkCover(w.id, false))!.version).toBe(version);
		// The cut alone is another picture, at another address.
		saved(w, { cover: name, cut: 1 });
		expect(works.workCovers([w.id], false).get(w.id)).not.toBe(version);
	});
});

describe('every way a Work ends, then its UNDO', () => {
	const ways: [string, (w: W & { parts: number[] }) => () => void][] = [
		[
			'UNGROUP',
			(w) => {
				const f = works.ungroup(w.id, w.createdAt);
				return () => works.undoUngroup(f);
			}
		],
		[
			'TAKE OUT of the second to last',
			(w) => {
				const f = works.takeOut(w.id, w.parts[0]);
				expect(f.ended).not.toBeNull();
				return () => works.undoTakeOut(f);
			}
		],
		[
			'a part moved into another Work',
			(w) => {
				const other = db.prepare(`SELECT id FROM works WHERE id != ? LIMIT 1`).get(w.id) as {
					id: number;
				};
				const f = works.addSeries(other.id, w.parts[0]);
				expect(f.ended).toHaveLength(1);
				return () => works.undoAdd(f);
			}
		],
		[
			'GROUP of its parts into a new one',
			(w) => {
				const f = works.createWork({ seriesIds: w.parts, name: 'Taken Over' });
				return () => works.undoCreate(f);
			}
		]
	];
	it.each(ways)('%s', async (_, end) => {
		await work('Elsewhere');
		const w = await work('Comes Back');
		const name = await take(w, w.parts[1]);
		saved(w, { name: 'Came Back', names: ['Once', 'Twice'], cover: name, cut: 0.3 });
		const before = kept(w.id);
		const undo = end(w);
		expect(db.prepare(`SELECT 1 FROM works WHERE created_at = ?`).get(w.createdAt)).toBeUndefined();
		// While it can come back, its picture is named and no sweep takes it.
		expect(namedPictures(db).has(name)).toBe(true);
		sweepPictures(Date.now() + 30 * 86_400_000);
		sweepPictures(Date.now() + 60 * 86_400_000);
		expect(hasPicture(name)).toBe(true);
		undo();
		const back = db.prepare(`SELECT id FROM works WHERE created_at = ?`).get(w.createdAt) as W;
		expect(kept(back.id)).toEqual(before);
		expect(
			db.prepare(`SELECT COUNT(*) AS n FROM works_ended WHERE name = 'Came Back'`).get()
		).toEqual({
			n: 0
		});
	});
	it('one that ended with a deleted part keeps its facts a week, and no longer', async () => {
		const w = await work('With A Part');
		saved(w, { names: ['Kept A While'] });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(w.parts[0]);
		expect(row(w.id)).toBeUndefined();
		const ended = () =>
			db.prepare(`SELECT other_names AS n FROM works_ended WHERE name = 'With A Part'`).get();
		expect(ended()).toEqual({ n: '["Kept A While"]' });
		db.prepare(`UPDATE works_ended SET ended_at = ended_at - ?`).run(8 * 86_400_000);
		works.ungroup((await work('Another End')).id);
		expect(ended()).toBeUndefined();
	});
	it('its cover is named for that week, and the sweep clears what is past it', async () => {
		const w = await work('With A Cover');
		const name = await take(w, w.parts[0]);
		saved(w, { cover: name });
		works.ungroup(w.id);
		const rows = () =>
			db.prepare(`SELECT COUNT(*) FROM works_ended WHERE name = 'With A Cover'`).pluck().get();
		sweepPictures();
		expect([rows(), namedPictures(db).has(name)]).toEqual([1, true]);
		db.prepare(`UPDATE works_ended SET ended_at = ended_at - ?`).run(8 * 86_400_000);
		expect([rows(), namedPictures(db).has(name)]).toEqual([1, false]);
		sweepPictures();
		expect(rows()).toBe(0);
	});
});

describe('with reveal off, a hidden part', () => {
	afterEach(() => db.exec(`UPDATE series SET hidden = 0`));
	/** Every answer the page, the tile, the search and the picker give this viewer. */
	async function told(w: W) {
		const options = await call(pick.GET as never, { id: w.id }, false, 'way=has');
		return JSON.stringify([
			workEditView(w.id, false),
			works.workPage(w.id, { reveal: false })!.cover,
			[...works.workCovers([w.id], false)],
			search('Half Seen', false).works,
			listTiles({ reveal: false, shelf: 'all' }).filter((c) => c.tile?.id === w.id),
			await options.json()
		]);
	}
	const mixed = async () => {
		const w = await work('Half Seen', 3);
		setHidden([w.parts[2]], true);
		return w;
	};

	it('is offered by nothing and counted by nothing', async () => {
		const w = await mixed();
		const before = await told(w);
		expect(before).not.toContain(`"${w.parts[2]}"`);
		// Its cover, its title and whether there is one at all change nothing.
		db.prepare(`UPDATE series SET title = 'Planted', cover_at = NULL WHERE id = ?`).run(w.parts[2]);
		expect(await told(w)).toBe(before);
		// Asked for by its id while it does have a cover: told what a part without one is.
		db.prepare(`UPDATE series SET cover_at = 1 WHERE id = ?`).run(w.parts[2]);
		const take = async (reveal: boolean) =>
			(
				await call(pick.POST as never, { id: w.id }, reveal, 'way=has', { key: `${w.parts[2]}` })
			).json();
		expect(await take(false)).toEqual({ state: 'refused', why: 'silent' });
		expect(await take(true)).toMatchObject({ state: 'kept' });
	});
	it('gives no cover: not on the tile, the search, the screen or at its own address', async () => {
		const w = await mixed();
		const before = await told(w);
		const name = await take(w, w.parts[2]);
		saved(w, { cover: name, cut: 0.2 });
		expect(await told(w)).toBe(before);
		for (const [reveal, want] of [
			[true, 200],
			[false, 404]
		] as const) {
			expect(await status(call(coverRoute.GET as never, { id: w.id }, reveal))).toBe(want);
			expect(await status(call(picture.GET as never, { id: w.id, name }, reveal))).toBe(want);
		}
	});
	it('hidden after the choice counts too, and shown again it is back', async () => {
		const w = await work('Half Seen', 3);
		const name = await take(w, w.parts[0], false);
		saved(w, { cover: name }, false);
		expect(works.workCovers([w.id], false).size).toBe(1);
		setHidden([w.parts[0]], true);
		expect(works.workCovers([w.id], false).size).toBe(0);
		expect(await status(call(picture.GET as never, { id: w.id, name }, false))).toBe(404);
		expect(workEditView(w.id, false)!.cover.own.choice).toEqual(AUTOMATIC);
		setHidden([w.parts[0]], false);
		expect(works.workCovers([w.id], false).size).toBe(1);
	});
	it('a save of the name leaves the hidden choice as it is; a new cover replaces it, with no conflict', async () => {
		const w = await mixed();
		const name = await take(w, w.parts[2]);
		saved(w, { cover: name, cut: 0.2 });
		const was = row(w.id);
		saved(w, { name: 'Half Seen Still' }, false);
		expect(row(w.id)).toMatchObject({
			name: 'Half Seen Still',
			cover_picture: name,
			cover_cut: 0.2,
			cover_part: was.cover_part,
			cover_set_at: was.cover_set_at
		});
		const s = save(w, { cover: await take(w, w.parts[0], false) }, false);
		expect(s).toMatchObject({ kind: 'saved', changed: ['cover'] });
		const undo = s!.kind === 'saved' ? s!.undo : null;
		expect(JSON.stringify(undo)).not.toContain(name);
		expect(undo!.cover).toMatchObject([{ was: AUTOMATIC }]);
		works.undoWorkSave(w.id, w.createdAt, undo!, false);
		expect(row(w.id)).toMatchObject({ cover_picture: '', cover_part: null });
	});
	it('an UNDO never brings its cover back for someone who may not see it', async () => {
		const w = await mixed();
		saved(w, { cover: await take(w, w.parts[2]) });
		const undo = saved(w, { cover: await take(w, w.parts[0]) });
		const before = row(w.id);
		expect(works.undoWorkSave(w.id, w.createdAt, undo, false)).toMatchObject({
			back: [],
			lost: true
		});
		expect(row(w.id)).toEqual(before);
		expect(works.undoWorkSave(w.id, w.createdAt, undo, true)).toMatchObject({ back: ['cover'] });
		expect(row(w.id).cover_part).toBe(w.parts[2]);
	});
	it('deleted, its cover stays hidden; a shown part’s becomes the Work’s own', async () => {
		const w = await mixed();
		const name = await take(w, w.parts[2]);
		saved(w, { cover: name });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(w.parts[2]);
		expect(row(w.id)).toMatchObject({ cover_picture: name, cover_part: -1 });
		expect([true, false].map((r) => works.workCovers([w.id], r).size)).toEqual([1, 0]);
		const x = await work('Shown', 3);
		saved(x, { cover: await take(x, x.parts[0]) });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(x.parts[0]);
		expect(row(x.id).cover_part).toBeNull();
		expect(works.workCovers([x.id], false).size).toBe(1);
		// And it is cut again as one of theirs is, by either viewer.
		const own = row(x.id).cover_picture as string;
		for (const [reveal, cut] of [
			[false, 0.3],
			[true, 0.6],
			[false, 0.9]
		] as const) {
			const at = { id: x.id, name: own };
			expect(await status(call(picture.GET as never, at, reveal))).toBe(200);
			const undo = saved(x, { cover: own, cut }, reveal);
			expect(row(x.id)).toMatchObject({ cover_picture: own, cover_cut: cut, cover_part: null });
			expect(works.workCovers([x.id], false).size).toBe(1);
			expect(works.undoWorkSave(x.id, x.createdAt, undo, reveal)).toMatchObject({
				back: ['cover']
			});
			expect(row(x.id)).toMatchObject({ cover_picture: own, cover_part: null });
			saved(x, { cover: own, cut }, reveal);
		}
	});

	/** Another series given the id of one that is gone, and shown. */
	async function another(id: number) {
		db.prepare(
			`INSERT INTO series (id, root_id, title, kind, added_at) VALUES (?, 1, 'Another', 'manga', ?)`
		).run(id, ++n);
		setHidden([id], false);
	}
	async function servesNone(w: W, name: string) {
		expect(row(w.id)).toMatchObject({ cover_picture: name, cover_part: -1 });
		expect(works.workCovers([w.id], false).size).toBe(0);
		expect(await status(call(coverRoute.GET as never, { id: w.id }, false))).toBe(404);
		expect(await status(call(picture.GET as never, { id: w.id, name }, false))).toBe(404);
		// Still theirs who may see it.
		expect(await status(call(coverRoute.GET as never, { id: w.id }, true))).toBe(200);
		expect(await status(call(picture.GET as never, { id: w.id, name }, true))).toBe(200);
	}
	it('a series given the deleted part’s id shows none of its cover, cut again since', async () => {
		const w = await mixed();
		const name = await take(w, w.parts[2]);
		saved(w, { cover: name });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(w.parts[2]);
		saved(w, { cover: name, cut: 0.4 });
		await another(w.parts[2]);
		await servesNone(w, name);
		saved(w, { cover: name, cut: 0.7 });
		await servesNone(w, name);
	});
	it('picked again from its part, deleted and added again, it is that part’s: shown and hidden with it', async () => {
		const w = await mixed();
		const gone = w.parts[2];
		const name = await take(w, gone);
		saved(w, { cover: name });
		const file = join(process.env.COVER_DIR!, `${gone}.webp`);
		const bytes = readFileSync(file);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(gone);
		// Added again: another row, with the very cover it had.
		const again = await part('Added Again');
		writeFileSync(join(process.env.COVER_DIR!, `${again}.webp`), bytes);
		works.addSeries(w.id, again);
		// Cut again with nothing picked, it is nobody's still.
		saved(w, { cover: name, cut: 0.4 });
		await servesNone(w, name);

		expect(await take(w, again)).toBe(name);
		const undo = saved(w, { cover: name, cut: 0.7 });
		expect(row(w.id)).toMatchObject({ cover_picture: name, cover_cut: 0.7, cover_part: again });
		expect(works.workCovers([w.id], false).size).toBe(1);
		expect(await status(call(coverRoute.GET as never, { id: w.id }, false))).toBe(200);
		// Cut again, put back by UNDO, or left alone: it is that part's.
		saved(w, { cover: name, cut: 0.2 });
		expect(row(w.id).cover_part).toBe(again);
		setHidden([again], true);
		const hidden = async () => {
			expect(works.workCovers([w.id], false).size).toBe(0);
			expect(await status(call(coverRoute.GET as never, { id: w.id }, false))).toBe(404);
			expect(await status(call(picture.GET as never, { id: w.id, name }, false))).toBe(404);
		};
		await hidden();
		works.undoWorkSave(w.id, w.createdAt, undo, true);
		expect(row(w.id).cover_part).toBe(again);
		await hidden();
		// And its id, once it is gone too, gives it to no one else.
		db.prepare(`DELETE FROM series WHERE id = ?`).run(again);
		await another(again);
		await servesNone(w, name);
	});
	it('nor by the UNDO of a later cover, pressed once the id is another’s', async () => {
		const w = await mixed();
		const name = await take(w, w.parts[2]);
		saved(w, { cover: name });
		const undo = saved(w, { cover: await take(w, w.parts[0]) });
		db.prepare(`DELETE FROM series WHERE id = ?`).run(w.parts[2]);
		await another(w.parts[2]);
		// Not worn now: told from what was brought alone, and refused to who may not see it.
		expect(await status(call(picture.GET as never, { id: w.id, name }, false))).toBe(404);
		expect(works.undoWorkSave(w.id, w.createdAt, undo, false)).toMatchObject({ lost: true });
		expect(works.undoWorkSave(w.id, w.createdAt, undo, true)).toMatchObject({ back: ['cover'] });
		await servesNone(w, name);
	});
	it('nor by a pick not saved yet, whose part went and whose id is another’s', async () => {
		const w = await mixed();
		const name = await take(w, w.parts[2]);
		db.prepare(`DELETE FROM series WHERE id = ?`).run(w.parts[2]);
		await another(w.parts[2]);
		expect(save(w, { cover: name }, false)).toMatchObject({ kind: 'refused' });
		saved(w, { cover: name });
		await servesNone(w, name);
	});
	it('a picture of the reader’s own shows while any part does; with every part hidden the Work is a 404', async () => {
		const w = await mixed();
		// Brought with no part: theirs.
		const name = await take(w, w.parts[0]);
		const { bringFor, workOwnerOf } = {
			bringFor: (await import('$lib/server/series-covers')).bringFor,
			workOwnerOf: works.workOwner(w.id, true)!
		};
		bringFor(workOwnerOf, name, 'mine');
		saved(w, { cover: name });
		expect(row(w.id)).toMatchObject({ cover_from: 'mine', cover_part: null });
		expect(await status(call(coverRoute.GET as never, { id: w.id }, false))).toBe(200);
		setHidden(w.parts, true);
		expect(await status(call(coverRoute.GET as never, { id: w.id }, false))).toBe(404);
		expect(await status(call(picture.GET as never, { id: w.id, name }, false))).toBe(404);
		expect(await status(call(pick.GET as never, { id: w.id }, false, 'way=has'))).toBe(404);
		expect(workEditView(w.id, false)).toBeNull();
		expect(save(w, { name: 'X' }, false, works.workEditFacts(w.id, true)!)).toBeNull();
		await expect(
			Promise.resolve().then(() =>
				load({ params: { id: `${w.id}` }, cookies: cookiesOf(false) } as never)
			)
		).rejects.toMatchObject({ status: 404 });
	});
});

describe('migration 94', () => {
	it('leaves every Work as it was, and runs again', () => {
		const old = new Database(':memory:');
		old.pragma('foreign_keys = ON');
		climb(old, 93);
		old.exec(`INSERT INTO works (id, name, created_at, order_mode) VALUES (1, 'Old', 5, 'hand')`);
		climb(old);
		old.pragma('user_version = 93');
		climb(old);
		expect(old.prepare(`SELECT * FROM works`).get()).toMatchObject({
			name: 'Old',
			created_at: 5,
			other_names: '[]',
			cover_picture: '',
			cover_part: null
		});
	});
});

rmSync(join(dir, 'imports'), { recursive: true, force: true });
