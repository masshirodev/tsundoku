/**
 * What the web edition says, and does, with the network off (doc/WEB-EDITION.md,
 * "Where a sentence says the server is"; doc/OFFLINE.md, "Two questions"). Its
 * server is in the tab, so nothing here is out of reach but the internet:
 * the library scrolls on, a setting and a rating are saved, a passage is kept at
 * once, and no screen names a workstation. The same on THIS PHONE, with the app
 * stood in for (video/world.ts), in Chromium, which its WebView is.
 *
 * The library is a folder given through `webkitdirectory` (folder.e2e.ts says
 * why), so once it is picked every screen is reached by the app's own links: a
 * whole load would let go of the folder's files, though not of the library.
 * Titles are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { sampleEpub } from '../../src/lib/server/pages/sample-epub';
import { zip } from '../../tests/helpers/zip-writer';
import { LOST_TEXT, lostAnswer } from '../../src/lib/web/takeover';
import { animeEngine, inTheApp } from './video/world';

const scratch = join(process.cwd(), 'temp', `web-words-e2e-${process.pid}`);
test.beforeEach(() => void mkdirSync(scratch, { recursive: true }));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A page of the grid: fewer than the folder's series, so the rest is asked for. */
const GRID = 12;
const COMICS = 40;
const title = (n: number) => `Lantern ${String(n).padStart(2, '0')}`;

async function shelf(): Promise<string> {
	const root = join(mkdtempSync(join(scratch, 'pick-')), 'Shelf');
	const put = (rel: string, bytes: Buffer) => {
		mkdirSync(join(root, rel, '..'), { recursive: true });
		writeFileSync(join(root, rel), bytes);
	};
	const page = await sharp({ create: { width: 400, height: 600, channels: 3, background: '#777' } })
		.png()
		.toBuffer();
	const chapter = zip([1, 2, 3].map((n) => ({ name: `00${n}.png`, data: page })));
	for (let n = 1; n <= COMICS; n++) put(`${title(n)}/${title(n)} Ch. 1.cbz`, chapter);
	put(
		'Light novels/Paper Comet.epub',
		sampleEpub({ title: 'Paper Comet', hue: 90, chapters: ['Chapter 1', 'Chapter 2'] })
	);
	return root;
}

/** The app up and running its own script. */
async function booted(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** Every word drawn, and none of them names a workstation. */
async function saysNoWorkstation(page: Page, where: string) {
	const said = await page.evaluate(() => document.body.innerText);
	expect(said.trim().length, `${where} drew something`).toBeGreaterThan(20);
	expect(said, where).not.toMatch(/workstation/i);
	return said;
}

/** The app's own files are in the browser, so a screen never opened yet opens offline. */
const keptForOffline = (page: Page) =>
	expect
		.poll(
			() =>
				page.evaluate(async () => {
					const own = (await (await fetch('/server/files.json')).json()) as string[];
					for (const name of await caches.keys()) {
						if (!name.startsWith('tsundoku-shell-')) continue;
						const there = new Set(
							(await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname)
						);
						if (own.every((f) => there.has(f))) return true;
					}
					return false;
				}),
			{ timeout: 120_000 }
		)
		.toBe(true);

/** The network off, and really off: the host, which this file always asks, is not reached. */
async function networkOff(page: Page, context: BrowserContext) {
	await keptForOffline(page);
	await context.setOffline(true);
	expect(await page.evaluate(() => navigator.onLine)).toBe(false);
	expect(
		await page.evaluate(() =>
			fetch('/_app/version.json', { cache: 'no-store' }).then(
				() => 'reached',
				() => 'not reached'
			)
		)
	).toBe('not reached');
}

/** A tab whose library is the folder above. */
async function withALibrary(page: Page, context: BrowserContext, baseURL: string) {
	await context.addCookies([{ name: 'tsundoku_grid_page', value: String(GRID), url: baseURL }]);
	// Chromium's own picker can't be driven; without it, it walks Safari's path.
	await page.addInitScript(() => {
		delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
	});
	await page.goto('/');
	await booted(page);
	await page.locator('[data-open-folder="pick"]').waitFor();
	// Firefox under load can have the files and never answer the call (folder.e2e.ts).
	page
		.locator('[data-open-folder-input]')
		.setInputFiles(await shelf())
		.catch(() => {});
	await page
		.locator('[data-folder-choice]')
		.getByRole('button', { name: 'READ FROM THE FOLDER' })
		.click({ timeout: 120_000 });
	await expect(page.getByText(`✓ ${COMICS + 1} SERIES`).first()).toBeVisible({ timeout: 120_000 });
}

const toLibrary = async (page: Page) => {
	await page.locator('.sidebar a[href="/?shelf=all"]').click();
	await expect(page).toHaveURL(/shelf=all/);
	await expect(page.locator('.grid .tile').first()).toBeVisible();
};
const tile = (page: Page, text: string) =>
	page.locator('.grid .tile:visible', { hasText: text }).first();
async function openSeries(page: Page, text: string) {
	await toLibrary(page);
	for (let i = 0; i < 20 && !(await tile(page, text).isVisible()); i++) {
		await page.mouse.wheel(0, 1200);
		await page.waitForTimeout(200);
	}
	await tile(page, text).click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	await expect(page.getByRole('heading', { name: text }).first()).toBeVisible();
}
async function read(page: Page) {
	await page.locator('a[href^="/read/"]:visible').first().click();
	await expect(page).toHaveURL(/\/read\/\d+/);
}

/** The middle of a word of a paragraph on screen, far enough in to be one. */
const aWord = (page: Page) =>
	page.evaluate(() => {
		for (const p of document.querySelectorAll<HTMLElement>('.blocks p')) {
			// Never beside a passage already kept: pressed before the page turned, it would join it.
			if (p.querySelector('.mk')) continue;
			const text = p.firstChild;
			if (text?.nodeType !== Node.TEXT_NODE) continue;
			const m = /^.{8,30}?\b([a-z]{5,})\b/.exec(text.textContent ?? '');
			if (!m) continue;
			const range = document.createRange();
			range.setStart(text, m[0].length - m[1].length);
			range.setEnd(text, m[0].length);
			const r = range.getClientRects()[0];
			if (r && r.left > 0 && r.right < innerWidth && r.top > 80 && r.bottom < innerHeight - 80)
				return { x: r.left + r.width / 2, y: r.top + r.height / 2, word: m[1] };
		}
		return null;
	});
/** A long press on a word: the bar that keeps it or looks it up. */
async function selectAWord(page: Page): Promise<string> {
	let at: Awaited<ReturnType<typeof aWord>> = null;
	// The first chapter opens on its heading or its picture: on to its words.
	await expect(async () => {
		at = await aWord(page);
		if (!at) await page.keyboard.press('PageDown');
		expect(at).not.toBeNull();
	}).toPass({ timeout: 30_000 });
	// Pressed again where a busy browser laid the page out afresh under the first press.
	await expect(async () => {
		at = (await aWord(page)) ?? at;
		await page.mouse.move(at!.x, at!.y);
		await page.mouse.down();
		try {
			await expect(page.locator('.sel').first()).toBeVisible({ timeout: 3_000 });
		} finally {
			await page.mouse.up();
		}
		// A selection still up from the press before makes this one a tap, which clears it.
		await expect(page.getByRole('toolbar', { name: 'Selection' })).toBeVisible({
			timeout: 2_000
		});
	}).toPass({ timeout: 30_000 });
	return at!.word;
}
const onTheBar = (page: Page, name: string) =>
	page.getByRole('toolbar', { name: 'Selection' }).getByRole('button', { name });

/** What waits on the device to be sent (src/lib/cache/pending-highlights.ts). */
const waiting = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<number>((ok, no) => {
				const r = indexedDB.open('tsundoku.highlights-queue', 2);
				r.onupgradeneeded = () =>
					r.result.objectStoreNames.contains('items') ||
					r.result.createObjectStore('items', { keyPath: 'key' });
				r.onerror = () => no(r.error);
				r.onsuccess = () => {
					const n = r.result.transaction('items').objectStore('items').count();
					n.onsuccess = () => {
						r.result.close();
						ok(n.result);
					};
				};
			})
	);

/** The quotes the library holds, asked of its own server. */
const keptQuotes = (page: Page, entry: string) =>
	page.evaluate(
		(e) =>
			fetch(`/api/highlights/quotes?entry=${e}`)
				.then((r) => r.json())
				.then((a: unknown) => JSON.stringify(a).match(/"quote":/g)?.length ?? 0),
		entry
	);
const entryOf = (page: Page) => new URL(page.url()).pathname.split('/')[2];

/** One value kept for the library, off as the app starts: EPISODES AT, whose first choice is pressed. */
async function changeASetting(page: Page): Promise<string> {
	await page.goto('/settings?section=watching');
	await booted(page);
	const row = page.locator('[data-row="episodes-at"]');
	await expect(row.locator('.scope .sa')).toHaveText('FOR THE LIBRARY');
	const other = row.locator('.seg button[aria-pressed="false"]').first();
	const name = (await other.innerText()).trim();
	await expect(other).toBeEnabled();
	await other.click();
	await expect(row.getByRole('button', { name, exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	return name;
}
async function settingIsStill(page: Page, name: string) {
	await page.reload();
	await booted(page);
	await expect(
		page.locator('[data-row="episodes-at"]').getByRole('button', { name, exact: true })
	).toHaveAttribute('aria-pressed', 'true');
}

test('the network off: the library, a rating, a setting and the lists work, and no screen names a workstation', async ({
	page,
	context,
	baseURL
}) => {
	test.setTimeout(300_000);
	await withALibrary(page, context, baseURL!);
	await networkOff(page, context);

	// Past the first page of the grid, which only the server has.
	await toLibrary(page);
	await page.mouse.move(800, 600);
	await expect(async () => {
		await page.mouse.wheel(0, 2000);
		expect(await page.locator('.grid .tile').count()).toBe(COMICS + 1);
	}).toPass({ timeout: 60_000 });
	expect(await saysNoWorkstation(page, 'the library')).not.toContain('CACHED STILL OPENS');

	// A rating on the tile, and it is there after a whole load.
	await toLibrary(page);
	const first = tile(page, title(1));
	await first.getByRole('button', { name: 'Rate, unrated' }).click();
	await first.getByRole('button', { name: 'Rate 7 of 10' }).click();
	const rating = 'Rate, rated 7 of 10';
	await expect(first.getByRole('button', { name: rating })).toBeVisible();
	await expect(page.getByText(/NOT SAVED/)).toHaveCount(0);

	// RESCAN's question, and a selection's DELETE: what is true of a folder and of downloads.
	await page.locator('[data-folder-row]').getByRole('button', { name: 'RESCAN' }).click();
	await expect(page.getByText('READS YOUR OWN FILES AGAIN.')).toBeVisible();
	await saysNoWorkstation(page, 'RESCAN’s question');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
	await tile(page, title(2)).click();
	await page.getByRole('button', { name: 'DELETE', exact: true }).first().click();
	await expect(
		page.getByText('FILES DOWNLOADED HERE ARE ERASED. YOUR OWN FILES STAY.')
	).toBeVisible();
	await saysNoWorkstation(page, 'a selection’s DELETE');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Stop selecting' }).click();

	// A series: its lists can change, nothing offers OCR, and DELETE says nothing of a folder's file.
	await openSeries(page, title(3));
	const series = await saysNoWorkstation(page, 'a series');
	expect(series).not.toContain('OFFLINE');
	expect(series).not.toMatch(/\bOCR\b/);
	await page
		.getByRole('button', { name: /^DELETE/ })
		.locator('visible=true')
		.first()
		.click();
	await expect(page.getByText('ITS READING HISTORY GOES WITH IT.')).toBeVisible();
	expect(await saysNoWorkstation(page, 'a series’ DELETE')).not.toMatch(/ERASED|TRASH/);
	await page.keyboard.press('Escape');

	// PAGE MENU on a page whose file is here.
	await read(page);
	const drawn = page.getByRole('img', { name: 'Page 1', exact: true });
	await expect(drawn).toBeVisible();
	const at = (await drawn.boundingBox())!;
	await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
	await page.mouse.down();
	await expect(page.getByRole('dialog', { name: 'Page 1' })).toBeVisible();
	await page.mouse.up();
	expect(await saysNoWorkstation(page, 'PAGE MENU')).not.toContain('OFFLINE');

	// Whole loads from here: the folder's files are let go, the library is not.
	const name = await changeASetting(page);
	const settings = await saysNoWorkstation(page, 'SETTINGS');
	expect(settings).toContain('KEPT IN THIS BROWSER');
	expect(settings).toContain('○ OFFLINE · SIGN-INS NEED THE INTERNET');
	await settingIsStill(page, name);
	for (const path of [
		'/highlights',
		'/history',
		'/duplicates',
		'/duplicates/many',
		'/links',
		'/downloads'
	]) {
		await page.goto(path);
		await booted(page);
		await saysNoWorkstation(page, path);
	}
	await page.goto('/?shelf=all');
	await booted(page);
	await expect(tile(page, title(1)).getByRole('button', { name: rating })).toBeVisible();
});

test('the network off: a passage is kept at once, one that waited goes by itself, and a word says there is no dictionary', async ({
	page,
	context,
	baseURL
}) => {
	test.setTimeout(300_000);
	await withALibrary(page, context, baseURL!);
	await openSeries(page, 'Paper Comet');
	await read(page);
	await expect(page.locator('.blocks p').first()).toBeAttached({ timeout: 60_000 });
	const entry = entryOf(page);

	// One lost on its way: the relay's own answer for a server that went with its tab.
	await page.evaluate((lost) => {
		const w = window as unknown as { __fetch: typeof fetch };
		w.__fetch = window.fetch;
		window.fetch = (input, init) =>
			init?.method === 'POST' && String(input).includes('/api/highlights/')
				? Promise.resolve(
						new Response(lost, { status: 503, headers: { 'content-type': 'text/plain' } })
					)
				: w.__fetch(input, init);
	}, LOST_TEXT);
	await selectAWord(page);
	await onTheBar(page, 'HIGHLIGHT').click();
	await expect.poll(() => waiting(page)).toBe(1);
	await expect(page.getByText('REFUSED IT')).toHaveCount(0);
	expect(await keptQuotes(page, entry)).toBe(0);
	// A page that will never go waits in front of it, as an older visit could have left one.
	await page.evaluate(
		(e) =>
			new Promise<void>((ok, no) => {
				const r = indexedDB.open('tsundoku.highlights-queue', 2);
				r.onerror = () => no(r.error);
				r.onsuccess = () => {
					const t = r.result.transaction('items', 'readwrite');
					t.objectStore('items').put({
						key: `${e}:0:`,
						url: '/api/highlights/pages',
						body: { entry: Number(e), page: 0, pageEnd: null, rtl: false },
						entry: Number(e),
						label: 'P. 1',
						at: 1,
						tries: 0,
						refused: null
					});
					t.oncomplete = () => {
						r.result.close();
						ok();
					};
				};
			}),
		entry
	);

	await networkOff(page, context);
	await page.evaluate(() => {
		window.fetch = (window as unknown as { __fetch: typeof fetch }).__fetch;
	});
	// The timer's next try, with the network still off: the passage goes, the page waits for the internet.
	await expect.poll(() => keptQuotes(page, entry), { timeout: 60_000 }).toBe(1);
	await expect.poll(() => waiting(page)).toBe(1);

	// A new one is kept at once: in the library, never on the list that waits.
	await page.keyboard.press('PageDown');
	await selectAWord(page);
	// The page after this one can be the next chapter's: counted where the word is.
	const here = entryOf(page);
	const had = await keptQuotes(page, here);
	await onTheBar(page, 'HIGHLIGHT').click();
	await expect.poll(() => keptQuotes(page, here), { timeout: 30_000 }).toBe(had + 1);
	expect(await waiting(page)).toBe(1);
	await saysNoWorkstation(page, 'the reader');

	// A word: split here, with no dictionary to ask.
	const word = await selectAWord(page);
	await onTheBar(page, 'LOOK UP').click();
	const panel = page.getByRole('region', { name: 'Lookup' });
	await expect(panel.locator('.w.on')).toHaveText(word);
	await expect(panel).toContainText('○ NO DICTIONARY IN THIS EDITION');
	await expect(panel).not.toContainText('NOT IN THE DICTIONARY');
	await saysNoWorkstation(page, 'the lookup');
});

test('a Work lost with the tab that ran the server is not denied, and a real refusal says its own reason', async ({
	page,
	context,
	baseURL
}) => {
	test.setTimeout(300_000);
	await withALibrary(page, context, baseURL!);
	await toLibrary(page);
	await page.getByRole('button', { name: 'SELECT', exact: true }).first().click();
	for (const n of [1, 2]) await tile(page, title(n)).click();
	await page.getByRole('button', { name: 'GROUP', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Group into a series' });
	await sheet.getByRole('radio', { name: /^A WORK · SERIES/ }).click();
	await sheet.getByRole('textbox', { name: 'Work name' }).fill('The Long Evening');
	const create = sheet.getByRole('button', { name: /^CREATE WORK/ });

	// The relay's own answer to this very post, for a server that went with its tab.
	const lost = lostAnswer(
		new Request(`${baseURL}/?/work`, {
			method: 'POST',
			headers: { 'x-sveltekit-action': 'true' },
			body: ''
		})
	);
	await page.evaluate(
		({ body, status, type }) => {
			const real = window.fetch;
			window.fetch = (input, init) => {
				if (init?.method !== 'POST' || !String(input).endsWith('?/work')) return real(input, init);
				window.fetch = real;
				return Promise.resolve(new Response(body, { status, headers: { 'content-type': type } }));
			};
		},
		{ body: await lost.text(), status: lost.status, type: lost.headers.get('content-type')! }
	);
	await create.click();
	const said = sheet.getByRole('alert');
	await expect(said).toHaveText('GROUPING NOT CONFIRMED · TSUNDOKU DID NOT ANSWER');
	await expect(sheet).not.toContainText('DID NOT GROUP');

	// The sheet is still open, and what the server does refuse keeps its reason: each
	// of the two has been put in a Work of its own meanwhile.
	const made = await page.evaluate(
		async (pairs) => {
			const all = (await (await fetch('/api/library?shelf=all&limit=100')).json()) as {
				series: { id: number; title: string }[];
			};
			const id = (t: string) => all.series.find((s) => s.title === t)!.id;
			const answers: string[] = [];
			for (const [a, b] of pairs) {
				const r = await fetch('/?/work', {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						'x-sveltekit-action': 'true'
					},
					body: `series=${id(a)}&series=${id(b)}&name=${encodeURIComponent(`With ${b}`)}`
				});
				answers.push(((await r.json()) as { type: string }).type);
			}
			return answers;
		},
		[
			[title(1), title(3)],
			[title(2), title(4)]
		] as [string, string][]
	);
	expect(made).toEqual(['success', 'success']);
	await create.click();
	await expect(said).toHaveText('A WORK KEEPS ITS PARTS · MOVE ONE FROM ITS OWN SCREEN');
});

test('THIS PHONE: a setting is saved with the network off, and every screen says this device', async ({
	browser,
	browserName,
	baseURL
}) => {
	test.skip(browserName !== 'chromium', "the phone app's WebView is a Chromium");
	test.setTimeout(300_000);
	const context = await browser.newContext({
		baseURL,
		viewport: { width: 360, height: 780 },
		isMobile: true,
		hasTouch: true
	});
	try {
		await inTheApp(context, animeEngine());
		const page = await context.newPage();
		await page.goto('/');
		await booted(page);
		await networkOff(page, context);
		const name = await changeASetting(page);
		const said = await saysNoWorkstation(page, 'SETTINGS');
		expect(said).toContain('KEPT ON THIS DEVICE · ONE VALUE FOR THE LIBRARY');
		expect(said).not.toContain('THIS BROWSER · ONE VALUE');
		await settingIsStill(page, name);
		for (const path of [
			'/',
			'/highlights',
			'/history',
			'/duplicates',
			'/duplicates/many',
			'/links',
			'/downloads'
		]) {
			await page.goto(path);
			await booted(page);
			await saysNoWorkstation(page, path);
		}
	} finally {
		await context.close();
	}
});
