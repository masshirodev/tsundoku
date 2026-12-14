import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { E2E_TOKEN } from '../playwright.config';
import { expect, test } from './fixtures';
import { revealOn } from './helpers/reveal';

/**
 * A Work's edit page end to end (doc/WORKS.md, "Its names and its cover"): a Work
 * with a hidden part renamed, named, covered and undone, with reveal on and off; what
 * its tile, its screen and the search draw; the way in and out, at five sizes; UNGROUP
 * and its UNDO; and another Work under the id. It writes, so it runs once (a `-flow`,
 * tablet-portrait), on a seeded database and a preview of its own, on a port the OS
 * gives; each case makes its own Work. What each rule is, is tests/work-edit-db.spec.ts'.
 */
const work = mkdtempSync(
	join(process.env.TMPDIR ?? join(process.cwd(), 'temp'), 'tsundoku-work-edit-')
);
const dbPath = join(work, 'work.sqlite');
const COVERS = join(work, 'covers');
let preview: ChildProcess | null = null;
let BASE = '';

const freePort = () =>
	new Promise<number>((ok) => {
		const s = createServer();
		s.listen(0, '127.0.0.1', () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => ok(port));
		});
	});
function db<T>(use: (d: Database.Database) => T): T {
	const d = new Database(dbPath);
	d.pragma('busy_timeout = 5000');
	d.pragma('foreign_keys = ON');
	try {
		return use(d);
	} finally {
		d.close();
	}
}
type Row = Record<string, string | number | null>;
const row = (id: number) => db((d) => d.prepare(`SELECT * FROM works WHERE id = ?`).get(id) as Row);

const COLOURS = { red: '#e02020', green: '#20c040', blue: '#2040e0' };
const flat = (colour: string, w = 300) =>
	sharp({ create: { width: w, height: 435, channels: 3, background: colour } });
let made = 0;
/** A Work of three parts, red, green and blue, the last hidden alone when asked. */
async function aWork(name: string, hidden = true) {
	const at = Date.UTC(2026, 10, 1) + ++made * 1000;
	const out = db((d) => {
		const root =
			(d.prepare(`SELECT id FROM roots WHERE name = 'Runs'`).get() as Row | undefined)?.id ??
			d.prepare(`INSERT INTO roots (name, path) VALUES ('Runs', '/made-up/Runs')`).run()
				.lastInsertRowid;
		const parts = ['One', 'Two', 'Three'].map((t, i) => {
			const id = Number(
				d
					.prepare(
						`INSERT INTO series (root_id, title, kind, hue, added_at, hidden, cover_key, cover_at) VALUES (?, ?, 'manga', 40, ?, ?, 'x', ?)`
					)
					.run(root, `${name} ${t}`, at + i, hidden && i === 2 ? 1 : 0, at).lastInsertRowid
			);
			d.prepare(
				`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 1, 'Ch. 1', 0)`
			).run(id);
			return id;
		});
		const id = Number(
			d
				.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES (?, ?, 'hand')`)
				.run(name, at).lastInsertRowid
		);
		parts.forEach((p, i) =>
			d
				.prepare(`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, ?)`)
				.run(id, p, i + 1)
		);
		return { id, parts };
	});
	for (const [i, c] of Object.values(COLOURS).entries())
		writeFileSync(
			join(COVERS, `${out.parts[i]}.webp`),
			await flat(c, 300 + out.parts[i])
				.webp()
				.toBuffer()
		);
	return out;
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	mkdirSync(COVERS, { recursive: true });
	const env = { ...process.env, DATABASE_PATH: dbPath, LIBRARY_ROOT: join(work, 'library') };
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...env, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const port = await freePort();
	BASE = `http://localhost:${port}`;
	preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
		env: {
			...env,
			TSUNDOKU_TOKEN: E2E_TOKEN,
			COVER_DIR: COVERS,
			COVER_PICTURES_DIR: join(work, 'cover-pictures'),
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
	throw new Error('the work edit preview never answered');
});
test.afterAll(() => {
	preview?.kill();
	rmSync(work, { recursive: true, force: true });
});

const nameField = (page: Page) => page.getByLabel('NAME', { exact: true });
const save = (page: Page) => page.getByRole('button', { name: /^SAVE( \d)?$/ });
const picker = (page: Page) => page.locator('[data-cover-picker]');
const band = (page: Page, text: string) => page.locator('.band', { hasText: text });
const heading = (page: Page) => page.locator('.ident h1');
const edit = (page: Page) => page.getByRole('link', { name: /^Edit its name/ });

async function open(page: Page, id: number) {
	await page.goto(`${BASE}/work/${id}`);
	await edit(page).click();
	await expect(page).toHaveURL(`${BASE}/work/${id}/edit`);
	await expect(page.locator('[data-cover-change]')).toBeEnabled();
}
async function takePart(page: Page, part: number) {
	await page.locator('[data-cover-change]').click();
	await picker(page).locator('[data-way="has"]').click();
	await picker(page).locator(`[data-option="${part}"]`).click();
	await expect(picker(page).getByRole('slider')).toBeVisible();
	await picker(page).getByRole('button', { name: 'USE THIS COVER' }).click();
	await expect(picker(page)).toHaveCount(0);
}
/** The colour of the picture an element is drawn with, or 'stripes' for none. */
async function wears(page: Page, sel: ReturnType<Page['locator']>) {
	const background = await sel.evaluate((n) => getComputedStyle(n).backgroundImage);
	const url = /url\("([^"]+)"\)/.exec(background)?.[1];
	if (!url) return 'stripes';
	const r = await page.request.get(url);
	if (r.status() !== 200) return String(r.status());
	const { data } = await sharp(await r.body())
		.resize(1, 1)
		.removeAlpha()
		.raw()
		.toBuffer({
			resolveWithObject: true
		});
	const [red, green, blue] = data;
	return red > green && red > blue ? 'red' : green > blue ? 'green' : 'blue';
}
const fan = (page: Page) => page.locator('.fan .cover');
const tile = (page: Page, name: string) =>
	page.locator('.grid .tile.work', { hasText: name }).locator('.cover').first();

for (const reveal of [false, true])
	test(`renames, names, covers and undoes a Work with a hidden part, reveal ${reveal ? 'on' : 'off'}`, async ({
		page,
		context
	}) => {
		test.setTimeout(90_000);
		const name = `Half Hidden ${reveal ? 'On' : 'Off'}`;
		const { id, parts } = await aWork(name);
		if (reveal) await revealOn(context, BASE);
		const before = row(id);
		await open(page, id);
		await expect(page.locator('[data-edit-page]')).toContainText('01 — NAME');
		for (const absent of ['KIND', 'SYNOPSIS', 'FROM '])
			await expect(page.locator('[data-edit-page]')).not.toContainText(absent);
		await nameField(page).fill(`${name}, Whole`);
		await page.getByLabel('ANOTHER NAME').fill(`Hanbun ${reveal}`);
		await page.keyboard.press('Enter');

		await page.locator('[data-cover-change]').click();
		await expect(picker(page)).toContainText('CHANGING THE WORK’S TILE · NOT ITS PARTS’');
		await expect(picker(page).locator('[data-way="page"]')).toBeDisabled();
		await picker(page).locator('[data-way="has"]').click();
		const cells = picker(page).locator('[data-option]');
		// The hidden part is offered with reveal on alone, and no count says it is there.
		await expect(cells).toHaveCount(reveal ? 3 : 2);
		await expect(picker(page)).not.toContainText(
			reveal ? 'NOTHING OF IT' : `${name} THREE`.toUpperCase()
		);
		await picker(page).getByRole('button', { name: 'CANCEL' }).click();
		const chosen = reveal ? 2 : 1;
		await takePart(page, parts[chosen]);
		await expect(page.locator('[data-cover-lines]')).toContainText(
			`NOW ${name.toUpperCase()} ${reveal ? 'THREE' : 'TWO'}’S COVER`
		);
		await expect(band(page, '3 CHANGES NOT SAVED')).toContainText('NAME, OTHER NAMES, COVER');
		await save(page).click();

		await expect(page).toHaveURL(`${BASE}/work/${id}`);
		await expect(heading(page)).toHaveText(`${name}, Whole`);
		const done = band(page, 'EDITED · NAME, OTHER NAMES, COVER');
		await expect(done).toContainText(`WAS ${name.toUpperCase()}`);
		await expect(fan(page)).toHaveCount(1);
		const colour = reveal ? 'blue' : 'green';
		expect(await wears(page, fan(page))).toBe(colour);
		expect(row(id)).toMatchObject({ name: `${name}, Whole`, cover_part: parts[chosen] });

		// Another tab of the same browser sees it on the tile and by its other name.
		const other = await context.newPage();
		await other.goto(`${BASE}/?sort=title`);
		expect(await wears(other, tile(other, `${name}, Whole`))).toBe(colour);
		await other.goto(`${BASE}/search?q=${encodeURIComponent(`Hanbun ${reveal}`)}`);
		const hit = other.locator('a.hit.work', { hasText: `${name}, Whole` });
		await expect(hit).toBeVisible();
		expect(await wears(other, hit.locator('.cover'))).toBe(colour);
		if (reveal) {
			// With reveal off again the cover taken from the hidden part is nowhere.
			const version = /\?v=([^"]+)/.exec(
				await hit.locator('.cover').evaluate((n) => getComputedStyle(n).backgroundImage)
			)![1];
			await context.clearCookies({ name: 'tsundoku_reveal' });
			await other.goto(`${BASE}/work/${id}`);
			await expect(fan(other)).toHaveCount(2);
			await other.goto(`${BASE}/?sort=title`);
			expect(await wears(other, tile(other, `${name}, Whole`))).toBe('red');
			expect((await other.request.get(`${BASE}/api/works/${id}/cover?v=${version}`)).status()).toBe(
				404
			);
			await other.goto(`${BASE}/work/${id}/edit`);
			await expect(other.locator('[data-cover-lines]')).toContainText('NOTHING PICKED HERE');
			await expect(other.locator('body')).not.toContainText(/three/i);
			await revealOn(context, BASE);
		}
		await other.close();

		await done.getByRole('button', { name: 'UNDO' }).click();
		await expect(band(page, 'PUT BACK · ')).toContainText('NOTHING ELSE CHANGED');
		await expect(heading(page)).toHaveText(name);
		await expect(fan(page)).toHaveCount(reveal ? 3 : 2);
		expect({ ...row(id), name_set_at: null }).toEqual(before);
	});

test('a picture of the reader’s own, cut, through UNGROUP and its UNDO', async ({ page }) => {
	const { id } = await aWork('Comes Back', false);
	await open(page, id);
	await page.locator('[data-cover-change]').click();
	await picker(page)
		.locator('input[type=file]')
		.setInputFiles({
			name: 'mine.png',
			mimeType: 'image/png',
			buffer: await flat(COLOURS.blue, 900).png().toBuffer()
		});
	await picker(page).getByRole('button', { name: '→ RIGHT' }).click();
	await picker(page).getByRole('button', { name: 'USE THIS COVER' }).click();
	await page.getByLabel('ANOTHER NAME').fill('Returns');
	await save(page).click();
	await expect(band(page, 'EDITED · OTHER NAMES, COVER')).toBeVisible();
	const { id: _, ...was } = row(id);
	void _;
	expect(was).toMatchObject({ cover_from: 'mine', cover_cut: 0.55, cover_part: null });
	await page.getByRole('button', { name: 'UNGROUP' }).click();
	await expect(page).toHaveURL(/\/(\?|$)/);
	await band(page, 'UNGROUPED').getByRole('button', { name: 'UNDO' }).click();
	await expect(page.locator('.grid .tile.work', { hasText: 'Comes Back' })).toBeVisible();
	const back = db((d) => d.prepare(`SELECT * FROM works WHERE name = 'Comes Back'`).get() as Row);
	expect(back).toMatchObject(was);
	expect(await wears(page, tile(page, 'Comes Back'))).toBe('blue');
});

test('leaving asks; the band is this Work’s alone; a Work that ended says so', async ({ page }) => {
	const { id } = await aWork('Left', false);
	const other = await aWork('Right', false);
	await open(page, id);
	await nameField(page).fill('Left Behind');
	await page.goBack();
	const asks = page.getByRole('dialog', { name: /NOT SAVED/ });
	await expect(asks).toContainText('NAME');
	await asks.getByRole('button', { name: 'SAVE AND LEAVE' }).click();
	await expect(page).toHaveURL(`${BASE}/work/${id}`);
	await expect(band(page, 'EDITED · NAME')).toBeVisible();
	await page.goto(`${BASE}/work/${other.id}`);
	await expect(band(page, 'EDITED · ')).toHaveCount(0);

	await open(page, id);
	await nameField(page).fill('   ');
	await expect(page.locator('.err')).toContainText('A WORK NEEDS A NAME');
	await nameField(page).fill('Too Late');
	db((d) => d.prepare(`DELETE FROM works WHERE id = ?`).run(id));
	await save(page).click();
	await expect(band(page, 'THIS WORK HAS ENDED')).toBeVisible();
	await expect(nameField(page)).toHaveValue('Too Late');
});

test.describe('what a device kept from before', () => {
	test.use({ serviceWorkers: 'block' });
	test('a Work’s screen kept before it could have a cover keeps its fan', async ({ page }) => {
		const { id } = await aWork('Kept Work', false);
		let older = 0;
		await page.route('**/work/*/__data.json*', async (route) => {
			const r = await route.fetch();
			const text = await r.text();
			older += text.split('"cover":').length - 1;
			await route.fulfill({ response: r, body: text.replaceAll('"cover":', '"before":') });
		});
		await open(page, id);
		await page.getByRole('link', { name: 'CANCEL' }).click();
		await expect(page).toHaveURL(`${BASE}/work/${id}`);
		await expect(fan(page)).toHaveCount(3);
		await expect(page.locator('.fan.one')).toHaveCount(0);
		expect(older).toBeGreaterThan(0);
	});
});

test('every group fits, at five sizes, in both themes and both languages', async ({
	page,
	context
}, info) => {
	test.setTimeout(120_000);
	const { id, parts } = await aWork('A Run With A Rather Long Name, Of Many Parts', false);
	const sizes = [
		[360, 780],
		[412, 892],
		[800, 1280],
		[1280, 800],
		[1440, 900]
	];
	for (const [lang, theme] of [
		['en', 'dark'],
		['pt-BR', 'light']
	]) {
		await context.addCookies([
			{ name: 'tsundoku_lang', value: lang, url: BASE },
			{ name: 'tsundoku_theme', value: theme, url: BASE }
		]);
		for (const [width, height] of sizes) {
			await page.setViewportSize({ width, height });
			await page.goto(`${BASE}/work/${id}/edit`);
			await expect(page.locator('[data-cover-change]')).toBeEnabled();
			const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
			const spilt = (scope: string) =>
				page
					.locator(scope)
					.evaluate((root) =>
						[...root.querySelectorAll<HTMLElement>('button, a, .lab, .val, .meta, .sub')]
							.filter(
								(n) => n.checkVisibility() && n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0
							)
							.map((n) => `${n.textContent!.trim().slice(0, 40)} ${n.scrollWidth}>${n.clientWidth}`)
					);
			expect(await wide(), `${width} ${lang}`).toBeLessThanOrEqual(width);
			expect(await spilt('[data-edit-page]'), `${width} ${lang}`).toEqual([]);
			await page.screenshot({ path: info.outputPath(`${width}-${lang}.png`), fullPage: true });
			await page.locator('[data-cover-change]').click();
			await picker(page).locator('[data-way="has"]').click();
			await picker(page).locator(`[data-option="${parts[1]}"]`).click();
			await expect(picker(page).getByRole('slider')).toBeVisible();
			expect(await spilt('[data-cover-picker]'), `${width} ${lang}, picker`).toEqual([]);
			await page.screenshot({ path: info.outputPath(`${width}-${lang}-picker.png`) });
			await page.keyboard.press('Escape');
			await page.goto(`${BASE}/work/${id}`);
			expect(await wide(), `${width} ${lang}, the Work`).toBeLessThanOrEqual(width);
		}
	}
});
