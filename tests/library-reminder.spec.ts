/**
 * The reminder to save the library (doc/LIBRARY-FILE.md, "The reminder"): each of
 * its rules at its edge and one past it, with a clock given; then its facts asked of
 * a library, where none may tell of a hidden series.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reminder, type Facts } from '$lib/library-file/reminder';

process.env.DATABASE_PATH = ':memory:';
const { closeDb, getDb } = await import('$lib/server/db');
const { setSetting, getSetting } = await import('$lib/server/settings');
const { isLibraryValue } = await import('$lib/server/settings-page');
const { keepSaved } = await import('$lib/server/library-file/record');
const { ACTS, reminderNow, reminderSwitch, savedNow } =
	await import('$lib/server/library-file/remind');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 13, 12);
const ago = (days: number) => NOW - days * DAY;

describe('the rules', () => {
	const none: Facts = {
		edition: 'web',
		tv: false,
		series: 1,
		since: NOW,
		savedAt: null,
		reads: 0,
		putAwayAt: null,
		stopped: false
	};
	const says = (f: Partial<Facts>) => reminder({ ...none, ...f }, NOW);

	it('never saved: from 20 series, or 7 days', () => {
		expect(says({ series: 19 })).toBeNull();
		expect(says({ series: 20 })).toEqual({ why: 'never', series: 20, days: 0 });
		expect(says({ since: ago(7) + 1 })).toBeNull();
		expect(says({ since: ago(7) })).toEqual({ why: 'never', series: 1, days: 7 });
		expect(says({ series: 212, since: ago(14.9) })).toEqual({
			why: 'never',
			series: 212,
			days: 14
		});
	});
	it('with no series at all there is nothing to lose, however old', () => {
		expect(says({ series: 0, since: null })).toBeNull();
		expect(says({ series: 0, since: ago(90), savedAt: ago(90), reads: 900 })).toBeNull();
	});
	it('series of no known day count by how many they are', () => {
		expect(says({ series: 19, since: null })).toBeNull();
		expect(says({ series: 20, since: null })).toEqual({ why: 'never', series: 20, days: 0 });
		expect(says({ series: 20, since: NOW + DAY })).toEqual({ why: 'never', series: 20, days: 0 });
	});
	it('saved: 30 days ago and 500 read since, and neither alone', () => {
		const old = { series: 900, since: ago(400) };
		expect(says({ ...old, savedAt: ago(30), reads: 500 })).toEqual({
			why: 'old',
			savedAt: ago(30),
			reads: 500
		});
		expect(says({ ...old, savedAt: ago(30) + 1, reads: 5_000 })).toBeNull();
		expect(says({ ...old, savedAt: ago(300), reads: 499 })).toBeNull();
	});
	it('✕ puts either away for 30 days and no longer', () => {
		for (const due of [{ series: 20 }, { savedAt: ago(60), reads: 500 }]) {
			expect(says({ ...due, putAwayAt: NOW })).toBeNull();
			expect(says({ ...due, putAwayAt: ago(30) + 1 })).toBeNull();
			expect(says({ ...due, putAwayAt: ago(30) })).not.toBeNull();
			// A clock that was ahead and was put right.
			expect(says({ ...due, putAwayAt: NOW + 1 })).not.toBeNull();
		}
	});
	it('STOP REMINDING is for good', () => {
		expect(says({ series: 9_000, stopped: true })).toBeNull();
		expect(says({ savedAt: ago(900), reads: 9_000, stopped: true })).toBeNull();
	});
	it('in a browser and on THIS PHONE, never on a computer nor a TV', () => {
		const due = { series: 9_000, since: ago(900) };
		expect(says({ ...due, edition: 'web' })).not.toBeNull();
		expect(says({ ...due, edition: 'local' })).not.toBeNull();
		expect(says({ ...due, edition: 'self' })).toBeNull();
		expect(says({ ...due, edition: 'web', tv: true })).toBeNull();
		expect(says({ ...due, edition: 'local', tv: true })).toBeNull();
	});
});

describe('its facts, of a library', () => {
	type Row = { hidden?: boolean; browsed?: boolean; indexed?: number | null };
	const series = (n: number, { hidden, browsed, indexed = NOW }: Row = {}) => {
		const db = getDb();
		const ids: number[] = [];
		for (let i = 0; i < n; i++)
			ids.push(
				Number(
					db
						.prepare(
							`INSERT INTO series (root_id, title, kind, added_at, path, hidden, in_library, indexed_at, arrived_at)
							VALUES (1, 'x', 'manga', 1, '', ?, ?, ?, 2)`
						)
						.run(hidden ? 1 : 0, browsed ? 0 : 1, indexed).lastInsertRowid
				)
			);
		return ids;
	};
	/** `n` chapters of a series, each with these events. */
	const chapters = (id: number, n: number, events: [string, number][]) => {
		const db = getDb();
		const entry = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, ?, 'Ch.', 1)`
		);
		const event = db.prepare(
			`INSERT INTO reading_events (at, series_id, entry_id, kind, page, duration_ms, day) VALUES (?, ?, ?, ?, 1, 1, '2026-12-01')`
		);
		db.transaction(() => {
			for (let i = 0; i < n; i++) {
				const e = entry.run(id, i + 1).lastInsertRowid;
				for (const [kind, at] of events) event.run(at, id, e, kind);
			}
		})();
	};
	const saved = (at: number) =>
		keepSaved({ shown: 1, hidden: 0, leftOut: false, bytes: 1 }, 'a', at);
	const now = () => reminderNow('web', false, NOW);

	beforeEach(() => {
		closeDb();
		getDb().prepare(`INSERT INTO roots (id, name, path, hidden) VALUES (1, 'r', '/r', 0)`).run();
	});

	it('counts the series that show, and not a browsed one', () => {
		series(19);
		series(5, { hidden: true, indexed: ago(90) });
		series(5, { browsed: true, indexed: ago(90) });
		expect(now()).toBeNull();
		series(1);
		expect(now()).toEqual({ why: 'never', series: 20, days: 0 });
	});
	it('a library all hidden is an empty one, of any size and age', () => {
		series(50, { hidden: true, indexed: ago(90) });
		expect(now()).toBeNull();
	});
	it('is as old as the first series that came, not as its source’s dates', () => {
		series(1, { indexed: ago(3) });
		expect(now()).toBeNull();
		series(1, { indexed: ago(9) });
		expect(now()).toEqual({ why: 'never', series: 2, days: 9 });
	});
	it('a read is a chapter finished or marked since the file, once, of a series that shows', () => {
		const [one] = series(1);
		const [secret] = series(1, { hidden: true });
		const [passing] = series(1, { browsed: true });
		saved(ago(31));
		const since = ago(10);
		chapters(one, 300, [
			['open', since],
			['finish', since],
			['finish', since + 1],
			['mark_read', since + 2]
		]);
		chapters(one, 199, [['mark_read', since]]);
		// None of these: opened only, read before the file, and what doesn't show.
		chapters(one, 90, [
			['open', since],
			['page', since],
			['mark_unread', since]
		]);
		chapters(one, 90, [['finish', ago(40)]]);
		chapters(secret, 90, [['finish', since]]);
		chapters(passing, 90, [['finish', since]]);
		expect(now()).toBeNull();
		chapters(one, 1, [['finish', since]]);
		expect(now()).toEqual({ why: 'old', savedAt: ago(31), reads: 500 });
	});
	it('a file counts however it was saved, and what hidden series were in it changes nothing', () => {
		series(20);
		keepSaved({ shown: 20, hidden: 4, leftOut: false, bytes: 1 }, 'a', ago(1));
		expect(now()).toBeNull();
		keepSaved({ shown: 20, hidden: 0, leftOut: true, bytes: 1 }, 'a', ago(1));
		expect(now()).toBeNull();
	});
	it('✕ and STOP are the library’s; a file saved answers ✕ and leaves STOP', () => {
		series(20);
		ACTS['put-away'](NOW);
		expect(now()).toBeNull();
		expect(reminderNow('web', false, NOW + 30 * DAY)).not.toBeNull();
		savedNow();
		expect(now()).not.toBeNull();
		ACTS['put-away'](NOW);
		ACTS.stop();
		savedNow();
		expect(reminderNow('web', false, NOW + 900 * DAY)).toBeNull();
		ACTS['put-away'](NOW);
		ACTS.again();
		expect(now()).not.toBeNull();
	});
	it('STOP is offered while never saved and while due, and the way back once stopped', () => {
		vi.useFakeTimers({ toFake: ['Date'], now: NOW });
		const [one] = series(1);
		expect(reminderSwitch('web', false)).toBe('stop');
		saved(NOW);
		expect(reminderSwitch('web', false)).toBeNull();
		saved(ago(31));
		chapters(one, 500, [['finish', ago(1)]]);
		expect(reminderSwitch('local', false)).toBe('stop');
		ACTS.stop();
		expect(reminderSwitch('web', false)).toBe('again');
		expect(reminderSwitch('self', false)).toBeNull();
		expect(reminderSwitch('web', true)).toBeNull();
		vi.useRealTimers();
	});
	it('a computer’s is asked nothing at all, and a broken answer is none', () => {
		series(20);
		const asked = vi.spyOn(getDb(), 'prepare');
		expect(reminderNow('self', false, NOW)).toBeNull();
		expect(reminderNow('web', true, NOW)).toBeNull();
		expect(asked).not.toHaveBeenCalled();
		asked.mockRestore();
		setSetting('library_file_reminder', '{');
		expect(now()).not.toBeNull();
		expect(isLibraryValue('library_file_reminder')).toBe(false);
		ACTS.stop();
		expect(JSON.parse(getSetting('library_file_reminder'))).toEqual({
			putAwayAt: null,
			stopped: true
		});
	});
	it('is quick at 7,000 series, since every screen asks it', { timeout: 60_000 }, () => {
		const db = getDb();
		db.transaction(() => {
			const ids = series(7_000, { indexed: ago(40) });
			saved(ago(31));
			for (const id of ids.slice(0, 3_500)) chapters(id, 7, [['finish', ago(5)]]);
		})();
		expect(now()).toMatchObject({ reads: 24_500 });
		const at = performance.now();
		for (let i = 0; i < 10; i++) now();
		const each = (performance.now() - at) / 10;
		expect(each).toBeLessThan(250);
	});
});
