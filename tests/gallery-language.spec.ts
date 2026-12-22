import { describe, expect, it } from 'vitest';
import {
	galleryId,
	languageFromPage,
	languagesFromCopies,
	type GalleryBook
} from '$lib/library/gallery-language';

describe('the gallery’s number', () => {
	it.each([
		['hentoid:NHENTAI:/1002/', '1002'],
		['hentoid:PURURIN:/1002/paper-comet', '1002'],
		['/g/1002/', '1002'],
		['https://example.test/g/1002', '1002'],
		['Someone - Paper Comet - [1002]/chapter_1', '1002'],
		['Someone - Paper Comet - [1002]', '1002']
	])('%s', (source, id) => expect(galleryId(source)).toBe(id));

	it.each([
		'',
		'https://example.test/paper-comet-1002/3/',
		'hentoid:OTHER:paper-comet-1002/',
		'[1002] Paper Comet/chapter_1',
		'Paper Comet [EN]/chapter_1'
	])('none in %j', (source) => expect(galleryId(source)).toBeNull());
});

describe('a language from another copy of the gallery', () => {
	const tagged: GalleryBook = {
		entryId: 1,
		title: 'Paper Comet [English]',
		source: 'hentoid:NHENTAI:/1002/',
		pages: 24,
		language: 'english'
	};
	const bare: GalleryBook = {
		entryId: 2,
		title: 'Someone - Paper Comet',
		source: 'Someone - Paper Comet - [1002]/chapter_1',
		pages: 25,
		language: ''
	};

	it('is given when the number, the title and the length agree', () => {
		expect(languagesFromCopies([tagged, bare])).toEqual([
			{ entryId: 2, language: 'english', gallery: '1002' }
		]);
	});

	it.each<[string, Partial<GalleryBook>]>([
		['another number', { source: 'Someone - Paper Comet - [1003]/chapter_1' }],
		['another title: a second site’s gallery of that number', { title: 'Glass Harbour' }],
		['another length', { pages: 27 }],
		['a title with nothing left to compare', { title: '[1002]' }],
		['a language of its own', { language: 'japanese' }]
	])('is not given for %s', (_, over) => {
		expect(languagesFromCopies([tagged, { ...bare, ...over }])).toEqual([]);
	});

	it('is not given when two copies disagree', () => {
		expect(
			languagesFromCopies([tagged, { ...tagged, entryId: 3, language: 'japanese' }, bare])
		).toEqual([]);
	});
});

describe('a language from the gallery’s own page', () => {
	const book = { title: 'Someone - Paper Comet', pages: 24 };
	const page = (languages: string, pages = 24, title = 'Paper Comet') => ({
		title,
		description: `**Languages**: ${languages}\n**Pages**: ${pages}`
	});
	it.each(['english', 'English, translated', 'translated, english'])('%j is one', (l) =>
		expect(languageFromPage(book, page(l))).toEqual({ language: 'english' })
	);
	it('allows two pages between them, not three', () => {
		expect(languageFromPage(book, page('english', 26))).toEqual({ language: 'english' });
		expect(languageFromPage(book, page('english', 27))).toBe('none');
	});
	it('gives none for two languages, only TRANSLATED, another title, or no page count', () => {
		expect(languageFromPage(book, page('english, japanese'))).toBe('none');
		expect(languageFromPage(book, page('translated'))).toBe('none');
		expect(languageFromPage(book, page('english', 24, 'Other Book'))).toBe('none');
		expect(
			languageFromPage(book, { title: 'Paper Comet', description: 'Languages: english' })
		).toBe('none');
	});
	it('can’t read a page with neither line', () => {
		expect(languageFromPage(book, { title: 'Just a moment…' })).toBe('unread');
		expect(languageFromPage(book, { title: 'Paper Comet', description: 'x' })).toBe('unread');
	});
});
