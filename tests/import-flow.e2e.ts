import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { expect, test, waitsForHydration } from './fixtures';
import { spawnPreview, startPreview, stopPreview } from './highlights-preview';
import { E2E_TOKEN } from '../playwright.config';
import { backup } from './helpers/mihon-fixture';
import { encode } from './helpers/protobuf-writer';
import { zip } from './helpers/zip-writer';

/**
 * IMPORT A BACKUP end to end (doc/IMPORT-BACKUP.md), and START SCAN on a
 * `Mihon/` with no backup in it, and IMPORT's ←s as back links (the last
 * cases, doc/NAVIGATION.md). An import writes series, so
 * this seeds and serves a database of its own on a free port (the
 * works-flow arrangement), with a library folder whose `Mihon/` is empty and
 * an import area of its own: no other spec sees what it brings in. As a
 * `*-flow` file it runs in tablet-portrait alone.
 */
test.describe.configure({ mode: 'serial' });

const PORT = await new Promise<number>((resolve, reject) => {
	const probe = createServer();
	probe.once('error', reject);
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});
const base = `http://localhost:${PORT}`;
const scratch = join(tmpdir(), `tsundoku-e2e-import-flow-${process.pid}`);
const dbPath = join(scratch, 'db.sqlite');
const library = join(scratch, 'library');
const files = join(scratch, 'files');
let server: ChildProcess | null = null;

test.use({ baseURL: base });

/** The result's ADD A REPOSITORY links: one per EXTENSIONS tab its lacking sources need. */
const repositoryLinks = (page: Page) =>
	page.locator('section[aria-label="The result"] a', { hasText: /^ADD AN? (\w+ )?REPOSITORY$/ });

/** A backup on disk, as the friend's phone saved it; padded past one upload piece. */
function backupFile(name: string, extra: number[] = [], pad = 0): string {
	const more = Array.from({ length: pad }, (_, i) => [
		[1, 2131019126180322627n],
		[2, `/series/pad-${i}`],
		[3, `Only browsed ${i} ${'x'.repeat(300)}`],
		[100, false]
	]);
	const path = join(files, name);
	writeFileSync(path, gzipSync(backup(extra, more as never), { level: 0 }));
	return path;
}

test.beforeAll(async () => {
	rmSync(scratch, { recursive: true, force: true });
	// The library's Mihon folder exists, with no backup in it.
	mkdirSync(join(library, 'Mihon', 'autobackup'), { recursive: true });
	mkdirSync(files, { recursive: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	await startPreview(
		() =>
			(server = spawnPreview(PORT, {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				TSUNDOKU_ANILIST: 'off',
				// Covers and links after an import reach the internet: not here.
				TSUNDOKU_IMPORT_COVERS: '0',
				LIBRARY_ROOT: library,
				TSUNDOKU_HOME: join(scratch, 'home'),
				IMPORT_DIR: join(scratch, 'imports')
			})),
		base,
		'the import flow preview'
	);
});

test.afterAll(async () => {
	await stopPreview(server);
	server = null;
	rmSync(scratch, { recursive: true, force: true });
});

test('START SCAN on a Mihon folder with no backup says where it looked', async ({ request }) => {
	const res = await request.post('/?/scan', {
		headers: { origin: base, 'x-sveltekit-action': 'true' },
		form: {}
	});
	const body = await res.text();
	expect(body).toContain('NOTHING TO IMPORT');
	expect(body).toContain(`NO BACKUP IN ${join(library, 'Mihon', 'autobackup')}`);
});

test('a file that is not a backup is refused on the pick screen, and nothing changes', async ({
	page
}) => {
	const notes = join(files, 'Notes.txt');
	writeFileSync(notes, 'not a backup');
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(notes);
	const alert = page.getByRole('alert');
	await expect(alert).toContainText('NOTES.TXT');
	await expect(alert).toContainText('NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS');
	await expect(alert).toContainText('NOTHING CHANGED');
	await expect(page).toHaveURL(/\/import$/);
	// The log keeps it, NOT READ.
	await page.goto('/import/log');
	await expect(page.getByText('A FILE · NOT READ')).toBeVisible();
});

test('a Mihon backup uploads in pieces, previews, imports, and lands in the log', async ({
	page
}) => {
	// Past one 256 KB piece: the upload's own path, not one request.
	const file = backupFile('app.mihon_2026-11-02_03-14.tachibk', [], 1200);
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);

	// What it holds, before anything is written.
	await expect(page.getByRole('heading', { name: '4 series, from 2 sources.' })).toBeVisible();
	await expect(page.getByText('NOTHING WRITTEN YET')).toBeVisible();
	await expect(page.getByText('NONE OF IT IS HERE YET')).toBeVisible();
	await expect(page.getByText("1,201 browsed, never added to the app's library")).toBeVisible();
	// Every source is missing (no extension here), and says so.
	await expect(page.getByLabel('Missing sources')).toContainText('Weeb Central');
	await expect(page.getByLabel('Missing sources')).toContainText(
		"NO REPOSITORY YOU'VE ADDED LISTS IT"
	);
	// Categories as chips; a rating name says RATES.
	const chips = page.getByRole('group', { name: 'Categories' });
	await expect(chips.getByRole('button', { name: /^✓ Good \d/ })).toContainText('RATES 8');
	const toRead = chips.getByRole('button', { name: /To Read/ });
	await expect(toRead).toHaveAttribute('aria-pressed', 'true');
	await toRead.click();
	await expect(toRead).toHaveAttribute('aria-pressed', 'false');

	// SEE ALL opens the list in place.
	await page.getByRole('button', { name: 'SEE ALL 4 →' }).click();
	const list = page.getByLabel('Every series in the file');
	await expect(list).toContainText('Drawing: Saikyou Mangaka');
	await page.getByLabel('Search the backup').fill('bunk');
	await expect(list).toContainText('Bunk Beds');
	await expect(list).not.toContainText('Drawing: Saikyou Mangaka');

	await page.getByRole('button', { name: 'IMPORT 4 SERIES →' }).click();
	// The preview counts the file (4); once written every count follows reveal,
	// and the "+" series is hidden: 3 with reveal off.
	await expect(page.getByRole('heading', { name: '3 series came in.' })).toBeVisible({
		timeout: 20_000
	});
	const result = page.getByLabel('The result', { exact: true }).first();
	await expect(result).toContainText('NEW · ON THE NEW SHELF');
	await expect(page.getByText("03 — DOWNLOADS AREN'T IN A BACKUP")).toBeVisible();
	await expect(page.getByText('TO READ LEFT OUT')).toBeVisible();
	// Mihon's sources are on EXTENSIONS' own tab.
	await expect(repositoryLinks(page)).toHaveCount(1);
	await expect(page.getByRole('link', { name: 'ADD A REPOSITORY', exact: true })).toHaveAttribute(
		'href',
		'/browse/extensions?tab=repos'
	);
	// Its series count in chapters.
	await expect(page.getByText('0 CHAPTER FILES CAME IN', { exact: true })).toBeVisible();

	// The library has them, on NEW.
	await page.goto('/?shelf=new');
	await expect(
		page.locator('.grid .tile .title', { hasText: 'Drawing: Saikyou Mangaka' })
	).toBeVisible();
	// To Read was unticked: Myst, in it in the app, is on no To Read shelf here.
	const db = new Database(dbPath, { readonly: true });
	const onToRead = db
		.prepare(
			`SELECT COUNT(*) n FROM collection_series cs JOIN collections c ON c.id = cs.collection_id
			JOIN series s ON s.id = cs.series_id WHERE c.name = 'To Read' AND s.title = 'Myst, Might, Mayhem'`
		)
		.get() as { n: number };
	const myst = db
		.prepare(`SELECT COUNT(*) n FROM series WHERE title = 'Myst, Might, Mayhem'`)
		.get();
	db.close();
	expect(myst).toEqual({ n: 1 });
	expect(onToRead.n).toBe(0);

	// The log, with reveal off: the "+" series is not counted.
	await page.goto('/import/log');
	await expect(page.getByText('MIHON BACKUP · 3 SERIES')).toBeVisible();
	await page.getByRole('button', { name: 'OPEN ↓' }).first().click();
	await expect(page.getByText('app.mihon_2026-11-02_03-14.tachibk')).toBeVisible();
});

test('a second backup of the same library says so, and merges', async ({ page }) => {
	const file = backupFile('app.mihon_2026-11-03_08-00.tachibk', [4]);
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	await expect(page.getByText(/THE SAME MIHON LIBRARY CAME IN ON \d+ [A-Z]{3}/)).toBeVisible();
	await expect(page.getByText('THIS ONE ADDS AND UPDATES · NOTHING IS REMOVED')).toBeVisible();
	// The preview's measurements, from the design: hand-set, so pinned rather
	// than tidied.
	const css = (sel: string, props: string[]) =>
		page
			.locator(sel)
			.first()
			.evaluate((el, ps) => {
				const cs = getComputedStyle(el);
				return Object.fromEntries(ps.map((p) => [p, cs.getPropertyValue(p)]));
			}, props);
	expect(await css('.imp .lab.first', ['padding-top', 'padding-bottom'])).toEqual({
		'padding-top': '0px',
		'padding-bottom': '12px'
	});
	expect(await css('.imp .h1.flush', ['margin-top', 'font-size'])).toEqual({
		'margin-top': '0px',
		'font-size': '34px'
	});
	expect(await css('.imp section.pg > .nums', ['margin-top', 'column-gap', 'row-gap'])).toEqual({
		'margin-top': '24px',
		'column-gap': '1px',
		'row-gap': '1px'
	});
	expect(await css('.imp .nums > div', ['padding-top', 'padding-left', 'padding-bottom'])).toEqual({
		'padding-top': '18px',
		'padding-left': '20px',
		'padding-bottom': '20px'
	});
	expect(await css('.imp .blk.under', ['border-top-width'])).toEqual({ 'border-top-width': '0px' });
	expect(await css('.imp .blk .r', ['min-height'])).toEqual({ 'min-height': '64px' });
	expect(await css('.imp .chips .chip', ['min-height', 'padding-left'])).toEqual({
		'min-height': '44px',
		'padding-left': '14px'
	});
	expect(await css('.imp .confirm', ['height', 'border-top-width'])).toEqual({
		height: '72px',
		'border-top-width': '1px'
	});
	expect(await css('.imp .confirm .c.go', ['padding-left', 'font-size'])).toEqual({
		'padding-left': '28px',
		'font-size': '15px'
	});
	await page.getByRole('button', { name: 'IMPORT 4 SERIES →' }).click();
	await expect(page.getByRole('heading', { name: '3 series came in.' })).toBeVisible({
		timeout: 20_000
	});
	// All three visible ones were here: merged, none new.
	const nums = page.getByLabel('The result', { exact: true }).first();
	await expect(nums.locator('.v').nth(0)).toHaveText('0');
	await expect(nums.locator('.v').nth(1)).toHaveText('3');
});

test('the links: SETTINGS › 05 and MORE name the last import, the log opens from both', async ({
	page
}) => {
	await page.goto('/settings');
	const r = page.locator('.row', { has: page.locator('.label', { hasText: /^OPEN A FILE$/ }) });
	await expect(r).toContainText(/LAST: MIHON BACKUP · \d+ [A-Z]{3} · 3 SERIES/);
	await r.getByRole('link', { name: 'IMPORT LOG →' }).click();
	await expect(page).toHaveURL(/\/import\/log$/);
	await page.goto('/');
	await page.getByRole('button', { name: 'MORE' }).click();
	const sheet = page.getByRole('dialog', { name: 'More' });
	const log = sheet.getByRole('link', { name: /IMPORT LOG →/ });
	await expect(log).toContainText(/LAST \d+ [A-Z]{3}/);
	await log.click();
	await expect(page).toHaveURL(/\/import\/log$/);
});

/**
 * The release serves adapter-node through scripts/serve.ts, which refuses a
 * body over BODY_SIZE_LIMIT (512 KB unless set) with a bare 413, where `vite
 * preview` above enforces nothing alike. So the upload is proved here through
 * that server itself, on the build this run made: one 600 KB body is refused,
 * and a 4 MB backup in the page's 256 KB pieces arrives whole.
 */
test('a multi-megabyte backup arrives through the release’s server, in pieces under its limit', async () => {
	test.setTimeout(90_000);
	const port = await new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
	});
	const home = join(scratch, 'serve');
	mkdirSync(join(home, 'library'), { recursive: true });
	const token = 'import-flow-serve-token';
	const release = spawn(process.execPath, ['--experimental-strip-types', 'scripts/serve.ts'], {
		env: {
			...process.env,
			TSUNDOKU_SERVE: 'local',
			TSUNDOKU_PROJECT_ENV: 'off',
			TSUNDOKU_SNAPSHOT: 'off',
			PORT: String(port),
			TSUNDOKU_TOKEN: token,
			DATABASE_PATH: join(home, 'db.sqlite'),
			TSUNDOKU_HOME: join(home, 'home'),
			LIBRARY_ROOT: join(home, 'library'),
			IMPORT_DIR: join(home, 'imports'),
			TSUNDOKU_ANILIST: 'off',
			TSUNDOKU_IMPORT_COVERS: '0',
			NODE_NO_WARNINGS: '1'
		},
		stdio: 'ignore'
	});
	try {
		const url = `http://localhost:${port}`;
		let up = false;
		for (let i = 0; i < 60 && !up; i++) {
			try {
				up = (await fetch(`${url}/`, { redirect: 'manual' })).status > 0;
			} catch {
				await new Promise((r) => setTimeout(r, 500));
			}
		}
		expect(up).toBe(true);
		const cookie = `tsundoku_session=${createHash('sha256').update(`tsundoku/v1:${token}`).digest('hex')}`;
		const send = (body: Uint8Array<ArrayBuffer>, q: Record<string, string>) =>
			fetch(`${url}/import/upload?${new URLSearchParams(q)}`, {
				method: 'POST',
				headers: { cookie, 'content-type': 'application/octet-stream' },
				body
			});
		// One body past adapter-node's default: what a plain upload would meet.
		const big = new Uint8Array(600 * 1024);
		const refused = await send(big, { name: 'big.bin', size: String(big.length), offset: '0' });
		expect(refused.status).toBe(413);

		const file = new Uint8Array(
			readFileSync(backupFile('app.mihon_2026-11-04_09-00.tachibk', [], 9000))
		);
		expect(file.length).toBeGreaterThan(3 * 1024 * 1024);
		let at = 0;
		let tok = '';
		let pieces = 0;
		let answer: { state: string; id?: number; token?: string; written?: number } = {
			state: 'more'
		};
		while (answer.state === 'more') {
			const res = await send(file.subarray(at, at + 256 * 1024), {
				name: 'app.mihon_2026-11-04_09-00.tachibk',
				size: String(file.length),
				offset: String(at),
				from: 'desktop',
				token: tok
			});
			expect(res.status).toBe(200);
			answer = await res.json();
			pieces += 1;
			if (answer.state === 'more') {
				tok = answer.token!;
				at = answer.written!;
			}
		}
		expect(answer.state).toBe('read');
		expect(pieces).toBe(Math.ceil(file.length / (256 * 1024)));
		const kept = readFileSync(
			join(home, 'imports', `${answer.id}-app.mihon_2026-11-04_09-00.tachibk`)
		);
		expect(kept.length).toBe(file.length);
	} finally {
		release.kill();
	}
});

/**
 * IMPORT's ←s are back links (doc/NAVIGATION.md, "How a back link decides"):
 * one step back when the app is behind, the link's own address in place of the
 * entry when nothing is. Each press is asserted by where it lands and by
 * SvelteKit's index of the entry, never by an `href`.
 */
const entry = (page: Page) =>
	page.evaluate(() => ({
		index: (history.state as Record<string, number> | null)?.['sveltekit:history'],
		length: history.length
	}));
const follow = (page: Page, path: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, path);
const onLibrary = async (page: Page) => {
	await page.waitForURL(/\/(\?.*)?$/);
	await expect(page).toHaveTitle('tsundoku');
};

test('library, IMPORT, a backup’s preview: ← BACK, then ← LIBRARY, lands on the library in two presses', async ({
	page
}) => {
	const file = backupFile('app.mihon_2026-11-04_09-00.tachibk');
	await page.goto('/');
	await page.waitForLoadState('networkidle');
	const library = (await entry(page)).index;
	await follow(page, '/import');
	await page.waitForURL(/\/import$/);
	const pick = (await entry(page)).index;
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	await expect(page.getByText('NOTHING WRITTEN YET')).toBeVisible();
	expect((await entry(page)).index).toBe(pick! + 1);

	await page.locator('a.back').first().click();
	await page.waitForURL(/\/import$/);
	expect((await entry(page)).index).toBe(pick);
	const toLibrary = page.locator('a.back').first();
	await expect(toLibrary.locator('[data-back-word]')).toHaveText('LIBRARY');
	await toLibrary.click();
	await onLibrary(page);
	expect((await entry(page)).index).toBe(library);

	// Forward to the pick screen again (a popstate): its ← is still one step.
	await page.goForward();
	await page.waitForURL(/\/import$/);
	await page.locator('a.back').first().click();
	await onLibrary(page);
	expect((await entry(page)).index).toBe(library);
});

test('IMPORT on the preview: the same entry turns to the result, whose ← steps back to the pick screen saying BACK, a reload included', async ({
	page
}) => {
	const file = backupFile('app.mihon_2026-11-05_09-00.tachibk');
	await page.goto('/');
	await page.waitForLoadState('networkidle');
	await follow(page, '/import');
	await page.waitForURL(/\/import$/);
	const pick = (await entry(page)).index;
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	const preview = page.url();
	const at = (await entry(page)).index;
	await page.getByRole('button', { name: /^IMPORT \d+ SERIES →$/ }).click();
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 20_000
	});
	// No redirect: the preview's own entry shows the result.
	expect(page.url()).toBe(preview);
	expect((await entry(page)).index).toBe(at);

	// Reloaded, the entry keeps what was behind it.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible();
	const back = page.locator('a.back').first();
	await expect(back.locator('[data-back-word]')).toHaveText('BACK');
	await back.click();
	await page.waitForURL(/\/import$/);
	expect((await entry(page)).index).toBe(pick);
	await expect(page.getByLabel('The backup file')).toBeAttached();
});

test('opened directly, IMPORT’s ← and a preview’s ← BACK each open their address in the entry’s place', async ({
	page
}) => {
	const file = backupFile('app.mihon_2026-11-06_09-00.tachibk');
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	const preview = page.url();

	// The preview opened by its address in a tab of its own: nothing of the app
	// behind it. (The same tab will not do: a goto to the address it is on is a
	// replace, and leaves the upload's entries behind.)
	const fresh = waitsForHydration(await page.context().newPage());
	await fresh.goto(preview);
	const start = await entry(fresh);
	await fresh.locator('a.back').first().click();
	await fresh.waitForURL(/\/import$/);
	expect(await entry(fresh)).toEqual(start);
	await fresh.locator('a.back').first().click();
	await onLibrary(fresh);
	expect(await entry(fresh)).toEqual(start);
	await fresh.close();

	await page.goto('/import');
	await page.waitForLoadState('networkidle');
	const pick = await entry(page);
	await expect(page.locator('a.back [data-back-word]').first()).toHaveText('LIBRARY');
	await page.locator('a.back').first().click();
	await onLibrary(page);
	expect(await entry(page)).toEqual(pick);
});

test.describe('the progress view, left by its ←', () => {
	// The service worker fetches a revisited page's data itself, where
	// `page.route` cannot see it: blocked, the page's own polls and the back
	// step's load are the ones answered and held here.
	test.use({ serviceWorkers: 'block' });

	test('a back press while a run is followed lands on the pick screen: the progress poll does not take it over', async ({
		page
	}) => {
		const file = backupFile('app.mihon_2026-11-07_09-00.tachibk');
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await follow(page, '/import');
		await page.waitForURL(/\/import$/);
		const pick = (await entry(page)).index;
		await page.getByLabel('The backup file').setInputFiles(file);
		await page.waitForURL(/\/import\/\d+$/);
		const here = new URL(page.url()).pathname;

		// A run of three series ends before a poll can see it, so the page is told
		// it is still going: every answer for this backup is its progress view, on
		// its real row, and the page goes on polling as it does through a long run.
		let polls = 0;
		await page.route(
			(url) => url.pathname === `${here}/__data.json`,
			async (route) => {
				polls++;
				const res = await route.fetch();
				// The first line is the nodes; a streamed answer's chunks follow it.
				const [first, ...rest] = (await res.text()).split('\n');
				const body = JSON.parse(first) as { nodes: ({ type: string; data: unknown[] } | null)[] };
				const node = body.nodes.at(-1);
				if (node?.type === 'data') {
					const d = node.data;
					const root = d[0] as Record<string, number>;
					if (d[root.view] !== 'progress') {
						d.push('progress', null);
						d[0] = { view: d.length - 2, row: root.row, running: d.length - 1 };
					}
				}
				// A body of its own length: the real answer's headers would cut it short.
				await route.fulfill({
					status: res.status(),
					contentType: res.headers()['content-type'],
					body: [JSON.stringify(body), ...rest].join('\n')
				});
			}
		);
		await page.getByRole('button', { name: /^IMPORT \d+ SERIES →$/ }).click();
		await expect(page.getByRole('heading', { name: /^Bringing in \d+ series\.$/ })).toBeVisible();

		// The pick screen's load is held across two poll ticks, which would each
		// take the back step over (SvelteKit's invalidate cancels a navigation).
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		let asked = false;
		await page.route(
			(url) => url.pathname === '/import/__data.json',
			async (route) => {
				asked = true;
				await held;
				await route.continue();
			}
		);
		const back = page.locator('a.back').first();
		await expect(back.locator('[data-back-word]')).toHaveText('BACK');
		await back.click();
		await page.waitForURL(/\/import$/);
		await expect.poll(() => asked).toBe(true);
		const during = polls;
		await page.evaluate(() => new Promise((r) => setTimeout(r, 2500)));
		test.info().annotations.push({ type: 'polls while held', description: String(polls - during) });
		release();

		await expect(page.getByLabel('The backup file')).toBeAttached();
		await expect(page.getByRole('heading', { name: /^Bringing in/ })).toHaveCount(0);
		await expect(page).toHaveURL(/\/import$/);
		expect((await entry(page)).index).toBe(pick);
	});
});

/**
 * An Aniyomi backup, made up from the notes its importer was written from
 * (doc/IMPORT-ANIYOMI.md): Mihon's fixture, whose manga are Aniyomi's too,
 * with an anime half appended (protobuf messages concatenate). One show of
 * two episodes, one of them watched, tracked on MyAnimeList, from an invented
 * source.
 */
function aniyomiFile(name: string): string {
	const half = encode([
		[
			3,
			[
				[1, 7300000000000000021n],
				[2, '/anime/harbour-lights'],
				[3, 'Harbour Lights After Rain'],
				[
					16,
					[
						[1, '/anime/harbour-lights/1'],
						[2, 'Episode 1'],
						[4, true],
						[9, { f32: 1 }],
						[10, 1]
					]
				],
				[
					16,
					[
						[1, '/anime/harbour-lights/2'],
						[2, 'Episode 2'],
						[9, { f32: 2 }],
						[10, 0]
					]
				],
				// MyAnimeList, Aniyomi's tracker 1 as Mihon's: a link stored as Mihon's.
				[
					18,
					[
						[1, 1],
						[100, 91_003n]
					]
				]
			]
		],
		[
			103,
			[
				[1, 'Made-Up Shows'],
				[2, 7300000000000000021n]
			]
		]
	]);
	const manga = backup();
	const out = new Uint8Array(manga.length + half.length);
	out.set(manga);
	out.set(half, manga.length);
	const path = join(files, name);
	writeFileSync(path, gzipSync(out));
	return path;
}

test('the pick screen draws each app whose backup it reads as a live row', async ({ page }) => {
	await page.goto('/import');
	const where = (app: string) =>
		page.locator('.r', { has: page.locator('.tx .a', { hasText: new RegExp(`^${app}$`) }) });
	await expect(where('Mihon')).toContainText('MANGA, MANHWA');
	await expect(where('Aniyomi')).toContainText('MANGA, ANIME');
	await expect(where('LNReader')).toContainText('NOVELS');
	for (const app of ['Aniyomi', 'LNReader']) await expect(where(app)).not.toHaveClass(/later/);
	// Nothing is NOT YET, and the line that said so is gone.
	await expect(page.getByText('NOT YET')).toHaveCount(0);
	await expect(page.getByText(/NOT READ YET/)).toHaveCount(0);
	await expect(
		page.getByText('.tsundoku · MIHON’S OR ANIYOMI’S .tachibk, LNREADER’S .zip')
	).toBeVisible();
});

test('an Aniyomi backup previews its anime beside its manga, imports, and lands in the log', async ({
	page
}) => {
	const file = aniyomiFile('aniyomi_2026-11-09_10-00.tachibk');
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	await expect(page.getByRole('heading', { name: 'ANIYOMI BACKUP' })).toBeVisible();
	await expect(page.getByRole('heading', { name: '5 series, from 3 sources.' })).toBeVisible();
	const holds = page.getByLabel('What it holds', { exact: true });
	await expect(holds).toContainText('ANIME');
	await expect(holds).toContainText(/1 CHAPTERS? READ · 1 EPISODES? WATCHED/);
	// The anime's source is an extension's, on EXTENSIONS' anime tab.
	await expect(page.getByLabel('Missing sources')).toContainText('Made-Up Shows');
	// Mihon's imports are another app's: no SAME LIBRARY band for Aniyomi's first.
	await expect(page.getByText(/THE SAME ANIYOMI LIBRARY CAME IN/)).toHaveCount(0);

	await page.getByRole('button', { name: 'IMPORT 5 SERIES →' }).click();
	// With reveal off the "+" manga is hidden: 4 of the 5.
	await expect(page.getByRole('heading', { name: '4 series came in.' })).toBeVisible({
		timeout: 20_000
	});
	await expect(page.getByRole('heading', { name: 'ANIYOMI BACKUP' })).toBeVisible();
	// Its anime source on EXTENSIONS' anime tab, its manga ones on the manga tab:
	// a link each, since one tab can't hold both.
	await expect(repositoryLinks(page)).toHaveCount(2);
	await expect(
		page.getByRole('link', { name: 'ADD AN ANIME REPOSITORY', exact: true })
	).toHaveAttribute('href', '/browse/extensions?kind=anime&tab=repos');
	await expect(
		page.getByRole('link', { name: 'ADD A MANGA REPOSITORY', exact: true })
	).toHaveAttribute('href', '/browse/extensions?tab=repos');
	// The two links leave the row's text readable on a phone and at the
	// tablet rules' narrowest, and each label fits its link.
	const noSourceRow = page.locator('section[aria-label="The result"] .r', {
		has: page.locator('a', { hasText: /^ADD AN? (\w+ )?REPOSITORY$/ })
	});
	const projectViewport = page.viewportSize()!;
	for (const width of [360, 600]) {
		await page.setViewportSize({ width, height: 800 });
		await expect
			.poll(() => noSourceRow.locator('.tx').evaluate((el) => el.getBoundingClientRect().width), {
				message: `the no-source row's text column at ${width} px`
			})
			.toBeGreaterThanOrEqual(150);
		for (const link of await repositoryLinks(page).all()) {
			const [label, box] = await link.evaluate((el) => [el.scrollWidth, el.clientWidth]);
			expect(label, `${await link.textContent()}'s label at ${width} px`).toBeLessThanOrEqual(box);
		}
	}
	await page.setViewportSize(projectViewport);
	// Chapters and episodes came in: no one unit to name.
	await expect(page.getByText('0 FILES CAME IN', { exact: true })).toBeVisible();

	// The anime, as anime, in the Anime root, every episode NOT DOWNLOADED.
	const db = new Database(dbPath, { readonly: true });
	const show = db
		.prepare(
			`SELECT s.kind, r.name AS root, (SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.available = 0) AS listed,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.read_at IS NOT NULL) AS seen
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.title = 'Harbour Lights After Rain'`
		)
		.get();
	const showId = (
		db.prepare(`SELECT id FROM series WHERE title = 'Harbour Lights After Rain'`).get() as {
			id: number;
		}
	).id;
	db.close();
	expect(show).toEqual({ kind: 'anime', root: 'Anime', listed: 2, seen: 1 });

	// Its MAL tracker's link is stored as a Mihon tracker's, and EDIT's ENTRY
	// says it came from Aniyomi's: the series is an anime.
	await page.goto(`/series/${showId}`);
	const line = page.locator('[data-row="lists"] [data-line="anilist"]');
	await expect(line.locator('.m')).toContainText('MAL 91003');
	await line.getByRole('button', { name: 'EDIT' }).click();
	await expect(
		page.getByRole('dialog', { name: 'Tracking' }).locator('.sl', { hasText: 'ENTRY' })
	).toContainText('FROM ANIYOMI’S MAL TRACKER');

	await page.goto('/import/log');
	await expect(page.getByText('ANIYOMI BACKUP · 4 SERIES')).toBeVisible();
});

/**
 * An LNReader backup, made up from the notes its importer was written from
 * (doc/IMPORT-LNREADER.md): a zip of JSON, two novels from an invented
 * plugin, the first chapter of one read.
 */
function lnreaderFile(name: string): string {
	const novel = (id: number, path: string, title: string, read: boolean) => ({
		id,
		path,
		pluginId: 'madeup.novels',
		name: title,
		inLibrary: true,
		isLocal: false,
		chapters: [1, 2].map((n) => ({
			path: `${path}/${n}`,
			name: `Chapter ${n}`,
			position: n,
			unread: !(read && n === 1),
			readTime: read && n === 1 ? '2026-11-02 10:30:00' : null
		}))
	});
	const path = join(files, name);
	writeFileSync(
		path,
		zip([
			{ name: 'Version.json', data: '{"version":"2.0.0"}', deflate: true },
			{
				name: 'NovelAndChapters/1.json',
				data: JSON.stringify(novel(1, 'novel/tidewater-letters', 'Tidewater Letters', true)),
				deflate: true
			},
			{
				name: 'NovelAndChapters/2.json',
				data: JSON.stringify(novel(2, 'novel/salt-and-lanterns', 'Salt and Lanterns', false)),
				deflate: true
			}
		])
	);
	return path;
}

test('an LNReader backup previews its novels, imports them into the novels’ root, and lands in the log', async ({
	page
}) => {
	const file = lnreaderFile('lnreader_backup_2026-11-09_11-00.zip');
	await page.goto('/import');
	await page.getByLabel('The backup file').setInputFiles(file);
	await page.waitForURL(/\/import\/\d+$/);
	await expect(page.getByRole('heading', { name: 'LNREADER BACKUP' })).toBeVisible();
	await expect(page.getByRole('heading', { name: '2 series, from 1 source.' })).toBeVisible();
	await expect(page.getByLabel('What it holds', { exact: true })).toContainText('NOVEL');
	// Its plugin is missing, and said as a plugin.
	await expect(page.getByText('Plugins you have: 0. Missing: 1.')).toBeVisible();
	await expect(page.getByLabel('Missing sources')).toContainText('madeup.novels');

	await page.getByRole('button', { name: 'IMPORT 2 SERIES →' }).click();
	await expect(page.getByRole('heading', { name: '2 series came in.' })).toBeVisible({
		timeout: 20_000
	});
	// Its plugins on EXTENSIONS' novels tab.
	await expect(repositoryLinks(page)).toHaveCount(1);
	await expect(page.getByRole('link', { name: 'ADD A REPOSITORY', exact: true })).toHaveAttribute(
		'href',
		'/browse/extensions?kind=novels&tab=repos'
	);
	// Its novels counted in the registry's unit, as the preview counted them.
	await expect(page.getByText('0 VOLUME FILES CAME IN', { exact: true })).toBeVisible();
	const db = new Database(dbPath, { readonly: true });
	const novels = db
		.prepare(
			`SELECT s.title, s.kind, r.name AS root,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.available = 0) AS listed,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.read_at IS NOT NULL) AS read
			FROM series s JOIN roots r ON r.id = s.root_id WHERE s.origin_key LIKE 'lnreader:madeup.novels:%'
			ORDER BY s.title`
		)
		.all();
	db.close();
	// The root named Library, as ADD's: the library's own, whatever its path.
	const root = 'Library';
	expect(novels).toEqual([
		{ title: 'Salt and Lanterns', kind: 'novel', root, listed: 2, read: 0 },
		{ title: 'Tidewater Letters', kind: 'novel', root, listed: 2, read: 1 }
	]);

	await page.goto('/import/log');
	await expect(page.getByText('LNREADER BACKUP · 2 SERIES')).toBeVisible();
	// Newest first: this import's entry.
	await page.getByRole('button', { name: 'OPEN ↓' }).first().click();
	await expect(page.getByText('NONE INSTALLED FOR MADEUP.NOVELS')).toBeVisible();
	await expect(page.locator('.kv .k', { hasText: /^PLUGINS$/ })).toBeVisible();
});
