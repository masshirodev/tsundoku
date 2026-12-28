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
