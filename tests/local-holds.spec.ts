import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appBridgeStub } from './app-bridge-stub';

/**
 * LOCAL telling the app what it holds (src/lib/app/local-holds.ts): only the
 * web edition inside the app says it, with the origin's storage as its bytes.
 */

type Win = Record<string, unknown> & { TsundokuTV?: unknown; __tvMessages?: string[] };
let w: Win;

async function holds() {
	vi.resetModules();
	return import('../src/lib/app/local-holds');
}

function standUp() {
	w.TsundokuTV = { holds: () => undefined };
	appBridgeStub({ shape: 'message' });
}

const sent = () =>
	(w.__tvMessages ?? []).map((m) => JSON.parse(m) as { method: string; args: string[] });

beforeEach(() => {
	w = {};
	vi.stubGlobal('window', w);
	vi.stubGlobal('location', { origin: 'https://local.tsundoku.invalid' });
	vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 3_400_000 }) } });
});

afterEach(() => vi.unstubAllGlobals());

describe('tellHolds', () => {
	it('sends the series and the storage used, from the web edition inside the app', async () => {
		standUp();
		await (await holds()).tellHolds(14, true);
		expect(sent()).toEqual([
			{ method: 'holds', args: ['https://local.tsundoku.invalid', '14', '3400000'] }
		]);
	});

	it('says nothing from a computer’s page, or with no bridge', async () => {
		standUp();
		await (await holds()).tellHolds(14, false);
		expect(sent()).toEqual([]);
		delete w.TsundokuTV;
		await (await holds()).tellHolds(14, true);
		expect(sent()).toEqual([]);
	});

	it('sends -1 for the bytes where the browser cannot say', async () => {
		standUp();
		vi.stubGlobal('navigator', {
			storage: {
				estimate: async () => {
					throw new Error('no');
				}
			}
		});
		await (await holds()).tellHolds(2.4, true);
		vi.stubGlobal('navigator', {});
		await (await holds()).tellHolds(3, true);
		expect(sent().map((m) => m.args.slice(1))).toEqual([
			['2', '-1'],
			['3', '-1']
		]);
	});
});
