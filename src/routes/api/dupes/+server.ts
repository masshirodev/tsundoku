import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import {
	decide,
	settleWaiting,
	undoDecision,
	type Decided,
	type Decision
} from '$lib/server/dupes';
import { moveNow, moveSeen, settleMany, undoBatch } from '$lib/server/dupes-many';
import type { BatchRow } from '$lib/library/dupes-many';

const DECISIONS: Decision[] = ['keep', 'both', 'group', 'fold', 'apart'];

/** The rows sent, or null for anything else. */
function batchRows(sent: unknown): BatchRow[] | null {
	const id = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
	if (!Array.isArray(sent) || !sent.length) return null;
	const rows = sent as Partial<BatchRow>[];
	return rows.every((r) => id(r?.stay) && Array.isArray(r.goes) && r.goes.every(id))
		? rows.map((r) => ({ stay: r.stay!, goes: r.goes! }))
		: null;
}

export const GET: RequestHandler = ({ cookies }) => json(moveNow(isRevealed(cookies)));

/**
 * The review's decisions (doc/DUPLICATE-BOOKS.md): `{ pair, decision, keep, moves }`
 * settles a pair (what was decided before is carried out first); `moves` sends a
 * kept copy of one series to the other copy's;
 * `{ undo: pair }` forgets the last one; `{ apply: true }` carries out what
 * waits, on leaving the review. Many at once: `{ many: [{ stay, goes }] }` settles the
 * rows sent and no others, `{ undoMany: batch }` forgets them all, `{ seen: true }` ends
 * the band that says how the move went, and GET answers how far it is. Both carrying-out answers bring `refused`
 * (decisions the library's state could not carry, with the reason, dropped so
 * the pair comes back to the review undecided) and `failed` (decisions a bug
 * or the disk stopped, which stay waiting).
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const b = (await request.json().catch(() => null)) as {
		pair?: string;
		decision?: Decision;
		keep?: number | null;
		moves?: boolean;
		undo?: string;
		apply?: boolean;
		many?: unknown;
		undoMany?: number;
		seen?: boolean;
	} | null;
	if (b?.apply) return json(await settleWaiting());
	if (b?.seen) {
		moveSeen();
		return json({ ok: true });
	}
	if (b?.undoMany) return json({ undone: undoBatch(Number(b.undoMany)) });
	if (b?.many) {
		const rows = batchRows(b.many);
		if (!rows) error(400, 'the rows to settle');
		return json(await settleMany(rows, isRevealed(cookies)));
	}
	if (b?.undo) return json({ undone: undoDecision(b.undo) });
	if (!b?.pair || !b.decision || !DECISIONS.includes(b.decision)) error(400, 'pair and decision');
	let answer: Decided;
	try {
		answer = await decide(
			b.pair,
			b.decision,
			b.keep ?? null,
			isRevealed(cookies),
			Date.now(),
			b.moves === true
		);
	} catch (e) {
		error(409, (e as Error).message);
	}
	return json({ ok: true, ...answer });
};
