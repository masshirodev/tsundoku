import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './helpers/hydrated';

/**
 * Keeping one of two copies when a place has to be chosen or left
 * (doc/DUPLICATE-BOOKS.md, "What KEEP hands over"): two series in the review,
 * and DELETE's sheet with another copy here. Its own database and preview,
 * since both delete books.
 */
test.describe.configure({ mode: 'serial', timeout: 120_000 });

const work = mkdtempSync(join(tmpdir(), 'tsundoku-keep-choose-'));
const dbPath = join(work, 'keep.sqlite');
let preview: ChildProcess | null = null;
let base = '';
let world: ReturnType<typeof seed>;

const freePort = () =>
	new Promise<number>((done) => {
		const s = createServer().listen(0, () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => done(port));
		});
	});

function seed() {
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			LIBRARY_ROOT: join(work, 'library'),
			NODE_NO_WARNINGS: '1'
		},
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	try {
		const root = db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).pluck().get();
		const now = Date.UTC(2026, 10, 6, 12, 0);
		db.prepare(`DELETE FROM dupe_pairs`).run();
		const series = (title: string) =>
			Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, in_library, cover_key)
						VALUES (?, ?, 'doujin', 'hentoid', 0, ?, ?, ?, 1, '')`
					)
					.run(root, title, now, now, `hentoid:${title}`).lastInsertRowid
			);
		const book = (seriesId: number, position: number, title: string) =>
			Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, language, added_at, file, bytes,
							page_count, available, source_url, shadowed)
						VALUES (?, ?, 'Book', ?, 'english', ?, '', 0, 3, 1, ?, 0)`
					)
					.run(seriesId, position, title, now, `/book/${title}`).lastInsertRowid
			);
		const pair = (a: number, b: number) => {
			db.prepare(`INSERT INTO dupe_pairs (a, b, bits, rows, found_at) VALUES (?, ?, 0, ?, ?)`).run(
				a,
				b,
				JSON.stringify({ rows: [1, 2, 3].map((n) => ({ a: n, b: n })), sizes: {} }),
				now
			);
			return `${a},${b}`;
		};
		const comets = series('Paper Comets');
		const [, two] = [book(comets, 1, 'Comet One'), book(comets, 2, 'Comet Two')];
		const space = series('Quiet Space');
		const [, second] = [book(space, 1, 'Space One'), book(space, 2, 'Space Two')];
		const tides = series('Slow Tides');
		const [, tide] = [book(tides, 1, 'Tide One'), book(tides, 2, 'Tide Two')];
		const single = series('Tide Two Again');
		const again = book(single, 1, 'Tide Two Again');
		return {
			comets,
			space,
			tides,
			two,
			second,
			tide,
			again,
			both: pair(two, second),
			one: pair(tide, again)
		};
	} finally {
		db.close();
	}
}

const booksOf = (seriesId: number) => {
	const db = new Database(dbPath, { readonly: true });
	try {
		return db
			.prepare(`SELECT id FROM entries WHERE series_id = ? ORDER BY position`)
			.pluck()
			.all(seriesId);
	} finally {
		db.close();
	}
};

/** A long press opens a book's sheet, as a right click does; DELETE is in it. */
async function openBookDelete(page: Page, title: string) {
	await page
		.getByRole('button', { name: new RegExp(title) })
		.first()
		.click({ button: 'right' });
	await page
		.getByRole('dialog', { name: new RegExp(title) })
		.getByRole('button', { name: 'DELETE', exact: true })
		.click();
}

test.beforeAll(async () => {
	world = seed();
	const port = await freePort();
	base = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			LIBRARY_ROOT: join(work, 'library'),
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			TSUNDOKU_ANILIST: 'off',
			BACKUP_DIR: join(work, 'backups')
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(`${base}/duplicates`, { redirect: 'manual' })).status) return;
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

test('DELETE on two copies in two series sends to the review', async ({ page }) => {
	await page.goto(`${base}/series/${world.comets}`);
	await openBookDelete(page, 'Comet Two');
	const row = page.locator('[data-other-copy]');
	await expect(row).toContainText('ANOTHER COPY IS HERE · SPACE TWO');
	await expect(row.getByRole('switch')).toHaveCount(0);
	await row.getByRole('link', { name: 'REVIEW →' }).click();
	await page.waitForURL(/\/duplicates\?pair=/);
});

test('the review asks which series the kept copy stays in, and puts it there', async ({
	page
}, info) => {
	await page.goto(`${base}/duplicates?pair=${encodeURIComponent(world.both)}`);
	await page.locator('.side', { has: page.locator('.letter', { hasText: 'B' }) }).click();
	const homes = page.getByRole('radiogroup', { name: 'B STAYS IN' });
	await expect(homes.getByRole('radio', { name: 'QUIET SPACE · 02' })).toBeChecked();
	await homes.getByRole('radio', { name: 'PAPER COMETS · 02' }).click();
	await expect(page.locator('.carry')).toContainText('PLACE IN PAPER COMETS');
	const wide = page.viewportSize()!;
	await page.setViewportSize({ width: 390, height: 844 });
	// A phone wraps the two series under each other, and nothing runs off the side.
	const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
	expect(await fits()).toBe(true);
	await homes.scrollIntoViewIfNeeded();
	await page.screenshot({ path: info.outputPath('review-phone.png') });
	await page.setViewportSize(wide);
	await page.getByRole('button', { name: 'KEEP B', exact: true }).click();
	await expect(page.locator('.review .band')).toContainText('KEPT B');
	await page.request.get(`${base}/`);
	await expect.poll(() => booksOf(world.comets)).toContain(world.second);
	expect(booksOf(world.comets)).not.toContain(world.two);
	expect(booksOf(world.space)).toHaveLength(1);
});

test('DELETE leaves the place to the other copy, unless switched off', async ({ page }, info) => {
	await page.goto(`${base}/series/${world.tides}`);
	await openBookDelete(page, 'Tide Two');
	const row = page.locator('[data-other-copy]');
	await expect(row).toContainText('ANOTHER COPY IS HERE · TIDE TWO AGAIN');
	await expect(row.getByRole('switch')).toBeChecked();
	const wide = page.viewportSize()!;
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole('button', { name: 'DELETE BOOK', exact: true })).toBeInViewport();
	await page.screenshot({ path: info.outputPath('delete-phone.png') });
	await page.setViewportSize(wide);
	await page.getByRole('button', { name: 'DELETE BOOK', exact: true }).click();
	await expect.poll(() => booksOf(world.tides)).toContain(world.again);
	expect(booksOf(world.tides)).not.toContain(world.tide);
});
