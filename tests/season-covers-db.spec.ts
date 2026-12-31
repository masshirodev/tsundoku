import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupedCard } from '$lib/library/grouped';

// A cover's site is asked only when it's on the internet (net-guard.ts): the
// test's site is. Every other case here runs a pass that asks no site.
vi.mock('node:dns/promises', () => ({
	lookup: async () => [{ address: '93.184.215.14', family: 4 }]
}));

const work = mkdtempSync(join(tmpdir(), 'tsundoku-season-covers-'));
const covers = join(work, 'covers');
const kept = join(covers, 'seasons');
afterAll(() => rmSync(work, { recursive: true, force: true }));
// Before anything imports db.ts: getDb() reads this once and memoises. A cover
// folder of this file's own, which no other spec's sweep reaches.
process.env.DATABASE_PATH = ':memory:';
process.env.COVER_DIR = covers;

const { getDb } = await import('$lib/server/db');
const books = await import('$lib/server/books');
const { readSeasonCover, refreshCovers } = await import('$lib/server/covers');
const { deleteSeries } = await import('$lib/server/delete');
const lib = await import('$lib/server/library');
const { samplePage } = await import('$lib/server/pages/sample');
const { reviewItem } = await import('$lib/server/catalogue');
const { editView } = await import('../src/routes/series/[id]/edit/view.server');

/**
 * The cover a season keeps in a merged show: copied when it joins, carried by
 * every move of a season, drawn behind the show's face, and swept once no row
 * names it.
 */

const db = getDb();
const T = Date.UTC(2026, 10, 9);
const [ONE, TWO, THREE, FOUR] = [11, 12, 13, 14];
const picture = (id: number) => `the picture of ${id}`;

beforeEach(() => {
	db.exec(`DELETE FROM season_merges; DELETE FROM series; DELETE FROM roots`);
	rmSync(covers, { recursive: true, force: true });
	mkdirSync(covers, { recursive: true });
	db.exec(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'Aniyomi', '/lib/Anime', 0)`);
	for (const id of [ONE, TWO, THREE, FOUR]) {
		// Each file is its key's picture, so the row is stamped with that key (migration 106).
		db.prepare(
			`INSERT INTO series (id, root_id, title, kind, hue, added_at, source, path, origin_key,
				public, in_library, cover_url, cover_key, cover_file_key, cover_at)
			VALUES (?, 1, ?, 'anime', 1, ?, 'Aniyomi', '', ?, 1, 1, ?, ?, ?, ?)`
		).run(
			id,
			`Tide ${id}`,
			T,
			`aniyomi:7:/tide-${id}`,
			`https://pictures.example/${id}.jpg`,
			`url:https://pictures.example/${id}.jpg`,
			`url:https://pictures.example/${id}.jpg`,
			T
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, season, episode_number)
			VALUES (?, 1, 'Ep. 1', ?, 1, 1)`
		).run(id, T);
		writeFileSync(join(covers, `${id}.webp`), picture(id));
	}
});

const merge = (...seriesIds: number[]) => books.mergeSeasons({ seriesIds }).seriesId;
const files = (show: number) =>
	db
		.prepare(`SELECT cover_file FROM series_season_facts WHERE series_id = ? ORDER BY season`)
		.pluck()
		.all(show) as (string | null)[];
/** Each season's picture, in order, read from the file its row names. */
const pictures = (show: number) =>
	files(show).map((f) => (f === null ? null : readFileSync(join(kept, f), 'utf8')));
const were = (...ids: (number | null)[]) => ids.map((id) => (id === null ? null : picture(id)));
const card = (id: number) =>
	lib.listTiles({ reveal: true }).find((c) => c.id === id) as GroupedCard;
/** What stands behind the face, nearest first. */
const behind = (id: number) =>
	card(id).seasons!.behind.map((b) =>
		b.cover === null ? null : readFileSync(join(kept, b.cover), 'utf8')
	);
const forget = (show: number) =>
	db.prepare(`UPDATE series_season_facts SET cover_file = NULL WHERE series_id = ?`).run(show);
/** Every kept file is older than a merge can take. */
const age = () => {
	for (const f of readdirSync(kept)) utimesSync(join(kept, f), new Date(0), new Date(0));
};
const pass = () => refreshCovers({ remote: false });

afterEach(() => vi.unstubAllGlobals());
/**
 * A pass that may ask the site, which answers each address a picture of its own
 * (the thumbnail is made from real bytes); returns the addresses it was asked.
 */
async function remotePass(): Promise<string[]> {
	const asked: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string | URL) => {
			asked.push(String(url));
			const n = Number(/pictures\.example\/(\d+)\.jpg/.exec(String(url))?.[1]);
			if (!n) return new Response('', { status: 404 });
			return new Response(new Uint8Array(samplePage(n * 20, 1)), {
				headers: { 'content-type': 'image/png' }
			});
		})
	);
	await refreshCovers({ remote: true });
	vi.unstubAllGlobals();
	return asked;
}
const coverOf = (id: number) =>
	db
		.prepare(
			`SELECT cover_key AS key, cover_file_key AS stamp, cover_url AS url, cover_at AS at
			FROM series WHERE id = ?`
		)
		.get(id) as { key: string; stamp: string | null; url: string; at: number | null };
const thumb = (id: number) => readFileSync(join(covers, `${id}.webp`));

describe('a merge keeps each season’s cover', () => {
	it('copies it under a name of its own, and the sheets behind the face are the others’', () => {
		const show = merge(ONE, TWO, THREE, FOUR);
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE, FOUR));
		expect(files(show).every((f) => /^[0-9a-f]{40}\.webp$/.test(f!))).toBe(true);
		expect(card(show).seasons).toMatchObject({
			count: 4,
			behind: [
				{ series: show, season: 2 },
				{ series: show, season: 3 }
			]
		});
		expect(behind(show)).toEqual(were(TWO, THREE));
		// The id is another series' one day: the copy doesn't change with its file.
		writeFileSync(join(covers, `${TWO}.webp`), 'a stranger');
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE, FOUR));
	});

	it('is one sheet for two seasons', () => {
		const show = merge(ONE, TWO);
		expect(behind(show)).toEqual(were(TWO));
	});

	it('has none for a season with no cover, whatever file is under its id', () => {
		db.prepare(`UPDATE series SET cover_at = NULL WHERE id = ?`).run(TWO);
		rmSync(join(covers, `${THREE}.webp`));
		const show = merge(ONE, TWO, THREE);
		expect(files(show).map((f) => f !== null)).toEqual([true, false, false]);
		expect(behind(show)).toEqual([null, null]);
	});

	it('merges all the same when a copy can’t be made', () => {
		writeFileSync(kept, 'a file where the folder goes');
		const show = merge(ONE, TWO);
		expect(files(show)).toEqual([null, null]);
		rmSync(kept);
	});

	it('gives a series that is no show no key at all', () => {
		merge(ONE, TWO);
		expect('seasons' in card(THREE)).toBe(false);
	});
});

describe('a season’s cover goes where the season goes', () => {
	it('ADD TO A SHOW, its UNDO, and a take-out’s UNDO', () => {
		const show = merge(ONE, TWO);
		const added = books.appendSeasons({ showId: show, seriesIds: [THREE, FOUR] });
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE, FOUR));
		books.undoAppend(show, added.at);
		expect(pictures(show)).toEqual(were(ONE, TWO));
		books.appendSeasons({ showId: show, seriesIds: [THREE], now: T + 5 });
		books.takeOutSeason(show, 2);
		expect(pictures(show)).toEqual(were(ONE, THREE));
		books.putSeasonBack(show, TWO, 2);
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE));
	});

	it('renumbered, and the face’s own season is never behind it', () => {
		const show = merge(ONE, TWO, THREE);
		books.renumberSeasons(show, [3, 1, 2]);
		expect(pictures(show)).toEqual(were(THREE, ONE, TWO));
		expect(behind(show)).toEqual(were(THREE, TWO));
	});

	it('the first season taken out: the rest keep theirs under the show’s new row', () => {
		const show = merge(ONE, TWO, THREE, FOUR);
		books.takeOutSeason(show, 1);
		expect(files(show)).toEqual([]);
		expect(pictures(TWO)).toEqual(were(TWO, THREE, FOUR));
	});

	it('the first season taken out: the show’s kept picture still reads as its cover on LINKS', async () => {
		const show = merge(ONE, TWO, THREE);
		books.takeOutSeason(show, 1);
		// The series screen's own pass after a take-out: this computer's files only.
		await refreshCovers({ ids: [TWO], remote: false });
		const row = db.prepare(`SELECT cover_key, cover_at FROM series WHERE id = ?`).get(TWO) as {
			cover_key: string;
			cover_at: number | null;
		};
		// No key, since the file isn't the show's picture; still drawn, as the tile draws it.
		expect(row.cover_key).toBe('');
		expect(row.cover_at).not.toBeNull();
		expect(thumb(TWO).toString()).toBe(picture(TWO));
		expect(card(TWO).cover).not.toBeNull();
		const item = reviewItem(TWO, true)!;
		expect(item.hasCover).toBe(true);
		expect(item.cover.a).toBe('KEPT UNTIL ITS SOURCE IS ASKED');
		// The edit page's line for what the tile was made from says the same.
		expect(editView(TWO, true)!.cover.line).toBe('KEPT UNTIL ITS SOURCE IS ASKED');
	});

	it('the first season taken out: the show’s new row claims no picture its file lacks', async () => {
		const show = merge(ONE, TWO, THREE);
		books.takeOutSeason(show, 1);
		// The show is the next season's row now, wearing the show's address, while
		// the file under that id is still the next season's own picture.
		expect(coverOf(TWO).url).toBe('https://pictures.example/11.jpg');
		expect(thumb(TWO).toString()).toBe(picture(TWO));
		const asked = await remotePass();
		expect(asked).toContain('https://pictures.example/11.jpg');
		expect(coverOf(TWO).key).toBe('url:https://pictures.example/11.jpg');
		expect(thumb(TWO).toString()).not.toBe(picture(TWO));
		// The first season is itself again, with its own picture: nothing to ask.
		expect(asked).not.toContain('https://pictures.example/12.jpg');
		expect(thumb(ONE).toString()).toBe(picture(ONE));

		// UNGROUP puts the next season's own row back over the file the show's pass
		// wrote under its id: that file is no longer its picture, and the pass makes it.
		const shows = thumb(TWO);
		books.ungroupSeasons(TWO);
		expect(coverOf(TWO).url).toBe('https://pictures.example/12.jpg');
		const again = await remotePass();
		expect(again).toContain('https://pictures.example/12.jpg');
		expect(coverOf(TWO).key).toBe('url:https://pictures.example/12.jpg');
		expect(thumb(TWO).equals(shows)).toBe(false);
		expect(thumb(THREE).toString()).toBe(picture(THREE));
	});
});

describe('a thumbnail keeps the key it was made under', () => {
	/** What a move that copies a key without its file leaves: another row's key over this row's own file. */
	const copyKey = (from: number, to: number) =>
		db
			.prepare(
				`UPDATE series SET cover_url = (SELECT cover_url FROM series WHERE id = ?),
				cover_key = (SELECT cover_key FROM series WHERE id = ?) WHERE id = ?`
			)
			.run(from, from, to);

	it('makes again a row whose key names a picture its file lacks', async () => {
		copyKey(ONE, THREE);
		expect(coverOf(THREE)).toMatchObject({
			key: 'url:https://pictures.example/11.jpg',
			stamp: 'url:https://pictures.example/13.jpg'
		});
		// A pass that can make nothing: the key goes, the file stays drawn, as a take-out leaves it.
		await pass();
		expect(coverOf(THREE)).toMatchObject({ key: '', stamp: 'url:https://pictures.example/13.jpg' });
		expect(coverOf(THREE).at).not.toBeNull();
		expect(thumb(THREE).toString()).toBe(picture(THREE));
		// One that may ask the site makes the picture the key names.
		const asked = await remotePass();
		expect(asked).toEqual(['https://pictures.example/11.jpg']);
		expect(coverOf(THREE)).toMatchObject({
			key: 'url:https://pictures.example/11.jpg',
			stamp: 'url:https://pictures.example/11.jpg'
		});
		expect(thumb(THREE).toString()).not.toBe(picture(THREE));
		// Made, it is fresh: nothing is asked again.
		expect(await remotePass()).toEqual([]);
	});

	it('makes again, straight from its site, a row whose key reached it without its file', async () => {
		copyKey(TWO, FOUR);
		expect(await remotePass()).toEqual(['https://pictures.example/12.jpg']);
		expect(coverOf(FOUR).stamp).toBe('url:https://pictures.example/12.jpg');
	});

	it('takes a file away only with the key it was made under', async () => {
		// The source gone and nothing to stand in: a stamped file goes with its key.
		db.prepare(`UPDATE series SET cover_url = '' WHERE id IN (?, ?, ?)`).run(ONE, TWO, THREE);
		db.prepare(`UPDATE series SET cover_file_key = NULL WHERE id IN (?, ?)`).run(TWO, THREE);
		rmSync(join(covers, `${THREE}.webp`));
		await pass();
		expect(coverOf(ONE)).toMatchObject({ key: '', at: null });
		expect(existsSync(join(covers, `${ONE}.webp`))).toBe(false);
		// A file nobody stamped is no proof of the key: kept drawn, and the key goes alone.
		expect(coverOf(TWO)).toMatchObject({ key: '', stamp: null });
		expect(coverOf(TWO).at).not.toBeNull();
		expect(thumb(TWO).toString()).toBe(picture(TWO));
		// With no file to keep, nothing is drawn: no version is left to claim one.
		expect(coverOf(THREE)).toMatchObject({ key: '', at: null });
	});

	it('is the live row’s at UNGROUP, not the journal’s: a show made again while merged is not made twice', async () => {
		// Season 1's row as one put back from a journal written before the stamp:
		// its key, and no stamp, so its first pass makes it.
		db.prepare(`UPDATE series SET cover_file_key = NULL WHERE id = ?`).run(ONE);
		const show = merge(ONE, TWO);
		expect(await remotePass()).toEqual(['https://pictures.example/11.jpg']);
		expect(coverOf(show).stamp).toBe('url:https://pictures.example/11.jpg');
		books.ungroupSeasons(show);
		// The journal's row says no stamp, but the file under the id was made since.
		expect(coverOf(ONE)).toMatchObject({
			key: 'url:https://pictures.example/11.jpg',
			stamp: 'url:https://pictures.example/11.jpg'
		});
		expect(await remotePass()).toEqual([]);
	});

	it('a show whose picture was made again while merged: UNGROUP’s first season makes its own', async () => {
		const show = merge(ONE, TWO);
		db.prepare(`UPDATE series SET cover_url = 'https://pictures.example/31.jpg' WHERE id = ?`).run(
			show
		);
		expect(await remotePass()).toEqual(['https://pictures.example/31.jpg']);
		const shows = thumb(show);
		books.ungroupSeasons(show);
		// The file under the first season's id is the show's picture: its own is asked for.
		expect(coverOf(ONE).url).toBe('https://pictures.example/11.jpg');
		expect(await remotePass()).toEqual(['https://pictures.example/11.jpg']);
		expect(coverOf(ONE)).toMatchObject({
			key: 'url:https://pictures.example/11.jpg',
			stamp: 'url:https://pictures.example/11.jpg'
		});
		expect(thumb(ONE).equals(shows)).toBe(false);
	});
});

describe('reading one', () => {
	it('is the season’s file and its name, and nothing for a hidden show while reveal is off', async () => {
		const show = merge(ONE, TWO);
		const read = await readSeasonCover(show, 2, false);
		expect(read!.body.toString()).toBe(picture(TWO));
		expect(read!.version).toBe(files(show)[1]);
		expect(await readSeasonCover(show, 3, true)).toBeNull();
		expect(await readSeasonCover(THREE, 1, true)).toBeNull();
		lib.setHidden([show], true);
		expect(await readSeasonCover(show, 2, false)).toBeNull();
		expect((await readSeasonCover(show, 2, true))!.body.toString()).toBe(picture(TWO));
		rmSync(join(kept, files(show)[1]!));
		expect(await readSeasonCover(show, 2, true)).toBeNull();
	});
});

describe('the covers pass', () => {
	it('drops what UNGROUP, a take-out and a delete leave, once it is an hour old', async () => {
		const show = merge(ONE, TWO, THREE);
		expect(readdirSync(kept)).toHaveLength(3);
		books.takeOutSeason(show, 3);
		// Just made: a merge may be about to name it.
		await pass();
		expect(readdirSync(kept)).toHaveLength(3);
		age();
		await pass();
		expect(readdirSync(kept).sort()).toEqual([...files(show)].sort());
		books.ungroupSeasons(show);
		// Each is itself again, with its own file.
		for (const id of [ONE, TWO, THREE])
			expect(readFileSync(join(covers, `${id}.webp`), 'utf8')).toBe(picture(id));
		await pass();
		expect(readdirSync(kept)).toEqual([]);
		const again = merge(ONE, TWO);
		await deleteSeries([again], true);
		age();
		await pass();
		expect(readdirSync(kept)).toEqual([]);
	});

	it('keeps a picture two shows have while either has it', async () => {
		writeFileSync(join(covers, `${FOUR}.webp`), picture(TWO));
		const a = merge(ONE, TWO);
		const b = merge(THREE, FOUR);
		expect(files(a)[1]).toBe(files(b)[1]);
		age();
		await deleteSeries([a], true);
		await pass();
		expect(pictures(b)).toEqual(were(THREE, TWO));
	});

	it('gives a show merged before covers were kept its seasons’, from the files it still holds', async () => {
		const show = merge(ONE, TWO, THREE);
		rmSync(kept, { recursive: true });
		forget(show);
		// One series' own pass reads no show's record.
		await refreshCovers({ ids: [FOUR], remote: false });
		expect(files(show)).toEqual([null, null, null]);
		await pass();
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE));
		// And one whose file is gone.
		rmSync(join(kept, files(show)[2]!));
		await pass();
		expect(pictures(show)).toEqual(were(ONE, TWO, THREE));
	});

	it('takes no picture made under another key, whatever key the show wears', () => {
		const show = merge(ONE, TWO);
		forget(show);
		// The show's key is the one it joined with, but its file was made under another.
		db.prepare(
			`UPDATE series SET cover_file_key = 'url:https://pictures.example/31.jpg' WHERE id = ?`
		).run(show);
		// The refill alone: a pass would first take that key away (the tail), and hide the rule.
		books.refillSeasonCovers((file) => existsSync(join(kept, file)));
		expect(pictures(show)[0]).toBeNull();
		expect(pictures(show)[1]).toBe(picture(TWO));
	});

	it('takes no picture that isn’t the season’s', async () => {
		const show = merge(ONE, TWO, THREE);
		forget(show);
		// The show wears another cover now, made by a pass (its file and its stamp
		// with it); season 3 had none when it joined.
		db.prepare(
			`UPDATE series SET cover_url = 'https://pictures.example/new.jpg',
				cover_key = 'url:https://pictures.example/new.jpg',
				cover_file_key = 'url:https://pictures.example/new.jpg' WHERE id = ?`
		).run(show);
		const row = db.prepare(`SELECT facts FROM season_merges WHERE series_id = ?`);
		const journal = JSON.parse(row.pluck().get(show) as string) as {
			snapshots: Record<string, { series: { cover_at: number | null } }>;
		};
		journal.snapshots[String(THREE)].series.cover_at = null;
		db.prepare(`UPDATE season_merges SET facts = ? WHERE series_id = ?`).run(
			JSON.stringify(journal),
			show
		);
		await pass();
		expect(pictures(show)).toEqual(were(null, TWO, null));
		// An id the show no longer holds is another series'.
		forget(show);
		db.prepare(`UPDATE series SET reserve_at = NULL WHERE id = ?`).run(TWO);
		await pass();
		expect(pictures(show)).toEqual([null, null, null]);
		expect(existsSync(join(covers, `${TWO}.webp`))).toBe(true);
	});
});
