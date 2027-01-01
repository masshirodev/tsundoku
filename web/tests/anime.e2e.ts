/**
 * An episode played online in the web edition (doc/ANIME.md, "In a tab and on
 * THIS PHONE"), where no program can be started and every hop holds an answer
 * whole: HLS through hls.js and a plain MP4, from a source that does not exist
 * (web/tests/video/world.ts says how its engine is like the real one, and how
 * it is not). Each plays, seeks ahead and back, draws its subtitles, and goes
 * on from its place after a reload; then what a player meets when hosts turn it
 * away, what the edition leaves out, a clip of a kept episode and one of a
 * stream, and the bytes, counted.
 *
 * The same walk runs once as the phone app sees it, its bridge stood in for.
 *
 * It needs the development fetcher (`yarn run build:fetcher --dev`), for the
 * repository, and no engine jar.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import { VIDEO_SLICE } from '../engine-port.js';
import { fetcherBrowser, type FakeSite } from './extension';
import {
	MP4_BYTES,
	SEGMENT_BYTES,
	SHOWS,
	SOURCE,
	animeEngine,
	animeRepo,
	clock,
	forgetLandings,
	inATab,
	inTheApp,
	installAnime,
	landsAt,
	lineFits,
	playFirst,
	plays,
	up,
	type AnimeEngine,
	type Show
} from './video/world';

// Under load a walk of this length takes minutes.
test.setTimeout(600_000);

type World = { page: Page; engine: AnimeEngine };

/**
 * Firefox's player reads a file this short ahead to its end within seconds (an
 * MP4 of 32 MB: all 16 slices, buffered 0 to 60 s, before 8 s were played),
 * where Chromium stops near 10 MB. A case about what is asked after the
 * first seconds keeps Firefox to ten seconds ahead, as a longer episode would.
 * Only the prefs are given: the "site" answers nothing.
 */
const shortReadahead: FakeSite = {
	asked: [],
	route: async () => {},
	firefoxPrefs: { 'media.cache_readahead_limit': 10, 'media.cache_resume_threshold': 5 },
	close: () => {}
};

/** A browser with the source installed, and whatever goes wrong printed. */
async function world(
	{ baseURL, browserName }: { baseURL: string | undefined; browserName: string },
	name: string,
	run: (w: World) => Promise<void>,
	{ readahead = 'browser' }: { readahead?: 'browser' | 'short' } = {}
) {
	const repo = await animeRepo();
	const engine = animeEngine();
	const browser = await fetcherBrowser(
		baseURL,
		`anime-${name}`,
		browserName,
		readahead === 'short' ? shortReadahead : undefined
	);
	try {
		await inATab(browser.context, engine);
		const { page } = browser;
		page.setDefaultTimeout(60_000);
		await installAnime(page, repo.address);
		await run({ page, engine });
	} catch (e) {
		console.log(browser.report());
		console.log(JSON.stringify(engine.videos.slice(-40)));
		throw e;
	} finally {
		await browser.close();
		repo.close();
	}
}

/** The controls drawn, as a mouse over the picture draws them. */
async function wake(page: Page) {
	await page.mouse.move(300, 250);
	await page.mouse.move(310, 255);
}

/**
 * What the server says of this episode's clips: the list, and a KEEP of 1 s
 * to 3 s asked straight, as no MARK IN would.
 */
const clipsAsked = (page: Page) =>
	page.evaluate(async () => {
		const entry = Number(location.pathname.split('/')[2]);
		const r = await fetch(`/api/highlights/clips?entry=${entry}`);
		const kept = await fetch('/api/highlights/clips', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ entry, from: 1, to: 3 })
		});
		return { listed: [r.status, await r.json()], kept: kept.status };
	});

/** The phone's MARK IN cell says [words] on one line, whole: [lines, fits]. */
async function markInFits(page: Page, words: string) {
	const cell = page.locator('.pmarks button').first();
	await expect(cell).toHaveText(words);
	return cell.evaluate((el) => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
		return [lines.size, el.scrollWidth <= el.clientWidth];
	});
}

/**
 * The offline band (not the one saying what this browser cannot play): ○
 * OFFLINE, and [words] on its right, read off the band itself and in view.
 * Answers the words' [lines, fits], as `markInFits` does.
 */
async function offlineBand(page: Page, words: string) {
	const band = page.locator('.player .offband:not([data-cannot])');
	await expect(band).toBeInViewport();
	await expect(band.locator('div').first()).toHaveText('○ OFFLINE');
	const said = band.locator('.mut');
	await expect(said).toHaveText(words);
	return said.evaluate((el) => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
		const band = el.parentElement!;
		return [lines.size, el.scrollWidth <= el.clientWidth && band.scrollWidth <= band.clientWidth];
	});
}

/** The bar, pressed at a part of its length, as a seek is made with a mouse. */
async function seekTo(page: Page, part: number) {
	await wake(page);
	const bar = page.locator('.track[role="slider"]:visible');
	const box = (await bar.boundingBox())!;
	await forgetLandings(page);
	await page.mouse.click(box.x + box.width * part, box.y + box.height / 2);
}

/** The place saved after 15 s of playing, once the server has it: the first is at the start. */
const isSave = (e: { kind: string; durationMs: number }) =>
	e.kind === 'page' && e.durationMs > 10_000;
const saves = (page: Page) =>
	page.waitForResponse(
		(r) => r.url().endsWith('/api/reading') && isSave(r.request().postDataJSON()) && r.ok(),
		{ timeout: 180_000 }
	);

/** Plays, seeks both ways, reads its subtitles, and goes on from its place after a reload. */
async function walk({ page, engine }: World, show: Show, { app = false } = {}) {
	const saved = saves(page);
	await playFirst(page, show);
	await plays(page);
	await lineFits(page);

	// Ahead, past anything fetched by now, and back.
	await seekTo(page, 0.6);
	await landsAt(page, 36);
	await lineFits(page);
	await seekTo(page, 0.04);
	await landsAt(page, 2.4);
	await lineFits(page);
	await saved;
	// Not near the end: an episode flows into the next, which would be asked for.
	await seekTo(page, 0.45);
	await landsAt(page, 27);

	// The tab starts all over, its server's tokens and its engine's forgotten
	// with it. The place is the one it was left at, seconds after the last save.
	await page.locator('video').evaluate((v: HTMLVideoElement) => v.pause());
	const at = await clock(page);
	const before = engine.videos.length;
	let start = () => {};
	if (!app) engine.starting = new Promise((ok) => (start = ok));
	// The app's engine is up before the page, so what the last visit kept is
	// still on its way when the videos could be there: held, it must be waited for.
	if (app)
		await page.addInitScript(() => {
			const real = window.fetch.bind(window);
			window.fetch = async (input, init) => {
				if (String(input).endsWith('/api/reading')) await new Promise((r) => setTimeout(r, 2000));
				return real(input, init);
			};
		});
	await page.reload();
	if (!app) {
		// The videos are held while the engine starts, and the player says it is
		// looking; that ends in the picture.
		await expect(page.locator('.player')).toContainText('FINDING THE VIDEO', { timeout: 60_000 });
		start();
	}
	await landsAt(page, at);
	expect(engine.videos.length).toBeGreaterThan(before);
	// No token of the old engine's was asked for, and only this episode's videos
	// ever were: none for another's picture, none for the season's fingerprints.
	expect(engine.videos.filter((v) => v.status === 404)).toEqual([]);
	expect(new Set(engine.resolved)).toEqual(new Set([`/ep/${show}/1`]));
}

/** The most a `/video/` call was answered with: every hop holds it whole. */
const largest = (engine: AnimeEngine) => Math.max(...engine.videos.map((v) => v.bytes));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('an HLS episode plays, seeks, draws its subtitles and goes on after a reload', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'hls', async (w) => {
		await walk(w, 'hls');
		const { page, engine } = w;
		expect(largest(engine)).toBe(VIDEO_SLICE);

		// A segment longer than two slices, asked for as hls.js does: every byte,
		// and a 200 that says it is all of it.
		const got = await page.evaluate(async () => {
			const entry = location.pathname.split('/')[2];
			const list = await (await fetch(`/api/anime/episode/${entry}/videos`)).json();
			const playlist = await (await fetch(list.servers[0].qualities[0].src)).text();
			const segment = playlist.split('\n').find((l) => l && !l.startsWith('#'))!;
			const res = await fetch(segment);
			const bytes = await res.arrayBuffer();
			const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
			return {
				status: res.status,
				length: bytes.byteLength,
				hash: [...hash].map((b) => b.toString(16).padStart(2, '0')).join('')
			};
		});
		expect(got).toEqual({
			status: 200,
			length: SEGMENT_BYTES,
			hash: sha(engine.host('/hls/360/0.m4s'))
		});

		// A pointer resting on the bar shows its time and fetches no second
		// picture: the lowest quality, which nothing has asked for yet.
		await wake(page);
		const bar = (await page.locator('.track[role="slider"]:visible').boundingBox())!;
		await page.mouse.move(bar.x + bar.width * 0.8, bar.y + bar.height / 2);
		await page.mouse.move(bar.x + bar.width * 0.9, bar.y + bar.height / 2);
		await expect(page.locator('.tip:visible')).toContainText('0:54');
		await page.waitForTimeout(1500);
		expect(engine.videos.filter((v) => v.url.includes('180'))).toEqual([]);

		// The sheet: each server, and the qualities of the one playing.
		await seekTo(page, 0.2);
		await landsAt(page, 12);
		await wake(page);
		await page.locator('.cells .cell.grow').click();
		const sheet = page.locator('.sheet');
		await expect(sheet.locator('.li')).toHaveCount(2);
		await expect(sheet.locator('.li').first()).toContainText('LANTERN');
		await expect(sheet.locator('.li').nth(1)).toContainText('HARBOUR');
		const at = await clock(page);
		await forgetLandings(page);
		const asked = engine.videos.length;
		await sheet.getByRole('button', { name: '360P', exact: true }).click();
		// The lower one is read by byte ranges of one file.
		await expect
			.poll(() => engine.videos.slice(asked).map((v) => new URL(v.url).pathname))
			.toContain('/hls/hls-180.mp4');
		// Where it was when the cell was pressed, which is after it was looked at.
		await landsAt(page, at + 10, 10.5);
	}));

test('an MP4 episode plays, seeks, draws its subtitles and goes on after a reload', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'mp4', async (w) => {
		const { page, engine } = w;
		await playFirst(page, 'mp4');
		await plays(page);
		// A few seconds in, the file came a slice at a time and no byte of it
		// twice. How far ahead is the player's: Chromium asked 5 slices (10 MB),
		// Firefox all 16 (the whole 32 MB, `shortReadahead`), so the whole file
		// is the bound, not a part of it.
		const asked = engine.videos.filter((v) => v.url.endsWith('.mp4'));
		expect(largest(engine)).toBe(VIDEO_SLICE);
		expect(asked.length).toBeGreaterThan(1);
		expect(asked.reduce((sum, v) => sum + v.bytes, 0)).toBeLessThanOrEqual(MP4_BYTES);
		await page.goto('/');
		await up(page);
		await walk(w, 'mp4');
		expect(largest(engine)).toBe(VIDEO_SLICE);
		// Its video is a file too, but a stream's: offline it plays only what has loaded.
		await page.context().setOffline(true);
		try {
			await offlineBand(page, 'WHAT HAS LOADED STILL PLAYS');
		} finally {
			await page.context().setOffline(false);
		}
	}));

test('SETTINGS’ QUALITY is the one asked for, and a streamed episode’s MARK IN is lit while the tab is online', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'quality', async ({ page, engine }) => {
		await page.goto('/settings?section=watching');
		const low = page
			.getByRole('region', { name: 'WATCHING' })
			.getByRole('button', { name: '360P' });
		await low.click();
		await expect(low).toHaveAttribute('aria-pressed', 'true');
		await playFirst(page, 'hls');
		await plays(page);
		// The better one's playlist is read for the episode's length (AniSkip
		// wants it), and none of its picture.
		const asked = engine.videos.map((v) => new URL(v.url).pathname);
		expect(asked).toContain('/hls/hls-180.mp4');
		expect(asked.filter((p) => p.startsWith('/hls/360/'))).toEqual([]);

		// A tab clips a stream from the stream, while it can be read.
		await wake(page);
		const lit = page.locator('.cells').getByRole('button', { name: 'Mark in', exact: true });
		await expect(lit).toHaveText('MARK IN');
		await expect(lit).not.toHaveAttribute('aria-disabled', 'true');
		// The server answers for the clips it has none of, and takes one of the stream.
		expect(await clipsAsked(page)).toEqual({ listed: [200, []], kept: 202 });

		// With the network off the stream can't be read, and a stream is all there is.
		await page.context().setOffline(true);
		try {
			await wake(page);
			const mark = page.getByRole('button', { name: 'Mark in: NOT KEPT HERE' });
			await expect(mark.locator('visible=true')).toHaveAttribute('aria-disabled', 'true');
			// I marks nothing, so there is no range for O and ENTER.
			await page.keyboard.press('i');
			await page.keyboard.press('o');
			await page.keyboard.press('Enter');
			await expect(page.getByRole('button', { name: /^Mark in at/ })).toHaveCount(0);
			// On a phone held upright it is a third of a 360 px row: one line, whole.
			await page.setViewportSize({ width: 360, height: 780 });
			expect(await markInFits(page, 'NOT KEPT HERE')).toEqual([1, true]);
			// The band says a stream plays what has loaded, on one line there too.
			expect(await offlineBand(page, 'WHAT HAS LOADED STILL PLAYS')).toEqual([1, true]);
		} finally {
			await page.context().setOffline(false);
		}
	}));

test('hosts that turn the video away are named, and the last one ends at NO SERVER', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'refused', async ({ page, engine }) => {
		await playFirst(page, 'refused');
		const notice = page.locator('.panel.servers');
		await expect(notice).toContainText('STOPPED SENDING');
		const middle = page.locator('.player .imid');
		await expect(middle).toContainText('NO SERVER ANSWERED');
		await expect(middle.locator('.prose')).toContainText(
			'none of them sent video: 1 was refused by its host, 1 has a host over its limit and 1 sent'
		);
		// Each of the three was tried, and the list asked afresh once.
		const tried = new Set(engine.videos.map((v) => new URL(v.url).pathname));
		expect(tried).toEqual(new Set(['/refused.mp4', '/limit.m3u8', '/page.mp4']));
		expect(engine.resolved).toEqual(['/ep/refused/1', '/ep/refused/1']);
	}));

test('a host that ignores Range is played from the whole it sends, asked for once', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'whole', async ({ page, engine }) => {
		await playFirst(page, 'whole');
		await plays(page);
		const whole = engine.videos.filter((v) => v.url.endsWith('/whole.mp4'));
		expect(new Set(whole.map((v) => [v.status, v.bytes].join()))).toEqual(
			new Set([`200,${engine.host('/whole.mp4').length}`])
		);
	}));

test('a FINISH the last visit kept is not logged again when the episode is watched once more', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'finish', async ({ page }) => {
		const finished: number[] = [];
		page.on('request', (r) => {
			if (!r.url().endsWith('/api/reading') || r.method() !== 'POST') return;
			const e = r.postDataJSON() as { kind: string; entryId: number };
			if (e.kind === 'finish') finished.push(e.entryId);
		});
		const opened = page.waitForRequest(
			(r) => r.url().endsWith('/api/reading') && r.postDataJSON().kind === 'open'
		);
		await playFirst(page, 'mp4');
		await plays(page);
		const event = (await opened).postDataJSON() as { entryId: number };
		// As a tab closed on the episode's last second leaves it (src/lib/cache/pending.ts).
		await page.evaluate((e) => {
			const body = JSON.stringify({
				...e,
				// An id of its own: the open's id again is a repeat the workstation records once.
				id: 'kept-finish',
				kind: 'finish',
				page: 59,
				at: Date.now()
			});
			localStorage.setItem('tsundoku.pending', JSON.stringify([body]));
		}, event);
		await page.reload();
		await plays(page);
		expect(finished).toEqual([event.entryId]);
		// To its end, so far that it flows into the next episode.
		const here = page.url();
		await seekTo(page, 0.95);
		await expect.poll(() => page.url(), { timeout: 60_000 }).not.toBe(here);
		expect(finished).toEqual([event.entryId]);
	}));

test('a tab that plays on from another’s server asks afresh when that tab closes', async ({
	baseURL,
	browserName
}) =>
	world(
		{ baseURL, browserName },
		'lead',
		async ({ page, engine }) => {
			// This tab leads; another plays through it.
			const other = await page.context().newPage();
			other.setDefaultTimeout(60_000);
			await playFirst(other, 'mp4');
			await plays(other);
			await page.close();
			// The new leader's server and engine know none of the old addresses.
			await up(other);
			await seekTo(other, 0.7);
			await landsAt(other, 42);
			expect(engine.resolved).toEqual(['/ep/mp4/1', '/ep/mp4/1']);
		},
		{ readahead: 'short' }
	));

/**
 * The show's Episode 1 kept in this tab (doc/ANIME.md, "Downloading", in a tab):
 * the series added, its DOWNLOAD asked for that one episode, and the file
 * waited for. Answers the episode's address in the player.
 */
async function keepFirst(
	page: Page,
	show: Show
): Promise<{ episode: string; series: string; id: number }> {
	await page.goto(`/browse/${SOURCE.id}`);
	await page
		.locator('a[href^="/downloads/source/"]', { hasText: SHOWS[show] })
		.click({ timeout: 60_000 });
	await expect(page.getByRole('heading', { name: SHOWS[show] })).toBeVisible({ timeout: 60_000 });
	await page.getByRole('button', { name: /^\+ ADD/ }).click();
	await expect(page).toHaveURL(/\/series\/\d+/, { timeout: 60_000 });
	const series = new URL(page.url()).pathname;
	// Every door that queues is there now, as for a chapter.
	await expect(
		page
			.getByRole('button', { name: /^(FIRST|NEXT|ALL|DOWNLOAD)\b/ })
			.locator('visible=true')
			.first()
	).toBeVisible();
	// The series' own way in: a new series opens on its first episode.
	const read = await page.locator('a[href^="/read/"]:visible').first().getAttribute('href');
	const id = Number(read?.split('/')[2]);
	expect(id).toBeGreaterThan(0);
	const asked = await page.evaluate(
		({ at, id }) =>
			fetch(`${at}?/download`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'x-sveltekit-action': 'true'
				},
				body: `entry=${id}`
			}).then((r) => r.text()),
		{ at: series, id }
	);
	expect(asked).toContain('success');
	// The file is there once the server answers a byte of it.
	await expect
		.poll(
			() =>
				page.evaluate(
					(id) =>
						fetch(`/api/anime/file/${id}`, { headers: { range: 'bytes=0-0' } }).then(
							(r) => r.status
						),
					id
				),
			{ timeout: 300_000, intervals: [2000] }
		)
		.toBe(206);
	return { episode: `/read/${id}`, series, id };
}

/** The offline band's words over an episode this tab kept (`words_kept_plays`). */
const KEPT_WORDS = 'KEPT IN THIS TAB · ALL PLAYS';

/** What the tab's own server answers a GET of [path] with. */
const statusOf = (page: Page, path: string) =>
	page.evaluate((path) => fetch(path).then((r) => r.status), path);

for (const show of ['hls', 'mp4'] as const)
	test(`an ${show.toUpperCase()} episode kept in a tab plays, seeks and draws its subtitles with the network off`, async ({
		baseURL,
		browserName
	}) =>
		world({ baseURL, browserName }, `keep-${show}`, async ({ page, engine }) => {
			const { episode } = await keepFirst(page, show);
			// Kept in slices: no call to the engine for a video was answered with more.
			expect(largest(engine)).toBeLessThanOrEqual(VIDEO_SLICE);
			const asked = engine.videos.length;
			await page.context().setOffline(true);
			try {
				await page.goto(episode);
				await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
				await plays(page);
				await lineFits(page);
				await seekTo(page, 0.6);
				await landsAt(page, 36);
				await lineFits(page);
				await seekTo(page, 0.1);
				await landsAt(page, 6);
				// The tab kept it, so all of it plays, and the band says so: on one
				// line of a phone held upright too.
				await page.setViewportSize({ width: 360, height: 780 });
				expect(await offlineBand(page, KEPT_WORDS)).toEqual([1, true]);
			} finally {
				await page.context().setOffline(false);
			}
			// Played from the file: the engine was asked for nothing more.
			expect(engine.videos.length).toBe(asked);
		}));

/**
 * A device that cannot decode VP9, as a Chromium tab cannot decode the HEVC
 * stream it kept: every question about `vp09` answered no, by the element and
 * by MediaSource. The picture still plays; only the answers are the device's.
 */
const refusesVp9 = (page: Page) =>
	page.addInitScript(() => {
		const no = (type: string) => /vp09/i.test(type);
		const canPlay = HTMLMediaElement.prototype.canPlayType;
		HTMLMediaElement.prototype.canPlayType = function (type: string) {
			return no(type) ? '' : canPlay.call(this, type);
		};
		const source = window.MediaSource;
		if (source) {
			const takes = source.isTypeSupported.bind(source);
			source.isTypeSupported = (type: string) => !no(type) && takes(type);
		}
	});

test('a kept episode whose picture this browser cannot show says so plainly, and one it can, or a stream, says nothing', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'cannot', async ({ page }) => {
		const { episode } = await keepFirst(page, 'mp4');
		const said = page.locator('.player .offband[data-cannot]');
		// As this browser is: it plays the kept VP9, and nothing is said.
		await page.goto(episode);
		await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
		await plays(page);
		await expect(said).toHaveCount(0);
		// A device that refuses VP9: the same file, said plainly, in the band over the picture.
		await refusesVp9(page);
		await page.goto(episode);
		await expect(said).toHaveText('THIS BROWSER CAN’T SHOW THIS FILE’S PICTURE', {
			timeout: 60_000
		});
		await expect(said).toHaveAttribute('data-cannot', 'picture');
		// The kept words never stand over a file this browser can't play whole.
		await page.context().setOffline(true);
		try {
			await offlineBand(page, 'WHAT HAS LOADED STILL PLAYS');
		} finally {
			await page.context().setOffline(false);
		}
		// A stream is untouched: the same device, an HLS episode, nothing said.
		await playFirst(page, 'hls');
		// Attached: a quality is on, and the rule has been read for it.
		await expect
			.poll(() => page.locator('.player video').evaluate((v: HTMLVideoElement) => v.currentSrc), {
				timeout: 60_000
			})
			.toMatch(/^blob:/);
		await expect(said).toHaveCount(0);
	}));

/**
 * A saved MKV's subtitle tracks, read from its `Tracks` with a walk of the
 * EBML: mediabunny reads no subtitle track back, and the browsers' CI has no
 * ffprobe. Each track's codec, its language, and whether it is the default
 * (`FlagDefault`, which Matroska reads as 1 when it is absent).
 */
function subtitleTracksOf(b: Buffer): { codec: string; language: string; default: boolean }[] {
	const vint = (at: number, id: boolean) => {
		const length = Math.clz32(b[at]) - 23;
		let value = id ? b[at] : b[at] & (0xff >> length);
		for (let i = 1; i < length; i++) value = value * 256 + b[at + i];
		return { value, length, unknown: !id && value === 2 ** (7 * length) - 1 };
	};
	const children = (from: number, to: number) => {
		const out: { id: number; data: number; end: number }[] = [];
		for (let at = from; at < to;) {
			const id = vint(at, true);
			const size = vint(at + id.length, false);
			const data = at + id.length + size.length;
			const end = size.unknown ? to : Math.min(to, data + size.value);
			out.push({ id: id.value, data, end });
			at = end;
		}
		return out;
	};
	const uint = (e: { data: number; end: number }) =>
		b.subarray(e.data, e.end).reduce((n, x) => n * 256 + x, 0);
	const text = (e: { data: number; end: number }) =>
		b.subarray(e.data, e.end).toString('latin1').replace(/\0+$/, '');
	const segment = children(0, b.length).find((e) => e.id === 0x18538067)!;
	const tracks = children(segment.data, segment.end).find((e) => e.id === 0x1654ae6b)!;
	return children(tracks.data, tracks.end)
		.filter((e) => e.id === 0xae)
		.map((entry) => {
			const kids = children(entry.data, entry.end);
			return (id: number) => kids.find((k) => k.id === id);
		})
		.filter((kid) => kid(0x83) && uint(kid(0x83)!) === 17)
		.map((kid) => ({
			codec: text(kid(0x86)!),
			language: kid(0x22b59c) ? text(kid(0x22b59c)!) : 'eng',
			default: kid(0x88) ? uint(kid(0x88)!) === 1 : true
		}));
}

/** The paused picture at [seconds], the bar's clock saying so: where a mark lands. */
async function pausedAt(page: Page, seconds: number) {
	await page.evaluate((t) => {
		const v = document.querySelector('video')!;
		v.pause();
		v.currentTime = t;
	}, seconds);
	await expect
		.poll(() => page.locator('.scrubrow .e:visible').first().textContent(), { timeout: 10_000 })
		.toBe(`0:${String(Math.floor(seconds)).padStart(2, '0')}`);
	await wake(page);
}

test('a kept episode’s clip is made in the tab from the key frame before MARK IN, plays, and is saved', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'clip', async ({ page }) => {
		const { episode } = await keepFirst(page, 'mp4');
		await page.goto(episode);
		await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
		await plays(page);
		// A second past the key frame at 12.007 (one each 2 s from 0.007), to 20.
		await pausedAt(page, 13);
		const bar = page.locator('.cells');
		await expect(bar.getByRole('button', { name: 'Mark in', exact: true })).toHaveText('MARK IN');
		await page.keyboard.press('i');
		await expect(bar.getByRole('button', { name: /Mark in at 0:13/ })).toBeVisible();
		await pausedAt(page, 20);
		await page.keyboard.press('o');
		await bar.getByRole('button', { name: /^KEEP/ }).click();
		// The band reads the row: from the key frame, 7.993 s.
		const band = page.locator('.clipband');
		await expect(band).toContainText('CLIP KEPT · 0:07', { timeout: 120_000 });
		await expect(band).toContainText('0:12–0:20');
		const open = await band.getByRole('link', { name: 'OPEN →' }).getAttribute('href');
		const id = Number(/open=(\d+)/.exec(open!)![1]);

		// What the <video> itself asks of the copy, where Playwright sees it.
		const played: string[] = [];
		page.on('response', (r) => {
			if (r.url().includes(`/api/highlights/${id}/copy`) && r.request().resourceType() === 'media')
				played.push(`${r.status()} ${r.headers()['content-range'] ?? 'whole'}`);
		});
		await page.goto(open!);
		const video = page.locator('.clip video');
		await expect(video).toHaveAttribute('poster', /still/);
		// The still is the WebP the tab drew, in both browsers.
		expect(
			await page.evaluate(
				async (src) => {
					const r = await fetch(src);
					return [r.status, r.headers.get('content-type')];
				},
				(await video.getAttribute('poster'))!
			)
		).toEqual([200, 'image/webp']);
		await video.evaluate(async (v: HTMLVideoElement) => {
			v.muted = true;
			await v.play();
		});
		await expect
			.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
			.toBeGreaterThan(1);
		expect(
			await video.evaluate((v: HTMLVideoElement) => Math.abs(v.duration - 7.993))
		).toBeLessThan(0.1);

		// The copy answers byte ranges through the tab's relay: a bounded one as
		// asked, an open one with what is left (far under a slice here), and 416 past it.
		const ranges = await page.evaluate(
			async (src) => {
				const whole = new Uint8Array(await (await fetch(src)).arrayBuffer());
				const part = await fetch(src, { headers: { range: 'bytes=100-199' } });
				const bytes = new Uint8Array(await part.arrayBuffer());
				const open = await fetch(src, { headers: { range: 'bytes=0-' } });
				const past = await fetch(src, { headers: { range: `bytes=${whole.length}-` } });
				return {
					size: whole.length,
					part: [part.status, part.headers.get('content-range')],
					same: bytes.length === 100 && bytes.every((b, i) => b === whole[100 + i]),
					open: [
						open.status,
						open.headers.get('content-range'),
						(await open.arrayBuffer()).byteLength
					],
					past: [past.status, past.headers.get('content-range')]
				};
			},
			(await video.getAttribute('src'))!
		);
		expect(ranges).toEqual({
			size: ranges.size,
			part: [206, `bytes 100-199/${ranges.size}`],
			same: true,
			open: [206, `bytes 0-${ranges.size - 1}/${ranges.size}`, ranges.size],
			past: [416, `bytes */${ranges.size}`]
		});
		// Both browsers report the <video>'s own ask, answered through the service worker.
		expect(played).toContain(`206 bytes 0-${ranges.size - 1}/${ranges.size}`);
		// And the clip seeks, and plays on from there.
		await video.evaluate(async (v: HTMLVideoElement) => {
			v.pause();
			const seeked = new Promise((done) => v.addEventListener('seeked', done, { once: true }));
			v.currentTime = 5;
			await seeked;
			await v.play();
		});
		await expect
			.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
			.toBeGreaterThan(5.3);

		// Its subtitles play with it: the kept sidecar is the <video>'s one track,
		// served beside the copy and cut to the clip (Line 2 runs 10 to 19.9 s in the
		// episode, so 0 to 7.893 in a clip from 12.007 to 20).
		const track = await video.evaluate((v: HTMLVideoElement) => {
			const t = v.textTracks[0];
			return {
				count: v.textTracks.length,
				language: t?.language,
				label: t?.label,
				mode: t?.mode,
				isDefault: v.querySelector('track')?.default
			};
		});
		// EN showed at KEEP, so it is the default, and shows here too.
		expect(track).toEqual({
			count: 1,
			language: 'en',
			label: 'EN',
			mode: 'showing',
			isDefault: true
		});
		const cues = await video.evaluate(async (v: HTMLVideoElement) => {
			const t = v.textTracks[0];
			const el = v.querySelector('track')!;
			// Loaded, or failed: a track that never came has no cues to read.
			if (el.readyState < 2)
				await new Promise((done) => {
					el.addEventListener('load', done, { once: true });
					el.addEventListener('error', done, { once: true });
				});
			v.pause();
			const seeked = new Promise((done) => v.addEventListener('seeked', done, { once: true }));
			v.currentTime = 3;
			await seeked;
			return {
				all: [...(t.cues ?? [])].map((c) => [(c as VTTCue).text, c.startTime, c.endTime]),
				active: [...(t.activeCues ?? [])].map((c) => (c as VTTCue).text)
			};
		});
		expect(cues.all.map(([text]) => text)).toEqual(['Line 2']);
		expect(cues.all[0][1]).toBe(0);
		expect(Number(cues.all[0][2])).toBeCloseTo(20 - 12.007 - 0.1, 2);
		expect(cues.active).toEqual(['Line 2']);

		// SAVE CLIP hands the MKV over; its length, read from the file, is from the key frame.
		const saved = page.waitForEvent('download');
		await page.getByRole('link', { name: 'SAVE CLIP' }).click();
		const file = await (await saved).path();
		const bytes = readFileSync(file);
		const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
		const seconds = await input.computeDuration();
		const first = await new EncodedPacketSink(
			(await input.getPrimaryVideoTrack())!
		).getFirstPacket();
		input.dispose();
		expect(bytes.readUInt32BE(0)).toBe(0x1a45dfa3);
		expect(Math.abs(seconds - (20 - 12.007))).toBeLessThan(0.1);
		expect(first!.timestamp).toBe(0);
		expect(id).toBeGreaterThan(0);
		// Its subtitle is inside it, as SubRip, which every player reads: EN, the default.
		expect(subtitleTracksOf(bytes)).toEqual([
			{ codec: 'S_TEXT/UTF8', language: 'eng', default: true }
		]);

		// A second clip of the same episode, kept with no subtitle showing (C turns
		// EN off): its row's `track` is null, so its sidecar is no default.
		await page.goto(episode);
		await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
		await plays(page);
		await page.keyboard.press('c');
		// A second past the key frame at 24.007, to 30.
		await pausedAt(page, 25);
		await page.keyboard.press('i');
		await expect(bar.getByRole('button', { name: /Mark in at 0:25/ })).toBeVisible();
		await pausedAt(page, 30);
		await page.keyboard.press('o');
		const asked = page.waitForRequest(
			(r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/highlights/clips'
		);
		await bar.getByRole('button', { name: /^KEEP/ }).click();
		expect((await asked).postDataJSON().subtitle ?? null).toBeNull();
		await expect(band).toContainText('0:24–0:30', { timeout: 120_000 });
		await expect(band).toContainText('CLIP KEPT');
		const other = Number(
			/open=(\d+)/.exec(
				(await band.getByRole('link', { name: 'OPEN →' }).getAttribute('href'))!
			)![1]
		);
		expect(other).not.toBe(id);

		// Each open clip has its own <video>, which picks its own default: moving
		// between them in the list (a navigation in the page) keeps no track showing
		// that the clip opened has not chosen.
		const shown = () =>
			video.evaluate((v: HTMLVideoElement) => ({
				src: v.getAttribute('src'),
				count: v.textTracks.length,
				showing: [...v.textTracks].map((t) => t.mode === 'showing'),
				defaults: [...v.querySelectorAll('track')].map((t) => t.default)
			}));
		const clipOf = (n: number) => ({
			src: expect.stringContaining(`/api/highlights/${n}/copy`),
			count: 1
		});
		await page.goto(open!);
		await expect.poll(shown).toEqual({ ...clipOf(id), showing: [true], defaults: [true] });
		await page.locator(`.hl[data-highlight="${other}"]`).click();
		await expect(page).toHaveURL(new RegExp(`open=${other}\\b`));
		await expect.poll(shown).toEqual({ ...clipOf(other), showing: [false], defaults: [false] });
		await page.locator(`.hl[data-highlight="${id}"]`).click();
		await expect(page).toHaveURL(new RegExp(`open=${id}\\b`));
		await expect.poll(shown).toEqual({ ...clipOf(id), showing: [true], defaults: [true] });

		// The second clip saved: its subtitle inside it too, and no default, as on the page.
		await page.locator(`.hl[data-highlight="${other}"]`).click();
		await expect(page).toHaveURL(new RegExp(`open=${other}\\b`));
		const second = page.waitForEvent('download');
		await page.getByRole('link', { name: 'SAVE CLIP' }).click();
		expect(subtitleTracksOf(readFileSync(await (await second).path()))).toEqual([
			{ codec: 'S_TEXT/UTF8', language: 'eng', default: false }
		]);
	}));

test('a streamed episode’s clip is made in the tab from the stream, a slice at a time, and plays', async ({
	baseURL,
	browserName
}) =>
	world(
		{ baseURL, browserName },
		'stream-clip',
		async ({ page, engine }) => {
			await playFirst(page, 'mp4');
			await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
			await plays(page);
			const episode = new URL(page.url()).pathname;
			// A second past the stream's key frame at 12 (one each 2 s from 0), to 20.
			await pausedAt(page, 13);
			const bar = page.locator('.cells');
			await page.keyboard.press('i');
			await expect(bar.getByRole('button', { name: /Mark in at 0:13/ })).toBeVisible();
			await pausedAt(page, 20);
			await page.keyboard.press('o');
			await bar.getByRole('button', { name: /^KEEP/ }).click();
			const band = page.locator('.clipband');
			await expect(band).toContainText('CLIP KEPT · 0:08', { timeout: 120_000 });
			await expect(band).toContainText('0:12–0:20');
			const open = await band.getByRole('link', { name: 'OPEN →' }).getAttribute('href');
			const id = Number(/open=(\d+)/.exec(open!)![1]);

			// It plays on HIGHLIGHTS, 8 s, with the stream's subtitles cut to it.
			await page.goto(open!);
			const video = page.locator('.clip video');
			await expect(video).toHaveAttribute('src', new RegExp(`/api/highlights/${id}/copy`));
			await video.evaluate(async (v: HTMLVideoElement) => {
				v.muted = true;
				await v.play();
			});
			await expect
				.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
				.toBeGreaterThan(1);
			expect(await video.evaluate((v: HTMLVideoElement) => Math.abs(v.duration - 8))).toBeLessThan(
				0.1
			);
			const cues = await video.evaluate(async (v: HTMLVideoElement) => {
				const el = v.querySelector('track');
				if (!el) return null;
				if (el.readyState < 2)
					await new Promise((done) => {
						el.addEventListener('load', done, { once: true });
						el.addEventListener('error', done, { once: true });
					});
				return [...(v.textTracks[0].cues ?? [])].map((c) => [
					(c as VTTCue).text,
					c.startTime,
					c.endTime
				]);
			});
			// Line 2 runs 10 to 19.9 s in the episode: 0 to 7.9 in a clip from 12 to 20.
			expect(cues).toEqual([['Line 2', 0, expect.closeTo(7.9, 2)]]);

			// What the cut asks of the host, with no player reading beside it: a KEEP
			// of 30.5 to 37 asked straight. The 32 MB file is read a slice at a time:
			// its first (what the video is), then from the range's place on (the key
			// frame at 30 is half way in), never what lies between, never the whole.
			await page.goto('/');
			const before = engine.videos.length;
			const entry = Number(episode.split('/')[2]);
			const kept = await page.evaluate(async (entry) => {
				const r = await fetch('/api/highlights/clips', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ entry, from: 30.5, to: 37 })
				});
				return r.status;
			}, entry);
			expect(kept).toBe(202);
			await expect
				.poll(
					() =>
						page.evaluate(async (entry) => {
							const r = await fetch(`/api/highlights/clips?entry=${entry}`);
							const jobs = (await r.json()) as { from: number; step: string }[];
							return jobs.find((j) => j.from > 29)?.step;
						}, entry),
					{ timeout: 120_000 }
				)
				.toBe('made');
			const cut = engine.videos.slice(before).filter((v) => v.url.endsWith('.mp4'));
			expect(Math.max(...cut.map((v) => v.bytes))).toBeLessThanOrEqual(VIDEO_SLICE);
			console.log(`stream clip: ${JSON.stringify(cut.map((v) => v.range))}`);
			const starts = cut.map((v) => Number(/^bytes=(\d+)-/.exec(v.range ?? '')?.[1]));
			expect(starts[0]).toBe(0);
			// A slice before the key frame's share, for the index's rounding: no earlier.
			expect(Math.min(...starts.slice(1))).toBeGreaterThan((30 / 60) * MP4_BYTES - 2 * VIDEO_SLICE);
			expect(cut.reduce((sum, v) => sum + v.bytes, 0)).toBeLessThan(MP4_BYTES);
		},
		{ readahead: 'short' }
	));

test.describe('as the phone app sees it', () => {
	test.skip(({ browserName }) => browserName !== 'chromium', 'the app’s WebView is a Chromium');
	test.use({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });

	for (const show of ['hls', 'mp4'] as const)
		test(`an episode plays on THIS PHONE: ${show}`, async ({ context, page }) => {
			const repo = await animeRepo();
			const engine = animeEngine();
			try {
				await inTheApp(context, engine);
				page.setDefaultTimeout(60_000);
				await installAnime(page, repo.address);
				await walk({ page, engine }, show, { app: true });
				expect(largest(engine)).toBe(VIDEO_SLICE);
			} finally {
				repo.close();
			}
		});

	test('THIS PHONE’s MARK IN says so, on one line, and no clip is made', async ({
		context,
		page
	}) => {
		const repo = await animeRepo();
		const engine = animeEngine();
		try {
			await inTheApp(context, engine);
			page.setDefaultTimeout(60_000);
			await installAnime(page, repo.address);
			await playFirst(page, 'mp4');
			await plays(page);
			await wake(page);
			// Held upright, the marks are a row of their own under the scrubber.
			expect(await markInFits(page, 'NOT ON THIS PHONE')).toEqual([1, true]);
			await expect(page.locator('.pmarks button').first()).toHaveAttribute('aria-disabled', 'true');
			await page.keyboard.press('i');
			await page.keyboard.press('o');
			await page.keyboard.press('Enter');
			await expect(page.getByRole('button', { name: /^Mark in at/ })).toHaveCount(0);
			// No other door makes one either.
			expect(await clipsAsked(page)).toEqual({ listed: [200, []], kept: 501 });
		} finally {
			repo.close();
		}
	});
});

test('a kept episode’s bar shows its own frames, and one of them can be the series’ cover', async ({
	baseURL,
	browserName
}) =>
	world({ baseURL, browserName }, 'kept-frames', async ({ page }) => {
		const { episode, series, id } = await keepFirst(page, 'mp4');
		// Drawn in the tab's own worker once the file is kept, before it is ever played.
		await expect
			.poll(() => statusOf(page, `/api/anime/sprite/${id}`), {
				timeout: 120_000,
				intervals: [2000]
			})
			.toBe(200);
		// One tile each 10 s of the 60 s episode, ten to a row, each a frame and not black.
		const sheet = await page.evaluate(async (id) => {
			const shown = await createImageBitmap(await (await fetch(`/api/anime/sprite/${id}`)).blob());
			const canvas = new OffscreenCanvas(shown.width, shown.height);
			const ctx = canvas.getContext('2d')!;
			ctx.drawImage(shown, 0, 0);
			const lit = Array.from({ length: 6 }, (_, i) => {
				const [r, g, b] = ctx.getImageData(i * 160 + 80, 45, 1, 1).data;
				return r + g + b > 60;
			});
			return { width: shown.width, height: shown.height, lit };
		}, id);
		expect(sheet).toEqual({ width: 1600, height: 90, lit: [true, true, true, true, true, true] });

		await page.goto(episode);
		await expect(page.locator('.player')).toBeVisible({ timeout: 60_000 });
		await plays(page);
		const frame = page.locator('.scrubrow .track .tip .frame');
		const tileAt = async (share: number) => {
			// A move elsewhere first brings the controls back, as a pointer's does.
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300);
			const bar = (await page.locator('.scrubrow .track').boundingBox())!;
			await page.mouse.move(bar.x + share * bar.width, bar.y + bar.height / 2, { steps: 3 });
			await expect(frame).toBeVisible();
			return frame.evaluate((e) => getComputedStyle(e).backgroundPosition);
		};
		const early = await tileAt(0.15);
		await expect(frame).toHaveCSS('background-image', new RegExp(`/api/anime/sprite/${id}`));
		expect(await tileAt(0.85)).not.toBe(early);

		// The cover picker: the kept episode's frame can be taken, the others' not yet.
		await page.goto(`${series}/edit`);
		await page.locator('[data-cover-change]').click();
		const picker = page.locator('[data-cover-picker]');
		await picker.locator('[data-way="frame"]').click();
		const kept = picker.locator(`[data-episode="${id}"]`);
		await expect(kept).toBeEnabled({ timeout: 60_000 });
		await expect(kept).not.toContainText('NOT YET HERE');
		const streamed = picker.locator(`[data-episode]:not([data-episode="${id}"])`).first();
		await expect(streamed).toBeDisabled();
		await expect(streamed).toContainText('NOT YET HERE');
		await expect(picker).toContainText('A FRAME OF AN EPISODE THAT ISN’T KEPT HERE');
		await kept.click();
		await expect(picker.getByRole('slider')).toBeVisible({ timeout: 60_000 });
		await picker.getByRole('button', { name: 'USE THIS COVER' }).click();
		await expect(picker).toHaveCount(0);
		await page.getByRole('button', { name: /^SAVE( \d)?$/ }).click();
		await expect(page).toHaveURL(new RegExp(`${series}(\\?.*)?$`), { timeout: 60_000 });
		await expect(page.locator('.band', { hasText: 'EDITED · COVER' })).toBeVisible();
	}));
