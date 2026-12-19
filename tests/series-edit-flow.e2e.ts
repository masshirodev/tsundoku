import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { createServer as tcp, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { revealOn } from './helpers/reveal';

/**
 * The edit page (doc/SERIES.md, "The edit page") end to end: its ways in, a
 * SAVE and its one UNDO at five sizes in both themes and by keyboard alone,
 * every way out with changes not saved, a change made on another device, the
 * source's newer words, no network, a series that goes while the page is open, a
 * hidden one, and no script. It writes, so it runs once (a `-flow`,
 * tablet-portrait), on a seeded database, a preview and a stand-in engine of its
 * own, on ports the OS gives; each case has a series of its own. What every
 * path does to a fact set here is tests/series-edit-db.spec.ts'.
 */
const work = mkdtempSync(join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-edit-'));
const dbPath = join(work, 'edit.sqlite');
const SOURCE = 'Open Source';
let preview: ChildProcess | null = null;
let engine: Server;
let BASE = '';
/** What the stand-in source says of the series at each address. */
const says = new Map<string, { title: string; description: string; status: number }>();

const freePort = () =>
	new Promise<number>((ok) => {
		const s = tcp();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => ok(port));
		});
	});

function db<T>(use: (d: Database.Database) => T): T {
	const d = new Database(dbPath);
	d.pragma('busy_timeout = 5000');
	try {
		return use(d);
	} finally {
		d.close();
	}
}
type Row = Record<string, string | number | null>;
const row = (id: number) =>
	db((d) => d.prepare(`SELECT * FROM series WHERE id = ?`).get(id) as Row);

let made = 0;
/** A series of the installed source, three chapters, one read. */
function series(title: string, over: Row = {}): number {
	const url = `/made/${++made}`;
	says.set(url, { title, description: 'What the source says.', status: 1 });
	return db((d) => {
		const root = (
			d.prepare(`SELECT id FROM roots WHERE name = 'Mihon' LIMIT 1`).get() as
				{ id: number } | undefined
		)?.id;
		const all: Row = {
			root_id:
				root ??
				Number(
					d.prepare(`INSERT INTO roots (name, path) VALUES ('Mihon', '/made-up/Mihon')`).run()
						.lastInsertRowid
				),
			title,
			kind: 'manga',
			source: SOURCE,
			status: 'ongoing',
			description: 'What the source says.',
			hue: 40,
			added_at: Date.UTC(2026, 10, 4),
			indexed_at: Date.UTC(2026, 10, 4),
			in_library: 1,
			origin_key: `mihon:77:${url}`,
			...over
		};
		const names = Object.keys(all);
		const id = Number(
			d
				.prepare(`INSERT INTO series (${names.join(', ')}) VALUES (${names.map((n) => `@${n}`)})`)
				.run(all).lastInsertRowid
		);
		for (let n = 1; n <= 3; n++)
			d.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, source_url, read_at) VALUES (?, ?, ?, 0, ?, ?)`
			).run(id, n, `Ch. ${n}`, `${url}/${n}`, n === 1 ? 5 : null);
		return id;
	});
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	engine = createServer((req, res) => {
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as { method?: string; mangaData?: { url: string } };
			const url = b.mangaData?.url ?? '';
			const json = (v: unknown) =>
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
			if (b.method === 'getDetailsManga') return json({ url, ...says.get(url) });
			if (b.method === 'getChapterList')
				return json(
					[3, 2, 1].map((n) => ({
						url: `${url}/${n}`,
						name: `Chapter ${n}`,
						scanlator: null,
						chapter_number: n
					}))
				);
			res.writeHead(404).end('{}');
		});
	});
	await new Promise<void>((ok) => engine.listen(0, '127.0.0.1', ok));
	const env = { ...process.env, DATABASE_PATH: dbPath, LIBRARY_ROOT: join(work, 'library') };
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	db((d) => {
		d.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES ('e2e.open', ?, 'manga', 1, '1.6.1', '1.6', ?, 0, 0, '')`
		).run(SOURCE, 'a'.repeat(64));
		d.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES ('77', 'e2e.open', ?, 'en', 'https://example.org')`
		).run(SOURCE);
	});
	const port = await freePort();
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...env,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			COVER_DIR: join(work, 'covers'),
			TSUNDOKU_HOME: join(work, 'home'),
			BACKUP_DIR: join(work, 'backups'),
			TSUNDOKU_ANILIST: 'off',
			ENGINE_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}`,
			ENGINE_TOKEN: 't'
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
	throw new Error('the edit preview never answered');
});
test.afterAll(async () => {
	preview?.kill();
	engine.closeAllConnections();
	await new Promise((ok) => engine.close(ok));
	rmSync(work, { recursive: true, force: true });
});

// ---- the screens ---------------------------------------------------------------------------

const heading = (page: Page) => page.locator('.panel h1');
const way = (page: Page) =>
	page.locator('header[aria-label="Series"]').getByRole('link', { name: /^Edit its title/ });
const sheet = (page: Page) => page.getByRole('dialog', { name: /NOT SAVED/ });
const save = (page: Page) => page.getByRole('button', { name: /^SAVE( \d)?$/ });
const titleField = (page: Page) => page.getByLabel('TITLE', { exact: true });
const synopsis = (page: Page) => page.locator('#edit-description-field');
const cell = (page: Page, name: string) =>
	page.locator('[data-status-cells]').getByRole('button', { name, exact: true });
const onSeries = (page: Page, id: number) =>
	expect(page).toHaveURL(new RegExp(`/series/${id}(\\?.*)?$`));
const onEdit = (page: Page, id: number) => expect(page).toHaveURL(`${BASE}/series/${id}/edit`);

/** From the series screen, by its EDIT. */
async function edit(page: Page, id: number, from = '') {
	await page.goto(`${BASE}/series/${id}${from}`);
	await way(page).click();
	await onEdit(page, id);
	await expect(titleField(page)).toBeVisible();
}
/** What a save from another device does: its own page, its own SAVE. */
async function elsewhere(page: Page, id: number, title: string) {
	const other = await page.context().newPage();
	await other.goto(`${BASE}/series/${id}/edit`);
	await other.waitForLoadState('networkidle');
	await titleField(other).fill(title);
	await save(other).click();
	await onSeries(other, id);
	await other.close();
}

// ---- save and UNDO ---------------------------------------------------------------------------

for (const [name, width, height] of [
	['desktop', 1440, 900],
	['a phone at 360', 360, 780],
	['a phone at 412', 412, 892],
	['a tablet upright', 800, 1280],
	['a tablet on its side', 1280, 800]
] as const)
	for (const theme of ['dark', 'light'] as const)
		test(`${name}, ${theme}: edits, saves as a whole, and one UNDO puts it all back`, async ({
			page,
			context
		}) => {
			await context.addCookies([{ name: 'tsundoku_theme', value: theme, url: BASE }]);
			await page.setViewportSize({ width, height });
			const id = series(`Glass Orchard ${width} ${theme}`);
			const before = row(id);
			await edit(page, id);
			await expect(save(page)).toBeDisabled();
			await titleField(page).fill('  The Glass   Orchard ');
			await page.getByLabel('ANOTHER NAME').fill('Orchard');
			await page.keyboard.press('Enter');
			await expect(page.locator('[data-name="Orchard"]')).toContainText('ADDED · NOT SAVED YET');
			await synopsis(page).fill('One line.\nAnother.');
			await cell(page, 'CANCELLED').click();
			await expect(page.locator('.band', { hasText: '4 CHANGES NOT SAVED' })).toContainText(
				'TITLE, OTHER NAMES, SYNOPSIS, STATUS · SAVE WRITES THEM TOGETHER'
			);
			await page.screenshot({ path: join(work, `${width}-${theme}.png`), fullPage: true });
			await save(page).click();

			await onSeries(page, id);
			await expect(heading(page)).toHaveText('The Glass Orchard');
			const band = page.locator('.band', {
				hasText: 'EDITED · TITLE, OTHER NAMES, SYNOPSIS, STATUS'
			});
			await expect(band).toContainText(`WAS GLASS ORCHARD ${width} ${theme.toUpperCase()}`);
			expect(row(id)).toMatchObject({
				title: 'The Glass Orchard',
				alt_titles: JSON.stringify([`Glass Orchard ${width} ${theme}`, 'Orchard']),
				description: 'One line.\nAnother.',
				status: 'cancelled',
				hue: 40
			});
			await band.getByRole('button', { name: 'UNDO' }).click();
			await expect(page.locator('.band', { hasText: 'PUT BACK · ' })).toContainText(
				'NOTHING ELSE CHANGED'
			);
			await expect(heading(page)).toHaveText(`Glass Orchard ${width} ${theme}`);
			expect(row(id)).toEqual(before);
			// The page saved is not behind: back leaves the series.
			await page.goBack();
			await expect(page).not.toHaveURL(/\/edit$/);
		});

test('by keyboard alone: in, a title, a status, SAVE, UNDO', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const id = series('Keys Alone');
	await page.goto(`${BASE}/series/${id}`);
	const tabTo = async (done: () => Promise<boolean>) => {
		for (let i = 0; i < 80 && !(await done()); i++) await page.keyboard.press('Tab');
		expect(await done()).toBe(true);
	};
	const focused = (sel: ReturnType<Page['locator']>) => () =>
		sel.evaluate((n) => n === document.activeElement);
	await tabTo(focused(way(page)));
	await page.keyboard.press('Enter');
	await onEdit(page, id);
	await tabTo(focused(titleField(page)));
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('Typed By Key');
	await tabTo(focused(cell(page, 'FINISHED')));
	await page.keyboard.press('Space');
	await expect(cell(page, 'FINISHED')).toHaveAttribute('aria-pressed', 'true');
	// SAVE is the page's first stops again, from the last.
	await page.keyboard.press('ControlOrMeta+Home');
	for (let i = 0; i < 80 && !(await focused(save(page))()); i++)
		await page.keyboard.press('Shift+Tab');
	await page.keyboard.press('Enter');
	await onSeries(page, id);
	const undo = page.locator('.band').getByRole('button', { name: 'UNDO' });
	await expect(undo).toBeVisible();
	await tabTo(focused(undo));
	await page.keyboard.press('Enter');
	await expect(page.locator('.band', { hasText: 'PUT BACK · KEYS ALONE, ONGOING' })).toBeVisible();
});

test('a saved name holds through a reload, and the library and the search know it, by the old one too', async ({
	page
}) => {
	const id = series('Lantern Keeper');
	await edit(page, id);
	await titleField(page).fill('Lantern Keeper: Complete');
	await titleField(page).press('Enter');
	await onSeries(page, id);
	await expect(page.locator('.band', { hasText: 'EDITED · TITLE' })).toBeVisible();
	await page.reload();
	await expect(heading(page)).toHaveText('Lantern Keeper: Complete');
	// The band was the answer to the save, not a state.
	await expect(page.locator('.band', { hasText: 'EDITED · ' })).toHaveCount(0);
	await page.goto(`${BASE}/?sort=title`);
	await expect(page.locator('.grid .tile', { hasText: 'Lantern Keeper: Complete' })).toHaveCount(1);
	for (const q of ['Keeper: Complete', 'Lantern Keeper']) {
		await page.goto(`${BASE}/search?q=${encodeURIComponent(q)}`);
		await expect(page.locator('.hits .hit', { hasText: 'Lantern Keeper: Complete' })).toBeVisible();
	}
});

test('the band goes when the screen is left, and by its ✕', async ({ page }) => {
	const id = series('Band Once');
	await edit(page, id);
	await cell(page, 'ON HIATUS').click();
	await save(page).click();
	const band = page.locator('.band', { hasText: 'EDITED · STATUS' });
	await expect(band).toContainText('WAS ONGOING');
	await way(page).click();
	await onEdit(page, id);
	await page.goBack();
	await onSeries(page, id);
	await expect(heading(page)).toBeVisible();
	await expect(band).toHaveCount(0);

	await way(page).click();
	await cell(page, 'FINISHED').click();
	await save(page).click();
	await expect(band).toBeVisible();
	await band.getByRole('button', { name: 'Dismiss' }).click();
	await expect(band).toHaveCount(0);
});

test('an empty title is said at its field, and SAVE waits for one', async ({ page }) => {
	const id = series('Needs A Name');
	await edit(page, id);
	await titleField(page).fill('   ');
	await expect(page.getByText('✕ A SERIES NEEDS A NAME · SAVE WAITS FOR ONE')).toBeVisible();
	await expect(page.getByText('SAVE WAITS FOR A TITLE')).toBeVisible();
	await expect(save(page)).toBeDisabled();
	await titleField(page).press('Enter');
	await onEdit(page, id);
	expect(row(id).title).toBe('Needs A Name');
	await titleField(page).fill('Needs A Name');
	await expect(page.getByText(/NOT SAVED/)).toHaveCount(0);
});

test('an UNDO a later save has overtaken leaves that one, and says so', async ({ page }) => {
	const id = series('Overtaken');
	await edit(page, id);
	await titleField(page).fill('Overtaken (2nd)');
	await cell(page, 'FINISHED').click();
	await save(page).click();
	await expect(page.locator('.band', { hasText: 'EDITED · TITLE, STATUS' })).toBeVisible();
	await elsewhere(page, id, 'Overtaken (3rd)');
	await page.getByRole('button', { name: 'UNDO' }).click();
	const band = page.locator('.band', { hasText: 'PUT BACK · ONGOING' });
	await expect(band).toContainText('TITLE CHANGED SINCE · LEFT AS IT IS');
	expect(row(id)).toMatchObject({ title: 'Overtaken (3rd)', status: 'ongoing' });
});

// ---- the ways in -------------------------------------------------------------------------------

test.describe('each way in, and back from it', () => {
	/** Opens the page for `id` from a screen of the app's, or by its address; answers that screen. */
	const ways = {
		'the series': async (page: Page, id: number) => {
			await page.goto(`${BASE}/?sort=title`);
			await page.goto(`${BASE}/series/${id}?from=continue`);
			await way(page).click();
			return new RegExp(`/series/${id}\\?from=continue$`);
		},
		'the library': async (page: Page, id: number) => {
			await page.goto(`${BASE}/?sort=title`);
			await page
				.locator('.grid .tile', { hasText: String(row(id).title) })
				.click({ button: 'right' });
			await page
				.getByRole('dialog')
				.getByRole('link', { name: /^Edit its title/ })
				.click();
			return /\/\?sort=title$/;
		},
		'the search': async (page: Page, id: number) => {
			const q = encodeURIComponent(String(row(id).title));
			await page.goto(`${BASE}/search?q=${q}`);
			await page
				.locator('.hits .hit', { hasText: String(row(id).title) })
				.first()
				.click();
			await page
				.getByRole('dialog')
				.getByRole('link', { name: /^Edit its title/ })
				.click();
			return /\/search\?q=/;
		}
	};
	for (const [name, open] of Object.entries(ways)) {
		test(`${name}: ← and CANCEL go back to it, and so does the browser`, async ({ page }) => {
			const id = series(`Way In ${name} A`);
			for (const leave of ['←', 'CANCEL', 'back']) {
				const behind = await open(page, id);
				await onEdit(page, id);
				await expect(titleField(page)).toBeVisible();
				if (leave === '←') await page.locator('[data-edit-page] .back').click();
				else if (leave === 'CANCEL') await page.getByRole('link', { name: 'CANCEL' }).click();
				else await page.goBack();
				await expect(page).toHaveURL(behind);
			}
		});
		test(`${name}: SAVE lands on the series with its band, and back never on the page`, async ({
			page
		}) => {
			const id = series(`Way In ${name} B`);
			const behind = await open(page, id);
			await onEdit(page, id);
			await titleField(page).fill(`Way In ${name} Saved`);
			await save(page).click();
			await onSeries(page, id);
			await expect(page.locator('.band', { hasText: 'EDITED · TITLE' })).toBeVisible();
			if (name === 'the series') await expect(page).toHaveURL(behind);
			await page.goBack();
			if (name !== 'the series') await expect(page).toHaveURL(behind);
			await expect(page).not.toHaveURL(/\/edit$/);
		});
	}

	test('an address typed: ← and CANCEL open the series in its place, and SAVE too', async ({
		page
	}) => {
		const id = series('Way In Typed');
		for (const leave of ['.back', '.cancel']) {
			await page.goto('about:blank');
			await page.goto(`${BASE}/series/${id}/edit`);
			await page.locator(`[data-edit-page] ${leave}`).click();
			await onSeries(page, id);
		}
		await page.goto(`${BASE}/series/${id}/edit`);
		await titleField(page).fill('Way In Typed, Saved');
		await save(page).click();
		await onSeries(page, id);
		await expect(heading(page)).toHaveText('Way In Typed, Saved');
	});

	test('the series’ own ← still goes where it went', async ({ page }) => {
		const id = series('Keeps Its Way');
		await page.goto(`${BASE}/history`);
		await page.goto(`${BASE}/series/${id}?from=history`);
		await way(page).click();
		await titleField(page).fill('Keeps Its Way, Saved');
		await save(page).click();
		await expect(page).toHaveURL(`${BASE}/series/${id}?from=history`);
		await expect(page.locator('header[aria-label="Series"] .back')).toContainText('HISTORY');
	});
});

// ---- leaving -----------------------------------------------------------------------------------

test.describe('leaving with changes not saved', () => {
	test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 } });

	async function changed(page: Page, name: string) {
		const id = series(name);
		await edit(page, id);
		await titleField(page).fill(`${name}, Typed`);
		return id;
	}

	const exits: Record<string, (page: Page) => Promise<unknown>> = {
		'←': (p) => p.locator('[data-edit-page] .back').click(),
		CANCEL: (p) => p.getByRole('link', { name: 'CANCEL' }).click(),
		'a link in group 06': (p) => p.getByRole('link', { name: /^TAGS AND SHELVES/ }).click(),
		'the app’s own navigation': (p) =>
			p
				.getByRole('link', { name: /^HISTORY/ })
				.first()
				.click(),
		'the browser’s back': (p) => p.evaluate(() => history.back())
	};
	for (const [name, exit] of Object.entries(exits))
		test(`${name} asks; KEEP EDITING stays with the focus, LEAVE goes on`, async ({ page }) => {
			const id = await changed(page, `Leaving ${Object.keys(exits).indexOf(name)}`);
			await exit(page);
			await expect(sheet(page)).toContainText('1 CHANGE NOT SAVED');
			await sheet(page).getByRole('button', { name: 'KEEP EDITING' }).click();
			await expect(sheet(page)).toHaveCount(0);
			await onEdit(page, id);
			await expect(titleField(page)).toHaveValue(/, Typed$/);
			// Focus goes back to what it was on, never to nothing.
			expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
			await exit(page);
			await sheet(page).getByRole('button', { name: 'LEAVE WITHOUT SAVING' }).click();
			await expect(page).not.toHaveURL(/\/edit$/);
			if (name === 'the app’s own navigation') await expect(page).toHaveURL(/\/history$/);
			else await onSeries(page, id);
			expect(row(id).title).not.toContain('Typed');
		});

	test('the browser’s forward asks too, and goes forward after', async ({ page }) => {
		const id = series('Leaving Forward');
		await edit(page, id);
		await page.getByRole('link', { name: /^DIRECTION/ }).click();
		await onSeries(page, id);
		await page.goBack();
		await onEdit(page, id);
		await titleField(page).fill('Typed Then Forward');
		await page.evaluate(() => history.forward());
		await sheet(page).getByRole('button', { name: 'LEAVE WITHOUT SAVING' }).click();
		await onSeries(page, id);
	});

	test('three screens deep, LEAVE goes back one and not two', async ({ page }) => {
		const id = series('Leaving Deep');
		await page.goto(`${BASE}/?sort=title`);
		await page.locator('.grid .tile', { hasText: 'Leaving Deep' }).click();
		await onSeries(page, id);
		await way(page).click();
		await onEdit(page, id);
		await titleField(page).fill('Dropped');
		await page.evaluate(() => history.back());
		await sheet(page).getByRole('button', { name: 'KEEP EDITING' }).click();
		await page.evaluate(() => history.back());
		await sheet(page).getByRole('button', { name: 'LEAVE WITHOUT SAVING' }).click();
		await onSeries(page, id);
		await expect(heading(page)).toHaveText('Leaving Deep');
		// And it was a step back, not the series opened on top of the page.
		await page.goBack();
		await expect(page).toHaveURL(/\/\?sort=title$/);
	});

	test('back while the sheet is up closes it, and Escape does', async ({ page }) => {
		const id = await changed(page, 'Leaving Twice');
		await page.evaluate(() => history.back());
		await expect(sheet(page)).toBeVisible();
		await page.evaluate(() => history.back());
		await expect(sheet(page)).toHaveCount(0);
		await onEdit(page, id);
		await page.evaluate(() => history.back());
		await expect(sheet(page)).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet(page)).toHaveCount(0);
		await onEdit(page, id);
	});

	test('a reload is asked about in the browser’s own words', async ({ page }) => {
		const id = await changed(page, 'Leaving By Reload');
		const asked: string[] = [];
		page.on('dialog', (d) => {
			asked.push(d.type());
			void d.dismiss();
		});
		await page.evaluate(() => location.reload());
		await expect.poll(() => asked).toEqual(['beforeunload']);
		await onEdit(page, id);
		await expect(titleField(page)).toHaveValue('Leaving By Reload, Typed');
	});

	test('a change typed back to what it was is none: nothing asks', async ({ page }) => {
		const id = await changed(page, 'Leaving Clean');
		await cell(page, 'FINISHED').click();
		await cell(page, 'FINISHED').click();
		await titleField(page).fill('Leaving Clean');
		await page.locator('[data-edit-page] .back').click();
		await onSeries(page, id);
	});

	test('SAVE AND LEAVE saves and goes where the person was going; the band waits for the series', async ({
		page
	}) => {
		const id = await changed(page, 'Leaving Saved');
		await page
			.getByRole('link', { name: /^HISTORY/ })
			.first()
			.click();
		await sheet(page).getByRole('button', { name: 'SAVE AND LEAVE' }).click();
		await expect(page).toHaveURL(/\/history$/);
		expect(row(id).title).toBe('Leaving Saved, Typed');
		await page.goBack();
		await onEdit(page, id);
		await page.goBack();
		await onSeries(page, id);
		await expect(page.locator('.band', { hasText: 'EDITED · TITLE' })).toBeVisible();
	});

	test('a screen loaded before the save, by a link hovered, is not the one shown after it', async ({
		page
	}) => {
		const id = await changed(page, 'Leaving Preloaded');
		const loaded = page.waitForResponse((r) => r.url().includes(`/series/${id}/__data.json`));
		await page.locator('[data-edit-page] .back').hover();
		await loaded;
		await page.locator('[data-edit-page] .back').click();
		await sheet(page).getByRole('button', { name: 'SAVE AND LEAVE' }).click();
		await onSeries(page, id);
		await expect(heading(page)).toHaveText('Leaving Preloaded, Typed');
	});

	test('SAVE AND LEAVE that is refused stays, with the choice to make', async ({ page }) => {
		const id = await changed(page, 'Leaving Refused');
		await elsewhere(page, id, 'From Another Device');
		await page.locator('[data-edit-page] .back').click();
		await sheet(page).getByRole('button', { name: 'SAVE AND LEAVE' }).click();
		await expect(page.locator('[data-conflict="title"]')).toBeVisible();
		await expect(sheet(page)).toHaveCount(0);
		await onEdit(page, id);
		// And with no title there is nothing to save: only the other two answers.
		await page.getByRole('button', { name: 'KEEP THIS ONE' }).click();
		await titleField(page).fill('');
		await page.locator('[data-edit-page] .back').click();
		await expect(sheet(page).getByRole('button', { name: 'SAVE AND LEAVE' })).toBeDisabled();
	});
});

// ---- when things go wrong -----------------------------------------------------------------------

test.describe('a change made on another device since the page opened', () => {
	async function met(page: Page, name: string) {
		const id = series(name);
		await edit(page, id);
		await titleField(page).fill('Typed Here');
		await synopsis(page).fill('Typed here too.');
		await elsewhere(page, id, 'Typed There');
		await save(page).click();
		const box = page.locator('[data-conflict="title"]');
		await expect(box).toContainText('TITLE CHANGED ON ANOTHER DEVICE AT ');
		await expect(box).toContainText('NOTHING WAS SAVED');
		await expect(box).toContainText('Typed There');
		await expect(box).toContainText('Typed Here');
		expect(row(id)).toMatchObject({ title: 'Typed There', description: 'What the source says.' });
		await expect(save(page)).toBeDisabled();
		await expect(box.getByRole('button', { name: 'KEEP THE OTHER' })).toBeFocused();
		return id;
	}

	test('KEEP THE OTHER takes its value, and the rest saves as typed', async ({ page }) => {
		const id = await met(page, 'Conflict Theirs');
		await page.getByRole('button', { name: 'KEEP THE OTHER' }).click();
		await expect(titleField(page)).toHaveValue('Typed There');
		await expect(page.locator('#edit-title')).toContainText('SET HERE');
		await save(page).click();
		await onSeries(page, id);
		expect(row(id)).toMatchObject({ title: 'Typed There', description: 'Typed here too.' });
		await expect(page.locator('.band', { hasText: 'EDITED · SYNOPSIS' })).toBeVisible();
	});

	test('KEEP THIS ONE saves what was typed over it', async ({ page }) => {
		const id = await met(page, 'Conflict Mine');
		await page.getByRole('button', { name: 'KEEP THIS ONE' }).click();
		await expect(titleField(page)).toHaveValue('Typed Here');
		await save(page).click();
		await onSeries(page, id);
		expect(row(id)).toMatchObject({ title: 'Typed Here', description: 'Typed here too.' });
		// UNDO is of this save: back to the other device's title.
		await page.getByRole('button', { name: 'UNDO' }).click();
		await expect(heading(page)).toHaveText('Typed There');
	});

	test('a refresh of the page’s data never moves what is typed', async ({ page, context }) => {
		await revealOn(context, BASE);
		const id = series('Typed Through');
		await edit(page, id);
		await titleField(page).fill('Still Typing');
		await page.getByLabel('ANOTHER NAME').fill('Half a na');
		await elsewhere(page, id, 'Moved Under It');
		// HIDE AGAIN goes to the library, so it is asked about; staying reads the page's data again.
		await page.getByRole('button', { name: 'HIDE AGAIN' }).click();
		const refreshed = page.waitForResponse((r) => r.url().includes('/edit/__data.json'));
		await sheet(page).getByRole('button', { name: 'KEEP EDITING' }).click();
		await refreshed;
		await expect(page.getByRole('button', { name: 'HIDE AGAIN' })).toHaveCount(0);
		await expect(titleField(page)).toHaveValue('Still Typing');
		await expect(page.getByLabel('ANOTHER NAME')).toHaveValue('Half a na');
	});
});

test('the source’s newer words: offered, taken, or kept off, and a REFRESH never writes over what is set here', async ({
	page
}) => {
	const id = series('Salt Road');
	const url = String(row(id).origin_key).slice('mihon:77:'.length);
	const refresh = async () => {
		await page.goto(`${BASE}/series/${id}`);
		await page
			.getByRole('button', { name: /REFRESH/ })
			.first()
			.click();
		// Its band is drawn once the screen's data has come again. Until then a link
		// pressed is dropped by that load (SvelteKit's, after any form of any screen).
		await expect(page.getByText('NOTHING NEW', { exact: true })).toBeVisible();
	};
	await edit(page, id);
	await expect(page.locator('#edit-title')).toContainText('THE SAME AS OPEN SOURCE’S TITLE');
	await titleField(page).fill('My Salt Road');
	await synopsis(page).fill('My words.');
	await cell(page, 'ON HIATUS').click();
	await save(page).click();
	await onSeries(page, id);

	says.set(url, { title: 'Salt Road II', description: 'Newer words.', status: 2 });
	await refresh();
	await expect(heading(page)).toHaveText('My Salt Road');
	await way(page).click();
	await expect(page.locator('#edit-title')).toContainText('OPEN SOURCE HAS ANOTHER TITLE NOW');
	const about = page.locator('[data-source-row="description"]');
	await expect(about).toContainText('OPEN SOURCE HAS OTHER WORDS');
	await expect(about).toContainText('Newer words.');
	await expect(page.locator('[data-source-row="status"]')).toContainText(
		'OPEN SOURCE SAYS FINISHED'
	);
	await about.getByRole('button', { name: 'USE THEIRS' }).click();
	await expect(synopsis(page)).toHaveValue('Newer words.');
	await page
		.locator('[data-source-row="title"]')
		.getByRole('button', { name: 'KEEP THESE' })
		.click();
	await save(page).click();
	await onSeries(page, id);
	expect(row(id)).toMatchObject({
		title: 'My Salt Road',
		source_title: 'Salt Road II',
		description: 'Newer words.',
		description_set_at: null
	});
	// Kept: not offered again until the source says something else.
	await refresh();
	await way(page).click();
	await expect(page.locator('#edit-title')).toContainText('OPEN SOURCE’S OWN TITLE');
	await page
		.locator('[data-source-row="title"]')
		.getByRole('button', { name: 'USE THE SOURCE’S' })
		.click();
	await save(page).click();
	await onSeries(page, id);
	await expect(heading(page)).toHaveText('Salt Road II');
	says.set(url, { title: 'Salt Road III', description: 'Newest.', status: 2 });
	await refresh();
	await expect(heading(page)).toHaveText('Salt Road III');
});

/**
 * A link pressed while a form's answer reloads the screen (src/lib/refresh.ts,
 * `retryDroppedLinks`). REFRESH's `update()` reads the screen's data again and
 * then reads it once more: a link pressed during the first is taken over by
 * the second, which SvelteKit's `invalidateAll` does to any navigation in
 * flight. The loads are slowed so the press lands in that window every time.
 * The worker is blocked: it answers `__data.json` out of `page.route`'s sight.
 */
test.describe('a link pressed the moment a form answers', () => {
	test.use({ serviceWorkers: 'block' });

	/**
	 * The series' data a little slow and the edit page's slower, from `on()`.
	 * `edits` counts the edit page's data asked for, `delivered` those answered:
	 * a retry is a second ask.
	 */
	async function slowed(page: Page, id: number) {
		const seen = { on: false, edits: 0, delivered: 0 };
		const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
		await page.route(`**/series/${id}/__data.json*`, async (r) => {
			if (seen.on) await wait(500);
			await r.continue().catch(() => {});
		});
		await page.route(`**/series/${id}/edit/__data.json*`, async (r) => {
			seen.edits++;
			if (seen.on) await wait(1_500);
			await r.continue().catch(() => {});
			seen.delivered++;
		});
		return { seen, on: () => (seen.on = true) };
	}
	/** Presses REFRESH and waits for its answer only, not for the screen it reloads. */
	async function refreshAnswered(page: Page) {
		const answered = page.waitForResponse((r) => r.url().includes('?/refresh'));
		await page
			.getByRole('button', { name: /REFRESH/ })
			.first()
			.click();
		await answered;
	}
	/**
	 * The edit page's one load answered and left behind, and no second asked
	 * over a window longer than a retry's own slowed load would take to begin.
	 */
	async function notAgain(page: Page, seen: { edits: number; delivered: number }, url: RegExp) {
		await expect.poll(() => seen.delivered).toBe(1);
		await page.waitForTimeout(2_000);
		expect(seen.edits).toBe(1);
		await expect(page).toHaveURL(url);
	}

	test('EDIT pressed at REFRESH’s answer opens the edit page', async ({ page }) => {
		const id = series('Pressed At Once');
		await page.goto(`${BASE}/series/${id}`);
		const { on } = await slowed(page, id);
		on();
		await refreshAnswered(page);
		await way(page).click();
		await onEdit(page, id);
		await expect(titleField(page)).toHaveValue('Pressed At Once');
	});

	test('a second link pressed after it wins, and the first does not come back', async ({
		page
	}) => {
		const id = series('Pressed Twice');
		await page.goto(`${BASE}/series/${id}`);
		const { seen, on } = await slowed(page, id);
		on();
		await refreshAnswered(page);
		await way(page).click();
		await expect.poll(() => seen.edits).toBe(1);
		await page.locator('a.lc', { hasText: 'MOVE →' }).first().click();
		await notAgain(page, seen, new RegExp(`/series/${id}/move(\\?.*)?$`));
	});

	test('back pressed after it goes back, and the link does not come back', async ({ page }) => {
		const id = series('Pressed Then Back');
		await page.goto(`${BASE}/`);
		// In by the app's router, so back is a popstate and not a whole load.
		await page.evaluate((href) => {
			const a = document.createElement('a');
			a.href = href;
			document.body.append(a);
			a.click();
			a.remove();
		}, `/series/${id}`);
		await expect(heading(page)).toHaveText('Pressed Then Back');
		const { seen, on } = await slowed(page, id);
		on();
		await refreshAnswered(page);
		await way(page).click();
		await expect.poll(() => seen.edits).toBe(1);
		await page.goBack();
		await notAgain(page, seen, new RegExp(`^${BASE}/(\\?.*)?$`));
	});
});

test('the other names: removed, refocused, and off the search', async ({ page }) => {
	const id = series('Many Names', {
		alt_titles: JSON.stringify(['Zephyrine One', 'Zephyrine Two'])
	});
	await edit(page, id);
	await page.getByRole('button', { name: 'Remove Zephyrine One' }).click();
	await expect(page.getByRole('button', { name: 'Remove Zephyrine Two' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByLabel('ANOTHER NAME')).toBeFocused();
	// One there already, and the title itself, add nothing.
	for (const name of ['Third', 'Third', 'Many Names']) {
		await page.getByLabel('ANOTHER NAME').fill(name);
		await page.keyboard.press('Enter');
	}
	// A name still in its field is saved with the rest.
	await page.getByLabel('ANOTHER NAME').fill('Never Pressed');
	await save(page).click();
	await onSeries(page, id);
	expect(row(id).alt_titles).toBe(JSON.stringify(['Third', 'Never Pressed']));
	await page.goto(`${BASE}/search?q=Zephyrine`);
	await expect(page.locator('.hits')).toBeAttached();
	await expect(page.locator('.hits .hit', { hasText: 'Many Names' })).toHaveCount(0);
});

test('another name stored with two spaces is no change, and its one-space spelling adds nothing', async ({
	page
}) => {
	const id = series('Wide Names', { alt_titles: JSON.stringify(['Wide  Apart']) });
	await edit(page, id);
	await page.getByLabel('ANOTHER NAME').fill('Wide Apart');
	await page.keyboard.press('Enter');
	await expect(page.getByLabel('ANOTHER NAME')).toHaveValue('');
	await expect(page.locator('[data-name]')).toHaveCount(1);
	await expect(page.getByText('EDITED')).toHaveCount(0);
	// Nothing was changed, so leaving asks nothing.
	await page.getByRole('link', { name: 'CANCEL' }).click();
	await onSeries(page, id);
	expect(row(id)).toMatchObject({ alt_titles: '["Wide  Apart"]', names_set_at: null });
	await edit(page, id);
	await titleField(page).fill('Wider');
	await save(page).click();
	await onSeries(page, id);
	expect(row(id)).toMatchObject({
		title: 'Wider',
		alt_titles: '["Wide  Apart","Wide Names"]',
		names_set_at: null
	});
});

test('no network while typing: SAVE is off and says why, and comes back by itself', async ({
	page,
	context
}) => {
	const id = series('Goes Offline');
	await edit(page, id);
	await titleField(page).fill('Typed Off');
	await context.setOffline(true);
	await titleField(page).pressSequentially('line');
	await expect(page.getByText('○ OFFLINE · CHANGES NEED THE WORKSTATION')).toBeVisible();
	await expect(page.getByText(/WHAT IS TYPED STAYS ON THIS PAGE/)).toBeVisible();
	await expect(save(page)).toBeDisabled();
	await context.setOffline(false);
	await expect(save(page)).toBeEnabled();
	await expect(titleField(page)).toHaveValue('Typed Offline');
	await save(page).click();
	await onSeries(page, id);
	expect(row(id).title).toBe('Typed Offline');
});

test('a server that doesn’t answer SAVE: nothing is lost, and it can be pressed again', async ({
	page
}) => {
	const id = series('Unanswered');
	await edit(page, id);
	await titleField(page).fill('Typed Anyway');
	await page.route('**/edit', (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
	await save(page).click();
	await expect(page.getByText(/DID NOT ANSWER · NOTHING CHANGED/)).toBeVisible();
	await expect(titleField(page)).toHaveValue('Typed Anyway');
	await page.unroute('**/edit');
	await save(page).click();
	await onSeries(page, id);
	await expect(heading(page)).toHaveText('Typed Anyway');
});

test.describe('a series deleted while its page is open', () => {
	const gone = (id: number) => db((d) => d.prepare(`DELETE FROM series WHERE id = ?`).run(id));

	test('SAVE says so, with the text still there', async ({ page }) => {
		const id = series('Deleted Elsewhere');
		await edit(page, id);
		await synopsis(page).fill('An hour of typing.');
		gone(id);
		await save(page).click();
		await expect(page.getByText('THIS SERIES ISN’T IN THE LIBRARY ANY MORE')).toBeVisible();
		await expect(synopsis(page)).toHaveValue('An hour of typing.');
	});

	test('so does a refresh of the page’s data, which would draw a bare error', async ({
		page,
		context
	}) => {
		await revealOn(context, BASE);
		const id = series('Deleted Under A Refresh');
		await edit(page, id);
		await synopsis(page).fill('An hour of typing.');
		gone(id);
		await page.getByRole('button', { name: 'HIDE AGAIN' }).click();
		await sheet(page).getByRole('button', { name: 'KEEP EDITING' }).click();
		await expect(page.getByText('THIS SERIES ISN’T IN THE LIBRARY ANY MORE')).toBeVisible();
		await expect(page.locator('[data-edit-gone]')).toContainText('An hour of typing.');
	});
});

// ---- hidden, no script ---------------------------------------------------------------------------

test.describe('a hidden series', () => {
	test('with reveal on: the frame, the badge, and a save', async ({ page, context }) => {
		await revealOn(context, BASE);
		const id = series('Kept Quiet', { hidden: 1 });
		await edit(page, id);
		await expect(page.getByRole('button', { name: 'HIDE AGAIN' })).toBeVisible();
		await expect(
			page.locator('[data-edit-page]').getByText('HIDDEN', { exact: true })
		).toBeVisible();
		await titleField(page).fill('Kept Quieter');
		await save(page).click();
		await onSeries(page, id);
		await expect(heading(page)).toHaveText('Kept Quieter');
		// HIDE AGAIN with words typed: the page goes at once, unasked, and so do they.
		await way(page).click();
		await titleField(page).fill('Never Drawn');
		await page.getByRole('button', { name: 'HIDE AGAIN' }).click();
		await expect(page).toHaveURL(`${BASE}/`);
		await expect(page.locator('body')).not.toContainText('Never Drawn');
		await expect(page.locator('body')).not.toContainText('Kept Quiet');
		await page.goBack();
		await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
		await expect(page.locator('body')).not.toContainText('Never Drawn');
	});

	test('with reveal off: no page, no data, no save and no UNDO', async ({ page, context }) => {
		const id = series('Never Told', { hidden: 1 });
		const before = row(id);
		const url = `${BASE}/series/${id}/edit`;
		expect((await context.request.get(url)).status()).toBe(404);
		const data = await (await context.request.get(`${url}/__data.json`)).text();
		expect(data).toContain('404');
		expect(data).not.toContain('Never Told');
		const opened = {
			was: {
				title: { value: 'Never Told', set: null },
				description: { value: '', set: null },
				status: { value: 'ongoing', set: null }
			},
			names: { names: [], set: null },
			says: { title: 'Never Told', description: '', status: 'ongoing' }
		};
		const post = (to: string, form: Record<string, string>) =>
			context.request.post(to, {
				multipart: form,
				headers: { origin: BASE, 'x-sveltekit-action': 'true', accept: 'application/json' }
			});
		const saved = await post(url, { opened: JSON.stringify(opened), title: 'Told' });
		const refusal = { type: 'error', error: { message: 'not found' } };
		expect(await saved.json()).toMatchObject({ type: 'failure', status: 404 });
		const undo = {
			seriesId: id,
			at: 5,
			told: { title: { was: 'Told', set: null, seen: null, now: 'Never Told', given: false } },
			names: { was: [], now: [], old: [], removed: [], set: null, edited: null },
			kept: {}
		};
		const undone = await post(`${BASE}/series/${id}?/undoEdit`, { facts: JSON.stringify(undo) });
		expect(await undone.json()).toEqual(refusal);
		expect(row(id)).toEqual(before);
		await page.goto(url);
		await expect(page.locator('body')).not.toContainText('Never Told');
	});
});

test('without script the form still saves, and the series opens with the new words', async ({
	browser,
	context
}) => {
	const id = series('Plain Form', { alt_titles: JSON.stringify(['Kept Name']) });
	const plain = await browser.newContext({
		javaScriptEnabled: false,
		storageState: await context.storageState()
	});
	const page = await plain.newPage();
	await page.goto(`${BASE}/series/${id}/edit`);
	await page.getByLabel('TITLE', { exact: true }).fill('Plain Form, Saved');
	await page.getByLabel('ANOTHER NAME').fill('Added Plainly');
	await page.getByRole('button', { name: 'SAVE' }).click();
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	await expect(page.locator('.panel h1')).toHaveText('Plain Form, Saved');
	expect(row(id)).toMatchObject({
		alt_titles: JSON.stringify(['Kept Name', 'Plain Form', 'Added Plainly']),
		description: 'What the source says.',
		status: 'ongoing'
	});
	// An empty title: refused at its field, what was typed not there without a script.
	await page.goto(`${BASE}/series/${id}/edit`);
	await page.getByLabel('TITLE', { exact: true }).fill(' ');
	await page.getByRole('button', { name: 'SAVE' }).click();
	await expect(page.getByText('A SERIES NEEDS A NAME')).toBeVisible();
	await plain.close();
});

test('the TV app is sent to the series', async ({ browser, context }) => {
	const id = series('On A Television');
	const tv = await browser.newContext({
		userAgent: 'Mozilla/5.0 (Linux; Android 11) TsundokuTV/1.0',
		storageState: await context.storageState()
	});
	const page = await tv.newPage();
	await page.goto(`${BASE}/series/${id}/edit`);
	await expect(page).toHaveURL(`${BASE}/series/${id}`);
	await tv.close();
});
