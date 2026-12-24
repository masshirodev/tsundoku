import { describe, expect, it } from 'vitest';
import { backup, CATEGORIES } from './helpers/mihon-fixture';
import { encode, type Msg } from './helpers/protobuf-writer';
import { decodeBackup, readBackupLenient } from '$lib/import/mihon-backup';
import {
	aniyomiRead,
	isAniyomi,
	planAniyomiAnime,
	readAniyomiLenient,
	secondsOf
} from '$lib/import/aniyomi-backup';
import { mihonRead, previewBackup, type LibraryFacts } from '$lib/import/backup-preview';
import { animeKeyOf } from '$lib/library/downloads';

/**
 * Aniyomi's and LNReader's backups, decoded and planned (doc/IMPORT-ANIYOMI.md,
 * doc/IMPORT-LNREADER.md), and the one preview every app's reading feeds.
 * Pure. The files are made up from the same notes the importers were written
 * from: none was checked against a real backup, and every title, source and
 * plugin here is invented.
 */

const NOW = 1_800_000_000_000;
const ANIME_SRC = 7300000000000000001n;
const OTHER_SRC = 7300000000000000002n;

/** An Aniyomi episode, numbered as Mihon numbers a chapter: field for field (aniyomi-backup.ts). */
const episode = (url: string, name: string, order: number, extra: Msg = []): Msg => [
	[1, url],
	[2, name],
	[7, 1_700_000_000_000 + order],
	[10, order],
	...extra
];

/**
 * The anime half of an Aniyomi file, appended to Mihon's fixture: protobuf
 * messages concatenate, so the two are one top level.
 */
function animeHalf(more: Msg = []): Msg {
	return [
		// In the anime's "Watching" (its order 1), which a manga's order 1 ("Good") is not.
		[
			3,
			[
				[1, ANIME_SRC],
				[2, '/anime/lantern-keepers'],
				[3, 'Lantern Keepers of the Tide'],
				[5, 'Studio Paper Kite'],
				[6, 'A made-up show.'],
				[7, 'Adventure'],
				[8, 1],
				[13, 1_690_000_000_000],
				// Listed newest first by source order, out of order in the file.
				[
					16,
					episode('/anime/lantern-keepers/ep-1', 'Episode 1', 3, [
						[4, true],
						[9, { f32: 1 }]
					])
				],
				[
					16,
					episode('/anime/lantern-keepers/ep-3', 'Episode 3', 1, [
						[6, 754_400],
						[9, { f32: 3 }]
					])
				],
				[
					16,
					episode('/anime/lantern-keepers/ep-2', 'Episode 2', 2, [
						[4, true],
						[9, { f32: 2 }]
					])
				],
				// No number: placed after the episode listed before it.
				[16, episode('/anime/lantern-keepers/recap', 'Recap of the voyage', 0)],
				[17, 1],
				[17, 2],
				// MyAnimeList, scored 8.
				[
					18,
					[
						[1, 1],
						[100, 91_001n],
						[8, { f32: 8 }]
					]
				],
				[
					104,
					[
						[1, '/anime/lantern-keepers/ep-2'],
						[2, 1_750_000_000_000],
						[3, 1_400_000]
					]
				],
				[
					104,
					[
						[1, '/anime/lantern-keepers/ep-3'],
						[2, 1_760_000_000_000],
						[3, 754_000]
					]
				]
			]
		],
		// In "Okay+": hidden, and rated 6.
		[
			3,
			[
				[1, OTHER_SRC],
				[2, '/watch/quiet-orchard'],
				[3, 'Quiet Orchard'],
				[16, episode('/watch/quiet-orchard/1', 'Episode 1', 0, [[9, { f32: 1 }]])],
				[17, 3]
			]
		],
		// Browsed only.
		[
			3,
			[
				[1, ANIME_SRC],
				[2, '/anime/passing-glance'],
				[3, 'Passing Glance'],
				[100, false]
			]
		],
		// Aniyomi's local folder (0).
		[
			3,
			[
				[1, 0n],
				[2, 'local-show'],
				[3, 'A Local Show']
			]
		],
		...more,
		[
			4,
			[
				[1, 'Default'],
				[2, 0]
			]
		],
		[
			4,
			[
				[1, 'Watching'],
				[2, 1]
			]
		],
		// A name the manga's categories have too: one chip for both.
		[
			4,
			[
				[1, 'Amazing'],
				[2, 2]
			]
		],
		[
			4,
			[
				[1, 'Okay+'],
				[2, 3]
			]
		],
		[
			103,
			[
				[1, 'Made-Up Anime'],
				[2, ANIME_SRC]
			]
		],
		// A name with no id: neither of 102 and 103 is known to hold names, so it is left out.
		[103, [[1, 'Nameless Id']]]
	];
}

/** Mihon's fixture with an anime half: one Aniyomi top level. */
const aniyomiFile = (more: Msg = []) => {
	const a = backup();
	const b = encode(animeHalf(more));
	const out = new Uint8Array(a.length + b.length);
	out.set(a);
	out.set(b, a.length);
	return out;
};

const facts = (over: Partial<LibraryFacts> = {}): LibraryFacts => ({
	here: new Map(),
	shelves: new Set(),
	installed: new Set(),
	listings: [],
	earlier: [],
	...over
});

const LANTERN = animeKeyOf(String(ANIME_SRC), '/anime/lantern-keepers');

describe('an Aniyomi backup', () => {
	it('is told by its own top-level fields; a Mihon backup has none of them', () => {
		expect(isAniyomi(readBackupLenient(aniyomiFile()).fields)).toBe(true);
		expect(isAniyomi(readBackupLenient(backup()).fields)).toBe(false);
	});

	it('reads its manga exactly as Mihon’s, its anime beside them, and only whole anime sources', () => {
		const { backup: b, damaged } = readAniyomiLenient(aniyomiFile());
		expect(b.manga).toEqual(decodeBackup(backup()));
		expect(b.anime.map((a) => a.title)).toEqual([
			'Lantern Keepers of the Tide',
			'Quiet Orchard',
			'Passing Glance',
			'A Local Show'
		]);
		expect(b.animeCategories.map((c) => [c.name, c.order])).toEqual([
			['Default', 0],
			['Watching', 1],
			['Amazing', 2],
			['Okay+', 3]
		]);
		expect([...b.animeSources]).toEqual([[String(ANIME_SRC), 'Made-Up Anime']]);
		expect(damaged).toEqual([]);
		const ep = b.anime[0].episodes.find((e) => e.url.endsWith('ep-3'))!;
		expect(ep).toMatchObject({ seen: false, lastSecondSeen: 754_400, number: 3, sourceOrder: 1 });
	});

	it('an anime that doesn’t decode is refused by its title, and the rest come in', () => {
		// An episode whose bytes are cut off: a URL claiming 5 bytes, holding 1. The title still reads.
		const broken: Msg[number] = [
			3,
			[
				[3, 'Broken Reel'],
				[16, new Uint8Array([0x0a, 0x05, 0x41])]
			]
		];
		const { backup: b, damaged } = readAniyomiLenient(aniyomiFile([broken]));
		expect(damaged).toEqual(['Broken Reel']);
		expect(b.anime).toHaveLength(4);
	});

	it('resolves an anime’s categories against the anime’s own: its order 1 is never the manga’s', () => {
		const { backup: b } = readAniyomiLenient(aniyomiFile());
		const s = planAniyomiAnime(b.anime[0], b, NOW);
		// Manga order 1 is "Good" (rates 8); anime order 1 is "Watching", a shelf.
		expect(s.shelves).toEqual(['Watching']);
		expect(s.rating).toBe(10);
		expect(s.hidden).toBe(false);
		expect(s.tags.filter((t) => t.namespace === 'aniyomi').map((t) => t.value)).toEqual([
			'Watching',
			'Amazing'
		]);
		const plus = planAniyomiAnime(b.anime[1], b, NOW);
		expect(plus).toMatchObject({ hidden: true, rating: 6, shelves: [] });
		// Left out on the preview: no shelf and no rating, and a "+" still hides.
		const left = planAniyomiAnime(b.anime[1], b, NOW, new Set(['Okay+']));
		expect(left).toMatchObject({ hidden: true, rating: 0, shelves: [] });
	});

	it('numbers and orders the episodes as ADD would, from the source’s own order', () => {
		const { backup: b } = readAniyomiLenient(aniyomiFile());
		const s = planAniyomiAnime(b.anime[0], b, NOW);
		expect(s.originKey).toBe(LANTERN);
		expect(s.kind).toBe('anime');
		expect(s.entries.map((e) => [e.position, e.label, e.sourceUrl.split('/').pop()])).toEqual([
			[1, 'Ep. 1', 'ep-1'],
			[2, 'Ep. 2', 'ep-2'],
			[3, 'Ep. 3', 'ep-3'],
			// Listed newest, numbered by its place after Ep. 3.
			[4, 'Ep. 4', 'recap']
		]);
		expect(s.entries.every((e) => e.available === false && e.file === '')).toBe(true);
	});

	it('keeps the place watched in seconds, from the file’s milliseconds, and what was seen', () => {
		expect(secondsOf(754_400)).toBe(754);
		expect(secondsOf(999)).toBe(0);
		const { backup: b } = readAniyomiLenient(aniyomiFile());
		const s = planAniyomiAnime(b.anime[0], b, NOW);
		const by = (tail: string) => s.entries.find((e) => e.sourceUrl.endsWith(tail))!;
		// Seen with a history: read when the history says; without one, when fetched.
		expect(by('ep-2')).toMatchObject({
			readAt: 1_750_000_000_000,
			lastPosition: null,
			lastOpenedAt: 1_750_000_000_000,
			history: { at: 1_750_000_000_000, finished: true, page: 0, durationMs: 1_400_000 }
		});
		expect(by('ep-1')).toMatchObject({ readAt: 1_700_000_000_003, history: null });
		// Not seen through: its place, in seconds, in the entry and the history's page.
		expect(by('ep-3')).toMatchObject({
			readAt: null,
			lastPosition: 754,
			lastOpenedAt: 1_760_000_000_000,
			history: { at: 1_760_000_000_000, finished: false, page: 754, durationMs: 754_000 }
		});
		expect(by('recap')).toMatchObject({ readAt: null, lastPosition: null, history: null });
		expect(s.addedAt).toBe(1_690_000_000_000);
		expect(s.malLink).toEqual({ id: 91_001, score: 8 });
	});

	it('leaves out the browsed and the local folder’s, counts both lists, and keeps Mihon’s manga plan', () => {
		const { backup: b, damaged } = readAniyomiLenient(aniyomiFile());
		const read = aniyomiRead(b, damaged, NOW);
		const mihon = mihonRead(decodeBackup(backup()), [], NOW);
		expect(read.app).toBe('aniyomi');
		// Its manga are Mihon's plan, series for series.
		expect(read.series.slice(0, mihon.series.length)).toEqual(mihon.series);
		expect(read.series.slice(mihon.series.length).map((s) => s.title)).toEqual([
			'Lantern Keepers of the Tide',
			'Quiet Orchard'
		]);
		expect(read).toMatchObject({ browsed: 1 + 1, local: 1 + 1, damaged: [] });
		expect(read.categoriesOf.get(LANTERN)).toEqual(['Watching', 'Amazing']);
		// One chip per name: Amazing counts the manga's and the anime's.
		const chip = (n: string) => read.categories.find((c) => c.name === n);
		expect(chip('Amazing')).toEqual({ name: 'Amazing', series: 1 + 1 });
		expect(chip('Watching')).toEqual({ name: 'Watching', series: 1 });
		expect(chip('Good')).toEqual({ name: 'Good', series: 1 });
		expect(read.categories.map((c) => c.name)).toEqual([
			...CATEGORIES,
			'Default',
			'Watching',
			'Okay+'
		]);
		// Every source it names but the local folder, the browsed anime's included.
		expect(read.sourcesNamed.map((s) => s.name)).toEqual([
			'Weeb Central',
			'Asura Scans',
			'Made-Up Anime',
			`Source ${OTHER_SRC}`
		]);
	});

	it('previews as one file: both kinds, chapters read and episodes watched, an anime source missing on its tab', () => {
		const { backup: b, damaged } = readAniyomiLenient(aniyomiFile());
		const p = previewBackup(aniyomiRead(b, damaged, NOW), facts());
		expect(p).toMatchObject({ app: 'aniyomi', series: 6, sources: 4 });
		expect(p.kinds.find((k) => k.kind === 'anime')).toEqual({ kind: 'anime', series: 2 });
		expect(p.units.map((u) => [u.unit.long, u.unit.done, u.read, u.of])).toEqual([
			['CHAPTER', 'READ', 1, 8],
			['EPISODE', 'WATCHED', 2, 5]
		]);
		const anime = p.missing.find((m) => m.id === String(ANIME_SRC))!;
		expect(anime).toMatchObject({ name: 'Made-Up Anime', series: 1, tab: 'anime', found: null });
		expect(p.missing.find((m) => m.name === 'Asura Scans')).toMatchObject({ tab: null });
		const row = p.rows.find((r) => r.title === 'Lantern Keepers of the Tide')!;
		expect(row).toMatchObject({
			kind: 'anime',
			source: 'Made-Up Anime',
			read: 2,
			chapters: 4,
			categories: ['Watching', 'Amazing'],
			missing: true
		});
		expect(p.leftOut).toEqual({ browsed: 2, local: 2, damaged: [], unkeyed: [] });
		// Installed: the extension's source number provides it.
		const installed = previewBackup(
			aniyomiRead(b, damaged, NOW),
			facts({ installed: new Set([String(ANIME_SRC)]) })
		);
		expect(installed.missing.some((m) => m.id === String(ANIME_SRC))).toBe(false);
	});
});

describe('a Mihon backup’s preview', () => {
	it('is what it was: four series, one unit, every category a chip in its order', () => {
		const p = previewBackup(mihonRead(decodeBackup(backup()), [], NOW), facts());
		expect(p).toMatchObject({
			app: 'mihon',
			series: 4,
			sources: 2,
			withReading: 1,
			chaptersRead: 1,
			chapters: 8,
			alreadyHere: 0,
			newerReading: 0,
			same: null,
			leftOut: { browsed: 1, local: 1, damaged: [], unkeyed: [] }
		});
		expect(p.units).toEqual([
			{ unit: { short: 'CH', long: 'CHAPTER', done: 'READ' }, read: 1, of: 8 }
		]);
		expect(p.categories.map((c) => [c.name, c.series, c.effect, c.rating])).toEqual([
			['Amazing', 1, 'rates', 10],
			['Good', 1, 'rates', 8],
			['Okay', 0, 'rates', 6],
			['Dropped', 0, 'shelf', 0],
			['IDR', 0, 'shelf', 0],
			['To Read', 1, 'shelf', 0],
			['Amazing+', 0, 'rates', 10],
			['Good+', 1, 'rates', 8]
		]);
		expect(p.missing.map((m) => [m.name, m.series, m.tab])).toEqual([
			['Asura Scans', 3, null],
			['Weeb Central', 1, null]
		]);
		expect(
			p.rows.map((r) => [r.title, r.source, r.read, r.chapters, r.categories.join('|')])
		).toEqual([
			['Drawing: Saikyou Mangaka', 'Weeb Central', 1, 3, 'Good'],
			['Academy’s Undercover Professor', 'Asura Scans', 0, 3, 'Amazing'],
			['Bunk Beds', 'Asura Scans', 0, 1, 'Good+'],
			['Myst, Might, Mayhem', 'Asura Scans', 0, 1, 'To Read']
		]);
	});
});
