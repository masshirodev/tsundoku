import { beforeEach, describe, expect, it } from 'vitest';

// A press over several series that got no answer waits as one item per
// series, each the one-series request to the same action (doc/OFFLINE.md,
// "Saves on it"; `formSaves` in saves.svelte.ts). That is only right if the
// split sends end where the one press would have, and if each sent twice (a
// pass cut after the workstation took it) ends there too. These cases post to
// the library's own actions, as the outbox's pass does.

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.TSUNDOKU_ANILIST = 'off';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const lib = await import('$lib/server/library');
const works = await import('$lib/server/works');
const { actions } = await import('../src/routes/+page.server');

const SEEDED_AT = Date.UTC(2026, 8, 22);
const NOW = Date.UTC(2026, 10, 2);

beforeEach(() => {
	const db = getDb();
	db.exec(`DELETE FROM works; DELETE FROM work_dismissals; DELETE FROM roots;
		DELETE FROM collections; DELETE FROM tags; DELETE FROM scan_jobs;
		DELETE FROM suggestion_dismissals; DELETE FROM person_favourites; DELETE FROM history_removed;
		DELETE FROM tracker_accounts;`);
	seedSample(db, SEEDED_AT);
});

/** Six visible series in no Work, by id: no title is named here. */
function loose(): number[] {
	const ids = lib
		.listSeries({ reveal: true })
		.filter((s) => !s.hidden && works.workOfSeries(s.id) === null)
		.map((s) => s.id)
		.sort((a, b) => a - b);
	expect(ids.length).toBeGreaterThanOrEqual(6);
	return ids.slice(0, 6);
}

/** What the library is after a press: every series' hidden flag, and every Work's parts in order. */
function state() {
	const db = getDb();
	return {
		hidden: db.prepare(`SELECT id, hidden FROM series ORDER BY id`).all(),
		works: db
			.prepare(
				`SELECT w.created_at AS made, ws.series_id AS series, ws.position
				 FROM work_series ws JOIN works w ON w.id = ws.work_id
				 ORDER BY w.created_at, ws.position`
			)
			.all()
	};
}

/** A library with a Work of two, a Work of three and loose series beside them. */
function arrange() {
	const [a, b, c, d, e, f] = loose();
	works.createWork({ seriesIds: [a, b], name: 'Two', now: NOW });
	works.createWork({ seriesIds: [c, d, e], name: 'Three', now: NOW + 1 });
	return { a, b, c, d, e, f };
}

type Action = 'hideAll' | 'hideParts';
async function post(action: Action, ids: number[]) {
	const body = new FormData();
	for (const id of ids) body.append('id', String(id));
	const request = new Request('http://local/?/' + action, { method: 'POST', body });
	// The action reads only its request.
	const run = actions[action] as (e: { request: Request }) => Promise<unknown>;
	return run({ request });
}

/**
 * The state one press over the picked series leaves, then the state its split
 * sends leave, once and sent again, each from the same library: the one
 * press runs inside a transaction that is rolled back (each action's own
 * transaction nests in it as a savepoint).
 */
async function bothWays(action: Action, pick: (x: ReturnType<typeof arrange>) => number[]) {
	const db = getDb();
	const ids = pick(arrange());
	const before = state();
	let once: ReturnType<typeof state>;
	db.exec('BEGIN');
	try {
		await post(action, ids);
		once = state();
	} finally {
		db.exec('ROLLBACK');
	}
	expect(state()).toEqual(before);
	for (const id of ids) await post(action, [id]);
	const apart = state();
	for (const id of ids) await post(action, [id]);
	return { ids, before, once, apart, twice: state() };
}

const hiddenIn = (s: ReturnType<typeof state>, id: number) =>
	(s.hidden as { id: number; hidden: number }[]).find((h) => h.id === id)?.hidden;
const inAWork = (s: ReturnType<typeof state>, id: number) =>
	(s.works as { series: number }[]).some((w) => w.series === id);

describe('a press over several series, split into one save each', () => {
	it('HIDE ALL over two parts of one Work and a loose series ends where the one press ends, sent twice too', async () => {
		const r = await bothWays('hideAll', ({ a, b, f }) => [a, b, f]);
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(r.ids.map((id) => hiddenIn(r.once, id))).toEqual([1, 1, 1]);
	});

	it('HIDE ALL over one part of a Work of three hides the Work whole either way', async () => {
		let three: number[] = [];
		const r = await bothWays('hideAll', ({ c, d, e, f }) => ((three = [c, d, e]), [c, f]));
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(three.map((id) => hiddenIn(r.once, id))).toEqual([1, 1, 1]);
		expect(three.map((id) => hiddenIn(r.before, id))).toEqual([0, 0, 0]);
	});

	it('TAKE OUT over two parts of one Work and a loose series ends where the one press ends, sent twice too', async () => {
		const r = await bothWays('hideParts', ({ a, b, f }) => [a, b, f]);
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(r.ids.map((id) => hiddenIn(r.once, id))).toEqual([1, 1, 1]);
		expect(r.ids.map((id) => inAWork(r.once, id))).toEqual([false, false, false]);
	});

	it('TAKE OUT over two parts of a Work of three, whose second take-out ends it, ends the same either way', async () => {
		let left = 0;
		const r = await bothWays('hideParts', ({ c, d, e, f }) => ((left = e), [c, d, f]));
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		// The third part is left on its own and still shown, both ways.
		expect(inAWork(r.before, left)).toBe(true);
		expect(inAWork(r.once, left)).toBe(false);
		expect(hiddenIn(r.once, left)).toBe(0);
	});
});
