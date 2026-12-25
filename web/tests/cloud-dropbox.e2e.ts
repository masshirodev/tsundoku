/**
 * Dropbox in the web edition (doc/WEB-CLOUD.md, "Dropbox and OneDrive"), in
 * the browser, with Dropbox stood in for: nothing here reaches Dropbox. The
 * test build carries a made-up app key (playwright.web.config.ts,
 * `CLOUD_TEST_ENV`), and the context answers:
 *
 * - **Dropbox's sign-in** (`www.dropbox.com/oauth2/authorize`) sends the
 *   popup back to `/oauth/callback` with a code, as its window does once
 *   the reader allows the app;
 * - **its token endpoint** trades the code for tokens, refusing one without
 *   the PKCE verifier or with a secret;
 * - **the HTTP API v2** answers from a small Dropbox in the test: the
 *   account, folders listed (the top in two pages, to follow the cursor),
 *   an item by id, and a file's bytes by id, a Range at a time or whole.
 *
 * The browse screen's frame is asserted by measurement against
 * Browse-Dropbox-Tablet: the 72px bar, the 52px crumbs, 60px rows with a 56px
 * check cell and a 22px box, the 72px foot.
 *
 * Series titles are invented; CBZs come from the zip writer, the CBR from
 * tests/fixtures/formats/rar.ts, the PDF from tests/fixtures/formats/make.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { CLOUD_TEST_ENV } from '../../playwright.web.config';
import {
	ACCOUNT,
	CORS,
	cbz,
	chapterRows,
	drawn,
	height,
	minHeight,
	openSeries,
	png,
	ready,
	width
} from './cloud-helpers';
import { rar5 } from '../../tests/fixtures/formats/rar';

type Item = { id: string; path: string; bytes?: Buffer };

/** The Dropbox every case starts from; a case changes its own copy. */
const tree = (): Item[] => [
	{ id: 'id:comics', path: '/Comics' },
	{ id: 'id:hl', path: '/Comics/Harbor Lights' },
	{ id: 'id:h1', path: '/Comics/Harbor Lights/Harbor Lights Ch. 1.cbz', bytes: cbz(2) },
	{ id: 'id:h2', path: '/Comics/Harbor Lights/Harbor Lights Ch. 2.cbz', bytes: cbz(2) },
	{ id: 'id:tk', path: '/Comics/Tin Kite' },
	{ id: 'id:t1', path: '/Comics/Tin Kite/Tin Kite Vol. 1.cbz', bytes: cbz(3) },
	{
		id: 'id:cbr',
		path: '/Comics/Old Scan.cbr',
		bytes: rar5([
			['001.png', png],
			['002.png', png]
		])
	},
	{
		id: 'id:pdf',
		path: '/Comics/Art Book.pdf',
		// Written by hand (tests/fixtures/formats/make.ts): three pages, each a JPEG.
		bytes: readFileSync(join(process.cwd(), 'tests/fixtures/formats/tide-charts.pdf'))
	},
	{ id: 'id:pm', path: '/Paper Moon Vol. 1.cbz', bytes: cbz(2) },
	{ id: 'id:txt', path: '/Notes.txt', bytes: Buffer.from('notes') }
];

type Dropbox = {
	items: Item[];
	authorize: URL[];
	tokens: URLSearchParams[];
	reads: { id: string; range: string | null; token: string | null }[];
	lists: { path: string; recursive: boolean }[];
};

const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const entryOf = (i: Item) => ({
	'.tag': i.bytes ? 'file' : 'folder',
	id: i.id,
	name: nameOf(i.path),
	path_display: i.path,
	path_lower: i.path.toLowerCase(),
	...(i.bytes ? { size: i.bytes.length, server_modified: '2024-01-01T00:00:00Z' } : {})
});

async function standInForDropbox(context: BrowserContext, baseURL: string): Promise<Dropbox> {
	const d: Dropbox = { items: tree(), authorize: [], tokens: [], reads: [], lists: [] };
	await context.route('https://www.dropbox.com/oauth2/authorize**', async (route) => {
		const url = new URL(route.request().url());
		d.authorize.push(url);
		const back = new URL(url.searchParams.get('redirect_uri') ?? `${baseURL}/oauth/callback`);
		back.searchParams.set('code', 'e2e-dropbox-code');
		back.searchParams.set('state', url.searchParams.get('state') ?? '');
		await route.fulfill({ status: 302, headers: { location: back.href } });
	});
	await context.route('https://api.dropboxapi.com/**', (route) => api(route, d));
	await context.route('https://content.dropboxapi.com/**', (route) => content(route, d));
	return d;
}

const reply = (route: Route, v: unknown, status = 200) =>
	route.fulfill({
		status,
		headers: CORS,
		contentType: 'application/json',
		body: JSON.stringify(v)
	});

async function api(route: Route, d: Dropbox) {
	const req = route.request();
	if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
	const path = new URL(req.url()).pathname;
	if (path === '/oauth2/token') {
		const body = new URLSearchParams(req.postData() ?? '');
		d.tokens.push(body);
		const fine =
			body.get('client_id') === CLOUD_TEST_ENV.TSUNDOKU_DROPBOX_APP_KEY &&
			!body.has('client_secret') &&
			(body.get('grant_type') === 'refresh_token' || !!body.get('code_verifier'));
		if (!fine) return reply(route, { error: 'invalid_request' }, 400);
		return reply(route, {
			access_token: 'e2e-dropbox-token',
			token_type: 'bearer',
			expires_in: 14400,
			refresh_token: 'e2e-dropbox-refresh'
		});
	}
	if (req.headers()['authorization'] !== 'Bearer e2e-dropbox-token')
		return reply(route, { error_summary: 'expired_access_token/' }, 401);
	if (path === '/2/users/get_current_account')
		return reply(route, { email: ACCOUNT, name: { display_name: 'Reader' } });
	const arg = JSON.parse(req.postData() ?? '{}') as {
		path?: string;
		recursive?: boolean;
		cursor?: string;
	};
	const notFound = () =>
		reply(route, { error_summary: 'path/not_found/', error: { '.tag': 'path' } }, 409);
	if (path === '/2/files/get_metadata') {
		const it = d.items.find((i) => i.id === arg.path);
		return it ? reply(route, entryOf(it)) : notFound();
	}
	if (path === '/2/files/list_folder' || path === '/2/files/list_folder/continue') {
		const at = arg.cursor ? arg.cursor.split('|')[0]! : (arg.path ?? '');
		const recursive = arg.cursor ? arg.cursor.split('|')[1] === '1' : !!arg.recursive;
		if (!arg.cursor) d.lists.push({ path: at, recursive });
		const folder = at === '' ? '' : d.items.find((i) => i.id === at && !i.bytes)?.path;
		if (folder === undefined) return notFound();
		const all = d.items.filter((i) => {
			if (!i.path.startsWith(`${folder}/`)) return false;
			return recursive || !i.path.slice(folder.length + 1).includes('/');
		});
		// The top comes in two pages, so the cursor is followed.
		const page = arg.cursor ? Number(arg.cursor.split('|')[2]) : 0;
		const size = at === '' && !recursive ? 2 : 2000;
		const slice = all.slice(page * size, page * size + size);
		const more = (page + 1) * size < all.length;
		return reply(route, {
			entries: slice.map(entryOf),
			cursor: `${at}|${recursive ? 1 : 0}|${page + 1}`,
			has_more: more
		});
	}
	return reply(route, { error_summary: 'unknown' }, 400);
}

async function content(route: Route, d: Dropbox) {
	const req = route.request();
	if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
	const token = req.headers()['authorization'] ?? null;
	if (token !== 'Bearer e2e-dropbox-token') return reply(route, {}, 401);
	const id = (JSON.parse(req.headers()['dropbox-api-arg'] ?? '{}') as { path?: string }).path ?? '';
	const it = d.items.find((i) => i.id === id && i.bytes);
	if (!it) return reply(route, { error_summary: 'path/not_found/' }, 409);
	const range = req.headers()['range'] ?? null;
	d.reads.push({ id, range, token });
	const m = /^bytes=(\d+)-(\d+)?$/.exec(range ?? '');
	if (!m) return route.fulfill({ status: 200, headers: CORS, body: it.bytes! });
	const start = Number(m[1]);
	const end = Math.min(it.bytes!.length - 1, m[2] ? Number(m[2]) : it.bytes!.length - 1);
	return route.fulfill({
		status: 206,
		headers: { ...CORS, 'content-range': `bytes ${start}-${end}/${it.bytes!.length}` },
		body: it.bytes!.subarray(start, end + 1)
	});
}

/** GET STARTED's Dropbox row, its sheet, and Dropbox's window: on to the browse screen. */
async function signInToDropbox(page: Page, d: Dropbox) {
	const row = page.locator('[data-cloud-service="dropbox"]');
	await expect(row).toContainText('SEES THE FOLDERS YOU CHOOSE TO READ · READ ONLY');
	await row.locator('[data-cloud-sign-in="dropbox"]').click();
	const popup = page.context().waitForEvent('page');
	await page.locator('[data-cloud-sheet="dropbox"] [data-cloud-continue]').click();
	await (await popup).waitForEvent('close', { timeout: 30_000 });
	await expect(page).toHaveURL(/\/cloud\/dropbox$/, { timeout: 30_000 });
	// PKCE, read-only scopes, a refresh token that keeps; the code traded with
	// the verifier this tab held, and no secret anywhere.
	const asked = d.authorize.at(-1)!;
	expect(asked.searchParams.get('client_id')).toBe(CLOUD_TEST_ENV.TSUNDOKU_DROPBOX_APP_KEY);
	expect(asked.searchParams.get('response_type')).toBe('code');
	expect(asked.searchParams.get('code_challenge_method')).toBe('S256');
	expect(asked.searchParams.get('token_access_type')).toBe('offline');
	expect(asked.searchParams.get('scope')).toBe(
		'account_info.read files.metadata.read files.content.read'
	);
	const traded = d.tokens.at(-1)!;
	expect(traded.get('grant_type')).toBe('authorization_code');
	expect(traded.get('code')).toBe('e2e-dropbox-code');
	expect(traded.get('code_verifier')?.length).toBe(64);
	expect(traded.has('client_secret')).toBe(false);
}

const row = (page: Page, name: string) => page.locator(`[data-browse-row="${name}"]`);

/** Signed in, Harbor Lights and Paper Moon chosen, read from the cloud: the library has them. */
async function readFromDropbox(page: Page, d: Dropbox) {
	await page.goto('/');
	await ready(page);
	await signInToDropbox(page, d);
	await row(page, 'Comics').locator('[data-browse-open]').click();
	await row(page, 'Harbor Lights').locator('[data-browse-check]').click();
	await expect(row(page, 'Harbor Lights')).toContainText('FOLDER · 2 FILES');
	await page.locator('[data-browse-up]').click();
	await row(page, 'Paper Moon Vol. 1.cbz').locator('[data-browse-check]').click();
	await page.locator('[data-cloud-read]').click();
	await expect(page.locator('[data-cloud-row="dropbox"]')).toContainText('READ JUST NOW', {
		timeout: 120_000
	});
}

test.describe('Dropbox', () => {
	let d: Dropbox;
	test.beforeEach(async ({ context, baseURL }) => {
		d = await standInForDropbox(context, baseURL!);
	});

	test('sign in, browse in tsundoku’s look, choose, read; a chapter downloads once and draws', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await page.goto('/');
		await ready(page);
		await signInToDropbox(page, d);
		await expect(page.locator('[data-cloud-page="dropbox"]')).toContainText(
			`DROPBOX · ${ACCOUNT.toUpperCase()}`
		);

		// The top, followed past its first page: folders first, a file the
		// scan won't list hidden.
		await expect(row(page, 'Comics')).toContainText('FOLDER');
		await expect(row(page, 'Paper Moon Vol. 1.cbz')).toContainText('CBZ · ');
		await expect(row(page, 'Notes.txt')).toHaveCount(0);
		const names = await page
			.locator('[data-browse-row]')
			.evaluateAll((rs) => rs.map((r) => r.getAttribute('data-browse-row')));
		expect(names).toEqual(['Comics', 'Paper Moon Vol. 1.cbz']);
		await expect(page.locator('[data-browse-up]')).toBeDisabled();

		// The frame, as Browse-Dropbox-Tablet draws it.
		expect(await height(page, '[data-cloud-page] .bar')).toBe(72);
		expect(await height(page, '[data-browse-crumbs]')).toBe(52);
		expect(await minHeight(page, '[data-browse] .row')).toBe('60px');
		expect(await width(page, '[data-browse-check]')).toBe(56);
		expect(await width(page, '[data-browse-check] .box')).toBe(22);
		expect(await height(page, '[data-browse-foot]')).toBe(72);
		await expect(page.locator('[data-browse-foot]')).toContainText('NOTHING CHOSEN YET');
		await expect(page.locator('[data-cloud-read]')).toBeDisabled();

		// OPEN → goes in; the CBR and the PDF are chosen as a CBZ is.
		await row(page, 'Comics').locator('[data-browse-open]').click();
		await expect(page.locator('[data-browse-crumbs]')).toContainText('DROPBOX / COMICS');
		await expect(row(page, 'Old Scan.cbr')).toContainText('CBR · ');
		await expect(row(page, 'Old Scan.cbr').locator('[data-browse-check]')).toHaveCount(1);
		await expect(row(page, 'Art Book.pdf')).toContainText('PDF · ');
		await expect(row(page, 'Art Book.pdf').locator('[data-browse-check]')).toHaveCount(1);

		// A folder chosen is listed whole at once: its row and the foot say what it holds.
		await row(page, 'Harbor Lights').locator('[data-browse-check]').click();
		await expect(row(page, 'Harbor Lights')).toContainText('FOLDER · 2 FILES');
		expect(d.lists).toContainEqual({ path: 'id:hl', recursive: true });
		await expect(page.locator('[data-browse-foot]')).toContainText('1 FOLDER · ');
		await expect(page.locator('[data-browse-foot]')).toContainText('HARBOR LIGHTS');

		// Inside a chosen folder, everything is read with it.
		await row(page, 'Harbor Lights').locator('[data-browse-open]').click();
		await expect(row(page, 'Harbor Lights Ch. 1.cbz')).toContainText(
			'IN A CHOSEN FOLDER · READ WITH IT'
		);
		await expect(
			row(page, 'Harbor Lights Ch. 1.cbz').locator('[data-browse-check]')
		).toBeDisabled();

		// ↑ UP twice, a file chosen on its own beside the folder at each level.
		await page.locator('[data-browse-up]').click();
		await row(page, 'Old Scan.cbr').locator('[data-browse-check]').click();
		await row(page, 'Art Book.pdf').locator('[data-browse-check]').click();
		await page.locator('[data-browse-up]').click();
		await row(page, 'Paper Moon Vol. 1.cbz').locator('[data-browse-check]').click();
		await expect(page.locator('[data-browse-foot]')).toContainText('1 FOLDER · 3 FILES · ');
		await expect(page.locator('[data-cloud-read]')).toHaveText('READ THEM →');

		// The choice is kept in this browser: a later visit shows it again.
		await page.reload();
		await ready(page);
		await expect(row(page, 'Paper Moon Vol. 1.cbz').locator('[data-browse-check]')).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await expect(page.locator('[data-browse-foot]')).toContainText('1 FOLDER · 3 FILES · ');

		await expect(page.locator('[data-way="cloud"]')).toHaveAttribute('aria-checked', 'true');
		await page.locator('[data-cloud-read]').click();
		await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 30_000 });
		const sidebar = page.locator('[data-cloud-row="dropbox"]');
		await expect(sidebar).toContainText('READ JUST NOW', { timeout: 120_000 });

		// The scan read through the mount by id, a range at a time, with the token.
		expect(d.reads.length).toBeGreaterThan(0);
		expect(d.reads.every((r) => r.range !== null)).toBe(true);
		expect(d.reads.every((r) => r.token === 'Bearer e2e-dropbox-token')).toBe(true);
		expect(new Set(d.reads.map((r) => r.id))).toEqual(
			new Set(['id:h1', 'id:h2', 'id:pm', 'id:cbr', 'id:pdf'])
		);

		// The four series are in the library; a chapter downloads once, then draws.
		await openSeries(page, 'Art Book');
		await openSeries(page, 'Old Scan');
		await openSeries(page, 'Paper Moon');
		await openSeries(page, 'Harbor Lights');
		const before = d.reads.filter((r) => r.range === null).length;
		await page.locator('a[href^="/read/"]:visible').first().click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 30_000 });
		await drawn(page);
		expect(d.reads.filter((r) => r.range === null).length).toBe(before + 1);
	});

	test('RESCAN: a volume added to a chosen folder comes in by itself; a file removed is gone', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await readFromDropbox(page, d);
		d.items.push({
			id: 'id:h3',
			path: '/Comics/Harbor Lights/Harbor Lights Ch. 3.cbz',
			bytes: cbz(2)
		});
		d.items = d.items.filter((i) => i.id !== 'id:pm');
		await page.locator('[data-cloud-rescan="dropbox"]').click();
		const sidebar = page.locator('[data-cloud-row="dropbox"]');
		await expect(sidebar).toContainText('○ 1 FILE GONE · SHOW', { timeout: 120_000 });
		await sidebar.locator('[data-cloud-gone-show="dropbox"]').click();
		await expect(page.locator('[data-cloud-gone="dropbox"]')).toContainText(
			'Paper Moon Vol. 1.cbz'
		);
		await openSeries(page, 'Harbor Lights');
		await expect(chapterRows(page)).toHaveCount(3);
	});

	test('a chosen folder gone from Dropbox: named, and its chapters stay', async ({ page }) => {
		test.setTimeout(240_000);
		await readFromDropbox(page, d);
		d.items = d.items.filter((i) => !i.path.startsWith('/Comics/Harbor Lights'));
		await page.locator('[data-cloud-rescan="dropbox"]').click();
		await expect(page.locator('[data-cloud-row="dropbox"]')).toContainText(
			'○ /Comics/Harbor Lights NOT FOUND',
			{ timeout: 120_000 }
		);
		await openSeries(page, 'Harbor Lights');
		await expect(chapterRows(page)).toHaveCount(2);
	});
});
