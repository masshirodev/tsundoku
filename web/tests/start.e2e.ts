/**
 * Opening the web edition (doc/WEB-EDITION.md, "Starting, and when it
 * cannot"; handoff `web-edition-start`): the starting screen the shell paints
 * from the first byte, its header rule filling as each step really finishes,
 * a first visit's FIRST VISIT carried over its reload, the could-not-start
 * screen for each failure a test can force, and the refusal a takeover
 * answers a lost write with.
 *
 * Every test is a first visit in a fresh context. Failures are forced with
 * init scripts, which run in the page before its own scripts: taking a part
 * away from `navigator`, or putting a stand-in in place of the server worker
 * that says what a real one would have said when it failed.
 *
 * Shelf names are invented.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/** One moment of the starting screen, as the page logged it. */
type Moment = {
	load: number;
	origin: number;
	t: number;
	boot: string | undefined;
	step: string | undefined;
	first: boolean;
	revealed: boolean;
	failed: string | undefined;
	left: string;
	right: string;
	fill: string;
	mark: [number, number] | null;
	/** Tsumiko is drawn (her block's computed display is not `none`). */
	she: boolean;
};

/**
 * Logs the starting screen at the first parse of every load and at each
 * change of its step, into sessionStorage, which the tab keeps over the first
 * visit's reload. A moment is read where the screen is, never guessed.
 */
async function logTheStart(context: BrowserContext) {
	await context.addInitScript(() => {
		const loads = Number(sessionStorage.getItem('test.loads') ?? '0') + 1;
		sessionStorage.setItem('test.loads', String(loads));
		const log = () => {
			const s = document.getElementById('web-start');
			if (!s) return;
			const text = (sel: string) => s.querySelector(sel)?.textContent ?? '';
			const latin = [...s.querySelectorAll('.ws-latin')].find(
				(e) => e.getBoundingClientRect().width > 0
			);
			const r = latin?.getBoundingClientRect();
			const she = s.querySelector('.ws-she');
			const all = JSON.parse(sessionStorage.getItem('test.start') ?? '[]');
			all.push({
				load: loads,
				origin: performance.timeOrigin,
				t: Date.now(),
				boot: document.documentElement.dataset.webBoot,
				step: s.dataset.step,
				first: s.hasAttribute('data-first'),
				revealed: s.hasAttribute('data-revealed'),
				failed: s.dataset.failed,
				left: text('.ws-label-left'),
				right: text('.ws-label-right'),
				fill: (s.querySelector('.ws-fill') as HTMLElement | null)?.style.width ?? '',
				mark: r ? [Math.round(r.x), Math.round(r.y)] : null,
				she: !!she && getComputedStyle(she).display !== 'none'
			});
			sessionStorage.setItem('test.start', JSON.stringify(all));
		};
		document.addEventListener('DOMContentLoaded', () => {
			log();
			const s = document.getElementById('web-start');
			if (s)
				new MutationObserver(log).observe(s, {
					attributes: true,
					attributeFilter: ['data-step', 'data-revealed', 'data-failed']
				});
		});
	});
}

const moments = (page: Page): Promise<Moment[]> =>
	page.evaluate(() => JSON.parse(sessionStorage.getItem('test.start') ?? '[]'));

/** The app has opened in place: it drew, and the starting screen is gone. */
async function opened(page: Page) {
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 30_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 30_000 });
	await expect(page.locator('#web-start')).toHaveCount(0);
}

/** Where the app's own wordmark is, the one on screen. */
const appMark = (page: Page) =>
	page.evaluate(() => {
		const latin = [...document.querySelectorAll('.wordmark .latin')].find(
			(e) => e.getBoundingClientRect().width > 0
		);
		const r = latin!.getBoundingClientRect();
		return [Math.round(r.x), Math.round(r.y)];
	});

/**
 * Puts a stand-in in place of the server worker, which posts `messages` as
 * the real one would. Everything else the page starts is the real thing.
 */
async function standInServer(context: BrowserContext, messages: object[]) {
	await context.addInitScript((posted) => {
		const Real = window.Worker;
		window.Worker = class extends Real {
			constructor(url: string | URL, options?: WorkerOptions) {
				const stand = String(url).endsWith('/server/worker.js')
					? URL.createObjectURL(
							new Blob([`for (const m of ${JSON.stringify(posted)}) self.postMessage(m);`], {
								type: 'text/javascript'
							})
						)
					: url;
				super(stand, options);
			}
		};
	}, messages);
}

const failure = (page: Page) => page.locator('#web-start .ws-fail');

/** Tsumiko's one line on screen. Read through her block: her unknown line says
 * "Try again", like the could-not-start screen's own button. */
const she = (page: Page) => page.locator('#web-start .ws-she .ws-she-line:visible');

test('a first visit says so at once, fills the rule step by step, and carries on over its reload', async ({
	context,
	page
}) => {
	await logTheStart(context);
	await page.goto('/');
	await opened(page);
	const log = await moments(page);

	// The first paint is already the first visit's, before any step.
	expect(log[0]).toMatchObject({
		load: 1,
		first: true,
		revealed: false,
		left: '00 — FIRST VISIT',
		right: 'GETTING READY'
	});
	expect(log[0].fill).toBe('0%');

	// The rule fills a quarter per step, each reached in turn and never undone.
	const steps = log.map((m) => Number(m.step));
	expect(steps).toEqual([...steps].sort((a, b) => a - b));
	for (const s of [1, 2, 3, 4]) expect(steps).toContain(s);
	for (const m of log) expect(m.fill).toBe(`${Number(m.step) * 25}%`);

	// At most one reload (none when the service worker claims the tab before
	// boot.js looks), and the page after it carries the same picture on.
	expect([...new Set(log.map((m) => m.load))]).toEqual(
		log.some((m) => m.load === 2) ? [1, 2] : [1]
	);
	const second = log.filter((m) => m.load === 2);
	if (second.length > 0) {
		expect(second[0]).toMatchObject({ first: true, left: '00 — FIRST VISIT' });
		expect(Number(second[0].step)).toBeGreaterThanOrEqual(1);
		expect(second[0].fill).not.toBe('0%');
	}

	// What this is, and the four steps, only after 1.5 s, and from then on.
	const origin = log[0].origin;
	const shown = log.findIndex((m) => m.revealed);
	expect(shown).toBeGreaterThan(-1);
	for (const m of log.slice(shown)) expect(m.revealed).toBe(true);
	for (const m of log.filter((m) => m.revealed)) expect(m.t - origin).toBeGreaterThanOrEqual(1500);
	expect(log[log.length - 1].right).toMatch(/^4 OF 4 · /);
	// Tsumiko comes with the reveal, never before it, and stays from then on.
	for (const m of log.slice(0, shown)) expect(m.she).toBe(false);
	for (const m of log.slice(shown)) expect(m.she).toBe(true);

	// The app opens in place on GET STARTED: its wordmark where the screen's was.
	await expect(page.getByText('GET STARTED').first()).toBeVisible();
	expect(log[log.length - 1].mark).toEqual(await appMark(page));
});

test('a reload during a first visit carries the same picture on: the step reached, the steps shown', async ({
	context,
	page
}) => {
	// A server that loads and never opens the library holds the start at
	// step 2, so the reload lands at a known place (a first visit's own
	// reload, when there is one, comes right after step 1).
	await standInServer(context, [{ type: 'tsundoku-step', step: 'server' }]);
	await logTheStart(context);
	await page.goto('/');
	const screen = page.locator('#web-start');
	await expect(screen).toHaveAttribute('data-revealed', '', { timeout: 30_000 });
	await expect(screen).toHaveAttribute('data-step', '2');
	await page.reload();
	await expect(screen).toHaveAttribute('data-step', '2');
	// The last load is the test's own reload (a first visit may have had one before it).
	const log = await moments(page);
	const after = log.filter((m) => m.load === log[log.length - 1].load);
	// The very first paint after the reload is already where the start was.
	expect(after[0]).toMatchObject({
		first: true,
		revealed: true,
		step: '2',
		fill: '50%',
		left: '00 — FIRST VISIT',
		right: '3 OF 4 · OPENING THE LIBRARY'
	});
});

test('a later visit says only STARTING · OPENING THE LIBRARY', async ({ context, page }) => {
	await page.goto('/');
	await opened(page);
	await logTheStart(context);
	await page.reload();
	await opened(page);
	const later = await moments(page);
	expect(later.length).toBeGreaterThan(0);
	for (const m of later)
		expect(m).toMatchObject({
			first: false,
			revealed: false,
			left: '00 — STARTING',
			right: 'OPENING THE LIBRARY'
		});
	expect(later[later.length - 1].step).toBe('4');
	// Nor is Tsumiko: a face seen for a second would read as a flicker.
	for (const m of later) expect(m.she).toBe(false);
});

test.describe('on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('the screen has the library’s bar, and the app opens without moving it', async ({
		context,
		page
	}) => {
		await logTheStart(context);
		await page.goto('/');
		await opened(page);
		const log = await moments(page);
		expect(log[log.length - 1].mark).toEqual(await appMark(page));
		expect(await appMark(page)).toEqual([16, 21]);
	});
});

test('the screen is the handoff’s, measured: the frame, the line, the steps', async ({
	context,
	page
}) => {
	// A server that loads and then never opens the library: the start stops
	// at step 2, and the first visit's steps stay up to be measured.
	await standInServer(context, [{ type: 'tsundoku-step', step: 'server' }]);
	await page.goto('/');
	const screen = page.locator('#web-start');
	await expect(screen).toHaveAttribute('data-revealed', '', { timeout: 30_000 });
	await expect(screen).toHaveAttribute('data-step', '2');
	await expect(screen.locator('.ws-label-right')).toHaveText('3 OF 4 · OPENING THE LIBRARY');

	// These are hand-set in the handoff and on no ladder (doc/design/README.md,
	// "Space and shape"): pinned so a tidy-up cannot round them onto one. Read
	// from the handoff by design-tools (extract-spec, gen-conformance), and
	// written here by hand: a generated spec only opens a URL, and this screen
	// is up only while a start is held.
	const got = await page.evaluate(() => {
		const q = (sel: string) => document.querySelector(`#web-start ${sel}`) as HTMLElement;
		const cs = (sel: string) => getComputedStyle(q(sel));
		const box = (sel: string) => q(sel).getBoundingClientRect();
		return {
			side: box('.ws-side').width,
			sideMark: [box('.ws-side-mark').height, cs('.ws-side-mark').paddingLeft],
			bar: [box('.ws-bar').left, box('.ws-bar').height],
			rule: [box('.ws-rule').height, cs('.ws-rule').bottom],
			fill: box('.ws-fill').width / box('.ws-rule').width,
			label: [cs('.ws-label').paddingTop, cs('.ws-label').paddingBottom, cs('.ws-label').fontSize],
			body: [
				cs('.ws-body').flexDirection,
				cs('.ws-body').alignItems,
				cs('.ws-body').columnGap,
				cs('.ws-body').paddingTop,
				cs('.ws-body').paddingLeft
			],
			text: [cs('.ws-text').paddingTop, cs('.ws-text').paddingBottom, cs('.ws-text').rowGap],
			prose: [cs('.ws-prose-in').maxWidth, cs('.ws-prose-in').rowGap],
			h1: [cs('.ws-body h1').fontSize, cs('.ws-body h1').fontWeight, cs('.ws-body h1').lineHeight],
			p: [cs('.ws-body p').fontSize, cs('.ws-body p').lineHeight],
			steps: box('.ws-steps').width,
			row: box('.ws-step').height,
			num: box('.ws-num').width,
			numBox: [box('.ws-box').width, box('.ws-box').height],
			stepLabel: [cs('.ws-step-label').fontSize, cs('.ws-step-label').letterSpacing],
			status: [cs('.ws-status').paddingLeft, cs('.ws-status').fontSize]
		};
	});
	expect(got).toEqual({
		side: 248,
		sideMark: [64, '24px'],
		bar: [248, 64],
		rule: [2, '-1px'],
		fill: 0.5,
		label: ['24px', '12px', '13px'],
		// The handoff's desktop board pads 32px; the library's --pad is 24px
		// (doc/WEB-EDITION.md, "Where it departs from the handoff").
		body: ['row', 'flex-start', '56px', '12px', '24px'],
		text: ['10px', '10px', '4px'],
		prose: ['560px', '12px'],
		h1: ['22px', '500', '27.5px'],
		p: ['17px', '25.5px'],
		steps: 440,
		row: 60,
		num: 64,
		numBox: [32, 32],
		stepLabel: ['14px', '0.56px'],
		status: ['18px', '12px']
	});
	// The step under way and the ones done, in the system's colours.
	const marks = await screen
		.locator('.ws-step')
		.evaluateAll((rows) =>
			rows.map(
				(r) => `${(r as HTMLElement).dataset.state}:${r.querySelector('.ws-status')?.textContent}`
			)
		);
	expect(marks).toEqual(['done:DONE', 'done:DONE', 'now:NOW', 'todo:']);
});

/** Holds a first visit at step 2, revealed: a server that loads and never opens the library. */
async function holdRevealed(context: BrowserContext, page: Page) {
	await standInServer(context, [{ type: 'tsundoku-step', step: 'server' }]);
	await page.goto('/');
	const screen = page.locator('#web-start');
	await expect(screen).toHaveAttribute('data-revealed', '', { timeout: 30_000 });
	await expect(screen).toHaveAttribute('data-step', '2');
	return screen;
}

/** Tsumiko's faces and lines drawn now: every `<g>` and line whose computed display is not `none`. */
const drawnNow = (page: Page) =>
	page.evaluate(() => {
		const shown = (e: Element) => getComputedStyle(e).display !== 'none';
		const s = document.getElementById('web-start')!;
		return {
			faces: [...s.querySelectorAll('.tk > g')].filter(shown).map((g) => g.getAttribute('class')),
			lines: [...s.querySelectorAll('.ws-she-line')]
				.filter(shown)
				.map((l) => (l as HTMLElement).dataset.for)
		};
	});

/** Tsumiko's colours as drawn: her face lines' alias, her ribbon's fill, and
 * `--accent` resolved as a fill in the same place, so the two compare alike. */
const tsumikoColours = (page: Page) =>
	page.evaluate(() => {
		const tk = document.querySelector('#web-start .tk')!;
		const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		probe.style.fill = 'var(--accent)';
		tk.append(probe);
		const accent = getComputedStyle(probe).fill;
		probe.remove();
		return {
			face: getComputedStyle(tk).getPropertyValue('--tk-face').trim(),
			accent,
			ribbon: getComputedStyle(tk.querySelector('.q')!).fill
		};
	});

test.describe('Tsumiko', () => {
	test('shows one face and one line for each step and each failure', async ({ context, page }) => {
		const screen = await holdRevealed(context, page);
		await expect(screen.locator('.ws-she')).toBeVisible();
		// Nothing redraws over these attributes: the stand-in posts nothing more,
		// and the reveal has already fired.
		const set = (name: string, value: string) =>
			screen.evaluate((s, [n, v]) => s.setAttribute(n, v), [name, value]);
		const byStep = ['wait', 'wait', 'peek', 'peek', 'pleased'];
		for (const [step, face] of byStep.entries()) {
			await set('data-step', String(step));
			expect(await drawnNow(page), `step ${step}`).toEqual({
				faces: [`tk-${face}`],
				lines: [face]
			});
		}
		// A failure after the reveal shows its own face, whatever the step.
		const byFailure = { private: 'fluster', storage: 'cross', old: 'weary', unknown: 'sorry' };
		for (const step of ['0', '2', '4']) {
			await set('data-step', step);
			for (const [kind, face] of Object.entries(byFailure)) {
				await set('data-failed', kind);
				expect(await drawnNow(page), `${kind} at step ${step}`).toEqual({
					faces: [`tk-${face}`],
					lines: [kind]
				});
			}
			await screen.evaluate((s) => s.removeAttribute('data-failed'));
		}
	});

	for (const [theme, other] of [
		['dark', 'light'],
		['light', 'dark']
	] as const)
		test(`is drawn in the ${theme} theme, her ribbon lit only when the library opens`, async ({
			context,
			page
		}) => {
			// The theme the shell's first script reads, as the app keeps it (JSON).
			if (theme === 'light')
				await context.addInitScript(() => localStorage.setItem('tsundoku.theme', '"light"'));
			const screen = await holdRevealed(context, page);
			if (theme === 'light')
				await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
			else await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');
			const at = await tsumikoColours(page);
			expect(at.ribbon).not.toBe(at.accent);
			await screen.evaluate((s) => s.setAttribute('data-step', '4'));
			const lit = await tsumikoColours(page);
			expect(lit.ribbon).toBe(lit.accent);
			// The other theme on the same screen: her face is drawn in its colours.
			await page.evaluate((t) => (document.documentElement.dataset.theme = t), other);
			const flipped = await tsumikoColours(page);
			expect(flipped.face).not.toBe(at.face);
			expect(flipped.accent).not.toBe(lit.accent);
			expect(flipped.ribbon).toBe(flipped.accent);
		});
});

test('Tsumiko ships once, in the shell, and not again in boot.js', async ({ page }) => {
	// boot.js imports start.js's rules only; her markup and CSS are the shell's.
	const shell = await (await page.request.get('/index.html')).text();
	const boot = await (await page.request.get('/boot.js')).text();
	expect(shell).toContain('<div class="ws-she">');
	expect(shell).toContain('.tk{display:block');
	// The bundle is the real one: it does carry the rules it imported.
	expect(boot).toContain('tsundoku-step');
	expect(boot).toContain('ws-label-right');
	for (const part of ['ws-she', 'tk-wait', '.tk{', 'TSUMIKO']) expect(boot).not.toContain(part);
});

test.describe('Tsumiko, under 520px tall', () => {
	test.use({ viewport: { width: 844, height: 390 } });

	test('is not drawn, and the four steps are', async ({ context, page }) => {
		const screen = await holdRevealed(context, page);
		await expect(screen.locator('.ws-steps')).toBeVisible();
		await expect(screen.locator('.ws-step')).toHaveCount(4);
		for (const row of await screen.locator('.ws-step').all()) await expect(row).toBeVisible();
		// The fold: all four rows on screen, not only drawn.
		await expect(screen.locator('.ws-step').last()).toBeInViewport({ ratio: 1 });
		await expect(screen.locator('.ws-she')).toBeHidden();
	});

	test('is not drawn on a could-not-start screen either', async ({ context, page }) => {
		await context.addInitScript(() => {
			StorageManager.prototype.getDirectory = () =>
				Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
		});
		await page.goto('/');
		await expect(page.locator('#web-start')).toHaveAttribute('data-failed', 'storage');
		await expect(failure(page)).toContainText('SITE DATA BLOCKED');
		await expect(page.locator('#web-start .ws-she')).toBeHidden();
	});
});

test.describe('could not start', () => {
	test('without service workers: Firefox’s private window, a browser too old elsewhere', async ({
		context,
		page,
		browserName
	}) => {
		await context.addInitScript(() =>
			Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined })
		);
		await page.goto('/');
		await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'failed');
		const label = page.locator('#web-start .ws-label');
		await expect(label).toContainText('00 — COULD NOT START');
		if (browserName === 'firefox') {
			await expect(label).toContainText('PRIVATE WINDOW');
			await expect(failure(page).locator('h1')).toHaveText(
				'A private window can’t keep a library.'
			);
			await expect(failure(page)).toContainText('FIREFOX · PRIVATE WINDOW · NO SERVICE WORKERS');
			await expect(failure(page).getByRole('button', { name: 'Copy the address' })).toBeVisible();
			await expect(she(page)).toHaveText(
				'A private window? Everything I keep would be thrown out.'
			);
		} else {
			await expect(label).toContainText('BROWSER TOO OLD');
			await expect(failure(page)).toContainText('MISSING · SERVICE WORKERS');
			await expect(she(page)).toHaveText('This browser is older than half my stack.');
		}
		// Under the same bar, with no rule: nothing is under way.
		await expect(page.locator('#web-start .ws-bar')).toBeVisible();
		await expect(page.locator('#web-start .ws-rule')).toBeHidden();
	});

	test('a plain-http address says so, not a private window or a browser too old, and Tsumiko is not drawn', async ({
		baseURL,
		browserName,
		playwright
	}) => {
		// A made-up name on loopback is no secure context, as any plain-http
		// address but localhost is: the browser withholds service workers, Web
		// Locks and its storage, which read as a private window in Firefox and a
		// browser too old elsewhere until the context was looked at. A browser
		// launched here takes none of the project's options, so Firefox's storage
		// prompt is answered again (playwright.web.config.ts).
		const host = `plain.tsundoku.test:${new URL(baseURL!).port}`;
		const name = host.split(':')[0];
		const browser =
			browserName === 'firefox'
				? await playwright.firefox.launch({
						firefoxUserPrefs: {
							'dom.storageManager.prompt.testing': true,
							'dom.storageManager.prompt.testing.allow': true,
							'network.dns.localDomains': name,
							'network.proxy.type': 0
						}
					})
				: await playwright.chromium.launch({
						args: [`--host-resolver-rules=MAP ${name} 127.0.0.1`, '--no-proxy-server']
					});
		try {
			const page = await browser.newPage({
				baseURL: `http://${host}`,
				viewport: { width: 1440, height: 900 }
			});
			await page.goto('/');
			expect(await page.evaluate(() => isSecureContext)).toBe(false);
			await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'failed', {
				timeout: 30_000
			});
			await expect(page.locator('#web-start')).toHaveAttribute('data-failed', 'insecure');
			const label = page.locator('#web-start .ws-label');
			await expect(label).toContainText('00 — COULD NOT START');
			await expect(label).toContainText('PLAIN HTTP');
			await expect(failure(page).locator('h1')).toHaveText('tsundoku needs a secure address.');
			await expect(failure(page).locator('p')).toContainText(
				`${host} is plain http. Open https://${host}, or localhost on that computer.`
			);
			await expect(failure(page)).toContainText('PLAIN HTTP · NOT A SECURE ADDRESS');
			await expect(failure(page)).not.toContainText(/PRIVATE WINDOW|MISSING/);
			await expect(failure(page).getByRole('button', { name: 'Copy the address' })).toBeVisible();
			await expect(failure(page).getByRole('link', { name: 'How to reach it →' })).toHaveAttribute(
				'href',
				/WEB-EDITION\.md#a-plain-http-address$/
			);
			// She has no face or line for it yet: not drawn, rather than an empty frame.
			await expect(page.locator('#web-start .ws-she')).toBeHidden();
		} finally {
			await browser.close();
		}
	});

	test('a browser too old names what is missing', async ({ context, page }) => {
		await context.addInitScript(() =>
			Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined })
		);
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('BROWSER TOO OLD');
		await expect(failure(page).locator('h1')).toHaveText('This browser is too old for tsundoku.');
		await expect(failure(page)).toContainText('MISSING · WEB LOCKS');
		await expect(she(page)).toHaveText('This browser is older than half my stack.');
		await expect(failure(page).getByRole('link', { name: 'What it needs →' })).toHaveAttribute(
			'href',
			/WEB-EDITION\.md#a-browser-too-old$/
		);
	});

	test('a browser too old, as the server worker finds it', async ({ context, page }) => {
		await standInServer(context, [
			{ type: 'tsundoku-step', step: 'server' },
			{
				type: 'tsundoku-failed',
				error: 'Error: missing: SYNCHRONOUS FILE ACCESS',
				name: 'Error',
				missing: ['SYNCHRONOUS FILE ACCESS']
			}
		]);
		await page.goto('/');
		await expect(failure(page)).toContainText('MISSING · SYNCHRONOUS FILE ACCESS', {
			timeout: 30_000
		});
		await expect(she(page)).toHaveText('This browser is older than half my stack.');
	});

	test('storage turned off, as the page finds it, and TRY AGAIN starts again', async ({
		context,
		page
	}) => {
		await context.addInitScript(() => {
			StorageManager.prototype.getDirectory = () =>
				Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
		});
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('STORAGE TURNED OFF');
		await expect(failure(page).locator('h1')).toHaveText(
			/^This browser isn’t letting localhost:\d+ keep anything\.$/
		);
		await expect(failure(page)).toContainText('SITE DATA BLOCKED');
		await expect(she(page)).toHaveText('No storage, no shelves. Take it up with your browser.');
		const again = page.waitForEvent('load');
		await failure(page).getByRole('button', { name: 'Try again' }).click();
		await again;
		await expect(page.locator('#web-start .ws-label')).toContainText('STORAGE TURNED OFF');
	});

	test('storage turned off, as SQLite’s pool in the server worker finds it', async ({
		context,
		page
	}) => {
		await standInServer(context, [
			{ type: 'tsundoku-step', step: 'server' },
			{
				type: 'tsundoku-failed',
				error: 'SecurityError: Security error when calling GetDirectory',
				name: 'SecurityError',
				missing: []
			}
		]);
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('STORAGE TURNED OFF', {
			timeout: 30_000
		});
		await expect(she(page)).toHaveText('No storage, no shelves. Take it up with your browser.');
	});

	/**
	 * The shell's guard (src/app.html): a page whose own module fails to load
	 * reloads once, but the web edition's shell starts itself and shows this
	 * screen instead, so the guard stays out of its way while the boot's
	 * script is on the page.
	 */
	test('the client’s start missing before the hand-over: could not start, and no reload', async ({
		context,
		page
	}) => {
		await context.addInitScript(() => {
			const loads = Number(sessionStorage.getItem('test.documents') ?? '0') + 1;
			sessionStorage.setItem('test.documents', String(loads));
		});
		// The shell names a start file the server does not have, as one kept
		// from an older build would. Not by routing: in Firefox the service
		// worker answers the page out of the route's sight. The boot calls it
		// at the hand-over, on the controlled page after the first visit's
		// own reload.
		await context.addInitScript(() => {
			let start: (() => unknown) | undefined;
			Object.defineProperty(window, '__tsundokuStart', {
				configurable: true,
				get: () => start,
				set: () => {
					start = () =>
						import(/* @vite-ignore */ `${location.origin}/_app/immutable/entry/start.gone.js`);
				}
			});
		});
		await page.goto('/', { waitUntil: 'commit' });
		await expect(page.locator('#web-start .ws-label')).toContainText('COULD NOT START', {
			timeout: 30_000
		});
		await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'failed');
		// A reload begun by the guard would have loaded a document by now.
		await page.waitForTimeout(2_000);
		await expect(page.locator('#web-start .ws-label')).toContainText('COULD NOT START');
		// The boot's own reload, and nothing after it.
		expect(await page.evaluate(() => sessionStorage.getItem('test.documents'))).toBe('2');
	});

	test('anything else shows what it said, selectable and copied whole', async ({
		context,
		page,
		browserName
	}) => {
		if (browserName === 'chromium')
			await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await standInServer(context, [
			{ type: 'tsundoku-step', step: 'server' },
			{ type: 'tsundoku-failed', error: 'Error: an invented failure', name: 'Error', missing: [] }
		]);
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('UNKNOWN', {
			timeout: 30_000
		});
		await expect(failure(page).locator('h1')).toHaveText('tsundoku couldn’t start.');
		const report = failure(page).locator('pre');
		await expect(report).toContainText('At: starting the server');
		await expect(report).toContainText('Error: an invented failure');
		await expect(report).not.toContainText('Error: Error:');
		await expect(report).toContainText(browserName === 'firefox' ? /Firefox \d+/ : /Chrome \d+/);
		expect(await report.evaluate((e) => getComputedStyle(e).userSelect)).not.toBe('none');
		await expect(failure(page)).toContainText('NOTHING IN THE LIBRARY WAS CHANGED');
		await expect(she(page)).toHaveText('That wasn’t supposed to happen. Try again. Please.');
		await failure(page).getByRole('button', { name: 'COPY' }).click();
		await expect(failure(page).getByRole('button', { name: 'COPIED' })).toBeVisible();
		if (browserName === 'chromium')
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
				await report.textContent()
			);
	});

	test('COPY copies where the browser has no clipboard, as on a plain-http address', async ({
		context,
		page
	}) => {
		// A plain-http address that is not localhost is no secure context, and
		// there `navigator.clipboard` is undefined; localhost is one, so the
		// clipboard is taken away here. The hidden text area's `execCommand`
		// copy is recorded and answered as a browser does.
		await context.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'clipboard', {
				get: () => undefined,
				configurable: true
			});
			const copied: string[] = [];
			(window as unknown as { copied: string[] }).copied = copied;
			const exec = document.execCommand.bind(document);
			document.execCommand = (command: string, ...rest: unknown[]) => {
				if (command !== 'copy') return exec(command, ...(rest as [boolean, string]));
				// copyText's area: the last one appended to the body, there while it copies.
				const areas = document.querySelectorAll('body > textarea');
				copied.push(areas[areas.length - 1]?.value ?? '');
				return true;
			};
		});
		await standInServer(context, [
			{ type: 'tsundoku-step', step: 'server' },
			{ type: 'tsundoku-failed', error: 'Error: an invented failure', name: 'Error', missing: [] }
		]);
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('UNKNOWN', {
			timeout: 30_000
		});
		expect(await page.evaluate(() => navigator.clipboard)).toBeUndefined();
		const report = failure(page).locator('pre');
		await expect(report).toContainText('Error: an invented failure');
		await failure(page).getByRole('button', { name: 'COPY' }).click();
		await expect(failure(page).getByRole('button', { name: 'COPIED' })).toBeVisible();
		expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([
			await report.textContent()
		]);
	});

	test('COPY the browser refuses does not say COPIED', async ({ context, page }) => {
		// As the case above, but `execCommand('copy')` answers false, as a
		// browser does when it copied nothing: COPY must not claim it did.
		await context.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'clipboard', {
				get: () => undefined,
				configurable: true
			});
			const tried: string[] = [];
			(window as unknown as { tried: string[] }).tried = tried;
			const exec = document.execCommand.bind(document);
			document.execCommand = (command: string, ...rest: unknown[]) => {
				if (command !== 'copy') return exec(command, ...(rest as [boolean, string]));
				const areas = document.querySelectorAll('body > textarea');
				tried.push(areas[areas.length - 1]?.value ?? '');
				return false;
			};
		});
		await standInServer(context, [
			{ type: 'tsundoku-step', step: 'server' },
			{ type: 'tsundoku-failed', error: 'Error: an invented failure', name: 'Error', missing: [] }
		]);
		await page.goto('/');
		await expect(page.locator('#web-start .ws-label')).toContainText('UNKNOWN', {
			timeout: 30_000
		});
		const report = failure(page).locator('pre');
		await expect(report).toContainText('Error: an invented failure');
		// The button by its place, not its word, which is what is read below.
		const copy = failure(page).locator('.ws-copy');
		await expect(copy).toHaveText('COPY');
		await copy.click();
		const tried = () => page.evaluate(() => (window as unknown as { tried: string[] }).tried);
		await expect.poll(tried).toHaveLength(1);
		expect((await tried())[0]).toBe(await report.textContent());
		// COPIED would be set once the copy's promise settles: let it settle
		// before reading, or this passes before it could fail.
		await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
		expect(await copy.textContent()).toBe('COPY');
		await expect(failure(page).getByRole('button', { name: 'COPIED' })).toHaveCount(0);
	});
});

test('a write the closing tab took is refused in the system’s band, and TRY AGAIN reaches the new server', async ({
	context
}) => {
	const first = await context.newPage();
	await first.goto('/');
	await opened(first);
	const second = await context.newPage();
	await second.goto('/');
	await opened(second);

	// The first tab leads; from now on it takes requests and never answers,
	// as a tab closing with one in hand does. It notes the write reaching it.
	await first.evaluate(() => {
		navigator.serviceWorker.onmessage = ({ data }) => {
			if (data?.type === 'tsundoku-request' && String(data.url).includes('?/newShelf'))
				document.documentElement.dataset.held = '';
		};
	});
	await second.getByRole('link', { name: '+ NEW SHELF' }).click();
	const field = second.getByRole('textbox', { name: 'New shelf name' });
	await field.fill('Sent As It Closed');
	await field.press('Enter');
	// Closed with the write in hand, not before it arrived: a write that
	// reaches no tab simply waits for the next leader, and is not lost.
	await expect(first.locator('html')).toHaveAttribute('data-held', '');
	await first.close();

	const band = second.getByRole('status').filter({ hasText: 'NOTHING CHANGED · NEW SHELF' });
	await expect(band).toBeVisible({ timeout: 30_000 });
	await expect(band).toContainText(
		'THE TAB RUNNING TSUNDOKU CLOSED AS IT WAS SENT · THIS TAB RUNS IT NOW'
	);
	await expect(band.getByRole('button', { name: 'Dismiss this band' })).toBeVisible();
	// Nothing was written.
	await expect(second.getByRole('link', { name: /Sent As It Closed/i })).toHaveCount(0);

	await band.getByRole('button', { name: 'TRY AGAIN' }).click();
	// The shelf, not the address: the library's GET STARTED poll
	// (invalidate every 5 s) can land during the redirect to the new shelf
	// and take the page back to the address it is on, under a loaded box.
	await expect(second.getByRole('link', { name: /Sent As It Closed/i }).first()).toBeVisible({
		timeout: 30_000
	});
	await expect(band).toHaveCount(0);
});
