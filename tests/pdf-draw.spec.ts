import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * pdf.js stood in for: every document a `getDocument` opened, in order, each
 * let go once its `destroy` is called, after which its `getPage` fails as
 * pdf.js' does once its transport is gone. A page is held until the case
 * lets it go: `hold` gives each `getPage` call, counted from 1 across
 * documents, the promise it waits on first.
 */
const pdfjs = vi.hoisted(() => ({
	docs: [] as { gone: boolean; destroyed: number }[],
	/** What each `getDocument` was given, in the same order. */
	asked: [] as Record<string, unknown>[],
	pages: 0,
	hold: (() => Promise.resolve()) as (call: number) => Promise<void>
}));

/**
 * The files' side: every `readFile`'s path, every handle opened and closed,
 * and reads through a handle failing as node:fs fails an I/O error while
 * `failReads` is set.
 */
const io = vi.hoisted(() => ({
	readFiles: [] as string[],
	opened: 0,
	closed: 0,
	failReads: false
}));
vi.mock('node:fs/promises', async (real) => {
	const fs = await real<typeof import('node:fs/promises')>();
	return {
		...fs,
		readFile: (...a: Parameters<typeof fs.readFile>) => {
			io.readFiles.push(String(a[0]));
			return fs.readFile(...a);
		},
		open: async (...a: Parameters<typeof fs.open>) => {
			const fh = await fs.open(...a);
			io.opened++;
			const read = fh.read.bind(fh) as (...r: unknown[]) => Promise<unknown>;
			const close = fh.close.bind(fh);
			return Object.assign(fh, {
				read: (...r: unknown[]) =>
					io.failReads
						? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }))
						: read(...r),
				close: () => {
					io.closed++;
					return close();
				}
			});
		}
	};
});

vi.mock('pdfjs-dist', () => ({
	// pdf.js' own, as it is (build/pdf.mjs): a range handed to the listener
	// `transportReady` set, which its worker's stream is.
	PDFDataRangeTransport: class {
		#listener: (m: unknown) => void = () => {};
		constructor(
			readonly length: number,
			readonly initialData: Uint8Array
		) {}
		onDataRange(begin: number, chunk: Uint8Array) {
			this.#listener({ type: 'range', begin, chunk });
		}
		transportReady(listener: (m: unknown) => void) {
			this.#listener = listener;
		}
	},
	getDocument: (asked: Record<string, unknown>) => {
		const state = { gone: false, destroyed: 0 };
		pdfjs.docs.push(state);
		pdfjs.asked.push(asked);
		const doc = {
			numPages: 1,
			async getPage() {
				await pdfjs.hold(++pdfjs.pages);
				if (state.gone) throw new Error('Transport destroyed');
				return {
					getViewport: () => ({ width: 200, height: 300 }),
					render: () => ({ promise: Promise.resolve(), cancel() {} }),
					cleanup() {}
				};
			}
		};
		return {
			promise: Promise.resolve(doc),
			destroy: async () => {
				state.gone = true;
				state.destroyed++;
			}
		};
	}
}));
vi.mock('pdfjs-dist/build/pdf.worker.mjs', () => ({}));

// Once, at the top: several `import()`s of a mocked module in one turn get
// the real one after the first.
const { draw, measure } = await import('../src/lib/server/archive/pdf-draw.ts');
const { pdfFacts } = await import('../src/lib/server/archive/pdf.ts');
const { ComicError, LIMITS } = await import('../src/lib/server/archive/cache.ts');
const { cMapNames } = await import('../src/lib/server/archive/pdf-cmaps.ts');

const fixtures = join(process.cwd(), 'tests/fixtures/formats');
/** Files that exist, for the handle `documentOf` opens; the stand-in reads only what a case asks of them. */
const P = join(fixtures, 'owner-password.pdf');
const Q = join(fixtures, 'tide-charts.pdf');
/** pdf-draw.ts' own, not exported: a document is let go a minute after its last job. */
const IDLE_MS = 60_000;
const limits = { ...LIMITS };

const said = (p: Promise<unknown>) =>
	p.then(
		() => 'read',
		(e: unknown) => (e instanceof ComicError ? e.why : `not ours: ${String(e)}`)
	);
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 10_000 && !ready(); i++) await new Promise((r) => setImmediate(r));
	if (!ready()) throw new Error('never came');
};
/** Page calls held by number; `open(n)` lets the `n`th go. */
const holding = () => {
	const gates = new Map<number, () => void>();
	const shut = new Map<number, Promise<void>>();
	const at = (n: number) => {
		if (!shut.has(n)) shut.set(n, new Promise<void>((r) => gates.set(n, r)));
		return shut.get(n)!;
	};
	pdfjs.hold = at;
	return {
		open: (n: number) => {
			at(n);
			gates.get(n)!();
		},
		openAll: () => {
			for (const n of [...shut.keys()]) gates.get(n)!();
		}
	};
};

describe('the PDF document a tab keeps between pages', () => {
	afterEach(() => {
		Object.assign(LIMITS, limits);
		pdfjs.hold = () => Promise.resolve();
		vi.useRealTimers();
	});

	/** Lets whatever document is held go, so the next case starts with none. */
	const settle = async () => {
		vi.advanceTimersByTime(IDLE_MS + 1);
		await until(() => pdfjs.docs.every((d) => d.gone));
	};

	it('is never let go under a job given its turn while a late one still had it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const pages = holding();
		const first = pdfjs.docs.length;
		try {
			LIMITS.ms = 1000;
			// A measure whose time runs out while pdf.js is still at its page.
			const late = said(pdfFacts(P, measure));
			await until(() => pdfjs.pages === 1);
			vi.advanceTimersByTime(LIMITS.ms + 1);
			expect(await late).toBe('large');

			// The next job on the same PDF has the turn, and the same document.
			LIMITS.ms = 10 * IDLE_MS;
			const next = pdfFacts(P, measure);
			await until(() => pdfjs.pages === 2);
			expect(pdfjs.docs.length).toBe(first + 1);

			// The late one ends, and a minute goes by while the next is at its page.
			pages.open(1);
			await new Promise((r) => setImmediate(r));
			vi.advanceTimersByTime(IDLE_MS + 1);
			await new Promise((r) => setImmediate(r));
			expect(pdfjs.docs[first].gone).toBe(false);
			pages.open(2);
			expect(await next).toEqual([{ w: 200, h: 300, picture: null, why: 'encrypted' }]);

			// And a minute after the last job, it goes.
			expect(pdfjs.docs[first].gone).toBe(false);
			await settle();
			expect(pdfjs.docs[first].destroyed).toBe(1);
		} finally {
			pages.openAll();
		}
	});

	it('is never let go while a job begun since the last one ended is still in it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		const first = pdfjs.docs.length;
		try {
			// Two jobs in the document at once, as a late one and the next are.
			const a = measure(P, signal);
			await until(() => pdfjs.pages === base + 1);
			const b = measure(P, signal);
			await until(() => pdfjs.pages === base + 2);
			pages.open(base + 1);
			await a;
			pages.open(base + 2);
			await b;
			// A third, then a minute: the countdown the first two left may not end it.
			const c = measure(P, signal);
			await until(() => pdfjs.pages === base + 3);
			vi.advanceTimersByTime(IDLE_MS + 1);
			await new Promise((r) => setImmediate(r));
			expect(pdfjs.docs[first].gone).toBe(false);
			pages.open(base + 3);
			expect(await c).toEqual([{ w: 200, h: 300 }]);
			expect(pdfjs.docs.length).toBe(first + 1);
			await settle();
			expect(pdfjs.docs[first].destroyed).toBe(1);
		} finally {
			pages.openAll();
		}
	});

	it('is let go a minute after the latest job ends, not a minute after an earlier one', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const signal = new AbortController().signal;
		const first = pdfjs.docs.length;
		await measure(P, signal);
		vi.advanceTimersByTime(IDLE_MS / 2);
		await measure(P, signal);
		expect(pdfjs.docs.length).toBe(first + 1);
		// A minute after the first, half of one after the second.
		vi.advanceTimersByTime(IDLE_MS / 2 + 1);
		await new Promise((r) => setImmediate(r));
		expect(pdfjs.docs[first].gone).toBe(false);
		vi.advanceTimersByTime(IDLE_MS / 2);
		await until(() => pdfjs.docs[first].gone);
		expect(pdfjs.docs[first].destroyed).toBe(1);
	});

	it('neither lets go nor loses a PDF’s new document when its earlier document’s timer runs out', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		const first = pdfjs.docs.length;
		try {
			// P read; its minute starts.
			const a = measure(P, signal);
			pages.open(base + 1);
			await a;
			// A job on Q lets P's document go, and one on P opens it anew while
			// Q's is still at its page.
			const b = said(measure(Q, signal));
			await until(() => pdfjs.pages === base + 2);
			const c = measure(P, signal);
			await until(() => pdfjs.pages === base + 3);
			expect(pdfjs.docs.length).toBe(first + 3);
			expect([pdfjs.docs[first].gone, pdfjs.docs[first + 1].gone]).toEqual([true, true]);
			pages.open(base + 2);
			expect(await b).toMatch(/^not ours: .*Transport destroyed/);
			// The first document's minute runs out while P's new one has a job in it.
			vi.advanceTimersByTime(IDLE_MS + 1);
			await new Promise((r) => setImmediate(r));
			expect(pdfjs.docs[first + 2].gone).toBe(false);
			pages.open(base + 3);
			expect(await c).toEqual([{ w: 200, h: 300 }]);
			// Still the one held, so it goes a minute after its own last job.
			vi.advanceTimersByTime(IDLE_MS + 1);
			await until(() => pdfjs.docs[first + 2].gone);
		} finally {
			pages.openAll();
		}
	});

	it('lets the document held go a minute after its last job, though a job in one let go ends after it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		const first = pdfjs.docs.length;
		try {
			// P's job is still at its page when one on Q lets P's document go.
			const a = said(measure(P, signal));
			await until(() => pdfjs.pages === base + 1);
			const b = measure(Q, signal);
			await until(() => pdfjs.pages === base + 2);
			expect(pdfjs.docs[first].gone).toBe(true);
			pages.open(base + 2);
			await b;
			// P's late job ends after Q's: Q's minute is still the one that runs.
			pages.open(base + 1);
			expect(await a).toMatch(/^not ours: .*Transport destroyed/);
			vi.advanceTimersByTime(IDLE_MS + 1);
			await until(() => pdfjs.docs[first + 1].gone);
			expect(pdfjs.docs[first + 1].destroyed).toBe(1);
		} finally {
			pages.openAll();
		}
	});

	it('is held by a page being drawn as by a measure, and let go a minute after it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		// A canvas that draws nothing: pdf.js is stood in for, and only the document is at stake.
		vi.stubGlobal(
			'OffscreenCanvas',
			class {
				getContext = () => ({ fillRect() {} });
				convertToBlob = async () => new Blob([new Uint8Array([1])], { type: 'image/webp' });
			}
		);
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		const first = pdfjs.docs.length;
		try {
			const a = measure(P, signal);
			await until(() => pdfjs.pages === base + 1);
			const b = draw(P, 0, { w: 200, h: 300 }, signal);
			await until(() => pdfjs.pages === base + 2);
			pages.open(base + 1);
			await a;
			vi.advanceTimersByTime(IDLE_MS + 1);
			await new Promise((r) => setImmediate(r));
			expect(pdfjs.docs[first].gone).toBe(false);
			pages.open(base + 2);
			expect(await b).toEqual({ bytes: new Uint8Array([1]), type: 'image/webp' });
			vi.advanceTimersByTime(IDLE_MS + 1);
			await until(() => pdfjs.docs[first].gone);
			expect(pdfjs.docs.length).toBe(first + 1);
		} finally {
			pages.openAll();
			vi.unstubAllGlobals();
		}
	});

	/** The range reader the last `getDocument` was given, and what it answers. */
	const rangesAsked = () => {
		const asked = pdfjs.asked.at(-1)!;
		const range = asked.range as {
			length: number;
			transportReady: (listener: (m: unknown) => void) => void;
			requestDataRange: (begin: number, end: number) => void;
		};
		const got: { type: string; begin: number; chunk: Uint8Array }[] = [];
		range.transportReady((m) => got.push(m as (typeof got)[number]));
		return { asked, range, got };
	};

	it('reads the PDF by range from one handle, never whole, and closes it when the document is let go', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const signal = new AbortController().signal;
		const [opened, closed, first] = [io.opened, io.closed, pdfjs.docs.length];
		io.readFiles.length = 0;
		await measure(Q, signal);
		expect(io.readFiles).toEqual([]);
		expect([io.opened - opened, io.closed - closed]).toEqual([1, 0]);
		const { asked, range, got } = rangesAsked();
		const size = statSync(Q).size;
		// pdf.js reads only what it asks for, and never streams the rest.
		expect([asked.data, asked.disableAutoFetch, asked.disableStream]).toEqual([
			undefined,
			true,
			true
		]);
		expect([asked.length, range.length]).toEqual([size, size]);
		range.requestDataRange(0, 8);
		range.requestDataRange(size - 6, size);
		await until(() => got.length === 2);
		const bytes = readFileSync(Q);
		expect(got).toEqual([
			{ type: 'range', begin: 0, chunk: new Uint8Array(bytes.subarray(0, 8)) },
			{ type: 'range', begin: size - 6, chunk: new Uint8Array(bytes.subarray(size - 6)) }
		]);
		expect(io.closed - closed).toBe(0);
		await settle();
		expect([pdfjs.docs[first].gone, io.closed - closed]).toEqual([true, 1]);
	});

	it('refuses a job at once as unreadable when its file can’t be read, and lets the document go', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		const first = pdfjs.docs.length;
		try {
			// pdf.js waiting on a range the file can't give: no timer runs, and
			// the job is refused all the same, with the file's word, not damage.
			const facts = said(pdfFacts(P, measure));
			await until(() => pdfjs.pages === base + 1);
			const closed = io.closed;
			const { range } = rangesAsked();
			io.failReads = true;
			range.requestDataRange(0, 8);
			expect(await facts).toBe('unreadable');
			await until(() => io.closed - closed === 1);
			expect(pdfjs.docs[first].gone).toBe(true);
			// The next job opens it anew.
			io.failReads = false;
			const again = measure(P, signal);
			pages.open(base + 2);
			expect(await again).toEqual([{ w: 200, h: 300 }]);
			expect(pdfjs.docs.length).toBe(first + 2);
			// One that isn't there is the file's word too.
			expect(await said(measure(join(fixtures, 'not-here.pdf'), signal))).toBe('unreadable');
		} finally {
			io.failReads = false;
			pages.openAll();
		}
	});

	it('refuses a job as unreadable when its file is shorter than when it was opened', async () => {
		const pages = holding();
		const signal = new AbortController().signal;
		const base = pdfjs.pages;
		try {
			const job = said(measure(Q, signal));
			await until(() => pdfjs.pages === base + 1);
			const { range } = rangesAsked();
			// A range past what the file now holds: it was cut since.
			range.requestDataRange(range.length - 4, range.length + 4);
			expect(await job).toBe('unreadable');
		} finally {
			pages.openAll();
		}
	});
});

describe('what pdf.js would fetch, answered from the build', () => {
	const cmaps = join(process.cwd(), 'node_modules/pdfjs-dist/cmaps');

	it('carries every cMap pdfjs-dist ships', () => {
		const shipped = readdirSync(cmaps).filter((f) => f.endsWith('.bcmap'));
		expect(shipped.length).toBeGreaterThan(100);
		expect(cMapNames().sort()).toEqual(shipped.sort());
	});

	it('answers a cMap with its bytes, and refuses one it doesn’t carry and a standard font', async () => {
		await measure(Q, new AbortController().signal);
		const Carried = pdfjs.asked.at(-1)!.BinaryDataFactory as new () => {
			fetch: (asked: { kind: string; filename: string }) => Promise<Uint8Array>;
		};
		const carried = new Carried();
		const got = await carried.fetch({ kind: 'cMapUrl', filename: 'UniJIS-UCS2-H.bcmap' });
		expect(Buffer.from(got).equals(readFileSync(join(cmaps, 'UniJIS-UCS2-H.bcmap')))).toBe(true);
		await expect(carried.fetch({ kind: 'cMapUrl', filename: 'Made-Up-H.bcmap' })).rejects.toThrow(
			'is not carried'
		);
		await expect(
			carried.fetch({ kind: 'standardFontDataUrl', filename: 'FoxitSans.pfb' })
		).rejects.toThrow('is not carried');
	});
});
