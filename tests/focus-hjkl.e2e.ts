import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { expect, test } from './fixtures';
import { E2E_TOKEN } from '../playwright.config';
import { startPreview } from './highlights-preview';
import { enterOn, tabTo } from './helpers/reader-keys';

/**
 * A keyboard's h j k l move focus as ← ↓ ↑ → do (doc/FOCUS.md, "h j k l"):
 * on the library grid, down a series screen, and on a search result, each
 * letter lands where its arrow lands from the same place. A letter typed
 * into the search box is typed, Shift+H is free, and a text reader's
 * selection keeps its own H. The readers take a key too: Enter on the text
 * reader's READING and the image reader's SETTINGS opens its sheet, a sheet
 * opened by a key takes focus and gives it back, READING holds Tab, the text
 * reader's CONTENTS opened by a key lands on the chapter being read, and in
 * incognito the text reader keeps only the L it still reads. Desktop only: the card is a computer's
 * keyboard, and a TV's own case (H on the image reader's controls) is in
 * tv-highlights-manga. The shared seed is only read here; the text reader's
 * case keeps a highlight, so it seeds a database of its own and serves the
 * build on a port the OS gives it.
 */

test.beforeEach(() => {
	test.skip(test.info().project.name !== 'desktop', 'a computer’s keyboard: the desktop project');
});

type Focused = { key: string; id: string | null; visible: boolean };

/** The focused thing: its `data-focus-id` where it has one, else its tag and words. */
async function focused(page: Page): Promise<Focused> {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return { key: '(nothing)', id: null, visible: false };
		const host = el.closest<HTMLElement>('[data-focus-id]');
		const id = host?.getAttribute('data-focus-id') ?? null;
		const words = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
		return {
			key: id ?? `${el.tagName}:${el.getAttribute('aria-label') ?? words}`,
			id,
			visible: el.matches(':focus-visible')
		};
	});
}

async function press(page: Page, key: string): Promise<Focused> {
	await page.keyboard.press(key);
	return focused(page);
}

/** Remember the focused element, to come back to it between the arrow and the letter. */
async function mark(page: Page): Promise<void> {
	await page.evaluate(() => {
		(window as unknown as { __from: Element | null }).__from = document.activeElement;
	});
}
async function backToMark(page: Page): Promise<void> {
	await page.evaluate(() => {
		((window as unknown as { __from: HTMLElement }).__from as HTMLElement).focus();
	});
}

const PAIRS = [
	['l', 'ArrowRight'],
	['j', 'ArrowDown'],
	['h', 'ArrowLeft'],
	['k', 'ArrowUp']
] as const;

/**
 * From the focused thing, each letter against its arrow: the arrow first,
 * then back, then the letter. Returns how many of the four moved at all, so
 * a caller can say the walk was not four non-moves agreeing.
 */
async function lettersMatchArrows(page: Page): Promise<number> {
	await mark(page);
	const from = await focused(page);
	let moved = 0;
	for (const [letter, arrow] of PAIRS) {
		const byArrow = await press(page, arrow);
		await backToMark(page);
		expect((await focused(page)).key).toBe(from.key);
		const byLetter = await press(page, letter);
		expect(byLetter.key, `${letter} lands where ${arrow} does`).toBe(byArrow.key);
		if (byLetter.key !== from.key) {
			moved++;
			expect(byLetter.visible, `${letter} draws the mark`).toBe(true);
		}
		await backToMark(page);
	}
	return moved;
}

/** Press ↓ until a library tile has focus (past the CONTINUE cards). */
async function gridFocus(page: Page): Promise<Focused> {
	await page.keyboard.press('ArrowDown');
	for (let i = 0; i < 14; i++) {
		const now = await focused(page);
		if (now.id?.startsWith('series-')) return now;
		await page.keyboard.press('ArrowDown');
	}
	throw new Error('the arrows never reached the grid');
}

test('on the library grid, h j k l land where ← ↓ ↑ → land, with the mark', async ({ page }) => {
	await page.goto('/?shelf=all&sort=title');
	await gridFocus(page);
	// A tile inside the grid, so all four ways have somewhere to go.
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowRight');
	const inside = await focused(page);
	expect(inside.id).toMatch(/^(series|work)-/);
	expect(await lettersMatchArrows(page)).toBe(4);
});

test('the first letter puts focus on the screen’s start, as the first arrow does', async ({
	page
}) => {
	await page.goto('/?shelf=all&sort=title');
	await expect(page.locator('[data-focus-id^="series-"]').first()).toBeVisible();
	expect((await focused(page)).key).toBe('(nothing)');
	const byArrow = await press(page, 'ArrowDown');
	expect(byArrow.key).not.toBe('(nothing)');
	await page.goto('/?shelf=all&sort=title');
	await expect(page.locator('[data-focus-id^="series-"]').first()).toBeVisible();
	expect((await press(page, 'j')).key).toBe(byArrow.key);
});

test('Shift+H on a tile moves nothing; h from the same tile does', async ({ page }) => {
	await page.goto('/?shelf=all&sort=title');
	await gridFocus(page);
	await page.keyboard.press('ArrowRight');
	const tile = await focused(page);
	expect((await press(page, 'Shift+H')).key).toBe(tile.key);
	// Caps Lock's H is the same key value, and is free the same way.
	expect((await press(page, 'H')).key).toBe(tile.key);
	// And the letter did reach the page: h from the same tile moves.
	expect((await press(page, 'h')).key).not.toBe(tile.key);
});

test('down a series screen from ▶ CONTINUE, j and k walk as ↓ and ↑ do', async ({ page }) => {
	await page.goto('/?shelf=all&sort=title');
	const tile = await gridFocus(page);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/series\/\d+/);
	await page.waitForLoadState('networkidle');
	const series = page.url();

	async function walk(first: string, key: string, steps: number): Promise<string[]> {
		await page.goto(series);
		await expect(page.locator('[data-focus-id="series-continue"]:visible').first()).toBeVisible();
		await page.waitForLoadState('networkidle');
		const start = await press(page, first);
		expect(start.id).toBe('series-continue');
		const seen = [start.key];
		for (let i = 0; i < steps; i++) seen.push((await press(page, key)).key);
		return seen;
	}

	const down = await walk('ArrowDown', 'ArrowDown', 6);
	// The walk left CONTINUE and went somewhere: through the bar and the rows.
	expect(new Set(down).size).toBeGreaterThan(3);
	expect(await walk('j', 'j', 6)).toEqual(down);

	// And back up, from the walk's end.
	async function upFrom(downKey: string, upKey: string): Promise<string[]> {
		await walk(downKey, downKey, 6);
		const seen: string[] = [];
		for (let i = 0; i < 6; i++) seen.push((await press(page, upKey)).key);
		return seen;
	}
	const up = await upFrom('ArrowDown', 'ArrowUp');
	expect(up).toContain('series-continue');
	expect(await upFrom('j', 'k')).toEqual(up);
	expect(tile.id).toMatch(/^series-/);
});

test('letters typed into search are typed, and on a result l moves as → does', async ({ page }) => {
	await page.goto('/search');
	const box = page.locator('input[type="search"]');
	await box.focus();
	await page.keyboard.type('hjkl');
	await expect(box).toHaveValue('hjkl');
	await expect(box).toBeFocused();
	await box.fill('');
	await page.keyboard.type('Hello');
	await expect(box).toHaveValue('Hello');
	await expect(box).toBeFocused();

	// A query with several results: ↓ leaves the single-line box for the first.
	await box.fill('no');
	const rows = page.getByRole('button', { name: /· TITLE$/ });
	await expect(rows.nth(2)).toBeVisible();
	await page.keyboard.press('ArrowDown');
	await expect(rows.first()).toBeFocused();
	// Down the results and across: each letter where its arrow goes.
	expect(await lettersMatchArrows(page)).toBeGreaterThan(0);
	await expect(box).toHaveValue('no');
});

/**
 * The readers on a computer, where their root is opted out of the layer.
 * A text reader with a selection: H keeps it (the reader's own key), with
 * focus on the page. The first letter with nothing focused would otherwise be
 * the first arrow's "focus the start", which must find no stop outside the
 * reader's opted-out root. And Enter on a control of the chrome (reached by
 * Escape, then Tab) presses it: the reader's own Enter is the TV's OK, and
 * must not cancel a button's activation. Seeds its own database: it keeps a
 * highlight and reading progress.
 */
test.describe('the readers on a computer', () => {
	test.describe.configure({ mode: 'serial', timeout: 60_000 });

	const port = new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});
	const scratch = join(tmpdir(), `tsundoku-e2e-focus-hjkl-${process.pid}`);
	const dbPath = join(scratch, 'library.sqlite');
	let server: ChildProcess | null = null;
	let base = '';

	test.use({ serviceWorkers: 'block', hasTouch: false, isMobile: false });

	test.beforeAll(async () => {
		if (test.info().project.name !== 'desktop') return;
		test.setTimeout(120_000);
		base = `http://localhost:${await port}`;
		rmSync(scratch, { recursive: true, force: true });
		mkdirSync(scratch, { recursive: true });
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		server = await startPreview(
			() =>
				spawn('npx', ['vite', 'preview', '--port', String(new URL(base).port), '--strictPort'], {
					env: {
						...process.env,
						DATABASE_PATH: dbPath,
						TSUNDOKU_TOKEN: E2E_TOKEN,
						TSUNDOKU_ANILIST: 'off',
						LIBRARY_ROOT: join(scratch, 'library'),
						TRASH_DIR: join(scratch, 'trash'),
						TSUNDOKU_HOME: join(scratch, 'home')
					},
					stdio: 'ignore'
				}),
			base,
			'the h j k l preview'
		);
	});

	test.afterAll(() => {
		server?.kill();
		server = null;
		rmSync(scratch, { recursive: true, force: true });
	});

	/** The seed's novel with a book behind it: the one the text reader opens. */
	function chapter(): number {
		const d = new Database(dbPath, { readonly: true });
		try {
			return (
				d
					.prepare(
						`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
						WHERE s.source = 'epub' AND e.matter = '' ORDER BY s.id, e.position LIMIT 1`
					)
					.get() as { id: number }
			).id;
		} finally {
			d.close();
		}
	}

	function quotes(): number {
		const d = new Database(dbPath, { readonly: true });
		try {
			return (
				d
					.prepare(
						`SELECT count(*) AS n FROM highlights WHERE kind = 'quote' AND deleted_at IS NULL`
					)
					.get() as { n: number }
			).n;
		} finally {
			d.close();
		}
	}

	/** Open the book and press and hold a word, as highlights-novel-frame does. */
	async function selectAWord(page: Page) {
		await page.goto(`${base}/read/${chapter()}?at=2.0`);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await page.waitForFunction(() => document.fonts.status === 'loaded');
		const p = await page.evaluate(() => {
			const b = document.querySelector<HTMLElement>('.blocks p')!;
			const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
			let t = walk.nextNode()!;
			while (t.textContent!.length < 4) t = walk.nextNode()!;
			const r = document.createRange();
			r.setStart(t, 2);
			r.setEnd(t, 3);
			const c = r.getClientRects()[0];
			return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
		});
		await page.mouse.move(p.x, p.y);
		await page.mouse.down();
		await page.waitForTimeout(550);
		await page.mouse.up();
		await expect(page.getByRole('toolbar', { name: 'Selection' })).toBeVisible();
	}

	test('h with a selection up keeps it, and moves no focus', async ({ page }) => {
		await selectAWord(page);
		const before = await focused(page);
		expect(quotes()).toBe(0);
		// The root names what its keydown reads now: H and N (a span can be
		// kept) and L (the book's language has a pack to look words up in).
		await expect(page.locator('.text-reader')).toHaveAttribute('data-focus-keeps', 'h n l');

		const kept = page.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().includes('/api/highlights')
		);
		await page.keyboard.press('h');
		expect((await kept).ok()).toBe(true);
		await expect(page.locator('.mk')).toHaveCount(1);
		expect(quotes()).toBe(1);
		expect((await focused(page)).key).toBe(before.key);
	});

	test('in incognito the text reader keeps only the L it still reads', async ({
		page,
		context
	}) => {
		// Incognito keeps nothing, so the reader's keydown reads no H or N: the
		// root must not hold them back from the layer either.
		await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: base }]);
		await selectAWord(page);
		await expect(page.getByRole('toolbar', { name: 'Selection' })).toContainText('INCOGNITO');
		await expect(page.locator('.text-reader')).toHaveAttribute('data-focus-keeps', 'l');
	});

	function firstOf(where: string): number {
		const d = new Database(dbPath, { readonly: true });
		try {
			return (
				d
					.prepare(
						`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
						WHERE ${where} AND e.matter = '' ORDER BY s.id, e.position LIMIT 1`
					)
					.get() as { id: number }
			).id;
		} finally {
			d.close();
		}
	}

	test('Enter on the text reader’s READING cell opens its sheet', async ({ page }) => {
		await page.goto(`${base}/read/${firstOf(`s.source = 'epub'`)}`);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await enterOn(page, /^(PAGED|SCROLL) · /);
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await expect(sheet).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
	});

	test('Enter on the image reader’s SETTINGS cell opens its sheet', async ({ page }) => {
		await page.goto(`${base}/read/${firstOf(`s.kind = 'manga'`)}?p=1`);
		await expect(page.locator('.stage [data-page]').first()).toBeVisible({ timeout: 15_000 });
		await enterOn(page, /SETTINGS ↑/);
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await expect(sheet).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
	});

	/** The focused thing's dialog, or its words when it is in none. */
	const focusIn = (page: Page) =>
		page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			if (!el || el === document.body) return '(nothing)';
			const d = el.closest('[role="dialog"]');
			return d
				? `in ${d.getAttribute('aria-label')}`
				: (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
		});

	for (const [reader, where, cell] of [
		['text', `s.source = 'epub'`, /^(PAGED|SCROLL) · /],
		['image', `s.kind = 'manga'`, /SETTINGS ↑/]
	] as const) {
		test(`the ${reader} reader’s sheet opened by a key takes focus, and gives it back`, async ({
			page
		}) => {
			await page.goto(`${base}/read/${firstOf(where)}${reader === 'image' ? '?p=1' : ''}`);
			await expect(
				page.locator(reader === 'image' ? '.stage [data-page]' : '.blocks p').first()
			).toBeVisible({ timeout: 15_000 });
			await enterOn(page, cell);
			const sheet = page.getByRole('dialog', { name: 'Reading settings' });
			await expect(sheet).toBeVisible();
			await expect.poll(() => focusIn(page)).toBe('in Reading settings');
			// On the choice in use, the sheet's declared start, not its first control.
			await expect(sheet.locator('[data-focus-start]')).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(sheet).toHaveCount(0);
			await expect.poll(() => focusIn(page)).toMatch(cell);
		});
	}

	/** The sheet's own Tab stops, in order: what the browser would walk inside it. */
	const tabStops = (page: Page, name: string) =>
		page.evaluate((name) => {
			const d = document.querySelector(`[role="dialog"][aria-label="${name}"]`)!;
			const all = d.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
			);
			return [...all]
				.filter((el) => el.getClientRects().length > 0 && !el.closest('[inert], [hidden]'))
				.map((el, i) => {
					el.dataset.tabStop = String(i);
					return i;
				}).length;
		}, name);
	const stopAt = (page: Page) =>
		page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.tabStop ?? null);

	for (const [reader, where, cell] of [
		['text', `s.source = 'epub'`, /^(PAGED|SCROLL) · /],
		['image', `s.kind = 'manga'`, /SETTINGS ↑/]
	] as const) {
		test(`the ${reader} reader’s READING holds Tab: past its last control to its first, and Shift+Tab back`, async ({
			page
		}) => {
			await page.goto(`${base}/read/${firstOf(where)}${reader === 'image' ? '?p=1' : ''}`);
			await expect(
				page.locator(reader === 'image' ? '.stage [data-page]' : '.blocks p').first()
			).toBeVisible({ timeout: 15_000 });
			await enterOn(page, cell);
			const sheet = page.getByRole('dialog', { name: 'Reading settings' });
			await expect.poll(() => focusIn(page)).toBe('in Reading settings');
			const n = await tabStops(page, 'Reading settings');
			expect(n, 'the sheet has controls to walk').toBeGreaterThan(1);
			const last = String(n - 1);
			await sheet.locator(`[data-tab-stop="${last}"]`).focus();
			await page.keyboard.press('Tab');
			expect(await stopAt(page), 'Tab past the last control lands on the first').toBe('0');
			expect(await focusIn(page)).toBe('in Reading settings');
			await page.keyboard.press('Shift+Tab');
			expect(await stopAt(page), 'Shift+Tab from the first lands on the last').toBe(last);
			await page.keyboard.press('Escape');
			await expect(sheet).toHaveCount(0);
		});
	}

	test('READING opened by a pointer holds Tab too, once focus is in it', async ({ page }) => {
		await page.goto(`${base}/read/${firstOf(`s.kind = 'manga'`)}?p=1`);
		await expect(page.locator('.stage [data-page]').first()).toBeVisible({ timeout: 15_000 });
		await page.keyboard.press('Escape');
		await expect(page.locator('footer.bottom')).toBeVisible();
		await page
			.locator('footer.bottom')
			.getByText(/SETTINGS ↑/)
			.click();
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await expect(sheet).toBeVisible();
		// A tap hands no focus over: the sheet opens where it is.
		expect(await focusIn(page)).not.toBe('in Reading settings');
		const n = await tabStops(page, 'Reading settings');
		await sheet.locator(`[data-tab-stop="${n - 1}"]`).focus();
		await page.keyboard.press('Tab');
		expect(await stopAt(page), 'Tab still wraps to the first').toBe('0');
	});

	test('a sheet that puts focus somewhere itself as it opens keeps it there', async ({ page }) => {
		// No sheet of the readers focuses anything but its declared start (the
		// clip's NOTE focuses its field, which is also its start), so this one
		// fakes it: as READING appears, focus goes to its last control, before
		// the frame in which the layer would hand it the declared start.
		await page.goto(`${base}/read/${firstOf(`s.kind = 'manga'`)}?p=1`);
		await expect(page.locator('.stage [data-page]').first()).toBeVisible({ timeout: 15_000 });
		await page.evaluate(() => {
			const seen = new MutationObserver(() => {
				const d = document.querySelector<HTMLElement>(
					'[role="dialog"][aria-label="Reading settings"]'
				);
				if (!d) return;
				seen.disconnect();
				const all = [...d.querySelectorAll<HTMLElement>('button:not([disabled]), input, select')];
				const last = all.filter((el) => el.getClientRects().length > 0).at(-1)!;
				last.dataset.ownFocus = '';
				last.focus();
			});
			seen.observe(document.body, { childList: true, subtree: true });
		});
		await enterOn(page, /SETTINGS ↑/);
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await expect(sheet).toBeVisible();
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
		);
		await expect(sheet.locator('[data-own-focus]')).toBeFocused();
		await expect(sheet.locator('[data-focus-start]')).not.toBeFocused();
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
	});

	test('the text reader’s CONTENTS opened by a key lands on the chapter being read', async ({
		page
	}) => {
		// The book's last chapter: never the list's first row, and never in the
		// fold the list makes of the chapters read before the one in progress.
		const d = new Database(dbPath, { readonly: true });
		const last = (
			d
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
					WHERE s.source = 'epub' AND e.matter = '' ORDER BY s.id, e.position DESC LIMIT 1`
				)
				.get() as { id: number }
		).id;
		d.close();
		await page.goto(`${base}/read/${last}`);
		await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
		await enterOn(page, /^CONTENTS$/);
		await expect(page.locator(`#entry-${last} .entry-btn`)).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.locator(`#entry-${last}`)).toHaveCount(0);
		await expect.poll(() => focusIn(page)).toBe('CONTENTS');
	});

	/** Every scroll offset on the page outside `dialog`, the page's own first. */
	const scrollsOutside = (page: Page, dialog: string) =>
		page.evaluate((dialog) => {
			const d = document.querySelector(dialog);
			const all = [document.scrollingElement as HTMLElement, ...document.querySelectorAll('*')];
			return all
				.filter((el): el is HTMLElement => el instanceof HTMLElement && !d?.contains(el))
				.filter((el) => el.scrollTop !== 0 || el.scrollLeft !== 0)
				.map((el) => `${el.tagName}.${el.className}: ${el.scrollTop},${el.scrollLeft}`);
		}, dialog);

	/** Whether `row` is wholly inside its scroller's clip, and on screen. */
	const inItsListsView = (row: Locator) =>
		row.evaluate((el) => {
			let s = el.parentElement;
			while (s && !['auto', 'scroll'].includes(getComputedStyle(s).overflowY)) s = s.parentElement;
			const clip = (s ?? document.documentElement).getBoundingClientRect();
			const r = el.getBoundingClientRect();
			const top = Math.max(clip.top, 0);
			const bottom = Math.min(clip.bottom, window.innerHeight);
			return r.top >= top - 1 && r.bottom <= bottom + 1;
		});

	test('CONTENTS opened by a key shows the chapter being read when the list opens on another', async ({
		page
	}) => {
		// The list opens on the series' current chapter (the unread one opened
		// last), which the chapter in the reader is not when an earlier one is
		// reopened: here the book's last chapter was opened later than anything.
		const d = new Database(dbPath);
		const ids = d
			.prepare(
				`SELECT e.id, e.read_at AS readAt, e.last_opened_at AS openedAt FROM entries e
					JOIN series s ON s.id = e.series_id
					WHERE s.source = 'epub' AND e.matter = '' ORDER BY s.id, e.position`
			)
			.all() as { id: number; readAt: number | null; openedAt: number | null }[];
		const reading = ids.find((e) => e.readAt === null)!;
		const latest = ids[ids.length - 1];
		const setOpened = d.prepare('UPDATE entries SET last_opened_at = ? WHERE id = ?');
		setOpened.run(Date.now() + 365 * 24 * 3600 * 1000, latest.id);
		try {
			expect(ids.indexOf(latest) - ids.indexOf(reading), 'far apart').toBeGreaterThan(10);
			await page.goto(`${base}/read/${reading.id}`);
			await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
			const before = await scrollsOutside(page, '.contents');
			await enterOn(page, /^CONTENTS$/);
			const row = page.locator(`#entry-${reading.id} .entry-btn`);
			await expect(row).toBeFocused();
			// The list scrolled itself to the other chapter as it mounted; the
			// focused row is in its scroller's view all the same.
			await expect(page.locator(`#entry-${latest.id}`)).toHaveCount(1);
			await expect.poll(() => inItsListsView(row)).toBe(true);
			// Nothing outside the sheet moves while it rises: the list scrolls
			// only itself, and the reveal of the focused row moves only the list.
			// text-reader-flow's key-path case reads every frame of that rise;
			// this case asserts where it ends.
			await expect
				.poll(() => scrollsOutside(page, '.contents'), { message: 'the reader did not scroll' })
				.toEqual(before);
			await page.keyboard.press('Escape');
			await expect(page.locator(`#entry-${reading.id}`)).toHaveCount(0);
		} finally {
			setOpened.run(latest.openedAt, latest.id);
			d.close();
		}
	});

	test('CONTENTS opened by a key shows the chapter being read when it lies below the list’s view', async ({
		page
	}) => {
		// The mirror of the case above: the list opens on an early chapter (the
		// unread one opened last), and the reader is on the book's last one, so
		// the row being read starts below the list's view, while the sheet is
		// still rising from under the screen's foot.
		const d = new Database(dbPath);
		const ids = d
			.prepare(
				`SELECT e.id, e.read_at AS readAt, e.last_opened_at AS openedAt FROM entries e
					JOIN series s ON s.id = e.series_id
					WHERE s.source = 'epub' AND e.matter = '' ORDER BY s.id, e.position`
			)
			.all() as { id: number; readAt: number | null; openedAt: number | null }[];
		const early = ids.find((e) => e.readAt === null)!;
		const reading = ids[ids.length - 1];
		const setOpened = d.prepare('UPDATE entries SET last_opened_at = ? WHERE id = ?');
		setOpened.run(Date.now() + 365 * 24 * 3600 * 1000, early.id);
		try {
			expect(ids.indexOf(reading) - ids.indexOf(early), 'far apart').toBeGreaterThan(10);
			const row = page.locator(`#entry-${reading.id} .entry-btn`);

			// Opened by a pointer, nothing hands the row focus or shows it: once
			// the sheet has risen, the list stands on the early chapter and the
			// row being read is below its clip.
			await page.goto(`${base}/read/${reading.id}`);
			await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
			await tabTo(page, /^CONTENTS$/);
			await page.locator(':focus').click();
			const sheet = page.locator('.contents');
			await expect(page.locator(`#entry-${early.id}`)).toHaveCount(1);
			await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
			expect(
				await row.evaluate((el) => {
					const clip = el.closest('.contents')!.getBoundingClientRect();
					return el.getBoundingClientRect().top - clip.bottom;
				}),
				'the row starts below the list’s view'
			).toBeGreaterThan(0);

			// Opened by a key, the row takes focus as the sheet rises, is scrolled
			// into the list's view, and nothing outside the sheet has moved.
			await page.goto(`${base}/read/${reading.id}`);
			await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
			const before = await scrollsOutside(page, '.contents');
			await enterOn(page, /^CONTENTS$/);
			await expect(row).toBeFocused();
			await expect(page.locator(`#entry-${early.id}`)).toHaveCount(1);
			await expect.poll(() => inItsListsView(row)).toBe(true);
			await expect
				.poll(() => scrollsOutside(page, '.contents'), { message: 'the reader did not scroll' })
				.toEqual(before);
			await page.keyboard.press('Escape');
			await expect(page.locator(`#entry-${reading.id}`)).toHaveCount(0);
		} finally {
			setOpened.run(early.openedAt, early.id);
			d.close();
		}
	});
});
