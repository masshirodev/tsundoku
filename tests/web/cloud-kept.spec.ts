/**
 * What this browser keeps of each cloud service (src/lib/web/cloud/kept.ts;
 * doc/WEB-CLOUD.md, "What the browser keeps"), and what every screen sees of
 * the services at once (state.svelte.ts). IndexedDB is a stand-in holding one
 * store in a map, answering the way a browser's does: a request's result
 * first, the transaction's end after.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudAnswer } from '$lib/web/cloud/view';

const stores = new Map<string, Map<string, unknown>>();
let failNext = false;

function request<T>(result: () => T) {
	const r: { result?: T } = {};
	return { r, run: () => (r.result = result()) };
}

const fakeIndexedDB = {
	open(name: string) {
		const req: {
			result?: unknown;
			error?: unknown;
			onupgradeneeded?: () => void;
			onsuccess?: () => void;
			onerror?: () => void;
		} = {};
		queueMicrotask(() => {
			const isNew = !stores.has(name);
			const data = stores.get(name) ?? new Map<string, unknown>();
			stores.set(name, data);
			req.result = {
				createObjectStore: () => {},
				close: () => {},
				transaction: () => {
					const tx: {
						oncomplete?: () => void;
						onerror?: () => void;
						onabort?: () => void;
						error?: unknown;
						objectStore: () => unknown;
					} = {
						objectStore: () => {
							const done = <T>(f: () => T) => {
								const q = request(f);
								queueMicrotask(() => {
									if (failNext) {
										failNext = false;
										tx.error = new Error('quota');
										tx.onabort?.();
										return;
									}
									q.run();
									tx.oncomplete?.();
								});
								return q.r;
							};
							return {
								get: (k: string) => done(() => structuredClone(data.get(k))),
								getAll: () => done(() => [...data.values()].map((v) => structuredClone(v))),
								put: (v: unknown, k: string) => done(() => data.set(k, structuredClone(v)) && k),
								delete: (k: string) => done(() => data.delete(k) && undefined)
							};
						}
					};
					return tx;
				}
			};
			if (isNew) req.onupgradeneeded?.();
			req.onsuccess?.();
		});
		return req;
	}
};

vi.stubGlobal('indexedDB', fakeIndexedDB);

// The library's answer, as `/api/cloud` would give it.
const said = vi.hoisted(() => ({ answer: null as unknown }));
vi.mock('$lib/web/cloud/page', () => ({ cloudNow: async () => said.answer }));

const kept = await import('$lib/web/cloud/kept');

beforeEach(() => {
	stores.clear();
	failNext = false;
});

describe('a service’s record in this browser', () => {
	it('is nothing until written, then read back whole', async () => {
		expect(await kept.readKept('drive')).toBeNull();
		await kept.writeKept({ ...kept.emptyKept('drive'), account: 'reader@example.com' });
		expect(await kept.readKept('drive')).toMatchObject({
			service: 'drive',
			account: 'reader@example.com',
			way: 'cloud',
			picks: []
		});
	});

	it('is changed in place, starting from an empty one', async () => {
		const a = await kept.updateKept('dropbox', (k) => ({ ...k, way: 'copy' }));
		expect(a).toEqual({ ...kept.emptyKept('dropbox'), way: 'copy' });
		await kept.updateKept('dropbox', (k) => ({ ...k, account: 'Reader' }));
		expect(await kept.readKept('dropbox')).toMatchObject({ way: 'copy', account: 'Reader' });
	});

	it('lists every service kept, and forgets one', async () => {
		await kept.writeKept(kept.emptyKept('drive'));
		await kept.writeKept(kept.emptyKept('onedrive'));
		expect((await kept.readAllKept()).map((k) => k.service).sort()).toEqual(['drive', 'onedrive']);
		await kept.forgetKept('drive');
		expect(await kept.readKept('drive')).toBeNull();
		expect(await kept.readAllKept()).toHaveLength(1);
	});

	it('says a write the browser refused', async () => {
		failNext = true;
		await expect(kept.writeKept(kept.emptyKept('drive'))).rejects.toThrow('quota');
	});
});

describe('what every screen sees', () => {
	const setAnswer = (a: { services: CloudAnswer[] } | null) => (said.answer = a);

	const service = (o: Partial<CloudAnswer>): CloudAnswer =>
		({ service: 'drive', present: true, readAt: 10, copy: null, ...o }) as CloudAnswer;

	it('takes the library’s answer, and keeps the last when there is none', async () => {
		const s = await import('$lib/web/cloud/state.svelte');
		setAnswer({ services: [service({})] });
		expect(await s.refreshCloud()).toHaveLength(1);
		expect(s.serviceNow('drive')).toMatchObject({ readAt: 10 });
		expect(s.serviceNow('dropbox')).toBeNull();
		setAnswer(null);
		expect(await s.refreshCloud()).toHaveLength(1);
	});

	it('asks again after a RESCAN until a service is read after it, or ten minutes pass', async () => {
		const s = await import('$lib/web/cloud/state.svelte');
		vi.useFakeTimers({ now: 1_000 });
		try {
			s.scanStarted();
			setAnswer({ services: [service({ readAt: 500 })] });
			await s.refreshCloud();
			expect(s.cloud.scanSince).toBe(1_000);
			expect(s.settling(s.cloud.now)).toBe(true);
			setAnswer({ services: [service({ readAt: 1_200 })] });
			await s.refreshCloud();
			expect(s.cloud.scanSince).toBeNull();
			expect(s.settling(s.cloud.now)).toBe(false);

			s.scanStarted();
			setAnswer({ services: [service({ readAt: 500 })] });
			vi.setSystemTime(1_000 + 600_001);
			await s.refreshCloud();
			expect(s.cloud.scanSince).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('settles while a first read or a copy is under way', async () => {
		const s = await import('$lib/web/cloud/state.svelte');
		s.cloud.scanSince = null;
		expect(s.settling([service({ readAt: null })])).toBe(true);
		expect(s.settling([service({ present: false, readAt: null })])).toBe(false);
		expect(s.settling([service({ copy: { finished: false } as CloudAnswer['copy'] })])).toBe(true);
		expect(s.settling([service({ copy: { finished: true } as CloudAnswer['copy'] })])).toBe(false);
	});
});
