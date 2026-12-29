import type { Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, readerReady, test } from './fixtures';
import { revealOn } from './helpers/reveal';

/**
 * The languages (doc/I18N.md), end to end: the browser's language
 * decides until the device chooses, the choice is a cookie the server reads
 * on the first byte, and AUTO hands it back to the browser.
 */

// By the row's id, not its label: the label is IDIOMA DO APP on a Portuguese page.
const languageRow = (page: Page) => page.locator('.row[data-row="lang"]');

/** A library tile by its exact title: some titles are prefixes of others. */
const tileByTitle = (page: Page, title: string) =>
	page.locator('.grid .tile').filter({
		has: page.locator('.title', {
			hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
		})
	});

/** Follows an in-app link the way a tap on one does: SvelteKit's router takes it. */
const follow = (page: Page, path: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, path);

test.describe('a browser that speaks Portuguese', () => {
	test.use({ locale: 'pt-BR' });

	test('reads tsundoku in Portuguese, from the first byte', async ({ page, request }) => {
		const html = await (
			await request.get('/start', { headers: { 'accept-language': 'pt-BR' } })
		).text();
		expect(html).toMatch(/<html [^>]*lang="pt-BR"/);
		await page.goto('/start');
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		await expect(page.getByRole('heading', { level: 1, name: 'PRIMEIROS PASSOS' })).toBeVisible();
	});

	test('the series screen’s two offers speak Portuguese', async ({ page, context }) => {
		// Both offers are the screen's own state, and no flow file may share a
		// series with another (`doc/TESTING.md`), so this case seeds its own:
		// three hidden doujin singles and a Work of two of them, in the hidden
		// root. Another file runs with reveal off, where none of them is listed,
		// and they are deleted again below. The seed stands in for what the user
		// does in the app: GROUP over three singles makes the Work (only two parts, as
		// the trigger requires), and the third is the newcomer the offer names.
		await revealOn(context);
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
		const hiddenRoot = (
			db.prepare(`SELECT id FROM roots WHERE hidden = 1 LIMIT 1`).get() as { id: number }
		).id;
		const now = Date.UTC(2026, 10, 6, 12);
		const single = db.prepare(
			`INSERT INTO series (root_id, title, kind, rating, favourite, hue, added_at, indexed_at,
				alt_titles, source, status, description, path)
			VALUES (?, ?, 'doujin', 0, 0, 200, ?, ?, '[]', 'hentoid', '', '', ?)`
		);
		const entry = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, page_count, file, bytes)
			VALUES (?, 1, 'Book', ?, 20, '', 0)`
		);
		const add = (title: string) => {
			const id = Number(single.run(hiddenRoot, title, now, now, `/x/${title}`).lastInsertRowid);
			entry.run(id, now);
			return id;
		};
		const first = add('Kaze no Uta');
		const second = add('Kaze no Uta Zero');
		const newcomer = add('Kaze no Uta Zoku');
		const work = Number(
			db
				.prepare(`INSERT INTO works (name, created_at, order_mode) VALUES (?, ?, 'hand')`)
				.run('Kaze no Uta', now).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO work_series (work_id, series_id, position) VALUES (?, ?, 1), (?, ?, 2)`
		).run(work, first, work, second);
		let failed: unknown = null;
		try {
			await page.goto(`/series/${newcomer}`);
			// MIGHT BE ONE SERIES: the three singles share a stem.
			await expect(
				page.locator('.sugg:not(.offer):visible').getByText('PODE SER UMA SÉRIE')
			).toBeVisible();
			// MIGHT CONTINUE <WORK> · AS PART N: the Work of two, and the newcomer after it.
			await expect(
				page.locator('.sugg.offer:visible').getByText('PODE CONTINUAR KAZE NO UTA · COMO PARTE 3')
			).toBeVisible();
			// Its second lines too: the count (a plural) and the reason.
			await expect(page.locator('.sugg:not(.offer):visible .sugg-head .dim')).toHaveText(
				'3 LIVROS · "KAZE NO UTA …"'
			);
			await expect(page.locator('.sugg.offer:visible .offer-why')).toHaveText(
				'O TÍTULO DELA COMEÇA COM O NOME DA OBRA · A OBRA TEM 2 SÉRIES'
			);
			// Its cells too, so the offer is usable in the language it is drawn in.
			await expect(page.getByRole('button', { name: 'NÃO É ESTA' })).toBeVisible();
			await expect(page.getByRole('button', { name: 'NÃO É UMA SÉRIE' })).toBeVisible();
		} catch (e) {
			failed = e;
		}
		// The rows go whether the case passed or not, and the body's failure is
		// the one reported when both fail.
		try {
			// One transaction, the Work first: between two statements a page loaded
			// by the other worker met a Work whose parts were gone, and answered 500.
			db.transaction(() => {
				db.prepare(`DELETE FROM works WHERE id = ?`).run(work);
				db.prepare(`DELETE FROM series WHERE id IN (?, ?, ?)`).run(first, second, newcomer);
			})();
		} catch (e) {
			if (!failed) throw e;
		}
		db.close();
		if (failed) throw failed;
	});

	test('the library’s own band speaks Portuguese when a Work is made and added to', async ({
		page,
		context
	}) => {
		// The band is the library's answer to GROUP AS A WORK and to ADD TO A
		// WORK, not the series screen's offers. Reaching it takes three series of
		// its own (no flow file may share one with another), put in the hidden
		// root so only a revealed page lists them; they are deleted again below.
		await revealOn(context);
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
		const hiddenRoot = (
			db.prepare(`SELECT id FROM roots WHERE hidden = 1 LIMIT 1`).get() as { id: number }
		).id;
		const now = Date.UTC(2026, 10, 6, 13);
		const single = db.prepare(
			`INSERT INTO series (root_id, title, kind, rating, favourite, hue, added_at, indexed_at,
				alt_titles, source, status, description, path)
			VALUES (?, ?, 'doujin', 0, 0, 200, ?, ?, '[]', 'hentoid', '', '', ?)`
		);
		const entry = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, page_count, file, bytes)
			VALUES (?, 1, 'Book', ?, 20, '', 0)`
		);
		const add = (title: string) => {
			const id = Number(single.run(hiddenRoot, title, now, now, `/x/${title}`).lastInsertRowid);
			entry.run(id, now);
			return id;
		};
		const first = add('Sakura no Uta');
		const second = add('Sakura no Uta Zero');
		const third = add('Sakura no Uta Zoku');
		let failed: unknown = null;
		try {
			await page.goto('/');
			// GROUP AS A WORK: two singles, a name, and the library's band.
			const select = async (...titles: string[]) => {
				await page.getByRole('button', { name: 'SELECIONAR', exact: true }).click();
				for (const title of titles) await tileByTitle(page, title).locator('.open').click();
				await page.getByRole('button', { name: 'AGRUPAR', exact: true }).click();
			};
			await select('Sakura no Uta', 'Sakura no Uta Zero');
			const sheet = page.getByRole('dialog', { name: 'Agrupar em uma série' });
			await sheet.getByRole('radio', { name: /UMA OBRA · SÉRIES/ }).click();
			await sheet.getByRole('textbox', { name: 'Nome da obra' }).fill('Sakura');
			await sheet.getByRole('button', { name: /CRIAR OBRA · 2 SÉRIES/ }).click();
			await expect(page.locator('.band', { hasText: 'SAKURA É UMA OBRA' })).toBeVisible();

			// ADD TO A WORK: the third joins the same Work, and its band.
			await select('Sakura no Uta Zoku');
			const addSheet = page.getByRole('dialog', { name: 'Agrupar em uma série' });
			// A doujin single opens on ONE SERIES · BOOKS; the Work is chosen.
			await addSheet.getByRole('radio', { name: /UMA OBRA · SÉRIES/ }).click();
			// One: a hidden single can join only a hidden Work, so the sheet offers
			// the Sakura it just made and not the seed's visible Work beside it
			// (GroupSheet.svelte, the Works a selection can join).
			await addSheet.getByRole('radio', { name: 'ADICIONAR A UMA OBRA · 1', exact: true }).click();
			await addSheet.getByText('Sakura', { exact: true }).click();
			await addSheet.getByRole('button', { name: /ADICIONAR 1 À OBRA/ }).click();
			await expect(page.locator('.band', { hasText: 'ADICIONADO A SAKURA' })).toBeVisible();
		} catch (e) {
			failed = e;
		}
		// The rows go whether the case passed or not; deleting the series ends
		// the Work by the trigger (doc/WORKS.md), so the seed is as it was.
		try {
			db.prepare(`DELETE FROM series WHERE id IN (?, ?, ?)`).run(first, second, third);
		} catch (e) {
			if (!failed) throw e;
		}
		db.close();
		if (failed) throw failed;
	});

	test('ENGLISH in SETTINGS wins over the browser, and AUTO gives it back', async ({ page }) => {
		await page.goto('/settings#s-devices');
		const row = languageRow(page);
		await expect(row.getByRole('button', { name: 'AUTO' })).toHaveAttribute('aria-pressed', 'true');
		await Promise.all([
			page.waitForEvent('load'),
			row.getByRole('button', { name: 'ENGLISH' }).click()
		]);
		await expect(page.locator('html')).toHaveAttribute('lang', 'en');
		const cookies = await page.context().cookies();
		expect(cookies.find((c) => c.name === 'tsundoku_lang')?.value).toBe('en');
		await page.goto('/start');
		await expect(page.getByRole('heading', { level: 1, name: 'GET STARTED' })).toBeVisible();

		await page.goto('/settings#s-devices');
		await expect(languageRow(page).getByRole('button', { name: 'ENGLISH' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		await Promise.all([
			page.waitForEvent('load'),
			languageRow(page).getByRole('button', { name: 'AUTO' }).click()
		]);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		expect((await page.context().cookies()).some((c) => c.name === 'tsundoku_lang')).toBe(false);
	});
});

test('an English browser can choose Portuguese', async ({ page }) => {
	await page.goto('/settings#s-devices');
	await Promise.all([
		page.waitForEvent('load'),
		languageRow(page).getByRole('button', { name: 'PORTUGUÊS (BRASIL)' }).click()
	]);
	await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
	await page.goto('/start');
	await expect(page.getByText('00 — PRIMEIROS PASSOS')).toBeVisible();
	// Paraglide's own cookie is never written: AUTO must stay AUTO (doc/I18N.md).
	expect((await page.context().cookies()).some((c) => c.name === 'PARAGLIDE_LOCALE')).toBe(false);
});

/**
 * The words a screen draws in one language. The shelves in the sidebar are
 * the reader's own names, and `hide` names a screen's other data (titles):
 * neither is a word of the app's, so neither is read.
 */
async function drawnWords(
	page: Page,
	baseURL: string,
	lang: 'en' | 'pt-BR',
	path: string,
	hide: string[],
	known: Record<string, string>
): Promise<Set<string>> {
	await page.context().addCookies([{ name: 'tsundoku_lang', value: lang, url: baseURL }]);
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('lang', lang);
	await page.waitForLoadState('networkidle');
	await page.addStyleTag({
		content: `${['.shelf-scroll', ...hide].join(', ')} { display: none !important; }`
	});
	let text = await page.locator('body').innerText();
	for (const phrase of Object.keys(known)) text = text.replaceAll(phrase, ' ');
	// A run of four letters or more: shorter ones are codes and glyph words (EN, ON, ←).
	return new Set(text.match(/\p{L}{4,}/gu) ?? []);
}

/**
 * The words a screen draws the same in English and in Portuguese, but the
 * ones `allow` names (a brand, a code, a word both languages share), each
 * with its reason. A word the same in both is an English literal no message
 * holds: the check `start-locale.e2e.ts` makes from `messages/` cannot see
 * those, since it knows only the words that are messages. `known` names
 * whole phrases still English on purpose (another module's words, listed in
 * doc/I18N.md's Limits), taken out before the words are read, so a word of
 * theirs (NEVER, THIS) is still caught anywhere else.
 */
async function leftovers(
	page: Page,
	baseURL: string,
	path: string,
	allow: Record<string, string>,
	o: { hide?: string[]; known?: Record<string, string> } = {}
): Promise<string[]> {
	const en = await drawnWords(page, baseURL, 'en', path, o.hide ?? [], o.known ?? {});
	const pt = await drawnWords(page, baseURL, 'pt-BR', path, o.hide ?? [], o.known ?? {});
	expect(pt.size, `${path} drew no words`).toBeGreaterThan(0);
	return [...pt].filter((w) => en.has(w) && !Object.hasOwn(allow, w)).sort();
}

/** Words the same in both languages on every screen, each with its reason. */
const SHARED: Record<string, string> = {
	tsundoku: 'the product',
	ANILIST: 'a service',
	AniList: 'a service',
	TMDB: 'a service',
	RANOBE: 'a service',
	Ranobe: 'a service',
	KUMIKO: 'a service',
	Kumiko: 'a service',
	Mihon: 'an app',
	MIHON: 'an app',
	Aniyomi: 'an app',
	LNReader: 'an app',
	MANHWA: 'a kind, the same word',
	DOUJIN: 'a kind, the same word',
	NOVEL: 'a kind, the same word',
	NOVELS: 'a kind, the same word',
	ANIME: 'a kind, the same word'
};

/** Read, never changed: the first visible novel's first chapter. */
function firstNovelChapter(): number {
	const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
	try {
		return (
			db
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
					JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 0 AND s.hidden = 0 AND s.kind = 'novel'
					ORDER BY s.id, e.position LIMIT 1`
				)
				.get() as { id: number }
		).id;
	} finally {
		db.close();
	}
}

test.describe('no English word is left on a Portuguese screen', () => {
	test('SETTINGS', async ({ page, baseURL }) => {
		const allow = {
			...SHARED,
			// a word Portuguese shares
			ZOOM: 'the same word',
			CURSOR: 'the same word',
			LAYOUT: 'the same word',
			FURIGANA: 'the same word',
			VOLUME: 'the same word',
			NORMAL: 'the same word',
			AUTO: 'the same word',
			PLAYER: 'the same word',
			TABLET: 'the same word',
			DESKTOP: 'the same word',
			TOKEN: 'the same word',
			DECK: 'the same word',
			WEBVIEW: 'a component’s name',
			// names
			PLEX: 'a typeface',
			SERIF: 'a typeface',
			SANS: 'a typeface',
			OPENDYSLEXIC: 'a typeface',
			ENGLISH: 'the picker names each language in itself',
			PORTUGUÊS: 'the picker names each language in itself',
			BRASIL: 'the picker names each language in itself',
			CHEERPJ: 'a product',
			CHROMIUM: 'a product',
			'1080P': 'a quality',
			VERT: 'VERT., the same abbreviation',
			VERTICAL: 'the same word',
			ORIGINAL: 'the same word',
			MOUSE: 'the same word',
			STREAM: 'the same word',
			token: 'the same word',
			backup: 'the same word',
			LOGS: 'the same word',
			DARK: '/dark, a command',
			LIGHT: '/light, a command',
			KOMGA: 'a product',
			KAVITA: 'a product',
			CALIBRE: 'a product',
			OPDS: 'a protocol',
			DOWNLOAD: 'a name in both (doc/I18N.md, the glossary)',
			http: 'the address',
			localhost: 'the address'
		};
		// Still English: src/lib/web/words.ts' self-hosted words and
		// src/lib/library/tracking.ts' lines, neither this screen's (doc/I18N.md, "Limits").
		const known = {
			'DEFAULT · EVERY DEVICE': 'words.ts defaultScope',
			'KEPT ON THE WORKSTATION · ONE VALUE EVERYWHERE': 'words.ts',
			'KEPT ON THE WORKSTATION': 'words.ts keptPlace',
			"THIS COMPUTER'S LOGS": 'words.ts logsPlace',
			'THE APP ISN’T REGISTERED · SEE DOC/SECRETS.MD': 'tracking.ts unregisteredLine',
			'COMICS AND ANIME · NEVER FILMS OR SHOWS': 'tracking.ts takesWords',
			'COMICS AND ANIME': 'tracking.ts takesWords',
			'Android tablet · Chrome': 'a device’s stored label, data'
		};
		expect(await leftovers(page, baseURL!, '/settings', allow, { known })).toEqual([]);
	});

	test('HISTORY and DUPLICATES', async ({ page, baseURL }) => {
		// Titles are the library's data: HISTORY's rows (.t), DUPLICATES' books.
		for (const path of ['/history', '/duplicates'])
			expect(
				await leftovers(page, baseURL!, path, SHARED, { hide: ['.t', '.title', '.line'] }),
				path
			).toEqual([]);
	});

	test('LINKS', async ({ page, baseURL }) => {
		// A candidate's title, names, reason and rows are the catalogue's
		// (src/lib/server/catalogue.ts: FORMAT, STATUS, RELEASING, SHARES…),
		// English and listed in doc/I18N.md's Limits. The series' title is data,
		// and a line quotes it too, so it is read off the page and taken out.
		await page.goto('/links');
		const title = (await page.locator('.series .title').first().innerText()).trim();
		expect(title).not.toBe('');
		const known = { [title]: 'the series’ title, data' };
		expect(
			await leftovers(
				page,
				baseURL!,
				'/links',
				{ ...SHARED, LINK: 'COLAR UM LINK, the same word' },
				{ hide: ['.ctitle', '.calts', '.cand .why', '.cand .rows'], known }
			)
		).toEqual([]);
	});

	test('the LIBRARY and its search', async ({ page, baseURL }) => {
		// A tile's title, a Work's part (.meta .ink) and the reader's shelves
		// (the tabs but + NEW) are the library's data; so is an entry's stored
		// label (CH. 6), too short to be read here anyway.
		const allow = {
			...SHARED,
			TSUNDOKU: 'the wordmark, the product',
			DOUJINS: 'a kind, the same word'
		};
		const hide = ['.t', '.title', '.meta .ink', '.tabs .tab:not(.new)'];
		expect(await leftovers(page, baseURL!, '/', allow, { hide })).toEqual([]);

		// The search's rows say what matched (an alternative title, a tag) and
		// which Work a title is part of: data, read here so the rest is checked.
		await page.goto(`${baseURL}/search?q=a`);
		const works = await page.locator('.hit.work .title').allInnerTexts();
		const known = Object.fromEntries(
			works.map((w) => [w.trim().toUpperCase(), 'a Work’s name, data'])
		);
		expect(
			await leftovers(
				page,
				baseURL!,
				'/search?q=a',
				{
					...allow,
					TAGS: 'TAGS E ESTANTES, the same word',
					artist: 'a tag’s namespace, data',
					genre: 'a tag’s namespace, data'
				},
				{
					hide: [...hide, '.found', '.chip span:not(.dim)'],
					known
				}
			)
		).toEqual([]);
	});
	test('the series screen: a comic’s chapters, a novel’s contents, a doujin’s pages', async ({
		page,
		baseURL
	}) => {
		// Read, never changed: the first visible series of each kind with an entry.
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
		const first = (kind: string) =>
			db
				.prepare(
					`SELECT s.id, s.source FROM series s JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 0 AND s.kind = ? AND s.hidden = 0
						AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id)
					ORDER BY s.id LIMIT 1`
				)
				.get(kind) as { id: number; source: string };
		const series = [first('manga'), first('novel'), first('doujin')];
		db.close();
		const allow = {
			...SHARED,
			MANGA: 'a kind, the same word',
			TAGS: 'the same word',
			LAYOUT: 'the same word',
			LINK: 'COLAR UM LINK, the same word',
			EPUB: 'a format'
		};
		// The series' own data: title (and the coverless cover's), names, description, shelves,
		// tags, path, entry and volume titles. The meta line above the title is read
		// (seriesMeta), and its source's name is data, taken out below.
		const hide = [
			'h1',
			'.names > :not(.meta)',
			'.about p',
			'.chips .chip',
			'.tags',
			'.path',
			'.t',
			'.vt',
			'.nocover-title',
			'.title'
		];
		// Phrases still English, each with its module (doc/I18N.md, "Limits").
		// CONTINUE's, its meta, the meta line's, the FILE, COVER and OCR rows'
		// lines are the reader's language, but OCR's sentences that name the
		// workstation, which stay English as every one of their kind does
		// (tests/web/words.spec.ts).
		const known: Record<string, string> = {
			'NEXT ON THE WORKSTATION · EVERY HALF HOUR': 'ocr/place.ts, names the workstation',
			'RUNNING ON THE WORKSTATION': 'ocr/place.ts, names the workstation',
			'WAITING FOR': 'ocr/place.ts, WAITING FOR N SERIES ON THE WORKSTATION',
			'SERIES ON THE WORKSTATION': 'ocr/place.ts, WAITING FOR N SERIES ON THE WORKSTATION'
		};
		const left: Record<number, string[]> = {};
		for (const { id, source } of series) {
			const words = await leftovers(page, baseURL!, `/series/${id}`, allow, {
				hide,
				known: source ? { ...known, [source.toUpperCase()]: 'the source’s name, data' } : known
			});
			if (words.length) left[id] = words;
		}
		expect(left).toEqual({});
	});

	test('the series screen’s sheets, and a merged show’s SOURCE row', async ({
		page,
		context,
		baseURL
	}) => {
		// A merged show and a film of the case's own, in the hidden root, read
		// with reveal on and incognito, and deleted below, as the player's case
		// does: the seed has neither. The show is made the way the app makes one,
		// two anime series grouped by GROUP · ONE SHOW, never a journal written by
		// hand; KIND opens only on a film or a TV show. Every title's words are
		// under four letters, so the check never reads them as words.
		await revealOn(context);
		await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
		const library = join(tmpdir(), 'tsundoku-e2e-empty-library');
		const onDisk = () =>
			existsSync(library) ? readdirSync(library, { recursive: true }).map(String).sort() : [];
		const before = onDisk();
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
		const hiddenRoot = (
			db.prepare(`SELECT id FROM roots WHERE hidden = 1 LIMIT 1`).get() as { id: number }
		).id;
		const now = Date.UTC(2026, 10, 6, 12);
		const TITLES = ['Ao Mi', 'Ao Mi 2', 'Ao Fu'];
		// A season as seasons-group-frame seeds one: its folder is nowhere on
		// disk and no episode has a file, so the merge names no file to move.
		const season = (title: string, i: number, aired: number) => {
			const id = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, status, source, path, origin_key,
							source_url, added_at, indexed_at, in_library, hue)
						VALUES (?, ?, 'anime', 'ongoing', 'Kakkoi', ?, ?, ?, ?, ?, 1, 200)`
					)
					.run(
						hiddenRoot,
						title,
						`/x/ao-mi-${i}`,
						`aniyomi:7:/ao-mi-${i}`,
						`https://example.test/ao-mi-${i}`,
						now,
						now
					).lastInsertRowid
			);
			db.prepare(`INSERT INTO anime_series (series_id, folder) VALUES (?, ?)`).run(
				id,
				`Anime/Ao Mi ${i}`
			);
			db.prepare(
				`INSERT INTO series_season_links (series_id, season, part, via, linked_at, year, episodes)
				VALUES (?, 1, 1, 'list', ?, 2026, ?)`
			).run(id, now, aired);
			for (let n = 1; n <= 2; n++)
				db.prepare(
					`INSERT INTO entries (series_id, position, label, title, added_at, page_count, file,
						available, duration_s, season, episode_number, source_url, origin_source)
					VALUES (?, ?, ?, '', ?, 0, '', 0, 1440, 1, ?, ?, '')`
				).run(id, n, `Ep. ${n}`, now, n, `https://example.test/ao-mi-${i}/${n}`);
			return id;
		};
		// Season 1 lists all its catalogue counts (EP. LISTED), season 2 two of twelve (OUT).
		const first = season(TITLES[0], 1, 2);
		const second = season(TITLES[1], 2, 12);
		const film = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, in_library, source, origin_key)
					VALUES (?, ?, 'movie', ?, 1, 'aniyomi', 'aniyomi:9:/film/ao-fu')`
				)
				.run(hiddenRoot, TITLES[2], now).lastInsertRowid
		);
		db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at) VALUES (?, 1, ?, ?)`
		).run(film, TITLES[2], now);
		db.close();
		try {
			const form = new URLSearchParams({ answer: 'show', name: TITLES[0] });
			form.append('series', String(first));
			form.append('series', String(second));
			const r = await page.request.post('/?/group', {
				data: form.toString(),
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					accept: 'text/html',
					origin: baseURL!
				},
				maxRedirects: 0
			});
			expect(r.status()).toBe(303);
			expect(r.headers()['location']).toMatch(new RegExp(`/series/${first}(\\?|$)`));
			// The show's data: titles, the source's name, paths and folders
			// (KIND's FROM and TO rows are paths).
			const hide = ['h1', '.names', '.show-sources .a', '.path', '.t', '.title', '.paths'];
			const read = async (path: string) => {
				await page.goto(path);
				await page.waitForLoadState('networkidle');
				await page.addStyleTag({ content: `${hide.join(', ')} { display: none !important; }` });
				// The phone folds the panel's rows under DETAILS: open it where it is.
				const details = page.locator('.details-line').first();
				if (await details.isVisible()) await details.click();
			};
			const sheet = page.getByRole('dialog');
			/** A sheet's words, once it is open under its own name, then closed. */
			const opened = async (name: string | RegExp) => {
				await expect(page.getByRole('dialog', { name })).toBeVisible();
				const text = await sheet.innerText();
				await page.keyboard.press('Escape');
				await expect(sheet).toHaveCount(0);
				return text;
			};
			/** What the screens and sheets draw in [lang], each by its own name. */
			const drawn = async (lang: 'en' | 'pt-BR') => {
				await context.addCookies([{ name: 'tsundoku_lang', value: lang, url: baseURL! }]);
				const out: Record<string, string> = {};
				await read(`/series/${first}`);
				await expect(page.locator('html')).toHaveAttribute('lang', lang);
				out.source = await page.locator('.show-sources').innerText();
				out.tags = await page
					.locator('.show-sources .tg')
					.allInnerTexts()
					.then((t) => t.join(' '));
				// TRACKING: LISTS' first line's EDIT.
				await page
					.locator('[data-row="lists"] [data-line] button[type="button"].c')
					.first()
					.click();
				out.tracking = await opened(lang === 'en' ? 'Tracking' : 'Acompanhamento');
				// DELETE: read, closed, never pressed.
				await page
					.getByRole('button', { name: lang === 'en' ? 'DELETE' : 'EXCLUIR', exact: true })
					.click();
				out.delete = await opened(lang === 'en' ? 'DELETE AO MI?' : 'EXCLUIR AO MI?');
				// MOVE → for season 1: a screen, read as a page.
				await read(`/series/${first}/move?season=1`);
				out.move = await page.locator('body').innerText();
				await expect(page.locator('.bar-title')).toContainText(
					lang === 'en' ? 'SEASON 1' : 'TEMPORADA 1'
				);
				// Pushed from the library, MOVE's ← steps back there rather than to the
				// series it names, and says the language's BACK.
				await page.goto('/');
				await page.waitForLoadState('networkidle');
				await follow(page, `/series/${first}/move?season=1`);
				await page.waitForURL(/\/move\?season=1$/);
				await expect(page.locator('a.back [data-back-word]')).toHaveText(
					lang === 'en' ? 'BACK' : 'VOLTAR'
				);
				// KIND, on the film: CHANGE, then a kind picked so the plan draws. Never MAKE IT A ….
				await read(`/series/${film}`);
				await page.locator('.kind-row button').first().click();
				await expect(sheet).toBeVisible();
				await sheet.locator('button.k').first().click();
				await expect(sheet.locator('button.k').first()).toHaveAttribute('aria-pressed', 'true');
				out.kind = await opened(lang === 'en' ? 'Kind: Ao Fu' : 'Tipo: Ao Fu');
				return out;
			};
			const en = await drawn('en');
			const pt = await drawn('pt-BR');
			// The SOURCE row in the reader's language: its label, LISTS' tags, both counts.
			expect(pt.source).toContain('FONTE');
			expect(pt.tags).toBe('T1 T2');
			expect(en.tags).toBe('S1 S2');
			expect(pt.source).toContain('2 EP. LISTADOS');
			expect(pt.source).toContain('2 DE 12 LANÇADOS');
			// Phrases still English, each with its module (doc/I18N.md, "Limits").
			const known: Record<string, string> = {
				'ITS FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION.':
					'words.ts filesGo, the workstation',
				'SOURCE 7': 'src/lib/server/move sourceLabel, a source with no name'
			};
			const words = (o: Record<string, string>) => {
				let text = Object.values(o).join('\n');
				for (const phrase of Object.keys(known)) text = text.replaceAll(phrase, ' ');
				return new Set(text.match(/\p{L}{4,}/gu) ?? []);
			};
			const allow = {
				...SHARED,
				ANIYOMI: 'an app, the film’s source in KIND’s head',
				STATUS: 'the same word (edit_fact_status)',
				LINK: 'COLAR UM LINK, the same word',
				SITE: 'the same word',
				site: 'the same word',
				anime: 'a kind, the same word',
				TAGS: 'KIND’s WHAT STAYS, ESTANTES E TAGS: the same word'
			};
			const enWords = words(en);
			const left = [...words(pt)].filter((w) => enWords.has(w) && !Object.hasOwn(allow, w)).sort();
			expect(left).toEqual([]);
		} finally {
			// The show's row first: its merge's journal cascades, and with it the
			// reservation whose trigger takes the absorbed season's placeholder
			// (db.ts). Then the film, and the second season, should the merge
			// never have happened.
			const clean = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
			clean.prepare(`DELETE FROM series WHERE id = ?`).run(first);
			clean.prepare(`DELETE FROM series WHERE id IN (?, ?)`).run(film, second);
			const leftRows = clean
				.prepare(
					`SELECT (SELECT COUNT(*) FROM series WHERE id IN (?, ?, ?) OR title IN (?, ?, ?))
						+ (SELECT COUNT(*) FROM season_reservations WHERE merge = ?) AS n`
				)
				.get(first, second, film, ...TITLES, first) as { n: number };
			clean.close();
			// A placeholder left would sit in every later file's database. Soft, so
			// a failure of the case's own is the one reported.
			expect.soft(leftRows.n).toBe(0);
			expect.soft(onDisk()).toEqual(before);
		}
	});

	test('the edit page names the kind in the reader’s language', async ({ page, baseURL }) => {
		// Read, never changed: the first visible manga whose kind nobody set by
		// hand, so its KIND row draws the kind itself rather than whose it is.
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
		const series = (
			db
				.prepare(
					`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 0 AND s.hidden = 0 AND s.kind = 'manga' AND s.kind_set_at IS NULL
					ORDER BY s.id LIMIT 1`
				)
				.get() as { id: number }
		).id;
		db.close();
		// KIND's own choice for the kind it is now, drawn at every width, and the
		// summary's KIND row, whose column only a desktop shows.
		const kindNow = page.locator('[data-kinds] button[data-kind="manga"] .kw');
		const kindRow = page.locator('a.row[data-whose="kind"] .meta:not(.ink)');
		for (const [lang, word] of [
			['pt-BR', 'MANGÁ'],
			['en', 'MANGA']
		] as const) {
			await page.context().addCookies([
				{ name: 'tsundoku_lang', value: lang, url: baseURL! },
				{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
			]);
			await page.goto(`/series/${series}/edit`);
			await expect(page.locator('html')).toHaveAttribute('lang', lang);
			await expect(kindNow).toHaveText(word);
			await kindNow.scrollIntoViewIfNeeded();
			await expect(kindNow).toBeInViewport();
			await expect(kindRow).toHaveText(word);
		}
	});

	test('the image reader: its bars, its READING sheet and its end page', async ({
		page,
		baseURL
	}) => {
		// Read, never changed: the first visible manga's first chapter.
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
		const entry = (
			db
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
					JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 0 AND s.hidden = 0 AND s.kind = 'manga'
					ORDER BY s.id, e.position LIMIT 1`
				)
				.get() as { id: number }
		).id;
		db.close();
		// The series' own data: its title and the chapters' in the bar, the end
		// page's next chapter and its title line.
		const hide = ['.where .title', '.end .next-title', '.end .title', '.end h1', '.end h2'];
		/** What the reader draws in [lang]: the bars, READING, then the end page. */
		const drawn = async (lang: 'en' | 'pt-BR') => {
			// Incognito: the case reads, and writes no reading another file owns.
			await page.context().addCookies([
				{ name: 'tsundoku_lang', value: lang, url: baseURL! },
				{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
			]);
			await page.goto(`/read/${entry}?p=1`);
			await readerReady(page);
			await expect(page.locator('html')).toHaveAttribute('lang', lang);
			await page.waitForLoadState('networkidle');
			await page.addStyleTag({ content: `${hide.join(', ')} { display: none !important; }` });
			const bars = page.locator('[data-reader-bar]');
			await expect(async () => {
				if (!(await bars.count())) await page.keyboard.press('Escape');
				await expect(bars).toHaveCount(2, { timeout: 1_000 });
			}).toPass();
			let text = (await bars.allInnerTexts()).join('\n');
			await page.locator('[data-reader-bar] .cell.grow').click();
			const sheet = page.getByRole('dialog');
			await expect(sheet).toBeVisible();
			text += '\n' + (await sheet.innerText());
			await page.keyboard.press('Escape');
			await expect(sheet).toHaveCount(0);
			await page.goto(`/read/${entry}?p=last`);
			await readerReady(page);
			await page.waitForLoadState('networkidle');
			await page.addStyleTag({ content: `${hide.join(', ')} { display: none !important; }` });
			const end = page.locator('[data-end-page]');
			const vp = page.viewportSize()!;
			await expect(async () => {
				// A manga reads right to left: forward is a tap on the left.
				if (!(await end.isVisible())) await page.touchscreen.tap(vp.width * 0.05, vp.height / 2);
				await expect(end).toBeVisible({ timeout: 2_000 });
			}).toPass();
			text += '\n' + (await end.innerText());
			return { text, words: new Set(text.match(/\p{L}{4,}/gu) ?? []) };
		};
		const en = await drawn('en');
		const pt = await drawn('pt-BR');
		// The Portuguese is drawn at all: READING's head.
		expect(pt.text).toContain('LEITURA');
		expect(en.text).toContain('READING');
		const allow = {
			...SHARED,
			ONLINE: 'the glossary keeps it',
			OFFLINE: 'the glossary keeps it',
			VERTICAL: 'SETTINGS’ own word, the same in Portuguese',
			ZOOM: 'SETTINGS’ own word, the same in Portuguese'
		};
		const left = [...pt.words].filter((w) => en.words.has(w) && !Object.hasOwn(allow, w)).sort();
		expect(left).toEqual([]);
	});

	test('the end page’s ← says VOLTAR when the library is behind it, not the series', async ({
		page,
		baseURL
	}) => {
		// Read, never changed: the first visible manga's first chapter.
		const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!, { readonly: true });
		const entry = (
			db
				.prepare(
					`SELECT e.id FROM entries e JOIN series s ON s.id = e.series_id
					JOIN roots r ON r.id = s.root_id
					WHERE r.hidden = 0 AND s.hidden = 0 AND s.kind = 'manga'
					ORDER BY s.id, e.position LIMIT 1`
				)
				.get() as { id: number }
		).id;
		db.close();
		/** Into the reader by the router from the library, as a CONTINUE row opens it. */
		const reach = async (lang: 'en' | 'pt-BR') => {
			await page.context().addCookies([
				{ name: 'tsundoku_lang', value: lang, url: baseURL! },
				{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
			]);
			// The entry behind is the library, not the series ← SÉRIE names.
			await page.goto('/');
			await page.waitForLoadState('networkidle');
			await page.evaluate((href) => {
				const a = document.createElement('a');
				a.href = href;
				document.body.append(a);
				a.click();
				a.remove();
			}, `/read/${entry}?p=last`);
			await page.waitForURL(/\/read\//);
			await readerReady(page);
			await expect(page.locator('html')).toHaveAttribute('lang', lang);
		};
		/**
		 * The bar's ←, a labelled link: stepping to the library, not the series
		 * its name says, it is named by `backLabel`, in the reader's language.
		 */
		const barBack = async () => {
			const bars = page.locator('[data-reader-bar]');
			await expect(async () => {
				if (!(await bars.count())) await page.keyboard.press('Escape');
				await expect(bars).toHaveCount(2, { timeout: 1_000 });
			}).toPass();
			return page.locator('[data-reader-bar] a.back');
		};
		await reach('pt-BR');
		await expect(await barBack()).toHaveAccessibleName('Voltar');
		const end = page.locator('[data-end-page]');
		const vp = page.viewportSize()!;
		await expect(async () => {
			// A manga reads right to left: forward is a tap on the left.
			if (!(await end.isVisible())) await page.touchscreen.tap(vp.width * 0.05, vp.height / 2);
			await expect(end).toBeVisible({ timeout: 2_000 });
		}).toPass();
		await expect(end.locator('.foot [data-back-word]')).toHaveText('VOLTAR');
		// In English the same step says Back, as every English spec reads it.
		await reach('en');
		await expect(await barBack()).toHaveAccessibleName('Back');
	});

	test('SETTINGS opened from a series says VOLTAR on its ←', async ({ page, baseURL }) => {
		// back-link-flow walks the same way in English and reads BACK; the step
		// lands on the series, not the library ← BIBLIOTECA names. Incognito: read only.
		await page.context().addCookies([
			{ name: 'tsundoku_lang', value: 'pt-BR', url: baseURL! },
			{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
		]);
		await page.goto('/');
		await page.waitForLoadState('networkidle');
		await page.locator('.grid .tile').first().click();
		await page.waitForURL(/\/series\/\d+/);
		await page.waitForLoadState('networkidle');
		await follow(page, '/settings');
		await page.waitForURL(/\/settings$/);
		await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
		const word = page.locator('.bar a.back [data-back-word]');
		await expect(word).toHaveText('VOLTAR');
		await expect(word).toBeInViewport();
	});

	test('the text reader: its bars and its READING sheet', async ({ page, baseURL }) => {
		const entry = firstNovelChapter();
		// The book's own data: its title and the chapter's.
		const hide = ['.top .names .title', '.bottom .chapter .ch'];
		/** What the reader draws in [lang]: the bars, then READING. */
		const drawn = async (lang: 'en' | 'pt-BR') => {
			// Incognito: the case reads, and writes no reading or history another file owns.
			await page.context().addCookies([
				{ name: 'tsundoku_lang', value: lang, url: baseURL! },
				{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
			]);
			await page.goto(`/read/${entry}`);
			await expect(page.locator('html')).toHaveAttribute('lang', lang);
			await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
			await page.waitForLoadState('networkidle');
			await page.addStyleTag({ content: `${hide.join(', ')} { display: none !important; }` });
			const bars = page.locator('header.top, footer.bottom');
			const vp = page.viewportSize()!;
			await expect(async () => {
				// The top margin is always the controls, never a word.
				if ((await bars.count()) < 2) await page.mouse.click(vp.width / 2, 30);
				await expect(bars).toHaveCount(2, { timeout: 1_000 });
			}).toPass();
			let text = (await bars.allInnerTexts()).join('\n');
			await page.locator('footer.bottom .cell.grow').click();
			const sheet = page.getByRole('dialog');
			await expect(sheet).toBeVisible();
			text += '\n' + (await sheet.innerText());
			await page.keyboard.press('Escape');
			await expect(sheet).toHaveCount(0);
			return { text, words: new Set(text.match(/\p{L}{4,}/gu) ?? []) };
		};
		const en = await drawn('en');
		const pt = await drawn('pt-BR');
		// The Portuguese is drawn at all: READING's head and the sheet's FONT row.
		expect(pt.text).toContain('LEITURA');
		expect(pt.text).toContain('LETRA');
		expect(en.text).toContain('FONT');
		const allow = {
			...SHARED,
			NOVEL: 'a kind, the same word',
			LAYOUT: 'SETTINGS’ own word, the same in Portuguese',
			NORMAL: 'SETTINGS’ own word, the same in Portuguese',
			FURIGANA: 'SETTINGS’ own word, the same in Portuguese',
			// The fonts' names, drawn in each font (TEXT_FONTS) and in the cell.
			Plex: 'a typeface',
			Serif: 'a typeface',
			SERIF: 'a typeface',
			Sans: 'a typeface',
			OpenDyslexic: 'a typeface'
		};
		const left = [...pt.words].filter((w) => en.words.has(w) && !Object.hasOwn(allow, w)).sort();
		expect(left).toEqual([]);
	});

	test('the text reader: LOOK UP’s panel, and a press on it stays on it', async ({
		page,
		baseURL
	}) => {
		// The seed's novels are books made from their entries' labels, in English
		// (`sampleEpub`, served by `readEpubFile`), so LOOK UP answers from the
		// preview's five-word English pack (`en-pack-setup.ts`). English mines
		// nothing, so the panel logs nothing; incognito keeps the reading itself
		// unwritten, and the foot reads its incognito branch.
		const entry = firstNovelChapter();
		/** The panel's own words in [lang], the dictionary's data left out. */
		const drawn = async (lang: 'en' | 'pt-BR') => {
			await page.context().addCookies([
				{ name: 'tsundoku_lang', value: lang, url: baseURL! },
				{ name: 'tsundoku_incognito', value: '1', url: baseURL! }
			]);
			// A paragraph's page: the chapter's heading sits on a page of its own.
			await page.goto(`/read/${entry}?at=1.0`);
			await expect(page.locator('html')).toHaveAttribute('lang', lang);
			await expect(page.locator('.blocks p').first()).toBeVisible({ timeout: 15_000 });
			await page.waitForLoadState('networkidle');
			const at = await page.evaluate(() => {
				const b = [...document.querySelectorAll<HTMLElement>('.blocks p')].find((e) => {
					const r = e.getBoundingClientRect();
					return r.width > 0 && r.right > 0 && r.left < innerWidth;
				});
				if (!b) throw new Error('no paragraph is on this page');
				const t = document.createTreeWalker(b, NodeFilter.SHOW_TEXT).nextNode()!;
				const r = document.createRange();
				r.setStart(t, 2);
				r.setEnd(t, 3);
				const c = r.getClientRects()[0];
				return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
			});
			// A long press selects the word, and the bar's LOOK UP opens the panel.
			await page.mouse.move(at.x, at.y);
			await page.mouse.down();
			await page.waitForFunction(() => !!document.querySelector('.sel'), null, {
				timeout: 15_000
			});
			await page.mouse.up();
			const bar = page.locator('.sb[role="toolbar"]');
			await bar.getByRole('button', { name: lang === 'en' ? 'LOOK UP' : 'CONSULTAR' }).click();
			const panel = page.getByRole('region', { name: lang === 'en' ? 'Lookup' : 'Consulta' });
			await expect(panel.locator('.words .w.on')).toBeVisible({ timeout: 15_000 });
			// The book is English, and its words are the English pack's.
			await expect(panel.locator('.words')).toHaveAttribute('lang', 'en');
			const ctx = await panel.locator('.head .ctx').innerText();
			// A word the pack holds: its senses, its part of speech, its source.
			await panel.locator('.words').getByRole('button', { name: 'large', exact: true }).click();
			await expect(panel.locator('.sense').first()).toBeVisible();
			const data = await page.addStyleTag({
				content: `[data-lookup] :is(.head .ctx, .words, .hw .lemma, .infl, .pos, .sense, .source span) { display: none !important; }`
			});
			let text = await panel.innerText();
			await data.evaluate((e) => (e as Element).remove());
			// And one it does not: the panel says so.
			await panel.locator('.words').getByRole('button', { name: 'How', exact: true }).click();
			await expect(panel.locator('.entry .offline')).toBeVisible();
			text += '\n' + (await panel.locator('.entry .offline').innerText());
			return { panel, ctx, text, words: new Set(text.match(/\p{L}{4,}/gu) ?? []) };
		};
		const en = await drawn('en');
		expect(en.ctx).toMatch(/^LOOKUP · /);
		for (const w of ['SELECT MORE', 'NOT LOGGED · NO CANDIDATES', 'INCOGNITO', 'PAGE ↗'])
			expect(en.text).toContain(w);
		expect(en.text).toContain('NOT IN THE DICTIONARY');
		const pt = await drawn('pt-BR');
		expect(pt.ctx).toMatch(/^CONSULTA · /);
		for (const w of ['SELECIONAR MAIS', 'NÃO REGISTRADA · SEM CANDIDATOS', 'ANÔNIMO', 'PÁGINA ↗'])
			expect(pt.text).toContain(w);
		expect(pt.text).toContain('NÃO ESTÁ NO DICIONÁRIO');
		await expect(pt.panel.getByRole('button', { name: 'Fechar a consulta' })).toBeVisible();
		const left = [...pt.words].filter((w) => en.words.has(w) && !Object.hasOwn(SHARED, w)).sort();
		expect(left).toEqual([]);

		// A press inside the Portuguese panel is the panel's: the page under it
		// neither turns nor closes the panel, a tap or a swipe.
		const page0 = await page.locator('.flow').evaluate((f) => f.style.transform);
		const frames = () =>
			page.evaluate(
				() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
			);
		const foot = await pt.panel.locator('.foot').boundingBox();
		await page.mouse.click(foot!.x + 8, foot!.y + foot!.height / 2);
		await frames();
		await expect(pt.panel).toBeVisible();
		await page.mouse.move(foot!.x + foot!.width - 8, foot!.y + foot!.height / 2);
		await page.mouse.down();
		await page.mouse.move(foot!.x + 8, foot!.y + foot!.height / 2, { steps: 8 });
		await page.mouse.up();
		await frames();
		await expect(pt.panel).toBeVisible();
		expect(await page.locator('.flow').evaluate((f) => f.style.transform)).toBe(page0);
	});

	test.describe('the player, its videos answered here', () => {
		// The episode's videos are answered with page.route, and the service
		// worker would answer the second visit's past the route.
		test.use({ serviceWorkers: 'block' });

		test('the player: its bars, its settings sheet and its KEYS', async ({
			page,
			context,
			baseURL
		}) => {
			// The player plays a stream, and this suite has no engine: the case
			// seeds a show of its own in the hidden root (read with reveal on, and
			// incognito, so no history is written), answers its videos with the
			// fixture clip, as highlights-anime-frame does, and deletes it below.
			// Its title's words are under four letters, so the check never reads
			// them as words.
			await revealOn(context);
			await context.addCookies([{ name: 'tsundoku_incognito', value: '1', url: baseURL! }]);
			const db = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
			const hiddenRoot = (
				db.prepare(`SELECT id FROM roots WHERE hidden = 1 LIMIT 1`).get() as { id: number }
			).id;
			const series = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, rating, added_at, path, origin_key, indexed_at, source)
						VALUES (?, 'Ao no Ki', 'anime', 0, 1, '/x/ao', 'aniyomi:998:/show/ao', 1, 'aniyomi')`
					)
					.run(hiddenRoot).lastInsertRowid
			);
			const entry = Number(
				db
					.prepare(
						`INSERT INTO entries (series_id, position, label, title, added_at, available, source_url, episode_number, season, duration_s)
						VALUES (?, 1, 'Ep. 1', 'Mi', 1, 0, '/ep/1', 1, 1, 8)`
					)
					.run(series).lastInsertRowid
			);
			db.close();
			try {
				const clip = readFileSync('tests/fixtures/video/clip.webm');
				await page.route('**/api/anime/episode/*/videos**', (route) =>
					route.fulfill({
						json: {
							entryId: entry,
							intro: null,
							ending: null,
							resolvedAt: 0,
							servers: [
								{
									n: 1,
									name: 'S1',
									qualities: [
										{
											label: '360p',
											height: 360,
											kind: 'file',
											src: `data:video/webm;base64,${clip.toString('base64')}`,
											audio: [],
											subtitles: []
										}
									]
								}
							]
						}
					})
				);
				/** What the player draws in [lang]: its bars, then the settings sheet, then KEYS. */
				const drawn = async (lang: 'en' | 'pt-BR') => {
					await context.addCookies([{ name: 'tsundoku_lang', value: lang, url: baseURL! }]);
					await page.goto(`/read/${entry}`);
					await expect(page.locator('html')).toHaveAttribute('lang', lang);
					await page.waitForFunction(() => {
						const v = document.querySelector('video');
						return !!v && v.duration > 7 && v.readyState >= 2;
					});
					await page.evaluate(() => document.querySelector('video')!.pause());
					await expect(page.locator('.player')).toHaveClass(/chrome/);
					let text = await page.locator('.player').innerText();
					// The stream's cell: the bar's wide one, or a portrait screen's small one.
					await page
						.locator('.cells .cell.grow, button.small')
						.filter({ visible: true })
						.first()
						.click();
					const sheet = page.getByRole('dialog');
					await expect(sheet).toBeVisible();
					text += '\n' + (await sheet.innerText());
					await page.keyboard.press('Escape');
					await expect(sheet).toHaveCount(0);
					await page.keyboard.press('?');
					await expect(sheet).toBeVisible();
					text += '\n' + (await sheet.innerText());
					await page.keyboard.press('Escape');
					return { text, words: new Set(text.match(/\p{L}{4,}/gu) ?? []) };
				};
				const en = await drawn('en');
				const pt = await drawn('pt-BR');
				// The Portuguese is drawn at all: the settings sheet's QUALITY row and KEYS.
				expect(pt.text).toContain('QUALIDADE');
				expect(pt.text).toContain('TECLAS');
				expect(en.text).toContain('KEYS');
				// The one quality's line: UP and TO are under four letters, so the
				// sweep cannot see them, and the line itself is read.
				expect(en.text).toContain('UP TO 360P');
				expect(pt.text).toContain('ATÉ 360P');
				const allow = {
					...SHARED,
					ANIME: 'a kind, the same word',
					player: 'the glossary keeps it',
					Volume: 'the same word',
					// KEYS' key caps are the keys' own names, as printed on a keyboard.
					ENTER: 'a key cap',
					SPACE: 'a key cap'
				};
				const left = [...pt.words]
					.filter((w) => en.words.has(w) && !Object.hasOwn(allow, w))
					.sort();
				expect(left).toEqual([]);
			} finally {
				const clean = new Database(process.env.PLAYWRIGHT_DATABASE_PATH!);
				clean.prepare(`DELETE FROM series WHERE id = ?`).run(series);
				clean.close();
			}
		});
	});
});
