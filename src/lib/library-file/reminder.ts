import type { Edition } from '../library/start.ts';

/**
 * Whether to remind somebody to save their library (doc/LIBRARY-FILE.md, "The
 * reminder"; board C8b). Where one press can lose all of it, and nowhere else: a
 * browser's, and THIS PHONE's. A self-hosted computer can be copied by its own
 * means, and a TV saves nothing.
 *
 * **Every count given is of what shows with reveal off, whatever reveal is**, so
 * neither the row nor its words tell of hidden series.
 */
export type Facts = {
	edition: Edition;
	tv: boolean;
	series: number;
	/** When the oldest of them came to this library. */
	since: number | null;
	savedAt: number | null;
	/** Chapters and episodes finished since then, each once. */
	reads: number;
	/** When ✕ was pressed. */
	putAwayAt: number | null;
	stopped: boolean;
};

export type Reminder =
	{ why: 'never'; series: number; days: number } | { why: 'old'; savedAt: number; reads: number };

const DAY = 24 * 60 * 60 * 1000;
export const RULES = {
	series: 20,
	libraryDays: 7,
	fileDays: 30,
	reads: 500,
	putAwayDays: 30
} as const;

export const reminds = (edition: Edition, tv: boolean): boolean => edition !== 'self' && !tv;

export function reminder(f: Facts, now: number): Reminder | null {
	if (!reminds(f.edition, f.tv) || f.stopped || f.series === 0) return null;
	const away = f.putAwayAt === null ? Infinity : now - f.putAwayAt;
	// One from the future is a clock that was wrong: it puts nothing away.
	if (away >= 0 && away < RULES.putAwayDays * DAY) return null;
	if (f.savedAt === null) {
		const age = f.since === null ? 0 : Math.max(0, now - f.since);
		if (f.series < RULES.series && age < RULES.libraryDays * DAY) return null;
		return { why: 'never', series: f.series, days: Math.floor(age / DAY) };
	}
	if (now - f.savedAt < RULES.fileDays * DAY || f.reads < RULES.reads) return null;
	return { why: 'old', savedAt: f.savedAt, reads: f.reads };
}
