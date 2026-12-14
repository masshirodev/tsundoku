import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
	AUTOMATIC,
	choiceFrom,
	coverFrom,
	cutBox,
	cutOf,
	dragged,
	fromText,
	hostOf,
	isPictureName,
	laterCover,
	nudged,
	pictureNamesIn,
	putBackCovers,
	roomy,
	sameCover,
	saveCovers,
	coverSign,
	type CoverChoice
} from '$lib/library/cover-pick';
import {
	cutShort,
	isWebPage,
	PICTURE_PIXELS,
	pictureHead,
	pictureOr
} from '$lib/library/picture-bytes';
import { bookCoverVersion } from '$lib/library/cover';
import { menuRows, choiceOfBody } from '$lib/library/cover-menu';
import { editOf, openedFacts, factsIn, save, putBack, unmarked } from '$lib/library/series-edit';

/**
 * The pure half of a chosen cover (doc/COVERS.md): what a file is and how big,
 * by its first bytes alone; where a picture is cut; and what a save and an UNDO
 * make of a choice. Pictures are made here by sharp, which is also what the
 * heads are held against.
 */
const picture = (w: number, h: number) =>
	sharp({ create: { width: w, height: h, channels: 3, background: '#936' } });
const NAME = `${'a1'.repeat(20)}.webp`;
const OTHER = `${'b2'.repeat(20)}.webp`;
const kept = (over: Partial<CoverChoice> = {}): CoverChoice => ({
	...AUTOMATIC,
	picture: NAME,
	from: 'mine',
	at: 10,
	...over
});
const paged = (over: Partial<CoverChoice> = {}): CoverChoice => ({
	...AUTOMATIC,
	entry: 3,
	page: 4,
	at: 10,
	...over
});

describe('what a file is', () => {
	it('tells each of the five by its bytes, with its size', async () => {
		for (const [w, h] of [
			[301, 200],
			[1, 1],
			[17, 2900]
		]) {
			const p = picture(w, h);
			for (const type of ['png', 'jpeg', 'webp', 'avif', 'gif'] as const) {
				// AVIF's own floor is 16 pixels a side in the encoder here.
				if (type === 'avif' && Math.min(w, h) < 16) continue;
				const bytes = await p.clone()[type]().toBuffer();
				expect(pictureHead(bytes), `${type} ${w}x${h}`).toEqual({ type, width: w, height: h });
				expect(cutShort(bytes, type), `${type} whole`).toBe(false);
			}
		}
	});
	it('reads every way a WebP and a JPEG write their size', async () => {
		const p = picture(333, 222);
		const ways = [
			await p.clone().webp({ lossless: true }).toBuffer(),
			await p
				.clone()
				.webp({ quality: 50 })
				.withExif({ IFD0: { Copyright: 'x' } })
				.toBuffer(),
			await p.clone().jpeg({ progressive: true }).toBuffer(),
			await p
				.clone()
				.withExif({ IFD0: { Copyright: 'x'.repeat(4000) } })
				.jpeg()
				.toBuffer()
		];
		for (const bytes of ways) expect(pictureHead(bytes)).toMatchObject({ width: 333, height: 222 });
	});
	it('takes nothing else, whatever it is called', async () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>`;
		for (const other of [
			svg,
			`<?xml version="1.0"?>${svg}`,
			'%PDF-1.7\n%\xe2\xe3',
			'II*\0\x10\0\0\0CR\x02\0',
			'{"error": "no"}',
			'',
			'PNG',
			'RIFF\x10\0\0\0WAVEfmt ',
			'\0\0\0\x18ftypheic\0\0\0\0mif1heic'
		])
			expect(pictureOr(Buffer.from(other, 'latin1')), other.slice(0, 12)).toBe('not');
	});
	it('tells a web page apart, so its address can be explained', () => {
		for (const page of [
			'<!DOCTYPE html><html>',
			'﻿\n  <html lang="en">',
			'<!-- made by x --><!doctype HTML>',
			'<head><title>x'
		])
			expect(pictureOr(Buffer.from(page)), page).toBe('page');
		expect(isWebPage(Buffer.from('<svg><title>x</title></svg>'))).toBe(false);
	});
	it('refuses by the pixels its head claims, before anything is decoded', async () => {
		const small = await picture(8, 8).png().toBuffer();
		const huge = Buffer.from(small);
		huge.writeUInt32BE(60_000, 16);
		huge.writeUInt32BE(60_000, 20);
		expect(pictureOr(huge)).toBe('pixels');
		const just = Buffer.from(small);
		just.writeUInt32BE(8_000, 16);
		just.writeUInt32BE(PICTURE_PIXELS / 8_000, 20);
		expect(pictureOr(just)).toMatchObject({ width: 8_000, height: 8_000 });
		just.writeUInt32BE(PICTURE_PIXELS / 8_000 + 1, 20);
		expect(pictureOr(just)).toBe('pixels');
	});
	it('knows one that ends before it should', async () => {
		const noise = sharp(Buffer.from(Array.from({ length: 90_000 }, (_, i) => (i * 7919) % 251)), {
			raw: { width: 200, height: 150, channels: 3 }
		});
		for (const type of ['png', 'jpeg', 'webp', 'avif'] as const) {
			const bytes = await noise.clone()[type]().toBuffer();
			expect(cutShort(bytes.subarray(0, Math.floor(bytes.length * 0.6)), type), type).toBe(true);
		}
	});
});

describe('the cut', () => {
	it('is the largest piece of the tile’s shape, inside the picture at every place', () => {
		for (const [w, h] of [
			[1600, 1600],
			[1920, 1080],
			[800, 12_000],
			[400, 580],
			[1, 1],
			[3, 2],
			[2400, 3480]
		])
			for (const cut of [null, 0, 0.3333, 1]) {
				const b = cutBox(w, h, cut);
				expect(b.left >= 0 && b.top >= 0 && b.width >= 1 && b.height >= 1).toBe(true);
				expect(b.left + b.width <= w && b.top + b.height <= h, `${w}x${h} ${cut}`).toBe(true);
				expect(b.width === w || b.height === h).toBe(true);
				if (w > 100) expect(b.width / b.height).toBeCloseTo(2 / 2.9, 2);
			}
	});
	it('goes from the top of a tall one and the middle of a wide one until it is moved', () => {
		expect(cutBox(800, 12_000, null)).toMatchObject({ top: 0, left: 0 });
		const wide = cutBox(1920, 1080, null);
		expect(wide.left).toBe(Math.round((1920 - wide.width) / 2));
		expect(cutBox(1920, 1080, 1).left + wide.width).toBe(1920);
		expect([roomy(1920, 1080), roomy(800, 12_000), roomy(400, 580)]).toEqual([
			'across',
			'down',
			null
		]);
	});
	it('moves by a press and by a drag, and stops at the edges', () => {
		expect(nudged(1920, 1080, null, 1)).toBe(0.55);
		expect(nudged(800, 12_000, null, 1)).toBe(0.05);
		expect(nudged(800, 12_000, null, -1)).toBe(0);
		expect(nudged(1920, 1080, 0.98, 1)).toBe(1);
		const room = 1920 - cutBox(1920, 1080, 0).width;
		expect(dragged(1920, 1080, 0, room / 2)).toBe(0.5);
		expect(dragged(1920, 1080, 0.5, -5_000)).toBe(0);
		expect(dragged(400, 580, null, 50)).toBe(0);
	});
	it('is kept as a number its own reader takes', () => {
		for (const v of [0, 1, 0.5, 1 / 3, 2 / 3, 0.1 + 0.2]) expect(cutOf(cutOf(v)!)).toBe(cutOf(v));
		for (const v of [Number.NaN, Infinity, '0.5', null, undefined]) expect(cutOf(v)).toBeNull();
	});
});

describe('a choice', () => {
	it('is a page or a kept picture, never both, and nothing half said', () => {
		expect(choiceFrom(kept())).toEqual(kept());
		expect(choiceFrom(paged({ cut: 0.25 }))).toEqual(paged({ cut: 0.25 }));
		expect(choiceFrom({})).toEqual(AUTOMATIC);
		for (const bad of [
			null,
			'x',
			{ ...kept(), entry: 3, page: 1 },
			{ entry: 3 },
			{ page: 3 },
			{ entry: 0, page: 1 },
			{ entry: 3, page: -1 },
			{ entry: 3, page: 1.5 },
			{ ...kept(), picture: '../../library.sqlite' },
			{ ...kept(), picture: `../${NAME}` },
			{ ...kept(), picture: NAME.toUpperCase() },
			{ ...kept(), cut: 2 },
			{ ...kept(), cut: 0.123456 },
			{ ...kept(), at: -1 },
			{ ...kept(), from: 'somebody:else' },
			{ ...kept(), from: 7 }
		])
			expect(choiceFrom(bad), JSON.stringify(bad)).toBeNull();
	});
	it('keeps of an address its host, never the rest of it', () => {
		expect(hostOf('https://user:pw@pics.example:8443/a.jpg?key=secret')).toBe('pics.example');
		for (const no of [
			'',
			'pics.example/a.jpg',
			'ftp://x/y',
			'javascript:alert(1)',
			'data:image/png,x'
		])
			expect(hostOf(no), no).toBeNull();
		expect(coverFrom(fromText('web', 'pics.example'))).toEqual({
			what: 'web',
			name: 'pics.example'
		});
		// A name with a colon in it is the rest of it.
		expect(coverFrom(fromText('epub', 'VOL: 2'))).toEqual({ what: 'epub', name: 'VOL: 2' });
		expect(coverFrom('')).toBeNull();
	});
	it('finds a kept picture’s name inside a journal’s rows', () => {
		const facts = JSON.stringify({ a: { cover_picture: NAME }, b: [OTHER, 'c.webp'] });
		expect(pictureNamesIn(facts)).toEqual([NAME, OTHER]);
		expect(isPictureName(`${NAME}x`)).toBe(false);
	});
	it('gives a book’s cover a new address for each choice, and the old ones as they were', () => {
		const none = { page: null, picture: '', cut: null };
		const all = [
			none,
			{ ...none, page: 0 },
			{ ...none, page: 3 },
			{ ...none, page: 3, cut: 0.5 },
			{ ...none, picture: NAME },
			{ ...none, picture: NAME, cut: 0.5 },
			{ ...none, picture: OTHER }
		].map(bookCoverVersion);
		expect(new Set(all).size).toBe(all.length);
		expect(all.slice(0, 3)).toEqual(['first', 'p0', 'p3']);
	});
});

describe('a save of covers, and its UNDO', () => {
	const was = coverSign(paged());
	const now = (c: CoverChoice) => () => c;
	it('writes a change with the save’s own moment, and nothing for what is so already', () => {
		expect(saveCovers([{ of: null, was, to: kept({ at: null }) }], now(paged()), 50)).toEqual({
			undo: [{ of: null, was: paged(), now: kept({ at: 50 }) }],
			conflicts: []
		});
		expect(saveCovers([{ of: null, was, to: paged({ at: 99 }) }], now(paged()), 50).undo).toEqual(
			[]
		);
		// Only the cut moved: a change.
		expect(
			saveCovers([{ of: null, was, to: paged({ cut: 0.5 }) }], now(paged()), 50).undo
		).toHaveLength(1);
	});
	it('is a conflict when another device chose since the page opened, unless both chose the same', () => {
		const there = kept({ picture: OTHER, at: 20 });
		const change = { of: null, was, to: kept({ at: null }) };
		expect(saveCovers([change], now(there), 50).conflicts).toEqual([
			{ of: null, yours: change.to, theirs: there }
		]);
		// The same page chosen again there is a choice all the same.
		expect(saveCovers([change], now(paged({ at: 20 })), 50).conflicts).toHaveLength(1);
		expect(saveCovers([change], now(kept({ at: 20 })), 50)).toEqual({ undo: [], conflicts: [] });
	});
	const undo = [{ of: null, was: kept({ cut: 0.4 }), now: paged({ at: 50 }) }];
	it('puts back the picture, the cut and whose it was', () => {
		expect(putBackCovers(undo, now(paged({ at: 50 })), () => true)).toMatchObject({
			back: undo,
			not: [],
			lost: [],
			already: false
		});
	});
	it('leaves a later choice, even of the same page, and BACK TO AUTOMATIC since', () => {
		for (const later of [paged({ at: 51 }), { ...AUTOMATIC, at: 51 }, kept({ at: 51 })])
			expect(putBackCovers(undo, now(later), () => true)).toMatchObject({ back: [], not: undo });
		expect(
			putBackCovers(
				undo,
				() => null,
				() => true
			)
		).toMatchObject({ back: [], not: undo });
	});
	it('says when the picture is gone, and when it is done already', () => {
		expect(putBackCovers(undo, now(paged({ at: 50 })), () => false)).toMatchObject({
			back: [],
			lost: undo
		});
		expect(putBackCovers(undo, now(kept({ cut: 0.4 })), () => true).already).toBe(true);
		expect(putBackCovers([], now(AUTOMATIC), () => true).already).toBe(false);
	});
	it('takes the later of two, BACK TO AUTOMATIC among them', () => {
		expect(laterCover(AUTOMATIC, paged({ at: null }))).toEqual(paged({ at: null }));
		expect(laterCover(kept(), paged({ at: 11 }))).toEqual(paged({ at: 11 }));
		expect(laterCover({ ...AUTOMATIC, at: 20 }, kept())).toEqual({ ...AUTOMATIC, at: 20 });
		// At the same moment, the one that stays.
		expect(laterCover(kept(), paged())).toEqual(kept());
	});

	const facts = { ...unmarked('One', []), description: '', status: '' };
	const opened = openedFacts(facts);
	const typed = { title: 'One', names: [], description: '', status: '', keep: {} };
	const pick = { of: null, was: coverSign(AUTOMATIC), to: kept({ at: null }) };
	it('is one fact of the page’s save, saved and undone with the title', () => {
		const edit = editOf(opened, { ...typed, title: 'Two', cover: [pick] });
		expect(factsIn(edit)).toEqual(['title', 'cover']);
		const saved = save(facts, edit, 1, 100, () => AUTOMATIC);
		if (saved.kind !== 'saved') throw new Error(saved.kind);
		expect(saved.changed).toEqual(['title', 'cover']);
		expect(saved.undo.cover).toEqual([{ of: null, was: AUTOMATIC, now: kept({ at: 100 }) }]);
		const out = putBack(saved.facts, saved.undo, () => kept({ at: 100 }));
		expect(out).toMatchObject({ back: ['title', 'cover'], not: [], already: false, lost: false });
		const again = putBack(out.facts, saved.undo, () => AUTOMATIC);
		expect(again).toMatchObject({ already: true, covers: [] });
	});
	it('saves nothing at all when a cover is another device’s, or its book is gone', () => {
		const edit = editOf(opened, { ...typed, title: 'Two', cover: [pick] });
		const there = save(facts, edit, 1, 100, () => kept({ picture: OTHER, at: 5 }));
		expect(there).toMatchObject({ kind: 'conflict', conflicts: [{ fact: 'cover', at: 5 }] });
		expect(save(facts, edit, 1, 100, () => null)).toEqual({
			kind: 'refused',
			refusals: [{ fact: 'cover', why: 'picture' }]
		});
	});
	it('gives a save a moment past every cover’s, so its own can be told', () => {
		const edit = editOf(opened, {
			...typed,
			cover: [{ of: 7, was: coverSign(paged({ at: 900 })), to: kept() }]
		});
		const saved = save(facts, edit, 1, 100, () => paged({ at: 900 }));
		expect(saved.kind === 'saved' && saved.undo.at).toBe(901);
	});
	it('counts a pick that is what was there as no change', () => {
		expect(factsIn(editOf(opened, { ...typed, cover: [{ ...pick, to: AUTOMATIC }] }))).toEqual([]);
		expect(sameCover(AUTOMATIC, { ...AUTOMATIC, at: 9 })).toBe(true);
	});
});

describe('the page menu over a kept picture', () => {
	const own = kept({ from: 'web:pics.example' });
	const rows = (kind: 'single' | 'book' | 'series') =>
		menuRows({
			kind,
			entry: 3,
			page: 4,
			book: { coverPage: null, hasFile: false, own },
			series: { chosen: kept(), automatic: 'url' },
			labelOf: () => 'Ch. 1'
		});
	it('says it is chosen, never that the cover is the site’s', () => {
		expect(rows('book').map((r) => [r.line, r.isThis])).toEqual([
			['NOW A PICTURE FROM PICS.EXAMPLE · CHOSEN', false],
			['NOW A PICTURE OF YOURS · CHOSEN', false]
		]);
		expect(rows('single')[0].line).toBe('NOW A PICTURE OF YOURS · CHOSEN');
	});
	it('reads what a press posts, and what an answer gives back, as the same thing', () => {
		expect(choiceOfBody(4, 3)).toEqual({ ...AUTOMATIC, entry: 3, page: 4 });
		expect(choiceOfBody({ entry: 3, page: 4 }, 9)).toEqual({ ...AUTOMATIC, entry: 3, page: 4 });
		expect(choiceOfBody(null, 3)).toEqual(AUTOMATIC);
		expect(choiceOfBody(own, 3)).toEqual(own);
	});
});
