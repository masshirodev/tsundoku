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
 */

process.env.DATABASE_PATH = ':memory:';

const stand = vi.hoisted(() => ({
	reveal: false,
	/** The series screen's page, or null when the viewer cannot see the series. */
	page: { id: 1, title: 'A series', entries: [{ id: 1 }, { id: 2 }] } as unknown,
	claim: 'claim-1' as string | null,
	/** The catalogue refuses the sign-in's code (`signInFinish` throws). */
	signInFails: false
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
	browseSource: (id: string) => ({ id })
}));
vi.mock('$lib/server/engine/run', async (real) => ({
	...(await real<typeof import('$lib/server/engine/run')>()),
	downloadsBackend: () => 'engine'
}));
vi.mock('$lib/server/engine/source-flags', async (real) => ({
	...(await real<typeof import('$lib/server/engine/source-flags')>()),
	concealable: () => ({ own: [1, 2], others: [] }),
	seriesMarks: (ids: number[]) => new Map(ids.map((id) => [id, 'abc123']))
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
const added = await import('../src/routes/browse/added.server');
const sourceSettings = await import('../src/routes/browse/[source]/settings/+page.server');
const publicReturn =
	await import('../src/routes/settings/catalogues/[service]/return/+page.server');
const catalogue = await import('../src/routes/settings/catalogues/[service]/+server');
const { HOME_BAND_PARAMS } = await import('../src/routes/home-band');
const { SERIES_BANDS } = await import('../src/routes/series/[id]/series-bands');
const { ADDED_DISMISS, ADDED_PARAMS } = await import('../src/routes/browse/added-band');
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
	params: Record<string, string> = { id: '1' }
): () => unknown {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.append(k, v);
	return () =>
		(action as (e: unknown) => unknown)({
			request: new Request('http://localhost/', { method: 'POST', body }),
			params,
			url: new URL('http://localhost/'),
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

		// ADD, visible: the series screen's band; `from` is where it was found,
		// which the screen's ← reads too, and stays.
		stand.reveal = true;
		read(
			'added',
			new URL(
				added.addedLanding({ seriesId: 1, hidByThisAdd: false }, '7~eA', '/browse/7', true, {
					added: '7~eA',
					queued: '3'
				}),
				'http://localhost'
			),
			['from']
		);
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
			expect(at.pathname).toMatch(/^\/browse(\/7)?$/);
			for (const k of bandNames(at, ADDED_PARAMS)) written.add(k);
		};
		// Outside reveal the series this ADD hid is not found, so it lands on the source's page.
		stand.page = null;
		read(
			new URL(
				added.addedLanding({ seriesId: 1, hidByThisAdd: true }, '7~eA', '/browse/7', false, {
					added: '7~eA',
					queued: '3'
				}),
				'http://localhost'
			)
		);
		const form = new FormData();
		for (const [k, v] of Object.entries({
			series: '1',
			preview: '7~eA',
			claim: 'claim-1',
			catalog: '/browse/7'
		}))
			form.append(k, v);
		read(new URL(added.refusedLanding(form, '3'), 'http://localhost'));
		expect([...written].sort()).toEqual([...ADDED_PARAMS].sort());
		// Its ✕ takes those, and its + NEW SHELF sheet's `new`, which the band writes itself.
		expect([...ADDED_DISMISS].sort()).toEqual([...ADDED_PARAMS, 'new'].sort());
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
