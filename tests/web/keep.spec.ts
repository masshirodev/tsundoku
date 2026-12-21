/**
 * Keeping the web edition's library ($lib/web/keep): what SETTINGS says for
 * each answer the browser can give, and the asking itself, with the browser's
 * storage stood in for.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	ASKED_KEY,
	askToKeep,
	browserName,
	browserWords,
	keepAskBand,
	keepLines,
	onFirstAdd,
	readKeep,
	type KeepEnv
} from '$lib/web/keep';

const UA = {
	firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0',
	chrome:
		'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
	edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0',
	safari:
		'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
};

afterEach(() => overwriteGetLocale(() => 'en'));

describe('the browser’s name', () => {
	it('names each, Edge before the Chrome it also claims to be', () => {
		expect(browserName(UA.firefox)).toBe('FIREFOX');
		expect(browserName(UA.chrome)).toBe('CHROME');
		expect(browserName(UA.edge)).toBe('EDGE');
		expect(browserName(UA.safari)).toBe('SAFARI');
		expect(browserName('curl/8')).toBeNull();
	});
});

const NEVER = 'NEVER SAVED TO A FILE';

describe('a browser in words', () => {
	it('a label, a sentence’s start and its middle; a nameless one is the browser', () => {
		expect(browserWords('FIREFOX')).toEqual({
			caps: 'FIREFOX',
			first: 'Firefox',
			within: 'Firefox'
		});
		expect(browserWords(null)).toEqual({
			caps: 'THE BROWSER',
			first: 'Your browser',
			within: 'your browser'
		});
		overwriteGetLocale(() => 'pt-BR');
		// The Portuguese sentences carry their own article: "O {browser}".
		expect(browserWords(null)).toEqual({
			caps: 'NAVEGADOR',
			first: 'navegador',
			within: 'navegador'
		});
	});
});

describe('what SETTINGS says', () => {
	it('CLEARED BY ends with whether it was saved to a file, in all three answers', () => {
		for (const [persisted, asked] of [
			[true, true],
			[false, false],
			[false, true]
		])
			for (const saved of [NEVER, 'SAVED 3 DEC'])
				expect(
					keepLines('web', { persisted, asked, browser: 'CHROME' }, 'THIS DESKTOP', saved).cleared
						.meta
				).toBe(`NOTHING IS UPLOADED · NO OTHER COPY · ${saved}`);
	});

	it('on THIS PHONE: the app’s own storage, whatever the WebView answered, with no browser named', () => {
		for (const [persisted, asked] of [
			[true, true],
			[false, false],
			[false, true]
		])
			for (const browser of ['CHROME', null]) {
				const l = keepLines('local', { persisted, asked, browser }, 'THIS PHONE', NEVER);
				expect(l.band).toBeNull();
				expect(l.kept).toEqual({
					name: 'In the app’s own storage, on this phone',
					meta: 'KEPT ON THIS DEVICE',
					ask: null
				});
				expect(l.cleared).toEqual({
					name: 'Clearing the app’s data, or removing the app',
					meta: `NOTHING IS UPLOADED · NO OTHER COPY · ${NEVER}`
				});
				expect(JSON.stringify(l)).not.toMatch(/browser/i);
			}
	});

	it('kept: no band, and only clearing the site’s data removes it', () => {
		const l = keepLines(
			'web',
			{ persisted: true, asked: true, browser: 'FIREFOX' },
			'THIS TABLET',
			NEVER
		);
		expect(l.band).toBeNull();
		expect(l.kept).toEqual({
			name: 'In this browser, on this tablet',
			meta: "KEPT · FIREFOX WON'T CLEAR IT BY ITSELF",
			ask: null
		});
		expect(l.cleared.name).toMatch(/^Only you/);
	});

	it('never asked: no band (asking waits for the first series), and ASK', () => {
		const l = keepLines(
			'web',
			{ persisted: false, asked: false, browser: 'CHROME' },
			'THIS COMPUTER',
			NEVER
		);
		expect(l.band).toBeNull();
		expect(l.kept.meta).toBe('NOT KEPT FOR SURE · NOT ASKED YET');
		expect(l.kept.ask).toBe('ASK');
		expect(l.cleared.name).toMatch(/when the disk fills/);
	});

	it('asked and refused: the standing band, naming the browser, and ASK AGAIN', () => {
		const l = keepLines(
			'web',
			{ persisted: false, asked: true, browser: 'FIREFOX' },
			'THIS PHONE',
			NEVER
		);
		expect(l.band?.title).toBe('○ THIS BROWSER CAN CLEAR THE LIBRARY');
		expect(l.band?.detail).toMatch(/^FIREFOX WAS ASKED TO KEEP IT AND SAID NO\./);
		expect(l.band?.detail).toMatch(/THIS BROWSER HOLDS THE ONLY COPY\.$/);
		expect(l.kept).toEqual({
			name: 'In this browser, on this phone',
			meta: 'NOT KEPT FOR SURE · FIREFOX SAID NO',
			ask: 'ASK AGAIN'
		});
	});

	it('an unknown browser is “the browser”, never a blank', () => {
		const l = keepLines(
			'web',
			{ persisted: false, asked: true, browser: null },
			'THIS TABLET',
			NEVER
		);
		expect(l.band?.detail).toMatch(/^IT WAS ASKED/);
		expect(l.kept.meta).toBe('NOT KEPT FOR SURE · THE BROWSER SAID NO');
	});
	it('in Portuguese too, a named browser and an unknown one alike', () => {
		overwriteGetLocale(() => 'pt-BR');
		const refused = (browser: string | null) =>
			keepLines('web', { persisted: false, asked: true, browser }, 'THIS TABLET', 'NUNCA');
		expect(refused('FIREFOX')).toMatchObject({
			band: { title: '○ ESTE NAVEGADOR PODE APAGAR A BIBLIOTECA' },
			kept: { name: 'Neste navegador, em this tablet', ask: 'PEDIR DE NOVO' },
			cleared: { meta: 'NADA É ENVIADO · NENHUMA OUTRA CÓPIA · NUNCA' }
		});
		expect(refused('FIREFOX').band?.detail).toMatch(/^O FIREFOX FOI CONVIDADO/);
		expect(refused(null).band?.detail).toMatch(/^ELE FOI CONVIDADO/);
		expect(refused(null).kept.meta).toBe('NÃO ESTÁ GARANTIDA · O NAVEGADOR DISSE NÃO');
		expect(keepAskBand('FIREFOX').action).toBe('PERGUNTAR AO FIREFOX →');
		expect(keepAskBand(null)).toEqual({
			title: 'GUARDAR ESTA BIBLIOTECA NO NAVEGADOR',
			detail: 'O NAVEGADOR PERGUNTA UMA VEZ · ATÉ LÁ, UM DISCO CHEIO PODE APAGÁ-LA',
			action: 'PERGUNTAR →'
		});
	});
});

/** A browser whose storage answers `answer` when asked to persist. */
function env(answer: boolean, opts: { persisted?: boolean; storage?: boolean } = {}) {
	const items = new Map<string, string>();
	let persisted = opts.persisted ?? false;
	const e: KeepEnv = {
		storage:
			opts.storage === false
				? undefined
				: {
						persist: async () => {
							persisted = answer;
							return answer;
						},
						persisted: async () => persisted
					},
		local: {
			getItem: (k) => items.get(k) ?? null,
			setItem: (k, v) => void items.set(k, v)
		},
		userAgent: UA.firefox
	};
	return { e, items };
}

describe('asking', () => {
	it('reads the browser’s answer without asking', async () => {
		const { e } = env(true, { persisted: true });
		expect(await readKeep(e)).toEqual({ persisted: true, asked: false, browser: 'FIREFOX' });
	});

	it('remembers it asked, granted or not', async () => {
		const yes = env(true);
		expect(await askToKeep(yes.e)).toMatchObject({ persisted: true, asked: true });
		expect(yes.items.has(ASKED_KEY)).toBe(true);

		const no = env(false);
		expect(await askToKeep(no.e)).toMatchObject({ persisted: false, asked: true });
		expect(await readKeep(no.e)).toMatchObject({ persisted: false, asked: true });
	});

	it('a browser without the storage manager is simply not kept', async () => {
		const { e } = env(true, { storage: false });
		expect(await readKeep(e)).toMatchObject({ persisted: false });
		expect(await askToKeep(e)).toMatchObject({ persisted: false, asked: true });
	});
});

describe('the first ADD', () => {
	const state = (o: Partial<{ persisted: boolean; asked: boolean; browser: string | null }>) => ({
		persisted: false,
		asked: false,
		browser: 'FIREFOX',
		...o
	});

	it('offers Firefox a band, since it asks the visitor and only from a tap', () => {
		expect(onFirstAdd(state({}))).toBe('band');
		expect(keepAskBand('FIREFOX')).toEqual({
			title: 'KEEP THIS LIBRARY IN FIREFOX',
			detail: 'FIREFOX ASKS ONCE · UNTIL THEN, A FULL DISK COULD CLEAR IT',
			action: 'ASK FIREFOX →'
		});
	});

	it('asks Chrome, Edge and the rest at once, without a band', () => {
		for (const browser of ['CHROME', 'EDGE', 'SAFARI', null])
			expect(onFirstAdd(state({ browser }))).toBe('silent');
	});

	it('never asks twice, nor a browser that keeps it already', () => {
		expect(onFirstAdd(state({ asked: true }))).toBe('none');
		expect(onFirstAdd(state({ browser: 'CHROME', asked: true }))).toBe('none');
		expect(onFirstAdd(state({ persisted: true }))).toBe('none');
	});

	it('names no browser it does not know', () => {
		expect(keepAskBand(null)).toEqual({
			title: 'KEEP THIS LIBRARY IN THE BROWSER',
			detail: 'THE BROWSER ASKS ONCE · UNTIL THEN, A FULL DISK COULD CLEAR IT',
			action: 'ASK IT →'
		});
	});
});
