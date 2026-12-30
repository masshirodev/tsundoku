import { test, expect } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { langName, trackCodes } from '../src/lib/library/streams';
import { E2E_TOKEN } from '../playwright.config';
import { startPreview } from './highlights-preview';
import { loopbackMux, type MuxTrack } from './helpers/loopback-mux';

/**
 * The settings sheet's AUDIO and SUBTITLES rows with many languages
 * (doc/ANIME.md "The settings sheet"): a VidStreaming episode offered
 * a few dozen subtitles, which a segmented row printed over each other. On the
 * browse server's "Tsukiakari no Ryokōsha", whose source offers one English
 * track; the episode's answer is widened in the browser to 11 audio and 30
 * subtitle languages, labelled as the workstation labels them (trackCodes,
 * langName), so the sheet draws what a source like that gives it.
 */

const AUDIO = [
	'Japanese',
	'English',
	'German',
	'Spanish',
	'French',
	'Hindi',
	'Hungarian',
	'Italian',
	'Portuguese (Brazil)',
	'Thai',
	'Spanish (Latin America)'
];
const SUBS = [
	'English',
	'Arabic',
	'Chinese (Simplified)',
	'Chinese (Traditional)',
	'Czech',
	'Danish',
	'Dutch',
	'Finnish',
	'French',
	'German',
	'Greek',
	'Hebrew',
	'Hindi',
	'Hungarian',
	'Indonesian',
	'Italian',
	'Japanese',
	'Korean',
	'Malay',
	'Norwegian (nob)',
	'Polish',
	'Portuguese (Brazil)',
	'Romanian',
	'Russian',
	'Spanish',
	'Spanish (Latin America)',
	'Swedish',
	'Thai',
	'Turkish',
	// A second English, as a source lists full subtitles beside signs and
	// songs: trackCodes makes it EN-2, a code of its own.
	'English (Full)'
];

/** The episode's streams, with every quality offering AUDIO and SUBS. */
async function manyLanguages(page: Page): Promise<void> {
	await page.route('**/api/anime/episode/*/videos**', async (route) => {
		const response = await route.fetch();
		const body = (await response.json()) as {
			servers: {
				qualities: { audio: unknown[]; subtitles: { lang: string; src: string }[] }[];
			}[];
		};
		const vtt = body.servers
			.flatMap((s) => s.qualities)
			.flatMap((q) => q.subtitles)
			.find((t) => t.lang === 'EN')?.src;
		const audioCodes = trackCodes(AUDIO);
		const subCodes = trackCodes(SUBS);
		for (const q of body.servers.flatMap((s) => s.qualities)) {
			// The clip is a file, not HLS: its audio is never switched, only chosen.
			q.audio = AUDIO.map((n, i) => ({
				lang: audioCodes[i],
				name: langName(n),
				src: `/api/anime/media/fake-audio-${i}`
			}));
			q.subtitles = SUBS.map((n, i) => ({
				lang: subCodes[i],
				name: langName(n),
				src: `${vtt}?n=${i}`
			}));
		}
		await route.fulfill({ response, json: body });
	});
}

/** No two cells overlap, each is at least a tap, and no code is cut short. */
async function cellsFit(cells: Locator, tap = 44): Promise<void> {
	const boxes = await cells.evaluateAll((els) =>
		els.map((el) => {
			const r = el.getBoundingClientRect();
			return {
				text: el.textContent?.trim() ?? '',
				x: r.x,
				y: r.y,
				w: r.width,
				h: r.height,
				clipped: el.scrollWidth > el.clientWidth
			};
		})
	);
	expect(boxes.length).toBeGreaterThan(0);
	const small = boxes.filter((b) => b.w < tap || b.h < tap).map((b) => `${b.text} ${b.w}x${b.h}`);
	expect(small).toEqual([]);
	expect(boxes.filter((b) => b.clipped).map((b) => b.text)).toEqual([]);
	const overlaps: string[] = [];
	for (let i = 0; i < boxes.length; i++)
		for (let j = i + 1; j < boxes.length; j++) {
			const a = boxes[i];
			const b = boxes[j];
			// Neighbours share a hairline at most; anything more is printing over.
			const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
			const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
			if (dx > 1 && dy > 1) overlaps.push(`${a.text} / ${b.text}`);
		}
	expect(overlaps).toEqual([]);
}

async function openEpisode(page: Page, title: RegExp | string) {
	await page.goto('/');
	await page.getByRole('link', { name: /^ANIME/ }).click();
	await page.locator('.grid .tile', { hasText: 'Tsukiakari no Ryokōsha' }).click();
	const row =
		typeof title === 'string'
			? page.getByRole('region', { name: 'Episodes' }).locator('.entry', { hasText: title })
			: page
					.getByRole('region', { name: 'Episodes' })
					.locator('.entry')
					.filter({ has: page.locator('.num', { hasText: title }) });
	await row.locator('.entry-btn').click();
	await expect(page).toHaveURL(/\/read\/\d+/);
	const player = page.locator('.player');
	// Server 1 always fails first; the sheet is opened on server 2, which plays.
	await expect(player.locator('.cells .grow')).toContainText('360P', { timeout: 20_000 });
	await expect(player.locator('.cells .grow')).toContainText('SUBS', { timeout: 20_000 });
	return player;
}

async function openSheet(page: Page) {
	const player = page.locator('.player');
	await page.mouse.move(120, 120);
	await page.mouse.move(640, 300 + Math.random() * 10);
	await player.locator('.cells .grow').click();
	const sheet = page.getByRole('dialog', { name: 'Playback settings' });
	await expect(sheet).toBeVisible();
	return sheet;
}

test.describe('the settings sheet with many languages, tablet landscape', () => {
	// The service worker answers a page it controls itself, past page.route,
	// and the second episode's answer would come back unwidened.
	test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });

	test('AUDIO wraps, SUBTITLES shows what matters with MORE, and a pick from MORE is remembered', async ({
		page
	}) => {
		test.setTimeout(120_000);
		await manyLanguages(page);
		await openEpisode(page, 'A Letter from Hollin');
		const back = await page.locator('a[href*="/series/"]').first().getAttribute('href');
		const seriesId = Number(/\/series\/(\d+)/.exec(back!)![1]);
		try {
			let sheet = await openSheet(page);
			await expect(sheet).toHaveCSS('width', '520px');

			// AUDIO: eleven languages, all of them, wrapped onto lines of equal cells.
			const audio = sheet.getByRole('group', { name: 'Audio' }).getByRole('button');
			await expect(audio).toHaveText(trackCodes(AUDIO));
			await cellsFit(audio);
			const tops = new Set(
				await audio.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().y)))
			);
			expect(tops.size).toBeGreaterThan(1);
			// Each cell is the code; its title and accessible name are the name in full.
			const hu = sheet.getByRole('group', { name: 'Audio' }).getByRole('button', {
				name: 'Hungarian',
				exact: true
			});
			await expect(hu).toHaveText('HU');
			await expect(hu).toHaveAttribute('title', 'Hungarian');
			await expect(
				sheet
					.getByRole('group', { name: 'Audio' })
					.getByRole('button', { name: 'Spanish (Latin America)' })
			).toHaveText('ES-419');

			// SUBTITLES: thirty is past the twelve a row shows, so OFF, what is on
			// (English, the device's language) and MORE · 29.
			const subs = sheet.getByRole('group', { name: 'Subtitles' }).getByRole('button');
			await expect(subs).toHaveText(['OFF', 'EN', 'MORE · 29']);
			await cellsFit(subs);
			// The LOOK cell under them is untouched by how many there are.
			await expect(
				sheet.locator('.srow2', { hasText: 'SUBTITLES' }).locator('.lookcell')
			).toHaveText(/^LOOK\s*100% · WHITE · BOX 60% →$/);

			// MORE opens the whole list in the sheet, one language a line, in full.
			await sheet.getByRole('button', { name: 'MORE · 29' }).click();
			await expect(sheet.getByRole('button', { name: 'MORE · 29' })).toHaveAttribute(
				'aria-expanded',
				'true'
			);
			const list = sheet
				.getByRole('group', { name: 'Every subtitle language' })
				.getByRole('button');
			await expect(list).toHaveCount(30);
			await expect(list.nth(3)).toContainText('CHINESE (TRADITIONAL)');
			await expect(list.nth(3)).toContainText('ZH-HANT');
			await cellsFit(list);
			// Picking from it closes it; the pick is a cell of the row, on. A code
			// with a variant, which the workstation must keep as it is.
			const kept = page.waitForResponse(
				(r) => r.url().includes(`/api/anime/series/${seriesId}/choice`) && r.ok()
			);
			await list.filter({ hasText: 'CHINESE (TRADITIONAL)' }).click();
			expect(await (await kept).json()).toEqual({ kept: true });
			await expect(list).toHaveCount(0);
			await expect(subs).toHaveText(['OFF', 'EN', 'ZH-HANT', 'MORE · 28']);
			await expect(sheet.getByRole('button', { name: 'Chinese (Traditional)' })).toHaveClass(/on/);
			await sheet.getByRole('button', { name: 'Close' }).click();
			await expect(page.locator('.player .cells .grow')).toContainText('ZH-HANT SUBS');

			// It carries to the next episode, as a choice in the sheet always has.
			await openEpisode(page, /^10$/);
			await expect(page.locator('.player .cells .grow')).toContainText('ZH-HANT SUBS');
			sheet = await openSheet(page);
			await expect(sheet.getByRole('group', { name: 'Subtitles' }).getByRole('button')).toHaveText([
				'OFF',
				'EN',
				'ZH-HANT',
				'MORE · 28'
			]);
			await expect(sheet.getByRole('button', { name: 'Chinese (Traditional)' })).toHaveClass(/on/);

			// The second English, from MORE (review finding 1): the
			// track that is on is its own cell, on and focused, and the next
			// episode starts on it, not on the first English.
			await sheet.getByRole('button', { name: /^MORE · / }).click();
			await list.filter({ hasText: 'EN-2' }).click();
			await expect(list).toHaveCount(0);
			const en2 = sheet.locator('.langs[data-which="subs"] [data-lang="EN-2"]');
			await expect(en2).toBeVisible();
			await expect(en2).toHaveClass(/on/);
			await expect(en2).toBeFocused();
			await expect(sheet.locator('.langs[data-which="subs"] .on')).toHaveCount(1);
			await sheet.getByRole('button', { name: 'Close' }).click();
			await expect(page.locator('.player .cells .grow')).toContainText('EN-2 SUBS');
			await openEpisode(page, 'A Letter from Hollin');
			await expect(page.locator('.player .cells .grow')).toContainText('EN-2 SUBS');
			sheet = await openSheet(page);
			await expect(sheet.getByRole('group', { name: 'Subtitles' }).getByRole('button')).toHaveText([
				'OFF',
				'EN',
				'EN-2',
				'MORE · 28'
			]);
			await expect(sheet.locator('.langs[data-which="subs"] [data-lang="EN-2"]')).toHaveClass(/on/);
		} finally {
			// The series and every other anime start in English again, as the
			// other specs on this server expect.
			const put = await page.request.post(`/api/anime/series/${seriesId}/choice`, {
				data: { what: 'subs', v: 'EN' }
			});
			expect(put.ok()).toBe(true);
		}
	});

	test('offline, the open MORE list offers a downloaded file’s own track alone, as the row does', async ({
		page
	}) => {
		test.setTimeout(90_000);
		// Thirteen tracks, past the twelve a row shows, with the mark a
		// workstation puts on a downloaded file whose tracks switch. Another
		// track's copy, should the start ask for one, fails at once as a copy
		// whose ffmpeg failed does, and the file plays as it is.
		const thirteen = [...AUDIO, 'Korean', 'Russian'];
		const codes = trackCodes(thirteen);
		await page.route('**/api/anime/media/fake-audio-*', (route) =>
			route.fulfill({ status: 502, body: 'the copy failed' })
		);
		await page.route('**/api/anime/episode/*/videos**', async (route) => {
			const response = await route.fetch();
			const body = (await response.json()) as {
				servers: { qualities: { audio: unknown[]; fileTrack?: number }[] }[];
			};
			for (const q of body.servers.flatMap((s) => s.qualities)) {
				q.audio = thirteen.map((n, i) => ({
					lang: codes[i],
					name: langName(n),
					src: `/api/anime/media/fake-audio-${i}`
				}));
				q.fileTrack = 0;
			}
			await route.fulfill({ response, json: body });
		});
		await openEpisode(page, 'A Letter from Hollin');
		const sheet = await openSheet(page);
		const group = sheet.getByRole('group', { name: 'Audio', exact: true });
		const row = group.getByRole('button');
		const more = group.getByRole('button', { name: /^MORE · / });
		await more.click();
		const list = sheet.getByRole('group', { name: 'Every audio language' }).getByRole('button');
		await expect(list).toHaveCount(13);
		try {
			await page.context().setOffline(true);
			// The list stays open, and offers what the row offers: JA alone.
			await expect(list).toHaveCount(1);
			await expect(list).toContainText('JAPANESE');
			await expect(row).toHaveText(['JA']);
			await expect(more).toHaveCount(0);
			await page.context().setOffline(false);
			await expect(list).toHaveCount(13);
		} finally {
			await page.context().setOffline(false);
		}
	});
});

/**
 * A downloaded episode with two audio tracks (doc/ANIME.md, "A downloaded copy
 * always wins"): the AUDIO row lists them, a pick plays from the same second,
 * the file's own track from the file and the other from the copy the
 * workstation makes, through hls.js, and the pick carries to the next episode.
 * Offline the row offers the file's own track alone, since only the
 * workstation makes a copy. The choice is written where a stream's is, which the browse server's other
 * cases read, so this runs on a seeded preview of its own, on an OS port (as
 * offline-flow's hide case does), with two episodes muxed by a download's own
 * arguments (`muxArgs`, its inputs over loopback: tests/helpers/loopback-mux.ts):
 * VP9 at a key frame every 2 s, JA at 440 Hz and EN at 660 Hz, 30 s. What is
 * heard is read off the element by an AnalyserNode.
 */
test.describe('a downloaded episode with two audio tracks, on a seed of its own', () => {
	const work = join(tmpdir(), `tsundoku-e2e-audio-${process.pid}`);
	const show = join(work, 'library', 'anime', 'Two Tracks');
	let preview: ChildProcess | null = null;
	let base = '';
	let seriesId = 0;
	let first = 0;
	let second = 0;

	// eslint-disable-next-line no-empty-pattern -- Playwright needs the object pattern
	test.use({ baseURL: async ({}, use) => use(base) });
	// The request counts and the copy's refusal are page.route's to see, not the worker's.
	test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
	test.describe.configure({ mode: 'serial' });

	const freePort = () =>
		new Promise<number>((ok, no) => {
			const probe = createServer();
			probe.once('error', no);
			probe.listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as AddressInfo;
				probe.close(() => ok(port));
			});
		});

	test.beforeAll(async () => {
		test.setTimeout(180_000);
		rmSync(work, { recursive: true, force: true });
		const parts = join(work, 'parts');
		mkdirSync(parts, { recursive: true });
		mkdirSync(show, { recursive: true });
		const ffmpeg = (...args: string[]) =>
			execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
		ffmpeg(
			...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=30'],
			...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k', '-g', '24'],
			join(parts, 'video.webm')
		);
		for (const [name, hz] of [
			['ja', 440],
			['en', 660]
		] as const)
			ffmpeg(
				...['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=30`],
				...['-c:a', 'libopus', join(parts, `${name}.webm`)]
			);
		const site = await loopbackMux(parts);
		try {
			for (const n of [1, 2])
				await site.mux(join(show, `${n}.mkv`), {
					video: 'video.webm',
					audio: [
						{ file: 'ja.webm', lang: 'Japanese' },
						{ file: 'en.webm', lang: 'English' }
					],
					title: `Two Tracks ${n}`
				});
		} finally {
			await site.close();
		}

		const port = await freePort();
		base = `http://localhost:${port}`;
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
		const db = new Database(env.DATABASE_PATH);
		try {
			const root = Number(
				db
					.prepare(`INSERT INTO roots (name, path) VALUES ('Made', ?)`)
					.run(join(work, 'library', 'anime')).lastInsertRowid
			);
			seriesId = Number(
				db
					.prepare(
						`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
						VALUES (?, 'Two Tracks', 'anime', 40, ?, ?, 'aniyomi:7000:/show/two-tracks', 'Made Up Source')`
					)
					.run(root, Date.now(), show).lastInsertRowid
			);
			const episode = (n: number, place: number | null) =>
				Number(
					db
						.prepare(
							`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s, last_position)
							VALUES (?, ?, ?, '', 0, 1, ?, ?, 1, ?, 30, ?)`
						)
						.run(seriesId, n, `Ep. ${n}`, `${n}.mkv`, `/ep/two-tracks/${n}`, n, place)
						.lastInsertRowid
				);
			first = episode(1, null);
			// The next episode was left past its middle.
			second = episode(2, 20);
		} finally {
			db.close();
		}
		// vite itself, not npx: its pid is the server's, and SIGTERM reaches it.
		preview = await startPreview(
			() =>
				spawn(
					process.execPath,
					['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--strictPort'],
					{
						env: { ...env, TSUNDOKU_TOKEN: E2E_TOKEN, TSUNDOKU_ANILIST: 'off' },
						stdio: 'ignore'
					}
				),
			base,
			'the two-track preview'
		);
	});

	test.afterAll(async () => {
		const pid = preview?.pid;
		// The copies' ffmpegs, by pid: the server's own children named ffmpeg.
		const copies = pid ? ffmpegsOf(pid) : [];
		preview?.kill('SIGTERM');
		if (pid) await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
		await expect.poll(() => copies.filter(alive), { timeout: 15_000 }).toEqual([]);
		preview = null;
		rmSync(work, { recursive: true, force: true });
	});

	/** The children of [pid] that are ffmpeg, read from /proc by pid alone. */
	function ffmpegsOf(pid: number): number[] {
		if (!existsSync(`/proc/${pid}/task`)) return [];
		const kids: number[] = [];
		for (const t of execFileSync('ls', [`/proc/${pid}/task`])
			.toString()
			.split('\n')
			.filter(Boolean)) {
			try {
				kids.push(
					...readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8')
						.split(' ')
						.filter(Boolean)
						.map(Number)
				);
			} catch {
				// A thread gone since.
			}
		}
		return kids.filter((k) => {
			try {
				return readFileSync(`/proc/${k}/comm`, 'utf8').trim() === 'ffmpeg';
			} catch {
				return false;
			}
		});
	}
	function alive(pid: number): boolean {
		try {
			process.kill(pid, 0);
			return true;
		} catch (e) {
			return (e as NodeJS.ErrnoException).code !== 'ESRCH';
		}
	}

	const player = (page: Page) => page.locator('.player');
	const fileOf = (id: number) => `${base}/api/anime/file/${id}`;
	const copyOf = (id: number, n: number) => `/api/anime/file/${id}/audio/${n}`;

	/** What the element plays: the file's address, or a blob of hls.js's, and where. */
	const state = (page: Page) =>
		page.evaluate(() => {
			const v = document.querySelector<HTMLVideoElement>('.player video')!;
			return { src: v.currentSrc, at: v.currentTime, ready: v.readyState, paused: v.paused };
		});

	/** The loudest pitch the element sends out, in Hz, over half a second of play. */
	const heard = (page: Page) =>
		page.evaluate(async () => {
			const v = document.querySelector<HTMLVideoElement>('.player video')!;
			const w = window as unknown as { an?: AnalyserNode; ac?: AudioContext };
			if (!w.an) {
				w.ac = new AudioContext();
				w.an = w.ac.createAnalyser();
				w.an.fftSize = 8192;
				w.ac.createMediaElementSource(v).connect(w.an);
				w.an.connect(w.ac.destination);
			}
			await w.ac!.resume();
			v.muted = false;
			v.volume = 1;
			await new Promise((ok) => setTimeout(ok, 600));
			const bins = new Float32Array(w.an.frequencyBinCount);
			w.an.getFloatFrequencyData(bins);
			let best = 0;
			for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i;
			if (best === 0)
				throw new Error(
					`nothing heard: context ${w.ac!.state}, paused ${v.paused}, muted ${v.muted}, at ${v.currentTime}`
				);
			return Math.round((best * w.ac!.sampleRate) / w.an.fftSize);
		});
	/** 440 Hz is JA, 660 Hz EN, give or take a bin. */
	const tone = (hz: number) =>
		Math.abs(hz - 440) < 15 ? 'JA' : Math.abs(hz - 660) < 15 ? 'EN' : `${hz} Hz`;

	async function playingFrom(page: Page) {
		await expect(player(page).locator('.cells .grow')).toContainText('240P', { timeout: 30_000 });
		await expect
			.poll(async () => (await state(page)).ready, { timeout: 30_000 })
			.toBeGreaterThanOrEqual(3);
	}

	/**
	 * PLAY pressed, as a viewer does: headless Chromium refuses a start with
	 * sound before the page has had a press, and after one it lets every later
	 * attach of this page start by itself.
	 */
	async function press(page: Page) {
		if (!(await state(page)).paused) return;
		await page.mouse.move(120, 120);
		await page.mouse.move(640, 300 + Math.random() * 10);
		await player(page)
			.locator('.cluster')
			.getByRole('button', { name: 'Play', exact: true })
			.click();
		await expect.poll(async () => (await state(page)).paused).toBe(false);
	}

	/**
	 * Where the picture lands once the next source plays, caught by the
	 * element's own event. A pick that attaches nothing says so in 20 s, not as
	 * the test's timeout.
	 */
	const landing = (page: Page) =>
		page.evaluate(() => {
			const v = document.querySelector<HTMLVideoElement>('.player video')!;
			const w = window as unknown as { landed?: Promise<number> };
			w.landed = new Promise<number>((ok, no) => {
				const late = setTimeout(
					() => no(new Error('no new source played within 20 s of the pick')),
					20_000
				);
				const played = () => {
					clearTimeout(late);
					ok(v.currentTime);
				};
				v.addEventListener('emptied', () => v.addEventListener('playing', played, { once: true }), {
					once: true
				});
			});
		});
	const landed = (page: Page) =>
		page.evaluate(() => (window as unknown as { landed: Promise<number> }).landed);

	async function pick(page: Page, name: string) {
		await page.mouse.move(120, 120);
		await page.mouse.move(640, 300 + Math.random() * 10);
		await player(page).locator('.cells .grow').click();
		const sheet = page.getByRole('dialog', { name: 'Playback settings' });
		await expect(sheet).toBeVisible();
		const audio = sheet.getByRole('group', { name: 'Audio' }).getByRole('button');
		await expect(audio).toHaveText(['JA', 'EN']);
		await sheet
			.getByRole('group', { name: 'Audio' })
			.getByRole('button', { name, exact: true })
			.click();
		await expect(
			sheet.getByRole('group', { name: 'Audio' }).getByRole('button', { name, exact: true })
		).toHaveClass(/on/);
		await sheet.getByRole('button', { name: 'Close' }).click();
		await expect(sheet).toBeHidden();
	}

	test('lists both tracks, switches at the same second, keeps the pick, and starts the next episode on it', async ({
		page
	}) => {
		test.setTimeout(150_000);
		const asked: string[] = [];
		page.on('request', (r) => asked.push(new URL(r.url()).pathname));
		// Every track here decodes: nothing is ever converted.
		const converting: string[] = [];
		page.on('request', (r) => {
			if (new URL(r.url()).searchParams.has('sound')) converting.push(r.url());
		});

		// Episode 1 starts on the file and its own track: no choice is kept yet.
		await page.goto(`/read/${first}`);
		await playingFrom(page);
		await press(page);
		expect((await state(page)).src).toBe(fileOf(first));
		// Untouched: the file's own address, and no copy asked.
		expect(asked.filter((p) => p.includes('/audio/'))).toEqual([]);
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		expect(tone(await heard(page))).toBe('JA');

		// At 12 s, EN: the copy, through hls.js, from the second the picture was at.
		await page.evaluate(async () => {
			const v = document.querySelector<HTMLVideoElement>('.player video')!;
			v.currentTime = 12;
			await new Promise((ok) => v.addEventListener('seeked', ok, { once: true }));
			v.pause();
		});
		const at = (await state(page)).at;
		expect(at).toBeGreaterThanOrEqual(11.9);
		await landing(page);
		const kept = page.waitForResponse(
			(r) =>
				r.url().includes(`/api/anime/series/${seriesId}/choice`) && r.request().method() === 'POST'
		);
		await pick(page, 'English');
		// The pick is kept as a stream's is.
		const post = await kept;
		expect(post.request().postDataJSON()).toEqual({ what: 'audio', v: 'EN' });
		expect(post.ok()).toBe(true);
		const where = await landed(page);
		expect(where - at).toBeGreaterThanOrEqual(-0.25);
		expect(where - at).toBeLessThan(1);
		const now = await state(page);
		expect(now.src).toMatch(/^blob:/);
		expect(asked.filter((p) => p === copyOf(first, 1))).toHaveLength(1);
		await expect(player(page).locator('.cells .grow')).toContainText('EN');
		expect(tone(await heard(page))).toBe('EN');

		// The next episode, left at 20 s: EN through its copy, at its place,
		// loaded once, and never the file first.
		asked.length = 0;
		await page.goto(`/read/${second}`);
		await expect(player(page).locator('.cells .grow')).toContainText('EN', { timeout: 30_000 });
		await expect
			.poll(async () => (await state(page)).ready, { timeout: 30_000 })
			.toBeGreaterThanOrEqual(3);
		const start = await state(page);
		expect(start.src).toMatch(/^blob:/);
		expect(start.at).toBeGreaterThanOrEqual(19.9);
		expect(start.at).toBeLessThan(22);
		expect(asked.filter((p) => p === copyOf(second, 1))).toHaveLength(1);
		expect(asked.filter((p) => p === `/api/anime/file/${second}`)).toEqual([]);
		await press(page);
		expect(tone(await heard(page))).toBe('EN');

		// JA again: the file itself, at the same second.
		await page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.pause());
		const back = (await state(page)).at;
		await landing(page);
		await pick(page, 'Japanese');
		const there = await landed(page);
		expect(there - back).toBeGreaterThanOrEqual(-0.25);
		expect(there - back).toBeLessThan(1);
		expect((await state(page)).src).toBe(fileOf(second));
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		expect(tone(await heard(page))).toBe('JA');
		expect(converting).toEqual([]);
	});

	test('a copy that fails leaves the file as it is, at the same second, and names its track', async ({
		page
	}) => {
		test.setTimeout(90_000);
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'EN' }
		});
		expect(put.ok()).toBe(true);
		// The workstation's copy answers nothing it can play.
		let refused = 0;
		await page.route(`**/api/anime/file/${first}/audio/**`, (route) => {
			refused++;
			return route.fulfill({ status: 500, body: 'no' });
		});
		// Opened at 8 s by a link: the copy is asked for there, and fails.
		await page.goto(`/read/${first}?t=8`);
		await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
		await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toBe(fileOf(first));
		await expect
			.poll(async () => (await state(page)).ready, { timeout: 30_000 })
			.toBeGreaterThanOrEqual(3);
		// At the second the copy was to start from.
		const at = (await state(page)).at;
		expect(at).toBeGreaterThanOrEqual(7.9);
		expect(at).toBeLessThan(9);
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		await press(page);
		expect(tone(await heard(page))).toBe('JA');
	});

	test('a copy whose pieces fail while the episode plays leaves the file at once, never the source', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'JA' }
		});
		expect(put.ok()).toBe(true);
		const fresh: string[] = [];
		const asks: { at: number; path: string }[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			asks.push({ at: Date.now(), path: u.pathname });
			if (u.pathname.endsWith('/videos') && u.searchParams.has('fresh')) fresh.push(u.href);
		});
		await page.goto(`/read/${first}?t=4`);
		await playingFrom(page);
		await press(page);
		expect((await state(page)).src).toBe(fileOf(first));

		// The copy's playlist is the workstation's; its ffmpeg failed, so every
		// piece, the init with them, answers what the server answers then.
		let refused = 0;
		const fails = (route: import('@playwright/test').Route) => {
			refused++;
			return route.fulfill({ status: 502, body: 'the copy failed' });
		};
		await page.route(`**/api/anime/file/${first}/audio/1/*.m4s`, fails);
		await page.route(`**/api/anime/file/${first}/audio/1/*.init.mp4`, fails);

		// EN picked while the picture moves: no pause, so a stall would count.
		await landing(page);
		const at = (await state(page)).at;
		await pick(page, 'English');
		await expect.poll(async () => (await state(page)).src, { timeout: 10_000 }).toBe(fileOf(first));
		expect(refused).toBeGreaterThan(0);
		// From the copy's playlist to the file asked again: well inside the
		// stall clock's 15 s, on the first refused ask.
		const copyAsked = asks.find((a) => a.path === copyOf(first, 1))!.at;
		const back =
			asks.find((a) => a.path === `/api/anime/file/${first}` && a.at >= copyAsked)!.at - copyAsked;
		expect(back).toBeLessThan(5_000);
		const where = await landed(page);
		expect(where - at).toBeGreaterThanOrEqual(-0.25);
		expect(where - at).toBeLessThan(2);
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		expect(tone(await heard(page))).toBe('JA');
		// Past the stall clock, the download is still what plays: the source
		// was never asked afresh.
		await page.waitForTimeout(Math.max(0, 16_000 - (Date.now() - copyAsked)));
		expect((await state(page)).src).toBe(fileOf(first));
		expect((await state(page)).paused).toBe(false);
		expect(fresh).toEqual([]);
		test.info().annotations.push({
			type: 'measured',
			description: `the file asked again ${back} ms after the copy's playlist, ${refused} refused asks, at ${where.toFixed(3)} s for ${at.toFixed(3)} s`
		});
	});

	test('the label names the copy’s track while it plays on offline, and the AUDIO row offers the file’s own alone', async ({
		page
	}) => {
		test.setTimeout(90_000);
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'EN' }
		});
		expect(put.ok()).toBe(true);
		await page.goto(`/read/${first}?t=4`);
		await playingFrom(page);
		await press(page);
		expect((await state(page)).src).toMatch(/^blob:/);
		await expect(player(page).locator('.cells .grow')).toContainText('EN');
		try {
			await page.context().setOffline(true);
			// The copy plays on from what it has loaded: what is named is what is
			// heard, read beside the element's source, again and again.
			const seen = await page.evaluate(async () => {
				const v = document.querySelector<HTMLVideoElement>('.player video')!;
				const label = document.querySelector('.player .cells .grow')!;
				const out: string[] = [];
				for (let i = 0; i < 20; i++) {
					await new Promise((ok) => setTimeout(ok, 100));
					out.push(
						`${v.currentSrc.startsWith('blob:') ? 'copy' : v.currentSrc} ${label.textContent}`
					);
				}
				return out;
			});
			expect(seen.filter((s) => !/^copy .*\bEN\b/.test(s) || /\bJA\b/.test(s))).toEqual([]);
			expect(tone(await heard(page))).toBe('EN');
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300);
			await player(page).locator('.cells .grow').click();
			const sheet = page.getByRole('dialog', { name: 'Playback settings' });
			await expect(sheet).toBeVisible();
			// Offline only the workstation makes EN's copy, so the row offers the
			// file's own track alone: unlit, since EN is still what plays.
			const audio = sheet.getByRole('group', { name: 'Audio' }).getByRole('button');
			await expect(audio).toHaveText(['JA']);
			await expect(audio).toHaveAttribute('aria-pressed', 'false');
			await expect(sheet.locator('.langs[data-which="audio"] .on')).toHaveCount(0);
			expect((await state(page)).src).toMatch(/^blob:/);
			await expect(player(page).locator('.cells .grow')).toContainText('EN');
		} finally {
			await page.context().setOffline(false);
		}
	});

	test('offline, the AUDIO row offers the file’s own track alone, and a press on it attaches nothing', async ({
		page
	}) => {
		test.setTimeout(90_000);
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'JA' }
		});
		expect(put.ok()).toBe(true);
		const copies: string[] = [];
		const choices: string[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			if (u.pathname.includes('/audio/')) copies.push(u.pathname);
			if (r.method() === 'POST' && u.pathname.endsWith('/choice')) choices.push(r.postData() ?? '');
		});
		await page.goto(`/read/${first}?t=4`);
		await playingFrom(page);
		await press(page);
		expect((await state(page)).src).toBe(fileOf(first));
		// The whole file in the element, so going offline costs it nothing.
		await expect
			.poll(
				() =>
					page.evaluate(() => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						const b = v.buffered;
						return b.length ? v.duration - b.end(b.length - 1) : Infinity;
					}),
				{ timeout: 30_000 }
			)
			.toBeLessThan(0.5);
		try {
			await page.context().setOffline(true);
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300);
			await player(page).locator('.cells .grow').click();
			const sheet = page.getByRole('dialog', { name: 'Playback settings' });
			await expect(sheet).toBeVisible();
			const audio = sheet.getByRole('group', { name: 'Audio' }).getByRole('button');
			await expect(audio).toHaveText(['JA']);
			await expect(audio).toHaveAttribute('aria-pressed', 'true');

			await page.evaluate(() => {
				const v = document.querySelector<HTMLVideoElement>('.player video')!;
				const w = window as unknown as { emptied: number };
				w.emptied = 0;
				v.addEventListener('emptied', () => w.emptied++);
			});
			const asked = copies.length;
			const from = (await state(page)).at;
			await audio.click();
			// The press ran: it sent the choice, which the missing connection refuses.
			await expect.poll(() => choices.length).toBe(1);
			expect(JSON.parse(choices[0])).toEqual({ what: 'audio', v: 'JA' });
			// And attached nothing, over a window rather than at one sample.
			await page.waitForTimeout(2_000);
			expect(await page.evaluate(() => (window as unknown as { emptied: number }).emptied)).toBe(0);
			expect(copies.slice(asked)).toEqual([]);
			const now = await state(page);
			expect(now.src).toBe(fileOf(first));
			expect(now.paused).toBe(false);
			expect(now.at).toBeGreaterThan(from + 1);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
			expect(tone(await heard(page))).toBe('JA');

			// Coming back offers every track again, and moves nothing by itself.
			await page.context().setOffline(false);
			await expect(audio).toHaveText(['JA', 'EN']);
			await expect(sheet.getByRole('button', { name: 'Japanese', exact: true })).toHaveClass(/on/);
			expect((await state(page)).src).toBe(fileOf(first));
		} finally {
			await page.context().setOffline(false);
		}
	});

	/**
	 * The connection lost, then back once a progress send failed, so the
	 * outbox holds what it sends at the return: the shortest span that leaves
	 * something. The first to fail is the episode's opening (`open` and the
	 * first `page`, once a second has played; measured 0.44 s after the
	 * connection went), or else the next tick, 15 s on. Asserts that the
	 * return read the page's data again: the kept progress POSTed, then the
	 * page's `__data.json`, which reruns the track effect. Answers when that
	 * GET was asked, and how long the connection was off.
	 */
	async function backAfterAFailedSend(page: Page, id: number, beforeBack = async () => {}) {
		const reads: { at: number; failed: boolean }[] = [];
		const data: number[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			if (r.method() === 'POST' && u.pathname === '/api/reading')
				reads.push({ at: Date.now(), failed: false });
			if (u.pathname === `/read/${id}/__data.json`) data.push(Date.now());
		});
		page.on('requestfailed', (r) => {
			if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/reading')
				reads.push({ at: Date.now(), failed: true });
		});
		await page.context().setOffline(true);
		const off = Date.now();
		await expect
			.poll(() => reads.filter((r) => r.failed && r.at >= off).length, { timeout: 20_000 })
			.toBeGreaterThan(0);
		await page.waitForTimeout(500);
		await beforeBack();
		const back = Date.now();
		await page.context().setOffline(false);
		await expect
			.poll(() => reads.filter((r) => !r.failed && r.at >= back).length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		await expect.poll(() => data.filter((t) => t >= back).length, { timeout: 10_000 }).toBe(1);
		return { data: data.find((t) => t >= back)!, offFor: back - off };
	}
	/** Counts the element's `emptied` from here: an attach empties it first. */
	const countEmptied = (page: Page) =>
		page.evaluate(() => {
			const v = document.querySelector<HTMLVideoElement>('.player video')!;
			const w = window as unknown as { emptied: number };
			w.emptied = 0;
			v.addEventListener('emptied', () => w.emptied++);
		});
	const emptied = (page: Page) =>
		page.evaluate(() => (window as unknown as { emptied: number }).emptied);
	/** The whole file in the element, so the connection going costs it nothing. */
	const wholeFile = (page: Page) =>
		expect
			.poll(
				() =>
					page.evaluate(() => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						const b = v.buffered;
						return b.length ? v.duration - b.end(b.length - 1) : Infinity;
					}),
				{ timeout: 30_000 }
			)
			.toBeLessThan(0.5);

	test('booted offline, the file’s own track plays on when the connection comes back and the page’s data is read again', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'EN' }
		});
		expect(put.ok()).toBe(true);
		const copies: string[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			if (u.pathname.includes('/audio/')) copies.push(u.pathname);
		});
		// The browser says it is offline while the network is up, until the
		// connection really comes and goes: then it says what the browser says.
		await page.addInitScript(() => {
			let on = false;
			Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => on });
			addEventListener('online', () => (on = true));
			addEventListener('offline', () => (on = false));
		});
		await page.goto(`/read/${first}?t=2`);
		await playingFrom(page);
		await press(page);
		// Offline only the workstation makes EN's copy: the file, its own track.
		expect((await state(page)).src).toBe(fileOf(first));
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		expect(tone(await heard(page))).toBe('JA');
		expect(copies).toEqual([]);
		await wholeFile(page);
		await countEmptied(page);
		try {
			const { data, offFor } = await backAfterAFailedSend(page, first);
			// Over a window after the page's data came, not one sample.
			await page.waitForTimeout(Math.max(0, data + 2_500 - Date.now()));
			expect(copies).toEqual([]);
			expect(await emptied(page)).toBe(0);
			const now = await state(page);
			expect(now.src).toBe(fileOf(first));
			expect(now.paused).toBe(false);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
			expect(tone(await heard(page))).toBe('JA');
			// Before the next episode offers itself, 5 s before the end.
			const end = (await state(page)).at;
			expect(end).toBeLessThan(25);
			test.info().annotations.push({
				type: 'measured',
				description: `offline ${offFor} ms, ended at ${end.toFixed(1)} s`
			});
		} finally {
			await page.context().setOffline(false);
		}
	});

	test('a choice made elsewhere moves what plays at the same second once the page’s data is read again', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const choose = async (v: string) => {
			const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
				data: { what: 'audio', v }
			});
			expect(put.ok()).toBe(true);
		};
		await choose('JA');
		const copies: string[] = [];
		page.on('request', (r) => {
			const u = new URL(r.url());
			if (u.pathname.includes('/audio/')) copies.push(u.pathname);
		});
		await page.goto(`/read/${first}?t=2`);
		await playingFrom(page);
		await press(page);
		// JA, the file's own track, attached online.
		expect((await state(page)).src).toBe(fileOf(first));
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		await wholeFile(page);
		// EN chosen elsewhere (another device, another tab): this page knows
		// nothing of it until its data is read again.
		await choose('EN');
		expect(copies).toEqual([]);
		try {
			// Ready for the attach the return makes, armed as the connection
			// comes back: it lands within a second, inside landing's 20 s.
			let at = 0;
			await backAfterAFailedSend(page, first, async () => {
				await landing(page);
				at = (await state(page)).at;
			});
			const where = await landed(page);
			expect(where - at).toBeGreaterThanOrEqual(-0.25);
			expect(where - at).toBeLessThan(1.5);
			expect(copies).toContain(copyOf(first, 1));
			expect((await state(page)).src).toMatch(/^blob:/);
			await expect(player(page).locator('.cells .grow')).toContainText('EN');
			expect(tone(await heard(page))).toBe('EN');
		} finally {
			await page.context().setOffline(false);
		}
	});

	test('a clip kept after a copy failed names the track heard, by its place, and makes it the clip’s default', async ({
		page
	}) => {
		test.setTimeout(120_000);
		const pid = preview!.pid!;
		const put = await page.request.post(`${base}/api/anime/series/${seriesId}/choice`, {
			data: { what: 'audio', v: 'EN' }
		});
		expect(put.ok()).toBe(true);
		// EN's copy failed (its ffmpeg did): the file plays its own track, JA.
		let refused = 0;
		const fails = (route: import('@playwright/test').Route) => {
			refused++;
			return route.fulfill({ status: 502, body: 'the copy failed' });
		};
		await page.route(`**/api/anime/file/${first}/audio/1/*.m4s`, fails);
		await page.route(`**/api/anime/file/${first}/audio/1/*.init.mp4`, fails);
		const posts: Record<string, unknown>[] = [];
		page.on('request', (r) => {
			if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/highlights/clips')
				posts.push(r.postDataJSON());
		});
		await page.goto(`/read/${first}?t=4`);
		await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
		await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toBe(fileOf(first));
		await playingFrom(page);
		await press(page);
		await expect(player(page).locator('.cells .grow')).toContainText('JA');
		expect(tone(await heard(page))).toBe('JA');

		// MARK IN, two seconds, MARK OUT, KEEP: by the keys. PLAY's press left
		// focus on it, and a button's ENTER is its own: off it, ENTER is KEEP.
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await page.keyboard.press('i');
		await page.waitForTimeout(2_000);
		await page.keyboard.press('o');
		await page.keyboard.press('Enter');
		await expect.poll(() => posts.length).toBe(1);
		expect(posts[0]).toMatchObject({ audio: 'JA', audioAt: 0 });

		// The clip the workstation cut: JA, the file's first track, its default.
		await expect
			.poll(
				async () => {
					const jobs = (await (
						await page.request.get(`${base}/api/highlights/clips?entry=${first}`)
					).json()) as { step: string }[];
					return jobs.map((j) => j.step);
				},
				{ timeout: 60_000 }
			)
			.toContain('made');
		const clips = join(work, 'home', 'highlights', 'clips');
		const file = execFileSync('ls', ['-t', clips])
			.toString()
			.split('\n')
			.find((n) => n.endsWith('.mkv'))!;
		const audio = JSON.parse(
			execFileSync('ffprobe', [
				...['-v', 'error', '-select_streams', 'a'],
				...['-show_entries', 'stream=index:stream_disposition=default:stream_tags=language'],
				...['-of', 'json', join(clips, file)]
			]).toString()
		) as { streams: { disposition: { default: number }; tags?: { language?: string } }[] };
		expect(audio.streams.map((s) => [s.tags?.language, s.disposition.default])).toEqual([
			['jpn', 1],
			['eng', 0]
		]);
		await expect.poll(() => ffmpegsOf(pid), { timeout: 10_000 }).toEqual([]);
	});

	/**
	 * Episodes of a series of their own, on the same preview, so what another
	 * case left held (a page closed without its pagehide) holds none of
	 * these: each is muxed as a download is, from the parts above and an AC-3
	 * track, which neither browser here decodes, in Matroska or in fMP4
	 * (measured): JA is AC-3 at 440 Hz, EN Opus at 660 Hz. The long one is 20
	 * minutes, so its converted copy is still being written (14 s here) when
	 * the player leaves.
	 */
	test.describe('the copies a player holds, and a sound the browser cannot decode', () => {
		let held = 0;
		let leaving = 0;
		let converted = 0;
		let lone = 0;
		let long = 0;
		const repack = join(work, 'home', 'repack');
		/** The piece folders of [id]'s copies, read from the preview's data folder by name. */
		const foldersOf = (id: number) =>
			existsSync(repack)
				? execFileSync('ls', [repack])
						.toString()
						.split('\n')
						.filter((d) => d.startsWith(`${id}-`))
				: [];

		test.beforeAll(async () => {
			test.setTimeout(120_000);
			const parts = join(work, 'parts');
			const own = join(work, 'library', 'anime', 'Held Copies');
			mkdirSync(own, { recursive: true });
			const ffmpeg = (...args: string[]) =>
				execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
			const ac3 = (name: string, seconds: number) =>
				ffmpeg(
					...['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`],
					...['-ac', '2', '-c:a', 'ac3', join(parts, name)]
				);
			ac3('ac3.mka', 30);
			ac3('long-ac3.mka', 1200);
			// The picture forty times over, copied: 20 minutes in a moment.
			ffmpeg(
				...['-stream_loop', '39', '-i', join(parts, 'video.webm')],
				...['-c', 'copy', join(parts, 'long.webm')]
			);
			const site = await loopbackMux(parts);
			const mux = (out: string, audio: MuxTrack[], video = 'video.webm') =>
				site.mux(join(own, out), { video, audio, title: out });
			try {
				const ja = { file: 'ac3.mka', lang: 'Japanese' };
				await mux('leaving.mkv', [
					{ file: 'ja.webm', lang: 'Japanese' },
					{ file: 'en.webm', lang: 'English' }
				]);
				await mux('converted.mkv', [ja, { file: 'en.webm', lang: 'English' }]);
				await mux('lone.mkv', [ja]);
				await mux('long.mkv', [{ file: 'long-ac3.mka', lang: 'Japanese' }], 'long.webm');
			} finally {
				await site.close();
			}
			const db = new Database(join(work, 'library.sqlite'));
			try {
				const root = (
					db.prepare(`SELECT id FROM roots WHERE name = 'Made'`).get() as { id: number }
				).id;
				held = Number(
					db
						.prepare(
							`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
							VALUES (?, 'Held Copies', 'anime', 200, ?, ?, 'aniyomi:7000:/show/held-copies', 'Made Up Source')`
						)
						.run(root, Date.now(), own).lastInsertRowid
				);
				const episode = (n: number, file: string, seconds = 30) =>
					Number(
						db
							.prepare(
								`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s)
								VALUES (?, ?, ?, '', 0, 1, ?, ?, 1, ?, ?)`
							)
							.run(held, n, `Ep. ${n}`, file, `/ep/held-copies/${n}`, n, seconds).lastInsertRowid
					);
				leaving = episode(1, 'leaving.mkv');
				converted = episode(2, 'converted.mkv');
				lone = episode(3, 'lone.mkv');
				long = episode(4, 'long.mkv', 1200);
			} finally {
				db.close();
			}
		});

		test('leaving the player lets go of its copy: no ffmpeg of the preview and no pieces are left', async ({
			page
		}) => {
			test.setTimeout(90_000);
			const pid = preview!.pid!;
			// EN from the start: the copy is what plays.
			const put = await page.request.post(`${base}/api/anime/series/${held}/choice`, {
				data: { what: 'audio', v: 'EN' }
			});
			expect(put.ok()).toBe(true);
			const letGo: number[] = [];
			page.on('response', (r) => {
				if (r.request().method() === 'DELETE' && r.url().includes(`/file/${leaving}/audio/1?`))
					letGo.push(r.status());
			});
			const playing = async () => {
				await page.goto(`/read/${leaving}?t=4`);
				await playingFrom(page);
				await press(page);
				expect((await state(page)).src).toMatch(/^blob:/);
				await expect(player(page).locator('.cells .grow')).toContainText('EN');
				expect(foldersOf(leaving)).toHaveLength(1);
			};

			// By the player's own way back: the page stays, the player ends.
			await playing();
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300);
			await player(page).locator('header.top a.back').click();
			await expect(page).toHaveURL(/\/series\//);
			await expect.poll(() => letGo, { timeout: 5_000 }).toEqual([204]);
			await expect.poll(() => foldersOf(leaving), { timeout: 5_000 }).toEqual([]);
			expect(ffmpegsOf(pid)).toEqual([]);

			// By leaving the page itself, as a reload or another site does.
			await playing();
			await page.goto('about:blank');
			await expect.poll(() => foldersOf(leaving), { timeout: 5_000 }).toEqual([]);
			expect(ffmpegsOf(pid)).toEqual([]);
		});

		/**
		 * The copies' playlists asked for of [id] (GETs: a let-go is a DELETE),
		 * each as its track and sound, the height its picture is converted at
		 * where it is (a picture this browser takes is never converted), and the
		 * subtitle track drawn into it where one is.
		 */
		/**
		 * The second of its 30 s clip the picture shows, against the one
		 * `currentTime` says: both looped sources draw a box in their top
		 * left whose grey is 16 + 7 × the clip's second (luma), read off a
		 * canvas at its middle. A copy whose sound started before its picture
		 * makes hls.js place the whole attach late, and the picture then shows
		 * an earlier second than the clock: a clock alone cannot see it.
		 */
		const secondShown = (page: Page) =>
			page.evaluate(() => {
				const v = document.querySelector<HTMLVideoElement>('.player video')!;
				const c = document.createElement('canvas');
				c.width = v.videoWidth;
				c.height = v.videoHeight;
				const g = c.getContext('2d')!;
				g.drawImage(v, 0, 0);
				const [r] = g.getImageData(c.width / 16, c.height / 16, 1, 1).data;
				return { clock: v.currentTime % 30, shown: r / (255 / 219) / 7 };
			});
		/** The picture is the second the clock says, within one (a frame on its way). */
		async function showsItsSecond(page: Page) {
			await page.waitForTimeout(500);
			const { clock, shown } = await secondShown(page);
			const apart = ((((shown - clock) % 30) + 45) % 30) - 15;
			expect(Math.abs(apart), `the clock says ${clock}, the picture ${shown}`).toBeLessThan(1.5);
		}
		const listsAsked = (asked: URL[], id: number) =>
			asked
				.filter((u) => /\/audio\/\d+$/.test(u.pathname) && u.pathname.includes(`/file/${id}/`))
				.map(
					(u) =>
						`${u.pathname.split('/').at(-1)} ${u.searchParams.get('sound') ?? 'copy'}` +
						(u.searchParams.has('picture') ? ` p${u.searchParams.get('picture')}` : '') +
						(u.searchParams.has('burn') ? ` b${u.searchParams.get('burn')}` : '')
				);
		/**
		 * The ffmpeg children of [pid] writing a copy (into the data folder's
		 * `repack/`), by pid and their own command line: the preview's other
		 * ffmpegs (a seek preview, an episode picture, a fingerprint) are not
		 * an encode a player asked for.
		 */
		const copyRunsOf = (pid: number) =>
			ffmpegsOf(pid)
				.filter((k) => {
					try {
						return readFileSync(`/proc/${k}/cmdline`, 'utf8').includes(repack);
					} catch {
						return false;
					}
				})
				.sort();
		const choose = async (page: Page, v: string) => {
			const put = await page.request.post(`${base}/api/anime/series/${held}/choice`, {
				data: { what: 'audio', v }
			});
			expect(put.ok()).toBe(true);
		};
		const seekTo = (page: Page, t: number) =>
			page.evaluate(async (t) => {
				const v = document.querySelector<HTMLVideoElement>('.player video')!;
				v.pause();
				v.currentTime = t;
				await new Promise((ok) => v.addEventListener('seeked', ok, { once: true }));
				return v.currentTime;
			}, t);

		test('a file whose sound the browser cannot decode plays through its converted copy, and seeks', async ({
			page
		}) => {
			test.setTimeout(90_000);
			await choose(page, 'JA');
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			await page.goto(`/read/${converted}`);
			await playingFrom(page);
			await press(page);
			// The first track's copy with its sound converted: never the file, which plays silent.
			expect((await state(page)).src).toMatch(/^blob:/);
			expect(listsAsked(asked, converted)).toEqual(['0 aac']);
			expect(asked.filter((u) => u.pathname === `/api/anime/file/${converted}`)).toEqual([]);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
			expect(tone(await heard(page))).toBe('JA');
			const from = (await state(page)).at;
			await expect.poll(async () => (await state(page)).at).toBeGreaterThan(from + 1);
			// Far ahead, paused: it lands there, and one ffmpeg wrote it all along.
			const where = await seekTo(page, 22);
			expect(where - 22).toBeGreaterThanOrEqual(-0.25);
			expect(where - 22).toBeLessThan(1);
			await expect.poll(async () => (await state(page)).ready).toBeGreaterThanOrEqual(2);
			expect(foldersOf(converted)).toHaveLength(1);
			expect(listsAsked(asked, converted)).toEqual(['0 aac']);
		});

		test('switches from the AC-3 track to the Opus one and back at the same second, and the tone heard changes', async ({
			page
		}) => {
			test.setTimeout(120_000);
			await choose(page, 'JA');
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			await page.goto(`/read/${converted}?t=4`);
			await playingFrom(page);
			await press(page);
			expect(tone(await heard(page))).toBe('JA');

			// EN, Opus: its plain copy, as before.
			const at = await seekTo(page, 10);
			await landing(page);
			await pick(page, 'English');
			const there = await landed(page);
			expect(there - at).toBeGreaterThanOrEqual(-0.25);
			expect(there - at).toBeLessThan(1);
			expect(listsAsked(asked, converted)).toEqual(['0 aac', '1 copy']);
			await expect(player(page).locator('.cells .grow')).toContainText('EN');
			expect(tone(await heard(page))).toBe('EN');

			// JA again: its converted copy, at the same second.
			await page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.pause());
			const back = (await state(page)).at;
			await landing(page);
			await pick(page, 'Japanese');
			const again = await landed(page);
			expect(again - back).toBeGreaterThanOrEqual(-0.25);
			expect(again - back).toBeLessThan(1);
			expect(listsAsked(asked, converted)).toEqual(['0 aac', '1 copy', '0 aac']);
			expect((await state(page)).src).toMatch(/^blob:/);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
			expect(tone(await heard(page))).toBe('JA');
		});

		test('a one-track AC-3 file plays through its converted copy, its track named as a lone one is', async ({
			page
		}) => {
			test.setTimeout(90_000);
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			await page.goto(`/read/${lone}`);
			await playingFrom(page);
			await press(page);
			expect((await state(page)).src).toMatch(/^blob:/);
			expect(listsAsked(asked, lone)).toEqual(['0 aac']);
			// One track is no choice: no code in the label, as before.
			await expect(player(page).locator('.cells .grow')).not.toContainText('JA');
			expect(Math.abs((await heard(page)) - 440)).toBeLessThan(15);
		});

		test('a converted copy that fails leaves the file at the same second, and is not asked again', async ({
			page
		}) => {
			test.setTimeout(90_000);
			await choose(page, 'JA');
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			let refused = 0;
			const fails = (route: import('@playwright/test').Route) => {
				refused++;
				return route.fulfill({ status: 502, body: 'the copy failed' });
			};
			await page.route(`**/api/anime/file/${converted}/audio/0/*.m4s`, fails);
			await page.route(`**/api/anime/file/${converted}/audio/0/*.init.mp4`, fails);
			await page.goto(`/read/${converted}?t=8`);
			await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
			await expect
				.poll(async () => (await state(page)).src, { timeout: 30_000 })
				.toBe(`${base}/api/anime/file/${converted}`);
			await expect
				.poll(async () => (await state(page)).ready, { timeout: 30_000 })
				.toBeGreaterThanOrEqual(1);
			const at = (await state(page)).at;
			expect(at).toBeGreaterThanOrEqual(7.9);
			expect(at).toBeLessThan(9);
			// The file plays its own track as it can; the copy is not tried again until a pick.
			await page.waitForTimeout(3_000);
			expect(listsAsked(asked, converted)).toEqual(['0 aac']);
			expect((await state(page)).src).toBe(`${base}/api/anime/file/${converted}`);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
		});

		test('a seek while playing waits for a converted copy the workstation is still writing, and keeps the download', async ({
			page
		}) => {
			test.setTimeout(180_000);
			const { STALL_S } = await import('../src/lib/library/player');
			await choose(page, 'JA');
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			const fresh = () =>
				asked.filter(
					(u) =>
						u.pathname === `/api/anime/episode/${converted}/videos` && u.searchParams.has('fresh')
				);
			// The piece holding 22 s (cut at 20 s) is not written yet, as a far
			// second of a 5.1 track's converted copy is not for half a minute or
			// more: each ask held 8 s and answered 503, as the server does, for
			// 50 s. That long, hls.js waits 8 s before an ask that is held 8 s:
			// 16 s from one answer to the next, past the stall clock.
			let first = 0;
			let refused = 0;
			await page.route(`**/api/anime/file/${converted}/audio/0/*.5.m4s`, async (route) => {
				first ||= Date.now();
				if (Date.now() - first >= 50_000) return route.continue();
				refused++;
				await new Promise((ok) => setTimeout(ok, 8_000));
				return route.fulfill({
					status: 503,
					headers: { 'retry-after': '1', 'cache-control': 'no-store' },
					body: 'not written yet'
				});
			});
			await page.goto(`/read/${converted}?t=4`);
			await playingFrom(page);
			await press(page);
			expect((await state(page)).paused).toBe(false);
			const seeked = page.evaluate(
				() =>
					new Promise<number>((ok) => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						v.addEventListener('seeked', () => ok(v.currentTime), { once: true });
						v.currentTime = 22;
					})
			);
			// Past the stall clock, still waiting on the copy: the download was not
			// dropped for the source, and nothing else was asked.
			await page.waitForTimeout((STALL_S + 4) * 1000);
			expect(fresh()).toEqual([]);
			expect(refused).toBeGreaterThanOrEqual(2);
			// And past the longest gap between two answers: the 503 at about 39 s,
			// the next at about 55 s (an 8 s wait, then an ask held 8 s), whose
			// stall would end at about 54 s. The piece comes at about 63 s.
			await page.waitForTimeout(Math.max(0, first + 58_000 - Date.now()));
			expect(fresh()).toEqual([]);
			expect(refused).toBeGreaterThanOrEqual(5);
			const waiting = await state(page);
			expect(waiting.src).toMatch(/^blob:/);
			expect(waiting.paused).toBe(false);
			expect(listsAsked(asked, converted)).toEqual(['0 aac']);
			const where = await seeked;
			expect(where - 22).toBeGreaterThanOrEqual(-0.25);
			expect(where - 22).toBeLessThan(1);
			await expect
				.poll(async () => (await state(page)).at, { timeout: 10_000 })
				.toBeGreaterThan(22.5);
			expect((await state(page)).src).toMatch(/^blob:/);
			expect(listsAsked(asked, converted)).toEqual(['0 aac']);
			expect(fresh()).toEqual([]);
			test.info().annotations.push({
				type: 'measured',
				description: `${refused} answers 503 over ${Date.now() - first} ms, landed at ${where.toFixed(3)} s`
			});
		});

		/**
		 * The round's 503 route on [converted]'s piece holding 22 s, as the seek
		 * case's: each ask held 8 s and answered 503 for 50 s from the first,
		 * then the piece. What it saw, and the `?fresh=1` asks the page made.
		 */
		async function stillWritten(page: Page) {
			const asked: URL[] = [];
			page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
			const held = { first: 0, refused: 0 };
			await page.route(`**/api/anime/file/${converted}/audio/0/*.5.m4s`, async (route) => {
				held.first ||= Date.now();
				if (Date.now() - held.first >= 50_000) return route.continue();
				held.refused++;
				await new Promise((ok) => setTimeout(ok, 8_000));
				return route.fulfill({
					status: 503,
					headers: { 'retry-after': '1', 'cache-control': 'no-store' },
					body: 'not written yet'
				});
			});
			const fresh = () =>
				asked.filter(
					(u) =>
						u.pathname === `/api/anime/episode/${converted}/videos` && u.searchParams.has('fresh')
				);
			return { asked, held, fresh };
		}
		/**
		 * Waits out the long run of 503s, checking as it goes, never after a
		 * landing: past the stall clock from [from] (the press or the pick
		 * that started the wait), and past the longest gap between two answers
		 * (58 s from the first ask); then the landing past 22.5 s on the copy.
		 */
		async function waitsForTheCopy(
			page: Page,
			w: Awaited<ReturnType<typeof stillWritten>>,
			from: number,
			lists: string[]
		) {
			const { STALL_S } = await import('../src/lib/library/player');
			await page.waitForTimeout(Math.max(0, from + (STALL_S + 4) * 1000 - Date.now()));
			expect(w.fresh()).toEqual([]);
			expect(w.held.refused).toBeGreaterThanOrEqual(2);
			// Playing, so the stall clock runs: paused, it never would.
			expect((await state(page)).paused).toBe(false);
			await page.waitForTimeout(Math.max(0, w.held.first + 58_000 - Date.now()));
			expect(w.fresh()).toEqual([]);
			expect(w.held.refused).toBeGreaterThanOrEqual(5);
			const waiting = await state(page);
			expect(waiting.src).toMatch(/^blob:/);
			expect(waiting.paused).toBe(false);
			expect(listsAsked(w.asked, converted)).toEqual(lists);
			await expect
				.poll(async () => (await state(page)).at, { timeout: 10_000 })
				.toBeGreaterThan(22.5);
			expect((await state(page)).src).toMatch(/^blob:/);
			expect(listsAsked(w.asked, converted)).toEqual(lists);
			expect(w.fresh()).toEqual([]);
		}
		/**
		 * The page left (its pagehide lets the copy go), and no ffmpeg of the
		 * preview left writing, so the stop case after these finds its own one
		 * alone. Not by the back link: the series screen it lands on starts
		 * ffmpegs of its own (an episode's still, a seek preview's sprite),
		 * which the stop case would count (measured: two at its start).
		 */
		async function leaves(page: Page) {
			const pid = preview!.pid!;
			await page.goto('about:blank');
			await expect.poll(() => ffmpegsOf(pid), { timeout: 10_000 }).toEqual([]);
		}

		test('a far open waits for a converted copy the workstation is still writing, and keeps the download', async ({
			page
		}) => {
			test.setTimeout(180_000);
			await choose(page, 'JA');
			const w = await stillWritten(page);
			await page.goto(`/read/${converted}?t=22`);
			// Not `playingFrom`: nothing can play at 22 s while its piece is held.
			await expect(player(page).locator('.cells .grow')).toContainText('240P', {
				timeout: 30_000
			});
			await press(page);
			const pressed = Date.now();
			// hls.js asked the piece at load, before the press.
			expect(w.held.first).toBeGreaterThan(0);
			await waitsForTheCopy(page, w, pressed, ['0 aac']);
			test.info().annotations.push({
				type: 'measured',
				description: `${w.held.refused} answers 503 over ${Date.now() - w.held.first} ms, the press ${pressed - w.held.first} ms after the first ask`
			});
			await leaves(page);
		});

		test('a switch back to the converted track waits for the copy the workstation is still writing, and keeps the download', async ({
			page
		}) => {
			test.setTimeout(180_000);
			await choose(page, 'EN');
			const w = await stillWritten(page);
			await page.goto(`/read/${converted}?t=4`);
			await playingFrom(page);
			await press(page);
			// EN, Opus: its plain copy, which the route never holds.
			expect(listsAsked(w.asked, converted)).toEqual(['1 copy']);
			const at = await seekTo(page, 22);
			expect(at - 22).toBeGreaterThanOrEqual(-0.25);
			await pick(page, 'Japanese');
			const picked = Date.now();
			// The attach plays by itself: the page has had its press.
			await expect.poll(async () => (await state(page)).paused).toBe(false);
			await waitsForTheCopy(page, w, picked, ['1 copy', '0 aac']);
			await expect(player(page).locator('.cells .grow')).toContainText('JA');
			test.info().annotations.push({
				type: 'measured',
				description: `${w.held.refused} answers 503 over ${Date.now() - w.held.first} ms, the pick ${w.held.first - picked} ms before the first ask`
			});
			await leaves(page);
		});

		type Sample = { t: number; panel: string | null; landed: boolean };
		test('BUFFERING stays up through a converted copy’s long wait, counting from its start', async ({
			page
		}) => {
			test.setTimeout(180_000);
			await choose(page, 'JA');
			const w = await stillWritten(page);
			// The panel's words and whether the element has landed (something to
			// play where it is, no seek pending), every 100 ms, from the page's own
			// clock, as browse-player-stall's sampler reads them. Landed, not past
			// a second: the element plays from 22 s at the landing, and is past
			// 22.5 s only half a second later, with the panel rightly gone.
			await page.addInitScript(() => {
				const s = window as unknown as { __panels: Sample[] };
				s.__panels = [];
				setInterval(() => {
					const v = document.querySelector<HTMLVideoElement>('.player video');
					s.__panels.push({
						t: performance.now(),
						panel: document.querySelector('.panel.buffer')?.textContent ?? null,
						landed: !!v && v.readyState >= 3 && !v.seeking && v.currentTime >= 22
					});
				}, 100);
			});
			await page.goto(`/read/${converted}?t=4`);
			await playingFrom(page);
			await press(page);
			await page.evaluate(() => {
				document.querySelector<HTMLVideoElement>('.player video')!.currentTime = 22;
			});
			await expect
				.poll(async () => (await state(page)).at, { timeout: 80_000, intervals: [500] })
				.toBeGreaterThan(22.5);
			// Two seconds past the landing, for the panel to go.
			await page.waitForTimeout(2_000);
			expect(w.held.refused).toBeGreaterThanOrEqual(5);
			expect(w.fresh()).toEqual([]);
			const samples = await page.evaluate(
				() => (window as unknown as { __panels: Sample[] }).__panels
			);
			const seconds = (p: string | null) =>
				p === null ? null : Number(/BUFFERING\s*(\d+)\s*S/.exec(p)?.[1] ?? NaN);
			const shown = samples.findIndex((s) => s.panel !== null);
			const landed = samples.findIndex((s, i) => i > shown && s.landed);
			expect(shown, 'the panel never showed').toBeGreaterThanOrEqual(0);
			expect(landed, 'no landing sampled').toBeGreaterThan(shown);
			const wait = samples.slice(shown, landed);
			// Every sample of the wait shows it, and its number never goes down.
			const gaps = wait.filter((s) => s.panel === null).map((s) => Math.round(s.t - wait[0].t));
			expect(gaps, 'ms into the wait the panel was gone').toEqual([]);
			const counted = wait.map((s) => seconds(s.panel)!);
			const drops = counted.flatMap((n, i) =>
				i > 0 && n < counted[i - 1] ? [`${counted[i - 1]} → ${n} at ${i * 100} ms`] : []
			);
			expect(drops).toEqual([]);
			// The whole wait in one count: 30 S by 40 s into it, well past one answer's 8 s.
			const by40 = wait.filter((s) => s.t - wait[0].t <= 40_000).at(-1)!;
			expect(seconds(by40.panel)).toBeGreaterThanOrEqual(30);
			// And gone within two seconds of the landing.
			const after = samples.filter((s) => s.t > samples[landed].t + 2_000);
			expect(after.length).toBeGreaterThan(0);
			expect(after.filter((s) => s.panel !== null)).toEqual([]);
			test.info().annotations.push({
				type: 'measured',
				description: `${w.held.refused} answers 503; the panel up ${Math.round(wait.at(-1)!.t - wait[0].t)} ms, last ${counted.at(-1)} S; its words: ${wait.at(-1)!.panel}`
			});
			await leaves(page);
		});

		test('a converted copy still being written is stopped when the player leaves', async ({
			page
		}) => {
			test.setTimeout(90_000);
			const pid = preview!.pid!;
			await page.goto(`/read/${long}`);
			await playingFrom(page);
			await press(page);
			expect((await state(page)).src).toMatch(/^blob:/);
			// Twenty minutes of sound to encode: its ffmpeg is still at it.
			const writing = ffmpegsOf(pid);
			expect(writing).toHaveLength(1);
			expect(foldersOf(long)).toHaveLength(1);
			await page.mouse.move(120, 120);
			await page.mouse.move(640, 300);
			await player(page).locator('header.top a.back').click();
			await expect(page).toHaveURL(/\/series\//);
			await expect.poll(() => writing.filter(alive), { timeout: 5_000 }).toEqual([]);
			await expect.poll(() => foldersOf(long), { timeout: 5_000 }).toEqual([]);
			expect(ffmpegsOf(pid)).toEqual([]);
		});

		test.describe('a picture the browser cannot take, through its copy with the picture converted', () => {
			let hevc = 0;
			let pictureSeries = 0;
			let pid = 0;

			test.beforeAll(async () => {
				test.setTimeout(240_000);
				const parts = join(work, 'parts');
				const own = join(work, 'library', 'anime', 'Converted Picture');
				mkdirSync(own, { recursive: true });
				const ffmpeg = (...args: string[]) =>
					execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
				// HEVC 8-bit at 720p, which this Chromium takes neither in Matroska nor
				// in MediaSource: 30 s encoded, then copied forty times over, so the
				// encode is still far behind when the player seeks. A key frame every
				// 250 frames (10.4 s), off the 4 s grid as a release's are, so a run
				// started far in seeks to seconds before its cut; and the clip's
				// second drawn in its corner (`secondShown`).
				ffmpeg(
					...['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=30'],
					...['-f', 'lavfi', '-i', 'nullsrc=size=160x90:rate=24:duration=30'],
					...['-filter_complex', "[1]geq=lum='16+7*floor(T)':cb=128:cr=128[b];[0][b]overlay=0:0"],
					...['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
					...['-x265-params', 'log-level=error:keyint=250:min-keyint=250:scenecut=0'],
					join(parts, 'hevc.mkv')
				);
				ffmpeg(
					...['-stream_loop', '39', '-i', join(parts, 'hevc.mkv')],
					...['-c', 'copy', join(parts, 'hevc-long.mkv')]
				);
				ffmpeg(
					...['-f', 'lavfi', '-i', 'sine=frequency=660:duration=1200'],
					...['-c:a', 'libopus', join(parts, 'long-en.webm')]
				);
				const site = await loopbackMux(parts);
				try {
					await site.mux(join(own, 'hevc.mkv'), {
						video: 'hevc-long.mkv',
						audio: [
							{ file: 'long-ac3.mka', lang: 'Japanese' },
							{ file: 'long-en.webm', lang: 'English' }
						],
						title: 'hevc.mkv'
					});
				} finally {
					await site.close();
				}
				const db = new Database(join(work, 'library.sqlite'));
				try {
					const root = (
						db.prepare(`SELECT id FROM roots WHERE name = 'Made'`).get() as { id: number }
					).id;
					pictureSeries = Number(
						db
							.prepare(
								`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
								VALUES (?, 'Converted Picture', 'anime', 280, ?, ?, 'aniyomi:7000:/show/converted-picture', 'Made Up Source')`
							)
							.run(root, Date.now(), own).lastInsertRowid
					);
					hevc = Number(
						db
							.prepare(
								`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s)
								VALUES (?, 1, 'Ep. 1', '', 0, 1, 'hevc.mkv', '/ep/converted-picture/1', 1, 1, 1200)`
							)
							.run(pictureSeries).lastInsertRowid
					);
				} finally {
					db.close();
				}
				pid = preview!.pid!;
			});

			/**
			 * Each case starts on JA with no ffmpeg of the preview running (the last
			 * case's player let go when its page left), and leaves the same way.
			 */
			test.beforeEach(async ({ page }) => {
				const put = await page.request.post(`${base}/api/anime/series/${pictureSeries}/choice`, {
					data: { what: 'audio', v: 'JA' }
				});
				expect(put.ok()).toBe(true);
				await expect.poll(writers, { timeout: 20_000 }).toEqual([]);
			});
			test.afterEach(async ({ page }) => {
				await page.goto('about:blank');
				await expect.poll(writers, { timeout: 10_000 }).toEqual([]);
			});

			/** The picture the element draws: its width, 0 where it decodes none. */
			const drawn = (page: Page) =>
				page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.videoWidth);
			async function playingAt(page: Page) {
				await expect(player(page).locator('.cells .grow')).toContainText('720P', {
					timeout: 30_000
				});
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 60_000 })
					.toBeGreaterThanOrEqual(3);
			}
			/** The ffmpeg children of the preview writing a copy: one per run now writing. */
			const writers = () => copyRunsOf(pid);

			test('plays from its copy with the picture converted, never the file, and the tone of its track', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				await page.goto(`/read/${hevc}`);
				await playingAt(page);
				await press(page);
				expect((await state(page)).src).toMatch(/^blob:/);
				// AC-3 is not taken in a copy either: the picture converted, the sound to AAC.
				expect(listsAsked(asked, hevc)).toEqual(['0 aac p720']);
				expect(asked.filter((u) => u.pathname === `/api/anime/file/${hevc}`)).toEqual([]);
				expect(await drawn(page)).toBeGreaterThan(0);
				await expect(player(page).locator('.cells .grow')).toContainText('JA');
				expect(tone(await heard(page))).toBe('JA');
				const from = (await state(page)).at;
				await expect.poll(async () => (await state(page)).at).toBeGreaterThan(from + 1);
			});

			test('seeks far past what is written by a run started there, and back to a written piece starting nothing', async ({
				page
			}) => {
				test.setTimeout(150_000);
				await page.goto(`/read/${hevc}`);
				await playingAt(page);
				await press(page);
				const before = writers();
				expect(before).toHaveLength(1);
				// Fifteen minutes in: far past what one encode wrote in these seconds.
				const where = await seekTo(page, 900);
				expect(where - 900).toBeGreaterThanOrEqual(-0.25);
				expect(where - 900).toBeLessThan(1);
				await expect.poll(writers, { timeout: 15_000 }).not.toEqual(before);
				const after = writers();
				expect(after).toHaveLength(1);
				expect(before.filter(alive)).toEqual([]);
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 30_000 })
					.toBeGreaterThanOrEqual(2);
				expect(await drawn(page)).toBeGreaterThan(0);
				// Back to the start, written before the seek: served from disk.
				const back = await seekTo(page, 2);
				expect(back - 2).toBeGreaterThanOrEqual(-0.25);
				expect(back - 2).toBeLessThan(1);
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 15_000 })
					.toBeGreaterThanOrEqual(2);
				expect(writers()).toEqual(after);
			});

			test('switches from the AC-3 track to the Opus one and back at the same second, the tone changing', async ({
				page
			}) => {
				test.setTimeout(150_000);
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				await page.goto(`/read/${hevc}?t=300`);
				await playingAt(page);
				await press(page);
				expect(tone(await heard(page))).toBe('JA');
				const at = await seekTo(page, 310);
				await landing(page);
				await pick(page, 'English');
				const there = await landed(page);
				expect(there - at).toBeGreaterThanOrEqual(-0.25);
				expect(there - at).toBeLessThan(1);
				// A run started 8 s past the source's key frame at 300 s, its Opus copied.
				await showsItsSecond(page);
				// Opus is taken in a copy: the picture converted, the sound as it is.
				expect(listsAsked(asked, hevc)).toEqual(['0 aac p720', '1 copy p720']);
				await expect(player(page).locator('.cells .grow')).toContainText('EN');
				expect(tone(await heard(page))).toBe('EN');
				await page.evaluate(() =>
					document.querySelector<HTMLVideoElement>('.player video')!.pause()
				);
				const back = (await state(page)).at;
				await landing(page);
				await pick(page, 'Japanese');
				const again = await landed(page);
				expect(again - back).toBeGreaterThanOrEqual(-0.25);
				expect(again - back).toBeLessThan(1);
				await showsItsSecond(page);
				expect(listsAsked(asked, hevc)).toEqual(['0 aac p720', '1 copy p720', '0 aac p720']);
				expect(tone(await heard(page))).toBe('JA');
			});

			// A seam between two runs, crossed in playback: opened at 309 s, the
			// first piece asked (77, from 308 s, 8 s past the source's key frame
			// at 300 s) restarts the encode there; a seek back to 298 s, where
			// nothing is written, starts a run at 74, which stops at the first
			// run's 77. (Opened at 308 s, hls.js asks 76 first: a start on a
			// piece's edge takes the one before.)
			// Playing on crosses from that run's piece 76 into the other's 77,
			// whose sound must start where 76's ends: a hole splits `buffered`,
			// the element waits, and hls.js skips past it by moving the clock (a
			// `seeking` nobody asked for), picture and speech lost. The clock
			// cannot say where it is, so the end is read off the picture. JA's
			// sound is encoded to AAC, EN's copied.
			for (const [lang, sound] of [
				['JA', 'encoded'],
				['EN', 'copied']
			] as const)
				test(`plays across a seam between two runs, its sound ${sound}: one buffered range, no wait and no skip, the picture its second`, async ({
					page
				}) => {
					test.setTimeout(150_000);
					const put = await page.request.post(`${base}/api/anime/series/${pictureSeries}/choice`, {
						data: { what: 'audio', v: lang }
					});
					expect(put.ok()).toBe(true);
					await page.goto(`/read/${hevc}?t=309`);
					await playingAt(page);
					await press(page);
					await expect(player(page).locator('.cells .grow')).toContainText(lang);
					await expect
						.poll(async () => (await state(page)).at, { timeout: 30_000 })
						.toBeGreaterThan(309.5);
					const started = writers();
					expect(started).toHaveLength(1);
					const back = await seekTo(page, 298);
					expect(back - 298).toBeGreaterThanOrEqual(-0.25);
					expect(back - 298).toBeLessThan(1);
					// The seek back started a run of its own in the far one's place.
					await expect.poll(writers, { timeout: 15_000 }).not.toEqual(started);
					await page.evaluate(() =>
						document.querySelector<HTMLVideoElement>('.player video')!.play()
					);
					await expect
						.poll(async () => (await state(page)).at, { timeout: 30_000 })
						.toBeGreaterThan(298.5);
					// From the landing on: every wait and every seek the element meets.
					await page.evaluate(() => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						const w = window as unknown as { met: string[] };
						w.met = [];
						for (const e of ['waiting', 'seeking'])
							v.addEventListener(e, () => w.met.push(`${e} at ${v.currentTime.toFixed(3)}`));
					});
					// Past the seam at 308 s: the clip's second 10 (310 s), from its 28 (298 s).
					await expect
						.poll(
							async () => {
								const { shown } = await secondShown(page);
								return shown >= 10 && shown < 20;
							},
							{ timeout: 30_000 }
						)
						.toBe(true);
					const seen = await page.evaluate(() => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						const b = v.buffered;
						return {
							met: (window as unknown as { met: string[] }).met,
							ranges: Array.from({ length: b.length }, (_, i) => [b.start(i), b.end(i)])
						};
					});
					expect(seen.met).toEqual([]);
					expect(seen.ranges, JSON.stringify(seen.ranges)).toHaveLength(1);
					expect(seen.ranges[0][0]).toBeLessThanOrEqual(306);
					expect(seen.ranges[0][1]).toBeGreaterThanOrEqual(310);
					await showsItsSecond(page);
					// The seam was where it is said to be: one run's pieces end at 76, and
					// another's start at 77.
					const [copy] = foldersOf(hevc);
					const ls = (dir: string) => execFileSync('ls', [dir]).toString().split('\n');
					const runs = ls(join(repack, copy))
						.filter((r) => /^r\d+$/.test(r))
						.map((r) =>
							ls(join(repack, copy, r))
								.filter((f) => /^\d+\.m4s$/.test(f))
								.map((f) => Number.parseInt(f))
						);
					expect(runs.some((p) => p.includes(76) && !p.includes(77))).toBe(true);
					expect(runs.some((p) => Math.min(...p) === 77)).toBe(true);
				});

			test('leaving mid-encode stops its ffmpeg and its pieces go, by the back link and by leaving the page', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const playing = async () => {
					await page.goto(`/read/${hevc}`);
					await playingAt(page);
					await press(page);
					expect(writers()).toHaveLength(1);
					expect(foldersOf(hevc)).toHaveLength(1);
				};
				await playing();
				const first = writers();
				await page.mouse.move(120, 120);
				await page.mouse.move(640, 300);
				await player(page).locator('header.top a.back').click();
				await expect(page).toHaveURL(/\/series\//);
				await expect.poll(() => first.filter(alive), { timeout: 5_000 }).toEqual([]);
				await expect.poll(() => foldersOf(hevc), { timeout: 5_000 }).toEqual([]);
				expect(writers()).toEqual([]);

				await playing();
				const second = writers();
				await page.goto('about:blank');
				await expect.poll(() => second.filter(alive), { timeout: 5_000 }).toEqual([]);
				await expect.poll(() => foldersOf(hevc), { timeout: 5_000 }).toEqual([]);
				expect(writers()).toEqual([]);
			});

			test('an encode slower than the picture plays steps down to the lower copy, then leaves for the file at the same second, never the source', async ({
				page
			}) => {
				test.setTimeout(180_000);
				const { STALL_S } = await import('../src/lib/library/player');
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				// Every piece from 40 s on, at either height, held 8 s and answered
				// 503, as the server answers a piece an encode below real time has not
				// reached: it never catches up. The pieces before it come as written.
				let refused = 0;
				await page.route(`**/api/anime/file/${hevc}/audio/0/*.p*.m4s`, async (route) => {
					const n = Number(/\.(\d+)\.m4s$/.exec(route.request().url())![1]);
					if (n < 10) return route.continue();
					refused++;
					await new Promise((ok) => setTimeout(ok, 8_000));
					return route
						.fulfill({
							status: 503,
							headers: { 'retry-after': '1', 'cache-control': 'no-store' },
							body: 'not written yet'
						})
						.catch(() => undefined);
				});
				await page.goto(`/read/${hevc}?t=4`);
				await playingAt(page);
				await press(page);
				expect((await state(page)).src).toMatch(/^blob:/);
				await page.evaluate(() => {
					document.querySelector<HTMLVideoElement>('.player video')!.currentTime = 60;
				});
				// The stall clock, then the 480 copy (an encode is wanted already),
				// then the file: a converted copy is not waited for as a plain one is.
				await expect(player(page).locator('.cells .grow')).toContainText('480P', {
					timeout: (STALL_S + 15) * 1000
				});
				await expect
					.poll(async () => (await state(page)).src, { timeout: (STALL_S + 30) * 1000 })
					.toBe(`${base}/api/anime/file/${hevc}`);
				expect(refused).toBeGreaterThanOrEqual(1);
				const at = (await state(page)).at;
				expect(at).toBeGreaterThanOrEqual(59.9);
				expect(at).toBeLessThan(61);
				expect(
					asked.filter(
						(u) => u.pathname === `/api/anime/episode/${hevc}/videos` && u.searchParams.has('fresh')
					)
				).toEqual([]);
				expect(listsAsked(asked, hevc)).toEqual(['0 aac p720', '0 aac p480']);
			});

			test('a second tab far from the first on the same copy: each its own run, and both play on', async ({
				page,
				context
			}) => {
				test.setTimeout(150_000);
				await page.goto(`/read/${hevc}`);
				await playingAt(page);
				await press(page);
				const other = await context.newPage();
				await other.goto(`/read/${hevc}?t=900`);
				await playingAt(other);
				await press(other);
				await expect.poll(writers, { timeout: 15_000 }).toHaveLength(2);
				// One copy, two runs: neither restarts the other.
				expect(foldersOf(hevc)).toHaveLength(1);
				const runs = writers();
				const [a, b] = [(await state(page)).at, (await state(other)).at];
				expect(b).toBeGreaterThan(890);
				await expect
					.poll(async () => (await state(page)).at, { timeout: 20_000 })
					.toBeGreaterThan(a + 4);
				await expect
					.poll(async () => (await state(other)).at, { timeout: 20_000 })
					.toBeGreaterThan(b + 4);
				expect(writers()).toEqual(runs);
				await other.goto('about:blank');
				await other.close();
			});
		});

		test.describe('a downloaded file’s lower qualities, attached only by a press', () => {
			let hd = 0;
			let hdSeries = 0;
			let pid = 0;

			test.beforeAll(async () => {
				test.setTimeout(240_000);
				const parts = join(work, 'parts');
				const own = join(work, 'library', 'anime', 'Lower Qualities');
				mkdirSync(own, { recursive: true });
				const ffmpeg = (...args: string[]) =>
					execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
				// VP9 at 1080p, which this Chromium decodes: 30 s encoded, then copied
				// twenty times over, so a far seek asks the file for bytes it has not read.
				// A key frame every 250 frames, off the grid: a lower quality's run
				// started far in seeks to seconds before its cut. The clip's second
				// drawn in its corner (`secondShown`).
				ffmpeg(
					...['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24:duration=30'],
					...['-f', 'lavfi', '-i', 'nullsrc=size=240x135:rate=24:duration=30'],
					...['-filter_complex', "[1]geq=lum='16+7*floor(T)':cb=128:cr=128[b];[0][b]overlay=0:0"],
					...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8'],
					...['-b:v', '1M', '-g', '250', '-keyint_min', '250', join(parts, 'hd30.webm')]
				);
				ffmpeg(
					...['-stream_loop', '19', '-i', join(parts, 'hd30.webm')],
					...['-c', 'copy', join(parts, 'hd.webm')]
				);
				ffmpeg(
					...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=600'],
					...['-c:a', 'libopus', join(parts, 'ja-long.webm')]
				);
				const site = await loopbackMux(parts);
				try {
					await site.mux(join(own, 'hd.mkv'), {
						video: 'hd.webm',
						audio: [{ file: 'ja-long.webm', lang: 'Japanese' }],
						title: 'hd.mkv'
					});
				} finally {
					await site.close();
				}
				// The reader's own subtitle file beside it, as another player would
				// find it: one line over the whole ten minutes.
				(await import('node:fs')).writeFileSync(
					join(own, 'hd.en.srt'),
					'1\r\n00:00:00,000 --> 00:10:00,000\r\nA line from the reader’s own file\r\n'
				);
				const db = new Database(join(work, 'library.sqlite'));
				try {
					const root = (
						db.prepare(`SELECT id FROM roots WHERE name = 'Made'`).get() as { id: number }
					).id;
					hdSeries = Number(
						db
							.prepare(
								`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
								VALUES (?, 'Lower Qualities', 'anime', 120, ?, ?, 'aniyomi:7000:/show/lower-qualities', 'Made Up Source')`
							)
							.run(root, Date.now(), own).lastInsertRowid
					);
					hd = Number(
						db
							.prepare(
								`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s)
								VALUES (?, 1, 'Ep. 1', '', 0, 1, 'hd.mkv', '/ep/lower-qualities/1', 1, 1, 600)`
							)
							.run(hdSeries).lastInsertRowid
					);
				} finally {
					db.close();
				}
				pid = preview!.pid!;
			});

			const writers = () => copyRunsOf(pid);
			test.beforeEach(async () => {
				await expect.poll(writers, { timeout: 20_000 }).toEqual([]);
			});
			test.afterEach(async ({ page }) => {
				await page.goto('about:blank');
				await expect.poll(writers, { timeout: 10_000 }).toEqual([]);
			});

			/** Anything asked under the file's `/audio/`: a copy of any kind. */
			const copiesAsked = (asked: URL[]) =>
				asked.filter((u) => u.pathname.startsWith(`/api/anime/file/${hd}/audio/`));
			const drawn = (page: Page) =>
				page.evaluate(() => document.querySelector<HTMLVideoElement>('.player video')!.videoWidth);
			async function playingFile(page: Page) {
				await expect
					.poll(async () => (await state(page)).src, { timeout: 30_000 })
					.toBe(`${base}/api/anime/file/${hd}`);
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 30_000 })
					.toBeGreaterThanOrEqual(3);
			}
			/** A quality pressed in the sheet's QUALITY row, by its name. */
			async function quality(page: Page, name: string) {
				await page.mouse.move(120, 120);
				await page.mouse.move(640, 300 + Math.random() * 10);
				await player(page).locator('.cells .grow').click();
				const sheet = page.getByRole('dialog', { name: 'Playback settings' });
				await expect(sheet).toBeVisible();
				const row = sheet
					.locator('.srow2')
					.filter({ has: page.locator('.lab', { hasText: /^QUALITY$/ }) });
				await expect(row.getByRole('button')).toHaveText(['1080P', '720P', '480P']);
				await row.getByRole('button', { name, exact: true }).click();
				await sheet.getByRole('button', { name: 'Close' }).click();
				await expect(sheet).toBeHidden();
			}

			test('the reader’s own subtitle file beside it is listed in SUBTITLES and drawn', async ({
				page
			}) => {
				test.setTimeout(90_000);
				const read = page.waitForResponse((r) =>
					r.url().endsWith(`/api/anime/file/${hd}/subtitle/0`)
				);
				await page.goto(`/read/${hd}?t=20`);
				await playingFile(page);
				const answer = await read;
				expect(answer.status()).toBe(200);
				expect(await answer.text()).toMatch(/^WEBVTT/);
				// The first track is on by default, and the file has none of its own.
				await expect(page.locator('.player .subs .line')).toHaveText(
					'A line from the reader’s own file'
				);
				await page.mouse.move(120, 120);
				await page.mouse.move(640, 300);
				await player(page).locator('.cells .grow').click();
				const sheet = page.getByRole('dialog', { name: 'Playback settings' });
				const subs = sheet.getByRole('group', { name: 'Subtitles' }).getByRole('button');
				await expect(subs).toHaveText(['OFF', 'EN']);
				await expect(subs.nth(1)).toHaveAttribute('aria-pressed', 'true');
				await subs.nth(0).click();
				await expect(page.locator('.player .subs')).toHaveCount(0);
			});

			test.describe('on a phone', () => {
				test.use({ viewport: { width: 390, height: 844 } });

				test('a phone, capped at 720, opens the 1080p file it decodes as it is: nothing is encoded', async ({
					page
				}) => {
					test.setTimeout(90_000);
					const asked: URL[] = [];
					page.on('request', (r) => asked.push(new URL(r.url())));
					await page.goto(`/read/${hd}`);
					await playingFile(page);
					await page.waitForTimeout(3_000);
					expect(copiesAsked(asked)).toEqual([]);
					expect(writers()).toEqual([]);
				});
			});

			test('the QUALITY row’s 480P attaches its converted copy at the same second, and 1080P the file again', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				await page.goto(`/read/${hd}?t=20`);
				await playingFile(page);
				await press(page);
				expect(copiesAsked(asked)).toEqual([]);
				// Past a new run's reach (8 pieces), so the copy's run starts there,
				// at piece 17 (68 s), 8 s past the source's key frame at 60 s, its Opus copied.
				const at = await seekTo(page, 70);
				await landing(page);
				await quality(page, '480P');
				const there = await landed(page);
				expect(there - at).toBeGreaterThanOrEqual(-0.25);
				expect(there - at).toBeLessThan(1);
				await showsItsSecond(page);
				expect(listsAsked(asked, hd)).toEqual(['0 copy p480']);
				expect((await state(page)).src).toMatch(/^blob:/);
				expect(await drawn(page)).toBe(854);
				await expect(player(page).locator('.cells .grow')).toContainText('480P');
				expect(writers()).toHaveLength(1);
				// Back to the file: the copy is let go, and its encode stops.
				await page.evaluate(() =>
					document.querySelector<HTMLVideoElement>('.player video')!.pause()
				);
				const back = (await state(page)).at;
				await landing(page);
				await quality(page, '1080P');
				const again = await landed(page);
				expect(again - back).toBeGreaterThanOrEqual(-0.25);
				expect(again - back).toBeLessThan(1);
				expect((await state(page)).src).toBe(`${base}/api/anime/file/${hd}`);
				await expect.poll(writers, { timeout: 5_000 }).toEqual([]);
			});

			test('a lower quality whose copy fails plays the file at the same second, and is not asked again', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				let refused = 0;
				const fails = (route: import('@playwright/test').Route) => {
					refused++;
					return route.fulfill({ status: 502, body: 'the copy failed' });
				};
				await page.route(`**/api/anime/file/${hd}/audio/0/*.p480.*`, fails);
				await page.goto(`/read/${hd}?t=20`);
				await playingFile(page);
				await press(page);
				const at = await seekTo(page, 30);
				await quality(page, '480P');
				await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
				await expect
					.poll(async () => (await state(page)).src, { timeout: 30_000 })
					.toBe(`${base}/api/anime/file/${hd}`);
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 30_000 })
					.toBeGreaterThanOrEqual(1);
				const now = (await state(page)).at;
				expect(now - at).toBeGreaterThanOrEqual(-0.25);
				expect(now - at).toBeLessThan(2);
				await page.waitForTimeout(3_000);
				expect(listsAsked(asked, hd)).toEqual(['0 copy p480']);
			});

			/**
			 * The file stalled far in: every ask of the file from now on held, as a
			 * link that stopped carrying it would. What was held is let go at the end.
			 */
			async function stallFile(page: Page) {
				const held: import('@playwright/test').Route[] = [];
				let hold = false;
				await page.route(`**/api/anime/file/${hd}`, (route) =>
					hold ? void held.push(route) : route.continue()
				);
				await page.goto(`/read/${hd}?t=20`);
				await playingFile(page);
				await press(page);
				hold = true;
				await page.evaluate(() => {
					document.querySelector<HTMLVideoElement>('.player video')!.currentTime = 540;
				});
				return async () => {
					hold = false;
					for (const r of held) await r.abort().catch(() => undefined);
				};
			}

			test('the BUFFERING panel names a lower quality, and its press attaches that copy at the same second', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const asked: URL[] = [];
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				const release = await stallFile(page);
				const button = page.getByRole('button', { name: '720P NOW →' });
				await expect(button).toBeVisible({ timeout: 10_000 });
				expect(copiesAsked(asked)).toEqual([]);
				await landing(page);
				await button.click();
				const there = await landed(page);
				expect(there - 540).toBeGreaterThanOrEqual(-0.25);
				expect(there - 540).toBeLessThan(1);
				expect(listsAsked(asked, hd)).toEqual(['0 copy p720']);
				await expect(player(page).locator('.cells .grow')).toContainText('720P');
				await release();
			});

			test('the stall timer never takes a lower quality by itself: nothing is encoded past the stall clock', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const { STALL_S } = await import('../src/lib/library/player');
				const asked: URL[] = [];
				page.on('request', (r) => asked.push(new URL(r.url())));
				const release = await stallFile(page);
				await expect(page.getByRole('button', { name: '720P NOW →' })).toBeVisible({
					timeout: 10_000
				});
				await page.waitForTimeout((STALL_S + 4) * 1000);
				expect(copiesAsked(asked)).toEqual([]);
				expect(writers()).toEqual([]);
				await release();
			});
		});

		test.describe('a subtitle track that is pictures, drawn into a converted copy', () => {
			let drawn = 0;
			let pid = 0;
			/** The box the PGS track draws, on a 640x360 picture: opaque green. */
			const BOX = { x: 40, y: 280, w: 560, h: 40 };

			/**
			 * A PGS (`.sup`) stream written by hand, as no ffmpeg encodes one: [BOX]
			 * in one opaque green, shown over each [on, off) span. Each display set
			 * is its segments, PCS, WDS, PDS, ODS and END; one with an empty PCS
			 * clears it, and one at 0 keeps the track's clock where it is (an
			 * input's clock starts at its first time).
			 */
			function sup(W: number, H: number, spans: [number, number][]): Buffer {
				const seg = (at: number, kind: number, body: Buffer) => {
					const head = Buffer.alloc(13);
					const t = Math.round(at * 90000);
					head.write('PG', 0, 'latin1');
					head.writeUInt32BE(t, 2);
					head.writeUInt32BE(t, 6);
					head.writeUInt8(kind, 10);
					head.writeUInt16BE(body.length, 11);
					return Buffer.concat([head, body]);
				};
				const u16 = (...v: number[]) => Buffer.from(v.flatMap((n) => [n >> 8, n & 255]));
				const window = Buffer.concat([Buffer.from([1, 0]), u16(BOX.x, BOX.y, BOX.w, BOX.h)]);
				let n = 0;
				const clear = (at: number) => [
					seg(
						at,
						0x16,
						Buffer.concat([u16(W, H), Buffer.from([0x10]), u16(n++), Buffer.from([0, 0, 0, 0])])
					),
					seg(at, 0x17, window),
					seg(at, 0x80, Buffer.alloc(0))
				];
				const out: Buffer[] = clear(0);
				for (const [on, off] of spans) {
					const pcs = Buffer.concat([
						u16(W, H),
						Buffer.from([0x10]),
						u16(n++),
						Buffer.from([0x80, 0, 0, 1]),
						u16(0),
						Buffer.from([0, 0]),
						u16(BOX.x, BOX.y)
					]);
					// Palette entry 1: Y 145, Cr 34, Cb 54, opaque, a pure green.
					const pds = Buffer.from([0, 0, 1, 145, 34, 54, 255]);
					const line = Buffer.concat([
						Buffer.from([0]),
						u16(0xc000 | BOX.w),
						Buffer.from([1, 0, 0])
					]);
					const data = Buffer.concat(Array.from({ length: BOX.h }, () => line));
					const size = data.length + 4;
					const ods = Buffer.concat([
						u16(0),
						Buffer.from([0, 0xc0, (size >> 16) & 255, (size >> 8) & 255, size & 255]),
						u16(BOX.w, BOX.h),
						data
					]);
					out.push(
						seg(on, 0x16, pcs),
						seg(on, 0x17, window),
						seg(on, 0x14, pds),
						seg(on, 0x15, ods),
						seg(on, 0x80, Buffer.alloc(0)),
						...clear(off)
					);
				}
				return Buffer.concat(out);
			}

			test.beforeAll(async () => {
				test.setTimeout(120_000);
				const parts = join(work, 'parts');
				const own = join(work, 'library', 'anime', 'Drawn Subtitles');
				mkdirSync(own, { recursive: true });
				const { writeFileSync } = await import('node:fs');
				const ffmpeg = (...args: string[]) =>
					execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args]);
				// A flat grey picture, so the box's green is the track's alone; then an
				// English SRT, the first subtitle, and the PGS track, the second.
				writeFileSync(join(parts, 'drawn.sup'), sup(640, 360, [[0.5, 60]]));
				writeFileSync(
					join(parts, 'drawn.srt'),
					'1\n00:00:00,000 --> 00:01:00,000\nA line read as text\n'
				);
				ffmpeg(
					...['-f', 'lavfi', '-i', 'color=c=0x606060:size=640x360:rate=24:duration=60'],
					...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=60'],
					...['-i', join(parts, 'drawn.srt'), '-i', join(parts, 'drawn.sup')],
					...['-map', '0:v', '-map', '1:a', '-map', '2:s', '-map', '3:s'],
					...['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-b:v', '200k', '-g', '48'],
					...['-c:a', 'libopus', '-c:s:0', 'srt', '-c:s:1', 'copy'],
					...['-metadata:s:a:0', 'language=jpn', '-metadata:s:s:0', 'language=eng'],
					...['-metadata:s:s:1', 'language=eng', join(own, 'drawn.mkv')]
				);
				const db = new Database(join(work, 'library.sqlite'));
				try {
					const root = (
						db.prepare(`SELECT id FROM roots WHERE name = 'Made'`).get() as { id: number }
					).id;
					const s = Number(
						db
							.prepare(
								`INSERT INTO series (root_id, title, kind, hue, added_at, path, origin_key, source)
								VALUES (?, 'Drawn Subtitles', 'anime', 200, ?, ?, 'aniyomi:7000:/show/drawn-subtitles', 'Made Up Source')`
							)
							.run(root, Date.now(), own).lastInsertRowid
					);
					drawn = Number(
						db
							.prepare(
								`INSERT INTO entries (series_id, position, label, title, added_at, available, file, source_url, season, episode_number, duration_s)
								VALUES (?, 1, 'Ep. 1', '', 0, 1, 'drawn.mkv', '/ep/drawn-subtitles/1', 1, 1, 60)`
							)
							.run(s).lastInsertRowid
					);
				} finally {
					db.close();
				}
				pid = preview!.pid!;
			});

			const writers = () => copyRunsOf(pid);
			test.afterEach(async ({ page }) => {
				await page.goto('about:blank');
				await expect.poll(writers, { timeout: 10_000 }).toEqual([]);
			});

			/** The colour the element shows at the box's middle, read off a canvas. */
			const boxColour = (page: Page) =>
				page.evaluate(
					({ x, y }) => {
						const v = document.querySelector<HTMLVideoElement>('.player video')!;
						const c = document.createElement('canvas');
						c.width = v.videoWidth;
						c.height = v.videoHeight;
						const g = c.getContext('2d')!;
						g.drawImage(v, 0, 0);
						return [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
					},
					{ x: BOX.x + BOX.w / 2, y: BOX.y + BOX.h / 2 }
				);
			const green = ([r, g, b]: number[]) => g > 200 && r < 60 && b < 60;
			/** A subtitle track pressed in the sheet's SUBTITLES row, by its code. */
			async function subtitle(page: Page, code: string) {
				await page.mouse.move(120, 120);
				await page.mouse.move(640, 300 + Math.random() * 10);
				await player(page).locator('.cells .grow').click();
				const sheet = page.getByRole('dialog', { name: 'Playback settings' });
				await expect(sheet).toBeVisible();
				const subs = sheet.getByRole('group', { name: 'Subtitles' }).getByRole('button');
				await expect(subs).toHaveText(['OFF', 'EN', 'EN-2']);
				await subs.filter({ hasText: new RegExp(`^${code}$`) }).click();
				await sheet.getByRole('button', { name: 'Close' }).click();
				await expect(sheet).toBeHidden();
			}

			test('picking it attaches the converted copy with it drawn, at the same second, and no WebVTT is asked; the text track again plays the file', async ({
				page
			}) => {
				test.setTimeout(120_000);
				const asked: URL[] = [];
				/**
				 * Every read of a track as WebVTT: the player's own fetch, and the
				 * `<track>` the browser's own PiP draws, which a drawn track must
				 * never be given (it has no WebVTT, and the picture carries it).
				 */
				const vtt = (n: number) =>
					asked.filter((u) => u.pathname === `/api/anime/file/${drawn}/subtitle/${n}`).length;
				page.on('request', (r) => r.method() === 'GET' && asked.push(new URL(r.url())));
				await page.goto(`/read/${drawn}?t=10`);
				// EN, the text track: the file plays as it is, its line read as WebVTT. Picked
				// here, not left to the default: an earlier case's OFF is the last choice made.
				await expect
					.poll(async () => (await state(page)).src, { timeout: 30_000 })
					.toBe(`${base}/api/anime/file/${drawn}`);
				await expect
					.poll(async () => (await state(page)).ready, { timeout: 30_000 })
					.toBeGreaterThanOrEqual(2);
				await press(page);
				await subtitle(page, 'EN');
				await expect(page.locator('.player .subs .line')).toHaveText('A line read as text');
				expect(green(await boxColour(page))).toBe(false);
				expect(listsAsked(asked, drawn)).toEqual([]);
				const read = vtt(0);
				expect(read).toBeGreaterThan(0);
				// EN-2, the pictures: the copy at the file's own height with the track drawn.
				const at = (await state(page)).at;
				await landing(page);
				await subtitle(page, 'EN-2');
				const there = await landed(page);
				expect(there - at).toBeGreaterThanOrEqual(-0.25);
				expect(there - at).toBeLessThan(1);
				expect(listsAsked(asked, drawn)).toEqual(['0 copy p360 b1']);
				expect((await state(page)).src).toMatch(/^blob:/);
				await expect.poll(async () => green(await boxColour(page)), { timeout: 15_000 }).toBe(true);
				await expect(page.locator('.player .subs')).toHaveCount(0);
				expect(vtt(1)).toBe(0);
				expect(writers()).toHaveLength(1);
				// EN again: the file at the same second, its copy let go and its encode stopped.
				const back = (await state(page)).at;
				await landing(page);
				await subtitle(page, 'EN');
				const again = await landed(page);
				expect(again - back).toBeGreaterThanOrEqual(-0.25);
				expect(again - back).toBeLessThan(1);
				expect((await state(page)).src).toBe(`${base}/api/anime/file/${drawn}`);
				await expect(page.locator('.player .subs .line')).toHaveText('A line read as text');
				await expect.poll(writers, { timeout: 5_000 }).toEqual([]);
				expect(vtt(0)).toBeGreaterThan(read);
				expect(vtt(1)).toBe(0);
			});
		});
	});
});
