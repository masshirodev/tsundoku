import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	SIGN_IN_ELSEWHERE,
	ago,
	agoLine,
	chapterReached,
	clientIdFor,
	trackerAppsFrom,
	progressToSend,
	statusFrom,
	statusTo,
	unconfiguredDetail,
	unregisteredLine
} from '$lib/library/tracking';
import {
	partOf,
	partsLabel,
	partsOf,
	seasonPlan,
	seasonSearchTitle,
	seasonsOf,
	watchedReached
} from '$lib/library/anime';

describe('status', () => {
	it('reads each catalogue’s word as tsundoku’s, and back', () => {
		expect(statusFrom('anilist', 'CURRENT')).toBe('reading');
		expect(statusFrom('anilist', 'REPEATING')).toBe('reading');
		expect(statusFrom('anilist', 'PAUSED')).toBe('on_hold');
		expect(statusFrom('mal', 'plan_to_read')).toBe('planning');
		// MAL's anime list says the same statuses in its own words.
		expect(statusFrom('mal', 'watching')).toBe('reading');
		expect(statusFrom('mal', 'plan_to_watch')).toBe('planning');
		expect(statusFrom('mal', null)).toBeNull();
		expect(statusTo('anilist', 'on_hold')).toBe('PAUSED');
		expect(statusTo('mal', 'planning')).toBe('plan_to_read');
	});

	it('writes an anime to MAL in its anime list’s words', () => {
		expect(statusTo('mal', 'reading', 'anime')).toBe('watching');
		expect(statusTo('mal', 'planning', 'anime')).toBe('plan_to_watch');
		// Everything else is the same word on both lists.
		expect(statusTo('mal', 'on_hold', 'anime')).toBe('on_hold');
		expect(statusTo('mal', 'completed', 'anime')).toBe('completed');
		expect(statusTo('mal', 'dropped', 'anime')).toBe('dropped');
		// AniList's words do not differ by kind, and a manga keeps its own.
		expect(statusTo('anilist', 'reading', 'anime')).toBe('CURRENT');
		expect(statusTo('mal', 'reading', 'manga')).toBe('reading');
		expect(statusTo('mal', 'reading', 'novel')).toBe('reading');
	});
});

describe('progress', () => {
	it('is the highest chapter read, extras rounded down', () => {
		expect(chapterReached([{ position: 3 }, { position: 12.5 }, { position: 7 }])).toBe(12);
		expect(chapterReached([])).toBe(0);
	});

	it('is sent only forward: never a chapter the list has passed, nor one already waiting', () => {
		expect(
			progressToSend({ reached: 188, remote: { progress: 187, status: 'reading' }, waiting: null })
		).toEqual({
			progress: 188,
			status: null
		});
		expect(
			progressToSend({ reached: 180, remote: { progress: 187, status: 'reading' }, waiting: null })
		).toBeNull();
		expect(progressToSend({ reached: 188, remote: null, waiting: 188 })).toBeNull();
		expect(progressToSend({ reached: 0, remote: null, waiting: null })).toBeNull();
	});

	it('starts a series READING when it isn’t on the list, or only planned; any other status is the user’s', () => {
		expect(progressToSend({ reached: 3, remote: null, waiting: null })?.status).toBe('reading');
		expect(
			progressToSend({ reached: 3, remote: { progress: 0, status: 'planning' }, waiting: null })
				?.status
		).toBe('reading');
		expect(
			progressToSend({ reached: 3, remote: { progress: 1, status: 'on_hold' }, waiting: null })
				?.status
		).toBeNull();
	});

	it('finishes the entry with its last counted episode, once', () => {
		// The season's last episode: the progress and COMPLETED in one send.
		expect(progressToSend({ reached: 12, remote: null, waiting: null, complete: true })).toEqual({
			progress: 12,
			status: 'completed'
		});
		// Already completed there: nothing to send, however many passes run.
		expect(
			progressToSend({
				reached: 12,
				remote: { progress: 12, status: 'completed' },
				waiting: null,
				complete: true
			})
		).toBeNull();
		// The list is ahead of us: the status alone, never a lower progress.
		expect(
			progressToSend({
				reached: 12,
				remote: { progress: 12, status: 'reading' },
				waiting: null,
				complete: true
			})
		).toEqual({ progress: null, status: 'completed' });
		// A part not yet finished keeps the ordinary rule.
		expect(progressToSend({ reached: 11, remote: null, waiting: null, complete: false })).toEqual({
			progress: 11,
			status: 'reading'
		});
		// ON HOLD and DROPPED are the user's, the last episode too: the progress
		// goes, the status stays -- and with the progress already there, nothing.
		for (const status of ['on_hold', 'dropped'] as const) {
			expect(
				progressToSend({
					reached: 12,
					remote: { progress: 8, status },
					waiting: null,
					complete: true
				})
			).toEqual({ progress: 12, status: null });
			expect(
				progressToSend({
					reached: 12,
					remote: { progress: 12, status },
					waiting: null,
					complete: true
				})
			).toBeNull();
		}
		// PLANNING is not one of them: the first episode already moved it to WATCHING.
		expect(
			progressToSend({
				reached: 12,
				remote: { progress: 0, status: 'planning' },
				waiting: null,
				complete: true
			})
		).toEqual({ progress: 12, status: 'completed' });
	});
});

describe('a season', () => {
	const ep = (season: number, number: number, readAt: number | null, note: '' | 'recap' = '') => ({
		id: number * 100 + season,
		number,
		label: `Episode ${number}`,
		readAt,
		lastPosition: null,
		lastOpenedAt: null,
		episode: { durationS: 1440, season, number, note, thumb: '', endingAt: null }
	});

	it('counts each season’s own episodes, and the furthest watched one', () => {
		const rows = [ep(1, 1, 1), ep(1, 2, 1), ep(2, 1, null), ep(2, 2, 1), ep(2, 3, null)];
		expect(seasonsOf(rows).map((s) => [s.season, s.from, s.to, s.aired, s.watched])).toEqual([
			[1, 1, 2, 2, 2],
			[2, 1, 3, 3, 1]
		]);
		expect(watchedReached(rows, { season: 1 })).toBe(2);
		expect(watchedReached(rows, { season: 2, from: 1, to: 1 })).toBe(0);
		expect(watchedReached(rows, { season: 2, from: 2, to: 3 })).toBe(2);
	});

	it('never sends a recap or a half number', () => {
		const rows = [ep(3, 14, 1), ep(3, 14.5, 1, 'recap'), ep(3, 15, 1)];
		expect(watchedReached(rows, { season: 3 })).toBe(15);
		expect(watchedReached([ep(3, 14.5, 1, 'recap')], { season: 3 })).toBe(0);
		// A recap with a whole number of its own is no episode a catalogue counts.
		expect(watchedReached([ep(3, 14, 1), ep(3, 15, 1, 'recap')], { season: 3 })).toBe(14);
	});

	it('splits a season into parts at the first entry’s count', () => {
		expect(
			partsOf(
				[
					{ part: 1, episodes: 12 },
					{ part: 2, episodes: 11 }
				],
				23
			)
		).toEqual([
			{ part: 1, from: 1, to: 12 },
			{ part: 2, from: 13, to: 23 }
		]);
		expect(partsOf([{ part: 1, episodes: 24 }], 24)).toEqual([{ part: 1, from: 1, to: 24 }]);
		// A later part alone (part 1 unlinked) has no recorded start: part
		// 1's count is what places it, and its own count cannot, because `of` is
		// only what the list holds -- 18 of a 23-episode season starts the guess
		// inside part 1. It gets the empty span and sends nothing.
		expect(partsOf([{ part: 2, episodes: 11 }], 23)).toEqual([{ part: 2, from: 24, to: 23 }]);
		expect(partsOf([{ part: 2, episodes: 11 }], 18)).toEqual([{ part: 2, from: 19, to: 18 }]);
		expect(partsOf([{ part: 2, episodes: null }], 23)).toEqual([{ part: 2, from: 24, to: 23 }]);
		// Nothing the season lists is part 2's, so EP. 8 is nobody's.
		expect(partOf(partsOf([{ part: 2, episodes: 11 }], 18), 8)).toBe(null);
		expect(
			partOf(
				partsOf(
					[
						{ part: 1, episodes: 12 },
						{ part: 2, episodes: 11 }
					],
					23
				),
				15
			)
		).toEqual({
			part: 2,
			number: 3
		});
	});

	it('folds round the season being watched, and never a fold of one', () => {
		expect(seasonPlan([1, 2, 3], 2, false)).toEqual([
			{ type: 'line', season: 1 },
			{ type: 'line', season: 2 },
			{ type: 'line', season: 3 }
		]);
		expect(seasonPlan([1, 2, 3, 4], 3, false)).toEqual([
			{ type: 'fold', above: true, seasons: [1, 2] },
			{ type: 'line', season: 3 },
			{ type: 'line', season: 4 }
		]);
		expect(seasonPlan([1, 2, 3, 4], 1, false)).toEqual([
			{ type: 'line', season: 1 },
			{ type: 'fold', above: false, seasons: [2, 3, 4] }
		]);
		expect(seasonPlan([1, 2, 3, 4], 2, true)).toEqual([
			{ type: 'toggle', seasons: [1, 2, 3, 4], expanded: true },
			{ type: 'line', season: 1 },
			{ type: 'line', season: 2 },
			{ type: 'line', season: 3 },
			{ type: 'line', season: 4 }
		]);
	});

	it('asks for a season’s own title, and says where an entry is', () => {
		expect(seasonSearchTitle('Sword Art Online', 1)).toBe('Sword Art Online');
		expect(seasonSearchTitle('Sword Art Online', 3)).toBe('Sword Art Online Season 3');
		expect(
			partsLabel(
				partsOf(
					[
						{ part: 1, episodes: 12 },
						{ part: 2, episodes: 11 }
					],
					23
				)
			)
		).toBe('PART 1 · EP. 1 – 12 · PART 2 · EP. 13 – 23');
		expect(partsLabel(partsOf([{ part: 1, episodes: 24 }], 24))).toBe('');
	});
});

describe('the TRACKING row’s clock', () => {
	const now = Date.UTC(2026, 8, 25, 14, 20);

	it('counts time as an amount, which each line says AGO around', () => {
		// Under a minute is no amount: each line says its own JUST NOW.
		expect(ago(now - 30_000, now)).toBeNull();
		expect(ago(now - 12 * 60_000, now)).toBe('12 MIN');
		expect(ago(now - 3 * 3600_000, now)).toBe('3 H');
		expect(ago(now - 3 * 24 * 3600_000, now)).toBe('3 D');
		expect(agoLine('BROWSED', now - 3 * 3600_000, now)).toBe('BROWSED 3 H AGO');
		expect(agoLine('CHECKED', now - 30_000, now)).toBe('CHECKED JUST NOW');
	});

	it('fills a server’s AGO lines once, in both languages', () => {
		const when = ago(now - 4 * 60_000, now)!;
		expect(m.opds_answered({ when })).toBe('ANSWERED 4 MIN AGO');
		expect(m.opds_last_answered({ when })).toBe('LAST ANSWERED 4 MIN AGO');
		expect(m.opds_away_detail_last({ host: 'NAS', when })).toContain(
			' · LAST ANSWERED 4 MIN AGO · '
		);
		overwriteGetLocale(() => 'pt-BR');
		try {
			expect(m.opds_answered({ when })).toBe('RESPONDEU HÁ 4 MIN');
			expect(m.opds_last_answered({ when })).toBe('RESPONDEU PELA ÚLTIMA VEZ HÁ 4 MIN');
			expect(m.opds_away_detail_last({ host: 'NAS', when })).toContain(
				' · RESPONDEU PELA ÚLTIMA VEZ HÁ 4 MIN · '
			);
			// Under a minute: a sentence of its own, with no HÁ.
			expect(m.opds_answered_now()).toBe('RESPONDEU AGORA MESMO');
			expect(m.opds_last_answered_now()).toBe('RESPONDEU PELA ÚLTIMA VEZ AGORA MESMO');
			expect(m.opds_away_detail_last_now({ host: 'NAS' })).not.toContain('HÁ');
		} finally {
			overwriteGetLocale(() => 'en');
		}
	});
});

describe('the trackers’ contract', () => {
	it('offers MAL for comics and anime, never a film or a show', async () => {
		const { trackersFor, TRACKERS } = await import('$lib/library/tracking');
		expect(trackersFor('movie')).toEqual(['trakt']);
		expect(trackersFor('show')).toEqual(['trakt']);
		expect(trackersFor('anime')).toEqual(['anilist', 'mal', 'trakt']);
		expect(trackersFor('manhwa')).toEqual(['anilist', 'mal']);
		expect(TRACKERS.mal.takesWords).toBe('COMICS AND ANIME · NEVER FILMS OR SHOWS');
	});
});

describe('a tracker with no app to sign in with', () => {
	it('points the self-hosted app at its environment, and says elsewhere where the sign-in is', () => {
		// Every edition, each line and the band's detail.
		expect(unregisteredLine('self')).toBe('THE APP ISN’T REGISTERED · SEE DOC/SECRETS.MD');
		expect(unconfiguredDetail('self')).toBe('ITS APP KEYS AREN’T IN .ENV · DOC/SECRETS.MD');
		for (const on of ['web', 'local'] as const) {
			expect(unregisteredLine(on)).toBe('SIGN-IN IS IN THE SELF-HOSTED APP');
			expect(unconfiguredDetail(on)).toBe(SIGN_IN_ELSEWHERE);
			// Nothing there names a file or a doc the reader can't open.
			expect(unregisteredLine(on)).not.toMatch(/\.ENV|SECRETS/);
			expect(unconfiguredDetail(on)).not.toMatch(/\.ENV|SECRETS/);
		}
	});
});

describe('the web build’s public tracker apps', () => {
	const env = {
		TSUNDOKU_ANILIST_CLIENT_ID: ' plant-al-public ',
		TSUNDOKU_MAL_CLIENT_ID: 'plant-mal-public',
		ANILIST_CLIENT_ID: 'plant-own-al'
	};

	it('are built into the web build only: the self-hosted one has none, whatever its environment', () => {
		expect(trackerAppsFrom(env, false)).toEqual({ anilist: '', mal: '' });
		expect(trackerAppsFrom(env, true)).toEqual({
			anilist: 'plant-al-public',
			mal: 'plant-mal-public'
		});
		expect(trackerAppsFrom({}, true)).toEqual({ anilist: '', mal: '' });
	});

	it('name an id for an origin: its own pair, else one for every origin, never another’s', () => {
		const both = 'https://tsundoku.lt=plant-al-lt http://localhost:42160=plant-al-local';
		expect(clientIdFor(both, 'https://tsundoku.lt')).toBe('plant-al-lt');
		expect(clientIdFor(both, 'http://localhost:42160')).toBe('plant-al-local');
		expect(clientIdFor(both, 'https://local.tsundoku.invalid')).toBe('');
		// A bare id is every origin's, and a pair still wins at its own.
		expect(clientIdFor('plant-any', 'https://local.tsundoku.invalid')).toBe('plant-any');
		expect(clientIdFor(`plant-any,${both}`, 'https://tsundoku.lt')).toBe('plant-al-lt');
		expect(clientIdFor(`${both} plant-any`, 'https://local.tsundoku.invalid')).toBe('plant-any');
		// An origin is compared as an origin: a trailing slash is the same one.
		expect(clientIdFor('https://tsundoku.lt/=plant-slash', 'https://tsundoku.lt')).toBe(
			'plant-slash'
		);
		// Not an address, or no id: nothing.
		expect(clientIdFor('not-an-origin=plant-x', 'https://tsundoku.lt')).toBe('');
		expect(clientIdFor('https://tsundoku.lt=', 'https://tsundoku.lt')).toBe('');
		expect(clientIdFor('', 'https://tsundoku.lt')).toBe('');
	});
});
