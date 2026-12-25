import { describe, expect, it } from 'vitest';
import { markThroughFacts } from '../src/routes/series/[id]/posted-facts';
import {
	addedMonth,
	bookMeta,
	booksCount,
	isBookSeries,
	isVolumeSeries,
	bulkCounts,
	continueAction,
	continueCta,
	currentEntry,
	defaultDirection,
	effectiveDirection,
	entryAtFraction,
	entryStatus,
	entryTitle,
	fileMeta,
	findByNumber,
	listCount,
	listRows,
	notReadYet,
	openingOf,
	parseDirection,
	parseTag,
	railTicks,
	rangeBetween,
	seriesMeta,
	tagGroups,
	volumeMeta,
	volumePlace,
	volumesIn,
	type SeriesEntry
} from '$lib/library/series';
import { SerialSaves } from '../src/lib/serial-saves';

/** A series of `n` chapters, the first `read` finished, the next one open at page `page`. */
function chapters(n: number, read: number, page: number | null = null, pages = 54): SeriesEntry[] {
	return Array.from({ length: n }, (_, i) => {
		const number = i + 1;
		const done = number <= read;
		const open = page !== null && number === read + 1;
		return {
			id: 1000 + number,
			number,
			label: `Ch. ${number}`,
			title: '',
			readAt: done ? 1 : null,
			lastPosition: open ? page - 1 : null,
			lastOpenedAt: open ? 100 : done ? 1 : null,
			pageCount: pages,
			file: `Chapter ${number}.cbz`,
			bytes: 16_000_000,
			rating: 0 as const,
			favourite: false,
			addedAt: number,
			coverPage: null,
			available: true,
			locator: '',
			matter: '' as const,
			lastOffset: null,
			volume: '',
			originSource: '',
			tags: []
		};
	});
}

describe('direction', () => {
	it('defaults by kind: manhwa scrolls, manga and doujin read right to left, novels page', () => {
		expect(defaultDirection('manhwa')).toBe('vertical');
		expect(defaultDirection('manga')).toBe('rtl');
		expect(defaultDirection('doujin')).toBe('rtl');
		expect(defaultDirection('novel')).toBe('paged');
	});

	it('uses the chosen direction only when it fits the kind', () => {
		expect(effectiveDirection({ kind: 'manga', direction: 'ltr' })).toBe('ltr');
		expect(effectiveDirection({ kind: 'manga', direction: null })).toBe('rtl');
		// A novel cannot read right to left page images; fall back.
		expect(effectiveDirection({ kind: 'novel', direction: 'rtl' })).toBe('paged');
		expect(parseDirection('scroll', 'novel')).toBe('scroll');
		expect(parseDirection('scroll', 'manga')).toBeUndefined();
	});
});

describe('the list', () => {
	// The design's own example: 612 chapters, 387 read, Ch. 388 open at p. 12.
	const long = chapters(612, 387, 12);

	it('folds everything read before the last two chapters', () => {
		const rows = listRows(long);
		expect(rows[0]).toEqual({ type: 'fold', from: 1, to: 385, count: 385 });
		const first = rows[1];
		expect(first.type === 'entry' && first.entry.number).toBe(386);
		const current = rows.find((r) => r.type === 'entry' && r.state === 'progress');
		expect(current?.type === 'entry' && current.entry.number).toBe(388);
		expect(rows).toHaveLength(1 + 612 - 385);
	});

	it('does not fold when there is too little to fold, or when expanded', () => {
		expect(listRows(chapters(10, 3, 5)).some((r) => r.type === 'fold')).toBe(false);
		expect(listRows(long, { expanded: true })).toHaveLength(612);
	});

	it('flips to newest first with the fold at the bottom', () => {
		const rows = listRows(long, { descending: true });
		expect(rows[0].type === 'entry' && rows[0].entry.number).toBe(612);
		expect(rows[rows.length - 1].type).toBe('fold');
	});

	it('counts and labels', () => {
		expect(listCount(long)).toBe('612 · 387 READ');
		const cur = currentEntry(long)!;
		expect(entryStatus(cur, 'progress', 'manhwa')).toBe('P. 12 / 54');
		expect(entryStatus(cur, 'progress', 'manhwa', true)).toBe('P. 12');
		expect(entryStatus(long[0], 'read', 'manhwa')).toBe('READ');
		expect(entryTitle({ ...long[387], title: 'Ashes at Veyne' }, 'manhwa')).toBe(
			'Chapter 388 - Ashes at Veyne'
		);
		expect(entryTitle({ ...long[211], title: 'The Commission' }, 'novel')).toBe(
			'212 — The Commission'
		);
		expect(entryTitle({ ...long[12], label: 'Vol. 13' }, 'novel')).toBe('Vol. 13');
	});
});

describe('continue', () => {
	it('names the open chapter and the page', () => {
		expect(continueAction({ kind: 'manhwa', entries: chapters(612, 387, 12) })).toMatchObject({
			label: 'CONTINUE',
			meta: 'CH. 388 · P. 12 OF 54',
			short: 'CH. 388'
		});
	});

	it('starts an untouched series and rereads a finished one', () => {
		expect(continueAction({ kind: 'manga', entries: chapters(10, 0) }).label).toBe('START');
		expect(continueAction({ kind: 'manga', entries: chapters(10, 10) }).label).toBe('READ AGAIN');
	});

	it('reads a doujin as a book, from its last page', () => {
		const book = chapters(1, 0, 18, 30);
		expect(continueAction({ kind: 'doujin', entries: book })).toMatchObject({
			label: 'READ FROM P. 18',
			meta: '30 PAGES'
		});
	});

	it('gives a novel its percentage', () => {
		const novel = chapters(591, 211, 38, 100);
		expect(continueAction({ kind: 'novel', entries: novel }).meta).toBe('CH. 212 · 38%');
	});

	it('refuses a server’s book not read here yet, for every cell that opens it (notReadYet)', () => {
		const [a, b] = chapters(2, 0);
		const away = { ...a, available: false };
		// Only a book with no file here, listed as not read yet, is refused.
		expect(notReadYet(away, [away.id])).toBe(true);
		expect(notReadYet({ ...away, available: true }, [away.id])).toBe(false);
		expect(notReadYet(away, [b.id])).toBe(false);
		expect(notReadYet(away, [])).toBe(false);
		// Nothing to continue (everything read) refuses nothing.
		expect(notReadYet(null, [away.id])).toBe(false);
	});
});

describe('CONTINUE, decided once for the panel and the bar (continueCta)', () => {
	const [first, second] = chapters(2, 0);
	const step = (entry: SeriesEntry | null) => ({
		label: 'START',
		meta: 'CH. 1',
		short: 'CH. 1',
		entry
	});
	const plain = { outline: false, anime: false, readOnline: false, notYet: [] as number[] };
	/** A book folded from two editions, opening in the second, whose pages run one behind the base's. */
	const folded = (at: number | null, read = false) => ({
		editions: [
			{ entryId: 1, base: true, rows: [] },
			{
				entryId: 2,
				base: false,
				// 1-based pages, base (a) to edition (b): the edition lacks the base's first.
				rows: [
					{ a: 1, b: null },
					{ a: 2, b: 1 },
					{ a: 3, b: 2 }
				]
			}
		],
		opens: 2,
		at,
		read
	});

	it('a chapter with a file opens it, and the bar says its short words', () => {
		expect(continueCta({ ...plain, action: step(first), editions: null })).toEqual({
			opens: first.id,
			label: 'START',
			short: 'CH. 1',
			dimmed: null,
			whole: false,
			stop: 'link'
		});
		// No short words: the label stands in.
		expect(
			continueCta({ ...plain, action: { ...step(first), short: '' }, editions: null }).short
		).toBe('START');
	});

	it('a folded book opens its opening edition, READ FROM P. n while begun and not read', () => {
		const book = folded(2);
		expect(openingOf(book)).toEqual({ edition: book.editions[1], at: 1 });
		const go = continueCta({ ...plain, action: step(second), editions: book });
		expect(go).toEqual({
			opens: 2,
			label: 'READ FROM P. 2',
			short: 'READ FROM P. 2',
			dimmed: null,
			whole: false,
			stop: 'link'
		});
		// Never begun, or read: the series' own words, still the edition.
		expect(continueCta({ ...plain, action: step(second), editions: folded(null) })).toMatchObject({
			opens: 2,
			label: 'START'
		});
		expect(
			continueCta({ ...plain, action: step(second), editions: folded(2, true) })
		).toMatchObject({ opens: 2, label: 'START' });
		// Its file or a server's listing does not matter: the edition is what opens.
		const away = { ...second, available: false };
		expect(
			continueCta({ ...plain, action: step(away), editions: book, notYet: [away.id] })
		).toMatchObject({ opens: 2, dimmed: null });
	});

	it('a chapter with no file is NO FILE and opens nothing, unless it reads online or streams', () => {
		const away = { ...first, available: false };
		expect(continueCta({ ...plain, action: step(away), editions: null })).toEqual({
			opens: null,
			label: 'START',
			short: 'NO FILE',
			dimmed: 'no-file',
			whole: false,
			stop: 'inert'
		});
		expect(
			continueCta({ ...plain, readOnline: true, action: step(away), editions: null })
		).toMatchObject({ opens: away.id, dimmed: null });
		expect(
			continueCta({ ...plain, anime: true, action: step(away), editions: null })
		).toMatchObject({ opens: away.id, dimmed: null });
	});

	it('a server’s book not read here yet is NOT READ YET, even read online', () => {
		const away = { ...first, available: false };
		expect(
			continueCta({
				...plain,
				readOnline: true,
				notYet: [away.id],
				action: step(away),
				editions: null
			})
		).toEqual({
			opens: null,
			label: 'START',
			short: 'NOT READ YET',
			dimmed: 'not-yet',
			whole: false,
			stop: 'inert'
		});
	});

	it('a server’s book sent whole opens its download, only while it reads online and is not kept', () => {
		const away = { ...first, available: false };
		const whole = [away.id];
		expect(
			continueCta({ ...plain, readOnline: true, whole, action: step(away), editions: null })
		).toEqual({
			opens: away.id,
			label: 'START',
			short: 'CH. 1',
			dimmed: null,
			whole: true,
			stop: 'link'
		});
		// Offline, or its server gone, nothing reads it: NO FILE, as before.
		expect(continueCta({ ...plain, whole, action: step(away), editions: null })).toMatchObject({
			opens: null,
			dimmed: 'no-file',
			whole: false
		});
		// Kept since the page was drawn: the reader, not the download.
		expect(
			continueCta({ ...plain, readOnline: true, whole, action: step(first), editions: null })
		).toMatchObject({ opens: first.id, whole: false });
		// NOT READ YET is asked first, whatever else the book is.
		expect(
			continueCta({
				...plain,
				readOnline: true,
				whole,
				notYet: whole,
				action: step(away),
				editions: null
			})
		).toMatchObject({ opens: null, dimmed: 'not-yet', whole: false });
		// Another book sent whole is not this one; a page held from before the field has none.
		expect(
			continueCta({
				...plain,
				readOnline: true,
				whole: [second.id],
				action: step(away),
				editions: null
			})
		).toMatchObject({ opens: away.id, whole: false });
		expect(
			continueCta({ ...plain, readOnline: true, action: step(away), editions: null })
		).toMatchObject({ opens: away.id, whole: false });
		// A folded book opens its edition, never a download.
		expect(
			continueCta({
				...plain,
				readOnline: true,
				whole: [2],
				action: step(away),
				editions: folded(null)
			})
		).toMatchObject({ opens: 2, whole: false });
	});

	it('the outline opens nothing and says CONTINUE, whatever it stands on', () => {
		expect(
			continueCta({ ...plain, outline: true, action: step(first), editions: folded(2) })
		).toEqual({
			opens: null,
			label: 'CONTINUE',
			short: 'CONTINUE',
			dimmed: null,
			whole: false,
			stop: 'none'
		});
	});

	it('nothing to continue opens nothing, is not dimmed, and is not a stop', () => {
		// No entries, or a film with none: the bar's ▶ is neither a link nor an
		// inert stop, as at the base, rather than a focusable cell that opens nothing.
		expect(continueCta({ ...plain, action: step(null), editions: null })).toMatchObject({
			opens: null,
			dimmed: null,
			stop: 'none'
		});
	});
});

describe('selection and jumping', () => {
	const list = chapters(20, 5);

	it('selects a range whichever end was tapped first', () => {
		expect(rangeBetween(list, 1003, 1006)).toEqual([1003, 1004, 1005, 1006]);
		expect(rangeBetween(list, 1006, 1003)).toEqual([1003, 1004, 1005, 1006]);
		expect(rangeBetween(list, 1003, 9999)).toEqual([]);
	});

	it('counts what each bulk action would change', () => {
		expect(bulkCounts(list, new Set([1004, 1005, 1006, 1007]))).toEqual({
			markRead: 2,
			markUnread: 2
		});
	});

	it('finds a typed number, or the next one after it', () => {
		const gappy = list.filter((e) => e.number !== 7);
		expect(findByNumber(gappy, 7)?.number).toBe(8);
		expect(findByNumber(gappy, 999)?.number).toBe(20);
		expect(findByNumber(gappy, Number.NaN)).toBeNull();
	});

	it('maps the rail to entries and ticks the ends and round numbers', () => {
		const long = chapters(612, 0);
		expect(entryAtFraction(long, 0)?.number).toBe(1);
		expect(entryAtFraction(long, 1)?.number).toBe(612);
		expect(railTicks(long).map((t) => t.label)).toEqual([
			'1',
			'100',
			'200',
			'300',
			'400',
			'500',
			'612'
		]);
	});
});

describe('metadata', () => {
	it('writes the meta line in the design voice', () => {
		expect(seriesMeta({ kind: 'manhwa', source: 'mihon', status: 'ongoing', entries: [] })).toBe(
			'MANHWA · MIHON · ONGOING'
		);
		expect(
			seriesMeta({ kind: 'doujin', source: 'hentoid', status: '', entries: chapters(1, 0) })
		).toBe('DOUJIN · HENTOID · 1 BOOK');
	});

	it('groups tags by namespace, the useful ones first, and counts the rest', () => {
		const { groups, more } = tagGroups(
			[
				{ namespace: 'language', value: 'korean' },
				{ namespace: 'genre', value: 'action' },
				{ namespace: 'genre', value: 'fantasy' },
				{ namespace: 'artist', value: 'Seo Haram' },
				{ namespace: 'source', value: 'mihon' },
				{ namespace: 'zzz', value: 'a' },
				{ namespace: 'zzz', value: 'b' }
			],
			4
		);
		expect(groups.map((g) => g.namespace)).toEqual(['genre', 'artist', 'language', 'source']);
		expect(groups[0].values).toEqual(['action', 'fantasy']);
		expect(more).toBe(2);
	});

	it('hands back the namespaces past the cap in order, counting their values', () => {
		const ns = ['genre', 'circle', 'artist', 'language', 'source', 'alpha', 'zeta'];
		const tags = ns.flatMap((namespace, i) =>
			Array.from({ length: i + 1 }, (_, v) => ({ namespace, value: `${namespace}${v}` }))
		);
		const { groups, rest, more } = tagGroups(tags);
		expect(groups.map((g) => g.namespace)).toEqual(ns.slice(0, 4));
		expect(rest.map((g) => g.namespace)).toEqual(['source', 'alpha', 'zeta']);
		expect(rest.at(-1)!.values).toEqual(
			tags.filter((t) => t.namespace === 'zeta').map((t) => t.value)
		);
		expect(more).toBe(5 + 6 + 7);
		// Nothing is lost between the two halves.
		expect([...groups, ...rest].flatMap((g) => g.values).sort()).toEqual(
			tags.map((t) => t.value).sort()
		);
	});

	it('has nothing to open at exactly four namespaces, or with no tags', () => {
		const four = ['genre', 'circle', 'artist', 'language'].map((namespace) => ({
			namespace,
			value: 'x'
		}));
		expect(tagGroups(four)).toMatchObject({ rest: [], more: 0 });
		expect(tagGroups(four).groups).toHaveLength(4);
		expect(tagGroups([])).toEqual({ groups: [], rest: [], more: 0 });
	});

	it('parses namespace:value, refusing a malformed namespace', () => {
		expect(parseTag('artist:Seo Haram')).toEqual({ namespace: 'artist', value: 'Seo Haram' });
		expect(parseTag('/ Genre: isekai ')).toEqual({ namespace: 'genre', value: 'isekai' });
		expect(parseTag('oneshot')).toEqual({ namespace: '', value: 'oneshot' });
		expect(parseTag('bad ns:x')).toBeNull();
		expect(parseTag('artist:')).toBeNull();
	});

	it('summarises the files by type and size', () => {
		expect(fileMeta(chapters(612, 0))).toBe('612 CBZ · 9.8 GB');
	});
});

describe('a series of books', () => {
	const books = chapters(6, 3, 12, 30).map((e, i) => ({ ...e, title: `Kaori Mama ${i + 1}` }));
	const doujins = { kind: 'doujin' as const, entries: books };

	it('is a doujin series of two or more books, never one', () => {
		expect(isBookSeries(doujins)).toBe(true);
		expect(isBookSeries({ kind: 'doujin', entries: books.slice(0, 1) })).toBe(false);
		expect(isBookSeries({ kind: 'manga', entries: books })).toBe(false);
	});

	// An extra is not a book, as FORM and `isSingleton` already
	// say (doc/FILTERS.md); this screen's question answers the same way.
	it('does not count an extra beside a single book as a second book', () => {
		const book = books.slice(0, 1);
		const extra = { ...books[1], matter: 'back' as const };
		expect(isBookSeries({ kind: 'doujin', entries: [...book, extra] })).toBe(false);
		expect(isBookSeries({ kind: 'doujin', entries: [...books.slice(0, 2), extra] })).toBe(true);
	});

	it('continues at the book in progress, naming it by position', () => {
		expect(continueAction(doujins)).toMatchObject({
			label: 'CONTINUE',
			meta: 'BOOK 4 · P. 12 OF 30',
			short: 'BOOK 4'
		});
		expect(seriesMeta({ ...doujins, source: 'hentoid', status: '' })).toBe(
			'DOUJIN SERIES · 6 BOOKS'
		);
		expect(booksCount(books)).toBe('6 · 3 READ');
	});

	it('writes each tile’s meta line', () => {
		const cur = currentEntry(books);
		expect(bookMeta(books[0], cur)).toEqual({ text: '30 P · READ', state: 'read' });
		expect(bookMeta(books[3], cur)).toMatchObject({ text: 'P. 12 / 30', state: 'progress' });
		expect(bookMeta(books[4], cur)).toEqual({ text: '30 P', state: 'unread' });
		expect(addedMonth(Date.UTC(2023, 4, 9))).toBe('2023-05');
	});
});

describe('formatNumber', () => {
	it('writes a chapter number as people do, whatever precision it was stored at', async () => {
		const { formatNumber } = await import('$lib/library/series');
		expect(formatNumber(2.0999999046325684)).toBe('2.1');
		expect(formatNumber(2.200000047683716)).toBe('2.2');
		expect(formatNumber(41)).toBe('41');
		expect(formatNumber(12.5)).toBe('12.5');
	});
});

describe('volumes of a novel', () => {
	/** Two books of 12 chapters each, grouped: the first read through, the second at chapter 3. */
	function volumes(): SeriesEntry[] {
		return chapters(24, 14, 3).map((e, i) => ({
			...e,
			file: i < 12 ? 'Vol 1.epub' : 'Vol 2.epub',
			volume: i < 12 ? 'Frieren: Volume 1' : 'Frieren: Volume 2',
			matter: i === 0 || i === 12 ? ('front' as const) : ('' as const)
		}));
	}

	it('heads each volume in CONTENTS, with its own matter and one current entry', () => {
		const rows = listRows(volumes());
		const heads = rows.filter((r) => r.type === 'volume');
		expect(heads.map((h) => h.label)).toEqual(['VOL. 1', 'VOL. 2']);
		expect(heads.map((h) => h.title)).toEqual(['Frieren: Volume 1', 'Frieren: Volume 2']);
		expect(heads.map((h) => volumeMeta(h))).toEqual([
			'11 CHAPTERS · 11 READ',
			'11 CHAPTERS · 1 READ'
		]);
		const sections = rows.filter((r) => r.type === 'section');
		expect(sections.map((r) => r.label)).toEqual(['FRONT MATTER', 'FRONT MATTER']);
		expect(
			new Set(rows.filter((r) => r.type === 'volume' || r.type === 'section').map((r) => r.key))
				.size
		).toBe(4);
		expect(rows.filter((r) => r.type === 'entry' && r.state === 'progress')).toHaveLength(1);
		// The volume being read holds the only fold; the first is shown whole.
		expect(rows.filter((r) => r.type === 'fold')).toHaveLength(0);
		expect(rows.filter((r) => r.type === 'entry')).toHaveLength(24);
	});

	it('is a series of volumes only with two or more books', () => {
		expect(isVolumeSeries({ kind: 'novel', entries: volumes() })).toBe(true);
		expect(isVolumeSeries({ kind: 'novel', entries: chapters(5, 0) })).toBe(false);
		expect(
			isVolumeSeries({ kind: 'novel', entries: volumes().filter((e) => e.file === 'Vol 1.epub') })
		).toBe(false);
	});

	it('places an entry by its volume and its chapter inside that volume, matter not counted', () => {
		const entries = volumes();
		const series = { kind: 'novel' as const, entries };
		// Each volume's front matter is no chapter; the second volume's first chapter is CH. 1.
		expect(volumePlace(series, entries[0])).toEqual({ volume: 1, chapter: null, of: 11 });
		expect(volumePlace(series, entries[1])).toEqual({ volume: 1, chapter: 1, of: 11 });
		expect(volumePlace(series, entries[11])).toEqual({ volume: 1, chapter: 11, of: 11 });
		expect(volumePlace(series, entries[12])).toEqual({ volume: 2, chapter: null, of: 11 });
		expect(volumePlace(series, entries[13])).toEqual({ volume: 2, chapter: 1, of: 11 });
		expect(volumePlace(series, entries[23])).toEqual({ volume: 2, chapter: 11, of: 11 });
		// Never past the head's own count, for every entry in the series.
		for (const e of entries) {
			const p = volumePlace(series, e)!;
			expect(p.chapter ?? 0).toBeLessThanOrEqual(p.of);
		}
		// Not grouped, or not in the series: no place.
		expect(volumePlace({ kind: 'novel', entries: chapters(5, 0) }, { id: 1001 })).toBeNull();
		expect(volumePlace(series, { id: 1 })).toBeNull();
		expect(
			volumePlace(
				{ kind: 'novel', entries: entries.filter((e) => e.file === 'Vol 1.epub') },
				entries[1]
			)
		).toBeNull();
	});

	it('keeps a volume whole when only some of it is downloaded, and apart from the next', () => {
		const row = (id: number, volume: string, file: string, available: boolean) => ({
			...chapters(1, 0)[0],
			id,
			volume,
			file,
			available
		});
		const runs = (entries: SeriesEntry[]) => volumesIn(entries).map((v) => v.map((e) => e.id));
		expect(
			runs([
				row(1, 'One', '', false),
				row(2, 'One', 'One.epub', true),
				row(3, 'One', '../folder', false),
				row(4, 'Two', '../folder', false),
				row(5, 'Two', '', false),
				row(6, 'Three', '', false)
			])
		).toEqual([[1, 2, 3], [4, 5], [6]]);
		// Two books of one title are two, and so is one whose file is gone for now.
		expect(
			runs([
				row(1, 'Same', 'a.epub', true),
				row(2, 'Same', 'b.epub', true),
				row(3, 'Same', 'c.pdf', false)
			])
		).toEqual([[1], [2], [3]]);
		// With no titles at all it is one, whatever the files.
		expect(runs([row(1, '', '', false), row(2, '', 'a.epub', true)])).toEqual([[1, 2]]);
	});

	it('tells two books of one title apart by the novel each came from, where both know it', () => {
		const row = (
			id: number,
			file: string,
			available: boolean,
			originKey?: string | null
		): SeriesEntry => ({
			...chapters(1, 0)[0],
			id,
			volume: 'Same',
			file,
			available,
			...(originKey === undefined ? {} : { originKey })
		});
		const runs = (entries: SeriesEntry[]) => volumesIn(entries).map((v) => v.map((e) => e.id));
		// Two online novels a source names alike, nothing downloaded: two volumes.
		expect(
			runs([row(1, '', false, 'ln:a'), row(2, '', false, 'ln:a'), row(3, '', false, 'ln:b')])
		).toEqual([[1, 2], [3]]);
		// The first downloaded whole and the next not: its last entry has a file, the next none.
		expect(
			runs([
				row(1, 'a.epub', true, 'ln:a'),
				row(2, 'a.epub', true, 'ln:a'),
				row(3, '', false, 'ln:b'),
				row(4, '', false, 'ln:b')
			])
		).toEqual([
			[1, 2],
			[3, 4]
		]);
		// Some of one book downloaded and the rest not is still one book.
		expect(runs([row(1, '', false, 'ln:a'), row(2, 'a.epub', true, 'ln:a')])).toEqual([[1, 2]]);
		// With no keys (a group made before they were kept) the title decides, as it always did.
		expect(runs([row(1, '', false), row(2, '', false, null), row(3, 'a.epub', true)])).toEqual([
			[1, 2, 3]
		]);
		// A key on one side only never splits: the chapter is told by its title.
		expect(runs([row(1, '', false, 'ln:a'), row(2, '', false)])).toEqual([[1, 2]]);
		expect(runs([row(1, '', false), row(2, '', false, 'ln:b')])).toEqual([[1, 2]]);
		// One key and two titles stay two: a series with a key of its own lends it to every
		// entry that has none, so a shared key never joins what the titles keep apart.
		expect(
			runs([row(1, '', false, 'ln:a'), { ...row(2, 'b.epub', true, 'ln:a'), volume: 'Other' }])
		).toEqual([[1], [2]]);
		// Two files keep the file rule, whatever their keys say.
		expect(runs([row(1, 'a.epub', true, 'ln:a'), row(2, 'a.epub', true, 'ln:b')])).toEqual([
			[1, 2]
		]);
	});

	it('CONTINUE names the volume and counts the chapter inside it, not across the series', () => {
		const entries = volumes();
		// The 15th entry: the second volume's second chapter, three pages into 54.
		expect(continueAction({ kind: 'novel', entries })).toMatchObject({
			label: 'CONTINUE',
			meta: 'VOL. 2 · CH. 2 · 6%',
			short: 'VOL. 2 · CH. 2',
			entry: { id: 1015 }
		});
		// Unstarted, it starts on the first volume's first chapter, past its front matter.
		const fresh = entries.map((e) => ({
			...e,
			readAt: null,
			lastOpenedAt: null,
			lastPosition: null
		}));
		expect(continueAction({ kind: 'novel', entries: fresh })).toMatchObject({
			label: 'START',
			meta: 'VOL. 1 · CH. 1',
			short: 'VOL. 1 · CH. 1',
			entry: { id: 1002 }
		});
	});

	it('a series that is not grouped keeps the entry’s own label', () => {
		expect(continueAction({ kind: 'novel', entries: chapters(24, 14, 3) })).toMatchObject({
			meta: 'CH. 15 · 6%',
			short: 'CH. 15'
		});
		// One volume alone is not a series of volumes.
		const one = volumes().filter((e) => e.file === 'Vol 2.epub');
		expect(continueAction({ kind: 'novel', entries: one })).toMatchObject({
			meta: 'CH. 15 · 6%',
			short: 'CH. 15'
		});
		// Nor is a manga whose chapters name a volume: its kind groups no volumes.
		expect(continueAction({ kind: 'manga', entries: volumes() })).toMatchObject({
			short: 'CH. 15'
		});
	});

	it('a volume of nothing but matter has no chapter number: the volume and the label', () => {
		const matter = volumes().map((e) => ({
			...e,
			matter: 'front' as const,
			label: e.number % 2 ? 'Cover' : 'Afterword',
			readAt: null,
			lastOpenedAt: null,
			lastPosition: null
		}));
		expect(continueAction({ kind: 'novel', entries: matter })).toMatchObject({
			label: 'START',
			meta: 'VOL. 1 · COVER',
			short: 'VOL. 1 · COVER',
			entry: { id: 1001 }
		});
	});
});

describe('SerialSaves: one save in flight per field, the last tap winning', () => {
	/** A save the test answers by hand, in any order it likes. */
	function held() {
		const order: string[] = [];
		const answers = new Map<string, (ok: boolean) => void>();
		const save = (name: string) => () => {
			order.push(`sent ${name}`);
			return new Promise<boolean>((done) =>
				answers.set(name, (ok) => {
					order.push(`answered ${name}`);
					done(ok);
				})
			);
		};
		const answer = (name: string, ok = true) => answers.get(name)!(ok);
		return { order, save, answer, sent: (name: string) => answers.has(name) };
	}
	const tick = () => new Promise((r) => setTimeout(r, 0));

	it('a second tap waits for the first to answer, and only the second is the latest', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', h.save('1'));
		const two = q.run('fav:1', h.save('0'));
		await tick();
		expect(h.sent('0')).toBe(false);
		h.answer('1');
		expect(await one).toMatchObject({ ok: true, latest: false, earlierStored: false });
		await tick();
		expect(h.sent('0')).toBe(true);
		expect(q.pending('fav:1')).toBe(true);
		h.answer('0');
		expect(await two).toMatchObject({ ok: true, latest: true, earlierStored: true });
		expect(h.order).toEqual(['sent 1', 'answered 1', 'sent 0', 'answered 0']);
		// Pending until the latest says its reload is done.
		expect(q.pending('fav:1')).toBe(true);
		q.settle('fav:1');
		expect(q.pending('fav:1')).toBe(false);
	});

	it('a save handed to the outbox ends its turn queued: neither stored nor failed', async () => {
		const q = new SerialSaves();
		const turn = await q.run('fav:1', async () => 'queued' as const);
		expect(turn).toMatchObject({ ok: false, queued: true, latest: true });
		q.settle('fav:1');
		expect(q.pending('fav:1')).toBe(false);
		// A stored or failed save is never queued.
		expect(await q.run('fav:1', async () => true)).toMatchObject({ ok: true, queued: false });
		q.settle('fav:1');
		expect(await q.run('fav:1', async () => false)).toMatchObject({ ok: false, queued: false });
	});

	it('three taps: the first and the third are sent, in order; the second, superseded before its turn, never is', async () => {
		const q = new SerialSaves();
		const h = held();
		const turns = ['5', '7', '2'].map((n) => q.run('rating:1', h.save(n)));
		await tick();
		h.answer('5');
		await tick();
		expect(h.sent('7')).toBe(false);
		h.answer('2');
		const got = await Promise.all(turns);
		expect(got.map((t) => ({ ok: t.ok, latest: t.latest }))).toEqual([
			{ ok: true, latest: false },
			{ ok: false, latest: false },
			{ ok: true, latest: true }
		]);
		expect(h.order).toEqual(['sent 5', 'answered 5', 'sent 2', 'answered 2']);
		// 5 went through before 2's turn: a failing 2 would reload before naming it.
		expect(got[2].earlierStored).toBe(true);
	});

	it('a queued save superseded before its turn is not sent, and a skipped one is no earlier store', async () => {
		const q = new SerialSaves();
		const h = held();
		const a = q.run('fav:1', h.save('a'));
		const b = q.run('fav:1', h.save('b'));
		const c = q.run('fav:1', h.save('c'));
		await tick();
		h.answer('a', false);
		expect((await b).ok).toBe(false);
		expect(h.sent('b')).toBe(false);
		await tick();
		h.answer('c', false);
		expect(await a).toMatchObject({ ok: false, latest: false });
		expect(await c).toMatchObject({ ok: false, latest: true, earlierStored: false });
		expect(h.order).toEqual(['sent a', 'answered a', 'sent c', 'answered c']);
	});

	it('a first save that fails does not stop the second, and the second does not hear of an earlier store', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', h.save('1'));
		const two = q.run('fav:1', h.save('0'));
		await tick();
		h.answer('1', false);
		expect((await one).ok).toBe(false);
		await tick();
		h.answer('0', false);
		expect(await two).toMatchObject({ ok: false, latest: true, earlierStored: false });
	});

	it('a save that throws is not stored and still lets the next one run', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', () => Promise.reject(new Error('offline')));
		const two = q.run('fav:1', h.save('0'));
		expect(await one).toMatchObject({ ok: false, latest: false, earlierStored: false });
		await tick();
		h.answer('0');
		expect((await two).ok).toBe(true);
	});

	it('keys are independent: FAV does not wait for the rating, nor one series for another', async () => {
		const q = new SerialSaves();
		const h = held();
		void q.run('rating:1', h.save('r'));
		void q.run('fav:1', h.save('f'));
		void q.run('rating:2', h.save('r2'));
		await tick();
		expect([h.sent('r'), h.sent('f'), h.sent('r2')]).toEqual([true, true, true]);
	});

	it('a tap after the last settled starts a fresh burst, which has heard of no earlier store', async () => {
		const q = new SerialSaves();
		const h = held();
		const a = q.run('fav:1', h.save('a'));
		const b = q.run('fav:1', h.save('b'));
		await tick();
		h.answer('a');
		await tick();
		h.answer('b');
		expect((await b).earlierStored).toBe(true);
		await a;
		q.settle('fav:1');
		const c = q.run('fav:1', h.save('c'));
		await tick();
		h.answer('c', false);
		expect(await c).toMatchObject({ ok: false, latest: true, earlierStored: false });
	});

	it('a tap during the latest turn’s reload is not sent until that turn settles, and its failure is the newest’s', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', h.save('1'));
		await tick();
		h.answer('1');
		const first = await one;
		expect(first).toMatchObject({ ok: true, latest: true });
		expect(first.newer()).toBe(false);
		// A tap during the first's reload: queued, not sent.
		const two = q.run('fav:1', h.save('0'));
		await tick();
		await tick();
		expect(h.sent('0')).toBe(false);
		// The first's caller asks after its reload: a newer tap came, so the band and the clear are not its.
		expect(first.newer()).toBe(true);
		q.settle('fav:1');
		expect(q.pending('fav:1')).toBe(true);
		await tick();
		expect(h.sent('0')).toBe(true);
		h.answer('0', false);
		const second = await two;
		// The newest, failing, with no tap after it: its band must show.
		expect(second).toMatchObject({ ok: false, latest: true, earlierStored: false });
		expect(second.newer()).toBe(false);
		expect(q.pending('fav:1')).toBe(true);
		q.settle('fav:1');
		expect(q.pending('fav:1')).toBe(false);
		expect(second.newer()).toBe(false);
		expect(h.order).toEqual(['sent 1', 'answered 1', 'sent 0', 'answered 0']);
	});

	it('a turn whose caller settles it from a finally lets the next save go even when its reload throws', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', h.save('1'));
		await tick();
		h.answer('1');
		await one;
		const two = q.run('fav:1', h.save('0'));
		const reload = async () => {
			try {
				await Promise.reject(new Error('reload failed'));
			} finally {
				q.settle('fav:1');
			}
		};
		await expect(reload()).rejects.toThrow('reload failed');
		await tick();
		expect(h.sent('0')).toBe(true);
		h.answer('0');
		expect((await two).latest).toBe(true);
		q.settle('fav:1');
		expect(q.pending('fav:1')).toBe(false);
	});

	it('a tap after the whole burst settled is newer than every turn of it', async () => {
		const q = new SerialSaves();
		const h = held();
		const one = q.run('fav:1', h.save('1'));
		await tick();
		h.answer('1');
		const first = await one;
		q.settle('fav:1');
		expect(first.newer()).toBe(false);
		void q.run('fav:1', h.save('0'));
		expect(first.newer()).toBe(true);
	});
});

describe('markThroughFacts: what an UNDO of MARK READ THROUGH may post back', () => {
	const own = new Set([1, 2]);
	const facts = { at: 500, places: [{ id: 1, place: 7, offset: 12 }] };

	it('takes a whole answer of this series, a never-opened place included', () => {
		expect(markThroughFacts(facts, own)).toEqual(facts);
		const unopened = { at: 500, places: [{ id: 2, place: null, offset: null }] };
		expect(markThroughFacts(unopened, own)).toEqual(unopened);
	});

	it('refuses anything else: nothing is written on a claim', () => {
		for (const bad of [
			null,
			[],
			'x',
			{},
			{ at: 500 },
			{ at: 500, places: [] },
			{ at: 'x', places: facts.places },
			{ at: Number.NaN, places: facts.places },
			{ at: 500, places: 'x' },
			{ at: 500, places: [null] },
			{ at: 500, places: [{}] },
			{ at: 500, places: [{ id: 'x', place: 1, offset: 0 }] },
			{ at: 500, places: [{ id: 0, place: 1, offset: 0 }] },
			{ at: 500, places: [{ id: 1, place: -1, offset: 0 }] },
			{ at: 500, places: [{ id: 1, place: 1.5, offset: 0 }] },
			{ at: 500, places: [{ id: 1, place: 1 }] },
			{ at: 500, places: [{ id: 1, place: '1', offset: 0 }] },
			{ at: 500, places: [{ id: 1, place: 1, offset: 1.5 }] }
		])
			expect(markThroughFacts(bad, own)).toBeNull();
	});

	it('refuses an id of another series', () => {
		expect(
			markThroughFacts({ at: 500, places: [{ id: 99, place: 1, offset: 0 }] }, own)
		).toBeNull();
	});
});
