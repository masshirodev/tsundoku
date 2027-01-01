import { isRedirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Every band that lives in a URL outside EXTENSIONS has its parameters said
 * once, in a plain module beside its route (doc/BANDS.md, "Where a dismissed
 * band stays gone"): its writers take only those names by type, and its ✕
 * imports the list. This reads what the writers really write: each action is
 * called as SvelteKit calls it, with what it asks of the library stood in for
 * (the band's names are the route's, not the library's), and every name in
 * its redirect must be one the band's ✕ clears. The cases of one band reach
 * every name its list holds between them, so each was read
 * (tests/extensions-select-db.spec.ts does the same for SELECT's band).
 * Where the writer is a component (the ADDED band's posts without script,
 * BROWSE's source page) or a client `goto` (the tab's sign-in way back),
 * which no unit case can run, the function it writes through is read
 * instead.
 */

process.env.DATABASE_PATH = ':memory:';

const stand = vi.hoisted(() => ({
	reveal: false,
	/** The series screen's page, or null when the viewer cannot see the series. */
	page: { id: 1, title: 'A series', entries: [{ id: 1 }, { id: 2 }] } as unknown,
	claim: 'claim-1' as string | null,
	/** The catalogue refuses the sign-in's code (`signInFinish` throws). */
	signInFails: false,
	/** Whether BROWSE finds the source outside reveal (`browseSource`). */
	found: true,
	/** The engine downloader's answer to `configured()`; null keeps the real one. */
	configured: null as boolean | null,
	/** Whether the ADD hid its series (`addWatchingHidden`'s `hidByThisAdd`). */
	hid: true,
	/**
	 * What UNDO finds of the ADD it would take back, as downloads' `undoAdd`
	 * answers it: false when touched, `SeasonUndoRefused` when relinked.
	 */
	standing: 'touched' as 'touched' | 'relinked' | 'ok'
}));

vi.mock('$lib/server/prefs', async (real) => ({
	...(await real<typeof import('$lib/server/prefs')>()),
	isRevealed: () => stand.reveal
}));
vi.mock('$lib/server/seen', async (real) => ({
	...(await real<typeof import('$lib/server/seen')>()),
	seenSeriesOr404: (raw: string) => ({ id: Number(raw) }),
	seenWorkOr404: (raw: string) => ({ id: Number(raw) })
}));
vi.mock('$lib/server/series', async (real) => ({
	...(await real<typeof import('$lib/server/series')>()),
	seriesPage: () => stand.page
}));
vi.mock('$lib/server/visibility', async (real) => ({
	...(await real<typeof import('$lib/server/visibility')>()),
	visibleSeries: () => true
}));
vi.mock('$lib/server/covers', async (real) => ({
	...(await real<typeof import('$lib/server/covers')>()),
	refreshCovers: async () => {}
}));
vi.mock('$lib/server/books', async (real) => ({
	...(await real<typeof import('$lib/server/books')>()),
	appendSeasons: () => ({ added: [2, 3], at: 4 }),
	showSeasons: () => [
		{ number: 1, seriesId: 1 },
		{ number: 2, seriesId: 2 },
		{ number: 3, seriesId: 3 }
	],
	takeOutSeason: () => {},
	renumberSeasons: () => {},
	mergeState: () => ({ journal: 1 }),
	ungroupSeasons: () => [5, 6],
	mergeSeasons: () => ({ seasons: 2, seriesId: 9 }),
	groupIntoSeries: () => ({ seriesId: 9, entryIds: [11, 12], volumes: [1, 2] }),
	dismissSuggestion: () => {}
}));
vi.mock('$lib/server/works', async (real) => {
	const facts = { work: { id: 3, name: 'A work' } };
	return {
		...(await real<typeof import('$lib/server/works')>()),
		visibleWork: () => true,
		takeOut: () => ({ ...facts, ended: facts }),
		ungroup: () => facts,
		workOfSeries: () => ({ id: 3, name: 'A work' }),
		hideWork: () => ({ ids: [1, 2] }),
		takeOutAndHide: () => ({ facts: { ids: [1], whole: [], works: 0 }, out: [] }),
		setHiddenWhole: () => ({ ids: [1, 2] })
	};
});
vi.mock('$lib/server/move', async (real) => ({
	...(await real<typeof import('$lib/server/move')>()),
	moveState: () => ({ former: { source: 'A source' } }),
	formerCandidate: async () => ({ chapters: [] }),
	applyMoveBack: () => ({ added: 2, kept: 3, highlightsLost: 1 }),
	candidateOf: async () => ({ key: 'k', source: 'S', sourceId: '7', url: '/x', chapters: [] }),
	applyMove: () => ({ added: 4, kept: 5 })
}));
vi.mock('../src/routes/series/[id]/move/access.server', async (real) => ({
	...(await real<typeof import('../src/routes/series/[id]/move/access.server')>()),
	movable: (id: string) => ({ id: Number(id), state: { kind: 'comic' } }),
	seasonScope: () => null
}));
vi.mock('$lib/server/engine/backend', async (real) => ({
	...(await real<typeof import('$lib/server/engine/backend')>()),
	addClaimOf: () => stand.claim
}));
vi.mock('$lib/server/engine/browse', async (real) => ({
	...(await real<typeof import('$lib/server/engine/browse')>()),
	browseSource: (id: string) => (stand.found ? { id } : null)
}));
vi.mock('$lib/server/downloads', async (real) => {
	const downloads = await real<typeof import('$lib/server/downloads')>();
	return {
		...downloads,
		configured: () => stand.configured ?? downloads.configured(),
		mangaKey: async (id: string) => `key-of-${id}`,
		queueSeries: async () => ({ queued: 2, missing: 0, already: 0 }),
		// Where the engine asks touched, then the claim, in the read that removes
		// the series. The class is the real module's, imported here because a
		// factory runs before the spec's own imports.
		undoAdd: async () => {
			const { RELINKED, SeasonUndoRefused } = await import('$lib/server/season-links');
			if (stand.standing === 'relinked') throw new SeasonUndoRefused(RELINKED);
			return stand.standing === 'ok';
		}
	};
});
vi.mock('$lib/server/engine/run', async (real) => ({
	...(await real<typeof import('$lib/server/engine/run')>()),
	downloadsBackend: () => 'engine'
}));
vi.mock('$lib/server/engine/source-flags', async (real) => ({
	...(await real<typeof import('$lib/server/engine/source-flags')>()),
	concealable: () => ({ own: [1, 2], others: [] }),
	seriesMarks: (ids: number[]) => new Map(ids.map((id) => [id, 'abc123'])),
	// The ADD itself is the engine's; what the route reads of it is the series and whether it hid it.
	addWatchingHidden: async () => ({ seriesId: 1, hidByThisAdd: stand.hid }),
	addedHere: () => ({ entries: 2, touched: true, kind: 'comic' })
}));
vi.mock('$lib/server/library-sources', async (real) => ({
	...(await real<typeof import('$lib/server/library-sources')>()),
	forgetSourceUse: () => {}
}));
vi.mock('$lib/server/tracking', async (real) => ({
	...(await real<typeof import('$lib/server/tracking')>()),
	publicSignInStart: () => null,
	configured: () => false,
	signInFinish: async () => {
		if (stand.signInFails) throw new Error('the catalogue refused the code');
	}
}));

const { sourceMangaId } = await import('$lib/server/engine/backend');
const library = await import('../src/routes/+page.server');
const work = await import('../src/routes/work/[id]/+page.server');
const series = await import('../src/routes/series/[id]/+page.server');
const move = await import('../src/routes/series/[id]/move/+page.server');
const browseSourcePage = await import('../src/routes/browse/[source]/+page.server');
const preview = await import('../src/routes/downloads/source/[id]/+page.server');
const sourceSettings = await import('../src/routes/browse/[source]/settings/+page.server');
const publicReturn =
	await import('../src/routes/settings/catalogues/[service]/return/+page.server');
const catalogue = await import('../src/routes/settings/catalogues/[service]/+server');
const { HOME_BAND_PARAMS } = await import('../src/routes/home-band');
const { SERIES_BANDS } = await import('../src/routes/series/[id]/series-bands');
const { ADDED_DISMISS, ADDED_KEPT_ON, ADDED_PARAMS, ADDED_SAID_ONCE, addedPost } =
	await import('../src/routes/browse/added-band');
const { CONCEAL_PARAMS } = await import('../src/routes/browse/conceal-band');
const { SIGNIN_OUTCOMES, SIGNIN_PARAMS, signinOutcome, signinQuery } =
	await import('../src/routes/settings/settings-band');

const cookies = { get: () => undefined, set: () => {}, delete: () => {} };

/** Where an action, a load or a GET sent the reader: it must redirect. */
async function landing(run: () => unknown): Promise<URL> {
	try {
		await run();
	} catch (e) {
		if (isRedirect(e)) return new URL(e.location, 'http://localhost');
		throw e;
	}
	throw new Error('no redirect');
}

/** A route's action, called with a form, as SvelteKit calls it. */
function act(
	action: unknown,
	fields: Record<string, string>,
	params: Record<string, string> = { id: '1' },
	/** The address it was posted to, which some actions read too. */
	url = 'http://localhost/'
): () => unknown {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.append(k, v);
	return () =>
		(action as (e: unknown) => unknown)({
			request: new Request(url, { method: 'POST', body }),
			params,
			url: new URL(url),
			cookies
		});
}

/**
 * The names a landing writes, less `besides` (another thing the address
 * carries that is not the band's), each held against the band's list.
 */
function bandNames(at: URL, list: readonly string[], besides: string[] = []): string[] {
	const names = [...new Set(at.searchParams.keys())].filter((k) => !besides.includes(k));
	// An empty query would pass for nothing.
	expect(names.length, at.href).toBeGreaterThan(0);
	for (const name of names) expect(list, `?${name}= in ${at.href}`).toContain(name);
	return names;
}

beforeEach(() => {
	stand.reveal = false;
	stand.page = { id: 1, title: 'A series', entries: [{ id: 1 }, { id: 2 }] };
	stand.claim = 'claim-1';
	stand.signInFails = false;
	stand.found = true;
	stand.configured = null;
	stand.hid = true;
	stand.standing = 'touched';
});

describe('a URL band’s ✕ clears every name its writers write', () => {
	it('the library’s band: a Work ended or ungrouped, a series hidden or taken out', async () => {
		const written = new Set<string>();
		const read = (at: URL) => {
			expect(at.pathname).toBe('/');
			for (const k of bandNames(at, HOME_BAND_PARAMS)) written.add(k);
		};
		read(await landing(act(work.actions.takeOut, { part: '2' }, { id: '3' })));
		read(await landing(act(work.actions.ungroup, {}, { id: '3' })));
		read(await landing(act(series.actions.hideWork, {})));
		read(await landing(act(series.actions.hidePart, {})));
		expect([...written].sort()).toEqual([...HOME_BAND_PARAMS].sort());
	});

	it('the series screen’s bands, each against its own list', async () => {
		const written = new Map<string, Set<string>>();
		const read = (band: keyof typeof SERIES_BANDS, at: URL, besides: string[] = []) => {
			expect(at.pathname).toMatch(/^\/series\/\d+$/);
			const seen = written.get(band) ?? new Set<string>();
			for (const k of bandNames(at, SERIES_BANDS[band], besides)) seen.add(k);
			written.set(band, seen);
		};

		// The preview's ADD and ADD AND DOWNLOAD, visible: the series screen's
		// band; `from` is where it was found, which the screen's ← reads too,
		// and stays.
		stand.reveal = true;
		stand.configured = true;
		for (const action of [preview.actions.add, preview.actions.addDownload]) {
			const at = await landing(act(action, { from: '/browse/7' }, { id: '7~eA' }));
			expect(at.pathname).toBe('/series/1');
			read('added', at, ['from']);
		}
		stand.reveal = false;

		read('moved', await landing(act(series.actions.moveBack, {})));
		read('moved', await landing(act(series.actions.undoMove, {})));
		read('moved', await landing(act(move.actions.move, { to: sourceMangaId('7', '/x') })));
		read('renumbered', await landing(act(series.actions.renumberSeasons, { season: '1' })));
		read('ungrouped', await landing(act(series.actions.ungroup, { edit: '1' })));
		read('out', await landing(act(series.actions.takeOutSeason, { season: '2' })));
		read('appended', await landing(act(series.actions.addToShow, { series: '2' })));
		read('merged', await landing(act(library.actions.group, { answer: 'show', series: '2' }, {})));
		read(
			'grouped',
			await landing(
				act(
					library.actions.group,
					{ series: '2', mode: 'existing', into: '9', order: 'BY NAME' },
					{}
				)
			)
		);

		for (const band of Object.keys(SERIES_BANDS) as (keyof typeof SERIES_BANDS)[])
			expect([...(written.get(band) ?? [])].sort(), band).toEqual([...SERIES_BANDS[band]].sort());
	});

	it('the ADDED band: an ADD that hid its series, and an UNDO refused', async () => {
		const written = new Set<string>();
		const read = (at: URL) => {
			for (const k of bandNames(at, ADDED_PARAMS)) written.add(k);
		};
		// Outside reveal the series this ADD hid is not found, so the preview's
		// ADD and ADD AND DOWNLOAD land on the source's page, which is still found.
		stand.page = null;
		stand.configured = true;
		for (const action of [preview.actions.add, preview.actions.addDownload]) {
			const at = await landing(act(action, { from: '/browse/7' }, { id: '7~eA' }));
			expect(at.pathname).toBe('/browse/7');
			expect(at.searchParams.get('added')).toBe('hidden');
			read(at);
		}
		// UNDO refused without script, on a source's page that can no longer draw
		// its band (the source not found outside reveal): it lands on BROWSE. The
		// address it reads is the one the band posts (`addedPost`).
		stand.found = false;
		const posted = addedPost(
			'?/undoAdd',
			{ added: 'hidden', series: '1', preview: '7~eA', queued: '3', claim: 'claim-1' },
			'/series/12?tab=tags'
		);
		for (const [standing, code] of [
			['touched', '409'],
			['relinked', 'relinked']
		] as const) {
			stand.standing = standing;
			const at = await landing(
				act(
					browseSourcePage.actions.undoAdd,
					{ series: '1', preview: '7~eA', claim: 'claim-1', catalog: '/browse/7' },
					{ source: '7' },
					`http://localhost/browse/7${posted}`
				)
			);
			expect(at.pathname).toBe('/browse');
			expect(at.searchParams.get('refused')).toBe(code);
			read(at);
		}
		expect([...written].sort()).toEqual([...ADDED_PARAMS].sort());
		// Its ✕ takes those, and its + NEW SHELF sheet's `new`, which the band writes itself.
		expect([...ADDED_DISMISS].sort()).toEqual([...ADDED_PARAMS, 'new'].sort());
	});

	it('the ADDED band’s posts without script carry its names, in the bytes the band always wrote', () => {
		// The old template's output, written out: `encodeURIComponent` keeps a
		// preview id's `~` and `'()!`, and writes a space as `%20`; `from` sits
		// between the claim and the catalog; UNDO's address has no catalog (its
		// form posts it as a field).
		const full = {
			added: 'hidden',
			series: '12',
			preview: '7~eA',
			queued: '3',
			claim: '1700000000.1700000001'
		};
		const from = '/series/12?tab=tags&from=/browse/7?q=a b';
		const fromSaid = '%2Fseries%2F12%3Ftab%3Dtags%26from%3D%2Fbrowse%2F7%3Fq%3Da%20b';
		const head = '&added=hidden&series=12&preview=7~eA&queued=3&claim=1700000000.1700000001';
		const posts = [
			[addedPost('?/undoAdd', full, from), `?/undoAdd${head}&from=${fromSaid}`],
			[
				addedPost('?/shelve', { ...full, catalog: "/browse/7?tab=latest&q=it's (new)!" }, from),
				`?/shelve${head}&from=${fromSaid}&catalog=%2Fbrowse%2F7%3Ftab%3Dlatest%26q%3Dit's%20(new)!`
			],
			[
				addedPost('?/undoAdd', { added: 'hidden', series: '12', preview: '7~eA' }),
				'?/undoAdd&added=hidden&series=12&preview=7~eA'
			],
			[
				addedPost('?/shelve', { added: 'hidden', series: '12', preview: '7~eA' }),
				'?/shelve&added=hidden&series=12&preview=7~eA'
			]
		];
		for (const [post, said] of posts) {
			expect(post).toBe(said);
			const at = new URL(`/browse/7${post}`, 'http://localhost');
			const action = [...at.searchParams.keys()][0];
			expect(['/undoAdd', '/shelve']).toContain(action);
			bandNames(at, ADDED_PARAMS, [action, 'from']);
		}
	});

	it('BROWSE’s source page keeps and drops the ADDED band’s names from its list', () => {
		// MORE ↓ and the page-on keep these; every other link and the list's key
		// drop those. Neither holds `catalog`, which rides every link. A name the
		// band's list gains turns this red until the page's share of it is decided.
		expect([...ADDED_KEPT_ON].sort()).toEqual(['added', 'claim', 'preview', 'queued', 'series']);
		expect([...ADDED_SAID_ONCE].sort()).toEqual([
			'added',
			'claim',
			'new',
			'preview',
			'queued',
			'refused',
			'series'
		]);
	});

	it('CONCEAL’s band', async () => {
		const at = await landing(act(sourceSettings.actions.conceal, {}, { source: '7' }));
		expect(at.pathname).toBe('/browse/7/settings');
		expect(bandNames(at, CONCEAL_PARAMS).sort()).toEqual([...CONCEAL_PARAMS].sort());
	});

	it('SETTINGS’ sign-in band, from both ways back', async () => {
		const written = new Set<string>();
		const read = (at: URL) => {
			expect(at.pathname).toBe('/settings');
			for (const k of bandNames(at, SIGNIN_PARAMS)) written.add(k);
		};
		read(
			await landing(() =>
				publicReturn.load({
					params: { service: 'anilist' },
					url: new URL('http://localhost/settings/catalogues/anilist/return?start'),
					cookies
				} as unknown as Parameters<typeof publicReturn.load>[0])
			)
		);
		const signIn = (query: string) =>
			landing(() =>
				catalogue.GET({
					params: { service: 'anilist' },
					url: new URL(`http://localhost/settings/catalogues/anilist${query}`),
					cookies
				} as unknown as Parameters<typeof catalogue.GET>[0])
			);
		// Refused, and unconfigured (no code, so `configured` is asked: no app here).
		for (const query of ['?error=access_denied', '']) read(await signIn(query));
		// The catalogue's way back with a code: both of its ends, signed in and failed.
		const ok = await signIn('?code=c&state=s');
		expect(ok.searchParams.get('signin')).toBe('ok');
		read(ok);
		stand.signInFails = true;
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const failed = await signIn('?code=c&state=s');
			expect(failed.searchParams.get('signin')).toBe('failed');
			read(failed);
		} finally {
			quiet.mockRestore();
		}
		expect([...written].sort()).toEqual([...SIGNIN_PARAMS].sort());
	});

	it('the tab’s way back says only an outcome the band knows, and failed for any other', () => {
		// The tab's page narrows the action's answer through `signinOutcome`
		// before its `goto` (a component's onMount cannot be called here): what
		// the answer can be is the action's to say, and a stray value would
		// otherwise ride into SETTINGS' address.
		// The words SETTINGS' band draws (`signinBand`), failed being the rest.
		expect([...SIGNIN_OUTCOMES].sort()).toEqual([
			'failed',
			'ok',
			'refused',
			'unconfigured',
			'unsure'
		]);
		for (const outcome of SIGNIN_OUTCOMES) expect(signinOutcome(outcome)).toBe(outcome);
		for (const stray of ['weird', '', 'OK', undefined, null, 1, { outcome: 'ok' }, ['ok']])
			expect(signinOutcome(stray), JSON.stringify(stray)).toBe('failed');
		for (const said of ['ok', 'weird', undefined]) {
			const at = new URL(
				`/settings?${signinQuery({ signin: signinOutcome(said), service: 'anilist' })}`,
				'http://localhost'
			);
			expect(bandNames(at, SIGNIN_PARAMS).sort()).toEqual([...SIGNIN_PARAMS].sort());
		}
	});
});
