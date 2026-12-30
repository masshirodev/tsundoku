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
import {
	mihonRead,
	nothingToBringIn,
	previewBackup,
	REFUSAL_TITLES,
	refusalLines,
	type LibraryFacts
} from '$lib/import/backup-preview';
import {
	lnMemberOf,
	lnreaderLibrary,
	lnreaderRead,
	lnTimeOf,
	planLnNovel,
	readLnBackup,
	isDefaultCategory
} from '$lib/import/lnreader-backup';
import { animeKeyOf, novelKeyOf } from '$lib/library/downloads';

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

	it('counts a film in no unit, with others or alone, since a film has none', () => {
		const { backup: b, damaged } = readAniyomiLenient(aniyomiFile());
		const read = aniyomiRead(b, damaged, NOW);
		// As `plannedOf` gives it for a source set to serve films: its two of four seen.
		const film = (s: (typeof read.series)[number]) => ({ ...s, kind: 'movie' as const });
		const p = previewBackup(
			{ ...read, series: read.series.map((s) => (s.originKey === LANTERN ? film(s) : s)) },
			facts()
		);
		expect(p.kinds.find((k) => k.kind === 'movie')).toEqual({ kind: 'movie', series: 1 });
		expect(p.withReading).toBe(2);
		expect(p.units.map((u) => [u.unit.long, u.unit.done, u.read, u.of])).toEqual([
			['CHAPTER', 'READ', 1, 8],
			['EPISODE', 'WATCHED', 0, 1]
		]);
		const alone = previewBackup(
			{ ...read, series: read.series.filter((s) => s.originKey === LANTERN).map(film) },
			facts()
		);
		expect(alone).toMatchObject({ series: 1, withReading: 1, units: [] });
		expect(alone.rows).toMatchObject([{ kind: 'movie', read: 2, chapters: 4 }]);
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

// ---- LNReader ------------------------------------------------------------------

/**
 * An LNReader backup's members as the server hands them over: the zip's
 * names and their text. Shapes from the planning read's recollection of
 * LNReader (doc/IMPORT-LNREADER.md), every title, plugin and path invented.
 */
const lnChapter = (path: string, name: string, position: number, extra = {}) => ({
	id: position + 100,
	path,
	name,
	releaseTime: `2026-0${1 + (position % 8)}-01T00:00:00.000Z`,
	readTime: null,
	bookmark: false,
	unread: true,
	chapterNumber: position,
	progress: 0,
	position,
	...extra
});

const lnNovels = () => [
	{
		id: 11,
		path: 'novel/moonlit-ferry',
		pluginId: 'madeup.novels',
		name: 'The Moonlit Ferry',
		cover: 'https://novels.example/moonlit.jpg',
		summary: 'A made-up novel.',
		author: 'A. Writer',
		artist: null,
		status: 'Ongoing',
		genres: 'Fantasy, Drama',
		inLibrary: true,
		isLocal: false,
		// Listed out of order in the file: `position` is the source's order.
		chapters: [
			lnChapter('novel/moonlit-ferry/3', 'Chapter 3', 3),
			lnChapter('novel/moonlit-ferry/1', 'Chapter 1', 1, {
				unread: false,
				readTime: '2026-11-02 10:30:00'
			}),
			lnChapter('novel/moonlit-ferry/2', 'Chapter 2', 2, {
				unread: 0,
				readTime: null,
				progress: 40
			})
		]
	},
	// In "Okay+": hidden and rated; SQLite's 1 for true.
	{
		id: 12,
		path: 'novel/glass-orchard',
		pluginId: 'madeup_two',
		name: 'Glass Orchard',
		inLibrary: 1,
		isLocal: 0,
		chapters: [lnChapter('novel/glass-orchard/1', 'Chapter 1', 1)]
	},
	// Only browsed.
	{
		id: 13,
		path: 'novel/passing',
		pluginId: 'madeup.novels',
		name: 'Passing By',
		inLibrary: false,
		chapters: []
	},
	// LNReader's local folder.
	{
		id: 14,
		path: 'local/own-book',
		pluginId: 'local',
		name: 'My Own Book',
		isLocal: true,
		chapters: []
	},
	// A plugin id no key can carry.
	{ id: 15, path: 'novel/odd', pluginId: 'made up!', name: 'Odd Plugin Tale', chapters: [] }
];

const lnMembers = (
	novels: unknown[] = lnNovels(),
	extra: { name: string; text: string }[] = []
) => [
	{ name: 'Version.json', text: JSON.stringify({ version: '2.0.0' }) },
	{
		name: 'Category.json',
		text: JSON.stringify([
			// LNReader's default: every novel with no other, never a shelf.
			{ id: 1, name: 'Default', sort: 1, novelIds: [11, 12, 13, 15] },
			{ id: 2, name: 'Reading Now', sort: 2, novelIds: [11] },
			{ id: 3, name: 'Okay+', sort: 3, novelIds: [12] }
		])
	},
	{ name: 'Setting.json', text: '{}' },
	...novels.map((n, i) => ({
		// Any folder, any case: found by base name.
		name:
			i === 0 ? 'NovelAndChapters/11.json' : `novelandchapters/${(n as { id: number }).id}.JSON`,
		text: '\uFEFF' + JSON.stringify(n)
	})),
	...extra
];

describe('an LNReader backup', () => {
	it('finds its members by base name, whatever the case or folder', () => {
		expect(lnMemberOf('Version.json')).toBe('version');
		expect(lnMemberOf('backup/CATEGORY.JSON')).toBe('category');
		expect(lnMemberOf('x\\Setting.json')).toBe('setting');
		expect(lnMemberOf('NovelAndChapters/42.json')).toBe('novel');
		expect(lnMemberOf('deep/folder/7.Json')).toBe('novel');
		expect(lnMemberOf('NovelAndChapters/cover.json')).toBeNull();
		expect(lnMemberOf('page-001.jpg')).toBeNull();
	});

	it('reads every novel it can, and refuses one that doesn’t read by its name', () => {
		const { backup: b, damaged } = readLnBackup(
			lnMembers(lnNovels(), [
				{ name: 'NovelAndChapters/20.json', text: '{ not json' },
				{
					name: 'NovelAndChapters/21.json',
					text: JSON.stringify({ name: 'No Path Here', pluginId: 'x' })
				},
				{ name: 'NovelAndChapters/22.json', text: JSON.stringify([1, 2]) }
			])
		);
		expect(b.novels.map((n) => n.name)).toEqual([
			'The Moonlit Ferry',
			'Glass Orchard',
			'Passing By',
			'My Own Book',
			'Odd Plugin Tale'
		]);
		expect(damaged).toEqual(['', 'No Path Here', '']);
		expect(b.categories.map((c) => [c.name, c.novelIds])).toEqual([
			['Default', [11, 12, 13, 15]],
			['Reading Now', [11]],
			['Okay+', [12]]
		]);
		expect(b.novels[1]).toMatchObject({ inLibrary: true, isLocal: false });
	});

	it('LNReader’s default category is no shelf, no chip and no tag', () => {
		const { backup: b } = readLnBackup(lnMembers());
		expect(b.categories.filter(isDefaultCategory).map((c) => c.name)).toEqual(['Default']);
		// Told by its id too, whatever the app named it.
		expect(isDefaultCategory({ id: 1, name: 'Padrão', sort: 0, novelIds: [] })).toBe(true);
		const read = lnreaderRead(b, [], new Map(), NOW);
		expect(read.categories.map((c) => c.name)).toEqual(['Reading Now', 'Okay+']);
		const ferry = read.series.find((s) => s.title === 'The Moonlit Ferry')!;
		expect(ferry.shelves).toEqual(['Reading Now']);
		expect(ferry.tags.filter((t) => t.namespace === 'lnreader').map((t) => t.value)).toEqual([
			'Reading Now'
		]);
		const glass = read.series.find((s) => s.title === 'Glass Orchard')!;
		expect(glass).toMatchObject({ hidden: true, rating: 6, shelves: [] });
	});

	it('plans each novel as ADD would, in the source’s order, with what was read and no place', () => {
		const { backup: b } = readLnBackup(lnMembers());
		const read = lnreaderRead(b, [], new Map([['madeup.novels', 'Made-Up Novels']]), NOW);
		const ferry = read.series[0];
		expect(ferry).toMatchObject({
			originKey: novelKeyOf('madeup.novels', 'novel/moonlit-ferry'),
			kind: 'novel',
			title: 'The Moonlit Ferry'
		});
		expect(ferry.tags).toContainEqual({ namespace: 'source', value: 'Made-Up Novels' });
		expect(ferry.tags).toContainEqual({ namespace: 'genre', value: 'fantasy' });
		expect(ferry.entries.map((e) => [e.position, e.label, e.sourceUrl])).toEqual([
			[1, 'Ch. 1', 'novel/moonlit-ferry/1'],
			[2, 'Ch. 2', 'novel/moonlit-ferry/2'],
			[3, 'Ch. 3', 'novel/moonlit-ferry/3']
		]);
		expect(ferry.entries.every((e) => !e.available && e.lastPosition === null)).toBe(true);
		const opened = lnTimeOf('2026-11-02 10:30:00');
		expect(opened).toBe(new Date(2026, 10, 2, 10, 30).getTime());
		expect(ferry.entries.map((e) => [e.readAt, e.lastOpenedAt])).toEqual([
			[opened, opened],
			// Read (SQLite's 0 for unread), with no time: when it came in.
			[NOW, NOW],
			[null, null]
		]);
		// A plugin no name is known for is named by its id.
		expect(read.sourceNames.get('ln:madeup_two')).toBe('madeup_two');
	});

	it('keeps a novel’s cover as ADD keeps one: an http(s) address, never LNReader’s blank or a phone path', () => {
		const { backup: b } = readLnBackup(lnMembers());
		const coverOf = (cover: string) =>
			planLnNovel({ ...b.novels[0], cover }, b, 'Made-Up Novels', NOW).coverUrl;
		// LNReader's "no cover" picture, as its plugins store it.
		expect(
			coverOf(
				'https://github.com/LNReader/lnreader-plugins/blob/master/icons/coverNotAvailable.webp?raw=true'
			)
		).toBeUndefined();
		// A cover the reader set in LNReader: a file on the phone.
		expect(
			coverOf('file:///storage/emulated/0/Android/data/com.rajarsheechatterjee.LNReader/cover.jpg')
		).toBeUndefined();
		expect(coverOf('https://novels.example/moonlit.jpg')).toBe(
			'https://novels.example/moonlit.jpg'
		);
	});

	it('leaves out the browsed, the local folder’s, and a novel whose plugin id no key can carry', () => {
		const { backup: b, damaged } = readLnBackup(lnMembers());
		const read = lnreaderRead(b, damaged, new Map(), NOW);
		expect(read.series.map((s) => s.title)).toEqual(['The Moonlit Ferry', 'Glass Orchard']);
		expect(read).toMatchObject({
			app: 'lnreader',
			browsed: 1,
			local: 1,
			unkeyed: ['Odd Plugin Tale']
		});
		// Every series written is under a key a family owns.
		expect(read.series.every((s) => s.originKey.startsWith('lnreader:'))).toBe(true);
		expect(read.sourcesNamed.map((s) => s.id)).toEqual(['ln:madeup.novels', 'ln:madeup_two']);
	});

	it('counts in its library only the novels a key can carry, as IMPORT plans them, and names the rest', () => {
		const { backup: b } = readLnBackup(lnMembers());
		expect(lnreaderLibrary(b)).toEqual({ library: 2, browsed: 1, unkeyed: ['Odd Plugin Tale'] });
		const odd = readLnBackup(
			lnMembers([{ id: 21, path: 'novel/1', pluginId: 'bad id!', name: 'Novel 1', chapters: [] }])
		).backup;
		expect(lnreaderLibrary(odd)).toEqual({ library: 0, browsed: 0, unkeyed: ['Novel 1'] });
		expect(lnreaderRead(odd, [], new Map(), NOW).series).toEqual([]);
	});

	it('previews its novels, missing plugins on EXTENSIONS’ novels tab, INSTALL by `ln:<id>`', () => {
		const { backup: b, damaged } = readLnBackup(lnMembers());
		const p = previewBackup(
			lnreaderRead(b, damaged, new Map([['madeup.novels', 'Made-Up Novels']]), NOW),
			facts({
				installed: new Set(['ln:madeup_two']),
				listings: [
					{
						pkg: 'ln:madeup.novels',
						name: 'Made-Up Novels',
						repo: 'Made-Up Repo',
						sources: ['ln:madeup.novels']
					}
				]
			})
		);
		expect(p).toMatchObject({ app: 'lnreader', series: 2, sources: 2 });
		expect(p.kinds).toEqual([{ kind: 'novel', series: 2 }]);
		expect(p.units.map((u) => [u.unit.long, u.unit.done, u.read, u.of])).toEqual([
			// The registry's unit for a novel (kindUnit), as the series screen counts it.
			['VOLUME', 'READ', 2, 4]
		]);
		expect(p.missing).toEqual([
			{
				id: 'ln:madeup.novels',
				name: 'Made-Up Novels',
				series: 1,
				found: { pkg: 'ln:madeup.novels', extension: 'Made-Up Novels', repo: 'Made-Up Repo' },
				tab: 'novels'
			}
		]);
		expect(p.leftOut).toEqual({ browsed: 1, local: 1, damaged: [], unkeyed: ['Odd Plugin Tale'] });
	});
});

describe('a backup nothing of whose library can come in', () => {
	it('with nothing damaged, is an empty library, as before', () => {
		expect(nothingToBringIn('mihon', { browsed: 2, damaged: [] })).toBe(
			'NOTHING TO BRING IN · MIHON BACKUP · 0 SERIES IN ITS LIBRARY · 2 ONLY BROWSED'
		);
		expect(nothingToBringIn('lnreader', { browsed: 0, damaged: [] })).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 0 SERIES IN ITS LIBRARY · 0 ONLY BROWSED'
		);
	});

	it('names what didn’t read, untitled as UNTITLED, and keeps the browsed count it had', () => {
		expect(nothingToBringIn('aniyomi', { browsed: 3, damaged: ['Broken Reel', ''] })).toBe(
			'NOTHING TO BRING IN · ANIYOMI BACKUP · 3 ONLY BROWSED · 2 SERIES IN IT DON’T READ AS ANIYOMI’S: Broken Reel · UNTITLED'
		);
		expect(nothingToBringIn('mihon', { browsed: 0, damaged: [''] })).toBe(
			'NOTHING TO BRING IN · MIHON BACKUP · 1 SERIES IN IT DOESN’T READ AS MIHON’S: UNTITLED'
		);
		expect(nothingToBringIn('lnreader', { browsed: 0, damaged: ['Salt and Lanterns'] })).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 1 NOVEL IN IT DOESN’T READ AS LNREADER’S: Salt and Lanterns'
		);
	});

	it('names the first few, and counts the rest', () => {
		expect(REFUSAL_TITLES).toBe(5);
		const titles = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
		expect(nothingToBringIn('lnreader', { browsed: 0, damaged: titles.slice(0, 5) })).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 5 NOVELS IN IT DON’T READ AS LNREADER’S: One · Two · Three · Four · Five'
		);
		expect(nothingToBringIn('lnreader', { browsed: 0, damaged: titles })).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 6 NOVELS IN IT DON’T READ AS LNREADER’S: One · Two · Three · Four · Five · AND 1 MORE'
		);
	});

	it('names an LNReader library’s novels no key can carry, and why, beside what didn’t read', () => {
		expect(nothingToBringIn('lnreader', { browsed: 0, damaged: [], unkeyed: ['Novel 1'] })).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 1 NOVEL FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 1'
		);
		expect(
			nothingToBringIn('lnreader', {
				browsed: 1,
				damaged: ['Salt and Lanterns'],
				unkeyed: ['Novel 1', '']
			})
		).toBe(
			'NOTHING TO BRING IN · LNREADER BACKUP · 1 ONLY BROWSED · 2 NOVELS FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 1 · UNTITLED · 1 NOVEL IN IT DOESN’T READ AS LNREADER’S: Salt and Lanterns'
		);
	});

	it('is drawn as NOTHING TO BRING IN, then the rest of the sentence', () => {
		for (const reason of [
			nothingToBringIn('mihon', { browsed: 1, damaged: [] }),
			nothingToBringIn('aniyomi', { browsed: 0, damaged: ['Broken Reel'] }),
			nothingToBringIn('lnreader', { browsed: 2, damaged: ['', 'Salt and Lanterns'] })
		])
			expect(refusalLines(reason)).toEqual({
				a: 'NOTHING TO BRING IN',
				b: reason.slice('NOTHING TO BRING IN · '.length)
			});
		expect(
			refusalLines(
				'NOTHING TO BRING IN · LNREADER BACKUP · 2 ONLY BROWSED · 2 NOVELS IN IT DON’T READ AS LNREADER’S: UNTITLED · Salt and Lanterns'
			)
		).toEqual({
			a: 'NOTHING TO BRING IN',
			b: 'LNREADER BACKUP · 2 ONLY BROWSED · 2 NOVELS IN IT DON’T READ AS LNREADER’S: UNTITLED · Salt and Lanterns'
		});
	});
});
