import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Locator, type Page, type Request } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config';
import { markerPath } from '../src/lib/cache/policy';
import { expect, hydrated, test } from './fixtures';
import { startPreview } from './highlights-preview';

/**
 * The library's CONTINUE row (doc/LIBRARY.md, "The CONTINUE row"):
 * ▶ centred by what is drawn rather than by a font's metrics, on every device
 * the row is drawn on, so a plain `*.e2e.ts` in the four device projects.
 * Read-only on the database the other projects share; a describe that needs the
 * row to hold still has a world of its own (`ownWorld`).
 */

/** The ink inside a cell, from its own pixels: what the eye gets, whatever drew it. */
async function ink(page: Page, cell: Locator) {
	const png = (await cell.screenshot({ animations: 'disabled' })).toString('base64');
	const dpr = await page.evaluate(() => devicePixelRatio);
	const read = await page.evaluate(async (b64) => {
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const g = canvas.getContext('2d')!;
		g.drawImage(bitmap, 0, 0);
		const { data, width, height } = g.getImageData(0, 0, bitmap.width, bitmap.height);
		// Inside the cell's 1 px border (and a pixel of rounding either side).
		const skip = Math.ceil(devicePixelRatio) * 3;
		const at = (x: number, y: number) => (y * width + x) * 4;
		const bg = at(skip, skip);
		let mass = 0;
		let mx = 0;
		let my = 0;
		for (let y = skip; y < height - skip; y++) {
			for (let x = skip; x < width - skip; x++) {
				const i = at(x, y);
				const w =
					Math.abs(data[i] - data[bg]) +
					Math.abs(data[i + 1] - data[bg + 1]) +
					Math.abs(data[i + 2] - data[bg + 2]);
				mass += w;
				mx += w * (x + 0.5);
				my += w * (y + 0.5);
			}
		}
		return { mass, x: mx / mass, y: my / mass, width, height };
	}, png);
	return {
		mass: read.mass,
		// In CSS pixels from the cell's own middle: the triangle's centroid, 0 when centred.
		dx: (read.x - read.width / 2) / dpr,
		dy: (read.y - read.height / 2) / dpr
	};
}

const firstGo = (page: Page) => page.locator('.cont > .row .go:not(:disabled)').first();

test.describe('▶ in its cell', () => {
	const within = async (page: Page, state: string) => {
		const m = await ink(page, firstGo(page));
		expect(m.mass, `${state}: the cell has a mark at all`).toBeGreaterThan(0);
		// A half pixel is the screen's own: at a device pixel ratio of 1 a cell laid
		// out on a half pixel is snapped, and the mark with it. The text ▶ was 2 px off.
		expect(Math.abs(m.dx), `${state}: ▶ across its cell, ${m.dx.toFixed(2)} px`).toBeLessThan(0.75);
		expect(Math.abs(m.dy), `${state}: ▶ down its cell, ${m.dy.toFixed(2)} px`).toBeLessThan(0.75);
	};

	test('the triangle’s centroid is the cell’s middle, in each of the row’s states', async ({
		page
	}) => {
		await page.goto('/');
		await expect(firstGo(page)).toBeVisible();
		await within(page, 'plain');

		// The accent cell (UP NEXT) is CSS on the same mark: only a Work between
		// parts wears it, and the seed's one Work is in the middle of a part, so
		// the class is put on the cell the page drew, to read the paint alone.
		await firstGo(page).evaluate((n) => n.classList.add('acc'));
		await within(page, 'accent');
	});

	test('an unavailable row keeps its dash and its accessible name', async ({ page }) => {
		await page.goto('/');
		await expect(firstGo(page)).toBeVisible();
		const label = await firstGo(page).getAttribute('aria-label');
		expect(label).toMatch(/^(Resume|Start) /);
		await expect(firstGo(page).locator('svg')).toHaveAttribute('aria-hidden', 'true');

		await page.context().setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		const dimmed = page.locator('.cont > .row.unavailable .go').first();
		await expect(dimmed).toHaveText('—');
		await expect(dimmed).toBeDisabled();
		await expect(dimmed).toHaveAttribute('aria-label', /^(Resume|Start) /);
		await expect(dimmed.locator('svg')).toHaveCount(0);
		await page.context().setOffline(false);
	});
});

/**
 * The row hovers as one: a tint on the band alone stops short of ▶, so half
 * the row would light and the rest not. The row is tinted whole, ▶
 * keeps its own tint on top, and nothing moves (doc/MOTION.md).
 */
test('a CONTINUE row hovers as one, all the way past ▶', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a tap fires a false hover on touch, so touch gets none');
	await page.goto('/');
	const r = page.locator('.cont > .row:has(a.band)').first();
	await expect(r).toBeVisible();
	await hydrated(page);
	const band = r.locator('a.band');
	const go = r.locator('.go');
	const bg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundImage);
	const box = (l: Locator) =>
		l.evaluate((el) => {
			const b = el.getBoundingClientRect();
			return { left: b.left, top: b.top, width: b.width, height: b.height };
		});
	await page.mouse.move(0, 0);
	await expect.poll(() => bg(r)).toBe('none');
	const before = await box(r);

	await band.hover();
	await expect.poll(() => bg(r)).toMatch(/linear-gradient/);
	expect(await bg(band)).toBe('none');
	// The tinted box reaches past ▶ to the row's right edge.
	const g = await box(go);
	expect(before.left + before.width).toBeGreaterThan(g.left + g.width);
	expect(await box(r)).toEqual(before);

	await go.hover();
	await expect.poll(() => bg(go)).toMatch(/linear-gradient/);
	expect(await bg(r)).toMatch(/linear-gradient/);
	expect(await box(r)).toEqual(before);
});

/**
 * The band is a link and ▶ its sibling. The seed's CONTINUE opens on a series
 * (Drawing, the newest read); its Work's row, the fourth on a fresh seed, is
 * walked in `tests/works-library-frame.e2e.ts` and in "a Work’s row" below.
 */
const row = (page: Page) => page.locator('.cont > .row').first();

test.describe('the band opens the entry, ▶ the reader', () => {
	test('valid HTML: a link around the cover, text and progress, with ▶ its sibling', async ({
		page
	}) => {
		await page.goto('/');
		const band = row(page).locator('> a.band');
		await expect(band).toHaveCount(1);
		await expect(band).toHaveAttribute('href', /^\/series\/\d+\?from=continue$/);
		for (const part of ['> .cover', '> .text', '> .progress'])
			await expect(band.locator(part)).toHaveCount(1);
		await expect(row(page).locator('> button.go')).toHaveCount(1);
		await expect(row(page).locator('a button, a a, button a')).toHaveCount(0);
	});

	test('a tap anywhere on the band opens the series; ← comes back; ▶ opens the reader', async ({
		page
	}) => {
		await page.goto('/');
		const band = row(page).locator('a.band');
		const href = (await band.getAttribute('href'))!;
		const box = (await row(page).boundingBox())!;
		// The row's own left padding, the part of the band with nothing drawn on it.
		await page.mouse.click(box.x + 3, box.y + box.height / 2);
		await page.waitForURL((u) => u.pathname + u.search === href);
		await page.goBack();
		await page.waitForURL((u) => u.pathname === '/');
		await expect(row(page)).toBeVisible();

		await row(page).locator('.go').click();
		await page.waitForURL(/\/read\/\d+/);
	});

	test('the gap before ▶ is the band too, and ▶ never follows the band', async ({ page }) => {
		await page.goto('/');
		const go = (await row(page).locator('.go').boundingBox())!;
		const at = await page.evaluate(
			([x, y]) => document.elementFromPoint(x, y)?.closest('a.band') !== null,
			[go.x - 6, go.y + go.height / 2]
		);
		expect(at, 'the 16 px before ▶ belongs to the link').toBe(true);
		const hit = await page.evaluate(
			([x, y]) => document.elementFromPoint(x, y)?.closest('a.band') === null,
			[go.x + go.width / 2, go.y + go.height / 2]
		);
		expect(hit, '▶ is not under the link').toBe(true);
	});

	/**
	 * The first ▶'s `data-focus-down` names the shelf tabs because a TV lays its
	 * cards three across (`tests/tv-library-top.e2e.ts`). Off a TV the rows are
	 * stacked (one column under 1024 px wide, two from there), and ↓ means the
	 * row under this one.
	 */
	test('off a TV, ↓ from the first ▶ is the ▶ of the row under it, not the shelf tabs', async ({
		page
	}) => {
		await page.goto('/');
		const goes = page.locator('.cont > .row .go:visible');
		await expect.poll(() => goes.count()).toBeGreaterThanOrEqual(2);
		const boxes = await goes.evaluateAll((cells) =>
			cells.map((c) => {
				const r = c.getBoundingClientRect();
				return { x: r.x, y: r.y };
			})
		);
		const under = boxes.findIndex((b) => b.x === boxes[0].x && b.y > boxes[0].y);
		expect(under, 'a row is drawn under the first').toBeGreaterThan(0);
		await goes.first().focus();
		await page.keyboard.press('ArrowDown');
		await expect(goes.nth(under)).toBeFocused();
	});

	test('while selecting a tap on the row is not a way out', async ({ page }, info) => {
		// A phone hides the row while selecting; there is nothing to tap.
		test.skip(info.project.name === 'phone', 'the phone has no row while selecting');
		await page.goto('/');
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await expect(row(page).locator('a.band')).toHaveCount(0);
		const box = (await row(page).boundingBox())!;
		await page.mouse.click(box.x + 3, box.y + box.height / 2);
		await page.waitForTimeout(300);
		expect(new URL(page.url()).pathname).toBe('/');
		await expect(page.getByRole('button', { name: 'Stop selecting' })).toBeVisible();
	});

	test('offline and not cached, the row goes nowhere; offline with its screen kept, it does', async ({
		page,
		context
	}, info) => {
		test.skip(info.project.name !== 'tablet-portrait', 'the worker, once');
		test.setTimeout(180_000);
		await page.goto('/');
		await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, {
			timeout: 90_000
		});
		await page.reload();
		await expect(row(page).locator('a.band')).toHaveCount(1);
		const href = (await row(page).locator('a.band').getAttribute('href'))!;
		const id = Number(/\/series\/(\d+)/.exec(href)![1]);

		// A row with nothing cached: the dash, and no link, whatever the worker keeps.
		await context.setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		await expect(row(page)).toHaveClass(/unavailable/);
		await expect(row(page).locator('a.band')).toHaveCount(0);
		await context.setOffline(false);
		await page.evaluate(() => dispatchEvent(new Event('online')));

		// A chapter on the tablet (the marker the reader's download leaves, which
		// is all `cachedOn` reads) and the series' screen never seen: the worker
		// would answer `503 offline` under a series URL (the library's copy
		// cannot run there), so the row must not offer it. ▶ stays, because the chapter really is here.
		const entry = 1;
		await page.evaluate(
			async ([marker]) => {
				const entries = await caches.open('tsundoku-entries');
				await entries.put(marker, new Response('1'));
			},
			[markerPath(id, entry)]
		);
		// Nothing kept yet for this series: an earlier run's screens are the
		// worker's, so make the state as a first visit finds it.
		await page.evaluate(async (seriesId) => {
			const screens = await caches.open('tsundoku-screens');
			for (const key of await screens.keys())
				if (new URL(key.url).pathname.startsWith(`/series/${seriesId}`)) await screens.delete(key);
		}, id);
		await context.setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		await expect(row(page)).not.toHaveClass(/unavailable/);
		await expect(row(page).locator('.go')).toBeEnabled();
		await expect(row(page).locator('a.band')).toHaveCount(0);
		await context.setOffline(false);
		await page.evaluate(() => dispatchEvent(new Event('online')));

		// A document loaded whole is kept (a data fetch is not: SvelteKit sends it
		// no-store); offline the band goes there, and it is the series that opens
		// (its URL and its own title), not the library's copy.
		await page.goto(href);
		await page.waitForLoadState('networkidle');
		await page.goto('/');
		await expect(row(page).locator('a.band')).toHaveCount(1);
		await context.setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		await expect(row(page).locator('a.band')).toHaveCount(1);
		const title = (await row(page).locator('.title').textContent())!.trim();
		await row(page).locator('a.band').click();
		await page.waitForURL((u) => u.pathname === `/series/${id}`);
		await expect(page.getByRole('heading', { name: title })).toBeVisible();
		await context.setOffline(false);
		await page.evaluate(
			async ([marker]) => {
				const entries = await caches.open('tsundoku-entries');
				await entries.delete(marker);
			},
			[markerPath(id, entry)]
		);
	});
});

/**
 * The describe's own server: a fresh seed on a preview on an OS port, as the
 * frames do (`tests/works-library-frame.e2e.ts`). On the shared database the
 * row's series is Drawing's, and the flow files use it: one hides it for a
 * moment (`offline-flow.e2e.ts`, HIDE), and the sheet's read then answers 404 and
 * none opens. Others read more, and what was read last is the first row. `only` is
 * the one project to run in.
 */
function ownWorld(name: string, only?: string) {
	const work = join(tmpdir(), `tsundoku-e2e-continue-${name}-${process.pid}`);
	let server: ChildProcess | null = null;
	let base = '';

	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.use({ baseURL: async ({}, use) => use(base) });

	// eslint-disable-next-line no-empty-pattern -- as above
	test.beforeAll(async ({}, info) => {
		test.skip(!!only && info.project.name !== only, 'once');
		test.setTimeout(120_000);
		const port = await new Promise<number>((resolve, reject) => {
			const probe = createServer();
			probe.once('error', reject);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => resolve(port));
			});
		});
		base = `http://localhost:${port}`;
		rmSync(work, { recursive: true, force: true });
		mkdirSync(join(work, 'library'), { recursive: true });
		const env = {
			...process.env,
			DATABASE_PATH: join(work, 'library.sqlite'),
			TSUNDOKU_HOME: join(work, 'home'),
			LIBRARY_ROOT: join(work, 'library')
		};
		execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
			env: { ...env, NODE_NO_WARNINGS: '1' },
			stdio: 'pipe'
		});
		server = await startPreview(
			() =>
				spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], {
					env: { ...env, TSUNDOKU_TOKEN: E2E_TOKEN, TSUNDOKU_ANILIST: 'off' },
					stdio: 'ignore'
				}),
			base,
			`the CONTINUE row's preview (${name})`
		);
	});

	test.afterAll(() => {
		server?.kill();
		server = null;
		rmSync(work, { recursive: true, force: true });
	});
}

/**
 * A held press opens what a grid tile's hold opens.
 */
test.describe('a held press on the row', () => {
	const SERIES_READ = /\/api\/series\/\d+$/;
	ownWorld('hold');
	/** The sheet of the row's series, named before the press that opens it. */
	const sheetOf = async (page: Page) => {
		const title = (await row(page).locator('.title').textContent())!.trim();
		return page.getByRole('dialog', { name: title });
	};

	type Press = { down: (x: number, y: number) => Promise<unknown>; up: () => Promise<unknown> };

	const mousePress = (page: Page): Press => ({
		down: async (x, y) => {
			await page.mouse.move(x, y);
			await page.mouse.down();
		},
		up: () => page.mouse.up()
	});

	/**
	 * A finger, as the browser gets one: `page.mouse` is a mouse pointer even in
	 * a touch project, and `page.touchscreen` only taps.
	 */
	const fingerPress = async (page: Page): Promise<Press> => {
		const cdp = await page.context().newCDPSession(page);
		return {
			down: (x, y) =>
				cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }),
			up: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
		};
	};

	/** What pressed `target`, so a case can say it reached the path it names. */
	const notePointer = (target: Locator) =>
		target.evaluate((n) =>
			n.addEventListener('pointerdown', (e) =>
				n.setAttribute('data-pressed-by', (e as PointerEvent).pointerType)
			)
		);

	const centre = async (target: Locator) => {
		const box = (await target.boundingBox())!;
		return [box.x + box.width / 2, box.y + box.height / 2] as const;
	};

	/**
	 * The release while the sheet is still on its way, with the sheet's read
	 * held: the sheet would otherwise be drawn under the finger and take the
	 * release, and a release on the row is what the guard is for.
	 */
	async function holdAndRelease(page: Page, target: Locator, press: Press = mousePress(page)) {
		let release = () => {};
		const held = new Promise<void>((r) => (release = r));
		await page.route(SERIES_READ, async (route) => {
			await held;
			await route.continue();
		});
		const asked = page.waitForRequest(SERIES_READ);
		// A resume asks for the reader's data well before the URL moves, so that
		// request is what is counted. The band needs no such count: hovering it
		// has preloaded its data, so a click on it lands at once, on the URL.
		const left: string[] = [];
		const leaving = (r: Request) => {
			if (new URL(r.url()).pathname.startsWith('/read/')) left.push(r.url());
		};
		page.on('request', leaving);
		const sheet = await sheetOf(page);
		await press.down(...(await centre(target)));
		await asked; // the hold fired: its read is out
		await press.up();
		await page.waitForTimeout(800);
		page.off('request', leaving);
		expect(left, 'the release asked for no next screen').toEqual([]);
		expect(new URL(page.url()).pathname, 'the release went nowhere').toBe('/');
		release();
		await expect(sheet).toBeVisible();
		await page.unroute(SERIES_READ);
	}

	test('a long press on the band opens the options, and the release does not follow it', async ({
		page
	}) => {
		await page.goto('/');
		await holdAndRelease(page, row(page).locator('a.band'));
	});

	test('a long press on ▶ opens the options, and the release does not resume', async ({ page }) => {
		await page.goto('/');
		await holdAndRelease(page, row(page).locator('.go'));
	});

	for (const [name, part] of [
		['band', 'a.band'],
		['▶', '.go']
	] as const)
		test(`a finger held on the ${name} opens the options, and lifting it goes nowhere`, async ({
			page
		}, info) => {
			test.skip(!info.project.use.hasTouch, 'a finger needs a touch screen');
			await page.goto('/');
			await hydrated(page);
			const target = row(page).locator(part);
			await notePointer(target);
			await holdAndRelease(page, target, await fingerPress(page));
			await expect(target, 'it was a finger, not a mouse').toHaveAttribute(
				'data-pressed-by',
				'touch'
			);
			expect(new URL(page.url()).pathname).toBe('/');
		});

	/**
	 * iOS sends no `contextmenu` for a held link (`src/lib/styles/base.css`,
	 * doc/TOUCH.md), so `longpress` has nothing to cancel there and the CSS is
	 * what keeps the selection off. The callout's half of the rule cannot be
	 * seen in Chromium: it is checked by hand on an iPhone.
	 */
	test('nothing on the row can be selected by a held finger', async ({ page }) => {
		await page.goto('/');
		for (const part of ['a.band', '.title', '.go'])
			await expect(row(page).locator(part), part).toHaveCSS('user-select', 'none');
	});

	test('a right click opens them on the band and on ▶; a plain press after one still resumes', async ({
		page
	}) => {
		await page.goto('/');
		const sheet = await sheetOf(page);
		await row(page).locator('a.band').click({ button: 'right' });
		await expect(sheet).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);

		await row(page).locator('.go').click({ button: 'right' });
		await expect(sheet).toBeVisible();
		expect(new URL(page.url()).pathname).toBe('/');
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);

		await row(page).locator('.go').click();
		await page.waitForURL(/\/read\/\d+/);
	});

	test('a press that travels is a scroll, not a hold', async ({ page }) => {
		await page.goto('/');
		const sheet = await sheetOf(page);
		const box = (await row(page).locator('a.band').boundingBox())!;
		let asked = 0;
		page.on('request', (r) => {
			if (SERIES_READ.test(r.url())) asked += 1;
		});
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 3 });
		await page.waitForTimeout(600);
		// Off the band first, so the release is no click on it either.
		await page.mouse.move(box.x + 1, box.y - 40);
		await page.mouse.up();
		expect(asked, 'no sheet was asked for').toBe(0);
		await expect(sheet).toHaveCount(0);
	});

	test('a disabled ▶ still hands a hold to the row', async ({ page }, info) => {
		test.skip(info.project.name !== 'tablet-portrait', 'one device: CSS on the cell');
		await page.goto('/');
		const go = row(page).locator('.go');
		// `resumeId: null` draws this; the seed has no such row in view.
		await go.evaluate((n) => ((n as HTMLButtonElement).disabled = true));
		const box = (await go.boundingBox())!;
		const sheet = await sheetOf(page);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
		await expect(sheet).toBeVisible();
	});

	test('offline it says what a tile says: the read fails and no sheet opens, on both', async ({
		page,
		context
	}, info) => {
		test.skip(info.project.name !== 'tablet-portrait', 'the state once');
		await page.goto('/');
		await expect(row(page).locator('a.band')).toHaveCount(1);
		// Another series than the row's, so the second hold is a door of its own
		// (the same series held twice is the case below).
		const rowTitle = (await row(page).locator('.title').textContent())!.trim();
		const tile = page
			.locator('.grid .tile')
			.filter({ hasNot: page.locator('.title', { hasText: new RegExp(`^${rowTitle}$`) }) })
			.first()
			.locator('.open');
		await expect(tile).toBeVisible();
		await context.setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		await expect(row(page)).toHaveClass(/unavailable/);

		const failed = () => page.waitForEvent('requestfailed', (r) => SERIES_READ.test(r.url()));
		const onRow = failed();
		await row(page).click({ button: 'right', position: { x: 3, y: 3 } });
		await onRow; // the hold ran, and asked
		await expect(page.getByRole('dialog')).toHaveCount(0);
		expect(new URL(page.url()).pathname).toBe('/');

		const onTile = failed();
		await tile.click({ button: 'right' });
		await onTile;
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await context.setOffline(false);
	});

	test('offline, a second hold on the same series asks again, and online it opens', async ({
		page,
		context
	}, info) => {
		test.skip(info.project.name !== 'tablet-portrait', 'the state once');
		await page.goto('/');
		await expect(row(page).locator('a.band')).toHaveCount(1);
		await context.setOffline(true);
		await page.evaluate(() => dispatchEvent(new Event('offline')));
		await expect(row(page)).toHaveClass(/unavailable/);
		const failed = () => page.waitForEvent('requestfailed', (r) => SERIES_READ.test(r.url()));
		// The same row, held twice: each hold asks, and none opens a sheet.
		for (let i = 0; i < 2; i++) {
			const asked = failed();
			await row(page).click({ button: 'right', position: { x: 3, y: 3 } });
			await asked;
			await expect(page.getByRole('dialog')).toHaveCount(0);
		}
		// Back online, the same hold opens it.
		await context.setOffline(false);
		await page.evaluate(() => dispatchEvent(new Event('online')));
		const sheet = await sheetOf(page);
		await row(page).click({ button: 'right', position: { x: 3, y: 3 } });
		await expect(sheet).toBeVisible();
	});

	test('while selecting a hold is not a pick: no sheet, and nothing is ticked', async ({
		page
	}, info) => {
		test.skip(info.project.name === 'phone', 'the phone has no row while selecting');
		await page.goto('/');
		await page.getByRole('button', { name: 'SELECT', exact: true }).click();
		await expect(row(page).locator('a.band')).toHaveCount(0);
		const taken = await row(page).evaluate(
			(n) => !n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
		);
		expect(taken, 'a held OK here stays the press it was').toBe(false);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(page.locator('.grid .tile .open[aria-pressed="true"]')).toHaveCount(0);

		// Leaving SELECT gives the row its hold back, on the same node.
		await page.getByRole('button', { name: 'Stop selecting' }).click();
		await expect(row(page).locator('a.band')).toHaveCount(1);
		const sheet = await sheetOf(page);
		await row(page).locator('a.band').click({ button: 'right' });
		await expect(sheet).toBeVisible();
	});
});

/**
 * A Work's row has no sheet, because a Work's tile has none. The seed's Work
 * (fixtures.ts, `WORK_NAME`) is CONTINUE's fourth row on a fresh seed, but the
 * shared database's flows read other series while this runs and push it off
 * CONTINUE's four. So this too has a world of its own.
 */
test.describe('a Work’s row', () => {
	ownWorld('work', 'tablet-portrait');

	test('takes no hold, so a held OK stays a press, and a tap still opens the Work', async ({
		page
	}) => {
		await page.goto('/');
		await hydrated(page);
		const workRow = page.locator('.cont > .row.work', { hasText: 'Kamome Tetsudou' });
		await expect(workRow).toBeVisible();
		// What the remote's layer asks (`openOptions`): did anything take it?
		for (const part of ['a.band', '.go']) {
			const taken = await workRow
				.locator(part)
				.evaluate(
					(n) =>
						!n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
				);
			expect(taken, `${part}: a Work's row offers nothing to hold`).toBe(false);
		}
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await workRow.locator('a.band').click();
		await page.waitForURL(/\/work\/\d+/);
		await expect(page.locator('.ident h1')).toHaveText('Kamome Tetsudou');
	});
});
