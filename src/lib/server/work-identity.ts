/**
 * What makes a Work the same Work: its id and the moment it was made
 * (`works.created_at`), together. The id alone is not enough, because the id
 * is reused once the newest Work ends (doc/WORKS.md, "Schema").
 *
 * The check lives here, in a module that imports nothing of the app's, because
 * both `works.ts` (a screen's form names a Work) and `books.ts` (a merge's
 * journal names one) ask it, and `works.ts` already reaches `books.ts` through
 * `library.ts`: either importing the other would make a cycle.
 */
import type Database from 'better-sqlite3';

/**
 * Whether a Work made at `made` still holds `workId`. False when nothing holds
 * the id, or a Work made at another moment does. A rename keeps a Work the
 * same Work, so the name is never read; neither is `reserve_at`, because a
 * merge's placeholder is the very Work its journal names (whether a caller
 * may act on a placeholder is the caller's rule, not identity's).
 */
export function isSameWork(db: Database.Database, workId: number, made: number): boolean {
	const row = db.prepare(`SELECT created_at FROM works WHERE id = ?`).get(workId) as
		{ created_at: number } | undefined;
	return !!row && Number(row.created_at) === Number(made);
}
