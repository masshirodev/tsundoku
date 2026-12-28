/**
 * A write lost in a takeover (src/lib/web/takeover.ts): answered as
 * SvelteKit's own refusal, so the screen stays and the layout's band says
 * NOTHING CHANGED with TRY AGAIN; anything else gets the plain 503.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'devalue';
import {
	LOST_TEXT,
	actionName,
	actionWords,
	isAction,
	lostAnswer,
	takenOver
} from '$lib/web/takeover';
import { editionHere } from '$lib/web/room';
import { notDone } from '$lib/web/words';
import { m } from '$lib/paraglide/messages';

// `$lib/refresh` imports `$app/state`, which only a Kit build has.
const refreshed = vi.hoisted(() => ({ times: 0 }));
vi.mock('$lib/refresh', () => ({
	refreshUnlessLeaving: async () => {
		refreshed.times += 1;
	}
}));
const { Installing } = await import('$lib/components/library-file/install.svelte');

const action = (url: string) =>
	new Request(url, { method: 'POST', headers: { 'x-sveltekit-action': 'true' }, body: 'a=1' });

describe('a request a takeover lost', () => {
	it('is answered, for a form action, as the failure use:enhance puts in page.form', async () => {
		const res = lostAnswer(action('https://t.test/?/newShelf'));
		expect(res.status).toBe(503);
		expect(res.headers.get('content-type')).toBe('application/json');
		const result = JSON.parse(await res.text());
		expect(result).toMatchObject({ type: 'failure', status: 503 });
		// SvelteKit's deserialize reads `data` with devalue.
		expect(parse(result.data)).toEqual({ lost: 'takeover', action: 'newShelf' });
	});

	it('is a plain 503 otherwise, a read or a post without enhance', async () => {
		for (const req of [
			new Request('https://t.test/api/x'),
			new Request('https://t.test/?/newShelf', { method: 'POST', body: 'a=1' })
		]) {
			const res = lostAnswer(req);
			expect(res.status).toBe(503);
			expect(await res.text()).toBe(LOST_TEXT);
		}
	});

	it('knows a form action by its method and SvelteKit’s header', () => {
		expect(isAction(action('https://t.test/?/x'))).toBe(true);
		expect(
			isAction(new Request('https://t.test/?/x', { headers: { 'x-sveltekit-action': 'true' } }))
		).toBe(false);
	});
});

describe('the band’s words for it', () => {
	it('names the action from its URL, empty for a page’s default action', () => {
		expect(actionName('https://t.test/?/newShelf')).toBe('newShelf');
		expect(actionName('https://t.test/series/3?/rate&x=1')).toBe('rate');
		expect(actionName('https://t.test/?/a%20b')).toBe('a b');
		expect(actionName('https://t.test/settings')).toBe('');
		expect(actionName('https://t.test/?q=1')).toBe('');
	});

	it('says it the way bands do', () => {
		expect(actionWords('newShelf')).toBe('NEW SHELF');
		expect(actionWords('undoSourceAdd')).toBe('UNDO SOURCE ADD');
		expect(actionWords('mark_read-all')).toBe('MARK READ ALL');
		expect(actionWords('')).toBe('');
	});

	it('reads the lost action out of page.form, and nothing else', () => {
		expect(takenOver({ lost: 'takeover', action: 'newShelf' })).toEqual({
			lost: 'takeover',
			action: 'newShelf'
		});
		expect(takenOver({ lost: 'takeover' })).toBeNull();
		expect(takenOver({ message: 'REFUSED' })).toBeNull();
		expect(takenOver(null)).toBeNull();
		expect(takenOver(undefined)).toBeNull();
	});
});

describe('INSTALL from a library file’s pages', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		refreshed.times = 0;
	});

	/** Each package's answer, as the relay or the library gives it. */
	function answering(by: Record<string, 'lost' | 'refused' | 'installed'>) {
		const asked: string[] = [];
		vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
			const pkg = String((init.body as FormData).get('pkg'));
			asked.push(pkg);
			const req = new Request(`https://t.test${url}`, init);
			if (by[pkg] === 'lost') return lostAnswer(req);
			const refused = { type: 'failure', status: 400, data: stringify({ message: 'NO' }) };
			const done = { type: 'success', status: 200, data: stringify({}) };
			return new Response(JSON.stringify(by[pkg] === 'refused' ? refused : done));
		});
		return asked;
	}

	it('does not count a package lost with the tab as one that did not install', async () => {
		const asked = answering({ a: 'lost', b: 'refused', c: 'lost', d: 'installed' });
		const installing = new Installing();
		await installing.install(['a', 'b', 'c', 'd']);
		// The run goes on past a lost package: the tab that took over answers the next.
		expect(asked).toEqual(['a', 'b', 'c', 'd']);
		expect(installing.failed).toBe(1);
		expect(installing.unsure).toBe(2);
		expect(installing.said).toBe(
			`${m.open_install_failed()} · ${notDone(editionHere(), 'change')}`
		);
		expect(installing.busy).toBe(false);
		// The rows are read again, so one that did install is drawn done.
		expect(refreshed.times).toBe(1);
	});

	it('says each alone, and nothing when every package installed', async () => {
		answering({ a: 'lost', b: 'refused', c: 'installed' });
		const installing = new Installing();
		await installing.install(['a']);
		expect([installing.failed, installing.unsure]).toEqual([0, 1]);
		expect(installing.said).toBe(notDone(editionHere(), 'change'));
		await installing.install(['b']);
		expect([installing.failed, installing.unsure]).toEqual([1, 0]);
		expect(installing.said).toBe(m.open_install_failed());
		await installing.install(['c']);
		expect([installing.failed, installing.unsure]).toEqual([0, 0]);
		expect(installing.said).toBe('');
	});
});
