import { afterEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
delete process.env.RANOBE_TOKEN;

const { getSetting, setSetting } = await import('$lib/server/settings');
const { ranobeToken, ranobeTokenRow, removeRanobeToken, saveRanobeToken } =
	await import('$lib/server/service-tokens');

/**
 * The tokens typed in SETTINGS › CATALOGUES (doc/SECRETS.md, "Typed in
 * SETTINGS"): a `settings` row of this install's own, the environment's
 * winning, only the last four ever shown again.
 */
afterEach(() => {
	delete process.env.RANOBE_TOKEN;
	removeRanobeToken();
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
