/**
 * A library file between the editions, in real browsers (doc/LIBRARY-FILE.md,
 * "The three editions"): a library made in the tab, saved through the page's
 * own `fetch` and read here by Node; the other way, the file Node wrote read
 * by the reader itself in a worker of this browser; and the same save on THIS
 * PHONE, the app stood in for as local-start.e2e.ts does.
 *
 * Every series is invented. Nothing is asked of another site.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { backup } from '../../tests/helpers/mihon-fixture';
import { fromBlob, seal } from '../../src/lib/library-file/container.ts';
import { SLICE_BYTES } from '../../src/lib/library-file/pieces.ts';
import { openLibraryFile } from '../../src/lib/library-file/read.ts';
import { highlightsArea } from '../../src/lib/server/data-dirs.ts';
import { climb } from '../../src/lib/server/db.ts';
import { fillLibrary } from '../../src/lib/server/library-file/fill.ts';
import { rootsUnder } from '../../src/lib/server/library-file/roots.ts';
import { sampleLibrary, T0 } from '../../src/lib/server/library-file/sample.ts';
import { saveLibrary } from '../../src/lib/server/library-file/write.ts';
import { nodeStubs } from '../node-stubs.js';

type Values = Record<string, unknown>;

const HIDDEN_TITLE = 'Paper Lantern Hidden';
const title = (i: number) => `Paper Lantern ${String(i).padStart(4, '0')}`;

/** A backup of invented series beside the fixture's, two chapters each, the first read. */
function file(count: number): Buffer {
	const more = Array.from({ length: count }, (_, i) => [
		[1, 2131019126180322627n],
		[2, `/series/paper-lantern-${i}`],
		[3, i === 0 ? HIDDEN_TITLE : title(i)],
		...[1, 2].map((n) => [
			16,
			[
				[1, `/chapters/paper-lantern-${i}-${n}`],
				[2, `Chapter ${n}`],
				[9, { f32: n }],
				[4, n === 1]
			]
		]),
		[100, true]
	]);
	return gzipSync(backup([], more as never));
}

async function alone(context: BrowserContext, baseURL: string) {
	const origin = new URL(baseURL).origin;
	await context.route(
		(url) => /^https?:/.test(url.href) && url.origin !== origin,
		(route) => route.abort()
	);
}

async function open(page: Page, path: string) {
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-web-boot', 'ready', { timeout: 60_000 });
	await expect(page.locator('#svelte-announcer')).toBeAttached({ timeout: 60_000 });
}

/** A library in the tab: a backup imported, one series rated and on a shelf, one hidden. */
async function library(page: Page, count: number) {
	await open(page, '/import');
	await page.getByLabel('The backup file').setInputFiles({
		name: 'app.mihon_2026-11-02_03-14.tachibk',
		mimeType: 'application/octet-stream',
		buffer: file(count)
	});
	await page.getByRole('button', { name: /^IMPORT [\d,]+ SERIES →$/ }).click({ timeout: 60_000 });
	await expect(page.getByRole('heading', { name: /series came in\.$/ })).toBeVisible({
		timeout: 120_000
	});
	const id = async (t: string) => {
		await open(page, '/?shelf=all&sort=title');
		const tile = page.locator('.grid .tile:visible', { hasText: t }).first();
		await tile.click({ timeout: 30_000 });
		await page.waitForURL(/\/series\/\d+/, { timeout: 30_000 });
		return Number(/\/series\/(\d+)/.exec(page.url())![1]);
	};
	const act = (action: string, fields: Record<string, string>) =>
		page.evaluate(
			async ([to, values]) => {
				const body = new FormData();
				for (const [k, v] of Object.entries(values)) body.append(k, v);
				const res = await fetch(`/?/${to}`, {
					method: 'POST',
					body,
					headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
				});
				return ((await res.json()) as { type: string }).type;
			},
			[action, fields] as const
		);
	const rated = String(await id(title(1)));
	expect(await act('rate', { id: rated, rating: '7' })).toBe('success');
	expect(await act('shelf', { id: rated, name: 'Lantern shelf' })).toBe('success');
	expect(await act('hide', { id: String(await id(HIDDEN_TITLE)), on: '1' })).toBe('success');
}

/** Saves through the page, as the SAVE screen will, and brings the bytes here. */
async function save(page: Page, choices: object) {
	const got = await page.evaluate(async (body) => {
		const res = await fetch('/api/library-file', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const blob = await res.blob();
		const url = await new Promise<string>((resolve) => {
			const r = new FileReader();
			r.onload = () => resolve(String(r.result));
			r.readAsDataURL(blob);
		});
		return {
			status: res.status,
			name: res.headers.get('content-disposition'),
			data: url.slice(url.indexOf(',') + 1)
		};
	}, choices);
	expect(got.status).toBe(200);
	return { name: got.name, file: new Blob([new Uint8Array(Buffer.from(got.data, 'base64'))]) };
}

async function read(blob: Blob, password?: string) {
	const source = await openLibraryFile(fromBlob(blob), { password });
	const records: { t: string; v: Values }[] = [];
	const { manifest, counts } = await source.checked(
		(i) => void ('t' in i && records.push({ t: i.t, v: i.v }))
	);
	const db = new Database(':memory:');
	db.pragma('foreign_keys = ON');
	climb(db);
	await fillLibrary(db, source, { rootFor: rootsUnder('/library') });
	return { manifest, counts, records, db };
}

const series = (db: Database.Database) =>
	db
		.prepare(
			`SELECT s.title, s.rating, s.hidden,
				(SELECT GROUP_CONCAT(c.name) FROM collection_series cs JOIN collections c ON c.id = cs.collection_id WHERE cs.series_id = s.id AND c.name = 'Lantern shelf') AS shelf,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id) AS chapters,
				(SELECT COUNT(*) FROM entries e WHERE e.series_id = s.id AND e.read_at IS NOT NULL) AS read
			FROM series s WHERE s.title LIKE 'Paper Lantern%' ORDER BY s.title`
		)
		.all();
const made = (count: number) =>
	Array.from({ length: count - 1 }, (_, i) => ({
		title: title(i + 1),
		rating: i === 0 ? 7 : 0,
		hidden: 0,
		shelf: i === 0 ? 'Lantern shelf' : null,
		chapters: 2,
		read: 1
	}));

test('a library made in the tab is saved, and Node opens the same one', async ({
	context,
	page,
	baseURL,
	browserName
}) => {
	test.setTimeout(300_000);
	await alone(context, baseURL!);
	await library(page, 30);
	const { name, file: shown } = await save(page, { hidden: true });
	expect(name).toMatch(
		new RegExp(
			`^attachment; filename="tsundoku-web-${browserName === 'firefox' ? 'firefox' : 'chrome'}-\\d{4}-\\d\\d-\\d\\d\\.tsundoku"$`
		)
	);
	const off = await read(shown);
	expect(off.manifest).toMatchObject({
		edition: 'web',
		install: browserName === 'firefox' ? 'web-firefox' : 'web-chrome'
	});
	expect(series(off.db)).toEqual(made(30));
	expect(off.counts.hidden).toBe(0);
	expect(JSON.stringify(off.records)).not.toContain(HIDDEN_TITLE);

	// With reveal on, and locked: the hidden one is in, marked.
	expect(
		await page.evaluate(async () => {
			const res = await fetch('/api/command', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ command: 'reveal' })
			});
			return ((await res.json()) as { ok: boolean }).ok;
		})
	).toBe(true);
	const { file: locked } = await save(page, { hidden: true, password: 'a quiet word' });
	await expect(read(locked)).rejects.toThrow(/locked/);
	const on = await read(locked, 'a quiet word');
	expect(series(on.db)).toEqual([
		...made(30),
		{ title: HIDDEN_TITLE, rating: 0, hidden: 1, shelf: null, chapters: 2, read: 1 }
	]);
	expect(on.counts.hidden).toBeGreaterThan(off.counts.hidden);
});

test.describe('the reader in a browser’s worker', () => {
	let out = '';
	let bundle = '';
	let server: Server;
	let origin = '';

	test.beforeAll(async () => {
		test.setTimeout(180_000);
		mkdirSync(join(process.cwd(), 'temp'), { recursive: true });
		out = mkdtempSync(join(process.cwd(), 'temp', 'web-library-file-e2e-'));
		bundle = join(out, 'bundle');
		const here = (f: string) => join(process.cwd(), f);
		await build({
			configFile: false,
			logLevel: 'warn',
			plugins: [
				nodeStubs() as never,
				{
					name: 'library-file-worker',
					enforce: 'pre',
					resolveId: (id) =>
						id === 'better-sqlite3'
							? here('web/sqlite.js')
							: id === 'undici'
								? here('web/undici.js')
								: id === 'sharp'
									? here('web/sharp.js')
									: null
				}
			],
			resolve: {
				conditions: ['worker', 'browser', 'import', 'module', 'default'],
				alias: { $lib: here('src/lib') }
			},
			define: {
				'process.env.NODE_ENV': '"production"',
				__WEB_EDITION__: 'true',
				__CLOUD_CONFIG__: '{}'
			},
			build: {
				outDir: bundle,
				target: 'es2022',
				minify: false,
				lib: {
					entry: here('web/tests/library-file-worker.ts'),
					formats: ['es'],
					fileName: () => 'worker.js'
				}
			}
		});
		const types: Record<string, string> = {
			'.js': 'text/javascript',
			'.wasm': 'application/wasm'
		};
		server = createServer((req, res) => {
			const path = new URL(req.url!, 'http://x').pathname;
			if (path === '/') {
				res.setHeader('content-type', 'text/html');
				return res.end('<!doctype html><title>the reader</title>');
			}
			try {
				const bytes = readFileSync(join(bundle, path.replaceAll('..', '')));
				res.setHeader('content-type', types[extname(path)] ?? 'application/octet-stream');
				res.end(bytes);
			} catch {
				res.statusCode = 404;
				res.end();
			}
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		origin = `http://localhost:${(server.address() as AddressInfo).port}`;
	});
	test.afterAll(async () => {
		if (server) await new Promise((r) => server.close(r));
		if (out) rmSync(out, { recursive: true, force: true });
	});

	type Answer = {
		saved?: string;
		series?: number;
		counts?: Values;
		refusal?: Values;
		taken?: number;
		unhandled?: number;
		error?: string;
		ms?: Values;
	};
	/** The file given to the worker on a page of its own origin, and what it answers. */
	async function opens(page: Page, bytes: Buffer, password: string | null, by: object) {
		await page.goto(origin);
		return page.evaluate(
			async ([data, word, who]) => {
				const bin = Uint8Array.from(atob(data as string), (c) => c.charCodeAt(0));
				const worker = new Worker('/worker.js', { type: 'module' });
				const answer = await new Promise<Record<string, unknown>>((resolve) => {
					worker.onmessage = (e) => resolve(e.data as Record<string, unknown>);
					worker.onerror = (e) => resolve({ error: e.message || 'the worker did not load' });
					worker.postMessage({ file: new Blob([bin]), password: word, by: who });
				});
				worker.terminate();
				if (answer.saved instanceof Blob) {
					const b = new Uint8Array(await answer.saved.arrayBuffer());
					let text = '';
					for (let i = 0; i < b.length; i += 0x8000)
						text += String.fromCharCode(...b.subarray(i, i + 0x8000));
					answer.saved = btoa(text);
				}
				return answer;
			},
			[bytes.toString('base64'), password, by] as const
		) as Promise<Answer>;
	}

	test('opens the file Node wrote, and saves the same library again', async ({ page }) => {
		const area = highlightsArea({
			HIGHLIGHTS_DIR: join(out, `highlights-${test.info().project.name}`)
		});
		const db = new Database(':memory:');
		climb(db);
		sampleLibrary(db, { hidden: true, area: area.root });
		// A clip past one block, so it crosses them in this browser too.
		writeFileSync(join(area.root, 'clips/3.mkv'), Buffer.alloc(3_000_000, 'a clip '));
		const by = { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 } as const;
		const wrote = async (password?: string) =>
			Buffer.from(
				await new Response(
					saveLibrary(db, { mode: 'all', pictures: true, password, area, by })
				).arrayBuffer()
			);

		const answer = await opens(page, await wrote('a quiet word'), 'a quiet word', by);
		expect(answer.error ?? answer.refusal).toBeUndefined();
		test.info().annotations.push({ type: 'ms', description: JSON.stringify(answer.ms) });
		const theirs = await read(new Blob([new Uint8Array(Buffer.from(answer.saved!, 'base64'))]));
		const ours = await read(new Blob([new Uint8Array(await wrote())]));
		expect(ours.counts.pictures).toBe(4);
		// An extension, a plugin, a server and a sign-in aren't written: they aren't there.
		const elsewhere = ['extension', 'plugin', 'server', 'tracker', 'cloud', 'source', 'end'];
		const kept = (r: typeof ours.records) => r.filter((x) => !elsewhere.includes(x.t));
		expect(kept(theirs.records)).toEqual(kept(ours.records));
		expect(answer.counts).toEqual(ours.counts);
		expect(answer.series).toBe(ours.counts.series + ours.counts.browsed);
	});

	test('refuses a wrong password, a cut file and a damaged one, as Node does', async ({ page }) => {
		const db = new Database(':memory:');
		climb(db);
		sampleLibrary(db, { hidden: false });
		const by = { app: '2.1', install: 'made-up', edition: 'self', savedAt: T0 } as const;
		const area = highlightsArea({ HIGHLIGHTS_DIR: join(out, 'none') });
		const whole = Buffer.from(
			await new Response(
				saveLibrary(db, { mode: 'shown', pictures: false, password: 'right', area, by })
			).arrayBuffer()
		);
		const refusal = async (bytes: Buffer, word: string | null) =>
			(await opens(page, bytes, word, by)).refusal;
		expect(await refusal(whole, 'wrong')).toEqual({ reason: 'wrong-password' });
		expect(await refusal(whole, '')).toEqual({ reason: 'wrong-password' });
		expect(await refusal(whole, null)).toEqual({ reason: 'locked', bytes: whole.length });
		const cut = whole.subarray(0, whole.length - 9);
		expect(await refusal(cut, 'right')).toEqual({ reason: 'cut-short', got: cut.length });
		const bad = Buffer.from(whole);
		bad[200] ^= 1;
		expect(await refusal(bad, 'right')).toMatchObject({ reason: 'damaged' });
		expect((await opens(page, whole, 'right', by)).series).toBeGreaterThan(5);
	});

	test('stops a piece that unpacks to hundreds of MiB before it is made', async ({ page }) => {
		const MiB = 1024 * 1024;
		const packed = async (parts: Uint8Array[]) => {
			const source = new ReadableStream<BufferSource>({
				pull(c) {
					const next = parts.shift();
					if (next) c.enqueue(next as Uint8Array<ArrayBuffer>);
					else c.close();
				}
			});
			return Buffer.from(
				await new Response(source.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()
			);
		};
		/** An open file, sealed as any, with this one piece of text inside. */
		const fileOf = async (deflated: Buffer) => {
			const head = Buffer.alloc(5);
			head[0] = 1;
			head.writeUInt32BE(deflated.length, 1);
			const parts: Uint8Array[] = [];
			const inside = async function* () {
				yield Buffer.concat([head, deflated]);
			};
			for await (const p of seal(inside(), null)) parts.push(p);
			return Buffer.concat(parts);
		};
		const start = Buffer.from(
			`${JSON.stringify({ t: 'library', format: 1, app: '2.1', install: 'x', edition: 'self' })}\n`
		);
		const spaces = new Uint8Array(MiB).fill(32);
		const bomb = await packed([start, ...Array<Uint8Array>(400).fill(spaces)]);
		// Small enough to be taken for a piece, and many slices long.
		expect(bomb.length).toBeLessThan(MiB);
		expect(bomb.length).toBeGreaterThan(10 * SLICE_BYTES);

		const stopped = await opens(page, await fileOf(bomb), null, {});
		expect(stopped.error).toBeUndefined();
		expect(stopped.refusal).toEqual({ reason: 'too-large', what: 'piece', limit: MiB });
		// What was given is what was made: one slice, and at most one more on its way.
		expect(stopped.taken).toBeGreaterThan(0);
		expect(stopped.taken).toBeLessThanOrEqual(2 * SLICE_BYTES);
		expect(stopped.unhandled).toBe(0);

		// Cut, and wrong, past the first slice: damaged, and no rejection left over.
		const noise = randomBytes(60_000).toString('base64');
		const good = await packed([start, Buffer.from(noise)]);
		expect(good.length).toBeGreaterThan(3 * SLICE_BYTES);
		const block = Buffer.concat([Buffer.from([0, 0, 0x80, 0xff, 0x7f]), Buffer.alloc(0x8000, 32)]);
		for (const bad of [
			good.subarray(0, 2 * SLICE_BYTES),
			good.subarray(0, good.length - 5),
			// Two blocks of plain bytes, then one of a kind deflate doesn't have.
			Buffer.concat([block, block, Buffer.alloc(40_000, 7)])
		]) {
			const answer = await opens(page, await fileOf(bad), null, {});
			expect(answer.error).toBeUndefined();
			expect(answer.refusal).toEqual({
				reason: 'damaged',
				what: 'a piece that doesn’t unpack'
			});
			expect(answer.unhandled).toBe(0);
		}
	});
});

test.describe('on THIS PHONE', () => {
	test.skip(
		({ browserName }) => browserName !== 'chromium',
		"the phone app's WebView is a Chromium"
	);

	test('the app’s own library is saved as a phone’s, and Node opens it', async ({
		context,
		page,
		baseURL
	}) => {
		test.setTimeout(300_000);
		await alone(context, baseURL!);
		// The app as LOCAL's origin sees it: its bridge is there, and answers nothing.
		await context.addInitScript(() => {
			const port = {
				onmessage: null as ((e: { data: string }) => void) | null,
				postMessage(text: string) {
					const id = text.split('\u0001')[0];
					queueMicrotask(() => port.onmessage?.({ data: `${id}\u0001ERR nothing in this test` }));
				}
			};
			Object.assign(window, {
				tsundokuNative: port,
				TsundokuTV: {
					servers: () => '[]',
					welcome: () => undefined,
					open: () => undefined,
					holds: () => undefined,
					named: () => undefined
				}
			});
		});
		await library(page, 8);
		const { name, file: saved } = await save(page, {});
		expect(name).toMatch(/filename="tsundoku-phone-\d{4}-\d\d-\d\d\.tsundoku"/);
		const { manifest, db } = await read(saved);
		expect(manifest).toMatchObject({ edition: 'local', install: 'phone' });
		expect(series(db)).toEqual(made(8));
	});
});
