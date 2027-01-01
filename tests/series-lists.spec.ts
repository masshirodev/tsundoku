import { describe, expect, it } from 'vitest';
import {
	entryStates,
	entryWords,
	foldTag,
	listsRow,
	listState,
	mainList,
	NEVER_TRACKED_WHY,
	OFFLINE_NOTE,
	seasonCellTag,
	seasonTabWord,
	seasonWords,
	sheetSeason,
	type Cell,
	type Line,
	type ListsInput
} from '../src/routes/series/[id]/lists';
import type { TmdbLinkState } from '$lib/server/tmdb-links';
import {
	DETAILS_KEY,
	detailsLine,
	detailsOpen,
	listsMarks,
	namesLine,
	sentWord,
	sourceMark
} from '../src/routes/series/[id]/details';
import type { SeasonRow } from '$lib/library/catalogue';
import type { TrackFacts } from '$lib/library/tracking';
import type { LinkState } from '$lib/server/catalogue';
import type { SeasonTrack, Tracking } from '$lib/server/tracking';
import type { RanobeSeries } from '$lib/server/ranobe-review';

/**
 * The LISTS row's words and cells (doc/SERIES.md "LISTS"), for
 * every state the design names. The e2e files reach the states through the
 * app's screens; this pins the rules over their whole domain, which a screen
 * can't enumerate.
 */

const NOW = Date.UTC(2026, 10, 4, 12, 0);
const MIN = 60_000;

function fact(service: 'anilist' | 'mal', o: Partial<TrackFacts> = {}): TrackFacts {
	return {
		service,
		signedIn: true,
		linked: true,
		state: null,
		waiting: null,
		sentAt: null,
		...o
	};
}

function linked(o: Partial<NonNullable<LinkState['linked']>> = {}): LinkState {
	return {
		linked: {
			anilistId: 119257,
			malId: 132214,
			title: 'Omniscient Reader’s Viewpoint',
			via: 'list',
			ids: 'ANILIST 119257 · MAL 132214',
			resolving: false,
			coverOnly: false,
			wrongKind: false,
			kind: 'manhwa',
			format: 'MANGA',
			country: null,
			year: null,
			...o
		},
		decision: null,
		candidates: 0,
		searched: true,
		queued: false,
		hidden: false,
		cover: { a: 'FROM THE LINK', b: '' }
	};
}

function unlinked(o: Partial<LinkState> = {}): LinkState {
	return {
		linked: null,
		decision: null,
		candidates: 0,
		searched: false,
		queued: false,
		hidden: false,
		cover: { a: 'NONE', b: '' },
		...o
	};
}

function tracking(facts: TrackFacts[], o: Partial<Tracking> = {}): Tracking {
	return {
		facts,
		hidden: false,
		neverTracked: false,
		coverOnly: false,
		catalogueTracks: true,
		links: [],
		...o
	};
}

function input(o: Partial<ListsInput>): ListsInput {
	return {
		seriesId: 7,
		kind: 'manhwa',
		link: null,
		tracking: null,
		ranobe: null,
		seasons: null,
		neverTracked: false,
		expanded: false,
		offline: false,
		privacy: {},
		now: NOW,
		linksHref: '/links',
		settingsHref: '/settings',
		...o
	};
}

const lines = (i: ListsInput): Line[] =>
	(listsRow(i)?.items ?? []).flatMap((x) => (x.type === 'line' ? [x.line] : []));
const labels = (cells: Cell[]) => cells.map((c) => c.label);

function ranobe(o: Partial<RanobeSeries> = {}, facts: Partial<RanobeSeries['facts']> = {}) {
	return {
		configured: true,
		hidden: false,
		link: {
			work: 'W1204',
			title: 'Omniscient Reader’s Viewpoint',
			href: 'https://ranobe.example/works/1204',
			meta: 'RANOBE W1204 · BY CHAPTER'
		},
		unlinkedMeta: 'NOT SEARCHED ON RANOBE YET',
		facts: {
			configured: true,
			hidden: false,
			linked: true,
			suggested: false,
			edition: true,
			comic: true,
			counted: true,
			suggestionRefused: false,
			lang: 'en',
			remote: {
				status: 'reading',
				progress: { type: 'chapter', number: '214', of: 243 },
				rating: null,
				favourite: false
			},
			sentAt: NOW - 12 * MIN,
			failed: null,
			half: null,
			...facts
		},
		...o
	} satisfies RanobeSeries;
}

function seasonRow(season: number, o: Partial<SeasonRow> = {}): SeasonRow {
	return {
		season,
		from: 1,
		to: 12,
		count: 12,
		aired: 12,
		watched: 0,
		link: {
			anilistId: 1000 + season,
			malId: 2000 + season,
			title: `Show S${season}`,
			via: 'review',
			format: 'TV',
			episodes: 12,
			year: 2024,
			resolvedAt: NOW
		},
		parts: [],
		candidates: 0,
		searched: true,
		queued: false,
		decision: null,
		searchTitle: 'Show',
		...o
	};
}

function seasonTrack(season: number, facts: TrackFacts[], o: Partial<SeasonTrack> = {}) {
	return {
		season,
		from: 1,
		to: 12,
		count: 12,
		aired: 12,
		watched: 0,
		part: 1,
		parts: [{ part: 1, from: 1, to: 12 }],
		link: null,
		facts: facts.map((f) => ({ ...f, part: 1, of: 12 })),
		other: null,
		waits: null,
		hidden: false,
		coverOnly: false,
		wrongKind: false,
		...o
	} as SeasonTrack;
}

describe('a line not linked', () => {
	it('says what the last search did, and never credits a cover pass with it', () => {
		const said = (l: Partial<LinkState>) =>
			lines(input({ link: unlinked(l), tracking: tracking([]) }))[0].meta;
		const all = [
			said({}),
			said({ searched: true }),
			said({ searched: true, candidates: 1 }),
			said({ searched: true, candidates: 4 }),
			said({ queued: true }),
			said({ decision: 'none', searched: true, candidates: 4 }),
			said({ decision: 'unlinked' }),
			said({ hidden: true })
		];
		expect(all).toEqual([
			'NOT SEARCHED YET · THE NEXT PASS SEARCHES IT',
			'NOTHING FOUND ON ANILIST',
			'1 FOUND ON ANILIST · NOT FOR CERTAIN',
			'4 FOUND ON ANILIST · NOT FOR CERTAIN',
			// A queued search does wait for the next pass: the one sentence that may say so.
			'A SEARCH WAITS FOR THE NEXT COVER PASS',
			'NONE OF THESE · NO PASS ASKS AGAIN',
			'UNLINKED · NO PASS ASKS AGAIN',
			'HIDDEN SERIES ARE NEVER SEARCHED'
		]);
		for (const s of all.filter((s) => !s.startsWith('A SEARCH WAITS')))
			expect(s).not.toMatch(/COVER PASS|LAST PASS|LAST SEARCH/);
	});

	it('offers FIND as its accent and PASTE A LINK; a settled one’s FIND is plain', () => {
		const [l] = lines(
			input({ link: unlinked({ searched: true, candidates: 3 }), tracking: tracking([]) })
		);
		expect(l.title).toBe('Not linked');
		expect(l.muted).toBe(true);
		expect(labels(l.cells)).toEqual(['FIND', 'PASTE A LINK']);
		expect(l.cells[0]).toMatchObject({ accent: true, href: '/links?series=7' });
		expect(l.cells[1]).toMatchObject({ accent: false, href: '/links?series=7&paste' });
		const [settled] = lines(
			input({ link: unlinked({ decision: 'none' }), tracking: tracking([]) })
		);
		expect(settled.cells[0]).toMatchObject({ key: 'find', accent: false });
	});

	it('hidden: PASTE A LINK alone, as the accent', () => {
		const [l] = lines(
			input({ link: unlinked({ hidden: true }), tracking: tracking([], { hidden: true }) })
		);
		expect(l.cells).toEqual([
			{
				key: 'paste',
				label: 'PASTE A LINK',
				accent: true,
				dim: false,
				href: '/links?series=7&paste'
			}
		]);
	});
});

describe('a comic’s AniList line', () => {
	const sent = NOW - 12 * MIN;
	const reading = { status: 'reading' as const, progress: 214, score: 9 };

	it('folds MAL in when it says the same, and names both as sent', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', { state: reading, sentAt: sent }),
					fact('mal', { state: reading, sentAt: sent })
				])
			})
		);
		expect(l.tag).toBe('ANILIST');
		expect(l.meta).toBe('MANGA · MAL 132214');
		expect(l.states).toEqual([
			{
				l: 'READING · CH. 214 · 9',
				r: 'ANILIST AND MAL · SENT 12 MIN AGO',
				quiet: false,
				alert: false
			}
		]);
		expect(labels(l.cells)).toEqual(['EDIT']);
		expect(l.cells[0].edit).toEqual({ list: 'anilist', season: null });
	});

	it('gives MAL a quiet line of its own when it differs, and SIGN IN joins the cells', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', { state: reading, sentAt: sent }),
					fact('mal', { signedIn: false, state: { status: 'reading', progress: 198, score: null } })
				])
			})
		);
		expect(l.states).toEqual([
			{ l: 'READING · CH. 214 · 9', r: 'SENT 12 MIN AGO', quiet: false, alert: false },
			{ l: 'MAL AT CH. 198', r: 'NOT SIGNED IN · NOTHING SENT', quiet: true, alert: false }
		]);
		expect(labels(l.cells)).toEqual(['SIGN IN →', 'EDIT']);
		expect(l.cells[0].href).toBe('/settings');
	});

	it('nothing signed in, nothing read: one line for both, SIGN IN → and EDIT', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([fact('anilist', { signedIn: false }), fact('mal', { signedIn: false })])
			})
		);
		expect(l.states).toEqual([
			{ l: 'ANILIST AND MAL · NOT SIGNED IN', r: 'NOTHING SENT', quiet: true, alert: false }
		]);
		// EDIT stays, signed out: ENTRY's CHANGE and UNLINK live in the sheet now.
		expect(labels(l.cells)).toEqual(['SIGN IN →', 'EDIT']);
	});

	it('a send that failed is in ink, with TRY AGAIN for that line', () => {
		const failedAt = Date.UTC(2026, 10, 4, 9, 14);
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', {
						state: reading,
						waiting: { progress: 215, failedAt, error: 'ANILIST DID NOT ANSWER' }
					}),
					fact('mal', { state: { ...reading, progress: 215 }, sentAt: failedAt })
				])
			})
		);
		expect(l.states[0]).toMatchObject({ l: 'CH. 215 NOT SENT', alert: true });
		expect(l.states[0].r).toMatch(/^ANILIST DID NOT ANSWER · \d\d:\d\d$/);
		expect(l.states[1]).toMatchObject({ l: 'MAL AT CH. 215', quiet: true });
		expect(labels(l.cells)).toEqual(['TRY AGAIN', 'EDIT']);
		expect(l.cells[0].post).toEqual({ action: '?/retryTracking', fields: {} });
	});

	it('an expired sign-in offers SIGN IN → in TRY AGAIN’s place', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', {
						state: reading,
						waiting: { progress: 215, failedAt: NOW, error: 'ANILIST SIGN-IN EXPIRED' }
					}),
					fact('mal', { linked: false })
				])
			})
		);
		expect(labels(l.cells)).toEqual(['SIGN IN →', 'EDIT']);
	});

	it('cover-only: linked, never tracked, the entry named', () => {
		const [l] = lines(
			input({
				kind: 'novel',
				link: linked({ coverOnly: true, malId: null, anilistId: 108428, format: 'MANGA' }),
				tracking: tracking([fact('anilist')], { coverOnly: true, catalogueTracks: false })
			})
		);
		expect(l.meta).toBe('THE COMIC’S ENTRY · MANGA · ANILIST 108428');
		expect(l.states).toEqual([
			{ l: 'COVER AND DETAILS ONLY · NEVER TRACKED', r: '', quiet: true, alert: false }
		]);
		expect(labels(l.cells)).toEqual(['EDIT']);
	});

	it('the wrong kind: flagged in ink, CHANGE its accent, EDIT kept', () => {
		const [l] = lines(
			input({
				kind: 'anime',
				seasons: [seasonRow(1, { link: { ...seasonRow(1).link!, format: 'MANGA' } })],
				link: linked({ wrongKind: true, format: 'MANGA', kind: 'manga' }),
				tracking: tracking([fact('anilist')], {
					seasons: [seasonTrack(1, [fact('anilist')], { wrongKind: true })],
					openSeason: 1
				})
			})
		);
		expect(l.states.map((s) => s.l)).toEqual([
			'LINKED TO THE WRONG KIND · NOTHING SENT',
			'CHANGE SEARCHES ANILIST’S ANIME'
		]);
		expect(labels(l.cells)).toEqual(['CHANGE', 'EDIT']);
		expect(l.cells[0]).toMatchObject({ accent: true, href: '/links?series=7' });
	});

	it('hidden and linked by a paste: nothing sent, said once', () => {
		const [l] = lines(
			input({
				link: { ...linked({ via: 'pasted' }), hidden: true },
				tracking: tracking([fact('anilist'), fact('mal')], { hidden: true })
			})
		);
		expect(l.states).toEqual([
			{ l: 'NOTHING SENT · HIDDEN SERIES STAY OFF EVERY LIST', r: '', quiet: true, alert: false }
		]);
	});
});

describe('offline', () => {
	it('a STATUS that can wait keeps EDIT, everything else dims, and the strip says why', () => {
		const row = listsRow(
			input({
				offline: true,
				link: linked(),
				tracking: tracking([
					fact('anilist', {
						state: { status: 'reading', progress: 214, score: 9 },
						sentAt: Date.UTC(2026, 10, 4, 14, 20),
						waiting: { progress: 215, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' }
					}),
					fact('mal', { linked: false })
				]),
				ranobe: ranobe({ link: null }, { linked: false })
			})
		)!;
		expect(row.note).toBe(OFFLINE_NOTE);
		const [a, r] = row.items.map((x) => (x.type === 'line' ? x.line : null))!;
		// Signed in to AniList: the sheet's STATUS waits on the device, so EDIT stays.
		expect(a!.cells.map((c) => [c.label, c.dim])).toEqual([
			['TRY AGAIN', true],
			['EDIT', false]
		]);
		expect(a!.cells[1].edit).toEqual({ list: 'anilist', season: null });
		// The reason stays when its TRY AGAIN dims.
		expect(a!.states[0].alert).toBe(true);
		expect(r!.cells.map((c) => [c.label, c.dim])).toEqual([
			['FIND', true],
			['PASTE A LINK', true]
		]);
	});

	it('EDIT turns into OPEN ↗ where no STATUS could wait: signed in nowhere, NEVER TRACKED, hidden', () => {
		const open = (o: Partial<ListsInput>) =>
			lines(input({ offline: true, link: linked(), ...o }))[0]
				.cells.map((c) => c.label)
				.filter((c) => c === 'EDIT' || c === 'OPEN ↗');
		expect(
			open({
				tracking: tracking([fact('anilist', { signedIn: false }), fact('mal', { signedIn: false })])
			})
		).toEqual(['OPEN ↗']);
		expect(
			open({ neverTracked: true, tracking: tracking([fact('anilist'), fact('mal')]) })
		).toEqual(['OPEN ↗']);
		expect(
			open({
				link: { ...linked(), hidden: true },
				tracking: tracking([fact('anilist'), fact('mal')], { hidden: true })
			})
		).toEqual(['OPEN ↗']);
		expect(
			open({ tracking: tracking([fact('anilist'), fact('mal')], { coverOnly: true }) })
		).toEqual(['OPEN ↗']);
	});

	it('reveal or incognito on: nothing may wait, so EDIT turns into OPEN ↗ as before', () => {
		const comic = (privacy: ListsInput['privacy']) =>
			lines(
				input({
					offline: true,
					privacy,
					link: linked(),
					tracking: tracking([fact('anilist'), fact('mal')])
				})
			)[0].cells.map((c) => c.label);
		expect(comic({})).toContain('EDIT');
		for (const privacy of [{ reveal: true }, { incognito: true }]) {
			expect(comic(privacy), JSON.stringify(privacy)).toEqual(['OPEN ↗']);
		}
		// A season's line asks the same.
		const show = (privacy: ListsInput['privacy']) =>
			lines(
				input({
					offline: true,
					privacy,
					kind: 'anime',
					link: linked({ kind: 'anime', format: 'TV' }),
					seasons: [seasonRow(1), seasonRow(2)],
					tracking: tracking([], {
						openSeason: 1,
						seasons: [1, 2].map((s) => seasonTrack(s, [fact('anilist'), fact('mal')]))
					})
				})
			).flatMap((l) => l.cells.map((c) => c.label));
		expect(show({})).toContain('EDIT');
		expect(show({ reveal: true })).not.toContain('EDIT');
		expect(show({ incognito: true })).not.toContain('EDIT');
		// Online, EDIT stays whatever: the sheet's STATUS is answered there.
		expect(
			lines(
				input({
					privacy: { incognito: true },
					link: linked(),
					tracking: tracking([fact('anilist'), fact('mal')])
				})
			)[0].cells.map((c) => c.label)
		).toEqual(['EDIT']);
	});

	it('a season’s line keeps EDIT on its own season, signed in; OPEN ↗ signed in nowhere', () => {
		const show = (signedIn: boolean) =>
			input({
				offline: true,
				kind: 'anime',
				link: linked({ kind: 'anime', format: 'TV' }),
				seasons: [seasonRow(1), seasonRow(2)],
				tracking: tracking([], {
					openSeason: 1,
					seasons: [1, 2].map((s) =>
						seasonTrack(s, [fact('anilist', { signedIn }), fact('mal', { signedIn })])
					)
				})
			});
		const edits = lines(show(true)).flatMap((l) => l.cells.filter((c) => c.label === 'EDIT'));
		expect(edits.length).toBeGreaterThan(0);
		for (const c of edits) expect(c.edit).toMatchObject({ list: 'anilist' });
		const none = lines(show(false)).flatMap((l) => l.cells.map((c) => c.label));
		expect(none).not.toContain('EDIT');
	});
});

describe('Ranobe’s line', () => {
	it('on a comic, under AniList’s; on a novel, first, with AniList’s for the cover', () => {
		const comic = lines(
			input({ link: linked(), tracking: tracking([fact('anilist')]), ranobe: ranobe() })
		);
		expect(comic.map((l) => l.tag)).toEqual(['ANILIST', 'RNB']);
		const novel = lines(
			input({
				kind: 'novel',
				link: linked({ malId: null, anilistId: 108428, format: 'NOVEL', kind: 'novel' }),
				tracking: tracking([fact('anilist')], { catalogueTracks: false }),
				ranobe: ranobe()
			})
		);
		expect(novel.map((l) => l.tag)).toEqual(['RNB', 'ANILIST']);
		expect(novel[1].states).toEqual([
			{ l: 'COVER AND DETAILS · TRACKED ON RANOBE', r: '', quiet: true, alert: false }
		]);
		expect(novel[0].states[0]).toMatchObject({
			l: 'READING · CH. 214 OF 243',
			r: 'SENT 12 MIN AGO'
		});
		expect(labels(novel[0].cells)).toEqual(['EDIT']);
		expect(novel[0].cells[0].edit).toEqual({ list: 'ranobe' });
	});

	it('a failed send is Ranobe’s own, with its own TRY AGAIN', () => {
		const [, r] = lines(
			input({
				link: linked(),
				tracking: tracking([fact('anilist')]),
				ranobe: ranobe(
					{},
					{ failed: { unit: 'w:chapter:215', error: 'RANOBE REFUSED IT', at: NOW } }
				)
			})
		);
		expect(r.states[0]).toMatchObject({ l: 'CH. 215 NOT SENT', alert: true });
		expect(labels(r.cells)).toEqual(['TRY AGAIN', 'EDIT']);
		expect(r.cells[0].post).toEqual({ action: '?/retryRanobe', fields: {} });
	});

	it('a send that met a throw of tsundoku’s own says so, and blames neither the work nor Ranobe', () => {
		const [, r] = lines(
			input({
				link: linked(),
				tracking: tracking([fact('anilist')]),
				ranobe: ranobe(
					{},
					{ failed: { unit: 'w:chapter:215', error: 'TSUNDOKU COULDN’T CARRY IT OUT', at: NOW } }
				)
			})
		);
		expect(r.states[0]).toMatchObject({ l: 'CH. 215 NOT SENT', alert: true });
		expect(r.states[0].r).toMatch(/^TSUNDOKU COULDN’T CARRY IT OUT · \d\d:\d\d$/);
		expect(r.states[1]).toEqual({
			l: 'RANOBE REFUSED NOTHING · TRIED AGAIN WITH THE NEXT SEND',
			r: '',
			quiet: true,
			alert: false
		});
		expect(r.states).toHaveLength(2);
		expect(labels(r.cells)).toEqual(['TRY AGAIN', 'EDIT']);
		expect(r.cells[0].post).toEqual({ action: '?/retryRanobe', fields: {} });
	});

	it('not linked: FIND and PASTE A LINK; hidden, PASTE A LINK alone', () => {
		const [, r] = lines(
			input({
				link: linked(),
				tracking: tracking([fact('anilist')]),
				ranobe: ranobe({ link: null }, { linked: false })
			})
		);
		expect(r.title).toBe('Not on Ranobe');
		expect(labels(r.cells)).toEqual(['FIND', 'PASTE A LINK']);
		expect(r.cells[0].href).toBe('/links?series=7&service=ranobe');
		const [, h] = lines(
			input({
				link: linked(),
				tracking: tracking([fact('anilist')]),
				ranobe: ranobe({ link: null, hidden: true }, { linked: false, hidden: true })
			})
		);
		expect(h.title).toBe('Not linked');
		expect(labels(h.cells)).toEqual(['PASTE A LINK']);
	});
});

describe('an anime’s seasons', () => {
	const watching = { status: 'reading' as const, progress: 8, score: 8 };
	const done = { status: 'completed' as const, progress: 12, score: 7 };

	function show(n: number, open: number, o: Partial<ListsInput> = {}) {
		const numbers = Array.from({ length: n }, (_, k) => k + 1);
		return input({
			kind: 'anime',
			link: linked({ kind: 'anime', format: 'TV' }),
			seasons: numbers.map((s) => seasonRow(s)),
			tracking: tracking([], {
				openSeason: open,
				seasons: numbers.map((s) =>
					seasonTrack(s, [
						fact('anilist', {
							state: s < open ? done : s === open ? watching : null,
							sentAt: NOW - 12 * MIN
						}),
						fact('mal', {
							state: s < open ? done : s === open ? watching : null,
							sentAt: NOW - 12 * MIN
						})
					])
				)
			}),
			...o
		});
	}

	it('more than three fold round the one being watched; each line carries its word', () => {
		const row = listsRow(show(4, 3))!;
		expect(row.items.map((x) => (x.type === 'line' ? x.line.tag : x.type))).toEqual([
			'fold',
			'S3',
			'S4'
		]);
		expect(row.items[0]).toMatchObject({
			type: 'fold',
			tag: 'S1 – S2',
			word: 'COMPLETED',
			above: true
		});
		const s3 = (row.items[1] as { line: Line }).line;
		expect(s3.on).toBe(true);
		expect(s3.meta).toBe('TV · 12 EP. · 2024 · MAL 2003');
		expect(s3.states[0]).toEqual({
			l: 'WATCHING · EP. 8 OF 12 · 8',
			r: 'ANILIST AND MAL · SENT 12 MIN AGO',
			quiet: false,
			alert: false
		});
		expect(s3.cells.map((c) => c.edit)).toEqual([{ list: 'anilist', season: 3 }]);
		// A season not being watched: its word only, no meta, nothing about sends.
		const open = listsRow(show(4, 3, { expanded: true }))!;
		const s1 = open.items.flatMap((x) =>
			x.type === 'line' && x.line.tag === 'S1' ? [x.line] : []
		)[0];
		expect(s1.meta).toBe('');
		expect(s1.states).toEqual([
			{ l: 'COMPLETED · EP. 12 OF 12 · 7', r: '', quiet: false, alert: false }
		]);
		expect(open.items[0]).toEqual({ type: 'toggle', count: 4, expanded: true });
	});

	it('three or fewer: a line each, no fold', () => {
		expect(listsRow(show(3, 2))!.items.every((x) => x.type === 'line')).toBe(true);
	});

	it('a season’s FIND keeps one cell and names its season; a hidden one’s is PASTE', () => {
		const i = show(2, 1);
		i.seasons![1] = seasonRow(2, { link: null, candidates: 2 });
		const [, s2] = lines(i);
		expect(s2.meta).toBe('2 FOUND ON ANILIST · NOT FOR CERTAIN');
		expect(s2.cells).toEqual([
			{ key: 'find', label: 'FIND', accent: true, dim: false, href: '/links?series=7&season=2' }
		]);
		const h = show(2, 1);
		h.seasons![1] = seasonRow(2, { link: null });
		h.tracking = { ...h.tracking!, hidden: true };
		const row = listsRow(h)!;
		expect(row.note).toBe('NOTHING SENT · HIDDEN');
		const hs2 = lines(h)[1];
		expect(hs2.cells).toEqual([
			{
				key: 'paste',
				label: 'PASTE',
				accent: true,
				dim: false,
				href: '/links?series=7&season=2&paste'
			}
		]);
	});

	it('a hidden show says where each season’s link came from: a MAL tracker as Aniyomi’s', () => {
		const h = show(2, 1);
		h.seasons![0] = seasonRow(1, { link: { ...seasonRow(1).link!, via: 'mihon' } });
		h.tracking = { ...h.tracking!, hidden: true };
		expect(lines(h).map((l) => l.meta)).toEqual([
			'TV · 12 EP. · 2024 · FROM ANIYOMI’S MAL TRACKER',
			'TV · 12 EP. · 2024 · CHOSEN IN THE REVIEW'
		]);
	});

	it('TRY AGAIN on a season names that season', () => {
		const i = show(2, 2);
		i.tracking!.seasons![1] = seasonTrack(2, [
			fact('anilist', {
				state: watching,
				waiting: { progress: 9, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' }
			}),
			fact('mal', { linked: false })
		]);
		const s2 = lines(i)[1];
		expect(s2.cells[0]).toMatchObject({
			label: 'TRY AGAIN',
			post: { action: '?/retryTracking', fields: { season: '2' } }
		});
	});

	it('a flat list is one ANILIST line, and never says SEASON 0 or S0', () => {
		const flat = input({
			kind: 'anime',
			link: linked({
				kind: 'anime',
				format: 'TV',
				malId: 59145,
				anilistId: 178533,
				title: 'Ranma1/2 (2024)'
			}),
			seasons: [seasonRow(0, { link: { ...seasonRow(0).link!, anilistId: 178533, malId: 59145 } })],
			tracking: tracking([fact('anilist'), fact('mal')], {
				openSeason: 0,
				seasons: [seasonTrack(0, [fact('anilist'), fact('mal')])]
			}),
			ranobe: ranobe({ link: null }, { linked: false, anime: true })
		});
		const row = listsRow(flat)!;
		expect(row.items.map((x) => (x.type === 'line' ? x.line.tag : x.type))).toEqual([
			'ANILIST',
			'RNB'
		]);
		const [a, r] = lines(flat);
		expect(a.meta).toBe('TV · 12 EP. · 2024 · MAL 59145');
		expect(a.states[0]).toEqual({
			l: 'NOT ON YOUR LIST',
			r: 'ADDED ON THE NEXT EPISODE WATCHED',
			quiet: true,
			alert: false
		});
		// EDIT opens the sheet on season 0, which the sheet never names.
		expect(a.cells.map((c) => c.edit)).toEqual([{ list: 'anilist', season: 0 }]);
		// FIND on the flat list's line names no season (the review's own rule).
		const unl = { ...flat, link: unlinked(), seasons: [seasonRow(0, { link: null })] };
		expect(lines(unl)[0].cells[0].href).toBe('/links?series=7');
		// RNB on an anime keeps one cell.
		expect(labels(r.cells)).toEqual(['FIND']);
		expect(JSON.stringify([row, listsRow(unl)])).not.toMatch(/SEASON 0|\bS0\b/);
	});

	it('names season 0 beside numbered seasons OTHER, never S0', () => {
		expect([0, 1, 2, 10].map(seasonCellTag)).toEqual(['OTHER', 'S1', 'S2', 'S10']);
		expect(foldTag([0, 1, 2])).toBe('OTHER + S1 – S2');
		expect(foldTag([1, 2, 3])).toBe('S1 – S3');
		expect(foldTag([0])).toBe('OTHER');
		expect(foldTag([4])).toBe('S4');
	});

	it('the sheet names a season only on a show with several', () => {
		expect(seasonWords(0, false)).toEqual({
			subject: '',
			scope: 'THE SHOW’S ENTRY ON BOTH CATALOGUES'
		});
		expect(seasonWords(1, false)).toEqual({
			subject: '',
			scope: 'THE SHOW’S ENTRY ON BOTH CATALOGUES'
		});
		expect(seasonWords(3, true)).toEqual({
			subject: 'SEASON 3',
			scope: 'SEASON 3’S ENTRY ON BOTH CATALOGUES'
		});
		expect(seasonWords(0, true)).toEqual({
			subject: 'THE OTHER EPISODES',
			scope: 'THE OTHER EPISODES’ ENTRY ON BOTH CATALOGUES'
		});
		expect(seasonWords(null, false).scope).toBe('BOTH CATALOGUES');
		for (const n of [0, 1, 2])
			for (const t of [true, false])
				expect(JSON.stringify(seasonWords(n, t))).not.toMatch(/SEASON 0/);
	});

	it('a season in two parts says the other part’s word on its right, on its own line and on a one-season show’s', () => {
		const parts = (n: number, other: SeasonTrack['other']) => {
			const i = show(n, 1);
			i.tracking!.seasons![0] = { ...i.tracking!.seasons![0], part: 2, other };
			return lines(i)[0].states[0];
		};
		const done = { part: 1, state: 'completed' as const, progress: 12, of: 12 };
		expect(parts(3, done)).toEqual({
			l: 'PART 2 · WATCHING · EP. 8 OF 12 · 8',
			r: 'PART 1 COMPLETED',
			quiet: false,
			alert: false
		});
		expect(parts(1, done).r).toBe('PART 1 COMPLETED');
		expect(parts(3, { part: 1, state: 'on_hold', progress: 4, of: 12 }).r).toBe(
			'PART 1 ON HOLD 4 OF 12'
		);
		expect(parts(3, { part: 1, state: null, progress: 0, of: 12 }).r).toBe('PART 1 NOT LISTED');
	});

	it('EDIT’s season tab says COMPLETED by the status, else how far, else the status', () => {
		const tab = (state: TrackFacts['state'], row = seasonRow(1)) =>
			seasonTabWord(seasonTrack(1, [fact('anilist', { state })], { count: 24 }), row);
		expect(tab(done)).toBe('COMPLETED');
		expect(tab(watching)).toBe('EP. 8 / 12');
		expect(tab({ status: 'reading', progress: 0, score: null })).toBe('WATCHING');
		expect(tab({ status: 'on_hold', progress: 0, score: null })).toBe('ON HOLD');
		expect(tab(null)).toBe('NOT LISTED');
		expect(seasonTabWord(undefined, seasonRow(1))).toBe('NOT LISTED');
		expect(tab(watching, seasonRow(1, { link: null }))).toBe('NOT LINKED');
	});

	it('Ranobe’s one line under the seasons, a rule above it', () => {
		const i = show(4, 3, { ranobe: ranobe({}, { anime: true }) });
		const r = lines(i).at(-1)!;
		expect(r).toMatchObject({
			tag: 'RNB',
			under: true,
			meta: 'RANOBE W1204 · ONE ENTRY FOR ALL 4 SEASONS'
		});
	});
});

describe('a STATUS tap nobody answered that could not wait', () => {
	const WORD = 'NOT SAVED · THE WORKSTATION DID NOT ANSWER';
	/** The series screen's `saves.lost` on `saveKeys.tracking`, for these seasons (null: `all`). */
	const lostOn =
		(...keys: (number | null)[]) =>
		(season: number | null) =>
			keys.includes(season);

	it('the sheet and the row find the season through one rule: a comic, one season, a flat list, a picked tab', () => {
		// A comic: no seasons, the series' one line (`all`), whatever was picked.
		expect(sheetSeason(null, null, null)).toBeNull();
		expect(sheetSeason(3, null, 3)).toBeNull();
		expect(sheetSeason(null, [], 1)).toBeNull();
		// A show of one season whose tracking does not hold it: EDIT names no
		// season, so the one there is, or the one being watched.
		expect(sheetSeason(null, [seasonRow(2)], undefined)).toBe(2);
		expect(sheetSeason(null, [seasonRow(2)], 2)).toBe(2);
		// A flat list: season 0 is a season, never read as none.
		expect(sheetSeason(0, [seasonRow(0)], 0)).toBe(0);
		expect(sheetSeason(null, [seasonRow(0)], 0)).toBe(0);
		expect(sheetSeason(null, [seasonRow(0), seasonRow(1)], null)).toBe(0);
		expect(sheetSeason(0, [seasonRow(0), seasonRow(1)], 1)).toBe(0);
		// A picked tab wins over the season being watched, which wins over the first.
		expect(sheetSeason(2, [seasonRow(1), seasonRow(2)], 1)).toBe(2);
		expect(sheetSeason(null, [seasonRow(1), seasonRow(2)], 2)).toBe(2);
		expect(sheetSeason(null, [seasonRow(1), seasonRow(2)], null)).toBe(1);
	});

	const show = (o: Partial<ListsInput> = {}) =>
		input({
			kind: 'anime',
			link: linked({ kind: 'anime', format: 'TV' }),
			seasons: [seasonRow(1), seasonRow(2)],
			tracking: tracking([], {
				openSeason: 1,
				seasons: [1, 2].map((s) => seasonTrack(s, [fact('anilist'), fact('mal')]))
			}),
			lostWord: WORD,
			...o
		});
	const line = (i: ListsInput, key: string) => lines(i).find((l) => l.key === key)!;

	it('says it on the season tapped, not the one being watched or where EDIT was pressed', () => {
		const i = show({ lost: lostOn(2) });
		expect(line(i, 's2').lost).toBe(WORD);
		expect(line(i, 's1').lost).toBeUndefined();
		// A field of its own: the line's states and cells are the ones it had.
		const quiet = show();
		expect(line(i, 's2').states).toEqual(line(quiet, 's2').states);
		expect(line(i, 's2').cells).toEqual(line(quiet, 's2').cells);
		expect(line(show({ lost: lostOn(1) }), 's1').lost).toBe(WORD);
		expect(line(show({ lost: lostOn(1) }), 's2').lost).toBeUndefined();
	});

	it('a line whose key is not lost says nothing, Ranobe’s never', () => {
		const i = show({ lost: lostOn(3, null), ranobe: ranobe({}, { anime: true }) });
		for (const l of lines(i)) expect(l.lost, l.key).toBeUndefined();
		expect(lines(show()).every((l) => l.lost === undefined)).toBe(true);
		const comic = input({
			link: linked(),
			tracking: tracking([fact('anilist'), fact('mal')]),
			ranobe: ranobe(),
			lost: lostOn(null)
		});
		expect(lines(comic).map((l) => [l.key, l.lost])).toEqual([
			['anilist', 'NOT SAVED'],
			['ranobe', undefined]
		]);
	});

	it('a comic’s line is the series’ one key, a flat list’s season 0, one season’s its own', () => {
		const comic = (lost: ListsInput['lost']) =>
			lines(
				input({ link: linked(), tracking: tracking([fact('anilist')]), lost, lostWord: WORD })
			)[0].lost;
		expect(comic(lostOn(null))).toBe(WORD);
		expect(comic(lostOn(0, 1))).toBeUndefined();
		const flat = (lost: ListsInput['lost']) =>
			lines(
				show({
					seasons: [seasonRow(0)],
					tracking: tracking([fact('anilist')], {
						openSeason: 0,
						seasons: [seasonTrack(0, [fact('anilist')])]
					}),
					lost
				})
			)[0];
		expect(flat(lostOn(0)).key).toBe('anilist');
		expect(flat(lostOn(0)).lost).toBe(WORD);
		expect(flat(lostOn(null)).lost).toBeUndefined();
		// One season the tracking does not hold: EDIT opens on no season, and
		// the sheet sets the show's one season, so that is the key.
		const one = (lost: ListsInput['lost']) =>
			lines(show({ seasons: [seasonRow(3)], tracking: tracking([fact('anilist')]), lost }))[0];
		expect(one(lostOn(3)).cells.find((c) => c.edit)?.edit).toEqual({
			list: 'anilist',
			season: null
		});
		expect(one(lostOn(3)).lost).toBe(WORD);
		expect(one(lostOn(null)).lost).toBeUndefined();
	});

	it('offline with reveal or incognito on, the line keeps the word where EDIT is gone', () => {
		for (const privacy of [{ reveal: true }, { incognito: true }]) {
			const s2 = line(show({ offline: true, privacy, lost: lostOn(2) }), 's2');
			expect(s2.cells.map((c) => c.label)).not.toContain('EDIT');
			expect(s2.lost, JSON.stringify(privacy)).toBe(WORD);
		}
	});

	it('a folded season says NOT SAVED on its fold, in ink, before what stays', () => {
		const numbers = [1, 2, 3, 4, 5];
		const many = (o: Partial<ListsInput>, rows = numbers.map((n) => seasonRow(n))) =>
			listsRow(
				show({
					seasons: rows,
					tracking: tracking([], {
						openSeason: 2,
						seasons: numbers.map((n) =>
							seasonTrack(n, [
								fact('anilist', {
									state: { status: 'completed', progress: 12, score: 7 },
									waiting:
										n === 4 ? { progress: 9, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' } : null
								})
							])
						)
					}),
					...o
				})
			)!;
		const fold = (r: ReturnType<typeof many>) =>
			r.items.find((x) => x.type === 'fold') as { tag: string; word: string; ink: boolean };
		// S2 open: S1 and S2 drawn, S3 – S5 folded. A failed send in S4 inks it.
		expect(fold(many({}))).toMatchObject({ tag: 'S3 – S5', word: 'A SEND FAILED', ink: true });
		expect(fold(many({ lost: lostOn(5) }))).toMatchObject({ word: 'NOT SAVED', ink: true });
		// Before a season not linked, too.
		const rows = numbers.map((n) => seasonRow(n, n === 3 ? { link: null } : {}));
		expect(fold(many({}, rows)).word).toBe('1 NOT LINKED');
		expect(fold(many({ lost: lostOn(5) }, rows)).word).toBe('NOT SAVED');
		// A season drawn as a line says it on the line, and the fold keeps its word.
		const drawn = many({ lost: lostOn(1) });
		expect(fold(drawn).word).toBe('A SEND FAILED');
		const drawnLines = drawn.items.flatMap((x) => (x.type === 'line' ? [x.line] : []));
		expect(drawnLines.map((l) => [l.key, l.lost])).toEqual([
			['s1', WORD],
			['s2', undefined]
		]);
		// DETAILS names the fold, as it does a failed send in it.
		expect(listsMarks(many({ lost: lostOn(5) }))).toEqual([
			{ tag: 'S3 – S5', text: 'S3 – S5 · NOT SAVED' }
		]);
	});

	it('DETAILS reads a line that says it as before: no mark, the same sent word', () => {
		const sent = show({
			tracking: tracking([], {
				openSeason: 1,
				seasons: [1, 2].map((s) =>
					seasonTrack(s, [
						fact('anilist', {
							state: { status: 'reading', progress: 8, score: 8 },
							sentAt: NOW - 12 * MIN
						})
					])
				)
			})
		});
		const lost = { ...sent, lost: lostOn(1, 2) };
		expect(
			lines(lost)
				.filter((l) => l.lost)
				.map((l) => l.key)
		).toEqual(['s1', 's2']);
		expect(listsMarks(listsRow(lost))).toEqual(listsMarks(listsRow(sent)));
		expect(listsMarks(listsRow(lost))).toEqual([]);
		expect(sentWord(listsRow(lost))).toBe(sentWord(listsRow(sent)));
		expect(sentWord(listsRow(lost))).not.toBe('');
	});
});

describe('cells, in the design’s order', () => {
	it('TRY AGAIN, SIGN IN →, FIND or CHANGE, PASTE A LINK, EDIT', () => {
		const [l] = lines(
			input({
				link: linked({ wrongKind: true }),
				tracking: tracking([
					fact('anilist', {
						waiting: { progress: 3, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' }
					}),
					fact('mal', { signedIn: false })
				])
			})
		);
		// The wrong kind sends nothing, so it is flagged rather than retried.
		expect(labels(l.cells)).toEqual(['CHANGE', 'EDIT']);
	});
});

describe('entryStates', () => {
	it('MAL alone (AniList not asked yet) leads with its name', () => {
		expect(
			entryStates(
				[
					fact('anilist', { linked: false }),
					fact('mal', { state: { status: 'reading', progress: 3, score: null } })
				],
				{
					kind: 'manga',
					offline: false,
					now: NOW,
					full: true
				}
			)
		).toEqual([
			{ l: 'MAL · READING · CH. 3', r: 'SHOWN · ANILIST HAS NOTHING', quiet: false, alert: false }
		]);
	});

	it('a season in two parts: PART 2 leads, part 1’s word on the right, the send under it', () => {
		expect(
			entryStates(
				[
					{
						...fact('anilist', {
							state: { status: 'reading', progress: 3, score: null },
							sentAt: NOW - 12 * MIN
						}),
						of: 11
					},
					{
						...fact('mal', {
							signedIn: false,
							state: { status: 'reading', progress: 6, score: null }
						}),
						of: 11
					}
				],
				{
					kind: 'anime',
					offline: false,
					now: NOW,
					full: true,
					lead: 'PART 2 · ',
					other: 'PART 1 COMPLETED'
				}
			)
		).toEqual([
			{ l: 'PART 2 · WATCHING · EP. 3 OF 11', r: 'PART 1 COMPLETED', quiet: false, alert: false },
			{ l: 'ANILIST · SENT 12 MIN AGO', r: '', quiet: true, alert: false },
			{ l: 'MAL AT EP. 6', r: 'NOT SIGNED IN · NOTHING SENT', quiet: true, alert: false }
		]);
	});
});

describe('AniList signed out, MAL signed in: MAL’s word leads', () => {
	const watching = { status: 'reading' as const, progress: 8, score: null };
	const done = { status: 'completed' as const, progress: 12, score: null };
	const anilistOut = (o: Partial<TrackFacts> = {}) => fact('anilist', { signedIn: false, ...o });
	const malIn = (state: TrackFacts['state']) => fact('mal', { state, sentAt: NOW - MIN });

	it('an anime season not being watched draws MAL’s word, and SIGN IN → is among its cells', () => {
		const numbers = [1, 2];
		const row = listsRow(
			input({
				kind: 'anime',
				link: linked({ kind: 'anime', format: 'TV' }),
				seasons: numbers.map((s) => seasonRow(s)),
				tracking: tracking([], {
					openSeason: 2,
					seasons: numbers.map((s) => seasonTrack(s, [anilistOut(), malIn(watching)]))
				})
			})
		)!;
		const s1 = row.items.flatMap((x) =>
			x.type === 'line' && x.line.tag === 'S1' ? [x.line] : []
		)[0];
		expect(s1.on).toBe(false);
		expect(s1.states[0]).toEqual({
			l: 'MAL · WATCHING · EP. 8 OF 12',
			r: '',
			quiet: false,
			alert: false
		});
		expect(labels(s1.cells)).toContain('SIGN IN →');
	});

	it('on a comic MAL’s state and SENT lead, and AniList’s NOT SIGNED IN is the quiet line', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([anilistOut(), malIn({ status: 'reading', progress: 198, score: null })])
			})
		);
		expect(l.states).toEqual([
			{ l: 'MAL · READING · CH. 198', r: 'SENT 1 MIN AGO', quiet: false, alert: false },
			{ l: 'ANILIST', r: 'NOT SIGNED IN · NOTHING SENT', quiet: true, alert: false }
		]);
		expect(labels(l.cells)).toEqual(['SIGN IN →', 'EDIT']);
	});

	it('a fold and the sheet’s STATUS say MAL’s word over a stale signed-out AniList', () => {
		const stale = anilistOut({ state: watching });
		const facts = [stale, malIn(done)];
		expect(mainList(facts)?.service).toBe('mal');
		expect(listState(facts)?.status).toBe('completed');
		const numbers = [1, 2, 3, 4];
		const row = listsRow(
			input({
				kind: 'anime',
				link: linked({ kind: 'anime', format: 'TV' }),
				seasons: numbers.map((s) => seasonRow(s)),
				tracking: tracking([], {
					openSeason: 4,
					seasons: numbers.map((s) => seasonTrack(s, facts))
				})
			})
		)!;
		expect(row.items[0]).toMatchObject({ type: 'fold', word: 'COMPLETED' });
	});

	it('AniList is main when it is signed in, and when neither is', () => {
		expect(mainList([fact('anilist'), fact('mal')])?.service).toBe('anilist');
		expect(mainList([anilistOut(), fact('mal', { signedIn: false })])?.service).toBe('anilist');
		expect(mainList([fact('anilist', { linked: false }), fact('mal')])?.service).toBe('mal');
		expect(mainList([fact('anilist', { linked: false })])).toBeNull();
	});
});

describe('TRY AGAIN beside an expired sign-in', () => {
	it('offers both when one list’s sign-in expired and another’s send did not answer', () => {
		const [l] = lines(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', {
						state: { status: 'reading', progress: 3, score: null },
						waiting: { progress: 3, failedAt: NOW, error: 'ANILIST SIGN-IN EXPIRED' }
					}),
					fact('mal', {
						state: { status: 'reading', progress: 2, score: null },
						waiting: { progress: 3, failedAt: NOW, error: 'MAL DID NOT ANSWER' }
					})
				])
			})
		);
		expect(labels(l.cells)).toEqual(['TRY AGAIN', 'SIGN IN →', 'EDIT']);
	});
});

/*
 * DETAILS' folded line (doc/SERIES.md "DETAILS"): its
 * marks come from LISTS' own lines and SOURCE's trouble, so they are read off
 * `listsRow`'s real output here, not off hand-made lines.
 */
describe('DETAILS: the marks LISTS carries', () => {
	const reading = { status: 'reading' as const, progress: 214, score: 9 };
	const failedAt = Date.UTC(2026, 10, 4, 9, 14);

	it('a quiet comic has none, and says what was sent in its own unit', () => {
		const row = listsRow(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', { state: reading, sentAt: NOW - 12 * MIN }),
					fact('mal', { state: reading, sentAt: NOW - 12 * MIN })
				])
			})
		);
		expect(listsMarks(row)).toEqual([]);
		expect(sentWord(row)).toBe('SENT CH. 214');
	});

	it('AniList’s failed send is ANILIST’s mark; MAL’s alone names MAL', () => {
		const anilist = listsRow(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', {
						state: reading,
						waiting: { progress: 215, failedAt, error: 'ANILIST DID NOT ANSWER' }
					}),
					fact('mal', { state: { ...reading, progress: 215 }, sentAt: failedAt })
				])
			})
		);
		expect(listsMarks(anilist)).toEqual([{ tag: 'ANILIST', text: 'ANILIST · CH. 215 NOT SENT' }]);
		// The failed list sent nothing: no SENT word comes from its line.
		expect(sentWord(anilist)).toBe('');
		const mal = listsRow(
			input({
				link: linked(),
				tracking: tracking([
					fact('anilist', { state: reading, sentAt: NOW - 12 * MIN }),
					fact('mal', {
						state: { ...reading, progress: 213 },
						waiting: { progress: 214, failedAt, error: 'MAL DID NOT ANSWER' }
					})
				])
			})
		);
		expect(listsMarks(mal)).toEqual([{ tag: 'MAL', text: 'MAL · CH. 214 NOT SENT' }]);
		expect(sentWord(mal)).toBe('SENT CH. 214');
	});

	it('not linked, with FIND, is a mark; hidden (PASTE alone) and Ranobe’s own are not', () => {
		expect(listsMarks(listsRow(input({ link: unlinked() })))).toEqual([
			{ tag: 'ANILIST', text: 'ANILIST NOT LINKED · NOTHING IS SENT' }
		]);
		expect(listsMarks(listsRow(input({ link: unlinked({ hidden: true }) })))).toEqual([]);
		const notOnRanobe = listsRow(
			input({
				link: linked(),
				tracking: tracking([fact('anilist', { state: reading, sentAt: NOW - 12 * MIN })]),
				ranobe: ranobe({ link: null }, { linked: false })
			})
		);
		expect(listsMarks(notOnRanobe)).toEqual([]);
		const hiddenRanobe = listsRow(
			input({
				link: linked(),
				tracking: tracking([fact('anilist', { state: reading, sentAt: NOW - 12 * MIN })]),
				ranobe: ranobe({ link: null, hidden: true }, { linked: false, hidden: true })
			})
		);
		expect(listsMarks(hiddenRanobe)).toEqual([]);
	});

	it('Ranobe’s failed send is RNB’s mark', () => {
		const row = listsRow(
			input({
				link: linked(),
				tracking: tracking([fact('anilist')]),
				ranobe: ranobe(
					{},
					{ failed: { unit: 'w:chapter:215', error: 'RANOBE REFUSED IT', at: NOW } }
				)
			})
		);
		expect(listsMarks(row)).toEqual([{ tag: 'RNB', text: 'RNB · CH. 215 NOT SENT' }]);
	});

	it('a fold of seasons in ink is a mark, by its tag; one that is only LINKED is not', () => {
		const numbers = [1, 2, 3, 4, 5];
		const show = (unlinkedSeason: number | null) =>
			listsRow(
				input({
					kind: 'anime',
					link: linked({ kind: 'anime', format: 'TV' }),
					seasons: numbers.map((n) => seasonRow(n, n === unlinkedSeason ? { link: null } : {})),
					tracking: tracking([], {
						openSeason: 1,
						seasons: numbers.map((n) => seasonTrack(n, [fact('anilist')]))
					})
				})
			);
		const folds = (r: ReturnType<typeof show>) => (r?.items ?? []).filter((i) => i.type === 'fold');
		expect(folds(show(null)).length).toBeGreaterThan(0);
		expect(listsMarks(show(null))).toEqual([]);
		const marks = listsMarks(show(5));
		expect(marks).toHaveLength(1);
		expect(marks[0].text).toMatch(/^S\d( – S\d)? · 1 NOT LINKED$/);
	});

	it('nothing to list is nothing to mark', () => {
		expect(listsMarks(null)).toEqual([]);
		expect(sentWord(null)).toBe('');
	});

	/*
	 * Ranobe's SENT, state by state: a novel's line, first, and an anime's,
	 * under its seasons. Beside each, AniList's lines sent nothing, so no
	 * other line answers first.
	 */
	const VOL5 = {
		status: 'reading',
		progress: { type: 'volume', number: '5', of: 6 },
		rating: 8,
		favourite: false
	};
	const EP8 = { ...VOL5, progress: { type: 'episode', number: '8', of: 24 } };
	type RanobeIn = Partial<RanobeSeries['facts']>;
	type Around = { offline?: boolean; neverTracked?: boolean; series?: Partial<RanobeSeries> };
	const novelWith = (facts: RanobeIn = {}, o: Around = {}) =>
		input({
			kind: 'novel',
			link: linked({ malId: null, anilistId: 108428, format: 'NOVEL', kind: 'novel' }),
			tracking: tracking([fact('anilist')], {
				catalogueTracks: false,
				neverTracked: !!o.neverTracked
			}),
			ranobe: ranobe(o.series, { comic: false, counted: false, remote: VOL5, ...facts }),
			offline: !!o.offline,
			neverTracked: !!o.neverTracked
		});
	const animeWith = (facts: RanobeIn = {}, o: Around = {}) =>
		input({
			kind: 'anime',
			link: linked({ kind: 'anime', format: 'TV' }),
			seasons: [seasonRow(1), seasonRow(2)],
			tracking: tracking([], {
				openSeason: 1,
				neverTracked: !!o.neverTracked,
				seasons: [seasonTrack(1, [fact('anilist')]), seasonTrack(2, [fact('anilist')])]
			}),
			ranobe: ranobe(o.series, { anime: true, comic: true, counted: true, remote: EP8, ...facts }),
			offline: !!o.offline,
			neverTracked: !!o.neverTracked
		});
	const failedAtUnit = (unit: string) => ({ unit, error: 'RANOBE DID NOT ANSWER', at: NOW });
	/** Every state of Ranobe's line, each with what the base's DETAILS said of it. */
	const RANOBE_STATES: [string, ListsInput, string][] = [
		['novel, sent 12 min ago', novelWith(), 'SENT VOL. 5'],
		['novel, sent just now', novelWith({ sentAt: NOW }), 'SENT VOL. 5'],
		[
			'novel, sent, half a volume read',
			novelWith({ half: { unit: 'e1:volume:6', read: 6, of: 9 } }),
			'SENT VOL. 5'
		],
		['novel, offline', novelWith({}, { offline: true }), ''],
		['novel, a failed send', novelWith({ failed: failedAtUnit('e1:volume:6') }), ''],
		[
			'novel, a failed send, offline',
			novelWith({ failed: failedAtUnit('e1:volume:6') }, { offline: true }),
			''
		],
		['novel, NEVER TRACKED', novelWith({}, { neverTracked: true }), ''],
		['novel, hidden', novelWith({ hidden: true }, { series: { hidden: true } }), ''],
		['novel, not on Ranobe', novelWith({ linked: false }, { series: { link: null } }), ''],
		[
			'novel, suggested',
			novelWith({ linked: false, suggested: true }, { series: { link: null } }),
			''
		],
		['novel, nothing sent yet, on Ranobe’s library', novelWith({ sentAt: null }), ''],
		[
			'novel, nothing sent yet, added on the first read',
			novelWith({ sentAt: null, remote: null }),
			''
		],
		['novel, sent, no progress named', novelWith({ remote: { ...VOL5, progress: null } }), ''],
		['novel, no edition', novelWith({ edition: false }), ''],
		['anime, sent 12 min ago', animeWith(), 'SENT EP. 8'],
		['anime, sent just now', animeWith({ sentAt: NOW }), 'SENT EP. 8'],
		['anime, offline', animeWith({}, { offline: true }), ''],
		['anime, a failed send', animeWith({ failed: failedAtUnit('w:episode:9') }), ''],
		[
			'anime, a failed send, offline',
			animeWith({ failed: failedAtUnit('w:episode:9') }, { offline: true }),
			''
		],
		['anime, NEVER TRACKED', animeWith({}, { neverTracked: true }), ''],
		['anime, hidden', animeWith({ hidden: true }, { series: { hidden: true } }), ''],
		['anime, not on Ranobe', animeWith({ linked: false }, { series: { link: null } }), ''],
		['anime, nothing sent yet', animeWith({ sentAt: null }), ''],
		['anime, sent, no progress named', animeWith({ remote: { ...EP8, progress: null } }), ''],
		['anime, no count', animeWith({ counted: false }), '']
	];

	it('Ranobe’s SENT, state by state, says what the line says was sent', () => {
		expect(RANOBE_STATES.map(([state, i]) => [state, sentWord(listsRow(i))])).toEqual(
			RANOBE_STATES.map(([state, , said]) => [state, said])
		);
		// AniList beside it sent nothing: no other line answered.
		for (const [, i] of RANOBE_STATES)
			expect(lines(i).filter((l) => l.key !== 'ranobe' && l.sent)).toEqual([]);
	});

	it('Ranobe’s line carries what it says was sent, as a fact, but on a NEVER TRACKED series', () => {
		const sentOf = (i: ListsInput) => lines(i).find((l) => l.key === 'ranobe')?.sent;
		expect(RANOBE_STATES.map(([state, i]) => [state, sentOf(i)])).toEqual(
			RANOBE_STATES.map(([state, , said]) => [state, said ? said.replace(/^SENT /, '') : undefined])
		);
	});

	it('says the unit as Ranobe names it, where the words could not: its own type, a lettered number', () => {
		const at = (progress: { type: string; number: string; of: number | null }) =>
			novelWith({ remote: { ...VOL5, progress } });
		const part = at({ type: 'part', number: '3', of: null });
		expect(lines(part)[0].states[0]).toMatchObject({
			l: 'READING · PART 3 · 8',
			r: 'SENT 12 MIN AGO'
		});
		expect(sentWord(listsRow(part))).toBe('SENT PART 3');
		expect(sentWord(listsRow(at({ type: 'chapter', number: '12a', of: null })))).toBe(
			'SENT CH. 12a'
		);
	});
});

describe('DETAILS: the folded line', () => {
	const names = ['DOWNLOAD', 'DIRECTION', 'OCR', 'LISTS', 'COVER', 'SOURCE', 'TAGS', 'FILE'];

	it('quiet: the quiet words in text-2, the names under them, no bar', () => {
		expect(
			detailsLine({ names, marks: [], quiet: ['FOLLOWING', 'SENT CH. 186'], running: null })
		).toEqual({ state: 'FOLLOWING · SENT CH. 186', ink: false, names, bar: null });
		// Nothing quiet to say: the names alone.
		expect(detailsLine({ names, marks: [], quiet: ['', ''], running: null }).state).toBe('');
	});

	it('one mark: its words in ink; two or more: a count and who, each tag once', () => {
		const mal = { tag: 'MAL', text: 'MAL · CH. 186 NOT SENT' };
		const src = { tag: 'MANGADEX', text: 'MANGADEX · NOT ANSWERED SINCE SUNDAY' };
		expect(detailsLine({ names, marks: [mal], quiet: ['FOLLOWING'], running: null })).toMatchObject(
			{ state: 'MAL · CH. 186 NOT SENT', ink: true }
		);
		expect(
			detailsLine({ names, marks: [mal, src], quiet: ['FOLLOWING'], running: null })
		).toMatchObject({ state: '2 TO LOOK AT · MAL · MANGADEX', ink: true });
		expect(
			detailsLine({
				names,
				marks: [mal, { tag: 'MAL', text: 'MAL · EP. 3 NOT SENT' }, src],
				quiet: [],
				running: null
			}).state
		).toBe('3 TO LOOK AT · MAL · MANGADEX');
	});

	it('running work takes the first quiet word and fills the bar, clamped; a mark keeps the bar', () => {
		const running = { word: 'EP. 9 DOWNLOADING', fraction: 0.62 };
		expect(detailsLine({ names, marks: [], quiet: ['FOLLOWING', 'SENT EP. 6'], running })).toEqual({
			state: 'EP. 9 DOWNLOADING · SENT EP. 6',
			ink: false,
			names,
			bar: 0.62
		});
		expect(
			detailsLine({ names, marks: [], quiet: [], running: { word: 'X', fraction: 1.4 } }).bar
		).toBe(1);
		expect(
			detailsLine({ names, marks: [], quiet: [], running: { word: 'X', fraction: -1 } }).bar
		).toBe(0);
		expect(
			detailsLine({
				names,
				marks: [{ tag: 'MAL', text: 'MAL · CH. 1 NOT SENT' }],
				quiet: [],
				running
			}).bar
		).toBe(0.62);
	});

	it('SOURCE’s trouble is a mark named by its source; no trouble, or not eligible, none', () => {
		expect(
			sourceMark({ eligible: true, source: 'MangaDex', trouble: 'NOT ANSWERED SINCE SUNDAY' })
		).toEqual([{ tag: 'MANGADEX', text: 'MANGADEX · NOT ANSWERED SINCE SUNDAY' }]);
		expect(sourceMark({ eligible: true, source: 'MangaDex', trouble: null })).toEqual([]);
		expect(sourceMark({ eligible: false, source: 'MangaDex', trouble: 'X' })).toEqual([]);
		expect(sourceMark(null)).toEqual([]);
	});

	it('the names: all of them, in their order', () => {
		expect(namesLine(names)).toBe(names.join(' · '));
		expect(namesLine([])).toBe('');
	});

	it('is remembered under one key for the device; anything but "1" is closed, the default', () => {
		expect(DETAILS_KEY).toBe('tsundoku:series-details');
		for (const [stored, open] of [
			[null, false],
			[undefined, false],
			['', false],
			['0', false],
			['true', false],
			['1', true]
		] as const)
			expect(detailsOpen(stored)).toBe(open);
	});
});

describe('a comic’s line says where its entry comes from, and its year', () => {
	it('names every country AniList gives a comic, and nothing else', () => {
		// The whole domain: AniList's countryOfOrigin for MANGA is JP, KR, CN or TW.
		expect(
			[null, '', 'JP', 'KR', 'CN', 'TW', 'HK', 'kr'].map((c) => entryWords('MANGA', c))
		).toEqual(['MANGA', 'MANGA', 'MANGA', 'MANHWA', 'MANHUA', 'MANHUA', 'MANGA', 'MANGA']);
		// Only the comic's format takes a country: a one-shot, a novel, a TV entry keep their own word.
		expect(entryWords('ONE_SHOT', 'KR')).toBe('ONE SHOT');
		expect(entryWords('NOVEL', 'KR')).toBe('NOVEL');
		expect(entryWords('TV', 'JP')).toBe('TV');
		expect(entryWords(null, 'KR')).toBe('');
	});

	it('draws MANHWA · 2020 for a KR comic with its year, and today’s MANGA before the pass asks', () => {
		const meta = (o: Partial<NonNullable<LinkState['linked']>>) =>
			lines(input({ link: linked(o), tracking: tracking([fact('anilist'), fact('mal')]) }))[0].meta;
		expect(meta({ country: 'KR', year: 2020 })).toBe('MANHWA · 2020 · MAL 132214');
		expect(meta({ country: 'CN', year: 2019 })).toBe('MANHUA · 2019 · MAL 132214');
		expect(meta({ country: 'JP', year: null })).toBe('MANGA · MAL 132214');
		// A link from before migration 70: neither column, and never `MANGA · null`.
		expect(meta({ country: null, year: null })).toBe('MANGA · MAL 132214');
		expect(meta({ country: '', year: null })).toBe('MANGA · MAL 132214');
	});
});

describe('a NEVER TRACKED source', () => {
	const why = { l: NEVER_TRACKED_WHY, r: '', quiet: true, alert: false };

	it('says why on a linked comic’s line, and offers no send: no EDIT, no TRY AGAIN', () => {
		const row = listsRow(
			input({
				neverTracked: true,
				link: linked(),
				tracking: tracking(
					[
						fact('anilist', {
							state: { status: 'reading', progress: 214, score: 9 },
							waiting: { progress: 215, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' }
						}),
						fact('mal', { linked: false })
					],
					{ neverTracked: true }
				)
			})
		)!;
		const [l] = lines(
			input({
				neverTracked: true,
				link: linked(),
				tracking: tracking(
					[
						fact('anilist', {
							state: { status: 'reading', progress: 214, score: 9 },
							waiting: { progress: 215, failedAt: NOW, error: 'ANILIST DID NOT ANSWER' }
						}),
						fact('mal', { linked: false })
					],
					{ neverTracked: true }
				)
			})
		);
		// One line, the reason: not what was sent, not what failed, not MAL's quiet line.
		expect(l.states).toEqual([why]);
		expect(l.cells).toEqual([]);
		expect(row.note).toBe('NOTHING SENT · NEVER TRACKED');
	});

	it('says it on every season’s line of an anime, and on Ranobe’s', () => {
		const input2 = input({
			kind: 'anime',
			neverTracked: true,
			link: linked({ kind: 'anime', format: 'TV' }),
			seasons: [seasonRow(1), seasonRow(2)],
			tracking: tracking([], {
				neverTracked: true,
				openSeason: 1,
				seasons: [seasonTrack(1, [fact('anilist')]), seasonTrack(2, [fact('anilist')])]
			}),
			ranobe: ranobe()
		});
		const rows = lines(input2);
		expect(rows.map((l) => l.tag)).toEqual(['S1', 'S2', 'RNB']);
		for (const l of rows) {
			expect(l.states).toEqual([why]);
			expect(l.cells).toEqual([]);
		}
	});

	it('still says it on a line nothing is linked to, and keeps FIND: a search is not a send', () => {
		const [l] = lines(
			input({
				neverTracked: true,
				link: unlinked(),
				tracking: tracking([], { neverTracked: true })
			})
		);
		expect(l.states).toEqual([why]);
		expect(labels(l.cells)).toEqual(['FIND', 'PASTE A LINK']);
	});
});

// ---- a film's and a show's TMDB line ------------------------

function tmdb(o: Partial<TmdbLinkState> = {}): TmdbLinkState {
	return {
		configured: true,
		linked: null,
		decision: null,
		candidates: 0,
		searched: false,
		queued: false,
		hidden: false,
		source: 'MOVIES MOD',
		...o
	};
}

describe('the TMDB line', () => {
	it('says “Not looked up” with no key, and SET UP → in ink, not the accent', () => {
		const [l] = lines(input({ kind: 'movie', tmdb: tmdb({ configured: false }) }));
		expect(l).toMatchObject({
			tag: 'TMDB',
			title: 'Not looked up',
			muted: true,
			meta: 'NO TMDB KEY · TITLE AND COVER FROM MOVIES MOD'
		});
		expect(l.cells).toEqual([
			{
				key: 'setup',
				label: 'SET UP →',
				accent: false,
				dim: false,
				href: '/settings?section=catalogues#tmdb'
			}
		]);
	});

	it('never draws an AniList line for a film: TMDB’s, then the LIST line', () => {
		expect(
			lines(input({ kind: 'movie', tmdb: tmdb({ configured: false }) })).map((l) => l.tag)
		).toEqual(['TMDB', 'LIST']);
	});

	it('draws a linked film and a linked show the design’s way, with CHANGE', () => {
		const film = lines(
			input({
				kind: 'movie',
				tmdb: tmdb({
					linked: {
						tmdbId: 9,
						media: 'movie',
						title: 'Yoru no Kanata',
						year: 2019,
						via: 'exact',
						runtime: 112,
						seasons: null,
						collection: null
					}
				})
			})
		)[0];
		expect(film).toMatchObject({
			title: 'Yoru no Kanata',
			muted: false,
			meta: 'FILM · 2019 · 1 H 52'
		});
		expect(labels(film.cells)).toEqual(['CHANGE']);
		const show = lines(
			input({
				kind: 'show',
				tmdb: tmdb({
					linked: {
						tmdbId: 10,
						media: 'tv',
						title: 'Kamen no Shita',
						year: 2024,
						via: 'review',
						runtime: null,
						seasons: 3,
						collection: null
					}
				})
			})
		)[0];
		expect(show.meta).toBe('SHOW · 2024 · 3 SEASONS ON TMDB');
	});

	it('not linked, says what the search did and offers FIND, or PASTE alone when hidden', () => {
		const found = lines(input({ kind: 'movie', tmdb: tmdb({ searched: true, candidates: 2 }) }))[0];
		expect(found.meta).toBe('2 FOUND ON TMDB · NOT FOR CERTAIN');
		expect(labels(found.cells)).toEqual(['FIND', 'PASTE A LINK']);
		expect(found.cells[0].href).toBe('/links?series=7');
		const hidden = lines(input({ kind: 'movie', tmdb: tmdb({ hidden: true }) }))[0];
		expect(hidden.meta).toBe('HIDDEN SERIES ARE NEVER SEARCHED');
		expect(labels(hidden.cells)).toEqual(['PASTE A LINK']);
	});
});

describe('the LIST line', () => {
	it('keeps a film’s watch in HISTORY while no tracker takes it, with SET UP →', () => {
		const ls = lines(
			input({ kind: 'movie', tmdb: tmdb({ configured: false }), watch: 'WATCHED 12 NOV' })
		);
		expect(ls.map((l) => l.tag)).toEqual(['TMDB', 'LIST']);
		expect(ls[1]).toMatchObject({
			title: 'Kept in HISTORY',
			muted: true,
			meta: 'NO TRACKER SIGNED IN · WATCHED 12 NOV'
		});
		expect(labels(ls[1].cells)).toEqual(['SET UP →']);
		expect(ls[1].cells[0].accent).toBe(false);
	});
});
