/**
 * The cloud services as read-only folders of the web edition's fs
 * (web/cloud-mount.js; doc/WEB-CLOUD.md, "The mount"), over a fake reader:
 * a service's file list becomes its folder at `/cloud/<service>`, listing
 * answers at once, bytes come from the kept copy when there is one and from
 * the service otherwise, a service that can't be read now refuses saying
 * why, and every failure of the service reads as node:fs would say it.
 */
import { describe, expect, it } from 'vitest';
import { CLOUD_ROOT, createCloudMounts, treeOfCloud } from '../../web/cloud-mount.js';
import { CLOUD_ROOT as PAGE_ROOT } from '$lib/web/cloud/services';
import { CloudError } from '$lib/web/cloud/http';
import { SignInError } from '$lib/web/cloud/oauth';

const files = [
	{ id: 'a1', path: 'Series A/v01.cbz', size: 8, mtime: 1000 },
	{ id: 'a2', path: 'Series A/v02.cbz', size: 4, mtime: 2000 },
	{ id: 'l1', path: 'loose.epub', size: 3, mtime: 3000 }
];
const body = (n: number) => Uint8Array.from({ length: n }, (_, i) => i);

function mounts(opts: { kept?: string[]; fail?: unknown } = {}) {
	const reads: { service: string; id: string; start: number; end: number }[] = [];
	const m = createCloudMounts({
		async read(service: string, file: { id: string; size: number }, start: number, end: number) {
			reads.push({ service, id: file.id, start, end });
			if (opts.fail) throw opts.fail;
			return body(file.size).slice(start, end);
		},
		async kept(_service: string, id: string) {
			return opts.kept?.includes(id) ? new File([body(8).map((b) => b + 100)], id) : null;
		}
	});
	return { m, reads };
}

describe('a service’s folder', () => {
	it('sits where the page says it does', () => {
		expect(CLOUD_ROOT).toBe(PAGE_ROOT);
	});

	it('lists what it was given, and counts it', () => {
		const { m } = mounts();
		expect(m.give('drive', files)).toEqual({ files: 3, bytes: 15 });
		expect(m.fs.readdirSync('/cloud')).toEqual(['drive']);
		expect(m.fs.readdirSync('/cloud/drive')).toEqual(['Series A', 'loose.epub']);
		expect(m.fs.readdirSync('/cloud/drive/Series A')).toEqual(['v01.cbz', 'v02.cbz']);
		const st = m.fs.statSync('/cloud/drive/Series A/v02.cbz')!;
		expect(st.size).toBe(4);
		expect(st.isFile()).toBe(true);
		expect(m.fs.existsSync('/cloud/drive/nope.cbz')).toBe(false);
		expect(m.fs.owns('/cloud/drive/x')).toBe(true);
		expect(m.fs.owns('/folders/x')).toBe(false);
		expect(m.files('drive')).toBe(files);
		expect(m.state('drive')).toEqual({
			root: '/cloud/drive',
			known: true,
			readable: true,
			why: null,
			files: 3,
			bytes: 15
		});
	});

	it('reads a range from the service, and the kept copy when there is one', async () => {
		const { m, reads } = mounts({ kept: ['a1'] });
		m.give('drive', files);
		const fh = await m.fs.open('/cloud/drive/Series A/v02.cbz');
		const buf = new Uint8Array(2);
		const r = await fh.read(buf, 0, 2, 1);
		expect(r.bytesRead).toBe(2);
		expect([...buf]).toEqual([1, 2]);
		expect(reads).toEqual([{ service: 'drive', id: 'a2', start: 1, end: 3 }]);
		const kept = (await m.fs.readFile('/cloud/drive/Series A/v01.cbz')) as Buffer;
		expect([...kept.subarray(0, 3)]).toEqual([100, 101, 102]);
		expect(reads).toHaveLength(1);
	});

	it('refuses every write', () => {
		const { m } = mounts();
		m.give('drive', files);
		expect(() => m.fs.writeFileSync('/cloud/drive/x')).toThrow(
			expect.objectContaining({ code: 'EROFS' })
		);
	});

	it('refuses to be read while withheld, saying why, and keeps its list', () => {
		const { m } = mounts();
		m.give('dropbox', files);
		m.withhold('dropbox', 'signin');
		expect(() => m.fs.readdirSync('/cloud/dropbox')).toThrow(
			expect.objectContaining({ code: 'EACCES' })
		);
		expect(m.state('dropbox')).toMatchObject({
			known: true,
			readable: false,
			why: 'signin',
			files: 0
		});
		expect(m.files('dropbox')).toBe(files);
		m.forget('dropbox');
		expect(m.state('dropbox').known).toBe(false);
		expect(() => m.fs.readdirSync('/cloud/dropbox')).toThrow(
			expect.objectContaining({ code: 'ENOENT' })
		);
	});
});

describe('a failed read, as node:fs says one', () => {
	const failing = async (fail: unknown) => {
		const { m } = mounts({ fail });
		m.give('drive', files);
		return m.fs.readFile('/cloud/drive/loose.epub').catch((e: unknown) => e);
	};

	it('says a sign-in that ran out, or was refused, as EACCES', async () => {
		expect(await failing(new SignInError('quiet', 'x'))).toMatchObject({ code: 'EACCES' });
		expect(await failing(new CloudError('signin', '401'))).toMatchObject({ code: 'EACCES' });
	});

	it('says a file gone as ENOENT, the service not answering as EIO', async () => {
		expect(await failing(new CloudError('gone', '404'))).toMatchObject({ code: 'ENOENT' });
		expect(await failing(new CloudError('down', '503'))).toMatchObject({ code: 'EIO' });
		expect(await failing(new Error('?'))).toMatchObject({ code: 'EIO' });
	});
});

describe('the tree of a list', () => {
	it('nests folders, a file’s name at its end, and reads nothing to make it', () => {
		const t = treeOfCloud(files, () => async () => new Uint8Array(0));
		expect([...t.children.keys()]).toEqual(['Series A', 'loose.epub']);
		const a = t.children.get('Series A')!;
		expect(a.dir && [...a.children.keys()]).toEqual(['v01.cbz', 'v02.cbz']);
	});
});
