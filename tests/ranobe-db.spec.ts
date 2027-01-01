import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.RANOBE_TOKEN = 'rb_test';
process.env.RANOBE_URL = 'https://ranobe.test/api/v1';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const { markEntries } = await import('$lib/server/series');
const rb = await import('$lib/server/ranobe');
const { ranobeSeries } = await import('$lib/server/ranobe-review');
const { inLine } = await import('$lib/server/outbound');

const db = getDb();
const NOW = Date.UTC(2026, 8, 27);
seedSample(db, NOW);

const idOf = (title: string) =>
	(db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number }).id;
const MUSHOKU = idOf('Mushoku Tensei');
const HONZUKI = idOf('Honzuki no Gekokujou');
const VILLAINESS = idOf('Villainess Level 99');
const KEN = idOf('Tensei Shitara Ken Deshita');
// A manhwa the seed links to AniList 900001: a comic, read as the work's chapters.
const ESTATE = idOf('The Greatest Estate Developer');

// The catalogue links a novel would have from AniList (doc/LINKS.md).
const link = (seriesId: number, anilist: number, format = 'NOVEL') =>
	db
		.prepare(
			`INSERT INTO series_links (series_id, anilist_id, via, linked_at, format) VALUES (?, ?, 'exact', ?, ?)`
		)
		.run(seriesId, anilist, NOW, format);
link(MUSHOKU, 85470);
link(HONZUKI, 106591);
link(VILLAINESS, 555);
// A novel linked to its comic's entry: cover only, never asked about.
link(KEN, 777, 'MANGA');
db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(VILLAINESS);

// ---- Ranobe, faked --------------------------------------------------------------------------

type Call = { method: string; path: string; body: unknown; auth: string | null };
let calls: Call[] = [];
/** The first pass's, which the tests after it read. */
let firstPass: Call[] = [];
let down = false;
let bundleStatus = 'pending';
let refuseUnit: string | null = null;
/** What w51, the comic, counts on Ranobe: nothing until a test says. */
let estateUnits: { type: string; count: number | null; extra: string[]; open?: boolean } | null =
	null;
const library = new Map<string, { rev: number; rating: number | null; favourite: boolean }>();

const volumes = (edition: string, n: number) =>
	Array.from({ length: n }, (_, i) => ({
		ref: `${edition}:volume:${i + 1}`,
		type: 'volume',
		number: String(i + 1)
	}));
const WORKS: Record<string, { ref: string; title: string; editions: unknown[] }> = {
	w632: {
		ref: 'w632',
		title: 'Mushoku Tensei',
		editions: [{ ref: 'e417', lang: 'ja', origin: 'original', format: 'bunkobon', units: {} }]
	},
	w2: {
		ref: 'w2',
		title: 'Ascendance of a Bookworm',
		editions: [{ ref: 'e3', lang: 'en', origin: 'licensed', format: 'ebook', units: {} }]
	},
	w51: { ref: 'w51', title: 'The Greatest Estate Developer', editions: [] }
};
const UNITS: Record<string, unknown[]> = { e3: volumes('e3', 33), e900: volumes('e900', 26) };

const json = (d: unknown, status = 200) =>
	new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
const error = (status: number, code: string, details: unknown = {}) =>
	json({ error: { code, message: code, details } }, status);

const fake: typeof fetch = async (input, init) => {
	if (down) throw new TypeError('fetch failed');
	const url = new URL(String(input));
	const path = url.pathname.replace('/api/v1', '');
	const method = init?.method ?? 'GET';
	const body = init?.body ? JSON.parse(String(init.body)) : undefined;
	const auth = new Headers(init?.headers).get('authorization');
	calls.push({ method, path, body, auth });
	// Ranobe's answers to a token it does not take: unknown, or without the scope a read needs.
	if (auth === 'Bearer plant-ranobe-unknown') return error(401, 'unauthorized');
	if (auth === 'Bearer plant-ranobe-no-scope') return error(403, 'forbidden');
	if (path === '/lookup') {
		const known: Record<string, string> = {
			'anilist:85470': 'w632',
			'anilist:106591': 'w2',
			'anilist:900001': 'w51'
		};
		return json({
			results: Object.fromEntries(
				(body.keys as string[]).map((k) => [k, known[k] ? { ref: known[k] } : null])
			)
		});
	}
	const work = path.match(/^\/works\/(w\d+)$/);
	if (work)
		return WORKS[work[1]]
			? json({ ...WORKS[work[1]], units: work[1] === 'w51' ? estateUnits : null })
			: error(404, 'not_found');
	const edition = path.match(/^\/editions\/(e\d+)$/);
	if (edition) return json({ ref: edition[1], units: UNITS[edition[1]] ?? [] });
	if (path === '/bundles' && method === 'POST')
		return json(
			{ bundle: 7, status: 'pending', items: [{ key: 'edition', ref: 'e900', status: 'pending' }] },
			201
		);
	if (path === '/bundles/7')
		return json({
			bundle: 7,
			status: bundleStatus,
			items: [{ key: 'edition', ref: 'e900', status: bundleStatus }]
		});
	if (path === '/me/reads' && method === 'POST') {
		const reads = body.reads as { unit: string }[];
		const bad = reads.findIndex((r) => r.unit === refuseUnit);
		if (bad >= 0)
			return error(400, 'invalid_field', {
				issues: [{ path: `reads.${bad}.unit`, message: 'no such unit' }]
			});
		return json({ recorded: reads.length, duplicates: 0, entries: [] });
	}
	if (path.startsWith('/me/reads/') && method === 'DELETE')
		return json({ removed: 1, progress: null });
	if (path === '/search') return json({ items: [], nextCursor: null });
	if (path === '/me/library')
		return json({
			items: [...library].map(([work, e]) => ({ work, ...e, status: 'reading' })),
			nextCursor: null
		});
	const entry = path.match(/^\/me\/library\/(w\d+)$/);
	if (entry) {
		const had = library.get(entry[1]);
		if (method === 'GET') return had ? json({ work: entry[1], ...had }) : error(404, 'not_found');
		if (had && body.rev !== had.rev) return error(409, 'stale_rev', { currentRev: had.rev });
		const next = {
			rev: (had?.rev ?? 0) + 1,
			rating: 'rating' in body ? body.rating : (had?.rating ?? null),
			favourite: 'favourite' in body ? body.favourite : (had?.favourite ?? false)
		};
		library.set(entry[1], next);
		return json({ work: entry[1], ...next });
	}
	return error(404, 'not_found');
};
rb.setRanobeFetch(fake);

beforeEach(() => {
	calls = [];
	down = false;
	refuseUnit = null;
});

const linkOf = (id: number) =>
	db.prepare(`SELECT * FROM ranobe_links WHERE series_id = ?`).get(id) as
		{ work: string; edition: string | null; lang: string; via: string; title: string } | undefined;
const unitsOf = (work: string) =>
	db
		.prepare(`SELECT unit, read_at, sent_at, error FROM ranobe_units WHERE work = ? ORDER BY unit`)
		.all(work) as {
		unit: string;
		read_at: number | null;
		sent_at: number | null;
		error: string | null;
	}[];
const sentReads = (from = calls) =>
	from
		.filter((c) => c.path === '/me/reads' && c.method === 'POST')
		.flatMap((c) => (c.body as { reads: { unit: string }[] }).reads.map((r) => r.unit));

describe('the pass', () => {
	it('links by id only what Ranobe may hear of', async () => {
		const r = await rb.syncRanobe(NOW);
		expect(r?.linked).toBe(3);
		expect(linkOf(MUSHOKU)).toMatchObject({ work: 'w632', lang: 'en', via: 'lookup' });
		expect(linkOf(HONZUKI)).toMatchObject({
			work: 'w2',
			edition: 'e3',
			title: 'Ascendance of a Bookworm'
		});
		// Hidden, and cover-only: never linked, and never even asked about.
		expect(linkOf(VILLAINESS)).toBeUndefined();
		expect(linkOf(KEN)).toBeUndefined();
		const keys = calls.find((c) => c.path === '/lookup')?.body as { keys: string[] };
		expect(keys.keys.sort()).toEqual([
			'anilist:106591',
			'anilist:85470',
			'anilist:900001',
			'mal:800001'
		]);
		// A comic links to the work alone: no edition, no volume.
		expect(linkOf(ESTATE)).toMatchObject({ work: 'w51', edition: null, volume: null });
		expect(calls.every((c) => c.auth === 'Bearer rb_test')).toBe(true);
		firstPass = calls;
	});

	it('sends what is read now as a backfill, a unit per volume read', async () => {
		// Honzuki: all 33 read, and e3 is English: sent in the first pass.
		const post = firstPass.find((c) => c.path === '/me/reads');
		expect(post?.body).toMatchObject({ backfill: true });
		expect(sentReads(firstPass)).toHaveLength(33);
		expect(sentReads(firstPass)[0]).toBe('e3:volume:1');
		expect(unitsOf('w2').every((u) => u.sent_at === NOW)).toBe(true);
	});

	it('suggests the English edition a work lacks, and waits for it', async () => {
		const bundle = firstPass.find((c) => c.path === '/bundles');
		const item = (bundle?.body as { items: { type: string; snapshot: Record<string, unknown> }[] })
			.items[0];
		expect(item.type).toBe('edition');
		expect(item.snapshot).toMatchObject({
			workId: 'w632',
			lang: 'en',
			origin: 'licensed',
			format: 'ebook'
		});
		expect(linkOf(MUSHOKU)?.edition).toBeNull();
		// Nothing of Mushoku is sent while the suggestion waits.
		expect(sentReads(firstPass).some((u) => u.startsWith('e900'))).toBe(false);

		await rb.syncRanobe(NOW);
		expect(calls.filter((c) => c.path === '/bundles' && c.method === 'POST')).toHaveLength(0);
		expect(calls.some((c) => c.path === '/bundles/7')).toBe(true);
		expect(linkOf(MUSHOKU)?.edition).toBeNull();
	});

	it('maps and sends once the suggestion is approved', async () => {
		bundleStatus = 'approved';
		await rb.syncRanobe(NOW);
		expect(linkOf(MUSHOKU)?.edition).toBe('e900');
		// Twelve of 26 read; only those go.
		expect(sentReads().filter((u) => u.startsWith('e900'))).toHaveLength(12);
		// Honzuki's were sent already: not again.
		expect(sentReads().some((u) => u.startsWith('e3:'))).toBe(false);
	});

	it("sends a comic's chapters once its work counts them, and only those it lists", async () => {
		// The first pass: w51 counts nothing yet, so nothing of it went, and a
		// comic is never searched, given an edition, or suggested one.
		expect(sentReads(firstPass).some((u) => u.startsWith('w51'))).toBe(false);
		const asked = firstPass.filter((c) => JSON.stringify(c.body ?? '').includes('w51'));
		expect(asked).toHaveLength(0);
		expect(
			db
				.prepare(
					`SELECT COUNT(*) AS n FROM ranobe_searches rs JOIN series s ON s.id = rs.series_id WHERE s.kind != 'novel'`
				)
				.get()
		).toEqual({ n: 0 });
		expect(db.prepare(`SELECT type FROM ranobe_work_units WHERE work = 'w51'`).get()).toMatchObject(
			{ type: null }
		);

		// 144 of 156 read here; Ranobe counts 140, and lists 12.5 besides.
		estateUnits = { type: 'chapter', count: 140, extra: ['12.5'] };
		const r = await rb.syncRanobe(NOW);
		expect(r?.works).toEqual({ counted: 1, not: 0 });
		expect(linkOf(ESTATE)?.title).toBe('The Greatest Estate Developer');
		const sent = sentReads().filter((u) => u.startsWith('w51'));
		expect(sent).toHaveLength(140);
		expect(sent[0]).toBe('w51:chapter:1');
		expect(sent).not.toContain('w51:chapter:141');
		expect(calls.some((c) => c.path.startsWith('/editions/') && c.path.includes('w51'))).toBe(
			false
		);

		// Counted further: the four read past 140 go in the next pass, nothing again.
		estateUnits = { type: 'chapter', count: 156, extra: [] };
		calls = [];
		await rb.syncRanobe(NOW);
		expect(sentReads().filter((u) => u.startsWith('w51'))).toEqual([
			'w51:chapter:141',
			'w51:chapter:142',
			'w51:chapter:143',
			'w51:chapter:144'
		]);
	});

	// Ane no Tomodachi: a running manga Ranobe counts no chapters
	// of, read for days and never sent, because no count meant no units.
	it('sends every chapter read of a running work, with no count or past it', async () => {
		estateUnits = { type: 'chapter', count: null, extra: [], open: true };
		db.prepare(`DELETE FROM ranobe_units WHERE work = 'w51'`).run();
		calls = [];
		await rb.syncRanobe(NOW);
		const sent = sentReads().filter((u) => u.startsWith('w51'));
		expect(sent).toHaveLength(144);
		expect(ranobeSeries(ESTATE)?.link?.meta).toContain('STILL RUNNING ON RANOBE');
		expect(sent).toContain('w51:chapter:144');
		expect(rb.workUnits('w51')).toMatchObject({ count: 0, open: true });

		// Counted short of what's read, still running: nothing past it is held back.
		estateUnits = { type: 'chapter', count: 100, extra: [], open: true };
		db.prepare(`DELETE FROM ranobe_units WHERE work = 'w51'`).run();
		calls = [];
		await rb.syncRanobe(NOW);
		expect(sentReads().filter((u) => u.startsWith('w51'))).toHaveLength(144);
		expect(ranobeSeries(ESTATE)?.link?.meta).toContain('100 CHAPTERS SO FAR ON RANOBE');
	});

	it('sends no comic that is hidden, and asks nothing about it', async () => {
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(ESTATE);
		const last = (
			db
				.prepare(
					`SELECT id FROM entries WHERE series_id = ? AND read_at IS NULL ORDER BY position LIMIT 1`
				)
				.get(ESTATE) as { id: number }
		).id;
		markEntries(ESTATE, [last], true, NOW + 1);
		rb.afterReading(ESTATE);
		await rb.syncRanobe(NOW + 1);
		expect(calls.some((c) => c.path.includes('w51'))).toBe(false);
		expect(sentReads().some((u) => u.startsWith('w51'))).toBe(false);
		db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(ESTATE);
		markEntries(ESTATE, [last], false, NOW + 1);
	});
});

describe('after reading', () => {
	const entriesOf = (id: number) =>
		db
			.prepare(`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position`)
			.all(id) as {
			id: number;
		}[];
	const settle = () => rb.flush();

	it('takes back an unmark that tsundoku sent, and sends it again when read', async () => {
		const last = entriesOf(HONZUKI).at(-1)!.id;
		markEntries(HONZUKI, [last], false, NOW + 1);
		rb.afterReading(HONZUKI);
		await settle();
		expect(calls.find((c) => c.method === 'DELETE')?.path).toBe(
			`/me/reads/${encodeURIComponent('e3:volume:33')}`
		);
		expect(unitsOf('w2').find((u) => u.unit === 'e3:volume:33')?.sent_at).toBeNull();

		calls = [];
		markEntries(HONZUKI, [last], true, NOW + 2);
		rb.afterReading(HONZUKI);
		await settle();
		expect(sentReads()).toEqual(['e3:volume:33']);
		expect(calls.find((c) => c.path === '/me/reads')?.body).toMatchObject({ backfill: false });
	});

	it('keeps a read Ranobe refuses, with why, and sends the rest', async () => {
		const ids = entriesOf(MUSHOKU)
			.slice(12, 14)
			.map((e) => e.id);
		markEntries(MUSHOKU, ids, true, NOW + 3);
		refuseUnit = 'e900:volume:13';
		rb.afterReading(MUSHOKU);
		await settle();
		expect(sentReads()).toContain('e900:volume:14');
		const refused = unitsOf('w632').find((u) => u.unit === 'e900:volume:13');
		expect(refused).toMatchObject({ sent_at: null, error: 'RANOBE REFUSED IT' });
	});

	it('keeps what could not go when Ranobe is down, and sends it next time', async () => {
		const id = entriesOf(MUSHOKU)[14].id;
		markEntries(MUSHOKU, [id], true, NOW + 4);
		down = true;
		rb.afterReading(MUSHOKU);
		await settle();
		expect(unitsOf('w632').find((u) => u.unit === 'e900:volume:15')?.error).toBe(
			'RANOBE DID NOT ANSWER'
		);
		down = false;
		await settle();
		expect(unitsOf('w632').find((u) => u.unit === 'e900:volume:15')?.sent_at).not.toBeNull();
	});

	it('sends nothing for a series hidden since, and takes nothing back either', async () => {
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(MUSHOKU);
		const id = entriesOf(MUSHOKU)[0].id;
		markEntries(MUSHOKU, [id], false, NOW + 5);
		rb.afterReading(MUSHOKU);
		await settle();
		await rb.syncRanobe(NOW + 5);
		expect(calls.filter((c) => c.path.startsWith('/me/reads'))).toHaveLength(0);
		expect(calls.some((c) => c.path === '/bundles' || c.path.startsWith('/works/w632'))).toBe(
			false
		);
		db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(MUSHOKU);
	});
});

describe('a want made while its send is out', () => {
	const last = () =>
		(
			db
				.prepare(
					`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position DESC LIMIT 1`
				)
				.get(HONZUKI) as { id: number }
		).id;
	const UNIT = 'e3:volume:33';
	const row = () => unitsOf('w2').find((u) => u.unit === UNIT)!;
	/** Ranobe as faked, but `during` runs once when a request matching `when` is out, and may answer for it. */
	const holding = (
		when: (method: string, path: string) => boolean,
		during: () => Response | void
	) => {
		let once = true;
		rb.setRanobeFetch(async (input, init) => {
			const path = new URL(String(input)).pathname.replace('/api/v1', '');
			if (once && when(init?.method ?? 'GET', path)) {
				once = false;
				const answer = during();
				if (answer) return answer;
			}
			return fake(input, init);
		});
	};
	const read = (on: boolean, at: number) => {
		markEntries(HONZUKI, [last()], on, at);
		rb.afterReading(HONZUKI);
	};
	afterEach(() => rb.setRanobeFetch(fake));

	// sent_at says what Ranobe holds, not what was wanted: the read landed, so
	// it is marked sent, and the same pass takes it back. Marking it only if
	// still read would leave Ranobe's read there for good.
	it('a MARK UNREAD made while its read was out still goes', async () => {
		read(true, NOW + 10);
		await rb.flush();
		read(false, NOW + 11);
		await rb.flush();
		expect(row()).toMatchObject({ read_at: null, sent_at: null });

		calls = [];
		holding(
			(m, p) => m === 'POST' && p === '/me/reads',
			() => read(false, NOW + 13)
		);
		read(true, NOW + 12);
		await rb.flush();
		await rb.flush();
		expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
			'POST /me/reads',
			`DELETE /me/reads/${encodeURIComponent(UNIT)}`
		]);
		expect(row()).toMatchObject({ read_at: null, sent_at: null, error: null });
	});

	// The same the other way: the DELETE landed, so Ranobe holds no read, and
	// the read made since goes with the next flush.
	it('a MARK READ made while its unread was out still goes', async () => {
		read(true, NOW + 20);
		await rb.flush();
		calls = [];
		holding(
			(m, p) => m === 'DELETE' && p.startsWith('/me/reads/'),
			() => read(true, NOW + 22)
		);
		read(false, NOW + 21);
		await rb.flush();
		await rb.flush();
		expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
			`DELETE /me/reads/${encodeURIComponent(UNIT)}`,
			'POST /me/reads'
		]);
		expect(row().sent_at).not.toBeNull();
		expect(row().read_at).not.toBeNull();
	});

	it('a read that failed is not marked failed when it was unread meanwhile', async () => {
		read(false, NOW + 30);
		await rb.flush();
		holding(
			(m, p) => m === 'POST' && p === '/me/reads',
			() => {
				read(false, NOW + 32);
				throw new TypeError('fetch failed');
			}
		);
		read(true, NOW + 31);
		await rb.flush();
		await rb.flush();
		expect(row()).toMatchObject({ read_at: null, sent_at: null, error: null });
	});

	it('an unread that failed is not marked failed when it was read again meanwhile', async () => {
		read(true, NOW + 40);
		await rb.flush();
		expect(row().sent_at).not.toBeNull();
		holding(
			(m, p) => m === 'DELETE' && p.startsWith('/me/reads/'),
			() => {
				read(true, NOW + 42);
				throw new TypeError('fetch failed');
			}
		);
		read(false, NOW + 41);
		await rb.flush();
		await rb.flush();
		expect(row().error).toBeNull();
		expect(row().sent_at).not.toBeNull();
	});

	it('a rating whose send failed is not marked failed when another was set meanwhile', async () => {
		const work = () =>
			db.prepare(`SELECT rating, failed_at, error FROM ranobe_works WHERE work = 'w2'`).get() as {
				rating: number | null;
				failed_at: number | null;
				error: string | null;
			};
		// The newer rating's own flush is held at its first ask, so the row is
		// read as the older send's failure left it.
		let next!: () => void;
		const held = new Promise<void>((r) => (next = r));
		let reached = false;
		let puts = 0;
		rb.setRanobeFetch(async (input, init) => {
			const path = new URL(String(input)).pathname.replace('/api/v1', '');
			if (path === '/me/library/w2' && init?.method === 'PUT' && ++puts === 1) {
				rb.afterRating([HONZUKI], 6);
				return error(400, 'invalid_field');
			}
			if (path === '/me/library/w2' && (init?.method ?? 'GET') === 'GET' && puts === 1) {
				reached = true;
				await held;
			}
			return fake(input, init);
		});
		rb.afterRating([HONZUKI], 5);
		await vi.waitFor(() => expect(reached).toBe(true));
		expect(work()).toMatchObject({ rating: 6, failed_at: null, error: null });
		next();
		await rb.flush();
		expect(library.get('w2')).toMatchObject({ rating: 6 });
		expect(work()).toMatchObject({ rating: 6, failed_at: null, error: null });
	});
});

describe('one flush at a time, and what ends one', () => {
	const UNIT = 'e3:volume:33';
	const lastEntry = () =>
		(
			db
				.prepare(
					`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position DESC LIMIT 1`
				)
				.get(HONZUKI) as { id: number }
		).id;
	/** Honzuki's last unit taken back, so it can be read again. */
	const unread = async (at: number) => {
		markEntries(HONZUKI, [lastEntry()], false, at);
		rb.afterReading(HONZUKI);
		await rb.flush();
	};
	/**
	 * A read and a rating to go, for Honzuki's work. Each flushes at once, so
	 * the stand-in is in place before this.
	 */
	const want = (at: number) => {
		markEntries(HONZUKI, [lastEntry()], true, at);
		rb.afterReading(HONZUKI);
		rb.afterRating([HONZUKI], 4);
	};
	/** The asks a `'timeout'` answer met with no timeout of `api`'s own on them. */
	let untimed: string[] = [];
	/**
	 * Every ask, answered by `answer` while it gives one, else by the fake.
	 * `'timeout'` is a request nobody answers: it rejects at once with what
	 * Node's fetch rejects with when `api`'s `AbortSignal.timeout` fires on
	 * such a request (measured on Node 24.16), rather than 20 s later.
	 */
	const asking = (
		answer: (method: string, path: string) => Response | 'down' | 'timeout' | void
	) => {
		const asked: string[] = [];
		untimed = [];
		rb.setRanobeFetch(async (input, init) => {
			const path = new URL(String(input)).pathname.replace('/api/v1', '');
			const method = init?.method ?? 'GET';
			asked.push(`${method} ${path}`);
			const a = answer(method, path);
			if (a === 'down') throw new TypeError('fetch failed');
			if (a === 'timeout') {
				if (!(init?.signal instanceof AbortSignal)) untimed.push(`${method} ${path}`);
				throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
			}
			return a ?? fake(input, init);
		});
		return asked;
	};
	afterEach(() => rb.setRanobeFetch(fake));

	it('two flushes asked at once post a read once', async () => {
		markEntries(HONZUKI, [lastEntry()], false, NOW + 50);
		rb.afterReading(HONZUKI);
		await rb.flush();
		markEntries(HONZUKI, [lastEntry()], true, NOW + 51);
		const units = db.prepare(`SELECT unit FROM ranobe_units WHERE work = 'w2'`);
		expect(units.all().length).toBeGreaterThan(0);
		calls = [];
		await Promise.all([rb.afterReading(HONZUKI), rb.flush(), rb.flush()]);
		expect(sentReads()).toEqual([UNIT]);
	});

	it('Ranobe not answering ends the pass: nothing after it is asked', async () => {
		await unread(NOW + 60);
		const asked = asking(() => 'down');
		want(NOW + 61);
		// The read's flush, the rating's and this one: each stops at its first ask.
		await rb.flush();
		expect(asked).toEqual(['POST /me/reads', 'POST /me/reads', 'POST /me/reads']);
		rb.setRanobeFetch(fake);
		await rb.flush();
	});

	it('a refusal that names no read sets the batch aside, and the rest of the pass goes on', async () => {
		await unread(NOW + 70);
		const asked = asking((m, p) =>
			m === 'POST' && p === '/me/reads' ? error(400, 'bad_request') : undefined
		);
		want(NOW + 71);
		await rb.flush();
		expect(asked.slice(0, 3)).toEqual([
			'POST /me/reads',
			'GET /me/library/w2',
			'PUT /me/library/w2'
		]);
		expect(library.get('w2')).toMatchObject({ rating: 4 });
		expect(unitsOf('w2').find((u) => u.unit === UNIT)).toMatchObject({
			sent_at: null,
			error: 'RANOBE REFUSED IT'
		});
		rb.setRanobeFetch(fake);
		await rb.flush();
	});

	// ---- a row's own 5xx is the row's ----------------------------------------------------------

	const honzuki = () =>
		(
			db
				.prepare(`SELECT id FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position`)
				.all(HONZUKI) as { id: number }[]
		).map((e) => e.id);
	const unitOf = (unit: string) => unitsOf('w2').find((u) => u.unit === unit)!;
	const workOf = (work: string) =>
		db.prepare(`SELECT sent_at, failed_at, error FROM ranobe_works WHERE work = ?`).get(work) as {
			sent_at: number | null;
			failed_at: number | null;
			error: string | null;
		};
	const ALL = [HONZUKI, MUSHOKU, ESTATE];
	const WORKS = ['w2', 'w51', 'w632'];
	/** What a throw of tsundoku's own is kept with (`why`), in the English the screens compare. */
	const OWN_FAULT = 'TSUNDOKU COULDN’T CARRY IT OUT';
	/**
	 * One flush, asked under a held line before `wants` are made, so it is the
	 * flush that meets them; the flushes `wants` kick off queue behind it.
	 * Answers its result and how many asks it made.
	 */
	const flushOf = async (asked: string[], wants: () => void) => {
		let open!: () => void;
		const gate = new Promise<void>((r) => (open = r));
		const held = inLine('ranobe', () => gate);
		const first = rb.flush();
		wants();
		open();
		await held;
		const out = await first;
		return { out, mine: asked.slice() };
	};
	/** Every row these cases touched sent with the plain fake, Honzuki's units read again. */
	const settleAll = async (ids: number[]) => {
		rb.setRanobeFetch(fake);
		markEntries(HONZUKI, ids, true, NOW + 99);
		rb.afterReading(HONZUKI);
		await rb.flush();
		for (const w of WORKS) expect(workOf(w)?.failed_at ?? null, w).toBeNull();
	};

	it('a work Ranobe answers 500 for every time is set aside, and the unreads and works after it go', async () => {
		// All three works linked and shown here, so each is wanted.
		for (const id of ALL) expect(rb.eligible(id), String(id)).toBe(true);
		const units = honzuki().slice(-3, -1);
		// The failing work is the first one asked about, whichever that is.
		let bad: string | undefined;
		const asked = asking((_m, p) => {
			const w = p.match(/^\/me\/library\/(w\d+)$/)?.[1];
			if (w) bad ??= w;
			return w && w === bad ? error(500, 'internal') : undefined;
		});
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, units, false, NOW + 80);
			rb.afterReading(HONZUKI);
			rb.afterRating(ALL, 3);
		});
		expect(bad).toBeDefined();
		const others = WORKS.filter((w) => w !== bad);
		expect(others).toHaveLength(2);
		// Both unreads asked and landed.
		const unitNames = unitsOf('w2')
			.filter((u) => u.read_at === null)
			.map((u) => u.unit);
		expect(mine.filter((a) => a.startsWith('DELETE ')).length).toBe(2);
		for (const u of unitNames) expect(unitOf(u).sent_at, u).toBeNull();
		// The works after the failing one went.
		for (const w of others) {
			expect(mine, w).toContain(`PUT /me/library/${w}`);
			expect(workOf(w), w).toMatchObject({ failed_at: null, error: null });
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		expect(workOf(bad!)).toMatchObject({ sent_at: null, error: 'RANOBE DID NOT ANSWER' });
		expect(workOf(bad!).failed_at).not.toBeNull();
		expect(out).toEqual({ read: 0, unread: 2, works: 2, failed: 1 });

		// Set aside, not remembered: the next flush asks it again, and nothing that went.
		const before = asked.length;
		const again = await rb.flush();
		expect(again).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });
		expect(asked.slice(before).length).toBeGreaterThan(0);
		expect(new Set(asked.slice(before))).toEqual(new Set([`GET /me/library/${bad}`]));
		await settleAll(units);
	});

	it('an unread Ranobe answers 503 for every time holds neither the unreads nor the works after it', async () => {
		const units = honzuki().slice(-4, -1);
		let bad: string | undefined;
		const asked = asking((m, p) => {
			if (m !== 'DELETE') return;
			bad ??= p;
			return p === bad ? error(503, 'unavailable') : undefined;
		});
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, units, false, NOW + 81);
			rb.afterReading(HONZUKI);
			rb.afterRating([MUSHOKU, ESTATE], 5);
		});
		expect(mine.filter((a) => a.startsWith('DELETE '))).toHaveLength(3);
		const badUnit = decodeURIComponent(bad!.replace('/me/reads/', ''));
		expect(unitOf(badUnit)).toMatchObject({ error: 'RANOBE DID NOT ANSWER' });
		expect(unitOf(badUnit).sent_at).not.toBeNull();
		const gone = unitsOf('w2').filter((u) => u.read_at === null && u.unit !== badUnit);
		expect(gone).toHaveLength(2);
		for (const u of gone) expect(u, u.unit).toMatchObject({ sent_at: null, error: null });
		for (const w of ['w51', 'w632']) {
			expect(mine, w).toContain(`PUT /me/library/${w}`);
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		expect(out).toEqual({ read: 0, unread: 2, works: 2, failed: 1 });
		await settleAll(units);
	});

	it('a reads batch Ranobe answers 502 is set aside whole, and the unreads and works after it go', async () => {
		const [readAgain, unreadNow] = honzuki().slice(-3, -1);
		// One unit taken back first, so it is a read waiting below.
		rb.setRanobeFetch(fake);
		markEntries(HONZUKI, [readAgain], false, NOW + 82);
		rb.afterReading(HONZUKI);
		await rb.flush();
		const asked = asking((m, p) =>
			m === 'POST' && p === '/me/reads' ? error(502, 'bad_gateway') : undefined
		);
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, [readAgain], true, NOW + 83);
			markEntries(HONZUKI, [unreadNow], false, NOW + 83);
			rb.afterReading(HONZUKI);
			rb.afterRating([MUSHOKU, ESTATE], 6);
		});
		expect(mine[0]).toBe('POST /me/reads');
		const waiting = unitsOf('w2').filter((u) => u.read_at !== null && u.sent_at === null);
		expect(waiting).toHaveLength(1);
		expect(waiting[0].error).toBe('RANOBE DID NOT ANSWER');
		expect(mine.filter((a) => a.startsWith('DELETE '))).toHaveLength(1);
		for (const w of ['w51', 'w632']) {
			expect(mine, w).toContain(`PUT /me/library/${w}`);
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		expect(out).toEqual({ read: 0, unread: 1, works: 2, failed: 1 });
		await settleAll([readAgain, unreadNow]);
	});

	it('two works answered 5xx in one step are both set aside, and the one behind them goes', async () => {
		const answers = [error(503, 'unavailable'), error(500, 'internal')];
		const bad: string[] = [];
		const asked = asking((_m, p) => {
			const w = p.match(/^\/me\/library\/(w\d+)$/)?.[1];
			if (!w) return;
			if (!bad.includes(w) && bad.length < 2) bad.push(w);
			const i = bad.indexOf(w);
			return i >= 0 ? answers[i].clone() : undefined;
		});
		const { out, mine } = await flushOf(asked, () => rb.afterRating(ALL, 7));
		expect(bad).toHaveLength(2);
		for (const w of bad)
			expect(workOf(w), w).toMatchObject({ sent_at: null, error: 'RANOBE DID NOT ANSWER' });
		const [healthy] = WORKS.filter((w) => !bad.includes(w));
		expect(mine).toContain(`PUT /me/library/${healthy}`);
		expect(workOf(healthy).sent_at).not.toBeNull();
		expect(out).toEqual({ read: 0, unread: 0, works: 1, failed: 2 });
		await settleAll([]);
	});

	it('the token, a 403 and a 429 past the cap still end the flush: nothing after the first row is asked', async () => {
		const stops: [string, () => Response, string][] = [
			['401', () => error(401, 'unauthorized'), 'RANOBE REFUSED THE TOKEN'],
			['403', () => error(403, 'forbidden'), 'RANOBE REFUSED IT'],
			[
				'429',
				() => new Response('', { status: 429, headers: { 'retry-after': '3600' } }),
				'RANOBE DID NOT ANSWER'
			]
		];
		for (const [status, answer, word] of stops) {
			const asked = asking((_m, p) => (p.startsWith('/me/library/') ? answer() : undefined));
			const { out, mine } = await flushOf(asked, () => rb.afterRating(ALL, 8));
			expect(mine, status).toHaveLength(1);
			const first = mine[0].replace('GET /me/library/', '');
			expect(WORKS, status).toContain(first);
			expect(workOf(first), status).toMatchObject({ sent_at: null, error: word });
			expect(out, status).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });
			await settleAll([]);
		}
	});

	it("a throw of tsundoku's own on one work's answer sets that work aside, and the works after it go", async () => {
		// Ranobe takes the first work's PUT and answers a body `saveRemote`
		// cannot bind (a rating that is an object): better-sqlite3 throws a
		// TypeError inside `putEntry`, after the request, which is no Refused.
		let bad: string | undefined;
		const asked = asking((m, p) => {
			const w = p.match(/^\/me\/library\/(w\d+)$/)?.[1];
			if (!w || m !== 'PUT') return;
			bad ??= w;
			return w === bad ? Response.json({ rev: 2, rating: { bad: true } }) : undefined;
		});
		const { out, mine } = await flushOf(asked, () => rb.afterRating(ALL, 9));
		expect(bad).toBeDefined();
		expect(mine).toContain(`PUT /me/library/${bad}`);
		const others = WORKS.filter((w) => w !== bad);
		expect(others).toHaveLength(2);
		for (const w of others) {
			expect(mine, w).toContain(`PUT /me/library/${w}`);
			expect(workOf(w), w).toMatchObject({ failed_at: null, error: null });
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		expect(workOf(bad!)).toMatchObject({ sent_at: null, error: OWN_FAULT });
		expect(workOf(bad!).failed_at).not.toBeNull();
		expect(out).toEqual({ read: 0, unread: 0, works: 2, failed: 1 });
		await settleAll([]);
	});

	it("a throw of tsundoku's own on a reads batch Ranobe took sets the batch aside with its word, and the unreads and works after it go", async () => {
		const [readAgain, unreadNow] = honzuki().slice(-3, -1);
		// One unit taken back first, so it is a read waiting below.
		rb.setRanobeFetch(fake);
		markEntries(HONZUKI, [readAgain], false, NOW + 85);
		rb.afterReading(HONZUKI);
		await rb.flush();
		const unit = unitsOf('w2').find((u) => u.read_at === null && u.sent_at === null)!.unit;
		// Ranobe records the read and answers an entry whose progress number
		// `saveRemote` cannot bind: better-sqlite3 throws inside the reads'
		// transaction, after the request, and the whole batch rolls back.
		const asked = asking((m, p) =>
			m === 'POST' && p === '/me/reads'
				? Response.json({
						recorded: 1,
						duplicates: 0,
						entries: [{ work: 'w2', progress: { type: 'volume', number: { bad: true }, of: null } }]
					})
				: undefined
		);
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, [readAgain], true, NOW + 86);
			markEntries(HONZUKI, [unreadNow], false, NOW + 86);
			rb.afterReading(HONZUKI);
			rb.afterRating([MUSHOKU, ESTATE], 6);
		});
		expect(mine[0]).toBe('POST /me/reads');
		expect(unitOf(unit)).toMatchObject({ sent_at: null, error: OWN_FAULT });
		expect(ranobeSeries(HONZUKI)?.facts.failed).toMatchObject({ unit, error: OWN_FAULT });
		// A throw of ours is the row's: the unread and both works still go.
		expect(mine.filter((a) => a.startsWith('DELETE '))).toHaveLength(1);
		for (const w of ['w51', 'w632']) {
			expect(mine, w).toContain(`PUT /me/library/${w}`);
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		expect(out).toEqual({ read: 0, unread: 1, works: 2, failed: 1 });
		// Ranobe already has that read; the next flush sends it again, and it lands.
		rb.setRanobeFetch(fake);
		calls = [];
		await rb.flush();
		expect(sentReads()).toContain(unit);
		expect(unitOf(unit)).toMatchObject({ error: null });
		expect(unitOf(unit).sent_at).not.toBeNull();
		await settleAll([readAgain, unreadNow]);
	});

	it('a read whose stored time no date can hold is set aside with its batch before Ranobe is asked, as tsundoku’s own', async () => {
		const [late] = honzuki().slice(-2, -1);
		rb.setRanobeFetch(fake);
		markEntries(HONZUKI, [late], false, NOW + 87);
		rb.afterReading(HONZUKI);
		await rb.flush();
		const unit = unitsOf('w2').find((u) => u.read_at === null && u.sent_at === null)!.unit;
		// A time past the last one a Date holds (8.64e15 ms), as a Mihon
		// backup's history may carry one into the library: `iso` throws on it
		// while the post is built.
		const asked = asking(() => undefined);
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, [late], true, 8.64e15 + 1);
			rb.afterReading(HONZUKI);
		});
		expect(mine).not.toContain('POST /me/reads');
		expect(unitOf(unit)).toMatchObject({ sent_at: null, error: OWN_FAULT });
		expect(out).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });
		rb.setRanobeFetch(fake);
		markEntries(HONZUKI, [late], false, NOW + 88);
		rb.afterReading(HONZUKI);
		await rb.flush();
		await settleAll([late]);
	});

	// ---- a row whose own request never answers -------------------------------------------------

	it('a work whose own PUT never answers still ends the flush, and goes after the other works on the next', async () => {
		// The first work whose PUT is asked never answers it, every time; its GET is answered.
		let bad: string | undefined;
		const asked = asking((m, p) => {
			const w = p.match(/^\/me\/library\/(w\d+)$/)?.[1];
			if (!w || m !== 'PUT') return;
			bad ??= w;
			return w === bad ? 'timeout' : undefined;
		});
		const { out, mine } = await flushOf(asked, () => rb.afterRating(ALL, 10));
		expect(bad).toBeDefined();
		// No answer ends the flush: nothing after the work is asked.
		expect(mine).toEqual([`GET /me/library/${bad}`, `PUT /me/library/${bad}`]);
		expect(workOf(bad!)).toMatchObject({ sent_at: null, error: 'RANOBE DID NOT ANSWER' });
		expect(workOf(bad!).failed_at).not.toBeNull();
		expect(out).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });

		// The flush the rating kicked off ran behind it; this one runs behind that.
		await rb.flush();
		const next = asked.slice(mine.length);
		const others = WORKS.filter((w) => w !== bad);
		expect(others).toHaveLength(2);
		const again = next.indexOf(`PUT /me/library/${bad}`);
		expect(again, next.join(', ')).toBeGreaterThanOrEqual(0);
		for (const w of others) {
			const at = next.indexOf(`PUT /me/library/${w}`);
			expect(at, `${w}: ${next.join(', ')}`).toBeGreaterThanOrEqual(0);
			expect(at, `${w}: ${next.join(', ')}`).toBeLessThan(again);
			expect(workOf(w), w).toMatchObject({ failed_at: null, error: null });
			expect(workOf(w).sent_at, w).not.toBeNull();
		}
		// Still set aside, and still ending each flush it is asked in.
		expect(workOf(bad!)).toMatchObject({ sent_at: null, error: 'RANOBE DID NOT ANSWER' });
		expect(workOf(bad!).failed_at).not.toBeNull();
		// `api` put its own timeout on every request the stand-in held.
		expect(untimed).toEqual([]);
		await settleAll([]);
	});

	it('two works whose PUTs never answer take turns, oldest failure first, and the third goes between them', async () => {
		// The first two works whose PUT is asked never answer it, every time.
		const bad: string[] = [];
		const asked = asking((m, p) => {
			const w = p.match(/^\/me\/library\/(w\d+)$/)?.[1];
			if (!w || m !== 'PUT') return;
			if (!bad.includes(w) && bad.length < 2) bad.push(w);
			return bad.includes(w) ? 'timeout' : undefined;
		});
		const puts = (from: number) => asked.slice(from).filter((a) => a.startsWith('PUT '));
		// Each flush its own moment, later than the one the rating kicks off,
		// so no two failures share a millisecond and the key never decides.
		const at = Date.now() + 60_000;
		rb.afterRating(ALL, 1);
		await rb.flush({ now: at + 1 });
		// The rating's flush ends at the first, the next at the second, each set aside.
		expect(bad).toHaveLength(2);
		expect(puts(0)).toEqual(bad.map((w) => `PUT /me/library/${w}`));
		const [first, second] = bad;
		const [healthy] = WORKS.filter((w) => !bad.includes(w));
		// The one never set aside goes first, then the older failure, which ends it.
		let from = asked.length;
		expect(await rb.flush({ now: at + 2 })).toEqual({ read: 0, unread: 0, works: 1, failed: 1 });
		expect(puts(from)).toEqual([`PUT /me/library/${healthy}`, `PUT /me/library/${first}`]);
		// Now the second is the older failure.
		from = asked.length;
		expect(await rb.flush({ now: at + 3 })).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });
		expect(puts(from)).toEqual([`PUT /me/library/${second}`]);
		from = asked.length;
		await rb.flush({ now: at + 4 });
		expect(puts(from)).toEqual([`PUT /me/library/${first}`]);
		for (const w of bad)
			expect(workOf(w), w).toMatchObject({ sent_at: null, error: 'RANOBE DID NOT ANSWER' });
		expect(workOf(healthy).sent_at).not.toBeNull();
		expect(untimed).toEqual([]);
		await settleAll([]);
	});

	it('an unread whose own DELETE never answers goes after the other unreads on the next flush, and still holds the works', async () => {
		const units = honzuki().slice(-4, -1);
		let bad: string | undefined;
		const asked = asking((m, p) => {
			if (m !== 'DELETE') return;
			bad ??= p;
			return p === bad ? 'timeout' : undefined;
		});
		const { out, mine } = await flushOf(asked, () => {
			markEntries(HONZUKI, units, false, NOW + 84);
			rb.afterReading(HONZUKI);
			rb.afterRating([MUSHOKU, ESTATE], 2);
		});
		expect(bad).toBeDefined();
		const badUnit = decodeURIComponent(bad!.replace('/me/reads/', ''));
		// The first DELETE asked ends the flush: no other unread, no work.
		expect(mine).toEqual([`DELETE ${bad}`]);
		expect(unitOf(badUnit)).toMatchObject({ error: 'RANOBE DID NOT ANSWER' });
		expect(unitOf(badUnit).sent_at).not.toBeNull();
		const failedAt = db
			.prepare(`SELECT failed_at FROM ranobe_units WHERE unit = ?`)
			.get(badUnit) as { failed_at: number | null };
		expect(failedAt.failed_at).not.toBeNull();
		expect(out).toEqual({ read: 0, unread: 0, works: 0, failed: 1 });

		await rb.flush();
		const next = asked.slice(mine.length);
		const deletes = next.filter((a) => a.startsWith('DELETE '));
		// The other two unreads first, then the one that never answers, which ends it again.
		expect(deletes.slice(0, 3)).toHaveLength(3);
		expect(deletes.slice(0, 2)).not.toContain(`DELETE ${bad}`);
		expect(deletes[2]).toBe(`DELETE ${bad}`);
		const gone = unitsOf('w2').filter((u) => u.read_at === null && u.unit !== badUnit);
		expect(gone).toHaveLength(2);
		for (const u of gone) expect(u, u.unit).toMatchObject({ sent_at: null, error: null });
		// Ordering cannot help across steps: the unread still holds every work.
		expect(next.filter((a) => a.includes('/me/library/'))).toEqual([]);
		expect(unitOf(badUnit)).toMatchObject({ error: 'RANOBE DID NOT ANSWER' });
		expect(untimed).toEqual([]);
		await settleAll(units);
	});
});

describe('a link made by hand', () => {
	it('maps the series and sends what was read before it at once, not at the next pass', async () => {
		// As "Ane no Tomodachi" was: read, then linked in the review after the last pass.
		rb.unlinkSeries(ESTATE, NOW, false);
		db.prepare(`DELETE FROM ranobe_units WHERE work = 'w51'`).run();
		db.prepare(`DELETE FROM ranobe_work_units WHERE work = 'w51'`).run();
		const read = (
			db
				.prepare(`SELECT COUNT(*) AS n FROM entries WHERE series_id = ? AND read_at IS NOT NULL`)
				.get(ESTATE) as { n: number }
		).n;
		expect(read).toBeGreaterThan(0);
		calls = [];
		expect(rb.linkWork(ESTATE, 'w51', 'pasted', NOW + 2)).toBe(true);
		await rb.afterLinking(ESTATE, NOW + 2);
		expect(calls.some((c) => c.path === '/works/w51')).toBe(true);
		expect(linkOf(ESTATE)).toMatchObject({ work: 'w51' });
		expect(sentReads().filter((u) => u.startsWith('w51')).length).toBeGreaterThan(0);
	});

	it('maps a link that never was on the next read, and sends with it', async () => {
		db.prepare(`UPDATE ranobe_links SET mapped_at = NULL WHERE series_id = ?`).run(ESTATE);
		db.prepare(`UPDATE entries SET ranobe_unit = NULL WHERE series_id = ?`).run(ESTATE);
		expect(rb.unmapped(ESTATE)).toBe(true);
		rb.afterReading(ESTATE);
		await vi.waitFor(() => expect(rb.unmapped(ESTATE)).toBe(false));
	});
});

describe('rating and favourite', () => {
	it("sets the work's rating with the rev it has, once more on a stale one", async () => {
		rb.afterRating([HONZUKI], 9);
		await rb.flush();
		expect(library.get('w2')).toMatchObject({ rating: 9 });
		const put = calls.find((c) => c.method === 'PUT');
		expect(put?.body).toMatchObject({ rating: 9 });

		// Moved on the site since: the stale rev is retried with the current one.
		library.set('w2', { ...library.get('w2')!, rev: 40 });
		const realGet = fake;
		rb.setRanobeFetch(async (input, init) => {
			// The read answers an older rev than the entry has.
			if ((init?.method ?? 'GET') === 'GET' && String(input).endsWith('/me/library/w2'))
				return json({ work: 'w2', rev: 39 });
			return realGet(input, init);
		});
		rb.afterFavourite([HONZUKI], true);
		await rb.flush();
		rb.setRanobeFetch(fake);
		expect(library.get('w2')).toMatchObject({ favourite: true, rating: 9, rev: 41 });
	});

	// The test above failed now and then with the FAV never sent. Its
	// want came in the millisecond of the rating's send, and `sent_at <
	// wanted_at` read it as sent. One clock tick for the whole test, later than
	// any send before it, makes that every time; a want made while the PUT is
	// out is the same race.
	it('sends a want made in the same millisecond as the last send, or during it', async () => {
		const tick = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
		try {
			rb.afterRating([HONZUKI], 7);
			await rb.flush();
			rb.afterFavourite([HONZUKI], false);
			await rb.flush();
			expect(library.get('w2')).toMatchObject({ rating: 7, favourite: false });

			let once = true;
			rb.setRanobeFetch(async (input, init) => {
				if (init?.method === 'PUT' && once) {
					once = false;
					rb.afterFavourite([HONZUKI], true);
				}
				return fake(input, init);
			});
			rb.afterRating([HONZUKI], 8);
			await rb.flush();
			await rb.flush();
			expect(library.get('w2')).toMatchObject({ rating: 8, favourite: true });
		} finally {
			tick.mockRestore();
			rb.setRanobeFetch(fake);
		}
	});

	it('clears the rating for unrated, and says nothing for a series not linked', async () => {
		rb.afterRating([HONZUKI, KEN], 0);
		await rb.flush();
		expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
		expect(library.get('w2')?.rating).toBeNull();
	});
});

describe('without a token', () => {
	it('does nothing at all', async () => {
		process.env.RANOBE_TOKEN = '';
		expect(await rb.syncRanobe(NOW)).toBeNull();
		rb.afterRating([HONZUKI], 5);
		rb.afterReading(HONZUKI);
		await rb.flush();
		expect(calls).toHaveLength(0);
		process.env.RANOBE_TOKEN = 'rb_test';
	});
});

const { getSetting, setSetting, clearSetting } = await import('$lib/server/settings');
const { saveRanobeToken, removeRanobeToken, ranobeTokenRow } =
	await import('$lib/server/service-tokens');

describe('a token typed in SETTINGS', () => {
	const restore = () => {
		process.env.RANOBE_TOKEN = 'rb_test';
		clearSetting('ranobe_token');
	};

	it('is the one sent with when the environment has none, and the environment’s wins over it', async () => {
		try {
			process.env.RANOBE_TOKEN = '';
			expect(rb.configured()).toBe(false);
			setSetting('ranobe_token', 'plant-ranobe-saved-1234');
			expect(rb.configured()).toBe(true);
			expect(ranobeSeries(HONZUKI)?.facts.tokenFrom).toBe('saved');
			await rb.syncRanobe(NOW);
			expect(calls.length).toBeGreaterThan(0);
			expect(new Set(calls.map((c) => c.auth))).toEqual(
				new Set(['Bearer plant-ranobe-saved-1234'])
			);

			calls = [];
			process.env.RANOBE_TOKEN = 'rb_test';
			expect(ranobeSeries(HONZUKI)?.facts.tokenFrom).toBe('env');
			expect(ranobeTokenRow()).toEqual({ source: 'env', endsIn: 'test' });
			await rb.syncRanobe(NOW);
			expect(calls.length).toBeGreaterThan(0);
			expect(new Set(calls.map((c) => c.auth))).toEqual(new Set(['Bearer rb_test']));
		} finally {
			restore();
		}
	});

	it('SAVE keeps a token Ranobe takes, and nothing Ranobe refuses or never answers', async () => {
		try {
			process.env.RANOBE_TOKEN = '';
			expect(await saveRanobeToken('  ', rb.checkRanobeToken)).toBe('empty');
			expect(calls).toHaveLength(0);

			expect(await saveRanobeToken(' plant-ranobe-good-aaaa ', rb.checkRanobeToken)).toBe('ok');
			expect(getSetting('ranobe_token')).toBe('plant-ranobe-good-aaaa');
			// The check is the typed token's own read, not the one in use.
			expect(calls).toEqual([
				{
					method: 'GET',
					path: '/me/library',
					body: undefined,
					auth: 'Bearer plant-ranobe-good-aaaa'
				}
			]);

			// REPLACE with one Ranobe refuses: the one in use stays.
			for (const bad of ['plant-ranobe-unknown', 'plant-ranobe-no-scope'])
				expect(await saveRanobeToken(bad, rb.checkRanobeToken)).toBe('refused');
			expect(getSetting('ranobe_token')).toBe('plant-ranobe-good-aaaa');

			// Not answering is not a refusal: it throws, and nothing is written.
			down = true;
			await expect(
				saveRanobeToken('plant-ranobe-later-bbbb', rb.checkRanobeToken)
			).rejects.toThrow();
			down = false;
			expect(getSetting('ranobe_token')).toBe('plant-ranobe-good-aaaa');

			removeRanobeToken();
			expect(getSetting('ranobe_token')).toBe('');
			expect(rb.configured()).toBe(false);
		} finally {
			restore();
		}
	});
});

const { Unreachable } = await import('$lib/server/catalogue');

describe('a 429 from Ranobe', () => {
	/** Answers the first `n` asks with a 429 saying `after`, then as Ranobe does. */
	const limited = (after: string, n = 1) => {
		const at: number[] = [];
		rb.setRanobeFetch(async (input, init) => {
			at.push(Date.now() - NOW);
			if (at.length <= n)
				return new Response('', { status: 429, headers: { 'retry-after': after } });
			return fake(input, init);
		});
		return at;
	};
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW }));
	afterEach(() => {
		vi.useRealTimers();
		rb.setRanobeFetch(fake);
	});

	it('waits as long as it says, in seconds or as a date, then asks again', async () => {
		for (const after of ['5', new Date(NOW + 5_000).toUTCString()]) {
			vi.setSystemTime(NOW);
			const at = limited(after);
			const read = rb.api('/works/w2');
			await vi.advanceTimersByTimeAsync(4_999);
			expect(at, after).toEqual([0]);
			await vi.advanceTimersByTimeAsync(1);
			expect(await read, after).toMatchObject({ ref: 'w2' });
			expect(at, after).toEqual([0, 5_000]);
		}
	});

	it('past the cap, or a second time, is Ranobe not answering, at once', async () => {
		const at = limited('3600');
		// Settles with no clock moved: nothing was waited out.
		await expect(rb.api('/works/w2')).rejects.toBeInstanceOf(Unreachable);
		expect(at).toEqual([0]);

		const again = limited('2', 2);
		const read = rb.api('/works/w2');
		const failed = expect(read).rejects.toBeInstanceOf(Unreachable);
		await vi.advanceTimersByTimeAsync(2_000);
		await failed;
		expect(again).toEqual([0, 2_000]);
	});
});
