/**
 * OneDrive in the web edition (doc/WEB-CLOUD.md, "Dropbox and OneDrive"),
 * on Dropbox's browse screen, with Microsoft stood in for: nothing here
 * reaches Microsoft. The test build carries a made-up client id
 * (playwright.web.config.ts, `CLOUD_TEST_ENV`), and the context answers:
 *
 * - **Microsoft's sign-in** (`login.microsoftonline.com/common/.../authorize`)
 *   sends the popup back to `/oauth/callback` with a code in the query;
 * - **its token endpoint** trades the code for tokens, refusing one without
 *   the PKCE verifier or with a secret, and dates the refresh token a day;
 * - **Microsoft Graph** answers from a small OneDrive in the test: `/me`, a
 *   folder's children (the top a page at a time), an item by id, and an
 *   item's download address;
 * - **the download addresses** (a made-up host) answer a file's bytes, a
 *   Range at a time or whole, with no token, as Graph's do.
 *
 * The phone's frame is asserted against Browse-OneDrive-Phone: the 48px
 * crumbs with ↑ alone, 58px rows with a 52px check cell, the 64px foot.
 *
 * Series titles are invented; CBZs come from the zip writer.
 */
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { CLOUD_TEST_ENV } from '../../playwright.web.config';
import { animationsDone } from '../../tests/helpers/settled';
import {
	ACCOUNT,
	CORS,
	cbz,
	drawn,
	height,
	minHeight,
	openSeries,
	ready,
	width
} from './cloud-helpers';

type Item = { id: string; path: string; bytes?: Buffer };

const tree = (): Item[] => [
	{ id: 'B', path: '/Books' },
	{ id: 'HL', path: '/Books/Harbor Lights' },
	{ id: 'h1', path: '/Books/Harbor Lights/Harbor Lights Ch. 1.cbz', bytes: cbz(2) },
	{ id: 'h2', path: '/Books/Harbor Lights/Harbor Lights Ch. 2.cbz', bytes: cbz(2) },
	{ id: 'pdf', path: '/Books/Tide Charts.pdf', bytes: Buffer.from('%PDF-1.4') },
	{ id: 'pm', path: '/Paper Moon Vol. 1.cbz', bytes: cbz(2) }
];

const DL = 'https://download.e2e-onedrive.test';

type Microsoft = {
	items: Item[];
	authorize: URL[];
	tokens: URLSearchParams[];
	reads: { id: string; range: string | null; auth: string | null }[];
};

const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
const graphItem = (i: Item) => ({
	id: i.id,
	name: i.path.slice(i.path.lastIndexOf('/') + 1),
	...(i.bytes ? { file: {}, size: i.bytes.length } : { folder: { childCount: 1 } }),
	lastModifiedDateTime: '2024-01-01T00:00:00Z',
	parentReference: { path: `/drive/root:${encodeURI(parentOf(i.path))}` }
});

async function standInForMicrosoft(context: BrowserContext, baseURL: string): Promise<Microsoft> {
	const ms: Microsoft = { items: tree(), authorize: [], tokens: [], reads: [] };
	await context.route('https://login.microsoftonline.com/**', async (route) => {
		const req = route.request();
		if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
		const url = new URL(req.url());
		if (url.pathname.endsWith('/authorize')) {
			ms.authorize.push(url);
			const back = new URL(url.searchParams.get('redirect_uri') ?? `${baseURL}/oauth/callback`);
			back.searchParams.set('code', 'e2e-ms-code');
			back.searchParams.set('state', url.searchParams.get('state') ?? '');
			return route.fulfill({ status: 302, headers: { location: back.href } });
		}
		const body = new URLSearchParams(req.postData() ?? '');
		ms.tokens.push(body);
		const fine =
			body.get('client_id') === CLOUD_TEST_ENV.TSUNDOKU_ONEDRIVE_CLIENT_ID &&
			!body.has('client_secret') &&
			(body.get('grant_type') === 'refresh_token' || !!body.get('code_verifier'));
		return route.fulfill({
			status: fine ? 200 : 400,
			headers: CORS,
			contentType: 'application/json',
			body: JSON.stringify(
				fine
					? {
							access_token: 'e2e-ms-token',
							token_type: 'Bearer',
							expires_in: 3600,
							refresh_token: 'e2e-ms-refresh'
						}
					: { error: 'invalid_request' }
			)
		});
	});
	await context.route('https://graph.microsoft.com/**', (route) => graph(route, ms));
	await context.route(`${DL}/**`, (route) => download(route, ms));
	return ms;
}

async function graph(route: Route, ms: Microsoft) {
	const req = route.request();
	if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
	const json = (v: unknown, status = 200) =>
		route.fulfill({
			status,
			headers: CORS,
			contentType: 'application/json',
			body: JSON.stringify(v)
		});
	if (req.headers()['authorization'] !== 'Bearer e2e-ms-token')
		return json({ error: { code: 'InvalidAuthenticationToken' } }, 401);
	const u = new URL(req.url());
	if (u.pathname === '/v1.0/me') return json({ userPrincipalName: ACCOUNT, displayName: 'Reader' });
	const kids = (folder: string) =>
		ms.items.filter((x) => parentOf(x.path) === folder).map(graphItem);
	if (u.pathname === '/v1.0/me/drive/root/children') {
		// A page at a time, so the next link is followed.
		const all = kids('');
		const page = Number(u.searchParams.get('page') ?? 0);
		return json({
			value: all.slice(page, page + 1),
			...(page + 1 < all.length
				? {
						'@odata.nextLink': `https://graph.microsoft.com/v1.0/me/drive/root/children?page=${page + 1}`
					}
				: {})
		});
	}
	const m = /^\/v1\.0\/me\/drive\/items\/([^/]+)(\/children)?$/.exec(u.pathname);
	const it = m && ms.items.find((x) => x.id === decodeURIComponent(m[1]!));
	if (!it) return json({ error: { code: 'itemNotFound' } }, 404);
	if (m[2]) return json({ value: kids(it.path) });
	if (u.searchParams.get('$select')?.includes('downloadUrl'))
		return json({ id: it.id, '@microsoft.graph.downloadUrl': `${DL}/${it.id}?sig=e2e` });
	return json(graphItem(it));
}

async function download(route: Route, ms: Microsoft) {
	const req = route.request();
	if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
	const id = new URL(req.url()).pathname.slice(1);
	const it = ms.items.find((x) => x.id === id && x.bytes);
	if (!it) return route.fulfill({ status: 404, headers: CORS });
	const range = req.headers()['range'] ?? null;
	ms.reads.push({ id, range, auth: req.headers()['authorization'] ?? null });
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

const row = (page: Page, name: string) => page.locator(`[data-browse-row="${name}"]`);

test.describe('OneDrive', () => {
	let ms: Microsoft;
	test.beforeEach(async ({ context, baseURL }) => {
		ms = await standInForMicrosoft(context, baseURL!);
	});

	test('on a phone: sign in by redirect, browse, choose a folder, read; a chapter draws', async ({
		page
	}) => {
		test.setTimeout(240_000);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/');
		await ready(page);

		// The sheet, then Microsoft in this tab: the redirect comes back to OneDrive's screen.
		const service = page.locator('[data-cloud-service="onedrive"]');
		await expect(service).toContainText('OneDrive');
		await service.locator('[data-cloud-sign-in="onedrive"]').click();
		await page.evaluate(() => {
			window.open = () => null;
		});
		await page.locator('[data-cloud-sheet="onedrive"] [data-cloud-continue]').click();
		// A narrow window: the band's two actions stack, so its text keeps a line.
		await expect(page.getByText('○ THE BROWSER BLOCKED MICROSOFT’S WINDOW')).toBeVisible();
		await page.getByRole('button', { name: /^SIGN IN IN THIS TAB/ }).click();
		await expect(page).toHaveURL(/\/cloud\/onedrive$/, { timeout: 60_000 });
		await ready(page);
		const asked = ms.authorize.at(-1)!;
		expect(asked.searchParams.get('client_id')).toBe(CLOUD_TEST_ENV.TSUNDOKU_ONEDRIVE_CLIENT_ID);
		expect(asked.searchParams.get('response_type')).toBe('code');
		expect(asked.searchParams.get('code_challenge_method')).toBe('S256');
		expect(asked.searchParams.get('scope')).toBe('Files.Read User.Read offline_access');
		const traded = ms.tokens.at(-1)!;
		expect(traded.get('code')).toBe('e2e-ms-code');
		expect(traded.get('code_verifier')?.length).toBe(64);
		expect(traded.has('client_secret')).toBe(false);
		await expect(page.locator('[data-cloud-page="onedrive"]')).toContainText(
			`ONEDRIVE · ${ACCOUNT.toUpperCase()}`
		);

		// The top, every page of it.
		await expect(row(page, 'Books')).toBeVisible();
		await expect(row(page, 'Paper Moon Vol. 1.cbz')).toBeVisible();

		// The phone's frame, as Browse-OneDrive-Phone draws it.
		expect(await height(page, '[data-browse-crumbs]')).toBe(48);
		await expect(page.locator('[data-browse-up] .up-word')).toBeHidden();
		expect(await minHeight(page, '[data-browse] .row')).toBe('58px');
		expect(await width(page, '[data-browse-check]')).toBe(52);
		expect(await height(page, '[data-browse-foot]')).toBe(64);
		// The screen slides in from the right as it arrives (motion.css), and
		// until it is still the page is wider than the window.
		await animationsDone(page);
		const sideways = await page.evaluate(
			() => document.documentElement.scrollWidth > document.documentElement.clientWidth
		);
		expect(sideways).toBe(false);

		await row(page, 'Books').locator('[data-browse-open]').click();
		await expect(page.locator('[data-browse-crumbs]')).toContainText('ONEDRIVE / BOOKS');
		// A PDF is chosen as a CBZ is.
		await expect(row(page, 'Tide Charts.pdf')).toContainText('PDF · ');
		await expect(row(page, 'Tide Charts.pdf').locator('[data-browse-check]')).toHaveCount(1);
		await row(page, 'Harbor Lights').locator('[data-browse-check]').click();
		await expect(row(page, 'Harbor Lights')).toContainText('FOLDER · 2 FILES');
		await expect(page.locator('[data-cloud-read]')).toHaveText('READ IT →');

		// A phone copies in by default when it fits; here it reads from the cloud, chosen.
		await page.locator('[data-way="cloud"]').click();
		await page.locator('[data-cloud-read]').click();
		await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 30_000 });
		// The scan's end, as the library answers it (the phone has no sidebar row to read).
		await expect
			.poll(
				() =>
					page.evaluate(async () => {
						const a = (await (await fetch('/api/cloud')).json()) as {
							services: { service: string; readAt: number | null }[];
						};
						return a.services.find((x) => x.service === 'onedrive')?.readAt ?? null;
					}),
				{ timeout: 120_000 }
			)
			.not.toBeNull();
		// The bytes came from the download address, with no token and a range at a time.
		expect(ms.reads.every((r) => r.auth === null)).toBe(true);
		expect(ms.reads.every((r) => r.range !== null)).toBe(true);

		await openSeries(page, 'Harbor Lights');
		await page.locator('a[href^="/read/"]:visible').first().click();
		await expect(page).toHaveURL(/\/read\/\d+/, { timeout: 60_000 });
		await drawn(page);
	});
});
