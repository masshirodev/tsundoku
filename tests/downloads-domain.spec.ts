import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { titleFold } from '$lib/i18n/format';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	KIND_TAB,
	kindAsked,
	kindsServed,
	sourcesOfKind
} from '../src/routes/downloads/search/source-kinds';
import { KINDS, SOURCE_FAMILIES, SOURCE_KINDS, type SourceFamily } from '$lib/library/kinds';
import {
	addedDetail,
	allToDownload,
	chapterStates,
	confirmLines,
	downloadCounts,
	downloadRow,
	downloadStatus,
	failedTitle,
	failedWhy,
	fileOpensOffline,
	fileQueueMeta,
	followQueue,
	highlight,
	keptMeta,
	keptStatus,
	keptView,
	mostlyHidden,
	nextToDownload,
	offlineNeeds,
	parseKey,
	previewConfirm,
	previewDownload,
	queuedStatus,
	queueView,
	roomWaitOf,
	roomWords,
	rowAction,
	sourcesToSearch,
	tooBigFree,
	tooBigHeading,
	tooBigRow,
	type KeptBook,
	type QueueItem,
	type QueueSeries
} from '$lib/library/downloads';

// The one block below calls the real downloader: the smallest database
// the other downloads specs use, in memory, before `db.ts` is first imported.
process.env.DATABASE_PATH = ':memory:';
const { getDb } = await import('$lib/server/db');
const downloads = await import('$lib/server/downloads');

/** Chapters 1–30: 1–10 on disk at 40 MB each, 1–5 read. */
const entries = Array.from({ length: 30 }, (_, i) => ({
	id: i + 1,
	number: i + 1,
	readAt: i < 5 ? 1 : null,
	available: i < 10,
	bytes: i < 10 ? 40_000_000 : 0,
	matter: '' as const
}));
const urls = new Map(entries.map((e) => [e.id, `/c/${e.number}`]));
const chapters = entries.map((e) => ({
	id: 1000 + e.number,
	url: `/c/${e.number}`,
	downloaded: false
}));
const item = (n: number, state: QueueItem['state'], extra: Partial<QueueItem> = {}): QueueItem => ({
	chapterId: 1000 + n,
	state,
	progress: 0,
	tries: 0,
	pageCount: 20,
	number: n,
	name: `Chapter ${n}`,
	key: 'mihon:1:/m',
	mangaId: 7,
	mangaTitle: 'The source’s title',
	...extra
});

describe('a chapter’s place in downloading', () => {
	const done = chapters.map((c) => (c.id === 1011 ? { ...c, downloaded: true } : c));
	const states = chapterStates(entries, urls, done, [
		item(12, 'QUEUED'),
		item(13, 'DOWNLOADING', { progress: 0.5 }),
		item(14, 'ERROR', { tries: 3 }),
		item(15, 'FINISHED')
	]);

	it('follows the file, then the source, then the queue', () => {
		expect(states.get(1)).toEqual({ kind: 'have' });
		expect(states.get(11)).toEqual({ kind: 'importing' });
		expect(states.get(12)).toEqual({ kind: 'queued', chapterId: 1012 });
		expect(states.get(13)).toMatchObject({ kind: 'downloading', page: 10, pages: 20 });
		expect(states.get(14)).toEqual({ kind: 'failed', chapterId: 1014, tries: 3 });
		expect(states.get(15)).toEqual({ kind: 'importing' });
		expect(states.get(16)).toEqual({ kind: 'none', chapterId: 1016 });
	});

	it('is nothing to ask for when the source doesn’t list the chapter', () => {
		const s = chapterStates(entries, urls, chapters.slice(0, 20), []);
		expect(s.get(25)).toEqual({ kind: 'none', chapterId: null });
		expect(rowAction(s.get(25))).toBeNull();
	});

	it('says FAILED with its tries, never a reason the queue doesn’t give', () => {
		expect(downloadStatus(states.get(14))).toBe('FAILED · 3 TRIES');
		expect(downloadStatus(states.get(14), true)).toBe('FAILED');
		expect(downloadStatus(states.get(13))).toBe('DOWNLOADING · 10 / 20');
		expect(downloadStatus(states.get(13), true)).toBe('10 / 20');
		expect(downloadStatus(states.get(12))).toBe('QUEUED');
		expect(downloadStatus(states.get(11))).toBe('IMPORTING');
		// No file and nothing under way: the row's own NOT DOWNLOADED stays.
		expect(downloadStatus(states.get(16))).toBeNull();
		expect(downloadStatus(states.get(1))).toBeNull();
	});

	it('a page count not fetched yet reads as a percentage', () => {
		const s = chapterStates(entries, urls, chapters, [
			item(13, 'DOWNLOADING', { progress: 0.25, pageCount: -1 })
		]);
		expect(downloadStatus(s.get(13))).toBe('DOWNLOADING · 25%');
	});

	it('a tap queues a row with no file and retries a failed one', () => {
		expect(rowAction(states.get(16))).toBe('queue');
		expect(rowAction(states.get(14))).toBe('retry');
		expect(rowAction(states.get(12))).toBeNull();
		expect(rowAction(states.get(1))).toBeNull();
	});
});

describe('NEXT 10 and ALL', () => {
	const states = chapterStates(entries, urls, chapters, [item(12, 'QUEUED'), item(14, 'ERROR')]);

	it('NEXT takes the next unread chapters with no file, skipping what’s under way', () => {
		expect(nextToDownload(entries, states)).toEqual([11, 13, 15, 16, 17, 18, 19, 20, 21, 22]);
	});

	it('ALL takes every one, and never a read chapter', () => {
		const read = entries.map((e) => (e.id === 20 ? { ...e, readAt: 1 } : e));
		expect(allToDownload(read, states)).not.toContain(20);
		expect(allToDownload(entries, states)).toHaveLength(18);
	});

	it('ALL asks with the span, the size at the series’ own average, and the queue', () => {
		const ids = allToDownload(entries, states);
		const c = confirmLines(entries, ids, 2316);
		expect(c.title).toBe('DOWNLOAD 18 CHAPTERS?');
		expect(c.lines).toEqual([
			'CH. 11 – 30 · EVERY UNREAD CHAPTER WITH NO FILE',
			'ABOUT 720 MB ON /MNT/HDD2 · 40 MB A CHAPTER IN THIS SERIES',
			'QUEUED BEHIND 2,316 CHAPTERS OF OTHER SERIES'
		]);
	});

	it('says when read chapters with no file are left out', () => {
		const read = entries.map((e) => (e.id === 20 ? { ...e, readAt: 1 } : e));
		expect(confirmLines(read, allToDownload(read, states), 0).lines).toContain(
			'READ CHAPTERS WITH NO FILE ARE LEFT OUT'
		);
	});
});

describe('the DOWNLOAD row', () => {
	const clock = () => '14:02';

	it('counts what’s missing and what’s under way, NEXT 10 in accent', () => {
		const states = chapterStates(entries, urls, chapters, [item(12, 'QUEUED'), item(14, 'ERROR')]);
		expect(downloadRow(entries, { kind: 'ok', states }, true, clock)).toEqual({
			a: '20 unread chapters not downloaded',
			b: '1 QUEUED · 1 FAILED · CH. 14 FAILED',
			cells: [
				{ label: 'NEXT 10', which: 'next', acc: true, dim: false },
				{ label: 'ALL 18', which: 'all', acc: false, dim: false }
			]
		});
	});

	it('is FIRST when nothing of the series is on disk, and one cell for ten or fewer', () => {
		const none = entries.slice(20).map((e) => ({ ...e, available: false, readAt: null }));
		const states = chapterStates(none, urls, chapters, []);
		expect(downloadRow(none, { kind: 'ok', states }, true, clock).cells).toEqual([
			{ label: 'FIRST 10', which: 'next', acc: true, dim: false }
		]);
	});

	it('keeps its cells, dimmed, when the engine isn’t answering or the device is offline', () => {
		const down = downloadRow(entries, { kind: 'down', since: 0 }, true, clock);
		expect(down.b).toBe('○ NOT ANSWERING · THE EXTENSION ENGINE ON THE WORKSTATION · SINCE 14:02');
		// The web edition's engine is in the tab (c1152).
		const downWeb = downloadRow(
			entries,
			{ kind: 'down', since: 0 },
			true,
			clock,
			null,
			clock,
			undefined,
			false,
			true
		);
		expect(downWeb.b).toBe('○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB · SINCE 14:02');
		expect(down.cells.every((c) => c.dim)).toBe(true);
		const states = chapterStates(entries, urls, chapters, []);
		const off = downloadRow(entries, { kind: 'ok', states }, false, clock);
		expect(off.b).toBe('○ OFFLINE · DOWNLOADING NEEDS THE WORKSTATION');
		expect(off.cells.map((c) => c.label)).toEqual(['NEXT 10', 'ALL 20']);
	});

	it('offers REFRESH where the series has a source, dimmed when it cannot be asked', () => {
		const states = chapterStates(entries, urls, chapters, []);
		expect(
			downloadRow(entries, { kind: 'ok', states }, true, clock, null, clock, undefined, true).cells
		).toEqual([
			{ label: 'NEXT 10', which: 'next', acc: true, dim: false },
			{ label: 'ALL 20', which: 'all', acc: false, dim: false },
			{ label: 'REFRESH', which: 'refresh', acc: false, dim: false }
		]);
		// A folder-scanned series has nothing to ask.
		expect(
			downloadRow(entries, { kind: 'ok', states }, true, clock).cells.map((c) => c.label)
		).toEqual(['NEXT 10', 'ALL 20']);
		const off = downloadRow(
			entries,
			{ kind: 'ok', states },
			false,
			clock,
			null,
			clock,
			undefined,
			true
		);
		expect(off.cells.map((c) => [c.label, c.dim])).toContainEqual(['REFRESH', true]);
	});

	it('puts the queue on the FILE line', () => {
		const states = chapterStates(entries, urls, chapters, [
			item(12, 'QUEUED'),
			item(13, 'DOWNLOADING'),
			item(14, 'ERROR')
		]);
		expect(fileQueueMeta(downloadCounts(entries, states))).toEqual(['2 QUEUED', '1 FAILED']);
	});
});

describe('DOWNLOAD on a preview', () => {
	it('offers FIRST and ALL as the library row does, and says it adds first', () => {
		const r = previewDownload(143);
		expect(r.a).toBe('143 unread chapters not downloaded');
		expect(r.b).toBe('ADDS IT TO YOUR LIBRARY FIRST · IT ASKS');
		expect(r.cells.map((c) => c.label)).toEqual(['FIRST 10', 'ALL 143']);
		expect(previewDownload(4).cells.map((c) => c.label)).toEqual(['FIRST 4']);
		expect(previewDownload(1, true).a).toBe('1 unwatched episode not downloaded');
	});
	it('has nothing to offer once a record has read it all, and says offline', () => {
		expect(previewDownload(0)).toMatchObject({ a: 'Nothing unread to download', cells: [] });
		expect(previewDownload(5, false, false).b).toBe(
			'○ OFFLINE · DOWNLOADING NEEDS THE WORKSTATION'
		);
	});
	it('asks in its own words, with what it will download', () => {
		const c = previewConfirm('Solo Leveling', 143, 'next');
		expect(c.title).toBe('DOWNLOADING ADDS IT TO YOUR LIBRARY');
		expect(c.lines).toEqual([
			'SOLO LEVELING GOES INTO YOUR LIBRARY, WHERE DOWNLOADS ARE KEPT.',
			'THEN ITS FIRST 10 UNREAD CHAPTERS DOWNLOAD.',
			'UNDO ON ITS PAGE TAKES IT OUT AGAIN, UNTIL ONE HAS DOWNLOADED.'
		]);
		expect(c.confirm).toBe('ADD AND DOWNLOAD');
		expect(previewConfirm('x', 1200, 'all', true).lines[1]).toBe(
			'THEN ALL 1,200 UNWATCHED EPISODES DOWNLOAD.'
		);
	});
	it('the ADDED band says what was queued, or that the queue did not answer', () => {
		expect(addedDetail(12, null)).toBe('12 CHAPTERS · NONE DOWNLOADED');
		expect(addedDetail(12, '10')).toBe('12 CHAPTERS · 10 DOWNLOADING');
		expect(addedDetail(12, '0')).toBe('12 CHAPTERS · NONE DOWNLOADED');
		expect(addedDetail(1, 'down', true)).toBe(
			'1 EPISODE · NOT QUEUED · DOWNLOADING ISN’T ANSWERING'
		);
	});
});

describe('the queue', () => {
	const series: Record<string, QueueSeries> = {
		'mihon:1:/m': { id: 1, title: 'Kingdom', hidden: false, cover: null, hue: 20 },
		'mihon:1:/h': { id: 2, title: 'Natsu no Owari ni', hidden: true, cover: null, hue: 330 }
	};
	const of = (k: string) => series[k] ?? null;
	const items = [
		item(1, 'DOWNLOADING', { progress: 0.5 }),
		item(2, 'QUEUED'),
		item(3, 'ERROR', { tries: 3 }),
		item(9, 'QUEUED', { key: 'mihon:1:/h', mangaId: 8 }),
		item(10, 'ERROR', { key: 'mihon:1:/h', mangaId: 8 }),
		item(4, 'QUEUED', { key: 'mihon:1:/new', mangaId: 9, mangaTitle: 'Not imported yet' }),
		item(5, 'FINISHED')
	];

	it('groups by series in the queue’s order, failures apart', () => {
		const v = queueView(items, of, true);
		expect(v.groups.map((g) => [g.title, g.count, g.span, g.active])).toEqual([
			['Kingdom', 2, 'CH. 1 – 2', true],
			['Natsu no Owari ni', 1, 'CH. 9', false],
			['Not imported yet', 1, 'CH. 4', false]
		]);
		expect(v.failures.map((f) => f.chapterId)).toEqual([1003, 1010]);
		expect(v.downloading?.chapterId).toBe(1001);
		expect(v.queued).toBe(4);
	});

	it('tells an episode’s failure from a chapter’s, as its groups are told', () => {
		const v = queueView(
			[
				item(3, 'ERROR', { tries: 3 }),
				item(7, 'ERROR', { key: 'aniyomi:2:/show', mangaId: 5, mangaTitle: 'A Show' }),
				item(8, 'QUEUED', { key: 'aniyomi:2:/show', mangaId: 5, mangaTitle: 'A Show' })
			],
			of,
			true
		);
		expect(v.failures.map((f) => [f.chapterId, f.episodes])).toEqual([
			[1003, false],
			[1007, true]
		]);
		expect(v.groups.map((g) => [g.title, g.episodes])).toEqual([['A Show', true]]);
	});

	it('with reveal off, neither names nor counts a hidden series, nor one not imported yet', () => {
		const v = queueView(items, of, false);
		expect(v.groups.map((g) => g.title)).toEqual(['Kingdom']);
		expect(v.failures.map((f) => f.chapterId)).toEqual([1003]);
		expect(v.queued).toBe(2);
	});

	it('a queue of hidden series alone reads as empty', () => {
		const v = queueView([item(9, 'QUEUED', { key: 'mihon:1:/h', mangaId: 8 })], of, false);
		expect(v).toEqual({
			downloading: null,
			downloadingEpisode: null,
			failures: [],
			groups: [],
			queued: 0
		});
	});
});

describe('a failure’s title line', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const said = () =>
		[
			{ number: 9, name: 'The Ninth', episodes: true },
			{ number: 14, name: 'A Chapter', episodes: false },
			{ number: 2.5, name: '', episodes: true },
			{ number: -1, name: 'Special', episodes: true },
			{ number: -1, name: '', episodes: true },
			{ number: -1, name: 'Extra', episodes: false },
			{ number: -1, name: '', episodes: false }
		].map((f) => failedTitle({ title: 'Tidewait Show', ...f }));

	it('names an episode by its episode number and a chapter by its chapter number, in both languages', () => {
		expect(said()).toEqual([
			'Tidewait Show · Episode 9',
			'Tidewait Show · Chapter 14',
			'Tidewait Show · Episode 2.5',
			// With no number, its name; an episode with neither says its series alone.
			'Tidewait Show · Special',
			'Tidewait Show',
			'Tidewait Show · Extra',
			'Tidewait Show · Chapter'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'Tidewait Show · Episódio 9',
			'Tidewait Show · Capítulo 14',
			// `formatNumber`'s, as the screen's spans and opened rows write it: a point in either language.
			'Tidewait Show · Episódio 2.5',
			'Tidewait Show · Special',
			'Tidewait Show',
			'Tidewait Show · Extra',
			'Tidewait Show · Capítulo'
		]);
	});
});

describe('what an opened group’s row waits for', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));

	it('reads a size only on a row that waits for room, and only a whole number of bytes', () => {
		expect(roomWaitOf({ failure: 'full', error: '26214400' })).toEqual({ need: 26214400 });
		// The novel lane and a lane held by a refused write write none.
		expect(roomWaitOf({ failure: 'full', error: '' })).toEqual({ need: null });
		expect(roomWaitOf({ failure: 'full', error: 'no room' })).toEqual({ need: null });
		expect(roomWaitOf({ failure: 'full', error: '0' })).toEqual({ need: null });
		// What another failure's error holds is never a size.
		expect(roomWaitOf({ failure: '', error: '' })).toBeNull();
		expect(roomWaitOf({ failure: 'down', error: '26214400' })).toBeNull();
		expect(roomWaitOf({ failure: 'source', error: '26214400' })).toBeNull();
	});

	it('the series screen’s row says the same of a queued state its lane marked, in both languages', () => {
		const said = () => [
			downloadStatus({ kind: 'queued', chapterId: 1, room: { need: 1_200_000_000 } }),
			downloadStatus({ kind: 'queued', chapterId: 1, room: { need: 1_200_000_000 } }, true),
			downloadStatus({ kind: 'queued', chapterId: 1, room: { need: null } }),
			downloadStatus({ kind: 'queued', chapterId: 1, room: { need: null } }, true),
			downloadStatus({ kind: 'queued', chapterId: 1 }),
			downloadStatus({ kind: 'queued', chapterId: 1 }, true)
		];
		// The short form is the narrowest, NO ROOM alone (the series screen's
		// lists choose among `roomWords` by their row's width).
		expect(said()).toEqual([
			'NO ROOM · WAITS FOR 1.2 GB',
			'NO ROOM',
			'NO ROOM',
			'NO ROOM',
			'QUEUED',
			'QUEUED'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'SEM ESPAÇO · AGUARDA 1,2 GB',
			'SEM ESPAÇO',
			'SEM ESPAÇO',
			'SEM ESPAÇO',
			'NA FILA',
			'NA FILA'
		]);
	});

	it('gives a room-waiting row its three lengths, longest first, in both languages', () => {
		const said = () => [roomWords({ need: 1_200_000_000 }), roomWords({ need: null })];
		expect(said()).toEqual([
			{ long: 'NO ROOM · WAITS FOR 1.2 GB', mid: 'NO ROOM · 1.2 GB', none: 'NO ROOM' },
			{ long: 'NO ROOM', mid: 'NO ROOM', none: 'NO ROOM' }
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			{ long: 'SEM ESPAÇO · AGUARDA 1,2 GB', mid: 'SEM ESPAÇO · 1,2 GB', none: 'SEM ESPAÇO' },
			{ long: 'SEM ESPAÇO', mid: 'SEM ESPAÇO', none: 'SEM ESPAÇO' }
		]);
	});

	it('says QUEUED, NO ROOM, or NO ROOM · WAITS FOR the size, shorter on a phone, in both languages', () => {
		const said = () => [
			queuedStatus(null),
			queuedStatus({ need: null }),
			queuedStatus({ need: 1_200_000_000 }),
			queuedStatus({ need: 26_214_400 }, true),
			queuedStatus({ need: null }, true),
			queuedStatus(null, true)
		];
		expect(said()).toEqual([
			'QUEUED',
			'NO ROOM',
			'NO ROOM · WAITS FOR 1.2 GB',
			'NO ROOM · 26.2 MB',
			'NO ROOM',
			'QUEUED'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'NA FILA',
			'SEM ESPAÇO',
			'SEM ESPAÇO · AGUARDA 1,2 GB',
			'SEM ESPAÇO · 26,2 MB',
			'SEM ESPAÇO',
			'NA FILA'
		]);
	});
});

describe('a server’s books kept offline', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const orchard = {
		id: 4,
		title: 'Quiet Orchard',
		hidden: false,
		cover: null,
		hue: 80,
		opens: true
	};
	const harbor = { id: 9, title: 'Lantern Harbor', hidden: true, cover: 3, hue: 200, opens: false };
	const book = (entryId: number, extra: Partial<KeptBook> = {}): KeptBook => ({
		entryId,
		label: String(entryId),
		name: `Book ${entryId}`,
		state: 'queued',
		tries: 0,
		got: 0,
		total: null,
		series: orchard,
		keeping: { at: 0, of: 3 },
		...extra
	});

	it('groups them by series, each where its first book stands, its books in the queue’s order', () => {
		const groups = keptView([
			book(7, { series: harbor, keeping: null, state: 'failed', tries: 3 }),
			book(1, { state: 'downloading', got: 5, total: 10 }),
			book(2),
			book(8, { series: harbor, keeping: null, state: 'too-big', tries: 1 }),
			book(3)
		]);
		// Harbor's first book stands first, though its id is the larger.
		expect(
			groups.map((g) => [g.series.id, g.books.map((b) => b.entryId), g.active, g.failed])
		).toEqual([
			[9, [7, 8], false, 2],
			[4, [1, 2, 3], true, 0]
		]);
		expect(groups[0].series).toEqual(harbor);
		expect(groups[1].keeping).toEqual({ at: 0, of: 3 });
		expect(keptView([])).toEqual([]);
	});

	it('says KEEPING BOOK n OF m as the series page does, else how many failed, in both languages', () => {
		expect(keptMeta({ keeping: { at: 0, of: 3 }, failed: 0 })).toBe('KEEPING BOOK 1 OF 3');
		expect(keptMeta({ keeping: { at: 1, of: 3 }, failed: 1 })).toBe('KEEPING BOOK 2 OF 3');
		expect(keptMeta({ keeping: null, failed: 2 })).toBe('2 FAILED');
		overwriteGetLocale(() => 'pt-BR');
		expect(keptMeta({ keeping: { at: 1, of: 1200 }, failed: 0 })).toBe(
			'GUARDANDO O LIVRO 2 DE 1.200'
		);
	});

	it('says each book’s state, and TOO BIG for the room each edition’s downloads may use', () => {
		const said = (disk: boolean, short = false) =>
			[
				book(1),
				book(2, { state: 'downloading', got: 12_400_000, total: 40_000_000 }),
				book(3, { state: 'downloading', got: 4_200_000 }),
				book(4, { state: 'failed', tries: 3 }),
				book(5, { state: 'too-big', tries: 1 })
			].map((b) => keptStatus(b, disk, short));
		// A tab and THIS PHONE: the browser's share.
		expect(said(false)).toEqual([
			'QUEUED',
			'12.4 OF 40 MB',
			'4.2 MB',
			'FAILED · 3 TRIES',
			'TOO BIG FOR THIS BROWSER’S SHARE'
		]);
		// A computer: the disk's room.
		expect(said(true)[4]).toBe('TOO BIG FOR THE ROOM LEFT ON THE DISK');
		expect(said(true, true)[4]).toBe('TOO BIG');
		expect(said(false, true)[4]).toBe('TOO BIG');
		overwriteGetLocale(() => 'pt-BR');
		expect(said(true)).toEqual([
			'NA FILA',
			'12,4 DE 40 MB',
			'4,2 MB',
			'FALHOU · 3 TENTATIVAS',
			'GRANDE DEMAIS PARA O ESPAÇO LIVRE NO DISCO'
		]);
		expect(said(false)[4]).toBe('GRANDE DEMAIS PARA A COTA DESTE NAVEGADOR');
	});

	it('says TOO BIG in one place for every screen: the disk’s room on a computer, the browser’s share elsewhere, in both languages', () => {
		// A server's row and /downloads' (long, and a phone's short), the book's
		// own page (its heading, with the file's size, and how much is free):
		// each edition's words, whoever draws them.
		// The heading's size comes written, as the page's load writes it.
		const screens = (disk: boolean, size = '1.2 GB') => ({
			row: tooBigRow(disk),
			short: tooBigRow(disk, true),
			heading: tooBigHeading(disk, size),
			free: tooBigFree(disk, 340_000_000),
			unknown: tooBigFree(disk, null)
		});
		// A computer: the disk.
		expect(screens(true)).toEqual({
			row: 'TOO BIG FOR THE ROOM LEFT ON THE DISK',
			short: 'TOO BIG',
			heading: 'Too big for the room left on the disk · 1.2 GB',
			free: 'ABOUT 340 MB LEFT ON THE DISK · NOTHING KEPT HALF-WAY',
			unknown: 'NOTHING KEPT HALF-WAY'
		});
		// A tab and THIS PHONE: the browser's share, as before.
		expect(screens(false)).toEqual({
			row: 'TOO BIG FOR THIS BROWSER’S SHARE',
			short: 'TOO BIG',
			heading: 'Too big for this browser’s share · 1.2 GB',
			free: 'ABOUT 340 MB OF THE SHARE IS FREE · NOTHING KEPT HALF-WAY',
			unknown: 'NOTHING KEPT HALF-WAY'
		});
		// The free line's size is a size as the rows write one, 0 B included.
		expect(tooBigFree(true, 1_250_000_000)).toBe(
			'ABOUT 1.3 GB LEFT ON THE DISK · NOTHING KEPT HALF-WAY'
		);
		expect(tooBigFree(false, 0)).toBe('ABOUT 0 B OF THE SHARE IS FREE · NOTHING KEPT HALF-WAY');
		// /downloads' row is the same words.
		const big: KeptBook = book(5, { state: 'too-big', tries: 1 });
		for (const disk of [true, false])
			for (const short of [true, false])
				expect(keptStatus(big, disk, short)).toBe(tooBigRow(disk, short));

		overwriteGetLocale(() => 'pt-BR');
		expect(screens(true, '1,2 GB')).toEqual({
			row: 'GRANDE DEMAIS PARA O ESPAÇO LIVRE NO DISCO',
			short: 'GRANDE DEMAIS',
			heading: 'Grande demais para o espaço livre no disco · 1,2 GB',
			free: 'CERCA DE 340 MB LIVRES NO DISCO · NADA GUARDADO PELA METADE',
			unknown: 'NADA GUARDADO PELA METADE'
		});
		expect(screens(false, '1,2 GB')).toEqual({
			row: 'GRANDE DEMAIS PARA A COTA DESTE NAVEGADOR',
			short: 'GRANDE DEMAIS',
			heading: 'Grande demais para a cota deste navegador · 1,2 GB',
			free: 'CERCA DE 340 MB DA COTA ESTÁ LIVRE · NADA GUARDADO PELA METADE',
			unknown: 'NADA GUARDADO PELA METADE'
		});
		// A Portuguese size takes a comma.
		expect(tooBigFree(true, 1_250_000_000)).toBe(
			'CERCA DE 1,3 GB LIVRES NO DISCO · NADA GUARDADO PELA METADE'
		);
	});
});

describe('why a failed download failed', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const notYet = (error: string) => failedWhy({ failure: 'not-yet', error });

	it('says a way of sending video a tab doesn’t keep yet, its prefix taken off, as the host’s line is said', () => {
		expect(
			notYet('Not kept in a tab yet: an HLS of MPEG-TS segments isn’t kept in a tab yet')
		).toBe('AN HLS OF MPEG-TS SEGMENTS ISN’T KEPT IN A TAB YET');
		// A reason written without the prefix is said whole.
		expect(notYet('an HLS encrypted with AES-128 isn’t kept in a tab yet')).toBe(
			'AN HLS ENCRYPTED WITH AES-128 ISN’T KEPT IN A TAB YET'
		);
		// The server's English in both languages, upper-cased by the language read.
		overwriteGetLocale(() => 'pt-BR');
		expect(
			notYet('Not kept in a tab yet: a host that sends a large video whole isn’t kept in a tab yet')
		).toBe('A HOST THAT SENDS A LARGE VIDEO WHOLE ISN’T KEPT IN A TAB YET');
	});

	it('says nothing for an empty reason, and decides by the failure, never by the words', () => {
		expect(notYet('')).toBeNull();
		expect(notYet('Not kept in a tab yet: ')).toBeNull();
		// The same words under another failure are no not-yet reason.
		expect(
			failedWhy({ failure: 'source', error: 'Not kept in a tab yet: an HLS isn’t kept' })
		).toBeNull();
		// A host's refusal is said as before, whatever failure carried it.
		expect(failedWhy({ failure: 'source', error: 'KWIK · THE HOST REFUSED THIS VIDEO' })).toBe(
			'THE HOST REFUSED THIS VIDEO'
		);
		expect(failedWhy({ failure: 'source', error: 'ffmpeg exited with code 1' })).toBeNull();
	});

	it('takes off the prefix the episode lane writes, word for word', () => {
		// The writer is anime/download.ts' `keepWithoutFfmpeg`; a change to its
		// words would leave the prefix on every line.
		expect(readFileSync('src/lib/server/anime/download.ts', 'utf8')).toContain(
			'`Not kept in a tab yet: ${err.message}`'
		);
	});
});

describe('keys', () => {
	it('only a Mihon series keyed by its URL is one its source can be asked about', () => {
		expect(parseKey('mihon:6247824327199706550:/series/x')).toEqual({
			sourceId: '6247824327199706550',
			url: '/series/x'
		});
		expect(parseKey('mihon-dir:Asura/X')).toBeNull();
		expect(parseKey('hentoid:12')).toBeNull();
		expect(parseKey(null)).toBeNull();
	});
});

describe('FOLLOW on the DOWNLOAD row', () => {
	const clock = () => '14:02';
	const ago = () => '2 H AGO';

	it('ends the row as FOLLOW, and as FOLLOWING ✓ in accent once on', () => {
		const states = chapterStates(entries, urls, chapters, []);
		const off = downloadRow(entries, { kind: 'ok', states }, true, clock, {
			on: false,
			checked: null
		});
		expect(off.cells.map((c) => [c.label, c.acc])).toEqual([
			['NEXT 10', true],
			['ALL 20', false],
			['FOLLOW', false]
		]);
		const on = downloadRow(
			entries,
			{ kind: 'ok', states },
			true,
			clock,
			{ on: true, checked: 1 },
			ago
		);
		expect(on.cells.at(-1)).toEqual({
			label: 'FOLLOWING ✓',
			which: 'unfollow',
			acc: true,
			dim: false
		});
	});

	it('caught up and followed, FOLLOWING is the only cell and says when it last looked', () => {
		const all = entries.map((e) => ({ ...e, available: true }));
		const states = chapterStates(all, urls, chapters, []);
		expect(
			downloadRow(all, { kind: 'ok', states }, true, clock, { on: true, checked: 1 }, ago)
		).toEqual({
			a: 'Every unread chapter downloaded or on its way',
			b: 'FOLLOWING · NEW CHAPTERS DOWNLOAD AS THEY APPEAR · CHECKED 2 H AGO',
			cells: [{ label: 'FOLLOWING ✓', which: 'unfollow', acc: true, dim: false }]
		});
	});

	it('is dimmed with the rest when the engine isn’t answering', () => {
		const r = downloadRow(entries, { kind: 'down', since: 0 }, true, clock, {
			on: false,
			checked: null
		});
		expect(r.cells.at(-1)).toMatchObject({ label: 'FOLLOW', dim: true });
	});
});

describe('which chapters FOLLOW queues', () => {
	const at = 1_000;
	const ch = (id: number, fetchedAt: number, downloaded = false) => ({
		id,
		url: `/c/${id}`,
		fetchedAt,
		downloaded
	});

	it('only what Suwayomi fetched after following, not downloaded, queued or read', () => {
		const list = [ch(1, 500), ch(2, 1500), ch(3, 1500, true), ch(4, 1500), ch(5, 1500)];
		expect(followQueue(list, at, new Set([4]), new Set(['/c/5']))).toEqual([2]);
	});

	it('never more than the cap in one run', () => {
		const many = Array.from({ length: 80 }, (_, i) => ch(i + 1, 2000));
		expect(followQueue(many, at, new Set(), new Set())).toHaveLength(50);
	});
});

describe('searching the sources', () => {
	const installed = [
		{ id: '1', name: 'Asura Scans' },
		{ id: '2', name: 'Toonily' },
		{ id: '3', name: 'MangaDex (DE)' },
		{ id: '4', name: 'Webtoons' }
	];
	const use = new Map([
		['1', { series: 130, hidden: 0 }],
		['2', { series: 124, hidden: 110 }],
		['4', { series: 2, hidden: 1 }]
	]);

	it('asks the sources the library reads from, a mostly hidden one only with reveal on', () => {
		expect(sourcesToSearch(installed, use, false).map((s) => s.id)).toEqual(['1', '4']);
		expect(sourcesToSearch(installed, use, true).map((s) => s.id)).toEqual(['1', '2', '4']);
	});

	it('asks what BROWSE lists too, so a new library’s search asks someone', () => {
		// Nothing read yet: MangaDex (DE) is listed (an extension in no chosen language).
		expect(sourcesToSearch(installed, new Map(), false, new Set(['3'])).map((s) => s.id)).toEqual([
			'3'
		]);
		// Listed, but mostly hidden here: still only with reveal on.
		expect(sourcesToSearch(installed, use, false, new Set(['2'])).map((s) => s.id)).toEqual([
			'1',
			'4'
		]);
	});

	it('mostly hidden is more than half', () => {
		expect(mostlyHidden({ series: 2, hidden: 1 })).toBe(false);
		expect(mostlyHidden({ series: 17, hidden: 14 })).toBe(true);
	});

	it('highlights the query where it is, and compares titles loosely', () => {
		expect(highlight('The Lindenborough Heir Returns', 'lindenborough')).toEqual({
			pre: 'The ',
			mid: 'Lindenborough',
			post: ' Heir Returns'
		});
		expect(highlight('Kingdom', 'linden')).toEqual({ pre: 'Kingdom', mid: '', post: '' });
		expect(titleFold('The Spark in Your Eyes!')).toBe(titleFold('the spark in your  eyes'));
		expect(titleFold('Pokémon')).toBe('pokemon');
	});
});

describe('DOWNLOAD FIRST 10 on a series', () => {
	const db = getDb();
	const root = Number(
		db.prepare(`INSERT INTO roots (name, path, hidden) VALUES ('Manga', '/nowhere', 0)`).run()
			.lastInsertRowid
	);
	let n = 0;
	/** An Aniyomi series of [count] unread episodes with no file, and nothing queued. */
	const show = (count: number) => {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key, source, in_library)
					VALUES (?, ?, 'anime', 0, ?, 'AnimePahe', 1)`
				)
				.run(root, `First Ten ${++n}`, `aniyomi:1:/first-ten-${n}`).lastInsertRowid
		);
		const put = db.prepare(
			`INSERT INTO entries (series_id, position, label, added_at, source_url, season, episode_number, available)
			VALUES (?, ?, ?, 0, ?, 1, ?, 0)`
		);
		for (let e = 1; e <= count; e++) put.run(id, e, `Episode ${e}`, `/ep/${e}`, e);
		return {
			id,
			entries: (
				db
					.prepare(
						`SELECT id, position AS number, read_at AS readAt, available, 0 AS bytes, '' AS matter
						FROM entries WHERE series_id = ? ORDER BY position`
					)
					.all(id) as {
					id: number;
					number: number;
					readAt: number | null;
					available: number;
					bytes: number;
					matter: '';
				}[]
			).map((e) => ({ ...e, available: e.available === 1 }))
		};
	};
	const queued = (id: number) =>
		db
			.prepare(`SELECT q.entry_id FROM download_queue q WHERE q.series_id = ? ORDER BY q.entry_id`)
			.all(id) as { entry_id: number }[];

	it('queues the first ten once, and counts them as already under way on the next press', async () => {
		// A part with more than ten unread, file-less entries: the count is tested
		// past its own size, which is what FIRST 10 gets wrong when it means NEXT.
		const { id, entries } = show(12);
		expect(await downloads.queueSeries(id, entries, 'first')).toEqual({
			queued: 10,
			missing: 0,
			already: 0
		});
		expect(queued(id).map((q) => q.entry_id)).toEqual(entries.slice(0, 10).map((e) => e.id));
		// The second press: the same ten, already under way, and entry 11 untouched.
		expect(await downloads.queueSeries(id, entries, 'first')).toEqual({
			queued: 0,
			missing: 0,
			already: 10
		});
		expect(queued(id).map((q) => q.entry_id)).not.toContain(entries[10].id);
	});

	it('does the same at exactly ten', async () => {
		const { id, entries } = show(10);
		expect(await downloads.queueSeries(id, entries, 'first')).toEqual({
			queued: 10,
			missing: 0,
			already: 0
		});
		expect(await downloads.queueSeries(id, entries, 'first')).toEqual({
			queued: 0,
			missing: 0,
			already: 10
		});
	});
});

describe('SEARCH THE SOURCES’ KIND band', () => {
	const src = (id: string, kind: (typeof KINDS)[number] | null) => ({
		id,
		name: id,
		lang: 'en',
		kind
	});
	// Every family's own kind, as `kindOfSource` gives it: a Mihon source, an
	// LNReader plugin, an Aniyomi extension; and one the engine has no row for.
	const sources = [
		src('a', SOURCE_KINDS.aniyomi),
		src('m1', SOURCE_KINDS.mihon),
		src('n', SOURCE_KINDS.lnreader),
		src('m2', SOURCE_KINDS.mihon),
		src('x', null)
	];

	it('offers the kinds a source serves, in the registry’s order, and no other', () => {
		const served = kindsServed(sources);
		expect(served).toEqual(KINDS.filter((k) => served.includes(k)));
		expect(new Set(served)).toEqual(new Set(Object.values(SOURCE_KINDS)));
		expect(kindsServed([src('m', SOURCE_KINDS.mihon)])).toEqual([SOURCE_KINDS.mihon]);
		expect(kindsServed([src('x', null)])).toEqual([]);
	});

	// The whole domain, written out rather than derived from the registry the
	// code reads: every library kind against each source family alone, and
	// against all of them.
	const ASKS: Record<SourceFamily | 'every', Record<(typeof KINDS)[number], string | null>> = {
		mihon: {
			manga: 'manga',
			manhwa: 'manga',
			doujin: 'manga',
			novel: null,
			anime: null,
			movie: null,
			show: null
		},
		lnreader: {
			manga: null,
			manhwa: null,
			doujin: null,
			novel: 'novel',
			anime: null,
			movie: null,
			show: null
		},
		aniyomi: {
			manga: null,
			manhwa: null,
			doujin: null,
			novel: null,
			anime: 'anime',
			movie: 'anime',
			show: 'anime'
		},
		every: {
			manga: 'manga',
			manhwa: 'manga',
			doujin: 'manga',
			novel: 'novel',
			anime: 'anime',
			movie: 'anime',
			show: 'anime'
		}
	};

	it('a library kind asks the source kind serving its medium, for every kind and family', () => {
		for (const family of SOURCE_FAMILIES) {
			const served = kindsServed([src('s', SOURCE_KINDS[family])]);
			for (const k of KINDS)
				expect([family, k, kindAsked(k, served)]).toEqual([family, k, ASKS[family][k]]);
		}
		const served = kindsServed(sources);
		for (const k of KINDS) expect([k, kindAsked(k, served)]).toEqual([k, ASKS.every[k]]);
		// No source at all asks nothing, whatever the library is filtered to.
		for (const k of KINDS) expect(kindAsked(k, [])).toBeNull();
	});

	it('what a `?kind=` resolved to asks the same kind again', () => {
		const served = kindsServed(sources);
		for (const k of KINDS) {
			const once = kindAsked(k, served);
			expect(kindAsked(once, served)).toBe(once);
		}
	});

	it('a word that is no kind is ALL, on a box that serves every kind', () => {
		const served = kindsServed(sources);
		for (const word of [null, '', 'ANIME', 'MANHWA', 'mihon', 'manhwas', 'constructor'])
			expect([word, kindAsked(word, served)]).toEqual([word, null]);
	});

	it('asks a kind’s own sources, in their order, and every source under ALL', () => {
		expect(sourcesOfKind(sources, SOURCE_KINDS.mihon).map((s) => s.id)).toEqual(['m1', 'm2']);
		expect(sourcesOfKind(sources, SOURCE_KINDS.aniyomi).map((s) => s.id)).toEqual(['a']);
		expect(sourcesOfKind(sources, null).map((s) => s.id)).toEqual(['a', 'm1', 'n', 'm2', 'x']);
		// A source with no kind is asked under ALL only.
		for (const k of KINDS) expect(sourcesOfKind(sources, k).some((s) => s.id === 'x')).toBe(false);
	});

	it('names every kind, so a kind added to the registry needs its word here', () => {
		for (const k of KINDS) expect(KIND_TAB[k]).toMatch(/^[A-Z]+$/);
	});
});

describe('the words and rules where the server is the reader’s own device', () => {
	it('say what is out of reach: the workstation, or the internet', () => {
		expect(offlineNeeds(false)).toBe('DOWNLOADING NEEDS THE WORKSTATION');
		expect(offlineNeeds(true)).toBe('DOWNLOADING NEEDS THE INTERNET');
		expect(previewDownload(3, false, false).b).toBe(
			'○ OFFLINE · DOWNLOADING NEEDS THE WORKSTATION'
		);
		expect(previewDownload(3, false, false, true).b).toBe(
			'○ OFFLINE · DOWNLOADING NEEDS THE INTERNET'
		);
	});

	it('ALL says where the files go, and a computer’s words stay', () => {
		const entries = [
			{ id: 1, number: 1, readAt: null, available: true, bytes: 1_000_000, matter: '' as const },
			{ id: 2, number: 2, readAt: null, available: false, bytes: 0, matter: '' as const }
		];
		expect(confirmLines(entries, [2], 0).lines[1]).toMatch(/^ABOUT .+ ON \/MNT\/HDD2 · /);
		expect(confirmLines(entries, [2], 0, 'ON THIS DEVICE').lines[1]).toMatch(
			/^ABOUT .+ ON THIS DEVICE · /
		);
		expect(confirmLines([entries[1]], [2], 0).lines[1]).toBe(
			'SIZE UNKNOWN · NOTHING OF THIS SERIES IS ON DISK YET'
		);
		expect(confirmLines([entries[1]], [2], 0, 'ON THIS DEVICE').lines[1]).toBe(
			'SIZE UNKNOWN · NOTHING OF THIS SERIES IS ON THIS DEVICE YET'
		);
	});

	it('a chapter whose file is here opens offline; one read online, or on a computer, does not', () => {
		expect(fileOpensOffline({ available: true }, true)).toBe(true);
		expect(fileOpensOffline({ available: true, online: false }, true)).toBe(true);
		expect(fileOpensOffline({ available: true, online: true }, true)).toBe(false);
		expect(fileOpensOffline({ available: false }, true)).toBe(false);
		expect(fileOpensOffline(null, true)).toBe(false);
		expect(fileOpensOffline({ available: true }, false)).toBe(false);
	});
});
