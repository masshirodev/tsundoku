/**
 * Duplicate books found in the web edition (doc/DUPLICATE-BOOKS.md), with no
 * sharp: a folder of the reader's own holding the same book twice, resized and
 * re-encoded, and a third whose cover is close and whose pages are others. Only
 * Hentoid says what a cover's hash is, so the folder is laid out as Hentoid's,
 * whose books are hidden: nothing is said of them until reveal is on.
 *
 * The second test holds each browser's own decoding and the stand-in's shrink
 * (web/sharp.js) to the hashes real sharp makes, here in Node, of the same files.
 *
 * Titles are invented, and the pages are drawn shapes: a flat page has no hash.
 * The folder is given by `setInputFiles`, Firefox's way, and Chromium's with its
 * picker taken away (folder.e2e.ts says why).
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

mkdirSync(join(process.cwd(), 'temp'), { recursive: true });
const scratch = mkdtempSync(join(process.cwd(), 'temp', 'web-duplicates-e2e-'));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));
/**
 * A folder of a case's own under `scratch`, made again first: the file's
 * `afterAll` removes it when a worker leaves the file, and a worker that comes
 * back to the file later keeps this module, and its `scratch`, as loaded.
 */
const scratchDir = (prefix: string) => {
	mkdirSync(scratch, { recursive: true });
	return mkdtempSync(join(scratch, prefix));
};

/** A drawn page, its own for each [seed]: a tinted ground under shapes of every grey and some colour. */
function drawn(seed: number, width: number, height: number) {
	let state = seed * 2_654_435_761;
	const r = () => {
		state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e37_79b9) >>> 0;
		return state / 2 ** 32;
	};
	const ink = () =>
		`hsl(${Math.floor(r() * 360)} ${Math.floor(r() * 80)}% ${Math.floor(r() * 100)}%)`;
	const shapes = Array.from({ length: 30 }, (_, i) =>
		i % 2
			? `<circle cx="${r() * 100}" cy="${r() * 140}" r="${4 + r() * 24}" fill="${ink()}"/>`
			: `<rect x="${r() * 90}" y="${r() * 130}" width="${5 + r() * 50}" height="${5 + r() * 40}" fill="${ink()}"/>`
	).join('');
	return sharp(
		Buffer.from(
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140" preserveAspectRatio="none" width="${width}" height="${height}"><rect width="100" height="140" fill="#eee8dc"/>${shapes}</svg>`
		)
	).flatten();
}

const PAGES = 5;
/** A cover's hash as Hentoid keeps it, a number; and one 3 bits from it. */
const COVER = 0x5a3c_1e0f_5a3c_1c00n;
const CLOSE = COVER ^ (7n << 40n);

/** One book as Hentoid leaves it: its pages and its contentV2.json. */
function book(root: string, id: number, title: string, hash: bigint, ext: string, pages: Buffer[]) {
	const dir = join(root, 'Hentoid', 'made-up', `drawn - ${title} - [${id}]`);
	mkdirSync(dir, { recursive: true });
	const names = pages.map((_, i) => `${String(i + 1).padStart(4, '0')}.${ext}`);
	pages.forEach((bytes, i) => writeFileSync(join(dir, names[i]), bytes));
	writeFileSync(
		join(dir, 'contentV2.json'),
		JSON.stringify({
			title,
			site: 'MADE-UP',
			url: `/g/${id}/`,
			qtyPages: pages.length,
			downloadDate: 1_700_000_000_000 + id,
			attributes: { LANGUAGE: [{ name: 'english', type: 'LANGUAGE', url: '' }] },
			imageFiles: [
				{ order: 0, name: 'thumb', isCover: true, status: 'DOWNLOADED', pHash: Number(hash) },
				...names.map((name, i) => ({ order: i + 1, name, status: 'DOWNLOADED', pHash: 0 }))
			]
		})
	);
}

async function folderOnDisk(): Promise<string> {
	const root = join(scratchDir('pick-'), 'Drawings');
	const numbers = Array.from({ length: PAGES }, (_, i) => i + 1);
	const one = await Promise.all(numbers.map((n) => drawn(n, 1000, 1400).png().toBuffer()));
	const two = await Promise.all(
		numbers.map((n) => drawn(n, 600, 840).jpeg({ quality: 80 }).toBuffer())
	);
	const other = await Promise.all(
		numbers.map((n) =>
			drawn(n + 50, 600, 840)
				.png()
				.toBuffer()
		)
	);
	book(root, 1, 'Paper Comet', COVER, 'png', one);
	book(root, 2, 'Paper Comet Small', CLOSE, 'jpg', two);
	book(root, 3, 'Tin Harbour', COVER ^ (3n << 50n), 'png', other);
	// One series anyone may see, so the scan's end shows on the page.
	mkdirSync(join(root, 'Lantern Bay', 'Chapter 1'), { recursive: true });
	writeFileSync(join(root, 'Lantern Bay', 'Chapter 1', '001.png'), one[0]);
	return root;
}

async function started(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** Reveal, as the reader turns it on: the command in search. */
async function reveal(page: Page) {
	await page.goto('/search');
	await started(page);
	await page.getByRole('searchbox').fill('/reveal');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/$/);
}

/** The folder picked and read; resolves once the scan has looked for duplicates. */
async function pickAndScan(
	page: Page,
	browserName: string
): Promise<{ root: string; logged: string[] }> {
	if (browserName === 'chromium')
		await page.addInitScript(() => {
			delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
		});
	// What the server worker logs: counts, never a title.
	const logged: string[] = [];
	page.on('console', (m) => logged.push(m.text()));
	page.on('worker', (w) => w.on('console', (m) => logged.push(m.text())));
	const root = await folderOnDisk();
	await page.goto('/');
	await started(page);
	await page.locator('[data-open-folder="pick"]').waitFor();
	// Not awaited: Firefox's call may never return though the page has the files (folder.e2e.ts).
	page
		.locator('[data-open-folder-input]')
		.setInputFiles(root)
		.catch(() => {});
	await page
		.locator('[data-folder-choice]')
		.getByRole('button', { name: 'READ FROM THE FOLDER' })
		.click({ timeout: 120_000 });

	// Looked for after the scan, in this tab: the folder is read only while it is open.
	await expect
		.poll(() => logged.filter((l) => /dupes: \d+ books' pages hashed/.test(l)).length, {
			timeout: 120_000
		})
		.toBeGreaterThan(0);
	return { root, logged };
}

test('the same book twice in a picked folder is found, and said only with reveal on', async ({
	page,
	browserName
}) => {
	test.setTimeout(300_000);
	const { logged } = await pickAndScan(page, browserName);
	expect(logged.join('\n')).not.toMatch(/Paper Comet|Tin Harbour/);

	// Found, and hidden: nothing says so with reveal off.
	await page.goto('/duplicates');
	await started(page);
	await expect(page.getByText('NO DUPLICATES').first()).toBeVisible({ timeout: 30_000 });
	await expect(page.locator('.side')).toHaveCount(0);

	await reveal(page);
	await expect(page.getByText(/POSSIBLE DUPLICATE/)).toContainText('01', { timeout: 30_000 });
	await page.goto('/duplicates');
	await started(page);
	// One pair: the third book's cover is as close, and its pages are not.
	await expect(page.locator('.counter')).toHaveText('01 OF 01', { timeout: 30_000 });
	await expect(page.locator('.side', { hasText: 'Paper Comet Small' })).toBeVisible();
	await expect(page.getByText('Tin Harbour')).toHaveCount(0);
	await expect(page.locator('.plabel')).toContainText(`${PAGES} MATCH · 0 ALONE`);
	// The larger copy is the pick, by the sizes of its pages.
	await expect(page.locator('.s2')).toContainText('SHARPER');
});

test('KEEP takes the other copy out of the library, and its file stays in the folder', async ({
	page,
	browserName
}) => {
	test.setTimeout(300_000);
	const { root } = await pickAndScan(page, browserName);
	await reveal(page);
	await page.goto('/duplicates');
	await started(page);
	await expect(page.locator('.counter')).toHaveText('01 OF 01', { timeout: 30_000 });
	// A picked folder has no trash: the other copy leaves the library, nothing more.
	const loser = page.locator('.side', { hasText: 'Paper Comet Small' });
	await expect(loser.locator('.tag')).toHaveText('LEAVES THE LIBRARY');
	await expect(page.locator('.review')).not.toContainText('TRASH');
	const keep = page.locator('.actions button.strong');
	await expect(keep).toHaveText(/^KEEP [AB]$/);
	const kept = (await keep.innerText()).slice(-1);
	const other = kept === 'A' ? 'B' : 'A';
	await keep.click();
	await expect(page.locator('.review .band')).toContainText(
		`KEPT ${kept} · ${other} LEAVES THE LIBRARY · YOUR OWN FILES STAY`
	);
	// A library load carries the decision out; then the copy is gone, and its file is not.
	await page.goto('/');
	await started(page);
	await page.goto('/search?q=Paper%20Comet');
	await started(page);
	const hits = page.locator('.hits .hit');
	await expect(hits.first()).toContainText('Paper Comet', { timeout: 30_000 });
	await expect(hits).toHaveCount(1);
	await expect(hits).not.toContainText('Small');
	const small = join(root, 'Hentoid', 'made-up', 'drawn - Paper Comet Small - [2]');
	expect(readdirSync(small).sort()).toEqual([
		'0001.jpg',
		'0002.jpg',
		'0003.jpg',
		'0004.jpg',
		'0005.jpg',
		'contentV2.json'
	]);
});

test('MANY AT ONCE settles in the browser too, and leaves the files in the folder', async ({
	page,
	browserName
}) => {
	test.setTimeout(300_000);
	const { root } = await pickAndScan(page, browserName);
	await reveal(page);
	await page.goto('/duplicates/many');
	await started(page);
	// The one pair says no language in one copy or both, or says it: whichever part it is in.
	const row = page.locator('.row');
	await expect(row).toHaveCount(1, { timeout: 30_000 });
	const box = row.getByRole('checkbox');
	if ((await box.getAttribute('aria-checked')) === 'false') await box.click();
	await page
		.locator('.settle')
		.getByRole('button', { name: /^SETTLE 1/ })
		.click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toContainText('YOUR OWN FILES STAY');
	await expect(sheet).not.toContainText(/TRASH|WORKSTATION/);
	await sheet.getByRole('button', { name: 'SETTLE 1', exact: true }).click();
	await expect(page.getByText('1 BOOK SETTLED')).toBeVisible();
	await page.goto('/');
	await started(page);
	await expect(page.getByText(/^1 DUPLICATE (LEFT|WENT|IS)/)).toBeVisible({ timeout: 30_000 });
	const small = join(root, 'Hentoid', 'made-up', 'drawn - Paper Comet Small - [2]');
	expect(readdirSync(small)).toContain('0005.jpg');
});

test('a page hashes here as sharp hashes it on a computer, whatever it is kept as', async ({
	page
}) => {
	const source = readFileSync('web/sharp.js', 'utf8');
	const files: { name: string; bytes: string; real: number[] }[] = [];
	for (const [w, h] of [
		[1200, 1700],
		[800, 1200],
		[800, 6000]
	])
		for (const [name, make] of [
			['png', (s: sharp.Sharp) => s.png()],
			['jpeg', (s: sharp.Sharp) => s.jpeg({ quality: 85 })],
			['webp', (s: sharp.Sharp) => s.webp({ quality: 80 })],
			// Stored on its side, and said to be: sharp hashes it as stored.
			['turned jpeg', (s: sharp.Sharp) => s.jpeg({ quality: 85 }).withMetadata({ orientation: 6 })]
		] as const) {
			const bytes = await make(drawn(w + h, w, h)).toBuffer();
			const real = await sharp(bytes, { failOn: 'none' })
				.grayscale()
				.resize(9, 8, { fit: 'fill' })
				.raw()
				.toBuffer();
			files.push({ name: `${name} ${w}x${h}`, bytes: bytes.toString('base64'), real: [...real] });
		}
	await page.goto('about:blank');
	const ours = await page.evaluate(
		async ({ source, files }) => {
			// The stand-in itself, with the one thing of Node's it uses here.
			(globalThis as Record<string, unknown>).Buffer = { from: (a: Uint8Array) => a };
			const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
			const { default: web } = await import(url);
			const out: number[][] = [];
			for (const f of files) {
				const bytes = Uint8Array.from(atob(f.bytes), (c) => c.charCodeAt(0));
				out.push([
					...(await web(bytes).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer())
				]);
			}
			return out;
		},
		{ source, files }
	);
	const bits = (px: number[]) =>
		Array.from({ length: 64 }, (_, i) => {
			const at = Math.floor(i / 8) * 9 + (i % 8);
			return px[at] > px[at + 1];
		});
	const apart = files.map((f, n) => {
		const [a, b] = [bits(ours[n]), bits(f.real)];
		return { name: f.name, bits: a.filter((bit, i) => bit !== b[i]).length };
	});
	// A page matches within 12 bits (PAGE_BITS), a different one is 23 and up.
	test.info().annotations.push({ type: 'bits from sharp', description: JSON.stringify(apart) });
	for (const a of apart)
		expect(a.bits, a.name).toBeLessThanOrEqual(a.name.startsWith('png') ? 3 : 9);
});
