/**
 * An answer that takes a minute, in the web edition (doc/WEB-EDITION.md, "Kept
 * awake while it answers"). A page's request reaches the tab's server through
 * the service worker, and its body can wait on a slow source after its head
 * has gone. Firefox ended the worker `dom.serviceWorkers.idle_timeout` (30 s)
 * after its last event, there mid-body, and the page's answer ended cleanly
 * without the rest. The leading tab now says `awake` every 10 s while an answer
 * is open, and the worker holds itself up until none is.
 *
 * The source is the anime stand-in of web/tests/video/world.ts, its engine
 * holding the source's list for as long as the case says once the source is
 * installed. Run in Chromium and Firefox; the case with Firefox's limits made
 * short runs in Firefox alone.
 */
import { expect, test } from '@playwright/test';
import { fetcherBrowser, type FakeSite } from './extension';
import {
	SHOWS,
	SOURCE,
	animeEngine,
	animeRepo,
	inATab,
	installAnime,
	type AnimeEngine
} from './video/world';

test.setTimeout(420_000);

/** Firefox's own limits for a worker, given to its launch; nothing else of a made-up site. */
const limits = (prefs: Record<string, number>): FakeSite => ({
	asked: [],
	route: async () => {},
	firefoxPrefs: prefs,
	close: () => {}
});

/**
 * The source installed, then its list held `holdMs`: the source's page data
 * waits that long for it, its head already sent.
 */
async function heldAnswer(
	{ baseURL, browserName }: { baseURL: string | undefined; browserName: string },
	name: string,
	holdMs: number,
	prefs?: Record<string, number>
) {
	const repo = await animeRepo();
	const engine: AnimeEngine = animeEngine();
	let hold = 0;
	const real = engine.handle.bind(engine);
	engine.handle = async (head, body) => {
		if (hold && Buffer.from(body, 'base64').toString().includes('"getPopularAnime"'))
			await new Promise((r) => setTimeout(r, hold));
		return real(head, body);
	};
	const browser = await fetcherBrowser(
		baseURL,
		`long-answer-${name}`,
		browserName,
		prefs ? limits(prefs) : undefined
	);
	const { page } = browser;
	page.setDefaultTimeout(60_000);
	try {
		await inATab(browser.context, engine);
		await installAnime(page, repo.address);
		hold = holdMs;
		// The page's own request, as a stuck plugin's search was seen: its head
		// comes at once and its body waits on the source. A request the router
		// makes for a link was not ended the same way in Firefox.
		const started = Date.now();
		const answer = await page.evaluate(
			(path) => fetch(path).then((r) => r.text()),
			`/browse/${SOURCE.id}/__data.json`
		);
		// Whole, and after the hold: a body cut where the worker was ended ends
		// cleanly, with no error, and without the list.
		expect(answer).toContain(SHOWS.mp4);
		expect(Date.now() - started).toBeGreaterThanOrEqual(holdMs);
	} catch (e) {
		console.log(browser.report());
		throw e;
	} finally {
		await browser.close();
		repo.close();
	}
}

test('a source that answers after a minute: its list arrives whole', async ({
	baseURL,
	browserName
}) => {
	await heldAnswer({ baseURL, browserName }, 'minute', 60_000);
});

test('Firefox ending an idle worker after 15 s: a list held 45 s still arrives', async ({
	baseURL,
	browserName
}) => {
	test.skip(browserName !== 'firefox', 'the limits are Firefox’s own');
	await heldAnswer({ baseURL, browserName }, 'short', 45_000, {
		// Past the leader's 10 s between two `awake`s, and short of the hold.
		'dom.serviceWorkers.idle_timeout': 15_000,
		'dom.serviceWorkers.idle_extended_timeout': 15_000
	});
});
