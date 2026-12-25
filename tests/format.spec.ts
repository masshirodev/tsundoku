import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	agoWord,
	bytes,
	bytesOf,
	clockWord,
	dateWords,
	dayKey,
	dayWord,
	decimal,
	durationWord,
	foldFinds,
	foldSplit,
	monthWord,
	num,
	titleFold,
	upper
} from '$lib/i18n/format';

// Every function of format.ts, in both languages. The day cases build their
// times locally, so they hold under any zone; the spec is run under UTC,
// America/Sao_Paulo, Pacific/Kiritimati and Pacific/Pago_Pago (TZ=…).

const both = <T>(fn: () => T): { pt: T; en: T } => {
	overwriteGetLocale(() => 'pt-BR');
	const pt = fn();
	overwriteGetLocale(() => 'en');
	return { pt, en: fn() };
};

afterEach(() => overwriteGetLocale(() => 'en'));

describe('a size', () => {
	it('is decimal, whole from 100, one decimal under, and a round number is said as one', () => {
		const sizes = [
			1, 999, 1000, 1150, 1550, 15_000, 99_900, 100_000, 1_500_000, 2.34e9, 16e9, 5e12
		];
		const { pt, en } = both(() => sizes.map((n) => bytes(n)));
		expect(en).toEqual([
			'1 B',
			'999 B',
			'1 KB',
			'1.1 KB',
			'1.6 KB',
			'15 KB',
			'99.9 KB',
			'100 KB',
			'1.5 MB',
			'2.3 GB',
			'16 GB',
			'5 TB'
		]);
		expect(pt).toEqual(en.map((s) => s.replace('.', ',')));
	});

	it('chooses its unit after rounding: never "1000 KB", and 99.95 KB is "100 KB"', () => {
		expect(bytes(999_950)).toBe('1 MB');
		expect(bytes(999_499)).toBe('999 KB');
		expect(bytes(99_960)).toBe('100 KB');
		expect(bytes(999_999_999)).toBe('1 GB');
		expect(bytes(999.6)).toBe('1 KB');
		// The last unit has nowhere to go.
		expect(bytes(5e15)).toBe('5000 TB');
	});

	it('keeps toFixed’s digits, not Intl’s rounding', () => {
		// 1.15 is stored a little under it: toFixed says 1.1, Intl 1.2.
		expect(both(() => bytes(1.15e6))).toEqual({ pt: '1,1 MB', en: '1.1 MB' });
		expect(both(() => decimal(1.15, 1))).toEqual({ pt: '1,1', en: '1.1' });
	});

	it('is nothing for 0 and a negative, or the screen’s own zero word', () => {
		expect(bytes(0)).toBe('');
		expect(bytes(-1)).toBe('');
		expect(bytes(Number.NaN)).toBe('');
		expect(bytes(0, { zero: '0 B' })).toBe('0 B');
		expect(bytes(-1, { zero: '0 MB' })).toBe('0 MB');
		expect(bytes(5, { zero: '0 B' })).toBe('5 B');
	});

	it('can be fixed to English, for a line kept and drawn later', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(bytes(1.5e6)).toBe('1,5 MB');
		expect(bytes(1.5e6, { locale: 'en' })).toBe('1.5 MB');
	});

	it('a part of a total is said in the total’s unit, never more than came', () => {
		expect(both(() => bytesOf(76.9e6, 182e6))).toEqual({
			pt: { part: '76', total: '182 MB' },
			en: { part: '76', total: '182 MB' }
		});
		expect(both(() => bytesOf(0.86e9, 1.5e9))).toEqual({
			pt: { part: '0,8', total: '1,5 GB' },
			en: { part: '0.8', total: '1.5 GB' }
		});
		expect(bytesOf(1e9, 2e9)).toEqual({ part: '1', total: '2 GB' });
		expect(bytesOf(400e6, 2e9)).toEqual({ part: '0.4', total: '2 GB' });
		expect(bytesOf(0, 182e6)).toEqual({ part: '0', total: '182 MB' });
		expect(bytesOf(-5, 182e6)).toEqual({ part: '0', total: '182 MB' });
		expect(bytesOf(5e6, 0)).toEqual({ part: '5 MB', total: '0 B' });
	});

	it('all of a total reads as the total does, rounded the same way', () => {
		expect(both(() => bytesOf(1.46e9, 1.46e9))).toEqual({
			pt: { part: '1,5', total: '1,5 GB' },
			en: { part: '1.5', total: '1.5 GB' }
		});
		expect(bytesOf(182.6e6, 182.6e6)).toEqual({ part: '183', total: '183 MB' });
		expect(bytesOf(999_950, 999_950)).toEqual({ part: '1', total: '1 MB' });
		// More than the total (a size that grew) still reads as the total.
		expect(bytesOf(1.5e9, 1.46e9)).toEqual({ part: '1.5', total: '1.5 GB' });
		// Short of it, still cut: never more than came.
		expect(bytesOf(1.45e9, 1.46e9)).toEqual({ part: '1.4', total: '1.5 GB' });
	});
});

describe('a day', () => {
	it('dayWord: the day and month, with the year only when it isn’t now’s', () => {
		const now = new Date(2026, 5, 1, 12).getTime();
		expect(both(() => dayWord(new Date(2026, 8, 3, 23, 30).getTime(), now))).toEqual({
			pt: '3 SET',
			en: '3 SEP'
		});
		expect(both(() => dayWord(new Date(2025, 11, 31, 0, 5).getTime(), now))).toEqual({
			pt: '31 DEZ 2025',
			en: '31 DEC 2025'
		});
		expect(both(() => dayWord(new Date(2026, 1, 28), new Date(2026, 0, 1)))).toEqual({
			pt: '28 FEV',
			en: '28 FEB'
		});
	});

	it('dayKey: the local day, padded, from a Date or a time', () => {
		expect(dayKey(new Date(2026, 0, 5, 0, 1))).toBe('2026-01-05');
		expect(dayKey(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026-12-31');
		// Late in a local evening, UTC's day can be the next one, and early in
		// the morning the one before: the key is still the local day.
		const late = new Date(2026, 2, 9, 23, 30);
		const early = new Date(2026, 2, 9, 0, 30);
		expect(dayKey(late)).toBe('2026-03-09');
		expect(dayKey(early)).toBe('2026-03-09');
	});

	it('monthWord and dateWords, unchanged', () => {
		const at = new Date(2026, 8, 3);
		expect(both(() => monthWord(at))).toEqual({ pt: 'SET', en: 'SEP' });
		expect(both(() => dateWords(at, { day: false, year: true }))).toEqual({
			pt: 'SET 2026',
			en: 'SEP 2026'
		});
	});
});

describe('a time', () => {
	it('clockWord: 24 h, two digits each, the same in both languages', () => {
		const at = (h: number, m: number) => new Date(2026, 3, 2, h, m).getTime();
		const { pt, en } = both(() => [at(0, 5), at(9, 14), at(12, 0), at(23, 59)].map(clockWord));
		expect(en).toEqual(['00:05', '09:14', '12:00', '23:59']);
		expect(pt).toEqual(en);
		// What toLocaleTimeString('en-GB') said where the copies used it.
		for (const t of [at(0, 5), at(12, 0)])
			expect(clockWord(t)).toBe(
				new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
			);
	});

	it('durationWord: minutes and seconds, hours when there are any, ASCII in every language', () => {
		const cases = [0, 9, 24, 724, 3599, 3600, 3729, 36_000, -5, 12.9];
		const { pt, en } = both(() => cases.map(durationWord));
		expect(en).toEqual([
			'0:00',
			'0:09',
			'0:24',
			'12:04',
			'59:59',
			'1:00:00',
			'1:02:09',
			'10:00:00',
			'0:00',
			'0:12'
		]);
		expect(pt).toEqual(en);
		// A clip's file name is made from it.
		for (const s of pt) expect(s).toMatch(/^[0-9:]+$/);
	});
});

describe('how long ago', () => {
	const now = new Date(2026, 6, 10, 12).getTime();
	const min = 60_000;

	it('is the amount alone, null under a minute, at the thresholds it always had', () => {
		expect(agoWord(now, now)).toBeNull();
		expect(agoWord(now - 59_999, now)).toBeNull();
		expect(agoWord(now - min, now)).toBe('1 MIN');
		expect(agoWord(now - 59 * min, now)).toBe('59 MIN');
		expect(agoWord(now - 60 * min, now)).toBe('1 H');
		expect(agoWord(now - (48 * 60 - 1) * min, now)).toBe('47 H');
		expect(agoWord(now - 48 * 60 * min, now)).toBe('2 D');
		// A time ahead of now (a clock that differs) is not "ago".
		expect(agoWord(now + 5 * min, now)).toBeNull();
	});

	it('counts in the language: a long absence is 1,234 D or 1.234 D', () => {
		expect(both(() => agoWord(now - 1234 * 24 * 60 * min, now))).toEqual({
			pt: '1.234 D',
			en: '1,234 D'
		});
	});
});

describe('a count', () => {
	it('num and upper, in the language', () => {
		expect(both(() => num(1234))).toEqual({ pt: '1.234', en: '1,234' });
		expect(both(() => num(999))).toEqual({ pt: '999', en: '999' });
		expect(both(() => upper('ação'))).toEqual({ pt: 'AÇÃO', en: 'AÇÃO' });
	});
});

describe('a title’s fold', () => {
	it('leaves case, accents, punctuation, spacing and apostrophes out', () => {
		expect(titleFold('  Pokémon: The   Movie! ')).toBe('pokemon the movie');
		expect(titleFold('Duke’s Daughter')).toBe(titleFold("Duke's Daughter"));
		expect(titleFold("Duke's Daughter")).toBe('dukes daughter');
		expect(titleFold('Re:Zero')).toBe('re zero');
		expect(titleFold('ＡＢＣ　１２３')).toBe('abc 123');
	});

	it('keeps Hangul syllables and kana with their marks', () => {
		expect(titleFold('나 혼자만 레벨업')).toBe('나 혼자만 레벨업');
		expect(titleFold('がっこうぐらし!')).toBe('がっこうぐらし');
	});

	it('holds on its own output', () => {
		for (const t of ['Pokémon: The Movie', 'Duke’s', '나 혼자만', 'がっこう', 'ＡＢＣ'])
			expect(titleFold(titleFold(t))).toBe(titleFold(t));
	});

	it('a list filter finds through it, both ways, and a needle of punctuation as typed', () => {
		expect(foldFinds('Pokémon Adventures', 'pokemon')).toBe(true);
		expect(foldFinds('Pokemon Adventures', 'pokémon')).toBe(true);
		expect(foldFinds('Re:Zero', 're:zero')).toBe(true);
		expect(foldFinds('Re:Zero', 'rezero')).toBe(false);
		expect(foldFinds('Wait!? What', '!?')).toBe(true);
		expect(foldFinds('Wait What', '!?')).toBe(false);
		expect(foldFinds('Kaze no Tou', 'tsuki')).toBe(false);
	});

	// Where the match is marked: the mid of each cut, which keeps the text whole.
	const mid = (text: string, needle: string) => {
		const s = foldSplit(text, needle);
		expect(s.pre + s.mid + s.post).toBe(text);
		return s.mid;
	};

	it('marks what it finds in the original text, where folding changes the length', () => {
		// A ligature folds to two letters, a mathematical letter from two code units to one.
		expect(foldSplit('Sur ﬁsh, again', 'fish')).toEqual({
			pre: 'Sur ',
			mid: 'ﬁsh',
			post: ', again'
		});
		expect(foldSplit('𝐀bc def', 'bc')).toEqual({ pre: '𝐀', mid: 'bc', post: ' def' });
		// An accent typed apart folds to nothing, and stays with its letter.
		expect(foldSplit('Cafe\u0301 au lait', 'cafe au')).toEqual({
			pre: '',
			mid: 'Cafe\u0301 au',
			post: ' lait'
		});
		expect(mid('Cafe\u0301', 'fe')).toBe('fe\u0301');
		expect(mid('ＡＢＣ　１２３', 'abc 1')).toBe('ＡＢＣ　１');
		// One folded space stands for the whole run of punctuation it came from.
		expect(foldSplit('Wait... what?', 'wait what')).toEqual({
			pre: '',
			mid: 'Wait... what',
			post: '?'
		});
		expect(mid('“Re: :Zero”', 're zero')).toBe('Re: :Zero');
	});

	it('marks a kana with its voicing mark, and a Greek word by its own lower case', () => {
		// か and U+3099 make が only folded together.
		expect(mid('か\u3099っこう', 'が')).toBe('か\u3099');
		expect(mid('か\u3099っこう', 'がっ')).toBe('か\u3099っ');
		// ΟΔΟΣ lowers to οδος, with a final sigma, only as a whole word.
		expect(foldSplit('Η ΟΔΟΣ ΜΑΣ', 'οδος')).toEqual({ pre: 'Η ', mid: 'ΟΔΟΣ', post: ' ΜΑΣ' });
	});

	it('folds together the clusters the fold composes, and marks the rest of the text', () => {
		// Compatibility jamo are a cluster each, and NFKD makes them conjoining
		// jamo that compose: ㅋ ㅠ fold to 큐, so they are folded as one.
		expect(mid('ㅋㅠ', '큐')).toBe('ㅋㅠ');
		expect(mid('so sad ㅋㅋㅠㅠ', 'sad')).toBe('sad');
		expect(mid('ㅎㅏ, the lamp again', 'lamp')).toBe('lamp');
		expect(foldSplit('ㅋㅋㅠㅠ 너무', '큐')).toEqual({ pre: 'ㅋ', mid: 'ㅋㅠ', post: 'ㅠ 너무' });
	});

	it('marks after an İ, which lower case lengthens, on both paths', () => {
		expect(foldSplit('İstanbul', 'stan')).toEqual({ pre: 'İ', mid: 'stan', post: 'bul' });
		// A needle of punctuation is marked as typed, still in the original's place.
		expect(foldSplit('İ!? then', '!?')).toEqual({ pre: 'İ', mid: '!?', post: ' then' });
	});

	it('marks the first match, as typed when the needle folds to nothing, and nothing else', () => {
		expect(foldSplit('pokemon and Pokémon', 'pokémon')).toEqual({
			pre: '',
			mid: 'pokemon',
			post: ' and Pokémon'
		});
		expect(foldSplit('Wait!? What!?', '!?')).toEqual({ pre: 'Wait', mid: '!?', post: ' What!?' });
		expect(mid('Tea, then coffee', '  then  ')).toBe('then');
		// Blank is no search, though foldFinds finds it everywhere.
		expect(foldSplit('Tea', '  ')).toEqual({ pre: 'Tea', mid: '', post: '' });
		expect(foldSplit('Tea', 'coffee')).toEqual({ pre: 'Tea', mid: '', post: '' });
		expect(foldSplit('', 'a')).toEqual({ pre: '', mid: '', post: '' });
	});

	it('without Intl.Segmenter, a code point and its marks are one, and what composes is folded together', () => {
		const jamo = '\u1102\u1161\u11ab'; // ᄂ ᅡ ᆫ, which NFC makes 난
		// With a segmenter, the three jamo are one cluster.
		expect(mid(jamo, '난')).toBe(jamo);
		// What rides on the code point before it, a mark or not, is kept with it
		// in both modes: a skin tone, a joiner and its picture, Thai's AM.
		const riders = () => [
			mid('ok 👍🏽 then', '👍'),
			mid('👩\u200d💻 at work', '👩'),
			mid('กำลัง', 'ก')
		];
		expect(riders()).toEqual(['👍🏽', '👩\u200d💻', 'กำ']);
		const real = Intl.Segmenter;
		Reflect.deleteProperty(Intl, 'Segmenter');
		try {
			expect('Segmenter' in Intl).toBe(false);
			expect(riders()).toEqual(['👍🏽', '👩\u200d💻', 'กำ']);
			expect(mid('Cafe\u0301 au lait', 'cafe')).toBe('Cafe\u0301');
			expect(mid('か\u3099っこう', 'が')).toBe('か\u3099');
			expect(mid('Sur ﬁsh', 'fish')).toBe('ﬁsh');
			expect(mid('İ!? then', '!?')).toBe('!?');
			// Jamo are letters, not marks, so each is a cluster here; they compose
			// under the fold, so they are folded together and all three are marked.
			expect(mid(jamo, '난')).toBe(jamo);
			// A half-width voicing mark is a letter (Lm), not a mark: NFKD makes it
			// U+3099, which composes with its kana, so the two are marked together.
			expect(mid('ｶﾞ', 'ガ')).toBe('ｶﾞ');
			expect(mid('ｶﾞｷ', 'ガ')).toBe('ｶﾞ');
			expect(mid('かﾞ', 'かﾞ')).toBe('かﾞ');
			expect(mid('so sad ㅋㅋㅠㅠ', 'sad')).toBe('sad');
		} finally {
			Object.defineProperty(Intl, 'Segmenter', {
				value: real,
				writable: true,
				configurable: true
			});
		}
		expect(mid(jamo, '난')).toBe(jamo);
	});

	// The rule against a naive model of it, over a finite domain, all of it.
	// The alphabet is the fold's traps: case, a composed and an apart accent, a
	// ligature, İ, Σ, a kana and its voicing mark, an apostrophe, punctuation
	// and a space. Every text of up to three of them (1,885), and every text of
	// four from the six that make runs and sigmas (1,296), against every needle
	// of up to two that is not blank (154). Then what composes only once NFKD
	// has opened it: a compatibility consonant and vowel (ㅋ ㅠ, which fold to
	// 큐), a half-width kana and voicing mark (ｶﾞ, which fold to ガ), a letter
	// and a space, every text of up to four (1,555) against every needle of up
	// to two (40). 552,074 pairs, 3 to 5 s. The whole four-letter domain of the
	// first alphabet (3,483,634 pairs, 33 s) was run once by hand and found
	// nothing this case does not: 18,393 differences, every one a final sigma.
	//
	// The model takes, over Intl.Segmenter's boundaries, the earliest end at
	// which some slice is found by foldFinds, then the latest start. It differs
	// from foldSplit only where a slice folds alone otherwise than inside its
	// text, and foldSplit follows the text, as foldFinds over the row does:
	// - lower case: a Σ that is final in one and not the other (Unicode's
	//   Final_Sigma, the one lower case JavaScript takes from context). "aΣ"
	//   does not find "Σ" (its fold is "aς"), while the slice "Σ" alone does;
	//   in "ΣΣΣ" ("σσς") "ΣΣ" ("σς") is found at the second letter, while the
	//   slice of the first two alone also folds to "σς";
	// - composition: the fold composes across the slice's edge. "ㅋㅠ" folds to
	//   "큐" and does not find "ㅠ" ("ᅲ"), while the slice "ㅠ" alone does.
	const TRAPS = ['a', 'A', 'é', 'e\u0301', 'ﬁ', 'İ', 'Σ', 'か', '\u3099', '’', ':', ' '];
	const RUNS = ['a', 'Σ', 'e\u0301', '’', ':', ' '];
	const JAMO = ['ㅋ', 'ㅠ', 'ｶ', 'ﾞ', 'a', ' '];
	const strings = (letters: string[], upTo: number, from = 0): string[] => {
		const out: string[] = from === 0 ? [''] : [];
		for (let k = 1, layer = ['']; k <= upTo; k++) {
			layer = layer.flatMap((t) => letters.map((l) => t + l));
			if (k >= from) out.push(...layer);
		}
		return out;
	};
	const needlesOf = (letters: string[]) => strings(letters, 2).filter((n) => n.trim() !== '');
	const needles = needlesOf(TRAPS);
	const domain = [
		{ texts: [...strings(TRAPS, 3), ...strings(RUNS, 4, 4)], needles },
		{ texts: strings(JAMO, 4), needles: needlesOf(JAMO) }
	];
	const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
	const cut = new Map<string, number[]>();
	const bounds = (t: string) =>
		cut.get(t) ??
		cut.set(t, [0, ...[...graphemes.segment(t)].map((g) => g.index + g.segment.length)]).get(t)!;
	const finalSigma = (t: string, i: number) =>
		/\p{Cased}\p{Case_Ignorable}*$/u.test(t.slice(0, i)) &&
		!/^\p{Case_Ignorable}*\p{Cased}/u.test(t.slice(i + 1));
	/** A Σ in text[s, e) that lowers one way in the slice and another in the text. */
	const sigmaMoves = (t: string, s: number, e: number) =>
		[...t.slice(s, e)].some(
			(c, i) => c === 'Σ' && finalSigma(t, s + i) !== finalSigma(t.slice(s, e), i)
		);

	/** The fold's normalisation composes something across text[s, e)'s edges. */
	const shape = (t: string) =>
		t
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
			.normalize('NFC');
	const composesAcross = (t: string, s: number, e: number) =>
		shape(t) !== shape(t.slice(0, s)) + shape(t.slice(s, e)) + shape(t.slice(e));

	it('agrees with a naive model on every pair, but where a slice folds otherwise alone', () => {
		let ran = 0;
		let sigma = 0;
		let composed = 0;
		const wrong: string[] = [];
		for (const { texts, needles } of domain)
			for (const needle of needles) {
				const memo = new Map<string, boolean>();
				const finds = (t: string) => memo.get(t) ?? memo.set(t, foldFinds(t, needle)).get(t)!;
				for (const text of texts) {
					ran++;
					const { pre, mid, post } = foldSplit(text, needle);
					const b = bounds(text);
					const at = `${JSON.stringify(text)} / ${JSON.stringify(needle)}`;
					if (pre + mid + post !== text) wrong.push(`not whole: ${at}`);
					if ((mid !== '') !== finds(text)) wrong.push(`marked ≠ found: ${at}`);
					if (mid !== '' && !foldFinds(mid, needle)) wrong.push(`mark not found: ${at}`);
					if (mid !== '' && !(b.includes(pre.length) && b.includes(pre.length + mid.length)))
						wrong.push(`mark cuts a cluster: ${at}`);
					let span: [number, number] | null = null;
					find: for (let j = 1; j < b.length; j++)
						for (let i = j - 1; i >= 0; i--)
							if (finds(text.slice(b[i], b[j]))) {
								span = [b[i], b[j]];
								break find;
							}
					const same = span
						? pre.length === span[0] && pre.length + mid.length === span[1]
						: mid === '';
					if (same) continue;
					if (span && sigmaMoves(text, span[0], span[1])) sigma++;
					else if (span && composesAcross(text, span[0], span[1])) composed++;
					else wrong.push(`≠ model (${span}): ${at} marked ${JSON.stringify(mid)}`);
				}
			}
		expect(wrong).toEqual([]);
		expect(ran).toBeGreaterThan(500_000);
		console.info(
			`foldSplit differential: ${ran} pairs, ${sigma} final-sigma and ${composed} composition differences`
		);
	}, 30_000);

	it('marks as the segmenter does without it, over the same alphabets', () => {
		// Each cluster of the first alphabet is a code point and its marks, and a
		// half-width voicing mark (a letter to the fallback, an extension to the
		// segmenter) composes with its kana, so once joined the fallback must cut
		// every text as Intl.Segmenter does.
		const short = [
			{ texts: strings(TRAPS, 3), needles },
			{ texts: strings(JAMO, 3), needles: needlesOf(JAMO) }
		];
		const cuts = () =>
			short.flatMap(({ texts, needles }) =>
				texts.map((t) =>
					needles.map((n) => {
						const s = foldSplit(t, n);
						return `${s.pre.length}+${s.mid.length}`;
					})
				)
			);
		const withIt = cuts();
		const real = Intl.Segmenter;
		Reflect.deleteProperty(Intl, 'Segmenter');
		try {
			expect('Segmenter' in Intl).toBe(false);
			expect(cuts()).toEqual(withIt);
		} finally {
			Object.defineProperty(Intl, 'Segmenter', { value: real, writable: true, configurable: true });
		}
	}, 30_000);
});
