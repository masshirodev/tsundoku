import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices, type Locator, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test, waitsForHydration } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { startPreview } from './highlights-preview';
import { HOST_ARGS } from './helpers/host-args';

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
 *
 * A block no test world draws is drawn by its own shipped styles: an element
 * put on the page with the component's scoped class (`hashOf`, `place`). A
 * TV's case launches a pointerless Chromium of its own, once, from the
 * desktop project, since a context cannot set the pointer type and Chromium
 * is told through Blink's media-feature settings at launch, as the `tv`
 * project is. The OPDS strip and loading list case reads the shared seed; the
 * LOG band's lives in a world of its own.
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

/**
 * The scope hash Svelte gave one component's styles, found in the stylesheets
 * the page has loaded: the one hash every class in `classes` carries.
 */
const hashOf = (page: Page, classes: string[]) =>
	page.evaluate((classes) => {
		const seen = new Map<string, Set<string>>();
		const walk = (rules: CSSRuleList) => {
			for (const rule of rules) {
				if (rule instanceof CSSStyleRule) {
					for (const m of rule.selectorText.matchAll(/\.([\w-]+)\.(svelte-[a-z0-9]+)/g)) {
						if (!seen.has(m[2])) seen.set(m[2], new Set());
						seen.get(m[2])!.add(m[1]);
					}
				}
				if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules);
			}
		};
		for (const sheet of document.styleSheets) walk(sheet.cssRules);
		const hashes = [...seen].filter(([, has]) => classes.every((c) => has.has(c)));
		if (hashes.length !== 1) throw new Error(`${classes.join(' ')}: ${hashes.length} hashes`);
		return hashes[0][0];
	}, classes);

/**
 * A block no test world draws, drawn by its own shipped styles: `html` is put
 * on the page with `{h}` standing for the component's scope hash (`hashOf`),
 * and the element marked `data-block` is returned (each its own mark, since a
 * locator is read when it is used, not when it is made).
 */
let placed = 0;
async function place(page: Page, classes: string[], html: string): Promise<Locator> {
	const hash = await hashOf(page, classes);
	const mark = `${classes[0]}-${placed++}`;
	await page.evaluate(
		(html) => document.body.insertAdjacentHTML('beforeend', html),
		html.replaceAll('{h}', hash).replace('data-block', `data-block="${mark}"`)
	);
	return page.locator(`[data-block="${mark}"]`);
}

/** Four 1px sides in --line-1. */
function framed(r: Read) {
	expect(r.width).toEqual({ top: '1px', right: '1px', bottom: '1px', left: '1px' });
	expect(r.color).toEqual({ top: r.line1, right: r.line1, bottom: r.line1, left: r.line1 });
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

test('OPEN A FILE’s PAIR A PHONE · SETTINGS › 08 — DEVICES → is a cell of its own', async ({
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

	test('a progress band’s LOG → is its end cell, the band’s whole height, on the four devices and a TV', async ({
		page,
		browser
	}) => {
		test.setTimeout(120_000);
		// A backup importing, as an import writes its job and its first series.
		const now = Date.now();
		const db = new Database(dbPath);
		const run = (q: string, ...a: unknown[]) => db.prepare(q).run(...a);
		try {
			run(`INSERT INTO roots (id, name, path) VALUES (7301, 'Mihon', ?)`, join(scratch, 'band'));
			run(
				`INSERT INTO scan_jobs (id, started_at, source_label, bytes_done, bytes_total, series_found)
				VALUES (7301, ?, 'MIHON BACKUP', 2, 10, 1)`,
				now
			);
			run(
				`INSERT INTO series (id, root_id, title, kind, added_at, indexed_at, origin_key, scan_job_id)
				VALUES (7301, 7301, 'Band Import', 'manga', ?, ?, 'mihon:7301:/band', 7301)`,
				now,
				now
			);
		} finally {
			db.close();
		}
		const storageState = await page.context().storageState();
		const tv = await chromium.launch({
			args: [...HOST_ARGS, '--blink-settings=availablePointerTypes=none,availableHoverTypes=none']
		});
		const seen: string[] = [];
		try {
			for (const [name, use, inBrowser] of [
				['phone', devices['Pixel 7'], browser],
				[
					'tablet-portrait',
					{ ...devices['Galaxy Tab S4'], viewport: { width: 800, height: 1280 } },
					browser
				],
				[
					'tablet-landscape',
					{ ...devices['Galaxy Tab S4 landscape'], viewport: { width: 1280, height: 800 } },
					browser
				],
				[
					'desktop',
					{ ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
					browser
				],
				['tv', { viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 }, tv]
			] as const) {
				const context = await inBrowser.newContext({ ...use, storageState });
				try {
					const p = waitsForHydration(await context.newPage());
					await p.goto(`${base}/`);
					if (name === 'tv')
						expect(await p.evaluate(() => matchMedia('(pointer: none)').matches)).toBe(true);
					const band = p.getByRole('status').filter({ hasText: 'IMPORTING · MIHON BACKUP' });
					const cell = band.getByRole('link', { name: 'LOG →', exact: true });
					const c = await read(cell);
					const b = await read(band);
					seen.push(`${name}: cell ${c.rect.height}px, band ${b.rect.height}px, hit ${c.hit}px`);
					// Its hairline against the band's column, at least --hit-min tall.
					dividesRow(c);
					// The band's whole height, above the band's own rule, and out to its edge.
					expect(b.width.bottom).toBe('1px');
					near(c.rect.top, b.rect.top, `${name}: the cell’s top`);
					near(c.rect.bottom, b.rect.bottom - 1, `${name}: the cell’s bottom`);
					near(c.rect.right, b.rect.right, `${name}: the cell at the edge`);
					// Accent, as an action band's cell is.
					const [ground, accent] = await cell.evaluate((n) => {
						const probe = document.createElement('i');
						probe.style.color = 'var(--accent)';
						n.appendChild(probe);
						const out = [getComputedStyle(n).backgroundColor, getComputedStyle(probe).color];
						probe.remove();
						return out;
					});
					expect(ground).toBe(accent);
					// The count stays prose on the meta line; the cell holds the door alone.
					await expect(band).toContainText('1 SO FAR ON NEW');
					await expect(cell).toHaveText('LOG →');
					await expect(cell).toHaveAttribute('data-focus-mark', 'in');
					await expect(cell).toHaveAttribute('href', '/import/log?job=7301');
				} finally {
					await context.close();
				}
			}
			test.info().annotations.push({ type: 'measured', description: seen.join('; ') });
			console.log(`progress band cells: ${seen.join('; ')}`);
			// It goes where it says.
			await page.goto(`${base}/`);
			const band = page.getByRole('status').filter({ hasText: 'IMPORTING · MIHON BACKUP' });
			await band.getByRole('link', { name: 'LOG →', exact: true }).click();
			await expect(page).toHaveURL(/\/import\/log\?job=7301$/);
			// A band with no door keeps its right side as prose, and no cell.
			const db2 = new Database(dbPath);
			try {
				db2.prepare(`UPDATE scan_jobs SET source_label = 'SUWAYOMI' WHERE id = 7301`).run();
			} finally {
				db2.close();
			}
			await page.goto(`${base}/`);
			const plain = page.getByRole('status').filter({ hasText: '1 SERIES SO FAR' });
			await expect(plain).toContainText(/SUWAYOMI · \d+ OF \d+/);
			await expect(plain.getByRole('link')).toHaveCount(0);
		} finally {
			await tv.close();
			const db3 = new Database(dbPath);
			try {
				db3.prepare(`DELETE FROM series WHERE id = 7301`).run();
				db3.prepare(`DELETE FROM scan_jobs WHERE id = 7301`).run();
				db3.prepare(`DELETE FROM roots WHERE id = 7301`).run();
			} finally {
				db3.close();
			}
		}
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
	test('a release’s panel, anchored to no edge, is framed on all four sides', async ({ page }) => {
		// The offer comes from the release check, which no world answers.
		await page.goto(`${base}/`);
		const modal = await place(
			page,
			['modal', 'm-head', 'm-foot'],
			`<div data-block class="modal {h}"><div class="m-head {h}">HEAD</div></div>`
		);
		const m = await read(modal);
		expect(m.width).toEqual({ top: '1px', right: '1px', bottom: '1px', left: '1px' });
		expect([m.color.right, m.color.bottom, m.color.left]).toEqual([m.line1, m.line1, m.line1]);
		// The top keeps the strong rule, in ink rather than the line colour.
		expect(m.color.top).not.toBe(m.line1);
	});

	/** Any chapter of the seeded book: the reader's route carries all three readers' styles. */
	function bookChapter(offset: number): number {
		const db = new Database(dbPath, { readonly: true });
		try {
			return (
				db
					.prepare(
						`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
						WHERE s.source = 'epub' AND e.matter = '' ORDER BY s.id, e.position LIMIT 1 OFFSET ?`
					)
					.get(offset) as { id: number }
			).id;
		} finally {
			db.close();
		}
	}

	test('a book’s wide table, opened whole, is framed inside the pane', async ({ page }) => {
		await page.goto(`${base}/read/${bookChapter(1)}`);
		const open = page.locator('.wide:not(.code) .open').first();
		await open.scrollIntoViewIfNeeded();
		await open.click();
		const view = page.getByRole('dialog', { name: 'Table' });
		await expect(view).toBeVisible();
		const table = view.locator('.pane table');
		const t = await read(table);
		framed(t);
		// The last row's rule and the frame's bottom are one line, not two.
		const last = await read(table.locator('tr').last().locator('td, th').first());
		expect(t.rect.bottom - last.rect.bottom).toBeLessThanOrEqual(1);
		// Inside the pane's padding: the frame is a block, not an edge.
		const pane = await read(view.locator('.pane'));
		expect(t.rect.left).toBeGreaterThan(pane.rect.left);
	});

	test('the end page’s quiet-source line is framed on all four sides', async ({ page }) => {
		// A source quiet long enough to offer a move is the engine's to say.
		await page.goto(`${base}/read/${bookChapter(0)}`);
		const stale = await place(
			page,
			['stale', 'scell'],
			`<div data-block class="stale {h}"><span>QUIET SINCE</span></div>`
		);
		framed(await read(stale));
	});

	test('the clip’s NOTE sheet draws its sides from the moment it floats free of the screen’s', async ({
		page
	}) => {
		// The player plays only in the browse world; its sheet's styles ride the reader's route.
		await page.goto(`${base}/read/${bookChapter(0)}`);
		const sheet = await place(
			page,
			['nsheet', 'nhead'],
			`<div data-block class="nsheet {h}" style="position:fixed;bottom:0;left:0;right:0;animation:none">NOTE</div>`
		);
		for (const [width, sides] of [
			[560, '0px'],
			[561, '1px'],
			[580, '1px'],
			[600, '1px']
		] as const) {
			await page.setViewportSize({ width, height: 800 });
			const s = await read(sheet);
			expect([s.width.left, s.width.right], `${width}px`).toEqual([sides, sides]);
			if (sides === '1px') {
				expect([s.color.left, s.color.right]).toEqual([s.line1, s.line1]);
				expect(s.rect.left, `${width}px`).toBeGreaterThan(0);
			} else expect(s.rect.left).toBe(0);
		}
	});
});

test('on a TV, the OPDS strip and the series’ loading list are framed as the list is', async ({
	page
}) => {
	test.skip(
		test.info().project.name !== 'desktop',
		'a TV of its own is launched once, from the desktop'
	);
	// Any series the shared seed draws: the series screen's route carries both styles.
	await page.goto('/');
	const href = await page.locator('a[href^="/series/"]').first().getAttribute('href');
	const draw = async (p: Page) => {
		await p.goto(href!);
		const strip = await place(
			p,
			['strip', 'text', 'go'],
			`<div data-block class="strip {h}"><div class="text {h}">OPDS</div></div>`
		);
		const list = await place(
			p,
			['list-col', 'more-cell', 'row', 'head'],
			`<div data-block class="list-col {h}"><div class="head {h}">01</div></div>`
		);
		return { strip: await read(strip), list: await read(list) };
	};

	// The TV's Chromium, as the `tv` project launches it: no pointer, no hover.
	const tv = await chromium.launch({
		args: [...HOST_ARGS, '--blink-settings=availablePointerTypes=none,availableHoverTypes=none']
	});
	try {
		const context = await tv.newContext({
			baseURL: test.info().project.use.baseURL,
			viewport: { width: 960, height: 540 },
			storageState: await page.context().storageState()
		});
		const p = await context.newPage();
		expect(await p.evaluate(() => matchMedia('(pointer: none)').matches)).toBe(true);
		const on = await draw(p);
		// The list under the strip is framed; the strip takes the frame's sides
		// and top, and the list's top rule is its bottom.
		expect(on.strip.width).toEqual({ top: '1px', right: '1px', bottom: '0px', left: '1px' });
		expect([on.strip.color.top, on.strip.color.right, on.strip.color.left]).toEqual([
			on.strip.line1,
			on.strip.line1,
			on.strip.line1
		]);
		framed(on.list);
	} finally {
		await tv.close();
	}

	// Off a TV both run edge to edge of their column, as before.
	const off = await draw(page);
	expect(off.strip.width).toEqual({ top: '0px', right: '0px', bottom: '1px', left: '0px' });
	expect(off.list.width).toEqual({ top: '0px', right: '0px', bottom: '0px', left: '0px' });
});
