import { describe, expect, it } from 'vitest';

process.env.DATABASE_PATH = ':memory:';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const { keepPlan, hiddenKept, unitOf } = await import('$lib/server/keep');
const planEndpoint = await import('../src/routes/api/keep/series/[id]/+server');
const hiddenEndpoint = await import('../src/routes/api/keep/hidden/+server');

const db = getDb();
seedSample(db);

/**
 * What the phone copies to keep a series (doc/OFFLINE.md, "Kept on the
 * phone"): the plan, by the kind's medium, and which kept series it must
 * let go of.
 */
const one = (sql: string, ...args: unknown[]) =>
	db
		.prepare(sql)
		.pluck()
		.get(...args) as number;
const visibleOf = (kind: string) =>
	one(
		`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
		 WHERE s.kind = ? AND s.hidden = 0 AND r.hidden = 0
		   AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id AND e.available = 1)
		 ORDER BY s.id LIMIT 1`,
		kind
	);
const byRoot = one(
	`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
	 WHERE s.hidden = 0 AND r.hidden = 1 AND s.public = 0 ORDER BY s.id LIMIT 1`
);

const withHidden = async <T>(id: number, fn: () => Promise<T> | T): Promise<T> => {
	db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(id);
	try {
		return await fn();
	} finally {
		db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(id);
	}
};

describe('unitOf', () => {
	it('asks the medium, and GROUP for books', () => {
		expect(unitOf('manga')).toBe('chapter');
		expect(unitOf('manhwa')).toBe('chapter');
		expect(unitOf('doujin')).toBe('book');
		expect(unitOf('novel')).toBe('book');
		expect(unitOf('anime')).toBe('episode');
	});
});

describe('keepPlan', () => {
	it('lists a chapter per downloaded entry, in reading order, with its manifest and pages', async () => {
		const id = visibleOf('manga');
		const plan = await keepPlan(id);
		expect(plan).not.toBeNull();
		expect(plan!.unit).toBe('chapter');
		const ids = db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND available = 1 ORDER BY position, id`)
			.pluck()
			.all(id) as number[];
		expect(plan!.items.map((i) => i.id)).toEqual(ids);
		const first = plan!.items[0];
		expect(first.entries).toEqual([first.id]);
		expect(first.files[0]).toEqual({ url: `/api/entries/${first.id}/pages`, as: 'manifest.json' });
		expect(first.files.length).toBeGreaterThan(1);
		expect(first.files[1].url).toBe(
			`/api/entries/${first.id}/pages/0?v=${encodeURIComponent(first.version)}`
		);
		expect(first.files.every((f) => !f.as.includes('/'))).toBe(true);
		expect(first.version).not.toBe('');
	});

	it('says whether each item was read', async () => {
		const id = visibleOf('manga');
		const entry = one(
			`SELECT id FROM entries WHERE series_id = ? AND available = 1 ORDER BY position LIMIT 1`,
			id
		);
		const was = db.prepare(`SELECT read_at FROM entries WHERE id = ?`).pluck().get(entry);
		db.prepare(`UPDATE entries SET read_at = 1 WHERE id = ?`).run(entry);
		try {
			const plan = await keepPlan(id);
			expect(plan!.items.find((i) => i.id === entry)!.read).toBe(true);
		} finally {
			db.prepare(`UPDATE entries SET read_at = ? WHERE id = ?`).run(was, entry);
		}
	});

	it('leaves out a chapter with no file', async () => {
		const id = visibleOf('manga');
		const entry = one(
			`SELECT id FROM entries WHERE series_id = ? AND available = 1 ORDER BY position LIMIT 1`,
			id
		);
		db.prepare(`UPDATE entries SET available = 0 WHERE id = ?`).run(entry);
		try {
			const plan = await keepPlan(id);
			expect(plan!.items.map((i) => i.id)).not.toContain(entry);
		} finally {
			db.prepare(`UPDATE entries SET available = 1 WHERE id = ?`).run(entry);
		}
	});

	it('keeps a novel whole: one item holding every chapter', async () => {
		const id = visibleOf('novel');
		const plan = await keepPlan(id);
		expect(plan!.unit).toBe('book');
		expect(plan!.items).toHaveLength(1);
		const book = plan!.items[0];
		const chapters = db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND available = 1 ORDER BY position, id`)
			.pluck()
			.all(id) as number[];
		expect(book.entries).toEqual(chapters);
		expect(book.files).toEqual([
			{ url: `/api/series/${id}/epub?v=${encodeURIComponent(book.version)}`, as: 'book0.epub' }
		]);
	});

	it('is null for a hidden series, whatever the reveal', async () => {
		const id = visibleOf('manga');
		await withHidden(id, async () => expect(await keepPlan(id)).toBeNull());
		expect(await keepPlan(byRoot)).toBeNull();
	});

	it('is null for a series that does not exist, or an id that is not one', async () => {
		expect(await keepPlan(9_999_999)).toBeNull();
		expect(await keepPlan(NaN)).toBeNull();
		expect(await keepPlan(-1)).toBeNull();
	});
});

describe('hiddenKept', () => {
	it('names a series hidden itself or by its root, never a visible one', async () => {
		const id = visibleOf('manga');
		expect(hiddenKept([id, byRoot])).toEqual([byRoot]);
		await withHidden(id, () => expect(hiddenKept([id])).toEqual([id]));
	});

	it('never names a deleted series: what was kept outlasts it', () => {
		expect(hiddenKept([9_999_999])).toEqual([]);
		expect(hiddenKept([])).toEqual([]);
	});
});

describe('the endpoints', () => {
	type Handler = (e: unknown) => Promise<Response>;
	it('GET /api/keep/series/<id> answers the plan, never stored', async () => {
		const id = visibleOf('manga');
		const res = await (planEndpoint.GET as unknown as Handler)({ params: { id: String(id) } });
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(((await res.json()) as { id: number }).id).toBe(id);
	});

	it('GET /api/keep/series/<id> is a 404 for a hidden series', async () => {
		await expect(
			(planEndpoint.GET as unknown as Handler)({ params: { id: String(byRoot) } })
		).rejects.toMatchObject({ status: 404 });
	});

	it('POST /api/keep/hidden names the hidden ones, and takes junk as nothing', async () => {
		const post = (body: string) =>
			(hiddenEndpoint.POST as unknown as Handler)({
				request: new Request('http://x/api/keep/hidden', { method: 'POST', body })
			});
		const id = visibleOf('manga');
		expect(await (await post(JSON.stringify({ series: [id, byRoot, 'x'] }))).json()).toEqual({
			series: [byRoot]
		});
		expect(await (await post('not json')).json()).toEqual({ series: [] });
	});
});
