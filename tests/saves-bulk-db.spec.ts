import { beforeEach, describe, expect, it } from 'vitest';

// A press over several series that got no answer waits as one item per
// series, each the one-series request to the same action (doc/OFFLINE.md,
// "Saves on it"; `formSaves` in saves.svelte.ts). That is only right if the
// split sends end where the one press would have, and if each sent twice (a
// pass cut after the workstation took it) ends there too. These cases post to
// the library's own actions, as the outbox's pass does. The later cases post
// what other screens queue to their own actions: one item sent after another
// ends where the workstation decides, and one sent twice ends where it ends
// once.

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

// ---- saves the screens queue, sent to their own actions as the outbox sends ---

const seriesScreen = await import('../src/routes/series/[id]/+page.server');
const { REVEAL_COOKIE, revealValue } = await import('$lib/server/prefs');
const { removeSeries } = await import('$lib/server/remove-series');
const workScreen = await import('../src/routes/work/[id]/+page.server');

type Answer = { status?: number; data?: Record<string, unknown> } & Record<string, unknown>;

/** The cookies of a viewer with reveal off, and of one with it on. */
const REVEAL_OFF = { get: () => undefined };
const REVEAL_ON = {
	get: (n: string) => (n === REVEAL_COOKIE ? revealValue(undefined) : undefined)
};

/** An action called as SvelteKit calls it, with the fields a queued item carries. */
async function send(
	action: unknown,
	fields: Record<string, string | string[]>,
	params: Record<string, string> = {},
	cookies: { get: (n: string) => string | undefined } = REVEAL_OFF
): Promise<Answer> {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields))
		for (const one of Array.isArray(v) ? v : [v]) body.append(k, one);
	const request = new Request('http://localhost/', { method: 'POST', body });
	return (await (action as (e: unknown) => Promise<Answer>)({
		request,
		params,
		url: new URL('http://localhost/'),
		cookies
	})) as Answer;
}

/** Every series' rating, FAV and hidden flag, by id. */
function marks() {
	return getDb().prepare(`SELECT id, rating, favourite, hidden FROM series ORDER BY id`).all() as {
		id: number;
		rating: number;
		favourite: number;
		hidden: number;
	}[];
}

/**
 * What `?/bulk` over the picked series leaves (rolled back), then what the
 * bar's split leaves -- one `/?/<action>` per series, as `bulkWaits` in
 * SelectionBar.svelte queues them -- once and sent again.
 */
async function bulkBothWays(
	bulk: Record<string, string>,
	split: { action: 'rate' | 'favourite' | 'hide'; fields: Record<string, string> }
) {
	const db = getDb();
	const [a, b, c, d] = loose();
	works.createWork({ seriesIds: [a, b], name: 'Two', now: NOW });
	// Two loose series and one part of a Work of two, the shape the bar's own
	// cells post (`?/bulk` is reached with a part too, by a press made before
	// the Work was).
	const picked = [c, d, a];
	const before = marks();
	let once: ReturnType<typeof marks>;
	db.exec('BEGIN');
	try {
		await send(library.bulk, { ...bulk, id: picked.map(String) });
		once = marks();
	} finally {
		db.exec('ROLLBACK');
	}
	expect(marks()).toEqual(before);
	for (const id of picked) await send(library[split.action], { ...split.fields, id: String(id) });
	const apart = marks();
	for (const id of picked) await send(library[split.action], { ...split.fields, id: String(id) });
	return { picked, before, once: once!, apart, twice: marks(), others: [b] };
}

const library = actions as Record<string, unknown>;
const markOf = (list: ReturnType<typeof marks>, id: number) => list.find((r) => r.id === id)!;

describe("the bar's RATE, FAV and plain HIDE, split into one save per series", () => {
	it('RATE over two loose series and a Work’s part ends where ?/bulk ends, sent twice too', async () => {
		const r = await bulkBothWays({ rating: '7' }, { action: 'rate', fields: { rating: '7' } });
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(r.picked.map((id) => markOf(r.once, id).rating)).toEqual([7, 7, 7]);
		// The part's Work-mate is left as it was: the bar rates what was picked.
		expect(markOf(r.once, r.others[0]).rating).toBe(markOf(r.before, r.others[0]).rating);
	});

	it('FAV over two loose series and a Work’s part ends where ?/bulk ends, sent twice too', async () => {
		const r = await bulkBothWays({ do: 'fav' }, { action: 'favourite', fields: { on: '1' } });
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(r.picked.map((id) => markOf(r.once, id).favourite)).toEqual([1, 1, 1]);
	});

	it('plain HIDE over two loose series and a Work’s part ends where ?/bulk ends, sent twice too', async () => {
		const r = await bulkBothWays({ do: 'hide' }, { action: 'hide', fields: { on: '1' } });
		expect(r.apart).toEqual(r.once);
		expect(r.twice).toEqual(r.once);
		expect(r.picked.map((id) => markOf(r.once, id).hidden)).toEqual([1, 1, 1]);
		// The part took its Work whole, both ways.
		expect(markOf(r.once, r.others[0]).hidden).toBe(1);
	});
});

describe('a Work’s rating waiting behind one of its parts’', () => {
	it('the part’s goes first and makes the parts differ, so the Work’s is refused and leaves them as they are', async () => {
		const [x, y] = loose();
		works.createWork({ seriesIds: [x, y], name: 'Two', now: NOW });
		const work = works.workOfSeries(x)!;
		const made = String(work.createdAt);
		lib.setRating([x, y], 4);
		// Oldest first, as the outbox sends: the part's rating, then the Work's.
		expect(await send(seriesScreen.actions.rate, { rating: '6' }, { id: String(x) })).toEqual({
			ok: true
		});
		const refused = await send(
			workScreen.actions.rate,
			{ made, rating: '9' },
			{ id: String(work.id) }
		);
		expect(refused.status).toBe(400);
		expect(refused.data?.message).toBeTruthy();
		expect(refused.data?.stale).toBeUndefined();
		expect([markOf(marks(), x).rating, markOf(marks(), y).rating]).toEqual([6, 4]);
	});

	it('a Work made again since the save was queued refuses it as stale', async () => {
		const [x, y] = loose();
		works.createWork({ seriesIds: [x, y], name: 'Two', now: NOW });
		const work = works.workOfSeries(x)!;
		const before = marks();
		const answer = await send(
			workScreen.actions.favourite,
			{ made: String(work.createdAt + 1), on: '1' },
			{ id: String(work.id) }
		);
		expect(answer.status).toBe(400);
		expect(answer.data?.stale).toBe(true);
		expect(marks()).toEqual(before);
	});
});

describe('a TAG sent twice ends where it ends sent once', () => {
	const seriesTags = (id: number) =>
		getDb()
			.prepare(
				`SELECT t.namespace, t.value FROM series_tags st JOIN tags t ON t.id = st.tag_id
				 WHERE st.series_id = ? ORDER BY t.namespace, t.value`
			)
			.all(id);
	const entryTags = (id: number) =>
		getDb()
			.prepare(
				`SELECT t.namespace, t.value FROM entry_tags et JOIN tags t ON t.id = et.tag_id
				 WHERE et.entry_id = ? ORDER BY t.namespace, t.value`
			)
			.all(id);
	const firstEntry = (series: number) =>
		(
			getDb()
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY id LIMIT 1`)
				.get(series) as {
				id: number;
			}
		).id;

	it('a series’ TAG added, then taken off, each sent twice', async () => {
		const [s] = loose();
		const params = { id: String(s) };
		const before = seriesTags(s);
		await send(seriesScreen.actions.tag, { pick: 'artist:Someone' }, params);
		const once = seriesTags(s);
		await send(seriesScreen.actions.tag, { pick: 'artist:Someone' }, params);
		expect(seriesTags(s)).toEqual(once);
		expect(once).toContainEqual({ namespace: 'artist', value: 'Someone' });
		const off = { namespace: 'artist', value: 'Someone' };
		expect(await send(seriesScreen.actions.untag, off, params)).toEqual({ ok: true });
		expect(await send(seriesScreen.actions.untag, off, params)).toEqual({ ok: true });
		expect(seriesTags(s)).toEqual(before);
	});

	it('a book’s TAG added, then taken off, each sent twice; one not in the series is refused', async () => {
		const [s, other] = loose();
		const entry = String(firstEntry(s));
		const params = { id: String(s) };
		await send(seriesScreen.actions.bookTag, { entry, pick: 'circle:Somewhere' }, params);
		const once = entryTags(Number(entry));
		expect(
			await send(seriesScreen.actions.bookTag, { entry, pick: 'circle:Somewhere' }, params)
		).toEqual({ ok: true });
		expect(entryTags(Number(entry))).toEqual(once);
		expect(once).toContainEqual({ namespace: 'circle', value: 'Somewhere' });
		const off = { entry, namespace: 'circle', value: 'Somewhere' };
		expect(await send(seriesScreen.actions.bookUntag, off, params)).toEqual({ ok: true });
		expect(await send(seriesScreen.actions.bookUntag, off, params)).toEqual({ ok: true });
		expect(entryTags(Number(entry))).not.toContainEqual({
			namespace: 'circle',
			value: 'Somewhere'
		});
		// A book that is not the series' (moved since the save was queued) is a refusal.
		const elsewhere = String(firstEntry(other));
		const refused = await send(
			seriesScreen.actions.bookTag,
			{ entry: elsewhere, pick: 'circle:Somewhere' },
			params
		);
		expect(refused.status).toBe(400);
		expect(entryTags(Number(elsewhere))).not.toContainEqual({
			namespace: 'circle',
			value: 'Somewhere'
		});
	});
});

const { BOOK_ROWS, BOOK_SERIES_TITLE } = await import('$lib/server/fixtures');
const books = await import('$lib/server/books');

describe('a book’s rating and FAV that waited while the book moved to another series', () => {
	const idOf = (title: string) =>
		lib.listSeries({ reveal: true }).find((s) => s.title === title)?.id;
	const book = (entry: number) =>
		getDb()
			.prepare(`SELECT series_id AS series, rating, favourite FROM entries WHERE id = ?`)
			.get(entry) as { series: number; rating: number; favourite: number };
	/**
	 * The seed's series of books, a second one made as books-db's MOVE TO case
	 * makes one, and the first's first book, still the first's. The seed puts
	 * that series in a hidden folder, so every send here is a viewer's with
	 * reveal on: with it off, the series itself would answer 404 first.
	 */
	function twoSeriesOfBooks() {
		const from = idOf(BOOK_SERIES_TITLE)!;
		const to = books.groupIntoSeries({
			seriesIds: [idOf(BOOK_ROWS[4].title)!, idOf(BOOK_ROWS[5].title)!],
			name: 'Extras'
		}).seriesId;
		const entry = (
			getDb()
				.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`)
				.get(from) as { id: number }
		).id;
		return { from, to, entry, params: { id: String(from) } };
	}
	const NOT_HERE = 'THAT BOOK IS NOT IN THIS SERIES';

	it('?/bookRate: the same value sent twice for a book still there is stored both times; for one moved since, refused, and nothing is written', async () => {
		const { from, to, entry, params } = twoSeriesOfBooks();
		const rate = (rating: number) =>
			send(
				seriesScreen.actions.bookRate,
				{ entry: String(entry), rating: String(rating) },
				params,
				REVEAL_ON
			);
		const first = book(entry).rating === 7 ? 8 : 7;
		expect(await rate(first)).toEqual({ ok: true });
		expect(await rate(first)).toEqual({ ok: true });
		expect(book(entry)).toMatchObject({ series: from, rating: first });
		books.moveBook(from, entry, to);
		const moved = book(entry);
		const seriesBefore = marks();
		const refused = await rate(first === 7 ? 3 : 2);
		expect(refused.status).toBe(400);
		expect(refused.data?.message).toBe(NOT_HERE);
		expect(book(entry)).toEqual(moved);
		expect(marks()).toEqual(seriesBefore);
		// A post with no book at all is no book of the series' either.
		const none = await send(seriesScreen.actions.bookRate, { rating: '5' }, params, REVEAL_ON);
		expect(none.status).toBe(400);
		expect(none.data?.message).toBe(NOT_HERE);
	});

	it('?/bookFavourite: the same value sent twice for a book still there is stored both times; for one moved since, refused, and nothing is written', async () => {
		const { from, to, entry, params } = twoSeriesOfBooks();
		const fav = (on: boolean) =>
			send(
				seriesScreen.actions.bookFavourite,
				{ entry: String(entry), on: on ? '1' : '0' },
				params,
				REVEAL_ON
			);
		const on = book(entry).favourite === 0;
		expect(await fav(on)).toEqual({ ok: true });
		expect(await fav(on)).toEqual({ ok: true });
		expect(book(entry)).toMatchObject({ series: from, favourite: on ? 1 : 0 });
		books.moveBook(from, entry, to);
		const moved = book(entry);
		const seriesBefore = marks();
		const refused = await fav(!on);
		expect(refused.status).toBe(400);
		expect(refused.data?.message).toBe(NOT_HERE);
		expect(book(entry)).toEqual(moved);
		expect(marks()).toEqual(seriesBefore);
	});
});

// ---- a save for a series gone since: the library's actions refuse it ---------

describe('the library’s saves for a series deleted or hidden since', () => {
	/** Deleted as every delete takes a series out (`removeSeries`), its cascades with it. */
	const remove = (id: number) => {
		const db = getDb();
		db.transaction(() => removeSeries(db, id))();
		expect(db.prepare(`SELECT 1 FROM series WHERE id = ?`).get(id)).toBeUndefined();
	};
	const shelfRows = () =>
		getDb().prepare(`SELECT collection_id, series_id FROM collection_series ORDER BY 1, 2`).all();
	/** The series on [shelf], one made by the case, so the seed's own shelves are left out. */
	const onShelf = (shelf: number) =>
		getDb()
			.prepare(`SELECT series_id FROM collection_series WHERE collection_id = ? ORDER BY 1`)
			.all(shelf)
			.map((r) => (r as { series_id: number }).series_id);
	const shelfCount = () =>
		(getDb().prepare(`SELECT COUNT(*) AS n FROM collections`).get() as { n: number }).n;
	/** Every write a waiting library save can be, as the outbox posts it (one series each). */
	const saves = (shelf: number): [string, Record<string, string>][] => [
		['rate', { rating: '7' }],
		['favourite', { on: '1' }],
		['hide', { on: '1' }],
		['hideAll', {}],
		['hideParts', {}],
		['shelf', { collection: String(shelf), on: '1' }],
		['shelf', { name: 'Made by the refusal', on: '1' }],
		['bulk', { rating: '7' }],
		['bulk', { do: 'fav' }],
		['bulk', { do: 'hide' }]
	];
	const isGone = (a: Answer) => {
		expect(a.status).toBe(404);
		expect(a.data?.workMessage).toBe('THE SERIES IS GONE OR HIDDEN');
	};

	it('each saving action answers 404 for a series deleted since, and writes nothing', async () => {
		const [s, other] = loose();
		const shelf = lib.createCollection('Kept');
		remove(s);
		const before = { marks: marks(), shelves: shelfRows(), count: shelfCount() };
		for (const [action, fields] of saves(shelf)) {
			isGone(await send(library[action], { ...fields, id: String(s) }));
			isGone(await send(library[action], { ...fields, id: String(s) }, {}, REVEAL_ON));
		}
		expect({ marks: marks(), shelves: shelfRows(), count: shelfCount() }).toEqual(before);
		// The same presses on a series still there are taken, so the 404 is the deletion's.
		for (const [action, fields] of saves(shelf).slice(0, 2))
			expect(await send(library[action], { ...fields, id: String(other) })).toEqual({ ok: true });
		expect(markOf(marks(), other)).toMatchObject({ rating: 7, favourite: 1 });
	});

	it('a press over several, one of them deleted since, saves the ones still there', async () => {
		const [a, b, c, d] = loose();
		const shelf = lib.createCollection('Kept');
		remove(b);
		const three = [a, b, c].map(String);
		expect(await send(library.bulk, { rating: '8', id: three })).toEqual({ ok: true });
		expect(await send(library.bulk, { do: 'fav', id: three })).toEqual({ ok: true });
		expect(await send(library.rate, { rating: '9', id: [String(b), String(d)] })).toEqual({
			ok: true
		});
		expect(await send(library.shelf, { collection: String(shelf), on: '1', id: three })).toEqual({
			ok: true
		});
		expect([a, c].map((id) => markOf(marks(), id))).toMatchObject([
			{ rating: 8, favourite: 1 },
			{ rating: 8, favourite: 1 }
		]);
		expect(markOf(marks(), d).rating).toBe(9);
		expect(onShelf(shelf)).toEqual([a, c]);
		// HIDE ALL over a deleted series and one still there hides that one.
		expect(await send(library.hideAll, { id: [String(b), String(d)] })).toMatchObject({
			hideFacts: { hidden: [d] }
		});
		expect(markOf(marks(), d).hidden).toBe(1);
	});

	it('RATING and FAV refuse a series hidden since while reveal is off, and take it with reveal on', async () => {
		const [s] = loose();
		works.setHiddenWhole([s], true);
		const before = markOf(marks(), s);
		for (const [action, fields] of [
			['rate', { rating: '7' }],
			['favourite', { on: '1' }],
			['bulk', { rating: '7' }],
			['bulk', { do: 'fav' }]
		] as const)
			isGone(await send(library[action], { ...fields, id: String(s) }));
		expect(markOf(marks(), s)).toEqual(before);
		expect(await send(library.rate, { rating: '7', id: String(s) }, {}, REVEAL_ON)).toEqual({
			ok: true
		});
		expect(await send(library.favourite, { on: '1', id: String(s) }, {}, REVEAL_ON)).toEqual({
			ok: true
		});
		expect(markOf(marks(), s)).toMatchObject({ rating: 7, favourite: 1, hidden: 1 });
	});

	it('a HIDE and a shelf for a series hidden since answer as they did, reveal off', async () => {
		const [s, t] = loose();
		const shelf = lib.createCollection('Kept');
		works.setHiddenWhole([s, t], true);
		expect(await send(library.hide, { on: '1', id: String(s) })).toEqual({ ok: true });
		expect(await send(library.hideAll, { id: String(s) })).toEqual({ ok: true });
		expect(await send(library.bulk, { do: 'hide', id: String(s) })).toEqual({ ok: true });
		expect(await send(library.hideParts, { id: String(t) })).toMatchObject({
			hideFacts: { out: [] }
		});
		// BROWSE's ADDED band shelves the series its ADD just hid, with reveal off.
		expect(
			await send(library.shelf, { collection: String(shelf), on: '1', id: String(s) })
		).toEqual({ ok: true });
		expect(onShelf(shelf)).toEqual([s]);
		expect([s, t].map((id) => markOf(marks(), id).hidden)).toEqual([1, 1]);
	});

	it('UNHIDE and the UNDOs are not guarded: a hidden series comes out with reveal off, a deleted one answers as before', async () => {
		const [s, t, u, gone] = loose();
		works.setHiddenWhole([s, t, u], true);
		remove(gone);
		expect(await send(library.hide, { on: '0', id: String(s) })).toEqual({ ok: true });
		expect(await send(library.bulk, { do: 'unhide', id: String(t) })).toEqual({ ok: true });
		expect(await send(library.showAll, { id: String(u) })).toEqual({ ok: true });
		expect([s, t, u].map((id) => markOf(marks(), id).hidden)).toEqual([0, 0, 0]);
		for (const [action, fields] of [
			['hide', { on: '0', id: String(gone) }],
			['bulk', { do: 'unhide', id: String(gone) }],
			['showAll', { id: String(gone) }],
			['undoHide', { facts: JSON.stringify({ hidden: [gone], out: [] }) }],
			['undoShow', { facts: JSON.stringify({ shown: [gone] }) }]
		] as const)
			expect(await send(library[action], fields)).toEqual({ ok: true });
	});
});
