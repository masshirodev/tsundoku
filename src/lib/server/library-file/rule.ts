import type Database from 'better-sqlite3';
import { mostlyHidden } from '../../library/downloads.ts';
import { sourceFlagSql, sourceIdSql, sourcesWith } from '../engine/source-flags.ts';
import { HIDDEN_SQL, IN_LIBRARY_SQL, visibleWhere } from '../visibility.ts';

/**
 * What goes into a library file (doc/LIBRARY-FILE.md, "The hidden rule"): the
 * library as the screen shows it. **This file is the only one of the module's
 * that asks about hidden**; the writer asks this.
 *
 * - `shown`: reveal is off, or the reader left hidden series out. Both write
 *   the same file: no hidden series, and nothing that exists only because of
 *   one.
 * - `all`: reveal is on. Everything, each hidden series marked.
 */
export type Mode = 'shown' | 'all';

/** A source's series in the library, and how many of them are hidden. */
type Use = { series: number; hidden: number };

export type Rule = {
	mode: Mode;
	/** SQL over `series s JOIN roots r`: this series goes in. */
	series: string;
	/** SQL over the same: it goes in marked hidden. */
	marked: string;
	/** SQL over `highlights h`, its series' or an orphan's: it goes in. */
	highlight: string;
	/** Whether a source's switches that tell of hidden series go in. */
	tells: boolean;
	/** Whether what stands for these series goes in: none at all, or one that goes in. */
	standsFor(all: number, goingIn: number): boolean;
	/** Which sources may be named, asked once everything else is written. */
	sources(db: Database.Database): (id: string, installed: boolean) => boolean;
};

export function goesIn(mode: Mode): Rule {
	const all = mode === 'all';
	// A browsing record is on no screen but HISTORY, so it goes in when HISTORY
	// lists it: it has a reading on a day whose row wasn't removed, and its
	// source isn't kept off HISTORY.
	const listed = `EXISTS (SELECT 1 FROM reading_events re WHERE re.series_id = s.id AND NOT EXISTS (
			SELECT 1 FROM history_removed hr WHERE hr.series_id = re.series_id AND hr.day = re.day))
		AND NOT ${sourceFlagSql('offHistory')}`;
	const logged = `EXISTS (SELECT 1 FROM reading_events re WHERE re.series_id = s.id)`;
	return {
		mode,
		// `reserve_at`: a merge's placeholders, which are nobody's series.
		series: `(s.reserve_at IS NULL AND ${visibleWhere(all)}
			AND (${IN_LIBRARY_SQL} OR (${all ? logged : listed})))`,
		marked: HIDDEN_SQL,
		// The stored flag, which outlives the series (doc/HIGHLIGHTS.md).
		highlight: all ? `h.deleted_at IS NULL` : `(h.deleted_at IS NULL AND h.hidden = 0)`,
		tells: all,
		standsFor: (n, going) => all || n === 0 || going > 0,
		sources: (db) => {
			if (all) return () => true;
			const use = sourceUses(db);
			const switchedOff = sourcesWith('hidden', db);
			return (id, installed) => {
				const u = use.get(id) ?? { series: 0, hidden: 0 };
				// As `browseSources(false)` lists them (engine/browse.ts). One that
				// isn't installed is on no list, so it is named only for a series
				// of it that shows.
				if (switchedOff.has(id) || mostlyHidden(u)) return false;
				return installed || u.series > u.hidden;
			};
		}
	};
}

/**
 * How many series the library has from each source, and how many are hidden:
 * `sourceUse()`'s answer (library-sources.ts), asked of the database given and
 * asked now. That one keeps its answer for a minute and reads only the app's
 * own database; a series hidden a second before a save must count here.
 * `tests/library-file-hidden-db.spec.ts` holds the two together.
 */
function sourceUses(db: Database.Database): Map<string, Use> {
	const rows = db
		.prepare(
			`SELECT source, COUNT(*) AS series, SUM(hidden) AS hidden FROM (
				SELECT DISTINCT s.id, ${sourceIdSql('k.key')} AS source, ${HIDDEN_SQL} AS hidden
				FROM (
					SELECT id AS series, origin_key AS key FROM series
					UNION ALL SELECT series_id, origin_key FROM series_season_facts
					UNION ALL SELECT e.series_id, eo.origin_key
						FROM entry_origins eo JOIN entries e ON e.id = eo.entry_id
				) k JOIN series s ON s.id = k.series JOIN roots r ON r.id = s.root_id
				WHERE ${IN_LIBRARY_SQL}
			) WHERE source IS NOT NULL GROUP BY source`
		)
		.all() as ({ source: string } & Use)[];
	return new Map(rows.map((r) => [r.source, r]));
}
