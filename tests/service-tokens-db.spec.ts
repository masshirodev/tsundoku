import { afterEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
delete process.env.RANOBE_TOKEN;
delete process.env.KUMIKO_TOKEN;
delete process.env.KUMIKO_DECK;

const { getSetting, setSetting } = await import('$lib/server/settings');
const {
	kumikoAccount,
	kumikoRow,
	ranobeToken,
	ranobeTokenRow,
	removeKumiko,
	removeRanobeToken,
	saveKumiko,
	saveRanobeToken
} = await import('$lib/server/service-tokens');

/**
 * The tokens typed in SETTINGS › CATALOGUES (doc/SECRETS.md, "Typed in
 * SETTINGS"): a `settings` row of this install's own, the environment's
 * winning, only the last four ever shown again.
 */
afterEach(() => {
	delete process.env.RANOBE_TOKEN;
	delete process.env.KUMIKO_TOKEN;
	delete process.env.KUMIKO_DECK;
	removeRanobeToken();
	removeKumiko();
});

const takes = async () => 'ok' as const;
const refuses = async () => 'refused' as const;

describe('Ranobe’s token', () => {
	it('is nowhere until one is typed or set, and then says where it came from', async () => {
		expect(ranobeTokenRow()).toEqual({ source: null, endsIn: '' });
		expect(ranobeToken()).toBe('');

		expect(await saveRanobeToken('plant-ranobe-typed-1a2b', takes)).toBe('ok');
		expect(ranobeTokenRow()).toEqual({ source: 'saved', endsIn: '1a2b' });
		expect(ranobeToken()).toBe('plant-ranobe-typed-1a2b');
	});

	it('the environment’s wins over a typed one, and a typed one is kept beneath it', async () => {
		expect(await saveRanobeToken('plant-ranobe-typed-1a2b', takes)).toBe('ok');
		process.env.RANOBE_TOKEN = 'plant-ranobe-env-9z8y';
		expect(ranobeTokenRow()).toEqual({ source: 'env', endsIn: '9z8y' });
		expect(ranobeToken()).toBe('plant-ranobe-env-9z8y');
		// A blank variable is no token: the typed one is in use.
		process.env.RANOBE_TOKEN = '  ';
		expect(ranobeToken()).toBe('plant-ranobe-typed-1a2b');
		expect(ranobeTokenRow().source).toBe('saved');
	});

	it('SAVE trims, keeps only what the check takes, and REMOVE takes the token alone', async () => {
		let asked = '';
		const check = async (t: string) => ((asked = t), 'ok' as const);
		expect(await saveRanobeToken('   ', check)).toBe('empty');
		expect(asked).toBe('');
		expect(await saveRanobeToken('  plant-ranobe-first-aaaa \n', check)).toBe('ok');
		expect(asked).toBe('plant-ranobe-first-aaaa');
		expect(getSetting('ranobe_token')).toBe('plant-ranobe-first-aaaa');
		// A refused REPLACE leaves the token in use.
		expect(await saveRanobeToken('plant-ranobe-second-bbbb', refuses)).toBe('refused');
		expect(getSetting('ranobe_token')).toBe('plant-ranobe-first-aaaa');
		// A check that never answers writes nothing either.
		await expect(
			saveRanobeToken('plant-ranobe-third-cccc', async () => {
				throw new Error('offline');
			})
		).rejects.toThrow('offline');
		expect(getSetting('ranobe_token')).toBe('plant-ranobe-first-aaaa');

		setSetting('tmdb_key', 'plant-tmdb-beside-dddd');
		removeRanobeToken();
		expect(ranobeTokenRow()).toEqual({ source: null, endsIn: '' });
		// Only the token: the TMDB key beside it stays.
		expect(getSetting('tmdb_key')).toBe('plant-tmdb-beside-dddd');
	});
});

describe('Kumiko’s token and deck', () => {
	it('are nowhere until both are typed, and a half is not saved', () => {
		expect(kumikoRow()).toEqual({ source: null, endsIn: '', deck: '' });
		expect(saveKumiko('plant-kumiko-typed-7k7k', '  ')).toBe('empty');
		expect(saveKumiko('  ', 'plant-deck')).toBe('empty');
		expect(getSetting('kumiko_token')).toBe('');
		expect(getSetting('kumiko_deck')).toBe('');

		expect(saveKumiko(' plant-kumiko-typed-7k7k ', ' plant-deck ')).toBe('ok');
		expect(kumikoRow()).toEqual({ source: 'saved', endsIn: '7k7k', deck: 'plant-deck' });
		expect(kumikoAccount()).toEqual({
			token: 'plant-kumiko-typed-7k7k',
			deck: 'plant-deck',
			source: 'saved'
		});
	});

	it('the environment wins as a pair when it names a token, and REMOVE takes the typed pair', () => {
		expect(saveKumiko('plant-kumiko-typed-7k7k', 'plant-deck')).toBe('ok');
		process.env.KUMIKO_TOKEN = 'plant-kumiko-env-5e5e';
		process.env.KUMIKO_DECK = 'plant-deck-env';
		expect(kumikoRow()).toEqual({ source: 'env', endsIn: '5e5e', deck: 'plant-deck-env' });
		// Its deck alone: never the one typed here.
		delete process.env.KUMIKO_DECK;
		expect(kumikoAccount()).toEqual({ token: 'plant-kumiko-env-5e5e', deck: '', source: 'env' });
		// A deck in the environment with no token there leaves the typed pair in use.
		delete process.env.KUMIKO_TOKEN;
		process.env.KUMIKO_DECK = 'plant-deck-env';
		expect(kumikoAccount().source).toBe('saved');
		expect(kumikoAccount().deck).toBe('plant-deck');

		removeKumiko();
		expect(getSetting('kumiko_token')).toBe('');
		expect(getSetting('kumiko_deck')).toBe('');
	});
});
