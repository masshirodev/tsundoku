import { describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '../src/lib/paraglide/runtime.js';
import { nearFrame } from '../src/routes/read/[entry]/seek-preview';
import { matchLang } from '../src/lib/library/streams';
import {
	spriteTile,
	cleanVolume,
	verticalFraction,
	KEY_STEP,
	bufferedTo,
	challengeScale,
	CHROME_MOVE_PX,
	cueAt,
	deviceLang,
	tracksOffered,
	clipAudio,
	hostLine,
	hostLineIn,
	clipReason,
	hlsConfig,
	STALL_S,
	hostReasons,
	hostShort,
	isTap,
	leftLabel,
	movedEnough,
	nextServer,
	keepServer,
	keptHeight,
	capIndex,
	keepPick,
	offerNextAt,
	openAt,
	parseVtt,
	pictureClick,
	placeLabel,
	playingLabel,
	streamCellName,
	preferredLang,
	startTracks,
	type TrackChoice,
	whatPlays,
	playsAs,
	burnOf,
	burnedSrc,
	cannotPlay,
	cannotLine,
	deviceDecodes,
	type ConvertedPicture,
	type Decodes,
	type FileHolds,
	type Plays,
	seekFor,
	stallStep,
	autoQualities,
	stallClock,
	stallElapsed,
	NO_STALL,
	type StallClock,
	type StallEvent,
	subtitlePx,
	TAP_SLOP_PX,
	SUB_STEPS,
	SUB_COLORS,
	SUB_BGS,
	SUB_OUTLINES,
	SUB_POSITIONS,
	TODAYS_LOOK,
	validLook,
	readLook,
	pressLook,
	stepLook,
	lookSummary,
	lookBackground,
	lookShadow,
	lineClear,
	sameLook,
	type SubLook
} from '$lib/library/player';

// The player's decisions (doc/ANIME.md, "The player").
describe('subtitles', () => {
	const vtt = [
		'WEBVTT',
		'',
		'1',
		'00:00:01.000 --> 00:00:03.000',
		"There's a town past <i>this</i> ridge",
		'',
		'00:02.500 --> 00:04.000 line:90%',
		'that neither of us &amp; has seen.'
	].join('\n');

	it('are WebVTT’s cues without their markup, overlapping ones together', () => {
		const cues = parseVtt(vtt);
		expect(cues).toEqual([
			{ start: 1, end: 3, text: "There's a town past this ridge" },
			{ start: 2.5, end: 4, text: 'that neither of us & has seen.' }
		]);
		expect(cueAt(cues, 0.5)).toBeNull();
		expect(cueAt(cues, 1.2)).toBe("There's a town past this ridge");
		expect(cueAt(cues, 2.7)).toBe("There's a town past this ridge\nthat neither of us & has seen.");
		expect(cueAt(cues, 4)).toBeNull();
	});
});

describe('an episode', () => {
	it('opens where it stopped, unless it counts as watched', () => {
		const e = { lastPosition: 568, readAt: null, durationS: 1440, endingAt: 1290 };
		expect(openAt(e)).toEqual({ at: 568, resumed: true });
		expect(openAt({ ...e, lastPosition: 1300 })).toEqual({ at: 0, resumed: false });
		expect(openAt({ ...e, readAt: 1 })).toEqual({ at: 0, resumed: false });
		expect(openAt({ ...e, lastPosition: 2 })).toEqual({ at: 0, resumed: false });
		// No timestamps: the last 3 %.
		expect(openAt({ ...e, endingAt: null, lastPosition: 1400 })).toEqual({ at: 0, resumed: false });
		expect(openAt({ ...e, durationS: null, lastPosition: 1400 })).toEqual({
			at: 1400,
			resumed: true
		});
	});

	it('offers the next from its ending, or 5 s before the end', () => {
		expect(offerNextAt(1440, 1290)).toBe(1290);
		expect(offerNextAt(1440, null)).toBe(1435);
		expect(offerNextAt(1440, 1500)).toBe(1435);
	});

	it('seeks 10 s a double-tap and 10 more each tap after', () => {
		expect([seekFor(2), seekFor(3), seekFor(5)]).toEqual([10, 20, 40]);
	});

	it('brings the controls back on a move, not on a jitter, and a click is not a drag', () => {
		const at = { x: 100, y: 100 };
		// The mouse resting on a desk: a pixel or two is not a move.
		expect(movedEnough(at, { x: 101, y: 102 })).toBe(false);
		expect(movedEnough(at, { x: 100 + CHROME_MOVE_PX, y: 100 })).toBe(true);
		expect(movedEnough(at, { x: 106, y: 108 })).toBe(false);
		expect(movedEnough(at, { x: 109, y: 109 })).toBe(true);
		expect(movedEnough(at, { x: 100, y: 100 })).toBe(false);
		// A press that wandered is a drag, and neither a tap nor a play/pause.
		expect(isTap(null, at)).toBe(true);
		expect(isTap(at, { x: 102, y: 101 })).toBe(true);
		expect(isTap(at, { x: 100, y: 100 + TAP_SLOP_PX + 1 })).toBe(false);
		// A mouse plays or pauses; a finger shows or hides the controls.
		expect([pictureClick('mouse'), pictureClick('touch')]).toEqual(['toggle', 'chrome']);
	});

	it('names its place and what’s playing', () => {
		expect(placeLabel({ number: 7, season: 2 }, 12, true)).toBe('S2 · EP. 7 OF 12');
		expect(placeLabel({ number: 7, season: null }, 24, false)).toBe('EP. 7 OF 24');
		expect(leftLabel(568, 1440)).toBe('−14:32');
		expect(
			playingLabel({ audio: 'JA', subtitles: 'EN', burnedIn: false, quality: '1080p', speed: 1 })
		).toBe('JA · EN SUBS · 1080P · 1×');
		expect(
			playingLabel({ audio: null, subtitles: null, burnedIn: true, quality: '720p', speed: 1.5 })
		).toBe('SUBS IN THE PICTURE · 720P · 1.5×');
	});

	it('names the phone’s stream cell with both values, whatever it draws', () => {
		expect(streamCellName({ subtitles: 'English', burnedIn: false, quality: '720P' })).toBe(
			'Playback settings, English subtitles, 720P'
		);
		expect(streamCellName({ subtitles: null, burnedIn: false, quality: '1080p' })).toBe(
			'Playback settings, subtitles off, 1080P'
		);
		expect(streamCellName({ subtitles: null, burnedIn: true, quality: '720P' })).toBe(
			'Playback settings, subtitles in the picture, 720P'
		);
		// Before a stream is chosen there is no quality to name.
		expect(streamCellName({ subtitles: null, burnedIn: false, quality: null })).toBe(
			'Playback settings, subtitles off'
		);
	});
});

describe('servers', () => {
	it('fail over in the source’s order, wrapping, never to one that failed this time', () => {
		expect(nextServer([1, 2, 3], 1, new Set([1]))).toBe(2);
		expect(nextServer([1, 2, 3], 2, new Set([1, 2]))).toBe(3);
		expect(nextServer([1, 2, 3], 3, new Set([3]))).toBe(1);
		expect(nextServer([1, 2, 3], 3, new Set([1, 2, 3]))).toBeNull();
	});

	it('move a stall to the next server first, then one quality down on this one', () => {
		const heights = [1080, 720, 360];
		// Another server left: the stall moves there, whatever the quality.
		expect(stallStep([1, 2], 1, new Set(), heights, 0)).toEqual({ server: 2 });
		// None left (KickAssAnime's one server): 1080p steps to 720p, then 360p.
		expect(stallStep([1], 1, new Set(), heights, 0)).toEqual({ quality: 1 });
		expect(stallStep([1], 1, new Set(), heights, 1)).toEqual({ quality: 2 });
		expect(stallStep([1, 2], 2, new Set([1]), heights, 0)).toEqual({ quality: 1 });
		// The lowest stalled too: nothing, and the list is asked for afresh.
		expect(stallStep([1], 1, new Set(), heights, 2)).toBeNull();
		expect(stallStep([1], 1, new Set(), [1080], 0)).toBeNull();
		// Never sideways: an equal height isn't lighter; an unnamed one steps to the next listed.
		expect(stallStep([1], 1, new Set(), [720, 720, 480], 0)).toEqual({ quality: 2 });
		expect(stallStep([1], 1, new Set(), [null, 480], 0)).toEqual({ quality: 1 });
		expect(stallStep([1], 1, new Set(), [720, null], 0)).toBeNull();
	});

	it('keep the quality a stall would drop', () => {
		const servers = [
			{ n: 1, heights: [1080, 720, 360] },
			{ n: 2, heights: [720, 360] },
			{ n: 3, heights: [1080, 720] },
			{ n: 4, heights: [] },
			{ n: 5, heights: [480] }
		];
		// The next server that has 1080 or better; a 720-only one is not a move.
		expect(keepServer([1, 2, 3], 1, new Set(), servers, 1080, null)?.n).toBe(3);
		expect(keepServer([1, 2], 1, new Set([1]), servers, 1080, null)).toBeNull();
		// It wraps in the source's order, as nextServer does, and never the current one.
		expect(keepServer([1, 2, 3], 3, new Set([3]), servers, 720, null)?.n).toBe(1);
		// A failed server is skipped even when it would keep the height.
		expect(keepServer([1, 2, 3], 1, new Set([3]), servers, 1080, null)).toBeNull();
		// Nothing resolved (no qualities) is not a move: it could be the lower one.
		expect(keepServer([1, 4], 1, new Set(), servers, 360, null)).toBeNull();
		// No height known at all is not a move either.
		expect(keepServer([1, 3], 1, new Set(), servers, null, null)).toBeNull();
		// The height is a cap, so what is really playing is what to keep: 1080
		// wanted on a source that tops out at 720 keeps 720, and the equal 720
		// server is a move where a 480 one is not.
		expect(keptHeight(1080, 720)).toBe(720);
		expect(keptHeight(1080, 1080)).toBe(1080);
		expect(keptHeight(720, 1080)).toBe(720);
		expect(keptHeight(1080, null)).toBe(1080);
		expect(keptHeight(null, 720)).toBe(720);
		expect(keptHeight(null, null)).toBeNull();
		expect(keepServer([1, 2], 1, new Set(), servers, keptHeight(1080, 720), null)?.n).toBe(2);
		expect(keepServer([1, 5], 1, new Set(), servers, keptHeight(1080, 720), null)).toBeNull();
		// With no cap the move plays the server's best, which is what keeps it.
		expect(keepServer([1, 3], 1, new Set(), servers, 1080, null)).toEqual({ n: 3, i: 0 });
	});

	it('move a stall only where the device’s cap keeps the height, as a start and a re-attach do', () => {
		const servers = [
			{ n: 1, heights: [720] },
			{ n: 2, heights: [1080, 480] },
			{ n: 3, heights: [1080, 720] }
		];
		// Capped at 720 (QUALITY 720P, or a phone on HIGHEST): [1080, 480] would
		// play 480 under the cap, so it is no move for a kept 720; it is never 1080.
		expect(keepServer([1, 2], 1, new Set(), servers, 720, 720)).toBeNull();
		// [1080, 720] is, and at 720, the quality the cap picks.
		expect(keepServer([1, 2, 3], 1, new Set(), servers, 720, 720)).toEqual({ n: 3, i: 1 });
		// With no cap, [1080, 480] keeps a 720 at its best, 1080.
		expect(keepServer([1, 2], 1, new Set(), servers, 720, null)).toEqual({ n: 2, i: 0 });
		// Below the cap (480 kept on a phone), [1080, 720] keeps it at 720, the cap's pick.
		expect(keepServer([1, 3], 1, new Set(), servers, 480, 720)).toEqual({ n: 3, i: 1 });
		// The same answer as the fresh re-attach gives for that list and cap.
		for (const cap of [null, 1080, 720, 480])
			for (const kept of [1080, 720, 480])
				for (const s of servers.slice(1))
					expect(keepServer([1, s.n], 1, new Set(), servers, kept, cap)).toEqual(
						keepPick([s], cap, kept)
					);
	});

	it('start a server under the device’s cap, and re-attach a kept height by the same rule', () => {
		// The cap: the first height at or below it, else the lowest; none is the best.
		expect(capIndex([1080, 720, 360], null)).toBe(0);
		expect(capIndex([1080, 720, 360], 720)).toBe(1);
		expect(capIndex([1080, 720, 360], 1080)).toBe(0);
		expect(capIndex([1080, 720, 360], 480)).toBe(2);
		expect(capIndex([1080, 720], 240)).toBe(1);
		expect(capIndex([null, 720], 1080)).toBe(1);
		// A device capped at 720 keeping 720 comes back at 720, not the server's top.
		expect(keepPick([{ n: 1, heights: [1080, 720] }], 720, 720)).toEqual({ n: 1, i: 1 });
		// No cap keeps what was playing at the best, which is at least it.
		expect(keepPick([{ n: 1, heights: [1080, 720] }], null, 1080)).toEqual({ n: 1, i: 0 });
		// A server whose capped pick is below the kept height is passed over.
		expect(
			keepPick(
				[
					{ n: 1, heights: [720, 480] },
					{ n: 2, heights: [1080, 720] }
				],
				null,
				1080
			)
		).toEqual({ n: 2, i: 0 });
		// Nothing keeps it: a lower list, an unsized one, an empty one.
		expect(keepPick([{ n: 1, heights: [720] }], null, 1080)).toBeNull();
		expect(keepPick([{ n: 1, heights: [null] }], null, 720)).toBeNull();
		expect(keepPick([{ n: 1, heights: [] }], null, 720)).toBeNull();
		expect(keepPick([], null, 720)).toBeNull();
		// The cap under the kept height keeps nothing: the cap is the device's rule.
		expect(keepPick([{ n: 1, heights: [1080, 720] }], 720, 1080)).toBeNull();
	});

	it('draw the challenge’s known range, never a fill toward an end', () => {
		expect(challengeScale(23)).toEqual({ at: 23 / 60, from: 20 / 60, to: 45 / 60 });
		expect(challengeScale(90).at).toBe(1);
	});
});

describe('settings across anime', () => {
	it('start from this series’ choice, then the last made anywhere, then the device’s language', () => {
		const offered = ['ZH', 'EN', 'ID'];
		expect(preferredLang(offered, ['ID', 'EN', 'EN'])).toBe('ID');
		expect(preferredLang(offered, [undefined, 'EN', 'ZH'])).toBe('EN');
		// A choice this source doesn't offer passes to the next.
		expect(preferredLang(offered, ['JA', undefined, 'EN'])).toBe('EN');
		// OFF is a choice.
		expect(preferredLang(offered, [undefined, null, 'EN'])).toBeNull();
		// None applies: the caller takes the source's first.
		expect(preferredLang(offered, [undefined, undefined, 'PT'])).toBeUndefined();
		expect(deviceLang('en-GB')).toBe('EN');
		expect(deviceLang(undefined)).toBeUndefined();
	});
});

describe('the buffer on the bar', () => {
	it('reaches the end of the range the playhead is in, not the last one', () => {
		const ranges: [number, number][] = [
			[0, 40],
			[600, 700]
		];
		expect(bufferedTo(ranges, 30)).toBe(40);
		expect(bufferedTo(ranges, 650)).toBe(700);
		// Between ranges, just after a seek: nothing ahead yet.
		expect(bufferedTo(ranges, 300)).toBe(300);
		expect(bufferedTo([], 12)).toBe(12);
	});
});

describe('the tracks an anime starts on', () => {
	const offered = { audio: ['JA', 'EN'], subs: ['EN', 'JA'] };
	const none = { series: {}, defaults: {}, last: {} };

	it('plays the source’s original before anything is chosen, subtitles in the device’s language', () => {
		expect(startTracks({ ...offered, ...none, device: 'JA' })).toEqual({ audio: null, subs: 'JA' });
		expect(startTracks({ ...offered, ...none })).toEqual({ audio: null, subs: 'EN' });
	});

	it('follows the series, then SETTINGS’ default, then the last choice on any anime', () => {
		const last = { audio: 'EN', subs: 'JA' };
		expect(startTracks({ ...offered, series: {}, defaults: {}, last })).toEqual({
			audio: 'EN',
			subs: 'JA'
		});
		expect(
			startTracks({ ...offered, series: {}, defaults: { audio: 'JA', subs: null }, last })
		).toEqual({ audio: 'JA', subs: null });
		expect(
			startTracks({
				...offered,
				series: { audio: 'EN' },
				defaults: { audio: 'JA' },
				last
			})
		).toMatchObject({ audio: 'EN' });
	});

	it('passes over a choice the source doesn’t offer', () => {
		expect(
			startTracks({ ...offered, series: { audio: 'ES' }, defaults: { audio: 'EN' }, last: {} })
				.audio
		).toBe('EN');
	});

	// A subtitle track that is pictures shows only through a converted copy:
	// the default never lands on one, a choice made still does.
	const pictures = { audio: ['JA'], subs: ['EN', 'EN-2'] };
	it('never opens on a subtitle track that is pictures by default: the device’s language passes over it to a text track', () => {
		expect(startTracks({ ...pictures, ...none, device: 'EN', drawn: ['EN'] })).toEqual({
			audio: null,
			subs: 'EN-2'
		});
		// With no device language, the first text track, not the first track.
		expect(startTracks({ ...pictures, ...none, drawn: ['EN'] }).subs).toBe('EN-2');
		// Every track pictures: subtitles off.
		expect(startTracks({ ...pictures, ...none, device: 'EN', drawn: ['EN', 'EN-2'] }).subs).toBe(
			null
		);
	});

	it('passes over a track that is pictures to a text track in the device’s language, wherever it is in the list', () => {
		const rows: [string[], string, string | undefined, string | null][] = [
			// Another language's text track first: the device's own text track still wins.
			[['ES', 'EN', 'EN-2'], 'EN', 'EN', 'EN-2'],
			[['EN', 'PT', 'PT-2'], 'PT', 'PT', 'PT-2'],
			// No text track in the device's language: the first text track.
			[['ES', 'EN', 'EN-2'], 'EN', 'FR', 'ES'],
			[['EN', 'PT', 'PT-2'], 'PT', 'FR', 'EN'],
			[['ES', 'EN', 'EN-2'], 'EN', undefined, 'ES']
		];
		for (const [subs, drawn, device, want] of rows)
			expect(
				startTracks({ audio: ['JA'], subs, ...none, device, drawn: [drawn] }).subs,
				`${subs} drawn ${drawn} device ${device}`
			).toBe(want);
		// The device's code as the player works it out, over every track (`matchLang`).
		for (const [nav, subs, want] of [
			['en-US', ['ES', 'EN', 'EN-2'], 'EN-2'],
			['pt-BR', ['EN', 'PT', 'PT-2'], 'PT-2']
		] as const) {
			const device = matchLang(nav, [...subs]);
			expect(device, nav).toBe(subs[1]);
			expect(
				startTracks({ audio: ['JA'], subs: [...subs], ...none, device, drawn: [subs[1]] }).subs,
				nav
			).toBe(want);
		}
	});

	it('lands on a subtitle track that is pictures when the series, SETTINGS or the last choice names it', () => {
		const drawn = ['EN'];
		for (const at of ['series', 'defaults', 'last'] as const)
			expect(
				startTracks({ ...pictures, ...none, [at]: { subs: 'EN' }, device: 'EN-2', drawn }).subs,
				at
			).toBe('EN');
		// A choice of OFF is still off.
		expect(startTracks({ ...pictures, ...none, last: { subs: null }, drawn }).subs).toBe(null);
	});

	it('with no track that is pictures, starts where it always did', () => {
		type Choices = { series: TrackChoice; defaults: TrackChoice; last: TrackChoice };
		/** The rule as it was before [drawn]: the device's language one more link of the chain. */
		const before = (o: { audio: string[]; subs: string[]; device?: string } & Choices) => {
			const chain = [o.series, o.defaults, o.last];
			const audio = preferredLang(
				o.audio,
				chain.map((c) => c.audio)
			);
			const subs = preferredLang(o.subs, [...chain.map((c) => c.subs), o.device]);
			return { audio: audio ?? null, subs: subs === undefined ? (o.subs[0] ?? null) : subs };
		};
		const choices: Choices[] = [
			none,
			{ series: {}, defaults: {}, last: { audio: 'EN', subs: 'JA' } },
			{ series: {}, defaults: { audio: 'JA', subs: null }, last: { audio: 'EN', subs: 'JA' } },
			{ series: { audio: 'ES', subs: 'FR' }, defaults: { audio: 'EN' }, last: {} },
			{ series: { subs: 'JA' }, defaults: { subs: 'EN' }, last: { subs: null } }
		];
		for (const c of choices)
			for (const device of [undefined, 'JA', 'EN', 'FR'])
				for (const subs of [['EN', 'JA'], ['JA', 'EN'], ['FR'], []])
					for (const drawn of [[], undefined])
						expect(startTracks({ ...offered, subs, ...c, device, drawn })).toEqual(
							before({ ...offered, subs, ...c, device })
						);
		// And the rows above, by value, with an empty list.
		expect(startTracks({ ...offered, ...none, device: 'JA', drawn: [] })).toEqual({
			audio: null,
			subs: 'JA'
		});
		expect(startTracks({ ...offered, ...none, drawn: [] })).toEqual({ audio: null, subs: 'EN' });
	});
});

describe('what plays for a quality and the chosen track', () => {
	const FILE = '/api/anime/file/7';
	const COPY = '/api/anime/file/7/audio/1';
	/** A downloaded file the workstation marked: JA in the file, EN through its copy. */
	const marked = {
		kind: 'file' as const,
		src: FILE,
		audio: [
			{ lang: 'JA', src: FILE },
			{ lang: 'EN', src: COPY }
		],
		fileTrack: 0
	};
	/** A file's tracks with no mark, as a stub or another source may list them: only chosen, never switched. */
	const unmarked = {
		kind: 'file' as const,
		src: '/api/anime/media/clip',
		audio: [
			{ lang: 'JA', src: '/api/anime/media/fake-audio-0' },
			{ lang: 'EN', src: '/api/anime/media/fake-audio-1' }
		]
	};
	const stream = {
		kind: 'hls' as const,
		src: '/api/anime/media/master',
		audio: [
			{ lang: 'JA', src: '/api/anime/media/ja' },
			{ lang: 'EN', src: '/api/anime/media/en' }
		]
	};
	const file = (src: string, heard: string | null) => ({ src, hls: false, heard });

	it('is the whole table: marked and unmarked, the file’s own track and another, copies or none', () => {
		const rows: [
			typeof marked | typeof unmarked,
			string | null,
			boolean,
			ReturnType<typeof whatPlays>
		][] = [
			// Marked, online: the file for its own track, the copy for another.
			[marked, 'JA', true, file(FILE, 'JA')],
			[marked, 'EN', true, { src: COPY, hls: true, heard: 'EN' }],
			[marked, null, true, file(FILE, 'JA')],
			// A choice no track carries is the file's own track.
			[marked, 'FR', true, file(FILE, 'JA')],
			// Offline, or once a copy failed: the file as it is, and its own track named.
			[marked, 'JA', false, file(FILE, 'JA')],
			[marked, 'EN', false, file(FILE, 'JA')],
			[marked, null, false, file(FILE, 'JA')],
			// Unmarked: the file, whatever is chosen, named as it always was.
			[unmarked, 'JA', true, file(unmarked.src, 'JA')],
			[unmarked, 'EN', true, file(unmarked.src, 'EN')],
			[unmarked, null, true, file(unmarked.src, 'JA')],
			[unmarked, 'EN', false, file(unmarked.src, 'EN')]
		];
		for (const [q, chosen, copies, want] of rows)
			expect(whatPlays(q, chosen, copies), `${q.src} ${chosen} ${copies}`).toEqual(want);
	});

	it('plays a stream through hls.js on any track, which hls.js switches itself', () => {
		for (const copies of [true, false]) {
			expect(whatPlays(stream, 'EN', copies)).toEqual({ src: stream.src, hls: true, heard: 'EN' });
			expect(whatPlays(stream, null, copies)).toEqual({ src: stream.src, hls: true, heard: 'JA' });
		}
	});

	it('names no track where there are none, as the label always did', () => {
		const one = { kind: 'file' as const, src: FILE, audio: [] };
		expect(whatPlays(one, 'EN', true)).toEqual(file(FILE, null));
		expect(whatPlays({ ...stream, audio: [] }, 'EN', true)).toEqual({
			src: stream.src,
			hls: true,
			heard: null
		});
	});

	it('takes a track by its code, so ES-2 is the second Spanish’s copy', () => {
		const three = {
			...marked,
			audio: [
				{ lang: 'JA', src: FILE },
				{ lang: 'ES', src: '/api/anime/file/7/audio/1' },
				{ lang: 'ES-2', src: '/api/anime/file/7/audio/2' }
			]
		};
		expect(whatPlays(three, 'ES-2', true)).toEqual({
			src: '/api/anime/file/7/audio/2',
			hls: true,
			heard: 'ES-2'
		});
	});

	it('reads a mark past the tracks as no mark: the file plays as it is', () => {
		expect(whatPlays({ ...marked, fileTrack: 5 }, 'EN', true)).toEqual(file(FILE, 'EN'));
	});
});

describe('the tracks the AUDIO row offers', () => {
	const FILE = '/api/anime/file/7';
	const at = (n: number, aac = false) => `/api/anime/file/7/audio/${n}${aac ? '?sound=aac' : ''}`;
	/** A downloaded file the workstation marked: JA in the file, EN through its copy. */
	const marked = {
		kind: 'file' as const,
		src: FILE,
		audio: [
			{ lang: 'JA', src: FILE },
			{ lang: 'EN', src: at(1) }
		],
		fileTrack: 0
	};
	/** The same file marked on its second track: the server writes only 0 today. */
	const second = {
		...marked,
		audio: [
			{ lang: 'JA', src: at(0) },
			{ lang: 'EN', src: FILE }
		],
		fileTrack: 1
	};
	const three = {
		...marked,
		audio: [
			{ lang: 'JA', src: FILE },
			{ lang: 'ES', src: at(1) },
			{ lang: 'ES-2', src: at(2) }
		]
	};
	/** A file's tracks with no mark: only chosen, never switched. */
	const unmarked = {
		kind: 'file' as const,
		src: '/api/anime/media/clip',
		audio: [
			{ lang: 'JA', src: '/api/anime/media/fake-audio-0' },
			{ lang: 'EN', src: '/api/anime/media/fake-audio-1' }
		]
	};
	/** A stream, given a mark to show that only a file's is read. */
	const stream = {
		kind: 'hls' as const,
		src: '/api/anime/media/master',
		audio: [
			{ lang: 'JA', src: '/api/anime/media/ja' },
			{ lang: 'EN', src: '/api/anime/media/en' }
		],
		fileTrack: 0
	};
	const codes = (q: Parameters<typeof tracksOffered>[0], offline: boolean) =>
		tracksOffered(q, offline).map((t) => t.lang);

	it('is the whole table: offline, a marked file’s own track alone; every track otherwise', () => {
		const rows: [Parameters<typeof tracksOffered>[0], boolean, string[]][] = [
			[marked, true, ['JA']],
			[marked, false, ['JA', 'EN']],
			[second, true, ['EN']],
			[second, false, ['JA', 'EN']],
			[three, true, ['JA']],
			[three, false, ['JA', 'ES', 'ES-2']],
			// Unmarked: its tracks are only chosen, and the file plays whatever the choice.
			[unmarked, true, ['JA', 'EN']],
			[unmarked, false, ['JA', 'EN']],
			// A stream switches its own tracks, online or not.
			[stream, true, ['JA', 'EN']],
			[stream, false, ['JA', 'EN']],
			[{ ...marked, audio: [] }, true, []],
			[{ ...marked, audio: [] }, false, []],
			// A mark the list does not hold is no mark, as `playsAs` reads it.
			[{ ...marked, fileTrack: 5 }, true, ['JA', 'EN']],
			[{ ...marked, fileTrack: -1 }, true, ['JA', 'EN']],
			[{ ...marked, fileTrack: 2 }, true, ['JA', 'EN']]
		];
		for (const [q, offline, want] of rows)
			expect(codes(q, offline), `${JSON.stringify(q)} offline ${offline}`).toEqual(want);
	});

	it('offline, a press on the row’s one cell plays what was playing', () => {
		const holds: FileHolds = {
			type: 'video/x-matroska',
			video: 'vp09.00.21.08',
			audio: [
				{ codec: 'ac-3', channels: 2, copy: at(0), aac: at(0, true) },
				{ codec: 'opus', channels: 2, copy: at(1), aac: at(1, true) }
			]
		};
		const holds3: FileHolds = {
			...holds,
			audio: [...holds.audio, { codec: 'opus', channels: 2, copy: at(2), aac: at(2, true) }]
		};
		const device = (file: (boolean | null)[], copy: (boolean | null)[]): Decodes => ({
			file: { video: true, audio: file },
			copy: { video: true, audio: copy, aac: true }
		});
		const all = device([true, true, true], [true, true, true]);
		const answers: (Decodes | null)[] = [
			null,
			// Plays everything.
			all,
			// Chromium and Firefox as measured: AC-3 neither in Matroska nor in fMP4.
			device([false, true, true], [false, true, true]),
			// Takes every sound but not the converted picture.
			{ ...all, copy: { ...all.copy, picture: false } }
		];
		const pat = (n: number, aac = false) =>
			`/api/anime/file/7/audio/${n}?${aac ? 'sound=aac&' : ''}picture=480`;
		const at480 = (tracks: number): ConvertedPicture => ({
			height: 480,
			codec: 'avc1.64002A',
			audio: Array.from({ length: tracks }, (_, i) => ({ copy: pat(i), aac: pat(i, true) }))
		});
		/**
		 * A lower quality as `fileStreams` makes one: the file's quality spread,
		 * its mark kept, every track at its copy's address at that height, and
		 * the file it falls back to.
		 */
		const lower = (q: typeof marked, h: FileHolds) => ({
			...q,
			src: pat(0),
			audio: q.audio.map((t, i) => ({ lang: t.lang, src: pat(i) })),
			holds: h,
			picture: 480,
			from: FILE
		});
		const qualities = [
			marked,
			{ ...marked, holds },
			second,
			{ ...second, holds },
			three,
			{ ...three, holds: holds3 },
			// Offline a lower quality plays the file itself (`lowerPlays`), so
			// the row offers the file's own track there too, with or without
			// the height among the pictures.
			lower(marked, { ...holds, pictures: [at480(2)] }),
			lower(marked, holds),
			lower(second, { ...holds, pictures: [at480(2)] }),
			lower(second, holds),
			lower(three, { ...holds3, pictures: [at480(3)] }),
			lower(three, holds3)
		];
		let checked = 0;
		for (const q of qualities)
			for (const d of answers) {
				const offered = tracksOffered(q, true);
				expect(offered).toHaveLength(1);
				for (const chosen of ['JA', 'EN', 'FR', null]) {
					const was = whatPlays(q, chosen, false, d);
					const label = `${q.audio.map((t) => t.lang)} mark ${q.fileTrack} holds ${!!('holds' in q)} lower ${'picture' in q} pictures ${'holds' in q && !!q.holds.pictures} answers ${JSON.stringify(d)} chosen ${chosen}`;
					// The one cell is the track heard, whatever was chosen…
					expect(offered[0].lang, label).toBe(was.heard);
					// …and pressing it changes nothing that plays.
					expect(whatPlays(q, offered[0].lang, false, d), label).toEqual(was);
					checked++;
				}
			}
		expect(checked).toBe(qualities.length * answers.length * 4);
	});

	it('gives back the quality’s own tracks, so a cell’s key is the file’s address', () => {
		expect(tracksOffered(marked, true)[0]).toBe(marked.audio[0]);
		expect(tracksOffered(marked, true)[0].src).toBe(FILE);
		expect(tracksOffered(second, true)[0]).toBe(second.audio[1]);
		expect(tracksOffered(second, true)[0].src).toBe(FILE);
		tracksOffered(marked, false).forEach((t, i) => expect(t).toBe(marked.audio[i]));
	});
});

describe('the audio track a clip names as heard', () => {
	const track = (lang: string) => ({ lang });
	// A downloaded file the workstation marked: its own tracks, in its order.
	const marked = { audio: ['JA', 'ES', 'ES-2'].map(track), fileTrack: 0 };
	const stream = { audio: ['ES', 'ES-2'].map(track) };

	it('names the track heard over the one chosen, with its place in a marked file', () => {
		// A copy failed: the file plays its own JA, whatever was chosen.
		expect(clipAudio(marked, 'JA', 'ES-2')).toEqual({ audio: 'JA', audioAt: 0 });
		expect(clipAudio(marked, 'ES-2', 'ES-2')).toEqual({ audio: 'ES-2', audioAt: 2 });
		expect(clipAudio(marked, 'ES', 'ES-2')).toEqual({ audio: 'ES', audioAt: 1 });
	});

	it('falls back to the choice, then the first track, as the label does', () => {
		expect(clipAudio(marked, null, 'ES-2')).toEqual({ audio: 'ES-2', audioAt: 2 });
		expect(clipAudio(marked, null, null)).toEqual({ audio: 'JA', audioAt: 0 });
	});

	it('sends no place for a stream, a track the list does not hold, or a quality with none', () => {
		expect(clipAudio(stream, 'ES-2', 'ES-2')).toEqual({ audio: 'ES-2', audioAt: null });
		expect(clipAudio(marked, 'FR', 'FR')).toEqual({ audio: 'FR', audioAt: null });
		expect(clipAudio({ audio: [] }, 'JA', 'JA')).toEqual({ audio: null, audioAt: null });
		expect(clipAudio(null, 'JA', 'JA')).toEqual({ audio: null, audioAt: null });
	});
});

describe('how a downloaded file plays on this device', () => {
	const FILE = '/api/anime/file/7';
	const at = (n: number, aac = false) => `/api/anime/file/7/audio/${n}${aac ? '?sound=aac' : ''}`;
	/** JA as AC-3 in the file, EN as Opus: what the workstation's answer says of it. */
	const holds: FileHolds = {
		type: 'video/x-matroska',
		video: 'vp09.00.21.08',
		audio: [
			{ codec: 'ac-3', channels: 2, copy: at(0), aac: at(0, true) },
			{ codec: 'opus', channels: 2, copy: at(1), aac: at(1, true) }
		]
	};
	const marked = {
		kind: 'file' as const,
		src: FILE,
		audio: [
			{ lang: 'JA', src: FILE },
			{ lang: 'EN', src: at(1) }
		],
		fileTrack: 0,
		holds
	};
	/** One track, as the answer lists it: no AUDIO row, its codecs in `holds` alone. */
	const lone = {
		kind: 'file' as const,
		src: FILE,
		audio: [],
		holds: { ...holds, audio: [holds.audio[0]] }
	};
	/** A device's answers: the file's picture and tracks, the copy's, and AAC in a copy. */
	const device = (
		file: [boolean, (boolean | null)[]],
		copy: [boolean, (boolean | null)[]],
		aac = true
	): Decodes => ({
		file: { video: file[0], audio: file[1] },
		copy: { video: copy[0], audio: copy[1], aac }
	});
	/** Plays everything: VP9 and Opus, and here AC-3 too. */
	const all = device([true, [true, true]], [true, [true, true]]);
	/** Chromium and Firefox as measured: AC-3 neither in Matroska nor in fMP4. */
	const noAc3 = device([true, [false, true]], [true, [false, true]]);
	const plays = (src: string, verdict: Plays['verdict'], heard: string | null = 'JA'): Plays => ({
		src,
		hls: src !== FILE,
		heard,
		verdict
	});

	it('is the whole table, cheapest first: the file, its plain copy, its sound converted', () => {
		const rows: [
			string,
			Parameters<typeof playsAs>[0],
			string | null,
			boolean,
			Decodes | null,
			Plays
		][] = [
			// Untouched: the file plays as it did, at its own address; another track from its copy.
			['decodable, its own track', marked, 'JA', true, all, plays(FILE, 'file')],
			['decodable, no choice', marked, null, true, all, plays(FILE, 'file')],
			['decodable, another track', marked, 'EN', true, all, plays(at(1), 'copy', 'EN')],
			// The sound the device cannot decode: its copy, converted.
			['AC-3, its own track', marked, 'JA', true, noAc3, plays(at(0, true), 'aac')],
			['AC-3, no choice', marked, null, true, noAc3, plays(at(0, true), 'aac')],
			['AC-3, a choice no track carries', marked, 'FR', true, noAc3, plays(at(0, true), 'aac')],
			// Its other track is decodable: a plain copy, as before.
			['AC-3, the Opus track', marked, 'EN', true, noAc3, plays(at(1), 'copy', 'EN')],
			// The container alone refused (FLAC in Matroska, in Firefox): the plain copy.
			[
				'a track refused in the file, taken in a copy',
				marked,
				'JA',
				true,
				device([true, [false, true]], [true, [true, true]]),
				plays(at(0), 'copy')
			],
			[
				'a picture refused in the file, taken in a copy',
				marked,
				'JA',
				true,
				device([false, [true, true]], [true, [true, true]]),
				plays(at(0), 'copy')
			],
			// A picture no copy can carry (HEVC in Chromium): the rule as it was.
			[
				'no copy takes the picture, its own track',
				marked,
				'JA',
				true,
				device([false, [false, true]], [false, [false, true]]),
				plays(FILE, 'picture')
			],
			[
				'no copy takes the picture, another track',
				marked,
				'EN',
				true,
				device([false, [false, true]], [false, [false, true]]),
				plays(at(1), 'picture', 'EN')
			],
			// Nothing takes AAC either: the rule as it was.
			[
				'no AAC in a copy',
				marked,
				'JA',
				true,
				device([true, [false, true]], [true, [false, true]], false),
				plays(FILE, 'file')
			],
			// Offline, or once a copy failed: the file, its own track named.
			['AC-3, offline', marked, 'JA', false, noAc3, plays(FILE, 'file')],
			['AC-3, offline, the Opus track', marked, 'EN', false, noAc3, plays(FILE, 'file')],
			['decodable, offline, another track', marked, 'EN', false, all, plays(FILE, 'file')],
			// Unknown: nothing asked, the rule as it was.
			['no answers', marked, 'JA', true, null, plays(FILE, 'file')],
			['no answers, another track', marked, 'EN', true, null, plays(at(1), 'copy', 'EN')],
			[
				'a codec not named',
				{
					...marked,
					holds: { ...holds, audio: [{ ...holds.audio[0], codec: null }, holds.audio[1]] }
				},
				'JA',
				true,
				device([true, [null, true]], [true, [null, true]]),
				plays(FILE, 'file')
			],
			['no holds', { ...marked, holds: undefined }, 'JA', true, noAc3, plays(FILE, 'file')],
			[
				'holds that list other tracks',
				{ ...marked, holds: lone.holds },
				'JA',
				true,
				device([true, [false]], [true, [false]]),
				plays(FILE, 'file')
			],
			// One track: no choice, but its sound converted all the same, and no code named.
			[
				'one AC-3 track',
				lone,
				null,
				true,
				device([true, [false]], [true, [false]]),
				plays(at(0, true), 'aac', null)
			],
			[
				'one AC-3 track, chosen EN',
				lone,
				'EN',
				true,
				device([true, [false]], [true, [false]]),
				plays(at(0, true), 'aac', null)
			],
			[
				'one decodable track',
				lone,
				null,
				true,
				device([true, [true]], [true, [true]]),
				plays(FILE, 'file', null)
			],
			[
				'one AC-3 track, offline',
				lone,
				null,
				false,
				device([true, [false]], [true, [false]]),
				plays(FILE, 'file', null)
			],
			// More than 5.1: no plain copy is listed, so the converted one.
			[
				'a 7.1 track refused in the file',
				{
					...lone,
					holds: { ...lone.holds, audio: [{ ...lone.holds.audio[0], codec: 'flac', copy: null }] }
				},
				null,
				true,
				device([true, [false]], [true, [true]]),
				plays(at(0, true), 'aac', null)
			],
			[
				'a file with no sound',
				{ ...lone, holds: { ...holds, audio: [] } },
				null,
				true,
				device([false, []], [true, []]),
				plays(FILE, 'file', null)
			]
		];
		for (const [name, q, chosen, copies, decodes, want] of rows) {
			expect(playsAs(q, chosen, copies, decodes), name).toEqual(want);
			// whatPlays is the same rule, without its verdict.
			const { src, hls, heard } = want;
			expect(whatPlays(q, chosen, copies, decodes), name).toEqual({ src, hls, heard });
		}
	});

	it('plays a picture no copy takes from its copy with the picture converted, at the best height offered', () => {
		const pat = (n: number, h: number, aac = false) =>
			`/api/anime/file/7/audio/${n}?${aac ? 'sound=aac&' : ''}picture=${h}`;
		const ladder = (h: number) => ({
			height: h,
			codec: 'avc1.64002A',
			audio: [
				{ copy: pat(0, h), aac: pat(0, h, true) },
				{ copy: pat(1, h), aac: pat(1, h, true) }
			]
		});
		const offered = { ...marked, holds: { ...holds, pictures: [ladder(1080), ladder(720)] } };
		const oneOffered = {
			...lone,
			holds: { ...lone.holds, pictures: [{ ...ladder(1080), audio: [ladder(1080).audio[0]] }] }
		};
		/** HEVC in Chromium: no copy of the picture taken; [picture] the converted one. */
		const hevc = (copyAudio: (boolean | null)[], picture = true, aac = true): Decodes => ({
			file: { video: false, audio: copyAudio.map(() => false) },
			copy: { video: false, audio: copyAudio, aac, picture }
		});
		const encoded = (src: string, heard: string | null = 'JA'): Plays => ({
			src,
			hls: true,
			heard,
			verdict: 'picture',
			encoded: 1080
		});
		const rows: [
			string,
			Parameters<typeof playsAs>[0],
			string | null,
			boolean,
			Decodes | null,
			Plays
		][] = [
			[
				'its own track, AC-3 refused',
				offered,
				'JA',
				true,
				hevc([false, true]),
				encoded(pat(0, 1080, true))
			],
			[
				'its own track, taken in a copy',
				offered,
				'JA',
				true,
				hevc([true, true]),
				encoded(pat(0, 1080))
			],
			['another track', offered, 'EN', true, hevc([false, true]), encoded(pat(1, 1080), 'EN')],
			['no choice', offered, null, true, hevc([false, true]), encoded(pat(0, 1080, true))],
			['one track', oneOffered, null, true, hevc([false]), encoded(pat(0, 1080, true), null)],
			// The converted picture refused too, or nothing to carry the sound: as it was.
			[
				'the converted picture refused',
				offered,
				'JA',
				true,
				hevc([false, true], false),
				plays(FILE, 'picture')
			],
			[
				'no AAC, AC-3 refused',
				offered,
				'JA',
				true,
				hevc([false, true], true, false),
				plays(FILE, 'picture')
			],
			['none offered', marked, 'JA', true, hevc([false, true]), plays(FILE, 'picture')],
			// Offline, or once a copy failed: the file at its own address, as before.
			['offline', offered, 'JA', false, hevc([false, true]), plays(FILE, 'file')],
			['offline, another track', offered, 'EN', false, hevc([false, true]), plays(FILE, 'file')],
			// A picture the device takes in a copy never converts: the plain copy wins.
			[
				'a copy takes the picture',
				offered,
				'JA',
				true,
				device([false, [false, true]], [true, [false, true]]),
				plays(at(0, true), 'aac')
			],
			[
				'the file plays as it is',
				offered,
				'JA',
				true,
				device([true, [true, true]], [true, [true, true]]),
				plays(FILE, 'file')
			]
		];
		for (const [name, q, chosen, copies, decodes, want] of rows) {
			expect(playsAs(q, chosen, copies, decodes), name).toEqual(want);
			const { src, hls, heard, encoded } = want;
			expect(whatPlays(q, chosen, copies, decodes), name).toEqual({
				src,
				hls,
				heard,
				...(encoded !== undefined ? { encoded } : {})
			});
		}
	});

	it('asks MediaSource the converted picture’s codec only where the file offers one', () => {
		const asked: string[] = [];
		const d = deviceDecodes(
			{
				...holds,
				video: 'hvc1.1.6.L93.B0',
				pictures: [{ height: 1080, codec: 'avc1.64002A', audio: [] }]
			},
			{
				canPlay: (t) => (asked.push(`file ${t}`), false),
				mse: (t) => (asked.push(`mse ${t}`), t.includes('avc1'))
			}
		);
		expect(d?.copy).toMatchObject({ video: false, picture: true });
		expect(asked.at(-1)).toBe('mse video/mp4; codecs="avc1.64002A"');
		expect(asked.filter((a) => a.includes('avc1'))).toHaveLength(1);
		expect('picture' in deviceDecodes(holds, { canPlay: () => true, mse: () => true })!.copy).toBe(
			false
		);
	});

	it('plays a lower quality from its copy at that height, and the file where the copy is out of reach', () => {
		const pat = (n: number, h: number, aac = false) =>
			`/api/anime/file/7/audio/${n}?${aac ? 'sound=aac&' : ''}picture=${h}`;
		const at480 = {
			height: 480,
			codec: 'avc1.64002A',
			audio: [
				{ copy: pat(0, 480), aac: pat(0, 480, true) },
				{ copy: pat(1, 480), aac: pat(1, 480, true) }
			]
		};
		const lower = {
			...marked,
			src: pat(0, 480),
			audio: [
				{ lang: 'JA', src: pat(0, 480) },
				{ lang: 'EN', src: pat(1, 480) }
			],
			holds: { ...holds, pictures: [{ ...at480, height: 720 }, at480] },
			picture: 480,
			from: FILE
		};
		const loneLower = {
			...lone,
			src: pat(0, 480),
			holds: { ...lone.holds, pictures: [{ ...at480, audio: [at480.audio[0]] }] },
			picture: 480,
			from: FILE
		};
		const taken = (d: Decodes, picture = true): Decodes => ({ ...d, copy: { ...d.copy, picture } });
		const enc = (src: string, verdict: 'copy' | 'aac', heard: string | null = 'JA'): Plays => ({
			src,
			hls: true,
			heard,
			verdict,
			encoded: 480
		});
		const rows: [
			string,
			Parameters<typeof playsAs>[0],
			string | null,
			boolean,
			Decodes | null,
			Plays
		][] = [
			['decodable, its own track', lower, 'JA', true, taken(all), enc(pat(0, 480), 'copy')],
			['decodable, another track', lower, 'EN', true, taken(all), enc(pat(1, 480), 'copy', 'EN')],
			['AC-3, its own track', lower, 'JA', true, taken(noAc3), enc(pat(0, 480, true), 'aac')],
			['AC-3, the Opus track', lower, 'EN', true, taken(noAc3), enc(pat(1, 480), 'copy', 'EN')],
			['no choice', lower, null, true, taken(noAc3), enc(pat(0, 480, true), 'aac')],
			// Nothing asked yet: AAC, which every MediaSource takes.
			['no answers', lower, 'EN', true, null, enc(pat(1, 480, true), 'aac', 'EN')],
			['one track', loneLower, null, true, taken(noAc3), enc(pat(0, 480, true), 'aac', null)],
			// Out of reach, or a picture the device refuses: the file, its own track named.
			['offline', lower, 'EN', false, taken(all), plays(FILE, 'file')],
			['offline, one track', loneLower, null, false, taken(all), plays(FILE, 'file', null)],
			['the converted picture refused', lower, 'JA', true, taken(all, false), plays(FILE, 'file')],
			[
				'no AAC, AC-3 refused',
				lower,
				'JA',
				true,
				taken(device([true, [false, true]], [true, [false, true]], false)),
				plays(FILE, 'file')
			],
			[
				'no such height offered',
				{ ...lower, holds: { ...holds, pictures: [] } },
				'JA',
				true,
				taken(all),
				plays(FILE, 'file')
			]
		];
		for (const [name, q, chosen, copies, decodes, want] of rows) {
			expect(playsAs(q, chosen, copies, decodes), name).toEqual(want);
			const { src, hls, heard, encoded } = want;
			expect(whatPlays(q, chosen, copies, decodes), name).toEqual({
				src,
				hls,
				heard,
				...(encoded !== undefined ? { encoded } : {})
			});
		}
	});

	describe('a subtitle track that is pictures, drawn into a converted copy', () => {
		const pat = (n: number, h: number, aac = false) =>
			`/api/anime/file/7/audio/${n}?${aac ? 'sound=aac&' : ''}picture=${h}`;
		const ladder = (h: number) => ({
			height: h,
			codec: 'avc1.64002A',
			audio: [
				{ copy: pat(0, h), aac: pat(0, h, true) },
				{ copy: pat(1, h), aac: pat(1, h, true) }
			]
		});
		/** An English SRT, then a PGS track: the second is drawn, the first read as WebVTT. */
		const subtitles = [
			{ lang: 'EN', src: '/api/anime/file/7/subtitle/0' },
			{ lang: 'EN-2', src: '/api/anime/file/7/subtitle/1' }
		];
		const withPgs = {
			...marked,
			subtitles,
			holds: { ...holds, pictures: [ladder(1080), ladder(720)], burns: [1] }
		};
		const taken = (d: Decodes, picture = true): Decodes => ({ ...d, copy: { ...d.copy, picture } });
		const hevc: Decodes = {
			file: { video: false, audio: [false, false] },
			copy: { video: false, audio: [false, true], aac: true, picture: true }
		};
		const burned = (src: string, heard = 'JA', encoded = 1080): Plays => ({
			src: `${src}&burn=1`,
			hls: true,
			heard,
			verdict: 'burn',
			encoded
		});

		it('names the chosen track where it is one, and writes its address after the height', () => {
			expect(burnOf(withPgs, 'EN-2')).toBe(1);
			for (const lang of ['EN', null, 'FR']) expect(burnOf(withPgs, lang), String(lang)).toBeNull();
			expect(burnOf({ subtitles }, 'EN-2')).toBeNull();
			expect(burnOf({ ...withPgs, holds }, 'EN-2')).toBeNull();
			expect(burnedSrc(pat(0, 720), 1)).toBe('/api/anime/file/7/audio/0?picture=720&burn=1');
			expect(burnedSrc(pat(1, 480, true), 0)).toBe(
				'/api/anime/file/7/audio/1?sound=aac&picture=480&burn=0'
			);
		});

		it('is the whole table: the converted copy at the best height whatever the device takes of the file, else as before, undrawn', () => {
			const rows: [
				string,
				typeof withPgs,
				string | null,
				boolean,
				Decodes | null,
				number | null,
				Plays
			][] = [
				// A file that plays as it is still converts: a copy is the only way the track is seen.
				['decodable, its own track', withPgs, 'JA', true, taken(all), 1, burned(pat(0, 1080))],
				[
					'decodable, another track',
					withPgs,
					'EN',
					true,
					taken(all),
					1,
					burned(pat(1, 1080), 'EN')
				],
				['AC-3 refused', withPgs, 'JA', true, taken(noAc3), 1, burned(pat(0, 1080, true))],
				['no choice', withPgs, null, true, taken(noAc3), 1, burned(pat(0, 1080, true))],
				['a picture no copy takes', withPgs, 'JA', true, hevc, 1, burned(pat(0, 1080, true))],
				// Nothing to draw: as before.
				['no track drawn', withPgs, 'JA', true, taken(all), null, plays(FILE, 'file')],
				['a text track named', withPgs, 'JA', true, taken(all), 0, plays(FILE, 'file')],
				// No copy to draw it into: as before, the track undrawn.
				['offline', withPgs, 'JA', false, taken(all), 1, plays(FILE, 'file')],
				[
					'the converted picture refused',
					withPgs,
					'JA',
					true,
					taken(all, false),
					1,
					plays(FILE, 'file')
				],
				['nothing asked yet', withPgs, 'JA', true, null, 1, plays(FILE, 'file')],
				[
					'no picture offered',
					{ ...withPgs, holds: { ...withPgs.holds, pictures: [] } },
					'JA',
					true,
					taken(all),
					1,
					plays(FILE, 'file')
				],
				[
					'no AAC, AC-3 refused',
					withPgs,
					'JA',
					true,
					taken(device([true, [false, true]], [true, [false, true]], false)),
					1,
					plays(FILE, 'file')
				],
				// A picture no copy takes, undrawn: converted as it was.
				[
					'a picture no copy takes, the converted one refused',
					withPgs,
					'JA',
					true,
					{ ...hevc, copy: { ...hevc.copy, picture: false } },
					1,
					plays(FILE, 'picture')
				]
			];
			for (const [name, q, chosen, copies, decodes, burn, want] of rows) {
				expect(playsAs(q, chosen, copies, decodes, burn), name).toEqual(want);
				const { src, hls, heard, encoded } = want;
				expect(whatPlays(q, chosen, copies, decodes, burn), name).toEqual({
					src,
					hls,
					heard,
					...(encoded !== undefined ? { encoded } : {})
				});
			}
		});

		it('draws it into a lower quality’s copy too, and plays the file undrawn where that copy is out of reach', () => {
			const lower = {
				...withPgs,
				src: pat(0, 720),
				audio: [
					{ lang: 'JA', src: pat(0, 720) },
					{ lang: 'EN', src: pat(1, 720) }
				],
				picture: 720,
				from: FILE
			};
			expect(playsAs(lower, 'JA', true, taken(all), 1)).toEqual({
				...burned(pat(0, 720), 'JA', 720),
				verdict: 'copy'
			});
			expect(playsAs(lower, 'JA', true, taken(noAc3), 1)).toEqual({
				...burned(pat(0, 720, true), 'JA', 720),
				verdict: 'aac'
			});
			expect(playsAs(lower, 'JA', true, taken(all), null).src).toBe(pat(0, 720));
			expect(playsAs(lower, 'JA', true, taken(all), 0).src).toBe(pat(0, 720));
			expect(playsAs(lower, 'JA', false, taken(all), 1)).toEqual(plays(FILE, 'file'));
		});

		it('starts the next episode drawn where the track carried to it is one: the reader’s choice starts its encode', () => {
			// Chosen on one episode, carried as the series' choice to the next.
			const start = startTracks({
				audio: ['JA', 'EN'],
				subs: ['EN', 'EN-2'],
				series: { subs: 'EN-2' },
				defaults: {},
				last: {},
				device: 'EN'
			});
			expect(start.subs).toBe('EN-2');
			const burn = burnOf(withPgs, start.subs);
			expect(burn).toBe(1);
			expect(whatPlays(withPgs, start.audio, true, taken(all), burn)).toEqual({
				src: `${pat(0, 1080)}&burn=1`,
				hls: true,
				heard: 'JA',
				encoded: 1080
			});
			// The same choice on an episode whose EN-2 is text: read as WebVTT, nothing encoded.
			const text = { ...withPgs, holds: { ...withPgs.holds, burns: [] } };
			expect(whatPlays(text, start.audio, true, taken(all), burnOf(text, start.subs))).toEqual({
				src: FILE,
				hls: false,
				heard: 'JA'
			});
		});
	});

	describe('a kept file in a tab, where nothing makes a copy', () => {
		/** What a tab's answer holds: the same codecs, no copy's address. */
		const tabHolds: FileHolds = {
			...holds,
			audio: holds.audio.map((a) => ({ ...a, copy: null, aac: null }))
		};
		const kept = { kind: 'file' as const, src: FILE, audio: [], holds: tabHolds };
		const hevc = device([false, [false, true]], [false, [false, true]]);

		it('plays the file as it is, whatever the device says: no address, no copy', () => {
			const lone = { ...kept, holds: { ...tabHolds, audio: [tabHolds.audio[0]] } };
			for (const q of [kept, lone])
				for (const d of [all, noAc3, hevc, { ...noAc3, copy: { ...noAc3.copy, aac: true } }]) {
					const p = playsAs(q, null, true, d);
					expect([p.src, p.hls], JSON.stringify(d)).toEqual([FILE, false]);
				}
		});

		it('says what this browser cannot play of it: its picture, its sound, both, or nothing', () => {
			const rows: [string, Parameters<typeof cannotPlay>[0], Decodes | null, string | null][] = [
				['plays both', kept, all, null],
				[
					'the picture refused',
					kept,
					device([false, [true, true]], [false, [true, true]]),
					'picture'
				],
				['its sound refused', kept, noAc3, 'sound'],
				['both refused', kept, hevc, 'both'],
				// The file's own track is the one a <video> plays: the second is no matter.
				['another track refused', kept, device([true, [true, false]], [true, [true, false]]), null],
				// Unknown is not refused: a codec not named was never asked.
				[
					'its sound unknown',
					kept,
					device([false, [null, true]], [false, [null, true]]),
					'picture'
				],
				['nothing asked', kept, null, null],
				['no holds', { kind: 'file' }, hevc, null],
				// A stream, and a file the workstation makes copies of, say nothing.
				['a stream', { ...kept, kind: 'hls' }, hevc, null],
				['a computer’s answer', { kind: 'file', holds }, hevc, null]
			];
			for (const [name, q, d, want] of rows) expect(cannotPlay(q, d), name).toBe(want);
		});

		it('says it in this browser’s language, naming no workstation', () => {
			const en = (['picture', 'sound', 'both'] as const).map(cannotLine);
			expect(en).toEqual([
				'THIS BROWSER CAN’T SHOW THIS FILE’S PICTURE',
				'THIS BROWSER CAN’T PLAY THIS FILE’S SOUND',
				'THIS BROWSER CAN’T PLAY THIS FILE’S PICTURE OR ITS SOUND'
			]);
			overwriteGetLocale(() => 'pt-BR');
			try {
				expect((['picture', 'sound', 'both'] as const).map(cannotLine)).toEqual([
					'ESTE NAVEGADOR NÃO MOSTRA A IMAGEM DESTE ARQUIVO',
					'ESTE NAVEGADOR NÃO TOCA O SOM DESTE ARQUIVO',
					'ESTE NAVEGADOR NÃO REPRODUZ A IMAGEM NEM O SOM DESTE ARQUIVO'
				]);
			} finally {
				overwriteGetLocale(() => 'en');
			}
			for (const line of en) expect(line).not.toMatch(/WORKSTATION|COMPUTER/);
		});
	});

	it('leaves a stream as it is, whatever the device says', () => {
		const stream = { ...marked, kind: 'hls' as const, src: '/api/anime/media/master' };
		expect(playsAs(stream, 'JA', true, noAc3)).toEqual({
			src: stream.src,
			hls: true,
			heard: 'JA',
			verdict: 'file'
		});
	});

	it('asks the device each codec exactly, the file in its container and the copy in fMP4', () => {
		const asked: string[] = [];
		const yes = (where: string, no: string[]) => (t: string) => (
			asked.push(`${where} ${t}`),
			!no.some((n) => t.includes(n))
		);
		const d = deviceDecodes(holds, {
			canPlay: yes('file', ['ac-3']),
			mse: yes('mse', ['ac-3'])
		});
		expect(d).toEqual(noAc3);
		expect(asked).toEqual([
			'file video/x-matroska; codecs="vp09.00.21.08"',
			'file video/x-matroska; codecs="ac-3"',
			'file video/x-matroska; codecs="opus"',
			'mse video/mp4; codecs="vp09.00.21.08"',
			'mse audio/mp4; codecs="ac-3"',
			'mse audio/mp4; codecs="opus"',
			'mse audio/mp4; codecs="mp4a.40.2"'
		]);
	});

	it('asks nothing where the container or the picture is not named, and nothing of an unnamed track', () => {
		const never = () => {
			throw new Error('asked');
		};
		for (const h of [
			{ ...holds, type: null },
			{ ...holds, video: null }
		])
			expect(deviceDecodes(h, { canPlay: never, mse: never })).toBeNull();
		const d = deviceDecodes(
			{ ...holds, audio: [{ ...holds.audio[0], codec: null }, holds.audio[1]] },
			{ canPlay: () => true, mse: () => true }
		);
		expect(d?.file.audio).toEqual([null, true]);
		expect(d?.copy.audio).toEqual([null, true]);
	});
});

describe('the volume', () => {
	it('keeps 0 to 1 in whole percent, and the full volume for anything not a number', () => {
		const seen: [unknown, number][] = [
			[0.5, 0.5],
			[0.333, 0.33],
			[0, 0],
			[1, 1],
			[1.4, 1],
			[-0.2, 0],
			[Number.NaN, 1],
			[Number.POSITIVE_INFINITY, 1],
			['0.4', 1],
			[null, 1],
			[undefined, 1],
			[{}, 1]
		];
		for (const [v, want] of seen) {
			expect(cleanVolume(v), String(v)).toBe(want);
			// A normaliser holds on its own output.
			expect(cleanVolume(cleanVolume(v))).toBe(cleanVolume(v));
		}
	});

	it('lands ten steps up from 0 on exactly 100 %, and ten down on exactly 0', () => {
		let v = 0;
		for (let i = 0; i < 10; i++) v = cleanVolume(v + KEY_STEP);
		expect(v).toBe(1);
		for (let i = 0; i < 10; i++) v = cleanVolume(v - KEY_STEP);
		expect(v).toBe(0);
	});

	it('reads a vertical slider from the bottom up, clamped to its box', () => {
		const box = { top: 100, height: 120 };
		expect(verticalFraction(220, box)).toBe(0);
		expect(verticalFraction(100, box)).toBe(1);
		expect(verticalFraction(160, box)).toBe(0.5);
		expect(verticalFraction(400, box)).toBe(0);
		expect(verticalFraction(0, box)).toBe(1);
		expect(verticalFraction(160, { top: 0, height: 0 })).toBe(0);
	});
});

describe('the sprite sheet', () => {
	const sprite = { src: '', everyS: 10, w: 160, h: 90, cols: 10, count: 144 };
	it('finds the frame nearest a time, row by row', () => {
		expect(spriteTile(sprite, 0)).toEqual({ x: 0, y: 0 });
		expect(spriteTile(sprite, 4.99)).toEqual({ x: 0, y: 0 });
		expect(spriteTile(sprite, 5)).toEqual({ x: 160, y: 0 });
		expect(spriteTile(sprite, 14.9)).toEqual({ x: 160, y: 0 });
		expect(spriteTile(sprite, 92)).toEqual({ x: 1440, y: 0 });
		expect(spriteTile(sprite, 100)).toEqual({ x: 0, y: 90 });
		expect(spriteTile(sprite, 1430)).toEqual({ x: 480, y: 1260 });
	});
	it('holds the first frame before 0 and the last past the end', () => {
		expect(spriteTile(sprite, -5)).toEqual({ x: 0, y: 0 });
		expect(spriteTile(sprite, 99_999)).toEqual(spriteTile(sprite, 1430));
		expect(spriteTile(sprite, Number.NaN)).toEqual({ x: 0, y: 0 });
		expect(spriteTile({ ...sprite, count: 1 }, 500)).toEqual({ x: 0, y: 0 });
	});
});

/**
 * A stream's frame beside the time under the pointer: shown only near the time
 * it was drawn for, half a percent of the episode and at least a second, so the
 * tip never labels one time's picture with another.
 */
describe('nearFrame', () => {
	it('is near within a second on a short clip, and never with no frame', () => {
		expect(nearFrame(null, 2, 8)).toBe(false);
		expect(nearFrame(2.5, 2.5, 8)).toBe(true);
		expect(nearFrame(2.5, 3.5, 8)).toBe(true);
		expect(nearFrame(2.5, 1.5, 8)).toBe(true);
		// The next stop, 2 s on: the old frame is not this time's.
		expect(nearFrame(2.5, 4.5, 8)).toBe(false);
		expect(nearFrame(2.5, 3.51, 8)).toBe(false);
	});
	it('widens to half a percent of a long episode', () => {
		// 24 min: 7.2 s, a few pixels of a desktop's bar.
		expect(nearFrame(600, 607.1, 1440)).toBe(true);
		expect(nearFrame(600, 592.9, 1440)).toBe(true);
		expect(nearFrame(600, 607.3, 1440)).toBe(false);
	});
	it('holds at a second when the duration is unknown', () => {
		expect(nearFrame(10, 11, 0)).toBe(true);
		expect(nearFrame(10, 11, Number.NaN)).toBe(true);
		expect(nearFrame(10, 11.01, Number.POSITIVE_INFINITY)).toBe(false);
	});
});

describe('the stall clock', () => {
	const at = (now: number, over: Partial<{ paused: boolean; canPlay: boolean }> = {}) => ({
		now,
		paused: false,
		canPlay: false,
		...over
	});
	const run = (events: [StallEvent, number, Partial<{ paused: boolean; canPlay: boolean }>?][]) =>
		events.reduce<StallClock>((c, [e, t, o]) => stallClock(c, e, at(t, o)), NO_STALL);

	it('a stall with no seek starts at the waiting, and playing ends it', () => {
		expect(run([['waiting', 100]])).toEqual({ since: 100, seeking: false });
		expect(
			run([
				['waiting', 100],
				['waiting', 900]
			])
		).toEqual({ since: 100, seeking: false });
		expect(
			run([
				['waiting', 100],
				['playing', 900]
			])
		).toEqual(NO_STALL);
	});

	it('every step of a held key restarts it, so it counts from the last', () => {
		const held = Array.from({ length: 200 }, (_, i): [StallEvent, number] => ['seeking', i * 100]);
		expect(run(held)).toEqual({ since: 19_900, seeking: true });
	});

	it('a waiting during a seek changes nothing, whichever came first', () => {
		expect(
			run([
				['seeking', 100],
				['waiting', 150]
			])
		).toEqual({ since: 100, seeking: true });
		expect(
			run([
				['waiting', 50],
				['seeking', 100]
			])
		).toEqual({ since: 100, seeking: true });
	});

	it('a seek that never lands has run from the last input', () => {
		expect(
			run([
				['seeking', 100],
				['seeking', 400]
			]).since
		).toBe(400);
	});

	it('a seek that lands with something to play stops it', () => {
		expect(
			run([
				['seeking', 100],
				['seeked', 900, { canPlay: true }]
			])
		).toEqual(NO_STALL);
	});

	it('a seek that lands with nothing to play starts afresh from the landing, with no event left', () => {
		expect(
			run([
				['seeking', 100],
				['waiting', 120],
				['seeked', 9000]
			])
		).toEqual({
			since: 9000,
			seeking: false
		});
	});

	it('a playing queued before the seek does not end a seek in progress', () => {
		expect(
			run([
				['seeking', 100],
				['playing', 110]
			])
		).toEqual({ since: 100, seeking: true });
	});

	it('a paused player runs no clock, seeking or landing', () => {
		expect(run([['seeking', 100, { paused: true }]])).toEqual({ since: null, seeking: true });
		expect(run([['seeked', 100, { paused: true }]]).since).toBeNull();
		expect(run([['waiting', 100, { paused: true }]])).toEqual(NO_STALL);
	});

	it('pausing stops it, and play from a seek still in progress starts it at the waiting', () => {
		expect(
			run([
				['waiting', 100],
				['paused', 200, { paused: true }]
			])
		).toEqual(NO_STALL);
		const paused = run([['seeking', 100, { paused: true }]]);
		expect(stallClock(paused, 'waiting', at(500))).toEqual({ since: 500, seeking: true });
	});

	it('a reset forgets a stall and a seek', () => {
		expect(
			run([
				['seeking', 100],
				['reset', 200]
			])
		).toEqual(NO_STALL);
	});

	it('every event from every state keeps seeking true only until a landing or a reset', () => {
		const events: StallEvent[] = ['waiting', 'seeking', 'seeked', 'playing', 'paused', 'reset'];
		const states: StallClock[] = [
			{ since: null, seeking: false },
			{ since: 5, seeking: false },
			{ since: null, seeking: true },
			{ since: 5, seeking: true }
		];
		for (const state of states)
			for (const event of events)
				for (const paused of [false, true])
					for (const canPlay of [false, true]) {
						const next = stallClock(state, event, { now: 9, paused, canPlay });
						const seeking =
							event === 'seeking' || (state.seeking && event !== 'seeked' && event !== 'reset');
						expect(next.seeking, `${JSON.stringify(state)} ${event}`).toBe(seeking);
						// A running clock never moves earlier, and a paused player never starts one.
						if (next.since !== null && next.since !== state.since) {
							expect(paused).toBe(false);
							expect(next.since).toBe(9);
						}
					}
	});

	it('counts whole seconds, so 15 is a full 15 s', () => {
		expect(stallElapsed(0, 14_999)).toBe(14);
		expect(stallElapsed(0, 15_000)).toBe(15);
	});
});

// The subtitle look (doc/ANIME.md, "Subtitles"; the handoff's subtitle-look).
describe('the subtitle look', () => {
	/** Every look the five controls can name, readable or not. */
	const every: SubLook[] = SUB_STEPS.flatMap((size) =>
		(Object.keys(SUB_COLORS) as SubLook['color'][]).flatMap((color) =>
			SUB_BGS.flatMap((bg) =>
				SUB_OUTLINES.flatMap((outline) =>
					SUB_POSITIONS.map((pos) => ({ size, color, bg, outline, pos }))
				)
			)
		)
	);

	it('is today’s look by default: 100%, white, a 60% box, no outline, at the bottom', () => {
		expect(TODAYS_LOOK).toEqual({
			size: 100,
			color: 'white',
			bg: 60,
			outline: 'none',
			pos: 'bottom'
		});
		expect(SUB_STEPS).toEqual([70, 80, 90, 100, 110, 125, 140]);
		expect(SUB_COLORS).toEqual({
			white: '#FFFFFF',
			soft: '#D6D6D2',
			yellow: '#FFE45C',
			cyan: '#8AE6F0'
		});
	});

	it('keeps only known values, and never a boxless line without an edge', () => {
		// All of the domain: 7 × 4 × 4 × 4 × 3 = 1344 looks.
		expect(every).toHaveLength(1344);
		for (const look of every) {
			const readable = look.bg !== 'none' || look.outline === 'thin' || look.outline === 'thick';
			expect(validLook(look), JSON.stringify(look)).toEqual(readable ? look : null);
		}
		for (const bad of [
			null,
			'x',
			[],
			{},
			{ ...TODAYS_LOOK, size: 75 },
			{ ...TODAYS_LOOK, size: '100' },
			{ ...TODAYS_LOOK, color: 'red' },
			{ ...TODAYS_LOOK, color: 'toString' },
			{ ...TODAYS_LOOK, bg: 40 },
			{ ...TODAYS_LOOK, bg: '60' },
			{ ...TODAYS_LOOK, outline: 'glow' },
			{ ...TODAYS_LOOK, pos: 'middle' }
		])
			expect(validLook(bad), JSON.stringify(bad)).toBeNull();
		// Extra fields are not kept.
		expect(validLook({ ...TODAYS_LOOK, font: 'Comic' })).toEqual(TODAYS_LOOK);
	});

	it('reads a stored value defensively: anything unreadable is today’s look', () => {
		expect(readLook(null)).toEqual(TODAYS_LOOK);
		expect(readLook('')).toEqual(TODAYS_LOOK);
		expect(readLook('{not json')).toEqual(TODAYS_LOOK);
		expect(readLook('"M"')).toEqual(TODAYS_LOOK);
		expect(readLook(JSON.stringify({ ...TODAYS_LOOK, bg: 'none' }))).toEqual(TODAYS_LOOK);
		const set = { size: 125, color: 'yellow', bg: 'none', outline: 'thick', pos: 'top' };
		expect(readLook(JSON.stringify(set))).toEqual(set);
		// A normaliser holds on its own output.
		for (const look of every.filter((l) => validLook(l)))
			expect(readLook(JSON.stringify(readLook(JSON.stringify(look))))).toEqual(look);
	});

	it('moves the outline to THIN when the box goes and the line would have no edge', () => {
		for (const outline of SUB_OUTLINES) {
			const before = { ...TODAYS_LOOK, outline };
			const got = pressLook(before, 'bg', 'none');
			const moved = outline === 'none' || outline === 'shadow';
			expect(got, outline).toEqual({
				look: { ...before, bg: 'none', outline: moved ? 'thin' : outline },
				moved
			});
		}
		// With no box, NONE and SHADOW are refused: the look stays as it was.
		const boxless: SubLook = { ...TODAYS_LOOK, bg: 'none', outline: 'thick' };
		expect(pressLook(boxless, 'outline', 'none')).toEqual({ look: boxless, moved: false });
		expect(pressLook(boxless, 'outline', 'shadow')).toEqual({ look: boxless, moved: false });
		expect(pressLook(boxless, 'outline', 'thin').look.outline).toBe('thin');
		// A value no control offers changes nothing.
		expect(pressLook(TODAYS_LOOK, 'size', 75 as never).look).toEqual(TODAYS_LOOK);
		// Every press on every look ends readable.
		for (const look of every.filter((l) => validLook(l)))
			for (const bg of SUB_BGS) expect(validLook(pressLook(look, 'bg', bg).look)).not.toBeNull();
	});

	it('steps the size, held at 70% and 140%', () => {
		expect(stepLook(TODAYS_LOOK, 1).size).toBe(110);
		expect(stepLook(TODAYS_LOOK, -1).size).toBe(90);
		expect(stepLook({ ...TODAYS_LOOK, size: 140 }, 1).size).toBe(140);
		expect(stepLook({ ...TODAYS_LOOK, size: 70 }, -1).size).toBe(70);
	});

	it('names itself in a line, leaving out the outline and the position while they are today’s', () => {
		expect(lookSummary(TODAYS_LOOK)).toBe('100% · WHITE · BOX 60%');
		expect(lookSummary({ size: 125, color: 'cyan', bg: 100, outline: 'thin', pos: 'raised' })).toBe(
			'125% · CYAN · SOLID BOX · THIN · RAISED'
		);
		expect(lookSummary({ size: 70, color: 'soft', bg: 'none', outline: 'thick', pos: 'top' })).toBe(
			'70% · SOFT · NO BOX · THICK · TOP'
		);
		expect(sameLook(TODAYS_LOOK, { ...TODAYS_LOOK })).toBe(true);
		expect(sameLook(TODAYS_LOOK, { ...TODAYS_LOOK, pos: 'top' })).toBe(false);
	});

	it('draws each step of each device’s base as the handoff’s table, never under 12', () => {
		// The handoff's 05: the base, then the px at 70 … 140%.
		const table: [string, number, number[]][] = [
			['phone, turned', 20, [14, 16, 18, 20, 22, 25, 28]],
			['phone, upright', 14, [12, 12, 13, 14, 15, 18, 20]],
			['tablet', 30, [21, 24, 27, 30, 33, 38, 42]],
			['tablet, upright', 19, [13, 15, 17, 19, 21, 24, 27]],
			['desktop window', 26, [18, 21, 23, 26, 29, 33, 36]],
			['desktop full', 34, [24, 27, 31, 34, 37, 43, 48]],
			['TV', 26, [18, 21, 23, 26, 29, 33, 36]],
			['PiP window', 14, [12, 12, 13, 14, 15, 18, 20]]
		];
		for (const [device, base, px] of table)
			expect(
				SUB_STEPS.map((s) => subtitlePx(s, base)),
				device
			).toEqual(px);
	});

	it('draws the box and the outline in black', () => {
		expect(SUB_BGS.map(lookBackground)).toEqual([
			'transparent',
			'rgba(0, 0, 0, 0.6)',
			'rgba(0, 0, 0, 0.8)',
			'#000'
		]);
		expect(lookShadow('none')).toBe('none');
		expect(lookShadow('shadow')).toBe('0 max(1px, 0.06em) max(2px, 0.14em) rgba(0, 0, 0, 0.9)');
		// THIN: 5% of the size round every letter, eight ways, never under a pixel.
		const thin = lookShadow('thin').split(/, (?=calc\(|0 )/);
		expect(thin).toHaveLength(8);
		expect(thin[0]).toBe('calc(1 * max(1px, 0.05em)) 0 0 #000');
		expect(thin[7]).toBe('calc(-0.7 * max(1px, 0.05em)) calc(-0.7 * max(1px, 0.05em)) 0 #000');
		// THICK: 9% (never under two pixels) over the thin ring.
		const thick = lookShadow('thick').split(/, (?=calc\(|0 )/);
		expect(thick).toHaveLength(16);
		expect(thick[0]).toBe('calc(1 * max(2px, 0.09em)) 0 0 #000');
		expect(thick.slice(8)).toEqual(thin);
	});

	it('keeps the line clear of whatever is up on its side', () => {
		// A tablet's 800px picture: BOTTOM 7% (56), RAISED 18% (144), TOP 7%.
		const picture = 800;
		expect(lineClear('bottom', { picture })).toEqual({ edge: 'bottom', px: 56 });
		expect(lineClear('raised', { picture })).toEqual({ edge: 'bottom', px: 144 });
		expect(lineClear('top', { picture })).toEqual({ edge: 'top', px: 56 });
		// The controls up: 56 + 64 + 1 = 121px of bar, and 20 clear of it.
		expect(lineClear('bottom', { picture, bar: 121 })).toEqual({ edge: 'bottom', px: 141 });
		// RAISED already clears a tablet's bar, so it holds still.
		expect(lineClear('raised', { picture, bar: 121 })).toEqual({ edge: 'bottom', px: 144 });
		// SKIP INTRO 24px over the bar, 56 tall: its top at 201, 16 clear.
		expect(lineClear('bottom', { picture, bar: 121, offer: 201 })).toEqual({
			edge: 'bottom',
			px: 217
		});
		expect(lineClear('raised', { picture, bar: 121, offer: 201 }).px).toBe(217);
		// TOP drops under the 64px top bar, and nothing at the bottom moves it.
		expect(lineClear('top', { picture, top: 64 })).toEqual({ edge: 'top', px: 84 });
		expect(lineClear('top', { picture, bar: 121, offer: 400 })).toEqual({ edge: 'top', px: 56 });
		// A big picture's share beats the clearance.
		expect(lineClear('top', { picture: 2160, top: 64 }).px).toBe(151);
	});
});

describe('a host that turned the stream away, in words', () => {
	it('names the server and what its host did', () => {
		expect(hostLine('refused', 'Rosebay')).toBe('ROSEBAY · THE HOST REFUSED THIS VIDEO');
		expect(hostLine('limit', 'Tidewater')).toBe(
			'TIDEWATER · THE HOST IS OVER ITS LIMIT · TRY LATER'
		);
		// A source without hosters has one server and no name for it.
		expect(hostLine('not-video')).toBe('THE HOST SENT A PAGE, NOT A VIDEO');
	});

	it('is short enough for a row on a phone, beside STOPPED AT', () => {
		for (const kind of ['refused', 'limit', 'not-video'] as const)
			expect(hostShort(kind).length).toBeLessThanOrEqual('STOPPED AT 0:00'.length);
	});

	it('is read back out of a failed download, whatever the server is called, and nothing else is', () => {
		for (const kind of ['refused', 'limit', 'not-video'] as const)
			for (const server of ['', 'Rosebay', 'A · B'])
				expect(hostLineIn(hostLine(kind, server))).toBe(hostLine(kind));
		expect(hostLineIn('')).toBeNull();
		expect(hostLineIn('No server answered')).toBeNull();
		expect(hostLineIn('Error opening input: Server returned 5XX Server Error reply')).toBeNull();
	});

	it('counts the servers for NO SERVER, and says nothing when no host said', () => {
		expect(hostReasons([])).toBe('');
		expect(hostReasons([null, undefined])).toBe('');
		expect(hostReasons(['refused'])).toBe('1 was refused by its host');
		expect(hostReasons(['refused', 'limit', null])).toBe(
			'1 was refused by its host and 1 has a host over its limit'
		);
		expect(hostReasons(['limit', 'refused', 'not-video', 'refused', 'limit'])).toBe(
			'2 were refused by their hosts, 2 have hosts over their limits and 1 sent a page, not a video'
		);
	});
});

describe('an edition with no Node', () => {
	it('leaves hls.js as it was in the self-hosted player', () => {
		expect(hlsConfig(12, false)).toEqual({ startPosition: 12, maxBufferLength: 60 });
	});

	it('gives a segment that arrives all at once the time to, and asks again once', () => {
		const c = hlsConfig(12, true);
		expect(c).toMatchObject({ startPosition: 12, maxBufferLength: 60 });
		if (!('fragLoadPolicy' in c)) throw new Error('no policies');
		for (const policy of [
			c.manifestLoadPolicy,
			c.playlistLoadPolicy,
			c.keyLoadPolicy,
			c.fragLoadPolicy
		]) {
			// Past the player's own clock, which is the one to leave a silent server.
			expect(policy.default.maxTimeToFirstByteMs).toBeGreaterThan(STALL_S * 2000);
			expect(policy.default.maxLoadTimeMs).toBeGreaterThanOrEqual(
				policy.default.maxTimeToFirstByteMs
			);
			expect(policy.default.timeoutRetry.maxNumRetry).toBe(1);
			// A refusal is tried again as often as hls.js does, so it is named as soon.
			expect(policy.default.errorRetry.maxNumRetry).toBeGreaterThan(0);
		}
	});

	it('says why no clip can be marked: the edition before anything that may pass', () => {
		const here = { cuts: 'ffmpeg', kept: false, incognito: false, online: true } as const;
		expect(clipReason(here)).toBeNull();
		expect(clipReason({ ...here, incognito: true, online: false })).toBe('INCOGNITO');
		expect(clipReason({ ...here, online: false })).toBe('○ NEEDS THE WORKSTATION');
		expect(clipReason({ ...here, kept: true, online: false })).toBe('○ NEEDS THE WORKSTATION');
		expect(clipReason({ cuts: null, kept: true, incognito: true, online: false })).toBe(
			'NOT ON THIS PHONE'
		);
	});

	it('in a tab, a kept episode is clipped offline too, and a streamed one while the stream can be read', () => {
		const tab = { cuts: 'copy', kept: true, incognito: false, online: false } as const;
		expect(clipReason(tab)).toBeNull();
		expect(clipReason({ ...tab, online: true })).toBeNull();
		expect(clipReason({ ...tab, kept: false, online: true })).toBeNull();
		expect(clipReason({ ...tab, kept: false })).toBe('NOT KEPT HERE');
		expect(clipReason({ ...tab, kept: false, incognito: true })).toBe('INCOGNITO');
	});

	it('says it in the reader’s language, but for the line that names the workstation', () => {
		overwriteGetLocale(() => 'pt-BR');
		try {
			const tab = { cuts: 'copy', kept: false, incognito: false, online: false } as const;
			expect(clipReason(tab)).toBe('NÃO GUARDADO AQUI');
			expect(clipReason({ ...tab, incognito: true })).toBe('ANÔNIMO');
			expect(clipReason({ ...tab, cuts: null })).toBe('NÃO NESTE CELULAR');
			// words.ts' sentences are English on every screen (doc/I18N.md, "Limits").
			expect(clipReason({ ...tab, cuts: 'ffmpeg', online: false })).toBe('○ NEEDS THE WORKSTATION');
		} finally {
			overwriteGetLocale(() => 'en');
		}
	});
});

describe('the pickers never start an encode by themselves', () => {
	/** DOWNLOADED: the 1080p file, then its two lower qualities, each a converted copy. */
	const downloaded = [
		{ height: 1080 },
		{ height: 720, picture: 720 },
		{ height: 480, picture: 480 }
	];
	const heights = (encoding: boolean) => autoQualities(downloaded, encoding).map((q) => q.height);

	it('leave the lower qualities out unless an encode is already wanted', () => {
		expect(heights(false)).toEqual([1080]);
		expect(heights(true)).toEqual([1080, 720, 480]);
		// A stream's or a file's with none: all of them, either way.
		const stream: { height: number; picture?: number }[] = [{ height: 1080 }, { height: 720 }];
		expect(autoQualities(stream, false)).toEqual(stream);
		expect(autoQualities([], false)).toEqual([]);
	});

	it('start a phone, or a device capped at 720, on the file it decodes, and the file it cannot take on the cap', () => {
		// 720 on a phone: the 1080p file plays as it is, no 720 encode.
		expect(capIndex(heights(false), 720)).toBe(0);
		expect(capIndex(heights(false), 480)).toBe(0);
		expect(capIndex(heights(false), null)).toBe(0);
		// Its picture this device cannot take: the encode is wanted, at the cap.
		expect(capIndex(heights(true), 720)).toBe(1);
		expect(capIndex(heights(true), 480)).toBe(2);
		expect(capIndex(heights(true), null)).toBe(0);
	});

	it('keep NEVER LOWER’s fresh list and its moves off the lower qualities', () => {
		const sizes = (encoding: boolean) => [
			{ n: 1, heights: [1080, 720] },
			{ n: 0, heights: heights(encoding) }
		];
		// A fresh list under a 720 cap keeping 720: a stream's own 720, never an encode.
		expect(keepPick(sizes(false), 720, 720)).toEqual({ n: 1, i: 1 });
		// DOWNLOADED alone keeps 720 by its file, at 1080, never its 720 copy.
		expect(keepPick([{ n: 0, heights: heights(false) }], 720, 720)).toEqual({ n: 0, i: 0 });
		expect(keepServer([1, 0], 1, new Set(), sizes(false), 720, 720)).toEqual({ n: 0, i: 0 });
	});

	it('step a stall down among converted qualities only once one plays', () => {
		// The file stalls with no server left: no step to an encode; the panel's button names one.
		expect(stallStep([0], 0, new Set(), heights(false), 0)).toBeNull();
		expect(stallStep([], 0, new Set(), heights(true), 0)).toEqual({ quality: 1 });
		// The 720 copy plays and stalls: the 480 copy, then nothing.
		expect(stallStep([0], 0, new Set(), heights(true), 1)).toEqual({ quality: 2 });
		expect(stallStep([0], 0, new Set(), heights(true), 2)).toBeNull();
	});
});
