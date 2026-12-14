import type Database from 'better-sqlite3';

/** A table's columns and its primary key, asked of the database itself so a new column needs no list. */
export type Info = { names: string[]; key: string[] };

export function infoOf(db: Database.Database, table: string, schema = 'main'): Info {
	const rows = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as {
		name: string;
		pk: number;
	}[];
	return {
		names: rows.map((r) => r.name),
		key: rows
			.filter((r) => r.pk > 0)
			.sort((a, b) => a.pk - b.pk)
			.map((r) => r.name)
	};
}

export const tablesOf = (db: Database.Database, schema = 'main'): string[] =>
	(
		db
			.prepare(
				`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
			)
			.all() as { name: string }[]
	).map((r) => r.name);

/**
 * `INSERT INTO main.<table> … SELECT … FROM <from>`, every column of the table
 * as it is there but those `as` says otherwise, or leaves out with null.
 */
export function insertFrom(
	db: Database.Database,
	table: string,
	from: string,
	as: Record<string, string | null> = {},
	or = ''
): string {
	const names = infoOf(db, table).names.filter((n) => as[n] !== null);
	return `INSERT ${or} INTO main.${table} (${names.join(', ')})
		SELECT ${names.map((n) => as[n] ?? `t.${n}`).join(', ')} FROM ${from}`;
}

/**
 * Runs `work` with an index on every column that points at a series or an entry
 * and has none (`series.cover_entry`, `lookups.entry_id`). SQLite looks each of
 * them through for every row deleted: at 7,000 series and 50,000 entries that
 * was 40 of UNDO's 42 seconds. Made and dropped in the caller's transaction.
 */
export function pointersIndexed<T>(db: Database.Database, work: () => T): T {
	const made: string[] = [];
	for (const table of tablesOf(db)) {
		const points = db.prepare(`PRAGMA main.foreign_key_list(${table})`).all() as {
			table: string;
			from: string;
		}[];
		const led = new Set(
			(db.prepare(`PRAGMA main.index_list(${table})`).all() as { name: string }[]).map(
				(i) =>
					(db.prepare(`PRAGMA main.index_info(${i.name})`).all() as { name: string }[])[0]?.name
			)
		);
		led.add(infoOf(db, table).key[0]);
		for (const p of points) {
			if ((p.table !== 'series' && p.table !== 'entries') || led.has(p.from)) continue;
			const name = `pointer_${table}_${p.from}`;
			db.exec(`CREATE INDEX main.${name} ON ${table}(${p.from})`);
			made.push(name);
		}
	}
	const out = work();
	for (const name of made) db.exec(`DROP INDEX main.${name}`);
	return out;
}
