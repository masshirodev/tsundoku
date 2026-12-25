/**
 * A plain folder of comics, planned (src/lib/import/folder-plan.ts;
 * doc/IMPORT-FORMATS.md, "A plain folder of comics"): keys, chapter order and
 * numbers, the kind, the files named as NOT READ, and loose files grouped
 * into series. Titles are invented.
 */
import { describe, expect, it } from 'vitest';
import type { ComicInfo } from '$lib/import/comicinfo';
import {
	folderSeriesKey,
	groupLoose,
	isArchive,
	notReadByName,
	outsideWhy,
	planFolderSeries,
	seriesOfName,
	type FolderChapter
} from '$lib/import/folder-plan';

const info = (over: Partial<ComicInfo>): ComicInfo => ({
	title: '',
	series: '',
	number: Number.NaN,
	summary: '',
	writer: '',
	penciller: '',
	translator: '',
	genres: [],
	web: [],
	status: '',
	categories: [],
	source: '',
	...over
});

const ch = (file: string, over: Partial<FolderChapter> = {}): FolderChapter => ({
	file,
	bytes: 100,
	pages: 3,
	info: null,
	...over
});

describe('a series of a plain folder', () => {
	it('is keyed by the folder’s name and the series’ path in it, the same on every pick', () => {
		const a = planFolderSeries(
			{
				folder: 'Comics',
				rel: 'Lantern Bay',
				title: 'Lantern Bay',
				path: '/folders/Comics/Lantern Bay',
				chapters: [ch('1.cbz')]
			},
			1
		);
		const again = planFolderSeries(
			{
				folder: 'Comics',
				rel: 'Lantern Bay',
				title: 'Lantern Bay',
				path: '/folders/Comics/Lantern Bay',
				chapters: [ch('1.cbz'), ch('2.cbz')]
			},
			999
		);
		expect(a.originKey).toBe('folder:Comics/Lantern Bay');
		expect(again.originKey).toBe(a.originKey);
		expect(a.entries[0].sourceUrl).toBe(again.entries[0].sourceUrl);
		// Another folder with a series of the same name is another series.
		expect(folderSeriesKey('Other', 'Lantern Bay', 'Lantern Bay')).not.toBe(a.originKey);
		// Loose files at the top are keyed by their group.
		expect(folderSeriesKey('Comics', '', 'Lantern Bay')).toBe('folder:Comics//Lantern Bay');
	});

	it('orders chapters by a natural sort, and numbers them from the names', () => {
		const s = planFolderSeries(
			{
				folder: 'F',
				rel: 'Paper Moths',
				title: 'Paper Moths',
				path: '/p',
				chapters: [
					ch('Chapter 10.cbz'),
					ch('Chapter 2.cbz'),
					ch('Chapter 9.5.cbz'),
					ch('Chapter 1')
				]
			},
			1
		);
		expect(s.entries.map((e) => e.file)).toEqual([
			'Chapter 1',
			'Chapter 2.cbz',
			'Chapter 9.5.cbz',
			'Chapter 10.cbz'
		]);
		expect(s.entries.map((e) => e.label)).toEqual(['Ch. 1', 'Ch. 2', 'Ch. 9.5', 'Ch. 10']);
		const byPosition = [...s.entries].sort((a, b) => a.position - b.position).map((e) => e.file);
		expect(byPosition).toEqual(s.entries.map((e) => e.file));
	});

	it('takes a number, a title and the series’ name from ComicInfo.xml when there is one', () => {
		const s = planFolderSeries(
			{
				folder: 'F',
				rel: 'pm',
				title: 'pm',
				path: '/p',
				chapters: [
					ch('a.cbz', {
						info: info({
							series: 'Paper Moths',
							number: 7,
							title: 'The Kite',
							genres: ['Comedy'],
							writer: 'A. Writer'
						})
					})
				]
			},
			1
		);
		expect(s.title).toBe('Paper Moths');
		expect(s.entries[0]).toMatchObject({ label: 'Ch. 7', title: 'The Kite' });
		expect(s.tags).toEqual([
			{ namespace: 'genre', value: 'comedy' },
			{ namespace: 'author', value: 'A. Writer' }
		]);
	});

	it('takes its kind from what ComicInfo’s genres say, else the default', async () => {
		const { kindOf } = await import('$lib/import/mihon-plan');
		const plain = planFolderSeries(
			{ folder: 'F', rel: 's', title: 's', path: '/p', chapters: [ch('1.cbz')] },
			1
		);
		expect(plain.kind).toBe(kindOf([], 0));
		const said = planFolderSeries(
			{
				folder: 'F',
				rel: 's',
				title: 's',
				path: '/p',
				chapters: [ch('1.cbz', { info: info({ genres: ['Manhwa'] }) })]
			},
			1
		);
		expect(said.kind).toBe(kindOf(['Manhwa'], 0));
		expect(said.kind).not.toBe(plain.kind);
	});
});

describe('files the scan does not read', () => {
	it('are named by why, and a comic or a picture is not one of them', () => {
		expect(notReadByName('Vol 1.cbr')).toBe('cbr');
		expect(notReadByName('Vol 1.RAR')).toBe('cbr');
		expect(notReadByName('artbook.pdf')).toBe('pdf');
		expect(notReadByName('app.mihon_2026-01-01_00-00.tachibk')).toBe('backup');
		for (const read of [
			'1.cbz',
			'1.zip',
			'x.cb7',
			'x.7Z',
			'x.cbt',
			'book.epub',
			'001.jpg',
			'notes.txt',
			'ComicInfo.xml'
		])
			expect(notReadByName(read)).toBeNull();
	});

	it('a 7z and a tar are chapters, as a CBZ is, and named under Mihon/ where nothing reads', () => {
		for (const name of ['1.cbz', '1.ZIP', '1.cb7', '1.7z', '1.cbt'])
			expect([name, isArchive(name), outsideWhy(name)]).toEqual([
				name,
				true,
				/cbz|zip/i.test(name) ? null : 'outside'
			]);
		for (const name of ['1.cbr', '1.pdf', '1.epub', '1.tar', '1.png'])
			expect([name, isArchive(name), outsideWhy(name)]).toEqual([name, false, null]);
	});

	it('a 7z chapter is labelled without its extension', () => {
		const s = planFolderSeries(
			{
				folder: 'F',
				rel: 'S',
				title: 'S',
				path: '/p',
				chapters: [ch('Side Story.cb7'), ch('Extra.7z'), ch('Notes.cbt')]
			},
			1
		);
		expect(s.entries.map((e) => e.label)).toEqual(['Extra', 'Notes', 'Side Story']);
	});
});

describe('loose files, grouped into series', () => {
	it('what a file’s name says, without its volume and chapter numbers', () => {
		expect(seriesOfName('Night Ferry v02 c011.cbz')).toBe('Night Ferry');
		expect(seriesOfName('Night Ferry - Ch. 12.cbz')).toBe('Night Ferry');
		expect(seriesOfName('Night_Ferry_Vol.3.cbz')).toBe('Night Ferry');
		expect(seriesOfName('Night Ferry 004 (2021) (Digital).cbz')).toBe('Night Ferry');
		expect(seriesOfName('012.cbz')).toBe('');
	});

	it('by ComicInfo’s series, else the name, else one series each', () => {
		const groups = groupLoose([
			ch('Night Ferry v01.cbz'),
			ch('night ferry v02.cbz'),
			ch('x.cbz', { info: info({ series: 'Night Ferry' }) }),
			ch('Glass Orchard 1.cbz'),
			ch('017.cbz'),
			ch('018.cbz')
		]);
		expect(groups.map((g) => [g.title, g.chapters.map((c) => c.file)])).toEqual([
			['017', ['017.cbz']],
			['018', ['018.cbz']],
			['Glass Orchard', ['Glass Orchard 1.cbz']],
			['Night Ferry', ['Night Ferry v01.cbz', 'night ferry v02.cbz', 'x.cbz']]
		]);
	});

	it('a loose group planned keeps its own title for its key', () => {
		const s = planFolderSeries(
			{
				folder: 'Phone',
				rel: '',
				title: 'Night Ferry',
				path: '/folders/Phone',
				chapters: [ch('Night Ferry v01.cbz')]
			},
			1
		);
		expect(s.originKey).toBe('folder:Phone//Night Ferry');
		expect(s.title).toBe('Night Ferry');
	});
});
