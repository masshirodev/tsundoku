import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { startPreview } from './highlights-preview';

/**
 * Cells and closed blocks (doc/design/README.md, "Cell" and the house rule
 * "Close every block"), read in the browser on the four devices: a link that
 * acts is a cell with the house's hairline and hit height, never bare text,
 * and a block set inside the page's padding has four 1px sides with exactly
 * one 1px line between two of its rows.
 *
 * Every number is read off what the browser drew: the borders from
 * getComputedStyle, the colour against `--line-1` resolved on the element
 * itself, the heights against `--hit-min` as that device resolves it, and
 * "one line between rows" from the two rows' rects, since a border width
 * alone passes on a doubled line. It runs in the four device projects
 * because a cell's fit (the library's HISTORY beside 01 — CONTINUE at
 * 360px, above all) is a per-device question. The cases on screens the
 * shared seed cannot reach bring their own: an OPDS server's page is the
 * browse world's server 900, and GET STARTED's first day and the highlights
 * page come from a seeded database and a preview of their own, on the
 * desktop alone.
 */

type Sides = { top: string; right: string; bottom: string; left: string };
type Read = {
	rect: { top: number; right: number; bottom: number; left: number; height: number };
	width: Sides;
	color: Sides;
	line1: string;
	hit: number;
};

/** An element's box, its four borders, and the tokens as they resolve on it. */
const read = (el: Locator): Promise<Read> =>
	el.evaluate((n) => {
		const cs = getComputedStyle(n);
		// The token resolved on this element, as a colour the border can be compared with.
		const probe = document.createElement('i');
		probe.style.color = 'var(--line-1)';
		n.appendChild(probe);
		const line1 = getComputedStyle(probe).color;
		probe.remove();
		const hitProbe = document.createElement('i');
		hitProbe.style.cssText = 'position:absolute;display:block;height:var(--hit-min)';
		n.appendChild(hitProbe);
		const hit = hitProbe.getBoundingClientRect().height;
		hitProbe.remove();
		const r = n.getBoundingClientRect();
		const side = (s: string) => cs.getPropertyValue(`border-${s}-width`);
		const col = (s: string) => cs.getPropertyValue(`border-${s}-color`);
		return {
			rect: { top: r.top, right: r.right, bottom: r.bottom, left: r.left, height: r.height },
			width: { top: side('top'), right: side('right'), bottom: side('bottom'), left: side('left') },
			color: { top: col('top'), right: col('right'), bottom: col('bottom'), left: col('left') },
			line1,
			hit
		};
	});

const near = (a: number, b: number, what: string) =>
	expect(Math.abs(a - b), `${what}: ${a} against ${b}`).toBeLessThan(0.05);

/** A cell standing alone: four 1px sides in --line-1, at least --hit-min tall. */
function standsAlone(r: Read) {
	expect(r.width).toEqual({ top: '1px', right: '1px', bottom: '1px', left: '1px' });
	expect(r.color).toEqual({ top: r.line1, right: r.line1, bottom: r.line1, left: r.line1 });
	expect(r.rect.height).toBeGreaterThanOrEqual(r.hit);
}

/** A cell in a ruled row: its dividing side alone, in --line-1, at least --hit-min tall. */
function dividesRow(r: Read) {
	expect(r.width).toEqual({ top: '0px', right: '0px', bottom: '0px', left: '1px' });
	expect(r.color.left).toBe(r.line1);
	expect(r.rect.height).toBeGreaterThanOrEqual(r.hit);
}

/** The CONTINUE label's height, measured on each device with the cell in it and without. */
const CONTINUE_LABEL = 45.59;

const history = (page: Page) => page.getByRole('link', { name: /OPEN · HISTORY →/ });

test.describe('the library’s OPEN · HISTORY → is the CONTINUE label’s end cell', () => {
	test('it fills the label rule to rule and out to the edge, and the label keeps its height', async ({
		page
	}) => {
		await page.goto('/');
		const cell = history(page);
		const label = page.locator('.cont-section > .label');
		const c = await read(cell);
		const l = await read(label);
		dividesRow(c);
		near(l.rect.height, CONTINUE_LABEL, 'the label');
		near(c.rect.top, l.rect.top, 'the cell’s top');
		near(c.rect.bottom, l.rect.bottom, 'the cell’s bottom');
		near(c.rect.right, l.rect.right, 'the cell’s right');
		// What closes it: the rule the block above draws at the label's top edge,
		// and the CONTINUE rows' own rule at its bottom one.
		const above = await read(
			page.locator('.cont-section').locator('xpath=preceding-sibling::*[1]')
		);
		expect(above.width.bottom).toBe('1px');
		expect(above.color.bottom).toBe(above.line1);
		near(above.rect.bottom, l.rect.top, 'the rule above');
		const rows = await read(page.locator('.cont-section > .cont'));
		expect(rows.width.top).toBe('1px');
		near(rows.rect.top, l.rect.bottom, 'the rows’ rule');

		await cell.click();
		await expect(page).toHaveURL(/\/history$/);
	});

	test.describe('at 360px', () => {
		test.use({ viewport: { width: 360, height: 760 } });

		test('a four-digit count fits on one line beside 01 — CONTINUE, without touching it', async ({
			page
		}, info) => {
			test.skip(info.project.name !== 'phone', 'the narrowest phone is the phone project’s');
			await page.goto('/');
			const cell = history(page);
			// The longest real count, set in the cell the server drew.
			await cell.evaluate((a) => (a.textContent = '1,284 OPEN · HISTORY →'));
			const fit = await cell.evaluate((a) => {
				const left = a.closest('.label')!.firstElementChild!;
				const range = document.createRange();
				range.selectNodeContents(left);
				const text = range.getBoundingClientRect();
				const words = document.createRange();
				words.selectNodeContents(a);
				return {
					textRight: text.right,
					textLines: range.getClientRects().length,
					cellLeft: a.getBoundingClientRect().left,
					cellLines: words.getClientRects().length
				};
			});
			expect(fit.textLines).toBe(1);
			expect(fit.cellLines).toBe(1);
			expect(fit.textRight).toBeLessThan(fit.cellLeft);
			const l = await read(page.locator('.cont-section > .label'));
			near(l.rect.height, CONTINUE_LABEL, 'the label at 360px');
		});
	});
});

test('IMPORT A BACKUP’s PAIR A PHONE · SETTINGS › 08 — DEVICES → is a cell of its own', async ({
	page
}, info) => {
	test.skip(info.project.name === 'phone', 'the phone draws the board without its two boxes');
	await page.goto('/import');
	const cell = page.getByRole('link', { name: /PAIR A PHONE · SETTINGS › 08 — DEVICES →/ });
	standsAlone(await read(cell));
	await expect(cell).toHaveAttribute('href', '/settings#s-devices');
});

test.describe('an OPDS server’s page', () => {
	test.use({ baseURL: `http://localhost:${process.env.PLAYWRIGHT_BROWSE_PORT ?? '4194'}` });

	test('a section’s ALL → is a cell standing on the label’s rule, and the label keeps its height', async ({
		page
	}) => {
		await page.goto('/browse/server/900');
		const label = page
			.locator('.screen > .label')
			.filter({ has: page.locator('a') })
			.first();
		const cell = label.getByRole('link', { name: /ALL →/ });
		const c = await read(cell);
		const l = await read(label);
		standsAlone(c);
		// Its bottom side lies on the label's own rule: one line, not two.
		near(c.rect.bottom, l.rect.bottom, 'the cell on the rule');
		near(c.rect.right, l.rect.right, 'the cell at the rule’s end');
		near(l.rect.height, 18 + 15.6 + 12 + 1, 'the label');
	});
});

/**
 * GET STARTED's first day and the highlights page, which the shared seed
 * cannot draw: an empty library whose steps are all skipped, two engine
 * sources, a quote and a clip kept, on a preview of its own (as
 * tests/highlights-frame.e2e.ts serves one).
 */
test.describe('screens of a world of its own', () => {
	const scratch = join(tmpdir(), `tsundoku-e2e-closed-blocks-${process.pid}`);
	const dbPath = join(scratch, 'library.sqlite');
	let server: ChildProcess | null = null;
	let base = '';
	/** A clip kept with a copy, so the highlights page offers SAVE CLIP. */
	let clipId = 0;

	test.describe.configure({ mode: 'serial' });

	test.beforeAll(async () => {
		if (test.info().project.name !== 'desktop') return;
		test.setTimeout(90_000);
		const port = await new Promise<number>((resolve, reject) => {
			const probe = createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => resolve(port));
			});
		});
		base = `http://localhost:${port}`;
		rmSync(scratch, { recursive: true, force: true });
		mkdirSync(scratch, { recursive: true });
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		const db = new Database(dbPath);
		try {
			db.prepare(`UPDATE series SET in_library = 0`).run();
			db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('start_skipped', ?)`).run(
				JSON.stringify(['repo', 'ext', 'library', 'phone', 'find', 'add', 'download'])
			);
			for (const [id, pkg, name] of [
				['100', 'e2e.first', 'First Source'],
				['200', 'e2e.second', 'Second Source']
			]) {
				db.prepare(
					`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
					VALUES (?, ?, 'manga', 1, '1.0', '1.4', ?, 0, 0, '')`
				).run(pkg, name, pkg.padEnd(64, '0'));
				db.prepare(
					`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
				).run(id, pkg, name);
			}
			db.prepare(
				`INSERT INTO highlights (kind, series_id, entry_id, number, block, block_offset, page, clip_in,
					clip_out, series_title, series_kind, entry_label, quote, paragraph, context, colour, note, made_at)
				VALUES ('quote', NULL, NULL, 3, 3, 0, NULL, NULL, NULL, 'Lantern Street', 'novel', 'Ch. 3',
					'A line kept', 'A line kept, in its paragraph.', '', NULL, '', ?)`
			).run(Date.now());
			clipId = Number(
				db
					.prepare(
						`INSERT INTO highlights (kind, series_id, entry_id, number, block, block_offset, page, clip_in,
							clip_out, series_title, series_kind, entry_label, quote, paragraph, context, colour, note,
							made_at, copy_path)
						VALUES ('clip', NULL, NULL, 7, NULL, 0, NULL, 724, 816, 'Harbour Lights', 'anime', 'Ep. 7',
							'', '', '', NULL, '', ?, 'clips/kept.mkv')`
					)
					.run(Date.now() - 60_000).lastInsertRowid
			);
		} finally {
			db.close();
		}
		server = await startPreview(
			() =>
				spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
					env: {
						...process.env,
						DATABASE_PATH: dbPath,
						TSUNDOKU_TOKEN: E2E_TOKEN,
						TSUNDOKU_ANILIST: 'off',
						// Configured, so the first day lists the engine's sources; nothing here asks it.
						ENGINE_URL: 'http://127.0.0.1:9',
						ENGINE_TOKEN: 'e2e-engine-token',
						LIBRARY_ROOT: join(scratch, 'library'),
						TSUNDOKU_HOME: join(scratch, 'home')
					},
					stdio: 'ignore'
				}),
			base,
			'the closed-blocks preview'
		);
	});

	test.afterAll(() => {
		server?.kill();
		server = null;
		rmSync(scratch, { recursive: true, force: true });
	});

	test.beforeEach(() => {
		test.skip(
			test.info().project.name !== 'desktop',
			'its own world is served once, on the desktop'
		);
	});

	test('the first day’s EXTENSIONS → is a cell standing on its rows’ rule', async ({ page }) => {
		await page.goto(`${base}/`);
		const lab = page.locator('.lab').filter({ hasText: '01 — YOUR SOURCES' });
		const cell = lab.getByRole('link', { name: 'EXTENSIONS →' });
		const c = await read(cell);
		standsAlone(c);
		const rows = await read(lab.locator('xpath=following-sibling::*[1]'));
		expect(rows.width.top).toBe('1px');
		// Its bottom side lies on the rows' top rule: one line, not two.
		near(c.rect.bottom, rows.rect.top + 1, 'the cell on the rule');
		near((await read(lab)).rect.height, 36 + 15.6 + 12, 'the label');
	});

	test('the highlights’ EXPORT → is the disk line’s end cell', async ({ page }) => {
		await page.goto(`${base}/highlights`);
		const disk = page.locator('footer.disk');
		const cell = disk.getByRole('button', { name: 'EXPORT →' });
		const c = await read(cell);
		const d = await read(disk);
		dividesRow(c);
		expect(d.width.top).toBe('1px');
		near(c.rect.top, d.rect.top + 1, 'the cell under the line’s rule');
		near(c.rect.bottom, d.rect.bottom, 'the cell’s bottom');
		near(c.rect.right, d.rect.right, 'the cell at the edge');
	});

	test('SAVE CLIP’s sheet, narrower than the screen, has its sides drawn', async ({ page }) => {
		await page.goto(`${base}/highlights?open=${clipId}`);
		await page.getByRole('button', { name: 'SAVE CLIP' }).click();
		const sheet = page.locator('.save');
		await expect(sheet).toBeVisible();
		// Read it risen, not mid-entrance.
		await sheet.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
		const s = await read(sheet);
		expect(s.rect.left).toBeGreaterThan(0);
		expect(s.width.left).toBe('1px');
		expect(s.width.right).toBe('1px');
		expect(s.color.left).toBe(s.line1);
		expect(s.color.right).toBe(s.line1);
		// Its top keeps the sheet's strong rule; its foot is the screen's bottom edge.
		expect(s.width.bottom).toBe('0px');
		near(s.rect.bottom, page.viewportSize()!.height, 'the sheet’s foot');
	});
});
