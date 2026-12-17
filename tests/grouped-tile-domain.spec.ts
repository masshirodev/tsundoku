import { describe, expect, it } from 'vitest';
import { KINDS, kindFacts } from '$lib/library/kinds';
import {
	groupBadge,
	groupedSeasons,
	groupedVolumes,
	seasonDepth,
	volumeMeta,
	volumeStack,
	volumeSub,
	type GroupedVolumes
} from '$lib/library/grouped';
import type { Kind } from '$lib/library/types';

/**
 * The pure half of the grouped tile: what counts as a series grouped from
 * volumes, the face and stack a grouped tile draws, and the two meta lines (a
 * TV's focus line and CONTINUE's). The SQL that reads the same facts is
 * `tests/grouped-tile-db.spec.ts`'s.
 */

describe('what counts as grouped volumes', () => {
	it('asks the registry, never the kind by name: every grouping kind is the ones the registry says', () => {
		for (const kind of KINDS) {
			for (const count of [0, 1, 2, 6]) {
				expect(groupedVolumes(kind, count), `${kind} × ${count}`).toBe(
					kindFacts(kind).grouping === 'volumes' && count > 1
				);
			}
		}
		// The registry's answer today, so a change to it is visible here.
		expect(KINDS.filter((k) => kindFacts(k).grouping === 'volumes')).toEqual(['novel']);
	});

	it('a novel of one file is a book, not a group', () => {
		expect(groupedVolumes('novel', 1)).toBe(false);
		expect(groupedVolumes('novel', 2)).toBe(true);
	});

	it('never groups a kind GROUP does not bind into volumes, whatever its files', () => {
		for (const kind of ['manga', 'manhwa', 'doujin', 'anime'] as Kind[])
			expect(groupedVolumes(kind, 3), kind).toBe(false);
	});
});

describe('the face and stack', () => {
	const group = (entries: (number | null)[]): GroupedVolumes => ({
		count: entries.length,
		spots: entries.map((entry) => ({ entry, chosen: null })),
		at: null
	});

	it('puts the series cover in front and the next two volumes behind it', () => {
		const stack = volumeStack(group([11, 12, 13, 14]), true);
		expect(stack.face).toBeNull();
		expect(stack.behind.map((s) => s.entry)).toEqual([12, 13]);
	});

	it('borrows the first volume when the series has no cover, and the two after stand behind', () => {
		const stack = volumeStack(group([11, 12, 13, 14]), false);
		expect(stack.face?.entry).toBe(11);
		expect(stack.behind.map((s) => s.entry)).toEqual([12, 13]);
	});

	it('never draws more than there is: two volumes stand one deep, one stands none', () => {
		expect(volumeStack(group([11, 12]), true).behind).toHaveLength(1);
		expect(volumeStack(group([11, 12]), false).behind).toEqual([{ entry: 12, chosen: null }]);
		expect(volumeStack(group([11, 12]), false, 1).behind).toEqual([]);
	});

	it('moves the borrowed face on when a volume has no cover (or no file), and stops at the last', () => {
		expect(volumeStack(group([11, 12, 13, 14]), false, 1).face?.entry).toBe(12);
		expect(volumeStack(group([11, 12, 13, 14]), false, 1).behind.map((s) => s.entry)).toEqual([
			13, 14
		]);
		expect(volumeStack(group([11, 12, 13]), false, 99).face?.entry).toBe(13);
		expect(volumeStack(group([11, 12, 13]), false, 2).behind).toEqual([]);
		// The fourth spot is reachable when the first three have no cover.
		expect(volumeStack(group([11, 12, 13, 14]), false, 3)).toEqual({
			face: { entry: 14, chosen: null },
			behind: []
		});
		// A volume whose file is gone is still a slot (stripes), never an ask.
		expect(volumeStack(group([null, 12, 13]), false).face).toEqual({ entry: null, chosen: null });
	});

	it('a stack of the series cover never borrows a volume', () => {
		expect(volumeStack(group([11, 12, 13]), true, 2).face).toBeNull();
	});

	it('never draws a volume the group does not hold, though the card carries four slots', () => {
		const card = {
			count: 3,
			spots: [11, 12, 13, null].map((entry) => ({ entry, chosen: null })),
			at: null
		};
		expect(volumeStack(card, true).behind.map((s) => s.entry)).toEqual([12, 13]);
		expect(volumeStack(card, false, 1).behind.map((s) => s.entry)).toEqual([13]);
	});
});

describe('the meta lines', () => {
	it("a TV's focus line names the group and where the owner is", () => {
		expect(volumeMeta({ kind: 'novel', volumes: { count: 6, spots: [], at: null } })).toBe(
			'NOVEL · 6 VOLUMES'
		);
		expect(
			volumeMeta({ kind: 'novel', volumes: { count: 6, spots: [], at: { volume: 1, chapter: 4 } } })
		).toBe('NOVEL · 6 VOLUMES · VOL. 1 · CH. 4');
	});

	it('names only the volume when the open entry is matter, not a chapter', () => {
		// `volumePlace` says null for front or back matter (series.ts): there
		// is no chapter to name.
		expect(
			volumeMeta({
				kind: 'novel',
				volumes: { count: 6, spots: [], at: { volume: 1, chapter: null } }
			})
		).toBe('NOVEL · 6 VOLUMES · VOL. 1');
	});

	it("CONTINUE's line counts the chapter inside its volume", () => {
		expect(volumeSub('novel', { volume: 1, chapter: 4, of: 9 })).toBe(
			'NOVEL · VOL. 1 · CH. 4 OF 9'
		);
		// A volume of front and back matter only has no chapter to count.
		expect(volumeSub('novel', { volume: 2, chapter: null, of: 0 })).toBe('NOVEL · VOL. 2');
		// Front or back matter opened has chapters around it but no chapter
		// place: it says only its volume, as the series screen counts it.
		expect(volumeSub('novel', { volume: 1, chapter: null, of: 9 })).toBe('NOVEL · VOL. 1');
		expect(volumeSub('novel', { volume: 1, chapter: 9, of: 9 })).toBe(
			'NOVEL · VOL. 1 · CH. 9 OF 9'
		);
	});

	it('keeps the CONTINUE row’s offline contract', () => {
		expect(volumeSub('novel', { volume: 1, chapter: 4, of: 9 })).toBe(
			'NOVEL · VOL. 1 · CH. 4 OF 9'
		);
		expect(volumeSub('novel', { volume: 1, chapter: 4, of: 9 }, { cached: false })).toBe(
			'NOVEL · NOT CACHED'
		);
		expect(volumeSub('novel', { volume: 1, chapter: 4, of: 9 }, { cached: true })).toBe(
			'NOVEL · VOL. 1 · CH. 4 OF 9 · CACHED'
		);
	});
});

describe('the badge', () => {
	it('carries the long words and the short ones, each with the count', () => {
		const volumes = (count: number) => ({ count, spots: [], at: null });
		expect(groupBadge({ volumes: volumes(3) })).toEqual({
			long: 'VOLUMES · 3',
			short: 'VOL · 3'
		});
		expect(groupBadge({ volumes: volumes(12) })).toEqual({
			long: 'VOLUMES · 12',
			short: 'VOL · 12'
		});
		expect(groupBadge({ seasons: { count: 2 } })).toEqual({
			long: 'SEASONS · 2',
			short: 'SEAS · 2'
		});
		expect(groupBadge({ seasons: { count: 11 } })).toEqual({
			long: 'SEASONS · 11',
			short: 'SEAS · 11'
		});
	});

	it('says nothing for a card that is not grouped', () => {
		expect(groupBadge({})).toBeNull();
		expect(groupBadge({ volumes: null, seasons: null })).toBeNull();
	});
});

describe('a show merged from seasons', () => {
	it('is grouped for a video kind with two or more seasons, asked of the registry', () => {
		for (const kind of KINDS) {
			const video = kindFacts(kind).medium === 'video';
			expect(groupedSeasons(kind, 2), kind).toBe(video);
			expect(groupedSeasons(kind, 5), kind).toBe(video);
			// A show taken down to one season is a series again.
			expect(groupedSeasons(kind, 1), kind).toBe(false);
			expect(groupedSeasons(kind, 0), kind).toBe(false);
		}
	});

	it('stands one sheet deep for two seasons and two for three or more', () => {
		expect(seasonDepth({ count: 2 })).toBe(1);
		expect(seasonDepth({ count: 3 })).toBe(2);
		expect(seasonDepth({ count: 9 })).toBe(2);
	});
});
