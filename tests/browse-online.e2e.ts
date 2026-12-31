import { expect, test } from './fixtures';
import { engineDown, manhwaChapters, resetEngine, slowPageLists, SOURCES } from './browse-world';

/**
 * A manga read online (doc/READING-ONLINE.md, "Manga online"): from a source's
 * preview without ADD, its pages
 * straight from the fake engine's /image/ proxy and never kept; then, added,
 * its chapters read online from the series screen, ↓ downloading apart.
 */

test('a chapter opens online from the preview, a record keeps the place, the series reads online', async ({
	page
}) => {
	test.setTimeout(90_000);
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-4' }).click();
	await expect(page).toHaveURL(/\/downloads\/source\//);
	const preview = page.url();
	// Reading first, adding beside it.
	await expect(page.locator('.cta-go .cta')).toContainText('▶ READ CH. 1');
	await expect(page.locator('.cta-go .cta')).toContainText('ONLINE');
	await expect(page.getByRole('region', { name: 'Chapters' }).locator('.head')).toContainText(
		'3 · ALL ONLINE'
	);
	// The pages come from the source, through tsundoku, and are never kept:
	// the reader holds them in memory only, as blob: URLs.
	const first = page.waitForResponse((r) => /\/api\/entries\/\d+\/pages\/0\?/.test(r.url()));
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const img = page.locator('.stage .screen:not([aria-hidden]) img').first();
	await expect(img).toBeVisible({ timeout: 20_000 });
	await expect(img).toHaveAttribute('src', /^blob:/);
	const res = await first;
	expect(res.headers()['content-type']).toBe('image/png');
	expect(res.headers()['cache-control']).toBe('private, no-store');
	// Esc shows the controls (a click turns the page, as a mouse does).
	await page.keyboard.press('Escape');
	await expect(page.locator('header[aria-label="Reader"] .meta')).toContainText('ONLINE');
	// A record: + ADD where the rating and FAV are, and the meta line says so.
	await expect(page.locator('header[aria-label="Reader"] .meta')).toContainText('NOT IN LIBRARY');
	await expect(
		page.getByRole('banner', { name: 'Reader' }).getByRole('button', { name: '+ ADD' })
	).toBeVisible();

	// Back at the preview: a record, ▶ CONTINUE, and + ADD beside it.
	await page.goto(preview);
	await expect(page.locator('.row.record')).toContainText('Not in library · 0 of 3 read');
	await expect(page.locator('.cta-go .cta')).toContainText('▶ CONTINUE');

	// Added: the series screen reads each chapter online, and ↓ downloads apart.
	await page.getByRole('button', { name: /ADD TO LIBRARY/ }).click();
	await expect(page).toHaveURL(/\/series\/\d+/);
	// ← goes back to the source it was added from, not the library.
	const back = page.getByRole('banner', { name: 'Series' }).locator('a.back');
	await expect(back.locator('.back-label')).toHaveText('BROWSE');
	// Its pages too (?pages=), so the source's results come back as they were left.
	await expect(back).toHaveAttribute('href', new RegExp(`^/browse/${SOURCES.open.id}(\\?|$)`));
	const series = new URL(page.url()).pathname;
	const list = page.getByRole('region', { name: /Chapters/ });
	const row = list.locator('.entry', { hasText: 'Chapter 2' });
	await expect(row.locator('.status')).toContainText('ONLINE');
	await expect(row.getByRole('button', { name: 'Download Chapter 2' })).toHaveText('↓');
	await row.locator('.entry-btn').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
		timeout: 20_000
	});

	// The source stops answering: a chapter not yet asked for waits on the
	// reader's interstitial page, says so, and opens once it answers again.
	const third = list.locator('.entry', { hasText: 'Chapter 3' });
	await page.goBack();
	await engineDown();
	try {
		await third.locator('.entry-btn').click();
		await expect(page.getByRole('status')).toContainText('SOURCES NOT ANSWERING', {
			timeout: 20_000
		});
	} finally {
		await resetEngine();
	}
	await page.getByRole('button', { name: 'TRY AGAIN' }).click();
	await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
		timeout: 20_000
	});

	// Opened again from BROWSE, an in-library series is its series, not a
	// preview again — and its ← still goes back to BROWSE.
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-4' }).click();
	await expect(page).toHaveURL(new RegExp(`${series}\\?from=`));
	await expect(back.locator('.back-label')).toHaveText('BROWSE');
	await back.click();
	await expect(page).toHaveURL(new RegExp(`/browse/${SOURCES.open.id}(\\?|$)`));
	// A from that isn't an in-app BROWSE or search is ignored: ← LIBRARY.
	for (const from of ['https://evil.example/browse/1', '//evil.example/browse/1', '/settings']) {
		await page.goto(`${series}?from=${encodeURIComponent(from)}`);
		await expect(back.locator('.back-label')).toHaveText('LIBRARY');
		await expect(back).toHaveAttribute('href', '/');
	}
});

/**
 * Tall pages: a source never says how big its pages are, and in a manga
 * page's box a manhwa's tall slice comes out a narrow column with black either
 * side, whatever the zoom. The box takes the image's own shape once it
 * arrives. The fake's second page
 * is 600 × 3000.
 */
test('a page read online takes its own shape once it arrives, paged and vertical', async ({
	page
}) => {
	test.setTimeout(90_000);
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/);

	const shapeOf = (box: import('@playwright/test').Locator) =>
		box.evaluate((el) => {
			const r = el.getBoundingClientRect();
			return { w: r.width, h: r.height };
		});

	// Paged: the second page's box is as tall as its image, five times its width.
	await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
		timeout: 20_000
	});
	await page.keyboard.press('ArrowLeft');
	const paged = page.locator('.stage .screen:not([aria-hidden]) .page[data-page="2"]');
	await expect(paged.locator('img')).toBeVisible({ timeout: 20_000 });
	await expect
		.poll(async () => {
			const s = await shapeOf(paged);
			return Math.round((s.h / s.w) * 10) / 10;
		})
		.toBe(5);

	// Vertical: every page as wide as the strip, the tall one included.
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: /R→L ·/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
	await sheet.getByRole('button', { name: 'Close', exact: true }).click();
	const strip = page.locator('.strip');
	await expect(strip).toBeVisible();
	// The chapter being read: the strip holds the next one too.
	const entry = new URL(page.url()).pathname.split('/').pop();
	const tall = strip.locator(`[data-role="page"][data-entry="${entry}"][data-index="1"] .page`);
	await tall.scrollIntoViewIfNeeded();
	await expect(tall.locator('img')).toBeVisible({ timeout: 20_000 });
	const width = (await shapeOf(strip)).w;
	await expect
		.poll(async () => {
			const s = await shapeOf(tall);
			return { full: Math.abs(s.w - width) < 1, ratio: Math.round((s.h / s.w) * 10) / 10 };
		})
		.toEqual({ full: true, ratio: 5 });
	// What's drawn fills the box: no column with black either side.
	const drawn = await tall.locator('img').evaluate((img) => {
		const i = img as HTMLImageElement;
		const r = i.getBoundingClientRect();
		return (i.naturalHeight / i.naturalWidth) * r.width <= r.height + 1;
	});
	expect(drawn).toBe(true);
});

/**
 * Reading on down the strip, a chapter read online crosses into the next
 * without anything moving on screen. Its data arrives in more than one step,
 * and the reader took the step for the chapter being left as a jump from the
 * controls: at each band the next chapter's first page snapped to the top of
 * the screen, mid-read (561 px here). Watched every frame: whatever page was
 * under the middle must move by about one wheel step, never more.
 */
test('the strip reads on across chapters read online, and nothing jumps at a band', async ({
	page
}) => {
	test.setTimeout(120_000);
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
		timeout: 20_000
	});
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: /R→L ·/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Reading settings' });
	await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
	await sheet.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(page.locator('.strip')).toBeVisible();
	const first = new URL(page.url()).pathname;
	await page.evaluate(() => {
		const w = window as unknown as { jumps: string[] };
		w.jumps = [];
		let prev: { el: HTMLElement; top: number } | null = null;
		const frame = () => {
			const el =
				document
					.elementFromPoint(innerWidth / 2, innerHeight / 2)
					?.closest<HTMLElement>('[data-role]') ?? null;
			if (prev?.el.isConnected) {
				const moved = prev.el.getBoundingClientRect().top - prev.top;
				if (Math.abs(moved) > 150)
					w.jumps.push(
						`${Math.round(moved)}px: ${prev.el.dataset.entry}/${prev.el.dataset.index} at ${location.pathname}`
					);
			}
			prev = el ? { el, top: el.getBoundingClientRect().top } : null;
			requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	});
	for (let i = 0; i < 160; i++) {
		await page.mouse.wheel(0, 80);
		await page.waitForTimeout(40);
	}
	await page.waitForTimeout(1500);
	// It read on into another chapter, and nothing on screen jumped.
	expect(new URL(page.url()).pathname).not.toBe(first);
	expect(await page.evaluate(() => (window as unknown as { jumps: string[] }).jumps)).toEqual([]);
});

/**
 * Turning back: a page read online is `no-store`, and a turn mounts a new
 * element for the page turned to, so the browser would ask the workstation,
 * and the workstation the source, for a page that had just been on screen; on
 * a bad connection the loading box stays. The reader holds the pages near the
 * one being read in memory
 * ($lib/reader/online-pages): forward and back again asks for each page once,
 * and a page drawn before is never drawn as its loading box again.
 */
test('turning back and forth on a chapter read online asks for each page once and never redraws its loading box', async ({
	page
}) => {
	test.setTimeout(90_000);
	const asked = new Map<string, number>();
	page.on('request', (r) => {
		const m = new URL(r.url()).pathname.match(/^\/api\/entries\/(\d+)\/pages\/(\d+)$/);
		if (m) asked.set(`${m[1]}/${m[2]}`, (asked.get(`${m[1]}/${m[2]}`) ?? 0) + 1);
	});
	await page.goto(`/browse/${SOURCES.open.id}`);
	await page.locator('.grid .tile', { hasText: 'Open Source 1-6' }).click();
	await page.locator('.cta-go .cta').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const entry = new URL(page.url()).pathname.split('/').pop()!;
	const main = (n: number) =>
		page.locator(`.stage .screen:not([aria-hidden]) .page[data-page="${n}"] img:not(.hidden)`);
	await expect(main(1)).toBeVisible({ timeout: 20_000 });
	// Online pages draw from the reader's own copy.
	await expect(main(1)).toHaveAttribute('src', /^blob:/);

	// Every frame from here: a page drawn once must never show its loading box again.
	await page.evaluate(() => {
		const w = window as unknown as { __flashes: string[] };
		w.__flashes = [];
		const drawn = new Set<string>();
		const look = () => {
			for (const p of document.querySelectorAll<HTMLElement>('.stage .screen .page')) {
				const n = p.dataset.page!;
				const img = p.querySelector('img');
				if (img && !img.classList.contains('hidden')) drawn.add(n);
				else if (drawn.has(n) && p.querySelector('.loading')) w.__flashes.push(`p. ${n}`);
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
	// R→L: ← is forward.
	for (const [key, to] of [
		['ArrowLeft', 2],
		['ArrowRight', 1],
		['ArrowLeft', 2],
		['ArrowRight', 1]
	] as const) {
		await page.keyboard.press(key);
		await expect(main(to)).toBeVisible({ timeout: 20_000 });
		// Settled past the slide, so the next turn starts from rest.
		await page.waitForTimeout(400);
	}
	expect(
		await page.evaluate(() => (window as unknown as { __flashes: string[] }).__flashes)
	).toEqual([]);
	// Each page of the chapter was asked for once, however many turns reached it.
	const mine = [...asked].filter(([k]) => k.startsWith(`${entry}/`));
	expect(mine.length).toBeGreaterThanOrEqual(2);
	expect(mine.filter(([, n]) => n !== 1)).toEqual([]);
});

test.describe('page images that arrive late', () => {
	// Each page image is delayed with page.route, and the service worker
	// answers /api/entries/<id>/pages/<n> past the route.
	test.use({ serviceWorkers: 'block' });

	/**
	 * Crossing chapters in the strip while a real site's pages arrive late and at
	 * their own sizes (c1153). The owner, reading online in Firefox, finished a
	 * chapter, went past its band, and the reader walked backwards through the
	 * series by itself: CH. 28 opened, then 27, 26, 25, one a second, each near
	 * its top (the reading log). Here each page image is held a while before it
	 * comes, and the reader must never open a chapter it has already read past.
	 * What did it: a chapter's data and its neighbour's pages landing together,
	 * each keeping the place and both telling a Page Down glide the content had
	 * moved, so the glide went twice as far back, to the top of the strip.
	 */
	test('the strip reads on across chapters whose pages arrive late, and never walks back by itself', async ({
		page
	}) => {
		test.setTimeout(180_000);
		// A real site: each page comes when it comes.
		await page.route(/\/api\/entries\/\d+\/pages\/\d+/, async (route) => {
			await new Promise((r) => setTimeout(r, 300 + Math.random() * 1700));
			await route.continue();
		});
		const opens: number[] = [];
		page.on('request', (r) => {
			if (!r.url().endsWith('/api/reading') || r.method() !== 'POST') return;
			const b = JSON.parse(r.postData() ?? '{}') as { kind?: string; entryId?: number };
			if (b.kind === 'open' && b.entryId) opens.push(b.entryId);
		});
		await page.goto(`/browse/${SOURCES.open.id}`);
		await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
		// From the first chapter, whatever an earlier spec read: READ resumes, and a
		// run that resumed at the last chapter had nothing to cross and passed.
		await page
			.locator('li.ch button.open', { has: page.locator('.num', { hasText: /^1$/ }) })
			.click();
		await expect(page).toHaveURL(/\/read\/\d+/);
		await expect(page.locator('.stage .screen:not([aria-hidden]) img').first()).toBeVisible({
			timeout: 20_000
		});
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: /R→L ·/ }).click();
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
		await sheet.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(page.locator('.strip')).toBeVisible();
		const entryNow = () => Number(new URL(page.url()).pathname.split('/').pop());
		const first = entryNow();
		// Page Down, as the owner read, until the reader has crossed into a later chapter twice.
		const visited = [first];
		for (let i = 0; i < 120 && visited.length < 3; i++) {
			await page.keyboard.press('PageDown');
			await page.waitForTimeout(250);
			const now = entryNow();
			if (now !== visited.at(-1)) visited.push(now);
		}
		// Then still: the pages still arriving must not carry the reader anywhere.
		await page.waitForTimeout(6000);
		const settled = entryNow();
		// Read forward only: each chapter opened once, in order, and it stayed put.
		expect(opens, `opened ${opens.join(' → ')}`).toEqual([...new Set(opens)]);
		expect(visited.length, 'read across two bands').toBe(3);
		expect(visited, `walked back: ${visited.join(' → ')}`).toEqual([...new Set(visited)]);
		expect(settled).toBe(visited.at(-1));
	});

	/** A page image of [w] x [h] for [route], as a source sends one: each size made once. */
	const pngs = new Map<string, Promise<Buffer>>();
	async function answer(route: import('@playwright/test').Route, w: number, h: number) {
		const k = `${w}x${h}`;
		if (!pngs.has(k))
			pngs.set(
				k,
				import('sharp').then(({ default: sharp }) =>
					sharp({ create: { width: w, height: h, channels: 3, background: '#888' } })
						.png()
						.toBuffer()
				)
			);
		await route
			.fulfill({
				status: 200,
				headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store' },
				body: await pngs.get(k)!
			})
			.catch(() => undefined);
	}

	/**
	 * The strip on a slow source, for the cases below: every chapter 25 tall
	 * pages whose list takes 3 s at the engine and whose images come when they
	 * come, opened at the third chapter in VERTICAL, with the test's touch
	 * browser and its finger. The mode is picked for the visit only: REMEMBER
	 * would open this world's series in the strip for every later spec
	 * (browse-strip-guess's sheet is R→L's). [image] answers the page images
	 * instead of the engine, given each one's chapter and index. The caller
	 * resets the engine.
	 */
	async function slowStrip(
		page: import('@playwright/test').Page,
		image?: (route: import('@playwright/test').Route, entry: number, n: number) => Promise<void>
	) {
		await manhwaChapters(25);
		await slowPageLists(3000);
		// Each page's image takes its time, as over Tailscale, and is answered
		// here, not by the engine. This world trusts a page list 15 s, not ten
		// minutes, and every image read after that asks the source for the list
		// again, one call at a time an extension and none joined: the images
		// queued behind lists for minutes, and so did the next chapter's list.
		// All at one shape, taller than a guess: an arrival changes no box, and
		// what lands above the page being read is chapters and their pages.
		await page.route(/\/api\/entries\/\d+\/pages\/\d+/, async (route) => {
			const [, entry, n] = /\/api\/entries\/(\d+)\/pages\/(\d+)/.exec(route.request().url())!;
			if (image) return image(route, Number(entry), Number(n));
			await new Promise((r) => setTimeout(r, 300 + Math.random() * 1700));
			await answer(route, 720, 1600);
		});
		// Every chapter whose page list has been answered, in order.
		const listed: number[] = [];
		page.on('response', (r) => {
			const m = /^\/api\/entries\/(\d+)\/pages$/.exec(new URL(r.url()).pathname);
			if (m) listed.push(Number(m[1]));
		});
		// This world keeps a page list 15 s (`TSUNDOKU_ONLINE_KEEP_MS`,
		// tests/browse-setup.ts), and the lists read before these knobs have
		// three pages: the case before these reads this series, and a run of
		// one leaves list asks queued at the workstation that are answered
		// after its reset. Met, they made the chapter scrolled up into three
		// pages long, and the read of its last five could not fail.
		await page.waitForTimeout(16_000);
		const entryNow = () => Number(new URL(page.url()).pathname.split('/').pop());
		await page.goto(`/browse/${SOURCES.open.id}`);
		await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
		await page
			.locator('li.ch button.open', { has: page.locator('.num', { hasText: /^3$/ }) })
			.click();
		await expect(page.locator('.stage')).toBeVisible({ timeout: 30_000 });
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: /R→L ·/ }).click();
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
		await sheet.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(page.locator('.strip')).toBeVisible({ timeout: 30_000 });
		const third = entryNow();
		// A touch browser's way: a scroll set by hand is dropped while a finger
		// moves the strip. And every entry the address names, from now on.
		await page.evaluate(() => {
			const w = window as unknown as { moving: boolean; dropped: number; names: string[] };
			w.moving = false;
			w.dropped = 0;
			w.names = [location.pathname];
			const by = window.scrollBy.bind(window);
			window.scrollBy = ((...args: Parameters<typeof window.scrollBy>) => {
				if (w.moving) return void (w.dropped += 1);
				by(...args);
			}) as typeof window.scrollBy;
			const frame = () => {
				if (w.names.at(-1) !== location.pathname) w.names.push(location.pathname);
				requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
		});
		const setMoving = (on: boolean) =>
			page.evaluate((on) => ((window as unknown as { moving: boolean }).moving = on), on);
		const cdp = await page.context().newCDPSession(page);
		const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: y === undefined ? [] : [{ x: 400, y }]
			});
		/**
		 * A finger on the strip for [ms], moving it by [dy] each 50 ms, as the
		 * wheel's deltaY would (the finger goes the other way: up the screen
		 * to read down). Held still for [rest] ms halfway, and before it
		 * lifts, so the release flings nothing. It keeps to the screen's
		 * middle, clear of the controls (READING's close leaves them up, and
		 * a finger on the scrubber jumps the strip): one that would leave it
		 * lifts and comes down again. The strip moves, for the test's
		 * browser, from its touchStart to its touchEnd.
		 */
		const move = async (dy: number, ms: number, rest = 0) => {
			const from = dy > 0 ? 980 : 300;
			let y = from;
			await touch('touchStart', y);
			await setMoving(true);
			let rested = rest === 0;
			for (const start = Date.now(); Date.now() < start + ms;) {
				if (!rested && Date.now() >= start + ms / 2) {
					rested = true;
					await page.waitForTimeout(rest);
				}
				if (y - dy < 300 || y - dy > 980) {
					await setMoving(false);
					await touch('touchEnd');
					y = from;
					await touch('touchStart', y);
					await setMoving(true);
				}
				y -= dy;
				await touch('touchMove', y);
				await page.waitForTimeout(50);
			}
			await page.waitForTimeout(150);
			await setMoving(false);
			await touch('touchEnd');
		};
		const middle = () =>
			page.evaluate(() => {
				const el = document
					.elementsFromPoint(innerWidth / 2, innerHeight / 2)
					.map((e) => e.closest<HTMLElement>('[data-entry][data-index]'))
					.find(Boolean);
				return el ? { entry: Number(el.dataset.entry), index: Number(el.dataset.index) } : null;
			});
		const pagesOf = (entry: number) =>
			page.locator(`.strip [data-entry="${entry}"][data-index]`).count();
		/** Page slots on the strip above chapter [entry]'s first. */
		const pagesAbove = (entry: number) =>
			page.evaluate((entry) => {
				const ids = [...document.querySelectorAll<HTMLElement>('.strip [data-index]')].map((e) =>
					Number(e.dataset.entry)
				);
				return Math.max(0, ids.indexOf(entry));
			}, entry);
		/**
		 * Moves the strip by [dy] at a time until a page of another chapter
		 * than [from] is under the middle (a band is no chapter's), and names it.
		 * [tries] of a quarter second each: the reader opens a chapter where it
		 * was last read, so a case run again starts deeper in than its first run.
		 */
		const crossFrom = async (from: number, dy: number, tries: number) => {
			for (let i = 0; i < tries; i++) {
				const m = await middle();
				if (m && m.entry !== from) return m.entry;
				await move(dy, 250);
			}
			return from;
		};
		return { third, listed, entryNow, move, middle, pagesOf, pagesAbove, crossFrom };
	}

	/**
	 * c1158: a manhwa read online on a tablet over a slow link. The owner read
	 * ch. 57 to its end, crossed into 58, scrolled back up into 57 and, two
	 * seconds later, was at 57's first page; crossing into 58 again, the strip
	 * walked back to 57 and 56 by itself (the library's reading log). Arriving in
	 * 57 put 56 in above, a chapter of tall pages, and the scroll that keeps the
	 * place under such a change was lost: a touch browser can drop a scroll set
	 * by hand while a finger or a fling is moving the page. Here that browser is
	 * the test's, and the finger is a real one (CDP touch events): `scrollBy`
	 * does nothing from the finger's touchStart to its touchEnd. What lands
	 * above the page being read must wait until the strip is still.
	 */
	test('on a slow source, what lands above the page being read waits for a still strip, and nothing walks back', async ({
		page
	}) => {
		test.setTimeout(240_000);
		try {
			const { third, listed, entryNow, move, middle, pagesOf, pagesAbove, crossFrom } =
				await slowStrip(page);
			// The chapters either side on the strip, and still: the chapter above's
			// pages land only once its slow list has come, and nothing moves the
			// strip until then.
			await expect.poll(() => pagesAbove(third), { timeout: 60_000 }).toBeGreaterThan(0);
			expect(entryNow()).toBe(third);
			expect((await middle())?.entry).toBe(third);

			// Up into the second chapter: until its page is under the middle, then
			// the address follows (its data is asked of the slow source too).
			const second = await crossFrom(third, -60, 150);
			expect(second, 'crossed up into the chapter before').not.toBe(third);
			await expect.poll(entryNow, { timeout: 60_000 }).toBe(second);
			expect(await pagesOf(second), 'a chapter of the world’s tall pages').toBe(25);
			// Its data comes after the address, and with it the chapter above, on
			// a still strip: its band, and its page list asked.
			await expect(page.locator(`.strip [data-between$="-${second}"]`)).toHaveCount(1, {
				timeout: 60_000
			});
			// On moving, back and forth near its end, until that list has come: what
			// can happen while the strip moves is the answer, not its landing.
			const answered = () => listed.some((id) => id !== second && id !== third);
			expect(answered(), 'the chapter above’s list, not yet come').toBe(false);
			await move(-15, 1000);
			for (let k = 0; k < 150 && !answered(); k++) await move(k % 2 ? 15 : -15, 300);
			expect(answered(), 'the chapter above’s list came while the strip moved').toBe(true);
			// On moving a while after it, the finger once held still mid-way: the
			// landing waits for no finger and no scroll.
			await move(-15, 1000, 600);
			await move(15, 1000);
			expect(await pagesAbove(second), 'nothing landed above while the strip moved').toBe(0);
			// Still: it lands, and the place stays.
			await expect.poll(() => pagesAbove(second), { timeout: 30_000 }).toBeGreaterThan(0);
			await page.waitForTimeout(1000);
			const there = await middle();
			expect(there?.entry, 'still in the chapter scrolled up into').toBe(second);
			expect(there?.index ?? 0, 'near its end, not at its start').toBeGreaterThan(
				(await pagesOf(second)) - 5
			);

			// Down again, moving, across the band: forward only, and it stays.
			expect(await crossFrom(second, 120, 80), 'crossed down into the chapter after').toBe(third);
			await expect.poll(entryNow, { timeout: 60_000 }).toBe(third);
			await move(20, 4000);
			await page.waitForTimeout(4000);
			const names = await page.evaluate(() =>
				(window as unknown as { names: string[] }).names.map((p) => Number(p.split('/').pop()))
			);
			expect(names, `the address named ${names.join(' → ')}`).toEqual([third, second, third]);
			expect((await middle())?.entry).toBe(third);
		} finally {
			await resetEngine();
		}
	});

	/**
	 * The chapter scrolled up into comes with the one above it, and both wait
	 * while the strip moves: its landing above, and its page list, asked of the
	 * slow source as it is put in. Read on moving until that list has come, and
	 * the list answers before the chapter is on the strip at all. Its pages were
	 * then made at once into a strip without it, and lost: the chapter landed
	 * with none, and stayed a LOADING band, since nothing asks again until the
	 * next crossing. They wait with it now, and land with it.
	 */
	test('on a slow source, a chapter above whose page list comes while the strip moves lands with its pages once it is still', async ({
		page
	}) => {
		test.setTimeout(240_000);
		try {
			const { third, listed, entryNow, move, middle, pagesOf, pagesAbove, crossFrom } =
				await slowStrip(page);
			await expect.poll(() => pagesAbove(third), { timeout: 60_000 }).toBeGreaterThan(0);
			const second = await crossFrom(third, -60, 150);
			expect(second, 'crossed up into the chapter before').not.toBe(third);
			// On moving from the crossing, back and forth near its end, until the
			// chapter above's list has come: its data, its band and its list all
			// meet a moving strip.
			const answered = () => listed.some((id) => id !== second && id !== third);
			await move(-15, 1000);
			for (let k = 0; k < 150 && !answered(); k++) await move(k % 2 ? 15 : -15, 300);
			expect(answered(), 'the chapter above’s list came while the strip moved').toBe(true);
			expect(entryNow()).toBe(second);
			expect(await pagesOf(second), 'a chapter of the world’s tall pages').toBe(25);
			const band = page.locator(`.strip [data-between$="-${second}"]`);
			expect(await band.count(), 'nothing landed above while the strip moved').toBe(0);
			// Still: the chapter above lands, its pages with it, and the place stays.
			await expect.poll(() => pagesAbove(second), { timeout: 30_000 }).toBeGreaterThan(0);
			await expect(band).toHaveCount(1);
			await expect(band.locator('.go')).not.toHaveText(/LOADING/i);
			const there = await middle();
			expect(there?.entry, 'still in the chapter scrolled up into').toBe(second);
			expect(there?.index ?? 0, 'near its end, not at its start').toBeGreaterThan(
				(await pagesOf(second)) - 5
			);
		} finally {
			await resetEngine();
		}
	});

	/**
	 * A page above the one being read arrives another size while a finger
	 * moves the strip: its box, and every box still guessing (they wear the last
	 * shape any page arrived at), would grow, and shove the page being read
	 * further than the dropped scroll could put back. Here one page of the
	 * chapter above is held until then, and arrives far taller than any other.
	 * The boxes above keep their shape until the strip is still, and take it
	 * then in one keeping; the page being read stays under the middle.
	 */
	test('on a slow source, a page above the one being read that arrives another size while the strip moves takes it once the strip is still', async ({
		page
	}) => {
		test.setTimeout(240_000);
		// Every image at slowStrip's one shape, and sooner, but one: page 22 of
		// the first chapter asked for after the one opened, held for the moment
		// the case lets it go, and then 720 x 3600.
		let opened: number | null = null;
		let heldAsked = false;
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		const fulfil = async (route: import('@playwright/test').Route, entry: number, n: number) => {
			opened ??= entry;
			const held = n === 22 && entry !== opened && !heldAsked;
			if (held) {
				heldAsked = true;
				await gate;
			} else await new Promise((r) => setTimeout(r, 300 + Math.random() * 400));
			await answer(route, 720, held ? 3600 : 1600);
		};
		try {
			const { third, move, middle, pagesAbove, crossFrom } = await slowStrip(page, fulfil);
			await expect.poll(() => pagesAbove(third), { timeout: 60_000 }).toBeGreaterThan(0);
			// Up into the chapter above, past its last pages, so page 22 is asked
			// for, and back down: it is above the page being read.
			const second = await crossFrom(third, -60, 150);
			expect(second, 'crossed up into the chapter before').not.toBe(third);
			for (let k = 0; k < 60 && !heldAsked; k++) await move(-60, 250);
			expect(heldAsked, 'page 22 of the chapter above asked for').toBe(true);
			expect(await crossFrom(second, 60, 150), 'crossed back down').toBe(third);
			await page.waitForTimeout(1500);
			const read = await middle();
			expect(read?.entry).toBe(third);
			const top = () =>
				page
					.locator(`.strip [data-entry="${read!.entry}"][data-index="${read!.index}"]`)
					.evaluate((e) => e.getBoundingClientRect().top);
			const before = await top();
			// The finger back and forth, about where it began, and the held page
			// arriving while it moves: a dropped keeping is thousands of pixels.
			setTimeout(release, 1350);
			for (let k = 0; k < 10; k++) await move(k % 2 ? 15 : -15, 300);
			await page.waitForTimeout(1500);
			expect(
				Math.abs((await top()) - before),
				'the page being read stayed where it was on the screen'
			).toBeLessThan(200);
		} finally {
			release();
			await resetEngine();
		}
	});
});

/**
 * c1158, the owner's words: "the reader loads the next chapter while I scroll,
 * but after I pass the boundary I'm moved to the start with a reload, like
 * entering a new page". A chapter's page list read online is kept ten minutes
 * (15 s in this world, `TSUNDOKU_ONLINE_KEEP_MS`). They had read the chapter
 * before for longer than that, so crossing into the next one asked the source
 * again, and a crossing is a navigation: the reader waited by throwing itself
 * away for the waiting page, and a new reader opened the chapter at its start.
 */
test('crossing into a chapter whose page list went stale keeps the strip, and where it was', async ({
	page
}) => {
	test.setTimeout(240_000);
	await slowPageLists(3000);
	try {
		const entryNow = () => Number(new URL(page.url()).pathname.split('/').pop());
		await page.goto(`/browse/${SOURCES.open.id}`);
		await page.locator('.grid .tile', { hasText: 'Open Source 1-5' }).click();
		await page
			.locator('li.ch button.open', { has: page.locator('.num', { hasText: /^1$/ }) })
			.click();
		await expect(page.locator('.stage')).toBeVisible({ timeout: 30_000 });
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: /R→L ·/ }).click();
		const sheet = page.getByRole('dialog', { name: 'Reading settings' });
		await sheet.getByRole('radio', { name: 'VERTICAL' }).click();
		await sheet.getByRole('button', { name: 'Close', exact: true }).click();
		await expect(page.locator('.strip')).toBeVisible({ timeout: 30_000 });
		const first = entryNow();
		// The strip as it is, the waiting page if it ever shows, and every entry named.
		await page.evaluate(() => {
			const w = window as unknown as {
				strip: Element | null;
				lost: number;
				waited: number;
				names: string[];
			};
			w.strip = document.querySelector('.strip');
			w.lost = 0;
			w.waited = 0;
			w.names = [location.pathname];
			const frame = () => {
				if (document.querySelector('.strip') !== w.strip) w.lost += 1;
				if (document.querySelector('.inter[role="status"]')) w.waited += 1;
				if (w.names.at(-1) !== location.pathname) w.names.push(location.pathname);
				requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
		});
		// Read on past the time the next chapter's list is kept.
		await page.waitForTimeout(17_000);
		// Down, across the band, into the second chapter: from its last page,
		// however long an earlier spec of this world left the chapter.
		await page
			.locator(`.strip [data-entry="${first}"][data-index]`)
			.last()
			.evaluate((el) => el.scrollIntoView({ block: 'start' }));
		await page.waitForTimeout(500);
		for (let i = 0; i < 120 && entryNow() === first; i++) {
			await page.mouse.wheel(0, 120);
			await page.waitForTimeout(60);
		}
		const second = entryNow();
		expect(second, 'crossed into the next chapter').not.toBe(first);
		// Its list comes from the source again, three seconds: nothing moves meanwhile.
		await page.waitForTimeout(6000);
		const seen = await page.evaluate(() => {
			const w = window as unknown as { lost: number; waited: number; names: string[] };
			return {
				lost: w.lost,
				waited: w.waited,
				names: w.names.map((p) => Number(p.split('/').pop()))
			};
		});
		expect(seen.waited, 'the waiting page took the screen').toBe(0);
		expect(seen.lost, 'the strip was thrown away and drawn again').toBe(0);
		expect(seen.names).toEqual([first, second]);
		const at = await page.evaluate(() => {
			const el = document
				.elementsFromPoint(innerWidth / 2, innerHeight / 2)
				.map((e) => e.closest<HTMLElement>('[data-entry][data-index]'))
				.find(Boolean);
			return el ? { entry: Number(el.dataset.entry), index: Number(el.dataset.index) } : null;
		});
		expect(at?.entry).toBe(second);
	} finally {
		await resetEngine();
	}
});
