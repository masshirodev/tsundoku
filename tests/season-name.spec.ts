import { describe, expect, it } from 'vitest';
import {
	defaultShowName,
	rankShows,
	seasonMark,
	stripSeason,
	titleCloseness,
	newcomerSeason
} from '$lib/library/season-name';

/**
 * The name rule (doc/WORKS.md, "Per-season sources"). Migration
 * 55's frozen SQL stamps `entries.season` from the same shapes, so every
 * marker it knows is here, and the near misses say what is a name and what
 * only looks like one.
 */

describe('seasonMark', () => {
	const marked: [string, number, string][] = [
		["Frieren: Beyond Journey's End Season 2", 2, 'Season 2'],
		["Frieren: Beyond Journey's End season 2", 2, 'season 2'],
		['Kono Subarashii Sekai ni Shukufuku wo! Season 12', 12, 'Season 12'],
		['A Show 2nd Season', 2, '2nd Season'],
		['A Show 1st season', 1, '1st season'],
		['A Show 3rd Season', 3, '3rd Season'],
		['A Show 4th Season', 4, '4th Season'],
		['Oshi no Ko S2', 2, 'S2'],
		['Oshi no Ko s3', 3, 's3'],
		['Attack on Titan Part 2', 2, 'Part 2'],
		['Attack on Titan part 3', 3, 'part 3'],
		['Made in Abyss II', 2, 'II'],
		// A numeral after Season or Part is part of that word's marker:
		// the name is what is left without the whole suffix.
		['Made in Abyss Season III', 3, 'Season III'],
		['Made in Abyss Part II', 2, 'Part II'],
		// A Part after a Season is the same marker, not a name left half stripped.
		['A Show Season 3 Part 2', 3, 'Season 3 Part 2'],
		['A Show Season III Part II', 3, 'Season III Part II'],
		['  A Show Season 2  ', 2, 'Season 2']
	];
	for (const [title, season, marker] of marked)
		it(`reads ${JSON.stringify(title)} as season ${season}`, () => {
			expect(seasonMark(title)).toEqual({ season, marker });
		});

	const plain = [
		'Kaminaki Sekai no Kamisama Katsudou',
		'Season 2 of the Witch',
		'The 100',
		'A Show Part',
		'A Show Season',
		'A Show I',
		'A Show Part 2 Again',
		// Only a bare II is a season marker; a longer numeral is a title's own
		// ("Final Fantasy VII").
		'Made in Abyss III',
		'A Show XIV',
		'Final Fantasy VII',
		'Season 2',
		'',
		'   '
	];
	for (const title of plain)
		it(`leaves ${JSON.stringify(title)} alone`, () => {
			expect(seasonMark(title)).toBeNull();
		});
});

describe('stripSeason', () => {
	it('takes the trailing marker and the separator with it', () => {
		expect(stripSeason("Frieren: Beyond Journey's End Season 2")).toEqual({
			name: "Frieren: Beyond Journey's End",
			mark: { season: 2, marker: 'Season 2' }
		});
		expect(stripSeason('A Show - Part 2')).toEqual({
			name: 'A Show',
			mark: { season: 2, marker: 'Part 2' }
		});
		expect(stripSeason('A Show: S2')).toEqual({
			name: 'A Show',
			mark: { season: 2, marker: 'S2' }
		});
		expect(stripSeason('A Show Season 3 Part 2')).toEqual({
			name: 'A Show',
			mark: { season: 3, marker: 'Season 3 Part 2' }
		});
		expect(stripSeason('Final Fantasy VII')).toEqual({ name: 'Final Fantasy VII', mark: null });
	});

	it('keeps a title that is only a marker', () => {
		expect(stripSeason('Season 2')).toEqual({ name: 'Season 2', mark: null });
	});

	it('holds on its own output: stripping a name changes nothing', () => {
		for (const title of [
			'A Show Season 2',
			'A Show 2nd Season',
			'A Show S2',
			'A Show Part 2',
			'A Show II',
			'Kaminaki Sekai no Kamisama Katsudou'
		]) {
			const once = stripSeason(title).name;
			expect(stripSeason(once)).toEqual({ name: once, mark: null });
		}
	});
});

describe('defaultShowName', () => {
	it('keeps the shortest title, without its marker, and words the label', () => {
		expect(
			defaultShowName(["Frieren: Beyond Journey's End Season 2", "Frieren: Beyond Journey's End"])
		).toEqual({
			name: "Frieren: Beyond Journey's End",
			without: 'SEASON 2'
		});
		expect(defaultShowName(['Made in Abyss II', 'Made in Abyss: The Golden City'])).toEqual({
			name: 'Made in Abyss',
			without: 'II'
		});
	});

	it('says which marker it removed', () => {
		expect(defaultShowName(['A Show Season 2', 'A Show Season 2 Extra'])).toEqual({
			name: 'A Show',
			without: 'SEASON 2'
		});
	});

	it('keeps the first of equal lengths, and answers empty for no titles', () => {
		expect(defaultShowName(['A Show S2', 'A Show S3'])).toEqual({
			name: 'A Show',
			without: 'S2'
		});
		expect(defaultShowName([])).toEqual({ name: '', without: null });
		expect(defaultShowName(['  '])).toEqual({ name: '', without: null });
	});
});

describe('titleCloseness and rankShows (ADD TO A SHOW’s list)', () => {
	const show = (id: number, name: string, seasons: string[], watchedAt: number | null) => ({
		id,
		name,
		seasons,
		watchedAt
	});

	it('counts the words a newcomer shares from the start, without either season marker', () => {
		expect(titleCloseness('Harbor Lanterns Season 3', show(1, 'Harbor Lanterns', [], null))).toBe(
			2
		);
		expect(
			titleCloseness('Harbor Lanterns: 3rd Season', show(1, 'Harbor Lanterns', [], null))
		).toBe(2);
		expect(titleCloseness('Harbor Gate', show(1, 'Harbor Lanterns', [], null))).toBe(1);
		expect(titleCloseness('Quiet Orchard II', show(1, 'Harbor Lanterns', [], null))).toBe(0);
	});

	it('reads a renamed show by its seasons’ own titles too', () => {
		expect(
			titleCloseness(
				'Harbor Lanterns Season 3',
				show(1, 'My Lanterns', ['Harbor Lanterns', 'Harbor Lanterns Season 2'], null)
			)
		).toBe(2);
	});

	it('ignores case, accents and punctuation', () => {
		expect(titleCloseness('CAFÉ, Lantern — S2', show(1, 'cafe lantern', [], null))).toBe(2);
	});

	it('orders by the closest title, then the one watched last, then the one made first', () => {
		const shows = [
			show(3, 'Quiet Orchard', [], 900),
			show(2, 'Harbor Lanterns', [], 100),
			show(1, 'Harbor Gate', [], 500),
			show(4, 'Another Orchard', [], 900)
		];
		expect(rankShows(['Harbor Lanterns Season 3'], shows).map((s) => s.id)).toEqual([2, 1, 3, 4]);
		expect(rankShows(['Nothing Alike'], shows).map((s) => s.id)).toEqual([3, 4, 1, 2]);
		// A show never watched comes after one that was.
		expect(
			rankShows(['Nothing'], [show(5, 'A', [], null), show(6, 'B', [], 1)]).map((s) => s.id)
		).toEqual([6, 5]);
		// Against several titles, a show's best counts.
		expect(rankShows(['Nothing', 'Quiet Orchard Part 2'], shows).map((s) => s.id)).toEqual([
			3, 4, 1, 2
		]);
	});
});

describe('newcomerSeason: MIGHT BE SEASON N OF <SHOW>', () => {
	const two = { name: 'Harbor Lanterns', seasons: ['Harbor Lanterns', 'Harbor Lanterns Season 2'] };

	it('reads the next season in every marker the card names', () => {
		for (const title of [
			'Harbor Lanterns Season 3',
			'Harbor Lanterns 3rd Season',
			'Harbor Lanterns S3',
			'Harbor Lanterns Part 3',
			'Harbor Lanterns III',
			'Harbor Lanterns: Season 3',
			'harbor lanterns season 3'
		])
			expect(newcomerSeason(title, two)?.season, title).toBe(3);
		expect(newcomerSeason('Harbor Lanterns Season 3', two)?.marker).toBe('Season 3');
		expect(newcomerSeason('Harbor Lanterns III', two)?.marker).toBe('III');
	});

	it('matches a season’s own title as well as the show’s name', () => {
		const renamed = { name: 'Lanterns', seasons: ['Harbor Lanterns', 'Harbor Lanterns Season 2'] };
		expect(newcomerSeason('Harbor Lanterns Season 3', renamed)?.season).toBe(3);
	});

	it('offers an unmerged anime its second season', () => {
		const one = { name: 'Harbor Lanterns', seasons: ['Harbor Lanterns'] };
		expect(newcomerSeason('Harbor Lanterns Season 2', one)?.season).toBe(2);
		expect(newcomerSeason('Harbor Lanterns II', one)?.season).toBe(2);
		expect(
			newcomerSeason('Harbor Lanterns Season 2', { name: 'Harbor Lanterns', seasons: [] })?.season
		).toBe(2);
	});

	it('never names another show', () => {
		for (const title of [
			// A longer name is another show, even with the right number.
			'Harbor Lanterns of the North Season 3',
			'Harbor Lanterns Origins III',
			// A shorter one too.
			'Harbor Season 3',
			// No marker: the same title is not a season.
			'Harbor Lanterns',
			// A marker leading the title is the title's own.
			'Season 3 Harbor Lanterns',
			// Words in another order.
			'Lanterns Harbor Season 3'
		])
			expect(newcomerSeason(title, two), title).toBeNull();
	});

	it('offers only the next season: not one the show has, and not one past it', () => {
		expect(newcomerSeason('Harbor Lanterns Season 2', two)).toBeNull();
		expect(newcomerSeason('Harbor Lanterns Season 5', two)).toBeNull();
		expect(newcomerSeason('Harbor Lanterns IV', two)).toBeNull();
	});

	it('reads a numeral only as the next season of a show of that very name', () => {
		const six = { name: 'Far Kingdom', seasons: ['Far Kingdom', 'b', 'c', 'd', 'e', 'f'] };
		expect(newcomerSeason('Far Kingdom VII', six)?.season).toBe(7);
		expect(
			newcomerSeason('Far Kingdom VII', { name: 'Far Kingdom', seasons: ['Far Kingdom'] })
		).toBeNull();
	});
});
