/**
 * Google Drive under `drive.file` (src/lib/web/cloud/drive.ts, files.ts,
 * http.ts, client.ts; doc/WEB-CLOUD.md, "Google Drive" and "When things go
 * wrong"): what the picker hands back becomes the picks, ADD MORE adds, the
 * picks become the files under `/cloud/drive` (in their folder's name when
 * the app may see it, loose otherwise), Drive-Back's summary, the four
 * failures, ranged reads, a RESCAN that finds a file gone, and the token
 * renewed once on a 401 where the service allows it. Drive's API is a fake
 * `fetch`; the titles are invented.
 */
import { describe, expect, it } from 'vitest';
import {
	DRIVE_API,
	FOLDER_MIME,
	addPicks,
	driveAccount,
	driveDownload,
	driveFiles,
	driveFolderName,
	driveRead,
	driveStat,
	pickSummary,
	picksOf,
	unnamedParents,
	type DrivePick
} from '$lib/web/cloud/drive';
import { bytesOf, listed, safeName, uniquePaths } from '$lib/web/cloud/files';
import { CloudError, call, failureOfStatus, range, rangedBytes } from '$lib/web/cloud/http';
import {
	clientOf,
	tokenFor,
	withToken,
	type ServiceClient,
	type TokenStore
} from '$lib/web/cloud/client';
import { emptyKept, type CloudKept } from '$lib/web/cloud/kept';
import { SignInError, type Token } from '$lib/web/cloud/oauth';
import { NO_CONFIG } from '$lib/web/cloud/services';

const file = (id: string, name: string, parentId: string | null, size = 100): DrivePick => ({
	id,
	name,
	folder: false,
	size,
	mtime: 1,
	parentId
});
const folder = (id: string, name: string): DrivePick => ({
	id,
	name,
	folder: true,
	size: 0,
	mtime: 0,
	parentId: null
});

describe('what the picker hands back', () => {
	it('reads the picker’s documents as picks, folders told apart', () => {
		const picks = picksOf({
			action: 'picked',
			docs: [
				{
					id: 'f1',
					name: 'v01.cbz',
					mimeType: 'application/zip',
					sizeBytes: '2048',
					lastEditedUtc: 5,
					parentId: 'p1'
				},
				{ id: 'd1', name: 'Series A', mimeType: FOLDER_MIME },
				{ id: 'd2', type: 'folder', parentId: '' },
				{ id: 'f2', sizeBytes: 'x' }
			]
		});
		expect(picks).toEqual([
			{ id: 'f1', name: 'v01.cbz', folder: false, size: 2048, mtime: 5, parentId: 'p1' },
			{ id: 'd1', name: 'Series A', folder: true, size: 0, mtime: 0, parentId: null },
			{ id: 'd2', name: 'd2', folder: true, size: 0, mtime: 0, parentId: null },
			{ id: 'f2', name: 'f2', folder: false, size: 0, mtime: 0, parentId: null }
		]);
		expect(picksOf({ action: 'cancel' })).toEqual([]);
		expect(picksOf({ action: 'picked' })).toEqual([]);
	});

	it('adds each pick to the last, the same file once', () => {
		const a = [file('f1', 'v01.cbz', 'p'), file('f2', 'v02.cbz', 'p')];
		const b = [{ ...file('f2', 'v02.cbz', 'p'), size: 9 }, file('f3', 'v03.cbz', 'p')];
		expect(addPicks(a, b).map((p) => [p.id, p.size])).toEqual([
			['f1', 100],
			['f2', 9],
			['f3', 100]
		]);
	});

	it('asks Drive only for the folder names it doesn’t know yet', () => {
		const picks = [
			folder('pA', 'Series A'),
			file('1', 'a.cbz', 'pA'),
			file('2', 'b.cbz', 'pB'),
			file('3', 'c.cbz', null),
			file('4', 'd.cbz', 'pC')
		];
		expect(unnamedParents(picks, { pC: 'Series C' })).toEqual(['pB']);
	});
});

describe('the files under /cloud/drive', () => {
	const picks = [
		folder('pA', 'Series A'),
		file('a2', 'v10.cbz', 'pA'),
		file('a1', 'v2.cbz', 'pA'),
		file('b1', 'Book.epub', 'pB', 50),
		file('l1', 'loose.cbz', null, 70),
		file('x1', 'notes.txt', 'pA'),
		file('r1', 'old.cbr', 'pA', 30)
	];

	it('puts a file in its folder’s name when known, loose otherwise, in reading order', () => {
		expect(driveFiles(picks, {}).map((f) => f.path)).toEqual([
			'Book.epub',
			'loose.cbz',
			'Series A/old.cbr',
			'Series A/v2.cbz',
			'Series A/v10.cbz'
		]);
		expect(driveFiles(picks, { pB: 'Novels' }).map((f) => f.path)).toContain('Novels/Book.epub');
	});

	it('keeps two files of one name apart by their id', () => {
		const same = [file('abcdef123', 'v01.cbz', null), file('zyxwvu987', 'v01.cbz', null)];
		expect(driveFiles(same, {}).map((f) => f.path)).toEqual(['v01.cbz', 'v01 (zyxwvu).cbz']);
		expect(
			uniquePaths([
				{ id: 'one', path: 'A/x', size: 1, mtime: 0 },
				{ id: 'two222', path: 'A/x', size: 1, mtime: 0 }
			]).map((f) => f.path)
		).toEqual(['A/x', 'A/x (two222)']);
	});

	it('makes a name a path can carry', () => {
		expect(safeName('a/b.cbz')).toBe('a∕b.cbz');
		expect(safeName('..')).toBe('_');
		expect(safeName('')).toBe('_');
		expect(listed('x.CBZ')).toBe(true);
		expect(listed('x.epub')).toBe(true);
		expect(listed('x.cbr')).toBe(true);
		expect(listed('x.cb7')).toBe(true);
		expect(listed('x.7z')).toBe(true);
		expect(listed('x.cbt')).toBe(true);
		expect(listed('x.txt')).toBe(false);
		expect(bytesOf([{ size: 2 }, { size: 3 }])).toBe(5);
	});

	it('sums Drive-Back by folder, the loose files last, and names what isn’t read', () => {
		const s = pickSummary(
			[
				...picks,
				file('p1', 'Art book.pdf', 'pA', 40),
				file('p2', 'app.mihon.tachibk', 'pA', 5),
				folder('pE', 'Empty one')
			],
			{}
		);
		// The CBR and the PDF read, each counted as what it is; the backup is named.
		expect(s.groups).toEqual([
			{ folder: 'Series A', files: 4, bytes: 270, formats: { CBZ: 2, CBR: 1, PDF: 1 }, notRead: 0 },
			{ folder: null, files: 2, bytes: 120, formats: { EPUB: 1, CBZ: 1 }, notRead: 0 }
		]);
		expect(s.empty).toEqual([{ id: 'pE', name: 'Empty one' }]);
		expect(s.notRead).toEqual({ backup: 1 });
		expect(s.files).toBe(6);
		expect(s.bytes).toBe(390);
	});

	it('counts a CBR, a 7z and a tar as what they are, never as a CBZ, and reads them', () => {
		const s = pickSummary(
			[
				file('s1', 'Side.cb7', null, 10),
				file('s2', 'Extra.7z', null, 10),
				file('s3', 'Notes.cbt', null, 10),
				file('s4', 'Pages.zip', null, 10),
				file('s5', 'Old.cbr', null, 10),
				file('s6', 'Older.rar', null, 10)
			],
			{}
		);
		expect(s.groups).toEqual([
			{
				folder: null,
				files: 6,
				bytes: 60,
				formats: { '7Z': 2, CBT: 1, CBZ: 1, CBR: 2 },
				notRead: 0
			}
		]);
		expect(s.notRead).toEqual({});
	});
});

/** A fake Drive: answers by path, and keeps what it was asked. */
function drive(answers: Record<string, () => Response>) {
	const asked: { url: string; headers: Record<string, string> }[] = [];
	const f = async (url: string, init?: RequestInit) => {
		asked.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
		const path = url.slice(DRIVE_API.length);
		const answer = answers[path];
		if (!answer) return new Response('not found', { status: 404 });
		return answer();
	};
	return { f, asked };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

describe('asking Drive', () => {
	it('names who signed in, with the token', async () => {
		const d = drive({
			'/about?fields=user(displayName,emailAddress)': () =>
				json({ user: { emailAddress: 'reader@example.com', displayName: 'Reader' } })
		});
		expect(await driveAccount(d.f, 'tok')).toBe('reader@example.com');
		expect(d.asked[0]!.headers.authorization).toBe('Bearer tok');
		const named = drive({
			'/about?fields=user(displayName,emailAddress)': () => json({ user: { displayName: 'R' } })
		});
		expect(await driveAccount(named.f, 't')).toBe('R');
		const none = drive({ '/about?fields=user(displayName,emailAddress)': () => json({}) });
		expect(await driveAccount(none.f, 't')).toBe('');
	});

	it('names a folder when Drive says, and nothing when it won’t', async () => {
		const d = drive({
			'/files/p1?fields=name': () => json({ name: 'Series A' }),
			'/files/p2?fields=name': () => new Response('forbidden', { status: 403 }),
			'/files/p4?fields=name': () => json({})
		});
		expect(await driveFolderName(d.f, 't', 'p1')).toBe('Series A');
		expect(await driveFolderName(d.f, 't', 'p2')).toBeNull();
		expect(await driveFolderName(d.f, 't', 'p3')).toBeNull();
		expect(await driveFolderName(d.f, 't', 'p4')).toBeNull();
		const down = drive({ '/files/p1?fields=name': () => new Response('', { status: 503 }) });
		await expect(driveFolderName(down.f, 't', 'p1')).rejects.toMatchObject({ kind: 'down' });
	});

	it('finds a file trashed or gone, and a kept one as it is now', async () => {
		const d = drive({
			'/files/a?fields=size,modifiedTime,trashed': () =>
				json({ size: '512', modifiedTime: '2024-01-02T00:00:00Z' }),
			'/files/b?fields=size,modifiedTime,trashed': () => json({ trashed: true }),
			'/files/d?fields=size,modifiedTime,trashed': () => json({}),
			'/files/e?fields=size,modifiedTime,trashed': () => new Response('', { status: 401 })
		});
		expect(await driveStat(d.f, 't', 'a')).toEqual({
			size: 512,
			mtime: Date.parse('2024-01-02T00:00:00Z')
		});
		expect(await driveStat(d.f, 't', 'b')).toBe('gone');
		expect(await driveStat(d.f, 't', 'c')).toBe('gone');
		expect(await driveStat(d.f, 't', 'd')).toEqual({ size: 0, mtime: 0 });
		await expect(driveStat(d.f, 't', 'e')).rejects.toMatchObject({ kind: 'signin' });
	});

	it('reads a range, and cuts a whole answer to it', async () => {
		const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
		const ranged = drive({
			'/files/a?alt=media': () => new Response(bytes.slice(2, 5), { status: 206 })
		});
		expect([...(await driveRead(ranged.f, 't', 'a', 2, 5))]).toEqual([2, 3, 4]);
		expect(ranged.asked[0]!.headers.range).toBe('bytes=2-4');
		const whole = drive({ '/files/a?alt=media': () => new Response(bytes, { status: 200 }) });
		expect([...(await driveRead(whole.f, 't', 'a', 2, 5))]).toEqual([2, 3, 4]);
		const r = await driveDownload(whole.f, 't', 'a');
		expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
		expect(range(0, 1)).toBe('bytes=0-0');
		expect([...(await rangedBytes(new Response(bytes, { status: 206 }), 0, 3))]).toEqual([0, 1, 2]);
	});
});

describe('a service’s failures, the same for all three', () => {
	it('says a status as one of four', () => {
		expect(failureOfStatus(401)).toBe('signin');
		expect(failureOfStatus(404)).toBe('gone');
		expect(failureOfStatus(410)).toBe('gone');
		expect(failureOfStatus(429)).toBe('down');
		expect(failureOfStatus(502)).toBe('down');
		expect(failureOfStatus(403)).toBe('failed');
	});

	it('says Dropbox’s missing path as gone, a network failure as down', async () => {
		const conflict = async () =>
			new Response('{"error_summary":"path/not_found/.."}', { status: 409 });
		await expect(call(conflict, 'u', 't')).rejects.toMatchObject({ kind: 'gone' });
		const other = async () => new Response('{"error_summary":"other"}', { status: 409 });
		await expect(call(other, 'u', 't')).rejects.toMatchObject({ kind: 'failed' });
		const offline = async () => {
			throw new TypeError('Failed to fetch');
		};
		await expect(call(offline, 'u', 't')).rejects.toBeInstanceOf(CloudError);
		await expect(call(offline, 'u', 't')).rejects.toMatchObject({ kind: 'down' });
	});
});

/** A token store over one record, keeping what was written. */
function store(token: Token | null, kept: Partial<CloudKept> = {}) {
	let k: CloudKept | null =
		token === undefined ? null : { ...emptyKept('dropbox'), ...kept, token };
	const written: Token[] = [];
	const s: TokenStore = {
		read: async () => k,
		write: async (_service, t) => {
			written.push(t);
			if (k) k = { ...k, token: t };
		}
	};
	return { s, written, forget: () => (k = null) };
}

const config = { ...NO_CONFIG, dropboxAppKey: 'key', onedriveClientId: 'client' };
const tokenEndpoint = (access: string) => async () =>
	new Response(JSON.stringify({ access_token: access, expires_in: 3600 }), { status: 200 });

describe('the token, ready to use', () => {
	const fresh: Token = { access: 'a', expiresAt: 10_000_000, refresh: 'r', refreshUntil: null };
	const old: Token = { access: 'a', expiresAt: 0, refresh: 'r', refreshUntil: null };

	it('uses a fresh token as it is', async () => {
		const { s, written } = store(fresh);
		expect(await tokenFor('dropbox', config, s, tokenEndpoint('b'), 0)).toBe('a');
		expect(written).toEqual([]);
	});

	it('renews an old one with no window, and keeps it', async () => {
		const { s, written } = store(old);
		expect(await tokenFor('dropbox', config, s, tokenEndpoint('b'), 1000)).toBe('b');
		expect(written.map((t) => t.access)).toEqual(['b']);
	});

	it('says SIGN IN AGAIN where only a window could renew, and when signed out', async () => {
		const google = store({ ...old, refresh: null });
		await expect(tokenFor('drive', config, google.s, tokenEndpoint('b'), 1)).rejects.toBeInstanceOf(
			SignInError
		);
		const out = store(null);
		await expect(tokenFor('dropbox', config, out.s, tokenEndpoint('b'), 1)).rejects.toMatchObject({
			why: 'quiet'
		});
		out.forget();
		await expect(tokenFor('dropbox', config, out.s, tokenEndpoint('b'), 1)).rejects.toMatchObject({
			why: 'quiet'
		});
	});

	it('renews once on a 401 and tries again', async () => {
		const { s } = store(fresh);
		const seen: string[] = [];
		const got = await withToken(
			'dropbox',
			config,
			s,
			tokenEndpoint('b'),
			async (t) => {
				seen.push(t);
				if (t === 'a') throw new CloudError('signin', '401');
				return 'read';
			},
			() => 0
		);
		expect(got).toBe('read');
		expect(seen).toEqual(['a', 'b']);
	});

	it('passes any other failure on, and a 401 Drive can’t renew as SIGN IN AGAIN', async () => {
		const { s } = store(fresh);
		await expect(
			withToken('dropbox', config, s, tokenEndpoint('b'), async () => {
				throw new CloudError('down', '503');
			})
		).rejects.toMatchObject({ kind: 'down' });
		const google = store({ ...fresh, refresh: null });
		await expect(
			withToken(
				'drive',
				config,
				google.s,
				tokenEndpoint('b'),
				async () => {
					throw new CloudError('signin', '401');
				},
				() => 0
			)
		).rejects.toMatchObject({ why: 'quiet' });
	});
});

describe('Drive’s client', () => {
	it('relists the picks as Drive has them now, the gone ones apart', async () => {
		const kept: CloudKept = {
			...emptyKept('drive'),
			picks: [
				folder('pA', 'Series A'),
				file('a', 'v01.cbz', 'pA', 10),
				file('b', 'v02.cbz', 'pA', 10)
			],
			files: [
				{ id: 'a', path: 'Series A/v01.cbz', size: 10, mtime: 1 },
				{ id: 'b', path: 'Series A/v02.cbz', size: 10, mtime: 1 }
			]
		};
		const d = drive({
			'/files/a?fields=size,modifiedTime,trashed': () =>
				json({ size: '99', modifiedTime: '2024-01-01T00:00:00Z' }),
			'/files/b?fields=size,modifiedTime,trashed': () => json({ trashed: true })
		});
		const r = await clientOf('drive').relist(d.f, 't', kept);
		expect(r.files).toEqual([
			{ id: 'a', path: 'Series A/v01.cbz', size: 99, mtime: Date.parse('2024-01-01T00:00:00Z') }
		]);
		expect(r.gone).toEqual([{ id: 'b', path: 'Series A/v02.cbz' }]);
		expect(r.missing).toEqual([]);
	});

	it('reads and downloads by the file’s id', async () => {
		const d = drive({
			'/files/a?alt=media': () => new Response(new Uint8Array([1, 2, 3]), { status: 206 }),
			'/about?fields=user(displayName,emailAddress)': () => json({ user: { emailAddress: 'r@x' } })
		});
		const c = clientOf('drive');
		const f = { id: 'a', path: 'x.cbz', size: 3, mtime: 0 };
		expect([...(await c.read(d.f, 't', f, 0, 3))]).toEqual([1, 2, 3]);
		expect((await c.download(d.f, 't', f)).status).toBe(206);
		expect(await c.account(d.f, 't')).toBe('r@x');
	});

	it('has a client for every service', () => {
		for (const s of ['drive', 'dropbox', 'onedrive'] as const) {
			const c: ServiceClient = clientOf(s);
			expect(typeof c.relist).toBe('function');
		}
	});
});
