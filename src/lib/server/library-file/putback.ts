import type Database from 'better-sqlite3';
import { NOW, PUT_BACK, settingGoesBack } from '../../library-file/putback.ts';
import { infoOf, insertFrom, type Info } from './tables.ts';

/**
 * Makes this library what its copy (attached as `kept`) is, in the caller's
 * transaction: UNDO's write (doc/LIBRARY-FILE.md, "UNDO"). Which table goes back
 * and which stays is `PUT_BACK`'s to say (library-file/putback.ts).
 *
 * Rows that are the same are left alone, so it costs what changed and not the
 * library's size.
 */
const same = (info: Info, a: string, b: string, names = info.names) =>
	names.map((n) => `${a}.${n} IS ${b}.${n}`).join(' AND ');
const sameKey = (info: Info, a: string, b: string) =>
	info.key.map((n) => `${a}.${n} = ${b}.${n}`).join(' AND ');

/** An id alone is not who it is: a deleted series' is given to the next one. */
const WHO: Record<string, string> = {
	series: 'c.id = t.id AND c.added_at = t.added_at',
	entries: 'c.id = t.id AND c.added_at = t.added_at'
};

export function putBack(db: Database.Database, since: number): void {
	const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
	db.pragma('defer_foreign_keys = ON');
	const tables = Object.entries(PUT_BACK);

	/** What is missing now, before anything is put back: whose disk facts come from the copy. */
	db.exec(`DROP TABLE IF EXISTS temp.back_series; DROP TABLE IF EXISTS temp.back_entries;
		CREATE TEMP TABLE back_series (id INTEGER PRIMARY KEY);
		CREATE TEMP TABLE back_entries (id INTEGER PRIMARY KEY);`);

	const going = (table: 'series' | 'entries') =>
		`NOT EXISTS (SELECT 1 FROM kept.${table} c WHERE ${WHO[table]})`;
	// The log by itself first: row by row, under each series it hangs on, it takes
	// three times as long.
	run(
		`DELETE FROM main.reading_events WHERE series_id IN
			(SELECT t.id FROM main.series t WHERE ${going('series')})`
	);
	for (const table of ['entries', 'series'] as const)
		run(`DELETE FROM main.${table} AS t WHERE ${going(table)}`);
	// Two series that swapped keys, or one whose key another has now, would meet
	// on the way: the keys that change are let go first.
	run(
		`UPDATE main.series AS t SET origin_key = NULL WHERE origin_key IS NOT NULL AND origin_key IS NOT
			(SELECT c.origin_key FROM kept.series c WHERE c.id = t.id)`
	);
	run(
		`INSERT INTO temp.back_series SELECT id FROM kept.series WHERE id NOT IN (SELECT id FROM main.series)`
	);
	run(
		`INSERT INTO temp.back_entries SELECT id FROM kept.entries WHERE id NOT IN (SELECT id FROM main.entries)`
	);

	for (const [table, way] of tables) {
		const info = infoOf(db, table);
		if (way === 'stay') continue;
		if (way === 'sends') {
			run(`DELETE FROM main.${table} WHERE wanted_at > ?`, since);
			continue;
		}
		if (way === 'gone') {
			const owner = info.names.includes('entry_id') ? 'entry_id' : 'series_id';
			run(
				insertFrom(
					db,
					table,
					`kept.${table} t WHERE t.${owner} IN (SELECT id FROM temp.back_${owner === 'entry_id' ? 'entries' : 'series'})`,
					{},
					// `folder` and `file` are unique: a series added since may have them.
					'OR IGNORE'
				)
			);
			continue;
		}
		if (table === 'settings') {
			settingsBack(db);
			continue;
		}
		if (table === 'series' || table === 'entries') {
			const names = info.names.filter((n) => n !== 'id' && !NOW[table].includes(n));
			run(
				`UPDATE main.${table} AS t SET (${names.join(', ')}) =
					(SELECT ${names.map((n) => `c.${n}`).join(', ')} FROM kept.${table} c WHERE c.id = t.id)
				WHERE EXISTS (SELECT 1 FROM kept.${table} c WHERE c.id = t.id AND NOT (${same(info, 'c', 't', names)}))`
			);
			run(
				insertFrom(
					db,
					table,
					`kept.${table} t WHERE t.id IN (SELECT id FROM temp.back_${table}) ORDER BY t.id`
				)
			);
			continue;
		}
		run(
			`DELETE FROM main.${table} AS t WHERE NOT EXISTS
				(SELECT 1 FROM kept.${table} c WHERE ${sameKey(info, 'c', 't')} AND ${same(info, 'c', 't')})`
		);
		run(
			insertFrom(
				db,
				table,
				`kept.${table} t WHERE NOT EXISTS (SELECT 1 FROM main.${table} c WHERE ${sameKey(info, 'c', 't')})`
			)
		);
	}
	db.exec('DROP TABLE temp.back_series; DROP TABLE temp.back_entries');
}

function settingsBack(db: Database.Database): void {
	const all = (schema: string) =>
		(
			db.prepare(`SELECT key, value FROM ${schema}.settings`).all() as {
				key: string;
				value: string;
			}[]
		).filter((s) => settingGoesBack(s.key));
	const was = new Map(all('kept').map((s) => [s.key, s.value]));
	const drop = db.prepare(`DELETE FROM main.settings WHERE key = ?`);
	for (const { key } of all('main')) if (!was.has(key)) drop.run(key);
	const put = db.prepare(
		`INSERT INTO main.settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
	);
	for (const [key, value] of was) put.run(key, value);
}
