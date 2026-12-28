/**
 * The words screen (src/routes/words/+page.svelte, doc/JAPANESE.md, "Kumiko"),
 * drawn as the server draws it: which band a SEND's or a RETRY's answer gives.
 * The e2e server has no Kumiko and must not reach the network, so a refusal
 * cannot be met there honestly; here the page is rendered with the answer each
 * action returns.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { ComponentProps } from 'svelte';
import type { Candidate, SendResult } from '$lib/server/languages/ja/mining';

// Only a Kit build has `$app/state`; the page reads the address's `?series=`.
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/words') } }));

const { overwriteGetLocale } = await import('$lib/paraglide/runtime');
const { default: Words } = await import('../src/routes/words/+page.svelte');

afterEach(() => overwriteGetLocale(() => 'en'));

let next = 0;
/** A word waiting on the screen, every field filled: `pending` is approved, not in Kumiko yet. */
function word(o: Partial<Candidate> = {}): Candidate {
	next += 1;
	return {
		lemma: `東門${next}`,
		surface: '東門',
		reading: 'とうもん',
		meaning: 'east gate',
		before: 'この',
		word: '東門',
		after: 'を見た。',
		series: { id: 1, title: 'A Made-Up Series', hidden: false },
		where: 'CH. 1 · P. 14',
		lookups: 1,
		lastAt: 1_000 + next,
		pending: false,
		refused: null,
		...o
	};
}
const kept = (n: number) => Array.from({ length: n }, () => word({ pending: true }));

type Data = { words: Candidate[]; sent: number; setUp: boolean };
const answer = (r: Partial<SendResult>): SendResult => ({
	sent: 0,
	failed: 0,
	refused: 0,
	rejected: 0,
	setUp: true,
	...r
});

function draw(data: Data, form: SendResult | null = null): string {
	// The page's `data` carries the root layout's too, which it never reads.
	const props = { data, form } as ComponentProps<typeof Words>;
	return render(Words, { props }).body;
}

/** Text with tags gone and white space as one space. */
const text = (html: string) =>
	html
		.replace(/<[^>]*>/g, '')
		.replace(/\s+/g, ' ')
		.trim();

/**
 * Each band the page draws, as its two parts: the headline and the dim
 * part (null when there is none). Svelte's markers and scoped classes go first.
 */
function bands(html: string): { head: string; dim: string | null }[] {
	const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/ svelte-[a-z0-9]+/g, '');
	return [...clean.matchAll(/<div class="band">([\s\S]*?)<\/div>/g)].map(([, inner]) => {
		const head = inner.match(/^<span>([\s\S]*?)<\/span>/);
		const dim = inner.match(/<span class="dim">([\s\S]*)<\/span>$/);
		return { head: head ? text(head[1]) : text(inner), dim: dim ? text(dim[1]) : null };
	});
}

const clean = (html: string) =>
	html.replace(/<!--[\s\S]*?-->/g, '').replace(/ svelte-[a-z0-9]+/g, '');

/**
 * Each row: its word, its refusal chip (null without one), and whether its ✓
 * is pressed. The chip carries two wordings and the page's CSS shows one: the
 * long one from 600 px up, the short one on a phone, where the long one runs
 * into ✕. Each is read as that width shows it, the answer's status included.
 */
function rows(html: string) {
	return [...clean(html).matchAll(/<li class="row[^"]*">([\s\S]*?)<\/li>/g)].map(([, row]) => {
		const approve = row.match(/class="mark v[^"]*" aria-pressed="(true|false)"/);
		const lemma = row.match(/<ruby>([^<]*)/);
		const chip = row.match(
			/<span class="refused"><span class="why long">([^<]*)<\/span><span class="why short">([^<]*)<\/span><span class="code"><span class="sep">([^<]*)<\/span>([^<]*)<\/span><\/span>/
		);
		return {
			lemma: lemma?.[1],
			chip: chip
				? { wide: text(chip[1] + chip[3] + chip[4]), phone: text(chip[2] + chip[4]) }
				: null,
			approved: approve?.[1] === 'true'
		};
	});
}

/** SEND's form: where it posts, the words it would approve, and whether it can be pressed. */
function sendForm(html: string) {
	const c = clean(html);
	const form = c.match(/<form class="actions" method="POST" action="([^"]*)">/);
	const approve = c.match(/<input type="hidden" name="approve" value="([^"]*)"/);
	const send = c.match(/<button type="submit" class="send"( disabled="")?>/);
	return { action: form?.[1], approve: approve?.[1], disabled: Boolean(send?.[1]) };
}

describe('the words screen: what a SEND came to', () => {
	it('names a refusal when Kumiko answered and refused a word, and the rest went', () => {
		const html = draw(
			{ words: kept(1), sent: 2, setUp: true },
			answer({ sent: 2, failed: 1, refused: 1 })
		);
		expect(bands(html)).toEqual([
			{ head: 'KUMIKO REFUSED 1', dim: '1 APPROVED ARE KEPT · THE REST WENT' }
		]);
	});

	it('does not say the rest went when the pass stopped after the refusal', () => {
		const html = draw(
			{ words: kept(3), sent: 0, setUp: true },
			answer({ sent: 0, failed: 3, refused: 1 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 1', dim: '3 APPROVED ARE KEPT' }]);
	});

	it('does not say the rest went when one went, one was refused, and the pass stopped after', () => {
		const html = draw(
			{ words: kept(3), sent: 1, setUp: true },
			answer({ sent: 1, failed: 3, refused: 1 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 1', dim: '3 APPROVED ARE KEPT' }]);
	});

	it('does not say the rest went when a word came back with no note id', () => {
		const html = draw(
			{ words: kept(2), sent: 1, setUp: true },
			answer({ sent: 1, failed: 2, refused: 1 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 1', dim: '2 APPROVED ARE KEPT' }]);
	});

	it('does not say the rest went when there was no rest: every word refused', () => {
		const html = draw(
			{ words: kept(2), sent: 0, setUp: true },
			answer({ sent: 0, failed: 2, refused: 2 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 2', dim: '2 APPROVED ARE KEPT' }]);
	});

	it('says Kumiko did not answer when nothing was refused and words are kept', () => {
		const html = draw(
			{ words: kept(2), sent: 0, setUp: true },
			answer({ sent: 0, failed: 2, refused: 0 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO DID NOT ANSWER', dim: '2 APPROVED ARE KEPT' }]);
	});

	it('says Kumiko is not set up, with the way to set it up', () => {
		const html = draw(
			{ words: kept(1), sent: 0, setUp: false },
			answer({ sent: 0, failed: 1, setUp: false })
		);
		expect(bands(html)).toEqual([
			{ head: "KUMIKO ISN'T SET UP", dim: '1 APPROVED ARE KEPT · SET IT UP →' }
		]);
	});

	it('says what was sent when everything went', () => {
		const html = draw({ words: [word()], sent: 2, setUp: true }, answer({ sent: 2 }));
		expect(bands(html)).toEqual([
			{ head: '✓ 2 SENT TO KUMIKO', dim: 'YOMU DECK · TAGGED TSUNDOKU' }
		]);
	});

	it('draws no band before any SEND when nothing is kept', () => {
		expect(bands(draw({ words: [word()], sent: 0, setUp: true }))).toEqual([]);
	});

	it('says only the rest went when the refused word is the one not kept', () => {
		// After the pass, the refused word is remembered, not pending: not kept.
		const html = draw(
			{ words: [word({ refused: { at: 1, error: '400' } })], sent: 2, setUp: true },
			answer({ sent: 2, failed: 1, refused: 1 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 1', dim: 'THE REST WENT' }]);
	});

	it('draws a refusal band with no dim part when the pass refused its only word', () => {
		const html = draw(
			{ words: [word({ refused: { at: 1, error: '400' } })], sent: 0, setUp: true },
			answer({ sent: 0, failed: 1, refused: 1 })
		);
		expect(bands(html)).toEqual([{ head: 'KUMIKO REFUSED 1', dim: null }]);
	});

	it('names the refusal in Portuguese', () => {
		overwriteGetLocale(() => 'pt-BR');
		const html = draw(
			{ words: kept(1), sent: 2, setUp: true },
			answer({ sent: 2, failed: 1, refused: 1 })
		);
		expect(bands(html)).toEqual([
			{ head: 'O KUMIKO RECUSOU 1', dim: '1 APROVADA FICA GUARDADA · AS OUTRAS FORAM' }
		]);
	});
});

describe('the words screen: a word Kumiko refused', () => {
	it('names the refusal on its row with the answer’s status, and leaves it unmarked', () => {
		const refused = word({ lemma: '一', refused: { at: 1, error: '400' } });
		const waiting = word({ lemma: '東門', pending: true });
		expect(rows(draw({ words: [refused, waiting], sent: 0, setUp: true }))).toEqual([
			{
				lemma: '一',
				chip: { wide: 'KUMIKO REFUSED IT · 400', phone: 'REFUSED 400' },
				approved: false
			},
			{ lemma: '東門', chip: null, approved: true }
		]);
	});

	it('draws no band on load, and offers no RETRY, when the refused word is all there is', () => {
		const html = draw({
			words: [word({ lemma: '一', refused: { at: 1, error: '404' } })],
			sent: 0,
			setUp: true
		});
		expect(bands(html)).toEqual([]);
		expect(sendForm(html)).toEqual({ action: '?/send', approve: '', disabled: true });
	});

	it('names the refusal on its row in Portuguese', () => {
		overwriteGetLocale(() => 'pt-BR');
		const html = draw({
			words: [word({ lemma: '一', refused: { at: 1, error: '400' } })],
			sent: 0,
			setUp: true
		});
		expect(rows(html)).toEqual([
			{
				lemma: '一',
				chip: { wide: 'RECUSADA PELO KUMIKO · 400', phone: 'RECUSOU 400' },
				approved: false
			}
		]);
	});
});
