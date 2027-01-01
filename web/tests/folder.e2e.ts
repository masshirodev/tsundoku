/**
 * The web edition's folder of the reader's own (doc/WEB-FOLDER.md), in the
 * browsers. The native picker cannot be driven, so each way in is reached as
 * its browser would reach it, a case per answer (doc/TESTING.md, "The web
 * edition"):
 *
 * - Chromium, a kept folder: `showDirectoryPicker` answers a real directory
 *   handle, a folder of this site's own storage (OPFS) the test filled; its
 *   permissions are wrapped to answer `prompt`, `granted` or `denied`, on the
 *   page by an init script and in the server worker by the worker's own
 *   evaluate. A handle kept in IndexedDB crashes Chromium's off-the-record
 *   contexts when read back (measured: the renderer closes), so these run in a
 *   persistent context of their own.
 * - Only `webkitdirectory`: Firefox for real, and Chromium with the picker
 *   taken away (Safari's path), the folder given by `setInputFiles`.
 * - A phone: touch and no hover, OPEN FILES copied in.
 *
 * Series titles are invented; CBZs come from the zip writer, their pages are
 * real PNGs, and a chapter counts as read only when its image has drawn.
 */
import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Locator,
	type Page
} from '@playwright/test';
import { stringify } from 'devalue';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { rar4, rar5 } from '../../tests/fixtures/formats/rar';
import { zip } from '../../tests/helpers/zip-writer';
import { lostAnswer } from '../../src/lib/web/takeover';

// Each worker's own, so one worker's clean-up never takes another's files.
mkdirSync(join(process.cwd(), 'temp'), { recursive: true });
const scratch = mkdtempSync(join(process.cwd(), 'temp', 'web-folder-e2e-'));
/**
 * A folder of a case's own under `scratch`, made again first: the file's
 * `afterAll` removes it when a worker leaves the file, and a worker that comes
 * back to the file later keeps this module, and its `scratch`, as loaded.
 */
const scratchDir = (prefix: string) => {
	mkdirSync(scratch, { recursive: true });
	return mkdtempSync(join(scratch, prefix));
};

/** A real page: a small grey PNG. */
const png = await sharp({
	create: { width: 40, height: 60, channels: 3, background: { r: 120, g: 120, b: 120 } }
})
	.png()
	.toBuffer();
const cbz = (pages: number) =>
	zip(
		Array.from({ length: pages }, (_, i) => ({
			name: `${String(i + 1).padStart(3, '0')}.png`,
			data: png
		}))
	);
/** A CBR, written by hand (tests/fixtures/formats/rar.ts): its pages the same PNG. */
const cbr = (pages: number) =>
	rar5(Array.from({ length: pages }, (_, i) => [`${String(i + 1).padStart(3, '0')}.png`, png]));
/** A CBR cut off inside its last page: it doesn't open. */
const cutCbr = () => cbr(2).subarray(0, cbr(2).length - 40);

/** The folder every case picks, as relative path → bytes: three series and three files not read, of nine. */
const TREE: Record<string, Buffer> = {
	'Lantern Bay/Lantern Bay Ch. 1.cbz': cbz(2),
	'Lantern Bay/Lantern Bay Ch. 2.cbz': cbz(2),
	'Paper Moths/Chapter 1/001.png': png,
	'Paper Moths/Chapter 1/002.png': png,
	'Glass Orchard/Vol 1.cbz': cbz(3),
	'Glass Orchard/Vol 2.cbr': cbr(2),
	'Glass Orchard/Art book.pdf': Buffer.from('%PDF-1.4'),
	'Glass Orchard/Vol 3.cbz': cbz(3).subarray(0, 60),
	'Glass Orchard/Vol 4.cbr': cutCbr()
};

/** The same folder on disk, for `setInputFiles` (Firefox's and Safari's way). */
function onDisk(name = 'Comics'): string {
	const root = join(scratchDir('pick-'), name);
	for (const [rel, bytes] of Object.entries(TREE)) {
		mkdirSync(join(root, rel, '..'), { recursive: true });
		writeFileSync(join(root, rel), bytes);
	}
	return root;
}

test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function ready(page: Page) {
	if (process.env.FOLDER_DEBUG && !(page as unknown as { _dbg?: boolean })._dbg) {
		(page as unknown as { _dbg?: boolean })._dbg = true;
		page.on('console', (m) => console.log('[page]', m.text().slice(0, 400)));
		page.on('worker', (w) =>
			w.on('console', (m) => console.log('[worker]', m.text().slice(0, 400)))
		);
		for (const w of page.workers())
			w.on('console', (m) => console.log('[worker]', m.text().slice(0, 400)));
	}
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/**
 * A folder given to a `webkitdirectory` input. Done once the input's `change`
 * has fired, not when `setInputFiles` returns: in Firefox under load the call
 * with a directory now and then never returns although the page has the
 * files (the scan runs and its end is drawn), and every step after it then
 * waits out the test's timeout. A real refusal of the call still fails it.
 */
async function handFolder(input: Locator, path: string) {
	// Counted at the document, from before the call starts: a `change` that
	// comes first is seen, and so is one on an input drawn anew meanwhile.
	const page = input.page();
	const count = () =>
		page.evaluate(() => (window as unknown as { fileChanges?: number }).fileChanges ?? 0);
	await page.evaluate(() => {
		const w = window as unknown as { fileChanges?: number };
		if (w.fileChanges !== undefined) return;
		w.fileChanges = 0;
		document.addEventListener(
			'change',
			(e) => {
				if ((e.target as HTMLInputElement | null)?.type === 'file') w.fileChanges! += 1;
			},
			true
		);
	});
	const before = await count();
	const changed = expect.poll(count, { timeout: 60_000 }).toBeGreaterThan(before);
	const set = input.setInputFiles(path);
	// Left running when `change` wins; its end, or its error, then reaches nobody.
	set.catch(() => {});
	await Promise.race([set.then(() => changed), changed]);
}

/** A chapter's first page, once its image has really drawn. */
async function drawn(page: Page) {
	const img = page.getByRole('img', { name: 'Page 1', exact: true }).first();
	await expect(img).toBeVisible({ timeout: 30_000 });
	await expect
		.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 30_000 })
		.toBe(40);
}

/** The server worker of the tab that leads. */
async function serverWorker(page: Page) {
	await expect
		.poll(() => page.workers().some((w) => w.url().includes('/server/worker.js')))
		.toBe(true);
	return page.workers().find((w) => w.url().includes('/server/worker.js'))!;
}

/** A later visit in Chromium: the worker's kept handle answers `prompt`, as a real one does after a visit ends. */
async function laterVisit(page: Page) {
	const worker = await serverWorker(page);
	await worker.evaluate(() => {
		(
			FileSystemHandle.prototype as unknown as { queryPermission: () => Promise<string> }
		).queryPermission = async () => 'prompt';
	});
	await page.evaluate(() =>
		(window as unknown as { __tsundokuFolder: (m: unknown) => Promise<unknown> }).__tsundokuFolder({
			op: 'find'
		})
	);
	// The tab is come back to, as after a visit away: the screens ask the folder again.
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(page.locator('[data-folder-row]')).toContainText('○', { timeout: 15_000 });
}

/** Opens a series from the library by its invented title. */
async function openSeries(page: Page, title: string) {
	// From ALL: a series read leaves NEW, where the library opens after a scan.
	// By the sidebar where there is one: a whole load of the leading tab would start
	// its server worker again, and with it the permission the case wrapped there.
	const all = page.locator('.sidebar a[href="/?shelf=all"]');
	if (await all.isVisible()) await all.click();
	else {
		await page.goto('/?shelf=all');
		await ready(page);
	}
	await page.locator('.grid .tile:visible', { hasText: title }).first().click();
	await expect(page).toHaveURL(/\/series\/\d+/);
}

/**
 * The next POST whose URL ends in [end] gets [answer] in the page: a tab's
 * posts are answered by its own service worker, out of `page.route`'s sight
 * (web-edition.e2e.ts' `loseNext` does the same). It never reaches the server,
 * unless [land]: then it does, and its real answer is dropped for [answer].
 */
async function answerNext(page: Page, end: string, answer: Response, land = false) {
	await page.evaluate(
		({ end, body, status, type, land }) => {
			const real = window.fetch;
			window.fetch = (input, init) => {
				if (init?.method !== 'POST' || !String(input).endsWith(end)) return real(input, init);
				window.fetch = real;
				const said = () => new Response(body, { status, headers: { 'content-type': type } });
				return land ? real(input, init).then(said, said) : Promise.resolve(said());
			};
		},
		{
			end,
			body: await answer.text(),
			status: answer.status,
			type: answer.headers.get('content-type')!,
			land
		}
	);
}

/** The relay's own answer for a post lost with the tab that ran the server (`lostAnswer`). */
const lostFor = (end: string) =>
	lostAnswer(
		new Request(`http://x${end}`, {
			method: 'POST',
			headers: end.includes('?/') ? { 'x-sveltekit-action': 'true' } : {}
		})
	);
const loseNext = (page: Page, end: string) => answerNext(page, end, lostFor(end));
/** A post that reached the library and did its work, whose answer was then lost with the tab. */
const landThenLose = (page: Page, end: string) => answerNext(page, end, lostFor(end), true);

/** `?/scan` refused as the library refuses it (`fail(400, { scanMessage })`), in invented words. */
const REFUSAL = 'THE LANTERN SHELF IS SHUT · TRY AGAIN AT DUSK';
const refuseNextScan = (page: Page) =>
	answerNext(
		page,
		'/?/scan',
		Response.json({ type: 'failure', status: 400, data: stringify({ scanMessage: REFUSAL }) })
	);

/** What a write nobody confirmed says in a tab (words.ts' `notDone`). */
const UNSURE = 'THE CHANGE IS NOT CONFIRMED · TSUNDOKU DID NOT ANSWER';

// The series screen draws its ▶ twice (the page's and the panel's), one hidden by layout.
const chapterLink = (page: Page) => page.locator('a[href^="/read/"]:visible').first();

test.describe('Chromium: a kept folder', () => {
	test.skip(
		({ browserName }) => browserName !== 'chromium',
		'the picker and its handles are Chromium’s'
	);

	let context: BrowserContext;
	test.beforeEach(async ({ baseURL }) => {
		const dir = scratchDir('profile-');
		context = await chromium.launchPersistentContext(dir, {
			baseURL,
			viewport: { width: 1440, height: 900 }
		});
		// The picker answers a folder of this site's own storage, filled below; the
		// page's permission is what `tsundoku-test-permission` says.
		await context.addInitScript(() => {
			const w = window as unknown as Record<string, unknown>;
			w.showDirectoryPicker = async () =>
				(
					await (await navigator.storage.getDirectory()).getDirectoryHandle('fixture')
				).getDirectoryHandle('Comics');
			const proto = FileSystemHandle.prototype as unknown as Record<string, unknown>;
			proto.requestPermission = async () =>
				localStorage.getItem('tsundoku-test-permission') ?? 'granted';
		});
	});
	test.afterEach(async () => {
		await context?.close();
	});

	async function fill(page: Page) {
		const files = Object.entries(TREE).map(([rel, b]) => [rel, [...b]] as const);
		await page.evaluate(async (files) => {
			const root = await (
				await navigator.storage.getDirectory()
			).getDirectoryHandle('fixture', { create: true });
			const top = await root.getDirectoryHandle('Comics', { create: true });
			for (const [rel, bytes] of files) {
				const parts = rel.split('/');
				let dir = top;
				for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
				const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
				await w.write(new Uint8Array(bytes));
				await w.close();
			}
		}, files);
	}

	test('pick, the scan’s end with NOT READ, a chapter that draws; then a later visit asks on the first ▶ only', async () => {
		test.setTimeout(300_000);
		const page = await context.newPage();
		await page.goto('/');
		await ready(page);
		await fill(page);

		// GET STARTED's web variant: one step of its own, counted 0 OF 1.
		await expect(page.getByText('Your own comics and books, read here.')).toBeVisible();
		await expect(page.getByText('0 OF 1').first()).toBeVisible();
		await page.getByRole('button', { name: 'OPEN A FOLDER →' }).click();

		// The scan's end: three series, three files named.
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		await page.getByRole('button', { name: 'SHOW THE 3 →' }).click();
		const list = page.locator('[data-not-read]');
		await expect(list).toContainText('Glass Orchard/Art book.pdf');
		await expect(list).toContainText('THE PDF DOESN’T OPEN WHOLE · COPY IT AGAIN');
		await expect(list).toContainText('Glass Orchard/Vol 3.cbz');
		await expect(list).toContainText('Glass Orchard/Vol 4.cbr');
		await expect(list).toContainText('THE ARCHIVE ENDS EARLY · COPY IT AGAIN');
		// The whole CBR is read, so it isn't named.
		await expect(list).not.toContainText('Vol 2.cbr');
		await list.getByRole('button', { name: 'CLOSE' }).click();

		// The sidebar's row, and GET STARTED's count now 1 / 1.
		await expect(page.locator('[data-folder-row]')).toContainText('Comics');
		await expect(page.locator('[data-folder-row]')).toContainText('READ JUST NOW');
		await expect(page.locator('.sidebar').getByText('1 / 1')).toBeVisible();

		// A chapter from the folder draws: the page through the mount, the zip
		// stand-ins and the browser's inflate.
		await openSeries(page, 'Lantern Bay');
		await chapterLink(page).click();
		await drawn(page);
		await page.close();

		// A later visit: the library browses, and asks nothing.
		const later = await context.newPage();
		await later.goto('/');
		await ready(later);
		await laterVisit(later);
		await openSeries(later, 'Lantern Bay');
		await expect(later.locator('[data-folder-row]')).toContainText(
			'○ ASKED ON THE FIRST ▶ OF A VISIT'
		);
		await expect(later.locator('[data-folder-ask]')).toHaveCount(0);

		// A push (a tap on a chapter): held, asked; NOT NOW stays where it was.
		const at = later.url();
		await chapterLink(later).click();
		const ask = later.locator('[data-folder-ask]');
		await expect(ask).toBeVisible();
		await expect(ask).toContainText('READ FROM COMICS');
		await ask.getByRole('button', { name: 'NOT NOW' }).click();
		await expect(ask).toHaveCount(0);
		expect(later.url()).toBe(at);

		// A goto, not a link: CONTINUE's Resume, from the library.
		await later.locator('.sidebar a.brand').click();
		await expect(later).toHaveURL(/\/(\?.*)?$/);
		// The scan's end hides CONTINUE until it is put away, if it is still up.
		const resume = later.getByRole('button', { name: 'Resume Lantern Bay' });
		const put = later.getByRole('button', { name: 'Dismiss this band' }).first();
		await expect(resume.or(put).first()).toBeVisible();
		if (await put.isVisible()) await put.click();
		await expect(resume).toBeVisible();
		const home = later.url();
		await resume.click();
		await expect(later.locator('[data-folder-ask]')).toBeVisible();
		await later.locator('[data-folder-ask]').getByRole('button', { name: 'NOT NOW' }).click();
		await expect(later.locator('[data-folder-ask]')).toHaveCount(0);
		expect(later.url()).toBe(home);
		await resume.click();
		await later
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await expect(later).toHaveURL(/\/read\/\d+/);
		await drawn(later);
		// Back to the series, the visit's grant gone again, for the ▶ below.
		await openSeries(later, 'Lantern Bay');
		await laterVisit(later);

		// ALLOW AND READ →: the chapter opens and draws.
		await chapterLink(later).click();
		await later
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await expect(later).toHaveURL(/\/read\/\d+/);
		await drawn(later);

		// A popstate into the reader: back to the series, the visit's grant gone
		// again, then forward: asked, allowed, read.
		await later.goBack();
		await expect(later).toHaveURL(/\/series\/\d+/);
		await laterVisit(later);
		await later.goForward();
		await expect(later.locator('[data-folder-ask]')).toBeVisible();
		await later
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await expect(later).toHaveURL(/\/read\/\d+/);
		await drawn(later);
		const reader = later.url();

		// A whole load of the reader (a bookmark, in a second tab): no navigation
		// to hold, so the ask opens over the reader; ALLOW reads it again.
		await later.goto(at);
		await ready(later);
		await laterVisit(later);
		const tab = await context.newPage();
		await tab.goto(reader);
		await ready(tab);
		await expect(tab.locator('[data-folder-ask]')).toBeVisible({ timeout: 30_000 });
		await tab
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await drawn(tab);
	});

	test('OPEN A FOLDER says a choice lost with the tab, and a scan refused or lost, where it was pressed', async () => {
		test.setTimeout(300_000);
		const page = await context.newPage();
		await page.goto('/');
		await ready(page);
		await fill(page);
		const open = page.getByRole('button', { name: 'OPEN A FOLDER →' });
		const said = page.locator('[data-open-folder] [role="status"]');

		// The library's record of the folder, lost with the tab: not confirmed, never refused.
		await loseNext(page, '/api/folder');
		await open.click();
		await expect(said).toHaveText(UNSURE);
		await expect(page.getByText(/REFUSED/)).toHaveCount(0);

		// Chosen now, and its scan refused: the library's own words. GET STARTED's
		// step ticks on series, so OPEN A FOLDER stays, and says it.
		await refuseNextScan(page);
		await open.click();
		await expect(said).toHaveText(REFUSAL);
		await expect(page.locator('[data-folder-row]')).toContainText('Comics');

		// And its scan lost with the tab.
		await loseNext(page, '/?/scan');
		await open.click();
		await expect(said).toHaveText(UNSURE);

		// SETTINGS' REMOVE, done by the library but its answer lost with the tab:
		// the next answer has no folder, so the row goes and its sheet closes.
		await page.goto('/settings?section=library');
		await ready(page);
		const sheet = page.locator('[data-remove-folder]');
		await page.locator('[data-row="folder"]').getByRole('button', { name: 'REMOVE' }).click();
		await landThenLose(page, '/api/folder');
		await sheet.getByRole('button', { name: 'REMOVE' }).click();
		const row = page.locator('[data-row="folder"]');
		await expect(row).toContainText('None');
		await expect(sheet).toHaveCount(0);

		// Then, on the same page, the FOLDER row with no folder: its OPEN A FOLDER
		// goes with the row once the folder is read again, REMOVE's sheet does not
		// open by itself over it, and the scan's refusal stays, under SETTINGS'
		// own folder rows.
		await refuseNextScan(page);
		await row.getByRole('button', { name: 'OPEN A FOLDER →' }).click();
		await expect(row).toContainText('Comics');
		await expect(page.locator('[data-folder-note]')).toHaveText(REFUSAL);
		await expect(sheet).toHaveCount(0);
	});

	test('a folder gone since it was read: RESCAN says it isn’t where it was, and reads nothing', async () => {
		test.setTimeout(300_000);
		const page = await context.newPage();
		await page.goto('/');
		await ready(page);
		await fill(page);
		await page.getByRole('button', { name: 'OPEN A FOLDER →' }).click();
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		// Moved away on the computer: the folder is no longer there to walk.
		await page.evaluate(async () => {
			const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('fixture');
			await root.removeEntry('Comics', { recursive: true });
		});
		await page.locator('form[data-rescan] button').click();
		await page
			.locator('[role="dialog"]')
			.getByRole('button', { name: 'RESCAN', exact: true })
			.click();
		await expect(page.getByText('○ COMICS ISN’T WHERE IT WAS')).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('[data-folder-row]')).toContainText('○ NOT FOUND · CHOOSE IT AGAIN');
		// The refusal says why, where RESCAN's answer goes.
		await expect(page.getByText(/COMICS CAN’T BE READ IN THIS VISIT/).first()).toBeVisible();
		// And the library is still there, its series as they were.
		await page.locator('.sidebar a[href="/?shelf=all"]').click();
		await expect(page.locator('.grid .tile', { hasText: 'Lantern Bay' })).not.toHaveCount(0);

		// SETTINGS' RESCAN says it too, under its own folder rows: the real
		// refusal, then one lost with the tab. Read there, never page-wide: the
		// sidebar's RESCAN above wrote the same refusal into the layout's note.
		await page.goto('/settings?section=library');
		await ready(page);
		const rescan = page.locator('[data-row="folder"]').getByRole('button', { name: 'RESCAN' });
		const note = page.locator('[data-folder-note]');
		await rescan.click();
		await expect(note).toContainText('COMICS CAN’T BE READ IN THIS VISIT');
		await loseNext(page, '/?/scan');
		await rescan.click();
		await expect(note).toHaveText(UNSURE);

		// The moved band's CHOOSE IT AGAIN, the folder back and its scan lost:
		// the layer's own band says so.
		await fill(page);
		await loseNext(page, '/?/scan');
		await page.getByRole('button', { name: 'CHOOSE IT AGAIN' }).click();
		const band = page.locator('.band', { hasText: 'THE CHANGE IS NOT CONFIRMED' });
		await expect(band).toContainText('TSUNDOKU DID NOT ANSWER');
		await expect(page.getByText('○ COMICS ISN’T WHERE IT WAS')).toHaveCount(0);
		await band.getByRole('button', { name: 'Dismiss this band' }).click();
		await expect(band).toHaveCount(0);
	});

	test('refused on a later visit: the band, the next ▶ asks again, and RESCAN refuses rather than read nothing', async () => {
		test.setTimeout(300_000);
		const page = await context.newPage();
		await page.goto('/');
		await ready(page);
		await fill(page);
		await page.getByRole('button', { name: 'OPEN A FOLDER →' }).click();
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });

		await laterVisit(page);
		await page.evaluate(() => localStorage.setItem('tsundoku-test-permission', 'denied'));
		await openSeries(page, 'Paper Moths');
		const at = page.url();
		await chapterLink(page).click();
		await page
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await expect(page.getByText('○ CHROME WASN’T ALLOWED TO READ COMICS')).toBeVisible();
		expect(page.url()).toBe(at);
		await expect(page.locator('[data-folder-row]')).toContainText('○ NOT ALLOWED THIS VISIT');

		// The next ▶ asks again.
		await chapterLink(page).click();
		await expect(page.locator('[data-folder-ask]')).toBeVisible();
		await page.locator('[data-folder-ask]').getByRole('button', { name: 'NOT NOW' }).click();

		// A scan of a folder this visit cannot read refuses, saying why.
		const answer = await page.evaluate(() =>
			fetch('/api/scan', { method: 'POST' }).then((r) => r.json())
		);
		expect(answer).toMatchObject({ started: false });
		expect(String(answer.message)).toContain('COMICS CAN’T BE READ IN THIS VISIT');
		// And the chapters are all still there to read once it is allowed.
		await page.evaluate(() => localStorage.setItem('tsundoku-test-permission', 'granted'));
		await chapterLink(page).click();
		await page
			.locator('[data-folder-ask]')
			.getByRole('button', { name: 'ALLOW AND READ →' })
			.click();
		await drawn(page);
	});

	test('REMOVE: keeping the series, then taking them out, and the same folder bringing them back', async () => {
		test.setTimeout(300_000);
		const page = await context.newPage();
		await page.goto('/');
		await ready(page);
		await fill(page);
		await page.getByRole('button', { name: 'OPEN A FOLDER →' }).click();
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		// Read a chapter to its first page: read state to bring back.
		await openSeries(page, 'Lantern Bay');
		await chapterLink(page).click();
		await drawn(page);

		await page.goto('/settings?section=library');
		await ready(page);
		const row = page.locator('[data-row="folder"]');
		await expect(row).toContainText('Comics');
		await expect(row).toContainText('3 SERIES');
		await expect(page.locator('[data-row="not-read"]')).toContainText('3 files');

		// Keep its series (the default). Lost with the tab first: the sheet stays,
		// saying the change is not confirmed, and REMOVE is pressed again.
		await row.getByRole('button', { name: 'REMOVE' }).click();
		const sheet = page.locator('[data-remove-folder]');
		await expect(sheet.getByRole('radio', { name: /Keep its 3 series/ })).toBeChecked();
		await loseNext(page, '/api/folder');
		await sheet.getByRole('button', { name: 'REMOVE' }).click();
		await expect(sheet.getByRole('status')).toHaveText(UNSURE);
		await expect(sheet.getByRole('status')).toBeInViewport();
		await sheet.getByRole('button', { name: 'REMOVE' }).click();
		await expect(page.locator('[data-row="folder"]')).toContainText('None');
		await page.goto('/');
		await page.goto('/?shelf=all');
		await ready(page);
		await expect(page.locator('.grid .tile', { hasText: 'Lantern Bay' })).not.toHaveCount(0);

		// No folder now: SETTINGS' FOLDER row opens one again, then it is taken out.
		await page.goto('/settings?section=library');
		await ready(page);
		await page
			.locator('[data-row="folder"]')
			.getByRole('button', { name: 'OPEN A FOLDER →' })
			.click();
		await expect(page.locator('[data-row="folder"]')).toContainText('Comics', { timeout: 60_000 });
		await page.goto('/settings?section=library');
		await ready(page);
		await page.locator('[data-row="folder"]').getByRole('button', { name: 'REMOVE' }).click();
		await page
			.locator('[data-remove-folder]')
			.getByRole('radio', { name: /Take its 3 series out/ })
			.check();
		await page.locator('[data-remove-folder]').getByRole('button', { name: 'REMOVE' }).click();
		await expect(page.locator('[data-row="folder"]')).toContainText('None');
		await page.goto('/');
		await ready(page);
		await page.goto('/?shelf=all');
		await ready(page);
		await expect(page.locator('.grid .tile', { hasText: 'Lantern Bay' })).toHaveCount(0);

		// The same folder again: the series are back, the chapter read as it was.
		await page.getByRole('button', { name: 'OPEN A FOLDER →' }).click();
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		await openSeries(page, 'Lantern Bay');
		// What was read came back with it: HISTORY lists the series again.
		await page.goto('/history');
		await ready(page);
		await expect(page.getByText('Lantern Bay').first()).toBeVisible();
	});
});

test.describe('only webkitdirectory: read from the folder, or copy it in', () => {
	// Chromium with the picker taken away walks Safari's path; Firefox is itself.
	test.beforeEach(async ({ page, browserName }) => {
		if (browserName === 'chromium')
			await page.addInitScript(() => {
				delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
			});
	});

	/**
	 * Refuses every WebAssembly file the build emits, as a tab offline would
	 * fail to fetch it: the decoders' (libarchive, pdf.js') are carried inside
	 * the server worker's own code, which the service worker keeps.
	 */
	const noWasmFetched = (page: Page) =>
		page.context().route(/\/_app\/immutable\/assets\/[^/]+\.wasm$/, (r) => r.abort());

	async function pick(page: Page, path: string) {
		await page.locator('[data-open-folder="pick"]').waitFor();
		await handFolder(page.locator('[data-open-folder-input]'), path);
	}

	test('READ FROM THE FOLDER, then a later visit chooses it again to read', async ({ page }) => {
		test.setTimeout(300_000);
		await page.goto('/');
		await ready(page);
		await expect(page.getByRole('button', { name: 'OPEN A FOLDER →' })).toBeVisible();
		await pick(page, onDisk());
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		const choice = page.locator('[data-folder-choice]');
		await expect(choice).toContainText('HOW TO READ COMICS');
		await choice.getByRole('button', { name: 'READ FROM THE FOLDER' }).click();
		await expect(choice).toHaveCount(0);

		// This visit reads it.
		await openSeries(page, 'Lantern Bay');
		await chapterLink(page).click();
		await drawn(page);

		// A later visit (a reload: the tab's Files are gone with it).
		await page.goto('/');
		await page.reload();
		await ready(page);
		await expect(page.locator('[data-folder-row]')).toContainText('○ CHOOSE IT AGAIN TO READ');
		await openSeries(page, 'Lantern Bay');
		await chapterLink(page).click();
		const ask = page.locator('[data-folder-ask]');
		await expect(ask).toContainText('Choose the folder Comics again to read.');
		await handFolder(page.locator('[data-choose-again]'), onDisk());
		await expect(page).toHaveURL(/\/read\/\d+/);
		await drawn(page);
	});

	test('a 7z reads as a CBZ does: its page draws, one named .cbz too, and one cut short is NOT READ', async ({
		page
	}) => {
		test.setTimeout(300_000);
		await noWasmFetched(page);
		// Made by tests/fixtures/formats/make.ts: real 7z archives, decoded in the server worker.
		const made = (n: string) => readFileSync(join(process.cwd(), 'tests/fixtures/formats', n));
		const root = join(scratchDir('sevenz-'), 'Comics');
		mkdirSync(join(root, 'Paper Lantern'), { recursive: true });
		writeFileSync(join(root, 'Paper Lantern/Paper Lantern 03.cb7'), made('paper-lantern.cb7'));
		writeFileSync(join(root, 'Paper Lantern/Paper Lantern 04.cbz'), made('method-lzma2.cb7'));
		writeFileSync(join(root, 'Paper Lantern/Paper Lantern 05.cb7'), made('cut-short.cb7'));
		await page.goto('/');
		await ready(page);
		await pick(page, root);
		await expect(page.getByText('✓ 1 SERIES · 1 FILE NOT READ')).toBeVisible({ timeout: 120_000 });
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: 'READ FROM THE FOLDER' })
			.click();
		await openSeries(page, 'Paper Lantern');
		await expect(page.locator('a[href^="/read/"]:visible')).not.toHaveCount(0);
		await chapterLink(page).click();
		await drawn(page);
	});

	test('a CBR reads in a tab: its page draws, a RAR 4 and one named .cbz too, and one cut short is NOT READ', async ({
		page
	}) => {
		test.setTimeout(300_000);
		const root = join(scratchDir('cbr-'), 'Comics');
		mkdirSync(join(root, 'Kiln Road'), { recursive: true });
		writeFileSync(join(root, 'Kiln Road/Kiln Road 01.cbr'), cbr(2));
		writeFileSync(
			join(root, 'Kiln Road/Kiln Road 02.cbr'),
			rar4([
				['001.png', png],
				['002.png', png]
			])
		);
		writeFileSync(join(root, 'Kiln Road/Kiln Road 03.cbz'), cbr(1));
		writeFileSync(join(root, 'Kiln Road/Kiln Road 04.cbr'), cutCbr());
		await page.goto('/');
		await ready(page);
		await pick(page, root);
		await expect(page.getByText('✓ 1 SERIES · 1 FILE NOT READ')).toBeVisible({ timeout: 120_000 });
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: 'READ FROM THE FOLDER' })
			.click();
		await openSeries(page, 'Kiln Road');
		await expect(page.locator('a[href^="/read/"]:visible')).not.toHaveCount(0);
		await chapterLink(page).click();
		await drawn(page);
	});

	test('a CBR whose pages the browser’s share has no room for: the scan ends and names it so, and the rest reads', async ({
		page,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', 'the share is made small by Chromium’s own quota (CDP)');
		test.setTimeout(300_000);
		const root = join(scratchDir('full-'), 'Comics');
		mkdirSync(join(root, 'Reed Harbor'), { recursive: true });
		// Noise, which nothing packs smaller: 24 MiB of pages against 8 MiB of room.
		writeFileSync(
			join(root, 'Reed Harbor/Reed Harbor 01.cbr'),
			rar5([
				['000.png', png],
				...Array.from({ length: 6 }, (_, i): [string, Buffer] => [
					`${String(i + 1).padStart(3, '0')}.jpg`,
					randomBytes(4 * 1024 ** 2)
				])
			])
		);
		writeFileSync(join(root, 'Reed Harbor/Reed Harbor 02.cbz'), cbz(2));
		await page.goto('/');
		await ready(page);
		// What the site keeps settles first (the service worker fills its caches
		// after the boot), so the room left is the scan's alone.
		const usage = () => page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
		let used = await usage();
		await expect
			.poll(
				async () => {
					const was = used;
					used = await usage();
					return used === was;
				},
				{ timeout: 60_000, intervals: [1_000] }
			)
			.toBe(true);
		// The file system's share alone (Chromium's own figure): the service
		// worker's caches can still grow by megabytes while a page is opened.
		const files = () =>
			page.evaluate(async () => {
				const { usageDetails } = (await navigator.storage.estimate()) as {
					usageDetails?: { fileSystem?: number };
				};
				return usageDetails?.fileSystem ?? 0;
			});
		const filesBefore = await files();
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Storage.overrideQuotaForOrigin', {
			origin: new URL(page.url()).origin,
			quotaSize: used + 8 * 1024 ** 2
		});
		await pick(page, root);
		await expect(page.getByText('✓ 1 SERIES · 1 FILE NOT READ')).toBeVisible({ timeout: 120_000 });
		await page.getByRole('button', { name: 'SHOW THE 1 →' }).click();
		const list = page.locator('[data-not-read]');
		await expect(list).toContainText('Reed Harbor/Reed Harbor 01.cbr');
		await expect(list).toContainText(
			'NO ROOM LEFT TO KEEP ITS PAGES · FREE SOME SPACE, THEN RESCAN'
		);
		await list.getByRole('button', { name: 'CLOSE' }).click();
		// What it unpacked before the refusal is gone: the files are back near
		// where they stood before the pick (one page alone is 4 MiB), not merely
		// under a quota they can't pass anyway.
		await expect.poll(files, { timeout: 30_000 }).toBeLessThan(filesBefore + 2 * 1024 ** 2);
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: 'READ FROM THE FOLDER' })
			.click();
		await openSeries(page, 'Reed Harbor');
		await chapterLink(page).click();
		await drawn(page);
	});

	test('a PDF reads in a tab: a page that is a picture as it is, the rest drawn, a JPEG 2000 and a fax decoded, one encrypted with no password to open drawn, and one cut short or locked is NOT READ', async ({
		page
	}) => {
		test.setTimeout(300_000);
		await noWasmFetched(page);
		// Made by tests/fixtures/formats/make.ts: PDFs written by hand, and qpdf's
		// lock and its encryption with an owner password alone.
		const made = (n: string) => readFileSync(join(process.cwd(), 'tests/fixtures/formats', n));
		const root = join(scratchDir('pdf-'), 'Comics');
		mkdirSync(join(root, 'Harbor Charts'), { recursive: true });
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 01.pdf'), made('tide-charts.pdf'));
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 02.pdf'), made('mixed.pdf'));
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 03.pdf'), made('cut-short.pdf'));
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 04.pdf'), made('locked.pdf'));
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 05.pdf'), made('fax-and-jpx.pdf'));
		writeFileSync(join(root, 'Harbor Charts/Harbor Charts 06.pdf'), made('owner-password.pdf'));
		await page.goto('/');
		await ready(page);
		await pick(page, root);
		await expect(page.getByText('✓ 1 SERIES · 2 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		await page.getByRole('button', { name: 'SHOW THE 2 →' }).click();
		const list = page.locator('[data-not-read]');
		await expect(list).toContainText('Harbor Charts/Harbor Charts 03.pdf');
		await expect(list).toContainText('THE PDF DOESN’T OPEN WHOLE · COPY IT AGAIN');
		await expect(list).toContainText('Harbor Charts/Harbor Charts 04.pdf');
		await expect(list).toContainText('LOCKED WITH A PASSWORD · NOT READ');
		await list.getByRole('button', { name: 'CLOSE' }).click();
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: 'READ FROM THE FOLDER' })
			.click();
		await openSeries(page, 'Harbor Charts');
		// This case's library is its own and new: its chapters are the entries
		// the tab answers for, from 1 up.
		const ids = await page.evaluate(async () => {
			const out: number[] = [];
			for (let id = 1; id <= 20; id++)
				if ((await fetch(`/api/entries/${id}/pages`)).ok) out.push(id);
			return out;
		});
		expect(ids).toHaveLength(4);
		// Each chapter's pages as the server worker serves them, decoded by this
		// browser: their size, their type, the colour at their middle, and
		// whether a quarter down and three quarters down are dark, and which of
		// red, green and blue is strongest at the middle.
		const served = await page.evaluate(async (ids) => {
			const out: { pages: number[][]; got: (string | number)[][] }[] = [];
			for (const id of ids) {
				const m = (await (await fetch(`/api/entries/${id}/pages`)).json()) as {
					pages: { w: number; h: number }[];
				};
				const got: (string | number)[][] = [];
				for (let i = 0; i < m.pages.length; i++) {
					const blob = await (await fetch(`/api/entries/${id}/pages/${i}`)).blob();
					const bitmap = await createImageBitmap(blob);
					const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
					c.drawImage(bitmap, 0, 0);
					const at = (y: number) => c.getImageData(bitmap.width >> 1, y, 1, 1).data;
					const [r, g, b] = at(bitmap.height >> 1);
					const dark = (y: number) => (at(y)[0] < 60 ? 'dark' : 'light');
					got.push([
						bitmap.width,
						bitmap.height,
						blob.type,
						r > 150 && g > 150 && b < 120 ? 'yellow' : '',
						`${dark(bitmap.height >> 2)} ${dark((bitmap.height * 3) >> 2)}`,
						r > g && r > b ? 'red' : g > r && g > b ? 'green' : b > r && b > g ? 'blue' : ''
					]);
				}
				out.push({ pages: m.pages.map((p) => [p.w, p.h]), got });
			}
			return out;
		}, ids);
		const pictures = served.find((s) => s.pages.length === 3 && s.got[1][0] === 40)!;
		const mixed = served.find(
			(s) => s.pages.length === 3 && s.pages[0][0] === 40 && s !== pictures
		)!;
		const encrypted = served.find((s) => s.pages.length === 3 && s.pages[0][0] === 400)!;
		const decoded = served.find((s) => s.pages.length === 2)!;
		// Every page of the scanned one is its JPEG, as it is.
		expect(pictures.got.map((g) => g.slice(0, 3))).toEqual([
			[40, 60, 'image/jpeg'],
			[40, 60, 'image/jpeg'],
			[40, 60, 'image/jpeg']
		]);
		// The mixed one: its picture as it is, its shapes drawn at two pixels a
		// point (the yellow block at the middle), and its turned page drawn turned.
		expect(mixed.pages).toEqual([
			[40, 60],
			[400, 600],
			[600, 400]
		]);
		expect(mixed.got[0].slice(0, 3)).toEqual([40, 60, 'image/jpeg']);
		expect(mixed.got[1][3]).toBe('yellow');
		for (const [i, size] of [
			[1, [400, 600]],
			[2, [600, 400]]
		] as const) {
			expect(mixed.got[i].slice(0, 2)).toEqual(size);
			expect(['image/webp', 'image/png']).toContain(mixed.got[i][2]);
		}
		// Pictures pdf.js decodes with its own WebAssembly, carried by the build:
		// a JPEG 2000 drawn yellow, and a fax drawn black above and white below.
		expect(decoded.pages).toEqual([
			[400, 600],
			[400, 600]
		]);
		expect(decoded.got[0][3]).toBe('yellow');
		expect(decoded.got[1][4]).toBe('dark light');
		// Encrypted with an owner password alone: pdf.js decrypts it, so every
		// page is drawn (none can be taken as it is), red, green and blue.
		expect(encrypted.pages).toEqual([
			[400, 600],
			[400, 600],
			[400, 600]
		]);
		expect(encrypted.got.map((g) => [g[0], g[1], g[5]])).toEqual([
			[400, 600, 'red'],
			[400, 600, 'green'],
			[400, 600, 'blue']
		]);
		await chapterLink(page).click();
		await drawn(page);
	});

	test('a PDF whose embedded font names a CJK encoding draws its text in a tab, with nothing fetched', async ({
		page
	}) => {
		test.setTimeout(300_000);
		await noWasmFetched(page);
		// The encoding's CMap is one pdf.js asks for by name: the build carries it.
		const fetched: string[] = [];
		await page.context().route(/\.bcmap(\?|$)/, (r) => {
			fetched.push(r.request().url());
			return r.abort();
		});
		// Made by tests/fixtures/formats/make.ts: one character, through
		// UniJIS-UCS2-H, in a made-up font whose one glyph is a square over the page.
		const root = join(scratchDir('cjk-'), 'Comics');
		mkdirSync(join(root, 'Kana Ledger'), { recursive: true });
		writeFileSync(
			join(root, 'Kana Ledger/Kana Ledger 01.pdf'),
			readFileSync(join(process.cwd(), 'tests/fixtures/formats/cjk-encoding.pdf'))
		);
		await page.goto('/');
		await ready(page);
		await pick(page, root);
		await expect(page.getByText('✓ 1 SERIES')).toBeVisible({ timeout: 120_000 });
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: 'READ FROM THE FOLDER' })
			.click();
		await openSeries(page, 'Kana Ledger');
		const middle = await page.evaluate(async () => {
			for (let id = 1; id <= 20; id++) {
				if (!(await fetch(`/api/entries/${id}/pages`)).ok) continue;
				const blob = await (await fetch(`/api/entries/${id}/pages/0`)).blob();
				const bitmap = await createImageBitmap(blob);
				const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
				c.drawImage(bitmap, 0, 0);
				const [r, g, b] = c.getImageData(bitmap.width >> 1, bitmap.height >> 1, 1, 1).data;
				return [bitmap.width, bitmap.height, r + g + b < 180 ? 'dark' : 'light'];
			}
			return null;
		});
		// Drawn at two pixels a point, and the glyph's square over its middle.
		expect(middle).toEqual([400, 600, 'dark']);
		expect(fetched).toEqual([]);
	});

	/** The browser's share, stubbed to `quota` bytes with nothing used. */
	const shareOf = (page: Page, quota: number) =>
		page.addInitScript((q) => {
			navigator.storage.estimate = async () => ({ quota: q, usage: 0 });
		}, quota);

	test('COPY IN is offered with its size when the folder fits the share', async ({ page }) => {
		test.setTimeout(300_000);
		await shareOf(page, 1_000_000_000);
		await page.goto('/');
		await ready(page);
		await pick(page, onDisk());
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		const choice = page.locator('[data-folder-choice]');
		await expect(choice).toContainText('GRANTS THIS SITE ABOUT 1 GB');
		await choice.getByRole('button', { name: /^COPY IN · / }).click();
		// Copied whole, then the copy is the folder: the library says so before the reload.
		await expect
			.poll(
				() =>
					page.evaluate(() =>
						fetch('/api/folder')
							.then((r) => r.json())
							.then(
								(a: { way: string; copy: { finished: boolean } | null }) =>
									`${a.way} ${a.copy?.finished}`
							)
					),
				{ timeout: 60_000 }
			)
			.toBe('copy true');
		await page.reload();
		await ready(page);
		await expect(page.locator('[data-folder-row]')).not.toContainText('CHOOSE IT AGAIN');
		await openSeries(page, 'Glass Orchard');
		await chapterLink(page).click();
		await expect(page.locator('[data-folder-ask]')).toHaveCount(0);
		await drawn(page);
	});

	test('COPY IN is not offered when the folder does not fit', async ({ page }) => {
		test.setTimeout(300_000);
		await shareOf(page, 10);
		await page.goto('/');
		await ready(page);
		await pick(page, onDisk());
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		const choice = page.locator('[data-folder-choice]');
		await expect(choice).toContainText('MORE THAN THE ABOUT 10 B THIS BROWSER GRANTS');
		await expect(choice.getByRole('button', { name: /^COPY IN/ })).toHaveCount(0);
		// READ FROM THE FOLDER is still there, the default.
		await expect(choice.getByRole('button', { name: 'READ FROM THE FOLDER' })).toBeVisible();
	});

	test('the share running out: stopped whole, UNDO ALL and KEEP THE N', async ({ page }) => {
		test.setTimeout(300_000);
		await shareOf(page, 1_000_000_000);
		await page.goto('/');
		await ready(page);
		await pick(page, onDisk());
		await expect(page.getByText('✓ 3 SERIES · 3 FILES NOT READ')).toBeVisible({ timeout: 120_000 });
		// Every storage handle opened from now on refuses its writes after the third,
		// as a full share does. The library's own database opened its handles when
		// the worker started, so only the copy's are new.
		const worker = await serverWorker(page);
		await worker.evaluate(() => {
			const proto = FileSystemFileHandle.prototype as unknown as Record<string, unknown>;
			const open = proto.createSyncAccessHandle as (
				...a: unknown[]
			) => Promise<Record<string, unknown>>;
			let opened = 0;
			proto.createSyncAccessHandle = async function (this: unknown, ...a: unknown[]) {
				const access = await open.apply(this, a);
				if (++opened > 3)
					access.write = () => {
						throw new DOMException('the share is full', 'QuotaExceededError');
					};
				return access;
			};
		});
		await page
			.locator('[data-folder-choice]')
			.getByRole('button', { name: /^COPY IN · / })
			.click();
		await expect(page.getByText('○ COPYING STOPPED · THIS BROWSER’S SHARE IS FULL')).toBeVisible({
			timeout: 60_000
		});
		// Copied and not, adding up to the whole folder; nothing kept half-way.
		const detail = await page.getByText(/OF 9 FILES COPIED/).innerText();
		const [copied, left] = [/(\d+) OF 9 FILES COPIED/, /(\d+) FILES NOT COPIED/].map((r) =>
			Number(r.exec(detail)?.[1])
		);
		expect(copied + left).toBe(9);
		expect(left).toBeGreaterThan(0);
		await expect(page.getByText(/NOT COPIED · \d+ FILES/).first()).toBeVisible();
		await page.getByRole('button', { name: 'UNDO ALL' }).click();
		await expect(page.getByText('○ COPYING STOPPED · THIS BROWSER’S SHARE IS FULL')).toHaveCount(0);
		// Nothing of the copy is left in the browser's storage.
		const stillThere = await page.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			try {
				const all = await root.getDirectoryHandle('tsundoku-folder');
				const names: string[] = [];
				// @ts-expect-error entries() is on every OPFS browser
				for await (const [n] of all.entries()) names.push(n);
				return names;
			} catch {
				return [];
			}
		});
		expect(stillThere).toEqual([]);
	});
});

test.describe('a phone: open your own files', () => {
	test.skip(
		({ browserName }) => browserName !== 'chromium',
		'Firefox has no isMobile to emulate a phone with'
	);
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

	test('OPEN FILES copies them in and reads them, saying a whole folder works on a computer', async ({
		page
	}) => {
		test.setTimeout(300_000);
		await page.goto('/');
		await ready(page);
		const open = page.locator('[data-open-folder="files"]');
		await expect(open).toContainText('OPEN FILES →');
		await expect(open).toContainText('A WHOLE FOLDER · OPEN');
		const dir = scratchDir('phone-');
		const files = [
			'Night Ferry v01.cbz',
			'Night Ferry v02.cbz',
			'Glass Orchard 1.cbz',
			'Old Kiln.cbr',
			'Older Kiln.cbr'
		].map((n) => {
			const bytes = n === 'Old Kiln.cbr' ? cbr(2) : n.endsWith('.cbr') ? cutCbr() : cbz(2);
			writeFileSync(join(dir, n), bytes);
			return join(dir, n);
		});
		await page.locator('[data-open-files]').setInputFiles(files);
		await expect(page.getByText('✓ 3 SERIES · 1 FILE NOT READ')).toBeVisible({ timeout: 120_000 });
		await openSeries(page, 'Night Ferry');
		await chapterLink(page).click();
		await drawn(page);
		// A CBR copied in from a phone reads as the CBZs do.
		await openSeries(page, 'Old Kiln');
		await chapterLink(page).click();
		await drawn(page);
	});
});
