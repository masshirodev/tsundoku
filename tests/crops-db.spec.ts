import { afterEach, describe, expect, it, vi } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';

// Which edition asks, and whether its sharp refuses the measure's chain as the
// web edition's stand-in did before it had `png` and `trim`.
const on = vi.hoisted(() => ({ edition: 'self' as 'self' | 'web' | 'local', refuse: false }));
vi.mock('$lib/server/edition', async (real) => ({
	...(await real<typeof import('$lib/server/edition')>()),
	edition: () => on.edition
}));
vi.mock('sharp', async (real) => {
	const sharp = (await real<{ default: (...a: unknown[]) => unknown }>()).default;
	const refusing = () => {
		const chain: Record<string, unknown> = {};
		for (const call of ['rotate', 'resize', 'png', 'trim']) chain[call] = () => chain;
		chain.toBuffer = async () => {
			throw new Error('sharp.png (image processing) is not in the web edition yet');
		};
		return chain;
	};
	return {
		default: new Proxy(sharp, {
			apply: (target, self, args) => (on.refuse ? refusing() : Reflect.apply(target, self, args))
		})
	};
});

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const { cropsFor, CROPS_CLEARED_KEY, forgetClearedHere } = await import('$lib/server/pages/crops');

const db = getDb();
seedSample(db, Date.UTC(2026, 8, 23));
const entryOf = (title: string) =>
	(
		db
			.prepare(
				`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id WHERE s.title = ? ORDER BY e.position LIMIT 1`
			)
			.get(title) as { id: number }
	).id;
const rows = (id: number) =>
	(db.prepare(`SELECT COUNT(*) AS n FROM page_crops WHERE entry_id = ?`).get(id) as { n: number })
		.n;

describe('page borders, measured on the workstation', () => {
	// Every page is decoded with sharp: 2-3s alone, past vitest's 5s default
	// when it shares the CPU with the whole suite (pre-push runs it all).
	it('finds the sample pages’ paper margin, once per page', { timeout: 30_000 }, async () => {
		const id = entryOf('Hikaru ga Shinda Natsu');
		const crops = (await cropsFor(id, false))!;
		expect(crops.length).toBeGreaterThan(10);
		// The generated page is drawn on paper with a margin all round.
		for (const side of crops[0]) expect(side).toBeGreaterThan(0);
		expect(rows(id)).toBe(crops.length);
		// The second time, nothing is decoded: the same answer from the table.
		const again = await cropsFor(id, false);
		expect(again).toEqual(crops);
	});

	it('is nothing for a hidden chapter while reveal is off', async () => {
		const hidden = (
			db
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 1 LIMIT 1`
				)
				.get() as { id: number }
		).id;
		expect(await cropsFor(hidden, false)).toBeNull();
		expect(rows(hidden)).toBe(0);
	});
});

describe('a border that could not be measured', () => {
	afterEach(() => {
		on.edition = 'self';
		on.refuse = false;
		forgetClearedHere();
	});
	const NO_ROW = [0, 0, 0, 0];
	const anyRow = (entry: number, page: number) =>
		db
			.prepare(
				`INSERT OR REPLACE INTO page_crops (entry_id, page, top, right, bottom, left) VALUES (?, ?, 0, 0, 0, 0)`
			)
			.run(entry, page);
	const cleared = () =>
		db.prepare(`SELECT 1 FROM settings WHERE key = ?`).get(CROPS_CLEARED_KEY) !== undefined;
	const total = () => (db.prepare(`SELECT COUNT(*) AS n FROM page_crops`).get() as { n: number }).n;

	it(
		'is answered as none and kept nowhere, so the next ask measures it',
		{
			timeout: 30_000
		},
		async () => {
			const id = entryOf('Dungeon Meshi');
			db.prepare(`DELETE FROM page_crops WHERE entry_id = ?`).run(id);
			on.refuse = true;
			const none = (await cropsFor(id, false))!;
			expect(none.length).toBeGreaterThan(0);
			for (const inset of none) expect(inset).toEqual(NO_ROW);
			expect(rows(id)).toBe(0);
			on.refuse = false;
			const measured = (await cropsFor(id, false))!;
			expect(rows(id)).toBe(measured.length);
		}
	);

	it(
		'in a tab and on THIS PHONE: what was kept before is forgotten once, and what comes after stays',
		{
			timeout: 30_000
		},
		async () => {
			const id = entryOf('Hikaru ga Shinda Natsu');
			for (const edition of ['web', 'local'] as const) {
				db.prepare(`DELETE FROM settings WHERE key = ?`).run(CROPS_CLEARED_KEY);
				forgetClearedHere();
				on.edition = edition;
				anyRow(entryOf('Dungeon Meshi'), 0);
				await cropsFor(id, false);
				expect(cleared(), edition).toBe(true);
				// Gone with every other row kept before, and this chapter measured anew.
				expect(total(), edition).toBe(rows(id));
				const first = (await cropsFor(id, false))!;
				for (const side of first[0]) expect(side).toBeGreaterThan(0);
				// Kept since: a new server (the key read again) forgets nothing more.
				anyRow(entryOf('Dungeon Meshi'), 0);
				forgetClearedHere();
				await cropsFor(id, false);
				expect(total(), edition).toBe(rows(id) + 1);
			}
		}
	);

	it('on a computer nothing is forgotten', async () => {
		db.prepare(`DELETE FROM settings WHERE key = ?`).run(CROPS_CLEARED_KEY);
		forgetClearedHere();
		anyRow(entryOf('Dungeon Meshi'), 0);
		await cropsFor(entryOf('Hikaru ga Shinda Natsu'), false);
		expect(cleared()).toBe(false);
		expect(rows(entryOf('Dungeon Meshi'))).toBeGreaterThan(0);
	});
});
