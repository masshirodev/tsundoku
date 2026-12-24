import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { animationsDone } from './helpers/settled';
import { freePort } from './helpers/tag-world';

/**
 * The series screen's two columns as two sections, with the remote
 * (doc/FOCUS.md, "Sections"), at 960×540 with no pointer: ↑ ↓ stay in the column
 * they started in, scroll it to its real end and then stop, only ← → cross, and
 * crossing back lands on the row left. On a seeded database of its own, with
 * a 60-chapter series no other spec opens, so a long list and a long column
 * cannot be anyone else's state.
 */

let world: {
	base: string;
	id: number;
	other: number;
	worked: number;
	pages: number;
	book: number;
	short: number;
	six: number;
	seven: number;
	one: number;
	stop: () => Promise<void>;
};

function seed(dbPath: string): {
	id: number;
	other: number;
	worked: number;
	pages: number;
	book: number;
	short: number;
	six: number;
	seven: number;
	one: number;
} {
	rmSync(dbPath, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	try {
		const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
			.id;
		const now = Date.UTC(2026, 10, 8, 12);
		const description = Array.from({ length: 60 }, (_, i) => `Line ${i} of a long synopsis.`).join(
			' '
		);
		const series = (title: string, kind = 'manga') =>
			Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, in_library, description, status)
						VALUES (?, ?, ?, 'local', 210, ?, ?, 1, ?, 'ONGOING')`
					)
					.run(root, title, kind, now, now, description).lastInsertRowid
			);
		const id = series('Two Columns');
		const other = series('Two Others');
		// A Work's row opens its sheet from inside the details column: a scope nested in a section.
		const worked = series('Work One');
		const work = Number(
			db
				.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES ('A Work', ?, 'hand')`)
				.run(now).lastInsertRowid
		);
		const member = db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)`
		);
		member.run(work, worked, 1);
		member.run(work, series('Work Two'), 2);
		const entry = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, file, bytes, page_count, available) VALUES (?, ?, ?, ?, '', 0, 12, 1)`
		);
		for (let i = 1; i <= 60; i++) {
			entry.run(id, i, `Chapter ${i}`, now);
			entry.run(other, i, `Part ${i}`, now);
			entry.run(worked, i, `Part ${i}`, now);
		}
		const tagId = (value: string) => {
			db.prepare(`INSERT OR IGNORE INTO tags (namespace, value) VALUES ('genre', ?)`).run(value);
			return (
				db.prepare(`SELECT id FROM tags WHERE namespace = 'genre' AND value = ?`).get(value) as {
					id: number;
				}
			).id;
		};
		for (let i = 0; i < 40; i++)
			db.prepare(`INSERT INTO series_tags (series_id, tag_id) VALUES (?, ?)`).run(
				id,
				tagId(`Tag ${i}`)
			);
		// A series of books: `?book=` draws its pages, the one screen of a single column with no SELECT.
		const pages = series('Page Books', 'doujin');
		const book = db.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, file, bytes, page_count, available) VALUES (?, ?, ?, ?, ?, '', 0, 200, 1)`
		);
		const first = Number(book.run(pages, 1, 'Book 1', 'First Book', now).lastInsertRowid);
		book.run(pages, 2, 'Book 2', 'Second Book', now);
		// A list that ends above a failed save's band, so nothing covers its last row.
		const short = series('Short Rows');
		for (let i = 1; i <= 3; i++) entry.run(short, i, `Chapter ${i}`, now);
		// Either side of the band's top: the last whose rows all clear it, and the first that doesn't.
		const six = series('Six Rows');
		for (let i = 1; i <= 6; i++) entry.run(six, i, `Chapter ${i}`, now);
		const seven = series('Seven Rows');
		for (let i = 1; i <= 7; i++) entry.run(seven, i, `Chapter ${i}`, now);
		// A doujin of one book: its own screen draws the details column (FAV) and
		// the PAGES grid side by side, so a band is raised and a page held on one screen.
		const one = series('One Book', 'doujin');
		db.prepare(
			`INSERT INTO entries (series_id, position, label, title, added_at, file, bytes, page_count, available) VALUES (?, 1, 'Book 1', 'The Only Book', ?, '', 0, 12, 1)`
		).run(one, now);
		return { id, other, worked, pages, book: first, short, six, seven, one };
	} finally {
		db.close();
	}
}

async function start() {
	const work = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-tv-series-sections-'));
	const dbPath = join(work, 'library.sqlite');
	const { id, other, worked, pages, book, short, six, seven, one } = seed(dbPath);
	const port = await freePort();
	const base = `http://localhost:${port}`;
	const preview: ChildProcess = spawn(
		'npx',
		['vite', 'preview', '--port', String(port), '--strictPort'],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off',
				TSUNDOKU_HOME: join(work, 'home'),
				LIBRARY_ROOT: join(work, 'library'),
				COVER_DIR: join(work, 'covers'),
				BACKUP_DIR: join(work, 'backups')
			},
			stdio: 'ignore'
		}
	);
	let up = false;
	for (let i = 0; i < 120 && !up; i++) {
		try {
			up = (await fetch(base, { redirect: 'manual' })).status > 0;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	if (!up) throw new Error('the tv-series-sections preview never answered');
	return {
		base,
		id,
		other,
		worked,
		pages,
		book,
		short,
		six,
		seven,
		one,
		stop: async () => {
			preview.kill();
			rmSync(work, { recursive: true, force: true });
		}
	};
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
	world = await start();
});
test.afterAll(async () => {
	await world?.stop();
});

const where = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		const m = (s: string) => {
			const e = document.querySelector(s) as HTMLElement;
			return { top: Math.round(e.scrollTop), client: e.clientHeight, scroll: e.scrollHeight };
		};
		return {
			col: a?.closest('.panel-col')
				? 'panel'
				: a?.closest('.list-col')
					? 'list'
					: a?.closest('.bar')
						? 'bar'
						: (a?.tagName ?? ''),
			text: a?.innerText?.trim().replace(/\s+/g, ' ').slice(0, 30) ?? '',
			panel: m('.panel-col'),
			list: m('.list-col'),
			y: Math.round(window.scrollY)
		};
	});

/**
 * The focused control's words, or null while focus is on no control of its
 * own: `<body>`'s text holds every row's, and so does a focused column or
 * sheet, so a poll on their words would pass with the pad on nothing. A
 * control is a link, a button, a field, a widget's role or a focus id (a list
 * row's button carries `entry-<id>`).
 */
const row = (page: Page) =>
	page.evaluate(() => {
		const a = document.activeElement as HTMLElement | null;
		const control = [
			'a[href]',
			'button',
			'input',
			'select',
			'textarea',
			'[data-focus-id]',
			...[
				'button',
				'link',
				'menuitem',
				'menuitemcheckbox',
				'menuitemradio',
				'option',
				'tab',
				'checkbox',
				'radio',
				'switch',
				'slider',
				'spinbutton',
				'treeitem',
				'gridcell'
			].map((r) => `[role="${r}"]`)
		].join(', ');
		if (!a || a === document.body || !a.matches(control)) return null;
		return a.innerText.trim().replace(/\s+/g, ' ');
	});

/** `row`, taken to compare with later: it fails here, as a null would equal a null there. */
async function rowNow(page: Page): Promise<string> {
	const words = await row(page);
	expect(words, 'the pad is on a control').not.toBeNull();
	return words!;
}

/**
 * Whether the focused thing can really be seen: what is drawn at its top edge,
 * its middle and its bottom edge is the thing itself. A rect on the viewport
 * says nothing about a pinned head or a column's clip over it.
 */
const seen = (page: Page) =>
	page.evaluate(() => {
		const el = document.activeElement as HTMLElement;
		const r = el.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const drawn = (y: number) => {
			const hit = document.elementFromPoint(x, y);
			return !!hit && el.contains(hit);
		};
		return {
			whole: drawn(r.top + 2) && drawn(r.top + r.height / 2) && drawn(r.bottom - 2),
			text: el.innerText?.trim().replace(/\s+/g, ' ').slice(0, 24) ?? '',
			top: Math.round(r.top),
			bottom: Math.round(r.bottom)
		};
	});

async function open(page: Page, id = world.id) {
	await page.goto(`${world.base}/series/${id}`);
	await expect(page.locator('.panel-col').first()).toBeVisible();
	await expect(page.locator('.list-col .entry').first()).toBeVisible();
}

/**
 * The pad on the block's SHELVES (doc/TV.md, "The series screen"): ▶ CONTINUE
 * from the start, RATING under it, then the block's second row.
 */
async function padToShelves(page: Page) {
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => row(page)).toBe('SHELVES');
}

/**
 * From SHELVES, its panel and then its EDIT: the shelves-and-tags sheet, a
 * long one, over the panel. BACK closes it onto EDIT in the panel, and the
 * next BACK the panel onto SHELVES (`closePanel`).
 */
async function openEditSheet(page: Page) {
	await page.keyboard.press('Enter');
	await expect(page.getByRole('dialog', { name: 'SHELVES', exact: true })).toBeVisible();
	await expect.poll(() => row(page)).toBe('EDIT');
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog', { name: 'Shelves and tags' });
	await expect(sheet).toBeVisible();
	return sheet;
}

/** BACK from EDIT inside SHELVES' panel: the panel closes onto the block's cell. */
async function closePanel(page: Page) {
	await expect.poll(() => row(page)).toBe('EDIT');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: 'SHELVES', exact: true })).toHaveCount(0);
}

/**
 * Prose taller than the column under the last stop, as a long ABOUT or a row of
 * labels is on a real series. Nothing here can land on it, so only a
 * scroll can show it.
 */
const addProse = (page: Page) =>
	page.evaluate(() => {
		const prose = document.createElement('div');
		prose.id = 'prose';
		prose.style.height = '900px';
		document.querySelector('.panel-col')?.append(prose);
	});

test('↓ brings the whole details column on screen, and at its end does nothing', async ({
	page
}) => {
	await open(page);
	await addProse(page);
	await padToShelves(page);
	const columns: string[] = [];
	let last = await where(page);
	for (let i = 0; i < 60; i++) {
		await page.keyboard.press('ArrowDown');
		last = await where(page);
		columns.push(last.col);
		if (last.panel.top + last.panel.client >= last.panel.scroll - 1) break;
	}
	expect(new Set(columns), 'the column keeps ↓').toEqual(new Set(['panel']));
	expect(last.panel.top + last.panel.client).toBeGreaterThanOrEqual(last.panel.scroll - 1);
	expect(last.panel.top, 'the column really moved').toBeGreaterThan(0);

	const before = last;
	await page.keyboard.press('ArrowDown');
	const after = await where(page);
	expect(after, 'at the very end ↓ does nothing, here or in the other column').toEqual(before);
	expect(after.list.top, 'the chapter list did not move').toBe(0);
	expect(after.y, 'the page did not move').toBe(0);
});

/**
 * A short chapter list fits its column exactly. On the TV the list has a
 * hairline border, and the rail under its head was sized without it, so the
 * list stood 2px past the column (458 in 456 at 960×540): at the last row the
 * first ↓ was a 2px scroll that showed nothing.
 */
test('a short chapter list does not overflow its column', async ({ page }) => {
	const listed = (await (
		await page.request.get('/api/library?shelf=all&sort=title&offset=0&limit=100')
	).json()) as { series: { id: number }[] };
	let checked = 0;
	for (const { id } of listed.series) {
		await page.goto(`/series/${id}`);
		const col = page.locator('.list-col');
		if (!(await col.count())) continue;
		await page.waitForLoadState('networkidle');
		// A chapter list of a few rows; a book grid or an empty list is not one.
		const rows = await page.locator('.list .entry').count();
		if (rows === 0 || rows > 4) continue;
		const { scroll, client } = await col.evaluate((el) => ({
			scroll: el.scrollHeight,
			client: el.clientHeight
		}));
		expect(scroll - client, `series ${id}: the list overflows its column`).toBeLessThanOrEqual(1);
		if (++checked === 3) break;
	}
	expect(checked, 'short lists to measure').toBe(3);
});

test('↑ walks the details column back to its top, then the bar, never the list', async ({
	page
}) => {
	await open(page);
	await addProse(page);
	await padToShelves(page);
	for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowDown');
	const down = await where(page);
	expect(down.panel.top, 'started from the end').toBeGreaterThan(0);

	const columnsUp: string[] = [];
	for (let i = 0; i < 100; i++) {
		await page.keyboard.press('ArrowUp');
		const w = await where(page);
		columnsUp.push(w.col);
		if (w.col === 'bar') break;
	}
	const stops = new Set(columnsUp);
	expect(stops.has('list'), 'the list took no ↑').toBe(false);
	expect(columnsUp.at(-1), '↑ at the real top reaches the bar').toBe('bar');
	expect((await where(page)).panel.top, 'the column came all the way up').toBe(0);
});

test('a long chapter list keeps ↓ to its last row and ↑ back up to its first', async ({ page }) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	expect((await where(page)).col, '→ crossed into the list').toBe('list');

	const columns: string[] = [];
	for (let i = 0; i < 80; i++) {
		await page.keyboard.press('ArrowDown');
		columns.push((await where(page)).col);
	}
	expect(new Set(columns), '↓ stayed in the list to its end').toEqual(new Set(['list']));
	const end = await where(page);
	expect(end.text).toContain('Chapter 60');
	expect(end.list.top + end.list.client).toBeGreaterThanOrEqual(end.list.scroll - 1);
	const fit = await page.evaluate(() => {
		const r = (document.activeElement as HTMLElement).getBoundingClientRect();
		const c = (document.querySelector('.list-col') as HTMLElement).getBoundingClientRect();
		return { rowBottom: r.bottom, columnBottom: c.bottom };
	});
	expect(fit.rowBottom, 'the last row is whole on screen').toBeLessThanOrEqual(
		fit.columnBottom + 0.5
	);

	await page.keyboard.press('ArrowDown');
	expect(await where(page), 'at its end ↓ does nothing').toEqual(end);

	const up: string[] = [];
	const hidden: string[] = [];
	const chapters: number[] = [];
	for (let i = 0; i < 90; i++) {
		await page.keyboard.press('ArrowUp');
		const w = await where(page);
		up.push(w.col);
		if (w.col === 'bar') break;
		const shown = await seen(page);
		if (!shown.whole) hidden.push(`${shown.text} at ${shown.top}-${shown.bottom}`);
		const chapter = /^\d+ Chapter (\d+)/.exec(w.text);
		if (chapter) chapters.push(Number(chapter[1]));
	}
	expect(hidden, 'every row ↑ lands on is drawn whole').toEqual([]);
	expect(chapters, '↑ takes the rows one at a time').toEqual(
		Array.from({ length: 59 }, (_, i) => 59 - i)
	);
	expect(new Set(up).has('panel'), 'the panel took no ↑').toBe(false);
	expect(up.at(-1), '↑ at the very top reaches the bar').toBe('bar');
	// The head sits 1 px lower unpinned than pinned, so the first row is whole, flush under it,
	// at scrollTop 1: the column's end by `SCROLL_SLACK` (geometry.ts).
	expect((await where(page)).list.top, 'the list came all the way up').toBeLessThanOrEqual(1);
});

test('← and → cross, and crossing back lands on the row left', async ({ page }) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	const left = await rowNow(page);
	expect((await where(page)).col).toBe('list');

	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page), 'back to the row left in the panel').toBe('SHELVES');
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => row(page), 'and back to the row left in the list').toBe(left);
});

test('← then ← again at a panel row with nothing left of it keeps the way back', async ({
	page
}) => {
	await open(page);
	await page.keyboard.press('ArrowDown');
	await expect.poll(() => row(page)).toContain('START');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	const left = await rowNow(page);
	expect((await where(page)).col).toBe('list');

	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page)).toContain('START');
	await page.keyboard.press('ArrowLeft');
	expect(await where(page), 'the second ← has nowhere to go').toMatchObject({ col: 'panel' });
	await expect.poll(() => row(page)).toContain('START');
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => row(page), 'still the row left').toBe(left);
});

test('a row that is gone is forgotten: the way back takes the nearest', async ({ page }) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
	const left = await rowNow(page);
	await page.keyboard.press('ArrowLeft');
	// The chapters' `invalidate` is what really replaces a row; the element is what the layer holds.
	await page.evaluate((text) => {
		for (const el of document.querySelectorAll<HTMLElement>('.list-col .entry-btn'))
			if (el.innerText.trim().replace(/\s+/g, ' ') === text) el.remove();
	}, left);
	await page.keyboard.press('ArrowRight');
	const now = await where(page);
	expect(now.col, 'the pad still lands in the list').toBe('list');
	// The whole words: `where`'s are cut to 30 characters, and would differ from any longer row's.
	expect(await rowNow(page), 'on a row that exists').not.toBe(left);
});

/*
 * On a TV the column has no fold any more (its rows are in MORE's panel), so
 * "a fold closes under the focus" has become "MORE's sheet closes with the
 * focus inside it". A sheet is a scope, never a section's, so a row inside it
 * is never the row a crossing remembers: it closes onto MORE, its opener, and
 * the column's way back is the row it was before.
 */
test('MORE closing with the focus inside lands on MORE, and the column’s way back is untouched', async ({
	page
}) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	const listRow = await rowNow(page);
	expect((await where(page)).col).toBe('list');
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page), 'back to the row left in the panel').toBe('SHELVES');

	await page.locator('[data-more]').focus();
	await page.keyboard.press('Enter');
	const more = page.getByRole('dialog', { name: 'MORE', exact: true });
	await expect(more).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-tv-panel="more"]')))
		.toBe(true);
	for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
	const inside = await rowNow(page);
	expect(
		await page.evaluate(() => !!document.activeElement?.closest('[data-tv-panel="more"]')),
		'the pad is on a row inside MORE'
	).toBe(true);
	await page.keyboard.press('ArrowRight');
	expect(
		await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
		'→ stays in the sheet: it is a scope, not the column'
	).toBe(true);
	// A finger or a script can close it as well as BACK; BACK is the remote's.
	await page.keyboard.press('Escape');
	await expect(more).toHaveCount(0);
	await expect
		.poll(() => page.evaluate(() => document.activeElement?.matches('[data-more]') ?? false))
		.toBe(true);
	const after = await row(page);
	expect(after, 'on a control').not.toBeNull();
	expect(after, 'not the row inside the closed sheet').not.toBe(inside);
	// The column's crossing memory was never MORE's: SHELVES → the list row left.
	await page.locator('.tv-block [data-tb="shelves"]').focus();
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => row(page), 'the row left is still remembered').toBe(listRow);
});

test('a sheet owns ↑ ↓ over a section, and leaves the memory alone', async ({ page }) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	const left = await rowNow(page);
	expect((await where(page)).col).toBe('list');
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page)).toBe('SHELVES');

	const sheet = await openEditSheet(page);
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')))
		.toBe(true);
	const first = await rowNow(page);
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	expect(
		await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
		'↓ stayed in the sheet'
	).toBe(true);
	const moved = await row(page);
	expect(moved, 'on a control').not.toBeNull();
	expect(moved, 'and moved inside it').not.toBe(first);
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await expect.poll(() => row(page), 'the sheet gave focus back').toBe('EDIT');
	await closePanel(page);
	await expect.poll(() => row(page), 'and the panel').toBe('SHELVES');
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => row(page), 'the row left is still remembered').toBe(left);
});

test('a sheet inside the column keeps its keys, and the column behind it stays', async ({
	page
}) => {
	await open(page, world.worked);
	await addProse(page);
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('ArrowDown');
		if ((await row(page))?.includes('A Work')) break;
	}
	expect(await row(page), 'the pad is on the WORK row').toContain('A Work');
	// Scrolled, so a sheet's first row, high on the screen, could pull the column back with it.
	await page.evaluate(() => {
		(document.querySelector('.panel-col') as HTMLElement).scrollTop = 120;
	});
	await page.keyboard.press('ContextMenu');
	const sheet = page.locator('.panel-col [role="dialog"]');
	await expect(sheet, 'the sheet is drawn inside the column').toBeVisible();
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')))
		.toBe(true);
	expect((await where(page)).panel.top, 'opening the sheet left the column').toBe(120);
	for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
	const atEnd = await where(page);
	expect(atEnd.panel.top, 'and so did walking it').toBe(120);

	// A longer sheet, scrolled so ↑ lands on a row above the column's own top edge: the
	// column's clip means nothing to a `position: fixed` box drawn inside it.
	await page.evaluate(() => {
		const d = document.querySelector('.panel-col [role="dialog"]') as HTMLElement;
		d.append(Object.assign(document.createElement('div'), { style: 'height:900px;flex:none' }));
	});
	for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowUp');
	await page.keyboard.press('ArrowDown');
	const landed = await page.evaluate(() => {
		const d = document.querySelector('.panel-col [role="dialog"]') as HTMLElement;
		d.scrollTop += (document.activeElement as HTMLElement).getBoundingClientRect().top - 100;
		const stops = [...d.querySelectorAll<HTMLElement>('a, button')];
		return { above: Math.min(...stops.map((e) => Math.round(e.getBoundingClientRect().top))) };
	});
	expect(landed.above, 'the row above is over the column’s top').toBeLessThan(84);
	await page.keyboard.press('ArrowUp');
	expect((await where(page)).panel.top, 'a row high in the sheet left the column').toBe(120);
	for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	const after = await where(page);
	expect(
		await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
		'↓ at the sheet’s end stayed in it'
	).toBe(true);
	expect(after.panel.top, 'the column behind the sheet did not scroll').toBe(atEnd.panel.top);
	expect(atEnd.panel.scroll, 'the column could have scrolled').toBeGreaterThan(
		atEnd.panel.top + atEnd.panel.client
	);
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
});

test('a reload, and the next series, start with no row remembered', async ({ page }) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	const nearest = await rowNow(page);
	for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
	const deep = await rowNow(page);
	expect(deep, 'the row left is not the nearest one').not.toBe(nearest);
	await page.keyboard.press('ArrowLeft');
	await page.reload();
	await expect(page.locator('.list-col .entry').first()).toBeVisible();
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	const fresh = await row(page);
	expect(fresh, 'on a control').not.toBeNull();
	expect(fresh, 'a reload forgot it').not.toBe(deep);

	// The next series, on the same route: Svelte keeps the same elements.
	for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowLeft');
	const other = `${world.base}/series/${world.other}`;
	await page.evaluate((href) => {
		const a = Object.assign(document.createElement('a'), { href });
		document.body.append(a);
		a.click();
	}, other);
	await page.waitForURL(other);
	await expect(page.getByRole('heading', { name: 'Two Others' })).toBeVisible();
	await page.waitForLoadState('networkidle');
	// The column keeps its scroll across the route, so a stale row is what shows: put it at the top.
	await page.evaluate(() => {
		(document.querySelector('.list-col') as HTMLElement).scrollTop = 0;
	});
	await page.locator('.panel-col a, .panel-col button').first().focus();
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	const landed = await page.evaluate(() => {
		const rows = [...document.querySelectorAll('.list-col .entry-btn')];
		return rows.indexOf(document.activeElement as Element);
	});
	expect(landed, 'the nearest row of the new list, not the old row’s place').toBeLessThan(10);
});

/** Scrolls `scroller` so `target`'s top sits at `at`, in the viewport's terms. */
const placeAt = (page: Page, scroller: string, target: string, text: string, at: number) =>
	page.evaluate(
		({ scroller, target, text, at }) => {
			const box = document.querySelector(scroller) as HTMLElement;
			const el = [...document.querySelectorAll<HTMLElement>(target)].find((e) =>
				e.innerText.trim().replace(/\s+/g, ' ').startsWith(text)
			) as HTMLElement;
			box.scrollTop += el.getBoundingClientRect().top - at;
			const r = el.getBoundingClientRect();
			const c = box.getBoundingClientRect();
			return { top: Math.round(r.top), bottom: Math.round(r.bottom), columnTop: c.top };
		},
		{ scroller, target, text, at }
	);

for (const [name, offset] of [
	['clipped by the column, on the viewport behind the bar', -20],
	['scrolled off the screen above', -700],
	['scrolled off the screen below', 900]
] as const) {
	test(`crossing back to a list row ${name} brings it whole on screen`, async ({ page }) => {
		await open(page);
		await padToShelves(page);
		await page.keyboard.press('ArrowRight');
		for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
		const left = await rowNow(page);
		expect(left).toMatch(/^\d+ Chapter /);
		await page.keyboard.press('ArrowLeft');
		await expect.poll(() => row(page)).toBe('SHELVES');

		const columnTop = await page.evaluate(
			() => (document.querySelector('.list-col') as HTMLElement).getBoundingClientRect().top
		);
		const placed = await placeAt(
			page,
			'.list-col',
			'.entry-btn',
			left as string,
			columnTop + offset
		);
		expect(placed.top, 'the row really is where the case says').toBeCloseTo(columnTop + offset, 0);

		await page.keyboard.press('ArrowRight');
		await expect.poll(() => row(page), 'back to the row left').toBe(left);
		const shown = await seen(page);
		expect(shown, 'the row left is drawn whole').toMatchObject({ whole: true });
	});
}

test('crossing back to a panel row the column clips brings it whole on screen', async ({
	page
}) => {
	await open(page);
	await addProse(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	expect((await where(page)).col).toBe('list');

	const columnTop = await page.evaluate(
		() => (document.querySelector('.panel-col') as HTMLElement).getBoundingClientRect().top
	);
	// Nothing is pinned in this column, so only the column's own clip hides the row.
	const placed = await placeAt(
		page,
		'.panel-col',
		'.panel-col a, .panel-col button',
		'SHELVES',
		columnTop - 12
	);
	expect(placed.top, 'clipped at the column, not off the screen').toBeGreaterThan(0);
	expect(placed.top).toBeLessThan(columnTop);

	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page), 'back to the row left').toBe('SHELVES');
	expect(await seen(page), 'the row left is drawn whole').toMatchObject({ whole: true });
});

test('a sheet is a scroller too: ↑ inside it keeps the row drawn, and the page stays', async ({
	page
}) => {
	await open(page);
	await padToShelves(page);
	const sheet = await openEditSheet(page);
	await expect
		.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')))
		.toBe(true);
	const metrics = () =>
		page.evaluate(() => {
			const s = document.querySelector(
				'[role="dialog"][aria-label="Shelves and tags"]'
			) as HTMLElement;
			return {
				sheet: Math.round(s.scrollTop),
				room: s.scrollHeight - s.clientHeight,
				y: Math.round(window.scrollY),
				panel: Math.round((document.querySelector('.panel-col') as HTMLElement).scrollTop)
			};
		});
	for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
	const deep = await metrics();
	expect(deep.room, 'the sheet has somewhere to scroll').toBeGreaterThan(0);
	expect(deep.sheet, 'and it scrolled').toBeGreaterThan(0);

	const hidden: string[] = [];
	for (let i = 0; i < 30; i++) {
		await page.keyboard.press('ArrowUp');
		const shown = await seen(page);
		if (!shown.whole) hidden.push(`${shown.text} at ${shown.top}-${shown.bottom}`);
	}
	expect(hidden, 'every row ↑ lands on is drawn whole').toEqual([]);
	const after = await metrics();
	expect(after.sheet, 'the sheet came back up').toBeLessThan(deep.sheet);
	expect({ y: after.y, panel: after.panel }, 'nothing behind the sheet moved').toEqual({
		y: 0,
		panel: 0
	});
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await closePanel(page);
});

test('a row the column clips at its bottom, with no bar over it, is brought whole on screen', async ({
	page
}) => {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
	const left = await rowNow(page);
	expect(left).toMatch(/^\d+ Chapter /);
	await page.keyboard.press('ArrowLeft');
	await expect.poll(() => row(page)).toBe('SHELVES');

	// A band's height is what shortens the column: below it, nothing is pinned to find.
	await page.evaluate(() =>
		(document.querySelector('.series') as HTMLElement).style.setProperty('--banner-h', '80px')
	);
	const bottom = await page.evaluate(
		() => (document.querySelector('.list-col') as HTMLElement).getBoundingClientRect().bottom
	);
	expect(bottom, 'the column ends above the screen’s edge').toBeLessThan(500);
	const placed = await placeAt(page, '.list-col', '.entry-btn', left as string, bottom - 20);
	expect(placed.bottom, 'the column clips the row, on the viewport').toBeGreaterThan(bottom);
	expect(placed.bottom).toBeLessThan(540);

	await page.keyboard.press('ArrowRight');
	await expect.poll(() => row(page), 'back to the row left').toBe(left);
	const shown = await seen(page);
	expect(shown, 'the row left is drawn whole').toMatchObject({ whole: true });
	expect(shown.bottom, 'above the column’s end').toBeLessThanOrEqual(bottom);
});

/** From the screen's start into SELECT by its own button, with a row picked by OK. */
async function selectOneRow(page: Page) {
	await open(page);
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	// ↑ along the rows to the list's head, then → along its tools.
	for (let i = 0; i < 12 && /^\d+ Chapter /.test((await row(page)) ?? ''); i++)
		await page.keyboard.press('ArrowUp');
	for (let i = 0; i < 4 && (await row(page)) !== 'SELECT'; i++)
		await page.keyboard.press('ArrowRight');
	expect(await row(page), 'the pad is on SELECT').toBe('SELECT');
	await page.keyboard.press('Enter');
	await expect(page.locator('.series.selecting')).toBeVisible();
	await expect(page.locator('.panel-col')).toHaveCount(0);
	for (let i = 0; i < 6; i++) {
		if (await page.evaluate(() => !!document.activeElement?.closest('.entry-btn'))) break;
		await page.keyboard.press('ArrowDown');
	}
	expect(await row(page), 'the pad is on a row').toMatch(/^\d+ Chapter /);
	await page.keyboard.press('Enter');
	await expect(page.getByText('1 SELECTED')).toBeVisible();
}

const inBulk = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.bulk'));

test('in SELECT ↓ alone reaches the bulk bar, past the last row, and ↑ comes back', async ({
	page
}) => {
	await selectOneRow(page);
	const hidden: string[] = [];
	let reached = false;
	let lastRow = '';
	for (let i = 0; i < 75; i++) {
		await page.keyboard.press('ArrowDown');
		if (await inBulk(page)) {
			reached = true;
			break;
		}
		const shown = await seen(page);
		lastRow = shown.text;
		if (!shown.whole) hidden.push(`${shown.text} at ${shown.top}-${shown.bottom}`);
	}
	expect(reached, '↓ reached the bar').toBe(true);
	expect(await row(page), 'on the first action the selection can take').toContain('MARK READ');
	expect(lastRow, 'it passed the last row').toContain('Chapter 60');
	// On a TV the bar is 385 px at the right (`--sheet-left: auto`), so a row's middle stays drawn.
	expect(hidden, 'every row’s middle stayed drawn on the way').toEqual([]);
	await expect(page.locator('.list-col'), 'one column is not two sections').not.toHaveAttribute(
		'data-focus-section'
	);

	await page.keyboard.press('ArrowUp');
	expect(await inBulk(page), '↑ leaves the bar').toBe(false);
	expect(await row(page), 'for the last row').toContain('Chapter 60');
});

test('when SELECT ends the columns are two sections again', async ({ page }) => {
	await selectOneRow(page);
	const chosen = await rowNow(page);
	// OK on ✕: the header goes with the pad on it, and the row last selected takes it.
	await page.getByRole('button', { name: 'Stop selecting' }).focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('.series.selecting')).toHaveCount(0);
	await expect.poll(() => row(page), 'on the row last selected').toBe(chosen.replace(/^✓ /, ''));
	await expect(page.locator('.panel-col')).toHaveAttribute('data-focus-section', 'details');
	await expect(page.locator('.list-col')).toHaveAttribute('data-focus-section', 'list');

	await page.locator('.panel-col a, .panel-col button').first().focus();
	await padToShelves(page);
	await page.keyboard.press('ArrowRight');
	expect((await where(page)).col, '→ crossed into the list').toBe('list');
	for (let i = 0; i < 80; i++) await page.keyboard.press('ArrowDown');
	const end = await where(page);
	expect(end.text).toContain('Chapter 60');
	expect(end.list.top, 'the list scrolled to reach it').toBeGreaterThan(0);
	await page.keyboard.press('ArrowDown');
	expect(await where(page), 'at the end of the list ↓ does nothing again').toEqual(end);
	await page.keyboard.press('ArrowUp');
	expect((await where(page)).text, '↑ still walks the list').toContain('Chapter 59');
});

const isSelecting = (page: Page) => page.locator('.series.selecting').count();

test('BACK in SELECT ends it and stays on the screen: tsundokuBack answers true, and the pad keeps its row', async ({
	page
}) => {
	await selectOneRow(page);
	const at = page.url();
	const onRow = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-id'));
	expect(onRow, 'the pad is on a row').toMatch(/^entry-/);
	expect(await page.evaluate(() => window.tsundokuBack?.()), 'BACK was taken here').toBe(true);
	await expect.poll(() => isSelecting(page)).toBe(0);
	expect(page.url(), 'the screen stayed').toBe(at);
	expect(await page.evaluate(() => document.activeElement?.getAttribute('data-focus-id'))).toBe(
		onRow
	);
	await expect(page.locator('.list-col')).toHaveAttribute('data-focus-section', 'list');
	// With SELECT gone the screen's BACK is its own again: the climb, then the app's.
	expect(await page.evaluate(() => window.tsundokuBack?.())).toBe(false);
});

test('BACK from the bulk bar ends SELECT, and the pad lands on the row last selected, with the mark', async ({
	page
}) => {
	await selectOneRow(page);
	const chosen = (await rowNow(page)).replace(/^✓ /, '');
	for (let i = 0; i < 75 && !(await inBulk(page)); i++) await page.keyboard.press('ArrowDown');
	expect(await inBulk(page), 'the pad is on the bulk bar').toBe(true);
	// The remote's BACK, as the layer hears it: a GoBack key.
	await page.evaluate(() =>
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true }))
	);
	await expect.poll(() => isSelecting(page)).toBe(0);
	await expect.poll(() => row(page), 'back on the row it chose').toBe(chosen);
	expect(new URL(page.url()).pathname, 'GoBack did not leave').toBe(`/series/${world.id}`);

	// And by a real key, which the browser draws the mark for: Escape is BACK too.
	await selectOneRow(page);
	const again = (await rowNow(page)).replace(/^✓ /, '');
	for (let i = 0; i < 75 && !(await inBulk(page)); i++) await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Escape');
	await expect.poll(() => isSelecting(page)).toBe(0);
	await expect.poll(() => row(page)).toBe(again);
	expect(await page.evaluate(() => document.activeElement?.matches(':focus-visible'))).toBe(true);
	expect(await seen(page), 'drawn whole').toMatchObject({ whole: true });
});

test('BACK with a sheet up over SELECT closes the sheet and leaves SELECT on', async ({ page }) => {
	await selectOneRow(page);
	// No sheet of this screen opens over SELECT on a TV in this world (the
	// phone app's KEEP ON PHONE asks in one): a dialog that closes on Escape, as
	// the house's sheets do, stands in for it.
	await page.evaluate(() => {
		const d = Object.assign(document.createElement('div'), { id: 'over-select' });
		d.setAttribute('role', 'dialog');
		d.style.cssText = 'position:fixed;inset:100px;background:#888;z-index:60';
		d.addEventListener('keydown', (e) => e.key === 'Escape' && d.remove());
		const b = Object.assign(document.createElement('button'), { textContent: 'IN THE SHEET' });
		d.append(b);
		document.body.append(d);
		b.focus();
	});
	await page.keyboard.press('Escape');
	await expect(page.locator('#over-select')).toHaveCount(0);
	expect(await isSelecting(page), 'SELECT is still on under it').toBe(1);
	await expect(page.getByText('1 SELECTED')).toBeVisible();
	// The next BACK is SELECT's.
	expect(await page.evaluate(() => window.tsundokuBack?.())).toBe(true);
	await expect.poll(() => isSelecting(page)).toBe(0);
});

test('a book’s page grid is one column: no section, and ↓ walks it to its end', async ({
	page
}) => {
	await page.goto(`${world.base}/series/${world.pages}?book=${world.book}`);
	await expect(page.locator('.page .open').first()).toBeVisible();
	await expect(page.locator('.panel-col')).toHaveCount(0);
	await expect(page.locator('.list-col')).not.toHaveAttribute('data-focus-section');

	await page.keyboard.press('ArrowDown');
	const hidden: string[] = [];
	const cells: number[] = [];
	const cell = () =>
		page.evaluate(() =>
			Number(document.activeElement?.closest('[data-cell]')?.getAttribute('data-cell') ?? -1)
		);
	for (let i = 0; i < 60; i++) {
		await page.keyboard.press('ArrowDown');
		const at = await cell();
		if (at === -1) continue;
		cells.push(at);
		const shown = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement;
			const r = el.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return { whole: !!hit && el.contains(hit), top: Math.round(r.top) };
		});
		if (!shown.whole) hidden.push(`cell ${at} at ${shown.top}`);
	}
	expect(Math.max(...cells), '↓ alone reached the last row of pages').toBeGreaterThanOrEqual(190);
	expect(hidden, 'every page ↓ lands on is drawn').toEqual([]);
	await page.keyboard.press('ArrowRight');
	expect(await cell(), 'the grid still takes →').toBeGreaterThan(0);
});

/**
 * The books' and a book's pages' lists sit inside the body's safe margin on a
 * TV, as the chapter list does, so they are framed as it is (doc/design/README.md,
 * "Close every block"): four 1px sides in --line-1, one line where the head
 * meets the grid, and none doubled at the bottom, read off the rects.
 */
for (const [what, path] of [
	['the books', () => `/series/${world.pages}`],
	['a book’s pages', () => `/series/${world.pages}?book=${world.book}`]
] as const) {
	test(`${what}: the list is a closed block inside the safe margin`, async ({ page }) => {
		await page.goto(`${world.base}${path()}`);
		const list = page.locator('section.list').first();
		await expect(list.locator('.grid li').first()).toBeVisible();
		const got = await list.evaluate((n) => {
			const probe = document.createElement('i');
			probe.style.color = 'var(--line-1)';
			n.appendChild(probe);
			const line1 = getComputedStyle(probe).color;
			probe.remove();
			const cs = getComputedStyle(n);
			const sides = ['top', 'right', 'bottom', 'left'].map((s) => [
				cs.getPropertyValue(`border-${s}-width`),
				cs.getPropertyValue(`border-${s}-color`)
			]);
			const head = n.querySelector(':scope > .head')!.getBoundingClientRect();
			const grid = n.querySelector(':scope > .grid')!;
			const g = grid.getBoundingClientRect();
			const last = n.lastElementChild!;
			return {
				line1,
				sides,
				headBottom: head.bottom,
				headRule: getComputedStyle(n.querySelector(':scope > .head')!).borderBottomWidth,
				gridTop: g.top,
				gridTopRule: getComputedStyle(grid).borderTopWidth,
				lastRule: getComputedStyle(last).borderBottomWidth,
				list: n.getBoundingClientRect().toJSON()
			};
		});
		for (const [width, color] of got.sides) {
			expect(width).toBe('1px');
			expect(color).toBe(got.line1);
		}
		// One line between the head and the grid: the head's rule, the grid flush under it.
		expect(got.headRule).toBe('1px');
		expect(got.gridTopRule).toBe('0px');
		expect(Math.abs(got.gridTop - got.headBottom)).toBeLessThan(0.05);
		// The frame's bottom is the only rule there.
		expect(got.lastRule).toBe('0px');
		// It is inside the safe margin, not edge to edge: the frame is what closes it.
		expect(got.list.left).toBeGreaterThan(40);
		expect(got.list.right).toBeLessThan(960 - 40);
	});
}

test('off a TV the columns are not sections: ↓ runs on into the list', async ({ page }) => {
	await page.setViewportSize({ width: 800, height: 540 });
	await open(page);
	const seen: string[] = [];
	for (let i = 0; i < 12; i++) {
		await page.keyboard.press('ArrowDown');
		seen.push((await where(page)).col);
	}
	expect(seen, 'the stacked panel hands ↓ on to the list').toContain('list');
});

/**
 * A failed save's band (`SaveBand`, from the layout on every screen) is pinned
 * over the columns' bottom edge while both are drawn. It is what FAV's refused
 * POST really raises: the panel's own save, failed (a 500) as series-flow's two failed saves are.
 */
const lostFav = (u: URL) => /^\/series\/\d+$/.test(u.pathname) && u.search === '?/favourite';
const inBand = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.stack'));
const favOf = (page: Page) =>
	page.getByRole('region', { name: 'About this series' }).getByRole('button', {
		name: /^FAV( ✓)?$/
	});

/** FAV, by the remote, with its POST refused: the band is up and the pad on FAV. */
async function failFav(page: Page) {
	await page.route(lostFav, (route) => route.fulfill({ status: 500 }));
	await favOf(page).focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toBeVisible();
}

/** ↓ until the pad is in the band, or `presses` have gone by; the row each press left. */
async function downToBand(page: Page, presses = 12) {
	const rows: string[] = [];
	for (let i = 0; i < presses; i++) {
		rows.push((await where(page)).text);
		await page.keyboard.press('ArrowDown');
		if (await inBand(page)) return { reached: true, rows };
	}
	return { reached: false, rows };
}

test('a failed save’s band is reached from the end of a short list, and ↑ comes back', async ({
	page
}) => {
	await open(page, world.short);
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	expect((await where(page)).col, '→ crossed into the list').toBe('list');

	const walk = await downToBand(page);
	expect(walk.reached, `↓ alone reached the band, past ${walk.rows.join(' | ')}`).toBe(true);
	expect(walk.rows.at(-1), 'from the last row').toContain('Chapter 3');
	expect(await row(page), 'on its first button').toMatch(/^PUT BACK/);
	await page.keyboard.press('ArrowUp');
	expect(await inBand(page), '↑ leaves the band').toBe(false);
	expect(await row(page), 'for the row it came from').toContain('Chapter 3');
});

/** The pad on the short list's last row, with the band still up. */
async function padToLastRow(page: Page) {
	await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 12; i++) {
		if ((await row(page))?.includes('Chapter 3')) return;
		await page.keyboard.press('ArrowDown');
	}
	throw new Error(`never reached the last row: ${await row(page)}`);
}

test('with the band gone, ↓ at that list’s end does nothing', async ({ page }) => {
	await open(page, world.short);
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	expect((await downToBand(page)).reached, 'the band took ↓ while it was up').toBe(true);
	await page.keyboard.press('ArrowUp');
	expect(await row(page)).toContain('Chapter 3');

	await page.unroute(lostFav);
	// The band's own handler, by script: a click would take focus off the row this is about.
	await page.locator('.stack .retry').evaluate((b: HTMLElement) => b.click());
	await expect(page.locator('.stack .band')).toHaveCount(0);
	const before = await where(page);
	expect(before.text, 'the pad never left the last row').toContain('Chapter 3');

	await page.keyboard.press('ArrowDown');
	expect(await where(page), 'nothing below it now, and the panel takes nothing').toEqual(before);
	await page.keyboard.press('ArrowUp');
	expect(await row(page), 'and the keys still work: ↑ walks the list').toContain('Chapter 2');
	await page.keyboard.press('ArrowDown');
	expect(await row(page), 'as ↓ does, up to that end').toContain('Chapter 3');
});

test('a list that ends exactly at the band reaches it, and so does one the band covers, with ↑ back to its last row', async ({
	page
}) => {
	await open(page, world.short);
	await failFav(page);
	await padToLastRow(page);
	// Rows are the height they are, so the first row's margin puts the list's end on the band's
	// top, measured with the column at its real end.
	const place = (past: number) =>
		page.evaluate((past) => {
			const first = document.querySelector('.list-col .entry') as HTMLElement;
			const list = document.querySelector('.list-col') as HTMLElement;
			const gap = () =>
				document.querySelector('.stack .put')!.getBoundingClientRect().top -
				document.activeElement!.getBoundingClientRect().bottom;
			const toEnd = () => list.scrollTo(0, list.scrollHeight);
			first.style.marginTop = '0px';
			toEnd();
			first.style.marginTop = `${gap() + past}px`;
			toEnd();
			return gap();
		}, past);

	expect(Math.abs(await place(0)), 'the last row ends on the band’s top').toBeLessThan(0.25);
	await page.keyboard.press('ArrowDown');
	expect(await inBand(page), 'touching counts as below').toBe(true);
	await page.keyboard.press('ArrowUp');
	expect(await row(page)).toContain('Chapter 3');

	expect(await place(8), 'the band covers the row’s last 8 px').toBeCloseTo(-8, 0);
	await page.keyboard.press('ArrowDown');
	expect(await inBand(page), 'a row the band covers has the band below it').toBe(true);
	expect(await row(page)).toMatch(/^PUT BACK/);
	await page.keyboard.press('ArrowUp');
	expect(await row(page), '↑ goes back to the covered row, not the one above it').toContain(
		'Chapter 3'
	);
});

test('the band arriving while the pad is mid-column changes nothing until the list’s end', async ({
	page
}) => {
	await open(page, world.short);
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route(lostFav, async (route) => {
		await held;
		await route.fulfill({ status: 500 });
	});
	await favOf(page).focus();
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowRight');
	// → lands on the row nearest FAV, which is not the first.
	for (let i = 0; i < 4 && !/Chapter 1$/.test((await row(page)) ?? ''); i++)
		await page.keyboard.press('ArrowUp');
	expect(await row(page), 'the pad is on the list’s first row').toMatch(/Chapter 1$/);
	await expect(page.locator('.stack .band')).toHaveCount(0);

	release();
	await expect(page.locator('.stack .band')).toBeVisible();
	expect(await row(page), 'it took nothing from the pad').toContain('Chapter 1');

	await page.keyboard.press('ArrowDown');
	expect(await row(page), 'the list’s own rows come first').toContain('Chapter 2');
	await page.keyboard.press('ArrowDown');
	expect(await row(page)).toContain('Chapter 3');
	// Straight on to the band: the column has nothing left to scroll.
	expect((await downToBand(page, 1)).reached, 'and then the band').toBe(true);
});

test('the band leaving under the pad puts it back on the row it left, and the columns are sections again', async ({
	page
}) => {
	await open(page, world.short);
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	expect((await downToBand(page)).reached).toBe(true);
	expect(await row(page)).toMatch(/^PUT BACK/);

	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toHaveCount(0);
	// No further press: the row the pad left holds focus, and wears the mark.
	await expect.poll(() => row(page), 'back on the row it left').toContain('Chapter 3');
	expect(await page.evaluate(() => document.activeElement?.matches(':focus-visible'))).toBe(true);
	expect(await seen(page), 'drawn whole').toMatchObject({ whole: true });

	const end = await where(page);
	expect(end.col).toBe('list');
	await page.keyboard.press('ArrowDown');
	expect(await where(page), 'nothing below the list’s end again').toEqual(end);
});

test('RETRY that stores takes the band away and the pad back to its row; one that fails again keeps the pad on RETRY', async ({
	page
}) => {
	await open(page, world.short);
	const was = (await favOf(page).textContent())!.trim();
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	expect((await downToBand(page)).reached).toBe(true);
	await page.keyboard.press('ArrowRight');
	expect(await row(page)).toBe('RETRY');

	// Still refused: the save fails again under the same key, and the band stays.
	await page.evaluate(
		() => ((window as { retryCell?: Element }).retryCell = document.activeElement!)
	);
	const refused = page.waitForResponse((r) => lostFav(new URL(r.url())) && r.status() === 500);
	await page.keyboard.press('Enter');
	await refused;
	await expect(page.locator('.stack .band')).toHaveCount(1);
	await expect.poll(() => row(page), 'the band kept its element, and the pad').toBe('RETRY');
	// A frame past the failure's own re-render, the pad is still on the same cell.
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
	);
	expect(
		await page.evaluate(
			() => document.activeElement === (window as { retryCell?: Element }).retryCell
		),
		'the very cell it pressed'
	).toBe(true);

	await page.unroute(lostFav);
	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toHaveCount(0);
	await expect
		.poll(() => row(page), 'carried along the band, back to the row')
		.toContain('Chapter 3');
	// What RETRY stored, put back for the next case.
	await expect(favOf(page)).not.toHaveText(was);
	await favOf(page).focus();
	await page.keyboard.press('Enter');
	await expect(favOf(page)).toHaveText(was);
});

test('PUT BACK on the upper of two bands puts the pad back on the row, not on the band that stays', async ({
	page
}) => {
	await open(page, world.short);
	const lostRate = (u: URL) => /^\/series\/\d+$/.test(u.pathname) && u.search === '?/rate';
	await page.route(lostRate, (route) => route.fulfill({ status: 500 }));
	await failFav(page);
	await page
		.getByRole('region', { name: 'About this series' })
		.getByRole('button', { name: 'Rate 3 of 10' })
		.focus();
	// OK on a half rates nothing on a TV; → does, and its save is the one lost.
	await page.keyboard.press('ArrowRight');
	await expect(page.locator('.stack .band')).toHaveCount(2);
	await page.locator('.panel .cta').focus();
	await page.keyboard.press('ArrowRight');
	const walk = await downToBand(page);
	expect(walk.reached).toBe(true);
	const left = walk.rows.at(-1)!;
	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toHaveCount(1);
	await expect.poll(() => row(page), 'the row ↓ left, though a band is still up').toBe(left);
	expect(await inBand(page)).toBe(false);
	await page.unroute(lostRate);
});

test('PUT BACK reached from the details column’s last stop gives the pad back to it', async ({
	page
}) => {
	await open(page, world.short);
	await page.evaluate(() => {
		const prose = Object.assign(document.createElement('div'), { id: 'prose-above' });
		prose.style.height = '400px';
		document.querySelector('.panel .tv-block')?.before(prose);
	});
	await failFav(page);
	const walk = await downToBand(page, 16);
	expect(walk.reached).toBe(true);
	expect(walk.rows.at(-1)).toBe('SHELVES');
	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toHaveCount(0);
	await expect.poll(() => row(page)).toBe('SHELVES');
	expect((await where(page)).col).toBe('panel');
});

test('a long list keeps ↓ with a band up, and from its last row, under the band, ↓ reaches the band and ↑ comes back', async ({
	page
}) => {
	await open(page);
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	// ↓ until the last row, or 80 presses: the list's 60 rows and its scroll steps.
	const columns: string[] = [];
	for (let i = 0; i < 80 && !(await row(page))?.includes('Chapter 60'); i++) {
		await page.keyboard.press('ArrowDown');
		columns.push((await where(page)).col);
	}
	expect(new Set(columns), '↓ stayed in the list').toEqual(new Set(['list']));
	const end = await where(page);
	expect(end.text).toContain('Chapter 60');
	expect(end.list.top, 'the list scrolled to reach it').toBeGreaterThan(0);
	await expect(page.locator('.stack .band')).toBeVisible();
	// The last row sits under the band at the column's real end, and the band
	// pinned over the column's foot counts as below it.
	const covered = await page.evaluate(
		() =>
			document.activeElement!.getBoundingClientRect().top >=
			document.querySelector('.stack .put')!.getBoundingClientRect().top
	);
	expect(covered, 'the band covers the whole last row').toBe(true);
	// The column may have a step of scroll left under its last row before its real end.
	const walk = await downToBand(page, 4);
	expect(walk.reached, `↓ reaches the band, past ${walk.rows.join(' | ')}`).toBe(true);
	expect(new Set(walk.rows), 'from the last row alone').toEqual(new Set([end.text]));
	expect(await row(page)).toMatch(/^PUT BACK/);
	await page.keyboard.press('ArrowUp');
	expect(await where(page), '↑ is back on the last row, the column where it was').toEqual(end);
});

test('PUT BACK reached again another way: ↑ takes the ordinary rule, not the row ↓ left long before', async ({
	page
}) => {
	await open(page);
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 80 && !(await row(page))?.includes('Chapter 60'); i++)
		await page.keyboard.press('ArrowDown');
	expect(await row(page)).toContain('Chapter 60');
	expect((await downToBand(page, 4)).reached, '↓ reaches the band').toBe(true);
	await page.keyboard.press('ArrowUp');
	const end = await where(page);
	expect(end.text, 'the way back, the once').toContain('Chapter 60');
	// Up the list until the last row has scrolled out of the column.
	for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowUp');
	const up = await where(page);
	expect(up.list.top, 'the list scrolled up').toBeLessThan(end.list.top);
	expect(
		await page.evaluate(() => {
			const last = [...document.querySelectorAll<HTMLElement>('.list-col .entry-btn')].find(
				(e) => e.innerText.trim().replace(/\s+/g, ' ') === '60 Chapter 60'
			)!;
			return (
				last.getBoundingClientRect().top >=
				document.querySelector('.list-col')!.getBoundingClientRect().bottom
			);
		}),
		'Chapter 60 is out of sight'
	).toBe(true);
	// Back on PUT BACK with no press on it (a click would put the save back): to
	// the layer a tap's focus is only a focusin, as this is.
	await page.locator('.stack .put').focus();
	expect(await row(page)).toMatch(/^PUT BACK/);
	await page.keyboard.press('ArrowUp');
	const now = await where(page);
	expect(now.text, 'not the row ↓ left long before').not.toContain('Chapter 60');
	expect(now.list.top, 'the list did not scroll back to its end').toBe(up.list.top);
	// What ↑ from PUT BACK gives with no way back: the nearest row above it, as drawn.
	expect(await rowNow(page), 'the row the ordinary rule gives').toBe('50 Chapter 50');
});

test('the band covers the details column’s last stop: ↓ there reaches the band, never the list, and ↑ comes back', async ({
	page
}) => {
	await open(page, world.short);
	// On a TV the column ends at the block (its rows are in MORE), well above
	// the band. Prose above the block stands in for a real series' long
	// identity and bands, so its last stop is at the column's foot, under the band.
	await page.evaluate(() => {
		const prose = Object.assign(document.createElement('div'), { id: 'prose-above' });
		prose.style.height = '400px';
		document.querySelector('.panel .tv-block')?.before(prose);
	});
	await failFav(page);
	// ↓ from FAV until the band: each press's place before it, and whether the
	// band covered the stop the last press left.
	const seenBefore: Awaited<ReturnType<typeof where>>[] = [];
	let covered = false;
	for (let i = 0; i < 16 && !(await inBand(page)); i++) {
		seenBefore.push(await where(page));
		covered = await page.evaluate(
			() =>
				document.activeElement!.getBoundingClientRect().bottom >
				document.querySelector('.stack .put')!.getBoundingClientRect().top
		);
		await page.keyboard.press('ArrowDown');
	}
	expect(new Set(seenBefore.map((w) => w.col)), 'through the panel alone, never the list').toEqual(
		new Set(['panel'])
	);
	expect(await inBand(page), 'a covered stop has the band below it').toBe(true);
	expect(await row(page)).toMatch(/^PUT BACK/);
	const end = seenBefore.at(-1)!;
	expect(end.text, 'from the column’s last stop').toBe('SHELVES');
	expect(end.panel.top, 'having read the column first').toBeGreaterThan(0);
	expect(end.panel.top + end.panel.client).toBeGreaterThanOrEqual(end.panel.scroll - 1);
	expect(covered, 'which the band covers').toBe(true);
	await page.keyboard.press('ArrowUp');
	expect(await where(page), '↑ is back on SHELVES').toEqual(end);
});

for (const rows of [6, 7] as const)
	test(`a list of ${rows} rows ${rows === 6 ? 'ends above the band' : 'runs under the band'} and reaches it, and ↑ goes back to its last row`, async ({
		page
	}) => {
		await open(page, rows === 6 ? world.six : world.seven);
		await failFav(page);
		await page.keyboard.press('ArrowRight');
		const walk = await downToBand(page);
		expect(walk.reached, walk.rows.join(' | ')).toBe(true);
		expect(walk.rows.at(-1), 'from the last row').toContain(`Chapter ${rows}`);
		expect(await row(page)).toMatch(/^PUT BACK/);
		await page.keyboard.press('ArrowUp');
		expect(await row(page), 'back on the row it left').toContain(`Chapter ${rows}`);
	});

test('two failed saves: ↓ reaches the upper band first, then the lower', async ({ page }) => {
	await open(page, world.short);
	const lostRate = (u: URL) => /^\/series\/\d+$/.test(u.pathname) && u.search === '?/rate';
	await page.route(lostRate, (route) => route.fulfill({ status: 500 }));
	await failFav(page);
	await page
		.getByRole('region', { name: 'About this series' })
		.getByRole('button', { name: 'Rate 3 of 10' })
		.focus();
	// OK on a half rates nothing on a TV; → does, and its save is the one lost.
	await page.keyboard.press('ArrowRight');
	await expect(page.locator('.stack .band')).toHaveCount(2);
	// → from a rating walks the rating's own cells, and → from FAV, low in the
	// column on a TV (the block under CONTINUE), meets the two bands' cells
	// first: the pad crosses from CONTINUE, above them.
	await page.locator('.panel .cta').focus();
	await page.keyboard.press('ArrowRight');
	expect((await where(page)).col, '→ crossed into the list').toBe('list');
	expect((await downToBand(page)).reached).toBe(true);
	const band = () =>
		page.evaluate(() => {
			const a = document.activeElement as HTMLElement;
			return [...document.querySelectorAll('.stack .band')].indexOf(a.closest('.band')!);
		});
	expect(await band(), 'the upper one').toBe(0);
	expect(await row(page)).toMatch(/^PUT BACK/);
	await page.keyboard.press('ArrowDown');
	expect(await band(), 'then the lower one').toBe(1);
	expect(await row(page)).toMatch(/^PUT BACK/);
});

test('two failed saves: ↑ from the lower band reaches the upper, and ↑ again the row ↓ left', async ({
	page
}) => {
	// The one world here where ↓ reaches the upper band first; ↓ from a row the
	// bands cover (the longer lists, the details column's foot) reaches the lower.
	await open(page, world.short);
	const lostRate = (u: URL) => /^\/series\/\d+$/.test(u.pathname) && u.search === '?/rate';
	await page.route(lostRate, (route) => route.fulfill({ status: 500 }));
	try {
		await failFav(page);
		await page
			.getByRole('region', { name: 'About this series' })
			.getByRole('button', { name: 'Rate 3 of 10' })
			.focus();
		await page.keyboard.press('ArrowRight');
		await expect(page.locator('.stack .band')).toHaveCount(2);
		await page.locator('.panel .cta').focus();
		await page.keyboard.press('ArrowRight');
		const walk = await downToBand(page);
		expect(walk.reached).toBe(true);
		const left = walk.rows.at(-1)!;
		const band = () =>
			page.evaluate(() => {
				const a = document.activeElement as HTMLElement;
				return [...document.querySelectorAll('.stack .band')].indexOf(a.closest('.band')!);
			});
		expect(await band(), 'the upper one').toBe(0);
		await page.keyboard.press('ArrowDown');
		expect(await band(), 'then the lower one').toBe(1);
		// Between the bands the pad never left their stops: the way back holds.
		await page.keyboard.press('ArrowUp');
		expect(await band(), '↑ is the upper band again').toBe(0);
		expect(await row(page)).toMatch(/^PUT BACK/);
		await page.keyboard.press('ArrowUp');
		expect(await inBand(page), '↑ leaves the bands').toBe(false);
		expect((await where(page)).text, 'for the row ↓ left').toBe(left);
		expect(await rowNow(page)).toMatch(/Chapter 3$/);
	} finally {
		await page.unroute(lostRate);
	}
});

/** Whether the pad is on a page of the PAGES grid. */
const onCell = (page: Page) =>
	page.evaluate(() => !!document.activeElement?.closest('[data-cell]'));

/**
 * The page menu's sheet, its last control and a failed save's stack, read once
 * every finite animation is done (the sheet rises): save-band-flow's
 * `stackAndBox`, in this file's own words, since a tv file imports from no flow
 * file.
 */
async function menuOnStack(page: Page) {
	await animationsDone(page);
	return page.evaluate(() => {
		const sheet = document.querySelector('.sheet[role="dialog"]')!;
		const controls = [...sheet.querySelectorAll<HTMLElement>('button, a[href]')].filter(
			(c) => c.getClientRects().length > 0
		);
		const last = controls.at(-1)!;
		const stack = document.querySelector('.stack:has(> .band[role="alert"])')!;
		const box = (e: Element) => {
			const r = e.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom, height: r.height };
		};
		return {
			sheet: box(sheet),
			last: { ...box(last), text: last.innerText.trim().replace(/\s+/g, ' ') },
			stack: box(stack),
			vh: innerHeight
		};
	});
}

/**
 * Last, as the file is serial: it ends with the band put back. A band on the
 * screen, and OK held on a page: the menu's panel ends on the stack, not under
 * it. The menu is a scope (`focusScope`, `force`), so the pad walks only it
 * while it is open: its last control is reached by ↓ inside it, and BACK
 * closes it before ↓ can reach PUT BACK (doc/FOCUS.md, "Scopes").
 */
test('a failed save’s band lifts the page menu, and its last control and PUT BACK are each reached with the remote', async ({
	page
}) => {
	// `open` waits on list rows; this column is a grid of pages.
	await page.goto(`${world.base}/series/${world.one}`);
	await expect(page.locator('.panel-col').first()).toBeVisible();
	await expect(page.locator('.list-col [data-cell="0"] a.open')).toBeVisible();
	await failFav(page);
	await page.keyboard.press('ArrowRight');
	for (let i = 0; i < 8 && !(await onCell(page)); i++) await page.keyboard.press('ArrowDown');
	expect(await onCell(page), 'the pad is on a page').toBe(true);

	// OK held: the menu opens on the page's state, not on a clock, and the
	// release chooses nothing.
	const at = page.url();
	const menu = page.getByRole('dialog', { name: /^Page \d+$/ });
	await page.keyboard.down('Enter');
	await expect(menu).toBeVisible();
	await page.keyboard.up('Enter');
	await expect(menu).toBeVisible();
	expect(page.url(), 'the release opened nothing').toBe(at);
	await expect(page.locator('.stack .band')).toHaveCount(1);

	const got = await menuOnStack(page);
	// The stack is up, a band tall, and whole on screen.
	expect(got.stack.height).toBeGreaterThanOrEqual(76);
	expect(Math.abs(got.stack.bottom - got.vh)).toBeLessThanOrEqual(1);
	// The panel ends on the stack's top, and its last control above it.
	expect(
		Math.abs(got.sheet.bottom - got.stack.top),
		'the panel ends on the stack'
	).toBeLessThanOrEqual(1);
	expect(got.last.bottom).toBeLessThanOrEqual(got.stack.top + 1);
	expect(got.last.top).toBeGreaterThanOrEqual(0);

	// ↓ inside the menu reaches its last control.
	for (let i = 0; i < 12 && (await row(page)) !== got.last.text; i++)
		await page.keyboard.press('ArrowDown');
	expect(await row(page), 'the menu’s last control').toBe(got.last.text);
	// And no further: the open menu keeps the pad, so ↓ never reaches the band.
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	expect(await inBand(page), 'the band is not reached from inside the menu').toBe(false);
	expect(await row(page)).toBe(got.last.text);

	// BACK closes the menu onto the page it was held on; then ↓ reaches PUT BACK.
	expect(await page.evaluate(() => window.tsundokuBack?.())).toBe(true);
	await expect(menu).toHaveCount(0);
	expect(await onCell(page), 'back on the page').toBe(true);
	const walk = await downToBand(page);
	expect(walk.reached, `↓ reached the band, past ${walk.rows.join(' | ')}`).toBe(true);
	expect(await row(page)).toMatch(/^PUT BACK/);
	await page.unroute(lostFav);
	await page.keyboard.press('Enter');
	await expect(page.locator('.stack .band')).toHaveCount(0);
});
