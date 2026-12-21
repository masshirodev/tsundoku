import { describe, expect, it, vi } from 'vitest';

process.env.DATABASE_PATH = ':memory:';
// What a FINISH sends on (the trackers, a server's book), observed rather than run.
vi.mock('$lib/server/tracking', () => ({ afterReading: vi.fn() }));
vi.mock('$lib/server/opds/progress', () => ({ sendProgress: vi.fn() }));
const { getDb } = await import('$lib/server/db');
const { ensureRoot } = await import('$lib/server/import/write');
const { recordReading } = await import('$lib/server/series');
const { afterReading } = await import('$lib/server/tracking');
const { sendProgress } = await import('$lib/server/opds/progress');
const { POST } = await import('../src/routes/api/reading/+server');

// Watching is reading (doc/ANIME.md, "The player"): an episode's place is
// seconds into it, and the player tells the log how long the episode is.
describe('watching an episode', () => {
	it('keeps its place in seconds and learns its length, a page’s count left alone', () => {
		const db = getDb();
		const root = ensureRoot(db, 'Anime', '/nowhere/Anime', false);
		const s = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at) VALUES (?, 'Show', 'anime', 0)`
				)
				.run(root).lastInsertRowid
		);
		const e = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 1, 'Ep. 1', 0)`
				)
				.run(s).lastInsertRowid
		);
		recordReading({ seriesId: s, entryId: e, kind: 'page', page: 568, lengthS: 1440, now: 10 });
		expect(
			db
				.prepare(`SELECT last_position, duration_s, page_count, read_at FROM entries WHERE id = ?`)
				.get(e)
		).toEqual({
			last_position: 568,
			duration_s: 1440,
			page_count: 0,
			read_at: null
		});
		recordReading({ seriesId: s, entryId: e, kind: 'finish', page: 1400, now: 20 });
		expect(db.prepare(`SELECT duration_s, read_at FROM entries WHERE id = ?`).get(e)).toEqual({
			duration_s: 1440,
			read_at: 20
		});
		expect(
			db.prepare(`SELECT kind, page FROM reading_events WHERE entry_id = ? ORDER BY at`).all(e)
		).toEqual([
			{ kind: 'page', page: 568 },
			{ kind: 'finish', page: 1400 }
		]);
	});
});

// The player's and the readers' one call, sent twice by its device: two tabs
// flushing one queue, or an answer lost after the server took it.
describe('the reading route, given one event twice', () => {
	const episode = () => {
		const db = getDb();
		const root = ensureRoot(db, 'Anime', '/nowhere/Anime', false);
		const s = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at) VALUES (?, 'Twice', 'anime', 0)`
				)
				.run(root).lastInsertRowid
		);
		const e = Number(
			db
				.prepare(
					`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 1, 'Ep. 1', 0)`
				)
				.run(s).lastInsertRowid
		);
		return { s, e };
	};
	const post = async (body: Record<string, unknown>) => {
		const request = new Request('http://tsundoku.test/api/reading', {
			method: 'POST',
			body: JSON.stringify(body)
		});
		const cookies = { get: () => undefined };
		return POST({ request, cookies } as unknown as Parameters<typeof POST>[0]);
	};

	it('records a FINISH once and sends it on once, answering saved both times', async () => {
		const { s, e } = episode();
		vi.mocked(afterReading).mockClear();
		vi.mocked(sendProgress).mockClear();
		const finish = { seriesId: s, entryId: e, kind: 'finish', page: 1400, durationMs: 9000 };
		// Times the route keeps as they are: within the month it allows.
		const first = Date.now() - 60_000;
		const answers = [];
		for (const at of [first, first + 1000])
			answers.push(await (await post({ ...finish, at, id: 'f00d-0001' })).json());
		// Saved both times, so the device lets go; the second says nothing changed.
		expect(answers).toEqual([{ saved: true }, { saved: true, repeat: true }]);
		expect(vi.mocked(afterReading).mock.calls).toEqual([[s]]);
		expect(vi.mocked(sendProgress)).toHaveBeenCalledOnce();
		expect(
			getDb().prepare(`SELECT at, duration_ms FROM reading_events WHERE entry_id = ?`).all(e)
		).toEqual([{ at: first, duration_ms: 9000 }]);
		// With no id, as an older client sends it, each is its own event.
		await post({ ...finish, at: first + 2000 });
		await post({ ...finish, at: first + 2000 });
		expect(vi.mocked(afterReading)).toHaveBeenCalledTimes(3);
	});

	it.each([[42], ['UPPER'], ['a'.repeat(65)], ['no spaces'], [''], [{}]])(
		'refuses an id that is not one: %j',
		async (id) => {
			const { s, e } = episode();
			await expect(
				post({ seriesId: s, entryId: e, kind: 'page', page: 1, id })
			).rejects.toMatchObject({ status: 400 });
		}
	);
});
