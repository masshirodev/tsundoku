import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';

// An extension's icon (routes/api/browse/icon): its address is the
// repository's to name, so the server fetches it as any address someone else
// named, on the internet only and to a limit (net-guard.ts). What the
// repository serves from the origin the reader typed is the one exception.

const icons = mkdtempSync(join(tmpdir(), 'tsundoku-icons-'));
let iconUrl = '';
let repoBase = 'https://repo.example/good';

vi.mock('$lib/server/db', () => ({
	getDb: () => ({ prepare: () => ({ get: () => ({ url: `${repoBase}/plugins.min.json` }) }) })
}));
vi.mock('$lib/server/prefs', () => ({ isRevealed: () => true }));
vi.mock('$lib/server/engine/browse', () => ({ browseSources: () => [] }));
vi.mock('$lib/server/novels/plugins', () => ({
	findNovelListing: () => ({ iconUrl, repoId: 1 }),
	installedPlugins: () => []
}));
vi.mock('$lib/server/engine/extensions', () => ({
	findListing: () => ({ iconUrl, repoBase }),
	iconsDir: () => icons
}));
vi.mock('node:dns/promises', () => ({
	lookup: async (host: string) => [
		{ address: host === 'inside.example' ? '192.168.1.10' : '93.184.215.14', family: 4 }
	]
}));

const { GET } = await import('../src/routes/api/browse/icon/[pkg]/+server');
const get = (pkg: string) =>
	GET({ params: { pkg }, cookies: {} } as unknown as Parameters<typeof GET>[0]);

afterEach(() => {
	vi.unstubAllGlobals();
	repoBase = 'https://repo.example/good';
});
/** The network, answering every address with a picture; what was asked of it. */
async function network() {
	const png = await sharp({ create: { width: 200, height: 120, channels: 3, background: '#345' } })
		.png()
		.toBuffer();
	const asked: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			asked.push(url);
			return new Response(new Uint8Array(png));
		})
	);
	return asked;
}
afterAll(() => rmSync(icons, { recursive: true, force: true }));

describe('an extension’s icon', () => {
	it('is never fetched from the workstation’s own network', async () => {
		const fetch = vi.fn(async () => new Response('secret'));
		vi.stubGlobal('fetch', fetch);
		for (const [i, at] of [
			'http://127.0.0.1:42143/api/admin',
			'http://[::ffff:127.0.0.1]/x.png',
			'http://inside.example/x.png',
			'http://100.101.102.103/x.png'
		].entries()) {
			iconUrl = at;
			await expect(get(`a.local${i}`), at).rejects.toMatchObject({ status: 404 });
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		['an extension’s', 'a.own', 'http://127.0.0.1:8081/good'],
		['an extension’s, by a name', 'a.named', 'https://inside.example/good'],
		['an LNReader plugin’s', 'ln:own', 'https://192.168.1.10:8443/good']
	])('is fetched from a repository the reader typed, local or not: %s', async (_, pkg, base) => {
		const asked = await network();
		repoBase = base;
		iconUrl = `${base}/icon/x.png`;
		const res = await get(pkg);
		expect(asked).toEqual([iconUrl]);
		const { width, height } = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
		expect([width, height]).toEqual([80, 80]);
	});

	it.each(['a.elsewhere', 'ln:elsewhere'])(
		'is refused anywhere else on the reader’s own network (%s)',
		async (pkg) => {
			const asked = await network();
			repoBase = 'https://192.168.1.10:8443/good';
			for (const [i, at] of [
				'https://192.168.1.10:8444/good/icon/x.png', // another port of the same host
				'http://192.168.1.10:8443/good/icon/x.png', // another scheme
				'https://192.168.1.11:8443/good/icon/x.png', // another device
				'https://[::ffff:192.168.1.10]:8443/good/icon/x.png' // the same one, spelled another way
			].entries()) {
				iconUrl = at;
				await expect(get(`${pkg}${i}`), at).rejects.toMatchObject({ status: 404 });
			}
			expect(asked).toEqual([]);
		}
	);

	it('follows no redirect from the typed origin to another local host', async () => {
		const asked: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				asked.push(url);
				return new Response(null, {
					status: 302,
					headers: { location: 'http://127.0.0.1:42143/api/admin' }
				});
			})
		);
		repoBase = 'https://192.168.1.10:8443/good';
		iconUrl = `${repoBase}/icon/x.png`;
		await expect(get('a.redirected')).rejects.toMatchObject({ status: 404 });
		expect(asked).toEqual([iconUrl]);
	});

	it('is not read past its limit', async () => {
		let pulled = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(c) {
				pulled += 1024 * 1024;
				c.enqueue(new Uint8Array(1024 * 1024));
			}
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(body))
		);
		iconUrl = 'https://icons.example/huge.png';
		await expect(get('a.huge')).rejects.toMatchObject({ status: 404 });
		expect(pulled).toBeLessThanOrEqual(6 * 1024 * 1024);
	});
});
