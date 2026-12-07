import { describe, expect, it } from 'vitest';
import { edition } from '../src/lib/server/edition';

/**
 * Which tsundoku a server is (src/lib/server/edition.ts): the build says
 * self-hosted or web; inside the phone app the web build is LOCAL, said by
 * the server worker's name through `TSUNDOKU_EDITION` (web/process.js).
 */
describe('edition', () => {
	it('is self-hosted whatever the environment says, when the build is', () => {
		expect(edition(false, undefined)).toBe('self');
		expect(edition(false, 'local')).toBe('self');
	});

	it('is the web edition in a tab, and LOCAL only when the app named it so', () => {
		expect(edition(true, 'web')).toBe('web');
		expect(edition(true, undefined)).toBe('web');
		expect(edition(true, 'LOCAL')).toBe('web');
		expect(edition(true, 'local')).toBe('local');
	});

	it('reads this process by default: a spec runs as the self-hosted build', () => {
		expect(edition()).toBe('self');
	});
});
