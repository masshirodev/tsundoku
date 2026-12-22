import Database from 'better-sqlite3';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import sharp from 'sharp';
import { createServer as createHttpsServer } from 'node:https';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_TOKEN } from '../playwright.config';
import { startOpdsServer } from './helpers/opds-server';
import { RUN_DIR } from './helpers/run-dir';
import { recordServer } from './helpers/run-servers';
import {
	BROWSE_PORT,
	ENGINE_PORT,
	REPO_PORT,
	ANIME_SOURCE,
	SHELF_PLUGIN,
	SOURCES,
	type EngineCall
} from './browse-world';

/**
 * BROWSE's world for the browser suite (doc/BROWSE.md): a fake
 * extension engine in the runner's process, and a preview of the same build
 * on its own seeded database with ENGINE_URL pointing at it.
 * It's its own server because turning downloads on for the shared one would
 * draw a DOWNLOAD row under the specs that pin the series screen; it lives
 * for the whole run (a global setup, after the shared server has built) so
 * the generated frame spec and the flow can both use it.
 *
 * Specs steer the fake over HTTP: POST /__reset, POST /__down (it stops
 * answering), POST /__novideo (every episode's video list comes back empty,
 * the player's NO SERVER), POST /__hostfail?ep=&clip= (that one episode gets
 * two servers whose hosts turn the video away, a 400 and a redirect to a quota
 * page, then the clip unless clip=0), POST /__slowpages?ms= (every chapter's
 * page list takes that long, as a slow source's does), POST /__manhwa?pages=
 * (every chapter is that many tall pages of differing heights), GET /__calls
 * (what it was asked, filters included). /__reset undoes all of them.
 */

let calls: EngineCall[] = [];
let down = false;
/** /__novideo: the source answers, with no video for any episode. */
let noVideo = false;
/**
 * /__hostfail: the episodes, by address, whose first two servers' hosts turn
 * the video away, and whether a server with the clip follows them.
 */
const hostFail = new Map<string, { clip: boolean }>();
/** /__check: the next search takes this long, while example.org's "check" is solved. */
let checkMs = 0;
/**
 * /__slowpages: every chapter's page list takes this long, as a real source's
 * does over a slow link (c1158): the reader's data for a chapter read online
 * then lands well after the navigation.
 */
let pageListMs = 0;
/**
 * /__manhwa: every chapter is this many tall pages of differing heights, as a
 * manhwa's are, instead of three (c1158). A page read online has no size
 * until its image arrives, so the strip lays such a chapter out on guesses
 * that change as it is read.
 */
let manhwaPages = 0;
const challenges: { solving: Record<string, number>; solved: Record<string, number> } = {
	solving: {},
	solved: {}
};

// ---- a fake web: extension repositories ------------------------------------------------

// Real Keiyoushi-signed APKs (tests/fixtures/apk/README.md), so installs are
// checked against a real signature.
const WEBTOONS = readFileSync('tests/fixtures/apk/tachiyomi-all.webtoons-v1.6.2.apk');
const MANGADEX = readFileSync('tests/fixtures/apk/tachiyomi-all.mangadex-v1.6.0.apk');
const KEIYOUSHI = '9add655a78e96c4ec7a53ef89dccb557cb5d767489fac5e785d671a5a75d4da2';
const OTHER_KEY = 'f'.repeat(64);
const handle = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** The webtoons listing's version: /__bump moves it to 3, served from the other APK. */
let webtoonsVersion = 2;

const listing = (
	base: string,
	pkg: string,
	name: string,
	code: number,
	apk: string,
	o: { nsfw?: boolean } = {}
) => ({
	name,
	packageName: pkg,
	resources: { apkUrl: `${base}${apk}`, iconUrl: '', jarUrl: '' },
	extensionLib: '1.6',
	versionCode: String(code),
	versionName: `1.6.${code}`,
	contentWarning: o.nsfw ? 'CONTENT_WARNING_NSFW' : 'CONTENT_WARNING_SAFE',
	sources: [{ id: `${pkg}-src`, name, language: 'en', homeUrl: 'https://example.org' }]
});

function repoFile(path: string, base: string): unknown {
	// An LNReader repository (doc/NOVELS.md): one index, a plugin file by URL.
	if (path === '/novels/plugins.min.json')
		return [
			{
				id: 'goodnovels',
				name: 'Good Novels',
				site: 'https://example.org/',
				lang: 'English',
				version: '1.0.0',
				url: `${base}goodnovels.js`,
				iconUrl: ''
			}
		];
	if (path === '/good/repo.json')
		return { meta: { name: 'Fake Repo', signingKeyFingerprint: KEIYOUSHI } };
	if (path === '/good/index.json')
		return {
			name: 'Fake Repo',
			signingKey: KEIYOUSHI,
			extensionList: {
				extensions: [
					listing(
						base,
						'eu.kanade.tachiyomi.extension.all.webtoons',
						'Webtoons.com',
						webtoonsVersion,
						webtoonsVersion > 2 ? 'mangadex.apk' : 'webtoons.apk'
					),
					listing(
						base,
						'eu.kanade.tachiyomi.extension.en.adultplace',
						'Adult Place',
						1,
						'webtoons.apk',
						{ nsfw: true }
					)
				]
			}
		};
	// A repository whose listings aren't signed by the key it names.
	if (path === '/bad/repo.json')
		return { meta: { name: 'Bad Repo', signingKeyFingerprint: OTHER_KEY } };
	if (path === '/bad/index.json')
		return {
			name: 'Bad Repo',
			signingKey: OTHER_KEY,
			extensionList: {
				extensions: [
					listing(
						base,
						'eu.kanade.tachiyomi.extension.en.nightscans',
						'Night Scans',
						1,
						'webtoons.apk'
					)
				]
			}
		};
	return null;
}

const manga = (sourceId: string, page: number, i: number, title?: string) => ({
	url: `/s${sourceId}/p${page}-${i}`,
	title: title ?? `${SOURCES.open.name} ${page}-${i}`,
	author: i % 2 ? 'Someone' : null,
	status: 1,
	thumbnail_url: null
});

/**
 * An answer the fake engine gives as an error, as the engine does when an
 * extension throws: 500 with `{"error": "<its words>"}`
 * (doc/EXTENSION-ENGINE.md, "Errors"), which `failureFrom` reads.
 */
class Thrown {
	constructor(readonly message: string) {}
}

/**
 * Two more shows of the anime source, reached only by their preview's
 * address (tests/browse-anime.e2e.ts), never listed or found, so no case that
 * browses the source meets them. Each has its own episode addresses.
 *
 * The pack is one listing for three seasons, its episodes named the way such a
 * site names them and numbered within their season, out of order: two
 * episodes share each number, and only the season in the name tells them apart.
 * `/show/pack/<n>` is another copy of it, its own title and addresses, so a
 * case repeated adds a new one rather than meeting the last one's ADD.
 *
 * The zip show's site has its episodes only as a season's archive, so its
 * extension throws when asked for one episode's videos. The zip list's
 * extension throws the same words while it lists the episodes, as Movies Mod
 * does when it finds season pages with no episode on them (doc/ANIME.md):
 * what a preview's ▶ or ADD meets once the list it showed is older than ten
 * minutes and the source is asked again. Its own `/ep/ziplist-…` addresses
 * are never listed, so nothing else meets them.
 */
function packedShow(url: string): { title: string; episodes: unknown[] } | null {
	const pack = /^\/show\/pack(?:\/(\d+))?$/.exec(url);
	if (pack) {
		const n = pack[1] ? `-${pack[1]}` : '';
		return {
			title: `Moonlit Pack${pack[1] ? ` ${pack[1]}` : ''} (Season 1-3)`,
			episodes: [
				{ url: `/ep/pack${n}-s2e20`, name: 'Season 2 Ep 20', episode_number: 20 },
				{ url: `/ep/pack${n}-s3e20`, name: 'Season 3 Ep 20', episode_number: 20 },
				{ url: `/ep/pack${n}-s1e16`, name: 'Season 1 Ep 16', episode_number: 16 },
				{ url: `/ep/pack${n}-s3e16`, name: 'Season 3 Ep 16', episode_number: 16 }
			]
		};
	}
	if (url === '/show/ziplist') return { title: 'Moonlit Zip List', episodes: [] };
	if (url === '/show/zip')
		return {
			title: 'Moonlit Zip',
			episodes: [
				{ url: '/ep/zip-s1e2', name: 'Season 1 Ep 2', episode_number: 2 },
				{ url: '/ep/zip-s1e1', name: 'Season 1 Ep 1', episode_number: 1 }
			]
		};
	return null;
}
const ZIP_ONLY = 'Only Zip Pack Available';

function answer(b: EngineCall): unknown {
	const page = b.page ?? 1;
	const animeData = (b as { animeData?: { url: string } }).animeData;
	const refusing = hostFail.get((b as { episodeData?: { url: string } }).episodeData?.url ?? '');
	switch (b.method) {
		// The anime source (tests/browse-anime.e2e.ts): two shows, two seasons of two
		// each. Kōri is added; Yuki is only ever played from its preview.
		case 'supportLatestAnime':
			return false;
		case 'filterSchemaAnime':
			return [];
		case 'getPopularAnime':
		case 'getLatestAnime':
			return {
				animes: [
					{ url: '/show/kori', title: 'Kōri no Shiro no Majo', status: 2 },
					{ url: '/show/yuki', title: 'Yuki no Tabibito', status: 1 }
				],
				hasNextPage: false
			};
		// A search of the anime source. The shape is the two readers':
		// `callSource` turns it into a manga page by
		// `if (got && typeof got === 'object' && 'animes' in got)`
		// (src/lib/server/engine/backend.ts), and Aniyomi's own is
		// `class AnimesPage(val animes: List<SAnime>, val hasNextPage: Boolean)`
		// (aniyomiorg/aniyomi, source-api, animesource/model/AnimesPage.kt). One
		// show of its own, so that no case that adds or plays Kōri or Yuki meets it.
		case 'getSearchAnime':
			return {
				animes: [{ url: '/show/search-hit', title: 'Moonlit Search Hit', status: 1 }],
				hasNextPage: false
			};
		case 'getDetailsAnime':
			return {
				url: animeData?.url ?? '/show/kori',
				title:
					packedShow(animeData?.url ?? '')?.title ??
					(animeData?.url === '/show/yuki' ? 'Yuki no Tabibito' : 'Kōri no Shiro no Majo'),
				description: 'A witch, and a castle of ice.',
				genre: 'Fantasy',
				status: 2
			};
		// An episode's videos: server 1 is broken, server 2 the fixture clip
		// (tests/fixtures/video), through the engine's own /video/ proxy.
		case 'getVideoList':
			if (noVideo) return [];
			if ((b as { episodeData?: { url: string } }).episodeData?.url.startsWith('/ep/zip-'))
				return new Thrown(ZIP_ONLY);
			return [
				...(refusing
					? [
							{ quality: 'Rosebay - 360p', videoUrl: 'http://127.0.0.1:1/video/refused.webm' },
							{ quality: 'Tidewater - 360p', videoUrl: 'http://127.0.0.1:1/video/limited' }
						]
					: [{ quality: 'Broken - 360p', videoUrl: 'http://127.0.0.1:1/video/broken.webm' }]),
				{
					quality: 'Kwik - 360p',
					videoUrl: 'http://127.0.0.1:1/video/clip.webm',
					subtitleTracks: [{ url: 'http://127.0.0.1:1/video/en.vtt', lang: 'English' }],
					timestamps: [
						{ start: 1, end: 3, name: 'Opening', type: 'Opening' },
						// The 8 s clip's last two seconds: the ending, where watching counts.
						{ start: 6, end: 8, name: 'Ending', type: 'Ending' }
					]
				}
			].slice(0, refusing?.clip === false ? 2 : undefined);
		case 'getEpisodeList': {
			if (animeData?.url === '/show/ziplist') return new Thrown(ZIP_ONLY);
			const packed = packedShow(animeData?.url ?? '');
			if (packed) return packed.episodes;
			// Each show's episodes are its own: the writer folds a series onto whichever
			// already holds its episodes' addresses, as a real source's never collide.
			const at = animeData?.url === '/show/yuki' ? '/ep/yuki-' : '/ep/';
			return [
				{ url: `${at}s2e2`, name: 'Season 2 - Episode 2 - Thaw', episode_number: 2 },
				{ url: `${at}s2e1`, name: 'Season 2 - Episode 1', episode_number: 1 },
				{
					url: `${at}s1e2`,
					name: 'Season 1 - Episode 2 - A Door Without a Key',
					episode_number: 2
				},
				{ url: `${at}s1e1`, name: 'Season 1 - Episode 1 - The First Snow', episode_number: 1 }
			];
		}
		case 'supportLatestManga':
			return b.sourceId === SOURCES.open.id;
		case 'filterSchemaManga':
			return [
				{ type: 'header', name: 'Ignored when searching by text' },
				{
					type: 'sort',
					name: 'Sort By',
					state: { index: 0, ascending: false },
					values: ['Latest', 'A-Z']
				},
				{ type: 'select', name: 'Status', state: 0, values: ['All', 'Ongoing', 'Completed'] },
				{ type: 'checkbox', name: 'Has chapters', state: true },
				{ type: 'text', name: 'Author', state: '' },
				{
					type: 'group',
					name: 'Genre',
					children: ['Action', 'Cooking', 'Romance'].map((name) => ({
						type: 'tristate',
						name,
						state: 0
					}))
				}
			];
		case 'preferencesManga':
			return [
				{
					key: 'quality',
					listPreference: {
						title: 'Cover quality',
						summary: '%s',
						valueIndex: 0,
						entries: ['Original', 'Medium', 'Low'],
						entryValues: ['o', 'm', 'l']
					}
				},
				{
					key: 'saver',
					switchPreferenceCompat: { title: 'Data saver', summary: 'Smaller pages', value: false }
				},
				{
					key: 'alt',
					checkBoxPreference: { title: 'Alternative titles', summary: '', value: false }
				},
				{
					key: 'rating',
					multiSelectListPreference: {
						title: 'Content rating',
						summary: '',
						entries: ['Safe', 'Suggestive'],
						entryValues: ['safe', 'suggestive'],
						values: ['safe']
					}
				},
				{
					key: 'blocked',
					editTextPreference: { title: 'Blocked groups', summary: '', value: '', text: '' }
				}
			];
		// A manga read online from its preview: its details, three chapters,
		// three pages each through the engine's /image/ proxy.
		case 'getDetailsManga': {
			const url = (b as { mangaData?: { url: string } }).mangaData?.url ?? '';
			// A series of the library follows its source's title, so the source says the one it came with.
			const title =
				{ '/manga/linden': 'Lindenborough Heir', '/manga/move-me': 'Movenberg Heir' }[url] ??
				'Open Book Online';
			// Its cover, for the two series of tests/browse-add-cover.e2e.ts alone.
			const cover = /^\/manga\/covered-(quick|slow)$/.exec(url)?.[1];
			return {
				url,
				title,
				description: 'Read before adding.',
				status: 1,
				...(cover && { thumbnail_url: `http://127.0.0.1:8080/image/cover-${cover}` })
			};
		}
		case 'getChapterList': {
			const url = (b as { mangaData?: { url: string } }).mangaData?.url ?? '';
			// MOVE's own entry (tests/browse-move.e2e.ts) has 1, 2 and an extra at
			// 2.5; a second entry on the same site has 1, 2 and 3.
			if (url === '/manga/move-me')
				return [
					{ url: `${url}/c2.5`, name: 'Chapter 2.5', scanlator: null, chapter_number: 2.5 },
					{ url: `${url}/c2`, name: 'Chapter 2', scanlator: null, chapter_number: 2 },
					{ url: `${url}/c1`, name: 'Chapter 1', scanlator: null, chapter_number: 1 }
				];
			return [3, 2, 1].map((n) => ({
				url: `${url}/c${n}`,
				name: `Chapter ${n}`,
				scanlator: null,
				chapter_number: n
			}));
		}
		case 'getPageList':
			if (manhwaPages > 0)
				return Array.from({ length: manhwaPages }, (_, i) => ({
					index: i,
					url: '',
					imageUrl: `http://127.0.0.1:8080/image/tall${i}`
				}));
			return [0, 1, 2].map((i) => ({
				index: i,
				url: '',
				imageUrl: `http://127.0.0.1:8080/image/page${i}`
			}));
		case 'getPopularManga':
			return {
				mangas: [
					// The first is in the library; the second is a twin of a series from the hidden source.
					...(page === 1
						? [
								{ ...manga(b.sourceId, 1, 0), title: 'Lindenborough Heir', url: '/manga/linden' },
								{ ...manga(b.sourceId, 1, 1), title: 'Toonily One' }
							]
						: []),
					...Array.from({ length: 12 }, (_, i) => manga(b.sourceId, page, i + 2))
				],
				hasNextPage: page < 2
			};
		case 'getLatestManga':
			return { mangas: [manga(b.sourceId, 9, 0, 'Latest One')], hasNextPage: false };
		case 'getSearchManga':
			// "paged" is a list with a second page, for scrolling on.
			if (b.search === 'paged')
				return {
					mangas: Array.from({ length: 13 }, (_, i) =>
						manga(b.sourceId, page, i, `Paged ${page}-${i}`)
					),
					hasNextPage: page < 2
				};
			// MOVE's series (tests/browse-move.e2e.ts): its own entry, which is
			// named and not offered, and a second entry on the same site.
			if (b.search && /movenberg/i.test(b.search))
				return {
					mangas: [
						{ ...manga(b.sourceId, 7, 0, 'Movenberg Heir'), url: '/manga/move-me' },
						{ ...manga(b.sourceId, 7, 1, 'Movenberg Heir (new)'), url: '/s100/p7-0' }
					],
					hasNextPage: false
				};
			return { mangas: [manga(b.sourceId, 7, 0, 'Filtered One')], hasNextPage: false };
	}
	return null;
}

const pngs = new Map<string, Promise<Buffer>>();
const png = (width: number, height: number) => {
	const key = `${width}x${height}`;
	if (!pngs.has(key))
		pngs.set(
			key,
			sharp({ create: { width, height, channels: 3, background: { r: 40, g: 50, b: 70 } } })
				.png()
				.toBuffer()
		);
	return pngs.get(key)!;
};
// The second page is a manhwa's tall slice, which a box guessed in a manga's
// shape once drew as a narrow column (browse-online.e2e.ts, "tall pages").
const pageImage = (url: string) => {
	// A manhwa's page (/__manhwa): tall, each a different height.
	const tall = /^\/image\/tall(\d+)/.exec(url);
	if (tall) return png(720, 1600 + (Number(tall[1]) % 5) * 350);
	return url.startsWith('/image/page1') ? png(600, 3000) : png(600, 900);
};

const CLIP = readFileSync('tests/fixtures/video/clip.webm');
const SUBS = readFileSync('tests/fixtures/video/en.vtt');
/** The engine's /video/ proxy, for the player (tests/browse-anime.e2e.ts): Range, as a real stream answers. */
function video(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) {
	if (req.url === '/video/en.vtt')
		return res.writeHead(200, { 'content-type': 'text/vtt' }).end(SUBS);
	// /__hostfail's two: a host that refuses, and one whose quota is spent, which
	// sends every request on to a page of its own that answers 200. The second's
	// address has no extension, as many download links have none, so the player
	// takes it for HLS: the first fails in the <video>, the second in hls.js.
	if (req.url === '/video/refused.webm') return res.writeHead(400).end('Bad Request');
	if (req.url === '/video/limited')
		return res.writeHead(301, { location: '/video/404?msg=Quota+exceeded' }).end();
	if (req.url?.startsWith('/video/404'))
		return res
			.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
			.end('<!DOCTYPE html><html><body>Not here</body></html>');
	if (req.url !== '/video/clip.webm') return res.writeHead(404).end('gone');
	const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
	if (!m)
		return res
			.writeHead(200, {
				'content-type': 'video/webm',
				'content-length': CLIP.length,
				'accept-ranges': 'bytes'
			})
			.end(CLIP);
	const from = Number(m[1]);
	const to = m[2] ? Math.min(Number(m[2]), CLIP.length - 1) : CLIP.length - 1;
	res
		.writeHead(206, {
			'content-type': 'video/webm',
			'content-length': to - from + 1,
			'content-range': `bytes ${from}-${to}/${CLIP.length}`,
			'accept-ranges': 'bytes'
		})
		.end(CLIP.subarray(from, to + 1));
}

function startEngine(): Promise<Server> {
	const server = createServer((req, res) => {
		const json = (status: number, v: unknown) =>
			res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
		if (req.url === '/__reset') {
			calls = [];
			down = false;
			noVideo = false;
			hostFail.clear();
			checkMs = 0;
			pageListMs = 0;
			manhwaPages = 0;
			// What /__bump moved, put back, so a case repeated in this
			// world meets the repository's 1.6.2 again (browse-extensions'
			// first case installs 1.6.2, then moves it to 1.6.3).
			webtoonsVersion = 2;
			return json(200, {});
		}
		if (req.url === '/__down') {
			down = true;
			return json(200, {});
		}
		if (req.url === '/__novideo') {
			noVideo = true;
			return json(200, {});
		}
		if (req.url?.startsWith('/__hostfail')) {
			const q = new URL(req.url, 'http://x').searchParams;
			hostFail.set(q.get('ep') ?? '', { clip: q.get('clip') !== '0' });
			return json(200, {});
		}
		if (req.url === '/__calls') return json(200, calls);
		if (req.url?.startsWith('/__manhwa')) {
			manhwaPages = Number(new URL(req.url, 'http://x').searchParams.get('pages')) || 25;
			return json(200, {});
		}
		if (req.url?.startsWith('/__slowpages')) {
			pageListMs = Number(new URL(req.url, 'http://x').searchParams.get('ms')) || 2000;
			return json(200, {});
		}
		if (req.url?.startsWith('/__check')) {
			checkMs = Number(new URL(req.url, 'http://x').searchParams.get('ms')) || 3000;
			return json(200, {});
		}
		if (req.url === '/challenges' && !down) return json(200, challenges);
		if (req.url?.startsWith('/video/') && !down) return video(req, res);
		// A page read online: a real image, 600 × 900 (the second 600 × 3000), as a source's would be.
		if (req.url?.startsWith('/image/cover-') && !down) {
			const wait = req.url.startsWith('/image/cover-slow') ? 2500 : 0;
			void png(400, 580).then((body) =>
				setTimeout(() => res.writeHead(200, { 'content-type': 'image/png' }).end(body), wait)
			);
			return;
		}
		if (req.url?.startsWith('/image/page') && !down) {
			void pageImage(req.url).then((image) =>
				res.writeHead(200, { 'content-type': 'image/png' }).end(image)
			);
			return;
		}
		if (req.url === '/__bump') {
			webtoonsVersion = 3;
			return json(200, {});
		}
		// Not answering, as a stopped engine doesn't: the connection is dropped.
		if (down) return req.socket.destroy();
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const b = JSON.parse(raw || '{}') as EngineCall & { data?: string };
			calls.push({ ...b, data: undefined } as EngineCall);
			// Loading an APK: the engine answers what it holds, under its handle.
			if (b.method === 'extensionInfo') {
				const apk = Buffer.from(b.data ?? '', 'base64');
				const mine = handle(apk) === handle(MANGADEX) ? '1.6.3' : '1.6.2';
				return res
					.writeHead(200, {
						'content-type': 'application/json',
						'x-mangayomi-extension-id': handle(apk)
					})
					.end(
						JSON.stringify({
							name: 'Webtoons.com',
							versionName: mine,
							versionCode: 0,
							sources: [
								{
									id: 'eu.kanade.tachiyomi.extension.all.webtoons-src',
									name: 'Webtoons.com',
									lang: 'en'
								}
							]
						})
					);
			}
			const a = answer(b);
			if (b.method === 'getPageList' && pageListMs > 0) {
				setTimeout(() => json(200, a), pageListMs);
				return;
			}
			// A search behind a browser check: slow, and "solving" its site meanwhile.
			if (b.method === 'getSearchManga' && checkMs > 0) {
				const ms = checkMs;
				checkMs = 0;
				challenges.solving['example.org'] = Date.now();
				setTimeout(() => {
					delete challenges.solving['example.org'];
					challenges.solved['example.org'] = Date.now();
					json(200, a);
				}, ms);
				return;
			}
			if (a instanceof Thrown) return json(500, { error: a.message });
			return a === null ? json(404, { error: 'unknown' }) : json(200, a);
		});
	});
	return listen(server, ENGINE_PORT, 'the fake engine');
}

/**
 * Listen, or say which port was taken: a server that can't listen emits `error`
 * and never calls back, which left a run waiting on nothing. The port is the
 * OS's unless the environment assigned one (`browse-world.ts`), so the message
 * names the server rather than a variable.
 */
function listen(server: Server, port: number, what: string): Promise<Server> {
	return new Promise((ok, no) => {
		server.once('error', (e) =>
			no(new Error(`the browse world cannot listen on ${port} (${what}): ${e.message}`))
		);
		server.listen(port, '127.0.0.1', () => ok(server));
	});
}

/**
 * The repositories, over https: tsundoku refuses a repository served any
 * other way (repo-index.ts), and a test-only exception in that check would be
 * one more way past it. So the setup makes a throwaway certificate for
 * 127.0.0.1 and the preview trusts it through NODE_EXTRA_CA_CERTS.
 */
function startRepos(dir: string): Promise<Server> {
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'ec',
			'-pkeyopt',
			'ec_paramgen_curve:prime256v1',
			'-nodes',
			'-keyout',
			join(dir, 'key.pem'),
			'-out',
			join(dir, 'cert.pem'),
			'-days',
			'1',
			'-subj',
			'/CN=127.0.0.1',
			'-addext',
			'subjectAltName=IP:127.0.0.1'
		],
		{ stdio: 'pipe' }
	);
	const server = createHttpsServer(
		{ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
		(req, res) => {
			const url = req.url ?? '';
			if (url === '/novels/goodnovels.js')
				return res
					.writeHead(200, { 'content-type': 'text/javascript' })
					.end(readFileSync('tests/fixtures/lnreader/good.js'));
			if (url.endsWith('.apk'))
				return res
					.writeHead(200, { 'content-type': 'application/vnd.android.package-archive' })
					.end(url.endsWith('mangadex.apk') ? MANGADEX : WEBTOONS);
			const f = repoFile(url, `https://127.0.0.1:${REPO_PORT}${url.replace(/[^/]*$/, '')}`);
			if (f === null) return res.writeHead(404).end('not here');
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(f));
		}
	);
	return listen(server as unknown as Server, REPO_PORT, 'the fake repositories');
}

function seed(dbPath: string, store: string): void {
	rmSync(dbPath, { force: true });
	execFileSync(process.execPath, ['--experimental-strip-types', 'scripts/seed.ts'], {
		env: { ...process.env, DATABASE_PATH: dbPath, NODE_NO_WARNINGS: '1' },
		stdio: 'pipe'
	});
	const db = new Database(dbPath);
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;
	const now = Date.UTC(2026, 9, 28, 12);
	const series = (title: string, key: string, hidden = 0) =>
		Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at, origin_key, hidden)
					VALUES (?, ?, 'manhwa', 'mihon', 210, ?, ?, ?, ?)`
				)
				.run(root, title, now, now, key, hidden).lastInsertRowid
		);
	series('Lindenborough Heir', `mihon:${SOURCES.open.id}:/manga/linden`);
	// A series MOVE can move (tests/browse-move.e2e.ts; doc/MOVE.md): chapters 1
	// and 2 and an extra at 2.5, one queued each for the queue rules' two sides.
	const moveSeries = series('Movenberg Heir', `mihon:${SOURCES.open.id}:/manga/move-me`);
	const moveEntry = db.prepare(
		`INSERT INTO entries (series_id, position, label, title, added_at, read_at, last_position,
			last_opened_at, available, file, bytes, page_count, source_url)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, 10, ?)`
	);
	const m1 = Number(
		moveEntry.run(moveSeries, 1, 'Ch. 1', '', now, now, 3, now, 1, 'Ch. 1.cbz', '/manga/move-me/c1')
			.lastInsertRowid
	);
	const m2 = Number(
		moveEntry.run(moveSeries, 2, 'Ch. 2', '', now, null, null, null, 0, '', '/manga/move-me/c2')
			.lastInsertRowid
	);
	const m25 = Number(
		moveEntry.run(
			moveSeries,
			2.5,
			'Afterword',
			'Afterword',
			now,
			null,
			null,
			null,
			1,
			'Afterword.cbz',
			'/manga/move-me/c2.5'
		).lastInsertRowid
	);
	for (const [id, url, name] of [
		[m1, '/manga/move-me/c1', 'Chapter 1'],
		[m2, '/manga/move-me/c2', 'Chapter 2'],
		[m25, '/manga/move-me/c2.5', 'Afterword']
	] as [number, string, string][])
		db.prepare(`INSERT INTO engine_chapters (entry_id, engine_url, name) VALUES (?, ?, ?)`).run(
			id,
			url,
			name
		);
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at) VALUES (?, ?, 1, 'queued', ?)`
	).run(m2, moveSeries, now);
	db.prepare(
		`INSERT INTO download_queue (entry_id, series_id, position, state, queued_at) VALUES (?, ?, 2, 'queued', ?)`
	).run(m25, moveSeries, now);
	// The hidden source: two of three series here are hidden, so it's mostly hidden.
	series('Toonily One', `mihon:${SOURCES.hidden.id}:/manga/t1`);
	series('Toonily Two', `mihon:${SOURCES.hidden.id}:/manga/t2`, 1);
	series('Toonily Three', `mihon:${SOURCES.hidden.id}:/manga/t3`, 1);
	for (const s of Object.values(SOURCES)) {
		db.prepare(
			`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
			VALUES (?, ?, 'manga', 1, '1.0', '1.4', ?, 0, 0, ?)`
		).run(s.pkg, s.name, s.pkg.padEnd(64, '0'), s.failed ?? '');
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
		).run(s.id, s.pkg, s.name);
	}
	// An Aniyomi source on the fake engine (tests/browse-anime.e2e.ts).
	db.prepare(
		`INSERT INTO engine_extensions (pkg, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
		VALUES (?, ?, 'anime', 1, '1.0', '16', ?, 0, 0, '')`
	).run(ANIME_SOURCE.pkg, ANIME_SOURCE.name, ANIME_SOURCE.pkg.padEnd(64, '0'));
	db.prepare(
		`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://anime.example')`
	).run(ANIME_SOURCE.id, ANIME_SOURCE.pkg, ANIME_SOURCE.name);
	// An anime series (tests/browse-anime.e2e.ts; doc/ANIME.md), as Anime States
	// draws one: season 1 watched through, season 2 part-way, EP. 7 at 14:32 left,
	// EP. 8 downloaded, a recap and a filler.
	const anime = Number(
		db
			.prepare(
				`INSERT INTO series (root_id, title, kind, source, status, hue, added_at, indexed_at, alt_titles, origin_key)
				VALUES (?, 'Tsukiakari no Ryokōsha', 'anime', 'AnimePahe', 'ongoing', 255, ?, ?, ?, ?)`
			)
			.run(
				root,
				now,
				now,
				JSON.stringify(['月明かりの旅行者', 'Moonlit Travellers']),
				`aniyomi:${ANIME_SOURCE.id}:/show/tsukiakari`
			).lastInsertRowid
	);
	const put = db.prepare(
		`INSERT INTO entries (series_id, position, label, title, added_at, read_at, last_position, last_opened_at,
			available, file, bytes, duration_s, season, episode_number, episode_note, source_url)
		VALUES (@series, @position, @label, @title, @now, @read, @at, @opened, @available, @file, @bytes, 1440, @season, @n, @note,
			'/ep/s' || @season || 'e' || @n)`
	);
	// Opened just now, so it heads CONTINUE above the sample's minutes-ago rows.
	const opened = Date.now();
	const TITLES = [
		'Departure, Again',
		'The Ferry at Imre',
		'',
		'Weights and Measures',
		'Two Roads North',
		'',
		'The Lantern Market',
		'Salt Road',
		'A Letter from Hollin',
		'',
		"The Ferryman's Count",
		''
	];
	for (const season of [1, 2])
		for (let n = 1; n <= 12; n++) {
			const watched = season === 1 || n <= 6;
			put.run({
				series: anime,
				position: (season - 1) * 12 + n,
				n,
				label: `Ep. ${n}`,
				title: season === 2 ? TITLES[n - 1] : `Episode ${n}`,
				now,
				read: watched ? opened - (25 - n - (season - 1) * 12) * 60_000 : null,
				at: season === 2 && n === 7 ? 568 : null,
				opened: watched
					? opened - (25 - n - (season - 1) * 12) * 60_000
					: season === 2 && n === 7
						? opened
						: null,
				available: season === 2 && n === 8 ? 1 : 0,
				file: season === 2 && n === 8 ? 'Season 02/S02E08.mkv' : '',
				bytes: season === 2 && n === 8 ? 410_000_000 : 0,
				season,
				note: season === 2 && n === 6 ? 'recap' : season === 2 && n === 10 ? 'filler' : ''
			});
		}
	// A novel plugin that needs no network (tests/browse-novels.e2e.ts), installed
	// as the EXTENSIONS screen would: its file in the store under its hash.
	const shelf = readFileSync('tests/fixtures/lnreader/shelf.js');
	const hash = handle(shelf);
	mkdirSync(join(store, 'novels'), { recursive: true });
	writeFileSync(join(store, 'novels', `${hash}.js`), shelf);
	db.prepare(
		`INSERT INTO novel_plugins (id, name, site, lang, version, hash, installed_at, updated_at, failed)
		VALUES (?, 'Shelf Novels', 'https://shelf.example/', 'en', '1.0.0', ?, 0, 0, '')`
	).run(SHELF_PLUGIN, hash);
	db.close();
}

export default async function setup() {
	const dbPath = join(tmpdir(), `tsundoku-e2e-browse-${process.pid}.sqlite`);
	// Installs and icons write here, never into the real store (TSUNDOKU_HOME's).
	const store = mkdtempSync(join(tmpdir(), 'tsundoku-e2e-browse-store-'));
	seed(dbPath, store);
	const engine = await startEngine();
	const repos = await startRepos(store);
	// Node itself, not `npx`: the pid recorded below is then the server's own,
	// not a wrapper's whose child would outlive it (friend-setup.ts does the same).
	const preview: ChildProcess = spawn(
		process.execPath,
		['node_modules/vite/bin/vite.js', 'preview', '--port', String(BROWSE_PORT), '--strictPort'],
		{
			env: {
				...process.env,
				DATABASE_PATH: dbPath,
				TSUNDOKU_TOKEN: E2E_TOKEN,
				ENGINE_URL: `http://127.0.0.1:${ENGINE_PORT}`,
				ENGINE_TOKEN: 'e2e-engine-token',
				// A chapter's page list read online goes stale in 15 s here, not 10
				// minutes (src/lib/server/pages/online.ts): a reader crossing into a
				// chapter whose list has gone stale waits on the source (c1158).
				TSUNDOKU_ONLINE_KEEP_MS: '15000',
				TSUNDOKU_ANILIST: 'off',
				// Covers and trash too, whatever folder isn't named below.
				TSUNDOKU_HOME: join(store, 'home'),
				// Its own, gone with the run: a novel downloaded here writes its EPUB
				// into it, which the shared server's empty library must never see.
				LIBRARY_ROOT: join(store, 'library'),
				COVER_DIR: join(tmpdir(), `tsundoku-e2e-browse-covers-${process.pid}`),
				ENGINE_STORE: store,
				NODE_EXTRA_CA_CERTS: join(store, 'cert.pem'),
				BACKUP_DIR: join(tmpdir(), 'tsundoku-e2e-backups'),
				// The world's own hold on a form post: browse-extensions'
				// afterEach waits for the page's unanswered writes, and only a
				// server-side hold can put one past a case's end. Nothing but this
				// setup sets it, so a real build never reads the header
				// (`src/routes/browse/test-hold.server.ts`).
				TSUNDOKU_TEST_HOLD: '1'
			},
			stdio: 'ignore'
		}
	);
	// Before the wait, so a runner killed while it starts leaves it named too:
	// the next run's sweep stops it (tests/helpers/run-servers.ts).
	if (preview.pid) recordServer(RUN_DIR, 'browse', preview.pid, BROWSE_PORT);
	let up = false;
	for (let i = 0; i < 120 && !up; i++) {
		try {
			up = (await fetch(`http://localhost:${BROWSE_PORT}`, { redirect: 'manual' })).status > 0;
		} catch {
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	if (!up) throw new Error('the browse preview never answered');
	// A server of the reader's own, added before any spec runs, for the
	// generated frame specs of a server's pages (doc/OPDS.md, "Tests"): a
	// fake Kavita, its key in its address, at id 900, so a spec can name its
	// page. The preview has answered, so its database is migrated.
	const shelf = await startOpdsServer({ flavour: 'kavita' });
	const sdb = new Database(dbPath);
	sdb
		.prepare(
			`INSERT INTO opds_servers (id, name, catalog, version, pages, sign_in, libraries, added_at)
		VALUES (900, 'Frame Shelf', ?, '1.2', 1, 'none', 2, ?)`
		)
		.run(shelf.url, Date.now());
	sdb.close();
	return async () => {
		await shelf.close();
		preview.kill();
		engine.closeAllConnections();
		engine.close();
		repos.close();
		rmSync(dbPath, { force: true });
		rmSync(store, { recursive: true, force: true });
		rmSync(join(tmpdir(), `tsundoku-e2e-browse-covers-${process.pid}`), {
			recursive: true,
			force: true
		});
	};
}
