/**
 * The web edition's first screen in the reader's language (doc/I18N.md,
 * "Which language a device reads"; doc/WEB-EDITION.md, "Testing"): GET
 * STARTED's open step, its folder and cloud ways and the sidebar are drawn in
 * one locale. The words the in-tab server makes (a part's head, a step's
 * meta) and the words the client makes (every component's `m.*`) must come
 * from the same decision, though the shell is built once, in English, for
 * every reader. Run in Chromium and Firefox (playwright.web.config.ts).
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ready } from './cloud-helpers';

type Messages = Record<string, unknown>;
const read = (file: string): Messages =>
	JSON.parse(readFileSync(join(process.cwd(), 'messages', file), 'utf8'));
const en = read('en.json');
const pt = read('pt-BR.json');

/** A message's words: a plain string, or every case of a plural's `match`. */
function words(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(words);
	if (value && typeof value === 'object' && 'match' in value)
		return Object.values((value as { match: Record<string, string> }).match);
	return [];
}

/**
 * The words only one language has: every value of `mine` whose message reads
 * otherwise in `theirs`, cut at its `{placeholders}`, keeping the pieces of
 * four letters or more that no value of `theirs` contains. A brand both
 * languages write the same (EPUB, Mihon, a service's name) falls out by
 * itself.
 */
function onlyIn(mine: Messages, theirs: Messages): string[] {
	const other = Object.entries(theirs)
		.filter(([k]) => k !== '$schema')
		.flatMap(([, v]) => words(v))
		.join('\n')
		.toLowerCase();
	const out = new Set<string>();
	for (const [key, value] of Object.entries(mine)) {
		if (key === '$schema') continue;
		if (JSON.stringify(value) === JSON.stringify(theirs[key])) continue;
		for (const text of words(value))
			for (const piece of text.split(/\{[^}]*\}/)) {
				const fragment = piece.trim();
				if ((fragment.match(/\p{L}/gu) ?? []).length < 4) continue;
				if (other.includes(fragment.toLowerCase())) continue;
				out.add(fragment);
			}
	}
	return [...out];
}

const ENGLISH_ONLY = onlyIn(en, pt);
const PORTUGUESE_ONLY = onlyIn(pt, en);

/** The five regions the first screen is read in. */
const REGIONS = {
	'the open step': '[data-step="library"].open',
	'the folder way': '[data-open-folder]',
	'the cloud way': '[data-cloud-start]',
	'the sidebar': 'aside.sidebar',
	'the search hint': 'a.search-hint'
};

/**
 * The library header's search hint in a language: its drawn words, and the
 * name it is found by. The fragment check reads only the drawn span and skips
 * a word under four letters and every label, so both are asserted here. The
 * suite's viewport (1440 wide) shows the long form; the short one (`/ search`,
 * drawn under 1024) is read by its text, which a hidden span still has.
 */
async function searchHintIn(page: Page, messages: Messages) {
	const hint = page.locator('a.search-hint').first();
	await expect(hint.locator('.long')).toHaveText(`/ ${messages.search_hint as string}`);
	await expect(hint.locator('.short .word')).toHaveText(messages.search_word as string);
	await expect(hint).toHaveAttribute('aria-label', messages.search_label as string);
}

/** Each region's drawn text (CSS upper-cases several labels, so compared without case). */
async function drawnText(page: Page): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const [name, selector] of Object.entries(REGIONS)) {
		const region = page.locator(selector).first();
		await expect(region, name).toBeVisible();
		out[name] = (await region.innerText()).toLowerCase();
	}
	return out;
}

const foundIn = (text: Record<string, string>, fragments: string[]) =>
	Object.entries(text).flatMap(([name, t]) =>
		fragments.filter((f) => t.includes(f.toLowerCase())).map((f) => `${name}: ${f}`)
	);

test.describe('a browser in Portuguese', () => {
	test.use({ locale: 'pt-BR' });

	test('GET STARTED, its two ways and the sidebar are all in Portuguese', async ({ page }) => {
		// The lists are made from the files: a change to them that empties
		// either would make the check below pass on anything.
		expect(ENGLISH_ONLY.length).toBeGreaterThan(500);
		expect(ENGLISH_ONLY).toContain('Open a folder');
		expect(ENGLISH_ONLY).toContain('search title, tag, artist');

		await page.goto('/');
		await ready(page);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		// The in-tab server's words (the part's head is made in its load) and
		// the client's (the step's title, the sidebar's link) in one language.
		await expect(page.getByText('SEUS ARQUIVOS', { exact: true })).toBeVisible();
		await expect(page.locator('[data-step="library"] .st-title')).toContainText('Abrir uma pasta');
		await expect(page.locator('aside.sidebar')).toContainText(/primeiros passos/i);
		await searchHintIn(page, pt);

		expect(foundIn(await drawnText(page), ENGLISH_ONLY)).toEqual([]);

		// /search's field, whose words are SearchField's own defaults.
		await page.goto('/search');
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		await expect(page.getByRole('searchbox', { name: pt.search_label as string })).toHaveAttribute(
			'placeholder',
			pt.search_hint as string
		);
	});

	test('the empty screens, IMPORT and SETTINGS’ frame are in Portuguese too', async ({ page }) => {
		// Each screen's own words, then none of English's in the parts this
		// edition's empty screens draw (a screen's top bar is not among them yet).
		const screens: [string, string[], string][] = [
			['/history', ['.empty'], pt.history_empty_h as string],
			['/downloads', ['.empty', '.recent-row'], pt.downloads_empty_h as string],
			['/browse', ['.empty', 'form.field', '.holds', 'p.prose'], pt.browse_empty_h as string],
			['/import', ['section'], pt.import_where_head as string],
			[
				'/settings',
				['.bar', '[data-row="kept"]', '[data-row="cleared"]'],
				pt.name_settings as string
			]
		];
		for (const [path, regions, said] of screens) {
			await page.goto(path);
			await ready(page);
			await expect(page.locator(regions[0]).first(), path).toContainText(said);
			for (const region of regions) {
				const text = (await page.locator(region).first().innerText()).toLowerCase();
				expect(
					ENGLISH_ONLY.filter((f) => text.includes(f.toLowerCase())),
					`${path} ${region}`
				).toEqual([]);
			}
		}
		await page.goto('/browse');
		await ready(page);
		await expect(page.locator('.hold').last()).toContainText(pt.browse_holds_novels_repo as string);
		await page.goto('/settings');
		await ready(page);
		await expect(page.locator('[data-row="kept"] .label')).toHaveText(
			pt.settings_kept_label as string
		);
		await expect(page.locator('[data-row="kept"] .name')).toHaveText(/^Neste navegador, em /);
	});

	test('the choice of English in SETTINGS wins over the browser, on both sides', async ({
		page,
		context,
		baseURL
	}) => {
		// What SETTINGS › APP LANGUAGE leaves in the jar, there before the first visit.
		await context.addCookies([{ name: 'tsundoku_lang', value: 'en', url: baseURL! }]);
		await page.goto('/');
		await ready(page);
		await expect(page.locator('html')).toHaveAttribute('lang', 'en');
		await expect(page.getByText('YOUR FILES', { exact: true })).toBeVisible();
		await expect(page.locator('[data-step="library"] .st-title')).toContainText('Open a folder');
		await searchHintIn(page, en);

		expect(foundIn(await drawnText(page), PORTUGUESE_ONLY)).toEqual([]);
	});
});

test.describe('a browser whose languages and Accept-Language disagree', () => {
	// The suite's browser sends Accept-Language in English (en-US, the
	// config's locale); the page is told it reads Portuguese first, as a
	// browser can be set up to. The tab's list is the one both sides follow,
	// whatever the service worker relays of the header.
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			Object.defineProperty(navigator, 'languages', { get: () => ['pt-BR', 'en-US'] });
			Object.defineProperty(navigator, 'language', { get: () => 'pt-BR' });
		});
	});

	test('the server follows the tab’s languages, not the header', async ({ page }) => {
		await page.goto('/');
		await ready(page);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		// Made by the in-tab server's load, so in the language it decided.
		await expect(page.getByText('SEUS ARQUIVOS', { exact: true })).toBeVisible();
		await expect(page.locator('[data-step="library"] .st-title')).toContainText('Abrir uma pasta');
		await searchHintIn(page, pt);

		expect(foundIn(await drawnText(page), ENGLISH_ONLY)).toEqual([]);
	});

	for (const first of ['/browse', '/browse/extensions'])
		test(`BROWSE’s first languages are the tab’s too, written by ${first}`, async ({ page }) => {
			// The install's first visit to either writes them; SETTINGS › 07 draws them pressed.
			await page.goto(first);
			await ready(page);
			await page.goto('/settings');
			await ready(page);
			const chosen = page.locator('form[action="?/browseLanguage"] button[aria-pressed="true"]');
			await expect(chosen).toHaveText(['PT-BR', 'PT', 'EN']);
		});
});

/**
 * Holds a first visit at step 2, revealed: a stand-in for the server worker
 * says it loaded and never opens the library (web/tests/start.e2e.ts,
 * `holdRevealed`, copied: an e2e file's helpers are its own).
 */
async function holdTheStart(page: Page) {
	await page.addInitScript(() => {
		const Real = window.Worker;
		window.Worker = class extends Real {
			constructor(url: string | URL, options?: WorkerOptions) {
				const stand = String(url).endsWith('/server/worker.js')
					? URL.createObjectURL(
							new Blob(['self.postMessage({ type: "tsundoku-step", step: "server" });'], {
								type: 'text/javascript'
							})
						)
					: url;
				super(stand, options);
			}
		};
	});
	await page.goto('/');
	const screen = page.locator('#web-start');
	await expect(screen).toHaveAttribute('data-revealed', '', { timeout: 30_000 });
	await expect(screen).toHaveAttribute('data-step', '2');
	return screen;
}

/** The fragments of `only` the starting screen draws now. */
async function onScreen(page: Page, only: string[]) {
	const text = (await page.locator('#web-start').innerText()).toLowerCase();
	return only.filter((f) => text.includes(f.toLowerCase()));
}

/** Storage refused, as the page finds it (web/tests/start.e2e.ts' storage case). */
const refuseStorage = (page: Page) =>
	page.addInitScript(() => {
		StorageManager.prototype.getDirectory = () =>
			Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
	});

test.describe('the starting screens in a Portuguese browser', () => {
	test.use({ locale: 'pt-BR' });

	test('the starting screen, held mid-start, is in Portuguese', async ({ page }) => {
		const screen = await holdTheStart(page);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		await expect(screen.locator('.ws-label-left')).toHaveText(pt.web_start_label_first as string);
		await expect(screen.locator('.ws-label-right')).toHaveText(
			`3/4 · ${pt.web_start_step_library as string}`
		);
		await expect(screen.locator('h1')).toHaveText(pt.web_start_title as string);
		await expect(screen.locator('.ws-step-label')).toHaveText(
			(['ready', 'server', 'library', 'setup'] as const).map(
				(s) => pt[`web_start_step_${s}`] as string
			)
		);
		await expect(screen.locator('.ws-step-note')).toHaveText(
			pt.web_start_step_setup_note as string
		);
		await expect(screen.locator('.ws-status')).toHaveText([
			pt.web_start_done as string,
			pt.web_start_done as string,
			pt.web_start_now as string,
			''
		]);
		await expect(screen.locator('.ws-she-line:visible')).toHaveText(
			pt.web_start_she_peek as string
		);
		expect(await onScreen(page, ENGLISH_ONLY)).toEqual([]);
	});

	for (const viewport of [
		{ width: 844, height: 390 },
		{ width: 360, height: 740 }
	])
		test(`its longer words still fit at ${viewport.width} × ${viewport.height}`, async ({
			page
		}) => {
			await page.setViewportSize(viewport);
			const screen = await holdTheStart(page);
			await expect(screen.locator('.ws-label-right')).toHaveText(
				`3/4 · ${pt.web_start_step_library as string}`
			);
			// All four rows on screen, not only drawn (start.e2e.ts' fold, in English).
			await expect(screen.locator('.ws-step')).toHaveCount(4);
			if (viewport.height < 520)
				await expect(screen.locator('.ws-step').last()).toBeInViewport({ ratio: 1 });
			// Nothing runs past its box: the label's two sides, each step's words.
			const over = await page.evaluate(() =>
				[
					...document.querySelectorAll(
						'#web-start .ws-label, #web-start .ws-step-label, #web-start .ws-step-note, #web-start .ws-status'
					)
				]
					.filter((e) => e.scrollWidth > e.clientWidth + 1)
					.map((e) => e.textContent)
			);
			expect(over).toEqual([]);
			const label = await page.evaluate(() => {
				const r = document.querySelector('#web-start .ws-label-right')!.getBoundingClientRect();
				return { right: r.right, width: window.innerWidth };
			});
			expect(label.right).toBeLessThanOrEqual(label.width);
		});

	test('a could-not-start screen is in Portuguese, and so is its TRY AGAIN', async ({ page }) => {
		await refuseStorage(page);
		await page.goto('/');
		const screen = page.locator('#web-start');
		await expect(screen).toHaveAttribute('data-failed', 'storage');
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		await expect(screen.locator('.ws-label-left')).toHaveText(pt.web_start_fail_label as string);
		await expect(screen.locator('.ws-label-right')).toHaveText(
			pt.web_start_storage_right as string
		);
		const host = new URL(page.url()).host;
		await expect(screen.locator('.ws-fail h1')).toHaveText(
			(pt.web_start_storage_title as string).replace('{host}', host)
		);
		await expect(screen.locator('.ws-fail p')).toHaveText(
			(pt.web_start_storage_body as string).replaceAll('{host}', host)
		);
		await expect(screen.locator('.ws-foot')).toHaveText(pt.web_start_storage_foot as string);
		await expect(screen.locator('.ws-she-line:visible')).toHaveText(
			pt.web_start_she_storage as string
		);
		await expect(screen.locator('.ws-fail a.ws-btn')).toHaveText(
			pt.web_start_storage_more as string
		);
		expect(await onScreen(page, ENGLISH_ONLY)).toEqual([]);
		const again = page.waitForEvent('load');
		await screen
			.locator('.ws-fail')
			.getByRole('button', { name: pt.web_start_try_again as string })
			.click();
		await again;
		await expect(screen.locator('.ws-label-right')).toHaveText(
			pt.web_start_storage_right as string
		);
	});
});

test.describe('the starting screens follow the choice made in SETTINGS', () => {
	test('a choice of Portuguese wins over an English browser', async ({
		page,
		context,
		baseURL
	}) => {
		await context.addCookies([{ name: 'tsundoku_lang', value: 'pt-BR', url: baseURL! }]);
		const screen = await holdTheStart(page);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		// The prose and the steps are put into the language by the shell's own
		// script, before boot.js: they say what that script chose.
		await expect(screen.locator('h1')).toHaveText(pt.web_start_title as string);
		await expect(screen.locator('.ws-step-label').first()).toHaveText(
			pt.web_start_step_ready as string
		);
		expect(await onScreen(page, ENGLISH_ONLY)).toEqual([]);
	});

	test('a choice of English wins over a Portuguese browser, failing too', async ({
		browser,
		baseURL
	}) => {
		const context = await browser.newContext({ locale: 'pt-BR' });
		try {
			await context.addCookies([{ name: 'tsundoku_lang', value: 'en', url: baseURL! }]);
			const page = await context.newPage();
			await refuseStorage(page);
			await page.goto(baseURL!);
			const screen = page.locator('#web-start');
			await expect(screen).toHaveAttribute('data-failed', 'storage');
			await expect(page.locator('html')).toHaveAttribute('lang', 'en');
			await expect(screen.locator('.ws-label-left')).toHaveText(en.web_start_fail_label as string);
			await expect(screen.locator('.ws-foot')).toHaveText(en.web_start_storage_foot as string);
			expect(await onScreen(page, PORTUGUESE_ONLY)).toEqual([]);
		} finally {
			await context.close();
		}
	});
});
