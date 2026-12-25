/**
 * IMPORT A BACKUP in the web edition (doc/IMPORT-BACKUP.md): a Mihon
 * `.tachibk` picked in the browser, read, previewed and imported by the server
 * in the tab, with no engine and no fetcher. More than twenty series, because
 * the writer lets requests in after every twenty, or a quarter of a second,
 * and a file that small would not show it stopping there.
 *
 * After an import tsundoku asks catalogues for links and covers. Every request
 * to another site is answered here with a refusal, as a tab with no fetcher
 * meets one, and none may reach a real site. The series are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { gzipSync } from 'node:zlib';
import { backup } from '../../tests/helpers/mihon-fixture';
import { encode, type Msg } from '../../tests/helpers/protobuf-writer';
import { zip } from '../../tests/helpers/zip-writer';

const NAME = 'app.mihon_2026-11-02_03-14.tachibk';
/** The series the fixture has in its library, beside the ones made here, and how many of them are hidden. */
const FIXTURE = 4;
const HIDDEN = 1;
const title = (i: number) => `Paper Lantern ${String(i).padStart(4, '0')}`;

/** A backup with [count] invented series beside the fixture's, two chapters each, the first read. */
function file(count: number): Buffer {
	const more = Array.from({ length: count }, (_, i) => [
		[1, 2131019126180322627n],
		[2, `/series/paper-lantern-${i}`],
		[3, title(i)],
		...[1, 2].map((n) => [
			16,
			[
				[1, `/chapters/paper-lantern-${i}-${n}`],
				[2, `Chapter ${n}`],
				[9, { f32: n }],
				[4, n === 1]
			]
		]),
		[100, true]
	]);
	return gzipSync(backup([], more as never));
}

/** Refuses every request that leaves the app's own origin; `left` is any that got an answer. */
async function alone(context: BrowserContext, baseURL: string) {
	const origin = new URL(baseURL).origin;
	const away = (url: string) => /^https?:/.test(url) && new URL(url).origin !== origin;
	const asked: string[] = [];
	const left: string[] = [];
	context.on('response', (r) => {
		if (away(r.url())) left.push(r.url());
	});
	await context.route(
		(url) => away(url.href),
		(route) => {
			asked.push(new URL(route.request().url()).host);
			return route.abort();
		}
	);
	return { asked, left };
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await started(page);
}
async function started(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

const choose = (page: Page, buffer: Buffer, name = NAME) =>
	page
		.getByLabel('The backup file')
		.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });

test('a backup picked in the browser is read, previewed and imported, and is there after a reload', async ({
	context,
	page,
	baseURL
}) => {
	const net = await alone(context, baseURL!);
	const count = 45;
	const all = count + FIXTURE;
	await open(page, '/import');
	// What the page says of the file and the phone is this edition's.
	await expect(page.getByText('Copy the file to this computer')).toBeVisible();
	await expect(page.getByText('PAIR A PHONE')).toHaveCount(0);

	await choose(page, file(count));
	await expect(page.getByRole('heading', { name: `${all} series, from` })).toBeVisible({
		timeout: 30_000
	});
	await page.getByRole('button', { name: `IMPORT ${all} SERIES →` }).click();

	// The result counts what the viewer may see, and says the rest is hidden.
	const seen = all - HIDDEN;
	await expect(page.getByRole('heading', { name: `${seen} series came in.` })).toBeVisible({
		timeout: 60_000
	});
	// No folder on a computer to copy downloads into.
	await expect(page.getByText('it is read online, from its source')).toBeVisible();
	await expect(page.locator('.path')).toHaveCount(0);

	// What follows an import asks other sites, from the worker of this page: a second or so
	// after it ends, and never once the page is gone.
	await expect.poll(() => net.asked.length, { timeout: 60_000 }).toBeGreaterThan(0);

	// In the library, its reading with it, and still after a reload.
	const tile = page.locator('.grid .tile:visible', { hasText: title(count - 1) }).first();
	await open(page, '/?shelf=all&sort=title');
	await expect(tile).toBeVisible({ timeout: 30_000 });
	await page.reload();
	await started(page);
	await expect(tile).toBeVisible({ timeout: 30_000 });
	await tile.click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	await expect(page.getByText('2 · 1 READ').first()).toBeVisible({ timeout: 30_000 });

	expect(net.left).toEqual([]);
});

test('a file that is not a whole backup is refused with its sentence, and nothing comes in', async ({
	context,
	page,
	baseURL
}) => {
	await alone(context, baseURL!);
	await open(page, '/import');
	const whole = file(1);
	await choose(page, whole.subarray(0, whole.length - 60));
	await expect(page.getByRole('alert')).toContainText('THAT ISN’T WHOLE (CUT OFF IN THE COPY)', {
		timeout: 30_000
	});
	await choose(page, Buffer.from('some notes'), 'notes.txt');
	await expect(page.getByRole('alert')).toContainText(
		'NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS',
		{ timeout: 30_000 }
	);
});

test('a tab closed while it imports: STOPPED on the next visit, and the same file brings in the rest', async ({
	context,
	page,
	baseURL
}) => {
	// Two imports, and a busy machine writes a few series a second.
	test.setTimeout(300_000);
	await alone(context, baseURL!);
	const count = 120;
	const all = count + FIXTURE;
	const bytes = file(count);
	await open(page, '/import');
	await choose(page, bytes);
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 60_000 });
	// The page is answered while the import runs: the count moves.
	await expect(page.getByText('so keep tsundoku open until it')).toBeVisible({ timeout: 30_000 });
	await expect(page.locator('.count')).toHaveText(/^\d\d+ OF/, { timeout: 60_000 });
	await page.reload();
	await started(page);
	const stopped = page.getByRole('heading', { name: /^The import stopped after [\d,]+ series\.$/ });
	await expect(stopped).toBeVisible({ timeout: 30_000 });
	const wrote = Number((await stopped.innerText()).replace(/\D/g, ''));
	expect(wrote).toBeGreaterThan(0);
	expect(wrote).toBeLessThan(all);

	await open(page, '/import');
	await choose(page, bytes);
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 60_000 });
	const seen = all - HIDDEN;
	await expect(page.getByRole('heading', { name: `${seen} series came in.` })).toBeVisible({
		timeout: 180_000
	});
	// Merged, not doubled, and every one accounted for. The series being written
	// as the tab closed may be in the library and not yet in the stopped count.
	const numbers = page.getByLabel('The result').locator('.v');
	const fresh = Number(await numbers.nth(0).innerText());
	const merged = Number(await numbers.nth(1).innerText());
	expect(fresh + merged).toBe(seen);
	expect(merged - wrote).toBeGreaterThanOrEqual(0);
	expect(merged - wrote).toBeLessThanOrEqual(1);
});

/**
 * An Aniyomi backup (doc/IMPORT-ANIYOMI.md): Mihon's fixture, which its manga
 * are, with an invented show of two episodes appended, the first watched.
 * Protobuf messages concatenate, so the two are one top level.
 */
function aniyomiFile(): Buffer {
	const show = 7300000000000000031n;
	const half = encode([
		[
			3,
			[
				[1, show],
				[2, '/anime/kite-season'],
				[3, 'Kite Season on the Hill'],
				...[1, 2].map((n): Msg[number] => [
					16,
					[
						[1, `/anime/kite-season/${n}`],
						[2, `Episode ${n}`],
						[4, n === 1],
						[9, { f32: n }],
						[10, 2 - n]
					]
				])
			]
		],
		[
			103,
			[
				[1, 'Made-Up Shows'],
				[2, show]
			]
		]
	]);
	return gzipSync(Buffer.concat([backup(), half]));
}

test('an Aniyomi backup picked in the browser is read, previewed and imported, its anime as anime', async ({
	context,
	page,
	baseURL
}) => {
	const net = await alone(context, baseURL!);
	const all = FIXTURE + 1;
	await open(page, '/import');
	await choose(page, aniyomiFile(), 'aniyomi_2026-11-09_10-00.tachibk');
	await expect(page.getByRole('heading', { name: 'ANIYOMI BACKUP' })).toBeVisible({
		timeout: 30_000
	});
	await expect(page.getByRole('heading', { name: `${all} series, from 3 sources.` })).toBeVisible();
	await expect(page.getByLabel('What it holds', { exact: true })).toContainText(
		/1 EPISODES? WATCHED/
	);
	await page.getByRole('button', { name: `IMPORT ${all} SERIES →` }).click();
	await expect(page.getByRole('heading', { name: `${all - HIDDEN} series came in.` })).toBeVisible({
		timeout: 60_000
	});
	// No folder on a computer to copy downloads into: every episode came in listed.
	await expect(page.getByText('it is read online, from its source')).toBeVisible();
	await expect(page.locator('.path')).toHaveCount(0);

	await open(page, '/?shelf=all&sort=title');
	const tile = page.locator('.grid .tile:visible', { hasText: 'Kite Season on the Hill' }).first();
	await expect(tile).toBeVisible({ timeout: 30_000 });
	expect(net.left).toEqual([]);
});

/**
 * An LNReader backup (doc/IMPORT-LNREADER.md): a zip of JSON, inflated in the
 * tab by web/zlib.js. One invented novel of two chapters, the first read.
 */
function lnreaderFile(): Buffer {
	const novel = {
		id: 1,
		path: 'novel/paper-cranes',
		pluginId: 'madeup.novels',
		name: 'A Thousand Paper Cranes Later',
		inLibrary: true,
		isLocal: false,
		chapters: [1, 2].map((n) => ({
			path: `novel/paper-cranes/${n}`,
			name: `Chapter ${n}`,
			position: n,
			unread: n !== 1
		}))
	};
	return zip([
		{ name: 'Version.json', data: '{"version":"2.0.0"}', deflate: true },
		{ name: 'NovelAndChapters/1.json', data: JSON.stringify(novel), deflate: true }
	]);
}

test('an LNReader backup picked in the browser is read, previewed and imported, its novel as a novel', async ({
	context,
	page,
	baseURL
}) => {
	const net = await alone(context, baseURL!);
	await open(page, '/import');
	await choose(page, lnreaderFile(), 'lnreader_backup_2026-11-09_11-00.zip');
	await expect(page.getByRole('heading', { name: 'LNREADER BACKUP' })).toBeVisible({
		timeout: 30_000
	});
	await expect(page.getByRole('heading', { name: '1 series, from 1 source.' })).toBeVisible();
	await page.getByRole('button', { name: 'IMPORT 1 SERIES →' }).click();
	await expect(page.getByRole('heading', { name: '1 series came in.' })).toBeVisible({
		timeout: 60_000
	});
	await expect(page.getByText('it is read online, from its source')).toBeVisible();
	await expect(page.locator('.path')).toHaveCount(0);

	await open(page, '/?shelf=all&sort=title');
	const tile = page
		.locator('.grid .tile:visible', { hasText: 'A Thousand Paper Cranes Later' })
		.first();
	await expect(tile).toBeVisible({ timeout: 30_000 });
	expect(net.left).toEqual([]);
});
