import type Database from 'better-sqlite3';
import { reminder, reminds, type Reminder } from '../../library-file/reminder.ts';
import type { Edition } from '../../library/start.ts';
import { getDb } from '../db.ts';
import { getSetting, setSetting } from '../settings.ts';
import { lastSaved } from './record.ts';
import { goesIn } from './rule.ts';

/**
 * The reminder to save (doc/LIBRARY-FILE.md, "The reminder"): its facts, counted
 * by the file's own rule and always as the screen with reveal off shows them, and
 * what the person said of it. ✕ and STOP REMINDING are the library's, in one key
 * of `settings`, so every tab agrees and the first paint is right.
 */
type Said = { putAwayAt: number | null; stopped: boolean };

function said(): Said {
	try {
		const v = JSON.parse(getSetting('library_file_reminder') || '{}') as Partial<Said> | null;
		return {
			putAwayAt: typeof v?.putAwayAt === 'number' ? v.putAwayAt : null,
			stopped: v?.stopped === true
		};
	} catch {
		return { putAwayAt: null, stopped: false };
	}
}
const keep = (next: Partial<Said>) =>
	setSetting('library_file_reminder', JSON.stringify({ ...said(), ...next }));

/** ✕, STOP REMINDING, and the way back from it. */
export const ACTS = {
	'put-away': (now: number) => keep({ putAwayAt: now }),
	stop: () => keep({ stopped: true }),
	// Asked for again, it is wanted now: an older ✕ doesn't hold it back.
	again: () => keep({ stopped: false, putAwayAt: null })
} as const;
export type Act = keyof typeof ACTS;

/** A file saved answers the reminder: the next is for another reason. STOP stays. */
export const savedNow = (): void => {
	if (said().putAwayAt !== null) keep({ putAwayAt: null });
};

/** Asked by every screen's load, so nothing is counted that the answer doesn't hang on. */
export function reminderNow(
	edition: Edition,
	tv: boolean,
	now = Date.now(),
	db: Database.Database = getDb()
): Reminder | null {
	if (!reminds(edition, tv)) return null;
	const { putAwayAt, stopped } = said();
	const savedAt = lastSaved(false)?.at ?? null;
	const facts = { edition, tv, savedAt, putAwayAt, stopped };
	// With every count as high as can be, would it show? If not, none is asked for.
	const most = { series: Infinity, since: 0, reads: Infinity };
	if (!reminder({ ...facts, ...most }, now)) return null;
	const shows = `s.in_library = 1 AND ${goesIn('shown').series}`;
	const { series, since } = db
		.prepare(
			`SELECT COUNT(*) AS series, MIN(s.indexed_at) AS since
			FROM series s JOIN roots r ON r.id = s.root_id WHERE ${shows}`
		)
		.get() as { series: number; since: number | null };
	const reads =
		savedAt === null
			? 0
			: (db
					.prepare(
						`SELECT COUNT(DISTINCT re.entry_id) FROM reading_events re
						JOIN series s ON s.id = re.series_id JOIN roots r ON r.id = s.root_id
						WHERE re.at > ? AND re.kind IN ('finish', 'mark_read') AND ${shows}`
					)
					.pluck()
					.get(savedAt) as number);
	return reminder({ ...facts, series, since, reads }, now);
}

/**
 * SETTINGS' SAVE row: STOP REMINDING where there is something to stop (never
 * saved, or due), REMIND ME once it was, and neither for a library just saved.
 */
export function reminderSwitch(edition: Edition, tv: boolean): 'stop' | 'again' | null {
	if (!reminds(edition, tv)) return null;
	if (said().stopped) return 'again';
	return lastSaved(false) === null || reminderNow(edition, tv) ? 'stop' : null;
}
