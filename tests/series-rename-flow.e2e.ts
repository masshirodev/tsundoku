import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { DETAILS_FOLDS } from './helpers/details-folds';

/**
 * The FILE row on a real case (doc/SERIES.md, "FILE"): a novel grouped from
 * thirteen EPUBs, whose row read `13 EPUB · 6.8 MB` a word a line beside
 * UNGROUP, HIDE and DELETE. It is measured at 390 and at the 440 panel, on a
 * seeded database of its own, against its own preview on a port the OS hands
 * out. The grouped series is written as rows, the shape the GROUP sheet leaves
 * (books-flow walks that sheet). RENAME, which this row had, is the edit page's
 * title: tests/series-edit-flow.e2e.ts.
 */
test.describe.configure({ mode: 'serial' });

const TITLE = 'Lantern Keeper';
const work = mkdtempSync(
	join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-rename-')
);
const dbPath = join(work, 'rename.sqlite');
let preview: ChildProcess | null = null;
let BASE = '';
let id = 0;

function freePort(): Promise<number> {
	return new Promise((ok) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const port = (s.address() as AddressInfo).port;
			s.close(() => ok(port));
		});
	});
}

/** The sample library, then a novel of thirteen volumes, as GROUP leaves one. */
function seed(): number {
	rmSync(dbPath, { force: true });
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
		const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.UTC(2026, 10, 4, 12, 0);
		const series = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, in_library, cover_key, path)
					VALUES (?, ?, 'novel', 'epub', 40, ?, ?, 1, '', 'Light novels')`
				)
				.run(root, TITLE, now, now).lastInsertRowid
		);
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, bytes, page_count, available, locator, volume)
			VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
		);
		let position = 0;
		for (let v = 1; v <= 13; v++)
			for (let c = 1; c <= 2; c++) {
				position += 1;
				// Two chapters a volume, 6.8 MB in all, as the real case read.
				put.run(
					series,
					position,
					`Chapter ${position}`,
					now,
					`Lantern Keeper Vol ${v}.epub`,
					c === 1 ? 523_000 : 0,
					`OEBPS/ch${c}.xhtml`,
					`Volume ${v}`
				);
			}
		return series;
	} finally {
		db.close();
	}
}

id = seed();

test.beforeAll(async () => {
	// The hook seeds thirteen volumes and waits up to 60 s for its own preview:
	// 2.0 s alone at this commit, past the default 30 s once the box is loaded
	//. In a hook, test.setTimeout sets the hook's own budget
	// (Playwright's test.d.ts, "Changing timeout for a beforeAll").
	test.setTimeout(120_000);
	const port = await freePort();
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...process.env,
			DATABASE_PATH: dbPath,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			LIBRARY_ROOT: join(work, 'library'),
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			BACKUP_DIR: join(work, 'backups'),
			TSUNDOKU_ANILIST: 'off'
		},
		stdio: 'ignore'
	});
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(BASE, { redirect: 'manual' })).status) return;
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

/**
 * DETAILS folds FILE on a phone and a TV: open it the way the user
 * does, by its line, and wait for the answer, which comes once the page runs.
 */
async function openDetails(page: Page) {
	const line = page.locator('[data-row="details"]');
	// Whether DETAILS folds rows here is SeriesPanel.svelte's media query (a
	// phone's width, or a TV), known before the panel draws; the query lives
	// once, in tests/helpers/details-folds.ts. Read once with `isVisible()`, a
	// line not drawn yet reads as "no fold", and FILE stays folded away
	// (series-layout's copy: 2 runs of 20 on a loaded phone and TV).
	const folds = await page.evaluate((query) => matchMedia(query).matches, DETAILS_FOLDS);
	if (!folds) return;
	await expect(line).toBeVisible();
	await expect(async () => {
		if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click();
		await expect(line).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
	}).toPass();
}

const fileRow = (page: Page) => page.locator('.file-row');
for (const at of [
	{ width: 390, height: 844, row: 390 },
	{ width: 1280, height: 800, row: 440 }
]) {
	test(`the thirteen volumes' FILE row keeps its text whole at ${at.row} px`, async ({ page }) => {
		await page.setViewportSize({ width: at.width, height: at.height });
		await page.goto(`${BASE}/series/${id}`);
		await openDetails(page);
		const row = fileRow(page);
		await expect(row.locator('.file-meta')).toHaveText('13 EPUB · 6.8 MB');
		await row.scrollIntoViewIfNeeded();
		const box = (await row.boundingBox())!;
		const text = (await row.locator('.file').boundingBox())!;
		const cells = await row
			.locator('.cells .edit')
			.evaluateAll((ns) => ns.map((n) => [n.textContent?.trim(), n.getBoundingClientRect().width]));
		expect(cells.map((c) => c[0])).toEqual(['UNGROUP', 'HIDE', 'DELETE']);
		expect(box.width).toBeGreaterThanOrEqual(at.row - 1);
		expect(box.width).toBeLessThanOrEqual(at.row);
		// Wider than its cells, and one line, not a word a line.
		expect(text.width).toBeGreaterThan(Math.max(...cells.map((c) => Number(c[1]))));
		const lines = await row
			.locator('.file-meta')
			.evaluate((n) => n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).fontSize));
		expect(lines).toBeLessThan(1.8);
	});
}
