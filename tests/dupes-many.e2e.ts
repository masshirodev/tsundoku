import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import sharp from 'sharp';
import { type Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './helpers/hydrated';

/**
 * Many duplicates settled together (doc/DUPLICATE-BOOKS.md, "Many at once"), on a
 * library and a preview of its own, because it sends real files to the trash.
 * Serial: each case goes on from the one before. Every device runs it, each with
 * a library of its own.
 */
test.describe.configure({ mode: 'serial' });

const work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-many-'));
const dbPath = join(work, 'many.sqlite');
const library = join(work, 'library');
let preview: ChildProcess | null = null;
let BASE = '';

function freePort(): Promise<number> {
	return new Promise((ok) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const port = (s.address() as AddressInfo).port;
			s.close(() => ok(port));
		});
	});
}

/** 11 pairs in one language, 12 with one not known, and one of three copies. */
async function seedWorld() {
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, LIBRARY_ROOT: library, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const page = async (n: number) =>
		sharp({ create: { width: 500, height: 725, channels: 3, background: '#f4f4f0' } })
			.composite([
				{
					input: Buffer.from(
						`<svg width="500" height="725"><text x="60" y="190" font-size="54">Page ${n}</text></svg>`
					)
				}
			])
			.jpeg()
			.toBuffer();
	const pages = await Promise.all([1, 2, 3].map(page));
	const db = new Database(dbPath);
	try {
		const root = db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).pluck().get() as number;
		const now = Date.UTC(2026, 10, 6, 12, 0);
		db.prepare(`DELETE FROM dupe_pairs`).run();
		const book = (title: string, o: { language: string; rating?: number }) => {
			const dir = join(library, 'many', title);
			mkdirSync(dir, { recursive: true });
			pages.forEach((p, i) => writeFileSync(join(dir, `${i + 1}.jpg`), p));
			const s = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, source, hue, path, added_at, indexed_at, origin_key, in_library, cover_key, rating)
						VALUES (?, ?, 'doujin', 'hentoid', 0, ?, ?, ?, ?, 1, '', ?)`
					)
					.run(root, title, join(library, 'many'), now, now, `hentoid:${title}`, o.rating ?? 0)
					.lastInsertRowid
			);
			if (o.language) {
				db.prepare(
					`INSERT INTO tags (namespace, value) VALUES ('language', ?) ON CONFLICT DO NOTHING`
				).run(o.language);
				db.prepare(
					`INSERT INTO series_tags (series_id, tag_id) SELECT ?, id FROM tags WHERE namespace = 'language' AND value = ?`
				).run(s, o.language);
			}
			return Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, language, added_at, file, bytes, page_count, available)
						VALUES (?, 1, 'Book', '', ?, ?, ?, 40000000, 3, 1)`
					)
					.run(s, o.language, now, title).lastInsertRowid
			);
		};
		const pair = (a: number, b: number, matched = 3) =>
			db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 1, ?, ?)`).run(
				a,
				b,
				JSON.stringify({
					rows: [1, 2, 3].flatMap((n): { a: number | null; b: number | null }[] =>
						n <= matched
							? [{ a: n, b: n }]
							: [
									{ a: n, b: null },
									{ a: null, b: n }
								]
					),
					sizes: { [a]: [1600, 2318], [b]: [1200, 1739] }
				}),
				now
			);
		const two = (n: number) => String(n).padStart(2, '0');
		for (let i = 1; i <= 11; i++)
			pair(
				book(`Same ${two(i)}`, { language: 'english' }),
				book(`Same ${two(i)} copy`, { language: 'english', rating: i === 1 ? 4 : 0 }),
				i === 1 ? 2 : 3
			);
		for (let i = 1; i <= 12; i++)
			pair(
				book(`Quiet ${two(i)}`, { language: 'english' }),
				book(`Quiet ${two(i)} copy`, { language: '' })
			);
		const [x, y, z] = ['Three', 'Three b', 'Three c'].map((t) => book(t, { language: 'english' }));
		pair(x, y);
		pair(x, z);
		pair(y, z);
	} finally {
		db.close();
	}
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	await seedWorld();
	const port = await freePort();
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			LIBRARY_ROOT: library,
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			TSUNDOKU_ANILIST: 'off',
			BACKUP_DIR: join(work, 'backups')
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(`${BASE}/duplicates`, { redirect: 'manual' })).status) return;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	throw new Error('the preview never answered');
});

test.afterAll(() => {
	preview?.kill();
	rmSync(work, { recursive: true, force: true });
});

const read = <T>(sql: string): T => {
	const db = new Database(dbPath, { readonly: true });
	try {
		return db.prepare(sql).pluck().get() as T;
	} finally {
		db.close();
	}
};
const row = (page: Page, title: string) =>
	page.locator('.row', { has: page.locator('.n', { hasText: new RegExp(`^${title}$`) }) });
const box = (page: Page, title: string) => row(page, title).getByRole('checkbox');
/** The bar at the foot, or the panel beside the list on a TV. */
const settle = (page: Page) => page.locator('.settle, aside.rail').filter({ visible: true });
/** How many are ticked, as the button and the count say it. */
async function ticked(page: Page, books: number, copies?: number) {
	await expect(settle(page).locator('.ink').first()).toHaveText(new RegExp(`^SETTLE ${books}…?$`));
	if (copies) await expect(settle(page)).toContainText(`${copies} COPIES GO`);
}
/** A row's cell: on the row, behind the phone's CHANGE, or behind a TV's held OK. */
async function cell(page: Page, title: string, name: string) {
	const change = row(page, title).getByRole('button', { name: 'CHANGE', exact: true });
	const own = row(page, title).getByRole('button', { name });
	await expect(box(page, title)).toBeVisible();
	if (await own.isVisible()) return own.click();
	if (await change.isVisible()) await change.click();
	else await box(page, title).dispatchEvent('contextmenu');
	await page.getByRole('dialog').getByRole('button', { name }).click();
}
const waiting = `SELECT COUNT(*) FROM dupe_decisions WHERE applied_at IS NULL`;

test('REVIEW → opens the list, its known rows ticked and nothing else', async ({ page }) => {
	await page.goto(`${BASE}/`);
	await page.getByRole('link', { name: 'REVIEW →' }).click();
	await page.waitForURL(/\/duplicates\/many$/);
	await expect(page.locator('.counter')).toHaveText('24 BOOKS');
	// The least alike comes first.
	await expect(page.locator('.row').first()).toContainText('2 OF 3 PAGES MATCH');
	await expect(box(page, 'Same 01')).toHaveAttribute('aria-checked', 'true');
	await expect(row(page, 'Same 01')).toContainText('1600 × 2318 OVER 1200 × 1739');
	await expect(row(page, 'Same 01')).toContainText('TAKES OVER · RATING 4');
	await ticked(page, 12, 13);
	await page.getByRole('button', { name: /NOT KNOWN/ }).click();
	await expect(box(page, 'Quiet 01')).toHaveAttribute('aria-checked', 'false');
	await ticked(page, 12);
});

test('a row is left out by a press anywhere on it, and the other copy can stay', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	// The tick's button lies over the whole row, so a press on the words is its own:
	// what Playwright calls covered is the point. Twice more, now that it has the focus.
	const words = row(page, 'Same 02').locator('.n').first();
	for (const state of ['false', 'true', 'false']) {
		await words.click({ force: true });
		await expect(box(page, 'Same 02')).toHaveAttribute('aria-checked', state);
	}
	await expect(row(page, 'Same 02')).toContainText('LEFT OUT · STAYS IN THE REVIEW');
	await expect(row(page, 'Same 02')).toContainText('WOULD GO');
	await ticked(page, 11);
	await cell(page, 'Same 03', 'KEEP THE OTHER');
	await expect(row(page, 'Same 03').locator('.cp').first()).toContainText('Same 03 copy');
	await expect(row(page, 'Same 03')).toContainText('TSUNDOKU PICKED THE OTHER: SHARPER');
	await cell(page, 'Same 03', 'BACK TO THE PICK');
	await expect(row(page, 'Same 03')).toContainText('1600 × 2318 OVER 1200 × 1739');
});

test('three copies: one answer for all of them', async ({ page }) => {
	await page.goto(`${BASE}/duplicates/many`);
	await cell(page, 'Three', 'CHOOSE WHICH STAYS');
	await expect(page.getByText('WHICH OF THE 3 STAYS?')).toBeVisible();
	await page.getByRole('radio', { name: /Three b/ }).click();
	await expect(row(page, 'Three').locator('.cp').first()).toContainText('Three b');
	await ticked(page, 12, 13);
});

test('COMPARE changes the row alone, and the list comes back to it with every choice', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	await box(page, 'Same 05').click();
	await cell(page, 'Same 09', 'COMPARE →');
	await page.waitForURL(/\/duplicates\?pair=/);
	await expect(page.locator('.counter')).toHaveText('1 ROW');
	await expect(page.locator('.actions button')).toHaveCount(2);
	await page.getByRole('button', { name: 'LEAVE IT OUT' }).click();
	await page.waitForURL(/\/duplicates\/many$/);
	await expect(row(page, 'Same 09')).toContainText('LEFT OUT');
	await expect(row(page, 'Same 05')).toContainText('LEFT OUT');
	await expect(box(page, 'Same 09')).toBeFocused();
	expect(read<number>(waiting)).toBe(0);
});

test('unknown languages: the pages of both, ticked ten at a time, less one left out', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	await page.getByRole('button', { name: /NOT KNOWN/ }).click();
	const first = page.locator('.row').first();
	await expect(first.locator('.pgx img')).toHaveCount(2);
	await expect(first).toContainText('LANGUAGE NOT KNOWN');
	await cell(page, 'Quiet 02', 'LEAVE OUT');
	// Looked at to the foot of the ten, so every page has been on the screen.
	for (let i = 0; i < 10; i++) await page.locator('.row').nth(i).scrollIntoViewIfNeeded();
	const run = page.getByRole('main').locator('.run').first();
	await expect(run).toContainText('ROWS 1–10 · 1 LEFT OUT');
	await run.getByRole('button', { name: 'TICK THE 9', exact: true }).click();
	await ticked(page, 21);
	await expect(run.getByRole('button', { name: 'UNTICK THE 9' })).toBeVisible();
	// The question says how many of them had a language not known, and shows them.
	await settle(page)
		.getByRole('button', { name: /^SETTLE 21/ })
		.click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toContainText('SETTLE 21 BOOKS?');
	await expect(sheet).toContainText('9 OF THE 21 HAVE A LANGUAGE NOT KNOWN');
	await expect(sheet).toContainText('THEIR FILES MOVE TO THE TRASH FOLDER');
	await sheet.getByRole('button', { name: 'SHOW THE 9' }).click();
	await expect(page.locator('.row')).toHaveCount(9);
	// A TV unticks a row at a time.
	const all = settle(page).getByRole('button', { name: 'UNTICK ALL' });
	if (await all.isVisible()) {
		await all.click();
		await expect(settle(page)).toContainText('NOTHING TICKED');
	}
	expect(read<number>(waiting)).toBe(0);
});

test('SETTLE waits for its UNDO, going to the review and back, and one UNDO takes all back', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	await settle(page)
		.getByRole('button', { name: /^SETTLE 12/ })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'SETTLE 12' }).click();
	await expect(page.getByText('12 BOOKS SETTLED · 13 COPIES WAIT TO GO')).toBeVisible();
	await expect(page.locator('.counter')).toHaveText('12 BOOKS');
	expect(read<number>(waiting)).toBe(13);

	// The review is still inside: the batch waits, and says so there.
	await page.getByRole('link', { name: /ONE AT A TIME/ }).click();
	await page.waitForURL(/\/duplicates$/);
	await expect(page.getByText('12 BOOKS SETTLED · 13 COPIES WAIT TO GO')).toBeVisible();
	await page.getByRole('link', { name: 'MANY AT ONCE →', exact: true }).click();
	await page.waitForURL(/\/duplicates\/many$/);
	// Resting the pointer on the way out must not end the UNDO.
	await page.locator('a.back').hover();
	await page.waitForTimeout(400);
	expect(read<number>(waiting)).toBe(13);

	await page.getByRole('button', { name: 'UNDO', exact: true }).click();
	await expect(page.locator('.counter')).toHaveText('24 BOOKS');
	expect(read<number>(waiting)).toBe(0);
});

test('UNDO after another tab took the batch back and settled again says so, and undoes nothing', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	await settle(page)
		.getByRole('button', { name: /^SETTLE 12/ })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'SETTLE 12' }).click();
	await expect(page.getByText('12 BOOKS SETTLED · 13 COPIES WAIT TO GO')).toBeVisible();
	const first = {
		batch: read<number>(`SELECT batch FROM dupe_decisions WHERE applied_at IS NULL`),
		at: read<number>(`SELECT at FROM dupe_decisions WHERE applied_at IS NULL`)
	};

	// Another tab: its UNDO, then the same rows settled again, under the same number.
	const rows = (() => {
		const db = new Database(dbPath, { readonly: true });
		try {
			const kept = db
				.prepare(`SELECT pair, keep FROM dupe_decisions WHERE applied_at IS NULL`)
				.all() as { pair: string; keep: number }[];
			const goes = new Map<number, number[]>();
			for (const k of kept)
				goes.set(k.keep, [
					...(goes.get(k.keep) ?? []),
					...k.pair
						.split(',')
						.map(Number)
						.filter((id) => id !== k.keep)
				]);
			return [...goes].map(([stay, go]) => ({ stay, goes: go }));
		} finally {
			db.close();
		}
	})();
	const back = await page.request.post(`${BASE}/api/dupes`, {
		data: { undoMany: first.batch, at: first.at }
	});
	expect(await back.json()).toEqual({ undone: true });
	const again = await page.request.post(`${BASE}/api/dupes`, { data: { many: rows } });
	expect(((await again.json()) as { batch: number }).batch).toBe(first.batch);
	expect(read<number>(waiting)).toBe(13);
	expect(read<number>(`SELECT at FROM dupe_decisions WHERE applied_at IS NULL`)).not.toBe(first.at);

	// This tab's band still names the first batch: refused, and the second waits.
	await page.getByRole('button', { name: 'UNDO', exact: true }).click();
	await expect(page.locator('.alert')).toHaveText('LINKED OR DECIDED AGAIN SINCE · NOTHING UNDONE');
	expect(read<number>(waiting)).toBe(13);
	await expect(page.locator('.counter')).toHaveText('12 BOOKS');

	// The band now names the second batch, and its UNDO takes it back.
	await page.getByRole('button', { name: 'UNDO', exact: true }).click();
	await expect(page.locator('.counter')).toHaveText('24 BOOKS');
	expect(read<number>(waiting)).toBe(0);
});

test('the one-pair review’s UNDO after another tab took the decision back and decided again says so, and undoes nothing', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates`);
	// KEEP BOTH: offered whichever pair comes first, and it moves no file.
	await page.getByRole('button', { name: 'KEEP BOTH', exact: true }).click();
	await expect(page.locator('.review .band[role="status"]')).toContainText('KEPT BOTH');
	const decided = `SELECT pair FROM dupe_decisions WHERE applied_at IS NULL`;
	const at = `SELECT at FROM dupe_decisions WHERE applied_at IS NULL`;
	const first = {
		pair: read<string>(decided),
		at: read<number>(at)
	};

	// Another tab: its UNDO, then the same pair decided again, under the same key.
	const back = await page.request.post(`${BASE}/api/dupes`, {
		data: { undo: first.pair, at: first.at }
	});
	expect(await back.json()).toEqual({ undone: true });
	const again = await page.request.post(`${BASE}/api/dupes`, {
		data: { pair: first.pair, decision: 'both' }
	});
	expect(again.ok()).toBe(true);
	const second = read<number>(at);
	expect(second).not.toBe(first.at);

	// This tab's band still names the first: refused, and it keeps its UNDO.
	await page.getByRole('button', { name: 'UNDO', exact: true }).click();
	await expect(page.locator('.review .band[role="alert"]')).toHaveText(
		'LINKED OR DECIDED AGAIN SINCE · NOTHING UNDONE'
	);
	await expect(page.getByRole('button', { name: 'UNDO', exact: true })).toBeVisible();
	expect([read<string>(decided), read<number>(at)]).toEqual([first.pair, second]);

	// The other tab's own UNDO, so the cases after start from nothing waiting.
	await page.request.post(`${BASE}/api/dupes`, { data: { undo: first.pair, at: second } });
	expect(read<number>(waiting)).toBe(0);
});

test('leaving moves the files, hands over what the reader did, and says so once', async ({
	page
}) => {
	await page.goto(`${BASE}/duplicates/many`);
	await settle(page)
		.getByRole('button', { name: /^SETTLE 12/ })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'SETTLE 12' }).click();
	await expect(page.getByText('12 BOOKS SETTLED')).toBeVisible();
	expect(existsSync(join(library, 'many', 'Same 01 copy'))).toBe(true);
	await page.getByRole('link', { name: '← LIBRARY' }).click();
	await page.waitForURL(/\/$/);
	await expect(page.getByText('13 DUPLICATES WENT TO THE TRASH')).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText('12 BOOKS KEEP ONE COPY')).toBeVisible();
	expect(existsSync(join(library, 'many', 'Same 01 copy'))).toBe(false);
	expect(existsSync(join(library, 'many', 'Same 01'))).toBe(true);
	expect(read<number>(`SELECT rating FROM series WHERE title = 'Same 01'`)).toBe(4);
	await page.getByRole('button', { name: 'Dismiss this band' }).click();
	await page.reload();
	await expect(page.getByText('POSSIBLE DUPLICATE')).toBeVisible();
	await expect(page.getByText('WENT TO THE TRASH')).toHaveCount(0);
});

test('a move the disk refuses is a page of its own, and TRY AGAIN finishes it', async ({
	page
}) => {
	const many = join(library, 'many');
	await page.goto(`${BASE}/duplicates/many`);
	await box(page, 'Quiet 01').click();
	await settle(page)
		.getByRole('button', { name: /^SETTLE 1/ })
		.click();
	await page.getByRole('dialog').getByRole('button', { name: 'SETTLE 1', exact: true }).click();
	await expect(page.getByText('1 BOOK SETTLED · 1 COPY WAITS TO GO')).toBeVisible();
	chmodSync(many, 0o500);
	try {
		await page.getByRole('button', { name: 'MOVE THEM NOW' }).click();
		await expect(page.getByText('00 — SETTLED, NOT ALL OF IT')).toBeVisible({ timeout: 20_000 });
		await expect(page.getByText('02 — STILL WAITING')).toBeVisible();
	} finally {
		chmodSync(many, 0o755);
	}
	await page.getByRole('button', { name: 'TRY IT AGAIN' }).click();
	await expect(page.getByText('1 DUPLICATE WENT TO THE TRASH')).toBeVisible({ timeout: 20_000 });
	expect(existsSync(join(many, 'Quiet 01 copy'))).toBe(false);
});
